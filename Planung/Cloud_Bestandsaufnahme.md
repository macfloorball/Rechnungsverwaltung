# Cloud-Bestandsaufnahme – Issue #87

Stand: 03.12.2026. Grundlage ist der Code von Desktop 1.0.3 auf dem für #87 angelegten Entwicklungsbranch. Diese Bestandsaufnahme verändert weder produktive Funktionen noch Migrationen. Es wurden ausschließlich Quellcode und eine neu erzeugte temporäre Datenbank untersucht, keine lokalen Nutzerdaten.

## Reproduzierbares Schema-Inventar

Aus dem Repository-Verzeichnis mit installierten Python-Abhängigkeiten:

```bash
.venv/bin/python cloud/inventory/schema_inventory.py > /tmp/ttc-schema.json
cmp cloud/inventory/schema-v16.json /tmp/ttc-schema.json
```

Das Skript akzeptiert absichtlich keinen Datenbankpfad. Es erzeugt eine leere Datenbank in einem temporären Verzeichnis, führt den echten Initialisierungs-/Migrationspfad aus und entfernt sie anschließend. Ausgabe: sämtliche Tabellen und Spalten mit Typen, Defaults und Primärschlüsseln, Fremdschlüssel, Indizes sowie vollständige SQL-Definitionen von Tabellen, expliziten Indizes und Triggern. SQLite-interne Tabellen werden ausgeschlossen; interne Constraint-Indizes stehen in den jeweiligen Indexlisten. Das Skript prüft die lückenlose Migrationsfolge, `integrity_check` und `foreign_key_check`.

Das historische [Schema-Inventar 15](../cloud/inventory/schema-v15.json) bleibt als Ausgangspunkt von #87 erhalten. Das zusätzliche [Schema-Inventar 16](../cloud/inventory/schema-v16.json) beschreibt den Entwicklungsstand von #88 einschließlich Sync-Metadaten. Die folgenden Abschnitte dokumentieren den fachlichen Ausgangszustand vor #88; die Ergänzungen sind im [lokalen Sync-Datenmodell](Cloud_Sync_Datenmodell.md) beschrieben. Nach zukünftigen Migrationen muss das Inventar erneut erzeugt und als neuer Stand abgelegt werden. Unterschiedliche SQLite-Versionen können SQL-Formatierung oder Metadatenreihenfolgen ändern; ein Unterschied ist zunächst fachlich zu prüfen.

## Datenmodell und Beziehungen

| Tabelle | Bedeutung und Sync-Relevanz |
| --- | --- |
| `organizations` | Rechnungsprofile mit Absender/Empfänger, Steuer-/Zahlungsangaben, Vorlagen, Logo und Unterschrift; `is_archived` schützt archivierte Profile. Ein Profil ist noch kein Cloud-Account. |
| `activity_types` | Tätigkeiten und Cent-Stundensätze je Profil; deaktivierte Einträge bleiben referenzierbar. |
| `weekly_plan` | Profilbezogene Wiederholungen mit Tätigkeit, Stunden, Rhythmus und erstem Datum. |
| `weekly_plan_months` | Bereits bearbeitete/generierte Monate je Profil; verhindert ungewollte Neugenerierung. |
| `trainings` | Termine, Status, Stunden, eingefrorener Stundensatz, Herkunft aus Wochenplan und Kennzeichnung manueller Änderungen. |
| `invoices` | Profil, Abrechnungsperiode, Vorschau/Finalstatus, Nummer, Datum, Gesamtbetrag, PDF-Referenz und historische JSON-/Logo-Snapshots. |
| `invoice_items` | Rechnungspositionen mit Rechnungs-, Trainings- und Profilbezug sowie historischen Beschreibungen/Preisen. Mit Rechnung konsistent behandeln. |
| `invoice_counters` | Jahresnummernzustand je Profil einschließlich Startnummer und Mindestnummer. |
| `invoice_number_legacy_floors` | Konservative Untergrenze für übernommene alte Nummernzustände. |
| `invoice_number_retired` | Gelöschte/gesperrte Seriennummern je Profil und Jahr. Nicht als entbehrliche Hilfsdaten behandeln. |
| `profile_identifiers` | Vergabehistorie lokaler Profil-IDs; verhindert Wiederverwendung gelöschter Profilidentitäten. |
| `schema_migrations` | Lokale Migrationshistorie; technische Metadaten, kein geräteübergreifend zu replizierender Fachbestand. |

Die exakten Fremdschlüssel und Constraints stehen im JSON-Inventar. Die Fachtabellen verwenden lokale numerische IDs und profilbezogene Beziehungen; zusammengesetzte Schlüssel existieren insbesondere bei Nummernzuständen und Wochenplan-Monaten. Im Ausgangszustand vor #88 gibt es noch keine globalen Sync-IDs, Account-Zuordnung, Änderungssequenz, Outbox/Inbox oder Sync-Tombstones. `invoice_number_retired` ist eine fachliche Nummernsperre und ersetzt keinen allgemeinen Lösch-Tombstone.

