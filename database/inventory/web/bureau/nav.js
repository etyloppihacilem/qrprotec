/* QRProtec - bureau : ecrans, barre laterale, adresses, raccourcis.
 *
 * Un ecran par domaine du mode gestion du poste. Chacun a son adresse (/bureau#items, /bureau#items/<id> pour une
 * fiche) : on ouvre deux onglets cote a cote, le retour du navigateur revient a l'ecran d'avant. Un domaine pas
 * encore fait montre ce qui viendra (« bientôt ») ; son fichier (web/bureau/<domaine>.js) le remplace en appelant
 * deskScreen(id, { render, update, scan, escape }) :
 *   render(root, rest) : dessine l'ecran dans root (rest : ce qui suit « # id / » dans l'adresse)
 *   update(rest) : meme ecran, autre fiche ; true si fait (sinon render de nouveau)
 *   scan(scan, entry) : code recu pendant que l'ecran est ouvert (scan-input.js) ; true s'il le prend
 *   escape() : Echap hors d'un champ (fermer la fiche...) ; true si fait
 *
 * Raccourcis, comme au poste (app/src/app/app.cpp, assign_shortcuts) : F1 pile de scans, F5 Gestion de la TECH,
 * F6 Stock, F7 Items, F8 Lots, F9 Reception, F10 Etiquettes, F12 Administration (Reglages au poste). F11 reste au
 * navigateur (plein ecran ; au poste, les Signalements, deja sur le web). Ctrl+K : « Aller à... ». Echap : ferme la
 * fiche ou la fenetre ouverte ; Entree : ouvre la ligne choisie d'une liste, valide une fenetre.
 */
'use strict';

const DESK_DOMAINS = [
  { id: 'tech', title: 'TECH', icon: '🛠', key: 'F5', poste: 'Gestion de la TECH',
    soon: ['Tâches par priorité et rappels', 'À venir (péremptions, révisions, commandes)', 'Tableau de bord', 'Signalements'] },
  { id: 'lots', title: 'Lots', icon: '🎒', key: 'F8', poste: 'Lots et Types de lots',
    soon: ['État des lots et fiche', 'Nouveau lot, contenu propre, emplacements', 'Clé du lot, scellé, étiquettes du lot', 'Types de lots, contenu attendu, couverture'] },
  // rempli par lot-types.js
  { id: 'lot-types', title: 'Types de lots', icon: '🗂', key: '', poste: 'Types de lots',
    soon: ['Types de lots, contenu attendu, couverture'] },
  { id: 'items', title: 'Items', icon: '🩹', key: 'F7', poste: 'Items',
    soon: ['Tous les items, filtres et sélection multiple', 'Modifier en groupe, désactiver (rappel produit), scinder', 'Entretien : révisions et désinfections'] },
  // rempli par item-types.js
  { id: 'item-types', title: 'Types d\'items', icon: '📋', key: '', poste: 'Items › Types d\'items',
    soon: ['Types d\'items et sous-types'] },
  { id: 'stock', title: 'Stock', icon: '📦', key: 'F6', poste: 'Stock',
    soon: ['État du stock et minimums', 'Projection et péremptions', 'Vérif de la réserve à la douchette'] },
  { id: 'reception', title: 'Réception', icon: '📥', key: 'F9', poste: 'Réception',
    soon: ['Nouvelle réception au scan ou à la main', 'Paquets fermés', 'Rangement proposé', 'Réceptions passées'] },
  { id: 'commandes', title: 'Commandes', icon: '🛒', key: '', poste: 'Commandes fournisseurs',
    soon: ['Fournisseurs', 'Commandes : nouvelle, modifier, clore', 'Suggestions par fournisseur', 'Statistiques et prix'] },
  { id: 'etiquettes', title: 'Étiquettes', icon: '🏷', key: 'F10', poste: 'Éditeur d\'étiquettes',
    soon: ['Réimprimer les étiquettes d\'items, de lots, de clés'] },
  // rempli par label-editor.js
  { id: 'editeur', title: 'Éditeur d\'étiquettes', icon: '✏', key: '', poste: 'Éditeur d\'étiquettes',
    soon: ['Toutes les étiquettes', 'Modifier un modèle', 'Modèle de chaque usage'] },
  { id: 'impression', title: 'Impression', icon: '🖨', key: '', poste: 'Impressions et consommables',
    soon: ['Files d\'impression du poste', 'Compteur d\'impressions et consommables', 'Étiquettes perdues'] },
  // rempli par users.js (admins)
  { id: 'users', title: 'Utilisateurs', icon: '👥', key: '', poste: 'Administration › Utilisateurs',
    soon: ['Utilisateurs et cartes d\'invités'] },
  { id: 'admin', title: 'Administration', icon: '⚙', key: 'F12', poste: 'Administration',
    soon: ['Règles du serveur, notifications', 'Documentation'] },
];

