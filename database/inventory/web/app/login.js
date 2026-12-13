/* QRProtec - front web : grande fenetre de connexion (badge, nom et PIN), web partage. */
'use strict';

// Grande fenetre de connexion : pour les secouristes qui ne font pas encore le lien entre leur carte et le
// telephone. Elle prend tout l'ecran au debut d'une vérif (et pour toute connexion depuis l'accueil) : la camera au
// milieu, « Scannez votre carte », et la connexion par nom.

const gateOpen = () => document.body.classList.contains('login-gate');

function openGate(after = '', action = null) {
  pendingAfterLogin = after;
  setLoginAction(action);
  // vérif lancee : la demande de connexion est gardee avec la vérif, rouverte si la page est rechargee avant la
  // connexion (boot), au lieu de laisser le lecteur sans connexion
  state.loginAsked = after === 'verif';
  save();
  // derniere connexion de ce telephone par passkey (pas sur un web partage) : la passkey d'abord (web/app/passkey.js)
  if (passkeyFirst()) { tryPasskeyFirst(() => showGate(after)); return; }
  showGate(after);
}

function showGate(after) {
  // vérif : la connexion sera exigee pour valider (plus d'invite qui se declare lui-meme, Hippolyte 2026-12-04)
  const verif = after === 'verif' || (!inHome() && !ficheOpen());
  $('#login-gate-text').textContent = verif ? 'Connectez-vous pour que votre vérif soit à votre nom.' : 'Connectez-vous pour continuer.';
  $('#login-gate-later').textContent = 'Annuler';
  document.body.classList.add('login-gate');
  $('#login-gate').hidden = false;
  placeGateCamera();
  $('#scan-hint').textContent = 'Scannez votre carte de connexion';
  startCamera();
  if (inHome()) renderHomePage();
}

// done : connexion reussie (sinon fermee par « Annuler »)
function closeGate(done = false) {
  if (!gateOpen()) return;
  document.body.classList.remove('login-gate');
  $('#login-gate').hidden = true;
  if (!done) { pendingAfterLogin = ''; loginAction = null; }
  if (state.loginAsked) { state.loginAsked = false; save(); }
  if (inHome() || ficheOpen()) { cameraWanted = false; syncCamera(); }
  render();
  if (inHome()) renderHomePage();
}

// la camera (#camera, toujours au meme endroit du DOM) se pose sur l'emplacement reserve de la fenetre
function placeGateCamera() {
  if (!gateOpen()) return;
  const box = $('#login-gate-cam').getBoundingClientRect();
  const style = document.body.style;
  style.setProperty('--gate-left', `${box.left}px`);
  style.setProperty('--gate-top', `${box.top}px`);
  style.setProperty('--gate-width', `${box.width}px`);
  style.setProperty('--gate-height', `${box.height}px`);
}
window.addEventListener('resize', placeGateCamera);
$('#login-gate').addEventListener('scroll', placeGateCamera);

$('#login-gate-name').addEventListener('click', () => openNameLogin());
$('#login-gate-later').addEventListener('click', () => closeGate());

$('#reader-close').addEventListener('click', (event) => { event.stopPropagation(); closeReader(); });
$('#reader-name').addEventListener('click', (event) => { event.stopPropagation(); openNameLogin(); });

// Badge scanne : le petit lecteur se ferme et la page demandee s'ouvre. La carte scannee hors de l'appli
// (badge?m=...) ou dans le scanner vide (aucun lot, aucun scan) mene aussi a l'accueil : apres un scan
// (item seul, hors vérif compris), on reste dans le scanner.
function afterLogin() {
  const next = pendingAfterLogin === 'verif' ? '' : pendingAfterLogin; // vérif lancee : on y reste
  if (state.loginAsked) { state.loginAsked = false; save(); } // connecte (passkey comprise) : plus rien a rouvrir
  if (gateOpen()) closeGate(true);
  if (readerOpen()) closeReader();
  if (ficheOpen()) { // connexion depuis une fiche (signalement) : on y reste, avec les actions du role
    openFiche(fiche.kind, fiche.id, { key: fiche.key, seal: fiche.seal, push: false, label: fiche.label, view: fiche.view });
    return;
  }
  if (next === 'stock' && !canSeeStock()) toast("La gestion de la TECH est réservée aux rôles gestion et admin.", true);
  if (next) showHome(next === 'stock' && !canSeeStock() ? 'menu' : next);
  else if (!inHome() && !verifInProgress() && !state.lot && !state.scanned.length
    && !state.pinReset) showHome('menu');
  else if (inHome()) showHome(state.homePage || 'menu', false);
}

