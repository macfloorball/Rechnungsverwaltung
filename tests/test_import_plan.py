from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from uuid import uuid4

import pytest

from backend import database as db
from backend.document_errors import DocumentChangedError
from backend.import_plan import InvalidImportPlan, MARKER, load_verified_plan, prepare_entity_import_plan
import backend.import_plan as plans


@pytest.fixture
def source(tmp_path):
    live = tmp_path / "live.db"
    db.initialize_database(live)
    with db.get_connection(live) as connection:
        connection.execute("UPDATE organizations SET logo_data=?,signature_json=? WHERE id=1",
                           (b"\x00\xff" * 160000, ' { "legacy": "ä\\n\\u00fc" } '))
    frozen = tmp_path / "snapshot.db"
    with closing(sqlite3.connect(live.as_uri() + "?mode=ro", uri=True)) as reader:
        with closing(sqlite3.connect(frozen)) as writer:
            reader.backup(writer)
    return frozen


def packet_digest(plan):
    digest, count, size = hashlib.sha256(), 0, 0
    for data in plan.iter_packets():
        assert 1 <= len(data) <= 262144
        digest.update(data)
        count += 1
        size += len(data)
    assert count == plan.packet_count and size == plan.encoded_bytes
    return digest.hexdigest()


def test_plan_publishes_last_reloads_identically_and_source_is_not_needed(source, tmp_path):
    before = source.read_bytes()
    namespace = uuid4()
    a = prepare_entity_import_plan(source, namespace, tmp_path / "a")
    b = prepare_entity_import_plan(source, namespace, tmp_path / "b")
    with load_verified_plan(a) as first, load_verified_plan(b) as second:
        assert first.metadata == second.metadata
        assert first.metadata["snapshotSchema"] == 16
        assert first.source_hash == hashlib.sha256(before).hexdigest()
        assert first.entry_count == first.entity_count and first.entry_count > 0
        assert packet_digest(first) == packet_digest(first) == packet_digest(second)
        expected = packet_digest(first)
    assert source.read_bytes() == before
    source.unlink()
    with load_verified_plan(a) as loaded:
        assert packet_digest(loaded) == expected
    assert {p.name for p in a.iterdir()} == {MARKER, "index.sqlite3", "packets"}


def test_real_process_restart_loads_existing_packets_without_recompilation(source, tmp_path):
    destination = prepare_entity_import_plan(source, uuid4(), tmp_path / "persistent")
    with load_verified_plan(destination) as plan:
        expected = {"metadata": dict(plan.metadata), "digest": packet_digest(plan)}
    source.unlink()
    script = """
import hashlib,json,sys
from backend.import_plan import load_verified_plan
with load_verified_plan(sys.argv[1]) as plan:
    digest=hashlib.sha256()
    for packet in plan.iter_packets(): digest.update(packet)
    print(json.dumps({'metadata':dict(plan.metadata),'digest':digest.hexdigest()}))
"""
    environment = {**os.environ, "PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    result = subprocess.run([sys.executable, "-c", script, str(destination)], env=environment,
                            capture_output=True, text=True, timeout=30, check=True)
    assert json.loads(result.stdout) == expected


@pytest.mark.parametrize("existing", ["file", "empty-directory", "populated-directory"])
def test_existing_destination_is_never_replaced_or_removed(source, tmp_path, existing):
    target = tmp_path / "existing"
    if existing == "file":
        target.write_bytes(b"foreign file")
    else:
        target.mkdir()
        if existing == "populated-directory":
            (target / "foreign").write_bytes(b"foreign document")
    before = source.read_bytes()
    with pytest.raises(FileExistsError):
        prepare_entity_import_plan(source, uuid4(), target)
    assert source.read_bytes() == before
    if existing == "file":
        assert target.read_bytes() == b"foreign file"
    elif existing == "populated-directory":
        assert (target / "foreign").read_bytes() == b"foreign document"
    else:
        assert list(target.iterdir()) == []


