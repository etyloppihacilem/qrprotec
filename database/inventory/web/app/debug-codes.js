/* QRProtec - front web : outil de debug des codes (admins). */
'use strict';

// Outil de debug des codes (admins) : page cachee de l'accueil, ouverte par 5 appuis rapides sur « État des
// stocks » de la Gestion de la TECH (comme le mode developpeur d'Android). Affiche le code de toutes les etiquettes
// que le poste a pu imprimer (items, lots, scelles, paquets ; jamais les badges), seul ou en suite a passer
// vite a la douchette. Le serveur (api/debug/codes/) refuse tout autre role : la page cachee n'est pas la securite.

const DEBUG_TAPS = 5;
const DEBUG_TAP_MS = 700;               // ecart maximal entre deux appuis
const DEBUG_SPEEDS = [300, 500, 750, 1000, 1500, 3000]; // suite automatique : un code toutes les … ms
const DEBUG_SPEED_KEY = 'qrprotec.debug-speed';
const DEBUG_SEARCH_MAX = 150;           // resultats affiches d'une recherche
const DEBUG_STATUS = { active: 'En place', ...ITEM_STATUS };
const DEBUG_CHIPS = { public: 'Publique', key: 'Clé', seal: 'Scellé', sealopen: 'Ouverture' };
const DEBUG_COUNT_KINDS = { count: 'Étiquette de comptage', stockcount: 'Étiquette de comptage du stock' };
const DEBUG_STYLES = { qr: 'QR code', small: 'QR réduit', barcode: 'Code-barres' };

const debug = {
  data: null,         // {lots, items, packs} de api/debug/codes/
  loading: false,
  error: '',
  query: '',          // recherche de l'onglet Étiquettes
  guestComment: null, // carte dont le commentaire est en cours de modification (matricule)
  guestNewComment: '', // commentaire de la prochaine carte creee
  cardQuery: '',      // recherche des secouristes de l'onglet Cartes (connexion de depannage)
  tab: 'cards',       // onglet affiche : 'cards' (cartes, en premier), 'codes' (etiquettes des lots, items...) ou 'ux'
  open: new Set(),    // lots et groupes deplies (liste de leurs items)
  built: '',          // etat de la page deja dessine (le champ de recherche garde le focus aux autres render())
  player: null,       // {title, entries, index, auto, barcode} : code affiche en grand (auto : 0 ou ms)
  speed: 1500,        // vitesse de la suite automatique (ms), gardee d'une fois a l'autre
  timer: 0,
  wakeLock: null,
  qr: new Map(),      // images des QR deja calcules
  lots: new Map(), byLot: new Map(), children: new Map(),
};
let debugTaps = { count: 0, at: 0 };
const DEBUG_TAB_KEY = 'qrprotec.debug-tab';
try {
  if (['codes', 'ux'].includes(localStorage.getItem(DEBUG_TAB_KEY))) debug.tab = localStorage.getItem(DEBUG_TAB_KEY);
  const speed = Number(localStorage.getItem(DEBUG_SPEED_KEY));
  if (DEBUG_SPEEDS.includes(speed)) debug.speed = speed;
} catch (e) { /* stockage bloque */ }

function debugTap() {
  if (!isAdmin()) return;
  const now = Date.now();
  debugTaps = { count: now - debugTaps.at < DEBUG_TAP_MS ? debugTaps.count + 1 : 1, at: now };
  const left = DEBUG_TAPS - debugTaps.count;
  if (left > 0) {
    if (left <= 2) toast(`Plus que ${nb(left, 'appui')} pour l'outil de debug des codes`);
    return;
  }
  debugTaps = { count: 0, at: 0 };
  showHome('debug');
}

async function loadDebug() {
  if (!isAdmin() || debug.loading) return;
  debug.loading = true;
  debug.error = '';
  renderDebugPage();
  try {
    const [data, guests] = await Promise.all([api('debug/codes/', { user: badge() }),
      api('debug/guest-cards/', { user: badge() }).catch(() => null)]);
    debug.data = data;
    if (data.codes === false) state.lotSandbox = false; // debug des etiquettes coupe : le serveur n'envoie aucun code
    debug.guests = guests ? guests.cards : null;
    debugIndex();
  } catch (e) {
    debug.error = e.message;
    if (sessionLost(e)) { state.user = null; save(); }
  } finally {
    debug.loading = false;
    render();
  }
}

function debugIndex() {
  debug.lots = new Map(debug.data.lots.map((lot) => [lot.id, lot]));
  debug.byLot = new Map();
  debug.children = new Map();
  for (const item of debug.data.items) {
    if (item.status !== 'active') continue;
    if (!debug.byLot.has(item.lot)) debug.byLot.set(item.lot, []);
    debug.byLot.get(item.lot).push(item);
  }
  for (const lot of debug.data.lots) {
    if (!lot.parent || !lot.active) continue;
    if (!debug.children.has(lot.parent)) debug.children.set(lot.parent, []);
    debug.children.get(lot.parent).push(lot);
  }
}

// ---- Codes a afficher : {code, kind, title, lines, barcode, alerts, pause}
// alerts : mentions en couleur de ce qui est scanne ({level, text}, level bad = rouge, invalide ; warn = orange ;
// off = gris, hors service), pour savoir pendant un test ce que la vérif doit en dire
// pause : code qui attend une réponse à la douchette (tâches à cocher, nombre à saisir) : la suite automatique
// s'y arrête, Suivant la relance

function debugItemAlerts(item) {
  const alerts = [...(item.alerts || [])];
  if (item.status !== 'active') alerts.unshift({ level: 'off', text: DEBUG_STATUS[item.status] || item.status });
  return alerts;
}

function debugItemEntry(item) {
  const lot = debug.lots.get(item.lot);
  const place = item.status !== 'active' ? DEBUG_STATUS[item.status] || item.status
    : lot ? lot.name : 'Stock, hors rangement';
  return {
    code: item.code,
    barcode: item.style === 'barcode',
    kind: `${item.tasks ? 'Étiquette de tâches' : "Étiquette d'item"} · ${DEBUG_STYLES[item.style] || item.style}`,
    title: item.type_name,
    lines: [item.short, item.peremption ? `Périme le ${fmtDate(item.peremption)}` : 'Sans péremption', place],
    alerts: debugItemAlerts(item),
    pause: !!item.tasks,
  };
}

// Mentions en couleur, en pastilles (lecteur, liste de la suite, lignes d'items de la page)
const debugAlertChips = (alerts) => (alerts || []).map((alert) => el('span', { class: `debug-alert ${alert.level}`, title: alert.text }, alert.text));
const debugAlertLevel = (alerts) => ['bad', 'warn', 'off'].find((level) => (alerts || []).some((alert) => alert.level === level)) || '';

