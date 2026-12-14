// Jauge virtuelle des bouteilles d'O2 (ItemType.gauge, gauges.py du serveur) : scanner une bouteille pendant une vérif
// ouvre un cadran vert / jaune / rouge comme le manometre de la bouteille. Le secouriste y place l'aiguille (appui ou
// glisser sur le cadran, boutons − / + pour ajuster) puis valide avec OK : la bouteille n'entre dans la vérif qu'une
// fois sa pression relevee (comme un item a taches). Le serveur garde la pression et dit tout de suite si une
// bouteille est a remplacer (dans le rouge, ou la plus vide quand la regle du lot n'est plus tenue, ex : VPS, 2 dans
// le jaune si une 3e est dans le vert). Hors connexion : seul le rouge est connu tout de suite, le reste a l'envoi.

// debits d'O2 courants en secourisme (L/min) : autonomie estimee de la bouteille a chacun
const GAUGE_FLOWS = [15, 12, 9, 6, 3, 1];
let gaugePopup = null; // {entry, scan, level}

// Cadran interactif dans `box` : appui ou glisser place l'aiguille, onChange(level) a chaque changement
function mountGaugeDial(box, info, level, onChange) {
  box.innerHTML = gaugeSvg(info);
  const svg = box.querySelector('svg');
  const needle = svg.querySelector('.gauge-needle');
  const draw = (value) => {
    needle.style.visibility = value == null ? 'hidden' : '';
    if (value == null) return;
    const [x, y] = gaugePoint(info, value, 74);
    needle.setAttribute('x2', x.toFixed(1));
    needle.setAttribute('y2', y.toFixed(1));
  };
  // seule la part du cadran que l'aiguille peut balayer (du 0 au maximum, chiffres compris) la place ; ailleurs (le
  // trou du cadran, ou est ecrit « bar », et les coins), le doigt fait defiler la page (Hippolyte, 2026-12-08). Un
  // glisser commence dans la part balayee continue ensuite partout.
  const onRing = (event) => {
    const rect = svg.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * 200 - 100;
    const y = (event.clientY - rect.top) / rect.height * 200 - 100;
    if (Math.hypot(x, y) > 100) return false;
    const clock = Math.atan2(y, x) * 180 / Math.PI + 90;
    return (((clock - gaugeStart(info)) % 360) + 360) % 360 <= gaugeSweep(info);
  };
  let dragging = false;
  const pick = (event) => { const value = gaugeFromPointer(info, svg, event); draw(value); onChange(value); };
  box.onpointerdown = (event) => {
    if (!onRing(event)) return;
    dragging = true;
    box.setPointerCapture(event.pointerId);
    pick(event);
  };
  box.onpointermove = (event) => { if (dragging) pick(event); };
  box.onpointerup = box.onpointercancel = () => { dragging = false; };
  // toucher l'anneau bloque le defilement (touch-action: pan-y laisse defiler ailleurs)
  box.addEventListener('touchstart', (event) => {
    if (event.touches.length === 1 && onRing(event.touches[0])) event.preventDefault();
  }, { passive: false });
  draw(level);
  return draw;
}

// Gaz restant (L) : pression × volume en eau de la bouteille, sans reserve de securite (gauges.remaining_liters)
const gaugeLiters = (info, level) => (level == null || !info.gauge_volume ? null : Math.round(level * info.gauge_volume));

// Volume en eau de la bouteille (L) : stocke en flottant (5.300000190734863 depuis le poste), 2 decimales au plus
const fmtVolume = (volume) => Number(volume).toLocaleString('fr-FR', { maximumFractionDigits: 2 });

// O2 en m³ (comme sur les bouteilles) et en litres : « 0,7 m³ (700 L) »
const fmtGas = (liters) => `${(liters / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} m³ (${liters} L)`;

function fmtMinutes(minutes) {
  if (minutes < 60) return `${Math.floor(minutes)} min`;
  const h = Math.floor(minutes / 60);
  const m = Math.floor(minutes % 60);
  return `${h} h ${String(m).padStart(2, '0')}`;
}

