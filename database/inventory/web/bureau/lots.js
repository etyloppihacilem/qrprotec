/* QRProtec - bureau : ecran Lots (F8), comme la Gestion des lots du poste (app/src/ui/windows/lot_admin_window.cpp)
 * et la fiche d'un lot de la fenetre Lots (lots_window.cpp).
 *
 * Onglet Lots : tous les lots, ce qui demande de l'attention en haut (rouge, puis orange, comme partout), sous-lots en
 * retrait ; « Seulement les lots à traiter », rangements du stock affiches ou non. Fiche a droite, en onglets :
 *   - État et contenu : etat, dernier scelle, signalements, contenu attendu par emplacement, items ranges (reimprimer
 *     une etiquette, par le poste), « Vérif nécessaire », « Marquer comme utilisé », Journal du lot (#journal filtre
 *     sur le lot), Entretien (#items/entretien/lot/<id>), fiche web pour la vérif et le reassort (au telephone) ;
 *   - Modifier : nom, lot parent, emplacement de l'etiquette cle, rangement du stock, sous-lot facultatif, cache dans
 *     la vérif, au depart, sac de rechange ; archiver / desarchiver ;
 *   - Contenu propre : items en plus du type, emplacements propres et leur ordre ;
 *   - Lots exigés (places du type) : assembler, liberer, remplacer, remettre l'original ;
 *   - Répartition (lot d'un referentiel, B+) : la liste repartie entre ses sacs ;
 *   - Scellé : nouveau scelle (etiquettes au poste, scelle a l'impression, comme le telephone), briser le scelle ;
 *   - Étiquettes : cle du lot (nouvelle cle a l'impression ou tout de suite), etiquettes du lot, d'emplacement et de
 *     comptage (ecran Etiquettes, web/bureau/labels.js) ;
 *   - Vérifs : les 100 dernieres vérifs du lot.
 * Nouveau lot (un seul, ou plusieurs d'un coup avec leurs sous-lots, lots/batch/) dans le volet de droite.
 * Onglet Ordre des lots : fleches pour ranger les lots d'un meme niveau (lots/order/). Onglet Lots archivés.
 *
 * Adresses : #lots, #lots/nouveau, #lots/<id>[/<onglet>], #lots/ordre, #lots/archives[/<id>[/<onglet>]] ; onglet :
 * etat, modifier, contenu, places, repartition, scelle, etiquettes, verifs. Un lot scanne ouvre sa fiche.
 * Routes du poste ouvertes au web par le garde desk_user (urls.desk_patterns, docs/technique/web-bureau.md).
 */
'use strict';

const LOT_TABS = [
  ['etat', 'État et contenu'], ['modifier', 'Modifier'], ['contenu', 'Contenu propre'], ['places', 'Lots exigés'],
  ['repartition', 'Répartition'], ['scelle', 'Scellé'], ['etiquettes', 'Étiquettes'], ['verifs', 'Vérifs'],
];
const DEPART_SHOW = [['', 'Comme son type'], ['featured', 'Mis en avant'], ['normal', 'Normal'], ['hidden', 'Masqué']];
const STORAGE_KINDS = ['rangement', 'pièce', 'armoire', 'tiroir', 'étagère', 'carton'];
const LOT_BATCH_MAX = 30; // views.local.BATCH_MAX

const lotsView = {
  tab: 'lots', id: '', sub: 'etat', creating: false,
  rows: [], loaded: false, loading: false, error: '', seq: 0,
  todoOnly: false, showStorage: false,
  types: null, itemTypes: null, // lot-types/ et item-types/ (formulaires)
  table: null, split: null, root: null,
  lot: null, lotError: '', lotSeq: 0, // fiche ouverte (lots/<id>/?desk=1)
  verifs: null, seal: null, edit: null, content: null, dist: null, // etats des onglets de la fiche
  batch: null, // formulaire « Nouveau lot »
  orderOpen: new Set(), orderBusy: false,
};

const lotKey = (value) => normalizeText(value || '').replace(/\s+/g, ' ').trim();
// lotKind (genre du rangement ou type du lot) : web/app/state.js
const lotStateClass = (lot) => (lot && lot.state ? lot.state.kind : 'bad');

function parseLotsRest(rest) {
  const parts = String(rest || '').split('/').filter(Boolean);
  if (parts[0] === 'ordre') return { tab: 'ordre', id: '', sub: '', creating: false };
  const archives = parts[0] === 'archives';
  if (archives) parts.shift();
  if (!archives && parts[0] === 'nouveau') return { tab: 'lots', id: '', sub: '', creating: true };
  return { tab: archives ? 'archives' : 'lots', id: parts[0] || '', sub: parts[1] || 'etat', creating: false };
}

function lotsPath(tab, id = '', sub = '') {
  if (tab === 'ordre') return 'lots/ordre';
  const base = tab === 'archives' ? 'lots/archives' : 'lots';
  if (!id) return base;
  return `${base}/${id}${sub && sub !== 'etat' ? `/${sub}` : ''}`;
}

const lotUrl = (id, rest = '') => `lots/${encodeURIComponent(id)}/${rest}`;

// ------------------------------------------------------------------------------------------------
// Chargements

async function loadLots() {
  const seq = ++lotsView.seq;
  lotsView.loading = true;
  lotsView.error = '';
  renderLotsStatus();
  try {
    const rows = await deskApi('lots/?all=1');
    if (seq !== lotsView.seq) return;
    lotsView.rows = rows;
    lotsView.loaded = true;
  } catch (e) {
    if (seq !== lotsView.seq) return;
    lotsView.error = e.message;
  }
  lotsView.loading = false;
  refreshLotsTable();
  renderLotsStatus();
  if (lotsView.tab === 'ordre') renderLotOrder();
  if (lotsView.creating) renderNewLot();
  // listes de la fiche (lot parent, noms deja pris) : lues dans la liste des lots
  else if (lotsView.lot && lotsView.sub === 'modifier' && !(lotsView.root && lotsView.root.contains(document.activeElement))) showLotFiche();
}

async function loadLotCatalog() {
  if (lotsView.types && lotsView.itemTypes) return;
  try {
    const [types, itemTypes] = await Promise.all([deskApi('lot-types/'), deskApi('item-types/')]);
    lotsView.types = types;
    lotsView.itemTypes = itemTypes.slice().sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  } catch (e) {
    toast(`Types : ${e.message}`, true);
    lotsView.types = lotsView.types || [];
    lotsView.itemTypes = lotsView.itemTypes || [];
  }
  if (lotsView.creating) renderNewLot();
  else if (lotsView.lot && ['modifier', 'contenu'].includes(lotsView.sub)) showLotFiche();
}

const lotTypeOf = (code) => (lotsView.types || []).find((row) => row.type === code) || null;
const lotRow = (id) => lotsView.rows.find((row) => row.id === id) || null;

async function loadLotFiche(id) {
  const seq = ++lotsView.lotSeq;
  lotsView.lotError = '';
  try {
    const lot = await deskApi(`${lotUrl(id)}?desk=1`);
    if (seq !== lotsView.lotSeq) return;
    lotsView.lot = lot;
  } catch (e) {
    if (seq !== lotsView.lotSeq) return;
    lotsView.lot = null;
    lotsView.lotError = e.message;
  }
  showLotFiche();
}

// Apres une modification : fiche relue (avec la vérif en cours, le controle du scelle...) et liste a jour
function lotChanged(id = lotsView.id) {
  lotsView.edit = null;
  lotsView.content = null;
  lotsView.dist = null;
  lotsView.seal = null;
  lotsView.verifs = null;
  if (id && id === lotsView.id) loadLotFiche(id);
  loadLots();
}

// ------------------------------------------------------------------------------------------------
// Ecran

function renderLotsScreen(root, rest) {
  Object.assign(lotsView, parseLotsRest(rest));
  lotsView.root = root;
  lotsView.lot = null;
  lotsView.edit = lotsView.content = lotsView.dist = lotsView.seal = lotsView.verifs = null;
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Lots' },
    ...[['lots', 'Lots'], ['ordre', 'Ordre des lots'], ['archives', 'Lots archivés']].map(([id, label]) =>
      el('button', { type: 'button', role: 'tab', class: id === lotsView.tab ? 'active' : '', 'aria-selected': String(id === lotsView.tab),
        onclick: () => deskGo(lotsPath(id)) }, label)));
  if (lotsView.tab === 'ordre') {
    lotsView.table = null;
    lotsView.split = null;
    root.append(el('div', { class: 'desk-lots' }, tabs, el('div', { class: 'dl-order', id: 'lots-order' })));
    renderLotOrder();
    loadLots();
    return;
  }
  const bar = el('div', { class: 'desk-list-bar', id: 'lots-bar' });
  const status = el('div', { class: 'dl-status', id: 'lots-status' });
  lotsView.table = buildLotsTable();
  lotsView.split = deskSplit({ list: el('div', { class: 'dl-list' }, bar, status, lotsView.table.node), id: 'lots',
    empty: lotsView.tab === 'archives' ? 'Choisissez un lot archivé pour le voir ou le désarchiver.'
      : 'Choisissez un lot pour voir sa fiche, ou créez-en un.' });
  root.append(el('div', { class: 'desk-lots' }, tabs, lotsView.split.node));
  renderLotsBar();
  refreshLotsTable();
  loadLots();
  loadLotCatalog();
  openLotTarget();
}

function updateLotsScreen(rest) {
  const route = parseLotsRest(rest);
  if (!lotsView.split || !lotsView.split.node.isConnected || route.tab !== lotsView.tab) return false;
  const sameLot = route.id === lotsView.id;
  Object.assign(lotsView, route);
  if (!sameLot) {
    lotsView.lot = null;
    lotsView.edit = lotsView.content = lotsView.dist = lotsView.seal = lotsView.verifs = null;
  }
  openLotTarget(sameLot);
  return true;
}

function openLotTarget(sameLot = false) {
  if (lotsView.table) lotsView.table.select(lotsView.id ? [lotsView.id] : []);
  if (lotsView.creating) { lotsView.batch = lotsView.batch || newBatch(); renderNewLot(); return; }
  if (!lotsView.id) { lotsView.split.clearFiche(); return; }
  if (sameLot && lotsView.lot) showLotFiche();
  else { lotsView.split.showFiche(el('p', { class: 'hint' }, 'Lecture du lot…')); loadLotFiche(lotsView.id); }
}

