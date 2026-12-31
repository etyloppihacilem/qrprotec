/* QRProtec - bureau : ecran Utilisateurs (admins), comme Administration › Utilisateurs du poste
 * (app/src/ui/windows/users_window.cpp).
 *
 * Trois onglets, comme au poste :
 *  - Secouristes : liste des comptes (ce qui demande de l'attention en haut : PIN bloque, carte expiree, carte qui
 *    expire), fiche a droite : identite, droits, compte actif, admin a contacter, code PIN (definir, supprimer,
 *    reinitialiser, obligatoire, a chaque connexion, desactive, selon le role), passkeys, connexions au web, reglages
 *    de l'utilisateur, notifications web, carte de connexion, historique des connexions ;
 *  - Cartes d'invites : nouvelles cartes, et fiche d'une carte (duree, commentaire, desactiver, reprendre le numero,
 *    reactiver un invite qui revient) ;
 *  - Ordinateurs connectes : restent au poste principal (fichier de configuration et cle d'un autre ordinateur).
 *
 * Routes (garde desk_user du serveur, admins) : users/ (GET, POST), users/<matricule>/ (GET, PATCH),
 * users/<matricule>/renew-key/, users/guests/ (GET, POST), users/guests/<matricule>/ ; historique des connexions :
 * operations/?kind=login&by=M:<matricule> ; cartes : label-prints/desk/ (print.js). Chaque ecriture est une action
 * sensible : le serveur redemande la passkey si sa derniere verification date de plus de 15 min (desk_sensitive), et
 * api() la redemande puis refait l'appel.
 *
 * Une carte (badge ou carte d'invite) ne se rend qu'au poste, qui l'imprime : le web ne connait jamais sa cle. Une
 * carte de connexion est renouvelee quand le poste l'imprime ; les cartes d'invites sont creees (ou reprises,
 * reactivees avec une carte a son nom) a ce moment-la aussi.
 *
 * Adresses : #users (Secouristes), #users/secouristes/<matricule>, #users/secouristes/new, #users/invites,
 * #users/invites/<numero>, #users/invites/new, #users/ordinateurs. Une fiche modifiee est gardee en changeant d'ecran ;
 * changer de personne demande d'abord quoi en faire. Ctrl+S enregistre, Echap ferme la fiche.
 */
'use strict';

const USER_TABS = [['secouristes', 'Secouristes'], ['invites', 'Cartes d\'invités'], ['ordinateurs', 'Ordinateurs connectés']];
const USER_ROLES = [['normal', 'Secouriste'], ['chef', 'Chef'], ['gestion', 'Gestion'], ['admin', 'Administrateur']];
const SCANNER_VOLUMES = [[0, 'Muet'], [2, 'Faible'], [4, 'Moyen'], [8, 'Fort']]; // comme le poste (scanner_settings.cpp)
const PIN_MIN = 6;
const GUEST_MAX_CARDS = 20;
const GUEST_HOURS_MAX = 720;
const GUEST_COMMENT_MAX = 120;
const USER_FIELD_NAMES = { matricule: 'Matricule', prenom: 'Prénom', nom: 'Nom', fonction: 'Rôle', role: 'Droits',
  pin_contact: 'Admin à contacter', default_contact: 'Admin à contacter par défaut', active: 'Compte actif', pin: 'Code PIN saisi' };

const usersView = {
  list: [], byM: new Map(), loaded: false, loading: null, error: '',
  guests: [], guestHours: 48, guestsLoaded: false, guestsError: '',
  tab: 'secouristes', target: '',
  editing: null,     // { matricule ('' : nouveau), form, saved }
  printCard: true,   // creation : envoyer sa carte au poste
  logins: { for: '', rows: [], more: false, loading: false },
  guestForm: { count: 3, hours: 48, comment: '' },
  root: null, split: null, table: null, saving: false,
};

const isDeskAdmin = () => !!(state.user && state.user.role === 'admin');
const roleLabel = (role) => (USER_ROLES.find(([value]) => value === role) || USER_ROLES[0])[1];
const fullName = (user) => `${user.prenom || ''} ${user.nom || ''}`.trim();
const pinValid = (pin) => !pin || (/^\d+$/.test(pin) && pin.length >= PIN_MIN);

// ------------------------------------------------------------------------------------------------
// Donnees

async function loadUsers() {
  if (usersView.loading) return usersView.loading;
  usersView.loading = (async () => {
    try {
      const rows = await deskApi('users/');
      usersView.list = rows;
      usersView.byM = new Map(rows.map((row) => [row.matricule, row]));
      usersView.loaded = true;
      usersView.error = '';
    } catch (e) {
      usersView.error = e.message;
    } finally {
      usersView.loading = null;
    }
  })();
  return usersView.loading;
}

async function loadGuests() {
  try {
    const data = await deskApi('users/guests/');
    usersView.guests = data.cards || [];
    if (!usersView.guestsLoaded) usersView.guestForm.hours = data.hours || 48;
    usersView.guestHours = data.hours || 48;
    usersView.guestsLoaded = true;
    usersView.guestsError = '';
  } catch (e) {
    usersView.guestsError = e.message;
  }
}

// Fiche relue apres une modification immediate (PIN, passkeys...) : la liste suit
function storeUser(user) {
  const index = usersView.list.findIndex((row) => row.matricule === user.matricule);
  if (index < 0) usersView.list.push(user); else usersView.list[index] = user;
  usersView.byM.set(user.matricule, user);
}

// ------------------------------------------------------------------------------------------------
// Fiche d'un compte : formulaire <-> compte du serveur (form_body() du poste)

function userForm(user) {
  return {
    matricule: user ? user.matricule : '', prenom: user ? user.prenom || '' : '', nom: user ? user.nom || '' : '',
    fonction: user ? user.fonction || '' : 'Secouriste', role: user ? user.role || 'normal' : 'normal',
    active: user ? user.active !== false : true, pin_contact: user ? user.pin_contact || '' : '',
    default_contact: !!(user && user.default_contact), pin: '',
  };
}

function userBody(f, creating) {
  const body = { nom: f.nom.trim(), prenom: f.prenom.trim(), fonction: f.fonction.trim(), role: f.role,
    pin_contact: f.pin_contact, default_contact: f.default_contact && f.role === 'admin' };
  if (creating) body.matricule = f.matricule.trim();
  else body.active = f.active;
  return body;
}

function openUserForm(user) {
  const form = userForm(user);
  usersView.editing = { matricule: user ? user.matricule : '', form, saved: JSON.stringify(userBody(form, !user)) };
  if (!user || usersView.logins.for !== user.matricule) usersView.logins = { for: '', rows: [], more: false, loading: false };
}

function userChanges() {
  const editing = usersView.editing;
  if (!editing) return [];
  const creating = !editing.matricule;
  const now = userBody(editing.form, creating);
  const before = JSON.parse(editing.saved);
  const changes = Object.keys(now).filter((key) => JSON.stringify(now[key]) !== JSON.stringify(before[key]))
    .map((key) => USER_FIELD_NAMES[key] || key);
  if (creating && editing.form.pin) changes.push(USER_FIELD_NAMES.pin);
  return changes;
}

