# V1-Containerintegrität für versteckte #91-Importpakete

Stand: 10.12.2026. **Lokal implementierte und unabhängig geprüfte Teil-Einheit; keine #91-Gesamtabnahme.** Die Rohpakete aus Migration 0015 bleiben codecneutral. Erst ein expliziter Prüfantrag wählt den folgenden V1-Codec. Keine fachliche Veröffentlichung, Bereitschaft, Baseline, Dateipins, UI oder Logout-/RAM-Entscheidung werden hier umgesetzt. Die aktuelle CI ist dem abschließenden Commit zuzuordnen.

## Exakte Bytesequenz

Codecname: `ttc-import-v1`. Der Container besteht aus:

```text
ASCII-Magic: TTCI1\n
HeaderJSON + LF
DescriptorJSON[0] + LF
exakt byteLength[0] unveränderte Bodybytes + LF
DescriptorJSON[1] + LF
exakt byteLength[1] unveränderte Bodybytes + LF
...
EOF
```

Magic sind die sechs Bytes `54 54 43 49 31 0a`. Der abschließende LF eines Raw-Bodys gehört nicht zum Body und nicht zu dessen deklarierter Länge. Nach dem letzten Eintrag ist kein weiterer Inhalt erlaubt. Es gibt keine äußere Base64hülle, keinen BOM und keine alternative CRLF-Rahmung.

Der Header enthält exakt `codec`, `entryCount`, `totalBytes`. `codec` muss dem gewählten Prüfantrag entsprechen. `entryCount` und `totalBytes` sind nichtnegative sichere Ganzzahlen; `totalBytes` ist die Summe der **Raw-Bodylängen**, nicht die gesamte Containerlänge. Ein syntaktischer Container mit null Einträgen erklärt keinen fertigen Produkt-Leerstart. Die bestehende Importsession braucht weiterhin mindestens ein Paket und besitzt keinen Ready-/Publishübergang.

Ein Descriptor enthält exakt:

```json
{"byteLength":123,"entryId":"00000000-0000-4000-8000-000000000001","entryType":"invoices","sha256":"<64 lowercase hex characters>"}
```

`entryId` ist eine kanonische UUID und je Prüflauf eindeutig. Sie ist zunächst eine Containeridentität; lokale numerische IDs werden dadurch nicht stillschweigend zu Entity-UUIDs umgedeutet. `entryType` ist ein bekannter Schlüssel aus `entitySchemas` oder `file`. Das ist ausschließlich eine bekannte Typmarkierung, kein bestandener Entity-, Datei-MIME- oder Inhaltsvalidator. `byteLength` ist eine nichtnegative sichere Ganzzahl; SHA-256 enthält exakt 64 kleingeschriebene Hexzeichen. Alle Summen/Indizes sind vor Überlauf zu schützen.

## Eindeutige kleine Metadaten, unveränderte große Inhalte

Header- und Descriptorzeile sind jeweils auf **1024 Bytes einschließlich LF** begrenzt. Das ist eine technische Grenze der festen Codecmetadaten, keine Gesamtquote für Account, Snapshot oder Payload. Die Formate enthalten keine frei großen Snapshottexte in einer Descriptorzeile.

Jede Metadatenzeile muss exakt der kanonischen JSON-Darstellung entsprechen: Objektschlüssel lexikografisch sortiert, keine zusätzlichen Leerzeichen, standardisierte String-/Zahlendarstellung. Der Server darf ausschließlich diese bereits begrenzte Zeile mit strengem UTF-8-Decoder und `JSON.parse()` lesen und anschließend die kanonische Darstellung gegen die tatsächliche Zeile prüfen. Damit werden doppelte Schlüssel, alternative Escape-/Zahlenschreibweisen und sonst mehrdeutige Metadaten nicht still akzeptiert.

