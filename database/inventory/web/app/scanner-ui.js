/* QRProtec - front web : scanner en plein ecran, l'ile du lot en haut et le tiroir de ce qu'il faut scanner en bas.
 *
 * Demande d'Hippolyte (2026-12-09) : le scanner (le meme pour « Vérifier un sac » et « Scanner ») prend tout l'ecran.
 * - En haut, une ile (comme la « dynamic island » d'un iPhone) : petite tant qu'aucun lot n'est scanne. L'etiquette
 *   d'un lot scannee, c'est elle qui grandit jusqu'a la fiche du lot en plein ecran. « Faire la vérif » : la fiche se
 *   range dans l'ile, un peu plus grande qu'au repos, qui flotte en haut avec le lot en cours et sa progression.
 *   Touchee, elle s'ouvre : progression du lot qui le contient, et les autres lots ou passer (a la place de l'ancien
 *   bouton « Revenir … » de la vérif en cascade).
 * - En bas, un tiroir, cache quand il n'y a rien a montrer : il monte avec la liste de ce qu'il faut scanner. On le
 *   fait glisser entre trois hauteurs : le scan actuel seulement (le type, combien sur combien, sa pochette, la
 *   progression du lot), un tiers de l'ecran (la camera garde la place) ou deux tiers (la liste, comme avant).
 * L'idee : le lot se range en haut, ce qu'il reste a scanner est en bas, sans avoir a l'expliquer.
 *
 * Mise en page seulement : rien ne change dans la vérif elle-meme. Le reste du code appelle renderScanUi (render),
 * scanUiInfo (showInfo), ficheMorphIn / ficheMorphOut (openFiche / closeFiche), islandPending (launchFromFiche) et
 * searchMorphIn (openSearch). La camera reduite en bulle (reglage « Bulle de scan ») garde l'ancienne disposition.
 */
'use strict';

const SHEET_EASE = 'cubic-bezier(.32, .72, 0, 1)'; // courbe des feuilles d'iOS : part vite, se pose en douceur
const MORPH_MS = 560;
const DRAWER_SNAPS = ['peek', 'third', 'two'];
const ISLAND_NOTE_MS = 3200;

const scanUi = {
  // tiroirs ouverts a 1/3 par defaut (Hippolyte, 2026-12-13) : a chaque arrivee sur le scanner, la hauteur choisie
  // ne dure que le temps d'y rester
  snap: 'third',        // hauteur choisie du tiroir : peek (scan actuel), third (1/3), two (2/3)
  open: 'third',        // derniere hauteur ouverte (toucher la poignee en peek y revient)
  drag: null,           // glisse en cours du tiroir
  empty: true,          // tiroir cache (rien a montrer)
  island: 'idle',       // idle | live | note | open
  note: null,           // message passager de l'ile (tiroir cache) : { kind, title, sub }
  noteTimer: 0,
  pending: null,        // lot qui arrive (fiche refermee sur « Faire la vérif ») : { id, title, kicker }
  infoEntry: null,      // scan dont parle le message du tiroir (dernier scan quand showInfo a ete appele)
  morphing: false,
  ficheShown: false,     // fiche a l'ecran au dernier changement des classes du body
  toSearch: false,       // fiche repliee dans l'ile de la recherche (pas dans celle du scanner)
  hold: false,           // tiroir garde en bas un instant (il montera en meme temps que la fiche se range)
  landing: null,         // fiche qui se range dans l'ile : promesse tenue quand elle y est presque
  liveId: '',            // lot que montre l'ile (changement : le texte glisse)
  ask: null,             // etiquette du lot demandee pour valider (askLabel) : { id, more } ; le tiroir s'efface
};

const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const appHeight = () => window.innerHeight;

// -- scanner a l'ecran ? (classe scan-ui du body, que tout le CSS de cette disposition suit) -------------------------

// Le scanner est a l'ecran : ni l'accueil, ni une fiche, ni la liste de courses du reassort, ni une grande fenetre
// qui prend la camera (connexion, choix du lot) ; la camera reduite en bulle garde l'ancienne disposition
function scanUiShown() {
  const body = document.body.classList;
  return !body.contains('home-mode') && (!body.contains('fiche-open') || body.contains('fiche-morph'))
    && !body.contains('restock-open') && !body.contains('login-gate') && !body.contains('lot-pick') && !body.contains('cam-mini');
}

function syncScanUi() {
  const shown = scanUiShown();
  const body = document.body.classList;
  if (body.contains('scan-ui') !== shown) {
    // arrivee sur le scanner (accueil, fiche fermee sans animation) : tiroir et ile poses d'emblee a leur place, sans
    // glisser depuis l'ancienne disposition
    if (shown && !scanUi.ficheShown) {
      scanUi.empty = !state.lot && !allScanned().length;
      scanUi.snap = scanUi.open = 'third'; // a 1/3 a chaque arrivee
      body.add('scan-ui-enter');
      layoutDrawer();
      requestAnimationFrame(() => requestAnimationFrame(() => body.remove('scan-ui-enter')));
    }
    // fiche refermee : le tiroir reste en bas, il montera pendant que la fiche se range dans l'ile (ficheMorphOut)
    if (shown && scanUi.ficheShown) scanUi.hold = true;
    body.toggle('scan-ui', shown);
  }
  scanUi.ficheShown = body.contains('fiche-open');
  if (!shown && scanUi.island === 'open') closeIsland(false);
  if (!shown && scanUi.ask) { scanUi.ask = null; renderIsland(); }
  if (shown) layoutDrawer();
}
// les classes du body changent partout (accueil, fiche, connexion...) : on les suit plutot que d'appeler partout
new MutationObserver(syncScanUi).observe(document.body, { attributes: true, attributeFilter: ['class'] });

// -- progression -----------------------------------------------------------------------------------------------------

// Attendus faits / attendus d'un lot (sans le facultatif). Un type a unites ou une case a cocher compte pour un. Vérif en
// cascade : chaque sous-lot (pas facultatif) compte aussi pour un, fait quand il est valide ou scelle intact.
function lotProgress(lot, plan) {
  let done = 0;
  let total = 0;
  const { groups, sealed } = expectedGroups(lot, plan);
  if (sealed) return { done: 1, total: 1 };
  for (const group of groups) {
    if (group.optional) continue;
    if (group.check || group.counted) { total += 1; done += group.ticked ? 1 : 0; continue; }
    if (group.isGroup && group.unit) { total += 1; done += group.units.missing ? 0 : 1; continue; }
    total += group.row.required;
    done += Math.min(group.scanned, group.row.required);
  }
  if (inCascade()) {
    for (const child of childrenOf(lot.id)) {
      if (lotOptional(child) && !state.done[child.id]) continue;
      total += 1;
      if (state.done[child.id] || plan.intact.has(child.id) || labeledIds().has(child.id) && child.label_only) done += 1;
    }
  }
  return { done, total };
}

// Reassort : objets ranges sur objets a ranger (pas le reste du lot)
function restockProgress() {
  const restock = state.restock;
  if (restock.noted && state.lot) {
    return notedLines().flatMap((group) => group.lines)
      .reduce((sum, line) => ({ done: sum.done + line.done, total: sum.total + line.need }), { done: 0, total: 0 });
  }
  const left = restockNeeds(restockLots()).reduce((sum, { rows }) => sum + rows.reduce((n, need) => n + (need.check ? 1 : need.lacking), 0), 0);
  restock.total = Math.max(restock.total || 0, left);
  return { done: restock.total - left, total: restock.total };
}

// Lot dont on montre la progression : celui ou l'on est (cascade), sinon tous les lots de la vérif ensemble ; au
// reassort, ce qu'il reste a ranger
function currentProgress(plan) {
  if (restockScanning()) return restockProgress();
  if (inCascade()) return lotProgress(levelLot(), plan);
  return sessionLots().reduce((sum, lot) => {
    const part = lotProgress(lot, plan);
    return { done: sum.done + part.done, total: sum.total + part.total };
  }, { done: 0, total: 0 });
}

const ratioOf = ({ done, total }) => (total > 0 ? Math.min(1, done / total) : 1);

