/* QRProtec - bureau : ecran Administration (F12, admins), la partie du poste qui ne depend pas de la machine
 * (app/src/ui/windows/settings_window.cpp : « Règles du serveur (tous les fronts) » et « Notifications » ; Administration
 * > Documentation, doc_window.cpp).
 *
 * Trois onglets, chacun son adresse :
 *   #admin                Règles du serveur (GET/PATCH server-settings/) : chaque case ou nombre s'enregistre tout de
 *                         suite, comme au poste. Action sensible : la passkey est redemandee si elle date de plus de
 *                         15 min (desk_sensitive du serveur, deskPatch s'en charge).
 *   #admin/notifications  Notifications (GET/PATCH notifications/) : delai de l'alerte d'expiration.
 *   #admin/doc[/<page>]   Documentation (web/bureau/docs.js) : docs/ du serveur, page[:ancre].
 * Les reglages propres a une machine (serveur, imprimante, douchette, disposition des fenetres, mises a jour) restent
 * au poste : ils ne regardent pas les autres ordinateurs.
 */
'use strict';

const ADMIN_TABS = [['', 'Règles du serveur'], ['notifications', 'Notifications'], ['doc', 'Documentation']];
// volume de la douchette (app/src/inateck/scanner_settings.cpp, reglage 1001)
const ADMIN_SCANNER_VOLUMES = [[0, 'Muet'], [2, 'Faible'], [4, 'Moyen'], [8, 'Fort']];

const adminView = { tab: '', rest: '', root: null, rules: null, notifications: null, error: '', busy: false };

const adminIsAdmin = () => !!(state.user && state.user.role === 'admin');

function parseAdminRest(rest) {
  const [first, ...more] = String(rest || '').split('/');
  const tab = ADMIN_TABS.some(([id]) => id && id === first) ? first : '';
  return { tab, more: tab ? more.join('/') : '' };
}

function renderAdminScreen() {
  const root = adminView.root;
  if (!root) return;
  if (!adminIsAdmin()) {
    root.replaceChildren(el('div', { class: 'desk-page' }, el('p', { class: 'desk-alert warn' },
      'Réservé aux administrateurs : les règles du serveur, les notifications et la documentation se règlent en admin. '
      + 'Les impressions et consommables sont dans l\'écran Impression.')));
    return;
  }
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Administration' },
    ...ADMIN_TABS.map(([id, label]) => el('button', { type: 'button', role: 'tab', class: id === adminView.tab ? 'active' : '',
      'aria-selected': String(id === adminView.tab), onclick: () => { if (id !== adminView.tab) deskGo(id ? `admin/${id}` : 'admin'); } }, label)));
  const body = el('div', { class: 'desk-ad-body' });
  root.replaceChildren(el('div', { class: 'desk-ad' }, tabs, body));
  if (adminView.tab === 'doc') deskDocs.render(body, adminView.rest);
  else if (adminView.tab === 'notifications') body.append(adminNotificationsPage());
  else body.append(adminRulesPage());
}

// ------------------------------------------------------------------------------------------------
// Lecture et enregistrement

async function loadAdminRules() {
  try {
    adminView.rules = await deskApi('server-settings/');
    adminView.error = '';
  } catch (e) {
    adminView.error = e.message;
  }
}

async function loadAdminNotifications() {
  try {
    adminView.notifications = await deskApi('notifications/');
    adminView.error = '';
  } catch (e) {
    adminView.error = e.message;
  }
}

// Une regle modifiee : PATCH tout de suite (comme le poste), message de confirmation, ecran redessine avec la reponse
async function patchRule(body, message) {
  if (adminView.busy) return;
  adminView.busy = true;
  try {
    adminView.rules = await deskPatch('server-settings/', body);
    if (message) toast(typeof message === 'function' ? message(adminView.rules) : message);
  } catch (e) {
    toast(`Règles du serveur : ${e.message}`, true);
  }
  adminView.busy = false;
  if (adminView.tab === '') renderAdminScreen();
}

// ------------------------------------------------------------------------------------------------
// Champs (libelle | champ, comme les fiches du bureau)

const adHelp = (text) => (text ? el('p', { class: 'dl-help' }, text) : '');

function adRow(label, control, help = '') {
  return el('div', { class: 'dl-row' }, el('span', { class: 'dl-label' }, label), el('div', { class: 'dl-control' }, control, adHelp(help)));
}

