"""Read-only inventory of an explicitly frozen snapshot and document directory.

This produces private validated copies, not upload authority or file bindings.
Inline database values and unowned documents are never rewritten or removed.
"""
from contextlib import closing, contextmanager
import base64
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import stat
import tempfile
from uuid import uuid5

from backend.database import get_schema_version
from backend.document_errors import DocumentChangedError
from backend.document_storage import DocumentIdentity, DocumentStore
from backend.file_transfer import receive_file, PDF_MAX_BYTES, IMAGE_MAX_BYTES
from backend.import_snapshot import (_fingerprint, _unchanged, _uuid, _validate_identities,
    MAX_ENTITY_BYTES, CHUNK_BYTES)
from backend.invoice_documents import invoice_document_name
from backend.storage_import import validate_database
from backend.sync_journal import validate as validate_journal


def _json(value):
    if not isinstance(value, str):
        raise ValueError("Asset JSON must be a string")
    # Scan structure before allocating the decoded JSON tree. Historical TEXT
    # is never reserialized; only security-relevant asset keys reject ambiguity.
    position, nodes = 0, 0
    length = len(value)
    def whitespace():
        nonlocal position
        while position < length and value[position] in " \t\r\n":
            position += 1
    def string(key=False):
        nonlocal position
        start = position
        position += 1
        while position < length:
            character = value[position]
            position += 1
            if character == '"':
                token = value[start:position] if key else None
                if key:
                    if len(token.encode("utf-8")) > 1024:
                        raise ValueError("JSON key unsupported")
                    return json.loads(token)
                return
            if character == "\\":
                position += 1
            if key and position - start > 1024:
                raise ValueError("JSON key unsupported")
        raise ValueError("Unterminated JSON string")
    def parse(depth):
        nonlocal position, nodes
        nodes += 1
        if depth > 32 or nodes > 4096:
            raise ValueError("JSON structure unsupported")
        whitespace()
        if position >= length:
            raise ValueError("Missing JSON value")
        token = value[position]
        if token == '"':
            string()
        elif token in "{[":
            position += 1
            closing = "}" if token == "{" else "]"
            whitespace()
            if position < length and value[position] == closing:
                position += 1
                return
            count, critical = 0, set()
            while True:
                count += 1
                if count > 256:
                    raise ValueError("JSON container unsupported")
                whitespace()
                if token == "{":
                    if position >= length or value[position] != '"':
                        raise ValueError("Invalid JSON key")
                    key = string(True)
                    if key in {"signature_json", "data_base64"}:
                        if key in critical:
                            raise ValueError("Ambiguous asset JSON key")
                        critical.add(key)
                    whitespace()
                    if position >= length or value[position] != ":":
                        raise ValueError("Missing JSON colon")
                    position += 1
                parse(depth + 1)
                whitespace()
                if position >= length:
                    raise ValueError("Unterminated JSON container")
                separator = value[position]
                position += 1
                if separator == closing:
                    break
                if separator != ",":
                    raise ValueError("Invalid JSON separator")
        else:
            start = position
            while position < length and value[position] not in ",]} \t\r\n":
                position += 1
            if start == position:
                raise ValueError("Invalid JSON scalar")
    parse(0)
    whitespace()
    if position != length:
        raise ValueError("Trailing JSON content")
    return json.loads(value)


class AssetInventory:
    def __init__(self, store, index, source_hash):
        self.store, self._index, self.source_hash = store, index, source_hash
        self._closed = False
        self._cursors = set()

    def rows(self):
        if self._closed:
            raise RuntimeError("Inventory closed")
        cursor = self._index.execute("SELECT payload FROM inventory ORDER BY ordinal")
        self._cursors.add(cursor)
        try:
            while True:
                if self._closed:
                    raise RuntimeError("Inventory closed")
                row = cursor.fetchone()
                if row is None:
                    return
                yield json.loads(row[0])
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