function userProblem() {
  const { form: f, matricule } = usersView.editing;
  if (!matricule) {
    if (!/^[A-Za-z0-9]{1,16}$/.test(f.matricule.trim())) return 'Le matricule doit faire 1 à 16 lettres ou chiffres.';
    if (usersView.byM.has(f.matricule.trim())) return `Le matricule ${f.matricule.trim()} existe déjà.`;
  }
  if (!f.prenom.trim() || !f.nom.trim()) return 'Prénom et nom obligatoires.';
  if (!pinValid(f.pin)) return `Le PIN doit comporter au moins ${PIN_MIN} chiffres.`;
  return '';
}

async function saveUser() {
  const editing = usersView.editing;
  if (!editing || usersView.saving) return false;
  const problem = userProblem();
  if (problem) { toast(problem, true); return false; }
  const creating = !editing.matricule;
  const body = userBody(editing.form, creating);
  if (creating && editing.form.pin) body.pin = editing.form.pin;
  usersView.saving = true;
  renderUserChecks();
  try {
    const user = creating ? await deskApi('users/', body) : await deskPatch(`users/${encodeURIComponent(editing.matricule)}/`, body);
    storeUser(user);
    feedback.good();
    if (creating && usersView.printCard) {
      try {
        await deskPrint.send({ kind: 'card', matricule: user.matricule });
        toast(`Compte de ${fullName(user)} créé, carte envoyée au poste.`);
      } catch (e) {
        toast(`Compte créé, mais carte pas envoyée : ${e.message}`, true);
      }
    } else {
      toast(creating ? `Compte de ${fullName(user)} créé.` : 'Utilisateur enregistré.');
    }
    await loadUsers();
    openUserForm(usersView.byM.get(user.matricule) || user);
    deskGo(`users/secouristes/${user.matricule}`, { replace: true, quiet: true });
    renderUsersScreen();
    return true;
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
    return false;
  } finally {
    usersView.saving = false;
    renderUserChecks();
  }
}

// Modification immediate d'un reglage (PIN, passkeys, notifications...) : fiche mise a jour avec la reponse, la saisie
// en cours du formulaire gardee
async function patchUser(body, done) {
  const editing = usersView.editing;
  if (!editing || !editing.matricule) return null;
  try {
    const user = await deskPatch(`users/${encodeURIComponent(editing.matricule)}/`, body);
    storeUser(user);
    if (done) toast(done);
    if (usersView.table) usersView.table.setRows(userRows());
    renderUserFiche();
    return user;
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
    renderUserFiche();
    return null;
  }
}

async function leaveUserForm() {
  const changes = userChanges();
  if (!changes.length) return true;
  const editing = usersView.editing;
  const before = editing.matricule ? usersView.byM.get(editing.matricule) : null;
  const subject = before ? `L'utilisateur ${fullName(before)}` : 'Le nouvel utilisateur';
  const problem = userProblem();
  const choice = await askDialog({
    title: 'Modifications non enregistrées',
    text: `${subject} a des modifications pas encore enregistrées${problem ? ` (impossible de l'enregistrer : ${problem.replace(/\.$/, '').toLowerCase()})` : ''}.`,
    body: el('ul', { class: 'desk-changes' }, ...changes.map((change) => el('li', {}, change))),
    choices: [
      ...(problem ? [] : [{ label: editing.matricule ? 'Enregistrer' : 'Créer l\'utilisateur', value: 'save', cls: 'primary' }]),
      { label: 'Ne pas enregistrer', value: 'discard', cls: 'danger-text' },
    ],
  });
  if (choice === 'save') return saveUser();
  return choice === 'discard';
}

async function showUser(matricule) {
  const editing = usersView.editing;
  const same = editing && (matricule === 'new' ? !editing.matricule : editing.matricule === matricule);
  if (same) return;
  if (!await leaveUserForm()) {
    deskGo(`users/secouristes/${editing.matricule || 'new'}`, { quiet: true });
    selectUserRow();
    return;
  }
  if (matricule === 'new') openUserForm(null);
  else if (matricule && usersView.byM.has(matricule)) openUserForm(usersView.byM.get(matricule));
  else usersView.editing = null;
  deskGo(matricule ? `users/secouristes/${matricule}` : 'users', { quiet: true });
  selectUserRow();
  renderUserFiche();
}

// ------------------------------------------------------------------------------------------------
// Liste des comptes

// Ce qui demande de l'attention d'abord : PIN bloque, carte expiree (sans passkey), carte qui expire dans 30 jours
function userAttention(user) {
  if (user.active === false) return { rank: 9, cls: 'off', text: 'Désactivé' };
  if (user.pin_blocked) return { rank: 0, cls: 'bad', text: user.pin_forgotten ? 'PIN oublié' : 'PIN bloqué' };
  if (user.passkeys > 0) return { rank: 5, cls: '', text: '' };
  const expires = parseDate(user.key_expires);
  if (!expires || expires < today()) return { rank: 1, cls: 'bad', text: 'Carte expirée' };
  if (expires < new Date(today().getTime() + 30 * 86400000)) return { rank: 2, cls: 'warn', text: 'Carte à renouveler' };
  return { rank: 5, cls: '', text: '' };
}

const userRows = () => usersView.list.map((user) => ({ user, attention: userAttention(user) }));

const USER_COLUMNS = [
  { key: 'attention', label: 'État', sort: 'number', value: (row) => row.attention.rank,
    render: (row) => (row.attention.text ? el('span', { class: `desk-tag ${row.attention.cls}` }, row.attention.text) : '') },
  { key: 'matricule', label: 'Matricule', value: (row) => row.user.matricule, render: (row) => el('span', { class: 'desk-mono' }, row.user.matricule) },
  { key: 'name', label: 'Nom', value: (row) => `${row.user.prenom} ${row.user.nom}` },
  { key: 'fonction', label: 'Rôle', filter: true, value: (row) => row.user.fonction || '' },
  { key: 'role', label: 'Droits', filter: true, value: (row) => roleLabel(row.user.role) },
  { key: 'badge', label: 'Carte', sort: 'date', value: (row) => (row.user.passkeys > 0 ? 'passkey' : row.user.key_expires || ''),
    render: (row) => (row.user.passkeys > 0 ? 'passkey' : fmtDate(row.user.key_expires)) },
];

function selectUserRow() {
  if (usersView.table) usersView.table.select(usersView.editing && usersView.editing.matricule ? [usersView.editing.matricule] : []);
}

// ------------------------------------------------------------------------------------------------
// Ecran

function usersPath(tab, target = '') {
  if (tab === 'secouristes') return target ? `users/secouristes/${target}` : 'users';
  return target ? `users/${tab}/${target}` : `users/${tab}`;
}

function parseUsersRest(rest) {
  const [first, ...more] = String(rest || '').split('/');
  const tab = USER_TABS.some(([id]) => id === first) ? first : 'secouristes';
  return { tab, target: tab === first ? more.join('/') : '' };
}

function renderUsersScreen() {
  const root = usersView.root;
  if (!root) return;
  if (!isDeskAdmin()) {
    root.replaceChildren(el('div', { class: 'desk-page' }, el('p', { class: 'desk-alert warn' },
      'Réservé aux administrateurs : la gestion des comptes et des cartes d\'invités se fait en admin.')));
    return;
  }
  const tabs = el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Utilisateurs' },
    ...USER_TABS.map(([id, label]) => el('button', { type: 'button', role: 'tab', class: id === usersView.tab ? 'active' : '',
      'aria-selected': String(id === usersView.tab), onclick: () => switchUsersTab(id) }, label)));
  usersView.table = null;
  usersView.split = null;
  let content;
  if (usersView.tab === 'ordinateurs') content = computersNote();
  else if (usersView.tab === 'invites') content = buildGuestsPane();
  else content = buildUsersPane();
  root.replaceChildren(el('div', { class: 'desk-items' }, tabs, content));
  if (usersView.tab === 'secouristes') { selectUserRow(); renderUserFiche(); }
  if (usersView.tab === 'invites') { selectGuestRow(); renderGuestFiche(); }
}