function adCheck(label, checked, onchange, help = '') {
  const box = el('input', { type: 'checkbox', checked: checked ? 'checked' : false, disabled: adminView.busy ? 'disabled' : false });
  box.addEventListener('change', () => onchange(box.checked));
  return el('div', { class: 'dl-row dl-row-check' }, el('span', { class: 'dl-label' }),
    el('div', { class: 'dl-control' }, el('label', { class: 'dl-check desk-check' }, box, el('span', {}, label)), adHelp(help)));
}

// Nombre envoye en quittant le champ (ou Entree) s'il a change, borne comme au poste
function adNumber(label, value, { min, max, step = 1, suffix = '', help = '', onsave }) {
  const input = el('input', { type: 'number', class: 'dl-input dl-number', min: String(min), max: String(max), step: String(step),
    value: String(value), disabled: adminView.busy ? 'disabled' : false, inputmode: step < 1 ? 'decimal' : 'numeric' });
  input.addEventListener('change', () => {
    const raw = Number(String(input.value).replace(',', '.'));
    if (!Number.isFinite(raw) || input.value === '') { input.value = String(value); return; }
    const next = Math.min(max, Math.max(min, raw));
    if (next === value) { input.value = String(value); return; }
    onsave(next);
  });
  return adRow(label, el('span', { class: 'dl-sub' }, input, suffix ? el('span', {}, suffix) : ''), help);
}

// Roles du code PIN : une case par role ; `impliedBy` (code a la connexion) coche et grise le role
function adPinRoles(rules, field, impliedBy) {
  const roles = rules[field] || [];
  const implied = impliedBy ? rules[impliedBy] || [] : [];
  const atLogin = field === 'pin_login_roles';
  const boxes = (rules.pin_role_choices || []).map((choice) => {
    const forced = implied.includes(choice.value);
    const box = el('input', { type: 'checkbox', checked: forced || roles.includes(choice.value) ? 'checked' : false,
      disabled: forced || adminView.busy ? 'disabled' : false });
    box.addEventListener('change', () => {
      const on = box.checked;
      const list = rules.pin_role_choices.map((c) => c.value).filter((role) => (role === choice.value ? on : roles.includes(role)));
      patchRule({ [field]: list }, atLogin
        ? (on ? 'Code PIN obligatoire et demandé à chaque connexion pour ce rôle.' : 'Code PIN plus imposé à chaque connexion pour ce rôle.')
        : (on ? 'Code PIN obligatoire pour ce rôle : choisi à la prochaine connexion par ceux qui n\'en ont pas.'
          : 'Code PIN facultatif pour ce rôle.'));
    });
    return el('label', { class: 'dl-check desk-check', title: forced ? 'Imposé par « Code PIN à la connexion obligatoire »' : '' }, box, el('span', {}, choice.label));
  });
  return el('div', { class: 'desk-ad-roles' }, el('label', { class: 'dl-check desk-check desk-ad-fixed' },
    el('input', { type: 'checkbox', checked: 'checked', disabled: 'disabled' }), el('span', {}, 'Administrateur (toujours)')), ...boxes);
}

const adEuros = (value) => `${Number(value).toFixed(2).replace('.', ',')} €`;

// ------------------------------------------------------------------------------------------------
// Regles du serveur

