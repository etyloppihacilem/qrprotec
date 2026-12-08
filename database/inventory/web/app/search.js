/* QRProtec - front web : recherche d'un item ou d'un lot a la camera (« Recherche de … »).
 *
 * Demande d'Hippolyte (2026-12-08) : trouver un item precis (echanges de la Gestion de la TECH, fiche d'un item) ou
 * un lot precis (fiche d'un lot) parmi d'autres. Un scanner en plein ecran, rien d'autre : il dit seulement si
 * l'etiquette devant la camera est la bonne. Trouve : bip, ecran rouge et « TROUVÉ » ; une autre etiquette : « Pas
 * celui-ci » et ce que c'est, sans rien enregistrer (ce n'est pas une vérif, aucun scan ne part au serveur).
 *
 * Camera a part (sa propre video et son lecteur CameraScan) : la camera du scanner est arretee tant que la recherche
 * est ouverte (camera.js cameraShouldRun). Une entree d'historique : le retour du telephone la ferme. Les codes qui
 * arrivent d'ailleurs (douchette, lecteur Bluetooth) passent par handleScan, qui les donne ici (searchCode).
 */
'use strict';

const SEARCH_HOLD_MS = 1500;   // « TROUVÉ » garde a l'ecran tant que l'etiquette a ete vue il y a moins de 1,5 s
const SEARCH_REPEAT_MS = 2500; // une meme autre etiquette ne refait son petit bruit qu'apres 2,5 s

// targets : [{ kind: 'item' | 'lot', id, label }] ; found : ids trouves ; status : searching | found | other
const search = { open: false, title: '', sub: '', targets: [], found: new Set(), status: 'searching', current: null,
  seenAt: 0, other: '', otherAt: 0, stream: null, reader: null, wakeLock: null, opening: null, error: '', torch: false };

function searchOpen() { return search.open; }

// Ouvre la recherche. title : ce qu'on cherche (« Sérum phy 10 mL ») ; sub : ou et lequel (date, lieu)
function openSearch({ title, sub = '', targets }) {
  if (!targets || !targets.length) return;
  unlockAudio();
  Object.assign(search, { open: true, title, sub, targets, found: new Set(), status: 'searching', current: null,
    seenAt: 0, other: '', otherAt: 0, error: '' });
  if (!$('#search')) buildSearch();
  document.body.classList.add('search-open');
  $('#search').hidden = false;
  pushApp(location.href, { search: true });
  syncCamera(); // camera du scanner rendue avant d'ouvrir celle-ci
  renderSearch();
  searchCamera();
}

// fermee par le retour du navigateur (login.js popstate) ou par la fleche (appBack, qui y revient)
function closeSearch() {
  if (!search.open) return;
  search.open = false;
  stopSearchCamera();
  $('#search').hidden = true;
  document.body.classList.remove('search-open');
  syncCamera();
}

function buildSearch() {
  const node = el('section', { id: 'search', role: 'dialog', 'aria-modal': 'true', hidden: '' },
    el('video', { id: 'search-video', playsinline: '', muted: '' }),
    el('div', { id: 'search-viewfinder' }, el('span', {})),
    el('header', { id: 'search-head' },
      el('button', { type: 'button', id: 'search-back', 'aria-label': 'Fermer la recherche',
        onclick: () => appBack(closeSearch) }, '←'),
      el('div', { id: 'search-what' }),
      el('button', { type: 'button', id: 'search-torch', class: 'chip icon', hidden: '', 'aria-label': 'Lampe',
        onclick: toggleSearchTorch }, '🔦')),
    el('div', { id: 'search-found', 'aria-live': 'assertive' }),
    el('footer', { id: 'search-status', 'aria-live': 'polite' }),
    el('div', { id: 'search-start', hidden: '' }));
  document.body.append(node);
  // la video ne doit jamais avoir de son (iOS : lecture en ligne sans plein ecran)
  const video = $('#search-video');
  video.muted = true;
  search.reader = window.CameraScan.create(video, $('#search-viewfinder span'));
}

// Ce qu'une etiquette scannee est, pour « Pas celui-ci : … »
function searchDescribe(scan) {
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
  return search.targets.find((target) => target.id === scan.id
    && (target.kind === 'item' ? scan.kind === 'item' : ['lot', 'seal', 'sealopen'].includes(scan.kind))) || null;
}