// local : la session est deja finie cote serveur (sinon elle y est fermee, et la cle de l'appareil effacee)
function logout(message, { local = false } = {}) {
  if (!local) closeDeviceSession(state.user);
  state.user = null;
  toast(message || 'Déconnecté.');
  save();
  live.identity();
  state.reports = null;
  stopDepartScan();
  Object.assign(depart, { index: null, id: '', data: null, form: null, options: null });
  if (inHome() && ['live', 'stock', 'reports'].includes(state.homePage)) showHome('menu', false);
  else if (settingsOpen()) renderSettings(); // reglages ouverts : sections des connectes masquees
  render();
}

// Web partage : deconnexion apres 1h sans activite, verifiee chaque minute et avant de compter un nouveau geste
// (la tablette en veille suspend les minuteries : le premier toucher au reveil deconnecte d'abord)
function checkSharedIdle() {
  if (!state.user || !sharedWeb() || Date.now() - lastActivity() < SHARED_IDLE_MS) return;
  logout('Déconnecté après 1h sans activité.');
}
function userActive() {
  checkSharedIdle();
  noteActivity();
}
for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, userActive, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkSharedIdle(); });
setInterval(checkSharedIdle, 60 * 1000);

$('#home-user').addEventListener('click', async () => {
  if (state.user) {
    if (await confirmDialog(`Déconnecter ${state.user.prenom} ?`, '', 'Se déconnecter')) logout();
  } else if (readerOpen()) closeReader();
  else openReader();
});

