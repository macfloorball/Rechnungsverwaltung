# #91 – lokale Datei- und Inlineasset-Inventur

## Begrenzte Einheit

Die Inventur verarbeitet ausschließlich einen ausdrücklich eingefrorenen, geprüften Schema-16-Snapshot und einen ausdrücklich vorgegebenen privaten Dokumentenbestand. Sie erstellt einen temporären Diskindex mit wiederholbar lesbaren logischen Asseteinträgen und Befunden sowie geprüften privaten Kopien gültiger Dateibytes. Ein expliziter UUID-Namespace erlaubt stabile lokale File-UUID5; deren Zuordnung begründet noch keine Cloudbindung.

Keine Quelle wird verändert, migriert, entfernt oder ersetzt. Keine Uploads, Serverreservierungen, Filepins, Entitybody-Änderungen, Paketplanänderungen, Publikationsmarker, Workspacewechsel oder Benutzeroberfläche gehören dazu. Offene Logout-/RAM-Entscheidungen bleiben offen. Die Inventur ist keine vollständige Importfreigabe.

## Tatsächliche Quellen und Rollen

| Rolle aus #92 | Quelle im Snapshot | Eigentümer |
| --- | --- | --- |
| `invoice_pdf` | `invoices.pdf_path`, ausschließlich der vorgegebene Dokumentenbestand | UUID der Rechnung |
| `profile_logo` | `organizations.logo_data` und `logo_media_type`, auch bei deaktiviertem Logo | UUID des Profils |
| `invoice_logo_snapshot` | `invoices.logo_snapshot` und `logo_media_type` | UUID der Rechnung |
| `profile_signature` | `organizations.signature_json`: JSON-Objekt mit `data_base64` | UUID des Profils |
| `invoice_signature` | `invoices.invoice_snapshot_json`: darin `signature_json` als JSON-STRING, darin `data_base64` | UUID der Rechnung |

Historische Rechnungsbilder werden ausschließlich aus den jeweiligen gespeicherten Rechnungswerten gewonnen. Aktuelle Profilbilder ersetzen niemals fehlende historische Bilder. Snapshotstrings und Inline-BLOBs bleiben unverändert; decodierte Dateikopien sind zusätzliche geprüfte Ableitungen.

Für PDFs prüft die reine Funktion `invoice_document_name` die zulässige finale Zuordnung. Der Eigentümerzähler wird über dieselbe unveränderlich geöffnete Snapshotverbindung mit der bestehenden `COLLATE NOCASE`-Semantik über alle Eigentümer abgefragt. `get_owned_invoice_document` wird nicht benutzt, da dieser Helper einen weiteren App-Datenbankzugriff öffnen würde. Vorschauen erhalten nicht automatisch finale PDF-Eigentümerschaft. Mehrere Rechnungen mit derselben Referenz bleiben mehrdeutig.

Ein vorhandenes `logo_path` berechtigt nicht zum Lesen externer Dateien. Legacy-Pfade außerhalb des vorgegebenen Stores und nicht unterstützte Kodierungen erscheinen als Befunde. Ungebundene Dokumentdateien werden erfasst, erhalten aber keine erfundene Rechnungs-/Profilzuordnung. Verzeichnisse, Symlinks und andere besondere Dateitypen werden weder verfolgt noch als gültige Assets kopiert.

## Prüfung und Ausgabe

Der Diskindex bindet Quellsnapshot-Hash, Namespace und je logischem Asset Eigentümer-UUID, Quellslot/Rolle, stabile lokale File-ID, MIME, Größe, Hash und Ergebnis. Die UUID5-Ableitung muss einen versionierten, eindeutig abgegrenzten Namen aus Eigentümer und Slot verwenden; gleiche Bytes verschiedener Eigentümer dürfen dadurch nicht still dieselbe logische Identität erhalten. Exakte Ableitung und API werden mit dem finalen Implementierungsstand dokumentiert.

