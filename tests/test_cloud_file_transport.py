from contextlib import contextmanager
import hashlib
from io import BytesIO
import json
from uuid import uuid4

import pytest
from backend.cloud_file_transport import CloudFileTransport, FileMetadata, FileTransportError, describe_source
from backend.document_errors import DocumentChangedError
from backend.document_storage import DocumentStore

PDF = b'%PDF-1.7\nSynthetic transport source\n%%EOF\n'


class Reply(BytesIO):
    def __init__(self, value, status=200, headers=None):
        super().__init__(value if isinstance(value, bytes) else json.dumps(value).encode())
        self.status, self.headers = status, headers or {}


class Port:
    def __init__(self, metadata, operation, upload, *, status='available'):
        self.metadata, self.operation, self.upload, self.status = metadata, operation, upload, status
        self.requests, self.responses, self.uploaded = [], [], []
        self.fail_put = self.skip_body = False
        self.ack_change = {}
        self.reservation_change = {}
        self.blob_id = str(uuid4())
        self.download_bytes = PDF
        self.headers = {'Content-Type': metadata.mime_type, 'X-Content-SHA256': metadata.sha256,
                        'Content-Length': str(metadata.size)}
        self.on_put = None

    @contextmanager
    def request(self, method, path, *, headers, body):
        self.requests.append((method, path, dict(headers), body))
        if method == 'POST':
            value = json.loads(body)
            assert value['operationId'] == self.operation
            receipt = {'operationId': self.operation, 'files': [dict(fileId=self.metadata.file_id,
                          blobId=self.blob_id, size=self.metadata.size, sha256=self.metadata.sha256)]}
            receipt.update(self.reservation_change)
            reply = Reply(receipt, 201)
        elif method == 'PUT':
            if self.on_put:
                self.on_put()
            if self.fail_put:
                iterator = iter(body)
                next(iterator)
                raise ConnectionError('Sensitive HTTP failure body must never escape')
            if not self.skip_body:
                self.uploaded.append(b''.join(body))
            receipt = dict(uploadId=self.upload, fileId=self.metadata.file_id, size=self.metadata.size,
                           sha256=self.metadata.sha256, status=self.status)
            receipt.update(self.ack_change)
            reply = Reply(receipt)
        else:
            reply = Reply(self.download_bytes, headers=self.headers)
        self.responses.append(reply)
        try:
            yield reply
        finally:
            reply.close()


def setup(tmp_path):
    store = DocumentStore(tmp_path / 'source')
    store.save_new('invoice.pdf', PDF)
    source = describe_source(store, 'invoice.pdf', file_id=str(uuid4()), role='invoice_pdf', mime_type='application/pdf')
    operation, upload, entity = map(str, (uuid4(), uuid4(), uuid4()))
    port = Port(source.metadata, operation, upload)
    return store, source, port, dict(operation_id=operation, upload_id=upload, entity_id=entity)


def test_real_source_roundtrip_and_same_ids_retry_preserve_original(tmp_path):
    store, source, port, ids = setup(tmp_path)
    client = CloudFileTransport(port)
    first = client.upload(store, source, **ids)
    assert client.upload(store, source, **ids) == first
    assert port.uploaded == [PDF, PDF]
    assert [r[2]['X-Upload-Id'] for r in port.requests if r[0] == 'PUT'] == [ids['upload_id']] * 2
    target = DocumentStore(tmp_path / 'download')
    path, identity = client.download(target, source.metadata)
    assert path.read_bytes() == PDF
    assert identity == target.get_identity(path.name)
    with pytest.raises(FileExistsError):
        client.download(target, source.metadata)
    assert store.get_identity(source.name) == source.identity
    assert store.get_file(source.name).read_bytes() == PDF
    assert all(r.closed for r in port.responses)


def test_rejected_upload_preserves_source_and_next_retry_reuses_ids(tmp_path):
    store, source, port, ids = setup(tmp_path)
    port.fail_put = True
    client = CloudFileTransport(port)
    with pytest.raises(FileTransportError, match='request_failed') as error:
        client.upload(store, source, **ids)
    assert 'Sensitive' not in str(error.value)
    assert store.get_identity(source.name) == source.identity
    assert store.get_file(source.name).read_bytes() == PDF
    assert [r[3].reader.closed for r in port.requests if r[0] == 'PUT'] == [True]
    port.fail_put = False
    assert client.upload(store, source, **ids)['uploadId'] == ids['upload_id']


@pytest.mark.parametrize('change', [dict(fileId=str(uuid4())), dict(uploadId=str(uuid4())),
                                  dict(size=1), dict(sha256='0'*64), dict(status='reserved')])
def test_changed_upload_receipt_never_reports_success(tmp_path, change):
    store, source, port, ids = setup(tmp_path)
    port.ack_change = change
    with pytest.raises(FileTransportError, match='invalid_upload_receipt'):
        CloudFileTransport(port).upload(store, source, **ids)
    assert store.get_file(source.name).read_bytes() == PDF


def test_ack_without_consuming_body_is_rejected_and_staging_status_is_explicit(tmp_path):
    store, source, port, ids = setup(tmp_path)
    port.skip_body = True
    with pytest.raises(FileTransportError, match='invalid_upload_receipt'):
        CloudFileTransport(port).upload(store, source, **ids)
    port.skip_body, port.status = False, 'reserved'
    assert CloudFileTransport(port).upload(store, source, operation_id=ids['operation_id'], upload_id=ids['upload_id'])['status'] == 'reserved'


