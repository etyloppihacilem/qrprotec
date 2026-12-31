/* QRProtec - bureau : ecran Impression (gestion et admin), la fenetre « Impressions et consommables » du poste
 * (app/src/ui/windows/print_counts_window.cpp) et ses files d'impression en attente.
 *
 * Quatre onglets, chacun son adresse :
 *   #impression                     Impressions (GET print-counts/?year=) : etiquettes envoyees a l'imprimante, par mois
 *                                   et par categorie, total de l'annee, perdues en plus, moyenne par mois.
 *   #impression/consommables        Consommables (GET/PATCH consumables/) : stock estime par categorie (ce qui est a
 *                                   commander en tete), seuil de l'alerte « Commander », categorie des etiquettes
 *                                   d'items, reception ou inventaire, etiquettes perdues (noter, annuler), derniers
 *                                   mouvements (annuler).
 *   #impression/references[/<id>]   References (bobines, rubans) : liste a gauche, fiche a droite (nouvelle : /nouvelle).
 *   #impression/files               Files du poste (label-prints/queues/) : une par personne qui a demande, lancer ou
 *                                   annuler a distance.
 * Restent au poste, propres a la machine : le rouleau en place (choisi a la fenetre « Changez de rouleau ») et le QR
 * d'un rouleau, et « Reprendre un type d'etiquette » (types lus dans les modeles .qr du poste) : au bureau, la
 * categorie d'une perte se choisit parmi les references et les categories deja imprimees.
 */
'use strict';

const IM_TABS = [['', 'Impressions'], ['consommables', 'Consommables'], ['references', 'Références'], ['files', 'Files du poste']];
const IM_MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

const imView = {
  tab: '', target: '', root: null, split: null,
  counts: null, year: 0, consumables: null, queues: null, error: '', busy: false,
  move: { ref: '', inventory: false, boxes: 0, rolls: 0, loose: 0 },
  loss: { pool: '', count: 1, reason: 'calibration' },
  edit: null, editSaved: '', showArchived: false,
};

function parseImRest(rest) {
  const [first, ...more] = String(rest || '').split('/');
  const tab = IM_TABS.some(([id]) => id && id === first) ? first : '';
  return { tab, target: tab ? more.join('/') : '' };
}