Trigger sichern Profilkonsistenz, unveränderliche Profilzuordnung, Schreibschutz archivierter Profile und die Markierung manuell veränderter Trainings. Das Erzeugen einer globalen Entitäts-ID darf diese Regeln nicht umgehen. Automatisch erzeugte Trainings und Rechnungsnummern brauchen fachliche Konfliktregeln; blindes Last-Write-Wins wäre unzureichend.

## Migrationen und Datenzugriffe

`backend/database.py` enthält Initialisierung, Schema-Version und die 15 versionierten Migrationen: Organisationsbezug, Rechnungsfelder, Wochenplanvorkommen, optionale Stunden, Generierungsherkunft, Vorschauen, Profile, Wiederholungen, Nummernkreise, Ansprechpartner, Profil-ID-Historie, gesperrte Nummern, Unterschriften, Profilarchiv und Startnummer. Vor einer Bestandsmigration wird eine SQLite-Sicherheitskopie mit Integritätsprüfung erstellt. Diese Datenbankkopie allein ersetzt kein vollständiges App-Backup mit PDFs.

`get_connection()` aktiviert Fremdschlüssel, liefert den Profilkontext über `current_profile()` und verwendet eine Transaktion pro Zugriff mit Rollback bei Fehlern. Fachliche Schreibpfade liegen in:

- `database.py`: generische Datensätze, Profile, Organisationseinstellungen, Wochenplan und Termine;
- `calendar_service.py`: Generierung/Anpassung wiederkehrender Termine;
- `invoice_numbering.py`: Nummernvergabe, Startzustände, Sperren und Korrekturen;
- `main.py`: API-Orchestrierung, Finalisierung, Rechnungspositionen/Snapshots, Revisionen, Löschung sowie Logo-/Unterschriftänderungen;
- `profile_archive.py`: endgültige Archivlöschung und zugehörige Dokumentbereinigung.

`main.py` enthält zusätzlich direkte SQL-Operationen innerhalb der Rechnungsabläufe. #88 muss deshalb alle Schreibpfade inventarisieren und Fachdatenänderung plus Outbox-Eintrag **in derselben tatsächlichen Transaktion** erfassen; ein alleiniger Hook in generischen CRUD-Funktionen wäre unvollständig. PDF-Erzeugung und Dateiveröffentlichung benötigen zusätzlich wiederanlaufbare Zustände, weil Dateisystem und SQLite keine gemeinsame atomare Transaktion besitzen.

FastAPI stellt lokale `/api`-Routen für Profile, Organisationseinstellungen/Logo/Unterschrift, Tätigkeiten, Wochenplan, Kalender/Trainings, Rechnungsvorschau, endgültige Rechnungen/PDFs/Revisionen, Jahresübersicht, Backup und Export bereit. Der Profilkontext kommt aus `X-Profile-ID` bzw. `profile_id`. Diese lokale Auswahl ist **keine Authentifizierung** und darf in einer Cloud-API nicht zur Account-Autorisierung werden. Rechnungs-PDFs werden über geprüfte Zuordnung und `DocumentStore` aufgelöst (`invoice_documents.py`, `document_storage.py`).

## Lokale Dateien und Pfade

`backend/paths.py` löst Pfade zur Laufzeit auf. `TTC_DATA_DIRECTORY` muss absolut sein; ohne Vorgabe verwendet direkter Webbetrieb `data/ttc.db`. Electron übergibt standardmäßig `app.getPath('userData')` als Datenverzeichnis (`electron/main.cjs`). Die Datenbank heißt `ttc.db`. `TTC_DOCUMENT_DIRECTORY` kann ein separates absolutes Dokumentenverzeichnis vorgeben; sonst liegt es unter `<Datenverzeichnis>/documents`, beim alten direkten Webbetrieb unter `rechnungen/`. Legacy-Importpfade werden beim Start berücksichtigt.

| Daten/Dateien | Bestehende Repräsentation | Folgerung |
| --- | --- | --- |
| Rechnungs-PDFs einschließlich Revisionen | Dokumentenablage, relative `pdf_path`-Referenzen; profilbezogene Namen und geprüfter alleiniger Eigentümer | Stabile Datei-ID, Hash und Account-/Entitätsbindung ergänzen; Pfad allein ist kein Cloud-Schlüssel. |
| Aktuelles Logo | `logo_data` BLOB und Medientyp in Organisation; zusätzlich Legacy-Feld `logo_path` | BLOBs und mögliche historische externe Referenzen beim Import berücksichtigen. |
| Historisches Logo | `invoices.logo_snapshot` plus Medientyp | Unabhängig vom aktuellen Profil-Logo erhalten. |
| Unterschriften | Base64-PNG, Maße und Position als `signature_json`; Rechnungskopie im historischen Snapshot | Inhalt nicht durch spätere Profiländerungen ersetzen; auch als Datei-/Payloadbestand inventarisieren. |
| Rechnungssnapshot | `invoice_snapshot_json`, getrennte Positionen, Gesamtbetrag und PDF | Als konsistente Rechnungseinheit schützen; vorhandene ausdrückliche Korrektur-/Revisionsabläufe beibehalten. |
| Exportziel je Profil | `invoice-export-folders.json` unter Electron-userData | Gerätespezifische absolute Pfade standardmäßig nicht synchronisieren. |
| Updatezugang/Updatezustände | Eigene Electron-Dateien; Zugang über `safeStorage` geschützt | Keine Übernahme als Cloud-Accountdaten; Cloud-Session getrennt speichern. |
| Sicherungen, CSV-/Dokumentenexporte | Vom Nutzer gewählte externe Ziele | Nicht automatisch hochladen; Export ist keine vollständige Wiederherstellungssicherung. |