function lotsShown() {
  const archived = lotsView.tab === 'archives';
  return lotsView.rows.filter((row) => (archived ? !row.active : row.active)
    && (archived || lotsView.showStorage || !row.storage)
    && (archived || !lotsView.todoOnly || lotStateClass(row) !== 'ok'))
    .sort((a, b) => (archived ? a.name.localeCompare(b.name, 'fr') : (a.attention_order ?? 0) - (b.attention_order ?? 0)));
}

function refreshLotsTable() {
  if (lotsView.table && lotsView.table.node.isConnected) {
    lotsView.table.setRows(lotsShown());
    lotsView.table.select(lotsView.id ? [lotsView.id] : []);
  }
}

function lotValidity(row) {
  if (row.is_sealed) return row.valid_until ? `Scellé, jusqu'au ${fmtDate(row.valid_until)}` : 'Scellé, sans date limite';
  return row.last_verif ? `Vérifié ${fmtOn(row.last_verif)}` : 'Jamais vérifié';
}

function buildLotsTable() {
  const archived = lotsView.tab === 'archives';
  return deskTable({
    columns: [
      { key: 'name', label: 'Lot', sort: false, value: (row) => row.name,
        render: (row) => el('span', { class: 'dl-name', style: archived ? null : `padding-left:${(row.depth || 0) * 1.1}em` },
          row.depth && !archived ? el('span', { class: 'hint' }, '└ ') : '', row.name,
          row.spare ? el('span', { class: 'desk-tag' }, 'rechange') : '', row.is_sealed ? el('span', { class: 'desk-tag' }, '🔒') : '') },
      { key: 'type', label: 'Type', filter: true, value: lotKind },
      { key: 'state', label: 'État', sort: false, value: (row) => (row.state ? row.state.label : ''),
        render: (row) => (archived ? el('span', { class: 'hint' }, 'Archivé')
          : el('span', { class: `dl-state ${lotStateClass(row)}` }, stateBadge(lotStateClass(row)), ` ${row.state ? row.state.label.replace(/^[✔✘⟳!]\s*/, '') : ''}`)) },
      { key: 'items', label: 'Items', sort: 'number', align: 'right', width: '5em', value: (row) => row.item_count },
      { key: 'expired', label: 'Périmés', sort: 'number', align: 'right', width: '6em', value: (row) => row.expired_count || '',
        render: (row) => (row.expired_count ? el('span', { class: 'desk-bad-text' }, String(row.expired_count)) : '') },
      { key: 'verif', label: 'Vérif / validité', sort: false, value: lotValidity },
    ],
    rows: lotsShown(),
    rowId: (row) => row.id,
    multi: false,
    rowClass: (row) => (archived ? 'off' : lotStateClass(row) === 'bad' ? 'bad' : lotStateClass(row) === 'warn' ? 'warn' : ''),
    empty: archived ? 'Aucun lot archivé.' : lotsView.todoOnly ? 'Aucun lot à traiter.' : 'Aucun lot.',
    placeholder: 'Rechercher un lot (nom, type)…',
    onSelect: (rows, row) => { if (row && row.id !== lotsView.id) deskGo(lotsPath(lotsView.tab, row.id), { replace: !!lotsView.id }); },
    onOpen: (row) => deskGo(lotsPath(lotsView.tab, row.id), { replace: !!lotsView.id }),
  });
}

function renderLotsBar() {
  const bar = $('#lots-bar');
  if (!bar) return;
  const check = (label, value, onchange, title = '') => {
    const box = el('input', { type: 'checkbox' });
    box.checked = value;
    box.addEventListener('change', () => onchange(box.checked));
    return el('label', { class: 'dl-check', title }, box, ` ${label}`);
  };
  const parts = [];
  if (lotsView.tab === 'lots') {
    parts.push(el('button', { type: 'button', class: 'primary', onclick: () => deskGo('lots/nouveau', { replace: !!lotsView.id || lotsView.creating }) }, '+ Nouveau lot'),
      check('Seulement les lots à traiter', lotsView.todoOnly, (v) => { lotsView.todoOnly = v; refreshLotsTable(); }),
      check('Rangements du stock', lotsView.showStorage, (v) => { lotsView.showStorage = v; refreshLotsTable(); }));
  }
  parts.push(el('button', { type: 'button', class: 'secondary', onclick: () => loadLots() }, icon('refresh'), 'Actualiser'));
  bar.replaceChildren(...parts);
}

function renderLotsStatus() {
  const box = $('#lots-status');
  if (!box) return;
  const parts = [];
  if (lotsView.error) parts.push(el('div', { class: 'desk-alert bad' }, lotsView.error));
  if (lotsView.loading && !lotsView.loaded) parts.push(el('span', { class: 'hint' }, 'Chargement…'));
  box.replaceChildren(...parts);
  box.hidden = !parts.length;
}

// ------------------------------------------------------------------------------------------------
// Fiche d'un lot

function lotTabsFor(lot) {
  return LOT_TABS.filter(([id]) => {
    if (id === 'places') return (lot.slots || []).length > 0;
    if (id === 'repartition') return (lot.distribution || []).length > 0;
    if (id === 'contenu') return !lot.storage;
    if (id === 'scelle') return !lot.storage && !lot.virtual;
    return true;
  });
}

function showLotFiche() {
  if (!lotsView.split || !lotsView.id) return;
  const lot = lotsView.lot;
  if (!lot) {
    lotsView.split.showFiche(lotsView.lotError ? el('p', { class: 'desk-alert bad' }, lotsView.lotError) : el('p', { class: 'hint' }, 'Lecture du lot…'));
    return;
  }
  const tabs = lotTabsFor(lot);
  if (!tabs.some(([id]) => id === lotsView.sub)) lotsView.sub = 'etat';
  const archived = !lot.active;
  const head = deskFicheHead(lot.name, [lotKind(lot), lot.parent_name ? `dans ${lot.parent_name}` : '', lot.spare ? 'sac de rechange' : '',
    archived ? 'archivé' : ''].filter(Boolean).join(' · '),
  el('button', { type: 'button', class: 'secondary small', title: 'Journal des opérations de ce lot et de ses sous-lots',
    onclick: () => deskJournalForLot(lot.id, lot.active ? lot.name : `${lot.name} (archivé)`) }, '📜 Journal du lot'),
  el('button', { type: 'button', class: 'secondary small', title: 'Révision et désinfection du lot et de son matériel',
    onclick: () => deskGo(`items/entretien/lot/${lot.id}`) }, 'Entretien'),
  lot.public_url && !archived ? el('a', { class: 'button-link secondary small', href: lot.public_url, target: 'qrprotec-fiche',
    title: 'Fiche web du lot (vérif, réassort : au téléphone)' }, 'Fiche web ↗') : '');
  const nav = el('div', { class: 'desk-tabs small dl-fiche-tabs', role: 'tablist' }, ...tabs.map(([id, label]) =>
    el('button', { type: 'button', role: 'tab', class: id === lotsView.sub ? 'active' : '', 'aria-selected': String(id === lotsView.sub),
      onclick: () => deskGo(lotsPath(lotsView.tab, lot.id, id), { replace: true }) }, label)));
  const body = el('div', { class: 'dl-fiche-body' });
  lotsView.split.showFiche(el('div', { class: 'dl-fiche' }, head, nav, body));
  const parts = {
    etat: lotStateParts, modifier: lotEditParts, contenu: lotContentParts, places: lotSlotsParts,
    repartition: lotDistributionParts, scelle: lotSealParts, etiquettes: lotLabelsParts, verifs: lotVerifsParts,
  }[lotsView.sub](lot);
  body.replaceChildren(...parts);
}

// Bouton dont l'action part au serveur : desactive le temps de la reponse, erreur montree sur place
async function lotAction(button, run) {
  if (button) button.disabled = true;
  try {
    return await run();
  } catch (e) {
    toast(e.message, true);
    return null;
  } finally {
    if (button && button.isConnected) button.disabled = false;
  }
}

const dlFact = (label, ...value) => [el('dt', {}, label), el('dd', {}, ...value)];
const lotLink = (id, name) => el('a', { href: `#${lotsPath('lots', id)}`, onclick: (event) => { event.preventDefault(); deskGo(lotsPath('lots', id)); } }, name);

// ---- État et contenu ---------------------------------------------------------------------------------------------

