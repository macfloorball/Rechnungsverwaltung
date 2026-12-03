import { profileFetch as fetch, profileUrl } from "./profiles.js";
const weekdays = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
];
const maximumActivities = 10;
let activityRowSequence = 0;
const formLoadingStatuses = new WeakMap();
const monthFormatter = new Intl.DateTimeFormat("de-DE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dateFormatter = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});
const currencyFormatter = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "EUR",
});
const organizationFieldLabels = {
  email: "E-Mail-Adresse",
  recipient_email: "E-Mail-Adresse des Empfängers",
  iban: "IBAN",
  bic: "BIC",
  invoice_number_prefix: "Rechnungsnummern-Präfix",
  payment_due_days: "Zahlungsziel",
  logo_enabled: "Logo-Anzeige",
};

function element(tagName, text) {
  const node = document.createElement(tagName);
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function formatRequestErrorDetail(detail) {
  if (typeof detail === "string") {
    return detail;
  }
  if (!Array.isArray(detail)) {
    return null;
  }

  const messages = detail.flatMap((error) => {
    if (!error || typeof error.msg !== "string") {
      return [];
    }
    const location = Array.isArray(error.loc) ? error.loc.at(-1) : null;
    const label = typeof location === "string"
      ? organizationFieldLabels[location] || location
      : "";
    return [`${label ? `${label}: ` : ""}${error.msg}`];
  });
  return messages.length > 0
    ? `Bitte prüfe deine Eingaben: ${messages.join("; ")}`
    : null;
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    let detail = `Anfrage fehlgeschlagen (HTTP ${response.status}).`;
    try {
      const body = await response.json();
      detail = formatRequestErrorDetail(body.detail) || detail;
    } catch {
      // Keep the HTTP error when the server response is not JSON.
    }
    throw new Error(detail);
  }
  const data = await response.json();
  if (url === "/api/weekly-plan" && options?.method === "PUT") {
    data.sync = JSON.parse(response.headers.get("X-Weekly-Plan-Sync") || "null");
  }
  return data;
}

function showMessage(node, message) {
  node.textContent = message;
  node.hidden = false;
}

function buildActivityRow(activity) {
  const index = activityRowSequence++;
  const row = element("tr");
  if (activity.id !== undefined) {
    row.dataset.activityId = String(activity.id);
  }

  const nameCell = element("td");
  const nameLabel = element("label", `Tätigkeitsart ${index + 1}`);
  const nameInput = element("input");
  nameInput.type = "text";
  nameInput.id = `activity-name-${index + 1}`;
  nameInput.name = `activity-name-${index + 1}`;
  nameInput.required = true;
  nameInput.maxLength = 100;
  nameInput.value = activity.name || "";
  nameInput.autocomplete = "off";
  nameLabel.className = "visually-hidden";
  nameLabel.htmlFor = nameInput.id;
  nameCell.append(nameLabel, nameInput);

  const rateCell = element("td");
  const rateLabel = element("label", `Stundenpreis für Tätigkeitsart ${index + 1}`);
  const rateInput = element("input");
  rateInput.type = "number";
  rateInput.id = `activity-rate-${index + 1}`;
  rateInput.name = `activity-rate-${index + 1}`;
  rateInput.required = true;
  rateInput.min = "0";
  rateInput.max = "99999999.99";
  rateInput.step = "0.01";
  rateInput.inputMode = "decimal";
  rateInput.value = activity.id === undefined
    ? ""
    : (activity.hourly_rate_cents / 100).toFixed(2);
  rateLabel.className = "visually-hidden";
  rateLabel.htmlFor = rateInput.id;
  rateCell.append(rateLabel, rateInput);

  const activeCell = element("td");
  const activeLabel = element("label", "Aktiv");
  const activeInput = element("input");
  activeInput.type = "checkbox";
  activeInput.id = `activity-active-${index + 1}`;
  activeInput.name = `activity-active-${index + 1}`;
  activeInput.checked = activity.is_active === undefined ? true : Boolean(activity.is_active);
  activeLabel.className = "settings-checkbox-label";
  activeLabel.htmlFor = activeInput.id;
  activeCell.append(activeInput, activeLabel);
  const stateCell = element("td", activity.id === undefined ? "Neu – ungespeichert " : "Gespeichert");
  if (activity.id === undefined) {
    const discard = element("button", "Verwerfen");
    discard.type = "button";
    discard.className = "secondary-button";
    discard.addEventListener("click", () => {
      row.remove();
      updateActivityCapacity();
      document.querySelector("#add-activity").focus();
    });
    stateCell.append(discard);
  }
  row.append(nameCell, rateCell, activeCell, stateCell);
  return row;
}

function updateActivityCapacity() {
  const count = document.querySelector("#activity-settings-rows").rows.length;
  const button = document.querySelector("#add-activity");
  button.disabled = count >= maximumActivities;
  document.querySelector("#activity-capacity").textContent =
    `${count} von ${maximumActivities} Tätigkeiten${count >= maximumActivities ? " – Maximum erreicht, einschließlich deaktivierter Einträge." : ""}`;
  document.querySelector("#activity-empty").hidden = count !== 0;
}

function renderActivities(rows, activities) {
  rows.replaceChildren();
  for (const activity of activities) {
    rows.append(buildActivityRow(activity));
  }
  updateActivityCapacity();
}

