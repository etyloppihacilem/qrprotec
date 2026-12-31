/* QRProtec - bureau : ecran Reception (F9), comme les onglets Nouvelle reception et Receptions passees de la fenetre
 * Inventaire du poste (app/src/ui/windows/inventory_window.cpp : draw_reception, draw_receptions, draw_packs) et la
 * fiche d'un paquet ferme (pack_window.cpp).
 *
 * Nouvelle reception : type (recherche, ou scan d'une etiquette de ce type), peremption tapee comme elle vient
 * (02/09/2026, 0926...), quantite, rangement du stock (le dernier de ce type propose), paquet ferme (un ou plusieurs
 * paquets identiques). Les etiquettes partent au poste, qui les rend et les imprime (web/bureau/print.js, kinds
 * received et packs). Item compte (sans etiquette) : la quantite seule (counts/reception/), comme « Reçus au stock ».
 * Paquets fermes : liste (fermes, ou ouverts aussi), selection multiple (ouvrir, etiquettes), fiche du paquet :
 * ouvrir et envoyer les etiquettes de ses items au poste, contenu deja etiquete (etiquette de paquet ouvert),
 * refermer, desactiver (admins). Receptions passees : ranger d'un coup, desactiver / reactiver (admins).
 *
 * Adresses : #reception, #reception/type/<code> (type choisi), #reception/paquets[/<id>], #reception/passees[/<iid>]
 * (iid : premier item de la reception). Routes du poste ouvertes au web par desk_user (urls.desk_patterns) ; ouvrir
 * un paquet et le pre-etiqueter passent par les routes du telephone (packs/<id>/send-labels/, prelabel/).
 */
'use strict';

const RC_RECEPTIONS_LIMIT = 200; // comme le poste
const RC_MAX_ITEMS = 10000;      // par reception (serveur)
const RC_MAX_PACKS = 500;

const rc = {
  tab: 'new', root: null, split: null, table: null,
  types: null, places: null, // types recevables, rangements du stock [{ id, label }]
  form: { type: '', filter: '', peremption: '', quantity: 1, place: '', suggested: '', sealed: false, packs: 1, printItems: true, counted: 0 },
  creating: false, last: null, // derniere reception : reponse d'items/batch/ (+ type, place, sent) ou { counted }
  packs: { rows: [], loaded: false, opened: false, scanned: false, error: '' },
  pack: { id: '', key: '', data: null, error: '', busy: false },
  ordersBox: null,  // commandes fournisseurs a receptionner (purchases.js)
  printPanel: null, // « Envoyés au poste » (print.js), le meme noeud d'un rendu a l'autre (relu une fois)
  past: { rows: [], loaded: false, type: '', scanned: false, error: '', selected: '', store: null, reason: '', busy: false },
};

// ------------------------------------------------------------------------------------------------
// Dates tapees comme a la reception du poste (parse_user_date, app/src/core/codes.cpp) : 02/09/2026, 2/9/26, 020926,
// 2026-09-02, ou le mois seul (09/2026, 09/26, 0926 = dernier jour du mois)