const deskScreens = new Map(); // id -> definition (ordre de la barre laterale)
let deskStarted = false;       // bureau affiche (boot.js, showDesk)
let deskCurrent = null;        // { id, rest, screen }

function deskScreen(id, def) {
  const before = deskScreens.get(id) || {};
  // un ecran rempli par son fichier n'est plus « bientôt »
  deskScreens.set(id, { ...before, ...(def.render && def.placeholder === undefined ? { placeholder: false } : {}), ...def, id });
  if (deskStarted) renderNav();
}

// Domaines du poste, « bientôt » tant que leur fichier ne les a pas remplis
deskScreen('scans', { title: 'Scans', icon: '📷', key: 'F1' }); // rempli par scans.js
for (const domain of DESK_DOMAINS) deskScreen(domain.id, { ...domain, render: (root) => renderSoon(root, domain), placeholder: true });

function renderSoon(root, domain) {
  root.replaceChildren(el('div', { class: 'desk-page desk-soon' },
    el('p', { class: 'desk-soon-tag' }, 'Bientôt'),
    el('h2', {}, `${domain.icon} ${domain.title}`),
    el('p', {}, `Cet écran reprendra la fenêtre « ${domain.poste} » du poste${domain.key ? ` (${domain.key})` : ''} :`),
    el('ul', {}, ...domain.soon.map((line) => el('li', {}, line))),
    el('p', { class: 'hint' }, 'En attendant : le poste, ou la version téléphone pour ce qui y est déjà (fiches, Gestion de la TECH).'),
    el('a', { class: 'button-link', href: new URL('./', document.baseURI).href, target: 'qrprotec-fiche' }, 'Ouvrir la version téléphone ↗')));
}

const deskCurrentScreen = () => (deskCurrent ? deskCurrent.screen : null);

// ------------------------------------------------------------------------------------------------
// Adresses : #<ecran>[/<suite>]

