/* QRProtec - front web : bac a sable des lots (outil de debug des admins, page pour l'ordinateur). */
'use strict';

// Bac a sable (Hippolyte, 2026-12-07) : les lots existants dessines comme des sacs ouverts sur la table, pour
// preparer des vérifs de test. Le bac a sable garde le PHYSIQUE (ou est vraiment chaque item : dans quel sac, sur la
// table, a la poubelle, au stock), la base garde ce que l'APP CROIT. Au depart les deux sont identiques ; on retire,
// deplace ou remet des items a la souris, puis « ▶ Scanner ce sac » affiche les etiquettes de ce qui est
// physiquement dans le sac, a scanner au telephone dans une vraie vérif. La base est relue a la fin de chaque vérif
// (suivi en direct) : chaque item dit alors l'ecart entre le physique et ce que l'app en a deduit (absent, manque,
// compte utilise, pris dans un autre lot), et « Depuis le début » les consommations enregistrees.
// L'etat est garde dans ce navigateur (localStorage) ; les vérifs vont dans la vraie base (base de debug).
// Page faite pour un grand ecran : le telephone sert de douchette.

const SANDBOX_KEY = 'qrprotec.sandbox';
const SANDBOX_MIN_WIDTH = 900;  // en dessous : page pour l'ordinateur
const SANDBOX_SLOTS_MAX = 12;   // cases vides dessinees au plus par ligne d'attendu
const SANDBOX_UNDO_MAX = 50;
const SANDBOX_RELOAD_MS = 1200; // relecture de la base apres une vérif validee (le temps que tout soit enregistre)
// ce que la base dit d'un item hors service, vu du bac a sable
const SANDBOX_GONE = { missing: 'disparu (utilisé)', out: 'sorti du stock', loose: 'hors lot', replaced: 'remplacé',
  deleted: 'supprimé' };
const SANDBOX_PLACES = { table: 'Sur la table', trash: 'Poubelle', stock: 'Stock, hors rangement' };

const sandbox = {
  base: null,        // {iid: [statut, lot, manques]} : la base au debut du bac a sable (physique de depart)
  moves: {},         // {iid: place} : deplacements a la main (id de lot, 'stock', 'table', 'trash')
  started: '',       // debut du bac a sable (ISO)
  root: '',          // lot global affiche au centre
  selected: new Set(),
  undo: [],          // [{iid: place d'avant (undefined : celle de depart)}]
  open: new Set(),   // rangements deplies (colonne de droite)
  dragging: false,
  reloadTimer: 0,
  sessions: new Map(), // vérifs en direct deja vues validees (id -> done)
};

(function sandboxRestore() {
  try {
    const saved = JSON.parse(localStorage.getItem(SANDBOX_KEY) || 'null');
    if (saved && saved.base) Object.assign(sandbox, { base: saved.base, moves: saved.moves || {}, started: saved.started || '',
      root: saved.root || '' });
  } catch (e) { /* stockage bloque ou illisible : nouveau bac a sable */ }
}());

function sandboxSave() {
  try {
    localStorage.setItem(SANDBOX_KEY, JSON.stringify({ base: sandbox.base, moves: sandbox.moves, started: sandbox.started,
      root: sandbox.root }));
  } catch (e) { toast('Bac à sable : impossible de l\'enregistrer dans ce navigateur.', true); }
}

// Physique de depart = la base du moment (items en place seulement : dans leur lot, ou au stock)
function sandboxReset() {
  sandbox.base = Object.fromEntries(debug.data.items.map((item) => [item.iid, [item.status, item.lot, item.missed || 0]]));
  sandbox.moves = {};
  sandbox.undo = [];
  sandbox.selected.clear();
  sandbox.started = new Date().toISOString();
  sandboxSave();
}

// ---- Ou est l'item : physiquement (bac a sable), et pour l'app (base)

const sandboxItem = (iid) => debug.data.items.find((item) => item.iid === iid);
const sandboxDbPlace = (item) => (item.status === 'active' ? item.lot || 'stock' : null);

function sandboxPlace(item) {
  if (Object.prototype.hasOwnProperty.call(sandbox.moves, item.iid)) return sandbox.moves[item.iid];
  const base = sandbox.base && sandbox.base[item.iid];
  if (!base) return sandboxDbPlace(item); // arrive apres le debut (reception…) : la ou la base le met
  return base[0] === 'active' ? base[1] || 'stock' : null; // hors service au depart : pas sur la table
}

