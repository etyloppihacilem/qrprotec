/* QRProtec - front web : reassort note en poste (« Noter le réassort », « Faire le réassort »), vérif en cours
 * signalee sur les fiches, boutons « Vérif nécessaire » et « Vérif recommandée » de la gestion et des admins.
 */
'use strict';

// Pendant le poste, chacun note ce qu'il a utilise dans un lot (liste partagee par lot, un type d'item par ligne). La
// liste est suivie en direct par tous les fronts connectes (WebSocket /ws/restock : le serveur signale le changement,
// on relit le lot). Un lot avec une liste est orange « Réassort à faire » ; sur sa fiche, « Faire la vérif » se coupe
// en deux et laisse la place a « Faire le réassort » : meme ecran de scan, en disant de scanner chaque item ajoute, et
// le bouton du reassort envoie les scans (POST lots/<id>/restock/). Pendant une vérif en cours du lot (ou d'un lot qui
// le contient), pas de reassort : la vérif s'en charge, la fiche le dit.

const notes = { lot: null, types: [], rows: [], query: '', busy: false, refusal: '' };

// -- direct ---------------------------------------------------------------------------------------------------------

const restockLive = (() => {
  let socket = null;
  let retry = 0;
  let ping = 0;
  function connect() {
    if (socket || !('WebSocket' in window)) return;
    const current = new WebSocket(socketUrl('ws/restock'));
    socket = current;
    current.onopen = () => {
      retry = 0;
      clearInterval(ping);
      ping = setInterval(() => { if (current.readyState === WebSocket.OPEN) current.send('{"type":"ping"}'); }, PING_MS);
    };
    current.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch (e) { return; }
      if (message.type === 'changed') notesChanged(message.lots || []);
      else if (message.type === 'verifs') { state.liveVerifs = message.verifs || []; liveVerifsChanged(); }
    };
    current.onclose = () => {
      if (socket !== current) return;
      socket = null;
      clearInterval(ping);
      state.liveVerifs = null; // plus a jour : la fiche se fie au serveur (verif_live)
      setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++));
    };
  }
  return { connect };
})();

// Lots touches par un changement : ceux affiches (fiche, fenetre de la liste, ecran du reassort, liste de materiel)
// sont relus ; l'etat des lots sera recharge
function notesChanged(ids) {
  const touched = new Set(ids);
  state.lots = null;
  if (ficheOpen() && fiche.kind === 'lot' && fiche.lot && ficheLotIds(fiche.lot).some((id) => touched.has(id))) {
    refreshFiche();
  }
  if ($('#notes').open && notes.lot && touched.has(notes.lot.id)) loadNotes(notes.lot.id, false);
  if (state.restockMode && state.lot && sessionLots().some((lot) => touched.has(lot.id))) loadLot(state.lot.id, '', true).then(render);
  // liste de materiel ouverte (retour de poste : etape du reassort)
  if (lists.id && lists.list && lists.list.status !== 'draft') loadList(true);
}

function liveVerifsChanged() {
  if (ficheOpen() && fiche.kind === 'lot' && fiche.lot) renderFiche();
}

const ficheLotIds = (lot) => [lot.id, ...(lot.descendants || []).map((row) => row.id)];

function refreshFiche() {
  openFiche('lot', fiche.id, { key: fiche.key, seal: fiche.seal, push: false, label: fiche.label });
}

// Qui verifie ce lot ailleurs (vérif en cours du lot ou d'un lot qui le contient), '' sinon
function verifElsewhere(lot) {
  if (state.liveVerifs === null) return lot.verif_live || '';
  const ids = new Set([lot.id, ...(lot.path || []).map((parent) => parent.id)]);
  const found = state.liveVerifs.find((verif) => (verif.lots || []).some((id) => ids.has(id)));
  return found ? found.who || 'un secouriste' : '';
}

// Reassort note du lot et de ses sous-lots : [{lot, notes}]
function restockGroups(lot) {
  const rows = [lot, ...(lot.descendants || [])];
  return rows.filter((row) => (row.restock_notes || []).length).map((row) => ({ lot: row, notes: row.restock_notes }));
}
const restockTotal = (lot) => restockGroups(lot).reduce((sum, group) => sum + group.notes.reduce((n, row) => n + row.quantity, 0), 0);

// -- fiche du lot ---------------------------------------------------------------------------------------------------

