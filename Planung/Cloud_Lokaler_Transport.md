# Wiederverwendbare lokale Dateitransportgrundlage (#92)

Stand: 07.12.2026. Lokale Implementierung unter `backend/cloud_file_transport.py`; keine Workspace-/Rechnungsbindung, keine Authspeicherung und kein automatischer Sync.

## Schnittstelle und Vertrauensgrenzen

`CloudFileTransport(http)` erwartet einen injizierten HTTP-Port. Dessen `request(method, path, *, headers, body)` liefert einen Response-Contextmanager mit `status`, `headers` und begrenztem `read(size)`. Requestpfade werden ausschließlich aus festen API-Routen und validierten UUIDs gebildet. Der Port ist verantwortlich für den vertrauenswürdigen Anbieter-Origin, die zugehörige Authentifizierung, begrenzte Timeouts, Redirectverbot, Verhinderung ungewollter Proxy-/Credentialweiterleitung und das zuverlässige Schließen der Antworten. Die Klasse kennt weder Cookie noch Zugangsschlüssel oder beliebige Server-URLs.

`FileMetadata` ist ein unveränderlicher validierter Wert für File-ID, Rolle, MIME, Größe und SHA-256. Die bestehenden fünf Rollen und dezimalen Grenzen von 10.000.000 PDF- beziehungsweise 2.000.000 Bildbytes gelten unverändert.

```python
source = describe_source(source_store, "invoice.pdf", file_id=file_id,
                         role="invoice_pdf", mime_type="application/pdf")
client = CloudFileTransport(authenticated_http_port)
receipt = client.upload(source_store, source, operation_id=operation_id,
                        upload_id=upload_id, entity_id=entity_id)
cache_path, identity = client.download(cache_store, source.metadata)
```