const sandboxPlaceName = (place) => SANDBOX_PLACES[place] || (debug.lots.get(place) || {}).name || place;

// Ecart entre le physique et l'app, pour un item physiquement a `place` : {level, text} ou null (d'accord)
function sandboxGap(item, place) {
  const db = sandboxDbPlace(item);
  if (!db) {
    // sorti du sac (table, poubelle) et compte disparu ou sorti par l'app : d'accord, c'est la consommation
    const gone = SANDBOX_GONE[item.status] || item.status;
    return { level: place === 'trash' || place === 'table' ? 'used' : 'bad', text: `L'app le dit ${gone}`, short: `app : ${gone}` };
  }
  const missed = item.missed ? ` (manqué ×${item.missed})` : '';
  if (db === place) {
    return item.missed ? { level: 'warn', text: `L'app ne l'a pas vu à ${nb(item.missed, 'vérif')}`, short: `app : manqué ×${item.missed}` } : null;
  }
  return { level: 'warn', text: `L'app le croit dans ${sandboxPlaceName(db)}${missed}`, short: `app : ${sandboxPlaceName(db)}${item.missed ? ` ×${item.missed}` : ''}` };
}

// Index des items par place physique, et des items que l'app croit dans un lot sans qu'ils y soient (fantomes)
function sandboxIndex() {
  const at = new Map();
  const ghosts = new Map();
  for (const item of debug.data.items) {
    const place = sandboxPlace(item);
    if (place) {
      if (!at.has(place)) at.set(place, []);
      at.get(place).push(item);
    }
    const db = sandboxDbPlace(item);
    if (db && db !== place) {
      if (!ghosts.has(db)) ghosts.set(db, []);
      ghosts.get(db).push(item);
    }
  }
  return { at, ghosts };
}

// ---- Deplacements

function sandboxMove(iids, place) {
  const before = {};
  let moved = 0;
  for (const iid of iids) {
    const item = sandboxItem(iid);
    if (!item || sandboxPlace(item) === place) continue;
    before[iid] = sandbox.moves[iid];
    sandbox.moves[iid] = place;
    moved += 1;
  }
  if (!moved) return;
  sandbox.undo.push(before);
  if (sandbox.undo.length > SANDBOX_UNDO_MAX) sandbox.undo.shift();
  sandbox.selected.clear();
  sandboxSave();
  renderSandbox();
}

function sandboxUndo() {
  const before = sandbox.undo.pop();
  if (!before) return;
  for (const [iid, place] of Object.entries(before)) {
    if (place === undefined) delete sandbox.moves[iid]; else sandbox.moves[iid] = place;
  }
  sandboxSave();
  renderSandbox();
}

// Tous les items physiquement dans un lot (pas ses sous-lots) -> sur la table
function sandboxEmpty(lot, index) {
  sandboxMove((index.at.get(lot.id) || []).map((item) => item.iid), 'table');
}

// Poids d'un item dans une ligne d'attendu : 1 pour son type, ce qu'il remplit pour un sous-type (unites, Bandes L)
function sandboxWeight(need, item) {
  if (item.type === need.type) return 1;
  return need.fills && need.fills[item.type] ? need.fills[item.type] : 0;
}

// Remet dans le lot de quoi remplir ses attendus, pris sur la table puis au stock (rangements compris) : items
// valides seulement (ni perimes, ni desactives), les plus proches de leur peremption d'abord
function sandboxFill(lot, index) {
  const content = index.at.get(lot.id) || [];
  const taken = new Set();
  const pool = ['table', 'stock', ...debug.data.lots.filter((row) => row.storage && row.active).map((row) => row.id)]
    .flatMap((place) => index.at.get(place) || [])
    .filter((item) => !(item.alerts || []).some((alert) => alert.level === 'bad'))
    .sort((a, b) => (a.peremption || '9999').localeCompare(b.peremption || '9999'));
  for (const need of lot.needs || []) {
    let have = content.reduce((sum, item) => sum + sandboxWeight(need, item), 0);
    for (const item of pool) {
      if (have >= need.quantity) break;
      const weight = sandboxWeight(need, item);
      if (!weight || taken.has(item.iid)) continue;
      taken.add(item.iid);
      have += weight;
    }
  }
  if (!taken.size) { toast('Rien à prendre sur la table ou au stock pour compléter ce lot.'); return; }
  sandboxMove([...taken], lot.id);
  toast(`${nb(taken.size, 'item remis', 'items remis')} dans ${lot.name}.`);
}