function lotStateParts(lot) {
  const kind = lotStateClass(lot);
  const parts = [el('div', { class: `dl-state-box ${kind}` }, stateBadge(kind), el('b', {}, ` ${lot.state.label.replace(/^[✔✘⟳!]\s*/, '')}`))];
  const facts = [];
  if (lot.path && lot.path.length) facts.push(...dlFact('Dans', ...lot.path.map((parent, i) => [i ? ' › ' : '', lotLink(parent.id, parent.name)])));
  if (lot.global && lot.global.id !== lot.id) facts.push(...dlFact('Lot global', lotLink(lot.global.id, lot.global.name), ' ', stateBadge(lot.global.kind)));
  if (lot.children && lot.children.length) facts.push(...dlFact('Contient', ...lot.children.map((child, i) => [i ? ', ' : '', lotLink(child.id, child.name)])));
  facts.push(...dlFact('Dernière vérif', lot.last_verif ? `${fmtOn(lot.last_verif)}${lot.last_verif_by ? ` par ${lot.last_verif_by}` : ''}` : 'jamais'));
  if (lot.is_sealed) {
    facts.push(...dlFact('Scellé', `${lot.seal_number ? `n°${lot.seal_number}, ` : ''}posé ${fmtOn(lot.sealed)}${lot.sealed_by ? ` par ${lot.sealed_by}` : ''}`
      + (lot.valid_until ? `, valide jusqu'au ${fmtDate(lot.valid_until)}` : '')));
  } else if (lot.unsealed) {
    facts.push(...dlFact('Dernier scellé', `brisé ${fmtOn(lot.unsealed)}${lot.unsealed_by ? ` par ${lot.unsealed_by}` : ''}`));
  }
  if (lot.verif_required) facts.push(...dlFact('Vérif nécessaire', `demandée ${fmtOn(lot.verif_required_at)}${lot.verif_required_by ? ` par ${lot.verif_required_by}` : ''}`));
  if (lot.marked_used) facts.push(...dlFact('Utilisé', `${fmtOn(lot.marked_used)}${lot.marked_used_by ? ` par ${lot.marked_used_by}` : ''}`));
  if (lot.restock_todo) facts.push(...dlFact('Réassort à faire', lot.restock_notes.map((row) => `${row.quantity} × ${row.type_name}`).join(', ')));
  if (lot.key_location) facts.push(...dlFact('Étiquette clé', lot.key_location));
  if (lot.storage_location) facts.push(...dlFact('Où le trouver', lot.storage_location));
  if (lot.verif_live) facts.push(...dlFact('En cours', `vérif par ${lot.verif_live}`));
  parts.push(el('dl', { class: 'dl-facts' }, ...facts));

  if (lot.reports && lot.reports.length) {
    parts.push(el('h3', {}, pl(lot.reports.length, 'Signalement en cours', 'Signalements en cours')),
      el('ul', { class: 'dl-reports' }, ...lot.reports.map((report) => el('li', { class: report.usable ? 'warn' : 'bad' },
        el('b', {}, report.usable ? '' : 'Inutilisable · '), report.type_name ? `Concerne ${report.type_name} : ` : '',
        report.comment || 'Sans commentaire.', el('span', { class: 'hint' }, ` · ${report.status_label}${report.by ? `, signalé par ${report.by}` : ''}`)))));
  }

  // actions de la fenetre Lots du poste (vérif et reassort : au telephone, par la fiche web)
  const actions = [];
  if (lot.active && !lot.storage) {
    if (!lot.verif_required) {
      const required = el('button', { type: 'button', class: 'secondary', onclick: async () => {
        if (!await confirmDialog(`Vérif nécessaire pour ${lot.name} ?`, `Le lot passe en rouge jusqu'à sa prochaine vérif complète${lot.is_sealed ? ', même scellé' : ''}.`
          + ' Ses sous-lots scellés gardent leur scellé.', 'Demander la vérif', 'warning')) return;
        const result = await lotAction(required, () => deskApi(lotUrl(lot.id, 'required/'), { on: true }));
        if (result) { toast(`Vérif nécessaire : ${(result.marked || [lot.name]).join(', ')}.`); lotChanged(); }
      } }, lot.is_sealed ? 'Vérif nécessaire (lot scellé, il passe en rouge)' : 'Vérif nécessaire (le lot passe en rouge)');
      actions.push(required);
    }
    if (!lot.marked_used) {
      const used = el('button', { type: 'button', class: 'secondary', onclick: async () => {
        if (!await confirmDialog(`${lot.name} a été utilisé ?`, 'Il passe en vérif recommandée, avec ses sous-lots non scellés.', 'Marquer comme utilisé')) return;
        const result = await lotAction(used, () => deskApi(lotUrl(lot.id, 'used/'), {}));
        if (result) { toast('Lot marqué comme utilisé.'); lotChanged(); }
      } }, 'Marquer comme utilisé (demander une vérif)');
      actions.push(used);
    }
  }
  if (actions.length) parts.push(el('div', { class: 'desk-actions dl-actions' }, ...actions));
  if (lot.active && !lot.storage) parts.push(el('p', { class: 'hint' }, 'La vérif et le réassort se font au téléphone : « Fiche web ↗ », ou scannez l\'étiquette du lot.'));

  // contenu attendu, par emplacement (ordre du lot)
  const rows = lot.requirements || [];
  if (rows.length) {
    const groups = new Map();
    for (const row of rows) {
      const place = row.location || '';
      if (!groups.has(place)) groups.set(place, []);
      groups.get(place).push(row);
    }
    parts.push(el('h3', {}, 'Contenu attendu'),
      el('table', { class: 'desk-table dl-req' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Type'), el('th', { class: 'right' }, 'Présents'), el('th', { class: 'right' }, 'Périmés'))),
        el('tbody', {}, ...[...groups].flatMap(([place, list]) => [
          el('tr', { class: 'dl-place' }, el('td', { colspan: '3' }, place || 'Sans emplacement')),
          ...list.map((row) => {
            const need = row.optional ? row.expected : row.required;
            const missing = row.present < need;
            return el('tr', { class: missing && !row.optional ? 'bad' : '' },
              el('td', {}, row.type_name, row.optional ? el('span', { class: 'hint' }, ' (facultatif)') : '',
                row.extra ? el('span', { class: 'hint' }, ` (+${row.extra} propre au lot)`) : ''),
              el('td', { class: 'right' }, `${row.present}/${need}`, row.present > need ? el('span', { class: 'dl-plus' }, ` + ${row.present - need}`) : ''),
              el('td', { class: 'right' }, row.expired ? el('span', { class: 'desk-bad-text' }, String(row.expired)) : ''));
          })]))));
  } else if (!lot.storage) {
    parts.push(el('p', { class: 'hint' }, (lot.distribution || []).length ? 'Aucun item attendu directement : la liste est répartie entre ses sacs (onglet Répartition).'
      : 'Aucun item attendu directement dans ce lot.'));
  }

  const items = lot.items || [];
  parts.push(el('h3', {}, `Items rangés dans le lot (${items.length})`));
  if (items.length) {
    const today0 = isoToday();
    parts.push(el('table', { class: 'desk-table dl-items' },
      el('thead', {}, el('tr', {}, el('th', {}, 'iid'), el('th', {}, 'Produit'), el('th', {}, 'Péremption'), el('th', {}, ''))),
      el('tbody', {}, ...items.map((item) => {
        const expired = item.expired || (item.peremption && item.peremption < today0);
        const reprint = el('button', { type: 'button', class: 'text-link', title: 'Réimprimer son étiquette (abîmée ou illisible), par le poste',
          onclick: () => lotAction(reprint, () => deskPrint.send({ kind: 'reprint', items: [item.iid] })) }, 'Réimprimer');
        return el('tr', { class: expired ? 'bad' : '' },
          el('td', {}, el('a', { class: 'mono', href: `#items/${item.iid}`, onclick: (e) => { e.preventDefault(); deskGo(`items/${item.iid}`); } }, item.iid_short || item.iid)),
          el('td', {}, item.type_name), el('td', {}, item.peremption ? fmtDate(item.peremption) : '–'), el('td', { class: 'right' }, reprint));
      }))));
  } else {
    parts.push(el('p', { class: 'hint' }, 'Aucun item dans ce lot.'));
  }
  if (lot.active && lot.restock_notes && lot.restock_notes.length) parts.push(deskPrint.panel());
  return parts;
}

// ---- Modifier ----------------------------------------------------------------------------------------------------

function lotEditState(lot) {
  if (!lotsView.edit || lotsView.edit.id !== lot.id) {
    lotsView.edit = { id: lot.id, name: lot.name, hide_type: lot.hide_type, parent: lot.parent || '', key_location: lot.key_location || '',
      storage_kind: lot.storage_kind || '', storage_location: lot.storage_location || '', storage_reserve: !!lot.storage_reserve,
      optional: !!lot.optional_set, optional_periodic: !!lot.optional_periodic, hidden_in_verif: !!lot.hidden_in_verif,
      depart_show: lot.depart_show || '', spare: !!lot.spare };
  }
  return lotsView.edit;
}

// Lots ou ranger `lot` : pas lui-meme ni ses sous-lots ; un rangement du stock dans un autre rangement, un lot dans un lot
function lotParentChoices(lot, storage) {
  const excluded = new Set(lot ? [lot.id] : []);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of lotsView.rows) if (row.parent && excluded.has(row.parent) && !excluded.has(row.id)) { excluded.add(row.id); grew = true; }
  }
  return lotsView.rows.filter((row) => row.active && !excluded.has(row.id) && !!row.storage === !!storage && row.lot_type !== 'stock0')
    .sort((a, b) => (a.tree_order ?? 0) - (b.tree_order ?? 0));
}

function dlField(label, control, help = '') {
  return el('div', { class: 'dl-row' }, el('label', { class: 'dl-label' }, label), el('div', { class: 'dl-control' }, control,
    help ? el('p', { class: 'dl-help' }, help) : ''));
}
function dlInput(value, onInput, attrs = {}) {
  const input = el('input', { type: 'text', class: 'dl-input', autocomplete: 'off', spellcheck: 'false', ...attrs });
  input.value = value;
  input.addEventListener('input', () => onInput(input.value));
  return input;
}
function dlSelect(value, options, onChange, attrs = {}) {
  const select = el('select', { class: 'dl-input', ...attrs }, ...options.map(([v, text]) => el('option', { value: v }, text)));
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  return select;
}
function dlCheck(label, value, onChange, help = '') {
  const box = el('input', { type: 'checkbox' });
  box.checked = value;
  box.addEventListener('change', () => onChange(box.checked));
  return el('div', { class: 'dl-row dl-row-check' }, el('span', {}), el('div', { class: 'dl-control' },
    el('label', { class: 'dl-check' }, box, ` ${label}`), help ? el('p', { class: 'dl-help' }, help) : ''));
}

function sparePart(typeCode, parent, value, onChange) {
  const type = lotTypeOf(typeCode);
  if (!type || !type.part_of || parent) return { ok: true, nodes: [] };
  const nodes = [dlCheck('Sac de rechange (libre, hors de tout lot)', value, onChange,
    'Un rangement (ex : un sac de soin) se range dans un lot. Seul un sac de rechange reste libre : il sert à l\'assemblage ou à remplacer un sac en panne.')];
  if (!value) nodes.push(el('p', { class: 'desk-alert warn' }, `Rangement de ${type.part_of_name || type.part_of} : choisissez le lot où il est rangé, ou cochez « Sac de rechange ».`));
  return { ok: value, nodes };
}

function lotNameTaken(name, self = '') {
  const key = lotKey(name);
  return !!key && lotsView.rows.some((row) => row.active && row.id !== self && lotKey(row.name) === key);
}

