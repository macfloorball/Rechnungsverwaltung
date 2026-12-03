"""Provider-neutral local identity and transactional change journal (schema 16).

No network, credentials or automatic activation. All business writes, including
SQL and cascades, are captured by triggers in the writer's transaction.
"""
from contextlib import contextmanager
import hashlib
import json
import sqlite3
import uuid


ENTITY_KEYS = {
    **{table: ("id",) for table in (
        "organizations", "activity_types", "weekly_plan", "trainings", "invoices", "invoice_items",
    )},
    "weekly_plan_months": ("organization_id", "month_start"),
    "invoice_counters": ("organization_id", "year"),
    "invoice_number_retired": ("organization_id", "year", "serial"),
    "invoice_number_legacy_floors": ("organization_id",),
}
PAYLOAD_SCHEMA = 1
_UUID_SQL = """lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' ||
substr(hex(randomblob(2)),2) || '-' || substr('89ab',(random() & 3)+1,1) ||
substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))"""


class SyncConnection(sqlite3.Connection):
    """One group per real outer SQLite transaction; savepoints keep the group."""
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._sync_group = None
        self._sync_remote_depth = 0
        self.create_function("sync_transaction_id", 0, self._transaction_id)
        self.create_function("sync_is_remote", 0, lambda: int(self._sync_remote_depth > 0))
        self.set_trace_callback(self._trace_transaction)

    def _transaction_id(self):
        if self._sync_group is None:
            self._sync_group = str(uuid.uuid4())
        return self._sync_group

    def _trace_transaction(self, statement):
        sql = statement.strip().upper().rstrip(";")
        if (sql.startswith("BEGIN") or sql in {"COMMIT", "END", "ROLLBACK"}
                or (sql.startswith("SAVEPOINT ") and not self.in_transaction)):
            self._sync_group = None

    def execute(self, *args, **kwargs):
        try:
            return super().execute(*args, **kwargs)
        finally:
            if not self.in_transaction:
                self._sync_group = None

    def executescript(self, script):
        # sqlite3's executescript runs bare statements in autocommit mode.
        # Execute complete SQL statements individually so each real standalone
        # transaction resets its group, while explicit BEGIN/savepoints survive.
        self.commit()
        isolation = self.isolation_level
        self.isolation_level = None
        try:
            statement = ""
            for character in script:
                statement += character
                if character == ";" and sqlite3.complete_statement(statement):
                    self.execute(statement)
                    statement = ""
            if statement.strip():
                self.execute(statement)
            return self.cursor()
        finally:
            self.isolation_level = isolation


def _key(table, prefix):
    return "json_array(" + ",".join(f'{prefix}."{column}"' for column in ENTITY_KEYS[table]) + ")"


def _payload(connection, table, prefix="r"):
    # Wrap every scalar with its SQLite type. BLOBs use explicit hex, preserving
    # logos byte-for-byte; JSON text cannot be confused with a BLOB marker.
    parts = []
    for row in connection.execute(f'PRAGMA table_info("{table}")'):
        column = row[1]
        field = f'{prefix}."{column}"'
        parts.extend((f"'{column}'", f"json_object('type',typeof({field}),'value',CASE WHEN typeof({field})='blob' THEN hex({field}) ELSE {field} END)"))
    references = []
    for relation in connection.execute(f'PRAGMA foreign_key_list("{table}")'):
        target, column, target_column = relation[2], relation[3], relation[4]
        if target not in ENTITY_KEYS or ENTITY_KEYS[target] != (target_column,):
            continue
        references.extend((f"'{column}'", f"(SELECT entity_uuid FROM sync_entities WHERE entity_type='{target}' AND local_key=json_array({prefix}.\"{column}\") AND tombstone=0)"))
    return "json_object('row',json_object(" + ",".join(parts) + "),'references',json_object(" + ",".join(references) + "))"


