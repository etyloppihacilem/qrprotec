/* QRProtec - front web : champs de recherche avec suggestions (types, lots, secouristes). */
'use strict';

// Recherche avec suggestions sur telephone : le clavier cachait le champ et ses suggestions. Au focus, le champ
// remonte en haut de la partie visible (visualViewport) et la liste des suggestions s'arrete au-dessus du clavier.
// Une suggestion se choisit au relache du doigt sans glisser : on fait defiler la liste au doigt sans rien choisir
// ni fermer le clavier (avant, le simple appui choisissait ce qu'on touchait pour faire defiler).
function pickerTouch(input, results) {
  const viewport = window.visualViewport;
  const fit = () => {
    const box = input.parentElement;
    if (document.activeElement !== input || !box) return;
    const top = viewport ? viewport.offsetTop : 0;
    const height = viewport ? viewport.height : window.innerHeight;
    const keyboard = window.innerHeight - height > 80;
    // place sous le champ pour pouvoir le remonter meme en bas de page (cachee sous le clavier)
    box.classList.toggle('picker-open', keyboard);
    if (keyboard) {
      const rect = input.getBoundingClientRect();
      // la page defile dans un conteneur (#home-pages), pas dans la fenetre
      let scroller = box.parentElement;
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      // juste sous le haut visible : celui de la partie visible, ou du conteneur (sous la barre du haut)
      const goal = Math.max(top, scroller ? scroller.getBoundingClientRect().top : 0) + 8;
      if (Math.abs(rect.top - goal) > 4) (scroller || window).scrollBy(0, rect.top - goal);
    }
    const bottom = input.getBoundingClientRect().bottom;
    results.style.maxHeight = keyboard ? `${Math.max(120, top + height - bottom - 10)}px` : '';
  };
  input.addEventListener('focus', () => {
    fit();
    setTimeout(fit, 300);
    setTimeout(fit, 700);
  });
  input.addEventListener('blur', () => {
    if (input.parentElement) input.parentElement.classList.remove('picker-open');
    results.style.maxHeight = '';
  });
  if (viewport) viewport.addEventListener('resize', fit);
}

// Croix au bout d'un champ de recherche, visible pendant la saisie : ferme les suggestions et le clavier du telephone
// pour sortir du champ facilement. L'appui ne retire pas le focus (sinon la croix disparaitrait avant le click).
function pickerClose(input, onClose) {
  const button = el('button', { type: 'button', class: 'picker-close', 'aria-label': 'Fermer la recherche', title: 'Fermer',
    tabindex: '-1', onmousedown: (event) => event.preventDefault(),
    onclick: () => { input.value = ''; onClose(); input.blur(); } }, '✕');
  input.addEventListener('focus', () => { if (input.parentElement) input.parentElement.classList.add('picker-focus'); });
  input.addEventListener('blur', () => { if (input.parentElement) input.parentElement.classList.remove('picker-focus'); });
  return button;
}

// Element d'une liste de suggestions : choisi au « click » (souris ou doigt), que le navigateur n'envoie pas quand
// le doigt a fait defiler la liste ; choisir au relache aurait laisse le click tomber sur ce qui est dessous apres le
// nouveau rendu (une croix). L'appui ne vole pas le focus du champ : le clavier reste ouvert pendant le defilement.
function pickerRow(attrs, onPick, ...children) {
  let start = null;
  return el('li', {
    ...attrs,
    onpointerdown: (event) => { start = { x: event.clientX, y: event.clientY, scroll: event.currentTarget.parentElement.scrollTop }; },
    onmousedown: (event) => event.preventDefault(),
    onclick: (event) => {
      const begin = start;
      start = null;
      event.preventDefault();
      if (begin && (Math.hypot(event.clientX - begin.x, event.clientY - begin.y) > 10
        || Math.abs(event.currentTarget.parentElement.scrollTop - begin.scroll) > 4)) return;
      onPick();
    },
  }, ...children);
}

// Recherche d'un secouriste par prenom sur le serveur (chefs, gestion, admins : depart prevu), resultats en direct
function memberPicker(taken, onPick) {
  const input = el('input', { type: 'search', class: 'picker-input', placeholder: '＋ Ajouter un secouriste : prénom…', autocomplete: 'off' });
  const results = el('ul', { class: 'picker-results', hidden: '' });
  let shown = [];
  let highlighted = 0;
  let timer = 0;
  let request = 0;
  const draw = (rows, empty) => {
    shown = rows;
    highlighted = Math.min(highlighted, Math.max(0, shown.length - 1));
    results.replaceChildren(...(shown.length ? shown.map((user, index) => pickerRow({
      class: index === highlighted ? 'active' : '' }, () => pick(user), el('span', {}, user.name)))
      : empty ? [el('li', { class: 'empty' }, empty)] : []));
    results.hidden = document.activeElement !== input || (!shown.length && !empty);
  };
  const pick = (user) => { input.value = ''; draw([], ''); input.blur(); onPick(user); };
  const search = async () => {
    const q = input.value.trim();
    const mine = ++request;
    if (!q) { draw([], ''); return; }
    try {
      const data = await api('departs/users/', { user: badge(), q });
      if (mine !== request) return;
      draw(data.users.filter((user) => !taken.has(user.matricule)), 'Aucun secouriste');
    } catch (e) {
      if (mine === request) draw([], e.message);
    }
  };
  input.addEventListener('input', () => { highlighted = 0; clearTimeout(timer); timer = setTimeout(search, 200); });
  input.addEventListener('blur', () => { results.hidden = true; });
  pickerTouch(input, results);
  const close = pickerClose(input, () => { clearTimeout(timer); request += 1; draw([], ''); });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlighted = Math.max(0, Math.min(shown.length - 1, highlighted + (event.key === 'ArrowDown' ? 1 : -1)));
      draw(shown, '');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (shown[highlighted]) pick(shown[highlighted]);
    } else if (event.key === 'Escape') {
      input.value = '';
      input.blur();
    }
  });
  return el('div', { class: 'picker member-picker' }, input, close, results);
}

