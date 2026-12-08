/* QRProtec - front web : vue « Serveur » de la Gestion de la TECH (admins) : temps de reponse de l'API, cache des
   calculs, machine, et l'ergonomie du web (ux-report.js), sortie de l'outil de debug cache. */
'use strict';

// Donnees de api/debug/server/ (server_stats.py) : en memoire du serveur, depuis son dernier demarrage. Trois onglets :
// temps de reponse (et la machine), cache, ergonomie.
const SERVER_TABS = [['api', 'Vitesse'], ['cache', 'Cache'], ['ux', 'Ergonomie']];
const SERVER_PERIODS = [['1h', '1 h'], ['24h', '24 h'], ['7j', '7 j']];
const SERVER_TAB_KEY = 'qrprotec.server-tab';
// seuils de couleur d'un temps de reponse (ms) : vert en dessous de la 1re valeur, rouge au-dela de la 2e
const SERVER_SLOW = [300, 1000];
const CACHE_MIN_REQUESTS = 5; // demandes d'un calcul avant de colorer son taux de hit

const server = {
  data: null,
  loading: false,
  error: '',
  period: '24h',
  tab: 'api',
  showSlowest: false,
};
try {
  if (SERVER_TABS.some(([tab]) => tab === localStorage.getItem(SERVER_TAB_KEY))) server.tab = localStorage.getItem(SERVER_TAB_KEY);
} catch (e) { /* stockage bloque */ }

async function loadServer() {
  if (!isAdmin() || server.loading) return;
  server.loading = true;
  server.error = '';
  renderStock();
  try {
    server.data = await api('debug/server/', { user: badge(), period: server.period });
  } catch (e) {
    server.error = e.message;
    if (sessionLost(e)) { state.user = null; save(); render(); }
  } finally {
    server.loading = false;
    renderStock();
  }
}

// bouton Actualiser du titre : l'onglet affiche
const refreshServer = () => (server.tab === 'ux' ? loadUx() : loadServer());

// 0,8 ms / 42 ms / 1,25 s
function fmtMsFine(ms) {
  if (ms == null) return '–';
  if (ms < 10) return `${ms.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} ms`;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} s`;
}

function fmtBytes(bytes) {
  if (bytes == null) return '–';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toLocaleString('fr-FR', { maximumFractionDigits: value < 10 && unit ? 1 : 0 })} ${units[unit]}`;
}

const fmtPercent = (rate) => (rate == null ? '–' : `${Math.round(100 * rate)} %`);
const msLevel = (ms) => (ms >= SERVER_SLOW[1] ? 'bad' : ms >= SERVER_SLOW[0] ? 'warn' : 'ok');
const epochDate = (seconds) => (seconds ? new Date(seconds * 1000) : null);

function serverStat(value, label, level = '', title = '') {
  return el('div', { class: 'server-stat' + (level ? ' ' + level : ''), title: title || null },
    el('b', {}, value), el('span', {}, label));
}

function serverPeriodPart() {
  return el('div', { class: 'segmented server-period', role: 'tablist', 'aria-label': 'Période' },
    ...SERVER_PERIODS.map(([period, label]) => el('button', { type: 'button', class: server.period === period ? 'active' : '',
      'aria-selected': String(server.period === period), onclick: () => { server.period = period; loadServer(); } }, label)));
}

