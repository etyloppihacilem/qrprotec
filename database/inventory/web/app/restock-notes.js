/* QRProtec - front web : reassort note en poste (« Noter le réassort », « Faire le réassort »), vérif en cours
 * signalee sur les fiches, boutons « Vérif nécessaire » et « Vérif recommandée » de la gestion et des admins.
 */
'use strict';

// Pendant le poste, chacun note ce qu'il a utilise dans un lot (liste partagee par lot, un type d'item par ligne). La
// liste est suivie en direct par tous les fronts connectes (WebSocket /ws/restock : le serveur signale le changement,
// on relit le lot). Un lot avec une liste est orange « Réassort à faire » ; sur sa fiche, « Faire la vérif » se coupe
// en deux et laisse la place a « Faire le réassort » : meme ecran de scan, en disant de scanner chaque item ajoute, et
// le bouton du reassort envoie les scans (POST lots/<id>/restock/). Pendant une vérif en cours du lot (ou d'un lot qui
// le contient), pas de reassort : la vérif s'en charge, la fiche le dit.

const notes = { lot: null, back: null, types: [], rows: [], query: '', refusal: '', pending: 0, stale: false, queue: Promise.resolve(), pinned: [], firstLoad: false, free: false, confirmed: new Set() };

// -- direct ---------------------------------------------------------------------------------------------------------

const restockLive = (() => {
  let socket = null;
  let retry = 0;
  let ping = 0;
  function connect() {
    if (socket || !('WebSocket' in window)) return;
    const current = new WebSocket(socketUrl('ws/restock'));
    socket = current;
    current.onopen = () => {
      retry = 0;
      clearInterval(ping);
      ping = setInterval(() => { if (current.readyState === WebSocket.OPEN) current.send('{"type":"ping"}'); }, PING_MS);
    };
    current.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch (e) { return; }
      if (message.type === 'changed') notesChanged(message.lots || []);
      else if (message.type === 'departs') departsChanged(message.ids || []);
      else if (message.type === 'verifs') { state.liveVerifs = message.verifs || []; liveVerifsChanged(); }
    };
    current.onclose = () => {
      if (socket !== current) return;
      socket = null;
      clearInterval(ping);
      state.liveVerifs = null; // plus a jour : la fiche se fie au serveur (verif_live)
      setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++));
    };
  }
  return { connect };
})();

// Lots touches par un changement : ceux affiches (fiche, fenetre de la liste, ecran du reassort, liste de materiel)
// sont relus ; l'etat des lots sera recharge
function notesChanged(ids) {
  const touched = new Set(ids);
  state.lots = null;
  // fiche sous l'ecran « Noter le réassort » : relue a sa fermeture seulement
  if (ficheOpen() && fiche.kind === 'lot' && fiche.lot && !$('#notes').open
    && ficheLotIds(fiche.lot).some((id) => touched.has(id))) {
    refreshFiche();
  }
  if ($('#notes').open && notes.lot && touched.has(notes.lot.id)) loadNotes(notes.lot.id, false);
  // reassort en cours d'envoi (state.busy) : il se termine en quittant le lot, rien a relire
  if (state.restockMode && state.lot && !state.busy && sessionLots().some((lot) => touched.has(lot.id))) loadLot(state.lot.id, '', true).then(render);
  // depart ouvert (en poste, retour : reassort de ses lots)
  if (onDepartPage() && depart.data && ['out', 'back'].includes(depart.data.stage)
    && depart.data.lots.some((row) => touched.has(row.id) || (row.sub_ids || []).some((id) => touched.has(id)))) loadDepart(true);
}

function liveVerifsChanged() {
  if (ficheOpen() && fiche.kind === 'lot' && fiche.lot) renderFiche();
}

const ficheLotIds = (lot) => [lot.id, ...(lot.descendants || []).map((row) => row.id)];

function refreshFiche() {
  openFiche('lot', fiche.id, { key: fiche.key, seal: fiche.seal, push: false, label: fiche.label });
}

// Qui verifie ce lot ailleurs (vérif en cours du lot ou d'un lot qui le contient), '' sinon
function verifElsewhere(lot) {
  if (state.liveVerifs === null) return lot.verif_live || '';
  const ids = new Set([lot.id, ...(lot.path || []).map((parent) => parent.id)]);
  const found = state.liveVerifs.find((verif) => (verif.lots || []).some((id) => ids.has(id)));
  return found ? found.who || 'un secouriste' : '';
}

