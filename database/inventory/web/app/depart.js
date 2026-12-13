/* QRProtec - front web : departs en poste (liste en direct, creation, parcours en 6 etapes). */
'use strict';

// « Départ » (departs.py) : les departs en cours, tenus a jour en direct (WebSocket /ws/restock, message
// {"type": "departs"}), et « Créer un départ ». Un depart se fait a plusieurs : chaque scan va tout de suite au
// serveur, et tous les telephones ouverts dessus relisent le depart.
//   1. Matériel : on scanne ce qu'on prend (lot pris sans scanner, comme le VPS : ajoute a la main).
//   2. Vérifs : les lots pas verts ; le reassort est propose a la fin de chaque vérif, lot par lot.
//   3. Réassort avant de partir (depart urgent : liste de courses des lots rouges).
//   4. On part (un lot pas verifie : fortement deconseille, trace).
//   5. En poste : on note le reassort sur les lots.
//   6. Retour : reassort, consommables rescannes, puis on clot (lots en vérif recommandee).

const DEPART_STEPS = ['Matériel', 'Vérifs', 'Réassort', 'Départ', 'En poste', 'Retour'];
const DEPART_TAGS = { planned: 'blue', prep: 'orange', out: 'red', back: 'orange', closed: 'green' };
const depart = {
  index: null,      // {departs, closed, can_plan}
  id: '',           // depart ouvert
  data: null,       // son detail (depart_dict)
  options: null,    // ce que l'ecran propose : {lots, lot_types, types}
  form: null,       // creation ou modification : {id, planned, urgent, name, note, date, members, plans}
  mode: false,      // lecteur ouvert sur le depart (coin de l'ecran)
  message: null,    // dernier scan : {kind: 'ok' | 'bad' | 'info', text}
  busy: false,
  error: '',
  verifBack: null,  // vérif lancee depuis le depart : {id, name}, retour au depart une fois enregistree
  closedOpen: false,
};

const departUrl = (id) => new URL(`./?depart=${encodeURIComponent(id)}#depart`, document.baseURI).href;
const onDepartPage = () => inHome() && state.homePage === 'depart';
// scans du lecteur : pour le depart ouvert, avant de partir (pris) ou au retour (consommables qui rentrent)
const departScanning = () => onDepartPage() && depart.mode && !!depart.data && !depart.form
  && ['prep', 'out', 'back'].includes(depart.data.stage);
const departLotName = (row) => (row.hide_type || !row.lot_type_name ? row.name : `${row.name} (${row.lot_type_name})`);
const departStateText = (st) => String((st && st.label) || '').replace(/^[✔✘⚠!] */, '');

function openDepart(id, push = true) {
  depart.id = id;
  depart.data = null;
  depart.form = null;
  depart.message = null;
  if (onDepartPage()) { if (push) pushApp(departUrl(id)); departShown(); } else showHome('depart', push);
}

function openDepartIndex(push = true) {
  stopDepartScan();
  depart.id = '';
  depart.data = null;
  depart.form = null;
  if (push) pushApp(new URL('./#depart', document.baseURI).href);
  departShown();
}

function departShown() {
  if (!state.user) { renderDepartPage(); return; }
  if (depart.id) loadDepart(); else loadDeparts();
}

async function loadDeparts() {
  try {
    depart.index = await api('departs/list/', { user: badge() });
    depart.error = '';
  } catch (e) {
    depart.error = e.message;
  }
  renderDepartPage();
}

async function loadDepart(quiet = false) {
  const id = depart.id;
  try {
    const data = await api(`departs/${encodeURIComponent(id)}/`, { user: badge() });
    if (depart.id !== id) return;
    depart.data = data;
    depart.error = '';
    if (data.stage === 'prep' && !depart.options) loadDepartOptions();
  } catch (e) {
    if (depart.id !== id) return;
    if (e.status === 404) { toast('Ce départ n\'existe plus (annulé).', true); openDepartIndex(false); return; }
    if (!quiet) depart.error = e.message;
  }
  renderDepartPage();
  if (scanPick && scanPick.refresh) scanPick.refresh();
}

async function loadDepartOptions() {
  try {
    depart.options = await api('departs/options/', { user: badge(), depart: depart.id });
  } catch (e) {
    depart.options = { lots: [], lot_types: [], types: [] };
  }
  renderDepartPage();
}

// Changement annonce par le serveur (/ws/restock) : le depart ouvert, ou la liste des departs, est relu
function departsChanged(ids) {
  state.lots = null;
  if (!onDepartPage() || !state.user) return;
  if (depart.id) { if (ids.includes(depart.id)) loadDepart(true); } else if (!depart.form) loadDeparts();
}

async function departCall(action, body = {}) {
  const result = await api(`departs/${encodeURIComponent(depart.id)}/${action}/`, { user: badge(), ...body });
  if (result && result.id === depart.id) depart.data = result;
  return result;
}

async function departAction(action, body = {}, done = null) {
  if (depart.busy) return null;
  depart.busy = true;
  renderDepartPage();
  try {
    const result = await departCall(action, body);
    if (result && result.message) toast(result.message);
    if (done) done(result);
    return result;
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
    return null;
  } finally {
    depart.busy = false;
    renderDepartPage();
    if (scanPick && scanPick.refresh) scanPick.refresh();
  }
}

// -- lecteur ---------------------------------------------------------------------------------------------------------

function startDepartScan() {
  depart.mode = true;
  depart.message = null;
  document.body.classList.add('login-reader', 'depart-scan');
  $('#scan-hint').textContent = depart.data && depart.data.stage !== 'prep' ? '↩ Scannez ce qui rentre' : 'Scannez ce que vous prenez';
  startCamera();
  renderDepartPage();
}

function stopDepartScan() {
  if (scanPick) scanPick.close();
  if (!depart.mode) return;
  depart.mode = false;
  document.body.classList.remove('depart-scan');
  if (readerOpen()) closeReader();
}

async function departScanCode(scan) {
  const body = scan.kind === 'lot' ? { lot: scan.id } : { item: scan.id };
  try {
    const result = await departCall('scan', body);
    feedback.good();
    depart.message = { kind: 'ok', text: result.message || 'Scanné' };
  } catch (e) {
    feedback.bad();
    depart.message = { kind: 'bad', text: e.message };
  }
  renderDepartPage();
  if (scanPick && scanPick.refresh) scanPick.refresh();
}

