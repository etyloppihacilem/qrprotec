/* QRProtec - front web : connexion liee a l'appareil (cle non exportable, jeton court renouvele). */
'use strict';

// Connexion liee a l'appareil (Hippolyte, 2026-12-02 ; serveur : inventory/web_sessions.py). A chaque connexion, le
// navigateur cree une paire de cles ECDSA P-256 dont la cle privee est NON EXPORTABLE : gardee dans IndexedDB, elle
// sert a signer mais aucun script ne peut la lire ni la copier. Le serveur ouvre une session liee a la cle publique.
// Ce telephone ne garde ni la cle de la carte ni de jeton durable : seulement l'identifiant de la session (pas un
// secret). Toutes les 10 min, il signe « qrprotec-session:<id>:<heure> » pour obtenir un jeton court (15 min, en
// memoire seulement) : c'est lui qui part dans les identifiants {matricule, session}.
//
// Durees (Regles du serveur) : passkey ou carte + PIN 30 jours sans utilisation / 90 jours au plus ; nom + PIN 7 / 30
// jours ; carte seule tant que le badge vaut. Outil de debug et deblocage d'un PIN : PIN ou passkey redemandes toutes les 12 h, dans une
// petite fenetre, puis l'action repart toute seule. Navigateur sans WebCrypto ni IndexedDB : comme avant (cle de la
// carte, ou jeton de 12 h).

const DEVICE_REFRESH_MS = 10 * 60 * 1000;  // jeton court (15 min cote serveur) redemande toutes les 10 min
const DEVICE_LOGIN_PATHS = ['auth/', 'auth/name/', 'auth/temp/', 'auth/passkey/', 'auth/handoff/'];

const deviceSupported = () => !!(window.isSecureContext && window.crypto && crypto.subtle && window.indexedDB);

// Cle privee de la session en cours (une seule par navigateur : une nouvelle connexion remplace l'ancienne)
const deviceKeys = (() => {
  const DB = 'qrprotec-device';
  const STORE = 'keys';
  let opening = null;
  function open() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }).catch((e) => { opening = null; throw e; });
    }
    return opening;
  }
  async function run(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return {
    get: () => run('readonly', (store) => store.get('current')).catch(() => null),
    put: (value) => run('readwrite', (store) => store.put(value, 'current')),
    remove: () => run('readwrite', (store) => store.delete('current')).catch(() => {}),
  };
})();

function bytesToB64(buffer) {
  let text = '';
  new Uint8Array(buffer).forEach((byte) => { text += String.fromCharCode(byte); });
  return btoa(text);
}
const bytesToB64url = (buffer) => bytesToB64(buffer).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Paire de cles de la connexion en cours d'envoi : gardee si le serveur ouvre une session liee
let pendingDeviceKey = null;

async function newDeviceKey() {
  pendingDeviceKey = null;
  if (!deviceSupported()) return null;
  try {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const publicKey = bytesToB64(await crypto.subtle.exportKey('spki', pair.publicKey));
    pendingDeviceKey = { privateKey: pair.privateKey, publicKey };
    return publicKey;
  } catch (e) {
    return null; // navigateur sans ECDSA : connexion comme avant
  }
}

// Corps d'une demande de connexion : cle publique de l'appareil, et « Web partagé » (1 h sans utilisation)
async function withDeviceKey(path, body) {
  if (!DEVICE_LOGIN_PATHS.includes(path) || !body || typeof body !== 'object') return body;
  const publicKey = await newDeviceKey();
  return publicKey ? { ...body, device_key: publicKey, shared: sharedWeb() } : body;
}

// Session ouverte par le serveur (connexion, ou passage d'un appareil deja connecte) : la cle privee est gardee,
// l'utilisateur ne garde plus la cle de sa carte. Renvoie l'utilisateur a garder.
async function adoptDeviceSession(user, data, keyPair = pendingDeviceKey) {
  pendingDeviceKey = null;
  if (!data || !data.device_session || !keyPair) return user;
  try {
    await deviceKeys.put({ id: data.device_session.id, key: keyPair.privateKey });
  } catch (e) {
    return user; // stockage refuse (navigation privee) : la session ne survivra pas au rechargement
  }
  const kept = { ...user };
  delete kept.key; // plus jamais la cle de la carte sur le telephone
  applyDeviceState(kept, data);
  return kept;
}