// Anneau de progression (SVG) : vert une fois tout fait. label : texte au centre (« 3/7 », ✓) ; bad : lot valide
// incomplet (anneau rouge)
function progressRing(progress, size = 30, label = '', bad = false) {
  const ratio = ratioOf(progress);
  const radius = size / 2 - 3;
  const length = 2 * Math.PI * radius;
  const ring = document.createElementNS(SVG_NS, 'svg');
  ring.setAttribute('viewBox', `0 0 ${size} ${size}`);
  ring.setAttribute('width', size);
  ring.setAttribute('height', size);
  ring.setAttribute('class', 'ring' + (bad ? ' bad' : ratio >= 1 ? ' full' : ratio > 0 ? ' started' : ''));
  const circle = (cls, dash) => {
    const node = document.createElementNS(SVG_NS, 'circle');
    node.setAttribute('cx', size / 2); node.setAttribute('cy', size / 2); node.setAttribute('r', radius);
    node.setAttribute('class', cls);
    if (dash !== undefined) {
      node.setAttribute('stroke-dasharray', `${length}`);
      node.setAttribute('stroke-dashoffset', `${length * (1 - dash)}`);
      node.setAttribute('transform', `rotate(-90 ${size / 2} ${size / 2})`);
    }
    return node;
  };
  ring.append(circle('track'), circle('fill', ratio));
  if (label) {
    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('x', size / 2); text.setAttribute('y', size / 2);
    text.setAttribute('class', 'ring-label' + (label.length > 3 ? ' long' : ''));
    text.setAttribute('text-anchor', 'middle'); text.setAttribute('dominant-baseline', 'central');
    text.textContent = label;
    ring.append(text);
  }
  return ring;
}

// Anneau deja a l'ecran : seule sa longueur change (elle s'anime), sinon un nouveau
function setRing(box, progress, size = 30) {
  const svg = box.querySelector('svg.ring');
  if (!svg || svg.getAttribute('width') !== String(size)) { box.replaceChildren(progressRing(progress, size)); return; }
  const ratio = ratioOf(progress);
  const fill = svg.querySelector('.fill');
  const length = parseFloat(fill.getAttribute('stroke-dasharray'));
  fill.setAttribute('stroke-dashoffset', `${length * (1 - ratio)}`);
  svg.classList.toggle('full', ratio >= 1);
}

// -- ile -------------------------------------------------------------------------------------------------------------

// Ce que dit l'ile en vérif : « Vérif » (ou « Réassort »), le lot ou l'on est, et le lot qui le contient
function islandLive() {
  if (scanUi.pending && !(state.lot && lotById(scanUi.pending.id))) return { ...scanUi.pending, progress: null };
  scanUi.pending = null;
  if (!state.lot) {
    const count = allScanned().length;
    return count ? { kicker: 'Sans lot', title: nb(count, 'objet scanné', 'objets scannés'), progress: null } : null;
  }
  const level = inCascade() ? levelLot() : state.lot;
  const parent = inCascade() && level.id !== state.lotId ? lotById(parentIdOf(level)) || state.lot : null;
  const restock = state.restockMode === state.lotId || restockScanning();
  const multi = !inCascade() && sessionLots().length > 1;
  return {
    restock,
    kicker: (restock ? 'Réassort' : 'Vérif') + (parent ? ' · dans ' + parent.name : ''),
    title: multi ? `${state.lot.name} + ${nb(sessionLots().length - 1, 'lot')}` : level.name,
    progress: currentProgress(planSession()),
  };
}

function renderIsland() {
  const island = $('#island');
  if (!island) return;
  const live = islandLive();
  const mode = scanUi.ask ? 'ask' : scanUi.island === 'open' && live ? 'open' : scanUi.note ? 'note' : live ? 'live' : 'idle';
  if (mode !== 'open' && scanUi.island === 'open') closeIsland(false);
  scanUi.island = mode;
  // « Vérifier un sac » : l'ile au repos s'elargit pour que « Scannez l'étiquette du sac » tienne en entier
  island.className = mode + (mode === 'idle' && state.verifEntry ? ' wide' : '') + (mode === 'ask' && scanUi.ask.more ? ' more' : '');
  island.setAttribute('aria-expanded', String(mode === 'open' || mode === 'ask' && scanUi.ask.more));
  $('#island-idle-text').textContent = state.verifEntry ? "Scannez l'étiquette du sac" : 'Aucun lot scanné';
  if (mode === 'ask') renderIslandAsk();
  document.body.classList.toggle('label-ask', mode === 'ask');
  if (live) {
    // autre lot (etiquette d'un autre sac, « Changer de lot ») : l'ancien nom part d'un cote, le nouveau arrive de l'autre
    const id = state.lot ? (inCascade() ? levelId() : state.lotId) : '';
    const was = scanUi.liveId;
    scanUi.liveId = id;
    if (was && id && was !== id && lotById(was) && $('#island-title').textContent !== live.title) {
      slideIslandText(isUnder(was, id) ? -1 : 1);
    }
    $('#island-kicker').textContent = live.kicker;
    // reassort : la boite avec le +, en orange, a gauche (on voit tout de suite que ce n'est pas une vérif)
    const restockIcon = $('#island-icon');
    restockIcon.hidden = !live.restock;
    if (live.restock && !restockIcon.firstChild) restockIcon.append(icon('restock'));
    $('#island-title').textContent = live.title;
    const ring = $('#island-ring');
    if (live.progress) {
      setRing(ring, live.progress);
      ring.title = `${live.progress.done} sur ${live.progress.total}`;
    } else ring.replaceChildren(el('span', { class: 'island-spinner' }));
  }
  if (scanUi.note) {
    island.dataset.kind = scanUi.note.kind || '';
    $('#island-note-title').textContent = scanUi.note.title;
    $('#island-note-sub').textContent = scanUi.note.sub || '';
  }
  if (mode === 'open') { renderIslandOpen(); sizeIsland(); } // contenu change (progression) : la hauteur suit
  document.body.classList.toggle('island-active', mode !== 'idle');
}

// Changement de lot : copie de l'ancien texte qui glisse et s'efface, le nouveau texte arrive de l'autre cote.
// dir 1 : de droite a gauche (lot suivant, sous-lot) ; -1 : de gauche a droite (retour au lot qui le contient)
function slideIslandText(dir) {
  const text = $('#island .island-live .island-text');
  if (!text || reduceMotion() || !text.offsetWidth) return;
  for (const old of text.parentNode.querySelectorAll('.island-ghost')) old.remove();
  const ghost = text.cloneNode(true);
  for (const node of [ghost, ...ghost.querySelectorAll('[id]')]) node.removeAttribute('id');
  ghost.classList.add('island-ghost');
  Object.assign(ghost.style, { position: 'absolute', left: `${text.offsetLeft}px`, top: `${text.offsetTop}px`,
    width: `${text.offsetWidth}px`, height: `${text.offsetHeight}px`, pointerEvents: 'none' });
  text.parentNode.append(ghost);
  const options = { duration: 420, easing: SHEET_EASE };
  ghost.animate([{ transform: 'translateX(0)', opacity: 1 }, { transform: `translateX(${-dir * 60}%)`, opacity: 0 }],
    { ...options, duration: 340, fill: 'forwards' }).onfinish = () => ghost.remove();
  text.animate([{ transform: `translateX(${dir * 60}%)`, opacity: 0 }, { transform: 'translateX(0)', opacity: 1 }], options);
  $('#island').animate([{ transform: 'translateX(-50%) scale(1)' }, { transform: 'translateX(-50%) scale(1.035)' },
    { transform: 'translateX(-50%) scale(1)' }], { duration: 420, easing: 'ease-out' });
}

