/* QRProtec - bureau : ecran TECH (F5), la fenetre « Gestion de la TECH » du poste en grand
 * (app/src/ui/windows/stock_window.cpp et dashboard_window.cpp).
 *
 * Trois onglets, chacun son adresse :
 *   #tech                 À faire : taches par priorite (GET tasks/, la liste du poste, consommables compris), la tache
 *                         choisie en grand a droite (#tech/tache/<n>) avec de quoi la faire d'ici ; rappels du TECH
 *                         (#tech/rappel, #tech/rappel/<id>) ; commandes passees en attente de livraison en bas.
 *   #tech/a-venir         À venir (GET events/?days=) : cartes par mois, retard en tete, filtres par genre, horizon
 *                         30 j / 3 mois / 1 an, peremptions regroupees par mois repliees en bas ; la carte choisie a
 *                         droite (#tech/a-venir/<n>).
 *   #tech/tableau-de-bord Tableau de bord (GET dashboard/) : scores, alertes, sections, dessines par
 *                         web/app/dashboard-charts.js (le meme dessin que le telephone).
 * Les ecrans d'autres domaines s'ouvrent au bureau quand ils y sont (Items, Stock, Lots...), sinon dans la version
 * telephone (autre onglet). Pas de popup : la tache, le rappel et « Pourquoi cette commande ? » s'ouvrent dans le volet
 * de droite ; seules les confirmations courtes (supprimer un rappel, decocher une commande) en sont.
 */
'use strict';

const TECH_TABS = [['', 'À faire'], ['a-venir', 'À venir'], ['tableau-de-bord', 'Tableau de bord']];
const TECH_EVENT_HORIZONS = [[30, '30 jours'], [90, '3 mois'], [365, '1 an']];
const TECH_EVENT_TAGS = { revision: 'blue', disinfection: 'teal', expiry: 'orange', list: 'navy', lot_key: 'gray',
  badge: 'gray', order: 'violet', storage_verif: 'navy', count: 'navy', todo: 'green' };
const TECH_TODO_EVERY = [[0, 'Une seule fois'], [1, 'Tous les mois'], [3, 'Tous les 3 mois'], [6, 'Tous les 6 mois'],
  [12, 'Tous les ans'], [24, 'Tous les 2 ans'], [36, 'Tous les 3 ans'], [60, 'Tous les 5 ans']];
const TECH_MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

const techView = {
  tab: '', rest: '', root: null, split: null,
  tasks: null, events: null, eventsDays: 90, eventsKind: '', groupsOpen: {},
  loadingTasks: false, loadingEvents: false, error: '',
  explained: false, // « Pourquoi cette commande ? » deplie dans la fiche
};

// ------------------------------------------------------------------------------------------------
// Liens vers les autres ecrans : au bureau quand l'ecran y est fait, sinon la version telephone (autre onglet)

const deskHas = (id) => { const screen = deskScreens.get(id); return !!(screen && !screen.placeholder); };
const phoneUrl = (path) => new URL(path, document.baseURI).href;
const openPhone = (path) => window.open(phoneUrl(path), 'qrprotec-fiche');

function openDeskLot(id) {
  if (!id) return;
  if (deskHas('lots')) deskGo(`lots/${id}`);
  else openPhone(`verif?lot=${encodeURIComponent(id)}`);
}

// Bouton principal d'une tache ou d'un evenement : { label, run } vers l'endroit ou elle se fait, ou null
function techGo(row) {
  if (row.desk) return { label: 'Ouvrir', run: () => deskGo(row.desk) }; // ecran du bureau donne par le serveur
  switch (row.link) {
    case 'lot':
    case 'lot_admin':
      return row.lot ? { label: 'Ouvrir le lot', run: () => openDeskLot(row.lot) } : null;
    case 'item':
      if (row.item) return { label: 'Ouvrir l\'item', run: () => deskGo(`items/${row.item}`) };
      if (row.lot) return { label: 'Ouvrir le lot', run: () => openDeskLot(row.lot) };
      return { label: 'Ouvrir l\'entretien', run: () => deskGo('items/entretien') };
    case 'orders':
    case 'forecast':
      return { label: 'Voir les commandes', run: () => deskGo('stock/commandes') };
    case 'transfers': return { label: 'Voir les échanges', run: () => deskGo('stock/transferts') };
    case 'minimums': return { label: 'Voir les minimums', run: () => deskGo('stock/minimums') };
    case 'stock': return { label: 'Voir l\'état du stock', run: () => deskGo('stock') };
    case 'inventory': return { label: 'Ouvrir les items', run: () => deskGo('items') };
    case 'complete_order': return { label: 'Compléter la commande', run: () => deskGo('commandes') };
    case 'consumables': return { label: 'Voir les consommables', run: () => deskGo('impression') };
    case 'label_prints': return { label: 'Ouvrir les étiquettes', run: () => deskGo('etiquettes') };
    case 'users': return { label: 'Ouvrir l\'administration', run: () => deskGo('admin') };
    case 'reports': return { label: 'Voir les signalements ↗', run: () => openPhone('./#signalements') };
    case 'depart': return { label: 'Ouvrir les départs ↗', run: () => openPhone('./#depart') };
    case 'count': return row.type ? { label: 'Compter sur la version téléphone ↗', run: () => openPhone('./#stock') } : null;
    default: return null;
  }
}

