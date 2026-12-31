/* QRProtec - bureau : ecran Stock (F6), la fenetre « Stock » du poste en grand (app/src/ui/windows/inventory_window.cpp,
 * draw_stock_tabs) et la « Vérif du stock » de la pile de scans (scan_window.cpp).
 *
 * Onglets, chacun son adresse :
 *   #stock                 État du stock aujourd'hui (GET stock/) : quantite / minimum, dans les lots, perimes,
 *                          bientot perimes, disparus, sortis / hors lot ; les plus critiques en premier.
 *   #stock/projection[/<type>]  Projection (GET stock/forecast/) : stock valide a l'horizon, avec ou sans
 *                          consommation ; a droite tout le stock ou le type choisi (graphes du telephone,
 *                          web/app/stock-charts.js, dates de peremption et emplacements, consommation par lot).
 *   #stock/commandes       Commandes a passer d'apres les previsions, « Copier la liste ».
 *   #stock/transferts      Echanges entre lots pour utiliser les items avant leur peremption.
 *   #stock/minimums        Minimums recommandes : appliquer, autre valeur, ignorer, pourquoi.
 *   #stock/compter[/<types>]  Compte du stock des items comptes (web/bureau/stock-count.js).
 *   #stock/verif           Vérif de la reserve : items scannes (telephone-douchette, code saisi, derniers scans),
 *                          puis POST stock/verif/ et son compte rendu.
 * Barre commune (comme draw_stock_toolbar) : filtre, « Sous le minimum uniquement », « Compter les lots »,
 * « Types scannés » (types des derniers scans, la pastille « Pile » du poste).
 */
'use strict';

const STOCK_TABS = [['', 'État du stock'], ['projection', 'Projection'], ['commandes', 'Commandes'],
  ['transferts', 'Échanges'], ['minimums', 'Minimums'], ['compter', 'Compter'], ['verif', 'Vérif de la réserve']];
const STOCK_HORIZONS = [[0, 'Aujourd\'hui'], [1, 'M+1'], [3, 'M+3'], [6, 'M+6']];
const STOCK_FILTERS_KEY = 'qrprotec.bureau.stock';

const stockView = {
  tab: '', rest: '', root: null, split: null, table: null,
  stock: null, forecast: null, loadingStock: false, loadingForecast: false, error: '',
  filter: '', onlyLow: false, includeLots: false, scannedOnly: false, zeroOpen: false,
  horizon: 1, withConsumption: true, minOpen: {}, minOther: {},
  verif: { items: [], report: null, sending: false }, // items : [{ iid, info, error }]
};
try { Object.assign(stockView, JSON.parse(localStorage.getItem(STOCK_FILTERS_KEY) || '{}')); } catch (e) { /* ignore */ }

function keepStockFilters() {
  const { onlyLow, includeLots, horizon, withConsumption } = stockView;
  try { localStorage.setItem(STOCK_FILTERS_KEY, JSON.stringify({ onlyLow, includeLots, horizon, withConsumption })); } catch (e) { /* ignore */ }
}

// ------------------------------------------------------------------------------------------------
// Chargements

async function loadStock() {
  stockView.loadingStock = true;
  renderStockBar();
  try {
    stockView.stock = await deskApi('stock/');
    stockView.error = '';
  } catch (e) {
    stockView.error = e.message;
  } finally {
    stockView.loadingStock = false;
    stockRefresh();
  }
}

async function loadStockForecast() {
  stockView.loadingForecast = true;
  renderStockBar();
  try {
    stockView.forecast = await deskApi('stock/forecast/');
    stockView.error = '';
  } catch (e) {
    stockView.error = e.message;
  } finally {
    stockView.loadingForecast = false;
    stockRefresh();
  }
}

function stockReload() {
  loadStock();
  loadStockForecast();
}

// ------------------------------------------------------------------------------------------------
// Aides

const stockName = (row) => row.name + (row.unit ? ` (${row.unit})` : '');

// Barre quantite / minimum, couleurs du telephone (requirementRow) : rouge vide, orange sous le minimum ou 0/0
function stockBar(present, required) {
  const ratio = required > 0 ? Math.min(1, present / required) : 1;
  const empty = present <= 0 && required > 0;
  const none = present <= 0 && required <= 0;
  const color = empty ? 'var(--red)' : (none || present < required) ? 'var(--orange)' : 'var(--green)';
  return el('div', { class: 'bar desk-st-bar' },
    el('i', { style: `width:${empty ? 100 : ratio * 100}%;background:${color}` }),
    el('span', { style: empty ? 'color:#fff' : '' }, required > 0 ? `${present} / ${required}` : `${present} / 0`));
}

// Ordre d'attention (stock_order du poste) : sous le minimum, puis bientot sous le minimum ou vide, puis 0/0,
// puis complets, puis x/0 tout en bas
function stockOrderKey(present, required, soon = 0) {
  if (required > 0 && present < required) return present / required;
  const left = present - soon;
  if (required > 0 ? left < required : present > 0 && left <= 0) return 1 + (required > 0 ? left / required : 0);
  if (required <= 0) return present <= 0 ? 2 : Infinity;
  return 2 + present / required;
}

const stockFresh = (row) => row.stock_fresh + (stockView.includeLots ? row.lots_fresh : 0);

function scannedTypes() {
  const types = new Set();
  for (const entry of deskScans) if (entry.scan.kind === 'item' && entry.scan.type) types.add(entry.scan.type);
  return types;
}

// Filtre de la barre : onglets sans tableau (les tableaux filtrent eux-memes, champ en tete du tableau)
const stockFilterShown = () => ['minimums', 'transferts'].includes(stockView.tab);

const normalizeStock = (value) => String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function stockMatches(row) {
  if (stockView.scannedOnly && !scannedTypes().has(row.type)) return false;
  if (!stockFilterShown()) return true; // les tableaux ont leur propre filtre
  const words = normalizeStock(stockView.filter).split(/\s+/).filter(Boolean);
  const text = normalizeStock(`${row.name} ${row.type}`);
  return words.every((word) => text.includes(word));
}