async function switchUsersTab(id) {
  if (id === usersView.tab) return;
  if (usersView.tab === 'secouristes' && !await leaveUserForm()) return;
  if (usersView.tab === 'secouristes') usersView.editing = null;
  deskGo(usersPath(id));
}

function buildUsersPane() {
  const bar = el('div', { class: 'desk-list-bar' },
    el('button', { type: 'button', class: 'primary', onclick: () => showUser('new') }, '+ Nouvel utilisateur'),
    el('button', { type: 'button', class: 'secondary', onclick: refreshUsers }, icon('refresh'), 'Actualiser'));
  const table = deskTable({
    columns: USER_COLUMNS, rows: userRows(), rowId: (row) => row.user.matricule, multi: false, sortKey: 'attention',
    placeholder: 'Chercher une personne (nom, matricule, rôle) ou scannez sa carte…',
    empty: usersView.error ? `Comptes indisponibles : ${usersView.error}` : usersView.loaded ? 'Aucun compte.' : 'Chargement…',
    rowClass: (row) => row.attention.cls,
    onSelect: (rows, row) => { if (row) showUser(row.user.matricule); },
  });
  usersView.table = table;
  const split = deskSplit({ list: el('div', { class: 'desk-list-box' }, bar, table.node), id: 'users',
    empty: 'Choisissez une personne pour voir et modifier sa fiche, ou « Nouvel utilisateur ».' });
  usersView.split = split;
  return split.node;
}

async function refreshUsers() {
  await loadUsers();
  if (usersView.error) toast(`Comptes : ${usersView.error}`, true);
  const editing = usersView.editing;
  if (editing && editing.matricule && !userChanges().length && usersView.byM.has(editing.matricule)) {
    openUserForm(usersView.byM.get(editing.matricule));
  }
  usersView.logins.for = '';
  renderUsersScreen();
}

// Ordinateurs connectes : laisses au poste principal (Hippolyte n'a pas demande de les ouvrir au web)
function computersNote() {
  return el('div', { class: 'desk-page' },
    el('p', {}, 'Les ordinateurs connectés (fichier de configuration et clé d\'un autre ordinateur, poste principal, '
      + 'révoquer ou supprimer un ordinateur) se gèrent au poste principal : Administration › Utilisateurs, onglet '
      + '« Ordinateurs connectés ».'),
    el('p', { class: 'hint' }, 'Le fichier d\'un ordinateur porte sa clé d\'accès au serveur : il ne passe pas par le web.'));
}

// ------------------------------------------------------------------------------------------------
// Champs de la fiche

const userHelp = (text) => el('span', { class: 'desk-help', title: text, tabindex: '0', 'aria-label': text }, '?');
const userSection = (title, ...children) => el('fieldset', { class: 'desk-section' }, el('legend', {}, title), ...children);

function userText(label, key, { maxlength = 32, placeholder = '', disabled = false, hint = '', type = 'text', inputmode = null } = {}) {
  const f = usersView.editing.form;
  const input = el('input', { type, maxlength: String(maxlength), placeholder, value: f[key], disabled, spellcheck: 'false',
    autocomplete: type === 'password' ? 'new-password' : 'off', inputmode, 'data-key': key });
  input.addEventListener('input', () => { f[key] = input.value; renderUserChecks(); });
  return el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, label), input), hint ? userHelp(hint) : '');
}

function contactOptions(matricule) {
  return usersView.list.filter((user) => user.role === 'admin' && user.active !== false && user.matricule !== matricule)
    .sort((a, b) => fullName(a).localeCompare(fullName(b), 'fr'))
    .map((user) => [user.matricule, `${fullName(user)} (${user.matricule})`]);
}

// ------------------------------------------------------------------------------------------------
// Fiche d'un compte

