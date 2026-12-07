# Objektgenerationen – lokaler Umsetzungsrahmen für Issue #92

Stand: 07.12.2026. Beschreibt die lokal geprüfte Generationsgrundlage (0011), Restore-Byteprüfung (0012), atomare Rotationsvorbereitung (0013) und den expliziten Purge-Executor (0014). **Kein Scheduler oder Accountpurge.** Die Anbieterentscheidung bleibt offen.

## Identität und unveränderliche Bindung

`cloud_file_blobs` behält seine stabile Identität und die Eindeutigkeit `(account_id, sha256, size)`. Davon getrennt verwaltet `cloud_file_generations` die physische Instanz: Account, Blob, Generations-ID, zufälliger privater Objekt-Key, Status und Verifikationszeit. Eine Generation und ihr Key dürfen nach Erstellung nicht umgebogen oder gewöhnlich entfernt werden.

Der Head ist `cloud_file_blobs.current_generation_id`. Ein SQL-Guard prüft denselben Account/Blob und einen akzeptierten Generationszustand. Im historischen Stand 0011 setzte die Anwendung den Head ausschließlich bei Initialanlage eines neuen Blobs. Damals gab es keine Route zur Rotation. Seit 0013 ist die unten beschriebene accountgebundene Vorbereitungsroute lokal aktiv. Privilegierte SQL-Testfixtures dürfen ihn gezielt wechseln, um die Isolation nachzuweisen. **Der Guard ist noch kein vollständiges produktives Rotations-/Purge-Protokoll.**

Assets, Uploads, dauerhafte Attempt-Historie und Commitbelege erhalten eine fest gebundene `generation_id`; Bindungsbelege führen `checked_generation_id`. Sämtliche Beziehungen müssen Account, Blob und Generation gemeinsam prüfen. Neue Reservierungen erhalten atomar die aktuelle akzeptierte Generation; bestehende Assets oder Upload-IDs folgen späteren Headwechseln niemals automatisch.

## Migration und Bestand

Migration `0011_object_generations.sql` erzeugt für jeden bestehenden Blob Generation 1 mit `generation_id = blob.id` und unverändertem bisherigen Objekt-Key. Alle vorhandenen Assets, Uploads, Attempts, Commit- und Bindungsbelege werden zugeordnet, einschließlich Papierkorb, abgelaufenem Staging und vorhandenen historischen Rechnungsdateien.

Der Backfill darf weder Aktivitätszeiten verlängern noch Attempt-Zeitstempel neu schreiben oder abgelaufene Vorgänge wieder aktivieren. Vorübergehend erforderliche Triggeranpassungen gehören ausschließlich in die Migration; die Schreibgrenzen müssen vor deren Abschluss wieder vollständig vorhanden sein. Bestehende UUIDs, File-/Blob-IDs, Rollenbelegungen und Receipt-JSON bleiben unverändert.

Die ursprünglichen Blob-Spalten `object_key`, Status und Verifikationszeit bleiben schreibgeschützte Legacy-Historie. Sie autorisieren keinen neuen Download und keine Veröffentlichung. Alte Receipt-JSON werden nicht nachträglich umgeschrieben; Generationsbindung wird über die gespeicherten internen Beziehungen ergänzt. Eine spätere Änderung des externen Receiptformats benötigt einen ausdrücklich geprüften kompatiblen Vertrag.

## Operative Pfade und SQL-Gates

