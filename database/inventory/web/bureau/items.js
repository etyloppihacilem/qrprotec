/* QRProtec - bureau : ecran Items (F7), comme les onglets Items et Entretien de la fenetre Inventaire du poste
 * (app/src/ui/windows/inventory_window.cpp, draw_items, draw_item_actions, draw_equipment).
 *
 * Onglet Items : tous les items (500 plus recents, ou jusqu'a 5000), recherche par iid, filtres type, lieu (lot, stock),
 * statut et « Derniers scans » ; selection multiple (Ctrl/Maj-clic) ; fiche a droite : etat, dates, reception,
 * historique (items/<iid>/history/, comme la fiche web), et les actions du poste : decouper, remettre en stock,
 * supprimer / restaurer, desactiver / reactiver (rappel produit, admins, toute la reception), revision et
 * desinfection, reimpression (etiquettes rendues et imprimees par le poste, web/bureau/print.js). Plusieurs items
 * choisis : les memes actions en groupe.
 * Onglet Entretien : materiel non consommable suivi (maintenance/), la prochaine echeance d'abord, et l'entretien des
 * lots eux-memes ; revision, desinfection ou date saisie dans la fiche (un ecran avec retour, pas une popup).
 *
 * Adresses : #items, #items/<iid>, #items/<iid>/<action>, #items/entretien, #items/entretien/<iid>[/<action>],
 * #items/entretien/lot/<id>[/<action>] ; action : revision, disinfection (faire l'entretien), date-revision,
 * date-disinfection (saisir la date). Un item scanne pendant que l'ecran est ouvert ouvre sa fiche.
 * Modifier en groupe (plusieurs items choisis) : ranger dans un rangement du stock (items/store/), remettre en stock,
 * restaurer, supprimer, desactiver, reimprimer, et reviser ou desinfecter a la suite (une fiche par item, « 2/5 »,
 * « Arrêter la série »), comme « Réviser les N items de la pile » du poste ; l'onglet Entretien le propose aussi pour
 * les items des derniers scans.
 * Routes du poste ouvertes au web par le garde desk_user (urls.desk_patterns) ; le journal note « Web : passkey ».
 */
'use strict';

const ITEM_STATUSES = { active: 'Présent', missing: 'Disparu', replaced: 'Remplacé', deleted: 'Supprimé', out: 'Sorti', loose: 'Hors lot' };
const ITEMS_LIMIT = 500;     // comme le poste
const ITEMS_LIMIT_MAX = 5000; // items/?limit= du serveur
const SOON_DAYS = 30;

const itemsView = {
  tab: 'items', target: null, // { iid } ou { lot }, action
  filters: { q: '', type: '', place: '', status: '', scanned: false },
  limit: ITEMS_LIMIT, rows: [], loaded: false, loading: false, error: '', seq: 0,
  maintenance: null, soonOnly: false, // { items, lots } de maintenance/
  catalog: null, // { types, lots } des listes de filtres
  table: null, lotTable: null, split: null, root: null,
  fiche: null, // { key, hist: { tab, data, loading, error }, reception, targets, targetsFor }
  series: null, // revision ou desinfection a la suite : { kind, items: [item], index }
};

const itemPlace = (item) => (item.status === 'loose' ? 'Hors lot' : item.location ? item.location_name : 'Stock · sans rangement');
const itemAttention = (item) => !!(item.expired || item.disabled);

function parseItemsRest(rest) {
  const parts = String(rest || '').split('/').filter(Boolean);
  const tab = parts[0] === 'entretien' ? (parts.shift(), 'entretien') : 'items';
  if (parts[0] === 'lot' && parts[1]) return { tab, target: { lot: parts[1] }, action: parts[2] || '' };
  return { tab, target: parts[0] ? { iid: parts[0] } : null, action: parts[1] || '' };
}

function itemsPath(tab, target, action = '') {
  const base = tab === 'entretien' ? 'items/entretien' : 'items';
  if (!target) return base;
  return `${base}/${target.lot ? `lot/${target.lot}` : target.iid}${action ? `/${action}` : ''}`;
}

// Retour d'un sous-ecran (revision, date) : retour du navigateur quand on y est venu du bureau
function itemsBack() {
  if (history.state && history.state.desk) history.back();
  else deskGo(itemsPath(itemsView.tab, itemsView.target), { replace: true });
}

// ------------------------------------------------------------------------------------------------
// Chargements

async function loadItemsCatalog() {
  if (itemsView.catalog) return;
  itemsView.catalog = { types: [], lots: [] };
  try {
    const [types, lots] = await Promise.all([deskApi('item-types/'), api('lots/summary/', { user: credentials() })]);
    itemsView.catalog = {
      types: types.filter((row) => !row.archived).sort((a, b) => a.name.localeCompare(b.name, 'fr')),
      lots: lots.slice().sort((a, b) => (a.tree_order ?? 0) - (b.tree_order ?? 0)),
    };
  } catch (e) {
    toast(`Listes des filtres : ${e.message}`, true);
  }
  if (itemsView.tab === 'items' && itemsView.root && itemsView.root.isConnected) {
    renderItemsFilters();
    const rows = itemsView.table ? itemsView.table.selected() : [];
    if (!itemsView.target && rows.length > 1) showGroupFiche(rows); // rangements du stock maintenant connus
  }
}

function scannedIids() {
  return [...new Set(deskScans.filter((entry) => entry.scan.kind === 'item' && entry.scan.id).map((entry) => entry.scan.id))];
}

async function loadItems() {
  const { filters } = itemsView;
  const params = new URLSearchParams({ limit: String(itemsView.limit) });
  if (filters.q) params.set('q', filters.q);
  if (filters.type) params.set('type', filters.type);
  if (filters.place) params.set('location', filters.place);
  if (filters.status) params.set('status', filters.status);
  if (filters.scanned) params.set('iids', scannedIids().join(','));
  const seq = ++itemsView.seq;
  itemsView.loading = true;
  itemsView.error = '';
  renderItemsStatus();
  try {
    const rows = await deskApi(`items/?${params}`);
    if (seq !== itemsView.seq) return;
    // ce qui demande de l'attention (perime, desactive) en haut, puis les plus recents comme au poste
    itemsView.rows = rows.map((row, index) => ({ ...row, order: index }))
      .sort((a, b) => (itemAttention(b) - itemAttention(a)) || a.order - b.order);
    itemsView.loaded = true;
  } catch (e) {
    if (seq !== itemsView.seq) return;
    itemsView.error = e.message;
    itemsView.rows = [];
  }
  itemsView.loading = false;
  if (itemsView.table && itemsView.tab === 'items') itemsView.table.setRows(itemsView.rows);
  renderItemsStatus();
  syncItemsSelection();
}

async function loadMaintenance() {
  itemsView.loading = true;
  itemsView.error = '';
  renderItemsStatus();
  try {
    itemsView.maintenance = await deskApi('maintenance/');
  } catch (e) {
    itemsView.error = e.message;
    itemsView.maintenance = itemsView.maintenance || { items: [], lots: [] };
  }
  itemsView.loading = false;
  if (itemsView.tab === 'entretien' && itemsView.table) {
    itemsView.table.setRows(maintenanceRows());
    itemsView.lotTable.setRows(itemsView.maintenance.lots);
    renderMaintenanceBar(); // series des derniers scans
  }
  renderItemsStatus();
  syncItemsSelection();
}

// Fiche a jour d'un item : dans la liste chargee, sinon lue au serveur (scan, adresse ouverte directement)
async function fetchItem(iid) {
  const rows = await deskApi(`items/?iids=${encodeURIComponent(iid)}&limit=1`);
  return rows[0] || null;
}

