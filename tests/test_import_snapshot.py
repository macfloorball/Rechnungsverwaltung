from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
from uuid import uuid4, uuid5

import pytest

from backend import database as db
from backend.document_errors import DocumentChangedError
from backend.import_container import describe_container
from backend.import_snapshot import (
    MAX_ENTITY_BYTES, SnapshotUnsupportedError, compile_entity_snapshot,
)
from backend.sync_journal import ENTITY_KEYS, set_mode


def freeze(live, target):
    with closing(sqlite3.connect(live.as_uri() + "?mode=ro", uri=True)) as source:
        with closing(sqlite3.connect(target)) as copy:
            source.backup(copy)
    return target


@pytest.fixture
def snapshot(tmp_path):
    live = tmp_path / "live.db"
    db.initialize_database(live)
    activity = db.create_record("activity_types", {"name": "Training", "hourly_rate_cents": 100}, live)
    plan = db.create_record("weekly_plan", {"weekday": 0, "activity_type_id": activity, "hours": 1}, live)
    training = db.create_record("trainings", {"training_date": "2026-01-05", "activity_type_id": activity,
        "weekly_plan_id": plan, "hours": 1, "unit_rate_cents": 100}, live)
    snapshot_text = ' { "legacy": "ä\\n\\u00fc", "same": 1, "same": 2 } '
    db.create_invoice_with_items({"year": 2026, "month": 1, "is_preview": 0,
        "invoice_date": "2026-01-31", "invoice_number": "01", "total_amount_cents": 100,
        "invoice_snapshot_json": snapshot_text, "logo_snapshot": b"\x00\xffhistoric-logo"},
        [{"training_id": training, "description": "Snapshot", "training_date": "2026-01-05",
          "hours": 1, "unit_rate_cents": 100, "amount_cents": 100}], live)
    with db.get_connection(live) as connection:
        connection.execute("INSERT INTO weekly_plan_months(organization_id,month_start) VALUES(1,'2026-01-01') ON CONFLICT DO NOTHING")
        connection.execute("INSERT INTO invoice_counters(organization_id,year,next_number,minimum_number,start_number) VALUES(1,2026,3,1,1) ON CONFLICT DO NOTHING")
        connection.execute("INSERT INTO invoice_number_retired(organization_id,year,serial) VALUES(1,2026,2)")
        connection.execute("INSERT INTO invoice_number_legacy_floors(organization_id,minimum_number) VALUES(1,1) ON CONFLICT DO NOTHING")
        connection.execute("UPDATE organizations SET address=?,logo_data=?,signature_json=? WHERE id=1",
                           ("Unicode Ä\x00adresse", b"\x00\xffprofile-logo", snapshot_text))
        set_mode(connection, "enabled", initial_snapshot=True)
        set_mode(connection, "paused")
        connection.execute("UPDATE organizations SET is_archived=1 WHERE id=1")
        entity_id = connection.execute("SELECT entity_uuid FROM sync_entities WHERE entity_type='organizations' AND tombstone=0").fetchone()[0]
        connection.execute("INSERT INTO sync_inbox(operation_id,content_hash,entity_type,entity_uuid,payload_schema,payload_json,status) VALUES(?,?,?,?,1,'{}','pending')", (str(uuid4()), "a" * 64, "organizations", entity_id))
    return freeze(live, tmp_path / "snapshot.db")


def bodies(prepared):
    return {entry["entry_id"]: json.loads(prepared.store.get_file(entry["name"]).read_bytes())
            for entry in prepared.entries()}


