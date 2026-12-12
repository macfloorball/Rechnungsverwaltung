# Begrenzte Graphprüfung für #91: UUIDs, lokale Schlüssel und Profilgrenzen

Stand: 11.12.2026. **Vertrag der nächsten Teilprüfung, keine vollständige Restore-/Fachvalidierung und keine Veröffentlichung.** Grundlage sind die unveränderten V1-Pakete und der aktuell gültige Entity-Payload-Nachweis. Dateisemantik, Dateipins, Baseline, UI sowie die offenen Logout-/RAM-Entscheidungen bleiben getrennt.

## Aufruf und Nachweiskette

`POST /api/v1/imports/:importId/validate/graph/v1` erwartet exakt `{expectedRevision}`. Account und Importkontext stammen aus der validierten Session. Vorbedingung: eigener aktiver Import mit derselben Revision und Manifestbindung sowie gültiger Container- und Entity-Payload-Prüfung.

Die Graphquittierung bindet Account, Import-ID, Codec, Sessionrevision, Manifesthash, Containerprüfversuch, Entity-Prüflauf und Graphschemaversion. Sie bestätigt `referenceGraph: "valid"`, belässt `fileSemantics: "not_checked"` und enthält keinen Publish-/Readyübergang. Ein gültiger Graph ist kein Nachweis aller SQLite- oder geschäftlichen Constraints.

## Bounded Wiederverwendung und neuer SQL-Spool

Den vorhandenen paketgebundenen Reader und den gemeinsamen Entity-Bodydecoder einschließlich Hash-, 8-MiB-, Scanner- und Schema-Prüfung wiederverwenden. Bodies nach Containerreihenfolge begrenzt lesen; niemals alle Datensätze im RAM halten. Die erneut dekodierte Entity-ID und der Typ müssen zum gespeicherten Entity-Nachweis desselben Entry passen. Ein `entryId` wird nicht zur Entity-ID umgedeutet.

Pro zufälligem Graphprüflauf nur kleine strukturierte Knoten-/Kanteninformationen in D1 ablegen: Entry-/Entity-ID, Entitytyp, kanonischer lokaler Schlüssel, gegebenenfalls lokaler `id`-Wert, Profil-UUID und Referenzen mit Quellfeld, erwartetem Zieltyp, Ziel-UUID und erwartetem numerischem Zielschlüssel. Keine großen Payload-/Snapshot-/BLOBkopien in D1-Zeilen und kein unbeschränkt wachsender JavaScript-Graph oder UUID-Set.

Ziele ausschließlich im **selben Account, Import und Graphprüflauf** auflösen. Weder vorhandene `cloud_entities` noch fremde, ältere oder erfolglos geprüfte Importsessions dürfen fehlende Knoten ergänzen. Vorwärtsreferenzen sind zulässig; Auflösung erst nach vollständigem Spooling, unabhängig von Entryreihenfolge.

## Lokale Primärschlüssel

Die Schlüssel entsprechen `backend/sync_journal.py::ENTITY_KEYS`:

| Entitytyp | Lokaler Schlüssel |
| --- | --- |
| `organizations`, `activity_types`, `weekly_plan`, `trainings`, `invoices`, `invoice_items` | `[id]` |
| `weekly_plan_months` | `[organization_id, month_start]` |
| `invoice_counters` | `[organization_id, year]` |
| `invoice_number_retired` | `[organization_id, year, serial]` |
| `invoice_number_legacy_floors` | `[organization_id]` |

Der Schlüssel wird als eindeutiges strukturiertes JSON-Tupel aus bereits typgeprüften Werten gespeichert, nicht als mehrdeutige zusammengeklebte Zeichenkette. SQL-Unique gilt auf `(Account, Import, Run, Entitytyp, lokaler Schlüssel)`.

Gleiche numerische IDs in verschiedenen Tabellen sind normal und zulässig. Zwei verschiedene Entity-UUIDs mit demselben lokalen Schlüssel in derselben Tabelle müssen dagegen abgewiesen werden, auch bei zusammengesetzten Schlüsseln. Die bereits bestehende globale Entity-ID-Eindeutigkeit innerhalb des Imports bleibt erhalten. Keine Umnummerierung, Rundung oder automatische Schlüsselreparatur.

## UUID-Referenzen und numerische Fremdschlüssel

Zieltypen aus `entitySchemas[entityType].references` ableiten. Jede nicht-null Referenz verlangt gleichzeitig:

1. Ziel-UUID existiert im aktuellen Graphprüflauf.
2. Zieltyp stimmt mit dem Quellfeldvertrag überein.
3. Der lokale numerische Fremdschlüssel im Quell-Payload entspricht exakt dem lokalen `id`-Wert des referenzierten Zielknotens.

Eine beliebige vorhandene UUID allein genügt nicht. Ein Quellfeld mit lokaler Tätigkeit 17 darf nicht auf die gültige UUID einer Tätigkeit mit lokalem `id=18` zeigen. Vorhandene Payload-Prüfung garantiert zunächst nur skalare Typen und die syntaktische UUID-/NULL-Konsistenz; die Graphstufe prüft die tatsächliche Beziehung. Zulässige NULL-Beziehungen erzeugen keine Pflichtkante und dürfen nicht nachträglich als beschädigte Daten bewertet werden.

