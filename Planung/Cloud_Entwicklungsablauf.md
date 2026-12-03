# Cloud-Entwicklung: Arbeitsweise und Fortsetzung

Stand: 03.12.2026. Auftrag: #86 und Teilaufgaben #87–#95 eigenständig und
in dieser Reihenfolge nach Abhängigkeiten entwickeln. Kein Produktivbetrieb
und kein kostenpflichtiger Dienst wird dadurch freigegeben.

## Branches und Integration

- Integrationsbranch: `cloud-entwicklung`, Ausgangspunkt
  `03832796129cfb1c4997f48ed7426bd743f7107c` aus `Entwicklung-App`.
- Pro Sub-Issue ein Branch mit Issue-Nummer und Titel, ohne `codex/`-Präfix.
  Erster Branch: `87-sub-issue-ist-analyse-architekturentscheidung-und-cloud-prototyp`.
- Neue Teilbranches vom jeweils aktuellen `cloud-entwicklung` erstellen.
  Nach Möglichkeit die GitHub-Funktion „Create a branch“ im Issue verwenden.
  Nur ein entsprechender Name setzt noch keine GitHub-Development-Verknüpfung.
- Pro abgeschlossenen, prüfbaren Arbeitsschritt einen Conventional Commit
  (`docs:`, `feat:`, `fix:`, `test:`, `chore:`), mit Issue-Referenz.
  Nur eigene Dateien stagen, keine Nutzerdateien oder lokalen Daten übernehmen.
- Nach erfolgreichem Review und passenden Tests PR nach `cloud-entwicklung`
  erstellen und integrieren. Fehlgeschlagene oder ausstehende Abnahme nicht als
  erledigt kennzeichnen. Keine Releases aus einem Teilbranch erstellen.
- `Entwicklung-App` regelmäßig auf neue Änderungen prüfen und übernehmen.
  Gesamtabnahme und abschließender PR nach `Entwicklung-App` folgen in #95.

GitHub schließt Issues durch Schlüsselwörter wie `Closes #87` nur beim Merge
in den Default-Branch (derzeit `Entwicklung-App`). Der Zwischenmerge in
`cloud-entwicklung` löst dies nicht aus. Schließreferenzen in den Commits
beibehalten und im abschließenden PR explizit aufführen. Falls ein Sub-Issue
bereits nach dem Zwischenmerge geschlossen wird, muss die Orchestrierung dies
erst nach tatsächlicher Abnahme und verifiziertem Merge über die Issue-API
erledigen; das ist keine native GitHub-Automatik. Der Nutzer hat diesen
API-Abschluss nach geprüfter Integration ausdrücklich bestätigt. Den Default-Branch nicht
allein für diesen Effekt umstellen.

Quelle: [GitHub: Pull Requests mit Issues verknüpfen](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/linking-a-pull-request-to-an-issue).

## Rollen und sparsamer Ablauf

1. Planung: aktuelles Schema und Code prüfen, kurzen umsetzbaren Plan mit
   Abnahmekriterien erstellen. Bestehende Dokumentation gezielt wiederverwenden.
2. Umsetzung: genau den vereinbarten Umfang implementieren und passende Tests
   ausführen. Echte Bindings und Prozesse verwenden, wenn deren Integration
   Gegenstand der Abnahme ist.
3. Prüfung: unabhängiger Agent prüft Diff, Nachweise, Datenisolation und
   verbleibende Risiken. Befunde beheben und betroffene Tests erneut ausführen.
4. Koordination: Änderungen gezielt committen, PR und Merge überprüfen und
   Ergebnis sowie nächsten Schritt festhalten.

Agents wiederverwenden und ihre Antworten knapp halten. Keine parallelen
Schreibzugriffe auf dieselben Dateien, keine gleichzeitigen Git-Mutationen.
Tests nach erfolgreichem Lauf nur bei Änderungen oder neuen Befunden wiederholen.

## Daten, Cloud und externe Voraussetzungen

- Produktive Datenverzeichnisse nicht öffnen oder für Tests verwenden.
  Frische temporäre Datenbanken, synthetische Accounts und lokale Cloud-Bindings
  verwenden. Ein Git-Branch trennt keine Nutzerdaten.
- #87 verändert keine bestehende Produktfunktion oder Datenmigration.
- Desktop bleibt Electron/Python/SQLite und vollständig offlinefähig.
  Cloud-Funktionen später nur ausdrücklich aktivierbar integrieren.
- Kostenfreiheit hat nach ausdrücklicher Nutzerentscheidung höchste Priorität.
  Es gibt noch keinen Cloudflare-Account und keine Projektressourcen. Der Nutzer
  legt sie bei Bedarf mit Anleitung selbst an. Bei Kosten oder nicht zuverlässig
  begrenzbarer Abrechnung vorab rückfragen; keine zahlungspflichtige Alternative
  eigenständig aktivieren.
- Die Auswahl des produktiven Anbieters wird auf Nutzerwunsch bis nach der
  lokalen Implementierung vertagt. Cloudflare dient vorerst nur als lokal
  getestete Referenz. Die Desktop-HTTPS-API bleibt stabil; Authentifizierung,
  strukturierter Speicher und Dateispeicher bekommen getrennte Backend-Grenzen.
  Ein Anbieterwechsel kann dennoch Adapter-, Migrations- und Betriebsarbeit
  erfordern und ist vor Echtdaten erneut abzunehmen.
- Cloudflare-Zugänge, Secrets, EU-Jurisdiktion, Abrechnung und unabhängige
  Wiederherstellung vor echtem Betrieb prüfen. Lokale Tests bestätigen keine
  produktive Datenhaltung oder Einhaltung eines CPU-Kontingents.
- Fehlende externe Voraussetzungen konkret dokumentieren. Davon unabhängige
  Arbeit fortsetzen, abhängige Schritte nicht durch Annahmen freigeben.

## Unterbrechung und Fortsetzung

Bei einer Unterbrechung im Chat bzw. Arbeitsprotokoll festhalten:
Branch und letzter Commit, fertige Teile, Testbefehle und Ergebnisse, offene
Review-Befunde, externe Blocker und genau den nächsten Schritt. Fertige
Arbeitsschritte committen; unfertige Änderungen ausdrücklich benennen.

Eine verlässliche Abfrage des verbleibenden persönlichen Codex-Kontingents steht
diesem Ablauf nicht zur Verfügung. Ein harter Kontingentabbruch kann daher vor
einem letzten Checkpoint eintreten. Keine automatische Wiederaufnahme planen:
Nach einem Abbruch erst auf erneuten Start durch den Nutzer fortsetzen und
zunächst Git-Status sowie vorhandene Nachweise prüfen.