function forecastPoint(row) {
  const points = row.points || [];
  return points[Math.max(0, Math.min(STOCK_HORIZONS[stockView.horizon][0], points.length - 1))] || {};
}

function projected(row) {
  const at = forecastPoint(row);
  if (stockView.withConsumption) return (at.stock || 0) + (stockView.includeLots ? at.lots || 0 : 0);
  return (at.stock_static || 0) + (stockView.includeLots ? at.lots_static || 0 : 0);
}

const rateShown = (value) => (value ? rateText(value) : '0');

// ------------------------------------------------------------------------------------------------
// Ecran

function parseStockRest(rest) {
  const parts = String(rest || '').split('/').filter(Boolean);
  const tab = STOCK_TABS.some(([id]) => id && id === parts[0]) ? parts.shift() : '';
  return { tab, sub: parts };
}

function renderStockScreen(root, rest) {
  const route = parseStockRest(rest);
  stockView.root = root;
  stockView.tab = route.tab;
  stockView.rest = rest;
  stockView.table = null;
  stockView.split = null;
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Stock' },
    ...STOCK_TABS.map(([id, label]) => el('button', { type: 'button', role: 'tab', class: id === route.tab ? 'active' : '',
      'aria-selected': String(id === route.tab), onclick: () => deskGo(id ? `stock/${id}` : 'stock') }, stockTabLabel(id, label))));
  const bar = el('div', { class: 'desk-st-bar-row', id: 'stock-bar' });
  const body = el('div', { class: 'desk-st-body', id: 'stock-body' });
  root.append(el('div', { class: 'desk-st' }, tabs, bar, body));
  renderStockBar();
  renderStockBody();
  if (route.tab === 'verif') return; // la vérif ne lit pas les chiffres du stock
  if (route.tab === 'compter') { loadStockCount(); return; }
  if (!stockView.stock || route.tab === '') loadStock();
  if (!stockView.forecast || route.tab !== '') loadStockForecast();
}

function stockTabLabel(id, label) {
  const forecast = stockView.forecast;
  if (id === 'commandes' && forecast) return `${label} (${(forecast.types || []).filter((row) => row.order).length})`;
  if (id === 'transferts' && forecast) return `${label} (${(forecast.transfers || []).length})`;
  if (id === 'minimums' && forecast && forecast.min_advice && forecast.min_advice.low) return `${label} (${forecast.min_advice.low})`;
  if (id === 'verif' && stockView.verif.items.length) return `${label} (${stockView.verif.items.length})`;
  return label;
}

function updateStockScreen(rest) {
  const route = parseStockRest(rest);
  if (!stockView.root || !stockView.root.isConnected || route.tab !== stockView.tab) return false;
  stockView.rest = rest;
  if (route.tab === 'projection' && stockView.split) {
    if (stockView.table) stockView.table.select(route.sub[0] ? [route.sub[0]] : []);
    showProjectionDetail();
    return true;
  }
  renderStockBody();
  return true;
}

// Redessine le corps de l'onglet ouvert (apres un chargement ou une action), onglets compris
function stockRefresh() {
  if (!stockView.root || !stockView.root.isConnected || !deskCurrent || deskCurrent.id !== 'stock') return;
  const tabs = stockView.root.querySelectorAll('.desk-tabs button');
  STOCK_TABS.forEach(([id, label], index) => { if (tabs[index]) tabs[index].textContent = stockTabLabel(id, label); });
  renderStockBar();
  renderStockBody();
}

function renderStockBar() {
  const bar = stockView.root && stockView.root.querySelector('#stock-bar');
  if (!bar) return;
  if (stockView.tab === 'verif' || stockView.tab === 'compter') { bar.replaceChildren(); return; }
  const loading = stockView.loadingStock || stockView.loadingForecast;
  const check = (key, label, title = '') => {
    const input = el('input', { type: 'checkbox', onchange: (event) => { stockView[key] = event.target.checked; keepStockFilters(); renderStockBody(); } });
    input.checked = !!stockView[key];
    return el('label', { class: 'check', title }, input, label);
  };
  let filter = bar.querySelector('input[type=search]');
  if (!stockFilterShown()) filter = '';
  else if (!filter) {
    filter = el('input', { type: 'search', class: 'desk-filter', placeholder: 'Filtrer (nom ou code du type)…', 'aria-label': 'Filtrer',
      autocomplete: 'off', spellcheck: 'false', value: stockView.filter });
    filter.addEventListener('input', () => { stockView.filter = filter.value; renderStockBody(); });
  }
  const scanned = scannedTypes().size;
  bar.replaceChildren(
    el('button', { type: 'button', class: 'secondary', onclick: stockReload }, icon('refresh'), loading ? 'Chargement…' : 'Actualiser'),
    filter,
    check('onlyLow', 'Sous le minimum uniquement'),
    check('includeLots', 'Compter les lots', 'Par défaut seul le stock est compté : items hors lots et items rangés dans un '
      + 'rangement du stock (armoire, tiroir). Cochée : les items des lots aussi.'),
    scanned ? check('scannedOnly', `Types scannés (${scanned})`, 'Seulement les types des items des derniers scans') : '',
    stockView.error ? el('span', { class: 'pin-error' }, stockView.error) : '');
}

function renderStockBody() {
  const body = stockView.root && stockView.root.querySelector('#stock-body');
  if (!body) return;
  const tab = stockView.tab;
  if (tab === 'projection') { renderProjection(body); return; }
  stockView.split = null;
  stockView.table = null;
  if (tab === 'commandes') body.replaceChildren(...stockOrdersParts());
  else if (tab === 'transferts') body.replaceChildren(...stockTransfersParts());
  else if (tab === 'minimums') body.replaceChildren(...stockMinimumsParts());
  else if (tab === 'verif') body.replaceChildren(...stockVerifParts());
  else if (tab === 'compter') body.replaceChildren(...stockCountParts());
  else renderCurrentStock(body);
}

