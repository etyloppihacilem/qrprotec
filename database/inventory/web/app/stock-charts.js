/* QRProtec - front web : graphes du stock (peremptions par mois, stock prevu d'un type, « Pourquoi cette commande ? »),
   sortis tels quels de gestion.js pour etre aussi charges par la page du bureau (bureau.html, ecrans Stock et TECH).
   Rien que du dessin : ils lisent les donnees du serveur qu'on leur donne (stock/forecast, explication d'une
   commande) et renvoient un element ; parseDate, fmtDate, pl, nb et el viennent de utils.js. */
'use strict';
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

const forecastName = (type) => type.name + (type.unit ? ` (${type.unit})` : '');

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
