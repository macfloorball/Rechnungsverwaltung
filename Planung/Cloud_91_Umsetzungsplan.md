# Umsetzungsplan #91 – sicherer Erstlogin und getrennte Workspaces

Stand: 11.12.2026. Gesamtplan und Codeinventar für #91. Die erste Serverteil-Einheit
mit versteckter Importsitzung, Rohpaketen, Status und Abbruch ist in
`Cloud_91_Importvertrag.md` konkret beschrieben. **Keine vollständige
Erstlogin-/Workspace-Funktion und keine #91-Gesamtabnahme.**

Die V1-Containerintegritätsprüfung ist als nächste begrenzte Teil-Einheit in
`Cloud_91_Containervertrag.md` beschrieben. Sie verarbeitet und hasht rohe
Fragmente ohne Gesamtbuffer; fachliche Dekodierung und Veröffentlichung sind
dadurch weiterhin nicht umgesetzt.

Die anschließende begrenzte Entity-Payload-Prüfung ist in
`Cloud_91_Fachpruefung.md` beschrieben: explizite Entity-IDs und Schemas,
begrenztes Dekodieren sowie revisionsgebundene Prüfnachweise. Graphauflösung,
Dateisemantik und Veröffentlichung bleiben offen; #91 ist dadurch nicht fertig.

Die nächste begrenzte Graphprüfung ist in `Cloud_91_Graphpruefung.md`
festgelegt: lokale Primärschlüssel einschließlich zusammengesetzter Schlüssel,
UUID-/Fremdschlüsselzuordnung und Profilgrenzen. Zusätzliche Geschäftsconstraints,
Dateien und tatsächlicher Restore sind damit noch nicht abgenommen.

`backend/import_snapshot.py` erzeugt inzwischen aus einer ausdrücklich
ausgewählten, geschlossenen Schema-16-Sicherung reproduzierbare Entity-Bodies.
Der vorhandene Containerencoder wird wiederverwendet; Details und tatsächliche
Prüfungen stehen in `Cloud_91_Snapshotcompiler.md`. `backend/import_plan.py`
ergänzt inzwischen einen lokalen dauerhaften Entity-Paketplan mit Neustart-
und Korruptionsprüfung; Vertrag in `Cloud_91_Paketplan.md`. Vertrauenswürdige
Account-/Importzuordnung und vollständige Datei-/Backup-/Workspacekoordination
bleiben offen.

`backend/import_assets.py` erfasst nun aus demselben eingefrorenen Datenstand
die fünf Dateirollen in einem temporären Diskindex mit validierten privaten
Kopien und ausdrücklichen Befunden. Vertrag und Prüfungen:
`Cloud_91_Dateiinventur.md`. Der erweiterte lokale Worker-Smoke prüft alle fünf
Rollen als private ungebundene Staginguploads; das ist keine produktive
Uploadkoordination oder Gesamtfreigabe.

