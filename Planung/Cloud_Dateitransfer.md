# Dateisynchronisierung: inaktive Metadatengrundlage (#92)

Stand: 04.12.2026. **Geprüfte erste Einheit, keine vollständige #92-Abnahme.**
Es gibt noch keinen neuen Upload-/Download-HTTP-Pfad, keinen Byte-Transfer und
keine Änderung der lokalen Desktop-Dateien. Die neuen Domain-/Adaptermodule
sind ausdrücklich nicht in die HTTP-Komposition eingebunden. Der historische
Raw-PDF-Prototyp wird erst zusammen mit sicherem Byteflow und angepassten Tests
abgelöst; er bleibt kein dauerhafter alternativer Uploadweg im fertigen #92.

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
Tatsächlicher Dateityp, Inhalt und Bilddimensionen werden erst an den Bytes
geprüft, bevor ein späterer Transfer etwas als verfügbar veröffentlichen darf.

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

## Transaktion und Status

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
später veröffentlichen; diese spätere Byte-API existiert hier noch nicht.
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

Offen sind der R2-Stream mit tatsächlicher Größen-/Typ-/Hashprüfung,
idempotente Uploadbestätigung und Wiederaufnahme nach Abbruch, verwaiste
Objekte, atomar geprüfte Bindung nach Erstimport, sieben Tage Löschung/Restore,
referenzsicherer Cleanup sowie atomare lokale Downloads mit Prüfsumme und
Schutz vorhandener PDFs. Lokale Dateien dürfen erst nach bestätigtem Upload
als gesichert behandelt und nie durch einen ungeprüften Download ersetzt werden.
Erst diese Folgeeinheiten lösen den bisherigen Raw-Prototyppfad gemeinsam ab.
Keine Cloud-Ressourcen, kostenpflichtigen Dienste oder Deployments wurden aktiviert.

## Geprüfter Ansatz für die nächste Byte-Einheit

Primärquellenprüfung vom 04.12.2026: Die [R2-Worker-API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
unterstützt Create-if-absent über `onlyIf: { etagDoesNotMatch: "*" }`;
eine fehlgeschlagene Vorbedingung liefert `null`, ohne zu speichern.
`put()` akzeptiert Streams mit bekannter Länge. Nach Transformationen kann
`FixedLengthStream` diese Länge erzwingen. Die `sha256`-Option lässt R2 die
empfangenen Bytes gegen den erwarteten Hash prüfen. Eine Copy-/Rename-Methode
ist im Worker-Binding nicht dokumentiert: temporäres Objekt per `get()` lesen
und dessen Stream per bedingtem `put()` zum kanonischen Key übertragen.

Nächster Ablauf: lease-spezifischer zufälliger Tempkey, tatsächliche Größen-/
Hash-/Formatprüfung, kanonisches Objekt ausschließlich create-if-absent,
danach D1-Publikation mit aktuellem Lease-/Generationsvergleich. Bei `null`
das vorhandene Objekt prüfen, niemals blind überschreiben. Ein verspäteter
Worker darf einen gemeinsam genutzten kanonischen Key nicht als lokale
Fehlerbereinigung löschen; dafür braucht es eine eigene Referenz-/Generations-
prüfung. Diese Byte-Einheit ist noch nicht implementiert oder abgenommen.