def _capture_sql(connection, table, ref, deleted=False):
    key = _key(table, ref)
    if deleted:
        # A retained identity is the tombstone. Never recycle it for a new row
        # with the same numeric/composite key.
        mutate = f"""UPDATE sync_entities SET revision=revision+1, tombstone=1,
          deleted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE entity_type='{table}' AND local_key={key} AND tombstone=0;"""
        payload = "NULL"
        identity = f"e.entity_type='{table}' AND e.local_key={key} AND e.tombstone=1 AND e.generation=(SELECT max(generation) FROM sync_entities WHERE entity_type='{table}' AND local_key={key})"
    else:
        mutate = f"""INSERT INTO sync_entities(entity_uuid,entity_type,local_key,generation)
          SELECT {_UUID_SQL},'{table}',{key},
            COALESCE((SELECT max(generation)+1 FROM sync_entities WHERE entity_type='{table}' AND local_key={key}),1)
          WHERE NOT EXISTS(SELECT 1 FROM sync_entities WHERE entity_type='{table}' AND local_key={key} AND tombstone=0);
          UPDATE sync_entities SET revision=revision+1 WHERE entity_type='{table}' AND local_key={key} AND tombstone=0;"""
        condition = " AND ".join(f'r."{column}"={ref}."{column}"' for column in ENTITY_KEYS[table])
        payload = f'(SELECT {_payload(connection, table)} FROM "{table}" r WHERE {condition})'
        identity = f"e.entity_type='{table}' AND e.local_key={key} AND e.tombstone=0"
    operation = "delete" if deleted else "upsert"
    return mutate + f"""
      INSERT INTO sync_outbox(operation_id,transaction_id,entity_uuid,entity_type,operation,
        base_version,revision,payload_schema,payload_json)
      SELECT {_UUID_SQL},sync_transaction_id(),e.entity_uuid,e.entity_type,'{operation}',
        e.server_version,e.revision,1,{payload} FROM sync_entities e
      WHERE {identity} AND (SELECT mode FROM sync_settings WHERE id=1) IN ('enabled','paused')
        AND sync_is_remote()=0
      ON CONFLICT(transaction_id,entity_uuid) DO UPDATE SET
        operation=excluded.operation,revision=excluded.revision,payload_json=excluded.payload_json;
    """


def migrate(connection):
    if connection.execute("SELECT max(version) FROM schema_migrations").fetchone()[0] != 15:
        return
    connection.execute("BEGIN IMMEDIATE")
    try:
        statements = [
            """CREATE TABLE sync_settings(id INTEGER PRIMARY KEY CHECK(id=1),
                mode TEXT NOT NULL CHECK(mode IN ('never_enabled','enabled','paused')))""",
            "INSERT INTO sync_settings VALUES(1,'never_enabled')",
            """CREATE TABLE sync_entities(
                entity_uuid TEXT PRIMARY KEY, entity_type TEXT NOT NULL, local_key TEXT NOT NULL,
                generation INTEGER NOT NULL CHECK(generation>0),
                revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
                server_version INTEGER NOT NULL DEFAULT 0 CHECK(server_version>=0),
                tombstone INTEGER NOT NULL DEFAULT 0 CHECK(tombstone IN(0,1)), deleted_at TEXT,
                UNIQUE(entity_type,local_key,generation))""",
            "CREATE UNIQUE INDEX sync_entities_live ON sync_entities(entity_type,local_key) WHERE tombstone=0",
            """CREATE TABLE sync_outbox(
                operation_id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL,
                entity_uuid TEXT NOT NULL REFERENCES sync_entities(entity_uuid), entity_type TEXT NOT NULL,
                operation TEXT NOT NULL CHECK(operation IN('upsert','delete')),
                base_version INTEGER NOT NULL, revision INTEGER NOT NULL,
                payload_schema INTEGER NOT NULL CHECK(payload_schema=1), payload_json TEXT,
                created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','acknowledged')),
                acknowledged_version INTEGER,
                UNIQUE(transaction_id,entity_uuid))""",
            "CREATE INDEX sync_outbox_pending ON sync_outbox(status,created_at)",
            """CREATE TABLE sync_inbox(
                operation_id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, entity_type TEXT NOT NULL,
                entity_uuid TEXT NOT NULL, payload_schema INTEGER NOT NULL CHECK(payload_schema=1),
                payload_json TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN('pending','quarantined','applied')),
                received_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')))""",
        ]
        for statement in statements:
            connection.execute(statement)
        for table in ENTITY_KEYS:
            connection.execute(f"""INSERT INTO sync_entities(entity_uuid,entity_type,local_key,generation)
                SELECT {_UUID_SQL},'{table}',{_key(table,'r')},1 FROM "{table}" r""")
            for operation in ("insert", "update", "delete"):
                ref = "OLD" if operation == "delete" else "NEW"
                body = ""
                if operation == "update":
                    # Preserve the old identity if a primary/composite key changes.
                    old_key, new_key = _key(table, "OLD"), _key(table, "NEW")
                    # Key updates are uncommon, but identity changes must never be
                    # mistaken for a second live representation of the old key.
                    body = _capture_sql(connection, table, "OLD", True).replace(
                        "WHERE entity_type=", f"WHERE {old_key}!={new_key} AND entity_type=", 1
                    )
                    # Do not journal an unchanged key as a delete.
                    body = body.replace(
                        f"WHERE e.entity_type='{table}'", f"WHERE {old_key}!={new_key} AND e.entity_type='{table}'", 1
                    )
                body += _capture_sql(connection, table, ref, operation == "delete")
                connection.execute(f'CREATE TRIGGER sync_{table}_{operation} AFTER {operation.upper()} ON "{table}" BEGIN {body} END')
        connection.execute("INSERT INTO schema_migrations(version) VALUES(16)")
        connection.commit()
    except Exception:
        connection.rollback()
        raise


