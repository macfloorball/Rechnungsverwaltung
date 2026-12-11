"""Durable local entity packets; no account, HTTP, workspace or source mutation.

An exclusive directory claim is not publication. Only the atomically linked
COMPLETED marker publishes a fully verified plan. Failed claims stay incomplete.
"""
from contextlib import closing, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import tempfile
from types import MappingProxyType

from backend.document_errors import DocumentChangedError
from backend.document_storage import DocumentIdentity, DocumentStore
from backend.import_container import CODEC, MAX_SAFE_INTEGER, PACKET_BYTES, _uuid, describe_container
from backend.import_snapshot import compile_entity_snapshot

MARKER = "COMPLETED"
MAX_METADATA_BYTES = 16384
_FIELDS = {"planSchema", "snapshotSchema", "codec", "entryNamespace", "sourceHash", "manifestHash",
           "entityCount", "totalBytes", "packetCount", "encodedBytes"}


class InvalidImportPlan(ValueError):
    pass


def _integer(value, minimum=0):
    if type(value) is not int or not minimum <= value <= MAX_SAFE_INTEGER:
        raise InvalidImportPlan("Invalid plan integer")
    return value


def _hash(value):
    if not isinstance(value, str) or re.fullmatch(r"[a-f0-9]{64}", value) is None:
        raise InvalidImportPlan("Invalid plan digest")