## Backup und Wiederherstellung

`backup_service.py` reserviert einen Writer, verwendet das SQLite-Onlinebackup einschließlich bestätigter WAL-Inhalte, validiert die Kopie und übernimmt Dokumente mit Identitäts-/Änderungsprüfung. Ein ZIP enthält `database/ttc.db`, `documents/*` und ein Größen-/SHA-256-Manifest. Referenzierte PDFs müssen vorhanden sein; Limits betragen 8 GiB und 100.000 Einträge. In der DB gespeicherte Logos, Signaturen und Rechnungssnapshots sind damit eingeschlossen.

`backup_restore.py` validiert Manifest, Inhalte und Datenbank, verlangt ausdrückliche Bestätigung, sichert den aktuellen Bestand und stellt ausschließlich in ein neues Verzeichnis wieder her. Vorhandene Originaldaten werden nicht überschrieben; die Datenbank wird zuletzt veröffentlicht. Die App muss für die dokumentierte Offline-Wiederherstellung beendet sein.

Diese Sicherung umfasst **nicht pauschal das gesamte Electron-userData-Verzeichnis**: Exportzielkonfiguration, Updatezugang und andere Desktop-Betriebsdateien sind nicht automatisch enthalten. Legacy-Logo-Pfadreferenzen außerhalb der Datenbank/Dokumentenablage müssen vor Cloud-Import eigens geprüft werden. Cloud-Backups und Account-Export/Wiederherstellung existieren noch nicht. Relevante bestehende Tests: `test_backup.py`, `test_complete_backup.py`, `test_storage_import.py`, `test_storage_paths.py`, `test_signatures.py`, `test_profile_archive_deletion.py`.

## Electron, Sicherheit und Builds

Electron startet das lokale Python/FastAPI-Backend, lädt dessen Loopback-Origin und trennt Main-Prozess und Renderer. `preload.cjs` stellt begrenzte geprüfte IPC-Methoden bereit; es gibt keine allgemeine Dateisystem- oder beliebige IPC-Schnittstelle. Bestehende Methoden betreffen Version, Updates und Exportziele. Cloud-Anmeldedaten gehören nicht in Renderer-Storage oder unbeschränkte neue IPC-Aufrufe.

`update_credentials.cjs` zeigt eine vorhandene `safeStorage`-Integration; unter Linux werden unsichere Backends abgelehnt. Diese Updatezugangsdaten sind fachlich unabhängig von künftigen Cloud-Sessions. OS-Credential-Verfügbarkeit und Verhalten ohne sicheren Store müssen für Cloud explizit geprüft werden.

Root-`package.json` beschreibt Electron 45.3.1 und Node ab 22.12.0. Bestehende Windows-, AppImage- und RPM-Pakete liefern das Python-Backend mit. Relevante Einstiege: `.github/workflows/desktop-ci.yml`, `desktop-release.yml`, `rpm-release.yml`, `scripts/package_windows.cjs`, `build_appimage.cjs`, `prepare_linux_runtime.py`, `prepare_windows_runtime.py`, `prepare_rpm_release.py`. Prüfungen: Python-pytest und `npm run desktop:check`. #87 muss Cloud-Abhängigkeiten und lokale Prototypdaten außerhalb dieser Paketierungswege halten.

## Abgrenzung und nächste Entscheidungen

Dieses Dokument belegt den lokalen Ist-Zustand und das reproduzierbar erzeugte Schema. Es belegt keine bereits funktionierende Cloud, keinen Live-Deploymentnachweis und keine rechtliche Freigabe. Worker/D1/Better-Auth/R2-Kompatibilität, EU-Jurisdiktion, Tarife und Betriebsrisiken werden im getrennten Prototyp und in der Architekturentscheidung von #87 bewertet. Erst danach folgen produktive Migrationen (#88), Cloud-API/Auth (#89/#90), Account-Import (#91), Dateien (#92) und Synchronisierung (#93). Sicherheits- und Wiederherstellungsanforderungen aus #94 gelten schon bei diesen Schritten.

Entwicklungsstarts benötigen einen eigenen absoluten Datenpfad und Testdaten. Ein Git-Branch trennt keine Nutzerdaten. Vor jedem Folgeschritt müssen aktueller Code und Schema erneut abgeglichen werden.
