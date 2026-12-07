# Dateibereinigung – implementierte Teilstufe und offene Teile von Issue #92

Stand: 07.12.2026. **Staging-Ablaufmarkierung, Rotationsvorbereitung und expliziter physischer Purge-Executor sind lokal implementiert und unabhängig geprüft.** Kein Scheduler oder Accountpurge. Die integrierte Abnahme bleibt dem aktuellen Commit zuzuordnen.

## Bestätigte Fristen und getrennte Fälle

- Normaler Papierkorb: sieben Tage Wiederherstellbarkeit ab ausdrücklicher Löschung. Vorhandene `deleted_at`/`purge_after`, Revisionen und unveränderliche Aktionsbelege weiterverwenden; wiederholte Requests dürfen die Frist nicht verlängern.
- Ungebundenes Staging: sieben Tage seit letzter akzeptierter serverseitiger Aktivität. Nicht mit dem normalen Papierkorb gleichsetzen und nicht nach Ablauf erneut sieben Tage gewähren.
- Private Upload-Tempkeys: eigene Attempt-Historie und wiederholbare Cleanup-Aufträge; keine stillschweigende Anwendung der Stagingfrist auf laufende R2-Schreibvorgänge.

## Implementierte Teilstufe: Staging-Ablauf ohne Objektlöschung

Migration `0010_staging_expiry.sql` ergänzt `staging_activity_at` und das Ablaufledger `cloud_file_staging_expirations` je Account/File-ID. Bestehende Werte werden konservativ aus Asset-Erstellung/-Änderung und `cloud_file_uploads.updated_at` initialisiert. Die Attempt-Historie hat derzeit keinen reinen Erstellungszeitpunkt; ihr auch durch Cleanup verändertes `updated_at` darf nicht als Nutzeraktivität dienen.

SQL-Trigger aktualisieren die Aktivität bei akzeptiertem Uploadbeginn/Retry sowie erfolgreicher Finalisierung, ausdrücklich nicht durch GET, Cleanup, abgewiesene Metadaten oder bloßen Replay eines abgeschlossenen Auftrags. Der Uploadbeginn ist dabei eine akzeptierte Steueroperation; eine spätere fehlerhafte Byteübertragung darf keinen zusätzlichen Aktivitätszeitpunkt erzeugen.

`POST /api/v1/files/staging/expire` nimmt ausschließlich `{ "fileIds": [...] }` mit ein bis 50 verschiedenen UUIDs an. Der Account kommt aus dem validierten Principal. Domain-Service `src/domain/staging-expiry.js` und Adapter `src/adapters/d1-staging-expiry.js` liefern accountgebundene `expired`-/`skipped`-Listen; wiederholte Aufrufe erkennen vorhandene Ablaufmarkierungen wieder. Fehlende, fremde oder nicht geeignete IDs werden nicht als eigene abgelaufene Dateien ausgegeben.

Ein D1-Batch und SQL-Trigger prüfen gemeinsam: ungebunden, reserviert, serverseitig beobachtete Revision und Aktivität unverändert, Siebentagefrist erreicht und keine noch gültige aktive Upload-Lease für die Datei. Danach werden Ablaufledger und Revisionserhöhung atomar gespeichert. Zeit kommt ausschließlich aus `unixepoch()*1000`: Die Werte sind als Millisekunden dargestellt, die Serverauflösung beträgt aber **eine Sekunde**. Es gibt keinen Clientzeitparameter und keinen automatischen Scheduler. `status` bleibt unverändert; eine Ablaufmarkierung ist kein normaler Papierkorbeintrag und startet keine weitere Siebentagefrist.

SQL-Guards sperren abgelaufene Identitäten bei Upload-Neuanlage, Retry-UPDATE, Upload-Commit/Recovery, Aktivitätsrefresh sowie Bindung/Veröffentlichung. Cleanup anhand der dauerhaften Attempt-Historie bleibt möglich; ein Ablauf ist keine Erlaubnis, private Tempkeys oder deren Nachweise zu vergessen. JavaScript-Vorprüfungen allein wären für diese Rennen unzureichend. Reservierungs- und andere historische Receipts bleiben unverändert und dürfen durch Replay keine Wiederbelebung auslösen.