function rcParseDate(input) {
  const text = String(input || '').trim();
  if (!text || /[^\d/.\- ]/.test(text)) return null;
  const groups = text.split(/[/.\- ]+/).filter(Boolean);
  const day = (y, m, d) => {
    if (y < 100) y += 2000;
    const date = new Date(y, m - 1, d);
    if (y < 2000 || y > 2199 || date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
    return date;
  };
  const endOfMonth = (y, m) => {
    if (y < 100) y += 2000;
    if (m < 1 || m > 12 || y < 2000 || y > 2199) return null;
    return new Date(y, m, 0);
  };
  const n = Number;
  if (groups.length === 3) {
    if (groups[0].length === 4) return day(n(groups[0]), n(groups[1]), n(groups[2]));
    if (groups[0].length <= 2 && groups[1].length <= 2 && [2, 4].includes(groups[2].length)) return day(n(groups[2]), n(groups[1]), n(groups[0]));
    return null;
  }
  if (groups.length === 2) {
    if (groups[0].length <= 2 && [2, 4].includes(groups[1].length)) return endOfMonth(n(groups[1]), n(groups[0]));
    if (groups[0].length === 4 && groups[1].length <= 2) return endOfMonth(n(groups[0]), n(groups[1]));
    return null;
  }
  if (groups.length !== 1) return null;
  const d = groups[0];
  if (d.length === 8) return day(n(d.slice(4)), n(d.slice(2, 4)), n(d.slice(0, 2))) || day(n(d.slice(0, 4)), n(d.slice(4, 6)), n(d.slice(6)));
  if (d.length === 6) {
    if (['20', '21'].includes(d.slice(2, 4))) { const month = endOfMonth(n(d.slice(2)), n(d.slice(0, 2))); if (month) return month; }
    return day(n(d.slice(4)), n(d.slice(2, 4)), n(d.slice(0, 2)));
  }
  if (d.length === 4) return endOfMonth(n(d.slice(2)), n(d.slice(0, 2)));
  return null;
}

const rcIso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// ------------------------------------------------------------------------------------------------
// Adresses

function parseRcRest(rest) {
  const parts = String(rest || '').split('/').filter(Boolean);
  if (parts[0] === 'paquets') return { tab: 'packs', id: parts[1] || '' };
  if (parts[0] === 'passees') return { tab: 'past', id: parts[1] || '' };
  return { tab: 'new', type: parts[0] === 'type' ? parts[1] || '' : '' };
}

const rcPath = (tab, id = '') => (tab === 'packs' ? `reception/paquets${id ? `/${id}` : ''}`
  : tab === 'past' ? `reception/passees${id ? `/${id}` : ''}` : 'reception');

// ------------------------------------------------------------------------------------------------
// Chargements

async function loadRcCatalog() {
  if (rc.types && rc.places) return;
  try {
    const [types, lots] = await Promise.all([deskApi('item-types/'), api('lots/summary/', { user: credentials() })]);
    // un type parent (serum phy en mL, bandes) n'a pas d'etiquette : on recoit ses sous-types (comme le poste)
    rc.types = types.filter((row) => !row.archived && !row.is_group).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    rc.places = lots.filter((lot) => lot.storage && lot.active !== false && lot.lot_type !== 'stock0')
      .map((lot) => ({ id: lot.id, label: [...(lot.path || []).map((parent) => parent.name), lot.name].join(' › ') }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  } catch (e) {
    rc.types = rc.types || [];
    rc.places = rc.places || [];
    toast(`Types et rangements : ${e.message}`, true);
  }
  if (rc.root && rc.root.isConnected) paintRc();
}

const rcType = (code = rc.form.type) => (rc.types || []).find((row) => row.type === code) || null;
const rcPlaceLabel = (id) => (id ? ((rc.places || []).find((place) => place.id === id) || { label: id }).label : 'Stock (sans rangement)');
const rcCounted = (type) => !!(type && type.physical === false && type.counted);
const rcNoLabel = (type) => !!(type && type.physical === false && !type.counted);

// Type choisi : quantite par defaut (taille du paquet), rangement propose (dernier ou ce type a ete range)
function chooseRcType(code) {
  const type = rcType(code);
  if (!type) return false;
  const form = rc.form;
  form.type = code;
  form.filter = '';
  form.quantity = Math.max(1, type.default_pack_size || 1);
  form.counted = 0;
  form.place = '';
  form.suggested = '';
  paintRc();
  if (!rcCounted(type) && !rcNoLabel(type)) {
    deskApi(`receptions/storage/?type=${encodeURIComponent(code)}`).then((data) => {
      if (form.type !== code || !data.location) return;
      form.suggested = data.location;
      form.place = data.location;
      paintRc();
    }).catch(() => {});
  }
  return true;
}

async function loadRcPacks() {
  try {
    rc.packs.rows = await deskApi(`packs/${rc.packs.opened ? '' : '?opened=0'}`);
    rc.packs.error = '';
  } catch (e) {
    rc.packs.error = e.message;
    rc.packs.rows = [];
  }
  rc.packs.loaded = true;
  if (rc.tab === 'packs' && rc.table) { rc.table.setRows(rcPackRows()); paintRcStatus(); syncRcSelection(); }
}

// key : cle d'une etiquette de paquet ouvert scannee (pack?id=&o=), pour dire si elle vaut encore
async function loadRcPack(id, key = '') {
  if (rc.pack.id !== id) rc.pack = { id, key, data: null, error: '', busy: false };
  else if (key) rc.pack.key = key;
  showRcFiche();
  try {
    const data = await deskApi(`packs/${encodeURIComponent(id)}/${rc.pack.key ? `?o=${encodeURIComponent(rc.pack.key)}` : ''}`);
    if (rc.pack.id === id) rc.pack.data = data;
  } catch (e) {
    if (rc.pack.id === id) rc.pack.error = e.status === 404 ? `Paquet inconnu : ${id}` : e.message;
  }
  if (rc.pack.id === id) showRcFiche();
}

async function loadRcPast() {
  const params = new URLSearchParams({ limit: String(RC_RECEPTIONS_LIMIT) });
  if (rc.past.type) params.set('type', rc.past.type);
  try {
    rc.past.rows = await deskApi(`receptions/?${params}`);
    rc.past.error = '';
  } catch (e) {
    rc.past.error = e.message;
    rc.past.rows = [];
  }
  // reception ouverte par son adresse, hors des 200 dernieres : lue a part
  const id = rc.past.selected;
  if (id && !rc.past.rows.some((row) => row.item === id)) {
    try {
      const found = await deskApi(`receptions/?item=${encodeURIComponent(id)}`);
      if (found[0]) rc.past.rows.unshift(found[0]);
    } catch (e) { /* reception inconnue : fiche vide */ }
  }
  rc.past.loaded = true;
  if (rc.tab === 'past' && rc.table) { rc.table.setRows(rcPastRows()); paintRcStatus(); syncRcSelection(); showRcFiche(); }
}

// Items et paquets des derniers scans (pile de scans du bureau)
const rcScannedPacks = () => new Set(deskScans.filter((entry) => entry.scan.kind === 'pack').map((entry) => entry.scan.id));
const rcScannedTypes = () => new Set(deskScans.filter((entry) => entry.scan.kind === 'item').map((entry) => entry.scan.type));
const rcPackRows = () => (rc.packs.scanned ? rc.packs.rows.filter((pack) => rcScannedPacks().has(pack.id)) : rc.packs.rows);
const rcPastRows = () => (rc.past.scanned ? rc.past.rows.filter((row) => rcScannedTypes().has(row.type)) : rc.past.rows);

// ------------------------------------------------------------------------------------------------
// Ecran

function renderRcScreen(root, rest) {
  const route = parseRcRest(rest);
  rc.root = root;
  rc.tab = route.tab;
  rc.split = null;
  rc.table = null;
  rc.printPanel = null;
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Réception' },
    ...[['new', 'Nouvelle réception'], ['packs', 'Paquets fermés'], ['past', 'Réceptions passées']].map(([id, label]) => el('button', {
      type: 'button', role: 'tab', class: id === route.tab ? 'active' : '', 'aria-selected': String(id === route.tab),
      onclick: () => deskGo(rcPath(id)) }, label)));
  const body = el('div', { class: 'desk-rc-body' });
  root.append(el('div', { class: 'desk-rc' }, tabs, body));
  loadRcCatalog();
  if (route.tab === 'new') {
    if (route.type) {
      if (rc.types) chooseRcType(route.type);
      else loadRcCatalog().then(() => chooseRcType(route.type));
      deskGo('reception', { replace: true, quiet: true });
    }
    paintRc();
    return;
  }
  const list = route.tab === 'packs' ? buildRcPacksList() : buildRcPastList();
  rc.split = deskSplit({ list: el('div', { class: 'desk-rc-list' }, el('div', { class: 'desk-list-bar', id: 'rc-bar' }),
    el('div', { class: 'desk-rc-status', id: 'rc-status' }), list), id: `reception-${route.tab}`,
  empty: route.tab === 'packs' ? 'Choisissez un paquet pour voir sa fiche (Ctrl + clic ou Maj + clic pour en choisir plusieurs), ou scannez son étiquette.'
    : 'Choisissez une réception pour la ranger ou la désactiver, ou scannez un de ses items.' });
  body.append(rc.split.node);
  paintRcBar();
  if (route.tab === 'packs') {
    if (route.id !== rc.pack.id) rc.pack = { id: route.id, key: '', data: null, error: '', busy: false };
    if (route.id) loadRcPack(route.id, rc.pack.key);
    loadRcPacks();
  } else {
    rc.past.selected = route.id;
    loadRcPast();
  }
  showRcFiche();
}

function updateRcScreen(rest) {
  const route = parseRcRest(rest);
  if (route.tab !== rc.tab || !rc.root || !rc.root.isConnected || route.tab === 'new') return false;
  if (route.tab === 'packs') {
    if (route.id !== rc.pack.id) {
      if (route.id) loadRcPack(route.id); else { rc.pack = { id: '', key: '', data: null, error: '', busy: false }; showRcFiche(); }
    }
  } else if (route.id !== rc.past.selected) {
    rc.past.selected = route.id;
    rc.past.store = null;
    rc.past.reason = '';
    if (route.id && !rc.past.rows.some((row) => row.item === route.id)) loadRcPast();
    showRcFiche();
  }
  syncRcSelection();
  return true;
}

function paintRc() {
  if (!rc.root || !rc.root.isConnected) return;
  if (rc.tab !== 'new') { paintRcBar(); return; }
  const body = rc.root.querySelector('.desk-rc-body');
  if (!body) return;
  // champ en cours de saisie : garde le focus et le curseur apres le rendu
  const active = document.activeElement && body.contains(document.activeElement) ? document.activeElement.dataset.field : '';
  const caret = active ? document.activeElement.selectionStart : null;
  body.replaceChildren(el('div', { class: 'desk-rc-new' }, el('div', { class: 'desk-rc-form' }, ...rcForm()),
    el('aside', { class: 'desk-rc-side' }, rcLastReception(), rcPrintPanel())));
  if (active) {
    const field = body.querySelector(`[data-field="${active}"]`);
    if (field) {
      field.focus();
      try { if (caret != null) field.setSelectionRange(caret, caret); } catch (e) { /* champ nombre */ }
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Nouvelle reception

function rcTypePicker() {
  const words = normalizeText(rc.form.filter).split(/\s+/).filter(Boolean);
  const shown = (rc.types || []).filter((type) => words.every((word) => normalizeText(`${type.name} ${type.type}`).includes(word))).slice(0, 40);
  const input = el('input', { type: 'search', class: 'desk-filter', placeholder: 'Nom ou code du type, ou scannez une de ses étiquettes',
    value: rc.form.filter, 'aria-label': 'Type d\'item', spellcheck: 'false', autocomplete: 'off', 'data-field': 'filter' });
  input.addEventListener('input', () => { rc.form.filter = input.value; paintRc(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && shown.length) { event.preventDefault(); chooseRcType(shown[0].type); }
  });
  return el('div', { class: 'desk-picker' }, input,
    el('ul', { class: 'desk-pick' }, ...(shown.length ? shown.map((type) => el('li', {},
      el('button', { type: 'button', onclick: () => chooseRcType(type.type) },
        el('span', {}, type.name), el('span', { class: 'hint' }, rcTypeHint(type)))))
      : [el('li', { class: 'desk-empty' }, rc.types ? 'Aucun type ne correspond.' : 'Lecture des types…')])));
}

function rcTypeHint(type) {
  if (rcCounted(type)) return 'sans étiquette, compté';
  if (rcNoLabel(type)) return 'sans étiquette';
  return [type.type, type.perissable ? '' : 'non périssable'].filter(Boolean).join(' · ');
}

const rcRow = (label, ...content) => el('div', { class: 'desk-rc-row' }, el('span', { class: 'desk-rc-label' }, label), ...content);

function rcCheck(label, checked, onchange, hint = '') {
  const box = el('input', { type: 'checkbox', checked: checked ? 'checked' : false });
  box.addEventListener('change', () => onchange(box.checked));
  return el('label', { class: 'desk-rc-check' }, box, el('span', {}, label, hint ? el('span', { class: 'hint' }, ` ${hint}`) : ''));
}

function rcNumber(field, value, min, max, onchange) {
  const input = el('input', { type: 'number', class: 'desk-rc-input num', min: String(min), max: String(max), value: String(value), 'data-field': field });
  input.addEventListener('input', () => {
    const n = Math.round(Number(input.value));
    if (Number.isFinite(n) && input.value !== '') onchange(Math.min(max, Math.max(min, n)), false);
  });
  // en quittant le champ : valeur remise dans les bornes, sans redessiner le formulaire (un clic juste apres la
  // frappe, sur une case, tomberait sur un element remplace)
  input.addEventListener('change', () => {
    const value = Math.min(max, Math.max(min, Math.round(Number(input.value)) || min));
    input.value = String(value);
    onchange(value, false);
  });
  return input;
}

function rcForm() {
  const form = rc.form;
  const type = rcType();
  const parts = [el('p', { class: 'hint' }, 'Réception d\'une commande : choisissez le type, la date de péremption et la quantité. '
    + 'Chaque item reçoit un identifiant unique et sa propre étiquette, imprimée par le poste.')];
  if (!type) {
    parts.unshift(rcOrdersBox());
    parts.push(el('h3', {}, 'Type d\'item'), rcTypePicker());
    return parts;
  }
  parts.push(el('div', { class: 'desk-rc-chosen' }, el('strong', {}, type.name), el('span', { class: 'hint' }, ` ${rcTypeHint(type)} `),
    el('button', { type: 'button', class: 'text-link', onclick: () => { form.type = ''; form.filter = ''; paintRc(); } }, 'Changer de type')));
  if (rcNoLabel(type)) {
    parts.push(el('p', { class: 'desk-alert warn' }, `${type.name} est un item sans étiquette qui n'est pas compté : pas de stock, rien à recevoir.`));
    return parts;
  }
  if (rcCounted(type)) return parts.concat(rcCountedForm(type));

  const perishable = !!type.perissable;
  const date = rcParseDate(form.peremption);
  const dateInput = el('input', { type: 'text', class: 'desk-rc-input', placeholder: 'ex : 09/2026, 020926', value: perishable ? form.peremption : '',
    disabled: perishable ? false : 'disabled', 'data-field': 'peremption', spellcheck: 'false', autocomplete: 'off' });
  dateInput.addEventListener('input', () => { form.peremption = dateInput.value; paintRcDateHint(); paintRcSubmit(); });
  // remise en forme en quittant le champ, comme au poste
  dateInput.addEventListener('change', () => {
    const typed = rcParseDate(form.peremption);
    if (typed) { form.peremption = fmtDate(typed); dateInput.value = form.peremption; paintRcDateHint(); }
  });
  parts.push(rcRow('Péremption', dateInput, el('span', { class: 'desk-rc-date-hint', id: 'rc-date-hint' }, rcDateHint(type, date)),
    perishable ? el('span', { class: 'hint desk-rc-help' }, 'Tapez la date comme elle vient : 02/09/2026, 2/9/26, 020926, ou seulement le mois (09/2026, 09/26, 0926 = dernier jour du mois).') : ''));

  parts.push(rcRow(form.sealed ? 'Items par paquet' : 'Quantité', rcNumber('quantity', form.quantity, 1, RC_MAX_ITEMS, (value) => {
    form.quantity = value;
    form.packs = Math.min(form.packs, rcMaxPacks());
    paintRcSubmit();
  })));

  const place = el('select', { class: 'desk-rc-input', 'aria-label': 'Rangement du stock', 'data-field': 'place' },
    el('option', { value: '' }, 'Stock (sans rangement)'),
    ...(rc.places || []).map((row) => el('option', { value: row.id }, row.label)));
  place.value = form.place;
  place.addEventListener('change', () => { form.place = place.value; paintRc(); });
  parts.push(rcRow('Rangement du stock', place,
    form.place && form.place === form.suggested ? el('span', { class: 'hint' }, '(dernier rangement de ce type)') : ''),
  el('p', { class: 'hint desk-rc-indent' }, 'Toute la réception est rangée d\'un coup dans ce rangement du stock (ex : 50 compresses dans '
    + 'l\'armoire), sans scanner les items un par un. Sans rangement, les items restent dans le stock. Ou scannez l\'étiquette du rangement.'));

  parts.push(rcCheck('Paquet fermé : seulement une étiquette de paquet', form.sealed, (value) => { form.sealed = value; paintRc(); },
    '(boîte qu\'on n\'ouvre pas tout de suite : les étiquettes des items s\'impriment à l\'ouverture, depuis la fiche du paquet)'));
  if (form.sealed) {
    parts.push(el('div', { class: 'desk-rc-sub' },
      rcRow('Nombre de paquets', rcNumber('packs', form.packs, 1, RC_MAX_PACKS, (value) => { form.packs = Math.min(value, rcMaxPacks()); paintRcSubmit(); })),
      el('p', { class: 'hint', id: 'rc-packs-hint' })));
  } else {
    parts.push(rcCheck('Imprimer les étiquettes des items (aperçu puis envoi au poste)', form.printItems, (value) => { form.printItems = value; paintRc(); },
      '(le poste les imprime quand vous lancez l\'impression)'));
  }
  parts.push(el('p', { class: 'desk-rc-problem', id: 'rc-problem' }),
    el('div', { class: 'desk-rc-actions' }, el('button', { type: 'button', class: 'primary desk-rc-submit', id: 'rc-submit', onclick: createRcBatch })));
  setTimeout(paintRcSubmit);
  return parts;
}

// Commandes fournisseurs a receptionner (purchases.js), en haut comme a la fenetre Reception du poste : le meme noeud
// d'un rendu a l'autre (sinon chaque frappe dans le filtre des types relirait les commandes)
function rcOrdersBox() {
  if (typeof deskOrdersToReceive !== 'function') return '';
  if (!rc.ordersBox || !rc.ordersBox.isConnected) rc.ordersBox = deskOrdersToReceive();
  return rc.ordersBox;
}

// Liste « Envoyés au poste » : le meme noeud, deplace d'un rendu a l'autre tant qu'il est affiche (sinon chaque frappe
// dans un champ relirait mes envois au serveur) ; un nouveau s'il a quitte la page (print.js ne repeint plus que ceux
// qui y sont)
function rcPrintPanel() {
  if (!rc.printPanel || !rc.printPanel.isConnected) rc.printPanel = deskPrint.panel();
  return rc.printPanel;
}

const rcMaxPacks = () => Math.max(1, Math.min(RC_MAX_PACKS, Math.floor(RC_MAX_ITEMS / Math.max(1, rc.form.quantity))));

function rcDateHint(type, date) {
  if (!type.perissable) return el('span', { class: 'hint' }, '(non périssable)');
  if (!rc.form.peremption.trim()) return '';
  return date ? el('span', { class: 'desk-rc-ok' }, `→ ${fmtDate(date)}`) : el('span', { class: 'desk-rc-bad' }, 'date non reconnue');
}

function paintRcDateHint() {
  const node = $('#rc-date-hint');
  const type = rcType();
  if (node && type) node.replaceChildren(rcDateHint(type, rcParseDate(rc.form.peremption)));
}

// Ce qui empeche de creer, et le libelle du bouton (comme le poste)
function rcProblem() {
  const type = rcType();
  const date = rcParseDate(rc.form.peremption);
  if (!type) return { block: 'Choisissez un type d\'item.' };
  if (type.perissable && !date) return { block: rc.form.peremption.trim() ? 'Date de péremption invalide.' : 'Indiquez la date de péremption.' };
  if (type.perissable && date < today()) return { warn: 'Attention : cette date est déjà passée.' };
  return {};
}

function paintRcSubmit() {
  const button = $('#rc-submit');
  const problem = $('#rc-problem');
  if (!button) return;
  const { form } = rc;
  const check = rcProblem();
  const packsHint = $('#rc-packs-hint');
  if (packsHint) {
    packsHint.textContent = `${form.quantity > 1 ? `Étiquettes des ${nb(form.quantity, 'item')}` : 'Étiquette de l\'item'} : à l'ouverture `
      + `${form.packs > 1 ? 'de chaque paquet' : 'du paquet'}.${form.packs > 1 ? ` Total : ${nb(form.packs * form.quantity, 'item')}.` : ''}`
      + (form.packs >= rcMaxPacks() && form.packs > 1 ? ` (${rcMaxPacks()} paquets au plus : 10 000 items par réception)` : '');
  }
  problem.textContent = check.block || check.warn || '';
  problem.className = 'desk-rc-problem desk-rc-warn';
  button.disabled = !!check.block || rc.creating;
  button.textContent = form.sealed && form.packs > 1 ? `Créer ${nb(form.packs, 'paquet')} de ${nb(form.quantity, 'item')} et voir leurs étiquettes`
    : form.sealed ? `Créer le paquet de ${nb(form.quantity, 'item')} et voir son étiquette`
      : form.printItems ? `Créer ${nb(form.quantity, 'item')} et voir ${pl(form.quantity, 'l\'étiquette', 'les étiquettes')}`
        : `Créer ${nb(form.quantity, 'item')}`;
}

async function createRcBatch() {
  const { form } = rc;
  const type = rcType();
  if (!type || rcProblem().block || rc.creating) return;
  const date = rcParseDate(form.peremption);
  const body = { type: type.type, peremption: type.perissable && date ? rcIso(date) : null, count: form.quantity,
    sealed_pack: form.sealed, location: form.place || null };
  if (form.sealed) body.packs = form.packs;
  rc.creating = true;
  paintRcSubmit();
  let result;
  try {
    result = await deskApi('items/batch/', body);
  } catch (e) {
    rc.creating = false;
    paintRcSubmit();
    toast(`Création refusée : ${e.message}`, true);
    return;
  }
  rc.creating = false;
  feedback.good();
  const packs = result.sealed_packs || (result.sealed_pack ? [result.sealed_pack] : []);
  rc.last = { ...result, packs, place: form.place, sealed: form.sealed, sent: '' };
  toast(`${nb(result.items.length, 'item créé', 'items créés')}.`);
  rc.packs.loaded = false;
  paintRc(); // peremption gardee pour la reception suivante, comme au poste
  // apercu puis envoi au poste, comme le poste apres la creation : etiquettes des paquets fermes, ou des items
  if (form.sealed) previewRcLabels('packs', packs.map((pack) => pack.id));
  else if (form.printItems) previewRcLabels('received', result.items.map((item) => item.iid));
}

// Demandes au poste pour ces etiquettes : 200 au plus chacune (une demande au plus par rouleau)
function rcLabelBodies(kind, ids) {
  const key = kind === 'packs' ? 'packs' : 'items';
  const size = (deskPrint.data && deskPrint.data.max_count) || 200;
  const bodies = [];
  for (let start = 0; start < ids.length; start += size) bodies.push({ kind, [key]: ids.slice(start, start + size) });
  return bodies;
}

function previewRcLabels(kind, ids) {
  if (!ids.length) return;
  const last = rc.last;
  deskPrint.preview(rcLabelBodies(kind, ids), { title: kind === 'packs' ? (ids.length > 1 ? 'Étiquettes des paquets fermés' : 'Étiquette du paquet fermé')
    : 'Étiquettes de la réception', onSent: () => { if (last) last.sent = kind; } });
}

// Envoie des etiquettes au poste, par paquets de 200 (une demande au plus par rouleau)
async function sendRcLabels(kind, ids) {
  try {
    for (const body of rcLabelBodies(kind, ids)) await deskPrint.send(body);
    if (rc.last) rc.last.sent = kind;
    return true;
  } catch (e) {
    toast(`Envoi au poste refusé : ${e.message}`, true);
    return false;
  } finally {
    if (rc.tab === 'new') paintRc();
  }
}

function rcCountedForm(type) {
  const form = rc.form;
  return [
    el('p', { class: 'hint' }, 'Item compté, sans étiquette : la livraison augmente d\'autant le stock estimé (« Reçus au stock » du poste).'),
    type.stock_counted_at ? el('p', { class: 'hint' }, `Stock compté : ${type.stock_count}, ${fmtDateTime(type.stock_counted_at, { on: true })}.`)
      : el('p', { class: 'hint' }, 'Stock jamais compté.'),
    rcRow('Quantité reçue', rcNumber('counted', form.counted || 0, 0, 100000, (value) => { form.counted = value; paintRcCounted(); })),
    el('div', { class: 'desk-rc-actions' }, el('button', { type: 'button', class: 'primary desk-rc-submit', id: 'rc-counted', disabled: form.counted > 0 ? false : 'disabled',
      onclick: () => receiveRcCounted(type) }, 'Enregistrer la réception')),
  ];
}

function paintRcCounted() {
  const button = $('#rc-counted');
  if (button) button.disabled = !(rc.form.counted > 0) || rc.creating;
}

async function receiveRcCounted(type) {
  const quantity = rc.form.counted;
  if (!(quantity > 0) || rc.creating) return;
  rc.creating = true;
  paintRcCounted();
  try {
    const result = await deskApi('counts/reception/', { type: type.type, quantity });
    feedback.good();
    toast(`Réception enregistrée : ${quantity} de plus au stock (estimé).`);
    rc.last = { counted: { ...result, quantity } };
    rc.form.counted = 0;
  } catch (e) {
    toast(`Réception refusée : ${e.message}`, true);
  }
  rc.creating = false;
  paintRc();
}

function rcLastReception() {
  const last = rc.last;
  const box = el('section', { class: 'desk-card desk-rc-last' }, el('h3', {}, 'Dernière réception'));
  if (!last) { box.append(el('p', { class: 'hint' }, 'Rien reçu depuis l\'ouverture de cet écran.')); return box; }
  if (last.counted) {
    box.append(el('p', {}, `${last.counted.quantity} × ${last.counted.name} reçus au stock.`),
      el('p', { class: 'hint' }, `Stock estimé : ${last.counted.stock_estimate}.`));
    return box;
  }
  const items = last.items || [];
  if (!items.length) return box;
  box.append(el('p', {}, `${nb(items.length, 'item créé', 'items créés')} : ${items[0].type_name}`,
    items[0].location ? el('span', { class: 'desk-rc-ok' }, ` rangés dans ${rcPlaceLabel(items[0].location)}`) : ''));
  if (last.sent) {
    box.append(el('p', { class: 'hint' }, last.sent === 'packs' ? `${last.packs.length > 1 ? 'Étiquettes des paquets envoyées' : 'Étiquette du paquet envoyée'} au poste.`
      : 'Étiquettes des items envoyées au poste.'));
  }
  const actions = el('div', { class: 'desk-rc-actions' });
  if (last.packs.length) {
    actions.append(el('button', { type: 'button', class: 'secondary', onclick: () => sendRcLabels('packs', last.packs.map((pack) => pack.id)) },
      last.packs.length > 1 ? 'Étiquettes des paquets au poste' : 'Étiquette du paquet au poste'),
    el('button', { type: 'button', class: 'secondary', onclick: () => previewRcLabels('packs', last.packs.map((pack) => pack.id)) }, 'Aperçu'));
    if (last.packs.length === 1) {
      actions.append(el('button', { type: 'button', class: 'secondary', onclick: () => deskGo(rcPath('packs', last.packs[0].id)) }, 'Fiche du paquet (ouverture)'));
    }
  } else {
    actions.append(el('button', { type: 'button', class: 'secondary', onclick: () => sendRcLabels('received', items.map((item) => item.iid)) },
      last.sent ? 'Renvoyer les étiquettes au poste' : 'Envoyer les étiquettes au poste'),
    el('button', { type: 'button', class: 'secondary', onclick: () => previewRcLabels('received', items.map((item) => item.iid)) }, 'Aperçu'));
  }
  box.append(actions);
  // items crees, paquet par paquet : le premier item de chaque paquet mene a sa fiche
  const perPack = last.packs.length ? Math.max(1, last.packs[0].count || 1) : 0;
  box.append(el('ol', { class: 'desk-rc-iids' }, ...items.slice(0, 500).map((item, index) => {
    let side = '';
    if (perPack) {
      const pack = last.packs[Math.min(Math.floor(index / perPack), last.packs.length - 1)];
      side = index % perPack === 0
        ? el('button', { type: 'button', class: 'text-link', onclick: () => deskGo(rcPath('packs', pack.id)) }, `Paquet ${pack.id}`)
        : el('span', { class: 'hint' }, `paquet ${pack.id}`);
    } else {
      side = el('button', { type: 'button', class: 'text-link', title: 'Envoyer cette étiquette au poste',
        onclick: () => deskPrint.send({ kind: 'received', items: [item.iid] }).catch((e) => toast(e.message, true)) }, 'Imprimer');
    }
    return el('li', {}, el('span', { class: 'mono' }, item.iid), side);
  })), items.length > 500 ? el('p', { class: 'hint' }, `… et ${items.length - 500} autres.`) : '');
  return box;
}

// ------------------------------------------------------------------------------------------------
// Paquets fermes

const rcPackExpired = (pack) => !!(pack.peremption && parseDate(pack.peremption) < today());

function buildRcPacksList() {
  const table = deskTable({
    columns: [
      { key: 'id', label: 'Paquet', width: '8em', render: (row) => el('span', { class: 'mono' }, row.id) },
      { key: 'type_name', label: 'Contenu', filter: true, value: (row) => row.type_name,
        render: (row) => [`${row.count} × ${row.type_name}`, row.disabled ? el('span', { class: 'desk-tag bad' }, 'désactivé') : '',
          row.reported ? el('span', { class: 'desk-tag bad' }, nb(row.reported, 'signalement')) : ''] },
      { key: 'peremption', label: 'Péremption', sort: 'date', width: '7.5em', render: (row) => (row.peremption ? fmtDate(row.peremption) : '–') },
      { key: 'opened', label: 'Ouvert le', sort: 'date', width: '11em', render: (row) => (row.opened ? fmtDateTime(row.opened) : el('span', { class: 'hint' }, 'fermé')) },
    ],
    rows: rcPackRows(),
    rowId: (row) => row.id,
    rowClass: (row) => (rcPackExpired(row) || row.disabled ? 'bad' : row.opened ? 'off' : ''),
    empty: 'Aucun paquet.',
    placeholder: 'Filtrer (contenu, n° de paquet)',
    onSelect: (rows) => selectRcPacks(rows),
  });
  rc.table = table;
  return table.node;
}

function selectRcPacks(rows) {
  if (rows.length === 1) {
    if (rows[0].id !== rc.pack.id) { deskGo(rcPath('packs', rows[0].id), { replace: !!rc.pack.id, quiet: true }); loadRcPack(rows[0].id); }
    return;
  }
  if (rc.pack.id) deskGo(rcPath('packs'), { replace: true, quiet: true });
  rc.pack = { id: '', key: '', data: null, error: '', busy: false };
  if (rows.length > 1) showRcPacksGroup(rows); else rc.split.clearFiche();
}

function showRcPacksGroup(packs) {
  const closed = packs.filter((pack) => !pack.opened);
  const items = closed.reduce((sum, pack) => sum + pack.count, 0);
  rc.split.showFiche(deskFicheHead(`${nb(packs.length, 'paquet choisi', 'paquets choisis')}`, 'Ctrl + clic pour en ajouter ou en retirer'),
    el('div', { class: 'desk-rc-actions' },
      closed.length ? el('button', { type: 'button', class: 'primary', onclick: () => openRcPacks(closed) },
        `Ouvrir ${closed.length > 1 ? `les ${closed.length} paquets fermés` : 'le paquet fermé'} (étiquettes de ${nb(items, 'item')} au poste)`) : '',
      el('button', { type: 'button', class: 'secondary', onclick: () => sendRcLabels('packs', packs.map((pack) => pack.id)) },
        `Étiquettes des ${packs.length} paquets au poste`)),
    el('ul', {}, ...packs.map((pack) => el('li', {}, `${pack.id} : ${pack.count} × ${pack.type_name}${pack.opened ? ' (ouvert)' : ''}`))),
    rcPrintPanel());
}

async function openRcPacks(packs) {
  const items = packs.reduce((sum, pack) => sum + pack.count, 0);
  if (!await confirmDialog(`Ouvrir ${nb(packs.length, 'paquet')} ?`, `Les étiquettes de leurs ${nb(items, 'item')} partent au poste, qui les imprime quand vous lancez l'impression.`, 'Ouvrir')) return;
  let done = 0;
  for (const pack of packs) {
    try {
      await deskApi(`packs/${encodeURIComponent(pack.id)}/send-labels/`, {});
      done += 1;
    } catch (e) {
      toast(`Paquet ${pack.id} : ${e.message}`, true);
    }
  }
  if (done) toast(`${nb(done, 'paquet ouvert', 'paquets ouverts')} : étiquettes envoyées au poste.`);
  deskPrint.load().catch(() => {});
  loadRcPacks();
}

// Bandeau d'etat, comme la fiche du paquet du poste (dont l'etiquette de paquet ouvert scannee, plus valable)
function rcPackBanner(pack, key) {
  const label = pack.open_label;
  const prelabeled = !!(label && label.valid);
  if (key && (!label || !label.scanned)) return ['bad', 'ANCIENNE ÉTIQUETTE DE PAQUET OUVERT : ELLE NE VAUT PLUS RIEN'];
  if (key && !prelabeled) return ['bad', 'ÉTIQUETTE DE PAQUET OUVERT PLUS VALABLE'];
  if (prelabeled) return ['ok', 'PRÉ-ÉTIQUETÉ : contenu déjà étiqueté'];
  if (pack.opened) return ['muted', `OUVERT ${fmtDateTime(pack.opened, { on: true })} : items à scanner un par un`];
  return ['warn', 'FERMÉ'];
}

function showRcFiche() {
  if (!rc.split) return;
  if (rc.tab === 'packs') {
    if (!rc.pack.id) { if (!rc.table || rc.table.selected().length < 2) rc.split.clearFiche(); return; }
    if (rc.pack.error) { rc.split.showFiche(deskFicheHead(`Paquet ${rc.pack.id}`), el('p', { class: 'desk-alert bad' }, rc.pack.error)); return; }
    if (!rc.pack.data) { rc.split.showFiche(el('p', { class: 'hint' }, `Lecture du paquet ${rc.pack.id}…`)); return; }
    rc.split.showFiche(...rcPackFiche(rc.pack.data));
    return;
  }
  const row = rc.past.rows.find((r) => r.item === rc.past.selected);
  if (!row) { if (rc.past.selected && !rc.past.loaded) rc.split.showFiche(el('p', { class: 'hint' }, 'Lecture…')); else rc.split.clearFiche(); return; }
  rc.split.showFiche(...rcPastFiche(row));
}

function rcPackFiche(pack) {
  const [cls, banner] = rcPackBanner(pack, rc.pack.key);
  const opened = !!pack.opened;
  const label = pack.open_label;
  const prelabeled = !!(label && label.valid);
  const busy = rc.pack.busy;
  const expired = rcPackExpired(pack);
  const button = (text, onclick, kind = 'secondary', disabled = false) => el('button', { type: 'button', class: kind,
    disabled: busy || disabled ? 'disabled' : false, onclick }, text);
  const parts = [
    deskFicheHead(`${pack.count} × ${pack.type_name}`, `Paquet ${pack.id} · type ${pack.type}`,
      el('a', { class: 'button-link secondary', href: scanFicheUrl({ kind: 'pack', id: pack.id }), target: 'qrprotec-fiche' }, 'Fiche web ↗')),
    el('div', { class: `desk-rc-banner ${cls}` }, banner),
    el('dl', { class: 'facts' },
      el('dt', {}, 'Péremption'), el('dd', { class: expired ? 'desk-rc-bad' : '' },
        !pack.peremption ? 'Non périssable' : expired ? `PÉRIMÉ depuis le ${fmtDate(pack.peremption)}` : fmtDate(pack.peremption)),
      el('dt', {}, 'Reçu'), el('dd', {}, `${fmtDateTime(pack.created, { on: true })}${pack.created_by ? ` par ${pack.created_by}` : ''}`),
      opened && pack.opened_by ? [el('dt', {}, 'Ouvert par'), el('dd', {}, pack.opened_by)] : []),
  ];
  // ouverture : etiquettes des items au poste (l'apercu du poste n'existe pas ici : le poste les imprime telles quelles)
  const items = el('section', { class: 'desk-rc-section' },
    el('h3', {}, 'Étiquettes des items'),
    button(opened ? `Renvoyer les ${pack.count} étiquettes des items au poste` : `Ouvrir le paquet et envoyer les ${pack.count} étiquettes au poste`,
      () => rcPackAction('send-labels', {}, opened ? 'Étiquettes des items envoyées au poste.' : 'Paquet ouvert : étiquettes des items envoyées au poste.'),
      opened ? 'secondary' : 'primary'),
    el('p', { class: pack.labels_printed || !opened ? 'hint' : 'desk-rc-warn' }, !opened ? 'Le poste les imprime quand vous lancez l\'impression.'
      : pack.labels_printed ? `Étiquettes des items imprimées ${fmtDateTime(pack.labels_printed, { on: true })}.` : 'Étiquettes des items pas encore imprimées.'));
  parts.push(items);
  // paquet pre-etiquete : etiquette de paquet ouvert, une fois les etiquettes des items imprimees et collees
  if (opened) {
    const pre = el('section', { class: 'desk-rc-section' }, el('h3', {}, 'Contenu déjà étiqueté'));
    if (label) {
      pre.append(el('p', {}, `Pré-étiqueté ${fmtDateTime(label.at, { on: true })}${label.by ? ` par ${label.by}` : ''}.`),
        el('p', { class: prelabeled ? 'desk-rc-ok' : 'desk-rc-bad' }, prelabeled ? `Étiquette de paquet ouvert valable : ${nb(label.count, 'item')}.`
          : `Étiquette de paquet ouvert plus valable : ${label.problem || ''}.`));
    }
    if (pack.prelabel_blocked) {
      if (!prelabeled && pack.labels_printed) pre.append(el('p', { class: 'hint' }, `${pack.prelabel_blocked}.`));
      else if (!label) pre.append(el('p', { class: 'hint' }, 'Possible une fois les étiquettes des items imprimées et collées : '
        + 'une étiquette de paquet ouvert compte alors tout le contenu en vérif.'));
    } else {
      const count = pack.prelabel_count;
      pre.append(button(prelabeled ? 'Envoyer de nouveau l\'étiquette de paquet ouvert au poste' : `J'ai déjà étiqueté le contenu (${nb(count, 'item')})`, async () => {
        const ask = `${prelabeled ? 'L\'ancienne étiquette ne vaudra plus rien. ' : ''}Le paquet doit contenir ${nb(count, 'item')} de ${pack.type_name}, `
          + 'chacun avec son étiquette. Posez l\'étiquette de paquet ouvert de sorte qu\'elle se déchire à l\'ouverture : elle compte tout le contenu '
          + 'en vérif tant que personne n\'a ouvert le paquet.';
        if (await confirmDialog('Étiquette de paquet ouvert', ask, 'Envoyer au poste')) rcPackAction('prelabel', { count }, 'Étiquette de paquet ouvert envoyée au poste.');
      }));
    }
    parts.push(pre);
  }
  const other = el('section', { class: 'desk-rc-section' }, el('h3', {}, 'Paquet'),
    el('div', { class: 'desk-rc-actions' },
      button('Étiquette du paquet au poste', () => sendRcLabels('packs', [pack.id]).then(() => {})),
      opened ? button('Refermer le paquet (ouvert par erreur)', async () => {
        if (await confirmDialog('Refermer le paquet ?', 'Le paquet redevient fermé. Les étiquettes déjà imprimées restent valables (mêmes items).', 'Refermer')) {
          rcPackAction('close', {}, `Paquet ${pack.id} refermé.`);
        }
      }) : ''));
  if (pack.reported > 0) other.append(el('p', { class: 'desk-rc-warn' }, `${nb(pack.reported, 'signalement')} en cours sur ce paquet.`));
  other.append(el('p', { class: 'hint' }, 'Un problème sur ce paquet (vaut pour tous ses items) se signale depuis sa fiche web ↗.'));
  parts.push(other);
  parts.push(rcDisableSection(pack.disabled, pack.count, { pack: pack.id }, 'le paquet', () => loadRcPack(pack.id)));
  const list = el('details', { class: 'desk-rc-section' }, el('summary', {}, `Items du paquet (${(pack.items || []).length})`),
    el('ul', { class: 'desk-rc-iids' }, ...(pack.items || []).map((iid) => el('li', {},
      el('button', { type: 'button', class: 'text-link mono', onclick: () => deskGo(`items/${iid}`) }, iid)))));
  parts.push(list, rcPrintPanel());
  return parts;
}

async function rcPackAction(action, body, message) {
  const id = rc.pack.id;
  rc.pack.busy = true;
  showRcFiche();
  try {
    const result = await deskApi(`packs/${encodeURIComponent(id)}/${action}/`, body);
    toast(message);
    feedback.good();
    if (result.print) deskPrint.load().catch(() => {});
  } catch (e) {
    toast(e.message, true);
  }
  if (rc.pack.id === id) { rc.pack.busy = false; rc.pack.key = ''; await loadRcPack(id); } // l'etiquette scannee ne vaut plus rien apres
  loadRcPacks();
}

// Desactivation (rappel produit, non-conformite), admins : d'un paquet ou de toute une reception
function rcDisableSection(disabled, count, target, what, reload) {
  const box = el('section', { class: 'desk-rc-section' }, el('h3', {}, 'Désactivation'));
  if (disabled > 0) box.append(el('p', { class: 'desk-rc-bad' }, `${nb(disabled, 'item')} sur ${count} ${pl(disabled, 'désactivé')} : à remplacer comme des périmés.`));
  if (!isAdmin()) { box.append(el('p', { class: 'hint' }, 'Réservée aux administrateurs (rappel produit).')); return box; }
  const send = async (value, reason) => {
    try {
      const result = await deskApi('items/disable/', { ...target, disabled: value, reason });
      toast(`${value ? 'Désactivé' : 'Réactivé'} : ${nb(result.count, 'item')}.`);
      reload();
    } catch (e) {
      toast(e.message, true);
    }
  };
  const actions = el('div', { class: 'desk-rc-actions' });
  if (disabled > 0) actions.append(el('button', { type: 'button', class: 'secondary', onclick: () => send(false, '') }, `Réactiver ${what}`));
  if (disabled < count) {
    const reason = el('input', { type: 'text', class: 'desk-rc-input wide', maxlength: '128', placeholder: 'Raison (obligatoire), ex : rappel produit' });
    const go = el('button', { type: 'button', class: 'danger', disabled: 'disabled' }, target.pack ? 'Désactiver le paquet' : `Désactiver les ${count} items`);
    reason.addEventListener('input', () => { go.disabled = !reason.value.trim(); });
    go.addEventListener('click', async () => {
      if (await confirmDialog(target.pack ? 'Désactiver tous les items du paquet ?' : 'Désactiver tous les items de cette réception ?',
        `${nb(count, 'item')} ne ${pl(count, 'sera', 'seront')} plus ${pl(count, 'valable', 'valables')}, comme ${pl(count, 'un périmé', 'des périmés')}.`, 'Désactiver', 'danger')) {
        send(true, reason.value.trim());
      }
    });
    actions.append(reason, go);
  }
  box.append(actions);
  return box;
}

// ------------------------------------------------------------------------------------------------
// Receptions passees

function buildRcPastList() {
  const table = deskTable({
    columns: [
      { key: 'added', label: 'Reçu le', sort: 'date', width: '11em', render: (row) => fmtDateTime(row.added) },
      { key: 'type_name', label: 'Type', filter: true, value: (row) => row.type_name,
        render: (row) => [row.type_name, row.sealed_pack ? el('span', { class: 'hint' },
          row.sealed_packs > 1 ? ` ${nb(row.sealed_packs, 'paquet')}` : ` paquet ${row.sealed_pack}`) : ''] },
      { key: 'peremption', label: 'Péremption', sort: 'date', width: '7.5em', render: (row) => (row.peremption ? fmtDate(row.peremption) : '–') },
      { key: 'count', label: 'Items', sort: 'number', width: '5em', align: 'right' },
      { key: 'active', label: 'Présents', sort: 'number', width: '6em', align: 'right' },
      { key: 'disabled', label: 'Désactivés', sort: 'number', width: '7em', align: 'right' },
      { key: 'added_by', label: 'Par' },
    ],
    rows: rcPastRows(),
    rowId: (row) => row.item,
    rowClass: (row) => (row.disabled > 0 ? 'bad' : ''),
    empty: 'Aucune réception.',
    placeholder: 'Filtrer (type, personne)',
    multi: false,
    onSelect: (rows) => {
      if (!rows.length || rows[0].item === rc.past.selected) return;
      deskGo(rcPath('past', rows[0].item), { replace: !!rc.past.selected, quiet: true });
      rc.past.selected = rows[0].item;
      rc.past.store = null;
      rc.past.reason = '';
      showRcFiche();
    },
  });
  rc.table = table;
  return table.node;
}

function rcPastFiche(row) {
  const inStock = row.in_stock;
  if (rc.past.store === null) rc.past.store = '';
  const place = el('select', { class: 'desk-rc-input', 'aria-label': 'Rangement du stock' },
    el('option', { value: '' }, 'Stock (sans rangement)'), ...(rc.places || []).map((p) => el('option', { value: p.id }, p.label)));
  place.value = rc.past.store;
  const store = el('button', { type: 'button', class: 'primary', disabled: inStock === 0 || rc.past.busy ? 'disabled' : false });
  const label = () => {
    store.textContent = `Ranger ${inStock === 1 ? 'l\'item' : `les ${inStock} items`}${rc.past.store ? ` dans ${rcPlaceLabel(rc.past.store)}` : ' en vrac dans le stock'}`;
  };
  label();
  place.addEventListener('change', () => { rc.past.store = place.value; label(); });
  store.addEventListener('click', async () => {
    rc.past.busy = true;
    store.disabled = true;
    try {
      const result = await deskApi('receptions/store/', { reception: row.item, location: rc.past.store || null });
      toast(`${nb(result.count, 'item rangé', 'items rangés')}.`);
      feedback.good();
    } catch (e) {
      toast(`Rangement refusé : ${e.message}`, true);
    }
    rc.past.busy = false;
    loadRcPast();
  });
  return [
    deskFicheHead(`${row.type_name} reçus ${fmtDateTime(row.added, { on: true })}`, `${nb(row.count, 'item')}${row.added_by ? `, par ${row.added_by}` : ''}`),
    el('dl', { class: 'facts' },
      el('dt', {}, 'Péremption'), el('dd', {}, row.peremption ? fmtDate(row.peremption) : 'Non périssable'),
      el('dt', {}, 'Items'), el('dd', {}, `${row.count} reçus, ${row.active} ${pl(row.active, 'présent')}, ${row.in_stock} encore dans le stock`),
      row.sealed_pack ? [el('dt', {}, row.sealed_packs > 1 ? 'Paquets fermés' : 'Paquet fermé'), el('dd', {},
        row.sealed_packs > 1 ? `${row.sealed_packs} paquets (voir l'onglet Paquets fermés)`
          : el('button', { type: 'button', class: 'text-link', onclick: () => deskGo(rcPath('packs', row.sealed_pack)) }, `Paquet ${row.sealed_pack}`))] : [],
      el('dt', {}, 'Premier item'), el('dd', {}, el('button', { type: 'button', class: 'text-link mono', onclick: () => deskGo(`items/${row.item}`) }, row.item))),
    el('section', { class: 'desk-rc-section' }, el('h3', {}, 'Ranger'),
      el('p', { class: 'hint' }, 'Range d\'un coup tous les items de cette réception encore dans le stock. Ceux déjà mis dans un lot, utilisés ou supprimés ne bougent pas.'),
      el('div', { class: 'desk-rc-actions' }, place, store),
      inStock < row.count ? el('p', { class: 'hint' }, `${nb(inStock, 'item')} sur ${row.count} encore dans le stock.`) : ''),
    rcDisableSection(row.disabled, row.count, { reception: row.item }, 'la réception', () => loadRcPast()),
  ];
}

// ------------------------------------------------------------------------------------------------
// Barre des listes, etat, selection

function paintRcBar() {
  const bar = $('#rc-bar');
  if (!bar) return;
  const scanned = (checked, onchange, title) => {
    const box = el('input', { type: 'checkbox', checked: checked ? 'checked' : false });
    box.addEventListener('change', () => onchange(box.checked));
    return el('label', { class: 'desk-rc-check', title }, box, ' Derniers scans');
  };
  const refresh = el('button', { type: 'button', class: 'secondary', onclick: () => (rc.tab === 'packs' ? loadRcPacks() : loadRcPast()) }, icon('refresh'), 'Actualiser');
  if (rc.tab === 'packs') {
    const opened = el('input', { type: 'checkbox', checked: rc.packs.opened ? 'checked' : false });
    opened.addEventListener('change', () => { rc.packs.opened = opened.checked; loadRcPacks(); });
    bar.replaceChildren(el('p', { class: 'hint desk-rc-intro' }, 'Paquets fermés reçus en stock. À l\'ouverture, les étiquettes des items partent au poste. '
      + 'Scannez l\'étiquette d\'un paquet pour ouvrir sa fiche.'),
    el('label', { class: 'desk-rc-check' }, opened, ' Paquets déjà ouverts aussi'),
    scanned(rc.packs.scanned, (value) => { rc.packs.scanned = value; rc.table.setRows(rcPackRows()); paintRcStatus(); }, 'Seulement les paquets scannés (derniers scans)'),
    refresh);
  } else {
    const types = el('select', { class: 'desk-rc-input', 'aria-label': 'Type' }, el('option', { value: '' }, 'Tous les types'),
      ...(rc.types || []).map((type) => el('option', { value: type.type }, type.name)));
    types.value = rc.past.type;
    types.addEventListener('change', () => { rc.past.type = types.value; loadRcPast(); });
    bar.replaceChildren(types,
      scanned(rc.past.scanned, (value) => { rc.past.scanned = value; rc.table.setRows(rcPastRows()); paintRcStatus(); }, 'Seulement les réceptions des types scannés'),
      refresh);
  }
  paintRcStatus();
}

function paintRcStatus() {
  const box = $('#rc-status');
  if (!box) return;
  const view = rc.tab === 'packs' ? rc.packs : rc.past;
  const parts = [];
  if (view.error) parts.push(el('div', { class: 'desk-alert bad' }, view.error));
  if (!view.loaded) parts.push(el('span', { class: 'hint' }, 'Chargement…'));
  if (view.loaded && view.scanned && !(rc.tab === 'packs' ? rcScannedPacks() : rcScannedTypes()).size) {
    parts.push(el('span', { class: 'hint' }, rc.tab === 'packs' ? 'Aucun paquet dans les derniers scans.' : 'Aucun item dans les derniers scans.'));
  }
  box.replaceChildren(...parts);
  box.hidden = !parts.length;
}

function syncRcSelection() {
  if (!rc.table) return;
  if (rc.tab === 'packs') {
    if (rc.pack.id || rc.table.selected().length < 2) rc.table.select(rc.pack.id ? [rc.pack.id] : []);
  } else {
    rc.table.select(rc.past.selected ? [rc.past.selected] : []);
  }
}

// ------------------------------------------------------------------------------------------------
// Scans : paquet -> sa fiche ; nouvelle reception : etiquette d'un item (son type), de comptage (item compte), d'un
// rangement du stock ; receptions passees : un item -> sa reception

function rcScan(scan) {
  if (scan.kind === 'pack') {
    if (rc.tab === 'packs' && rc.pack.id === scan.id) loadRcPack(scan.id, scan.key);
    else {
      rc.pack = { id: scan.id, key: scan.key || '', data: null, error: '', busy: false };
      deskGo(rcPath('packs', scan.id));
    }
    return true;
  }
  if (rc.tab === 'new') {
    if (scan.kind === 'item' && rcType(scan.type)) {
      if (scan.type !== rc.form.type) chooseRcType(scan.type);
      // etiquette perimable : sa date propose la peremption si rien n'est encore tape
      const type = rcType(scan.type);
      if (type.perissable && scan.peremption && !rc.form.peremption) { rc.form.peremption = fmtDate(scan.peremption); paintRc(); }
      return true;
    }
    if (scan.kind === 'count' && scan.types.length === 1 && rcType(scan.types[0])) return chooseRcType(scan.types[0]);
    if (scan.kind === 'lot' && (rc.places || []).some((place) => place.id === scan.id) && rcType() && !rcCounted(rcType())) {
      rc.form.place = scan.id;
      paintRc();
      return true;
    }
    return false;
  }
  if (rc.tab === 'past' && scan.kind === 'item') {
    deskApi(`receptions/?item=${encodeURIComponent(scan.id)}`).then((rows) => {
      if (!rows[0]) return;
      if (!rc.past.rows.some((row) => row.item === rows[0].item)) { rc.past.rows.unshift(rows[0]); if (rc.table) rc.table.setRows(rcPastRows()); }
      deskGo(rcPath('past', rows[0].item));
    }).catch((e) => toast(e.message, true));
    return true;
  }
  return false;
}

function rcEscape() {
  if (rc.tab === 'packs' && (rc.pack.id || (rc.table && rc.table.selected().length))) {
    deskGo(rcPath('packs'), { replace: true });
    rc.pack = { id: '', key: '', data: null, error: '', busy: false };
    if (rc.table) rc.table.select([]);
    rc.split.clearFiche();
    return true;
  }
  if (rc.tab === 'past' && rc.past.selected) { deskGo(rcPath('past'), { replace: true }); return true; }
  if (rc.tab === 'new' && rc.form.type && !rc.form.peremption) { rc.form.type = ''; paintRc(); return true; }
  return false;
}

deskScreen('reception', { render: renderRcScreen, update: updateRcScreen, scan: rcScan, escape: rcEscape });
