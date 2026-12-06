# Lokaler Worker-Download bis zum offline lesbaren Cache

Stand: 06.12.2026. Teilnachweis für #92; keine Rechnung-/Datenbankbindung und kein produktiver Cloudbetrieb.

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
3. Ein synthetisches PDF mit konsistenten Objekt-/Xref-Offsets wird reserviert und über den echten HTTP-Upload im privaten lokalen R2 verifiziert veröffentlicht.
4. Ein separater Python-Prozess erhält Cookie und authentifiziert ausgewählte Metadaten über stdin, niemals als Prozessargument. Sein Testhelper erlaubt nur Loopback-HTTP ohne Proxy/Redirect und überprüft MIME, Hash-Header und optionalen Content-Length-Header. Der tatsächliche HTTP-Response wird in 64-KiB-Leseschritten direkt an `receive_file()` übergeben; dessen unabhängige Größen-/Hash-/Formatprüfung und atomare No-clobber-Veröffentlichung gelten unverändert.
5. Ein zweiter identischer HTTP-Download darf den vorhandenen lokalen Cache nicht ersetzen. Dateihash und Identität bleiben erhalten; eine bereits vorhandene andere lokale Rechnungsdatei bleibt bytegleich.
6. Der Test beendet den eigenen Worker samt Prozessgruppe und prüft, dass dessen Loopback-HTTP nicht mehr erreichbar ist. Erst anschließend startet ein neuer Python-Prozess ohne Cookie oder Origin und liest ausschließlich den lokalen `DocumentStore`. Hash, Größe, Identität und unveränderte vorhandene Rechnung werden erneut geprüft.

Nanosekunden-Zeitstempel und andere Dateidentitätswerte werden im sprachübergreifenden JSON-Receipt als Dezimalstrings übertragen, um Präzisionsverluste durch JavaScript-Number zu vermeiden. Fehlermeldungen nennen ausschließlich Testphase beziehungsweise konstante Fehlercodes; Zugangsdaten, Antwortkörper und Kindprozesslogs werden nicht ausgegeben. Temporäre Zustände werden nach dem Test entfernt.

## Prüfgrenze

Der Python-HTTP-Code ist ausschließlich Testhelper, kein neuer produktiver Transportclient. Die neue UUID-Datei bleibt ein geprüfter Cache; sie wird keiner lokalen Rechnung als `pdf_path` zugeordnet. Dieser Smoke belegt weder vollständigen Erstlogin/Accountwechsel noch automatische Synchronisierung, Fehlerwiederaufnahme nach Datenbankbindung oder native Paketabnahme. Die Formatprüfung ist keine Malwareprüfung. R2-Bytes werden serverseitig weiterhin innerhalb der bestehenden Größenobergrenzen materialisiert; der Smoke behauptet keinen vollständig speicherfreien Servertransfer.

Erfolg ist eine einzelne JSON-Zeile mit `localDownloadSmoke: "ok"` und den geprüften Phasen. Der CI-Lauf muss dem tatsächlich geprüften Commit zugeordnet werden.

## Prüfung vom 06.12.2026

Der erste echte lokale Lauf bestand in 11,286 Sekunden. Der unabhängige Lauf
bestand anschließend ebenfalls mit Exitcode null in 11,672 Sekunden; alle sieben
Phasen einschließlich tatsächlichem Workerstop, Offline-Cache und unveränderter
bestehender Rechnung waren grün. Source-, CI- und Dokumentationsreview fanden
keine Blocker. Das ersetzt keine vollständige Regression oder produktive
Rechnungs-/Workspace-Anbindung.
