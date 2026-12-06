/* QRProtec - front web : ecran de premiere connexion (passkey, code PIN obligatoire, notifications, installer l'appli). */
'use strict';

// Premiere connexion au web (Hippolyte, 2026-11-21) : un ecran en grand, par etapes, au lieu de deux popups (code PIN
// puis passkey). D'abord la passkey (« vous connecter plus vite et sans carte »), ensuite le code PIN s'il est
// obligatoire. Deux cas :
// - avant la connexion : carte scannee, le serveur attend le code obligatoire a choisir (pin_setup_required avec
//   passkey_offer). La passkey se cree avec la carte seule (views/passkeys.py first_login_user), puis le code choisi
//   termine la connexion comme avant (login() avec new_pin) ;
// - apres la connexion : connexion sans code (QR code de depannage du TECH, code facultatif). La passkey, puis le code
//   s'il est obligatoire et pas encore choisi (POST me/pin/).
// La passkey n'est proposee qu'une fois par compte (reglage web passkey_offered), jamais sur un web partage ni a une
// carte d'invite, ni si le navigateur ne la gere pas : il ne reste alors que la fenetre du code, comme avant.
// Derniere etape (Hippolyte, 2026-12-06) : installer l'appli sur l'ecran d'accueil (PWA), une fois par appareil
// (localStorage), jamais dans l'appli deja installee, sur un web partage, sans HTTPS ni sur Firefox ordinateur. Seule
// a l'ecran si la passkey n'est plus a proposer. Le meme bouton reste dans ⚙ Reglages > Installer l'appli.

const welcome = { open: false };

const welcomeOpen = () => welcome.open && $('#welcome').open;
const passkeyCanOffer = () => passkeySupported() && !sharedWeb();

const STORAGE_INSTALL_OFFERED = 'qrprotec.install-offered';
function installOffered() {
  try { return localStorage.getItem(STORAGE_INSTALL_OFFERED) === '1'; } catch (e) { return true; }
}
const installCanOffer = () => installPossible() && !sharedWeb() && !installOffered();

// Carte scannee, code obligatoire a choisir : true si l'ecran s'ouvre (sinon la fenetre du code, askPin)
function openWelcomeBeforeLogin(matricule, key, data) {
  if (!data.passkey_offer || !passkeyCanOffer()) return false;
  openWelcome({
    before: { matricule, key },
    prenom: data.prenom || '',
    steps: ['passkey', 'pin', ...(pushSupported() ? ['notify'] : []), ...(installCanOffer() ? ['install'] : [])],
    pinAtLoginDefault: data.pin_at_login_default !== false || !!data.pin_at_login_locked,
    pinAtLoginLocked: !!data.pin_at_login_locked,
  });
  return true;
}

// Apres loggedIn() : termine l'ecran ouvert avant la connexion (code choisi), sinon l'ouvre pour une premiere
// connexion sans code. Remplace l'ancienne proposition de passkey en popup.
function welcomeAfterLogin(user) {
  if (welcomeOpen() && welcome.before) {
    // connecte avec le code choisi : restent les notifications (si la passkey a ete creee) et l'installation
    welcome.before = null;
    welcome.busy = false;
    nextWelcomeStep();
    return;
  }
  if (!user || user.guest || user !== state.user || verifInProgress() || welcomeOpen()) return;
  const steps = [];
  if (passkeyCanOffer() && !user.has_passkey && !user.passkey_session && !webPref('passkey_offered')) {
    steps.push('passkey');
    if (user.pin_mandatory && !user.has_pin) steps.push('pin');
    if (pushSupported()) steps.push('notify');
  }
  if (installCanOffer()) steps.push('install');
  if (!steps.length) return;
  openWelcome({
    before: null,
    prenom: user.prenom || '',
    steps,
    pinAtLoginDefault: user.pin_mandatory !== false || !!user.pin_at_login_locked,
    pinAtLoginLocked: !!user.pin_at_login_locked,
  });
}

function openWelcome(options) {
  Object.assign(welcome, options, { open: true, step: 0, created: false, skipped: false, busy: false, error: '',
    installWaitUntil: 0, openFailed: false,
    atLogin: options.pinAtLoginDefault });
  const dialog = $('#welcome');
  renderWelcome();
  if (!dialog.open) dialog.showModal();
}

