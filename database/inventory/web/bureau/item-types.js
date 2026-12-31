/* QRProtec - bureau : ecran Types d'items (comme Items › Types d'items du poste, app/src/ui/windows/inventory_window.cpp,
 * draw_types et draw_type_form).
 *
 * A gauche l'arbre des types : chaque type parent suivi de ses sous-types, decales « └ », par nom, archives en
 * dernier ; un sous-type trouve par le filtre ramene son parent, un parent trouve ramene ses sous-types. A droite la
 * fiche du type choisi : tous les champs du poste (sans etiquette, compte, type parent et unites, sous-type de,
 * minimum et minimum recommande, paquet, peremption, style d'etiquette, a dechirer, non consommable, jauge d'O2,
 * message objet perdu, recherches du web, depart, taches, revision, desinfection), creation, archivage.
 *
 * Routes du poste ouvertes au bureau (garde desk_user) : item-types/ (GET, POST), item-types/<code>/ (GET, PATCH),
 * lost-object-message/ (GET, PATCH). Lectures du web deja la : lots/summary/ (rangements du stock d'un item compte),
 * stock/forecast/summary/ (minimums recommandes).
 *
 * Adresses : #item-types, #item-types/<code> (fiche d'un type), #item-types/new (nouveau type). Une fiche modifiee
 * est gardee en memoire en changeant d'ecran ; changer de type ou en commencer un autre demande d'abord quoi en faire
 * (comme la fenetre « Modifications non enregistrées » du poste). Ctrl+S enregistre, Echap ferme la fiche.
 */
'use strict';

const TYPE_CODE_LENGTH = 6;
const LOST_MESSAGE_MAX = 2000;
const LABEL_STYLES = [
  ['qr', 'QR code'], ['small', 'QR code réduit'], ['barcode', 'Code-barres'], ['sheet', 'Planche (plusieurs par étiquette)'],
];
const DEPART_SHOWS = [['featured', 'Mis en avant'], ['normal', 'Normal'], ['hidden', 'Masqué']];
// couleurs des zones du cadran (comme kGaugeColors du poste, app/src/ui/gauge_dial.hpp)
const GAUGE_ZONE_COLORS = [
  ['red', 'Rouge'], ['orange', 'Orange (comme le jaune)'], ['yellow', 'Jaune'], ['green', 'Vert'], ['white', 'Blanc (comme le vert)'],
];
const defaultGaugeZones = () => [{ to: 50, color: 'red' }, { to: 100, color: 'yellow' }, { to: 315, color: 'green' }];

// Champs de la fiche et leur nom, pour dire ce qui n'est pas enregistre (memes libelles que le poste)
const TYPE_FIELD_NAMES = {
  name: 'Nom', description: 'Description', min_quantity: 'Quantité minimale en stock', perissable: 'Périssable',
  default_pack_size: 'Items par paquet', tear_off: 'Étiquette à déchirer', physical: 'Item sans étiquette',
  counted: 'Item compté', count_storage: 'Rangé au stock dans', label_style: 'Style d\'étiquette',
  consumable: 'Consommable', lost_object: 'Message objet perdu sur sa fiche', gauge: 'Jauge de pression',
  gauge_zones: 'Zones de la jauge', gauge_ticks: 'Graduations de la jauge', gauge_start_angle: 'Jauge : angle du 0',
  gauge_end_angle: 'Jauge : angle du maximum', gauge_volume: 'Volume de la bouteille',
  web_search_hidden: 'Masqué des recherches du web', depart_show: 'Au départ', tasks: 'Tâches à la vérif',
  revision_months: 'Révision tous les (mois)', revision_usable: 'Utilisable si la révision est en retard',
  revision_tasks: 'Tâches de la révision', disinfection_months: 'Désinfection tous les (mois)',
  disinfection_usable: 'Utilisable si la désinfection est en retard', disinfection_tasks: 'Tâches de la désinfection',
  is_group: 'Type parent', unit: 'Unité', group: 'Sous-type de', fills: 'Unités par item',
  default_subtype: 'Sous-type par défaut',
};

const itemTypes = {
  list: [],            // types du serveur (archives compris)
  byCode: new Map(),
  loaded: false,
  loading: null,       // promesse du chargement en cours
  error: '',
  showArchived: false,
  pileOnly: false,     // seulement les types des items de la pile de scans
  editing: null,       // { code ('' : nouveau type), form, saved (corps tel que charge), archived }
  lost: { loaded: false, loading: false, value: '', saved: '' }, // message objet perdu (commun a tous les types)
  storages: null,      // rangements du stock [{ id, label }] (item compte)
  advice: null,        // minimums recommandes par code de type (stock/forecast/summary/)
  adviceAsked: false,
  saving: false,
  table: null,
  split: null,
  root: null,
  shownKey: null,      // fiche affichee (code et etat enregistre) : redessinee sans perdre sa place
};

const clampInt = (value, min, max) => Math.min(max, Math.max(min, Number.parseInt(value, 10) || 0));
const taskLines = (text) => String(text || '').split('\n').map((line) => line.trim()).filter(Boolean);
const textLength = (text) => [...String(text || '')].length; // en caracteres (accents), comme le serveur

// ------------------------------------------------------------------------------------------------
// Donnees

async function loadItemTypes() {
  if (itemTypes.loading) return itemTypes.loading;
  itemTypes.loading = (async () => {
    try {
      const rows = await deskApi('item-types/');
      itemTypes.list = rows;
      itemTypes.byCode = new Map(rows.map((row) => [row.type, row]));
      itemTypes.loaded = true;
      itemTypes.error = '';
    } catch (e) {
      itemTypes.error = e.message;
    } finally {
      itemTypes.loading = null;
    }
  })();
  return itemTypes.loading;
}

async function loadLostMessage() {
  const lost = itemTypes.lost;
  if (lost.loaded || lost.loading) return;
  lost.loading = true;
  try {
    const data = await deskApi('lost-object-message/');
    lost.value = lost.saved = data.message || '';
    lost.loaded = true;
  } catch (e) {
    toast('Message objet perdu : ' + e.message, true);
  } finally {
    lost.loading = false;
  }
  if (itemTypes.editing && itemTypes.editing.form.lost_object) renderTypeFiche();
}