// Tache ou evenement qui touche les derniers scans (comme le repere de la pile de scans du poste) : item scanne, type
// d'un item scanne, lot scanne
function techTouchesScans(row) {
  for (const entry of deskScans) {
    const scan = entry.scan;
    if (scan.kind === 'item' && (row.iid === scan.id || row.item === scan.id || (row.type && row.type === scan.type))) return true;
    if (row.lot && ['lot', 'seal', 'sealopen'].includes(scan.kind) && scan.id === row.lot) return true;
  }
  return false;
}

// ------------------------------------------------------------------------------------------------
// Chargements

async function loadTechTasks() {
  techView.loadingTasks = true;
  renderTechStatus();
  try {
    techView.tasks = await deskApi('tasks/');
    techView.error = '';
  } catch (e) {
    techView.error = e.message;
  } finally {
    techView.loadingTasks = false;
    techRefresh();
  }
}

async function loadTechEvents() {
  techView.loadingEvents = true;
  renderTechStatus();
  try {
    techView.events = await deskApi(`events/?days=${techView.eventsDays}`);
    techView.error = '';
  } catch (e) {
    techView.error = e.message;
  } finally {
    techView.loadingEvents = false;
    techRefresh();
  }
}

async function loadTechDashboard() {
  if (dash.loading) return;
  dash.loading = true;
  dash.error = '';
  renderDashboard();
  try {
    dash.data = await deskApi('dashboard/');
  } catch (e) {
    dash.error = e.message;
  } finally {
    dash.loading = false;
    renderDashboard();
  }
}

function techReload() {
  if (techView.tab === 'tableau-de-bord') { loadTechDashboard(); return; }
  loadTechTasks();
  loadTechEvents();
}

// Redessine l'onglet ouvert (apres un chargement ou une action), la fiche de droite comprise
function techRefresh() {
  if (!techView.root || !techView.root.isConnected || !deskCurrent || deskCurrent.id !== 'tech') return;
  renderTechStatus();
  if (techView.tab === '') renderTechTaskList();
  else if (techView.tab === 'a-venir') renderTechEventList();
  showTechFiche();
}

function renderTechStatus() {
  const box = techView.root && techView.root.querySelector('#tech-status');
  if (!box) return;
  const loading = techView.tab === 'tableau-de-bord' ? dash.loading : techView.loadingTasks || techView.loadingEvents;
  box.replaceChildren(
    el('button', { type: 'button', class: 'secondary', onclick: techReload }, icon('refresh'), loading ? 'Chargement…' : 'Actualiser'),
    techView.error ? el('span', { class: 'pin-error' }, techView.error) : '');
}

// ------------------------------------------------------------------------------------------------
// Ecran

function parseTechRest(rest) {
  const parts = String(rest || '').split('/').filter(Boolean);
  const tab = ['a-venir', 'tableau-de-bord'].includes(parts[0]) ? parts.shift() : '';
  return { tab, sub: parts };
}

function renderTechScreen(root, rest) {
  const route = parseTechRest(rest);
  techView.root = root;
  techView.tab = route.tab;
  techView.rest = rest;
  techView.explained = false;
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Gestion de la TECH' },
    ...TECH_TABS.map(([id, label]) => el('button', { type: 'button', role: 'tab', class: id === route.tab ? 'active' : '',
      'aria-selected': String(id === route.tab), onclick: () => deskGo(id ? `tech/${id}` : 'tech') }, techTabLabel(id, label))),
    el('div', { class: 'desk-tc-tabs-end', id: 'tech-status' }));
  if (route.tab === 'tableau-de-bord') {
    const board = el('div', { class: 'desk-tc-dashboard', id: 'desk-dashboard' });
    root.append(el('div', { class: 'desk-tc' }, tabs, board));
    renderTechStatus();
    if (dash.data) renderDashboard(); else loadTechDashboard();
    return;
  }
  const list = el('div', { class: 'desk-tc-list', id: 'tech-list' });
  techView.split = deskSplit({ list, id: `tech-${route.tab || 'taches'}`,
    empty: route.tab === 'a-venir' ? 'Choisissez une carte pour la voir en grand et la faire d\'ici.'
      : 'Choisissez une tâche pour voir pourquoi, comment, et la faire d\'ici.' });
  root.append(el('div', { class: 'desk-tc' }, tabs, techView.split.node));
  renderTechStatus();
  if (route.tab === 'a-venir') {
    renderTechEventList();
    loadTechEvents();
  } else {
    renderTechTaskList();
    loadTechTasks();
    if (!techView.events) loadTechEvents(); // commandes suivantes de « Pourquoi cette commande ? »
  }
  showTechFiche();
}