function applyDeviceState(user, data) {
  const info = data.device_session;
  user.device = {
    id: info.id, method: info.method, expires: info.expires, verified_until: info.verified_until,
    offset: (info.server_time || Date.now()) - Date.now(), lastAt: (user.device && user.device.lastAt) || 0,
  };
  user.session = data.session;
  user.sessionAt = Date.now();
  if (data.poste_otp) user.poste_otp = { ...data.poste_otp, received_at: Date.now() };
}

// Jeton court a jour avant un appel ; force : meme s'il est recent (apres une verification)
let deviceRefreshing = null;
function ensureDeviceAccess(force = false) {
  const user = state.user;
  if (!user || !user.device) return Promise.resolve();
  if (!force && user.session && Date.now() - (user.sessionAt || 0) < DEVICE_REFRESH_MS) return Promise.resolve();
  if (!deviceRefreshing) deviceRefreshing = refreshDeviceAccess(user).finally(() => { deviceRefreshing = null; });
  return deviceRefreshing;
}

async function signDeviceProof(user, stored) {
  const device = user.device;
  // heure du serveur (ecart mesure), toujours croissante : le serveur refuse une preuve plus ancienne que la derniere
  const at = Math.max(Math.round(Date.now() + (device.offset || 0)), (device.lastAt || 0) + 1);
  device.lastAt = at;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, stored.key,
    new TextEncoder().encode(`qrprotec-session:${device.id}:${at}`));
  return { id: device.id, at, sig: bytesToB64url(signature) };
}

async function refreshDeviceAccess(user) {
  const stored = await deviceKeys.get();
  if (!stored || stored.id !== user.device.id) {
    endDeviceSession(user, 'Connexion de cet appareil perdue : reconnectez-vous.');
    return;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let data;
    try {
      data = await api('auth/refresh/', await signDeviceProof(user, stored));
    } catch (e) {
      if (e.data && e.data.proof_retry) continue; // deux onglets en meme temps : nouvelle preuve
      if (e.data && e.data.session_ended) { endDeviceSession(user, e.message); return; }
      throw e; // reseau : la session reste, on reessaiera
    }
    if (state.user !== user) return; // deconnecte pendant l'appel
    const before = user.session;
    applyDeviceState(user, data);
    // role, droits et reglages a jour (changes au poste) sans se reconnecter
    const keep = { device: user.device, session: user.session, sessionAt: user.sessionAt, poste_otp: user.poste_otp };
    Object.assign(user, data.user, keep);
    save();
    if (!before) live.identity(); // premier jeton depuis le rechargement : le suivi en direct sait qui on est
    return;
  }
}

// Session finie cote serveur (expiree, deconnectee depuis un autre appareil, carte renouvelee...)
function endDeviceSession(user, message) {
  deviceKeys.remove();
  if (state.user !== user) return;
  logout(message || 'Connexion expirée : reconnectez-vous.', { local: true });
}

// Deconnexion : la session est fermee aussi cote serveur, la cle privee effacee
function closeDeviceSession(user) {
  if (!user || !user.device) return;
  const body = { user: { matricule: user.matricule, session: user.session } };
  deviceKeys.remove();
  if (user.session) rawApi('auth/logout/', body).catch(() => {});
}

// Identifiants envoyes : ceux de la personne connectee sur ce telephone sont remplaces par le jeton du moment (une
// vérif gardee hors connexion part avec le jeton valable a l'envoi, pas celui de sa mise en file)
function withCurrentCredentials(body) {
  const user = state.user;
  if (!user || !user.device || !body || typeof body !== 'object' || !body.user || typeof body.user !== 'object') return body;
  if (body.user.matricule !== user.matricule) return body;
  return { ...body, user: credentials() };
}

const needsDeviceAccess = (path, body) => !!(body && typeof body === 'object' && body.user && !path.startsWith('auth/')
  && state.user && state.user.device);

// Erreur d'une session perdue (ancien jeton de 12 h, ou carte) : on deconnecte. Une verification demandee (PIN ou
// passkey a redonner) n'en est pas une : la fenetre a ete proposee, la personne l'a fermee.
const sessionLost = (e) => !!(e && e.data && e.data.pin_required && !e.data.verify_required);

// ------------------------------------------------------------------------------------------------
// PIN ou passkey redemandes (outil de debug et deblocage d'un PIN, toutes les 12 h). Une seule fenetre pour tous les appels en attente.
let verifyAsking = null;
function askDeviceVerification(message) {
  if (!verifyAsking) verifyAsking = openVerifyDialog(message).finally(() => { verifyAsking = null; });
  return verifyAsking;
}