// Ile ouverte : la progression du lot qui contient celui ou l'on est (et du lot global), et les lots ou passer
function renderIslandOpen() {
  const box = $('#island-open');
  const plan = planSession();
  const rows = [];
  const bar = (lot, label) => {
    const progress = lotProgress(lot, plan);
    return el('div', { class: 'island-bar' + (ratioOf(progress) >= 1 ? ' full' : '') },
      el('div', { class: 'island-bar-head' }, el('span', {}, label), el('b', {}, `${progress.done}/${progress.total}`)),
      el('div', { class: 'island-track' }, el('i', { style: `width:${ratioOf(progress) * 100}%` })));
  };
  if (restockScanning()) {
    // reassort : son avancement seulement (la liste du tiroir dit quoi et ou)
    const progress = restockProgress();
    box.replaceChildren(el('div', { class: 'island-bar' + (ratioOf(progress) >= 1 ? ' full' : '') },
      el('div', { class: 'island-bar-head' }, el('span', {}, 'Rangés'), el('b', {}, `${progress.done}/${progress.total}`)),
      el('div', { class: 'island-track' }, el('i', { style: `width:${ratioOf(progress) * 100}%` }))),
    el('p', { class: 'island-empty' }, 'Scannez chaque objet en le rangeant : la liste est en bas.'));
    return;
  }
  if (!inCascade()) {
    // lot seul : ses emplacements (pochettes), chacun avec sa progression
    for (const lot of sessionLots()) {
      const { groups } = expectedGroups(lot, plan);
      const places = byPlace(groups.filter((group) => !group.optional), (group) => group.row.location);
      if (sessionLots().length > 1) rows.push(bar(lot, lot.name));
      if (places.length > 1) {
        for (const { place, rows: list } of places) {
          const need = list.reduce((sum, group) => sum + (group.check || group.counted || (group.isGroup && group.unit) ? 1 : group.row.required), 0);
          const got = list.reduce((sum, group) => sum + (group.check || group.counted ? (group.ticked ? 1 : 0)
            : group.isGroup && group.unit ? (group.units.missing ? 0 : 1) : Math.min(group.scanned, group.row.required)), 0);
          const ratio = need ? Math.min(1, got / need) : 1;
          rows.push(el('div', { class: 'island-bar small' + (ratio >= 1 ? ' full' : '') },
            el('div', { class: 'island-bar-head' }, el('span', {}, '📍 ' + (place || 'Sans emplacement')), el('b', {}, `${got}/${need}`)),
            el('div', { class: 'island-track' }, el('i', { style: `width:${ratio * 100}%` }))));
        }
      }
    }
    if (!rows.length) rows.push(el('p', { class: 'island-empty' }, 'Scannez les objets du lot : la liste est en bas.'));
    box.replaceChildren(...rows);
    return;
  }
  const level = levelLot();
  const chain = [state.lot, ...state.path.map(lotById).filter(Boolean)];
  // lots qui le contiennent, du plus proche au lot global
  for (const lot of chain.slice(0, -1).reverse()) rows.push(bar(lot, 'Dans ' + lot.name));
  // ou passer : le lot qui le contient, les lots a cote, ceux qu'il contient
  const parent = level.id !== state.lotId ? lotById(parentIdOf(level)) || state.lot : null;
  const targets = [];
  if (parent) targets.push({ lot: parent, rel: 'up' });
  if (parent) for (const lot of childrenOf(parent.id)) if (lot.id !== level.id) targets.push({ lot, rel: 'side' });
  for (const lot of childrenOf(level.id)) targets.push({ lot, rel: 'down' });
  if (targets.length) {
    rows.push(el('div', { class: 'island-section' }, 'Changer de lot'));
    rows.push(el('div', { class: 'island-lots' }, ...targets.map(({ lot, rel }) => {
      const done = state.done[lot.id];
      // lot valide : ses scans ne sont plus dans la vérif en cours, l'anneau est plein (rouge s'il est incomplet)
      const progress = done || plan.intact.has(lot.id) ? { done: 1, total: 1 } : lotProgress(lot, plan);
      const label = done ? (done.complete || done.sealed ? '✓' : '!') : plan.intact.has(lot.id) ? '✓'
        : `${progress.done}/${progress.total}`;
      const cls = done ? (done.complete || done.sealed ? 'ok' : 'bad') : plan.intact.has(lot.id) ? 'ok'
        : touched(lot.id) ? 'partial' : 'todo';
      return el('button', { type: 'button', class: 'island-lot ' + cls + ' ' + rel, onclick: (event) => { event.stopPropagation(); islandGoTo(lot.id); } },
        el('span', { class: 'island-lot-icon', 'aria-hidden': 'true' }, rel === 'up' ? '↑' : rel === 'down' ? '↓' : '→'),
        el('span', { class: 'island-lot-name' }, rel === 'up' ? `Revenir à ${lot.name}` : lot.name,
          el('small', {}, done ? (done.complete || done.sealed ? 'Validé' : 'Validé incomplet')
            : rel === 'up' ? (scopeEntries(scopeOf(level.id)).length ? `${level.name} est validé en partant` : `Rien de scanné dans ${level.name}`)
              : cls === 'partial' ? 'Commencé' : cls === 'ok' ? 'Scellé intact' : 'À faire')),
        rel !== 'up' ? progressRing(progress, 38, label, !!done && !done.complete && !done.sealed) : null);
    })));
  }
  box.replaceChildren(...rows);
}

// Ouverture : le contenu est rendu et mesure avant que l'ile grandisse (a sa largeur d'ile ouverte, il ne bouge plus
// pendant l'animation), puis taille et voile partent dans la meme image : une seule animation, sans a-coup
function openIsland() {
  if (scanUi.island !== 'live') return;
  renderIslandOpen();
  sizeIsland();
  scanUi.island = 'open';
  $('#island-scrim').hidden = false;
  requestAnimationFrame(() => {
    if (scanUi.island !== 'open') return;
    renderIsland();
    document.body.classList.add('island-open');
  });
}

function closeIsland(rerender = true) {
  if (scanUi.island !== 'open') return;
  scanUi.island = 'live';
  document.body.classList.remove('island-open');
  const scrim = $('#island-scrim');
  setTimeout(() => { if (scanUi.island !== 'open') scrim.hidden = true; }, 300);
  if (rerender) renderIsland();
  $('#island').style.removeProperty('--island-open-h');
}

// hauteur de l'ile ouverte : celle de son contenu (animee), dans la limite de l'ecran. Le contenu (flow-root : les
// marges de ses lignes restent dedans) est mesure en entier avec le bas de sa boite : il tient sans defiler, on ne
// defile que s'il depasse la limite
function sizeIsland() {
  const island = $('#island');
  const inner = $('#island-open');
  const box = inner.parentNode;
  // la ligne du lot (56 px) reste en haut, le contenu ouvert dessous
  const pad = parseFloat(getComputedStyle(box).paddingBottom) || 0;
  const height = Math.min(56 + inner.getBoundingClientRect().height + pad + 1, appHeight() * 0.72);
  island.style.setProperty('--island-open-h', `${Math.ceil(height)}px`);
}

// -- etiquette du lot demandee pour valider ----------------------------------------------------------------------------

// « Valider » sans l'etiquette du lot (actions.js askLabel), au scanner en plein ecran : le tiroir s'efface et l'ile
// grandit avec « Scannez l'étiquette de B+ (ou d'un sous-lot) ». Touchee : si un sous-lot (ou le lot qui le contient)
// convient, et pourquoi il faut l'etiquette. Scannee : l'ile et le tiroir reviennent. false : ancienne disposition
// (camera en bulle), la grande popup s'en charge.
function scanUiAskLabel(lot) {
  if (!document.body.classList.contains('scan-ui') || !lot) return false;
  if (scanUi.island === 'open') closeIsland(false);
  scanUi.note = null;
  scanUi.ask = { id: lot.id, more: false };
  renderIsland();
  layoutDrawer();
  return true;
}

function endAskLabel() {
  if (!scanUi.ask) return;
  scanUi.ask = null;
  renderIsland();
  layoutDrawer();
}

function renderIslandAsk() {
  const lot = lotById(scanUi.ask.id) || state.lot;
  if (!lot) return;
  const subs = childrenOf(lot.id);
  const parent = lot.id !== state.lotId ? lotById(parentIdOf(lot)) : null;
  // lot de referentiel (B+ du VPS) : pas d'etiquette a lui, celle d'un de ses sous-lots
  const own = !(lot.virtual && subs.length);
  $('#island-ask-title').textContent = own ? `Scannez l'étiquette ${deName(lot.name)}`
    : `Scannez l'étiquette ${subs.length > 1 ? "d'un de ses sous-lots" : deName(subs[0].name)}`;
  $('#island-ask-sub').textContent = (own && subs.length ? "ou celle d'un sous-lot · " : '')
    + (scanUi.ask.more ? 'Toucher pour réduire' : 'Pourquoi ?');
  const more = $('#island-ask-more');
  if (!scanUi.ask.more) { more.replaceChildren(); sizeIslandAsk(); return; }
  const names = subs.map((sub) => sub.name);
  const which = !subs.length ? `${lot.name} n'a pas de sous-lot : seule son étiquette convient.`
    : !own ? `${lot.name} n'a pas d'étiquette à lui : celle ${deNames(names)} convient.`
      : `L'étiquette d'un de ses sous-lots convient aussi : ${names.join(', ')}.`;
  more.replaceChildren(
    el('p', {}, el('b', {}, 'Un sous-lot ? '), which + (parent ? ` Celle ${deName(parent.name)}, qui le contient, aussi.` : '')),
    el('p', {}, el('b', {}, 'Pourquoi ? '), `Le QR code collé sur le lot confirme que vous vérifiez bien ${lot.name}, `
      + "et pas un autre sac qui lui ressemble : sans lui, la vérif pourrait être enregistrée sur le mauvais lot. "
      + 'Une fois par vérif suffit.'),
    el('button', { type: 'button', class: 'island-ask-back', onclick: (event) => { event.stopPropagation(); endAskLabel(); } },
      'Continuer à scanner'));
  sizeIslandAsk();
}

// hauteur de l'ile qui demande l'etiquette : celle de son contenu (sans defiler s'il tient), viseur dessous
function sizeIslandAsk() {
  const box = $('#island .island-ask');
  const height = Math.ceil(Math.min(box.getBoundingClientRect().height + 1, appHeight() * 0.72));
  $('#island').style.setProperty('--island-ask-h', `${height}px`);
  document.body.style.setProperty('--island-ask-h', `${height}px`);
}

