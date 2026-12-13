/* QRProtec - front web : recherche d'un item ou d'un lot a la camera (« Recherche de … »).
 *
 * Demande d'Hippolyte (2026-12-08) : trouver un item precis (fiche d'un item ; tournee des echanges de la Gestion de la TECH, transfers.js) ou
 * un lot precis (fiche d'un lot) parmi d'autres. Un scanner en plein ecran, rien d'autre : il dit seulement si
 * l'etiquette devant la camera est la bonne. Trouve : bip et « TROUVÉ », ecran de la couleur de l'etat de ce qu'on a
 * trouve (vert valide, orange a surveiller, rouge a remplacer : Hippolyte, 2026-12-08 « c'est bien de trouver, ça
 * devrait être vert ») ; une autre etiquette : « Pas celui-ci » et ce que c'est, sans rien enregistrer (ce n'est pas
 * une vérif, aucun scan ne part au serveur).
 *
 * Suivi du bon code parmi plusieurs (Hippolyte, 2026-12-08 « go pour le suivi ») : toute l'image est lue (pas seulement
 * le viseur), un cadre de la couleur de l'etat suit la bonne etiquette sur la video ; les autres etiquettes lues sont
 * entourees en pointilles. Sortie de l'ecran, une fleche au bord montre de quel cote elle est partie. Le viseur sert
 * encore a viser une etiquette pour savoir ce que c'est (« Pas celui-ci »).
 *
 * Camera a part (sa propre video et son lecteur CameraScan) : la camera du scanner est arretee tant que la recherche
 * est ouverte (camera.js cameraShouldRun). Une entree d'historique : le retour du telephone la ferme. Les codes qui
 * arrivent d'ailleurs (douchette, lecteur Bluetooth) passent par handleScan, qui les donne ici (searchCode).
 */
'use strict';

const SEARCH_HOLD_MS = 1500;   // « TROUVÉ » garde a l'ecran tant que l'etiquette a ete vue il y a moins de 1,5 s
const SEARCH_REPEAT_MS = 2500; // une meme autre etiquette ne refait son petit bruit qu'apres 2,5 s
const TRACK_HOLD_MS = 600;     // cadre garde tel quel si la bonne etiquette echappe une image (reflet, bouge)
const TRACK_FADE_MS = 600;     // puis il s'efface
const ARROW_MS = 5000;         // fleche « par là » pendant 5 s apres l'avoir perdue pres d'un bord

// targets : [{ kind: 'item' | 'lot', id, label, level: 'ok' | 'warn' | 'bad' }] ; found : ids trouves ; status : searching | found | other
// hooks : recherche qui change en cours de route (tournee des echanges, transfers.js) : match(scan) -> cible ou null,
// found(cible) a chaque nouvelle trouvaille, describe(scan) -> texte de « Pas celui-ci » ou null, island() et idle() ;
// modes: true -> deux modes dans le meme ecran (Hippolyte, 2026-12-13) : mode 'scan', seule l'etiquette visee dans le
// viseur compte ; mode 'search', toute l'image est lue et les bonnes etiquettes suivies. Une trouvaille en mode
// recherche est validee et repasse en mode scan.
const search = { open: false, title: '', sub: '', targets: [], hooks: null, mode: 'scan', found: new Set(), status: 'searching', current: null,
  seenAt: 0, other: '', otherAt: 0, stream: null, reader: null, wakeLock: null, opening: null, error: '', torch: false,
  // suivi : track = { corners (ecran, cible), shown (ecran, affiches, lisses), at, level } ; others : autres codes lus
  track: null, others: [], othersAt: 0, frame: 0, parsed: new Map() };

function searchOpen() { return search.open; }
// suivi des bonnes etiquettes sur toute l'image : toujours pour une recherche simple, en mode recherche seulement sinon
const searchTracking = () => !(search.hooks && search.hooks.modes) || search.mode === 'search';
function setSearchMode(mode) {
  if (search.mode === mode) return;
  search.mode = mode;
  search.track = null;
  renderSearch();
}