function reloadCurrent() {
  if (itemsView.tab === 'entretien') return loadMaintenance();
  return loadItems();
}

// ------------------------------------------------------------------------------------------------
// Ecran

function renderItemsScreen(root, rest) {
  const route = parseItemsRest(rest);
  itemsView.root = root;
  itemsView.tab = route.tab;
  itemsView.target = route.target;
  itemsView.action = route.action;
  itemsView.fiche = null;
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Items' },
    ...[['items', 'Items'], ['entretien', 'Entretien']].map(([id, label]) => el('button', { type: 'button', role: 'tab',
      class: id === route.tab ? 'active' : '', 'aria-selected': String(id === route.tab), onclick: () => deskGo(itemsPath(id, null)) }, label)));
  const bar = el('div', { class: 'desk-list-bar desk-items-bar', id: 'items-bar' });
  const status = el('div', { class: 'desk-items-status', id: 'items-status' });
  const list = route.tab === 'entretien' ? buildMaintenanceList() : buildItemsList();
  const split = deskSplit({ list: el('div', { class: 'desk-items-list' }, bar, status, list), id: `items-${route.tab}`,
    empty: route.tab === 'entretien' ? 'Choisissez un matériel ou un lot pour le réviser, le désinfecter ou saisir une date.'
      : 'Choisissez un item pour voir sa fiche (Ctrl + clic ou Maj + clic pour en choisir plusieurs).' });
  itemsView.split = split;
  root.append(el('div', { class: 'desk-items' }, tabs, split.node));
  if (route.tab === 'entretien') {
    renderMaintenanceBar();
    loadMaintenance();
  } else {
    renderItemsFilters();
    loadItemsCatalog();
    loadItems();
  }
  showItemsFiche();
}

function updateItemsScreen(rest) {
  const route = parseItemsRest(rest);
  if (!itemsView.split || !itemsView.split.node.isConnected || route.tab !== itemsView.tab) return false;
  const same = JSON.stringify(route.target) === JSON.stringify(itemsView.target);
  itemsView.target = route.target;
  itemsView.action = route.action;
  if (!same) itemsView.fiche = null;
  syncItemsSelection();
  showItemsFiche();
  return true;
}

function buildItemsList() {
  const table = deskTable({
    columns: [
      { key: 'iid', label: 'iid', width: '13em', render: (row) => el('span', { class: 'mono' }, row.iid) },
      { key: 'type_name', label: 'Type', filter: true },
      { key: 'peremption', label: 'Péremption', sort: 'date', width: '7.5em', render: (row) => (row.peremption ? fmtDate(row.peremption) : '–') },
      { key: 'place', label: 'Emplacement', filter: true, value: itemPlace },
      { key: 'status', label: 'Statut', width: '8em', value: (row) => ITEM_STATUSES[row.status] || row.status,
        render: (row) => [ITEM_STATUSES[row.status] || row.status, row.disabled ? el('span', { class: 'desk-tag bad', title: row.disabled_reason || '' }, 'désactivé') : ''] },
    ],
    rows: itemsView.rows,
    rowId: (row) => row.iid,
    rowClass: (row) => (itemAttention(row) ? 'bad' : row.status !== 'active' ? 'off' : ''),
    empty: 'Aucun item ne correspond.',
    placeholder: 'Filtrer la liste (type, lieu…)',
    onSelect: (rows) => selectItems(rows),
  });
  itemsView.table = table;
  return table.node;
}

function selectItems(rows) {
  if (rows.length === 1) {
    deskGo(itemsPath(itemsView.tab, { iid: rows[0].iid }), { replace: !!itemsView.target, quiet: true });
    itemsView.target = { iid: rows[0].iid };
    itemsView.action = '';
    itemsView.fiche = null;
    showItemsFiche();
    return;
  }
  deskGo(itemsPath(itemsView.tab, null), { replace: true, quiet: true });
  itemsView.target = null;
  itemsView.action = '';
  itemsView.fiche = null;
  if (rows.length > 1) showGroupFiche(rows); else itemsView.split.clearFiche();
}

function syncItemsSelection() {
  const { target } = itemsView;
  if (itemsView.table && !(itemsView.table.selected().length > 1 && !target)) itemsView.table.select(target && target.iid ? [target.iid] : []);
  if (itemsView.lotTable) itemsView.lotTable.select(target && target.lot ? [target.lot] : []);
  // fiche deja affichee : relue avec la ligne a jour (apres une action)
  if (target && itemsView.fiche && !itemsView.action) showItemsFiche();
}

function renderItemsFilters() {
  const bar = $('#items-bar');
  if (!bar) return;
  const { filters } = itemsView;
  const catalog = itemsView.catalog || { types: [], lots: [] };
  const search = el('input', { type: 'search', class: 'desk-filter', placeholder: 'Rechercher un iid (Entrée)', value: filters.q,
    'aria-label': 'Rechercher un iid', autocomplete: 'off', spellcheck: 'false' });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); filters.q = search.value.trim(); loadItems(); }
  });
  search.addEventListener('search', () => { if (!search.value && filters.q) { filters.q = ''; loadItems(); } });
  const select = (label, value, options, onchange) => {
    const node = el('select', { 'aria-label': label }, ...options.map(([v, text]) => el('option', { value: v }, text)));
    node.value = value;
    node.addEventListener('change', () => onchange(node.value));
    return node;
  };
  const type = select('Type', filters.type, [['', 'Tous les types'], ...catalog.types.map((row) => [row.type, row.name])],
    (value) => { filters.type = value; loadItems(); });
  const place = select('Lieu', filters.place, [['', 'Tous les lieux'], ['stock', 'En stock (rangements compris)'],
    ...catalog.lots.map((lot) => [lot.id, `${'  '.repeat(lot.depth || 0)}${lot.name}`])],
  (value) => { filters.place = value; loadItems(); });
  const status = select('Statut', filters.status, [['', 'Tous statuts'], ['active', 'Présents'], ['missing', 'Disparus'],
    ['replaced', 'Remplacés'], ['deleted', 'Supprimés'], ['out', 'Sortis'], ['loose', 'Hors lot']],
  (value) => { filters.status = value; loadItems(); });
  const scanned = el('input', { type: 'checkbox' });
  scanned.checked = filters.scanned;
  scanned.addEventListener('change', () => { filters.scanned = scanned.checked; loadItems(); });
  bar.replaceChildren(search, type, place, status,
    el('label', { class: 'desk-check', title: 'Seulement les items des derniers scans (pile de scans)' }, scanned, ' Derniers scans'),
    el('button', { type: 'button', class: 'secondary', onclick: () => loadItems() }, icon('refresh'), 'Actualiser'));
}

function renderItemsStatus() {
  const box = $('#items-status');
  if (!box) return;
  const parts = [];
  if (itemsView.error) parts.push(el('div', { class: 'desk-alert bad' }, itemsView.error));
  if (itemsView.loading) parts.push(el('span', { class: 'hint' }, 'Chargement…'));
  if (itemsView.tab === 'items' && !itemsView.loading && itemsView.filters.scanned && !scannedIids().length) {
    parts.push(el('span', { class: 'hint' }, 'Aucun item dans les derniers scans : scannez des items pour les voir ici.'));
  }
  if (itemsView.tab === 'items' && !itemsView.loading && itemsView.rows.length >= itemsView.limit) {
    parts.push(el('span', { class: 'hint' }, `Les ${itemsView.limit} plus récents seulement : affinez la recherche.`));
    if (itemsView.limit < ITEMS_LIMIT_MAX) {
      parts.push(el('button', { type: 'button', class: 'text-link', onclick: () => { itemsView.limit = ITEMS_LIMIT_MAX; loadItems(); } },
        `Afficher jusqu'à ${ITEMS_LIMIT_MAX}`));
    }
  }
  box.replaceChildren(...parts);
  box.hidden = !parts.length;
}

