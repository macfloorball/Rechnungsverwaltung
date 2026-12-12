import base64
from contextlib import closing
import hashlib
from io import BytesIO
import json
from pathlib import Path
import sqlite3
from uuid import uuid4

import pytest
from PIL import Image

from backend import database as db
from backend.document_errors import DocumentChangedError
from backend.import_assets import inventarise_assets
from backend.invoice_generator import build_invoice_filename


def png():
    stream = BytesIO()
    Image.new("RGBA", (2, 2), (1, 2, 3, 255)).save(stream, format="PNG")
    return stream.getvalue()


def freeze(live, target):
    with closing(sqlite3.connect(live)) as source, closing(sqlite3.connect(target)) as copy:
        source.backup(copy)
    return target


@pytest.fixture
def selected(tmp_path):
    live = tmp_path / "live.db"
    db.initialize_database(live)
    image = png()
    signature = json.dumps({"data_base64": base64.b64encode(image).decode(), "enabled": False})
    snapshot_text = json.dumps({"signature_json": signature, "name": "Historical Ä"}, ensure_ascii=False)
    invoice = db.create_invoice_with_items({"year": 2026, "month": 1, "is_preview": 0,
        "invoice_date": "2026-01-31", "invoice_number": "01", "total_amount_cents": 0,
        "invoice_snapshot_json": snapshot_text, "logo_snapshot": image, "logo_media_type": "image/png"}, [], live)
    name = build_invoice_filename(2026, 1)
    with db.get_connection(live) as connection:
        connection.execute("UPDATE invoices SET pdf_path=? WHERE id=?", (name, invoice))
        connection.execute("UPDATE organizations SET logo_data=?,logo_media_type='image/png',logo_enabled=0,signature_json=? WHERE id=1", (image, signature))
    documents = tmp_path / "documents"
    documents.mkdir()
    (documents / name).write_bytes(b"%PDF-1.7\nbytes\x00\n%%EOF\n")
    frozen = freeze(live, tmp_path / "snapshot.db")
    return frozen, documents, name


def test_five_roles_repeatable_bytes_and_originals_unchanged(selected):
    snapshot, documents, name = selected
    before, pdf = snapshot.read_bytes(), (documents / name).read_bytes()
    namespace = uuid4()
    results = []
    for _ in range(2):
        with inventarise_assets(snapshot, documents, namespace) as inventory:
            rows = list(inventory.rows())
            assert {row["role"] for row in rows} == {"invoice_pdf", "profile_logo", "profile_signature", "invoice_logo_snapshot", "invoice_signature"}
            assert all(row["status"] == "valid" for row in rows)
            for row in rows:
                content = inventory.store.get_file(row["name"]).read_bytes()
                assert hashlib.sha256(content).hexdigest() == row["sha256"]
                assert content == (pdf if row["role"] == "invoice_pdf" else png())
            results.append(rows)
            directory = inventory.store.directory
    assert results[0] == results[1]
    assert snapshot.read_bytes() == before and (documents / name).read_bytes() == pdf
    assert not directory.exists()


@pytest.mark.parametrize("kind", ["missing", "invalid", "casefold", "unbound", "symlink"])
def test_document_findings_never_invent_owners(selected, kind):
    snapshot, documents, name = selected
    if kind == "missing":
        (documents / name).unlink()
    elif kind == "invalid":
        (documents / name).write_bytes(b"not a PDF")
    elif kind == "casefold":
        (documents / name.upper()).write_bytes(b"%PDF-1.7\n%%EOF")
        if len(list(documents.iterdir())) != 2:
            pytest.skip("Case-insensitive filesystem")
    elif kind == "unbound":
        (documents / "extra.pdf").write_bytes(b"%PDF-1.7\n%%EOF")
    else:
        (documents / name).unlink()
        try:
            (documents / name).symlink_to(snapshot)
        except OSError:
            pytest.skip("Symlinks unavailable")
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        rows = list(inventory.rows())
        code = {"missing": "missing_pdf", "invalid": "invalid_pdf", "casefold": "ambiguous_pdf", "unbound": "unbound_document", "symlink": "invalid_pdf"}[kind]
        assert any(row.get("issue") == code for row in rows)
        if kind != "unbound":
            assert not any(row["role"] == "invoice_pdf" and row["status"] == "valid" for row in rows)


def test_missing_document_directory_is_not_created(selected):
    snapshot, documents, name = selected
    (documents / name).unlink()
    documents.rmdir()
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        assert any(row.get("issue") == "missing_documents_directory" for row in inventory.rows())
    assert not documents.exists()


def test_invalid_inline_and_external_reference_are_findings(selected):
    snapshot, documents, _ = selected
    with db.get_connection(snapshot) as connection:
        connection.execute("UPDATE organizations SET logo_data=NULL,logo_path='/external/logo.png',signature_json=? WHERE id=1", ('{"unknown":true}',))
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        issues = {row.get("issue") for row in inventory.rows()}
        assert {"legacy_external", "invalid_signature"} <= issues


