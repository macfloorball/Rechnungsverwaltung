"""Helpers for explicitly rebuilding historical schemas from synthetic fixtures."""


def remove_sync_schema(connection):
    """Test-only downgrade preparation; never a supported application downgrade.

    A fixture marked as v8/v9/v12 must not retain v16 triggers that reference
    columns or tables the historical test intentionally removes.
    """
    for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND name GLOB 'sync_*'").fetchall():
        connection.execute(f'DROP TRIGGER "{name}"')
    for table in ("sync_outbox", "sync_inbox", "sync_entities", "sync_settings"):
        connection.execute(f'DROP TABLE "{table}"')
    connection.execute("DELETE FROM schema_migrations WHERE version=16")