Bindung gegen Ablauf sowie Uploadbeginn gegen Ablauf müssen atomar genau einen Gewinner haben. Eine gültige Lease verhindert Ablauf; ein verspätetes R2-Put nach Leaseablauf kann weiterhin Bytes hinterlassen, darf aber weder Commit noch Bindung wieder ermöglichen. Da diese Teilstufe kein Objekt löscht, gefährdet sie keine gemeinsam verwendeten Bytes. Vorhandene Entitätsbindungen, historische Rollenplätze und normale Papierkorbeinträge sind ausgeschlossen.

Die Ablaufledger-Einträge sind durch UPDATE-/DELETE-Trigger gegen gewöhnliches Entfernen geschützt. Das verhindert Wiederbelebung durch Zurücksetzen der Ablaufmarkierung. Für die spätere vollständige Account-Löschung muss #94 einen kontrollierten, getesteten Löschpfad einschließlich dieser Ledger entwickeln; die aktuelle Sperre darf nicht als bereits vollständig implementierte Account-Löschung bezeichnet werden.

Prüfstand: zuerst 14 gezielte Tests grün in 12,70 Sekunden; nach den letzten Verbesserungen sechs Expirytests grün in 7,69 Sekunden und unabhängig in 7,74 Sekunden. Geprüft sind Legacy-Backfill, alte gegenüber frischer Aktivität, isolierter Finish-Refresh, GET/Cleanup/Replay ohne Refresh, gültige Lease, Bind-/Upload-/Recovery-Rennen, spätes Put, idempotente Wiederholung und unveränderte Receipts, historische Slots, Shared-Blobs sowie R2-Bytes. Ein genauer Ein-Millisekunden-Wallclock-Nachweis wird nicht behauptet. Die anschließende unabhängige vollständige Cloud-Suite bestand 63 Tests in zehn Dateien (37,59 Sekunden); Source-Review ohne offene Blocker. CI-Ergebnisse müssen dem tatsächlich geprüften Commit zugeordnet werden.

## Physischer Purge: nachgelagertes eigenes Gate

Erst wenn keine lebende, ungebundene noch gültige oder innerhalb ihrer Frist wiederherstellbare Referenz und kein zulässiger Upload mehr besteht, ist ein Blob Kandidat. Neue Referenzen, Restore, Recovery und Finalisierung müssen gegen einen Purge-Claim transaktional ausgeschlossen werden. Historische Asset-/Slot-Metadaten und Idempotenzbelege nicht entfernen: sonst könnte eine gelöschte endgültige Rechnungsdatei unzulässig ersetzt werden.

**R2-Delete besitzt im aktuellen Binding kein Lease-CAS.** Ein alter Delete kann nach Ablauf seiner DB-Lease noch wirksam werden. Deshalb darf ein physisch bereinigter kanonischer Key bei späterer Neureservierung desselben Hashs nicht wiederverwendet werden. Seit Migration 0011 sind immutable Objektgenerationen mit eigenen Keys implementiert; 0013 ergänzt geprüfte terminale Referenzen, atomaren Headwechsel und einen dauerhaften Auftrag für den alten Key. Die alte Blob-`object_key`-Spalte bleibt lediglich Legacy-Metadatum. Migration 0014 ergänzt den physischen Executor mit wiederprüfbarem Claim-/Quittierungszustand; siehe `Cloud_Objektgenerationen.md`.

Ein spätes altes Put kann einen bereits bereinigten alten Key erneut erzeugen. Dessen dauerhafte Orphan-/Cleanup-Markierung behalten und erneut bereinigen; bloßes Leaseende oder einmalig beobachtete Abwesenheit beweist keine Writer-Quieszenz. Keine beliebige endgültige TTL für diese Nachweise erfinden. Neue Generationen dürfen nie durch alte Cleanup-Aufträge erreichbar sein.

Purge muss R2-Erfolg mit verlorener Antwort und D1-Abbruch nach physischem Löschen wiederanlaufbar behandeln. Vor neuer Produktfreigabe Shared-Ref-, Restore-, Late-Delete-/Late-Put- und generationsbezogene Recoverytests mit echten lokalen Bindings bestehen lassen. Dieser Plan aktiviert keine Ressourcen, keinen Scheduler und keine kostenpflichtigen Dienste.