// Passer a un autre lot depuis l'ile : comme scanner son etiquette (joinVerif) ; un sous-lot du lot ou l'on est,
// comme toucher sa ligne dans la liste. Le lot qui le contient : le lot ou l'on est est valide en partant (complet
// sans question, incomplet : la fenetre « Passer à … ? » demande quoi faire), comme l'ancien bouton du bas.
async function islandGoTo(id) {
  closeIsland();
  if (!inCascade() || id === levelId() || state.busy) return;
  const lot = lotById(id);
  if (!lot) return;
  if (isUnder(id, levelId())) {
    enterLevel(id); // lot deja valide : sa vérif revient (on la regarde, la complete ou la revalide)
  } else {
    const parentOfLevel = lotById(parentIdOf(levelLot()));
    if (parentOfLevel && parentOfLevel.id === id && levelUntouched(levelId())) {
      goUp(); // rien scanne ici : on remonte sans rien valider
      return;
    }
    const left = await leaveCompleteLevels(id, true);
    if (left.stay) return;
    if (levelId() !== id) enterLevel(id);
    if (left.names.length) showInfo('ok', `📦 ${lot.name}`, `✔ ${left.names.join(', ')} : validé.`);
    else showInfo('lot', `📦 ${lot.name}`, id === state.lotId ? `Scannez l'étiquette ${childrenDe(id)} pour y entrer.` : 'Scannez son contenu.');
  }
  feedback.info();
  save();
  render();
}

// Message du scan quand le tiroir est cache (rien en vérif) : l'ile le montre quelques secondes, puis revient
function scanUiInfo(kind, title, lines) {
  // dernier scan au moment du message : tant qu'il reste le dernier, le message parle de lui (le tiroir montre alors
  // combien de ce type, et sa pochette) ; un message sur autre chose (lot, carte) apres lui l'efface
  const scans = allScanned();
  scanUi.infoEntry = kind === 'lot' || kind === 'empty' ? null : scans[scans.length - 1] || null;
  if (!scanUiShown() || !scanUi.empty || kind === 'empty') return;
  const sub = lines.filter((line) => typeof line === 'string').join(' · ');
  scanUi.note = { kind, title, sub };
  clearTimeout(scanUi.noteTimer);
  scanUi.noteTimer = setTimeout(() => { scanUi.note = null; renderIsland(); }, ISLAND_NOTE_MS);
  renderIsland();
}

// -- tiroir ----------------------------------------------------------------------------------------------------------

// Hauteur d'une position du tiroir. peek : juste le scan actuel et les boutons du bas
function snapHeight(snap) {
  const height = appHeight();
  const peek = peekHeight();
  if (snap === 'peek') return peek;
  if (snap === 'third') return Math.min(height * 0.85, Math.max(height / 3, peek + 110));
  return Math.min(height * 0.85, Math.max(height * 2 / 3, peek + 220));
}

// Tete du tiroir selon sa hauteur : replie, le scan actuel en entier (type et messages, combien, pochette, progression
// du lot) ; a 1/3, le texte du scan en plus petit (en entier) et une bande (pochette, progression) pour laisser la
// place a la liste ; a 2/3, la tete reduite (texte en entier, plus petit), la progression et les onglets
const DRAWER_HEADS = ['head-peek', 'head-third', 'head-two'];
function setDrawerHead(snap) {
  const name = 'head-' + snap;
  for (const cls of DRAWER_HEADS) document.body.classList.toggle(cls, cls === name);
}
// pendant le glisse : la tete de la hauteur la plus proche
function headForHeight(height) {
  const peek = snapHeight('peek');
  const third = snapHeight('third');
  return height < (peek + third) / 2 ? 'peek' : height < (third + snapHeight('two')) / 2 ? 'third' : 'two';
}

// hauteur du tiroir replie : la tete en entier (mesuree quand elle l'est, gardee pour les autres hauteurs)
let peekCache = 0;
function peekHeight() {
  const full = !DRAWER_HEADS.slice(1).some((cls) => document.body.classList.contains(cls));
  if (!full && peekCache) return peekCache;
  const parts = ['#drawer-handle', '#scan-head', '#scan-place', '#scan-progress', '#actions'].map((id) => $(id)).filter(Boolean);
  const height = parts.reduce((sum, node) => {
    if (node.hidden) return sum;
    const style = getComputedStyle(node);
    // #actions est pousse en bas par margin-top: auto, que getComputedStyle rend en pixels (toute la place libre du
    // tiroir) : la compter donnait au tiroir replie la hauteur qu'il avait en se repliant
    const top = node.id === 'actions' ? 0 : parseFloat(style.marginTop) || 0;
    return sum + node.offsetHeight + top + (parseFloat(style.marginBottom) || 0);
  }, 0) + 4;
  if (full) peekCache = height;
  return full ? height : height + 70; // pas encore mesuree en entier : a peu pres
}

function layoutDrawer() {
  const body = document.body;
  // etiquette du lot demandee : le tiroir s'efface, l'ile seule dit quoi faire
  const empty = scanUi.empty || scanUi.hold || !!scanUi.ask;
  body.classList.toggle('drawer-empty', empty);
  for (const snap of DRAWER_SNAPS) body.classList.toggle('drawer-' + snap, !empty && scanUi.snap === snap);
  if (scanUi.drag) return;
  setDrawerHead(empty ? 'peek' : scanUi.snap);
  // --sheet-h : hauteur du tiroir (gardee quand il est cache, il redescend tel quel) ; --drawer-h : la place qu'il
  // prend a l'ecran (viseur, indication, messages au-dessus)
  const height = Math.round(snapHeight(scanUi.snap));
  body.style.setProperty('--sheet-h', `${height}px`);
  body.style.setProperty('--drawer-h', `${empty ? 0 : height}px`);
}

function setSnap(snap) {
  scanUi.snap = snap;
  if (snap !== 'peek') scanUi.open = snap;
  layoutDrawer();
}

// Tiroir glisse au doigt (poignee et scan actuel) : il suit le doigt, puis se pose sur la position la plus proche de
// la ou il allait (vitesse comprise), comme une feuille d'iPhone. Toucher sans glisser : replie / deplie.
function drawerPointerDown(event) {
  if (!document.body.classList.contains('scan-ui') || scanUi.empty) return;
  if (event.target.closest('button, a, input, select, textarea')) return;
  // hauteur a l'ecran, pas la cible : saisi pendant qu'il glisse encore vers sa place, il ne saute pas
  const start = $('#panel').getBoundingClientRect().height || snapHeight(scanUi.snap);
  scanUi.drag = { y0: event.clientY, h0: start, height: start, moved: false, samples: [[event.timeStamp, event.clientY]], id: event.pointerId };
  event.currentTarget.setPointerCapture(event.pointerId);
}

function drawerPointerMove(event) {
  const drag = scanUi.drag;
  if (!drag || drag.id !== event.pointerId) return;
  const dy = drag.y0 - event.clientY;
  if (!drag.moved && Math.abs(dy) < 6) return;
  if (!drag.moved) { drag.moved = true; document.body.classList.add('drawer-dragging'); }
  const min = snapHeight('peek');
  const max = snapHeight('two');
  let height = drag.h0 + dy;
  // au-dela des bouts, le tiroir resiste (elastique) au lieu de s'arreter net
  if (height > max) height = max + (height - max) * 0.25;
  if (height < min) height = min - (min - height) * 0.25;
  drag.height = height;
  setDrawerHead(headForHeight(height));
  drag.samples.push([event.timeStamp, event.clientY]);
  if (drag.samples.length > 6) drag.samples.shift();
  document.body.style.setProperty('--drawer-h', `${Math.round(height)}px`);
  document.body.style.setProperty('--sheet-h', `${Math.round(height)}px`);
}

function drawerPointerUp(event) {
  const drag = scanUi.drag;
  if (!drag || drag.id !== event.pointerId) return;
  scanUi.drag = null;
  document.body.classList.remove('drawer-dragging');
  if (!drag.moved) {
    setSnap(scanUi.snap === 'peek' ? scanUi.open : 'peek');
    return;
  }
  const [t0, y0] = drag.samples[0];
  const [t1, y1] = drag.samples[drag.samples.length - 1];
  const velocity = t1 > t0 ? (y0 - y1) / (t1 - t0) : 0; // px/ms, positif vers le haut
  const projected = drag.height + velocity * 180;
  const best = DRAWER_SNAPS.reduce((a, b) => (Math.abs(snapHeight(b) - projected) < Math.abs(snapHeight(a) - projected) ? b : a));
  setSnap(best);
}