const imThousands = (value) => String(Math.round(value || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const imEuros = (value) => (value == null ? '–' : `${Number(value).toFixed(2).replace('.', ',')} €`);
const imMm = (value) => String(Number(value)).replace('.', ',');
const imShort = (cat) => `${imMm(cat.width_mm)} × ${imMm(cat.height_mm)} mm · ${cat.support === 'transfer' ? 'transfert' : 'direct'}`;

// ------------------------------------------------------------------------------------------------
// Lecture

async function loadImCounts(year) {
  try {
    imView.counts = await deskApi(`print-counts/${year ? `?year=${year}` : ''}`);
    imView.year = imView.counts.year;
    imView.error = '';
  } catch (e) { imView.error = e.message; }
}

async function loadImConsumables() {
  try {
    imView.consumables = await deskApi('consumables/');
    imView.error = '';
  } catch (e) { imView.error = e.message; }
}

async function loadImQueues() {
  try {
    imView.queues = await deskApi('label-prints/queues/', {});
    imView.error = '';
  } catch (e) { imView.error = e.message; }
}

// Ecriture des consommables : la reponse est le nouveau resume (comme au poste)
async function imSend(path, body, message, method = 'POST') {
  if (imView.busy) return false;
  imView.busy = true;
  let ok = false;
  try {
    imView.consumables = method === 'PATCH' ? await deskPatch(path, body) : await deskApi(path, body);
    if (message) toast(message);
    ok = true;
  } catch (e) {
    toast(`Consommables : ${e.message}`, true);
  }
  imView.busy = false;
  renderImScreen();
  return ok;
}

// ------------------------------------------------------------------------------------------------

function renderImScreen() {
  const root = imView.root;
  if (!root) return;
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Impression' },
    ...IM_TABS.map(([id, label]) => el('button', { type: 'button', role: 'tab', class: id === imView.tab ? 'active' : '',
      'aria-selected': String(id === imView.tab), onclick: () => switchImTab(id) }, label)));
  imView.split = null;
  let body;
  if (imView.tab === 'consommables') body = imStockPage();
  else if (imView.tab === 'references') body = imRefsPane();
  else if (imView.tab === 'files') body = imQueuesPage();
  else body = imCountsPage();
  root.replaceChildren(el('div', { class: 'desk-ad' }, tabs, body));
  if (imView.tab === 'references') renderImRefFiche();
}

async function switchImTab(id) {
  if (id === imView.tab) return;
  if (!await leaveImRef()) return;
  deskGo(id ? `impression/${id}` : 'impression');
}

const imRefresh = (load) => el('button', { type: 'button', class: 'secondary', onclick: async () => { await load(); renderImScreen(); } },
  icon('refresh'), 'Actualiser');

// ------------------------------------------------------------------------------------------------
// Impressions : tableau des 12 mois

function imCountsPage() {
  const page = el('div', { class: 'desk-ad-page desk-im-page' });
  const data = imView.counts;
  const year = el('select', { class: 'dl-input desk-im-year', 'aria-label': 'Année' },
    ...((data && data.years.length ? data.years : [new Date().getFullYear()]).map((value) => el('option', { value: String(value) }, String(value)))));
  if (data) year.value = String(data.year);
  year.addEventListener('change', async () => { await loadImCounts(Number(year.value)); renderImScreen(); });
  page.append(el('div', { class: 'desk-list-bar' }, el('label', {}, 'Année ', year), imRefresh(() => loadImCounts(imView.year)),
    el('p', { class: 'hint' }, 'Une étiquette compte quand un poste l\'envoie à l\'imprimante (pas en cas d\'erreur ni d\'annulation), '
      + 'depuis tous les ordinateurs. Une impression faite hors connexion arrive quand le poste retrouve le serveur.')));
  if (!data) {
    page.append(el('p', { class: imView.error ? 'desk-alert bad' : 'hint' }, imView.error || 'Lecture…'));
    return page;
  }
  const cats = data.categories;
  if (!cats.length) {
    page.append(el('p', { class: 'desk-empty' }, `Aucune étiquette imprimée en ${data.year}.`));
    return page;
  }
  const withTotal = cats.length > 1;
  const current = data.current_month; // 0 : annee passee
  // moyenne : mois finis depuis le premier mois compte (comme au poste)
  let first = 0;
  while (first < 11 && !data.months_total[first]) first += 1;
  let last = current > 0 ? current - 1 : 12;
  if (last <= first) last = current > 0 ? current : 12;
  const counted = Math.max(1, last - first);
  const num = (value, muted = false) => el('td', { class: `right${muted ? ' hint' : ''}` }, value ? imThousands(value) : '–');
  const head = el('tr', {}, el('th', {}, 'Mois'), ...cats.map((cat) => el('th', { class: 'right', title: cat.label }, imShort(cat))),
    withTotal ? el('th', { class: 'right' }, 'Total') : '');
  const rows = IM_MONTHS.map((name, month) => {
    const future = current > 0 && month + 1 > current;
    return el('tr', { class: month + 1 === current ? 'selected' : future ? 'off' : '' },
      el('td', {}, month + 1 === current ? `${name} (en cours)` : name),
      ...cats.map((cat) => (future ? el('td', {}) : num(cat.months[month], !cat.months[month]))),
      withTotal ? (future ? el('td', {}) : num(data.months_total[month], !data.months_total[month])) : '');
  });
  const total = el('tr', { class: 'desk-im-total' }, el('td', {}, `Total ${data.year}`), ...cats.map((cat) => el('td', { class: 'right' }, imThousands(cat.total))),
    withTotal ? el('td', { class: 'right' }, imThousands(data.total)) : '');
  const lost = data.lost_total ? el('tr', {}, el('td', { class: 'hint', title: 'Étiquettes perdues notées à la main (calibrage, ratées, '
    + 'bourrage) : pas des impressions, mais comptées dans le stock des consommables.' }, 'Perdues en plus'),
  ...cats.map((cat) => num(cat.lost, true)), withTotal ? num(data.lost_total, true) : '') : '';
  const sum = (values) => values.slice(first, last).reduce((a, b) => a + b, 0);
  const average = el('tr', {}, el('td', { class: 'hint', title: counted > 1
    ? `Sur ${counted} mois, de ${IM_MONTHS[first].toLowerCase()} à ${IM_MONTHS[last - 1].toLowerCase()} (le mois en cours n'est pas fini).`
    : `Sur 1 mois : ${IM_MONTHS[first].toLowerCase()}.` }, 'Moyenne par mois'),
  ...cats.map((cat) => num(Math.round(sum(cat.months) / counted), true)),
  withTotal ? num(Math.round(sum(data.months_total) / counted), true) : '');
  page.append(el('div', { class: 'desk-im-table' }, el('table', { class: 'desk-table' }, el('thead', {}, head),
    el('tbody', {}, ...rows, total, lost, average))));
  return page;
}

// ------------------------------------------------------------------------------------------------
// Consommables

function imPoolRow(pool) {
  const rate = [pool.rate_source, pool.measured_monthly != null ? `Mesuré : ${pool.measured_monthly} par mois` : '',
    pool.planned_monthly != null ? `D'après les items : ${pool.planned_monthly} par mois` : ''].filter(Boolean).join('\n');
  return el('tr', { class: pool.level === 'bad' ? 'bad' : pool.level === 'warn' ? 'warn' : '' },
    el('td', {}, el('b', {}, pool.label), el('span', { class: `desk-cell-sub ${pool.level === 'ok' ? 'desk-ok-text' : ''}` }, pool.state)),
    el('td', {}, pool.stock_text || '?'),
    el('td', { title: rate }, pool.monthly_text || '–', pool.item_labels ? el('span', { class: 'desk-cell-sub hint' }, 'étiquettes d\'items') : ''),
    el('td', { class: 'right' }, imEuros(pool.monthly_cost)),
    el('td', {}, pool.year_used_text,
      pool.year_lost_text ? el('span', { class: 'desk-cell-sub hint' }, `dont ${pool.year_lost_text} ${pool.kind === 'ribbon' ? 'perdus'
        : pool.year_lost > 1 ? 'perdues' : 'perdue'}`) : '',
      pool.year_cost != null ? el('span', { class: 'desk-cell-sub hint' }, imEuros(pool.year_cost)) : ''));
}

function imStockPage() {
  const page = el('div', { class: 'desk-ad-page desk-im-page dl-fiche-body' });
  const data = imView.consumables;
  if (!data) {
    page.append(el('div', { class: 'desk-list-bar' }, imRefresh(loadImConsumables)),
      el('p', { class: imView.error ? 'desk-alert bad' : 'hint' }, imView.error || 'Lecture…'));
    return page;
  }
  // seuil de l'alerte et categorie des etiquettes d'items
  const alert = el('input', { type: 'number', class: 'dl-input dl-number', min: '1', max: '365', value: String(data.alert_days) });
  alert.addEventListener('change', () => {
    const value = Math.min(365, Math.max(1, parseInt(alert.value, 10) || data.alert_days));
    if (value !== data.alert_days) imSend('consumables/', { alert_days: value }, 'Seuil d\'alerte enregistré.', 'PATCH');
  });
  const pool = el('select', { class: 'dl-input' }, el('option', { value: '' }, 'automatique (la plus imprimée)'),
    ...data.pools.filter((row) => row.kind !== 'ribbon').map((row) => el('option', { value: row.key }, row.label)));
  pool.value = data.item_label_pool || '';
  pool.addEventListener('change', () => imSend('consumables/', { item_label_pool: pool.value }, 'Catégorie des étiquettes d\'items enregistrée.', 'PATCH'));

  const pools = data.pools.length
    ? el('div', { class: 'desk-im-table' }, el('table', { class: 'desk-table' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Catégorie'), el('th', {}, 'Stock estimé'), el('th', {}, 'Par mois'),
        el('th', { class: 'right' }, 'Coût / mois'), el('th', {}, 'Depuis janvier'))),
      el('tbody', {}, ...data.pools.map(imPoolRow))))
    : el('p', { class: 'desk-empty' }, 'Aucune référence : ajoutez vos bobines et rubans dans l\'onglet Références.');

  page.append(
    el('div', { class: 'desk-list-bar' }, imRefresh(loadImConsumables)),
    pools,
    el('p', { class: 'hint desk-im-explain' }, `Stock estimé : dernier inventaire (ou première réception) + réceptions − étiquettes imprimées `
      + `depuis le lendemain − étiquettes perdues notées depuis. Le ruban s'use de la hauteur de chaque étiquette de transfert + `
      + `${imMm(data.ribbon_gap_mm)} mm. Consommation : moyenne des ${data.rate_days} derniers jours, sans les 8 premières semaines du `
      + 'compteur (mise en place). Pour les étiquettes d\'items, au moins une étiquette par item utilisé ou jeté (6 derniers mois) : le '
      + 'rythme retenu est le plus haut des deux. Pendant la mise en place, alerte seulement sous 2 bobines. Les étiquettes perdues '
      + 'comptent dans la consommation, sauf les accidents ponctuels.'),
    el('section', { class: 'desk-section' }, el('h3', {}, 'Réglages'),
      el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Alerte « Commander » sous'),
        el('div', { class: 'dl-control' }, el('span', { class: 'dl-sub' }, alert, 'jours de stock'),
          el('p', { class: 'dl-help' }, 'Tâche « Commander » de la Gestion de la TECH quand le stock estimé tient moins longtemps.'))),
      el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Étiquettes collées sur les items'),
        el('div', { class: 'dl-control' }, pool, el('p', { class: 'dl-help' }, 'Le rythme de cette catégorie ne descend jamais sous la '
          + 'consommation d\'items (une étiquette par item à remplacer).')))),
    imMoveSection(data),
    imLossSection(data),
    imMovesSection(data));
  return page;
}