def _root_identity(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError("Documents must be an existing non-symlink directory")
    return DocumentIdentity.from_stat(info)


@contextmanager
def inventarise_assets(snapshot, documents, namespace):
    """Inventory all five roles, yielding small disk-backed rows and copies.

    Both inputs must already be private frozen copies. A missing documents
    directory is reported as an issue, never created. Extra documents remain
    unbound findings; names alone never establish an owner.
    """
    source, document_root = Path(snapshot).absolute(), Path(documents).absolute()
    namespace = _uuid(namespace)
    expected = _fingerprint(source)
    try:
        root_identity = _root_identity(document_root)
    except FileNotFoundError:
        root_identity = None
    with tempfile.TemporaryDirectory(prefix="ttc-import-assets-") as temporary:
        root = Path(temporary)
        store = DocumentStore(root / "assets")
        with closing(sqlite3.connect(root / "inventory.sqlite3")) as index:
            index.execute("CREATE TABLE inventory(ordinal INTEGER PRIMARY KEY,payload TEXT NOT NULL)")
            index.execute("CREATE TABLE claimed(name TEXT PRIMARY KEY)")
            index.execute("CREATE TABLE documents(name TEXT PRIMARY KEY,folded TEXT NOT NULL)")
            index.execute("CREATE INDEX document_fold ON documents(folded)")
            index.execute("CREATE TABLE observed(name TEXT PRIMARY KEY,device TEXT,inode TEXT,size INTEGER,mtime INTEGER,sha256 TEXT)")
            if root_identity is not None:
                with os.scandir(document_root) as entries:
                    for entry in entries:
                        index.execute("INSERT INTO documents VALUES(?,?)", (entry.name, entry.name.casefold()))
            def record(role, owner, issue=None, **fields):
                value = {"role": role, "owner_uuid": owner, "status": "issue" if issue else "valid", **fields}
                if issue:
                    value["issue"] = issue
                index.execute("INSERT INTO inventory(payload) VALUES(?)", (json.dumps(value, ensure_ascii=True),))
            def accept(role, owner, data, mime):
                identifier = str(uuid5(namespace, "asset-v1:" + role + ":" + owner))
                digest = hashlib.sha256(data).hexdigest()
                path, _ = receive_file(store, (data,), file_id=identifier, role=role,
                    mime_type=mime, expected_size=len(data), expected_sha256=digest)
                record(role, owner, file_id=identifier, name=path.name, size=len(data), sha256=digest, mime_type=mime)
            def inline(role, owner, value, mime):
                if value is None or value == b"":
                    return
                try:
                    if not isinstance(value, bytes) or len(value) > IMAGE_MAX_BYTES:
                        raise ValueError("Invalid image size")
                    accept(role, owner, value, mime)
                except (ValueError, TypeError, RecursionError):
                    record(role, owner, "invalid_image")
            def signature(role, owner, text):
                if not text:
                    return
                try:
                    value = _json(text)
                    if value is None:
                        return
                    if not isinstance(value, dict) or not isinstance(value.get("data_base64"), str):
                        raise ValueError("Unknown signature form")
                    encoded = value["data_base64"]
                    if len(encoded) > ((IMAGE_MAX_BYTES + 2) // 3) * 4:
                        raise ValueError("Signature too large")
                    accept(role, owner, base64.b64decode(encoded, validate=True), "image/png")
                except (ValueError, TypeError, RecursionError):
                    record(role, owner, "invalid_signature")
            with closing(sqlite3.connect(source.as_uri() + "?mode=ro&immutable=1", uri=True)) as connection:
                connection.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, MAX_ENTITY_BYTES)
                connection.execute("PRAGMA query_only=ON")
                connection.execute("PRAGMA trusted_schema=OFF")
                connection.execute("BEGIN")
                if get_schema_version(connection) != 16:
                    raise ValueError("Snapshot must use schema 16")
                validate_database(connection, current=True)
                validate_journal(connection)
                _validate_identities(connection)
                connection.row_factory = sqlite3.Row
                def owners(table):
                    # No payloads in the sorter: one bounded row is loaded per identity.
                    for entity in connection.execute("SELECT entity_uuid,local_key FROM sync_entities WHERE entity_type=? AND tombstone=0 ORDER BY entity_uuid", (table,)):
                        key = json.loads(entity["local_key"])[0]
                        columns = ["id", "logo_media_type"]
                        large = {"logo_data": IMAGE_MAX_BYTES, "signature_json": MAX_ENTITY_BYTES} if table == "organizations" else {"logo_snapshot": IMAGE_MAX_BYTES, "invoice_snapshot_json": MAX_ENTITY_BYTES}
                        columns += ["logo_path"] if table == "organizations" else ["year", "month", "organization_id", "is_preview", "pdf_path"]
                        projection = ",".join('"' + column + '"' for column in columns)
                        for column, maximum in large.items():
                            projection += f',CASE WHEN length(CAST("{column}" AS BLOB))<={maximum} THEN "{column}" END AS "{column}",COALESCE(length(CAST("{column}" AS BLOB))>{maximum},0) AS "{column}_oversized"'
                        row = connection.execute(f'SELECT {projection} FROM "{table}" WHERE id=?', (key,)).fetchone()
                        yield entity["entity_uuid"], dict(row)
                for owner, row in owners("organizations"):
                    if row["logo_data_oversized"]:
                        record("profile_logo", owner, "oversized_image")
                    inline("profile_logo", owner, row["logo_data"], row["logo_media_type"])
                    if row["logo_path"] and not row["logo_data"]:
                        record("profile_logo", owner, "legacy_external")
                    if row["signature_json_oversized"]:
                        record("profile_signature", owner, "unsupported_signature_size")
                    signature("profile_signature", owner, row["signature_json"])
                source_store = DocumentStore(document_root) if root_identity is not None else None
                for owner, row in owners("invoices"):
                    if row["logo_snapshot_oversized"]:
                        record("invoice_logo_snapshot", owner, "oversized_image")
                    if row["invoice_snapshot_json_oversized"]:
                        record("invoice_signature", owner, "unsupported_snapshot_size")
                    inline("invoice_logo_snapshot", owner, row["logo_snapshot"], row["logo_media_type"])
                    if row["invoice_snapshot_json"]:
                        try:
                            historical = _json(row["invoice_snapshot_json"])
                            if not isinstance(historical, dict):
                                raise ValueError("Unknown snapshot form")
                            signature("invoice_signature", owner, historical.get("signature_json"))
                        except (ValueError, TypeError, RecursionError):
                            record("invoice_signature", owner, "invalid_snapshot")
                    if not row["pdf_path"]:
                        continue
                    try:
                        name = invoice_document_name(row)
                        reference_name = name
                        count = connection.execute("SELECT count(*) FROM invoices WHERE pdf_path=? COLLATE NOCASE", (name,)).fetchone()[0]
                        folded_count = index.execute("SELECT count(*) FROM documents WHERE folded=?", (name.casefold(),)).fetchone()[0]
                        if count != 1 or folded_count > 1:
                            index.execute("INSERT OR IGNORE INTO claimed SELECT name FROM documents WHERE folded=?", (name.casefold(),))
                            record("invoice_pdf", owner, "ambiguous_pdf")
                            continue
                        actual = index.execute("SELECT name FROM documents WHERE folded=?", (name.casefold(),)).fetchone()
                        if actual:
                            name = actual[0]
                        index.execute("INSERT OR IGNORE INTO claimed VALUES(?)", (name,))
                        if source_store is None:
                            raise FileNotFoundError(name)
                        before = source_store.get_identity(name)
                        if not 1 <= before.size <= PDF_MAX_BYTES:
                            raise ValueError("Invalid PDF size")
                        identifier = str(uuid5(namespace, "asset-v1:invoice_pdf:" + owner))
                        with source_store.open_read(name) as reader:
                            if DocumentIdentity.from_stat(os.fstat(reader.fileno())) != before:
                                raise DocumentChangedError("PDF changed")
                            digest, size = hashlib.sha256(), 0
                            for chunk in iter(lambda: reader.read(CHUNK_BYTES), b""):
                                size += len(chunk)
                                if size > before.size:
                                    raise DocumentChangedError("PDF grew during inventory")
                                digest.update(chunk)
                            reader.seek(0)
                            path, _ = receive_file(store, iter(lambda: reader.read(CHUNK_BYTES), b""),
                                file_id=identifier, role="invoice_pdf", mime_type="application/pdf",
                                expected_size=before.size, expected_sha256=digest.hexdigest())
                            if DocumentIdentity.from_stat(os.fstat(reader.fileno())) != before or source_store.get_identity(name) != before:
                                raise DocumentChangedError("PDF changed")
                        index.execute("INSERT INTO observed VALUES(?,?,?,?,?,?)", (name, str(before.device), str(before.inode), before.size, before.modified_ns, digest.hexdigest()))
                        record("invoice_pdf", owner, file_id=identifier, name=path.name, size=before.size,
                            sha256=digest.hexdigest(), mime_type="application/pdf", source_name=name,
                            reference_name=reference_name, case_variant=name != reference_name)
                    except FileNotFoundError:
                        record("invoice_pdf", owner, "missing_pdf")
                    except ValueError:
                        record("invoice_pdf", owner, "invalid_pdf")
                if root_identity is not None:
                    with os.scandir(document_root) as entries:
                        for entry in entries:
                            if not index.execute("SELECT 1 FROM claimed WHERE name=?", (entry.name,)).fetchone():
                                record(None, None, "unbound_document", source_name=entry.name)
                elif root_identity is None:
                    record(None, None, "missing_documents_directory")
                def verify_documents():
                    for name, device, inode, size, mtime, expected_hash in index.execute("SELECT * FROM observed"):
                        identity = DocumentIdentity(int(device), int(inode), size, mtime)
                        if source_store.get_identity(name) != identity:
                            raise DocumentChangedError("PDF changed after inventory")
                        digest, count = hashlib.sha256(), 0
                        with source_store.open_read(name) as reader:
                            for chunk in iter(lambda: reader.read(CHUNK_BYTES), b""):
                                count += len(chunk)
                                if count > size:
                                    raise DocumentChangedError("PDF changed after inventory")
                                digest.update(chunk)
                            if DocumentIdentity.from_stat(os.fstat(reader.fileno())) != identity:
                                raise DocumentChangedError("PDF changed after inventory")
                        if count != size or digest.hexdigest() != expected_hash or source_store.get_identity(name) != identity:
                            raise DocumentChangedError("PDF changed after inventory")
                verify_documents()
                _unchanged(source, expected)
                if root_identity is not None and _root_identity(document_root) != root_identity:
                    raise DocumentChangedError("Documents directory changed")
                index.commit()
                inventory = AssetInventory(store, index, expected[1])
                try:
                    yield inventory
                finally:
                    inventory.close()
                    verify_documents()
                    _unchanged(source, expected)
                    if root_identity is not None and _root_identity(document_root) != root_identity:
                        raise DocumentChangedError("Documents directory changed")
                    if root_identity is None and (document_root.exists() or document_root.is_symlink()):
                        raise DocumentChangedError("Documents directory appeared")
