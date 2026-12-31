/* QRProtec - bureau : onglet « Compter » de l'ecran Stock (#stock/compter[/<type>,<type>]), le compte du stock des
 * items comptes (sucres, gobelets, piles : sans etiquette par item), comme le compteur du poste
 * (app/src/app/app_scans.cpp, open_stock_count et draw_counter_modal) et « Compter le stock » des Types d'items.
 *
 * Tous les items comptes sur une page, ce qui demande de l'attention en haut (sous le minimum, jamais compte, compte
 * le plus ancien). Valeur proposee : le stock estime depuis le dernier compte (receptions - reassorts des lots).
 * Une ligne touchee (- / + / saisie) ou cochee « compté » part a l'enregistrement ; les autres ne changent pas.
 * Etiquette de comptage du stock (« Combien de … en stock ? », a coller la ou le type est range) : envoyee au poste,
 * qui la rend et l'imprime (deskPrint, kind count).
 * Une etiquette de comptage du stock scannee (telephone-douchette, code saisi) ouvre cet onglet sur ses types, depuis
 * n'importe quel ecran. Memes routes que le telephone : counts/stock/ (gestion, admin).
 */
'use strict';

const countView = {
  rows: null, loading: false, error: '', sending: false,
  values: {}, // type -> { value, touched }
  done: null, // derniere reponse enregistree : [{ type, name, stock_count }]
};

async function loadStockCount() {
  countView.loading = true;
  countView.error = '';
  stockRefresh();
  try {
    countView.rows = await deskApi('counts/stock/', { types: [] });
  } catch (e) {
    countView.error = e.message;
    countView.rows = countView.rows || [];
  } finally {
    countView.loading = false;
    stockRefresh();
  }
}

const countProposed = (row) => (row.stock_estimate ?? row.stock_count ?? 0);
const countValue = (row) => (countView.values[row.type] ? countView.values[row.type].value : countProposed(row));
const countTouched = (row) => !!(countView.values[row.type] && countView.values[row.type].touched);
const countWanted = () => String(parseStockRest(stockView.rest).sub[0] || '').split(',').filter(Boolean);

// Ordre d'attention : sous le minimum (estime), jamais compte, puis le compte le plus ancien
function countOrder(row) {
  const estimate = countProposed(row);
  if (row.min_quantity > 0 && estimate < row.min_quantity) return [0, estimate / row.min_quantity];
  if (!row.stock_counted_at) return [1, 0];
  return [2, new Date(row.stock_counted_at).getTime()];
}

function countHint(row) {
  if (!row.stock_counted_at) return 'Jamais compté.';
  let text = `Dernier compte : ${row.stock_count}, ${fmtDateTime(row.stock_counted_at, { on: true })}`
    + `${row.stock_counted_by ? ` par ${row.stock_counted_by}` : ''}.`;
  if (row.stock_estimate !== null && row.stock_estimate !== undefined && row.stock_estimate !== row.stock_count) {
    text += ` Valeur proposée : le stock estimé depuis (${row.stock_estimate}).`;
  }
  return text;
}

function setCount(row, value, touched = true) {
  countView.values[row.type] = { value: Math.max(0, Math.min(100000, Math.round(Number(value) || 0))), touched };
  countView.done = null;
}

async function saveStockCount() {
  const rows = (countView.rows || []).filter(countTouched);
  if (!rows.length || countView.sending) return;
  countView.sending = true;
  stockRefresh();
  try {
    const saved = await deskApi('counts/stock/', { counts: Object.fromEntries(rows.map((row) => [row.type, countValue(row)])) });
    const low = rows.filter((row) => row.min_quantity > 0 && countValue(row) < row.min_quantity);
    if (low.length) feedback.bad(); else feedback.good();
    toast(`Stock compté : ${saved.map((row) => `${row.stock_count} × ${row.name}`).join(' · ')}`, low.length > 0);
    countView.done = saved;
    for (const row of rows) delete countView.values[row.type];
    await loadStockCount();
    loadStock();
  } catch (e) {
    feedback.bad();
    toast(`Compte refusé : ${e.message}`, true);
  } finally {
    countView.sending = false;
    stockRefresh();
  }
}