// La fleche du haut fait le retour du navigateur, comme le bouton retour d'Android (Hippolyte, 2026-12-06 ; avant :
// toujours l'accueil, a cause des listes de materiel supprimees depuis). Arrive sans historique de l'appli (lien
// direct, page rechargee) : la page parente remplace l'entree courante, on ne sort pas de l'appli.
// Gestion de la TECH (pages, ecrans, cartes des secouristes, tableau de bord) : parent = sa grille ; debug des codes
// et stats de l'annee (caches dans État des stocks et Prévisions) : leur page ; un départ : la liste des départs ;
// le reste : l'accueil.
function homeUp() {
  const page = state.homePage;
  if ((page === 'stock' && state.homeView) || ['cards', 'dashboard'].includes(page)) { techUp(''); return; }
  let url = './';
  if (page === 'debug' || page === 'stats') {
    state.homeView = page === 'debug' ? 'stock' : 'forecast';
    showHome('stock', false);
    url = './#' + techHash();
  } else if (page === 'depart' && (depart.id || depart.form)) {
    depart.form = null;
    openDepartIndex(false);
    url = './#depart';
  } else {
    depart.id = ''; depart.data = null; depart.form = null;
    showHome('menu', false);
  }
  history.replaceState(null, '', new URL(url, document.baseURI).href);
}
$('#home-back').addEventListener('click', () => appBack(homeUp));
// « ‹ » du scanner : retour du navigateur, comme toutes les fleches (la fiche d'ou la vérif est partie, sinon l'accueil)
$('#go-home').addEventListener('click', (event) => { event.stopPropagation(); appBack(() => showHome('menu')); });
document.querySelectorAll('.tile').forEach((tile) => tile.addEventListener('click', () => {
  const page = tile.dataset.go;
  if (page === 'scan') { enterScanner(); return; }
  if (page === 'verif') { enterScanner(true, true, true); return; }
  if (page === 'live' && !state.user) { openReader('live'); toast('Scannez votre carte de connexion pour suivre les vérifs.'); return; }
  if (page === 'stock' && !state.user) { openReader('stock'); toast('Scannez votre carte de connexion pour voir les stocks.'); return; }
  if (page === 'reports' && !state.user) { openReader('reports'); toast('Scannez votre carte de connexion pour suivre les signalements.'); return; }
  if (page === 'depart') { depart.id = ''; depart.data = null; depart.form = null; }
  if (page === 'stock') state.homeView = ''; // la grille de la Gestion de la TECH
  if (page === 'depart' && !state.user) { openReader('depart'); toast('Scannez votre carte de connexion pour voir les départs.'); return; }
  if (page === 'stock' && !canSeeStock()) { toast("La gestion de la TECH est réservée aux rôles gestion et admin.", true); return; }
  showHome(page);
}));
// bouton retour du telephone : l'adresse dit quoi afficher (fiche d'un lot ou d'un item, lecteur, page de l'accueil)
window.addEventListener('popstate', () => {
  if (popSkip) { popSkip = false; return; } // entree retiree par dropAppEntry (utils.js), l'ecran est deja le bon
  // retour a l'accueil (utils.js goHome) : la premiere entree de l'appli devient l'accueil, quoi qu'elle montrait
  if (homePending) {
    homePending = false;
    screenSlide('back'); // l'ecran qu'on quitte part a droite (scanner-ui.js)
    if (searchOpen()) closeSearch();
    if (restockListOpen()) closeRestock();
    depart.id = ''; depart.data = null; depart.form = null;
    history.replaceState(null, '', new URL('./', document.baseURI).href);
    showHome('menu', false);
    return;
  }
  const entry = history.state || {};
  // recherche ouverte (search.js) : le retour la ferme, la page d'en dessous n'a pas bouge ; entree d'une recherche
  // deja fermee (avancer dans l'historique) : sautee
  if (searchOpen() && !entry.search) {
    screenSlide('back'); // l'ecran d'en dessous sort de l'ile de la recherche (scanner-ui.js)
    closeSearch();
    return;
  }
  if (entry.search && !searchOpen()) { history.back(); return; }
  // ecran deja ferme par un de ses boutons (liste de courses du reassort) : son entree est sautee
  if (entry.skip) { history.back(); return; }
  // lecteur d'un reassort fini ou abandonne (restock-notes.js) : saute aussi, retour a la fiche d'avant
  if (entry.restockVerif && state.restockMode !== entry.restockVerif) { history.back(); return; }
  screenSlide('back'); // l'ecran qu'on quitte part a droite, celui d'avant revient de la gauche (scanner-ui.js)
  // liste de courses du reassort ouverte : le retour la ferme (comme « ← Continuer la vérif »)
  if (restockListOpen() && !entry.restock) closeRestock();
  const route = location.pathname.replace(/\/+$/, '').split('/').pop();
  const { params } = labelParams(route, location.search);  // ids sans le code de l'antenne
  // meme fiche, autre sous-ecran (historique recent, details : fiche-menu.js) : rien a recharger
  const view = entry.ficheView || '';
  if (route === 'verif' && params.get('lot') && ficheSameRoute('lot', params.get('lot'))) { setFicheView(view); return; }
  if ((route === 'item' || route === 'task') && expandIid(params.get('id')) && ficheSameRoute('item', expandIid(params.get('id')))) {
    setFicheView(view);
    return;
  }
  if (route === 'verif' && params.get('lot')) { openFiche('lot', params.get('lot'), { push: false, view }); return; }
  if (route === 'seal' && params.get('lot') && params.get('s') && ficheSameRoute('lot', params.get('lot')) && fiche.seal === params.get('s')) {
    setFicheView(view);
    return;
  }
  if (route === 'seal' && params.get('lot') && params.get('s')) {
    openFiche('lot', params.get('lot'), { seal: params.get('s'), push: false });
    return;
  }
  if ((route === 'item' || route === 'task') && expandIid(params.get('id'))) { openFiche('item', expandIid(params.get('id')), { push: false, view }); return; }
  if (route === 'pack' && params.get('id')) { openFiche('pack', params.get('id'), { key: params.get('o') || '', push: false }); return; }
  closeFiche();
  const departId = new URLSearchParams(location.search).get('depart') || '';
  if (depart.id !== departId) { stopDepartScan(); depart.id = departId; depart.data = null; }
  depart.form = null;
  const page = route === 'verif' ? 'scan' : pageFromHash(location.hash);
  if (page === 'scan') enterScanner(true, false);
  else showHome(page, false);
});