function serverRequestsParts(data) {
  const req = data.requests;
  const total = req.total;
  const parts = [serverPeriodPart()];
  const since = fmtDateTime(epochDate(req.started));
  if (!total.count) {
    parts.push(el('p', { class: 'hint' }, `Aucune requête de l'API sur la période (serveur démarré ${since}).`));
    return parts;
  }
  parts.push(el('p', { class: 'server-lead ' + msLevel(total.p95) },
    el('b', {}, `95 % des requêtes en moins de ${fmtMsFine(total.p95)}`),
    el('span', { class: 'hint' }, `${nb(total.count, 'requête')} de l'API · la moitié en moins de ${fmtMsFine(total.median)}`)));
  if (req.errors) {
    parts.push(el('div', { class: 'banner bad' }, el('b', {}, nb(req.errors, 'erreur serveur', 'erreurs serveur')),
      ' (code 500) : bug ou panne, le détail est dans le journal du serveur (journalctl).'));
  }
  parts.push(el('div', { class: 'server-stats' },
    serverStat(fmtMsFine(total.median), 'Médiane', msLevel(total.median), 'La moitié des requêtes répondent plus vite'),
    serverStat(fmtMsFine(total.mean), 'Moyenne', msLevel(total.mean)),
    serverStat(fmtMsFine(total.p95), 'p95 : 95 % plus rapides', msLevel(total.p95), 'Seules 5 % des requêtes sont plus lentes'),
    serverStat(fmtMsFine(total.worst5_mean), 'Moyenne des 5 % plus lentes', msLevel(total.worst5_mean)),
    serverStat(fmtMsFine(total.p99), 'p99 : 99 % plus rapides', msLevel(total.p99), 'Une requête sur 100 est plus lente'),
    serverStat(fmtMsFine(total.max), 'La plus lente', msLevel(total.max))));
  const sides = Object.entries(req.sides).sort(([a], [b]) => a.localeCompare(b));
  if (sides.length) {
    parts.push(el('div', { class: 'server-sides' }, ...sides.map(([side, stats]) => el('div', { class: 'server-side' },
      el('div', { class: 'server-endpoint-head' }, el('b', {}, side === 'web' ? 'Web (téléphones)' : 'Postes'),
        el('span', { class: 'server-ms ' + msLevel(stats.p95) }, `p95 ${fmtMsFine(stats.p95)}`)),
      el('div', { class: 'hint' }, `${nb(stats.count, 'requête')} · médiane ${fmtMsFine(stats.median)} · pire ${fmtMsFine(stats.max)}`)))));
  }
  parts.push(el('h3', {}, 'Les plus lents'));
  parts.push(el('p', { class: 'hint' }, `Points d'entrée de l'API classés par p95 (${req.endpoints_count} appelés sur la période).`));
  parts.push(el('div', { class: 'server-endpoints' }, ...req.endpoints.map((row) => el('div', { class: 'server-endpoint ' + msLevel(row.p95) },
    el('div', { class: 'server-endpoint-head' }, el('code', {}, row.route), el('span', { class: 'server-ms ' + msLevel(row.p95) }, fmtMsFine(row.p95))),
    el('div', { class: 'hint' }, [nb(row.count, 'appel'), `médiane ${fmtMsFine(row.median)}`, `pire ${fmtMsFine(row.max)}`,
      `${fmtMsFine(row.total)} au total`, ...(row.errors ? [nb(row.errors, 'erreur')] : [])].join(' · '))))));
  if (req.slowest.length) {
    parts.push(el('button', { type: 'button', class: 'upcoming-toggle', 'aria-expanded': String(server.showSlowest),
      onclick: () => { server.showSlowest = !server.showSlowest; renderStock(); } },
    el('span', { class: 'fold-box' }, server.showSlowest ? '−' : '+'), `Requêtes les plus lentes (${req.slowest.length})`));
    if (server.showSlowest) {
      parts.push(el('div', { class: 'server-endpoints' }, ...req.slowest.map((row) => el('div', { class: 'server-endpoint ' + msLevel(row.ms) },
        el('div', { class: 'server-endpoint-head' }, el('code', {}, row.route), el('span', { class: 'server-ms ' + msLevel(row.ms) }, fmtMsFine(row.ms))),
        el('div', { class: 'hint' }, `${row.side === 'web' ? 'Web' : 'Poste'} · ${fmtDateTime(epochDate(row.at))}${row.status >= 400 ? ` · code ${row.status}` : ''}`)))));
    }
  }
  parts.push(el('p', { class: 'hint' }, `Chiffres gardés en mémoire depuis le démarrage du serveur (${since}), une semaine au plus.`));
  return parts;
}

function serverMachineParts(machine) {
  const db = machine.database || {};
  const rows = [
    ['Version', machine.version || 'développement'],
    ['En marche depuis', fmtDateTime(epochDate(machine.started))],
    ['Mémoire du serveur', fmtBytes(machine.rss)],
    ['Processeur', `${Math.round(machine.cpu_percent)} % d'un cœur en moyenne${machine.cpus ? ` (${machine.cpus} ${pl(machine.cpus, 'cœur')})` : ''}`],
  ];
  if (machine.load) rows.push(['Charge (1, 5, 15 min)', machine.load.map((value) => value.toLocaleString('fr-FR', { maximumFractionDigits: 2 })).join(' · ')]);
  if (db.size != null) rows.push(['Base de données', fmtBytes(db.size) + (db.wal ? ` + ${fmtBytes(db.wal)} en attente (WAL)` : '')]);
  if (db.disk_free != null) {
    rows.push(['Disque libre', `${fmtBytes(db.disk_free)} sur ${fmtBytes(db.disk_total)}`]);
  }
  const low = db.disk_total && db.disk_free / db.disk_total < 0.1;
  return [el('h3', {}, 'Machine'),
    low ? el('div', { class: 'banner warn' }, 'Moins de 10 % de disque libre : les sauvegardes risquent de manquer de place.') : '',
    el('dl', { class: 'server-machine' }, ...rows.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]))];
}

