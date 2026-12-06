/* QRProtec - front web : passkeys (connexion sans badge ni PIN), QR code de connexion au poste. */
'use strict';

// Passkey : cle gardee par le telephone (empreinte, visage ou code du telephone), verifiee par le serveur
// (inventory/passkeys.py). Une fois creee, la connexion par nom et PIN ne marche plus pour cette personne sur le web
// (les postes la gardent : leur cle de front protege le code) ; la carte
// reste valable. Proposee apres une connexion (surtout la premiere, par le QR code de depannage du TECH), jamais sur
// un web partage (tablette du local).
//
// Debogage sur ordinateur : Chrome > DevTools > ⋮ > More tools > WebAuthn > « Enable virtual authenticator
// environment », authentificateur « internal », « Supports resident keys » et « Supports user verification » coches.
// Le site doit etre en HTTPS avec un certificat valide, ou sur http://localhost (voir docs/technique/passkeys.md).


const passkeySupported = () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);

function b64urlToBuffer(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
}

function bufferToB64url(buffer) {
  let text = '';
  new Uint8Array(buffer).forEach((byte) => { text += String.fromCharCode(byte); });
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Erreurs du navigateur (DOMException) en francais ; null : la personne a annule, rien a dire
function passkeyBrowserError(e) {
  if (e && e.name === 'NotAllowedError') return null; // annule, ou delai depasse
  if (e && e.name === 'InvalidStateError') return 'Une passkey existe déjà sur cet appareil pour votre compte.';
  if (e && e.name === 'SecurityError') return 'Passkeys indisponibles sur cette adresse (HTTPS et nom de domaine exigés).';
  if (e && e.name === 'NotSupportedError') return 'Cet appareil ne sait pas créer de passkey.';
  return (e && e.message) || 'Passkey impossible.';
}

// Dernier moyen de connexion de ce telephone (Hippolyte, 2026-11-20) : 'passkey' ou 'other', jamais garde sur un web
// partage. Apres une connexion par passkey, la prochaine demande de connexion essaie la passkey d'abord.
const STORAGE_LAST_LOGIN = 'qrprotec.last-login';

function rememberLoginMethod(user) {
  try {
    if (sharedWeb() || !user || user.guest) localStorage.removeItem(STORAGE_LAST_LOGIN);
    else localStorage.setItem(STORAGE_LAST_LOGIN, user.passkey_session ? 'passkey' : 'other');
  } catch (e) { /* stockage bloque : on propose simplement tous les moyens */ }
}

function passkeyFirst() {
  if (!passkeySupported() || sharedWeb()) return false;
  try { return localStorage.getItem(STORAGE_LAST_LOGIN) === 'passkey'; } catch (e) { return false; }
}

// Demande de connexion sur un telephone dont la derniere connexion etait une passkey : la passkey d'abord, puis
// `fallback` (fenetre des autres moyens : carte, nom + PIN) si la personne l'annule ou si elle est refusee.
let passkeyFirstBusy = false;
async function tryPasskeyFirst(fallback) {
  if (passkeyFirstBusy) return;
  passkeyFirstBusy = true;
  let done = false;
  try { done = await passkeyLogin({ quiet: true }); } finally { passkeyFirstBusy = false; }
  if (!done && !state.user) fallback();
}

// Reponse de navigator.credentials.get() envoyee au serveur
const assertionJson = (credential) => ({
  id: credential.id, type: credential.type,
  response: {
    clientDataJSON: bufferToB64url(credential.response.clientDataJSON),
    authenticatorData: bufferToB64url(credential.response.authenticatorData),
    signature: bufferToB64url(credential.response.signature),
    userHandle: credential.response.userHandle ? bufferToB64url(credential.response.userHandle) : null,
  },
});

// true si la connexion a reussi. quiet : essai automatique (passkeyFirst), pas de message si la personne annule ;
// les autres moyens de connexion s'affichent ensuite.
async function passkeyLogin({ quiet = false } = {}) {
  if (!passkeySupported()) { if (!quiet) toast('Ce navigateur ne gère pas les passkeys.', true); return false; }
  let credential;
  try {
    const { publicKey } = await api('auth/passkey/options/', {});
    publicKey.challenge = b64urlToBuffer(publicKey.challenge);
    credential = await navigator.credentials.get({ publicKey });
  } catch (e) {
    const message = e && e.status !== undefined ? e.message : passkeyBrowserError(e);
    if (message) toast(message, true);
    return false;
  }
  try {
    const user = await api('auth/passkey/', { credential: assertionJson(credential) });
    if ($('#name-login').open) $('#name-login').close();
    if (user.poste_otp) user.poste_otp.received_at = Date.now(); // ecart d'horloge pour les codes du QR poste
    loggedIn(await adoptDeviceSession({ ...user, loginAt: Date.now() }, user));
    return true;
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
    if (e.data && e.data.passkey_unknown) rememberLoginMethod(null); // supprimee : ne plus l'essayer d'abord
    return false;
  }
}

// Creation : true si la passkey est enregistree. `card` : {matricule, key} de la carte quand la connexion attend
// encore le code PIN obligatoire a choisir (ecran de premiere connexion, web/app/welcome.js), sinon l'utilisateur connecte
async function createPasskey(card = null) {
  const user = card || (state.user ? credentials() : null);
  if (!user || !passkeySupported()) return false;
  let credential;
  try {
    const { publicKey } = await api('me/passkeys/', { user, action: 'options' });
    publicKey.challenge = b64urlToBuffer(publicKey.challenge);
    publicKey.user.id = b64urlToBuffer(publicKey.user.id);
    publicKey.excludeCredentials = (publicKey.excludeCredentials || []).map((row) => ({ ...row, id: b64urlToBuffer(row.id) }));
    credential = await navigator.credentials.create({ publicKey });
  } catch (e) {
    const message = e && e.status !== undefined ? e.message : passkeyBrowserError(e);
    if (message) toast(message, true);
    return false;
  }
  try {
    const data = await api('me/passkeys/', { user, action: 'create', credential: {
      id: credential.id, type: credential.type,
      response: {
        clientDataJSON: bufferToB64url(credential.response.clientDataJSON),
        attestationObject: bufferToB64url(credential.response.attestationObject),
        transports: credential.response.getTransports ? credential.response.getTransports() : [],
      },
    } });
    if (state.user && !card) {
      state.user.has_passkey = true;
      state.passkeys = data.passkeys;
      save();
    }
    feedback.info();
    toast('Passkey créée : la prochaine fois, « Se connecter avec une passkey ». Votre carte marche toujours.');
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}

// Premiere connexion au web : passkey proposee une seule fois par compte (reglage web passkey_offered), par l'ecran
// de premiere connexion (web/app/welcome.js), ensuite seulement dans ⚙ Reglages > Passkey.

// Reglages : passkeys de l'utilisateur, creer, supprimer
async function loadPasskeys() {
  if (!state.user || state.user.guest) return;
  try {
    const data = await api('me/passkeys/', { user: credentials(), action: 'list' });
    state.passkeys = data.passkeys;
    state.user.has_passkey = data.passkeys.length > 0;
    save();
  } catch (e) {
    state.passkeys = null;
  }
  if (settingsOpen()) renderPasskeySettings();
}

function renderPasskeySettings() {
  const box = $('#settings-passkey');
  if (!box) return;
  box.hidden = !state.user;
  if (box.hidden) return;
  const rows = state.passkeys;
  const parts = [el('h3', {}, 'Se connecter avec son téléphone')];
  if (!passkeySupported()) {
    parts.push(el('p', { class: 'hint' }, 'Ce navigateur ne gère pas les passkeys (ou la page n\'est pas en HTTPS).'));
  } else if (rows == null) {
    parts.push(el('p', { class: 'hint' }, 'Chargement…'));
  } else if (!rows.length) {
    parts.push(el('p', { class: 'hint' }, 'Une passkey vous connecte avec l\'empreinte, le visage ou le code de votre téléphone, '
      + 'sans sortir votre carte de connexion.'));
  } else {
    parts.push(el('p', { class: 'hint' }, 'Vous pouvez vous connecter avec votre téléphone (empreinte, visage ou code) ou avec votre carte de connexion.'));
    rows.forEach((row) => parts.push(el('div', { class: 'passkey-row' },
      el('div', {}, el('b', {}, row.device || 'Passkey'),
        el('div', { class: 'hint' }, `Créée ${fmtDateTime(row.created, { on: true })}`
          + (row.last_used ? `, utilisée ${fmtDateTime(row.last_used, { on: true })}` : ''))),
      el('button', { type: 'button', class: 'danger', onclick: () => deletePasskey(row) }, icon('trash'), 'Supprimer'))));
  }
  if (passkeySupported() && rows != null && !sharedWeb()) {
    parts.push(el('div', { class: 'push-buttons' }, el('button', { type: 'button', class: rows.length ? '' : 'primary',
      onclick: async () => { if (await createPasskey()) renderPasskeySettings(); } }, icon('key'),
    rows.length ? 'Ajouter un autre téléphone' : 'Créer une passkey sur ce téléphone')));
  }
  box.replaceChildren(...parts);
}

async function deletePasskey(row) {
  const last = (state.passkeys || []).length === 1;
  if (!await confirmDialog('Supprimer cette passkey ?', last ? 'Vous vous connecterez de nouveau avec votre carte, ou votre nom et votre code PIN.' : '', 'Supprimer', 'danger')) return;
  try {
    const data = await api('me/passkeys/', { user: credentials(), action: 'delete', id: row.id });
    state.passkeys = data.passkeys;
    state.user.has_passkey = data.passkeys.length > 0;
    save();
    toast('Passkey supprimée.');
  } catch (e) {
    toast(e.message, true);
  }
  renderPasskeySettings();
}

// Carte temporaire (ex QR code de connexion au poste) : seulement pour une session ouverte avec une passkey, admins
// compris (Hippolyte, 2026-11-20 et 2026-11-27). La passkey remplace la carte (2026-12-05) : ce QR code sert aussi a se
// connecter sur un web partage (tablette de l'antenne), ou la passkey du telephone ne marche pas. A la connexion, le serveur remet une cle OTP (state.user.poste_otp, valable autant que la
// session web) : le telephone en tire un code toutes les 30 s, meme hors connexion (TOTP, RFC 6238), et affiche
// badge?m=...&o=ID&c=CODE. Le poste (ou le web partage) l'envoie au serveur, qui accepte un code une seule fois.
const posteQrAllowed = () => !!(state.user && state.user.passkey_session && state.user.poste_otp);
let posteQrTimer = null;

async function totpCode(secret, step, digits) {
  const key = await crypto.subtle.importKey('raw', b64urlToBuffer(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = new DataView(new ArrayBuffer(8));
  counter.setUint32(0, Math.floor(step / 2 ** 32));
  counter.setUint32(4, step >>> 0);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter.buffer));
  const offset = digest[digest.length - 1] & 0x0f;
  const value = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(value % 10 ** digits).padStart(digits, '0');
}

function posteQrUrl(otp, code) {
  const params = new URLSearchParams({ m: state.user.matricule, o: otp.id, c: code });
  return `${location.origin}/badge?${params}`;
}

// Cle OTP perimee (passkey confirmee il y a plus de 12 h) : seule la demande de passkey du navigateur s'affiche, puis
// le QR code (Hippolyte, 2026-12-06 : plus de fenetre de l'application puis de « Confirmez votre identite » avant).
const otpNow = (otp) => Date.now() + (otp.server_time && otp.received_at ? otp.server_time - otp.received_at : 0);
const posteOtpExpired = (otp) => !!(otp && otp.expires && otpNow(otp) >= otp.expires);
let posteQrConfirming = false;

async function openPosteQr() {
  const otp = state.user && state.user.poste_otp;
  if (posteQrConfirming) return;
  if (posteOtpExpired(otp) && state.user.device && passkeySupported()) {
    posteQrConfirming = true;
    const result = await confirmPasskeyDirectly().finally(() => { posteQrConfirming = false; });
    if (result.ended) return;
    if (!result.ok) { if (result.error) toast(result.error, true); return; } // annule : on reste sur l'accueil
  }
  showPosteQr();
}

function showPosteQr() {
  const dialog = $('#poste-qr');
  const body = $('#poste-qr-body');
  const otp = state.user && state.user.poste_otp;
  clearInterval(posteQrTimer);
  if (!dialog.open) dialog.showModal();
  if (!otp || !window.crypto || !crypto.subtle) {
    body.replaceChildren(el('h2', {}, 'Carte temporaire'), el('p', { class: 'pin-error' }, 'QR code indisponible sur ce navigateur.'));
    return;
  }
  const left = el('p', { class: 'hint' });
  let shown = -1;
  const tick = async () => {
    const now = otpNow(otp); // ecart d'horloge du telephone, mesure a la connexion : le serveur compte en temps serveur
    if (posteOtpExpired(otp)) {
      clearInterval(posteQrTimer);
      // connexion liee a l'appareil : la passkey redonnee (12 h de plus) suffit, sans se reconnecter. Directement la
      // demande du navigateur, pas la fenetre « Confirmez votre identite » par-dessus celle-ci.
      const error = el('p', { class: 'pin-error' });
      const again = state.user && state.user.device && passkeySupported()
        ? el('button', { type: 'button', class: 'primary', onclick: async () => {
          error.textContent = '';
          const result = await confirmPasskeyDirectly();
          if (result.ok) showPosteQr();
          else if (result.ended) dialog.close();
          else error.textContent = result.error;
        } }, 'Confirmer avec ma passkey') : '';
      body.replaceChildren(el('h2', {}, 'Carte temporaire'),
        el('p', {}, again ? 'Passkey confirmée il y a plus de 12 h : confirmez-la pour une nouvelle carte temporaire.'
          : 'Session passkey expirée : reconnectez-vous avec votre passkey pour une nouvelle carte temporaire.'), error, again);
      return;
    }
    const step = Math.floor(now / 1000 / otp.step);
    left.textContent = `Nouveau code dans ${Math.max(1, Math.ceil((step + 1) * otp.step - now / 1000))} s. Fonctionne aussi hors connexion.`;
    if (step === shown) return;
    shown = step;
    const code = await totpCode(otp.secret, step, otp.digits || 6);
    if (!dialog.open || shown !== step) return;
    body.replaceChildren(el('h2', {}, 'Carte temporaire'), debugQr(posteQrUrl(otp, code)),
      el('p', {}, el('b', {}, 'Montrez ce QR code à la caméra d\'un web partagé ou à la douchette du poste, comme votre carte.')), left);
  };
  body.replaceChildren(el('h2', {}, 'Carte temporaire'), left);
  tick();
  posteQrTimer = setInterval(tick, 1000);
}
$('#poste-qr-close').addEventListener('click', () => $('#poste-qr').close());
$('#poste-qr').addEventListener('close', () => clearInterval(posteQrTimer));
$('#home-poste-qr').addEventListener('click', openPosteQr);

$('#login-gate-passkey').addEventListener('click', () => passkeyLogin());
$('#name-login-passkey').addEventListener('click', () => passkeyLogin());
$('#login-gate-passkey').hidden = !passkeySupported();
$('#name-login-passkey').hidden = !passkeySupported();

// Connexion d'un poste non kiosk par la passkey de ce navigateur (Hippolyte, 2026-11-27) : l'application du poste ouvre
// poste?r=<demande> dans le navigateur de l'ordinateur. On y valide avec sa passkey (cle USB, gestionnaire de mots de
// passe, trousseau, telephone) ; le poste, qui attend de son cote, recoit la session. Ce navigateur n'est pas connecte
// pour autant. Le code a 4 chiffres est celui qu'affiche l'application : sans lui, ne rien valider.
//
// Depuis 2026-12-06 (Hippolyte), le poste montre d'abord cette adresse en QR code, a scanner dans l'appli. Si la passkey
// de l'appli a ete verifiee il y a moins de 12 h, pas de nouvelle confirmation : `direct` (QR scanne dans l'appli ou
// notification touchee) valide aussitot, sinon un bouton valide sans redemander la passkey.
const passkeyRecentlyVerified = () => {
  const user = state.user;
  if (!user || !user.passkey_session) return false;
  const device = user.device;
  if (device) {
    return device.method === 'passkey' && !!device.verified_until
      && Date.parse(device.verified_until) > Date.now() + (device.offset || 0);
  }
  // session d'avant les sessions liees a l'appareil : jeton passkey de 12 h, comme la carte temporaire
  const otp = user.poste_otp;
  const skew = otp && otp.server_time && otp.received_at ? otp.server_time - otp.received_at : 0;
  return !!(otp && otp.expires && Date.now() + skew < otp.expires);
};

async function openPosteBrowserLogin(requestId, { direct = false } = {}) {
  const dialog = $('#poste-browser');
  const body = $('#poste-browser-body');
  const title = el('h2', {}, 'Connexion de l\'application QRProtec');
  const show = (...parts) => { body.replaceChildren(title, ...parts); if (!dialog.open) dialog.showModal(); };
  show(el('p', { class: 'hint' }, 'Chargement…'));
  let info;
  try {
    info = await api('auth/poste-browser/info/', { request: requestId });
  } catch (e) {
    feedback.bad();
    show(el('p', {}, e.message));
    return;
  }
  const error = el('p', { class: 'error' });
  const done = (data) => {
    feedback.info();
    show(el('p', {}, el('b', {}, `C'est fait, ${data.prenom} : l'application est connectée.`)),
      el('p', { class: 'hint' }, direct ? 'Vous pouvez revenir à l\'application.'
        : 'Vous pouvez fermer cet onglet et revenir à l\'application.'));
    if (!state.user) setTimeout(() => window.close(), 1500); // ferme l'onglet du navigateur de l'ordinateur quand il le permet
  };
  let fallback = false; // session refusee par le serveur : la passkey est demandee
  const quick = () => !fallback && passkeyRecentlyVerified();
  // passkey verifiee il y a moins de 12 h : les identifiants de la session suffisent
  const approveWithSession = async () => {
    await ensureDeviceAccess();
    return api('auth/poste-browser/approve/', { request: requestId, user: credentials() });
  };
  const validate = async (button) => {
    button.disabled = true;
    error.textContent = '';
    if (quick()) {
      try {
        done(await approveWithSession());
        return;
      } catch (e) {
        if (!(e && e.data && e.data.passkey_required)) {
          feedback.bad();
          error.textContent = e.message;
          button.disabled = !!(e.status === 404 || e.status === 409);
          return;
        }
        fallback = true; // plus de 12 h cote serveur : on demande la passkey
      }
    }
    if (!passkeySupported()) {
      error.textContent = 'Ce navigateur ne gère pas les passkeys (ou la page n\'est pas en HTTPS). Connectez-vous au poste avec votre carte.';
      return;
    }
    let credential;
    try {
      const { publicKey } = await api('auth/passkey/options/', {});
      publicKey.challenge = b64urlToBuffer(publicKey.challenge);
      credential = await navigator.credentials.get({ publicKey });
    } catch (e) {
      error.textContent = (e && e.status !== undefined ? e.message : passkeyBrowserError(e)) || '';
      button.disabled = false;
      return;
    }
    try {
      done(await api('auth/poste-browser/approve/', { request: requestId, credential: assertionJson(credential) }));
    } catch (e) {
      feedback.bad();
      error.textContent = e.message;
      button.disabled = !!(e.status === 404 || e.status === 409);
    }
  };
  if (direct && quick()) {
    show(el('p', { class: 'hint' }, 'Connexion de l\'application…'));
    try {
      done(await approveWithSession());
      return;
    } catch (e) {
      if (!(e && e.data && e.data.passkey_required)) {
        feedback.bad();
        show(el('p', {}, e.message));
        return;
      }
      fallback = true;
    }
  }
  if (!quick() && !passkeySupported()) {
    show(el('p', {}, 'Ce navigateur ne gère pas les passkeys (ou la page n\'est pas en HTTPS). Connectez-vous au poste avec votre carte.'));
    return;
  }
  const button = el('button', { type: 'button', class: 'primary', onclick: () => validate(button) }, icon('key'),
    quick() ? 'Valider' : 'Valider avec ma passkey');
  show(el('p', {}, `Ordinateur : ${info.poste}`),
    el('p', {}, 'Code affiché par l\'application :'),
    el('p', { class: 'poste-browser-code' }, info.code),
    el('p', { class: 'hint' }, 'Validez seulement si vous venez de demander la connexion dans l\'application et si le code est le même.'),
    error, button);
}
$('#poste-browser-close').addEventListener('click', () => $('#poste-browser').close());
