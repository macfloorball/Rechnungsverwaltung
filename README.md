<p align="center">
  <img src="https://raw.githubusercontent.com/macfloorball/Rechnungsverwaltung/desktop-v1.0.3/electron/assets/app-icon.png" alt="TT Rechnungsverwaltung App-Symbol" width="112">
</p>

<h1 align="center">TT Rechnungsverwaltung</h1>

<p align="center">
  <strong>Training planen. Stunden erfassen. Monatsrechnungen erstellen.</strong><br>
  Eine lokale App für die Übungsleitung im Tischtennis – mit Kalender, Wochenplan und PDF-Rechnungen.<br>
  Deine Daten bleiben auf deinem Rechner.
</p>

<p align="center">
  <a href="https://github.com/macfloorball/Rechnungsverwaltung/releases/tag/desktop-v1.0.3"><img src="https://img.shields.io/badge/Desktop-1.0.3-173e60?style=flat-square" alt="Desktop-Version 1.0.3"></a>
  <img src="https://img.shields.io/badge/Windows%20%7C%20Linux-Desktop-426b87?style=flat-square" alt="Desktop-App für Windows und Linux">
  <a href="https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/LICENSE"><img src="https://img.shields.io/badge/Lizenz-MIT-3a3a3a?style=flat-square" alt="MIT-Lizenz"></a>
</p>

<p align="center">
  <a href="#download-und-installation"><strong>App herunterladen</strong></a> ·
  <a href="#funktionen">Funktionen</a> ·
  <a href="https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Installation.md">Installationsanleitung</a> ·
  <a href="#entwicklung">Entwicklung</a> ·
  <a href="https://github.com/macfloorball/Rechnungsverwaltung/issues">Fehler melden</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/macfloorball/Rechnungsverwaltung/desktop-v1.0.3/docs/images/kalender.jpg" alt="Monatskalender November 2026 mit Jugend-, Erwachsenen- und Einzeltraining sowie geplanten und durchgeführten Terminen" width="100%">
  <br>
  <sub>Historische Oberfläche von Version 0.2.0 im lokalen Webbetrieb; neuere Funktionen sind hier noch nicht abgebildet. Alle Screenshots zeigen ausschließlich fiktive Demodaten.</sub>
</p>

## Vom Trainingsplan zur Rechnung

| Planen | Abrechnen | Lokal verwalten |
| --- | --- | --- |
| Wiederkehrende Termine im Wochenplan anlegen und im Monatskalender anpassen. | Durchgeführte Trainings prüfen, Monatsvorschau erstellen und die endgültige Rechnung als PDF speichern. | Getrennte Rechnungsprofile, vollständige Sicherungen und CSV-/Dokumentenexport nutzen. |

## Download und Installation

Die fertige Desktop-App benötigt **kein separat installiertes Python, Node.js, npm oder Git**.