function closeWelcome() {
  welcome.open = false;
  welcome.before = null;
  if ($('#welcome').open) $('#welcome').close();
}

// Fin de l'ecran (connecte) : passkey et installation notees comme proposees, quelle que soit la reponse
function finishWelcome() {
  const steps = welcome.steps || [];
  closeWelcome();
  if (steps.includes('install')) {
    try { localStorage.setItem(STORAGE_INSTALL_OFFERED, '1'); } catch (e) { /* stockage indisponible */ }
  }
  if (state.user && steps.includes('passkey')) setWebPrefs({ passkey_offered: true }).catch(() => {});
}

function nextWelcomeStep() {
  welcome.error = '';
  const next = welcome.step + 1;
  // avant la connexion, seule l'etape du code suit la passkey : c'est elle qui connecte, voir welcomeAfterLogin
  if (welcome.before && welcome.steps[next] !== 'pin') return;
  // notifications des demandes de connexion : seulement avec une passkey (c'est elle qui valide)
  // (retiree de la liste des etapes, comme l'installation si l'appli a ete installee entre-temps)
  if (welcome.steps[next] === 'notify' && !welcome.created) welcome.steps.splice(next, 1);
  if (welcome.steps[next] === 'install' && !installPossible()) welcome.steps.splice(next, 1);
  if (next >= welcome.steps.length) { finishWelcome(); return; }
  welcome.step = next;
  renderWelcome();
}

// appinstalled (settings.js) : l'etape d'installation est faite
function welcomeInstalled() {
  if (welcomeOpen() && welcome.steps[welcome.step] === 'install') nextWelcomeStep();
}

// Code refuse par le serveur (trop court, deja demande…) : message sur l'etape du code
function welcomePinError(message) {
  welcome.busy = false;
  welcome.error = message || '';
  renderWelcome();
}

const WELCOME_STEP_NAMES = { passkey: 'Passkey', pin: 'Code PIN', notify: 'Notifications', install: 'Appli' };

function renderWelcome() {
  const body = $('#welcome-body');
  const step = welcome.steps[welcome.step];
  const count = welcome.steps.length;
  if (step === 'install' && !welcome.installWaitUntil) {
    // fenetre d'installation du navigateur pas encore prete (service worker a peine enregistre) : on l'attend un peu
    welcome.installWaitUntil = Date.now() + INSTALL_WAIT_MS;
    setTimeout(() => { if (welcomeOpen() && welcome.steps[welcome.step] === 'install') renderWelcome(); },
      INSTALL_WAIT_MS + 50);
  }
  const parts = [];
  parts.push(el('p', { class: 'welcome-hello' }, welcome.prenom ? `Bienvenue ${welcome.prenom} !` : 'Bienvenue !'));
  if (count > 1) {
    parts.push(el('ol', { class: 'welcome-steps', 'aria-label': `Étape ${welcome.step + 1} sur ${count}` },
      ...welcome.steps.map((name, index) => el('li', {
        class: index < welcome.step ? 'done' : index === welcome.step ? 'current' : '',
      }, el('span', {}, index < welcome.step ? '✓' : String(index + 1)),
      WELCOME_STEP_NAMES[name]))));
  }
  if (step === 'passkey') parts.push(...welcomePasskeyStep());
  else if (step === 'notify') parts.push(...welcomeNotifyStep());
  else if (step === 'install') parts.push(...welcomeInstallStep());
  else parts.push(...welcomePinStep());
  body.replaceChildren(...parts);
  if (step === 'pin') setTimeout(() => { if ($('#welcome-pin')) $('#welcome-pin').focus(); }, 50);
}