@contextmanager
def _atomic(connection):
    """A savepoint works both inside and outside an existing transaction."""
    connection.execute("SAVEPOINT sync_journal_operation")
    try:
        yield
        connection.execute("RELEASE sync_journal_operation")
    except Exception:
        connection.execute("ROLLBACK TO sync_journal_operation")
        connection.execute("RELEASE sync_journal_operation")
        raise


def set_mode(connection, mode, *, initial_snapshot=False):
    if mode not in {"enabled", "paused"}:
        raise ValueError("Ein eingerichtetes Sync-Journal darf nicht auf nie aktiviert zurückgesetzt werden")
    with _atomic(connection):
        current = connection.execute("SELECT mode FROM sync_settings WHERE id=1").fetchone()[0]
        if current == "never_enabled" and not initial_snapshot:
            raise ValueError("Erstaktivierung erfordert einen atomaren initialen Snapshot")
        connection.execute("UPDATE sync_settings SET mode=? WHERE id=1", (mode,))
        if current == "never_enabled":
            for table in ENTITY_KEYS:
                connection.execute(f"""INSERT INTO sync_outbox(operation_id,transaction_id,entity_uuid,
                    entity_type,operation,base_version,revision,payload_schema,payload_json)
                    SELECT {_UUID_SQL},sync_transaction_id(),e.entity_uuid,e.entity_type,'upsert',
                      e.server_version,e.revision,1,{_payload(connection,table)}
                    FROM "{table}" r JOIN sync_entities e ON e.entity_type='{table}'
                      AND e.local_key={_key(table,'r')} AND e.tombstone=0""")


def acknowledge(connection, operation_id, server_version):
    if type(server_version) is not int or server_version < 1:
        raise ValueError("Ungültige Serverversion")
    with _atomic(connection):
        row = connection.execute("SELECT entity_uuid,status,acknowledged_version FROM sync_outbox WHERE operation_id=?", (operation_id,)).fetchone()
        if not row:
            raise ValueError("Unbekannte Sync-Operation")
        if row[1] == "acknowledged":
            if row[2] != server_version:
                raise ValueError("Widersprüchliche Bestätigung")
            return
        connection.execute("UPDATE sync_outbox SET status='acknowledged',acknowledged_version=? WHERE operation_id=?", (server_version, operation_id))
        connection.execute("UPDATE sync_entities SET server_version=max(server_version,?) WHERE entity_uuid=?", (server_version,row[0]))


