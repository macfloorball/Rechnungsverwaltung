# #91 – dauerhafter lokaler Paketplan

Stand: 11.12.2026. Implementierte Teil-Einheit in `backend/import_plan.py`;
keine vollständige Erstlogin- oder Serverfreigabe.

## Enger Vertrag

`prepare_entity_import_plan(snapshot, namespace, destination)` erstellt aus einem ausdrücklich geschlossenen, sidecarfreien Schema-16-Snapshot einen dauerhaften lokalen Entity-Paketplan. Wiederverwendet werden `compile_entity_snapshot` aus `backend/import_snapshot.py` und `describe_container` aus `backend/import_container.py`. `load_verified_plan(path)` öffnet nach einem Neustart ausschließlich einen vollständig veröffentlichten und erneut geprüften Plan; der zurückgegebene Kontext bietet Metadaten und wiederholbares `iter_packets()`.

Keine Accountwahl, Authentifizierung, Netzwerkübertragung, Dateiinventur, Dateipins, Serverpublikation, Baseline, Workspace-Umschaltung oder UI gehören dazu. Logout- und RAM-Fallback-Entscheidungen bleiben offen. Ein lokal vollständig vorbereiteter Plan bedeutet keine serverseitige Importfreigabe.

## Inhalt und Grenzen

Ein neues exklusives Zielverzeichnis enthält einen geschlossenen standalone SQLiteindex, Pakete unter fest abgeleiteten Ordinalnamen und zuletzt den Marker `COMPLETED`. Der Index bindet Formatversion, Quellschema und SHA256 der ursprünglichen Snapshotbytes, den expliziten UUID-Namespace, Codec `ttc-import-v1`, Manifesthash, Entity-/Entry-/Paketanzahl und Gesamtbodybytes. Pro Paket enthält eine Tabelle Ordinal, tatsächliche Länge und SHA256. Kein JSON-Array aller Pakethashes und keine Gesamtpaketliste im RAM: Inserts und Reads erfolgen zeilenweise über den Diskindex.

Alle Zähler sind echte nichtnegative Ganzzahlen innerhalb der JavaScript-safe-integer-Grenze; Überläufe werden abgewiesen. Die bestehenden 8-MiB-Entitygrenze und V1-Metadatengrenzen gelten unverändert, Paketbytes bleiben höchstens 262144. Pfade aus Metadaten erhalten keine Autorität: Indexname und Paketnamen werden ausschließlich vom lokalen Format vorgegeben. Symlinks, fremde Zusatzdateien und SQLite-WAL/SHM/Journal sind kein akzeptierter fertiger Plan.

Entity- und Entry-UUIDs stammen unverändert aus Compiler/Namespace. Ein späterer Uploadkoordinator muss Import-ID und vertrauenswürdigen Account ausdrücklich binden; der Paketplan erfindet keine Accountzuordnung.

## Vorbereitung und atomare Freigabe

1. `mkdir(destination, exist_ok=False)` beansprucht einen neuen Namen exklusiv. Bereits vorhandene leere oder befüllte Ziele werden unverändert abgewiesen. Kein `exists`-Check mit nachfolgendem ersetzendem Directory-Rename.
2. Compiler und Encoder schreiben ausschließlich eigene private temporäre Daten. Alle Pakete werden vollständig konsumiert, begrenzt geschrieben und gehasht; damit laufen auch abschließende Quellidentitätsprüfungen. Quelldatei und Originaldokumente bleiben unverändert.
3. Index committen und schließen, Dateien synchronisieren; tatsächliche Pakete erneut gegen den Index prüfen. Der Marker bindet über SHA256 die exakten geschlossenen Indexbytes und enthält eine kleine strikt versionierte Metadatenstruktur. Eine feste kleine Markergrößengrenze ist eine technische Formatgrenze, keine Importgesamtquote.
4. Marker zuerst vollständig in eigener SameFS-Temporärdatei schreiben und fsyncen, dann atomar per Hardlink ohne Ersetzung als `COMPLETED` veröffentlichen. Direktes Schreiben mit O_EXCL ist allein keine atomare Sichtbarkeit. Verzeichnis-fsync erfolgt soweit von der Plattform unterstützt; keine stärkere plattformübergreifende Stromausfallgarantie behaupten.

Das Zielverzeichnis kann während der Vorbereitung existieren, ist aber ohne gültigen Marker niemals ladbar. Bei Fehler/Crash darf nur eindeutig eigener temporärer Inhalt aufgeräumt werden. Ein unvollständiges beanspruchtes Ziel wird nicht automatisch übernommen, überschrieben oder rekursiv gelöscht. Explizite spätere Recovery solcher Reste ist ein eigener Vertrag.