function lotEditParts(lot) {
  const e = lotEditState(lot);
  const repaint = () => showLotFiche();
  const storage = lot.storage;
  if (!lot.active) {
    const button = el('button', { type: 'button', class: 'primary', onclick: async () => {
      const result = await lotAction(button, () => deskPatch(lotUrl(lot.id, 'update/'), { active: true }));
      if (result) { toast(`${lot.name} désarchivé.`); deskGo(lotsPath('lots', lot.id), { replace: true }); loadLots(); }
    } }, 'Désarchiver le lot');
    return [el('p', {}, 'Lot archivé : il n\'apparaît plus dans les listes et ne peut plus être vérifié. Ses items restent enregistrés dans le lot.'),
      el('div', { class: 'desk-actions' }, button)];
  }
  // champs tapes : avertissements et bouton mis a jour sur place (un nouveau rendu au changement avalerait le clic
  // sur « Enregistrer » qui fait perdre le focus)
  const nameWarn = el('p', { class: 'dl-help desk-bad-text' });
  let check = () => {};
  const parts = [el('h3', {}, 'Informations'),
    dlField('Nom', [dlInput(e.name, (v) => { e.name = v; check(); }, { maxlength: '64' }), nameWarn])];
  if (!storage) {
    parts.push(dlCheck('Nom seul, sans le type dessous (web)', e.hide_type, (v) => { e.hide_type = v; },
      'Hors de la fiche du lot (État des lots, Départ, vérif), le web n\'écrit pas le type sous le nom : le nom le dit déjà (ex : « Sac PSE A »).'));
  }
  const parents = lotParentChoices(lot, storage);
  parts.push(dlField('Rangé dans le lot', dlSelect(e.parent, [['', storage ? 'Aucun : directement dans le stock' : 'Aucun : lot indépendant'],
    ...parents.map((row) => [row.id, `${'\u00a0\u00a0'.repeat(row.depth || 0)}${row.name}`])], (v) => { e.parent = v; repaint(); }),
  'Un sous-lot (ex : le sac d\'O2 d\'un B+, une armoire d\'un VPS) a ses propres étiquettes et se vérifie seul, ou avec les autres lots du même lot global.'));
  if (storage && lot.storage_kind) {
    const kinds = [...new Set([...STORAGE_KINDS, ...lotsView.rows.map((row) => row.storage_kind).filter(Boolean)])];
    parts.push(dlField('Genre du rangement', [dlInput(e.storage_kind, (v) => { e.storage_kind = v; }, { maxlength: '32', list: 'dl-kinds' }),
      el('datalist', { id: 'dl-kinds' }, ...kinds.map((kind) => el('option', { value: kind })))],
    'Pièce, armoire, tiroir, carton... (« rangement » si vide). Affiché sous son nom et imprimé sur son étiquette.'),
    dlField('Où trouver ce rangement', dlInput(e.storage_location, (v) => { e.storage_location = v; }, { maxlength: '200', placeholder: 'ex : sous-sol, porte du fond à gauche' }),
      'Affiché sur le téléphone pendant le réassort, derrière la loupe.'),
    dlCheck('Réserve', e.storage_reserve, (v) => { e.storage_reserve = v; }, 'Le réassort n\'y envoie que si aucun autre rangement n\'a l\'item.'));
  }
  if (!lot.virtual) {
    parts.push(dlField('Emplacement de l\'étiquette clé', dlInput(e.key_location, (v) => { e.key_location = v; }, { maxlength: '128', placeholder: 'ex : poche intérieure du couvercle' }),
      'Affiché quand quelqu\'un essaie de valider une vérif sans l\'avoir scannée.'));
  }
  const spare = sparePart(lot.lot_type, e.parent, e.spare, (v) => { e.spare = v; repaint(); });
  parts.push(...spare.nodes);
  if (!storage && e.parent) {
    parts.push(dlCheck('Sous-lot facultatif à la vérif', e.optional, (v) => { e.optional = v; repaint(); },
      'Le lot qui le contient se valide sans lui (ex : la caisse des lampes du VPS). Son état compte quand même dans celui du lot global.'));
    if (e.optional) {
      parts.push(el('div', { class: 'dl-indent' }, dlCheck('À ouvrir de temps en temps', e.optional_periodic, (v) => { e.optional_periodic = v; repaint(); },
        'Ex : la boîte de piles. Entre deux ouvertures, scanner son étiquette de l\'extérieur suffit ; à l\'échéance, il faut l\'ouvrir.')));
      if (e.optional_periodic && lot.optional_periodic) {
        parts.push(el('p', { class: lot.optional_due ? 'hint dl-indent' : 'desk-alert warn' }, lot.optional_due
          ? `Prochaine ouverture : ${fmtDate(lot.optional_due)}${lot.periodic_due ? ' (à ouvrir à la prochaine vérif)' : ''}` : 'Jamais ouvert : à ouvrir à la prochaine vérif.'));
      }
    }
    parts.push(dlCheck('Cacher dans la hiérarchie de la vérif', e.hidden_in_verif, (v) => { e.hidden_in_verif = v; repaint(); },
      'Pendant la vérif en cascade, ses sous-lots apparaissent directement dans le lot qui le contient (ex : les deux sacs du B+ du VPS).'));
    if (e.hidden_in_verif && ((lot.requirements || []).length || lot.item_count)) {
      parts.push(el('p', { class: 'hint dl-indent' }, `Sans effet tant que ${lot.name} attend ou contient des items lui-même.`));
    }
  }
  if (!storage) {
    parts.push(dlField('Au départ', dlSelect(e.depart_show, DEPART_SHOW, (v) => { e.depart_show = v; }),
      '« Masqué » pour un lot qu\'on ne prend pas (ex : sac de réserve), « Mis en avant » pour un lot qu\'on prend souvent.'));
  }
  const body = () => {
    const data = { name: e.name.trim(), parent: e.parent, key_location: e.key_location };
    if (!storage) {
      Object.assign(data, { hide_type: e.hide_type, optional: e.optional && !!e.parent, optional_periodic: e.optional && e.optional_periodic && !!e.parent,
        hidden_in_verif: e.hidden_in_verif && !!e.parent, depart_show: e.depart_show });
    }
    if (storage && lot.storage_kind) Object.assign(data, { storage_kind: e.storage_kind, storage_location: e.storage_location, storage_reserve: e.storage_reserve });
    const type = lotTypeOf(lot.lot_type);
    if (type && type.part_of) data.spare = !e.parent && e.spare;
    return data;
  };
  const save = el('button', { type: 'button', class: 'primary', onclick: async () => {
    const result = await lotAction(save, () => deskPatch(lotUrl(lot.id, 'update/'), body()));
    if (result) { toast('Lot enregistré.'); lotChanged(); }
  } }, 'Enregistrer');
  check = () => {
    const taken = lotNameTaken(e.name, lot.id);
    nameWarn.textContent = taken ? 'Un autre lot porte déjà ce nom.' : '';
    save.disabled = !e.name.trim() || taken || !spare.ok;
  };
  check();
  const archive = el('button', { type: 'button', class: 'secondary danger-text', onclick: async () => {
    if (!await confirmDialog(`Archiver le lot « ${lot.name} » ?`, 'Il disparaît des listes et ne peut plus être vérifié. Ses items restent enregistrés '
      + 'dans le lot. Ses sous-lots doivent d\'abord être archivés ou retirés du lot. Il se désarchive depuis l\'onglet « Lots archivés ».', 'Archiver', 'danger')) return;
    const result = await lotAction(archive, () => deskPatch(lotUrl(lot.id, 'update/'), { active: false }));
    if (result) { toast('Lot archivé.'); deskGo(lotsPath('archives', lot.id), { replace: true }); loadLots(); }
  } }, 'Archiver le lot…');
  parts.push(el('div', { class: 'desk-actions dl-actions' }, save, el('button', { type: 'button', class: 'secondary', onclick: () => { lotsView.edit = null; repaint(); } }, 'Annuler les changements'), archive));
  return parts;
}

// ---- Contenu propre ----------------------------------------------------------------------------------------------

// Lignes de l'editeur : les attendus du type (avec ce que le lot y change) puis les items propres au lot (comme
// load_lot_content du poste)
function lotContentState(lot) {
  const type = lotTypeOf(lot.lot_type);
  const key = `${lot.id}|${JSON.stringify(lot.own_content)}|${type ? type.version : ''}`;
  if (lotsView.content && lotsView.content.key === key) return lotsView.content;
  const own = lot.own_content || { locations: [], rows: [] };
  const rows = [];
  for (const req of (type ? type.requirements : [])) {
    rows.push({ type: req.type, base: req.quantity, extra: 0, location: req.location || '', baseLocation: req.location || '' });
  }
  for (const row of own.rows) {
    const found = rows.find((line) => line.type === row.type);
    if (found && row.removed > 0) {
      found.base -= row.removed; // reparti dans un autre sac (onglet Repartition du lot global)
      if (found.base <= 0) { rows.splice(rows.indexOf(found), 1); continue; }
    }
    if (!found) {
      if (row.extra > 0) rows.push({ type: row.type, base: 0, extra: row.extra, location: row.location || '', baseLocation: '' });
      continue;
    }
    found.extra = row.extra;
    if (row.location != null) found.location = row.location;
  }
  const order = own.locations.length ? own.locations.slice() : (type ? type.locations.slice() : []);
  lotsView.content = { key, rows, order, typeOrder: type ? type.locations.slice() : [] };
  return lotsView.content;
}

// Emplacements utilises, dans l'ordre choisi puis les nouveaux (used_locations du poste)
function usedLocations(rows, order) {
  const used = new Map();
  for (const row of rows) if (row.type && row.location.trim()) used.set(lotKey(row.location), row.location.trim());
  const places = [];
  for (const name of order) if (used.has(lotKey(name)) && !places.some((p) => lotKey(p) === lotKey(name))) places.push(used.get(lotKey(name)));
  for (const [key, name] of used) if (!places.some((p) => lotKey(p) === key)) places.push(name);
  return places;
}

function lotContentBody(c) {
  return {
    locations: usedLocations(c.rows, c.order),
    content: c.rows.filter((row) => row.type && !(row.base > 0 && row.extra === 0 && lotKey(row.location) === lotKey(row.baseLocation)))
      .map((row) => ({ type: row.type, extra: row.extra, location: row.location })),
  };
}

