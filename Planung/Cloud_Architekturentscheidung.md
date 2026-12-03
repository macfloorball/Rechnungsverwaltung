# ADR: Cloud-Synchronisierung der lokalen Desktop-App

Stand: 03.12.2026. Gehört zu [#87](https://github.com/macfloorball/Rechnungsverwaltung/issues/87)
und [#86](https://github.com/macfloorball/Rechnungsverwaltung/issues/86).

**Status: lokale technische Machbarkeit bestätigt; Produktionsentscheidung offen.**
Der Prototyp bestätigt Worker, native D1, Better Auth und privaten R2-Zugriff im
lokalen workerd. Die verbindliche Bedingung ohne laufende Kosten ist für den
Produktionsbetrieb noch nicht bestätigt. Kein Dienst wurde aktiviert und keine
produktive Datenmigration oder Desktop-Funktion geändert.

Verbindliche Nutzerentscheidung: **Kostenfreiheit hat Priorität 1**. Es gibt
noch keinen Cloudflare-Account und keine Ressourcen. Zuerst wird lokal
implementiert; die produktive Anbieterwahl erfolgt später gemeinsam anhand
recherchierter Vorschläge. Falls Kosten nötig würden, ist zuerst eine gemeinsame
Entscheidung erforderlich. Es gibt keine Freigabe für Zahlungsprofil oder Abonnement.

## Entscheidung und Grenzen

SQLite und lokale Dateien bleiben primäre Arbeitskopie; Cloud bleibt Opt-in.
Electron, FastAPI und bestehende Rechnungs-/PDF-Snapshots bleiben erhalten.
Cloud-Zugriff erfolgt später ausschließlich über eine stabile HTTPS-API mit
serverseitiger Session und Account-Prüfung. Desktop-Clients erhalten keine
Speicherdienst-Schlüssel. Der Cloudflare-Prototyp ist eine lokale Referenz,
keine produktive Anbieterfestlegung. In dieser Referenz hält D1 strukturierte
Daten und Sync-Metadaten, ein privater R2-Bucket die Dateien. Für #89 und folgende
werden Authentifizierung, Daten- und Objektspeicher über getrennte Schnittstellen
angebunden. Ein Anbieterwechsel kann dennoch Adapter- und Migrationsaufwand
verursachen. Stabile IDs, atomare lokale Outbox/Inbox,
optimistische Versionen und Tombstones sind Aufgaben der Folge-Issues.

Better Auth wird zunächst direkt mit der nativen D1-Bindung verwendet; ein
zusätzlicher Community-Adapter ist dafür nicht nötig. Die offizielle
[Better-Auth-Dokumentation](https://better-auth.com/blog/1-5) beschreibt diesen
Support und D1s fehlende interaktive Transaktionen. Auth-Instanzen sind im
Prototyp requestbezogen. Node-Kompatibilität, explizite Secrets und korrekte
Client-IP-Header folgen dem [Cloudflare-Guide von Better Auth](https://better-auth.com/docs/guides/cloudflare).
Es wird kein eventuell konsistenter KV-Cache als Session-Autorität eingeführt.

Alternative reine Cloud-Datenbank verworfen: Sie würde den Offline-Vertrag
verletzen. Kompletter Frameworkwechsel verworfen: Er löst kein Sync-Problem.
Ein eigener Server würde andere Betriebs-, Backup- und Kostenpflichten schaffen
und ist nicht als kostenfreie Alternative bestätigt. Ein späterer Wechsel des
Auth- oder Dateidienstes bleibt offen, falls die folgenden Blocker bestehen.
Die technische D1-Kompatibilität ist keine Entscheidung, diese Kostenbedingung
zu lockern oder Passworthashing zu schwächen.

## Nachweise und Reproduktion

Die [Bestandsaufnahme](Cloud_Bestandsaufnahme.md) dokumentiert den bestehenden
Desktop-Datenbestand. Der getrennte [Prototyp](../cloud/prototype/README.md)
enthält Lockfile, lokale Konfiguration, isolierte D1-Migration und ausführbare
Integrationstests. Ausführen im Unterverzeichnis `cloud/prototype`:

```bash
npm ci
npm test
npm run build:local
```

Am 03.12.2026 wurden mit Node 24.22.3 zwei Integrationstests erfolgreich im
lokalen workerd ausgeführt. Better Auth 1.7.29, Wrangler 4.171.0, Cloudflare
Vitest-Plugin 1.10.3 und Vitest 5.1.2 sind gepinnt. Zwei synthetische Accounts
registrieren sich, melden sich an und erhalten unabhängige D1-Sessions.
Accountfremde/anonyme Datei-Anfragen scheitern, lokale R2-Bytes und SHA-256
stimmen überein, Logout widerruft auch die zuvor gültige Session. Origin-,
Dateityp- und Größenprüfungen werden ausgeführt. Das Testverfahren entspricht
der [offiziellen Workers-Vitest-Integration](https://developers.cloudflare.com/workers/testing/vitest-integration/).
Es gibt keinen Cloud-Deployment- oder Produktionslastnachweis.

## Kosten und konkreter Freigabeblocker

| Dienst | Öffentlich dokumentiertes Freikontingent am Prüfdatum | Offener Punkt |
| --- | --- | --- |
| Workers Free | 100.000 Requests/Tag, 10 ms CPU je Aufruf | Auth mit normalem scrypt unter echter Free-CPU-Grenze prüfen |
| D1 Free | 5 Mio. gelesene und 100.000 geschriebene Zeilen/Tag, insgesamt 5 GB | Indizes, Abfragekosten und kontrolliertes Pausieren bei Limits nachweisen |
| R2 Standard | 10 GB-Monate, 1 Mio. Class-A- und 10 Mio. Class-B-Operationen/Monat | Darüber hinaus verbrauchsabhängige Kosten; keine bestätigte harte Null-Euro-Grenze |

Quellen: [Workers-Preise](https://developers.cloudflare.com/workers/platform/pricing/),
[D1-Preise](https://developers.cloudflare.com/d1/platform/pricing/) und
[R2-Preise](https://developers.cloudflare.com/r2/pricing/). Kontingente gelten
accountweit beziehungsweise für die dort beschriebenen Abrechnungsbereiche;
sie sind keine zusätzlichen Kontingente je App-Account. R2s Freikontingent gilt
für Standard, nicht für Infrequent Access. Preise und Bedingungen sind vor
Aktivierung erneut zu prüfen.

**B1 – R2-Abrechnung:** Laut [R2-Einrichtung](https://developers.cloudflare.com/r2/get-started/)
ist eine R2-Subscription über einen Checkout erforderlich; Nutzung wird monatlich
abgerechnet. Die gelesenen offiziellen Quellen bestätigen keine harte
R2-Kostensperre bei 0 Euro. App-interne Datei-/Requestlimits und Warnungen allein
garantieren bei Missbrauch, Parallelität oder Umgehung keine Kostenfreiheit.
Ohne belastbaren Nachweis einer harten Kostenbegrenzung darf dieses Zielsystem
unter der bestehenden Null-Euro-Bedingung nicht produktiv aktiviert werden.
Weder Checkout noch kostenpflichtige Ressourcen wurden angelegt.
Der [Cloudflare-Changelog vom 25.11.2026](https://developers.cloudflare.com/changelog/post/2026-11-25-activate-pay-as-you-go-cli-mcp/)
bestätigt R2 als Subscription mit verbrauchsabhängiger Abrechnung; für die dort
beschriebene CLI-Aktivierung ist ein Zahlungsprofil nötig. Die offiziellen
[Spending Limits](https://developers.cloudflare.com/billing/manage/spend-management/)
decken R2 ausdrücklich nicht ab und garantieren selbst für unterstützte Produkte
keinen maximalen Rechnungsbetrag. Ein Workers-Limit ist keine R2-Kostensperre.

**B2 – Auth-CPU:** Das normale Better-Auth-Passworthashing nutzt scrypt.
Der lokale Test bestätigt seine Funktion, misst aber kein produktives
Workers-Free-CPU-Budget. Vor Festlegung für #90 sind Signup, Login und
Fehlerpfade unter der tatsächlichen 10-ms-Grenze nachzuweisen. Kein Wechsel in
Workers Paid und keine reduzierten Hash-Parameter als stiller Workaround.

**B3 – Betrieb:** Es fehlen ein freigegebener Cloudflare-Testaccount,
nachgewiesene Plan-/Billingkonfiguration, EU-Ressourcen, Worker-Secrets und ein
unabhängiger Cloud-Backup-/Restore-Test. Aus lokalen Bindings folgt keine
bestätigte Produktionskonfiguration. Produktive Aktivierung bleibt nach #95
ausdrücklich freigabepflichtig.

## EU-Datenhaltung und Datenschutz

[D1-Jurisdiktion](https://developers.cloudflare.com/d1/configuration/data-location/)
`eu` muss bei Erstellung gewählt werden; ein bloßer Standort-Hinweis reicht
nicht. Sie betrifft Datenbankbetrieb und Speicherung, während Workers aus
anderen Regionen zugreifen können. Eine nachträgliche Umstellung derselben
Datenbank ist nicht zugesagt. [R2-Jurisdiktion](https://developers.cloudflare.com/r2/reference/data-location/)
`eu` betrifft Objektspeicherung und muss auch im Worker-Binding stehen.
Damit ist keine ausschließlich europäische Verarbeitung der ganzen Anwendung,
von Auth, Logs, Support oder Netzwerkmetadaten bewiesen.

**B4 – Verantwortlichkeiten und Verträge:** Vor Echtdaten sind verantwortlicher
Betreiber, Zwecke, Datenkategorien, Aufbewahrung, AV-Vertrag, Unterauftragsverarbeiter,
Drittlandtransfers und Datenschutzhinweise konkret festzulegen. Die veröffentlichten
[Cloudflare-DPA-Unterlagen](https://www.cloudflare.com/cloudflare-customer-dpa/)
und der [Trust Hub](https://www.cloudflare.com/trust-hub/privacy-and-data-protection/)
sind Ausgangspunkte dieser Prüfung, kein Nachweis eines für den vorgesehenen
Betreiber bereits abgeschlossenen oder ausreichend geprüften Vertrags.
Es wurde keine rechtliche Freigabe erteilt und kein Vertrag angenommen.

## Folgen für die nächsten Issues

#88 kann die lokale, vollständig offlinefähige Sync-Grundlage unabhängig von
einem Cloud-Konto entwickeln. #89/#90 müssen B1/B2 vor einer produktiven
Anbieterfestlegung auflösen; lokale Prototypen dürfen daran weiterarbeiten.
#91 importiert nur nach geprüftem Backup und ausdrücklicher Nutzerentscheidung.
#92 benötigt Upload-Status, Prüfsummen, Deduplizierung und verwaiste-Datei-Cleanup.
#93 schützt finale Rechnungen vor stiller Konfliktauflösung.
#94 begleitet diese Schritte mit Isolation, Kostenbegrenzung, Export/Löschung
und unabhängigem Restore; #95 darf ohne geklärte B1–B4 keine Cloud freischalten.

Die Abnahme von #87 bedeutet: Ist-Zustand und lokaler Nachweis sind verfügbar,
Blocker sind konkret dokumentiert. Sie bedeutet keine Abnahme der späteren
Cloud-Funktionen und keine zugesagte dauerhafte Kostenfreiheit.
