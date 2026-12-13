/* QRProtec - front web : actions de la vérif (valider, reassort, annuler un scan, menus). */
'use strict';

// Actions

function blockers(needItems = true) {
  const missing = [];
  if (!state.lot) missing.push("scannez l'étiquette du lot");
  else if (!keyOk()) {
    const lot = keyMissing()[0];
    missing.push(`scannez l'étiquette clé ${lot.id === state.lotId ? 'du lot' : 'de ' + lot.name}, un QR code rangé à l'intérieur du lot`
      + (lot.key_location ? ` (${lot.key_location})` : ''));
  } else if (!labelOk()) {
    const lot = labelMissing();
    missing.push(`scannez l'étiquette ${labelTarget(lot)}`);
  }
  if (!hasIdentity()) missing.push(state.declaredAllowed ? 'scannez votre carte de connexion ou indiquez votre nom' : 'scannez votre carte de connexion');
  if (needItems && !scannedIids().size) missing.push('scannez au moins un objet');
  return missing;
}

// Valider sans avoir scanne l'etiquette du lot : grande popup « Scannez l'etiquette de B+ », fermee d'elle-meme quand
// l'etiquette est scannee (render). false si l'etiquette n'est pas ce qui manque.
function askLabel() {
  if (!state.lot || !keyOk() || labelOk()) return false;
  const lot = labelMissing();
  feedback.warn();
  // scanner en plein ecran : le tiroir s'efface, l'ile grandit avec la demande (scanner-ui.js), pas de popup
  if (scanUiAskLabel(lot)) return true;
  $('#label-needed-title').textContent = `Scannez l'étiquette ${labelTarget(lot)}`;
  $('#label-needed-text').textContent = "Pour valider, scannez d'abord le QR code collé sur le lot : il confirme "
    + `que vous vérifiez bien ${lot.name}.`;
  const dialog = $('#label-needed');
  if (!dialog.open) dialog.showModal();
  return true;
}
$('#label-needed-ok').addEventListener('click', () => $('#label-needed').close());

// Explication de la vérif (3 points), une fois par vérif apres la connexion, sauf « ne plus afficher ce message »
// (reglage verif_help_hidden, remis par un admin au poste). Attend que les autres popups soient fermees. Le fait
// qu'elle a ete montree est garde avec la vérif (state.helpShown, dans la session) : un rechargement de la page au
// milieu de la vérif (autorisation de la camera changee, onglet decharge) ne la remontre pas.
// « Faire le réassort » (restock-notes.js) a la sienne, qui se comporte pareil et se masque a part
// (restock_help_hidden) : jamais celle de la vérif pendant un reassort.
const HELPS = {
  verif: { dialog: 'verif-help', pref: 'verif_help_hidden' },
  restock: { dialog: 'restock-help', pref: 'restock_help_hidden' },
};
function maybeVerifHelp() {
  if (!state.user || !state.lot || inHome() || ficheOpen()) return;
  const kind = restockModeActive() ? 'restock' : 'verif';
  const help = HELPS[kind];
  if (webPref(help.pref)) return;
  // lot scelle : rien a scanner dans le lot, seulement l'etiquette du scelle (rappel montre si l'on ouvre le contenu)
  if (kind === 'verif' && sealWaiting(inCascade() ? levelLot() : state.lot)) return;
  const key = (kind === 'restock' ? 'restock:' : '') + state.user.matricule + ':' + state.lotId;
  if (state.helpShown === key || document.querySelector('dialog[open]')) return;
  state.helpShown = key;
  save();
  $(`#${help.dialog}-hide`).checked = false;
  helpSlide(kind, 0);
  showHelpDialog($(`#${help.dialog}`)); // sort de l'ile du scanner (scanner-ui.js)
}
// nouvelle vérif (vérif quittee ou enregistree, « Lancer une vérif ») : le rappel s'affiche de nouveau, meme lot compris
function resetVerifHelp() {
  state.helpShown = '';
}
// Pages de l'explication : une seule visible, les points du bas suivent, le bouton dit « Suivant » puis « C'est parti »
const helpPage = { verif: 0, restock: 0 };
function helpSlide(kind, index) {
  const id = HELPS[kind].dialog;
  helpPage[kind] = index;
  const slides = [...document.querySelectorAll(`#${id} .slide`)];
  slides.forEach((slide, i) => { slide.hidden = i !== index; });
  document.querySelectorAll(`#${id} .slides-dots span`).forEach((dot, i) => dot.classList.toggle('on', i === index));
  $(`#${id}-ok`).textContent = index < slides.length - 1 ? 'Suivant' : "C'est parti";
  $(`#${id} .slides-track`).scrollTop = 0;
}
for (const [kind, help] of Object.entries(HELPS)) {
  $(`#${help.dialog}-ok`).addEventListener('click', async () => {
    if (helpPage[kind] < document.querySelectorAll(`#${help.dialog} .slide`).length - 1) { helpSlide(kind, helpPage[kind] + 1); return; }
    closeHelpDialog($(`#${help.dialog}`)); // se range dans l'ile, la liste monte (scanner-ui.js)
    if (!$(`#${help.dialog}-hide`).checked || !state.user) return;
    try {
      await setWebPrefs({ [help.pref]: true });
    } catch (e) { toast(e.message, true); }
  });
  // « Tester le son » : les deux bips de la vérif (compté, puis probleme), sans l'ecran rouge
  setLabel($(`#${help.dialog}-sound`), 'volume', 'Tester le son');
  $(`#${help.dialog}-sound`).addEventListener('click', () => {
    tone(1320, 0, 0.08, 'sine', 0.2);
    tone(880, 0.6, 0.18);
    tone(440, 0.82, 0.3);
  });
}

// partial : verif partielle, seuls les lots rendus complets par les scans sont verifies (les autres items
// scannes sont ajoutes a leur lot comme un reassort)
// Sans badge, si le serveur l'autorise : le nom est demande une fois et garde sur ce navigateur
async function askDeclaredName() {
  const name = ((await promptDialog({ title: 'Sans carte', text: 'Indiquez votre nom (prénom et nom).',
    value: state.declaredName, placeholder: 'Prénom Nom', maxlength: 30 })) || '').trim();
  if (!name) return false;
  state.declaredName = name.slice(0, 30);
  save(); render();
  return true;
}

// Valider une vérif : plus d'invite qui se declare lui-meme (Hippolyte, 2026-12-04). Sans compte, la connexion
// (ou le nom declare si le serveur l'autorise) est demandee comme pour une vérif seule.
async function ensureVerifIdentity() {
  return ensureIdentity();
}

async function ensureIdentity() {
  return hasIdentity() || !state.declaredAllowed || askDeclaredName();
}

// Le serveur a refuse l'identite : il dit si le nom declare est (encore) accepte
function identityRefused(e) {
  if (!e.data || !e.data.login_required) return;
  state.declaredAllowed = !!e.data.declared_identity;
}