[#92](https://github.com/macfloorball/Rechnungsverwaltung/issues/92) wurde nach verifiziertem Merge `8d05a21` geschlossen. Der neue aktive Teilbranch heißt `91-sub-issue-erstlogin-lokale-daten-uebernehmen-oder-leer-starten`. Die Arbeiten folgen dem [Issue #91](https://github.com/macfloorball/Rechnungsverwaltung/issues/91): ausdrückliche Entscheidung über lokale Daten, vollständige Sicherung, idempotenter Import und accountgetrennte lokale Verzeichnisse. Anbieterwahl und echter Cloudbetrieb bleiben zurückgestellt; keine Ressourcen anlegen.

## OFFEN: zwei Nutzerentscheidungen

1. **Logout-Verhalten – OFFEN, bisher keine Antwort:** Nach Abmeldung im bisherigen Accountbestand offline weiterarbeiten oder in einen getrennten unzugeordneten Workspace wechseln? Lokale Daten in beiden Fällen erhalten; kein automatischer Upload zu einem anderen Account.
2. **Fehlender sicherer OS-Store – OFFEN, bisher keine Antwort:** Eine ausdrücklich flüchtige Anmeldung ausschließlich im RAM erlauben oder Cloud-Anmeldung vollständig sperren? Es gibt keine Freigabe zur Speicherung ungeschützter Cookies/Tokens.

Diese Entscheidungen vor Umsetzung der davon abhängigen Logout-/Fallbackpfade konkret beim Nutzer klären. Keine der Varianten als Default vorwegnehmen. Unabhängige Manifest-, Backup-, Serverimport- und Workspace-Grundlagen können geplant und nach Freigabe umgesetzt werden.

## Tatsächlicher Ausgangspunkt

| Bereich | Aktuelle Dateien und Verträge | Konsequenz für #91 |
| --- | --- | --- |
| Backendpfade | `backend/paths.py`: `TTC_DATA_DIRECTORY` absolut, darunter `ttc.db`; `TTC_DOCUMENT_DIRECTORY` als optionaler absoluter Override, sonst `<data>/documents`; direkte Web-Altpfade `data/ttc.db` und `rechnungen/` | Bestehende Daten unverändert als unzugeordneten Bestand registrieren. Vererbten Dokumenten-Override nicht versehentlich für alle Accountworkspaces verwenden. |
| Desktopstart | `electron/main.cjs` erzeugt konstante `backendOptions` mit Datenpfad aus Umgebung oder `app.getPath('userData')`; Update-Neustart schließt dieselben Optionen ein | Dynamischen, kontrollierten Getter für aktive Workspaceoptionen benötigen. |
| Backendbesitz | `electron/backend.cjs` startet/stoppt eigenen Prozess und hält seinen Launch-Kontext fest; Update-/Shutdownabläufe bestehen bereits | Workspacewechsel muss Shutdown, Update, Sicherung und laufende Requests koordinieren; keinen fremden Entwicklungsserver beenden. |
| IPC/Renderer | `electron/ipc.cjs`, `preload.cjs`: begrenzte Methoden mit Sender-/Originprüfung; derzeit kein Cloud-/Workspacemanagement | Neue enge Methoden, keine frei wählbaren URLs, Pfade oder Account-IDs im Renderer. |
| Sichere Zugangsdaten | `electron/update_credentials.cjs` verwendet `safeStorage`, geschützte Verzeichnisse und unter Linux sichere Backends | Muster für eigene Cloud-Sessionablage nutzen; Updatezugang und Cloud-Session getrennt halten. Noch kein Cloud-Sessionstore vorhanden. |
| Exportziele/Caches | `electron/export_folders.cjs`: globale Datei `invoice-export-folders.json`, Schlüssel nur lokale Profil-ID. `frontend/js/profiles.js`, `profile-archive.js`, `navigation.js`, `calendar.js` verwenden gemeinsame Browserstorage-Schlüssel | Gleiche Profil-IDs verschiedener Accounts dürfen keine Ziele, Archiv-Ausblendungen oder Entwürfe teilen. Workspace-Namespace oder getrennte Rendererpartition ausdrücklich einführen. |
| Sicherung | `backend/backup_service.py`, `backup_restore.py`: SQLite-Onlinebackup, DB/Dokumente, Größen-/SHA-Manifest, geprüfte Wiederherstellung in neues Ziel | Für Import verwenden, Quellen niemals überschreiben. Desktopsecrets und Exportziel-Datei sind nicht automatisch Teil des fachlichen ZIPs. |
| Dateiübertragung | `backend/cloud_file_transport.py`: `FileMetadata`, `LocalSource`, `describe_source()`, injizierter HTTP-Port, stabile File-/Operation-/Upload-IDs; `file_transfer.receive_file()` für No-clobber-Cache | Diese geprüften Dienste wiederverwenden; Auth und Account-/Workspaceauswahl kommen von außen. Cache ist noch keine Rechnungsreferenz. |
| Server/Auth | `cloud/prototype`: begrenzte Better-Auth-Routen, accountgebundene Sync- und Datei-API; `GET /api/v1/me` liefert Subject/Account-ID | Verbindlichen Initialisierungs-/Importstatus und Importmanifest-Vertrag ergänzen. Ein vorhandener Auth-Account bedeutet noch keinen fertig übernommenen Fachbestand. |

## 1. Import- und Accountinitialisierungsvertrag festlegen

Persistente Zustände `uninitialisiert → importierend → bereit` und serverseitige Import-ID mit Manifesthash definieren. Ein Account darf nicht durch zwei Geräte konkurrierend mit unterschiedlichen Daten initialisiert werden. Der Server leitet Account/Subject aus der validierten Session ab; lokale Workspacebindungen enthalten zusätzlich einen vertrauenswürdig konfigurierten Anbieter-Identifier. Clientdaten sind kein Eigentumsnachweis.

Ein leerer Start muss eine ausdrückliche Accountinitialisierung sein, nicht ein fehlgeschlagener oder übersprungener Import. Bei einem bereits initialisierten Account lädt ein weiteres Gerät ausschließlich dessen Bestand in einen neuen passenden Workspace; vorhandene fremde oder unzugeordnete Daten bleiben lokal und werden nicht automatisch hochgeladen. Ein unbekannter Erstlogin-/Accountzustand kann offline nicht als serverseitig abgeschlossen behauptet werden.

**Bestehende technische Grenze:** Die normale Sync-API akzeptiert maximal **100 Operationen und 256 KiB pro Gruppe** (`cloud/prototype/src/domain/protocol.js`). Große Logos/Snapshots und ein vollständiger initialer Bestand passen nicht pauschal in eine solche Gruppe. Keine Limits still erhöhen und keinen riesigen #88-Outbox-Snapshot direkt senden.

Für #91 einen eigenen begrenzten Importvertrag vorsehen: unveränderliches Manifest, idempotente nummerierte Pakete, unabhängiger Datei-Upload über #92, Fortsetzungsstatus und endgültiger Abschluss. Serverseitige Stagingdaten dürfen nicht als teilweise fertiger Fachbestand anderer Geräte sichtbar werden. Atomare Freigabe über ein ausdrücklich entworfenes Import-/Dataset-Aktivierungskonzept; die Wahl zwischen getrenntem Importstaging und internem Datasetzeiger vor Sourceänderungen anhand der tatsächlichen Repositorygrenzen entscheiden und dokumentieren. Eine Serie normaler Sync-Commits allein liefert diese Gesamteigenschaft nicht.

## 2. Lokales Manifest, Bestand und Backup

Neue Pythonmodule für Inventar/Importjournal vorsehen. Nur gezielt ausgewählte lokale Daten lesen; Entwicklung ausschließlich mit temporären synthetischen Beständen. Das Manifest enthält Profil-/Rechnungs-/Dateizahlen und Bytes, lokale/globale Identitäten, Nummernkreise, Positionen, unveränderte Snapshottexte und Einstellungen sowie alle fünf #92-Dateirollen.

Logos als BLOBs und PNG-Unterschriften aus Base64-Snapshotdaten abbilden. Geometrie, Namen und übrige Snapshotdaten dabei unverändert erhalten. Historische PDFs/Logos/Signaturen sind unabhängig von heutigen Profilwerten. Legacy-Logo-Pfade außerhalb der normalen Ablage gesondert inventarisieren; ein DB-Pfadfeld allein beweist keine vollständig gesicherte externe Datei.

Vor Übernahme vollständiges Backup erstellen und tatsächlich über Manifest/Prüfsummen/DB-Integrität prüfen. `create_backup()` erzeugt ein ZIP mit Datenbank und Dokumenten; Grenzen: 8 GiB und 100.000 Einträge. `stage_backup()` validiert und migriert ausschließlich eine entbehrliche Kopie. Bestehende Originale und Archiv bleiben unverändert. Eine DB-Migration kann Dateibytes verändern; dann Fachwerte, UUIDs, Nummern, JSON-Snapshottexte und BLOBs vergleichen statt eine unveränderte binäre SQLite-Datei zu versprechen.

Die Import-ID bindet Quelle/Snapshot, Account/Anbieter, Zielworkspace und Manifesthash. Ein Retry verwendet denselben eingefrorenen Snapshot und dieselben File-/Operation-/Upload-IDs. Zwischenzeitliche Änderungen des Livebestands sind ausdrücklich zu erkennen; nicht stillschweigend mit einem alten Manifest übertragen oder verwerfen. Sichere Schreibsperre beziehungsweise erneute ausdrückliche Snapshotentscheidung vor dem Umschalten entwerfen.

## 3. Lokaler Workspace-Lifecycle

Main verwaltet eine atomar gespeicherte Registry mit zufälliger lokaler Workspace-ID und serverbestätigter Account-/Anbieterbindung. Vorschlag: `<App-Datenroot>/workspaces/<lokale-ID>/ttc.db` und `documents/`; bestehende Rootdaten bleiben zunächst ihr eigener unzugeordneter Workspace. Keine E-Mail oder unvalidierte Serverkennung als Verzeichnispfad benutzen.

Importiert wird zuerst in ein neues Stagingziel. Dateien über #92 prüfen, Fachbestand konsistent erstellen, Mengen/Hashes gegen Manifest vergleichen und erst anschließend die Registry auf das fertige Ziel umschalten. UUID-Cachedateien dürfen nicht einfach als bestehende Rechnungs-PDF-Referenzen eingetragen werden: `backend/invoice_documents.py` kontrolliert fachliche Dateinamen und Revisionen. Dafür eine ausdrückliche sichere Übernahme-/Mappingfunktion entwickeln und testen.

Backendwechsel serialisieren: neue Schreibaktionen sperren, ungespeicherte Formulare behandeln, laufende Sicherungen/Updates berücksichtigen, eigenen Backendprozess sauber stoppen und neues Backend mit frischen unveränderlichen Optionen starten. Healthcheck muss die erwartete Workspace-Identität bestätigen. Erst danach Registry/UI freigeben. Bei Fehler altes Backend/aktive Registry wiederherstellen. Der Update-Neustart verwendet stets dieselben aktuellen Workspaceoptionen.

Exportziele und Browser-/Formularzustände je Workspace trennen. Fenster/Handler kontrolliert neu binden oder neu erzeugen; keine alten Downloadlistener mit fremdem Zielordner weiterverwenden. Sicherheitsgrenzen des vorhandenen pfadbasierten DocumentStore und OS-Dateirechte nicht durch unbelegte stärkere Garantien ersetzen.

## 4. Auth und tatsächliche UI-Anbindung

Eigene Main-Sessionverwaltung und einen authentifizierten HTTP-Port für die #92-Dienste implementieren. Nur den fest konfigurierten vertrauenswürdigen Origin ansprechen, Redirect-/Proxy-/Credentialweiterleitung verhindern und Timeouts begrenzen. Renderer erhält keine Sessioncookies; IPC liefert nur begrenzte Ergebnisse/Status. Persistenz/Fallback und Logout hängen von den oben **offenen** Nutzerantworten ab.

Zur vollständigen #91-Abnahme gehört ein tatsächlicher Desktop-Erstloginpfad: Accountanmeldung, aktueller Workspace, nicht überspringbare Entscheidung „vorhandene Daten übernehmen“/„leer starten“, Umfangsvorschau, Fortschritt, Fehler und idempotente Wiederaufnahme. Abbrechen führt sicher zum bisherigen lokalen Bestand und bestätigt keinen abgeschlossenen Cloudimport. Ein lediglich aufrufbarer Testhelper ersetzt diesen Produktpfad nicht.

## 5. Recovery und Abnahme

- Zwei synthetische Accounts: identische lokale numerische Profil-IDs, getrennte Dateien/Exportziele/Caches; manipulierte Account-/Workspace-/Import-IDs abweisen.
- Beide Optionen: Übernahme erhält Nummern, Profile, Positionen, Snapshots, Einstellungen und Dateihashes; Leerstart lässt den Altbestand unverändert und gesichert.
- Bereits initialisierter Account auf zweitem Gerät: richtiger Download, kein automatisches Hochladen des dortigen Altbestands.
- Abbruch vor/nach Backup, zwischen Paketen/Dateien, vor/nach Serverabschluss und vor/nach lokaler Registryumschaltung; keine Duplikate oder Teilfreigabe. Gleiche Import-ID mit verändertem Manifest/Account abweisen.
- Gleichzeitiger Erstimport zweier Geräte sowie langsamer/fehlgeschlagener Transport und Quoten-/Größenfehler; Quellen bleiben erhalten. Bestehende Grenzen nicht durch stille Datenverkürzung umgehen.
- Originale nach gescheitertem Import bytegleich; verifizierte Dateiveröffentlichung ohne DB-Bindung nach Crash erkennen, sicher fortsetzen und keine fremden Dateien pauschal löschen.
- Backend-Neustart, misslungener Workspacewechsel, Update-Neustart, laufende Sicherung und ungespeicherte Entwürfe; Dateihandles/Prozesse sauber beenden und bisherigen Arbeitsstand erhalten.
- Tatsächlicher lokaler Desktop-/Worker-Ende-zu-Ende-Erstlogin, unabhängiges Review und CI auf dem letzten Sourcecommit. Kein Produktivdeployment oder echte Nutzerdaten für Testzwecke.

## Dateizuständigkeiten und Reihenfolge

1. Planungsagent klärt offene Nutzerentscheidungen und den verbleibenden Serverimportvertrag. Die erste Sitzungs-/Paket-/Abbrucheinheit ist separat beschrieben; fachliche Veröffentlichung und Baseline sind damit noch nicht implementiert.
2. Serverentwickler besitzt neue Importdomain/Adapter/Migration und passende echte lokale Worker-Tests unter `cloud/prototype`. Vorherige Datei-/Generationsschutzregeln bleiben verbindlich.
3. Unabhängiger lokaler Entwickler kann neue Python-Inventar-/Manifest-/Journalmodule und synthetische Tests erstellen. Änderungen bestehender Backup-/Pfadmodule nur nach expliziter Abstimmung, keine parallelen Mutationen derselben Dateien.
4. Main-/IPC-/UI-Integration erst auf stabilen Verträgen; `electron/main.cjs`, Backend-Lifecycle, IPC/Preload und globale Browser-/Exportzielzustände klar zuordnen. Gemeinsame Änderungen sequenziell integrieren.
5. Prüfagent kontrolliert jede Einheit und anschließend den vollständigen Erstlogin; Root serialisiert Conventional Commits, PR, CI und Merge. Während CI unabhängige autorisierte Arbeit fortsetzen, ohne alte grüne Läufe neuen Änderungen zuzuschreiben.

Automatischer laufender Sync, Backoff, Trigger und Fachkonflikte bleiben #93. Vollständige Accountlöschung/Cloudbackups/Kosten-/Datenschutzprüfung bleiben #94; paketierte Gesamtfreigabe bleibt #95. Die notwendige initiale Daten-/Dateiübernahme selbst gehört vollständig zu #91 und darf nicht als bereits erledigt auf #93 verschoben werden.
