/* QRProtec - bureau : ecran Commandes (commandes fournisseurs), comme la fenetre « Commandes fournisseurs » du poste
 * (app/src/ui/windows/purchases_window.cpp) et sa reception d'une commande (OrderReceptionPanel, fenetre Reception).
 *
 * Onglets, comme au poste :
 *   Commandes : toutes les commandes, ce qui merite l'attention d'abord (en retard, recues en partie, en attente),
 *               fiche a droite (lignes, totaux, Receptionner, Modifier, Clore / Annuler, Rouvrir) ;
 *   Nouvelle commande / Modifier : fournisseur (noms deja enregistres proposes), numero, date, livraison, note,
 *               lignes (type, quantite, prix unitaire ou total de la ligne, dernier et meilleur prix connus) ;
 *   A completer : cases « Commandé » cochees (souvent sur le telephone) sans fournisseur ni prix. Elles se completent
 *               ici ou au poste, jamais sur le telephone (Hippolyte, 2026-12-06) ; la tache du TECH y mene
 *               (`desk` : commandes/completer/<id>) ;
 *   Suggestions : commandes recommandees groupees par fournisseur (le moins cher connu), lignes a decocher ;
 *   Statistiques : depenses, fournisseurs et delais, prix par type (et leur evolution), valeur du stock.
 * Reception d'une commande : ce qui est arrive par ligne (quantite, dates de peremption, paquets fermes et leur
 * repartition, rangement du stock), puis les etiquettes partent au poste (print.js, kinds received et packs), la ou le
 * poste ouvre l'apercu. L'ecran Reception (reception.js) propose les commandes a receptionner.
 *
 * Adresses : #commandes[/<id>], #commandes/nouvelle, #commandes/modifier/<id>, #commandes/completer[/<case>],
 * #commandes/recevoir/<id>, #commandes/suggestions, #commandes/stats[/<type>]. La commande en cours de saisie reste en
 * memoire d'un ecran a l'autre (brouillon) ; fermer l'onglet du navigateur avec un brouillon modifie demande.
 * Routes purchases/* du poste ouvertes au web par desk_user (urls.desk_patterns).
 */
'use strict';

const pu = {
  root: null, tab: 'orders', rest: '',
  orders: [], loaded: false, error: '', selected: 0, scanned: false,
  suppliers: [], types: null, suggestions: null, stats: null, tasks: null, // tasks : orders_placed des taches
  form: null, saved: '', saving: false, formError: '',
  unchecked: new Set(), // lignes suggerees decochees (« fournisseur:type »)
  priceType: '',
  receive: null, // { order, lines, sending, error, print }
  last: null,    // derniere reception d'une commande (reponse du serveur)
  busy: false,
};

// ------------------------------------------------------------------------------------------------
// Montants, comme le poste (virgule acceptee, espaces des milliers)

function puThousands(text) {
  const [int, dec] = text.split(',');
  const minus = int.startsWith('-');
  const digits = (minus ? int.slice(1) : int).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${minus ? '-' : ''}${digits}${dec !== undefined ? `,${dec}` : ''}`;
}
const puEuros = (value) => (value == null ? '–' : `${puThousands(Number(value).toFixed(2).replace('.', ','))} €`);
// prix unitaire : 2 a 4 decimales (0,12 € ; 0,1234 €)
function puUnit(value, unit = true) {
  if (value == null) return '–';
  let text = Number(value).toFixed(4);
  while (text.endsWith('0') && text.indexOf('.') + 3 < text.length) text = text.slice(0, -1);
  return puThousands(text.replace('.', ',')) + (unit ? ' €' : '');
}
// montant tape : null (vide), NaN (pas un nombre), sinon le nombre
function puAmount(text) {
  const clean = String(text || '').replace(/,/g, '.').replace(/[\s ]/g, '');
  if (!clean) return null;
  const value = Number(clean);
  return Number.isFinite(value) && value >= 0 && /^[\d.]+$/.test(clean) ? value : NaN;
}
function puAmountInput(value, decimals = 2) {
  let text = Number(value).toFixed(decimals);
  if (decimals > 2) while (text.endsWith('0') && text.indexOf('.') + 3 < text.length) text = text.slice(0, -1);
  return text.replace('.', ',');
}
const puDay = (iso) => (iso ? fmtDate(iso) : '–');
const PU_MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const puMonth = (key) => (key && key.length >= 7 ? `${PU_MONTHS[Number(key.slice(5, 7)) - 1] || ''} ${key.slice(2, 4)}` : key);
const PU_STATE_CLASS = { late: 'bad', partial: 'warn', received: 'ok', waiting: 'info', cancelled: 'muted', closed: 'muted' };

// ------------------------------------------------------------------------------------------------
// Adresses

function parsePuRest(rest) {
  const parts = String(rest || '').split('/').filter(Boolean);
  const id = Number(parts[1]) || 0;
  if (parts[0] === 'nouvelle') return { tab: 'form' };
  if (parts[0] === 'modifier') return { tab: 'form', edit: id };
  if (parts[0] === 'completer') return { tab: 'complete', checked: id };
  if (parts[0] === 'recevoir') return { tab: 'receive', id };
  if (parts[0] === 'suggestions') return { tab: 'suggestions' };
  if (parts[0] === 'stats') return { tab: 'stats', type: parts[1] || '' };
  return { tab: 'orders', id: Number(parts[0]) || 0 };
}

// ------------------------------------------------------------------------------------------------
// Chargements

async function loadPuOrders() {
  try {
    pu.orders = await deskApi('purchases/orders/');
    pu.error = '';
  } catch (e) {
    pu.error = e.message;
  }
  pu.loaded = true;
  if (pu.tab === 'orders' && pu.table) { pu.table.setRows(puOrderRows()); paintPuBar(); showPuFiche(); }
  paintPuTabs();
}

async function loadPuCatalog() {
  if (pu.types) return;
  try {
    const [types, suppliers] = await Promise.all([deskApi('item-types/'), deskApi('purchases/suppliers/')]);
    // commandables : actifs, avec une etiquette ou comptes, pas remplis par des sous-types (comme le poste)
    pu.types = types.filter((row) => !row.archived && !row.is_group && (row.physical !== false || row.counted))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    pu.suppliers = suppliers;
  } catch (e) {
    pu.types = pu.types || [];
    toast(`Types d'items : ${e.message}`, true);
  }
  if (pu.tab === 'form' || pu.tab === 'complete') paintPu();
}

async function loadPuTasks() {
  try {
    pu.tasks = await api('tasks/summary/', { user: credentials() });
  } catch (e) {
    pu.tasks = pu.tasks || { orders_placed: [], tasks: [] };
  }
  paintPuTabs();
  if (pu.tab === 'complete' || pu.tab === 'form') paintPu();
}

async function loadPuSuggestions() {
  try {
    pu.suggestions = await deskApi('purchases/suggestions/');
    pu.unchecked = new Set();
  } catch (e) {
    pu.suggestions = { groups: [], error: e.message };
  }
  paintPuTabs();
  if (pu.tab === 'suggestions') paintPu();
}

async function loadPuStats() {
  try {
    pu.stats = await deskApi('purchases/stats/');
  } catch (e) {
    pu.stats = { error: e.message };
  }
  if (pu.tab === 'stats' || pu.tab === 'form') paintPu();
}

// Tout relire apres une ecriture (comme reload_all du poste) : les taches du TECH aussi
function reloadPu() {
  loadPuOrders();
  loadPuTasks();
  loadPuSuggestions();
  loadPuStats();
  deskApi('purchases/suppliers/').then((rows) => { pu.suppliers = rows; }).catch(() => {});
}

const puType = (code) => (pu.types || []).find((row) => row.type === code) || null;
const puTypeName = (code) => { const type = puType(code); return type ? type.name : code; };
const puOrder = (id) => pu.orders.find((order) => order.id === id) || null;
// cases « Commandé » cochees sans commande fournisseur, pas deja reprises par une ligne du formulaire
const puChecked = () => ((pu.tasks && pu.tasks.orders_placed) || []).filter((row) => row.incomplete
  && !(pu.form && pu.form.lines.some((line) => line.checked === row.id)));
const puAllChecked = () => ((pu.tasks && pu.tasks.orders_placed) || []).filter((row) => row.incomplete);
const puScannedTypes = () => new Set(deskScans.filter((entry) => entry.scan.kind === 'item' && entry.scan.type).map((entry) => entry.scan.type));
const puOrderRows = () => (pu.scanned ? pu.orders.filter((order) => order.lines.some((line) => puScannedTypes().has(line.type))) : pu.orders);

// ------------------------------------------------------------------------------------------------
// Ecran

function renderPuScreen(root, rest) {
  pu.root = root;
  pu.table = null;
  pu.split = null;
  const route = parsePuRest(rest);
  pu.tab = route.tab;
  pu.rest = rest;
  root.append(el('div', { class: 'desk-pu' }, el('div', { class: 'desk-pu-tabs desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Commandes' }),
    el('div', { class: 'desk-pu-body' })));
  if (!pu.loaded) loadPuOrders();
  loadPuCatalog();
  if (!pu.tasks) loadPuTasks();
  if (!pu.suggestions) loadPuSuggestions();
  if (!pu.stats) loadPuStats();
  applyPuRoute(route);
}

function updatePuScreen(rest) {
  if (!pu.root || !pu.root.isConnected) return false;
  const route = parsePuRest(rest);
  pu.rest = rest;
  if (route.tab === 'orders' && pu.tab === 'orders' && pu.table) {
    pu.selected = route.id;
    pu.table.select(route.id ? [route.id] : []);
    showPuFiche();
    return true;
  }
  pu.tab = route.tab;
  applyPuRoute(route);
  return true;
}