// Vérif à plusieurs : chacun valide sa partie, le dernier participant connecte envoie la vérif commune.
// auto : le serveur demande l'envoi (les autres participants sont partis), sans redemander de confirmation.
// forced : reassort fait ou « Valider la vérif incomplète » (restock.js), sans ecran de reassort.
async function validate(partial = false, auto = false, forced = false) {
  if (state.busy) return;
  if (!forced) incompleteReason = ''; // forced : raison donnee a « Valider la vérif incomplète » (restock.js)
  if (!auto && !await ensureVerifIdentity()) return;
  // « Faire le réassort » ou tout le lot a ete scanne : enregistre comme une vérif complete, puis on quitte le
  // reassort comme apres « Valider le réassort » (fiche du lot ou depart)
  const restockOf = restockModeActive() ? state.lot.id : '';
  const missing = blockers(false);
  if (missing.length) {
    if (auto) live.unvalidate();
    if (!auto && askLabel()) return;
    feedback.warn(); toast('Pour valider : ' + missing.join(', ') + '.', true); return;
  }
  // il manque des items : ecran de reassort (liste de courses, scan du reassort) au lieu de valider incomplet
  if (!auto && !partial && !forced && askRestock(sessionLots().map((lot) => lot.id))) return;
  const team = live.inTeam();
  if (team && !auto) {
    state.busy = true;
    render();
    const answer = await live.validate(partial);
    state.busy = false;
    if (!answer) { render(); toast('Connexion à la vérif commune perdue : réessayez.', true); return; }
    if (!answer.submit) {
      state.waitingTeam = true;
      feedback.good();
      showInfo('ok', '✔ Votre partie de la vérif est validée',
        answer.waiting.length ? `En attente de ${answer.waiting.join(', ')}.` : 'En attente des autres participants.',
        'Le compte rendu s\'affichera quand tout le monde aura validé.');
      render();
      return;
    }
  }
  const lots = sessionLots();
  const plan = planSession();
  const verified = partial ? plan.lots.filter((row) => row.complete).map((row) => row.lot)
    : lots.filter((lot) => !plan.intact.has(lot.id));
  const sealed = verified.filter((lot) => lot.is_sealed).map((lot) => lot.name);
  const confirmed = async () => {
    if (auto) return true;
    if (sealed.length && !await confirmBreakSeal(sealed)) return false;
    if (partial) {
      const names = verified.filter((lot) => lot.items && (lot.requirements.length || lot.items.length)).map((lot) => lot.name);
      return confirmDialog('Vérif partielle ?', `Seuls ${names.join(', ') || 'les lots complets'} seront vérifiés. `
        + `Les autres objets scannés sont ajoutés à leur lot (réassort${state.restockRecommends ? ', vérif recommandée' : ''}).`, 'Valider');
    }
    const expected = lots.reduce((sum, lot) => sum + expectedGroups(lot, plan).remaining, 0);
    const what = isMulti() ? 'les lots seront incomplets' : 'le lot sera incomplet';
    // rien a prendre au stock (cases, comptes) : question d'avant. Les items en plus (hors definition) n'y comptent pas
    if (!expected || forced) return true;
    const reason = await confirmIncomplete('Valider quand même ?',
      `${nb(expected, 'objet attendu', 'objets attendus')} ${pl(expected, 'manque', 'manquent')} : ${what}.`, 'Valider incomplet');
    if (reason === null) return false;
    incompleteReason = reason;
    return true;
  };
  if (!await confirmed()) { if (team || auto) live.unvalidate(); return; }
  state.busy = true;
  render();
  try {
    const credentials = live.credentials();
    const name = state.lot.name;
    const report = await sendVerif({
      lots: sessionEntries(),
      labels: [...labeledIds()],
      ...identity(),
      items: [...scannedIids()],
      places: scanPlaces(),
      // etiquettes de scelle scannees : lots scelles intacts, comptes comme verifies
      sealed: allScanned().filter((entry) => entry.kind === 'seal' && !entry.error).map((entry) => ({ id: entry.iid, code: entry.key })),
      checked: checkedMap(allScanned()),
      counts: countsMap(allScanned()),
      ...scanTiming(allScanned()),
      partial,
      full: state.full,
      ...(incompleteReason ? { comment: incompleteReason } : {}),
      ...debugScanBody(),
      ...(credentials ? { live: credentials } : {}),
    }, name);
    incompleteReason = '';
    state.waitingTeam = false;
    state.scanned = [];
    if (report) showReport(report); else feedback.good();
    live.done(report);
    forgetLot(report ? 'Vérif enregistrée. Scannez un objet ou l\'étiquette d\'un lot pour en commencer une autre.'
      : `✔ Vérif de ${name} gardée sur ce téléphone (hors connexion) : elle sera envoyée dès le retour du réseau.`);
    loadLots();
    if (restockOf) { state.restock = null; restockGoBack(restockOf); } else backToDepart();
  } catch (e) {
    identityRefused(e);
    if (team || auto) live.unvalidate();
    state.waitingTeam = false;
    feedback.bad();
    toast('Vérif refusée : ' + e.message, true);
  } finally {
    state.busy = false;
    save();
    render();
  }
}

// Sans lot scanne : les items scannes sont sortis du stock (ex : pris pour une intervention). Ils redeviennent
// normaux s'ils reapparaissent a une verif, sinon ils comptent comme utilises au bout d'un mois (ou a peremption).
// Vérif en cascade : scans compris dans la validation des lots scope (lieu du scan : le lot ou l'on etait entre)
const scopeEntries = (scope) => allScanned().filter((entry) => !entry.error && scope.has(entry.place || state.lotId));

function entriesPayload(entries) {
  const items = new Set();
  const places = {};
  const sealed = [];
  for (const entry of entries) {
    if (entry.kind === 'seal') { sealed.push({ id: entry.iid, code: entry.key }); continue; }
    if (entry.kind === 'check') continue;
    for (const iid of entry.kind === 'item' ? [entry.iid] : entry.items || []) {
      items.add(iid);
      if (entry.place) places[iid] = entry.place;
    }
  }
  return { items: [...items], places, sealed, checked: checkedMap(entries), counts: countsMap(entries),
    gauges: gaugesMap(entries), ...scanTiming(entries) };
}

// Heures de l'appareil envoyees avec la vérif : debut ("started_at", etiquette du lot ou fin de l'etape precedente) et
// heure du scan de chaque item ("scanned_at" : {iid: heure}), recalees par le serveur comme done_at (duree de la vérif
// et dernier scan de chaque item dans le rapport d'etat). Scans d'un autre participant : sans heure ici.
function scanTiming(entries) {
  const scanned = {};
  for (const entry of entries) {
    if (!entry.at || entry.error || entry.kind === 'seal' || entry.kind === 'check') continue;
    for (const iid of entry.kind === 'item' ? [entry.iid] : entry.items || []) scanned[iid] = entry.at;
  }
  const first = Object.values(scanned).sort()[0] || '';
  const started = state.startedAt && (!first || state.startedAt < first) ? state.startedAt : first;
  return started ? { started_at: started, scanned_at: scanned } : { scanned_at: scanned };
}

// Lots valides par une validation de la vérif en cascade (compte rendu du serveur) : notes, et leurs scans retires
function stepDone(report, sent, by = '') {
  const at = new Date().toISOString();
  for (const row of report.lots || []) {
    if (row.verified || row.sealed) state.done[row.id] = { at, by, complete: !!row.complete, sealed: !!row.sealed,
      verif: row.verif_id || report.verif_id || null }; // compte rendu commun a la fin de la cascade
  }
  const gone = new Set(sent);
  state.scanned = state.scanned.filter((entry) => !(entry.kind === 'pack' ? (entry.items || []).some((iid) => gone.has(iid))
    : entry.kind === 'check' ? !!state.done[entry.iid] : gone.has(entry.iid)));
}

