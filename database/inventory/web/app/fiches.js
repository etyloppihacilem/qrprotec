/* QRProtec - front web : fiches de lot, d'item et de paquet, ecran d'ouverture d'un scelle. */
'use strict';

// Fiches lot et item : page d'arrivee d'une etiquette ouverte avec l'appareil photo du telephone (sans le lecteur
// integre), ou d'un lot / item touche dans une fiche. Pas de camera : « Lancer une vérif » ouvre le lecteur sur le
// bon lot (le lot de la fiche, ou le dernier emplacement connu de l'item).

const fiche = { kind: '', id: '', key: '', seal: '', label: false, lot: null, item: null, pack: null, busy: false, error: '', keyCheck: '', keyError: '', token: 0, folds: new Set(), subFolds: new Map(), contentOpen: null, offline: false, view: '', hist: null, sealing: null };

function ficheOpen() { return !$('#fiche').hidden; }
// fiche ouverte depuis le scanner, et c'est l'entree d'historique en cours
const ficheFromScan = () => ficheOpen() && !!(history.state && history.state.fromScan);

// Fiche refermee pour revenir au scanner (vérif, objet ajoute aux scans) : ouverte depuis le scanner, son entree
// d'historique est retiree (le scanner est deja dessous) ; sinon le scanner est une nouvelle entree
// drop false : l'entree reste (reassort : on revient a la fiche une fois fini, restock-notes.js)
function ficheToScanner(drop = true) {
  const fromScan = drop && ficheFromScan();
  closeFiche();
  if (fromScan) dropAppEntry(); else pushApp('verif');
}

// Premiere lettre en majuscule (texte saisi au poste, ex : emplacement de l'etiquette privee)
const cap = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : '');

const ficheUrl = (kind, id, seal = '') => (kind === 'pack' ? `pack?id=${encodeURIComponent(id)}`
  : kind !== 'lot' ? `item?id=${encodeURIComponent(id)}`
  : seal ? `seal?lot=${encodeURIComponent(id)}&s=${encodeURIComponent(seal)}` : `verif?lot=${encodeURIComponent(id)}`);

// Lien vers la fiche d'un lot ou d'un item (vraie URL : appui long pour l'ouvrir dans un autre onglet)
function ficheLink(kind, id, label) {
  return el('a', { class: 'link', href: ficheUrl(kind, id), onclick: (event) => {
    event.preventDefault();
    event.stopPropagation();
    openFiche(kind, id);
  } }, label);
}
const lotLink = (lot) => ficheLink('lot', lot.id, lot.name);

// Cle de l'etiquette privee ouverte : retiree de l'adresse, gardee pour cet onglet (rechargement, retour)
function storedFicheKey(id) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_FICHE_KEY) || 'null');
    return saved && saved.id === id && Date.now() - saved.at < SESSION_TIMEOUT_MS ? saved.key : '';
  } catch (e) { return ''; }
}

function storeFicheKey(id, key) {
  try { sessionStorage.setItem(STORAGE_FICHE_KEY, JSON.stringify({ id, key, at: Date.now() })); } catch (e) { /* ignore */ }
}

// push : nouvelle entree d'historique (le bouton retour du telephone revient a la page precedente)
// seal : code de l'etiquette du scelle scannee (fiche du lot scelle, sans vérif tant que le scelle est intact)
// label : fiche ouverte par l'etiquette du lot (« Lancer une vérif » la compte comme scannee)
// pack : key est la cle de l'etiquette de paquet ouvert scannee (paquet pre-etiquete)
// view : sous-ecran de la fiche rouvert par le retour du navigateur (historique recent, details : fiche-menu.js)
async function openFiche(kind, id, { key = '', seal = '', push = true, label = false, view = '' } = {}) {
  if (kind === 'lot' && !seal) {
    if (key) storeFicheKey(id, key); else key = storedFicheKey(id);
  }
  const token = fiche.token + 1;
  Object.assign(fiche, { kind, id, key, seal, label, lot: null, item: null, pack: null, busy: false, error: '', keyCheck: '', keyError: '', token, folds: new Set(), subFolds: new Map(), contentOpen: null, offline: false, view, hist: null, sealing: null });
  // ouverte depuis le scanner : « Faire la vérif » et « Chercher » y retournent, son entree d'historique s'efface alors
  // (le retour ramene a ce qu'il y avait avant le scanner, pas a la fiche)
  if (push) pushApp(ficheUrl(kind, id, seal), document.body.classList.contains('scan-ui') ? { fromScan: true } : {});
  ficheMorphIn(); // ouverte depuis le scanner : l'ile grandit jusqu'a la fiche (scanner-ui.js)
  $('#fiche').hidden = false;
  document.body.classList.add('fiche-open');
  document.body.classList.remove('home-mode', 'login-reader');
  state.homePage = 'scan';
  watchStop();
  syncCamera();
  renderFiche();
  $('#fiche-body').scrollTop = 0;
  try {
    if (kind === 'lot') {
      const query = seal ? `?seal=${encodeURIComponent(seal)}` : key ? `?key=${encodeURIComponent(key)}` : '';
      const lot = await api(`lots/${encodeURIComponent(id)}/` + query);
      if (fiche.token !== token) return;
      fiche.lot = lot;
      if (key) { fiche.keyCheck = lot.key_check; fiche.keyError = lot.key_error || ''; }
      if (seal && push) {
        if (lot.seal_check === 'valid' && !lot.expired_count && !lot.unusable) feedback.good();
        else if (lot.seal_check === 'wrong') feedback.warn(); else feedback.bad();
      }
    } else if (kind === 'pack') {
      const pack = await api(`packs/${encodeURIComponent(id)}/` + (key ? `?o=${encodeURIComponent(key)}` : ''));
      if (fiche.token !== token) return;
      fiche.pack = pack;
      if (pack.reported) alertReports('pack:' + pack.id, `Paquet signalé : ${pack.count} × ${pack.type_name}`, pack.reports);
    } else {
      const item = await api(`items/${encodeURIComponent(id)}/`);
      if (fiche.token !== token) return;
      fiche.item = item;
      // objet perdu scanne par la personne qui l'a trouve : pas de popup des signalements
      if (item.reported && (!item.lost_object || hasIdentity())) alertReports('item:' + item.iid, `Objet signalé : ${item.type_name}`, item.reports);
    }
  } catch (e) {
    if (fiche.token !== token) return;
    const copy = e.status === 0 && !seal ? await offlineFiche(kind, id, key) : null;
    if (fiche.token !== token) return;
    if (copy) Object.assign(fiche, copy);
    else fiche.error = e.status === 404 ? (kind === 'lot' ? 'Lot introuvable' : kind === 'pack' ? 'Paquet inconnu dans la base'
      : 'Objet inconnu dans la base') : e.message;
  }
  renderFiche();
  if (fiche.view) ficheViewLoaded();
}

// Hors connexion (etiquette scannee dans la reserve, appli ouverte sans reseau) : fiche tiree du cache de vérif,
// pour pouvoir lancer la vérif quand meme. L'etiquette cle est acceptee, le serveur la controle a l'envoi de la
// vérif (keyAccepted). Le scelle, lui, reste controle par le serveur : pas de fiche hors connexion.
async function offlineFiche(kind, id, key) {
  await vcache.ready();
  if (kind === 'pack') {
    const pack = vcache.pack(id);
    return pack ? { pack, offline: true } : null;
  }
  if (kind === 'item') {
    const item = vcache.item(id);
    return item ? { item, offline: true } : null;
  }
  const root = vcache.rootOf(id);
  const tree = root ? vcache.lot(root) : null;
  const lot = !tree ? null : root === id ? tree : (tree.descendants || []).find((row) => row.id === id);
  return lot ? { lot, offline: true, keyCheck: key ? 'valid' : '' } : null;
}

function closeFiche() {
  if (!ficheOpen()) return;
  fiche.token += 1;
  scannedFiche = null;
  $('#fiche').hidden = true;
  document.body.classList.remove('fiche-open', 'login-reader');
  syncCamera();
  render();
  queueMicrotask(ficheMorphOut); // retour au scanner : la fiche se range dans l'ile (pas vers l'accueil)
}

// Une vérif est en cours sur ce telephone (items scannes, ou etiquette privee scannee et pas encore validee)
const verifInProgress = () => !!state.lot && (state.scanned.length > 0 || (!!state.lotKey && !state.lastVerif));

// Ouvre le lecteur sur un lot. key : etiquette privee deja scannee (verifiee par le serveur). label : la fiche a ete
// ouverte par l'etiquette du lot (scanner, ou appareil photo du telephone), elle compte pour valider (labelMissing).
// resume : reprise au demarrage d'un lancement interrompu par un rechargement de la page (state.launching), sans
// nouvelle entree dans l'historique ni nouvelle question
async function launchVerif(id, key, label = false, resume = false) {
  startCamera(); // pendant le clic : le navigateur peut exiger un geste de l'utilisateur
  vcache.refresh(55000); // tout pour la vérif, charge en arriere-plan (vérif possible hors connexion)
  if (resume) closeFiche(); else ficheToScanner(!state.restockMode);
  // etiquette privee d'un autre lot du meme lot global pendant une vérif : elle rejoint la vérif en cours (vérif en
  // cascade : on entre dans ce lot)
  if (!resume && state.lot && state.lotId !== id && (key || inCascade())
    && await joinVerif({ kind: 'lot', code: label ? 'fiche' : '', id, key })) {
    state.launchedLot = id; // lot choisi sur sa fiche (wrongLabel, scans.js)
    save();
    return;
  }
  const same = !!state.lot && !!lotById(id);
  if (!same && !resume) {
    if (state.scanned.length && !await confirmDialog('Changer de lot ?', 'Les objets déjà scannés restent dans la liste.', 'Changer de lot')) return;
    state.lotKey = '';
    state.lastVerif = null;
    state.extra = [];
    resetCascade();
  }
  // le lancement est garde tout de suite : si la page est rechargee pendant le chargement du lot (la demande
  // d'autorisation de la camera fait souvent quitter le navigateur), le demarrage le reprend (boot)
  state.launching = { id, key: key || '', label: !!label };
  save();
  await loadLot(id);
  state.launching = null;
  if (!state.lot) { save(); return; }
  if (key) setKey(id, key);
  // fiche ouverte par l'etiquette (publique, cle) du lot : elle compte deja dans la vérif, pas besoin de la rescanner
  if (label) addLabel(id);
  if (state.launched !== state.lotId) resetVerifHelp();
  state.launched = state.lotId;
  state.launchedLot = id;
  if (inCascade()) enterLevel(id);
  feedback.info();
  showLotInfo();
  switchTab('todo');
  // nouvelle demande : une action qui attendait encore la connexion (signalement, lot utilise...) est oubliee
  loginAction = null;
  // pas encore connecte : grande fenetre « Scannez votre carte » (gardee dans la session : rouverte au demarrage si
  // la page est rechargee avant la connexion)
  if (!hasIdentity()) openGate('verif');
  save();
  render();
}