// Reassort note du lot et de ses sous-lots : [{lot, notes}]
function restockGroups(lot) {
  const rows = [lot, ...(lot.descendants || [])];
  return rows.filter((row) => (row.restock_notes || []).length).map((row) => ({ lot: row, notes: row.restock_notes }));
}
const restockTotal = (lot) => restockGroups(lot).reduce((sum, group) => sum + group.notes.reduce((n, row) => n + row.quantity, 0), 0);

// -- fiche du lot ---------------------------------------------------------------------------------------------------

// Lignes de la fiche : vérif en cours ailleurs, liste du reassort (avec le sous-lot quand il y en a plusieurs)
function ficheRestockParts(lot, current) {
  const who = current ? '' : verifElsewhere(lot);
  const groups = restockGroups(lot);
  const parts = [];
  // dit simplement qui verifie en ce moment ; le reassort note n'est evoque que s'il y en a un
  const names = who.split(', ').map((name) => (name === 'Non connecté' ? "Quelqu'un" : name)).join(', ');
  if (who) parts.push(el('div', { class: 'verif-live' }, `▶ ${names} ${/,/.test(who) ? 'vérifient' : 'vérifie'} ce lot en ce moment.`
    + (groups.length ? ' Le matériel noté sera remis pendant cette vérif.' : '')));
  if (groups.length) {
    const many = groups.length > 1 || groups[0].lot.id !== lot.id;
    const editable = !who && !lot.storage && lot.active && !lot.is_sealed;
    parts.push(el('div', { class: 'notes-box' + (editable ? ' editable' : ''), role: editable ? 'button' : null,
      title: editable ? 'Modifier la liste du réassort' : null,
      onclick: editable ? () => requireLogin('noter le réassort', () => openNotes(lot)) : null },
      el('h3', {}, '🧾 Réassort à faire', editable ? el('span', { class: 'edit' }, '✎ Modifier') : ''),
      el('ul', {}, ...groups.flatMap((group) => group.notes.map((row) => el('li', {},
        el('span', {}, `${row.quantity} × ${row.type_name}` + (many ? ` (${group.lot.name})` : '')),
        el('span', { class: 'who' }, row.from_verif ? 'manquant à la vérif' : notedBy(row))))))));
  }
  return parts;
}

// Boutons de la fiche : « Faire le réassort » a cote de la vérif, « Noter le réassort », « Vérif nécessaire » et
// « Vérif recommandée » (gestion, admin)
function ficheRestockButtons(lot, current, noVerif) {
  const who = current ? '' : verifElsewhere(lot);
  const restock = $('#fiche-restock');
  const can = !lot.storage && lot.active && !lot.is_sealed;
  // reassort de ce lot laisse en cours (Accueil, retour du navigateur) : le meme bouton le reprend, scans gardes
  const resume = state.restockMode === lot.id && state.lotId === lot.id;
  restock.hidden = !(can && !who && !noVerif && (restockTotal(lot) > 0 || resume));
  $('#fiche-launch-row').classList.toggle('split', !restock.hidden);
  setLabel(restock, 'restock', resume ? 'Reprendre le réassort' : 'Faire le réassort');
  restock.onclick = () => startRestock(lot);
  const buttons = [];
  if (can && !who) buttons.push(notesButton(lot));
  if (canSeeStock() && lot.active && !lot.storage) {
    // « Vérif nécessaire » : seule une vérif complète la retire, même pour un admin (pas de bouton pour l'enlever)
    // lot scelle : la demande ne se fait que sur sa fiche (jamais par celle d'un lot parent), remarque a l'appui
    if (!lot.verif_required) buttons.push(el('button', { type: 'button', class: 'used-btn', onclick: () => markRequired(lot, true) }, icon('verif'),
        el('span', { class: 'used-text' }, el('span', {}, lot.is_sealed ? 'Vérif nécessaire (lot scellé)' : 'Vérif nécessaire'),
          el('span', { class: 'used-sub' }, lot.is_sealed ? `(🔒 ${sealName(lot)} : le lot passe en rouge jusqu'à une vérif complète)`
            : '(le lot passe en rouge jusqu\'à une vérif complète)'))));
    if (state.usedButtonManagers && !lot.is_sealed) buttons.push(usedButton(lot));
  }
  return buttons;
}

function notesButton(lot) {
  const total = restockTotal(lot);
  return el('button', { type: 'button', class: 'used-btn', onclick: () => requireLogin('noter le réassort', () => openNotes(lot)) },
    icon('pencil'),
    el('span', { class: 'used-text' }, el('span', {}, 'Noter le réassort'),
      el('span', { class: 'used-sub' }, total ? `(${nb(total, 'objet noté', 'objets notés')} : ajouter ou corriger)`
        : '(le matériel que j\'ai utilisé, pour le remettre en fin de poste)')));
}