function renderUserFiche() {
  const split = usersView.split;
  if (!split) return;
  const editing = usersView.editing;
  if (!editing) { split.clearFiche(); return; }
  const pane = split.node.querySelector('.desk-fiche');
  const scroll = pane ? pane.scrollTop : 0;
  const f = editing.form;
  const creating = !editing.matricule;
  const user = creating ? null : usersView.byM.get(editing.matricule);

  const role = el('select', { 'data-key': 'role' }, ...USER_ROLES.map(([value, text]) => el('option', { value }, text)));
  role.value = f.role;
  role.addEventListener('change', () => { f.role = role.value; renderUserFiche(); });
  const fallback = usersView.list.find((row) => row.default_contact && row.active !== false && row.matricule !== editing.matricule);
  const contact = el('select', { 'data-key': 'pin_contact' },
    el('option', { value: '' }, fallback ? `(par défaut : ${fullName(fallback)})` : '(aucun : un administrateur)'),
    ...contactOptions(editing.matricule).map(([value, text]) => el('option', { value }, text)));
  contact.value = f.pin_contact;
  contact.addEventListener('change', () => { f.pin_contact = contact.value; renderUserChecks(); });
  const active = el('input', { type: 'checkbox', checked: f.active });
  active.addEventListener('change', () => { f.active = active.checked; renderUserChecks(); });
  const defaultContact = el('input', { type: 'checkbox', checked: f.default_contact });
  defaultContact.addEventListener('change', () => { f.default_contact = defaultContact.checked; renderUserChecks(); });
  const printCard = el('input', { type: 'checkbox', checked: usersView.printCard });
  printCard.addEventListener('change', () => { usersView.printCard = printCard.checked; });

  const identity = userSection(creating ? 'Nouvel utilisateur' : 'Utilisateur',
    userText('Matricule', 'matricule', { maxlength: 16, disabled: !creating }),
    userText('Prénom', 'prenom'),
    userText('Nom', 'nom'),
    userText('Rôle', 'fonction', { placeholder: 'Secouriste', hint: 'Rôle dans l\'équipe, par exemple l\'autorité, l\'OPÉ, le TECH. '
      + 'Purement indicatif : les droits se choisissent juste en dessous. Laissé vide, c\'est « Secouriste ».' }),
    el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Droits'), role),
      userHelp('Secouriste : vérifs et scans, départs en poste. Chef : prévoit des départs (date, secouristes, matériel) et '
        + 'crée des départs urgents, sans rien gérer dans la TECH. Gestion : mode privilégié (stocks, inventaire, lots, '
        + 'étiquettes) et état des stocks sur le téléphone, sans les Réglages ni les Utilisateurs. Administrateur : tout.')),
    creating ? '' : el('div', { class: 'desk-field desk-field-check' }, el('label', { class: 'desk-check' }, active, 'Compte actif')),
    creating ? userText('Code PIN', 'pin', { maxlength: 64, type: 'password', inputmode: 'numeric', placeholder: `${PIN_MIN} chiffres ou plus`,
      hint: 'Facultatif : sans PIN, il le choisit à sa première connexion s\'il est obligatoire pour lui (toujours pour un administrateur).' }) : '',
    el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Admin à contacter'), contact),
      userHelp('Si le PIN est bloqué après trop d\'essais, le téléphone affiche un lien de déblocage (et son QR code) à envoyer à '
        + 'cet administrateur. Sans choix, c\'est l\'admin à contacter par défaut.')),
    f.role === 'admin' ? el('div', { class: 'desk-field desk-field-check' }, el('label', { class: 'desk-check' }, defaultContact,
      'Admin à contacter par défaut'), userHelp('Proposé à tous les utilisateurs qui n\'ont pas d\'admin à contacter choisi. Un seul '
      + 'admin par défaut : cocher cette case la décoche chez l\'ancien.')) : '',
    creating ? el('div', { class: 'desk-field desk-field-check' }, el('label', { class: 'desk-check' }, printCard,
      'Envoyer sa carte de connexion au poste'), userHelp('Le poste rend et imprime la carte (sa clé n\'est connue qu\'à ce moment-là). '
      + 'Sinon, envoyez-la plus tard depuis sa fiche.')) : '',
    el('div', { class: 'desk-unsaved' }, el('p', { 'data-check': 'unsaved' }), el('p', { class: 'desk-field-error', 'data-check': 'problem' })),
    el('div', { class: 'desk-form-foot' }, el('button', { type: 'button', class: 'primary', 'data-check': 'save', onclick: saveUser },
      creating ? 'Créer l\'utilisateur' : 'Enregistrer'), el('span', { class: 'hint' }, 'Ctrl+S')));

  const head = deskFicheHead(creating ? 'Nouvel utilisateur' : `${fullName(user || f)}`,
    creating ? '' : `${editing.matricule} · ${roleLabel(user ? user.role : f.role)}${user && user.active === false ? ' · désactivé' : ''}`);
  const parts = [head, el('div', { class: 'desk-form' }, identity,
    ...(user ? [pinSection(user), passkeysSection(user), webSessionsSection(user), userSettingsSection(user),
      notificationsSection(user), badgeSection(user), loginsSection(user)] : []))];
  split.showFiche(...parts);
  const again = split.node.querySelector('.desk-fiche');
  if (again) again.scrollTop = scroll;
  renderUserChecks();
  if (user) loadLogins(false);
}

function renderUserChecks() {
  const fiche = usersView.split && usersView.split.node.querySelector('.desk-fiche');
  if (!usersView.editing || !fiche) return;
  const changes = userChanges();
  const problem = userProblem();
  const set = (key, text) => fiche.querySelectorAll(`[data-check="${key}"]`).forEach((node) => { node.textContent = text; });
  set('unsaved', changes.length ? `Pas encore enregistré (${nb(changes.length, 'modification')})` : '');
  fiche.querySelectorAll('[data-check="unsaved"]').forEach((node) => { node.title = changes.join('\n'); });
  set('problem', changes.length && problem ? problem : '');
  fiche.querySelectorAll('[data-check="save"]').forEach((button) => {
    button.disabled = !!problem || usersView.saving || (!!usersView.editing.matricule && !changes.length);
  });
}

// Code PIN : etat, reinitialisation d'un PIN bloque, « Demander a chaque connexion », nouveau PIN, mode
function pinSection(user) {
  const admin = user.role === 'admin';
  const mode = user.pin_mode || '';
  let status;
  if (user.pin_blocked) {
    status = el('p', { class: 'desk-alert bad' }, user.pin_forgotten ? `Code PIN oublié, signalé ${fmtOn(user.pin_blocked_since)}.`
      : `PIN bloqué ${fmtOn(user.pin_blocked_since)} (${nb(user.pin_failures || 0, 'essai faux', 'essais faux')}).`);
  } else if (user.pin_reset_required) status = el('p', { class: 'desk-alert warn' }, 'PIN réinitialisé : il sera choisi à la prochaine connexion.');
  else if (mode === 'disabled') status = el('p', { class: 'hint' }, 'PIN désactivé : jamais demandé.');
  else if (user.has_pin) {
    status = el('p', { class: 'desk-alert ok' }, `PIN défini${user.pin_at_login_locked ? ' (obligatoire à chaque connexion)'
      : user.pin_mandatory ? ' (obligatoire)' : ''}${user.pin_at_login ? '' : ', seulement pour la connexion sans carte'}.`);
  } else if (user.pin_required) status = el('p', { class: 'desk-alert warn' }, 'Aucun PIN : il sera choisi à la prochaine connexion (obligatoire).');
  else status = el('p', { class: 'hint' }, 'Aucun PIN (facultatif).');

  const parts = [status];
  if (user.pin_blocked) {
    parts.push(el('button', { type: 'button', class: 'warning', onclick: async () => {
      if (!await confirmDialog('Réinitialiser le PIN ?', 'L\'utilisateur choisira un nouveau PIN à sa prochaine connexion. '
        + 'Si sa carte a pu être volée, bloquez plutôt sa carte.', 'Réinitialiser le PIN', 'warning')) return;
      patchUser({ pin_reset: true }, 'PIN réinitialisé : nouveau PIN à la prochaine connexion.');
    } }, 'Réinitialiser le PIN'));
  }
  if (mode !== 'disabled' && !user.pin_reset_required) {
    const atLogin = el('input', { type: 'checkbox', checked: user.pin_at_login !== false, disabled: !!user.pin_at_login_locked });
    atLogin.addEventListener('change', () => patchUser({ pin_at_login: atLogin.checked }, atLogin.checked
      ? 'PIN demandé après la carte à chaque connexion.' : 'PIN demandé seulement pour la connexion sans carte.'));
    parts.push(el('div', { class: 'desk-field desk-field-check' }, el('label', { class: 'desk-check' }, atLogin, 'Demander à chaque connexion'),
      userHelp('Cochée : le PIN est demandé après la carte. Décochée : la carte suffit, le PIN ne sert qu\'à la connexion sans carte '
        + '(nom, prénom et PIN). Toujours cochée pour un administrateur et quand le code à la connexion est obligatoire (pour lui, '
        + 'ou pour son rôle dans les Règles du serveur).')));
  }
  const pin = el('input', { type: 'password', maxlength: '64', inputmode: 'numeric', autocomplete: 'new-password',
    placeholder: `${PIN_MIN} chiffres ou plus`, style: 'width:12em' });
  const define = el('button', { type: 'button', class: 'secondary', disabled: true, onclick: async () => {
    if (!pinValid(pin.value) || !pin.value) return;
    const value = pin.value;
    pin.value = '';
    patchUser({ pin: value }, 'PIN enregistré.');
  } }, 'Définir le PIN');
  pin.addEventListener('input', () => { define.disabled = !pin.value || !pinValid(pin.value); });
  pin.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); define.click(); } });
  parts.push(el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Nouveau PIN'), pin), define,
    el('button', { type: 'button', class: 'secondary', disabled: !user.has_pin || admin,
      onclick: () => patchUser({ pin: '' }, 'PIN supprimé.') }, 'Supprimer le PIN'),
    userHelp('Demandé après la carte si « Demander à chaque connexion » est cochée, et sert à la connexion sans carte. '
      + 'Obligatoire pour un administrateur ; pour les autres rôles, selon le réglage du rôle (Règles du serveur) ou le choix '
      + 'fait juste en dessous.')));
  if (!admin) {
    const modes = [];
    if (mode !== 'required') modes.push(el('button', { type: 'button', class: 'secondary', onclick: () => patchUser({ pin_mode: 'required' },
      'PIN obligatoire : choisi à la prochaine connexion s\'il n\'existe pas.') }, 'Rendre le PIN obligatoire'));
    if (mode !== 'login') modes.push(el('button', { type: 'button', class: 'secondary', onclick: () => patchUser({ pin_mode: 'login' },
      'PIN obligatoire et demandé à chaque connexion.') }, 'Obligatoire à chaque connexion'));
    if (mode !== 'disabled') modes.push(el('button', { type: 'button', class: 'danger-text', onclick: async () => {
      if (!await confirmDialog('Désactiver le PIN ?', 'Le PIN de cet utilisateur sera supprimé et ne lui sera plus demandé, même s\'il '
        + 'est obligatoire pour son rôle.', 'Désactiver le PIN', 'danger')) return;
      patchUser({ pin_mode: 'disabled' }, 'PIN désactivé.');
    } }, 'Désactiver le PIN'));
    if (mode) modes.push(el('button', { type: 'button', class: 'secondary', onclick: () => patchUser({ pin_mode: '' },
      'PIN selon le réglage de son rôle (Règles du serveur).') }, 'Selon le rôle'));
    parts.push(el('div', { class: 'desk-actions' }, ...modes,
      userHelp('Obligatoire : sans PIN, il le choisit à sa prochaine connexion. Obligatoire à chaque connexion : en plus, il est '
        + 'toujours demandé après la carte. Désactivé : jamais de PIN, même s\'il est obligatoire pour son rôle (Règles du serveur).')));
  }
  return userSection('Code PIN', ...parts);
}

