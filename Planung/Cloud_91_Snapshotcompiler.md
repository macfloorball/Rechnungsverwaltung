# Lokaler Snapshotcompiler für #91

Stand: 11.12.2026. **Implementierte und lokal geprüfte Teil-Einheit in `backend/import_snapshot.py`, keine vollständige Erstloginabnahme.** Umfang: geschlossener, geprüfter Schema-16-Snapshot → BodySchema-1-Entity-Envelope-Dateien → vorhandener V1-Containerencoder. Keine Migration, Backuporchestrierung, vollständige Dateiinventur, Veröffentlichung oder UI.

## Eingabe und Quelle

Eingabe ist eine bereits vorbereitete private, eigenständige SQLite-Snapshotdatei mit Schema 16 und vorhandenen UUID-Sidecars. Der Compiler öffnet niemals automatisch die aktive Appdatenbank. Keine Initialisierung, Reparatur, UUID-Neuvergabe oder Änderung des Syncmodus. Fehlende Voraussetzungen führen zu einem ausdrücklichen Fehler.

WAL-, SHM- und Journaldateien sind mit dieser Eingabe nicht zulässig. Der Hash der Hauptdatei allein beschreibt bei vorhandenen Sidecars nicht zwingend den sichtbaren Datenbestand. Ein Livebestand muss **vorher**, außerhalb dieses Moduls, mittels SQLite-Onlinebackup einschließlich bestätigter WAL-Inhalte in eine neue eigenständige Kopie übernommen und geschlossen werden. Einfaches Dateikopieren einer Live-DB oder Ignorieren ihres WAL ist kein Ersatz. Ein älteres Backup muss außerhalb des Compilers einmalig migriert und als persistenter Retry-Snapshot aufbewahrt werden; frisches Restaging mit erneut vergebenen UUIDs wäre kein identischer Retry.

Vor und nach der Kompilierung Hash und Dateidentität der Snapshotquelle sowie Abwesenheit ihrer Sidecars prüfen. Den Pfad als lokale Vertrauensgrenze behandeln: Symlink-/Nichtdateiziele abweisen, Readonly-Verbindung auf dieselbe ausgewählte Quelle richten und Quellwechsel erkennen. Die Quelle bleibt unverändert. Eine private eingefrorene Kopie ist Voraussetzung; der Compiler behauptet keinen Schutz vor beliebiger Manipulation des gesamten Verzeichnisses durch einen privilegierten Prozess.

## Schnittstelle

```python
with compile_entity_snapshot(snapshot_db, entry_namespace=stable_uuid) as prepared:
    # prepared.store enthält ausschließlich neu erzeugte Envelope-Dateien.
    # prepared.entries() liefert wiederholbar entry_id, entry_type, name.
    with describe_container(prepared.store, prepared.entries()) as container:
        ...
```

Der Aufrufer liefert eine für denselben Importplan stabile UUID5-Namespace. Entry-IDs werden deterministisch aus dieser Namespace und der expliziten Sidecar-Entity-ID abgeleitet, etwa über einen fest versionierten Namen `entity-body-v1:<Entity-UUID>`. Sie sind keine Umdeutung lokaler Zahlen-IDs und nicht zufällig je Lauf neu. Eine Änderung der Namespace ist ein anderer Plan und darf nicht als identischer Retry behandelt werden.

Der vorbereitete Kontext stellt Entityzahl, Quellhash und die Entrybeschreibungen bereit. Kleine Descriptoren dürfen auf Disk gespult werden; keine Gesamtlisten aller Payloads oder Einträge im RAM. Outputdateien sind privat, neu angelegt und ausschließlich dem eigenen temporären Kontext zugeordnet. Ihre Lebensdauer muss mindestens die anschließende Containerbeschreibung und alle Paketiterationen umfassen. Crash-Recovery über Prozessneustarts benötigt später eine explizit persistierte Plan-/Journalablage; ein temporärer Contextmanager allein verspricht das nicht.

## Readonly-Prüfung und stabile Identitäten