async function launchFromFiche() {
  // reassort laisse en cours : abandonne, la vérif n'en est jamais un (restock-notes.js)
  if (!await dropRestock(true)) return;
  if (fiche.kind === 'item') {
    const where = fiche.item && fiche.item.last_location;
    const scanned = scannedFiche && scannedFiche.id === fiche.id ? scannedFiche : null;
    if (!where) return;
    islandPending(where);
    await launchVerif(where.id, '');
    // fiche ouverte par un scan dans le scanner : l'item scanne compte dans la vérif, sans le rescanner
    if (scanned && state.lot && lotById(where.id)) await scanItem(scanned);
  } else if (fiche.lot) {
    islandPending(fiche.lot);
    launchVerif(fiche.id, fiche.keyCheck === 'valid' ? fiche.key : '', fiche.label);
  }
}

// Item ouvert hors du lecteur pendant une vérif : on peut l'ajouter aux scans de la vérif en cours
function addFicheItem() {
  if (fiche.kind === 'pack') {
    const packScan = { kind: 'pack', code: fiche.key ? `pack?id=${fiche.id}&o=${fiche.key}` : `pack?id=${fiche.id}`, id: fiche.id, key: fiche.key };
    startCamera();
    ficheToScanner();
    switchTab('todo');
    scanPack(packScan);
    return;
  }
  const scan = parseCode(fiche.id);
  if (scan.kind !== 'item') return;
  startCamera();
  ficheToScanner();
  switchTab('todo');
  scanItem(scan);
}

$('#opening-close').addEventListener('click', closeOpening);
$('#fiche-launch').addEventListener('click', launchFromFiche);
$('#fiche-add').addEventListener('click', addFicheItem);
// « ← Retour » = retour du navigateur (comme le bouton retour d'Android) ; fiche ouverte directement (etiquette lue
// avec l'appareil photo, page rechargee) : le lecteur de la vérif en cours ou l'accueil remplace la fiche
$('#fiche-back').addEventListener('click', () => appBack(() => {
  closeFiche();
  if (state.lot) { history.replaceState(null, '', 'verif'); enterScanner(true, false); switchTab('todo'); }
  else { history.replaceState(null, '', new URL('./', document.baseURI).href); showHome('menu', false); }
}));
$('#fiche-home').addEventListener('click', () => {
  closeFiche();
  showHome('menu');
});

function renderFiche() {
  const body = $('#fiche-body');
  const launch = $('#fiche-launch');
  const add = $('#fiche-add');
  syncFicheMenu(); // « ⋯ » de la gestion et des admins (fiche-menu.js)
  add.hidden = true;
  $('#fiche-more').replaceChildren();
  $('#fiche-search').replaceChildren();
  $('#fiche-restock').hidden = true; // « Faire le réassort » : fiche d'un lot avec un reassort note (restock-notes.js)
  $('#fiche-launch-row').classList.remove('split');
  launch.hidden = false;
  $('#fiche-actions').hidden = false;
  launch.disabled = false;
  // Retour / Accueil : caches sur la fiche d'un objet perdu pour qui n'est pas connecte (la personne qui l'a
  // trouve), et pendant le chargement d'un item, tant qu'on ne sait pas si c'en est un
  const noNav = !hasIdentity() && !fiche.error && fiche.kind === 'item' && (!fiche.item || fiche.item.lost_object);
  $('#fiche-back').hidden = noNav;
  $('#fiche-home').hidden = noNav;
  if (fiche.error) {
    body.replaceChildren(el('div', { class: 'banner bad' }, fiche.error), showIds() ? el('p', { class: 'sub' }, fiche.id) : '');
    launch.disabled = true;
    return;
  }
  // sous-ecran de la fiche (historique recent, details) : la fiche reste dessous, sans ses boutons du bas
  if (fiche.view && (fiche.lot || fiche.item) && !fiche.offline) {
    $('#fiche-actions').hidden = true;
    renderFicheView(body);
    return;
  }
  if (fiche.kind === 'lot' && fiche.lot) renderLotFiche(body, fiche.lot);
  else if (fiche.kind === 'item' && fiche.item) renderItemFiche(body, fiche.item);
  else if (fiche.kind === 'pack' && fiche.pack) renderPackFiche(body, fiche.pack);
  else {
    body.replaceChildren(el('p', { class: 'sub' }, 'Chargement…'));
    launch.disabled = true;
  }
  if (fiche.offline && (fiche.lot || fiche.item || fiche.pack)) {
    const when = fmtOn(new Date(vcache.syncedAt()).toISOString());
    body.prepend(el('div', { class: 'banner warn' }, el('b', {}, 'Hors connexion'),
      el('div', {}, `Fiche de la dernière mise à jour, ${when}. La vérif peut se faire : elle sera envoyée au retour du réseau.`)));
  }
}

// Resultat de l'etiquette du scelle scannee, en tete de la fiche du lot
function sealBanner(lot) {
  const sealed = lot.is_sealed ? `Scellé${lot.seal_number ? ' n°' + lot.seal_number : ''} ${fmtOn(lot.sealed, { long: true })}`
    + (lot.sealed_by ? ' par ' + lot.sealed_by : '') : '';
  if (lot.seal_check === 'valid' && lot.unusable) {
    return el('div', { class: 'banner bad' }, el('b', {}, '✘ Scellé intact mais lot signalé non utilisable'),
      el('div', {}, 'Voir les signalements ci-dessous.'), sealed ? el('div', { style: 'font-weight:400' }, sealed) : '');
  }
  if (lot.seal_check === 'valid' && !lot.expired_count) {
    return el('div', { class: 'banner ok' }, el('b', {}, '🔒 Scellé intact'),
      el('div', {}, 'Lot valide sans vérif' + (lot.valid_until ? ` jusqu'au ${fmtDate(lot.valid_until)}` : '')),
      sealed ? el('div', { style: 'font-weight:400' }, sealed) : '');
  }
  if (lot.seal_check === 'valid') {
    return el('div', { class: 'banner bad' }, el('b', {}, onlyOutdated(lot) ? '✘ Scellé intact mais périmés' : '✘ Scellé intact mais objets à remplacer'),
      el('div', {}, onlyOutdated(lot) ? `${nb(lot.expired_count, 'objet périmé', 'objets périmés')} : lot à ouvrir`
        : `${nb(lot.expired_count, 'objet')} à remplacer (${replaceReason(lot)}) : lot à ouvrir`), sealed ? el('div', { style: 'font-weight:400' }, sealed) : '');
  }
  if (lot.seal_check === 'wrong') {
    return el('div', { class: 'banner warn' }, el('b', {}, "⚠ Étiquette d'un ancien scellé"),
      el('div', {}, 'Un scellé plus récent a été posé depuis : cette étiquette n\'est plus valable.'));
  }
  return el('div', { class: 'banner bad' }, el('b', {}, '✘ Scellé brisé'),
    el('div', {}, 'Le lot doit être vérifié.'),
    lot.unsealed ? el('div', { style: 'font-weight:400' }, `Scellé brisé ${fmtOn(lot.unsealed, { long: true })}`
      + (lot.unsealed_by ? ' par ' + lot.unsealed_by : '')) : '');
}

// Etat d'un lot en une ligne pour les secouristes et chefs : la couleur, un mot (« Vérifié ») et, en non gras, la
// date de la derniere vérif ; ni comptes ni raisons (gestion et admin gardent l'etat detaille)
function shortBanner(lot, status) {
  const { word, at } = shortStatus(lot, status);
  return el('div', { class: 'banner ' + status.kind }, word,
    at ? el('span', { class: 'when' }, ` (${fmtDateTime(at, { long: true })})`) : '');
}

// Bouton de la vérif de la fiche : titre et, en dessous, une indication (« Une vérif est nécessaire »)
function launchLabel(launch, title, hint) {
  setLabel(launch, 'verif', hint ? el('span', { class: 'launch-text' }, el('span', {}, title), el('span', { class: 'launch-sub' }, hint)) : title);
  launch.classList.toggle('with-sub', !!hint);
}

// Le lot est a verifier : orange ou rouge (vérif recommandee, incomplet, jamais verifie, scelle ouvert ou perime…),
// sauf un lot verifie et complet qui n'attend plus que son scelle
function verifNeeded(lot, status) {
  if (status.kind === 'ok') return false;
  return !(lot.seal_required && !lot.is_sealed && lot.last_verif && lot.complete && !lot.verif_recommended && !lot.unusable);
}