// Ouvre la recherche. title : ce qu'on cherche (« Sérum phy 10 mL ») ; sub : ou et lequel (date, lieu)
function openSearch({ title, sub = '', targets, hooks = null }) {
  if (!hooks && (!targets || !targets.length)) return;
  unlockAudio();
  Object.assign(search, { open: true, title, sub, targets: targets || [], hooks, mode: 'scan', found: new Set(), status: 'searching', current: null,
    seenAt: 0, other: '', otherAt: 0, error: '', track: null, others: [], othersAt: 0 });
  if (!$('#search')) buildSearch();
  // fiche ouverte depuis le scanner : elle se replie dans l'ile de la recherche, et la recherche prend sa place dans
  // l'historique (le retour revient au scanner, pas a la fiche)
  const fromScan = ficheFromScan();
  document.body.classList.add('search-open');
  $('#search').hidden = false;
  // tournee des echanges : sa liste dans un tiroir par-dessus la camera (transfers.js), ligne d'etat comprise
  const drawer = !!(hooks && hooks.drawer);
  $('#search').classList.toggle('with-drawer', drawer);
  if ($('#search-drawer')) $('#search-drawer').hidden = !drawer;
  if (fromScan) replaceApp(location.href, { search: true }); else pushApp(location.href, { search: true });
  syncCamera(); // camera du scanner rendue avant d'ouvrir celle-ci
  renderSearch();
  if (fromScan) ficheIntoSearch(); // scanner-ui.js
  // la loupe d'une fiche ou d'une page : l'ecran se reduit dans l'ile de la recherche (scanner-ui.js) ; sinon
  // l'ecran de la recherche grandit depuis le bouton
  else if (!screenIntoSearch()) {
    // rien a reduire : l'ecran grandit depuis le bouton, mais seulement une fois la camera prete (regle : camera
    // initialisee avant toute animation, jamais d'ecran noir qui grandit)
    const node = $('#search');
    const origin = lastPressed();
    node.style.visibility = 'hidden';
    cameraReady($('#search-video'), 2500).then(() => {
      node.style.visibility = '';
      if (search.open) searchMorphIn(origin);
    });
  }
  searchCamera();
  if (!search.frame) search.frame = requestAnimationFrame(drawTrack);
}

// fermee par le retour du navigateur (login.js popstate) ou par la fleche (appBack, qui y revient)
function closeSearch() {
  if (!search.open) return;
  search.open = false;
  $('#search').style.visibility = '';
  dropSearchGhost(); // ecran fige qui attendait la camera (scanner-ui.js)
  stopSearchCamera();
  $('#search').hidden = true;
  document.body.classList.remove('search-open');
  syncCamera();
}

function buildSearch() {
  const node = el('section', { id: 'search', role: 'dialog', 'aria-modal': 'true', hidden: '' },
    el('video', { id: 'search-video', playsinline: '', muted: '' }),
    el('div', { id: 'search-viewfinder' }, el('span', {})),
    document.createElementNS(SVG_NS, 'svg'),
    el('div', { id: 'search-arrow', hidden: '' }, el('span', {}, '➜'), el('small', {}, 'par là')),
    el('header', { id: 'search-head' },
      el('button', { type: 'button', id: 'search-back', 'aria-label': 'Fermer la recherche',
        onclick: () => appBack(closeSearch) }, '‹'),
      // meme ile que le scanner (scanner-ui.js) : ce qu'on cherche, flottant en haut
      el('div', { id: 'search-island' }, el('div', { id: 'search-what' })),
      el('button', { type: 'button', id: 'search-torch', class: 'chip icon', hidden: '', 'aria-label': 'Lampe',
        onclick: toggleSearchTorch }, '🔦')),
    el('div', { id: 'search-found', 'aria-live': 'assertive' }),
    el('footer', { id: 'search-status', 'aria-live': 'polite' }),
    el('div', { id: 'search-start', hidden: '' }));
  const marks = node.querySelector('svg');
  marks.id = 'search-marks';
  document.body.append(node);
  // la video ne doit jamais avoir de son (iOS : lecture en ligne sans plein ecran)
  const video = $('#search-video');
  video.muted = true;
  search.reader = window.CameraScan.create(video, $('#search-viewfinder span'));
}