// ------------------------------------------------------------------------------------------------
// Onglet Entretien

const maintenanceOf = (row, kind) => (row.maintenance || []).find((m) => m.kind === kind) || null;
const dueSoon = (m) => !!(m && (m.late || (m.due && parseDate(m.due) <= new Date(today().getTime() + SOON_DAYS * 86400000))));

function maintenanceRows() {
  const rows = (itemsView.maintenance && itemsView.maintenance.items) || [];
  return itemsView.soonOnly ? rows.filter((row) => dueSoon(maintenanceOf(row, 'revision')) || dueSoon(maintenanceOf(row, 'disinfection'))) : rows;
}

function dueText(m) {
  if (!m) return '—';
  if (!m.due) return el('span', { class: 'hint' }, 'pas prévue');
  return el('span', { class: m.late ? 'desk-due late' : dueSoon(m) ? 'desk-due soon' : 'desk-due', title: cycleLabel(m) },
    fmtDate(m.due) + (m.late ? ' (en retard)' : ''));
}

function cycleLabel(m) {
  let text = m.months === 1 ? 'Tous les mois' : `Tous les ${m.months} mois`;
  if (m.cycle_month && m.months > 1 && !m.late) text += `, mois ${m.cycle_month} sur ${m.months}`;
  if (m.done_at) text += `. Dernière le ${fmtDate(m.done_at.slice(0, 10))}${m.done_by ? ` par ${m.done_by}` : ''}`;
  return text;
}

function buildMaintenanceList() {
  const dueValue = (m) => (m && m.due ? m.due : '');
  const table = deskTable({
    columns: [
      { key: 'type_name', label: 'Type', filter: true },
      { key: 'iid', label: 'iid', width: '12em', render: (row) => el('span', { class: 'mono' }, row.iid) },
      { key: 'place', label: 'Emplacement', value: itemPlace,
        render: (row) => [itemPlace(row), row.disabled ? el('span', { class: 'desk-tag bad' }, 'désactivé') : ''] },
      { key: 'revision', label: 'Révision', sort: 'date', width: '10em', value: (row) => dueValue(maintenanceOf(row, 'revision')),
        render: (row) => dueText(maintenanceOf(row, 'revision')) },
      { key: 'disinfection', label: 'Désinfection', sort: 'date', width: '10em', value: (row) => dueValue(maintenanceOf(row, 'disinfection')),
        render: (row) => dueText(maintenanceOf(row, 'disinfection')) },
    ],
    rows: maintenanceRows(),
    rowId: (row) => row.iid,
    rowClass: (row) => ((row.maintenance || []).some((m) => m.late) ? 'bad' : row.status !== 'active' ? 'off' : ''),
    empty: 'Aucun matériel non consommable suivi.',
    placeholder: 'Rechercher (type, iid, lieu)',
    multi: false,
    onSelect: (rows) => {
      if (!rows.length) return;
      openMaintenanceTarget({ iid: rows[0].iid });
    },
  });
  const lotTable = deskTable({
    columns: [
      { key: 'name', label: 'Lot', render: (row) => [row.name, ' ', el('span', { class: 'hint' }, row.lot_type_name)] },
      { key: 'revision', label: 'Révision', sort: 'date', width: '10em', value: (row) => dueValue(row.revision), render: (row) => dueText(row.revision) },
      { key: 'disinfection', label: 'Désinfection', sort: 'date', width: '10em', value: (row) => dueValue(row.disinfection), render: (row) => dueText(row.disinfection) },
    ],
    rows: [],
    rowId: (row) => row.id,
    rowClass: (row) => ((row.revision && row.revision.late) || (row.disinfection && row.disinfection.late) ? 'bad' : ''),
    empty: 'Aucun lot suivi (révision ou désinfection du lot lui-même).',
    placeholder: 'Rechercher un lot',
    multi: false,
    onSelect: (rows) => { if (rows.length) openMaintenanceTarget({ lot: rows[0].id }); },
  });
  itemsView.table = table;
  itemsView.lotTable = lotTable;
  return el('div', { class: 'desk-maintenance-lists' }, table.node,
    el('section', { class: 'desk-maintenance-lots' },
      el('h3', {}, 'Entretien des lots'),
      el('p', { class: 'hint' }, 'Révision et désinfection d\'un lot lui-même (cellule du VPS, caisson…) : la périodicité se règle dans la fiche du lot.'),
      lotTable.node));
}

function openMaintenanceTarget(target) {
  if (JSON.stringify(target) === JSON.stringify(itemsView.target) && !itemsView.action) return;
  deskGo(itemsPath('entretien', target), { replace: !!itemsView.target && !itemsView.action, quiet: true });
  itemsView.target = target;
  itemsView.action = '';
  itemsView.fiche = null;
  if (target.iid && itemsView.lotTable) itemsView.lotTable.select([]);
  if (target.lot && itemsView.table) itemsView.table.select([]);
  showItemsFiche();
}

function renderMaintenanceBar() {
  const bar = $('#items-bar');
  if (!bar) return;
  const soon = el('input', { type: 'checkbox' });
  soon.checked = itemsView.soonOnly;
  soon.addEventListener('change', () => {
    itemsView.soonOnly = soon.checked;
    itemsView.table.setRows(maintenanceRows());
  });
  const scanned = new Set(scannedIids());
  const series = ['revision', 'disinfection'].map((kind) => {
    const rows = ((itemsView.maintenance && itemsView.maintenance.items) || []).filter((row) => scanned.has(row.iid) && maintenanceOf(row, kind));
    return rows.length >= 2 ? el('button', { type: 'button', class: 'primary', title: 'Une fiche par item scanné, l\'un après l\'autre ; « Arrêter la série » s\'arrête là.',
      onclick: () => startMaintenanceSeries(rows, kind) }, `${kind === 'revision' ? 'Réviser' : 'Désinfecter'} les ${rows.length} items des derniers scans`) : '';
  });
  bar.replaceChildren(...series,
    el('p', { class: 'hint desk-items-intro' }, 'Matériel non consommable (lecteurs de glycémie, attelles, bouteilles d\'O2…) : prochaines révisions et désinfections, la plus proche en haut. La périodicité se règle sur le type d\'item.'),
    el('label', { class: 'desk-check' }, soon, ` En retard ou dans les ${SOON_DAYS} jours`),
    el('button', { type: 'button', class: 'secondary', onclick: () => loadMaintenance() }, icon('refresh'), 'Actualiser'));
}

// ------------------------------------------------------------------------------------------------
// Fiche d'un item

function findItemRow(iid) {
  const lists = [itemsView.rows, (itemsView.maintenance && itemsView.maintenance.items) || []];
  for (const rows of lists) {
    const row = rows.find((item) => item.iid === iid);
    if (row) return row;
  }
  return null;
}

