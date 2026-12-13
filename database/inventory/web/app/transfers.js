/* QRProtec - front web : échanges des prévisions (Gestion de la TECH), la liste et la tournée.
 *
 * Demande d'Hippolyte (2026-12-13) : l'écran des échanges restait hostile (une consigne à lire, puis à faire de
 * mémoire « comme d'habitude »). Les lots ne sont pas côte à côte : on sort au VPS pour prendre un item d'un sac, on
 * l'apporte dans un lot de la salle TECH, puis l'inverse. Il faut pouvoir tout faire d'un coup, dans l'ordre qu'on
 * veut (tout dans la salle TECH, puis le VPS, puis finir dans la salle TECH).
 *
 * D'où la tournée : un panier, « Dans tes mains ». Un seul scanner pour tout. Scanner un item à prendre le met dans
 * les mains ; scanner l'étiquette d'un lot (ou d'un rangement du stock) y pose les items des mains qui vont là, et
 * le déplacement est enregistré tout de suite (POST transfers/move/, ce n'est pas un réassort). La liste des lieux
 * dit seulement ce qu'il y a à prendre et à poser à chaque endroit, dans n'importe quel ordre. Le panier est gardé
 * sur le téléphone (on peut fermer l'appli entre le VPS et la salle TECH).
 */
'use strict';

const TOUR_STORAGE = 'qrprotec.transfers-tour';

// plan : { at, legs, items: {iid: {leg, where}} } ; hands : iids pris ; done : iids posés ; refused : {iid: raison}
const tour = { plan: null, hands: [], done: [], refused: {}, busy: false, lastDrop: null };

const tourKey = () => TOUR_STORAGE + ':' + ((state.user && state.user.matricule) || '');

function tourSave() {
  try {
    localStorage.setItem(tourKey(), JSON.stringify({ plan: tour.plan, hands: tour.hands, done: tour.done, refused: tour.refused }));
  } catch (e) { /* stockage indisponible : la tournee vit le temps de la page */ }
}

function tourLoad() {
  try {
    const saved = JSON.parse(localStorage.getItem(tourKey()) || 'null');
    if (saved && saved.plan) Object.assign(tour, { plan: saved.plan, hands: saved.hands || [], done: saved.done || [], refused: saved.refused || {} });
  } catch (e) { /* rien de garde */ }
}

function tourReset() {
  Object.assign(tour, { plan: null, hands: [], done: [], refused: {} });
  try { localStorage.removeItem(tourKey()); } catch (e) { /* ignore */ }
}

// Premier segment du chemin d'un lieu : l'endroit où l'on va (« VPS », « Salle TECH »...)
const placeRoot = (place) => (place && place.path ? place.path.split(' › ')[0] : 'Stock');
const isStock = (place) => !place || !place.id;

// Les échanges des prévisions en trajets : un trajet = des items d'un même type, d'un lieu vers un autre. Chaque
// échange en fait deux : les vieux partent là où ils serviront, les plus récents prennent leur place.
function buildTourPlan(forecast) {
  const legs = [];
  const items = {};
  (forecast.transfers || []).forEach((group, g) => group.moves.forEach((move, m) => {
    const where = move.where || {};
    const add = (suffix, iids, from, to, date, fresh) => {
      if (!iids || !iids.length) return;
      const key = `${g}.${m}.${suffix}`;
      legs.push({ key, name: move.type_name, type: move.type, iids, from, to, date, fresh,
        storage: isStock(to) ? move.storage || null : null, before: move.before });
      for (const iid of iids) items[iid] = { leg: key, where: where[iid] || from };
    };
    add('t', move.take, group.source, move.target, move.take_peremption, false);
    add('b', move.back, move.target, group.source, move.back_peremption, true);
  }));
  return { at: Date.now(), legs, items, storages: forecast.storages || [] };
}

const legOf = (key) => tour.plan.legs.find((leg) => leg.key === key);
const itemState = (iid) => (tour.done.includes(iid) ? 'done' : tour.hands.includes(iid) ? 'hand' : tour.refused[iid] ? 'refused' : 'todo');
const tourLeft = () => Object.keys(tour.plan.items).filter((iid) => !['done', 'refused'].includes(itemState(iid)));

// Ouvre la tournée : celle en cours (items dans les mains ou déjà posés) ou une nouvelle, des échanges à jour
function startTour(fresh = false) {
  if (!tour.plan) tourLoad();
  const going = tour.plan && (tour.hands.length || tour.done.length) && tourLeft().length;
  if (fresh || !going) {
    tourReset();
    if (!state.forecast || !(state.forecast.transfers || []).length) { toast('Aucun échange à faire'); return; }
    tour.plan = buildTourPlan(state.forecast);
    tourSave();
  }
  // le scanner s'ouvre avec la liste des lieux montée dans son tiroir : on la descend pour viser, sans jamais
  // fermer la caméra (Hippolyte, 2026-12-13)
  tourDrawer.snap = tourDrawer.open = 'third'; // tiroirs ouverts a 1/3 par defaut (Hippolyte, 2026-12-13)
  tourDrawer.drawn = -1;
  openSearch({ title: 'Échanges', targets: [], hooks: tourHooks });
}