function applyPuRoute(route) {
  if (route.tab === 'orders') pu.selected = route.id || 0;
  if (route.tab === 'form' && route.edit) {
    const order = puOrder(route.edit);
    if (!pu.form || pu.form.id !== route.edit) {
      if (order) editPuOrder(order);
      else if (!pu.loaded) { loadPuOrders().then(() => { const found = puOrder(route.edit); if (found && pu.tab === 'form') { editPuOrder(found); paintPu(); } }); }
    }
  } else if (route.tab === 'form' && (!pu.form || pu.form.id)) {
    newPuForm();
  }
  if (route.tab === 'complete' && route.checked) {
    // tache « Compléter la commande » : nouvelle commande avec cette case (le brouillon en cours la recoit)
    const go = () => {
      const row = puAllChecked().find((r) => r.id === route.checked);
      if (!row) { if (pu.tasks) toast('Cette commande cochée est déjà complétée, livrée ou décochée.', true); return; }
      if (!pu.form || pu.form.id) newPuForm();
      addPuChecked([row]);
      deskGo('commandes/nouvelle', { replace: true });
    };
    if (pu.tasks) go(); else loadPuTasks().then(go);
  }
  if (route.tab === 'receive') {
    const start = () => {
      const order = puOrder(route.id);
      if (!order) { pu.receive = { error: `Commande inconnue : ${route.id}`, order: null, lines: [] }; paintPu(); return; }
      if (!pu.receive || !pu.receive.order || pu.receive.order.id !== order.id) startPuReceive(order);
      paintPu();
    };
    if (pu.loaded) start(); else loadPuOrders().then(start);
  }
  if (route.tab === 'stats' && route.type) pu.priceType = route.type;
  paintPuTabs();
  paintPu();
}

function paintPuTabs() {
  const bar = pu.root && pu.root.querySelector('.desk-pu-tabs');
  if (!bar) return;
  const open = pu.orders.filter((order) => order.open).length;
  const checked = puAllChecked().length;
  const groups = pu.suggestions && pu.suggestions.groups ? pu.suggestions.groups.length : 0;
  const tabs = [
    ['orders', `Commandes${open ? ` (${open} en cours)` : ''}`, 'commandes'],
    ['form', pu.form && pu.form.id ? 'Modifier la commande' : `Nouvelle commande${puFormChanged() && !(pu.form && pu.form.id) ? ' •' : ''}`,
      pu.form && pu.form.id ? `commandes/modifier/${pu.form.id}` : 'commandes/nouvelle'],
    ['complete', `À compléter${checked ? ` (${checked})` : ''}`, 'commandes/completer'],
    ['suggestions', `Suggestions${pu.suggestions ? ` (${groups})` : ''}`, 'commandes/suggestions'],
    ['stats', 'Statistiques', 'commandes/stats'],
  ];
  const current = pu.tab === 'receive' ? 'orders' : pu.tab;
  bar.replaceChildren(...tabs.map(([id, label, path]) => el('button', { type: 'button', role: 'tab',
    class: [id === current ? 'active' : '', id === 'complete' && checked ? 'attention' : ''].filter(Boolean).join(' '),
    'aria-selected': String(id === current), onclick: () => deskGo(path) }, label)));
}