function debugLotEntry(lot, code) {
  return {
    code: code.code,
    kind: code.label,
    title: lot.name,
    lines: [`${lot.type_name} · ${lot.id}`, lot.sealed ? 'Scellé' + (lot.seal_number ? ` n° ${lot.seal_number}` : '') : ''].filter(Boolean),
    alerts: lot.active ? [] : [{ level: 'off', text: 'Lot désactivé' }],
  };
}

// Etiquette de comptage « Combien de … ? » collee dans un emplacement du lot (items comptes : sucres, gobelets), ou
// dans un rangement pour le compte du stock
function debugCountEntry(lot, count) {
  return {
    code: count.code,
    kind: DEBUG_COUNT_KINDS[count.kind] || 'Étiquette de comptage',
    title: count.question,
    lines: [[lot.name, count.location].filter(Boolean).join(' · '),
      count.kind === 'stockcount' ? 'Compte de tout le stock (gestion, admin)'
        : count.required ? `Minimum attendu : ${count.required}` : 'Rien d\'exigé'],
    alerts: lot.active ? [] : [{ level: 'off', text: 'Lot désactivé' }],
    pause: true,
  };
}

// Etiquettes de comptage du contenu d'un lot, a scanner comme ses items : celles du compte du stock (rangement)
// n'appartiennent a aucune vérif, elles restent hors des suites
const debugLotCounts = (lot) => (lot.counts || []).filter((count) => count.kind === 'count');

function debugPackEntry(pack) {
  return {
    code: pack.code,
    kind: 'Paquet scellé',
    title: `${pack.type_name} ×${pack.count}`,
    lines: [pack.id, pack.peremption ? `Périme le ${fmtDate(pack.peremption)}` : 'Sans péremption',
      pack.opened ? 'Déjà ouvert' : 'Fermé'],
    alerts: [pack.expired ? { level: 'bad', text: 'Périmé' } : null, pack.opened ? { level: 'off', text: 'Déjà ouvert' } : null].filter(Boolean),
  };
}

// Suite d'un lot : son etiquette cle (valable partout, poste et web), puis ses items et ses etiquettes de comptage
// (comme des items : a la vérif, chacune ouvre le compteur de ses items comptes) ; avec les sous-lots, chacun
// suit avec son etiquette cle et ses items, dans l'ordre de l'arbre (comme une vérif en cascade). Dans la cascade,
// un lot scelle ne montre que l'etiquette de son scelle (c'est tout ce que la vérif demande, sans l'ouvrir) : ni
// cle, ni contenu, ni sous-lots ; lance seul, sa cle puis son scelle. Un lot de referentiel (virtual) n'a pas
// d'etiquette, un lot cache dans la cascade (hidden) non plus : seulement leurs sous-lots.
function debugLotSequence(lot, deep) {
  const entries = [];
  const walk = (row, root) => {
    const seal = deep && row.sealed && row.codes.find((code) => code.kind === 'seal');
    const key = row.codes.find((code) => code.kind === 'key');
    if (key && (root || (!row.hidden && !seal))) entries.push(debugLotEntry(row, key));
    if (seal) {
      entries.push(debugLotEntry(row, seal));
      return;
    }
    entries.push(...(debug.byLot.get(row.id) || []).map(debugItemEntry));
    entries.push(...debugLotCounts(row).map((count) => debugCountEntry(row, count)));
    if (deep) (debug.children.get(row.id) || []).forEach((child) => walk(child, false));
  };
  walk(lot, true);
  return entries;
}

// ---- Affichage en grand

// version = 0 : la plus petite qui contient le code ; sinon version imposee (plus de modules, meme contenu)
function debugQr(code, version = 0) {
  const key = `${version}|${code}`;
  if (!debug.qr.has(key)) {
    const qr = qrcode(version, 'M');
    qr.addData(code);
    qr.make();
    debug.qr.set(key, qr.createDataURL(8, 32)); // marge blanche de 4 modules
  }
  return el('img', { class: 'debug-qr', src: debug.qr.get(key), alt: code });
}

// Version (taille en modules) du plus petit QR code qui contient ce code
const debugQrVersions = new Map();
function debugQrVersion(code) {
  if (!debugQrVersions.has(code)) {
    const qr = qrcode(0, 'M');
    qr.addData(code);
    qr.make();
    debugQrVersions.set(code, (qr.getModuleCount() - 17) / 4);
  }
  return debugQrVersions.get(code);
}

// Code 128 (jeu B) de l'iid court, comme les etiquettes code-barres du poste (table de web/code128.js, chargee
// seulement quand le serveur a vu passer des codes-barres)
function debugBarcode(text) {
  const patterns = window.Code128.PATTERNS;
  const values = [104, ...[...text].map((char) => char.charCodeAt(0) - 32)];
  const check = values.reduce((sum, value, index) => sum + value * (index || 1), 0) % 103;
  let x = 10;
  let bars = '';
  [...[...values, check, 106].map((value) => patterns[value]).join('')].forEach((width, index) => {
    if (index % 2 === 0) bars += `<rect x="${x}" y="0" width="${width}" height="1"/>`;
    x += Number(width);
  });
  const box = el('div', { class: 'debug-barcode' });
  box.innerHTML = `<svg viewBox="0 0 ${x + 10} 1" preserveAspectRatio="none" shape-rendering="crispEdges">${bars}</svg>`;
  return box;
}

function playDebug(title, entries, code = '') {
  if (!entries.length) { toast('Rien à afficher.'); return; }
  const index = Math.max(0, entries.findIndex((entry) => entry.code === code));
  // tous les QR codes d'une suite ont le meme nombre de modules (celui du plus long) : d'un code a l'autre, les
  // carres gardent la meme taille a l'ecran, le telephone qui scanne n'a pas a refaire la mise au point
  const version = Math.max(...entries.map((entry) => debugQrVersion(entry.code)));
  debug.player = { title, entries, index, auto: 0, paused: false, barcode: true, version };
  clearInterval(debug.timer);
  renderDebugPlayer();
  const dialog = $('#debug-player');
  if (!dialog.open) dialog.showModal();
  if ('wakeLock' in navigator && !debug.wakeLock) {
    navigator.wakeLock.request('screen').then((lock) => { debug.wakeLock = lock; }, () => {});
  }
}

