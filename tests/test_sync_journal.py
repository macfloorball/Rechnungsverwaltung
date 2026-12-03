import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import uuid

import pytest

from backend import database as db
from backend.backup_service import create_backup
from backend.backup_restore import restore_backup
from backend.storage_import import validate_database
from backend.sync_journal import ENTITY_KEYS, SyncConnection, acknowledge, receive, set_mode


@pytest.fixture
def path(tmp_path):
    value = tmp_path / "ttc.db"
    db.initialize_database(value)
    return value


def activate(path):
    with db.get_connection(path) as connection:
        set_mode(connection, "enabled", initial_snapshot=True)


def identity(connection, table, local_id):
    return connection.execute("SELECT entity_uuid FROM sync_entities WHERE entity_type=? AND local_key=? AND tombstone=0",
                              (table, json.dumps([local_id], separators=(",", ":")))).fetchone()[0]


def test_v15_migration_preserves_archives_and_final_snapshots(tmp_path, monkeypatch):
    path = tmp_path / "old.db"
    with monkeypatch.context() as patch:
        patch.setattr(db, "SCHEMA_VERSION", 15)
        patch.setattr(db, "migrate_sync_journal", lambda connection: None)
        db.initialize_database(path)
    with db.get_connection(path) as connection:
        connection.execute("UPDATE organizations SET logo_data=?,signature_json=? WHERE id=1", (b"\x00\xfflogo", '{"signature":"historical"}'))
        connection.execute("INSERT INTO invoices(organization_id,year,month,invoice_date,invoice_number,total_amount_cents,invoice_snapshot_json,logo_snapshot) VALUES(1,2026,1,'2026-01-31','01',3000,?,?)", ('{"name":"historical"}',b"\x00\xffpdf-logo"))
        connection.execute("UPDATE organizations SET is_archived=1 WHERE id=1")
        before = {table: connection.execute(f'SELECT * FROM "{table}"').fetchall() for table in ENTITY_KEYS}
    db.initialize_database(path)
    with db.get_connection(path) as connection:
        assert db.get_schema_version(connection) == 16
        assert before == {table: connection.execute(f'SELECT * FROM "{table}"').fetchall() for table in ENTITY_KEYS}
        assert connection.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == 0
        assert connection.execute("SELECT count(*) FROM sync_entities").fetchone()[0] == sum(map(len,before.values()))
        for value, in connection.execute("SELECT entity_uuid FROM sync_entities"):
            assert uuid.UUID(value).version == 4
        validate_database(connection, current=True)
    with monkeypatch.context() as patch:
        patch.setattr(db, "SCHEMA_VERSION", 15)
        with pytest.raises(ValueError):
            db.initialize_database(path)


def test_never_enabled_is_small_and_paused_keeps_journaling(path):
    with db.get_connection(path) as connection:
        connection.execute("UPDATE organizations SET logo_data=? WHERE id=1", (b"\x00\xff"*10000,))
        assert connection.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == 0
        with pytest.raises(ValueError,match="Snapshot"):
            set_mode(connection,"enabled")
        set_mode(connection,"enabled",initial_snapshot=True)
        payload = json.loads(connection.execute("SELECT payload_json FROM sync_outbox WHERE entity_type='organizations'").fetchone()[0])
        assert bytes.fromhex(payload["row"]["logo_data"]["value"]) == b"\x00\xff"*10000
        assert payload["row"]["logo_data"]["type"] == "blob"
    with db.get_connection(path) as connection:
        set_mode(connection,"paused")
        connection.execute("UPDATE organizations SET name='offline' WHERE id=1")
        assert connection.execute("SELECT count(*) FROM sync_outbox WHERE entity_type='organizations'").fetchone()[0] == 2
        with pytest.raises(ValueError):
            set_mode(connection,"never_enabled")


