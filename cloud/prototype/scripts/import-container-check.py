#!/usr/bin/env python3
"""Synthetic encoder interoperability helper; writes only an owned temp fixture."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from backend.document_storage import DocumentStore
from backend.import_container import describe_container


def main():
    root = Path(json.load(sys.stdin)['directory']).resolve()
    temporary = Path(tempfile.gettempdir()).resolve()
    assert root.is_relative_to(temporary) and root != temporary
    assert root.relative_to(temporary).parts[0].startswith('ttc-import-container-smoke-')
    store = DocumentStore(root / 'source')
    snapshot = ('Historischer Snapshot ä€🙂\x00\n' * 20000).encode('utf-8')
    binary = bytes(range(256)) * 17
    store.save_new('snapshot.bin', snapshot)
    store.save_new('attachment.bin', binary)
    entries = [dict(entry_id=str(uuid4()), entry_type='invoices', name='snapshot.bin'),
               dict(entry_id=str(uuid4()), entry_type='file', name='attachment.bin')]
    before = {item['name']: store.get_identity(item['name']) for item in entries}
    expected = {'snapshot.bin': hashlib.sha256(snapshot).digest(), 'attachment.bin': hashlib.sha256(binary).digest()}
    packets = root / 'packets'
    packets.mkdir(mode=0o700)
    with describe_container(store, iter(entries)) as container:
        count = 0
        for index, chunk in enumerate(container.iter_packets()):
            assert isinstance(chunk, bytes) and 0 < len(chunk) <= 262144
            path = packets / f'{index}.bin'
            with path.open('xb') as output:
                output.write(chunk)
            path.chmod(0o600)
            count += 1
        assert count == container.packet_count and count > 1
        repeated = 0
        for index, chunk in enumerate(container.iter_packets()):
            assert chunk == (packets / f'{index}.bin').read_bytes()
            repeated += 1
        assert repeated == count
        result = dict(manifestHash=container.manifest_hash, packetCount=count,
                      entryCount=container.entry_count, totalBytes=container.total_bytes,
                      repeatable=True, sourcePreserved=True)
    for item in entries:
        name = item['name']
        assert store.get_identity(name) == before[name]
        with store.open_read(name) as stream:
            digest = hashlib.sha256()
            for block in iter(lambda: stream.read(65536), b''):
                digest.update(block)
            assert digest.digest() == expected[name]
    assert result['entryCount'] == 2 and result['totalBytes'] == len(snapshot) + len(binary)
    return result


if __name__ == '__main__':
    try:
        print(json.dumps(main()))
    except Exception:
        print('import_container_encoder_check_failed', file=sys.stderr)
        sys.exit(1)