function debugStep(step) {
  const player = debug.player;
  if (!player) return;
  const next = player.index + step;
  if (next < 0 || next >= player.entries.length) {
    if (player.auto) debugAuto(0);
    return;
  }
  debugGo(next, step > 0);
}

// Va au code index de la suite. Suite automatique en route : elle se met en pause sur un code qui attend une réponse
// à la douchette (tâches, comptage), le temps d'y répondre ; en pause, avancer à la main (Suivant, appui sur le code,
// ligne plus bas) la relance depuis le code suivant, au rythme choisi ; reculer la laisse en pause
function debugGo(index, forward) {
  const player = debug.player;
  player.index = index;
  if (player.auto) {
    if (player.entries[index].pause) {
      clearInterval(debug.timer);
      player.paused = true;
    } else if (player.paused && forward) {
      player.paused = false;
      debugAutoTimer(player.auto);
    }
  }
  renderDebugPlayer();
}

function debugAutoTimer(delay) {
  clearInterval(debug.timer);
  debug.timer = setInterval(() => debugStep(1), delay);
}

// Lancee sur un code à tâches ou de comptage, la suite part tout de suite : c'est l'arrivée sur un tel code qui l'arrête
function debugAuto(delay) {
  clearInterval(debug.timer);
  debug.player.auto = delay;
  debug.player.paused = false;
  if (delay) debugAutoTimer(delay);
  renderDebugPlayer();
}

// Vitesse choisie : gardee pour la prochaine fois, et la suite (re)part a cette vitesse (en pause, elle y reste)
function debugSpeed(delay) {
  debug.speed = delay;
  try { localStorage.setItem(DEBUG_SPEED_KEY, String(delay)); } catch (e) { /* stockage bloque */ }
  if (debug.player.paused) {
    debug.player.auto = delay;
    renderDebugPlayer();
  } else debugAuto(delay);
}

const debugSeconds = (delay) => `${String(delay / 1000).replace('.', ',')} s`;

function debugPlayerClosed() {
  clearInterval(debug.timer);
  debug.player = null;
  if (debug.wakeLock) { debug.wakeLock.release().catch(() => {}); debug.wakeLock = null; }
}

function renderDebugPlayer() {
  const player = debug.player;
  if (!player) return;
  const entry = player.entries[player.index];
  const count = player.entries.length;
  const canBarcode = entry.barcode && !!window.Code128;
  const close = () => $('#debug-player').close();
  const level = debugAlertLevel(entry.alerts);
  // place fixe pour chaque partie (code, mentions, lignes d'info) : Précédent / Suivant ne bougent jamais,
  // quel que soit le code affiche (QR court ou long, code-barres, nombre de lignes)
  const lines = [...entry.lines, '', '', ''].slice(0, 3);
  $('#debug-player').replaceChildren(
    el('div', { class: 'debug-head' },
      el('div', {}, el('b', {}, player.title), count > 1 ? el('div', { class: 'hint' }, `${player.index + 1} / ${count}`,
        player.paused ? el('b', { class: 'debug-paused' }, ' · ⏸ Auto en pause') : '') : ''),
      el('button', { type: 'button', 'aria-label': 'Fermer', onclick: close }, '✕')),
    el('div', { class: `debug-code ${level}`, title: count > 1 ? 'Toucher pour passer au suivant' : '',
      onclick: count > 1 ? () => debugStep(1) : null },
    canBarcode && player.barcode ? debugBarcode(entry.code) : debugQr(entry.code, player.version)),
    el('div', { class: 'debug-alerts', role: 'status' }, ...debugAlertChips(entry.alerts)),
    el('div', { class: 'debug-info' },
      el('div', { class: 'hint' }, entry.kind),
      el('b', {}, entry.title),
      ...lines.map((line) => el('div', {}, line || '\u00a0')),
      el('code', {}, entry.code)),
    count > 1 ? el('div', { class: 'debug-nav' },
      el('button', { type: 'button', disabled: player.index === 0 ? '' : null, onclick: () => debugStep(-1) }, '◀ Précédent'),
      el('button', { type: 'button', class: player.auto ? 'active' : '', onclick: () => debugAuto(player.auto ? 0 : debug.speed) },
        player.auto ? '■ Stop' : '▶ Auto'),
      el('button', { type: 'button', class: 'primary', disabled: player.index === count - 1 ? '' : null,
        onclick: () => debugStep(1) }, player.paused ? 'Reprendre ▶' : 'Suivant ▶')) : '',
    count > 1 ? el('div', { class: 'debug-speeds', role: 'group', 'aria-label': 'Vitesse de la suite automatique' },
      el('span', { class: 'hint' }, 'Auto :'),
      ...DEBUG_SPEEDS.map((delay) => el('button', { type: 'button',
        class: (player.auto ? player.auto === delay : debug.speed === delay) ? 'active' : '',
        'aria-pressed': String(player.auto === delay), onclick: () => debugSpeed(delay) }, debugSeconds(delay)))) : '',
    count > 1 || canBarcode ? el('button', { type: 'button', class: 'text-link', style: canBarcode ? '' : 'visibility: hidden',
      onclick: () => { player.barcode = !player.barcode; renderDebugPlayer(); } },
    player.barcode ? 'Afficher en QR code' : 'Afficher le code-barres') : '', // place gardee : la liste ne bouge pas
    count > 1 ? el('ol', { class: 'debug-seq' }, ...player.entries.map((row, index) => el('li', {
      class: index === player.index ? 'active' : '',
      onclick: () => debugGo(index, index > player.index),
    }, el('span', {}, row.title), el('span', { class: 'hint' }, ` ${row.pause ? '⏸ ' : ''}${row.kind.split(' · ')[0]} · ${row.lines[0] || ''}`),
    ...debugAlertChips(row.alerts)))) : '');
  // seule la liste du bas defile jusqu'au code en cours : le code affiche en haut reste en place
  const list = $('#debug-player .debug-seq');
  const active = list && list.querySelector('li.active');
  if (active) {
    const box = list.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    list.scrollTop += row.top - box.top - (box.height - row.height) / 2;
  }
}

// ---- Page de choix

// Texte cherche : un code scanne (douchette dans le champ, URL ou iid court) est ramene a son identifiant
function debugNeedle(raw) {
  const text = raw.trim();
  if (!text) return '';
  const scan = parseCode(text);
  if (scan.kind === 'count') return (scan.lot || scan.types[0] || text).toLowerCase(); // comptage : son lot (ou type)
  return (scan.kind !== 'unknown' && scan.kind !== 'user' && scan.id ? scan.id : text).toLowerCase();
}

const debugMatch = (needle, ...fields) => fields.some((field) => field && String(field).toLowerCase().includes(needle));