def test_concurrent_empty_destination_claim_is_not_overwritten(source, tmp_path, monkeypatch):
    target = tmp_path / "racing"
    original = Path.mkdir
    def race(path, *args, **kwargs):
        if path == target:
            original(path)
        return original(path, *args, **kwargs)
    monkeypatch.setattr(Path, "mkdir", race)
    with pytest.raises(FileExistsError):
        prepare_entity_import_plan(source, uuid4(), target)
    assert target.is_dir() and list(target.iterdir()) == []


def test_marker_publication_is_atomic_no_clobber_and_after_source_context_exit(source, tmp_path, monkeypatch):
    target = tmp_path / "marker-race"
    original_compile, original_link = plans.compile_entity_snapshot, os.link
    exited = False
    from contextlib import contextmanager
    @contextmanager
    def compile_checked(*args, **kwargs):
        nonlocal exited
        with original_compile(*args, **kwargs) as result:
            yield result
        exited = True
    def race(old, new, *args, **kwargs):
        if Path(new) == target / MARKER:
            assert exited
            Path(new).write_bytes(b"foreign marker")
        return original_link(old, new, *args, **kwargs)
    monkeypatch.setattr(plans, "compile_entity_snapshot", compile_checked)
    monkeypatch.setattr(os, "link", race)
    with pytest.raises(FileExistsError):
        prepare_entity_import_plan(source, uuid4(), target)
    assert (target / MARKER).read_bytes() == b"foreign marker"


def test_source_change_at_compile_exit_never_publishes(source, tmp_path, monkeypatch):
    from contextlib import contextmanager
    original = plans.compile_entity_snapshot
    @contextmanager
    def changed(*args, **kwargs):
        with original(*args, **kwargs) as result:
            yield result
            with source.open("ab") as writer:
                writer.write(b"external mutation")
    monkeypatch.setattr(plans, "compile_entity_snapshot", changed)
    target = tmp_path / "changed"
    with pytest.raises(DocumentChangedError):
        prepare_entity_import_plan(source, uuid4(), target)
    assert not (target / MARKER).exists()
    with pytest.raises(FileNotFoundError):
        with load_verified_plan(target):
            pass


def test_packet_changes_after_load_even_with_restored_stat_are_detected_before_yield(source, tmp_path):
    target = prepare_entity_import_plan(source, uuid4(), tmp_path / "tamper")
    with load_verified_plan(target) as plan:
        path = target / "packets" / "0000000000000000.packet"
        info = path.stat()
        data = bytearray(path.read_bytes())
        data[5] ^= 1
        path.write_bytes(data)
        os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
        with pytest.raises(DocumentChangedError):
            next(plan.iter_packets())


def test_marker_and_index_must_agree_and_boolean_metadata_is_not_an_integer(source, tmp_path):
    target = prepare_entity_import_plan(source, uuid4(), tmp_path / "meta")
    marker = json.loads((target / MARKER).read_bytes())
    marker["manifestHash"] = "ab" * 32
    (target / MARKER).write_text(json.dumps(marker))
    with pytest.raises(InvalidImportPlan, match="metadata differ"):
        with load_verified_plan(target):
            pass
    marker["packetCount"] = True
    (target / MARKER).write_text(json.dumps(marker))
    with pytest.raises(InvalidImportPlan):
        with load_verified_plan(target):
            pass


@pytest.mark.parametrize("kind", ["extra", "missing", "symlink", "sidecar", "index-corrupt", "marker-large", "duplicate-key"])
def test_loader_rejects_incomplete_or_unexpected_plan_objects(source, tmp_path, kind):
    target = prepare_entity_import_plan(source, uuid4(), tmp_path / "reject")
    first = target / "packets" / "0000000000000000.packet"
    if kind == "extra":
        (target / "packets" / "extra.packet").write_bytes(b"foreign")
    elif kind == "missing":
        first.unlink()
    elif kind == "symlink":
        first.unlink()
        try:
            first.symlink_to(source)
        except OSError:
            pytest.skip("Symlinks unavailable")
    elif kind == "sidecar":
        (target / "index.sqlite3-wal").write_bytes(b"not standalone")
    elif kind == "index-corrupt":
        with (target / "index.sqlite3").open("ab") as writer:
            writer.write(b"changed")
    elif kind == "marker-large":
        (target / MARKER).write_bytes(b" " * 16385)
    else:
        raw = (target / MARKER).read_text()
        (target / MARKER).write_text(raw.replace('"planSchema":1', '"planSchema":1,"planSchema":1'))
    with pytest.raises((ValueError, FileNotFoundError, DocumentChangedError)):
        with load_verified_plan(target):
            pass