function adminRulesPage() {
  const page = el('div', { class: 'desk-ad-page dl-fiche-body' });
  const rules = adminView.rules;
  const head = el('div', { class: 'desk-ad-intro' },
    el('p', { class: 'hint' }, 'Enregistrées sur le serveur et appliquées tout de suite à tous les fronts (postes, téléphones, '
      + 'bureau). Chaque changement est noté au journal. Votre passkey est redemandée si elle date de plus de 15 minutes.'),
    el('button', { type: 'button', class: 'secondary', onclick: async () => { await loadAdminRules(); renderAdminScreen(); } }, icon('refresh'), 'Actualiser'));
  if (!rules) {
    page.append(head, el('p', { class: adminView.error ? 'desk-alert bad' : 'hint' }, adminView.error || 'Lecture des règles…'));
    return page;
  }
  const section = (title, ...rows) => el('section', { class: 'desk-section desk-ad-section' }, el('h3', {}, title), ...rows);

  const identity = section('Connexion et identité',
    adCheck('Autoriser les vérifs et les ajouts sans badge (nom déclaré)', rules.declared_identity,
      (on) => patchRule({ declared_identity: on }, on ? 'Nom déclaré sans badge autorisé sur tous les fronts.' : 'Badge obligatoire sur tous les fronts.'),
      'Désactivé (par défaut) : une vérif, un ajout d\'items ou l\'ouverture d\'un scellé exige un badge. Activé : à la place du badge, '
      + 'la personne peut saisir son nom, enregistré sans vérification (« D:nom »). L\'étiquette clé du lot reste exigée.'),
    adRow('Code PIN obligatoire pour', adPinRoles(rules, 'pin_required_roles', 'pin_login_roles'),
      'Les administrateurs ont toujours un code PIN, demandé à chaque connexion. Rôle coché : chacun doit avoir un code, sauf ceux dont '
      + 'le PIN est désactivé (écran Utilisateurs) ; ceux qui n\'en ont pas le choisissent à leur prochaine connexion. La case « Demander à '
      + 'chaque connexion » y est cochée par défaut ; décochée, le code ne sert qu\'à la connexion sans badge (nom, prénom et code). Rôle '
      + 'décoché : le code est facultatif.'),
    adRow('Code PIN à la connexion obligatoire pour', adPinRoles(rules, 'pin_login_roles', ''),
      'Rôle coché : le code est obligatoire et demandé après le badge à chaque connexion ; la case « Demander à chaque connexion » ne peut '
      + 'plus être décochée. Ceux qui n\'ont pas de code le choisissent à leur prochaine connexion, sauf ceux dont le PIN est désactivé. '
      + 'Toujours le cas des administrateurs.'),
    adNumber('Durée des cartes d\'invités', rules.guest_hours, { min: 1, max: 720, suffix: 'heures',
      help: 'Une carte d\'invité (secouriste d\'une autre antenne sans compte) vaut ce nombre d\'heures après sa première connexion, de 1 à '
        + '720. Change les nouvelles cartes ; celle d\'une carte déjà créée se modifie dans Utilisateurs.',
      onsave: (value) => patchRule({ guest_hours: value }, (r) => `Nouvelles cartes d'invités valables ${r.guest_hours}h après leur première connexion.`) }));

  const sessionFields = [
    ['web_session_strong_idle_days', 'Passkey ou carte + PIN : sans utilisation'],
    ['web_session_strong_max_days', 'Passkey ou carte + PIN : au plus'],
    ['web_session_pin_idle_days', 'Nom + PIN : sans utilisation'],
    ['web_session_pin_max_days', 'Nom + PIN : au plus'],
  ];
  const sessions = section('Connexions au web',
    ...sessionFields.map(([field, label]) => adNumber(label, rules[field], { min: 1, max: 365, suffix: 'jours',
      onsave: (value) => patchRule({ [field]: value }, 'Durée des connexions au web enregistrée (pour les prochaines connexions).') })),
    el('p', { class: 'dl-help desk-ad-note' }, 'Durée d\'une connexion au front web sur un téléphone, de 1 à 365 jours : elle finit après ce '
      + 'nombre de jours sans utilisation, ou au plus tard après le nombre de jours maximal. Passkey ou carte + PIN : 30 et 90 jours par '
      + 'défaut ; nom + PIN : 7 et 30 jours. Carte seule : tant que la carte est valable. Web partagé : en plus, 1 h sans activité. Le '
      + 'bureau et l\'outil de debug du web redemandent le code ou la passkey toutes les 12 h. Change les prochaines connexions.'));

  const restock = section('Départs et réassort',
    adCheck('Vérif complète à chaque départ', rules.departure_full_verif,
      (on) => patchRule({ departure_full_verif: on }, on ? 'Une vérif complète de chaque lot non scellé est demandée avant de partir.'
        : 'Départ sans vérif : l\'étiquette de chaque lot suffit.'),
      'Départs (« Partir avec un lot ») : décoché (par défaut), on fait confiance aux secouristes, l\'étiquette de chaque lot suffit et on '
      + 'note au fil du poste ce qui a servi (« Noter le réassort »). Coché, chaque lot non scellé pris doit être vérifié (complet) avant de '
      + 'valider le départ. Jamais pour un lot scellé.'),
    adCheck('Réassort : vérif recommandée pour les suivants', rules.restock_verif_recommended,
      (on) => patchRule({ restock_verif_recommended: on }, on ? 'Après un réassort, le lot passe en vérif recommandée pour les suivants.'
        : 'Crédit de confiance : un réassort garde le lot au vert jusqu\'à la limite.'),
      'Coché (par défaut) : tout réassort (« Ajouter au lot », vérif partielle), sur le web comme au poste, passe le lot en « Vérif '
      + 'recommandée » (orange) jusqu\'à la prochaine vérif complète. Décoché : crédit de confiance, le réassort remet le lot au vert (même '
      + 'rentré d\'un départ ou marqué utilisé) tant qu\'il n\'a pas eu plus de sorties ni plus de jours que les limites ci-dessous depuis '
      + 'sa dernière vérif complète ; au-delà, vérif recommandée. Une sortie = départ validé ou lot marqué utilisé. Jamais pour un '
      + 'rangement du stock.'),
    rules.restock_verif_recommended ? '' : el('div', { class: 'dl-indent' },
      ...[['restock_credit_outings', 'Sorties sans vérif complète', 50], ['restock_credit_days', 'Jours depuis la dernière vérif complète', 365],
        ['restock_credit_items', 'Items réassortis sans vérif complète', 500]].map(([field, label, top]) => adNumber(label, rules[field], {
        min: 0, max: top, onsave: (value) => patchRule({ [field]: value }, (r) => `Crédit de confiance : ${nb(r.restock_credit_outings, 'sortie')}, `
          + `${nb(r.restock_credit_days, 'jour')}, ${nb(r.restock_credit_items, 'item réassorti', 'items réassortis')} depuis la dernière vérif complète.`) })),
      el('p', { class: 'dl-help' }, 'Fiabilité du réassort : plus on a remis d\'items dans le lot depuis sa dernière vérif complète, moins le '
        + 'compte est sûr. Au-delà de ce nombre, vérif recommandée.')),
    adCheck('Bouton « Vérif recommandée » sur les fiches (gestion et admin)', rules.used_button_managers,
      (on) => patchRule({ used_button_managers: on }, on ? 'Bouton « Vérif recommandée » affiché à la gestion et aux admins.'
        : 'Bouton « Vérif recommandée » masqué : on note le réassort.'),
      'Le réassort se note au fil du poste : le bouton « Vérif recommandée » (lot utilisé) ne sert plus aux secouristes. Coché, il reste sur '
      + 'les fiches de lot pour la gestion et les admins. « Vérif nécessaire » (rouge) leur reste toujours.'),
    adNumber('Échanges proposés à partir de', rules.transfer_min_value, { min: 0, max: 1000, step: 0.01, suffix: '€',
      help: 'Prévisions : un échange déplace un item qui périmerait sans servir là où il servira avant sa date. Ceux d\'un type qui évitent '
        + 'de jeter moins que ce montant (items sauvés × prix unitaire des commandes) ne sont pas proposés. 0 : tous. Un type sans prix '
        + 'connu garde ses échanges.',
      onsave: (value) => patchRule({ transfer_min_value: value }, (r) => (r.transfer_min_value > 0
        ? `Échanges proposés s'ils évitent de jeter au moins ${adEuros(r.transfer_min_value)}.` : 'Tous les échanges sont proposés.')) }));

  const volume = el('select', { class: 'dl-input', disabled: adminView.busy ? 'disabled' : false },
    ...ADMIN_SCANNER_VOLUMES.map(([value, label]) => el('option', { value: String(value) }, label)));
  if (!ADMIN_SCANNER_VOLUMES.some(([value]) => value === rules.scanner_volume_default)) {
    volume.append(el('option', { value: String(rules.scanner_volume_default) }, `Valeur ${rules.scanner_volume_default}`));
  }
  volume.value = String(rules.scanner_volume_default);
  volume.addEventListener('change', () => patchRule({ scanner_volume_default: Number(volume.value) }, 'Volume de la douchette par défaut enregistré.'));

  const devices = section('Web et douchettes',
    adCheck('Lire les codes-barres sur le web (téléphones)', rules.web_barcodes,
      (on) => patchRule({ web_barcodes: on }, on ? 'Le front web lit les codes-barres des étiquettes d\'items.'
        : 'Le front web ne charge plus le lecteur de codes-barres.'),
      'Activé d\'office à la première impression d\'une étiquette à code-barres. Désactivé : le front web et le téléphone-douchette ne '
      + 'chargent pas le lecteur de codes-barres (page plus légère) et ne lisent que les QR codes. La douchette du poste lit les '
      + 'codes-barres dans tous les cas.'),
    adRow('Volume de la douchette par défaut', volume, 'Pour les utilisateurs qui n\'ont pas choisi le leur, et quand personne n\'est '
      + 'connecté au poste. Chaque utilisateur retrouve le dernier volume qu\'il a choisi.'),
    adCheck('Debug des étiquettes du web (QR codes des lots, bac à sable)', rules.lot_sandbox,
      (on) => patchRule({ lot_sandbox: on }, on ? 'Debug des étiquettes activé (noté au journal).' : 'Debug des étiquettes désactivé (noté au journal).'),
      'Outil de debug du web (admins), onglet Étiquettes : QR codes des lots, des items et des paquets, et bac à sable des lots pour faire '
      + 'de vraies vérifs de test au téléphone. Ces vérifs vont dans la vraie base : décochez-le sur une base de production.'));

  const nameInput = el('input', { type: 'text', class: 'dl-input', maxlength: '64', value: rules.antenna_name || '', spellcheck: 'false',
    disabled: adminView.busy ? 'disabled' : false, placeholder: 'ex. Antenne de Lyon' });
  nameInput.addEventListener('change', () => {
    const value = nameInput.value.trim().replace(/\s+/g, ' ');
    if (value !== (rules.antenna_name || '')) patchRule({ antenna_name: value }, `Nom de l'antenne : ${value || '(vide)'}.`);
  });
  const antenna = section('Antenne',
    adRow('Nom de l\'antenne', nameInput, 'Repris sur les rapports d\'état datés des lots (« Certifié par le TECH de … »).'),
    adRow('Code de l\'antenne', el('span', { class: 'mono desk-ad-value' }, rules.code_prefix || '(aucun)'),
      'Deux caractères devant les codes imprimés (iid, lots, paquets). Fixé à l\'installation : il ne se change pas.'));

  page.append(head, adminView.error ? el('p', { class: 'desk-alert bad' }, adminView.error) : '', identity, sessions, restock, devices, antenna);
  return page;
}