// ---- la fiche d'un lot (gestion et admin) : l'échange qui le concerne, pour le faire en passant -----------------

let forecastLoading = false;

// prévisions chargées en arrière-plan à l'ouverture d'une fiche (elles le sont déjà si l'on vient de la Gestion de la
// TECH) : gardées en cache par le serveur, la fiche se redessine quand elles arrivent
async function ensureForecast() {
  if (state.forecast || forecastLoading || !canSeeStock()) return;
  forecastLoading = true;
  try {
    state.forecast = await api('stock/forecast/summary/', { user: badge(), months: 6 });
    if (ficheOpen()) renderFiche();
  } catch (e) { /* pas d'encart : la fiche reste la même */ } finally { forecastLoading = false; }
}

// Encart « Échange proposé » de la fiche d'un lot : les échanges dont il (ou un de ses sous-lots) est un des deux lieux
function lotTransferBox(lot) {
  if (!canSeeStock()) return '';
  if (!state.forecast) { ensureForecast(); return ''; }
  const ids = new Set([lot.id, ...(lot.descendants || []).map((row) => row.id)]);
  const rows = [];
  for (const group of state.forecast.transfers || []) {
    for (const move of group.moves) {
      if (ids.has(group.source.id) || ids.has(move.target.id)) rows.push({ group, move });
    }
  }
  if (!rows.length) return '';
  return el('div', { class: 'transfer-box' },
    el('b', {}, `🔁 ${rows.length > 1 ? `${rows.length} échanges proposés` : 'Échange proposé'}`),
    ...rows.map(({ group, move }) => el('div', { class: 'sub' },
      `${move.take.length} ${move.type_name} : ${group.source.name} ⇄ ${move.target.name}, avant le ${fmtDate(move.before || group.before)}`)),
    el('button', { type: 'button', class: 'primary', onclick: () => startTour() }, 'Faire les échanges'));
}

// ---- la page de la tournée -------------------------------------------------------------------------------------

// Les lieux où aller, chacun avec ce qu'on y prend et ce qu'on y pose. Les lieux où les mains ont quelque chose à
// poser en premier, puis ceux où il reste à prendre, les lieux finis tout en bas (Hippolyte : ce qui mérite
// l'attention en haut). L'ordre de la tournée reste libre : on fait le lieu où l'on est.
function tourStops() {
  const stops = new Map();
  const stop = (root) => {
    if (!stops.has(root)) stops.set(root, { root, take: [], drop: [] });
    return stops.get(root);
  };
  for (const leg of tour.plan.legs) {
    // à prendre : là où est chaque item aujourd'hui (le rangement pour le stock)
    const byWhere = new Map();
    for (const iid of leg.iids) {
      const where = tour.plan.items[iid].where;
      const key = where.path || 'Stock';
      if (!byWhere.has(key)) byWhere.set(key, { leg, where, iids: [] });
      byWhere.get(key).iids.push(iid);
    }
    for (const row of byWhere.values()) stop(placeRoot(row.where)).take.push(row);
    // à poser : dans le lot d'arrivée, ou dans un rangement du stock (celui où ce type se range d'habitude)
    stop(isStock(leg.to) ? placeRoot(leg.storage) : placeRoot(leg.to)).drop.push(leg);
  }
  const rank = (s) => {
    if (s.drop.some((leg) => leg.iids.some((iid) => itemState(iid) === 'hand'))) return 0;
    if (s.take.some((row) => row.iids.some((iid) => itemState(iid) === 'todo'))) return 1;
    if (s.drop.some((leg) => leg.iids.some((iid) => itemState(iid) === 'todo'))) return 2;
    return 3;
  };
  return [...stops.values()].sort((a, b) => rank(a) - rank(b));
}

const leftText = (left, total) => (left === total ? `${nb(total, 'item')} à déplacer` : `Encore ${left} sur ${total} à déplacer`);
const dateText = (date) => (date ? `périme le ${fmtDate(date)}` : 'non périssable');
// la date a chercher dans un sac qui en a plusieurs du meme type : n'importe lequel a cette date convient
const lookFor = (leg) => (leg.date ? `ceux du ${fmtDate(leg.date)}` : 'non périssables');
// un echange (cycle) : ses deux trajets, les vieux qui partent et les plus recents qui prennent leur place
const cycleOf = (leg) => leg.key.split('.').slice(0, 2).join('.');
const cycleStarted = (leg) => tour.plan.legs.some((row) => cycleOf(row) === cycleOf(leg)
  && row.iids.some((iid) => ['hand', 'done'].includes(itemState(iid))));
const tourPlaceName = (place) => (isStock(place) ? 'le stock' : place.name);