function welcomePasskeyStep() {
  return [
    el('div', { class: 'welcome-icon' }, icon('key')),
    el('h2', { id: 'welcome-title' }, 'Connectez-vous plus vite, sans carte'),
    el('p', {}, 'Créez une passkey sur ce téléphone : la prochaine fois, votre empreinte, votre visage ou le code de '
      + 'votre téléphone suffiront.'),
    el('p', { class: 'hint' }, 'Votre carte reste valable. Si vous changez de téléphone, le TECH peut supprimer la passkey.'),
    el('div', { class: 'welcome-buttons' },
      el('button', { type: 'button', class: 'primary', id: 'welcome-create', disabled: welcome.busy || null,
        onclick: welcomeCreatePasskey }, icon('key'), welcome.busy ? 'Création…' : 'Créer une passkey'),
      el('button', { type: 'button', class: 'secondary', disabled: welcome.busy || null,
        onclick: () => { welcome.skipped = true; nextWelcomeStep(); } }, 'Plus tard')),
  ];
}

async function welcomeCreatePasskey() {
  welcome.busy = true;
  renderWelcome();
  const done = await createPasskey(welcome.before ? { matricule: welcome.before.matricule, key: welcome.before.key } : null);
  welcome.busy = false;
  if (!welcomeOpen()) return;
  if (done) { welcome.created = true; nextWelcomeStep(); } else renderWelcome();
}

// Notifications des demandes de connexion (Hippolyte, 2026-11-27) : l'application QRProtec d'un ordinateur demande a
// vous connecter avec votre passkey, ce telephone le signale ; le clic ouvre la page de validation (passkey.js,
// openPosteBrowserLogin). Proposees juste apres la creation de la passkey, une fois connecte.
function welcomeNotifyStep() {
  return [
    welcome.created ? el('p', { class: 'welcome-done' }, '✔ Passkey créée') : '',
    el('div', { class: 'welcome-icon' }, icon('bell')),
    el('h2', { id: 'welcome-title' }, 'Recevez les demandes de connexion'),
    el('p', {}, 'Quand l\'application QRProtec d\'un ordinateur demande à vous connecter, ce téléphone vous prévient : '
      + 'touchez la notification et validez avec votre passkey.'),
    el('p', { class: 'hint' }, 'Seules ces demandes sont activées ici ; le reste se règle dans ⚙ Réglages > Notifications.'),
    el('p', { class: 'pin-error' }, welcome.error || ''),
    el('div', { class: 'welcome-buttons' },
      el('button', { type: 'button', class: 'primary', disabled: welcome.busy || null, onclick: welcomeEnableNotify },
        icon('bell'), welcome.busy ? 'Activation…' : 'Activer les notifications'),
      el('button', { type: 'button', class: 'secondary', disabled: welcome.busy || null,
        onclick: () => nextWelcomeStep() }, 'Plus tard')),
  ];
}

// Installer l'appli (guide MDN « Making PWAs installable »), le plus simple possible (Hippolyte, 2026-12-06 : « il
// faut que ce soit fluide et simple ») : un seul gros bouton « Installer l'application ».
// - Chrome / Edge : il ouvre la fenetre d'installation du navigateur (beforeinstallprompt, gardee par settings.js),
//   attendue quelques secondes a l'ouverture (« Préparation… ») ;
// - autre navigateur (Firefox, Samsung Internet, Chrome sur iPhone...) : il rouvre QRprotec dans Chrome ou Safari, deja
//   connecte (settings.js openInBrowser), sur ce meme ecran : un appui de plus sur le bouton et c'est installe ;
// - Safari (iPhone), ou pas de fenetre du navigateur : les gestes de l'appareil, faute de mieux.
const INSTALL_WAIT_MS = 5000;