// Champ de recherche avec resultats en direct (sans accents ni casse, debut de mots ou code), comme la recherche des
// types d'items du poste : fleches pour choisir, Entree ou toucher un resultat pour l'ajouter.
const searchKey = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
// items : { key, label, sub?, kind?, description? } ; kind ({ id, label, order }) : genre du resultat (lot, lot au
// choix, materiel) affiche en pastille quand une meme recherche melange plusieurs genres. La description (marques,
// autres noms) est cherchee aussi, en priorite moindre : apres tout ce qui correspond par le nom ou le code.
// score >= 1 par mot trouve dans le nom ou le code ; un mot trouve seulement dans la description fait passer
// le resultat sous tous ceux trouves par le nom (score < 1), -1 si un mot n'est nulle part
function searchScore(item, words) {
  const label = searchKey(item.label);
  const key = searchKey(item.key + ' ' + (item.sub || ''));
  const description = searchKey(item.description);
  const starts = label.split(/[^a-z0-9]+/);
  let total = 0;
  let inDescription = false;
  for (const word of words) {
    if (starts.some((part) => part.startsWith(word))) total += label.startsWith(word) ? 3 : 2;
    else if (label.includes(word) || key.includes(word)) total += 1;
    else if (description.includes(word)) inDescription = true;
    else return -1;
  }
  return inDescription ? total / 1000 : total;
}

function searchPicker(placeholder, items, onPick, limit = 8) {
  const input = el('input', { type: 'search', class: 'picker-input', placeholder, autocomplete: 'off' });
  const results = el('ul', { class: 'picker-results', hidden: '' });
  let shown = [];
  let highlighted = 0;
  // extrait de la description affiche quand c'est elle qui correspond : premiere ligne, 40 caracteres
  const excerpt = (text) => {
    const line = String(text || '').split('\n')[0].trim();
    return line.length > 40 ? line.slice(0, 40) + '…' : line;
  };
  const score = searchScore;
  const update = () => {
    const words = searchKey(input.value).split(/\s+/).filter(Boolean);
    const scored = items.map((item) => ({ item, score: score(item, words) })).filter((row) => row.score >= 0);
    const fromDescription = new Set(scored.filter((row) => words.length && row.score < 1).map((row) => row.item));
    shown = scored
      .sort((a, b) => b.score - a.score || (a.item.kind ? a.item.kind.order : 0) - (b.item.kind ? b.item.kind.order : 0)
        || a.item.label.localeCompare(b.item.label, 'fr')).slice(0, limit).map((row) => row.item);
    highlighted = Math.min(highlighted, Math.max(0, shown.length - 1));
    results.replaceChildren(...(shown.length ? shown.map((item, index) => pickerRow({
      class: index === highlighted ? 'active' : '' }, () => onPick(item), ...(item.kind ? [el('span', {}, item.label, item.sub ? el('small', {}, ' · ' + item.sub) : '',
      fromDescription.has(item) ? el('small', { class: 'picker-note' }, excerpt(item.description)) : ''),
      el('span', { class: 'picker-kind picker-kind-' + item.kind.id }, item.kind.label)]
      : [el('span', {}, item.label, fromDescription.has(item) ? el('small', { class: 'picker-note' }, excerpt(item.description)) : ''),
        item.sub ? el('small', {}, item.sub) : '']))) : [el('li', { class: 'empty' }, 'Aucun résultat')]));
    results.hidden = document.activeElement !== input;
  };
  input.addEventListener('input', () => { highlighted = 0; update(); });
  input.addEventListener('focus', update);
  input.addEventListener('blur', () => { results.hidden = true; });
  pickerTouch(input, results);
  const close = pickerClose(input, () => { results.hidden = true; });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      highlighted = Math.max(0, Math.min(shown.length - 1, highlighted + (event.key === 'ArrowDown' ? 1 : -1)));
      update();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (shown[highlighted]) onPick(shown[highlighted]);
    } else if (event.key === 'Escape') {
      input.value = '';
      input.blur();
    }
  });
  return el('div', { class: 'picker' }, input, close, results);
}