function handsGroups() {
  const groups = new Map();
  for (const iid of tour.hands) {
    const leg = legOf(tour.plan.items[iid].leg);
    if (!groups.has(leg.key)) groups.set(leg.key, { leg, iids: [] });
    groups.get(leg.key).iids.push(iid);
  }
  return [...groups.values()];
}

// ---- le tiroir de la tournée, dans le scanner (search.js) -------------------------------------------------------
//
// La tournée vit dans le scanner de recherche : la caméra tourne tout le temps, et la liste des lieux est dans un
// tiroir par-dessus. Monté (list), on lit ce qu'il y a à prendre et à poser ; descendu (peek), il ne reste que les
// mains et ce que dit le dernier scan, et l'on vise. On scanne aussi tiroir monté : toute l'image est lue.

// trois hauteurs, comme le tiroir du scanner : peek (mains et prochaine etape), third (1/3 : le debut de la liste,
// la camera vise encore bien), list (la liste presque en entier). open : derniere hauteur ouverte (toucher la poignee)
const TOUR_SNAPS = ['peek', 'third', 'list'];
const tourDrawer = { snap: 'third', open: 'third', drag: null, version: 0, drawn: -1 };

function tourSnapHeight(snap) {
  const height = window.innerHeight;
  const head = $('#search-drawer-head');
  const modes = $('#search-drawer .tour-modes');
  const peek = Math.min(height * 0.5, 40 + (head ? head.offsetHeight : 120) + (modes ? modes.offsetHeight + 8 : 0));
  const list = Math.max(peek + 220, Math.round(height * 0.8));
  if (snap === 'peek') return peek;
  if (snap === 'third') return Math.min(list - 80, Math.max(peek + 110, Math.round(height / 3)));
  return list;
}

function setTourSnap(snap) {
  tourDrawer.snap = snap;
  if (snap !== 'peek') tourDrawer.open = snap;
  layoutTourDrawer();
}
const toggleTourDrawer = () => setTourSnap(tourDrawer.snap === 'peek' ? tourDrawer.open : 'peek');

function layoutTourDrawer() {
  const root = $('#search');
  if (!root || tourDrawer.drag) return;
  root.style.setProperty('--tour-h', `${Math.round(tourSnapHeight(tourDrawer.snap))}px`);
  root.classList.toggle('tour-peek', tourDrawer.snap === 'peek');
}

function tourDrawerDown(event) {
  if (event.target.closest('button, a, input, select, textarea')) return;
  const start = $('#search-drawer').getBoundingClientRect().height;
  tourDrawer.drag = { y0: event.clientY, h0: start, height: start, moved: false, samples: [[event.timeStamp, event.clientY]], id: event.pointerId };
  event.currentTarget.setPointerCapture(event.pointerId);
}

function tourDrawerMove(event) {
  const drag = tourDrawer.drag;
  if (!drag || drag.id !== event.pointerId) return;
  const dy = drag.y0 - event.clientY;
  if (!drag.moved && Math.abs(dy) < 6) return;
  if (!drag.moved) { drag.moved = true; $('#search').classList.add('tour-dragging'); }
  const min = tourSnapHeight('peek');
  const max = tourSnapHeight('list');
  let height = drag.h0 + dy;
  if (height > max) height = max + (height - max) * 0.25; // elastique au-dela des bouts
  if (height < min) height = min - (min - height) * 0.25;
  drag.height = height;
  drag.samples.push([event.timeStamp, event.clientY]);
  if (drag.samples.length > 6) drag.samples.shift();
  $('#search').style.setProperty('--tour-h', `${Math.round(height)}px`);
}

function tourDrawerUp(event) {
  const drag = tourDrawer.drag;
  if (!drag || drag.id !== event.pointerId) return;
  tourDrawer.drag = null;
  $('#search').classList.remove('tour-dragging');
  if (!drag.moved) { toggleTourDrawer(); return; } // toucher la poignee : replie / deplie
  const [t0, y0] = drag.samples[0];
  const [t1, y1] = drag.samples[drag.samples.length - 1];
  const velocity = t1 > t0 ? (y0 - y1) / (t1 - t0) : 0; // px/ms, positif vers le haut
  const projected = drag.height + velocity * 180;
  setTourSnap(TOUR_SNAPS.reduce((a, b) => (Math.abs(tourSnapHeight(b) - projected) < Math.abs(tourSnapHeight(a) - projected) ? b : a)));
}