- Reservierungs-Apply erzeugt beim ersten Blob Generation und Initial-Head atomar und pinnt das neue Asset auf diese Generation.
- `D1FileTransfers.metadata()` und `findAvailable()` beziehen den Key aus der **Assetgeneration**, niemals aus dem aktuellen Head oder dem Legacy-Blob-Key. Verfügbarkeit verlangt den Verifikationszustand genau dieser Generation.
- Uploadbeginn, Retry und aktive Lease sind an `(account, blob, generation)` gebunden. Der aktive Uploadindex und das Ablaufen alter Leases müssen Generationen getrennt behandeln.
- `assertLease()` und Commit prüfen dieselbe gepinnte Generation. Commit aktualisiert deren Verifikationszustand, nicht Legacy-Blobflags.
- Stagingbindung liest die tatsächlichen Objektbytes und bindet anschließend mit `checked_generation_id`; SQL prüft nach dem Lesen Account, Blob, Generation, Status und unveränderte Fachmetadaten erneut.
- Identitäts- und Historientrigger verhindern Wechsel von Generation, Blob oder Account an bestehenden Assets, Uploads und Attempts. Vorhandene Staging-Ablauf- und historische Rollensperren bleiben wirksam.
- Temp-Cleanup verwendet weiterhin die gespeicherten Attempt-Keys. Es darf keinen kanonischen Key aus einem aktuellen Blob-Head ableiten.

## Abnahme dieser Einheit

Reproduzierbar mit echten lokalen D1/R2-Bindings prüfen: vollständiger Altstand-Backfill ohne Receipt-/Zeitänderung; accountinterne Deduplizierung; Ablehnung fremder Account-/Blobgenerationen; unveränderliche Asset-/Upload-/Attemptbindung; Generationsnachweis bei Bindung und Commit; verfügbare Dateien ausschließlich bei verifizierter gepinnter Generation.

Ein gezielter privilegierter Test-Headwechsel muss zeigen, dass vorhandene Downloads und Upload-Replays weiterhin ihre ursprüngliche Generation lesen und dass ein Delete am alten Test-Key niemals Bytes einer anderen Generation entfernt. Das ist eine Isolationsprobe, **kein Nachweis eines freigegebenen Purge-Endpunkts**.

Lokaler Prüfstand dieser Einheit: vollständige Cloud-Suite mit 68 bestandenen Tests sowie fünf unabhängig bestandene Generationstests. Der vorhandene echte Worker→Python→Offlinecache-Smoke und CI sind jeweils dem tatsächlich geprüften Commit zuzuordnen; dieses Dokument behauptet dafür ohne entsprechenden Nachweis keinen neuen erfolgreichen Lauf. Ein älterer erfolgreicher CI-Lauf deckt neue Generationsänderungen nicht ab.

## Getrennte Folgeeinheit: Rotation und physische Bereinigung

Die inzwischen implementierte Vorbereitung (0013) verwendet einen transaktionalen Head-CAS, Referenzprüfung gegen lebende und wiederherstellbare Assets, Upload-/Restore-/Recovery-Ausschluss sowie dauerhafte generationbezogene Purgeaufträge. Die physische Ausführung ist seit 0014 als expliziter, erneut prüfbarer Dienst implementiert. Ein neuer Key muss pro neuer physischer Generation entstehen; alte Keys dürfen nach Löschung nicht wiederverwendet werden.

R2-Delete hat im aktuellen Binding kein Lease-CAS. Deshalb darf ein verspäteter Delete ausschließlich einen alten generationsgebundenen Key erreichen, niemals einen späteren Head. Ein Late-Put auf einen alten Key benötigt wiederholbare Orphanbereinigung; einmalige Abwesenheit und Leaseende beweisen keine endgültige Writer-Quieszenz. Historische Rollenplätze und Idempotenzbelege müssen auch nach physischer Bereinigung erhalten bleiben. Vollständige Account-Löschung einschließlich geschützter Ledger ist gesondert in #94 zu lösen.

Weitere Details stehen in [Cloud_Dateibereinigung.md](Cloud_Dateibereinigung.md). Diese Grundlage aktiviert keine Cloudressourcen, kostenpflichtigen Dienste oder automatischen Scheduler und schließt Issue #92 noch nicht ab.


## Implementierte Rotationsvorbereitung und geplanter Purge

**Schritte 1–3 sind seit Migration 0013, der physische Executor aus Schritten 4–5 seit 0014 implementiert.** Der zusätzliche Rotationsdienst ergänzt den bisherigen Head-Guard um Referenz-/Fristprüfung und vollständigen Head-CAS. Eine separate Headtabelle ist für diesen Folgeplan nicht erforderlich.

