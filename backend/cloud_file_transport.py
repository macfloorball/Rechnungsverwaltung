"""Provider-neutral file API client; authentication and HTTP policy are injected.

The port must close response bodies, forbid redirects and credential forwarding,
use bounded timeouts, and bind relative paths to its configured trusted origin.
No account storage, retries, workspace switching or invoice binding lives here.
"""
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
import hashlib
import json
import os
import re
from typing import ContextManager, Protocol
from uuid import UUID, RFC_4122

from backend.document_errors import DocumentChangedError
from backend.document_storage import DocumentIdentity, DocumentStore
from backend.file_transfer import FILE_ROLES, PDF_MAX_BYTES, IMAGE_MAX_BYTES, receive_file

CHUNK_BYTES = 65536
MAX_RESPONSE_BYTES = 65536


class FileTransportError(RuntimeError):
    """Constant diagnostics only: never include HTTP bodies or credentials."""


class Response(Protocol):
    status: int
    headers: Mapping[str, str]

    def read(self, size: int) -> bytes: ...


class HttpPort(Protocol):
    def request(self, method: str, path: str, *, headers: Mapping[str, str],
                body: bytes | Iterable[bytes] | None) -> ContextManager[Response]: ...


def _uuid(value):
    try:
        parsed = value if isinstance(value, UUID) else UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Invalid transfer UUID") from None
    if (parsed.variant != RFC_4122 or parsed.version not in range(1, 9)
            or (not isinstance(value, UUID) and str(parsed) != value)):
        raise ValueError("Invalid transfer UUID")
    return str(parsed)


@dataclass(frozen=True)
class FileMetadata:
    file_id: str
    role: str
    mime_type: str
    size: int
    sha256: str

    def __post_init__(self):
        object.__setattr__(self, "file_id", _uuid(self.file_id))
        if not isinstance(self.role, str) or self.role not in FILE_ROLES or self.mime_type not in FILE_ROLES[self.role]:
            raise ValueError("Invalid file role or MIME type")
        maximum = PDF_MAX_BYTES if self.role == "invoice_pdf" else IMAGE_MAX_BYTES
        if type(self.size) is not int or not 1 <= self.size <= maximum:
            raise ValueError("Invalid file size")
        if not isinstance(self.sha256, str) or not re.fullmatch(r"[a-f0-9]{64}", self.sha256):
            raise ValueError("Invalid SHA-256")


@dataclass(frozen=True)
class LocalSource:
    name: str
    metadata: FileMetadata
    identity: DocumentIdentity


def _identity(store, name, reader, expected):
    if (DocumentIdentity.from_stat(os.fstat(reader.fileno())) != expected
            or store.get_identity(name) != expected):
        raise DocumentChangedError("Upload source changed")


def describe_source(store: DocumentStore, name: str, *, file_id, role: str, mime_type: str) -> LocalSource:
    """Read only; callers retain this descriptor and stable IDs across retries."""
    # Reject role/ID before opening any selected file.
    FileMetadata(file_id, role, mime_type, 1, "0" * 64)
    with store.open_read(name) as reader:
        identity = DocumentIdentity.from_stat(os.fstat(reader.fileno()))
        maximum = PDF_MAX_BYTES if role == "invoice_pdf" else IMAGE_MAX_BYTES
        if not 1 <= identity.size <= maximum:
            raise ValueError("Invalid source size")
        digest = hashlib.sha256()
        size = 0
        for chunk in iter(lambda: reader.read(CHUNK_BYTES), b""):
            size += len(chunk)
            if size > maximum:
                raise DocumentChangedError("Upload source changed")
            digest.update(chunk)
        _identity(store, name, reader, identity)
        if size != identity.size:
            raise DocumentChangedError("Upload source changed")
    return LocalSource(name, FileMetadata(file_id, role, mime_type, size, digest.hexdigest()), identity)


class _UploadBody:
    def __init__(self, reader, metadata, check):
        self.reader, self.metadata, self.check = reader, metadata, check
        self.started = self.complete = False

    def __iter__(self):
        if self.started:
            raise FileTransportError("upload_body_reused")
        self.started = True
        digest, size = hashlib.sha256(), 0
        for chunk in iter(lambda: self.reader.read(CHUNK_BYTES), b""):
            size += len(chunk)
            if size > self.metadata.size:
                raise DocumentChangedError("Upload source changed")
            digest.update(chunk)
            yield chunk
        self.check()
        if size != self.metadata.size or digest.hexdigest() != self.metadata.sha256:
            raise DocumentChangedError("Upload source changed")
        self.complete = True


def _header(response, name):
    values = [value for key, value in response.headers.items() if key.lower() == name.lower()]
    if len(values) > 1:
        raise FileTransportError("ambiguous_response_header")
    return values[0] if values else None


