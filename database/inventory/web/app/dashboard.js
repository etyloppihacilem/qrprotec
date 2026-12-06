/* QRProtec - front web : tableau de bord de la TECH (gestion et admin). */
'use strict';

// Tableau de bord : bouton bien visible en haut de la Gestion de la TECH (pas caché comme les stats de l'AG). Tout est
// calculé et écrit par le serveur (api/dashboard/summary/, inventory/dashboard.py), le poste affiche la même chose :
// scores de fonctionnement de chaque activité, alertes (ce qui mérite l'attention d'abord), puis une section par
// sujet avec ses chiffres, ses phrases, ses graphes par mois et ses tableaux. Prénoms seulement (API publique).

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
const DASH_LINKS = { lots: 'État des lots', reports: 'Signalements', depart: 'Départs', forecast: 'Prévisions',
  stats: 'Stats de l\'année', purchases: 'Au poste : Réception > Commandes fournisseurs',
  consumables: 'Au poste : Étiquettes > Consommables' };

async function loadDashboard() {
  if (!canSeeStock() || dash.loading) return;
  dash.loading = true;
  dash.error = '';
  renderDashboard();
  try {
    dash.data = await api('dashboard/summary/', { user: badge() });
  } catch (e) {
    dash.error = e.message;
    if (sessionLost(e)) { state.user = null; save(); }
  } finally {
    dash.loading = false;
    render();
  }
}

function dashGo(link) {
  if (link === 'lots') showHome('lots');
  else if (link === 'reports') showHome('reports');
  else if (link === 'depart') showHome('depart');
  else if (link === 'stats') showHome('stats');
  else if (link === 'forecast') openTech('forecast');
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

// Tableau : une ligne d'un lot ouvre sa fiche ; une ligne avec une explication (help, ex : genres d'opérations)
// l'affiche dans une bulle sous la ligne quand on la touche
function dashTable(table) {
  const rows = [];
  for (const row of table.rows) {
    const bubble = row.help ? el('tr', { class: 'dash-help', hidden: '' },
      el('td', { colspan: String(table.columns.length) }, el('div', { class: 'dash-bubble' }, row.help))) : null;
    const cells = row.cells.map((cell, index) => el('td', {}, String(cell),
      index === 0 && row.help ? el('span', { class: 'dash-info', 'aria-hidden': 'true' }, ' ⓘ') : null));
    rows.push(el('tr', {
      class: (row.level || '') + (row.lot || row.help ? ' clickable' : ''),
      title: row.help || null,
      onclick: row.lot ? () => openFiche('lot', row.lot) : bubble ? () => { bubble.hidden = !bubble.hidden; } : null,
    }, ...cells));
    if (bubble) rows.push(bubble);
  }
  return el('div', { class: 'dash-table' }, el('h5', {}, table.title),
    el('table', {}, el('thead', {}, el('tr', {}, ...table.columns.map((name) => el('th', {}, name)))),
      el('tbody', {}, ...rows)));
}

function dashSection(part) {
  const open = dash.open[part.key] !== undefined ? dash.open[part.key] : true;
  const body = [el('p', { class: 'hint' }, part.help), dashTiles(part.tiles)];
  if (part.lines.length) {
    body.push(el('ul', { class: 'dash-lines' }, ...part.lines.map((row) => el('li', { class: row.level || '' }, row.emoji ? `${row.emoji} ${row.text}` : row.text))));
  }
  for (const chart of part.charts) {
    if (chart.optional && !dash.options[chart.key]) continue;  // graphe en option, case en tête du tableau de bord
    const node = dashChart(chart);
    if (node) body.push(node);
  }
  body.push(...part.tables.map(dashTable));
  const link = DASH_LINKS[part.link];
  if (link) {
    const local = !['purchases', 'consumables'].includes(part.link);
    body.push(local ? el('button', { type: 'button', class: 'text-link', onclick: () => dashGo(part.link) }, link + ' →')
      : el('p', { class: 'hint' }, link));
  }
  const score = part.score;
  return el('section', { class: 'dash-section', id: 'dash-' + part.key },
    el('button', { type: 'button', class: 'dash-head', 'aria-expanded': String(open),
      onclick: () => { dash.open[part.key] = !open; renderDashboard(); } },
    el('span', { class: 'fold' }, open ? '−' : '+'), el('h4', {}, `${part.emoji} ${part.title}`),
    score ? el('span', { class: 'dash-badge ' + (score.level || 'none') }, score.value == null ? '–' : String(score.value)) : null),
    open ? el('div', {}, ...body) : null);
}

function renderDashboard() {
  const view = $('#home-dashboard');
  if (!view) return;
  if (!canSeeStock()) {
    view.replaceChildren(el('p', {}, 'Réservé aux rôles gestion et admin : scannez votre carte de connexion.'));
    return;
  }
  const data = dash.data;
  const parts = [el('div', { class: 'row-head' }, el('h3', {}, 'Tableau de bord 📊'),
    el('div', { class: 'buttons' }, el('button', { type: 'button', onclick: loadDashboard }, icon('refresh'),
      dash.loading ? 'Chargement…' : 'Actualiser')))];
  if (dash.error) parts.push(el('p', { class: 'pin-error' }, dash.error));
  if (!data) {
    if (dash.loading) parts.push(el('p', { class: 'hint' }, 'Calcul du tableau de bord…'));
    view.replaceChildren(...parts);
    return;
  }
  parts.push(el('p', { class: 'hint' }, `Chiffres sur les 12 derniers mois (depuis le ${fmtDate(data.start)}), graphes `
    + 'à l\'échelle choisie ci-dessous. Scores sur 100 : vert à partir de 75, orange de 50 à 75, rouge en dessous.'));
  const scores = dashScores(data);
  if (scores) parts.push(scores);
  if (data.alerts.length) {
    parts.push(el('section', { class: 'dash-alerts' }, el('h4', {}, 'À surveiller'),
      el('ul', { class: 'dash-lines' }, ...data.alerts.map((row) => el('li', { class: row.level }, `${row.emoji} ${row.text}`)))));
  }
  parts.push(dashChartControls());
  parts.push(...data.sections.map(dashSection));
  view.replaceChildren(...parts);
}
