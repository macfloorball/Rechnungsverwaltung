# Lokale Authentifizierung und Einladungen (#90)

Stand: 04.12.2026. Nur lokale Referenz unter `cloud/prototype`; keine
Desktopintegration, öffentliche Bereitstellung oder kostenpflichtige Ressource.
Die Anbieterwahl und Free-CPU-Prüfung bleiben offen.

## Registrierung und Sessions

Die Better-Auth-Standardregistrierung ist sowohl per `disableSignUp` als auch
durch eine HTTP-Allowlist gesperrt. OAuth-, Standardreset- und sonstige nicht
freigegebene Auth-Routen sind nicht erreichbar. Erlaubt sind Email-Login,
Logout, Sessionabfrage/-auflistung/-widerruf und Passwortänderung. Bei Änderung
ist `revokeOtherSessions: true` verpflichtend; alte Sessions werden widerrufen.
Der Domain-Accountresolver liest nur vorhandene aktive Zuordnungen und legt
keine Accounts nachträglich anhand einer Session an.

`POST /api/v1/registrations` verlangt exakt `registrationId` (UUID),
`invitationCode`, `name`, `email`, `password`. Codes besitzen 256 Zufallsbits;
nur SHA-256 des Codes wird gespeichert. Sie sind einmalig, zeitlich begrenzt,
widerrufbar und optional an eine normalisierte Ziel-Email gebunden.
Namen werden getrimmt, Emails kleingeschrieben/getrimmt, Passwörter weder
getrimmt noch für den Requestfingerprint normalisiert (12–128 Zeichen).

Ein D1-Batch und SQL-Trigger erzeugen User, Credential, Domain-Account und
Einladungsverbrauch atomar. Ein Fehler oder parallele zweite Einlösung erzeugt
keinen Teilaccount. Die Migration ist ausdrücklich an das gepinnte
Better-Auth-1.7.29-Kernschema gebunden; Versionsupdates brauchen erneute Tests.
Scrypt bleibt unverändert. Ein separater, versionierter HMAC-SHA-256 über den
kanonischen Request einschließlich unverändertem Passwort ermöglicht echte
Retries, ohne einen schnellen ungeschützten Passwortdigest zu speichern.
Der zufällig gesalzene Passworthash ist nicht der Retryfingerprint.
Identischer Retry liefert dasselbe Receipt; anderer Inhalt wird abgewiesen.
Registrierung erzeugt auch beim Retry keine Session; Login ist ein eigener Schritt.

`REGISTRATION_HMAC_SECRET` muss ein eigenständiges serverseitiges Secret mit
mindestens 32 Zeichen sein, getrennt von `BETTER_AUTH_SECRET`; es gibt keinen
Fallback. Version 1 ist festgehalten. Ein Secretwechsel erfordert vor Produktion
eine explizite Aufbewahrungs-/Rotationsstrategie für ältere Retryfingerprints.
Auth-Eingänge besitzen ein atomisches IP-Minutenlimit in D1; IPs werden nur
als HMAC-Schlüssel gespeichert. Cloudflare-IP-Header sind nur hinter einem
vertrauenswürdigen Proxy sinnvoll. Loginfehler unterscheiden nicht zwischen
unbekannter Email und falschem Passwort. Tokens/Passwörter gehören nie in URLs
oder Logs; alle lokalen Mutationen verlangen den konfigurierten Origin.

## Administration und kostenloser Reset ohne Emaildienst

Admin-HTTP-Routen verlangen eine gültige Session und `is_admin=1` aus der
serverseitigen Domain-Accounttabelle. Eine Clientrolle oder ein Bearer-Operator-
Secret genügt nicht. Es gibt keine öffentliche Bootstraproute.

| Route | Request / Zweck |
| --- | --- |
| `POST /api/v1/admin/invitations` | `expiresInSeconds` (60–604800), `targetEmail` (Email/null); Code einmal anzeigen |
| `POST /api/v1/admin/invitations/:id/revoke` | Einladung widerrufen |
| `POST /api/v1/admin/password-resets` | `email`; einmaligen Resetcode für 15 Minuten ausstellen |
| `POST /api/v1/admin/password-resets/:id/revoke` | Resetcode widerrufen |
| `POST /api/v1/password-resets` | Exakt `requestId`, `token`, `password`; Passwort atomar setzen und alle Sessions widerrufen |

Resetcodes werden ausschließlich gehasht gespeichert. Neue Codes widerrufen
über eine gemeinsame SQL-Invariante alle älteren offenen Codes desselben Users,
auch beim lokalen CLI-Weg. Verbrauch, Passwortänderung und Sessionwiderruf
bilden eine Transaktion. Identischer Reset-Retry verändert das Passwort oder
später neu angelegte Sessions nicht erneut. Es erfolgt kein automatischer
Emailversand. Der Operator muss die Identität außerhalb der App prüfen und den
Einmalcode über einen geeigneten getrennten Kanal übergeben. Dies ist bewusst
kein fertig automatisiertes Wiederherstellungsverfahren für öffentliche Nutzer.

Die lokale CLI `node scripts/local-operator.mjs --help` kennt `invite [email]`,
`grant-admin <domain-account-uuid>` und `reset <email>`. Sie ruft ausschließlich
Wrangler-D1 `--local` auf; Remote-Flags werden abgewiesen. Autorität sind die
OS-Dateirechte auf die lokale Datenbank. `LOCAL_ADMIN_SECRET` im CLI-Prozess
(mindestens 32 Zeichen) ist nur ein ausdrücklicher Intent-Guard, keine zusätzliche
Authentifizierungsgrenze und kein HTTP-Credential. SQL-Zwischendateien liegen
privat unter `/tmp` und werden entfernt; Klartextcodes erscheinen nur einmal
für den lokalen Operator. Für eine manuelle Sitzung zusätzlich
`REGISTRATION_HMAC_SECRET` in der nicht versionierten `.dev.vars` erzeugen.

