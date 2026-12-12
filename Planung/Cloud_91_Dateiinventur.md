# #91 – lokale Datei- und Inlineasset-Inventur

Stand: 12.12.2026. Implementierte und lokal unabhängig geprüfte Teil-Einheit;
keine vollständige Erstlogin- oder Importfreigabe.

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

Genau ein physischer Casealias darf nach bewiesener eindeutiger DB-Zuordnung
rein lesend aufgelöst werden. Die PDFzeile enthält dazu `source_name`,
`reference_name` und `case_variant`; nichts wird umbenannt. Mehrere Casevarianten
bleiben mehrdeutig. Ohne `pdf_path` wird kein PDFslot erfunden; diese Inventur
ist keine vollständige Prüfung einer Pflicht zum Vorhandensein einer PDF.

Ein vorhandenes `logo_path` berechtigt nicht zum Lesen externer Dateien. Ein Legacy-Fallback bei fehlendem nutzbaren Inlinewert und nicht unterstützte Kodierungen erscheinen als Befunde. Ungebundene Dokumentnamen werden als `unbound_document` erfasst, erhalten aber keine erfundene Rechnungs-/Profilzuordnung. Sie werden dabei nicht vollständig inhaltlich gehasht oder nach besonderem Dateityp klassifiziert. Verzeichnisse, Symlinks und andere besondere Dateitypen werden nicht als gültige Assets kopiert.

## Prüfung und Ausgabe

Die API lautet `with inventarise_assets(snapshot, documents, namespace) as inventory`.
`inventory.store` enthält private validierte Kopien; `inventory.rows()` liefert
wiederholbar kleine SQLitezeilen, `inventory.source_hash` den geprüften
Snapshot-Hash. Zeilen enthalten `role`, `owner_uuid`, `status` (`valid` oder
`issue`) sowie bei Befunden `issue`. Gültige Assets ergänzen `file_id`, `name`,
`mime_type`, `size`, `sha256`. Die File-ID ist
`UUID5(namespace, 'asset-v1:' + role + ':' + owner_uuid)`; gleiche Bytes in
verschiedenen Slots erhalten getrennte logische IDs. Dies ist ein temporärer
Kontext, keine dauerhaft gespeicherte Namespace-/Account-Metadatenbindung.

Gültige Bytes werden über `backend.file_transfer.receive_file` in einen eigenen privaten DocumentStore übernommen: PDF maximal 10.000.000 Bytes, Logos/Signaturen maximal 2.000.000 Bytes; vorhandene MIME-/Format-/Bildgrenzen gelten unverändert. Reine Helper aus Dateitransfer/Signaturprüfung werden wiederverwendet; `backend.main` wird wegen App-/DB-Startwirkungen nicht importiert. Original-PDFs werden ausschließlich gelesen. Hash und Identität werden vor/nach der Übernahme geprüft. Bereits vorhandene Ziele werden nicht überschrieben. Speicher bleibt auf einzelne technisch begrenzte Werte und Chunks begrenzt; Gesamtbefunde und Deskriptoren werden im SQLiteindex statt einer Gesamtliste gehalten.

Mindestens unterschieden werden verfügbare, fehlende, ungültige, mehrdeutige und extern/nicht unterstützt referenzierte Assets. Fehlende optionale Werte bedeuten nicht automatisch einen beschädigten Datensatz. Ungebundene Dateien sind eigene Befunde. Unbekannte Base64formen werden nicht heuristisch repariert. Ein späterer Koordinator muss Befunde vor einer Transferfreigabe behandeln; die Inventur besitzt keinen globalen Freigabewert und nimmt keine Entscheidung über Reparatur, Ausschluss oder Abbruch vorweg.

Zähler sind bei Bedarf getrennt aus den Zeilen abzuleiten; separate Count-
Properties gibt es nicht. Gleicher Hash bedeutet allein keine identische
Eigentümerschaft. Eine spätere accountinterne Blob-Deduplizierung ist ein
anderer Schritt.

SQLwertgrenzen werden nach UTF-8-Bytes geprüft; Snapshottexte sind auf die
bestehenden 8 MiB begrenzt. Vor dem JSONbaumaufbau prüft ein Scanner Tiefe 32,
4096 Werte, 256 Mitglieder pro Container und maximal 1024 Bytes pro Schlüsseltoken.
Grenzen gelten je Parserlauf. Nur doppelte kritische Schlüssel `signature_json`
und `data_base64` werden als mehrdeutig abgewiesen; andere historische
Duplikate und die Originalstrings bleiben unverändert. Struktur-/Formatfehler
werden als Signatur-/Snapshotbefund ausgegeben. Quelle und erfolgreich kopierte
PDFs werden am Kontextende erneut geprüft; dies ist keine vollständige
Byteprüfung sämtlicher ungebundener Dokumente.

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

## Tatsächliche Abnahme

Die 20 gezielten Inventurtests bestanden durch den Implementierungsagenten.
Unabhängig bestanden am unveränderten `57c62b7` alle 73 kombinierten Tests in
9,72 s: 20 Inventur-, 18 Compiler-, 12 Encoder- und 23 Paketplantests.
Source-/Vertragsreview ohne offene Blocker.

Der echte isolierte Worker-Smoke bestand in 18,042 s: fünf synthetische Rollen
(PDF, PNG und JPEG) aus der Inventur, bytegleiche aktuelle und historische
Assets, private Stagingreservierung, tatsächliche Uploads und Retry mit gleicher
Upload-ID. Ungebundene Dateien waren weiterhin nicht abrufbar. Dauerhafter
Entityplan mit sechs Paketen, Container-/Entity-/Graphprüfung und Replay
blieben grün; Entities, Syncgruppen und Dateibindungen blieben leer.

Neue commitbezogene CI separat prüfen. Diese Abnahme schließt #91 nicht ab.
