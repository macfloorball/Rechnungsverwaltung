# Erste Entity-Payload-Prüfung nach gültigem V1-Container (#91)

Stand: 11.12.2026. **Vertrag einer begrenzten Teilprüfung, keine fachliche Gesamtvalidierung und keine Veröffentlichung.** Logout- und RAM-Fallbackfragen bleiben unbeantwortet; diese Einheit legt dafür keine Defaults fest.

## Tatsächlicher Aufruf und Ergebnis

`POST /api/v1/imports/:importId/validate/entities/v1` erwartet exakt `{expectedRevision}`. Die Quittierung benennt `entityPayloads: "valid"`, `referenceGraph: "not_checked"`, `fileSemantics: "not_checked"` sowie `entityCount` und `unvalidatedFileCount`. Sie bestätigt ausschließlich die deklarierte Entity-Payload-Prüfung, weder den vollständigen Fachgraph noch geprüfte Dateien oder einen fertigen Import.

## Vorbedingung und fehlende Quelle

Ausgangspunkt sind unveränderte Rohpakete mit gültiger V1-Containerintegrität aus Migration 0016: eigener aktiver Import, passende Sessionrevision, Codec und Manifesthash sowie dessen unveränderlicher Descriptor-Spool. Eine frühere Containerquittierung allein reicht nach Abort/Revisionswechsel nicht als aktueller Nachweis.

Der vorhandene Pythonencoder `backend/import_container.py` verpackt ausgewählte Datei-/Bodybytes, erzeugt aber noch **keine fachlichen Entity-Envelope aus einer produktiven SQLite-Sicherung**. Ein bisheriger Integritätssmoke mit einem opaken, als `invoices` markierten Text ist deshalb nicht automatisch für diese neue Fachschemaprüfung gültig. Der lokale Export-/Manifestcompiler, vollständiger Import und tatsächliche UI folgen separat. Testfixtures dürfen das neue Envelope mit synthetischen Daten erzeugen und müssen ihre Prüfgrenze benennen.

## Explizites Entity-Body-Envelope V1

Ein Descriptor mit bekanntem Entitytyp enthält als Body ein UTF-8-JSONobjekt mit exakt diesen Feldern:

```json
{
  "bodySchema": 1,
  "payloadSchema": 1,
  "entityId": "00000000-0000-4000-8000-000000000001",
  "entityType": "invoices",
  "payload": {"row": {}, "references": {}}
}
```

Das Beispiel zeigt nur die Envelopeform; leere `row`-/`references`-Objekte sind kein gültiger Rechnungsdatensatz. `bodySchema` und `payloadSchema` müssen strikt die Zahl 1 sein, keine booleschen Werte oder implizit konvertierten Strings. Der Typ muss exakt zum V1-Descriptortag passen. Die Felder in `payload` folgen dem bestehenden typisierten Schema.

`entityId` ist eine explizite kanonische UUID. Der unabhängige Container-`entryId` wird niemals still als Entity-ID verwendet. Entity-ID-Eindeutigkeit gilt innerhalb des Prüflaufs auch über verschiedene Entitytypen hinweg, entsprechend dem späteren globalen Schlüssel `(account, entityId)`; eine SQL-Uniquegrenze statt eines unbeschränkten RAM-Sets verwenden. Gleiche lokale numerische IDs in verschiedenen Fachtabellen sind dagegen zulässig.

Es werden keine Sync-Operation-ID, Basisversion oder bestätigte Serverrevision erfunden. Der spätere Initialimport-/Baselinevertrag muss solche Zustände ausdrücklich festlegen. Vorhandene lokale IDs und Zahlen werden nicht umgedeutet, gerundet oder still in Strings konvertiert.

## Begrenztes Dekodieren und Validator-Wiederverwendung

Pro Entity-Body gilt zunächst eine **technische JSON-Dekodiergrenze von 8 MiB**. Größere Einträge werden ausdrücklich als technisch nicht unterstützt mit 413 abgewiesen, nie abgeschnitten. Das ist keine neue Account-, PDF- oder Produktimportquote. Die Grenzen für #92-Dateien bleiben unverändert.

