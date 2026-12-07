/* QRProtec - front web : demarrage de la page (dernier script charge). */
'use strict';

// Demarrage : l'URL peut venir d'un QR code (verif?lot=..&key=.., badge?m=..&key=.., item?id=.., pack?id=..)

async function boot() {
  restore();
  render();
  // connexion liee a l'appareil (web/app/device.js) : premier jeton court ; appareil connecte avant : passage une fois
  if (state.user && state.user.device) ensureDeviceAccess().catch(() => {});
  else if (state.user) bindDeviceSession();
  // reglage du serveur : identite declaree (nom sans badge) acceptee ou non
  api('health/').then((health) => {
    state.declaredAllowed = !!health.declared_identity;
    state.antennaName = health.antenna_name || ''; // case « Certifié par le TECH ... » des rapports d'etat
    state.restockRecommends = health.restock_verif_recommended !== false;
    state.usedButtonManagers = !!health.used_button_managers;
    state.lotSandbox = health.lot_sandbox !== false; // bac a sable des lots (sandbox.js), reglage du serveur
    state.serverVersion = health.version || '';
    if (health.ux_monitoring) loadUxMonitor(); // suivi de l'ergonomie, coupe par defaut : rien de charge
    renderVersion();
    render();
    if (fiche.lot) renderFiche(); // encadre de l'etiquette cle
  }).catch(() => {});
  const route = location.pathname.replace(/\/+$/, '').split('/').pop();
  // « Installer l'application » touche dans un autre navigateur (settings.js openInBrowser) : ecran d'installation
  const wantInstall = new URLSearchParams(location.search).get('install') === '1'
    || (route === 'badge' && new URLSearchParams(location.search).get('i') === '1');
  // id de l'etiquette sans le code de l'antenne ; etiquette d'une autre antenne : ecran de scan, sans rien ouvrir
  const { params, foreign } = labelParams(route, location.search);
  const debugLink = debugMarked(location.href); // QR code de l'outil de debug lu a l'appareil photo (markDebugScan)
  // on retire la cle de la barre d'adresse (historique, partage d'ecran)
  const cleanUrl = (lot) => history.replaceState(null, '', lot ? `verif?lot=${encodeURIComponent(lot)}` : 'verif');
  // etiquette scannee avec l'appareil photo : ecran de scan (sans demarrer la camera, il faut un geste)
  const qrRoute = ['verif', 'seal', 'unseal', 'pinreset', 'item', 'task', 'count', 'pack'].includes(route) && [...params.keys()].length > 0;
  if (qrRoute) { document.body.classList.remove('home-mode'); state.homePage = 'scan'; }
  if (foreign) {
    cleanUrl(state.lotId);
    if (state.lotId) await loadLot(state.lotId);
    showForeign(foreign);
  } else if (route === 'verif' && params.get('lot')) {
    // etiquette publique ou privee d'un lot : fiche du lot, « Lancer une vérif » ouvre le lecteur (la cle est
    // gardee pour cet onglet, retiree de l'adresse)
    const id = params.get('lot');
    cleanUrl(id);
    if (state.lotId) await loadLot(state.lotId); // vérif en cours (rejointe si c'est un lot du meme lot global)
    await openFiche('lot', id, { key: params.get('key') || '', push: false, label: true });
  } else if (route === 'badge' && params.get('m')) {
    // carte scannee : page d'accueil
    history.replaceState(null, '', './');
    showHome('menu', false);
    if (params.get('o') && params.get('c')) await otpLogin(params.get('m'), params.get('o'), params.get('c'));
    else if (params.get('h')) await handoffLogin(params.get('m'), params.get('h'));
    else if (params.get('t')) await tempLogin(params.get('m'), params.get('t'));
    else await login(params.get('m'), params.get('key') || '');
  } else if (route === 'poste' && params.get('r')) {
    // l'application d'un poste non kiosk demande une connexion par la passkey de ce navigateur
    history.replaceState(null, '', './');
    showHome('menu', false);
    await openPosteBrowserLogin(params.get('r'));
  } else if (route === 'seal' && params.get('lot') && params.get('s')) {
    // etiquette du scelle : fiche du lot scelle (sans vérif), ou scan « scellé intact » de la vérif en cours
    if (state.lotId) await loadLot(state.lotId);
    if (checkRunning() || allScanned().length) {
      await scanSeal({ kind: 'seal', code: location.href, id: params.get('lot'), key: params.get('s') });
      cleanUrl(params.get('lot'));
    } else {
      await openFiche('lot', params.get('lot'), { seal: params.get('s'), push: false });
    }
  } else if (route === 'unseal' && params.get('lot') && params.get('c')) {
    cleanUrl(params.get('lot'));
    await openSeal({ kind: 'sealopen', code: location.href, id: params.get('lot'), key: params.get('c') }, { fromUrl: true });
  } else if (route === 'pinreset' && params.get('m') && params.get('t')) {
    cleanUrl(state.lotId);
    if (state.lotId) await loadLot(state.lotId);
    await startPinReset(params.get('m'), params.get('t'));
  } else if ((route === 'item' || route === 'task') && params.get('id')) {
    // QR d'un item scanne avec l'appareil photo : fiche de l'item et de son dernier emplacement connu
    if (state.lotId) await loadLot(state.lotId);
    const scan = parseCode(params.get('id'));
    if (scan.kind === 'item') await openFiche('item', scan.id, { push: false });
    else { cleanUrl(state.lotId); feedback.bad(); showInfo('bad', 'Code non reconnu', params.get('id')); }
  } else if (route === 'count' && params.get('t')) {
    // etiquette de comptage scannee avec l'appareil photo : compteur de la vérif en cours, sinon fiche du lot (le
    // compteur s'ouvre pendant la vérif) ; sans lot, compte du stock (gestion, admin)
    const scan = parseCode(location.href);
    cleanUrl(state.lotId);
    if (state.lotId) await loadLot(state.lotId);
    if (!scan.lot || checkRunning()) await scanCount(scan);
    else await openFiche('lot', scan.lot, { push: false });
  } else if (route === 'pack' && params.get('id')) {
    // QR d'un paquet (ou etiquette de paquet ouvert) scanne avec l'appareil photo : fiche du paquet
    if (state.lotId) await loadLot(state.lotId);
    await openFiche('pack', params.get('id'), { key: params.get('o') || '', push: false });
  } else if (route === 'liste') {
    // ancien lien ou QR code d'une liste de materiel : les listes sont remplacees par les departs
    history.replaceState(null, '', './#depart');
    showHome('depart', false);
    toast('Les listes de matériel sont remplacées par les départs : créez un départ et scannez ce que vous prenez.');
  } else if (route === 'verif') {
    // lecteur (adresse du lecteur ouvert depuis une fiche), rechargement compris
    await resumeVerif();
  } else {
    // page d'accueil, ou la page de son ancre (#stock : depuis une notification de stock, #scan : scanner)
    const page = pageFromHash(location.hash);
    if (page === 'depart') depart.id = new URLSearchParams(location.search).get('depart') || ''; // depart ouvert
    if (page === 'scan') enterScanner(false, false);
    else showHome((page === 'stock' && !canSeeStock()) || (page === 'reports' && !state.user)
      || (['debug', 'cards', 'sandbox'].includes(page) && !isAdmin()) || (['stats', 'dashboard'].includes(page) && !canSeeStock()) ? 'menu' : page, false);
  }
  if (debugLink) markDebugScan();
  if (state.expiredSession && !state.lot) toast('Vérif précédente oubliée : plus de 20 minutes sans activité.');
  render();
  if (state.user && canSeeStock()) loadStock();
  if (state.user) loadReports(true);
  registerAppWorker();
  if (wantInstall) {
    if (route !== 'badge') history.replaceState(null, '', './' + location.hash);
    openInstallWelcome();
  }
}