// Grande fenetre de scan (etiquette d'un lot, items d'un type) : camera placee sur #lot-pick-cam, comme la grande
// fenetre de connexion. Fermee d'elle-meme quand c'est fait (done), ou par « Fermer ».
let scanPick = null; // { close, refresh }
function placeScanPickCamera() {
  const cam = $('#lot-pick-cam');
  if (!cam) return;
  const box = cam.getBoundingClientRect();
  const style = document.body.style;
  style.setProperty('--gate-left', `${box.left}px`);
  style.setProperty('--gate-top', `${box.top}px`);
  style.setProperty('--gate-width', `${box.width}px`);
  style.setProperty('--gate-height', `${box.height}px`);
}
window.addEventListener('resize', placeScanPickCamera);

// { title, text, manual: [{label, onclick}], count: () => texte du compteur, done: () => bool, doneText }
function openScanPick({ title, text, manual = [], count = null, done = null, doneText = '' }) {
  if (scanPick) scanPick.close();
  const scanning = depart.mode;
  const counter = el('b', {});
  const close = () => {
    if (!scanPick || scanPick.close !== close) return;
    scanPick = null;
    overlay.remove();
    document.body.classList.remove('lot-pick');
    if (!scanning) stopDepartScan();
    renderDepartPage();
  };
  const refresh = () => {
    if (count) counter.textContent = count();
    if (done && done()) { if (doneText) toast(doneText); close(); }
  };
  const overlay = el('div', { id: 'lot-pick', role: 'dialog', 'aria-modal': 'true' },
    el('h2', {}, title),
    text ? el('p', {}, text) : '',
    count ? el('div', { class: 'pick-progress' }, counter) : '',
    el('div', { id: 'lot-pick-cam' }),
    manual.length ? el('div', { class: 'lot-pick-manual' }, ...manual.map((row) => el('button', { type: 'button', class: 'text-link',
      onclick: () => { close(); row.onclick(); } }, row.label))) : '',
    el('button', { type: 'button', class: 'secondary lot-pick-cancel', onclick: () => close() }, 'Fermer'));
  scanPick = { close, refresh };
  document.body.append(overlay);
  document.body.classList.add('lot-pick');
  if (!depart.mode) startDepartScan();
  refresh();
  placeScanPickCamera();
}

const takenLot = (id) => !!depart.data && depart.data.lots.some((row) => row.id === id || (row.sub_ids || []).includes(id));

// Lot a prendre : son etiquette a scanner (ce qu'on veut encourager) ; lot pris sans scanner (VPS) : ajoute tout de
// suite. Un lot d'un autre depart est refuse par le serveur.
function pickLot(lot) {
  if (lot.taken) { feedback.bad(); toast(`${lot.name} : pris par le départ « ${lot.taken} ».`, true); return; }
  if (lot.no_scan) { departAction('add-lot', { lot: lot.id }); return; }
  openScanPick({
    title: `Scannez l'étiquette de ${lot.name}`,
    text: 'Le QR code collé sur le lot l\'ajoute au départ.' + (lot.parts ? ` (${lot.parts.join(', ')} : une étiquette par sac)` : ''),
    done: () => takenLot(lot.id),
    doneText: `${lot.name} ajouté au départ`,
  });
}

// Type de lot prevu (« 2 × Sac PSE ») : les lots de ce type disponibles, verts d'abord
function pickLotType(plan) {
  const lots = ((depart.options && depart.options.lots) || []).filter((lot) => lot.lot_type === plan.lot_type && !lot.taken && !takenLot(lot.id));
  const rank = { ok: 0, warn: 1, bad: 2 };
  lots.sort((a, b) => rank[a.state.kind] - rank[b.state.kind]);
  const left = () => {
    const row = depart.data.plans.find((p) => p.kind === 'lot' && p.lot_type === plan.lot_type);
    return row ? row.quantity - row.taken : 0;
  };
  openScanPick({
    title: `Scannez l'étiquette d'un ${plan.name}`,
    text: lots.length ? 'Disponibles : ' + lots.map((lot) => lot.name + (lot.state.kind === 'ok' ? '' : ` (${departStateText(lot.state).toLowerCase()})`)).join(', ') + '.'
      : 'Aucun lot de ce type disponible dans la liste : scannez celui que vous prenez.',
    manual: plan.no_scan ? lots.map((lot) => ({ label: `Prendre ${lot.name} sans scanner`, onclick: () => departAction('add-lot', { lot: lot.id }) })) : [],
    count: () => `${plan.quantity - left()}/${plan.quantity}`,
    done: () => left() <= 0,
    doneText: `${plan.name} : tout est pris`,
  });
}

// Materiel : un consommable se scanne (il sort du stock au depart, rescanne au retour) ; le materiel non
// consommable (T7, tablette) se compte a la main, sans scan
function pickType(type, wanted = 0) {
  if (!type.consumable) { departAction('count', { type: type.type, delta: 1 }); return; }
  const taken = () => (depart.data ? depart.data.items.filter((row) => row.type === type.type).reduce((sum, row) => sum + row.quantity, 0) : 0);
  const start = taken();
  openScanPick({
    title: `Scannez chaque « ${type.name} » pris`,
    text: 'Prenez-les dans le stock et scannez-les un par un.',
    count: () => (wanted ? `${taken()}/${wanted}` : `${nb(taken() - start, 'scanné', 'scannés')}`),
    done: wanted ? () => taken() >= wanted : null,
    doneText: `${type.name} : tout est pris`,
  });
}

// -- creation et modification --------------------------------------------------------------------------------------

function newDepartForm(planned = false) {
  depart.form = { id: '', planned, urgent: false, name: '', note: '', date: '', members: [], plans: [] };
  if (planned && !depart.options) loadDepartOptions();
  pushDepartForm();
  renderDepartPage(true);
}