| System | Download / Installation |
| --- | --- |
| **Windows x64** | [Setup-EXE im Desktop-Release 1.0.3](https://github.com/macfloorball/Rechnungsverwaltung/releases/tag/desktop-v1.0.3) |
| **Linux x86_64** | [AppImage im Desktop-Release 1.0.3](https://github.com/macfloorball/Rechnungsverwaltung/releases/tag/desktop-v1.0.3) |
| **Fedora 45 x86_64** | [Signiertes DNF-Repository](https://macfloorball.github.io/Rechnungsverwaltung/rpm/) |

Download, Installation, Start und Updates sind in der **[deutschsprachigen Installationsanleitung](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Installation.md)** beschrieben.
Der Windows-Installer besitzt derzeit keine Authenticode-Signatur; Windows kann deshalb Warnungen anzeigen.

Version **1.0.3** ist für Windows x64, Linux-AppImage x86_64 und
Fedora-DNF/RPM **1.0.3-1** veröffentlicht. Sie behebt die dauerhaft sichtbare
Ladeanzeige, ergänzt die gezielte Wiederverwendung gelöschter Rechnungsnummern
und zeigt den Status aller zwölf Jahresnummern in einem Popup. Archivierte
Profile können ausgeblendet oder nach Bestätigung endgültig samt Rechnungen
und gespeicherten PDFs gelöscht werden.

Windows-Setup und AppImage stehen im verlinkten Desktop-Release bereit;
das DNF-Repository wurde einschließlich der signierten Metadaten aktualisiert.
Gegenüber 1.0.2 ist keine neue Datenbankmigration erforderlich.

> [!IMPORTANT]
> **Vor einem Update eine vollständige App-Sicherung erstellen.** Version 0.2.0 migriert die Datenbank; bestehende Daten werden dem Standardprofil TTC zugeordnet. Für eine Rückkehr zu einer älteren Version ist eine passende Sicherung erforderlich. Bei Windows 0.1.0/0.1.1 ist einmalig ein vollständiges Setup ab 0.1.2 nötig. Details stehen in der Installationsanleitung.

## Funktionen

### Den Monat im Blick behalten

Im Kalender erfasst und bearbeitest du Termine, wechselst zwischen Monaten und markierst Trainings als durchgeführt oder ausgefallen. Eine Sammelaktion schließt die geplanten Termine eines Monats ab.

Die Rechnungsvorschau direkt unter dem Kalender verwendet die durchgeführten, abrechenbaren Termine des ausgewählten Monats. Endgültige Rechnungen werden mit ihren Positionen und Einstellungen gespeichert; ihre PDFs bleiben bei späteren Änderungen erhalten.

### Wiederkehrende Trainings einmal planen

Lege für jeden Wochentag Tätigkeiten und Stunden fest. Jeder Eintrag kann **wöchentlich oder alle zwei Wochen** wiederholt werden. Beim 14-tägigen Rhythmus wählst du ausdrücklich den ersten Termin.

![Historischer Wochenplan aus Version 0.2.0 mit Jugendtraining am Montag, Erwachsenentraining am Mittwoch und zweiwöchentlichem Einzeltraining am Freitag](https://raw.githubusercontent.com/macfloorball/Rechnungsverwaltung/desktop-v1.0.3/docs/images/wochenplan.jpg)

Änderungen am Wochenplan passen zukünftige, unveränderte automatische Termine an. Bearbeitete, abgeschlossene und bereits abrechnungsgebundene Termine bleiben geschützt. Die [technische Beschreibung der Wiederholungsregeln](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Technische_Dokumentation.md#wiederholung-je-wochenplaneintrag) erläutert die Details.

### Eigene Tätigkeiten und Preise verwenden

Pro Rechnungsprofil sind bis zu **zehn Tätigkeiten** mit eigenen Stundenpreisen möglich. Nicht mehr benötigte Tätigkeiten lassen sich deaktivieren und bleiben für bestehende Daten erhalten.

![Historische Tätigkeitsverwaltung aus Version 0.2.0 mit Stundenpreisen von 25, 30 und 40 Euro](https://raw.githubusercontent.com/macfloorball/Rechnungsverwaltung/desktop-v1.0.3/docs/images/taetigkeiten.jpg)

### Rechnungen passend zum Auftraggeber erstellen

- **Getrennte Rechnungsprofile** für verschiedene Vereine und Auftraggeber, mit bestätigtem Löschen einschließlich Datenübersicht; fertige Rechnungen bleiben im Archiv gelöschter Profile erhalten.
- Eigene Absender-, Empfänger-, Steuer- und Zahlungsangaben sowie ein optionales Logo.
- Lokale Unterschriften je Profil: PNG-Import oder Zeichnen, Position und Größe in der PDF-Vorschau bearbeiten; unabhängige Unterschriftenstände je Rechnung.
- Jährliche Rechnungsnummern 01–12 je Profil, automatisch oder manuell mit optionalem Präfix.
- Bestätigte Startnummer beim Wechsel von außerhalb der App geschriebenen Rechnungen: beispielsweise mit 11 beginnen und danach automatisch 12 vergeben.
- Lückenprüfung und ausdrückliche Nummernkorrektur mit neuem PDF aus den gespeicherten Rechnungsangaben.
- Eigenes Rechnungsarchiv mit Abrechnungsjahr, optionalem Monatsfilter und Suche nach Rechnungsnummer oder historischem Empfänger; gespeicherte PDFs öffnen und herunterladen.
- Archivierte Profile auf diesem Gerät ausblenden und wieder einblenden oder nach Bestätigung endgültig samt Rechnungen und gespeicherten PDFs löschen. Exporte und Sicherungen bleiben erhalten; nicht entfernbare PDF-Dateien werden ausdrücklich gemeldet.
- Gelöschte Rechnungsnummern gezielt zur Wiederverwendung auswählen, auch wenn sie von der nächsten automatischen Nummer abweichen. Bestehende Rechnungen und der automatische Zähler werden dabei nicht umnummeriert.
- Popup mit allen zwölf Jahresnummern und ihrem Status: vergeben, außerhalb der App vergeben, gelöscht/gesperrt oder frei.

### Daten sichern und mitnehmen

Unter **Verwaltung / App-Einstellungen** erstellst du vollständige Sicherungen und exportierst Daten als CSV sowie gespeicherte Dokumente. Eine vollständige Sicherung umfasst alle Profile, die Datenbank, Einstellungen und PDFs. Die Wiederherstellung erfolgt bei beendeter App gemäß [Anleitung](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Installation.md).

Änderungen an Formularen bleiben beim Wechsel der Ansicht erhalten. Dauerhaft gespeichert werden sie über den jeweiligen Speichern-Button.

## Entwicklung

Der aktuelle Desktop-Quellcode liegt auf **[Entwicklung-App](https://github.com/macfloorball/Rechnungsverwaltung/tree/Entwicklung-App)**. Diese Startseite beschreibt die veröffentlichten Desktop-Pakete. Der Code auf `main` ist der ältere Webstand; seine [historische README](https://github.com/macfloorball/Rechnungsverwaltung/blob/aadea6c62dc69b513da6454866b6ba518bd77f3f/README.md) bleibt über den damaligen Commit verfügbar.

Die App verbindet **Electron**, ein **FastAPI-Backend**, **SQLite** und **ReportLab** mit einer Oberfläche aus HTML, CSS und JavaScript. Das Frontend wird lokal vom Backend ausgeliefert.

Für den Start aus dem Quellcode werden Python ab 3.10 und die Python-Abhängigkeiten benötigt. Für die Desktop-Entwicklung zusätzlich Node.js ab 22.12.0 und npm.

```bash
git clone --branch Entwicklung-App https://github.com/macfloorball/Rechnungsverwaltung.git
cd Rechnungsverwaltung
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Unter Windows aktivierst du die Umgebung mit `.venv\Scripts\activate`. Die Weboberfläche erreichst du anschließend unter **http://127.0.0.1:8000**.

Für die Desktop-Entwicklung mit aktivierter Python-Umgebung:

```bash
npm ci
npm run desktop:dev
```

Prüfungen:

```bash
python -m pytest
npm run desktop:check
```

Weitere Startmodi, Pfadkonfiguration, Architektur, Datenbankmigrationen, PDF-Abläufe und Releaseprozesse stehen in der [ausführlichen technischen Dokumentation](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Technische_Dokumentation.md). Die bisherigen technischen README-Inhalte bleiben dort erhalten.

## Dokumentation und Hilfe

| Thema | Dokument |
| --- | --- |
| Installation, Updates und Fehlerhilfe | [Installationsanleitung](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Installation.md) |
| Entwicklung und technische Hintergründe | [Technische Dokumentation](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Technische_Dokumentation.md) |
| Desktop-Veröffentlichung | [Release-Anleitung](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Desktop_Release_Einrichtung.md) |
| DNF-/RPM-Veröffentlichung | [Repository-Anleitung](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/Planung/Linux_RPM_Repository.md) |
| Fremdkomponenten und Lizenzhinweise | [Third-Party Notices](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/THIRD_PARTY_NOTICES.md) |
| Fehler und Verbesserungsvorschläge | [GitHub Issues](https://github.com/macfloorball/Rechnungsverwaltung/issues) |

## Datenschutz und lokaler Betrieb

Die Anwendung ist für den lokalen Betrieb gedacht und besitzt keine Benutzerkonten oder Anmeldung. Den Webserver nur an die lokale Loopback-Adresse binden und nicht ungeschützt im Netzwerk oder Internet bereitstellen. Datenbank, Rechnungen und Sicherungen können personenbezogene und finanzielle Angaben enthalten und gehören nicht ins Repository.

## Lizenz

Der eigene Projektcode steht unter der **[MIT-Lizenz](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/LICENSE)**. Fremdkomponenten behalten ihre jeweiligen Lizenzen; die Hinweise dazu stehen in [THIRD_PARTY_NOTICES.md](https://github.com/macfloorball/Rechnungsverwaltung/blob/Entwicklung-App/THIRD_PARTY_NOTICES.md).

### Jahresübersicht

Der Tab „Jahresübersicht“ zeigt für das aktive Profil alle zwölf Monatsbeträge und die Jahressumme des ausgewählten Abrechnungsjahres. Grundlage sind ausschließlich die gespeicherten Gesamtbeträge endgültiger Rechnungen; Vorschauen und noch nicht abgerechnete Trainings zählen nicht dazu. Die Zuordnung folgt dem Abrechnungsmonat, unabhängig vom Rechnungsdatum. Historische Abrechnungsjahre sind über die Jahresauswahl erreichbar.

PDF und CSV exportieren dieselbe Auswertung für das ausgewählte Profil und Jahr. CSV verwendet UTF-8 mit BOM, Semikolon und deutsche Dezimalbeträge für Excel/LibreOffice. „Abgerechneter Betrag“ beschreibt keine tatsächlichen Zahlungseingänge.