def test_repeatable_frozen_snapshot_envelopes_and_container_preserve_all_values(snapshot):
    namespace = uuid4()
    before_bytes = snapshot.read_bytes()
    before_stat = snapshot.stat()
    with sqlite3.connect(snapshot) as connection:
        expected_count = sum(connection.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0] for table in ENTITY_KEYS)
        journal = {table: connection.execute(f'SELECT * FROM "{table}"').fetchall()
                   for table in ("sync_settings", "sync_entities", "sync_outbox", "sync_inbox")}
    output = []
    for _ in range(2):
        with compile_entity_snapshot(snapshot, entry_namespace=namespace) as prepared:
            assert prepared.entity_count == expected_count
            assert prepared.source_hash == hashlib.sha256(before_bytes).hexdigest()
            entries = list(prepared.entries())
            assert entries == list(prepared.entries())
            values = bodies(prepared)
            assert {value["entityType"] for value in values.values()} == set(ENTITY_KEYS)
            for identifier, value in values.items():
                assert identifier == str(uuid5(namespace, "entity-body-v1:" + value["entityId"]))
                assert value["bodySchema"] == value["payloadSchema"] == 1
            organization = next(v for v in values.values() if v["entityType"] == "organizations")
            invoice = next(v for v in values.values() if v["entityType"] == "invoices")
            assert bytes.fromhex(organization["payload"]["row"]["logo_data"]["value"]) == b"\x00\xffprofile-logo"
            assert organization["payload"]["row"]["address"]["value"] == "Unicode Ä\x00adresse"
            assert invoice["payload"]["row"]["invoice_snapshot_json"]["value"] == ' { "legacy": "ä\\n\\u00fc", "same": 1, "same": 2 } '
            with describe_container(prepared.store, prepared.entries()) as container:
                output.append((container.manifest_hash, b"".join(container.iter_packets())))
            output_directory = prepared.store.directory
        assert not output_directory.exists()
    assert output[0] == output[1]
    assert snapshot.read_bytes() == before_bytes
    assert (snapshot.stat().st_ino, snapshot.stat().st_mtime_ns) == (before_stat.st_ino, before_stat.st_mtime_ns)
    with sqlite3.connect(snapshot) as connection:
        assert journal == {table: connection.execute(f'SELECT * FROM "{table}"').fetchall() for table in journal}


def test_live_generation_is_used_after_local_id_reuse(tmp_path):
    live = tmp_path / "live.db"
    db.initialize_database(live)
    with db.get_connection(live) as connection:
        connection.execute("INSERT INTO activity_types(id,name,hourly_rate_cents) VALUES(99,'old',100)")
        old = connection.execute("SELECT entity_uuid FROM sync_entities WHERE entity_type='activity_types' AND local_key='[99]' AND tombstone=0").fetchone()[0]
        connection.execute("DELETE FROM activity_types WHERE id=99")
        connection.execute("INSERT INTO activity_types(id,name,hourly_rate_cents) VALUES(99,'new',100)")
        current = connection.execute("SELECT entity_uuid FROM sync_entities WHERE entity_type='activity_types' AND local_key='[99]' AND tombstone=0").fetchone()[0]
    frozen = freeze(live, tmp_path / "snapshot.db")
    with compile_entity_snapshot(frozen, entry_namespace=uuid4()) as prepared:
        ids = {v["entityId"] for v in bodies(prepared).values()}
    assert old != current and current in ids and old not in ids


@pytest.mark.parametrize("suffix", ["-wal", "-shm", "-journal"])
def test_sidecars_are_rejected_without_touching_snapshot(snapshot, suffix):
    before = snapshot.read_bytes()
    Path(str(snapshot) + suffix).write_bytes(b"not a frozen snapshot")
    with pytest.raises(ValueError, match="sidecars"):
        with compile_entity_snapshot(snapshot, entry_namespace=uuid4()):
            pass
    assert snapshot.read_bytes() == before


@pytest.mark.parametrize("problem", ["schema", "missing", "orphan", "ambiguous", "uuid"])
def test_invalid_snapshot_is_rejected_without_repair(snapshot, problem):
    with sqlite3.connect(snapshot) as connection:
        if problem == "schema":
            connection.execute("DELETE FROM schema_migrations WHERE version=16")
        elif problem == "missing":
            connection.execute("DELETE FROM sync_entities WHERE entity_type='activity_types'")
        elif problem == "orphan":
            connection.execute("INSERT INTO sync_entities(entity_uuid,entity_type,local_key,generation) VALUES(?,'activity_types','[99999]',1)", (str(uuid4()),))
        elif problem == "ambiguous":
            connection.execute("DROP INDEX sync_entities_live")
            connection.execute("INSERT INTO sync_entities(entity_uuid,entity_type,local_key,generation) SELECT ?,entity_type,local_key,generation+1 FROM sync_entities WHERE entity_type='activity_types' AND tombstone=0", (str(uuid4()),))
        else:
            connection.execute("UPDATE sync_entities SET entity_uuid='not-a-uuid' WHERE entity_type='activity_types'")
            connection.execute("UPDATE sync_outbox SET entity_uuid='not-a-uuid' WHERE entity_type='activity_types'")
            connection.execute("UPDATE sync_inbox SET entity_uuid='not-a-uuid' WHERE entity_type='activity_types'")
    before = snapshot.read_bytes()
    with pytest.raises(ValueError):
        with compile_entity_snapshot(snapshot, entry_namespace=uuid4()):
            pass
    assert snapshot.read_bytes() == before


