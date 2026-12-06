# Geplante Dateibereinigung – offene Teile von Issue #92

Stand: 06.12.2026. **Planungsnotiz, keine implementierte Ablaufmarkierung oder physische Löschung.** Server-Byteflow, lokale Downloadprimitive und Ende-zu-Ende-Smoke rechtfertigen allein keinen Abschluss von #92.

## Bestätigte Fristen und getrennte Fälle

- Normaler Papierkorb: sieben Tage Wiederherstellbarkeit ab ausdrücklicher Löschung. Vorhandene `deleted_at`/`purge_after`, Revisionen und unveränderliche Aktionsbelege weiterverwenden; wiederholte Requests dürfen die Frist nicht verlängern.
- Ungebundenes Staging: sieben Tage seit letzter akzeptierter serverseitiger Aktivität. Nicht mit dem normalen Papierkorb gleichsetzen und nicht nach Ablauf erneut sieben Tage gewähren.
- Private Upload-Tempkeys: eigene Attempt-Historie und wiederholbare Cleanup-Aufträge; keine stillschweigende Anwendung der Stagingfrist auf laufende R2-Schreibvorgänge.

## Nächste sichere Teilstufe: Staging-Ablauf ohne Objektlöschung

Neue versionierte Migration mit eigener `staging_activity_at`-Zeit und unveränderlichem Ablaufledger je Account/File-ID. Bestehende Werte konservativ aus Asset-Erstellung/-Änderung und `cloud_file_uploads.updated_at` initialisieren. Die Attempt-Historie hat derzeit keinen reinen Erstellungszeitpunkt; ihr auch durch Cleanup verändertes `updated_at` darf nicht als Nutzeraktivität dienen.

Künftige Aktivität nur bei akzeptiertem Uploadbeginn/Retry sowie erfolgreicher Finalisierung aktualisieren, ausdrücklich nicht durch GET, Cleanup, abgewiesene Metadaten oder bloßen Replay eines abgeschlossenen Auftrags. Der Uploadbeginn ist dabei eine akzeptierte Steueroperation; eine spätere fehlerhafte Byteübertragung darf keinen zusätzlichen Aktivitätszeitpunkt erzeugen.

Ein ausführbarer, begrenzter Dienst `expireStaging(account, fileIds)` markiert abgelaufene Einträge atomar und liefert `expired`/`skipped`. Zeit und Siebentagegrenze ausschließlich serverseitig berechnen. Ein D1-Statement beziehungsweise Batch prüft gemeinsam: ungebunden, reserviert, erwartete Revision und Aktivität unverändert, Frist erreicht, keine noch gültige aktive Upload-Lease. Danach Ablaufledger anlegen und Assetrevision erhöhen. Nicht `status='deleted'` verwenden: dessen bestehender CHECK würde die normale Papierkorbfrist erzwingen.

Sämtliche SQL-Schreibgrenzen müssen abgelaufene Identitäten ablehnen: Upload-Neuanlage und Retry-UPDATE, Upload-Commit/Recovery, Aktivitätsrefresh und Bindung. JavaScript-Vorprüfungen allein verhindern keine Rennen. Reservierungs- und andere historische Receipts bleiben unverändert und dürfen durch Replay keine Wiederbelebung auslösen.

Bindung gegen Ablauf sowie Uploadbeginn gegen Ablauf müssen atomar genau einen Gewinner haben. Eine gültige Lease verhindert Ablauf; ein verspätetes R2-Put nach Leaseablauf kann weiterhin Bytes hinterlassen, darf aber weder Commit noch Bindung wieder ermöglichen. Da diese Teilstufe kein Objekt löscht, gefährdet sie keine gemeinsam verwendeten Bytes. Vorhandene Entitätsbindungen, historische Rollenplätze und normale Papierkorbeinträge sind ausgeschlossen.

Tests: exakt sieben Tage und eine Millisekunde davor; akzeptierte Aktivität gegenüber GET/Cleanup/Replay; gültige Lease; Bind-/Upload-/Recovery-Rennen; spätes Put; idempotente Wiederholung; unveränderte Receipts, historische Slots, Shared-Blobs und R2-Bytes. Neue Source erst nach gesicherter aktueller Abnahme des vorherigen Bindungsstands integrieren.

## Physischer Purge: nachgelagertes eigenes Gate

Erst wenn keine lebende, ungebundene noch gültige oder innerhalb ihrer Frist wiederherstellbare Referenz und kein zulässiger Upload mehr besteht, ist ein Blob Kandidat. Neue Referenzen, Restore, Recovery und Finalisierung müssen gegen einen Purge-Claim transaktional ausgeschlossen werden. Historische Asset-/Slot-Metadaten und Idempotenzbelege nicht entfernen: sonst könnte eine gelöschte endgültige Rechnungsdatei unzulässig ersetzt werden.

**R2-Delete besitzt im aktuellen Binding kein Lease-CAS.** Ein alter Delete kann nach Ablauf seiner DB-Lease noch wirksam werden. Deshalb darf ein physisch bereinigter kanonischer Key bei späterer Neureservierung desselben Hashs nicht wiederverwendet werden. Es braucht immutable Objektgenerationen beziehungsweise neue zufällige Keys mit generationsbezogener DB-Zuordnung. Die gegenwärtige unveränderliche `object_key`-Spalte plus Unique `(account,sha256,size)` reicht für sicheren Delete-und-Neuanlage-Wettlauf noch nicht.

Ein spätes altes Put kann einen bereits bereinigten alten Key erneut erzeugen. Dessen dauerhafte Orphan-/Cleanup-Markierung behalten und erneut bereinigen; bloßes Leaseende oder einmalig beobachtete Abwesenheit beweist keine Writer-Quieszenz. Keine beliebige endgültige TTL für diese Nachweise erfinden. Neue Generationen dürfen nie durch alte Cleanup-Aufträge erreichbar sein.

Purge muss R2-Erfolg mit verlorener Antwort und D1-Abbruch nach physischem Löschen wiederanlaufbar behandeln. Vor neuer Produktfreigabe Shared-Ref-, Restore-, Late-Delete-/Late-Put- und generationsbezogene Recoverytests mit echten lokalen Bindings bestehen lassen. Dieser Plan aktiviert keine Ressourcen, keinen Scheduler und keine kostenpflichtigen Dienste.