function imNumber(label, key, form, onchange) {
  const input = el('input', { type: 'number', class: 'dl-input dl-number', min: '0', value: String(form[key] || 0) });
  input.addEventListener('input', () => { form[key] = Math.max(0, parseInt(input.value, 10) || 0); if (onchange) onchange(); });
  return el('label', { class: 'dl-sub' }, input, label);
}

// Reception ou inventaire d'une reference
function imMoveSection(data) {
  const m = imView.move;
  const refs = data.refs.filter((ref) => !ref.archived);
  const select = el('select', { class: 'dl-input' }, el('option', { value: '' }, 'choisir…'),
    ...refs.map((ref) => el('option', { value: String(ref.id), title: `${ref.pool_label}\n${ref.summary}` }, ref.name)));
  select.value = String(m.ref || '');
  select.addEventListener('change', () => { m.ref = select.value; renderImScreen(); });
  const ref = refs.find((row) => String(row.id) === String(m.ref));
  const kind = (inventory, label) => {
    const radio = el('input', { type: 'radio', name: 'im-move-kind', checked: m.inventory === inventory ? 'checked' : false });
    radio.addEventListener('change', () => { m.inventory = inventory; renderImScreen(); });
    return el('label', { class: 'dl-check desk-check' }, radio, el('span', {}, label));
  };
  const parts = [el('h3', {}, 'Réception ou inventaire'),
    el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Référence'), el('div', { class: 'dl-control' }, select)),
    el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Mouvement'), el('div', { class: 'dl-control desk-ad-roles' },
      kind(false, 'Réception'), kind(true, 'Inventaire')))];
  if (ref) {
    const ribbon = ref.kind === 'ribbon';
    const send = el('button', { type: 'button', class: 'primary' }, m.inventory ? 'Enregistrer l\'inventaire' : 'Enregistrer la réception');
    const update = () => { send.disabled = imView.busy || (!m.inventory && !m.boxes && !m.rolls && !m.loose); };
    send.addEventListener('click', async () => {
      const body = { ref: ref.id, kind: m.inventory ? 'inventory' : 'reception', boxes: m.boxes, rolls: m.rolls, loose: m.inventory ? m.loose : 0 };
      const done = await imSend('consumables/moves/', body, m.inventory ? 'Inventaire enregistré.' : 'Réception enregistrée.');
      if (done) { m.boxes = 0; m.rolls = 0; m.loose = 0; renderImScreen(); }
    });
    parts.push(el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Quantité'), el('div', { class: 'dl-control' },
      el('div', { class: 'desk-ad-roles' }, imNumber('boîtes', 'boxes', m, update), imNumber(ribbon ? 'rouleaux' : 'bobines', 'rolls', m, update),
        m.inventory ? imNumber(ribbon ? 'mètres en plus (rouleau entamé)' : 'étiquettes en plus (bobine entamée)', 'loose', m, update) : ''),
      el('p', { class: 'dl-help' }, ref.summary),
      m.inventory ? el('p', { class: 'dl-help' }, `Inventaire : comptez tout ce qui reste de « ${ref.pool_label} » (toutes références de cette `
        + 'catégorie) ; le stock estimé repart de ce compte. Une bobine entamée : estimez à peu près.') : '')),
    el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }), el('div', { class: 'dl-control' }, send)));
    update();
  }
  return el('section', { class: 'desk-section' }, ...parts);
}

