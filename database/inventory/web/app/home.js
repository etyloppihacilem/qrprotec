/* QRProtec - front web : page d'accueil et navigation entre ses pages. */
'use strict';

// Page d'accueil : connexion (petit lecteur de badge dans un coin), Scanner, Suivi des vérifs, État des lots,
// Gestion de la TECH. Chaque page a son ancre (#lots, #suivi, #stock, #scan) : le bouton retour du telephone
// revient a l'accueil, et un rechargement rouvre la meme page.

const badge = credentials;
const HOME_PAGES = { menu: '', lots: 'lots', live: 'suivi', stock: 'stock', reports: 'signalements',
  depart: 'depart', debug: 'debug', sandbox: 'bac-a-sable', cards: 'cartes', stats: 'stats', dashboard: 'tableau-de-bord', settings: 'reglages',
  help: 'aide' };
const HOME_TITLES = { menu: 'QRProtec', lots: 'État des lots', live: 'Suivi des vérifs', stock: 'Gestion de la TECH',
  reports: 'Signalements', depart: 'Départ en poste', debug: 'Debug des codes', sandbox: 'Bac à sable des lots', cards: 'Cartes des secouristes',
  stats: 'Stats de l\'année', dashboard: 'Tableau de bord', settings: 'Réglages', help: 'Aide' };
// reglages des notifications : seulement pour les utilisateurs qui peuvent en recevoir (gestion et admin)
const hasNotifications = () => !!state.user && (state.user.notifications !== undefined ? !!state.user.notifications : canSeeStock());

let pendingAfterLogin = '';  // page a ouvrir une fois le badge scanne dans le petit lecteur

const inHome = () => document.body.classList.contains('home-mode');
// Reglages : une page de l'accueil en plein ecran (avant : une popup)
const settingsOpen = () => inHome() && state.homePage === 'settings';
// petit lecteur de badge : sur l'accueil, ou sur une fiche (connexion avant un signalement)
const readerOpen = () => (inHome() || ficheOpen()) && document.body.classList.contains('login-reader');

