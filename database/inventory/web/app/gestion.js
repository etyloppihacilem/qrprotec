/* QRProtec - front web : Gestion de la TECH, une grille de mini-applis (a faire, a venir, commandes, stock,
   previsions, minimums, echanges, etiquettes, tableau de bord, cartes des secouristes). */
'use strict';

const HORIZONS = [{ label: 'Auj.', months: 0 }, { label: 'M+1', months: 1 }, { label: 'M+3', months: 3 },
  { label: 'M+6', months: 6 }];
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

// Graphe des peremptions des prochains mois (tous les types donnes, ou un seul) : barres empilees stock / lots / scelles, perdus en rouge
function expiryChart(types) {
  const months = (types[0] && types[0].calendar) || [];
  const sums = months.map((month, index) => {
    const sum = { start: month.start, stock: 0, lots: 0, sealed: 0, lost: 0 };
    for (const type of types) {
      const row = type.calendar[index];
      sum.stock += row.expiring.stock; sum.lots += row.expiring.lots; sum.sealed += row.expiring.sealed;
      sum.lost += row.lost.stock + row.lost.lots + row.lost.sealed;
    }
    return sum;
  });
  const top = Math.max(1, ...sums.map((s) => s.stock + s.lots + s.sealed));
  const W = 300, H = 120, left = 24, bottom = 16, plot = H - bottom - 6, step = (W - left) / Math.max(1, sums.length);
  const svgEl = (tag, attrs, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text != null) node.textContent = text;
    return node;
  };
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img',
    'aria-label': 'Péremptions des prochains mois' });
  const y = (v) => 6 + plot - (v / top) * plot;
  for (const v of [0, Math.round(top / 2), top]) {
    svg.append(svgEl('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: 'grid' }));
    svg.append(svgEl('text', { x: left - 4, y: y(v) + 3, 'text-anchor': 'end' }, v));
  }
  sums.forEach((sum, index) => {
    const x = left + index * step + step * 0.2, w = step * 0.6;
    let base = 0;
    for (const [key, cls] of [['stock', 's-stock'], ['lots', 's-lots'], ['sealed', 's-sealed']]) {
      if (!sum[key]) continue;
      const height = y(base) - y(base + sum[key]);
      svg.append(svgEl('rect', { x, y: y(base + sum[key]), width: w, height, class: cls }));
      base += sum[key];
    }
    if (sum.lost) {
      svg.append(svgEl('rect', { x: x + w * 0.3, y: y(sum.lost), width: w * 0.4, height: y(0) - y(sum.lost),
        class: 's-lost' }));
    }
    const date = parseDate(sum.start);
    const label = date ? MONTHS[date.getMonth()] : '';
    svg.append(svgEl('text', { x: x + w / 2, y: H - 3, 'text-anchor': 'middle' }, label));
    // zone de survol / appui sur toute la colonne du mois : detail sous le graphe
    const text = monthDetail(date, sum);
    const hit = svgEl('rect', { x: left + index * step, y: 0, width: step, height: H, class: 'hit' });
    hit.append(svgEl('title', {}, text));
    const show = () => {
      detail.textContent = text;
      svg.querySelectorAll('.hit.active').forEach((node) => node.classList.remove('active'));
      hit.classList.add('active');
    };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('click', show);
    svg.insertBefore(hit, svg.firstChild);
  });
  const detail = el('p', { class: 'hint chart-detail' }, 'Survolez ou touchez un mois pour le détail.');
  return el('figure', { class: 'chart-box' }, svg,
    el('figcaption', { class: 'legend' },
      ...[['s-stock', 'stock'], ['s-lots', 'lots'], ['s-sealed', 'scellés'], ['s-lost', 'périmés (à jeter)']]
        .map(([cls, label]) => el('span', {}, el('i', { class: cls }), label))),
    detail);
}

// Detail d'un mois du graphe des peremptions : combien perimment, ou, et combien seront a jeter
function monthDetail(date, sum) {
  const month = date ? `${MONTHS[date.getMonth()]} ${date.getFullYear()}` : '';
  const total = sum.stock + sum.lots + sum.sealed;
  if (!total) return `${month} : rien ne périme.`;
  const where = [[sum.stock, 'en stock'], [sum.lots, 'en lots'], [sum.sealed, 'en lots scellés']]
    .filter(([count]) => count).map(([count, label]) => `${count} ${label}`).join(', ');
  const lost = sum.lost
    ? `dont ${sum.lost} ${pl(sum.lost, 'ne sera pas utilisé', 'ne seront pas utilisés')} à temps (à jeter)`
    : 'tout sera utilisé avant sa date';
  return `${month} : ${total} ${pl(total, 'périme', 'périment')} (${where}), ${lost}.`;
}

// Previsions de stock : horizon, graphe, types a surveiller, echanges
function renderForecast(parts) {
  const forecast = state.forecast;
  if (!forecast) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'stock' ? 'Chargement…' : 'Prévisions indisponibles.'));
    return;
  }
  const horizon = HORIZONS[state.horizon];
  parts.push(el('div', { class: 'segmented', role: 'group', 'aria-label': 'Horizon' },
    ...HORIZONS.map((h, index) => el('button', { type: 'button', class: index === state.horizon ? 'active' : '',
      onclick: () => { state.horizon = index; renderStock(); } }, h.label))));
  const types = forecast.types || [];
  const at = (type) => type.points[Math.min(horizon.months, type.points.length - 1)];
  if (types.length) {
    parts.push(el('p', { class: 'hint' }, `Stock valide au ${fmtDate(at(types[0]).date)}, en utilisant d'abord les dates `
      + `les plus proches (consommation mesurée sur ${forecast.history_days} jours).`));
    // graphe de tout le stock ou d'un type choisi (liste au-dessus du graphe ou appui sur une ligne), comme au poste
    const picked = types.find((type) => type.type === state.forecastType) || null;
    parts.push(forecastPicker(types, picked));
    if (picked) parts.push(...forecastTypeHead(picked), forecastStockChart(picked, horizon.months));
    parts.push(expiryChart(picked ? [picked] : types));
  }
  const sorted = [...types].sort((a, b) => {
    if (!!a.below_min !== !!b.below_min) return a.below_min ? -1 : 1;
    if (a.below_min) return a.below_min < b.below_min ? -1 : 1;
    return stockOrder(at(a).stock, a.min_quantity) - stockOrder(at(b).stock, b.min_quantity);
  });
  // types sans minimum attendu (x/0, 0/0) replies sous un bouton en bas, sauf commande a passer
  const zero = (type) => type.min_quantity <= 0 && !type.order && !type.below_min;
  const shown = sorted.filter((type) => !zero(type));
  const hidden = sorted.filter(zero);
  const forecastRow = (type) => {
    const point = at(type);
    const details = [];
    if (point.expiring) details.push(`${point.expiring} ${pl(point.expiring, 'périme', 'périment')}` + (point.lost ? ` dont ${point.lost} à jeter` : ''));
    if (type.order) details.push(`commander ${type.order.quantity}${type.order.subtype_name ? ' × ' + type.order.subtype_name : ''} avant le ${fmtDate(type.order.before)}`);
    else if (!details.length) details.push(type.per_month ? `${nb(Math.round(type.per_month * 10) / 10, 'utilisé')} par mois` : 'rien à signaler');
    const kind = type.order && type.order.urgent ? 'bad' : type.below_min ? 'warn' : '';
    const isPicked = state.forecastType === type.type;
    // appui sur la ligne : graphe de ce type (re-appui : retour a tout le stock)
    return el('div', { class: 'stock-row forecast-row ' + kind + (isPicked ? ' picked' : ''), role: 'button',
      tabindex: '0', 'aria-pressed': isPicked ? 'true' : 'false', title: isPicked ? 'Revenir au graphe de tout le stock'
        : 'Afficher le graphe de ce type', onclick: () => pickForecastType(isPicked ? '' : type.type),
      onkeydown: (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        pickForecastType(isPicked ? '' : type.type);
      } },
      requirementRow(type.name + (type.unit ? ` (${type.unit})` : ''), point.stock, type.min_quantity),
      el('div', { class: 'sub hint' }, details.join(' · ')));
  };
  parts.push(...shown.map(forecastRow));
  zeroExpectedFold(parts, hidden, forecastRow);
}

const forecastName = (type) => type.name + (type.unit ? ` (${type.unit})` : '');

