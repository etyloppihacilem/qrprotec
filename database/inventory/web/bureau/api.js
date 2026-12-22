/* QRProtec - bureau (page /bureau, ordinateur) : appels du serveur et passkey.
 *
 * La page du bureau charge les scripts de base du web tels quels (web/app/state.js, codes.js, device.js, utils.js,
 * dialogs.js, feedback.js). offline.js et passkey.js branchent des boutons d'index.html des leur chargement : ils ne
 * sont pas charges, ce script en reprend le strict necessaire (appel de l'API, connexion par passkey), sans file
 * d'attente hors connexion ni cache de vérif (le bureau ne sert qu'avec le reseau).
 */
'use strict';

// Fonctions des scripts du telephone appelees par device.js, sans objet ici : pas de suivi en direct, pas de
// clavier a l'ecran, pas de page des reglages
const live = { identity() {} };
function keepAboveKeyboard() {}
function settingsOpen() { return false; }

// ------------------------------------------------------------------------------------------------
// Appels du serveur

let deskOffline = false;
function setDeskOffline(value) {
  if (deskOffline === value) return;
  deskOffline = value;
  const chip = $('#desk-offline');
  if (chip) chip.hidden = !value;
}

// Appel brut : POST (ou `method`, ex : PATCH) si un corps est donne, GET sinon ; erreur { status, data } comme sur le
// telephone
async function rawApi(path, body, headers = {}, method = 'POST') {
  const options = { headers: { Accept: 'application/json', ...headers } };
  if (body !== undefined) {
    options.method = method;
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(new URL(path, API), options);
  } catch (e) {
    setDeskOffline(true);
    throw Object.assign(new Error('Serveur injoignable, vérifiez le réseau.'), { status: 0 });
  }
  let data = null;
  try { data = await response.json(); } catch (e) { /* reponse vide */ }
  if ([502, 503, 504].includes(response.status)) {
    setDeskOffline(true);
    throw Object.assign(new Error((data && data.error) || 'Serveur injoignable, réessayez plus tard.'), { status: 0 });
  }
  setDeskOffline(false);
  if (!response.ok) {
    const message = (data && (data.error || data.detail)) || `Erreur ${response.status}`;
    throw Object.assign(new Error(message), { status: response.status, data: data || {} });
  }
  return data;
}

// Meme enchainement que api() d'offline.js : jeton court a jour, cle de l'appareil jointe a une connexion, PIN ou
// passkey redemandes quand le serveur l'exige, session finie -> deconnexion
function api(path, body, retried = false, method = 'POST') {
  return pressWait(apiCall(path, body, retried, method));
}

async function apiCall(path, body, retried = false, method = 'POST') {
  if (needsDeviceAccess(path, body)) {
    await ensureDeviceAccess();
    body = withCurrentCredentials(body);
  }
  body = await withDeviceKey(path, body);
  try {
    return await rawApi(path, body, {}, method);
  } catch (e) {
    return apiFailed(e, path, () => apiCall(path, body, true, method), retried);
  }
}

// Refus commun aux deux sortes d'appels : verification redemandee (l'appel repart), session finie, bureau refuse
async function apiFailed(e, path, retry, retried) {
  const user = state.user;
  // action sensible (desk_sensitive du serveur) : sa raison dans la fenetre, a la place de celle des 12 h
  if (!retried && e.status === 403 && e.data && e.data.verify_required && user && user.device
    && await askDeviceVerification(e.data.sensitive ? e.message : undefined)) return retry();
  if (e.status === 401 && e.data && e.data.session_ended && user && user.device && !path.startsWith('auth/')) {
    endDeviceSession(user, e.message);
  } else if (e.status === 403 && e.data && e.data.desk && !e.data.verify_required
    && !(e.data.desk === 'role' && user && DESK_ROLES.includes(user.role))) {
    // garde desk_user du serveur : l'ecran de connexion dit pourquoi (auth.js). Sauf une action reservee aux admins
    // refusee a une personne gestion (annuler une operation...) : elle garde le bureau, l'erreur est montree sur place
    deskRefused(e.data);
  }
  throw e;
}