// Valider le lot en cours de la vérif en cascade (partial : vérif partielle ou reassort de ce lot). Il est enregistre
// tout de suite, avec ses sous-lots commences ; on revient au lot qui le contient. Au lot global, la vérif se termine.
// Vérif lancee sur un kit a scelle obligatoire du lot global, et l'on y est : sa validation (complet ou non) termine
// la vérif. Hippolyte (2026-12-13) : une vérif de scelle n'enchaine jamais sur la vérif en cascade du lot parent.
const sealNextLevel = () => inCascade() && !!state.startedIn && levelId() === state.startedIn
  && !!(lotById(state.startedIn) || {}).seal_required;

// Vérif en cascade : le lot ou l'on est (pas le lot global) est complet, rien d'attendu n'y manque, et peut etre
// valide sans question
function levelComplete() {
  if (!inCascade() || state.busy || levelId() === state.lotId) return false;
  const top = levelLot();
  const scope = scopeOf(top.id);
  if (!scopeEntries(scope).length && ownContent(top)) return false; // rien scanne ici
  if (blockers(false).length) return false;
  const plan = planSession();
  const lots = sessionLots().filter((lot) => scope.has(lot.id) && !plan.intact.has(lot.id));
  return !lots.some((lot) => lot.is_sealed) && lots.reduce((sum, lot) => sum + expectedGroups(lot, plan).remaining, 0) === 0;
}

// Scan d'un item ou d'une etiquette du lot `id`, hors du lot ou l'on est : les lots complets qu'on quitte ainsi
// sont valides automatiquement (on remonte tant que `id` n'est pas dedans). Renvoie les noms des lots valides.
// ask : un lot incomplet ou l'on a commence a scanner (et ou personne d'autre n'est) fait demander quoi faire
// (leaveLevelPopup). Renvoie {names, stay} : stay, on reste dans le lot (choix « Rester »).
async function leaveCompleteLevels(id, ask = false) {
  const names = [];
  while (!isUnder(id, levelId()) && levelId() !== state.lotId) {
    if (sealNextLevel()) break; // kit a scelle dont on fait la vérif : on n'en remonte pas vers son lot parent
    const before = levelLot();
    if (closeReopened(before.id)) { // lot valide rouvert pour le voir, rien change : il reste valide
      state.path.pop();
      state.current = levelId();
      continue;
    }
    const complete = levelComplete();
    if (!complete) {
      const scope = scopeOf(before.id);
      if (!ask || !scopeEntries(scope).length || othersLevels()[before.id]) break;
      const choice = await leaveLevelPopup(before, lotById(id), scope);
      if (choice === 'stay') return { names, stay: true };
      if (choice !== 'validate') break;
      await validateStep(false, true);
    } else {
      await validateStep(false);
    }
    if (levelId() === before.id) break; // refusee
    names.push(`${before.name} ${complete ? 'complet' : 'incomplet'}`);
  }
  return { names, stay: false };
}

// Popup « Passer a … ? » : valider le lot incomplet, passer sans le valider, ou y rester. Ignoree, le scan suivant
// vaut « Passer » (handleCode).
let leavePopup = null; // resolve de la popup ouverte
function leaveLevelPopup(level, target, scope) {
  const plan = planSession();
  const missing = sessionLots().filter((lot) => scope.has(lot.id) && !plan.intact.has(lot.id))
    .reduce((sum, lot) => sum + expectedGroups(lot, plan).remaining, 0);
  const dialog = $('#leave-level');
  $('#leave-level-title').textContent = `Passer à ${target ? target.name : 'un autre lot'} ?`;
  $('#leave-level-text').textContent = `${level.name} est incomplet : ${nb(missing, 'objet attendu', 'objets attendus')} pas encore ${pl(missing, 'scanné')}.`;
  $('#leave-level-validate').textContent = `Valider ${level.name} incomplet (les non scannés passent manquants)`;
  $('#leave-level-skip').textContent = `Passer sans valider (${level.name} reste à faire, scans gardés)`;
  $('#leave-level-stay').textContent = `Rester dans ${level.name}`;
  // raison facultative du lot laisse incomplet, envoyee avec sa validation
  const reason = reasonField();
  $('#leave-level-reason').replaceChildren(reason.node);
  feedback.warn();
  return new Promise((resolve) => {
    if (leavePopup) leavePopup('skip');
    const close = (choice) => {
      if (leavePopup !== close) return;
      leavePopup = null;
      dialog.onclose = null;
      if (dialog.open) dialog.close();
      resolve(choice);
    };
    leavePopup = close;
    $('#leave-level-validate').onclick = () => { incompleteReason = reason.value(); close('validate'); };
    $('#leave-level-skip').onclick = () => close('skip');
    $('#leave-level-stay').onclick = () => close('stay');
    dialog.onclose = () => close('stay'); // Echap
    dialog.showModal();
  });
}

// Lot scelle dans une vérif : la valider brise le scelle
function confirmBreakSeal(names) {
  return confirmDialog('Briser le scellé ?', `${names.join(', ')} : scellé. Valider une vérif brisera le scellé.`, 'Valider et briser le scellé', 'warning');
}