async function showItemsFiche() {
  const { split, target, action } = itemsView;
  if (!split) return;
  if (!target) {
    if (!(itemsView.table && itemsView.table.selected().length > 1)) split.clearFiche();
    return;
  }
  if (target.lot) { showLotMaintenanceFiche(target.lot, action); return; }
  const key = target.iid;
  let item = findItemRow(key);
  if (!item) {
    split.showFiche(el('p', { class: 'hint' }, 'Chargement…'));
    try {
      item = await fetchItem(key);
    } catch (e) {
      if (itemsView.target && itemsView.target.iid === key) split.showFiche(el('div', { class: 'desk-alert bad' }, e.message));
      return;
    }
    if (!itemsView.target || itemsView.target.iid !== key) return;
    if (!item) { split.showFiche(el('div', { class: 'desk-alert bad' }, `Item inconnu : ${key}`)); return; }
  }
  if (!itemsView.fiche || itemsView.fiche.key !== key) {
    itemsView.fiche = { key, hist: { tab: 'item', data: {}, loading: false, error: '' }, reception: undefined, targets: undefined };
    loadItemExtras(item);
  }
  if (action === 'revision' || action === 'disinfection') { showMaintenanceForm({ item }, action, false); return; }
  if (action === 'date-revision' || action === 'date-disinfection') { showMaintenanceForm({ item }, action.slice(5), true); return; }
  renderItemFiche(item);
}

// Reception de l'item (rappel produit : « Toute sa réception ») et sous-types du decoupage, lus a part
async function loadItemExtras(item) {
  const fiche = itemsView.fiche;
  const iid = item.iid;
  const refresh = () => { if (itemsView.fiche === fiche && !itemsView.action) renderItemFiche(findItemRow(iid) || item); };
  deskApi(`receptions/?item=${encodeURIComponent(iid)}`).then((rows) => { fiche.reception = rows[0] || null; refresh(); })
    .catch(() => { fiche.reception = null; });
  if (item.status === 'active') {
    deskApi(`items/${encodeURIComponent(iid)}/split/`).then((data) => { fiche.targets = data.targets || []; refresh(); })
      .catch(() => { fiche.targets = []; });
  }
  loadItemHistory(item);
}

async function loadItemHistory(item, more = false) {
  const fiche = itemsView.fiche;
  if (!fiche) return;
  const hist = fiche.hist;
  const tab = hist.tab;
  const current = hist.data[tab];
  const body = { view: tab };
  if (more && current && current.next_days) body.days = current.next_days;
  hist.loading = true;
  hist.error = '';
  try {
    hist.data[tab] = await deskApi(`items/${encodeURIComponent(item.iid)}/history/`, body);
  } catch (e) {
    hist.error = e.message;
  }
  hist.loading = false;
  if (itemsView.fiche === fiche && !itemsView.action) renderItemFiche(findItemRow(item.iid) || item);
}

const fact = (label, ...value) => [el('dt', {}, label), el('dd', {}, ...value)];

function itemBanner(item) {
  const status = item.status !== 'active' ? ITEM_STATUSES[item.status] : '';
  const suffix = status ? ` · ${status}` : '';
  const late = (item.maintenance || []).filter((m) => m.late);
  const blocking = late.find((m) => !m.usable);
  if (item.disabled) return ['bad', `Désactivé : à remplacer${suffix}`];
  if (item.unusable) return ['bad', `Signalé inutilisable : à remplacer${suffix}`];
  if (item.outdated) return ['bad', `Périmé${suffix}`];
  if (item.expired && blocking) return ['bad', `${blocking.label} en retard : inutilisable avant ${blocking.noun}${suffix}`];
  if (item.expired) return ['bad', `À remplacer${suffix}`];
  if (late.length) return ['warn', `${late.map((m) => m.label).join(' et ')} en retard, toujours utilisable${suffix}`];
  if (status) return ['warn', status];
  return ['ok', 'Valide'];
}

function renderItemFiche(item) {
  const fiche = itemsView.fiche;
  const [kind, text] = itemBanner(item);
  const reception = fiche && fiche.reception;
  const ficheUrl = new URL(`item?id=${encodeURIComponent(item.iid)}`, document.baseURI).href;
  itemsView.split.showFiche(
    deskFicheHead(item.type_name, item.iid,
      printable([item]).length ? el('button', { type: 'button', class: 'secondary', onclick: () => reprintItems([item]) }, 'Réimprimer l\'étiquette') : '',
      el('a', { class: 'button-link secondary', href: ficheUrl, target: 'qrprotec-fiche' }, 'Fiche web ↗')),
    el('div', { class: `desk-alert ${kind}` }, text),
    el('dl', { class: 'facts' },
      fact('Péremption', item.peremption ? fmtDate(item.peremption) : 'Non périssable'),
      fact('Emplacement', itemPlace(item)),
      fact('Statut', ITEM_STATUSES[item.status] || item.status),
      item.status === 'out' && item.out_until ? fact('Compté utilisé', `le ${fmtDate(item.out_until)} s'il ne revient pas`) : [],
      item.disabled ? fact('Désactivé', item.disabled_reason || '–', el('div', { class: 'hint' },
        [item.disabled_at ? `le ${fmtDate(item.disabled_at.slice(0, 10))}` : '', item.disabled_by ? `par ${item.disabled_by}` : ''].filter(Boolean).join(' '))) : [],
      item.deleted_reason ? fact('Raison', item.deleted_reason) : [],
      fact('Dernier passage', item.last_seen ? fmtDateTime(item.last_seen, { long: true }) + (item.last_seen_by ? ` par ${item.last_seen_by}` : '') : '–'),
      fact('Ajouté', item.added ? fmtDateTime(item.added, { long: true }) + (item.added_by ? ` par ${item.added_by}` : '') : '–'),
      reception ? fact('Réception', `${nb(reception.count, 'item')} reçus ensemble`
        + (reception.sealed_pack ? (reception.sealed_packs > 1 ? ` (${nb(reception.sealed_packs, 'paquet fermé', 'paquets fermés')})` : ` (paquet fermé ${reception.sealed_pack})`) : ''),
      ' ', el('button', { type: 'button', class: 'text-link', style: 'padding: 0', onclick: () => deskGo(`reception/passees/${reception.item}`) }, 'Voir la réception')) : [],
      item.sealed_pack ? fact('Paquet fermé', item.sealed_pack) : [],
      item.gauge ? fact('Jauge', item.gauge_level != null ? `${item.gauge_level} bar` : 'Jamais relevée',
        item.gauge_advice ? el('div', { class: 'hint' }, item.gauge_advice) : '') : [],
      ...(item.maintenance || []).flatMap((m) => [
        fact(m.label, m.due ? `prochaine le ${fmtDate(m.due)}${m.late ? ' (en retard)' : ''}` : 'pas encore prévue',
          el('div', { class: 'hint' }, cycleLabel(m) + (m.usable ? '' : ', inutilisable en retard'))),
      ])),
    maintenanceActions({ item }),
    itemActions(item),
    itemHistoryBlock(item),
    deskPrint.panel());
}

function maintenanceActions(target) {
  const item = target.item;
  const rows = item ? (['deleted', 'replaced'].includes(item.status) ? [] : item.maintenance || [])
    : ['revision', 'disinfection'].map((kind) => target.lot[kind]).filter(Boolean);
  if (!rows.length) {
    return itemsView.tab === 'entretien' && item
      ? el('p', { class: 'hint' }, 'Ni révision ni désinfection pour ce type : réglez-les dans le type d\'item.') : '';
  }
  return el('section', { class: 'desk-section' }, el('h3', {}, 'Entretien'),
    el('div', { class: 'desk-actions' }, ...rows.flatMap((m) => [
      el('button', { type: 'button', class: 'primary', onclick: () => deskGo(itemsPath(itemsView.tab, itemsView.target, m.kind)) }, m.verb),
      el('button', { type: 'button', class: 'secondary', onclick: () => deskGo(itemsPath(itemsView.tab, itemsView.target, `date-${m.kind}`)) },
        `Date de ${m.noun}…`),
    ])));
}

