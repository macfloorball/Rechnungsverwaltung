# Objektgenerationen – lokaler Umsetzungsrahmen für Issue #92

Stand: 07.12.2026. Beschreibt die erste, lokal umgesetzte Generationsgrundlage und deren noch abzuschließende Abnahme. **Keine produktive Rotation, kein physischer Purge, kein R2-Delete-Endpunkt.** Die Anbieterentscheidung bleibt offen.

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

Die vollständige Cloud-Suite sowie der vorhandene echte Worker→Python→Offlinecache-Smoke müssen anschließend mit dem tatsächlich zu integrierenden Stand laufen. Ein älterer erfolgreicher CI-Lauf deckt neue Generationsänderungen nicht ab. Diese Planungsdatei nennt bewusst keine noch nicht abschließend bestätigten Gesamttestzahlen.

## Getrennte Folgeeinheit: Rotation und physische Bereinigung

Erst nach dieser Abnahme kann ein kontrollierter Rotationsdienst ergänzt werden. Er benötigt einen transaktionalen Head-CAS, Referenzprüfung gegen lebende und wiederherstellbare Assets, Upload-/Restore-/Recovery-Ausschluss sowie dauerhafte generationbezogene Purgeaufträge. Ein neuer Key muss pro neuer physischer Generation entstehen; alte Keys dürfen nach Löschung nicht wiederverwendet werden.

R2-Delete hat im aktuellen Binding kein Lease-CAS. Deshalb darf ein verspäteter Delete ausschließlich einen alten generationsgebundenen Key erreichen, niemals einen späteren Head. Ein Late-Put auf einen alten Key benötigt wiederholbare Orphanbereinigung; einmalige Abwesenheit und Leaseende beweisen keine endgültige Writer-Quieszenz. Historische Rollenplätze und Idempotenzbelege müssen auch nach physischer Bereinigung erhalten bleiben. Vollständige Account-Löschung einschließlich geschützter Ledger ist gesondert in #94 zu lösen.

Weitere Details stehen in [Cloud_Dateibereinigung.md](Cloud_Dateibereinigung.md). Diese Grundlage aktiviert keine Cloudressourcen, kostenpflichtigen Dienste oder automatischen Scheduler und schließt Issue #92 noch nicht ab.
