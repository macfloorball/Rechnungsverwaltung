import hashlib
from io import BytesIO
import os
from pathlib import Path
import stat
import struct
from uuid import uuid4
import zlib

from PIL import Image
import pytest

from backend.document_storage import DocumentIdentity, DocumentStore
from backend.file_transfer import receive_file


PDF = b"%PDF-1.7\nSynthetic local transfer fixture\n%%EOF\n"


def receive(store, data=PDF, *, chunks=None, **changes):
    metadata = dict(file_id=uuid4(), role="invoice_pdf", mime_type="application/pdf",
                    expected_size=len(data), expected_sha256=hashlib.sha256(data).hexdigest())
    metadata.update(changes)
    return receive_file(store, chunks if chunks is not None else [data], **metadata)


def clean(store):
    assert list(store.directory.glob(".ttc-document-write-*")) == []


def image_bytes(format="PNG", size=(8, 6)):
    output = BytesIO()
    Image.new("RGB", size, (20, 40, 60)).save(output, format=format)
    return output.getvalue()


def test_streamed_pdf_success_identity_permissions_and_same_filesystem(tmp_path, monkeypatch):
    store = DocumentStore(tmp_path / "documents")
    import backend.document_storage as storage
    original_link = storage.os.link
    observed = []

    def link(source, target):
        assert Path(source).parent.parent == store.directory
        if os.name == "posix":
            assert stat.S_IMODE(Path(source).parent.stat().st_mode) == 0o700
        observed.append(Path(source).read_bytes())
        return original_link(source, target)

    monkeypatch.setattr(storage.os, "link", link)
    file_id = uuid4()
    path, identity = receive(store, chunks=[PDF[i:i+1] for i in range(len(PDF))], file_id=file_id)
    assert path.name == f"cloud-{file_id}.pdf"
    assert path.read_bytes() == PDF
    assert observed == [PDF]
    assert identity == DocumentIdentity.from_stat(path.stat())
    if os.name == "posix":
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
    clean(store)


@pytest.mark.parametrize("format,mime,role", [
    ("PNG", "image/png", "profile_logo"),
    ("JPEG", "image/jpeg", "invoice_logo_snapshot"),
    ("PNG", "image/png", "profile_signature"),
    ("PNG", "image/png", "invoice_signature"),
])
def test_images_decode_across_chunk_boundaries(tmp_path, format, mime, role):
    content = image_bytes(format)
    store = DocumentStore(tmp_path)
    path, identity = receive(store, content, chunks=[content[i:i+3] for i in range(0, len(content), 3)],
                             role=role, mime_type=mime)
    assert path.read_bytes() == content
    assert identity.size == len(content)
    clean(store)


@pytest.mark.parametrize("metadata", [
    {"file_id": "../../escape"}, {"file_id": "00000000-0000-0000-0000-000000000000"},
    {"file_id": str(uuid4()).upper()}, {"file_id": None},
    {"role": "unknown"}, {"role": []}, {"mime_type": "text/plain"},
    {"role": "profile_signature", "mime_type": "image/jpeg"},
    {"expected_size": 0}, {"expected_size": True}, {"expected_size": 10_000_001},
    {"role": "profile_logo", "mime_type": "image/png", "expected_size": 2_000_001},
    {"expected_sha256": "a" * 63}, {"expected_sha256": "A" * 64},
])
def test_invalid_metadata_does_not_create_store_or_consume_iterator(tmp_path, metadata):
    store = DocumentStore(tmp_path / "absent")

    def unread():
        pytest.fail("Invalid metadata must not consume input")
        yield b""

    with pytest.raises(ValueError):
        receive(store, chunks=unread(), **metadata)
    assert not store.directory.exists()


@pytest.mark.parametrize("chunks,changes", [
    ([PDF[:-1]], {}), ([PDF + b"x"], {}), ([PDF], {"expected_sha256": "0" * 64}),
    ([PDF[:4], "text"], {}), ([PDF[:4], bytearray(PDF[4:])], {}),
])
def test_invalid_stream_size_hash_or_chunk_cleans_staging(tmp_path, chunks, changes):
    store = DocumentStore(tmp_path)
    with pytest.raises(ValueError):
        receive(store, chunks=chunks, **changes)
    assert list(tmp_path.iterdir()) == []


def test_iterator_failure_preserves_existing_pdf(tmp_path):
    store = DocumentStore(tmp_path)
    original = store.save_new("existing.pdf", b"original PDF")

    def broken():
        yield PDF[:10]
        raise ConnectionError("Download interrupted")

    with pytest.raises(ConnectionError):
        receive(store, chunks=broken())
    assert original.read_bytes() == b"original PDF"
    assert list(tmp_path.iterdir()) == [original]