function debugItemRow(item, title, entries) {
  return el('button', { type: 'button', class: 'debug-item', onclick: () => playDebug(title, entries(), item.code) },
    el('span', {}, item.type_name),
    el('span', { class: 'hint' }, ` ${item.short}${item.peremption ? ' · ' + fmtDate(item.peremption) : ''}`),
    ...debugAlertChips(debugItemAlerts(item)));
}

function debugCountRow(lot, count, title, entries) {
  const entry = debugCountEntry(lot, count);
  return el('button', { type: 'button', class: 'debug-item', onclick: () => playDebug(title, entries(), count.code) },
    el('span', {}, count.question),
    el('span', { class: 'hint' }, ` ${[count.kind === 'stockcount' ? 'Comptage du stock' : 'Comptage', count.location]
      .filter(Boolean).join(' · ')}`),
    ...debugAlertChips(entry.alerts));
}

function debugToggle(key) {
  if (debug.open.has(key)) debug.open.delete(key); else debug.open.add(key);
  renderDebugResults();
}

function debugLotRow(lot, depth = lot.depth) {
  const items = debug.byLot.get(lot.id) || [];
  const counts = lot.counts || [];
  const contentCount = items.length + debugLotCounts(lot).length; // etiquettes de comptage comprises, comme des items
  const deep = (debug.children.get(lot.id) || []).length ? debugLotSequence(lot, true) : [];
  const open = debug.open.has(lot.id);
  const content = () => debugLotSequence(lot, false);
  const foldable = items.length || counts.length;
  return el('div', { class: 'debug-lot' + (lot.active ? '' : ' off'), style: `--depth: ${Math.min(depth, 6)}` },
    el('button', { type: 'button', class: 'debug-name', onclick: foldable ? () => debugToggle(lot.id) : null },
      foldable ? (open ? '▾ ' : '▸ ') : '', el('b', {}, lot.name),
      el('span', { class: 'hint' }, ` ${lot.type_name} · ${nb(items.length, 'item')}`
        + (counts.length ? ` · ${nb(counts.length, 'comptage', 'comptages')}` : '') + (lot.sealed ? ' · scellé' : ''))),
    el('div', { class: 'debug-chips' },
      ...lot.codes.map((code) => el('button', { type: 'button', onclick: () => playDebug(lot.name, [debugLotEntry(lot, code)]) },
        icon('qr'), code.kind === 'key' && lot.storage ? 'Rangement' : DEBUG_CHIPS[code.kind] || code.label)),
      contentCount ? el('button', { type: 'button', class: 'play', onclick: () => playDebug(`${lot.name} : contenu`, content()) },
        `▶ Contenu (${contentCount})`) : '',
      deep.length ? el('button', { type: 'button', class: 'play', onclick: () => playDebug(`${lot.name} : avec les sous-lots`, deep) },
        `▶ Avec les sous-lots (${deep.length})`) : ''),
    open ? el('div', { class: 'debug-items' }, ...items.map((item) => debugItemRow(item, `${lot.name} : contenu`, content)),
      ...counts.map((count) => (count.kind === 'count' ? debugCountRow(lot, count, `${lot.name} : contenu`, content)
        : debugCountRow(lot, count, lot.name, () => [debugCountEntry(lot, count)])))) : '');
}

// Groupe d'items (stock hors rangement par type, items sortis par statut) : ▶ pour tous, depliable
function debugGroup(key, title, items) {
  const open = debug.open.has(key);
  const entries = () => items.map(debugItemEntry);
  return el('div', { class: 'debug-lot' },
    el('button', { type: 'button', class: 'debug-name', onclick: () => debugToggle(key) },
      open ? '▾ ' : '▸ ', el('b', {}, title), el('span', { class: 'hint' }, ` ${nb(items.length, 'item')}`)),
    el('div', { class: 'debug-chips' },
      el('button', { type: 'button', class: 'play', onclick: () => playDebug(title, entries()) }, `▶ Tous (${items.length})`)),
    open ? el('div', { class: 'debug-items' }, ...items.map((item) => debugItemRow(item, title, entries))) : '');
}

function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

// Connexion de depannage : un QR code temporaire par secouriste (pas sa carte), cree a la demande. Les secouristes
// (souvent 40 et plus) en liste triee par ordre alphabetique, avec sa recherche : seule la liste se redessine a la
// frappe, le champ garde le focus.
const debugCollator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
const debugFold = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const debugUserMatch = (user, needle) => !needle || [user.name, user.matricule, user.fonction]
  .some((field) => debugFold(field).includes(debugFold(needle)));

function debugUserRow(user) {
  return el('button', { type: 'button', class: 'debug-user' + (user.pin_blocked ? ' off' : ''),
    disabled: user.pin_blocked ? '' : null, title: user.pin_blocked ? 'PIN bloqué : réinitialisez-le d\'abord' : '',
    onclick: () => showTempLogin(user) },
  icon('badge'),
  el('span', { class: 'debug-user-name' }, el('b', {}, user.name),
    el('span', { class: 'hint' }, [user.fonction, user.matricule].filter(Boolean).join(' · ')
      + (user.pin_blocked ? ' · PIN bloqué' : ''))),
  el('span', { class: 'debug-user-go', 'aria-hidden': 'true' }, '›'));
}

function debugUsersList(box, count, users) {
  const needle = debug.cardQuery.trim();
  const shown = users.filter((user) => debugUserMatch(user, needle));
  box.replaceChildren(...(shown.length ? shown.map(debugUserRow)
    : [el('p', { class: 'hint' }, needle ? 'Aucun secouriste trouvé.' : 'Aucun secouriste.')]));
  count.textContent = needle ? `${nb(shown.length, 'trouvé', 'trouvés')} sur ${users.length}` : nb(users.length, 'secouriste');
}

function debugUsersParts() {
  const users = [...(debug.data.users || [])].sort((a, b) => debugCollator.compare(a.name, b.name)
    || debugCollator.compare(a.matricule, b.matricule));
  const count = el('div', { class: 'hint debug-user-count' });
  const box = el('div', { class: 'debug-users' });
  const search = el('input', { type: 'search', class: 'debug-search', enterkeyhint: 'search', autocomplete: 'off',
    placeholder: 'Chercher un secouriste (prénom, fonction, matricule)' });
  search.value = debug.cardQuery;
  search.addEventListener('input', () => { debug.cardQuery = search.value; debugUsersList(box, count, users); box.scrollTop = 0; });
  // Entree : un seul secouriste trouve, son QR code s'affiche
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const needle = debug.cardQuery.trim();
    const found = users.filter((user) => debugUserMatch(user, needle) && !user.pin_blocked);
    if (needle && found.length === 1) showTempLogin(found[0]);
  });
  const parts = [el('h3', {}, 'Connexion de dépannage'),
    el('p', { class: 'hint' }, 'Un secouriste a oublié sa carte : touchez son nom et faites-lui scanner le QR code. '
      + 'Il vaut 1h ; le téléphone qui le scanne reste connecté 24h. Pas de QR code pour les administrateurs. '
      + 'Ses passkeys s\'y affichent aussi, pour les supprimer.'),
    search, count, box];
  debugUsersList(box, count, users);
  return parts;
}