// Page d'un lot (depuis l'etat des lots ou le suivi) : sa fiche
function openLot(id) {
  openFiche('lot', id);
}

// Lots caches dans la hierarchie (Lots.hidden_in_verif, ex : le B+ du VPS) : retires de l'arbre, leurs sous-lots
// remontent dans le lot qui les contient (parent et profondeur). Seule la gestion des lots du poste montre la vraie
// hierarchie. rows : lignes avec id, parent, depth et hidden, dans n'importe quel ordre.
function withoutHidden(rows) {
  if (!rows.some((row) => row.hidden)) return rows;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const shown = (id) => {
    let parent = byId.get(id);
    for (let guard = 0; parent && parent.hidden && guard < 50; guard += 1) parent = byId.get(parent.parent);
    return parent ? parent.id : id; // parent hors de la liste : garde tel quel
  };
  return rows.filter((row) => !row.hidden).map((row) => {
    if (row.parent == null) return row;
    let depth = 0;
    for (let parent = byId.get(row.parent), guard = 0; parent && guard < 50; parent = byId.get(parent.parent), guard += 1) {
      if (!parent.hidden) depth += 1;
    }
    return Object.assign({}, row, { parent: shown(row.parent), depth: byId.has(row.parent) ? depth : row.depth });
  });
}

async function loadLots() {
  state.loading = 'lots';
  render();
  try {
    // liste publique ; le badge, s'il y en a un, est verifie
    state.lots = withoutHidden(await api('lots/summary/', state.user ? { user: badge() } : {}));
  } catch (e) {
    if (e.status !== 0) toast('Lots : ' + e.message, true); // hors connexion : la mention du scanner le dit deja
    if (e.status === 403) { state.user = null; save(); }
  } finally {
    state.loading = '';
    render();
  }
}

async function loadStock() {
  if (!canSeeStock()) return;
  state.loading = 'stock';
  render();
  try {
    const [stock, forecast, tasks, events] = await Promise.all([
      api('stock/summary/', { user: badge() }),
      api('stock/forecast/summary/', { user: badge(), months: 6 }).catch(() => null),
      api('tasks/summary/', { user: badge() }).catch(() => null),
      api('events/summary/', { user: badge(), days: state.eventsDays || 90 }).catch(() => null),
    ]);
    state.stock = stock;
    state.forecast = forecast;
    state.tasks = tasks;
    state.events = events;
  } catch (e) {
    toast('Gestion : ' + e.message, true);
    if (sessionLost(e)) { state.user = null; save(); } // session expiree : rescanner le badge
  } finally {
    state.loading = '';
    render();
  }
}

// tâches seules (compteur de la tuile « Gestion de la TECH » du menu), sans « Chargement… » ni message d'erreur
let tasksBusy = false;
async function loadTasks() {
  if (!canSeeStock() || tasksBusy) return;
  tasksBusy = true;
  try {
    const tasks = await api('tasks/summary/', { user: badge() });
    if (canSeeStock()) state.tasks = tasks;
  } catch (e) {
    // pas de toast : la tuile garde l'ancien compteur
  } finally {
    tasksBusy = false;
    if (inHome()) renderHomePage();
  }
}