// Categories d'etiquettes connues (bobines des references, categories deja imprimees) pour une perte
function imLossPools(data) {
  const seen = new Map();
  for (const ref of data.refs) {
    if (ref.kind !== 'labels' || ref.archived) continue;
    if (!seen.has(ref.pool)) seen.set(ref.pool, { key: ref.pool, label: ref.pool_label, width_mm: ref.width_mm, height_mm: ref.height_mm, support: ref.support });
  }
  for (const cat of (imView.counts ? imView.counts.categories : [])) {
    if (!seen.has(cat.key)) seen.set(cat.key, { key: cat.key, label: cat.label, width_mm: cat.width_mm, height_mm: cat.height_mm, support: cat.support });
  }
  return [...seen.values()];
}

function imLossSection(data) {
  const l = imView.loss;
  const pools = imLossPools(data);
  if (!pools.some((pool) => pool.key === l.pool) && pools.length) l.pool = pools[0].key;
  const select = el('select', { class: 'dl-input' }, ...pools.map((pool) => el('option', { value: pool.key }, pool.label)));
  select.value = l.pool;
  select.addEventListener('change', () => { l.pool = select.value; });
  const count = el('input', { type: 'number', class: 'dl-input dl-number', min: '1', max: '1000', value: String(l.count) });
  count.addEventListener('input', () => { l.count = Math.max(1, parseInt(count.value, 10) || 1); });
  const reasons = el('div', { class: 'desk-ad-roles' }, ...(data.loss_reasons || []).map((reason) => {
    const radio = el('input', { type: 'radio', name: 'im-loss-reason', checked: l.reason === reason.id ? 'checked' : false });
    radio.addEventListener('change', () => { l.reason = reason.id; });
    return el('label', { class: 'dl-check desk-check', title: reason.id === 'accident' ? 'Ponctuel : baisse le stock, pas le rythme de consommation.' : '' },
      radio, el('span', {}, reason.label));
  }));
  const send = el('button', { type: 'button', class: 'primary', disabled: pools.length && !imView.busy ? false : 'disabled' }, 'Noter les étiquettes perdues');
  send.addEventListener('click', async () => {
    const pool = pools.find((row) => row.key === l.pool);
    if (!pool) return;
    const done = await imSend('consumables/losses/', { width_mm: pool.width_mm, height_mm: pool.height_mm, support: pool.support,
      count: l.count, reason: l.reason }, `${nb(l.count, 'étiquette perdue notée', 'étiquettes perdues notées')} : stock des consommables mis à jour.`);
    if (done) { l.count = 1; renderImScreen(); }
  });
  const losses = data.losses.length ? el('div', { class: 'desk-im-table' }, el('table', { class: 'desk-table' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Étiquettes'), el('th', {}, 'Pourquoi'), el('th', {}, 'Par'), el('th', {}))),
    el('tbody', {}, ...data.losses.map((loss) => el('tr', {},
      el('td', {}, fmtDateTime(loss.created)), el('td', {}, `${loss.count_text} (${loss.pool_label})`),
      el('td', { title: loss.paced ? '' : 'Ponctuel : baisse le stock, pas le rythme de consommation.' }, loss.reason_label),
      el('td', {}, loss.by), el('td', { class: 'right' }, el('button', { type: 'button', class: 'text-link', onclick: async () => {
        if (!await confirmDialog('Annuler cette perte ?', 'Le stock estimé sera recalculé sans elle.', 'Annuler la perte', 'danger')) return;
        imSend(`consumables/losses/${loss.id}/delete/`, {}, 'Perte annulée.');
      } }, 'Annuler')))))))
    : el('p', { class: 'hint' }, 'Aucune étiquette perdue notée.');
  return el('section', { class: 'desk-section' }, el('h3', {}, 'Étiquettes perdues'),
    el('p', { class: 'hint' }, 'Étiquettes sorties du rouleau sans être imprimées (calibrage, étiquettes ratées, bourrage) : l\'imprimante ne '
      + 'les compte pas. Notées ici, elles sont retirées du stock estimé des bobines (et du ruban pour le transfert thermique).'),
    pools.length ? el('div', {},
      el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Rouleau'), el('div', { class: 'dl-control' }, select)),
      el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Étiquettes perdues'), el('div', { class: 'dl-control' }, count)),
      el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, 'Pourquoi'), el('div', { class: 'dl-control' }, reasons)),
      el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }), el('div', { class: 'dl-control' }, send)))
      : el('p', { class: 'desk-alert warn' }, 'Aucune catégorie d\'étiquettes connue : ajoutez une référence de bobines, ou notez la perte au poste.'),
    losses);
}

