/* QRProtec - bureau : telephone utilise comme douchette a distance, comme au poste (fenetre Telephone).
 *
 * Le bureau cree une session (POST remote-scanner/, garde desk_user) et affiche le QR code de la page /scanner du
 * telephone. Il recoit les codes par le WebSocket /ws/scanner/desk (API publique, cle desk_key remise a la creation,
 * voir inventory/remote_scanner.py) et les passe a deskScanInput comme n'importe quel scan. Un code refuse (non
 * reconnu, autre antenne, perime) est renvoye au telephone, qui bipe grave et vire au rouge comme avec le poste.
 * La session est gardee dans l'onglet (sessionStorage) : un rechargement de la page la reprend sans rescanner.
 */
'use strict';

const PHONE_TIMEOUT_MINUTES = 60; // telephone en veille (ou onglet ferme) plus longtemps : la session se ferme
const STORAGE_PHONE = 'qrprotec.bureau.phone';
const PHONE_PING_MS = 15000;      // le serveur ferme une connexion muette apres 45 s

const phone = {
  session: null,    // { id, desk_key, url, timeout }
  socket: null,
  status: 'off',    // 'off' (pas de session), 'starting', 'waiting' (QR affiche), 'connected', 'lost' (reconnexion)
  agent: '',
  error: '',
  retry: 0,
  timer: 0,
  ping: 0,
};

const phoneConnected = () => phone.status === 'connected';

function keepPhoneSession() {
  try {
    if (phone.session) sessionStorage.setItem(STORAGE_PHONE, JSON.stringify(phone.session));
    else sessionStorage.removeItem(STORAGE_PHONE);
  } catch (e) { /* ignore */ }
}

function setPhoneStatus(status, error = '') {
  phone.status = status;
  phone.error = error;
  renderPhoneChip();
  renderScans();
  if (phoneView && phoneView.isConnected) renderPhoneScreen(phoneView);
}

async function startPhone() {
  stopPhone(false);
  setPhoneStatus('starting');
  try {
    const data = await deskApi('remote-scanner/', { timeout_minutes: PHONE_TIMEOUT_MINUTES });
    phone.session = { id: data.id, desk_key: data.desk_key, url: data.url, timeout: data.timeout };
    keepPhoneSession();
    connectPhone();
  } catch (e) {
    setPhoneStatus('off', e.data && e.data.desk ? '' : e.message);
  }
}

// Session de l'onglet reprise apres un rechargement, si le serveur l'a encore
async function resumePhone() {
  if (phone.session || phone.status !== 'off') return;
  let kept = null;
  try { kept = JSON.parse(sessionStorage.getItem(STORAGE_PHONE) || 'null'); } catch (e) { kept = null; }
  if (!kept || !kept.id || !kept.desk_key) return;
  try {
    await deskApi(`remote-scanner/${encodeURIComponent(kept.id)}/?d=${encodeURIComponent(kept.desk_key)}`);
  } catch (e) {
    if (e.status !== 0) { try { sessionStorage.removeItem(STORAGE_PHONE); } catch (x) { /* ignore */ } return; }
  }
  phone.session = kept;
  connectPhone();
}

function connectPhone() {
  const session = phone.session;
  if (!session) return;
  clearTimeout(phone.timer);
  const url = new URL(`ws/scanner/desk?s=${encodeURIComponent(session.id)}&d=${encodeURIComponent(session.desk_key)}`, document.baseURI);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket;
  try {
    socket = new WebSocket(url.href);
  } catch (e) {
    setPhoneStatus('off', 'Connexion au serveur impossible.');
    return;
  }
  phone.socket = socket;
  if (phone.status !== 'connected') setPhoneStatus(phone.status === 'off' || phone.status === 'starting' ? 'waiting' : phone.status);
  socket.addEventListener('open', () => {
    phone.retry = 0;
    clearInterval(phone.ping);
    phone.ping = setInterval(() => sendPhone({ type: 'ping' }), PHONE_PING_MS);
  });
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(event.data); } catch (e) { return; }
    phoneMessage(message);
  });
  socket.addEventListener('close', () => {
    if (phone.socket !== socket) return; // remplace ou arrete
    clearInterval(phone.ping);
    phone.socket = null;
    if (!phone.session) return;
    // coupure (reseau, serveur redemarre) : on se reconnecte, de plus en plus lentement ; la session vit encore
    // tant que le delai n'est pas passe
    phone.retry += 1;
    if (phone.retry > 8) {
      dropPhoneSession('Connexion au serveur perdue : créez une nouvelle session.');
      return;
    }
    setPhoneStatus('lost');
    phone.timer = setTimeout(connectPhone, Math.min(30000, 1000 * 2 ** phone.retry));
  });
}

function sendPhone(message) {
  if (phone.socket && phone.socket.readyState === WebSocket.OPEN) phone.socket.send(JSON.stringify(message));
}