def test_real_transaction_groups_and_normalization(path):
    activate(path)
    with db.get_connection(path) as connection:
        connection.execute("INSERT INTO activity_types(id,name,hourly_rate_cents) VALUES(10,'A',1000)")
        connection.execute("INSERT INTO trainings(id,training_date,activity_type_id,hours,unit_rate_cents) VALUES(20,'2026-01-01',10,1,1000)")
        connection.execute("UPDATE trainings SET note='changed' WHERE id=20")
        rows = connection.execute("SELECT transaction_id,entity_type,payload_json FROM sync_outbox WHERE entity_type IN ('activity_types','trainings')").fetchall()
        assert len(rows) == 2
        assert len({row[0] for row in rows}) == 1
        training = json.loads(next(row[2] for row in rows if row[1] == "trainings"))
        assert training["row"]["organization_id"]["value"] == 1
        assert training["row"]["manually_modified"]["value"] == 1
        assert training["references"]["activity_type_id"] == identity(connection,"activity_types",10)
        assert training["references"]["organization_id"] == identity(connection,"organizations",1)
        first = rows[0][0]
        connection.execute("COMMIT")
        connection.execute("BEGIN")
        connection.execute("UPDATE trainings SET note='next transaction' WHERE id=20")
        second = connection.execute("SELECT transaction_id FROM sync_outbox WHERE entity_type='trainings' ORDER BY rowid DESC").fetchone()[0]
        assert second != first
        connection.execute("ROLLBACK")
    with db.get_connection(path) as connection:
        assert connection.execute("SELECT note FROM trainings WHERE id=20").fetchone()[0] == "changed"


def test_savepoints_context_and_executescript_form_distinct_groups(path):
    activate(path)
    with db.get_connection(path) as connection:
        for number in range(2):
            connection.execute("SAVEPOINT outer_write")
            connection.execute("UPDATE organizations SET name=? WHERE id=1", (str(number),))
            connection.execute("RELEASE outer_write")
        with connection:
            connection.execute("UPDATE organizations SET name='context' WHERE id=1")
        connection.executescript("BEGIN; UPDATE organizations SET name='script' WHERE id=1; COMMIT;")
        connection.executescript("UPDATE organizations SET name='bare1' WHERE id=1; UPDATE organizations SET name='bare2' WHERE id=1;")
        rows = connection.execute("SELECT transaction_id FROM sync_outbox WHERE entity_type='organizations'").fetchall()
        assert len(rows) == 7
        assert len({row[0] for row in rows}) == 7


def test_rollback_cascade_and_id_reuse_keep_historical_references(path):
    activate(path)
    with db.get_connection(path) as connection:
        connection.execute("INSERT INTO activity_types(id,name,hourly_rate_cents) VALUES(7,'A',1000)")
        connection.execute("INSERT INTO trainings(id,organization_id,training_date,activity_type_id,hours,unit_rate_cents) VALUES(9,1,'2026-01-01',7,1,1000)")
        original_uuid = identity(connection,"activity_types",7)
    with db.get_connection(path) as connection:
        connection.execute("DELETE FROM trainings WHERE id=9")
        connection.execute("DELETE FROM activity_types WHERE id=7")
        connection.execute("INSERT INTO activity_types(id,name,hourly_rate_cents) VALUES(7,'New',2000)")
        assert identity(connection,"activity_types",7) != original_uuid
        assert connection.execute("SELECT tombstone FROM sync_entities WHERE entity_uuid=?", (original_uuid,)).fetchone()[0] == 1
        payload = json.loads(connection.execute("SELECT payload_json FROM sync_outbox WHERE entity_type='trainings' AND operation='upsert'").fetchone()[0])
        assert payload["references"]["activity_type_id"] == original_uuid
        connection.execute("INSERT INTO invoices(id,organization_id,year,month,invoice_date,total_amount_cents) VALUES(20,1,2026,1,'2026-01-31',1000)")
        connection.execute("INSERT INTO invoice_items(id,organization_id,invoice_id,description,training_date,hours,unit_rate_cents,amount_cents) VALUES(30,1,20,'A','2026-01-01',1,1000,1000)")
    with db.get_connection(path) as connection:
        connection.execute("DELETE FROM invoices WHERE id=20")
        assert connection.execute("SELECT tombstone FROM sync_entities WHERE entity_type='invoice_items' AND local_key='[30]'").fetchone()[0] == 1
        assert connection.execute("SELECT operation FROM sync_outbox WHERE entity_type='invoice_items' ORDER BY rowid DESC").fetchone()[0] == "delete"
    with pytest.raises(RuntimeError):
        with db.get_connection(path) as connection:
            connection.execute("UPDATE organizations SET name='rolled back' WHERE id=1")
            raise RuntimeError()
    with db.get_connection(path) as connection:
        assert connection.execute("SELECT count(*) FROM sync_outbox WHERE payload_json LIKE '%rolled back%'").fetchone()[0] == 0