// Un code lu (camera de la recherche, douchette ou lecteur Bluetooth via handleScan)
function searchCode(raw) {
  const now = Date.now();
  const scan = parseCode(raw);
  const target = searchMatch(scan);
  if (target) {
    const fresh = !search.found.has(target.id) || search.status !== 'found' || search.current !== target;
    search.found.add(target.id);
    search.current = target;
    search.seenAt = now;
    search.status = 'found';
    if (fresh) feedback.found();
  } else if (search.status !== 'found' || now - search.seenAt > SEARCH_HOLD_MS) {
    // une autre etiquette juste a cote d'une trouvee ne cache pas « TROUVÉ » tout de suite
    const text = searchDescribe(scan);
    if (text !== search.other || now - search.otherAt > SEARCH_REPEAT_MS) feedback.notIt();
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
  $('#search-what').replaceChildren(el('small', {}, 'Recherche de'), el('b', {}, search.title),
    search.sub ? el('span', {}, search.sub) : '');
  const root = $('#search');
  root.classList.toggle('found', search.status === 'found');
  root.classList.toggle('other', search.status === 'other');
  $('#search-found').replaceChildren(...(search.status === 'found' ? [el('b', {}, 'TROUVÉ'),
    count > 1 ? el('span', {}, search.current.label) : ''] : []));
  let line;
  if (search.status === 'other') line = el('div', { class: 'search-other' }, '✘ Pas celui-ci', el('small', {}, search.other));
  else if (count > 1 && found === count) line = el('div', { class: 'search-done' }, `✔ Tout est trouvé (${found}/${count})`);
  else if (search.status === 'found') line = el('div', { class: 'search-done' }, count > 1 ? `✔ ${found}/${count} trouvés` : '✔ C\'est celui-ci');
  else line = el('div', {}, 'Visez les étiquettes une à une', el('small', {}, 'Le téléphone sonne et l\'écran passe au rouge sur la bonne.'));
  $('#search-status').replaceChildren(line,
    count > 1 && found < count && search.status === 'searching' ? el('div', { class: 'search-progress' }, `${found}/${count} trouvés`) : '');
  const start = $('#search-start');
  start.hidden = !!search.stream || !!search.opening;
  start.replaceChildren(search.error ? el('p', {}, search.error) : '',
    el('button', { type: 'button', class: 'big', onclick: searchCamera }, icon('camera'), 'Démarrer la caméra'));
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
      const code = await search.reader.detect();
      if (code && search.stream === media) searchCode(code);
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

const searchDate = (date) => (!date ? 'non périssable'
  : `${parseDate(date) < today() ? 'périmé' : 'périme'} le ${fmtDate(date)}`);

// fiche d'un item : cet item-la
function searchItem(item) {
  const where = item.last_location;
  openSearch({ title: item.type_name, sub: [searchDate(item.peremption), where ? `dans ${where.name}` : ''].filter(Boolean).join(' · '),
    targets: [{ kind: 'item', id: item.iid, label: item.type_name }] });
}

// fiche d'un lot : ce lot-la (son etiquette ou celle de son scelle)
function searchLot(lot) {
  const parent = (lot.path || []).filter((row) => !row.hidden).pop();
  openSearch({ title: lot.name, sub: parent ? `dans ${parent.name}` : '', targets: [{ kind: 'lot', id: lot.id, label: lot.name }] });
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
    targets: items.map((item) => ({ kind: 'item', id: item.iid,
      label: `${item.type_name} (${searchDate(item.peremption)}${item.lotName !== lot.name ? `, ${item.lotName}` : ''})` })) });
}

// echange de la Gestion de la TECH : les items a sortir (take, dans le lieu de depart) ou a reprendre (back, dans le
// lieu d'arrivee)
function searchTransfer(group, move, back) {
  const iids = back ? move.back : move.take;
  const date = back ? move.back_peremption : move.take_peremption;
  const place = back ? move.target : group.source;
  const label = `${move.type_name} (${searchDate(date)})`;
  openSearch({ title: `${iids.length > 1 ? iids.length + ' × ' : ''}${move.type_name}`,
    sub: `${searchDate(date)} · ${place.id ? 'dans ' + place.path : 'dans le stock'}`,
    targets: iids.map((iid) => ({ kind: 'item', id: iid, label })) });
}