// Suivi de l'ergonomie (web/ux-monitor.js, reglage du serveur active dans l'onglet UX de l'outil de debug) : le
// script n'est telecharge que s'il est active, sinon la page n'ecoute rien et n'envoie rien.
function loadUxMonitor() {
  if (window.uxMonitor || document.querySelector('script[data-ux-monitor]')) return;
  document.head.append(el('script', { src: 'web/ux-monitor.js', 'data-ux-monitor': '' }));
}

// Rechargement du lecteur (ou retour dans un onglet que le telephone avait decharge) : le secouriste a pu quitter le
// navigateur au milieu de la vérif, typiquement pour autoriser la camera pendant la demande de sa carte. On reprend
// exactement ou il en etait : lancement depuis la fiche pas termine (le lot n'etait pas encore charge), puis la
// grande fenetre « Scannez votre carte » si la connexion etait demandee et pas encore faite. L'etiquette du lot
// scannee pour ouvrir la fiche et l'explication deja vue sont gardees avec la vérif (state.labels, state.helpShown).
async function resumeVerif() {
  if (state.launching) {
    const { id, key, label } = state.launching;
    document.body.classList.remove('home-mode');
    state.homePage = 'scan';
    await launchVerif(id, key, label, true);
    return;
  }
  if (state.lotId && !state.lot) await loadLot(state.lotId); // avant le lecteur : un item scanne compte dans la vérif
  enterScanner(false, false);
  if (state.lot) showLotInfo();
  if (state.loginAsked && hasIdentity()) { state.loginAsked = false; save(); }
  if (state.loginAsked && state.lot) openGate('verif');
  else startCameraIfAllowed();
}

// Appli ouverte sans reseau : le service worker app-sw.js garde la page et ses fichiers (toujours le reseau d'abord,
// la copie seulement sans reseau), et le cache de vérif est mis a jour en arriere-plan pour qu'une vérif lancee
// hors connexion le trouve. Il faut une connexion securisee (HTTPS avec un certificat reconnu par le telephone).
function registerAppWorker() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('app-sw.js', { scope: './' }).catch(() => { /* certificat refuse, navigation privee */ });
  setTimeout(() => vcache.refresh(APP_CACHE_AGE), 3000);
}

boot();