function lotContentParts(lot) {
  if (!lotsView.types || !lotsView.itemTypes) { loadLotCatalog(); return [el('p', { class: 'hint' }, 'Lecture des types…')]; }
  const c = lotContentState(lot);
  const repaint = () => showLotFiche();
  const typeNames = new Map(lotsView.itemTypes.map((row) => [row.type, row.name]));
  const active = lotsView.itemTypes.filter((row) => !row.archived);
  const places = usedLocations(c.rows, c.order);
  const known = [...new Set([...c.order, ...c.typeOrder, ...places])];
  const parts = [el('p', { class: 'hint' }, `Le contenu attendu du type « ${lot.lot_type_name} » vaut pour tous ses lots. Ajoutez ici ce que ce lot contient en plus, `
    + 'et ses propres emplacements s\'il n\'est pas rangé comme les autres.'),
  el('datalist', { id: 'dl-places' }, ...known.map((name) => el('option', { value: name })))];
  const table = el('table', { class: 'desk-table dl-content' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Type d\'item'), el('th', {}, 'Emplacement'), el('th', {}, 'Quantité'), el('th', {}, ''))),
    el('tbody', {}, ...c.rows.map((row, index) => {
      const type = row.base > 0 ? el('span', {}, typeNames.get(row.type) || row.type)
        : dlSelect(row.type, [['', 'Choisir un type…'], ...active.map((t) => [t.type, t.name])], (v) => { row.type = v; }, { 'aria-label': 'Type d\'item' });
      const location = dlInput(row.location, (v) => { row.location = v; }, { list: 'dl-places', maxlength: '64',
        placeholder: row.base > 0 && !row.baseLocation ? 'Sans emplacement' : 'Emplacement' });
      const extra = el('input', { type: 'number', class: 'dl-input dl-number', min: row.base > 0 ? '0' : '1', max: '999', value: String(row.extra) });
      extra.addEventListener('change', () => { row.extra = Math.max(row.base > 0 ? 0 : 1, Math.min(999, Math.round(Number(extra.value) || 0))); extra.value = String(row.extra); });
      const action = row.base === 0
        ? el('button', { type: 'button', class: 'text-link', onclick: () => { c.rows.splice(index, 1); repaint(); } }, 'Retirer')
        : lotKey(row.location) !== lotKey(row.baseLocation)
          ? el('button', { type: 'button', class: 'text-link', onclick: () => { row.location = row.baseLocation; repaint(); } }, 'Emplacement du type') : '';
      return el('tr', {}, el('td', {}, type), el('td', {}, location),
        el('td', {}, el('span', { class: 'dl-qty' }, row.base > 0 ? el('span', { class: 'hint' }, `${row.base} du type + `) : '', extra)), el('td', { class: 'right' }, action));
    })));
  parts.push(table);
  // types des items des derniers scans pas encore dans le contenu : en plus, autant que scannes (comme la pile du poste)
  const scanned = new Map();
  for (const entry of deskScans) {
    const t = entry.scan.kind === 'item' && entry.scan.type;
    if (t && !c.rows.some((row) => row.type === t)) scanned.set(t, (scanned.get(t) || 0) + 1);
  }
  const save = el('button', { type: 'button', class: 'primary', onclick: async () => {
    if (c.rows.some((row) => !row.type)) { toast('Choisissez le type de chaque ligne, ou retirez-la.', true); return; }
    const result = await lotAction(save, () => deskApi(lotUrl(lot.id, 'content/'), lotContentBody(c), false, 'PUT'));
    if (result) { toast('Contenu du lot enregistré.'); lotChanged(); }
  } }, 'Enregistrer le contenu du lot');
  parts.push(el('div', { class: 'desk-actions dl-actions' },
    el('button', { type: 'button', class: 'secondary', onclick: () => { c.rows.push({ type: '', base: 0, extra: 1, location: '', baseLocation: '' }); repaint(); } }, '+ Ajouter un item à ce lot'),
    scanned.size ? el('button', { type: 'button', class: 'secondary', title: 'Chaque type d\'item des derniers scans que le lot ne prévoit pas encore, autant que scannés',
      onclick: () => { for (const [t, n] of scanned) c.rows.push({ type: t, base: 0, extra: n, location: '', baseLocation: '' }); repaint(); } }, `+ Types des derniers scans (${scanned.size})`) : '',
    save,
    el('button', { type: 'button', class: 'secondary', onclick: () => { lotsView.content = null; repaint(); } }, 'Annuler les changements')));
  if (places.length > 1) {
    parts.push(el('h3', {}, 'Ordre des emplacements de ce lot'),
      el('p', { class: 'hint' }, 'Ordre dans lequel les secouristes vérifient ce lot, une pochette après l\'autre.'),
      orderList(places, (next) => { c.order = next; repaint(); }),
      el('div', { class: 'desk-actions small' },
        c.typeOrder.length ? el('button', { type: 'button', class: 'text-link', onclick: () => { c.order = c.typeOrder.slice(); repaint(); } }, 'Reprendre l\'ordre du type') : '',
        el('span', { class: 'hint' }, 'Enregistrez le contenu du lot pour garder l\'ordre.')));
  }
  return parts;
}

// Liste a fleches (emplacements, lots) : onMove(nouvel ordre)
function orderList(names, onMove, label = (name) => name) {
  return el('ol', { class: 'dl-orderlist' }, ...names.map((name, index) => el('li', {},
    el('button', { type: 'button', class: 'secondary small', 'aria-label': 'Monter', disabled: index === 0 ? 'disabled' : false,
      onclick: () => { const next = names.slice(); [next[index - 1], next[index]] = [next[index], next[index - 1]]; onMove(next); } }, '▲'),
    el('button', { type: 'button', class: 'secondary small', 'aria-label': 'Descendre', disabled: index === names.length - 1 ? 'disabled' : false,
      onclick: () => { const next = names.slice(); [next[index + 1], next[index]] = [next[index], next[index + 1]]; onMove(next); } }, '▼'),
    el('span', {}, label(name)))));
}

// ---- Lots exiges -------------------------------------------------------------------------------------------------

function lotSlotsParts(lot) {
  const act = async (button, action, body) => {
    const result = await lotAction(button, () => deskApi(lotUrl(lot.id, `slots/${action}/`), body));
    if (result) { toast('Lots exigés mis à jour.'); lotChanged(); }
  };
  const pick = (rows, placeholder) => dlSelect('', [['', placeholder], ...rows.map((row) => [row.id, `${row.name} · ${row.state.label.replace(/^[✔✘⟳!]\s*/, '')}`])], () => {});
  return [el('p', { class: 'hint' }, 'Places des lots exigés par le type : les sous-lots qui les tiennent, les places vides. Une place à l\'assemblage '
    + 'se remplit d\'un lot libre ; un lot d\'une place fixe se remplace par un autre en cas de problème.'),
  ...lot.slots.map((slot) => {
    const assembly = slot.mode === 'assembly';
    const accepted = slot.accepted.map((row) => row.name).join(' ou ');
    const lines = slot.lots.map((child) => {
      let action = '';
      if (child.replaces_name) {
        const b = el('button', { type: 'button', class: 'secondary small', onclick: () => act(b, 'restore', { lot: child.id }) }, 'Remettre l\'original');
        action = [el('span', { class: 'desk-warn-text' }, ` remplace ${child.replaces_name} `), b];
      } else if (assembly) {
        const b = el('button', { type: 'button', class: 'secondary small', onclick: () => act(b, 'release', { lot: child.id }) }, 'Libérer');
        action = b;
      } else if (slot.candidates.length) {
        const select = pick(slot.candidates, `Remplacer ${child.name} par…`);
        const b = el('button', { type: 'button', class: 'secondary small', onclick: async () => {
          if (!select.value) { toast('Choisissez le lot remplaçant.', true); return; }
          if (!await confirmDialog(`Remplacer ${child.name} ?`, 'L\'original sort du lot jusqu\'à son retour (« Remettre l\'original »).', 'Remplacer')) return;
          act(b, 'replace', { slot: slot.id, lot: select.value, original: child.id });
        } }, 'Remplacer');
        action = el('span', { class: 'dl-inline' }, select, b);
      }
      return el('li', {}, el('span', { class: `dl-state ${lotStateClass(child)}` }, stateBadge(lotStateClass(child)), ' ', lotLink(child.id, child.name)), ' ', action);
    });
    if (slot.missing > 0) {
      if (assembly) {
        const select = pick(slot.available, 'Lot à assembler…');
        const b = el('button', { type: 'button', class: 'secondary small', onclick: () => {
          if (!select.value) { toast('Choisissez le lot à assembler.', true); return; }
          act(b, 'assemble', { slot: slot.id, lot: select.value });
        } }, 'Assembler');
        lines.push(el('li', { class: 'hint' }, `${slot.missing} à assembler : ${nb(slot.available.length, 'disponible')}, dont ${nb(slot.available_ok, 'valide')} `,
          slot.available.length ? el('span', { class: 'dl-inline' }, select, b) : ''));
      } else {
        lines.push(el('li', { class: slot.optional ? 'hint' : 'desk-bad-text' }, `${slot.name} : ${nb(slot.missing, 'manquant')}`
          + (slot.optional ? ' (facultatif)' : ' : rangez un lot dans celui-ci (Modifier › Rangé dans le lot)')));
      }
    }
    return el('section', { class: 'dl-slot' },
      el('h4', {}, slot.name, el('span', { class: 'hint' }, ` (${assembly ? 'à l\'assemblage' : 'fixe'}${slot.quantity > 1 ? `, ${slot.quantity}` : ''}${slot.optional ? ', facultatif' : ''})`)),
      accepted !== slot.name ? el('p', { class: 'hint' }, `accepte : ${accepted}`) : '',
      el('ul', { class: 'dl-slot-lots' }, ...lines));
  })];
}

// ---- Repartition -------------------------------------------------------------------------------------------------

function lotDistState(lot) {
  const key = `${lot.id}|${JSON.stringify(lot.distribution)}`;
  if (lotsView.dist && lotsView.dist.key === key) return lotsView.dist;
  const cells = {};
  for (const group of lot.distribution) for (const line of group.lines) for (const place of line.places) {
    cells[`${group.referentiel}|${line.type}|${place.lot}`] = { quantity: place.quantity, location: place.location || '' };
  }
  lotsView.dist = { key, cells };
  return lotsView.dist;
}

