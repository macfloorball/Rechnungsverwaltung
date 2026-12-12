"""Compile an explicitly selected frozen schema-16 snapshot without changing it.

Live/WAL databases must first be backed up and closed outside this module.
Only private temporary envelopes and their descriptor index are written here.
"""
from contextlib import closing, contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import stat
import tempfile
from uuid import UUID, RFC_4122, uuid5

from backend.database import get_schema_version
from backend.document_errors import DocumentChangedError
from backend.document_storage import DocumentIdentity, DocumentStore
from backend.storage_import import validate_database
from backend.sync_journal import ENTITY_KEYS, _key, _payload, validate as validate_journal

SCHEMA_VERSION = 16
MAX_ENTITY_BYTES = 8 * 1024 * 1024
MAX_SAFE_INTEGER = 9007199254740991
CHUNK_BYTES = 65536


class SnapshotUnsupportedError(ValueError):
    """The selected snapshot needs a codec/runtime capability not supported yet."""


def _uuid(value):
    try:
        parsed = value if isinstance(value, UUID) else UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Invalid snapshot UUID") from None
    if (parsed.variant != RFC_4122 or parsed.version not in range(1, 9)
            or (not isinstance(value, UUID) and str(parsed) != value)):
        raise ValueError("Invalid snapshot UUID")
    return parsed


def _no_sidecars(path):
    if any(Path(str(path) + suffix).exists() or Path(str(path) + suffix).is_symlink()
           for suffix in ("-wal", "-shm", "-journal")):
        raise ValueError("Snapshot must be closed and have no SQLite sidecars")


def _fingerprint(path):
    _no_sidecars(path)
    selected = path.lstat()
    if not stat.S_ISREG(selected.st_mode):
        raise ValueError("Snapshot must be a regular non-symlink file")
    identity = DocumentIdentity.from_stat(selected)
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(path, flags), "rb") as reader:
        if DocumentIdentity.from_stat(os.fstat(reader.fileno())) != identity:
            raise DocumentChangedError("Snapshot source changed")
        digest, size = hashlib.sha256(), 0
        for chunk in iter(lambda: reader.read(CHUNK_BYTES), b""):
            size += len(chunk)
            if size > identity.size:
                raise DocumentChangedError("Snapshot source changed")
            digest.update(chunk)
        if (size != identity.size or DocumentIdentity.from_stat(os.fstat(reader.fileno())) != identity
                or DocumentIdentity.from_stat(path.lstat()) != identity):
            raise DocumentChangedError("Snapshot source changed")
    _no_sidecars(path)
    return identity, digest.hexdigest()


def _unchanged(path, expected):
    if _fingerprint(path) != expected:
        raise DocumentChangedError("Snapshot source changed")


def _validate_identities(connection):
    for kind, identifier in connection.execute("SELECT entity_type,entity_uuid FROM sync_entities WHERE tombstone=0"):
        if kind not in ENTITY_KEYS:
            raise ValueError("Unsupported active snapshot entity type")
        _uuid(identifier)
    for table in ENTITY_KEYS:
        if connection.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0] != connection.execute(
                "SELECT count(*) FROM sync_entities WHERE entity_type=? AND tombstone=0", (table,)).fetchone()[0]:
            raise ValueError("Snapshot row and identity counts differ")
        if connection.execute(f"""SELECT 1 FROM "{table}" r WHERE
            (SELECT count(*) FROM sync_entities e WHERE e.entity_type=?
             AND e.local_key={_key(table, 'r')} AND e.tombstone=0)!=1 LIMIT 1""", (table,)).fetchone():
            raise ValueError("Snapshot requires exactly one live UUID per row")
        # _payload uses column identifiers from PRAGMA; reject unsupported
        # identifiers before constructing expressions from untrusted schema.
        if any(not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", row[1])
               for row in connection.execute(f'PRAGMA table_info("{table}")')):
            raise ValueError("Unsupported snapshot column identifier")


def _safe_numbers(payload):
    for scalar in payload["row"].values():
        value = scalar["value"]
        if type(value) is int and abs(value) > MAX_SAFE_INTEGER:
            raise SnapshotUnsupportedError("Snapshot integer exceeds JavaScript safe integer support")
        if type(value) is float and not math.isfinite(value):
            raise SnapshotUnsupportedError("Snapshot contains nonfinite numbers")
    for value in payload["references"].values():
        if value is not None:
            _uuid(value)