// Actions du poste (Actions avancees) sur un item
function itemActions(item) {
  const fiche = itemsView.fiche;
  const sections = [];
  // decoupage d'un item a unites en plus petits sous-types (sachet de 5 dosettes → 5 dosettes)
  if (item.status === 'active' && fiche && fiche.targets && fiche.targets.length) {
    const choice = el('select', { 'aria-label': 'Découper en' }, ...fiche.targets.map((target, index) =>
      el('option', { value: String(index) }, `${target.count} × ${target.name}`)));
    sections.push(el('section', { class: 'desk-section' }, el('h3', {}, 'Découper'),
      el('p', { class: 'hint' }, 'Le conditionnement est ouvert pour être rangé à l\'unité : même péremption, même lot ou rangement. L\'item découpé est retiré ; les nouveaux items ont chacun leur étiquette, à imprimer et coller.'),
      el('div', { class: 'desk-actions' }, choice, el('button', { type: 'button', class: 'secondary', onclick: async () => {
        const target = fiche.targets[Number(choice.value)];
        if (!await confirmDialog(`Découper en ${target.count} × ${target.name} ?`,
          `Son étiquette est à jeter : les ${target.count} nouveaux items ont chacun la leur, à imprimer et coller.`, 'Découper')) return;
        try {
          const data = await deskApi(`items/${encodeURIComponent(item.iid)}/split/`, { type: target.type });
          toast(`${nb(data.items.length, 'item créé', 'items créés')} : « Imprimer » envoie leurs étiquettes au poste.`);
          await afterItemsAction(data.items.map((row) => row.iid));
        } catch (e) { toast(e.message, true); }
      } }, 'Découper'))));
  }
  if (item.status === 'loose') {
    sections.push(el('section', { class: 'desk-section' }, el('h3', {}, 'Hors lot'),
      el('p', { class: 'hint' }, 'Non consommable retiré de son lot : il rejoint le stock à la main, ou en le scannant à une vérif du stock.'),
      el('button', { type: 'button', class: 'secondary', onclick: () => itemsToStock([item]) }, 'Remettre en stock')));
  }
  if (item.status === 'deleted') {
    sections.push(el('section', { class: 'desk-section' }, el('h3', {}, 'Supprimé'),
      el('button', { type: 'button', class: 'secondary', onclick: () => restoreItems([item]) }, 'Restaurer l\'item')));
  } else {
    sections.push(deleteSection([item]));
  }
  if (!['deleted', 'replaced'].includes(item.status)) sections.push(disableSection([item]));
  return el('div', {}, ...sections);
}

function reasonInput(placeholder) {
  return el('input', { type: 'text', class: 'desk-input', maxlength: '128', placeholder, autocomplete: 'off' });
}

function deleteSection(items) {
  const reason = reasonInput('Raison (obligatoire)');
  const button = el('button', { type: 'button', class: 'danger', disabled: '' },
    items.length > 1 ? `Marquer ${nb(items.length, 'item')} comme supprimés` : 'Marquer comme supprimé');
  reason.addEventListener('input', () => { button.disabled = !reason.value.trim(); });
  button.addEventListener('click', () => deleteItems(items, reason.value.trim()));
  return el('section', { class: 'desk-section' }, el('h3', {}, 'Supprimer'),
    el('p', { class: 'hint' }, 'Les items ne sont normalement pas supprimés : les vérifs détectent les disparitions. Seulement pour un cas exceptionnel (casse, erreur de saisie).'),
    el('div', { class: 'desk-actions' }, reason, button));
}

function disableSection(items) {
  const reception = items.length === 1 && itemsView.fiche ? itemsView.fiche.reception : null;
  const head = el('h3', {}, 'Rappel produit, non-conformité');
  if (!isAdmin()) return el('section', { class: 'desk-section' }, head, el('p', { class: 'hint' }, 'La désactivation d\'un item est réservée aux administrateurs.'));
  const disabled = items.filter((item) => item.disabled);
  const enabled = items.filter((item) => !item.disabled);
  const parts = [head];
  if (disabled.length) {
    parts.push(el('div', { class: 'desk-actions' }, el('button', { type: 'button', class: 'secondary',
      onclick: () => sendDisable({ disabled: false, items: disabled.map((item) => item.iid) }, disabled.length > 1 ? 'Items réactivés' : 'Item réactivé') },
    disabled.length > 1 ? `Réactiver ${nb(disabled.length, 'item')}` : 'Réactiver l\'item')));
  }
  if (enabled.length) {
    const reason = reasonInput('Raison (obligatoire), ex : rappel produit');
    const count = reception ? reception.count : 1;
    const whole = el('input', { type: 'checkbox' });
    const button = el('button', { type: 'button', class: 'danger', disabled: '' });
    const label = () => { button.textContent = whole.checked ? `Désactiver la réception (${count} items)`
      : enabled.length > 1 ? `Désactiver ${nb(enabled.length, 'item')}` : 'Désactiver l\'item'; };
    reason.addEventListener('input', () => { button.disabled = !reason.value.trim(); });
    whole.addEventListener('change', label);
    label();
    button.addEventListener('click', async () => {
      const all = whole.checked;
      const question = all ? `Désactiver les ${count} items reçus avec celui-ci ?` : enabled.length > 1 ? `Désactiver ${nb(enabled.length, 'item')} ?` : 'Désactiver cet item ?';
      if (!await confirmDialog(question, 'Un item désactivé est invalide comme s\'il était périmé : il ne compte plus dans son lot et doit être remplacé.', 'Désactiver', 'danger')) return;
      const body = { disabled: true, reason: reason.value.trim() };
      if (all) body.reception = enabled[0].iid; else body.items = enabled.map((item) => item.iid);
      sendDisable(body, all ? 'Réception désactivée' : enabled.length > 1 ? 'Items désactivés' : 'Item désactivé');
    });
    parts.push(el('p', { class: 'hint' }, 'Un item désactivé est invalide comme s\'il était périmé : il ne compte plus dans son lot et doit être remplacé (le remplaçant le sort du lot à la vérif).'),
      el('div', { class: 'desk-actions' }, reason,
        count > 1 ? el('label', { class: 'desk-check' }, whole, ` Toute sa réception (${count} items)`) : '', button));
  }
  return el('section', { class: 'desk-section' }, ...parts);
}

// Apres une action : liste relue, fiche gardee (ou les nouveaux items choisis apres un decoupage)
async function afterItemsAction(select = null) {
  if (itemsView.tab === 'items' && select && select.length) {
    // nouveaux items (decoupage) : montres meme s'ils sortent des filtres
    itemsView.filters = { q: '', type: '', place: '', status: '', scanned: false };
    renderItemsFilters();
  }
  await reloadCurrent();
  if (select && select.length && itemsView.table && itemsView.tab === 'items') {
    itemsView.table.select(select);
    selectItems(itemsView.table.selected());
  } else if (itemsView.target && itemsView.target.iid && !findItemRow(itemsView.target.iid)) {
    showItemsFiche(); // sorti de la liste (filtre de statut) : relu au serveur
  } else if (!itemsView.target && itemsView.table) {
    const rows = itemsView.table.selected();
    if (rows.length > 1) showGroupFiche(rows);
  }
}

