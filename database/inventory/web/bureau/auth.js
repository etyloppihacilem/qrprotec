/* QRProtec - bureau : connexion par passkey et droit au bureau.
 *
 * Le bureau est reserve aux roles gestion et admin connectes par passkey, sur un navigateur qui n'est pas en « web
 * partagé » (garde desk_user du serveur). Le serveur le dit par me/desk/ ; un serveur qui n'a pas encore cette route
 * (404) est remplace par la meme regle lue ici (role, session ouverte par passkey). Tant que ce n'est pas bon, la
 * page montre l'ecran de connexion, qui dit pourquoi et propose la passkey.
 */
'use strict';

const DESK_ROLES = ['gestion', 'admin'];

// Meme regle que le serveur, pour un serveur sans me/desk/
function localDeskAccess() {
  const user = state.user;
  if (!user) return { allowed: false, reason: 'login' };
  if (sharedWeb()) return { allowed: false, reason: 'shared' };
  if (!DESK_ROLES.includes(user.role)) return { allowed: false, reason: 'role', role: user.role };
  const passkey = user.passkey_session || (user.device && user.device.method === 'passkey');
  if (!passkey) return { allowed: false, reason: 'passkey', has_passkey: !!user.has_passkey };
  return { allowed: true, reason: null };
}

let deskAccess = { allowed: false, reason: 'login' };

// Droit au bureau de la session de ce navigateur, demande au serveur
async function checkDeskAccess() {
  if (!state.user) return { allowed: false, reason: 'login' };
  try {
    return await api('me/desk/', { user: credentials() });
  } catch (e) {
    if (e.status === 404 || e.status === 405) return localDeskAccess(); // serveur sans la route du bureau
    if (e.status === 0) return { allowed: false, reason: 'offline', message: e.message };
    if (!state.user || e.status === 401 || sessionLost(e)) return { allowed: false, reason: 'login' };
    return { allowed: false, reason: 'error', message: e.message };
  }
}

// Ouvre le bureau, ou l'ecran de connexion avec la raison du refus
async function enterDesk() {
  deskAccess = await checkDeskAccess();
  if (deskAccess.allowed) {
    showDesk();
  } else {
    showGate(deskAccess);
  }
}

// Refus d'une route du bureau (403 du garde desk_user) : l'ecran de connexion reprend la main
function deskRefused(data) {
  deskAccess = { allowed: false, reason: data.desk, message: data.error, has_passkey: data.has_passkey };
  showGate(deskAccess);
}

// ------------------------------------------------------------------------------------------------
// Ecran de connexion (plein ecran, pas une popup)

const GATE_TEXTS = {
  login: 'Connectez-vous avec votre passkey pour ouvrir le bureau.',
  passkey: 'Le bureau demande une connexion par passkey : la carte et le code PIN ne suffisent pas sur un ordinateur.',
  verify: 'Confirmez votre passkey : le bureau la redemande toutes les 12 heures.',
  role: 'Le bureau est réservé aux rôles gestion et admin.',
  shared: 'Ce navigateur est réglé en « web partagé » (tablette de l\'antenne) : le bureau y est fermé.',
  offline: 'Serveur injoignable : vérifiez le réseau de cet ordinateur.',
  error: 'Le bureau ne peut pas s\'ouvrir pour le moment.',
};

function gateButton(label, cls, action) {
  return el('button', { type: 'button', class: cls, onclick: async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await action(); } finally { button.disabled = false; }
  } }, label);
}

const phoneHint = () => el('p', { class: 'hint' }, 'Pas de passkey sur cet ordinateur ? Celle de votre téléphone marche : '
  + 'choisissez « Utiliser un téléphone ou une tablette » dans la fenêtre du navigateur et scannez le QR code qu\'il affiche.');