def test_changed_source_before_request_or_during_upload_is_not_accepted(tmp_path):
    store, source, port, ids = setup(tmp_path)
    store.get_file(source.name).write_bytes(PDF.replace(b'Synthetic', b'Different'))
    with pytest.raises(DocumentChangedError):
        CloudFileTransport(port).upload(store, source, **ids)
    assert port.requests == []


def test_source_replaced_by_symlink_cannot_be_uploaded(tmp_path):
    store, source, port, ids = setup(tmp_path)
    original = store.get_file(source.name)
    original.unlink()
    elsewhere = tmp_path / 'elsewhere.pdf'
    elsewhere.write_bytes(PDF)
    original.symlink_to(elsewhere)
    with pytest.raises(ValueError):
        CloudFileTransport(port).upload(store, source, **ids)
    assert port.requests == []
    assert elsewhere.read_bytes() == PDF


def test_mutation_after_reservation_is_detected_and_handle_is_closed(tmp_path):
    store, source, port, ids = setup(tmp_path)
    port.on_put = lambda: store.get_file(source.name).write_bytes(PDF[:-2])
    with pytest.raises(DocumentChangedError):
        CloudFileTransport(port).upload(store, source, **ids)
    # External changes are detected, never rolled back by overwriting that file.
    assert store.get_file(source.name).read_bytes() == PDF[:-2]
    assert all(reply.closed for reply in port.responses)


@pytest.mark.parametrize('headers', [dict(), {'Content-Type':'text/plain'},
    {'Content-Type':'application/pdf','X-Content-SHA256':'0'*64},
    {'Content-Type':'application/pdf','X-Content-SHA256':hashlib.sha256(PDF).hexdigest(),'Content-Length':'999'}])
def test_download_headers_and_bytes_cannot_publish_wrong_file(tmp_path, headers):
    store, source, port, ids = setup(tmp_path)
    target = DocumentStore(tmp_path / 'cache')
    port.headers = headers
    with pytest.raises(FileTransportError):
        CloudFileTransport(port).download(target, source.metadata)
    assert not target.directory.exists()
    assert all(reply.closed for reply in port.responses)


def test_download_hash_failure_discards_only_staging(tmp_path):
    store, source, port, ids = setup(tmp_path)
    target = DocumentStore(tmp_path / 'cache')
    port.download_bytes = PDF.replace(b'Synthetic', b'Different')
    with pytest.raises(FileTransportError, match='invalid_download_content'):
        CloudFileTransport(port).download(target, source.metadata)
    assert list(target.directory.iterdir()) == []


def test_response_is_bounded_and_invalid_ids_do_not_call_transport(tmp_path):
    store, source, port, ids = setup(tmp_path)
    class HugePort:
        @contextmanager
        def request(self, *args, **kwargs):
            reply = Reply(b'x' * 65537, status=201)
            try:
                yield reply
            finally:
                reply.close()
    with pytest.raises(FileTransportError, match='response_too_large'):
        CloudFileTransport(HugePort()).upload(store, source, **ids)
    with pytest.raises(ValueError):
        CloudFileTransport(port).upload(store, source, **{**ids, 'operation_id':'../arbitrary'})
    assert port.requests == []


@pytest.mark.parametrize('change', [dict(operationId=str(uuid4())), dict(files=[]),
    dict(files=[dict(fileId=str(uuid4()),blobId=str(uuid4()),size=len(PDF),sha256=hashlib.sha256(PDF).hexdigest())]),
    dict(files=[dict(fileId='not-an-id')])])
def test_invalid_reservation_receipt_prevents_upload(tmp_path, change):
    store, source, port, ids = setup(tmp_path)
    port.reservation_change = change
    with pytest.raises(FileTransportError, match='invalid_reservation_receipt'):
        CloudFileTransport(port).upload(store, source, **ids)
    assert [method for method,*_ in port.requests] == ['POST']
    assert store.get_file(source.name).read_bytes() == PDF


@pytest.mark.parametrize('where', ['enter', 'read', 'exit'])
def test_download_sanitizes_adapter_value_errors_including_context_exit(tmp_path, where):
    store, source, port, ids = setup(tmp_path)
    secret = 'credential-cookie-value-must-not-leak'
    class BrokenResponse(Reply):
        def read(self, size):
            if where == 'read':
                raise ValueError(secret)
            return super().read(size)
    class BrokenPort:
        @contextmanager
        def request(self, *args, **kwargs):
            if where == 'enter':
                raise ValueError(secret)
            reply = BrokenResponse(PDF, headers=port.headers)
            try:
                yield reply
            finally:
                reply.close()
            if where == 'exit':
                raise ValueError(secret)
    target = DocumentStore(tmp_path / 'cache')
    with pytest.raises(FileTransportError, match='request_failed') as error:
        CloudFileTransport(BrokenPort()).download(target, source.metadata)
    assert secret not in str(error.value)
    # A close failure after publication leaves only verified bytes, never clobber.
    if target.directory.exists():
        for path in target.directory.iterdir():
            assert path.read_bytes() == PDF
    assert store.get_file(source.name).read_bytes() == PDF