def receive(connection, operation_id, entity_type, entity_uuid, payload, *, apply=None):
    """Durably deduplicate incoming envelopes; business merge belongs to #93.

    apply(connection, payload) is a trusted internal integration callback, never
    client SQL. Invoice aggregates remain quarantined, regardless of callback.
    """
    if not isinstance(connection, SyncConnection) or entity_type not in ENTITY_KEYS:
        raise ValueError("Nicht unterstützter Sync-Kontext")
    uuid.UUID(operation_id)
    uuid.UUID(entity_uuid)
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    digest = hashlib.sha256(json.dumps([entity_type,entity_uuid,PAYLOAD_SCHEMA,encoded], separators=(",", ":")).encode()).hexdigest()
    with _atomic(connection):
        existing = connection.execute("SELECT content_hash,status FROM sync_inbox WHERE operation_id=?", (operation_id,)).fetchone()
        if existing:
            if existing[0] != digest:
                raise ValueError("Operation-ID wurde mit anderem Inhalt wiederverwendet")
            if existing[1] != "pending" or apply is None:
                return existing[1]
        else:
            connection.execute("INSERT INTO sync_inbox(operation_id,content_hash,entity_type,entity_uuid,payload_schema,payload_json,status) VALUES(?,?,?,?,1,?,'pending')", (operation_id,digest,entity_type,entity_uuid,encoded))
        if entity_type in {"invoices", "invoice_items"}:
            state = "quarantined"
        elif apply is None:
            state = "pending"
        else:
            connection._sync_remote_depth += 1
            try:
                apply(connection, payload)
            finally:
                connection._sync_remote_depth -= 1
            state = "applied"
        connection.execute("UPDATE sync_inbox SET status=? WHERE operation_id=?", (state,operation_id))
        return state


def validate(connection):
    required = {
        "sync_settings": {"id", "mode"},
        "sync_entities": {"entity_uuid", "entity_type", "local_key", "generation", "revision", "server_version", "tombstone", "deleted_at"},
        "sync_outbox": {"operation_id", "transaction_id", "entity_uuid", "entity_type", "operation", "base_version", "revision", "payload_schema", "payload_json", "created_at", "status", "acknowledged_version"},
        "sync_inbox": {"operation_id", "content_hash", "entity_type", "entity_uuid", "payload_schema", "payload_json", "status", "received_at"},
    }
    for table, columns in required.items():
        if not columns <= {row[1] for row in connection.execute(f'PRAGMA table_info("{table}")')}:
            raise ValueError("Sync-Schema ist unvollständig")
    if connection.execute("SELECT id,mode FROM sync_settings").fetchall() not in (
        [(1,"never_enabled")], [(1,"enabled")], [(1,"paused")],
    ):
        raise ValueError("Sync-Zustand ist ungültig")
    triggers = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='trigger'")}
    for table in ENTITY_KEYS:
        if not {f"sync_{table}_{op}" for op in ("insert","update","delete")} <= triggers:
            raise ValueError("Atomare Sync-Trigger fehlen")
        if connection.execute(f"""SELECT 1 FROM "{table}" r LEFT JOIN sync_entities e
            ON e.entity_type='{table}' AND e.local_key={_key(table,'r')} AND e.tombstone=0
            WHERE e.entity_uuid IS NULL LIMIT 1""").fetchone():
            raise ValueError("Stabile Sync-Identität fehlt")
        if connection.execute(f"""SELECT 1 FROM sync_entities e WHERE e.entity_type='{table}' AND e.tombstone=0
            AND NOT EXISTS(SELECT 1 FROM "{table}" r WHERE e.local_key={_key(table,'r')}) LIMIT 1""").fetchone():
            raise ValueError("Verwaiste aktive Sync-Identität")
