import hashlib
import json
from uuid import uuid4

import pytest

from backend.document_errors import DocumentChangedError
from backend.document_storage import DocumentStore
from backend.import_container import MAGIC, PACKET_BYTES, _integer, describe_container


def entry(name, entry_type="file", entry_id=None):
    return {"entry_id": str(entry_id or uuid4()), "entry_type": entry_type, "name": name}


def test_stream_matches_v1_manifest_hash_exact_bodies_and_identical_retries(tmp_path):
    store = DocumentStore(tmp_path)
    a = b'\xff\x00{"snapshot": "unchanged"}\n' * 30000
    b = "Historischer Text äöü\x00".encode()
    store.save_new("snapshot.bin", a)
    store.save_new("file.bin", b)
    entries = [entry("snapshot.bin", "invoices"), entry("file.bin")]
    identities = [store.get_identity(item["name"]) for item in entries]
    with describe_container(store, iter(entries)) as container:
        parts = list(container.iter_packets())
        assert all(0 < len(part) <= PACKET_BYTES for part in parts)
        assert len(parts) == container.packet_count
        data = b"".join(parts)
        assert b"".join(container.iter_packets()) == data
        assert container.entry_count == 2 and container.total_bytes == len(a) + len(b)
        assert data.startswith(MAGIC)
        offset = len(MAGIC)
        end = data.index(b"\n", offset) + 1
        manifest = hashlib.sha256(MAGIC + data[offset:end])
        header = json.loads(data[offset:end])
        assert header == {"codec": "ttc-import-v1", "entryCount": 2, "totalBytes": len(a) + len(b)}
        offset = end
        for expected, selected in zip([a, b], entries):
            end = data.index(b"\n", offset) + 1
            line = data[offset:end]
            assert len(line) <= 1024
            descriptor = json.loads(line)
            assert descriptor["entryId"] == selected["entry_id"]
            assert descriptor["byteLength"] == len(expected)
            assert descriptor["sha256"] == hashlib.sha256(expected).hexdigest()
            manifest.update(line)
            offset = end
            assert data[offset:offset + len(expected)] == expected
            offset += len(expected)
            assert data[offset:offset + 1] == b"\n"
            offset += 1
        assert offset == len(data)
        assert manifest.hexdigest() == container.manifest_hash
    assert [store.get_identity(item["name"]) for item in entries] == identities
    assert sorted(p.name for p in tmp_path.iterdir()) == ["file.bin", "snapshot.bin"]


def test_source_change_before_retry_and_same_stat_changed_bytes_are_rejected(tmp_path):
    import os
    store = DocumentStore(tmp_path)
    path = store.save_new("source.bin", b"original")
    with describe_container(store, [entry("source.bin")]) as container:
        before = path.stat()
        path.write_bytes(b"modified")
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        with pytest.raises(DocumentChangedError):
            list(container.iter_packets())
    assert path.read_bytes() == b"modified"


def test_generator_close_then_retry_and_context_cleanup_preserve_sources(tmp_path):
    store = DocumentStore(tmp_path)
    data = b"x" * (PACKET_BYTES * 3)
    store.save_new("source.bin", data)
    with describe_container(store, [entry("source.bin")]) as container:
        iterator = container.iter_packets()
        first = next(iterator)
        iterator.close()
        assert next(container.iter_packets()) == first
    with pytest.raises(RuntimeError):
        next(container.iter_packets())
    assert store.get_file("source.bin").read_bytes() == data


@pytest.mark.parametrize("value", [True, False, -1, 1.5, 9007199254740992])
def test_safe_wire_integer_rejects_bool_and_unsafe_values(value):
    with pytest.raises(ValueError):
        _integer(value)


def test_duplicate_ids_invalid_tags_and_paths_are_rejected_without_source_deletion(tmp_path):
    store = DocumentStore(tmp_path)
    store.save_new("source.bin", b"unchanged")
    selected = entry("source.bin")
    for entries in [[selected, selected], [entry("source.bin", "profile_signature")], [entry("../source.bin")]]:
        with pytest.raises(ValueError):
            with describe_container(store, entries):
                pass
    assert store.get_file("source.bin").read_bytes() == b"unchanged"


def test_empty_container_is_only_a_structural_stream(tmp_path):
    with describe_container(DocumentStore(tmp_path), iter(())) as container:
        assert container.entry_count == container.total_bytes == 0
        assert container.packet_count == 1
        assert b"".join(container.iter_packets()) == MAGIC + b'{"codec":"ttc-import-v1","entryCount":0,"totalBytes":0}\n'


def test_context_exit_forbids_resuming_a_partially_buffered_packet(tmp_path):
    store = DocumentStore(tmp_path)
    store.save_new("source.bin", b"x" * (PACKET_BYTES * 2))
    with describe_container(store, [entry("source.bin")]) as container:
        iterator = container.iter_packets()
        assert len(next(iterator)) == PACKET_BYTES
    with pytest.raises(RuntimeError, match="closed"):
        next(iterator)
    assert store.get_file("source.bin").stat().st_size == PACKET_BYTES * 2


def test_disk_spool_preserves_unsigned_large_filesystem_identities(tmp_path, monkeypatch):
    from backend.document_storage import DocumentIdentity
    import backend.import_container as encoder
    store = DocumentStore(tmp_path)
    store.save_new("source.bin", b"unchanged")
    real = DocumentIdentity.from_stat
    def large_identity(info):
        identity = real(info)
        return DocumentIdentity(2**90 + 123, 2**120 + 456, identity.size, identity.modified_ns)
    monkeypatch.setattr(encoder.DocumentIdentity, "from_stat", staticmethod(large_identity))
    with describe_container(store, [entry("source.bin")]) as container:
        assert b"".join(container.iter_packets()).endswith(b"unchanged\n")