function renderLotFiche(body, lot) {
  const status = lotHeadStatus(lot);
  const full = detailed();
  // reassort laisse en cours sur ce lot : ce n'est pas une vérif (« Reprendre le réassort » a cote)
  const current = state.lotId === lot.id && verifInProgress() && state.restockMode !== lot.id;
  const launch = $('#fiche-launch');
  launchLabel(launch, current ? 'Reprendre la vérif' : 'Faire la vérif', !current && verifNeeded(lot, status) ? 'Une vérif est nécessaire' : '');
  // etiquette du scelle scannee : le lot reste ferme, pas de vérif a lancer tant qu'il est scelle (etiquette d'un
  // ancien scelle comprise : un scelle plus recent a ete pose depuis)
  const sealIntact = !!fiche.seal && lot.seal_check === 'valid';
  // lot scelle (scelle intact) : on ne le verifie jamais (Hippolyte, 2026-12-04), quelle que soit l'etiquette scannee
  const noVerif = !!lot.is_sealed;
  if (noVerif && !current) launch.hidden = true;
  // depart et lot utilise sous le bouton de la vérif, en bas de l'ecran : il remonte et se voit mieux
  const more = $('#fiche-more');
  // « Vérif recommandée » (lot utilise) : plus pour les secouristes, qui notent le reassort ; gestion et admin
  // l'ont dans le menu « ⋯ » si le reglage du serveur est coche, avec « Vérif nécessaire » (lotManageActions)
  more.replaceChildren(departButton(lot), ...ficheRestockButtons(lot, current, noVerif));
  // recherche a la camera : ce lot parmi d'autres, et ses items a remplacer (search.js)
  $('#fiche-search').replaceChildren(...lotSearchButtons(lot));
  $('#fiche-actions').hidden = launch.hidden && $('#fiche-add').hidden && !more.childElementCount && !$('#fiche-search').childElementCount;
  // lot unique (un VPS, une de ses armoires) : son nom en plus grand, sans le type dessous (c'est le meme)
  const single = !!lot.unique && !showIds();
  const parts = [
    // en-tete colle en haut pendant le defilement : le nom du lot et, quand le cadre d'etat est passe dessous, sa
    // bulle d'etat a droite du nom (ficheHeadScroll) ; le type et les liens PDF dessous defilent avec le reste
    el('div', { class: 'fiche-head' + (single ? ' single' : '') },
      el('h2', {}, lot.name),
      sealIntact ? '' : el('span', { class: 'head-state' }, stateBadge(status.kind, stateText(full ? status.label : shortStatus(lot, status).word)))),
    // fiche PDF et rapport date (gestion, admin) : dans le menu « ⋯ » de la barre (fiche-menu.js)
    single ? '' : el('div', { class: 'sub' }, withId(lotKind(lot), lot.id)),
    (lot.path || []).length ? el('p', { class: 'sub' }, 'Dans : ',
      ...lot.path.filter((parent) => !parent.hidden) // lot cache dans la hierarchie (B+ du VPS) : saute
        .flatMap((parent, index) => [index ? ' › ' : '', lotLink(parent)])) : '',
    fiche.seal ? sealBanner(lot) : '',
    sealIntact ? '' : stateCard(lot, status),
    // lot d'un referentiel (B+) : lignes de la liste dans aucun de ses sacs, a repartir au poste
    (lot.unplaced || []).length ? el('p', { class: 'warn-text' }, `Dans aucun sac : ${lot.unplaced.map((row) => row.type_name).join(', ')}`
      + (canSeeStock() ? ' (à répartir au poste : fiche du lot, onglet Répartition).' : '.')) : '',
    lotReportsBlock(lot),
    // gestion et admin : l'échange des prévisions qui concerne ce lot, à faire en passant (transfers.js)
    lotTransferBox(lot),
    reportButton({ lot: lot.id, lotName: lot.name, label: lot.name }),
    current ? el('p', {}, `▶ Vérif en cours sur ce téléphone : ${nb(state.scanned.length, 'scan')}.`) : '',
    ...ficheRestockParts(lot, current),
    lot.is_sealed && !sealIntact ? el('p', { class: 'seal-no-verif' }, `🔒 Scellé${full && lot.seal_number ? ' n°' + lot.seal_number : ''}`
      + " : on ne le vérifie pas tant que le scellé est intact. Pour l'utiliser, ouvrez-le et scannez l'étiquette"
      + " d'ouverture rangée à l'intérieur.") : '',
    // gestion et admin : seulement les dates qui demandent quelque chose (peremption, entretien en retard ou
    // proche) ; le reste (credit du reassort, lot global, scelle obligatoire, remplacements, toutes les dates) est
    // dans « Détails du lot » du menu « ⋯ » (fiche-menu.js)
    full ? lotUrgentDates(lot) : lotDatesLines(lot, false),
    // lots exiges : place fixe vide (rouge)
    (lot.slots_missing || []).length
      ? el('p', { class: 'danger-text' }, `✘ Lot manquant : ${lot.slots_missing.join(', ')}`) : '',
  ];

  // etiquette privee : scannee (cle verifiee par le serveur) ou ou la trouver
  const keyBox = [];
  if (fiche.keyCheck === 'valid') keyBox.push(el('b', {}, '🔑 Étiquette clé scannée : la vérif pourra être validée.'));
  else if (fiche.keyCheck) keyBox.push(el('b', {}, '✘ Étiquette clé refusée'), el('div', {}, fiche.keyError));
  keyBox.push(el('div', {}, lot.key_location ? `Emplacement : ${cap(lot.key_location)}` : 'Emplacement non renseigné'));
  if (fiche.keyCheck !== 'valid') {
    keyBox.push(el('div', { class: 'sub' }, "QR code rangé à l'intérieur du lot, à scanner pendant la vérif pour pouvoir la valider."));
  }
  // lot scelle intact : on ne le verifie pas, l'etiquette cle n'a pas a etre cherchee. Badge obligatoire (nom declare
  // desactive) : elle n'autorise rien de plus que l'etiquette publique, on n'en parle pas
  if (!noVerif && state.declaredAllowed) parts.push(el('h3', {}, 'Étiquette clé'),
    el('div', { class: 'key-box' + (fiche.keyCheck && fiche.keyCheck !== 'valid' ? ' bad' : '') }, ...keyBox));

  // contenu, comme la liste du lecteur : les sous-lots (ce qui est a traiter en haut), chacun dans une carte claire au
  // contour de la couleur de son etat, repliee sur une ligne et depliable a part ; ses sous-lots dans la carte, puis le
  // contenu propre du lot sous « Contenu de <lot> » (Hippolyte, 2026-12-13 : un lot global avec tous ses sous-lots en
  // barres sombres etait illisible)
  const ordered = attentionTree(lot.descendants || []);
  const kids = (id) => ordered.filter((row) => row.parent === id && row.id !== id);
  // objets d'un lot et de tous ses sous-lots (une armoire n'a souvent rien a elle)
  const objects = (row) => (row.item_count || 0) + kids(row.id).reduce((sum, child) => sum + objects(child), 0);
  const block = (sub, depth) => {
    const nodes = [];
    let shortage = false;
    const children = kids(sub.id);
    for (const child of children) {
      const inner = block(child, depth + 1);
      if (!(child.requirements || []).length && !inner.nodes.length) continue;
      shortage = shortage || inner.shortage;
      // sous-lot replie par defaut, deplie d'office s'il y manque quelque chose (ou qu'un item y est en rouge)
      const open = fiche.subFolds.has(child.id) ? fiche.subFolds.get(child.id) : inner.shortage;
      const subStatus = lotStatus(child);
      const toggle = () => { fiche.subFolds.set(child.id, !open); renderFiche(); };
      const below = kids(child.id).length;
      const facts = [lotKindShown(child), below ? nb(below, 'sous-lot') : '', full ? nb(objects(child), 'objet') : ''].filter(Boolean);
      nodes.push(el('div', { class: `sub-card ${subStatus.kind}${open ? ' open' : ''}` },
        el('div', { class: 'sub-card-head', onclick: toggle },
          el('button', { type: 'button', class: 'lot-fold' + (open ? ' open' : ''), 'aria-expanded': String(open),
            'aria-label': open ? `Replier ${child.name}` : `Afficher le contenu de ${child.name}`,
            onclick: (event) => { event.stopPropagation(); toggle(); } }),
          el('div', { class: 'main' }, el('div', { class: 'name' }, ficheLink('lot', child.id, child.name)),
            // ce qui ne va pas, en clair sous le nom ; sinon le genre du lot et ce qu'il contient
            subStatus.kind !== 'ok' ? el('div', { class: 'sub-card-state' }, stateText(subStatus.label)) : '',
            facts.length ? el('div', { class: 'sub' }, facts.join(' · ')) : ''),
          stateBadge(subStatus.kind, stateText(subStatus.label))),
        open && inner.nodes.length ? el('div', { class: 'sub-card-body' }, ...inner.nodes) : ''));
    }
    const own = ownLines(sub);
    shortage = shortage || own.shortage;
    if (own.nodes.length) {
      if (nodes.length) nodes.push(el('div', { class: 'content-own' }, `Contenu de ${sub.name}`));
      nodes.push(...own.nodes);
    }
    return { nodes, shortage };
  };
  const { nodes: content, shortage } = block(lot, 1);
  // lot avec des sous-lots : en tete du contenu, combien sont a traiter, a surveiller, en ordre
  const subLots = ordered.filter((row) => row.id !== lot.id && ((row.requirements || []).length || kids(row.id).length));
  if (subLots.length > 1) {
    const counts = { bad: 0, warn: 0, ok: 0 };
    for (const row of subLots) counts[lotStatus(row).kind in counts ? lotStatus(row).kind : 'bad'] += 1;
    const words = { bad: ['à traiter', 'à traiter'], warn: ['à surveiller', 'à surveiller'], ok: ['en ordre', 'en ordre'] };
    content.unshift(el('div', { class: 'sub-summary' }, el('span', {}, nb(subLots.length, 'sous-lot')),
      ...['bad', 'warn', 'ok'].filter((kind) => counts[kind]).map((kind) => el('span', { class: 'sub-summary-part ' + kind },
        stateBadge(kind), ` ${counts[kind]} ${words[kind][0]}`))));
  }
  if (!content.length) content.push(el('p', { class: 'sub' }, 'Aucun objet enregistré.'));
  // contenu replie par defaut pour tout le monde, titre discret avec un petit carre [+] : la liste ne doit pas
  // servir a une verif « a la main » ; la verif passe par « Faire la vérif ». Deplie s'il manque quelque chose
  if (fiche.contentOpen === null) fiche.contentOpen = shortage;
  parts.push(el('details', { class: 'fiche-content', open: fiche.contentOpen ? '' : null,
    ontoggle: (event) => { fiche.contentOpen = event.target.open; } }, el('summary', {}, 'Contenu'), ...content));
  body.replaceChildren(...parts);
  ficheHeadScroll();
}

// Recherche a la camera (search.js) : ce lot parmi d'autres, et ses items a remplacer parmi le reste de son contenu
function lotSearchButtons(lot) {
  const replace = lotItemsToReplace(lot);
  return [searchButton('Chercher ce lot', () => searchLot(lot)),
    replace.length ? searchButton(`${replace.length > 1 ? `Les ${replace.length} items` : 'L\'item'} à remplacer`,
      () => searchLotItems(lot, replace)) : ''].filter(Boolean);
}