async function chooseLot(id, tab = 'todo') {
  if (!(state.lot && lotById(id))) {
    if (state.scanned.length && !await confirmDialog('Changer de lot ?', 'Les objets déjà scannés restent dans la liste.', 'Changer de lot')) return;
    state.lotKey = '';
    state.lastVerif = null;
    state.extra = [];
    resetCascade();
  }
  await loadLot(id);
  if (!state.lot) return;
  if (inCascade() && tab === 'todo') enterLevel(id);
  if (inHome()) enterScanner(false);
  showLotInfo();
  switchTab(tab);
}

function renderHomePage() {
  const page = state.homePage || 'menu';
  document.querySelectorAll('.home-page').forEach((node) => node.classList.toggle('active', node.dataset.page === page));
  $('#home-title').textContent = HOME_TITLES[page] || 'QRProtec';
  $('#home-back').hidden = page === 'menu';
  $('#home-settings').hidden = page === 'settings';
  $('#home-help').hidden = page === 'help';
  const userButton = $('#home-user');
  userButton.textContent = state.user ? `👤 ${state.user.prenom}` : readerOpen() ? 'Annuler' : 'Se connecter';
  userButton.classList.toggle('ok', !!state.user);
  // connecte avec une passkey : petit bouton du QR code de connexion au poste (web/app/passkey.js)
  const posteQr = $('#home-poste-qr');
  posteQr.hidden = typeof posteQrAllowed !== 'function' || !posteQrAllowed();
  if (!posteQr.hidden && !posteQr.firstChild) posteQr.append(icon('qr'));
  // tuile de la Gestion de la TECH et Scanner (toute etiquette, pour voir ou agir) : rôles gestion et admin seulement,
  // masquees aussi sans connexion (Hippolyte, 2026-12-04). Sans Scanner, « Vérifier un sac » prend toute la ligne.
  const stockTile = $('#tile-stock');
  stockTile.hidden = !canSeeStock();
  $('#tile-scan').hidden = !canSeeStock();
  $('#tile-verif').classList.toggle('alone', !canSeeStock());
  // phrase du telephone-douchette du poste : pour ceux qui gerent le poste
  $('#home-hint').hidden = !canSeeStock();
  $('#tile-stock-sub').textContent = !state.user ? 'Connexion requise' : state.tasks ? (state.tasks.count ? `${nb(state.tasks.count, 'tâche')} à faire` : 'Rien à faire')
    : 'Tâches, stock et prévisions';
  const counts = state.reports && state.reports.counts;
  $('#tile-reports-sub').textContent = !state.user ? 'Connexion requise'
    : counts && isAdmin() && counts.new ? `${nb(counts.new, 'nouveau', 'nouveaux')} à traiter`
      : counts && counts.new + counts.progress ? `${counts.new + counts.progress} non ${pl(counts.new + counts.progress, 'résolu', 'résolus')}` : 'Aucun en attente';
  $('#tile-reports').classList.toggle('alert', !!(counts && isAdmin() && counts.new));
  // boite aux lettres : fermee sans connexion, ouverte et vide sans signalement, drapeau leve pour de nouveaux
  // signalements a traiter (admin), lettre dedans pour des signalements en cours
  $('#tile-reports-icon').textContent = !state.user ? '📪' : counts && isAdmin() && counts.new ? '📫'
    : counts && counts.new + counts.progress ? '📬' : '📭';
  stockTile.classList.toggle('alert', !!(canSeeStock() && state.tasks && state.tasks.categories.some((row) => row.level === 'bad')));
  if (page === 'lots') renderLotsPage();
  if (page === 'live') renderLive();
  if (page === 'reports') renderReports();
  if (page === 'depart') renderDepartPage();
  if (page === 'debug' || page === 'cards') renderDebugPage();
  if (page === 'sandbox') renderSandbox();
  if (page === 'stats') renderFunStats();
  if (page === 'dashboard') renderDashboard();
}

