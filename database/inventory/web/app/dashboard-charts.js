/* QRProtec - front web : dessin du tableau de bord de la TECH (echelle des graphes, scores, chiffres, graphes par
   mois), sorti tel quel de dashboard.js pour etre aussi charge par la page du bureau (bureau.html, ecran TECH).
   Chaque page a sa fonction renderDashboard() (le changement d'echelle, d'option ou de serie comparee la rappelle) ;
   svgNode vient de stock-charts.js, el et $ de utils.js. */
'use strict';

const dash = { data: null, loading: false, error: '', open: {}, pick: {} };
// Échelle de temps des graphes (le serveur envoie 5 ans de mois) : 12 derniers mois, par année, ou années comparées
// mois par mois (les péremptions se comptent en années). Graphes en option (coût des périmés). Gardés sur ce téléphone.
const DASH_SCALES = [
  { key: 'months', label: '12 mois', hint: 'Graphes : les 12 derniers mois.' },
  { key: 'years', label: 'Par année', hint: 'Graphes : total de chaque année civile, depuis les premières données.' },
  { key: 'compare', label: 'Comparer', hint: 'Graphes : chaque année de janvier à décembre, l\'année en cours en couleur, '
    + 'les précédentes en gris.' }];
const DASH_SCALE_KEY = 'qrprotec-dash-scale';
const DASH_OPTIONS_KEY = 'qrprotec-dash-options';
const DASH_OPTIONS = [{ key: 'expired_cost', label: 'Coût des périmés jetés (€ par mois)' }];
const DASH_YEAR_GREYS = ['#4b5563', '#8a94a6', '#b3bac6', '#d0d5dd'];  // années passées, de la plus récente
const DASH_MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
try {
  const scale = localStorage.getItem(DASH_SCALE_KEY);
  dash.scale = DASH_SCALES.some((row) => row.key === scale) ? scale : 'months';
  dash.options = JSON.parse(localStorage.getItem(DASH_OPTIONS_KEY) || '{}') || {};
} catch (e) { dash.scale = 'months'; dash.options = {}; }

function dashSetScale(scale) {
  dash.scale = scale;
  try { localStorage.setItem(DASH_SCALE_KEY, scale); } catch (e) { /* stockage bloque */ }
  renderDashboard();
}

function dashSetOption(key, on) {
  dash.options = { ...dash.options, [key]: on };
  try { localStorage.setItem(DASH_OPTIONS_KEY, JSON.stringify(dash.options)); } catch (e) { /* stockage bloque */ }
  renderDashboard();
}

