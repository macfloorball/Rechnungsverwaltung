#!/usr/bin/env python3
"""Print schema metadata from a NEW temporary database; never open user data."""
import json
from pathlib import Path
import sqlite3
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.database import SCHEMA_VERSION, initialize_database


def inventory():
    with tempfile.TemporaryDirectory(prefix="ttc-cloud-inventory-") as temporary:
        database = Path(temporary) / "inventory.db"
        initialize_database(database)
        with sqlite3.connect(database) as connection:
            connection.row_factory = sqlite3.Row
            objects = [dict(row) for row in connection.execute(
                "SELECT type, name, tbl_name, sql FROM sqlite_master "
                "WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"
            )]
            tables = {}
            for entry in objects:
                if entry["type"] != "table":
                    continue
                # Identifier originates only from the freshly initialized schema.
                identifier = '"' + entry["name"].replace('"', '""') + '"'
                tables[entry["name"]] = {
                    "columns": [dict(row) for row in connection.execute(f"PRAGMA table_info({identifier})")],
                    "foreign_keys": [dict(row) for row in connection.execute(f"PRAGMA foreign_key_list({identifier})")],
                    "indexes": [dict(row) for row in connection.execute(f"PRAGMA index_list({identifier})")],
                }
            migrations = [row[0] for row in connection.execute("SELECT version FROM schema_migrations ORDER BY version")]
            if migrations != list(range(1, SCHEMA_VERSION + 1)):
                raise ValueError(f"Unexpected migration sequence: {migrations}")
            if connection.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise ValueError("Temporary database integrity check failed")
            if connection.execute("PRAGMA foreign_key_check").fetchall():
                raise ValueError("Temporary database foreign key check failed")
            return {"schema_version": SCHEMA_VERSION, "migrations": migrations, "tables": tables, "objects": objects}


if __name__ == "__main__":
    print(json.dumps(inventory(), ensure_ascii=False, indent=2))
