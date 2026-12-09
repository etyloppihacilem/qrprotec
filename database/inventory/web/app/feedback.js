/* QRProtec - front web : retours d'un scan (son, vibration, flash). */
'use strict';

// Retours : son, vibration, flash

let audio = null;
let master = null;
let audioUnlocked = false;

// Bips plus forts (Hippolyte, 2026-12-04 : inaudibles sur iPhone des qu'il y a du bruit autour) : chaque note passe
// par un compresseur qui remonte le niveau sans saturer, volumes multiplies par LOUDNESS, et une harmonique a
// l'octave ajoutee aux notes aigues (les haut-parleurs de telephone rendent mieux 2 a 4 kHz)
const LOUDNESS = 3;

function unlockAudio() {
  if (!audio) {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (Context) {
      audio = new Context();
      const compressor = audio.createDynamicsCompressor();
      compressor.threshold.value = -20;
      compressor.knee.value = 6;
      compressor.ratio.value = 8;
      compressor.attack.value = 0.002;
      compressor.release.value = 0.12;
      master = audio.createGain();
      master.gain.value = 1.6;  // gain de rattrapage apres compression
      compressor.connect(master).connect(audio.destination);
      master.input = compressor;
    }
  }
  // premier deverrouillage pendant un geste (exige par iOS), puis rendu tout de suite (releaseAudio)
  if (audio && !audioUnlocked) {
    audioUnlocked = true;
    if (audio.state !== 'running') audio.resume();
    releaseAudio(0);
  }
}

// Sortie audio rendue entre deux bips (Hippolyte, 2026-12-05 : l'appli installee prenait le son, le casque
// Bluetooth basculait de l'ordi au telephone sans aucun bip) : un AudioContext qui tourne joue du silence en
// continu et garde la sortie audio du systeme ouverte. Il est donc suspendu une seconde apres la derniere note, et
// repris au bip suivant (permis sans geste une fois deverrouille).
let audioIdle = 0;      // minuteur de suspension
let audioBusyUntil = 0; // fin de la derniere note programmee (performance.now(), ms)
function releaseAudio(after) {
  audioBusyUntil = Math.max(audioBusyUntil, performance.now() + after * 1000);
  clearTimeout(audioIdle);
  audioIdle = setTimeout(() => {
    if (audio && audio.state === 'running') audio.suspend();
  }, audioBusyUntil - performance.now() + 1000);
}

function tone(frequency, start, duration, type = 'square', volume = 0.25) {
  if (!audio) return;
  if (audio.state !== 'running') audio.resume();
  releaseAudio(start + duration + 0.05);
  voice(frequency, start, duration, type, Math.min(0.95, volume * LOUDNESS));
  if (frequency >= 800) voice(frequency * 2, start, duration, 'sine', Math.min(0.5, volume * LOUDNESS * 0.4));
}

function voice(frequency, start, duration, type, volume) {
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = type;
  osc.frequency.value = frequency;
  const t = audio.currentTime + start;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(volume, t + 0.01);
  gain.gain.setValueAtTime(volume, t + duration - 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(gain).connect(master ? master.input : audio.destination);
  osc.start(t);
  osc.stop(t + duration + 0.02);
}

function flash(kind) {
  const node = $('#flash');
  node.className = '';
  void node.offsetWidth; // relance l'animation
  node.className = kind;
}

// Vibreur : API Vibration (Android). Safari iOS ne l'a pas : a partir d'iOS 18, basculer un interrupteur
// (<input type="checkbox" switch>) donne un retour haptique, utilise ici a defaut (best effort).
let haptic = null;
function vibrate(pattern) {
  if (navigator.vibrate) { navigator.vibrate(pattern); return; }
  if (!haptic) {
    const input = el('input', { type: 'checkbox', switch: '' });
    haptic = el('label', { 'aria-hidden': 'true', style: 'display:none' }, input);
    document.body.append(haptic);
  }
  const pulses = Array.isArray(pattern) ? Math.ceil(pattern.length / 2) : 1;
  for (let i = 0; i < pulses; i++) setTimeout(() => haptic.click(), i * 180);
}

const feedback = {
  good() { tone(1320, 0, 0.08, 'sine', 0.2); vibrate(40); flash('good'); },
  info() { tone(990, 0, 0.06, 'sine', 0.15); vibrate(30); },
  // etiquette de taches : trois notes montantes et ecran bleu (meme signal que l'app, Feedback::task)
  task() {
    tone(660, 0, 0.09, 'sine', 0.22); tone(880, 0.11, 0.09, 'sine', 0.22); tone(1100, 0.22, 0.14, 'sine', 0.22);
    vibrate([40, 60, 40, 60, 40]);
    flash('task');
  },
  // ajoute a une liste de materiel (mode ajout, ou « Ajouter à la liste ») : deux notes montantes, ecran bleu
  added() {
    tone(880, 0, 0.08, 'sine', 0.22); tone(1320, 0.1, 0.12, 'sine', 0.22);
    vibrate([40, 50, 40]);
    flash('task');
  },
  warn() { tone(660, 0, 0.12, 'triangle', 0.25); vibrate([60, 60, 60]); },
  // recherche d'un item ou d'un lot (search.js) : la bonne etiquette, trois bips aigus rapides, flash de la couleur
  // de son etat (vert valide, orange, rouge a remplacer) au-dessus de l'ecran de la recherche
  found(level = 'ok') {
    tone(1568, 0, 0.09, 'square', 0.25); tone(1568, 0.13, 0.09, 'square', 0.25); tone(2093, 0.26, 0.22, 'square', 0.25);
    vibrate([120, 60, 120, 60, 300]);
    flash('found-' + level);
  },
  // recherche : une autre etiquette, juste un petit bruit sourd (rien d'alarmant, on continue de chercher)
  notIt() { tone(220, 0, 0.07, 'sine', 0.15); vibrate(20); },
  bad() {
    // produit perime, code inconnu : ecran rouge qui clignote, bip grave, vibration longue
    tone(880, 0, 0.18); tone(440, 0.22, 0.3);
    vibrate([250, 100, 250, 100, 250]);
    flash('bad');
  },
};

let toastTimer = 0;
function toast(message, bad = false) {
  const node = $('#toast');
  node.textContent = message;
  node.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.className = ''; }, bad ? 4000 : 2500);
}

function showInfo(kind, title, ...lines) {
  const node = $('#info');
  node.className = 'info ' + kind;
  node.replaceChildren(el('div', { class: 'title' }, title), ...lines.filter(Boolean).map((line) => el('div', {}, line)));
  scanUiInfo(kind, title, lines); // tiroir cache : l'ile du scanner le montre (scanner-ui.js)
}

// Reglages du web de l'utilisateur (models.WEB_PREFS, modifiables aussi par un admin au poste) : valeur par defaut
// sans utilisateur connecte, ou si la session date d'avant le reglage
const WEB_PREF_DEFAULTS = { verif_help_hidden: false, restock_help_hidden: false, scan_bubble: false, passkey_offered: false };
function webPref(name) {
  const prefs = state.user && state.user.web_prefs;
  return prefs && name in prefs ? !!prefs[name] : WEB_PREF_DEFAULTS[name];
}

async function setWebPrefs(prefs) {
  const body = await api('me/prefs/', { user: credentials(), web_prefs: prefs });
  if (state.user) state.user.web_prefs = body.web_prefs;
  save();
  render();
}