// En-tete de la fiche pendant le defilement : quand le cadre d'etat passe sous le nom du lot (colle en haut), la bulle
// d'etat apparait a droite du nom, progressivement, au rythme du defilement. L'en-tete garde sa hauteur (pas de saut).
function ficheHeadScroll() {
  const body = $('#fiche-body');
  const head = body.querySelector('.fiche-head');
  if (!head) return;
  const card = body.querySelector('.state-card, #fiche-body > .banner');
  let progress = 1;
  if (card) {
    // part du cadre d'etat deja passee sous l'en-tete
    const under = head.getBoundingClientRect().bottom - card.getBoundingClientRect().top;
    progress = Math.min(1, Math.max(0, under / Math.max(1, card.offsetHeight * 0.8)));
  }
  head.style.setProperty('--collapse', progress.toFixed(3));
  head.classList.toggle('stuck', body.scrollTop > 2);
}
$('#fiche-body').addEventListener('scroll', ficheHeadScroll, { passive: true });

// Contenu propre d'un lot (ou d'un sous-lot) dans sa fiche : une jauge par type attendu, rangee par emplacement,
// ce qui est a traiter en haut. shortage : un item y manque ou y est en rouge (perime, inutilisable, disparu).
function ownLines(sub) {
  const content = [];
  let shortage = false;
  const requirements = sub.requirements || [];
  // emplacement d'un item dans le lot : celui prevu pour son type (ex. « pochette bleue »)
  const places = new Map(requirements.filter((row) => row.location).map((row) => [row.type, row.location]));
  const place = (item) => places.get(item.type) || '';
  const items = [...(sub.items || [])].sort((a, b) => place(a).localeCompare(place(b), 'fr')
    || a.type_name.localeCompare(b.type_name, 'fr')
    || String(a.peremption || '9').localeCompare(String(b.peremption || '9')));
  const missing = sub.missing_items || [];
  // une jauge par type attendu ; la fleche au bout deplie ses iids avec leur peremption (a remplacer en haut)
  const pairs = [...items.map((item) => [item, '']), ...missing.map((item) => [item, 'disparu'])];
  // un item d'un sous-type va sous son type a unites (200 mL de serum phy) quand son type n'est pas attendu
  const ofType = (type) => pairs.filter(([item]) => displayRow(requirements, item.type) === type)
    .sort((a, b) => iidAttention(a) - iidAttention(b));
  const flagged = (rows) => rows.some((pair) => iidAttention(pair) < 3);
  if (pairs.some((pair) => iidAttention(pair) < 2) || requirements.some((row) => row.present < row.required)) shortage = true;
  // types incomplets en haut, puis ceux qui ont un item a remplacer ou signale, puis 0/0, puis les complets
  // avec des emplacements (pochettes) : un titre par emplacement, dans l'ordre choisi par la TECH, le meme tri dedans
  const placed = requirements.some((row) => row.location);
  const lines = [];
  for (const row of requirements) {
    const rows = ofType(row.type);
    const none = row.present <= 0 && row.required <= 0 && !row.optional;
    lines.push({ rank: row.present < row.required ? 0 : flagged(rows) ? 1 : none ? 2 : row.optional && row.present < row.expected ? 2.5 : 3,
      row, rows: ficheFold(`${sub.id}:${row.type}`, rows,
        (arrow) => requirementLine(reqName(row) + (!placed && row.location ? ` (${row.location})` : ''), row.present, row, arrow)) });
  }
  // items hors definition (ou d'un rangement) : une ligne par type, sans jauge
  const known = new Set(requirements.map((row) => row.type));
  const extra = [...new Set(pairs.filter(([item]) => !known.has(displayRow(requirements, item.type))).map(([item]) => item.type))];
  const extraLines = [];
  for (const type of extra) {
    const rows = ofType(type);
    const label = rows[0][0].type_name + (requirements.length ? ' (hors définition)' : '');
    extraLines.push({ rank: flagged(rows) ? 1 : 3, rows: ficheFold(`${sub.id}:${type}`, rows, (arrow) => el('div', { class: 'req' },
      el('span', { class: 'label' }, label), el('span', { class: 'req-count' }, String(rows.filter(([, tag]) => !tag).length)), arrow)) });
  }
  const byRank = (list) => list.sort((a, b) => a.rank - b.rank);
  if (placed) {
    // emplacements a traiter en haut (meme rang que leurs types), l'ordre de la TECH a egalite
    const placeGroups = byPlace(lines, (line) => line.row.location)
      .map((entry) => ({ ...entry, rank: Math.min(...entry.rows.map((line) => line.rank)) }))
      .sort((a, b) => a.rank - b.rank);
    for (const { place: where, rows: list } of placeGroups) {
      // type a unites (200 mL) : compte pour une ligne, faite ou non ; type parent sans unite : en items
      const units = (row) => isGroupRow(row) && row.unit;
      const need = (row) => (units(row) ? 1 : row.optional ? row.expected || 0 : row.required);
      const done = (row) => (units(row) ? Number(row.present >= row.required) : row.present);
      const present = list.reduce((sum, line) => sum + Math.min(done(line.row), need(line.row)), 0);
      const required = list.reduce((sum, line) => sum + need(line.row), 0);
      const lacking = list.some((line) => line.row.present < line.row.required);
      content.push(el('div', { class: 'place-title' + (lacking ? ' incomplete' : '') },
        el('span', {}, '📍 ' + (where || 'Sans emplacement')), el('span', { class: 'count' }, `${present}/${required}`)));
      for (const line of byRank(list)) content.push(...line.rows);
    }
    for (const line of byRank(extraLines)) content.push(...line.rows);
  } else {
    for (const line of byRank([...lines, ...extraLines])) content.push(...line.rows);
  }
  return { nodes: content, shortage };
}

// Ce qu'un lot demande comme attention (meme regle que serializers.attention_rank) : 3 rouge, 2 orange, 1 une
// peremption ou une revision approche, 0 rien a faire ; un simple regroupement ne compte que par ses sous-lots
function lotAttention(lot) {
  if (!ownContent(lot)) return 0;
  const kind = lotStatus(lot).kind;
  if (kind !== 'ok') return kind === 'bad' ? 3 : 2;
  return lot.expiring_soon_count || lot.revision_late_count || lot.revision_soon_count
    || lot.disinfection_late_count || lot.disinfection_soon_count ? 1 : 0;
}

// Sous-lots (en profondeur d'abord, avec 'parent') reordonnes : a chaque niveau, les branches a traiter passent
// devant, chaque lot reste suivi de ses sous-lots et l'ordre d'origine departage les egalites
function attentionTree(rows) {
  const ids = new Set(rows.map((row) => row.id));
  const children = new Map();
  const roots = [];
  for (const row of rows) {
    if (ids.has(row.parent) && row.parent !== row.id) {
      if (!children.has(row.parent)) children.set(row.parent, []);
      children.get(row.parent).push(row);
    } else roots.push(row);
  }
  const ranks = new Map();
  const rank = (row) => {
    if (!ranks.has(row.id)) {
      ranks.set(row.id, lotAttention(row)); // garde-fou contre un cycle
      ranks.set(row.id, Math.max(ranks.get(row.id), ...(children.get(row.id) || []).map(rank)));
    }
    return ranks.get(row.id);
  };
  const ordered = [];
  const seen = new Set();
  const walk = (level) => {
    for (const row of [...level].sort((a, b) => rank(b) - rank(a))) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      ordered.push(row);
      walk(children.get(row.id) || []);
    }
  };
  walk(roots);
  walk(rows);
  return ordered;
}

// Rang d'un item deplie sous sa jauge : perime ou inutilisable, disparu, signale ou revision en retard, puis le reste
const iidAttention = ([item, missingTag]) => (item.expired ? 0 : missingTag ? 1
  : (item.reported && !item.unusable) || item.revision_late || item.disinfection_late ? 2 : 3);

// Ligne d'un type dans la fiche de lot, avec une fleche au bout pour deplier ses iids (replies par defaut,
// remis a zero a chaque fiche ouverte)
function ficheFold(key, rows, line) {
  if (!showIds()) return [line(null)];
  const open = fiche.folds.has(key);
  const arrow = el('button', { type: 'button', class: 'fold', disabled: !rows.length, 'aria-expanded': String(open),
    'aria-label': open ? 'Replier les objets' : 'Afficher les objets',
    onclick: () => { if (open) fiche.folds.delete(key); else fiche.folds.add(key); renderFiche(); } }, open ? '▾' : '▸');
  return [line(arrow), open ? el('ul', { class: 'iids' }, ...rows.map(([item, tag]) => iidRow(item, tag))) : ''];
}

// Item deplie sous sa jauge : iid et peremption, touche pour ouvrir sa fiche
function iidRow(item, missingTag) {
  return el('li', { class: item.expired ? 'expired' : missingTag ? 'missing' : '', onclick: () => openFiche('item', item.iid) },
    el('span', { class: 'iid' }, ficheLink('item', item.iid, item.iid)),
    el('span', { class: 'date' }, item.peremption ? fmtDate(item.peremption) : 'non périssable'),
    item.expired ? el('span', { class: 'tag red' }, badLabel(item)) : null,
    item.reported && !item.unusable ? el('span', { class: 'tag green' }, 'problème connu') : null,
    item.revision_late && !item.expired ? el('span', { class: 'tag orange' }, 'révision en retard') : null,
    item.disinfection_late && !item.expired ? el('span', { class: 'tag orange' }, 'désinfection en retard') : null,
    missingTag ? el('span', { class: 'tag orange' }, missingTag) : null);
}

// Dates d'un lot, communes a la fiche et a l'onglet Lot de la vérif : des mini-cartes cote a cote (prochaine
// peremption, et en vue complete prochaines revision et desinfection du materiel puis desinfection du lot lui-meme).
// Un seul noeud : on peut le passer a el() comme a replaceChildren(), qui ne deplie pas les tableaux.
function lotDatesLines(lot, full = true) {
  const cards = [expiryCard(lot)];
  if (full) cards.push(...revisionCards(lot), ...lotMaintenanceCards(lot));
  return el('div', { class: 'date-cards' }, ...cards);
}

// Fiche de la gestion et des admins : la peremption, et les entretiens seulement en retard ou dans les 30 jours
function lotUrgentDates(lot) {
  const due = [...revisionCards(lot), ...lotMaintenanceCards(lot)].filter((card) => card && card.classList.contains('soon'));
  return el('div', { class: 'date-cards' }, expiryCard(lot), ...due);
}