function techTabLabel(id, label) {
  if (id === '' && techView.tasks) return `${label} (${techView.tasks.count})`;
  if (id === 'a-venir' && techView.events && techView.events.late) return `${label} (${techView.events.late} en retard)`;
  return label;
}

function updateTechScreen(rest) {
  const route = parseTechRest(rest);
  if (!techView.root || !techView.root.isConnected || route.tab !== techView.tab || route.tab === 'tableau-de-bord') return false;
  const before = techView.rest;
  techView.rest = rest;
  if (before !== rest) techView.explained = false;
  if (route.tab === '') renderTechTaskList(); else renderTechEventList();
  showTechFiche();
  return true;
}

// ------------------------------------------------------------------------------------------------
// À faire

function techTasks() { return (techView.tasks && techView.tasks.tasks) || []; }

function renderTechTaskList() {
  const box = techView.root && techView.root.querySelector('#tech-list');
  if (!box) return;
  const data = techView.tasks;
  const route = parseTechRest(techView.rest);
  const picked = route.sub[0] === 'tache' ? Number(route.sub[1]) : -1;
  const parts = [el('div', { class: 'desk-tc-intro' },
    el('p', { class: 'hint' }, 'Ce qu\'il y a à faire pour tenir le stock, le plus important en premier.'),
    el('button', { type: 'button', class: 'secondary', onclick: () => deskGo('tech/rappel') }, icon('plus'), 'Ajouter un rappel'))];
  if (!data) {
    parts.push(el('p', { class: 'desk-empty' }, techView.loadingTasks ? 'Chargement…' : 'Liste de tâches indisponible.'));
    box.replaceChildren(...parts);
    return;
  }
  if (!data.count) parts.push(el('div', { class: 'desk-alert ok' }, '✔ Rien à faire pour l\'instant.'));
  const rows = techTasks();
  let rank = 0;
  for (const category of data.categories) {
    rank += 1;
    if (!category.count) continue;
    parts.push(el('h3', { class: 'desk-tc-head', title: category.help || '' }, `${rank}. ${category.title}`,
      el('span', { class: 'desk-count' }, ` (${category.count})`)));
    if (category.help) parts.push(el('p', { class: 'hint desk-tc-help' }, category.help));
    parts.push(el('div', { class: 'desk-tc-cards' }, ...rows.map((row, index) => [row, index])
      .filter(([row]) => row.category === category.key)
      .map(([row, index]) => techTaskCard(row, index, index === picked))));
  }
  parts.push(...techPlacedOrders(data.orders_placed || []));
  box.replaceChildren(...parts);
}

function techTaskCard(row, index, active) {
  return el('button', { type: 'button', class: `desk-tc-card lvl-${row.level || 'info'}${active ? ' active' : ''}`,
    'aria-current': active ? 'true' : null, onclick: () => deskGo(`tech/tache/${index}`, { replace: !!techView.split.ficheShown() }) },
  el('span', { class: 'desk-tc-dot', 'aria-hidden': 'true' }, '●'),
  el('span', { class: 'desk-tc-text' }, el('b', {}, row.title),
    row.subtitle ? el('span', { class: 'hint' }, row.subtitle) : '',
    techTouchesScans(row) ? el('span', { class: 'desk-tc-scan' }, '● Touche les derniers scans') : ''),
  el('span', { class: 'desk-tc-chevron', 'aria-hidden': 'true' }, '›'));
}

// Commandes passees en attente de livraison : sous les taches (hors du compte, sauf en retard). Decocher : la commande
// ne viendra pas (ou erreur), la suggestion revient si elle tient toujours.
function techPlacedOrders(placed) {
  if (!placed.length) return [];
  return [el('h3', { class: 'desk-tc-head' }, 'Commandes passées, en attente de livraison',
    el('span', { class: 'desk-count' }, ` (${placed.length})`)),
  ...placed.map((order) => {
    const box = el('input', { type: 'checkbox', title: 'Décocher : la commande ne viendra pas, ou erreur' });
    box.checked = true;
    box.addEventListener('change', async () => {
      if (!await confirmDialog('Décocher la commande ?', `${order.quantity} × ${order.name} : la suggestion de commande `
        + 'reviendra si elle tient toujours.', 'Décocher')) { box.checked = true; return; }
      try {
        techView.tasks = await deskApi(`orders/${order.id}/cancel/`, {});
        toast('Commande décochée.');
      } catch (e) {
        box.checked = true;
        toast(`Commande : ${e.message}`, true);
      } finally {
        techRefresh();
      }
    });
    const got = order.received ? ` · reçu ${order.received}/${order.quantity}` : '';
    return el('div', { class: 'desk-tc-placed' + (order.late ? ' warn' : '') },
      el('label', { class: 'check' }, box, el('b', {}, `${order.quantity} × ${order.name}`)),
      el('span', { class: 'hint' }, `commandé ${order.days ? `il y a ${nb(order.days, 'jour')}` : 'aujourd\'hui'}`
        + (order.placed_by ? ` par ${order.placed_by}` : '') + got
        + (order.incomplete ? ' · fournisseur et prix à compléter (Commandes)' : ' · se clôt toute seule à la réception')),
      order.incomplete ? el('button', { type: 'button', class: 'text-link', onclick: () => deskGo('commandes') }, 'Compléter ›') : '');
  })];
}