// ---- Suite a scanner : comme debugLotSequence, avec le contenu PHYSIQUE du lot

function sandboxEntry(item, place) {
  const entry = debugItemEntry(item);
  entry.lines = [entry.lines[0], entry.lines[1], `Physiquement : ${sandboxPlaceName(place)}`];
  return entry;
}

function sandboxSequence(lot, deep, index) {
  const entries = [];
  const walk = (row, root) => {
    const seal = deep && row.sealed && row.codes.find((code) => code.kind === 'seal');
    const key = row.codes.find((code) => code.kind === 'key');
    if (key && (root || (!row.hidden && !seal))) entries.push(debugLotEntry(row, key));
    if (seal) { entries.push(debugLotEntry(row, seal)); return; }
    entries.push(...(index.at.get(row.id) || []).map((item) => sandboxEntry(item, row.id)));
    entries.push(...debugLotCounts(row).map((count) => debugCountEntry(row, count)));
    if (deep) (debug.children.get(row.id) || []).forEach((child) => walk(child, false));
  };
  walk(lot, true);
  return entries;
}

function sandboxPlay(lot, deep, index) {
  const entries = sandboxSequence(lot, deep, index);
  playDebug(`${lot.name} : ${deep ? 'avec les sous-lots' : 'contenu physique'}`, entries);
}

// ---- Suivi en direct (live.js) : les vérifs en cours sur un lot, base relue a la fin de chacune

function sandboxWatch(message) {
  if (state.homePage !== 'sandbox') return;
  const session = message.type === 'update' ? message.session : null;
  const finished = (session && session.done && !sandbox.sessions.get(session.id)) || message.type === 'remove';
  if (session) sandbox.sessions.set(session.id, !!session.done);
  if (finished) {
    clearTimeout(sandbox.reloadTimer);
    sandbox.reloadTimer = setTimeout(loadDebug, SANDBOX_RELOAD_MS);
  }
  if (!sandbox.dragging) renderSandbox();
}

function sandboxLive(lot) {
  const session = [...watch.sessions.values()].find((row) => row.lot && row.lot.id === lot.id);
  if (!session) return '';
  const text = session.done ? '✓ Vérif validée'
    : `📡 Vérif en cours · ${nb(session.count, 'scan')}${session.remaining ? `, ${session.remaining} à scanner` : ''}`;
  return el('span', { class: 'sbx-live' + (session.done ? ' done' : '') }, text);
}

// ---- Consommations depuis le debut : la base de depart comparee a la base relue

function sandboxSince() {
  const groups = { used: new Map(), missed: new Map(), moved: new Map(), back: new Map() };
  const add = (group, item) => group.set(item.type_name, (group.get(item.type_name) || 0) + 1);
  for (const item of debug.data.items) {
    const base = sandbox.base && sandbox.base[item.iid];
    if (!base) continue;
    const [status, lot, missed] = base;
    if (status === 'active' && item.status !== 'active') add(groups.used, item);
    else if (status !== 'active' && item.status === 'active') add(groups.back, item);
    else if (status === 'active' && lot !== item.lot) add(groups.moved, item);
    else if (status === 'active' && (item.missed || 0) > missed) add(groups.missed, item);
  }
  return groups;
}

// Ecarts a corriger par une vérif : items dont l'app ne sait pas encore ou ils sont vraiment
const sandboxDisagrees = (item, place) => {
  const gap = sandboxGap(item, place);
  return !!gap && gap.level !== 'used';
};

function sandboxGapCount() {
  return debug.data.items.filter((item) => {
    const place = sandboxPlace(item);
    return place && sandboxDisagrees(item, place);
  }).length;
}

// ---- Dessin