// « Scellé n°12 » d'un lot scelle
function sealName(lot) {
  return `Scellé${lot.seal_number ? ' n°' + lot.seal_number : ''}`;
}

// Sous-lots scelles sous `lot` (pas ceux ranges dans un autre scelle) : la demande de vérif du parent les laisse de
// cote, ils sont scelles. Leur demande se fait sur leur propre fiche.
function sealedSubLots(lot) {
  const rows = (lot.global && lot.global.lots) || [];
  const inside = new Set([lot.id]);
  const sealed = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if (inside.has(row.id) || sealed.includes(row) || !inside.has(row.parent)) continue;
      if (row.is_sealed) sealed.push(row);
      else inside.add(row.id);
      grew = true;
    }
  }
  return sealed;
}

async function markRequired(lot, on) {
  const sealed = sealedSubLots(lot).map((row) => row.name);
  const text = lot.is_sealed
    ? `🔒 Ce lot est scellé (${sealName(lot)}). Il passe en rouge, avec son contenu, jusqu'à sa prochaine vérif complète.`
    : 'Le lot (et ses sous-lots) passe en rouge jusqu\'à sa prochaine vérif complète.'
      + (sealed.length ? ` ${pl(sealed.length, 'Le sous-lot scellé', 'Les sous-lots scellés')} (${sealed.join(', ')}) `
        + `${pl(sealed.length, 'n\'est pas concerné', 'ne sont pas concernés')} : la demande se fait sur leur fiche.` : '');
  if (on && !await confirmDialog(`Vérif nécessaire pour ${lot.name} ?`, text, 'Vérif nécessaire', 'warning')) return;
  try {
    const result = await api(`lots/${encodeURIComponent(lot.id)}/required/`, { user: badge(), on });
    const skipped = result.sealed || [];
    toast(on ? `Vérif nécessaire : ${result.marked.join(', ')}.`
      + (skipped.length ? ` Scellés laissés de côté : ${skipped.join(', ')}.` : '') : 'Demande de vérif retirée.');
    state.lots = null;
    refreshFiche();
  } catch (e) {
    toast(e.message, true);
  }
}

// -- ecran « Noter le réassort » (plein ecran) ----------------------------------------------------------------------

// Le materiel le plus utilise du lot en haut (ordre du serveur, recalcule chaque jour), puis celui prevu dans le lot ;
// le reste se trouve par la recherche. − et + changent la liste tout de suite, sans attendre le serveur : les
// changements partent dans l'ordre, et la reponse du serveur n'est reprise qu'une fois la file vide. La fiche
// derriere n'est relue qu'a la fermeture de l'ecran.

async function openNotes(lot, back = null) {
  notes.lot = lot;
  notes.back = back; // ouvert depuis un depart : {id, name}, retour au depart a la fermeture
  notes.query = '';
  notes.rows = (lot.restock_notes || []).map((row) => ({ ...row }));
  notes.types = [];
  notes.pending = 0;
  notes.stale = false;
  notes.queue = Promise.resolve();
  notes.pinned = notes.rows.map((row) => row.type); // deja notes a l'ouverture : en tete, jusqu'a la fermeture
  notes.firstLoad = true;
  notes.confirmed = new Set();
  renderNotes();
  if (!$('#notes').open) $('#notes').showModal();
  const scroll = $('#notes-body .notes-scroll');
  if (scroll) scroll.scrollTop = 0;
  await loadNotes(lot.id, true);
}

async function loadNotes(id, withTypes) {
  if (notes.pending) { notes.stale = true; return; } // repris quand la file est vide
  try {
    const result = await api(`lots/${encodeURIComponent(id)}/restock-notes/`, { user: badge() });
    if (!notes.lot || notes.lot.id !== id || notes.pending) return;
    notes.rows = result.notes;
    if (notes.firstLoad) { notes.pinned = notes.rows.map((row) => row.type); notes.firstLoad = false; }
    if (withTypes || !notes.types.length) notes.types = result.types || notes.types;
    notes.refusal = result.refusal || '';
    notes.free = !!result.free;
    notes.lot = result.lot;
    renderNotes();
  } catch (e) {
    toast(e.message, true);
  }
}