// Type du graphe des previsions ('' : tout le stock), puis retour en haut du graphe
function pickForecastType(type) {
  state.forecastType = type;
  renderStock();
  const picker = document.querySelector('.forecast-pick');
  if (picker && type) picker.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// Choix du graphe : tout le stock ou un type (par nom) ; bouton « ← Tout le stock » quand un type est choisi
function forecastPicker(types, picked) {
  const sorted = [...types].sort((a, b) => forecastName(a).localeCompare(forecastName(b), 'fr', { sensitivity: 'base' }));
  const select = el('select', { 'aria-label': 'Graphe', onchange: (event) => pickForecastType(event.target.value) },
    el('option', { value: '', selected: picked ? null : '' }, `Tout le stock (${nb(types.length, 'type')})`),
    ...sorted.map((type) => el('option', { value: type.type, selected: picked === type ? '' : null }, forecastName(type))));
  return el('div', { class: 'forecast-pick' },
    el('label', {}, 'Graphe : ', select),
    picked ? el('button', { type: 'button', class: 'secondary', onclick: () => pickForecastType('') }, '← Tout le stock')
      : el('p', { class: 'hint' }, 'Choisissez un type ou touchez sa ligne plus bas pour son graphe.'));
}

// En-tete du graphe d'un type : consommation, commande a passer, perimes aujourd'hui (comme le detail du poste)
function forecastTypeHead(type) {
  const head = [el('p', { class: 'hint forecast-type-sub' }, `${forecastName(type)} · `
    + (type.per_month ? `${rateText(type.per_month)} ${pl(type.per_month, 'utilisé', 'utilisés')} par mois` : 'pas de consommation mesurée')
    + (type.unconfirmed ? ` · ${type.unconfirmed} non ${pl(type.unconfirmed, 'confirmé', 'confirmés')} (manqués à la dernière vérif)` : ''))];
  const order = type.order;
  if (order) {
    head.push(el('p', { class: order.urgent ? 'help-bad' : 'warn-text' }, `Commander ${order.quantity}`
      + `${order.subtype_name ? ' × ' + order.subtype_name : ''} avant le ${fmtDate(order.before)}`
      + (order.below_min ? ` (sous le minimum le ${fmtDate(order.below_min)})` : '')));
  }
  if (type.expired_now) {
    head.push(el('p', { class: 'help-bad' }, `${nb(type.expired_now, 'périmé')} aujourd'hui (stock et lots)`));
  }
  return head;
}

// Stock prevu d'un type mois par mois (le meme que « Stock projeté » au poste) : avec la consommation, sans (items
// encore valides a la date) et le minimum ; trait gris a l'horizon choisi
function forecastStockChart(type, months) {
  const points = type.points || [];
  const n = points.length;
  const W = 320, H = 130, left = 26, right = 8, top0 = 8, bottom = 16;
  const plot = H - top0 - bottom;
  const top = Math.max(1, type.min_quantity, ...points.map((p) => Math.max(p.stock, p.stock_static))) * 1.1;
  const step = (W - left - right) / Math.max(1, n - 1);
  const X = (i) => left + i * step;
  const Y = (v) => top0 + plot - (v / top) * plot;
  const svg = svgNode('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart order-chart', role: 'img',
    'aria-label': `Stock prévu de ${forecastName(type)}` });
  for (const v of [0, Math.round(top / 2), Math.floor(top)]) {
    svg.append(svgNode('line', { x1: left, x2: W - right, y1: Y(v), y2: Y(v), class: 'grid' }));
    svg.append(svgNode('text', { x: left - 4, y: Y(v) + 3, 'text-anchor': 'end' }, v));
  }
  const at = Math.min(months, n - 1);
  if (at > 0) svg.append(svgNode('line', { x1: X(at), x2: X(at), y1: top0, y2: top0 + plot, class: 'o-horizon' }));
  if (type.min_quantity > 0) {
    svg.append(svgNode('line', { x1: left, x2: W - right, y1: Y(type.min_quantity), y2: Y(type.min_quantity), class: 'o-min' }));
  }
  const path = (key, cls) => svg.append(svgNode('polyline', { class: cls,
    points: points.map((p, i) => `${X(i).toFixed(1)},${Y(p[key]).toFixed(1)}`).join(' ') }));
  path('stock_static', 'o-static');
  path('stock', 'o-stock');
  const unit = type.unit ? ' ' + type.unit : '';
  points.forEach((p, i) => {
    const date = parseDate(p.date);
    svg.append(svgNode('circle', { cx: X(i), cy: Y(p.stock), r: 2.2, class: 'o-dot' }));
    svg.append(svgNode('text', { x: X(i), y: H - 3, 'text-anchor': i ? (i === n - 1 ? 'end' : 'middle') : 'start' },
      i === 0 ? 'auj.' : date ? MONTHS[date.getMonth()] : ''));
    const text = `${i === 0 ? 'Aujourd\'hui' : 'Au ' + fmtDate(p.date)} : stock ${p.stock}${unit}`
      + (p.stock_static !== p.stock ? ` (${p.stock_static} encore valides sans consommation)` : '')
      + (type.min_quantity > 0 ? `, minimum ${type.min_quantity}` : '')
      + (p.expiring ? ` · ${p.expiring} ${pl(p.expiring, 'périme', 'périment')} d'ici là` + (p.lost ? ` dont ${p.lost} à jeter` : '') : '');
    const hit = svgNode('rect', { x: X(i) - step / 2, y: 0, width: step, height: H, class: 'hit' });
    hit.append(svgNode('title', {}, text));
    const show = () => {
      detail.textContent = text;
      svg.querySelectorAll('.hit.active').forEach((node) => node.classList.remove('active'));
      hit.classList.add('active');
    };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('click', show);
    svg.insertBefore(hit, svg.firstChild);
  });
  const detail = el('p', { class: 'hint chart-detail' }, 'Survolez ou touchez un mois pour le détail.');
  const legend = [['o-stock', 'stock prévu'], ['o-static', 'sans consommation']];
  if (type.min_quantity > 0) legend.push(['o-min', 'minimum']);
  return el('figure', { class: 'chart-box' }, svg,
    el('figcaption', { class: 'legend' }, ...legend.map(([cls, label]) => el('span', {}, el('i', { class: 'l ' + cls }), label))),
    detail);
}

// Echanges a faire (page à part de la Gestion de la TECH) : ce qui perimerait sans servir la ou c'est
function renderTransfers(parts) {
  const forecast = state.forecast;
  if (!forecast) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'stock' ? 'Chargement…' : 'Prévisions indisponibles.'));
    return;
  }
  const transfers = forecast.transfers || [];
  parts.push(el('p', { class: 'hint' }, 'Items qui périmeraient sans servir là où ils sont. On les met là où ils '
    + 'seront utilisés avant leur date, et on reprend au même endroit un plus récent pour garder le lot complet. Les '
    + 'déplacements se font comme d\'habitude (vérif, scan, « Ajouter ») ; un échange fait disparaît de la liste.'));
  if (!transfers.length) {
    parts.push(el('div', { class: 'banner ok' }, '✔ Aucun échange à faire.'));
    return;
  }
  for (const group of transfers) {
    const when = (group.source.sealed ? 'scellé, ouvrir avant le ' : 'à faire avant le ') + fmtDate(group.before);
    const lot = group.source.id;
    parts.push(el('div', { class: 'stock-row ' + (group.source.sealed ? 'bad' : 'warn') },
      el('div', { class: 'row-head' }, el(lot ? 'button' : 'b', { type: lot ? 'button' : null,
        class: lot ? 'text-link transfer-place' : null, onclick: lot ? () => openFiche('lot', lot) : null },
      group.source.path, lot ? ' ›' : ''), el('span', { class: 'hint' }, when)),
      ...group.moves.map((move) => el('div', { class: 'transfer-move' },
        // chaque geste avec sa recherche a la camera (search.js) : sortir les bons items, reprendre les bons
        el('ol', {}, ...(move.steps || []).map((step, index) => el('li', {}, step,
          index < 2 && ((index ? move.back : move.take) || []).length
            ? el('div', {}, searchButton(index ? 'Trouver ceux à reprendre' : 'Trouver ceux à sortir',
              () => searchTransfer(group, move, index === 1))) : ''))),
        el('div', { class: 'sub hint' }, move.reason || '')))));
  }
}

// Liste de taches de la gestion, par priorite : signalements, lots a sceller, lots invalides, vérifs recommandees,
// revisions, rappels, vérifs du stock, commandes et deplacements, puis les taches de temps en temps. Le seul endroit
// qui resume tout ce qu'il y a a faire. Chaque tache est une action (titre), son pourquoi (detail) et son comment
// (how). Toucher une tache mene la ou elle se fait (fiche du lot ou de l'item, signalements, page des commandes, des
// minimums, des echanges) ou l'ouvre en grand avec son comment (rappels, stock sans rangement, choses du poste).
const TASK_PLACES = { users: 'Au poste : Administration › Utilisateurs', inventory: 'Au poste ou sur le web, voir ci-dessous',
  lot_admin: 'Au poste : fiche du lot (Lots, F2)',
  // commande cochee sur le web : fournisseur, quantite et prix se saisissent au poste seulement (Hippolyte 2026-12-06)
  complete_order: 'Pas sur le web : au poste seulement.' };

// Bouton principal de la tache en grand : son libelle, puis ce qu'il ouvre (la ou la tache se fait)
const TASK_GO = {
  lot: 'Ouvrir la fiche du lot', item: 'Ouvrir la fiche de l\'item', reports: 'Voir les signalements',
  depart: 'Ouvrir les départs', orders: 'Voir toutes les commandes', forecast: 'Ouvrir les prévisions',
  transfers: 'Ouvrir les échanges', minimums: 'Ouvrir les minimums', label_prints: 'Ouvrir les étiquettes à imprimer',
  count: 'Compter maintenant',
};

function openTask(row) {
  if (row.link === 'lot' && row.lot) openFiche('lot', row.lot);
  else if (row.link === 'item' && row.item) openFiche('item', row.item);
  else if (row.link === 'reports') showHome('reports');
  else if (row.link === 'depart') showHome('depart');
  else if (row.link === 'orders') openTech('orders');
  else if (row.link === 'forecast') openTech('forecast');
  else if (row.link === 'transfers') openTech('transfers');
  else if (row.link === 'minimums') openTech('minimums');
  else if (row.link === 'label_prints') openLabelPrints();
  else if (row.link === 'count' && row.type) openStockCount([row.type]);
  else openTaskDialog(row);
}

function taskGo(row) {
  if ((row.link === 'lot' && !row.lot) || (row.link === 'item' && !row.item) || (row.link === 'count' && !row.type)) return '';
  return TASK_GO[row.link] || '';
}

// Ecrans de la Gestion de la TECH a la place des popups (Hippolyte 2026-12-06 : « évite les pop ups, fais un nouvel
// écran ») : tache en grand, ajout/modification d'un rappel, « Pourquoi cette commande ? », « Pourquoi ce minimum ? ».
// Chaque ecran est une entree d'historique (#stock/detail, history.state.sub = son rang dans techScreens) : le retour
// du telephone et la fleche du haut ramenent a l'ecran d'avant. Le contenu est construit une fois (champs gardes si
// la page se redessine). depth : ecrans empiles depuis la page de la grille, pour y revenir d'un coup (techDone).
const techScreens = [];
const currentScreen = () => (state.homeView === 'screen' ? techScreens[(history.state || {}).sub] || null : null);

function openTechScreen(head, title, build, replace = false) {
  const prev = currentScreen();
  const screen = { head, title, build, nodes: null, depth: prev ? prev.depth + (replace ? 0 : 1) : 1 };
  techScreens.push(screen);
  const url = new URL('./#stock/' + TECH_VIEWS.screen.slug, document.baseURI).href;
  const entry = { inApp: true, sub: techScreens.length - 1 };
  if (state.homePage !== 'stock') showHome('stock', true);
  if (replace) history.replaceState(entry, '', url); else pushApp(url, entry);
  state.homeView = 'screen';
  renderStock();
  $('#home-pages').scrollTop = 0;
}