function sandboxTile(item, place, { ghost = false, name = false } = {}) {
  const gap = ghost ? null : sandboxGap(item, place);
  const level = debugAlertLevel(debugItemAlerts(item).filter((alert) => alert.level !== 'off'));
  const date = item.peremption ? fmtDate(item.peremption) : '';
  const info = [item.type_name, item.short, date && `Périme le ${date}`, ...(item.alerts || []).map((alert) => alert.text),
    ghost ? `Absent : l'app le croit encore ici${item.missed ? ` (manqué à ${nb(item.missed, 'vérif')})` : ''}, physiquement : ${
      sandboxPlaceName(sandboxPlace(item) || '') || 'hors service'}` : '', gap ? gap.text : '']
    .filter(Boolean).join('\n');
  const tile = el('div', {
    class: ['sbx-tile', level, ghost ? 'ghost' : '', sandbox.selected.has(item.iid) ? 'selected' : '', gap ? `gap-${gap.level}` : '']
      .filter(Boolean).join(' '),
    draggable: 'true', 'data-iid': item.iid, title: info,
  },
  name ? el('b', {}, item.type_name) : '',
  el('span', {}, item.short),
  date ? el('span', { class: 'hint' }, date) : '',
  ghost ? el('i', {}, item.missed ? `manqué ×${item.missed}` : 'absent') : '',
  gap ? el('i', {}, gap.short) : '');
  return tile;
}

// Contenu d'un lot : une ligne par attendu (items en place, cases vides de ce qui manque, fantomes que l'app croit
// encore la), regroupees par emplacement, puis ce qui est en plus
function sandboxNeedRows(lot, index) {
  const items = [...(index.at.get(lot.id) || [])];
  const ghosts = [...(index.ghosts.get(lot.id) || [])];
  const rows = [];
  let place = null;
  for (const need of lot.needs || []) {
    const mine = items.filter((item) => sandboxWeight(need, item));
    mine.forEach((item) => items.splice(items.indexOf(item), 1));
    const lost = ghosts.filter((item) => sandboxWeight(need, item));
    lost.forEach((item) => ghosts.splice(ghosts.indexOf(item), 1));
    const have = mine.reduce((sum, item) => sum + sandboxWeight(need, item), 0);
    // cases vides de ce qui manque, moins celles des fantomes (absents que l'app croit encore la)
    const believed = lost.reduce((sum, item) => sum + sandboxWeight(need, item), 0);
    const missing = need.unit ? 0 : Math.min(SANDBOX_SLOTS_MAX, Math.max(0, need.quantity - have - believed));
    const ok = have >= need.quantity;
    if (need.location && need.location !== place) {
      place = need.location;
      rows.push(el('div', { class: 'sbx-loc' }, need.location));
    }
    rows.push(el('div', { class: 'sbx-need' + (ok ? ' ok' : need.optional ? ' optional' : ' short') },
      el('div', { class: 'sbx-need-name' }, el('b', {}, need.name),
        el('span', { class: 'sbx-count' }, `${have}/${need.quantity}${need.unit ? ' ' + need.unit : ''}`),
        need.optional ? el('span', { class: 'hint' }, 'facultatif') : ''),
      el('div', { class: 'sbx-tiles' },
        ...mine.map((item) => sandboxTile(item, lot.id, { name: item.type !== need.type })),
        ...Array.from({ length: missing }, () => el('div', { class: 'sbx-slot', title: `Il manque : ${need.name}` })),
        ...lost.map((item) => sandboxTile(item, lot.id, { ghost: true, name: item.type !== need.type })))));
  }
  if (items.length || ghosts.length) {
    rows.push(el('div', { class: 'sbx-need extra' },
      el('div', { class: 'sbx-need-name' }, el('b', {}, (lot.needs || []).length ? 'En plus' : 'Contenu'),
        el('span', { class: 'sbx-count' }, String(items.length))),
      el('div', { class: 'sbx-tiles' }, ...items.map((item) => sandboxTile(item, lot.id, { name: true })),
        ...ghosts.map((item) => sandboxTile(item, lot.id, { ghost: true, name: true })))));
  }
  if (!rows.length && !(debug.children.get(lot.id) || []).length) rows.push(el('p', { class: 'hint' }, 'Vide.'));
  return rows;
}