// − / + : la liste change tout de suite, le changement part a la suite des autres
async function changeNote(type, add, name) {
  const lot = notes.lot;
  if (!lot || notes.refusal) return;
  const row = notes.rows.find((other) => other.type === type);
  // « − » : seulement ses propres ajouts des 5 dernieres minutes (erreur de saisie), sauf gestion et admin ; du
  // materiel remis, c'est « Faire le réassort » (scan), pas le « − »
  if (add < 0 && row && !canUndo(row)) { feedback.bad(); toast(UNDO_HINT, true); return; }
  // gestion, admin : au-dela de leurs ajouts recents (la ou le « − » serait grise), ils confirment, une fois par ligne
  // et par ouverture de l'ecran
  if (add < 0 && row && notes.free && !(row.own > 0) && !notes.confirmed.has(type)) {
    if (!await confirmDialog(`Retirer ${row.type_name} de la liste ?`, "Ce n'est pas un de vos ajouts des 5 dernières "
      + 'minutes : pour un secouriste, le « − » serait grisé. Du matériel remis se note par le réassort (scan).',
    'Retirer quand même', 'warning')) return;
    notes.confirmed.add(type);
    if (notes.lot !== lot) return;
  }
  const before = row ? row.quantity : 0;
  const after = Math.max(0, Math.min(999, before + add));
  if (after === before) return;
  if (!after) notes.rows = notes.rows.filter((other) => other !== row);
  else if (row) {
    row.quantity = after;
    row.undoable = Math.max(0, (row.undoable || 0) + (after - before));
    row.own = Math.max(0, (row.own || 0) + (after - before)); row.by = state.user ? state.user.prenom : row.by; row.at = new Date().toISOString(); }
  else notes.rows.push({ type, type_name: name || type, quantity: after, from_verif: false,
    by: state.user ? state.user.prenom : 'moi', at: new Date().toISOString(), undoable: after, own: after });
  feedback.good();
  renderNotes();
  notes.pending += 1;
  const delta = after - before;
  notes.queue = notes.queue.then(async () => {
    try {
      const result = await api(`lots/${encodeURIComponent(lot.id)}/restock-notes/`, { user: badge(), type, add: delta,
        confirm: notes.confirmed.has(type) || undefined });
      notes.pending -= 1;
      if (notes.lot && notes.lot.id === lot.id && !notes.pending) {
        notes.rows = result.notes;
        notes.free = !!result.free;
        notes.lot = result.lot;
        notes.stale = false;
        renderNotes();
      }
    } catch (e) {
      notes.pending -= 1;
      feedback.bad();
      toast(e.message, true);
      notes.stale = true;
    }
    if (!notes.pending && notes.stale && notes.lot && notes.lot.id === lot.id) {
      notes.stale = false;
      loadNotes(lot.id, false);
    }
  });
}

// Lignes de l'ecran : sans recherche, ce qui est note puis le plus utilise et le prevu (ordre du serveur, stable : une
// ligne ne bouge pas quand on la touche) ; avec recherche, les types qui correspondent
function noteCandidates() {
  const query = foldText(notes.query.trim());
  const byType = new Map(notes.types.map((row) => [row.type, row]));
  if (query) {
    // types masques des recherches du web : pas trouves ici, mais gardes dans la liste sans recherche s'ils sont
    // prevus dans le lot ou utilises
    return notes.types.filter((row) => !row.search_hidden).filter((row) => foldText(row.name).includes(query) || foldText(row.description || '').includes(query))
      .slice(0, 30);
  }
  // deja notes a l'ouverture de l'ecran en tete (on voit d'un coup d'oeil ce qui est note) ; ce qu'on note pendant
  // l'ecran reste a sa place pour pouvoir toucher + vite, et remontera a la prochaine ouverture
  const pinned = new Set(notes.pinned);
  const typeOf = (code, name) => byType.get(code) || { type: code, name: name || code, expected: false, used: 0 };
  const names = Object.fromEntries(notes.rows.map((row) => [row.type, row.type_name]));
  const head = notes.pinned.map((code) => typeOf(code, names[code]));
  const shown = notes.types.filter((row) => (row.used > 0 || row.expected) && !pinned.has(row.type));
  const inList = new Set([...pinned, ...shown.map((row) => row.type)]);
  // note pendant l'ecran mais ni utilise ni prevu (ajoute par la recherche) : juste apres
  const extra = notes.rows.filter((row) => !inList.has(row.type)).map((row) => typeOf(row.type, row.type_name));
  return [...head, ...extra, ...shown];
}