// Case « Commandé » d'une commande suggeree (quantite modifiable) : la suggestion attend la livraison
function techOrderCheck(row) {
  const quantity = el('input', { type: 'number', min: '1', step: '1', value: String(row.quantity), class: 'desk-tc-qty',
    'aria-label': 'Quantité commandée' });
  const box = el('input', { type: 'checkbox' });
  box.addEventListener('change', async () => {
    const count = parseInt(quantity.value, 10);
    if (!(count > 0)) { box.checked = false; toast('Quantité commandée ?', true); return; }
    box.disabled = true;
    try {
      techView.tasks = await deskApi('orders/', { type: row.type, quantity: count });
      toast(`Commande de ${count} × ${row.name || ''} enregistrée : fournisseur et prix se complètent dans Commandes.`);
      feedback.good();
      loadTechEvents();
      if (parseTechRest(techView.rest).sub[0] === 'tache') deskGo('tech', { replace: true });
    } catch (e) {
      box.checked = false;
      toast(`Commande : ${e.message}`, true);
    } finally {
      box.disabled = false;
      techRefresh();
    }
  });
  return el('label', { class: 'check desk-tc-order' }, box, 'Commandé :', quantity);
}

// « Pourquoi cette commande ? » : phrases du serveur et graphes du telephone (web/app/stock-charts.js)
function techOrderExplain(x) {
  return el('section', { class: 'desk-tc-explain' },
    el('p', {}, el('span', { class: 'tag ' + (x.trigger === 'below' ? 'red' : x.trigger === 'expiry' ? 'orange' : 'violet') },
      x.trigger_label)),
    el('ul', { class: 'order-why' }, ...x.why.map((line) => el('li', {}, line))),
    el('div', { class: 'desk-tc-charts' },
      el('div', {}, el('h4', {}, 'Stock prévu'), orderStockChart(x)),
      el('div', {}, el('h4', {}, 'Consommation par mois'), orderUseChart(x))),
    el('p', { class: 'hint' }, x.quantity_text),
    ...(x.size_why || []).map((line) => el('p', { class: 'hint' }, line)));
}

async function techTodo(todo, action, fields = null) {
  try {
    const body = await deskApi(`todos/${todo.id}/${action}/`, { ...(fields || {}) });
    techView.tasks = body.tasks;
    toast(action === 'done' ? (todo.every ? `« ${todo.title} » fait : il revient à la prochaine échéance.` : `« ${todo.title} » fait.`)
      : action === 'delete' ? 'Rappel supprimé.' : 'Rappel modifié.');
    feedback.good();
    loadTechEvents();
    return true;
  } catch (e) {
    toast(`Rappel : ${e.message}`, true);
    return false;
  } finally {
    techRefresh();
  }
}

async function techSandboxOff() {
  try {
    const body = await deskApi('debug/lot-sandbox/off/', {});
    techView.tasks = body.tasks;
    toast('Debug des étiquettes désactivé. Il se réactive au poste seulement.');
    feedback.good();
    return true;
  } catch (e) {
    toast(`Bac à sable : ${e.message}`, true);
    return false;
  } finally {
    techRefresh();
  }
}