function sandboxBag(lot, index) {
  const children = debug.children.get(lot.id) || [];
  const physical = (index.at.get(lot.id) || []).length;
  return el('section', { class: 'sbx-bag' + (lot.sealed ? ' sealed' : '') + (lot.virtual ? ' virtual' : ''), 'data-drop': lot.id },
    el('header', {},
      el('div', { class: 'sbx-bag-title' }, el('b', {}, lot.name),
        el('span', { class: 'hint' }, ` ${lot.type_name}${lot.sealed ? ` · scellé${lot.seal_number ? ' n° ' + lot.seal_number : ''}` : ''}`),
        sandboxLive(lot)),
      el('div', { class: 'sbx-bag-actions' },
        lot.virtual ? '' : el('button', { type: 'button', class: 'play', title: 'Étiquette du lot puis ce qui est physiquement dedans',
          onclick: () => sandboxPlay(lot, false, index) }, '▶ Scanner'),
        children.length ? el('button', { type: 'button', class: 'play', title: 'Vérif en cascade, avec le contenu physique de chaque sous-lot',
          onclick: () => sandboxPlay(lot, true, index) }, '▶ Avec les sous-lots') : '',
        (lot.needs || []).length ? el('button', { type: 'button', title: 'Remettre ce qui manque, pris sur la table puis au stock',
          onclick: () => sandboxFill(lot, index) }, 'Compléter') : '',
        physical ? el('button', { type: 'button', title: 'Sortir tout son contenu (pas celui des sous-lots) sur la table',
          onclick: () => sandboxEmpty(lot, index) }, 'Vider') : '')),
    ...sandboxNeedRows(lot, index),
    children.length ? el('div', { class: 'sbx-children' }, ...children.map((child) => sandboxBag(child, index))) : '');
}

// Tuiles d'une zone (table, poubelle, stock), regroupees par type
function sandboxZoneTiles(items, place) {
  if (!items.length) return [el('p', { class: 'hint' }, 'Vide.')];
  const groups = groupBy([...items].sort((a, b) => debugCollator.compare(a.type_name, b.type_name)), (item) => item.type_name);
  return [...groups].map(([name, list]) => el('div', { class: 'sbx-group' },
    el('div', { class: 'sbx-need-name' }, el('b', {}, name), el('span', { class: 'sbx-count' }, String(list.length))),
    el('div', { class: 'sbx-tiles' }, ...list.map((item) => sandboxTile(item, place)))));
}

function sandboxZone(place, title, items, { foldable = false, actions = [] } = {}) {
  const open = !foldable || sandbox.open.has(place);
  const gaps = items.filter((item) => sandboxDisagrees(item, place)).length;
  return el('section', { class: `sbx-zone sbx-${place in SANDBOX_PLACES ? place : 'storage'}`, 'data-drop': place },
    el('header', {},
      foldable ? el('button', { type: 'button', class: 'debug-name', onclick: () => {
        if (sandbox.open.has(place)) sandbox.open.delete(place); else sandbox.open.add(place);
        renderSandbox();
      } }, open ? '▾ ' : '▸ ', el('b', {}, title)) : el('b', {}, title),
      el('span', { class: 'sbx-count' }, String(items.length)),
      gaps ? el('span', { class: 'sbx-gap-chip' }, `${gaps} ${pl(gaps, 'écart')}`) : '',
      ...actions),
    open ? el('div', {}, ...sandboxZoneTiles(items, place)) : '');
}

function sandboxSinceParts() {
  const groups = sandboxSince();
  const titles = { used: 'Comptés disparus (utilisés)', missed: 'Manqués à une vérif (pas encore comptés utilisés)', moved: 'Changés de lot',
    back: 'Revenus en service' };
  const parts = Object.entries(groups).filter(([, group]) => group.size).map(([key, group]) => el('div', { class: `sbx-since ${key}` },
    el('b', {}, titles[key]),
    el('ul', {}, ...[...group].map(([name, count]) => el('li', {}, `${count} × ${name}`)))));
  return parts.length ? parts : [el('p', { class: 'hint' }, 'Rien d\'enregistré depuis le début du bac à sable.')];
}

function sandboxRoots() {
  return debug.data.lots.filter((lot) => lot.active && !lot.storage && !lot.stock
    && !(lot.parent && debug.lots.get(lot.parent) && debug.lots.get(lot.parent).active));
}

function sandboxSubtree(lot) {
  const ids = [lot.id];
  (debug.children.get(lot.id) || []).forEach((child) => ids.push(...sandboxSubtree(child)));
  return ids;
}