function paintPu() {
  const body = pu.root && pu.root.isConnected ? pu.root.querySelector('.desk-pu-body') : null;
  if (!body) return;
  if (pu.tab === 'orders') {
    if (!pu.split || !body.contains(pu.split.node)) renderPuOrders(body);
    return;
  }
  pu.split = null;
  pu.table = null;
  const active = document.activeElement && body.contains(document.activeElement) ? document.activeElement.dataset.field : '';
  const caret = active ? document.activeElement.selectionStart : null;
  const page = el('div', { class: 'desk-pu-page' });
  if (pu.tab === 'form') page.append(...puFormView());
  else if (pu.tab === 'complete') page.append(...puCompleteView());
  else if (pu.tab === 'receive') page.append(...puReceiveView());
  else if (pu.tab === 'suggestions') page.append(...puSuggestionsView());
  else page.append(...puStatsView());
  body.replaceChildren(page);
  if (active) {
    const field = body.querySelector(`[data-field="${active}"]`);
    if (field) {
      field.focus();
      try { if (caret != null) field.setSelectionRange(caret, caret); } catch (e) { /* champ sans curseur */ }
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Commandes : liste et fiche

function renderPuOrders(body) {
  const table = deskTable({
    columns: [
      { key: 'state', label: 'État', width: '10em', value: (row) => row.state_text, filter: true,
        render: (row) => el('span', { class: `desk-pu-state ${PU_STATE_CLASS[row.state] || ''}` }, row.state_text) },
      { key: 'label', label: 'Commande', value: (row) => `${row.label} ${row.lines.map((line) => line.name).join(' ')}`,
        render: (row) => [row.label, el('div', { class: 'hint desk-pu-lines' }, row.lines.map((line) => `${line.quantity} × ${line.name}`).join(', '))] },
      { key: 'supplier', label: 'Fournisseur', filter: true, width: '9em' },
      { key: 'received', label: 'Reçu', sort: 'number', width: '5.5em', align: 'right', render: (row) => el('span', { class: 'desk-pu-num' }, `${row.received} / ${row.quantity}`) },
      { key: 'total', label: 'Total', sort: 'number', width: '7em', align: 'right', render: (row) => el('span', { class: 'desk-pu-num' }, row.priced ? puEuros(row.total) : '?') },
      { key: 'expected', label: 'Livraison', sort: 'date', width: '12em', render: (row) => el('span', { class: 'hint', title: row.detail }, row.short || row.detail) },
    ],
    rows: puOrderRows(),
    rowId: (row) => row.id,
    rowClass: (row) => (row.state === 'late' ? 'bad' : row.state === 'partial' ? 'warn' : !row.open ? 'off' : ''),
    empty: 'Aucune commande.',
    placeholder: 'Rechercher (fournisseur, numéro, type d\'item)',
    multi: false,
    onSelect: (rows) => {
      const id = rows.length ? rows[0].id : 0;
      if (id === pu.selected) return;
      pu.selected = id;
      deskGo(id ? `commandes/${id}` : 'commandes', { replace: true, quiet: true });
      showPuFiche();
    },
    onOpen: (row) => { if (row.open) deskGo(`commandes/recevoir/${row.id}`); },
  });
  pu.table = table;
  pu.split = deskSplit({ id: 'commandes', list: el('div', { class: 'desk-pu-list' }, el('div', { class: 'desk-list-bar', id: 'pu-bar' }), table.node),
    empty: 'Choisissez une commande pour voir ses lignes, la réceptionner, la modifier ou la clore. Entrée sur une commande en cours : la réceptionner.' });
  body.replaceChildren(pu.split.node);
  paintPuBar();
  if (pu.selected) table.select([pu.selected]);
  showPuFiche();
}

function paintPuBar() {
  const bar = $('#pu-bar');
  if (!bar) return;
  const scanned = puScannedTypes();
  const withScans = pu.orders.filter((order) => order.lines.some((line) => scanned.has(line.type))).length;
  bar.replaceChildren(
    el('button', { type: 'button', class: 'primary', onclick: () => deskGo('commandes/nouvelle') }, '+ Nouvelle commande'),
    el('button', { type: 'button', class: 'secondary', onclick: reloadPu }, icon('refresh'), 'Actualiser'),
    withScans || pu.scanned ? el('button', { type: 'button', class: `secondary desk-pu-chip${pu.scanned ? ' on' : ''}`,
      title: 'Seulement les commandes des types des items scannés (derniers scans)',
      onclick: () => { pu.scanned = !pu.scanned; pu.table.setRows(puOrderRows()); paintPuBar(); } }, `● Scans (${withScans})`) : '',
    pu.error ? el('span', { class: 'desk-rc-bad' }, pu.error) : '',
    !pu.loaded ? el('span', { class: 'hint' }, 'chargement…') : '',
    pu.loaded && !pu.orders.length ? el('p', { class: 'hint desk-pu-intro' }, 'Aucune commande enregistrée. Saisissez chaque commande au moment où '
      + 'elle est passée : articles, quantités et prix, frais de livraison et fournisseur. À la livraison, elle est proposée sur l\'écran Réception '
      + 'pour envoyer toutes les étiquettes d\'un coup au poste.') : '');
}

function showPuFiche() {
  if (!pu.split) return;
  const order = puOrder(pu.selected);
  if (!order) { pu.split.clearFiche(); return; }
  pu.split.showFiche(...puOrderFiche(order));
}

function puOrderFiche(order) {
  const busy = pu.busy;
  const button = (text, onclick, cls = 'secondary') => el('button', { type: 'button', class: cls, disabled: busy ? 'disabled' : false, onclick }, text);
  const actions = el('div', { class: 'desk-rc-actions' });
  if (order.open) actions.append(button('Réceptionner', () => deskGo(`commandes/recevoir/${order.id}`), 'primary'));
  if (order.state !== 'cancelled') {
    actions.append(button('Modifier', async () => {
      if (pu.form && pu.form.id !== order.id && puFormChanged()
        && !await confirmDialog('Abandonner la commande en cours ?', 'Une commande en cours de saisie n\'est pas enregistrée : elle sera remplacée.', 'Modifier quand même')) return;
      if (!pu.form || pu.form.id !== order.id) editPuOrder(order);
      deskGo(`commandes/modifier/${order.id}`);
    }));
  }
  if (order.open && order.received > 0) {
    actions.append(button('Clore la commande', async () => {
      if (await confirmDialog('Clore la commande ?', 'Le reste ne viendra pas : la commande n\'attend plus de livraison.', 'Clore')) {
        puAction(order, 'close', {}, 'Commande close.');
      }
    }));
  } else if (order.open) {
    actions.append(button('Annuler la commande', async () => {
      if (await confirmDialog('Annuler la commande ?', 'Annuler cette commande (jamais passée, ou saisie par erreur) ?', 'Annuler la commande', 'danger')) {
        puAction(order, 'cancel', {}, 'Commande annulée.');
      }
    }));
  } else if (order.state === 'closed') {
    actions.append(button('Rouvrir (attendre le reste)', () => puAction(order, 'close', { reopen: true }, 'Commande rouverte.')));
  }
  const lines = el('table', { class: 'desk-pu-table' },
    el('thead', {}, el('tr', {}, ...['Type d\'item', 'Quantité', 'Reçu', 'Prix unitaire', 'Total'].map((label, index) => el('th', { class: index ? 'right' : '' }, label)))),
    el('tbody', {}, ...order.lines.map((line) => {
      const full = line.received >= line.quantity;
      return el('tr', {},
        el('td', {}, line.name, line.cancelled && !full ? el('span', { class: 'hint' }, ' (reste pas livré)') : '',
          line.counted ? el('span', { class: 'hint' }, ' (compté, sans étiquette)') : ''),
        el('td', { class: 'right' }, String(line.quantity)),
        el('td', { class: `right ${full ? 'desk-rc-ok' : line.received ? 'desk-rc-warn' : ''}` }, String(line.received)),
        el('td', { class: 'right' }, puUnit(line.unit_price)),
        el('td', { class: 'right' }, puEuros(line.total)));
    })));
  return [
    deskFicheHead(order.label, `Commandée le ${puDay(order.ordered)}, saisie par ${order.created_by || '?'}`),
    el('div', { class: `desk-rc-banner ${PU_STATE_CLASS[order.state] === 'info' ? 'muted' : PU_STATE_CLASS[order.state] || 'muted'}` }, `${order.state_text} : ${order.detail}`),
    order.open ? el('p', { class: 'hint', title: 'Jours ouvrés : sans les week-ends ni les jours fériés français. Le délai d\'un fournisseur est le délai '
      + 'médian de ses dernières commandes, de la date de commande à la première réception.' }, `Délai estimé : ${order.delay_text}.`) : '',
    order.note ? el('p', {}, `Note : ${order.note}`) : '',
    lines,
    el('p', { class: 'desk-pu-totals' }, `Articles : ${puEuros(order.items_total)} · Livraison : ${puEuros(order.shipping)} · Total : ${puEuros(order.total)}`,
      !order.priced ? el('span', { class: 'desk-rc-warn' }, ' (prix manquants)') : ''),
    actions,
    pu.last && pu.last.order && pu.last.order.id === order.id ? puLastBox() : '',
  ];
}

async function puAction(order, action, body, message) {
  pu.busy = true;
  showPuFiche();
  try {
    await deskApi(`purchases/orders/${order.id}/${action}/`, body);
    toast(message);
    feedback.good();
  } catch (e) {
    toast(`Commande : ${e.message}`, true);
  }
  pu.busy = false;
  reloadPu();
}

// ------------------------------------------------------------------------------------------------
// Saisie d'une commande

const puEmptyLine = () => ({ id: 0, received: 0, checked: 0, checkedInfo: '', type: '', text: '', quantity: 1, unit: '', total: '' });

function newPuForm() {
  pu.form = { id: 0, supplier: '', number: '', ordered: isoToday(), shipping: '', note: '', lines: [puEmptyLine()] };
  pu.saved = puFormJson();
  pu.formError = '';
}

function editPuOrder(order) {
  pu.form = { id: order.id, supplier: order.supplier, number: order.number, ordered: order.ordered,
    shipping: order.shipping > 0 ? puAmountInput(order.shipping) : '', note: order.note || '',
    lines: order.lines.map((line) => ({ ...puEmptyLine(), id: line.id, received: line.received, type: line.type, text: line.name,
      quantity: line.quantity, unit: line.unit_price == null ? '' : puAmountInput(line.unit_price, 4),
      total: line.unit_price == null ? '' : puAmountInput(line.unit_price * line.quantity) })) };
  pu.saved = puFormJson();
  pu.formError = '';
}

function puFormJson() {
  const form = pu.form;
  if (!form) return '';
  return JSON.stringify([form.supplier, form.number, form.ordered, form.shipping, form.note,
    form.lines.map((line) => [line.type, line.quantity, line.unit, line.checked])]);
}
const puFormChanged = () => !!pu.form && puFormJson() !== pu.saved;

// une ligne par case cochee (rows), avec la quantite cochee ; la ligne vide est retiree
function addPuChecked(rows) {
  const form = pu.form;
  form.lines = form.lines.filter((line) => line.id || line.type);
  for (const row of rows) {
    if (form.lines.some((line) => line.checked === row.id)) continue;
    const when = row.days === 0 ? 'aujourd\'hui' : row.days === 1 ? 'hier' : `il y a ${nb(row.days, 'jour')}`;
    form.lines.push({ ...puEmptyLine(), type: row.type, text: row.name, quantity: Math.max(1, row.quantity || 1), checked: row.id,
      checkedInfo: `Complète la commande cochée ${when}${row.placed_by ? ` par ${row.placed_by}` : ''} (${row.quantity} × ${row.name})` });
  }
  if (!form.lines.length) form.lines.push(puEmptyLine());
}

// une ligne par type scanne pas encore dans le formulaire
function addPuScannedTypes() {
  const form = pu.form;
  const counts = new Map();
  for (const entry of deskScans) {
    if (entry.scan.kind === 'item' && entry.scan.type && puType(entry.scan.type)) counts.set(entry.scan.type, (counts.get(entry.scan.type) || 0) + 1);
  }
  form.lines = form.lines.filter((line) => line.id || line.type);
  for (const [type, count] of counts) {
    if (!form.lines.some((line) => line.type === type)) form.lines.push({ ...puEmptyLine(), type, text: puTypeName(type), quantity: count });
  }
  if (!form.lines.length) form.lines.push(puEmptyLine());
}

// type tape dans une ligne : nom exact ou code (liste proposee par le navigateur)
function puFindType(text) {
  const value = normalizeText(text.trim());
  if (!value) return null;
  return (pu.types || []).find((type) => normalizeText(type.name) === value || normalizeText(type.type) === value
    || normalizeText(`${type.name} (${type.type})`) === value) || null;
}

function puKnown(type) {
  return type && pu.stats && pu.stats.types ? pu.stats.types.find((row) => row.type === type) || null : null;
}

// Ce qui empeche d'enregistrer (vide : rien), comme form_problem du poste
function puFormProblem() {
  const form = pu.form;
  if (!form.supplier.trim()) return 'Nom du fournisseur obligatoire.';
  if (!form.ordered) return 'Date de commande non reconnue.';
  if (form.lines.some((line) => !line.type)) return 'Choisissez le type d\'item de chaque ligne (ou retirez la ligne vide).';
  if (Number.isNaN(puAmount(form.shipping)) || form.lines.some((line) => Number.isNaN(puAmount(line.unit)))) return 'Un montant n\'est pas un nombre.';
  return '';
}

function puField(field, value, attrs, oninput) {
  const input = el('input', { type: 'text', class: 'desk-rc-input', value, 'data-field': field, autocomplete: 'off', spellcheck: 'false', ...attrs });
  input.addEventListener('input', () => oninput(input.value, input));
  return input;
}

function puFormView() {
  const form = pu.form;
  if (!form) newPuForm();
  const f = pu.form;
  const parts = [];
  if (f.id) parts.push(el('p', { class: 'desk-alert' }, `Modification de la commande n° ${f.number || '?'}.`));
  parts.push(el('p', { class: 'hint' }, 'Saisissez la commande au moment où elle est passée. Elle est identifiée par sa date, son fournisseur et son '
    + 'numéro, et sera proposée sur l\'écran Réception à la livraison.'));
  const supplierList = el('datalist', { id: 'pu-suppliers' }, ...pu.suppliers.map((row) => el('option', { value: row.name })));
  const supplierHint = el('span', { class: 'hint', id: 'pu-supplier-hint' });
  const paintSupplier = () => {
    const name = normalizeText(f.supplier.trim());
    const found = pu.suppliers.find((row) => normalizeText(row.name) === name);
    supplierHint.className = found ? 'hint' : 'desk-pu-new';
    supplierHint.textContent = !name ? '' : found ? (found.name !== f.supplier ? `= ${found.name}` : '') : 'nouveau fournisseur';
  };
  parts.push(rcRow('Fournisseur', puField('supplier', f.supplier, { list: 'pu-suppliers', maxlength: '80', placeholder: 'Nom du fournisseur', class: 'desk-rc-input wide' },
    (value) => { f.supplier = value; paintSupplier(); paintPuCheck(); }), supplierHint, supplierList));
  paintSupplier();
  parts.push(rcRow('Numéro de commande', puField('number', f.number, { maxlength: '64', placeholder: 'ex : CMD-2026-1187' }, (value) => { f.number = value; paintPuCheck(); })));
  const ordered = el('input', { type: 'date', class: 'desk-rc-input', value: f.ordered, 'data-field': 'ordered' });
  ordered.addEventListener('input', () => { f.ordered = ordered.value; paintPuCheck(); });
  parts.push(rcRow('Date de commande', ordered));
  parts.push(rcRow('Frais de livraison (€)', puField('shipping', f.shipping, { maxlength: '12', placeholder: '0,00', class: 'desk-rc-input num' },
    (value) => { f.shipping = value; paintPuCheck(); })));
  parts.push(rcRow('Note', puField('note', f.note, { maxlength: '200', class: 'desk-rc-input wide', placeholder: 'facultatif (ex : promo -10 %, livraison en 2 colis)' },
    (value) => { f.note = value; paintPuCheck(); })));

  parts.push(el('h3', {}, 'Articles'));
  const typeList = el('datalist', { id: 'pu-types' }, ...(pu.types || []).map((type) => el('option', { value: type.name }, type.type)));
  const rows = f.lines.map((line, index) => puLineRow(line, index));
  parts.push(typeList, el('table', { class: 'desk-pu-table desk-pu-form-lines' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Type d\'item'), el('th', {}, 'Quantité (items)'), el('th', {}, 'Prix unitaire (€)'),
      el('th', {}, 'Total ligne (€)'), el('th', {}, ''))),
    el('tbody', {}, ...rows)));
  const more = el('div', { class: 'desk-rc-actions' },
    el('button', { type: 'button', class: 'secondary', onclick: () => { f.lines.push(puEmptyLine()); paintPu(); paintPuTabs(); } }, '+ Ajouter une ligne'));
  const checked = puChecked();
  if (checked.length) {
    more.append(el('button', { type: 'button', class: 'secondary', title: 'Ajoute une ligne par commande cochée « Commandé » (téléphone, bureau ou poste) '
      + 'sans fournisseur ni prix : enregistrée ici, elle devient une ligne de cette commande.',
    onclick: () => { addPuChecked(checked); paintPu(); paintPuTabs(); } }, `+ Commandes cochées à compléter (${checked.length})`));
  }
  const scanned = [...puScannedTypes()].filter((type) => puType(type) && !f.lines.some((line) => line.type === type));
  if (scanned.length) {
    more.append(el('button', { type: 'button', class: 'secondary', title: 'Ajoute une ligne par type d\'item scanné (derniers scans) pas encore dans la '
      + 'commande, avec le nombre scanné.', onclick: () => { addPuScannedTypes(); paintPu(); paintPuTabs(); } }, `+ Types scannés (${scanned.length})`));
  }
  parts.push(more,
    el('p', { class: 'desk-pu-totals', id: 'pu-totals' }),
    el('p', { class: 'desk-rc-problem desk-rc-warn', id: 'pu-problem' }),
    el('p', { class: 'desk-rc-problem desk-rc-bad', id: 'pu-error' }, pu.formError),
    el('div', { class: 'desk-rc-actions' },
      el('button', { type: 'button', class: 'primary desk-rc-submit', id: 'pu-save', onclick: savePuForm }, f.id ? 'Enregistrer les modifications' : 'Enregistrer la commande'),
      el('button', { type: 'button', class: 'secondary', onclick: async () => {
        if (puFormChanged() && !await confirmDialog(f.id ? 'Annuler la modification ?' : 'Vider la commande ?', 'Ce qui a été saisi est perdu.', f.id ? 'Annuler la modification' : 'Vider')) return;
        const wasEdit = f.id;
        newPuForm();
        if (wasEdit) deskGo(`commandes/${wasEdit}`); else { paintPu(); paintPuTabs(); }
      } }, f.id ? 'Annuler la modification' : 'Vider')),
    el('p', { class: 'hint' }, 'Ctrl+S : enregistrer. La commande en cours reste là si vous changez d\'écran.'));
  setTimeout(paintPuCheck);
  return [el('div', { class: 'desk-rc-form desk-pu-form' }, ...parts)];
}

function puLineRow(line, index) {
  const f = pu.form;
  const locked = line.received > 0; // deja recu : le type ne change plus
  const info = el('div', { class: 'desk-pu-line-info', 'data-line-info': String(index) });
  const typeInput = puField(`type-${index}`, line.text || (line.type ? puTypeName(line.type) : ''), { list: 'pu-types', class: 'desk-rc-input wide',
    placeholder: 'Nom ou code du type…', disabled: locked ? 'disabled' : false }, (value) => {
    line.text = value;
    const found = puFindType(value);
    const before = line.type;
    line.type = found ? found.type : '';
    if (found && !before && line.quantity <= 1) {
      line.quantity = Math.max(1, found.default_pack_size || 1);
      quantity.value = String(line.quantity);
    }
    paintPuLineInfo(line, info);
    paintPuCheck();
  });
  const quantity = el('input', { type: 'number', class: 'desk-rc-input num', min: String(Math.max(1, line.received)), max: '100000',
    value: String(line.quantity), 'data-field': `quantity-${index}` });
  const unit = puField(`unit-${index}`, line.unit, { maxlength: '12', placeholder: '0,00', class: 'desk-rc-input num' }, (value) => {
    line.unit = value;
    const typed = puAmount(value);
    line.total = typed == null || Number.isNaN(typed) ? '' : puAmountInput(typed * line.quantity);
    total.value = line.total;
    paintPuCheck();
  });
  const total = puField(`total-${index}`, line.total, { maxlength: '12', placeholder: '0,00', class: 'desk-rc-input num',
    title: 'Le prix unitaire est calculé à partir du total de la ligne.' }, (value) => {
    // total de la facture tape : prix unitaire deduit
    line.total = value;
    const typed = puAmount(value);
    line.unit = typed == null || Number.isNaN(typed) ? '' : puAmountInput(typed / Math.max(1, line.quantity), 4);
    unit.value = line.unit;
    paintPuCheck();
  });
  quantity.addEventListener('input', () => {
    const n = Math.round(Number(quantity.value));
    if (!Number.isFinite(n) || quantity.value === '') return;
    line.quantity = Math.min(100000, Math.max(Math.max(1, line.received), n));
    const typed = puAmount(line.unit);
    if (typed != null && !Number.isNaN(typed)) { line.total = puAmountInput(typed * line.quantity); total.value = line.total; }
    paintPuCheck();
  });
  quantity.addEventListener('change', () => { quantity.value = String(line.quantity); });
  const remove = el('button', { type: 'button', class: 'text-link', title: 'Retirer la ligne', 'aria-label': 'Retirer la ligne',
    disabled: locked || f.lines.length === 1 ? 'disabled' : false, onclick: () => { f.lines.splice(index, 1); paintPu(); paintPuTabs(); } }, '✕');
  paintPuLineInfo(line, info);
  return el('tr', {}, el('td', {}, typeInput, info), el('td', {}, quantity), el('td', {}, unit), el('td', {}, total), el('td', {}, remove));
}

function paintPuLineInfo(line, node) {
  const parts = [];
  if (line.text && !line.type) parts.push(el('span', { class: 'desk-rc-bad' }, 'type inconnu (choisissez dans la liste)'));
  const known = puKnown(line.type);
  if (known) {
    parts.push(el('span', { class: 'hint' }, `dernier prix ${puUnit(known.last_price)} (${known.last_supplier})`
      + (known.best_supplier !== known.last_supplier ? ` · meilleur ${puUnit(known.best_price)} (${known.best_supplier})` : '')));
  }
  if (line.received > 0) parts.push(el('span', { class: 'hint' }, `${nb(line.received, 'reçu', 'reçus')} déjà`));
  if (line.checked) parts.push(el('span', { class: 'desk-pu-new' }, line.checkedInfo));
  node.replaceChildren(...parts);
}

// Totaux, controles et bouton mis a jour sur place (un rendu complet a chaque frappe avalerait le clic suivant)
function paintPuCheck() {
  const f = pu.form;
  const button = $('#pu-save');
  if (!f || !button) return;
  let items = 0;
  let missing = false;
  for (const line of f.lines) {
    const unit = puAmount(line.unit);
    if (unit != null && !Number.isNaN(unit)) items += unit * line.quantity;
    else if (line.type) missing = true;
  }
  const shipping = puAmount(f.shipping);
  const ship = shipping == null || Number.isNaN(shipping) ? 0 : shipping;
  $('#pu-totals').textContent = `Articles : ${puEuros(items)} · Livraison : ${puEuros(ship)} · Total : ${puEuros(items + ship)}`;
  const problem = puFormProblem();
  const types = f.lines.map((line) => line.type).filter(Boolean);
  const duplicate = new Set(types).size !== types.length;
  $('#pu-problem').textContent = [problem || (missing ? 'Des lignes n\'ont pas de prix : elles ne compteront pas dans les statistiques.' : ''),
    duplicate ? 'Le même type apparaît sur plusieurs lignes (possible, mais vérifiez).' : ''].filter(Boolean).join(' ');
  button.disabled = !!problem || pu.saving;
  paintPuTabs();
}

async function savePuForm() {
  const f = pu.form;
  if (!f || puFormProblem() || pu.saving) return;
  const body = { supplier: f.supplier.trim(), number: f.number.trim(), ordered: f.ordered, shipping: f.shipping, note: f.note,
    lines: f.lines.map((line) => ({ ...(line.id ? { id: line.id } : {}), type: line.type, quantity: line.quantity, unit_price: line.unit,
      ...(line.checked ? { checked: line.checked } : {}) })) };
  pu.saving = true;
  pu.formError = '';
  paintPuCheck();
  try {
    const result = await deskApi(f.id ? `purchases/orders/${f.id}/` : 'purchases/orders/', body);
    toast(f.id ? 'Commande modifiée.' : `Commande enregistrée : ${result.label}`);
    feedback.good();
    pu.saving = false;
    newPuForm();
    pu.selected = result.id;
    reloadPu();
    deskGo(`commandes/${result.id}`);
  } catch (e) {
    pu.saving = false;
    pu.formError = e.message;
    const node = $('#pu-error');
    if (node) node.textContent = e.message;
    paintPuCheck();
  }
}

// ------------------------------------------------------------------------------------------------
// A completer : cases « Commandé » cochees sans fournisseur ni prix

function puCompleteView() {
  const rows = puAllChecked();
  const parts = [el('p', { class: 'hint' }, 'Commandes cochées « Commandé » (le plus souvent sur le téléphone) sans fournisseur, quantité réellement '
    + 'commandée ni prix. Ils servent à prévoir la livraison, aux statistiques d\'achats et à la réception de la commande. Sur le téléphone, '
    + 'la case se coche seulement : la commande se complète ici ou au poste.')];
  if (!pu.tasks) { parts.push(el('p', { class: 'hint' }, 'Lecture…')); return [el('div', { class: 'desk-pu-narrow' }, ...parts)]; }
  if (!rows.length) {
    parts.push(el('p', { class: 'desk-alert ok' }, '✔ Aucune commande cochée à compléter.'));
    return [el('div', { class: 'desk-pu-narrow' }, ...parts)];
  }
  const inForm = new Set(pu.form ? pu.form.lines.map((line) => line.checked).filter(Boolean) : []);
  parts.push(el('div', { class: 'desk-rc-actions' }, el('button', { type: 'button', class: 'primary', onclick: () => {
    if (!pu.form || pu.form.id) newPuForm();
    addPuChecked(rows);
    deskGo('commandes/nouvelle');
  } }, rows.length > 1 ? `Toutes dans une nouvelle commande (${rows.length})` : 'Compléter dans une nouvelle commande')),
  el('ul', { class: 'desk-pu-cards' }, ...rows.map((row) => el('li', { class: 'desk-card' },
    el('div', {}, el('strong', {}, `${row.quantity} × ${row.name}`),
      el('p', { class: 'hint' }, `Cochée le ${puDay(row.placed)}${row.placed_by ? ` par ${row.placed_by}` : ''}${row.received ? ` · reçu ${row.received}/${row.quantity}` : ''}`),
      inForm.has(row.id) ? el('p', { class: 'desk-pu-new' }, 'Déjà dans la commande en cours de saisie.') : ''),
    el('button', { type: 'button', class: 'secondary', onclick: () => {
      if (!pu.form || pu.form.id) newPuForm();
      addPuChecked([row]);
      deskGo('commandes/nouvelle');
    } }, inForm.has(row.id) ? 'Ouvrir la commande en cours' : 'Compléter')))));
  return [el('div', { class: 'desk-pu-narrow' }, ...parts)];
}

// ------------------------------------------------------------------------------------------------
// Reception d'une commande (comme OrderReceptionPanel du poste)

// Repartition de `count` items en `packs` paquets fermes (split_packs du poste) : d'apres la taille enregistree si
// elle convient, sinon egale si elle tombe juste, sinon en dizaines, en cinq, ou au plus juste
function puSplitPacks(count, packs, perPack) {
  packs = Math.min(Math.max(1, count), Math.max(1, packs));
  if (count <= 0) return Array(packs).fill(0);
  if (perPack > 1 && perPack * (packs - 1) < count && count <= perPack * packs) return [...Array(packs - 1).fill(perPack), count - perPack * (packs - 1)];
  if (count % packs === 0) return Array(packs).fill(count / packs);
  const share = Math.ceil(count / packs);
  for (const step of [10, 5]) {
    const size = Math.ceil(share / step) * step;
    if (share >= step && size * (packs - 1) < count) return [...Array(packs - 1).fill(size), count - size * (packs - 1)];
  }
  return Array.from({ length: packs }, (_, index) => Math.floor(count / packs) + (index < count % packs ? 1 : 0));
}
const puDefaultPacks = (count, perPack) => (perPack <= 1 || count <= 0 ? 1 : Math.min(500, Math.max(1, Math.ceil(count / perPack))));

function startPuReceive(order) {
  pu.receive = { order, error: '', sending: false, print: true,
    lines: order.lines.filter((line) => line.remaining > 0).map((line) => ({
      line: line.id, type: line.type, name: line.name, perishable: !!line.perishable, counted: !!line.counted, remaining: line.remaining,
      perPack: Math.max(1, line.pack_size || 1), place: '', suggested: '', sealed: false,
      rows: [{ count: line.remaining, peremption: '', packs: 1, edited: false, sizes: [] }] })) };
  loadRcCatalog(); // rangements du stock (reception.js)
  for (const line of pu.receive.lines) {
    if (line.counted) continue;
    deskApi(`receptions/storage/?type=${encodeURIComponent(line.type)}`).then((data) => {
      if (!data.location || line.place) return;
      line.suggested = data.location;
      line.place = data.location;
      if (pu.tab === 'receive') paintPu();
    }).catch(() => {});
  }
}

// Repartition proposee de nouveau quand le nombre d'items ou de paquets change (comme le poste) ; sinon celle tapee
function puPackSizes(line, row) {
  if (!row.edited) row.packs = puDefaultPacks(row.count, line.perPack);
  if (row.sizesCount !== row.count || row.sizesPacks !== row.packs) {
    row.sizes = puSplitPacks(row.count, row.packs, line.perPack);
    row.sizesCount = row.count;
    row.sizesPacks = row.packs;
  }
  return row.sizes;
}

function puReceiveView() {
  const r = pu.receive;
  const back = el('button', { type: 'button', class: 'text-link desk-pu-back', onclick: () => history.back() }, '← Retour');
  if (!r || !r.order) return [el('div', { class: 'desk-pu-narrow' }, back, el('p', { class: 'desk-alert bad' }, (r && r.error) || 'Commande introuvable.'))];
  const order = r.order;
  const parts = [back, el('h2', {}, `Réception : ${order.label}`),
    el('p', { class: 'hint' }, 'Indiquez ce qui est arrivé (quantité, et date de péremption s\'il y a lieu ; « + Autre date » si le colis mélange plusieurs '
      + 'dates). Tous les items sont créés d\'un coup et leurs étiquettes partent au poste. Mettez 0 pour ce qui n\'est pas encore arrivé.')];
  if (!r.lines.length) parts.push(el('p', { class: 'desk-alert ok' }, 'Plus rien n\'est attendu sur cette commande.'));
  const places = rc.places || [];
  r.lines.forEach((line, li) => {
    const box = el('section', { class: 'desk-card desk-pu-receive-line' },
      el('h3', {}, line.name, el('span', { class: 'hint' }, ` · ${nb(line.remaining, 'item attendu', 'items attendus')}`
        + (line.counted ? ' (item compté, sans étiquette : la quantité reçue s\'ajoute au stock estimé)' : !line.perishable ? ' (non périssable)' : ''))));
    line.rows.forEach((row, ri) => {
      const count = el('input', { type: 'number', class: 'desk-rc-input num', min: '0', max: '10000', value: String(row.count), 'data-field': `rcount-${li}-${ri}` });
      count.addEventListener('input', () => {
        const n = Math.round(Number(count.value));
        if (!Number.isFinite(n) || count.value === '') return;
        row.count = Math.min(10000, Math.max(0, n));
        if (line.sealed) paintPu(); else paintPuReceiveCheck();
      });
      count.addEventListener('change', () => { count.value = String(row.count); });
      const rowNode = el('div', { class: 'desk-rc-row' }, el('span', {}, 'items'), count);
      if (line.perishable && !line.counted) {
        const hint = el('span', { class: 'desk-pu-date-hint' });
        const paintHint = () => {
          const date = rcParseDate(row.peremption);
          hint.className = 'desk-pu-date-hint';
          if (row.count > 0 && !date) { hint.textContent = row.peremption.trim() ? 'date non reconnue' : 'date de péremption ?'; hint.classList.add(row.peremption.trim() ? 'desk-rc-bad' : 'desk-rc-warn'); }
          else if (date && date < today()) { hint.textContent = 'déjà passée'; hint.classList.add('desk-rc-warn'); }
          else hint.textContent = date ? `→ ${fmtDate(date)}` : '';
          if (date && date >= today()) hint.classList.add('desk-rc-ok');
        };
        const date = el('input', { type: 'text', class: 'desk-rc-input', placeholder: 'Péremption (ex : 09/2026)', value: row.peremption, 'data-field': `rdate-${li}-${ri}`, autocomplete: 'off' });
        date.addEventListener('input', () => { row.peremption = date.value; paintHint(); paintPuReceiveCheck(); });
        date.addEventListener('change', () => { const typed = rcParseDate(row.peremption); if (typed) { row.peremption = fmtDate(typed); date.value = row.peremption; paintHint(); } });
        paintHint();
        rowNode.append(date, hint);
      }
      if (line.rows.length > 1) rowNode.append(el('button', { type: 'button', class: 'text-link', title: 'Retirer cette date', onclick: () => { line.rows.splice(ri, 1); paintPu(); } }, '✕'));
      box.append(rowNode);
      if (line.sealed && row.count > 0) box.append(puPacksNode(line, row, li, ri));
    });
    if (!line.counted) {
      const actions = el('div', { class: 'desk-rc-actions' });
      if (line.perishable) {
        actions.append(el('button', { type: 'button', class: 'secondary', onclick: () => {
          const left = Math.max(0, line.remaining - line.rows.reduce((sum, row) => sum + row.count, 0));
          line.rows.push({ count: left, peremption: '', packs: 1, edited: false, sizes: [] });
          paintPu();
        } }, '+ Autre date'));
      }
      actions.append(rcCheck('Paquets fermés', line.sealed, (value) => { line.sealed = value; for (const row of line.rows) row.edited = false; paintPu(); },
        '(une étiquette par paquet, celles des items à l\'ouverture)'));
      box.append(actions);
      const place = el('select', { class: 'desk-rc-input', 'aria-label': 'Rangement du stock', 'data-field': `rplace-${li}` },
        el('option', { value: '' }, 'Stock (sans rangement)'), ...places.map((p) => el('option', { value: p.id }, p.label)));
      place.value = line.place;
      place.addEventListener('change', () => { line.place = place.value; paintPu(); });
      box.append(rcRow('Rangement du stock', place, line.place && line.place === line.suggested ? el('span', { class: 'hint' }, '(dernier rangement de ce type)') : ''));
    }
    box.append(el('p', { class: 'hint', 'data-line-sum': String(li) }));
    parts.push(box);
  });
  parts.push(rcCheck('Imprimer les étiquettes (aperçu puis envoi au poste)', r.print, (value) => { r.print = value; paintPuReceiveCheck(); },
    '(le poste les imprime quand vous lancez l\'impression)'),
  el('p', { class: 'desk-rc-problem desk-rc-warn', id: 'pu-rproblem' }),
  el('p', { class: 'desk-rc-problem desk-rc-bad' }, r.error || ''),
  el('div', { class: 'desk-rc-actions' }, el('button', { type: 'button', class: 'primary desk-rc-submit', id: 'pu-receive', onclick: sendPuReceive })));
  setTimeout(paintPuReceiveCheck);
  return [el('div', { class: 'desk-rc-new desk-pu-receive' }, el('div', { class: 'desk-rc-form' }, ...parts),
    el('aside', { class: 'desk-rc-side' }, pu.last ? puLastBox() : '', rcPrintPanel()))];
}

// Nombre de paquets d'une date, puis leur repartition (modifiable) quand elle n'est pas egale
function puPacksNode(line, row, li, ri) {
  const sizes = puPackSizes(line, row);
  const packs = el('input', { type: 'number', class: 'desk-rc-input num', min: '1', max: String(Math.max(1, row.count)), value: String(row.packs), 'data-field': `rpacks-${li}-${ri}` });
  packs.addEventListener('change', () => {
    row.packs = Math.min(Math.max(1, row.count), Math.max(1, Math.round(Number(packs.value)) || 1));
    row.edited = true;
    paintPu();
  });
  const equal = sizes.every((size) => size === sizes[0]);
  const node = el('div', { class: 'desk-rc-sub' }, el('div', { class: 'desk-rc-row' }, el('span', {}, 'en'), packs, el('span', {}, pl(row.packs, 'paquet')),
    el('span', { class: 'hint' }, equal ? `de ${nb(sizes[0], 'item')}` : 'répartition (modifiable) :')));
  if (!equal) {
    node.append(el('div', { class: 'desk-pu-sizes' }, ...sizes.map((size, index) => {
      const input = el('input', { type: 'number', class: 'desk-rc-input num', min: '1', max: '10000', value: String(size), 'aria-label': `Paquet ${index + 1}` });
      input.addEventListener('change', () => { row.sizes[index] = Math.min(10000, Math.max(1, Math.round(Number(input.value)) || 1)); paintPu(); });
      return el('label', {}, el('span', { class: 'hint' }, `Paquet ${index + 1}`), input);
    })));
  }
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (sum !== row.count) node.append(el('p', { class: 'desk-rc-bad' }, `Les paquets font ${nb(sum, 'item')}, pour ${nb(row.count, 'item')} reçus.`));
  return node;
}

function puReceiveProblem() {
  const r = pu.receive;
  let total = 0;
  let labeled = 0;
  let invalid = false;
  let past = false;
  for (const line of r.lines) {
    for (const row of line.rows) {
      total += row.count;
      if (!line.counted) labeled += row.count;
      if (line.perishable && !line.counted && row.count > 0) {
        const date = rcParseDate(row.peremption);
        if (!date) invalid = true; else if (date < today()) past = true;
      }
      if (line.sealed && row.count > 0 && puPackSizes(line, row).reduce((a, b) => a + b, 0) !== row.count) invalid = true;
    }
  }
  return { total, labeled, invalid, past };
}

function paintPuReceiveCheck() {
  const r = pu.receive;
  const button = $('#pu-receive');
  if (!r || !button) return;
  const { total, labeled, invalid, past } = puReceiveProblem();
  r.lines.forEach((line, li) => {
    const node = document.querySelector(`[data-line-sum="${li}"]`);
    if (!node) return;
    const sum = line.rows.reduce((a, row) => a + row.count, 0);
    node.textContent = sum > line.remaining ? `${nb(sum - line.remaining, 'item')} de plus que prévu.`
      : sum > 0 && sum < line.remaining ? `Le reste (${line.remaining - sum}) restera attendu.` : '';
  });
  $('#pu-rproblem').textContent = invalid ? 'Il manque une date de péremption, ou une répartition des paquets ne tombe pas juste.'
    : past ? 'Attention : une date de péremption est déjà passée.' : '';
  button.disabled = total === 0 || invalid || r.sending;
  button.textContent = labeled > 0 ? `Créer ${nb(labeled, 'item')}${r.print ? ' et voir les étiquettes' : ''}` : `Réceptionner ${nb(total, 'item')}`;
}

async function sendPuReceive() {
  const r = pu.receive;
  if (!r || r.sending) return;
  const check = puReceiveProblem();
  if (!check.total || check.invalid) return;
  const receptions = [];
  for (const line of r.lines) {
    for (const row of line.rows) {
      if (row.count <= 0) continue;
      if (line.counted) { receptions.push({ line: line.line, count: row.count }); continue; }
      const date = rcParseDate(row.peremption);
      const item = { line: line.line, peremption: line.perishable && date ? rcIso(date) : null, location: line.place || null };
      if (!line.sealed) { receptions.push({ ...item, count: row.count }); continue; }
      puPackSizes(line, row);
      // paquets fermes : une reception par suite de paquets de meme taille (20, 20 puis 10)
      for (let index = 0; index < row.sizes.length;) {
        let end = index;
        while (end < row.sizes.length && row.sizes[end] === row.sizes[index]) end += 1;
        receptions.push({ ...item, sealed_pack: true, count: row.sizes[index], packs: end - index });
        index = end;
      }
    }
  }
  r.sending = true;
  r.error = '';
  paintPuReceiveCheck();
  let result;
  try {
    result = await deskApi(`purchases/orders/${r.order.id}/receive/`, { receptions });
  } catch (e) {
    r.sending = false;
    r.error = e.message;
    paintPu();
    return;
  }
  feedback.good();
  pu.last = { ...result, sent: false };
  toast(`${puReceptionText(result)} : ${result.order.label}`);
  const labels = r.print && result.items.length;
  rc.packs.loaded = false; // paquets fermes de l'ecran Reception
  const order = result.order;
  pu.receive = null;
  reloadPu();
  pu.selected = order.id;
  deskGo(`commandes/${order.id}`, { replace: true });
  if (labels) previewPuLabels(result);
}

// Etiquettes de toute la reception au poste : paquets fermes, puis items (numerotes 1/N par reception), 200 au plus
// par demande
function puLabelBodies(result) {
  const bodies = [];
  for (const reception of result.receptions || []) {
    const packs = (reception.sealed_packs || []).map((pack) => pack.id);
    const items = (reception.items || []).map((item) => item.iid);
    bodies.push(...(packs.length ? rcLabelBodies('packs', packs) : rcLabelBodies('received', items)));
  }
  return bodies;
}

// apercu puis envoi, comme le poste apres la reception d'une commande
function previewPuLabels(result) {
  const bodies = puLabelBodies(result);
  if (!bodies.length) return;
  const last = pu.last;
  deskPrint.preview(bodies, { title: `Étiquettes de la réception : ${result.order.label}`, onSent: () => { if (last) last.sent = true; } });
}

async function sendPuLabels(result) {
  try {
    for (const body of puLabelBodies(result)) await deskPrint.send(body);
    if (pu.last) pu.last.sent = true;
    toast('Étiquettes envoyées au poste.');
  } catch (e) {
    toast(`Envoi au poste refusé : ${e.message}`, true);
  }
  if (pu.tab === 'orders') showPuFiche();
}

function puReceptionText(data) {
  const items = (data.items || []).length;
  const counted = data.counted || 0;
  return [items > 0 || !counted ? nb(items, 'item créé', 'items créés') : '', counted ? nb(counted, 'item compté reçu', 'items comptés reçus') : '']
    .filter(Boolean).join(', ');
}

function puLastBox() {
  const last = pu.last;
  const box = el('section', { class: 'desk-card desk-rc-last' }, el('h3', {}, 'Dernière réception de commande'),
    el('p', { class: 'desk-rc-ok' }, `${puReceptionText(last)} : ${last.order.label}`));
  if ((last.items || []).length) {
    box.append(el('p', { class: 'hint' }, last.sent ? 'Étiquettes envoyées au poste.' : 'Étiquettes pas encore envoyées au poste.'),
      el('div', { class: 'desk-rc-actions' }, el('button', { type: 'button', class: 'secondary', onclick: () => sendPuLabels(last) },
        last.sent ? 'Renvoyer les étiquettes au poste' : 'Envoyer les étiquettes au poste'),
      el('button', { type: 'button', class: 'secondary', onclick: () => previewPuLabels(last) }, 'Aperçu')));
  }
  if (last.order.open && last.order.state !== 'waiting') box.append(el('p', { class: 'hint' }, 'La commande attend encore le reste.'));
  return box;
}

// Encadre de l'ecran Reception (reception.js) : commandes a receptionner, comme le haut de la fenetre Reception du poste
function deskOrdersToReceive() {
  const box = el('section', { class: 'desk-card desk-pu-to-receive' });
  const paint = () => {
    const open = pu.orders.filter((order) => order.open);
    if (!open.length) { box.hidden = true; return; }
    box.hidden = false;
    box.replaceChildren(el('h3', {}, `Commandes à réceptionner (${open.length})`),
      el('ul', {}, ...open.slice(0, 6).map((order) => el('li', {},
        el('button', { type: 'button', class: 'secondary', onclick: () => deskGo(`commandes/recevoir/${order.id}`) }, 'Réceptionner'),
        el('div', {}, el('span', {}, order.label), el('span', { class: `desk-pu-state ${PU_STATE_CLASS[order.state] || ''}` }, ` ${order.short || order.state_text}`),
          el('p', { class: 'hint' }, `À recevoir : ${order.lines.filter((line) => line.remaining > 0).map((line) => `${line.remaining} × ${line.name}`).join(', ')}`))))),
      open.length > 6 ? el('button', { type: 'button', class: 'text-link', onclick: () => deskGo('commandes') }, `… et ${nb(open.length - 6, 'autre commande', 'autres commandes')}`) : '',
      el('p', { class: 'hint' }, 'Sinon, réception sans commande ci-dessous.'));
  };
  box.hidden = true;
  if (pu.loaded) paint();
  deskApi('purchases/orders/?open=1').then((rows) => {
    // la liste complete garde les autres commandes ; seules celles en cours sont remplacees
    const ids = new Set(rows.map((row) => row.id));
    pu.orders = [...rows, ...pu.orders.filter((order) => !ids.has(order.id) && !order.open)];
    paint();
  }).catch(() => {});
  return box;
}

// ------------------------------------------------------------------------------------------------
// Suggestions groupees par fournisseur

const puCheckKey = (group, line) => `${group.supplier_id == null ? '?' : group.supplier_id}:${line.type}`;

function puSuggestionsView() {
  const data = pu.suggestions;
  const parts = [];
  if (!data) return [el('div', { class: 'desk-pu-narrow' }, el('p', { class: 'hint' }, 'Calcul des prévisions…'))];
  parts.push(el('p', { class: 'hint' }, `Commandes recommandées par les prévisions à passer dans les ${data.window_days || 30} jours, chacune chez le `
    + `fournisseur le moins cher connu, groupées par fournisseur. Les commandes du même fournisseur à passer d'ici ${data.horizon_days || 90} jours `
    + 'sont ajoutées pour ne payer qu\'une livraison : décochez ce qui peut attendre.'),
  el('div', { class: 'desk-rc-actions' }, el('button', { type: 'button', class: 'secondary', onclick: () => { pu.suggestions = null; paintPu(); loadPuSuggestions(); } }, icon('refresh'), 'Actualiser'),
    data.saved > 0 ? el('span', { class: 'desk-rc-ok' }, `En groupant : ≈ ${puEuros(data.saved)} de livraison économisés.`) : ''));
  if (data.error) parts.push(el('p', { class: 'desk-alert bad' }, data.error));
  if (!data.groups.length && !data.error) {
    parts.push(el('p', { class: 'desk-alert ok' }, `Rien à commander dans les ${data.window_days || 30} jours (les commandes en attente de livraison sont comptées).`));
  }
  for (const group of data.groups) {
    const box = el('section', { class: `desk-card desk-pu-group ${group.urgent ? 'bad' : 'warn'}` });
    const paintGroup = () => {
      let items = 0;
      let unpriced = false;
      let checked = 0;
      const lines = group.lines.map((line) => {
        const key = puCheckKey(group, line);
        const on = !pu.unchecked.has(key);
        if (on) { checked += 1; if (line.total == null) unpriced = true; else items += line.total; }
        const box2 = el('input', { type: 'checkbox', checked: on ? 'checked' : false, 'aria-label': `${line.quantity} × ${line.name}` });
        box2.addEventListener('change', () => { if (box2.checked) pu.unchecked.delete(key); else pu.unchecked.add(key); paintGroup(); });
        return el('li', {}, el('label', { class: 'desk-rc-check' }, box2, el('span', {}, `${line.quantity} × ${line.name} `,
          line.due ? el('span', { class: line.urgent ? 'desk-rc-bad' : 'desk-rc-warn' }, line.when) : el('span', { class: 'desk-pu-new' }, `à grouper (${line.when})`),
          line.total != null ? el('span', { class: 'hint' }, ` · ${puUnit(line.unit_price)} × ${line.quantity} = ${puEuros(line.total)}`) : '')),
        el('p', { class: 'hint desk-pu-why' }, line.why));
      });
      let totals = `Estimation : ${puEuros(items)} d'articles`;
      if (group.shipping != null && group.shipping > 0) totals += ` + ${puEuros(group.shipping)} de livraison (habituelle) = ${puEuros(items + group.shipping)}`;
      else if (group.shipping != null) totals += ' (livraison habituellement gratuite)';
      if (unpriced) totals += ' (+ lignes sans prix connu)';
      box.replaceChildren(el('h3', {}, group.supplier_id == null ? 'Fournisseur à choisir' : group.supplier,
        el('span', { class: group.urgent ? 'desk-rc-bad' : 'desk-rc-warn' }, ` · ${group.urgent ? 'dès que possible' : `avant le ${puDay(group.before)}`}`)),
      el('ul', { class: 'desk-pu-suggest' }, ...lines),
      el('p', {}, totals),
      group.advice ? el('p', { class: group.saved > 0 ? 'desk-rc-ok' : 'hint' }, group.advice) : '',
      el('button', { type: 'button', class: 'primary', disabled: checked ? false : 'disabled', onclick: () => preparePuGroup(group) },
        `Préparer cette commande (${nb(checked, 'ligne')})`));
    };
    paintGroup();
    parts.push(box);
  }
  return [el('div', { class: 'desk-pu-narrow' }, ...parts)];
}

async function preparePuGroup(group) {
  if (puFormChanged() && !await confirmDialog('Remplacer la commande en cours ?', 'La commande en cours de saisie sera remplacée par cette suggestion.', 'Remplacer')) return;
  newPuForm();
  const f = pu.form;
  f.lines = [];
  if (group.supplier_id != null) f.supplier = group.supplier;
  if (group.shipping != null && group.shipping > 0) f.shipping = puAmountInput(group.shipping);
  for (const line of group.lines) {
    if (pu.unchecked.has(puCheckKey(group, line))) continue;
    f.lines.push({ ...puEmptyLine(), type: line.type, text: line.name, quantity: line.quantity || 1,
      unit: line.unit_price == null ? '' : puAmountInput(line.unit_price, 4),
      total: line.unit_price == null ? '' : puAmountInput(line.unit_price * (line.quantity || 1)) });
  }
  if (!f.lines.length) f.lines.push(puEmptyLine());
  pu.saved = puFormJson(); // suggestion reprise telle quelle : rien de modifie a la main
  deskGo('commandes/nouvelle');
}

// ------------------------------------------------------------------------------------------------
// Statistiques

const PU_ITEMS_COLOR = '#1c4f91';    // articles (comme le poste)
const PU_SHIPPING_COLOR = '#ed8c1a'; // livraison, empilee au-dessus

function puStatsView() {
  const stats = pu.stats;
  const refresh = el('button', { type: 'button', class: 'secondary', onclick: () => { pu.stats = null; paintPu(); loadPuStats(); } }, icon('refresh'), 'Actualiser');
  if (!stats) return [el('div', { class: 'desk-pu-wide' }, refresh, el('p', { class: 'hint' }, 'Calcul…'))];
  if (stats.error) return [el('div', { class: 'desk-pu-wide' }, refresh, el('p', { class: 'desk-alert bad' }, stats.error))];
  const year = stats.year;
  const delay = stats.delay;
  const kpi = (title, value, sub = '') => el('div', { class: 'desk-pu-kpi' }, el('span', { class: 'hint' }, title), el('strong', {}, value), sub ? el('span', { class: 'hint' }, sub) : '');
  const parts = [el('div', { class: 'desk-rc-actions' }, refresh), el('h3', {}, 'Sur les 12 derniers mois'),
    el('div', { class: 'desk-pu-kpis' },
      kpi('Dépensé', puEuros(year.spent), `≈ ${puEuros(year.monthly_average)} / mois`),
      kpi('dont livraison', puEuros(year.shipping), year.shipping_share == null ? '' : `${String(year.shipping_share.toFixed(1)).replace('.', ',')} % des dépenses`),
      kpi('Commandes', String(year.orders), nb(year.items_bought, 'item acheté', 'items achetés')),
      kpi('Commande moyenne', puEuros(year.average_order)),
      kpi('Délai de livraison', delay.median == null ? '–' : nb(delay.median, 'jour ouvré', 'jours ouvrés'),
        delay.median == null ? `pas encore de livraison (${delay.default} par défaut)` : `médian, sur ${nb(delay.samples, 'commande')}`)),
    puMonthsChart(stats.months || [])];
  const estimates = stats.estimates || {};
  const bullets = ['next_text', 'yearly_text', 'savings_text'].map((key) => estimates[key]).filter(Boolean);
  if (estimates.grouping_saved > 0) bullets.push(`En groupant les commandes suggérées par fournisseur : ≈ ${puEuros(estimates.grouping_saved)} de livraison économisés.`);
  parts.push(el('h3', {}, 'Estimations'), bullets.length ? el('ul', {}, ...bullets.map((text) => el('li', {}, text)))
    : el('p', { class: 'hint' }, 'Pas encore assez de commandes avec des prix pour estimer.'));
  const stock = stats.stock || {};
  parts.push(el('h3', {}, 'Valeur du stock'),
    el('p', {}, `Matériel présent : ${puEuros(stock.value)} (stock ${puEuros(stock.value_stock)}, lots ${puEuros(stock.value_lots)})`),
    stock.text ? el('p', { class: 'hint' }, stock.text) : '',
    el('p', {}, `Utilisé sur l'année : ${puEuros(stock.used_year)} (${nb(stock.used_count || 0, 'item')})`),
    stock.waste_text ? el('p', { class: 'desk-rc-warn' }, stock.waste_text) : '',
    (stock.top || []).length ? el('details', {}, el('summary', {}, 'Types qui valent le plus en stock'),
      el('ul', {}, ...stock.top.map((row) => el('li', {}, `${row.name} : ${puEuros(row.value)}`)))) : '');
  parts.push(el('h3', {}, 'Fournisseurs'), puSuppliersTable(stats.suppliers || []));
  parts.push(el('h3', {}, 'Prix par type d\'item'), ...puTypesTable(stats.types || []));
  if ((stats.holidays || []).length) {
    parts.push(el('details', {}, el('summary', {}, 'Prochains jours fériés (comptés dans les délais)'),
      el('ul', {}, ...stats.holidays.map((day) => el('li', {}, `${parseDate(day.date).toLocaleDateString('fr-FR', { weekday: 'long' })} ${fmtDate(day.date)} : ${day.name}`)))));
  }
  return [el('div', { class: 'desk-pu-wide' }, ...parts)];
}

const PU_SVG_NS = 'http://www.w3.org/2000/svg';
function puSvg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(PU_SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  for (const child of children) node.append(child);
  return node;
}

// Echelle ronde : 0, pas « joli » (1, 2, 5 x 10^n)
function puNiceMax(top, ticks = 4) {
  if (top <= 0) return { max: 1, step: 1 };
  const raw = top / ticks;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw);
  return { max: Math.ceil(top / step) * step, step };
}