async function printCountLabels(rows) {
  if (!rows.length) return;
  try {
    await deskPrint.send({ kind: 'count', types: rows.map((row) => row.type) });
  } catch (e) { toast(e.message, true); }
}

// Ligne d'un type : - [nombre] +, minimum, dernier compte, rangement, etiquette
function stockCountRow(row, wanted, focus) {
  const value = countValue(row);
  const touched = countTouched(row);
  const input = el('input', { type: 'number', class: 'desk-input desk-sc-value', min: '0', max: '100000', step: '1',
    value: String(value), 'aria-label': `Combien de ${row.name} en stock`, 'data-type': row.type });
  const refreshLine = () => {
    const line = input.closest('tr');
    if (!line) return;
    const had = document.activeElement === input;
    const fresh = stockCountRow(row, wanted, false);
    line.replaceWith(fresh);
    if (had) fresh.querySelector('.desk-sc-value').focus();
    paintCountActions();
  };
  input.addEventListener('change', () => { setCount(row, input.value); refreshLine(); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); setCount(row, input.value); refreshLine(); saveStockCount(); }
  });
  const step = (delta, label) => el('button', { type: 'button', class: 'secondary desk-sc-step', 'aria-label': label,
    onclick: () => { setCount(row, countValue(row) + delta); refreshLine(); } }, delta > 0 ? '+' : '−');
  const confirm = el('input', { type: 'checkbox', title: 'Compté : enregistrer cette valeur' });
  confirm.checked = touched;
  confirm.addEventListener('change', () => {
    if (confirm.checked) setCount(row, countValue(row));
    else delete countView.values[row.type];
    refreshLine();
  });
  const low = row.min_quantity > 0 && value < row.min_quantity;
  const scanned = wanted.includes(row.type);
  if (focus) setTimeout(() => { input.focus(); input.select(); });
  return el('tr', { class: [touched ? 'selected' : '', low && !touched ? 'warn' : ''].filter(Boolean).join(' ') },
    el('td', {}, el('b', {}, row.name), scanned ? el('span', { class: 'desk-tag ok' }, 'scanné') : '',
      el('div', { class: 'hint' }, countHint(row))),
    el('td', {}, row.count_storage_name || el('span', { class: 'hint' }, 'Stock')),
    el('td', { class: 'right' }, row.min_quantity > 0 ? String(row.min_quantity) : '–'),
    el('td', {}, el('div', { class: 'desk-sc-counter' }, step(-1, 'Un de moins'), input, step(1, 'Un de plus')),
      row.min_quantity > 0 ? el('div', { class: low ? 'desk-sc-min bad' : 'desk-sc-min ok' },
        low ? `Minimum attendu : ${row.min_quantity} (il en manque ${row.min_quantity - value})` : `Minimum attendu : ${row.min_quantity}`) : ''),
    el('td', { class: 'center' }, el('label', { class: 'desk-check' }, confirm, ' compté')),
    el('td', { class: 'right' }, el('button', { type: 'button', class: 'text-link', title: 'Étiquette « Combien de … en stock ? », imprimée au poste',
      onclick: () => printCountLabels([row]) }, '🏷 Étiquette')));
}