1. Ein persistenter Übergangsauftrag bindet Account, eindeutige Operation, erwartete alte Head-/Generations-ID, neue zufällige Generations-ID und neuen zufälligen Key. Hash/Größe des stabilen Blobs bleiben unverändert. Identische Operation liefert denselben Beleg, abweichende Wiederholung schlägt fehl. Object-Keys stammen ausschließlich aus dem Server; bestehende Assets oder Upload-IDs werden nicht umgebogen.
2. Die Vorbereitung läuft in einem D1-Batch beziehungsweise einer Trigger-gesteuerten atomaren Transaktion. Sie prüft aktiven Account, unveränderten erwarteten Head, zulässigen Zustand der alten Generation sowie das Fehlen aller geschützten Referenzen. Geschützt sind verfügbare Dateien, noch gültiges ungebundenes Staging, noch wiederherstellbare Papierkorbeinträge und gültige aktive Upload-Leases. Die bestehende Referenz-/Generationsprüfung muss auch bei einem neuen Reservierungs-/Bindungsversuch innerhalb desselben SQL-Schreibzugriffs gelten; eine vorgelagerte JavaScript-Abfrage reicht nicht.
3. Erst bei erfüllten Bedingungen werden die alte Generation irreversibel aus neuen Veröffentlichungen genommen, die neue reservierte Generation angelegt und der Head per CAS auf diese umgestellt. Ein dauerhafter Purgeauftrag erfasst den **alten unveränderlichen Key**. Ein alter Head darf durch den produktiven Rotationsdienst nicht wieder eingesetzt werden. Die neuen Bytes werden unabhängig auf die neue Generation hochgeladen und verifiziert; die alte Verifikation gilt nicht für den neuen Key.
4. Ein getrennter Purge-Executor beansprucht einen Auftrag mit Claim/Generation und führt R2-Delete ausschließlich am gespeicherten alten Key aus. Erfolg mit verlorener Antwort ist durch wiederholtes Delete und anschließende Abwesenheitsprüfung wiederaufnehmbar. Der neue Head wird dabei niemals gelesen, um ein Löschziel abzuleiten. Physische Löschung und deren D1-Quittierung sind getrennte wiederanlaufbare Schritte.
5. Ein abgelaufener Claim beweist nicht, dass sein alter R2-Delete bereits beendet ist. Sicher bleibt das Verfahren dadurch, dass kein späterer Upload denselben alten kanonischen Key wiederverwendet. Späte alte Puts können den alten Key erneut erzeugen; seine generationbezogene Cleanup-Markierung bleibt deshalb erhalten und erneut bearbeitbar. Endgültiges Löschen von Historie oder Nachweisen erfordert einen zusätzlichen begründeten Writer-Quieszenznachweis. Account-weite Löschung bleibt gesonderter Umfang von #94.

Die lokale Route `POST /api/v1/files/generations/rotate` erwartet `{operationId, blobId, expectedGenerationId}`. Servergenerierte Kandidaten gehören nicht zum kanonischen Requesthash. Nur Staging mit dauerhaftem Ablaufbeleg oder gebundene gelöschte Dateien mit vollständig vorhandener, abgelaufener Frist gelten als terminal. NULL-Fristen, alle anderen Referenzen und gültige aktive Leases schützen die alte Generation. Retirement ist irreversibel; der gespeicherte Jobkey stammt aus der alten DB-Generation. Es gibt keinen Scheduler; der physische Executor ist im folgenden Abschnitt beschrieben.

Abnahme 0013: acht eigene native Tests in 8,49 Sekunden, acht unabhängige in 8,37 Sekunden und volle native Suite **82 Tests in 13 Dateien, 46,69 Sekunden**. Geprüft sind auch SQL-NULL-Fristen, konkurrierende Reservierung/Rotation, Restore nach Bytecheck gegen Fristablauf/Retirement, unveränderte Receipts/Slots und unveränderliche Jobidentität.