function noteLine(type) {
  const row = notes.rows.find((other) => other.type === type.type);
  const quantity = row ? row.quantity : 0;
  const sub = row ? (row.from_verif ? 'manquant à la dernière vérif' : `Noté par ${notedBy(row)}`)
    : type.expected ? '' : 'pas prévu dans ce lot';
  return el('li', { class: quantity ? 'noted' : '' },
    el('div', { class: 'name', onclick: () => changeNote(type.type, 1, type.name) }, type.name, sub ? el('small', {}, sub) : '',
      // plus que le contenu prevu du lot (sous-lots compris) : on le dit, en bleu comme les items en trop
      type.planned > 0 && quantity > type.planned ? el('small', { class: 'plus' }, `${quantity - type.planned} en plus`) : ''),
    el('button', { type: 'button', class: 'step' + (row && !canUndo(row) ? ' locked' : ''), 'aria-label': 'Un de moins',
      title: row && !canUndo(row) ? UNDO_HINT : null, disabled: !quantity || null,
      onclick: () => changeNote(type.type, -1, type.name) }, '−'),
    el('span', { class: 'qty' }, String(quantity)),
    el('button', { type: 'button', class: 'step plus', 'aria-label': 'Un de plus',
      onclick: () => changeNote(type.type, 1, type.name) }, '+'));
}

function renderNotes() {
  const lot = notes.lot;
  if (!lot) return;
  const scrolled = $('#notes-body .notes-scroll');
  const top = scrolled ? scrolled.scrollTop : 0;
  const hadFocus = document.activeElement && document.activeElement.classList.contains('notes-search');
  const total = notes.rows.reduce((sum, row) => sum + row.quantity, 0);
  const lines = noteCandidates();
  const search = el('input', { type: 'search', class: 'notes-search', placeholder: 'Chercher un autre objet (compresses, gants…)',
    value: notes.query, autocomplete: 'off',
    oninput: (event) => { notes.query = event.target.value; renderNotes(); } });
  $('#notes-body').replaceChildren(
    el('header', { class: 'notes-bar' },
      el('button', { type: 'button', class: 'chip', onclick: () => $('#notes').close() }, '← Terminé')),
    el('div', { class: 'notes-head' },
      el('h2', {}, `🧾 Réassort de ${lot.name}`),
      el('p', {}, total ? `${nb(total, 'objet noté', 'objets notés')}. Liste partagée : les autres secouristes la voient et la complètent en direct.`
        : 'Ce qui a servi pendant le poste, à remettre dans le lot. Liste partagée avec les autres secouristes, en direct.'),
      notes.refusal ? '' : search),
    el('div', { class: 'notes-scroll' },
      notes.refusal ? el('div', { class: 'banner warn' }, notes.refusal) : '',
      lines.length ? el('ul', { class: 'notes-rows' + (notes.refusal ? ' locked' : '') }, ...lines.map(noteLine))
        : el('p', { class: 'notes-empty' }, notes.query ? 'Aucun objet ne correspond.' : notes.types.length ? 'Cherchez l\'objet utilisé.' : 'Chargement…')),
    el('div', { class: 'notes-foot' },
      el('button', { type: 'button', class: 'primary big', onclick: () => $('#notes').close() }, 'Terminé')));
  const scroll = $('#notes-body .notes-scroll');
  if (scroll) scroll.scrollTop = top;
  if (hadFocus) {
    const input = $('#notes-body .notes-search');
    if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
  }
}

$('#notes').addEventListener('close', () => {
  const lot = notes.lot;
  const back = notes.back;
  notes.lot = null;
  notes.back = null;
  // « Noter le réassort » d'un depart : retour au depart, pas a la fiche du lot
  if (lot && back) { notes.queue.then(() => { state.lots = null; }); openDepart(back.id); return; }
  // la fiche derriere n'est relue qu'ici, une fois les changements envoyes
  if (lot && ficheOpen() && fiche.kind === 'lot') notes.queue.then(() => { state.lots = null; refreshFiche(); });
});

const UNDO_HINT = 'Pour retirer du matériel noté, faites le réassort (scan). Le « − » n\'annule que vos ajouts des 5 dernières minutes.';
const canUndo = (row) => notes.free || (row.undoable || 0) > 0;

// « Anne-Sophie à 20:38 » (aujourd'hui), « Anne-Sophie hier à 20:38 » : qui a touche la ligne en dernier, et quand
const notedBy = (row) => (row.at ? `${row.by} ${fmtOn(row.at).replace(/^aujourd'hui /, '')}` : row.by);

// texte sans accents ni majuscules, pour chercher
const foldText = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// -- faire le reassort --------------------------------------------------------------------------------------------