def _write_envelope(store, name, envelope):
    encoder = json.JSONEncoder(sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    def write(writer):
        size = 0
        for part in encoder.iterencode(envelope):
            chunk = part.encode("utf-8")
            size += len(chunk)
            if size > MAX_ENTITY_BYTES:
                raise SnapshotUnsupportedError("Entity envelope exceeds the 8 MiB codec limit")
            writer.write(chunk)
    store.write_new_with_identity(name, write)


class PreparedSnapshot:
    schema_version = SCHEMA_VERSION

    def __init__(self, store, index, count, fingerprint, namespace):
        self.store, self._index = store, index
        self.entity_count = count
        self.source_identity, self.source_hash = fingerprint
        self.entry_namespace = str(namespace)
        self._closed = False
        self._cursors = set()

    def entries(self):
        if self._closed:
            raise RuntimeError("Prepared snapshot is closed")
        cursor = self._index.execute("SELECT entry_id,entity_type,name FROM entries ORDER BY ordinal")
        self._cursors.add(cursor)
        try:
            while True:
                if self._closed:
                    raise RuntimeError("Prepared snapshot is closed")
                row = cursor.fetchone()
                if row is None:
                    return
                yield {"entry_id": row[0], "entry_type": row[1], "name": row[2]}
        finally:
            self._cursors.discard(cursor)
            try:
                cursor.close()
            except sqlite3.Error:
                pass

    def close(self):
        self._closed = True
        for cursor in tuple(self._cursors):
            cursor.close()
        self._cursors.clear()


@contextmanager
def compile_entity_snapshot(snapshot_db, *, entry_namespace):
    """Compile one frozen, standalone snapshot; never select the active DB.

    The private context must enclose all container description/packet iterations.
    UUID5 entry IDs are derived from caller namespace and existing entity UUIDs.
    """
    namespace = _uuid(entry_namespace)
    source = Path(snapshot_db).absolute()
    fingerprint = _fingerprint(source)
    try:
        with tempfile.TemporaryDirectory(prefix="ttc-entity-snapshot-") as temporary:
            root = Path(temporary)
            store = DocumentStore(root / "entities")
            prepared = None
            with closing(sqlite3.connect(root / "index.sqlite3")) as index:
                index.execute("CREATE TABLE entries(ordinal INTEGER PRIMARY KEY, entity_type TEXT, local_key TEXT, entity_uuid TEXT UNIQUE, entry_id TEXT UNIQUE, name TEXT UNIQUE, UNIQUE(entity_type,local_key))")
                # immutable=1 is safe ONLY because this API requires a frozen,
                # private, sidecar-free snapshot and verifies it before/after.
                with closing(sqlite3.connect(source.as_uri() + "?mode=ro&immutable=1", uri=True)) as connection:
                    if not hasattr(connection, "setlimit") or not hasattr(sqlite3, "SQLITE_LIMIT_LENGTH"):
                        raise SnapshotUnsupportedError("SQLite runtime lacks required value-length limits")
                    connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, MAX_ENTITY_BYTES)
                    connection.execute("PRAGMA query_only=ON")
                    connection.execute("PRAGMA trusted_schema=OFF")
                    connection.execute("BEGIN")
                    if get_schema_version(connection) != SCHEMA_VERSION:
                        raise ValueError("Snapshot must already use schema 16")
                    validate_database(connection, current=True)
                    validate_journal(connection)
                    _validate_identities(connection)
                    count = 0
                    for table in ENTITY_KEYS:
                        # Sort only small identity metadata. Including _payload
                        # in this query could materialize every large JSON in
                        # SQLite's sorter before Python receives the first row.
                        query = "SELECT entity_uuid,local_key FROM sync_entities WHERE entity_type=? AND tombstone=0 ORDER BY entity_uuid"
                        expression = _payload(connection, table)
                        # Read numeric values through SQLite's native interface:
                        # older JSON renderers round REAL values to 15 digits.
                        numeric_columns = [column[1] for column in connection.execute(f'PRAGMA table_info("{table}")')
                                           if column[2].upper() in {"INTEGER", "REAL"}]
                        numeric_projection = "".join(f',r."{column}"' for column in numeric_columns)
                        condition = " AND ".join(f'r."{column}" IS ?' for column in ENTITY_KEYS[table])
                        for identifier, local_key in connection.execute(query, (table,)):
                            entity_id = str(_uuid(identifier))
                            key_values = json.loads(local_key)
                            if not isinstance(key_values, list) or len(key_values) != len(ENTITY_KEYS[table]):
                                raise ValueError("Invalid snapshot local key")
                            row = connection.execute(f'SELECT {expression}{numeric_projection} FROM "{table}" r WHERE {condition}', key_values).fetchone()
                            if row is None:
                                raise ValueError("Snapshot row disappeared")
                            raw = row[0]
                            for value in row[1:]:
                                if isinstance(value, float) and not math.isfinite(value):
                                    raise SnapshotUnsupportedError("Non-finite snapshot number")
                            payload = json.loads(raw)
                            for column, value in zip(numeric_columns, row[1:]):
                                scalar = payload["row"][column]
                                expected_type = "null" if value is None else "real" if type(value) is float else "integer" if type(value) is int else None
                                if scalar["type"] != expected_type:
                                    raise ValueError("Snapshot numeric type mismatch")
                                scalar["value"] = value
                            _safe_numbers(payload)
                            entry_id = str(uuid5(namespace, "entity-body-v1:" + entity_id))
                            name = entry_id + ".json"
                            _write_envelope(store, name, {"bodySchema": 1, "payloadSchema": 1,
                                "entityId": entity_id, "entityType": table, "payload": payload})
                            count += 1
                            if count > MAX_SAFE_INTEGER:
                                raise SnapshotUnsupportedError("Snapshot entry count exceeds codec support")
                            try:
                                index.execute("INSERT INTO entries VALUES(?,?,?,?,?,?)", (count, table, local_key, entity_id, entry_id, name))
                            except sqlite3.IntegrityError:
                                raise ValueError("Snapshot identities are ambiguous") from None
                    _unchanged(source, fingerprint)
                    index.commit()
                    prepared = PreparedSnapshot(store, index, count, fingerprint, namespace)
                    try:
                        yield prepared
                    finally:
                        prepared.close()
    except sqlite3.DataError as error:
        raise SnapshotUnsupportedError("SQLite value exceeds the 8 MiB codec limit") from error
    finally:
        _unchanged(source, fingerprint)
