// Jauge virtuelle des bouteilles d'O2 (ItemType.gauge, gauges.py du serveur) : scanner une bouteille pendant une vérif
// ouvre un cadran vert / jaune / rouge comme le manometre de la bouteille. Le secouriste y place l'aiguille (appui ou
// glisser sur le cadran, boutons − / + pour ajuster) puis valide avec OK : la bouteille n'entre dans la vérif qu'une
// fois sa pression relevee (comme un item a taches). Le serveur garde la pression et dit tout de suite si une
// bouteille est a remplacer (dans le rouge, ou la plus vide quand la regle du lot n'est plus tenue, ex : VPS, 2 dans
// le jaune si une 3e est dans le vert). Hors connexion : seul le rouge est connu tout de suite, le reste a l'envoi.

const GAUGE_SWEEP = 270; // degres du cadran, de 0 (en bas a gauche) au maximum (en bas a droite)
const GAUGE_STEP = 5; // bar
let gaugePopup = null; // {entry, scan, level}

const gaugeZone = (info, level) => level == null ? '' : level < info.gauge_red ? 'red'
  : level < info.gauge_yellow ? 'yellow' : 'green';
const GAUGE_ZONE_TEXT = { red: 'Dans le rouge', yellow: 'Dans le jaune', green: 'Dans le vert' };

// Point du cadran a `level` bar, a `radius` du centre (cadran de 200 × 200, centre 100,100)
function gaugePoint(info, level, radius) {
  const angle = (135 + GAUGE_SWEEP * Math.min(Math.max(level, 0), info.gauge_max) / info.gauge_max) * Math.PI / 180;
  return [100 + radius * Math.cos(angle), 100 + radius * Math.sin(angle)];
}

function gaugeArc(info, from, to, color) {
  const [x1, y1] = gaugePoint(info, from, 80);
  const [x2, y2] = gaugePoint(info, to, 80);
  const large = (to - from) / info.gauge_max * GAUGE_SWEEP > 180 ? 1 : 0;
  return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A80 80 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" `
    + `stroke="${color}" stroke-width="22" fill="none"/>`;
}

function gaugeSvg(info) {
  const ticks = [];
  for (let level = 0; level <= info.gauge_max; level += 50) {
    const [x1, y1] = gaugePoint(info, level, 66);
    const [x2, y2] = gaugePoint(info, level, 58);
    const [tx, ty] = gaugePoint(info, level, 46);
    ticks.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#333" stroke-width="2"/>`
      + `<text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" text-anchor="middle" font-size="11" fill="#333">${level}</text>`);
  }
  return `<svg viewBox="0 0 200 200" class="gauge-dial" role="img" aria-label="Jauge de pression">`
    + `<circle cx="100" cy="100" r="98" fill="#fff" stroke="#bbb" stroke-width="2"/>`
    + gaugeArc(info, 0, info.gauge_red, '#d32f2f') + gaugeArc(info, info.gauge_red, info.gauge_yellow, '#f9c623')
    + gaugeArc(info, info.gauge_yellow, info.gauge_max, '#2e9d46') + ticks.join('')
    + `<text x="100" y="150" text-anchor="middle" font-size="12" fill="#555">bar</text>`
    + `<line id="gauge-needle" x1="100" y1="100" x2="100" y2="100" stroke="#111" stroke-width="5" stroke-linecap="round"/>`
    + `<circle cx="100" cy="100" r="9" fill="#111"/></svg>`;
}

function drawGauge() {
  const { entry, level } = gaugePopup;
  const info = entry.info;
  const needle = $('#gauge-needle');
  const placed = level != null;
  needle.style.visibility = placed ? '' : 'hidden';
  if (placed) {
    const [x, y] = gaugePoint(info, level, 74);
    needle.setAttribute('x2', x.toFixed(1));
    needle.setAttribute('y2', y.toFixed(1));
  }
  const zone = gaugeZone(info, level);
  const value = $('#gauge-value');
  value.className = 'gauge-value ' + zone;
  value.textContent = placed ? `${level} bar · ${GAUGE_ZONE_TEXT[zone]}` : 'Touchez le cadran là où est l\'aiguille';
  $('#gauge-ok').disabled = !placed;
}

// Pression a l'endroit touche du cadran (angle autour du centre), arrondie a GAUGE_STEP
function gaugeFromPointer(event) {
  const svg = $('#gauge-dial').querySelector('svg');
  const box = svg.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width * 200 - 100;
  const y = (event.clientY - box.top) / box.height * 200 - 100;
  let angle = Math.atan2(y, x) * 180 / Math.PI - 135;
  while (angle < -45) angle += 360;
  const info = gaugePopup.entry.info;
  // trou du bas (entre le maximum et 0) : au plus proche des deux bouts
  const ratio = angle > GAUGE_SWEEP ? (angle > GAUGE_SWEEP + 45 ? 0 : 1) : Math.max(angle, 0) / GAUGE_SWEEP;
  return Math.min(info.gauge_max, Math.round(ratio * info.gauge_max / GAUGE_STEP) * GAUGE_STEP);
}

function openGauge(entry) {
  const info = entry.info;
  gaugePopup = { entry, scan: parseCode(entry.code), level: null };
  $('#gauge-title').textContent = info.type_name;
  $('#gauge-sub').textContent = idText(entry.iid);
  $('#gauge-last').textContent = info.gauge_level != null
    ? `Dernier relevé : ${info.gauge_level} bar${info.gauge_at ? ' ' + fmtOn(info.gauge_at) : ''}` : '';
  $('#gauge-dial').innerHTML = gaugeSvg(info);
  drawGauge();
  showInfo('task', 'Jauge : ' + info.type_name, 'Placez l\'aiguille comme sur le manomètre de la bouteille, puis OK.');
  const dialog = $('#gauge');
  if (!dialog.open) dialog.showModal();
}

let gaugeDragging = false;
$('#gauge-dial').addEventListener('pointerdown', (event) => {
  if (!gaugePopup) return;
  gaugeDragging = true;
  event.currentTarget.setPointerCapture(event.pointerId);
  gaugePopup.level = gaugeFromPointer(event);
  drawGauge();
});
$('#gauge-dial').addEventListener('pointermove', (event) => {
  if (!gaugePopup || !gaugeDragging) return;
  gaugePopup.level = gaugeFromPointer(event);
  drawGauge();
});
for (const name of ['pointerup', 'pointercancel']) $('#gauge-dial').addEventListener(name, () => { gaugeDragging = false; });
for (const [id, delta] of [['#gauge-minus', -GAUGE_STEP], ['#gauge-plus', GAUGE_STEP]]) {
  $(id).addEventListener('click', () => {
    if (!gaugePopup) return;
    const info = gaugePopup.entry.info;
    const start = gaugePopup.level == null ? (info.gauge_level != null ? info.gauge_level : info.gauge_yellow) : gaugePopup.level + delta;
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