// Lignes des lots de state.lots (page « État des lots », onglet Lots de « Départ ») : etat, derniere vérif,
// sous-lots replies sous un lot valide. rerender redessine la page apres un depli. flat : resultat de recherche,
// sans retrait ni depli, le lot parent ecrit en dessous. pick (page « Départ ») : { lead(lot), click(lot),
// note(lot), cls(lot) } case devant le lot, toucher la ligne, ligne d'explication et classe en plus.
// etat d'un lot dans son cadre (« État des lots ») : un seul mot. Incomplet a cause d'items a remplacer : « Périmés »
// ou « Objet inutilisable » (signale, au pluriel s'il y en a plusieurs : on comprend qu'il faut le remplacer avant de
// prendre le lot) quand c'est la seule cause, « Incomplet » sinon (le detail est sur la fiche)
function stateWord(lot, status, top) {
  if (!top && !lot.is_sealed && lot.last_verif && !lot.complete && lot.expired_count && status.label.startsWith('✘ Incomplet')) {
    const outdated = lot.outdated_count ?? lot.expired_count;
    if (outdated >= lot.expired_count) return 'Périmés';
    if ((lot.unusable_count || 0) >= lot.expired_count) return lot.unusable_count > 1 ? 'Objets inutilisables' : 'Objet inutilisable';
    return 'Incomplet';
  }
  return stateText(status.label).split(',')[0];
}

// lot scelle : sa date limite de validite (premiere peremption sous le scelle) a la place de la derniere verif
function sealedUntil(lot) {
  return lot.valid_until ? `Valide jusqu'au ${fmtDate(lot.valid_until)}` : 'Valide sans date limite';
}

function lotRows(rerender, pick = null) {
  // lot global : son etat est celui de l'ensemble de ses lots
  const statusOf = (lot) => (!lot.depth && lot.global ? { kind: lot.global.kind, label: lot.global.label } : lotStatus(lot));
  // sous-lots replies par defaut sous un lot valide (lui et tous ses sous-lots en vert), deplies sinon ;
  // le petit carre [+] / [-] du lot les deroule ou les replie a la main
  const children = new Map();
  state.lots.forEach((lot) => {
    if (lot.parent == null) return;
    if (!children.has(lot.parent)) children.set(lot.parent, []);
    children.get(lot.parent).push(lot);
  });
  const valid = new Map();
  const allValid = (lot) => {
    if (!valid.has(lot.id)) {
      valid.set(lot.id, statusOf(lot).kind === 'ok' && (children.get(lot.id) || []).every(allValid));
    }
    return valid.get(lot.id);
  };
  // rangements du stock : deplies par defaut (on les affiche pour voir ce qu'ils contiennent)
  const folded = (lot) => (state.lotFolds.has(lot.id) ? state.lotFolds.get(lot.id) : !lot.storage && allValid(lot));
  const byId = new Map(state.lots.map((lot) => [lot.id, lot]));
  const hidden = (lot) => {
    for (let parent = byId.get(lot.parent); parent; parent = byId.get(parent.parent)) {
      if (folded(parent)) return true;
    }
    return false;
  };
  const lotRow = (lot, flat = false) => {
    const top = !lot.depth && lot.global;
    const status = statusOf(lot);
    const verif = top ? lot.global.last_verif : lot.last_verif;
    const subs = children.get(lot.id);
    const fold = subs && el('button', { type: 'button', class: 'lot-fold' + (folded(lot) ? '' : ' open'),
      title: folded(lot) ? 'Afficher les sous-lots' : 'Replier les sous-lots',
      'aria-label': folded(lot) ? 'Afficher les sous-lots' : 'Replier les sous-lots',
      onclick: (event) => { event.stopPropagation(); state.lotFolds.set(lot.id, !folded(lot)); rerender(); } });
    const indent = !flat && lot.depth;
    const note = pick && pick.note(lot);
    return el('li', { class: status.kind + (pick ? ' ' + pick.cls(lot) : ''),
      style: indent ? `padding-left:${12 + lot.depth * 16}px` : null,
      onclick: () => (pick ? pick.click(lot) : openLot(lot.id)) },
      (!flat && fold) || null,
      pick ? pick.lead(lot) : null,
      el('div', { class: 'main' },
        el('div', { class: 'name' }, (indent ? '└ ' : '') + lot.name + (lot.id === state.lotId ? ' (en cours)' : '')),
        el('div', { class: 'sub' }, [flat && lot.parent_name ? `dans ${lot.parent_name}` : '', lotKindShown(lot),
          // « lot global », « la plus ancienne » : pour la gestion et les admins ; les autres lisent « vérif : … »
          top && detailed() ? 'lot global' : '', lot.is_sealed ? '' : `vérif${top && detailed() ? ' la plus ancienne' : ''} : ` + (verif ? fmtDateTime(verif) : 'jamais')]
          .filter(Boolean).join(' · ')),
        lot.is_sealed ? el('div', { class: 'sub' }, sealedUntil(lot)) : null,
        lot.out_with ? el('div', { class: 'sub out-with', title: `Départ « ${lot.out_with} »` }, '🚑 En poste') : null,
        note ? el('div', { class: 'sub pick-note' }, note) : null),
      el('span', { class: 'lot-state ' + status.kind }, stateBadge(status.kind), stateWord(lot, status, top)),
      pick ? el('button', { type: 'button', class: 'pick-fiche', title: 'Ouvrir la fiche du lot', 'aria-label': 'Ouvrir la fiche du lot',
        onclick: (event) => { event.stopPropagation(); openLot(lot.id); } }, '›') : null);
  };
  return { lotRow, hidden };
}