// Ce qu'on vient de scanner, dans la tete du tiroir : combien de ce type sur combien, et sa pochette ; puis la
// progression du lot. Rien de plus quand le message ne parle pas d'un scan (lot ouvert, carte...).
function renderScanCard(plan) {
  const count = $('#scan-count');
  const place = $('#scan-place');
  const scans = allScanned();
  const entry = scanUi.infoEntry && scans[scans.length - 1] === scanUi.infoEntry ? scanUi.infoEntry : null;
  let shown = null;
  if (entry && !entry.error && (entry.kind === 'item' || entry.kind === 'pack') && state.lot && plan) {
    const type = entry.kind === 'item' ? entry.iid.slice(0, 6) : entry.info && entry.info.type;
    const lot = lotById(entry.place) || (inCascade() ? levelLot() : state.lot);
    const { groups } = lot ? expectedGroups(lot, plan) : { groups: [] };
    const group = groups.find((row) => row.row.type === type || Object.keys(row.row.fills || {}).includes(type));
    const noted = restockModeActive() ? notedProgress(type) : null;
    if (noted) {
      // reassort note : combien de ce type ranges sur combien a ranger
      shown = { done: noted.done, need: noted.quantity, unit: '', place: group ? group.row.location || '' : '' };
    } else if (group && !group.check) {
      const unit = group.isGroup && group.unit;
      shown = {
        done: unit ? group.units.scanned : group.scanned + (group.extra || 0),
        need: unit ? group.units.required : group.optional ? group.expected : group.row.required,
        unit: unit ? ' ' + group.unit : '',
        place: group.row.location || '',
      };
    }
  }
  count.hidden = !shown;
  place.hidden = !shown || !shown.place;
  if (shown) {
    const text = `${shown.done}/${shown.need}`;
    count.className = shown.done >= shown.need ? 'full' : '';
    count.replaceChildren(el('b', {}, String(shown.done)), el('span', {}, `/${shown.need}${shown.unit}`));
    // le compte qui change rebondit (comme un chiffre qui tombe)
    if (count.dataset.text !== text && count.animate && !reduceMotion()) {
      count.firstChild.animate([{ transform: 'translateY(-10px) scale(1.25)', opacity: 0 }, { transform: 'none', opacity: 1 }],
        { duration: 420, easing: 'cubic-bezier(.34, 1.56, .64, 1)' });
    }
    count.dataset.text = text;
    place.textContent = '📍 ' + shown.place;
  }
  const progressBox = $('#scan-progress');
  progressBox.hidden = !state.lot;
  const strip = $('#scan-strip');
  strip.hidden = !state.lot && !shown;
  $('#scan-strip-place').textContent = shown && shown.place ? '📍 ' + shown.place : '';
  if (state.lot && plan) {
    const progress = currentProgress(plan);
    const ratio = ratioOf(progress);
    const restock = restockScanning();
    const name = restock ? 'Réassort' : inCascade() ? levelLot().name : sessionLots().length > 1 ? 'Les lots' : state.lot.name;
    const doneText = restock ? 'tout est rangé' : 'tout est scanné';
    progressBox.classList.toggle('full', ratio >= 1);
    progressBox.replaceChildren(
      el('div', { class: 'scan-progress-track' }, el('i', { style: `width:${ratio * 100}%` })),
      el('span', {}, ratio >= 1 ? `${name} : ${doneText}` : `${name} : ${progress.done} sur ${progress.total}${restock ? ' rangés' : ''}`));
    strip.classList.toggle('full', ratio >= 1);
    $('#scan-strip-progress').textContent = ratio >= 1 ? `✓ ${doneText}` : `${progress.done}/${progress.total}`;
    $('#scan-strip .scan-strip-track > i').style.width = `${ratio * 100}%`;
  }
}

// Appele a chaque render()
function renderScanUi() {
  const plan = state.lot ? planSession() : null;
  const wasEmpty = scanUi.empty;
  scanUi.empty = !state.lot && !allScanned().length;
  if (!scanUi.empty && scanUi.note) { scanUi.note = null; clearTimeout(scanUi.noteTimer); }
  // etiquette demandee : scannee (ou plus de lot), l'ile et le tiroir reviennent
  if (scanUi.ask && (!state.lot || labelOk())) {
    const scanned = !!state.lot;
    scanUi.ask = null;
    if (scanned) toast('Étiquette scannée : vous pouvez valider.');
  }
  renderScanCard(plan);
  renderIsland();
  // le tiroir arrive : la liste monte du bas, ligne apres ligne
  if (wasEmpty && !scanUi.empty && document.body.classList.contains('scan-ui') && !reduceMotion()) {
    document.body.classList.add('drawer-enter');
    setTimeout(() => document.body.classList.remove('drawer-enter'), 1100);
  }
  layoutDrawer();
}

// -- image figee de la camera (pendant que la fiche s'ouvre ou se referme, la camera est coupee) -------------------

function freezeCamera() {
  const video = $('#video');
  const canvas = $('#cam-freeze');
  if (!canvas || !video.videoWidth) return;
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  try { canvas.getContext('2d').drawImage(video, 0, 0); } catch (e) { return; }
  canvas.classList.add('shown');
}

function thawCamera() {
  const canvas = $('#cam-freeze');
  if (canvas) canvas.classList.remove('shown');
}
// l'image figee reste jusqu'a ce que la video soit peinte a sa taille definitive (settleVideo, camera.js)
$('#video').addEventListener('playing', () => { if (settledVideo($('#video'))) setTimeout(thawCamera, 120); });
$('#video').addEventListener('camsettled', thawCamera);

// Camera prete (une image a l'ecran) : les passages qui la montrent (fiche qui se range dans l'ile, ecran qui se
// reduit dans l'ile de la recherche) attendent qu'elle le soit, sinon ils s'animent sur un ecran noir. Au plus
// maxMs (camera refusee, lente) : on anime quand meme.
function cameraReady(video, maxMs = 1600) {
  // image a sa taille definitive (settleVideo, camera.js), pas seulement le flux branche
  const ready = () => video.readyState >= 2 && video.videoWidth > 0 && !video.paused && settledVideo(video);
  if (!video || ready()) return Promise.resolve();
  // le bouton touche (« Faire la vérif », « Chercher ») reste enfonce, avec sa roue, le temps que la camera demarre
  return pressWait(new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener('playing', shown);
      video.removeEventListener('loadeddata', shown);
      video.removeEventListener('camsettled', shown);
      resolve();
    };
    // une image vraiment peinte (requestVideoFrameCallback), pas seulement le flux branche
    const shown = () => {
      if (!ready()) return;
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => finish());
      else requestAnimationFrame(() => requestAnimationFrame(finish));
    };
    const timer = setTimeout(finish, maxMs);
    video.addEventListener('playing', shown);
    video.addEventListener('loadeddata', shown);
    video.addEventListener('camsettled', shown);
  }));
}

// -- passages entre l'ile et la fiche --------------------------------------------------------------------------------

// rectangle de l'ile (a l'ecran), ou celui qu'elle aura dans l'etat mode
function islandRect(mode = scanUi.island) {
  const width = window.innerWidth;
  const top = (parseFloat(getComputedStyle($('#island')).top) || 8);
  if (mode === 'idle') {
    const idleWidth = state.verifEntry ? Math.min(width - 116, 260) : 176;
    return { top, left: (width - idleWidth) / 2, width: idleWidth, height: 36, radius: 18 };
  }
  const islandWidth = Math.min(width - 116, 360);
  return { top, left: (width - islandWidth) / 2, width: islandWidth, height: 56, radius: 22 };
}

const insetOf = (rect) => `inset(${rect.top}px ${window.innerWidth - rect.left - rect.width}px `
  + `${appHeight() - rect.top - rect.height}px ${rect.left}px round ${rect.radius}px)`;

// Fiche ouverte depuis le scanner (etiquette scannee) : c'est l'ile qui grandit jusqu'a la fiche en plein ecran
function ficheMorphIn() {
  if (!document.body.classList.contains('scan-ui') || reduceMotion()) return;
  const fiche = $('#fiche');
  if (!fiche.animate) return;
  const from = islandRect();
  freezeCamera();
  scanUi.morphing = true;
  document.body.classList.add('fiche-morph', 'fiche-entering');
  const options = { duration: MORPH_MS, easing: SHEET_EASE };
  statusStrip('#000', topColor(fiche), MORPH_MS); // la barre d'etat reste en place, de la camera a la fiche
  const grow = fiche.animate([{ clipPath: insetOf(from) }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], options);
  fiche.querySelector('.morph-veil').animate([{ opacity: 1 }, { opacity: 0 }], { duration: MORPH_MS * 0.6, easing: 'ease-out' });
  const parts = [...fiche.querySelectorAll('#fiche-bar, #fiche-body, #fiche-actions')];
  parts.forEach((part, index) => part.animate([
    { opacity: 0, transform: `translateY(${index === 2 ? 28 : -14}px) scale(.97)` },
    { opacity: 1, transform: 'none' }], { duration: MORPH_MS, delay: 70 + index * 40, easing: SHEET_EASE, fill: 'backwards' }));
  grow.finished.catch(() => {}).then(() => {
    scanUi.morphing = false;
    document.body.classList.remove('fiche-morph', 'fiche-entering');
  });
}

