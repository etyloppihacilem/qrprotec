'use strict';

// Menu « ⋯ » des fiches d'un lot ou d'un item, pour la gestion et les admins (Hippolyte, 2026-12-13 : la fiche du
// lot etait encombree en gestion et admin). Ce qui ne sert pas d'un regard y passe : historique recent, détails du
// lot (toutes les dates, lot global, credit du reassort...), fiche PDF, rapport daté, « Vérif nécessaire » et
// « J'ai utilisé du matériel ». L'historique et les détails sont des sous-ecrans de la fiche (pas des popups) : une
// entree d'historique du navigateur chacun ({ ficheView }), le retour ramene a la fiche (login.js popstate).

const FICHE_VIEWS = { history: 'Historique récent', info: 'Détails du lot', seal: 'Sceller le lot' };
const ficheMenuButton = $('#fiche-menu-btn');
const ficheMenuBox = $('#fiche-menu');
setLabel(ficheMenuButton, 'more', '');

function ficheMenuEntries() {
  if (!detailed() || fiche.error || fiche.offline) return [];
  const lot = fiche.kind === 'lot' ? fiche.lot : null;
  const item = fiche.kind === 'item' ? fiche.item : null;
  if (!lot && !item) return [];
  const entries = [{ icon: 'history', label: 'Historique récent', sub: lot ? 'Vérifs, réassorts, entrées et sorties'
    : 'Cet item et le stock de son type', run: () => openFicheView('history') }];
  if (!lot) return entries;
  entries.push({ icon: 'info', label: 'Détails du lot', sub: 'Toutes les dates, lot global, scellé, réassort', run: () => openFicheView('info') });
  entries.push({ icon: 'template', label: 'Fiche PDF', sub: "Fiche d'inventaire papier",
    run: () => window.open(new URL(`lots/${encodeURIComponent(lot.id)}/sheet.pdf`, API).href, '_blank', 'noopener') });
  // admins : rapport d'etat du lot a une date donnee (PDF a certifier et signer)
  if (isAdmin()) entries.push({ icon: 'check', label: 'Rapport daté', sub: 'État du lot à une date donnée (PDF à certifier)', run: () => openStateReport(lot) });
  // comme la Gestion des lots du poste : nouveau scelle, ses deux etiquettes imprimees au poste (Hippolyte, 2026-12-13)
  if (canSeeStock() && lot.active && !lot.storage && !lot.is_sealed) {
    entries.push({ icon: 'check', label: 'Sceller le lot', sub: 'Étiquettes du scellé et d\'ouverture imprimées au poste',
      run: () => openFicheView('seal') });
  }
  entries.push(...lotManageActions(lot).map((action) => ({ ...action, warn: true })));
  return entries;
}

// A chaque rendu de la fiche : le bouton « ⋯ » n'apparait que s'il y a quelque chose dedans, et pas sur un sous-ecran
function syncFicheMenu() {
  ficheMenuButton.hidden = !!fiche.view || !ficheMenuEntries().length;
  if (ficheMenuButton.hidden) closeFicheMenu();
}

function openFicheMenu() {
  const entries = ficheMenuEntries();
  if (!entries.length) return;
  const items = entries.map((entry, index) => [
    // les demandes sur le lot (vérif nécessaire, lot utilise) a part, sous un filet
    index && entry.warn && !entries[index - 1].warn ? el('div', { class: 'fiche-menu-sep', role: 'separator' }) : '',
    el('button', { type: 'button', role: 'menuitem', class: 'fiche-menu-item',
      onclick: () => { closeFicheMenu(); entry.run(); } },
    icon(entry.icon), el('span', { class: 'fiche-menu-text' }, el('span', {}, entry.label),
      entry.sub ? el('span', { class: 'fiche-menu-sub' }, entry.sub) : '')),
  ]).flat();
  ficheMenuBox.replaceChildren(...items);
  ficheMenuBox.hidden = false;
  ficheMenuButton.setAttribute('aria-expanded', 'true');
  const first = ficheMenuBox.querySelector('button');
  if (first) first.focus({ preventScroll: true });
}

function closeFicheMenu() {
  if (ficheMenuBox.hidden) return;
  ficheMenuBox.hidden = true;
  ficheMenuButton.setAttribute('aria-expanded', 'false');
}