def test_context_closes_started_iterator_and_detects_source_change(selected):
    snapshot, documents, _ = selected
    with pytest.raises(DocumentChangedError):
        with inventarise_assets(snapshot, documents, uuid4()) as inventory:
            iterator = inventory.rows()
            next(iterator)
            with snapshot.open("ab") as writer:
                writer.write(b"external change")
    with pytest.raises(RuntimeError, match="closed"):
        next(iterator)


def test_ambiguous_pdf_reference_case_insensitive_across_profiles(selected):
    snapshot, documents, name = selected
    with db.get_connection(snapshot) as connection:
        connection.execute("INSERT INTO invoices(organization_id,year,month,is_preview,invoice_date,invoice_number,total_amount_cents,pdf_path) VALUES(1,2026,2,0,'2026-02-28','02',0,?)", (name.upper(),))
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        assert any(row.get("issue") == "ambiguous_pdf" for row in inventory.rows())
        assert not any(row["role"] == "invoice_pdf" and row["status"] == "valid" for row in inventory.rows())


def test_oversized_inline_is_issue_without_reading_oversized_value(selected):
    snapshot, documents, _ = selected
    with db.get_connection(snapshot) as connection:
        connection.execute("UPDATE organizations SET logo_data=? WHERE id=1", (b"x" * 2_000_001,))
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        assert any(row.get("issue") == "oversized_image" for row in inventory.rows())


def test_same_stat_pdf_modification_is_detected_on_context_exit(selected):
    import os
    snapshot, documents, name = selected
    path = documents / name
    with pytest.raises(DocumentChangedError):
        with inventarise_assets(snapshot, documents, uuid4()):
            info = path.stat()
            original = path.read_bytes()
            path.write_bytes(original.replace(b"bytes", b"other"))
            os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns))


def test_archived_profile_does_not_replace_historical_invoice_assets(selected):
    snapshot, documents, _ = selected
    with db.get_connection(snapshot) as connection:
        connection.execute("UPDATE organizations SET is_archived=1,logo_data=NULL,signature_json=NULL WHERE id=1")
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        valid = [row for row in inventory.rows() if row["status"] == "valid"]
        assert {row["role"] for row in valid} == {"invoice_pdf", "invoice_logo_snapshot", "invoice_signature"}
        assert all(inventory.store.get_file(row["name"]).exists() for row in valid)


@pytest.mark.parametrize("kind", ["wide", "deep", "critical", "escaped_critical", "unrelated_duplicate"])
def test_signature_json_resource_bounds_and_only_asset_key_ambiguity(selected, kind):
    snapshot, documents, _ = selected
    encoded = base64.b64encode(png()).decode()
    if kind == "wide":
        text = json.dumps({"data_base64": encoded, "extra": [0] * 257})
    elif kind == "deep":
        text = '{"data_base64":"' + encoded + '","extra":' + '[' * 34 + '0' + ']' * 34 + '}'
    elif kind == "critical":
        text = '{"data_base64":"' + encoded + '","data_base64":"' + encoded + '"}'
    elif kind == "escaped_critical":
        text = '{"data_base64":"' + encoded + '","data_\\u0062ase64":"' + encoded + '"}'
    else:
        text = '{"data_base64":"' + encoded + '","legacy":1,"legacy":2}'
    with db.get_connection(snapshot) as connection:
        connection.execute("UPDATE organizations SET signature_json=? WHERE id=1", (text,))
    before = snapshot.read_bytes()
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        rows = [row for row in inventory.rows() if row["role"] == "profile_signature"]
        assert len(rows) == 1
        assert rows[0]["status"] == ("valid" if kind == "unrelated_duplicate" else "issue")
    assert snapshot.read_bytes() == before


def test_unique_casefold_alias_has_explicit_provenance_without_rename_or_duplicate(selected):
    snapshot, documents, name = selected
    upper = name.upper()
    temporary = documents / "case-temporary"
    (documents / name).rename(temporary)
    temporary.rename(documents / upper)
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        rows = list(inventory.rows())
        pdf = next(row for row in rows if row["role"] == "invoice_pdf" and row["status"] == "valid")
        assert pdf["source_name"] == upper and pdf["reference_name"] == name and pdf["case_variant"] is True
        assert not any(row.get("issue") == "unbound_document" for row in rows)
    assert (documents / upper).exists()


def test_unsupported_nested_signature_object_is_issue_not_a_crash(selected):
    snapshot, documents, _ = selected
    text = json.dumps({"signature_json": {"data_base64": base64.b64encode(png()).decode()}})
    with db.get_connection(snapshot) as connection:
        connection.execute("UPDATE invoices SET invoice_snapshot_json=?", (text,))
    with inventarise_assets(snapshot, documents, uuid4()) as inventory:
        assert any(row["role"] == "invoice_signature" and row.get("issue") == "invalid_signature" for row in inventory.rows())