// Depenses par mois : articles et livraison empilees (comme le poste), info-bulle par mois, tableau en dessous
function puMonthsChart(months) {
  if (!months.length) return '';
  const width = 760;
  const height = 220;
  const pad = { left: 48, right: 8, top: 10, bottom: 26 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const { max, step } = puNiceMax(Math.max(...months.map((m) => m.items + m.shipping)));
  const y = (value) => pad.top + plotH - (value / max) * plotH;
  const band = plotW / months.length;
  const barW = Math.min(36, band * 0.6);
  const chart = puSvg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'desk-pu-chart', role: 'img', 'aria-label': 'Dépenses par mois, articles et livraison' });
  for (let tick = 0; tick <= max + 1e-9; tick += step) {
    chart.append(puSvg('line', { x1: pad.left, x2: width - pad.right, y1: y(tick), y2: y(tick), class: 'grid' }),
      puSvg('text', { x: pad.left - 6, y: y(tick) + 4, 'text-anchor': 'end', class: 'axis' }, `${puThousands(String(Math.round(tick)))} €`));
  }
  months.forEach((month, index) => {
    const x = pad.left + band * index + (band - barW) / 2;
    const total = month.items + month.shipping;
    const group = puSvg('g', { class: 'bar' });
    group.append(puSvg('title', {}, `${puMonth(month.month)} : ${puEuros(total)} (articles ${puEuros(month.items)}, livraison ${puEuros(month.shipping)}), ${nb(month.orders, 'commande')}`));
    group.append(puSvg('rect', { x: pad.left + band * index, y: pad.top, width: band, height: plotH, class: 'hit' }));
    if (month.items > 0) group.append(puSvg('rect', { x, y: y(month.items), width: barW, height: Math.max(0, y(0) - y(month.items)), fill: PU_ITEMS_COLOR, rx: month.shipping > 0 ? 0 : 3 }));
    if (month.shipping > 0) {
      // 2 px de fond entre les deux parts
      const top = y(total);
      group.append(puSvg('rect', { x, y: top, width: barW, height: Math.max(0, y(month.items) - top - (month.items > 0 ? 2 : 0)), fill: PU_SHIPPING_COLOR, rx: 3 }));
    }
    group.append(puSvg('text', { x: pad.left + band * index + band / 2, y: height - 8, 'text-anchor': 'middle', class: 'axis' }, puMonth(month.month)));
    chart.append(group);
  });
  chart.append(puSvg('line', { x1: pad.left, x2: width - pad.right, y1: y(0), y2: y(0), class: 'base' }));
  const legend = el('div', { class: 'desk-pu-legend' },
    el('span', {}, el('i', { style: `background:${PU_ITEMS_COLOR}` }), 'Articles'),
    el('span', {}, el('i', { style: `background:${PU_SHIPPING_COLOR}` }), 'Livraison'));
  const table = el('details', {}, el('summary', {}, 'Voir en tableau'), el('table', { class: 'desk-pu-table' },
    el('thead', {}, el('tr', {}, ...['Mois', 'Articles', 'Livraison', 'Total', 'Commandes'].map((label, i) => el('th', { class: i ? 'right' : '' }, label)))),
    el('tbody', {}, ...months.map((month) => el('tr', {}, el('td', {}, puMonth(month.month)), el('td', { class: 'right' }, puEuros(month.items)),
      el('td', { class: 'right' }, puEuros(month.shipping)), el('td', { class: 'right' }, puEuros(month.items + month.shipping)),
      el('td', { class: 'right' }, String(month.orders)))))));
  return el('figure', { class: 'desk-pu-figure' }, el('figcaption', {}, 'Dépenses par mois (date de commande)'), legend, chart, table);
}