function phoneMessage(message) {
  if (message.type === 'hello') {
    setPhoneStatus(message.phone_connected ? 'connected' : 'waiting');
  } else if (message.type === 'phone') {
    phone.agent = message.agent || phone.agent;
    setPhoneStatus(message.connected ? 'connected' : 'waiting');
    if (message.connected) { feedback.info(); toast('Téléphone douchette connecté.'); }
    else toast('Téléphone douchette déconnecté : il se reconnecte tout seul en rouvrant la page.', true);
  } else if (message.type === 'scan') {
    if (phone.status !== 'connected') setPhoneStatus('connected');
    const entry = deskScanInput(message.code, 'phone', message.id);
    // code refuse : le telephone bipe grave et vire au rouge (meme signal que le poste)
    if (entry && entry.state === 'bad') sendPhone({ type: 'feedback', result: 'error', message: entry.detail || entry.kind });
  } else if (message.type === 'undo') {
    undoRemoteScan(message.id);
  } else if (message.type === 'closed') {
    dropPhoneSession(`Session du téléphone fermée : ${message.reason || 'fermée'}.`);
  }
}

function dropPhoneSession(message) {
  const socket = phone.socket;
  phone.socket = null;
  phone.session = null;
  phone.agent = '';
  clearInterval(phone.ping);
  clearTimeout(phone.timer);
  keepPhoneSession();
  if (socket) socket.close();
  setPhoneStatus('off', message);
}

// Arret : la session est fermee cote serveur (le telephone est prevenu)
function stopPhone(notify = true) {
  if (!phone.session) return;
  sendPhone({ type: 'close' });
  const { id, desk_key: key } = phone.session;
  dropPhoneSession('');
  // au cas ou le WebSocket etait coupe : fermeture par l'API
  fetch(new URL(`remote-scanner/${encodeURIComponent(id)}/?d=${encodeURIComponent(key)}`, API), {
    method: 'DELETE', headers: { Accept: 'application/json', 'X-QRProtec-Session': state.user ? state.user.session || '' : '' },
  }).catch(() => {});
  if (notify) toast('Téléphone douchette arrêté.');
}

// ------------------------------------------------------------------------------------------------
// Pastille de la barre laterale et ecran « Téléphone douchette »

const PHONE_WORDS = {
  off: 'Téléphone douchette', starting: 'Téléphone : création…', waiting: 'Téléphone : en attente',
  connected: 'Téléphone connecté', lost: 'Téléphone : reconnexion…',
};

function renderPhoneChip() {
  const chip = $('#desk-phone-chip');
  if (!chip) return;
  chip.className = `desk-phone-chip ${phone.status}`;
  chip.replaceChildren(el('span', { 'aria-hidden': 'true' }, '📱'), ' ', PHONE_WORDS[phone.status] || PHONE_WORDS.off);
}

let phoneView = null;

function renderPhoneScreen(root) {
  phoneView = root;
  const session = phone.session;
  const parts = [];
  if (phone.error) parts.push(el('div', { class: 'desk-alert bad' }, phone.error));
  if (!session) {
    parts.push(
      el('p', {}, 'Un téléphone sert de douchette au bureau : il scanne les étiquettes avec sa caméra et chaque code '
        + 'arrive ici, comme avec le poste. Aucune connexion n\'est demandée sur le téléphone.'),
      el('button', { type: 'button', class: 'primary big', disabled: phone.status === 'starting', onclick: startPhone },
        '📱 Brancher un téléphone'),
      el('p', { class: 'hint' }, `La session se ferme si le téléphone reste déconnecté plus de ${PHONE_TIMEOUT_MINUTES} minutes.`));
  } else {
    const image = el('img', { class: 'desk-phone-qr', alt: 'QR code à scanner avec le téléphone' });
    if (typeof qrcode === 'function') {
      const qr = qrcode(0, 'M');
      qr.addData(session.url);
      qr.make();
      image.src = qr.createDataURL(6, 4);
    }
    const status = {
      waiting: 'En attente du téléphone : scannez ce QR code avec l\'appareil photo du téléphone.',
      connected: `Téléphone connecté${phone.agent ? ` (${phoneName(phone.agent)})` : ''} : chaque code scanné arrive ici.`,
      lost: 'Connexion au serveur coupée : reconnexion…',
      starting: 'Création de la session…',
    }[phone.status] || '';
    parts.push(
      el('div', { class: `desk-alert ${phone.status === 'connected' ? 'ok' : 'warn'}` }, status),
      el('div', { class: 'desk-phone-box' }, image,
        el('div', {},
          el('ol', { class: 'desk-steps' },
            el('li', {}, 'Ouvrez l\'appareil photo du téléphone et visez ce QR code.'),
            el('li', {}, 'Touchez le lien : la page « douchette » s\'ouvre et allume la caméra.'),
            el('li', {}, 'Scannez : le code arrive dans l\'écran ouvert du bureau, sinon dans « Derniers scans ».')),
          el('p', { class: 'hint break' }, session.url),
          el('div', { class: 'dialog-buttons' },
            el('button', { type: 'button', class: 'secondary', onclick: startPhone }, 'Nouveau QR code'),
            el('button', { type: 'button', class: 'danger', onclick: () => stopPhone() }, 'Arrêter')))));
  }
  root.replaceChildren(el('div', { class: 'desk-page' }, ...parts));
}

// Navigateur du telephone, en clair : « iPhone », « Android »...
function phoneName(agent) {
  if (/iPhone/.test(agent)) return 'iPhone';
  if (/iPad/.test(agent)) return 'iPad';
  if (/Android/.test(agent)) return 'Android';
  return 'navigateur';
}

deskScreen('douchette', {
  title: 'Téléphone douchette', icon: '📱', extra: true,
  render: (root) => renderPhoneScreen(root),
});