Die Grenze bietet rechnerisch Platz für einen großen vorhandenen Profil-/Rechnungseintrag mit einem 2.000.000-Byte-Logo als Hex-BLOB und einer 2.000.000-Byte-Signatur als Base64text (zusammen ungefähr 6,7 MB plus Envelope/Felder), ohne ihn unter die normale 256-KiB-Syncgruppengrenze zu zwingen. Tatsächliche Dekodierung und bestehende Validatoren müssen auch für solche großen Inlinewerte nativ geprüft werden; die reine Größenrechnung belegt noch keine erfolgreiche Verarbeitung. Größere Altbestände oder umfangreichere Snapshots können trotzdem abgewiesen werden; ein späterer Attachment-/Streamingvertrag ist dann erforderlich. Kein unbegrenzter Import wird zugesagt.

Nur der jeweilige geprüfte Entry wird über den vorhandenen paketgebundenen Reader gelesen, gegen seinen Container-Bytehash geprüft und begrenzt dekodiert. Kein Gesamtimport-JSON und kein Array aller Payloads. Danach `entitySchemas` und die bestehende reine `validatePayload()`-Logik wiederverwenden; deren Export ist eine kleine gemeinsame Schnittstellenänderung. **Nicht** `validateGroup()` verwenden: dessen 100-Operations-/256-KiB-Grenzen gehören zum laufenden Sync, nicht zum einzelnen Initialimport-Body.

Dadurch werden unter anderem Felder, Typen, Nullbarkeit, lokale Schlüssel, syntaktische Referenz-UUIDs, Bool-/Enum-/Datums-/Bereichswerte und vorhandene Snapshotobjektregeln geprüft. Die geltenden JavaScript-Safe-Integer-Grenzen bleiben ausdrücklich bestehen; größere historische SQLite-Integer werden technisch abgewiesen und nicht durch Präzisionsverlust verändert.

Historische Snapshotwerte in `payload.row.*.value` bleiben als Strings exakt erhalten. Die Prüfung darf sie lesen/parsen, aber nicht neu serialisiert speichern oder normalisieren. Die Rohbodybytes bleiben ausschließlich in den unveränderlichen Importpaketen. Ein Ergebnisnachweis darf einen bis zu 8-MiB-Body nicht als eine große D1-Zeile speichern; persistiert werden nur Hash-/Offset-/Schema-/Entity-Identitätsnachweise.

Die neue Body-Parsergrenze weist mehrdeutige doppelte äußere Objektschlüssel ausdrücklich ab: Ein begrenzter Scanner läuft **vor** `JSON.parse()` über den bereits strikt UTF-8-dekodierten Text, prüft die strukturellen Objekte, überspringt Stringwerte/Escapes und vergleicht **dekodierte** Schlüssel innerhalb jedes Objekts. So gelten etwa `entityId` und eine gleichbedeutende Unicode-Escape-Schreibweise als derselbe Schlüssel. Der endgültig vereinbarte Ressourcenvertrag begrenzt die Struktur auf Tiefe 32, höchstens 256 Mitglieder pro Objekt beziehungsweise Array, 1024 Zeichen je Schlüssel-Token und global 4096 Werte pro Scannerlauf. Überschreitungen ergeben 413. Diese technischen Grenzen gehören zum Decoder und sind keine neue Datenimportquote.

Historische Snapshot-JSONtexte innerhalb eines Stringwerts werden vom äußeren Scanner **nicht** als eigene strukturelle Objekte interpretiert. Vor der bestehenden Snapshot-Objektprüfung erhalten diese Textwerte einen eigenen Ressourcencheck mit denselben Tiefen-/Container-/Schlüsselgrenzen. Das Budget von 4096 Werten gilt gemeinsam für äußeren Body und beide bekannten Snapshottexte. Dabei bleiben doppelte **historische innere** Schlüssel zulässig; sie werden nicht wie mehrdeutige äußere Envelope-/Payloadschlüssel behandelt. Vorhandene Stringbytes/-werte werden weder kanonisiert noch neu serialisiert. So bleibt die Vertrauensgrenze zwischen äußerer Struktur und unverändertem historischem Snapshottext ausdrücklich erhalten.

## Scope und Ergebnisbindung