// retour a l'ecran d'avant (retour du navigateur, utils.js appBack) ; techDone : la tache est faite, retour a la page
// d'ou l'on est parti
const techBack = () => appBack(() => techUp(''));

// sans historique de l'appli (lien direct, page rechargee) : la page parente remplace l'entree courante
function techUp(view) {
  openTech(view, false);
  history.replaceState(null, '', new URL('./#' + techHash(), document.baseURI).href);
}
function techDone() {
  const screen = currentScreen();
  if (screen) history.go(-screen.depth);
}

function screenParts() {
  const screen = currentScreen();
  if (!screen) return null;
  if (!screen.nodes) screen.nodes = [el('h2', { class: 'tech-screen-title', tabindex: '-1' }, screen.title), ...screen.build()];
  return screen.nodes;
}

// Tache en grand, la meme pour toutes (« que ce soit un peu unifié ») : le titre, pourquoi (detail), comment
// (« À faire »), puis de quoi la faire d'ici : bouton vers l'endroit ou elle se fait, case « Commandé » et « Pourquoi
// cette commande ? », rappel (Fait / Modifier / Supprimer), rangements des perimes.
function openTaskDialog(row) {
  openTechScreen('Tâche', row.title, () => {
    const todo = row.todo;
    const actions = [];
    const go = taskGo(row);
    const ordered = row.type && row.quantity && row.link === 'orders';
    // bouton principal : aller la ou la tache se fait (une commande se coche ici : le lien reste secondaire)
    if (go) actions.push(el('button', { type: 'button', class: ordered ? 'secondary' : 'primary', onclick: () => openTask(row) }, go, ' ›'));
    if (row.explain) {
      actions.push(el('button', { type: 'button', class: 'secondary', onclick: () => openOrderExplain(row) },
        'Pourquoi cette commande ? ›'));
    }
    // bac a sable des lots active (outil de debug) : le web le desactive seulement, il se reactive au poste
    if (row.link === 'lot_sandbox') {
      actions.push(el('button', { type: 'button', class: 'primary', onclick: async () => { if (await lotSandboxOff()) techDone(); } },
        'Désactiver le debug'));
    }
    if (todo) {
      actions.push(el('button', { type: 'button', class: 'primary', onclick: async () => { if (await todoAction(todo, 'done')) techDone(); } },
        icon('check'), todo.every ? 'Fait (revient ensuite)' : 'Fait'),
      el('button', { type: 'button', class: 'secondary', onclick: () => openTodoForm(todo, true) }, icon('pencil'), 'Modifier'),
      el('button', { type: 'button', class: 'secondary', onclick: async () => {
        if (await confirmDialog('Supprimer le rappel ?', `« ${todo.title} » ne sera plus proposé.`, 'Supprimer', 'danger')
          && await todoAction(todo, 'delete')) techDone();
      } }, icon('trash'), 'Supprimer'));
    }
    const places = (row.places || []).map((place) => el(place.lot ? 'button' : 'div', {
      type: place.lot ? 'button' : null, class: 'task-card lvl-info', onclick: place.lot ? () => openFiche('lot', place.lot) : null },
    el('span', { class: 'task-text' }, el('b', { class: 'task-title' }, place.name),
      el('span', { class: 'task-sub' }, nb(place.count, 'item'))),
    place.lot ? el('span', { class: 'task-chevron', 'aria-hidden': 'true' }, '›') : ''));
    return [
      row.subtitle ? el('p', { class: 'task-screen-sub' }, row.subtitle) : '',
      row.detail ? el('p', {}, row.detail) : '',
      row.how ? el('div', { class: 'task-how' }, el('b', {}, 'À faire : '), row.how) : '',
      TASK_PLACES[row.link] && !places.length ? el('p', { class: 'hint' }, TASK_PLACES[row.link]) : '',
      places.length ? el('h3', { class: 'task-head' }, 'Où sont-ils ?') : '',
      places.length ? el('div', { class: 'task-list' }, ...places) : '',
      ordered ? orderCheck(row, techDone) : '',
      actions.length ? el('div', { class: 'dialog-stack task-actions' }, ...actions) : ''];
  });
}

// Une tache dans une liste : toujours la meme forme, titre (l'action), sous-titre d'une ligne, chevron ; la couleur
// dit l'urgence. Toucher ouvre la tache en grand.
function taskRow(row) {
  return el('button', { type: 'button', class: 'task-card lvl-' + (row.level || 'info'), onclick: () => openTaskDialog(row) },
    el('span', { class: 'task-text' }, el('b', { class: 'task-title' }, row.title),
      row.subtitle ? el('span', { class: 'task-sub' }, row.subtitle) : ''),
    el('span', { class: 'task-chevron', 'aria-hidden': 'true' }, '›'));
}

function renderTasks(parts) {
  const data = state.tasks;
  if (!data) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'stock' ? 'Chargement…' : 'Liste de tâches indisponible.'));
    return;
  }
  parts.push(el('p', { class: 'hint' }, 'Le plus important en premier. Touchez une tâche pour voir le détail et la faire.'));
  parts.push(el('button', { type: 'button', class: 'secondary todo-add', onclick: () => openTodoForm() }, icon('plus'),
    'Ajouter un rappel'));
  if (!data.count) parts.push(el('div', { class: 'banner ok' }, '✔ Rien à faire pour l\'instant.'));
  else data.categories.forEach((category) => {
    if (!category.count) return;
    parts.push(el('h3', { class: 'task-head', title: category.help || '' }, category.title));
    parts.push(el('div', { class: 'task-list' }, ...data.tasks.filter((row) => row.category === category.key).map(taskRow)));
  });
  const placed = data.orders_placed || [];
  if (placed.length) {
    parts.push(el('p', { class: 'hint' }, `${nb(placed.length, 'commande passée', 'commandes passées')} en attente de livraison : `,
      el('button', { type: 'button', class: 'text-link', onclick: () => openTech('orders') }, 'Commandes ›')));
  }
}

// Commande suggeree : case « Commandé » (quantite modifiable) pour enregistrer qu'elle est passee. La suggestion
// disparait tant que la commande n'est pas livree (receptions de ce type) ou decochee. Depuis « À venir », la liste
// des evenements est rechargee ensuite.
function orderCheck(row, after) {
  const quantity = el('input', { type: 'number', min: '1', step: '1', value: String(row.quantity), class: 'order-qty',
    'aria-label': 'Quantité commandée' });
  const box = el('input', { type: 'checkbox', class: 'order-box' });
  box.addEventListener('change', async () => {
    const count = parseInt(quantity.value, 10);
    if (!(count > 0)) { box.checked = false; toast('Quantité commandée ?', true); return; }
    box.disabled = true;
    try {
      state.tasks = await api('orders/', { user: badge(), type: row.type, quantity: count });
      toast(`Commande de ${count} × ${row.name || ''} enregistrée. Demandez au TECH de la compléter au poste `
        + '(fournisseur, quantité, prix).');
      if (after) after();
    } catch (e) {
      box.checked = false;
      toast('Commande : ' + e.message, true);
    } finally {
      box.disabled = false;
      renderStock();
    }
  });
  return el('label', { class: 'order-check' }, box, 'Commandé :', quantity);
}

// ---- « Pourquoi cette commande ? » : ce qui a provoque la recommandation et pourquoi elle serait une bonne idee.
// Phrases faites par le serveur (les memes au poste), graphe du stock prevu semaine par semaine (minimum en stock,
// stock avec la commande, items dans les lots et besoin des lots) et graphe de la consommation mois par mois.
const svgNode = (tag, attrs, text) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) node.setAttribute(key, value);
  if (text != null) node.textContent = text;
  return node;
};

function orderStockChart(x) {
  const points = x.points || [];
  const n = points.length;
  const W = 320, H = 150, left = 26, right = 6, top0 = 8, bottom = 16;
  const plot = H - top0 - bottom;
  const top = Math.max(1, x.min_quantity, x.lots_need, ...points.map((p) => Math.max(p.stock, p.with_order, p.lots)))
    * 1.1;
  const step = (W - left - right) / Math.max(1, n - 1);
  const X = (i) => left + i * step;
  const Y = (v) => top0 + plot - (v / top) * plot;
  const svg = svgNode('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart order-chart', role: 'img',
    'aria-label': 'Stock prévu semaine par semaine' });
  for (const v of [0, Math.round(top / 2), Math.floor(top)]) {
    svg.append(svgNode('line', { x1: left, x2: W - right, y1: Y(v), y2: Y(v), class: 'grid' }));
    svg.append(svgNode('text', { x: left - 4, y: Y(v) + 3, 'text-anchor': 'end' }, v));
  }
  // dates cles : commander avant, passage sous le minimum
  const dayIndex = (iso) => {
    const d = parseDate(iso), d0 = parseDate(points[0] && points[0].date);
    return d && d0 ? (d - d0) / (7 * 86400000) : null;
  };
  // « commander » a gauche de sa ligne, « sous le min. » a droite : lisibles meme quand les deux dates sont proches
  for (const [iso, cls, label, end] of [[x.before, 'o-before', 'commander', true], [x.below_min, 'o-below', 'sous le min.', false]]) {
    const i = dayIndex(iso);
    if (i == null || i < 0 || i > n - 1) continue;
    const atLeft = end && X(i) - left > 44;
    svg.append(svgNode('line', { x1: X(i), x2: X(i), y1: top0, y2: top0 + plot, class: cls }));
    svg.append(svgNode('text', { x: X(i) + (atLeft ? -2 : 2), y: top0 + (end && !atLeft ? 16 : 7),
      'text-anchor': atLeft ? 'end' : 'start', class: cls + '-text' }, label));
  }
  const hline = (v, cls) => { if (v > 0) svg.append(svgNode('line', { x1: left, x2: W - right, y1: Y(v), y2: Y(v), class: cls })); };
  hline(x.lots_need, 'o-need');
  hline(x.min_quantity, 'o-min');
  const path = (key, cls) => svg.append(svgNode('polyline', { class: cls,
    points: points.map((p, i) => `${X(i).toFixed(1)},${Y(p[key]).toFixed(1)}`).join(' ') }));
  if (x.lots_need || points.some((p) => p.lots)) path('lots', 'o-lots');
  path('with_order', 'o-with');
  path('stock', 'o-stock');
  // mois en abscisse : la premiere semaine de chaque mois
  let month = -1;
  points.forEach((p, i) => {
    const d = parseDate(p.date);
    if (d && d.getMonth() !== month) {
      month = d.getMonth();
      // mois en cours entame : pas d'etiquette si le mois suivant commence dans moins de 3 semaines
      const crowded = i === 0 && points.slice(1, 3).some((q) => { const e = parseDate(q.date); return e && e.getMonth() !== month; });
      if (i < n - 1 && !crowded) svg.append(svgNode('text', { x: X(i), y: H - 3, 'text-anchor': i ? 'middle' : 'start' }, MONTHS[month]));
    }
    const text = `Semaine du ${fmtDate(p.date)} : stock ${p.stock}${x.unit ? ' ' + x.unit : ''}`
      + (p.with_order !== p.stock ? `, ${p.with_order} avec la commande` : '')
      + (x.lots_need || p.lots ? ` · dans les lots ${p.lots}/${x.lots_need}` : '')
      + (p.lost ? ` · ${p.lost} périmé${p.lost > 1 ? 's' : ''} sans servir depuis aujourd'hui` : '');
    const hit = svgNode('rect', { x: X(i) - step / 2, y: 0, width: step, height: H, class: 'hit' });
    hit.append(svgNode('title', {}, text));
    const show = () => {
      detail.textContent = text;
      svg.querySelectorAll('.hit.active').forEach((node) => node.classList.remove('active'));
      hit.classList.add('active');
    };
    hit.addEventListener('pointerenter', show);
    hit.addEventListener('click', show);
    svg.insertBefore(hit, svg.firstChild);
  });
  const detail = el('p', { class: 'hint chart-detail' }, 'Survolez ou touchez une semaine pour le détail.');
  const legend = [['o-stock', 'stock prévu'], ['o-with', 'avec la commande'], ['o-min', 'minimum en stock']];
  if (x.lots_need || points.some((p) => p.lots)) legend.push(['o-lots', 'dans les lots'], ['o-need', 'besoin des lots']);
  return el('figure', { class: 'chart-box' }, svg,
    el('figcaption', { class: 'legend' }, ...legend.map(([cls, label]) => el('span', {}, el('i', { class: 'l ' + cls }), label))),
    detail);
}