def _metadata(value):
    if type(value) is not dict or set(value) != _FIELDS:
        raise InvalidImportPlan("Invalid plan metadata fields")
    if type(value["planSchema"]) is not int or value["planSchema"] != 1 or value["codec"] != CODEC:
        raise InvalidImportPlan("Unsupported plan format")
    if type(value["snapshotSchema"]) is not int or value["snapshotSchema"] != 16:
        raise InvalidImportPlan("Unsupported snapshot schema")
    if not isinstance(value["entryNamespace"], str) or _uuid(value["entryNamespace"]) != value["entryNamespace"]:
        raise InvalidImportPlan("Invalid plan namespace")
    for field in ("sourceHash", "manifestHash"):
        _hash(value[field])
    for field in ("entityCount", "totalBytes"):
        _integer(value[field])
    for field in ("packetCount", "encodedBytes"):
        _integer(value[field], 1)
    if (value["totalBytes"] > value["encodedBytes"] or value["packetCount"] !=
            (value["encodedBytes"] + PACKET_BYTES - 1) // PACKET_BYTES):
        raise InvalidImportPlan("Inconsistent plan counts")
    return value


def _json_bytes(value):
    data = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("ascii")
    if len(data) > MAX_METADATA_BYTES:
        raise InvalidImportPlan("Plan metadata exceeds limit")
    return data


def _json(data):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise InvalidImportPlan("Duplicate plan metadata key")
            result[key] = value
        return result
    try:
        return json.loads(data, object_pairs_hook=unique,
                          parse_constant=lambda _: (_ for _ in ()).throw(InvalidImportPlan("Invalid plan number")))
    except (UnicodeError, json.JSONDecodeError):
        raise InvalidImportPlan("Invalid plan metadata JSON") from None


def _directory(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode):
        raise InvalidImportPlan("Plan directory must not be a symlink")
    return DocumentIdentity.from_stat(info)


def _same_directory(path, expected):
    if _directory(path) != expected:
        raise DocumentChangedError("Import plan directory changed")


def _no_sidecars(path):
    if any(Path(str(path) + suffix).exists() or Path(str(path) + suffix).is_symlink()
           for suffix in ("-wal", "-shm", "-journal")):
        raise InvalidImportPlan("Plan index must be standalone")


def _digest_file(store, name):
    before = store.get_identity(name)
    digest, size = hashlib.sha256(), 0
    with store.open_read(name) as reader:
        for chunk in iter(lambda: reader.read(65536), b""):
            size += len(chunk)
            if size > before.size:
                raise DocumentChangedError("Import plan file changed")
            digest.update(chunk)
        if (DocumentIdentity.from_stat(os.fstat(reader.fileno())) != before
                or store.get_identity(name) != before or size != before.size):
            raise DocumentChangedError("Import plan file changed")
    return digest.hexdigest(), before


def _packet_name(index):
    return f"{index:016d}.packet"


def _fsync_directory(path):
    if os.name == "posix" and hasattr(os, "O_DIRECTORY"):
        descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def _packet(store, index, size, digest, expected=None):
    _integer(index)
    _integer(size, 1)
    if size > PACKET_BYTES:
        raise InvalidImportPlan("Oversized plan packet")
    _hash(digest)
    name = _packet_name(index)
    identity = store.get_identity(name)
    if expected is not None and identity != expected:
        raise DocumentChangedError("Import plan packet changed")
    with store.open_read(name) as reader:
        data = reader.read(PACKET_BYTES + 1)
        if (len(data) != size or hashlib.sha256(data).hexdigest() != digest
                or DocumentIdentity.from_stat(os.fstat(reader.fileno())) != identity
                or store.get_identity(name) != identity):
            raise DocumentChangedError("Import plan packet changed")
    return data, identity


def _layout(root, count, *, completed=True):
    expected = {"index.sqlite3", "packets"} | ({MARKER} if completed else set())
    actual = 0
    with os.scandir(root) as entries:
        for entry in entries:
            if entry.name not in expected or entry.is_symlink():
                raise InvalidImportPlan("Unexpected plan object")
            actual += 1
    if actual != len(expected):
        raise InvalidImportPlan("Incomplete plan")
    actual = 0
    with os.scandir(root / "packets") as entries:
        for entry in entries:
            if not entry.is_file(follow_symlinks=False) or not re.fullmatch(r"[0-9]{16}\.packet", entry.name):
                raise InvalidImportPlan("Unexpected plan packet object")
            index = int(entry.name[:16])
            if index >= count or entry.name != _packet_name(index):
                raise InvalidImportPlan("Unexpected plan packet ordinal")
            actual += 1
    if actual != count:
        raise InvalidImportPlan("Missing plan packets")


def _read_marker(store):
    identity = store.get_identity(MARKER)
    if not 1 <= identity.size <= MAX_METADATA_BYTES:
        raise InvalidImportPlan("Plan marker exceeds limit")
    with store.open_read(MARKER) as reader:
        data = reader.read(MAX_METADATA_BYTES + 1)
        if (len(data) != identity.size or store.get_identity(MARKER) != identity
                or DocumentIdentity.from_stat(os.fstat(reader.fileno())) != identity):
            raise DocumentChangedError("Import marker changed")
    value = _json(data)
    if type(value) is not dict or set(value) != _FIELDS | {"indexSha256"}:
        raise InvalidImportPlan("Invalid plan marker fields")
    _hash(value["indexSha256"])
    meta = _metadata({key: value[key] for key in _FIELDS})
    return meta, value["indexSha256"], identity


class VerifiedImportPlan:
    def __init__(self, path, metadata, verified, marker_identity, index_identity, index_hash):
        self.path, self._verified = path, verified
        self.metadata = MappingProxyType(dict(metadata))
        self._marker_identity, self._index_identity, self._index_hash = marker_identity, index_identity, index_hash
        self._root_identity = _directory(path)
        self._packet_identity = _directory(path / "packets")
        self._closed = False
        self._cursors = set()

    manifest_hash = property(lambda s: s.metadata["manifestHash"])
    packet_count = property(lambda s: s.metadata["packetCount"])
    entity_count = property(lambda s: s.metadata["entityCount"])
    entry_count = property(lambda s: s.entity_count)
    total_bytes = property(lambda s: s.metadata["totalBytes"])
    source_hash = property(lambda s: s.metadata["sourceHash"])
    entry_namespace = property(lambda s: s.metadata["entryNamespace"])
    encoded_bytes = property(lambda s: s.metadata["encodedBytes"])
    codec = property(lambda s: s.metadata["codec"])

    def _check(self):
        if self._closed:
            raise RuntimeError("Import plan is closed")
        _same_directory(self.path, self._root_identity)
        _same_directory(self.path / "packets", self._packet_identity)
        store = DocumentStore(self.path)
        _no_sidecars(self.path / "index.sqlite3")
        if store.get_identity(MARKER) != self._marker_identity or store.get_identity("index.sqlite3") != self._index_identity:
            raise DocumentChangedError("Import plan metadata changed")
        metadata, index_hash, identity = _read_marker(store)
        if metadata != self.metadata or index_hash != self._index_hash or identity != self._marker_identity:
            raise DocumentChangedError("Import plan marker changed")

    def iter_packets(self):
        self._check()
        if _digest_file(DocumentStore(self.path), "index.sqlite3")[0] != self._index_hash:
            raise DocumentChangedError("Import plan index changed")
        cursor = self._verified.execute("SELECT ordinal,size,sha256,device,inode,modified_ns FROM packets ORDER BY ordinal")
        self._cursors.add(cursor)
        try:
            while True:
                self._check()
                row = cursor.fetchone()
                if row is None:
                    break
                index, size, digest, device, inode, modified = row
                data, _ = _packet(DocumentStore(self.path / "packets"), index, size, digest,
                                  DocumentIdentity(int(device), int(inode), size, modified))
                self._check()
                yield data
            self._check()
            if _digest_file(DocumentStore(self.path), "index.sqlite3")[0] != self._index_hash:
                raise DocumentChangedError("Import plan index changed")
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


def _index_schema(index):
    objects = index.execute("SELECT type,name,tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 3").fetchall()
    if objects != [("table", "metadata", "metadata"), ("table", "packets", "packets")]:
        raise InvalidImportPlan("Invalid plan index schema")
    expected = {
        "metadata": [(0,"id","INTEGER",0,None,1), (1,"payload","TEXT",1,None,0)],
        "packets": [(0,"ordinal","INTEGER",0,None,1), (1,"size","INTEGER",1,None,0), (2,"sha256","TEXT",1,None,0)],
    }
    for table, columns in expected.items():
        if index.execute(f'PRAGMA table_info("{table}")').fetchall() != columns:
            raise InvalidImportPlan("Invalid plan index schema")


@contextmanager
def load_verified_plan(path):
    root = Path(path).absolute()
    root_identity = _directory(root)
    store = DocumentStore(root)
    meta, index_hash, marker_identity = _read_marker(store)
    _layout(root, meta["packetCount"])
    index_path = root / "index.sqlite3"
    _no_sidecars(index_path)
    actual_hash, index_identity = _digest_file(store, "index.sqlite3")
    if actual_hash != index_hash:
        raise InvalidImportPlan("Plan index digest mismatch")
    with tempfile.TemporaryDirectory(prefix="ttc-plan-verify-") as temporary:
        with closing(sqlite3.connect(Path(temporary) / "verified.sqlite3")) as verified:
            verified.execute("CREATE TABLE packets(ordinal INTEGER PRIMARY KEY,size INTEGER,sha256 TEXT,device TEXT,inode TEXT,modified_ns INTEGER)")
            with closing(sqlite3.connect(index_path.as_uri() + "?mode=ro&immutable=1", uri=True)) as index:
                if not hasattr(index, "setlimit"):
                    raise InvalidImportPlan("SQLite runtime lacks required limits")
                index.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, MAX_METADATA_BYTES)
                index.execute("PRAGMA query_only=ON")
                index.execute("PRAGMA trusted_schema=OFF")
                _index_schema(index)
                if index.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                    raise InvalidImportPlan("Invalid plan index")
                rows = index.execute("SELECT id,payload FROM metadata LIMIT 2").fetchall()
                if len(rows) != 1 or rows[0][0] != 1 or _metadata(_json(rows[0][1])) != meta:
                    raise InvalidImportPlan("Marker and index metadata differ")
                count, total = 0, 0
                for ordinal, size, digest in index.execute("SELECT ordinal,size,sha256 FROM packets ORDER BY ordinal"):
                    if type(ordinal) is not int or ordinal != count:
                        raise InvalidImportPlan("Noncontiguous plan packets")
                    data, identity = _packet(DocumentStore(root / "packets"), ordinal, size, digest)
                    expected_size = min(PACKET_BYTES, meta["encodedBytes"] - count * PACKET_BYTES)
                    if len(data) != expected_size:
                        raise InvalidImportPlan("Plan packet boundary mismatch")
                    verified.execute("INSERT INTO packets VALUES(?,?,?,?,?,?)", (ordinal, size, digest, str(identity.device), str(identity.inode), identity.modified_ns))
                    count += 1
                    total += size
                if count != meta["packetCount"] or total != meta["encodedBytes"]:
                    raise InvalidImportPlan("Plan packet totals differ")
            _same_directory(root, root_identity)
            if _digest_file(store, "index.sqlite3") != (index_hash, index_identity) or store.get_identity(MARKER) != marker_identity:
                raise DocumentChangedError("Plan changed while verifying")
            _layout(root, meta["packetCount"])
            verified.commit()
            prepared = VerifiedImportPlan(root, meta, verified, marker_identity, index_identity, index_hash)
            try:
                yield prepared
            finally:
                prepared.close()