function editDepartForm() {
  const data = depart.data;
  depart.form = { id: data.id, planned: data.stage === 'planned', urgent: data.urgent, name: data.name, note: data.note,
    date: data.date || '', members: data.members.map((m) => ({ ...m })), before: data.members.map((m) => m.matricule),
    plans: data.plans.map((p) => ({ kind: p.kind, id: p.kind === 'lot' ? p.lot_type : p.type, name: p.name, quantity: p.quantity })) };
  if (!depart.options) loadDepartOptions();
  pushDepartForm();
  renderDepartPage(true);
}

// formulaire = un ecran : entree d'historique (meme adresse), « ← Retour » et le bouton retour d'Android le ferment
function pushDepartForm() {
  pushApp(location.href, { departForm: true });
}
function closeDepartForm() {
  appBack(() => { depart.form = null; renderDepartPage(true); });
}

async function saveDepartForm() {
  const form = depart.form;
  if (depart.busy) return;
  if (form.planned && !form.date) { toast('Choisissez la date du départ prévu.', true); return; }
  const plans = form.plans.map((p) => (p.kind === 'lot' ? { lot_type: p.id, quantity: p.quantity } : { type: p.id, quantity: p.quantity }));
  const body = { name: form.name, note: form.note };
  if (canPlanDepart()) body.urgent = form.urgent;
  if (form.planned) Object.assign(body, { date: form.date, plans });
  depart.busy = true;
  renderDepartPage(true);
  try {
    let result;
    if (form.id) {
      const now = form.members.map((m) => m.matricule);
      if (form.planned) {
        body.add = now.filter((m) => !form.before.includes(m));
        body.remove = form.before.filter((m) => !now.includes(m));
      }
      result = await api(`departs/${encodeURIComponent(form.id)}/update/`, { user: badge(), ...body });
    } else {
      if (form.planned) Object.assign(body, { planned: true, members: form.members.map((m) => m.matricule) });
      result = await api('departs/', { user: badge(), ...body });
    }
    depart.form = null;
    depart.busy = false;
    toast(form.id ? 'Départ modifié.' : form.planned ? `Départ prévu ${fmtListDate(result.date).replace('📅 ', '')}.` : 'Départ créé : scannez ce que vous prenez.');
    depart.data = result;
    // l'entree du formulaire disparait : modification, retour au départ (rechargé) ; creation, le départ la remplace
    if (history.state && history.state.departForm) {
      if (form.id) history.back();
      else { replaceApp(departUrl(result.id)); openDepart(result.id, false); }
    } else openDepart(result.id);
    if (!form.id && !form.planned) startDepartScan();
  } catch (e) {
    depart.busy = false;
    toast(e.message, true);
    renderDepartPage(true);
  }
}

// « Créer un départ » non prévu : créé tout de suite, sans formulaire, nommé « Départ du <date> » par le serveur, avec
// le secouriste connecté dedans ; le nom et la note se changent ensuite par « Modifier ».
async function quickDepart(urgent = false) {
  if (depart.busy) return;
  depart.busy = true;
  try {
    const body = { user: badge() };
    if (urgent) body.urgent = true;
    const result = await api('departs/', body);
    depart.busy = false;
    toast(`${result.name} créé : scannez ce que vous prenez.`);
    depart.data = result;
    openDepart(result.id);
    startDepartScan();
  } catch (e) {
    depart.busy = false;
    toast(e.message, true);
    renderDepartPage(true);
  }
}

const canPlanDepart = () => !!(depart.index ? depart.index.can_plan : depart.data && depart.data.can_plan);

function departForm() {
  const form = depart.form;
  const redraw = () => renderDepartPage(true);
  const field = (label, input) => el('label', { class: 'field' }, label, input);
  const parts = [
    el('button', { type: 'button', class: 'text-link', onclick: closeDepartForm }, '← Retour'),
    el('h3', {}, form.id ? 'Modifier le départ' : form.planned ? 'Prévoir un départ' : 'Créer un départ'),
    field('Nom (facultatif)', el('input', { type: 'text', value: form.name, maxlength: '80', placeholder: 'ex : Poste du marathon',
      oninput: (event) => { form.name = event.target.value; } })),
  ];
  if (form.planned) {
    parts.push(field('Date du départ', el('input', { type: 'date', value: form.date, min: new Date().toISOString().slice(0, 10),
      oninput: (event) => { form.date = event.target.value; } })));
  }
  parts.push(field('Note (facultatif)', el('textarea', { rows: '2', maxlength: '500', placeholder: 'Lieu, horaires, consignes…',
    oninput: (event) => { form.note = event.target.value; } }, form.note)));
  if (canPlanDepart()) {
    parts.push(el('label', { class: 'check depart-urgent-check' + (form.urgent ? ' on' : '') },
      el('input', { type: 'checkbox', checked: form.urgent || null, onchange: (event) => { form.urgent = event.target.checked; redraw(); } }),
      el('span', {}, el('b', {}, '🚨 Départ urgent'),
        el('small', {}, "À cocher seulement pour un déclenchement urgent. Pas de vérif pour les lots orange ; les lots "
          + 'rouges (périmés, signalés, réassort pas fait) ont leur liste de courses tout de suite et une vérif quand même.'))));
  }
  if (form.planned) {
    parts.push(el('h3', {}, 'Secouristes'));
    if (form.members.length) {
      parts.push(el('ul', { class: 'list' }, ...form.members.map((member) => el('li', { class: 'static' },
        el('div', { class: 'main' }, el('div', { class: 'name' }, member.name)),
        el('button', { type: 'button', class: 'list-remove', 'aria-label': 'Retirer', title: 'Retirer du départ',
          onclick: () => { form.members = form.members.filter((m) => m !== member); redraw(); } }, '✕')))));
    }
    parts.push(memberPicker(new Set(form.members.map((m) => m.matricule)), (user) => { form.members.push(user); redraw(); }),
      el('p', { class: 'hint' }, 'Ils verront « Vous faites partie de ce départ ».'));
    parts.push(el('h3', {}, 'Matériel prévu'));
    if (form.plans.length) {
      parts.push(el('ul', { class: 'list' }, ...form.plans.map((plan) => el('li', { class: 'static' },
        el('div', { class: 'main' }, el('div', { class: 'name' }, plan.name),
          el('div', { class: 'sub' }, plan.kind === 'lot' ? 'type de lot' : 'matériel')),
        qtyStepper(plan),
        el('button', { type: 'button', class: 'list-remove', 'aria-label': 'Retirer', title: 'Retirer',
          onclick: () => { form.plans = form.plans.filter((p) => p !== plan); redraw(); } }, '✕')))));
    }
    const options = depart.options;
    const items = options ? [
      ...options.lot_types.map((row) => ({ key: row.type, label: row.name, description: row.description, kind: { id: 'lot-type', label: 'Lot', order: 0 }, row, plan: 'lot' })),
      ...options.types.map((row) => ({ key: row.type, label: row.name, description: row.description, kind: { id: 'type', label: 'Matériel', order: 1 }, row, plan: 'item' })),
    ] : [];
    parts.push(searchPicker(options ? '＋ Ajouter : type de lot ou matériel…' : 'Chargement…', items, (item) => {
      const same = form.plans.find((p) => p.kind === item.plan && p.id === item.row.type);
      if (same) same.quantity += 1; else form.plans.push({ kind: item.plan, id: item.row.type, name: item.row.name, quantity: 1 });
      redraw();
    }));
    parts.push(el('p', { class: 'hint' }, 'Le plus souvent des types (« 2 Sac PSE ») : ceux qui partent prennent les lots disponibles.'));
  }
  parts.push(el('button', { type: 'button', class: 'primary depart-save', disabled: depart.busy || null, onclick: saveDepartForm },
    depart.busy ? 'Enregistrement…' : form.id ? 'Enregistrer' : form.planned ? 'Prévoir le départ' : 'Créer le départ'));
  return parts;
}