// Passkey redonnee pour la connexion de cet appareil (auth/verify/) : reponse du serveur, a passer a applyDeviceState.
async function passkeyVerification() {
  const { publicKey } = await api('auth/passkey/options/', {});
  publicKey.challenge = b64urlToBuffer(publicKey.challenge);
  const credential = await navigator.credentials.get({ publicKey });
  return api('auth/verify/', { user: credentials(), credential: assertionJson(credential) });
}

// Meme chose sans fenetre « Confirmez votre identite », quand le geste de la personne demande deja sa passkey (carte
// temporaire perimee) : seule la demande du navigateur s'affiche. Renvoie { ok } ; sinon { error } (vide si la personne a
// annule) ou { ended } (connexion de l'appareil finie, deja deconnectee).
async function confirmPasskeyDirectly() {
  const user = state.user;
  try {
    const data = await passkeyVerification();
    if (state.user !== user) return { ended: true };
    applyDeviceState(user, data);
    save();
    return { ok: true };
  } catch (e) {
    if (e && e.data && e.data.session_ended) { endDeviceSession(user, e.message); return { ended: true }; }
    const error = e && e.status !== undefined ? e.message : passkeyBrowserError(e);
    if (error) feedback.bad();
    return { error: error || '' };
  }
}

function openVerifyDialog(message) {
  const user = state.user;
  return new Promise((resolve) => {
    const usePasskey = user.device.method === 'passkey' || (!user.has_pin && user.has_passkey);
    const dialog = el('dialog', { class: 'verify-dialog' });
    const error = el('p', { class: 'pin-error' });
    const input = el('input', { class: 'pin', type: 'text', inputmode: 'numeric', pattern: '[0-9]*', maxlength: '64',
      autocomplete: 'off', placeholder: 'Code PIN' });
    let done = false;
    const close = (ok) => {
      if (done) return;
      done = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(ok);
    };
    const verified = (data) => {
      if (state.user !== user) { close(false); return; }
      applyDeviceState(user, data);
      save();
      close(true);
    };
    const passkeyButton = el('button', { type: 'button', class: usePasskey ? 'primary' : 'secondary', onclick: async () => {
      error.textContent = '';
      try {
        verified(await passkeyVerification());
      } catch (e) {
        if (e && e.data && e.data.session_ended) { close(false); endDeviceSession(user, e.message); return; }
        const text = e && e.status !== undefined ? e.message : passkeyBrowserError(e);
        if (text) { feedback.bad(); error.textContent = text; }
      }
    } }, 'Avec ma passkey');
    const form = el('form', { onsubmit: async (event) => {
      event.preventDefault();
      error.textContent = '';
      const pin = input.value.trim();
      if (!PIN_LOGIN_RE.test(pin)) { error.textContent = 'Saisissez votre code PIN (chiffres seulement).'; return; }
      try {
        verified(await api('auth/verify/', { user: credentials(), pin }));
      } catch (e) {
        input.value = '';
        if (e.data && e.data.session_ended) { close(false); endDeviceSession(user, e.message); return; }
        feedback.bad();
        error.textContent = e.message;
      }
    } },
    el('h2', {}, 'Confirmez votre identité'),
    el('p', { class: 'hint' }, message || 'L\'outil de debug (QR codes, cartes) redemande votre code ou votre passkey toutes les 12 h.'),
    usePasskey ? '' : input,
    error,
    passkeySupported() && (usePasskey || user.has_passkey) ? passkeyButton : '',
    el('div', { class: 'dialog-buttons' },
      el('button', { type: 'button', class: 'secondary', onclick: () => close(false) }, 'Annuler'),
      usePasskey ? '' : el('button', { type: 'submit', class: 'primary' }, 'Valider')));
    dialog.append(form);
    dialog.addEventListener('close', () => close(false));
    document.body.append(dialog);
    keepAboveKeyboard(dialog);
    dialog.showModal();
    if (!usePasskey) setTimeout(() => input.focus(), 50);
  });
}