// Ce qu'une etiquette scannee est, pour « Pas celui-ci : … »
function searchDescribe(scan) {
  const told = search.hooks && search.hooks.describe ? search.hooks.describe(scan) : null;
  if (told) return told;
  if (scan.kind === 'item') {
    const item = vcache.item(scan.id) || {};
    const name = item.type_name || (vcache.type(scan.type) || {}).name || 'Autre item';
    const same = search.targets.some((target) => target.kind === 'item' && target.id.slice(0, 6) === scan.type);
    const date = scan.peremption ? `périme le ${fmtDate(scan.peremption)}` : 'non périssable';
    return same ? `Même type, mais pas celui-ci (${date})` : `${name} (${date})`;
  }
  if (scan.kind === 'lot' || scan.kind === 'seal' || scan.kind === 'sealopen') {
    const lot = vcache.lot(scan.id);
    return lot && lot.name ? `Autre lot : ${lot.name}` : 'Un autre lot';
  }
  if (scan.kind === 'foreign') return 'Étiquette d\'une autre antenne';
  return 'Pas une étiquette recherchée';
}

function searchMatch(scan) {
  if (search.hooks) return search.hooks.match(scan);
  return search.targets.find((target) => target.id === scan.id
    && (target.kind === 'item' ? scan.kind === 'item' : ['lot', 'seal', 'sealopen'].includes(scan.kind))) || null;
}

// Un code lu (camera de la recherche, douchette ou lecteur Bluetooth via handleScan)
function searchCode(raw) {
  const now = Date.now();
  const scan = parseCode(raw);
  const target = searchMatch(scan);
  if (target) {
    // meme etiquette encore devant la camera : pas de nouveau bip (en mode tournee, match rend un nouvel objet a
    // chaque image : on compare l'etiquette, et seul le texte suit ce qui vient de se passer)
    const same = search.status === 'found' && search.current && search.current.id === target.id
      && search.current.kind === target.kind;
    const fresh = !search.found.has(target.id) || !same;
    search.found.add(target.id);
    if (!fresh && search.hooks) search.current.label = target.label;
    else search.current = target;
    search.seenAt = now;
    search.status = 'found';
    if (fresh) {
      // mode scan : discret comme un scan de vérif (un bip, viseur vert, le texte dans le tiroir) ; le mode recherche
      // fait les trois bips, le « TROUVÉ » en grand et le cadre de couleur (Hippolyte, 2026-12-13)
      const quiet = !searchTracking();
      search.current.quiet = quiet;
      if (quiet) feedback.good(); else feedback.found(target.level || 'ok');
      // trouve en mode recherche : valide, et l'on repasse en mode scan
      if (search.hooks && search.hooks.modes) search.mode = 'scan';
      if (search.hooks && search.hooks.found) search.hooks.found(target, scan);
    }
  } else if (search.status !== 'found' || now - search.seenAt > SEARCH_HOLD_MS) {
    // une autre etiquette juste a cote d'une trouvee ne cache pas « TROUVÉ » tout de suite
    const text = searchDescribe(scan);
    if (searchTracking() && (text !== search.other || now - search.otherAt > SEARCH_REPEAT_MS)) feedback.notIt();
    search.status = 'other';
    search.other = text;
    search.otherAt = now;
  }
  renderSearch();
}

// plus rien vu depuis un moment : retour a « on cherche » (la liste des trouves reste)
function searchIdle() {
  const now = Date.now();
  if ((search.status === 'found' && now - search.seenAt > SEARCH_HOLD_MS)
      || (search.status === 'other' && now - search.otherAt > SEARCH_HOLD_MS)) {
    search.status = 'searching';
    renderSearch();
  }
}