// confirmed : lot incomplet deja confirme (popup « Passer a … », reassort fait ou « Valider la vérif incomplète »)
async function validateStep(partial = false, confirmed = false) {
  if (state.busy) return;
  // confirmed : raison deja donnee (popup « Passer a … », « Valider la vérif incomplète »), gardee pour les lots
  // valides a la suite (reassort de fin) ; sinon demandee plus bas si le lot est incomplet
  if (!confirmed) incompleteReason = '';
  if (!await ensureVerifIdentity()) return;
  // etape qui attend le compte rendu du serveur (fin de la vérif, reassort...) : apres les etapes encore en envoi
  if (stepsPending() && !backgroundStep(levelLot(), partial)) {
    state.busy = true;
    render();
    try { await stepsIdle(); } finally { state.busy = false; }
  }
  // fin de la vérif en cascade avec des lots au reassort de fin : leur reassort d'abord (restock.js), puis chacun est
  // valide avant le lot global
  if (levelId() === state.lotId && !partial && pendingLater().length) {
    if (!confirmed) { askEndRestock(); return; }
    if (!await validateLater()) return;
  }
  const top = levelLot();
  const atRoot = top.id === state.lotId;
  const exclude = excludedFor(top.id);
  const scope = scopeOf(top.id, exclude);
  const entries = scopeEntries(scope);
  const pendingSubs = [...scope].some((id) => id !== top.id);
  if ((!ownContent(top) && !top.storage && !entries.length && !pendingSubs) || (atRoot && !entries.length)) {
    // lot de regroupement sans rien a enregistrer : ses sous-lots sont deja faits (ou laisses tels quels) ; lot global
    // ou l'on n'a rien scanne (rootUntouched) : pas de vérif du lot global, la vérif se termine
    if (atRoot) finishCascade(); else { toast(`${top.name} : rien d'autre à valider.`); goUp(); }
    return;
  }
  const missing = blockers(false);
  if (missing.length) {
    if (askLabel()) return;
    feedback.warn(); toast('Pour valider : ' + missing.join(', ') + '.', true); return;
  }
  const plan = planSession();
  const lots = sessionLots().filter((lot) => scope.has(lot.id) && !plan.intact.has(lot.id));
  const verified = partial ? plan.lots.filter((row) => row.complete && scope.has(row.lot.id)).map((row) => row.lot) : lots;
  const sealedNames = verified.filter((lot) => lot.is_sealed).map((lot) => lot.name);
  if (sealedNames.length && !await confirmBreakSeal(sealedNames)) return;
  if (partial) {
    const names = verified.filter(ownContent).map((lot) => lot.name);
    if (!await (names.length ? confirmDialog('Vérif partielle ?', `Seuls ${names.join(', ')} seront vérifiés. `
      + `Les autres objets scannés sont ajoutés à leur lot (réassort${state.restockRecommends ? ', vérif recommandée' : ''}).`, 'Valider')
      : top.storage ? confirmDialog(`Ranger dans ${top.name} ?`, `Les objets scannés sont rangés dans ${top.name} et la vérif se termine.`, 'Ranger')
      : confirmDialog(`Réassort de ${top.name} ?`, 'Les objets scannés sont ajoutés au lot sans vérif complète. ' + restockNote(top), 'Ajouter au lot'))) return;
  } else {
    const expected = lots.reduce((sum, lot) => sum + expectedGroups(lot, plan).remaining, 0);
    const subs = lots.filter((lot) => lot.id !== top.id && ownContent(lot)).map((lot) => lot.name);
    // il manque des items : ecran de reassort (au fur et a mesure, ou a la fin de la vérif du lot global)
    if (expected && !confirmed && !top.storage && askRestock(lots.map((lot) => lot.id), top.id)) return;
    if (expected && !confirmed) {
      const reason = await confirmIncomplete('Valider quand même ?', `${nb(expected, 'objet attendu', 'objets attendus')} ${pl(expected, 'manque', 'manquent')} : ${top.name} sera incomplet`
        + (subs.length ? ` (avec ${subs.join(', ')})` : '') + '.', 'Valider incomplet');
      if (reason === null) return;
      incompleteReason = reason;
    }
  }
  // objets pris dans un autre lot de la vérif (deja valide ou non) qui n'aurait plus son compte : prevenir avant
  const broken = brokenLots(entries, scope);
  if (broken.length && !await confirmBroken(broken, top)) return;
  const payload = entriesPayload(entries);
  // sous-lot de la cascade : envoye en arriere-plan, on remonte (ou passe au lot scanne) tout de suite
  const background = backgroundStep(top, partial);
  state.busy = true;
  render();
  try {
    const credentials = live.credentials();
    const body = {
      lots: [{ id: top.id, key: top.id === state.lotId ? state.lotKey : state.keys[top.id] || '' }],
      keys: sessionEntries().filter((entry) => entry.key && entry.id !== top.id),
      labels: [...labeledIds()],
      exclude,
      ...identity(),
      ...payload,
      partial,
      full: state.full,
      step: true,
      finish: atRoot && !partial, // lot global valide : on quitte la vérif commune cote serveur aussi
      // raison de la vérif incomplete (le serveur ne la garde que sur les lots incomplets)
      ...(incompleteReason ? { comment: incompleteReason } : {}),
      ...debugScanBody(),
      ...(credentials ? { live: credentials } : {}),
    };
    // en arriere-plan : compte rendu local d'apres le plan de la vérif, celui du serveur le corrige a son arrivee
    const report = background ? { ...offlineReport(verified, plan, payload.sealed), offline: false, pending: true }
      : (await sendVerif(body, top.name)) || offlineReport(verified, plan, payload.sealed);
    const before = state.scanned;
    stepDone(report, [...payload.items, ...payload.sealed.map((row) => row.id)]);
    markBroken(broken, top);
    state.startedAt = new Date().toISOString(); // l'etape suivante de la vérif en cascade commence
    state.scanned = state.scanned.filter((entry) => !(entry.kind === 'seal' && payload.sealed.some((row) => row.id === entry.iid)));
    const removed = before.filter((entry) => !state.scanned.includes(entry));
    if (inCascade() && top.id !== state.lotId) state.doneScans[top.id] = removed.filter((entry) => !entry.error);
    if (background) sendStepLater(body, top.name, report, removed);
    const done = (report.lots || []).filter((row) => row.verified);
    if (state.restock && !state.restock.end && done.length) state.restock = null; // reassort de ce lot fait
    const incomplete = done.filter((row) => !row.complete);
    // rangement du stock : y ranger des items est l'usage normal, « Ajouter » clot la vérif comme une vérif complete
    // du rangement (celui dont on a lance la vérif ; dans une tournee du stock, retour au lot qui le contient)
    const stored = partial && top.storage && !done.some((row) => row.id === top.id);
    const finished = !partial || stored || done.some((row) => row.id === top.id);
    (incomplete.length ? feedback.warn : feedback.good)();
    // sous-lot valide : sa vérif est enregistree, on peut s'arreter la ; les autres sous-lots du meme lot (pas encore
    // faits) sont nommes, jamais le lot qui les regroupe (un secouriste n'a pas a savoir ce qu'est un B+)
    const parentId = parentIdOf(top);
    const others = finished && !atRoot ? childrenOf(parentId).filter((lot) => lot.id !== top.id && !state.done[lot.id]
      && !done.some((row) => row.id === lot.id) && !lot.optional) : [];
    showInfo(incomplete.length ? 'warn' : 'ok',
      stored ? `✔ ${nb((report.restocked || []).length, 'objet rangé', 'objets rangés')} dans ${top.name}`
        : !finished ? `↷ ${top.name} ${done.length ? ': vérif partielle enregistrée' : ': réassort enregistré'}`
          : report.pending ? (incomplete.length ? `⚠ ${top.name} validé : incomplet` : `✔ ${top.name} validé`)
            : incomplete.length ? `⚠ Vérif de ${top.name} enregistrée : incomplet` : `✔ Vérif de ${top.name} enregistrée`,
      done.length > 1 ? `Lots vérifiés : ${done.map((row) => row.name).join(', ')}` : '',
      report.missing && report.missing.length ? `${nb(report.missing.length, 'objet manquant', 'objets manquants')}` : '',
      atRoot && finished ? '' : finished ? (others.length
        ? `Vous pouvez arrêter ici, ou continuer avec ${others.map((lot) => lot.name).join(', ')}.` : 'Vous pouvez arrêter ici.') : '',
      report.offline ? '📶 Hors connexion : gardé sur ce téléphone, envoyé dès le retour du réseau.' : '');
    if (!report.offline && !report.pending && (incomplete.length || (report.unknown || []).length)) showReport(report);
    // kit a scelle obligatoire dont on a lance la vérif (scanne dans le VPS) : valide, complet ou non, la vérif
    // s'arrete la, sur le compte rendu ; complet, le lot est a resceller (gestion et admins : etiquettes du nouveau
    // scelle envoyees au poste depuis le compte rendu)
    const sealNext = !atRoot && finished && sealNextLevel();
    if (sealNext) {
      const complete = done.some((row) => row.id === top.id && row.complete);
      if (!report.offline && complete) showReport(report);
      finishCascade(report, !complete ? `${top.name} validé incomplet : vérif terminée.`
        : `${top.name} validé complet : à resceller${canSeeStock() ? ' (étiquettes du scellé depuis le compte rendu)' : ' par le TECH'}.`);
    } else if (stored && (atRoot || top.id === state.startedIn)) {
      finishCascade(report, `${nb((report.restocked || []).length, 'objet rangé', 'objets rangés')} dans ${top.name} : vérif terminée.`);
    } else if (atRoot && finished) {
      finishCascade(report);
    } else {
      if (finished && !atRoot) { state.path.pop(); state.current = levelId(); }
      // contenu et etat a jour des lots (etape en arriere-plan : rechargees une fois envoyee, sendStepLater)
      if (!background) await loadLot(state.lotId, '', true);
    }
    if (!background) loadLots();
  } catch (e) {
    identityRefused(e);
    feedback.bad();
    toast('Vérif refusée : ' + e.message, true);
  } finally {
    state.busy = false;
    save();
    render();
  }
}