// Echeance dans les 30 jours (ou depassee) : carte au contour orange
const dueSoon = (date) => parseDate(date) - today() <= 30 * 86400000;

// Mini-carte d'une date : petit sur-titre (« Prochaine péremption »), la date en grand avec son icone, en sous-titre
// le premier concerne « et N autres » ; touchee, elle s'agrandit sur la liste. Fond blanc, contour gris, orange
// discret quand l'echeance approche : moins voyante que l'etat du lot et le signalement.
function dateCard({ icon: name, over, main, sub, soon, rows = [], extra = null }) {
  const more = rows.length > 1 || extra;
  const card = el('div', { class: 'date-card' + (soon ? ' soon' : '') + (more ? ' more' : '') });
  const head = el(more ? 'button' : 'div', { class: 'date-card-head', ...(more ? { type: 'button', 'aria-expanded': 'false',
    onclick: () => { const open = card.classList.toggle('open'); head.setAttribute('aria-expanded', String(open)); } } : {}) },
  icon(name),
  el('span', { class: 'date-card-text' },
    el('span', { class: 'date-card-over' }, over),
    el('span', { class: 'date-card-main' }, main),
    sub ? el('span', { class: 'date-card-sub' }, sub) : ''),
  more ? el('span', { class: 'date-card-arrow', 'aria-hidden': 'true' }) : '');
  card.append(head);
  if (more) {
    card.append(el('div', { class: 'date-card-body' },
      rows.length ? el('ul', {}, ...rows.map((row) => el('li', { class: row.cls || '' },
        el('span', { class: 'when' }, row.when), el('span', { class: 'what' }, row.what,
          row.where ? el('span', { class: 'where' }, ' · ' + row.where) : '')))) : '',
      extra || ''));
  }
  return card;
}

// Lignes d'une liste de dates (type, sous-lot, date) regroupees par type et date, triees : « 2 × Gants nitrile M »
function dateRows(entries, multi) {
  const groups = new Map();
  for (const entry of entries) {
    const key = `${entry.date || ''}|${entry.type}|${entry.lot}`;
    if (!groups.has(key)) groups.set(key, { ...entry, count: 0 });
    groups.get(key).count += 1;
  }
  return [...groups.values()].sort((a, b) => (a.late === b.late ? 0 : a.late ? -1 : 1) || String(a.date || '').localeCompare(String(b.date || '')))
    .map((row) => ({ when: row.label || (row.date ? fmtDate(row.date) : '–'), what: (row.count > 1 ? `${row.count} × ` : '') + row.type,
      where: multi ? row.lot : '', cls: row.cls || '' }));
}

// Seulement les prochaines echeances : la premiere et celles du mois qui la suit (30 jours), pas les suivantes
function nextWindow(entries) {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  if (!sorted.length) return sorted;
  const limit = parseDate(sorted[0].date).getTime() + 30 * 86400000;
  return sorted.filter((entry) => parseDate(entry.date).getTime() <= limit);
}

const othersText = (count) => (count > 0 ? ` et ${count} ${pl(count, 'autre', 'autres')}` : '');

// Prochaine peremption d'un lot et de ses sous-lots : la plus proche parmi les items pas encore perimes
function expiryCard(lot) {
  const lots = [lot, ...(lot.descendants || [])];
  const entries = [];
  let expired = 0;
  for (const sub of lots) {
    for (const item of sub.items || []) {
      // perime par la date seulement : un item signale inutilisable (expired aussi) n'est pas « déjà périmé »
      if (item.outdated ?? item.expired) {
        expired += 1;
        entries.push({ type: item.type_name, lot: sub.name, late: true, label: 'Périmé', cls: 'late' });
      } else if (item.peremption) entries.push({ type: item.type_name, lot: sub.name, date: item.peremption });
    }
  }
  const upcoming = nextWindow(entries.filter((entry) => !entry.late));
  const next = upcoming[0];
  const rows = dateRows([...entries.filter((entry) => entry.late), ...upcoming], lots.length > 1);
  const firstTypes = new Set(upcoming.map((entry) => entry.type));
  return dateCard({ icon: 'hourglass', over: 'Prochaine péremption', soon: !!expired || (next && dueSoon(next.date)),
    main: next ? fmtDate(next.date) : 'Aucune',
    sub: next ? next.type + othersText(firstTypes.size - 1) + (expired ? ` · ${nb(expired, 'déjà périmé', 'déjà périmés')}` : '')
      : expired ? nb(expired, 'objet déjà périmé', 'objets déjà périmés') : 'aucun objet périssable',
    rows });
}

// Revision et desinfection du lot lui-meme (cellule du VPS...), reglees au poste (fiche du lot, onglet Entretien) :
// date, et pour la gestion et les admins « Réviser » / « Désinfecter » et « Saisir la date » dans la carte
function lotPseudoItem(m) {
  return { iid: null, lot: m.lot, type_name: m.lot_name, status: 'active', maintenance: [m] };
}

function lotMaintenanceCards(lot) {
  return [['lot_revision', 'wrench'], ['lot_disinfection', 'drop']].map(([key, name]) => {
    const m = lot[key];
    if (!m) return '';
    const pseudo = lotPseudoItem(m);
    return dateCard({ icon: name, over: `${m.label} du lot`, soon: m.late || (m.due && dueSoon(m.due)),
      main: m.due ? fmtDate(m.due) : 'Pas prévue', sub: (m.late ? 'En retard · ' : '') + cycleText(m),
      extra: canSeeStock() ? el('div', { class: 'maintenance-row' },
        el('button', { type: 'button', class: 'primary revise-btn', onclick: () => openRevision(pseudo, m.kind) },
          icon(name), m.verb),
        el('button', { type: 'button', class: 'text-link', onclick: () => openMaintenanceDate(pseudo, m.kind) },
          `Saisir la date de ${m.noun}`)) : null });
  });
}

// Prochaine revision et prochaine desinfection du materiel d'un lot et de ses sous-lots (rien si le lot n'a pas de
// materiel a reviser ou a desinfecter), une carte par entretien
function revisionCards(lot) {
  const lots = [lot, ...(lot.descendants || [])];
  return [['revision', 'révision', 'wrench'], ['disinfection', 'désinfection', 'drop']].map(([kind, noun, name]) => {
    const entries = [];
    for (const sub of lots) {
      for (const item of sub.items || []) {
        if (!item[kind] || !item[kind + '_due']) continue;
        const late = !!item[kind + '_late'];
        entries.push({ type: item.type_name, lot: sub.name, date: item[kind + '_due'], late, cls: late ? 'late' : '',
          label: late ? `En retard (${fmtDate(item[kind + '_due'])})` : '' });
      }
    }
    if (!entries.length) return '';
    // en retard : c'est l'information principale ; sinon la prochaine date
    const late = entries.filter((entry) => entry.late).sort((a, b) => a.date.localeCompare(b.date));
    const upcoming = nextWindow(entries.filter((entry) => !entry.late));
    const first = late.length ? late : upcoming;
    const types = new Set(first.map((entry) => entry.type));
    return dateCard({ icon: name, over: `Prochaine ${noun}`, soon: late.length > 0 || dueSoon(upcoming[0].date),
      main: late.length ? 'En retard' : fmtDate(upcoming[0].date),
      sub: first[0].type + othersText(types.size - 1),
      rows: dateRows([...late, ...upcoming], lots.length > 1) });
  });
}

const ITEM_STATUS = { out: 'Sorti du stock', loose: 'Hors lot, pas encore en stock', missing: 'Signalé disparu', deleted: 'Marqué supprimé', replaced: 'Remplacé (périmé)' };

// Objet qu'on peut perdre (type coche « message objet perdu », ex : ordinateur) : la fiche est d'abord pour la
// personne qui l'a trouve et scanne son etiquette. Le message commun, sans etat vert, sans lot ni informations de
// verif (ces objets ne sont souvent dans aucune verif). Gestion/admin gardent un etat a remplacer et les dates utiles.
function renderLostObjectFiche(body, item) {
  $('#fiche-launch').hidden = true;
  const add = $('#fiche-add');
  add.hidden = !verifInProgress();
  add.textContent = `Ajouter aux scans de la vérif en cours (${state.lot ? state.lot.name : ''})`;
  $('#fiche-actions').hidden = add.hidden;
  const bad = item.disabled ? '✘ Désactivé : à remplacer' : item.unusable ? '✘ Signalé inutilisable : à remplacer'
    : item.outdated ? '✘ Périmé' : item.expired ? '✘ À remplacer' : '';
  const fact = (label, ...value) => [el('dt', {}, label), el('dd', {}, ...value)];
  const message = (item.lost_message || '').trim();
  body.replaceChildren(
    el('h2', {}, item.type_name),
    showIds() ? el('div', { class: 'sub' }, item.iid) : '',
    el('div', { class: 'lost-message' }, el('b', {}, 'Objet perdu ?'),
      message ? el('p', {}, message) : el('p', { class: 'sub' }, 'Aucun message défini.')),
    detailed() && bad ? el('div', { class: 'banner bad' }, bad) : '',
    hasIdentity() ? reportsBlock((item.reports || []).map((report) => ({ report }))) : '',
    hasIdentity() ? maintenanceButtons(item) : '',
    hasIdentity() ? reportButton({ item: item.iid, label: withId(item.type_name, item.iid), lot: item.location, lotName: item.location_name }) : '',
    detailed() ? el('dl', { class: 'facts' },
      item.peremption ? fact('Péremption', fmtDate(item.peremption)) : [],
      ...maintenanceList(item).map((m) => fact(m.label, m.due ? `prochaine le ${fmtDate(m.due)}` : 'pas encore prévue')),
      fact('Ajouté', item.added ? cap(fmtDateTime(item.added, { long: true })) + (item.added_by ? ' par ' + item.added_by : '') : '–'),
      item.deleted_reason ? fact('Raison', item.deleted_reason) : []) : '',
  );
}