function buildTourDrawer(root) {
  const handle = el('div', { id: 'search-drawer-handle', role: 'button', tabindex: '0', 'aria-label': 'Monter ou descendre la liste',
    onkeydown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleTourDrawer(); } } },
  el('span', {}));
  const head = el('div', { id: 'search-drawer-head' });
  // deux modes dans le meme ecran (search.js) : scan = l'etiquette visee ; recherche = toute l'image, les bonnes
  // etiquettes suivies, et la premiere trouvee est prise (ou posee) puis l'on repasse en scan
  const mode = (value, label, help) => el('button', { type: 'button', 'data-mode': value, title: help,
    onclick: () => setSearchMode(value) }, label);
  const modes = el('div', { class: 'tour-modes', role: 'group', 'aria-label': 'Mode de la caméra' },
    mode('scan', '▣ Scan', 'Seule l\'étiquette visée dans le cadre compte'),
    mode('search', '🔍 Recherche', 'Toute l\'image est lue : les items à prendre et les étiquettes où poser sont repérés'));
  const grip = el('div', { class: 'tour-grip' }, handle, modes, head);
  grip.addEventListener('pointerdown', tourDrawerDown);
  grip.addEventListener('pointermove', tourDrawerMove);
  grip.addEventListener('pointerup', tourDrawerUp);
  grip.addEventListener('pointercancel', tourDrawerUp);
  root.append(el('section', { id: 'search-drawer', 'aria-label': 'Échanges à faire' }, grip, el('div', { id: 'search-drawer-body' })));
  window.addEventListener('resize', () => { if (searchOpen() && search.hooks === tourHooks) layoutTourDrawer(); });
}

// Tête (toujours visible) : les mains et ce que dit le dernier scan ; corps : les lieux, ce qu'on y prend et y pose
function renderTourDrawer(line) {
  const root = $('#search');
  if (!$('#search-drawer')) buildTourDrawer(root);
  const left = tourLeft().length;
  const total = Object.keys(tour.plan.items).length;
  const hands = handsGroups();
  // le choix du mode reste le meme bouton (la tete est redessinee a chaque image lue : un toucher n'y serait pas pris)
  for (const button of $('#search-drawer .tour-modes').children) {
    button.classList.toggle('on', button.dataset.mode === search.mode);
    button.setAttribute('aria-pressed', String(button.dataset.mode === search.mode));
  }
  $('#search-drawer-head').replaceChildren(
    el('div', { class: 'tour-hands' + (hands.length ? '' : ' empty') },
      el('div', { class: 'tour-hands-head' }, el('b', {}, '🤲 Dans vos mains'),
        el('span', { class: 'tech-count' }, String(tour.hands.length)), el('small', {}, left ? leftText(left, total) : 'Tout est à sa place')),
      ...hands.map(({ leg, iids }) => el('div', { class: 'tour-hand' + (legProgress(leg).todo ? '' : ' ready') },
        el('span', {}, el('b', {}, `${iids.length} ${leg.name}`), ` → ${tourPlaceName(leg.to)}`,
          el('small', {}, legProgress(leg).todo ? `encore ${legProgress(leg).todo} à prendre dans ${legProgress(leg).where}, ${lookFor(leg)}` : 'tout est pris : à poser')),
        isStock(leg.to) ? el('button', { type: 'button', class: 'text-link', onclick: () => tourDrop(null, leg.key) }, 'Posé au stock') : '',
        el('button', { type: 'button', class: 'text-link', onclick: () => putBack(iids) }, 'Reposé')))),
    left ? el('div', { class: 'tour-line' }, line)
      : el('div', { class: 'tour-done' }, el('b', {}, `✔ Échanges faits (${nb(total, 'item')} à leur place)`),
        el('button', { type: 'button', class: 'primary big', onclick: endTour }, 'Terminer')));
  // le corps seulement quand la tournee a change (renderSearch tourne a chaque image lue)
  if (tourDrawer.drawn !== tourDrawer.version) {
    tourDrawer.drawn = tourDrawer.version;
    $('#search-drawer-body').replaceChildren(
      el('p', { class: 'hint' }, 'Les lieux dans l\'ordre qui vous arrange. Scannez un item pour le prendre (n\'importe lequel à la date '
        + 'indiquée), puis l\'étiquette du lot où il va : c\'est enregistré tout de suite. « Recherche » repère sur '
        + 'toute l\'image ce qu\'il faut prendre ou où poser. Descendez la liste pour mieux viser.'),
      ...tourStops().map(stopCard),
      el('p', { class: 'tour-foot' }, el('button', { type: 'button', class: 'text-link', onclick: () => restartTour() },
        'Repartir des échanges à jour')));
  }
  layoutTourDrawer();
}

