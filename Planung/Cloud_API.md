# Lokale Cloud-API v1 (#89)

Stand: 03.12.2026. Nur lokales Referenzbackend unter `cloud/prototype` mit
synthetischen Daten. Keine Desktopintegration, Anbieterfestlegung, öffentlichen
Routen oder Cloud-Ressourcen. Der Localhost-Guard bleibt aktiv; die
[Null-Euro-Bedingung](Cloud_Architekturentscheidung.md) bleibt unverändert.

## Grenzen zwischen Komponenten

`src/http.js` und `src/domain/` kennen keine D1-/R2-Bindings. Die Ports sind
AuthService (`authenticate`/`handle`), AccountRepository (`resolve`),
SyncRepository (`commit`/`changes`), FileRepository, ObjectStore und RateLimiter.
`src/adapters/composition.js` verdrahtet die lokalen Better-Auth-, D1- und
R2-Adapter. Ein späterer Anbieterwechsel betrifft diese Adapter und deren
Migrationen; er ist nicht als aufwandfrei zugesagt.

Die Session liefert ausschließlich den serverseitig geprüften Auth-Subject.
Er wird auf einen aktiven Domain-Account abgebildet. Client-Account-IDs sind
keine Berechtigung und werden im Sync-Requestschema abgewiesen. Seit #90
erstellt ausschließlich die atomare, einladungsgeschützte Registrierung diese
Zuordnung. Der Session-Resolver liest nur; fehlende oder inaktive Accounts
werden nicht automatisch angelegt oder reaktiviert. Details stehen in der
[Auth-Dokumentation](Cloud_Authentifizierung.md). Jede Fachabfrage ist auf den Domain-Account
begrenzt; identische Entity-/Operation-/Group-IDs verschiedener Accounts
kollidieren nicht.

## HTTP-Vertrag

| Route | Request / Ergebnis |
| --- | --- |
| `GET /api/v1/me` | Auth-Subject als `id` und serverseitige `accountId` |
| `POST /api/v1/imports` | Versteckte Importsitzung mit `importId`, `manifestHash`, positiver `packetCount`; nur leerer Fachbestand, genau eine aktive Sitzung |
| `PUT /api/v1/imports/:id/packets/:index` | Rohes Fragment bis 256 KiB mit `application/octet-stream` und `X-Packet-SHA256`; identischer Retry ohne neue Zähler-/Revisionsänderung |
| `GET /api/v1/imports/:id` | Eigener aggregierter Sitzungsstatus ohne Paketbytes; keine Importfreigabe |
| `POST /api/v1/imports/:id/validate/v1` | `{expectedRevision}`: begrenzter V1-Reader prüft rohe Paket-/Metadaten-/Inhaltsbytes und speichert revisionsgebundene Containerintegrität; keine Fachvalidierung oder Veröffentlichung |
| `POST /api/v1/imports/:id/validate/entities/v1` | `{expectedRevision}`: prüft Entity-Envelope und vorhandene Payloadschemas nach aktueller Containerprüfung; Receipt benennt `referenceGraph` und `fileSemantics` ausdrücklich als `not_checked`, keine Veröffentlichung |
| `POST /api/v1/imports/:id/validate/graph/v1` | `{expectedRevision}`: prüft nach aktuellem Entity-Nachweis lokale Schlüssel, UUID-/FK-Zuordnung und Profilgrenzen; `fileSemantics` bleibt `not_checked`, keine vollständige Restoreabnahme oder Veröffentlichung |
| `POST /api/v1/imports/:id/abort` | Endgültiger Abbruch mit `operationId` und `expectedRevision`; gespeicherte Belege bleiben erhalten |
| `POST /api/v1/sync/operations` | Vollständige atomare Gruppe; gespeichertes Receipt |
| `GET /api/v1/sync/changes?cursor=0&limit=4` | Ganze Gruppen mit `nextCursor` und `hasMore` |
| `POST /api/v1/files/reservations` | Accountgebundene Datei-Reservierungsgruppe; Metadaten und Idempotenz |
| `POST /api/v1/files/generations/rotate` | Atomare Rotationsvorbereitung mit `operationId`, `blobId`, `expectedGenerationId`; nur vollständig terminale Referenzen, keine aktive Lease; neuer Head und dauerhafter Auftrag für den alten Key, keine Objektlöschung |
| `POST /api/v1/files/generations/cleanup` | Bis zu zehn eigene `generationIds`: alter gespeicherter Key, Claim-/Lease-/Referenzprüfung, Delete und HEAD, CAS-Bestätigung; bestätigte Jobs bleiben erneut prüfbar |
| `POST /api/v1/files/staging/expire` | Eigene ungebundene Imports nach sieben Tagen ohne akzeptierte Aktivität markieren; `{fileIds}` mit 1–50 verschiedenen UUIDs, Antwort `expired`/`skipped`; keine Objektlöschung und kein Scheduler |
| `POST /api/v1/files/:id/bind` | Verifizierte Stagingdatei einmalig atomar zuordnen mit `operationId`, `entityId` und `expectedRevision` |
| `PUT /api/v1/files/:id/content` | Verifizierter Byte-Upload mit UUID im Header `X-Upload-Id` |
| `POST /api/v1/files/:id/recover` | Canonicalobjekt mit `uploadId` erneut prüfen und unter gültiger Lease publizieren |
| `POST /api/v1/files/:id/cleanup` | Eigene historische Tempkeys mit `uploadId` und optionalem `after` begrenzt erneut bereinigen |
| `POST /api/v1/files/:id/trash` | Logisch löschen mit `operationId` und `expectedRevision`; feste Sieben-Tage-Frist |
| `POST /api/v1/files/:id/restore` | Gleiche Datei nach Byte-/Bindungsprüfung innerhalb der Frist wiederherstellen |
| `GET /api/v1/files/:id` | Gebundene, verfügbare Datei nach Account-, Inhalts- und Prüfsummenprüfung |

