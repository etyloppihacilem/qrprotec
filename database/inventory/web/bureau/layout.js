/* QRProtec - bureau : zone en deux volets, liste a gauche et fiche a droite (comme les fenetres du poste).
 *
 * deskSplit({ list, empty, id }) -> { node, showFiche(content), clearFiche(), ficheShown() }
 *   list : contenu du volet de gauche (souvent un deskTable) ; empty : texte du volet de droite sans fiche ;
 *   id : nom sous lequel la largeur choisie est gardee (une par ecran).
 * La separation se tire a la souris (ou fleches gauche/droite une fois active) ; double-clic : largeur par defaut.
 */
'use strict';

const SPLIT_DEFAULT = 0.55; // part de la liste
const STORAGE_SPLIT = 'qrprotec.bureau.split.';

function deskSplit({ list, empty = 'Choisissez une ligne pour voir sa fiche.', id = '' }) {
  const stored = () => {
    try { return Number(localStorage.getItem(STORAGE_SPLIT + id)) || SPLIT_DEFAULT; } catch (e) { return SPLIT_DEFAULT; }
  };
  let ratio = Math.min(0.8, Math.max(0.2, stored()));
  const left = el('section', { class: 'desk-pane desk-list' }, list);
  const right = el('section', { class: 'desk-pane desk-fiche', 'aria-live': 'polite' });
  const handle = el('div', { class: 'desk-splitter', role: 'separator', tabindex: '0', 'aria-orientation': 'vertical',
    'aria-label': 'Largeur de la liste', title: 'Tirer pour changer la largeur (double-clic : par défaut)' });
  const node = el('div', { class: 'desk-split' }, left, handle, right);

  const apply = () => {
    node.style.setProperty('--desk-split', `${(ratio * 100).toFixed(1)}%`);
    handle.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  };
  const keep = () => { try { localStorage.setItem(STORAGE_SPLIT + id, String(ratio)); } catch (e) { /* ignore */ } };

  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const box = node.getBoundingClientRect();
    const moveTo = (x) => { ratio = Math.min(0.8, Math.max(0.2, (x - box.left) / box.width)); apply(); };
    const move = (e) => moveTo(e.clientX);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      keep();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
  handle.addEventListener('dblclick', () => { ratio = SPLIT_DEFAULT; apply(); keep(); });
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    ratio = Math.min(0.8, Math.max(0.2, ratio + (event.key === 'ArrowLeft' ? -0.03 : 0.03)));
    apply();
    keep();
  });

  let shown = false;
  function clearFiche() {
    shown = false;
    right.replaceChildren(el('p', { class: 'desk-empty' }, empty));
  }
  apply();
  clearFiche();
  return {
    node,
    showFiche(...content) { shown = true; right.replaceChildren(...content); right.scrollTop = 0; },
    clearFiche,
    ficheShown: () => shown,
  };
}

// En-tete d'une fiche : titre, sous-titre et boutons
function deskFicheHead(title, subtitle = '', ...buttons) {
  return el('header', { class: 'desk-fiche-head' },
    el('div', {}, el('h2', {}, title), subtitle ? el('p', { class: 'hint' }, subtitle) : ''),
    buttons.length ? el('div', { class: 'desk-fiche-buttons' }, ...buttons) : '');
}
