/* QRProtec - front web : cadran des jauges de pression (bouteilles d'O2, ItemType.gauge), dessin et lecture.
 *
 * Fonctions pures, sans DOM d'index.html : chargees par index.html (telephone, avant gauge.js) et bureau.html
 * (ordinateur, apercu du cadran d'un type d'item). Extraites telles quelles de gauge.js (2026-12-14).
 */
const GAUGE_STEP = 5; // bar

// Zones de couleur du cadran (ItemType.gauge_zones), dans l'ordre depuis 0 : [{to, color}] ; ce qu'elles valent pour
// le verdict (gauges.GAUGE_STATE) : le blanc d'un cadran (au-dessus du vert) compte comme le vert, l'orange comme le jaune
const GAUGE_STATE = { red: 'red', orange: 'yellow', yellow: 'yellow', green: 'green', white: 'green' };
const GAUGE_COLORS = { red: '#d32f2f', orange: '#ef7d1a', yellow: '#f9c623', green: '#2e9d46', white: '#fff' };
const gaugeZones = (info) => (info.gauge_zones && info.gauge_zones.length ? info.gauge_zones
  : [{ to: 50, color: 'red' }, { to: 100, color: 'yellow' }, { to: info.gauge_max || 315, color: 'green' }]);
function gaugeZone(info, level) {
  if (level == null) return '';
  const zones = gaugeZones(info);
  const found = zones.find((zone) => level < zone.to) || zones[zones.length - 1];
  return GAUGE_STATE[found.color] || 'green';
}
// debut du vert (aiguille proposee quand la bouteille n'a jamais ete relevee)
function gaugeGreenFrom(info) {
  let from = 0;
  for (const zone of gaugeZones(info)) {
    if (GAUGE_STATE[zone.color] === 'green') return from;
    from = zone.to;
  }
  return Math.round(info.gauge_max / 2 / GAUGE_STEP) * GAUGE_STEP;
}
const GAUGE_ZONE_TEXT = { red: 'Dans le rouge', yellow: 'Dans le jaune', green: 'Dans le vert' };

// Cadran du type (ItemType.gauge_start_angle / gauge_end_angle) : angles d'horloge (0 en haut, sens horaire), du 0
// au maximum dans le sens des aiguilles d'une montre, comme le manometre de la bouteille
const gaugeStart = (info) => (info.gauge_start_angle == null ? 225 : info.gauge_start_angle);
const gaugeSweep = (info) => ((((info.gauge_end_angle == null ? 135 : info.gauge_end_angle) - gaugeStart(info)) % 360) + 360) % 360 || 360;

// Point du cadran a `level` bar, a `radius` du centre (cadran de 200 × 200, centre 100,100)
function gaugePoint(info, level, radius) {
  const clock = gaugeStart(info) + gaugeSweep(info) * Math.min(Math.max(level, 0), info.gauge_max) / info.gauge_max;
  const angle = (clock - 90) * Math.PI / 180;
  return [100 + radius * Math.cos(angle), 100 + radius * Math.sin(angle)];
}

function gaugeArc(info, from, to, color, width) {
  if (to <= from) return '';
  const [x1, y1] = gaugePoint(info, from, 80);
  const [x2, y2] = gaugePoint(info, to, 80);
  const large = (to - from) / info.gauge_max * gaugeSweep(info) > 180 ? 1 : 0;
  return `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} A80 80 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}" `
    + `stroke="${color}" stroke-width="${width}" fill="none"/>`;
}

// Graduations : celles choisies au poste (ItemType.gauge_ticks, comme sur la bouteille), sinon un pas rond (10, 25,
// 50, 100...) pour 4 a 8 graduations
function gaugeTickStep(max) {
  for (const step of [5, 10, 20, 25, 50, 100, 200, 250, 500]) if (max / step <= 8) return step;
  return 1000;
}

function gaugeTicks(info) {
  if (info.gauge_ticks && info.gauge_ticks.length) return info.gauge_ticks.filter((tick) => tick <= info.gauge_max);
  const ticks = [];
  const step = gaugeTickStep(info.gauge_max);
  for (let level = 0; level <= info.gauge_max; level += step) ticks.push(level);
  return ticks;
}

function gaugeSvg(info) {
  const ticks = gaugeTicks(info).map((level) => {
    const [x1, y1] = gaugePoint(info, level, 66);
    const [x2, y2] = gaugePoint(info, level, 58);
    const [tx, ty] = gaugePoint(info, level, 46);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#333" stroke-width="2"/>`
      + `<text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" text-anchor="middle" font-size="11" fill="#333">${level}</text>`;
  });
  // zones dans l'ordre, sur un fond gris qui borde aussi une zone blanche
  let from = 0;
  const arcs = gaugeZones(info).map((zone) => {
    const arc = gaugeArc(info, from, Math.min(zone.to, info.gauge_max), GAUGE_COLORS[zone.color] || '#2e9d46', 18);
    from = zone.to;
    return arc;
  });
  // « bar » a l'oppose du milieu de la course (dans le trou du cadran)
  const [ux, uy] = gaugePoint(info, info.gauge_max / 2, -50);
  return `<svg viewBox="0 0 200 200" class="gauge-dial" role="img" aria-label="Jauge de pression">`
    + `<circle cx="100" cy="100" r="98" fill="#fff" stroke="#bbb" stroke-width="2"/>`
    + gaugeArc(info, 0, info.gauge_max, '#999', 22) + arcs.join('') + ticks.join('')
    + `<text x="${ux.toFixed(1)}" y="${(uy + 4).toFixed(1)}" text-anchor="middle" font-size="12" fill="#555">bar</text>`
    + `<line class="gauge-needle" x1="100" y1="100" x2="100" y2="100" stroke="#111" stroke-width="5" stroke-linecap="round"/>`
    + `<circle cx="100" cy="100" r="9" fill="#111"/></svg>`;
}

// Pression a l'endroit touche du cadran (angle autour du centre), arrondie a GAUGE_STEP
function gaugeFromPointer(info, svg, event) {
  const box = svg.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width * 200 - 100;
  const y = (event.clientY - box.top) / box.height * 200 - 100;
  const clock = Math.atan2(y, x) * 180 / Math.PI + 90;
  const offset = (((clock - gaugeStart(info)) % 360) + 360) % 360;
  const sweep = gaugeSweep(info);
  // trou du cadran (entre le maximum et le 0) : au plus proche des deux bouts
  const ratio = offset <= sweep ? offset / sweep : (offset - sweep < (360 - sweep) / 2 ? 1 : 0);
  return Math.min(info.gauge_max, Math.round(ratio * info.gauge_max / GAUGE_STEP) * GAUGE_STEP);
}
