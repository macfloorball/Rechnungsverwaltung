# Lokales Cloud-Referenzbackend (#87 / #89 / #90)

Dieser getrennte Machbarkeitsprototyp verbindet Worker, native lokale D1-Bindung,
Better Auth und lokalen privaten R2-Speicher. Er liest keine Desktop-Daten und
wird nicht in die Desktop-App eingebunden. Ausschließlich synthetische Testdaten
verwenden. Keine Cloud-Ressourcen, Zahlungsprofile oder Deployments sind nötig.

## Reproduzieren

Voraussetzung: Node.js 24 mit npm. Im Verzeichnis `cloud/prototype`:

```bash
npm ci
npm test
npm run build:local
```

`npm test` führt die Tests mit Cloudflares offiziellem Vitest-Plugin im lokalen
workerd aus. D1 und R2 sind echte lokale Bindings, keine selbst geschriebenen
Mocks. Es ist kein Cloud-Deployment und kein Nachweis der Produktionslimits.
Der Testlauf benötigt einen lokalen Loopback-Port. `build:local` erstellt über
Wranglers `--dry-run` ausschließlich ein Bundle unter `dist/`.

Für eine manuelle lokale Sitzung einmalig ein nicht versioniertes Secret erzeugen:

```bash
node --input-type=module -e 'import { randomBytes } from "node:crypto"; import { writeFileSync } from "node:fs"; writeFileSync(".dev.vars", ["BETTER_AUTH_SECRET", "REGISTRATION_HMAC_SECRET"].map(name => name + "=" + randomBytes(32).toString("hex")).join("\n") + "\n", { mode: 0o600, flag: "wx" });'
npm run migrate:local
npm run dev
```

Die Basisadresse ist `http://localhost:8787`; schreibende Anfragen müssen genau
diesen `Origin` senden. Testidentitäten verwenden ausschließlich `example.invalid`.
Das Vitest-Secret ist ein öffentlicher Testwert und wird nur als lokale
Testbindung injiziert; der Worker besitzt keinen eingebauten Secret-Fallback.

Die Wrangler-Konfiguration enthält nur lokale Bindings (`remote: false`), eine
ungültige Remote-Datenbank-ID, keine Route, kein `workers.dev` und keine Preview-URL.
Zusätzlich verweigert der Worker Anfragen an öffentliche Hostnamen. Das ersetzt
keine Produktionssicherheit. Es gibt bewusst kein Deployment-Skript und keine CI
mit Cloud-Zugang. Nicht mit `--remote` ausführen oder Cloud-Ressourcen anlegen.

## Umfang und Grenzen

| Schnittstelle | Lokaler Zweck |
| --- | --- |
| `GET /health` | Prototypstatus ohne Daten |
| `/api/auth/*` | Freigegebene Login-, Session-, Passwortwechsel- und Logout-Routen |
| `POST /api/v1/registrations` | Atomare Registrierung mit Einladung, ohne automatische Session |
| `GET /api/v1/me` | Identität ausschließlich aus validierter Session |
| `POST /api/v1/sync/operations` | Vollständige atomare Sync-Gruppe |
| `GET /api/v1/sync/changes` | Accountlokaler Cursor und ganze Gruppen |
| `POST /api/v1/files/reservations` | Stabile Datei-IDs und atomare Metadatengruppe |
| `PUT /api/v1/files/:id/content` | Verifizierte Bytes mit CAS-Lease und Upload-ID |
| `GET /api/v1/files/:id` | Eigene gebundene Datei nach tatsächlicher Hash-/Typprüfung |

Die vier Auth-Tabellen in `migrations/0001_auth_and_files.sql` bilden das
verwendete Better-Auth-Kernschema ab. Migration `0002_account_sync_api.sql`
ergänzt Domain-Accounts, Sync-Ledger, Cursor, Referenzen, Rate-Limits und
`cloud_files`; die historischen Tabellen werden nicht mehr für neue Uploads
oder Downloads verwendet. Migrationen 0005/0006 liefern Datei-/Blobreservierungen
und Uploadleases. Der alte Raw-POST ist entfernt und liefert 404. Alle Migrationen gehören ausschließlich zur
Referenz-D1 und dürfen niemals auf Desktop-SQLite angewendet werden.

HTTP-/Fachlogik und providerabhängige Auth-/D1-/R2-Adapter sind getrennt.
Der [API-Vertrag](../../Planung/Cloud_API.md) beschreibt Schema, Fehler,
atomare Retries, Account-Isolation, Finalschutz und Limits. Große initiale
Snapshots benötigen später einen eigenen Import; Gruppen werden nicht still
geteilt. Dieses Backend ist weiterhin keine produktive Anbieterfestlegung.