function lotDistributionParts(lot) {
  const d = lotDistState(lot);
  const repaint = () => showLotFiche();
  const parts = [el('p', { class: 'hint' }, 'La liste du référentiel répartie entre les sacs de ce lot. Le type de chaque sac donne la répartition par défaut ; '
    + 'ici, elle ne vaut que pour ce lot (ex : la cardio-pompe dans le sac d\'O2 de ce lot, dans le sac de soin d\'un autre).')];
  for (const group of lot.distribution) {
    // lignes mal placees en haut ; ordre fixe pendant la saisie
    const lines = group.lines.slice().sort((a, b) => Number(b.placed < b.required) - Number(a.placed < a.required));
    // quantites tapees : « Placés » et lignes manquantes mis a jour sur place (pas de nouveau rendu, qui avalerait le
    // clic sur « Enregistrer »)
    const updates = [];
    const missingNote = el('p', { class: 'desk-alert bad' });
    const refresh = () => {
      const missing = updates.reduce((sum, update) => sum + (update() ? 1 : 0), 0);
      missingNote.textContent = missing ? `${nb(missing, 'ligne')} de la liste dans aucun sac : ${missing > 1 ? 'elles manqueront' : 'elle manquera'} à la vérif.` : '';
      missingNote.hidden = !missing;
    };
    const rows = lines.map((line) => {
      const status = el('td', { class: 'right' });
      const tr = el('tr', {});
      const counts = [];
      const cells = group.sacs.map((sac) => {
        const id = `${group.referentiel}|${line.type}|${sac.id}`;
        const cell = d.cells[id] || (d.cells[id] = { quantity: 0, location: '' });
        const place = line.places.find((p) => p.lot === sac.id) || {};
        const listId = `dl-sac-${sac.id}`;
        const location = dlInput(cell.location, (v) => { cell.location = v; }, { list: listId, maxlength: '64', placeholder: 'Sans emplacement' });
        const qty = el('input', { type: 'number', class: 'dl-input dl-number', min: '0', max: '100000', value: String(cell.quantity), 'aria-label': `${line.type_name}, ${sac.name}` });
        qty.addEventListener('input', () => {
          cell.quantity = Math.max(0, Math.min(100000, Math.round(Number(qty.value) || 0)));
          location.hidden = cell.quantity <= 0;
          refresh();
        });
        location.hidden = cell.quantity <= 0;
        counts.push(() => Math.max(cell.quantity, place.units || 0));
        return el('td', {}, qty,
          ...(place.subtypes || []).map((sub) => el('div', { class: 'hint' }, `${sub.quantity} × ${sub.type_name}`
            + (line.unit ? ` (${sub.quantity * sub.fills} ${line.unit})` : ''))),
          location, el('datalist', { id: listId }, ...sac.locations.map((name) => el('option', { value: name }))));
      });
      updates.push(() => {
        const placed = counts.reduce((sum, count) => sum + count(), 0);
        status.replaceChildren(placed < line.required ? el('span', { class: 'desk-bad-text' }, `${placed}/${line.required}`)
          : placed > line.required ? el('span', { class: 'dl-plus' }, `${line.required} + ${placed - line.required}`) : el('span', { class: 'desk-ok-text' }, String(placed)));
        tr.classList.toggle('bad', placed < line.required);
        return placed < line.required;
      });
      tr.append(el('td', {}, line.type_name), el('td', { class: 'right' }, line.unit ? `${line.required} ${line.unit}` : String(line.required)), ...cells, status);
      return tr;
    });
    refresh();
    const save = el('button', { type: 'button', class: 'primary', onclick: async () => {
      const body = { referentiel: group.referentiel, rows: group.lines.flatMap((line) => group.sacs.map((sac) => {
        const cell = d.cells[`${group.referentiel}|${line.type}|${sac.id}`] || { quantity: 0, location: '' };
        return { lot: sac.id, type: line.type, quantity: cell.quantity, location: cell.location };
      })) };
      const result = await lotAction(save, () => deskApi(lotUrl(lot.id, 'distribution/'), body, false, 'PUT'));
      if (result) { toast('Répartition enregistrée.'); lotChanged(); }
    } }, 'Enregistrer la répartition');
    parts.push(el('h3', {}, `Liste ${group.referentiel_name}`),
      el('div', { class: 'dl-scroll' }, el('table', { class: 'desk-table dl-dist' },
        el('thead', {}, el('tr', {}, el('th', {}, 'Liste'), el('th', { class: 'right' }, 'Nb'),
          ...group.sacs.map((sac) => el('th', {}, sac.name, el('div', { class: 'hint' }, sac.lot_type_name))), el('th', { class: 'right' }, 'Placés'))),
        el('tbody', {}, ...rows))),
      missingNote,
      el('div', { class: 'desk-actions dl-actions' }, save,
        el('button', { type: 'button', class: 'secondary', onclick: () => { lotsView.dist = null; repaint(); } }, 'Annuler les changements')));
  }
  return parts;
}

// ---- Scelle ------------------------------------------------------------------------------------------------------

async function loadSealCheck(lot) {
  const seal = lotsView.seal = { id: lot.id, loading: true, blocker: '', pending: null, sent: null, error: '' };
  try {
    const data = await deskApi(lotUrl(lot.id, 'seal-labels/'), { check: true });
    if (lotsView.seal !== seal) return;
    seal.blocker = data.blocker || '';
    seal.pending = data.pending || null;
  } catch (e) {
    if (lotsView.seal !== seal) return;
    seal.error = e.message;
  }
  seal.loading = false;
  if (lotsView.sub === 'scelle') showLotFiche();
}

function lotSealParts(lot) {
  if (!lot.active) return [el('p', { class: 'hint' }, 'Lot archivé.')];
  if (lot.is_sealed) {
    const reason = dlInput('', () => {}, { maxlength: '64', placeholder: 'ex : contrôle, utilisation (facultatif)' });
    const unseal = el('button', { type: 'button', class: 'secondary danger-text', onclick: async () => {
      if (!await confirmDialog(`Briser le scellé de ${lot.name} ?`, 'Le lot devra être vérifié avant utilisation.', 'Briser le scellé', 'danger')) return;
      const result = await lotAction(unseal, () => deskApi(lotUrl(lot.id, 'unseal/'), { desk: true, reason: reason.value.trim() }));
      if (result) { toast('Scellé brisé : le lot est à vérifier.'); lotChanged(); }
    } }, 'Briser le scellé');
    return [el('p', {}, el('b', {}, `🔒 Scellé${lot.seal_number ? ` n°${lot.seal_number}` : ''}`), ` posé ${fmtOn(lot.sealed)}${lot.sealed_by ? ` par ${lot.sealed_by}` : ''}.`),
      el('p', { class: 'hint' }, `Valide sans vérif tant que le scellé est intact${lot.valid_until ? `, jusqu'au ${fmtDate(lot.valid_until)} (première péremption)` : ''}.`),
      dlField('Raison', reason),
      el('div', { class: 'desk-actions dl-actions' }, unseal)];
  }
  if (!lotsView.seal || lotsView.seal.id !== lot.id) { loadSealCheck(lot); return [el('p', { class: 'hint' }, 'Chargement…')]; }
  const s = lotsView.seal;
  if (s.loading) return [el('p', { class: 'hint' }, 'Chargement…')];
  if (s.error) return [el('p', { class: 'desk-alert bad' }, s.error)];
  const parts = [];
  if (lot.unsealed) parts.push(el('p', { class: 'hint' }, `Dernier scellé brisé ${fmtOn(lot.unsealed)}${lot.unsealed_by ? ` par ${lot.unsealed_by}` : ''}.`));
  if (lot.seal_required) parts.push(el('p', { class: 'desk-alert warn' }, '🔒 Scellé obligatoire pour ce type de lot : il reste à traiter tant qu\'un nouveau scellé n\'est pas posé.'));
  if (s.sent) {
    parts.push(el('p', { class: 'desk-alert ok' }, `✓ Étiquettes du scellé envoyées au poste${s.sent.seal_number ? ` (n°${s.sent.seal_number})` : ''}. `
      + 'Le lot est scellé quand elles s\'impriment.'), deskPrint.panel());
    return parts;
  }
  const number = dlInput(s.pending ? s.pending.seal_number || '' : '', () => {}, { maxlength: '32', placeholder: 'facultatif' });
  const send = el('button', { type: 'button', class: s.blocker ? 'secondary' : 'primary', onclick: async () => {
    if (s.blocker && !await confirmDialog(`Sceller ${lot.name} quand même ?`, `${s.blocker}. Le lot sera scellé tel quel quand ses étiquettes s'imprimeront au poste.`,
      'Sceller quand même', 'warning')) return;
    const result = await lotAction(send, () => deskApi(lotUrl(lot.id, 'seal-labels/'), { seal_number: number.value.trim(), ...(s.blocker ? { force: true } : {}) }));
    if (result) {
      toast('2 étiquettes envoyées au poste : lancez l\'impression (le lot est scellé à ce moment-là).');
      s.sent = result.print;
      deskPrint.load().catch(() => {});
      showLotFiche();
    }
  } }, s.blocker ? 'Sceller quand même' : 'Sceller le lot et imprimer les étiquettes');
  parts.push(el('h3', {}, 'Nouveau scellé'),
    s.blocker ? el('p', { class: 'desk-alert warn' }, `⚠ ${s.blocker}.`) : '',
    s.pending ? el('p', { class: 'hint' }, `Étiquettes déjà envoyées au poste${s.pending.seal_number ? ` (n°${s.pending.seal_number})` : ''}, pas encore imprimées : un nouvel envoi les remplace.`) : '',
    dlField('Numéro du scellé', number),
    el('div', { class: 'desk-actions dl-actions' }, send),
    el('h3', {}, 'Comment sceller'),
    el('ol', { class: 'dl-steps' },
      el('li', {}, 'Faites une vérif complète du lot.'),
      el('li', {}, 'Envoyez les deux étiquettes au poste, puis lancez l\'impression : le lot est scellé à ce moment-là.'),
      el('li', {}, 'Rangez l\'étiquette d\'ouverture dans le lot, fermez-le avec le scellé et collez l\'étiquette du scellé dessus.')),
    el('p', { class: 'hint' }, 'Un lot scellé est valide sans vérif tant que le scellé est intact. Scanner l\'étiquette d\'ouverture ouvre le scellé.'));
  return parts;
}

// ---- Etiquettes et cle -------------------------------------------------------------------------------------------

function lotLabelsParts(lot) {
  if (lot.virtual) {
    return [el('p', {}, `${lot.name} est un lot de référentiel : il n'existe pas physiquement, c'est l'ensemble de ses sacs. Il n'a pas d'étiquette : `
      + 'il est vérifié quand tous ses sacs le sont (scanner l\'étiquette d\'un sac lance la vérif de tout le lot).')];
  }
  const parts = [];
  const keyText = lot.storage ? 'Clé sans expiration (rangement du stock)'
    : lot.verif_key_expires ? `Clé valable jusqu'au ${fmtDate(lot.verif_key_expires)}` : 'Clé sans expiration';
  parts.push(el('h3', {}, 'Clé du lot'), el('p', {}, keyText, lot.key_location ? el('span', { class: 'hint' }, ` · étiquette clé : ${lot.key_location}`) : ''));
  if (lot.active) {
    const now = el('button', { type: 'button', class: 'secondary', onclick: async () => {
      if (!await confirmDialog(`Régénérer la clé de ${lot.name} tout de suite ?`, 'L\'ancienne étiquette clé ne fonctionnera plus dès maintenant. '
        + 'Imprimez ensuite la nouvelle. Pour une clé qui expire, « Nouvelle clé à l\'impression » garde l\'ancienne jusqu\'à l\'impression.',
      'Régénérer la clé', 'danger')) return;
      const result = await lotAction(now, () => deskApi(lotUrl(lot.id, 'rotate-key/'), {}));
      if (result) { toast('Nouvelle clé générée : imprimez la nouvelle étiquette clé.'); lotChanged(); }
    } }, 'Régénérer la clé tout de suite');
    parts.push(el('div', { class: 'desk-actions dl-actions' },
      el('button', { type: 'button', class: 'primary', title: 'La clé change quand le poste imprime la nouvelle étiquette : l\'ancienne marche jusque-là',
        onclick: () => deskGo(`etiquettes/lot/${lot.id}/cle`) }, 'Nouvelle clé, imprimée au poste'),
      now),
    el('p', { class: 'hint' }, 'Étiquette clé perdue, copiée ou qui expire : « Nouvelle clé, imprimée au poste ». Clé compromise (photo, copie) : '
      + '« Régénérer la clé tout de suite », puis imprimez la nouvelle.'));
    parts.push(el('h3', {}, 'Étiquettes du lot'),
      el('p', {}, lot.storage ? 'Une seule étiquette, à coller à l\'intérieur du rangement.'
        : `Étiquette publique (dehors), étiquette clé (dans le lot)${(lot.count_labels || []).length ? ', étiquettes de comptage' : ''}, étiquettes d'emplacement : `
          + 'choisissez lesquelles, le poste les imprime.'),
      el('div', { class: 'desk-actions dl-actions' }, el('button', { type: 'button', class: 'primary', onclick: () => deskGo(`etiquettes/lot/${lot.id}`) },
        'Choisir les étiquettes à imprimer…')));
  }
  parts.push(deskPrint.panel());
  return parts;
}

// ---- Verifs ------------------------------------------------------------------------------------------------------

async function loadLotVerifs(lot) {
  lotsView.verifs = { id: lot.id, rows: null, error: '' };
  const state = lotsView.verifs;
  try {
    state.rows = await deskApi(lotUrl(lot.id, 'verifs/'));
  } catch (e) {
    state.error = e.message;
  }
  if (lotsView.verifs === state && lotsView.sub === 'verifs') showLotFiche();
}

function lotVerifsParts(lot) {
  if (!lotsView.verifs || lotsView.verifs.id !== lot.id) { loadLotVerifs(lot); return [el('p', { class: 'hint' }, 'Chargement…')]; }
  const { rows, error } = lotsView.verifs;
  if (error) return [el('p', { class: 'desk-alert bad' }, error)];
  if (!rows) return [el('p', { class: 'hint' }, 'Chargement…')];
  if (!rows.length) return [el('p', { class: 'hint' }, 'Aucune vérif enregistrée pour ce lot.')];
  return [el('p', { class: 'hint' }, `Les ${rows.length >= 100 ? '100 dernières' : nb(rows.length, 'vérif')} de ce lot. Le détail de chacune est dans le journal du lot.`),
    el('table', { class: 'desk-table dl-verifs' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Quand'), el('th', {}, 'Par'), el('th', {}, 'Résultat'),
        el('th', { class: 'right' }, 'Présents'), el('th', { class: 'right' }, 'Manquants'), el('th', { class: 'right' }, 'Périmés'))),
      el('tbody', {}, ...rows.map((row) => el('tr', { class: row.complete ? '' : 'bad' },
        el('td', {}, fmtDateTime(row.datetime)),
        el('td', {}, [row.by, ...(row.participants || []).filter((p) => p && p !== row.by)].filter(Boolean).join(', ')),
        el('td', {}, row.complete ? el('span', { class: 'desk-ok-text' }, 'Complète') : el('span', { class: 'desk-bad-text' }, 'Incomplète')),
        el('td', { class: 'right' }, String(row.present_count)), el('td', { class: 'right' }, row.missing_count ? String(row.missing_count) : ''),
        el('td', { class: 'right' }, row.expired_count ? String(row.expired_count) : '')))))];
}