async function showTempLogin(user) {
  const dialog = $('#temp-login');
  const body = $('#temp-login-body');
  body.replaceChildren(el('h2', {}, user.name), el('p', { class: 'hint' }, 'Création du QR code…'));
  if (!dialog.open) dialog.showModal();
  try {
    const data = await api('debug/temp-login/', { user: badge(), matricule: user.matricule });
    const until = new Date(data.expires);
    body.replaceChildren(
      el('h2', {}, `Connexion de ${data.name}`),
      debugQr(data.url),
      el('p', {}, el('b', {}, 'Scannez ce QR code avec le téléphone du secouriste'),
        ' (dans QRprotec, ou avec l\'appareil photo).'),
      el('p', { class: 'hint' }, `Valable jusqu'à ${until.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`
        + ' (1h). Le téléphone reste connecté 24h, sans carte ni code PIN.'));
  } catch (e) {
    body.replaceChildren(el('h2', {}, user.name), el('p', { class: 'pin-error' }, e.message));
  }
  body.append(await debugPasskeysPart(user));
}

// Passkeys du secouriste (connexion web sans carte ni PIN) : les supprimer retablit la connexion par nom et PIN
// (telephone perdu ou change, passkey a recreer)
async function debugPasskeysPart(user) {
  const box = el('div', { class: 'push-box' });
  const fill = (rows) => {
    box.replaceChildren(el('h3', {}, 'Passkeys'));
    if (!rows.length) { box.append(el('p', { class: 'hint' }, 'Aucune passkey : connexion par carte, ou nom et code PIN.')); return; }
    rows.forEach((row) => box.append(el('p', { class: 'hint' }, `${row.device || 'Passkey'} · créée ${fmtDateTime(row.created, { on: true })}`
      + (row.last_used ? `, utilisée ${fmtDateTime(row.last_used, { on: true })}` : ''))));
    box.append(el('p', { class: 'hint' }, 'Avec une passkey, le nom et le code PIN ne marchent plus pour ce secouriste sur le web (au poste, si) ; sa carte, si.'),
      el('button', { type: 'button', class: 'danger', onclick: async () => {
        if (!await confirmDialog(`Supprimer ${rows.length > 1 ? 'les passkeys' : 'la passkey'} de ${user.name} ?`,
          'Il se connectera de nouveau avec sa carte, ou son nom et son code PIN.', 'Supprimer', 'danger')) return;
        try {
          fill((await api('debug/passkeys/', { user: badge(), matricule: user.matricule, action: 'delete' })).passkeys);
          toast('Passkey supprimée : connexion par nom et PIN rétablie.');
        } catch (e) { toast(e.message, true); }
      } }, icon('trash'), rows.length > 1 ? `Supprimer les ${rows.length} passkeys` : 'Supprimer la passkey'));
  };
  try {
    fill((await api('debug/passkeys/', { user: badge(), matricule: user.matricule })).passkeys);
  } catch (e) {
    box.replaceChildren(el('p', { class: 'pin-error' }, e.message));
  }
  return box;
}
$('#temp-login-close').addEventListener('click', () => $('#temp-login').close());

// Cartes d'invites (secouristes d'une autre antenne sans compte) : une carte creee ici s'affiche en QR code a scanner
// avec le telephone de l'invite, qui donne son nom et son prenom ; a activer dans les 24h, valable 48h ensuite.
// Chaque carte dit l'admin qui l'a creee ; une carte se desactive, activee ou non.
const GUEST_STATE_CLASS = { active: 'ok', unused: '', expired: 'muted', expired_unused: 'muted', disabled: 'muted' };

function guestCardLine(card) {
  const name = card.name || 'Pas encore utilisée';
  const when = card.state === 'active' ? `valable jusqu'à ${fmtDateTime(card.expires)}`
    : card.state === 'unused' && card.activate_before ? `à activer avant ${fmtDateTime(card.activate_before)}`
      : card.state === 'unused' ? `valable ${card.hours}h après la première connexion`
        : card.state === 'expired' ? fmtDateTime(card.expires, { on: true }) : '';
  const button = (label, cls, onclick) => el('button', { type: 'button', class: cls, onclick }, label);
  const actions = [];
  // carte jamais activee : son numero se reprend (nouveau QR code) ; invite deja venu : nouvelle periode
  if (!card.activated && card.state !== 'unused') actions.push(button('Reprendre le numéro', 'secondary', () => showGuestCard('reuse', card)));
  if (card.activated && card.state !== 'active') actions.push(button('Réactiver…', 'secondary', () => reactivateGuestCard(card)));
  const editing = debug.guestComment === card.matricule;
  if (!editing) actions.push(button(card.comment ? 'Commentaire…' : 'Ajouter un commentaire', 'secondary', () => { debug.guestComment = card.matricule; renderDebugResults(); }));
  if (['active', 'unused'].includes(card.state)) actions.push(button('Désactiver', 'danger', () => guestCardAction('disable', card)));
  return el('div', { class: `guest-card ${GUEST_STATE_CLASS[card.state] || ''}` },
    el('div', {}, el('b', {}, name), ' ', el('span', { class: 'hint' }, `· carte ${card.matricule}`),
      editing ? guestCommentEditor(card) : card.comment ? el('div', { class: 'guest-comment' }, `💬 ${card.comment}`) : '',
      card.antenna ? el('div', { class: 'hint' }, `Antenne ${card.antenna}`) : '',
      el('div', { class: 'hint' }, card.state_label + (when ? `, ${when}` : '')),
      el('div', { class: 'hint' }, `Créée ${fmtDateTime(card.created, { on: true })}${card.created_by ? ' par ' + card.created_by : ''}`)),
    actions.length ? el('div', { class: 'guest-card-actions' }, ...actions) : '');
}

const debugLiveGuests = () => (debug.guests || []).filter((card) => ['active', 'unused'].includes(card.state));