// Etape de la vérif en cascade envoyee en arriere-plan : un sous-lot fini (pas le lot global, ni un reassort, un
// rangement ou un kit a scelle obligatoire dont la validation termine la vérif). Demande d'Hippolyte (2026-12-06) :
// passer d'un sous-lot au suivant doit etre instantane, sans attendre l'envoi puis le rechargement du lot global.
const backgroundStep = (top, partial) => inCascade() && !!top && top.id !== state.lotId && !partial && !top.storage
  && !sealNextLevel();

// Envoi d'une etape validee sans attendre (validateStep), a la suite des autres (sendStep, offline.js). Le compte
// rendu du serveur corrige celui d'apres le plan (lot finalement incomplet : item signale entre-temps...) ; refusee
// (etiquette cle perimee, connexion...), le lot redevient a faire et ses scans reviennent.
function sendStepLater(body, name, local, removed) {
  const root = state.lotId;
  const ids = (local.lots || []).filter((row) => row.verified || row.sealed).map((row) => row.id);
  const token = new Date().toISOString() + Math.random();
  for (const id of ids) if (state.done[id]) state.done[id].pending = token;
  sendStep(body, name, async (report, error) => {
    const same = state.lotId === root;
    const mine = (id) => same && state.done[id] && state.done[id].pending === token;
    if (error) {
      identityRefused(error);
      feedback.bad();
      if (same) {
        for (const id of ids) if (mine(id)) { delete state.done[id]; delete state.doneScans[id]; }
        state.scanned.push(...removed.filter((entry) => !state.scanned.includes(entry)));
      }
      showInfo('bad', `✘ Vérif de ${name} refusée`, error.message,
        same ? `${name} reste à faire : ses scans sont gardés, revalidez-le.` : 'À refaire.');
      toast(`Vérif de ${name} refusée : ${error.message}`, true);
    } else if (report) {
      const verifId = report.verif_id || null;
      const late = [];
      for (const row of report.lots || []) {
        if (!mine(row.id) || !(row.verified || row.sealed)) continue;
        const done = state.done[row.id];
        if (done.complete && !row.complete && !done.taken) late.push(row.name || name);
        state.done[row.id] = { ...done, complete: !!row.complete && !done.taken, sealed: !!row.sealed,
          verif: row.verif_id || verifId || done.verif };
        delete state.done[row.id].pending;
      }
      if (late.length || (report.unknown || []).length) {
        // le serveur voit ce que le plan ne savait pas : on le dit, sans couper la vérif en cours
        feedback.warn();
        toast(late.length ? `${late.join(', ')} : enregistré incomplet par le serveur (voir le compte rendu de fin).`
          : `Vérif de ${name} : ${nb(report.unknown.length, 'objet inconnu', 'objets inconnus')}.`, true);
      }
    } else {
      for (const id of ids) if (mine(id)) delete state.done[id].pending; // hors connexion : dans la file d'envoi
    }
    save();
    render();
    // derniere etape envoyee : contenu et etat des lots a jour (items ranges dans les sous-lots valides)
    if (same && !stepsPending() && !state.busy && state.lotId === root) await loadLot(root, '', true);
    if (!stepsPending()) loadLots();
  });
}

// Valider un lot ou l'on a compte des objets pris dans un autre lot de la vérif qui n'aura plus son compte (souvent un
// lot deja valide : compresse du sac O2 rescannee dans le sac de soin) : on le dit avant, en grand. false : annule.
function confirmBroken(broken, top) {
  const lines = broken.map(({ lot, rows, taken }) => {
    const done = state.done[lot.id];
    return `${lot.name}${done ? ` (validé ${fmtOn(done.at)})` : ''} : ${takenText(taken)} pris ici, `
      + `il y manquera ${brokenText({ rows })}.`;
  });
  const names = broken.map(({ lot }) => lot.name);
  const several = broken.length > 1;
  const count = broken.reduce((sum, row) => sum + row.taken.length, 0);
  const already = broken.filter(({ lot }) => state.done[lot.id]).length;
  feedback.warn();
  return confirmDialog(several ? `${names.join(' et ')} ne seront plus complets` : `${names[0]} ne sera plus complet`,
    `${lines.join(' ')} ${count > 1 ? 'Remettez les objets à leur place et annulez leurs scans'
      : "Remettez l'objet à sa place et annulez son scan"}, ou validez ${top.name} et complétez ${names.join(', ')} ensuite`
      + `${already ? ` (${already > 1 ? 'leurs vérifs ne comptent' : 'sa vérif ne compte'} plus comme complète${already > 1 ? 's' : ''})` : ''}.`,
    `Valider ${top.name} quand même`, 'warning');
}

// Etape validee malgre des lots qui n'ont plus leur compte : un lot deja valide de la cascade passe incomplet (ligne du
// lot, compte rendu de fin de vérif), avec ce qui y manque et ou c'est parti
function markBroken(broken, top) {
  for (const { lot, rows, taken } of broken) {
    const done = state.done[lot.id];
    if (!done) continue;
    state.done[lot.id] = { ...done, complete: false,
      taken: `${takenText(taken)} pris pour ${top.name} : il y manque ${brokenText({ rows })}` };
  }
}

// Compte rendu local d'une etape mise en attente (hors connexion) : les lots valides d'apres le plan de la vérif,
// complets ou non, et les lots scelles intacts. Le vrai compte rendu viendra du serveur a l'envoi.
function offlineReport(lots, plan, sealed = []) {
  const rows = lots.map((lot) => ({ id: lot.id, name: lot.name, verified: true,
    complete: !!plan && expectedGroups(lot, plan).remaining === 0 }));
  for (const row of sealed) rows.push({ id: row.id, name: (lotById(row.id) || {}).name || '', sealed: true });
  return { offline: true, lots: rows, missing: [], restocked: [], unknown: [] };
}