function renderSearch() {
  if (!search.open) return;
  const count = search.targets.length;
  const found = search.targets.filter((target) => search.found.has(target.id)).length;
  const hooks = search.hooks;
  $('#search-what').replaceChildren(...(hooks ? hooks.island() : [el('small', {}, 'Recherche de'), el('b', {}, search.title),
    search.sub ? el('span', {}, search.sub) : '']));
  const root = $('#search');
  const loud = search.status === 'found' && !search.current.quiet;
  root.classList.toggle('found', loud);
  root.classList.toggle('scan-hit', search.status === 'found' && !loud); // viseur vert, comme le scanner de la vérif
  for (const level of ['ok', 'warn', 'bad']) {
    root.classList.toggle('found-' + level, loud && (search.current.level || 'ok') === level);
  }
  root.classList.toggle('other', search.status === 'other');
  root.classList.toggle('mode-search', !!(hooks && hooks.modes) && search.mode === 'search');
  $('#search-found').replaceChildren(...(loud ? [el('b', {}, (hooks && search.current.word) || 'TROUVÉ'),
    count > 1 || hooks ? el('span', {}, search.current.label) : ''] : []));
  let line;
  if (hooks) {
    line = search.status === 'other' ? el('div', { class: 'search-other' }, '✘ ' + search.other)
      : search.status === 'found' ? el('div', { class: 'search-done' }, '✔ ' + search.current.label) : hooks.idle();
    if (hooks.drawer) { $('#search-status').replaceChildren(); hooks.drawer(line); } else $('#search-status').replaceChildren(line);
  } else {
    if (search.status === 'other') line = el('div', { class: 'search-other' }, '✘ Pas celui-ci', el('small', {}, search.other));
    else if (count > 1 && found === count) line = el('div', { class: 'search-done' }, `✔ Tout est trouvé (${found}/${count})`);
    else if (search.status === 'found') line = el('div', { class: 'search-done' }, count > 1 ? `✔ ${found}/${count} trouvés` : '✔ C\'est celui-ci');
    else line = el('div', {}, 'Visez les étiquettes une à une', el('small', {}, 'Le téléphone sonne et affiche « TROUVÉ » sur la bonne.'));
    $('#search-status').replaceChildren(line,
      count > 1 && found < count && search.status === 'searching' ? el('div', { class: 'search-progress' }, `${found}/${count} trouvés`) : '');
  }
  const start = $('#search-start');
  start.hidden = !!search.stream || !!search.opening;
  start.replaceChildren(search.error ? el('p', {}, search.error) : '',
    el('button', { type: 'button', class: 'big', onclick: searchCamera }, icon('camera'), 'Démarrer la caméra'));
}

// ---- suivi du bon code sur l'image ----------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

function parsedCode(text) {
  if (!search.parsed.has(text)) {
    if (search.parsed.size > 200) search.parsed.clear();
    search.parsed.set(text, parseCode(text));
  }
  return search.parsed.get(text);
}

// coins a l'ecran d'un code lu (un carre autour de son centre si le decodeur n'a pas rendu ses coins)
function screenCorners(code) {
  const points = code.corners && code.corners.length === 4 ? code.corners : null;
  if (points) return points.map((point) => search.reader.toScreen(point.x, point.y));
  const center = search.reader.toScreen(code.x, code.y);
  return [[-30, -30], [30, -30], [30, 30], [-30, 30]].map(([dx, dy]) => ({ x: center.x + dx, y: center.y + dy }));
}

const centerOf = (corners) => ({ x: corners.reduce((sum, p) => sum + p.x, 0) / corners.length,
  y: corners.reduce((sum, p) => sum + p.y, 0) / corners.length });

// Une image lue : la bonne etiquette est suivie ou qu'elle soit ; sinon, une etiquette dans le viseur dit ce qu'elle
// est (« Pas celui-ci »). Les autres etiquettes de l'image sont entourees en pointilles.
function searchFrame(codes) {
  const now = Date.now();
  const hits = [];
  const others = [];
  // mode scan : aucune etiquette suivie, seule celle du viseur est lue (comme le scanner)
  const tracking = searchTracking();
  for (const code of codes) (tracking && searchMatch(parsedCode(code.text)) ? hits : others).push(code);
  search.others = tracking ? others.map(screenCorners) : []; // mode scan : pas de pointilles sur toute l'image
  search.othersAt = now;
  if (hits.length) {
    // plusieurs bonnes etiquettes (echange de 2 items) : on garde celle deja suivie, sinon la plus proche du centre
    const ref = search.track && now - search.track.at < TRACK_HOLD_MS + TRACK_FADE_MS ? centerOf(search.track.corners)
      : { x: innerWidth / 2, y: innerHeight / 2 };
    const scored = hits.map((code) => ({ code, corners: screenCorners(code) }));
    const dist = (entry) => { const c = centerOf(entry.corners); return (c.x - ref.x) ** 2 + (c.y - ref.y) ** 2; };
    scored.sort((a, b) => dist(a) - dist(b));
    const best = scored[0];
    const level = (searchMatch(parsedCode(best.code.text)) || {}).level || 'ok';
    const keep = search.track && now - search.track.at < TRACK_HOLD_MS + TRACK_FADE_MS;
    search.track = { corners: best.corners, shown: keep ? search.track.shown : best.corners.map((p) => ({ ...p })), at: now, level };
    searchCode(best.code.text);
    return;
  }
  const view = $('#search-viewfinder span').getBoundingClientRect();
  const margin = 0.1 * view.width;
  const aimed = others.find((code) => {
    const c = centerOf(screenCorners(code));
    return c.x >= view.left - margin && c.x <= view.right + margin && c.y >= view.top - margin && c.y <= view.bottom + margin;
  });
  if (aimed) searchCode(aimed.text);
}

