/* QRProtec - front web : camera et detection des codes dans le viseur. */
'use strict';

// Camera et detection

const video = $('#video');
// lecture limitee au viseur : BarcodeDetector natif, sinon zxing-cpp en WebAssembly (camera-scan.js)
const reader = window.CameraScan.create(video, $('#viewfinder span'));
let stream = null;
let wakeLock = null;
let cameraWanted = false; // camera demarree par l'utilisateur : rouverte au retour sur la page
let opening = null;       // ouverture en cours (getUserMedia peut prendre plusieurs secondes)
// derniere fois que chaque code a ete vu : un code reste a l'ecran n'est traite qu'une fois, meme si une autre
// etiquette passe entre-temps devant la camera (un seul « dernier code » le laissait repartir)
const seenCodes = new Map();
let torchWanted = false;  // lampe torche (Chrome Android ; Safari iOS et Firefox ne la proposent pas aux pages web)

// Jamais de camera ouverte quand la page est cachee, et une seule ouverture a la fois : sur Firefox
// Android, un flux encore ouvert quand l'ecran s'eteint ou que l'onglet est decharge peut laisser la
// camera « utilisee par Firefox » jusqu'au redemarrage du telephone.
function cameraShouldRun() {
  return cameraWanted && !document.hidden && (!ficheOpen() || readerOpen() || gateOpen()) && $('#opening').hidden
    && $('#restock-screen').hidden // liste de courses du reassort : on va au stock, pas de camera
    && !searchOpen(); // recherche d'un item ou d'un lot : elle a sa propre camera (search.js)
}

function syncCamera() {
  if (!cameraShouldRun()) stopCamera();
  else if (!stream && !opening) opening = openCamera().finally(() => { opening = null; syncCamera(); });
}

function startCamera() {
  unlockAudio();
  cameraWanted = true;
  syncCamera();
}

let cameraRefused = false; // camera refusee par le telephone : reessayee au retour, une fois l'autorisation donnee

function cameraFailed(message, refused = false) {
  cameraWanted = false;
  cameraRefused = refused;
  $('#camera-error').textContent = message;
  $('#start').hidden = false;
}