// Score de 0 à 100 dans un anneau de la couleur de son niveau (gris : pas encore assez de données)
function dashRing(value, level, big = false) {
  const size = big ? 92 : 68, r = size / 2 - 7, c = 2 * Math.PI * r;
  const svg = svgNode('svg', { viewBox: `0 0 ${size} ${size}`, class: 'dash-ring ' + (level || 'none'),
    width: size, height: size, role: 'img', 'aria-label': value == null ? 'Pas encore de score' : `${value} sur 100` });
  svg.append(svgNode('circle', { cx: size / 2, cy: size / 2, r, class: 'track' }));
  if (value != null) {
    svg.append(svgNode('circle', { cx: size / 2, cy: size / 2, r, class: 'bar',
      'stroke-dasharray': `${c * value / 100} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }));
  }
  svg.append(svgNode('text', { x: size / 2, y: size / 2 + (big ? 9 : 6), 'text-anchor': 'middle' },
    value == null ? '–' : String(value)));
  return svg;
}

function dashScores(data) {
  if (!data.scores || !data.scores.length) return null;
  const overall = data.overall || {};
  return el('section', { class: 'dash-scores' },
    el('div', { class: 'dash-overall' }, dashRing(overall.value, overall.level, true),
      el('div', {}, el('b', {}, 'Fonctionnement global'), el('p', { class: 'hint' }, overall.detail || ''))),
    el('div', { class: 'dash-score-list' }, ...data.scores.map((row) => el('button', {
      type: 'button', class: 'dash-score', title: row.detail,
      onclick: () => { dash.open[row.key] = true; renderDashboard(); const node = $('#dash-' + row.key); if (node) node.scrollIntoView({ behavior: 'smooth' }); },
    }, dashRing(row.value, row.level), el('b', {}, `${row.emoji} ${row.title}`),
    el('small', {}, row.parts.join(' · ') || row.detail)))));
}

function dashTiles(tiles) {
  return el('div', { class: 'fun-totals dash-tiles' }, ...tiles.map((tile) =>
    el('div', { class: 'fun-total ' + (tile.level || '') }, el('b', {}, tile.value), el('span', {}, tile.label),
      tile.detail ? el('small', {}, tile.detail) : null)));
}

// Graphe vu à l'échelle choisie, à partir des mois envoyés par le serveur (chart.months « AAAA-MM ») :
// { kind: 'bars' | 'lines', labels (sous les barres), names (détail), series, stacked }. Par année et années comparées :
// à partir de la première année qui a des données (le logiciel n'a pas 5 ans d'historique partout).
function dashScaled(chart, scale) {
  const months = chart.months || [];
  const n = months.length;
  if (scale === 'months' || !n) {
    const from = Math.max(0, chart.labels.length - 12);
    const labels = chart.labels.slice(from);
    return { kind: 'bars', labels: labels.map((label) => label.split(' ')[0]), names: labels, stacked: chart.stacked,
      series: chart.series.map((s) => ({ ...s, values: s.values.slice(from) })) };
  }
  const first = months.findIndex((_, i) => chart.series.some((s) => (s.values[i] || 0) > 0));
  const year = (i) => Number(months[i].slice(0, 4));
  const current = year(n - 1);
  const years = [];
  for (let y = year(first < 0 ? n - 1 : first); y <= current; y++) years.push(y);
  if (scale === 'years') {
    const sum = (s, y) => months.reduce((total, month, i) => total + (year(i) === y ? s.values[i] || 0 : 0), 0);
    const last = Number(months[n - 1].slice(5, 7));
    const begin = first < 0 ? 1 : Number(months[first].slice(5, 7));
    const name = (y) => {
      const from = y === years[0] && begin > 1 ? `depuis ${DASH_MONTHS[begin - 1]}` : '';
      const to = y === current && last < 12 ? `jusqu'à ${DASH_MONTHS[last - 1]}` : '';
      return from || to ? `${y} (${[from, to].filter(Boolean).join(', ')})` : String(y);
    };
    return { kind: 'bars', labels: years.map(String), stacked: chart.stacked, names: years.map(name),
      series: chart.series.map((s) => ({ ...s, values: years.map((y) => sum(s, y)) })) };
  }
  // années comparées : une ligne par année (la série choisie), janvier à décembre, l'année en cours de sa couleur
  const picked = chart.series[Math.min(dash.pick[chart.title] || 0, chart.series.length - 1)];
  const shown = years.slice(-1 - DASH_YEAR_GREYS.length);
  return { kind: 'lines', labels: DASH_MONTHS.map((m) => m.replace('.', '')), names: DASH_MONTHS, stacked: false,
    series: shown.slice().reverse().map((y, k) => ({
      name: String(y), color: k === 0 ? picked.color : DASH_YEAR_GREYS[k - 1],
      values: DASH_MONTHS.map((_, m) => {
        const i = months.indexOf(`${y}-${String(m + 1).padStart(2, '0')}`);
        return i < 0 || i < first ? null : picked.values[i] || 0;  // avant les premières données : pas de point
      }),
    })).reverse() };
}

// Barres (empilées ou côte à côte) ou lignes (années comparées), détail au survol ou à l'appui
function dashChart(chart) {
  const view = dashScaled(chart, dash.scale);
  const n = view.labels.length;
  const empty = !n || !view.series.some((s) => s.values.some((v) => v > 0));
  const note = chart.note ? el('p', { class: 'hint' }, chart.note) : null;
  if (empty) return note ? el('div', { class: 'chart-box' }, el('h5', {}, chart.title), note) : null;
  const values = view.series.flatMap((s) => s.values.filter((v) => v != null));
  const sums = view.labels.map((_, i) => view.series.reduce((sum, s) => sum + (s.values[i] || 0), 0));
  const top = Math.max(1, ...(view.stacked ? sums : values));
  const W = 320, H = 130, left = 30, bottom = 16, plot = H - bottom - 6, step = (W - left) / n;
  const y = (v) => 6 + plot - (v / top) * plot;
  const unit = chart.unit ? ' ' + chart.unit : '';
  const round = (v) => (Math.round(v * 100) / 100).toLocaleString('fr-FR');
  const svg = svgNode('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': chart.title });
  for (const v of top >= 4 ? [0, top / 2, top] : [0, top]) {
    svg.append(svgNode('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: 'grid' }));
    svg.append(svgNode('text', { x: left - 4, y: y(v) + 3, 'text-anchor': 'end' }, Math.round(v)));
  }
  if (view.kind === 'lines') {
    view.series.forEach((s, k) => {
      const points = s.values.map((v, i) => (v == null ? null : `${left + (i + 0.5) * step},${y(v)}`)).filter(Boolean);
      const last = k === view.series.length - 1;
      svg.append(svgNode('polyline', { points: points.join(' '), class: 'dash-line', stroke: s.color,
        'stroke-width': last ? 2.5 : 1.5 }));
      s.values.forEach((v, i) => {
        if (v != null) svg.append(svgNode('circle', { cx: left + (i + 0.5) * step, cy: y(v), r: last ? 2.4 : 1.6, fill: s.color }));
      });
    });
  }
  const detail = el('p', { class: 'hint chart-detail' }, '');
  view.labels.forEach((label, i) => {
    const x = left + i * step + step * 0.15, w = step * 0.7;
    let base = 0;
    if (view.kind === 'bars') {
      view.series.forEach((s, k) => {
        const v = s.values[i] || 0;
        if (!v) return;
        if (view.stacked) {
          svg.append(svgNode('rect', { x, y: y(base + v), width: w, height: y(base) - y(base + v), fill: s.color }));
          base += v;
        } else {
          const bw = w / view.series.length;
          svg.append(svgNode('rect', { x: x + k * bw, y: y(v), width: bw, height: y(0) - y(v), fill: s.color }));
        }
      });
    }
    if (n <= 12 || i % 2 === 0) {
      svg.append(svgNode('text', { x: x + w / 2, y: H - 4, 'text-anchor': 'middle' }, label));
    }
    const hit = svgNode('rect', { x: left + i * step, y: 0, width: step, height: H - bottom, class: 'hit' });
    const show = () => {
      svg.querySelectorAll('.hit.active').forEach((node) => node.classList.remove('active'));
      hit.classList.add('active');
      detail.textContent = `${view.names[i]} : ` + view.series.filter((s) => s.values[i] != null)
        .map((s) => `${s.name} ${round(s.values[i] || 0)}${unit}`).join(', ');
    };
    hit.addEventListener('mouseenter', show);
    hit.addEventListener('click', show);
    svg.append(hit);
  });
  const legend = el('div', { class: 'dash-legend' }, ...view.series.map((s) =>
    el('span', {}, el('i', { style: `background:${s.color}` }), s.name)));
  // années comparées d'un graphe à plusieurs séries : la série comparée se choisit sous le titre
  const pick = view.kind === 'lines' && chart.series.length > 1 ? el('div', { class: 'dash-pick' },
    ...chart.series.map((s, k) => el('button', { type: 'button',
      class: k === Math.min(dash.pick[chart.title] || 0, chart.series.length - 1) ? 'active' : '',
      onclick: () => { dash.pick[chart.title] = k; renderDashboard(); } }, s.name))) : null;
  const title = dash.scale === 'years' ? chart.title.replace('par mois', 'par année') : chart.title;
  return el('div', { class: 'chart-box' }, el('h5', {}, title), pick, svg, legend, detail, note);
}

// Échelle de temps de tous les graphes et graphes en option, en tête du tableau de bord
function dashChartControls() {
  return el('section', { class: 'dash-controls' },
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'Échelle des graphes' },
      ...DASH_SCALES.map((row) => el('button', { type: 'button', class: row.key === dash.scale ? 'active' : '',
        'aria-pressed': String(row.key === dash.scale), onclick: () => dashSetScale(row.key) }, row.label))),
    el('p', { class: 'hint' }, (DASH_SCALES.find((row) => row.key === dash.scale) || DASH_SCALES[0]).hint),
    ...DASH_OPTIONS.map((row) => {
      const input = el('input', { type: 'checkbox', onchange: (e) => dashSetOption(row.key, e.target.checked) });
      input.checked = !!dash.options[row.key];
      return el('label', { class: 'check' }, input, row.label);
    }));
}
