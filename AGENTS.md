# Rückfragen im gesamten Projekt

Wenn Informationen, Zugänge oder Entscheidungen für die Arbeit fehlen, beim
Nutzer nachfragen. Unklarheiten, die die Umsetzung beeinflussen, durch konkrete
Rückfragen klären, statt stillschweigend Annahmen zu treffen. Unabhängige,
bereits autorisierte Arbeit währenddessen fortsetzen.

# Während CI-Wartezeiten parallel weiterarbeiten

Während CI-Prüfungen laufen, geeignete unabhängige Aufgaben mit Agents parallel
weiterbearbeiten, sofern solche Aufgaben im autorisierten Umfang vorhanden sind.
Dateizuständigkeiten eindeutig trennen; bei Bedarf getrennte Branches oder
Worktrees verwenden. Git-Mutationen koordinieren und nacheinander ausführen.

CI-Ergebnisse immer dem tatsächlich geprüften Commit zuordnen. Neuere Änderungen
vor ihrem Merge ebenfalls prüfen. Ein erfolgreicher älterer Lauf ersetzt weder
die Prüfung neuer Änderungen noch die vollständige Abnahme eines Issues.

# Branches nach dem Merge aufräumen

Nach einem verifizierten Merge einen Branch lokal und auf dem Remote löschen,
wenn er nicht mehr benötigt wird. Vorher prüfen, dass keine ungemergten Commits,
ungesicherten Änderungen oder aktiven Worktrees darauf angewiesen sind.
Weiterhin benötigte Integrations- und Entwicklungsbranches behalten.

# Regeln für Releases

Vor jedem Release (Desktop und RPM) muss `README.md` mit dem vorgesehenen
Release-Stand abgeglichen und bei Bedarf aktualisiert werden. Die Prüfung ist
auch dann erforderlich, wenn keine Änderung an der README erwartet wird.

Zu prüfen sind:

- Versionsnummern, Badges, Downloadlinks und plattformspezifische Paketstände.
- Funktionsbeschreibungen, Voraussetzungen, Installation und Updatehinweise.
- Screenshots und Bildunterschriften: Sie müssen zum beschriebenen Stand passen;
  ältere Bilder ausdrücklich mit ihrer tatsächlichen Version kennzeichnen.
- Veröffentlichungsstatus: Vorbereitete Downloads nicht als verfügbar ausgeben.
  Nach erfolgreicher Veröffentlichung die Links prüfen und überholte
  Übergangstexte wie „bis dahin vorherige Version verwenden“ entfernen.
- Gliederung und Verweise, insbesondere die Zuordnung aller Funktionen zum
  Funktionsabschnitt.

Notwendige inhaltliche Anpassungen gehören in die Release-Vorbereitung.
Historische Versionshinweise nicht pauschal ersetzen. Im Abschlussbericht zur
Release-Arbeit das Ergebnis der README-Prüfung nennen, auch wenn keine
Änderungen nötig waren. Die Kontrolle des Veröffentlichungsstatus gehört zum
Abschluss jedes Releases.