ficheMenuButton.addEventListener('click', (event) => {
  event.stopPropagation();
  if (ficheMenuBox.hidden) openFicheMenu(); else closeFicheMenu();
});
document.addEventListener('click', (event) => {
  if (!ficheMenuBox.hidden && !ficheMenuBox.contains(event.target)) closeFicheMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !ficheMenuBox.hidden) { closeFicheMenu(); ficheMenuButton.focus(); }
});

// ---- sous-ecrans de la fiche ------------------------------------------------------------------------------------

function openFicheView(view) {
  pushApp(location.href, { ficheView: view });
  setFicheView(view);
}

// Sous-ecran affiche (ou '' : la fiche) ; appele aussi par le retour du navigateur sur la meme fiche (login.js)
function setFicheView(view) {
  fiche.view = view || '';
  fiche.hist = null;
  fiche.sealing = null;
  renderFiche();
  $('#fiche-body').scrollTop = 0;
  if (fiche.view) ficheViewLoaded();
}

// Meme fiche deja ouverte et chargee : le retour du navigateur change seulement de sous-ecran (pas de rechargement)
function ficheSameRoute(kind, id) {
  return ficheOpen() && fiche.kind === kind && fiche.id === id && !fiche.error && !!(fiche.lot || fiche.item);
}

// Fiche chargee sur un sous-ecran : l'historique se charge
function ficheViewLoaded() {
  if (fiche.view === 'history' && !fiche.hist && (fiche.lot || fiche.item)) {
    fiche.hist = { tab: fiche.kind === 'lot' ? 'operations' : 'item', data: {}, loading: false, error: '' };
    loadFicheHistory();
  }
  if (fiche.view === 'seal' && fiche.lot && !fiche.sealing) loadSealCheck();
}

function renderFicheView(body) {
  const name = fiche.lot ? fiche.lot.name : fiche.item.type_name;
  const head = el('div', { class: 'fiche-view-head' }, el('h2', {}, FICHE_VIEWS[fiche.view] || ''), el('div', { class: 'sub' }, name));
  if (fiche.view === 'info' && fiche.lot) body.replaceChildren(head, ...lotInfoParts(fiche.lot));
  else if (fiche.view === 'history') body.replaceChildren(head, ...historyParts());
  else if (fiche.view === 'seal' && fiche.lot) body.replaceChildren(head, ...sealViewParts(fiche.lot));
  else body.replaceChildren(head);
}

// ---- sceller le lot ------------------------------------------------------------------------------------------------
// Comme « Sceller le lot » de la Gestion des lots du poste, depuis le telephone : les deux etiquettes du nouveau scelle
// (celle du scelle, celle d'ouverture) partent au poste, le lot est scelle quand elles s'impriment (label_prints.py).
// Lot incomplet ou jamais vérifié : « Sceller quand même », comme au poste.

async function loadSealCheck() {
  const token = fiche.token;
  const sealing = fiche.sealing = { loading: true, blocker: '', pending: null, error: '', busy: false, sent: null };
  renderFiche();
  try {
    const data = await api(`lots/${encodeURIComponent(fiche.id)}/seal-labels/`, { user: badge(), check: true });
    if (fiche.token !== token || fiche.sealing !== sealing) return;
    sealing.blocker = data.blocker || '';
    sealing.pending = data.pending || null;
  } catch (e) {
    if (fiche.token !== token || fiche.sealing !== sealing) return;
    sealing.error = e.message;
  }
  sealing.loading = false;
  if (fiche.view === 'seal') renderFiche();
}

function sealViewParts(lot) {
  const sealing = fiche.sealing || { loading: true };
  if (sealing.loading) return [el('p', { class: 'sub' }, 'Chargement…')];
  if (sealing.error) return [el('p', { class: 'error' }, sealing.error)];
  const steps = el('ol', { class: 'seal-steps' },
    el('li', {}, 'Faites une vérif complète du lot.'),
    el('li', {}, 'Envoyez les deux étiquettes au poste, puis lancez l\'impression dans « Impressions en attente » : '
      + 'le lot est scellé à ce moment-là.'),
    el('li', {}, 'Rangez l\'étiquette d\'ouverture dans le lot, fermez-le avec le scellé et collez l\'étiquette du scellé dessus.'));
  return [
    sealSendCard(lot, { blocker: sealing.blocker, pending: sealing.pending, sent: sealing.sent,
      onSent: (row) => { sealing.sent = row; sealing.pending = null; renderFiche(); } }),
    el('h3', {}, 'Comment sceller'),
    steps,
    el('p', { class: 'sub' }, 'Un lot scellé est valide sans vérif tant que le scellé est intact. Scanner l\'étiquette '
      + 'd\'ouverture ouvre le scellé.'),
  ];
}