// Fiche d'une tache (ou d'un evenement) : pourquoi, comment, et de quoi la faire d'ici
function techTaskFiche(row) {
  const todo = row.todo;
  const go = techGo(row);
  const ordered = row.type && row.quantity > 0 && (['orders', 'forecast'].includes(row.link) || row.kind === 'order');
  const buttons = [];
  if (go) buttons.push(el('button', { type: 'button', class: ordered ? 'secondary' : 'primary', onclick: go.run }, go.label, go.label.endsWith('↗') ? '' : ' ›'));
  if (row.link === 'lot_sandbox') {
    buttons.push(el('button', { type: 'button', class: 'primary', onclick: async () => { if (await techSandboxOff()) deskGo('tech', { replace: true }); } },
      'Désactiver le debug'));
  }
  if (todo) {
    buttons.push(
      el('button', { type: 'button', class: 'primary', onclick: async () => { if (await techTodo(todo, 'done')) deskGo('tech', { replace: true }); } },
        icon('check'), todo.every ? 'Fait (revient ensuite)' : 'Fait'),
      el('button', { type: 'button', class: 'secondary', onclick: () => deskGo(`tech/rappel/${todo.id}`) }, icon('pencil'), 'Modifier'),
      el('button', { type: 'button', class: 'secondary', onclick: async () => {
        if (await confirmDialog('Supprimer le rappel ?', `« ${todo.title} » ne sera plus proposé.`, 'Supprimer', 'danger')
          && await techTodo(todo, 'delete')) deskGo('tech', { replace: true });
      } }, icon('trash'), 'Supprimer'));
  }
  const places = (row.places || []).map((place) => el(place.lot ? 'button' : 'div', {
    type: place.lot ? 'button' : null, class: 'desk-tc-place', onclick: place.lot ? () => openDeskLot(place.lot) : null },
  el('b', {}, place.name), el('span', { class: 'hint' }, ` · ${nb(place.count, 'item')}`), place.lot ? ' ›' : ''));
  const parts = [deskFicheHead(row.title, row.subtitle || '', ...buttons)];
  if (techTouchesScans(row)) parts.push(el('p', { class: 'desk-tc-scan' }, '● Touche les derniers scans'));
  if (row.detail) parts.push(el('p', {}, row.detail));
  if (row.how) parts.push(el('div', { class: 'task-how' }, el('b', {}, 'À faire : '), row.how));
  if (row.link === 'complete_order') parts.push(el('p', { class: 'hint' }, 'Fournisseur, quantité commandée et prix : écran Commandes.'));
  if (places.length) parts.push(el('h3', {}, 'Où sont-ils ?'), el('div', { class: 'desk-tc-places' }, ...places));
  if (ordered) parts.push(techOrderCheck(row));
  if (row.explain) {
    parts.push(el('button', { type: 'button', class: 'text-link', 'aria-expanded': String(techView.explained),
      onclick: () => { techView.explained = !techView.explained; showTechFiche(); } },
    techView.explained ? 'Masquer le détail' : 'Pourquoi cette commande ? ›'));
    if (techView.explained) parts.push(techOrderExplain(row.explain));
  }
  return parts;
}

// Rappel du TECH : ajout ou modification dans le volet de droite. Sans date : une tache tout de suite ; date : une
// carte « À venir », puis une tache 30 jours avant.
function techTodoForm(todo) {
  const title = el('input', { type: 'text', maxlength: '120', placeholder: 'Ex : contrôle des extincteurs', value: todo ? todo.title : '' });
  const detail = el('textarea', { rows: '3', maxlength: '2000', placeholder: 'Précisions (facultatif) : qui appeler, où…' });
  detail.value = todo ? todo.detail || '' : '';
  const due = el('input', { type: 'date', value: todo && todo.due ? todo.due.slice(0, 10) : '' });
  const every = el('select', {}, ...TECH_TODO_EVERY.map(([months, label]) => el('option', { value: String(months) }, label)));
  every.value = String(todo ? todo.every_months || 0 : 0);
  const error = el('p', { class: 'pin-error' });
  const back = () => { if (history.state && history.state.desk) history.back(); else deskGo('tech', { replace: true }); };
  const form = el('form', { class: 'desk-tc-form' },
    el('label', {}, 'À faire', title),
    el('label', {}, 'Précisions', detail),
    el('label', {}, 'Pour le (facultatif)', due),
    el('label', {}, 'Revient', every),
    el('p', { class: 'hint' }, 'Sans date : dans À faire tout de suite. Daté : dans À venir, puis dans À faire 30 jours avant.'),
    error,
    el('div', { class: 'desk-tc-actions' }, el('button', { type: 'submit', class: 'primary' }, todo ? 'Enregistrer' : 'Ajouter le rappel'),
      el('button', { type: 'button', class: 'secondary', onclick: back }, 'Annuler')));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    const fields = { title: title.value.trim(), detail: detail.value.trim(), due: due.value || null,
      every_months: parseInt(every.value, 10) || 0 };
    if (!fields.title) { error.textContent = 'Écrivez ce qu\'il y a à faire.'; return; }
    if (fields.every_months && !fields.due) { error.textContent = 'Un rappel qui revient a besoin d\'une date : la prochaine fois.'; return; }
    if (todo) {
      if (await techTodo(todo, 'edit', fields)) deskGo('tech', { replace: true });
      return;
    }
    try {
      const body = await deskApi('todos/', fields);
      techView.tasks = body.tasks;
      toast(fields.due ? 'Rappel ajouté : il apparaît dans À venir, puis dans À faire 30 jours avant.' : 'Rappel ajouté à À faire.');
      feedback.good();
      loadTechEvents();
      deskGo('tech', { replace: true });
    } catch (e) {
      error.textContent = e.message;
    }
  });
  setTimeout(() => { if (!todo && title.isConnected) title.focus(); }, 0);
  return [deskFicheHead(todo ? 'Modifier le rappel' : 'Ajouter un rappel', 'Rappel du TECH (contrôle des extincteurs…)'), form];
}