async function sendDisable(body, done) {
  try {
    const data = await deskApi('items/disable/', body);
    toast(`${done} (${nb(data.count, 'item modifié', 'items modifiés')}).`);
    if (itemsView.fiche) itemsView.fiche.reception = undefined;
    await afterItemsAction();
    if (itemsView.fiche && itemsView.target) loadItemExtras(findItemRow(itemsView.target.iid) || { iid: itemsView.target.iid, status: '' });
  } catch (e) { toast(e.message, true); }
}

async function deleteItems(items, reason) {
  const question = items.length > 1 ? `Marquer ${nb(items.length, 'item')} comme supprimés ?` : 'Marquer cet item comme supprimé ?';
  if (!reason || !await confirmDialog(question, `Raison : ${reason}`, 'Supprimer', 'danger')) return;
  let done = 0;
  const errors = [];
  for (const item of items) {
    try {
      await deskApi(`items/${encodeURIComponent(item.iid)}/delete/`, { reason });
      done += 1;
    } catch (e) { errors.push(`${item.iid} : ${e.message}`); if (e.status === 403) break; }
  }
  if (done) toast(done > 1 ? `${nb(done, 'item marqué', 'items marqués')} comme supprimés.` : 'Item marqué comme supprimé.');
  if (errors.length) toast(errors.join(' · '), true);
  await afterItemsAction();
}

async function restoreItems(items) {
  let done = 0;
  const errors = [];
  for (const item of items) {
    try {
      await deskApi(`items/${encodeURIComponent(item.iid)}/restore/`, {});
      done += 1;
    } catch (e) { errors.push(`${item.iid} : ${e.message}`); if (e.status === 403) break; }
  }
  if (done) toast(done > 1 ? `${nb(done, 'item restauré', 'items restaurés')}.` : 'Item restauré.');
  if (errors.length) toast(errors.join(' · '), true);
  await afterItemsAction();
}

async function itemsToStock(items) {
  try {
    const data = await deskApi('items/to-stock/', { items: items.map((item) => item.iid) });
    const moved = (data.moved || []).length;
    toast(moved > 1 ? `${nb(moved, 'item remis', 'items remis')} en stock.` : 'Item remis en stock.');
    if (data.refused && data.refused.length) toast(data.refused.map((row) => `${row.iid} : ${row.reason}`).join(' · '), true);
    await afterItemsAction();
  } catch (e) { toast(e.message, true); }
}

// Plusieurs items choisis : actions en groupe (le poste n'y propose que la reimpression)
function showGroupFiche(rows) {
  const loose = rows.filter((item) => item.status === 'loose');
  const stocked = rows.filter((item) => item.status === 'active' && item.in_stock);
  const deleted = rows.filter((item) => item.status === 'deleted');
  const live = rows.filter((item) => item.status !== 'deleted');
  const types = new Map();
  for (const item of rows) types.set(item.type_name, (types.get(item.type_name) || 0) + 1);
  itemsView.split.showFiche(
    deskFicheHead(`${nb(rows.length, 'item')} choisis`, 'Ctrl + clic pour ajouter ou retirer, Maj + clic pour une plage, Ctrl + A : tout',
      printable(rows).length ? el('button', { type: 'button', class: 'primary', onclick: () => reprintItems(rows) },
        `Imprimer ${nb(printable(rows).length, 'étiquette')}`) : '',
      el('button', { type: 'button', class: 'secondary', onclick: () => { itemsView.table.select([]); itemsView.split.clearFiche(); } }, 'Désélectionner')),
    el('ul', { class: 'desk-type-counts' }, ...[...types].sort((a, b) => b[1] - a[1]).map(([name, count]) => el('li', {}, `${count} × ${name}`))),
    stocked.length ? storeSection(stocked, rows.length) : '',
    seriesSection(rows),
    loose.length ? el('section', { class: 'desk-section' }, el('h3', {}, 'Hors lot'),
      el('button', { type: 'button', class: 'secondary', onclick: () => itemsToStock(loose) }, `Remettre en stock ${nb(loose.length, 'item')} hors lot`)) : '',
    deleted.length ? el('section', { class: 'desk-section' }, el('h3', {}, 'Supprimés'),
      el('button', { type: 'button', class: 'secondary', onclick: () => restoreItems(deleted) }, `Restaurer ${nb(deleted.length, 'item')}`)) : '',
    live.length ? deleteSection(live) : '',
    live.filter((item) => item.status !== 'replaced').length ? disableSection(live.filter((item) => item.status !== 'replaced')) : '',
    deskPrint.panel());
}

// Ranger des items du stock dans un rangement (armoire, tiroir) ou en vrac dans le stock : items/store/, comme
// « Ranger » d'une reception passee ; les items des lots se rangent par une vérif ou un reassort (telephone)
function storeSection(items, total) {
  const storages = ((itemsView.catalog && itemsView.catalog.lots) || [])
    .filter((lot) => lot.storage && lot.active !== false && lot.lot_type !== 'stock0')
    .map((lot) => [lot.id, [...(lot.path || []).map((parent) => parent.name), lot.name].join(' › ')])
    .sort((a, b) => a[1].localeCompare(b[1], 'fr'));
  const choice = el('select', { 'aria-label': 'Rangement' }, el('option', { value: '' }, 'Stock (sans rangement)'),
    ...storages.map(([id, label]) => el('option', { value: id }, label)));
  const places = new Set(items.map((item) => item.location || ''));
  if (places.size === 1) choice.value = [...places][0];
  return el('section', { class: 'desk-section' }, el('h3', {}, 'Ranger'),
    el('p', { class: 'hint' }, items.length < total
      ? `${nb(items.length, 'item')} sur ${total} ${pl(items.length, 'est', 'sont')} en stock : seuls ceux-là sont rangés. Ceux des lots se rangent par une vérif ou un réassort.`
      : 'Dans un rangement du stock (armoire, tiroir), ou en vrac dans le stock.'),
    el('div', { class: 'desk-actions' }, choice, el('button', { type: 'button', class: 'secondary', onclick: () => storeItems(items, choice.value) },
      `Ranger ${nb(items.length, 'item')}`)));
}

async function storeItems(items, location) {
  try {
    const data = await deskApi('items/store/', { items: items.map((item) => item.iid), location });
    const lot = ((itemsView.catalog && itemsView.catalog.lots) || []).find((row) => row.id === location);
    toast(`${nb(data.count, 'item rangé', 'items rangés')} ${lot ? `dans ${lot.name}` : 'dans le stock'}.`);
    if (data.refused && data.refused.length) toast(data.refused.map((row) => `${row.iid} : ${row.reason}`).join(' · '), true);
    await afterItemsAction();
  } catch (e) { toast(e.message, true); }
}

// Revision ou desinfection des items choisis, a la suite
function seriesSection(rows) {
  const buttons = ['revision', 'disinfection'].map((kind) => {
    const list = rows.filter((item) => !['deleted', 'replaced'].includes(item.status) && maintenanceOf(item, kind));
    if (!list.length) return '';
    const m = maintenanceOf(list[0], kind);
    return el('button', { type: 'button', class: 'secondary', onclick: () => startMaintenanceSeries(list, kind) },
      `${m.verb || (kind === 'revision' ? 'Réviser' : 'Désinfecter')} ${list.length > 1 ? `les ${list.length} items` : 'l\'item'}`);
  }).filter(Boolean);
  if (!buttons.length) return '';
  return el('section', { class: 'desk-section' }, el('h3', {}, 'Entretien'),
    el('p', { class: 'hint' }, 'Une fiche par item, l\'un après l\'autre ; « Arrêter la série » s\'arrête là.'),
    el('div', { class: 'desk-actions' }, ...buttons));
}