// Fiche refermee vers le scanner (« Faire la vérif », retour) : elle se range dans l'ile, la liste monte du bas
function ficheMorphOut() {
  syncScanUi();
  const release = () => { if (scanUi.hold) { scanUi.hold = false; layoutDrawer(); } };
  if (scanUi.toSearch) { scanUi.toSearch = false; release(); return; } // partie dans l'ile de la recherche
  if (!document.body.classList.contains('scan-ui') || reduceMotion()) { release(); return; }
  const fiche = $('#fiche');
  if (!fiche.animate) { release(); return; }
  renderIsland();
  fiche.classList.add('leaving');
  document.body.classList.add('island-landing');
  // le tiroir part d'en bas et monte pendant que la fiche se range (meme s'il etait deja la avant la fiche)
  scanUi.hold = true;
  layoutDrawer();
  // pas d'image figee de la camera (fiche ouverte ailleurs qu'au scanner) : la fiche attend, a l'ecran, que la
  // camera montre une image avant de se ranger (sinon elle se range sur du noir)
  const frozen = $('#cam-freeze') && $('#cam-freeze').classList.contains('shown');
  const wait = frozen || !cameraShouldRun() ? Promise.resolve() : cameraReady($('#video'));
  let landed;
  scanUi.landing = new Promise((resolve) => { landed = resolve; });
  wait.then(() => {
    setTimeout(landed, MORPH_MS - 40);
    ficheMorphRun(fiche);
  });
}

function ficheMorphRun(fiche) {
  const to = islandRect(scanUi.pending || state.lot ? 'live' : scanUi.island);
  setTimeout(() => { scanUi.hold = false; layoutDrawer(); }, 120);
  const options = { duration: MORPH_MS, easing: SHEET_EASE, fill: 'forwards' };
  statusStrip(topColor(fiche), '#000', MORPH_MS); // la barre d'etat reste en place, de la fiche a la camera
  const shrink = fiche.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)' }, { clipPath: insetOf(to) }], options);
  fiche.querySelector('.morph-veil').animate([{ opacity: 0 }, { opacity: 1 }], { duration: MORPH_MS * 0.55, delay: MORPH_MS * 0.08, easing: 'ease-out', fill: 'forwards' });
  [...fiche.querySelectorAll('#fiche-bar, #fiche-body, #fiche-actions')].forEach((part) => part.animate([
    { opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: MORPH_MS * 0.5, easing: 'ease-in', fill: 'forwards' }));
  shrink.finished.catch(() => {}).then(() => {
    fiche.classList.remove('leaving');
    fiche.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
    document.body.classList.remove('island-landing');
    scanUi.landing = null;
    const island = $('#island');
    if (island.animate) island.animate([{ transform: 'translateX(-50%) scale(1.04)' }, { transform: 'translateX(-50%) scale(1)' }], { duration: 380, easing: 'cubic-bezier(.34, 1.56, .64, 1)' });
  });
}

// Explications de la vérif et du reassort (actions.js maybeVerifHelp) : dans la suite de la fiche qui se range dans
// l'ile, elles en ressortent en plein ecran (une fois la fiche rangee), puis s'y rangent a « C'est parti » pendant que
// la liste monte du bas. Ailleurs (ancienne disposition, mouvements reduits) : ouvertes et fermees d'un coup.
const fullInset = 'inset(0px 0px 0px 0px round 0px)';
function helpMorphs() {
  return document.body.classList.contains('scan-ui') && !reduceMotion() && !!document.body.animate;
}
function helpVeil(dialog) {
  let veil = dialog.querySelector(':scope > .morph-veil');
  if (!veil) { veil = el('div', { class: 'morph-veil' }); dialog.append(veil); }
  return veil;
}
function showHelpDialog(dialog) {
  const open = () => {
    if (dialog.open) return;
    dialog.showModal();
    if (!helpMorphs()) return;
    scanUi.hold = true; // le tiroir attend en bas : il montera quand l'explication se rangera
    layoutDrawer();
    const options = { duration: MORPH_MS, easing: SHEET_EASE };
    dialog.animate([{ clipPath: insetOf(islandRect('live')) }, { clipPath: fullInset }], options);
    helpVeil(dialog).animate([{ opacity: 1 }, { opacity: 0 }], { duration: MORPH_MS * 0.6, easing: 'ease-out' });
    [...dialog.children].filter((part) => !part.classList.contains('morph-veil')).forEach((part, index) => part.animate([
      { opacity: 0, transform: `translateY(${index ? 28 : -14}px) scale(.97)` }, { opacity: 1, transform: 'none' }],
    { duration: MORPH_MS, delay: 70 + index * 40, easing: SHEET_EASE, fill: 'backwards' }));
  };
  // fiche en train de se ranger dans l'ile (ou qui attend la camera) : l'explication en ressort juste apres
  if (document.body.classList.contains('island-landing') && scanUi.landing) scanUi.landing.then(open); else open();
}
function releaseHelpHold() {
  if (!scanUi.hold) return;
  scanUi.hold = false;
  layoutDrawer();
}
function closeHelpDialog(dialog) {
  if (!dialog.open) return;
  if (!helpMorphs()) { dialog.close(); return; }
  const options = { duration: MORPH_MS * 0.9, easing: SHEET_EASE, fill: 'forwards' };
  const shrink = dialog.animate([{ clipPath: fullInset }, { clipPath: insetOf(islandRect('live')) }], options);
  helpVeil(dialog).animate([{ opacity: 0 }, { opacity: 1 }], { duration: MORPH_MS * 0.5, delay: MORPH_MS * 0.08, easing: 'ease-out', fill: 'forwards' });
  [...dialog.children].filter((part) => !part.classList.contains('morph-veil')).forEach((part) => part.animate([
    { opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: MORPH_MS * 0.45, easing: 'ease-in', fill: 'forwards' }));
  setTimeout(releaseHelpHold, 120);
  shrink.finished.catch(() => {}).then(() => {
    dialog.close();
    dialog.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
    const island = $('#island');
    if (island.animate) island.animate([{ transform: 'translateX(-50%) scale(1.04)' }, { transform: 'translateX(-50%) scale(1)' }], { duration: 380, easing: 'cubic-bezier(.34, 1.56, .64, 1)' });
  });
}
// fermee autrement (touche Echap) : le tiroir ne reste pas en bas
for (const id of ['#verif-help', '#restock-help']) $(id).addEventListener('close', releaseHelpHold);

// « Faire la vérif » sur une fiche : l'ile montre deja le lot pendant qu'il se charge
function islandPending(lot, kicker = 'Vérif') {
  if (!lot) return;
  scanUi.pending = { id: lot.id, title: lot.name, kicker };
}

// Recherche ouverte (search.js) depuis une fiche : son ecran grandit depuis le bouton « Chercher », l'ile de la
// recherche tombe du haut
function searchMorphIn(origin) {
  const node = $('#search');
  if (!node || !node.animate || reduceMotion()) return;
  const rect = origin && origin.getBoundingClientRect ? origin.getBoundingClientRect() : null;
  const from = rect && rect.width ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height, radius: 12 }
    : { top: appHeight() / 2 - 40, left: window.innerWidth / 2 - 40, width: 80, height: 80, radius: 40 };
  const under = shownScreen(true);
  if (under) statusStrip(topColor(under), '#000', MORPH_MS); // la barre d'etat reste en place
  node.animate([{ clipPath: insetOf(from) }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], { duration: MORPH_MS, easing: SHEET_EASE });
  const head = $('#search-island');
  if (head) head.animate([{ opacity: 0, transform: 'translateY(-24px) scale(.8)' }, { opacity: 1, transform: 'none' }],
    { duration: 620, delay: 160, easing: 'cubic-bezier(.34, 1.4, .5, 1)', fill: 'backwards' });
}