// Ouvre l'ecran de scan du lot en mode reassort : comme la vérif, en disant de scanner chaque item ajoute
async function startRestock(lot) {
  if (state.restockMode && state.restockMode !== lot.id) await dropRestock(); // reassort d'un autre lot laisse en cours
  if (state.lot && state.lotId !== lot.id) {
    if (verifInProgress()
      && !await confirmDialog('Changer de lot ?', 'Une vérif est en cours sur un autre lot.', 'Faire le réassort')) return;
    // la vérif d'avant est laissee (comme « Quitter cette vérif ») : sinon le lancement rejoindrait sa vérif en
    // cascade (sac du VPS en cours de vérif) au lieu d'ouvrir le reassort du lot seul
    state.waitingTeam = false;
    if (live.inTeam()) live.leave(false);
    state.scanned = [];
    forgetLot();
  }
  // le lot seul, meme sous-lot d'un VPS (loadLot ne remonte pas au lot global) : pas de reassort en cascade
  state.restockMode = lot.id;
  await launchVerif(lot.id, fiche.keyCheck === 'valid' ? fiche.key : '', fiche.label);
  if (!state.lot || state.lot.id !== lot.id) { state.restockMode = ''; save(); render(); return; }
  // entree d'historique du reassort : sautee au retour une fois le reassort fini (login.js popstate), le retour depuis
  // la fiche ne rouvre jamais un lecteur vide qui ressemble a une vérif du lot
  history.replaceState({ ...(history.state || {}), restockVerif: lot.id }, '', location.href);
  // liste de courses (restock.js) avec le materiel note, puis le scan de chaque item remis, comme apres une vérif
  state.restock = { stage: 'list', noted: lot.id, lots: [lot.id], level: '', end: false };
  feedback.info();
  save();
  render();
}

// Ce qui reste a remettre de la liste notee (liste de courses et bandeau de restock.js), au format de restockNeeds :
// [{lot, rows: [{type, row, check, units, lacking}]}], une fois retires les items deja scannes
function notedNeeds() {
  if (!restockModeActive() || restockIsVerif()) return []; // tout le lot scanne : c'est une vérif complete
  const left = { ...restockScannedByType() };
  const result = [];
  for (const group of restockGroups(state.lot)) {
    const rows = [];
    for (const note of group.notes) {
      const done = Math.min(note.quantity, left[note.type] || 0);
      left[note.type] = (left[note.type] || 0) - done;
      if (note.quantity > done) {
        rows.push({ type: note.type, row: { type: note.type, type_name: note.type_name, subtypes: [] }, check: false,
          units: false, lacking: note.quantity - done });
      }
    }
    if (rows.length) result.push({ lot: group.lot, rows });
  }
  return result;
}

const restockModeActive = () => !!state.restockMode && !!state.lot && state.restockMode === state.lot.id;

// Le reassort est une vérif du lot ou l'on ne scanne que ce qu'on ajoute (Hippolyte, 2026-12-07 : « fais un truc
// cohérent ») :
//  - un objet deja dans le lot scanne est vu present : l'ecran le dit (« Déjà dans le lot »), il ne compte pas dans le
//    reassort, et le serveur ne le retire jamais comme utilise (restock_notes.finish) ;
//  - un objet nouveau est ajoute au lot : il compte dans le reassort note ;
//  - tout le lot scanne (plus rien d'attendu, objets deja la et ajoutes confondus) : c'est une vérif complete,
//    enregistree comme telle (lot vert, liste du reassort videe), quelle que soit la liste notee.
const restockIsVerif = () => restockModeActive() && restockCompletes();

// Objets scannes pendant le reassort qui etaient deja dans le lot
function restockPresentCount() {
  const known = knownIids();
  let count = 0;
  for (const entry of allScanned()) {
    if (entry.error || !entry.info) continue;
    count += (entry.kind === 'item' ? [entry.iid] : entry.items || []).filter((iid) => known.has(iid)).length;
  }
  return count;
}

// Objets attendus encore a scanner pour que le reassort devienne une vérif complete
function restockVerifLeft() {
  const plan = planSession();
  return sessionLots().filter((lot) => !plan.intact.has(lot.id) && !lot.storage)
    .reduce((sum, lot) => sum + expectedGroups(lot, plan).remaining, 0);
}

// Ligne de l'avancement vers une vérif complete, sous le reassort : seulement une fois qu'on a scanne des objets
// deja dans le lot (on a commence a tout recompter), ou quand le lot est complet
function restockVerifLine() {
  if (!restockModeActive()) return '';
  if (restockIsVerif()) return el('p', { class: 'restock-verif ok' }, '✅ Tout le lot est scanné : le réassort devient une vérif complète.');
  const present = restockPresentCount();
  if (!present) return '';
  const left = restockVerifLeft();
  return el('p', { class: 'restock-verif' }, `✓ ${nb(present, 'objet scanné était', 'objets scannés étaient')} déjà dans le lot`
    + ` (${pl(present, 'pas compté', 'pas comptés')} dans le réassort). Pour une vérif complète, scannez tout le lot : encore ${nb(left, 'objet')}.`);
}