function debugGuestParts() {
  const comment = el('input', { type: 'text', class: 'guest-comment-input', id: 'guest-new-comment', maxlength: '120',
    autocomplete: 'off', placeholder: 'Commentaire (facultatif), ex. rangée dans le VPS', value: debug.guestNewComment || '' });
  comment.addEventListener('input', () => { debug.guestNewComment = comment.value; });
  comment.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); createGuestCard(); } });
  const parts = [el('div', { class: 'row-head' }, el('h3', {}, "Cartes d'invités"),
    el('button', { type: 'button', class: 'primary', onclick: createGuestCard }, icon('badge'), 'Créer une carte')),
  comment,
  el('p', { class: 'hint' }, "Le commentaire est pour vous (où la carte est rangée, pour qui…), l'invité ne le voit pas."),
  el('p', { class: 'hint' }, "Pour un secouriste d'une autre antenne sans compte : il scanne le QR code avec son "
    + 'téléphone et donne son nom, son prénom et son antenne. La carte est à activer dans les 24h, puis vaut 48h. '
    + "Le numéro d'une carte jamais activée se reprend ; un invité qui revient se réactive.")];
  if (debug.guests == null) return [...parts, el('p', { class: 'pin-error' }, 'Liste des cartes indisponible : Actualiser.')];
  const live = debugLiveGuests();
  const old = debug.guests.filter((card) => !live.includes(card));
  if (!live.length) parts.push(el('p', { class: 'hint' }, 'Aucune carte en cours.'));
  live.forEach((card) => parts.push(guestCardLine(card)));
  if (old.length) {
    const key = 'guests:old';
    const open = debug.open.has(key);
    parts.push(el('button', { type: 'button', class: 'debug-name', onclick: () => debugToggle(key) },
      open ? '▾ ' : '▸ ', 'Cartes terminées', el('span', { class: 'hint' }, ` ${nb(old.length, 'carte')}`)));
    if (open) old.forEach((card) => parts.push(guestCardLine(card)));
  }
  return parts;
}

// Commentaire des admins sur une carte (« rangée dans le VPS au cas où »), jamais montre a l'invite : saisi sous
// « Créer une carte », modifie en place sur la ligne de la carte (pas de popup)
function createGuestCard() {
  const comment = (debug.guestNewComment || '').trim();
  debug.guestNewComment = '';
  showGuestCard('create', null, null, comment);
}

function guestCommentEditor(card) {
  const input = el('input', { type: 'text', class: 'guest-comment-input', maxlength: '120', autocomplete: 'off',
    value: card.comment || '', placeholder: 'ex. rangée dans le VPS au cas où' });
  const save = () => saveGuestComment(card, input.value.trim());
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); save(); }
    if (event.key === 'Escape') { event.preventDefault(); debug.guestComment = null; renderDebugResults(); }
  });
  setTimeout(() => input.focus(), 0);
  return el('div', { class: 'guest-comment-edit' }, input,
    el('div', { class: 'hint' }, "Pour vous y retrouver ; l'invité ne le voit pas. Vide : effacé."),
    el('div', { class: 'guest-comment-buttons' },
      el('button', { type: 'button', class: 'primary', onclick: save }, 'Enregistrer'),
      el('button', { type: 'button', class: 'secondary', onclick: () => { debug.guestComment = null; renderDebugResults(); } }, 'Annuler')));
}

async function saveGuestComment(card, comment) {
  try {
    const data = await api('debug/guest-cards/', { user: badge(), action: 'comment', matricule: card.matricule, comment });
    debug.guests = data.cards;
    debug.guestComment = null;
    toast(comment ? 'Commentaire enregistré.' : 'Commentaire effacé.');
  } catch (e) {
    toast(e.message, true);
  }
  debugCardsChanged();
}

// Invite qui revient : nouvelle periode (duree a choisir), nouvelle carte a l'ecran, son historique garde
async function reactivateGuestCard(card) {
  const value = await promptDialog({ title: `Réactiver ${card.name}`, ok: 'Réactiver',
    text: "Durée en heures à partir de maintenant. Un nouveau QR code s'affiche : l'ancienne carte ne marchera plus.",
    value: String(card.hours || 48), maxlength: 3 });
  if (value == null) return;
  const hours = parseInt(value, 10);
  if (!(hours >= 1 && hours <= 720)) { toast('Durée : de 1 à 720 heures.', true); return; }
  showGuestCard('reactivate', card, hours);
}

// Carte creee, numero repris ou carte reactivee : son QR code a scanner avec le telephone de l'invite
async function showGuestCard(action, target = null, hours = null, comment = '') {
  const dialog = $('#temp-login');
  const body = $('#temp-login-body');
  body.replaceChildren(el('h2', {}, "Carte d'invité"), el('p', { class: 'hint' }, 'Création de la carte…'));
  if (!dialog.open) dialog.showModal();
  try {
    const data = await api('debug/guest-cards/', { user: badge(), action,
      ...(target ? { matricule: target.matricule } : {}), ...(hours ? { guest_hours: hours } : {}),
      ...(comment ? { comment } : {}) });
    debug.guests = data.cards;
    const card = data.card;
    const back = card.state === 'active';
    body.replaceChildren(
      el('h2', {}, back ? `Carte de ${card.name}` : `Carte d'invité ${card.matricule}`),
      card.comment ? el('p', { class: 'guest-comment' }, `💬 ${card.comment}`) : '',
      debugQr(card.url),
      el('p', {}, el('b', {}, "Scannez ce QR code avec le téléphone de l'invité"),
        ' (dans QRprotec, ou avec l\'appareil photo)', back ? '.' : ' : il donne son nom, son prénom et son antenne.'),
      el('p', { class: 'hint' }, (back ? `Valable jusqu'à ${fmtDateTime(card.expires)}. `
        : `À activer avant ${fmtDateTime(card.activate_before)}, puis valable ${card.hours}h. `)
        + 'Vous pouvez la désactiver à tout moment dans cette page.'));
    debugCardsChanged();
  } catch (e) {
    body.replaceChildren(el('h2', {}, "Carte d'invité"), el('p', { class: 'pin-error' }, e.message));
  }
}

async function guestCardAction(action, card) {
  const who = card.name || `la carte ${card.matricule}`;
  if (action === 'disable' && !await confirmDialog(`Désactiver ${who} ?`,
    card.state === 'active' ? "L'invité est déconnecté tout de suite et la carte ne marche plus." : 'La carte ne marchera plus.',
    'Désactiver')) return;
  try {
    const data = await api('debug/guest-cards/', { user: badge(), action, matricule: card.matricule });
    debug.guests = data.cards;
    toast(action === 'disable' ? 'Carte désactivée.' : 'Carte remise en service.');
  } catch (e) {
    toast(e.message, true);
  }
  debugCardsChanged();
}