Der frühere ungebundene `POST /api/v1/files`-Raw-Upload wird nicht mehr angeboten
(404). Cloud-PDFs sind auf 10.000.000 Bytes begrenzt, Logos/Signaturen auf
2.000.000 Bytes. Die Reservierung bindet Rolle, MIME-Typ, Größe und SHA-256;
der Upload muss dazu passen. Ungebundene Stagingdateien bleiben auch nach
verifizierter Byteübertragung nicht herunterladbar. Einzelheiten und noch
noch offene Bereinigung und Importintegration stehen im
[Dateitransfer-Vertrag](Cloud_Dateitransfer.md).

Schreibende Anfragen verlangen exakt den konfigurierten Origin
`http://localhost:8787`. Der Sync-POST verlangt `application/json` und dieses
vollständige Schema ohne Zusatzfelder:

```json
{
  "groupId": "UUID",
  "operations": [{
    "operationId": "UUID",
    "entityId": "UUID",
    "entityType": "organizations",
    "operation": "upsert",
    "baseVersion": 0,
    "revision": 1,
    "payloadSchema": 1,
    "payload": { "row": {}, "references": {} }
  }]
}
```

`row` muss sämtliche Felder des jeweiligen Schema-16-Entitätstyps enthalten;
das leere Objekt im Beispiel ist nur ein Platzhalter. Jeder Skalar besitzt
`type` und `value`; BLOBs sind wie in #88 **getyptes Hex**, nicht Base64.
`references` enthält die beim lokalen Capture gültigen Ziel-UUIDs aller
Fremdschlüssel; nullable Beziehungen verwenden `null`. Die zehn erlaubten
Entitätstypen entsprechen dem [lokalen Journal](Cloud_Sync_Datenmodell.md).
Delete hat `payload: null`. UUIDs, exakte Feldmengen, SQLite-Typen, Nullbarkeit,
boolesche Werte, Enum-/Datums-/Bereichswerte und Snapshot-JSON werden geprüft.

Ein Receipt enthält `groupId`, den accountlokalen Gruppencursor und je
Operation `operationId`, `entityId`, neue `version`. Der Cursor steigt pro
erfolgreicher Gruppe um eins und hängt nicht von Client-Uhrzeiten ab.
Pagination teilt niemals eine Gruppe. `limit` ist die Zahl vollständiger
Gruppen, nicht die Zahl einzelner Operationen. Unbekannte, doppelte,
negative, nicht ganzzahlige oder dem eigenen Account vorauslaufende
Cursorparameter werden abgewiesen.

## Atomarität, Wiederholung und Schutz