## Profilgrenzen und historische Bestände

`organizations` ist der Profilanker: seine eigene Entity-UUID bestimmt das Profil. Andere Fachtabellen erhalten ihre Profil-UUID aus der geprüften `organization_id`-Referenz. Dabei muss auch der lokale Organisationsschlüssel zum referenzierten Profil passen.

Die Beziehungen aus `backend/database.py::PROFILE_RELATIONSHIPS` müssen innerhalb derselben Profil-UUID bleiben: Wochenplan→Tätigkeit, Training→Tätigkeit/Wochenplan, Rechnungsposition→Rechnung/Training. Die `organization_id`-Kante selbst muss zum Organisationsziel führen. Nur gleiche numerische Profilwerte zu vergleichen reicht ohne UUID-Auflösung nicht.

Ein archiviertes Profil ist kein grundsätzlich unzulässiges Graphziel. `validate_profile_relationships()` überprüft vorhandene archivierte Daten ebenfalls; es verlangt keinen Schreibzugriff auf sie. Historische Rechnungspositionen können nach Profilarchivierung eine zulässige `training_id=NULL` besitzen. Solche Archive müssen unverändert prüfbar bleiben. Die späteren SQLite-Schreib-/Archivtrigger beim tatsächlichen Restore sind ein eigener Integrationsschritt, keine Begründung, gültige historische Referenzen hier abzulehnen.

## Abschluss, Idempotenz und Fehlergrenze

Nach vollständigem Spooling mittels SQL-Joins/Anti-Joins alle Kanten auflösen und lokale Schlüssel-/Profilkonsistenz prüfen. Erst ein abschließender SQL-CAS auf weiterhin aktive Session, unveränderte Revision und dieselben Container-/Entity-Prüfnachweise darf den Graphnachweis speichern. Identische Wiederholung liefert ihren gespeicherten Beleg; Abort oder abweichende Nachweiskette darf keinen alten aktuellen Erfolg zurückgeben.

Unbestätigte Spooldaten ausschließlich dem eigenen Run zugeordnet bereinigen. Gespeicherte Container-/Entity-/Graphquittierungen, Pakete, fremde Runs und Fachdaten nicht überschreiben oder pauschal löschen. Ein erfolgreicher Graphcheck erzeugt keine normalen Syncgruppen, Entities oder verfügbaren Dateien.

## Konkrete native Tests

- Vollständiger synthetischer Profil-/Tätigkeits-/Wochenplan-/Trainings-/Rechnungsgraph in absichtlich anderer Reihenfolge; Vorwärtsreferenzen funktionieren.
- Gleiche lokale IDs quer über Tabellen zulässig; doppelte lokale Schlüssel pro Tabelle und je zusammengesetztem Schlüssel abweisen. Identische Schlüssel anderer Accounts/Runs dürfen nicht kollidieren.
- Fehlende Ziel-UUID, falscher Zieltyp und richtige UUID mit falscher lokaler numerischer FK jeweils getrennt abweisen.
- Zwei Profile: scheinbar gültige Knoten/UUIDs mit profilübergreifender Wochenplan-/Training-/Rechnungspositionkante abweisen; auch lokale Organisations-ID gegen Profil-UUID prüfen.
- Archivierter Profilanker, historische Rechnung und NULL-Trainingsbezug zulässig und unverändert. Keine automatische Löschung, Umnummerierung oder Snapshotänderung.
- Fremde/alte Runs dürfen keine Zielknoten liefern; Entity-/Containerhashbindung, Snapshot-/BLOB-Unverändertheit sowie Fileentries weiterhin ungeprüft nachweisen.
- Aktuelle Proofkette, identische Replays, parallele Graphprüfungen, eigener Cleanup sowie Abort-/Revisionsrennen; keine Veröffentlichung oder Readyzustände.

Nicht Teil dieser begrenzten Abnahme sind zusätzliche Geschäfts-Unique-Constraints (beispielsweise Tätigkeitsname je Profil und Vorschauperiode), vollständige Rechnungsbetrags-/Nummernkreisvalidierung, PDF-Namens-/Case-Kollisionen, Dateireferenzen und tatsächlicher SQLite-Restore. `referenceGraph: valid` darf diese Prüfungen nicht implizit als erledigt darstellen.

## Tatsächliche Prüfung

Am 11.12.2026 bestand die gezielte native Graphsuite mit 16 Fällen in 11,14 s.
Der erste kombinierte Lauf erkannte eine falsche HTTP-Statusklassifikation bei
einem absichtlich veralteten Prüfnachweis. Ausschließlich das Fehlermapping
wurde korrigiert; die ablehnenden SQL-Guards blieben unverändert. Source- und
SQL-Review meldeten keine Blocker. Unabhängig bestanden dieselben 16 Fälle in
11,66 s sowie die vollständige Cloudsuite mit 132 Tests in 18 Dateien (72,15 s).
Die Sourcehashes blieben während der unabhängigen Läufe unverändert. Neue
Commit-CI ist separat nachzuweisen.