// Bloc commun (sous-ecran « Sceller le lot », comptes rendus de vérif) : numero du scelle, envoi des deux etiquettes
// au poste. blocker : lot incomplet (« Sceller quand même ») ; pending : demande deja en attente (remplacee) ; sent :
// demande envoyee, on dit quoi faire ensuite. onSent(demande) : apres l'envoi.
function sealSendCard(lot, { blocker = '', pending = null, sent = null, onSent = () => {} } = {}) {
  if (sent) {
    return el('div', { class: 'seal-send done' },
      el('b', {}, `✓ Étiquettes du scellé de ${lot.name} envoyées au poste` + (sent.seal_number ? ` (n°${sent.seal_number})` : '')),
      el('p', {}, 'Lancez l\'impression dans « Impressions en attente » du poste : le lot est scellé à ce moment-là. '
        + 'Rangez l\'étiquette d\'ouverture dans le lot et collez l\'autre sur le scellé.'));
  }
  const input = el('input', { type: 'text', maxlength: '32', placeholder: 'facultatif', 'aria-label': 'Numéro du scellé',
    value: pending ? pending.seal_number || '' : '' });
  const button = el('button', { type: 'button', class: blocker ? 'secondary' : 'primary' },
    blocker ? 'Sceller quand même' : 'Envoyer les 2 étiquettes au poste');
  button.onclick = async () => {
    if (blocker && !await confirmDialog(`Sceller ${lot.name} quand même ?`, `${blocker}. Le lot sera scellé tel quel `
      + 'quand ses étiquettes s\'imprimeront au poste.', 'Sceller quand même', 'warning')) return;
    button.disabled = true;
    try {
      const result = await api(`lots/${encodeURIComponent(lot.id)}/seal-labels/`,
        { user: badge(), seal_number: input.value.trim(), ...(blocker ? { force: true } : {}) });
      feedback.good();
      toast('2 étiquettes envoyées au poste : lancez l\'impression dans « Impressions en attente ».');
      onSent(result.print);
    } catch (e) {
      feedback.bad();
      toast(e.message, true);
      button.disabled = false;
    }
  };
  return el('div', { class: 'seal-send' + (blocker ? ' warn' : '') },
    el('b', {}, `🔒 Nouveau scellé : ${lot.name}`),
    blocker ? el('p', { class: 'seal-blocker' }, `⚠ ${blocker}.`) : '',
    pending ? el('p', { class: 'sub' }, `Étiquettes déjà envoyées au poste${pending.seal_number ? ` (n°${pending.seal_number})` : ''}, `
      + 'pas encore imprimées : un nouvel envoi les remplace.') : '',
    el('label', { class: 'seal-number' }, el('span', {}, 'Numéro du scellé'), input),
    button);
}

// ---- détails du lot ---------------------------------------------------------------------------------------------

function lotInfoParts(lot) {
  const fact = (label, ...value) => [el('dt', {}, label), el('dd', {}, ...value)];
  const replacing = (lot.slots || []).flatMap((slot) => slot.lots.filter((child) => child.replaces_name));
  const credit = lot.restock_credit && !lot.verif_recommended ? lot.restock_credit : null;
  return [
    el('dl', { class: 'facts' },
      fact('Type', withId(lotKind(lot) || '–', lot.id)),
      lot.global && lot.global.id !== lot.id
        ? fact('Lot global', ficheLink('lot', lot.global.id, lot.global.name), ' ', stateBadge(lot.global.kind, stateText(lot.global.label))) : [],
      lot.is_sealed ? fact('Scellé', `${lot.seal_number ? 'n°' + lot.seal_number + ', ' : ''}posé ${fmtOn(lot.sealed, { long: true })}`
        + (lot.sealed_by ? ' par ' + lot.sealed_by : '')) : [],
      lot.seal_required && !lot.is_sealed ? fact('Scellé', '🔒 Obligatoire pour ce type de lot : il reste à traiter tant qu\'un nouveau scellé n\'est pas posé.') : [],
      // credit de confiance du reassort (reglage du serveur decoche) : reassorts sans vérif encore possibles
      credit ? fact('Réassort sans vérif', `Encore ${nb(credit.outings_left, 'sortie')} et `
        + `${nb(credit.items_left, 'objet réassorti', 'objets réassortis')}, jusqu'au ${fmtDate(credit.until)}.`) : [],
      replacing.length ? fact('Remplacements', ...replacing.map((child) => el('div', {}, '↔ ', ficheLink('lot', child.id, child.name),
        ` remplace ${child.replaces_name}`))) : []),
    el('h3', {}, 'Dates'),
    lotDatesLines(lot, true),
  ];
}

