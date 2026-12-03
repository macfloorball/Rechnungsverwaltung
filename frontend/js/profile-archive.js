import { profileFetch as fetch } from './profiles.js';

export function initializeProfileArchive() {
  const list = document.querySelector('#archived-profiles-list');
  const invoices = document.querySelector('#archived-profile-invoices');
  const message = document.querySelector('#archived-profiles-message');
  const reload = document.querySelector('#reload-archived-profiles');
  const showHidden = document.querySelector('#show-hidden-archived-profiles');
  const dialog = document.querySelector('#archive-delete-dialog');
  const confirm = document.querySelector('#archive-delete-confirm');
  const confirmButton = document.querySelector('#confirm-archive-delete');
  const cancel = document.querySelector('#cancel-archive-delete');
  const deleteError = document.querySelector('#archive-delete-error');
  const hiddenKey = 'ttc.hiddenArchivedProfiles';
  let hidden = new Set();
  try {
    const stored = JSON.parse(localStorage.getItem(hiddenKey) || '[]');
    if (Array.isArray(stored)) hidden = new Set(stored.filter(Number.isInteger));
  } catch { /* The archive remains available without saved preferences. */ }
  let deletion = null;
  let deleting = false;
  let opening = false;
  let deleteTrigger = null;
  let version = 0;
  async function read(url, options = {}) {
    const response = await fetch(url, { cache: 'no-store', ...options });
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Archiv konnte nicht geladen werden.');
    return result;
  }
  async function openDeletion(profile, trigger) {
    if (opening || deleting || dialog.open) return;
    opening = true; trigger.disabled = true;
    try {
      deletion = await read(`/api/archived-profiles/${profile.id}/deletion`);
      deleteTrigger = trigger;
      document.querySelector('#archive-delete-summary').textContent = `Profil „${deletion.name}“: ${deletion.invoice_ids.length} Rechnung(en) mit allen Positionen und Unterschriftenständen sowie ${deletion.documents} zugehörige PDF-Datei(en) werden endgültig gelöscht.`;
      confirm.checked = false; deleteError.hidden = true;
      dialog.showModal(); cancel.focus();
    } catch (error) { message.textContent = error.message; deletion = null; }
    finally { opening = false; trigger.disabled = false; }
  }
  cancel.addEventListener('click', () => { if (!deleting) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    deletion = null;
    if (deleteTrigger?.isConnected) deleteTrigger.focus();
    else reload.focus();
  });
  document.querySelector('#archive-delete-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!deletion || deleting || !confirm.checked) return;
    deleting = true;
    confirmButton.disabled = cancel.disabled = confirm.disabled = reload.disabled = showHidden.disabled = true;
    deleteError.hidden = true;
    try {
      const result = await read(`/api/archived-profiles/${deletion.id}`, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...deletion, confirmed: true }),
      });
      hidden.delete(deletion.id);
      try { localStorage.setItem(hiddenKey, JSON.stringify([...hidden])); } catch { /* Deleted IDs cannot reappear. */ }
      dialog.close();
      await load();
      message.textContent = result.retained_documents.length
        ? `Profil und Rechnungen gelöscht. ${result.retained_documents.length} PDF-Datei(en) konnten nicht entfernt werden und liegen noch in der Dokumentenablage: ${result.retained_documents.join(', ')}`
        : 'Profil, Rechnungen und zugehörige gespeicherte PDFs wurden endgültig gelöscht.';
    } catch (error) {
      deleteError.textContent = error.message; deleteError.hidden = false;
    } finally {
      deleting = false;
      confirmButton.disabled = cancel.disabled = confirm.disabled = reload.disabled = showHidden.disabled = false;
    }
  });
  async function show(profile) {
    const requestVersion = ++version;
    message.textContent = 'Rechnungen werden geladen …'; invoices.replaceChildren();
    try {
      const rows = await read(`/api/archived-profiles/${profile.id}/invoices`);
      if (requestVersion !== version) return;
      message.textContent = `${profile.name}: ${rows.length} archivierte Rechnung(en). Schreibgeschützt.`;
      for (const invoice of rows) {
        const row = document.createElement('p'); row.className = 'invoice-history-actions';
        const description = document.createElement('span');
        description.textContent = `${invoice.year}-${String(invoice.month).padStart(2, '0')} · ${invoice.invoice_number || 'ohne Nummer'} · ${new Intl.NumberFormat('de-DE', {style:'currency',currency:'EUR'}).format(invoice.total_amount_cents / 100)} `;
        row.append(description);
        if (invoice.pdf_path) {
          const url = `/api/archived-profiles/${profile.id}/invoices/${invoice.id}/pdf`;
          const open = document.createElement('a'); open.href = url; open.target = '_blank'; open.rel = 'noopener'; open.textContent = 'Archivierte Rechnung öffnen';
          const download = document.createElement('a'); download.href = url; download.download = `Rechnung_${invoice.year}-${String(invoice.month).padStart(2,'0')}.pdf`; download.textContent = 'PDF herunterladen';
          row.append(open, download);
        } else {
          const missing = document.createElement('span'); missing.textContent = 'Kein gespeichertes PDF vorhanden.'; row.append(missing);
        }
        invoices.append(row);
      }
    } catch (error) { if (requestVersion === version) message.textContent = error.message; }
  }
  async function load() {
    const requestVersion = ++version;
    reload.disabled = true; message.textContent = 'Archiv wird geladen …';
    list.replaceChildren(); invoices.replaceChildren();
    try {
      const profiles = await read('/api/archived-profiles');
      if (requestVersion !== version) return;
      const visible = profiles.filter(profile => showHidden.checked || !hidden.has(profile.id));
      const hiddenCount = profiles.filter(profile => hidden.has(profile.id)).length;
      message.textContent = profiles.length ? `Ein archiviertes Profil auswählen.${hiddenCount ? ` ${hiddenCount} Profil(e) auf diesem Gerät ausgeblendet.` : ''}` : 'Keine gelöschten Profile im Archiv.';
      for (const profile of visible) {
        const row = document.createElement('div'); row.className = 'signature-actions';
        const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary-button';
        button.dataset.archivedProfile = profile.id;
        button.textContent = `${profile.name} (${profile.invoices} Rechnung(en))`;
        button.addEventListener('click', () => show(profile));
        const hide = document.createElement('button'); hide.type = 'button'; hide.className = 'secondary-button';
        hide.textContent = hidden.has(profile.id) ? 'Wieder einblenden' : 'Ausblenden';
        hide.setAttribute('aria-label', `${profile.name}: ${hide.textContent}`);
        hide.dataset.hideArchivedProfile = profile.id;
        hide.addEventListener('click', async () => {
          const next = new Set(hidden);
          if (next.has(profile.id)) next.delete(profile.id); else next.add(profile.id);
          try {
            localStorage.setItem(hiddenKey, JSON.stringify([...next]));
            hidden = next; await load(); showHidden.focus();
          } catch { message.textContent = 'Die ausgeblendeten Profile konnten auf diesem Gerät nicht gespeichert werden.'; }
        });
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'danger-button';
        remove.textContent = 'Endgültig löschen'; remove.dataset.deleteArchivedProfile = profile.id;
        remove.setAttribute('aria-label', `${profile.name}: Endgültig löschen`);
        remove.addEventListener('click', () => openDeletion(profile, remove));
        row.append(button, hide, remove); list.append(row);
      }
    } catch (error) { if (requestVersion === version) message.textContent = error.message; }
    finally { reload.disabled = false; }
  }
  showHidden.addEventListener('change', load);
  reload.addEventListener('click', load); load();
}