def test_begun_iterator_cannot_resume_after_context_exit(source, tmp_path):
    target = prepare_entity_import_plan(source, uuid4(), tmp_path / "closed")
    with load_verified_plan(target) as plan:
        iterator = plan.iter_packets()
        assert len(next(iterator)) == 262144
    with pytest.raises(RuntimeError, match="closed"):
        next(iterator)
    with pytest.raises(RuntimeError, match="closed"):
        next(plan.iter_packets())


def test_same_stat_marker_change_after_load_is_rejected(source, tmp_path):
    target = prepare_entity_import_plan(source, uuid4(), tmp_path / "marker-changed")
    with load_verified_plan(target) as plan:
        path = target / MARKER
        info = path.stat()
        marker = json.loads(path.read_bytes())
        marker["sourceHash"] = "0" * 64
        raw = plans._json_bytes(marker)
        assert len(raw) == info.st_size
        path.write_bytes(raw)
        os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))
        with pytest.raises(DocumentChangedError):
            next(plan.iter_packets())


def test_packet_disk_write_failure_leaves_only_unpublished_claim(source, tmp_path, monkeypatch):
    from backend.document_storage import DocumentStore
    original = DocumentStore.save_new
    def fail_packet(store, name, data):
        if store.directory.name == "packets":
            raise OSError("simulated disk full")
        return original(store, name, data)
    monkeypatch.setattr(DocumentStore, "save_new", fail_packet)
    target = tmp_path / "disk-full"
    before = source.read_bytes()
    with pytest.raises(OSError, match="disk full"):
        prepare_entity_import_plan(source, uuid4(), target)
    assert target.is_dir() and not (target / MARKER).exists()
    assert source.read_bytes() == before


@pytest.mark.parametrize("mutation", ["view", "column"])
def test_rehashed_but_incompatible_index_schema_is_rejected(source, tmp_path, mutation):
    target = prepare_entity_import_plan(source, uuid4(), tmp_path / "schema")
    with sqlite3.connect(target / "index.sqlite3") as connection:
        if mutation == "view":
            connection.execute("CREATE VIEW surprise AS SELECT ordinal FROM packets")
        else:
            connection.execute("ALTER TABLE packets ADD COLUMN surprise TEXT")
    marker = json.loads((target / MARKER).read_bytes())
    marker["indexSha256"] = hashlib.sha256((target / "index.sqlite3").read_bytes()).hexdigest()
    (target / MARKER).write_text(json.dumps(marker))
    with pytest.raises(InvalidImportPlan, match="index schema"):
        with load_verified_plan(target):
            pass


def test_post_publication_fsync_failure_keeps_complete_plan_for_verified_retry(source, tmp_path, monkeypatch):
    target = tmp_path / "ack-lost"
    original = plans._fsync_directory
    def fail_after_publication(path):
        if Path(path) == target and (target / MARKER).exists():
            raise OSError("post-publication durability unknown")
        return original(path)
    monkeypatch.setattr(plans, "_fsync_directory", fail_after_publication)
    with pytest.raises(OSError, match="durability unknown"):
        prepare_entity_import_plan(source, uuid4(), target)
    with load_verified_plan(target) as plan:
        assert packet_digest(plan)
    with pytest.raises(FileExistsError):
        prepare_entity_import_plan(source, uuid4(), target)