function puSuppliersTable(rows) {
  if (!rows.length) return el('p', { class: 'hint' }, 'Aucune commande.');
  return el('table', { class: 'desk-pu-table' },
    el('thead', {}, el('tr', {}, ...['Fournisseur', 'Commandes', '12 mois', 'Livraison moy.', 'Délai médian', 'Types', 'Dernière']
      .map((label, i) => el('th', { class: i && i < 6 ? 'right' : '' }, label)))),
    el('tbody', {}, ...rows.map((row) => el('tr', {},
      el('td', { title: row.open > 0 ? `${nb(row.open, 'commande')} en cours` : '' }, row.name),
      el('td', { class: 'right' }, String(row.orders)),
      el('td', { class: 'right' }, puEuros(row.spent_year)),
      el('td', { class: 'right', title: row.free_shipping > 0 ? `${nb(row.free_shipping, 'commande')} sans frais de livraison` : '' }, puEuros(row.shipping_avg)),
      el('td', { class: 'right', title: row.delay_median == null ? '' : `De ${row.delay_min} à ${row.delay_max} jours ouvrés sur ${nb(row.delays, 'livraison')}.\n`
        + `${nb(row.slower, 'livraison')} plus ${pl(row.slower, 'lente')} que d'habitude.` },
      row.delay_median == null ? el('span', { class: 'hint' }, 'pas encore livré') : nb(row.delay_median, 'j. ouvré', 'j. ouvrés')),
      el('td', { class: 'right' }, String(row.types)),
      el('td', {}, puDay(row.last_order))))));
}