const rateText = (value) => (value < 10 ? value.toFixed(1).replace(/\.0$/, '').replace('.', ',') : String(Math.round(value)));

function orderUseChart(x) {
  const months = x.monthly || [];
  const W = 320, H = 110, left = 26, bottom = 16, top0 = 6, plot = H - top0 - bottom;
  const top = Math.max(1, x.per_month, ...months.map((m) => m.used + m.discarded)) * 1.15;
  const step = (W - left) / Math.max(1, months.length);
  const Y = (v) => top0 + plot - (v / top) * plot;
  const svg = svgNode('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart order-chart', role: 'img',
    'aria-label': 'Consommation par mois' });
  for (const v of [0, Math.round(top / 2)]) {
    svg.append(svgNode('line', { x1: left, x2: W, y1: Y(v), y2: Y(v), class: 'grid' }));
    svg.append(svgNode('text', { x: left - 4, y: Y(v) + 3, 'text-anchor': 'end' }, v));
  }
  months.forEach((m, i) => {
    const bx = left + i * step + step * 0.2, w = step * 0.6;
    if (m.used) svg.append(svgNode('rect', { x: bx, y: Y(m.used), width: w, height: Y(0) - Y(m.used), class: 's-stock' }));
    if (m.discarded) {
      svg.append(svgNode('rect', { x: bx, y: Y(m.used + m.discarded), width: w, height: Y(0) - Y(m.discarded),
        class: 's-lost' }));
    }
    const d = parseDate(m.start);
    svg.append(svgNode('text', { x: bx + w / 2, y: H - 3, 'text-anchor': 'middle' }, d ? MONTHS[d.getMonth()] : ''));
    if (m.used || m.discarded) {
      svg.append(svgNode('text', { x: bx + w / 2, y: Y(m.used + m.discarded) - 2, 'text-anchor': 'middle' },
        m.used + m.discarded));
    }
  });
  if (x.per_month > 0) svg.append(svgNode('line', { x1: left, x2: W, y1: Y(x.per_month), y2: Y(x.per_month), class: 'o-rate' }));
  return el('figure', { class: 'chart-box' }, svg,
    el('figcaption', { class: 'legend' },
      el('span', {}, el('i', { class: 's-stock' }), 'utilisés'),
      el('span', {}, el('i', { class: 's-lost' }), 'jetés périmés'),
      el('span', {}, el('i', { class: 'l o-rate' }), `consommation estimée (${rateText(x.per_month)}/mois)`)));
}

function openOrderExplain(row) {
  const x = row.explain;
  if (!x) { openTaskDialog(row); return; }
  const when = x.urgent ? 'dès que possible' : `avant le ${fmtDate(x.before)}`;
  openTechScreen('Commande', 'Pourquoi cette commande ?', () => [
    el('p', { class: 'order-explain-title' }, el('b', {}, `Commander ${x.quantity} × ${x.ordered_name}`), ` ${when}`),
    el('p', {}, el('span', { class: 'tag ' + (x.trigger === 'below' ? 'red' : x.trigger === 'expiry' ? 'orange' : 'violet') },
      x.trigger_label)),
    el('ul', { class: 'order-why' }, ...x.why.map((line) => el('li', {}, line))),
    el('h3', {}, 'Stock prévu'),
    orderStockChart(x),
    el('h3', {}, 'Consommation par mois'),
    orderUseChart(x),
    el('p', { class: 'hint' }, x.quantity_text),
    ...(x.size_why || []).map((line) => el('p', { class: 'hint' }, line)),
    el('div', { class: 'order-explain-actions' },
      orderCheck(row, () => { techDone(); loadEvents(); }),
      el('button', { type: 'button', class: 'text-link', onclick: () => openTech('forecast') }, 'Toutes les prévisions ›'))]);
}

// Minimums en stock recommandes d'apres la consommation (serveur : min_advice.py, phrases comprises) : a relever
// (risque de rupture) et a baisser d'abord, les adaptes et les recommandations ignorees replies. Sur le web aussi
// (Hippolyte, 2026-12-05) : « Mettre à N » applique la valeur recommandee, « Autre valeur » en fixe une, « Ignorer la
// valeur recommandée » la retire des taches (une hausse revient si elle monte encore, une baisse seulement changee en
// hausse). « Pourquoi ? » detaille chaque raison.
const MIN_STATUS = { low: { tag: 'red', label: 'À relever' }, high: { tag: 'orange', label: 'À baisser' },
  ok: { tag: 'green', label: 'Adapté' }, ignored: { tag: 'gray', label: 'Ignoré' } };

async function minAction(x, action, value = null) {
  try {
    const advice = await api('min-advice/', { user: badge(), type: x.type, action, value });
    if (state.forecast) state.forecast.min_advice = advice;
    toast(action === 'ignore' ? `${x.name} : recommandation ignorée, le minimum reste ${x.current}.`
      : action === 'unignore' ? `${x.name} : recommandation de nouveau proposée.`
        : `${x.name} : minimum en stock mis à ${action === 'apply' ? x.recommended : value}${x.unit ? ' ' + x.unit : ''}.`);
    feedback.good();
    loadTasks();
    return true;
  } catch (e) {
    toast('Minimum : ' + e.message, true);
    return false;
  } finally {
    renderStock();
  }
}

async function minSetOther(x) {
  const text = await promptDialog({ title: `Minimum en stock de ${x.name}`, text: `Actuel ${x.current}, recommandé ${x.recommended}.`,
    value: String(x.current), ok: 'Enregistrer', maxlength: 7 });
  if (text == null) return false;
  const value = parseInt(text, 10);
  if (!(value >= 0)) { toast('Nombre invalide.', true); return false; }
  return minAction(x, 'set', value);
}

function minButtons(x, after = null) {
  const unit = x.unit ? ' ' + x.unit : '';
  const done = (ok) => { if (ok && after) after(); };
  const buttons = [];
  if (x.status === 'ignored') {
    buttons.push(el('button', { type: 'button', class: 'secondary', onclick: async () => done(await minAction(x, 'unignore')) },
      'Ne plus ignorer'));
  } else if (x.recommended !== x.current) {
    buttons.push(el('button', { type: 'button', class: 'primary', onclick: async () => done(await minAction(x, 'apply')) },
      `Mettre à ${x.recommended}${unit}`));
  }
  if (x.direction && x.status !== 'ignored') {
    buttons.push(el('button', { type: 'button', class: 'secondary', onclick: async () => done(await minAction(x, 'ignore')) },
      'Ignorer la valeur recommandée'));
  }
  buttons.push(el('button', { type: 'button', class: 'text-link', onclick: async () => done(await minSetOther(x)) }, 'Autre valeur'));
  return el('div', { class: 'event-actions' }, ...buttons);
}

function renderMinimums(parts) {
  const advice = state.forecast && state.forecast.min_advice;
  if (!advice || !advice.types) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'stock' ? 'Chargement…' : 'Minimums indisponibles.'));
    return;
  }
  parts.push(el('p', { class: 'hint' }, 'Le minimum en stock qui évite de tomber en rade avant la livraison, avec '
    + `une marge de secours (consommation mesurée sur ${nb(advice.weeks, 'semaine')}). Une commande est recommandée `
    + 'quand le stock va passer dessous. Touchez « Pourquoi ? » pour les raisons de chaque valeur.'));
  const rows = advice.types.filter((row) => row.status !== 'none');
  const rank = { low: 0, high: 1, ok: 2, ignored: 3 };
  rows.sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
  const row = (x) => {
    const unit = x.unit ? ' ' + x.unit : '';
    const status = MIN_STATUS[x.status] || MIN_STATUS.ok;
    return el('div', { class: 'stock-row min-row' + (x.status === 'low' ? ' warn' : '') },
      el('div', { class: 'row-head' }, el('b', {}, x.action || x.name),
        el('span', { class: 'tag ' + status.tag }, status.label)),
      x.action ? el('div', { class: 'sub' }, x.name) : '',
      el('div', { class: 'sub' }, `Minimum actuel ${x.current}${unit} · recommandé `, el('b', {}, `${x.recommended}${unit}`)),
      el('div', { class: 'sub hint' }, x.advice || x.summary, ' ',
        el('button', { type: 'button', class: 'text-link', onclick: () => openMinExplain(x) }, 'Pourquoi ? ›')),
      x.status === 'ok' ? '' : minButtons(x));
  };
  const todo = rows.filter((x) => x.status === 'low' || x.status === 'high');
  if (!todo.length) parts.push(el('div', { class: 'banner ok' }, '✔ Tous les minimums sont adaptés à la consommation.'));
  parts.push(...todo.map(row));
  for (const [status, label, key] of [['ok', 'Minimums adaptés', 'minOkOpen'], ['ignored', 'Recommandations ignorées', 'minIgnoredOpen']]) {
    const list = rows.filter((x) => x.status === status);
    if (!list.length) continue;
    const open = !!state[key];
    parts.push(el('button', { type: 'button', class: 'upcoming-toggle', 'aria-expanded': open ? 'true' : 'false',
      onclick: () => { state[key] = !open; renderStock(); } },
    el('span', { class: 'fold-box' }, open ? '−' : '+'), `${label} (${list.length})`));
    if (open) parts.push(...list.map(row));
  }
}