Ein Fehler nach dem erfolgreichen Marker-Hardlink, beispielsweise beim
anschließenden Verzeichnis-fsync, kann bereits einen vollständigen Plan
hinterlassen. Dann nichts überschreiben oder zurückrollen: `load_verified_plan`
prüft den vorhandenen Stand. Ein solcher Fehler ist keine Bestätigung der
Stromausfalldauerhaftigkeit. Eine gezielte Probe deckt diesen ACK-Verlust ab.

## Neustart und Wiederholung

Der Loader prüft Markerformat, Indexhash, erwartetes Indexschema und strikt begrenzte Metadaten. Anschließend prüft er sequenzielle lückenlose Ordinale, Paketanzahl, feste Namen, Längen und tatsächliche SHA256 zeilenweise. Fehlende, zusätzliche, ausgetauschte oder veränderte Dateien werden abgewiesen. Beim späteren `iter_packets()` werden tatsächliche Bytes erneut an die versiegelten Hashes gebunden; ein Wechsel nach dem Laden darf keine erfolgreichen geänderten Retrybytes liefern.

Der Quellhash ist Provenienz. Ein fertig vorbereiteter Plan benötigt die ursprüngliche Snapshotdatei beim Reload nicht mehr; deren spätere Entfernung verhindert keinen Retry. Der Indexhash versiegelt Manifestmetadaten und gemeinsam vorbereitete Pakethashes. Das ist die Wiederherstellung genau dieser Encoder-Ausgabe, keine neue Fach-/Graphprüfung oder ein zusätzlicher Python-V1-Parser. Eine Person mit vollständiger Schreibkontrolle über Marker und Index bleibt innerhalb der bestehenden lokalen Dateisystem-Vertrauensgrenze.

## Prüffälle für die Implementierung

- Vorbereitung, Schließen und Neustart laden exakt gleiche Metadaten/Pakete; Quelle danach entfernen, Retry bleibt nutzbar.
- Schon vorhandenes leeres und befülltes Ziel sowie konkurrierende Zielanlage bleiben unverändert; niemals Rename-Overwrite.
- Abbruch vor Marker, Schreibfehler und fehlender/teilweiser Marker erzeugen keinen ladbaren Plan; fremde Zielinhalte bleiben erhalten.
- Geändertes/fehlendes Paket, Indexkorruption, falsche Ordinale/Counts und Symlinktausch vor oder nach Loaderöffnung werden erkannt.
- Mehrpaketige Entity über 256 KiB und viele Pakete laufen mit Diskcursor statt Gesamtbuffer; Namespace/Entry-IDs, Manifesthash und Quellbytes bleiben stabil. Bestehende echte Worker-Interop kann die Paketausgabe anschließend zusätzlich prüfen.

## Konkretes Format und lokale Prüfung

`index.sqlite3` enthält exakt `metadata` und `packets`; Schema, Spalten,
Typen, Nullability und Primärschlüssel werden geprüft. Paketnamen sind
`packets/0000000000000000.packet` mit fortlaufenden Ordinalen. `COMPLETED`
enthält dieselbe kleine Metadatenstruktur wie der Index, zusätzlich
`indexSha256`; maximale Markergröße 16384 Bytes. Metafelder:
`planSchema=1`, `snapshotSchema=16`, `codec`, `entryNamespace`, `sourceHash`,
`manifestHash`, `entityCount`, `totalBytes`, `packetCount`, `encodedBytes`.
Ein Entityplan enthält keine zusätzlichen `file`-Entries; `entry_count` ist
gleich `entity_count`.

23 gezielte Paketplantests bestanden in 5,49 s. Die Tests umfassen einen frischen
Python-Prozess ohne Snapshotquelle, unveränderte bestehende Ziele, Marker-/Index-
und Paketkorruption, Schemaabweichungen, begonnene Iteratoren nach Kontextende
sowie Fehler vor und nach Freigabe. Der endgültige Stand bestand unabhängig
53 Tests in 7,69 s: 18 Compiler-, 12 Encoder- und 23 Paketplantests. Source-
und Vertragsreview ohne offene Blocker; Sourcehashes zum Freeze erfasst.
Neue Commit-CI separat abwarten.

Der echte lokale Worker-Smoke bestand in 15,165 s: Compiler, dauerhafter Plan,
erneuter Loaderkontext und sechs Pakete bis zur Container-/Entity-/Graphprüfung
mit Replay. Quelle blieb unverändert, Cloud-Entities und Syncgruppen blieben
leer. Der Fixture enthält auch einen bitgenau verglichenen REAL-Wert.