// ---- historique récent -------------------------------------------------------------------------------------------

const HISTORY_TABS = {
  lot: [{ key: 'operations', label: 'Opérations' }, { key: 'flows', label: 'Entrées et sorties' }],
  item: [{ key: 'item', label: 'Cet item' }, { key: 'stock', label: 'Stock du type' }],
};

async function loadFicheHistory(more = false) {
  const hist = fiche.hist;
  if (!hist || hist.loading) return;
  const tab = hist.tab;
  const current = hist.data[tab];
  const token = fiche.token;
  const body = { user: badge(), view: tab };
  if (more && current && tab === 'operations') body.before = current.operations[current.operations.length - 1].id;
  if (more && current && current.next_days) body.days = current.next_days;
  hist.loading = true;
  hist.error = '';
  renderFiche();
  try {
    const path = fiche.kind === 'lot' ? `lots/${encodeURIComponent(fiche.id)}/history/` : `items/${encodeURIComponent(fiche.id)}/history/`;
    const data = await api(path, body);
    if (fiche.token !== token || fiche.hist !== hist) return;
    hist.data[tab] = more && tab === 'operations' ? { ...data, operations: [...current.operations, ...data.operations] } : data;
  } catch (e) {
    if (fiche.token !== token || fiche.hist !== hist) return;
    hist.error = e.message;
    if (sessionLost(e)) { state.user = null; save(); }
  }
  hist.loading = false;
  if (fiche.view === 'history') renderFiche();
}

function historyTab(tab) {
  fiche.hist.tab = tab;
  if (!fiche.hist.data[tab]) loadFicheHistory(); else renderFiche();
}

function historyParts() {
  const hist = fiche.hist;
  if (!hist) return [el('p', { class: 'sub' }, 'Chargement…')];
  const tabs = HISTORY_TABS[fiche.kind === 'lot' ? 'lot' : 'item'];
  const data = hist.data[hist.tab];
  const parts = [el('div', { class: 'segmented', role: 'tablist', 'aria-label': 'Historique' }, ...tabs.map((tab) =>
    el('button', { type: 'button', role: 'tab', class: tab.key === hist.tab ? 'active' : '', 'aria-selected': String(tab.key === hist.tab),
      onclick: () => historyTab(tab.key) }, tab.key === 'stock' && data && data.type_name ? `Stock : ${data.type_name}` : tab.label)))];
  if (hist.tab === 'stock' && fiche.item) parts.push(el('p', { class: 'hint' }, `Entrées et sorties du stock (rangements compris) pour ${fiche.item.type_name}, toutes étiquettes confondues.`));
  if (hist.tab === 'flows') parts.push(el('p', { class: 'hint' }, 'Matériel arrivé dans le lot ou ses sous-lots, et parti (réassort, retrait, utilisé, jeté…). Les déplacements entre ses sous-lots ne comptent pas.'));
  if (hist.error) parts.push(el('div', { class: 'banner bad' }, hist.error));
  if (data) {
    if (hist.tab === 'operations') parts.push(...operationRows(data.operations));
    else if (hist.tab === 'item') parts.push(...operationRows(data.events));
    else parts.push(...flowParts(data));
  }
  if (hist.loading) parts.push(el('p', { class: 'sub' }, 'Chargement…'));
  else if (data && ((hist.tab === 'operations' && data.more) || data.next_days)) {
    parts.push(el('button', { type: 'button', class: 'secondary history-more', onclick: () => loadFicheHistory(true) },
      data.next_days ? `Voir sur ${data.next_days} jours` : 'Plus ancien'));
  }
  return parts;
}