// Passkeys : tant qu'il en a une, la connexion par nom et PIN lui est refusee sur le web ; les supprimer la retablit
function passkeysSection(user) {
  const count = user.passkeys || 0;
  if (!count) return userSection('Passkeys', el('p', { class: 'hint' }, 'Aucune passkey. Il en crée une lui-même dans les réglages du web.'));
  return userSection('Passkeys',
    el('p', {}, `${nb(count, 'passkey')} : connexion par nom et PIN désactivée sur le web (au poste et avec la carte, ça marche).`),
    el('div', { class: 'desk-actions' }, el('button', { type: 'button', class: 'danger-text', onclick: async () => {
      if (!await confirmDialog(count > 1 ? 'Supprimer ses passkeys ?' : 'Supprimer sa passkey ?',
        `Il se connectera de nouveau au web avec sa carte, ou son nom et son PIN.${state.user && state.user.matricule === user.matricule
          ? ' C\'est votre compte : le bureau vous demandera une nouvelle passkey.' : ''}`, 'Supprimer', 'danger')) return;
      patchUser({ delete_passkeys: true }, 'Passkeys supprimées : connexion par nom et PIN rétablie.');
    } }, count > 1 ? 'Supprimer les passkeys' : 'Supprimer la passkey'),
    userHelp('Créées par l\'utilisateur sur son téléphone ou son ordinateur. Elles remplacent le nom et le PIN ; les supprimer si le '
      + 'téléphone est perdu ou changé.')));
}

function webSessionsSection(user) {
  const count = user.web_sessions || 0;
  if (!count) return userSection('Connexions au web', el('p', { class: 'hint' }, 'Connecté au web sur aucun appareil.'));
  return userSection('Connexions au web', el('p', {}, `Connecté au web sur ${nb(count, 'appareil')}.`),
    el('div', { class: 'desk-actions' }, el('button', { type: 'button', class: 'danger-text', onclick: async () => {
      const own = state.user && state.user.matricule === user.matricule;
      if (!await confirmDialog('Déconnecter du web ?', `Il devra se reconnecter au web sur tous ses appareils.${own
        ? ' C\'est votre compte : ce navigateur aussi sera déconnecté.' : ''}`, 'Déconnecter', 'danger')) return;
      patchUser({ logout_web: true }, 'Déconnecté du web sur tous ses appareils.');
    } }, 'Déconnecter du web'),
    userHelp('Téléphone perdu ou prêté : le déconnecter du web sans renouveler sa carte. Le poste n\'est pas concerné. Il peut '
      + 'aussi le faire lui-même dans les réglages du web (Appareils connectés).')));
}

// Reglages personnels (ceux qu'il regle lui-meme au poste ou dans le ⚙ du web)
function userSettingsSection(user) {
  const volume = el('select', {}, el('option', { value: '' }, 'Volume par défaut du serveur'),
    ...SCANNER_VOLUMES.map(([value, label]) => el('option', { value: String(value) }, label)));
  volume.value = user.scanner_volume == null ? '' : String(user.scanner_volume);
  volume.addEventListener('change', () => patchUser({ scanner_volume: volume.value === '' ? null : Number(volume.value) },
    volume.value === '' ? 'Volume de la douchette : celui du serveur.' : 'Volume de la douchette enregistré.'));
  const prefs = (user.web_prefs_list || []).map((pref) => {
    const box = el('input', { type: 'checkbox', checked: !!pref.value });
    box.addEventListener('change', () => patchUser({ web_prefs: { [pref.name]: box.checked } }, 'Réglage enregistré.'));
    return el('div', { class: 'desk-field desk-field-check' }, el('label', { class: 'desk-check' }, box, pref.label));
  });
  return userSection('Réglages de l\'utilisateur',
    el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Volume de la douchette'), volume),
      userHelp('Repris à chacune de ses connexions sur un poste. Il le change aussi lui-même avec la douchette connectée ; par défaut, '
        + 'le volume choisi dans les Règles du serveur.')),
    prefs.length ? el('p', { class: 'hint' }, 'Web (il les choisit aussi lui-même dans ⚙ Réglages ; décocher « Explication de la vérif '
      + 'masquée » lui réaffiche l\'explication au début de sa prochaine vérif) :') : '', ...prefs);
}

// Notifications web permises par son role : decocher en coupe un pour lui, sur tous ses appareils
function notificationsSection(user) {
  const types = user.push_types || [];
  if (!types.length) return userSection('Notifications web', el('p', { class: 'hint' }, 'Réservées aux rôles gestion et admin.'));
  const boxes = types.map((type) => {
    const box = el('input', { type: 'checkbox', checked: !!type.enabled });
    box.addEventListener('change', () => {
      const disabled = types.filter((other) => (other.type === type.type ? !box.checked : !other.enabled)).map((other) => other.type);
      patchUser({ push_disabled: disabled }, null);
    });
    return el('div', { class: 'desk-field desk-field-check' }, el('label', { class: 'desk-check' }, box, type.label));
  });
  return userSection('Notifications web',
    el('p', { class: 'hint' }, `${user.push_devices ? `${nb(user.push_devices, 'appareil abonné', 'appareils abonnés')}.` : 'Aucun appareil abonné.'} `
      + 'Types permis à cet utilisateur ; il choisit ensuite les siens, appareil par appareil, dans le web (menu > Notifications).'),
    ...boxes);
}

