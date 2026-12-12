# Erste Serverimport-Einheit für #91: versteckte Pakete und wiederaufnehmbarer Status

Stand: 08.12.2026. **Erste Teil-Einheit lokal implementiert und unabhängig geprüft, keine vollständige #91-Abnahme.** Die Start-/Paket-/Status-/Abbruch-API besitzt dauerhafte Accountisolation und Idempotenz. Die CI muss dem abschließenden Commit zugeordnet werden. Anbieterwahl und Ressourcen bleiben unverändert offen.

## Bewusste Grenze

Noch kein Final-Publish, kein `ready`-/„Import abgeschlossen“-Zustand, keine Entity-/Snapshotdekodierung, keine Sync-Baseline, keine Dateipins, kein Workspacewechsel und keine UI. Die beiden Nutzerentscheidungen zu Logout und RAM-Fallback aus `Cloud_91_Umsetzungsplan.md` bleiben ausdrücklich **OFFEN**. Diese Einheit setzt keine davon voraus.

Die bestehende Sync-API akzeptiert höchstens 100 fachliche Operationen und 256 KiB pro Gruppe. Die neue Paket-API transportiert deshalb **rohe Fragmente**, keine Entitygruppen: Auch ein einzelner großer Snapshot kann später über mehrere Pakete verteilt werden. Ein akzeptiertes Paket ist noch kein fachlich gültiger oder veröffentlichter Rechnungsbestand.

## Zustände und persistente Daten

Eine Importsession bindet `(Account, Import-ID)` unveränderlich an SHA-256 des angekündigten Manifests und deklarierte Paketzahl. Zustände: `active`, `aborted`; genau eine aktive Session je Account. Paketzahl muss nach bestätigter Festlegung für diese erste Einheit eine positive sicher darstellbare Ganzzahl sein (1 bis Number.MAX_SAFE_INTEGER). Der Wert 0 wird abgewiesen. Ein späterer fachlicher Leerstart-/Bereitschaftsübergang wird dadurch nicht vorweggenommen und ist hier nicht vorhanden. Keine künstliche Account-Gesamtquote oder neue Produktgrößenzusage aus diesem ersten Prototypschritt ableiten; vorhandene technische Anbieterlimits bleiben bestehen.

Pakete sind durch `(Account, Import-ID, Index)` identifiziert. Gespeichert werden tatsächliche Fragmentbytes, deren serverseitig berechneter SHA-256, Größe und Annahmequittierung. Sessionstatus führt `receivedCount` als Zahl **neu akzeptierter eindeutiger Pakete** und eine monoton steigende Revision. Identische Paketreplays ändern weder Zähler noch Revision.

Die Pakettabellen sind von `cloud_entities`, `cloud_groups`, den normalen Änderungscursorn und verfügbaren Dateien getrennt. Normale Sync-/Dateilesepfade sehen keine Importfragmente. Der Manifesthash bindet die Startentscheidung; vollständige Manifest-/Paketkonsistenz und Fachdatenprüfung sind erst beim späteren Abschluss zu leisten und werden hier nicht behauptet.

## HTTP-Vertrag

Account und Subject stammen ausschließlich aus der validierten Session; keine Account-ID im Request. Bestehende Origin-/Authentifizierungs-/Ratelimitgrenzen gelten weiter. Fremde Importsession-IDs liefern keinen fremden Status oder Inhalt.

| Route | Request | Wirkung/Antwort |
| --- | --- | --- |
| `POST /api/v1/imports` | `{importId, manifestHash, packetCount}` | Aktive Session auf zulässig leerem Account beginnen; initiale Revision 0 und unveränderliche Startquittierung. |
| `PUT /api/v1/imports/:importId/packets/:index` | Raw-Body mit `Content-Type: application/octet-stream`, `X-Packet-SHA256` | Tatsächliche Bytes begrenzt lesen und Hash vergleichen; Index von 0 bis `packetCount-1`. Höchstens 256 KiB **Bodybytes pro Request**. |
| `GET /api/v1/imports/:importId` | Keine Clientzeit und kein zustandsändernder Body | Aktueller Sessionzustand, Manifesthash, Paketzahl, angenommene Paketzahl und Revision. Keine unbegrenzte Index-/Payloadliste. |
| `POST /api/v1/imports/:importId/abort` | `{operationId, expectedRevision}` | Abbruch per CAS und dauerhafter idempotenter Aktionsquittierung. Session bleibt als `aborted` erhalten, Accountmutex wird freigegeben. |