// Jour d'un groupe de lignes : « Aujourd'hui », « Hier », « Lundi 7 décembre »
function historyDay(value) {
  const d = new Date(value);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = Math.round((today() - day) / 86400000);
  if (diff === 0) return "Aujourd'hui";
  if (diff === 1) return 'Hier';
  const text = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Couleur d'une ligne d'historique (pastille du libelle) : vert ce qui remet le lot en etat, orange ce qui reste a
// faire, rouge ce qui sort pour de bon ou va mal, bleu les gestes de réassort et de stock, marine les scelles
const KIND_TONES = {
  verif: 'green', stock_verif: 'green', restock: 'blue', remove: 'grey', seal: 'navy', unseal: 'orange',
  reception: 'green', item_delete: 'red', item_restore: 'blue', item_disable: 'red', item_enable: 'green',
  item_split: 'grey', item_out: 'orange', item_out_used: 'red', pack_open: 'blue', pack_close: 'grey', pack_label: 'grey',
  lot: 'grey', lot_key: 'grey', report: 'red', revision: 'teal', disinfection: 'teal', depart: 'navy',
  lot_used: 'orange', lot_report: 'grey', order: 'blue', cancel: 'grey', todo: 'grey',
  // evenements de la fiche d'un item
  movement: 'blue', added: 'green',
};
const OUT_TONES = { 'Utilisé': 'orange', 'Jeté (périmé)': 'red', 'Remplacé (périmé)': 'red', 'Supprimé': 'red', 'Sorti sans lot': 'orange' };

function historyTone(row) {
  if (row.cancelled) return 'grey';
  if (row.direction) return row.direction === 'in' ? 'green' : OUT_TONES[row.label] || (row.label.startsWith('Remplacé') ? 'red' : 'orange');
  if (row.complete === false) return 'orange';
  if (row.kind === 'movement' && OUT_TONES[row.label]) return OUT_TONES[row.label];
  return KIND_TONES[row.kind] || 'grey';
}

const historyLabel = (row) => el('span', { class: 'history-label tone-' + historyTone(row) }, row.label);

const historyTime = (value) => new Date(value).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

// Lignes regroupees par jour, du plus recent au plus ancien
function byDay(rows, line) {
  const parts = [];
  let last = '';
  for (const row of rows) {
    const day = historyDay(row.at);
    if (day !== last) { parts.push(el('h3', { class: 'history-day' }, day)); last = day; }
    parts.push(line(row));
  }
  return parts;
}

function operationRows(rows) {
  if (!rows.length) return [el('p', { class: 'sub' }, 'Rien sur cette période.')];
  return [el('ul', { class: 'history-list' }, ...byDay(rows, (row) => el('li', { class: 'history-row' + (row.cancelled ? ' cancelled' : '')
    + (row.complete === false ? ' incomplete' : row.complete === true ? ' complete' : '') },
  el('span', { class: 'history-time' }, historyTime(row.at)),
  el('div', { class: 'history-main' },
    el('div', { class: 'history-what' }, historyLabel(row),
      row.lot_name ? [' · ', row.lot ? ficheLink('lot', row.lot, row.lot_name) : row.lot_name] : '',
      row.cancelled ? el('span', { class: 'history-tag' }, row.note || 'annulée') : ''),
    row.summary ? el('div', { class: 'history-summary' }, row.summary) : '',
    row.by ? el('div', { class: 'sub' }, row.by) : ''))))];
}

function flowParts(data) {
  const rows = data.flows || [];
  const total = (direction) => rows.filter((row) => row.direction === direction).reduce((sum, row) => sum + row.count, 0);
  const parts = [el('div', { class: 'history-totals' },
    el('span', { class: 'in' }, `↓ ${nb(total('in'), 'entrée', 'entrées')}`),
    el('span', { class: 'out' }, `↑ ${nb(total('out'), 'sortie', 'sorties')}`),
    el('span', { class: 'sub' }, `sur ${data.days} jours`))];
  if (!rows.length) return [...parts, el('p', { class: 'sub' }, 'Aucun mouvement sur cette période.')];
  parts.push(el('ul', { class: 'history-list' }, ...byDay(rows, (row) => el('li', { class: 'history-row flow ' + row.direction },
    el('span', { class: 'history-time' }, historyTime(row.at)),
    el('span', { class: 'history-count' }, (row.direction === 'in' ? '+' : '−') + row.count),
    el('div', { class: 'history-main' },
      el('div', { class: 'history-what' }, historyLabel(row), row.where ? ` · ${row.where}` : ''),
      // un seul type (stock d'un type) : rien a detailler
      row.types.length > 1 || fiche.kind === 'lot'
        ? el('div', { class: 'history-summary' }, row.types.map((type) => `${type.count} × ${type.name}`).join(', ')) : '',
      row.by ? el('div', { class: 'sub' }, row.by) : '')))));
  return parts;
}