`file`-Entries werden weiterhin nur als bereits containerintegritätsgeprüfte Rohbytes erkannt und **nicht fachlich oder als #92-Datei geprüft/gepinnt**. Das Receipt benennt den begrenzten Umfang durch `entityPayloads: "valid"`, `referenceGraph: "not_checked"`, `fileSemantics: "not_checked"` und `unvalidatedFileCount`. Ein Gesamtresultat „Import fachlich gültig“ ist unzulässig.

Noch offen bleiben insbesondere Existenz und Zieltyp aller Graphreferenzen, Übereinstimmung lokaler Fremdschlüssel mit den referenzierten UUIDs, profilübergreifende Konsistenz, vollständige Rechnungsgruppen, Nummernkreiskollisionen, Dateimanifest-/Pinbindung, atomare Veröffentlichung, Baseline und UI. Eine syntaktisch korrekte Referenz ist kein aufgelöster Graph.

Der Prüflauf und seine gespeicherte Quittierung binden Account, Import-ID, Codec, unveränderten Container-Manifesthash, Containerprüfversuch, Sessionrevision und Entity-Body-/Payloadschema. Erst ein abschließender SQL-CAS auf weiterhin aktiver Session mit derselben Revision darf das begrenzte Ergebnis bestätigen. Nach Abort/Revisionswechsel kein aktuelles positives Ergebnis aus einem alten Ledger liefern. Fehlercleanup betrifft nur eigene unbestätigte Prüfnachweise; fremde/fertige Runs, Pakete, Containerquittierungen und Fachdaten bleiben unverändert.

## Gezielte Abnahme dieser Einheit

- Gültige synthetische Payloads mit absichtlich verschiedener Entry-/Entity-ID; lokale gleiche Zahlen-IDs in verschiedenen Tabellen zulassen.
- Body-/Payloadversion strikt, Typabweichung, fehlende/zusätzliche Felder, ungültige Skalare/Datumswerte/Referenzsyntax und Snapshotobjekte abweisen. Doppelte äußere Objektschlüssel einschließlich Unicode-Escape-Alias erkennen; Scanner vor `JSON.parse()` und alle Ressourcenlimits prüfen. Als String gespeicherte historische Snapshotinhalte gesondert ressourcenbegrenzen, aber ihre doppelten inneren Schlüssel weiterhin zulassen und den Text nicht verändern.
- Entity-ID-Duplikate auch quer über Tabellen per rungebundener SQL-Uniqueprüfung abweisen; keine Kollision mit fremden oder älteren Runs.
- Entity-Body über 256 KiB innerhalb der 8-MiB-Grenze tatsächlich prüfen; jenseits der technischen Grenze 413 ohne Trunkierung oder positive Quittierung. Große BLOB-/Snapshotwerte nach Prüfung unverändert lassen.
- Fileentries ausdrücklich ungeprüft zählen; keine Graphprüfung, Readiness, Entities, Syncgruppen, Dateipins oder Veröffentlichung erzeugen.
- Container-/Bodyhashbindung, beschädigte gespeicherte Bytes, Fremdkonten, Replays, eigene Cleanupgrenze und Abort-/Revisionsrennen mit echten lokalen Bindings prüfen.

Die Liste ist der Abnahmeumfang, keine Behauptung bereits ausgeführter Einzeltests. Source-Review und tatsächliche gezielte/vollständige Prüfergebnisse müssen anschließend dem geprüften Commit zugeordnet werden. Diese Teilprüfung schließt #91 nicht ab.

## Tatsächliche Prüfung am 11.12.2026

Der endgültige gehärtete Source bestand acht gezielte native Tests in 13,23 s
und unabhängig erneut in 13,05 s. Enthalten sind sämtliche Entitytypen,
große Inlinewerte, historische doppelte Snapshot-Schlüssel, äußere
Unicode-Schlüsselaliase, gemeinsame Strukturgrenzen, Replays und Abbruchrennen.
Der Source-/SQL-Review meldete keine Blocker. Die vollständige native Suite
bestand unabhängig mit 116 Tests in 17 Dateien (68,08 s). Neue commitbezogene
CI wird separat erfasst; frühere Läufe gelten nicht als Nachweis für diese
Änderungen.