// ------------------------------------------------------------------------------------------------
// Nouveau lot : un seul (lots/), ou plusieurs d'un coup et des sous-lots (lots/batch/, noms proposes par le serveur)

function newBatch() {
  return { type: '', count: 1, base: '', subs: [], rows: [], parent: '', spare: false, name: '', keyLocation: '', loading: false, seq: 0 };
}

const batchMode = (b) => b.count > 1 || b.subs.some((sub) => sub.count > 0);

async function loadBatch(defaults) {
  const b = lotsView.batch;
  if (!b.type) return;
  const seq = ++b.seq;
  b.loading = true;
  const body = { lot_type: b.type, count: b.count, preview: true, name: b.base };
  if (!defaults) body.sub_lots = b.subs.map((sub) => ({ lot_type: sub.lot_type, count: sub.count }));
  try {
    const result = await deskApi('lots/batch/', body);
    if (seq !== b.seq || lotsView.batch !== b) return;
    if (defaults) b.subs = result.sub_types.map((row) => ({ ...row }));
    b.rows = result.lots.flatMap((lot) => [{ type: b.type, name: lot.name, key_location: lot.key_location, depth: 0 },
      ...lot.sub_lots.map((sub) => ({ type: sub.lot_type, typeName: sub.lot_type_name, name: sub.name, key_location: sub.key_location, depth: 1 }))]);
  } catch (e) {
    if (seq !== b.seq) return;
    toast(e.message, true);
  }
  b.loading = false;
  if (lotsView.creating) renderNewLot();
}

function renderNewLot() {
  if (!lotsView.split || !lotsView.creating) return;
  const b = lotsView.batch || (lotsView.batch = newBatch());
  const repaint = () => renderNewLot();
  if (!lotsView.types) { loadLotCatalog(); lotsView.split.showFiche(el('p', { class: 'hint' }, 'Lecture des types de lots…')); return; }
  const types = lotsView.types.filter((row) => !row.archived && !row.unique).sort((a, b2) => a.name.localeCompare(b2.name, 'fr'));
  const type = lotTypeOf(b.type);
  const parts = [deskFicheHead('Nouveau lot', 'Comme « Nouveau lot » de la Gestion des lots du poste'),
    dlField('Type de lot', dlSelect(b.type, [['', 'Choisir le type…'], ...types.map((row) => [row.type, row.storage ? `${row.name} (rangement du stock)` : row.name])],
      (v) => { b.type = v; b.base = ''; b.subs = []; b.rows = []; repaint(); loadBatch(true); }),
    'Les types archivés et les lots uniques (créés avec leur type) ne sont pas proposés.')];
  if (type) {
    const count = el('input', { type: 'number', class: 'dl-input dl-number', min: '1', max: String(LOT_BATCH_MAX), value: String(b.count) });
    count.addEventListener('change', () => { b.count = Math.max(1, Math.min(LOT_BATCH_MAX, Math.round(Number(count.value) || 1))); loadBatch(false); });
    parts.push(dlField('Nombre de lots', count));
    if (b.subs.length) {
      parts.push(el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Sous-lots de chaque lot'), el('div', { class: 'dl-control' },
        ...b.subs.map((sub) => {
          const input = el('input', { type: 'number', class: 'dl-input dl-number', min: '0', max: '9', value: String(sub.count) });
          input.addEventListener('change', () => { sub.count = Math.max(0, Math.min(9, Math.round(Number(input.value) || 0))); loadBatch(false); });
          return el('label', { class: 'dl-sub' }, input, ` ${sub.name}${sub.rangement ? ' (rangement)' : ''}`);
        }),
        el('p', { class: 'dl-help' }, 'Proposés d\'après les lots déjà créés de ce type et les rangements du référentiel. Mettez 0 pour un rangement qui n\'en fait pas partie.'))));
    }
    const parents = lotParentChoices(null, type.storage);
    const parentSelect = dlSelect(b.parent, [['', type.storage ? 'Aucun : directement dans le stock' : batchMode(b) ? 'Aucun : lots indépendants' : 'Aucun : lot indépendant'],
      ...parents.map((row) => [row.id, `${'\u00a0\u00a0'.repeat(row.depth || 0)}${row.name}`])], (v) => { b.parent = v; repaint(); });
    const spare = sparePart(b.type, b.parent, b.spare, (v) => { b.spare = v; repaint(); });
    if (batchMode(b)) {
      parts.push(dlField('Nom de base', dlInput(b.base, (v) => { b.base = v; }, { maxlength: '56', placeholder: `${type.name} : donne ${type.name} 1, ${type.name} 2…`,
        onchange: () => loadBatch(false) })),
      dlField('Dans le lot', parentSelect), ...spare.nodes,
      el('h3', {}, 'Lots prévus'), el('p', { class: 'hint' }, 'Noms modifiables. Changer le nombre ou le nom de base les recalcule.'));
      let check = () => {};
      const marks = [];
      const rows = b.rows.map((row) => {
        const mark = el('span', { class: 'desk-bad-text' });
        const tr = el('tr', {},
          el('td', {}, row.depth ? el('span', { class: 'hint' }, '└ ') : '', dlInput(row.name, (v) => { row.name = v; check(); }, { maxlength: '64', 'aria-label': 'Nom' }), mark),
          el('td', {}, dlInput(row.key_location, (v) => { row.key_location = v; }, { maxlength: '128', 'aria-label': 'Emplacement de l\'étiquette clé' })));
        marks.push({ row, mark, tr });
        return tr;
      });
      const badNote = el('p', { class: 'hint' });
      parts.push(el('table', { class: 'desk-table dl-batch' }, el('thead', {}, el('tr', {}, el('th', {}, 'Nom'), el('th', {}, 'Emplacement de l\'étiquette clé'))),
        el('tbody', {}, ...rows)));
      const lots = b.rows.filter((row) => !row.depth).length;
      const create = el('button', { type: 'button', class: 'primary', onclick: async () => {
        if (b.loading) { toast('Noms des lots en cours de calcul, réessayez.', true); return; }
        const list = [];
        for (const row of b.rows) {
          const entry = { lot_type: row.type, name: row.name.trim(), key_location: row.key_location };
          if (!row.depth) list.push({ ...entry, sub_lots: [] }); else list[list.length - 1].sub_lots.push(entry);
        }
        const result = await lotAction(create, () => deskApi('lots/batch/', { lot_type: b.type, lots: list, parent: b.parent, spare: !b.parent && b.spare }));
        if (!result) return;
        const show = b.preview !== false;
        toast(`${nb(result.lots.length, 'lot créé', 'lots créés')}.${show ? '' : ' Leurs étiquettes : onglet Étiquettes de chaque lot.'}`);
        lotsView.batch = null;
        deskGo(lotsPath('lots', result.lots[0].id), { replace: true });
        loadLots();
        if (show) previewNewLots(result.lots);
      } }, `Créer ${nb(b.rows.length, 'lot')}${b.rows.length > lots ? ' (sous-lots compris)' : ''}`);
      // noms vides, en double ou deja pris : marques sur place a chaque frappe
      check = () => {
        const seen = new Set();
        let bad = false;
        for (const { row, mark, tr } of marks) {
          const key = lotKey(row.name);
          const dup = !key || seen.has(key) || lotNameTaken(row.name);
          seen.add(key);
          bad = bad || dup;
          mark.textContent = dup ? (row.name.trim() ? ' déjà pris' : ' vide') : '';
          tr.classList.toggle('bad', dup);
        }
        badNote.textContent = bad ? 'Un nom est vide, donné deux fois ou déjà pris par un lot.' : '';
        create.disabled = !b.rows.length || bad || !spare.ok;
      };
      check();
      parts.push(newLotsPreviewCheck(b, 'Voir toutes les étiquettes après création (publiques puis clés, groupées)'),
        el('div', { class: 'desk-actions dl-actions' }, create), badNote);
    } else {
      const nameWarn = el('p', { class: 'dl-help desk-bad-text' });
      let check = () => {};
      parts.push(dlField('Nom', [dlInput(b.name, (v) => { b.name = v; check(); }, { maxlength: '64' }), nameWarn]),
        dlField('Dans le lot (sous-lot)', parentSelect,
          'Un sous-lot (ex : le sac d\'O2 d\'un B+, une armoire d\'un VPS) a ses propres étiquettes et se vérifie seul, ou avec les autres lots du même lot global.'),
        ...spare.nodes,
        dlField('Emplacement de l\'étiquette clé', dlInput(b.keyLocation, (v) => { b.keyLocation = v; }, { maxlength: '128', placeholder: 'ex : poche intérieure du couvercle' }),
          'Affiché quand quelqu\'un essaie de valider une vérif sans l\'avoir scannée.'));
      const create = el('button', { type: 'button', class: 'primary', onclick: async () => {
        const result = await lotAction(create, () => deskApi('lots/', { lot_type: b.type, name: b.name.trim(), parent: b.parent,
          spare: !b.parent && b.spare, key_location: b.keyLocation }));
        if (!result) return;
        const show = b.preview !== false;
        toast(show ? `Lot ${result.name} créé.` : `Lot ${result.name} créé : imprimez ses étiquettes (onglet Étiquettes).`);
        lotsView.batch = null;
        deskGo(lotsPath('lots', result.id, 'etiquettes'), { replace: true });
        loadLots();
        if (show) previewNewLots([result]);
      } }, 'Créer le lot');
      check = () => {
        const taken = lotNameTaken(b.name);
        nameWarn.textContent = taken ? 'Un autre lot porte déjà ce nom.' : '';
        create.disabled = !b.name.trim() || taken || !spare.ok;
      };
      check();
      parts.push(newLotsPreviewCheck(b, (lotTypeOf(b.type) || {}).seal_required ? 'Voir l\'étiquette clé après création (celle du scellé sert d\'étiquette publique)'
        : 'Voir les étiquettes publique et clé après création'),
      el('div', { class: 'desk-actions dl-actions' }, create));
    }
  }
  lotsView.split.showFiche(el('div', { class: 'dl-fiche' }, ...parts));
}