// Reassort note d'un type : {done, quantity} des objets nouveaux scannes de ce type, null si le type n'est pas note
function notedProgress(type) {
  if (!restockModeActive()) return null;
  const quantity = restockGroups(state.lot).reduce((sum, group) => sum + group.notes.filter((row) => row.type === type)
    .reduce((n, row) => n + row.quantity, 0), 0);
  if (!quantity) return null;
  return { done: Math.min(quantity, restockScannedByType()[type] || 0), quantity };
}

// Titre et ligne d'un objet scanne pendant le reassort (showItemInfo) : deja dans le lot, ou ajoute
function restockScanText(entry) {
  if (!restockModeActive() || !entry.info || entry.error) return null;
  const name = entry.info.type_name;
  if (knownIids().has(entry.iid)) {
    return { title: `✓ Déjà dans le lot – ${name}`, line: "Il y était déjà : pas compté dans le réassort, mais vu présent." };
  }
  const progress = notedProgress(entry.info.type);
  return { title: `➕ Ajouté au lot – ${name}`, line: progress ? `Réassort : ${progress.done} / ${progress.quantity} ${name}`
    : "En plus de la liste du réassort." };
}

// Items scannes pendant le reassort qui ne sont pas deja dans le lot, par type
function restockScannedByType() {
  const known = knownIids();
  const counts = {};
  for (const entry of allScanned()) {
    if (entry.error || !entry.info) continue;
    const iids = entry.kind === 'item' ? [entry.iid] : entry.items || [];
    const fresh = iids.filter((iid) => !known.has(iid)).length;
    if (fresh) counts[entry.info.type] = (counts[entry.info.type] || 0) + fresh;
  }
  return counts;
}

// Bandeau de l'ecran de scan et bouton du reassort (appele a la fin de render)
function renderRestockMode() {
  const box = $('#restock-mode');
  const active = restockModeActive();
  // la liste de courses et son bandeau (restock.js) disent ce qui reste ; ce bandeau-ci seulement sans eux
  box.hidden = !active || !!state.restock;
  if (!active) return;
  const groups = restockGroups(state.lot);
  const scanned = restockScannedByType();
  const left = { ...scanned };
  const many = groups.length > 1 || (groups[0] && groups[0].lot.id !== state.lot.id);
  const lines = groups.flatMap((group) => group.notes.map((row) => {
    const done = Math.min(row.quantity, left[row.type] || 0);
    left[row.type] = (left[row.type] || 0) - done;
    return el('li', { class: done >= row.quantity ? 'done' : '' },
      el('span', {}, row.type_name + (many ? ` (${group.lot.name})` : '')), el('span', {}, `${done}/${row.quantity}`));
  }));
  const added = Object.values(scanned).reduce((sum, n) => sum + n, 0);
  const verif = restockIsVerif();
  box.replaceChildren(
    el('b', {}, verif ? '✅ Lot complet' : `🧾 Réassort : scannez chaque objet que vous ajoutez`),
    verif ? '' : lines.length ? el('ul', {}, ...lines) : el('p', {}, 'Plus rien de noté : scannez ce que vous ajoutez au lot.'),
    restockVerifLine(),
    el('button', { type: 'button', class: 'secondary', onclick: quitRestockMode }, 'Quitter le réassort'));
  if (state.busy || state.restock) return; // liste de courses : « Valider le réassort » est le bouton de la vérif
  const button = $('#restock');
  button.hidden = false;
  setLabel(button, verif ? 'check' : 'restock', verif ? 'Valider la vérif (lot complet)'
    : added ? `Valider le réassort (${nb(added, 'objet')})` : 'Terminer le réassort');
  button.title = verif ? 'Tout le lot est scanné : la vérif complète est enregistrée, le lot passe au vert.'
    : 'Les objets scannés vont dans le lot, ceux notés comme utilisés en sont retirés.';
}

// « Quitter le réassort » : rien n'est enregistre, on quitte l'ecran du reassort (jamais une vérif du lot a la place)
async function quitRestockMode() {
  const count = Object.values(restockScannedByType()).reduce((sum, n) => sum + n, 0);
  if (count && !await confirmDialog('Quitter le réassort ?', `${nb(count, 'objet scanné')} ne ${pl(count, 'sera', 'seront')} pas `
    + `${pl(count, 'ajouté', 'ajoutés')} au lot.`, 'Quitter', 'danger')) return;
  leaveRestock(state.restockMode);
}