function techTodoById(id) {
  const all = [...techTasks(), ...((techView.events && techView.events.events) || [])];
  const row = all.find((one) => one.todo && String(one.todo.id) === String(id));
  return row ? row.todo : null;
}

// ------------------------------------------------------------------------------------------------
// À venir

function techEventRows() {
  const data = techView.events;
  if (!data) return [];
  return data.events.map((row, index) => [row, index]).filter(([row]) => !techView.eventsKind || row.kind === techView.eventsKind);
}

function renderTechEventList() {
  const box = techView.root && techView.root.querySelector('#tech-list');
  if (!box) return;
  const data = techView.events;
  const route = parseTechRest(techView.rest);
  const picked = route.sub[0] !== undefined ? Number(route.sub[0]) : -1;
  const parts = [el('div', { class: 'desk-tc-intro' },
    el('p', { class: 'hint' }, 'Ce qui arrive, dans l\'ordre des dates : ce ne sont pas des tâches. Révisions et '
      + 'désinfections se font ou se recalent depuis leur carte.'),
    el('button', { type: 'button', class: 'secondary', onclick: () => deskGo('tech/rappel') }, icon('plus'), 'Ajouter un rappel'))];
  parts.push(el('div', { class: 'desk-tc-filters' },
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'Horizon' },
      ...TECH_EVENT_HORIZONS.map(([days, label]) => el('button', { type: 'button', class: days === techView.eventsDays ? 'active' : '',
        onclick: () => { techView.eventsDays = days; loadTechEvents(); } }, label))),
    el('button', { type: 'button', class: 'text-link', onclick: () => deskGo('items/entretien') }, 'Tout le matériel suivi (Items › Entretien) ›')));
  if (!data) {
    parts.push(el('p', { class: 'desk-empty' }, techView.loadingEvents ? 'Chargement…' : 'Évènements indisponibles.'));
    box.replaceChildren(...parts);
    return;
  }
  if (data.kinds.length > 1) {
    const kind = techView.eventsKind;
    parts.push(el('div', { class: 'event-filters' },
      el('button', { type: 'button', class: kind ? '' : 'active', onclick: () => { techView.eventsKind = ''; renderTechEventList(); } }, `Tout (${data.count})`),
      ...data.kinds.map((row) => el('button', { type: 'button', class: kind === row.key ? 'active' : '',
        onclick: () => { techView.eventsKind = row.key; renderTechEventList(); } }, `${row.label} (${row.count})`))));
  }
  const rows = techEventRows();
  const groups = (data.groups || []).filter((group) => !techView.eventsKind || group.kind === techView.eventsKind);
  if (!rows.length && !groups.length) {
    const horizon = TECH_EVENT_HORIZONS.find(([days]) => days === data.days);
    parts.push(el('div', { class: 'desk-alert ok' }, `✔ Rien de prévu dans les ${horizon ? horizon[1] : `${data.days} jours`}.`));
  }
  let section = null;
  for (const [row, index] of rows) {
    const date = parseDate(row.date);
    const key = row.late ? 'late' : date ? `${date.getFullYear()}-${date.getMonth()}` : '';
    if (key !== section) {
      section = key;
      parts.push(el('h3', { class: 'desk-tc-head' + (row.late ? ' late' : '') }, row.late ? 'En retard'
        : date ? cap1(date.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })) : ''));
    }
    parts.push(techEventCard(row, index, index === picked));
  }
  groups.forEach((group) => parts.push(...techEventGroup(group)));
  box.replaceChildren(...parts);
}

const cap1 = (text) => (text ? text.charAt(0).toUpperCase() + text.slice(1) : '');

function techEventCard(row, index, active) {
  const date = parseDate(row.date);
  return el('button', { type: 'button', class: `desk-tc-event ${row.level || 'info'}${active ? ' active' : ''}`,
    'aria-current': active ? 'true' : null, onclick: () => deskGo(`tech/a-venir/${index}`, { replace: !!techView.split.ficheShown() }) },
  el('span', { class: 'event-date' }, row.late
    ? [el('span', { class: 'event-day' }, '!'), el('span', { class: 'event-month' }, 'retard')]
    : [row.date_label ? el('span', { class: 'event-date-label' }, row.date_label) : '',
      el('span', { class: 'event-day' }, date ? String(date.getDate()) : '?'),
      el('span', { class: 'event-month' }, date ? TECH_MONTHS[date.getMonth()] : '')]),
  el('span', { class: 'desk-tc-text' },
    el('span', { class: 'event-top' }, el('span', { class: 'tag ' + (TECH_EVENT_TAGS[row.kind] || 'gray') }, row.kind_label),
      el('span', { class: 'event-when' }, row.when)),
    el('b', {}, row.title),
    row.detail ? el('span', { class: 'hint' }, row.detail) : '',
    techTouchesScans(row) ? el('span', { class: 'desk-tc-scan' }, '● Touche les derniers scans') : ''),
  el('span', { class: 'desk-tc-chevron', 'aria-hidden': 'true' }, '›'));
}