Verbindung mit `mode=ro&immutable=1`, `PRAGMA query_only=ON` und stabiler Lesetransaktion verwenden. `immutable=1` gilt ausschließlich für die zuvor geprüfte eingefrorene Kopie ohne Sidecars; auf einer aktiven WAL-Datenbank würde es Inhalte ignorieren. `mode=ro` allein schließt mögliche WAL-/SHM-Zugriffe nicht aus. Den vorhandenen Prüfpfad `validate_database(..., current=True)` und `sync_journal.validate()` wiederverwenden, ohne darin eine Migration oder Reparatur aufzurufen. Fachzeilen und ihre UUID-Zuordnung stammen aus derselben eingefrorenen Quelle und derselben konsistenten Sicht.

Für alle Tabellen aus `sync_journal.ENTITY_KEYS` den tatsächlichen einfachen beziehungsweise zusammengesetzten lokalen Schlüssel über `_key()` ableiten. Genau eine lebende Sidecar-Zuordnung (`tombstone=0`) muss vorhanden sein; eine alte tombstonierte Generation mit wiederverwendetem lokalen Schlüssel darf nicht gewählt werden. Fehlende, mehrdeutige oder verwaiste aktive Identitäten abweisen.

Nur aktuelle lebende Fachzeilen kompilieren. Gelöschte Entitäten, Outbox-/Inboxaufträge und gerätespezifische Syncsteuerung sind keine aktuellen Entity-Bodyeinträge. Fachliche Tabellen wie `invoice_number_retired` gehören dagegen ausdrücklich zum Bestand. Die originale Sicherung kann die gesamte technische Historie behalten; dieser Compiler ist kein vollständiger App-Backup-Exporter.

## Envelope und Datenwerttreue

Bestehende `_payload()`-Logik erzeugt typisierte SQLite-Skalare, explizite BLOB-Hexwerte und UUID-Referenzen. Daraus ein Envelope mit exakt `bodySchema: 1`, `payloadSchema: 1`, expliziter `entityId`, passendem `entityType` und `payload` erstellen. Die festen Feld-/Versionverträge aus `Cloud_91_Fachpruefung.md` gelten weiter.

BLOBs müssen bytegleich rekonstruierbar bleiben. Historische Snapshottexte werden als Stringwerte exakt erhalten, nicht intern geparst und neu serialisiert. Unicode und Nullzeichen dürfen durch die äußere JSON-Kodierung escaped werden; nach deren Dekodierung muss der ursprüngliche String unverändert vorliegen. Keine automatische Unicode-Normalisierung, Nummernkorrektur, Profilumordnung oder Inhaltsreparatur.

Integer werden ohne Präzisionsverlust gelesen. Werte außerhalb der aktuellen JavaScript-Safe-Integer-Unterstützung ausdrücklich ablehnen; nicht runden oder still in Strings konvertieren. Nichtfinite numerische Werte ebenfalls abweisen. Diese technische Einschränkung ersetzt keinen zukünftigen erweiterten Integercodec.

## Speicher- und Diskgrenzen

Entity-Bodygrenze: 8 MiB entsprechend der vorhandenen serverseitigen Dekodiergrenze. Die erzeugte vollständige Envelope-Datei muss innerhalb dieser Grenze liegen; Überlauf bedeutet ausdrücklich technisch nicht unterstützt, niemals Trunkierung. Keine neue Gesamtquote für Account oder Import festlegen.

Auch die SQLite-Ausgabe muss **vor** `_payload()` beziehungsweise anderen potenziell großen Ausdrücken begrenzt werden: auf der eigenen Readonly-Verbindung `SQLITE_LIMIT_LENGTH` setzen, nicht erst nach dem Abrufen eines möglicherweise riesigen JSONwerts prüfen. Zusätzlich die endgültige Envelopegröße mit ihrer Metadatenhülle prüfen. Fehlende Unterstützung der benötigten SQLite-Limit-Schnittstelle im verwendeten Pythonruntime ausdrücklich melden; kein stiller unbegrenzter Fallback.

Das begrenzt große SQLite-Werte vor der Python-Dekodierung, ist aber keine vollständige RSS-Garantie für SQLite, JSONparser und Pythonobjekte. Höchstens einen begrenzten Fachdatensatz gleichzeitig materialisieren und dessen Body unmittelbar in eine neue private Datei schreiben. Der Gesamtbestand liegt auf Disk; Diskfehler dürfen nur den eigenen unbestätigten Output betreffen, niemals die Quelle oder einen älteren Plan. Der bestehende Containerencoder übernimmt anschließend begrenztes Hashen und wiederholbare 256-KiB-Paketisierung.