class CloudFileTransport:
    def __init__(self, http: HttpPort):
        self.http = http

    def _json(self, method, path, headers, body, expected_status):
        try:
            with self.http.request(method, path, headers=headers, body=body) as response:
                if response.status != expected_status:
                    raise FileTransportError("http_request_rejected")
                data = bytearray()
                while True:
                    chunk = response.read(min(CHUNK_BYTES, MAX_RESPONSE_BYTES + 1 - len(data)))
                    if not chunk:
                        break
                    data.extend(chunk)
                    if len(data) > MAX_RESPONSE_BYTES:
                        raise FileTransportError("response_too_large")
                result = json.loads(data)
                if not isinstance(result, dict):
                    raise FileTransportError("invalid_receipt")
                return result
        except FileTransportError:
            raise
        except Exception:
            raise FileTransportError("request_failed") from None

    def upload(self, store: DocumentStore, source: LocalSource, *, operation_id, upload_id, entity_id=None):
        """Reserve + upload one source. Explicit IDs are never regenerated here.

        entity_id=None means inaccessible staging; a verified staged upload is
        not yet a published file. Source format is checked by the server before
        acknowledgment; this reader never mutates or deletes the local original.
        """
        operation_id, upload_id = _uuid(operation_id), _uuid(upload_id)
        entity_id = None if entity_id is None else _uuid(entity_id)
        metadata = source.metadata
        with store.open_read(source.name) as reader:
            check = lambda: _identity(store, source.name, reader, source.identity)
            try:
                check()
                # Revalidate the chosen snapshot before making any HTTP request.
                preflight = _UploadBody(reader, metadata, check)
                for _ in preflight:
                    pass
                reader.seek(0)
                file = dict(fileId=metadata.file_id, role=metadata.role, mimeType=metadata.mime_type,
                            size=metadata.size, sha256=metadata.sha256,
                            binding=dict(mode="staging" if entity_id is None else "existing", entityId=entity_id))
                reservation = self._json("POST", "/api/v1/files/reservations", {"Content-Type": "application/json"},
                                         json.dumps(dict(operationId=operation_id, files=[file])).encode(), 201)
                files = reservation.get("files")
                if (reservation.get("operationId") != operation_id or not isinstance(files, list) or len(files) != 1
                        or not isinstance(files[0], dict) or files[0].get("fileId") != metadata.file_id
                        or type(files[0].get("size")) is not int or files[0].get("size") != metadata.size or files[0].get("sha256") != metadata.sha256):
                    raise FileTransportError("invalid_reservation_receipt")
                try:
                    _uuid(files[0].get("blobId"))
                except ValueError:
                    raise FileTransportError("invalid_reservation_receipt") from None
                body = _UploadBody(reader, metadata, check)
                receipt = self._json("PUT", f"/api/v1/files/{metadata.file_id}/content", {
                    "Content-Type": metadata.mime_type, "Content-Length": str(metadata.size), "X-Upload-Id": upload_id,
                }, body, 200)
                if (not body.complete or receipt.get("uploadId") != upload_id
                        or receipt.get("fileId") != metadata.file_id or type(receipt.get("size")) is not int or receipt.get("size") != metadata.size
                        or receipt.get("sha256") != metadata.sha256
                        or receipt.get("status") != ("reserved" if entity_id is None else "available")):
                    raise FileTransportError("invalid_upload_receipt")
                return receipt
            finally:
                check()  # Includes early rejection and a transport failure.

    def download(self, store: DocumentStore, metadata: FileMetadata):
        """Receive authenticated selected metadata into a cache, without DB binding."""
        try:
            with self.http.request("GET", f"/api/v1/files/{metadata.file_id}",
                                   headers={"Accept": metadata.mime_type}, body=None) as response:
                if response.status != 200:
                    raise FileTransportError("http_request_rejected")
                content_type = _header(response, "Content-Type")
                if (not isinstance(content_type, str) or content_type.split(";")[0].strip() != metadata.mime_type
                        or _header(response, "X-Content-SHA256") != metadata.sha256):
                    raise FileTransportError("invalid_download_headers")
                length = _header(response, "Content-Length")
                if length is not None and (not length.isascii() or not length.isdigit() or int(length) != metadata.size):
                    raise FileTransportError("invalid_download_length")
                def chunks():
                    while True:
                        try:
                            chunk = response.read(CHUNK_BYTES)
                        except Exception:
                            raise FileTransportError("request_failed") from None
                        if not chunk:
                            break
                        yield chunk
                try:
                    return receive_file(store, chunks(), file_id=metadata.file_id,
                                        role=metadata.role, mime_type=metadata.mime_type,
                                        expected_size=metadata.size, expected_sha256=metadata.sha256)
                except DocumentChangedError:
                    raise
                except ValueError:
                    raise FileTransportError("invalid_download_content") from None
        except (FileTransportError, FileExistsError, DocumentChangedError):
            raise
        except Exception:
            raise FileTransportError("request_failed") from None