def prepare_entity_import_plan(snapshot, namespace, destination):
    """Claim a NEW destination, compile once, and publish COMPLETED last.

    Before publication, failure leaves an explicitly incomplete claim. After
    the marker is linked, a directory-fsync/acknowledgement failure can leave a
    complete plan with uncertain durability: load_verified_plan determines its
    current validity. Existing destinations/markers are never replaced or removed.
    """
    namespace = _uuid(namespace)
    root = Path(destination).absolute()
    root.mkdir(mode=0o700, exist_ok=False)
    claimed = root.lstat()
    packets = DocumentStore(root / "packets")
    with closing(sqlite3.connect(root / "index.sqlite3")) as index:
        index.execute("CREATE TABLE metadata(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL)")
        index.execute("CREATE TABLE packets(ordinal INTEGER PRIMARY KEY,size INTEGER NOT NULL,sha256 TEXT NOT NULL)")
        with compile_entity_snapshot(snapshot, entry_namespace=namespace) as compiled:
            with describe_container(compiled.store, compiled.entries()) as container:
                count, size = 0, 0
                for data in container.iter_packets():
                    if not 1 <= len(data) <= PACKET_BYTES:
                        raise InvalidImportPlan("Invalid encoded packet")
                    packets.save_new(_packet_name(count), data)
                    index.execute("INSERT INTO packets VALUES(?,?,?)", (count, len(data), hashlib.sha256(data).hexdigest()))
                    count += 1
                    size = _integer(size + len(data), 1)
                if count != container.packet_count:
                    raise InvalidImportPlan("Encoder packet count mismatch")
                meta = _metadata({"planSchema": 1, "snapshotSchema": compiled.schema_version, "codec": CODEC, "entryNamespace": namespace,
                    "sourceHash": compiled.source_hash, "manifestHash": container.manifest_hash,
                    "entityCount": compiled.entity_count, "totalBytes": container.total_bytes,
                    "packetCount": count, "encodedBytes": size})
                index.execute("INSERT INTO metadata VALUES(1,?)", (_json_bytes(meta).decode("ascii"),))
                index.commit()
    _no_sidecars(root / "index.sqlite3")
    with (root / "index.sqlite3").open("r+b") as reader:
        reader.flush()
        os.fsync(reader.fileno())
    index_hash, _ = _digest_file(DocumentStore(root), "index.sqlite3")
    # Verify all final packet bytes against the disk index BEFORE publication.
    with closing(sqlite3.connect((root / "index.sqlite3").as_uri() + "?mode=ro&immutable=1", uri=True)) as index:
        for ordinal, packet_size, digest in index.execute("SELECT ordinal,size,sha256 FROM packets ORDER BY ordinal"):
            _packet(packets, ordinal, packet_size, digest)
    _layout(root, meta["packetCount"], completed=False)
    current = _directory(root)
    if (current.device, current.inode) != (claimed.st_dev, claimed.st_ino) or _digest_file(DocumentStore(root), "index.sqlite3")[0] != index_hash:
        raise DocumentChangedError("Import plan changed before publication")
    marker = _json_bytes({**meta, "indexSha256": index_hash})
    # Same-filesystem private sibling: no transient marker temp appears inside
    # a completed plan, and hardlink publication never overwrites an empty dir.
    with tempfile.TemporaryDirectory(prefix=".ttc-plan-marker-", dir=root.parent) as temporary:
        staged = Path(temporary) / "marker"
        with staged.open("xb") as writer:
            writer.write(marker)
            writer.flush()
            os.fsync(writer.fileno())
        staged.chmod(0o600)
        _fsync_directory(root / "packets")
        _fsync_directory(root)
        os.link(staged, root / MARKER)
        _fsync_directory(root)
        _fsync_directory(root.parent)
    return root