function openMinExplain(x) {
  const unit = x.unit ? ' ' + x.unit : '';
  openTechScreen('Minimum', 'Pourquoi ce minimum ?', () => [
    el('p', { class: 'order-explain-title' }, el('b', {}, `${x.name} : ${x.recommended}${unit} recommandé`),
      ` (actuel ${x.current}${unit})`),
    x.advice ? el('p', {}, x.advice) : '',
    el('ul', { class: 'order-why min-why' }, ...x.reasons.map((reason) => el('li', { class: reason.decides ? '' : 'hint' },
      el('b', {}, `${reason.label} : ${String(reason.value).replace('.', ',')}${unit}. `), reason.text))),
    el('p', { class: 'hint' }, x.reasons.some((reason) => reason.key === 'refill' && reason.decides)
      ? 'Ici, c\'est le lot à refaire qui décide : la consommation demanderait moins.'
      : 'Minimum = retard de livraison + aléas + marge de secours (3 mois de consommation), jamais moins que de quoi refaire le lot qui en contient le plus.'),
    minButtons(x, techDone)]);
}

// Page Commandes : commandes a passer (taches), prochaines commandes prevues (a venir), commandes passees en attente
// de livraison
function renderOrders(parts) {
  const data = state.tasks;
  if (!data) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'stock' ? 'Chargement…' : 'Commandes indisponibles.'));
    return;
  }
  parts.push(el('p', { class: 'hint' }, 'Commandes à passer pour ne pas tomber sous le minimum, d\'après les prévisions. '
    + 'Cochez « Commandé » une fois passée : elle attend sa livraison et se clôt toute seule à la réception.'));
  const rows = data.tasks.filter((row) => row.link === 'orders');
  parts.push(el('h3', {}, rows.length ? `À passer dans les 30 jours (${rows.length})` : 'À passer dans les 30 jours'));
  if (!rows.length) parts.push(el('div', { class: 'banner ok' }, '✔ Aucune commande à passer.'));
  if (rows.length) parts.push(el('div', { class: 'task-list' }, ...rows.map(taskRow)));
  // cases « Commandé » cochees : le TECH les complete au poste (fournisseur, quantite, prix), pas faisable ici
  const incomplete = data.tasks.filter((row) => row.link === 'complete_order');
  if (incomplete.length) {
    parts.push(el('h3', {}, `À compléter au poste (${incomplete.length})`));
    parts.push(el('p', { class: 'hint' }, 'Fournisseur, quantité commandée et prix se saisissent au poste : demandez au TECH.'));
    parts.push(el('div', { class: 'task-list' }, ...incomplete.map(taskRow)));
  }
  const types = new Set(rows.map((row) => row.type));
  const later = ((state.events && state.events.events) || []).filter((row) => row.kind === 'order' && !types.has(row.type));
  if (later.length) {
    parts.push(el('h3', {}, `Ensuite (${later.length})`));
    parts.push(...later.map(eventCard));
  }
  const placed = data.orders_placed || [];
  parts.push(el('h3', {}, placed.length ? `Passées, en attente de livraison (${placed.length})` : 'Passées, en attente de livraison'));
  if (!placed.length) parts.push(el('p', { class: 'hint' }, 'Aucune commande en attente.'));
  renderPlacedOrders(parts, placed);
  parts.push(el('p', { class: 'hint' }, 'Commandes fournisseurs (prix, réception groupée) : au poste, menu Réception.'));
}

// Commandes passees en attente de livraison : sous les commandes, hors du compte des taches (sauf en retard).
function renderPlacedOrders(parts, placed) {
  if (!placed.length) return;
  for (const order of placed) {
    const got = order.received ? ` · reçu ${order.received}/${order.quantity}` : '';
    const uncheck = el('input', { type: 'checkbox', class: 'order-box', checked: true,
      title: 'Décocher : la commande ne viendra pas, ou erreur' });
    uncheck.checked = true;
    uncheck.addEventListener('change', async () => {
      if (!await confirmDialog('Décocher la commande ?', `${order.quantity} × ${order.name} : la suggestion de `
        + 'commande reviendra si elle tient toujours.', 'Décocher')) { uncheck.checked = true; return; }
      try {
        state.tasks = await api(`orders/${order.id}/cancel/`, { user: badge() });
      } catch (e) {
        toast('Commande : ' + e.message, true);
      } finally {
        renderStock();
      }
    });
    parts.push(el('div', { class: 'task-row stock-row placed-row' + (order.late ? ' warn' : '') },
      el('label', { class: 'order-check' }, uncheck, el('b', {}, `${order.quantity} × ${order.name}`)),
      el('div', { class: 'sub hint' }, `commandé ${order.days ? `il y a ${nb(order.days, 'jour')}` : 'aujourd\'hui'}`
        + (order.placed_by ? ` par ${order.placed_by}` : '') + got
        + (order.incomplete ? ' · à compléter au poste' : ' · se clôt toute seule à la réception'))));
  }
}

// Évènements à venir : partie à part des tâches (péremptions, révisions, désinfections, listes prévues, étiquettes
// clés et badges qui expirent), dans l'ordre des dates, le retard en tête. Une carte par évènement, la date en grand
// à gauche, un titre par mois. Révisions et désinfections : « Réviser » / « Désinfecter » et « Saisir la date » (cycle
// recalé à la main) directement depuis la carte.
const EVENT_HORIZONS = [{ days: 30, label: '30 jours' }, { days: 90, label: '3 mois' }, { days: 365, label: '1 an' }];
const EVENT_TAGS = { revision: 'blue', disinfection: 'teal', expiry: 'orange', list: 'navy', lot_key: 'gray', badge: 'gray',
  order: 'violet', storage_verif: 'navy', count: 'navy', todo: 'green' };

async function loadEvents() {
  if (!canSeeStock()) return;
  try {
    state.events = await api('events/summary/', { user: badge(), days: state.eventsDays || 90 });
  } catch (e) {
    toast('À venir : ' + e.message, true);
  } finally {
    renderStock();
  }
}

function openEvent(row) {
  if (row.kind === 'order') openOrderExplain(row);
  else if (row.todo) openTodoForm(row.todo);
  else if (row.link === 'item' && row.item) openFiche('item', row.item);
  else if (row.link === 'lot' && row.lot) openFiche('lot', row.lot);
  else openTask(row);
}

function eventCard(row) {
  const date = parseDate(row.date);
  const clickable = row.kind === 'order' || (row.link === 'count' && !!row.type)
    || (['lot', 'item', 'depart', 'stock'].includes(row.link) && (row.link !== 'lot' || row.lot));
  const m = row.maintenance || row.lot_maintenance; // entretien d'un item, ou du lot lui-meme
  const pseudo = !m ? null : row.lot_maintenance ? lotPseudoItem(m)
    : { iid: m.iid, type_name: m.type_name, status: 'active', maintenance: [m] };
  const body = el(clickable ? 'button' : 'div', { type: clickable ? 'button' : null, class: 'event-main',
    onclick: clickable ? () => openEvent(row) : null },
  el('div', { class: 'event-top' }, el('span', { class: 'tag ' + (EVENT_TAGS[row.kind] || 'gray') }, row.kind_label),
    el('span', { class: 'event-when' }, row.when), clickable ? el('span', { class: 'hint' }, '›') : ''),
  el('b', { class: 'event-title' }, row.title),
  row.iid && showIds() ? el('div', { class: 'sub hint' }, row.iid) : '',
  row.detail ? el('div', { class: 'sub' }, row.detail) : '',
  TASK_PLACES[row.link] ? el('div', { class: 'sub hint' }, TASK_PLACES[row.link]) : '');
  const todo = row.todo;
  return el('div', { class: 'event-card ' + row.level },
    el('div', { class: 'event-date' }, row.late
      ? [el('span', { class: 'event-day' }, '!'), el('span', { class: 'event-month' }, 'retard')]
      : [row.date_label ? el('span', { class: 'event-date-label' }, row.date_label) : '',
        el('span', { class: 'event-day' }, date ? String(date.getDate()) : '?'),
        el('span', { class: 'event-month' }, date ? MONTHS[date.getMonth()] : '')]),
    el('div', { class: 'event-content' }, body,
      m ? el('div', { class: 'event-actions' },
        el('button', { type: 'button', class: 'primary', onclick: () => openRevision(pseudo, m.kind) },
          icon(MAINTENANCE_ICONS[m.kind] || 'wrench'), m.verb),
        el('button', { type: 'button', class: 'text-link', onclick: () => openMaintenanceDate(pseudo, m.kind) },
          'Saisir la date')) : '',
      row.kind === 'order' ? el('div', { class: 'event-actions' },
        el('button', { type: 'button', class: 'secondary', onclick: () => openOrderExplain(row) }, 'Pourquoi ?'),
        orderCheck(row, loadEvents)) : '',
      todo ? el('div', { class: 'event-actions' },
        el('button', { type: 'button', class: 'primary', onclick: () => todoAction(todo, 'done') }, icon('check'), 'Fait'),
        el('button', { type: 'button', class: 'text-link', onclick: () => openTodoForm(todo) }, 'Modifier')) : ''));
}

