# Python-V1-Encoder und echter lokaler Interoperabilitätsnachweis

Stand: 10.12.2026. **Teil von #91: Containererzeugung und Integritätsprüfung, keine Veröffentlichung oder fachliche Importabnahme.**

`backend/import_container.py` stellt den V1-Encoder bereit. Der getrennte Smoke verwendet ausdrücklich diesen Produktencoder, keinen nachgebauten JavaScriptencoder. Source-/Prüfstatus sind im Arbeitsstand dem tatsächlichen Commit zuzuordnen.

## Schnittstelle und Fixture

```python
with describe_container(store, entries) as container:
    container.manifest_hash
    container.packet_count
    for packet in container.iter_packets():
        ...
```

Ein Entry benennt eine vom Aufrufer vergebene stabile `entry_id`, einen bekannten `entry_type` und einen lokalen `DocumentStore`-Namen. Der Smoke erzeugt zwei synthetische Quellen in einem eigenen Tempverzeichnis: einen UTF-8-Body mit Umlauten, Eurozeichen, Emoji und Nullbytes deutlich über 256 KiB sowie eine rohe Binärquelle. `invoices`/`file` sind dabei ausschließlich V1-Typmarkierungen. Es wird keine fachliche Gültigkeit dieser Bodybytes behauptet.

Der Pythonhelper `cloud/prototype/scripts/import-container-check.py` ruft den Produktencoder auf und schreibt dessen begrenzte Pakete in das eigene Tempverzeichnis. Eine zweite Iteration muss dieselben Paketbytes liefern. Danach werden Hash und Dateidentität beider Quellen gegen den ursprünglichen Stand geprüft. IDs bleiben innerhalb dieses Plans unverändert; die Gesamtfolge wird nicht als Container-Gesamtbuffer materialisiert.

## Tatsächlicher Workerpfad

```bash
cd cloud/prototype
node scripts/import-container-smoke.mjs
```

Voraussetzungen sind die installierten gepinnten Node-Abhängigkeiten und ein eingerichteter Python-Interpreter mit Projektabhängigkeiten. Standard ist die Repository-`.venv`; alternativ `TTC_SMOKE_PYTHON` auf den gewünschten Interpreter setzen. Workerd-Smokes und native Worker-Testpools seriell koordinieren.

Der neue Nodeharness verwendet dasselbe Isolationsmuster wie der bestehende Downloadsmoke: ausschließlich kopierter Quellcode/Migrationen und neu erzeugte synthetische Secrets, lokale D1/R2-Bindings, unbenutzter Loopback-Port, eigener Prozessbaum und anschließende Entfernung des Tempzustands. Vorhandene `.dev.vars`, Nutzerdateien oder Remote-Credentials werden nicht übernommen; kein Deployment.

Ein eingeladener synthetischer Account meldet sich am echten lokalen Worker an. Python erzeugt den Container. Node startet auf dem leeren Account die Importsession mit dem vom Encoder berechneten Manifesthash, überträgt dessen tatsächliche Paketdateien samt Bytehash und ruft `/api/v1/imports/:id/validate/v1` auf.

Geprüft werden importId, Codec, Sessionrevision, Manifesthash, Entryzahl, Bodygesamtlänge und `containerIntegrity: valid`. Ein identischer Prüfantrag liefert dieselbe Quittierung. Eine direkte Abfrage ausschließlich der isolierten Test-D1 bestätigt null Entities und null normale Syncgruppen; der Importzustand bleibt `active`, ohne Ready-/Publishübergang. Cookies verbleiben im Nodeprozess und erscheinen nicht in Pythonargumenten oder Diagnoseausgaben.

Die Quellenerhaltung und Paketwiederholbarkeit sowie die unabhängige native V1-Prüfung bilden den Interoperabilitätsnachweis. Fachvalidierung, Dateipins, Workspace-/Erstlogin-UI, Authspeicherung und die offenen Logout-/RAM-Entscheidungen bleiben getrennt. Diese Dokumentation ersetzt keinen erfolgreichen aktuellen Smoke-/Review-/CI-Nachweis.

Erster tatsächlicher Interoperabilitätslauf: erfolgreich in 15,975 Sekunden mit drei Paketen. CI führt den neuen Smoke seriell nach dem bestehenden Worker-/Python-Dateitransporttest aus und verwendet denselben bereits gepinnten Python-/Node-Abhängigkeitsstand. Unabhängige Gegenprobe und CI-Ergebnis sind zusätzlich dem aktuellen Commit zuzuordnen.

Die unabhängige Gegenprobe auf dem abschließenden gehärteten Encoderstand
bestand in 15,907 Sekunden; zwölf Python-Tests bestanden unabhängig in
0,09 Sekunden. Source-/Scriptreview ohne offene Blocker. Das gemeinsame
CI-Ergebnis ist nach dem Commit separat zu prüfen.