// ------------------------------------------------------------------------------------------------
// Appareil deja connecte avant les sessions liees a l'appareil (cle de la carte ou jeton de 12 h dans localStorage) :
// la connexion est echangee une fois contre une session liee, puis la cle de la carte est oubliee.
async function bindDeviceSession() {
  const user = state.user;
  if (!user || user.device || (!user.key && !user.session) || !deviceSupported()) return;
  const publicKey = await newDeviceKey();
  const keyPair = pendingDeviceKey;
  if (!publicKey) return;
  try {
    const data = await api('auth/bind/', { user: { matricule: user.matricule, key: user.key, session: user.session },
      device_key: publicKey, shared: sharedWeb() });
    if (state.user !== user) return;
    state.user = await adoptDeviceSession(user, data, keyPair);
    save();
  } catch (e) {
    if (e.data && e.data.session_ended && state.user === user) logout('Connexion expirée : reconnectez-vous.', { local: true });
    // reseau : on reessaiera au prochain demarrage
  }
}

// ------------------------------------------------------------------------------------------------
// ⚙ Réglages : « Appareils connectés » (fin de la connexion de cet appareil, deconnecter les autres)
async function loadDeviceSessions() {
  try {
    const data = await api('me/sessions/', { user: credentials() });
    state.deviceSessions = data.sessions;
  } catch (e) {
    state.deviceSessions = null;
  }
  if (settingsOpen()) renderDeviceSettings();
}

function deviceEndText(user) {
  const device = user.device;
  if (sharedWeb()) return 'Web partagé : déconnexion à la fermeture de l\'appli ou après 1 h sans activité.';
  if (device.method === 'card') return 'Connecté avec votre carte : tant qu\'elle est valable.';
  const until = device.expires ? ` jusqu'au ${fmtDate(new Date(device.expires))} au plus` : '';
  const idle = device.method === 'temp_qr' ? '' : ['passkey', 'card_pin'].includes(device.method)
    ? ', ou après 30 jours sans l\'utiliser' : ', ou après 7 jours sans l\'utiliser';
  return `Cet appareil reste connecté${until}${idle}.`;
}

function renderDeviceSettings() {
  const box = $('#settings-devices');
  if (!box) return;
  const user = state.user;
  box.hidden = !user || !user.device;
  if (box.hidden) return;
  const rows = state.deviceSessions;
  const parts = [el('h3', {}, 'Où vous êtes connecté'), el('p', { class: 'hint' }, 'Les téléphones, tablettes et ordinateurs connectés à votre compte. Un appareil perdu ou prêté : déconnectez-le ici. ' + deviceEndText(user)
    + (isAdmin() ? ' L\'outil de debug redemande votre code ou votre passkey toutes les 12 h.' : ''))];
  if (rows == null) parts.push(el('p', { class: 'hint' }, 'Chargement…'));
  else {
    rows.forEach((row) => parts.push(el('div', { class: 'passkey-row' },
      el('div', {}, el('b', {}, row.current ? `${row.device} (cet appareil)` : row.device),
        el('div', { class: 'hint' }, `${row.method}, connecté ${fmtDateTime(row.created, { on: true })}`
          + (row.current ? '' : `, utilisé ${fmtDateTime(row.last_used, { on: true })}`))),
      row.current ? '' : el('button', { type: 'button', class: 'danger', onclick: () => revokeDevice(row) }, 'Déconnecter'))));
    if (rows.filter((row) => !row.current).length > 1) {
      parts.push(el('div', { class: 'push-buttons' }, el('button', { type: 'button', onclick: () => revokeDevice(null) },
        'Déconnecter tous les autres appareils')));
    }
  }
  box.replaceChildren(...parts);
}

// row null : tous les autres appareils
async function revokeDevice(row) {
  const title = row ? `Déconnecter ${row.device} ?` : 'Déconnecter tous les autres appareils ?';
  if (!await confirmDialog(title, 'Il faudra se reconnecter sur cet appareil.', 'Déconnecter', 'danger')) return;
  try {
    const data = await api('me/sessions/', { user: credentials(), ...(row ? { action: 'revoke', id: row.id } : { action: 'revoke_others' }) });
    state.deviceSessions = data.sessions;
    toast(row ? 'Appareil déconnecté.' : 'Autres appareils déconnectés.');
  } catch (e) {
    toast(e.message, true);
  }
  renderDeviceSettings();
}

// Onglet revenu au premier plan (telephone sorti de veille) : jeton a jour pour le suivi en direct
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.user && state.user.device) ensureDeviceAccess().catch(() => {});
});
setInterval(() => { if (state.user && state.user.device && !document.hidden) ensureDeviceAccess().catch(() => {}); }, 60 * 1000);
