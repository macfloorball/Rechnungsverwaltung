# Dateisynchronisierung: verifizierter privater Byteflow (#92)

Stand: 07.12.2026. **Geprüfte lokale Teil-Einheiten, keine vollständige #92-Abnahme.**
Metadatenreservierung, verifizierter Content-PUT und gebundener Download sind
in der lokalen Referenz aktiv. Der historische Raw-PDF-POST und seine Helfer
sind abgelöst; `POST /api/v1/files` liefert 404. Desktop-Dateien werden noch
nicht durch die Produkt-Syncanbindung verändert. Recovery, logischer Papierkorb,
Stagingbindung/-Ablauf und lokale Downloadprimitive sind in den unten
abgegrenzten Teil-Einheiten geprüft. Der generationengebundene Purge ist unten
beschrieben; benutzbare lokale Transportgrundlage und Uploadanbindung fehlen.
Keine Cloud-Ressourcen oder Deployments.

## Metadatenvertrag

`reserveFiles(principal, body, repository)` akzeptiert eine UUID `operationId`
und ein geordnetes Array `files` mit höchstens 100 Einträgen. Jeder Eintrag
enthält exakt `fileId` (stabile UUID), `role`, `mimeType`, `size`, `sha256` und
`binding: {mode, entityId}`. Account und erwarteter Entitätstyp kommen vom
serverseitigen Principal beziehungsweise der Rollenregel, nicht aus Client-IDs.

| Rolle | Entität | MIME | Höchstgröße |
| --- | --- | --- | --- |
| `invoice_pdf` | Rechnung | `application/pdf` | 10.000.000 Bytes |
| `profile_logo` | Profil | PNG/JPEG | 2.000.000 Bytes |
| `invoice_logo_snapshot` | Rechnung | PNG/JPEG | 2.000.000 Bytes |
| `profile_signature` | Profil | PNG | 2.000.000 Bytes |
| `invoice_signature` | Rechnung | PNG | 2.000.000 Bytes |

Das sind dezimale Bytegrenzen. Bestehende Bildgrenzen bleiben 4000 × 4000 und
16.000.000 Pixel; die Metadateneinheit vertraut keinen angegebenen Dimensionen.
Tatsächlicher Dateityp, Inhalt und Bilddimensionen werden vor Veröffentlichung
an den empfangenen Bytes geprüft; Metadaten allein stellen keine Verifikation dar.

`binding.mode=existing` verlangt eine tatsächlich vorhandene, lebende Entität
des passenden Typs im eigenen Account. `mode=staging` verlangt `entityId=null`:
noch nicht synchronisierte Entitäten beanspruchen keine fremden oder bloß
behaupteten IDs. Ungebundenes Staging ist nicht abrufbar, auch wenn identische
Bytes bereits als anderer Blob verifiziert wären. Erst die spätere atomare
Bindung gegen importierte, geprüfte Entitäten und ein verifiziertes Objekt
kann Verfügbarkeit herstellen.

Die erstmalige Metadatenbindung einer bereits vorhandenen finalen Rechnung
oder eines archivierten Profils ist zulässig und verändert keine Fachdaten,
Rechnungssnapshots oder Versionsstände. Eine spätere abweichende Ersetzung
bereits gebundener historischer Dateien wird verweigert; explizite Revisionen
gehören zu #93. Ein anderes Profil-/Rechnungsobjekt desselben Accounts wird
nicht allein aufgrund eines übermittelten lokalen Zahlenwerts angenommen.

## Historische Metadaten-Grundlage (Migration 0005)

Dieser Abschnitt beschreibt den damaligen Foundationstand. Spätere Änderungen
an Blob-/Generationszuständen, Veröffentlichung und Trash/Restore folgen unten.

Migration `0005_file_reservations.sql` gehört ausschließlich zur Referenz-D1:

- `cloud_file_blobs`: accountinterne Deduplizierung durch Unique Constraint auf
  Account, SHA-256 und Größe; zufällige private Objekt-Keys und Zeitstempel.
- `cloud_file_assets`: stabile Datei-IDs, Rolle, Bindung und Referenz auf den
  Blob. Mehrere logische Dateien können denselben accountinternen Blob teilen.
- `cloud_file_reservations`: unveränderlich an kanonischen Requestinhalt und
  Arrayreihenfolge gebundene Operation-ID mit gespeichertem Receipt.