// Quantite : petits − et + de part et d'autre du chiffre, qui reste modifiable au clavier
function qtyStepper(row, onChange = null, max = 999) {
  const clamp = (value) => Math.max(1, Math.min(max, value));
  const set = (value) => { row.quantity = clamp(value); if (onChange) onChange(row.quantity); };
  const input = el('input', { type: 'number', class: 'list-qty', min: '1', max: String(max), value: String(row.quantity), 'aria-label': 'Quantité',
    inputmode: 'numeric', enterkeyhint: 'done',
    oninput: (event) => { if (!onChange) set(parseInt(event.target.value, 10) || 1); },
    onkeydown: (event) => { if (event.key === 'Enter') { event.preventDefault(); event.target.blur(); } },
    onchange: (event) => { if (onChange) set(parseInt(event.target.value, 10) || 1); event.target.value = String(row.quantity); } });
  const step = (delta, label) => el('button', { type: 'button', class: 'list-qty-step', 'aria-label': label, tabindex: '-1',
    onmousedown: (event) => event.preventDefault(),
    onclick: () => { set((row.quantity || 1) + delta); input.value = String(row.quantity); } }, delta < 0 ? '−' : '+');
  return el('div', { class: 'list-qty-box' }, step(-1, 'Un de moins'), input, step(1, 'Un de plus'));
}

// -- liste des departs ----------------------------------------------------------------------------------------------

function departStepper(data) {
  const current = data.step >= 7 ? 7 : data.step;
  return el('ol', { class: 'depart-steps' }, ...DEPART_STEPS.map((label, index) => {
    const n = index + 1;
    const cls = current > n ? 'done' : current === n ? 'now' : '';
    return el('li', { class: cls, title: label }, el('b', {}, current > n ? '✓' : String(n)), el('span', {}, label));
  }));
}

// Carte d'un depart dans la liste : une carte claire (fond blanc, coins ronds, filet de la couleur de son etape), plus
// de cadre noir (Hippolyte, 2026-12-05) ; le depart du secouriste connecte sur fond marine pale
function departCard(row) {
  // départ non prévu (sans date) en préparation : « maintenant »
  const when = row.stage === 'planned' ? (row.today ? 'aujourd\'hui' : row.date ? fmtListDate(row.date).replace('📅 ', '') : '')
    : row.stage === 'prep' && !row.date ? 'maintenant' : '';
  const kind = row.late ? 'red' : DEPART_TAGS[row.stage] || 'blue';
  const current = row.step >= 7 ? 7 : row.step;
  return el('li', { class: `depart-card ${kind}` + (row.late ? ' late' : '') + (row.member ? ' mine' : ''), onclick: () => openDepart(row.id) },
    el('div', { class: 'depart-card-head' },
      el('div', { class: 'name' }, row.urgent ? '🚨 ' : '', row.name),
      el('span', { class: 'tag ' + kind }, row.stage_label)),
    el('div', { class: 'sub' }, [when, row.stage === 'planned' ? '' : row.step_label, row.lots.length ? nb(row.lots.length, 'lot') : ''].filter(Boolean).join(' · ')),
    row.stage !== 'planned' ? el('div', { class: 'depart-card-steps', 'aria-hidden': 'true' },
      ...DEPART_STEPS.map((label, i) => el('i', { class: current > i + 1 ? 'done' : current === i + 1 ? 'now' : '' }))) : '',
    row.members.length ? el('div', { class: 'sub depart-members' }, '👥 ' + row.members.map((m) => m.name).join(', ')) : '',
    row.member ? el('div', { class: 'depart-mine' }, '👤 Vous faites partie de ce départ') : '',
    row.late ? el('div', { class: 'sub depart-late' }, '⏰ Parti depuis plus de 24 h : à clore au retour') : '');
}