// ------------------------------------------------------------------------------------------------
// État du stock aujourd'hui

function renderCurrentStock(body) {
  const rows = stockView.stock;
  if (!rows) {
    body.replaceChildren(el('p', { class: 'desk-empty' }, stockView.loadingStock ? 'Chargement…' : 'État du stock indisponible.'));
    return;
  }
  const order = (row) => stockOrderKey(stockFresh(row), row.min_quantity,
    row.stock_expiring_soon + (stockView.includeLots ? row.lots_expiring_soon : 0));
  const scanned = scannedTypes();
  const shown = [];
  const zero = [];
  for (const row of [...rows].sort((a, b) => order(a) - order(b))) {
    if (!stockMatches(row)) continue;
    const quantity = stockFresh(row);
    if (stockView.onlyLow && quantity >= row.min_quantity && (quantity > 0 || row.min_quantity === 0)) continue;
    // types sans minimum attendu replies en bas, sauf pendant une recherche ou un type scanne
    (row.min_quantity <= 0 && !stockView.scannedOnly && !scanned.has(row.type) ? zero : shown).push(row);
  }
  const visible = stockView.zeroOpen ? [...shown, ...zero] : shown;
  const table = deskTable({
    columns: [
      { key: 'name', label: 'Type', width: '15em', value: stockName, render: (row) => [scanned.has(row.type) ? el('span', { class: 'desk-st-scan', title: 'Items de ce type dans les derniers scans' }, '● ') : '',
        el('b', {}, stockName(row)), el('div', { class: 'hint mono' }, row.type)] },
      { key: 'quantity', label: stockView.includeLots ? 'Stock + lots / minimum' : 'Quantité / minimum', sort: 'number',
        value: (row) => order(row), render: (row) => stockBar(stockFresh(row), row.min_quantity) },
      { key: 'lots_fresh', label: 'Dans les lots', sort: 'number', align: 'right', width: '7em' },
      { key: 'expired', label: 'Périmés', sort: 'number', align: 'right', width: '6em', value: (row) => row.stock_expired + row.lots_expired,
        render: (row) => stockCount(row.stock_expired + row.lots_expired, 'bad') },
      { key: 'expiring_soon', label: 'Bientôt périmés', sort: 'number', align: 'right', width: '8em', render: (row) => stockCount(row.expiring_soon, 'warn') },
      { key: 'missing', label: 'Disparus', sort: 'number', align: 'right', width: '6em' },
      { key: 'out', label: 'Sortis / hors lot', sort: 'number', align: 'right', width: '9em',
        render: (row) => [el('span', { title: 'Sortis du stock sans lot : comptés utilisés s\'ils ne reviennent pas à une vérif.' }, String(row.out)),
          row.loose ? el('span', { class: 'warn-text', title: 'Non consommables retirés de leur lot, pas encore remis en stock.' }, ` +${row.loose} hors lot`) : ''] },
    ],
    rows: visible,
    rowId: (row) => row.type,
    empty: 'Aucun type ne correspond.',
    placeholder: 'Filtrer le tableau…',
    multi: false,
    onOpen: (row) => deskGo(`stock/projection/${row.type}`),
  });
  stockView.table = table;
  const parts = [el('p', { class: 'hint desk-st-intro' }, 'Stock non périmé / minimum, les plus critiques en premier (items hors '
    + 'lots et rangements du stock ; « Compter les lots » ajoute les lots). Double-clic ou Entrée : projection du type.'), table.node];
  if (zero.length) {
    parts.push(el('button', { type: 'button', class: 'upcoming-toggle desk-st-fold', 'aria-expanded': String(stockView.zeroOpen),
      onclick: () => { stockView.zeroOpen = !stockView.zeroOpen; renderStockBody(); } },
    el('span', { class: 'fold-box' }, stockView.zeroOpen ? '−' : '+'), `${pl(zero.length, 'Type', 'Types')} sans minimum attendu (${zero.length})`));
  }
  body.replaceChildren(el('div', { class: 'desk-st-page' }, ...parts));
}

const stockCount = (value, level) => (value ? el('span', { class: level === 'bad' ? 'help-bad' : 'warn-text' }, String(value)) : '0');

// ------------------------------------------------------------------------------------------------
// Projection : stock a l'horizon, graphes de tout le stock ou du type choisi

function projectionRows() {
  const forecast = stockView.forecast;
  const rows = ((forecast && forecast.types) || []).filter((row) => {
    if (!stockMatches(row)) return false;
    return !(stockView.onlyLow && projected(row) >= row.min_quantity && projected(row) > 0 && !row.below_min);
  });
  return rows.sort((a, b) => {
    if (!!a.below_min !== !!b.below_min) return a.below_min ? -1 : 1;
    if (a.below_min) return a.below_min < b.below_min ? -1 : 1;
    return stockOrderKey(projected(a), a.min_quantity) - stockOrderKey(projected(b), b.min_quantity);
  });
}