// Carte de connexion : rendue et imprimee par le poste, badge renouvele a l'impression ; bloquer l'ancienne tout de suite
function badgeSection(user) {
  const passkey = user.passkeys > 0;
  const own = state.user && state.user.matricule === user.matricule;
  return userSection('Carte de connexion',
    el('p', {}, `Valable jusqu'au ${fmtDate(user.key_expires)}.`),
    passkey ? el('p', { class: 'hint' }, 'A une passkey : elle remplace la carte, pas besoin de la renouveler. Une carte sert encore au '
      + 'poste et aux tablettes partagées.') : '',
    own ? el('p', { class: 'desk-alert warn' }, 'C\'est votre carte : une nouvelle carte ferme aussi vos connexions au web, ce bureau '
      + 'compris (reconnexion avec votre passkey).') : '',
    el('div', { class: 'desk-actions' },
      el('button', { type: 'button', class: 'primary', disabled: user.active === false, onclick: async () => {
        if (!await confirmDialog(`Nouvelle carte pour ${fullName(user)} ?`, 'Le poste la rend et l\'imprime. Son ancienne carte ne marchera '
          + 'plus dès que le poste imprime la nouvelle, et ses connexions au web se ferment.', 'Envoyer au poste')) return;
        try {
          await deskPrint.send({ kind: 'card', matricule: user.matricule });
        } catch (e) {
          toast(e.message, true);
        }
      } }, 'Envoyer une nouvelle carte au poste'),
      user.active === false ? '' : deskPreviewButton(() => ({ kind: 'card', matricule: user.matricule }), { title: `Carte de ${fullName(user)}` }),
      el('button', { type: 'button', class: 'danger-text', onclick: async () => {
        if (!await confirmDialog('Bloquer sa carte tout de suite ?', 'Carte perdue ou volée : elle ne marchera plus, dès maintenant, et ses '
          + 'connexions au web se ferment. Envoyez ensuite une nouvelle carte au poste.', 'Bloquer la carte', 'danger')) return;
        try {
          const changed = await deskApi(`users/${encodeURIComponent(user.matricule)}/renew-key/`, {});
          storeUser(changed);
          toast('Carte bloquée : envoyez une nouvelle carte au poste.');
          renderUserFiche();
        } catch (e) {
          feedback.bad();
          toast(e.message, true);
        }
      } }, 'Bloquer la carte'),
      user.active === false ? el('span', { class: 'hint' }, 'Compte désactivé : réactivez-le pour lui imprimer une carte.') : ''),
    deskPrint.panel());
}

// Historique des connexions : lignes « Connexion » du journal, avec le moyen d'authentification, 50 par page
function loginsSection(user) {
  const box = el('div', { 'data-logins': user.matricule });
  paintLogins(box);
  return userSection('Historique des connexions', box);
}

function paintLogins(box) {
  const logins = usersView.logins;
  const rows = logins.for === box.dataset.logins ? logins.rows : [];
  const list = rows.length ? el('table', { class: 'desk-table' },
    el('thead', {}, el('tr', {}, el('th', {}, 'Date et heure'), el('th', {}, 'Moyen d\'authentification'))),
    el('tbody', {}, ...rows.map((row) => el('tr', {}, el('td', {}, fmtDateTime(row.at, { long: true })),
      el('td', {}, row.details && row.details.auth ? row.details.auth : el('span', { class: 'desk-muted' }, '(non noté)'))))))
    : el('p', { class: 'hint' }, logins.loading ? 'Chargement…' : 'Aucune connexion enregistrée.');
  box.replaceChildren(list, el('div', { class: 'desk-actions' },
    logins.more ? el('button', { type: 'button', class: 'secondary', disabled: logins.loading, onclick: () => loadLogins(true) }, 'Connexions plus anciennes') : '',
    el('button', { type: 'button', class: 'secondary', disabled: logins.loading, onclick: () => loadLogins(false, true) }, icon('refresh'), 'Actualiser'),
    userHelp('Chaque connexion réussie, notée aussi au journal des opérations (type « Connexion », jamais annulable). Web : passkey, '
      + 'carte, nom + PIN, QR code de dépannage… Poste principal : carte ou PIN. Poste distant : en plus le nom de sa clé API.')));
}

async function loadLogins(older, again = false) {
  const editing = usersView.editing;
  if (!editing || !editing.matricule) return;
  const matricule = editing.matricule;
  const logins = usersView.logins;
  if (!older && !again && logins.for === matricule) return;
  if (logins.loading && logins.for === matricule) return;
  if (!older) usersView.logins = { for: matricule, rows: [], more: false, loading: true };
  else logins.loading = true;
  const current = usersView.logins;
  const paint = () => {
    const box = usersView.split && usersView.split.node.querySelector(`[data-logins="${CSS.escape(matricule)}"]`);
    if (box) paintLogins(box);
  };
  paint();
  let path = `operations/?kind=login&limit=50&by=${encodeURIComponent(`M:${matricule}`)}`;
  if (older && current.rows.length) path += `&before=${current.rows[current.rows.length - 1].id}`;
  try {
    const data = await deskApi(path);
    if (usersView.logins !== current) return; // autre personne choisie entre-temps
    current.rows.push(...(data.operations || []));
    current.more = !!data.more;
  } catch (e) {
    toast(`Connexions : ${e.message}`, true);
  } finally {
    current.loading = false;
    paint();
  }
}

// ------------------------------------------------------------------------------------------------
// Cartes d'invites

const GUEST_ORDER = { active: 0, unused: 1, expired: 2, expired_unused: 3, disabled: 4 };

function guestWhen(card) {
  if (card.state === 'active') return `jusqu'à ${fmtDateTime(card.expires)}`;
  if (card.state === 'unused') return card.activate_before ? `à activer avant ${fmtDateTime(card.activate_before)}`
    : `à utiliser avant le ${fmtDate(card.key_expires)}`;
  if (card.state === 'expired') return `le ${fmtDateTime(card.expires)}`;
  return '';
}

const GUEST_COLUMNS = [
  { key: 'state', label: 'État', sort: 'number', value: (card) => GUEST_ORDER[card.state] ?? 9,
    render: (card) => el('span', {}, el('span', { class: `desk-tag ${card.state === 'active' ? 'ok' : ''}` }, card.state_label),
      guestWhen(card) ? el('span', { class: 'hint' }, ` ${guestWhen(card)}`) : '') },
  { key: 'matricule', label: 'Carte', value: (card) => `${card.matricule} ${card.comment || ''}`,
    render: (card) => el('span', {}, el('span', { class: 'desk-mono' }, card.matricule),
      card.comment ? el('span', { class: 'hint' }, ` ${card.comment}`) : '') },
  { key: 'name', label: 'Invité', value: (card) => `${card.name || ''} ${card.antenna || ''}`,
    render: (card) => (card.name ? el('span', {}, card.name, card.antenna ? el('span', { class: 'hint' }, ` · ${card.antenna}`) : '')
      : el('span', { class: 'desk-muted' }, '(nom à la 1re connexion)')) },
  { key: 'hours', label: 'Durée', align: 'right', sort: 'number', value: (card) => card.hours, render: (card) => `${card.hours} h` },
  { key: 'created_by', label: 'Créée par', value: (card) => card.created_by || '' },
  { key: 'created', label: 'Le', sort: 'date', value: (card) => card.created || '', render: (card) => fmtDate(card.created) },
];