function imMovesSection(data) {
  const moves = data.moves.length ? el('div', { class: 'desk-im-table' }, el('table', { class: 'desk-table' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Date'), el('th', {}, 'Mouvement'), el('th', {}, 'Quantité'), el('th', {}, 'Par'), el('th', {}))),
    el('tbody', {}, ...data.moves.map((move) => el('tr', {},
      el('td', {}, fmtDateTime(move.created)), el('td', {}, `${move.kind_label} : ${move.ref_name}`),
      el('td', {}, `${move.what} (${move.units_text})`), el('td', {}, move.by),
      el('td', { class: 'right' }, el('button', { type: 'button', class: 'text-link', onclick: async () => {
        if (!await confirmDialog('Annuler ce mouvement ?', 'Le stock estimé sera recalculé sans lui.', 'Annuler le mouvement', 'danger')) return;
        imSend(`consumables/moves/${move.id}/delete/`, {}, 'Mouvement annulé.');
      } }, 'Annuler')))))))
    : el('p', { class: 'hint' }, 'Aucune réception ni aucun inventaire.');
  return el('section', { class: 'desk-section' }, el('h3', {}, 'Derniers mouvements'), moves);
}

// ------------------------------------------------------------------------------------------------
// References : liste a gauche, fiche a droite

function imRefsPane() {
  const data = imView.consumables;
  const archived = el('input', { type: 'checkbox', checked: imView.showArchived ? 'checked' : false });
  archived.addEventListener('change', () => { imView.showArchived = archived.checked; renderImScreen(); });
  const bar = el('div', { class: 'desk-list-bar' },
    el('button', { type: 'button', class: 'primary', onclick: () => openImRef('nouvelle') }, '+ Nouvelle référence'),
    imRefresh(loadImConsumables), el('label', {}, archived, 'Voir les références archivées'));
  const refs = data ? data.refs.filter((ref) => imView.showArchived || !ref.archived) : [];
  const list = el('div', { class: 'desk-table-scroll' }, el('table', { class: 'desk-table' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Référence'), el('th', {}, 'Catégorie'), el('th', {}, 'Conditionnement'))),
    el('tbody', {}, ...(refs.length ? refs.map((ref) => el('tr', {
      class: `${ref.archived ? 'archived ' : ''}${imView.edit && imView.edit.id === ref.id ? 'selected' : ''}`,
      onclick: () => openImRef(String(ref.id)) },
    el('td', {}, ref.name, ref.archived ? ' (archivée)' : '', ref.supplier ? el('span', { class: 'desk-cell-sub hint' }, ref.supplier) : ''),
    el('td', {}, ref.pool_label), el('td', {}, ref.summary)))
      : [el('tr', { class: 'empty' }, el('td', { colspan: '3' }, data ? 'Aucune référence pour l\'instant.' : (imView.error || 'Lecture…')))]))));
  const split = deskSplit({ list: el('div', { class: 'desk-list-box desk-table-box' }, bar, list), id: 'consumable-refs',
    empty: 'Choisissez une référence pour la modifier, ou « Nouvelle référence ».' });
  imView.split = split;
  return el('div', { class: 'desk-items' }, split.node);
}

const imRefBody = (edit) => JSON.stringify({ kind: edit.kind, name: edit.name, supplier: edit.supplier, width_mm: edit.width_mm,
  height_mm: edit.height_mm, support: edit.support, per_roll: edit.per_roll, length_m: edit.length_m, per_box: edit.per_box,
  box_price: String(edit.box_price || '').replace(',', '.') });
const imRefChanged = () => !!imView.edit && imRefBody(imView.edit) !== imView.editSaved;

async function leaveImRef() {
  if (!imRefChanged()) return true;
  if (!await confirmDialog('Modifications non enregistrées', 'La référence ouverte a des changements pas encore enregistrés. Les perdre ?',
    'Perdre les changements', 'danger')) return false;
  imView.edit = null;
  return true;
}

async function openImRef(target, push = true) {
  if (imView.edit && String(imView.edit.id || 'nouvelle') === target) return;
  if (!await leaveImRef()) return;
  const data = imView.consumables;
  if (target === 'nouvelle') {
    imView.edit = { kind: 'labels', name: '', supplier: '', width_mm: 40, height_mm: 30, support: 'direct', per_roll: 1000,
      length_m: 74, per_box: 1, box_price: '' };
  } else {
    const ref = data && data.refs.find((row) => String(row.id) === target);
    imView.edit = ref ? { ...ref, per_roll: ref.per_roll || 1000, length_m: ref.length_m || 74,
      box_price: ref.box_price == null ? '' : Number(ref.box_price).toFixed(2).replace('.', ',') } : null;
  }
  imView.editSaved = imView.edit ? imRefBody(imView.edit) : '';
  imView.target = imView.edit ? target : '';
  if (push) deskGo(imView.edit ? `impression/references/${target}` : 'impression/references', { quiet: true });
  renderImScreen();
}

function renderImRefFiche() {
  const split = imView.split;
  const edit = imView.edit;
  if (!split) return;
  if (!edit) { split.clearFiche(); return; }
  const creating = !edit.id;
  const ribbon = edit.kind === 'ribbon';
  const foot = el('p', { class: 'hint' });
  const save = el('button', { type: 'button', class: 'primary' }, creating ? 'Ajouter la référence' : 'Enregistrer');
  const check = () => {
    const changed = imRefChanged();
    foot.textContent = changed && !creating ? 'Pas encore enregistré' : '';
    save.disabled = imView.busy || !edit.name.trim() || (!creating && !changed);
  };
  const row = (label, control, help = '') => el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, label),
    el('div', { class: 'dl-control' }, control, help ? el('p', { class: 'dl-help' }, help) : ''));
  const text = (key, max, placeholder = '') => {
    const input = el('input', { type: 'text', class: 'dl-input', maxlength: String(max), value: edit[key] || '', placeholder, spellcheck: 'false' });
    input.addEventListener('input', () => { edit[key] = input.value; check(); });
    return input;
  };
  const number = (key, { step = 1, min = 1 } = {}) => {
    const input = el('input', { type: 'number', class: 'dl-input dl-number', min: String(min), step: String(step), value: String(edit[key] ?? '') });
    input.addEventListener('input', () => { const value = Number(input.value); edit[key] = Number.isFinite(value) ? value : edit[key]; check(); });
    return input;
  };
  const radio = (name, key, value, label) => {
    const input = el('input', { type: 'radio', name, checked: edit[key] === value ? 'checked' : false });
    input.addEventListener('change', () => { edit[key] = value; renderImRefFiche(); });
    return el('label', { class: 'dl-check desk-check' }, input, el('span', {}, label));
  };
  const fields = [];
  if (creating) {
    fields.push(row('Sorte', el('div', { class: 'desk-ad-roles' }, radio('im-ref-kind', 'kind', 'labels', 'Bobines d\'étiquettes'),
      radio('im-ref-kind', 'kind', 'ribbon', 'Rubans de transfert'))));
  }
  fields.push(row('Nom', text('name', 80, ribbon ? 'ex. Cire-résine 57 mm x 74 m' : 'ex. Vélin 40 x 30')), row('Fournisseur', text('supplier', 80)));
  if (!ribbon) {
    fields.push(
      row('Taille (mm)', el('div', { class: 'desk-ad-roles' }, el('label', { class: 'dl-sub' }, number('width_mm', { step: 0.1, min: 5 }), 'largeur'),
        el('label', { class: 'dl-sub' }, number('height_mm', { step: 0.1, min: 5 }), 'hauteur')), 'Largeur dans le sens de la tête d\'impression, '
        + 'comme les types d\'étiquettes des modèles.'),
      row('Support', el('div', { class: 'desk-ad-roles' }, radio('im-ref-support', 'support', 'direct', 'thermique direct'),
        radio('im-ref-support', 'support', 'transfer', 'transfert thermique'))),
      row('Étiquettes par bobine', number('per_roll')));
  } else {
    fields.push(row('Mètres par rouleau', number('length_m', { step: 0.1 })));
  }
  const price = text('box_price', 12, 'ex. 57,00');
  price.inputMode = 'decimal';
  fields.push(row(ribbon ? 'Rouleaux par boîte' : 'Bobines par boîte', number('per_box')), row('Prix d\'une boîte (€)', price, 'Facultatif : sert au coût par mois.'));
  save.addEventListener('click', async () => {
    const body = JSON.parse(imRefBody(edit));
    const done = await imSend(creating ? 'consumables/refs/' : `consumables/refs/${edit.id}/`, body,
      creating ? 'Référence ajoutée.' : 'Référence enregistrée.', creating ? 'POST' : 'PATCH');
    if (!done) return;
    imView.edit = null;
    // nouvelle reference : la derniere de ce nom (la reponse est le resume, sans l'id cree)
    const made = creating ? imView.consumables.refs.filter((ref) => ref.name === body.name).sort((a, b) => b.id - a.id)[0] : null;
    openImRef(creating ? String(made ? made.id : '') : String(edit.id));
  });
  const buttons = [save];
  if (!creating) {
    buttons.push(el('button', { type: 'button', class: 'secondary', onclick: async () => {
      const done = await imSend(`consumables/refs/${edit.id}/`, { archived: !edit.archived },
        edit.archived ? 'Référence désarchivée.' : 'Référence archivée (plus proposée aux réceptions).', 'PATCH');
      if (done) { imView.edit = null; openImRef(String(edit.id), false); }
    } }, edit.archived ? 'Désarchiver' : 'Archiver'));
  }
  split.showFiche(deskFicheHead(creating ? 'Nouvelle référence' : edit.name, creating ? '' : `${edit.pool_label}${edit.archived ? ' · archivée' : ''}`),
    el('div', { class: 'dl-fiche-body' }, ...fields, el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }),
      el('div', { class: 'dl-control' }, el('div', { class: 'desk-actions' }, ...buttons), foot))));
  check();
}