function puTypesTable(rows) {
  if (!rows.length) return [el('p', { class: 'hint' }, 'Aucun achat avec un prix.')];
  const table = el('table', { class: 'desk-pu-table desk-pu-types' },
    el('thead', {}, el('tr', {}, ...['Type d\'item', 'Dernier prix', 'Meilleur prix', 'Évol.', '12 mois', 'Coût / an', 'Économie']
      .map((label, i) => el('th', { class: i ? 'right' : '' }, label)))),
    el('tbody', {}, ...rows.map((row) => {
      const change = row.change == null || Math.abs(row.change) < 0.05 ? el('span', { class: 'hint' }, '–')
        : el('span', { class: row.change > 0 ? 'desk-rc-bad' : 'desk-rc-ok', title: `Du premier prix connu au dernier (de ${puUnit(row.min_price)} à ${puUnit(row.max_price)} selon les achats).` },
          `${row.change > 0 ? '+' : ''}${row.change.toFixed(1).replace('.', ',')} %`);
      const tr = el('tr', { class: pu.priceType === row.type ? 'selected' : '', tabindex: '0', title: 'Voir l\'évolution de son prix' },
        el('td', {}, row.name),
        el('td', { class: 'right', title: `Prix moyen payé : ${puUnit(row.average_price)}` }, puUnit(row.last_price), el('div', { class: 'hint' }, row.last_supplier)),
        el('td', { class: 'right' }, row.best_price < row.last_price ? [el('span', { class: 'desk-rc-ok' }, puUnit(row.best_price)), el('div', { class: 'hint' }, row.best_supplier)]
          : el('span', { class: 'hint' }, '= dernier')),
        el('td', { class: 'right' }, change),
        el('td', { class: 'right' }, puEuros(row.spent_year), el('div', { class: 'hint' }, nb(row.bought_year, 'item'))),
        el('td', { class: 'right', title: 'Items consommés par an (rythme actuel), au dernier prix' },
          row.per_year > 0 ? [puEuros(row.yearly_cost), el('div', { class: 'hint' }, `${Math.round(row.per_year)} / an`)] : el('span', { class: 'hint' }, '–')),
        el('td', { class: 'right' }, row.saving > 0 ? [el('span', { class: 'desk-rc-ok' }, puEuros(row.saving)), el('div', { class: 'hint' }, 'par an')] : el('span', { class: 'hint' }, '–')));
      const choose = () => {
        pu.priceType = pu.priceType === row.type ? '' : row.type;
        deskGo(pu.priceType ? `commandes/stats/${pu.priceType}` : 'commandes/stats', { replace: true, quiet: true });
        paintPu();
      };
      tr.addEventListener('click', choose);
      tr.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); choose(); } });
      return tr;
    })));
  const parts = [el('p', { class: 'hint' }, 'Cliquez sur un type pour voir l\'évolution de son prix. Économie : au meilleur prix de l\'année plutôt qu\'au '
    + 'dernier, au rythme de consommation actuel.'), table];
  const chosen = rows.find((row) => row.type === pu.priceType);
  if (chosen) parts.push(puPriceChart(chosen));
  return parts;
}