function renderProjection(body) {
  const forecast = stockView.forecast;
  if (!forecast || !forecast.types) {
    stockView.split = null;
    body.replaceChildren(el('p', { class: 'desk-empty' }, stockView.loadingForecast ? 'Chargement des prévisions…' : 'Prévisions non chargées.'));
    return;
  }
  const first = forecast.types[0];
  const horizon = el('div', { class: 'desk-st-tools' },
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'Horizon' },
      ...STOCK_HORIZONS.map(([, label], index) => el('button', { type: 'button', class: index === stockView.horizon ? 'active' : '',
        onclick: () => { stockView.horizon = index; keepStockFilters(); renderStockBody(); } }, label))),
    first ? el('span', { class: 'hint' }, `→ ${fmtDate(forecastPoint(first).date)}`) : '',
    (() => {
      const input = el('input', { type: 'checkbox', onchange: (event) => { stockView.withConsumption = event.target.checked; keepStockFilters(); renderStockBody(); } });
      input.checked = stockView.withConsumption;
      return el('label', { class: 'check', title: 'Avec consommation : chaque lieu utilise ses items les plus anciens en premier, au '
        + 'rythme mesuré sur l\'historique. Sans : seuls les items encore valides à la date. Les items manqués à la dernière '
        + 'vérif ne comptent pas ; ils reviennent s\'ils sont retrouvés.' }, input, 'Avec consommation');
    })(),
    el('span', { class: 'hint' }, `(historique : ${forecast.history_days} j)`));
  const rows = projectionRows();
  const picked = parseStockRest(stockView.rest).sub[0] || '';
  const zeroFold = (row) => row.min_quantity <= 0 && !row.below_min && !row.order && row.type !== picked;
  const shown = rows.filter((row) => !zeroFold(row));
  const zero = rows.filter(zeroFold);
  const valid = `Valide au ${first ? fmtDate(forecastPoint(first).date) : ''} / minimum`;
  const table = deskTable({
    columns: [
      { key: 'name', label: 'Type', width: '13em', value: stockName, render: (row) => [el('b', {}, stockName(row)), el('div', { class: 'hint mono' }, row.type)] },
      { key: 'valid', label: valid, sort: 'number', value: (row) => stockOrderKey(projected(row), row.min_quantity),
        render: (row) => stockBar(projected(row), row.min_quantity) },
      { key: 'expiring', label: 'Périment', sort: 'number', align: 'right', width: '6em', value: (row) => forecastPoint(row).expiring || 0,
        render: (row) => stockCount(forecastPoint(row).expiring || 0, 'warn') },
      { key: 'lost', label: 'Perdus', sort: 'number', align: 'right', width: '5em', value: (row) => forecastPoint(row).lost || 0,
        render: (row) => stockCount(forecastPoint(row).lost || 0, 'bad') },
      { key: 'per_month', label: 'Conso / mois', sort: 'number', align: 'right', width: '7em', render: (row) => rateShown(row.per_month) },
      { key: 'below_min', label: 'Sous le min.', sort: 'date', width: '7.5em',
        render: (row) => (row.below_min ? el('span', { class: 'warn-text' }, fmtDate(row.below_min)) : el('span', { class: 'ok-text' }, 'non')) },
    ],
    rows: stockView.zeroOpen ? [...shown, ...zero] : shown,
    rowId: (row) => row.type,
    empty: 'Aucun type ne correspond.',
    placeholder: 'Filtrer le tableau…',
    multi: false,
    // « ← Tout le stock » ou Echap : retour au graphe de tout le stock
    onSelect: (selected, row) => {
      const type = selected.length ? selected[0].type : '';
      const current = parseStockRest(stockView.rest).sub[0] || '';
      if (type === current) return;
      deskGo(type ? `stock/projection/${type}` : 'stock/projection', { replace: true });
    },
  });
  stockView.table = table;
  const list = [horizon, table.node];
  if (zero.length) {
    list.push(el('button', { type: 'button', class: 'upcoming-toggle desk-st-fold', 'aria-expanded': String(stockView.zeroOpen),
      onclick: () => { stockView.zeroOpen = !stockView.zeroOpen; renderStockBody(); } },
    el('span', { class: 'fold-box' }, stockView.zeroOpen ? '−' : '+'), `${pl(zero.length, 'Type', 'Types')} sans minimum attendu (${zero.length})`));
  }
  const split = deskSplit({ list: el('div', { class: 'desk-st-list' }, ...list), id: 'stock-projection' });
  stockView.split = split;
  body.replaceChildren(split.node);
  if (picked) table.select([picked]);
  showProjectionDetail(rows);
}

function showProjectionDetail(rows = null) {
  const split = stockView.split;
  const forecast = stockView.forecast;
  if (!split || !forecast) return;
  const picked = parseStockRest(stockView.rest).sub[0] || '';
  const type = picked ? (forecast.types || []).find((row) => row.type === picked) : null;
  if (type) { split.showFiche(...projectionTypeParts(type)); return; }
  split.showFiche(...projectionAllParts(rows || projectionRows()));
}

// Aucun type choisi : peremptions de tous les types affiches (filtre et case « sous le minimum » compris)
function projectionAllParts(rows) {
  const expired = rows.reduce((sum, row) => sum + (row.expired_now || 0), 0);
  const below = rows.filter((row) => row.below_min).length;
  const orders = rows.filter((row) => row.order).length;
  return [deskFicheHead('Tout le stock', `${nb(rows.length, 'type')} · choisissez une ligne pour le détail d'un type`),
    expired ? el('p', { class: 'help-bad' }, `${nb(expired, 'périmé')} aujourd'hui (stock et lots)`) : '',
    below ? el('p', { class: 'warn-text' }, `${nb(below, 'type')} sous le minimum d'ici ${stockView.forecast.months} mois`) : '',
    orders ? el('p', { class: 'warn-text' }, `${nb(orders, 'type')} à commander `,
      el('button', { type: 'button', class: 'text-link', onclick: () => deskGo('stock/commandes') }, 'Commandes ›')) : '',
    rows.length ? expiryChart(rows) : el('p', { class: 'desk-empty' }, 'Aucun type affiché.')];
}