function renderItemFiche(body, item) {
  if (item.lost_object) { renderLostObjectFiche(body, item); return; }
  const where = item.last_location;
  const launch = $('#fiche-launch');
  launchLabel(launch, where ? `Faire la vérif de ${where.name}` : 'Faire la vérif', '');
  launch.disabled = !where;
  // retrouver cet item-la parmi d'autres (search.js), meme signale disparu ; pas un item supprime
  if (item.status !== 'deleted') $('#fiche-search').replaceChildren(searchButton('Chercher cet item', () => searchItem(item)));
  const add = $('#fiche-add');
  add.hidden = !verifInProgress();
  add.textContent = `Ajouter aux scans de la vérif en cours (${state.lot ? state.lot.name : ''})`;
  const statusText = ITEM_STATUS[item.status];
  const late = maintenanceList(item).filter((m) => m.late);
  const blocking = late.find((m) => !m.usable);
  const banner = item.disabled ? { kind: 'bad', label: '✘ Désactivé : à remplacer' + (statusText ? ' · ' + statusText : '') }
    : item.unusable ? { kind: 'bad', label: '✘ Signalé inutilisable : à remplacer' + (statusText ? ' · ' + statusText : '') }
    : item.outdated ? { kind: 'bad', label: '✘ Périmé' + (statusText ? ' · ' + statusText : '') }
    : item.expired && blocking ? { kind: 'bad', label: `✘ ${blocking.label} en retard : inutilisable avant ${blocking.noun}` + (statusText ? ' · ' + statusText : '') }
    : item.expired ? { kind: 'bad', label: '✘ À remplacer' + (statusText ? ' · ' + statusText : '') }
    : late.length ? { kind: 'warn', label: `⚠ ${late.map((m) => m.label).join(' et ')} en retard, toujours utilisable` + (statusText ? ' · ' + statusText : '') }
    : statusText ? { kind: 'warn', label: '⚠ ' + statusText } : { kind: 'ok', label: '✔ Valide' };
  const fact = (label, ...value) => [el('dt', {}, label), el('dd', {}, ...value)];
  const place = where
    ? [...where.path.flatMap((parent) => [lotLink(parent), ' › ']), lotLink(where),
      where.current ? '' : el('div', { class: 'sub' }, 'Dernier emplacement connu' + (where.at ? `, quitté ${fmtOn(where.at, { long: true })}` : ''))]
    : [item.status === 'active' ? 'En stock · sans rangement' : 'Inconnu'];
  body.replaceChildren(
    el('h2', {}, item.type_name),
    showIds() ? el('div', { class: 'sub' }, item.iid) : '',
    el('div', { class: 'banner ' + banner.kind }, banner.label),
    item.reported && !item.unusable ? el('p', { class: 'hint' }, '✔ Problème connu du TECH : vous pouvez l\'utiliser.') : '',
    reportsBlock((item.reports || []).map((report) => ({ report }))),
    maintenanceButtons(item),
    reportButton({ item: item.iid, label: withId(item.type_name, item.iid), lot: item.location, lotName: item.location_name }),
    el('dl', { class: 'facts' },
      item.disabled ? fact('Désactivé', item.disabled_reason || '–', el('div', { class: 'sub' },
        [item.disabled_at ? cap(fmtOn(item.disabled_at, { long: true })) : '', item.disabled_by ? 'par ' + item.disabled_by : ''].filter(Boolean).join(' '))) : [],
      fact('Péremption', item.peremption ? fmtDate(item.peremption) : 'Non périssable'),
      // bouteille d'O2 (gauge.js) : derniere pression relevee sur la jauge et ce qu'il faut en faire
      item.gauge ? fact('Jauge', item.gauge_level != null
        ? `${item.gauge_level} bar · ${GAUGE_ZONE_TEXT[item.gauge_zone] || ''}` : 'Jamais relevée',
      el('div', { class: 'sub' }, [item.gauge_at ? cap(fmtOn(item.gauge_at, { long: true })) : '',
        item.gauge_by ? 'par ' + item.gauge_by : ''].filter(Boolean).join(' ')),
      item.gauge_advice ? el('div', { class: 'sub bad' }, item.gauge_advice) : []) : [],
      fact(where && !where.current ? 'Dernier lieu' : 'Emplacement', ...place),
      item.status === 'out' && item.out_until ? fact('Compté utilisé', `le ${fmtDate(item.out_until)} s'il ne revient pas`) : [],
      fact('Dernier passage', item.last_seen ? cap(fmtDateTime(item.last_seen, { long: true })) + (item.last_seen_by ? ' par ' + item.last_seen_by : '') : '–'),
      fact('Ajouté', item.added ? cap(fmtDateTime(item.added, { long: true })) + (item.added_by ? ' par ' + item.added_by : '') : '–'),
      item.tear_off || (item.label_style && item.label_style !== 'qr')
        ? fact('Étiquette', [{ small: 'QR code réduit', barcode: 'code-barres', sheet: 'planche' }[item.label_style] || '', item.tear_off ? 'à déchirer avant utilisation' : ''].filter(Boolean).join(', ')) : [],
      detailed() && item.consumable === false ? fact('Usage', 'non consommable : retiré d\'un lot, il passe hors lot (pas perdu)') : [],
      ...maintenanceList(item).flatMap((m) => [
        fact(m.label, m.due ? `prochaine le ${fmtDate(m.due)}` + (m.late ? ' (en retard)' : '') : 'pas encore prévue',
          el('div', { class: 'sub' }, cycleText(m) + (m.usable ? '' : ', inutilisable en retard'))),
        m.done_at ? fact(`Dernière ${m.noun}`, cap(fmtOn(m.done_at, { long: true })) + (m.done_by ? ' par ' + m.done_by : '')) : [],
        m.tasks.length ? fact(`Tâches de ${m.noun}`, el('ul', { class: 'tasks-facts' }, ...m.tasks.map((task) => el('li', {}, task)))) : [],
      ]),
      (item.tasks || []).length ? fact('Tâches à la vérif', el('ul', { class: 'tasks-facts' }, ...item.tasks.map((task) => el('li', {}, task)))) : [],
      item.deleted_reason ? fact('Raison', item.deleted_reason) : []),
    // bouteille d'O2 : gaz restant et autonomie aux debits courants, aiguille a placer (sans connexion, rien
    // d'enregistre : gauge.js)
    item.gauge ? el('div', { class: 'fiche-gauge' }, el('h3', {}, 'Autonomie de la bouteille'),
      el('p', { class: 'hint' }, 'Placez l\'aiguille comme sur le manomètre pour estimer l\'O2 restant.'),
      gaugeEstimator(item)) : '',
    where ? '' : el('p', { class: 'sub' }, "Aucun lot connu pour cet objet : il n'y a pas de vérif à lancer."),
  );
}


// Fiche d'un paquet ferme : etiquette du paquet scannee hors vérif (scanner, appareil photo du telephone), ou etiquette
// de paquet ouvert d'un paquet pre-etiquete. Pas de vérif a lancer depuis un paquet. Gestion et admins : ouvrir le
// paquet (les etiquettes de ses items partent au poste, a coller sur chaque item), puis « J'ai déjà étiqueté le
// contenu » (etiquette de paquet ouvert envoyee au poste, a poser de sorte qu'elle se dechire a l'ouverture).
function packBanner(pack) {
  const label = pack.open_label;
  const expired = !!(pack.peremption && parseDate(pack.peremption) < today());
  if (fiche.key) {
    if (!label || label.scanned === false) return { kind: 'bad', label: "✘ Ancienne étiquette de paquet ouvert : elle ne vaut plus rien" };
    if (!label.valid) return { kind: 'bad', label: `✘ Étiquette de paquet ouvert plus valable : ${label.problem.charAt(0).toLowerCase() + label.problem.slice(1)}` };
  }
  if (pack.disabled > 0 && pack.disabled >= pack.count) return { kind: 'bad', label: '✘ Désactivé : à remplacer' };
  if (expired) return { kind: 'bad', label: '✘ Périmé' };
  if (!pack.opened) return { kind: 'ok', label: '✔ Paquet fermé' };
  if (label && label.valid) return { kind: 'ok', label: '✔ Paquet pré-étiqueté : contenu déjà étiqueté' };
  return { kind: 'warn', label: '⚠ Paquet ouvert : ses objets se scannent un par un' };
}

async function packAction(path, body, done) {
  if (fiche.busy) return;
  fiche.busy = true;
  renderFiche();
  const token = fiche.token;
  try {
    const result = await api(`packs/${encodeURIComponent(fiche.id)}/${path}/`, { user: badge(), ...body });
    if (fiche.token !== token) return;
    fiche.pack = result.pack;
    feedback.good();
    done(result);
  } catch (e) {
    if (fiche.token !== token) return;
    feedback.bad();
    toast(e.message, true);
  } finally {
    if (fiche.token === token) { fiche.busy = false; renderFiche(); }
  }
}

function sendPackLabels(pack) {
  packAction('send-labels', {}, () => toast(
    `${nb(pack.count, 'étiquette envoyée', 'étiquettes envoyées')} au poste : lancez l'impression dans « Impressions en attente », puis collez-en une sur chaque objet.`));
}

async function prelabelPack(pack) {
  const count = pack.prelabel_count;
  const again = pack.open_label && pack.open_label.valid;
  const ok = await confirmDialog(again ? "Réimprimer l'étiquette de paquet ouvert ?" : "Le contenu est déjà étiqueté ?",
    (again ? "L'ancienne étiquette ne vaudra plus rien. " : '')
    + `Le paquet doit contenir ${nb(count, 'objet')} de ${pack.type_name}, chacun avec son étiquette. Une étiquette de paquet ouvert part au poste : `
    + "posez-la de sorte qu'elle se déchire à l'ouverture du paquet. Elle compte tout le contenu en vérif tant que personne n'a ouvert le paquet.",
    "Envoyer l'étiquette au poste");
  if (!ok) return;
  packAction('prelabel', { count }, () => toast("Étiquette de paquet ouvert envoyée au poste : collez-la de sorte qu'elle se déchire à l'ouverture."));
}