// Historique du prix unitaire d'un type : une ligne, un point par achat (info-bulle : date, prix, fournisseur)
function puPriceChart(row) {
  const history = row.history || [];
  if (!history.length) return '';
  const width = 760;
  const height = 200;
  const pad = { left: 56, right: 16, top: 12, bottom: 26 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const { max, step } = puNiceMax(Math.max(...history.map((point) => point.price)) * 1.1);
  const x = (index) => pad.left + (history.length === 1 ? plotW / 2 : (index / (history.length - 1)) * plotW);
  const y = (value) => pad.top + plotH - (value / max) * plotH;
  const chart = puSvg('svg', { viewBox: `0 0 ${width} ${height}`, class: 'desk-pu-chart', role: 'img', 'aria-label': `Prix unitaire de ${row.name}` });
  for (let tick = 0; tick <= max + 1e-9; tick += step) {
    chart.append(puSvg('line', { x1: pad.left, x2: width - pad.right, y1: y(tick), y2: y(tick), class: 'grid' }),
      puSvg('text', { x: pad.left - 6, y: y(tick) + 4, 'text-anchor': 'end', class: 'axis' }, puUnit(tick)));
  }
  chart.append(puSvg('polyline', { points: history.map((point, index) => `${x(index)},${y(point.price)}`).join(' '), fill: 'none',
    stroke: PU_ITEMS_COLOR, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
  const every = Math.max(1, Math.ceil(history.length / 10));
  history.forEach((point, index) => {
    const group = puSvg('g', { class: 'point' },
      puSvg('title', {}, `${fmtDate(point.date)} : ${puUnit(point.price)} chez ${point.supplier} (${nb(point.quantity, 'item')})`),
      puSvg('circle', { cx: x(index), cy: y(point.price), r: 12, class: 'hit' }),
      puSvg('circle', { cx: x(index), cy: y(point.price), r: 4.5, fill: PU_ITEMS_COLOR, stroke: '#fff', 'stroke-width': 2 }));
    if (index % every === 0 || index === history.length - 1) {
      group.append(puSvg('text', { x: x(index), y: height - 8, 'text-anchor': 'middle', class: 'axis' }, fmtDate(point.date)));
    }
    chart.append(group);
  });
  return el('figure', { class: 'desk-pu-figure' }, el('figcaption', {}, `Prix unitaire : ${row.name}`), chart);
}

// ------------------------------------------------------------------------------------------------
// Scans : formulaire -> ligne du type scanne ; reception -> peremption de la ligne de ce type ; liste -> filtre

function puScan(scan) {
  if (scan.kind !== 'item' || !scan.type) return false;
  if (pu.tab === 'form' && pu.form && puType(scan.type)) {
    const line = pu.form.lines.find((row) => row.type === scan.type);
    if (!line) {
      pu.form.lines = pu.form.lines.filter((row) => row.id || row.type);
      pu.form.lines.push({ ...puEmptyLine(), type: scan.type, text: puTypeName(scan.type), quantity: Math.max(1, (puType(scan.type).default_pack_size || 1)) });
      paintPu();
      toast(`Ligne ajoutée : ${puTypeName(scan.type)}.`);
    }
    return true;
  }
  if (pu.tab === 'receive' && pu.receive) {
    const line = pu.receive.lines.find((row) => row.type === scan.type);
    if (!line) return false;
    const row = line.rows.find((r) => !r.peremption.trim());
    if (row && scan.peremption && line.perishable) { row.peremption = fmtDate(scan.peremption); paintPu(); }
    return true;
  }
  if (pu.tab === 'orders' && pu.table) {
    pu.scanned = true;
    pu.table.setRows(puOrderRows());
    paintPuBar();
    return true;
  }
  return false;
}

function puEscape() {
  if (pu.tab === 'orders' && pu.selected) { pu.selected = 0; if (pu.table) pu.table.select([]); deskGo('commandes', { replace: true, quiet: true }); showPuFiche(); return true; }
  if (pu.tab === 'receive') { history.back(); return true; }
  return false;
}

deskScreen('commandes', { render: renderPuScreen, update: updatePuScreen, scan: puScan, escape: puEscape });

// Ctrl+S : enregistrer la commande en cours
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return;
  const screen = deskCurrentScreen();
  if (!screen || screen.id !== 'commandes' || pu.tab !== 'form' || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  savePuForm();
});

// Fermer l'onglet avec une commande saisie pas enregistree : le navigateur demande
window.addEventListener('beforeunload', (event) => {
  if (puFormChanged()) { event.preventDefault(); event.returnValue = ''; }
});

// « Aller à... » (Ctrl+K) : les commandes
deskGotoSources.push((query) => (query && pu.loaded ? pu.orders.map((order) => ({
  label: `🛒 ${order.label}`, hint: `commande ${order.state_text.toLowerCase()}`,
  run: () => deskGo(`commandes/${order.id}`),
})) : []));