// Lignes de la fiche : vérif en cours ailleurs, liste du reassort (avec le sous-lot quand il y en a plusieurs)
function ficheRestockParts(lot, current) {
  const who = current ? '' : verifElsewhere(lot);
  const groups = restockGroups(lot);
  const parts = [];
  if (who) parts.push(el('div', { class: 'verif-live' }, `▶ Vérif en cours (${who}) : le réassort se fera pendant la vérif.`));
  if (groups.length) {
    const many = groups.length > 1 || groups[0].lot.id !== lot.id;
    parts.push(el('div', { class: 'notes-box' },
      el('h3', {}, '🧾 Réassort à faire'),
      el('ul', {}, ...groups.flatMap((group) => group.notes.map((row) => el('li', {},
        el('span', {}, `${row.quantity} × ${row.type_name}` + (many ? ` (${group.lot.name})` : '')),
        el('span', { class: 'who' }, row.from_verif ? 'manquant à la vérif' : row.by)))))));
  }
  return parts;
}

// Boutons de la fiche : « Faire le réassort » a cote de la vérif, « Noter le réassort », « Vérif nécessaire » et
// « Vérif recommandée » (gestion, admin)
function ficheRestockButtons(lot, current, noVerif) {
  const who = current ? '' : verifElsewhere(lot);
  const restock = $('#fiche-restock');
  const can = !lot.storage && lot.active && !lot.is_sealed;
  restock.hidden = !(can && !who && !noVerif && restockTotal(lot) > 0 && state.restockMode !== lot.id);
  $('#fiche-launch-row').classList.toggle('split', !restock.hidden);
  setLabel(restock, 'restock', 'Faire le réassort');
  restock.onclick = () => startRestock(lot);
  const buttons = [];
  if (can && !who) buttons.push(notesButton(lot));
  if (canSeeStock() && lot.active && !lot.storage) {
    buttons.push(lot.verif_required
      ? el('button', { type: 'button', class: 'used-btn', onclick: () => markRequired(lot, false) }, icon('undo'),
        el('span', { class: 'used-text' }, el('span', {}, 'Retirer « Vérif nécessaire »'),
          el('span', { class: 'used-sub' }, `(demandée${lot.verif_required_by ? ' par ' + lot.verif_required_by : ''})`)))
      : el('button', { type: 'button', class: 'used-btn', onclick: () => markRequired(lot, true) }, icon('verif'),
        el('span', { class: 'used-text' }, el('span', {}, 'Vérif nécessaire'),
          el('span', { class: 'used-sub' }, '(le lot passe en rouge jusqu\'à une vérif complète)'))));
    if (state.usedButtonManagers && !lot.is_sealed) buttons.push(usedButton(lot));
  }
  return buttons;
}

function notesButton(lot) {
  const total = restockTotal(lot);
  return el('button', { type: 'button', class: 'used-btn', onclick: () => requireLogin('noter le réassort', () => openNotes(lot)) },
    icon('pencil'),
    el('span', { class: 'used-text' }, el('span', {}, 'Noter le réassort'),
      el('span', { class: 'used-sub' }, total ? `(${nb(total, 'item noté', 'items notés')} : ajouter ou corriger)`
        : '(le matériel que j\'ai utilisé, pour le remettre en fin de poste)')));
}

async function markRequired(lot, on) {
  if (on && !await confirmDialog(`Vérif nécessaire pour ${lot.name} ?`, 'Le lot (et ses sous-lots) passe en rouge jusqu\'à sa prochaine vérif complète.', 'Vérif nécessaire', 'warning')) return;
  try {
    const result = await api(`lots/${encodeURIComponent(lot.id)}/required/`, { user: badge(), on });
    toast(on ? `Vérif nécessaire : ${result.marked.join(', ')}.` : 'Demande de vérif retirée.');
    state.lots = null;
    refreshFiche();
  } catch (e) {
    toast(e.message, true);
  }
}

// -- fenetre « Noter le réassort » -------------------------------------------------------------------------------

async function openNotes(lot) {
  notes.lot = lot;
  notes.query = '';
  notes.rows = lot.restock_notes || [];
  notes.types = [];
  renderNotes();
  if (!$('#notes').open) $('#notes').showModal();
  await loadNotes(lot.id, true);
}

async function loadNotes(id, withTypes) {
  try {
    const result = await api(`lots/${encodeURIComponent(id)}/restock-notes/`, { user: badge() });
    if (!notes.lot || notes.lot.id !== id) return;
    notes.rows = result.notes;
    if (withTypes || !notes.types.length) notes.types = result.types || notes.types;
    notes.refusal = result.refusal || '';
    notes.lot = result.lot;
    renderNotes();
  } catch (e) {
    toast(e.message, true);
  }
}

async function changeNote(type, change) {
  if (notes.busy || !notes.lot) return;
  notes.busy = true;
  try {
    const result = await api(`lots/${encodeURIComponent(notes.lot.id)}/restock-notes/`, { user: badge(), type, ...change });
    notes.rows = result.notes;
    notes.lot = result.lot;
    feedback.good();
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
  }
  notes.busy = false;
  renderNotes();
}