function projectionTypeParts(row) {
  const order = row.order;
  const parts = [deskFicheHead(stockName(row), `${row.type} · conso ${rateShown(row.per_month)} / mois`
    + (row.unconfirmed ? ` · ${row.unconfirmed} non ${pl(row.unconfirmed, 'confirmé')} (manqués à la dernière vérif)` : ''),
  el('button', { type: 'button', class: 'secondary', onclick: () => deskGo('stock/projection', { replace: true }) }, '← Tout le stock'),
  deskHas('item-types') ? el('button', { type: 'button', class: 'secondary', onclick: () => deskGo(`item-types/${row.type}`) }, 'Type d\'item ›') : '')];
  if (order) {
    parts.push(el('p', { class: order.urgent ? 'help-bad' : 'warn-text' }, `Commander ${order.quantity}`
      + `${order.subtype_name ? ' × ' + order.subtype_name : ''} avant le ${fmtDate(order.before)}`
      + (order.below_min ? ` (sous le minimum le ${fmtDate(order.below_min)})` : '')));
  }
  if (row.expired_now) parts.push(el('p', { class: 'help-bad' }, `${nb(row.expired_now, 'périmé')} aujourd'hui (stock et lots)`));
  parts.push(el('h4', {}, 'Stock prévu'), forecastStockChart(row, STOCK_HORIZONS[stockView.horizon][0]));
  if (stockView.includeLots) parts.push(el('p', { class: 'hint' }, 'Le graphe compte le stock seul (sans les lots), comme sur le téléphone.'));
  parts.push(el('h4', {}, 'Péremptions par mois'), expiryChart([row]));
  const batches = row.batches || [];
  parts.push(el('h4', {}, 'Dates de péremption et emplacements'));
  parts.push(batches.length ? el('table', { class: 'desk-table desk-st-small' },
    el('thead', {}, el('tr', {}, ...['Péremption', 'Où', 'Items', 'Utilisés', 'Perdus'].map((name) => el('th', {}, name)))),
    el('tbody', {}, ...batches.map((batch) => el('tr', {},
      el('td', {}, batch.peremption ? fmtDate(batch.peremption) : 'aucune'),
      el('td', {}, batch.path, batch.sealed ? el('span', { class: 'hint' }, ' (scellé)') : ''),
      el('td', { class: 'right' }, String(batch.count)),
      el('td', { class: 'right' }, String(batch.used)),
      el('td', { class: 'right' }, stockCount(batch.lost, 'bad')))))) : el('p', { class: 'hint' }, 'Aucun item.'));
  parts.push(el('h4', {}, 'Consommation par lot'));
  parts.push(el('ul', { class: 'desk-st-consumption' },
    el('li', {}, `Stock (sorties directes) : ${rateShown(row.stock_per_month)} / mois`),
    ...(row.lots_consumption || []).map((lot) => el('li', {}, `${lot.path} : ${rateShown(lot.per_month)} / mois`,
      lot.id ? [' ', el('button', { type: 'button', class: 'text-link', onclick: () => openDeskLot(lot.id) }, 'Afficher ›')] : ''))));
  return parts;
}

// ------------------------------------------------------------------------------------------------
// Commandes a passer (previsions)

function orderText(row) {
  const order = row.order;
  return order.subtype_name ? `${order.quantity} × ${order.subtype_name}` : String(order.quantity);
}

function stockOrdersParts() {
  const forecast = stockView.forecast;
  if (!forecast || !forecast.types) return [el('p', { class: 'desk-empty' }, stockView.loadingForecast ? 'Chargement des prévisions…' : 'Prévisions non chargées.')];
  const rows = forecast.types.filter((row) => row.order && stockMatches(row))
    .sort((a, b) => (a.order.before < b.order.before ? -1 : a.order.before > b.order.before ? 1 : 0));
  const copy = async () => {
    const text = rows.map((row) => `${row.name} : ${orderText(row)} (avant le ${fmtDate(row.order.before)})`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('Liste des commandes copiée.');
    } catch (e) {
      toast('Copie refusée par le navigateur.', true);
    }
  };
  const table = deskTable({
    columns: [
      { key: 'name', label: 'Type', value: stockName },
      { key: 'order', label: 'À commander', sort: false, render: (row) => [orderText(row),
        row.pack_size > 1 && !row.is_group ? el('span', { class: 'hint' }, ` (${nb(Math.floor(row.order.quantity / row.pack_size), 'paquet')})`) : ''] },
      { key: 'before', label: 'Avant le', sort: 'date', width: '7.5em', value: (row) => row.order.before,
        render: (row) => el('span', { class: row.order.urgent ? 'help-bad' : 'warn-text' }, fmtDate(row.order.before)) },
      { key: 'below', label: 'Sous le minimum le', sort: 'date', width: '10em', value: (row) => row.order.below_min || '',
        render: (row) => (row.order.below_min ? fmtDate(row.order.below_min) : '–') },
      { key: 'stock', label: 'Stock / minimum', sort: false, width: '8em', render: (row) => `${row.stock_now} / ${row.min_quantity}` },
      { key: 'per_month', label: 'Conso / mois', sort: 'number', align: 'right', width: '7em', render: (row) => rateShown(row.per_month) },
    ],
    rows,
    rowId: (row) => row.type,
    rowClass: (row) => (row.order.urgent ? 'bad' : ''),
    empty: 'Rien à commander.',
    multi: false,
    onOpen: (row) => deskGo(`stock/projection/${row.type}`),
  });
  return [el('div', { class: 'desk-st-page' },
    el('div', { class: 'desk-st-tools' },
      el('p', { class: 'hint' }, `Types qui passeront sous leur minimum dans les ${forecast.months} mois. Délai de livraison : `
        + `${forecast.lead_days} j (Réglages). Double-clic : projection du type. La case « Commandé » est dans TECH › À faire.`),
      rows.length ? el('button', { type: 'button', class: 'secondary', onclick: copy }, icon('copy'), 'Copier la liste') : '',
      el('button', { type: 'button', class: 'secondary', title: 'Formulaire de l\'écran Commandes : « + Types scannés » y ajoute les types des derniers scans.',
        onclick: () => deskGo('commandes/nouvelle') }, 'Nouvelle commande fournisseur'),
      el('button', { type: 'button', class: 'text-link', onclick: () => deskGo('commandes') }, 'Commandes fournisseurs ›')),
    table.node)];
}

