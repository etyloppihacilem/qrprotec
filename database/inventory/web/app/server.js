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
  openRoutes: new Set(), // points d'entree deplies (detail par lot, item...)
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

// Ce qu'a coute une requete (ou un groupe, en moyenne) : SQL, et cache des calculs lourds (datacache) : « pas de
// cache » quand la route n'y passe pas du tout, c'est-a-dire qu'elle recalcule tout a chaque appel
function serverCostText(row) {
  const parts = [`${(row.queries ?? 0).toLocaleString('fr-FR', { maximumFractionDigits: 0 })} requêtes SQL`
    + (row.queries_max != null && row.queries_max > Math.round(row.queries) ? ` (jusqu'à ${row.queries_max})` : '')
    + ` · ${fmtMsFine(row.sql_ms)} en SQL`];
  if (!row.hits && !row.computed) parts.push('pas de cache');
  else parts.push(`cache : ${row.hits} ${pl(row.hits, 'trouvé')}, ${row.computed} ${pl(row.computed, 'calculé')}`);
  return parts.join(' · ');
}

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
  // centiles seulement avec assez de requetes : sur 8 requetes, le « p95 » et le « p99 » ne sont que la plus lente
  const p95ok = (stats) => stats.count >= req.p95_min;
  const p99ok = (stats) => stats.count >= req.p99_min;
  // valeur qui resume un groupe : p95 s'il y a assez de requetes, sinon la plus lente, dite comme telle
  const key = (stats) => (p95ok(stats) ? [`p95 ${fmtMsFine(stats.p95)}`, msLevel(stats.p95)] : [`pire ${fmtMsFine(stats.max)}`, msLevel(stats.max)]);
  parts.push(p95ok(total)
    ? el('p', { class: 'server-lead ' + msLevel(total.p95) },
      el('b', {}, `95 % des requêtes en moins de ${fmtMsFine(total.p95)}`),
      el('span', { class: 'hint' }, `${nb(total.count, 'requête')} de l'API · la moitié en moins de ${fmtMsFine(total.median)}`))
    : el('p', { class: 'server-lead' },
      el('b', {}, `La moitié des requêtes en moins de ${fmtMsFine(total.median)}`),
      el('span', { class: 'hint' }, `Seulement ${nb(total.count, 'requête')} : il en faut ${req.p95_min} pour un p95. Choisissez une période plus longue.`)));
  if (req.errors) {
    parts.push(el('div', { class: 'banner bad' }, el('b', {}, nb(req.errors, 'erreur serveur', 'erreurs serveur')),
      ' (code 500) : bug ou panne, le détail est dans le journal du serveur (journalctl).'));
  }
  const few = (n) => `il faut ${n} requêtes`;
  parts.push(el('div', { class: 'server-stats' },
    serverStat(fmtMsFine(total.median), 'Médiane', msLevel(total.median), 'La moitié des requêtes répondent plus vite'),
    serverStat(fmtMsFine(total.mean), 'Moyenne', msLevel(total.mean), 'Tirée vers le haut par quelques requêtes lentes'),
    p95ok(total) ? serverStat(fmtMsFine(total.p95), 'p95 : 95 % plus rapides', msLevel(total.p95), 'Seules 5 % des requêtes sont plus lentes')
      : serverStat('–', `p95 : ${few(req.p95_min)}`),
    p99ok(total) ? serverStat(fmtMsFine(total.p99), 'p99 : 99 % plus rapides', msLevel(total.p99), 'Une requête sur 100 est plus lente')
      : serverStat('–', `p99 : ${few(req.p99_min)}`),
    serverStat(fmtMsFine(total.max), 'La plus lente', msLevel(total.max))));
  const SIDES = { web: 'Web (téléphones)', poste: 'Postes', fond: 'Préchargement hors connexion' };
  const sides = Object.keys(SIDES).filter((side) => req.sides[side]);
  if (sides.length) {
    parts.push(el('div', { class: 'server-sides' }, ...sides.map((side) => {
      const stats = req.sides[side];
      const [value, level] = key(stats);
      return el('div', { class: 'server-side' },
        el('div', { class: 'server-endpoint-head' }, el('b', {}, SIDES[side]), el('span', { class: 'server-ms ' + (side === 'fond' ? '' : level) }, value)),
        el('div', { class: 'hint' }, side === 'fond'
          ? `${nb(stats.count, 'requête')} en arrière-plan, sans personne qui attend : hors des chiffres ci-dessus`
          : `${nb(stats.count, 'requête')} · médiane ${fmtMsFine(stats.median)} · pire ${fmtMsFine(stats.max)}`));
    })));
  }
  parts.push(el('h3', {}, 'Les plus lents'));
  parts.push(el('p', { class: 'hint' }, `Points d'entrée de l'API, du plus lent au plus rapide (${req.endpoints_count} appelés sur la période) : `
    + `p95 à partir de ${req.p95_min} appels, sinon le pire.`));
  parts.push(el('div', { class: 'server-endpoints' }, ...req.endpoints.map((row) => {
    const [value, level] = key(row);
    const params = row.params || [];
    const open = server.openRoutes.has(row.route);
    const head = el('div', { class: 'server-endpoint-head' },
      el('code', {}, params.length ? el('span', { class: 'fold-box' }, open ? '−' : '+') : '', row.route),
      el('span', { class: 'server-ms ' + (row.background ? '' : level) }, value));
    const nodes = [head,
      el('div', { class: 'hint' }, [...(row.background ? ['en arrière-plan'] : []), nb(row.count, 'appel'), `médiane ${fmtMsFine(row.median)}`,
        ...(p95ok(row) ? [`pire ${fmtMsFine(row.max)}`] : []), `${fmtMsFine(row.total)} au total`,
        ...(row.errors ? [nb(row.errors, 'erreur')] : [])].join(' · ')),
      el('div', { class: 'hint' }, serverCostText(row))];
    if (open) {
      nodes.push(el('div', { class: 'server-params' }, ...params.map((sub) => el('div', { class: 'server-param ' + msLevel(sub.max) },
        el('div', { class: 'server-endpoint-head' }, el('span', {}, el('b', {}, sub.label || sub.param.replace(/^[a-z_]+=/, '')),
          sub.label ? el('span', { class: 'hint' }, ` (${sub.param.replace(/^[a-z_]+=/, '')})`) : ''),
        el('span', { class: 'server-ms ' + msLevel(sub.max) }, `pire ${fmtMsFine(sub.max)}`)),
        el('div', { class: 'hint' }, `${nb(sub.count, 'appel')} · médiane ${fmtMsFine(sub.median)} · ${serverCostText(sub)}`))),
      row.params_count > params.length ? el('p', { class: 'hint' }, `et ${row.params_count - params.length} autres, plus rapides`) : ''));
    }
    return el(params.length ? 'button' : 'div', { type: params.length ? 'button' : null,
      class: 'server-endpoint ' + (row.background ? '' : level) + (params.length ? ' foldable' : ''), 'aria-expanded': params.length ? String(open) : null,
      onclick: params.length ? (e) => {
        if (e.target.closest('.server-params')) return;
        if (open) server.openRoutes.delete(row.route); else server.openRoutes.add(row.route);
        renderStock();
      } : null }, ...nodes);
  })));
  if (req.slowest.length) {
    parts.push(el('button', { type: 'button', class: 'upcoming-toggle', 'aria-expanded': String(server.showSlowest),
      onclick: () => { server.showSlowest = !server.showSlowest; renderStock(); } },
    el('span', { class: 'fold-box' }, server.showSlowest ? '−' : '+'), `Requêtes les plus lentes (${req.slowest.length})`));
    if (server.showSlowest) {
      parts.push(el('div', { class: 'server-endpoints' }, ...req.slowest.map((row) => el('div', { class: 'server-endpoint ' + msLevel(row.ms) },
        el('div', { class: 'server-endpoint-head' }, el('code', {}, row.route), el('span', { class: 'server-ms ' + msLevel(row.ms) }, fmtMsFine(row.ms))),
        row.param ? el('div', {}, el('b', {}, row.label || row.param.replace(/^[a-z_]+=/, ''))) : '',
        el('div', { class: 'hint' }, `${row.side === 'web' ? 'Web' : 'Poste'} · ${fmtDateTime(epochDate(row.at))}${row.status >= 400 ? ` · code ${row.status}` : ''}`),
        el('div', { class: 'hint' }, serverCostText(row))))));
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
      + `Les calculs sont refaits ${Math.round(cache.settle)} s après une écriture dans ce qu'ils lisent, à minuit, `
      + 'et à l\'heure où leur résultat change tout seul (départ pas clos depuis 24 h, crédit de confiance qui se termine…).'
    : 'Pas encore de préchauffage depuis le démarrage du serveur.'));
  if (cache.warm_ms) {
    // temps de calcul en arriere-plan (personne n'attend), et la part refaite avant d'avoir servi a une requete
    const share = cache.wasted_ms / cache.warm_ms;
    const level = share > 0.5 ? 'bad' : share > 0.2 ? 'warn' : 'ok';
    parts.push(el('p', { class: 'server-lead ' + level },
      el('b', {}, `${fmtMsFine(cache.warm_ms)} de calcul en arrière-plan, dont ${fmtMsFine(cache.wasted_ms)} inutiles`),
      el('span', { class: 'hint' }, 'Calculs du préchauffage, faits sans requête en attente. Inutiles : '
        + `${nb(cache.wasted, 'calcul refait', 'calculs refaits')} (ou oublié) avant qu'une seule page s'en serve`
        + ` (${fmtPercent(share)} du temps).`)));
  }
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
    if (row.warm) {
      served.push(`${nb(row.warm, 'préchauffage')} (${fmtMsFine(row.warm_ms)} en arrière-plan`
        + (row.wasted ? `, dont ${row.wasted} ${pl(row.wasted, 'inutile')} : ${fmtMsFine(row.wasted_ms)})` : ')'));
    }
    return el('div', { class: 'server-endpoint ' + level },
      el('div', { class: 'server-endpoint-head' }, el('b', {}, row.label), el('span', { class: 'server-ms ' + level }, fmtPercent(row.hit_rate))),
      el('div', { class: 'hint' }, served.join(' · ')),
      el('div', { class: 'hint' }, `Calcul : ${fmtMsFine(row.compute_median)} en médiane, ${fmtMsFine(row.compute_max)} au pire`
        + (row.last_at ? `, dernier ${fmtDateTime(epochDate(row.last_at))} (${fmtMsFine(row.last_ms)})` : '')),
      row.tables && row.tables.length
        ? el('div', { class: 'hint' }, `Refait après une écriture dans : ${row.tables.join(', ')}`) : '',
      row.expires ? el('div', { class: 'hint' }, `Refait aussi ${fmtDateTime(epochDate(row.expires))}, sans écriture (son résultat change à cette heure-là)`) : '');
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