function polygon(corners, cls) {
  const node = document.createElementNS(SVG_NS, 'polygon');
  node.setAttribute('points', corners.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '));
  node.setAttribute('class', cls);
  return node;
}

// Dessin a chaque image de l'ecran : le cadre glisse vers la derniere position lue (lisse entre deux lectures)
function drawTrack() {
  search.frame = 0;
  if (!search.open) return;
  const svg = $('#search-marks');
  const now = Date.now();
  const nodes = [];
  if (now - search.othersAt < 400) for (const corners of search.others) nodes.push(polygon(corners, 'other'));
  const track = search.track;
  let arrow = null;
  if (track) {
    const age = now - track.at;
    track.shown.forEach((point, index) => {
      point.x += (track.corners[index].x - point.x) * 0.45;
      point.y += (track.corners[index].y - point.y) * 0.45;
    });
    if (age < TRACK_HOLD_MS + TRACK_FADE_MS) {
      const box = polygon(track.shown, 'hit ' + track.level);
      box.style.opacity = age < TRACK_HOLD_MS ? '1' : String(1 - (age - TRACK_HOLD_MS) / TRACK_FADE_MS);
      nodes.push(box);
    }
    // perdue pres d'un bord : fleche de ce cote
    const c = centerOf(track.corners);
    const dx = c.x - innerWidth / 2;
    const dy = c.y - innerHeight / 2;
    const edge = Math.max(Math.abs(dx) / (innerWidth / 2), Math.abs(dy) / (innerHeight / 2));
    if (age > TRACK_HOLD_MS && age < ARROW_MS && edge > 0.55) arrow = Math.atan2(dy, dx);
  }
  svg.replaceChildren(...nodes);
  const node = $('#search-arrow');
  node.hidden = arrow === null;
  if (arrow !== null) {
    const rx = innerWidth / 2 - 56;
    const ry = innerHeight / 2 - 110;
    const k = Math.min(rx / Math.abs(Math.cos(arrow) || 1e-6), ry / Math.abs(Math.sin(arrow) || 1e-6));
    node.style.left = `${innerWidth / 2 + Math.cos(arrow) * k}px`;
    node.style.top = `${innerHeight / 2 + Math.sin(arrow) * k}px`;
    node.firstChild.style.transform = `rotate(${arrow}rad)`;
  }
  search.frame = requestAnimationFrame(drawTrack);
}

// ---- camera de la recherche ----------------------------------------------------------------------------------

function searchCamera() {
  if (!search.open || document.hidden || search.stream || search.opening) return;
  search.opening = openSearchCamera().finally(() => { search.opening = null; renderSearch(); });
  renderSearch();
}

async function openSearchCamera() {
  search.error = '';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    search.error = 'La caméra n\'est accessible qu\'en HTTPS.';
    return;
  }
  let media = null;
  for (let attempt = 0; !media; attempt++) {
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
    } catch (e) {
      const busy = e.name === 'NotReadableError' || e.name === 'AbortError';
      // camera du scanner rendue avec un peu de retard
      if (busy && attempt < 3) { await new Promise((resolve) => setTimeout(resolve, 600)); if (!search.open) return; continue; }
      search.error = busy ? 'Caméra occupée (autre application ou autre onglet ?).' : 'Caméra refusée ou indisponible : ' + e.message;
      return;
    }
  }
  if (!search.open || document.hidden) { media.getTracks().forEach((track) => track.stop()); return; }
  search.stream = media;
  const video = $('#search-video');
  settleVideo(video); // camera.js : pas d'image toute petite qui grandit d'un coup (Safari iOS)
  video.srcObject = media;
  await video.play().catch(() => {});
  await search.reader.prepare();
  if (search.stream !== media) return;
  const track = media.getVideoTracks()[0];
  const capabilities = track.getCapabilities ? track.getCapabilities() : {};
  $('#search-torch').hidden = !capabilities.torch;
  if (capabilities.torch && search.torch) track.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
  $('#search-torch').classList.toggle('on', !!capabilities.torch && search.torch);
  try { if ('wakeLock' in navigator) search.wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { search.wakeLock = null; }
  searchLoop(media);
}

