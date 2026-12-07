# Lokaler Worker-Download bis zum offline lesbaren Cache

Stand: 07.12.2026. Lokaler Datei-Roundtrip und Offline-Nachweis für #92; keine Rechnung-/Datenbankbindung und kein produktiver Cloudbetrieb.

## Prüfung vom 07.12.2026

Der erweiterte Roundtrip über die wiederverwendbare Python-Transportgrundlage
bestand lokal in 8,519 Sekunden und unabhängig in 8,065 Sekunden. Der echte
HTTP-415-Fehlversuch, identischer Upload-Retry, zweiter Store, No-Clobber und
Offline-Lesen nach Workerstop erhalten lokale Quelle und bestehende PDF.
100 zugehörige Python-Tests einschließlich der bestehenden Speicherprimitive
bestanden unabhängig. Die CI muss dem abschließenden Commit zugeordnet werden.

## Reproduzieren

Python-Abhängigkeiten müssen im Repository-`.venv` installiert sein, die gepinnten Cloud-Abhängigkeiten unter `cloud/prototype/node_modules`. Mit Node ab 22.12.0:

```bash
cd cloud/prototype
node scripts/local-download-smoke.mjs
```

Für einen anderen bereits eingerichteten Python-Interpreter kann `TTC_SMOKE_PYTHON` auf dessen absoluten Pfad gesetzt werden. CI verwendet den durch `setup-python` bereitgestellten Interpreter und `requirements-ci.txt`. Der Smoke läuft nach den übrigen lokalen Worker-Prüfungen seriell, nicht gleichzeitig mit einem Vitest-Workerpool.

Der Test benötigt einen lokalen Loopback-Port sowie das Starten/Stoppen eigener Prozesse. Er erstellt ein neues temporäres Projektverzeichnis, kopiert ausschließlich Quellcode, Migrationen und Konfiguration und verlinkt die bereits installierten Node-Module. Vorhandene `.dev.vars`, Worker-Zustände oder Nutzer-Datenverzeichnisse werden nicht kopiert. Für jeden Lauf werden synthetische Secrets, D1/R2-Zustände, Zugangsdaten und Dokumente neu erzeugt. Cloudflare-Zugangsvariablen werden aus der Worker-Umgebung entfernt; alle Bindings bleiben ausdrücklich lokal. Es erfolgt kein Deployment.

## Tatsächlich geprüfte Kette

1. Echte lokale D1-Migrationen und Operator-CLI erstellen eine Einladung. Ein synthetischer Account registriert sich ausschließlich über die Einladung und meldet sich per HTTP am lokalen Worker an.
2. Die öffentliche Sync-API legt ein Profil und eine dazugehörige Rechnung als synthetische Cloud-Entitäten an. Die Datei wird damit an tatsächlich vorhandene eigene Entitäten gebunden, nicht durch eine vom Client behauptete Eigentümerschaft.
3. Ein separater Python-Prozess legt ein synthetisches PDF als lokale Originaldatei an. Der wiederverwendbare `CloudFileTransport` beschreibt diese Quelle, reserviert sie und lädt sie authentifiziert hoch. Ein echter HTTP-415-Fehler lässt Quelle und Dateiidentität unverändert; danach gelingen Upload und identischer Retry mit denselben IDs.
4. Cookie und ausgewählte Metadaten gelangen über stdin, niemals als Prozessargument, zum Python-Testhelper. Nur dessen HTTP-Adapter ist auf Loopback ohne Proxy/Redirect beschränkt; der wiederverwendbare Transport prüft Header und führt den Response in 64-KiB-Schritten durch `receive_file()`. Quelle und zweiter lokaler Store bleiben getrennt.
5. Ein zweiter identischer HTTP-Download darf den vorhandenen lokalen Cache nicht ersetzen. Dateihash und Identität bleiben erhalten; eine bereits vorhandene andere lokale Rechnungsdatei bleibt bytegleich.
6. Der Test beendet den eigenen Worker samt Prozessgruppe und prüft, dass dessen Loopback-HTTP nicht mehr erreichbar ist. Erst anschließend startet ein neuer Python-Prozess ohne Cookie oder Origin und liest ausschließlich den lokalen `DocumentStore`. Hash, Größe, Identität und unveränderte vorhandene Rechnung werden erneut geprüft.

Nanosekunden-Zeitstempel und andere Dateidentitätswerte werden im sprachübergreifenden JSON-Receipt als Dezimalstrings übertragen, um Präzisionsverluste durch JavaScript-Number zu vermeiden. Fehlermeldungen nennen ausschließlich Testphase beziehungsweise konstante Fehlercodes; Zugangsdaten, Antwortkörper und Kindprozesslogs werden nicht ausgegeben. Temporäre Zustände werden nach dem Test entfernt.

## Prüfgrenze

Der HTTP-/Auth-Adapter im Helper ist ausschließlich Testinfrastruktur; `backend/cloud_file_transport.py` ist die wiederverwendbare, injizierbare Transportgrundlage. Die neue UUID-Datei bleibt ein geprüfter Cache; sie wird keiner lokalen Rechnung als `pdf_path` zugeordnet. Dieser Smoke belegt weder vollständigen Erstlogin/Accountwechsel noch automatische Synchronisierung, Fehlerwiederaufnahme nach Datenbankbindung oder native Paketabnahme. Die Formatprüfung ist keine Malwareprüfung. R2-Bytes werden serverseitig weiterhin innerhalb der bestehenden Größenobergrenzen materialisiert; der Smoke behauptet keinen vollständig speicherfreien Servertransfer.

Erfolg ist eine einzelne JSON-Zeile mit `localDownloadSmoke: "ok"` und den geprüften Phasen. Der CI-Lauf muss dem tatsächlich geprüften Commit zugeordnet werden.

## Prüfung vom 06.12.2026

Der erste echte lokale Lauf bestand in 11,286 Sekunden. Der unabhängige Lauf
bestand anschließend ebenfalls mit Exitcode null in 11,672 Sekunden; alle sieben
Phasen einschließlich tatsächlichem Workerstop, Offline-Cache und unveränderter
bestehender Rechnung waren grün. Source-, CI- und Dokumentationsreview fanden
keine Blocker. Das ersetzt keine vollständige Regression oder produktive
Rechnungs-/Workspace-Anbindung.
