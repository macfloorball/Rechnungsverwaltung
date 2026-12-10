"""Read-only, disk-spooled encoder for the opaque TTCI1 import container."""
from contextlib import closing, contextmanager
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from uuid import UUID, RFC_4122

from backend.document_errors import DocumentChangedError
from backend.document_storage import DocumentIdentity, DocumentStore
from backend.sync_journal import ENTITY_KEYS

CODEC = "ttc-import-v1"
MAGIC = b"TTCI1\n"
PACKET_BYTES = 262144
READ_BYTES = 65536
MAX_SAFE_INTEGER = 9007199254740991


def _integer(value):
    if type(value) is not int or not 0 <= value <= MAX_SAFE_INTEGER:
        raise ValueError("Invalid container integer")
    return value


def _line(value):
    result = (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True) + "\n").encode("ascii")
    if len(result) > 1024:
        raise ValueError("Container metadata exceeds codec limit")
    return result


def _uuid(value):
    try:
        parsed = value if isinstance(value, UUID) else UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Invalid container entry UUID") from None
    if (parsed.variant != RFC_4122 or parsed.version not in range(1, 9)
            or (not isinstance(value, UUID) and str(parsed) != value)):
        raise ValueError("Invalid container entry UUID")
    return str(parsed)


def _check(store, name, reader, identity):
    if (DocumentIdentity.from_stat(os.fstat(reader.fileno())) != identity
            or store.get_identity(name) != identity):
        raise DocumentChangedError("Import source changed")


class ImportContainer:
    def __init__(self, store, spool, header, manifest_hash, count, total, size):
        self._store, self._spool, self._header = store, spool, header
        self.manifest_hash, self.entry_count, self.total_bytes = manifest_hash, count, total
        self.packet_count = (size + PACKET_BYTES - 1) // PACKET_BYTES
        self._closed = False
        self._active = None

    def _rows(self):
        return self._spool.execute("SELECT name,device,inode,size,modified_ns,descriptor FROM entries ORDER BY ordinal")

    def _chunks(self):
        # Fail before yielding if a source already changed since description.
        for name, device, inode, size, modified, _ in self._rows():
            if self._store.get_identity(name) != DocumentIdentity(int(device), int(inode), size, modified):
                raise DocumentChangedError("Import source changed")
        yield MAGIC
        yield self._header
        for name, device, inode, size, modified, descriptor in self._rows():
            identity = DocumentIdentity(int(device), int(inode), size, modified)
            yield descriptor
            with self._store.open_read(name) as reader:
                _check(self._store, name, reader, identity)
                digest, count = hashlib.sha256(), 0
                for chunk in iter(lambda: reader.read(READ_BYTES), b""):
                    count += len(chunk)
                    if count > size:
                        raise DocumentChangedError("Import source changed")
                    digest.update(chunk)
                    yield chunk
                _check(self._store, name, reader, identity)
                if count != size or digest.hexdigest() != json.loads(descriptor)["sha256"]:
                    raise DocumentChangedError("Import source changed")
            yield b"\n"

    def iter_packets(self):
        if self._closed or self._active is not None:
            raise RuntimeError("Container is closed or already streaming")
        chunks = self._chunks()
        self._active = chunks
        try:
            with closing(chunks):
                pending = bytearray()
                for chunk in chunks:
                    if self._closed:
                        raise RuntimeError("Container is closed")
                    offset = 0
                    while offset < len(chunk):
                        if self._closed:
                            raise RuntimeError("Container is closed")
                        take = min(PACKET_BYTES - len(pending), len(chunk) - offset)
                        pending.extend(chunk[offset:offset + take])
                        offset += take
                        if len(pending) == PACKET_BYTES:
                            yield bytes(pending)
                            if self._closed:
                                raise RuntimeError("Container is closed")
                            pending.clear()
                if pending:
                    if self._closed:
                        raise RuntimeError("Container is closed")
                    yield bytes(pending)
        finally:
            self._active = None

    def close(self):
        if self._active is not None:
            self._active.close()
        self._closed = True


@contextmanager
def describe_container(store: DocumentStore, entries):
    """Describe caller-selected stable IDs; retain source files across retries.

    Entries are single-pass mappings with entry_id, entry_type and store name.
    Only small descriptors/identities are spooled; source payloads are never copied.
    """
    with tempfile.TemporaryDirectory(prefix="ttc-import-container-") as temporary:
        spool = sqlite3.connect(Path(temporary) / "descriptors.sqlite3")
        container = None
        try:
            spool.execute("CREATE TABLE entries(ordinal INTEGER PRIMARY KEY, entry_id TEXT UNIQUE, name TEXT, device TEXT, inode TEXT, size INTEGER, modified_ns INTEGER, descriptor BLOB)")
            count, total, metadata_bytes = 0, 0, 0
            for entry in entries:
                if set(entry) != {"entry_id", "entry_type", "name"}:
                    raise ValueError("Invalid container entry fields")
                entry_id, entry_type, name = _uuid(entry["entry_id"]), entry["entry_type"], entry["name"]
                if not isinstance(entry_type, str) or entry_type not in (*ENTITY_KEYS, "file") or not isinstance(name, str):
                    raise ValueError("Invalid container entry type or source")
                with store.open_read(name) as reader:
                    identity = DocumentIdentity.from_stat(os.fstat(reader.fileno()))
                    _integer(identity.size)
                    digest, size = hashlib.sha256(), 0
                    for chunk in iter(lambda: reader.read(READ_BYTES), b""):
                        size += len(chunk)
                        if size > identity.size:
                            raise DocumentChangedError("Import source changed")
                        digest.update(chunk)
                    _check(store, name, reader, identity)
                    if size != identity.size:
                        raise DocumentChangedError("Import source changed")
                descriptor = _line({"entryId": entry_id, "entryType": entry_type, "byteLength": size, "sha256": digest.hexdigest()})
                count, total = _integer(count + 1), _integer(total + size)
                metadata_bytes += len(descriptor) + 1
                try:
                    spool.execute("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?)", (count, entry_id, name, str(identity.device), str(identity.inode), size, identity.modified_ns, descriptor))
                except sqlite3.IntegrityError:
                    raise ValueError("Duplicate container entry UUID") from None
            header = _line({"codec": CODEC, "entryCount": count, "totalBytes": total})
            digest = hashlib.sha256(MAGIC + header)
            for (descriptor,) in spool.execute("SELECT descriptor FROM entries ORDER BY ordinal"):
                digest.update(descriptor)
            size = _integer(len(MAGIC) + len(header) + metadata_bytes + total)
            spool.commit()
            container = ImportContainer(store, spool, header, digest.hexdigest(), count, total, size)
            yield container
        finally:
            if container is not None:
                container.close()
            spool.close()