function serverCacheParts(cache) {
  const parts = [];
  if (!cache.requests) {
    parts.push(el('p', { class: 'hint' }, 'Aucun calcul demandé depuis le démarrage du serveur.'));
  } else {
    const level = cache.hit_rate >= 0.8 ? 'ok' : cache.hit_rate >= 0.5 ? 'warn' : 'bad';
    parts.push(el('p', { class: 'server-lead ' + level },
      el('b', {}, `${fmtPercent(cache.hit_rate)} des pages servies sans recalcul`),
      el('span', { class: 'hint' }, `${cache.hits} sur ${cache.requests} demandes de calculs lourds trouvées toutes prêtes dans le cache`)));
  }
  if (!cache.triggers) {
    parts.push(el('div', { class: 'banner warn' }, 'Déclencheurs du cache absents : toute écriture en base vide le cache. '
      + 'Ils se reposent au prochain redémarrage du serveur ou après un migrate.'));
  }
  const warm = cache.warm || {};
  parts.push(el('p', { class: 'hint' }, warm.passes
    ? `Préchauffage aux temps morts : ${warm.passes} fois, la dernière ${fmtDateTime(epochDate(warm.last_at))}. `
      + `Les calculs sont refaits ${Math.round(cache.settle)} s après la dernière écriture, et toutes les ${Math.round(cache.max_age / 60)} min au plus.`
    : 'Pas encore de préchauffage depuis le démarrage du serveur.'));
  if (!cache.computations.length) return parts;
  parts.push(el('h3', {}, 'Calculs'));
  parts.push(el('p', { class: 'hint' }, 'Pour chaque calcul : part des demandes servies par le cache, et le temps qu\'il prend quand il faut le refaire.'));
  // le moins bien servi en haut (assez de demandes pour en juger), puis le calcul le plus long
  const rank = (row) => (row.hit_rate == null || row.requests < CACHE_MIN_REQUESTS ? 2 : row.hit_rate);
  const rows = [...cache.computations].sort((a, b) => rank(a) - rank(b) || b.compute_median - a.compute_median);
  parts.push(el('div', { class: 'server-endpoints' }, ...rows.map((row) => {
    // couleur seulement avec assez de demandes : 0 % sur une seule demande ne dit rien
    const level = row.hit_rate == null || row.requests < CACHE_MIN_REQUESTS ? '' : row.hit_rate >= 0.8 ? 'ok' : row.hit_rate >= 0.5 ? 'warn' : 'bad';
    const served = [nb(row.requests, 'demande')];
    if (row.misses) served.push(`${row.misses} ${pl(row.misses, 'calcul')} pendant la requête`);
    if (row.waits) served.push(`${row.waits} en attente d'un calcul en cours`);
    if (row.uncached) served.push(`${row.uncached} sans cache`);
    if (row.warm) served.push(`${nb(row.warm, 'préchauffage')}`);
    return el('div', { class: 'server-endpoint ' + level },
      el('div', { class: 'server-endpoint-head' }, el('b', {}, row.label), el('span', { class: 'server-ms ' + level }, fmtPercent(row.hit_rate))),
      el('div', { class: 'hint' }, served.join(' · ')),
      el('div', { class: 'hint' }, `Calcul : ${fmtMsFine(row.compute_median)} en médiane, ${fmtMsFine(row.compute_max)} au pire`
        + (row.last_at ? `, dernier ${fmtDateTime(epochDate(row.last_at))} (${fmtMsFine(row.last_ms)})` : '')));
  })));
  return parts;
}

// Page « Serveur » (stockParts, view 'server')
function renderServer(parts) {
  if (!isAdmin()) { parts.push(el('p', {}, 'Réservé aux administrateurs.')); return; }
  parts.push(el('div', { class: 'segmented server-tabs', role: 'tablist', 'aria-label': 'Serveur' },
    ...SERVER_TABS.map(([tab, label]) => el('button', { type: 'button', role: 'tab', class: server.tab === tab ? 'active' : '',
      'aria-selected': String(server.tab === tab), onclick: () => {
        server.tab = tab;
        try { localStorage.setItem(SERVER_TAB_KEY, tab); } catch (e) { /* stockage bloque */ }
        renderStock();
      } }, label))));
  if (server.tab === 'ux') { parts.push(...uxReportParts()); return; }
  if (!server.data && !server.loading && !server.error) loadServer();
  if (server.error) parts.push(el('p', { class: 'pin-error' }, server.error));
  if (!server.data) { parts.push(el('p', { class: 'hint' }, 'Chargement…')); return; }
  if (server.tab === 'cache') parts.push(...serverCacheParts(server.data.cache));
  else parts.push(...serverRequestsParts(server.data), ...serverMachineParts(server.data.machine));
}