Die Bodybytes werden **nicht** als JSON dekodiert oder normalisiert. Historische Snapshottexte, BLOBs, eingebettete Nullbytes und UTF-8-Sequenzen dürfen beliebig über 256-KiB-Paketgrenzen verteilt sein. Ein einzelner Eintrag kann größer als ein Paket sein. Bei seiner Integritätsprüfung zählen ausschließlich exakte Länge und tatsächlicher SHA-256; spätere Fach-/Dateivalidierung bleibt erforderlich.

## Was `manifestHash` genau bindet

Die virtuelle Manifestsequenz ist folgende geordnete Konkatenation originaler Bytes:

```text
Magic || Headerzeile einschließlich LF || Descriptorzeile[0] einschließlich LF || ...
```

**Raw-Bodies und deren eigener LF-Separator sind ausgeschlossen.** Der Hash wird inkrementell über die tatsächlich gelesenen Manifestbytes berechnet und mit dem bei Sessionstart gebundenen `manifestHash` verglichen. Er wird niemals aus nachträglich serialisierten Objekten erzeugt. Die Header-/Descriptor-Kanonisierung ist eine Syntaxprüfung; sie ersetzt nicht das Hashen der Originalbytes.

Jeder Descriptor bindet zusätzlich seinen Raw-Body über SHA-256 und Länge. Deshalb erfasst die Manifestbindung auch die angekündigten Bodyhashes, während jeder tatsächliche Body eigenständig geprüft wird. Es gibt keinen selbstreferenziellen Hash der eigenen Manifest-/Containerpakete.

## Paketreader und begrenzter Speicher

Vor dem Prüfen eine aktive eigene Session mit passender erwarteter Revision und vollständig angenommenen Paketen verlangen. Pakete ausschließlich nach ihren Indizes `0…packetCount−1` lesen; keine unbegrenzte Paket-/Indexliste vorab laden. Paketbytes sind durch 0015 auf höchstens 256 KiB je Request begrenzt.

Der Reader reicht Fragmente über Paketgrenzen weiter, hält nur den aktuellen begrenzten Paketblock und eine kleine Metadatenzeile und verarbeitet Bodyhashes stückweise. `node:crypto.createHash('sha256')` unter vorhandener Worker-Nodekompatibilität ermöglicht inkrementelle Hashes ohne Gesamtbuffer. Kein vollständiges Manifestarray, kein Gesamtcontainer-`JSON.parse()` und kein unbeschränkt wachsendes UUID-Set im RAM.

Eindeutige Entry-IDs werden über einen SQL-Spool mit Account, Import-ID, zufälliger Prüfversuchs-ID und Eintragsindex erzwungen; UUID-Unique gilt nur innerhalb dieses Prüflaufs. Ältere oder fremde Runs dürfen weder kollidieren noch durch Fehlerbereinigung gelöscht werden. Nachzuweisende CPU-/D1-Abfragegrenzen im späteren Produktbetrieb werden durch begrenzten RAM nicht automatisch erfüllt; es entsteht keine neue Free-Tier-Betriebsfreigabe.

## Prüfledger, CAS und Abbruch

Der tatsächliche Prüfantrag lautet `POST /api/v1/imports/:importId/validate/v1` mit exakt `{expectedRevision}`. Der Codec wird durch die versionierte Route fest auf `ttc-import-v1` gebunden, nicht durch ein frei wählbares Bodyfeld. Damit sind Codec und erwartete Revision an die eigene Import-ID gebunden. Jeder Versuch und sein Ergebnis referenzieren zusätzlich den unveränderten Session-Manifesthash. Ergebnis ist eine **Containerintegritätsprüfung**, kein `ready` und keine Zusage fachlicher Gültigkeit.

Eine erfolgreiche Quittierung darf erst nach vollständiger Prüfung von Magic, Metadaten, eindeutigen IDs, Typmarkierungen, sämtlichen Bodyhashes/-längen, Summen, Manifesthash und exaktem EOF gespeichert werden. Die abschließende SQL-CAS-Prüfung verlangt weiterhin aktive Session und dieselbe Revision/Manifestbindung. Ein zwischenzeitlicher Abort verhindert ein erfolgreiches aktuelles Ergebnis.