// Etiquettes des lots crees, comme « Voir toutes les étiquettes après création » du poste (preview_lots) : un seul
// apercu pour toute la serie, publiques puis cles, envoyees au poste ensemble (label_prints.create_series)
function newLotsPreviewCheck(b, label) {
  const box = el('input', { type: 'checkbox', checked: b.preview !== false ? 'checked' : false });
  box.addEventListener('change', () => { b.preview = box.checked; });
  return el('label', { class: 'desk-check' }, box, el('span', {}, label));
}

function previewNewLots(lots) {
  const ids = lots.filter((lot) => !lot.virtual).map((lot) => lot.id);
  if (!ids.length) return;
  deskPrint.preview({ kind: 'lots', lots: ids }, { title: ids.length > 1 ? `Étiquettes des ${ids.length} lots créés` : `Étiquettes de ${lots[0].name}` });
}

// ------------------------------------------------------------------------------------------------
// Ordre des lots (lots/order/) : fleches entre les lots d'un meme niveau, comme l'onglet du poste

function renderLotOrder() {
  const box = $('#lots-order');
  if (!box) return;
  const rows = lotsView.rows.filter((row) => row.active).sort((a, b) => (a.tree_order ?? 0) - (b.tree_order ?? 0));
  const ids = new Set(rows.map((row) => row.id));
  const parentOf = (row) => (row.parent && ids.has(row.parent) ? row.parent : '');
  const children = new Map();
  for (const row of rows) {
    const parent = parentOf(row);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(row);
  }
  const level = (row) => (children.get(parentOf(row)) || []).filter((other) => parentOf(row) || !!other.storage === !!row.storage).map((other) => other.id);
  const send = async (parent, order, reset = false) => {
    lotsView.orderBusy = true;
    renderLotOrder();
    try {
      const result = await deskApi('lots/order/', reset ? { parent, reset: true } : { parent, lots: order });
      lotsView.rows = result;
    } catch (e) {
      toast(`Ordre des lots : ${e.message}`, true);
    }
    lotsView.orderBusy = false;
    renderLotOrder();
  };
  const line = (row) => {
    const siblings = level(row);
    const index = siblings.indexOf(row.id);
    const subs = children.get(row.id) || [];
    const open = lotsView.orderOpen.has(row.id);
    const move = (step) => {
      const next = siblings.slice();
      [next[index], next[index + step]] = [next[index + step], next[index]];
      send(parentOf(row), next);
    };
    const busy = lotsView.orderBusy;
    const item = el('li', { class: 'dl-order-row', style: `padding-left:${(row.depth || 0) * 1.4}em` },
      el('button', { type: 'button', class: 'secondary small', 'aria-label': `Monter ${row.name}`, disabled: busy || index <= 0 ? 'disabled' : false, onclick: () => move(-1) }, '▲'),
      el('button', { type: 'button', class: 'secondary small', 'aria-label': `Descendre ${row.name}`, disabled: busy || index + 1 >= siblings.length ? 'disabled' : false, onclick: () => move(1) }, '▼'),
      subs.length ? el('button', { type: 'button', class: 'text-link', title: open ? 'Replier les sous-lots' : 'Ranger les sous-lots',
        onclick: () => { if (open) lotsView.orderOpen.delete(row.id); else lotsView.orderOpen.add(row.id); renderLotOrder(); } }, open ? '▾' : '▸') : el('span', { class: 'dl-order-pad' }),
      el('span', {}, row.name),
      el('span', { class: 'hint' }, ` ${[lotKind(row), subs.length ? nb(subs.length, 'sous-lot') : '', row.hidden ? 'caché dans la vérif' : ''].filter(Boolean).join(' · ')}`));
    return [item, ...(open ? subs.flatMap(line) : [])];
  };
  const top = children.get('') || [];
  box.replaceChildren(
    el('p', {}, 'Rangez les lots dans l\'ordre voulu avec les flèches. Les lots à traiter restent en haut des listes (rouge, puis orange) ; cet ordre range '
      + 'ensuite les lots de même couleur, sur le web comme au poste. Dépliez un lot pour ranger ses sous-lots entre eux.'),
    el('div', { class: 'desk-actions dl-actions' },
      el('label', { class: 'dl-check' }, (() => { const box2 = el('input', { type: 'checkbox' }); box2.checked = lotsView.showStorage;
        box2.addEventListener('change', () => { lotsView.showStorage = box2.checked; renderLotOrder(); }); return box2; })(), ' Rangements du stock'),
      el('button', { type: 'button', class: 'secondary', disabled: lotsView.orderBusy ? 'disabled' : false, title: 'Ordre par défaut des lots globaux : par type, puis par nom. Les sous-lots gardent leur ordre.',
        onclick: async () => { if (await confirmDialog('Remettre l\'ordre par défaut ?', 'Les lots globaux reprennent l\'ordre par type, puis par nom.', 'Remettre')) send('', [], true); } },
      'Remettre l\'ordre par défaut')),
    !lotsView.loaded ? el('p', { class: 'hint' }, lotsView.error || 'Chargement…') : '',
    el('ul', { class: 'dl-order-list' }, ...top.filter((row) => !row.storage).flatMap(line)),
    lotsView.showStorage ? el('h3', {}, 'Rangements du stock') : '',
    lotsView.showStorage ? el('ul', { class: 'dl-order-list' }, ...top.filter((row) => row.storage).flatMap(line)) : '');
}

// ------------------------------------------------------------------------------------------------

deskScreen('lots', {
  render: renderLotsScreen,
  update: updateLotsScreen,
  // un lot scanne (etiquette publique, cle, scelle) ouvre sa fiche
  scan(scan) {
    if (!['lot', 'seal', 'sealopen'].includes(scan.kind) || !scan.id) return false;
    const row = lotRow(scan.id);
    deskGo(lotsPath(row && !row.active ? 'archives' : 'lots', scan.id), { replace: !!lotsView.id });
    return true;
  },
  escape() {
    if (lotsView.creating || lotsView.id) { deskGo(lotsPath(lotsView.tab)); return true; }
    return false;
  },
});
deskGotoSources.push((query) => [
  { label: '🎒 Nouveau lot', hint: 'Lots', run: () => deskGo('lots/nouveau') },
  { label: '🎒 Ordre des lots', hint: 'Lots', run: () => deskGo('lots/ordre') },
  ...(query ? lotsView.rows.filter((row) => row.active).map((row) => ({ label: `🎒 ${row.name}`, hint: lotKind(row), run: () => deskGo(lotsPath('lots', row.id)) })) : []),
]);