function deskRoute() {
  const hash = decodeURIComponent(location.hash.replace(/^#/, ''));
  const slash = hash.indexOf('/');
  const id = slash < 0 ? hash : hash.slice(0, slash);
  return { id: deskScreens.has(id) ? id : 'scans', rest: slash < 0 ? '' : hash.slice(slash + 1) };
}

// Va a l'ecran `path` (« items/abc ») : nouvelle entree de l'historique (replace : la remplace). quiet : l'adresse
// seule change, l'ecran l'a deja affiche (fiche choisie dans sa liste)
function deskGo(path, { replace = false, quiet = false } = {}) {
  const url = `#${path}`;
  if (location.hash !== url) {
    if (replace) history.replaceState({ desk: true }, '', url);
    else history.pushState({ desk: true }, '', url);
  }
  if (quiet && deskCurrent) { deskCurrent.rest = deskRoute().rest; return; }
  showRoute();
}

function showRoute(force = false) {
  if (!deskStarted || $('#desk').hidden) return;
  const { id, rest } = deskRoute();
  if (!force && deskCurrent && deskCurrent.id === id && deskCurrent.rest === rest) return;
  const screen = deskScreens.get(id);
  const root = $('#desk-screen');
  const same = !force && deskCurrent && deskCurrent.id === id;
  deskCurrent = { id, rest, screen };
  if (!(same && screen.update && screen.update(rest))) {
    root.replaceChildren();
    root.scrollTop = 0;
    screen.render(root, rest);
  }
  $('#desk-title').textContent = `${screen.icon || ''} ${screen.title}`.trim();
  document.title = `${screen.title} · QRprotec bureau`;
  for (const button of document.querySelectorAll('#desk-nav button')) {
    button.classList.toggle('active', button.dataset.screen === id);
    if (button.dataset.screen === id) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
}
window.addEventListener('popstate', () => showRoute());
window.addEventListener('hashchange', () => showRoute());

function renderNav() {
  const list = $('#desk-nav');
  if (!list) return;
  list.replaceChildren(...[...deskScreens.values()].filter((screen) => !screen.extra).map((screen) => el('li', {},
    el('button', { type: 'button', 'data-screen': screen.id, class: deskCurrent && deskCurrent.id === screen.id ? 'active' : '',
      onclick: () => deskGo(screen.id) },
    el('span', { class: 'desk-nav-icon', 'aria-hidden': 'true' }, screen.icon || ''),
    el('span', { class: 'desk-nav-title' }, screen.title),
    screen.placeholder ? el('span', { class: 'desk-nav-soon' }, 'bientôt') : '',
    screen.key ? el('kbd', {}, screen.key) : ''))));
}

// ------------------------------------------------------------------------------------------------
// « Aller à... » (Ctrl+K), comme au poste : ecrans, scans de la pile, code saisi, actions. Un domaine ajoute ses
// propres resultats (lots, items...) avec deskGotoSources.push((query) => [{ label, hint, run }]).

const deskGotoSources = [];
const normalizeText = (value) => String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

deskGotoSources.push((query) => [...deskScreens.values()].map((screen) => ({
  label: `${screen.icon || ''} ${screen.title}`.trim(), hint: screen.key || (screen.placeholder ? 'bientôt' : ''),
  run: () => deskGo(screen.id),
})));
deskGotoSources.push((query) => (query ? deskScans.slice(0, 50).filter((entry) => entry.name).map((entry) => ({
  label: `${entry.name}`, hint: `${entry.kind}, scanné à ${entry.at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
  run: () => deskGo(`scans/${entry.id}`),
})) : []));
deskGotoSources.push(() => [
  { label: '📱 Téléphone douchette', hint: PHONE_WORDS[phone.status] || '', run: () => deskGo('douchette') },
  { label: 'Ouvrir la version téléphone', hint: 'autre onglet', run: () => window.open(new URL('./', document.baseURI).href, 'qrprotec-fiche') },
  { label: 'Se déconnecter', hint: '', run: () => askLogout() },
]);

function gotoResults(query) {
  const words = normalizeText(query).split(/\s+/).filter(Boolean);
  const rows = [];
  // un code complet (etiquette, URL) : le traiter comme un scan
  // (pas un mot seul, que la lecture des codes prendrait pour un matricule de carte)
  const scan = query.trim() ? parseCode(query.trim()) : null;
  if (scan && scan.kind !== 'unknown' && !(scan.kind === 'user' && scan.code === scan.id)) {
    rows.push({ label: `Code : ${query.trim()}`, hint: 'comme un scan', run: () => deskScanInput(query, 'typed') });
  }
  for (const source of deskGotoSources) {
    for (const row of source(query.trim())) {
      const text = normalizeText(`${row.label} ${row.hint || ''}`);
      if (words.every((word) => text.includes(word))) rows.push(row);
    }
  }
  return rows.slice(0, 30);
}

function openGoto() {
  const dialog = $('#desk-goto');
  if (dialog.open) { dialog.close(); return; }
  const input = $('#desk-goto-input');
  const list = $('#desk-goto-list');
  let rows = [];
  let index = 0;
  const render = () => {
    rows = gotoResults(input.value);
    index = Math.min(index, Math.max(0, rows.length - 1));
    list.replaceChildren(...(rows.length ? rows.map((row, i) => el('li', { class: i === index ? 'active' : '', role: 'option',
      'aria-selected': i === index ? 'true' : 'false', onclick: () => run(i), onmousemove: () => { if (index !== i) { index = i; paint(); } } },
    el('span', {}, row.label), row.hint ? el('kbd', {}, row.hint) : '')) : [el('li', { class: 'desk-empty' }, 'Rien ne correspond.')]));
  };
  const paint = () => [...list.children].forEach((li, i) => {
    li.classList.toggle('active', i === index);
    li.setAttribute('aria-selected', i === index ? 'true' : 'false');
  });
  const run = (i) => {
    const row = rows[i];
    dialog.close();
    if (row) row.run();
  };
  input.value = '';
  index = 0;
  input.oninput = () => { index = 0; render(); };
  input.onkeydown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      index = Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      paint();
      const active = list.children[index];
      if (active) active.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(index);
    }
  };
  render();
  dialog.showModal();
  input.focus();
}

// ------------------------------------------------------------------------------------------------
// Clavier

const editable = (target) => target instanceof Element
  && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');

document.addEventListener('keydown', (event) => {
  if (!deskStarted || $('#desk').hidden) return;
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && !event.altKey && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openGoto();
    return;
  }
  if (document.querySelector('dialog[open]')) return; // fenetre ouverte : Echap et Entree sont a elle
  if (/^F\d{1,2}$/.test(event.key) && !ctrl && !event.altKey && !event.shiftKey) {
    const screen = [...deskScreens.values()].find((row) => row.key === event.key);
    if (screen) {
      event.preventDefault();
      deskGo(screen.id);
    }
    return;
  }
  if (event.key === 'Escape' && !editable(event.target)) {
    const screen = deskCurrentScreen();
    if (screen && screen.escape && screen.escape()) event.preventDefault();
  }
});

async function askLogout() {
  if (!state.user) return;
  if (await confirmDialog(`Déconnecter ${state.user.prenom} ?`, 'Ce navigateur sera déconnecté (bureau et version téléphone).', 'Se déconnecter')) {
    logout();
  }
}
