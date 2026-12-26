/* QRProtec - bureau : ecran Types de lots (comme la fenetre Types de lots du poste, app/src/ui/windows/lot_types_window.cpp,
 * et sa partie Types de lots de lot_admin_window.cpp : draw_lot_types, draw_slots_editor, draw_referentiel_fields,
 * draw_coverage, draw_gauge_rules).
 *
 * A gauche la liste des types par genre (types de lots, lots uniques, rangements du stock, archives), les rangements
 * d'un referentiel decales sous lui (« └ ») hors recherche. A droite la fiche du type choisi :
 *   - le type : code, nom, description, rangement du stock, scelle obligatoire, au depart, pris sans scanner, se
 *     verifie en entier, regle des jauges d'O2, lot unique (et a la creation : son lot, ou le ranger, ses
 *     etiquettes), referentiel ou rangement d'un referentiel ;
 *   - les lots exiges (fixes ou a l'assemblage, types acceptes, quantite, facultatif) ;
 *   - le contenu attendu (type d'item, emplacement, quantite, facultatif), « + Types de la pile », l'ordre des
 *     emplacements (celui de la verif, une pochette apres l'autre) ;
 *   - la couverture d'un referentiel (pour chaque lot, ce que ses sacs placent de la liste).
 * Chaque partie a son bouton d'enregistrement, comme au poste ; « Tout enregistrer » (Ctrl+S) les envoie a la suite.
 *
 * Routes du poste ouvertes au bureau (garde desk_user) : lot-types/ (GET, POST), lot-types/<code>/ (GET, PATCH),
 * lot-types/<code>/requirements/ (PUT), lot-types/<code>/slots/ (PUT), lot-types/<code>/coverage/ (GET). Deja la :
 * item-types/ (types d'items), lots/summary/ (lots : nombre par type, lot global d'un lot unique, rangements).
 *
 * Adresses : #lot-types, #lot-types/<code> (fiche d'un type), #lot-types/new (nouveau type). Une fiche modifiee est
 * gardee en memoire en changeant d'ecran ; changer de type demande d'abord quoi en faire (comme la fenetre
 * « Modifications non enregistrées » du poste). Echap ferme la fiche.
 */
'use strict';

const LT_CODE_LENGTH = 6;
const LT_DEPART_SHOWS = [['featured', 'Mis en avant'], ['normal', 'Normal'], ['hidden', 'Masqué']];
const LT_STORAGE_KINDS = ['rangement', 'pièce', 'armoire', 'tiroir', 'étagère', 'carton'];
const LT_GROUPS = { lots: 'Lot', unique: 'Lot unique', storage: 'Rangement', archived: 'Archivé' }; // colonne Genre
const LT_GROUP_ORDER = ['lots', 'unique', 'storage', 'archived'];
// champs du type et leur nom, pour dire ce qui n'est pas enregistre (memes libelles que le poste)
const LT_FIELD_NAMES = {
  name: 'Nom', description: 'Description', storage: 'Rangement du stock', unique: 'Lot unique',
  seal_required: 'Scellé obligatoire', depart_show: 'Au départ', depart_no_scan: 'Pris sans scanner au départ',
  verif_whole: 'Se vérifie en entier', gauge_rules: 'Règle des jauges', referentiel: 'Référentiel',
  part_of: 'Rangement du référentiel',
};

const lotTypes = {
  list: [],           // types du serveur (archives compris)
  byCode: new Map(),
  itemTypes: [],      // types d'items (archives compris)
  itemByCode: new Map(),
  lots: [],           // lots actifs (lots/summary/)
  loaded: false,
  loading: null,
  error: '',
  showArchived: false,
  pileOnly: false,    // seulement les types qui prevoient un type d'item de la pile de scans
  editing: null,      // { code ('' : nouveau), form, rows, locations, slots, saved: { info, requirements, slots }, archived }
  saving: false,
  coverage: { code: '', data: null, loading: false, error: '', open: new Set() },
  table: null,
  split: null,
  root: null,
  shownKey: null,     // fiche affichee : redessinee sans perdre sa place
};

let ltSeq = 0;
const ltId = () => `lt-f${++ltSeq}`;
const ltKey = (text) => normalizeText(String(text || '').trim()).replace(/\s+/g, ' ');
const ltClamp = (value, min, max) => Math.min(max, Math.max(min, Number.parseInt(value, 10) || 0));

// ------------------------------------------------------------------------------------------------
// Donnees

async function loadLotTypes() {
  if (lotTypes.loading) return lotTypes.loading;
  lotTypes.loading = (async () => {
    try {
      const [types, items, lots] = await Promise.all([deskApi('lot-types/'), deskApi('item-types/'),
        api('lots/summary/', { user: credentials() }).catch(() => null)]);
      lotTypes.list = types;
      lotTypes.byCode = new Map(types.map((row) => [row.type, row]));
      lotTypes.itemTypes = items;
      lotTypes.itemByCode = new Map(items.map((row) => [row.type, row]));
      if (lots) lotTypes.lots = lots;
      lotTypes.loaded = true;
      lotTypes.error = '';
    } catch (e) {
      lotTypes.error = e.message;
    } finally {
      lotTypes.loading = null;
    }
  })();
  return lotTypes.loading;
}

const lotPath = (lot) => [...(lot.path || []).map((parent) => parent.name), lot.name].join(' › ');
const activeItemTypes = () => lotTypes.itemTypes.filter((row) => !row.archived)
  .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
const itemTypeName = (code) => (lotTypes.itemByCode.get(code) || {}).name || code;
const lotTypeName = (code) => (lotTypes.byCode.get(code) || {}).name || code;
// facultatif a la verif : seulement le materiel non consommable sans taches (comme le serveur)
const canBeOptional = (code) => {
  const type = lotTypes.itemByCode.get(code);
  return !!type && type.consumable === false && !(type.tasks || []).length;
};

// Types d'item de la pile de scans, avec le nombre d'items scannes de chacun
function ltPileCounts() {
  const seen = new Map();
  for (const entry of deskScans) {
    if (entry.scan.kind !== 'item' || !entry.scan.type) continue;
    if (!seen.has(entry.scan.type)) seen.set(entry.scan.type, new Set());
    seen.get(entry.scan.type).add(entry.scan.id || entry.code);
  }
  return new Map([...seen].map(([type, ids]) => [type, ids.size]));
}

// Types d'item de la pile prevus par un type de lot (le type, ou son type parent)
function ltPileIn(lotType, pile) {
  const wanted = new Set((lotType.requirements || []).map((row) => row.type));
  let count = 0;
  for (const code of pile.keys()) {
    const type = lotTypes.itemByCode.get(code);
    if (wanted.has(code) || (type && type.group && wanted.has(type.group))) count += 1;
  }
  return count;
}

// ------------------------------------------------------------------------------------------------
// Fiche : formulaire <-> type du serveur

function ltEmptyForm() {
  return {
    code: '', name: '', description: '', storage: false, unique: false, seal_required: false, depart_show: 'normal',
    depart_no_scan: false, verif_whole: false, gauge_rules: {}, referentiel: false, part_of: '',
    // creation d'un lot unique : son lot
    parent: '', storage_kind: 'rangement', storage_location: '', storage_reserve: false, print_new: true,
  };
}

function ltForm(type) {
  const rules = {};
  for (const [code, count] of Object.entries(type.gauge_rules || {})) if (Number(count) > 0) rules[code] = Number(count);
  return {
    ...ltEmptyForm(), code: type.type, name: type.name || '', description: type.description || '', storage: !!type.storage,
    unique: !!type.unique, seal_required: !!type.seal_required, depart_show: type.depart_show || 'normal',
    depart_no_scan: !!type.depart_no_scan, verif_whole: !!type.verif_whole, gauge_rules: rules,
    referentiel: !!type.referentiel, part_of: type.part_of || '',
  };
}

const ltRows = (type) => (type ? type.requirements || [] : []).map((row) => ({
  type: row.type, quantity: row.quantity || 1, location: row.location || '', optional: !!row.optional,
}));
const ltSlots = (type) => (type ? type.slots || [] : []).map((row) => ({
  name: row.name || '', quantity: row.quantity || 1, mode: row.mode === 'assembly' ? 'assembly' : 'fixed',
  optional: !!row.optional, accepted: [...(row.accepted || [])],
}));

// Champs du type tels qu'envoyes par « Enregistrer » (type_info_body du poste)
function ltInfoBody(f) {
  const rules = {};
  if (!f.storage) for (const [code, count] of Object.entries(f.gauge_rules)) if (count > 0) rules[code] = count;
  return {
    name: f.name.trim(), description: f.description, storage: f.storage, unique: f.unique,
    seal_required: f.seal_required && !f.storage, depart_show: f.depart_show, depart_no_scan: f.depart_no_scan && !f.storage,
    verif_whole: f.verif_whole, gauge_rules: rules, referentiel: f.referentiel && !f.storage,
    part_of: f.storage || f.referentiel ? '' : f.part_of,
  };
}