function welcomeInstallStep() {
  const done = welcome.created && welcome.steps[welcome.step - 1] === 'passkey'
    ? el('p', { class: 'welcome-done' }, '✔ Passkey créée') : '';
  const kind = deviceKind();
  const parts = [
    done,
    el('div', { class: 'welcome-icon' }, icon('install')),
    el('h2', { id: 'welcome-title' }, 'Installez l\'appli QRprotec'),
    el('p', {}, kind === 'desktop' ? 'Elle s\'ouvre dans sa propre fenêtre, sans passer par le navigateur.'
      : 'Son icône rejoint vos autres applis : QRprotec s\'ouvre en plein écran, même sans réseau.'),
  ];
  const later = el('button', { type: 'button', class: 'secondary', onclick: () => nextWelcomeStep() }, 'Plus tard');
  // autre navigateur : rouvrir dans Chrome / Safari, sauf si c'est deja rate (alors les gestes, ci-dessous)
  const other = otherBrowser(kind) && OPEN_IN[kind] && !welcome.openFailed;
  const waiting = !installPrompt && !otherBrowser(kind) && kind !== 'ios'
    && Date.now() < (welcome.installWaitUntil || 0);
  if (installPrompt || other || waiting) {
    parts.push(el('div', { class: 'welcome-buttons' },
      el('button', { type: 'button', class: 'primary', disabled: waiting || null,
        onclick: other ? () => openInBrowser(kind, welcomeOpenFailed) : welcomeStartInstall },
      icon('install'), waiting ? 'Préparation…' : 'Installer l\'application'),
      later));
    if (other) parts.push(el('p', { class: 'hint' }, `L'installation se fait dans ${OPEN_IN[kind]}.`));
    return parts;
  }
  // l'installation n'a pas marche (fenetre refusee, pas de fenetre, autre navigateur pas ouvert) : les gestes
  const wrong = otherBrowser(kind) && OPEN_IN[kind];
  parts.push(el('ol', { class: 'install-steps welcome-install-steps' },
    INSTALL_STEPS[kind].steps.slice(OPEN_IN[kind] && !wrong ? 1 : 0).map((step) => el('li', {}, step))));
  if (wrong) parts.push(el('p', { class: 'hint' }, INSTALL_STEPS[kind].note));
  if (kind === 'ios') {
    parts.push(el('p', { class: 'hint' }, 'L\'appli installée a sa propre session : connectez-vous une fois dedans.'));
  }
  parts.push(el('div', { class: 'welcome-buttons' },
    el('button', { type: 'button', class: 'primary', onclick: () => nextWelcomeStep() }, 'Terminer')));
  return parts;
}

function welcomeOpenFailed() {
  if (!welcomeOpen()) return;
  welcome.openFailed = true;
  renderWelcome();
}

// Ecran d'installation seul : ouvert par « Installer l'application » depuis un autre navigateur (badge?...&i=1 ou
// ?install=1, voir boot.js), ou par le bouton des Reglages qui n'a pas la fenetre du navigateur sous la main.
function openInstallWelcome() {
  if (!installPossible() || sharedWeb()) return;
  if (welcomeOpen()) return;
  openWelcome({ before: null, prenom: (state.user && state.user.prenom) || '', steps: ['install'],
    pinAtLoginDefault: false, pinAtLoginLocked: false });
}

async function welcomeStartInstall() {
  const prompt = installPrompt;
  installPrompt = null; // la fenetre ne s'affiche qu'une fois par evenement
  try {
    await prompt.prompt();
    if ((await prompt.userChoice).outcome === 'accepted') return; // appinstalled -> welcomeInstalled
  } catch (e) { /* fenetre refusee par le navigateur : les gestes a la place */ }
  if (welcomeOpen()) renderWelcome();
}

function welcomeEnableNotify() {
  if (welcome.busy) return;
  // la demande d'autorisation part pendant le clic (sinon Firefox et Safari la refusent sans rien afficher)
  const asked = Date.now();
  const permission = askPermission();
  welcome.busy = true;
  welcome.error = '';
  renderWelcome();
  subscribePush({ login_request: true }, permission, asked).then(() => {
    welcome.busy = false;
    if (!welcomeOpen()) return;
    if (state.pushError) { welcome.error = state.pushError; renderWelcome(); return; }
    if (state.user) state.user.notifications = true; // ⚙ Reglages > Notifications s'affiche desormais
    nextWelcomeStep();
  });
}