Erforderliche echte lokale Tests: Reservierung gegen Rotation, Restore gegen Frist/Rotation, Uploadbeginn/-Commit/Recovery gegen alte Generation, zwei gleichzeitige Rotationen und veränderte Operation-Replays. Gemeinsame Blobs dürfen erst rotieren, wenn die **letzte** geschützte Referenz wegfällt. Nach Testrotation müssen alte Receiptbytes und historische Slots unverändert bleiben und neue IDs ausschließlich den neuen Key verwenden. Erst in der Executor-Einheit zusätzlich verlorene Delete-Antwort, D1-Abbruch nach Delete sowie verspätetes altes Delete/Put gegen die neue Generation nachweisen.


## Executor-Vertrag, seit Migration 0014 implementiert

`POST /api/v1/files/generations/cleanup` führt diesen begrenzten Vertrag aus.
Die folgenden Punkte beschreiben den implementierten Ablauf; native Abnahme:
acht gezielte und acht unabhängige Tests sowie vollständige 91er-Cloudsuite
(44,17 Sekunden). CI ist dem jeweiligen Commit zuzuordnen. Eine Bestätigung
belegt nur die gerade beobachtete Abwesenheit, keine endgültige Writer-Quieszenz.

- **Eigener Zustand:** neue Claimtabelle neben dem unveränderlichen Job, Schlüssel `(account, generation)`, monotone `claim_generation`, zufälliger Claimtoken, serverseitige Lease und letzte Abwesenheitsbestätigung. Zustände `pending → claimed → confirmed`; `confirmed` ist nur eine Beobachtung und bleibt erneut beanspruchbar. Historie niemals wegen Leaseende oder einmaliger Abwesenheit entfernen.
- **API:** accountgebundener POST `/api/v1/files/generations/cleanup` mit höchstens zehn eindeutigen `generationIds`; ein begrenzter Durchlauf liefert verarbeitete, bestätigte und übersprungene IDs. Fremde/unbekannte Jobs werden gleich behandelt. Kein Scheduler und kein impliziter Accountpurge.
- **Atomarer Claim:** SQL liest ausschließlich den gespeicherten alten Jobkey und prüft erneut Account/Blob/Generation/Key, `retired`, Head ungleich alter Generation, alle Referenzen terminal und keine gültige aktive Lease. Claim oder Wiederbeanspruchung erhöht die Generation; jede Quittierung/Freigabe verlangt denselben Token und dieselbe Claimgeneration. Neue Claims dürfen nicht durch alte Antworten bestätigt oder zurückgesetzt werden.
- **Ausführung:** ausschließlich diesen alten Key löschen, anschließend dessen Abwesenheit per R2-HEAD bestätigen; kein Key aus einem aktuellen Head ableiten. Vor DB-Quittierung Claimidentität und Fences erneut prüfen. Bei Fehler ohne bestätigte Abwesenheit nur den eigenen Claim freigeben; verlorene Antwort bleibt durch erneutes Claim/Delete/HEAD wiederanlaufbar.
- **Recheckmatrix:** lebende/reservierte Dateien, nicht abgelaufenes Staging, wiederherstellbarer Papierkorb, NULL-Fristen, gültige Leases und nicht retired Generationen blockieren. Irreversibles Retirement und gepinnte Referenzen verhindern neue legitime Veröffentlichungen auf dem alten Key. Ein später alter Put bleibt dennoch möglich und wird durch erneute Bearbeitung desselben retained Jobs entfernt. Diese erneute Bearbeitung beweist keine endgültige Writer-Quieszenz.
- **Native Abnahme:** echtes R2-Delete, danach verlorene Antwort; erfolgreiches Delete/HEAD mit verlorenem DB-ACK; Leasewechsel mit verspätetem alten ACK; PUT nach bereits bestätigter Abwesenheit, auch ohne Writer-finally; Fehler/Timeout bei Delete oder HEAD; fremde Jobs und manipulierte IDs; unveränderte neue Generation samt Downloadbytes. Executor darf nie neue/shared Keys erreichen, alte Receipts ändern oder historische Slots freigeben. Erst nach dieser eigenen Code-/Test-/CI-Abnahme einen Executor als implementiert bezeichnen.