// ------------------------------------------------------------------------------------------------
// Files d'impression du poste

function imQueuesPage() {
  const page = el('div', { class: 'desk-ad-page desk-im-page' });
  const data = imView.queues;
  page.append(el('div', { class: 'desk-list-bar' }, imRefresh(loadImQueues),
    el('p', { class: 'hint' }, 'Une file par personne qui a demandé des étiquettes (web, bureau ou autre ordinateur), imprimée au poste '
      + 'principal. « Lancer l\'impression » : le poste l\'imprime dans la minute, sans que personne n\'y touche. Vos propres envois du '
      + 'bureau sont aussi suivis dans l\'écran Étiquettes.')));
  if (!data) {
    page.append(el('p', { class: imView.error ? 'desk-alert bad' : 'hint' }, imView.error || 'Lecture…'));
    return page;
  }
  if (!data.queues.length) {
    page.append(el('p', { class: 'desk-empty' }, 'Aucune impression en attente au poste.'));
    return page;
  }
  for (const queue of data.queues) {
    const launched = queue.launch_requested ? `Lancée ${fmtDateTime(queue.launch_requested)}${queue.launch_requested_by
      ? ` par ${queue.launch_requested_by}` : ''}, en attente du poste` : '';
    page.append(el('section', { class: 'desk-section desk-im-queue' },
      el('h3', {}, `${queue.name} · ${nb(queue.labels, 'étiquette')}`),
      el('ul', { class: 'desk-im-queue-list' }, ...queue.prints.map((row) => el('li', {}, row.what,
        el('span', { class: 'hint' }, `, ${row.front ? `depuis ${row.front}` : 'depuis le web'} ${fmtDateTime(row.created)}`)))),
      launched ? el('p', { class: 'desk-alert warn' }, launched) : '',
      el('p', { class: 'hint' }, `Expire après ${data.expiry_hours} h sans impression.`),
      el('div', { class: 'desk-actions' },
        el('button', { type: 'button', class: 'primary', disabled: imView.busy || queue.launch_requested ? 'disabled' : false,
          onclick: () => imQueueAction(queue, 'launch') }, 'Lancer l\'impression'),
        el('button', { type: 'button', class: 'secondary danger-text', disabled: imView.busy ? 'disabled' : false,
          onclick: () => imQueueAction(queue, 'cancel') }, 'Annuler la file'))));
  }
  return page;
}

