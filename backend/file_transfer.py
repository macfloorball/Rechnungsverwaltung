"""Receive verified local files, without network, account or database authority."""
from collections.abc import Iterable
import hashlib
import hmac
from io import BytesIO
from pathlib import Path
import re
from typing import BinaryIO
from uuid import UUID, RFC_4122
import warnings

from PIL import Image

from backend.document_storage import DocumentIdentity, DocumentStore

PDF_MAX_BYTES = 10_000_000
IMAGE_MAX_BYTES = 2_000_000
IMAGE_MAX_DIMENSION = 4000
IMAGE_MAX_PIXELS = 16_000_000
FILE_ROLES = {
    "invoice_pdf": ("application/pdf",),
    "profile_logo": ("image/png", "image/jpeg"),
    "invoice_logo_snapshot": ("image/png", "image/jpeg"),
    "profile_signature": ("image/png",),
    "invoice_signature": ("image/png",),
}
EXTENSIONS = {"application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg"}


def _validate_image(data: bytes, mime_type: str) -> None:
    """Apply the app's signature image limits, also to received logos."""
    expected_format = "PNG" if mime_type == "image/png" else "JPEG"
    try:
        if expected_format == "PNG" and not data.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82"):
            raise ValueError()
        if expected_format == "JPEG" and not data.endswith(b"\xff\xd9"):
            raise ValueError()
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(data)) as image:
                width, height = image.size
                if (image.format != expected_format or width < 1 or height < 1
                        or width > IMAGE_MAX_DIMENSION or height > IMAGE_MAX_DIMENSION
                        or width * height > IMAGE_MAX_PIXELS):
                    raise ValueError()
                image.verify()
            with Image.open(BytesIO(data)) as image:
                image.load()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombWarning,
            Image.DecompressionBombError):
        raise ValueError("Invalid image content or dimensions") from None


def receive_file(
    store: DocumentStore,
    chunks: Iterable[bytes],
    *,
    file_id: UUID | str,
    role: str,
    mime_type: str,
    expected_size: int,
    expected_sha256: str,
) -> tuple[Path, DocumentIdentity]:
    """Validate and publish a new file under a locally derived UUID name.

    A caller must separately authenticate metadata and bind the returned local
    file to its workspace/entity. Existing targets, including identical files,
    raise FileExistsError. This function never replaces or deletes them.
    """
    try:
        identifier = file_id if isinstance(file_id, UUID) else UUID(file_id)
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Invalid file ID") from None
    if (identifier.variant != RFC_4122 or identifier.version not in range(1, 9)
            or (not isinstance(file_id, UUID) and str(identifier) != file_id)):
        raise ValueError("Invalid file ID")
    if (not isinstance(role, str) or role not in FILE_ROLES
            or mime_type not in FILE_ROLES[role]):
        raise ValueError("Invalid file role or MIME type")
    maximum = PDF_MAX_BYTES if role == "invoice_pdf" else IMAGE_MAX_BYTES
    if type(expected_size) is not int or not 1 <= expected_size <= maximum:
        raise ValueError("Invalid expected file size")
    if not isinstance(expected_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha256):
        raise ValueError("Invalid expected SHA-256")
    name = f"cloud-{identifier}.{EXTENSIONS[mime_type]}"

    def write(stream: BinaryIO) -> None:
        digest = hashlib.sha256()
        size = 0
        prefix = b""
        tail = b""
        image_bytes = bytearray() if mime_type != "application/pdf" else None
        for chunk in chunks:
            if not isinstance(chunk, bytes):
                raise ValueError("File chunks must be bytes")
            size += len(chunk)
            if size > expected_size:
                raise ValueError("File exceeds expected size")
            digest.update(chunk)
            stream.write(chunk)
            if image_bytes is not None:
                image_bytes.extend(chunk)
            else:
                prefix += chunk[:max(0, 8 - len(prefix))]
                tail = chunk[-1024:] if len(chunk) >= 1024 else (tail + chunk)[-1024:]
        if size != expected_size:
            raise ValueError("File size does not match")
        if not hmac.compare_digest(digest.hexdigest(), expected_sha256):
            raise ValueError("File SHA-256 does not match")
        if image_bytes is not None:
            _validate_image(bytes(image_bytes), mime_type)
        elif not re.match(rb"%PDF-[12]\.[0-9]", prefix) or not re.search(rb"%%EOF\s*$", tail):
            raise ValueError("Invalid PDF content")

    return store.write_new_with_identity(name, write)