// ---- Rappels du TECH (Hippolyte, 2026-12-05 : « le contrôle des extincteurs ») : ajoutés à la main, datés ou non,
// une seule fois ou tous les N mois. Sans date : une tâche tout de suite ; daté : une carte « À venir », puis une
// tâche 30 jours avant.
const TODO_EVERY = [[0, 'Une seule fois'], [1, 'Tous les mois'], [3, 'Tous les 3 mois'], [6, 'Tous les 6 mois'],
  [12, 'Tous les ans'], [24, 'Tous les 2 ans'], [36, 'Tous les 3 ans'], [60, 'Tous les 5 ans']];

// Tache « Désactiver le debug des étiquettes » : desactivation seulement (journal du serveur), jamais de reactivation
// depuis le web
async function lotSandboxOff() {
  try {
    const body = await api('debug/lot-sandbox/off/', { user: badge() });
    state.tasks = body.tasks;
    state.lotSandbox = false;
    toast('Debug des étiquettes désactivé. Il se réactive au poste seulement.');
    feedback.good();
    return true;
  } catch (e) {
    toast('Bac à sable : ' + e.message, true);
    return false;
  } finally {
    renderStock();
  }
}

async function todoAction(todo, action, fields = null) {
  try {
    const body = await api(`todos/${todo.id}/${action}/`, { user: badge(), ...(fields || {}) });
    state.tasks = body.tasks;
    toast(action === 'done' ? (todo.every ? `« ${todo.title} » fait : il revient à la prochaine échéance.` : `« ${todo.title} » fait.`)
      : action === 'delete' ? 'Rappel supprimé.' : 'Rappel modifié.');
    feedback.good();
    loadEvents();
    return true;
  } catch (e) {
    toast('Rappel : ' + e.message, true);
    return false;
  } finally {
    renderStock();
  }
}

// replace : depuis la tache en grand (Modifier), l'ecran du formulaire prend sa place
function openTodoForm(todo = null, replace = false) {
  openTechScreen('Rappel', todo ? 'Modifier le rappel' : 'Ajouter un rappel', () => todoFormParts(todo), replace);
  const input = $('.todo-fields input');
  if (input && !todo) input.focus();
}

function todoFormParts(todo) {
  const title = el('input', { type: 'text', maxlength: '120', placeholder: 'Ex : contrôle des extincteurs', value: todo ? todo.title : '' });
  const detail = el('textarea', { rows: '3', maxlength: '2000', placeholder: 'Précisions (facultatif) : qui appeler, où…' });
  detail.value = todo ? todo.detail : '';
  const due = el('input', { type: 'date', value: todo && todo.due ? todo.due.slice(0, 10) : '' });
  const every = el('select', {}, ...TODO_EVERY.map(([months, label]) => el('option', { value: String(months) }, label)));
  every.value = String(todo ? todo.every_months : 0);
  const error = el('p', { class: 'pin-error' });
  const submit = async (event) => {
    event.preventDefault();
    error.textContent = '';
    const fields = { title: title.value.trim(), detail: detail.value.trim(), due: due.value || null,
      every_months: parseInt(every.value, 10) || 0 };
    if (!fields.title) { error.textContent = 'Écrivez ce qu\'il y a à faire.'; return; }
    if (fields.every_months && !fields.due) { error.textContent = 'Un rappel qui revient a besoin d\'une date : la prochaine fois.'; return; }
    try {
      if (todo) {
        if (!await todoAction(todo, 'edit', fields)) return;
      } else {
        const body = await api('todos/', { user: badge(), ...fields });
        state.tasks = body.tasks;
        toast(fields.due ? `Rappel ajouté : il apparaît dans À venir, puis dans À faire 30 jours avant.` : 'Rappel ajouté à À faire.');
        feedback.good();
        loadEvents();
      }
      techDone();
    } catch (e) {
      error.textContent = e.message;
    } finally {
      renderStock();
    }
  };
  const form = el('form', { class: 'todo-fields' },
    el('label', {}, 'À faire', title),
    el('label', {}, 'Précisions', detail),
    el('label', {}, 'Pour le (facultatif)', due),
    el('label', {}, 'Revient', every),
    el('p', { class: 'hint' }, 'Sans date : dans À faire tout de suite. Daté : dans À venir, puis dans À faire 30 jours avant.'),
    error,
    el('div', { class: 'dialog-stack' }, el('button', { type: 'submit', class: 'primary' }, todo ? 'Enregistrer' : 'Ajouter le rappel'),
      el('button', { type: 'button', class: 'secondary', onclick: techBack }, 'Annuler')));
  form.addEventListener('submit', submit);
  return [form];
}

function renderEvents(parts) {
  const data = state.events;
  parts.push(el('p', { class: 'hint' }, 'Ce qui arrive, dans l\'ordre des dates : ce ne sont pas encore des tâches. '
    + 'Révisions et désinfections se font ou se recalent directement depuis leur carte.'));
  parts.push(el('button', { type: 'button', class: 'secondary todo-add', onclick: () => openTodoForm() }, icon('plus'),
    'Ajouter un rappel'));
  const days = state.eventsDays || 90;
  parts.push(el('div', { class: 'segmented event-horizon', role: 'group', 'aria-label': 'Horizon' },
    ...EVENT_HORIZONS.map((h) => el('button', { type: 'button', class: h.days === days ? 'active' : '',
      onclick: () => { state.eventsDays = h.days; loadEvents(); } }, h.label))));
  if (!data) {
    parts.push(el('p', { class: 'hint' }, state.loading === 'stock' ? 'Chargement…' : 'Évènements indisponibles.'));
    return;
  }
  const filter = state.eventsKind || '';
  if (data.kinds.length > 1) {
    parts.push(el('div', { class: 'event-filters' },
      el('button', { type: 'button', class: filter ? '' : 'active', onclick: () => { state.eventsKind = ''; renderStock(); } },
        `Tout (${data.count})`),
      ...data.kinds.map((kind) => el('button', { type: 'button', class: filter === kind.key ? 'active' : '',
        onclick: () => { state.eventsKind = kind.key; renderStock(); } }, `${kind.label} (${kind.count})`))));
  }
  const rows = data.events.filter((row) => !filter || row.kind === filter);
  const groups = (data.groups || []).filter((group) => !filter || group.kind === filter);
  if (!rows.length && !groups.length) {
    parts.push(el('div', { class: 'banner ok' }, `✔ Rien de prévu dans les ${EVENT_HORIZONS.find((h) => h.days === data.days)?.label || data.days + ' jours'}.`));
    return;
  }
  let section = null;
  for (const row of rows) {
    const date = parseDate(row.date);
    const key = row.late ? 'late' : date ? `${date.getFullYear()}-${date.getMonth()}` : '';
    if (key !== section) {
      section = key;
      parts.push(el('h3', { class: 'event-month-head' + (row.late ? ' late' : '') }, row.late ? 'En retard'
        : date ? cap(date.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })) : ''));
    }
    parts.push(eventCard(row));
  }
  groups.forEach((group, index) => eventGroup(parts, group, index === 0));
}

// Groupes replies a la fin des evenements : peremptions par mois (« Péremptions de décembre : 34 », trop nombreuses
// pour une carte chacune). Deplie : liste compacte, triee par lot,
// puis type, puis date, un intertitre par lot (cliquable : fiche du lot).
function eventGroup(parts, group, first) {
  state.eventGroupsOpen = state.eventGroupsOpen || {};
  const open = !!state.eventGroupsOpen[group.key];
  parts.push(el('button', { type: 'button', class: 'upcoming-toggle event-group-toggle' + (first ? '' : ' next')
    + (group.level === 'info' ? '' : ' ' + group.level), 'aria-expanded': open ? 'true' : 'false',
  onclick: () => { state.eventGroupsOpen[group.key] = !open; renderStock(); } },
  el('span', { class: 'fold-box' }, open ? '−' : '+'), `${group.title} : ${group.count}`));
  if (!open) return;
  // ordre chronologique : la date en tete de ligne, le lot (ou le stock) au bout, cliquable vers la fiche du lot
  const list = el('div', { class: 'event-group' });
  for (const row of group.rows) {
    const lot = row.lot;
    list.append(el('div', { class: 'event-group-row' + (row.level === 'info' ? '' : ' ' + row.level) },
      el('span', { class: 'event-group-when' }, row.when), el('span', { class: 'event-group-text' }, row.text),
      el(lot ? 'button' : 'span', { type: lot ? 'button' : null, class: 'event-group-place',
        onclick: lot ? () => openFiche('lot', lot) : null }, row.section || '', lot ? el('span', { class: 'hint' }, ' ›') : '')));
  }
  parts.push(list);
}

// ---- Gestion de la TECH : une grille de mini-applis (Hippolyte, 2026-12-05 : « on ne s'en sort plus avec les 4
// pauvres onglets »). Chaque sujet a sa page (#stock/<page>) : À faire (le seul résumé de tout ce qu'il y a à faire),
// À venir, Commandes, État des stocks, Prévisions, Minimums, Échanges, puis des raccourcis (étiquettes, tableau de
// bord, cartes des secouristes, notifications). Le debug des codes reste caché : 5 appuis sur le titre d'État des
// stocks.
const TECH_VIEWS = {
  tasks: { slug: 'a-faire', title: 'À faire', icon: '📝' },
  events: { slug: 'a-venir', title: 'À venir', icon: '📅' },
  orders: { slug: 'commandes', title: 'Commandes', icon: '🛒' },
  stock: { slug: 'etat-des-stocks', title: 'État des stocks', icon: '📦' },
  forecast: { slug: 'previsions', title: 'Prévisions', icon: '📈' },
  minimums: { slug: 'minimums', title: 'Minimums', icon: '⚖️' },
  transfers: { slug: 'echanges', title: 'Échanges', icon: '🔁' },
  server: { slug: 'serveur', title: 'Serveur', icon: '🖥️' },  // admins (server.js)
  screen: { slug: 'detail', title: 'Détail', icon: '' },  // ecran a la place d'une popup (openTechScreen)
};

const techViewFromSlug = (slug) => Object.keys(TECH_VIEWS).find((key) => TECH_VIEWS[key].slug === slug) || '';
const techHash = () => (state.homeView && TECH_VIEWS[state.homeView] ? `stock/${TECH_VIEWS[state.homeView].slug}` : 'stock');