// Liste des departs : en haut, au-dessus des boutons, le depart prevu aujourd'hui du secouriste connecte puis les
// departs en cours (les siens d'abord) ; sous les boutons, les departs prevus des autres jours (Hippolyte, 2026-12-05)
function departIndex() {
  const index = depart.index;
  if (!index) return [el('p', { class: 'hint' }, depart.error || 'Chargement des départs…')];
  const parts = [];
  const top = index.departs.filter((row) => row.top);
  const later = index.departs.filter((row) => !row.top);
  if (top.length) parts.push(el('ul', { class: 'depart-cards' }, ...top.map(departCard)));
  parts.push(el('button', { type: 'button', class: 'primary depart-new', disabled: depart.busy || null, onclick: () => quickDepart(false) }, '🎒 Créer un départ'));
  if (index.can_plan) {
    parts.push(el('button', { type: 'button', class: 'secondary depart-new', onclick: () => newDepartForm(true) }, '📅 Prévoir un départ'));
    parts.push(el('button', { type: 'button', class: 'secondary depart-new', disabled: depart.busy || null, onclick: () => quickDepart(true) }, '🚨 Départ urgent (seulement en déclenchement urgent)'));
  }
  if (later.length) parts.push(el('h3', {}, 'Prévus'), el('ul', { class: 'depart-cards' }, ...later.map(departCard)));
  if (!index.departs.length) parts.push(el('p', { class: 'hint' }, 'Aucun départ en cours. « Créer un départ », puis scannez ce que vous prenez.'));
  if (index.closed.length) {
    parts.push(el('button', { type: 'button', class: 'text-link depart-closed-toggle', onclick: () => { depart.closedOpen = !depart.closedOpen; renderDepartPage(true); } },
      `${depart.closedOpen ? '[−]' : '[+]'} Départs clos (${index.closed.length})`));
    if (depart.closedOpen) {
      parts.push(el('ul', { class: 'list' }, ...index.closed.map((row) => el('li', { onclick: () => openDepart(row.id) },
        el('div', { class: 'main' }, el('div', { class: 'name' }, (row.urgent ? '🚨 ' : '') + row.name),
          el('div', { class: 'sub' }, 'clos ' + fmtDateTime(row.closed))),
        el('span', { class: 'tag green' }, 'Clos')))));
    }
  }
  return parts;
}

// -- detail d'un depart ----------------------------------------------------------------------------------------------

// Vérif d'un lot du depart : le compte rendu (et le reassort de fin de vérif) puis retour au depart
async function verifFromDepart(lot) {
  if (!depart.data) return;
  const back = { id: depart.data.id, name: depart.data.name };
  // lots du depart pris en scannant leur etiquette : elle n'est pas redemandee a la vérif sans ambiguite
  const labels = (depart.data.lots || []).filter((row) => !row.manual
    && (row.id === lot || (row.sub_ids || []).includes(lot))).map((row) => row.id);
  stopDepartScan();
  watchStop();
  document.body.classList.remove('home-mode', 'login-reader');
  state.homePage = 'scan';
  depart.verifBack = back;
  await launchVerif(lot, '');
  if (state.lot && labels.length) { state.departLabels = labels; save(); render(); }
}

async function notesFromDepart(id) {
  if (!depart.data) return;
  const back = { id: depart.data.id, name: depart.data.name };
  await openFiche('lot', id);
  if (fiche.lot && fiche.lot.id === id) openNotes(fiche.lot, back);
}

async function restockFromDepart(id) {
  if (!depart.data) return;
  const back = { id: depart.data.id, name: depart.data.name };
  await openFiche('lot', id);
  if (!fiche.lot || fiche.lot.id !== id || $('#fiche-restock').hidden) return;
  await startRestock(fiche.lot);
  // reassort fait ou quitte : retour au depart (leaveRestock), pas a la fiche du lot
  if (restockModeActive()) depart.verifBack = back;
}

function departLotRow(data, row) {
  const st = row.state || { kind: 'ok', label: '' };
  const prep = data.stage === 'prep';
  const sub = [row.lot_type_name && !row.hide_type ? row.lot_type_name : '', row.sub_lots.length ? row.sub_lots.join(', ') : '',
    row.manual ? 'pris sans scanner' : '', row.added_by ? `par ${row.added_by}` : ''].filter(Boolean).join(' · ');
  const children = [];
  if (prep && !row.verifs.length && !(row.shopping && row.shopping.length)) {
    children.push(el('div', { class: 'sub depart-plan-verif ok' }, row.is_sealed ? '✓ Scellé : pas de vérif à faire' : '✓ Pas de vérif à faire avant de partir'));
  }
  if (prep) {
    row.verifs.forEach((verif) => children.push(el('button', { type: 'button', class: 'warning depart-verif',
      onclick: (event) => { event.stopPropagation(); verifFromDepart(verif.id); } },
    icon('verif'), `Faire la vérif de ${verif.name}`)));
    if (row.shopping && row.shopping.length) {
      children.push(el('div', { class: 'depart-shopping' }, el('b', {}, '🛒 À prendre au stock (départ urgent)'),
        el('ul', {}, ...row.shopping.map((need) => el('li', {}, `${need.quantity} × ${need.type_name}`,
          el('small', {}, ` (${need.reasons.join(', ')})`))))));
    }
  }
  if (data.stage === 'out' || data.stage === 'back') {
    if (row.notes.length) {
      children.push(el('ul', { class: 'depart-notes' }, ...row.notes.map((note) => el('li', {}, `${note.quantity} × ${note.type_name}`
        + (note.lot !== row.id ? ` (${note.lot_name})` : '')))));
    }
    const buttons = [el('button', { type: 'button', onclick: (event) => { event.stopPropagation(); notesFromDepart(row.id); } },
      icon('restock'), row.restock_todo ? 'Noter du réassort en plus' : 'Noter le réassort')];
    if (data.stage === 'back' && row.restock_todo) {
      buttons.push(el('button', { type: 'button', class: 'warning', onclick: (event) => { event.stopPropagation(); restockFromDepart(row.id); } },
        icon('restock'), `Faire le réassort (${nb(row.restock_todo, 'objet')})`));
    }
    children.push(el('div', { class: 'actions depart-lot-actions' }, ...buttons));
  }
  return el('li', { class: 'depart-lot ' + st.kind, onclick: () => openFiche('lot', row.id) },
    el('div', { class: 'main' },
      el('div', { class: 'name' }, row.name),
      sub ? el('div', { class: 'sub' }, sub) : '',
      row.unverified ? el('div', { class: 'sub depart-late' }, `⚠ Parti sans vérif (${row.unverified_state})`) : '',
      ...children),
    el('span', { class: 'lot-state ' + st.kind }, stateBadge(st.kind), departStateText(st)),
    prep ? el('button', { type: 'button', class: 'list-remove', 'aria-label': 'Retirer du départ', title: 'Retirer du départ',
      disabled: depart.busy || null, onclick: (event) => { event.stopPropagation(); departAction('remove-lot', { lot: row.id }); } }, '✕') : '');
}