function renderSandbox() {
  const view = $('#home-sandbox');
  if (!view || state.homePage !== 'sandbox') return;
  if (!isAdmin()) { view.replaceChildren(el('p', {}, 'Réservé aux administrateurs : scannez votre carte de connexion.')); return; }
  if (state.lotSandbox === false) { // reglage du serveur (poste, Règles du serveur)
    view.replaceChildren(el('div', { class: 'sbx-narrow' }, el('p', {}, el('b', {}, 'Debug des étiquettes désactivé dans les réglages du serveur.')),
      el('p', { class: 'hint' }, 'Il se réactive au poste : Réglages > Règles du serveur.')));
    return;
  }
  if (window.innerWidth < SANDBOX_MIN_WIDTH) {
    view.replaceChildren(el('div', { class: 'sbx-narrow' }, el('p', {}, el('b', {}, 'Page faite pour un écran d\'ordinateur.')),
      el('p', { class: 'hint' }, 'Ouvrez le bac à sable sur l\'ordinateur (Outil de debug > Étiquettes > Bac à sable) et '
        + 'scannez avec ce téléphone les codes qu\'il affiche.')));
    return;
  }
  if (!debug.data) {
    view.replaceChildren(el('p', { class: 'hint' }, debug.error || 'Chargement…'));
    return;
  }
  if (!sandbox.base) sandboxReset();
  const scrolls = [...view.querySelectorAll('.sbx-scroll')].map((node) => node.scrollTop);
  const index = sandboxIndex();
  const roots = sandboxRoots();
  if (!roots.some((lot) => lot.id === sandbox.root)) sandbox.root = roots.length ? roots[0].id : '';
  const root = debug.lots.get(sandbox.root);
  const gaps = sandboxGapCount();
  // rangements du stock (le lot « Stock » lui-meme seulement s'il contient quelque chose)
  const storages = debug.data.lots.filter((lot) => lot.active && lot.storage && (!lot.stock || (index.at.get(lot.id) || []).length));
  const count = (ids) => ids.reduce((sum, id) => sum + (index.at.get(id) || []).length, 0);
  view.replaceChildren(el('div', { class: 'sbx' },
    el('div', { class: 'sbx-top' },
      el('p', { class: 'hint' }, 'Glissez les items d\'un sac à l\'autre, sur la table ou à la poubelle (Suppr : poubelle, '
        + 'T : table, Ctrl+Z : annuler, Ctrl+clic : plusieurs). « ▶ Scanner » affiche ce qui est physiquement dans le sac, '
        + 'à scanner au téléphone dans une vraie vérif : la base est relue à la fin de la vérif.'),
      el('div', { class: 'sbx-top-actions' },
        el('span', { class: 'sbx-gap-chip' + (gaps ? '' : ' none') }, gaps ? `${gaps} ${pl(gaps, 'écart')} avec l'app` : 'App à jour'),
        el('button', { type: 'button', disabled: sandbox.undo.length ? null : '', onclick: sandboxUndo }, icon('undo'), 'Annuler'),
        el('button', { type: 'button', onclick: loadDebug }, icon('refresh'), debug.loading ? 'Lecture…' : 'Relire la base'),
        el('button', { type: 'button', onclick: async () => {
          if (await confirmDialog('Repartir de la base ?', 'Chaque item revient là où l\'app le croit : les déplacements du bac '
            + 'à sable et le décompte « Depuis le début » sont oubliés.', 'Repartir de la base', 'warning')) { sandboxReset(); renderSandbox(); }
        } }, 'Repartir de la base'))),
    el('div', { class: 'sbx-body' },
      el('nav', { class: 'sbx-lots sbx-scroll' }, el('h3', {}, 'Lots'),
        ...roots.map((lot) => el('button', { type: 'button', 'data-drop': lot.id,
          class: 'sbx-lot' + (lot.id === sandbox.root ? ' active' : ''),
          onclick: () => { sandbox.root = lot.id; sandboxSave(); renderSandbox(); $('#home-pages').scrollTop = 0; } },
        el('b', {}, lot.name), el('span', { class: 'hint' }, `${lot.type_name} · ${nb(count(sandboxSubtree(lot)), 'item')}`),
        sandboxLive(lot)))),
      el('main', { class: 'sbx-main' }, root ? sandboxBag(root, index) : el('p', { class: 'hint' }, 'Aucun lot.')),
      el('aside', { class: 'sbx-side sbx-scroll' },
        sandboxZone('table', 'Sur la table', index.at.get('table') || [],
          { actions: (index.at.get('table') || []).length ? [el('button', { type: 'button', class: 'sbx-small',
            onclick: () => sandboxMove((index.at.get('table') || []).map((item) => item.iid), 'trash') }, 'Tout jeter')] : [] }),
        sandboxZone('trash', 'Poubelle', index.at.get('trash') || [], { foldable: true }),
        el('h3', {}, 'Stock'),
        sandboxZone('stock', 'Hors rangement', index.at.get('stock') || [], { foldable: true }),
        ...storages.map((lot) => sandboxZone(lot.id, lot.name, index.at.get(lot.id) || [], { foldable: true })),
        el('h3', {}, 'Depuis le début', el('span', { class: 'hint' }, sandbox.started ? ` · ${fmtDateTime(sandbox.started)}` : '')),
        ...sandboxSinceParts()))));
  view.querySelectorAll('.sbx-scroll').forEach((node, i) => { if (scrolls[i]) node.scrollTop = scrolls[i]; });
}

