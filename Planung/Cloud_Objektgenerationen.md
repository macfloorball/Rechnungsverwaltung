# Objektgenerationen – lokaler Umsetzungsrahmen für Issue #92

Stand: 07.12.2026. Beschreibt die erste, lokal implementierte und geprüfte Generationsgrundlage (Migration 0011). **Keine produktive Rotation, kein physischer Purge, kein R2-Delete-Endpunkt.** Die Anbieterentscheidung bleibt offen.

## Identität und unveränderliche Bindung

`cloud_file_blobs` behält seine stabile Identität und die Eindeutigkeit `(account_id, sha256, size)`. Davon getrennt verwaltet `cloud_file_generations` die physische Instanz: Account, Blob, Generations-ID, zufälliger privater Objekt-Key, Status und Verifikationszeit. Eine Generation und ihr Key dürfen nach Erstellung nicht umgebogen oder gewöhnlich entfernt werden.

Der Head ist `cloud_file_blobs.current_generation_id`. Ein SQL-Guard prüft denselben Account/Blob und einen akzeptierten Generationszustand. Die Anwendung setzt den Head in dieser ersten Einheit ausschließlich bei Initialanlage eines neuen Blobs. Es gibt keine öffentliche Route und keine Operator-/Nutzerrolle zur Rotation eines bestehenden Heads. Privilegierte SQL-Testfixtures dürfen ihn gezielt wechseln, um die Isolation nachzuweisen. **Der Guard ist noch kein vollständiges produktives Rotations-/Purge-Protokoll.**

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

Erst nach dieser Abnahme kann ein kontrollierter Rotationsdienst ergänzt werden. Er benötigt einen transaktionalen Head-CAS, Referenzprüfung gegen lebende und wiederherstellbare Assets, Upload-/Restore-/Recovery-Ausschluss sowie dauerhafte generationbezogene Purgeaufträge. Ein neuer Key muss pro neuer physischer Generation entstehen; alte Keys dürfen nach Löschung nicht wiederverwendet werden.

R2-Delete hat im aktuellen Binding kein Lease-CAS. Deshalb darf ein verspäteter Delete ausschließlich einen alten generationsgebundenen Key erreichen, niemals einen späteren Head. Ein Late-Put auf einen alten Key benötigt wiederholbare Orphanbereinigung; einmalige Abwesenheit und Leaseende beweisen keine endgültige Writer-Quieszenz. Historische Rollenplätze und Idempotenzbelege müssen auch nach physischer Bereinigung erhalten bleiben. Vollständige Account-Löschung einschließlich geschützter Ledger ist gesondert in #94 zu lösen.

Weitere Details stehen in [Cloud_Dateibereinigung.md](Cloud_Dateibereinigung.md). Diese Grundlage aktiviert keine Cloudressourcen, kostenpflichtigen Dienste oder automatischen Scheduler und schließt Issue #92 noch nicht ab.


## Konkreter Folgeplan: transaktionale Rotation und generationbezogener Purge

**Noch nicht implementiert.** Der vorhandene Head-Guard prüft gültige Zielgenerationen; er ersetzt keine Referenz-/Fristprüfung, keinen erwarteten Head und keinen vollständigen Rotations-CAS. Eine separate Headtabelle ist für diesen Folgeplan nicht erforderlich.

1. Ein persistenter Übergangsauftrag bindet Account, eindeutige Operation, erwartete alte Head-/Generations-ID, neue zufällige Generations-ID und neuen zufälligen Key. Hash/Größe des stabilen Blobs bleiben unverändert. Identische Operation liefert denselben Beleg, abweichende Wiederholung schlägt fehl. Object-Keys stammen ausschließlich aus dem Server; bestehende Assets oder Upload-IDs werden nicht umgebogen.
2. Die Vorbereitung läuft in einem D1-Batch beziehungsweise einer Trigger-gesteuerten atomaren Transaktion. Sie prüft aktiven Account, unveränderten erwarteten Head, zulässigen Zustand der alten Generation sowie das Fehlen aller geschützten Referenzen. Geschützt sind verfügbare Dateien, noch gültiges ungebundenes Staging, noch wiederherstellbare Papierkorbeinträge und gültige aktive Upload-Leases. Die bestehende Referenz-/Generationsprüfung muss auch bei einem neuen Reservierungs-/Bindungsversuch innerhalb desselben SQL-Schreibzugriffs gelten; eine vorgelagerte JavaScript-Abfrage reicht nicht.
3. Erst bei erfüllten Bedingungen werden die alte Generation irreversibel aus neuen Veröffentlichungen genommen, die neue reservierte Generation angelegt und der Head per CAS auf diese umgestellt. Ein dauerhafter Purgeauftrag erfasst den **alten unveränderlichen Key**. Ein alter Head darf durch den produktiven Rotationsdienst nicht wieder eingesetzt werden. Die neuen Bytes werden unabhängig auf die neue Generation hochgeladen und verifiziert; die alte Verifikation gilt nicht für den neuen Key.
4. Ein getrennter Purge-Executor beansprucht einen Auftrag mit Claim/Generation und führt R2-Delete ausschließlich am gespeicherten alten Key aus. Erfolg mit verlorener Antwort ist durch wiederholtes Delete und anschließende Abwesenheitsprüfung wiederaufnehmbar. Der neue Head wird dabei niemals gelesen, um ein Löschziel abzuleiten. Physische Löschung und deren D1-Quittierung sind getrennte wiederanlaufbare Schritte.
5. Ein abgelaufener Claim beweist nicht, dass sein alter R2-Delete bereits beendet ist. Sicher bleibt das Verfahren dadurch, dass kein späterer Upload denselben alten kanonischen Key wiederverwendet. Späte alte Puts können den alten Key erneut erzeugen; seine generationbezogene Cleanup-Markierung bleibt deshalb erhalten und erneut bearbeitbar. Endgültiges Löschen von Historie oder Nachweisen erfordert einen zusätzlichen begründeten Writer-Quieszenznachweis. Account-weite Löschung bleibt gesonderter Umfang von #94.

Als nächste eng abgrenzbare Einheit zunächst nur **Rotationsvorbereitung samt persistiertem Auftrag und atomarem Headwechsel ohne R2-Delete** entwickeln. Sie ist nützlich, sobald echte terminale Referenz-/Fristprüfungen vorhanden sind und neue Reservierungen auf die neue Generation geroutet werden. Ein bloßer ungenutzter Claim ohne ausführbaren Übergang genügt nicht. Der physische Executor folgt als eigene reviewbare Änderung; kein automatischer Scheduler und keine neuen Cloudressourcen gehören implizit dazu.

Erforderliche echte lokale Tests: Reservierung gegen Rotation, Restore gegen Frist/Rotation, Uploadbeginn/-Commit/Recovery gegen alte Generation, zwei gleichzeitige Rotationen und veränderte Operation-Replays. Gemeinsame Blobs dürfen erst rotieren, wenn die **letzte** geschützte Referenz wegfällt. Nach Testrotation müssen alte Receiptbytes und historische Slots unverändert bleiben und neue IDs ausschließlich den neuen Key verwenden. Erst in der Executor-Einheit zusätzlich verlorene Delete-Antwort, D1-Abbruch nach Delete sowie verspätetes altes Delete/Put gegen die neue Generation nachweisen.