function pageFromHash(hash) {
  const name = (hash || '').replace(/^#/, '');
  if (name === 'scan') return 'scan';
  // Gestion de la TECH : #stock (la grille) ou #stock/<page> (gestion.js, TECH_VIEWS)
  if (name === 'stock' || name.startsWith('stock/')) {
    state.homeView = techViewFromSlug(name.slice(6));
    return 'stock';
  }
  return Object.keys(HOME_PAGES).find((page) => HOME_PAGES[page] === name) || 'menu';
}

// Ouvre une page de l'accueil. push : nouvelle entree d'historique (le bouton retour y ramene)
function showHome(page = 'menu', push = true) {
  if (push && page === 'menu') { goHome(); return; } // jamais empile : retour a la premiere entree de l'appli
  if (push) {
    pushApp(page === 'depart' && depart.id ? departUrl(depart.id)
      : new URL(page === 'stock' ? './#' + techHash() : HOME_PAGES[page] ? './#' + HOME_PAGES[page] : './', document.baseURI).href);
  }
  if (ficheOpen()) closeFiche();
  state.verifEntry = false;
  if (page !== 'depart') { stopDepartScan(); depart.verifBack = null; }
  state.homePage = page;
  if (!readerOpen()) { cameraWanted = false; syncCamera(); }
  document.body.classList.add('home-mode');
  refreshHome(page);
  if ((page === 'debug' || page === 'cards' || page === 'sandbox') && isAdmin() && !debug.data) loadDebug();
  if (page === 'stats' && canSeeStock() && !fun.data) loadFunStats();
  if (page === 'dashboard' && canSeeStock()) loadDashboard();
  if (page === 'live' || page === 'sandbox') watchStart(); else watchStop(); // bac a sable : base relue a la fin des vérifs
  if (page === 'depart') departShown();
  if (page === 'settings') renderSettings();
  renderHomePage();
  $('#home-pages').scrollTop = 0;
}

// Retour sur une page de l'accueil (← Accueil, retour arriere, retour sur l'onglet) : ses infos sont rechargees,
// sans vider ce qui est deja affiche. Le menu recharge les compteurs de ses tuiles (tâches de la Gestion de la TECH,
// signalements). Le départ et le suivi rechargent deja a chaque ouverture.
let homeRefreshedAt = 0;
function refreshHome(page = state.homePage || 'menu') {
  homeRefreshedAt = Date.now();
  if (page === 'lots' && state.loading !== 'lots') loadLots();
  if (page === 'stock' && canSeeStock() && state.loading !== 'stock') loadStock();
  if (page === 'reports' && state.user) loadReports();
  if (page === 'menu') {
    if (canSeeStock() && state.loading !== 'stock') loadTasks();
    if (state.user) loadReports(true);
  }
}

// retour sur l'onglet ou l'appli (telephone deverrouille, autre appli quittee) : la page affichee est rechargee.
// pageshow et visibilitychange arrivent ensemble au retour d'une page gardee en cache : un seul rechargement
function refreshShownHome() {
  if (document.hidden || !inHome() || ficheOpen() || gateOpen() || Date.now() - homeRefreshedAt < 3000) return;
  const page = state.homePage || 'menu';
  homeRefreshedAt = Date.now();
  if (page === 'depart') { if (!depart.form) departShown(); } else refreshHome(page);
}
document.addEventListener('visibilitychange', refreshShownHome);
window.addEventListener('pageshow', (event) => { if (event.persisted) refreshShownHome(); });

// Scanner : l'ecran de vérif habituel, camera demarree (le geste de l'utilisateur debloque aussi le son)
// Cache de vérif mis a jour (seaux changes au serveur) : lot de la vérif en cours remplace par son nouveau detail,
// items et paquets deja scannes compares a leur nouvel etat (seule une difference est signalee)
vcache.onChange((keys) => {
  const changed = new Set(keys);
  let shown = false;
  if (state.lot && changed.has('l:' + state.lotId)) {
    const fresh = vcache.lot(state.lotId);
    if (fresh) { state.lot = fresh; shown = true; }
  }
  for (const entry of [...state.scanned]) {
    if (entry.kind === 'item' && changed.has('i:' + entry.iid) && itemChanged(entry, vcache.item(entry.iid))) shown = true;
  }
  if (shown) { save(); render(); }
});
// scanner ouvert ou vérif en cours : cache tenu a jour toutes les minutes, et des le retour du reseau
setInterval(() => { if (!inHome() || checkRunning()) vcache.refresh(55000); }, 60000);
window.addEventListener('online', () => { if (!inHome() || checkRunning()) vcache.refresh(0); });

// verif : ouvert par « Vérifier un sac » : texte « Scannez l'étiquette du sac à vérifier » ; l'etiquette ouvre la
// fiche du sac (état, vérif nécessaire ou non, « Faire la vérif »)
function enterScanner(start = true, push = true, verif = false) {
  state.verifEntry = verif;
  if (push) pushApp(new URL('./#scan', document.baseURI).href);
  vcache.refresh(55000); // tout pour la vérif, charge en arriere-plan (vérif possible hors connexion)
  watchStop();
  if (ficheOpen()) closeFiche();
  document.body.classList.remove('home-mode', 'login-reader');
  state.homePage = 'scan';
  if (start) startCamera();
  if (state.lotId && !state.lot) loadLot(state.lotId).then(() => { if (state.lot) showLotInfo(); });
  render();
}

// after : page a ouvrir une fois connecte ; action : ce qui attendait la connexion (requireLogin). Chaque demande
// de connexion remplace la precedente : une action annulee ne ressurgit jamais a une connexion lancee pour autre chose
function openReader(after = '', action = null) {
  openGate(after, action);
}

function closeReader() {
  pendingAfterLogin = '';
  loginAction = null;
  depart.mode = false;
  document.body.classList.remove('login-reader', 'depart-scan');
  if (inHome() || ficheOpen()) { cameraWanted = false; syncCamera(); }
  renderHomePage();
}
