# Cloud-Arbeitsstand und Fortsetzung

Stand: 11.12.2026. Vor jeder Fortsetzung zuerst `git status`, aktuellen Branch
und letzte Commits prüfen; dieses Protokoll kann vor einem harten Abbruch
geschrieben worden sein.

## Verbindliche Entscheidungen

- Integrationsbranch `cloud-entwicklung`; Teilbranches mit Issue-Nummer und
  Titel ohne `codex/`-Präfix. Conventional Commits nach abgeschlossenen Schritten.
- Planungs-, Implementierungs- und unabhängiger Prüfagent je Schritt.
- Nach bestandenen Tests, Review und verifiziertem Zwischenmerge Sub-Issue
  über die GitHub-API schließen; Default-Branch bleibt `Entwicklung-App`.
- Zunächst alles lokal implementieren. Produktiven Anbieter später gemeinsam
  auswählen; Cloudflare ist bislang nur eine lokal getestete Referenz.
- Kostenfreiheit hat höchste Priorität. Noch kein Cloud-Account und keine
  Ressourcen vorhanden. Der Nutzer legt benötigte Ressourcen später mit
  Anleitung selbst an. Keine kostenpflichtigen Ressourcen aktivieren.
- Auf Nutzerentscheidung folgt nach #90 zuerst #92 (Dateitransfer), danach
  #91 (vollständiger Erstlogin mit Dateien). Cloud-PDFs dürfen höchstens
  10.000.000 Bytes groß sein; bestehende Logo-/Signaturlimits von
  2.000.000 Bytes bleiben berücksichtigt. Normale Dateilöschungen bleiben
  sieben Tage wiederherstellbar; endgültige Accountlöschung separat behandeln.
  Seit 06.12.2026 ebenfalls bestätigt: liegengebliebene, noch nicht gebundene
  Importdateien sieben Tage seit letzter Aktivität aufbewahren. Diese
  Staging-Frist ist von normaler Dateilöschung und kurzlebigem Temp-Cleanup
  getrennt zu implementieren.
- Bei fehlenden Informationen oder Unklarheiten nachfragen; unabhängige Arbeit
  fortsetzen. Details in `AGENTS.md` und [Arbeitsablauf](Cloud_Entwicklungsablauf.md).
- Nach Kontingentabbruch auf erneuten Start des Nutzers warten. Das verbleibende
  persönliche Kontingent kann hier nicht verlässlich abgefragt werden.

## Erledigt

