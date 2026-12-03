# Cloud-Arbeitsstand und Fortsetzung

Stand: 03.12.2026. Vor jeder Fortsetzung zuerst `git status`, aktuellen Branch
und letzte Commits prüfen; dieses Protokoll kann vor einem harten Abbruch
geschrieben worden sein.

## Verbindliche Entscheidungen

- Integrationsbranch `cloud-entwicklung`; Teilbranches mit Issue-Nummer und
  Titel ohne `codex/`-Präfix. Conventional Commits nach abgeschlossenen Schritten.
- Planungs-, Implementierungs- und unabhängiger Prüfagent je Schritt.
- Nach bestandenen Tests, Review und verifiziertem Zwischenmerge Sub-Issue
  über die GitHub-API schließen; Default-Branch bleibt `Entwicklung-App`.
- Zunächst alles lokal implementieren. Produktiven Anbieter später gemeinsam
  auswählen; Cloudflare ist bislang nur eine lokal getestete Referenz.
- Kostenfreiheit hat höchste Priorität. Noch kein Cloud-Account und keine
  Ressourcen vorhanden. Der Nutzer legt benötigte Ressourcen später mit
  Anleitung selbst an. Keine kostenpflichtigen Ressourcen aktivieren.
- Bei fehlenden Informationen oder Unklarheiten nachfragen; unabhängige Arbeit
  fortsetzen. Details in `AGENTS.md` und [Arbeitsablauf](Cloud_Entwicklungsablauf.md).
- Nach Kontingentabbruch auf erneuten Start des Nutzers warten. Das verbleibende
  persönliche Kontingent kann hier nicht verlässlich abgefragt werden.

## Erledigt

[#87](https://github.com/macfloorball/Rechnungsverwaltung/issues/87) ist geschlossen.
[PR #101](https://github.com/macfloorball/Rechnungsverwaltung/pull/101) wurde nach
unabhängigem Review und erfolgreicher Cloud-CI in `cloud-entwicklung` gemergt.
Integrationscommit: `c5b4a7a5135e7dc8ccd519488d5e5010cb56f71e`.

Nachweise: Schema 15 reproduziert; zwei echte lokale Worker-/D1-/Better-Auth-/R2-
Integrationstests bestanden; Wrangler-Bundle mit `--dry-run` erfolgreich.
Keine bestehenden Produktfunktionen oder Migrationen wurden in #87 verändert.
Die [ADR](Cloud_Architekturentscheidung.md) dokumentiert offene Kosten-, CPU-,
EU- und Betriebspunkte; dies ist keine Freigabe zur produktiven Cloud-Nutzung.

## Laufender Schritt

[#88](https://github.com/macfloorball/Rechnungsverwaltung/issues/88), Branch
`88-sub-issue-lokales-sync-datenmodell-stabile-ids-und-outboxinbox`.

Schema 16 mit providerneutralen UUID-Sidecars, atomarem Journal, Tombstones,
Inbox und Transaktionsgruppen wird implementiert. Die ersten elf gezielten
Tests sind durch Implementierungs- und Prüfagent bestanden. Frühe Befunde zu
SAVEPOINT-Gruppen und historischen Fremdschlüssel-UUIDs sind korrigiert.
Der getestete erste Implementierungsschritt ist als `160c81e` gesichert.
Ein zusätzliches Schema-Inventar 16 wurde aus einer frischen temporären
Datenbank erzeugt und bytegleich reproduziert; Schema 15 bleibt historisch.

Implementierung und gezielte Testanpassungen sind als `160c81e` und `b06b87c`
gesichert. Der abschließende Gesamtregressionslauf besteht mit **561 bestandenen
und 42 übersprungenen Tests**, ohne Fehler. Die 17 Fehler des ersten Laufs sind
behoben. Das unabhängige Review hat keine offenen Blocker; nach der letzten
Verbindungsänderung wurde der betroffene Transaktionstest erneut unabhängig
ausgeführt. Dokumentation und Paketmigrationstest sind geprüft.

Noch ausstehend: PR, erfolgreiche Windows-/Linux-CI und verifizierter Merge.
Keine Abnahme von #88 und keine Cloud-Aktivierung behaupten.

## Nächster Schritt bei Fortsetzung

1. Tatsächlichen Git- und Teststand von #88 prüfen. Keine fremden Änderungen
   stagen, keine Nutzer-Datenbank öffnen. Testdatenpfade unter `/tmp` verwenden.
2. Laufende Änderungen mit Planungs-/Implementierungs-/Prüfrolle abschließen;
   passende Tests und neue Inventardatei nach Schemaänderungen abgleichen.
3. Nach erfolgreichen Prüfungen PR nach `cloud-entwicklung`, CI abwarten,
   Merge verifizieren, erst danach #88 schließen.
4. #89 und #90 mit stabiler HTTPS-API und getrennten Auth-/SQL-/Dateispeicher-
   Adaptern umsetzen. Dann #91, #92, #93, #94 und #95 nach Abhängigkeiten.
   Produktionsanbieter und Echtdatenbetrieb bleiben bis zur Nutzerentscheidung
   und tatsächlichen Betriebsabnahme offen.