// Peremptions regroupees par mois, repliees a la fin : deplie, une ligne par item, le lot au bout (ouvre le lot)
function techEventGroup(group) {
  const open = !!techView.groupsOpen[group.key];
  const parts = [el('button', { type: 'button', class: 'upcoming-toggle desk-tc-group' + (group.level === 'info' ? '' : ` ${group.level}`),
    'aria-expanded': String(open), onclick: () => { techView.groupsOpen[group.key] = !open; renderTechEventList(); } },
  el('span', { class: 'fold-box' }, open ? '−' : '+'), `${group.title} : ${group.count}`)];
  if (!open) return parts;
  parts.push(el('div', { class: 'event-group' }, ...group.rows.map((row) => el('div', {
    class: 'event-group-row' + (row.level === 'info' ? '' : ` ${row.level}`) + (techTouchesScans(row) ? ' desk-tc-touch' : '') },
  el('span', { class: 'event-group-when' }, row.when), el('span', { class: 'event-group-text' }, row.text),
  el(row.lot ? 'button' : 'span', { type: row.lot ? 'button' : null, class: 'event-group-place',
    onclick: row.lot ? () => openDeskLot(row.lot) : null }, row.section || '', row.lot ? el('span', { class: 'hint' }, ' ›') : '')))));
  return parts;
}

// Fiche d'un evenement : entretien (au bureau, Items › Entretien), commande (case et pourquoi), rappel, lien
function techEventFiche(row) {
  const parts = techTaskFiche(row);
  const head = parts[0];
  const m = row.maintenance;
  const own = row.lot_maintenance;
  const actions = [];
  if (m && m.iid) {
    actions.push(el('button', { type: 'button', class: 'primary', onclick: () => deskGo(`items/entretien/${m.iid}/${m.kind}`) },
      icon('wrench'), m.verb || 'Réviser'),
    el('button', { type: 'button', class: 'secondary', onclick: () => deskGo(`items/entretien/${m.iid}/date-${m.kind}`) }, 'Saisir la date'));
  } else if (own && own.lot) {
    actions.push(el('button', { type: 'button', class: 'primary', onclick: () => deskGo(`items/entretien/lot/${own.lot}/${own.kind}`) },
      icon('wrench'), own.verb || 'Désinfecter'),
    el('button', { type: 'button', class: 'secondary', onclick: () => deskGo(`items/entretien/lot/${own.lot}/date-${own.kind}`) }, 'Saisir la date'));
  }
  const date = parseDate(row.date);
  const when = el('p', { class: 'desk-tc-when ' + (row.level || '') },
    el('span', { class: 'tag ' + (TECH_EVENT_TAGS[row.kind] || 'gray') }, row.kind_label), ' ',
    row.late ? 'En retard · ' : date ? `${row.date_label ? row.date_label + ' ' : ''}${fmtDate(row.date)} · ` : '', row.when);
  if (row.iid && showIds()) when.append(el('span', { class: 'hint' }, ` · ${row.iid}`));
  return [head, when, actions.length ? el('div', { class: 'desk-tc-actions' }, ...actions) : '', ...parts.slice(1)];
}

// ------------------------------------------------------------------------------------------------
// Volet de droite selon l'adresse

function showTechFiche() {
  const split = techView.split;
  if (!split || !split.node.isConnected) return;
  const route = parseTechRest(techView.rest);
  if (route.sub[0] === 'rappel') {
    const todo = route.sub[1] ? techTodoById(route.sub[1]) : null;
    if (route.sub[1] && !todo) {
      if (techView.tasks) split.showFiche(el('p', { class: 'desk-empty' }, 'Rappel introuvable (déjà fait ou supprimé).'));
      return;
    }
    if (!split.ficheShown() || split.node.dataset.fiche !== techView.rest) {
      split.node.dataset.fiche = techView.rest;
      split.showFiche(...techTodoForm(todo));
    }
    return;
  }
  split.node.dataset.fiche = '';
  if (techView.tab === '') {
    const row = route.sub[0] === 'tache' ? techTasks()[Number(route.sub[1])] : null;
    if (row) split.showFiche(...techTaskFiche(row));
    else if (route.sub[0] === 'tache' && techView.tasks) split.showFiche(el('p', { class: 'desk-empty' }, 'Tâche faite ou disparue de la liste.'));
    else split.clearFiche();
  } else {
    const row = route.sub[0] !== undefined && techView.events ? techView.events.events[Number(route.sub[0])] : null;
    if (row) split.showFiche(...techEventFiche(row));
    else split.clearFiche();
  }
}

// ------------------------------------------------------------------------------------------------
// Tableau de bord : dessin de web/app/dashboard-charts.js (scores, chiffres, graphes), sections et liens du bureau

