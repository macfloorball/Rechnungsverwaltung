# Lokale Sync-Grundlage (Schema 16, #88)

Stand: 03.12.2026. Anbieterneutral, ohne Netzwerk, Zugangsdaten oder automatische
Cloud-Aktivierung. Die Oberfläche bleibt lokal. Die [Anbieterentscheidung](Cloud_Architekturentscheidung.md)
ist weiterhin vertagt; insbesondere gibt es keine Freigabe kostenpflichtiger Dienste.

## Migration und Identitäten

Migration 15 → 16 ergänzt ausschließlich vier Sidecar-Tabellen und Trigger.
Fachwerte, numerische IDs, Fremdschlüssel, Rechnungsnummern und Snapshots werden
nicht umgeschrieben. Damit bleiben auch archivierte Profile unverändert; ihre
Schreibschutztrigger werden nicht umgangen. Vor Migration erstellt der
bestehende Mechanismus eine SQLite-Wiederherstellungskopie. Ein alter Client,
der höchstens Schema 15 versteht, lehnt Schema 16 ab. Ein Downgrade erfordert
eine passende Sicherung; Metadaten oder Trigger manuell zu entfernen ist kein
unterstützter Rückweg.

`sync_entities` weist jeder Zeile eine UUIDv4 und Generation zu. Die sechs
Tabellen mit `id` sind `organizations`, `activity_types`, `weekly_plan`,
`trainings`, `invoices`, `invoice_items`. Zusammengesetzte Schlüssel verwenden
`weekly_plan_months` (Profil, Monatsbeginn), `invoice_counters` (Profil, Jahr),
`invoice_number_retired` (Profil, Jahr, Nummer) und `invoice_number_legacy_floors`
(Profil). `local_key` ist ein JSON-Array in dieser festen Reihenfolge.
`profile_identifiers` und `schema_migrations` sind lokale Verwaltungsdaten und
werden nicht als fachliche Entitäten synchronisiert.

Gelöschte Zeilen behalten ihre UUID als Tombstone mit Löschzeit. Wird derselbe
lokale Schlüssel später erneut verwendet, erhält die neue Zeile eine neue UUID
und Generation. Primärschlüsseländerungen behandeln die alte Identität als
gelöscht und legen eine neue an. Es gibt bewusst keine automatische
Tombstone-Bereinigung: Gerätebestätigungen und Aufbewahrungsregeln gehören zu #93.

## Zustände und atomare Erfassung

`sync_settings.mode` unterscheidet:

| Zustand | Verhalten |
| --- | --- |
| `never_enabled` | Nur Identitäten, Revisionen und Tombstones; keine großen Outbox-Payloads |
| `enabled` | Jede lokale Fachdatenänderung wird zusätzlich journalisiert |
| `paused` | Journalisiert ebenfalls; Pausieren darf Offlineänderungen nicht verlieren |

Eine erstmalige Aktivierung über `set_mode` verlangt ausdrücklich
`initial_snapshot=True`. Zustand und vollständiger initialer Snapshot entstehen
unter derselben SQLite-Schreibtransaktion. Das ist eine interne primitive
Funktion; Accountzuordnung, Backup, bestätigter Erstlogin und UI folgen in #91.
Danach ist ein Rücksetzen auf `never_enabled` über diese API ausgeschlossen.

30 SQL-Trigger erfassen Insert, Update und Delete einschließlich direkter
SQL-Schreibzugriffe und Fremdschlüsselkaskaden. UUID-/Revisionsänderung und Outbox
stehen in derselben SQLite-Transaktion wie die Fachdaten. Rollback und
Prozessabsturz vor Commit hinterlassen keine teilweise veröffentlichte Operation.

`backend.database.get_connection` verwendet dafür `SyncConnection`. Die
Verbindung stellt Transaktionsgruppen und eine nur verbindungslokale
Remote-Echo-Sperre bereit. Explizites SQL-COMMIT/ROLLBACK, Connection-Kontext und
äußere SAVEPOINT-Grenzen werden berücksichtigt. `executescript` führt vollständige
SQL-Statements einzeln mit dessen üblicher Autocommit-Semantik aus; explizite
BEGIN/COMMIT-Blöcke bleiben Transaktionen. Historische Migrationen erhalten ihre
eigenen BEGIN/COMMIT-Grenzen; es gibt keine globale erzwungene BEGIN-Schicht.

**Schreibvertrag:** App-Schreibpfade müssen `get_connection` verwenden.
Externe `sqlite3.connect`-Writer ohne Sync-Funktionen scheitern geschlossen,
anstatt das Journal unbemerkt zu umgehen. Lesen, SQLite-Onlinebackup und
Restore benötigen keine solche Funktion. Aktuelle Testwriter verwenden gezielt
`SyncConnection`; synthetische historische Fixtures bleiben historische Schemas.

## Outbox und Payload