function stopCard(stop) {
  const rows = [];
  for (const row of stop.take) {
    const count = row.iids.length;
    const taken = row.iids.filter((iid) => itemState(iid) !== 'todo').length;
    const refused = row.iids.filter((iid) => itemState(iid) === 'refused');
    const done = taken === count;
    rows.push(el('div', { class: 'tour-row' + (done ? ' done' : '') },
      el('span', { class: 'tour-verb take' }, done ? '✔' : 'Prendre'),
      el('span', { class: 'tour-what' }, el('b', {}, `${count} ${row.leg.name}`), row.leg.fresh ? ' (les plus récents)' : '',
        el('small', {}, `dans ${row.where.name} · `, el('b', { class: 'tour-date' }, lookFor(row.leg))),
        refused.length ? el('small', { class: 'tour-refused' }, refused.map((iid) => tour.refused[iid]).filter((v, i, a) => a.indexOf(v) === i).join(' ; ')) : ''),
      el('span', { class: 'tour-count' }, done ? '' : `${taken}/${count}`)));
  }
  for (const leg of stop.drop) {
    const count = leg.iids.length;
    const held = leg.iids.filter((iid) => itemState(iid) === 'hand').length;
    const placed = leg.iids.filter((iid) => itemState(iid) === 'done').length;
    const done = placed + leg.iids.filter((iid) => itemState(iid) === 'refused').length === count;
    const where = isStock(leg.to) ? (leg.storage ? `au stock, dans ${leg.storage.name} ou un autre rangement` : 'au stock')
      : `dans ${leg.to.name}`;
    let status = held ? `${held} dans vos mains : scannez l'étiquette de ${isStock(leg.to) ? 'un rangement' : leg.to.name}`
      : placed ? `${placed}/${count} posés` : `à prendre d'abord dans ${tourPlaceName(leg.from)}`;
    if (done) status = '';
    rows.push(el('div', { class: 'tour-row' + (done ? ' done' : held ? ' ready' : '') },
      el('span', { class: 'tour-verb drop' }, done ? '✔' : 'Poser'),
      el('span', { class: 'tour-what' }, el('b', {}, `${count} ${leg.name}`), ` ${where}`, status ? el('small', {}, status) : '',
        held && isStock(leg.to) ? el('button', { type: 'button', class: 'text-link', onclick: () => tourDrop(null, leg.key) },
          'Posé au stock sans rangement') : ''),
      el('span', { class: 'tour-count' }, '')));
  }
  const finished = stop.take.every((row) => row.iids.every((iid) => itemState(iid) !== 'todo'))
    && stop.drop.every((leg) => leg.iids.every((iid) => ['done', 'refused'].includes(itemState(iid))));
  return el('section', { class: 'tour-stop' + (finished ? ' done' : '') },
    el('h4', {}, '📍 ', stop.root, finished ? el('small', {}, ' fini') : ''), ...rows);
}

async function restartTour() {
  if (tour.hands.length && !await confirmDialog('Repartir des échanges à jour ?',
    `Les ${nb(tour.hands.length, 'item')} de vos mains seront oubliés : reposez-les là où vous les avez pris.`, 'Repartir')) return;
  await loadStock(); // échanges du moment
  tourReset();
  if (!state.forecast || !(state.forecast.transfers || []).length) { appBack(closeSearch); return; }
  tour.plan = buildTourPlan(state.forecast);
  tourChanged();
}

// fin de la tournee : le scanner se ferme, retour la ou on l'avait ouverte, échanges à jour (ceux faits disparaissent)
async function endTour() {
  tourReset();
  appBack(closeSearch);
  await loadStock();
}

function tourChanged() {
  tourDrawer.version += 1;
  tourSave();
  if (state.homePage === 'stock' && state.homeView === 'transfers') renderStock();
  if (searchOpen() && search.hooks === tourHooks) renderSearch();
}

function putBack(iids) {
  tour.hands = tour.hands.filter((iid) => !iids.includes(iid));
  tourChanged();
}

// ---- le scanner de la tournée (search.js en mode tournée) -------------------------------------------------------

// rangement du stock d'après son id (les rangements viennent des prévisions)
const storageOf = (id) => (tour.plan.storages || []).find((row) => row.id === id) || null;

function lotName(id) {
  const storage = storageOf(id);
  if (storage) return storage.name;
  for (const leg of tour.plan.legs) for (const place of [leg.to, leg.from]) if (place && place.id === id) return place.name;
  return (vcache.lot(id) || {}).name || 'ce lot';
}

// iids des mains qui vont dans ce lot (id), ou au stock pour un rangement
function handsFor(lotId) {
  const storage = storageOf(lotId);
  return tour.hands.filter((iid) => {
    const leg = legOf(tour.plan.items[iid].leg);
    return storage ? isStock(leg.to) : leg.to && leg.to.id === lotId;
  });
}

// ---- accompagnement : ou en est chaque trajet, et quoi faire ensuite ---------------------------------------------

// un trajet : combien a prendre en tout, combien en main, poses, et ou sont ceux qui restent a prendre
function legProgress(leg) {
  const todo = leg.iids.filter((iid) => itemState(iid) === 'todo');
  const where = todo.length ? tour.plan.items[todo[0]].where : null;
  return { total: leg.iids.length, held: leg.iids.filter((iid) => itemState(iid) === 'hand').length,
    todo: todo.length, where: where ? where.name : '' };
}

// ou poser un trajet : le lot d'arrivee, ou un rangement du stock (celui ou ce type se range d'habitude)
const destText = (leg) => (isStock(leg.to) ? (leg.storage ? `au stock (${leg.storage.name} ou un autre rangement)` : 'au stock')
  : `dans ${leg.to.name}`);

