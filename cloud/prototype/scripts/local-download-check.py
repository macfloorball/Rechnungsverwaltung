#!/usr/bin/env python3
"""Synthetic loopback smoke helper; never a production download client."""
import base64
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from backend.document_storage import DocumentStore
from backend.cloud_file_transport import CloudFileTransport, FileTransportError, FileMetadata, describe_source


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError("Smoke redirects are forbidden")


def require(condition):
    if not condition:
        raise ValueError("Local download smoke check failed")


def main():
    body = json.load(sys.stdin)
    directory = Path(body["directory"]).resolve()
    root = Path(tempfile.gettempdir()).resolve()
    require(directory.is_relative_to(root) and directory != root)
    require(directory.relative_to(root).parts[0].startswith("ttc-local-download-smoke-"))
    metadata = body["metadata"]
    file_id = UUID(metadata["fileId"])
    require(str(file_id) == metadata["fileId"])
    name = f"cloud-{file_id}.pdf"
    store = DocumentStore(directory)
    sentinel = directory / "existing-invoice.pdf"
    sentinel_content = b"Existing local invoice must remain byte-identical.\n"

    if body["mode"] == "roundtrip":
        endpoint = urlsplit(body["origin"])
        require(endpoint.scheme == "http" and endpoint.hostname in {"localhost", "127.0.0.1"})
        require(endpoint.port is not None and endpoint.path in {"", "/"})
        require(not endpoint.query and not endpoint.fragment and endpoint.username is None and endpoint.password is None)
        store.save_new(sentinel.name, sentinel_content)
        opener = build_opener(ProxyHandler({}), NoRedirect())

        class LocalHttpPort:
            def __init__(self, reject_put=False):
                self.reject_put = reject_put

            @contextmanager
            def request(self, method, path, *, headers, body):
                require(path.startswith("/api/v1/files/") and "?" not in path)
                actual_headers = dict(headers)
                if method == "PUT" and self.reject_put:
                    actual_headers["Content-Type"] = "application/octet-stream"
                request = Request(origin + path, method=method, data=body, headers={
                    **actual_headers, "Cookie": cookie, "Origin": origin,
                })
                try:
                    response = opener.open(request, timeout=15)
                except HTTPError as error:
                    response = error
                try:
                    yield response
                finally:
                    response.close()

        origin, cookie = body["origin"], body["cookie"]
        source_store = DocumentStore(directory.parent / "source")
        original = base64.b64decode(body["fixtureBase64"], validate=True)
        source_path = source_store.save_new("source-invoice.pdf", original)
        source = describe_source(source_store, source_path.name, file_id=file_id,
                                 role=metadata["role"], mime_type=metadata["mimeType"])
        require(source.metadata.size == metadata["size"] and source.metadata.sha256 == metadata["sha256"])
        ids = dict(operation_id=body["operationId"], upload_id=body["uploadId"],
                   entity_id=metadata["binding"]["entityId"])
        # A real HTTP rejection, not a fake successful transport stub.
        try:
            CloudFileTransport(LocalHttpPort(reject_put=True)).upload(source_store, source, **ids)
        except FileTransportError:
            pass
        else:
            raise ValueError("Invalid upload was unexpectedly accepted")
        require(source_store.get_identity(source.name) == source.identity and source_path.read_bytes() == original)
        client = CloudFileTransport(LocalHttpPort())
        upload_receipt = client.upload(source_store, source, **ids)
        require(client.upload(source_store, source, **ids) == upload_receipt)
        path, identity = client.download(store, source.metadata)
        require(identity == store.get_identity(name))
        require(hashlib.sha256(path.read_bytes()).hexdigest() == metadata["sha256"])
        try:
            client.download(store, source.metadata)
        except FileExistsError:
            pass
        else:
            raise ValueError("Repeated download replaced the local file")
        require(store.get_identity(name) == identity)
        require(sentinel.read_bytes() == sentinel_content)
        require(source_store.get_identity(source.name) == source.identity and source_path.read_bytes() == original)
        require(not list(directory.glob(".ttc-document-write-*")))
        return {"downloaded": True, "repeatNoClobber": True, "sourcePreserved": True,
                "rejectedUploadPreservedSource": True, "uploadRetry": True, "name": name,
                "sourceName": source.name, "sourceIdentity": {key: str(value) for key,value in vars(source.identity).items()},
                "identity": {key: str(value) for key, value in vars(identity).items()}, "sha256": metadata["sha256"], "size": metadata["size"]}

    require(body["mode"] == "offline")
    # Deliberately no origin/cookie/opener in this phase. The parent has stopped
    # the owned Worker before invoking us in a new Python process.
    receipt = body["receipt"]
    require(receipt["name"] == name)
    with store.open_read(name) as stream:
        hasher = hashlib.sha256()
        for chunk in iter(lambda: stream.read(65536), b""):
            hasher.update(chunk)
        digest = hasher.hexdigest()
    require(digest == metadata["sha256"] == receipt["sha256"])
    require({key: str(value) for key, value in vars(store.get_identity(name)).items()} == receipt["identity"])
    require(store.get_identity(name).size == metadata["size"])
    require(sentinel.read_bytes() == sentinel_content)
    source_store = DocumentStore(directory.parent / "source")
    with source_store.open_read(receipt["sourceName"]) as stream:
        require(hashlib.sha256(stream.read()).hexdigest() == metadata["sha256"])
    require({key: str(value) for key,value in vars(source_store.get_identity(receipt["sourceName"])).items()} == receipt["sourceIdentity"])
    return {"offline": True, "identityPreserved": True, "existingInvoicePreserved": True}


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception:
        # Never disclose Cookie, URL, credentials or response body in diagnostics.
        print("local_download_check_failed", file=sys.stderr)
        sys.exit(1)