function paintCountActions() {
  const box = stockView.root && stockView.root.querySelector('#stock-count-actions');
  if (!box) return;
  const touched = (countView.rows || []).filter(countTouched);
  box.replaceChildren(
    el('button', { type: 'button', class: 'primary', disabled: !touched.length || countView.sending ? '' : null, onclick: saveStockCount },
      icon('verif'), countView.sending ? 'Envoi…' : touched.length ? `Enregistrer le compte (${nb(touched.length, 'type')})` : 'Enregistrer le compte'),
    touched.length ? el('button', { type: 'button', class: 'text-link', onclick: () => {
      countView.values = {};
      stockRefresh();
    } }, 'Tout remettre') : '',
    el('span', { class: 'desk-sc-spacer' }),
    (countView.rows || []).length ? el('button', { type: 'button', class: 'secondary', onclick: () => printCountLabels(stockCountShown()) },
      `🏷 Étiquettes de comptage (${stockCountShown().length})`) : '',
    el('button', { type: 'button', class: 'secondary', onclick: loadStockCount }, icon('refresh'), countView.loading ? 'Chargement…' : 'Actualiser'));
}

function stockCountShown() {
  const wanted = countWanted();
  return [...(countView.rows || [])].sort((a, b) => {
    const scanned = Number(wanted.includes(b.type)) - Number(wanted.includes(a.type));
    if (scanned) return scanned;
    const [ka, va] = countOrder(a);
    const [kb, vb] = countOrder(b);
    return ka - kb || va - vb || a.name.localeCompare(b.name, 'fr');
  });
}

function stockCountParts() {
  const wanted = countWanted();
  const intro = el('div', { class: 'desk-st-verif-intro' },
    el('p', {}, 'Items comptés (sucres, gobelets, piles) : pas d\'étiquette par item. Comptez tout ce qui est rangé au stock '
      + '(pas dans les lots), saisissez le nombre ou utilisez − / +, puis enregistrez. Seules les lignes touchées ou '
      + 'cochées « compté » sont enregistrées ; l\'écart avec le stock estimé est noté au journal.'),
    el('p', { class: 'hint' }, 'Valeur proposée : le stock estimé depuis le dernier compte (réceptions moins les réassorts des '
      + 'lots). Une étiquette de comptage du stock scannée ouvre cet onglet sur son type. Une livraison se note dans ',
    el('button', { type: 'button', class: 'text-link', style: 'padding: 0', onclick: () => deskGo('reception') }, 'Réception'), '.'));
  const parts = [intro, el('div', { class: 'desk-tc-actions', id: 'stock-count-actions' })];
  if (countView.error) parts.push(el('div', { class: 'desk-alert bad' }, countView.error));
  const missing = wanted.filter((type) => countView.rows && !countView.rows.some((row) => row.type === type));
  if (missing.length) parts.push(el('div', { class: 'desk-alert bad' }, `Item compté inconnu ou archivé : ${missing.join(', ')}.`));
  const rows = stockCountShown();
  if (!countView.rows) parts.push(el('p', { class: 'desk-empty' }, 'Chargement…'));
  else if (!rows.length) {
    parts.push(el('p', { class: 'desk-empty' }, countView.rows.length ? 'Aucun type scanné parmi les items comptés.'
      : 'Aucun item compté : un type sans étiquette devient compté dans sa fiche (Types d\'items, « Item compté »).'));
  } else {
    const first = rows.find((row) => wanted.includes(row.type));
    parts.push(el('table', { class: 'desk-table desk-sc-table' },
      el('thead', {}, el('tr', {}, ...['Type', 'Rangé dans', 'Minimum', 'En stock', '', ''].map((name) => el('th', {}, name)))),
      el('tbody', {}, ...rows.map((row) => stockCountRow(row, wanted, row === first)))));
  }
  parts.push(deskPrint.panel());
  setTimeout(paintCountActions);
  return [el('div', { class: 'desk-st-page' }, ...parts)];
}

// Etiquette de comptage du stock scannee (sans lot) : cet onglet sur ses types, depuis n'importe quel ecran
deskScanFallbacks.push((scan) => {
  if (scan.kind !== 'count' || scan.lot || !(scan.types || []).length) return false;
  if (!['gestion', 'admin'].includes(state.user && state.user.role)) return false;
  deskGo(`stock/compter/${scan.types.join(',')}`, { replace: !!(deskCurrent && deskCurrent.id === 'stock' && stockView.tab === 'compter') });
  return true;
});