def test_inbox_atomic_idempotent_no_echo_and_invoice_quarantine(path):
    activate(path)
    op, entity = str(uuid.uuid4()), str(uuid.uuid4())
    def apply(connection,payload):
        connection.execute("UPDATE organizations SET name=? WHERE id=1", (payload["name"],))
    with db.get_connection(path) as connection:
        before = connection.execute("SELECT count(*) FROM sync_outbox").fetchone()[0]
        assert receive(connection,op,"organizations",entity,{"name":"remote"},apply=apply) == "applied"
        assert receive(connection,op,"organizations",entity,{"name":"remote"},apply=lambda *_: pytest.fail("reapplied")) == "applied"
        assert connection.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == before
        with pytest.raises(ValueError, match="anderem Inhalt"):
            receive(connection,op,"organizations",entity,{"name":"other"},apply=apply)
        invoice_op = str(uuid.uuid4())
        assert receive(connection,invoice_op,"invoices",str(uuid.uuid4()),{},apply=lambda *_: pytest.fail("invoice overwritten")) == "quarantined"
        failed_op = str(uuid.uuid4())
        def fail(connection,payload):
            apply(connection,payload)
            raise RuntimeError("crash")
        with pytest.raises(RuntimeError):
            receive(connection,failed_op,"organizations",entity,{"name":"must rollback"},apply=fail)
        assert connection.execute("SELECT name FROM organizations WHERE id=1").fetchone()[0] == "remote"
        assert connection.execute("SELECT 1 FROM sync_inbox WHERE operation_id=?",(failed_op,)).fetchone() is None
        connection.execute("UPDATE organizations SET name='local again' WHERE id=1")
        assert connection.execute("SELECT count(*) FROM sync_outbox").fetchone()[0] == before+1


def test_ack_idempotent_and_tombstones_retained(path):
    activate(path)
    with db.get_connection(path) as connection:
        op = connection.execute("SELECT operation_id FROM sync_outbox WHERE entity_type='organizations' LIMIT 1").fetchone()[0]
        acknowledge(connection,op,1)
        acknowledge(connection,op,1)
        with pytest.raises(ValueError):
            acknowledge(connection,op,2)
        assert connection.execute("SELECT server_version FROM sync_entities WHERE entity_type='organizations'").fetchone()[0] == 1
        assert connection.execute("SELECT status FROM sync_outbox WHERE operation_id=?",(op,)).fetchone()[0] == "acknowledged"


@pytest.mark.parametrize("commit",[False,True])
def test_process_exit_preserves_atomicity(path,commit):
    activate(path)
    script = """
import os,sys
from pathlib import Path
from backend.database import get_connection
with get_connection(Path(sys.argv[1])) as c:
 c.execute("UPDATE organizations SET name='crash-test' WHERE id=1")
 if sys.argv[2]=='True': c.commit()
 os._exit(0)
"""
    subprocess.run([sys.executable,"-c",script,str(path),str(commit)],check=True,env=os.environ.copy())
    with db.get_connection(path) as connection:
        assert (connection.execute("SELECT name FROM organizations WHERE id=1").fetchone()[0] == "crash-test") is commit
        assert bool(connection.execute("SELECT 1 FROM sync_outbox WHERE payload_json LIKE '%crash-test%'").fetchone()) is commit


def test_backup_restore_preserves_uuid_inbox_and_outbox(path,tmp_path):
    activate(path)
    docs=tmp_path/"documents"; docs.mkdir(); (docs/"synthetic.pdf").write_bytes(b"%PDF-test")
    with db.get_connection(path) as connection:
        receive(connection,str(uuid.uuid4()),"organizations",str(uuid.uuid4()),{"synthetic":True})
        before = {table: connection.execute(f"SELECT * FROM {table}").fetchall() for table in ("sync_entities","sync_inbox","sync_outbox","sync_settings")}
    archive = create_backup(path,docs,tmp_path/"backups")
    target=tmp_path/"restored"
    restore_backup(archive,target,confirmed=True,current_database=path,current_documents=docs,safety_directory=tmp_path/"safety")
    db.initialize_database(target/"ttc.db")
    with db.get_connection(target/"ttc.db") as connection:
        assert before == {table: connection.execute(f"SELECT * FROM {table}").fetchall() for table in before}
    assert (target/"documents"/"synthetic.pdf").read_bytes() == b"%PDF-test"


def test_corrupt_sync_schema_and_unmanaged_writer_fail_closed(path):
    with sqlite3.connect(path) as raw:
        with pytest.raises(sqlite3.OperationalError,match="sync_"):
            raw.execute("UPDATE organizations SET name='unmanaged' WHERE id=1")
        assert raw.execute("SELECT name FROM organizations WHERE id=1").fetchone()[0] != "unmanaged"
    with db.get_connection(path) as connection:
        connection.execute("DROP TRIGGER sync_organizations_update")
    with pytest.raises(ValueError,match="Trigger"):
        db.initialize_database(path)
