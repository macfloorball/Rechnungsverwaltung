#!/usr/bin/env python3
"""Synthetic encoder interoperability helper; writes only an owned temp fixture."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import sqlite3
from contextlib import closing
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from backend.document_storage import DocumentStore
from backend.import_snapshot import compile_entity_snapshot
from backend.import_plan import prepare_entity_import_plan, load_verified_plan
from backend.database import initialize_database, get_connection, create_record


def main():
    root = Path(json.load(sys.stdin)['directory']).resolve()
    temporary = Path(tempfile.gettempdir()).resolve()
    assert root.is_relative_to(temporary) and root != temporary
    assert root.relative_to(temporary).parts[0].startswith('ttc-import-container-smoke-')
    store = DocumentStore(root / 'source')
    snapshot = json.dumps({'historic': 'Historischer Snapshot ä€🙂\x00\n' * 20000}, ensure_ascii=False)
    logo = bytes(range(256)) * 1024
    live = root / 'source/live.sqlite3'
    initialize_database(live)
    exact_hours = 1.2345678901234567
    activity = create_record('activity_types', {'name': 'Precision fixture', 'hourly_rate_cents': 100}, live)
    create_record('weekly_plan', {'weekday': 0, 'activity_type_id': activity, 'hours': exact_hours}, live)
    with get_connection(database_path=live) as connection:
        connection.execute('UPDATE organizations SET signature_json=?,logo_data=?,logo_media_type=? WHERE id=1', (snapshot, logo, 'image/png'))
    database = root / 'source/snapshot.sqlite3'
    with closing(sqlite3.connect(live)) as original, closing(sqlite3.connect(database)) as frozen:
        original.backup(frozen)
    database.chmod(0o600)
    before = {'snapshot.sqlite3': store.get_identity('snapshot.sqlite3')}
    with database.open('rb') as source:
        database_hash = hashlib.file_digest(source, 'sha256').digest()
    expected = {'snapshot.sqlite3': database_hash}
    packets = root / 'packets'
    packets.mkdir(mode=0o700)
    namespace = str(uuid4())
    with compile_entity_snapshot(database, entry_namespace=namespace) as prepared:
        assert prepared.entity_count > 0
        assert prepared.source_hash == expected['snapshot.sqlite3'].hex()
        for item in prepared.entries():
            if item['entry_type'] == 'organizations':
                value = json.loads(prepared.store.get_file(item['name']).read_bytes())
                assert value['payload']['row']['signature_json']['value'] == snapshot
                assert bytes.fromhex(value['payload']['row']['logo_data']['value']) == logo
            elif item['entry_type'] == 'weekly_plan':
                value = json.loads(prepared.store.get_file(item['name']).read_bytes())
                assert float(value['payload']['row']['hours']['value']).hex() == exact_hours.hex()
        entity_count = prepared.entity_count
    destination = root / 'durable-plan'
    assert prepare_entity_import_plan(database, namespace, destination) == destination
    with load_verified_plan(destination) as plan:
        assert plan.source_hash == database_hash.hex() and plan.entry_count == entity_count
        count = 0
        for index, chunk in enumerate(plan.iter_packets()):
            assert isinstance(chunk, bytes) and 0 < len(chunk) <= 262144
            path = packets / f'{index}.bin'
            with path.open('xb') as output:
                output.write(chunk)
            path.chmod(0o600)
            count += 1
        assert count == plan.packet_count and count > 1
        result = dict(manifestHash=plan.manifest_hash, packetCount=count,
                      entryCount=plan.entry_count, totalBytes=plan.total_bytes,
                      entityCount=entity_count, repeatable=True, sourcePreserved=True,
                      snapshotCompiled=True, planRestartVerified=True)
    # A fresh loader context consumes the durable artifacts, not compiler state.
    with load_verified_plan(destination) as reloaded:
        assert reloaded.manifest_hash == result['manifestHash']
        repeated = 0
        for index, chunk in enumerate(reloaded.iter_packets()):
            assert chunk == (packets / f'{index}.bin').read_bytes()
            repeated += 1
        assert repeated == count
    for name in before:
        assert store.get_identity(name) == before[name]
        with store.open_read(name) as stream:
            digest = hashlib.sha256()
            for block in iter(lambda: stream.read(65536), b''):
                digest.update(block)
            assert digest.digest() == expected[name]
    assert result['entryCount'] == result['entityCount']
    return result


if __name__ == '__main__':
    try:
        print(json.dumps(main()))
    except Exception:
        print('import_container_encoder_check_failed', file=sys.stderr)
        sys.exit(1)
