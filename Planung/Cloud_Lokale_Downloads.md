# Lokale Downloadprimitive – Teil von Issue #92

Stand: 06.12.2026. Diese Einheit empfängt bereits ausgewählte Downloadbytes ohne HTTP-Client, Anbieterzugang oder Benutzeroberfläche. Sie stellt keine vollständige Synchronisierung und keinen Abschluss von #92 dar.

## Vertrag

`backend.file_transfer.receive_file(store, chunks, *, file_id, role, mime_type, expected_size, expected_sha256)` erhält einen vertrauenswürdig ausgewählten `DocumentStore` und ein Iterable von `bytes`. `file_id` ist eine UUID oder deren kanonische kleingeschriebene Darstellung (RFC-4122-Variante, Version 1–8). Erwartete Größe und SHA-256 müssen aus bereits authentifiziert zugeordneten Metadaten stammen; die Funktion selbst authentifiziert weder Server noch Account.

Der lokale Name entsteht ausschließlich als `cloud-<UUID>.<pdf|png|jpg>`. Serverpfade, Object-Keys und vorgeschlagene Downloadnamen werden nicht angenommen. Folgende Rollen gelten:

| Rolle | MIME | Maximale komprimierte Dateigröße |
| --- | --- | --- |
| `invoice_pdf` | `application/pdf` | 10.000.000 Bytes |
| `profile_logo`, `invoice_logo_snapshot` | `image/png`, `image/jpeg` | 2.000.000 Bytes |
| `profile_signature`, `invoice_signature` | `image/png` | 2.000.000 Bytes |

Ungültige Metadaten werden vor Verbrauch des Iterators und vor Anlage des Dokumentenverzeichnisses abgewiesen. Die tatsächliche Größe muss exakt übereinstimmen, der Hash muss eine kleingeschriebene SHA-256-Hexdarstellung mit 64 Zeichen sein. Unter-/Übergröße, falscher Hash, ungültige Chunktypen und Iteratorfehler verhindern Veröffentlichung.

## Formatprüfung und Speicher

PDFs werden direkt in eine private Stagingdatei geschrieben. Im eigenen Arbeitsspeicher bleiben nur SHA-256-Zustand, acht Kopfbytes und höchstens 1024 Endbytes zusätzlich zum vom Aufrufer gelieferten Chunk. Der Kopf muss `%PDF-1.x` oder `%PDF-2.x` enthalten; das letzte Fenster muss mit `%%EOF` und optionalem Whitespace enden. Dies ist ausdrücklich nur Formatplausibilisierung: keine vollständige PDF-Strukturprüfung, Signaturprüfung oder Malwareprüfung. Inhalte werden weder geöffnet noch ausgeführt.

Bilder werden zusätzlich bis maximal 2.000.000 komprimierte Bytes gepuffert. Pillow prüft tatsächliches Format, Integrität und Dekodierbarkeit; Maße sind auf 4000 × 4000 und 16.000.000 Pixel begrenzt, entsprechend der bestehenden Unterschriftenregel. PNG-IEND beziehungsweise JPEG-EOI müssen am Dateiende stehen. Dekompressionswarnungen werden als Fehler behandelt. Die dekomprimierte Bilddarstellung kann mehr Speicher als die komprimierte Datei benötigen. Es wird keine FastAPI-App importiert.

## Veröffentlichung und Grenzen

Die öffentliche `DocumentStore.write_new_with_identity(name, callback)` verwendet den bereits bestehenden lokalen Schreibpfad: privates temporäres Unterverzeichnis auf demselben Dateisystem, Schreiben/Validierung, Flush, Datei-fsync, Schließen, unter POSIX Dateimodus 0600 und atomarer No-clobber-Hardlink. Unter Windows gelten die bestehenden Zugriffsrechte der Ablage; `chmod` ist dort kein Nachweis einer privaten ACL. Das Stagingverzeichnis wird bei Erfolg und Fehler entfernt. Es gibt keinen Replace-/Overwrite-Fallback. Unterstützt das Dateisystem Hardlinks nicht, schlägt die Veröffentlichung sicher fehl.

Die Methode liefert lokalen Pfad und `DocumentIdentity` zur späteren konditionalen Rücknahme beziehungsweise Datenbankbindung. Ein vorhandenes Ziel – auch mit identischen Bytes – führt zu `FileExistsError`. Wiederholungen benötigen deshalb später einen getrennten sicheren Abgleich; diese primitive Funktion löscht oder ersetzt keine bestehende Datei. Auch zwischen Vorprüfung und Veröffentlichung entstandene Ziele oder Zielsymlinks werden nicht überschrieben.

Der vom Aufrufer gewählte Store ist die lokale Vertrauensgrenze. Ein vollständiger Austausch seines Verzeichnispfads während der Operation wird durch den bestehenden pfadbasierten DocumentStore nicht ausgeschlossen. Datenbank-/Workspace-Bindung, Crash-Recovery nach erfolgter Dateiveröffentlichung, erneute Abrechnungssnapshots und das Umschalten einer vorhandenen Rechnungsreferenz sind hier absichtlich nicht implementiert. Die später aufrufende Orchestrierung muss diese Schritte ausdrücklich koordinieren und darf alte PDFs erst nach erfolgreicher Bindung behandeln. Bei Stromausfall gelten die bestehenden Grenzen des DocumentStore; es wird keine zusätzliche Verzeichnis-fsync-Garantie behauptet.

## Nachweis

```bash
.venv/bin/python -m pytest -q tests/test_file_transfer.py tests/test_document_storage.py
```

Synthetische Daten unter pytest-Tempverzeichnissen prüfen gültige Dateien und Identität, Byte-Chunks und Header-/Endmarkergrenzen, Metadatenvalidierung, echte 10-MB-PDF- und 2-MB-PNG-Grenzen, beschädigte Bilder, falsche Größe/Hash, Iteratorabbruch, vorhandene Dateien, Symlinks, konkurrierende Zielanlage sowie injizierte fsync-/Linkfehler. Vorhandene Dokumente bleiben bytegleich; Stagingreste werden entfernt. Es werden keine produktiven Daten verwendet.