function renderLotsPage() {
  const view = $('#home-lots');
  const parts = [el('div', { class: 'row-head' }, el('h3', {}, 'Lots'),
    el('button', { type: 'button', onclick: loadLots }, icon('refresh'), state.loading === 'lots' ? 'Chargement…' : 'Actualiser'))];
  if (!state.lots) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'lots' ? 'Chargement des lots…' : 'Liste non chargée.'));
    view.replaceChildren(...parts);
    return;
  }
  parts.push(el('p', { class: 'hint' }, detailed() ? "Touchez un lot pour l'ouvrir. Un lot global affiche l'état de l'ensemble de ses sous-lots."
    : "Touchez un lot pour l'ouvrir."));
  const { lotRow, hidden } = lotRows(renderLotsPage);
  // rangements du stock dans leur propre tableau, sous celui des lots, seulement si la case est cochee (sinon
  // seul le rangement en cours reste dans le tableau des lots)
  // case cochee par defaut en gestion et admin, decochee sinon (de nouveau a chaque changement de role)
  if (canSeeStock() !== state.storageRole) {
    state.storageRole = canSeeStock();
    state.showStorage = state.storageRole;
  }
  const lots = state.lots.filter((lot) => (!lot.storage || (!state.showStorage && lot.id === state.lotId)) && !hidden(lot));
  parts.push(el('ul', { class: 'list' }, ...lots.map((lot) => lotRow(lot))));
  parts.push(el('label', { class: 'check' },
    el('input', { type: 'checkbox', checked: state.showStorage ? '' : null,
      onchange: (event) => { state.showStorage = event.target.checked; renderLotsPage(); } }),
    'Afficher les rangements du stock'));
  if (state.showStorage) {
    const storage = state.lots.filter((lot) => lot.storage && !hidden(lot));
    parts.push(el('div', { class: 'row-head storage-head' }, el('h3', {}, 'Rangements du stock')));
    parts.push(storage.length ? el('ul', { class: 'list' }, ...storage.map((lot) => lotRow(lot)))
      : el('p', { class: 'hint' }, 'Aucun rangement du stock.'));
  }
  view.replaceChildren(...parts);
}