// ------------------------------------------------------------------------------------------------
// Notifications

function adminNotificationsPage() {
  const page = el('div', { class: 'desk-ad-page dl-fiche-body' });
  const data = adminView.notifications;
  page.append(el('p', { class: 'hint desk-ad-intro' }, 'Les alertes sont envoyées en notifications web : chaque admin ou gestionnaire '
    + 'les active et choisit leurs types sur son téléphone (Réglages), ou un admin pour lui dans l\'écran Utilisateurs.'));
  if (!data) {
    page.append(el('p', { class: adminView.error ? 'desk-alert bad' : 'hint' }, adminView.error || 'Lecture…'));
    return page;
  }
  page.append(el('section', { class: 'desk-section desk-ad-section' }, el('h3', {}, 'Alertes d\'expiration'),
    adNumber('Alerte d\'expiration', data.key_expiry_warning_days, { min: 1, max: 365, suffix: 'jours avant',
      help: 'Étiquettes clés de lot et badges : alerte « expire bientôt » ce nombre de jours avant l\'expiration (notifications web), puis '
        + 'une alerte le jour de l\'expiration.',
      onsave: async (value) => {
        try {
          adminView.notifications = await deskPatch('notifications/', { key_expiry_warning_days: value });
          toast(`Alerte d'expiration ${nb(value, 'jour')} avant.`);
        } catch (e) {
          toast(`Notifications : ${e.message}`, true);
        }
        if (adminView.tab === 'notifications') renderAdminScreen();
      } })));
  return page;
}

