/* QRProtec - front web : suivi de l'ergonomie (ux_monitor.py), pour reperer les ecrans peu clairs.
 *
 * Charge par boot.js seulement quand un admin l'a active (reglage du serveur ux_monitoring, onglet UX de l'outil de
 * debug). Coupe (defaut), ce fichier n'est meme pas telecharge : aucun ecouteur, rien d'enregistre. Coupe pendant
 * que la page est ouverte : le serveur le dit a l'envoi suivant (ou l'onglet UX tout de suite), stop() retire tout.
 *
 * Pas de clics bruts : des signaux, envoyes par paquets a api/ux/events/ avec l'utilisateur connecte.
 * - clic sans effet : clic sur ce qui n'est pas un element actif et qui ne change rien a la page ;
 * - clics repetes : 3 clics ou plus en 1 s au meme endroit (rien ne semble se passer) ;
 * - aller-retour : ecran ouvert puis quitte en moins de 4 s pour revenir au precedent (avec l'element qui l'a ouvert) ;
 * - tache terminee ou abandonnee : vérif, reassort, listes, signalement, avec l'ecran ou elle s'arrete ;
 * - recherche sans resultat (le texte cherche) et erreur affichee (toast rouge, bandeau, refus du serveur, script) ;
 * - visite : temps passe sur chaque ecran, application en arriere-plan exclue.
 * Jamais le contenu d'un champ, sauf le texte d'une recherche sans resultat.
 */
'use strict';