function departItemRows(data) {
  const prep = data.stage === 'prep';
  const groups = new Map();
  data.items.forEach((row) => {
    const key = row.consumable ? 'c:' + row.type : 'n:' + row.type;
    if (!groups.has(key)) groups.set(key, { ...row, rows: [] });
    groups.get(key).rows.push(row);
  });
  return [...groups.values()].map((group) => {
    if (!group.consumable) {
      const row = group.rows[0];
      return el('li', { class: 'static' },
        el('div', { class: 'main' }, el('div', { class: 'name' }, group.type_name), el('div', { class: 'sub' }, 'sans scan (non consommable)')),
        prep ? qtyStepper({ quantity: row.quantity }, (quantity) => departAction('count', { type: row.type, quantity }))
          : el('b', { class: 'list-count' }, `× ${row.quantity}`),
        prep ? el('button', { type: 'button', class: 'list-remove', 'aria-label': 'Retirer', title: 'Retirer du départ',
          onclick: () => departAction('remove-item', { row: row.row }) }, '✕') : '');
    }
    const back = group.rows.filter((row) => row.returned).length;
    const total = group.rows.length;
    return el('li', { class: 'static' + (!prep && back < total ? ' warn' : '') },
      el('div', { class: 'main' }, el('div', { class: 'name' }, group.type_name),
        el('div', { class: 'sub' }, prep ? 'consommable scanné' : data.stage === 'closed' ? `${back} rentré${back > 1 ? 's' : ''}`
          : back < total ? `${total - back} à rescanner au retour` : 'tout est rentré')),
      el('b', { class: 'list-count' + (!prep && back >= total ? ' done' : '') }, prep ? `× ${total}` : `${back}/${total}`),
      prep ? el('button', { type: 'button', class: 'list-remove', 'aria-label': 'Retirer un', title: 'Retirer un (remis en stock)',
        onclick: () => departAction('remove-item', { row: group.rows[group.rows.length - 1].row }) }, '✕') : '');
  });
}

function departPlans(data) {
  if (!data.plans.length) return [];
  const options = depart.options || { types: [] };
  return [el('h3', {}, 'Matériel prévu'), el('ul', { class: 'list' }, ...data.plans.map((plan) => {
    const done = plan.taken >= plan.quantity;
    const click = data.stage !== 'prep' || done ? null : plan.kind === 'lot' ? () => pickLotType(plan)
      : () => pickType(options.types.find((t) => t.type === plan.type) || { type: plan.type, name: plan.name, consumable: plan.consumable }, plan.quantity);
    return el('li', { class: (click ? '' : 'static ') + (done ? 'ok' : ''), onclick: click },
      el('div', { class: 'main' }, el('div', { class: 'name' }, plan.name), ...departPlanSub(data, plan, done)),
      el('b', { class: 'list-count' + (done ? ' done' : '') }, `${plan.taken}/${plan.quantity}`));
  }))];
}

// Sous-titre d'une ligne du materiel prevu : ce qu'il reste a faire (scanner, toucher pour prendre), et pour les lots
// deja pris, lesquels et s'il leur faut une vérif avant de partir, dit en clair (Hippolyte, 2026-12-05)
function departPlanSub(data, plan, done) {
  const lines = [];
  if (plan.kind === 'lot') {
    const taken = plan.lots || [];
    if (taken.length) {
      lines.push(el('div', { class: 'sub' }, taken.map((lot) => lot.name + (lot.manual ? ' pris sans scanner' : ' pris')).join(', ')));
      if (data.stage === 'prep') {
        const verifs = taken.flatMap((lot) => lot.verifs);
        lines.push(verifs.length ? el('div', { class: 'sub depart-plan-verif warn' }, `Vérif à faire avant de partir : ${verifs.join(', ')}`)
          : el('div', { class: 'sub depart-plan-verif ok' }, '✓ Pas de vérif à faire'));
      }
    }
    if (!done && data.stage === 'prep') {
      lines.push(el('div', { class: 'sub' }, plan.no_scan ? 'Touchez ici pour le prendre (sans scanner)' : 'Scannez son étiquette'));
    } else if (!done) {
      lines.push(el('div', { class: 'sub' }, plan.no_scan ? 'pris d\'office au début du départ, sans scanner' : 'à scanner au départ'));
    }
  } else if (!done) {
    lines.push(el('div', { class: 'sub' }, plan.consumable ? 'à scanner' : 'sans scan : touchez pour compter'));
  }
  return lines;
}

// Ce qu'on peut prendre : mis en avant en boutons, le reste par la recherche (un scan prend aussi ce qui est masque)
function departAdd() {
  const options = depart.options;
  if (!options) return [el('p', { class: 'hint' }, 'Chargement du matériel…')];
  const lots = options.lots.filter((lot) => !takenLot(lot.id));
  const featuredLots = lots.filter((lot) => lot.featured && !lot.taken).slice(0, 8);
  const featuredTypes = options.types.filter((type) => type.featured).slice(0, 8);
  const chip = (label, sub, cls, onclick) => el('button', { type: 'button', class: 'depart-chip ' + cls, onclick },
    el('span', {}, label), sub ? el('small', {}, sub) : '');
  const items = [
    ...lots.map((lot) => ({ key: lot.lot_type_name + (isAdmin() ? ' ' + lot.id : ''), label: lot.name, description: lot.description,
      sub: lot.taken ? `pris (${lot.taken})` : departStateText(lot.state).toLowerCase(), kind: { id: 'lot', label: 'Lot', order: 0 }, pick: () => pickLot(lot) })),
    ...options.types.map((type) => ({ key: type.type, label: type.name, description: type.description,
      kind: { id: 'type', label: 'Matériel', order: 1 }, pick: () => pickType(type) })),
  ];
  return [
    el('h3', {}, 'Prendre'),
    featuredLots.length ? el('div', { class: 'depart-chips' }, ...featuredLots.map((lot) => chip(lot.name,
      lot.no_scan ? 'sans scanner' : departStateText(lot.state).toLowerCase(), lot.state.kind, () => pickLot(lot)))) : '',
    featuredTypes.length ? el('div', { class: 'depart-chips' }, ...featuredTypes.map((type) => chip(type.name,
      type.consumable ? 'à scanner' : '+1 sans scan', 'type', () => pickType(type)))) : '',
    searchPicker('🔍 Rechercher un lot ou du matériel…', items, (item) => item.pick()),
  ];
}