// « Chercher » sur une fiche ouverte depuis le scanner : la fiche se replie dans l'ile de la recherche (deja ouverte
// dessous), qui prend la suite ; la fiche se ferme
function ficheIntoSearch() {
  const fiche = $('#fiche');
  const head = $('#search-island');
  const animate = !!fiche.animate && !reduceMotion() && head;
  scanUi.toSearch = true;
  if (animate) { fiche.classList.add('leaving'); fiche.style.zIndex = '60'; }
  closeFiche();
  if (!animate) return;
  const rect = head.getBoundingClientRect();
  const to = { top: rect.top, left: rect.left, width: rect.width, height: rect.height, radius: 24 };
  const options = { duration: MORPH_MS, easing: SHEET_EASE, fill: 'forwards' };
  statusStrip(topColor(fiche), '#000', MORPH_MS);
  const shrink = fiche.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)' }, { clipPath: insetOf(to) }], options);
  fiche.querySelector('.morph-veil').animate([{ opacity: 0 }, { opacity: 1 }], { duration: MORPH_MS * 0.55, delay: MORPH_MS * 0.08, easing: 'ease-out', fill: 'forwards' });
  [...fiche.querySelectorAll('#fiche-bar, #fiche-body, #fiche-actions')].forEach((part) => part.animate([
    { opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }], { duration: MORPH_MS * 0.5, easing: 'ease-in', fill: 'forwards' }));
  head.animate([{ opacity: 0 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], { duration: MORPH_MS, easing: 'linear' });
  shrink.finished.catch(() => {}).then(() => {
    fiche.classList.remove('leaving');
    fiche.style.removeProperty('z-index');
    fiche.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
    head.animate([{ transform: 'scale(1.04)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.34, 1.56, .64, 1)' });
  });
}

// -- passages d'un ecran a l'autre ------------------------------------------------------------------------------------

// Demande d'Hippolyte (2026-12-12) : entre deux ecrans (accueil et ses pages, fiches, Gestion de la TECH), le nouvel
// ecran arrive de la droite et pousse l'ancien vers la gauche ; au retour, l'inverse. Jamais quand le scanner (ou la
// recherche) est d'un cote ou de l'autre : il a ses propres passages (l'ile).
// L'ecran d'avant n'existe plus une fois le nouveau affiche (ils partagent souvent le meme element, #home) : une copie
// figee (screenGhost) le remplace pendant l'animation. On la prend au moment de la navigation (pushApp, retour du
// navigateur : avant que l'ecran change), on anime a l'image suivante, quand le nouvel ecran est en place.

// Ecran affiche (son element), null au scanner ou a la recherche. underSearch : celui qui est sous la recherche
function shownScreen(underSearch = false) {
  const body = document.body.classList;
  if (!underSearch && searchOpen()) return null;
  if (body.contains('restock-open')) return $('#restock-screen');
  if (body.contains('fiche-open') && !body.contains('fiche-morph')) return $('#fiche');
  if (body.contains('home-mode')) return $('#home');
  return null;
}

// Feuille de style de la copie : celle de l'appli, « html » et « body » devenus des classes (la copie vit dans une
// ombre, shadow DOM, ou ces elements n'existent pas). null : navigateur sans feuilles adoptables (pas de copie).
let ghostSheet;
function ghostStyles() {
  if (ghostSheet !== undefined) return ghostSheet;
  ghostSheet = null;
  try {
    const sheet = new CSSStyleSheet();
    const swap = (selector) => selector.replace(/(^|[\s,>+~(])(html|body)(?=$|[\s.#:[,>+~)])/g, '$1.ghost-$2');
    const text = (rules) => [...rules].map((rule) => {
      if (rule instanceof CSSStyleRule) return `${swap(rule.selectorText)} { ${rule.style.cssText} }`;
      if (rule.cssRules && rule.conditionText !== undefined) return `@media ${rule.conditionText} { ${text(rule.cssRules)} }`;
      return rule instanceof CSSKeyframesRule ? rule.cssText : '';
    }).join('\n');
    const own = [...document.styleSheets].filter((item) => item.href && item.href.includes('app.css'));
    sheet.replaceSync(own.map((item) => text(item.cssRules)).join('\n'));
    ghostSheet = sheet;
  } catch (e) { /* feuilles adoptables indisponibles */ }
  return ghostSheet;
}

// Copie figee d'un ecran, posee a sa place par-dessus tout (defilements, dessins des graphes et champs compris).
// Elle vit dans une ombre (shadow DOM) : le reste de l'appli, qui cherche ses elements dans toute la page (pages de
// l'accueil, onglets...), ne la voit pas et ne la modifie pas pendant qu'elle s'anime (copie qui changeait de page
// ou se vidait). Les classes du body y sont figees telles qu'elles etaient.
function screenGhost(screen) {
  const rect = screen.getBoundingClientRect();
  const sheet = ghostStyles();
  if (!rect.width || !rect.height || !sheet || !document.body.attachShadow) return null;
  const copy = screen.cloneNode(true);
  copy.removeAttribute('hidden');
  copy.style.height = '100%';
  const frame = el('div', { class: 'ghost-html' }, el('div', { class: 'ghost-body ' + document.body.className }, copy));
  const ghost = el('div', { class: 'screen-ghost', 'aria-hidden': 'true' });
  ghost.inert = true;
  const shadow = ghost.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [sheet];
  shadow.append(frame);
  Object.assign(ghost.style, { top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  document.body.append(ghost);
  const from = [screen, ...screen.querySelectorAll('*')];
  const to = [copy, ...copy.querySelectorAll('*')];
  from.forEach((node, index) => {
    const twin = to[index];
    if (!twin) return;
    if (node.scrollTop || node.scrollLeft) { twin.scrollTop = node.scrollTop; twin.scrollLeft = node.scrollLeft; }
    if (node instanceof HTMLCanvasElement && node.width && node.height) {
      try { twin.getContext('2d').drawImage(node, 0, 0); } catch (e) { /* dessin illisible : la copie reste vide */ }
    }
    if ((node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement) && node.value !== twin.value) {
      twin.value = node.value;
    }
    if (node instanceof HTMLInputElement) twin.checked = node.checked;
  });
  ghost.copy = copy;
  return ghost;
}

const SLIDE_MS = 380;
let slide = null; // passage en attente de l'image suivante : { ghost, from, dir }

// Barre d'etat du telephone (heure, batterie) : les ecrans passent dessous (viewport-fit=cover, appli installee),
// leur barre du haut la colore. Pendant un passage, une bande fixe de sa hauteur la recouvre : elle ne glisse pas
// avec les ecrans, sa couleur passe seulement de celle de l'ecran quitte a celle du nouveau. Hauteur nulle (pas
// d'encoche, barre d'etat hors de la page) : rien ne change.
function topColor(screen) {
  const box = screen.getBoundingClientRect();
  const x = box.left + box.width / 2;
  const y = box.top + 1;
  let color = getComputedStyle(document.body).backgroundColor;
  let node = screen;
  while (node) {
    const style = getComputedStyle(node);
    if (/^rgb\(/.test(style.backgroundColor)) color = style.backgroundColor; // opaque (pas un fond translucide)
    node = [...node.children].find((child) => {
      if (getComputedStyle(child).display === 'none') return false;
      const rect = child.getBoundingClientRect();
      return rect.height > 0 && rect.top <= y && rect.bottom > y && rect.left <= x && rect.right > x;
    });
  }
  return color;
}

function statusStrip(from, to, duration) {
  for (const old of document.querySelectorAll('.status-strip')) old.remove();
  const strip = el('div', { class: 'status-strip', 'aria-hidden': 'true' });
  strip.style.background = from;
  document.body.append(strip);
  if (!strip.offsetHeight) { strip.remove(); return; }
  const run = strip.animate([{ background: from }, { background: to }], { duration, easing: SHEET_EASE, fill: 'forwards' });
  const end = () => strip.remove();
  run.finished.then(end, end);
}

// Navigation qui commence (dir 'forward' : nouvel ecran ; 'back' : retour) : copie de l'ecran affiche, animee a
// l'image suivante. Deux navigations a la suite (page de l'accueil puis son ecran) : un seul passage, depuis le
// premier ecran.
function screenSlide(dir) {
  if (slide) { slide.dir = dir; return; }
  if (reduceMotion() || !document.body.animate) return;
  if (document.querySelector('dialog[open]')) return;
  const from = shownScreen();
  for (const old of document.querySelectorAll('.screen-ghost')) old.remove(); // passage d'avant pas fini
  if (!from) {
    // on quitte le scanner ou la recherche : l'ecran suivant sortira de l'ile (scanOrigin)
    const scan = scanOrigin();
    if (scan) { slide = { scan, dir }; requestAnimationFrame(runScreenSlide); }
    return;
  }
  const ghost = screenGhost(from);
  if (!ghost) return;
  slide = { ghost, from, dir, color: topColor(from) };
  requestAnimationFrame(runScreenSlide);
}

function runScreenSlide() {
  const { ghost, dir, scan, color } = slide;
  slide = null;
  const to = shownScreen();
  if (scan) { growFromIsland(scan, to); return; }
  // vers le scanner ou la recherche (leurs propres passages), ou rien de nouveau : pas de glissement
  if (!to || !ghost.isConnected) { ghost.remove(); return; }
  const back = dir === 'back';
  statusStrip(color, topColor(to), SLIDE_MS);
  const options = { duration: SLIDE_MS, easing: SHEET_EASE };
  // aller : le nouvel ecran passe par-dessus la copie ; retour : la copie (l'ecran qu'on quitte) part a droite
  ghost.style.zIndex = back ? '62' : '58';
  const raised = !back;
  if (raised) { to.style.position = getComputedStyle(to).position === 'static' ? 'relative' : ''; to.style.zIndex = '59'; }
  const shadow = '0 0 28px rgba(0, 0, 0, .22)';
  const moving = back ? ghost : to;
  const under = back ? to : ghost;
  // la copie garde sa derniere position jusqu'a son retrait (fill) : sans cela, au retour, elle revenait couvrir
  // l'ecran une image avant d'etre retiree (l'ecran quitte reapparaissait en eclair)
  const run = moving.animate([{ transform: back ? 'none' : 'translateX(100%)', boxShadow: shadow },
    { transform: back ? 'translateX(100%)' : 'none', boxShadow: shadow }], { ...options, fill: back ? 'forwards' : 'none' });
  under.animate([{ transform: back ? 'translateX(-28%)' : 'none' }, { transform: back ? 'none' : 'translateX(-28%)' }],
    { ...options, fill: back ? 'none' : 'forwards' });
  if (!back) ghost.animate([{ filter: 'brightness(1)' }, { filter: 'brightness(.82)' }], { ...options, fill: 'forwards' });
  const end = () => {
    ghost.remove();
    if (raised) { to.style.removeProperty('z-index'); to.style.removeProperty('position'); }
  };
  run.finished.then(end, end);
}

// Ecran de scan qu'on quitte (scanner, recherche) : rectangle de son ile, et derniere image de sa camera (prise
// maintenant, avant qu'elle s'arrete), posee en fond pendant que l'ecran suivant sort de l'ile. null : pas d'ile.
function scanOrigin() {
  let rect = null;
  let radius = 22;
  let video = null;
  if (searchOpen() && $('#search-island')) {
    rect = $('#search-island').getBoundingClientRect();
    radius = 24;
    video = $('#search-video');
  } else if (document.body.classList.contains('scan-ui')) {
    rect = $('#island').getBoundingClientRect();
    radius = parseFloat(getComputedStyle($('#island')).borderTopLeftRadius) || 22;
    video = $('#video');
  }
  if (!rect || !rect.width) return null;
  const backdrop = el('div', { class: 'screen-ghost scan-backdrop', 'aria-hidden': 'true' });
  Object.assign(backdrop.style, { top: '0px', left: '0px', width: '100%', height: `${appHeight()}px`, display: 'none' });
  if (video && video.videoWidth) {
    const canvas = el('canvas', {});
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    try { canvas.getContext('2d').drawImage(video, 0, 0); backdrop.append(canvas); } catch (e) { /* image illisible : fond noir */ }
  }
  document.body.append(backdrop);
  return { rect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height, radius }, backdrop };
}

// L'ecran suivant grandit depuis l'ile de l'ecran de scan quitte (comme la fiche qui sort de l'ile du scanner),
// sur la derniere image de la camera. Vers un autre ecran de scan (fiche qui sort deja de l'ile, scanner) : rien.
function growFromIsland(scan, to) {
  const { backdrop, rect } = scan;
  if (!to || !backdrop.isConnected) { backdrop.remove(); return; }
  // la barre d'etat reste en place : du noir de la camera a la couleur du nouvel ecran
  statusStrip('#000', topColor(to), MORPH_MS);
  backdrop.style.display = '';
  backdrop.style.zIndex = '58';
  const position = getComputedStyle(to).position === 'static' ? 'relative' : '';
  to.style.position = position;
  to.style.zIndex = '59';
  const veil = el('div', { class: 'morph-veil scan-veil' });
  to.append(veil);
  const options = { duration: MORPH_MS, easing: SHEET_EASE };
  const grow = to.animate([{ clipPath: insetOf(rect) }, { clipPath: 'inset(0px 0px 0px 0px round 0px)' }], options);
  veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MORPH_MS * 0.6, easing: 'ease-out', fill: 'forwards' });
  const end = () => {
    backdrop.remove();
    veil.remove();
    to.style.removeProperty('z-index');
    to.style.removeProperty('position');
  };
  grow.finished.then(end, end);
}

// La loupe (« Chercher » d'une fiche ou d'une page) : l'ecran se reduit dans l'ile de la recherche, ouverte dessous
// (comme la fiche ouverte depuis le scanner, ficheIntoSearch) ; l'ecran lui-meme reste en dessous, le retour y revient
function screenIntoSearch() {
  const head = $('#search-island');
  const from = shownScreen(true);
  if (!head || !from) return false;
  const ghost = screenGhost(from);
  if (!ghost) return false;
  ghost.style.zIndex = '60';
  // l'ecran reste tel quel par-dessus la recherche jusqu'a ce que sa camera montre une image
  cameraReady($('#search-video'), 2500).then(() => searchShrink(ghost, head));
  return true;
}

function searchShrink(ghost, head) {
  if (!ghost.isConnected || !searchOpen()) { ghost.remove(); return; }
  const veil = el('div', { class: 'morph-veil' });
  ghost.shadowRoot.append(veil);
  const rect = head.getBoundingClientRect();
  const to = { top: rect.top, left: rect.left, width: rect.width, height: rect.height, radius: 24 };
  const options = { duration: MORPH_MS, easing: SHEET_EASE, fill: 'forwards' };
  statusStrip(topColor(ghost.copy), '#000', MORPH_MS);
  const shrink = ghost.animate([{ clipPath: 'inset(0px 0px 0px 0px round 0px)' }, { clipPath: insetOf(to) }], options);
  veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MORPH_MS * 0.55, delay: MORPH_MS * 0.08, easing: 'ease-out', fill: 'forwards' });
  ghost.copy.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }],
    { duration: MORPH_MS * 0.5, easing: 'ease-in', fill: 'forwards' });
  head.animate([{ opacity: 0 }, { opacity: 0, offset: 0.75 }, { opacity: 1 }], { duration: MORPH_MS, easing: 'linear' });
  shrink.finished.catch(() => {}).then(() => {
    ghost.remove();
    head.animate([{ transform: 'scale(1.04)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.34, 1.56, .64, 1)' });
  });
}

// recherche refermee avant que sa camera soit prete : l'ecran fige qui attendait disparait
function dropSearchGhost() {
  // (pas le fond de camera du passage qui sort de l'ile de la recherche, pose juste avant)
  for (const ghost of document.querySelectorAll('.screen-ghost:not(.scan-backdrop)')) ghost.remove();
}

// dernier bouton touche (Safari ne donne pas le focus aux boutons) : d'ou part l'ecran de la recherche
let pressedButton = null;
document.addEventListener('pointerdown', (event) => { pressedButton = event.target.closest('button'); }, true);
const lastPressed = () => (pressedButton && pressedButton.isConnected ? pressedButton : null);

// -- branchements ----------------------------------------------------------------------------------------------------

$('#island').addEventListener('click', (event) => {
  if (event.target.closest('.island-open button, .island-ask button')) return;
  // etiquette demandee : le detail s'ouvre ou se referme
  if (scanUi.ask) { scanUi.ask.more = !scanUi.ask.more; renderIsland(); return; }
  if (scanUi.island === 'open') closeIsland(); else openIsland();
});
$('#island').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('#island').click(); }
  if (event.key === 'Escape') {
    if (scanUi.ask && scanUi.ask.more) { scanUi.ask.more = false; renderIsland(); } else closeIsland();
  }
});
$('#island-scrim').addEventListener('click', () => closeIsland());
for (const id of ['#drawer-handle', '#scan-head', '#scan-place', '#scan-progress', '#scan-strip']) {
  const node = $(id);
  node.addEventListener('pointerdown', drawerPointerDown);
  node.addEventListener('pointermove', drawerPointerMove);
  node.addEventListener('pointerup', drawerPointerUp);
  node.addEventListener('pointercancel', drawerPointerUp);
}
$('#drawer-handle').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  setSnap(scanUi.snap === 'peek' ? scanUi.open : 'peek');
});
window.addEventListener('resize', () => {
  if (!document.body.classList.contains('scan-ui')) return;
  layoutDrawer();
  if (scanUi.island === 'open') sizeIsland();
  if (scanUi.island === 'ask') sizeIslandAsk();
});
// la tete du tiroir change de hauteur (message plus long) : la position « scan actuel » suit
if (window.ResizeObserver) new ResizeObserver(() => { if (!scanUi.drag) layoutDrawer(); }).observe($('#scan-head'));
syncScanUi();