function showGate(access) {
  document.body.classList.remove('desk-open');
  $('#desk').hidden = true;
  $('#desk-gate').hidden = false;
  const reason = access.reason || 'login';
  const user = state.user;
  const text = $('#desk-gate-text');
  // notre texte pour les raisons connues (il parle du bureau), sinon le message du serveur
  text.textContent = GATE_TEXTS[reason] && reason !== 'error' && reason !== 'offline' ? GATE_TEXTS[reason]
    : access.message || GATE_TEXTS[reason] || GATE_TEXTS.error;
  const who = $('#desk-gate-user');
  who.textContent = user ? `Connecté : ${user.prenom}${user.role ? ` (${ROLE_LABELS[user.role] || user.role})` : ''}` : '';
  who.hidden = !user;
  const actions = [];
  const hints = [];
  const signIn = gateButton('🔑 Se connecter avec une passkey', 'primary big', deskPasskeyLogin);
  if (reason === 'login') {
    actions.push(signIn);
    hints.push(phoneHint());
  } else if (reason === 'passkey' || (access.passkey_required && reason !== 'verify')) {
    actions.push(signIn);
    hints.push(phoneHint());
    if (user && !access.has_passkey && !user.has_passkey && passkeySupported()) {
      actions.push(gateButton('Créer une passkey sur cet ordinateur', 'secondary', async () => {
        if (await createDeskPasskey()) {
          toast('Passkey créée : connectez-vous avec elle.');
          await deskPasskeyLogin();
        }
      }));
    }
  } else if (reason === 'verify') {
    actions.push(gateButton('🔑 Confirmer ma passkey', 'primary big', async () => {
      if (await askDeviceVerification('Le bureau redemande votre passkey toutes les 12 heures.')) await enterDesk();
    }));
  } else if (reason === 'role') {
    actions.push(gateButton('Changer de compte (passkey)', 'secondary', deskPasskeyLogin));
    hints.push(el('p', { class: 'hint' }, 'Les vérifs et les fiches restent sur la version téléphone.'));
  } else if (reason === 'shared') {
    hints.push(el('p', { class: 'hint' }, 'Décochez « Web partagé » dans ⚙ Réglages de la version téléphone de ce navigateur '
      + '(par la gestion ou un admin), puis revenez ici.'));
  } else {
    actions.push(gateButton('Réessayer', 'primary', enterDesk));
  }
  if (!passkeySupported() && ['login', 'passkey'].includes(reason)) {
    hints.unshift(el('p', { class: 'pin-error' }, 'Ce navigateur ne gère pas les passkeys ici : le bureau demande une '
      + 'adresse en HTTPS avec un nom de domaine, dans un navigateur récent.'));
  }
  $('#desk-gate-actions').replaceChildren(...actions);
  $('#desk-gate-hints').replaceChildren(...hints);
  $('#desk-gate-logout').hidden = !user;
  const first = actions[0];
  if (first) first.focus();
}

let passkeyBusy = false;
async function deskPasskeyLogin({ quiet = false } = {}) {
  if (passkeyBusy) return;
  passkeyBusy = true;
  try {
    const user = await passkeySignIn({ quiet });
    if (!user) return;
    // une nouvelle connexion remplace celle de ce navigateur (une seule session liee a l'appareil)
    if (state.user && state.user !== user && state.user.device && state.user.matricule !== user.matricule) {
      closeDeviceSession(state.user);
    }
    state.user = user;
    activityAt = 0;
    noteActivity();
    rememberPasskeyLogin(true);
    save();
    feedback.info();
    await enterDesk();
    if (deskAccess.allowed) toast(`Bonjour ${user.prenom}`);
  } finally {
    passkeyBusy = false;
  }
}

// Deconnexion (bouton, ou session finie cote serveur : device.js appelle logout(message, { local: true }))
function logout(message, { local = false } = {}) {
  stopPhone(false); // telephone-douchette de ce bureau : sa session est fermee
  if (!local) closeDeviceSession(state.user);
  state.user = null;
  save();
  toast(message || 'Déconnecté.');
  deskAccess = { allowed: false, reason: 'login' };
  showGate(deskAccess);
}

// Connexion changee dans un autre onglet (page du telephone ou autre bureau) : on suit
window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_USER) return;
  const user = JSON.parse(event.newValue || 'null');
  if (!user && state.user) logout('Déconnecté dans un autre onglet.', { local: true });
  else if (user && (!state.user || user.matricule !== state.user.matricule || (user.device || {}).id !== (state.user.device || {}).id)) {
    state.user = user;
    enterDesk();
  }
});