// Emplacements donnes a des lignes, dans l'ordre enregistre puis les nouveaux dans l'ordre des lignes ; deux
// orthographes du meme nom (casse, accents) n'en font qu'un (used_locations du poste)
function ltUsedLocations(rows, order) {
  const used = new Set(rows.map((row) => ltKey(row.location)).filter(Boolean));
  const seen = new Set();
  const result = [];
  const add = (location) => {
    const key = ltKey(location);
    if (used.has(key) && !seen.has(key)) { seen.add(key); result.push(location.trim()); }
  };
  order.forEach(add);
  rows.forEach((row) => add(row.location));
  return result;
}

// Emplacements a suggerer : ceux des lignes, puis les autres connus (inutilises gardes jusqu'a l'enregistrement)
function ltSuggestions(places, known) {
  const result = [...places];
  for (const location of known) {
    if (ltKey(location) && !result.some((place) => ltKey(place) === ltKey(location))) result.push(location);
  }
  return result;
}

// Contenu attendu tel qu'envoye (requirements_body du poste)
function ltRequirementsBody(editing) {
  const referentiel = editing.form.referentiel;
  return {
    locations: ltUsedLocations(editing.rows, editing.locations),
    requirements: editing.rows.filter((row) => row.type).map((row) => ({
      type: row.type, quantity: row.quantity, location: referentiel ? '' : row.location.trim(), optional: row.optional,
    })),
  };
}

// Lots exiges tels qu'envoyes (sans type accepte : ligne ignoree)
const ltSlotsBody = (editing) => ({
  slots: editing.slots.filter((row) => row.accepted.length).map((row) => ({
    name: row.name.trim(), quantity: row.quantity, mode: row.mode, optional: row.optional, accepted: [...row.accepted],
  })),
});

function ltOpen(type, defaults = {}) {
  const form = type ? ltForm(type) : { ...ltEmptyForm(), ...defaults };
  const editing = {
    code: type ? type.type : '', form, rows: ltRows(type), locations: [...((type && type.locations) || [])],
    slots: ltSlots(type), archived: type ? !!type.archived : false, saved: {},
  };
  editing.saved = { info: JSON.stringify(ltInfoBody(form)), requirements: JSON.stringify(ltRequirementsBody(editing)),
    slots: JSON.stringify(ltSlotsBody(editing)), code: form.code };
  lotTypes.editing = editing;
}

// Partie(s) enregistree(s) : reprend le type du serveur pour elles, et pour les parties sans modification en cours
// (le serveur peut les avoir changees : contenu efface d'un nouveau rangement...) ; les autres restent en cours
function ltAdopt(type, parts) {
  const editing = lotTypes.editing;
  const dirty = ltDirtyParts();
  const fresh = { code: type.type, form: ltForm(type), rows: ltRows(type), locations: [...(type.locations || [])], slots: ltSlots(type) };
  if (parts.includes('info') || !dirty.info) {
    editing.form = { ...editing.form, ...fresh.form };
    editing.saved.info = JSON.stringify(ltInfoBody(fresh.form));
  }
  if (parts.includes('requirements') || !dirty.requirements) {
    editing.rows = fresh.rows;
    editing.locations = fresh.locations;
    editing.saved.requirements = JSON.stringify(ltRequirementsBody(editing));
  }
  if (parts.includes('slots') || !dirty.slots) {
    editing.slots = fresh.slots;
    editing.saved.slots = JSON.stringify(ltSlotsBody(editing));
  }
  editing.code = type.type;
  editing.archived = !!type.archived;
  editing.saved.code = type.type;
}

function ltDirtyParts() {
  const editing = lotTypes.editing;
  if (!editing) return { info: false, requirements: false, slots: false };
  return {
    info: JSON.stringify(ltInfoBody(editing.form)) !== editing.saved.info,
    requirements: !!editing.code && JSON.stringify(ltRequirementsBody(editing)) !== editing.saved.requirements,
    slots: !!editing.code && JSON.stringify(ltSlotsBody(editing)) !== editing.saved.slots,
  };
}

// Lignes par type d'item : ajouts, retraits, quantites, emplacements, facultatif ; puis l'ordre des emplacements
function ltDescribeRows(before, after) {
  const lines = [];
  const old = new Map(before.requirements.map((row) => [row.type, row]));
  const now = new Map(after.requirements.map((row) => [row.type, row]));
  for (const [code, row] of now) {
    const prev = old.get(code);
    const name = itemTypeName(code);
    if (!prev) { lines.push(`Ajout : ${name} (${row.quantity})`); continue; }
    if (prev.quantity !== row.quantity) lines.push(`${name} : ${prev.quantity} → ${row.quantity}`);
    if (ltKey(prev.location) !== ltKey(row.location)) lines.push(`${name}, emplacement : ${prev.location || 'aucun'} → ${row.location || 'aucun'}`);
    if (prev.optional !== row.optional) lines.push(`${name} : ${row.optional ? 'facultatif' : 'plus facultatif'}`);
  }
  for (const code of old.keys()) if (!now.has(code)) lines.push(`Retrait : ${itemTypeName(code)}`);
  // ordre change : celui des emplacements gardes (un nouveau emplacement ajoute a la suite n'en est pas un)
  const kept = (list, other) => list.filter((place) => other.some((name) => ltKey(name) === ltKey(place))).map(ltKey);
  if (JSON.stringify(kept(before.locations, after.locations)) !== JSON.stringify(kept(after.locations, before.locations))) {
    lines.push('Ordre des emplacements modifié');
  }
  return lines;
}

// Ce qui n'est pas enregistre (libelles), [] si rien
function ltChanges() {
  const editing = lotTypes.editing;
  if (!editing) return [];
  const creating = !editing.code;
  const changes = [];
  if (creating && editing.form.code !== editing.saved.code) changes.push('Code');
  const info = ltInfoBody(editing.form);
  const before = JSON.parse(editing.saved.info);
  for (const key of Object.keys(info)) {
    if (JSON.stringify(info[key]) !== JSON.stringify(before[key])) changes.push(LT_FIELD_NAMES[key] || key);
  }
  if (creating) return changes;
  const dirty = ltDirtyParts();
  if (dirty.slots && !editing.form.storage) changes.push('Lots exigés : modifications');
  if (dirty.requirements && !editing.form.storage) {
    changes.push(...ltDescribeRows(JSON.parse(editing.saved.requirements), ltRequirementsBody(editing))
      .map((line) => `Contenu attendu, ${line}`));
  }
  return changes;
}

function ltNameTaken(name, code) {
  const key = ltKey(name);
  if (!key) return null;
  return lotTypes.list.find((row) => row.type !== code && ltKey(row.name) === key) || null;
}

// Ce qui empeche d'enregistrer le type, '' si rien (memes regles que le poste et le serveur)
function ltProblem() {
  const { form: f, code } = lotTypes.editing;
  if (!code) {
    if (f.code.length !== LT_CODE_LENGTH || !/^[A-Za-z0-9]+$/.test(f.code)) return `Le code doit faire ${LT_CODE_LENGTH} lettres ou chiffres.`;
    const taken = lotTypes.byCode.get(f.code);
    if (taken) return `Le code ${f.code} est déjà celui de « ${taken.name} ».`;
  }
  if (!f.name.trim()) return 'Le nom est vide.';
  const other = ltNameTaken(f.name, code);
  if (other) return `Un autre type de lot porte déjà ce nom (${other.type}${other.archived ? ', archivé' : ''}).`;
  if (!code && (f.unique || f.storage) && lotTypes.lots.some((lot) => ltKey(lot.name) === ltKey(f.name))) {
    return 'Un lot porte déjà ce nom : le lot d\'un type unique prend le nom du type.';
  }
  return '';
}

// Lignes du contenu qui empechent de l'enregistrer, '' si rien
function ltRowsProblem() {
  const editing = lotTypes.editing;
  const seen = new Set();
  for (const row of editing.rows) {
    if (row.text && !row.type) return `« ${row.text} » n'est pas un type d'item.`;
    if (!row.type) continue;
    if (seen.has(row.type)) return `${itemTypeName(row.type)} apparaît plusieurs fois.`;
    seen.add(row.type);
  }
  return '';
}

// ------------------------------------------------------------------------------------------------
// Enregistrement

async function ltCreate() {
  const editing = lotTypes.editing;
  const f = editing.form;
  const body = { ...ltInfoBody(f), type: f.code };
  if (f.unique || f.storage) body.parent = f.parent;
  if (f.storage) Object.assign(body, { storage_kind: f.storage_kind.trim() || 'rangement', storage_location: f.storage_location, storage_reserve: f.storage_reserve });
  const type = await deskApi('lot-types/', body);
  toast(type.storage ? 'Rangement créé.' : type.created_lot ? 'Type et lot créés : ajoutez maintenant son contenu attendu.'
    : 'Type de lot créé : ajoutez maintenant son contenu attendu.');
  return type;
}