[#87](https://github.com/macfloorball/Rechnungsverwaltung/issues/87) ist geschlossen.
[PR #101](https://github.com/macfloorball/Rechnungsverwaltung/pull/101) wurde nach
unabhängigem Review und erfolgreicher Cloud-CI in `cloud-entwicklung` gemergt.
Integrationscommit: `c5b4a7a5135e7dc8ccd519488d5e5010cb56f71e`.

Nachweise: Schema 15 reproduziert; zwei echte lokale Worker-/D1-/Better-Auth-/R2-
Integrationstests bestanden; Wrangler-Bundle mit `--dry-run` erfolgreich.
Keine bestehenden Produktfunktionen oder Migrationen wurden in #87 verändert.
Die [ADR](Cloud_Architekturentscheidung.md) dokumentiert offene Kosten-, CPU-,
EU- und Betriebspunkte; dies ist keine Freigabe zur produktiven Cloud-Nutzung.

## Erledigt: lokale Sync-Grundlage

[#88](https://github.com/macfloorball/Rechnungsverwaltung/issues/88), Branch
`88-sub-issue-lokales-sync-datenmodell-stabile-ids-und-outboxinbox`.

Schema 16 mit providerneutralen UUID-Sidecars, atomarem Journal, Tombstones,
Inbox und Transaktionsgruppen ist integriert. Die ersten elf gezielten
Tests sind durch Implementierungs- und Prüfagent bestanden. Frühe Befunde zu
SAVEPOINT-Gruppen und historischen Fremdschlüssel-UUIDs sind korrigiert.
Der getestete erste Implementierungsschritt ist als `160c81e` gesichert.
Ein zusätzliches Schema-Inventar 16 wurde aus einer frischen temporären
Datenbank erzeugt und bytegleich reproduziert; Schema 15 bleibt historisch.

Implementierung und gezielte Testanpassungen sind als `160c81e` und `b06b87c`
gesichert. Der abschließende Gesamtregressionslauf besteht mit **561 bestandenen
und 42 übersprungenen Tests**, ohne Fehler. Die 17 Fehler des ersten Laufs sind
behoben. Das unabhängige Review hat keine offenen Blocker; nach der letzten
Verbindungsänderung wurde der betroffene Transaktionstest erneut unabhängig
ausgeführt. Dokumentation und Paketmigrationstest sind geprüft.

[PR #102](https://github.com/macfloorball/Rechnungsverwaltung/pull/102) ist nach
erfolgreicher Windows-/Linux-Regressions-CI und lokaler Worker-CI gemergt.
Integrationscommit: `7726c07b3f6763e302cebe84c91ee3e7f13d955f`.
#88 ist nach verifiziertem Merge geschlossen. Keine Cloud-Aktivierung erfolgt.

## Erledigt: Account-isolierte API

[#89](https://github.com/macfloorball/Rechnungsverwaltung/issues/89), Branch
`89-sub-issue-cloud-api-d1-schema-und-sichere-account-isolation`.

Implementiert: versionierte Sync-API mit Session-basiertem Account, atomaren
Operationsgruppen, Versionsprüfung, Idempotenz und Cursor. Fachhandler, Auth,
SQL und Dateispeicher bleiben über Backend-Grenzen getrennt. Das bestehende
Paket unter `cloud/prototype` wird als lokale Referenz weiterentwickelt;
der Hostguard und die lokalen Bindings bleiben aktiv. Keine Ressourcen anlegen.

[PR #103](https://github.com/macfloorball/Rechnungsverwaltung/pull/103) wurde nach
zehn unabhängig bestandenen lokalen Integrationstests, erfolgreichem Dry-run,
Review und grüner Windows-/Linux-/Worker-CI integriert. Merge:
`8f5de0947cb6f8cc3748fa4b15346b68018e6fd9`. #89 ist geschlossen.
Die Teilbranches #87, #88 und #89 sind nach Prüfung der vollständigen Merges
und Worktree-Nutzung lokal und remote gelöscht. Integrationsbranches und der
aktive fremde Worktree bleiben erhalten.

## Erledigt: Einladungsgeschützte Accounts

[#90](https://github.com/macfloorball/Rechnungsverwaltung/issues/90), Branch
`90-sub-issue-authentifizierung-und-einladungssystem`.

Ziel: Standardregistrierung sperren, atomare Einladungseinlösung und
Accountanlage, geschützte Adminfunktionen, Passwort-/Sessionabläufe und
sicherer Einmalreset ohne kostenpflichtigen Maildienst. Registrierung benötigt
einen gehashten Einmalcode; idempotente Requests verwenden einen separaten
HMAC-Fingerprint, keinen schnellen ungeschützten Passwort-Hash.

Gesicherter Teilstand: `cba8cef` implementiert atomare Einladungsregistrierung,
Adminrollen, Session-/Passwortabläufe und lokale Operator-Resets;
`1d9b3f0` dokumentiert den erfolgreichen Dry-run. 19 Integrationstests
bestanden (15,92 Sekunden); zwei kritische Parallel-/Rollbacktests zusätzlich
unabhängig bestanden. Review ohne offene Codeblocker. Der CLI-Reset-Befund
(alte offene Codes blieben gültig) ist durch eine gemeinsame SQL-Invariante
behoben und getestet. Frühere Teststarts hingen ungeklärt; der abschließende
begrenzte Gesamtlauf war erfolgreich. Keine Cloud-Ressourcen angelegt.

Der vollständige Operatorpfad Einladung → Registrierung → Adminrolle vergeben
→ echte Adminsession ist jetzt praktisch mit separatem temporären Projekt,
Secrets und lokaler D1 belegt (11,115 Sekunden). Commit `998c8db` enthält den
reproduzierbaren Smoke samt Nachweis. Das Standardschema/Vitest-Kommando wurde
zusätzlich unabhängig mit 19 bestandenen Tests geprüft (15,94 Sekunden).

Testläufe liefen lokal und in CI fest; auch `maxWorkers: 1` allein beseitigte
den CI-Fehler nicht. Ein kalter A/B-Test reproduzierte anschließend den
Lifecyclefehler: BetterAuth startete auf öffentlichen Routen eine asynchrone
Initialisierung, die dort niemand abwartete. Die requestlokale Lazy-Factory
initialisiert erst in tatsächlich abgewarteten Auth-Aufrufen. Dieselbe kalte
Health-/Registrierungs-/Loginprobe scheiterte vorher mit Timeout und bestand
nachher in 340 ms. Der Fix und ein echter Coldregressionstest sind jetzt
als `93391a7` gesichert. Zwei vollständig frische Cache-/Projektkopien
bestanden jeweils alle 20 Tests: normal 14,23 Sekunden, mit drei parallelen
Testworkern 7,35 Sekunden. Keine Warmups, Mocks oder Test-Skips. Unabhängig
bestand anschließend nur die isolierte Coldprobe in einem neuen Projekt
(4,37 Sekunden) sowie der echte Operator-Smoke nach Fix (6,843 Sekunden).
Review ohne Blocker; die anschließende neue CI war vollständig erfolgreich.
Gleichzeitige fachliche CAS-Tests bleiben gleichzeitig; der Operator-Smoke
wird ebenfalls eigenständig in CI ausgeführt.

[PR #104](https://github.com/macfloorball/Rechnungsverwaltung/pull/104) ist nach
grüner Windows-/Linux-/Worker-CI integriert: Merge
`1adb7f4f7815fd7de97eb464abd355ed8cc9bc63`. #90 ist geschlossen und sein
vollständig gemergter, nicht mehr benötigter Teilbranch lokal und remote
gelöscht. Das ist keine Produktiv- oder Anbieterfreigabe.

## Historischer Implementierungsverlauf von #92

Die folgenden Teilstände und damaligen offenen Gates sind historisch. #92 wurde
am 07.12.2026 vollständig lokal abgenommen und integriert; der aktuelle Abschluss
steht am Ende dieses Verlaufs.

[#92](https://github.com/macfloorball/Rechnungsverwaltung/issues/92), Branch
`92-sub-issue-pdf-und-dateisynchronisierung-ueber-privaten-objektspeicher`.

Erste Einheit: additive Datei-/Blob-/Importstaging-Reservierungen mit
Accountbindung, stabilen IDs, Idempotenz und Statusinvarianten. Sie war zunächst
intern und inaktiv; die folgende Byte-Einheit aktiviert jetzt neue geprüfte
Reservierungs-/Upload-/Downloadrouten und ersetzt den ungebundenen Raw-Upload.
Das Issue bleibt bis zur vollständigen Recovery, Importbindung, siebentägigen
Löschung/Wiederherstellung und atomaren lokalen Downloads offen.

Diese erste Einheit ist als `dbce445` gesichert, die SQL-Härtung als
`705e25e`, der Nachweis als `21eb549`. Die vollständige lokale Cloud-Suite
bestand anschließend **28 Tests** (14,29 Sekunden). Acht echte D1-Tests
wurden unabhängig bestanden (3,61 Sekunden). Review ohne offene Blocker
für diese damalige inaktive Grundlage.
Details und fehlende Folgeeinheiten: [Dateitransfer](Cloud_Dateitransfer.md).
[PR-Entwurf #106](https://github.com/macfloorball/Rechnungsverwaltung/pull/106)
sichert die Grundlage; dessen letzte Metadaten-CI war vollständig grün.
#92 nicht schließen oder als vollständige Dateisynchronisierung darstellen.

Neue Byte-Einheit: `d484646` und `1bba6a5` sichern Uploadversuche mit Lease/CAS,
private Tempkeys, echte Größen-/Hash-/Formatprüfung und geschützte kanonische
Veröffentlichung. Verfügbare Downloads werden geprüft; Staging bleibt privat,
Raw-POST und alte Helfer sind entfernt. Unknown-Length-Overrun und Streamabbruch
räumen Reader/Tempzustand auf; Retry gelingt ohne Veränderung bestehender Blobs.
PNG wird begrenzt streamend geprüft, einschließlich großer 16-Bit-/Adam7-Bilder;
JPEG-Strukturprüfung ist ausdrücklich kein vollständiger Pixeldecoder.
Die Gesamtsuite besteht **38 Tests** (18,19 Sekunden); zwölf Byte-/Streaming-
Tests wurden unabhängig bestanden (6,43 Sekunden). Review ohne Sourceblocker.
Dokumentationsabschluss ist als `0df5f7c` gesichert und unabhängig geprüft;
der aktuelle PR-CI-Lauf wird vor der Übergabe geprüft. Alle lokalen
Testprozesse sind nach dem Handoff beendet.

Abschließende Absicherung `188f3b4`: Upload-ID zusätzlich im Adapter-CAS und
vor Replay explizit an Datei/Blob gebunden. Die vermutete Fehlzuordnung war
bereits durch den vorhandenen BEFORE-INSERT-SQL-Trigger verhindert; zwei
Gegenproben bestanden vor der Änderung. Danach bestanden alle zwölf gezielten
Byteflowtests (4,78 Sekunden), Source-Review ohne Befund. Keine bestätigte
Sicherheitslücke. Der letzte vollständige lokale Lauf hatte 38 Tests; die
aktuelle CI erwartet mit den beiden Regressionen insgesamt 40 Tests.
Der vorherige CI-Lauf auf `c3042a8` war vollständig grün. Auch der abschließende
Lauf auf `0e2422d` ist inzwischen vollständig erfolgreich (Worker sowie
Windows-/Linux-Regression); dieser Status wurde am 06.12.2026 geprüft.

Recovery-Audit für die nächste Einheit: Fehler beim Löschen eigener Tempkeys
wurden bisher unterdrückt; bei Retry konnte `begin()` einen älteren Tempkey
überschreiben. Deshalb dauerhafte Attempt-Historie/Cleanup-Aufträge ergänzen,
bevor verlässliche Orphan-Recovery behauptet wird. Die Frist für unvollständiges,
nie gebundenes Staging wurde inzwischen separat bestätigt: sieben Tage seit
letzter Aktivität. Sie nicht mit der normalen Lösch-/Restore-Zustandsmaschine
oder Upload-Lease-Frist vermischen.
Der aktuelle Bytepfad puffert höchstens die akzeptierten 10 MB (Bilder 2 MB)
zur Inhaltsprüfung; ausschließlich die PNG-Rasterprüfung erfolgt ohne großes
vollständiges Pixelraster. Keine durchgängig pufferfreie Übertragung behaupten.

Der geplante Neustart wurde am 12.12.2026 ausgelöst. Der Nutzer gab erneut
30 Minuten frei: 11:04:17 bis 11:34:17 UTC (12:04:17 bis 12:34:17 Berlin).
Das Fenster wurde überschritten; bei Feststellung um 12:53:49 UTC wurde die
weitere Entwicklung angehalten und alle Agents gestoppt. Der Zwischenstand
wurde lokal als `57c62b7` gesichert. Anschließend autorisierte der Nutzer
ausdrücklich die Fertigstellung dieser Einheit. Kein neues Zeitfenster und
keine Freigabe zur Vorwegnahme offener Produktentscheidungen.
Die einmalige Automation `cloud-entwicklung-fortsetzen` wurde nach zunächst
abgelehnter automatischer Freigabe mit ausdrücklicher Nutzerzustimmung gelöscht.
Unabhängige Einheiten werden auf Nutzerwunsch parallel
entwickelt; Root koordiniert Dateizuständigkeiten und alle Git-Mutationen.
Staging-Purge nur gemäß separat bestätigter Sieben-Tage-Frist implementieren.
Keine Cloud-Ressourcen anlegen.

Recovery-Einheit des vorherigen Fensters: Migration `0007_upload_attempt_history.sql`
und Änderungen an Transfer-Adapter, R2-Adapter, Domain und HTTP ergänzen
dauerhafte Temp-/Attempt-Historie, generationengebundenes Cleanup sowie
Canonical-Recovery ohne erneuten Clientupload. Commit `61877c4` sichert diese
Einheit. Vier native Tests bestanden gezielt (6,60 Sekunden) und unabhängig
(6,66 Sekunden). Geprüft sind Retry-Historie, verspätetes Schreiben nach
Cleanup, erneutes Auffinden ohne Writer-finally, stale CAS und Canonical-Recovery.
Der Ackverlust-Test betrifft eine verlorene DB-Cleanup-Quittierung;
Der separat injizierte echte R2-Delete-Ackverlust ist jetzt zusätzlich nativ
und unabhängig nachgewiesen (ein Test, 5,52 Sekunden); Commit `e4a9403`.
Die vorherige CI auf `f9cb17d` war vollständig grün. Neue Änderungen vor
Integration weiterhin ihrem eigenen CI-Commit zuordnen.

Parallele Einheiten dieses Fensters: `e6fce4f` ergänzt eine lokale Download-
Primitive mit UUID-Namen, Größen-/Hash-/Formatprüfung, SameFS-Staging, fsync
und atomarer No-Clobber-Publikation. 76 passende Python-Tests einschließlich
DocumentStore-Regressionsfällen wurden unabhängig bestanden. Kein HTTP-/
Account-/Datenbankanschluss dieser Primitive; keine Windows-ACL-Garantie.

`f1e8cf9` ergänzt logischen Papierkorb/Restore mit DB-Receipts, CAS und fester
Sieben-Tage-Frist. Wiederholungen verlängern die Frist nicht. Auf ausdrücklichen
Nutzerwunsch sind finale Cloud-Rechnungs-PDFs separat löschbar; Rechnungsdaten
und Bytes bleiben unverändert. Historische Bildrollen bleiben geschützt.
Vier native Lifecycle-Tests wurden unabhängig bestanden (7,05 Sekunden).
Keine physische Blob-Purge; vollständiger #92-Abschluss bleibt offen.

Nach diesen Änderungen bestand die vollständige native Cloud-Suite lokal
mit 49 Tests (30,03 Sekunden). CI auf `0554b99` prüft diesen kombinierten
Stand einschließlich lokaler Python-Primitive; Ergebnis beim Fortsetzen prüfen.

Nächste sichere Integration: UUID-Dateien aus `receive_file()` zunächst als
geprüften Cache behandeln. `invoice_documents.py` akzeptiert fachlich erzeugte
Rechnungsnamen; keine beliebige Cache-UUID als bestehende Rechnungsreferenz
übernehmen. Download → No-Clobber-Publikation → wiederanlaufbare DB-Bindung
separat testen, einschließlich Absturz zwischen Datei und Zuordnung.

`e9a56a8` ergänzt die atomare Staging-Bindung mit kanonischem Receipt/CAS-Vertrag
und tatsächlicher Canonicalprüfung vor Veröffentlichung. Acht native Tests
bestanden gezielt (8,39 Sekunden) und unabhängig (7,85 Sekunden): eigene lebende
Entität, Typ, historienfester Rollenslot, einmalige Bindung, Parallelität,
Tombstone, defekte Bytes und geänderte Retries. Die anschließende unabhängige
Vollregression auf dem gemeinsamen A/B-Stand bestand 57 native Tests in neun
Dateien (33,67 Sekunden).

Physische Blob-Purge benötigt vor ihrer Umsetzung eine sichere Objektgeneration:
Ein verspätetes R2-Delete darf niemals einen wiederverwendeten Canonical-Key
treffen. Historische Slots und Receipts bleiben erhalten. Sieben Tage
Staging-Ablauf sind von normalem Papierkorb und technischem Temp-Cleanup getrennt.

`152a338` ergänzt einen echten isolierten Worker-/D1-/R2-Download-Smoke bis zur
Python-Primitive. Der erste Lauf bestand in 11,286 Sekunden: HTTP-Registrierung,
eigene Entität, verifizierter Upload, Download, identischer No-Clobber-Retry,
beendeter Worker und neuer Offline-Pythonprozess mit unverändertem Hash und
Dateiidentität. Ein unabhängiger Lauf bestand in 11,672 Sekunden; Source-/CI-
Review ohne Blocker. Der Test ist in der Cloud-CI aufgenommen. Neue CI auf genau
diesem Commit prüfen; ein vorheriger Lauf auf `e9a56a8` wurde durch den Push
ersetzt und zählt nicht als abgeschlossene Regression.

Im zusätzlichen 15-Minuten-Fenster wurde die Staging-Ablaufmarkierung implementiert:
Migration 0010, serverseitige Aktivitätszeit, unveränderlicher Ablaufbeleg,
atomare SQL-Gates und accountgebundener Endpunkt für höchstens 50 Datei-IDs.
Sechs gezielte Tests bestanden abschließend (7,69 Sekunden) und unabhängig
(7,74 Sekunden). Die unabhängige Vollregression bestand 63 native Tests in zehn
Dateien (37,59 Sekunden); neue CI separat prüfen. Details stehen in
`Cloud_Dateibereinigung.md`. Keine physische Purge, kein Scheduler und keine
neuen Cloudressourcen aktiviert.

CI auf `41d461e` ist vollständig erfolgreich. `4bddcd6` ergänzt anschließend
gepinntes Generationenrouting mit Migration 0011: vorhandene Keys, Receipts und
Historien bleiben erhalten; neue physische Generationen besitzen eigene immutable
Keys und Verifikationszustände. Fünf native Generationstests bestanden gezielt
(7,33 Sekunden) und unabhängig (7,65 Sekunden), die unabhängige volle Cloudsuite
bestand 68 Tests in elf Dateien (40,01 Sekunden). Die vollständige CI auf
`4bddcd6` ist ebenfalls erfolgreich, einschließlich Linux und Windows.
Details und noch fehlende CAS-/Referenz-/Purge-Verträge stehen in
`Cloud_Objektgenerationen.md`.

Im Review wurde eine bestehende Restore-Lücke bestätigt: Restore prüfte bislang
nur den DB-Verifikationsstatus und konnte fehlende/defekte R2-Bytes logisch auf
available setzen. Neue Restore-Aufträge benötigen einen tatsächlichen Bytecheck
und danach denselben generationsgebundenen Metadaten-/Revisionsnachweis; dieser
separate Fix gehört nicht zum abgenommenen 68er-Generationsstand. Der Fix mit
Migration 0012 prüft nun tatsächliche gepinnte Bytes und SQL-CAS/Metadaten erneut.
Fünf Restoretests bestanden unabhängig (7,27 Sekunden), die anschließende
vollständige Cloudsuite bestand 74 Tests in zwölf Dateien (43,33 Sekunden).
Der Fix ist in `8d7b4fa` gesichert; dessen vollständige CI ist erfolgreich.

Migration 0013 ergänzt die atomare Rotationsvorbereitung: Nur explizit
abgelaufenes Staging oder nicht mehr wiederherstellbarer Papierkorb ohne
aktive Upload-Lease darf auf eine neue reservierte Generation wechseln.
Retirement, Head-CAS, persistierter alter Key und Receipt entstehen atomar;
historische Datei-/Uploadpins bleiben unverändert. NULL-Fristen blockieren den
Übergang. Acht Tests bestanden unabhängig (8,37 Sekunden); die vollständige
Cloudsuite bestand 82 Tests in 13 Dateien (46,69 Sekunden). Neue CI separat
prüfen. Kein physischer Purge-Executor und kein Scheduler sind aktiviert.

Die Abgrenzung des verbleibenden #92-Umfangs zu #91/#93/#94 steht in
`Cloud_92_Abnahme.md`. Der schmale positive Profilunterschrift-Serverfall wurde
ergänzt: echtes PNG reservieren, authentifiziert hochladen und bytegleich laden.
Gezielt und unabhängig grün, anschließend volle 83 Tests in 13 Dateien in
49,06 Sekunden unabhängig bestanden. Dieser letzte Schritt ändert nur Test und
Abnahmedokumentation; aktuelle CI auf dem tatsächlichen Head prüfen.

Im 30-Minuten-Fenster ab 15:40 UTC ergänzte `e205a13` den generationengebundenen
Purge-Executor mit separatem Claim/CAS-Zustand, retained Jobs und Delete/HEAD/
Quittierung. Acht native Fehler-/Racetests und volle 91 Cloudtests wurden
unabhängig bestanden (44,17 Sekunden). Parallel entstand die wiederverwendbare
lokale Upload-/Downloadgrundlage mit stabilem ID-Vertrag und Originalschutz.
100 passende Python-Tests bestanden unabhängig (0,23 Sekunden); der echte
Pythonquelle→Worker/R2→zweiter Cache→Offline-Smoke bestand zweimal (8,519 und
8,065 Sekunden), einschließlich echter HTTP-415-Ablehnung ohne Quellenänderung.
Nach unabhängigem Review bestehen keine offenen Implementierungsblocker für
#92; finale commitgenaue CI, Mergeverifikation und Branchbereinigung bleiben
vor dem Issueabschluss erforderlich. Keine realen Cloudressourcen aktiviert.

Anbieterprüfung als spätere Entscheidungsgrundlage: Supabase Free ist ein
Kandidat mit Auth/DB/Dateispeicher, aber Inaktivitätspause und eingeschränktem
Standard-Mailversand. Cloudflare ohne R2 ist speicher- und CPU-begrenzt;
R2 bleibt ohne belegte harte Null-Euro-Grenze gesperrt. Keine Anbieterwahl
oder dauerhafte Kostenfreiheit zugesagt.

## Abschluss #92 und neuer Schritt #91

PR #106 ist nach vollständiger grüner CI auf `6c6e776` nach `cloud-entwicklung`
gemergt. Mergecommit: `8d05a2103ca8bd5545eff3918f46dae2d3027b11`.
Beide Eltern, enthaltene Commits und exakt identischer Dateibaum zum geprüften
Head wurden lokal verifiziert. #92 ist über die Issue-API als erledigt geschlossen;
der Parent #86 ist aktualisiert und der nicht mehr benötigte Teilbranch lokal
und remote gelöscht. Auch die zusätzliche Push-CI auf exakt diesem Mergecommit
ist vollständig grün (Run 47859979978). Keine Cloudressourcen oder Produktivfreigabe.

Aktueller Teilbranch für #91:
`91-sub-issue-erstlogin-lokale-daten-uebernehmen-oder-leer-starten`.
Die erste Serverteil-Einheit ergänzt dort versteckte Importsitzungen und
begrenzte Rohpakete mit Replay-/Abbruchvertrag. Fachliche Veröffentlichung,
Sync-Baseline, Dateipins und Erstlogin-/Workspace-UI bleiben offen; eine
vollständige Erstloginfunktion ist dadurch noch nicht verfügbar.
Offene Nutzerentscheidungen: Verhalten nach bewusstem Logout und flüchtige
RAM-Anmeldung versus Sperre ohne sicheren OS-Schlüsselspeicher. Nicht annehmen.

Am 08.12.2026 ergänzt Migration 0015 die erste aufrufbare Serverimport-Einheit:
Start nur bei leerem Fachbestand, genau eine aktive Sitzung, begrenzte rohe
Pakete mit tatsächlicher Hashprüfung, aggregierter Status und idempotenter
Abbruch per Revision. SQL schützt Start gegen normale Sync-Schreibvorgänge.
Ungebundene #92-Dateien überstehen Abort und blockieren keinen neuen Versuch.
Neun gezielte Tests bestanden unabhängig (9,09 Sekunden), anschließend volle
100 native Cloudtests in 15 Dateien (57,90 Sekunden). Neuer Commit/CI ist
gesondert zu prüfen; Details in `Cloud_91_Importvertrag.md`. Kein Publish/Ready,
keine Dateipins, Baseline, Workspaces oder UI dadurch bereits verfügbar.

Am 10.12.2026 ergänzt Migration 0016 die explizite V1-Containerintegritätsprüfung.
Sie liest jeweils ein begrenztes Paket, prüft kanonische kleine Metadaten und
hasht unveränderte Body-/Manifestbytes inkrementell. UUID-Eindeutigkeit verwendet
isolierten SQL-Spool statt unbeschränktem RAMset; der Ergebnisbeleg bindet
Codec, Manifesthash und Sessionrevision per CAS. Abort verhindert neue aktuelle
Prüferfolge. Acht gezielte Tests bestanden unabhängig (11,38 Sekunden), die
vollständige Cloudsuite bestand 108 Tests in 16 Dateien (59,29 Sekunden).
Details in `Cloud_91_Containervertrag.md`; neue Commit-CI separat prüfen.
Fachliche Dekodierung/Veröffentlichung und vollständiger Erstlogin bleiben offen.

CI-Nachtrag 10.12.: Auf `d78a2b9` ist der Cloudjob einschließlich Smoke/Bundle
erfolgreich. Beide Offlinejobs fanden denselben kalenderabhängigen Alt-Test in
`test_weekly_recurrence.py`: Der Termin 10.12. war inzwischen nicht mehr Zukunft,
der Migrationstest nutzte aber die feste Testuhr der übrigen Fälle nicht.
Der Fehler wurde vor dem Fix reproduziert; ausschließlich eine gemeinsame
Clock-Fixture wird nun auch dort injiziert. Produktcode und Assertions bleiben
unverändert, alle 25 Wiederholungstests bestanden danach. Die erneute gesamte
CI ist dem neuen Fixcommit zuzuordnen; kein vollständiges CI-Grün vorwegnehmen.

CI auf `07e038e` ist inzwischen vollständig grün. Im anschließenden
10-Minuten-Fenster entstand `backend/import_container.py`: schreibgeschützte
Quellen, diskgespoolte Descriptoren/Identitäten, inkrementelle Hashes und
wiederholbare Pakete bis 256 KiB. Zwölf neue Python-Tests bestanden unabhängig;
große Windows-Dateikennungen bleiben verlustfrei und ein geschlossener Plan
liefert keine gepufferten Restbytes. Ein echter isolierter Python→Worker-Smoke
prüft V1-Kompatibilität, Quellenerhaltung, Retry und weiterhin fehlende
Fachveröffentlichung. Aktuelle Source-/Smoke-/CI-Nachweise commitgenau prüfen;
Details in `Cloud_91_Encoder.md`. #91 bleibt offen.

## Entity-Payload-Prüfung am 11.12.2026

Migration 0017 ergänzt eine getrennte Entity-Schemaprüfung nach gültigem
Containerbeleg. Explizite Entity-IDs, bestehende Payloadschemas und SQL-CAS
binden das Ergebnis an die aktive Sitzung. Ein vorgeschalteter Scanner begrenzt
JSON-Strukturen einschließlich bekannter Snapshottexte; historische Textwerte
bleiben unverändert. Technische Entitygrenze: 8 MiB. Graph und Dateisemantik
bleiben ausdrücklich ungeprüft; keine Veröffentlichung oder #91-Gesamtabnahme.
Acht gezielte Tests bestanden in 13,23 s, unabhängig in 13,05 s; die vollständige
native Suite bestand unabhängig mit 116 Tests/17 Dateien in 68,08 s. Review
ohne Blocker. Commit `26fde12` ist gepusht; seine Cloud-CI einschließlich
Windows-/Linux-Offline-Regression ist vollständig grün (Run 48755056629). Details:
`Cloud_91_Fachpruefung.md`.

## Graphprüfung am 11.12.2026

Migration 0018 ergänzt SQL-gestützte Graphauflösung mit Entitytyp, allen lokalen
Primärschlüsseln einschließlich zusammengesetzter Schlüssel, FK-Zahl-/UUID-
Zuordnung und Profilgrenzen. Sie verwendet denselben begrenzten Bodydecoder
wie die Entityprüfung. Kein RAM-Gesamtgraph und keine Neuberechnung historischer
Rechnungswerte. Der Graphbeleg bindet Entity-Prüflauf, Containerbeleg und aktive
Revision; Geschäftsuniques, Dateien und Restore bleiben ausdrücklich ungeprüft.
Archivierte Profile und gültige NULL-Verweise bleiben erhalten. Tatsächliche
Prüfergebnisse: `Cloud_91_Graphpruefung.md`. Commit `29de0ba` ist gepusht;
seine vollständige Cloud-CI ist grün (Run 48802929969).

Der schreibgeschützte Snapshotcompiler `backend/import_snapshot.py` erzeugt
inzwischen aus einer eingefrorenen Schema-16-Kopie reproduzierbare Entity-Bodies.
27 gezielte Compiler-/Encoder-Tests bestanden in 2,34 s und unabhängig in
2,39 s. Source-Review ohne Blocker; echter lokaler Worker-Smoke in 17,642 s
grün (sechs Pakete, Container-/Entity-/Graphprüfung, Replay, keine Veröffentlichung).
Details: `Cloud_91_Snapshotcompiler.md`. Commit `2c228cd` ist gepusht; seine
vollständige Cloud-CI ist grün (Run 48857826032).
Das ist noch keine Backuporchestrierung, vollständige Dateiinventur oder
#91-Gesamtabnahme.

## Dauerhafter Entity-Paketplan am 11.12.2026

`backend/import_plan.py` ergänzt lokale Wiederaufnahme nach Prozessabbruch:
exklusives neues Ziel, gehashter SQLiteindex, atomarer Fertigmarker und erneute
Prüfung tatsächlicher Pakete vor dem Ausliefern. Bestehende Ziele bleiben
unverändert; Fehler nach dem Marker können bereits einen vollständigen Plan
hinterlassen, den der Loader prüft. Keine Netzwerk-/Account-/Workspaceaktion.
Der Compiler übernimmt numerische Werte zusätzlich direkt aus SQLite, um
REAL-Formatierungsverluste älterer JSONrenderer zu vermeiden.

53 Tests bestanden unabhängig in 7,69 s (18 Compiler, 12 Encoder, 23 Paketplan).
Review ohne Blocker; echter Worker-Smoke mit persistentem Plan/erneutem Loader,
sechs Paketen und bitgenauem REAL-Wert in 15,165 s grün. Neue Commit-CI separat
abwarten. Details: `Cloud_91_Paketplan.md`.

Offen bleiben insbesondere vollständige Datei-/Backupinventur, vertrauenswürdige
Account-/Importkoordination, Serverfreigabe/Baseline und Workspace-/UI-Pfad.
Vor #93 den unveränderten laufenden Syncserializer ebenfalls auf REAL-
Roundtriptreue prüfen; die aktuelle Präzisionshärtung betrifft nur den Compiler.

## Lokal geprüfte Dateiinventur am 12.12.2026

`backend/import_assets.py` erfasst alle fünf Rollen als geprüfte private Kopien
oder ausdrückliche Befunde. 20 gezielte Inventurtests bestanden; am unveränderten
`57c62b7` bestand die unabhängige Kombination mit 73 Tests in 9,72 s.
Source-/Vertragsreview ohne offene Blocker. Endgültige API, genaue Grenzen und
bewusste Abnahmegrenzen stehen in `Cloud_91_Dateiinventur.md`.

Der erweiterte `import-container-check.py`/`import-container-smoke.mjs`-Pfad
bestand in 18,042 s: fünf echte private Staginguploads und Retry, danach sechs
Entitypakete durch Container-/Entity-/Graphprüfung und Replay. Ungebundene
Dateien blieben nicht abrufbar, Entities/Syncgruppen/Dateibindungen leer.
Neue CI auf dem gepushten Abnahmecommit separat prüfen. Der vorausgehende
`578bd46` ist vollständig CI-grün (Run 48868596988).
Keine vollständige Erstloginabnahme, kein Merge und kein Schließen von #91.

## Nächster Schritt bei Fortsetzung

1. Tatsächlichen Git- und Teststand von #91 prüfen. Keine fremden Änderungen
   stagen, keine Nutzer-Datenbank öffnen. Testdatenpfade unter `/tmp` verwenden.
2. `Cloud_91_Umsetzungsplan.md`, offene Nutzerantworten und aktuellen Code lesen.
   Unabhängige Serverimport-/Manifestarbeit kann während Rückfragen weitergehen;
   Auth-/Logoutverhalten erst nach der jeweiligen Entscheidung implementieren.
3. #91 mit Planungs-/Implementierungs-/Prüfrolle abarbeiten und nur nach
   vollständiger Abnahme und verifiziertem Merge schließen; danach Teilbranch
   sicher aufräumen. Vorhandene Originale und unzugeordnete Bestände erhalten.
4. Dann #93, #94 und #95 nach bestätigter Reihenfolge umsetzen.
   Produktionsanbieter und Echtdatenbetrieb bleiben bis zur Nutzerentscheidung
   und tatsächlichen Betriebsabnahme offen.