async function searchLoop(media) {
  while (search.stream === media) {
    try {
      const codes = await search.reader.detectAll();
      if (search.stream === media) searchFrame(codes);
    } catch (e) { /* image illisible */ }
    searchIdle();
    await new Promise((resolve) => setTimeout(resolve, search.reader.delay()));
  }
}

function stopSearchCamera() {
  if (search.stream) search.stream.getTracks().forEach((track) => track.stop());
  search.stream = null;
  const video = $('#search-video');
  if (video) { video.pause(); video.srcObject = null; }
  if (search.wakeLock) { search.wakeLock.release().catch(() => {}); search.wakeLock = null; }
}

async function toggleSearchTorch() {
  const track = search.stream && search.stream.getVideoTracks()[0];
  if (!track) return;
  const on = !search.torch;
  try {
    await track.applyConstraints({ advanced: [{ torch: on }] });
    search.torch = on;
    $('#search-torch').classList.toggle('on', on);
  } catch (e) { toast('Lampe indisponible', true); }
}

// jamais de camera ouverte page cachee (comme camera.js) ; rouverte au retour sur la page
document.addEventListener('visibilitychange', () => {
  if (!search.open) return;
  if (document.hidden) stopSearchCamera(); else searchCamera();
  renderSearch();
});
window.addEventListener('pagehide', () => { if (search.open) stopSearchCamera(); });

// ---- ce qu'on peut chercher ----------------------------------------------------------------------------------

function searchButton(label, open) {
  return el('button', { type: 'button', class: 'search-btn', onclick: open }, icon('search'), label);
}

// etat d'un item pour la couleur de « TROUVÉ » (meme regle que le bandeau de sa fiche)
function itemLevel(item) {
  if (item.disabled || item.unusable || item.outdated || item.expired) return 'bad';
  const late = maintenanceList(item).some((m) => m.late);
  return late || (item.status && item.status !== 'active') ? 'warn' : 'ok';
}

const searchDate = (date) => (!date ? 'non périssable'
  : `${parseDate(date) < today() ? 'périmé' : 'périme'} le ${fmtDate(date)}`);

// fiche d'un item : cet item-la
function searchItem(item) {
  const where = item.last_location;
  openSearch({ title: item.type_name, sub: [searchDate(item.peremption), where ? `dans ${where.name}` : ''].filter(Boolean).join(' · '),
    targets: [{ kind: 'item', id: item.iid, label: item.type_name, level: itemLevel(item) }] });
}

// fiche d'un lot : ce lot-la (son etiquette ou celle de son scelle)
function searchLot(lot) {
  const parent = (lot.path || []).filter((row) => !row.hidden).pop();
  openSearch({ title: lot.name, sub: parent ? `dans ${parent.name}` : '', targets: [{ kind: 'lot', id: lot.id, label: lot.name,
    level: lotHeadStatus(lot).kind }] });
}

// fiche d'un lot : les items a remplacer (perimes, desactives, inutilisables) du lot et de ses sous-lots
function lotItemsToReplace(lot) {
  const rows = [lot, ...(lot.descendants || [])];
  const seen = new Set();
  return rows.flatMap((row) => (row.items || []).filter((item) => item.expired && item.iid && !seen.has(item.iid) && seen.add(item.iid))
    .map((item) => ({ ...item, lotName: row.name })));
}

function searchLotItems(lot, items) {
  const one = items.length === 1 ? items[0] : null;
  openSearch({ title: one ? `${one.type_name} à remplacer` : `${items.length} items à remplacer`,
    sub: (one ? `${searchDate(one.peremption)} · ` : '') + `dans ${one ? one.lotName : lot.name}`,
    targets: items.map((item) => ({ kind: 'item', id: item.iid, level: 'bad',
      label: `${item.type_name} (${searchDate(item.peremption)}${item.lotName !== lot.name ? `, ${item.lotName}` : ''})` })) });
}