// Routes du bureau (desk_patterns du serveur, garde desk_user) : POST avec les identifiants de la personne dans le
// corps, GET (body absent) avec le jeton court de la session dans l'en-tete X-QRProtec-Session. method : PATCH pour
// une modification (deskPatch)
async function deskApi(path, body, retried = false, method = 'POST') {
  if (!state.user) throw Object.assign(new Error('Connectez-vous avec votre passkey.'), { status: 401, data: {} });
  if (body !== undefined) return api(path, { ...body, user: credentials() }, retried, method);
  return pressWait((async () => {
    await ensureDeviceAccess();
    try {
      return await rawApi(path, undefined, { 'X-QRProtec-Session': state.user ? state.user.session || '' : '' });
    } catch (e) {
      return apiFailed(e, path, () => deskApi(path, undefined, true), retried);
    }
  })());
}

const deskPatch = (path, body) => deskApi(path, body, false, 'PATCH');

// ------------------------------------------------------------------------------------------------
// Passkey (meme code que web/app/passkey.js, qui ne se charge pas sans les boutons d'index.html)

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
  if (e && e.name === 'NotAllowedError') return null;
  if (e && e.name === 'InvalidStateError') return 'Une passkey existe déjà sur cet appareil pour votre compte.';
  if (e && e.name === 'SecurityError') return 'Passkeys indisponibles sur cette adresse (HTTPS et nom de domaine exigés).';
  if (e && e.name === 'NotSupportedError') return 'Cet ordinateur ne sait pas créer de passkey.';
  return (e && e.message) || 'Passkey impossible.';
}

const assertionJson = (credential) => ({
  id: credential.id, type: credential.type,
  response: {
    clientDataJSON: bufferToB64url(credential.response.clientDataJSON),
    authenticatorData: bufferToB64url(credential.response.authenticatorData),
    signature: bufferToB64url(credential.response.signature),
    userHandle: credential.response.userHandle ? bufferToB64url(credential.response.userHandle) : null,
  },
});

// Dernier moyen de connexion de ce navigateur (meme cle que le telephone, qui essaie alors la passkey d'abord)
const STORAGE_LAST_LOGIN = 'qrprotec.last-login';
function lastLoginWasPasskey() {
  try { return localStorage.getItem(STORAGE_LAST_LOGIN) === 'passkey'; } catch (e) { return false; }
}
function rememberPasskeyLogin(ok) {
  try {
    if (ok && !sharedWeb()) localStorage.setItem(STORAGE_LAST_LOGIN, 'passkey');
    else localStorage.removeItem(STORAGE_LAST_LOGIN);
  } catch (e) { /* stockage bloque */ }
}

// Connexion par passkey (celle de cet ordinateur, une cle USB, ou le telephone : le navigateur propose un QR code).
// Renvoie l'utilisateur connecte, null si la personne a annule ou si c'est refuse (message affiche sauf quiet).
async function passkeySignIn({ quiet = false } = {}) {
  if (!passkeySupported()) {
    if (!quiet) toast('Ce navigateur ne gère pas les passkeys (HTTPS et nom de domaine exigés).', true);
    return null;
  }
  let credential;
  try {
    const { publicKey } = await api('auth/passkey/options/', {});
    publicKey.challenge = b64urlToBuffer(publicKey.challenge);
    credential = await navigator.credentials.get({ publicKey });
  } catch (e) {
    const message = e && e.status !== undefined ? e.message : passkeyBrowserError(e);
    if (message && !quiet) toast(message, true);
    return null;
  }
  try {
    const user = await api('auth/passkey/', { credential: assertionJson(credential) });
    if (user.poste_otp) user.poste_otp.received_at = Date.now();
    return adoptDeviceSession({ ...user, loginAt: Date.now() }, user);
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
    if (e.data && e.data.passkey_unknown) rememberPasskeyLogin(false);
    return null;
  }
}

// Passkey creee sur cet ordinateur pour la personne connectee (carte + PIN, nom + PIN) : true si enregistree
async function createDeskPasskey() {
  if (!state.user || !passkeySupported()) return false;
  let credential;
  try {
    const { publicKey } = await api('me/passkeys/', { user: credentials(), action: 'options' });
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
    await api('me/passkeys/', { user: credentials(), action: 'create', credential: {
      id: credential.id, type: credential.type,
      response: {
        clientDataJSON: bufferToB64url(credential.response.clientDataJSON),
        attestationObject: bufferToB64url(credential.response.attestationObject),
        transports: credential.response.getTransports ? credential.response.getTransports() : [],
      },
    } });
    if (state.user) { state.user.has_passkey = true; save(); }
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}