async function imQueueAction(queue, action) {
  if (action === 'cancel' && !await confirmDialog('Annuler la file ?',
    `Les ${nb(queue.labels, 'étiquette')} de ${queue.name} ne seront pas imprimées.`, 'Annuler la file', 'danger')) return;
  imView.busy = true;
  try {
    await deskApi(`label-prints/queues/${action}/`, { queue: queue.queue });
    toast(action === 'launch' ? `Impression de ${queue.name} lancée : le poste l'imprime dans la minute.` : `File de ${queue.name} annulée.`);
  } catch (e) {
    toast(e.message, true);
  }
  imView.busy = false;
  await loadImQueues();
  renderImScreen();
}

// ------------------------------------------------------------------------------------------------

function loadImTab(root) {
  const done = () => { if (imView.root === root && root.isConnected) renderImScreen(); };
  if (imView.tab === 'files') loadImQueues().then(done);
  else if (imView.tab === '') loadImCounts(imView.year).then(done);
  else {
    // consommables : les categories deja imprimees servent aussi au choix du rouleau d'une perte
    Promise.all([loadImConsumables(), imView.counts ? null : loadImCounts(0)]).then(() => {
      if (imView.tab === 'references' && imView.target && !imView.edit) { openImRef(imView.target, false); return; }
      done();
    });
  }
}