// Reassort laisse en cours (Accueil, retour du navigateur) et autre chose lance depuis une fiche (vérif, autre
// reassort) : il est abandonne, rien n'est enregistre. false si l'utilisateur garde ses scans.
async function dropRestock(ask = false) {
  if (!state.restockMode) return true;
  const count = state.lotId === state.restockMode ? Object.values(restockScannedByType()).reduce((sum, n) => sum + n, 0) : 0;
  if (ask && count && !await confirmDialog('Abandonner le réassort ?', `${nb(count, 'objet scanné')} pour le réassort ne ${pl(count, 'sera', 'seront')} pas `
    + `${pl(count, 'ajouté', 'ajoutés')} au lot.`, 'Abandonner', 'danger')) return false;
  state.waitingTeam = false;
  if (live.inTeam()) live.leave(false);
  state.scanned = [];
  state.restock = null;
  forgetLot(); // remet aussi state.restockMode
  return true;
}

// Fin du reassort (fait ou quitte) : la vérif du lot est quittee, retour au depart d'ou il a ete lance, sinon a la
// fiche du lot. Jamais de remontee au lot parent : le reassort n'est pas une vérif en cascade.
function leaveRestock(lotId) {
  state.waitingTeam = false;
  if (live.inTeam()) live.leave(false);
  state.scanned = [];
  state.restock = null;
  state.lots = null;
  forgetLot(); // remet aussi state.restockMode
  restockGoBack(lotId);
}

// Apres le reassort (ou sa vérif complete, validate) : retour au depart d'ou il a ete lance, sinon a la fiche du lot
function restockGoBack(lotId) {
  if (backToDepart(false)) return;
  // retour par l'historique a la fiche d'ou le reassort a ete lance (ses entrees sont sautees, login.js popstate) :
  // le retour suivant ramene a la page d'avant la fiche, jamais au lecteur du reassort
  const entry = history.state || {};
  if (lotId && (entry.restockVerif === lotId || entry.skip || entry.restock)) { history.back(); return; }
  if (lotId) openFiche('lot', lotId);
  else showHome('menu');
}

async function finishRestock() {
  const lot = state.lot;
  if (!lot || state.busy) return;
  // tout le lot scanne : vérif complete (validate revient ensuite a la fiche ou au depart, restockGoBack)
  if (restockIsVerif()) { await validate(false, false, true); return; }
  if (!await ensureIdentity()) return;
  const missing = blockers(true).filter((text) => !/item/.test(text));
  if (missing.length) { feedback.warn(); toast('Pour le réassort : ' + missing.join(', ') + '.', true); return; }
  const added = Object.values(restockScannedByType()).reduce((sum, n) => sum + n, 0);
  const total = restockTotal(lot);
  if (added < total && !await confirmDialog('Terminer le réassort ?', `${nb(total - added, 'objet noté')} ${pl(total - added, 'n\'a', 'n\'ont')} pas été `
    + `${pl(total - added, 'scanné', 'scannés')} (plus rien dans le stock ?) : ${pl(total - added, 'il reste', 'ils restent')} sur la liste du réassort et le lot sera incomplet.`, 'Terminer', 'warning')) return;
  state.busy = true;
  render();
  try {
    const result = await api(`lots/${encodeURIComponent(lot.id)}/restock/`, {
      key: state.lotKey, labels: [...labeledIds()], ...identity(), items: entriesPayload(allScanned()).items,
    });
    feedback.good();
    const refused = (result.refused || []).map((row) => `${iidLabel(row.iid)} (${row.reason})`);
    const lines = (result.lots || []).map((row) => `${row.name} : ${nb(row.added, 'objet ajouté', 'objets ajoutés')}`
      + (row.left ? `, ${row.left} encore à remettre` : ''));
    const present = (result.present || []).length;
    if (present) lines.push(`${nb(present, 'objet scanné était', 'objets scannés étaient')} déjà dans le lot`);
    toast(`Réassort fait. ${lines.join(' · ')}.` + (refused.length ? ` Non ${pl(refused.length, 'ajouté', 'ajoutés')} : ${refused.join(', ')}.` : ''),
      refused.length > 0);
    state.busy = false;
    leaveRestock(lot.id);
    return;
  } catch (e) {
    state.busy = false;
    identityRefused(e);
    feedback.bad();
    toast('Réassort refusé : ' + e.message, true);
  }
  save();
  render();
}

restockLive.connect();