function startMaintenanceSeries(rows, kind) {
  if (!rows.length) return;
  itemsView.series = { kind, items: rows, index: 0 };
  deskGo(itemsPath(itemsView.tab, { iid: rows[0].iid }, kind));
}

// Serie en cours pour cette fiche, ou null (on en est sorti : retour du navigateur, autre item)
function currentSeries(subject, kind) {
  const series = itemsView.series;
  if (!series) return null;
  const current = series.items[series.index];
  if (series.kind !== kind || !current || !subject || current.iid !== subject.iid) { itemsView.series = null; return null; }
  return series;
}

// Etiquettes a reimprimer (abimees, decollees, nouveaux items d'un decoupage) : envoyees au poste, qui les rend et
// les imprime dans la file de la personne (web/bureau/print.js) ; pas d'item supprime ni sans etiquette
const printable = (items) => items.filter((item) => item.status !== 'deleted' && item.physical !== false);

async function reprintItems(items) {
  const iids = printable(items).map((item) => item.iid);
  const max = (deskPrint.data && deskPrint.data.max_count) || 200;
  if (!iids.length) return;
  if (iids.length > max) { toast(`Au plus ${max} étiquettes par envoi : choisissez-en moins.`, true); return; }
  try {
    await deskPrint.send({ kind: 'reprint', items: iids });
  } catch (e) { toast(e.message, true); }
}

// ------------------------------------------------------------------------------------------------
// Historique (comme le menu ⋯ › Historique récent de la fiche web)

function historyDayLabel(value) {
  const d = new Date(value);
  const day = new Date(d); day.setHours(0, 0, 0, 0);
  const diff = Math.round((today() - day) / 86400000);
  if (diff === 0) return 'Aujourd\'hui';
  if (diff === 1) return 'Hier';
  const text = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long',
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function historyByDay(rows, line) {
  const parts = [];
  let last = '';
  for (const row of rows) {
    const day = historyDayLabel(row.at);
    if (day !== last) { parts.push(el('h4', { class: 'history-day' }, day)); last = day; }
    parts.push(line(row));
  }
  return parts;
}

const historyClock = (value) => new Date(value).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

function itemHistoryBlock(item) {
  const fiche = itemsView.fiche;
  if (!fiche) return '';
  const hist = fiche.hist;
  const data = hist.data[hist.tab];
  const tabs = [['item', 'Cet item'], ['stock', data && hist.tab === 'stock' && data.type_name ? `Stock : ${data.type_name}` : 'Stock du type']];
  const parts = [el('h3', {}, 'Historique récent'),
    el('div', { class: 'desk-tabs small', role: 'tablist' }, ...tabs.map(([key, label]) => el('button', { type: 'button', role: 'tab',
      class: key === hist.tab ? 'active' : '', 'aria-selected': String(key === hist.tab), onclick: () => {
        hist.tab = key;
        if (!hist.data[key]) loadItemHistory(item); else renderItemFiche(item);
      } }, label)))];
  if (hist.tab === 'stock') parts.push(el('p', { class: 'hint' }, `Entrées et sorties du stock (rangements compris) pour ${item.type_name}, toutes étiquettes confondues.`));
  if (hist.error) parts.push(el('div', { class: 'desk-alert bad' }, hist.error));
  if (data && hist.tab === 'item') {
    const rows = data.events || [];
    parts.push(rows.length ? el('ul', { class: 'history-list' }, ...historyByDay(rows, (row) => el('li', { class: 'history-row' + (row.cancelled ? ' cancelled' : '') },
      el('span', { class: 'history-time' }, historyClock(row.at)),
      el('div', { class: 'history-main' },
        el('div', { class: 'history-what' }, el('strong', {}, row.label), row.lot_name ? ` · ${row.lot_name}` : '',
          row.cancelled ? el('span', { class: 'history-tag' }, row.note || 'annulée') : ''),
        row.summary ? el('div', { class: 'history-summary' }, row.summary) : '',
        row.by ? el('div', { class: 'hint' }, row.by) : '')))) : el('p', { class: 'hint' }, 'Rien à montrer.'));
  } else if (data) {
    const rows = data.flows || [];
    const total = (direction) => rows.filter((row) => row.direction === direction).reduce((sum, row) => sum + row.count, 0);
    parts.push(el('p', { class: 'hint' }, `↓ ${nb(total('in'), 'entrée', 'entrées')} · ↑ ${nb(total('out'), 'sortie', 'sorties')} sur ${data.days} jours`));
    parts.push(rows.length ? el('ul', { class: 'history-list' }, ...historyByDay(rows, (row) => el('li', { class: `history-row flow ${row.direction}` },
      el('span', { class: 'history-time' }, historyClock(row.at)),
      el('span', { class: 'history-count' }, (row.direction === 'in' ? '+' : '−') + row.count),
      el('div', { class: 'history-main' },
        el('div', { class: 'history-what' }, el('strong', {}, row.label), row.where ? ` · ${row.where}` : ''),
        row.types && row.types.length > 1 ? el('div', { class: 'history-summary' }, row.types.map((type) => `${type.count} × ${type.name}`).join(', ')) : '',
        row.by ? el('div', { class: 'hint' }, row.by) : '')))) : el('p', { class: 'hint' }, 'Aucun mouvement sur cette période.'));
  }
  if (hist.loading) parts.push(el('p', { class: 'hint' }, 'Chargement…'));
  else if (data && data.next_days) {
    parts.push(el('button', { type: 'button', class: 'secondary', onclick: () => loadItemHistory(item, true) }, `Voir sur ${data.next_days} jours`));
  }
  return el('section', { class: 'desk-section desk-history' }, ...parts);
}

// ------------------------------------------------------------------------------------------------
// Entretien d'un lot, revision ou date (sous-ecran de la fiche, retour du navigateur)

function showLotMaintenanceFiche(lotId, action) {
  const lot = ((itemsView.maintenance && itemsView.maintenance.lots) || []).find((row) => row.id === lotId);
  if (!lot) {
    itemsView.split.showFiche(el('p', { class: 'hint' }, itemsView.maintenance ? 'Ce lot n\'a ni révision ni désinfection.' : 'Chargement…'));
    return;
  }
  if (action === 'revision' || action === 'disinfection') { showMaintenanceForm({ lot }, action, false); return; }
  if (action === 'date-revision' || action === 'date-disinfection') { showMaintenanceForm({ lot }, action.slice(5), true); return; }
  const ficheUrl = new URL(`verif?lot=${encodeURIComponent(lot.id)}`, document.baseURI).href;
  itemsView.split.showFiche(
    deskFicheHead(lot.name, lot.lot_type_name, el('a', { class: 'button-link secondary', href: ficheUrl, target: 'qrprotec-fiche' }, 'Fiche du lot ↗')),
    el('dl', { class: 'facts' }, ...['revision', 'disinfection'].map((kind) => lot[kind]).filter(Boolean).flatMap((m) =>
      fact(m.label, m.due ? `prochaine le ${fmtDate(m.due)}${m.late ? ' (en retard)' : ''}` : 'pas encore prévue', el('div', { class: 'hint' }, cycleLabel(m))))),
    maintenanceActions({ lot }));
}

function addMonthsTo(d, months) {
  const day = d.getDate();
  const result = new Date(d.getFullYear(), d.getMonth() + months, 1);
  result.setDate(Math.min(day, new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate()));
  return result;
}
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Revision ou desinfection faite (taches toutes cochees, prochaine date), ou date saisie a la main (derniere faite
// et/ou prochaine, pour recaler le cycle) : memes routes que la fiche web (items/<iid>/revision/,
// items/<iid>/maintenance/date/, lots/<id>/maintenance/)
function showMaintenanceForm(target, kind, dateOnly) {
  const subject = target.item || target.lot;
  const m = target.item ? maintenanceOf(target.item, kind) : target.lot[kind];
  if (!m) { itemsBack(); return; }
  const name = target.item ? subject.type_name : subject.name;
  const series = !dateOnly && target.item ? currentSeries(subject, kind) : null;
  const step = series && series.items.length > 1 ? ` ${series.index + 1}/${series.items.length}` : '';
  const stop = () => { itemsView.series = null; itemsBack(); };
  const error = el('div', { class: 'desk-alert bad', hidden: '' });
  const note = el('textarea', { class: 'desk-input', rows: '2', maxlength: '255', placeholder: 'Remarque (facultative)' });
  const ok = el('button', { type: 'submit', class: 'primary' });
  const fields = [];
  let check = () => true;
  let body = () => ({});
  if (dateOnly) {
    const last = el('input', { type: 'date', class: 'desk-input', max: isoToday(), value: m.done_at ? m.done_at.slice(0, 10) : '' });
    const next = el('input', { type: 'date', class: 'desk-input', value: m.due || '' });
    const hint = el('p', { class: 'hint' });
    let nextTouched = false;
    const update = () => {
      ok.disabled = !last.value && !next.value;
      hint.textContent = last.value && !nextTouched ? `Prochaine calculée : dernière + ${nb(m.months, 'mois', 'mois')}.` : 'La prochaine peut être passée si le retard est constaté.';
    };
    last.addEventListener('input', () => {
      if (last.value && !nextTouched) next.value = isoDate(addMonthsTo(parseDate(last.value), m.months || 1));
      update();
    });
    next.addEventListener('input', () => { nextTouched = true; update(); });
    fields.push(el('label', { class: 'desk-field' }, `Dernière ${m.noun} faite le`, last),
      el('label', { class: 'desk-field' }, `Prochaine ${m.noun} le`, next), hint);
    check = () => !!(last.value || next.value);
    body = () => ({ last_done: last.value || null, next_due: next.value || null });
    ok.textContent = 'Enregistrer la date';
    setTimeout(update);
  } else {
    const tasks = target.item ? m.tasks || [] : [];
    const boxes = tasks.map(() => el('input', { type: 'checkbox' }));
    const next = el('input', { type: 'date', class: 'desk-input', min: isoDate(new Date(today().getTime() + 86400000)),
      value: isoDate(addMonthsTo(today(), m.months || 1)) });
    const update = () => { ok.disabled = !boxes.every((box) => box.checked) || !next.value; };
    for (const box of boxes) box.addEventListener('change', update);
    next.addEventListener('input', update);
    fields.push(el('p', {}, target.lot ? `${m.label} du lot lui-même (cellule, caisson…), faite aujourd'hui.`
      : tasks.length ? `Cochez toutes les tâches de la ${m.noun}.` : 'Pas de tâche définie pour ce type.'),
    tasks.length ? el('ul', { class: 'desk-task-list' }, ...tasks.map((task, index) => el('li', {}, el('label', { class: 'desk-check' }, boxes[index], ' ', task)))) : '',
    el('label', { class: 'desk-field' }, `Prochaine ${m.noun} le`, next),
    el('p', { class: 'hint' }, `Par défaut dans ${nb(m.months, 'mois', 'mois')} (périodicité du ${target.lot ? 'lot' : 'type'}).`));
    check = () => boxes.every((box) => box.checked) && !!next.value;
    body = () => (target.lot ? { done: true, next_due: next.value } : { tasks, next_due: next.value });
    ok.textContent = `Enregistrer la ${m.noun}`;
    setTimeout(update);
  }
  const form = el('form', { class: 'desk-form' }, ...fields, el('label', { class: 'desk-field' }, 'Remarque', note), error,
    el('div', { class: 'desk-actions' }, ok, el('button', { type: 'button', class: 'secondary', onclick: stop },
      series && series.index + 1 < series.items.length ? 'Arrêter la série' : 'Annuler')));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!check()) return;
    ok.disabled = true;
    error.hidden = true;
    const payload = { ...body(), kind, note: note.value };
    const path = target.lot ? `lots/${encodeURIComponent(subject.id)}/maintenance/`
      : dateOnly ? `items/${encodeURIComponent(subject.iid)}/maintenance/date/` : `items/${encodeURIComponent(subject.iid)}/revision/`;
    try {
      const data = await deskApi(path, payload);
      const due = target.lot ? data.maintenance && data.maintenance.due : (maintenanceOf(data, kind) || {}).due;
      toast(`${m.label} enregistrée${due ? ` : prochaine le ${fmtDate(due)}` : ''}.`);
      feedback.info();
      itemsView.fiche = null;
      await reloadCurrent();
      if (series && itemsView.series === series && series.index + 1 < series.items.length) {
        series.index += 1;
        deskGo(itemsPath(itemsView.tab, { iid: series.items[series.index].iid }, kind), { replace: true });
        return;
      }
      itemsView.series = null;
      itemsBack();
    } catch (e) {
      ok.disabled = false;
      error.textContent = e.message;
      error.hidden = false;
    }
  });
  itemsView.split.showFiche(
    el('button', { type: 'button', class: 'text-link desk-back', onclick: stop }, series ? '← Arrêter la série' : '← Retour à la fiche'),
    deskFicheHead(dateOnly ? `Date de ${m.noun} : ${name}` : `${m.label}${step} : ${name}`,
      [target.item ? subject.iid : 'Lot', m.due ? `prévue le ${fmtDate(m.due)}` : 'pas encore prévue', cycleLabel(m)].join(' · ')),
    form);
}