Optional später benötigte Paketindexabfragen müssen paginiert und begrenzt sein. Sie sind keine Voraussetzung dafür, dass ein Client verlorene Antworten durch identisches Wiedersenden bekannter Paketindizes sicher behandeln kann.

### Replay- und Abbruchregeln

- Identischer Start derselben aktiven Import-ID und derselben Parameter liefert die **ursprüngliche** Startquittierung (`active`, Revision 0), auch nach Paketfortschritt. Diese Quittierung ist ein historischer Annahmebeleg; `GET` liefert den aktuellen Zustand.
- Veränderte Manifestbindung/Paketzahl unter derselben ID ist ein Konflikt. Eine abgebrochene Import-ID kann nie erneut gestartet werden. Ein neuer Versuch benötigt eine neue ID und erneut zulässig leeren Account.
- Identischer Paketindex mit identischen Bytes/Hash ist ein Replay ohne neue Materialisierung oder Zähleränderung. Anderer Inhalt unter demselben Index ist ein Konflikt. Der Clienthash allein genügt nicht; der Server prüft die tatsächlichen Bytes.
- Neue Pakete verlangen eine aktive Session. Nach Abbruch dürfen alte Paket-IDs den Import nicht wieder aktivieren oder neue Daten erzeugen. Historische Paketquittierungen und Payloads bleiben intern erhalten, aber auch ein identischer Paket-Upload wird nach Abbruch mit Konflikt abgewiesen. Es gibt dann kein weiteres Upload-Erfolgssignal.
- Abbruch prüft erwartete Revision atomar. Ein gleichzeitig angenommenes neues Paket und ein Abbruch dürfen nicht beide auf derselben alten Revision erfolgreich zustandsändernd sein. Identischer Abbruchauftrag liefert seinen gespeicherten Beleg; geänderte Wiederholung wird abgewiesen.
- Abbruch löscht in dieser Einheit weder sichtbare Fachdaten noch heimlich alle Paket-/Replaybelege. Eine automatische Aufbewahrungs-/Bereinigungsfrist für abgebrochene Datenbankpakete wird nicht erfunden; die bestätigte Dateistagingfrist ersetzt diesen noch separat zu behandelnden Betriebsvertrag nicht.

## Accountleere und konkurrierende normale Änderungen

Start prüft in derselben D1-Schreibtransaktion: aktiver Account, keine andere aktive Importsession, keine vorhandenen `cloud_entities`, keine `cloud_groups` und keine gebundenen Fachdateien. Zusätzliche erhaltene Fachspuren wie ein bereits fortgeschrittener Änderungscursor, Operations-/Referenzzeilen und Legacy-Fachdateien sind ebenfalls konservativ als nicht leer zu behandeln. Ein existierender Auth-Account oder ungebundene #92-Stagingdateien allein sind noch kein publizierter Fachbestand. Auth-/Admin-/Ratelimitdaten werden nicht als Rechnungsbestand gewertet. Insbesondere dürfen ungebundene Datei-Assets, Reservierungen, Blobs, Generationen und deren aufbewahrte Cleanup-/Purgebelege nicht pauschal einen neuen Import verhindern: Nach Abbruch können solche #92-Stagingdaten dauerhaft als Historie erhalten bleiben, ohne je publizierter Fachbestand gewesen zu sein.