// ------------------------------------------------------------------------------------------------
// Echanges entre lots : items qui periment sans servir la ou ils sont

function stockTransfersParts() {
  const forecast = stockView.forecast;
  if (!forecast) return [el('p', { class: 'desk-empty' }, stockView.loadingForecast ? 'Chargement des prévisions…' : 'Prévisions non chargées.')];
  const groups = forecast.transfers || [];
  const parts = [el('p', { class: 'hint' }, 'Items qui périmeraient sans servir là où ils sont. On les met là où ils seront '
    + 'utilisés avant leur date, et on reprend au même endroit un plus récent pour garder le lot complet. Les déplacements '
    + 'se font comme d\'habitude (scan puis « Ajouter au lot ») ; un échange fait disparaît de la liste.')];
  if (!groups.length) parts.push(el('div', { class: 'desk-alert ok' }, '✔ Aucun échange à faire.'));
  for (const group of groups) {
    const source = group.source;
    parts.push(el('section', { class: 'desk-st-card' + (source.sealed ? ' bad' : ' warn') },
      el('header', {}, el('b', {}, source.path),
        el('span', { class: source.sealed ? 'help-bad' : 'warn-text' }, source.sealed
          ? ` · scellé, ouvrir avant le ${fmtDate(group.before)}` : ` · à faire avant le ${fmtDate(group.before)}`),
        source.id ? el('button', { type: 'button', class: 'text-link', onclick: () => openDeskLot(source.id) }, 'Afficher le lot ›') : ''),
      ...group.moves.map((move) => el('div', { class: 'desk-st-move' },
        el('ol', {}, ...move.steps.map((step) => el('li', {}, step))),
        el('p', { class: 'hint' }, move.reason),
        el('details', {}, el('summary', {}, 'Items concernés'),
          el('p', { class: 'hint' }, 'À sortir : ', move.take.join(', ') || '–'),
          el('p', { class: 'hint' }, 'À reprendre : ', move.back.join(', ') || '–'))))));
  }
  return [el('div', { class: 'desk-st-page' }, ...parts)];
}

// ------------------------------------------------------------------------------------------------
// Minimums recommandes (min_advice.py) : trop bas et trop hauts d'abord, adaptes et ignores replies

const STOCK_MIN_STATUS = { low: ['red', 'À relever'], high: ['orange', 'À baisser'], ok: ['green', 'Adapté'], ignored: ['gray', 'Ignoré'] };

async function stockMinAction(x, action, value = null) {
  try {
    const advice = await deskApi('min-advice/', { type: x.type, action, value });
    if (stockView.forecast) stockView.forecast.min_advice = advice;
    toast(action === 'ignore' ? `${x.name} : recommandation ignorée, le minimum reste ${x.current}.`
      : action === 'unignore' ? `${x.name} : recommandation de nouveau proposée.`
        : `${x.name} : minimum en stock mis à ${action === 'apply' ? x.recommended : value}${x.unit ? ' ' + x.unit : ''}.`);
    feedback.good();
    delete stockView.minOther[x.type];
    loadStock();
  } catch (e) {
    toast(`Minimum : ${e.message}`, true);
  } finally {
    stockRefresh();
  }
}

function stockMinRow(x) {
  const unit = x.unit ? ' ' + x.unit : '';
  const [tag, label] = STOCK_MIN_STATUS[x.status] || STOCK_MIN_STATUS.ok;
  const buttons = [];
  if (x.status === 'ignored') {
    buttons.push(el('button', { type: 'button', class: 'secondary', onclick: () => stockMinAction(x, 'unignore') }, 'Ne plus ignorer'));
  } else if (x.recommended !== x.current) {
    buttons.push(el('button', { type: 'button', class: 'primary', onclick: () => stockMinAction(x, 'apply') }, `Mettre à ${x.recommended}${unit}`));
  }
  if (x.direction && x.status !== 'ignored') {
    buttons.push(el('button', { type: 'button', class: 'secondary', onclick: () => stockMinAction(x, 'ignore') }, 'Ignorer la valeur recommandée'));
  }
  // « Autre valeur » : champ sur place (pas de fenetre)
  if (stockView.minOther[x.type] !== undefined) {
    const input = el('input', { type: 'number', min: '0', step: '1', value: String(stockView.minOther[x.type]), class: 'desk-tc-qty', 'aria-label': 'Minimum en stock' });
    const save = () => {
      const value = parseInt(input.value, 10);
      if (!(value >= 0)) { toast('Nombre invalide.', true); return; }
      stockMinAction(x, 'set', value);
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); save(); }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); delete stockView.minOther[x.type]; renderStockBody(); }
    });
    setTimeout(() => input.isConnected && input.focus(), 0);
    buttons.push(el('span', { class: 'desk-st-other' }, input, unit,
      el('button', { type: 'button', class: 'primary', onclick: save }, 'Enregistrer'),
      el('button', { type: 'button', class: 'text-link', onclick: () => { delete stockView.minOther[x.type]; renderStockBody(); } }, 'Annuler')));
  } else {
    buttons.push(el('button', { type: 'button', class: 'text-link', onclick: () => { stockView.minOther[x.type] = x.current; renderStockBody(); } }, 'Autre valeur'));
  }
  const open = !!stockView.minOpen[x.type];
  return el('section', { class: 'desk-st-card' + (x.status === 'low' ? ' warn' : '') },
    el('header', {}, el('b', {}, x.action || x.name), el('span', { class: 'tag ' + tag }, label)),
    x.action ? el('div', { class: 'hint' }, x.name) : '',
    el('div', {}, `Minimum actuel ${x.current}${unit} · recommandé `, el('b', {}, `${x.recommended}${unit}`)),
    el('p', { class: 'hint' }, x.advice || x.summary),
    el('div', { class: 'desk-tc-actions' }, ...buttons),
    el('button', { type: 'button', class: 'text-link', 'aria-expanded': String(open),
      onclick: () => { stockView.minOpen[x.type] = !open; renderStockBody(); } }, open ? 'Masquer' : 'Pourquoi ce minimum ? ›'),
    open ? el('div', { class: 'desk-st-why' },
      el('ul', { class: 'order-why min-why' }, ...(x.reasons || []).map((reason) => el('li', { class: reason.decides ? '' : 'hint' },
        el('b', {}, `${reason.label} : ${String(reason.value).replace('.', ',')}${unit}. `), reason.text))),
      el('p', { class: 'hint' }, 'Minimum = retard de livraison + aléas + marge de secours (3 mois de consommation), jamais '
        + 'moins que de quoi refaire le lot qui en contient le plus.')) : '');
}