function selectGuestRow() {
  if (usersView.table && usersView.tab === 'invites') usersView.table.select(usersView.target && usersView.target !== 'new' ? [usersView.target] : []);
}

function buildGuestsPane() {
  const bar = el('div', { class: 'desk-list-bar' },
    el('button', { type: 'button', class: 'primary', onclick: () => deskGo(usersPath('invites', 'new')) }, 'Nouvelles cartes'),
    el('button', { type: 'button', class: 'secondary', onclick: async () => { await loadGuests(); renderUsersScreen(); } }, icon('refresh'), 'Actualiser'));
  const table = deskTable({
    columns: GUEST_COLUMNS, rows: usersView.guests, rowId: (card) => card.matricule, multi: false, sortKey: 'state',
    placeholder: 'Chercher une carte (numéro, invité, antenne, commentaire) ou scannez-la…',
    empty: usersView.guestsError ? `Cartes indisponibles : ${usersView.guestsError}` : usersView.guestsLoaded ? 'Aucune carte d\'invité.' : 'Chargement…',
    rowClass: (card) => (card.state === 'active' || card.state === 'unused' ? '' : 'off'),
    onSelect: (rows, card) => { if (card) deskGo(usersPath('invites', card.matricule), { quiet: true }); if (card) { usersView.target = card.matricule; renderGuestFiche(); } },
  });
  usersView.table = table;
  const split = deskSplit({ list: el('div', { class: 'desk-list-box' }, bar, table.node), id: 'users-guests',
    empty: 'Choisissez une carte pour la modifier, ou « Nouvelles cartes ».' });
  usersView.split = split;
  return split.node;
}

function renderGuestFiche() {
  const split = usersView.split;
  if (!split || usersView.tab !== 'invites') return;
  const target = usersView.target;
  if (target === 'new') { split.showFiche(...newGuestsFiche()); return; }
  const card = usersView.guests.find((row) => row.matricule === target);
  if (!card) { split.clearFiche(); return; }
  split.showFiche(...guestFiche(card));
}

// Texte d'introduction du poste
const GUEST_INTRO = 'Pour les secouristes d\'une autre antenne sans compte : imprimez quelques cartes à l\'avance et laissez-les aux '
  + 'équipes. L\'invité scanne la carte, donne son nom et son prénom à la première connexion, avec son antenne ; elle vaut ensuite '
  + 'la durée choisie. Rôle secouriste, sans code PIN. Une carte se désactive à tout moment, même déjà activée (l\'invité est '
  + 'déconnecté). Le numéro d\'une carte jamais activée se reprend ; un invité qui revient se réactive, avec une carte à son nom si besoin.';

function newGuestsFiche() {
  const g = usersView.guestForm;
  const count = el('input', { type: 'number', min: '1', max: String(GUEST_MAX_CARDS), value: String(g.count), style: 'width:6em' });
  count.addEventListener('input', () => { g.count = Math.min(GUEST_MAX_CARDS, Math.max(1, Number.parseInt(count.value, 10) || 1)); });
  const hours = el('input', { type: 'number', min: '1', max: String(GUEST_HOURS_MAX), step: '12', value: String(g.hours), style: 'width:6em' });
  hours.addEventListener('input', () => { g.hours = Math.min(GUEST_HOURS_MAX, Math.max(1, Number.parseInt(hours.value, 10) || 1)); });
  const comment = el('input', { type: 'text', maxlength: String(GUEST_COMMENT_MAX), value: g.comment, placeholder: 'facultatif, ex. rangées dans le VPS au cas où' });
  comment.addEventListener('input', () => { g.comment = comment.value; });
  const send = el('button', { type: 'button', class: 'primary', onclick: async () => {
    send.disabled = true;
    try {
      const data = await deskApi('users/guests/', { count: g.count, guest_hours: g.hours, comment: g.comment.trim() });
      feedback.good();
      toast(`${data.print ? data.print.what : 'Cartes demandées'} : envoyées au poste, créées à l'impression.`);
      g.comment = '';
      deskPrint.load().catch(() => {});
      renderGuestFiche();
    } catch (e) {
      feedback.bad();
      toast(e.message, true);
    } finally {
      send.disabled = false;
    }
  } }, 'Envoyer les cartes au poste');
  return [deskFicheHead('Nouvelles cartes d\'invités'), el('div', { class: 'desk-form' },
    el('p', { class: 'hint' }, GUEST_INTRO),
    userSection('Nouvelles cartes',
      el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Nombre de cartes'), count)),
      el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Durée (heures)'), hours),
        userHelp(`Durée de validité après la première connexion. Par défaut, celle des Règles du serveur (${usersView.guestHours} h) ; elle `
          + 'se change aussi carte par carte.')),
      el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Commentaire'), comment),
        userHelp('Note pour les admins, la même pour toutes les cartes créées ici : où elles sont rangées, pour qui... L\'invité ne la voit pas.')),
      el('p', { class: 'hint' }, 'Le poste crée les cartes au moment où il les imprime : leur clé n\'est connue que de lui.'),
      el('div', { class: 'desk-form-foot' }, send)),
    deskPrint.panel())];
}

async function guestAction(card, body, done) {
  try {
    const data = await deskApi(`users/guests/${encodeURIComponent(card.matricule)}/`, body);
    feedback.good();
    toast(data.print ? `${done} Envoyée au poste : faite à l'impression.` : done);
    if (data.print) deskPrint.load().catch(() => {});
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
  }
  await loadGuests();
  renderUsersScreen();
}

async function patchGuest(card, body, done) {
  try {
    await deskPatch(`users/${encodeURIComponent(card.matricule)}/`, body);
    toast(done);
  } catch (e) {
    feedback.bad();
    toast(e.message, true);
  }
  await loadGuests();
  renderUsersScreen();
}