function welcomePinStep() {
  const pin = el('input', { id: 'welcome-pin', class: 'pin', type: 'text', inputmode: 'numeric', pattern: '[0-9]*',
    maxlength: '64', autocomplete: 'off', enterkeyhint: 'next', placeholder: '6 chiffres ou plus' });
  const confirm = el('input', { id: 'welcome-pin-confirm', class: 'pin', type: 'text', inputmode: 'numeric',
    pattern: '[0-9]*', maxlength: '64', autocomplete: 'off', enterkeyhint: 'go', placeholder: 'Confirmez le code' });
  const atLogin = el('input', { type: 'checkbox', id: 'welcome-pin-at-login' });
  atLogin.checked = !!welcome.atLogin;
  atLogin.disabled = !!welcome.pinAtLoginLocked;
  atLogin.addEventListener('change', () => { welcome.atLogin = atLogin.checked; });
  pin.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); confirm.focus(); } });
  const form = el('form', { class: 'welcome-pin-form', onsubmit: (event) => { event.preventDefault(); welcomeSavePin(pin, confirm, atLogin); } },
    pin, confirm,
    el('label', { class: 'settings-check' }, atLogin, el('span', {}, 'Demander aussi le code après la carte', el('br'),
      el('small', { class: 'hint' }, welcome.pinAtLoginLocked ? 'Imposé par le TECH.'
        : 'Cochée : carte puis code, plus sûr si quelqu\'un trouve votre carte. Décochée : la carte suffit, le code sert seulement à vous connecter sans carte, avec votre nom.'))),
    el('p', { class: 'pin-error', id: 'welcome-pin-error' }, welcome.error || ''),
    el('div', { class: 'welcome-buttons' },
      el('button', { type: 'submit', class: 'primary', disabled: welcome.busy || null }, welcome.busy ? 'Enregistrement…' : 'Valider'),
      el('button', { type: 'button', class: 'secondary', disabled: welcome.busy || null, onclick: welcomeCancelPin },
        welcome.before ? 'Annuler la connexion' : 'Plus tard')));
  return [
    welcome.created ? el('p', { class: 'welcome-done' }, '✔ Passkey créée') : '',
    el('div', { class: 'welcome-icon' }, icon('lock')),
    el('h2', { id: 'welcome-title' }, 'Choisissez votre code PIN'),
    el('p', {}, 'Le code est obligatoire : au moins 6 chiffres.'),
    el('p', { class: 'hint' }, welcome.created
      ? 'Il sert au poste, avec votre nom et votre prénom.'
      : 'Il permet aussi de vous connecter sans carte, avec votre nom et votre prénom.'),
    form,
  ];
}

async function welcomeSavePin(pinInput, confirmInput, atLoginInput) {
  if (welcome.busy) return;
  const pin = pinInput.value.trim();
  const showError = (message) => { welcome.error = message; $('#welcome-pin-error').textContent = message; };
  if (!NEW_PIN_RE.test(pin)) { showError(NEW_PIN_ERROR); return; }
  if (pin !== confirmInput.value.trim()) { showError('Les deux codes sont différents.'); confirmInput.value = ''; confirmInput.focus(); return; }
  welcome.busy = true;
  welcome.error = '';
  renderWelcome();
  if (welcome.before) {
    // la connexion se termine avec le code : loggedIn() -> welcomeAfterLogin() ferme l'ecran ; refus -> welcomePinError
    await login(welcome.before.matricule, welcome.before.key, { new_pin: pin, pin_at_login: atLoginInput.checked });
    if (welcomeOpen() && welcome.busy) welcomePinError(welcome.error);
    return;
  }
  try {
    keepPinFields(await api('me/pin/', { user: badge(), pin, pin_at_login: atLoginInput.checked }));
    save();
    toast('Code PIN enregistré.');
    welcome.busy = false;
    nextWelcomeStep();
  } catch (e) {
    feedback.bad();
    welcomePinError(e.message);
  }
}

function welcomeCancelPin() {
  if (welcome.before) {
    // pas de code, pas de connexion (comme « Annuler » de la fenetre du code) ; la passkey creee reste
    closeWelcome();
    nameLoginCancelled();
    if (welcome.created) toast('Passkey créée : connectez-vous avec elle, ou avec votre carte et le code à choisir.');
    return;
  }
  nextWelcomeStep();
}

// Echap : comme le bouton secondaire de l'etape (jamais une fermeture sans rien dire)
$('#welcome').addEventListener('cancel', (event) => {
  event.preventDefault();
  if (welcome.busy) return;
  const step = welcome.steps[welcome.step];
  if (step === 'passkey') { welcome.skipped = true; nextWelcomeStep(); } else if (step === 'pin') welcomeCancelPin();
  else nextWelcomeStep();
});