function packManageBlock(pack) {
  if (!state.user) {
    return pack.opened ? '' : el('button', { type: 'button', class: 'secondary pack-login', onclick: () => requireLogin('ouvrir ce paquet', renderFiche) },
      'Gestion ou TECH : connectez-vous pour ouvrir ce paquet');
  }
  if (!detailed()) return '';
  const parts = [];
  const button = (text, cls, onclick) => el('button', { type: 'button', class: cls, disabled: fiche.busy || fiche.offline, onclick }, text);
  if (!pack.opened) {
    parts.push(button(`Ouvrir le paquet et envoyer les ${nb(pack.count, 'étiquette')} au poste`, 'primary',
      () => sendPackLabels(pack)));
    parts.push(el('p', { class: 'sub' }, "Les étiquettes des objets sortent au poste (« Impressions en attente ») : collez-en une sur chaque objet."));
    return el('div', { class: 'pack-manage' }, ...parts);
  }
  if (!pack.labels_printed) {
    parts.push(el('p', { class: 'warn-text' }, "⚠ Les étiquettes des objets n'ont pas encore été imprimées au poste (« Impressions en attente »)."));
    parts.push(button('Renvoyer les étiquettes au poste', 'secondary', () => sendPackLabels(pack)));
  } else if (!pack.prelabel_blocked) {
    const again = pack.open_label && pack.open_label.valid;
    parts.push(button(again ? "Réimprimer l'étiquette de paquet ouvert" : `J'ai déjà étiqueté le contenu (${nb(pack.prelabel_count, 'objet')})`,
      again ? 'secondary' : 'primary', () => prelabelPack(pack)));
    if (!again) parts.push(el('p', { class: 'sub' }, "Objets étiquetés et remis dans le paquet : une étiquette de paquet ouvert le referme, à déchirer à l'ouverture. Le paquet compte alors en vérif sans le rouvrir."));
  } else if (!(pack.open_label && pack.open_label.valid)) {
    parts.push(el('p', { class: 'sub' }, pack.prelabel_blocked + '.'));
  }
  return parts.length ? el('div', { class: 'pack-manage' }, ...parts) : '';
}

function renderPackFiche(body, pack) {
  $('#fiche-launch').hidden = true; // pas de vérif depuis un paquet
  const add = $('#fiche-add');
  add.hidden = !verifInProgress() || !!packRefusal(pack, { key: fiche.key });
  add.textContent = `Ajouter aux scans de la vérif en cours (${state.lot ? state.lot.name : ''})`;
  $('#fiche-actions').hidden = add.hidden;
  const label = pack.open_label;
  const banner = packBanner(pack);
  const fact = (name, ...value) => [el('dt', {}, name), el('dd', {}, ...value)];
  const when = (at, by) => (at ? cap(fmtDateTime(at, { long: true })) + (by ? ' par ' + by : '') : '–');
  const prelabeled = !!(label && label.valid);
  const refused = fiche.key ? packRefusal(pack, { key: fiche.key }) : null;
  const advice = refused ? (label && label.valid && label.scanned === false
    ? "Elle a été remplacée : scannez l'étiquette de paquet ouvert actuelle, ou les objets un par un." : refused[1])
    : !pack.opened
    ? (detailed() ? '' : "Mieux vaut prendre des objets déjà étiquetés. Si vous devez ouvrir ce paquet, prévenez le TECH : ses objets n'ont pas encore d'étiquette.")
    : prelabeled ? "Chaque objet a déjà son étiquette : vous pouvez ouvrir le paquet, en déchirant l'étiquette de paquet ouvert."
      : "Scannez chacun de ses objets : l'étiquette du paquet ne compte plus en vérif.";
  body.replaceChildren(
    el('h2', {}, `${nb(prelabeled ? label.count : pack.count, 'unité')} × ${pack.type_name}`),
    el('div', { class: 'sub' }, showIds() ? `Paquet ${pack.id}` : 'Paquet'),
    el('div', { class: 'banner ' + banner.kind }, banner.label),
    advice ? el('p', { class: 'sub' }, advice) : '',
    reportsBlock((pack.reports || []).map((report) => ({ report }))),
    packManageBlock(pack),
    reportButton({ pack: pack.id, type: pack.type, label: withId(`Paquet de ${pack.type_name}`, pack.id) }),
    el('dl', { class: 'facts' },
      fact('Péremption', pack.peremption ? fmtDate(pack.peremption) : 'Non périssable'),
      fact('Unités', String(pack.count)),
      pack.disabled > 0 ? fact('Désactivés', `${pack.disabled} sur ${pack.count} : à remplacer comme des périmés`) : [],
      fact('Réceptionné', when(pack.created, pack.created_by)),
      fact('Ouvert', pack.opened ? when(pack.opened, pack.opened_by) : 'Non, toujours fermé'),
      pack.opened && detailed() ? fact('Étiquettes des objets', pack.labels_printed ? 'imprimées ' + fmtOn(pack.labels_printed, { long: true }) : 'pas encore imprimées') : [],
      label ? fact('Pré-étiqueté', when(label.at, label.by),
        el('div', { class: 'sub' }, label.valid ? `Étiquette de paquet ouvert valable, ${nb(label.count, 'objet')}`
          : `Étiquette de paquet ouvert plus valable : ${label.problem.charAt(0).toLowerCase() + label.problem.slice(1)}`)) : []),
  );
}