## Fünf prüfbare Fälle

1. Derselbe unveränderte Schema-16-Snapshot und dieselbe Namespace erzeugen in zwei Läufen identische Entry-IDs, exakt reproduzierbare Bodydateien, Quellhash und Container-Manifesthash.
2. Reale synthetische BLOBs, Unicode/Nullzeichen und historische Snapshotstrings bleiben nach äußerer Dekodierung exakt erhalten; Quellbytes, Dateidentität, Syncmodus, Outbox und Inbox bleiben unverändert.
3. Einfache und zusammengesetzte Schlüssel wählen ihre richtigen lebenden Sidecar-UUIDs. Wiederverwendeter lokaler Schlüssel mit alter Tombstonegeneration verwendet ausschließlich die aktuelle UUID; gleiche Zahlen in unterschiedlichen Tabellen sind zulässig.
4. Falsches Schema, Sidecars, fehlende/verwaiste UUIDs, zu große Bodies, unsichere Zahlen, Quellwechsel sowie Disk-/Iteratorfehler führen zu ausdrücklichem Fehler ohne Reparatur oder Teilerfolg. Keine Quelle wird umgeschrieben und kein fremder Output entfernt.
5. Kompilierter synthetischer SQLite-Bestand läuft über den echten lokalen Worker durch Container-, Entity-Payload- und Graphprüfung. Es entstehen keine veröffentlichten Entities/Syncgruppen; Dateirolleninventur, Dateipins, vollständige Restoreconstraints und UI sind dadurch nicht abgenommen.

Vor tatsächlicher Implementierung den aktuellen Graphcommit und dessen CI prüfen. Source-, unabhängige Test- und spätere Interoperabilitätsnachweise jeweils dem tatsächlich geprüften Stand zuordnen. Die offenen Logout-/RAM-Nutzerentscheidungen werden durch diesen Compiler nicht beantwortet.

## Tatsächliche Prüfung am 11.12.2026

Der vorausgehende Graphcommit `29de0ba` ist vollständig CI-grün. Der aktuelle
Compiler-/Encoderstand bestand 27 gezielte Python-Tests in 2,34 s, unabhängig
erneut in 2,39 s; der Source-Review meldete keine Blocker. Sourcehashes wurden
für diesen eingefrorenen Stand erfasst. Begonnene Entryiteratoren werden beim
Kontextende ausdrücklich geschlossen, damit keine Indexdateihandles bleiben.

Der erweiterte isolierte Worker-Smoke bestand in 17,642 s: synthetische Live-DB,
geschlossene SQLite-Onlinebackupkopie, produktiver Compiler und Encoder,
sechs wiederholbare Rohpakete, echte lokale Container-/Entity-/Graphprüfung
sowie Replay. Große BLOBs und historische Unicode-/Nullzeichenwerte wurden
verglichen; Quelle und Synczustand blieben unverändert. Normale Cloud-Entities
und Syncgruppen blieben leer, der Import aktiv. Dateisemantik und zusätzliche
Geschäftsconstraints wurden ausdrücklich nicht als geprüft ausgegeben.

Commit `2c228cd` ist vollständig CI-grün (Run 48857826032). Der Compilerkontext
selbst bleibt temporär; den dauerhaften Wiederaufnahmeplan ergänzt inzwischen
`backend/import_plan.py`, siehe `Cloud_91_Paketplan.md`.

Eine anschließende Präzisionshärtung liest numerische SQLite-Werte zusätzlich
über die native Schnittstelle statt allein über die JSON-Textdarstellung.
Dadurch bleiben REAL-Werte auch bei älterer SQLite-Formatierung bitgenau.
Die drei neuen Gegenproben simulieren ausdrücklich einen 15-stelligen
JSONrenderer und vergleichen `float.hex()`. Der bestehende Syncserializer
bleibt unverändert; der Compiler übernimmt weiterhin höchstens eine begrenzte
Zeile, ohne BLOBs doppelt zu lesen. Quelle zur Formatierungsgrenze:
[SQLite Floating Point Numbers](https://www.sqlite.org/floatingpoint.html).