function stockMinimumsParts() {
  const advice = stockView.forecast && stockView.forecast.min_advice;
  if (!advice || !advice.types) return [el('p', { class: 'desk-empty' }, stockView.loadingForecast ? 'Chargement des prévisions…' : 'Prévisions non chargées.')];
  const rows = advice.types.filter((row) => row.status !== 'none' && stockMatches(row));
  const rank = { low: 0, high: 1, ok: 2, ignored: 3 };
  rows.sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name, 'fr'));
  const todo = rows.filter((x) => x.status === 'low' || x.status === 'high');
  const parts = [el('p', { class: 'hint' }, 'Le minimum en stock qui évite de tomber en rade avant la livraison, avec une marge de '
    + `secours en cas de surcharge opérationnelle (consommation mesurée sur ${nb(advice.weeks, 'semaine')}). Une commande est `
    + 'recommandée quand le stock va passer sous ce minimum.')];
  if (!todo.length) parts.push(el('div', { class: 'desk-alert ok' }, '✔ Tous les minimums sont adaptés à la consommation.'));
  parts.push(el('div', { class: 'desk-st-cards' }, ...todo.map(stockMinRow)));
  for (const [status, label] of [['ok', 'Minimums adaptés'], ['ignored', 'Recommandations ignorées']]) {
    const list = rows.filter((x) => x.status === status);
    if (!list.length) continue;
    const key = `fold-${status}`;
    const open = !!stockView.minOpen[key];
    parts.push(el('button', { type: 'button', class: 'upcoming-toggle desk-st-fold', 'aria-expanded': String(open),
      onclick: () => { stockView.minOpen[key] = !open; renderStockBody(); } },
    el('span', { class: 'fold-box' }, open ? '−' : '+'), `${label} (${list.length})`));
    if (open) parts.push(el('div', { class: 'desk-st-cards' }, ...list.map(stockMinRow)));
  }
  return [el('div', { class: 'desk-st-page' }, ...parts)];
}

// ------------------------------------------------------------------------------------------------
// Vérif de la reserve : les items scannes sont declares en stock (ceux d'un rangement y restent) ; les items en stock
// hors rangement non scannes sont signales. Comme « Vérif du stock » de la pile de scans du poste.

const verif = () => stockView.verif;

async function addVerifItem(iid) {
  const list = verif().items;
  if (list.some((row) => row.iid === iid)) { toast('Déjà dans la vérif.'); return false; }
  const row = { iid, info: null, error: '' };
  list.unshift(row);
  verif().report = null;
  try {
    row.info = await rawApi(`items/${encodeURIComponent(iid)}/`);
  } catch (e) {
    row.error = e.status === 404 ? 'Inconnu du serveur' : e.message;
  }
  stockRefresh();
  return true;
}

function takeScannedItems() {
  const iids = [...new Set(deskScans.filter((entry) => entry.scan.kind === 'item' && entry.scan.id).map((entry) => entry.scan.id))];
  const fresh = iids.filter((iid) => !verif().items.some((row) => row.iid === iid));
  if (!fresh.length) { toast('Aucun nouvel item dans les derniers scans.'); return; }
  fresh.reverse().forEach((iid) => addVerifItem(iid));
  toast(`${nb(fresh.length, 'item')} ${pl(fresh.length, 'ajouté')} à la vérif.`);
}

async function sendStockVerif() {
  const items = verif().items.map((row) => row.iid);
  if (!items.length || verif().sending) return;
  if (!await confirmDialog('Valider la vérif de la réserve ?', `${nb(items.length, 'item scanné', 'items scannés')} : ils sont `
    + 'déclarés en stock (ceux d\'un rangement y restent). Les items en stock hors rangement non scannés seront signalés manquants.',
  'Valider la vérif')) return;
  verif().sending = true;
  stockRefresh();
  try {
    const report = await deskApi('stock/verif/', { items });
    verif().report = { ...report, names: Object.fromEntries(verif().items.map((row) => [row.iid, row.info ? row.info.type_name : ''])) };
    verif().items = [];
    feedback.good();
    toast('Vérif du stock enregistrée.');
    loadStock();
  } catch (e) {
    feedback.bad();
    toast(`Vérif du stock refusée : ${e.message}`, true);
  } finally {
    verif().sending = false;
    stockRefresh();
  }
}

function verifPlace(info) {
  if (!info) return '';
  return info.location_name || (info.in_stock ? 'Stock' : info.status === 'out' ? 'Sorti' : '');
}