// Safari iOS : juste apres le branchement du flux, la video est d'abord peinte a une taille provisoire (toute petite
// au milieu de l'ecran), puis object-fit: cover n'est applique qu'au changement de taille du flux (evenement
// resize) : l'image grandit d'un coup. La video reste donc invisible (classe cam-settling, fond noir de la camera)
// jusqu'a ce que deux images aient ete peintes a la taille definitive du flux ; a chaque changement de taille, la
// mise en page de la video est refaite tout de suite. cameraReady (scanner-ui.js) attend aussi cette fin.
function settleVideo(video) {
  if (!video) return;
  video.classList.add('cam-settling');
  if (video.settleWatch) return; // ecouteurs poses une fois par element
  video.settleWatch = { token: 0 };
  const relayout = () => {
    // WebKit garde la taille de la couche video : on force une nouvelle mise en page de l'element
    video.style.transform = 'translateZ(0)';
    void video.offsetWidth;
    video.style.transform = '';
  };
  const settle = () => {
    if (!video.classList.contains('cam-settling')) return;
    const token = ++video.settleWatch.token;
    const done = () => {
      if (token !== video.settleWatch.token || !video.srcObject) return;
      video.classList.remove('cam-settling');
      video.dispatchEvent(new Event('camsettled'));
    };
    let frames = 0;
    if (video.requestVideoFrameCallback) {
      // un changement de taille du flux (resize) relance le compte avec un nouveau jeton
      const next = () => {
        if (token !== video.settleWatch.token) return;
        if (++frames >= 2) done(); else video.requestVideoFrameCallback(next);
      };
      video.requestVideoFrameCallback(next);
    } else {
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
    // filet : jamais plus d'une seconde de noir (navigateur qui ne rappelle pas, flux fige)
    setTimeout(done, 1000);
  };
  video.addEventListener('resize', () => { relayout(); if (video.classList.contains('cam-settling')) settle(); });
  video.addEventListener('playing', () => { relayout(); settle(); });
  video.addEventListener('emptied', () => { video.settleWatch.token++; video.classList.add('cam-settling'); });
}

function settledVideo(video) {
  return !video.classList.contains('cam-settling');
}

async function openCamera() {
  $('#camera-error').textContent = '';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    cameraFailed("La caméra n'est accessible qu'en HTTPS. Utilisez « Saisir un code » en attendant.");
    return;
  }
  let media = null;
  for (let attempt = 0; !media; attempt++) {
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        // 1080p : les barres fines d'un code-barres et les petits QR codes restent lisibles de plus loin
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
    } catch (e) {
      const busy = e.name === 'NotReadableError' || e.name === 'AbortError';
      if (busy && attempt < 3) {
        // apres un rechargement, la camera de la page precedente est liberee avec un peu de retard
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (!cameraShouldRun()) return;
        continue;
      }
      cameraFailed(busy
        ? 'Caméra occupée (autre application ou autre onglet ?). Fermez-les puis réessayez.'
        : 'Caméra refusée ou indisponible : ' + e.message, e.name === 'NotAllowedError');
      return;
    }
  }
  // page cachee ou camera arretee pendant l'ouverture : on la rend tout de suite
  if (!cameraShouldRun()) { media.getTracks().forEach((track) => track.stop()); return; }
  stream = media;
  settleVideo(video);
  video.srcObject = stream;
  await video.play().catch(() => {});
  await reader.prepare();
  if (stream !== media) return; // arretee entre-temps
  const track = stream.getVideoTracks()[0];
  const capabilities = track.getCapabilities ? track.getCapabilities() : {};
  $('#torch').hidden = !capabilities.torch;
  // lampe allumee avant une coupure de la camera (ecran eteint, retour sur la page) : rallumee
  if (capabilities.torch && torchWanted) {
    track.applyConstraints({ advanced: [{ torch: true }] }).then(() => $('#torch').classList.add('on')).catch(() => {});
  }
  $('#start').hidden = true;
  cameraRefused = false;
  requestWakeLock();
  scanLoop(media);
}

function stopCamera() {
  if (stream) stream.getTracks().forEach((track) => track.stop());
  stream = null;
  video.pause();
  video.srcObject = null;
  $('#torch').classList.remove('on');
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

async function requestWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { wakeLock = null; }
}

async function scanLoop(media) {
  while (stream === media) {
    try {
      const code = await reader.detect();
      if (code) onDetected(code);
    } catch (e) { /* image illisible, on continue */ }
    await new Promise((resolve) => setTimeout(resolve, reader.delay()));
  }
}

function onDetected(code) {
  const now = Date.now();
  const seen = seenCodes.get(code);
  seenCodes.set(code, now);
  if (seen !== undefined && now - seen < REPEAT_DELAY_MS) return;
  for (const [other, time] of seenCodes) if (now - time >= REPEAT_DELAY_MS) seenCodes.delete(other);
  const camera = $('#camera');
  camera.classList.add('hit');
  setTimeout(() => camera.classList.remove('hit'), 300);
  userActive();
  handleCode(code);
}

document.addEventListener('visibilitychange', syncCamera);
// Camera refusee, puis autorisee dans les reglages du navigateur ou du telephone (on quitte la page pour le faire) :
// au retour, elle repart d'elle-meme la ou on l'attendait (lecteur, grande fenetre « Scannez votre carte »), sans
// rien recommencer. Seulement si l'autorisation est bien donnee : pas de nouvelle demande sans geste.
async function cameraRetryAfterGrant() {
  if (!cameraRefused || document.hidden || stream || opening || (inHome() && !gateOpen() && !readerOpen())) return;
  try {
    if (!navigator.permissions) return;
    const status = await navigator.permissions.query({ name: 'camera' });
    if (status.state !== 'granted' || !cameraRefused) return;
  } catch (e) { return; } // Firefox ne connait pas l'autorisation « camera » : le bouton reste la
  cameraRefused = false;
  startCamera();
}
document.addEventListener('visibilitychange', cameraRetryAfterGrant);