// Etiquettes de scelle scannees dans la vérif en cascade : le lot scelle intact est enregistre tout de suite (s'il
// manque l'etiquette cle ou l'identite, il le sera a la validation du lot ou il a ete scanne)
let flushing = false;
async function flushSeals() {
  if (!inCascade() || flushing || state.busy || !keyOk() || !hasIdentity()) return;
  const seals = state.scanned.filter((entry) => entry.kind === 'seal' && !entry.error && lotById(entry.iid));
  if (!seals.length) return;
  flushing = true;
  try {
    for (const entry of seals) {
      const credentials = live.credentials();
      const report = (await sendVerif({
        lots: [{ id: entry.iid, key: state.keys[entry.iid] || '' }],
        keys: sessionEntries().filter((row) => row.key && row.id !== entry.iid),
        ...identity(),
        items: [],
        sealed: [{ id: entry.iid, code: entry.key }],
        step: true,
        ...(credentials ? { live: credentials } : {}),
      }, (lotById(entry.iid) || { name: 'lot scellé' }).name)) || offlineReport([], null, [{ id: entry.iid }]);
      stepDone(report, []);
      state.scanned = state.scanned.filter((other) => other !== entry);
    }
  } catch (e) {
    toast('Scellé non enregistré : ' + e.message, true);
  } finally {
    flushing = false;
    save();
    render();
  }
}

// Fin de la vérif en cascade (lot global valide, ou plus rien a faire) : on quitte la vérif commune, les autres
// participants continuent la leur
function finishCascade(report = null, message = '') {
  const done = Object.values(state.done).length;
  // compte rendu de toute la vérif (chaque etape validee, par soi ou un autre participant), a chaque fois : sans lui,
  // une cascade toute complete ne montrait rien (seule une etape incomplete ouvrait le sien)
  const verifs = [...new Set(Object.values(state.done).map((row) => row.verif).filter(Boolean))];
  // lots valides puis vides par un objet pris pour un autre lot (markBroken) : incomplets dans le compte rendu
  const taken = Object.fromEntries(Object.entries(state.done).filter(([, row]) => row.taken).map(([id, row]) => [id, row.taken]));
  const name = state.lot ? state.lot.name : '';
  const left = state.scanned.length;
  live.quit();
  state.scanned = [];
  resetCascade();
  forgetLot(message || `Vérif de ${name} terminée : ${nb(done, 'lot validé', 'lots validés')}` + (left ? `, ${nb(left, 'scan non validé oublié', 'scans non validés oubliés')}.` : '.'));
  if (!report) feedback.good();
  backToDepart();
  if (verifs.length && !(report && report.offline)) {
    if ($('#report').open) $('#report').close(); // celui de la derniere etape est dans le compte rendu commun
    openVerifReport(verifs, true, taken);
  }
}

// Vérif lancee depuis un depart (« Faire la vérif ») : une fois enregistree (ou quittee), retour au depart pour
// la suite ; le compte rendu (et le reassort de fin de vérif) reste ouvert par-dessus
function backToDepart(saved = true) {
  const back = depart.verifBack;
  if (!back) return false;
  depart.verifBack = null;
  openDepart(back.id);
  if (saved) toast(`Vérif enregistrée : retour au départ « ${back.name} ».`);
  return true;
}

async function takeOut() {
  if (!await ensureIdentity()) return;
  const iids = [...scannedIids()];
  const missing = [];
  if (!hasIdentity()) missing.push(state.declaredAllowed ? 'scannez votre carte de connexion ou indiquez votre nom' : 'scannez votre carte de connexion');
  if (!iids.length) missing.push('scannez au moins un objet');
  if (missing.length) { feedback.warn(); toast('Pour sortir : ' + missing.join(', ') + '.', true); return; }
  if (!await confirmDialog(`Sortir ${nb(iids.length, 'objet')} du stock ?`, 'Sans lot. '
    + "Ils redeviennent normaux s'ils sont scannés à une vérif ; sinon ils seront comptés comme utilisés "
    + 'au bout d\'un mois (ou à leur péremption).', 'Sortir du stock')) return;
  state.busy = true;
  render();
  try {
    const result = await api('items/out/', { ...identity(), items: iids });
    state.scanned = [];
    feedback.good();
    showInfo('ok', `${nb(result.out.length, 'objet sorti', 'objets sortis')} du stock`,
      `Scannez-les à une vérif dans les ${result.days} jours, sinon ils seront comptés comme utilisés.`,
      ...(result.refused || []).map((row) => showIds() ? `Non sorti : ${row.iid} (${row.reason})` : `Non sorti : ${row.reason}`));
    if (canSeeStock()) loadStock();
  } catch (e) {
    identityRefused(e);
    feedback.bad();
    toast('Sortie refusée : ' + e.message, true);
  } finally {
    state.busy = false;
    save();
    render();
  }
}

// Seulement des items qui ne sont pas dans les lots de la verif : reassort plutot que verif
function onlyNewItems() {
  if (!state.lot || !allScanned().length) return false;
  const known = knownIids();
  const iids = [...scannedIids()];
  return iids.length > 0 && !iids.some((iid) => known.has(iid));
}

// {iid: lot de la derniere etiquette scannee avant lui} envoye avec la vérif (services.assign_items)
function scanPlaces() {
  const places = {};
  for (const entry of allScanned()) {
    if (entry.error || !entry.place) continue;
    for (const iid of entry.kind === 'item' ? [entry.iid] : entry.items || []) places[iid] = entry.place;
  }
  return places;
}

function knownIids() {
  return new Set(sessionLots().flatMap((lot) => [...(lot.items || []), ...(lot.missing_items || [])].map((item) => item.iid)));
}

// Verif partielle : des lots sont complets, mais pas tous (verif groupee seulement)
// Reassort (que des objets nouveaux) qui remplit a lui seul le lot : plus rien d'attendu, c'est une vérif complete
// (Hippolyte, 2026-12-05) ; « Ajouter au lot (réassort) » n'est pas propose et ne pose pas la question du reassort.
// Vérif en cascade : le lot ou l'on est et ses sous-lots commences. Un rangement du stock garde son « Ajouter ».
function restockCompletes() {
  if (!state.lot || state.busy || !allScanned().length) return false;
  const plan = planSession();
  let lots = sessionLots().filter((lot) => !plan.intact.has(lot.id));
  if (inCascade()) {
    const top = levelLot();
    const scope = scopeOf(top.id, excludedFor(top.id));
    lots = lots.filter((lot) => scope.has(lot.id));
  }
  return lots.some(ownContent) && !lots.some((lot) => lot.storage)
    && lots.reduce((sum, lot) => sum + expectedGroups(lot, plan).remaining, 0) === 0;
}

function partialLots() {
  if (!isMulti() || !allScanned().length) return [];
  const plan = planSession();
  if (plan.lots.every((row) => row.complete)) return [];
  return plan.lots.filter((row) => row.complete && row.touched > 0).map((row) => row.lot);
}

async function addToLot() {
  if (!await ensureIdentity()) return;
  const missing = blockers(true);
  if (missing.length) { feedback.warn(); toast('Pour ajouter : ' + missing.join(', ') + '.', true); return; }
  const credit = !!state.lot.restock_credit; // credit de confiance : le reassort laisse le lot au vert
  try {
    const result = await api(`lots/${encodeURIComponent(state.lot.id)}/add/`, {
      key: state.lotKey,
      labels: [...labeledIds()],
      ...identity(),
      items: [...scannedIids()],
    });
    state.scanned = [];
    feedback.good();
    // items laisses de cote par le serveur (perime, supprime, dans un autre lot sans badge...)
    const refused = (result.refused || []).map((row) => `${iidLabel(row.iid)} (${row.reason})`);
    toast(`${nb(result.moved.length, 'objet ajouté', 'objets ajoutés')} au lot${credit ? ' : lot réassorti, toujours vérifié' : ' : vérif complète recommandée'}.`
      + (refused.length ? ` Non ${pl(refused.length, 'ajouté', 'ajoutés')} : ${refused.join(', ')}.` : ''),
      refused.length > 0);
    await loadLot(state.lot.id, '', true);
    loadLots();
  } catch (e) {
    identityRefused(e);
    feedback.bad();
    toast('Ajout refusé : ' + e.message, true);
  }
  save();
  render();
}