// ------------------------------------------------------------------------------------------------

function loadAdminTab(root) {
  if (!adminIsAdmin()) return;
  const done = () => { if (adminView.root === root && root.isConnected) renderAdminScreen(); };
  if (adminView.tab === '') loadAdminRules().then(done);
  else if (adminView.tab === 'notifications') loadAdminNotifications().then(done);
}

deskScreen('admin', {
  render(root, rest) {
    const route = parseAdminRest(rest);
    adminView.root = root;
    adminView.tab = route.tab;
    adminView.rest = route.more;
    renderAdminScreen();
    loadAdminTab(root);
  },
  update(rest) {
    const route = parseAdminRest(rest);
    if (!adminView.root || !adminView.root.isConnected || route.tab !== adminView.tab || route.tab !== 'doc') return false;
    adminView.rest = route.more;
    return deskDocs.update(route.more);
  },
  escape() { return false; },
});

// « Aller à... » (Ctrl+K)
deskGotoSources.push(() => (adminIsAdmin() ? [
  { label: '⚙ Règles du serveur', hint: 'Administration', run: () => deskGo('admin') },
  { label: '🔔 Notifications', hint: 'Administration', run: () => deskGo('admin/notifications') },
  { label: '📖 Documentation', hint: 'Administration', run: () => deskGo('admin/doc') },
] : []));
