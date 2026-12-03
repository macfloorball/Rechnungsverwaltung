"""Explicit permanent deletion of archived profiles and their owned documents."""
import sqlite3

from backend.database import (
    get_connection, PROFILE_DELETE_TABLES, RecordNotFoundError,
    InvalidRecordError, validate_profile_relationships, invoice_document_deletion_guard,
    InvoiceDeletionConflictError,
)
from backend.document_storage import DocumentStore
from backend.invoice_documents import invoice_document_name
from backend.storage_errors import DatabaseAccessError


def deletion_summary(identifier, database_path, connection=None):
    if connection is None:
        with get_connection(database_path) as connection:
            return deletion_summary(identifier, database_path, connection)
    row = connection.execute(
        'SELECT profile_name FROM organizations WHERE id=? AND is_archived=1', (identifier,)
    ).fetchone()
    if row is None:
        raise RecordNotFoundError('Archiviertes Profil wurde nicht gefunden.')
    invoices = connection.execute(
        'SELECT id, pdf_path FROM invoices WHERE organization_id=? ORDER BY id', (identifier,)
    ).fetchall()
    return {'id': identifier, 'name': row[0], 'invoice_ids': [row[0] for row in invoices],
            'documents': sum(bool(row[1]) for row in invoices)}


def purge_archived_profile(identifier, expected, database_path, invoice_directory):
    documents = DocumentStore(invoice_directory)
    selected = []
    with get_connection(database_path) as connection:
        connection.execute('BEGIN IMMEDIATE')
        if deletion_summary(identifier, database_path, connection) != expected:
            raise InvalidRecordError('Das Archiv wurde geändert. Bitte die Löschübersicht erneut öffnen.')
        validate_profile_relationships(connection)
        connection.row_factory = sqlite3.Row
        invoices = [dict(row) for row in connection.execute(
            'SELECT * FROM invoices WHERE organization_id=? ORDER BY id', (identifier,))]
        for invoice in invoices:
            if not invoice['pdf_path']:
                continue
            reference = invoice_document_name(invoice)
            owners = connection.execute(
                'SELECT id FROM invoices WHERE pdf_path=? COLLATE NOCASE', (reference,)
            ).fetchall()
            if [row[0] for row in owners] != [invoice['id']]:
                raise InvalidRecordError('Eine PDF-Datei gehört nicht eindeutig zu diesem Archiv. Es wurde nichts gelöscht.')
            try:
                selected.append((reference, documents.get_identity(reference)))
            except FileNotFoundError:
                pass
        # Remove the parent first, so archive guards no longer match. Foreign
        # keys remain enabled and are checked at commit; IDs are never reused.
        connection.execute('PRAGMA defer_foreign_keys=ON')
        connection.execute('DELETE FROM organizations WHERE id=? AND is_archived=1', (identifier,))
        for table in PROFILE_DELETE_TABLES:
            connection.execute(f'DELETE FROM {table} WHERE organization_id=?', (identifier,))
    # Match ordinary invoice deletion: no PDF is touched until SQLite commits.
    # Check ownership again under a writer lock and retain replaced/locked files,
    # reporting their names so a partial file cleanup is never called complete.
    retained = []
    for reference, identity in selected:
        try:
            with invoice_document_deletion_guard(reference, database_path):
                documents.delete(reference, expected=identity, missing_ok=True)
        except (OSError, ValueError, sqlite3.DatabaseError, DatabaseAccessError, InvoiceDeletionConflictError):
            retained.append(reference)
    return {'deleted_documents': len(selected) - len(retained), 'retained_documents': retained}