// Items scannes pendant cette page (iid -> info) : le compte rendu nomme aussi ceux qui ne sont plus dans la pile
// (perime venu du stock ou d'un autre lot, pile videe a la validation), au lieu de « Code non reconnu »
const scannedInfo = new Map();
function rememberItem(entry) {
  if (entry && entry.iid && entry.info && entry.info.type_name) scannedInfo.set(entry.iid, entry.info);
}

function iidLabel(iid) {
  const known = sessionLots().flatMap((lot) => [...(lot.items || []), ...(lot.missing_items || [])]).find((item) => item.iid === iid);
  const entry = allScanned().find((e) => e.iid === iid && e.info);
  const cached = typeof vcache !== 'undefined' && vcache.item ? vcache.item(iid) : null;
  const info = known || (entry && entry.info) || scannedInfo.get(iid) || (cached && cached.type_name ? cached : null);
  return info ? `${info.type_name} – ${info.peremption ? fmtDate(info.peremption) : 'non périssable'}` : idText(iid) || 'Code non reconnu';
}

function showReport(report) {
  const full = detailed();
  const section = (title, list) => list && list.length
    ? [el('h3', {}, `${title} (${list.length})`), el('ul', {}, list.map((iid) => el('li', {}, iidLabel(iid))))]
    : [];
  const body = $('#report-body');
  body.replaceChildren(
    el('h2', { style: `color:var(--${report.complete ? 'green' : report.partial ? 'orange' : 'red'})` },
      report.complete ? ((report.lots || []).length > 1 ? '✅ Lots complets' : '✅ Lot complet')
        : report.partial ? '↷ Vérif partielle enregistrée' : '⚠️ Incomplet'),
    verifCommentNote(report.complete ? '' : report.comment),
    // secouristes et chefs : pas de comptes ni de liste d'items un par un (le manque par type suffit, en dessous)
    !full || (!report.present.length && (report.sealed_lots || []).length) ? '' : el('p', {}, `${nb(report.present.length, 'objet présent', 'objets présents')}.`),
    (report.participants || []).length > 1 ? el('p', {}, `👥 Vérif à plusieurs : ${report.participants.join(', ')}.`) : '',
    (report.sealed_lots || []).length ? el('p', {}, `🔒 Scellé intact, compté comme vérifié : ${report.sealed_lots.join(', ')}.`) : '',
    report.unsealed ? el('p', { style: 'color:var(--orange)' },
      `🔓 Scellé brisé par cette vérif : ${(report.unsealed_lots || []).join(', ') || 'lot'}.`) : '',
    ...((report.lots || []).length > 1 ? [el('h3', {}, report.partial ? 'Vérif partielle' : 'Lots vérifiés'),
      el('ul', {}, report.lots.map((row) => el('li', {}, '  '.repeat(row.depth || 0)
        + (row.sealed ? `🔒 ${row.name} : scellé intact`
          : row.verified ? (row.complete ? '✔ ' : '✘ ') + row.name + (row.complete ? ' : complet' : ' : incomplet')
          : `↷ ${row.name} : non vérifié` + (row.restocked ? `, ${nb(row.restocked, 'objet ajouté', 'objets ajoutés')} (réassort)` : '')))))] : []),
    ...(report.requirements || []).map((row) => requirementLine(
      (row.lot_name ? row.lot_name + ' · ' : '') + reqName(row), row.present, row)),
    ...section('Périmés ou inutilisables encore dans le lot : à remplacer', report.expired),
    ...section('Périmés à jeter', report.replaced),
    // etiquette a dechirer absente : l'ensemble a ete entame, il compte comme utilise
    ...section('Étiquette déchirée : utilisés', report.torn),
    ...(full ? section('Attendus mais non scannés', report.missing.filter((iid) => !(report.torn || []).includes(iid))) : []),
    // non consommable absent du lot : retire du lot, hors lot (pas perdu) jusqu'a son retour en stock
    ...section('Non consommables absents : hors lot (à remettre en stock)', report.loose),
    ...section('Retrouvés', report.reactivated),
    ...section('Ajoutés en réassort', report.restocked),
    ...section('Codes inconnus ignorés', report.unknown),
  );
  if (report.complete) feedback.good(); else feedback.warn();
  $('#report').showModal();
  addResealCards(report, body);
}

// Compte rendu de fin de vérif, gestion et admins : un lot a scelle obligatoire trouve complet (kit accouchement) peut
// etre rescelle d'ici, ses deux etiquettes envoyees au poste (sealSendCard). Le serveur dit s'il est a resceller.
async function addResealCards(report, body) {
  if (!canSeeStock() || report.offline || report.pending) return;
  for (const row of (report.lots || []).filter((one) => one.verified && one.complete)) {
    let check;
    try {
      check = await api(`lots/${encodeURIComponent(row.id)}/seal-labels/`, { user: badge(), check: true });
    } catch (e) { continue; } // rien a proposer
    if (!check.reseal || !$('#report').open || !body.isConnected) continue;
    const lot = { id: row.id, name: row.name };
    const place = el('div', {});
    const draw = (sent) => place.replaceChildren(sealSendCard(lot, { pending: check.pending, sent, onSent: draw }));
    draw(null);
    body.append(place);
  }
}

// Plus de lot selectionne (« Changer de lot », ou vérif enregistree : le lot n'est plus « en cours »)
// raison facultative de la vérif incomplète, donnée à la confirmation (confirmIncomplete, popup « Passer a … »,
// « Valider la vérif incomplète ») et envoyée avec la vérif (Verifs.comment, jamais modifiée ensuite)
let incompleteReason = '';

function forgetLot(message = "Scannez l'étiquette d'un lot.") {
  incompleteReason = '';
  lotEpoch += 1; // chargements de lot encore en cours : ignores (loadLot)
  state.lot = null; state.lotId = ''; state.lotKey = ''; state.extra = []; resetCascade();
  state.lastVerif = null; state.launched = ''; state.launchedLot = ''; state.current = ''; state.askPlace = false; state.full = false;
  state.startedAt = ''; state.launching = null; state.loginAsked = false; state.restockMode = '';
  resetVerifHelp();
  showInfo('empty', message);
  save(); render();
}

$('#report-close').addEventListener('click', () => $('#report').close());
$('#validate').addEventListener('click', () => (takingOut() ? takeOut() : restockScanning() ? restockValidate(false)
  : inCascade() ? validateStep(false) : validate(false)));
// Suite de la question du reassort : le lot passe en verif recommandee (reglage du serveur, coche par defaut), sauf
// sous le credit de confiance (reglage decoche : N sorties / X jours depuis la derniere verif complete)
const restockNote = (lot) => (!lot || !lot.restock_credit ? 'Le lot sera signalé « vérif recommandée » pour la personne suivante.'
  : `Le lot reste vérifié (crédit de confiance : ${nb(lot.restock_credit.outings_left, 'sortie')} sans vérif encore possible, `
    + `jusqu'au ${fmtDate(lot.restock_credit.until)}).`);

