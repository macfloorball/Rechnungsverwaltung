"""Opt-in desktop checks for archive deletion and targeted number release."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys

import pytest
from test_desktop_invoice import _run_electron


@pytest.mark.skipif(os.environ.get('TTC_RUN_ELECTRON_TESTS') != '1', reason='Opt-in Electron/GUI test')
@pytest.mark.parametrize('mode', ['development', 'production'])
@pytest.mark.parametrize('runner,marker', [
    ('numbering_check.cjs', 'NUMBERING_OK'),
    ('profile_archive_check.cjs', 'PROFILE_ARCHIVE_OK'),
])
def test_archive_and_numbering_desktop(tmp_path, mode, runner, marker):
    root = Path(__file__).resolve().parent.parent
    installation = tmp_path / 'application'; installation.mkdir()
    for folder in ('backend', 'electron', 'scripts', 'frontend'):
        shutil.copytree(root / folder, installation / folder,
                        ignore=shutil.ignore_patterns('__pycache__', '*.test.cjs'))
    metadata = json.loads((root / 'package.json').read_text())
    metadata['main'] = runner
    (installation / 'package.json').write_text(json.dumps(metadata))
    shutil.copyfile(root / 'tests' / runner, installation / runner)
    profile = tmp_path / 'data'; profile.mkdir()
    output = tmp_path / 'artifacts'; output.mkdir()
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0)); port = probe.getsockname()[1]
    environment = {key: value for key, value in os.environ.items() if not key.startswith('TTC_')}
    environment.pop('ELECTRON_RUN_AS_NODE', None)
    environment.pop('PYTHONPATH', None)
    environment.update(TTC_PYTHON=sys.executable, TTC_DATA_DIRECTORY=str(profile),
                       TTC_LEGACY_DATABASE=str(tmp_path / 'no-legacy.db'), TTC_TEST_OUTPUT=str(output),
                       TTC_DOCUMENT_DIRECTORY=str(profile / 'documents'), TTC_TEST_ARCHIVE_PURGE='1',
                       TTC_DESKTOP_URL=f'http://127.0.0.1:{port}',
                       TTC_DESKTOP_PRODUCTION_URL=f'http://127.0.0.1:{port}')
    executable = root / 'node_modules/electron/dist' / ('electron.exe' if os.name == 'nt' else 'electron')
    if mode == 'production':
        subprocess.run([str(executable), 'scripts/build_frontend.cjs'], cwd=installation,
                       env=environment | {'ELECTRON_RUN_AS_NODE': '1'},
                       check=True, capture_output=True, timeout=20)
    command = [str(executable), str(installation)]
    if mode == 'production': command.append('--desktop-production')
    stdout, stderr = _run_electron(command, tmp_path, environment)
    assert marker in stdout, stdout + stderr