// Rechargement au milieu d'une vérif : la camera repart d'elle-meme si elle est deja autorisee (sans geste, aucune
// fenetre d'autorisation ne peut s'ouvrir) ; sinon le bouton « Démarrer la caméra » reste la
async function startCameraIfAllowed() {
  try {
    if (!navigator.permissions || (await navigator.permissions.query({ name: 'camera' })).state !== 'granted') return;
  } catch (e) { return; }
  if (!inHome() || gateOpen()) startCamera();
}
window.addEventListener('focus', cameraRetryAfterGrant);
// rechargement, navigation, onglet gele ou decharge : la camera est rendue sans attendre le navigateur
window.addEventListener('pagehide', stopCamera);
window.addEventListener('pageshow', (event) => { if (event.persisted) syncCamera(); });
document.addEventListener('freeze', stopCamera);
document.addEventListener('resume', syncCamera);

// icones des boutons fixes de la page
for (const [id, name] of [['start-button', 'camera'], ['undo', 'undo'], ['clear', 'trash'], ['fiche-home', 'home'],
  ['login-needed-badge', 'badge'], ['login-needed-name', 'keypad'], ['login-gate-name', 'keypad'], ['problem-send', 'send'], ['revision-ok', 'check']]) {
  const button = document.getElementById(id);
  if (button) button.prepend(icon(name));
}
$('#start-button').addEventListener('click', startCamera);

// Camera reduite en vignette flottante (comme en appel video) : la liste prend tout l'ecran, le scan continue.
// Toucher la vignette remet la camera en haut. Retenu sur ce navigateur. Seulement avec le reglage « Bulle de
// scan » (decoche par defaut) : sans lui, pas de bouton ↘ et la camera reste en haut.
const STORAGE_CAM_MINI = 'qrprotec.camera-mini';
function setCameraMini(mini) {
  document.body.classList.toggle('cam-mini', mini);
  try { localStorage.setItem(STORAGE_CAM_MINI, mini ? '1' : ''); } catch (e) { /* stockage indisponible */ }
}

// reglage de l'utilisateur connecte, sinon celui du dernier connecte sur ce telephone (decoche par defaut)
function scanBubbleOn() {
  if (state.user) return webPref('scan_bubble');
  try { return localStorage.getItem(STORAGE_SCAN_BUBBLE) === '1'; } catch (e) { return false; }
}

function rememberScanBubble() {
  try { localStorage.setItem(STORAGE_SCAN_BUBBLE, scanBubbleOn() ? '1' : '0'); } catch (e) { /* ignore */ }
}

// bouton ↘ seulement avec la bulle de scan ; reglage decoche : la camera reduite revient en haut
function syncScanBubble() {
  const allowed = scanBubbleOn();
  $('#cam-mini').hidden = !allowed;
  if (!allowed && document.body.classList.contains('cam-mini')) setCameraMini(false);
}
try { setCameraMini(localStorage.getItem(STORAGE_CAM_MINI) === '1'); } catch (e) { /* stockage indisponible */ }
syncScanBubble();
$('#cam-mini').addEventListener('click', () => setCameraMini(true));
$('#camera').addEventListener('click', (event) => {
  if (!document.body.classList.contains('cam-mini') || document.body.classList.contains('home-mode')) return;
  if (event.target.closest('#start-button')) return; // demarrer la camera sans quitter la vignette
  event.preventDefault();
  event.stopPropagation();
  setCameraMini(false);
}, true);
$('#torch').addEventListener('click', async () => {
  const track = stream && stream.getVideoTracks()[0];
  if (!track) return;
  const on = !$('#torch').classList.contains('on');
  try {
    await track.applyConstraints({ advanced: [{ torch: on }] });
    torchWanted = on;
    $('#torch').classList.toggle('on', on);
  } catch (e) { toast('Lampe indisponible', true); }
});
