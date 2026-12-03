"""Permanent archive deletion never touches active profiles or unrelated files."""
import pytest
from test_profiles import environment, request, activity, training
from backend import database as db
from backend.document_storage import DocumentStore


def archived_fixture(client, documents):
    keep = request(client, 'POST', '/api/profiles', body={'name': 'Behalten'}, expected=201)['id']
    invoices = []
    for profile in (1, keep):
        training(client, profile, activity(client, profile))
        invoices.append(request(client, 'POST', '/api/invoices', profile,
                                {'year': 2025, 'month': 1}, 201))
    request(client, 'DELETE', '/api/profiles/1', body=request(client, 'GET', '/api/profiles/1/deletion'))
    return keep, invoices


def test_purge_confirmation_isolation_files_and_restart(environment, tmp_path):
    client, database, documents = environment
    keep, invoices = archived_fixture(client, documents)
    kept_pdf = (documents / invoices[1]['pdf_path']).read_bytes()
    foreign = documents / 'foreign.pdf'; foreign.write_bytes(b'keep')
    from backend.backup_service import create_backup
    backup = create_backup(database, documents, tmp_path / 'backups')
    backup_bytes = backup.read_bytes()
    summary = request(client, 'GET', '/api/archived-profiles/1/deletion')
    assert summary['documents'] == 1 and summary['invoice_ids'] == [invoices[0]['id']]
    request(client, 'GET', f'/api/archived-profiles/{keep}/deletion', expected=404)
    request(client, 'DELETE', '/api/archived-profiles/1', body=summary, expected=422)
    request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': False}, expected=422)
    request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': True, 'name': 'stale'}, expected=422)
    assert (documents / invoices[0]['pdf_path']).exists()
    result = request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': True})
    assert result == {'deleted_documents': 1, 'retained_documents': []}
    assert not (documents / invoices[0]['pdf_path']).exists()
    assert (documents / invoices[1]['pdf_path']).read_bytes() == kept_pdf
    assert foreign.read_bytes() == b'keep' and backup.read_bytes() == backup_bytes
    assert not list(documents.glob('.ttc-archive-delete-*'))
    assert request(client, 'GET', '/api/archived-profiles') == []
    request(client, 'GET', '/api/archived-profiles/1/invoices', expected=404)
    request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': True}, expected=404)
    db.initialize_database(database)
    assert db.list_profiles(database) == [{'id': keep, 'name': 'Behalten'}]
    with db.get_connection(database) as connection:
        assert not connection.execute('PRAGMA foreign_key_check').fetchall()
        for table in db.PROFILE_DELETE_TABLES:
            assert not connection.execute(f'SELECT 1 FROM {table} WHERE organization_id=1').fetchone()
    assert request(client, 'POST', '/api/profiles', body={'name': 'Neu'}, expected=201)['id'] > keep


@pytest.mark.parametrize('missing', [False, True])
def test_empty_or_missing_documents_can_be_purged(environment, missing):
    client, _, documents = environment
    request(client, 'POST', '/api/profiles', body={'name': 'Keep'}, expected=201)
    if missing:
        training(client, 1, activity(client, 1))
        invoice = request(client, 'POST', '/api/invoices', body={'year': 2025, 'month': 1}, expected=201)
        (documents / invoice['pdf_path']).unlink()
    request(client, 'DELETE', '/api/profiles/1', body=request(client, 'GET', '/api/profiles/1/deletion'))
    summary = request(client, 'GET', '/api/archived-profiles/1/deletion')
    assert request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': True})['deleted_documents'] == 0


def test_failed_database_delete_keeps_archive_and_pdf(environment):
    client, database, documents = environment
    _, invoices = archived_fixture(client, documents)
    pdf = (documents / invoices[0]['pdf_path']).read_bytes()
    summary = request(client, 'GET', '/api/archived-profiles/1/deletion')
    with db.get_connection(database) as connection:
        connection.execute("CREATE TRIGGER fail_archive_purge BEFORE DELETE ON organizations BEGIN SELECT RAISE(ABORT, 'injected'); END")
    request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': True}, expected=409)
    assert request(client, 'GET', '/api/archived-profiles/1/deletion') == summary
    assert (documents / invoices[0]['pdf_path']).read_bytes() == pdf
    with db.get_connection(database) as connection:
        assert not connection.execute('PRAGMA foreign_key_check').fetchall()


def test_failed_pdf_cleanup_reports_retained_file(environment, monkeypatch):
    client, _, documents = environment
    _, invoices = archived_fixture(client, documents)
    pdf = (documents / invoices[0]['pdf_path']).read_bytes()
    def fail(*args, **kwargs):
        raise PermissionError('injected file failure')
    monkeypatch.setattr(DocumentStore, 'delete', fail)
    summary = request(client, 'GET', '/api/archived-profiles/1/deletion')
    result = request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': True})
    assert result == {'deleted_documents': 0, 'retained_documents': [invoices[0]['pdf_path']]}
    assert (documents / invoices[0]['pdf_path']).read_bytes() == pdf
    assert request(client, 'GET', '/api/archived-profiles') == []


def test_active_profile_cannot_be_purged(environment):
    client, _, _ = environment
    request(client, 'DELETE', '/api/archived-profiles/1', body={
        'id': 1, 'name': 'TTC', 'invoice_ids': [], 'documents': 0, 'confirmed': True}, expected=404)
    assert request(client, 'GET', '/api/profiles')[0]['id'] == 1


def test_purge_nondefault_archive_preserves_default_profile(environment):
    client, database, documents = environment
    other = request(client, 'POST', '/api/profiles', body={'name': 'Archiv'}, expected=201)['id']
    training(client, other, activity(client, other))
    invoice = request(client, 'POST', '/api/invoices', other, {'year': 2025, 'month': 1}, 201)
    request(client, 'DELETE', f'/api/profiles/{other}', body=request(client, 'GET', f'/api/profiles/{other}/deletion'))
    summary = request(client, 'GET', f'/api/archived-profiles/{other}/deletion')
    request(client, 'DELETE', f'/api/archived-profiles/{other}', body={**summary, 'confirmed': True})
    assert request(client, 'GET', '/api/profiles') == [{'id': 1, 'name': 'TTC'}]
    assert not (documents / invoice['pdf_path']).exists()
    db.initialize_database(database)
    assert len(db.list_profiles(database)) == 1


def test_symlink_pdf_is_rejected_without_deleting_archive(environment, tmp_path):
    client, _, documents = environment
    _, invoices = archived_fixture(client, documents)
    pdf = documents / invoices[0]['pdf_path']
    pdf.unlink()
    foreign = tmp_path / 'outside.pdf'; foreign.write_bytes(b'foreign')
    pdf.symlink_to(foreign)
    summary = request(client, 'GET', '/api/archived-profiles/1/deletion')
    request(client, 'DELETE', '/api/archived-profiles/1', body={**summary, 'confirmed': True}, expected=422)
    assert request(client, 'GET', '/api/archived-profiles/1/deletion') == summary
    assert pdf.is_symlink() and foreign.read_bytes() == b'foreign'