// Enregistre les parties demandees (info, slots, requirements) qui ont change, a la suite ; true si tout est fait
async function ltSave(parts = ['info', 'slots', 'requirements']) {
  const editing = lotTypes.editing;
  if (!editing || lotTypes.saving) return false;
  const creating = !editing.code;
  const problem = ltProblem();
  if (problem && (creating || parts.includes('info'))) { toast(problem, true); return false; }
  const rowsProblem = !creating && parts.includes('requirements') && ltDirtyParts().requirements ? ltRowsProblem() : '';
  if (rowsProblem) { toast(rowsProblem, true); return false; }
  lotTypes.saving = true;
  ltRenderChecks();
  const done = [];
  let created = null;
  let failed = false;
  try {
    if (creating) {
      created = await ltCreate();
      done.push('info', 'slots', 'requirements');
      ltOpen(created);
    } else {
      const dirty = ltDirtyParts();
      const url = `lot-types/${encodeURIComponent(editing.code)}/`;
      let type = null;
      if (parts.includes('info') && dirty.info) {
        type = await deskPatch(url, ltInfoBody(editing.form));
        done.push('info');
        ltAdopt(type, ['info']);
        toast('Type de lot enregistré.');
      }
      if (parts.includes('slots') && dirty.slots && !editing.form.storage) {
        type = await deskApi(`${url}slots/`, ltSlotsBody(editing), false, 'PUT');
        done.push('slots');
        ltAdopt(type, ['slots']);
        toast('Lots exigés enregistrés.');
      }
      if (parts.includes('requirements') && dirty.requirements && !editing.form.storage) {
        type = await deskApi(`${url}requirements/`, ltRequirementsBody(editing), false, 'PUT');
        done.push('requirements');
        ltAdopt(type, ['requirements']);
        // nouvelle version seulement si le contenu a change et qu'une verif a ete faite sur l'ancienne
        toast(`Contenu enregistré (${type.new_version ? 'nouvelle version' : 'version'} ${type.version}).`);
      }
    }
    if (done.length) feedback.good();
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
    failed = true;
  }
  lotTypes.saving = false;
  if (done.length) {
    lotTypes.coverage.code = ''; // couverture relue apres tout enregistrement
    await loadLotTypes();
    const code = lotTypes.editing && lotTypes.editing.code;
    if (code) deskGo(`lot-types/${code}`, { replace: true, quiet: true });
    if (lotTypes.table) { lotTypes.table.setRows(ltListRows()); ltSelectEdited(); }
    if (created && created.created_lot && editing.form.print_new) {
      deskGo(`etiquettes/lot/${encodeURIComponent(created.created_lot.id)}`); // etiquettes du nouveau lot
      return true;
    }
  }
  ltRenderFiche();
  return !failed;
}

async function ltArchive(archived) {
  const editing = lotTypes.editing;
  if (!editing || !editing.code) return;
  const f = editing.form;
  if (archived && !await confirmDialog(`Archiver le type « ${f.name || editing.code} » ?`,
    (f.unique ? 'Il ne sera plus proposé, et son lot est archivé avec lui (ses sous-lots doivent d\'abord être archivés '
      + 'ou retirés du lot).' : 'Il ne sera plus proposé à la création de lots. Ses lots doivent d\'abord être archivés.')
    + ' Pour le désarchiver : cochez « Types archivés » au-dessus de la liste, choisissez-le puis « Désarchiver ».',
    'Archiver', 'danger')) return;
  try {
    const type = await deskPatch(`lot-types/${encodeURIComponent(editing.code)}/`, { archived });
    toast(archived ? 'Type de lot archivé.' : 'Type de lot désarchivé.');
    if (archived) lotTypes.showArchived = true; // le type reste visible et choisi
    ltAdopt(type, ['info']);
    await loadLotTypes();
    ltRenderList();
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
  }
}