Ein nativer D1-Batch und SQL-Trigger prüfen Bindungen und erfassen alle drei
Bestände atomar. Ein später Slotkonflikt rollt auch zuvor angelegte Blobs und
das Receipt zurück. Identischer Retry liefert dasselbe Receipt; geänderter
Inhalt oder andere Reihenfolge unter derselben ID wird abgewiesen. Identische
IDs/Hashes verschiedener Accounts kollidieren nicht und teilen kein Objekt.
Öffentliche Receipts enthalten keine privaten Objekt-Keys.

Ein Blob beginnt als `reserved`; vorgesehen sind `uploading`, `verified`,
`failed`, `deleted`. Datei-Assets beginnen ausschließlich als `reserved`.
Ein direkter INSERT mit `available` ist auch auf SQL-Ebene verboten. Nur ein
geprüftes UPDATE mit gültiger Bindung und passendem verifiziertem Blob kann
veröffentlichen; diesen Übergang führt nun ausschließlich der geprüfte
Uploadabschluss aus.
Blob-ID, Account, Hash, Größe und privater Objekt-Key sind nach Anlage
unveränderlich; Status-/Zeitstempeländerungen bleiben möglich.

Normale Dateilöschung sieht sieben Tage Wiederherstellbarkeit vor. Das Schema
verlangt bei `deleted` genau `purge_after = deleted_at + 604800000` Millisekunden.
Es gibt noch keine Lösch-/Restore-HTTP-API und keinen automatischen Cleanup.
Spätere Blob-Bereinigung muss alle gemeinsamen Datei-Referenzen und deren
Aufbewahrung berücksichtigen; historische Bindungsnachweise dürfen nicht
unbemerkt verschwinden. Vollständige Accountlöschung wird separat in #94 geprüft.

## Prüfung und verbleibende Schritte

Die erste gezielte Prüfung bestand sieben echte D1-Tests (4,77 Sekunden),
danach die vollständige bestehende/neue Suite mit **27 bestandenen Tests**
(14,20 Sekunden). Nach zusätzlicher SQL-Härtung bestanden **acht gezielte
D1-Tests** (3,56 Sekunden), einschließlich nativer INSERT-Publikation und
Blob-Metadatenmutation. Die unabhängige Prüfung derselben acht Tests bestand
in 3,61 Sekunden. Die abschließende vollständige Worker-Suite bestand mit
**28 Tests** in 14,29 Sekunden. Alle Daten sind synthetisch und lokal.

## Verifizierter Byteflow

| Route | Zweck |
| --- | --- |
| `POST /api/v1/files/reservations` | Atomare Metadatengruppe gemäß obigem Vertrag |
| `PUT /api/v1/files/:fileId/content` | Raw-Bytes; `X-Upload-Id` als UUID und passender Content-Type |
| `GET /api/v1/files/:fileId` | Nur eigene, gebundene, verfügbare und verifizierte Datei |

Migration `0006_verified_file_uploads.sql` speichert Uploadversuche mit
requestgebundenem zufälligem Tempkey, CAS-Leasetoken und 60 Sekunden Lease.
Pro Account/Blob kann nur ein Versuch aktiv sein. Fehlgeschlagene/abgelaufene
Versuche dürfen mit neuer Lease und neuem Tempkey vollständig neu beginnen;
parallele Wiederverwendung einer aktiven Lease wird abgewiesen. Dieselbe
Upload-ID darf nicht für eine andere Datei verwendet werden.

Der Reader verarbeitet den tatsächlichen Requeststream stückweise, prüft die
exakte reservierte Größe und berechnet SHA-256. Überlauf cancelt den Reader;
Transportfehler werden abgewartet, der Readerlock wird freigegeben und die
Lease als fehlgeschlagen markiert. Erst die akzeptierten Bytes werden für
Formatprüfung und R2-PUT begrenzt materialisiert: höchstens 10.000.000 Bytes,
bei Bildern 2.000.000 Bytes. Dies ist kein unbegrenzter oder speicherfreier
Durchreichstream.