function renderNotes() {
  const lot = notes.lot;
  if (!lot) return;
  const query = foldText(notes.query.trim());
  const noted = new Set(notes.rows.map((row) => row.type));
  const matches = !query ? notes.types.filter((row) => row.expected && !noted.has(row.type)).slice(0, 12)
    : notes.types.filter((row) => foldText(row.name).includes(query) || foldText(row.description || '').includes(query)).slice(0, 20);
  const search = el('input', { type: 'search', class: 'notes-search', placeholder: 'Chercher un item (compresses, gants…)',
    value: notes.query, autocomplete: 'off',
    oninput: (event) => { notes.query = event.target.value; renderNotes(); } });
  $('#notes-body').replaceChildren(
    el('div', { class: 'notes-head' },
      el('h2', {}, `🧾 Réassort de ${lot.name}`),
      el('p', {}, 'Ce qui a servi pendant le poste, à remettre dans le lot. La liste est partagée : les autres secouristes la voient et la complètent en direct.')),
    el('div', { class: 'notes-scroll' },
      notes.refusal ? el('div', { class: 'banner warn' }, notes.refusal) : '',
      notes.rows.length ? el('ul', { class: 'notes-rows' }, ...notes.rows.map((row) => el('li', {},
        el('div', { class: 'name' }, row.type_name, el('small', {}, row.from_verif ? 'manquant à la dernière vérif' : `noté par ${row.by}`)),
        el('button', { type: 'button', class: 'step', 'aria-label': 'Un de moins', disabled: notes.busy || null,
          onclick: () => changeNote(row.type, { add: -1 }) }, '−'),
        el('span', { class: 'qty' }, String(row.quantity)),
        el('button', { type: 'button', class: 'step', 'aria-label': 'Un de plus', disabled: notes.busy || null,
          onclick: () => changeNote(row.type, { add: 1 }) }, '+'))))
        : el('p', { class: 'notes-empty' }, 'Rien de noté pour l\'instant.'),
      notes.refusal ? '' : search,
      notes.refusal ? '' : el('ul', { class: 'notes-results' }, ...matches.map((row) => el('li', {
        class: row.expected ? 'expected' : '', onclick: () => { notes.query = ''; changeNote(row.type, { add: 1 }); } },
      `＋ ${row.name}`, row.expected ? '' : el('small', {}, ' (pas prévu dans ce lot)'))))),
    el('div', { class: 'notes-foot' },
      el('button', { type: 'button', class: 'primary', onclick: () => $('#notes').close() }, 'Terminé')));
  if (notes.query) {
    const input = $('#notes-body .notes-search');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }
}

$('#notes').addEventListener('close', () => {
  const lot = notes.lot;
  notes.lot = null;
  if (lot && ficheOpen() && fiche.kind === 'lot') refreshFiche();
});

// texte sans accents ni majuscules, pour chercher
const foldText = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// -- faire le reassort --------------------------------------------------------------------------------------------

// Ouvre l'ecran de scan du lot en mode reassort : comme la vérif, en disant de scanner chaque item ajoute
async function startRestock(lot) {
  if (state.lot && state.lotId !== lot.id && verifInProgress()
    && !await confirmDialog('Changer de lot ?', 'Une vérif est en cours sur un autre lot.', 'Faire le réassort')) return;
  state.restockMode = lot.id;
  await launchVerif(lot.id, fiche.keyCheck === 'valid' ? fiche.key : '', fiche.label);
  if (!state.lot || state.lot.id !== lot.id) { state.restockMode = ''; save(); return; }
  showInfo('warn', `Réassort de ${lot.name}`, 'Scannez chaque item que vous ajoutez au lot.');
  save();
  render();
}

const restockModeActive = () => !!state.restockMode && !!state.lot && state.restockMode === state.lot.id;

// Items scannes pendant le reassort qui ne sont pas deja dans le lot, par type
function restockScannedByType() {
  const known = knownIids();
  const counts = {};
  for (const entry of allScanned()) {
    if (entry.error || !entry.info) continue;
    const iids = entry.kind === 'item' ? [entry.iid] : entry.items || [];
    const fresh = iids.filter((iid) => !known.has(iid)).length;
    if (fresh) counts[entry.info.type] = (counts[entry.info.type] || 0) + fresh;
  }
  return counts;
}