File-, Reservierungsoperation- und Upload-ID kommen ausdrücklich vom Aufrufer und werden hier nicht für einen Retry neu erzeugt. Der Aufrufer muss sie samt ausgewähltem Account/Workspace und Manifest später selbst dauerhaft koordinieren (#91/#93). `entity_id=None` reserviert ungebundenes Staging: dessen Uploadquittierung `reserved` bedeutet keine veröffentlichte oder abrufbare Datei. Bei tatsächlicher bestehender Bindung wird `available` erwartet.

## Read-only-Quelle und bestätigter Upload

`describe_source()` öffnet die lokal ausgewählte Datei über den bestehenden `DocumentStore.open_read()`-Pfad, berechnet Größe/SHA-256 in 64-KiB-Leseschritten und liefert `LocalSource` mit ursprünglicher Dateidentität. Metadaten werden vor Dateizugriff geprüft. Symlinkziele sind wie im DocumentStore ausgeschlossen; ein Austausch des gesamten ungepinnten Storeverzeichnisses bleibt dessen bereits dokumentierte Grenze.

Upload öffnet dieselbe Quelle erneut nur lesend, hält den geprüften Handle über Reservierung und PUT und prüft Identität sowie Hash vor dem ersten HTTP-Aufruf nochmals. Der Iterator streamt aus diesem Handle, kontrolliert am Ende Größe, Hash und Identität und setzt erst nach vollständigem Verbrauch sein Abschlussflag. Eine erfolgreiche HTTP-Antwort ohne vollständig verbrauchten Body gilt nicht als Erfolg. Auch nach Transportfehler oder früher Ablehnung wird die Identität geprüft und der Handle geschlossen.

Reservierungsantworten sind auf die eigene Operation/File-ID, Größe, Hash und eine gültige Blob-UUID gebunden. Die Uploadquittierung muss Upload-ID, File-ID, Größe, Hash und den erwarteten Staging-/Verfügbarkeitsstatus bestätigen. Das bestehende Upload-Receipt enthält selbst keine Blob-ID; es wird kein anderes Serverformat erfunden. Die serverseitige unveränderliche File-/Blobbindung bleibt verbindlich. JSON-Antworten sind auf 65.536 Bytes begrenzt; Fehlerantwortkörper werden nicht als Diagnose ausgegeben.

Die Klasse löscht und ersetzt keine lokale Quelle – weder bei abgebrochener Übertragung, Ablehnung, Retry noch Erfolg. Ändert ein anderer Prozess die Quelle, wird dies abgewiesen; fremde Änderungen werden nicht durch ein Zurückschreiben alter Daten rückgängig gemacht. Inhalt/Format werden vor einer erfolgreichen Uploadbestätigung serverseitig geprüft; die Quellenbeschreibung ist keine zusätzliche vollständige PDF-/Bilddekodierung.

## Download und Fehlergrenzen

Ein Download prüft HTTP-Erfolg, MIME, Hash-Header und optionalen Content-Length gegen die bereits authentifiziert ausgewählten Metadaten. Responsebytes gehen stückweise in `receive_file()`: dessen unabhängige Größen-/Hash-/Formatprüfung und SameFS-No-clobber-Veröffentlichung bleiben die lokale Schreibgrenze. Ein vorhandener Cache wird auch bei identischem Retry nicht ersetzt (`FileExistsError`). Ein Cache ist noch keine lokale Rechnungsreferenz.

Unerwartete HTTP-Portfehler einschließlich `ValueError` aus Requestbeginn, Reader oder Contextende werden zu konstantem `FileTransportError("request_failed")` ohne ursprüngliche Exceptionkette. Lokale Inhaltsfehler werden als `invalid_download_content`, Header-/Receiptfehler getrennt und ohne Antwortkörper gemeldet; No-clobber und erkannte Dateiveränderung bleiben unterscheidbar. Ein Fehler beim Schließen der HTTP-Antwort **nach** lokaler Veröffentlichung kann einen bereits vollständig verifizierten Cache hinterlassen. Das ist bei späterer Orchestrierung sicher zu erkennen; es wird dafür kein vorhandenes Dokument gelöscht.

## Nachweise und Reproduktion

```bash
.venv/bin/python -m pytest -q tests/test_cloud_file_transport.py tests/test_file_transfer.py tests/test_document_storage.py
cd cloud/prototype
node scripts/local-download-smoke.mjs
```

Die erste lokale Pythonprüfung besteht mit **100 Tests**: 24 neue Transportfälle plus die 76 vorhandenen Filetransfer-/DocumentStore-Fälle. Geprüft werden unter anderem identische IDs bei Retry, halber Upload mit danach geschlossenem Handle, Stagingstatus, falsche/fehlende Quittierungen, Body-Unterverbrauch, Quellenänderung/Symlink, Hash-/Header-/Größenfehler, begrenzte Antworten sowie konstante Fehler bei HTTP-ValueErrors ohne Credentialdiagnostik. Bereits vorhandene lokale Grenz-, Format-, No-clobber- und Fehlerbereinigungstests bleiben erhalten.

Der erweiterte isolierte Smoke verwendet einen eigenen temporären Worker mit synthetischer D1/R2, Secrets und Account. Python legt eine echte lokale PDF-Quelle an, reserviert und lädt sie über denselben wiederverwendbaren Vertrag hoch. Ein tatsächlicher HTTP-415-Fehlversuch und identische erfolgreiche Retries lassen Quelle, Identität und Bytes unverändert. Anschließend wird in einen zweiten lokalen Store geladen; nach dem tatsächlichen Workerstop liest ein neuer Pythonprozess Quelle und Cache offline. Der Loopback-Testadapter verbietet Redirects und Umgebungsproxys, setzt einen Timeout und erhält Cookie/Fixture ausschließlich über stdin. Es handelt sich nicht um produktiven Cloudbetrieb.

Nachweise dieser Einheit: erster echter Roundtrip-Smoke erfolgreich in 8,519 Sekunden, unabhängig erneut erfolgreich in 8,065 Sekunden; die 100 Python-Tests bestanden unabhängig in 0,23 Sekunden. Das unabhängige Source-/Dokumentationsreview meldete keine offenen Blocker. Die tatsächlichen Smoke-/Review-/CI-Ergebnisse sind beim Abschluss dem geprüften Commit zuzuordnen; ein neuer erfolgreicher CI-Lauf wird hier noch nicht behauptet. Kein Scheduler, kein Accountwechsel, keine automatische Outboxübertragung, kein Import ganzer Datenbanken und keine geänderten Rechnungs-PDF-Namensregeln gehören zu dieser Einheit.