// Ouvre une page de la Gestion de la TECH ('' : la grille). push : entree d'historique (bouton retour du telephone)
function openTech(view = '', push = true) {
  state.homeView = TECH_VIEWS[view] ? view : '';
  if (state.homePage !== 'stock') { showHome('stock', push); return; }
  if (push) pushApp(new URL('./#' + techHash(), document.baseURI).href);
  if (state.homeView === 'events' && state.events == null) loadEvents();
  renderStock();
  $('#home-pages').scrollTop = 0;
}

function techTile(view, sub, opts = {}) {
  const def = TECH_VIEWS[view] || {};
  return el('button', { type: 'button', class: 'tile tech-tile' + (opts.cls ? ' ' + opts.cls : '') + (opts.level ? ' ' + opts.level : ''),
    onclick: opts.onclick || (() => openTech(view)) },
  el('span', { class: 'tile-icon' }, opts.icon || def.icon, opts.count ? el('span', { class: 'tech-count' + (opts.level ? ' ' + opts.level : '') }, String(opts.count)) : ''),
  el('span', { class: 'tech-tile-text' }, el('b', {}, opts.title || def.title), sub ? el('small', {}, sub) : ''));
}

function techGrid() {
  const tasks = state.tasks;
  const events = state.events;
  const forecast = state.forecast;
  const level = tasks && tasks.categories.some((row) => row.level === 'bad') ? 'bad'
    : tasks && tasks.categories.some((row) => row.level === 'warn') ? 'warn' : '';
  // À faire en tete, en grand : les 3 premieres actions
  const top = tasks ? tasks.tasks.slice(0, 3) : [];
  const main = el('button', { type: 'button', class: 'tech-main', onclick: () => openTech('tasks') },
    el('span', { class: 'tech-main-head' }, el('span', { class: 'tile-icon' }, TECH_VIEWS.tasks.icon),
      el('span', {}, el('b', {}, 'À faire'), el('small', {}, !tasks ? (state.loading === 'stock' ? 'Chargement…' : 'Indisponible')
        : tasks.count ? `${nb(tasks.count, 'tâche')}, la plus importante en premier` : 'Rien à faire pour l\'instant')),
      tasks && tasks.count ? el('span', { class: 'tech-count big' + (level ? ' ' + level : '') }, String(tasks.count)) : ''),
    top.length ? el('ul', { class: 'tech-main-list' }, ...top.map((row) => el('li', { class: 'lvl-' + row.level }, row.title))) : '');
  const orders = tasks ? tasks.tasks.filter((row) => row.link === 'orders').length : 0;
  const placed = tasks ? (tasks.orders_placed || []).length : 0;
  const advice = forecast && forecast.min_advice;
  const minTodo = advice ? advice.types.filter((row) => row.status === 'low' || row.status === 'high').length : 0;
  const transfers = forecast ? (forecast.transfers || []).length : 0;
  const below = state.stock ? state.stock.filter((row) => row.min_quantity > 0 && row.stock_fresh < row.min_quantity).length : 0;
  const tiles = [
    techTile('events', events ? (events.late ? `${nb(events.late, 'échéance dépassée', 'échéances dépassées')}` : `${events.count} dans les ${(EVENT_HORIZONS.find((h) => h.days === events.days) || {}).label || events.days + ' jours'}`) : 'Échéances et rappels',
      { count: events && events.late, level: events && events.late ? 'bad' : '' }),
    techTile('orders', orders ? `${nb(orders, 'commande')} à passer` : placed ? `${placed} en attente de livraison` : 'Rien à commander',
      { count: orders, level: orders ? 'warn' : '' }),
    techTile('stock', below ? `${nb(below, 'type')} sous le minimum` : 'Le stock aujourd\'hui', { count: below, level: below ? 'warn' : '' }),
    techTile('forecast', 'Le stock des prochains mois'),
    techTile('minimums', minTodo ? `${nb(minTodo, 'minimum')} à revoir` : 'Minimums en stock', { count: minTodo, level: minTodo ? 'warn' : '' }),
    techTile('transfers', transfers ? `${nb(transfers, 'échange')} à faire` : 'Rien ne périme sans servir', { count: transfers, level: transfers ? 'warn' : '' }),
    techTile('', 'Nouvelles étiquettes d\'items', { title: 'Étiquettes', icon: '🏷️', onclick: openLabelPrints }),
    techTile('', 'Scores, dépenses, consommation', { title: 'Tableau de bord', icon: '📊', onclick: () => showHome('dashboard') }),
  ];
  if (isAdmin()) {
    tiles.push(techTile('', 'Connexion de dépannage, cartes d\'invités', { title: 'Cartes des secouristes', icon: '🪪',
      onclick: () => showHome('cards') }));
    tiles.push(techTile('server', 'Temps de réponse, cache, ergonomie du web'));
  }
  if (hasNotifications()) tiles.push(techTile('', 'Alertes sur ce téléphone', { title: 'Notifications', icon: '🔔', onclick: openNotifications }));
  return [main, el('div', { class: 'tiles tech-tiles' }, ...tiles)];
}

function stockParts(view) {
  if (!canSeeStock()) return [el('p', {}, 'Réservé aux rôles gestion et admin : scannez votre carte de connexion.')];
  if (!TECH_VIEWS[view]) return techGrid();
  if (view === 'screen') {
    const nodes = screenParts();
    if (nodes) return nodes;
    // ecran perdu (page rechargee) : retour a À faire
    state.homeView = view = 'tasks';
    history.replaceState(null, '', new URL('./#' + techHash(), document.baseURI).href);
  }
  // titre de la page : 5 appuis sur celui d'État des stocks ouvrent le debug des codes (admins), sur celui des
  // Prévisions les stats de l'année
  const tap = view === 'stock' ? debugTap : view === 'forecast' ? funTap : null;
  const loading = view === 'server' ? server.loading || ux.loading : state.loading === 'stock';
  const head = el('div', { class: 'row-head tech-head' },
    el('h3', { onclick: tap }, TECH_VIEWS[view].title),
    el('button', { type: 'button', onclick: view === 'server' ? refreshServer : loadStock }, icon('refresh'), loading ? 'Chargement…' : 'Actualiser'));
  const parts = [head];
  if (view === 'tasks') renderTasks(parts);
  else if (view === 'events') renderEvents(parts);
  else if (view === 'orders') renderOrders(parts);
  else if (view === 'forecast') renderForecast(parts);
  else if (view === 'minimums') renderMinimums(parts);
  else if (view === 'transfers') renderTransfers(parts);
  else if (view === 'server') renderServer(parts);
  else renderStockState(parts);
  return parts;
}

function renderStockState(parts) {
  if (hasNotifications()) {
    parts.push(el('p', { class: 'hint' }, 'Alertes de stock sur votre téléphone : ',
      el('button', { type: 'button', class: 'text-link', onclick: openNotifications }, 'Notifications')));
  }
  if (!state.stock) {
    parts.push(el('p', { class: 'hint' }, 'Chargement…'));
  } else {
    parts.push(el('p', { class: 'hint' }, 'Stock non périmé (hors lots, rangements compris) / minimum. Les plus critiques en premier.'));
    // sous le minimum, puis bientot sous le minimum ou vide, puis 0/0, puis complets, puis x/0 tout en bas
    const order = (row) => stockOrder(row.stock_fresh, row.min_quantity, row.stock_expiring_soon || 0);
    const rows = [...state.stock].sort((a, b) => order(a) - order(b));
    const stockRow = (row) => {
      const unit = row.unit ? ' ' + row.unit : ''; // type a unites (serum phy en mL) : ses sous-types en unites
      const details = [`${row.lots_fresh}${unit} dans les lots`];
      const group = row.group && state.stock.find((other) => other.type === row.group);
      if (group) details.push(group.unit ? `${row.fills} ${group.unit} de ${group.name}` : `sous-type de ${group.name}`);
      if (row.is_group) details.push('compte ses sous-types');
      if (row.stock_expired + row.lots_expired) details.push(nb(row.stock_expired + row.lots_expired, 'périmé'));
      if (row.expiring_soon) details.push(`${row.expiring_soon} bientôt ${pl(row.expiring_soon, 'périmé')}`);
      if (row.missing) details.push(nb(row.missing, 'disparu'));
      if (row.out) details.push(`${nb(row.out, 'sorti')} sans lot`);
      if (row.loose) details.push(`${row.loose} hors lot`);
      return el('div', { class: 'stock-row' },
        requirementRow(row.name + (row.unit ? ` (${row.unit})` : ''), row.stock_fresh, row.min_quantity),
        el('div', { class: 'sub hint' }, details.join(' · ')));
    };
    // types sans minimum attendu (x/0, 0/0) replies sous un bouton tout en bas
    parts.push(...rows.filter((row) => row.min_quantity > 0).map(stockRow));
    zeroExpectedFold(parts, rows.filter((row) => row.min_quantity <= 0), stockRow);
  }
}

// Types d'items a 0 attendu (minimum 0) dans une vue du stock : replies derriere un bouton [+] en bas de la liste,
// fermes par defaut, ouverts ou fermes ensemble pour l'etat des stocks et les previsions le temps de la session.
function zeroExpectedFold(parts, rows, render) {
  if (!rows.length) return;
  const open = !!state.zeroExpectedOpen;
  parts.push(el('button', { type: 'button', class: 'upcoming-toggle', 'aria-expanded': open ? 'true' : 'false',
    onclick: () => { state.zeroExpectedOpen = !open; renderStock(); } },
  el('span', { class: 'fold-box' }, open ? '−' : '+'),
  `${pl(rows.length, 'Type', 'Types')} sans minimum attendu (${rows.length})`));
  if (open) parts.push(...rows.map(render));
}

// Nouvelles etiquettes d'items d'un type existant (gestion et admins, Gestion de la TECH, tuile Étiquettes). La
// demande part au poste, qui ouvre la fenetre « Impressions en attente » meme sans personne de connecte : un
// secouriste qui rentre avec du reassort lance l'impression et colle lui-meme les etiquettes. Les items sont crees a
// l'impression.
const labelPrints = { data: null, busy: false, type: '', picker: '' };