@pytest.mark.parametrize("kind", ["unsafe", "infinite", "large"])
def test_unsupported_numbers_and_sql_values_fail_without_truncation(tmp_path, kind):
    live = tmp_path / "live.db"
    db.initialize_database(live)
    with db.get_connection(live) as connection:
        if kind == "large":
            connection.execute("UPDATE organizations SET signature_json=? WHERE id=1", ('{"x":"' + 'x' * MAX_ENTITY_BYTES + '"}',))
        else:
            connection.execute("INSERT INTO activity_types(name,hourly_rate_cents) VALUES('number',?)", (9007199254740992 if kind == "unsafe" else float("inf"),))
    frozen = freeze(live, tmp_path / "snapshot.db")
    before = frozen.read_bytes()
    with pytest.raises(SnapshotUnsupportedError):
        with compile_entity_snapshot(frozen, entry_namespace=uuid4()):
            pass
    assert frozen.read_bytes() == before


def test_context_source_change_is_detected_and_outputs_are_private_and_closed(snapshot):
    namespace = uuid4()
    with pytest.raises(DocumentChangedError):
        with compile_entity_snapshot(snapshot, entry_namespace=namespace) as prepared:
            iterator = prepared.entries()
            next(iterator)
            directory = prepared.store.directory
            # Test-only external mutation. The compiler must not undo it.
            with snapshot.open("ab") as writer:
                writer.write(b"external change")
    assert not directory.exists()
    with pytest.raises(RuntimeError, match="closed"):
        next(iterator)
    with pytest.raises(RuntimeError, match="closed"):
        next(prepared.entries())


def test_iterator_error_cleans_only_own_output_and_rejects_symlink(snapshot, tmp_path):
    before = snapshot.read_bytes()
    with pytest.raises(RuntimeError, match="caller"):
        with compile_entity_snapshot(snapshot, entry_namespace=uuid4()) as prepared:
            directory = prepared.store.directory
            raise RuntimeError("caller")
    assert not directory.exists() and snapshot.read_bytes() == before
    link = tmp_path / "link.db"
    try:
        link.symlink_to(snapshot)
    except OSError:
        pytest.skip("Symlinks unavailable")
    with pytest.raises(ValueError):
        with compile_entity_snapshot(link, entry_namespace=uuid4()):
            pass


@pytest.mark.parametrize("value", [1.2345678901234567, 0.10000000000000002, 1.0000000000000002])
def test_real_values_preserve_native_binary_precision_on_legacy_json_renderers(tmp_path, monkeypatch, value):
    import backend.import_snapshot as compiler
    live = tmp_path / "live.db"
    db.initialize_database(live)
    activity = db.create_record("activity_types", {"name": "precision", "hourly_rate_cents": 100}, live)
    db.create_record("weekly_plan", {"weekday": 0, "activity_type_id": activity, "hours": value}, live)
    frozen = freeze(live, tmp_path / "frozen.db")
    with sqlite3.connect(frozen) as connection:
        expected = connection.execute("SELECT hours FROM weekly_plan").fetchone()[0]
    original = compiler._payload
    def legacy_json(connection, table):
        expression = original(connection, table)
        if table == "weekly_plan":
            return f"json_set(({expression}), '$.row.hours.value', CAST(printf('%.15g',r.hours) AS REAL))"
        return expression
    monkeypatch.setattr(compiler, "_payload", legacy_json)
    with compile_entity_snapshot(frozen, entry_namespace=uuid4()) as prepared:
        envelope = next(body for body in bodies(prepared).values() if body["entityType"] == "weekly_plan")
        assert envelope["payload"]["row"]["hours"]["value"].hex() == expected.hex() == value.hex()