// « Partir » : des vérifs pas faites → fortement deconseille, « Faire les vérifs » en grand, « Partir quand meme »
// en petit et en rouge (trace sur le depart et dans le journal)
async function departLeave(force = false) {
  if (depart.busy) return;
  depart.busy = true;
  renderDepartPage();
  try {
    const result = await departCall('leave', { force });
    depart.busy = false;
    stopDepartScan();
    feedback.good();
    toast('Bon poste ! Notez le réassort sur les lots pendant le poste.'
      + (result.refused && result.refused.length ? ` Plus en stock, pas pris : ${result.refused.join(', ')}.` : ''));
  } catch (e) {
    depart.busy = false;
    if (e.status === 409 && e.data && e.data.confirm) {
      feedback.warn();
      const lots = e.data.lots || [];
      const missing = e.data.missing || [];
      const body = [];
      if (missing.length) {
        body.push(el('b', {}, 'Matériel prévu pas pris :'), el('ul', { class: 'depart-unverified' },
          ...missing.map((plan) => el('li', {}, el('b', {}, plan.name), ` : ${plan.taken}/${plan.quantity}`))));
      }
      if (lots.length) {
        body.push(missing.length ? el('b', {}, 'Lots pas vérifiés :') : '', el('ul', { class: 'depart-unverified' },
          ...lots.map((lot) => el('li', {}, el('b', {}, lot.name), ' : ' + departStateText(lot.state)))));
      }
      const choices = lots.length ? [{ label: 'Faire les vérifs', value: 'verif', cls: 'primary' }] : [{ label: 'Prendre le matériel prévu', value: 'take', cls: 'primary' }];
      choices.push({ label: lots.length ? 'Partir quand même (sera noté)' : 'Partir sans', value: 'force', cls: 'danger small-danger' });
      const choice = await askDialog({
        title: lots.length ? '⚠ Des lots ne sont pas vérifiés' : '⚠ Du matériel prévu n\'est pas pris',
        text: lots.length ? 'Partir avec un lot pas vérifié, c\'est risquer de manquer de matériel en intervention. Faites leur vérif avant de partir.'
          : 'Ce matériel est prévu pour ce départ. Prenez-le, ou partez sans s\'il ne vient pas.',
        body: el('div', {}, ...body),
        choices,
      });
      if (choice === 'verif' && lots.length) verifFromDepart(lots[0].id);
      else if (choice === 'force' && (!lots.length || await confirmDialog('Partir sans vérif ?', 'Le départ garde la trace des lots partis sans vérif, et le TECH le verra.', 'Partir quand même', 'danger'))) departLeave(true);
    } else {
      feedback.bad();
      toast(e.message, true);
    }
  }
  renderDepartPage();
}