// Autonomie estimee a chaque debit courant : [{flow, text}]
const gaugeAutonomy = (liters) => GAUGE_FLOWS.map((flow) => ({ flow, text: fmtMinutes(liters / flow) }));

// Estimation d'autonomie sur la fiche de l'item (sans connexion, rien d'enregistre) : l'aiguille part du dernier
// releve, on la place comme sur le manometre et l'on lit le gaz restant et l'autonomie a chaque debit
function gaugeEstimator(item) {
  const box = el('div', { class: 'gauge-dial-box' });
  const value = el('div', { class: 'gauge-value' });
  const table = el('div', { class: 'gauge-autonomy' });
  const text = el('span');
  // ↺ : aiguille remise au dernier releve (derniere vérif), apres l'avoir deplacee pour estimer
  const reset = item.gauge_level == null ? null : el('button', {
    type: 'button', class: 'gauge-reset', title: `Remettre à la valeur de la dernière vérif (${item.gauge_level} bar)`,
    'aria-label': `Remettre à la valeur de la dernière vérif (${item.gauge_level} bar)`,
    onclick: () => { draw(item.gauge_level); update(item.gauge_level); },
  }, `↺ ${item.gauge_level} bar`);
  value.append(text);
  if (reset) value.append(reset);
  const update = (level) => {
    const zone = gaugeZone(item, level);
    value.className = 'gauge-value ' + zone;
    text.textContent = level == null ? 'Touchez le cadran là où est l\'aiguille' : `${level} bar · ${GAUGE_ZONE_TEXT[zone]}`;
    if (reset) reset.hidden = level === item.gauge_level;
    const liters = gaugeLiters(item, level);
    if (liters == null) {
      table.replaceChildren(el('p', { class: 'hint' }, item.gauge_volume ? ''
        : 'Volume de la bouteille inconnu : le TECH peut le renseigner au poste (type d\'item) pour estimer l\'autonomie.'));
      return;
    }
    table.replaceChildren(
      el('p', {}, el('b', {}, `≈ ${fmtGas(liters)} d'O2 restants`), ` (${fmtVolume(item.gauge_volume)} L × ${level} bar)`),
      el('table', { class: 'gauge-flows' }, el('tr', {}, el('th', {}, 'Débit'), el('th', {}, 'Autonomie')),
        ...gaugeAutonomy(liters).map((row) => el('tr', {}, el('td', {}, `${row.flow} L/min`), el('td', {}, row.text)))),
      el('p', { class: 'hint' }, 'Estimation sans réserve de sécurité : gardez de la marge.'));
  };
  const draw = mountGaugeDial(box, item, item.gauge_level, update);
  update(item.gauge_level);
  return el('div', { class: 'gauge-estimator' }, box, value, table);
}

function drawGauge() {
  const { entry, level } = gaugePopup;
  const info = entry.info;
  gaugePopup.draw(level);
  const zone = gaugeZone(info, level);
  const value = $('#gauge-value');
  value.className = 'gauge-value ' + zone;
  const liters = gaugeLiters(info, level);
  value.textContent = level == null ? 'Touchez le cadran là où est l\'aiguille'
    : `${level} bar · ${GAUGE_ZONE_TEXT[zone]}` + (liters != null ? ` · ≈ ${fmtGas(liters)}` : '');
  $('#gauge-ok').disabled = level == null;
}

function openGauge(entry) {
  const info = entry.info;
  gaugePopup = { entry, scan: parseCode(entry.code), level: null };
  $('#gauge-title').textContent = info.type_name;
  $('#gauge-sub').textContent = idText(entry.iid);
  $('#gauge-last').textContent = info.gauge_level != null
    ? `Dernier relevé : ${info.gauge_level} bar${info.gauge_at ? ' ' + fmtOn(info.gauge_at) : ''}` : '';
  gaugePopup.draw = mountGaugeDial($('#gauge-dial'), info, null, (level) => { gaugePopup.level = level; drawGauge(); });
  drawGauge();
  showInfo('task', 'Jauge : ' + info.type_name, 'Placez l\'aiguille comme sur le manomètre de la bouteille, puis OK.');
  const dialog = $('#gauge');
  if (!dialog.open) dialog.showModal();
}