const TECH_DASH_LINKS = {
  lots: ['État des lots', () => (deskHas('lots') ? deskGo('lots') : openPhone('./#lots'))],
  reports: ['Signalements ↗', () => openPhone('./#signalements')],
  depart: ['Départs ↗', () => openPhone('./#depart')],
  forecast: ['Projection du stock', () => deskGo('stock/projection')],
  stats: ['Stats de l\'année ↗', () => openPhone('./#stats')],
  purchases: ['Commandes fournisseurs', () => deskGo('commandes')],
  consumables: ['Consommables', () => deskGo('impression')],
};

// Appelee aussi par dashboard-charts.js (echelle, option, serie comparee changees)
function renderDashboard() {
  const view = $('#desk-dashboard');
  if (!view) return;
  renderTechStatus();
  const data = dash.data;
  const parts = [];
  if (dash.error) parts.push(el('p', { class: 'pin-error' }, dash.error));
  if (!data) {
    parts.push(el('p', { class: 'desk-empty' }, dash.loading ? 'Calcul du tableau de bord…' : 'Tableau de bord indisponible.'));
    view.replaceChildren(...parts);
    return;
  }
  parts.push(el('p', { class: 'hint' }, `Chiffres sur les 12 derniers mois (depuis le ${fmtDate(data.start)}), graphes à l'échelle `
    + 'choisie. Scores sur 100 : vert à partir de 75, orange de 50 à 75, rouge en dessous.'));
  const scores = dashScores(data);
  if (scores) parts.push(scores);
  if (data.alerts.length) {
    parts.push(el('section', { class: 'dash-alerts' }, el('h4', {}, 'À surveiller'),
      el('ul', { class: 'dash-lines' }, ...data.alerts.map((row) => el('li', { class: row.level }, `${row.emoji} ${row.text}`)))));
  }
  parts.push(dashChartControls());
  parts.push(el('div', { class: 'desk-tc-dash-grid' }, ...data.sections.map(techDashSection)));
  view.replaceChildren(...parts);
}

function techDashTable(table) {
  const rows = [];
  for (const row of table.rows) {
    rows.push(el('tr', { class: (row.level || '') + (row.lot ? ' clickable' : ''), title: row.help || null,
      onclick: row.lot ? () => openDeskLot(row.lot) : null },
    ...row.cells.map((cell) => el('td', {}, String(cell)))));
    if (row.help) rows.push(el('tr', { class: 'dash-help' }, el('td', { colspan: String(table.columns.length) }, el('div', { class: 'hint' }, row.help))));
  }
  return el('div', { class: 'dash-table' }, el('h5', {}, table.title),
    el('table', {}, el('thead', {}, el('tr', {}, ...table.columns.map((name) => el('th', {}, name)))), el('tbody', {}, ...rows)));
}

function techDashSection(part) {
  const open = dash.open[part.key] !== undefined ? dash.open[part.key] : true;
  const body = [el('p', { class: 'hint' }, part.help), dashTiles(part.tiles)];
  if (part.lines.length) {
    body.push(el('ul', { class: 'dash-lines' }, ...part.lines.map((row) => el('li', { class: row.level || '' }, row.emoji ? `${row.emoji} ${row.text}` : row.text))));
  }
  for (const chart of part.charts) {
    if (chart.optional && !dash.options[chart.key]) continue;
    const node = dashChart(chart);
    if (node) body.push(node);
  }
  body.push(...part.tables.map(techDashTable));
  const link = TECH_DASH_LINKS[part.link];
  if (link) body.push(el('button', { type: 'button', class: 'text-link', onclick: link[1] }, `${link[0]} →`));
  const score = part.score;
  return el('section', { class: 'dash-section', id: `dash-${part.key}` },
    el('button', { type: 'button', class: 'dash-head', 'aria-expanded': String(open),
      onclick: () => { dash.open[part.key] = !open; renderDashboard(); } },
    el('span', { class: 'fold' }, open ? '−' : '+'), el('h4', {}, `${part.emoji} ${part.title}`),
    score ? el('span', { class: 'dash-badge ' + (score.level || 'none') }, score.value == null ? '–' : String(score.value)) : null),
    open ? el('div', {}, ...body) : null);
}

// ------------------------------------------------------------------------------------------------

deskScreen('tech', {
  render: renderTechScreen,
  update: updateTechScreen,
  escape: () => {
    const route = parseTechRest(techView.rest);
    if (techView.tab === 'tableau-de-bord' || !route.sub.length) return false;
    deskGo(techView.tab ? `tech/${techView.tab}` : 'tech', { replace: true });
    return true;
  },
});

deskGotoSources.push(() => [
  { label: '🛠 À faire', hint: 'TECH', run: () => deskGo('tech') },
  { label: '🛠 À venir', hint: 'TECH', run: () => deskGo('tech/a-venir') },
  { label: '📊 Tableau de bord', hint: 'TECH', run: () => deskGo('tech/tableau-de-bord') },
  { label: '🛠 Ajouter un rappel', hint: 'TECH', run: () => deskGo('tech/rappel') },
]);