async function departClose() {
  let preview;
  try {
    preview = await departCall('close-preview');
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const lines = [];
  if (preview.lots.length) lines.push(el('li', {}, `${nb(preview.lots.length, 'lot passe', 'lots passent')} en vérif recommandée : ${preview.lots.join(', ')}.`));
  if (preview.restock.length) lines.push(el('li', {}, `Réassort encore à faire : ${preview.restock.join(', ')} (reste orange).`));
  if (preview.used.length) lines.push(el('li', {}, `${nb(preview.used.length, 'consommable pas rescanné', 'consommables pas rescannés')}, ${pl(preview.used.length, 'compté utilisé', 'comptés utilisés')} : ${preview.used.join(', ')}.`));
  const ok = await askDialog({ title: `Clore « ${depart.data.name} » ?`, text: 'Le réassort est fait et le matériel est rangé ?',
    body: lines.length ? el('ul', {}, ...lines) : '', choices: [{ label: 'Clore le départ', value: true, cls: 'primary' }] });
  if (!ok) return;
  stopDepartScan();
  departAction('close', {}, () => { feedback.good(); toast('Départ clos. Merci !'); });
}

async function departCancel() {
  if (!await confirmDialog(`Annuler « ${depart.data.name} » ?`, 'Rien n\'est encore parti : le départ disparaît pour tout le monde.', 'Annuler le départ', 'danger')) return;
  try {
    await departCall('cancel');
    toast('Départ annulé.');
    stopDepartScan();
    departBack(); // retour en arriere : l'entree du depart annule ne reste pas dans l'historique
  } catch (e) {
    toast(e.message, true);
  }
}

// Retour a la liste des departs : retour du navigateur, sinon (lien direct) la liste remplace le depart
function departBack() {
  appBack(() => {
    openDepartIndex(false);
    history.replaceState(null, '', new URL('./#depart', document.baseURI).href);
  });
}

function departScanBar(data, label) {
  return el('div', { class: 'depart-scanbar' },
    el('button', { type: 'button', class: depart.mode ? 'secondary' : 'primary', onclick: () => (depart.mode ? stopDepartScan() : startDepartScan()) },
      icon('camera'), depart.mode ? 'Arrêter le scan' : label),
    depart.message ? el('div', { class: 'banner ' + (depart.message.kind === 'bad' ? 'bad' : depart.message.kind === 'ok' ? 'ok' : 'info') }, depart.message.text) : '');
}

function departDetail() {
  const data = depart.data;
  if (!data) return [el('p', { class: 'hint' }, depart.error || 'Chargement du départ…')];
  const parts = [
    el('button', { type: 'button', class: 'text-link', onclick: departBack }, '← Tous les départs'),
    el('h3', { class: 'depart-title' }, data.urgent ? '🚨 ' : '', data.name, el('span', { class: 'tag ' + (DEPART_TAGS[data.stage] || 'blue') }, data.stage_label)),
  ];
  if (data.stage !== 'planned') parts.push(departStepper(data));
  if (data.urgent && data.stage === 'prep') parts.push(el('div', { class: 'banner bad' }, '🚨 Départ urgent : pas de vérif pour les lots orange, liste de courses pour les lots rouges (vérif quand même).'));
  if (data.member) parts.push(el('p', { class: 'depart-mine' }, '👤 Vous faites partie de ce départ'));
  if (data.late) parts.push(el('div', { class: 'banner bad' }, '⏰ Parti depuis plus de 24 h : le TECH est prévenu. Clôturez-le au retour.'));
  const info = [data.date && data.stage === 'planned' ? fmtListDate(data.date) : '', data.created_by ? `créé par ${data.created_by}` : '',
    data.members.length ? 'secouristes : ' + data.members.map((m) => m.name).join(', ') : ''].filter(Boolean).join(' · ');
  if (info) parts.push(el('p', { class: 'hint' }, info));
  if (data.note) parts.push(el('p', { class: 'list-note' }, data.note));
  const buttons = [];
  if (data.stage === 'planned') {
    parts.push(...departPlans(data));
    buttons.push(el('button', { type: 'button', class: 'primary', onclick: () => departAction('start', {}, () => startDepartScan()) }, '🎒 Commencer le départ'));
    if (data.can_plan) buttons.push(el('button', { type: 'button', onclick: editDepartForm }, 'Modifier'));
  } else if (data.stage === 'prep') {
    parts.push(departScanBar(data, 'Scanner ce que vous prenez'));
    parts.push(...departPlans(data));
    parts.push(el('h3', {}, data.lots.length ? `Lots pris (${data.lots.length})` : 'Lots pris'));
    parts.push(data.lots.length ? el('ul', { class: 'list' }, ...data.lots.map((row) => departLotRow(data, row)))
      : el('p', { class: 'hint' }, 'Scannez l\'étiquette de chaque lot pris. Un lot pris sans scanner (VPS) s\'ajoute avec « Prendre ».'));
    if (data.items.length) parts.push(el('h3', {}, 'Matériel en plus'), el('ul', { class: 'list' }, ...departItemRows(data)));
    parts.push(...departAdd());
    const pending = data.verif_count;
    const missing = (data.missing || []).reduce((sum, plan) => sum + plan.quantity - plan.taken, 0);
    const left = [missing ? nb(missing, 'prévu pas pris', 'prévus pas pris') : '', pending ? nb(pending, 'vérif à faire', 'vérifs à faire') : ''].filter(Boolean).join(', ');
    parts.push(el('div', { class: 'depart-go' },
      el('button', { type: 'button', class: left ? 'warning' : 'primary', disabled: depart.busy || (!data.lots.length && !data.items.length) || null,
        onclick: () => departLeave(false) }, left ? `Partir (${left})` : '🚑 Partir')));
    if (data.can_plan) buttons.push(el('button', { type: 'button', onclick: editDepartForm }, 'Modifier'));
  } else if (data.stage === 'out') {
    parts.push(el('div', { class: 'banner info' }, `🚑 En poste depuis ${fmtDateTime(data.left)} : notez sur chaque lot le matériel utilisé.`));
    parts.push(el('h3', {}, 'Lots'), el('ul', { class: 'list' }, ...data.lots.map((row) => departLotRow(data, row))));
    if (data.items.length) parts.push(el('h3', {}, 'Matériel en plus'), el('ul', { class: 'list' }, ...departItemRows(data)));
    parts.push(el('div', { class: 'depart-go' }, el('button', { type: 'button', class: 'primary', disabled: depart.busy || null,
      onclick: () => departAction('back', {}, () => { if (data.to_return) startDepartScan(); }) }, '🏠 On est rentrés')));
  } else if (data.stage === 'back') {
    parts.push(el('div', { class: 'banner info' }, 'Retour : faites le réassort de chaque lot, rescannez les consommables, rangez, puis clôturez.'));
    if (data.to_return) parts.push(departScanBar(data, `Scanner ce qui rentre (${data.to_return})`));
    parts.push(el('h3', {}, data.restock_todo ? `Lots (réassort : ${nb(data.restock_todo, 'objet')})` : 'Lots'),
      el('ul', { class: 'list' }, ...data.lots.map((row) => departLotRow(data, row))));
    if (data.items.length) parts.push(el('h3', {}, 'Matériel en plus'), el('ul', { class: 'list' }, ...departItemRows(data)));
    parts.push(el('div', { class: 'depart-go' }, el('button', { type: 'button', class: 'primary', disabled: depart.busy || null, onclick: departClose }, '✔ Clore le départ')));
  } else {
    parts.push(el('div', { class: 'banner ok' }, `Clos ${fmtDateTime(data.closed)}${data.closed_by ? ` par ${data.closed_by}` : ''}.`));
    parts.push(el('h3', {}, 'Lots'), el('ul', { class: 'list' }, ...data.lots.map((row) => departLotRow(data, row))));
    if (data.items.length) parts.push(el('h3', {}, 'Matériel en plus'), el('ul', { class: 'list' }, ...departItemRows(data)));
  }
  if (data.can_cancel) buttons.push(el('button', { type: 'button', class: 'text-link danger-link', onclick: departCancel }, 'Annuler ce départ'));
  if (buttons.length) parts.push(el('div', { class: 'list-buttons' }, ...buttons));
  return parts;
}

function renderDepartPage(force = false) {
  const view = $('#home-depart');
  if (!view || !onDepartPage()) return;
  // saisie en cours (recherche, nom) : la page n'est pas redessinee sous le clavier, sauf demande
  const active = document.activeElement;
  if (!force && active && view.contains(active) && ['INPUT', 'TEXTAREA'].includes(active.tagName)) return;
  let parts;
  if (!state.user) {
    parts = [
      el('p', { class: 'hint' }, 'Connectez-vous pour voir les départs en cours ou en créer un.'),
      el('button', { type: 'button', class: 'primary', onclick: () => openReader('depart') }, 'Scanner ma carte de connexion'),
      el('button', { type: 'button', class: 'secondary list-gap', onclick: () => { pendingAfterLogin = 'depart'; loginAction = null; openNameLogin(); } },
        'Sans carte : nom et code PIN'),
    ];
  } else if (depart.form) parts = departForm();
  else if (depart.id) parts = departDetail();
  else parts = departIndex();
  view.classList.toggle('with-go', !!(depart.id && depart.data && !depart.form && ['prep', 'out', 'back'].includes(depart.data.stage)));
  view.replaceChildren(...parts);
}