// Ce que dit un item des mains quand on le (re)scanne, ou ce qu'on vient de prendre : tout est pris, on va le poser ;
// sinon combien il en reste a prendre, et ou. after : apres l'avoir pris (il n'est pas encore dans les mains)
function legStep(leg, after = 0) {
  const p = legProgress(leg);
  const held = p.held + after;
  const todo = p.todo - after;
  if (todo > 0) return { text: `${held}/${p.total} ${leg.name} en main : encore ${todo} à prendre dans ${p.where} (${lookFor(leg)})`, ready: false };
  return { text: `${held === p.total ? 'Tout est pris' : `${held} ${leg.name} en main`} : à poser ${destText(leg)}`, ready: true };
}

// Prochaine etape, en tete du tiroir : d'abord finir de prendre un trajet commence, puis poser ce qui est complet
// (ou prendre aussi ce qui reste au meme endroit), sinon par ou commencer
function nextSteps() {
  const steps = [];
  const groups = handsGroups();
  for (const { leg } of groups) {
    const p = legProgress(leg);
    if (p.todo) steps.push(`Prenez encore ${p.todo} ${leg.name} dans ${p.where}, ${lookFor(leg)}`);
  }
  for (const { leg, iids } of groups) {
    if (!legProgress(leg).todo) steps.push(`Allez poser ${iids.length} ${leg.name} ${destText(leg)} : scannez son étiquette`);
  }
  // un echange commence (un de ses trajets en main ou pose) : son autre trajet vient « ensuite » (Hippolyte,
  // 2026-12-13), avant tout le reste
  const waiting = tour.plan.legs.filter((leg) => !groups.some((g) => g.leg === leg) && legProgress(leg).todo);
  const then = waiting.find(cycleStarted);
  if (then) {
    const p = legProgress(then);
    steps.push(`Ensuite, prenez ${p.todo} ${then.name} dans ${p.where}, ${lookFor(then)}`);
  } else if (!groups.length) {
    const leg = waiting[0];
    if (leg) {
      const p = legProgress(leg);
      steps.push(`Commencez par prendre ${p.todo} ${leg.name} dans ${p.where}, ${lookFor(leg)}`);
    }
  } else {
    // au meme endroit que ce qu'on a en main, il reste autre chose a prendre : autant le prendre avant d'y aller
    const roots = new Set(groups.map(({ iids }) => placeRoot(tour.plan.items[iids[0]].where)));
    const more = waiting.find((leg) => leg.iids.some((iid) =>
      itemState(iid) === 'todo' && roots.has(placeRoot(tour.plan.items[iid].where))));
    if (more) {
      const p = legProgress(more);
      steps.push(`Au passage, ${p.todo} ${more.name} aussi à prendre dans ${p.where}, ${lookFor(more)}`);
    }
  }
  return steps;
}

// Un item du meme type et de la meme date qu'un item a prendre le remplace : dans un sac qui en a plusieurs, on prend
// n'importe lequel a cette date (Hippolyte, 2026-12-13). Rend l'item prevu qu'il remplace, ou null.
function sameDateTodo(iid) {
  if (tour.plan.items[iid]) return null;
  const prefix = iid.slice(0, 14); // type (6) + peremption (8)
  return Object.keys(tour.plan.items).find((planned) => planned.slice(0, 14) === prefix && itemState(planned) === 'todo') || null;
}

// remplace l'item prevu par celui qu'on a pris, dans son trajet
function swapPlanned(planned, iid) {
  const row = tour.plan.items[planned];
  const leg = legOf(row.leg);
  leg.iids = leg.iids.map((value) => (value === planned ? iid : value));
  delete tour.plan.items[planned];
  tour.plan.items[iid] = { ...row, swapped: planned };
}

// L'item pris a la place est-il bien la ou l'echange l'attend (le lot d'origine, ou le stock) ? Sinon il repart des
// mains et l'item prevu revient. Hors connexion : la pose le verifiera (transfers/move refuse ce qui vient d'ailleurs).
async function checkSwapped(iid) {
  let item;
  try { item = await api(`items/${encodeURIComponent(iid)}/`); } catch (e) { return; }
  const row = tour.plan.items[iid];
  if (!row || !row.swapped || itemState(iid) !== 'hand') return;
  const leg = legOf(row.leg);
  const here = item.location ? item.last_location : null;
  const inStock = !here || here.storage;
  const ok = item.status === 'active' && (isStock(leg.from) ? inStock : !!here && here.id === leg.from.id);
  if (ok) return;
  tour.hands = tour.hands.filter((value) => value !== iid);
  leg.iids = leg.iids.map((value) => (value === iid ? row.swapped : value));
  delete tour.plan.items[iid];
  tour.plan.items[row.swapped] = { leg: row.leg, where: row.where };
  toast(`Pas celui-là : ce ${leg.name} est ${inStock ? 'au stock' : `dans ${here.name}`}, reposez-le`, true);
  tourChanged();
}