@pytest.mark.parametrize("data,mime,role", [
    (b"not a PDF\n%%EOF", "application/pdf", "invoice_pdf"),
    (b"%PDF-1.7\ntruncated", "application/pdf", "invoice_pdf"),
    (b"%PDF-1.7\n%%EOF\ntrailing junk", "application/pdf", "invoice_pdf"),
    (b"not PNG", "image/png", "profile_logo"),
    (image_bytes("PNG"), "image/jpeg", "profile_logo"),
    (image_bytes("JPEG")[:-10] + b"\xff\xd9", "image/jpeg", "profile_logo"),
    (image_bytes("PNG", (4001, 1)), "image/png", "profile_signature"),
])
def test_invalid_content_or_dimensions_never_publishes(tmp_path, data, mime, role):
    with pytest.raises(ValueError):
        receive(DocumentStore(tmp_path), data, mime_type=mime, role=role)
    assert list(tmp_path.iterdir()) == []


def test_pdf_full_limit_and_exact_hash_are_accepted(tmp_path):
    data = b"%PDF-1.7\n" + b"x" * (10_000_000 - len(b"%PDF-1.7\n%%EOF")) + b"%%EOF"
    path, identity = receive(DocumentStore(tmp_path), data,
                             chunks=(data[i:i+65536] for i in range(0, len(data), 65536)))
    assert identity.size == 10_000_000
    assert hashlib.sha256(path.read_bytes()).digest() == hashlib.sha256(data).digest()


def test_png_exact_two_megabyte_limit_and_corrupt_crc(tmp_path):
    original = image_bytes()
    # A private ancillary chunk pads a real image without inflating its pixels.
    payload = b"x" * (2_000_000 - len(original) - 12)
    chunk_type = b"vpAg"
    chunk = (struct.pack(">I", len(payload)) + chunk_type + payload
             + struct.pack(">I", zlib.crc32(chunk_type + payload)))
    data = original[:33] + chunk + original[33:]
    store = DocumentStore(tmp_path)
    path, identity = receive(store, data, role="profile_logo", mime_type="image/png")
    assert identity.size == 2_000_000
    assert path.read_bytes() == data
    corrupt = bytearray(original)
    corrupt[29] ^= 1  # IHDR CRC, not merely an unrecognized header.
    with pytest.raises(ValueError):
        receive(store, bytes(corrupt), role="profile_logo", mime_type="image/png")
    assert list(tmp_path.iterdir()) == [path]
    clean(store)


def test_existing_target_and_target_symlink_are_never_replaced(tmp_path):
    store = DocumentStore(tmp_path / "store")
    file_id = uuid4()
    path, _ = receive(store, file_id=file_id)
    with pytest.raises(FileExistsError):
        receive(store, file_id=file_id)
    assert path.read_bytes() == PDF
    other_id = uuid4()
    outside = tmp_path / "outside.pdf"
    outside.write_bytes(b"outside")
    target = store.directory / f"cloud-{other_id}.pdf"
    target.symlink_to(outside)
    with pytest.raises(FileExistsError):
        receive(store, file_id=other_id)
    assert target.is_symlink()
    assert outside.read_bytes() == b"outside"
    clean(store)


@pytest.mark.parametrize("symlink", [False, True])
def test_target_created_during_download_is_not_overwritten(tmp_path, symlink):
    store = DocumentStore(tmp_path / "store")
    file_id = uuid4()
    target = store.directory / f"cloud-{file_id}.pdf"
    outside = tmp_path / "outside.pdf"
    outside.write_bytes(b"other writer")

    def racing():
        yield PDF[:10]
        if symlink:
            target.symlink_to(outside)
        else:
            target.write_bytes(b"other writer")
        yield PDF[10:]

    with pytest.raises(FileExistsError):
        receive(store, chunks=racing(), file_id=file_id)
    assert target.read_bytes() == b"other writer"
    assert outside.read_bytes() == b"other writer"
    clean(store)


@pytest.mark.parametrize("failure", ["fsync", "link"])
def test_flush_or_publication_failure_discards_only_staging(tmp_path, monkeypatch, failure):
    import backend.document_storage as storage
    store = DocumentStore(tmp_path)
    original = store.save_new("old.pdf", b"old content")

    def fail(*args, **kwargs):
        raise OSError("Injected disk failure")

    monkeypatch.setattr(storage.os, failure, fail)
    with pytest.raises(OSError):
        receive(store)
    assert original.read_bytes() == b"old content"
    assert list(tmp_path.iterdir()) == [original]
