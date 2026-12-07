# Abnahmeumfang von #92 und Abgrenzung zu Folge-Issues

Stand: 07.12.2026. Abgleich der aktuellen Issues [#92](https://github.com/macfloorball/Rechnungsverwaltung/issues/92), [#91](https://github.com/macfloorball/Rechnungsverwaltung/issues/91) und [#93](https://github.com/macfloorball/Rechnungsverwaltung/issues/93) mit den vorhandenen lokalen Nachweisen. **Prüfcheckliste, keine vorweggenommene Issue-Abnahme.**

Der Nutzer hat #92 ausdrücklich vor #91 eingeordnet. Zunächst wird vollständig lokal entwickelt; Anbieterwahl und echter Cloudbetrieb folgen später. Deshalb muss #92 eine benutzbare, getestete Dateitransfergrundlage liefern, aber noch keinen vollständigen Erstlogin oder automatisch laufenden Desktop-Sync. Der lokale R2-/D1-/Worker-Nachweis ersetzt keine spätere Freigabe des Produktionsanbieters oder dessen Kosten-/Datenschutzprüfung.

## Bereits vorhandene lokale Bausteine

Die bisherige Arbeit belegt private accountgebundene Datei-IDs und Rollen, Reservierung/Deduplizierung, tatsächliche Byte-/Hash-/Formatprüfung, Upload-Leases, unveränderliche Objektgenerationen, gepinnte Downloads, Upload-Recovery und dauerhafte Temp-Cleanup-Historie. Papierkorb/Restore mit sieben Tagen, geprüfte Stagingbindung und getrennte Staging-Ablaufmarkierung sind ebenfalls lokale Teil-Einheiten. Neue Restore-Veröffentlichung prüft die tatsächlichen gepinnten Bytes erneut.

Die Python-Primitive empfängt Bytes atomar ohne Überschreiben. Der echte lokale Worker→Python→Offlinecache-Smoke weist Download, identischen No-clobber-Retry, Hash/Dateiidentität und unveränderte vorhandene lokale PDF nach. Er bindet die Cachedatei ausdrücklich keiner lokalen Rechnung zu. Rotationsvorbereitung und physischer Purge sind getrennte Abnahmestufen; ein gespeicherter Purgeauftrag beweist keine bereits ausgeführte Bereinigung.

### Konkrete Zuordnung bereits vorhandener Nachweise

| Anforderung/Rolle | Vorhandener tatsächlicher Nachweis | Verbleibende Grenze |
| --- | --- | --- |
| PDF privat übertragen und herunterladen | `cloud/prototype/test/file-transfers.test.js`: idempotenter Upload, accountgebundener Download, Hash-/Größen-/Typfehler, echte 10.000.000-Byte-Grenze | Wiederverwendbarer Uploadclient und echter Pythonquellen-Roundtrip inzwischen separat belegt |
| Profil-Logo | Derselbe Cloudtest prüft echte PNG-/JPEG-/Adam7-Bytes; `file-bindings.test.js` bindet ein archiviertes Profil-Logo und lädt die PNG-Bytes wieder | Kein fehlender Bildbyteflow zu unterstellen |
| Historisches Rechnungslogo und historische Rechnungsunterschrift | `file-bindings.test.js`, Test „archived profile and final image snapshot can receive their first unchanged file binding“: echter Upload, Bindung und Bytevergleich beim Download für `invoice_logo_snapshot` und `invoice_signature`; `file-lifecycle.test.js` schützt historische Bildslots | Importzuordnung zu lokalen Snapshotfeldern erst #91 |
| Profilunterschrift | `file-transfers.test.js`, Test „PNG profile signature uploads authenticated and downloads byte-identically“: echtes PNG, Reservierung am eigenen Profil, authentifizierter PUT und bytegleicher GET; zusätzlich PNG-Rollen-/Größenvertrag und lokale Dekodierung in `test_images_decode_across_chunk_boundaries` | Keine Workspace-/DB-Importbindung behauptet |
| Alle fünf Rollen lokal empfangen | `tests/test_file_transfer.py`: PDF-Erfolgsfall und parametrisierte echte PNG-/JPEG-Dateien für alle vier Bildrollen | Keine DB-/Workspacebindung behauptet |
| Lokaler PDF-No-clobber und Fehlerbereinigung | `test_existing_target_and_target_symlink_are_never_replaced`, `test_target_created_during_download_is_not_overwritten`, `test_iterator_failure_preserves_existing_pdf`, `test_flush_or_publication_failure_discards_only_staging` | Diese Fälle müssen nicht neu erfunden oder fünfmal je Rolle dupliziert werden |
| Lokale exakte Größen-/Hash-/Formatprüfung | `test_pdf_full_limit_and_exact_hash_are_accepted`, `test_png_exact_two_megabyte_limit_and_corrupt_crc` und negative Metadaten-/Streamfälle | Die dokumentierten 76 bestandenen Tests beziehen sich auf `test_file_transfer.py` **zusammen mit** `test_document_storage.py` |
| Echter Worker→Python→Offlinecache-Pfad | `cloud/prototype/scripts/local-download-smoke.mjs` und Python-Testhelper: HTTP-Response durch `receive_file()`, identischer HTTP-Retry ohne Ersetzung, Worker beendet, neuer Python-Prozess prüft Hash/Identität und vorhandene PDF | Der aktualisierte Smoke lädt über den wiederverwendbaren Pythontransport aus einer lokalen Quelle hoch und beweist Originalschutz bei echtem HTTP-415 sowie Retry |
| Abgebrochene Übertragung/Recovery | `file-transfers.test.js` und `file-recovery.test.js`: Streamfehler, Lease-Retry, kanonische Bytes nach fehlgeschlagenem DB-Publish, verlorene echte R2-Delete-Antwort und Latewriter-Tempcleanup | Purge-Executor seit 0014 separat mit acht nativen Fehler-/Racetests belegt |

Die Tabelle ordnet vorhandene Tests zu; sie behauptet keinen zusätzlichen neuen Testlauf. Ein erfolgreicher älterer Lauf belegt nicht automatisch den aktuellen Gesamtstand. Abschließende Commit-/CI-Zuordnung bleibt Pflicht.

Abschließender lokaler Nachweis am 07.12.2026 nach Ergänzung des positiven
Profilunterschriftfalls: dieser Test gezielt grün (5,82 Sekunden) und unabhängig
grün (4,83 Sekunden); vollständige unabhängige Cloudsuite **83 Tests in 13 Dateien
in 49,06 Sekunden**. Der Produktcode blieb bei diesem Testschritt unverändert.
Die CI des zugehörigen Commits ist weiterhin gesondert zu prüfen.

## Implementierte Abnahmeblöcke für #92

### Referenzsichere physische Bereinigung

- [x] Ausführbarer, begrenzter generationbezogener Purge-Executor; ausschließlich gespeicherter alter Key, niemals Auflösung über den aktuellen Head.
- [x] Tatsächliche Entfernung entbehrlicher Objekte nach bestätigten Fristen; lebende, noch gültige Staging-, wiederherstellbare Papierkorb- und Uploadreferenzen bleiben geschützt. Gemeinsame Blobs erst nach der letzten geschützten Referenz bereinigen.
- [x] Wiederaufnahme bei verlorenem R2-Delete-Acknowledgement und D1-Abbruch nach physischem Löschen; idempotente Claim-/Quittierung mit erneuter Zustandsprüfung.
- [x] Verspätetes altes Delete/Put, Upload-/Bindungs-/Restore-/Rotationsrennen und erneute Bereinigung alter Keys gefährden keine neue Generation. Keine Wiederverwendung alter Keys und kein voreiliges Vergessen von Cleanup-Nachweisen.
- [x] Historische Rollenplätze, File-/Blobidentitäten und gespeicherte Receipts bleiben erhalten. Normale Dateien sind innerhalb ihrer sieben Tage tatsächlich wiederherstellbar; Staging verwendet seine eigene Siebentagefrist seit letzter Aktivität.

Ein sicherer explizit aufrufbarer Wartungsdienst gehört zu #92. Ein automatisch laufender Scheduler ist dafür keine neue implizite Voraussetzung; dessen Aufruf aus laufendem Sync/Betrieb wird in #93/#95 integriert.

### Benutzbare lokale Transportgrundlage für #91

- [x] Die bereits geprüften Datei-/Serverprimitive in einen wiederverwendbaren, injizierbaren lokalen Upload-/Downloadvertrag verbinden. Der HTTP-Code im bisherigen Python-Testhelper allein ist ausdrücklich kein produktiver Transportclient. Providerwahl, Auth-Aufbewahrung und automatisches Scheduling dürfen über klar begrenzte Schnittstellen extern bleiben.
- [x] Noch fehlenden Gegenpfad prüfen: unveränderte lokale Bytequelle → authentifizierte Reservierung/Workerupload → zweiter isolierter lokaler Cache. Insbesondere muss ein fehlgeschlagener/abgebrochener Upload die lokale Quelle bytegleich erhalten. Vorhandener erfolgreicher Worker→Python-Download, dessen No-clobber-Retry und Offline-Nachweis werden wiederverwendet.
- [x] Den positiven `profile_signature`-Serverfall explizit nachweisen. PNG-/JPEG-Dekodierung, historische Bildrollen und alle fünf lokalen Empfangsrollen sind ebenfalls belegt; dafür keinen pauschalen Neuaufbau verlangen.

Die Transfergrundlage transportiert Metadaten und Bytes mit stabilen IDs und den bestätigten Rollen/Bytegrenzen. Bereits geprüfte Größen-, Hash-, Format-, No-clobber- und Fehlerfälle müssen nach neuen Änderungen integriert weiterhin bestehen; dies ist keine Aufforderung zu redundanten neuen Tests.

**Nicht erforderlich in #92:** echte Workspace-Umschaltung, vollständiger SQLite-/Snapshotimport, automatisches Dekodieren und Einsetzen sämtlicher Importfelder oder Umdeuten der bestehenden Rechnungs-PDF-Namensregeln. Logos als BLOBs und Unterschriften als Base64-PNG sind bei der Interfacegestaltung zu berücksichtigen; deren Zuordnung im vollständigen persistierten Importmanifest und Rückführung in die Profildaten gehört zu #91. Eine Datei bleibt bis zur später ausdrücklich implementierten Bindung ein geprüfter Cache.

### Abschließende integrierte Abnahme und Merge-Gates

- [x] Unberechtigter Zugriff und manipulierte Datei-/Objekt-/Entitäts-IDs werden abgewehrt; kein öffentlicher Bucket, kein dauerhaft öffentlicher Downloadlink und kein Schlüssel im Client.
- [x] Vollständige lokale Cloud-Suite, betroffene Python-Prüfungen, unabhängiges Review und echte lokale Roundtrip-/Offline-Nachweise nach dem letzten Sourcefix erfolgreich.
- Vor dem Merge zwingend: CI prüft den tatsächlich zu integrierenden Commit. Dokumentation nennt offene Produktions-/Anbietergates und verbleibende Folge-Issues korrekt, ohne vorbereitete Funktionen als verfügbar auszugeben.
- Erst anschließend PR nach `cloud-entwicklung`, Merge verifizieren, #92 gemäß bestätigtem Ablauf schließen und nicht mehr benötigten Teilbranch nach Sicherheitsprüfung bereinigen. Ein Teilmerge mit offenem Restumfang wäre ausdrücklich als solcher zu kennzeichnen und schließt #92 nicht.

Aktueller gemeinsamer Nachweis vom 07.12.2026: 91 native Cloudtests (44,17 Sekunden), 100 passende Python-Tests unabhängig grün (0,23 Sekunden) und echter erweiterter Roundtrip unabhängig grün (8,065 Sekunden; erster Lauf 8,519 Sekunden). Purge-Executor und wiederverwendbarer lokaler Transport sind implementiert. Die finale CI und der tatsächliche Merge werden im PR #106 commitgenau nachgewiesen; diese Checkliste nimmt sie nicht vorweg.

## Cross-Issue-Zuordnung

| Funktion | Zuständigkeit |
| --- | --- |
| Private Datei-API, stabile File-ID, Rollen, Hash-/Format-/Größenprüfung, Deduplizierung, Transfer-Recovery, Dateitrash/-restore und referenzsicherer Objektcleanup | #92 |
| Lokales sicheres Dateischreiben/-lesen und transportierbare Binärdateien ohne stille Änderung vorhandener PDFs | #92 als Grundlage |
| Erstlogin-Dialog, Übernehmen/Leerstart, vollständiges Backup vor Übernahme, Bestandsvorschau, accountgebundener Importmanifest-/Fortsetzungszustand | #91 |
| Getrennte Datenverzeichnisse, Electron-Backendwechsel, Main-Sessionablage, Workspace-/Cache-/Exportziel-Isolation und vollständige DB-/Dateibindung beim Erstimport | #91 |
| Bestehenden Cloudbestand auf weiterem Gerät vollständig übernehmen, ohne fremden lokalen Bestand automatisch hochzuladen | #91; verwendet #92-Dateiprimitiven und später #93-Syncmechanik |
| Outbox/Inbox-Transport, Cursor, Start-/Fokus-/Änderungs-/Wiederverbindungstrigger, Backoff, sichtbarer Syncstatus und automatische Übertragung | #93 |
| Fachliche Konfliktentscheidung, konsistente Rechnungseinheiten, kontrollierte Revisionen finaler Rechnungen und geräteübergreifende Tombstones | #93; grundlegender Schutz vorhandener historischer Datei-Slots bleibt schon #92 |
| Vollständige Account-Löschung einschließlich Sessions, D1/R2 und geschützter Ledger; unabhängige Cloudbackups, Export/Restore, Kosten-/Datenschutz-/Sicherheits-Gesamtprüfung | #94 |
| Gesamtabnahme mehrerer Accounts/Geräte, Windows/Linux-Pakete, Migrations-/Rollbacknachweise und schrittweise Produktfreigabe | #95 |

## Dokumentationsabgrenzung

Der Abschnitt „Weiterhin offen“ in `Cloud_Dateitransfer.md` trennt nun den verbleibenden #92-Umfang von Accountpurge, Workspace-/DB-Anbindung und automatischer Ausführung. Fehlende #91/#93/#94-Integration gilt nicht als bereits erledigt, wird aber auch nicht zu einer zirkulären Voraussetzung, bei der #92 vor #91 fertig sein soll und zugleich den kompletten #91-Erstlogin voraussetzt.

Dieser Abgleich ändert keine Issuebeschreibung und erklärt keine noch fehlende Leistung für bestanden. Offene Produktentscheidungen oder Abweichungen von den bestätigten Fristen/Bytegrenzen sind vor Umsetzung beim Nutzer zu klären.