PDF-Plausibilität prüft Versionskopf und abschließendes EOF, keinen vollständigen
PDF-Parser oder Malwarefreiheit. PNG prüft Signatur, Chunklängen/CRC, IHDR,
Farb-/Bitmodi, Palette, IDAT und IEND. Deflate wird aus kleinen komprimierten
Inputchunks streamend ausgewertet: exakte Scanlinebytes und Filter einschließlich
Adam7, ohne ein vollständiges 4000²-RGBA16-Raster zu allozieren. JPEG prüft
Marker-/Segmentgrenzen, SOF-Komponenten und Maße, SOS-Komponenten sowie
nichtleere Entropy-Struktur und EOI. Das entspricht einer strukturellen
Plausibilisierung der bestehenden Logo-Semantik, keiner vollständigen
JPEG-Pixeldekodierung.

Nur bereits verifizierte Bytes werden zum privaten Tempkey und danach zum
unveränderlichen kanonischen Key geschrieben. Die [R2-Worker-API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
wird mit `sha256` und Create-if-absent (`etagDoesNotMatch: "*"`) verwendet.
Nach dem bedingten PUT wird das tatsächlich gespeicherte kanonische Objekt
vollständig nach Größe, Hash und Format geprüft, auch wenn es schon existierte.
Ein fremder/defekter Inhalt unter diesem Key führt zum Konflikt, nie zu blindem
Überschreiben oder einer Veröffentlichung.

Erst ein D1-Batch mit aktuellem Leasetoken, gültigem Ablauf und erneut geprüfter
Datei-/Entitätsbindung markiert Blob und gebundene Datei als verifiziert/verfügbar.
Staging bleibt selbst nach erfolgreichem Upload nicht abrufbar. Ein Fehler im
späten Publish rollt die DB-Änderungen zurück. Ein verspäteter Versuch kann
höchstens identische, zuvor geprüfte Bytes conditional anlegen; er überschreibt
keinen kanonischen Inhalt. Fehlerbereinigung löscht ausschließlich seinen
privaten Tempkey, niemals einen gemeinsam referenzierten kanonischen Blob.

Downloads prüfen Account, Rolle/Bindung und Verfügbarkeit erneut und lesen den
R2-Inhalt vor Ausgabe mit demselben Größen-/Hash-/Formatvalidator. Beschädigte
Cloudbytes werden nicht als erfolgreiche Datei ausgeliefert. Das speichert
noch keine Dateien auf einem Desktopgerät.

Am 05.12.2026 bestand die vollständige Suite **38 Tests** in 18,19 Sekunden.
Ein unabhängiger Lauf der Byteflow- und umgestellten Legacy-Integration bestand
**12 Tests** in 6,43 Sekunden. Enthalten sind echte native D1/R2-Bindings,
Cross-Account-Zugriffe, parallele Leases, Canonical-exists mit korrupten Bytes,
verspäteter Publish, Shared-Blob-Schutz, Unknown-Length-Überlauf/Readercancel,
Transportabbruch und vollständiger Retry, tatsächliche 10.000.000-Byte-PDFs,
PNG/JPEG/Adam7-Negativfälle und 4000²-RGBA16-Streamingvalidierung.

Eine weitere Gegenprobe bindet Upload-IDs ausdrücklich an Datei und Blob:
fehlgeschlagene sowie abgeschlossene Upload-ID von A kann nicht für B verwendet
werden. Beide Fälle bestanden bereits mit dem bestehenden SQL-BEFORE-INSERT-
Guard; zusätzlich sichern nun CAS-WHERE und Replay-Postcondition denselben
Vertrag im Adapter sichtbar ab. Danach bestanden alle zwölf Byteflow-Tests
in 4,78 Sekunden, ohne Mutation der alten Lease oder Anlegen eines B-Objekts.

## Erste Recovery-Einheit vom 06.12.2026

Migration `0007_upload_attempt_history.sql` erhält pro Leasetoken unveränderliche
Attempt-/Tempkey-Historie, auch wenn dieselbe Upload-ID erneut verwendet wird.
Vorhandene aktuelle Versuche werden übernommen; schon vor dieser Migration
verlorene alte Keys können nicht nachträglich rekonstruiert werden.

`POST /api/v1/files/:fileId/cleanup` verlangt `uploadId`, optional `after` als
Cursor. Pro Aufruf werden höchstens zehn gespeicherte eigene Tempkeys geprüft.
CAS-Generation und Claim sichern Delete-/Head-/DB-Quittierung ab. Die Antwort
enthält `inspected`, `confirmed`, `batchConfirmed`, `hasMore` und `nextCursor`;
sie beschreibt nur die gerade geprüfte Seite, keine dauerhafte Abwesenheit.
Bestätigte Historie bleibt erneut prüfbar. Ein später Writer armiert Cleanup
wieder; auch ohne Writer-finally kann ein späterer vollständiger Recheck ein
nachträglich erschienenes Objekt entfernen. Es werden ausschließlich gespeicherte
`_tmp/<account>/...`-Keys gelöscht, niemals kanonische oder gemeinsam referenzierte
Blobs. Es läuft kein automatischer Sweeper und keine Historien-Purge.

`POST /api/v1/files/:fileId/recover` verlangt `uploadId`, aber keine Clientbytes.
Ein vorhandenes kanonisches Objekt wird vollständig nach Größe, SHA und Format
geprüft; erst eine aktuelle Lease und der bestehende atomare Publishguard
publizieren es. Fehlende/defekte Objekte bleiben Konflikte. Ungebundenes Staging
wird dadurch weiterhin nicht abrufbar.

Vier echte D1/R2-Tests bestanden abschließend in 6,60 Sekunden: verlorene Retry-Keys,
Late-PUT nach Cleanup-ACK einschließlich fehlendem finally, verlorenes DB-ACK und
stale CAS sowie Canonical-Recovery nach fehlgeschlagenem DB-Abschluss. Ein
unabhängiger Lauf bestand dieselben vier Tests in 6,66 Sekunden. Die damalige
vollständige Regression und CI waren beim ersten Checkpoint noch offen;
die bisherige Byteflow-Abnahme bleibt historisch.

Eine zusätzliche unabhängige native Probe vom 06.12.2026 belegt den getrennten
R2-Fehlerfall: Die Temp-Löschung wird wirklich ausgeführt, danach geht ihre
Antwort verloren. Die Historie bleibt erneut bearbeitbar; Retry bestätigt die
Abwesenheit, während das kanonische Objekt bytegleich bleibt (ein gezielter Test,
5,52 Sekunden). Der bisherige DB-Quittierungsverlusttest bleibt unverändert.

Die Nutzerentscheidung für unvollständiges Import-Staging lautet **sieben Tage
seit letzter Aktivität**. Diese Asset-Purge wird hier noch nicht aktiviert.
Sie ist von wiederprüfbarer Temp-Attempt-Historie und sieben Tagen normalem
Datei-Trash zu unterscheiden.

## Logischer Papierkorb vom 06.12.2026

`POST /api/v1/files/:fileId/trash` und `POST /api/v1/files/:fileId/restore`
erwarten `{operationId, expectedRevision}`. Neue Dateien beginnen bei Revision
null; erfolgreiche Zustandswechsel erhöhen sie und liefern die neue Revision
im Receipt. SQL prüft die erwartete Revision atomar. Eine Operation-ID bindet
Datei, Aktion und Revision; identischer Retry liefert das gespeicherte Receipt
auch nach späteren Zustandswechseln. Andere Inhalte derselben ID sind Konflikte.

Die sieben Tage beginnen beim ersten erfolgreichen Trash-Commit und werden
durch Retry nicht verlängert. Downloads gelöschter Dateien liefern 404. Restore
ist nur vor Fristablauf mit lebender eigener Fachentität, verifiziertem Blob und
freiem Rollenslot möglich. Fachdatensatz, Rechnungssnapshot, kanonische Bytes und
gemeinsam referenzierte Blob-Metadaten bleiben unverändert. Es gibt keine
physische Objektlöschung. Abgelaufene Einträge bleiben bis zu einer späteren,
referenzsicheren Purge erhalten und sind über diese API nicht wiederherstellbar.

Der Nutzer erlaubt ausdrücklich auch die separate logische Löschung finaler
Rechnungs-PDFs. Historische Rechnungslogos/-signaturen und archivierte
Profil-Dateien bleiben geschützt; veränderliche Profil-Dateien sind zugelassen.
Vier native D1/R2-Tests bestanden in 7,05 Sekunden: feste Frist/Replay,
bytegleiche Final-PDF-Wiederherstellung und Shared-Blob-Schutz, paralleles CAS,
Fremdkonto-404, Fristablauf, gelöschte Entität, Rollenslot-Rollback sowie Schutz
historischer Bilddateien. Ein unabhängiger Lauf bestand dieselben vier Tests
ebenfalls in 7,05 Sekunden; der Source-Review fand keine Blocker. Die
anschließende volle native Cloudsuite bestand **49 Tests in acht Dateien**
in 30,03 Sekunden, einschließlich Recovery und R2-Delete-ACK-Verlust.

## Atomare Stagingbindung vom 06.12.2026

`POST /api/v1/files/:fileId/bind` erwartet
`{operationId, entityId, expectedRevision}`. Ein unverändert wiederholter Request
liefert zuerst das gespeicherte Receipt, auch nach späterem Trash. Abweichende
Datei, Zielentität oder Revision unter derselben Operation-ID sind Konflikte.
Der Retry veröffentlicht keine Datei erneut.

Eine neue Bindung liest die tatsächlichen kanonischen Bytes und prüft Größe,
SHA-256 und Format. Anschließend bindet ein SQL-Commit nur eine reservierte
Stagingdatei mit passender Revision an eine lebende eigene Entität des richtigen
Typs. Dabei werden der verifizierte Blob und sämtliche beim Bytecheck gelesenen
Dateimetadaten erneut verglichen. Erst derselbe atomare Commit setzt die Datei
auf `bound`/`available`, erhöht ihre Revision und speichert das Receipt.

Die erste Bindung an finale Rechnungen oder archivierte Profile ist erlaubt,
ohne deren Fachwerte oder Snapshots zu verändern. Aktive Rollenslots bleiben
exklusiv. Bei historischer Entität schützt auch ein bereits gelöschter alter
Slot vor einer Ersatzdatei. Gebundene Dateien können weder auf eine andere
Entität umgebunden noch zurück in Staging versetzt werden. Kanonische Bytes und
Blob-Metadaten bleiben unverändert. Ohne erfolgreiche Bindung bleibt Staging
über den Download-Endpunkt unerreichbar; eine #91-Importoberfläche ist damit
noch nicht implementiert.

Die erste native Prüfung bestand **acht D1/R2-Tests in 8,39 Sekunden**:
Migration von Schema 0008 mit reserviertem Rollenslot und vorhandenem
Trash/Restore, historische Erstbindung, fehlende/defekte/unverifizierte Bytes,
Fremdkonten/Entitätstyp/Tombstone, parallele Ziele und Slots, identischer
paralleler Retry, Metadaten-/Entitätsrennen nach dem Bytecheck sowie
Historienersetzung nach Trash. Ein unabhängiger Lauf bestand dieselben acht
Tests in 7,85 Sekunden; der Source-Review fand keine Blocker. Die anschließende
unabhängige vollständige Cloud-Suite auf dem gemeinsamen Bindungs-/Downloadstand
bestand 57 Tests in neun Dateien (33,67 Sekunden). Der echte Download bis zum
offline lesbaren Python-Cache ist separat in `Cloud_Download_E2E.md` dokumentiert.

## Ablaufmarkierung für Staging vom 06.12.2026

`POST /api/v1/files/staging/expire` erwartet `{fileIds}` mit einer bis
50 verschiedenen Datei-UUIDs des angemeldeten Accounts. Die Antwort enthält
`expired` und `skipped`; fremde und unbekannte IDs sind gleichermaßen
übersprungene Einträge. Dieser begrenzte Dienst ist ausführbar, aber kein
Scheduler. Er prüft reserviertes, ungebundenes Staging gegen sieben Tage seit
letzter akzeptierter Aktivität und überspringt gültige aktive Upload-Leases.
Die Uhr kommt ausschließlich aus SQL, derzeit mit Sekundenauflösung.

Migration `0010_staging_expiry.sql` initialisiert Aktivität konservativ aus
Asset-Erstellung/-Änderung und vorhandenen Upload-Änderungszeitpunkten. Die auch
durch Cleanup veränderte Attempt-Historie zählt nicht als Aktivität. Danach
aktualisieren nur akzeptierter Uploadbeginn/Retry und erfolgreiche Finalisierung
den Zeitpunkt. GET, Cleanup, Fehler nach Beginn und abgeschlossene Replays
verlängern ihn nicht zusätzlich.

Die Ablaufmarkierung schreibt atomar einen unveränderlichen Beleg mit
beobachteter Aktivität und Revision und erhöht die Assetrevision genau einmal.
Es gibt keinen Wechsel in den normalen Papierkorb und keine zweite Siebentagefrist.
Uploadbeginn, Retry, Leaseprüfung, Commit/Recovery, Bindung und Aktivitätsrefresh
sind gegen abgelaufene Identitäten abgesichert. Ein verspätetes R2-Put darf noch
Bytes hinterlassen, sie aber nicht mehr veröffentlichen. Bestehende Bindungen,
historische Rollenplätze, Receipts und gemeinsam genutzte Blobs bleiben erhalten.
Dieser Dienst löscht keine Objekte. Auch der Ablaufbeleg bleibt erhalten; ein
späterer Accountpurge in #94 braucht deshalb einen eigenen kontrollierten Weg
und kann nicht unverändert über eine einfache Cascade erfolgen.

Native Tests prüfen Backfill, alte gegenüber frischer Aktivität, den isolierten
erfolgreichen Finish-Refresh, ausbleibenden Refresh durch GET/Cleanup/Replay,
aktive Leases, spätes Put mit gesperrtem Finish, Begin-/Bind-Rennen,
unveränderliche Belege, Accountgrenzen und die Grenze 50/51 IDs. Ein genauer
Ein-Millisekunden-Wallclock-Nachweis wird nicht behauptet. Sechs gezielte native
Tests bestanden in 7,69 Sekunden, die unabhängige Gegenprobe in 7,74 Sekunden;
der Source-Review fand keine offenen Blocker. Die anschließende unabhängige
Vollregression bestand **63 Tests in zehn Dateien in 37,59 Sekunden**.

## Gepinnte Objektgenerationen vom 07.12.2026

Dieser Abschnitt beschreibt den Stand 0011; die spätere lokale
Rotationsvorbereitung aus 0013 ist separat unten dokumentiert.

Migration `0011_object_generations.sql` trennt die logische Blob-ID mit
accountinterner SHA-/Größen-Deduplizierung von der physischen Generation mit
eigenem unveränderlichem Key und Verifizierungszustand. Die bisherigen
Blob-Key-/Statusspalten bleiben schreibgeschützte Legacywerte. Der neue
Reservierungs-Head bestimmt ausschließlich die Generation neuer Dateien;
vorhandene Assets, Uploads, Attempts und Bindungsnachweise behalten ihre feste
Generation. Operative Metadaten, Downloads, Byteprüfung, Uploadabschluss und
Restore-Publishguard verwenden diese feste Referenz, niemals den aktuellen Head.

Bestehende Zeilen werden ohne Änderung gespeicherter Receipt-JSONs übernommen.
Der vertrauenswürdige Backfill kapselt vorübergehend die Upload-Expiry- und
Attempt-Update-Trigger, damit bereits abgelaufene abgeschlossene/aktive Uploads
übernommen werden, ohne deren Historienzeitpunkte oder Aktivität umzuschreiben;
die Schreibschutzregeln werden vor Ende der Migration wiederhergestellt.
Generationstupel und private Keys sind unveränderlich, die Generationseinträge
selbst bleiben erhalten. Ein einfacher späterer Account-Cascade-Purge ist damit
weiterhin ausdrücklich kein zulässiger Bereinigungsweg.

Es gibt keinen öffentlichen Generationswechsel und keine Objektlöschung.
Testinterne SQL-Vorbereitung erzeugt zweite Heads, um feste Referenzen und
unabhängige Verifizierung zu prüfen. Spätere produktive Rotation benötigt einen
eigenen CAS-/Referenz-/Purge-Vertrag. Alte Schlüssel werden dabei niemals für
neue Generationen wiederverwendet. Native Fehlerinjektion löscht einen alten
Objektkey und schreibt verspätet erneut auf ihn: Die neue Generation bleibt
unberührt und bytegleich abrufbar.

Die erste gezielte Prüfung bestand fünf native D1/R2-Tests in 7,33 Sekunden,
einschließlich Legacy-Expiry-/Receipt-Backfill, Head-/Download-Isolation,
Verifizierungszuständen, parallelen Uploads pro Generation, unveränderlichen
Pins und kontenübergreifenden Fehlzuordnungen. Die unabhängige Gegenprobe
bestand dieselben fünf Tests in 7,65 Sekunden; die vollständige native Suite
bestand **68 Tests in 40,01 Sekunden**. Der Source-Review fand keine Blocker.

## Tatsächliche Byteprüfung vor Restore vom 07.12.2026

Vor dieser Korrektur prüfte Restore nur den gespeicherten Verifikationszustand
und die DB-Bindung. Migration `0012_verified_restore.sql` ergänzt einen eigenen
geprüften Generations-/Metadatennachweis: Ein neuer Restore liest jetzt die
tatsächlichen Bytes der gepinnten Generation und validiert Größe, SHA und Format.
Erst danach prüft SQL erneut Revision, Generation, Blob, MIME, Rolle und
Entitätstyp; der bestehende Publishguard kontrolliert zusätzlich lebende Bindung
und dieselbe verifizierte Generation. Fehlende oder beschädigte Bytes lassen
Papierkorb, Revision und Aktionsbelege unverändert.

Identische Wiederholungen lesen zuerst das gespeicherte Receipt und verändern
keinen Zustand. Auch vor Migration 0012 gespeicherte Restore-Receipts bleiben
unverändert und werden nach späterem erneuten Trash nicht zur Neuveröffentlichung.
Dieser historische Receipt-Replay verspricht keine aktuelle Dateiverfügbarkeit.
Der generische Upload-Metadatenpfad bleibt gegen gelöschte Dateien gesperrt;
Restore besitzt seine eigene kontengebundene Metadatenabfrage.

Die erste gezielte Prüfung bestand elf native Tests in 12,36 Sekunden:
fünf Restore-Fälle und sechs Generationsfälle. Zusätzlich zum ursprünglichen
Generationsstand ist ein expliziter Negativfall enthalten: Ein alter verifizierter
Legacy-Blobstatus autorisiert keine neue unverifizierte Generation. Die
Restorefälle prüfen Legacy-Replay, fehlende/defekte Bytes, gepinnte Generation,
falschen SQL-Generationsnachweis, Metadaten-/Entitätsrennen, Fremdkonten und
parallele identische Wiederholungen. Die unabhängige Restore-Gegenprobe bestand
fünf Tests in 7,27 Sekunden; die vollständige native Suite bestand **74 Tests
in 43,33 Sekunden**. Der Source-Review fand keine Blocker.

## Rotationsvorbereitung ohne physische Löschung vom 07.12.2026

`POST /api/v1/files/generations/rotate` erwartet
`{operationId, blobId, expectedGenerationId}` des angemeldeten Accounts. Die
Anwendung erzeugt neue Generation und privaten Key selbst. Ein unverändert
wiederholter Request liefert dasselbe Receipt; geänderte Identität ist ein
Konflikt. Öffentliche Antworten enthalten keinen privaten Key.

Migration `0013_generation_rotation.sql` prüft den erwarteten Head und alle
Referenzen in derselben SQL-Transaktion. Zulässig sind ausschließlich explizit
abgelaufenes Staging mit Ablaufbeleg oder gebundene gelöschte Dateien mit
vollständiger, bereits abgelaufener Papierkorbfrist. Fehlende Fristwerte bleiben
geschützt. Jede andere gemeinsame Referenz und jede gültige aktive Upload-Lease
derselben Generation verhindern den Übergang.

Erst danach werden die alte Generation irreversibel `retired`, eine neue
reservierte Generation angelegt, der Head per CAS gewechselt und ein dauerhafter
Auftrag mit dem alten DB-Key gespeichert. Keine vorhandene Datei, Upload-ID,
Historie oder Receipt wird umgebogen. Neue Reservierungen verwenden den neuen
Head und brauchen neue Byteverifizierung; alte Verifikation gilt nicht für den
neuen Key. Historische Rollenplätze bleiben auch nach Rotation erhalten.

Dieser ausführbare Vorbereitungsdienst löscht keine Objekte und besitzt keinen
Scheduler. Der gespeicherte Auftrag ist noch kein Purge-Executor. Jobidentität
und alter Key sind unveränderlich; zusätzliche Claim-/Quittierungszustände
gehören in die gesonderte Executor-Einheit.

Acht native Tests bestanden zunächst in 8,49 Sekunden: gemeinsame Referenzen,
NULL-Fristwerte, aktive Leases, konkurrierende Rotationen/Reservierungen,
Restore-Rennen nach tatsächlichem Bytecheck, unveränderte historische Receipts
und Slots sowie irreversibler Retirement-/Jobschutz. Die unabhängige Gegenprobe
bestand acht Tests in 8,37 Sekunden; die vollständige native Suite bestand
**82 Tests in 13 Dateien in 46,69 Sekunden**. Der Source-Review fand keine Blocker.

## Generationengebundener physischer Purge vom 07.12.2026

Migration `0014_generation_purge_executor.sql` ergänzt separate Claimzustände
neben den unveränderlichen alten Löschaufträgen. Der authentifizierte Aufruf
`POST /api/v1/files/generations/cleanup` erwartet `{generationIds}` mit einer
bis zehn verschiedenen UUIDs. Er arbeitet ausschließlich im eigenen Account;
fremde/unbekannte Jobs werden gleich behandelt. Die Antwort enthält
`processed`, `confirmed`, `pending` und `skipped`, aber keine Keys oder Claimtokens.
Es gibt keinen Scheduler oder Accountpurge.

Der atomare Claim prüft aktiven Account, unveränderte Job-/Generationsidentität,
`retired`, einen anderen aktuellen Head, vollständig terminale Referenzen und
das Fehlen gültiger aktiver Upload-Leases. NULL-Fristen bleiben geschützt.
Ein zufälliger Token, monotone Claimgeneration und serverseitige Lease sichern
den Vorgang. Dieselben Regeln werden unmittelbar vor dem Delete und vor dessen
DB-Quittierung geprüft. Veraltete Bestätigungen oder Freigaben können einen
neueren Claim nicht verändern.

Gelöscht wird ausschließlich der im alten Auftrag gespeicherte Key, niemals
ein aus dem aktuellen Head abgeleiteter Key. Anschließend muss R2-HEAD exakt
`null` liefern. Fehler, `undefined` und noch vorhandene Objekte sind keine
Abwesenheitsbestätigung. Fehler geben nur den eigenen Claim frei; verlorene
R2- oder DB-Antworten bleiben durch erneute Bearbeitung wiederanlaufbar.

`confirmed` ist eine beobachtete Abwesenheit und bleibt erneut beanspruchbar.
Ein verspäteter alter PUT nach bereits bestätigtem Delete ist deshalb auch ohne
Writer-finally bei einem späteren Aufruf wieder bereinigbar. Jobs, Claimhistorie,
alte Receipts und historische Rollenplätze werden nicht entfernt. Weder ein
Leaseende noch eine einzelne Bestätigung behaupten endgültige Writer-Quieszenz.

Die erste native Prüfung bestand acht Tests in 4,60 Sekunden: echte alte
Objektlöschung mit unverändertem neuen Download, tatsächlicher Delete mit
verlorenem R2-ACK, bestätigter DB-Commit mit verlorenem ACK, verspätetes altes
Delete und stale Claims, Late-PUT nach Bestätigung, Delete-/HEAD-Fehler und
`undefined`, Account-/Batchgrenzen sowie Rechecks bei Referenzänderung und
Leaseablauf. Die unabhängige Gegenprobe bestand acht Tests in 4,62 Sekunden;
die volle native Suite bestand **91 Tests in 44,17 Sekunden**. Der Source-Review
fand keine Blocker.

## Weiterhin offen

Für #92 bleibt die benutzbare lokale Transportgrundlage samt Upload aus
unveränderter lokaler Quelle offen. Die vorhandenen Download-/Offline-/No-Clobber-Nachweise
werden dabei wiederverwendet. Der genaue Restumfang und bereits belegte Rollen
stehen in `Cloud_92_Abnahme.md`; der Executorplan in `Cloud_Objektgenerationen.md`.
Lokale Originale bleiben bis bestätigter Übertragung erhalten. Temporäre
Restobjekte und gültige kanonische Objekte nach abgebrochenem DB-Publish dürfen
nicht durch pauschale Bereinigung verloren gehen.

Vollständiger Erstlogin, Workspace-/DB-Import und Importmanifest gehören zu #91;
automatischer Sync, Scheduling und Retry zu #93; Accountpurge einschließlich
geschützter Ledger zu #94; die Produkt-/Paketgesamtabnahme zu #95. Diese
Folgearbeiten sind weder schon erledigt noch zirkuläre Voraussetzung für #92.