function stockVerifParts() {
  const state = verif();
  if (state.report) return [stockVerifReport(state.report)];
  const items = state.items;
  const pending = deskScans.filter((entry) => entry.scan.kind === 'item' && !items.some((row) => row.iid === entry.scan.id)).length;
  const intro = el('div', { class: 'desk-st-verif-intro' },
    el('p', {}, 'Scannez les items de la réserve (téléphone-douchette ou code saisi en haut) : chaque item scanné sur cet '
      + 'écran s\'ajoute à la liste. À la validation, les items scannés sont déclarés en stock (ceux d\'un rangement y '
      + 'restent) et les items en stock hors rangement non scannés sont signalés.'),
    el('p', { class: 'hint' }, 'Pour un tiroir ou une armoire du stock : c\'est la vérif de ce rangement, comme pour un lot '
      + '(fiche du rangement, ou au téléphone). Les paquets fermés se scannent sur leur fiche.'),
    el('div', { class: 'desk-tc-actions' },
      el('button', { type: 'button', class: 'primary', disabled: !items.length || state.sending ? '' : null, onclick: sendStockVerif },
        icon('verif'), state.sending ? 'Envoi…' : `Valider la vérif (${nb(items.length, 'item')})`),
      pending ? el('button', { type: 'button', class: 'secondary', onclick: takeScannedItems }, `Reprendre les derniers scans (${nb(pending, 'item')})`) : '',
      items.length ? el('button', { type: 'button', class: 'text-link', onclick: async () => {
        if (await confirmDialog('Vider la liste ?', 'Les items scannés pour cette vérif sont retirés de la liste (rien n\'est envoyé).', 'Vider')) {
          state.items = [];
          stockRefresh();
        }
      } }, 'Vider la liste') : '',
      phone.status !== 'connected' ? el('button', { type: 'button', class: 'text-link', onclick: () => deskGo('douchette') }, '📱 Connecter le téléphone-douchette ›') : ''));
  const rows = items.map((row) => {
    const info = row.info;
    const expired = info && info.expired;
    const where = verifPlace(info);
    const elsewhere = info && !info.in_stock && where && where !== 'Stock';
    return el('tr', { class: row.error || expired ? 'bad' : elsewhere ? 'warn' : '' },
      el('td', { class: 'mono' }, row.iid),
      el('td', {}, info ? info.type_name : row.error || '…'),
      el('td', {}, info && info.peremption ? `${expired ? 'Périmé le' : ''} ${fmtDate(info.peremption)}`.trim() : '–'),
      el('td', {}, where, elsewhere ? el('span', { class: 'hint' }, ' · sera déclaré en stock') : ''),
      el('td', { class: 'right' }, el('button', { type: 'button', class: 'text-link', title: 'Retirer de la vérif',
        onclick: () => { state.items = state.items.filter((one) => one !== row); stockRefresh(); } }, 'Retirer')));
  });
  return [el('div', { class: 'desk-st-page' }, intro,
    items.length ? el('table', { class: 'desk-table' },
      el('thead', {}, el('tr', {}, ...['iid', 'Type', 'Péremption', 'Où il est', ''].map((name) => el('th', {}, name)))),
      el('tbody', {}, ...rows))
      : el('p', { class: 'desk-empty' }, 'Aucun item scanné pour l\'instant.'))];
}

function stockVerifReport(report) {
  const name = (iid) => (report.names && report.names[iid] ? `${report.names[iid]} · ${iid}` : iid);
  const block = (key, title, level, hint = '') => {
    const list = report[key] || [];
    if (!list.length) return '';
    return el('section', { class: 'desk-st-card ' + level },
      el('header', {}, el('b', {}, `${title} (${list.length})`)),
      hint ? el('p', { class: 'hint' }, hint) : '',
      el('ul', { class: 'desk-st-iids' }, ...list.map((iid) => el('li', {},
        el('button', { type: 'button', class: 'text-link', onclick: () => deskGo(`items/${iid}`) }, name(iid))))));
  };
  return el('div', { class: 'desk-st-page' },
    deskFicheHead('Compte rendu de la vérif du stock', `${nb((report.present || []).length, 'item présent', 'items présents')}`
      + ` · ${nb((report.missing || []).length, 'manquant')}`,
    el('button', { type: 'button', class: 'primary', onclick: () => { verif().report = null; stockRefresh(); } }, 'Nouvelle vérif'),
    el('button', { type: 'button', class: 'secondary', onclick: () => deskGo('stock') }, 'État du stock ›')),
    (report.missing || []).length ? '' : el('div', { class: 'desk-alert ok' }, '✔ Rien ne manque dans le stock hors rangement.'),
    block('missing', 'Manquants', 'bad', 'En stock hors rangement, pas scannés : ils ont manqué une vérif (disparus s\'ils sont périmés ou manqués trop souvent).'),
    block('expired', 'Périmés', 'bad', 'À jeter.'),
    block('unknown', 'Inconnus', 'bad', 'Codes que le serveur ne connaît pas.'),
    block('unusable', 'Inutilisables', 'warn'),
    block('replaced', 'Remplacés', 'warn'),
    block('reactivated', 'Retrouvés', 'ok', 'Notés absents avant : ils ne comptent plus comme utilisés.'),
    block('loose', 'Hors lot', 'warn'),
    block('present', 'Présents', 'ok'));
}

// ------------------------------------------------------------------------------------------------

deskScreen('stock', {
  render: renderStockScreen,
  update: updateStockScreen,
  // item scanne : dans la vérif de la reserve si elle est ouverte, sinon le type choisi dans la projection
  scan: (scan) => {
    if (scan.kind !== 'item' || !scan.id) return false;
    if (stockView.tab === 'verif') {
      if (verif().report) verif().report = null;
      addVerifItem(scan.id);
      return true;
    }
    if (stockView.tab === 'projection') { deskGo(`stock/projection/${scan.type}`, { replace: true }); return true; }
    renderStockBar();
    return false;
  },
  escape: () => {
    if (stockView.tab === 'projection' && parseStockRest(stockView.rest).sub[0]) { deskGo('stock/projection', { replace: true }); return true; }
    return false;
  },
});

deskGotoSources.push(() => STOCK_TABS.map(([id, label]) => ({ label: `📦 ${label}`, hint: 'Stock', run: () => deskGo(id ? `stock/${id}` : 'stock') })));