(() => {
  if (window.uxMonitor) return;

  const FLUSH_MS = 20000;      // envoi toutes les 20 s...
  const BATCH = 40;            // ... ou des 40 evenements
  const TICK_MS = 1000;        // ecran et taches relus chaque seconde (scans, mises a jour en direct)
  const DEAD_WAIT_MS = 700;    // un clic qui ne change rien a la page dans ce delai est sans effet
  const RAGE_CLICKS = 3, RAGE_MS = 1000, RAGE_PX = 40;
  const BOUNCE_MS = 4000;
  const VIEW_MAX_MS = 30 * 60 * 1000;
  const SEARCH_WAIT_MS = 1500; // fin de la saisie d'une recherche
  const VIA_MS = 1500;         // clic qui a ouvert l'ecran suivant
  const EMPTY_RE = /aucun(e)?\b[^\n]{0,60}(trouv|résultat|correspond)|aucun résultat|rien (de )?trouvé/i;
  const INTERACTIVE = 'a[href],button,input,select,textarea,label,summary,option,video,[onclick],[role=button],[role=tab],'
    + '[role=link],[role=checkbox],[role=switch],[role=menuitem],[role=option],[contenteditable=""],[contenteditable=true],'
    + '[tabindex]:not([tabindex="-1"])';
  const DIALOGS = {
    menu: 'Menu', tasks: 'Tâches de l\'item', 'replace-item': 'Remplacer un item', 'leave-level': 'Quitter ce lot',
    'label-needed': 'Étiquette du lot demandée', 'verif-help': 'Explication de la vérif', 'login-needed': 'Connexion demandée',
    problem: 'Signalement', revision: 'Révision', 'maintenance-date': 'Date de désinfection', 'state-report': 'Rapport d\'état',
    reported: 'Signalement envoyé', pin: 'Code PIN', welcome: 'Bienvenue', 'name-login': 'Connexion par nom',
    'guest-name': 'Nom de l\'invité', 'pin-blocked': 'PIN bloqué', 'pin-reset': 'Déblocage du PIN', 'label-prints': 'Impressions',
    'debug-player': 'Code en grand', 'fun-show': 'Stats fun', 'temp-login': 'QR de dépannage', 'poste-qr': 'QR du poste',
    'poste-browser': 'Connexion du poste', notes: 'Réassort noté', report: 'Compte rendu', 'verif-report': 'Compte rendu de vérif',
  };
  const GESTION_VIEWS = { tasks: 'À faire', events: 'À venir', stock: 'Stock', forecast: 'Prévisions' };
  const VERIF_TABS = { todo: 'À scanner', scanned: 'Scannés', lot: 'Lot' };
  const FICHES = { lot: 'Fiche de lot', item: 'Fiche d\'item', pack: 'Fiche de paquet' };

  const session = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  const listeners = [];
  const restore = [];
  let queue = [];
  let ticker = 0, flusher = 0;

  const clean = (text, length) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, length);
  const visible = (node) => !!node && !node.hidden;
  const call = (fn, fallback) => { try { return fn(); } catch (e) { return fallback; } };

  function on(target, type, fn, options) {
    target.addEventListener(type, fn, options);
    listeners.push([target, type, fn, options]);
  }

  function push(kind, screen, target = '', detail = '', value = 0) {
    queue.push({ kind, screen, target: clean(target, 120), detail: clean(detail, 160), value: Math.max(0, Math.round(value)), t: Date.now() });
    if (queue.length >= BATCH) flush();
  }

  // Envoi : fetch direct (pas api(), qui marquerait l'appli hors connexion), sendBeacon quand la page se ferme
  function flush(closing = false) {
    if (!queue.length) return;
    const now = Date.now();
    const events = queue.map(({ t, ...event }) => ({ ...event, ago: now - t }));
    queue = [];
    const body = JSON.stringify({ session, events, ...(state.user ? { user: credentials() } : {}) });
    const url = new URL('ux/events/', API);
    if (closing && navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
      return;
    }
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body, keepalive: true })
      .then((response) => response.json())
      .then((data) => { if (data && data.enabled === false) stop(); })
      .catch(() => { /* hors connexion : ces evenements sont perdus, sans gene pour l'utilisateur */ });
  }

  // ---- Ecran affiche : popup ouverte, ecran plein, fiche, page de l'accueil, ou lecteur
  function screenName() {
    const dialogs = [...document.querySelectorAll('dialog[open]')];
    if (dialogs.length) {
      const dialog = dialogs[dialogs.length - 1];
      const title = dialog.querySelector('h2, h3, .title');
      return 'Popup ' + (DIALOGS[dialog.id] || clean(title && title.textContent, 40) || dialog.id || 'sans titre');
    }
    if (document.body.classList.contains('login-gate')) return 'Connexion demandée';
    if (visible($('#restock-screen'))) return 'Réassort (liste de courses)';
    if (visible($('#opening'))) return 'Ouverture du scellé';
    if (visible($('#fiche'))) return FICHES[fiche.kind] || 'Fiche';
    if (document.body.classList.contains('home-mode')) {
      const page = state.homePage || 'menu';
      let name = page === 'menu' ? 'Accueil' : (HOME_TITLES[page] || page);
      if (page === 'stock') name += ' › ' + (GESTION_VIEWS[state.homeView] || state.homeView);
      if (page === 'depart') name += depart.form ? ' › Création ou modification' : depart.id ? ' › Départ' : '';
      if (page === 'debug') name += ' › ' + debug.tab;
      return name;
    }
    if (call(restockScanning, false)) return 'Vérif › Scan du réassort';
    if (state.lot) return 'Vérif › ' + (VERIF_TABS[state.tab] || state.tab);
    return 'Lecteur';
  }

  // ---- Element touche : « Bouton « Lancer une vérif » », chiffres remplaces par # (« Compresses #/# ») pour que
  // le meme element compte ensemble quel que soit son contenu
  function describe(node) {
    if (!(node instanceof Element)) return '';
    if (node.tagName === 'DIALOG') return 'Fond de la popup (à côté)';
    const target = node.closest(INTERACTIVE) || node;
    const tag = target.tagName.toLowerCase();
    const input = tag === 'input' ? (target.type === 'checkbox' ? 'Case à cocher' : target.type === 'radio' ? 'Choix'
      : target.type === 'search' ? 'Recherche' : 'Champ') : '';
    const kinds = { button: 'Bouton', a: 'Lien', select: 'Liste déroulante', textarea: 'Zone de texte', label: 'Libellé',
      summary: 'Titre dépliable', img: 'Image', svg: 'Icône', canvas: 'Dessin', h1: 'Titre', h2: 'Titre', h3: 'Titre', p: 'Texte' };
    let text = target.getAttribute('aria-label') || target.getAttribute('title')
      || (tag === 'input' ? target.placeholder || target.name : target.innerText || target.textContent);
    text = clean(text, 60).replace(/\d+([.,]\d+)?/g, '#');
    const cls = typeof target.className === 'string' && target.className.trim() ? '.' + target.className.trim().split(/\s+/)[0] : '';
    const kind = input || kinds[tag] || (target.classList.contains('icon') ? 'Icône' : tag + cls);
    return text ? `${kind} « ${text} »` : (target.id ? `${kind} #${target.id}` : kind);
  }

  function interactive(node) {
    if (node.closest(INTERACTIVE)) return true;
    for (let n = node, depth = 0; n && n !== document.body && depth < 5; n = n.parentElement, depth++) {
      if (getComputedStyle(n).cursor === 'pointer') return true;
    }
    return false;
  }

  // Zone vide trop grande pour etre visee (toucher l'ecran pour fermer le clavier, faire defiler) : ignoree
  function background(node) {
    if (node === document.body || node === document.documentElement || node.tagName === 'SECTION' || node.id === 'home-pages') return true;
    const rect = node.getBoundingClientRect();
    const ownText = [...node.childNodes].some((child) => child.nodeType === 3 && child.textContent.trim());
    return !ownText && rect.width * rect.height > 0.4 * innerWidth * innerHeight;
  }

  // ---- Ecrans : temps de visite (hors arriere-plan) et allers-retours
  let current = null;   // {name, since, hidden, hiddenAt, task, via, from}
  let lastClick = { at: 0, label: '' };

  function enter(name, from) {
    const now = Date.now();
    current = { name, since: now, hidden: 0, hiddenAt: document.hidden ? now : 0, task: taskRunning(), from,
      via: now - lastClick.at < VIA_MS ? lastClick.label : '' };
  }

  function spent(now) {
    const hidden = current.hidden + (current.hiddenAt ? now - current.hiddenAt : 0);
    return Math.min(VIEW_MAX_MS, Math.max(0, now - current.since - hidden));
  }

  function checkScreen() {
    const name = screenName();
    if (!current) { enter(name, ''); return; }
    if (taskRunning()) current.task = true;
    if (name === current.name) return;
    const time = spent(Date.now());
    push('view', current.name, '', current.task ? 'task' : '', time);
    if (name === current.from && time < BOUNCE_MS && !current.name.startsWith('Popup')) {
      push('bounce', current.name, current.via || 'Ouvert sans clic (lien, retour)', `retour vers ${name}`, time);
    }
    enter(name, current.name);
  }

  // ---- Taches : en cours tant que active() ; terminee si l'appel qui la valide a reussi pendant ce temps
  const scanCount = () => call(() => allScanned().length, state.scanned.length);
  // etape d'une tache abandonnee : une categorie (pas un compte), pour que les memes etapes se regroupent
  const TASKS = [
    { name: 'Vérif', active: () => !!state.lot && !state.lastVerif && (state.scanned.length > 0 || !!state.lotKey),
      step: () => (scanCount() ? 'pendant le scan des items' : 'avant le premier item'), keep: true },
    { name: 'Réassort', active: () => !!state.restock, step: () => (state.restock.stage === 'scan' ? 'scan du réassort' : 'liste de courses'), keep: true },
    { name: 'Départ : création ou modification', active: () => !!depart.form, step: () => (depart.form.planned ? 'départ prévu' : 'départ') },
    { name: 'Départ : préparation', active: () => !!depart.data && depart.data.stage === 'prep' && call(onDepartPage, false),
      step: () => (depart.data.step === 1 ? 'matériel' : depart.data.step === 2 ? 'vérifs' : 'prêt à partir') },
    { name: 'Départ : retour', active: () => !!depart.data && depart.data.stage === 'back' && call(onDepartPage, false) },
    { name: 'Signalement', active: () => !!($('#problem') && $('#problem').open) },
  ];
  const SUCCESS = [
    [/^verifs\/$/, ['Vérif', 'Réassort']],
    [/^lots\/[^/]+\/add\/$/, ['Vérif', 'Réassort']],
    [/^departs\/$|^departs\/[^/]+\/update\/$/, ['Départ : création ou modification']],
    [/^departs\/[^/]+\/leave\/$/, ['Départ : préparation']],
    [/^departs\/[^/]+\/close\/$/, ['Départ : retour']],
    [/^reports\/$/, ['Signalement']],
  ];
  const running = new Map(); // nom -> {since, screen, step, done}
  const taskRunning = () => running.size > 0;

  function succeeded(names) {
    for (const name of names) if (running.has(name)) running.get(name).done = true;
  }

  function checkTasks() {
    const screen = current ? current.name : screenName();
    for (const task of TASKS) {
      const active = call(task.active, false);
      const run = running.get(task.name);
      if (active) {
        const step = task.step ? call(task.step, '') : '';
        if (!run) running.set(task.name, { since: Date.now(), screen, step, done: false });
        else Object.assign(run, { screen, step });
      } else if (run) {
        running.delete(task.name);
        const time = Date.now() - run.since;
        if (run.done) push('done', run.screen, task.name, '', time);
        else push('abandon', run.screen, task.name, run.step, time);
      }
    }
  }

  // ---- Clics : sans effet, repetes
  let burst = [];
  let rageAt = 0;
  function onClick(event) {
    const node = event.target instanceof Element ? event.target : null;
    if (!node || node.closest('#toast')) return;
    const label = describe(node);
    const now = Date.now();
    lastClick = { at: now, label };
    const screen = current ? current.name : screenName();
    // clics repetes : meme endroit, moins d'1 s entre le premier et le dernier ; un seul signal par rafale
    burst = burst.filter((c) => now - c.at < RAGE_MS && Math.hypot(c.x - event.clientX, c.y - event.clientY) < RAGE_PX);
    burst.push({ at: now, x: event.clientX, y: event.clientY });
    if (burst.length >= RAGE_CLICKS && now - rageAt > RAGE_MS) {
      rageAt = now;
      push('rage', screen, label, '', burst.length);
    }
    setTimeout(checkScreen, 300);
    if (node.tagName !== 'DIALOG' && (interactive(node) || background(node))) return;
    // sans effet : rien ne bouge dans la page juste apres
    let changed = false;
    const observer = new MutationObserver(() => { changed = true; observer.disconnect(); });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    setTimeout(() => {
      observer.disconnect();
      if (!changed) push('dead', screen, label);
    }, DEAD_WAIT_MS);
  }

  // ---- Recherches sans resultat
  const searchTimers = new WeakMap();
  const searched = new WeakMap();
  function onInput(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.type !== 'search' && !/cherch|🔍/i.test(input.placeholder || '')) return;
    clearTimeout(searchTimers.get(input));
    searchTimers.set(input, setTimeout(() => {
      const query = clean(input.value, 60);
      if (query.length < 2 || searched.get(input) === query || !input.isConnected) return;
      const box = input.closest('dialog, .picker, .page, section') || input.parentElement;
      if (box && EMPTY_RE.test(box.innerText || '')) {
        searched.set(input, query);
        push('search', current ? current.name : screenName(), describe(input), query);
      }
    }, SEARCH_WAIT_MS));
  }

  // ---- Erreurs affichees : toast rouge, bandeau rouge, refus du serveur, erreur du script (une fois par message)
  let lastError = { text: '', at: 0 };
  function error(target, message) {
    const text = clean(message, 160);
    const now = Date.now();
    if (!text || (text === lastError.text && now - lastError.at < 3000)) return;
    lastError = { text, at: now };
    push('error', current ? current.name : screenName(), target, text);
  }

  function wrap(name, make) {
    const original = window[name];
    if (typeof original !== 'function') return;
    window[name] = make(original);
    restore.push(() => { window[name] = original; });
  }

  function start() {
    wrap('toast', (original) => function (message, bad) {
      if (bad) error('Message rouge', message);
      return original.apply(this, arguments);
    });
    wrap('showInfo', (original) => function (kind, title) {
      if (kind === 'bad') error('Bandeau rouge', title);
      return original.apply(this, arguments);
    });
    wrap('api', (original) => async function (path) {
      try {
        const result = await original.apply(this, arguments);
        const route = String(path).split('?')[0];
        for (const [re, names] of SUCCESS) if (re.test(route)) succeeded(names);
        return result;
      } catch (e) {
        if (e && e.status >= 400) error('Refus du serveur', e.message);
        throw e;
      }
    });
    // vérif gardee hors connexion (envoyee plus tard) : elle compte comme terminee
    wrap('sendVerif', (original) => async function () {
      const result = await original.apply(this, arguments);
      succeeded(['Vérif', 'Réassort']);
      return result;
    });
    // vérif commune validee par un autre participant : le compte rendu s'affiche aussi chez soi
    wrap('showReport', (original) => function () {
      succeeded(['Vérif', 'Réassort']);
      return original.apply(this, arguments);
    });
    on(document, 'click', onClick, true);
    on(document, 'input', onInput, true);
    on(window, 'popstate', () => setTimeout(checkScreen, 300));
    on(window, 'error', (event) => error('Erreur du script', event.message));
    on(window, 'unhandledrejection', (event) => error('Erreur du script', event.reason && event.reason.message));
    on(document, 'visibilitychange', () => {
      if (!current) return;
      if (document.hidden) { current.hiddenAt = Date.now(); flush(true); }
      else if (current.hiddenAt) { current.hidden += Date.now() - current.hiddenAt; current.hiddenAt = 0; }
    });
    on(window, 'pagehide', () => {
      if (current) push('view', current.name, '', current.task ? 'task' : '', spent(Date.now()));
      // les taches gardees au rechargement (vérif, reassort) continuent ; les autres sont perdues
      for (const task of TASKS) {
        const run = running.get(task.name);
        if (run && !task.keep && !run.done) push('abandon', run.screen, task.name, run.step || 'page fermée', Date.now() - run.since);
      }
      running.clear();
      flush(true);
      current = null;
    });
    on(window, 'pageshow', (event) => { if (event.persisted) checkScreen(); });
    // vérif d'avant oubliee au demarrage (plus de 20 minutes sans activite)
    if (state.expiredSession) push('abandon', 'Lecteur', 'Vérif', 'oubliée (20 min sans activité)');
    checkScreen();
    checkTasks();
    ticker = setInterval(() => { if (!document.hidden) { checkScreen(); checkTasks(); } }, TICK_MS);
    flusher = setInterval(() => flush(), FLUSH_MS);
  }

  // Coupe par un admin : plus rien n'ecoute, les fonctions de la page reprennent leur forme d'origine
  function stop() {
    clearInterval(ticker);
    clearInterval(flusher);
    for (const [target, type, fn, options] of listeners) target.removeEventListener(type, fn, options);
    listeners.length = 0;
    restore.forEach((undo) => undo());
    restore.length = 0;
    queue = [];
    running.clear();
    window.uxMonitor = null;
    const script = document.querySelector('script[data-ux-monitor]');
    if (script) script.remove();
  }

  window.uxMonitor = { stop, flush };
  start();
})();