Eine Gruppe ist maximal **256 KiB und 100 Operationen** groß; eine Entity-UUID
darf darin nur einmal vorkommen. Eine Seite enthält höchstens vier Gruppen.
Eine große initiale #88-Snapshot-Transaktion ist damit nicht automatisch
transportierbar: #91 braucht einen eigenen atomaren Import mit Manifest.
Große Logos und Dateireferenzen gehören zu #92/#93. Der Sender darf keine
Rechnungsaggregate oder bereits versendeten Gruppen still teilen.

Retry bedeutet: gleiche `groupId`, gleiche Operation-IDs, gleicher kanonischer
Inhalt und gleiche Reihenfolge. Er liefert das ursprüngliche gespeicherte
Receipt auch nach späteren Änderungen. Umordnen, Regruppieren oder veränderter
Inhalt unter bereits verwendeten IDs erzeugen Konflikt. Schlüsselreihenfolge
in JSON-Objekten ist unerheblich; Arrayreihenfolge bleibt verbindlich.

Migration `0002_account_sync_api.sql` ergänzt accountgebundene Entities,
Referenzen, Gruppen, Operationsledger, Cursor, Dateien und Rate-Limits.
Der D1-Adapter führt Gruppen-INSERT und Receipt-Abfrage in `batch()` aus.
SQL-Trigger prüfen Replay, Basisversionen und Finalschutz unter derselben
SQLite-Schreibtransaktion wie alle Änderungen. Ein später Referenzfehler
bricht durch `RAISE(ABORT)` die gesamte Gruppe einschließlich Ledger und
Cursor ab. Es gibt keine Versionsprüfung außerhalb dieser Transaktion.
Gruppeninterne Vorwärtsreferenzen sind möglich; Account, Zieltyp und
Profilbeziehungen werden nach dem Einfügen atomar geprüft.

Tombstones bleiben erhalten, dieselbe UUID wird nicht still wiederbelebt.
Eine erstmals finalisierte Rechnung mit Positionen darf gemeinsam eingefügt
werden. Danach werden generische Änderungen/Löschungen der finalen Rechnung,
ihrer Positionen und das Anhängen weiterer Positionen verweigert. Bewusste
Revisions-/Konfliktverfahren gehören zu #93; die API überschreibt finale
Snapshots nicht automatisch.

## Fehler und Betriebslimits

| HTTP | Bedeutung |
| --- | --- |
| 400 / 415 | Schema, Werte, Cursor beziehungsweise Content-Type ungültig |
| 401 / 403 | Keine gültige Session, inaktiver Account oder falscher Origin |
| 404 | Datei/Route für diesen Account nicht gefunden |
| 409 | Sync-Konflikt: Version, Replay, Referenzen oder Finalschutz |
| 413 | Body-/Dateigrenze überschritten |
| 429 | Accountlimit, mit `Retry-After: 60` |
| 503 | Dienst/Speicher nicht verfügbar oder Localhost-Guard verweigert |

Fach-API: 60 Anfragen pro Account und Minutenfenster, atomar in D1 gezählt.
Auth-Endpunkte verwenden zusätzlich den Einladungsschutz und Missbrauchsschutz
aus #90. Fehler enthalten feste Codes und keine SQL-Texte, Fremddaten oder
Credentials. Antworten mit Fachdaten sind `no-store`. Die lokalen Limits
sind weder ein vollständiger DoS-Schutz noch eine produktive Null-Euro-Garantie.

## Reproduktion und tatsächliche Abnahme

Im Verzeichnis `cloud/prototype`: `npm ci`, `npm test`, `npm run build:local`.
Die SQL-Migrationen gehören nur zur Referenz-D1, niemals zur Desktopdatenbank.
Am 03.12.2026 mit Node 24.22.3: **10 Integrationstests bestanden**, zusätzlich
unabhängig durch den Reviewer ausgeführt. Verifiziert wurden echte lokale
D1/R2-Bindings, zwei Accounts und identische IDs, manipulierte Account-/Cursor-
Angaben, Replay und Umordnung, parallele CAS-Konflikte und Retries, später
Gruppenrollback, Forward-References, Finalschutz, Tombstones, ganze Seiten,
Werte-/Größenprüfung und atomare Rate-Limits. Das ist kein produktiver
Last-, EU- oder Cloudflare-Free-CPU-Nachweis und kein vollständiger Desktop-Sync.
Der aktuelle lokale Bundle-Dry-run war erfolgreich: 1823,81 KiB, gzip
332,68 KiB; kein Deployment und keine Cloud-Ressourcen.