const tourHooks = {
  modes: true,
  match(scan) {
    if (scan.kind === 'item' && !tour.plan.items[scan.id]) {
      const planned = sameDateTodo(scan.id);
      if (!planned) return null;
      const leg = legOf(tour.plan.items[planned].leg);
      return { kind: 'item', id: scan.id, level: 'ok', word: 'PRIS', label: legStep(leg, 1).text, tour: 'take', swap: planned };
    }
    if (scan.kind === 'item' && tour.plan.items[scan.id]) {
      const st = itemState(scan.id);
      if (st === 'todo' || st === 'hand') {
        // pris (ou deja en main, rescanne plus tard) : ce qui reste a prendre, ou ou aller le poser
        const leg = legOf(tour.plan.items[scan.id].leg);
        const step = legStep(leg, st === 'todo' ? 1 : 0);
        return { kind: 'item', id: scan.id, level: 'ok', word: st === 'todo' ? 'PRIS' : 'EN MAIN', label: step.text,
          tour: st === 'todo' ? 'take' : 'held' };
      }
      return null;
    }
    if (!['lot', 'seal'].includes(scan.kind)) return null;
    const name = lotName(scan.id);
    // pose qui vient de se faire, etiquette encore devant la camera : « POSÉ »
    if (tour.lastDrop && tour.lastDrop.id === scan.id && Date.now() - tour.lastDrop.at < 4000) {
      return { kind: 'lot', id: scan.id, level: 'ok', word: 'POSÉ', label: tour.lastDrop.text, tour: 'dropped' };
    }
    const count = handsFor(scan.id).length;
    if (!count) return null;
    return { kind: 'lot', id: scan.id, level: 'ok', word: 'ICI', label: `Pose de ${count} ${pl(count, 'item')} dans ${name}…`, tour: 'drop' };
  },
  found(target) {
    if (target.tour === 'take' && target.swap && itemState(target.swap) === 'todo' && !tour.plan.items[target.id]) {
      swapPlanned(target.swap, target.id);
      tour.hands.push(target.id);
      tourChanged();
      checkSwapped(target.id);
    } else if (target.tour === 'take' && itemState(target.id) === 'todo') {
      tour.hands.push(target.id);
      tourChanged();
    } else if (target.tour === 'drop') {
      tourDrop(target.id);
    }
  },
  describe(scan) {
    if (scan.kind === 'item' && tour.plan.items[scan.id] && itemState(scan.id) === 'done') return 'Déjà posé à sa place';
    if (scan.kind === 'item') {
      // meme type qu'un item a prendre, mais pas la bonne date : laquelle chercher
      const leg = tour.plan.legs.find((row) => row.type === scan.type && legProgress(row).todo)
        || tour.plan.legs.find((row) => row.iids.some((iid) => iid.slice(0, 6) === scan.type && itemState(iid) === 'todo'));
      if (leg) return `Pas cette date (${dateText(scan.peremption)}) : prenez ${lookFor(leg)}`;
    }
    if (['lot', 'seal'].includes(scan.kind)) {
      const name = lotName(scan.id);
      return tour.hands.length ? `Rien dans vos mains ne va dans ${name}` : `${name} : prenez d'abord les items`;
    }
    return null;
  },
  island() {
    const left = tourLeft().length;
    return [el('small', {}, 'Échanges'), el('b', {}, tour.hands.length ? `🤲 ${tour.hands.length} dans vos mains` : 'Mains vides'),
      el('span', {}, left ? leftText(left, Object.keys(tour.plan.items).length) : 'Tout est à sa place')];
  },
  idle() {
    const [first, ...rest] = nextSteps();
    return el('div', { class: 'tour-next' }, el('span', { class: 'tour-next-kicker' }, 'Prochaine étape'),
      first || 'Scannez un item à prendre', ...rest.map((text) => el('small', {}, text)),
      el('small', {}, 'L\'ordre est libre : scannez ce qui vous arrange.'));
  },
  // ligne d'etat du scanner : dans la tete du tiroir (search.js renderSearch)
  drawer: (line) => renderTourDrawer(line),
};