// ---- Souris et clavier (un seul jeu d'ecouteurs sur la page, qui est redessinee)

function sandboxSetup() {
  const view = $('#home-sandbox');
  if (!view) return;
  view.addEventListener('click', (event) => {
    const tile = event.target.closest('.sbx-tile');
    if (!tile) return;
    const iid = tile.dataset.iid;
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      if (sandbox.selected.has(iid)) sandbox.selected.delete(iid); else sandbox.selected.add(iid);
    } else {
      const only = sandbox.selected.size === 1 && sandbox.selected.has(iid);
      sandbox.selected.clear();
      if (!only) sandbox.selected.add(iid);
    }
    renderSandbox();
  });
  // double clic : son etiquette en grand (a scanner seule)
  view.addEventListener('dblclick', (event) => {
    const tile = event.target.closest('.sbx-tile');
    const item = tile && sandboxItem(tile.dataset.iid);
    if (item) playDebug(item.type_name, [sandboxEntry(item, sandboxPlace(item) || '')]);
  });
  view.addEventListener('dragstart', (event) => {
    const tile = event.target.closest('.sbx-tile');
    if (!tile) return;
    if (!sandbox.selected.has(tile.dataset.iid)) { sandbox.selected.clear(); sandbox.selected.add(tile.dataset.iid); }
    sandbox.dragging = true;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', [...sandbox.selected].join('\n'));
  });
  const target = (event) => event.target.closest('[data-drop]');
  const clearOver = () => view.querySelectorAll('.drop-over').forEach((node) => node.classList.remove('drop-over'));
  view.addEventListener('dragover', (event) => {
    const zone = target(event);
    if (!zone || !sandbox.dragging) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (!zone.classList.contains('drop-over')) { clearOver(); zone.classList.add('drop-over'); }
  });
  view.addEventListener('dragleave', (event) => { if (!view.contains(event.relatedTarget)) clearOver(); });
  view.addEventListener('drop', (event) => {
    const zone = target(event);
    clearOver();
    if (!zone) return;
    event.preventDefault();
    sandbox.dragging = false;
    sandboxMove(event.dataTransfer.getData('text/plain').split('\n').filter(Boolean), zone.dataset.drop);
  });
  view.addEventListener('dragend', () => { clearOver(); if (sandbox.dragging) { sandbox.dragging = false; renderSandbox(); } });
  document.addEventListener('keydown', (event) => {
    if (state.homePage !== 'sandbox' || !inHome() || $('#debug-player').open || event.target.closest('input, textarea, dialog')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); sandboxUndo(); return; }
    if (!sandbox.selected.size) return;
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); sandboxMove([...sandbox.selected], 'trash'); }
    else if (event.key.toLowerCase() === 't' && !event.ctrlKey && !event.metaKey) sandboxMove([...sandbox.selected], 'table');
    else if (event.key === 'Escape') { sandbox.selected.clear(); renderSandbox(); }
  });
  window.addEventListener('resize', () => { if (state.homePage === 'sandbox') renderSandbox(); });
}
sandboxSetup();
