/* QRProtec - front web : popups du site (confirmation, saisie, choix) a la place de celles du navigateur. */
'use strict';

// Popups du site a la place de confirm() / prompt() du navigateur (jamais de popup systeme)
// confirmDialog : true si le bouton ok est touche ; cls 'danger' ou 'warning' pour une action a risque
async function confirmDialog(title, text, ok = 'Continuer', cls = 'primary') {
  return (await askDialog({ title, text, choices: [{ label: ok, value: true, cls }] })) === true;
}

// promptDialog : le texte saisi (Entree valide), null si annule
function promptDialog({ title, text = '', value = '', placeholder = '', ok = 'Valider', maxlength = 200 }) {
  return new Promise((resolve) => {
    const dialog = el('dialog', { class: 'big-popup ask-dialog' });
    const input = el('input', { type: 'text', class: 'ask-input', value, placeholder, maxlength: String(maxlength),
      autocomplete: 'off', enterkeyhint: 'done' });
    let answered = false;
    const close = (result) => {
      if (answered) return;
      answered = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(result);
    };
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); close(input.value); } });
    dialog.append(el('h2', {}, title), text ? el('p', {}, text) : '', input,
      el('div', { class: 'dialog-stack' }, el('button', { type: 'button', class: 'primary', onclick: () => close(input.value) }, ok),
        el('button', { type: 'button', class: 'secondary', onclick: () => close(null) }, 'Annuler')));
    dialog.addEventListener('close', () => close(null));
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}

// Popup de choix (au lieu d'un confirm du navigateur) : { title, text, body, choices: [{ label, value, cls }] } ;
// body : elements sous le texte (ex : liste de ce qui va se passer). Renvoie la valeur choisie, null si fermee
// (Echap, Annuler)
function askDialog({ title, text, body, choices, cancel = 'Annuler' }) {
  return new Promise((resolve) => {
    const dialog = el('dialog', { class: 'big-popup ask-dialog' });
    let answered = false;
    const close = (value) => {
      if (answered) return;
      answered = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(value);
    };
    dialog.append(el('h2', {}, title), text ? el('p', {}, text) : '', body || '',
      el('div', { class: 'dialog-stack' }, ...choices.map((choice) => el('button', { type: 'button',
        class: choice.cls || 'secondary', onclick: () => close(choice.value) }, choice.label)),
      cancel ? el('button', { type: 'button', class: 'secondary', onclick: () => close(null) }, cancel) : ''));
    dialog.addEventListener('close', () => close(null));
    document.body.append(dialog);
    dialog.showModal();
  });
}