// Avant de quitter la fiche (autre type, nouveau type) : rien a perdre, ou la personne choisit. true : on peut y aller
async function ltLeave() {
  const changes = ltChanges();
  if (!changes.length) return true;
  const editing = lotTypes.editing;
  const subject = editing.code ? `Le type de lot « ${JSON.parse(editing.saved.info).name} »` : 'Le nouveau type de lot';
  const problem = ltProblem() || (editing.code ? ltRowsProblem() : '');
  const choice = await askDialog({
    title: 'Modifications non enregistrées',
    text: `${subject} a des modifications pas encore enregistrées${problem ? ` (impossible de l'enregistrer : ${problem.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase())})` : ''}.`,
    body: el('ul', { class: 'lt-changes' }, ...changes.slice(0, 12).map((change) => el('li', {}, change)),
      changes.length > 12 ? el('li', {}, `et ${changes.length - 12} de plus`) : ''),
    choices: [
      ...(problem ? [] : [{ label: editing.code ? 'Enregistrer' : (editing.form.unique ? 'Créer le type et son lot' : 'Créer le type'), value: 'save', cls: 'primary' }]),
      { label: 'Ne pas enregistrer', value: 'discard', cls: 'danger-text' },
    ],
  });
  if (choice === 'save') return ltSave();
  return choice === 'discard';
}

// Ouvre la fiche d'un type (code), un nouveau type ('new'), ou rien ('') : demande d'abord pour une fiche modifiee
async function ltShow(code) {
  const editing = lotTypes.editing;
  const same = editing && (code === 'new' ? !editing.code : editing.code === code);
  if (same) return;
  if (!await ltLeave()) {
    deskGo(editing.code ? `lot-types/${editing.code}` : 'lot-types/new', { quiet: true });
    ltSelectEdited();
    return;
  }
  if (code === 'new') {
    ltOpen(null);
  } else if (code && lotTypes.byCode.has(code)) {
    const type = lotTypes.byCode.get(code);
    if (type.archived && !lotTypes.showArchived) { lotTypes.showArchived = true; ltRenderList(); }
    ltOpen(type);
  } else {
    lotTypes.editing = null;
  }
  deskGo(code ? `lot-types/${code}` : 'lot-types', { quiet: true });
  ltSelectEdited();
  ltRenderFiche();
}

// ------------------------------------------------------------------------------------------------
// Liste

const ltGroupOf = (type) => (type.archived ? 'archived' : type.storage ? 'storage' : type.unique ? 'unique' : 'lots');

function ltListRows() {
  const shown = lotTypes.list.filter((type) => lotTypes.showArchived || !type.archived);
  const shownCodes = new Set(shown.map((type) => type.type));
  const counts = new Map(); // lots actifs par type
  for (const lot of lotTypes.lots) counts.set(lot.lot_type, (counts.get(lot.lot_type) || 0) + 1);
  const pile = lotTypes.pileOnly ? ltPileCounts() : null;
  const byName = (a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
  // rangements d'un referentiel (Sac B+ soin du Lot B+) : sous leur referentiel
  const nested = (type) => !!type.part_of && shownCodes.has(type.part_of);
  const children = new Map();
  for (const type of shown) {
    if (!nested(type)) continue;
    if (!children.has(type.part_of)) children.set(type.part_of, []);
    children.get(type.part_of).push(type);
  }
  const rows = [];
  const push = (type, depth, parent) => {
    if (pile && !ltPileIn(type, pile)) return;
    rows.push({ type, depth, group: ltGroupOf(type), lots: counts.get(type.type) || 0, parent,
      search: `${type.name} ${type.type}${parent ? ` ${parent.name}` : ''}` });
  };
  for (const group of LT_GROUP_ORDER) {
    for (const type of shown.filter((row) => ltGroupOf(row) === group && !nested(row)).sort(byName)) {
      push(type, 0, null);
      for (const child of (children.get(type.type) || []).sort(byName)) push(child, 1, type);
    }
  }
  return rows;
}

function ltDetail(row) {
  const type = row.type;
  const parts = [type.type];
  if (type.referentiel) parts.push('référentiel');
  if (type.part_of && !row.depth) parts.push(`rangement de ${type.part_of_name || lotTypeName(type.part_of)}`);
  if (type.archived) parts.push('archivé');
  return parts.join(' · ');
}

const LT_COLUMNS = [
  { key: 'name', label: 'Type de lot', value: (row) => `${row.type.name} ${row.search}`,
    render: (row) => el('span', { class: 'lt-name', style: row.depth ? 'padding-left:1.4em' : null },
      row.depth ? el('span', { class: 'lt-muted' }, '└ ') : '', row.type.name, ' ', el('span', { class: 'lt-muted desk-cell-sub' }, ltDetail(row))) },
  { key: 'group', label: 'Genre', filter: true, sort: false, value: (row) => LT_GROUPS[row.group] },
  { key: 'lots', label: 'Lots', align: 'right', sort: 'number',
    value: (row) => (row.type.storage || row.type.unique ? '' : row.lots),
    render: (row) => (row.type.storage || row.type.unique ? el('span', { class: 'lt-muted' }, '-') : String(row.lots)) },
  { key: 'content', label: 'Contenu', align: 'right', sort: 'number', value: (row) => (row.type.requirements || []).length,
    render: (row) => (row.type.storage ? el('span', { class: 'lt-muted' }, '-') : String((row.type.requirements || []).length)) },
  { key: 'slots', label: 'Lots exigés', align: 'right', sort: 'number', value: (row) => (row.type.slots || []).length,
    render: (row) => ((row.type.slots || []).length ? String(row.type.slots.length) : el('span', { class: 'lt-muted' }, '-')) },
  { key: 'seal', label: 'Scellé', value: (row) => (row.type.seal_required ? 'oui' : ''),
    render: (row) => (row.type.seal_required ? 'oui' : el('span', { class: 'lt-muted' }, '-')) },
];

function ltRenderList() {
  const root = lotTypes.root;
  if (!root) return;
  const archived = el('input', { type: 'checkbox', checked: lotTypes.showArchived });
  archived.addEventListener('change', () => { lotTypes.showArchived = archived.checked; lotTypes.table.setRows(ltListRows()); ltSelectEdited(); });
  const pileCount = ltPileCounts().size;
  const pile = el('input', { type: 'checkbox', checked: lotTypes.pileOnly, disabled: !pileCount && !lotTypes.pileOnly });
  pile.addEventListener('change', () => { lotTypes.pileOnly = pile.checked; lotTypes.table.setRows(ltListRows()); ltSelectEdited(); });
  const bar = el('div', { class: 'desk-list-bar' },
    el('button', { type: 'button', class: 'primary', onclick: () => ltShow('new') }, '+ Nouveau type'),
    el('button', { type: 'button', class: 'secondary', onclick: ltRefresh }, icon('refresh'), 'Actualiser'),
    el('label', { class: 'lt-check' }, archived, 'Types archivés'),
    el('label', { class: 'lt-check', title: 'Seulement les types de lots qui prévoient un type d\'item scanné (Derniers scans)' }, pile,
      `Pile de scans${pileCount ? ` (${nb(pileCount, 'type')} d'items)` : ''}`));
  const table = deskTable({
    columns: LT_COLUMNS, rows: ltListRows(), rowId: (row) => row.type.type, multi: false,
    placeholder: 'Rechercher un type (nom, code)…',
    empty: lotTypes.error ? `Types de lots indisponibles : ${lotTypes.error}` : lotTypes.loaded ? 'Aucun type de lot.' : 'Chargement…',
    rowClass: (row) => (row.type.archived ? 'archived' : ''),
    onSelect: (rows, row) => { if (row) ltShow(row.type.type); },
  });
  lotTypes.table = table;
  const split = deskSplit({ list: el('div', { class: 'lt-list-box' }, bar, table.node), id: 'lot-types',
    empty: 'Choisissez un type pour voir et modifier sa fiche, ou « Nouveau type ».' });
  lotTypes.split = split;
  lotTypes.shownKey = null;
  root.replaceChildren(split.node);
  ltSelectEdited();
  ltRenderFiche();
}

function ltSelectEdited() {
  if (lotTypes.table) lotTypes.table.select(lotTypes.editing && lotTypes.editing.code ? [lotTypes.editing.code] : []);
}

async function ltRefresh() {
  await loadLotTypes();
  if (lotTypes.error) toast(`Types de lots : ${lotTypes.error}`, true);
  lotTypes.coverage.code = '';
  const editing = lotTypes.editing;
  if (editing && editing.code && lotTypes.byCode.has(editing.code)) ltAdopt(lotTypes.byCode.get(editing.code), []);
  ltRenderList();
}

// ------------------------------------------------------------------------------------------------
// Champs (mise en page : libelle a gauche avec son « ? », champ a droite ; une case a cocher dans la colonne des champs)

const ltHelp = (text) => el('span', { class: 'lt-help', title: text, tabindex: '0', 'aria-label': text }, '?');

function ltRow(label, control, { hint = '', cls = '', id = '' } = {}) {
  return el('div', { class: `lt-row ${cls}`.trim() },
    el('div', { class: 'lt-label' }, label ? el('label', { for: id || null }, label) : '', hint ? ltHelp(hint) : el('span', { class: 'lt-help-slot' })),
    el('div', { class: 'lt-control' }, ...[].concat(control)));
}
const ltNote = (node) => el('div', { class: 'lt-row lt-row-note' }, el('div', { class: 'lt-label' }), el('div', { class: 'lt-control' }, node));
const ltSub = (...rows) => el('div', { class: 'lt-sub' }, ...rows);
const ltSection = (title, ...children) => el('section', { class: 'lt-section' }, el('h3', {}, title), ...children);

// `again` : la fiche se redessine (champs qui en montrent ou cachent d'autres)
function ltCheck(label, key, { again = true, disabled = false, hint = '', after = null } = {}) {
  const f = lotTypes.editing.form;
  const input = el('input', { type: 'checkbox', checked: !!f[key], disabled, 'data-key': key });
  input.addEventListener('change', () => {
    f[key] = input.checked;
    if (after) after(input.checked);
    if (again) ltRenderFiche(); else ltRenderChecks();
  });
  return el('div', { class: 'lt-row lt-row-check' + (disabled ? ' off' : '') }, el('div', { class: 'lt-label' }),
    el('div', { class: 'lt-control' }, el('label', { class: 'lt-check' }, input, el('span', {}, label)), hint ? ltHelp(hint) : ''));
}

function ltText(label, key, { maxlength = 64, placeholder = '', hint = '', area = false, rows = 2, list = null, size = '' } = {}) {
  const f = lotTypes.editing.form;
  const id = ltId();
  const input = area
    ? el('textarea', { id, rows: String(rows), maxlength: String(maxlength), class: 'lt-input lt-area', 'data-key': key }, f[key])
    : el('input', { id, type: 'text', maxlength: String(maxlength), placeholder, value: f[key], list: list ? `${id}-list` : null,
      class: `lt-input ${size ? `lt-${size}` : 'lt-text'}`, spellcheck: 'false', autocomplete: 'off', 'data-key': key });
  input.addEventListener('input', () => { f[key] = input.value; ltRenderChecks(); });
  return ltRow(label, [input, list ? el('datalist', { id: `${id}-list` }, ...list.map((value) => el('option', { value }))) : ''],
    { hint, id, cls: area ? 'lt-row-area' : '' });
}

function ltSelect(label, key, options, { disabled = false, hint = '', empty = null, again = true } = {}) {
  const f = lotTypes.editing.form;
  const id = ltId();
  const select = el('select', { id, disabled, class: 'lt-input lt-select', 'data-key': key },
    empty !== null ? el('option', { value: '' }, empty) : '', ...options.map(([value, text]) => el('option', { value }, text)));
  select.value = f[key] || '';
  if (f[key] && select.value !== f[key]) {
    // valeur gardee absente de la liste (referentiel archive...) : montree telle quelle
    select.append(el('option', { value: f[key] }, f[key]));
    select.value = f[key];
  }
  select.addEventListener('change', () => { f[key] = select.value; if (again) ltRenderFiche(); else ltRenderChecks(); });
  return ltRow(label, select, { hint, id, cls: disabled ? 'off' : '' });
}

// Champ texte qui choisit dans une liste par son nom (search_select du poste) : options [{ value, label }]
function ltPicker(options, value, onPick, { placeholder = '', cls = 'lt-pick', key = '', allowEmpty = false } = {}) {
  const id = ltId();
  const current = options.find((option) => option.value === value);
  const input = el('input', { type: 'text', list: `${id}-list`, value: current ? current.label : value || '', placeholder,
    class: `lt-input ${cls}`, spellcheck: 'false', autocomplete: 'off', 'data-key': key || null });
  const resolve = () => {
    const text = input.value.trim();
    if (!text) return allowEmpty ? '' : null;
    const found = options.find((option) => ltKey(option.label) === ltKey(text) || option.value === text);
    return found ? found.value : null;
  };
  // choix dans la liste du navigateur (datalist) : pris tout de suite ; sinon a la sortie du champ (ou Entree)
  input.addEventListener('input', (event) => {
    const picked = resolve();
    onPick(picked, input.value, !!picked && (!event.inputType || event.inputType === 'insertReplacementText'));
  });
  input.addEventListener('change', () => { const picked = resolve(); onPick(picked, input.value, true); });
  return [input, el('datalist', { id: `${id}-list` }, ...options.map((option) => el('option', { value: option.label })))];
}

// ------------------------------------------------------------------------------------------------
// Fiche

function ltRenderFiche() {
  const split = lotTypes.split;
  if (!split) return;
  const editing = lotTypes.editing;
  if (!editing) { split.clearFiche(); lotTypes.shownKey = null; return; }
  // meme fiche redessinee (case cochee...) : on garde la position et le champ actif
  const pane = split.node.querySelector('.desk-fiche');
  const key = `${editing.code}|${editing.saved.info}|${editing.saved.requirements}|${editing.saved.slots}`;
  const again = lotTypes.shownKey === key;
  const scroll = again && pane ? pane.scrollTop : 0;
  const active = again && pane && pane.contains(document.activeElement) ? document.activeElement : null;
  let caret = null;
  try { caret = active && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null; } catch (e) { /* champ sans curseur */ }
  const focusKey = active ? active.dataset.key : '';
  lotTypes.shownKey = key;
  const f = editing.form;
  const creating = !editing.code;
  const type = creating ? null : lotTypes.byCode.get(editing.code);

  const sections = [ltInfoSection(f, creating, type)];
  if (!creating && !f.storage) sections.push(ltSlotsSection(editing));
  if (!creating) sections.push(ltContentSection(editing, type));
  if (!creating && f.referentiel && type && type.referentiel) sections.push(ltCoverageSection(editing));
  if (creating) sections.push(el('p', { class: 'hint lt-after' }, 'Lots exigés et contenu attendu : après la création du type.'));

  const buttons = [];
  if (!creating) {
    if (f.unique && type && type.lot) buttons.push(el('a', { class: 'button-link secondary', href: `#lots/${encodeURIComponent(type.lot)}` }, 'Voir le lot'));
    buttons.push(el('button', { type: 'button', class: editing.archived ? 'secondary' : 'danger-text', onclick: () => ltArchive(!editing.archived) },
      editing.archived ? 'Désarchiver le type' : 'Archiver le type…'));
  }
  const title = creating ? 'Nouveau type de lot' : f.name || editing.code;
  const lots = lotTypes.lots.filter((lot) => lot.lot_type === editing.code).length;
  const kind = type && type.storage ? 'rangement du stock' : type && type.unique ? 'lot unique' : nb(lots, 'lot actif', 'lots actifs');
  const subtitle = creating ? 'Pas encore créé.' : [editing.code, kind, editing.archived ? 'archivé' : '',
    type && type.referentiel ? 'référentiel' : '', type && type.part_of ? `rangement de ${type.part_of_name || lotTypeName(type.part_of)}` : '',
    type ? `version ${type.version}` : ''].filter(Boolean).join(' · ');
  const saveLabel = creating ? (f.unique || f.storage ? 'Créer le type et son lot' : 'Créer le type de lot') : 'Tout enregistrer';
  split.showFiche(
    deskFicheHead(title, subtitle, ...buttons),
    editing.archived ? el('div', { class: 'desk-alert warn' }, 'Type archivé : plus proposé à la création de lots.') : '',
    el('div', { class: 'lt-form' }, ...sections),
    el('div', { class: 'lt-foot' },
      el('div', { class: 'lt-unsaved' }, el('p', { 'data-check': 'unsaved' }), el('p', { class: 'lt-error', 'data-check': 'problem' })),
      el('button', { type: 'button', class: 'primary', 'data-check': 'save-all', onclick: () => ltSave() }, saveLabel),
      el('button', { type: 'button', class: 'secondary', onclick: () => ltShow('new') }, '+ Nouveau type')));
  ltRenderChecks();
  if (pane && again) {
    pane.scrollTop = scroll;
    const target = focusKey ? pane.querySelector(`[data-key="${CSS.escape(focusKey)}"]`) : null;
    if (target) {
      target.focus({ preventScroll: true });
      try { if (caret) target.setSelectionRange(caret[0], caret[1]); } catch (e) { /* champ sans curseur */ }
    }
  }
}

// --- le type (champs, regle des jauges, referentiel, lot d'un type unique)
function ltInfoSection(f, creating, type) {
  const editing = lotTypes.editing;
  const code = el('input', { id: 'lt-code', type: 'text', maxlength: String(LT_CODE_LENGTH), value: f.code, disabled: !creating,
    class: 'lt-input lt-code lt-mono', spellcheck: 'false', autocomplete: 'off', 'data-key': 'code' });
  code.addEventListener('input', () => { f.code = code.value.trim(); ltRenderChecks(); });
  const rows = [
    ltRow(`Code (${LT_CODE_LENGTH} caractères)`, code, { id: 'lt-code', hint: 'Code du type, ex : sacpse. Non modifiable ensuite.' }),
    ltNote(el('p', { class: 'lt-error', 'data-check': 'code' })),
    ltText('Nom', 'name'),
    ltNote(el('p', { class: 'lt-error', 'data-check': 'name' })),
    ltText('Description', 'description', { area: true, maxlength: 2000 }),
    ltCheck('Rangement du stock (armoire, tiroir…)', 'storage', { after: (on) => { if (on) f.unique = true; },
      hint: 'Les items rangés dans un lot de ce type restent comptés dans le stock. Un rangement est un lot unique (un type '
        + 'par armoire, par tiroir), sans contenu attendu (on y range ce qu\'on veut), et son étiquette clé n\'expire pas. '
        + 'Il se vérifie seul (un tiroir) ou avec les autres rangements du même lot global (une armoire et ses tiroirs). '
        + 'Y ranger des items ne demande pas de vérif.' }),
  ];
  if (f.storage && !creating && editing.rows.length) {
    rows.push(ltNote(el('p', { class: 'lt-warn' }, 'Enregistrer supprimera le contenu attendu de ce type.')));
  }
  rows.push(
    ltCheck('Scellé obligatoire (ex : kit accouchement)', 'seal_required', { disabled: f.storage, again: false,
      hint: 'Un lot de ce type doit toujours être scellé : une fois le scellé ouvert, il est rouge (et non orange). Une vérif '
        + 'complète le marque « doit être scellé », toujours en rouge, jusqu\'à la pose d\'un nouveau scellé.' }),
    ltSelect('Au départ', 'depart_show', LT_DEPART_SHOWS, { disabled: f.storage, again: false,
      hint: 'Écran d\'un départ en poste : « Mis en avant » en bouton (ex : B+, Sac PSE), « Normal » dans la recherche, '
        + '« Masqué » jamais proposé (un scan le prend quand même).' }),
    ltCheck('Pris sans scanner au départ', 'depart_no_scan', { disabled: f.storage, after: (on) => { if (on) f.verif_whole = true; },
      hint: 'Lot qu\'on ne scanne pas pour partir (ex : le VPS, resté dehors) ; il s\'ajoute au départ d\'un clic. Il se '
        + 'vérifie alors en entier : pris en bloc, vérifié en bloc.' }),
    ltCheck('Se vérifie en entier', 'verif_whole', { again: false,
      hint: 'Coché (ex : le VPS) : scanner un de ses sous-lots (armoire, sac) lance la vérif de tout le lot, sous-lot par '
        + 'sous-lot. Décoché (ex : le B+, simple raccourci pour deux sacs) : scanner un sac = la vérif de ce sac seul, sans '
        + 'parler du lot qui le contient.' }),
    ...ltGaugeRows(f),
    ltCheck('Lot unique (le lot est créé avec le type)', 'unique', { disabled: f.storage,
      hint: 'Pour un lot qui n\'existe qu\'en un exemplaire (ex : le VPS, chacune de ses armoires) : le lot, du même nom, est '
        + 'créé en même temps que le type, et aucun autre lot de ce type ne peut être créé. Renommer le type renomme son '
        + 'lot, l\'archiver archive son lot.' }));
  if (creating && (f.unique || f.storage)) rows.push(ltSub(...ltNewLotRows(f)));
  rows.push(...ltReferentielRows(f, creating, type));
  const save = creating ? '' : el('div', { class: 'lt-section-foot' },
    el('button', { type: 'button', class: 'primary', 'data-check': 'save-info', onclick: () => ltSave(['info']) }, 'Enregistrer'));
  return ltSection('Type de lot', ...rows, save);
}

// Regle des jauges (bouteilles d'O2) : pour chaque type d'item a jauge (ou parent de types a jauge), au moins N
// dans le vert dans ce lot et ses sous-lots
function ltGaugeRows(f) {
  const parents = new Set(lotTypes.itemTypes.filter((row) => row.gauge && row.group).map((row) => row.group));
  const gauges = lotTypes.itemTypes.filter((row) => (row.gauge || parents.has(row.type)) && !row.archived)
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  if (!gauges.length || f.storage) return [];
  const inputs = gauges.map((row) => {
    const input = el('input', { type: 'number', min: '0', max: '99', step: '1', value: String(f.gauge_rules[row.type] || 0),
      class: 'lt-input lt-tiny', 'data-key': `gauge-${row.type}` });
    input.addEventListener('input', () => {
      const count = ltClamp(input.value, 0, 99);
      if (count > 0) f.gauge_rules[row.type] = count; else delete f.gauge_rules[row.type];
      ltRenderChecks();
    });
    return el('div', { class: 'lt-inline' }, input, el('span', {}, `${row.name} au moins dans le vert`), el('span', { class: 'hint' }, '(0 : toutes)'));
  });
  return [ltRow('Jauges (bouteilles d\'O2)', el('div', { class: 'lt-stack' }, ...inputs), { cls: 'lt-row-top',
    hint: 'Dans ce lot et ses sous-lots. Ex : VPS, « au moins 1 dans le vert » : 2 bouteilles d\'O2 dans le jaune sont '
      + 'acceptées si une 3e est dans le vert. Sinon, la plus vide est à remplacer. 0 : toutes doivent être dans le vert. '
      + 'La règle la plus proche compte : celle du lot, sinon celle d\'un lot qui le contient.' })];
}

// Lot d'un type unique, a la creation : ou le ranger, ses etiquettes
function ltNewLotRows(f) {
  const rows = [];
  if (f.storage) {
    const kinds = [...new Set([...LT_STORAGE_KINDS, ...lotTypes.lots.map((lot) => lot.storage_kind).filter(Boolean)])];
    rows.push(ltText('Genre du rangement', 'storage_kind', { maxlength: 32, list: kinds, size: 'short',
      hint: 'Pièce, armoire, tiroir, carton... (« rangement » si vide). Affiché sous son nom et imprimé sur son étiquette avec '
        + '{{rangement}} (ex : « {{rangement}} du stock » donne « armoire du stock »).' }));
    rows.push(ltText('Où trouver ce rangement', 'storage_location', { maxlength: 200, placeholder: 'ex : sous-sol, porte du fond à gauche',
      hint: 'Pour qui doit le chercher. Affiché sur le téléphone pendant le réassort d\'une vérif incomplète, derrière la '
        + 'loupe, avec ceux des rangements qui le contiennent (la pièce, puis l\'armoire).' }));
    rows.push(ltCheck('Réserve', 'storage_reserve', { again: false,
      hint: 'Pendant le réassort d\'une vérif incomplète, le téléphone ne propose pas ce rangement (ni ce qu\'il contient) tant '
        + 'qu\'un autre rangement a l\'item : les secouristes prennent d\'abord ailleurs. S\'il n\'y en a plus que dans la '
        + 'réserve, elle est proposée.' }));
    const places = lotTypes.lots.filter((lot) => lot.storage && lot.lot_type !== 'stock0')
      .map((lot) => [lot.id, lotPath(lot)]).sort((a, b) => a[1].localeCompare(b[1], 'fr'));
    rows.push(ltSelect('Rangé dans', 'parent', places, { empty: 'Aucun : directement dans le stock', again: false,
      hint: 'Un rangement se range dans un autre : une pièce (la TECH, la réserve), ses armoires, leurs tiroirs. Vérifier une '
        + 'pièce vérifie à la suite tous les rangements qu\'elle contient, chacun validé à part.' }));
  } else {
    const lots = lotTypes.lots.filter((lot) => !lot.storage).map((lot) => [lot.id, lotPath(lot)])
      .sort((a, b) => a[1].localeCompare(b[1], 'fr'));
    rows.push(ltSelect('Dans le lot (sous-lot)', 'parent', lots, { empty: 'Aucun : lot indépendant', again: false,
      hint: 'Un sous-lot (ex : une armoire d\'un VPS) a ses propres étiquettes et se vérifie seul, ou avec les autres lots du '
        + 'même lot global.' }));
  }
  rows.push(ltCheck('Voir les étiquettes du lot après création', 'print_new', { again: false,
    hint: 'Ouvre l\'écran Étiquettes sur le nouveau lot : ses étiquettes y sont envoyées au poste, qui les imprime.' }));
  return rows;
}

// Referentiel (liste du ministere, sans emplacements) et « Rangement de » (sa repartition entre des sacs)
function ltReferentielRows(f, creating, type) {
  const rows = [ltCheck('Référentiel (liste obligatoire, sans emplacements)', 'referentiel', { disabled: f.storage || !!f.part_of,
    hint: 'Le contenu obligatoire d\'après les recommandations du ministère (ex : la liste du B+), sans emplacements. Ses '
      + 'rangements (ex : « Sac de soin » et « Sac O2 ») se répartissent la liste, rangée par pochettes, avec ce qu\'ils ont en '
      + 'plus. Un lot du référentiel n\'attend alors rien lui-même : ses sous-lots portent son contenu, et la couverture '
      + 'montre ce qui manque dans ses sacs. Sans rangement (ex : un kit d\'un seul sac), un lot du référentiel attend la '
      + 'liste lui-même.' })];
  if (f.storage || f.referentiel) return rows;
  const referentiels = lotTypes.list.filter((row) => row.referentiel && row.type !== (creating ? '' : f.code))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr')).map((row) => [row.type, row.name + (row.archived ? ' (archivé)' : '')]);
  rows.push(ltSelect('Rangement de', 'part_of', referentiels, { empty: 'Aucun : type ordinaire',
    hint: 'Ce type range une partie de la liste d\'un référentiel (ex : le sac de soin du B+), par emplacements, avec ce qu\'il '
      + 'a en plus. Deux sacs du même rangement sont interchangeables ; un sac rangé autrement (ex : le sac de soin du VPS) '
      + 'est un autre rangement du même référentiel.' }));
  // transition : tous les lots de ce type sont des sous-lots de lots d'un meme type
  const suggested = type && !f.part_of ? type.suggested_part_of : '';
  if (suggested) {
    const other = lotTypes.byCode.get(suggested);
    const name = other ? other.name : suggested;
    rows.push(ltNote(el('p', { class: 'hint' }, `Suggestion : rangement de ${name} (tous ses lots sont dans des lots ${name}).`,
      other && other.referentiel ? el('button', { type: 'button', class: 'text-link lt-link', onclick: () => { f.part_of = suggested; ltRenderFiche(); } }, 'Choisir')
        : ` Cochez d'abord « Référentiel » sur le type ${name}.`)));
  }
  return rows;
}

// --- lots exiges (« 1 lot B+ » du VPS, « Lot V ou B+ ou VPS » du CAI) : fixes ou a l'assemblage
function ltSlotsSection(editing) {
  const choices = lotTypes.list.filter((row) => !row.archived && !row.storage && row.type !== editing.code)
    .sort((a, b) => a.name.localeCompare(b.name, 'fr')).map((row) => ({ value: row.type, label: row.name }));
  const lines = editing.slots.map((slot, index) => {
    const name = el('input', { type: 'text', maxlength: '64', value: slot.name, placeholder: 'Nom (par défaut : les types acceptés)',
      class: 'lt-input lt-slot-name', 'data-key': `slot-name-${index}` });
    name.addEventListener('input', () => { slot.name = name.value; ltRenderChecks(); });
    const quantity = el('input', { type: 'number', min: '1', max: '99', value: String(slot.quantity), class: 'lt-input lt-tiny',
      'aria-label': 'Quantité', 'data-key': `slot-qty-${index}` });
    quantity.addEventListener('input', () => { slot.quantity = ltClamp(quantity.value, 1, 99); ltRenderChecks(); });
    quantity.addEventListener('change', () => { quantity.value = String(slot.quantity); });
    const mode = el('select', { class: 'lt-input', 'aria-label': 'Mode', 'data-key': `slot-mode-${index}` },
      el('option', { value: 'fixed' }, 'Fixe'), el('option', { value: 'assembly' }, 'À l\'assemblage'));
    mode.value = slot.mode;
    mode.addEventListener('change', () => { slot.mode = mode.value; ltRenderChecks(); });
    const optional = el('input', { type: 'checkbox', checked: slot.optional, 'data-key': `slot-opt-${index}` });
    optional.addEventListener('change', () => { slot.optional = optional.checked; ltRenderChecks(); });
    const accepted = slot.accepted.flatMap((code, i) => [i ? el('span', { class: 'lt-muted' }, 'ou') : '',
      el('button', { type: 'button', class: 'lt-chip', title: 'Retirer ce type', onclick: () => { slot.accepted.splice(i, 1); ltRenderFiche(); } },
        lotTypeName(code), ' ✕')]);
    const [add, list] = ltPicker(choices.filter((choice) => !slot.accepted.includes(choice.value)), '', (picked, text, done) => {
      if (picked && done && !slot.accepted.includes(picked)) { slot.accepted.push(picked); ltRenderFiche(); }
    }, { placeholder: '+ Ajouter un type accepté…', key: `slot-add-${index}` });
    return el('div', { class: 'lt-slot' },
      el('div', { class: 'lt-line' }, name, quantity, mode,
        el('label', { class: 'lt-check' }, optional, el('span', {}, 'Facultatif')),
        el('button', { type: 'button', class: 'text-link lt-link', onclick: () => { editing.slots.splice(index, 1); ltRenderFiche(); } }, 'Retirer')),
      el('div', { class: 'lt-line lt-accepted' }, el('span', { class: 'lt-muted' }, 'Types acceptés :'), ...accepted, add, list,
        slot.accepted.length ? '' : el('span', { class: 'lt-warn' }, 'Sans type accepté, la ligne est ignorée.')));
  });
  return ltSection('Lots exigés',
    el('p', { class: 'hint' }, 'Fixe : le sous-lot y reste (le B+ du VPS), une place vide rend le lot incomplet. À l\'assemblage : '
      + 'n\'importe quel lot libre d\'un type accepté, choisi au moment d\'assembler.'),
    ...lines,
    lines.length ? '' : el('p', { class: 'lt-muted lt-empty' }, 'Aucun lot exigé.'),
    el('div', { class: 'lt-section-foot' },
      el('button', { type: 'button', class: 'secondary', onclick: () => {
        editing.slots.push({ name: '', quantity: 1, mode: 'fixed', optional: false, accepted: [] });
        ltRenderFiche();
      } }, '+ Ajouter un lot exigé'),
      el('button', { type: 'button', class: 'primary', 'data-check': 'save-slots', onclick: () => ltSave(['slots']) }, 'Enregistrer les lots exigés')));
}

// --- contenu attendu, emplacements, ordre des emplacements
function ltContentSection(editing, type) {
  const f = editing.form;
  if (f.storage) {
    return ltSection('Contenu attendu', el('p', { class: 'hint' }, 'Un rangement du stock n\'a pas de contenu attendu : on y range ce qu\'on veut.'));
  }
  const referentiel = f.referentiel;
  const intro = referentiel
    ? [el('p', { class: 'hint' }, 'Liste obligatoire (d\'après les recommandations du ministère), sans emplacements : ils sont donnés par les rangements de ce référentiel.'),
      type && (type.rangements || []).length ? el('p', { class: 'hint' }, `Répartie entre : ${type.rangements.map((row) => row.name).join(', ')}. Un lot de ce type n'attend rien lui-même : son contenu est porté par ses sous-lots.`) : '']
    : [el('p', { class: 'hint' }, 'Type d\'item, emplacement dans le lot (facultatif : pendant la vérif, les attendus sont regroupés par emplacement, une pochette après l\'autre), quantité.')];
  const places = ltUsedLocations(editing.rows, editing.locations);
  const suggestions = ltSuggestions(places, editing.locations);
  const listId = ltId();
  const options = activeItemTypes().map((row) => ({ value: row.type, label: row.name }));
  const lines = editing.rows.map((row, index) => {
    const [pick, list] = ltPicker(options, row.type, (picked, text) => {
      const before = row.type;
      row.type = picked || '';
      row.text = picked ? '' : text.trim();
      if (!canBeOptional(row.type)) row.optional = false;
      if (before !== row.type) ltRenderFiche(); else ltRenderChecks();
    }, { placeholder: 'Tapez le nom du type d\'item…', key: `row-type-${index}` });
    const quantity = el('input', { type: 'number', min: '1', max: '100000', value: String(row.quantity), class: 'lt-input lt-tiny',
      'aria-label': 'Quantité', 'data-key': `row-qty-${index}` });
    quantity.addEventListener('input', () => { row.quantity = ltClamp(quantity.value, 1, 100000); ltRenderChecks(); });
    quantity.addEventListener('change', () => { quantity.value = String(row.quantity); });
    const itemType = lotTypes.itemByCode.get(row.type);
    const unit = itemType && itemType.unit ? el('span', { class: 'lt-muted', title: `Quantité en ${itemType.unit} : n'importe lequel de ses sous-types la remplit (chacun pour ses ${itemType.unit}). Ajoutez aussi un sous-type pour en exiger un minimum compris dedans (« dont »).` }, itemType.unit) : '';
    const optionalOk = canBeOptional(row.type);
    const optional = el('input', { type: 'checkbox', checked: row.optional && optionalOk, disabled: !optionalOk, 'data-key': `row-opt-${index}` });
    optional.addEventListener('change', () => { row.optional = optional.checked; ltRenderChecks(); });
    let location = '';
    if (!referentiel) {
      location = el('input', { type: 'text', maxlength: '64', value: row.location, list: listId, placeholder: 'Emplacement (ex : pochette bleue)',
        class: 'lt-input lt-location', spellcheck: 'false', autocomplete: 'off', 'data-key': `row-loc-${index}` });
      location.addEventListener('input', () => { row.location = location.value; ltRenderChecks(); });
      location.addEventListener('change', () => ltRenderFiche()); // ordre des emplacements a jour
    }
    return el('div', { class: 'lt-line lt-req' + (row.type || row.text ? '' : ' lt-req-new') }, pick, list, location, quantity, unit,
      el('label', { class: 'lt-check' + (optionalOk ? '' : ' off'), title: optionalOk ? 'Le lot se valide sans : affiché en gris pendant la vérif, on peut quand même les scanner pour savoir où ils sont.'
        : 'Seul le matériel non consommable sans tâches peut être facultatif.' }, optional, el('span', {}, 'Facultatif')),
      el('button', { type: 'button', class: 'text-link lt-link', onclick: () => { editing.rows.splice(index, 1); ltRenderFiche(); } }, 'Retirer'),
      row.text && !row.type ? el('span', { class: 'lt-error' }, 'Type d\'item inconnu') : '');
  });
  // types des items scannes pas encore prevus : une ligne chacun, quantite = nombre scanne
  const pile = ltPileCounts();
  const missing = [...pile].filter(([code]) => lotTypes.itemByCode.has(code) && !editing.rows.some((row) => row.type === code));
  const foot = el('div', { class: 'lt-section-foot' },
    el('button', { type: 'button', class: 'secondary', onclick: () => {
      editing.rows.push({ type: '', quantity: 1, location: '', optional: false });
      ltRenderFiche();
      const inputs = lotTypes.split.node.querySelectorAll('.lt-req input.lt-pick');
      if (inputs.length) inputs[inputs.length - 1].focus();
    } }, '+ Ajouter une ligne'),
    missing.length ? el('button', { type: 'button', class: 'secondary', title: 'Ajoute une ligne par type d\'item scanné (Derniers scans) pas encore prévu, avec le nombre scanné.',
      onclick: () => { for (const [code, count] of missing) editing.rows.push({ type: code, quantity: count, location: '', optional: false }); ltRenderFiche(); } },
    `+ Types de la pile (${missing.length})`) : '',
    el('button', { type: 'button', class: 'primary', 'data-check': 'save-requirements', onclick: () => ltSave(['requirements']) }, 'Enregistrer le contenu'));
  const parts = [...intro, el('datalist', { id: listId }, ...suggestions.map((value) => el('option', { value }))), ...lines,
    lines.length ? '' : el('p', { class: 'lt-muted lt-empty' }, 'Aucun contenu attendu.'),
    el('p', { class: 'lt-error', 'data-check': 'rows' }), foot];
  // ordre des emplacements : celui de la verif (une pochette apres l'autre) et de la fiche du lot
  if (places.length > 1 && !referentiel) {
    const move = (index, to) => {
      const order = [...places];
      [order[index], order[to]] = [order[to], order[index]];
      editing.locations = ltSuggestions(order, editing.locations); // les inutilises gardes a la suite, toujours suggeres
      ltRenderFiche();
    };
    parts.push(el('div', { class: 'lt-order' }, el('h4', {}, 'Ordre des emplacements'),
      el('p', { class: 'hint' }, 'Ordre dans lequel les secouristes les vérifient, une pochette après l\'autre. Enregistrez le contenu pour garder l\'ordre.'),
      el('ol', {}, ...places.map((place, index) => el('li', {},
        el('button', { type: 'button', class: 'lt-arrow', disabled: index === 0, 'aria-label': `Monter ${place}`, onclick: () => move(index, index - 1) }, '↑'),
        el('button', { type: 'button', class: 'lt-arrow', disabled: index === places.length - 1, 'aria-label': `Descendre ${place}`, onclick: () => move(index, index + 1) }, '↓'),
        el('span', {}, place))))));
  }
  return ltSection(referentiel ? 'Liste obligatoire' : 'Contenu attendu', ...parts);
}

// --- couverture d'un referentiel : pour chaque lot, la liste face au contenu attendu de ses sacs
async function ltLoadCoverage(code) {
  const coverage = lotTypes.coverage;
  if (coverage.loading && coverage.code === code) return;
  coverage.code = code;
  coverage.loading = true;
  coverage.error = '';
  try {
    const data = await deskApi(`lot-types/${encodeURIComponent(code)}/coverage/`);
    if (coverage.code === code) coverage.data = data;
  } catch (e) {
    if (coverage.code === code) { coverage.data = null; coverage.error = e.message; }
  } finally {
    if (coverage.code === code) coverage.loading = false;
  }
  const editing = lotTypes.editing;
  if (editing && editing.code === code) ltRenderFiche();
}

function ltCoverageSection(editing) {
  const coverage = lotTypes.coverage;
  if (coverage.code !== editing.code) { coverage.data = null; coverage.open = new Set(); ltLoadCoverage(editing.code); }
  const parts = [el('p', { class: 'hint' }, 'Pour chaque lot, ce que ses sacs placent de la liste obligatoire.',
    el('button', { type: 'button', class: 'text-link lt-link', onclick: () => { coverage.code = ''; ltLoadCoverage(editing.code); } }, 'Actualiser'))];
  const data = coverage.data && coverage.data.type === editing.code ? coverage.data : null;
  if (!data) {
    parts.push(el('p', { class: coverage.error ? 'lt-error' : 'hint' }, coverage.error ? `Couverture indisponible : ${coverage.error}` : 'Chargement…'));
  } else if (!data.lots.length) {
    parts.push(el('p', { class: 'hint' }, 'Aucun lot de ce référentiel pour l\'instant.'));
  } else {
    // ce qui manque en haut
    const lots = [...data.lots].sort((a, b) => Number(a.complete) - Number(b.complete));
    for (const lot of lots) {
      const details = el('details', { class: 'lt-cover ' + (lot.complete ? 'ok' : 'bad'), open: coverage.open.has(lot.id) ? '' : null });
      details.addEventListener('toggle', () => { if (details.open) coverage.open.add(lot.id); else coverage.open.delete(lot.id); });
      const rows = [];
      for (const group of ['lines', 'extra']) {
        for (const line of lot[group] || []) {
          const extra = group === 'extra' || line.placed > line.required;
          const cls = line.placed < line.required ? 'bad' : extra ? 'extra' : 'ok';
          const where = (line.places || []).map((place) => `${place.lot_name}${place.location ? ` (${place.location})` : ''} : ${place.quantity}`).join(', ');
          rows.push(el('tr', { class: cls },
            el('td', { class: 'lt-cover-name' }, line.type_name),
            el('td', { class: 'num' }, line.required > 0 ? String(line.required) : el('span', { class: 'lt-muted' }, 'en plus')),
            el('td', { class: 'num lt-cover-placed' }, String(line.placed)),
            el('td', {}, where || el('span', { class: 'lt-error' }, 'à placer dans un rangement'))));
        }
      }
      details.append(
        el('summary', {}, lot.name, ' — ', lot.complete ? 'liste couverte' : (lot.missing > 1 ? `${lot.missing} lignes manquent` : `${lot.missing} ligne manque`)),
        el('table', { class: 'lt-cover-table' }, el('thead', {}, el('tr', {}, el('th', {}, 'Type d\'item'), el('th', { class: 'num' }, 'Liste'),
          el('th', { class: 'num' }, 'Placé'), el('th', {}, 'Où'))), el('tbody', {}, ...rows)),
        el('button', { type: 'button', class: 'secondary', title: 'Remplace les lignes de la liste par tout ce que ce lot et ses sacs contiennent (rien n\'est enregistré avant « Enregistrer le contenu »).',
          onclick: () => ltTakeCoverage(lot) }, 'Reprendre ce contenu comme liste'));
      parts.push(details);
    }
  }
  return ltSection('Couverture', ...parts);
}

// transition : la liste part de ce qui est range dans ce lot, la TECH la corrige d'apres le PDF
function ltTakeCoverage(lot) {
  const editing = lotTypes.editing;
  editing.rows = [];
  for (const group of ['lines', 'extra']) {
    for (const line of lot[group] || []) if (line.placed > 0) editing.rows.push({ type: line.type, quantity: line.placed, location: '', optional: false });
  }
  toast(`Liste reprise de ${lot.name} : corrigez-la puis « Enregistrer le contenu ».`);
  ltRenderFiche();
}

// Avertissements et boutons d'enregistrement, mis a jour a chaque frappe (sans redessiner la fiche)
function ltRenderChecks() {
  const editing = lotTypes.editing;
  const fiche = lotTypes.split && lotTypes.split.node.querySelector('.desk-fiche');
  if (!editing || !fiche) return;
  const f = editing.form;
  const set = (key, text) => fiche.querySelectorAll(`[data-check="${key}"]`).forEach((node) => { node.textContent = text; });
  const taken = !editing.code && f.code ? lotTypes.byCode.get(f.code) : null;
  set('code', taken ? `Le code ${f.code} est déjà celui de « ${taken.name} ».` : '');
  const other = ltNameTaken(f.name, editing.code);
  const lotTaken = !editing.code && (f.unique || f.storage) && lotTypes.lots.find((lot) => ltKey(lot.name) === ltKey(f.name));
  set('name', other ? `Le type de lot ${other.type} porte déjà ce nom${other.archived ? ' (archivé)' : ''}.`
    : lotTaken ? `Le lot ${lotTaken.name} porte déjà ce nom.` : '');
  const rowsProblem = editing.code ? ltRowsProblem() : '';
  set('rows', rowsProblem);
  const changes = ltChanges();
  const problem = ltProblem();
  const dirty = ltDirtyParts();
  set('unsaved', changes.length ? `Pas encore enregistré (${nb(changes.length, 'modification')})` : '');
  fiche.querySelectorAll('[data-check="unsaved"]').forEach((node) => { node.title = changes.join('\n'); });
  set('problem', changes.length ? (problem || rowsProblem) : '');
  const busy = lotTypes.saving;
  const toggle = (key, disabled) => fiche.querySelectorAll(`[data-check="${key}"]`).forEach((button) => { button.disabled = disabled; });
  toggle('save-info', busy || !!problem || !dirty.info);
  toggle('save-slots', busy || !dirty.slots);
  toggle('save-requirements', busy || !!rowsProblem || !dirty.requirements);
  toggle('save-all', busy || !!problem || !!rowsProblem || (!!editing.code && !changes.length));
}

// ------------------------------------------------------------------------------------------------
// Ecran

deskScreen('lot-types', {
  render(root, rest) {
    lotTypes.root = root;
    lotTypes.table = null;
    lotTypes.split = null;
    lotTypes.shownKey = null;
    ltRenderList();
    // fiche de l'adresse ; sans fiche dans l'adresse, la fiche gardee (modifiee avant de changer d'ecran) reste ouverte
    const open = () => {
      const editing = lotTypes.editing;
      if (rest) ltShow(rest);
      else if (editing) deskGo(editing.code ? `lot-types/${editing.code}` : 'lot-types/new', { replace: true, quiet: true });
    };
    if (lotTypes.loaded) open();
    loadLotTypes().then(() => {
      if (lotTypes.root !== root || !root.isConnected) return;
      if (lotTypes.error) toast(`Types de lots : ${lotTypes.error}`, true);
      // fiche ouverte sans modification : reprend le type relu
      const editing = lotTypes.editing;
      if (editing && editing.code && lotTypes.byCode.has(editing.code)) ltAdopt(lotTypes.byCode.get(editing.code), []);
      ltRenderList();
      open();
    });
  },
  update(rest) {
    if (!lotTypes.loaded || !lotTypes.root || !lotTypes.root.isConnected) return false;
    ltShow(rest);
    return true;
  },
  // lot scanne : la fiche de son type ; item scanne : il va dans la pile (« + Types de la pile », filtre « Pile »)
  scan(scan) {
    if (['lot', 'seal', 'sealopen'].includes(scan.kind)) {
      const lot = lotTypes.lots.find((row) => row.id === scan.id);
      if (lot && lotTypes.byCode.has(lot.lot_type)) { ltShow(lot.lot_type); return true; }
    }
    if (scan.kind === 'item') {
      setTimeout(() => {
        if (!lotTypes.root || !lotTypes.root.isConnected) return;
        if (lotTypes.pileOnly && lotTypes.table) lotTypes.table.setRows(ltListRows());
        ltRenderFiche();
      }, 0);
    }
    return false;
  },
  escape() {
    if (!lotTypes.editing) return false;
    ltShow('');
    return true;
  },
});

// Ctrl+S : tout enregistrer dans la fiche ouverte
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return;
  const screen = deskCurrentScreen();
  if (!screen || screen.id !== 'lot-types' || !lotTypes.editing || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  ltSave();
});

// Fermer l'onglet avec une fiche modifiee : le navigateur demande
window.addEventListener('beforeunload', (event) => {
  if (ltChanges().length) { event.preventDefault(); event.returnValue = ''; }
});

// « Aller à... » (Ctrl+K) : les types de lots
deskGotoSources.push((query) => (query && lotTypes.loaded ? lotTypes.list.map((type) => ({
  label: `🎒 ${type.name}`, hint: `type de lot ${type.type}${type.archived ? ', archivé' : ''}`,
  run: () => deskGo(`lot-types/${type.type}`),
})) : []));