Gültige Bytes werden über `backend.file_transfer.receive_file` in einen eigenen privaten DocumentStore übernommen: PDF maximal 10.000.000 Bytes, Logos/Signaturen maximal 2.000.000 Bytes; vorhandene MIME-/Format-/Bildgrenzen gelten unverändert. Reine Helper aus Dateitransfer/Signaturprüfung werden wiederverwendet; `backend.main` wird wegen App-/DB-Startwirkungen nicht importiert. Original-PDFs werden ausschließlich gelesen. Hash und Identität werden vor/nach der Übernahme geprüft. Bereits vorhandene Ziele werden nicht überschrieben. Speicher bleibt auf einzelne technisch begrenzte Werte und Chunks begrenzt; Gesamtbefunde und Deskriptoren werden im SQLiteindex statt einer Gesamtliste gehalten.

Mindestens unterschieden werden verfügbare, fehlende, ungültige, mehrdeutige und extern/nicht unterstützt referenzierte Assets. Fehlende optionale Werte bedeuten nicht automatisch einen beschädigten Datensatz. Ungebundene Dateien sind eigene Befunde. Unbekannte Base64formen werden nicht heuristisch repariert. Eine reine Inventur darf Befunde zurückgeben; fehlende oder ungültige erforderliche Assets verhindern eine spätere Transferfreigabe. Die Nutzerentscheidung über Reparatur, Ausschluss oder Abbruch wird damit nicht vorweggenommen.

Logische Assetanzahl, geprüfte physische Kopien und ungebundene Dateien werden getrennt gezählt. Gleicher Hash bedeutet allein keine identische Eigentümerschaft. Eine eventuell spätere accountinterne Blob-Deduplizierung ist ein anderer Schritt.

## Backupbezug und Abnahmegrenze

`backend.backup_service.create_backup` sichert eine konsistente Datenbankkopie inklusive Inlineassets und ALLE regulären Dokumente, nicht nur zugewiesene Rechnungs-PDFs. Externe `logo_path`-Ziele werden dadurch nicht automatisch gesichert. `stage_backup` prüft Archivbelege und referenzierte PDFs; es kann eine Wegwerfkopie migrieren und gehört deshalb nicht in die schreibfreie Snapshotinventur. Die vorhandenen Backupgrenzen von 8 GiB/100.000 Einträgen sind keine neu eingeführten Cloudquoten.

Diese Einheit ersetzt keine Sicherheitskopie, Backuporchestrierung oder spätere Wiederherstellungsprüfung. Ein bisher nur für Entitybytes vorbereiteter Paketplan wird nicht verändert und nicht als vollständiger Dateiimport bezeichnet.

## Gezielte Abnahmekriterien

- Alle fünf Rollen aus synthetischem Snapshot korrekt erkennen; historische Signatur aus verschachteltem JSONstring, deaktiviertes Profil-Logo weiterhin vorhanden.
- Finale eindeutige PDF übernehmen; fehlende, Vorschau-, falsche und mehrfach beanspruchte Referenzen als Befund, keine fremden Pfadzugriffe.
- Defektes Base64, falscher MIME/Format, zu große Bilder/PDFs sowie besondere Dateien/Symlinks werden nicht transferfähig; Originale bytegleich.
- Ungebundene Datei und externer Legacy-Pfad erscheinen ohne erfundene Eigentümerschaft; keine Leseoperation außerhalb des ausgewählten Stores.
- Wiederholte Inventur mit gleichem Namespace liefert stabile logische IDs/Hashes; gleiche Bytes in mehreren Slots behalten getrennte Identitäten und korrekte Zähler.
- Quell-/Dokumentwechsel wird erkannt; Fehler bereinigen nur eigenen temporären Inhalt. Kein Gesamtimportbuffer oder ungeprüftes Überschreiben.

Stand: vereinbarter Implementierungsvertrag; konkrete API, technische JSON-/SQLite-Grenzen und tatsächliche Testnachweise werden nach Sourceabnahme ergänzt.