// ------------------------------------------------------------------------------------------------
// Branchement dans le bureau

deskScreen('items', {
  render: renderItemsScreen,
  update: updateItemsScreen,
  // item scanne (telephone-douchette, code saisi) : sa fiche s'ouvre, dans l'onglet ouvert
  scan: (scan) => {
    if (scan.kind !== 'item' || !scan.id) return false;
    const target = { iid: scan.id };
    if (itemsView.table) itemsView.table.select([scan.id]);
    deskGo(itemsPath(itemsView.tab, target));
    if (itemsView.filters.scanned && itemsView.tab === 'items') loadItems();
    if (itemsView.tab === 'entretien') renderMaintenanceBar();
    return true;
  },
  escape: () => {
    if (itemsView.action) { itemsView.series = null; itemsBack(); return true; }
    if (!itemsView.target && !(itemsView.table && itemsView.table.selected().length)) return false;
    if (itemsView.table) itemsView.table.select([]);
    if (itemsView.lotTable) itemsView.lotTable.select([]);
    deskGo(itemsPath(itemsView.tab, null), { replace: true });
    if (!itemsView.target) itemsView.split.clearFiche();
    return true;
  },
});

// Ctrl+K : chercher un iid dans les items
deskGotoSources.push((query) => (query.length >= 3 && !/\s/.test(query) ? [{
  label: `🩹 Chercher « ${query} » dans les items`, hint: 'iid',
  run: () => {
    itemsView.filters = { ...itemsView.filters, q: query, scanned: false };
    if (itemsView.tab === 'items' && itemsView.split && itemsView.split.node.isConnected && deskCurrent && deskCurrent.id === 'items') {
      renderItemsFilters();
      loadItems();
    } else deskGo('items');
  },
}] : []));
deskGotoSources.push(() => [{ label: '🩹 Entretien du matériel', hint: 'Items', run: () => deskGo('items/entretien') }]);