function guestFiche(card) {
  const open = card.state === 'active' || card.state === 'unused';
  const activated = !!card.activated;
  const sections = [];
  sections.push(userSection('Carte',
    el('p', {}, `${card.state_label}${guestWhen(card) ? `, ${guestWhen(card)}` : ''}.`),
    el('p', { class: 'hint' }, `${card.hours} h après la 1re connexion. Créée ${fmtOn(card.created)}${card.created_by ? ` par ${card.created_by}` : ''}.`),
    card.name ? el('p', {}, `Invité : ${card.name}${card.antenna ? `, antenne ${card.antenna}` : ''}${activated ? ` (activée ${fmtOn(card.activated)})` : ''}.`) : ''));
  if (open) {
    const hours = el('input', { type: 'number', min: '1', max: String(GUEST_HOURS_MAX), step: '12', value: String(card.hours), style: 'width:6em' });
    sections.push(userSection('Durée',
      el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Heures après la 1re connexion'), hours),
        el('button', { type: 'button', class: 'secondary', onclick: () => {
          const value = Math.min(GUEST_HOURS_MAX, Math.max(1, Number.parseInt(hours.value, 10) || 1));
          patchGuest(card, { guest_hours: value }, 'Durée de la carte enregistrée.');
        } }, 'Enregistrer'))));
  }
  const comment = el('input', { type: 'text', maxlength: String(GUEST_COMMENT_MAX), value: card.comment || '', placeholder: 'ex. rangée dans le VPS au cas où' });
  sections.push(userSection('Commentaire',
    el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Note des admins (vide : effacée)'), comment),
      el('button', { type: 'button', class: 'secondary', onclick: () => patchGuest(card, { comment: comment.value.trim() },
        comment.value.trim() ? 'Commentaire enregistré.' : 'Commentaire effacé.') }, 'Enregistrer'))));
  if (!activated && card.state !== 'unused') {
    sections.push(userSection('Reprendre le numéro',
      el('p', { class: 'hint' }, 'Carte jamais activée : nouvelle carte sous ce numéro (rien dans l\'historique ne le porte). Le poste '
        + 'l\'imprime ; l\'ancienne carte ne marche plus dès cette impression.'),
      el('button', { type: 'button', class: 'primary', onclick: async () => {
        if (!await confirmDialog(`Reprendre le numéro ${card.matricule} ?`, 'Une nouvelle carte part au poste ; l\'ancienne ne marchera plus.',
          'Reprendre le numéro')) return;
        guestAction(card, { action: 'reuse' }, 'Numéro repris.');
      } }, 'Reprendre le numéro')));
  } else if (activated && card.state !== 'active') {
    const hours = el('input', { type: 'number', min: '1', max: String(GUEST_HOURS_MAX), step: '12', value: String(card.hours), style: 'width:6em' });
    const newCard = el('input', { type: 'checkbox', checked: true });
    sections.push(userSection('Réactiver (invité qui revient)',
      el('div', { class: 'desk-field' }, el('label', {}, el('span', {}, 'Nouvelle période (heures)'), hours)),
      el('div', { class: 'desk-field desk-field-check' }, el('label', { class: 'desk-check' }, newCard, 'Imprimer une carte à son nom'),
        userHelp('Nouvelle carte avec son nom, son prénom et la mention invité, imprimée au poste ; l\'ancienne ne marchera plus. La période '
          + 'commence alors à l\'impression. Décochée, il garde sa carte et la période commence tout de suite.')),
      el('button', { type: 'button', class: 'primary', onclick: () => {
        const value = Math.min(GUEST_HOURS_MAX, Math.max(1, Number.parseInt(hours.value, 10) || 1));
        guestAction(card, { action: 'reactivate', guest_hours: value, new_card: newCard.checked }, `Carte réactivée pour ${value} h.`);
      } }, 'Réactiver')));
  }
  if (open) {
    sections.push(userSection('Désactiver',
      el('button', { type: 'button', class: 'danger-text', onclick: async () => {
        if (!await confirmDialog('Désactiver cette carte ?', card.state === 'active' ? 'L\'invité est déconnecté tout de suite.'
          : 'Elle ne marchera plus.', 'Désactiver', 'danger')) return;
        patchGuest(card, { active: false }, 'Carte désactivée.');
      } }, 'Désactiver la carte')));
  }
  return [deskFicheHead(`Carte d'invité ${card.matricule}`, card.comment || ''), el('div', { class: 'desk-form' }, ...sections,
    deskPrint.panel())];
}

// ------------------------------------------------------------------------------------------------
// Ecran

function openUsersRoute() {
  if (usersView.tab === 'secouristes') {
    const editing = usersView.editing;
    if (usersView.target) showUser(usersView.target);
    else if (editing) deskGo(`users/secouristes/${editing.matricule || 'new'}`, { replace: true, quiet: true });
  }
}

deskScreen('users', {
  render(root, rest) {
    const route = parseUsersRest(rest);
    usersView.root = root;
    usersView.tab = route.tab;
    usersView.target = route.target;
    renderUsersScreen();
    if (!isDeskAdmin()) return;
    if (route.tab === 'invites') {
      loadGuests().then(() => { if (usersView.root === root && root.isConnected) renderUsersScreen(); });
      return;
    }
    if (route.tab !== 'secouristes') return;
    if (usersView.loaded) openUsersRoute();
    loadUsers().then(() => {
      if (usersView.root !== root || !root.isConnected) return;
      if (usersView.error) toast(`Comptes : ${usersView.error}`, true);
      const editing = usersView.editing;
      if (editing && editing.matricule && !userChanges().length && usersView.byM.has(editing.matricule)) openUserForm(usersView.byM.get(editing.matricule));
      renderUsersScreen();
      openUsersRoute();
    });
  },
  update(rest) {
    const route = parseUsersRest(rest);
    if (!usersView.root || !usersView.root.isConnected || route.tab !== usersView.tab || !isDeskAdmin()) return false;
    usersView.target = route.target;
    if (route.tab === 'secouristes' && usersView.loaded) showUser(route.target);
    else if (route.tab === 'invites') { selectGuestRow(); renderGuestFiche(); }
    return true;
  },
  // carte scannee : sa fiche (compte, ou carte d'invite)
  scan(scan) {
    if (scan.kind !== 'user' || !isDeskAdmin()) return false;
    if (usersView.guests.some((card) => card.matricule === scan.id)) { deskGo(usersPath('invites', scan.id)); return true; }
    if (usersView.byM.has(scan.id)) {
      if (usersView.tab === 'secouristes') showUser(scan.id); else deskGo(usersPath('secouristes', scan.id));
      return true;
    }
    return false;
  },
  escape() {
    if (usersView.tab === 'secouristes' && usersView.editing) { showUser(''); return true; }
    if (usersView.tab === 'invites' && usersView.target) { deskGo(usersPath('invites')); return true; }
    return false;
  },
});

// Ctrl+S : enregistrer la fiche ouverte
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return;
  const screen = deskCurrentScreen();
  if (!screen || screen.id !== 'users' || !usersView.editing || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  saveUser();
});

window.addEventListener('beforeunload', (event) => {
  if (userChanges().length) { event.preventDefault(); event.returnValue = ''; }
});

// « Aller à... » (Ctrl+K) : les comptes et les cartes d'invites (admins)
deskGotoSources.push((query) => (query && isDeskAdmin() && usersView.loaded ? usersView.list.map((user) => ({
  label: `👤 ${fullName(user)}`, hint: `${user.matricule}, ${roleLabel(user.role)}`,
  run: () => deskGo(usersPath('secouristes', user.matricule)),
})) : []));
deskGotoSources.push((query) => (isDeskAdmin() ? [
  { label: '👤 Nouvel utilisateur', hint: 'Utilisateurs', run: () => deskGo(usersPath('secouristes', 'new')) },
  { label: '🎫 Nouvelles cartes d\'invités', hint: 'Utilisateurs', run: () => deskGo(usersPath('invites', 'new')) },
] : []));