// Rangements du stock ou ranger un item compte : lots marques rangement, hors le Stock lui-meme (comme storage_places
// du poste), avec leur chemin
async function loadStorages() {
  if (itemTypes.storages) return;
  try {
    const lots = await api('lots/summary/', { user: credentials() });
    itemTypes.storages = lots.filter((lot) => lot.storage && lot.active !== false && lot.lot_type !== 'stock0')
      .map((lot) => ({ id: lot.id, label: [...(lot.path || []).map((parent) => parent.name), lot.name].join(' › ') }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr'));
  } catch (e) {
    itemTypes.storages = [];
    toast('Rangements du stock : ' + e.message, true);
  }
  if (itemTypes.editing && itemTypes.editing.form.counted) renderTypeFiche();
}

// Minimums recommandes d'apres la consommation (Stock > Minimums du poste), une fois par ouverture de l'ecran
async function loadMinAdvice() {
  if (itemTypes.adviceAsked) return;
  itemTypes.adviceAsked = true;
  try {
    const forecast = await api('stock/forecast/summary/', { user: credentials() });
    const rows = (forecast.min_advice && forecast.min_advice.types) || [];
    itemTypes.advice = new Map(rows.map((row) => [row.type, row]));
  } catch (e) {
    itemTypes.advice = new Map(); // pas de recommandation : le minimum se saisit quand meme
  }
  if (itemTypes.table) itemTypes.table.setRows(typeRows());
  if (itemTypes.editing && itemTypes.editing.code) renderTypeFiche();
}

// ------------------------------------------------------------------------------------------------
// Fiche : formulaire <-> type du serveur

function emptyTypeForm() {
  return {
    code: '', name: '', description: '', min: 0, pack: 1, perissable: true, tear_off: false, label_style: 'qr',
    non_consumable: false, lost_object: false, gauge: false, gauge_zones: defaultGaugeZones(), gauge_ticks: '',
    gauge_start: 225, gauge_end: 135, gauge_volume: 0, gauge_m3: 0, gauge_fill: 200, web_search_hidden: false,
    depart_show: 'normal', no_label: false, counted: false, count_storage: '', tasks: '', revision_months: 0,
    revision_usable: true, revision_tasks: '', disinfection_months: 0, disinfection_usable: true, disinfection_tasks: '',
    parent: false, unit: '', group: '', fills: 1, default_subtype: '',
  };
}

function typeForm(type) {
  return {
    ...emptyTypeForm(),
    code: type.type, name: type.name || '', description: type.description || '', min: type.min_quantity || 0,
    pack: type.default_pack_size || 1, perissable: !!type.perissable, tear_off: !!type.tear_off,
    label_style: type.label_style || 'qr', non_consumable: type.consumable === false, lost_object: !!type.lost_object,
    gauge: !!type.gauge, gauge_zones: (type.gauge_zones && type.gauge_zones.length ? type.gauge_zones : defaultGaugeZones())
      .map((zone) => ({ to: zone.to, color: zone.color })),
    gauge_ticks: (type.gauge_ticks || []).join(' '),
    gauge_start: type.gauge_start_angle == null ? 225 : type.gauge_start_angle,
    gauge_end: type.gauge_end_angle == null ? 135 : type.gauge_end_angle,
    gauge_volume: Number(type.gauge_volume) || 0, web_search_hidden: !!type.web_search_hidden,
    depart_show: type.depart_show || 'normal', no_label: type.physical === false, counted: !!type.counted,
    count_storage: type.count_storage || '', tasks: (type.tasks || []).join('\n'),
    revision_months: type.revision_months || 0, revision_usable: type.revision_usable !== false,
    revision_tasks: (type.revision_tasks || []).join('\n'), disinfection_months: type.disinfection_months || 0,
    disinfection_usable: type.disinfection_usable !== false, disinfection_tasks: (type.disinfection_tasks || []).join('\n'),
    parent: !!type.is_group || !!type.unit, unit: type.unit || '', group: type.group || '', fills: Math.max(1, type.fills || 1),
    default_subtype: type.default_subtype || '',
  };
}

const gaugeMaxOf = (zones) => (zones.length ? zones[zones.length - 1].to : 0);

// Graduations saisies (« 0 50 100 200 315 ») : entiers, dans l'ordre, sans doublons
function formTicks(text) {
  const ticks = (String(text).match(/\d+/g) || []).map((n) => Math.min(100000, Number(n)));
  return [...new Set(ticks)].sort((a, b) => a - b);
}

function gaugeZonesValid(zones) {
  let from = 0;
  for (const zone of zones) {
    if (!(zone.to > from)) return false;
    from = zone.to;
  }
  return zones.length > 0;
}

// Corps envoye au serveur (sans le code, ajoute a la creation) : le meme que type_body() du poste
function typeBody(f, creating) {
  const parent = f.parent && !f.no_label;
  const body = {
    name: f.name.trim(), description: f.description, min_quantity: f.min, default_pack_size: f.pack,
    perissable: f.perissable && !f.no_label, tear_off: f.tear_off && !f.no_label, physical: !f.no_label,
    counted: f.no_label && f.counted, count_storage: f.no_label && f.counted ? f.count_storage : '',
    label_style: f.label_style, consumable: !f.non_consumable, lost_object: f.lost_object && !f.no_label,
    gauge: f.gauge && !f.no_label && !f.parent,
    gauge_zones: f.gauge_zones.map((zone) => ({ to: zone.to, color: zone.color })),
    gauge_ticks: formTicks(f.gauge_ticks).filter((tick) => tick <= gaugeMaxOf(f.gauge_zones)),
    gauge_start_angle: f.gauge_start, gauge_end_angle: f.gauge_end, gauge_volume: Math.round(f.gauge_volume * 100) / 100,
    web_search_hidden: f.web_search_hidden, depart_show: f.depart_show, tasks: taskLines(f.tasks),
    revision_months: f.non_consumable && !f.no_label ? f.revision_months : 0, revision_usable: f.revision_usable,
    revision_tasks: taskLines(f.revision_tasks),
    disinfection_months: f.non_consumable && !f.no_label ? f.disinfection_months : 0,
    disinfection_usable: f.disinfection_usable, disinfection_tasks: taskLines(f.disinfection_tasks),
    is_group: parent, unit: parent ? f.unit.trim() : '', group: parent || f.no_label ? '' : f.group, fills: f.fills,
  };
  if (!creating) body.default_subtype = parent ? f.default_subtype : '';
  if (parent) Object.assign(body, { perissable: false, tear_off: false, tasks: [] });
  return body;
}

function openTypeForm(type, defaults = {}) {
  const form = type ? typeForm(type) : { ...emptyTypeForm(), ...defaults };
  itemTypes.editing = { code: type ? type.type : '', form, saved: null, archived: type ? !!type.archived : false };
  itemTypes.editing.saved = JSON.stringify(typeBody(form, !type));
  itemTypes.editing.savedCode = form.code;
  if (type) loadMinAdvice();
}

// Ce qui n'est pas enregistre (libelles), [] si rien
function typeChanges() {
  const editing = itemTypes.editing;
  if (!editing) return [];
  const creating = !editing.code;
  const now = typeBody(editing.form, creating);
  const before = JSON.parse(editing.saved);
  const changes = Object.keys(now).filter((key) => JSON.stringify(now[key]) !== JSON.stringify(before[key]))
    .map((key) => TYPE_FIELD_NAMES[key] || key);
  if (creating && editing.form.code !== editing.savedCode) changes.unshift('Code');
  if (lostMessageDirty()) changes.push('Message objet perdu : texte modifié');
  return changes;
}

const lostMessageDirty = () => {
  const f = itemTypes.editing && itemTypes.editing.form;
  const lost = itemTypes.lost;
  return !!f && f.lost_object && !f.no_label && lost.loaded && lost.value !== lost.saved;
};

function nameTakenBy(name, code) {
  const key = normalizeText(name.trim());
  if (!key) return null;
  return itemTypes.list.find((row) => row.type !== code && normalizeText(row.name) === key) || null;
}

// Ce qui empeche d'enregistrer, '' si rien (memes regles que le poste et le serveur)
function typeProblem() {
  const { form: f, code } = itemTypes.editing;
  if (!code) {
    if (f.code.length !== TYPE_CODE_LENGTH || !/^[A-Za-z0-9]+$/.test(f.code)) return `Le code doit faire ${TYPE_CODE_LENGTH} lettres ou chiffres.`;
    const taken = itemTypes.byCode.get(f.code);
    if (taken) return `Le code ${f.code} est déjà celui de « ${taken.name} ».`;
  }
  if (!f.name.trim()) return 'Le nom est vide.';
  const other = nameTakenBy(f.name, code);
  if (other) return `Le nom est déjà celui du type ${other.type}${other.archived ? ' (archivé)' : ''}.`;
  if (f.tear_off && !f.no_label && !f.parent && taskLines(f.tasks).length) {
    return 'Une étiquette à déchirer ne peut pas avoir de tâches : décochez-la ou videz les tâches.';
  }
  if (f.gauge && !f.no_label && !f.parent && !gaugeZonesValid(f.gauge_zones)) return 'Les zones de la jauge doivent se suivre (chacune finit après la précédente).';
  if (lostMessageDirty() && textLength(itemTypes.lost.value) > LOST_MESSAGE_MAX) return `Le message objet perdu dépasse ${LOST_MESSAGE_MAX} caractères.`;
  return '';
}

// Creation ou enregistrement, puis le message objet perdu s'il a change. true si tout est enregistre
async function saveType() {
  const editing = itemTypes.editing;
  if (!editing || itemTypes.saving) return false;
  const problem = typeProblem();
  if (problem) { toast(problem, true); return false; }
  const creating = !editing.code;
  const body = typeBody(editing.form, creating);
  itemTypes.saving = true;
  renderTypeChecks();
  try {
    let saved;
    if (creating || typeChanges().some((change) => !change.startsWith('Message objet perdu'))) {
      saved = creating
        ? await deskApi('item-types/', { ...body, type: editing.form.code })
        : await deskPatch(`item-types/${encodeURIComponent(editing.code)}/`, body);
    }
    if (lostMessageDirty()) {
      const data = await deskPatch('lost-object-message/', { message: itemTypes.lost.value });
      itemTypes.lost.value = itemTypes.lost.saved = data.message || '';
    }
    feedback.good();
    toast(creating ? `Type ${saved.type} créé.` : 'Type enregistré.');
    await loadItemTypes();
    const type = itemTypes.byCode.get(saved ? saved.type : editing.code);
    if (type) {
      openTypeForm(type);
      deskGo(`item-types/${type.type}`, { replace: true, quiet: true });
    }
    itemTypes.table.setRows(typeRows());
    if (type) itemTypes.table.select([type.type]);
    renderTypeFiche();
    return true;
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
    return false;
  } finally {
    itemTypes.saving = false;
    renderTypeChecks();
  }
}

async function archiveType(archived) {
  const editing = itemTypes.editing;
  if (!editing || !editing.code) return;
  const name = editing.form.name || editing.code;
  if (archived && !await confirmDialog(`Archiver le type « ${name} » ?`,
    'Il ne sera plus proposé à la réception ni dans le contenu des lots, et disparaît de l\'état des stocks. Les items '
    + 'existants restent en base. Il doit d\'abord être retiré du contenu attendu des types de lots. Pour le '
    + 'désarchiver : cochez « Types archivés » au-dessus de la liste, choisissez-le puis « Désarchiver ».', 'Archiver', 'danger')) return;
  try {
    const type = await deskPatch(`item-types/${encodeURIComponent(editing.code)}/`, { archived });
    toast(archived ? 'Type archivé.' : 'Type désarchivé.');
    if (archived) itemTypes.showArchived = true; // le type reste visible et choisi
    await loadItemTypes();
    openTypeForm(itemTypes.byCode.get(type.type) || type);
    renderItemTypes();
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
  }
}

// Avant de quitter la fiche (autre type, nouveau type) : rien a perdre, ou la personne choisit. true : on peut y aller
async function leaveTypeForm() {
  const changes = typeChanges();
  if (!changes.length) return true;
  const editing = itemTypes.editing;
  const subject = editing.code ? `Le type « ${JSON.parse(editing.saved).name} »` : 'Le nouveau type d\'item';
  const problem = typeProblem();
  const choice = await askDialog({
    title: 'Modifications non enregistrées',
    text: `${subject} a des modifications pas encore enregistrées${problem ? ` (impossible de l'enregistrer : ${problem.replace(/\.$/, '').toLowerCase()})` : ''}.`,
    body: el('ul', { class: 'dt-changes' }, ...changes.slice(0, 12).map((change) => el('li', {}, change)),
      changes.length > 12 ? el('li', {}, `et ${changes.length - 12} de plus`) : ''),
    choices: [
      ...(problem ? [] : [{ label: editing.code ? 'Enregistrer' : 'Créer le type', value: 'save', cls: 'primary' }]),
      { label: 'Ne pas enregistrer', value: 'discard', cls: 'danger-text' },
    ],
  });
  if (choice === 'save') return saveType();
  if (choice === 'discard') { itemTypes.lost.value = itemTypes.lost.saved; return true; }
  return false;
}

// Ouvre la fiche d'un type (code), un nouveau type ('new'), ou rien ('') : demande d'abord pour une fiche modifiee
async function showType(code, defaults = {}) {
  const editing = itemTypes.editing;
  const same = editing && (code === 'new' ? !editing.code : editing.code === code);
  if (same && !Object.keys(defaults).length) return;
  if (!await leaveTypeForm()) {
    // adresse remise sur la fiche gardee (retour du navigateur refuse)
    deskGo(editing.code ? `item-types/${editing.code}` : 'item-types/new', { quiet: true });
    selectEditedRow();
    return;
  }
  if (code === 'new') {
    openTypeForm(null, defaults);
  } else if (code && itemTypes.byCode.has(code)) {
    const type = itemTypes.byCode.get(code);
    if (type.archived && !itemTypes.showArchived) { itemTypes.showArchived = true; renderItemTypes(); }
    openTypeForm(type);
  } else {
    itemTypes.editing = null;
  }
  deskGo(code ? `item-types/${code}` : 'item-types', { quiet: true });
  if (itemTypes.table) itemTypes.table.select(itemTypes.editing && itemTypes.editing.code ? [itemTypes.editing.code] : []);
  renderTypeFiche();
}

// ------------------------------------------------------------------------------------------------
// Liste (arbre)

// « - en mL, sans étiquette » pour un type a unites, « - 25 mL de Sérum phy » pour un de ses sous-types (comme le poste)
function unitSummary(type, underParent = false) {
  if (type.unit) return `en ${type.unit}, sans étiquette`;
  if (type.is_group) return 'type parent, sans étiquette';
  const group = type.group ? itemTypes.byCode.get(type.group) : null;
  if (group) {
    if (!group.unit) return underParent ? '' : `sous-type de ${group.name}`;
    const fills = `${type.fills || 1} ${group.unit}`;
    return underParent ? fills : `${fills} de ${group.name}`;
  }
  if (type.physical === false) return type.counted ? 'sans étiquette, compté' : 'sans étiquette';
  return '';
}

// Types des items de la pile de scans (avec leur parent)
function pileTypes() {
  const codes = new Set(deskScans.filter((entry) => entry.scan.kind === 'item' && entry.scan.type).map((entry) => entry.scan.type));
  return codes;
}

function typeRows() {
  const shown = itemTypes.list.filter((type) => itemTypes.showArchived || !type.archived);
  const shownCodes = new Set(shown.map((type) => type.type));
  const children = new Map();
  const roots = [];
  for (const type of shown) {
    if (type.group && shownCodes.has(type.group)) {
      if (!children.has(type.group)) children.set(type.group, []);
      children.get(type.group).push(type);
    } else {
      roots.push(type);
    }
  }
  const byName = (a, b) => (a.archived === b.archived ? a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }) : a.archived ? 1 : -1);
  roots.sort(byName);
  const pile = itemTypes.pileOnly ? pileTypes() : null;
  const rows = [];
  for (const root of roots) {
    const subtypes = (children.get(root.type) || []).sort(byName);
    const inPile = (type) => !pile || pile.has(type.type);
    if (pile && !inPile(root) && !subtypes.some(inPile)) continue;
    // le filtre texte du tableau lit aussi les noms du parent et des sous-types : un sous-type trouve ramene son
    // parent, un parent trouve tous ses sous-types (comme le poste)
    const family = [root, ...subtypes].map((type) => `${type.name} ${type.type}`).join(' ');
    rows.push({ type: root, depth: 0, search: family });
    for (const subtype of subtypes) {
      if (!pile || inPile(subtype)) rows.push({ type: subtype, depth: 1, search: `${subtype.name} ${subtype.type} ${root.name} ${root.type}` });
    }
  }
  return rows;
}

const yesNo = (value) => (value ? 'oui' : el('span', { class: 'dt-muted' }, 'non'));

function maintenanceText(type) {
  if (type.consumable !== false) return '';
  const parts = [];
  if (type.revision_months > 0) parts.push(`Rév. ${type.revision_months} m`);
  if (type.disinfection_months > 0) parts.push(`Dés. ${type.disinfection_months} m`);
  return parts.join(' · ');
}

const TYPE_COLUMNS = [
  { key: 'name', label: 'Type d\'item', value: (row) => `${row.type.name} ${row.search}`,
    render: (row) => el('span', { class: 'dt-type-name', style: row.depth ? 'padding-left:1.4em' : null },
      row.depth ? el('span', { class: 'dt-muted' }, '└ ') : '', row.type.name, ' ',
      el('span', { class: 'dt-muted desk-cell-sub' }, [row.type.type, row.type.archived ? ' · archivé' : '',
        unitSummary(row.type, row.depth > 0) ? ` · ${unitSummary(row.type, row.depth > 0)}` : ''].join(''))) },
  { key: 'min', label: 'Min.', align: 'right', sort: 'number', value: (row) => row.type.min_quantity,
    render: (row) => {
      const advice = itemTypes.advice && itemTypes.advice.get(row.type.type);
      return el('span', {}, String(row.type.min_quantity),
        advice && advice.status === 'low' ? el('span', { class: 'tag orange dt-tag', title: advice.summary || '' }, 'à relever') : '');
    } },
  { key: 'perissable', label: 'Périssable', value: (row) => (row.type.perissable ? 'oui' : 'non'), render: (row) => yesNo(row.type.perissable) },
  { key: 'pack', label: 'Paquet', align: 'right', sort: 'number', value: (row) => row.type.default_pack_size || 1 },
  { key: 'tear_off', label: 'À déchirer', value: (row) => (row.type.tear_off ? 'oui' : 'non'), render: (row) => yesNo(row.type.tear_off) },
  { key: 'label', label: 'Étiquette', filter: true,
    value: (row) => (LABEL_STYLES.find(([code]) => code === row.type.label_style) || LABEL_STYLES[0])[1] },
  { key: 'consumable', label: 'Consomm.', value: (row) => (row.type.consumable !== false ? 'oui' : 'non'),
    render: (row) => yesNo(row.type.consumable !== false) },
  { key: 'tasks', label: 'Tâches', align: 'right', sort: 'number', value: (row) => (row.type.tasks || []).length || '',
    render: (row) => ((row.type.tasks || []).length ? String(row.type.tasks.length) : el('span', { class: 'dt-muted' }, '-')) },
  { key: 'maintenance', label: 'Entretien', value: (row) => maintenanceText(row.type),
    render: (row) => maintenanceText(row.type) || el('span', { class: 'dt-muted' }, '-') },
];

function renderItemTypes() {
  const root = itemTypes.root;
  if (!root) return;
  const archived = el('input', { type: 'checkbox', checked: itemTypes.showArchived });
  archived.addEventListener('change', () => { itemTypes.showArchived = archived.checked; itemTypes.table.setRows(typeRows()); selectEditedRow(); });
  const pileCount = pileTypes().size;
  const pile = el('input', { type: 'checkbox', checked: itemTypes.pileOnly, disabled: !pileCount && !itemTypes.pileOnly });
  pile.addEventListener('change', () => { itemTypes.pileOnly = pile.checked; itemTypes.table.setRows(typeRows()); selectEditedRow(); });
  const bar = el('div', { class: 'desk-list-bar' },
    el('button', { type: 'button', class: 'primary', onclick: () => showType('new') }, '+ Nouveau type d\'item'),
    el('button', { type: 'button', class: 'secondary', onclick: refreshItemTypes }, icon('refresh'), 'Actualiser'),
    el('label', { class: 'dt-check' }, archived, 'Types archivés'),
    el('label', { class: 'dt-check', title: 'Seulement les types des items scannés (Derniers scans)' }, pile,
      `Pile de scans${pileCount ? ` (${nb(pileCount, 'type')})` : ''}`));
  const table = deskTable({
    columns: TYPE_COLUMNS, rows: typeRows(), rowId: (row) => row.type.type, multi: false,
    placeholder: 'Rechercher un type d\'item (nom, code)…',
    empty: itemTypes.error ? `Types d'items indisponibles : ${itemTypes.error}` : itemTypes.loaded ? 'Aucun type d\'item.' : 'Chargement…',
    rowClass: (row) => (row.type.archived ? 'archived' : ''),
    onSelect: (rows, row) => { if (row) showType(row.type.type); },
  });
  itemTypes.table = table;
  const split = deskSplit({ list: el('div', { class: 'dt-list-box' }, bar, table.node), id: 'item-types',
    empty: 'Choisissez un type pour voir et modifier sa fiche, ou « Nouveau type d\'item ».' });
  itemTypes.split = split;
  root.replaceChildren(split.node);
  selectEditedRow();
  renderTypeFiche();
}

function selectEditedRow() {
  if (itemTypes.table) itemTypes.table.select(itemTypes.editing && itemTypes.editing.code ? [itemTypes.editing.code] : []);
}

async function refreshItemTypes() {
  await loadItemTypes();
  if (itemTypes.error) toast(`Types d'items : ${itemTypes.error}`, true);
  itemTypes.advice = null;
  itemTypes.adviceAsked = false;
  itemTypes.storages = null;
  itemTypes.lost.loaded = itemTypes.lost.value !== itemTypes.lost.saved; // un message en cours de saisie reste
  // la fiche ouverte sans modification reprend le type relu
  const editing = itemTypes.editing;
  if (editing && editing.code && !typeChanges().length && itemTypes.byCode.has(editing.code)) openTypeForm(itemTypes.byCode.get(editing.code));
  if (editing && editing.code) loadMinAdvice();
  renderItemTypes();
}

// ------------------------------------------------------------------------------------------------
// Fiche

// Petit « ? » avec l'aide du poste (info-bulle)
const help = (text) => el('span', { class: 'dt-help', title: text, tabindex: '0', 'aria-label': text }, '?');

// Mise en page de la fiche : chaque champ est une ligne de deux colonnes alignees, libelle a gauche (avec son « ? »),
// champ a droite ; une case a cocher et une note sont dans la colonne des champs ; dt-sub decale ce qui depend du
// champ du dessus (sous la colonne des champs, avec un filet)
let fieldSeq = 0;
function dtRow(label, control, { hint = '', cls = '', id = '' } = {}) {
  return el('div', { class: `dt-row ${cls}`.trim() },
    el('div', { class: 'dt-label' }, label ? el('label', { for: id || null }, label) : '',
      hint ? help(hint) : el('span', { class: 'dt-help-slot' })),
    el('div', { class: 'dt-control' }, ...[].concat(control)));
}
const dtNote = (node) => el('div', { class: 'dt-row dt-row-note' }, el('div', { class: 'dt-label' }), el('div', { class: 'dt-control' }, node));
const dtSub = (...rows) => el('div', { class: 'dt-sub' }, ...rows);

// Champs : chacun met a jour le formulaire ; `again` : la fiche se redessine (champs qui en montrent ou cachent d'autres)
function check(label, key, { again = true, disabled = false, hint = '' } = {}) {
  const f = itemTypes.editing.form;
  const input = el('input', { type: 'checkbox', checked: !!f[key], disabled, 'data-key': key });
  input.addEventListener('change', () => { f[key] = input.checked; if (again) renderTypeFiche(); else renderTypeChecks(); });
  return el('div', { class: 'dt-row dt-row-check' + (disabled ? ' off' : '') }, el('div', { class: 'dt-label' }),
    el('div', { class: 'dt-control' }, el('label', { class: 'dt-check' }, input, el('span', {}, label)), hint ? help(hint) : ''));
}

function numberField(label, key, { min = 0, max = 100000, step = 1, disabled = false, hint = '', float = false,
  again = false, after = '' } = {}) {
  const f = itemTypes.editing.form;
  const id = `dt-f${++fieldSeq}`;
  const input = el('input', { id, type: 'number', min: String(min), max: String(max), step: String(step), value: String(f[key]),
    disabled, class: 'dt-input dt-num', 'data-key': key });
  const read = () => {
    const value = float ? Number(String(input.value).replace(',', '.')) || 0 : clampInt(input.value, min, max);
    f[key] = Math.min(max, Math.max(min, value));
  };
  // again : la fiche se redessine quand la valeur passe de 0 a plus (ou l'inverse), qui montre ou cache des champs
  input.addEventListener('input', () => {
    const before = f[key] > 0;
    read();
    if (again && before !== f[key] > 0) renderTypeFiche(); else renderTypeChecks();
  });
  input.addEventListener('change', () => { read(); input.value = String(f[key]); renderTypeChecks(); });
  return dtRow(label, [input, after], { hint, id, cls: disabled ? 'off' : '' });
}

function textField(label, key, { maxlength = 64, placeholder = '', disabled = false, hint = '', size = '', area = false,
  rows = 3, again = false, mono = false } = {}) {
  const f = itemTypes.editing.form;
  const id = `dt-f${++fieldSeq}`;
  const input = area
    ? el('textarea', { id, rows: String(rows), maxlength: String(maxlength), placeholder, disabled, class: 'dt-input dt-area', 'data-key': key }, f[key])
    : el('input', { id, type: 'text', maxlength: String(maxlength), placeholder, value: f[key], disabled,
      class: `dt-input ${size ? `dt-${size}` : 'dt-text'}${mono ? ' dt-mono' : ''}`, spellcheck: 'false', autocomplete: 'off', 'data-key': key });
  input.addEventListener('input', () => { f[key] = input.value; if (again) renderTypeFiche(); else renderTypeChecks(); });
  return dtRow(label, input, { hint, id, cls: (area ? 'dt-row-area' : '') + (disabled ? ' off' : '') });
}

function selectField(label, key, options, { disabled = false, hint = '', empty = null, again = true } = {}) {
  const f = itemTypes.editing.form;
  const id = `dt-f${++fieldSeq}`;
  const select = el('select', { id, disabled, class: 'dt-input dt-select', 'data-key': key },
    empty !== null ? el('option', { value: '' }, empty) : '',
    ...options.map(([value, text]) => el('option', { value }, text)));
  select.value = f[key] || '';
  if (select.value !== (f[key] || '') && f[key]) {
    // valeur gardee absente de la liste (type parent archive...) : montree telle quelle
    select.append(el('option', { value: f[key] }, f[key]));
    select.value = f[key];
  }
  select.addEventListener('change', () => { f[key] = select.value; if (again) renderTypeFiche(); else renderTypeChecks(); });
  return dtRow(label, select, { hint, id, cls: disabled ? 'off' : '' });
}

const dtSection = (title, ...children) => el('section', { class: 'dt-section' }, el('h3', {}, title), ...children);

function renderTypeFiche() {
  const split = itemTypes.split;
  if (!split) return;
  const editing = itemTypes.editing;
  if (!editing) { split.clearFiche(); itemTypes.shownKey = null; return; }
  // meme fiche redessinee (case cochee...) : on garde la position et le champ actif
  const pane = split.node.querySelector('.desk-fiche');
  const key = `${editing.code}|${editing.saved}`;
  const again = itemTypes.shownKey === key;
  const scroll = again && pane ? pane.scrollTop : 0;
  const active = again && pane && pane.contains(document.activeElement) ? document.activeElement : null;
  let caret = null;
  try { caret = active && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null; } catch (e) { /* champ sans curseur */ }
  const focusKey = active ? active.dataset.key : '';
  itemTypes.shownKey = key;
  const f = editing.form;
  const creating = !editing.code;
  const type = creating ? null : itemTypes.byCode.get(editing.code);

  // --- identite
  const code = el('input', { type: 'text', maxlength: String(TYPE_CODE_LENGTH), value: f.code, disabled: !creating,
    id: 'dt-code', spellcheck: 'false', autocomplete: 'off', class: 'dt-input dt-code dt-mono', 'data-key': 'code' });
  code.addEventListener('input', () => { f.code = code.value.trim(); renderTypeChecks(); });
  const identity = dtSection('Type d\'item',
    dtRow(`Code (${TYPE_CODE_LENGTH} caractères)`, code, { id: 'dt-code',
      hint: 'Début de l\'identifiant de chaque item, ex : serphy pour du sérum phy. Non modifiable ensuite.' }),
    dtNote(el('p', { class: 'dt-error', 'data-check': 'code' })),
    textField('Nom', 'name', { maxlength: 64 }),
    dtNote(el('p', { class: 'dt-error', 'data-check': 'name' })),
    textField('Description', 'description', { area: true, maxlength: 2000, rows: 2 }));

  // --- sans etiquette, compte
  const noLabel = [check('Item sans étiquette (gobelets, sucres…)', 'no_label', {
    hint: 'Pour ce qu\'on ne va pas étiqueter un par un (ex : 5 gobelets, 15 sucres) ou une simple vérification (ex : '
      + '« Piles de la lampe vérifiées ») : pas d\'étiquette, pas de stock, pas de péremption. Dans un lot, la vérif '
      + 'affiche une case à cocher : on compte à la main, puis on coche. Non coché, il manque jusqu\'à la vérif suivante. '
      + 'Un type qui a déjà des étiquettes ne peut pas le devenir.' })];
  if (f.no_label) {
    const counted = [check('Item compté (« Combien de … ? »)', 'counted', {
      hint: 'Sucres, gobelets, piles : pas d\'étiquette par item, mais une étiquette de comptage « Combien de … ? » dans le '
        + 'lot. À la vérif, elle ouvre un compteur (dernier compte proposé, minimum affiché) ; le lot est complet avec au '
        + 'moins le minimum. Le stock est compté à la main de temps en temps (tâche « Compter les … » de la Gestion de la '
        + 'TECH, étiquette de comptage du stock), estimé entre deux comptes.' })];
    if (f.counted) {
      if (!itemTypes.storages) loadStorages();
      counted.push(selectField('Rangé au stock dans', 'count_storage',
        (itemTypes.storages || []).map((place) => [place.id, place.label]), { empty: 'Stock (sans rangement)', again: false,
          hint: 'Rangement du stock où il est rangé : son étiquette de comptage du stock y est collée, et s\'imprime aussi '
            + 'depuis la fiche du rangement. Le compte reste celui de tout le stock.' }));
      if (type) {
        counted.push(dtNote(el('p', { class: 'hint' }, type.stock_counted_at
          ? `Stock compté : ${type.stock_count}, ${fmtDateTime(type.stock_counted_at, { on: true })}.`
          : 'Stock jamais compté.',
        ' ',
        el('button', { type: 'button', class: 'text-link', style: 'padding: 0', onclick: () => deskGo(`stock/compter/${type.type}`) }, 'Compter le stock…'),
        ' · ',
        el('button', { type: 'button', class: 'text-link', style: 'padding: 0', onclick: () => deskGo(`reception/type/${type.type}`) }, 'Reçus au stock…'),
        ' · ',
        el('button', { type: 'button', class: 'text-link', style: 'padding: 0', title: 'À coller là où ce type est rangé au stock : la scanner (gestion, admin) ouvre le compte du stock. Imprimée au poste.',
          onclick: () => deskPrint.send({ kind: 'count', types: [type.type] }).catch((e) => toast(e.message, true)) }, 'Étiquette de comptage du stock'))));
      }
    }
    noLabel.push(dtSub(...counted));
  }

  // --- type parent, sous-type de
  const family = [];
  family.push(check('Type parent (rempli par ses sous-types, sans étiquette)', 'parent', { disabled: f.no_label,
    hint: 'Ce type ne s\'imprime pas et n\'a pas d\'items : ce sont ses sous-types qu\'on réceptionne et qu\'on scanne, et '
      + 'dans un lot n\'importe lequel d\'entre eux le remplit. Sans unité, chaque item d\'un sous-type compte pour 1, ex : '
      + '« Bandes » rempli par « Bandes L » et « Bandes S ». Avec une unité, pour une attente en quantité des '
      + 'recommandations, ex : « 200 mL de sérum phy » rempli par des sachets de 25 mL ou des flacons de 50 mL. Ajoutez '
      + 'aussi un sous-type dans le lot pour en exiger un minimum compris dedans (« 4 bandes, dont 1 L »).' }));
  if (f.parent && !f.no_label) {
    const subtypes = creating ? [] : itemTypes.list.filter((row) => row.group === editing.code && !row.archived)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    const inner = [textField('Unité (facultative)', 'unit', { maxlength: 16, size: 'short', again: true,
      hint: 'Vide : chaque item d\'un sous-type compte pour 1 (bandes L ou S). Une unité (mL) : chaque sous-type en remplit '
        + 'un nombre (flacon de 50 mL).' })];
    if (subtypes.length) {
      inner.push(selectField('Sous-type par défaut', 'default_subtype', subtypes.map((row) => [row.type, row.name]),
        { empty: 'Aucun (celui qui en remplit le plus)', again: false,
          hint: 'Proposé pour compléter un lot (« il manque 50 mL : 2 sachets ») et pour la commande quand le stock passe '
            + 'sous le minimum.' }));
      inner.push(dtNote(el('p', { class: 'hint' }, 'Sous-types : ', ...subtypes.flatMap((row, i) => [i ? ', ' : '',
        el('a', { href: `#item-types/${row.type}` }, row.name),
        f.unit.trim() ? ` (${row.fills || 1} ${f.unit.trim()})` : '']))));
    } else if (!creating) {
      inner.push(dtNote(el('p', { class: 'hint' }, 'Aucun sous-type : ajoutez-en un ci-dessous, ou choisissez ce type comme « Sous-type de » sur ses conditionnements.')));
    }
    if (!creating) {
      inner.push(dtNote(el('button', { type: 'button', class: 'secondary', disabled: editing.archived,
        onclick: () => showType('new', { group: editing.code, perissable: f.perissable }) }, '+ Nouveau sous-type')));
    }
    family.push(dtSub(...inner));
  } else if (!f.no_label) {
    const groups = itemTypes.list.filter((row) => (row.is_group || row.unit) && !row.archived && row.type !== editing.code)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
    if (groups.length || f.group) {
      family.push(selectField('Sous-type de', 'group', groups.map((row) => [row.type, row.name]), { empty: 'Aucun' }));
      const group = itemTypes.byCode.get(f.group);
      if (group && group.unit) {
        family.push(dtSub(numberField(`Remplit (${group.unit})`, 'fills', { min: 1, max: 1000000,
          hint: 'Unités qu\'un item de ce type remplit dans les attentes de son type à unités, ex : 25 pour un sachet de 5 '
            + 'dosettes de 5 mL, 50 pour un flacon de 50 mL. Il s\'imprime et se réceptionne comme un type ordinaire.' })));
      }
    }
  }

  // --- stock
  const noStock = f.no_label && !f.counted;
  const minInUnit = f.parent && !f.no_label && f.unit.trim();
  const advice = !creating && itemTypes.advice ? itemTypes.advice.get(editing.code) : null;
  const stock = [numberField(minInUnit ? `Quantité minimale en stock (${f.unit.trim()})` : 'Quantité minimale en stock', 'min',
    { disabled: noStock, after: advice && advice.status !== 'none' ? el('span', { class: 'dt-advice' },
      `recommandé : ${advice.recommended}${advice.unit ? ' ' + advice.unit : ''}`,
      advice.recommended !== f.min ? el('button', { type: 'button', class: 'text-link',
        onclick: () => { f.min = advice.recommended; renderTypeFiche(); } }, 'Utiliser') : '',
      help(`${advice.summary || ''}\nDétail : Stock > Minimums.`)) : '' }),
  numberField('Items par paquet (réception)', 'pack', { min: 1, disabled: noStock || (f.parent && !f.no_label),
    hint: f.no_label && f.counted ? 'Commande d\'un item compté : la quantité recommandée est arrondie au paquet, et la '
      + 'réception ajoute au stock estimé le nombre d\'items reçus.' : '' })];

  // --- etiquette
  const plain = f.no_label || (f.parent && !f.no_label);
  const label = [
    check('Périssable (date de péremption obligatoire)', 'perissable', { disabled: plain, again: false }),
    selectField('Étiquette', 'label_style', LABEL_STYLES, { disabled: plain, again: false,
      hint: 'QR code : contient l\'URL de l\'item, l\'appareil photo d\'un téléphone ouvre sa fiche web.\nQR code réduit : petit '
        + 'QR de l\'identifiant seul, moins déformé sur un objet rond.\nCode-barres : identifiant seul, pour les objets ronds '
        + '(flacon, tube) : collez-le avec les barres qui font le tour de l\'objet.\nPlanche : plusieurs petits items sur une '
        + 'même étiquette qui se découpe (ex : 5 dosettes de sérum phy), chacun avec le petit QR de son identifiant.\n\n'
        + 'Chaque style a sa version liste de tâches et à déchirer (modèles « Item - ... » des Réglages du poste).' }),
    check('Étiquette à déchirer avant utilisation', 'tear_off', { disabled: plain, again: false,
      hint: 'Pour un ensemble étiqueté une seule fois (ex : sachet de plusieurs sérums phy). L\'étiquette porte « Déchirer '
        + 'avant utilisation » : on l\'arrache dès qu\'on entame l\'ensemble. À la vérif suivante, l\'étiquette manquante '
        + 'compte l\'ensemble comme utilisé tout de suite : il faut remettre un ensemble complet.' }),
    check('Non consommable (matériel réutilisable)', 'non_consumable', { disabled: plain,
      hint: 'Ex : lecteur de glycémie, oxymètre. S\'il manque à la vérif d\'un lot, il a été retiré du lot : il passe « hors '
        + 'lot » au lieu d\'être compté comme utilisé ou perdu, et rejoint le stock quand il y est scanné ou remis en stock à '
        + 'la main. Sorti du stock sans lot, il reste « sorti » jusqu\'à son retour. Dans un rangement du stock, il manque '
        + 'comme les autres items.' }),
  ];

  // --- jauge, objet perdu, web, depart
  const other = [...gaugeFields(f), ...lostObjectFields(f),
    check('Masqué des recherches du web', 'web_search_hidden', { again: false,
      hint: 'Ex : sérum phy (mL), qu\'on ne choisit jamais à la main. Le type n\'est plus proposé par les barres de recherche '
        + 'du web (départ, réassort noté, étiquettes demandées). Il reste partout ailleurs.' }),
    selectField('Au départ', 'depart_show', DEPART_SHOWS, { again: false,
      hint: 'Écran d\'un départ en poste (web et poste) : « Mis en avant » en bouton (ex : couverture de survie, talkie), '
        + '« Normal » dans la recherche, « Masqué » jamais proposé (un scan le prend quand même).' })];

  // --- taches, entretien
  const tracked = f.non_consumable && !f.no_label;
  const tasks = [textField('Tâches à la vérif (une par ligne)', 'tasks', { area: true, maxlength: 5000, rows: 3,
    disabled: f.parent && !f.no_label,
    hint: 'Ex : DAE « Voyant vert allumé », « Électrodes dans leur date ». Les items de ce type ont une étiquette de tâches : '
      + 'la scanner pendant une vérif ouvre la liste à cocher, et l\'item n\'est compté qu\'une fois toutes ses tâches '
      + 'cochées. Vide : item ordinaire.' }),
  dtNote(el('p', { class: 'dt-error', 'data-check': 'tasks' })),
  numberField('Révision tous les (mois)', 'revision_months', { max: 120, disabled: !tracked, again: true,
    hint: 'Matériel non consommable seulement. Ex : aspirateur de mucosités révisé tous les 3 mois. 0 : pas de révision. À la '
      + 'révision (bouton « Réviser » de l\'item scanné), la prochaine date vaut la date de la révision + ce nombre de mois.' })];
  if (tracked && f.revision_months > 0) {
    tasks.push(dtSub(
      check('Utilisable même si la révision est en retard', 'revision_usable', { again: false,
        hint: 'Coché : en retard, l\'item reste dans son lot avec un avertissement. Décoché : il compte comme à remplacer, '
          + 'comme un périmé, jusqu\'à sa révision.' }),
      textField('Tâches de la révision (une par ligne)', 'revision_tasks', { area: true, maxlength: 5000, rows: 3 })));
  }
  tasks.push(numberField('Désinfection tous les (mois)', 'disinfection_months', { max: 120, disabled: !tracked, again: true,
    hint: 'Ex : BAVU ou attelles désinfectés tous les mois. 0 : pas de désinfection. Suivie à part de la révision, avec sa '
      + 'propre date, ses tâches et le bouton « Désinfecter ».' }));
  if (tracked && f.disinfection_months > 0) {
    tasks.push(dtSub(
      check('Utilisable même si la désinfection est en retard', 'disinfection_usable', { again: false }),
      textField('Tâches de la désinfection (une par ligne)', 'disinfection_tasks', { area: true, maxlength: 5000, rows: 3 })));
  }

  // --- en-tete et boutons
  const save = el('button', { type: 'button', class: 'primary', 'data-check': 'save', onclick: saveType },
    creating ? 'Créer le type' : 'Enregistrer');
  const buttons = [save];
  if (!creating) {
    buttons.push(el('button', { type: 'button', class: editing.archived ? 'secondary' : 'danger-text',
      onclick: () => archiveType(!editing.archived) }, editing.archived ? 'Désarchiver' : 'Archiver…'));
  }
  const title = creating ? (f.group ? `Nouveau sous-type de ${(itemTypes.byCode.get(f.group) || {}).name || f.group}` : 'Nouveau type d\'item')
    : f.name || editing.code;
  const subtitle = creating ? 'Pas encore créé.'
    : [editing.code, editing.archived ? 'archivé' : '', type ? unitSummary(type) : ''].filter(Boolean).join(' · ');
  split.showFiche(
    deskFicheHead(title, subtitle, ...buttons),
    editing.archived ? el('div', { class: 'desk-alert warn' }, 'Type archivé : plus proposé à la réception ni dans le contenu des lots. Ses items restent en base.') : '',
    el('div', { class: 'dt-form' },
      identity,
      dtSection('Sans étiquette, sous-types', ...noLabel, ...family),
      dtSection('Stock', ...stock),
      dtSection('Étiquette et usage', ...label),
      dtSection('Jauge, objet perdu, web', ...other),
      dtSection('Tâches et entretien', ...tasks)),
    el('div', { class: 'dt-foot' },
      el('div', { class: 'dt-unsaved' }, el('p', { 'data-check': 'unsaved' }), el('p', { class: 'dt-error', 'data-check': 'problem' })),
      el('button', { type: 'button', class: 'primary', 'data-check': 'save', onclick: saveType }, creating ? 'Créer le type' : 'Enregistrer'),
      el('button', { type: 'button', class: 'secondary', onclick: () => showType('new') }, '+ Nouveau type')));
  renderTypeChecks();
  if (pane && again) {
    pane.scrollTop = scroll;
    const target = focusKey ? pane.querySelector(`[data-key="${CSS.escape(focusKey)}"]`) : null;
    if (target) {
      target.focus({ preventScroll: true });
      try { if (caret) target.setSelectionRange(caret[0], caret[1]); } catch (e) { /* champ sans curseur */ }
    }
  }
}

// Avertissements et bouton d'enregistrement, mis a jour a chaque frappe (sans redessiner la fiche)
function renderTypeChecks() {
  const editing = itemTypes.editing;
  const fiche = itemTypes.split && itemTypes.split.node.querySelector('.desk-fiche');
  if (!editing || !fiche) return;
  const f = editing.form;
  const set = (key, text) => fiche.querySelectorAll(`[data-check="${key}"]`).forEach((node) => { node.textContent = text; });
  const taken = !editing.code && f.code ? itemTypes.byCode.get(f.code) : null;
  set('code', taken ? `Le code ${f.code} est déjà celui de « ${taken.name} ».` : '');
  const other = nameTakenBy(f.name, editing.code);
  set('name', other ? `Le type d'item ${other.type} porte déjà ce nom${other.archived ? ' (archivé)' : ''}.` : '');
  set('tasks', f.tear_off && !f.no_label && !f.parent && taskLines(f.tasks).length
    ? 'Une étiquette à déchirer ne peut pas avoir de tâches : décochez-la ou videz les tâches.' : '');
  const changes = typeChanges();
  const problem = typeProblem();
  set('unsaved', changes.length ? `Pas encore enregistré (${nb(changes.length, 'modification')})` : '');
  fiche.querySelectorAll('[data-check="unsaved"]').forEach((node) => { node.title = changes.join('\n'); });
  set('problem', changes.length && problem ? problem : '');
  fiche.querySelectorAll('[data-check="save"]').forEach((button) => {
    button.disabled = !!problem || itemTypes.saving || (!!editing.code && !changes.length);
  });
  fiche.querySelectorAll('[data-check="lost-state"]').forEach((node) => {
    const length = textLength(itemTypes.lost.value);
    node.textContent = length > LOST_MESSAGE_MAX ? `${LOST_MESSAGE_MAX} caractères au plus.`
      : lostMessageDirty() ? 'Message pas encore enregistré (il s\'enregistre avec le type).' : '';
  });
  set('gauge-full', gaugeFullText(f));
  if (f.gauge && !f.no_label && !f.parent) drawGaugePreview();
}

// Jauge de pression (bouteille d'O2) : zones depuis 0, graduations, angles, volume, apercu du cadran
function gaugeFields(f) {
  const off = f.no_label || f.parent;
  const fields = [check('Jauge de pression (bouteille d\'O2)', 'gauge', { disabled: off,
    hint: 'À la vérif, scanner un item de ce type ouvre une jauge vert / jaune / rouge : le secouriste y place le curseur '
      + 'comme l\'aiguille du manomètre de la bouteille, puis valide. Dans le rouge, la bouteille est à remplacer ; dans le '
      + 'jaune aussi, sauf si la règle du type de lot l\'accepte (ex : VPS, au moins 1 bouteille dans le vert).' })];
  if (!f.gauge || off) return fields;
  const zones = el('div', { class: 'dt-zones' });
  let from = 0;
  f.gauge_zones.forEach((zone, index) => {
    const color = el('select', { class: 'dt-input', 'data-key': `zone-color-${index}` }, ...GAUGE_ZONE_COLORS.map(([value, text]) => el('option', { value }, text)));
    color.value = zone.color;
    color.addEventListener('change', () => { zone.color = color.value; renderTypeFiche(); });
    const to = el('input', { type: 'number', min: '1', max: '1000', step: '5', value: String(zone.to), class: 'dt-input dt-tiny',
      'data-key': `zone-to-${index}` });
    // « de X à » de la zone suivante, erreurs : la fiche se redessine (le champ garde la main)
    to.addEventListener('input', () => { zone.to = clampInt(to.value, 1, 1000); renderTypeFiche(); });
    const start = from;
    zones.append(el('div', { class: 'dt-zone' }, el('span', { class: 'dt-swatch', style: `background:${GAUGE_COLORS[zone.color] || '#2e9d46'}` }),
      color, el('span', { class: 'dt-nowrap' }, `de ${start} à`, to, 'bar'),
      f.gauge_zones.length > 1 ? el('button', { type: 'button', class: 'text-link', onclick: () => { f.gauge_zones.splice(index, 1); renderTypeFiche(); } }, 'Retirer') : '',
      zone.to <= start ? el('span', { class: 'dt-error' }, ` Cette zone doit finir après ${start} bar.`) : ''));
    from = zone.to;
  });
  const max = gaugeMaxOf(f.gauge_zones);
  if (f.gauge_zones.length < 8) {
    zones.append(el('button', { type: 'button', class: 'text-link',
      onclick: () => { f.gauge_zones.push({ to: Math.min(1000, max + 50), color: 'white' }); renderTypeFiche(); } }, 'Ajouter une zone'));
  }
  zones.append(el('span', { class: 'hint' }, ` Maximum du cadran : ${max} bar`));
  const m3 = el('input', { type: 'number', min: '0', step: '0.1', value: String(f.gauge_m3 || ''), class: 'dt-input dt-tiny', placeholder: 'm³',
    'data-key': 'gauge_m3' });
  m3.addEventListener('input', () => { f.gauge_m3 = Number(String(m3.value).replace(',', '.')) || 0; });
  const fill = el('input', { type: 'number', min: '1', max: '1000', step: '10', value: String(f.gauge_fill), class: 'dt-input dt-tiny',
    'data-key': 'gauge_fill' });
  fill.addEventListener('input', () => { f.gauge_fill = clampInt(fill.value, 1, 1000); renderTypeChecks(); });
  const full = gaugeFullText(f);
  fields.push(dtSub(el('div', { class: 'dt-gauge' },
    el('div', { class: 'dt-gauge-fields' },
      dtRow('Zones du cadran, depuis 0', zones, { cls: 'dt-row-top',
        hint: 'Dans l\'ordre du cadran de la bouteille, chaque zone finit à une pression (bar) ; la dernière finit au maximum '
          + 'du cadran. Le blanc compte comme le vert, l\'orange comme le jaune. Rouge : à remplacer ; jaune : à remplacer '
          + 'sauf si la règle du type de lot l\'accepte.' }),
      textField('Graduations affichées (bar)', 'gauge_ticks', { maxlength: 120, placeholder: 'Ex : 0 50 100 200 315',
        hint: 'Les nombres écrits sur le cadran de la bouteille, séparés par des espaces. Vide : une graduation tous les 50 bar environ.' }),
      numberField('Angle du 0 (degrés)', 'gauge_start', { max: 359, step: 5,
        hint: 'Angles comme sur une horloge : 0 en haut, 90 à droite, 180 en bas, 270 à gauche. L\'aiguille va du 0 au maximum '
          + 'dans le sens des aiguilles d\'une montre. Réglez-les pour que l\'aperçu ressemble au manomètre de la bouteille.' }),
      numberField('Angle du maximum (degrés)', 'gauge_end', { max: 359, step: 5 }),
      numberField('Volume de la bouteille (L)', 'gauge_volume', { max: 100, step: 0.5, float: true,
        hint: 'Volume en eau inscrit sur la bouteille (ex : 5 L). O2 restant ≈ pression × volume, d\'où l\'autonomie à chaque '
          + 'débit sur la fiche de l\'item. 0 : inconnu.' }),
      dtRow('ou contenance', [el('span', { class: 'dt-inline' }, el('span', { class: 'dt-nowrap' }, m3, 'm³ à', fill, 'bar'),
        el('button', { type: 'button', class: 'secondary', onclick: () => {
          if (f.gauge_m3 > 0 && f.gauge_fill > 0) { f.gauge_volume = Math.round(f.gauge_m3 * 1000 / f.gauge_fill * 10) / 10; renderTypeFiche(); }
        } }, 'Calculer le volume'))], {
        hint: 'Si la bouteille indique sa contenance en m³ d\'O2 (ex : 1 m³ à 200 bar), le volume en eau vaut contenance × 1000 '
          + '/ pression de remplissage (1 m³ à 200 bar : 5 L).' }),
      dtNote(el('p', { class: 'hint', 'data-check': 'gauge-full' }, full))),
    el('div', { class: 'dt-gauge-preview', 'data-gauge-preview': '1', 'aria-label': 'Aperçu du cadran' }))));
  return fields;
}

const gaugeFullText = (f) => (f.gauge_volume > 0 ? `Pleine à ${f.gauge_fill} bar : ${(f.gauge_volume * f.gauge_fill / 1000)
  .toLocaleString('fr-FR', { maximumFractionDigits: 2 })} m³ (${Math.round(f.gauge_volume * f.gauge_fill)} L) d'O2.` : '');

// Apercu du cadran (gaugeSvg de web/app/gauge-dial.js, le dessin du telephone)
function drawGaugePreview() {
  const box = itemTypes.split && itemTypes.split.node.querySelector('[data-gauge-preview]');
  const f = itemTypes.editing && itemTypes.editing.form;
  if (!box || !f) return;
  if (!gaugeZonesValid(f.gauge_zones)) { box.replaceChildren(el('p', { class: 'hint' }, 'Aperçu quand les zones se suivent.')); return; }
  const max = gaugeMaxOf(f.gauge_zones);
  box.innerHTML = gaugeSvg({ gauge_max: max, gauge_zones: f.gauge_zones, gauge_ticks: formTicks(f.gauge_ticks).filter((tick) => tick <= max),
    gauge_start_angle: f.gauge_start, gauge_end_angle: f.gauge_end });
}

// Message objet perdu : commun a tous les types coches, enregistre avec le type (ou seul)
function lostObjectFields(f) {
  const fields = [check('Message objet perdu sur sa fiche', 'lost_object', { disabled: f.no_label,
    hint: 'Ex : ordinateur, tablette. Scanner l\'étiquette d\'un objet de ce type (appareil photo d\'un téléphone) ouvre une '
      + 'fiche avec le message « objet perdu » ci-dessous, pour la personne qui l\'a trouvé : pas d\'état vert, pas de lot, '
      + 'pas d\'informations sur les vérifs. Le message est le même pour tous les objets.' })];
  if (!f.lost_object || f.no_label) return fields;
  const lost = itemTypes.lost;
  if (!lost.loaded) loadLostMessage();
  const area = el('textarea', { id: 'dt-lost', rows: '4', disabled: !lost.loaded, placeholder: lost.loaded ? '' : 'Chargement…',
    class: 'dt-input dt-area', 'data-key': 'lost_message' }, lost.value);
  area.addEventListener('input', () => { lost.value = area.value; renderTypeChecks(); });
  fields.push(dtSub(
    dtRow('Message (commun à tous les objets)', area, { id: 'dt-lost', cls: 'dt-row-top' }),
    dtNote(el('p', { class: 'dt-warn', 'data-check': 'lost-state' }))));
  return fields;
}

// ------------------------------------------------------------------------------------------------
// Ecran

deskScreen('item-types', {
  render(root, rest) {
    itemTypes.root = root;
    itemTypes.table = null;
    itemTypes.split = null;
    itemTypes.shownKey = null;
    renderItemTypes();
    // fiche de l'adresse ; sans fiche dans l'adresse, la fiche gardee (modifiee avant de changer d'ecran) reste ouverte
    const open = () => {
      const editing = itemTypes.editing;
      if (rest) showType(rest);
      else if (editing) deskGo(editing.code ? `item-types/${editing.code}` : 'item-types/new', { replace: true, quiet: true });
    };
    if (itemTypes.loaded) open();
    loadItemTypes().then(() => {
      if (itemTypes.root !== root || !root.isConnected) return;
      if (itemTypes.error) toast(`Types d'items : ${itemTypes.error}`, true);
      // fiche ouverte sans modification : reprend le type relu
      const editing = itemTypes.editing;
      if (editing && editing.code && !typeChanges().length && itemTypes.byCode.has(editing.code)) openTypeForm(itemTypes.byCode.get(editing.code));
      renderItemTypes();
      open();
    });
  },
  update(rest) {
    if (!itemTypes.loaded || !itemTypes.root || !itemTypes.root.isConnected) return false;
    showType(rest);
    return true;
  },
  // item scanne : la fiche de son type (comme le dernier scan au poste)
  scan(scan) {
    if (scan.kind !== 'item' || !itemTypes.byCode.has(scan.type)) return false;
    showType(scan.type);
    if (itemTypes.pileOnly && itemTypes.table) itemTypes.table.setRows(typeRows());
    return true;
  },
  escape() {
    if (!itemTypes.editing) return false;
    showType('');
    return true;
  },
});

// Ctrl+S : enregistrer la fiche ouverte
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return;
  const screen = deskCurrentScreen();
  if (!screen || screen.id !== 'item-types' || !itemTypes.editing || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  saveType();
});

// Fermer l'onglet avec une fiche modifiee : le navigateur demande
window.addEventListener('beforeunload', (event) => {
  if (typeChanges().length) { event.preventDefault(); event.returnValue = ''; }
});

// « Aller à... » (Ctrl+K) : les types d'items
deskGotoSources.push((query) => (query && itemTypes.loaded ? itemTypes.list.map((type) => ({
  label: `🏷 ${type.name}`, hint: `type d'item ${type.type}${type.archived ? ', archivé' : ''}`,
  run: () => deskGo(`item-types/${type.type}`),
})) : []));