// Pose dans un lot (id de l'étiquette scannée) ou au stock sans rangement (null, un trajet) les items des mains qui
// y vont. Enregistré tout de suite ; un item qui n'est plus où l'échange l'attendait est refusé (déjà déplacé).
async function tourDrop(lotId, legKey = '') {
  if (tour.busy) return;
  const iids = lotId ? handsFor(lotId) : tour.hands.filter((iid) => tour.plan.items[iid].leg === legKey);
  if (!iids.length) return;
  const from = {};
  for (const iid of iids) {
    const leg = legOf(tour.plan.items[iid].leg);
    from[iid] = isStock(leg.from) ? null : leg.from.id;
  }
  tour.busy = true;
  try {
    const result = await api('transfers/move/', { user: badge(), items: iids, from, lot: lotId, labels: lotId ? [lotId] : [] });
    const moved = result.moved || [];
    tour.done.push(...moved);
    if (lotId && moved.length) {
      tour.lastDrop = { id: lotId, at: Date.now(), text: `${nb(moved.length, 'item posé', 'items posés')} dans ${lotName(lotId)}` };
      // etiquette encore a l'ecran (douchette : pas d'image suivante pour le redire) : « POSÉ » tout de suite
      if (searchOpen() && search.current && search.current.id === lotId) Object.assign(search.current, { word: 'POSÉ', label: tour.lastDrop.text, tour: 'dropped' });
    }
    for (const row of result.refused || []) tour.refused[row.iid] = row.reason;
    tour.hands = tour.hands.filter((iid) => !moved.includes(iid) && !tour.refused[iid]);
    const refused = (result.refused || []).length;
    toast(moved.length ? `✔ ${nb(moved.length, 'item posé', 'items posés')}${refused ? ` (${refused} refusé${refused > 1 ? 's' : ''})` : ''}`
      : 'Aucun item posé : ' + (result.refused || []).map((row) => row.reason).join(', '), !moved.length);
  } catch (e) {
    toast('Échange : ' + e.message, true);
  } finally {
    tour.busy = false;
    tourChanged();
  }
}

// ---- la page Échanges : un échange par carte, une ligne chacun ---------------------------------------------------

function renderTransfers(parts) {
  const forecast = state.forecast;
  if (!forecast) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'stock' ? 'Chargement…' : 'Prévisions indisponibles.'));
    return;
  }
  const transfers = forecast.transfers || [];
  const hidden = forecast.transfers_hidden || [];
  if (!tour.plan) tourLoad();
  const going = tour.plan && (tour.hands.length || tour.done.length) && tourLeft().length;
  if (!transfers.length && !going) {
    parts.push(el('div', { class: 'banner ok' }, '✔ Rien ne périme sans servir : aucun échange à faire.'));
    if (hidden.length) parts.push(hiddenNote(hidden, forecast.transfers_min_value));
    return;
  }
  parts.push(el('p', { class: 'hint' }, 'Des items périmeraient sans servir là où ils sont. On les échange avec des plus '
    + 'récents d\'un endroit où ils serviront avant leur date : chaque lot garde le même contenu.'));
  parts.push(el('button', { type: 'button', class: 'primary big tour-start', onclick: () => startTour() },
    '🔁 ', going ? `Reprendre les échanges (${tour.hands.length} dans vos mains)` : 'Faire les échanges'));
  for (const group of transfers) {
    for (const move of group.moves) parts.push(transferCard(group, move));
  }
  if (hidden.length) parts.push(hiddenNote(hidden, forecast.transfers_min_value));
}

function transferCard(group, move) {
  const count = move.take.length;
  const sealed = group.source.sealed;
  const lot = group.source.id;
  const value = move.value != null ? ` · évite de jeter ${String(move.value.toFixed(2)).replace('.', ',')} €` : '';
  return el('div', { class: 'transfer-card' + (sealed ? ' bad' : '') },
    el('div', { class: 'transfer-line' }, el('b', {}, `${count} ${move.type_name}`),
      el('span', { class: 'hint' }, `avant le ${fmtDate(move.before || group.before)}`)),
    el('div', { class: 'transfer-places' },
      el(lot ? 'button' : 'span', { type: lot ? 'button' : null, class: lot ? 'text-link' : '',
        onclick: lot ? () => openFiche('lot', lot) : null }, group.source.path),
      el('span', { class: 'transfer-arrow', 'aria-label': 'échangé avec' }, '⇄'),
      el(move.target.id ? 'button' : 'span', { type: move.target.id ? 'button' : null, class: move.target.id ? 'text-link' : '',
        onclick: move.target.id ? () => openFiche('lot', move.target.id) : null }, move.target.path)),
    sealed ? el('div', { class: 'sub' }, '🔒 Lot scellé : à ouvrir pour l\'échange') : '',
    el('details', { class: 'transfer-why' }, el('summary', {}, 'Pourquoi ?' + value),
      el('p', {}, (move.reason || '').replace(/^Pourquoi : /, '')),
      el('ol', {}, ...(move.steps || []).map((step) => el('li', {}, step)))));
}

function hiddenNote(hidden, minValue) {
  const value = String(Number(minValue || 0).toFixed(2)).replace('.', ',');
  return el('details', { class: 'transfer-hidden hint' },
    el('summary', {}, `${nb(hidden.length, 'type')} avec des échanges trop petits pour valoir le déplacement`),
    el('p', {}, `Ils évitent de jeter moins de ${value} € (réglage du poste : Règles du serveur).`),
    el('ul', {}, ...hidden.map((row) => el('li', {}, `${row.name} : ${nb(row.saved, 'item')}, ${String(row.value.toFixed(2)).replace('.', ',')} €`))));
}