Statusabfragen dürfen ein aufbewahrtes Resultat nach Abort beziehungsweise Revisionswechsel nicht als weiterhin aktuell gültig ausgeben; die Session-/Revisionsbindung ist erneut zu prüfen. Historische Quittierungen und fertige Runs nicht pauschal überschreiben. Fehlerbereinigung darf ausschließlich dem eigenen unbestätigten Versuch zugeordneten Spool betreffen. Die Rohpakete und bestehenden Import-/Abortbelege bleiben unverändert.

## Gezielte Abnahme und Folgegrenze

Die folgende Liste beschreibt den Prüfrahmen. Die tatsächlich ausgeführten
nativen Testgruppen sind anschließend ausdrücklich ausgewiesen; nicht jede
genannte Syntaxvariante wird als separat getesteter Fall behauptet.

- Gültiger kleiner Container und Eintrag größer als 256 KiB über mehrere Pakete; Header, Hash und UTF-8-Sequenzen an Paketgrenzen aufteilen.
- Exakte virtuelle Manifestsequenz unabhängig erzeugen; veränderte Bodybytes, Descriptorbytes, Magic oder Headerhashbindung dürfen kein erfolgreiches Ergebnis erhalten.
- Fehlender/zusätzlicher LF, Trunkierung, nachgestellte Bytes, BOM/CRLF, überlange Metadaten, doppelte JSON-Schlüssel, nichtkanonische Syntax, unbekannter Typ, ungültige/doppelte UUID, ungültige Zahlen und Summenüberlauf abweisen.
- Account-/Import-/Runisolation, parallele Prüfläufe, eigener Spoolcleanup sowie Abort-/Revisionsrennen mit tatsächlichen lokalen D1/Worker-Bindings prüfen.
- Keine Entities, normalen Syncgruppen, Dateibindungen oder Bereitschaft erzeugen. Bestands-/Packet-/Receiptbytes und andere Prüfläufe bleiben unverändert.

Ein kleiner unabhängiger Python-Containerwriter wäre später ein sinnvoller Interoperabilitätsnachweis für genau diesen Codec. In diesem Schritt ist er lediglich geplant; es gibt keine dafür vorausgesetzte Sourceänderung. Erst nach geprüfter Integritätsgrundlage folgen Fachvalidierung/Referenzauflösung, Dateimanifest-/Pinbindung und die getrennt entworfene atomare Veröffentlichung des vollständigen Imports.

## Tatsächlicher Nachweis vom 10.12.2026

Migration `0016_import_container_validation.sql`, Domain `import-validation.js`
und D1-Adapter implementieren diesen Vertrag. Acht gezielte native Tests
bestanden in 14,78 Sekunden und unabhängig in 11,38 Sekunden. Die vollständige
unabhängige Cloudsuite bestand **108 Tests in 16 Dateien in 59,29 Sekunden**;
Source-/SQL-/Vertragsreview ohne offene Blocker.

Die acht Testgruppen belegen: fragmentierte große opake Bodies und Replay ohne
Veröffentlichung; fehlende Pakete und veraltete Revision; Manifest-/Bodyhash,
Länge, Separator, Trunkierung und Zusatzbytes; nichtkanonische/doppelte Schlüssel,
überlange Zeilen, unsichere Zahlen und ungültige/doppelte IDs; parallele Runs
mit erhaltenem committed Spool; Abort vor dem finalen SQL-Commit; erneute
Paketintegritätsprüfung und Account-/Requestisolation; leerer syntaktischer
Container ohne fertigen Produkt-Leerstart. Diese Integritätsprüfung ist keine
Fach- oder Dateitypprüfung.