// Parse decimal digits directly; no floating-point multiplication of euros.
function rateInCents(value) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents <= 9999999999 ? cents : null;
}

function activityOptions(activities, selectedId) {
  const options = activities.filter((activity) => activity.is_active || activity.id === selectedId).map((activity) => {
    const option = element(
      "option",
      activity.is_active ? activity.name : `${activity.name} (inaktiv)`,
    );
    option.value = String(activity.id);
    option.selected = activity.id === selectedId;
    return option;
  });
  return options;
}

function buildPlanRow(activities, entry = {}) {
  const row = element("div");
  row.className = "weekly-plan-row";
  if (entry.id !== undefined) {
    row.dataset.planId = String(entry.id);
  }

  const activitySelect = element("select");
  activitySelect.setAttribute("aria-label", "Tätigkeit");
  activitySelect.dataset.planActivity = "";
  for (const option of activityOptions(activities, entry.activity_type_id)) {
    activitySelect.append(option);
  }

  const hoursInput = element("input");
  hoursInput.type = "number";
  hoursInput.min = "1";
  hoursInput.max = "24";
  hoursInput.step = "1";
  hoursInput.value = entry.id === undefined ? "1" : String(entry.hours);
  hoursInput.setAttribute("aria-label", "Stunden");
  hoursInput.dataset.planHours = "";

  const activeLabel = element("label", "Aktiv");
  const activeInput = element("input");
  activeInput.type = "checkbox";
  activeInput.checked = entry.is_active === undefined ? true : Boolean(entry.is_active);
  activeInput.setAttribute("aria-label", "Planeintrag aktiv");
  activeInput.dataset.planActive = "";
  activeLabel.append(activeInput);

  const removeButton = element("button", "×");
  removeButton.type = "button";
  removeButton.className = "remove-plan-entry";
  removeButton.setAttribute("aria-label", "Planeintrag entfernen");
  removeButton.dataset.removePlanEntry = "";
  const repeatLabel = element("label", "Wiederholung");
  const repeatSelect = element("select");
  repeatSelect.setAttribute("aria-label", "Wiederholung");
  repeatSelect.dataset.planRepeat = "";
  repeatSelect.append(new Option("Jede Woche", "1"), new Option("Alle 2 Wochen", "2"));
  repeatSelect.value = String(entry.repeat_weeks ?? 1);
  repeatLabel.append(repeatSelect);
  const startLabel = element("label", "Erster Termin");
  const startInput = element("input");
  startInput.type = "date";
  startInput.setAttribute("aria-label", "Erster Termin");
  startInput.dataset.planStart = "";
  startInput.value = entry.start_date ?? "";
  startLabel.append(startInput);
  const updateRepeat = () => {
    startLabel.hidden = repeatSelect.value !== "2";
    startInput.required = repeatSelect.value === "2";
  };
  repeatSelect.addEventListener("change", updateRepeat);
  updateRepeat();
  row.append(activitySelect, hoursInput, repeatLabel, startLabel, activeLabel, removeButton);
  return row;
}

function renderWeeklyPlan(container, activities, entries) {
  container.replaceChildren();
  for (const [weekday, label] of weekdays.entries()) {
    const day = element("section");
    day.className = "weekly-plan-day";
    day.dataset.weekday = String(weekday);
    day.append(element("h4", label));
    const dayEntries = entries.filter((entry) => entry.weekday === weekday);
    for (const entry of dayEntries) {
      day.append(buildPlanRow(activities, entry));
    }
    const addButton = element("button", "＋ Tätigkeit hinzufügen");
    addButton.type = "button";
    addButton.className = "secondary-button weekly-plan-add";
    addButton.dataset.addPlanEntry = "";
    addButton.disabled = !activities.some((activity) => activity.is_active);
    day.append(addButton);
    container.append(day);
  }
}

function renderInvoices(rows, emptyMessage, invoices) {
  rows.replaceChildren();
  emptyMessage.hidden = invoices.length > 0;

  for (const invoice of invoices) {
    const row = element("tr");
    const month = new Date(0);
    month.setUTCFullYear(invoice.year, invoice.month - 1, 1);
    row.append(
      element("td", monthFormatter.format(month)),
      element(
        "td",
        dateFormatter.format(new Date(`${invoice.invoice_date}T00:00:00Z`)),
      ),
      element("td", invoice.invoice_number || "–"),
      element("td", invoice.recipient || "Unbekannt (kein gespeicherter Empfänger)"),
      element("td", currencyFormatter.format(invoice.total_amount_cents / 100)),
    );

    const actions = element("td");
    actions.className = "invoice-history-actions";
    if (invoice.pdf_path) {
      const pdfUrl = profileUrl(`/api/invoices/${invoice.id}/pdf`);
      const openLink = element("a", "Rechnung öffnen");
      openLink.href = pdfUrl;
      openLink.target = "_blank";
      openLink.rel = "noopener";
      const downloadLink = element("a", "PDF herunterladen");
      downloadLink.href = pdfUrl;
      downloadLink.download =
        `Rechnung_TTC_${String(invoice.year).padStart(4, "0")}-${String(invoice.month).padStart(2, "0")}.pdf`;
      actions.append(openLink, downloadLink);
    } else {
      actions.append(element("span", "Kein gespeichertes PDF vorhanden"));
    }
    const signatureButton = element('button', 'Unterschrift bearbeiten');
    signatureButton.type = 'button'; signatureButton.className = 'secondary-button';
    signatureButton.addEventListener('click', () => document.dispatchEvent(new CustomEvent('edit-invoice-signature', { detail: invoice.id })));
    actions.append(signatureButton);
    const correctionButton = element("button", "Nummer korrigieren");
    correctionButton.type = "button";
    correctionButton.className = "secondary-button";
    correctionButton.dataset.correctInvoice = String(invoice.id);
    actions.append(correctionButton);
    const deleteButton = element("button", "Rechnung löschen");
    deleteButton.type = "button";
    deleteButton.className = "secondary-button";
    deleteButton.dataset.deleteInvoice = String(invoice.id);
    actions.append(deleteButton);
    row.append(actions);
    rows.append(row);
  }
}