// Un ecran de la Gestion de la TECH (openTechScreen) et non plus une popup (Hippolyte 2026-12-06 : « pas une nouvelle
// page propre mais un pop up dégueu ») : le bloc #label-prints d'index.html y est deplace, et garde ses champs d'une
// ouverture a l'autre. lp cherche dedans meme quand il n'est pas affiche (chargement fini apres le retour).
const labelPrintsRoot = $('#label-prints');
const lp = (selector) => labelPrintsRoot.querySelector(selector);

function openLabelPrints() {
  if (!canSeeStock()) return;
  lp('#label-print-error').textContent = '';
  renderLabelPrints();
  openTechScreen('Étiquettes', 'Nouvelles étiquettes d\'items', () => { labelPrintsRoot.hidden = false; return [labelPrintsRoot]; });
  loadLabelPrints();
}

async function loadLabelPrints() {
  try {
    labelPrints.data = await api('label-prints/list/', { user: badge() });
  } catch (e) {
    lp('#label-print-error').textContent = e.message;
    if (sessionLost(e)) { state.user = null; save(); render(); }
  }
  renderLabelPrints();
}

const labelPrintType = () => {
  const data = labelPrints.data;
  return data ? data.types.find((type) => type.type === labelPrints.type) : null;
};

function renderLabelPrintDate() {
  const type = labelPrintType();
  lp('#label-print-date-row').hidden = !(type && type.perissable);
  lp('#label-print-date').required = !!(type && type.perissable);
}

// Type d'item cherche au texte (sans accents ni casse, debut des mots, code), comme au poste. Le champ n'est
// reconstruit que si la liste des types change, pour ne pas effacer ce qui est en train d'etre tape.
function renderLabelPrintPicker() {
  const data = labelPrints.data;
  const box = lp('#label-print-type-box');
  const signature = data ? data.types.map((type) => type.type).join(',') : '';
  if (labelPrints.picker === signature && box.firstChild) return;
  labelPrints.picker = signature;
  if (data && !data.types.some((type) => type.type === labelPrints.type)) labelPrints.type = '';
  // types masques des recherches du web (Gestion des types au poste) : pas proposes
  const items = (data ? data.types : []).filter((type) => !type.search_hidden).map((type) => ({ key: type.type, label: type.name, description: type.description, type }));
  const picker = searchPicker(data ? 'Rechercher un type d\'item (ex : comp, sérum)' : 'Chargement…', items, (item) => {
    labelPrints.type = item.key;
    input.value = item.label;
    input.blur();
    renderLabelPrintDate();
    lp('#label-print-count').focus();
  });
  const input = picker.querySelector('input');
  input.id = 'label-print-type';
  input.disabled = !data;
  const chosen = labelPrintType();
  if (chosen) input.value = chosen.name;
  // texte modifie apres un choix : le type n'est plus choisi tant qu'on n'en touche pas un autre
  input.addEventListener('input', () => {
    if (labelPrints.type && input.value !== (labelPrintType() || {}).name) { labelPrints.type = ''; renderLabelPrintDate(); }
  });
  box.replaceChildren(picker);
}

function renderLabelPrints() {
  const data = labelPrints.data;
  renderLabelPrintPicker();
  if (data) lp('#label-print-count').max = data.max_count;
  renderLabelPrintDate();
  lp('#label-print-send').disabled = !data || labelPrints.busy;
  const list = lp('#label-print-list');
  if (!data) { list.replaceChildren(); return; }
  const pending = data.prints.filter((row) => row.pending);
  const done = data.prints.filter((row) => !row.pending);
  const what = (row) => `${row.count} × ${row.type_name}` + (row.peremption ? `, péremption ${fmtDate(row.peremption)}` : '');
  const parts = [];
  // admins : files d'impression du poste (une par personne qui demande, toutes demandes confondues), gerees et
  // lancees a distance ; leurs etiquettes d'items y sont, on ne les repete pas plus bas
  if (data.queues) parts.push(...labelQueueParts(data));
  else parts.push(el('h3', {}, pending.length ? `En attente au poste (${pending.length})` : 'En attente au poste'));
  if (!data.queues && !pending.length) parts.push(el('p', { class: 'hint' }, 'Aucune impression en attente.'));
  for (const row of data.queues ? [] : pending) {
    parts.push(el('div', { class: 'stock-row warn' },
      el('div', { class: 'row-head' }, el('b', {}, what(row)),
        el('button', { type: 'button', class: 'secondary', onclick: () => cancelLabelPrint(row) }, 'Annuler')),
      el('div', { class: 'sub hint' }, `demandé par ${row.by} ${fmtDateTime(row.created)}, expire après ${data.expiry_hours}h`)));
  }
  if (done.length) {
    parts.push(el('h3', {}, '7 derniers jours'));
    for (const row of done) {
      const status = row.printed ? `imprimé ${fmtDateTime(row.printed)}` + (row.printed_on ? ` sur ${row.printed_on}` : '')
        : row.cancelled ? `annulé ${fmtDateTime(row.cancelled)}` + (row.cancelled_by ? ` par ${row.cancelled_by}` : '')
        : `expiré, pas imprimé en ${data.expiry_hours}h`;
      parts.push(el('div', { class: 'stock-row' }, el('b', {}, what(row)),
        el('div', { class: 'sub hint' }, `${status} · demandé par ${row.by}`)));
    }
  }
  list.replaceChildren(...parts);
}

// Files d'impression du poste (admins) : qui a demande quoi, « Lancer l'impression » a distance (le poste l'imprime
// dans la minute, sans que personne n'y touche) et « Annuler la file »
function labelQueueParts(data) {
  const parts = [el('h3', {}, data.queues.length ? `Files d'impression du poste (${data.queues.length})` : "Files d'impression du poste")];
  if (!data.queues.length) {
    parts.push(el('p', { class: 'hint' }, 'Aucune impression en attente au poste.'));
    return parts;
  }
  parts.push(el('p', { class: 'hint' }, 'Une file par personne qui a demandé des étiquettes (web ou autre ordinateur). '
    + "« Lancer l'impression » : le poste l'imprime dans la minute, sans que personne n'y touche."));
  for (const queue of data.queues) {
    const launched = queue.launch_requested
      ? `lancée ${fmtDateTime(queue.launch_requested)}` + (queue.launch_requested_by ? ` par ${queue.launch_requested_by}` : '') + ', en attente du poste'
      : '';
    parts.push(el('div', { class: 'stock-row warn' },
      el('div', { class: 'row-head' }, el('b', {}, `${queue.name} · ${nb(queue.labels, 'étiquette')}`)),
      ...queue.prints.map((row) => el('div', { class: 'sub hint' },
        `${row.what}, ${row.front ? `depuis ${row.front}` : 'depuis le web'} ${fmtDateTime(row.created)}`)),
      launched ? el('div', { class: 'sub' }, launched) : null,
      el('div', { class: 'dialog-buttons' },
        el('button', { type: 'button', class: 'secondary', disabled: labelPrints.busy, onclick: () => labelQueueAction(queue, 'cancel') }, 'Annuler la file'),
        el('button', { type: 'button', class: 'primary', disabled: labelPrints.busy || !!queue.launch_requested,
          onclick: () => labelQueueAction(queue, 'launch') }, "Lancer l'impression"))));
  }
  return parts;
}

async function labelQueueAction(queue, action) {
  if (action === 'cancel' && !await confirmDialog('Annuler la file ?',
    `Les ${nb(queue.labels, 'étiquette')} de ${queue.name} ne seront pas imprimées.`, 'Annuler la file', 'danger')) return;
  labelPrints.busy = true;
  renderLabelPrints();
  try {
    await api(`label-prints/queues/${action}/`, { user: badge(), queue: queue.queue });
    feedback.good();
    toast(action === 'launch' ? `Impression de ${queue.name} lancée : le poste l'imprime dans la minute.`
      : `File de ${queue.name} annulée.`);
    loadStock();
  } catch (e) {
    lp('#label-print-error').textContent = e.message;
    if (sessionLost(e)) { state.user = null; save(); render(); }
  }
  labelPrints.busy = false;
  await loadLabelPrints();
}

async function sendLabelPrint(event) {
  event.preventDefault();
  const type = labelPrintType();
  const error = lp('#label-print-error');
  error.textContent = '';
  if (!type) { error.textContent = 'Cherchez le type d\'item puis touchez-le dans la liste.'; return; }
  const count = parseInt(lp('#label-print-count').value, 10);
  if (!(count >= 1)) { error.textContent = 'Indiquez le nombre d\'étiquettes.'; return; }
  const peremption = type.perissable ? lp('#label-print-date').value : '';
  if (type.perissable && !peremption) { error.textContent = `${type.name} est périssable : indiquez la date de péremption.`; return; }
  labelPrints.busy = true;
  renderLabelPrints();
  try {
    await api('label-prints/', { user: badge(), type: type.type, count, peremption: peremption || null });
    feedback.good();
    toast(`${nb(count, 'étiquette')} de ${type.name} ${pl(count, 'envoyée', 'envoyées')} au poste.`);
    lp('#label-print-count').value = 1;
    lp('#label-print-date').value = '';
    labelPrints.type = '';
    labelPrints.picker = ''; // champ de recherche vide au prochain affichage
    loadStock();
  } catch (e) {
    error.textContent = e.message;
    if (sessionLost(e)) { state.user = null; save(); render(); }
  }
  labelPrints.busy = false;
  await loadLabelPrints();
}

async function cancelLabelPrint(row) {
  if (!await confirmDialog("Annuler l'impression ?", `${row.count} × ${row.type_name} ne seront pas imprimées.`, "Annuler l'impression", 'danger')) return;
  try {
    await api(`label-prints/${row.id}/cancel/`, { user: badge() });
    loadStock();
  } catch (e) {
    lp('#label-print-error').textContent = e.message;
  }
  await loadLabelPrints();
}

lp('#label-print-form').addEventListener('submit', sendLabelPrint);

function renderStock() {
  $('#home-stock').replaceChildren(...stockParts(state.homeView || ''));
  if (state.homePage === 'stock' && inHome()) {
    const view = TECH_VIEWS[state.homeView];
    const screen = currentScreen();
    $('#home-title').textContent = screen ? screen.head : view ? view.title : 'Gestion de la TECH';
  }
}