Die Integration prüft Registrierung und Login zweier Accounts, D1-Sessions,
anonymen und accountfremden Zugriff, manipulierte Account-ID im Querystring,
direkten Objektpfad, Dateibytes und Prüfsumme, Origin, Größenlimit, PDF-Kennung
und serverseitigen Sitzungswiderruf. Öffentliche Hostnamen werden abgewiesen.
Der [Dateitransfer-Vertrag](../../Planung/Cloud_Dateitransfer.md) beschreibt
10.000.000-Byte-PDFs, 2.000.000-Byte-Bilder, tatsächliche SHA-/Formatprüfung,
Bildgrenzen, conditional Canonical-PUT und Grenzen der Formatplausibilisierung.

Registrierung ist seit #90 auch lokal nur mit Einladung möglich. Der
[Auth-Vertrag](../../Planung/Cloud_Authentifizierung.md) beschreibt atomare
Einlösung, getrennte HMAC-Secrets, serverseitige Adminrollen und manuelle
Einmal-Resets ohne Emaildienst. Öffentliches Signup/OAuth/Standardreset sind
gesperrt. Accountinterne Blob-Deduplizierung und vollständige Upload-Retries
sind geprüft. Vollständiges Missbrauchslast-Testing, Accountlöschung,
Crash-/Orphan-Recovery, sieben Tage Löschung/Restore, atomare lokale Downloads
und produktive Quoten fehlen weiterhin ausdrücklich. Der Prototyp
ist weder Cloud-MVP noch Freigabe zur Verarbeitung echter Rechnungsdaten.

## Tatsächlicher Nachweis

Am 03.12.2026 unter Linux mit Node **24.22.3** ausgeführt: `npm test` erfolgreich,
**10 Tests bestanden** (zwei ursprüngliche Tests plus acht API-Tests aus #89).
Verwendet wurden Better Auth **1.7.29**, Wrangler **4.171.0**,
`@cloudflare/vitest-plugin` **1.10.3** und Vitest **5.1.2**; das Lockfile fixiert
auch transitive Abhängigkeiten. Die Tests laufen mit normalen Better-Auth-
Passworthash-Parametern; Passwortprüfungen und Auth werden nicht gemockt.
Der historische #87-Dry-run war erfolgreich (1800,47 KiB, gzip 328,32 KiB).
Auch der aktuelle #89-Dry-run beendete sich erfolgreich ohne Deployment:
1823,81 KiB Bundlegröße, gzip 332,68 KiB.

Am 04.12.2026 nach #90: **19 Integrationstests bestanden** in drei Dateien,
einschließlich Einladungsregistrierung, paralleler Einlösung, Adminrechten,
Passwortwechsel, Einmalreset, Sessionswiderruf und gemeinsamer CLI-/Admin-
Invariante zum Widerruf älterer Resetcodes. Zusätzlich wurde der vollständige
lokale Operator-CLI-Pfad in 11,115 Sekunden praktisch nachgewiesen:
`node scripts/operator-smoke.mjs` oder `npm run smoke:operator`.
Der Smoke verwendet ein eigenes temporäres Projekt mit eigenem State und
synthetischen Secrets; bestehende `.dev.vars` und `.wrangler` bleiben unberührt.
Auch der #90-Dry-run war erfolgreich: 1834,12 KiB, gzip 334,55 KiB;
kein Deployment und keine Cloud-Ressourcen.

Die anschließende Cold-Start-Korrektur ergänzt eine echte Health→Registrierung→
Login-Regression ohne Auth-Vorinitialisierung. **20 Tests bestanden** in
frischen Projekt-/Cachekopien: normaler Test-Entry 14,23 Sekunden, drei
parallele Testworker 7,35 Sekunden. Der requestlokale Auth-Adapter startet seine
asynchrone Initialisierung jetzt erst bei einer tatsächlich abgewarteten
Auth-Operation. Der [Auth-Vertrag](../../Planung/Cloud_Authentifizierung.md)
enthält den kalten Vorher/Nachher-Nachweis; CI-Abnahme separat prüfen.

Am 05.12.2026 nach dem verifizierten Byteflow: **38 Tests bestanden** in
18,19 Sekunden; die unabhängige Byte-/Legacy-Integration bestand zwölf Tests
in 6,43 Sekunden. Bildprüfung ist struktur-/kompressionsbezogen; JPEG wird
nicht vollständig pixeldekodiert. Recovery, Löschung/Restore und atomare
lokale Downloads bleiben als #92-Folgearbeit offen.

Ein lokaler Lauf beweist weder das 10-ms-CPU-Budget von Workers Free noch
Kostenfreiheit, EU-Verarbeitung oder Wiederherstellbarkeit eines Cloud-Accounts.
Die [Architekturentscheidung](../../Planung/Cloud_Architekturentscheidung.md)
hält diese offenen Voraussetzungen getrennt fest.

Sandbox-Hinweis: In der Entwicklungsumgebung musste nur für den lokalen Testport
die Ausführung außerhalb der Dateisandbox zugelassen werden. Wrangler-Log- und
Konfigurationspfade wurden für den lokalen Bundlelauf über `WRANGLER_LOG_PATH`
und `XDG_CONFIG_HOME` nach `/tmp` gelegt; es wurden keine Zugangsdaten verwendet.