export function initializeSettings() {
  const activityForm = document.querySelector("#activity-settings-form");
  const activityRows = document.querySelector("#activity-settings-rows");
  const activityError = document.querySelector("#activity-settings-error");
  const activitySuccess = document.querySelector("#activity-settings-success");
  const saveActivitiesButton = document.querySelector("#save-activity-settings");
  const weeklyPlanForm = document.querySelector("#weekly-plan-form");
  const weeklyPlanDays = document.querySelector("#weekly-plan-days");
  const weeklyPlanError = document.querySelector("#weekly-plan-error");
  const weeklyPlanSuccess = document.querySelector("#weekly-plan-success");
  const savePlanButton = document.querySelector("#save-weekly-plan");
  const invoiceRows = document.querySelector("#saved-invoices-rows");
  const invoiceEmpty = document.querySelector("#saved-invoices-empty");
  const invoiceError = document.querySelector("#saved-invoices-error");
  const reloadInvoicesButton = document.querySelector("#reload-invoices");
  const organizationForm = document.querySelector("#organization-settings-form");
  const organizationError = document.querySelector("#organization-settings-error");
  const organizationSuccess = document.querySelector("#organization-settings-success");
  const saveOrganizationButton = document.querySelector("#save-organization-settings");
  const logoFileInput = document.querySelector("#organization-logo-file");
  const uploadLogoButton = document.querySelector("#upload-organization-logo");
  const deleteLogoButton = document.querySelector("#delete-organization-logo");
  const logoEnabledInput = organizationForm.querySelector('input[name="logo_enabled"]');
  const logoHint = document.querySelector("#organization-logo-hint");
  const logoPreview = document.querySelector("#organization-logo-preview");

  if (
    !(activityForm instanceof HTMLFormElement)
    || !(activityRows instanceof HTMLTableSectionElement)
    || !(activityError instanceof HTMLElement)
    || !(activitySuccess instanceof HTMLElement)
    || !(saveActivitiesButton instanceof HTMLButtonElement)
    || !(weeklyPlanForm instanceof HTMLFormElement)
    || !(weeklyPlanDays instanceof HTMLElement)
    || !(weeklyPlanError instanceof HTMLElement)
    || !(weeklyPlanSuccess instanceof HTMLElement)
    || !(savePlanButton instanceof HTMLButtonElement)
    || !(invoiceRows instanceof HTMLTableSectionElement)
    || !(invoiceEmpty instanceof HTMLElement)
    || !(invoiceError instanceof HTMLElement)
    || !(reloadInvoicesButton instanceof HTMLButtonElement)
    || !(organizationForm instanceof HTMLFormElement)
    || !(organizationError instanceof HTMLElement)
    || !(organizationSuccess instanceof HTMLElement)
    || !(saveOrganizationButton instanceof HTMLButtonElement)
    || !(logoFileInput instanceof HTMLInputElement)
    || !(uploadLogoButton instanceof HTMLButtonElement)
    || !(deleteLogoButton instanceof HTMLButtonElement)
    || !(logoEnabledInput instanceof HTMLInputElement)
    || !(logoHint instanceof HTMLElement)
    || !(logoPreview instanceof HTMLImageElement)
  ) {
    throw new Error("Einstellungen oder Rechnungsarchiv fehlen im HTML.");
  }

  const counterForm = document.querySelector("#invoice-counter-form");
  const counterYear = document.querySelector("#counter-year");
  const counterNext = document.querySelector("#counter-next");
  const counterSave = document.querySelector("#counter-save");
  const counterMessage = document.querySelector("#counter-message");
  const counterRelease = document.querySelector("#counter-release-number");
  const counterReleaseStatus = document.querySelector("#counter-release-status");
  const counterConfirm = document.querySelector("#counter-confirm-reuse");
  const counterOverview = document.querySelector("#counter-overview");
  const counterDialog = document.querySelector("#counter-overview-dialog");
  let counterState = null;
  const counterStart = document.querySelector("#counter-start");
  const counterExternal = document.querySelector("#counter-confirm-external");
  const counterStartSave = document.querySelector("#counter-start-save");
  const counterStartStatus = document.querySelector("#counter-start-status");
  function disableStartNumber() {
    counterStart.disabled = counterExternal.disabled = counterStartSave.disabled = true;
  }
  counterYear.value = new Date().getFullYear();
  let loadedYear = null;
  let counterVersion = 0;
  counterYear.addEventListener("input", () => {
    ++counterVersion;
    loadedYear = null; counterState = null;
    counterSave.disabled = counterRelease.disabled = counterConfirm.disabled = counterOverview.disabled = true;
    counterReleaseStatus.textContent = "Bitte den Nummernkreis für dieses Jahr neu laden.";
    disableStartNumber();
  });
  counterRelease.addEventListener("change", () => { counterConfirm.checked = false; });
  counterOverview.addEventListener("click", async () => {
    await loadCounter();
    if (!counterState || loadedYear !== Number(counterYear.value)) return;
    document.querySelector("#counter-overview-title").textContent = `Rechnungsnummern ${loadedYear}`;
    const rows = [];
    for (let serial = 1; serial <= 12; serial++) {
      const records = counterState.records.filter(record => record.serial === serial);
      let status = "Frei";
      if (records.length) status = `Vergeben: ${records.map(record => record.invoice_number).join(", ")}`;
      else if (serial < counterState.start_number) status = "Außerhalb der App vergeben";
      else if (counterState.retired_numbers.includes(serial)) status = "Gelöscht / gesperrt – ausdrückliche Freigabe erforderlich";
      else if (serial === counterState.next_number && counterState.release_required) status = "Früher gesperrt – ausdrückliche Freigabe erforderlich";
      else if (serial === counterState.next_number) status = "Frei – nächste automatische Nummer";
      rows.push(element("li", `${loadedYear}-${String(serial).padStart(2, "0")}: ${status}`));
    }
    for (const record of counterState.records.filter(record => !record.serial)) {
      rows.push(element("li", `Ungültige Bestandsnummer: ${record.invoice_number || "ohne Nummer"} (Rechnung ${record.id})`));
    }
    document.querySelector("#counter-overview-records").replaceChildren(...rows);
    counterDialog.showModal();
  });
  counterDialog.addEventListener("close", () => counterOverview.focus());
  async function loadCounter() {
    if (!counterYear.reportValidity()) return;
    const year = Number(counterYear.value);
    const version = ++counterVersion;
    loadedYear = null; counterState = null;
    counterSave.disabled = counterRelease.disabled = counterConfirm.disabled = counterOverview.disabled = true;
    disableStartNumber();
    document.querySelector("#counter-confirm-reuse").checked = false;
    try {
      const data = await requestJson(`/api/organization/invoice-counter/${year}`);
      if (version !== counterVersion || Number(counterYear.value) !== year) return;
      counterNext.value = data.next_number;
      counterNext.min = data.minimum_number;
      loadedYear = year;
      counterState = data;
      counterOverview.disabled = false;
      counterRelease.replaceChildren(...data.releasable_numbers.map(serial => {
        const option = element("option", `${year}-${String(serial).padStart(2, "0")}`);
        option.value = serial;
        return option;
      }));
      counterSave.disabled = counterRelease.disabled = counterConfirm.disabled = !data.releasable_numbers.length || data.records.some(record => !record.serial) || data.issues.some(issue => issue.startsWith("Doppelte"));
      counterReleaseStatus.textContent = !data.releasable_numbers.length
        ? "Keine gelöschte oder gesperrte Nummer muss freigegeben werden. Freie Nummern können direkt verwendet werden; bereits vergebene Nummern bleiben gesperrt."
        : counterSave.disabled
          ? "Bitte zuerst ungültige oder doppelte Bestandsnummern korrigieren."
          : "Wähle die gelöschte Nummer, die du erneut verwenden möchtest. Andere Nummern und vorhandene Rechnungen bleiben unverändert.";
      counterMessage.textContent = data.message;
      counterStart.value = data.start_number;
      counterExternal.checked = false;
      counterStart.disabled = counterExternal.disabled = counterStartSave.disabled = !data.start_number_editable;
      counterStartStatus.textContent = data.start_number_editable
        ? "Die Startnummer gilt nur für dieses Profil und das oben geladene Rechnungsjahr."
        : `Bestätigte Startnummer: ${String(data.start_number).padStart(2, "0")}. Eine Änderung ist nur vor der ersten endgültigen Rechnung ohne gesperrte Wiederverwendung möglich.${data.retired_numbers.length ? " Für gelöschte Nummern oben die gezielte Wiederverwendung freigeben." : ""}`;
      const records = document.querySelector("#counter-records");
      records.replaceChildren(...data.records.map(record => {
        const row = element("li");
        const button = element("button", `Rechnung ${record.invoice_number || "ohne Nummer"} korrigieren`);
        button.type = "button";
        button.dataset.correctInvoice = String(record.id);
        row.append(button);
        return row;
      }));
    } catch (error) { counterMessage.textContent = error.message; }
  }
  document.querySelector("#counter-load").addEventListener("click", loadCounter);
  counterForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!counterForm.reportValidity() || loadedYear !== Number(counterYear.value)) return;
    if (counterSave.disabled || !counterState?.releasable_numbers.includes(Number(counterRelease.value))) return;
    const year = loadedYear;
    if (!document.querySelector("#counter-confirm-reuse").checked) {
      counterMessage.textContent = "Bitte die Wiederverwendung ausdrücklich bestätigen.";
      return;
    }
    const releasedNumber = `${year}-${String(counterRelease.value).padStart(2, "0")}`;
    const selectedNumber = Number(counterRelease.value);
    const unlock = lockForm(counterForm);
    let releaseError = null;
    try {
      await requestJson(`/api/organization/invoice-counter/${year}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ next_number: selectedNumber, confirm_reuse: true }),
      });
      document.dispatchEvent(new Event("invoice-numbering-changed"));
    } catch (error) { releaseError = error.message; }
    finally {
      unlock();
      await loadCounter();
      if (releaseError) counterMessage.textContent = releaseError;
      else counterReleaseStatus.textContent = `${releasedNumber} wurde zur Wiederverwendung freigegeben. Du kannst diese Nummer jetzt manuell in der Rechnungsvorschau verwenden.`;
    }
  });
  counterStartSave.addEventListener("click", async () => {
    if (counterStartSave.disabled || loadedYear !== Number(counterYear.value) || !counterStart.reportValidity()) return;
    if (!counterExternal.checked) {
      counterStartStatus.textContent = "Bitte bestätigen, dass kleinere Nummern bereits außerhalb der App vergeben wurden.";
      counterExternal.focus();
      return;
    }
    const year = loadedYear;
    const startNumber = Number(counterStart.value);
    const unlock = lockForm(counterForm);
    let startError = null;
    try {
      await requestJson(`/api/organization/invoice-counter/${year}/start`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start_number: startNumber, confirm_external: true }),
      });
      document.dispatchEvent(new Event("invoice-numbering-changed"));
    } catch (error) { startError = error.message; }
    finally {
      unlock();
      await loadCounter();
      if (startError) {
        if (!counterStart.disabled) {
          counterStart.value = String(startNumber);
          counterExternal.checked = true;
        }
        counterStartStatus.textContent = startError;
      }
    }
  });
  loadCounter();

  let activities = [];
  let weeklyPlan = [];

  function setFormBusy(form, busy) {
    form.setAttribute("aria-busy", String(busy));
    let status = formLoadingStatuses.get(form);
    if (!status) {
      status = element("p", "Anfrage läuft …");
      status.setAttribute("data-settings-loading", "");
      status.setAttribute("role", "status");
      form.before(status);
      formLoadingStatuses.set(form, status);
    }
    status.hidden = !busy;
  }

  function lockForm(form) {
    const controls = [...form.querySelectorAll("input, textarea, select, button")];
    const disabled = controls.map((control) => control.disabled);
    controls.forEach((control) => { control.disabled = true; });
    setFormBusy(form, true);
    let locked = true;
    return () => {
      if (!locked) return;
      locked = false;
      controls.forEach((control, index) => { control.disabled = disabled[index]; });
      setFormBusy(form, false);
    };
  }

  function applyOrganizationSettings(settings, logoOnly = false) {
    for (const control of organizationForm.elements) {
      if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) {
        continue;
      }
      if (!control.name || control.type === "file" || (logoOnly && control.name !== "logo_enabled")) {
        continue;
      }
      if (control.type === "checkbox") {
        control.checked = settings[control.name] === true || settings[control.name] === 1;
      } else {
        control.value = settings[control.name] ?? "";
        if (control.name === "iban") control.value = control.value.replace(/\s/g, "").match(/.{1,4}/g)?.join(" ") || "";
      }
    }

    const logoAvailable = settings.logo_available === true;
    deleteLogoButton.disabled = !logoAvailable;
    logoEnabledInput.disabled = !logoAvailable;
    logoHint.hidden = logoAvailable;
    if (!logoAvailable) {
      logoEnabledInput.checked = false;
    }
    logoPreview.hidden = !logoAvailable;
    if (logoAvailable) {
      logoPreview.src = profileUrl(`/api/organization/logo?updated=${Date.now()}`);
    } else {
      logoPreview.removeAttribute("src");
    }
  }

  async function loadOrganizationSettings() {
    organizationError.hidden = true;
    const unlock = unlockOrganizationLoad;
    setFormBusy(organizationForm, true);
    try {
      const settings = await requestJson("/api/organization/settings");
      unlock();
      applyOrganizationSettings(settings);
    } catch (error) {
      showMessage(
        organizationError,
        error instanceof Error ? error.message : "Rechnungseinstellungen konnten nicht geladen werden.",
      );
      // Keep unloaded fields locked: a partial form must never overwrite saved data.
      setFormBusy(organizationForm, false);
      retryOrganization.hidden = false;
    }
  }

  organizationForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    organizationError.hidden = true;
    organizationSuccess.hidden = true;
    if (!organizationForm.reportValidity()) {
      return;
    }

    const payload = {};
    for (const control of organizationForm.elements) {
      if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) {
        continue;
      }
      if (!control.name || control.type === "file") {
        continue;
      }
      if (control.type === "checkbox") {
        payload[control.name] = control.checked;
      } else if (control.type === "number") {
        payload[control.name] = Number(control.value);
      } else {
        payload[control.name] = control.value.trim();
      }
    }

    const unlock = lockForm(organizationForm);
    try {
      const settings = await requestJson("/api/organization/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      unlock();
      applyOrganizationSettings(settings);
      showMessage(organizationSuccess, "Rechnungseinstellungen wurden gespeichert.");
    } catch (error) {
      showMessage(
        organizationError,
        error instanceof Error ? error.message : "Rechnungseinstellungen konnten nicht gespeichert werden.",
      );
    } finally {
      unlock();
    }
  });

  uploadLogoButton.addEventListener("click", async () => {
    organizationError.hidden = true;
    organizationSuccess.hidden = true;
    const file = logoFileInput.files?.[0];
    if (!file) {
      showMessage(organizationError, "Bitte wähle zuerst eine PNG- oder JPEG-Datei aus.");
      return;
    }
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      showMessage(organizationError, "Bitte wähle eine PNG- oder JPEG-Datei aus.");
      return;
    }
    if (file.size === 0 || file.size > 2_000_000) {
      showMessage(organizationError, "Das Logo muss kleiner als 2 MB sein.");
      return;
    }

    const unlock = lockForm(organizationForm);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.addEventListener("load", () => {
          if (typeof reader.result === "string") {
            resolve(reader.result);
          } else {
            reject(new Error("Die Logo-Datei konnte nicht gelesen werden."));
          }
        });
        reader.addEventListener("error", () => {
          reject(new Error("Die Logo-Datei konnte nicht gelesen werden."));
        });
        reader.readAsDataURL(file);
      });
      const encodedData = dataUrl.split(",", 2)[1];
      const settings = await requestJson("/api/organization/logo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          media_type: file.type,
          data_base64: encodedData,
        }),
      });
      unlock();
      applyOrganizationSettings(settings, true);
      logoFileInput.value = "";
      showMessage(organizationSuccess, "Logo wurde hochgeladen und für neue Rechnungen aktiviert.");
    } catch (error) {
      showMessage(
        organizationError,
        error instanceof Error ? error.message : "Logo konnte nicht hochgeladen werden.",
      );
    } finally {
      unlock();
    }
  });

  deleteLogoButton.addEventListener("click", async () => {
    organizationError.hidden = true;
    organizationSuccess.hidden = true;
    const unlock = lockForm(organizationForm);
    try {
      const settings = await requestJson("/api/organization/logo", {
        method: "DELETE",
      });
      unlock();
      applyOrganizationSettings(settings, true);
      showMessage(organizationSuccess, "Logo wurde entfernt. Bereits erstellte Rechnungen bleiben unverändert.");
    } catch (error) {
      showMessage(
        organizationError,
        error instanceof Error ? error.message : "Logo konnte nicht entfernt werden.",
      );
    } finally {
      unlock();
    }
  });

  document.querySelector("#add-activity").addEventListener("click", () => {
    if (activityRows.rows.length >= maximumActivities) return;
    const row = buildActivityRow({});
    activityRows.append(row);
    updateActivityCapacity();
    activitySuccess.hidden = true;
    row.querySelector("input").focus();
  });

  activityForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    activityError.hidden = true;
    activitySuccess.hidden = true;
    const payloadActivities = [];
    for (const row of activityRows.rows) {
      const nameInput = row.querySelector('input[type="text"]');
      const rateInput = row.querySelector('input[type="number"]');
      const activeInput = row.querySelector('input[type="checkbox"]');
      const name = nameInput.value.trim();
      const rateText = rateInput.value.trim();
      const id = row.dataset.activityId;

      if (!name || !rateText || !rateInput.validity.valid || rateInCents(rateText) === null) {
        showMessage(activityError, "Bitte fülle Bezeichnung und gültigen Stundenpreis je Tätigkeit aus.");
        return;
      }
      const activity = {
        name,
        hourly_rate_cents: rateInCents(rateText),
        is_active: activeInput.checked,
      };
      if (id) {
        activity.id = Number(id);
      }
      payloadActivities.push(activity);
    }

    if (payloadActivities.length > maximumActivities) {
      showMessage(activityError, "Es können höchstens zehn Tätigkeitsarten verwaltet werden.");
      return;
    }

    const unlock = lockForm(activityForm);
    try {
      const result = await requestJson("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activities: payloadActivities }),
      });
      activities = result.activities;
      renderActivities(activityRows, activities);
      // Refresh choices in place; retain unsaved additions, removals, hours and activation.
      for (const select of weeklyPlanDays.querySelectorAll("[data-plan-activity]")) {
        const selected = Number(select.value);
        select.replaceChildren(...activityOptions(activities, selected));
      }
      for (const button of weeklyPlanDays.querySelectorAll("[data-add-plan-entry]")) {
        button.disabled = !activities.some((activity) => activity.is_active);
      }
      document.dispatchEvent(new Event("activities-updated"));
      showMessage(activitySuccess, "Tätigkeiten und Preise wurden gespeichert.");
    } catch (error) {
      showMessage(
        activityError,
        error instanceof Error ? error.message : "Einstellungen konnten nicht gespeichert werden.",
      );
    } finally {
      unlock();
      updateActivityCapacity();
    }
  });

  weeklyPlanDays.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const day = target.closest(".weekly-plan-day");
    if (!(day instanceof HTMLElement)) {
      return;
    }
    if (target.closest("[data-add-plan-entry]")) {
      day.insertBefore(
        buildPlanRow(activities, {
          activity_type_id: activities.find((activity) => activity.is_active)?.id
            ?? activities[0]?.id,
          is_active: true,
        }),
        day.querySelector("[data-add-plan-entry]"),
      );
    } else if (target.closest("[data-remove-plan-entry]")) {
      target.closest(".weekly-plan-row")?.remove();
    }
  });

  weeklyPlanForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    weeklyPlanError.hidden = true;
    weeklyPlanSuccess.hidden = true;
    const entries = [];
    for (const day of weeklyPlanDays.querySelectorAll(".weekly-plan-day")) {
      const weekday = Number(day.dataset.weekday);
      for (const row of day.querySelectorAll(".weekly-plan-row")) {
        const activitySelect = row.querySelector("[data-plan-activity]");
        const hoursInput = row.querySelector("[data-plan-hours]");
        const activeInput = row.querySelector("[data-plan-active]");
        const hours = Number(hoursInput.value);
        if (
          !activitySelect.value
          || !hoursInput.validity.valid
          || !Number.isInteger(hours)
        ) {
          showMessage(weeklyPlanError, `Bitte prüfe Tätigkeit und Stunden im Eintrag für ${weekdays[weekday]}.`);
          return;
        }
        const entry = {
          weekday,
          activity_type_id: Number(activitySelect.value),
          hours,
          is_active: activeInput.checked,
          repeat_weeks: Number(row.querySelector("[data-plan-repeat]").value),
          start_date: row.querySelector("[data-plan-start]").value || null,
        };
        if (row.dataset.planId) {
          entry.id = Number(row.dataset.planId);
        }
        entries.push(entry);
      }
    }

    const unlock = lockForm(weeklyPlanForm);
    try {
      weeklyPlan = await requestJson("/api/weekly-plan", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entries),
      });
      unlock();
      renderWeeklyPlan(weeklyPlanDays, activities, weeklyPlan);
      document.dispatchEvent(new Event("weekly-plan-updated"));
      const sync = weeklyPlan.sync;
      showMessage(weeklyPlanSuccess, sync
        ? `Wochenplan gespeichert: ${sync.added} Termine ergänzt, ${sync.removed} entfernt, ${sync.updated} aktualisiert. ${sync.preserved} zukünftige Ausnahmen wegen Bearbeitung, Schutz oder unbekannter Änderungshistorie erhalten.`
        : "Wochenplan gespeichert.");
    } catch (error) {
      showMessage(
        weeklyPlanError,
        error instanceof Error ? error.message : "Trainingsplan konnte nicht gespeichert werden.",
      );
    } finally {
      unlock();
    }
  });

  let invoices = [];
  const archiveYear = document.querySelector("#archive-year");
  const archiveMonth = document.querySelector("#archive-month");
  const archiveSearch = document.querySelector("#archive-search");
  const invoiceStatus = document.querySelector("#saved-invoices-status");
  const currentYear = new Date().getFullYear();
  archiveYear.add(new Option(String(currentYear), String(currentYear)));
  for (let month = 1; month <= 12; month++) {
    archiveMonth.add(new Option(monthFormatter.format(new Date(Date.UTC(2000, month - 1, 1))).replace(/\s*2000/, ""), String(month)));
  }
  let invoicesLoaded = false;
  function showArchiveInvoices() {
    if (!invoicesLoaded) return;
    const year = Number(archiveYear.value);
    const month = Number(archiveMonth.value);
    const query = archiveSearch.value.trim().toLocaleLowerCase("de-DE");
    const filtered = invoices.filter(invoice => invoice.year === year
      && (!month || invoice.month === month)
      && (!query || [invoice.invoice_number, invoice.recipient].some(value =>
        (value || "").toLocaleLowerCase("de-DE").includes(query))));
    renderInvoices(invoiceRows, invoiceEmpty, filtered);
    invoiceEmpty.textContent = query || month
      ? "Keine Rechnungen für diese Filter gefunden."
      : "Für dieses Abrechnungsjahr wurde noch keine endgültige Rechnung gespeichert.";
  }
  archiveYear.addEventListener("change", showArchiveInvoices);
  archiveMonth.addEventListener("change", showArchiveInvoices);
  archiveSearch.addEventListener("input", showArchiveInvoices);
  let invoiceRequest = 0;
  async function loadInvoices() {
    const request = ++invoiceRequest;
    invoicesLoaded = false;
    invoices = [];
    invoiceRows.replaceChildren();
    invoiceEmpty.hidden = true;
    invoiceError.hidden = true;
    invoiceStatus.hidden = false;
    invoiceRows.closest("table").setAttribute("aria-busy", "true");
    reloadInvoicesButton.disabled = true;
    try {
      const result = await requestJson("/api/invoices");
      if (request !== invoiceRequest) return;
      invoices = result;
      const selected = Number(archiveYear.value);
      const years = [...new Set([currentYear, selected, ...invoices.map(invoice => invoice.year)])].sort((a, b) => b - a);
      archiveYear.replaceChildren(...years.map(year => new Option(String(year), String(year))));
      archiveYear.value = String(selected);
      invoicesLoaded = true;
      showArchiveInvoices();
    } catch (error) {
      if (request !== invoiceRequest) return;
      showMessage(invoiceError, error instanceof Error ? error.message : "Rechnungen konnten nicht geladen werden.");
    } finally {
      if (request === invoiceRequest) {
        reloadInvoicesButton.disabled = false;
        invoiceStatus.hidden = true;
        invoiceRows.closest("table").setAttribute("aria-busy", "false");
      }
    }
  }

  const numberDialog = document.querySelector("#invoice-number-dialog");
  const numberForm = document.querySelector("#invoice-number-form");
  const numberInput = document.querySelector("#corrected-invoice-number");
  const numberError = document.querySelector("#invoice-number-error");
  const numberCancel = document.querySelector("#cancel-number-correction");
  let correcting = null;
  let correctionSaving = false;
  function openCorrection(event) {
    const button = event.target.closest?.("[data-correct-invoice]");
    if (!button || correcting) return;
    const invoice = invoices.find(invoice => invoice.id === Number(button.dataset.correctInvoice));
    if (!invoice) { counterMessage.textContent = "Bitte zuerst die gespeicherten Rechnungen neu laden."; return; }
    correcting = { invoice, button };
    numberForm.reset();
    numberError.textContent = "";
    numberInput.value = invoice.invoice_number || "";
    document.querySelector("#invoice-number-context").textContent = `Rechnung ${invoice.invoice_number || "ohne Nummer"}, Rechnungsdatum ${invoice.invoice_date}, Leistungsmonat ${invoice.year}-${String(invoice.month).padStart(2, "0")}. Zulässig: Jahr des Rechnungsdatums, laufende Nummer 01–12, optional mit konfiguriertem Präfix.`;
    numberDialog.showModal();
    numberInput.focus();
  }
  invoiceRows.addEventListener("click", openCorrection);
  document.querySelector("#counter-records").addEventListener("click", openCorrection);
  numberCancel.addEventListener("click", () => { if (!correctionSaving) numberDialog.close(); });
  numberDialog.addEventListener("cancel", event => { if (correctionSaving) event.preventDefault(); });
  numberDialog.addEventListener("close", () => { const button = correcting?.button; correcting = null; button?.focus(); });
  numberForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!correcting || correctionSaving || !numberForm.reportValidity()) return;
    correctionSaving = true;
    const target = correcting.invoice;
    const unlock = lockForm(numberForm);
    try {
      const result = await requestJson(`/api/invoices/${target.id}/number`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoice_number: numberInput.value.trim(), expected_invoice_number: target.invoice_number, confirmed: true }),
      });
      numberDialog.close();
      await loadInvoices();
      await loadCounter();
      if (result.retained_previous_document) counterMessage.textContent += " Die vorherige PDF konnte nicht sicher entfernt werden und bleibt erhalten.";
      document.dispatchEvent(new Event("invoice-numbering-changed"));
    } catch (error) { numberError.textContent = error.message; }
    finally { correctionSaving = false; unlock(); }
  });

  invoiceRows.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const deleteButton = target.closest("[data-delete-invoice]");
    if (!(deleteButton instanceof HTMLButtonElement)) {
      return;
    }
    if (!window.confirm("Soll diese endgültige Rechnung einschließlich der PDF-Datei gelöscht werden?")) {
      return;
    }

    deleteButton.disabled = true;
    invoiceError.hidden = true;
    try {
      const response = await fetch(
        `/api/invoices/${deleteButton.dataset.deleteInvoice}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        let detail = `Rechnung konnte nicht gelöscht werden (HTTP ${response.status}).`;
        try {
          const body = await response.json();
          detail = formatRequestErrorDetail(body.detail) || detail;
        } catch {
          // Keep the HTTP error when the server response is not JSON.
        }
        throw new Error(detail);
      }
      await loadInvoices();
      await loadCounter();
      document.dispatchEvent(new Event("invoice-numbering-changed"));
    } catch (error) {
      showMessage(
        invoiceError,
        error instanceof Error ? error.message : "Rechnung konnte nicht gelöscht werden.",
      );
    } finally {
      deleteButton.disabled = false;
    }
  });

  reloadInvoicesButton.addEventListener("click", loadInvoices);
  document.addEventListener("invoice-created", () => { loadInvoices(); loadCounter(); });
  function retryButton(after, label, action) {
    const button = element("button", label);
    button.type = "button";
    button.className = "secondary-button";
    button.hidden = true;
    after.after(button);
    button.addEventListener("click", () => { button.hidden = true; action(); });
    return button;
  }
  // Retry controls live outside locked forms and remain available after initial errors.
  const retryOrganization = retryButton(organizationForm, "Rechnungseinstellungen erneut laden", loadOrganizationSettings);
  const retryActivities = retryButton(activityForm, "Tätigkeiten und Wochenplan erneut laden", loadPlanSettings);
  const retryPlan = retryButton(weeklyPlanForm, "Tätigkeiten und Wochenplan erneut laden", loadPlanSettings);
  const unlockActivities = lockForm(activityForm);
  const unlockPlan = lockForm(weeklyPlanForm);
  async function loadPlanSettings() {
    retryActivities.hidden = true;
    retryPlan.hidden = true;
    setFormBusy(activityForm, true);
    setFormBusy(weeklyPlanForm, true);
    activityError.hidden = true;
    weeklyPlanError.hidden = true;
    try {
      const [result, entries] = await Promise.all([
        requestJson("/api/settings"), requestJson("/api/weekly-plan"),
      ]);
      activities = result.activities;
      weeklyPlan = entries;
      unlockActivities();
      unlockPlan();
      renderActivities(activityRows, activities);
      renderWeeklyPlan(weeklyPlanDays, activities, weeklyPlan);
    } catch (error) {
      showMessage(activityError, error.message || "Einstellungen konnten nicht geladen werden.");
      showMessage(weeklyPlanError, error.message || "Wochenplan konnte nicht geladen werden.");
      setFormBusy(activityForm, false);
      setFormBusy(weeklyPlanForm, false);
      retryActivities.hidden = false;
      retryPlan.hidden = false;
    }
  }
  const unlockOrganizationLoad = lockForm(organizationForm);
  loadOrganizationSettings();
  loadPlanSettings();

  loadInvoices();
}