// Bandeau de l'ecran de scan et bouton du reassort (appele a la fin de render)
function renderRestockMode() {
  const box = $('#restock-mode');
  const active = restockModeActive();
  box.hidden = !active;
  if (!active) return;
  const groups = restockGroups(state.lot);
  const scanned = restockScannedByType();
  const left = { ...scanned };
  const many = groups.length > 1 || (groups[0] && groups[0].lot.id !== state.lot.id);
  const lines = groups.flatMap((group) => group.notes.map((row) => {
    const done = Math.min(row.quantity, left[row.type] || 0);
    left[row.type] = (left[row.type] || 0) - done;
    return el('li', { class: done >= row.quantity ? 'done' : '' },
      el('span', {}, row.type_name + (many ? ` (${group.lot.name})` : '')), el('span', {}, `${done}/${row.quantity}`));
  }));
  const added = Object.values(scanned).reduce((sum, n) => sum + n, 0);
  box.replaceChildren(
    el('b', {}, `🧾 Réassort : scannez chaque item que vous ajoutez`),
    lines.length ? el('ul', {}, ...lines) : el('p', {}, 'Plus rien de noté : scannez ce que vous ajoutez au lot.'),
    el('button', { type: 'button', class: 'secondary', onclick: quitRestockMode }, 'Quitter le réassort'));
  if (state.busy) return;
  const button = $('#restock');
  button.hidden = false;
  setLabel(button, 'restock', added ? `Valider le réassort (${nb(added, 'item')})` : 'Terminer le réassort');
  button.title = 'Les items scannés vont dans le lot, ceux notés comme utilisés en sont retirés.';
}

function quitRestockMode() {
  state.restockMode = '';
  save();
  render();
}

async function finishRestock() {
  const lot = state.lot;
  if (!lot || state.busy) return;
  if (!await ensureIdentity()) return;
  const missing = blockers(true).filter((text) => !/item/.test(text));
  if (missing.length) { feedback.warn(); toast('Pour le réassort : ' + missing.join(', ') + '.', true); return; }
  const added = Object.values(restockScannedByType()).reduce((sum, n) => sum + n, 0);
  const total = restockTotal(lot);
  if (added < total && !await confirmDialog('Terminer le réassort ?', `${nb(total - added, 'item noté')} ${pl(total - added, 'n\'a', 'n\'ont')} pas été `
    + `${pl(total - added, 'scanné', 'scannés')} (plus rien dans le stock ?) : ${pl(total - added, 'il reste', 'ils restent')} sur la liste du réassort et le lot sera incomplet.`, 'Terminer', 'warning')) return;
  state.busy = true;
  render();
  try {
    const result = await api(`lots/${encodeURIComponent(lot.id)}/restock/`, {
      key: state.lotKey, labels: [...labeledIds()], ...identity(), items: entriesPayload(allScanned()).items,
    });
    state.scanned = [];
    state.restockMode = '';
    feedback.good();
    const refused = (result.refused || []).map((row) => `${iidLabel(row.iid)} (${row.reason})`);
    const lines = (result.lots || []).map((row) => `${row.name} : ${nb(row.added, 'item ajouté', 'items ajoutés')}`
      + (row.left ? `, ${row.left} encore à remettre` : ''));
    toast(`Réassort fait. ${lines.join(' · ')}.` + (refused.length ? ` Non ${pl(refused.length, 'ajouté', 'ajoutés')} : ${refused.join(', ')}.` : ''),
      refused.length > 0);
    state.busy = false;
    state.lots = null;
    await loadLot(lot.id, '', true);
  } catch (e) {
    state.busy = false;
    identityRefused(e);
    feedback.bad();
    toast('Réassort refusé : ' + e.message, true);
  }
  save();
  render();
}

// -- liste de materiel : etape du reassort au retour de poste ------------------------------------------------------

// La liste de reassort de la liste de materiel n'est que celle de chaque lot pris avec elle : une carte par lot, avec
// « Noter » et « Faire le réassort » (fiche du lot, puis l'ecran de scan)
function listRestockStep(list) {
  const rows = list.restock || [];
  if (list.template || !list.went_out) return '';
  const total = rows.reduce((sum, row) => sum + row.todo, 0);
  return el('div', { class: 'list-restock' },
    el('h3', {}, total ? `🧾 Réassort à faire (${nb(total, 'item')})` : '🧾 Réassort'),
    rows.length ? '' : el('p', { class: 'hint' }, 'Rien de noté. Si du matériel a servi, notez-le sur la fiche du lot (« Noter le réassort »), puis faites le réassort.'),
    ...rows.map((row) => el('div', { class: 'lot-notes' },
      el('b', {}, row.lot_name),
      el('ul', {}, ...row.notes.map((note) => el('li', {}, `${note.quantity} × ${note.type_name}`))),
      el('div', { class: 'actions' },
        el('button', { type: 'button', onclick: () => openFiche('lot', row.lot) }, 'Voir le lot'),
        el('button', { type: 'button', class: 'warning', onclick: () => restockFromList(row.lot) }, icon('restock'), 'Faire le réassort')))));
}

async function restockFromList(id) {
  await openFiche('lot', id);
  if (fiche.lot && fiche.lot.id === id && !$('#fiche-restock').hidden) startRestock(fiche.lot);
}

restockLive.connect();