deskScreen('impression', {
  render(root, rest) {
    const route = parseImRest(rest);
    imView.root = root;
    if (route.tab !== 'references') imView.edit = null;
    imView.tab = route.tab;
    imView.target = route.target;
    renderImScreen();
    loadImTab(root);
  },
  update(rest) {
    const route = parseImRest(rest);
    if (!imView.root || !imView.root.isConnected || route.tab !== imView.tab || route.tab !== 'references') return false;
    imView.target = route.target;
    if (!route.target) { imView.edit = null; renderImScreen(); } else openImRef(route.target, false);
    return true;
  },
  escape() {
    if (imView.tab === 'references' && imView.edit) { leaveImRef().then((ok) => { if (ok) { imView.edit = null; deskGo('impression/references'); } }); return true; }
    return false;
  },
});

window.addEventListener('beforeunload', (event) => {
  if (imRefChanged()) { event.preventDefault(); event.returnValue = ''; }
});

deskGotoSources.push(() => [
  { label: '🖨 Impressions d\'étiquettes', hint: 'Impression', run: () => deskGo('impression') },
  { label: '🧻 Consommables', hint: 'Impression', run: () => deskGo('impression/consommables') },
  { label: '🏷 Étiquettes perdues', hint: 'Impression › Consommables', run: () => deskGo('impression/consommables') },
  { label: '🖨 Files du poste', hint: 'Impression', run: () => deskGo('impression/files') },
]);