for (const [id, delta] of [['#gauge-minus', -GAUGE_STEP], ['#gauge-plus', GAUGE_STEP]]) {
  $(id).addEventListener('click', () => {
    if (!gaugePopup) return;
    const info = gaugePopup.entry.info;
    const start = gaugePopup.level == null ? (info.gauge_level != null ? info.gauge_level : gaugeGreenFrom(info)) : gaugePopup.level + delta;
    gaugePopup.level = Math.min(info.gauge_max, Math.max(0, start));
    drawGauge();
  });
}

// Bouteilles deja relevees dans cette vérif, et ou elles sont comptees : le serveur juge la regle du lot avec elles
function gaugePlaces() {
  const places = {};
  for (const entry of state.scanned) {
    if (entry.kind === 'item' && entry.gauge != null && !entry.error) places[entry.iid] = entry.place || state.lotId || '';
  }
  return places;
}

// Bouteille ou autre scan dont l'etat a change au serveur : nouvelle info, et a remplacer s'il le faut
function applyGaugeInfo(entry, info) {
  entry.info = info;
  entry.expired = !!info.expired || (!!entry.info.peremption && entry.info.peremption < today());
}

async function finishGauge(done) {
  if (!gaugePopup) return;
  const { entry, scan, level } = gaugePopup;
  gaugePopup = null;
  const dialog = $('#gauge');
  if (dialog.open) dialog.close();
  if (!done || level == null) {
    showInfo('warn', 'Bouteille non validée : ' + entry.info.type_name, 'Placez l\'aiguille de la jauge puis OK. Rescannez-la pour reprendre.');
    return;
  }
  entry.gauge = level;
  const notes = [];
  try {
    const body = await api(`items/${encodeURIComponent(entry.iid)}/gauge/`, {
      user: badge(), level, lot: entry.place || state.lotId || '', places: gaugePlaces() });
    applyGaugeInfo(entry, body.item);
    for (const row of body.changed || []) {
      const other = state.scanned.find((candidate) => candidate.kind === 'item' && candidate.iid === row.iid);
      if (other) applyGaugeInfo(other, row);
      if (row.gauge_advice) notes.push(row.gauge_advice);
    }
  } catch (e) {
    if (e.status && e.status !== 0 && e.status !== 403) {
      toast('Jauge non enregistrée : ' + e.message, true);
    }
    // hors connexion : le rouge se voit tout de suite, la regle du lot sera jugee a l'envoi de la vérif
    entry.info = { ...entry.info, gauge_level: level, gauge_zone: gaugeZone(entry.info, level) };
    if (gaugeZone(entry.info, level) === 'red') {
      entry.expired = true;
      entry.info.gauge_replace = 'red';
      entry.info.gauge_advice = `${entry.info.type_name} dans le rouge (${level} bar) : presque vide, à remplacer par une bouteille pleine.`;
    }
  }
  await addItem(entry, { ...scan, gauge: true }, true);
  // conseils apres le message de l'ajout : la bouteille relevee d'abord, puis la plus vide a remplacer (autre bouteille)
  const own = entry.info.gauge_advice;
  if (own || notes.length) {
    feedback.bad();
    showInfo('bad', own ? `✘ ${entry.info.type_name} à remplacer` : '⚠ Bouteille à remplacer', ...[own, ...notes].filter(Boolean));
  } else {
    showInfo('ok', `${entry.info.type_name} : ${level} bar`, GAUGE_ZONE_TEXT[gaugeZone(entry.info, level)]);
  }
  save();
  render();
}

$('#gauge-form').addEventListener('submit', (event) => { event.preventDefault(); finishGauge(true); });
$('#gauge-cancel').addEventListener('click', () => finishGauge(false));
$('#gauge').addEventListener('cancel', (event) => { event.preventDefault(); finishGauge(false); });

// "gauges" d'une vérif : {iid: bar} des bouteilles relevees (le serveur les enregistre avant de juger les lots)
function gaugesMap(entries) {
  const gauges = {};
  for (const entry of entries) if (entry.kind === 'item' && entry.gauge != null && !entry.error) gauges[entry.iid] = entry.gauge;
  return gauges;
}