// Cartes changees : compteur de l'onglet a jour (page redessinee si besoin), puis la liste
function debugCardsChanged() {
  renderDebugPage();
  renderDebugResults();
}

function debugBrowseParts() {
  const data = debug.data;
  const parts = [el('h3', {}, 'Lots et rangements')];
  data.lots.filter((lot) => lot.active).forEach((lot) => parts.push(debugLotRow(lot)));
  const loose = debug.byLot.get('') || [];
  parts.push(el('h3', {}, 'Stock hors rangement'));
  if (!loose.length) parts.push(el('p', { class: 'hint' }, 'Aucun item.'));
  else {
    const all = () => loose.map(debugItemEntry);
    parts.push(el('div', { class: 'debug-chips' },
      el('button', { type: 'button', class: 'play', onclick: () => playDebug('Stock hors rangement', all()) }, `▶ Tout le stock (${loose.length})`)));
    groupBy(loose, (item) => item.type_name).forEach((items, name) => parts.push(debugGroup('stock:' + name, name, items)));
  }
  const packs = data.packs.filter((pack) => !pack.opened);
  parts.push(el('h3', {}, 'Paquets scellés fermés'));
  if (!packs.length) parts.push(el('p', { class: 'hint' }, 'Aucun paquet fermé.'));
  else {
    parts.push(el('div', { class: 'debug-chips' },
      el('button', { type: 'button', class: 'play', onclick: () => playDebug('Paquets scellés', packs.map(debugPackEntry)) }, `▶ Tous (${packs.length})`),
      ...packs.map((pack) => el('button', { type: 'button', onclick: () => playDebug('Paquets scellés', packs.map(debugPackEntry), pack.code) },
        icon('qr'), `${pack.type_name} ×${pack.count}`))));
  }
  // le reste : items sortis, hors lot, disparus, remplaces, supprimes ; lots desactives ; paquets ouverts
  const others = data.items.filter((item) => item.status !== 'active');
  const offLots = data.lots.filter((lot) => !lot.active);
  const opened = data.packs.filter((pack) => pack.opened);
  if (others.length || offLots.length || opened.length) {
    const key = 'others';
    const open = debug.open.has(key);
    parts.push(el('h3', {}, el('button', { type: 'button', class: 'debug-name', onclick: () => debugToggle(key) },
      open ? '▾ ' : '▸ ', 'Hors service', el('span', { class: 'hint' },
        ` ${nb(others.length, 'item')}, ${nb(offLots.length, 'lot désactivé', 'lots désactivés')}, ${nb(opened.length, 'paquet ouvert', 'paquets ouverts')}`))));
    if (open) {
      groupBy(others, (item) => item.status).forEach((items, status) => parts.push(debugGroup('status:' + status, DEBUG_STATUS[status] || status, items)));
      offLots.forEach((lot) => parts.push(debugLotRow(lot, 0)));
      if (opened.length) {
        parts.push(el('div', { class: 'debug-chips' }, ...opened.map((pack) => el('button', { type: 'button',
          onclick: () => playDebug('Paquets ouverts', opened.map(debugPackEntry), pack.code) }, icon('qr'), `${pack.type_name} ×${pack.count}`))));
      }
    }
  }
  return parts;
}

function debugSearchParts(needle) {
  const data = debug.data;
  // un lot est trouve aussi par les items comptes de ses etiquettes de comptage (« sucres »)
  const lots = data.lots.filter((lot) => debugMatch(needle, lot.id, lot.name, lot.type_name, lot.seal_number,
    ...(lot.counts || []).flatMap((count) => count.types)));
  const items = data.items.filter((item) => debugMatch(needle, item.iid, item.short, item.type_name, item.type));
  const packs = data.packs.filter((pack) => debugMatch(needle, pack.id, pack.type_name));
  const users = (data.users || []).filter((user) => debugMatch(needle, user.name, user.matricule));
  if (!lots.length && !items.length && !packs.length && !users.length) return [el('p', { class: 'hint' }, 'Aucun code trouvé.')];
  const parts = [];
  // les secouristes (QR de connexion de depannage) sont dans l'onglet Cartes : un lien y mene, la recherche suit
  if (users.length) {
    parts.push(el('button', { type: 'button', class: 'debug-to-cards', onclick: () => { debug.cardQuery = debug.query; debugTabSet('cards'); } },
      icon('badge'), `${nb(users.length, 'secouriste trouvé', 'secouristes trouvés')} : connexion de dépannage dans l'onglet Cartes`));
  }
  if (lots.length) {
    parts.push(el('h3', {}, nb(lots.length, 'lot')));
    lots.slice(0, DEBUG_SEARCH_MAX).forEach((lot) => parts.push(debugLotRow(lot, 0)));
  }
  if (items.length) {
    const entries = () => items.map(debugItemEntry);
    parts.push(el('div', { class: 'row-head' }, el('h3', {}, nb(items.length, 'item')),
      el('button', { type: 'button', class: 'play', onclick: () => playDebug('Recherche', entries()) }, `▶ Tous (${items.length})`)));
    parts.push(el('div', { class: 'debug-items' }, ...items.slice(0, DEBUG_SEARCH_MAX).map((item) => debugItemRow(item, 'Recherche', entries))));
    if (items.length > DEBUG_SEARCH_MAX) parts.push(el('p', { class: 'hint' }, `… et ${items.length - DEBUG_SEARCH_MAX} autres (▶ Tous les affiche).`));
  }
  if (packs.length) {
    parts.push(el('h3', {}, 'Paquets'));
    parts.push(el('div', { class: 'debug-chips' },
      ...packs.map((pack) => el('button', { type: 'button', onclick: () => playDebug('Paquets scellés', [debugPackEntry(pack)]) },
        icon('qr'), `${pack.type_name} ×${pack.count}`))));
  }
  return parts;
}

// Onglet Cartes : d'abord la connexion de depannage des secouristes (le cas le plus frequent), puis les cartes
// d'invites
function debugCardsParts() {
  return [...debugUsersParts(), ...debugGuestParts()];
}

const debugCodesOff = () => state.lotSandbox === false || !!(debug.data && debug.data.codes === false);