$('#restock').addEventListener('click', async () => {
  if (restockModeActive()) { finishRestock(); return; } // « Faire le réassort » (restock-notes.js)
  // le reassort remplit le lot : vérif complete, sans la question du reassort
  if (restockCompletes()) { if (inCascade()) validateStep(false); else validate(false); return; }
  if (inCascade()) { validateStep(true); return; }
  if (partialLots().length) { validate(true); return; }
  if (!await confirmDialog('Réassort ?', 'Les objets scannés sont ajoutés sans vérif complète. ' + restockNote(state.lot), 'Ajouter au lot')) return;
  if (isMulti()) validate(true); else addToLot();
});
// Menu ⋯ de la vérif : une icone par action
for (const [action, name] of [['manual', 'keypad'], ['quit-verif', 'logout'], ['close', 'close']]) {
  const button = document.querySelector(`#menu [data-action="${action}"]`);
  if (button) button.prepend(icon(name));
}
// « Réassort : ajouter mes scans » retire du menu (jamais utile, Hippolyte 2026-12-04) : « Noter le réassort » reste
$('#more').addEventListener('click', () => { $('#menu').showModal(); });
$('#menu').addEventListener('click', async (event) => {
  const action = event.target.dataset && event.target.dataset.action;
  if (!action) return;
  $('#menu').close();
  if (action === 'manual') {
    const code = await promptDialog({ title: 'Saisir un code à la main',
      text: showIds() ? "Code de l'objet, id du lot ou URL d'une étiquette." : "Code imprimé sur l'étiquette.", ok: 'Envoyer' });
    if (code && code.trim()) {
      const value = code.trim();
      // un identifiant de lot seul (sans URL) est accepte pour ouvrir un lot sans etiquette
      if (!expandIid(value) && !readIid(value).foreign && !/^https?:/.test(value)) {
        const lot = readId(value, LOT_ID_LENGTH);  // id imprime, avec ou sans le code de l'antenne
        if (lot.foreign) showForeign(lot.foreign);
        else scanLot({ kind: 'lot', code: '', id: lot.id, key: '' });
      } else {
        handleCode(value);
      }
    }
  }
  if (action === 'quit-verif') quitVerif();
});

// « Quitter cette vérif » (menu ⋯) : rien n'est enregistre, retour a l'accueil. Les scans sont oublies (une vérif
// commune continue sans nous).
async function quitVerif() {
  if (!await quitWithLater()) return;
  const count = state.scanned.length;
  if (count && !await confirmDialog('Quitter cette vérif ?', `${nb(count, 'scan')} ${pl(count, 'ne sera pas enregistré', 'ne seront pas enregistrés')}.`, 'Quitter', 'danger')) return;
  state.waitingTeam = false;
  if (live.inTeam()) live.leave(false);
  state.scanned = [];
  forgetLot();
  // vérif lancee depuis un depart : retour au depart
  if (!backToDepart(false)) showHome('menu');
}

// Vérif laissee ouverte (telephone pose, appli en arriere-plan) : abandonnee apres SESSION_TIMEOUT_MS sans activite,
// comme « Quitter cette vérif » sans la question. Verifie au retour dans l'appli et chaque minute tant qu'elle est a
// l'ecran ; au rechargement de la page, c'est restore() qui l'oublie. Une vérif commune reste ouverte tant que les
// autres scannent ; une partie validee qui attend les autres, un envoi en cours ou une fenetre ouverte la gardent.
const verifOpen = () => !!(state.restockMode || state.launching || state.scanned.length
  || (state.lot && ((state.lotKey && !state.lastVerif) || cascadeActive())));

function expireIdleVerif() {
  if (!state.lotId && !state.scanned.length && !state.launching && !state.restockMode) return;
  if (verifIdleMs() < SESSION_TIMEOUT_MS || Date.now() - live.teamActivityAt() < SESSION_TIMEOUT_MS) return;
  if (state.busy || state.waitingTeam || document.querySelector('dialog[open]')) return;
  const open = verifOpen();
  const kept = Object.keys(state.done).length; // vérif en cascade : les lots deja valides sont enregistres
  const scanner = !inHome() && !ficheOpen();
  if (live.inTeam()) live.leave(false);
  state.scanned = [];
  forgetLot(); // remet aussi le reassort (resetCascade, restockMode)
  if (!open) return; // lot reste affiche apres sa vérif : oublie sans rien dire
  if (scanner && !backToDepart(false)) showHome('menu');
  toast('Vérif abandonnée : plus de 20 minutes sans activité. '
    + (kept ? `${pl(kept, 'Le lot déjà validé reste enregistré', 'Les lots déjà validés restent enregistrés')}.` : 'Rien n\'a été enregistré.'));
}
setInterval(() => { if (!document.hidden) expireIdleVerif(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) expireIdleVerif(); });
window.addEventListener('pageshow', (event) => { if (event.persisted) expireIdleVerif(); });

$('#user-chip').addEventListener('click', async () => {
  if (state.user) {
    if (await confirmDialog(`Déconnecter ${state.user.prenom} ?`, '', 'Se déconnecter')) logout();
  } else if (declared()) {
    if (await confirmDialog(`Oublier le nom « ${state.declaredName} » ?`, 'Scannez votre carte de connexion pour vous identifier.', 'Oublier')) {
      state.declaredName = '';
      save(); render();
    }
  } else if (!state.user) {
    // scannez votre badge, ou sans badge : nom et PIN (ou nom seul si le serveur l'autorise)
    openNameLogin();
  }
});

// Nouveau scan (ou scan retire) apres avoir valide sa partie : la partie n'est plus validee
function scannedAgain() {
  if (!state.waitingTeam) return;
  state.waitingTeam = false;
  live.unvalidate();
}

function undoLastScan() {
  if (state.scanned.length) scannedAgain();
  const last = state.scanned.pop();
  if (last) {
    const name = last.kind === 'pack' && last.info ? `paquet ${(last.items || []).length || last.info.count} × ${last.info.type_name}`
      : last.info && last.info.type_name ? withId(last.info.type_name, last.iid) : idText(last.iid) || 'code inconnu';
    toast('Dernier scan annulé : ' + name);
  }
  save(); render();
}
$('#undo').addEventListener('click', undoLastScan);
$('#undo-last').addEventListener('click', undoLastScan);
// Ctrl+Z (Cmd+Z) sur l'ecran de scan : annule le dernier scan, comme le bouton ↶ (pas dans un champ de saisie)
document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
  if (inHome() || ficheOpen() || document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
  if ($('#undo-last').hidden) return;
  event.preventDefault();
  undoLastScan();
});

$('#clear').addEventListener('click', async () => {
  if (!state.scanned.length || !await confirmDialog('Vider la liste des objets scannés ?', '', 'Vider', 'danger')) return;
  scannedAgain();
  state.scanned = [];
  save(); render();
});

function switchTab(tab) {
  if (tab === 'lot') tab = 'todo'; // onglet Lot retire (Hippolyte, 2026-12-04) : la liste reste
  state.tab = tab;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === tab));
}
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
