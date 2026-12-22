/* QRProtec - front web : tableau de bord de la TECH (gestion et admin). */
'use strict';

// Tableau de bord : bouton bien visible en haut de la Gestion de la TECH (pas caché comme les stats de l'AG). Tout est
// calculé et écrit par le serveur (api/dashboard/summary/, inventory/dashboard.py), le poste affiche la même chose :
// scores de fonctionnement de chaque activité, alertes (ce qui mérite l'attention d'abord), puis une section par
// sujet avec ses chiffres, ses phrases, ses graphes par mois et ses tableaux. Prénoms seulement (API publique).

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