function renderDebugResults() {
  const box = $('#debug-results');
  if (!box) return;
  if (debug.tab === 'ux') { box.replaceChildren(...debugUxParts()); return; } // ux-report.js, sans les codes
  if (!debug.data) return;
  if (debug.tab === 'cards') { box.replaceChildren(...debugCardsParts()); return; }
  const needle = debugNeedle(debug.query);
  if (debugCodesOff()) { box.replaceChildren(); return; }
  box.replaceChildren(...(needle ? debugSearchParts(needle) : debugBrowseParts()));
}

function debugTabSet(tab) {
  debug.tab = tab;
  try { localStorage.setItem(DEBUG_TAB_KEY, tab); } catch (e) { /* stockage bloque */ }
  renderDebugPage();
  $('#home-pages').scrollTop = 0;
}

// Entree dans le champ (fin d'un scan a la douchette) : un seul item ou paquet trouve s'affiche en grand, et le texte
// est selectionne pour que le scan suivant le remplace
function debugSearchEnter(input) {
  const needle = debugNeedle(input.value);
  input.select();
  if (!needle || !debug.data) return;
  const items = debug.data.items.filter((item) => debugMatch(needle, item.iid, item.short));
  if (items.length === 1) playDebug('Recherche', [debugItemEntry(items[0])]);
}

// Trois onglets : « Cartes » (connexion de depannage des secouristes, cartes d'invites), ouvert par defaut,
// « Étiquettes » (codes des lots, items, paquets, a passer a la douchette) et « UX » (suivi de l'ergonomie du
// web, ux-report.js) : la gestion des cartes ne se perd plus entre les lots.
// Page « Cartes des secouristes » de la Gestion de la TECH (admins, Hippolyte 2026-12-05) : le meme outil reduit a
// l'onglet Cartes, sans les codes des etiquettes, qui restent caches derriere les 5 appuis.
function renderDebugPage() {
  const cardsOnly = state.homePage === 'cards';
  const view = $(cardsOnly ? '#home-cards' : '#home-debug');
  $(cardsOnly ? '#home-debug' : '#home-cards').replaceChildren(); // un seul #debug-results
  if (cardsOnly) debug.tab = 'cards';
  const live = debugLiveGuests().length;
  const built = `${cardsOnly}|${isAdmin()}|${debug.loading}|${debug.error}|${!!debug.data}|${debug.tab}|${live}|${state.lotSandbox}`;
  if (debug.built === built && view.childElementCount) return;
  debug.built = built;
  if (!isAdmin()) {
    view.replaceChildren(el('p', {}, 'Réservé aux administrateurs : scannez votre carte de connexion.'));
    return;
  }
  const cards = debug.tab === 'cards';
  const tab = (name, ...label) => el('button', { type: 'button', role: 'tab', 'aria-selected': String(debug.tab === name),
    class: debug.tab === name ? 'active' : '', onclick: () => { if (debug.tab !== name) debugTabSet(name); } }, ...label);
  const parts = [
    el('div', { class: 'debug-top' },
      cardsOnly ? el('span', {}) : el('div', { class: 'segmented debug-tabs', role: 'tablist', 'aria-label': 'Outil de debug' },
        tab('cards', icon('badge'), 'Cartes', live ? el('span', { class: 'debug-count' }, String(live)) : ''),
        tab('codes', icon('qr'), 'Étiquettes'),
        tab('ux', icon('wrench'), 'UX')),
      el('button', { type: 'button', class: 'debug-refresh', 'aria-label': 'Actualiser', title: 'Actualiser',
        onclick: () => (debug.tab === 'ux' ? loadUx() : loadDebug()) },
        icon('refresh'), debug.loading ? '…' : '')),
    el('p', { class: 'hint' }, debug.tab === 'ux'
      ? 'Suivi de l\'ergonomie du web : les écrans où les utilisateurs hésitent, se trompent ou abandonnent, classés par friction.'
      : cards
      ? "QR codes de connexion de dépannage pour un secouriste sans sa carte, puis cartes d'invités à créer et à suivre."
      : 'Le code de toutes les étiquettes imprimables (lots, items, paquets, listes). Touchez un code pour l\'afficher '
        + 'en grand, ou ▶ pour enchaîner un contenu : touchez le code, Suivant ou la flèche → pour passer au suivant.'),
  ];
  if (debug.error && debug.tab !== 'ux') parts.push(el('p', { class: 'pin-error' }, debug.error));
  if (!debug.data && debug.tab !== 'ux') {
    if (debug.loading) parts.push(el('p', { class: 'hint' }, 'Chargement…'));
    view.replaceChildren(...parts);
    return;
  }
  // debug des etiquettes coupe dans les reglages du serveur (poste, Règles du serveur) : le serveur n'envoie ni lots,
  // ni items, ni paquets ; l'onglet le dit, sans recherche ni bac a sable
  if (debug.tab === 'codes' && debugCodesOff()) {
    parts.push(el('div', { class: 'banner warn' }, el('b', {}, 'Debug désactivé dans les réglages du serveur. '),
      'Les QR codes des lots, des items et des paquets ne s\'affichent pas. Pour une base de test, cochez « Debug des '
      + 'étiquettes du web » au poste : Réglages > Règles du serveur.'));
    view.replaceChildren(...parts);
    return;
  }
  if (debug.tab === 'codes') {
    // bac a sable (sandbox.js) : les lots dessines comme des sacs, pour preparer des vérifs de test sur l'ordinateur
    if (state.lotSandbox !== false) parts.push(el('button', { type: 'button', class: 'debug-sandbox', onclick: () => showHome('sandbox') },
      el('span', { 'aria-hidden': 'true' }, '🧪'), el('span', {}, el('b', {}, 'Bac à sable des lots'),
        el('span', { class: 'hint' }, 'Retirer, déplacer, remettre des items comme devant de vrais sacs, puis vérifier au téléphone (sur l\'ordinateur)'))));
    const search = el('input', { type: 'search', class: 'debug-search', enterkeyhint: 'search', autocomplete: 'off',
      placeholder: 'Chercher (nom, type, iid, lot) ou scanner un code' });
    search.value = debug.query;
    search.addEventListener('input', () => { debug.query = search.value; renderDebugResults(); });
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); debugSearchEnter(search); }
    });
    parts.push(search);
  }
  parts.push(el('div', { id: 'debug-results' }));
  view.replaceChildren(...parts);
  renderDebugResults();
}

$('#debug-player').addEventListener('close', debugPlayerClosed);
// fleches du clavier (le focus quitte le dialogue a chaque code redessine : ecoute sur tout le document)
document.addEventListener('keydown', (event) => {
  if (!debug.player) return;
  if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(event.key)) { event.preventDefault(); debugStep(1); }
  if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) { event.preventDefault(); debugStep(-1); }
});