Eine normale Syncmutation darf zwischen Leerprüfung und Sessionanlage nicht gewinnen und danach gleichzeitig den zunächst leeren Fachbestand verändern. Deshalb SQL-Guard bei neuen `cloud_groups`: solange eine aktive Importsession besteht, keine neue Fachgruppe. Vorhandene unveränderte Gruppenreceipts bleiben historische Replays; weder deren Inhalt noch deren Quittierung wird nachträglich verändert. JavaScript-Vorprüfungen reichen hierfür nicht.

Start gegen normale Syncmutation und zwei konkurrierende Starts müssen durch Transaktion/Constraint genau einen zulässigen Gewinner haben. Nach Abbruch sind normale Änderungen wieder möglich; dann verhindert deren Bestand einen späteren neuen Erstimport. Diese erste Einheit benötigt keine zusätzliche Dateipin-/Uploadpolitik für den späteren vollständigen Import.

## Implementierungsgrenzen und prüfbare Einheit

Implementiert sind `0015_hidden_import_sessions.sql`, `src/domain/imports.js`,
`src/adapters/d1-imports.js`, HTTP-/Composition-Anbindung und der Sync-Konfliktmapper
unter `cloud/prototype`; native Tests stehen in `test/import-sessions.test.js`.
Bestehende Desktop-/Python-/SQLitepfade bleiben in diesem Schritt unverändert.
Root serialisiert Git-Mutationen; Planungs- und Prüfrolle bearbeiten keine
parallelen Adapteränderungen.

Abnahme dieser Einheit mit synthetischen Accounts und echten lokalen D1/Worker-Bindings:

- Start, Status, Paketannahme und Abbruch sind tatsächlich aufrufbar; Pakete überleben erneute Statusaufrufe und werden nie im normalen Sync sichtbar.
- Fremde Account-/Import-IDs, veränderte Replays und nicht leere Accounts werden abgewiesen. Bereits gespeicherte normale Quittierungen bleiben unverändert.
- Start → echter ungebundener #92-Dateiupload → Abbruch → neue Import-ID muss bei weiterhin leerem Fachbestand möglich bleiben; erhaltene Staging-/Cleanuphistorie verursacht keine dauerhafte Accountsperre.
- Zwei Starts beziehungsweise Start gegen normalen Sync haben genau einen Gewinner; Mutex besteht während der aktiven Session und endet erst nach erfolgreichem Abbruch.
- Paketgrenze genau 256 KiB und Überschreitung, falscher tatsächlicher Hash, Indexbereich, Streamfehler, parallele identische Pakete und Statuszählung sind geprüft.
- Paket gegen Abort-CAS, verlorene Antworten mit identischem Retry, endgültig abgebrochene ID und neuer Start nach erneuter Leerprüfung sind belegt. Keine unbeschränkte Statusliste und keine Clientzeitsteuerung.
- Source-Review und abschließende gezielte/vollständige Suite auf dem zu integrierenden Stand. Kein Ergebnis früherer Teilcommits ersetzt diesen Nachweis.

Danach erst vollständige Manifestprüfung, Dateimanifest-/Pinbindung, atomare fachliche Veröffentlichung, Sync-Baseline und weitere #91-Schritte planen. Die erste API allein ist kein vollständiger Erstlogin und darf das Issue nicht schließen.

## Tatsächliche lokale Prüfung vom 08.12.2026

Neun gezielte native Tests bestanden in 9,36 Sekunden und unabhängig in
9,09 Sekunden. Die anschließende unabhängige vollständige Cloudsuite bestand
**100 Tests in 15 Dateien in 57,90 Sekunden**, ohne offene Source-/SQL-/
Vertragsbefunde. Der Streamfehler wird zusätzlich über die produktive Domain
mit echtem D1 und abbrechendem Requeststream geprüft; so ist der Nachweis nicht
von der Fehlerabbildung der Worker-RPC-Testbridge abhängig. Diese Ergebnisse
belegen ausschließlich den hier beschriebenen verborgenen Stagingvertrag.