// Revision du materiel (fiche de l'item, « Réviser ») : connexion, taches toutes cochees, prochaine revision
// (par defaut aujourd'hui + la periodicite du type, modifiable)
function isoDay(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

function addMonths(d, months) {
  const day = d.getDate();
  const result = new Date(d.getFullYear(), d.getMonth() + months, 1);
  result.setDate(Math.min(day, new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate()));
  return result;
}

// Revision et desinfection de l'item sous une meme forme (serveur : item.maintenance). Repli sur les champs de la
// revision pour une fiche en cache d'avant la desinfection.
function maintenanceList(item) {
  if (item.maintenance) return item.maintenance;
  return item.revision ? [{ kind: 'revision', label: 'Révision', noun: 'révision', verb: 'Réviser', due: item.revision_due,
    late: !!item.revision_late, usable: item.revision_usable !== false, months: item.revision_months || 0,
    tasks: item.revision_tasks || [], done_at: item.revised_at, done_by: item.revised_by }] : [];
}

const MAINTENANCE_ICONS = { revision: 'wrench', disinfection: 'drop' };

// Periodicite et ou en est le cycle (« tous les 12 mois · mois 8 sur 12 »)
function cycleText(m) {
  return (m.months === 1 ? 'tous les mois' : `tous les ${m.months} mois`)
    + (m.cycle_month && m.months > 1 && !m.late ? ` · mois ${m.cycle_month} sur ${m.months} du cycle` : '');
}

// « Réviser », « Désinfecter » et « Saisir la date » (cycle recale a la main) : roles gestion et admin seulement
// (Hippolyte, 2026-11-18) ; les secouristes voient seulement la date sur la fiche
function maintenanceButtons(item) {
  if (['deleted', 'replaced'].includes(item.status) || !canSeeStock()) return '';
  const rows = maintenanceList(item);
  if (!rows.length) return '';
  return el('div', { class: 'maintenance-buttons' }, ...rows.map((m) => el('div', { class: 'maintenance-row' },
    el('button', { type: 'button', class: 'primary revise-btn', onclick: () => openRevision(item, m.kind) },
      icon(MAINTENANCE_ICONS[m.kind] || 'wrench'), m.verb),
    el('button', { type: 'button', class: 'text-link', onclick: () => openMaintenanceDate(item, m.kind) },
      `Saisir la date de ${m.noun}`))));
}

function openRevision(item, kind = 'revision') {
  const m = maintenanceList(item).find((row) => row.kind === kind);
  if (!m) return;
  requireLogin(`faire la ${m.noun}`, () => showRevision(item, m));
}

function afterMaintenance() {
  if (ficheOpen()) openFiche(fiche.kind, fiche.id, { key: fiche.key, seal: fiche.seal, push: false, label: fiche.label });
  if (state.homeView === 'events' && typeof loadEvents === 'function') loadEvents();
}

function showRevision(item, m) {
  const dialog = $('#revision');
  const tasks = m.tasks || [];
  $('#revision-title').textContent = `${m.label} : ${item.type_name}`;
  $('#revision-sub').textContent = [item.lot ? 'Lot' : idText(item.iid), m.due ? `prévue le ${fmtDate(m.due)}` : ''].filter(Boolean).join(' · ');
  $('#revision-intro').textContent = item.lot ? `${m.label} du lot lui-même (cellule, caisson...), faite aujourd'hui.` : tasks.length ? `Cochez toutes les tâches de la ${m.noun}.` : 'Pas de tâche définie pour ce type.';
  $('#revision-next-label').textContent = `Prochaine ${m.noun} le`;
  setLabel($('#revision-ok'), 'check', `Enregistrer la ${m.noun}`);
  const boxes = tasks.map(() => el('input', { type: 'checkbox' }));
  const next = $('#revision-next');
  const update = () => { $('#revision-ok').disabled = !boxes.every((box) => box.checked) || !next.value; };
  for (const box of boxes) box.addEventListener('change', update);
  $('#revision-list').replaceChildren(...tasks.map((task, index) => el('li', {}, el('label', {}, boxes[index], ' ', task))));
  const tomorrow = new Date(today().getTime() + 86400000);
  next.min = isoDay(tomorrow);
  next.value = isoDay(addMonths(today(), m.months || 1));
  next.oninput = update;
  $('#revision-next-hint').textContent = `Par défaut dans ${nb(m.months, 'mois', 'mois')} (périodicité du ${item.lot ? 'lot' : 'type'}).`;
  $('#revision-note').value = '';
  $('#revision-error').textContent = '';
  update();
  $('#revision-form').onsubmit = async (event) => {
    event.preventDefault();
    $('#revision-ok').disabled = true;
    try {
      if (item.lot) {
        await api(`lots/${encodeURIComponent(item.lot)}/maintenance/`, { user: credentials(), kind: m.kind, done: true,
          next_due: next.value, note: $('#revision-note').value });
      } else {
        await api(`items/${encodeURIComponent(item.iid)}/revision/`, { user: credentials(), kind: m.kind, tasks,
          next_due: next.value, note: $('#revision-note').value });
      }
      dialog.close();
      feedback.info();
      toast(`${m.label} enregistrée : prochaine le ${fmtDate(next.value)}.`);
      afterMaintenance();
    } catch (e) {
      update();
      $('#revision-error').textContent = e.message;
      if (e.status === 403) { state.user = null; save(); render(); }
    }
  };
  $('#revision-cancel').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}

// Date de revision ou de desinfection saisie a la main (gestion/admin) : derniere faite (la prochaine se calcule
// avec la periodicite) ou prochaine directement, pour recaler le cycle sans faire l'entretien dans le logiciel.
function openMaintenanceDate(item, kind) {
  const m = maintenanceList(item).find((row) => row.kind === kind);
  if (!m) return;
  requireLogin(`saisir la date de ${m.noun}`, () => showMaintenanceDate(item, m));
}

function showMaintenanceDate(item, m) {
  const dialog = $('#maintenance-date');
  const last = $('#maintenance-last');
  const next = $('#maintenance-next');
  $('#maintenance-title').textContent = `Date de ${m.noun} : ${item.type_name}`;
  $('#maintenance-sub').textContent = [item.lot ? 'Lot' : idText(item.iid), m.due ? `prévue le ${fmtDate(m.due)}` : 'pas encore prévue',
    cycleText(m)].filter(Boolean).join(' · ');
  $('#maintenance-last-label').textContent = `Dernière ${m.noun} faite le`;
  $('#maintenance-next-label').textContent = `Prochaine ${m.noun} le`;
  last.max = isoDay(today());
  last.value = m.done_at ? m.done_at.slice(0, 10) : '';
  next.value = m.due || '';
  let nextTouched = false;
  const update = () => {
    $('#maintenance-ok').disabled = !last.value && !next.value;
    $('#maintenance-hint').textContent = last.value && !nextTouched
      ? `Prochaine calculée : dernière + ${nb(m.months, 'mois', 'mois')}.` : 'La prochaine peut être passée si le retard est constaté.';
  };
  last.oninput = () => {
    if (last.value && !nextTouched) next.value = isoDay(addMonths(parseDate(last.value), m.months || 1));
    update();
  };
  next.oninput = () => { nextTouched = true; update(); };
  $('#maintenance-note').value = '';
  $('#maintenance-error').textContent = '';
  update();
  $('#maintenance-form').onsubmit = async (event) => {
    event.preventDefault();
    $('#maintenance-ok').disabled = true;
    try {
      const dates = { user: credentials(), last_done: last.value || null, next_due: next.value || null,
        note: $('#maintenance-note').value };
      const body = item.lot
        ? await api(`lots/${encodeURIComponent(item.lot)}/maintenance/`, { ...dates, kind: m.kind })
        : await api(`items/${encodeURIComponent(item.iid)}/maintenance/date/`, { ...dates, kind: m.kind });
      dialog.close();
      toast(`${m.label} : prochaine le ${fmtDate(item.lot ? body.maintenance.due : body[m.kind + '_due'])}.`);
      afterMaintenance();
    } catch (e) {
      update();
      $('#maintenance-error').textContent = e.message;
      if (e.status === 403) { state.user = null; save(); render(); }
    }
  };
  $('#maintenance-cancel').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}

// Rapport d'etat d'un lot a une date donnee (admins, web seulement) : derniere verif, contenu detaille avec iid
// et peremption, sous-lots en cascade, qui l'a edite et quand, case « Certifié par le TECH <antenne> ». Le PDF
// arrive par une requete POST (badge) : il s'ouvre ensuite par un lien, clic de l'utilisateur (bloqueurs de popups).
let stateReportUrl = null;
function openStateReport(lot) {
  const dialog = $('#state-report');
  const now = new Date();
  $('#state-report-lot').textContent = withId(lot.name, lot.id) + ((lot.descendants || []).length > 1 ? ' et ses sous-lots' : '');
  $('#state-report-day').value = isoDay(now);
  $('#state-report-day').max = isoDay(now);
  $('#state-report-time').value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  $('#state-report-antenna').value = state.antennaName || '';
  $('#state-report-error').textContent = '';
  $('#state-report-ready').hidden = true;
  $('#state-report-ok').disabled = false;
  $('#state-report-form').onsubmit = async (event) => {
    event.preventDefault();
    const ok = $('#state-report-ok');
    ok.disabled = true;
    $('#state-report-error').textContent = '';
    $('#state-report-ready').hidden = true;
    const antenna = $('#state-report-antenna').value.trim();
    const at = `${$('#state-report-day').value}T${$('#state-report-time').value}`;
    try {
      let response;
      for (let attempt = 0; ; attempt += 1) {
        await ensureDeviceAccess(); // jeton court a jour (connexion liee a l'appareil, web/app/device.js)
        try {
          response = await fetch(new URL(`lots/${encodeURIComponent(lot.id)}/state-report/`, API), {
            method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/pdf, application/json' },
            body: JSON.stringify({ user: credentials(), at, antenna }) });
        } catch (e) {
          throw Object.assign(new Error('Serveur injoignable, vérifiez le réseau.'), { status: 0 });
        }
        if (response.ok) break;
        let data = {};
        try { data = await response.json(); } catch (e) { /* reponse vide */ }
        // PIN ou passkey a redonner (seulement si le serveur l'exige) : le rapport repart une fois verifie
        if (!attempt && data.verify_required && state.user && state.user.device && await askDeviceVerification()) continue;
        throw Object.assign(new Error(data.error || data.detail || `Erreur ${response.status}`), { status: response.status });
      }
      const blob = await response.blob();
      state.antennaName = antenna;
      if (stateReportUrl) URL.revokeObjectURL(stateReportUrl);
      stateReportUrl = URL.createObjectURL(blob);
      const name = (/filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '') || [])[1] || 'rapport.pdf';
      const [day, time] = [$('#state-report-day').value, $('#state-report-time').value];
      $('#state-report-ready').replaceChildren(
        el('a', { class: 'button-link', href: stateReportUrl, target: '_blank', rel: 'noopener' }, `📋 Ouvrir le rapport au ${fmtDate(day)} à ${time}`),
        el('a', { class: 'link', href: stateReportUrl, download: name }, 'Télécharger'));
      $('#state-report-ready').hidden = false;
      feedback.info();
    } catch (e) {
      $('#state-report-error').textContent = e.message;
      if (e.status === 403) { state.user = null; save(); render(); dialog.close(); }
    }
    ok.disabled = false;
  };
  $('#state-report-cancel').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}

// Signalements en cours sur une fiche (lot, sous-lot, item) : toujours visibles, pour tous, sous l'etat ; les
// inutilisables en haut. entries : [{report, where}] (where : lot ou item concerne, s'il n'est pas evident)
function reportsBlock(entries) {
  if (!entries.length) return '';
  const sorted = [...entries].sort((a, b) => Number(a.report.usable) - Number(b.report.usable));
  return el('div', { class: 'fiche-reports' }, el('h3', {}, entries.length > 1 ? 'Signalements en cours' : 'Signalement en cours'),
    ...sorted.map(({ report, where, name, item }) => el('div', { class: 'reported-item' + (report.usable ? ' ok' : ' bad') },
      // ce qui est inutilisable, dit dans le titre (la compresse, pas le sac), et quoi faire
      el('b', {}, report.usable ? (name ? `✔ ${name} : problème connu, utilisable` : '✔ Problème connu, utilisable')
        : name ? `✘ ${name} inutilisable : à remplacer` : '✘ Non utilisable : signalé'),
      where ? el('div', {}, where) : '',
      !report.usable && item ? el('div', { class: 'report-todo' },
        'Remplacez-le par un neuf : faites la vérif en scannant le neuf, et sortez celui-ci du lot.') : '',
      el('div', { class: 'sub' }, `${report.status_label} · signalé par ${report.by} ${fmtOn(report.created, { long: true })}`),
      report.comment ? el('p', { class: 'comment' }, '« ' + report.comment + ' »') : el('p', { class: 'sub' }, 'Sans commentaire.'),
      ...repliesBlock(report))));
}

// Reponses du TECH a un signalement (deux au plus, apres le message du signalement) : celle donnee en le passant en
// cours, puis celle de la resolution
function repliesBlock(report) {
  return [
    report.note ? el('p', { class: 'note' }, '💬 ' + report.note) : '',
    report.resolution_note ? el('p', { class: 'note' }, '✔ ' + report.resolution_note) : '',
  ];
}

// Signalements en cours d'un lot et de ses sous-lots : sur le lot lui-meme, sur un type d'item, ou sur un item
// qu'il contient (avec ce qui est concerne, quand ce n'est pas le lot de la fiche)
function lotReportsBlock(lot) {
  const entries = [];
  const seen = new Set();
  for (const sub of [lot, ...(lot.descendants || [])]) {
    for (const report of sub.reports || []) {
      if (seen.has(report.id)) continue;
      seen.add(report.id);
      const what = report.type_name ? `${report.type_name} (${sub.name})` : sub.id === lot.id ? '' : sub.name;
      entries.push({ report, name: report.type_name || (sub.id === lot.id ? '' : sub.name),
        where: what ? el('span', {}, 'Concerne : ', sub.id === lot.id ? what : ficheLink('lot', sub.id, what)) : '' });
    }
    for (const item of sub.items || []) {
      for (const report of item.reports || []) {
        if (seen.has(report.id)) continue;
        seen.add(report.id);
        const what = withId(item.type_name, item.iid);
        entries.push({ report, name: item.type_name, item: true, where: el('span', {}, 'Concerne : ', ficheLink('item', item.iid, what),
          sub.id === lot.id ? '' : ` (${sub.name})`) });
      }
    }
  }
  return reportsBlock(entries);
}

// Item (ou paquet ferme) signale scanne, quel que soit le signalement : popup avec les signalements ouverts et
// leurs commentaires, et bip. Une seule fois par objet sur une courte duree (fiche rouverte, rescan).
let lastReportAlert = { key: '', at: 0 };
function alertReports(key, title, reports) {
  if (!reports || !reports.length) return;
  if (lastReportAlert.key === key && Date.now() - lastReportAlert.at < 30000) return;
  lastReportAlert = { key, at: Date.now() };
  feedback.warn();
  $('#reported-title').textContent = title;
  $('#reported-body').replaceChildren(...reports.map((report) => el('div', { class: 'reported-item' + (report.usable ? '' : ' bad') },
    el('b', {}, report.usable ? '✔ Problème connu : vous pouvez l\'utiliser' : '✘ Inutilisable : à remplacer'),
    el('div', { class: 'sub' }, `${report.status_label} · signalé par ${report.by} ${fmtOn(report.created)}`),
    report.comment ? el('p', { class: 'comment' }, '« ' + report.comment + ' »') : el('p', { class: 'sub' }, 'Sans commentaire.'),
    ...repliesBlock(report))));
  const dialog = $('#reported');
  $('#reported-close').onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}