Jede Operation hat UUID, tatsächliche Transaktionsgruppe, Entitätstyp und -UUID,
`upsert`/`delete`, Basis-Serverversion, lokale Revision, Payloadschema 1 und
UTC-Zeit. Mehrere Änderungen derselben UUID in einer Transaktion werden auf
einen abschließenden Zeilenstand verdichtet. Das berücksichtigt verschachtelte
bestehende Trigger für Profilzuordnung und manuelle Trainingsänderungen.
Die abgeschlossene Operation bleibt über spätere Transaktionen hinweg erhalten.

Upsert-Payloads enthalten `row` mit explizitem SQLite-Typ je Feld sowie
`references` mit den beim Capture gültigen Ziel-UUIDs der Fremdschlüssel.
Lokale Zahlen allein würden bei späterer Wiederverwendung einer ID mehrdeutig;
historisch wartende Operationen behalten deshalb ihre damaligen UUID-Bezüge.
Ein BLOB wird als Typ `blob` mit Hexwert gespeichert; normale JSON-/Textwerte
bleiben davon unterscheidbar. Das erhält beispielsweise Logo-Bytes unverändert.
Delete hat keinen Zeilenpayload, aber die unverwechselbare Tombstone-UUID.

`acknowledge` quittiert wiederholbar dieselbe Operation mit derselben positiven
Serverversion. Widersprüchliche Bestätigungen werden abgelehnt. Die bekannte
Serverversion einer Entität steigt monoton. Wartende spätere Operationen werden
dabei **nicht** still umgeschrieben. Der Sender in #93 muss sie pro Entität
geordnet senden und nach bestätigten Vorgängeroperationen die Basisversion
fachlich prüfen/rebasieren. Die gespeicherte Basisversion ist die beim lokalen
Capture bekannte Version, keine Behauptung über den aktuellen Serverstand.

## Inbox und Grenzen

`receive` speichert eingehende Operationen nach Operation-ID und SHA-256 ihres
kanonischen Inhalts. Identische Wiederholung wird nicht erneut angewendet;
gleiche ID mit anderem Inhalt wird abgewiesen. Anwendung durch einen internen,
vertrauenswürdigen Integrationscallback und Inbox-Markierung bilden dieselbe
atomare Einheit. Fehler rollen auch die Fachdatenanwendung zurück. Während
dieses Callbacks entstehen keine Outbox-Echos; spätere lokale Änderungen werden
wieder normal erfasst. Ohne Callback bleibt die Operation dauerhaft `pending`.

Rechnungen und Rechnungspositionen werden vorerst immer `quarantined`; kein
Callback überschreibt sie. Vollständige Aggregat-/Snapshotvalidierung,
Accountprüfung, Konfliktentscheidung, Dateiübertragung, Gerätecursor und
Netzwerk-Retry sind ausdrücklich Aufgaben der Folge-Issues. Ein empfangenes
Envelope ist noch kein Beweis, dass dessen UUID oder Payload fachlich zum
lokalen Ziel passt; diese Prüfung ist Voraussetzung des späteren Mergehandlers.

## Sicherung, Wiederherstellung und Prüfung

Das bestehende vollständige ZIP-Backup enthält die gesamte SQLite-Datenbank
einschließlich UUIDs, Inbox, Outbox, Tombstones und Sync-Zustand sowie lokale
Dokumente. Der Schema-Validator prüft zusätzlich die vier Sync-Tabellen,
Pflichtspalten, gültigen Zustand, alle Erfassungstrigger und die vollständige
Zuordnung aktiver Identitäten. Wiederherstellung in ein neues Verzeichnis
bewahrt Journal und UUIDs; sie aktiviert keine Cloud und führt keinen Sync aus.
Eine spätere Restore-Strategie muss bestehende Cloudstände und Geräteidentität
bewusst behandeln (#91/#93/#94).

`tests/test_sync_journal.py` prüft unter anderem die unveränderte Migration
archivierter/finaler Daten, BLOB-Payloads, Aktivierung und Pausieren, reale
Transaktionsgrenzen, Rollback/Prozessabsturz vor und nach Commit, SQL/Kaskaden,
ID-Wiederverwendung mit historischen Referenzen, idempotente Inbox ohne Echo,
Rechnungsquarantäne, Bestätigungen sowie Backup/Restore. Alle Daten sind
synthetisch und liegen in temporären Testverzeichnissen.

Nachweis am 03.12.2026 unter Linux: 11 neue Journaltests bestanden;
gezielte bestehende Regression 333 bestanden / 5 übersprungen; abschließende
vollständige Python-Suite **561 bestanden / 42 übersprungen**. Die ausgelassenen
plattform- und umgebungsgebundenen Tests sind kein nativer Windows-Nachweis.
Die Ausführung verwendete getrennte `TTC_DATA_DIRECTORY`- und
`TTC_DOCUMENT_DIRECTORY`-Pfade unter `/tmp`. Direkte Testwriter wurden nur in
betroffenen aktuellen Testfunktionen angepasst; historische Fixture-Schemas
enthalten keine künstlich verbliebenen v16-Trigger. Der separate
`packaged_migration_check` prüft die neueste Migration einschließlich
abgebrochener Migration und unverändertem Bestands-PDF im Testinterpreter.