## Prüfung und verbleibende Grenzen

Ausführung im Unterverzeichnis `cloud/prototype`: `npm ci`, `npm test`,
`npm run build:local`. Alle Test-Secretbindings sind synthetisch.
Geprüft werden unter anderem parallele Einlösung, deterministische Retries,
später Gruppenrollback, Signup-Umgehung, inaktive/fehlende Domainzuordnung,
serverseitige Adminrolle, Passwortwechsel und Widerruf alter Sessions.
Die CLI ist auf `--help` und Remote-Verweigerung geprüft. Zusätzlich wurde der
vollständige lokale Operatorpfad praktisch ausgeführt: CLI-Einladung,
HTTP-Registrierung und Login, Adminverweigerung vor Rollenvergabe, CLI-
`grant-admin`, erfolgreiche Adminaktion mit derselben HTTP-Session und Widerruf.
`node scripts/operator-smoke.mjs` (oder `npm run smoke:operator`) reproduziert
diesen Ablauf in einem eigenen temporären Projekt mit eigenem D1-State,
synthetischen Secrets und Loopback-Worker. Source-`.dev.vars`, vorhandener
`.wrangler`-State und produktive Daten werden nicht übernommen. Die CLI vergibt
die Rolle tatsächlich selbst; der Smoke schreibt keine Testrolle direkt in D1.
Codes und Cookies werden nur intern weitergegeben, nicht ausgegeben oder in
URLs verwendet. CLI-Aufrufe, HTTP und Gesamtablauf haben feste Timeouts; eigene
Prozesse und temporäre Dateien werden nach Erfolg oder Fehler aufgeräumt.
Am 04.12.2026 unter Linux erfolgreich: `operatorSmoke: ok`, alle sechs Schritte,
11,115 Sekunden. Das ist ein lokaler Betriebsnachweis, kein Cloud-Deployment
oder nativer Windows-Betriebsnachweis.
Weitere Produktionsabnahme, Secretrotation, Missbrauchslast, OS-Sessionablage
und tatsächlich kostenfreier Authbetrieb bleiben Voraussetzungen der Folgearbeit.
Am 04.12.2026 wurden alle **19 lokalen Integrationstests** in drei Dateien
erfolgreich ausgeführt (15,92 Sekunden, fester 90-Sekunden-Gesamttimeout).
Parallel-Einlösung und später Domain-Rollback wurden zusätzlich unabhängig
durch den Reviewer bestanden. Diese zunächst erfolgreichen Läufe genügten
noch nicht zur CI-Abnahme: kalte Teststarts hingen weiterhin, auch mit nur
einem Testworker. Die anschließende Diagnose und Korrektur stehen unten.
Der #90-Bundle-Dry-run war ebenfalls erfolgreich: 1834,12 KiB, gzip
334,55 KiB, ohne Deployment oder Cloud-Ressourcen.

## Cold-Start-Korrektur

Der bisherige Composition-Code erzeugte Better Auth sofort für jeden Request,
auch für `/health` und öffentliche Registrierung. Better Auth 1.7.29 startet
dabei in `dist/auth/base.mjs` unmittelbar die asynchrone Contextinitialisierung;
diese lädt den Kysely-/D1-Adapter dynamisch. Die genannten Routen warteten dieses
unbenutzte Auth-Promise nicht ab. Das ließ Hintergrundinitialisierung über das
Ende des Requests hinauslaufen. Der Workers-Testmodullader kann dadurch spätere
Imports blockieren; ein verwandter Mechanismus ist im
[Workers-SDK-Issue #16785](https://github.com/cloudflare/workers-sdk/issues/16785)
beschrieben. Der Fix verändert den produktiven Lifecycle und wärmt keine Tests vor.

`BetterAuthSession` erhält nun eine requestlokale Factory. Erst das tatsächlich
abgewartete `authenticate` oder `handle` erzeugt die Auth-Instanz; pro Request
höchstens eine. Es gibt keinen globalen Instanzcache über I/O-Kontexte hinweg.
Health und Registrierung starten keine unbenutzte Authinitialisierung mehr.

Der markierte Vorher/Nachher-Nachweis verwendete getrennte temporäre Projekte,
jeweils einen eigenen kalten Vite-Cache und identische Testbytes: erster
Health-Request, echte Einladungsregistrierung, danach erster Login. Ohne Fix
waren Health und Registrierung abgeschlossen, der Login scheiterte am
5-Sekunden-Timeout. Nur mit den zwei Lifecycle-Dateien korrigiert bestand
derselbe Test in 340 ms. Responsebodies wurden in beiden Varianten vollständig
gelesen; weder direkter Auth-Handler-Aufruf noch Mock oder Vorinitialisierung
war beteiligt.

`test/cold-auth.test.js` sichert diesen Ablauf einschließlich anschließendem
authentifiziertem Fachrequest dauerhaft ab und importiert bewusst keinen
Better-Auth-Core vor dem ersten RPC-Request. Die vollständige Suite wurde
danach in weiteren frischen Projekt-/Cachekopien geprüft: **20 Tests bestanden**
mit normalem Test-Entry in 14,23 Sekunden sowie mit drei parallelen Testworkern
in 7,35 Sekunden. Keine Tests wurden ausgelassen oder Zeitlimits erhöht.
Eine erfolgreiche neue CI bleibt Voraussetzung für den Merge.
