/* QRProtec - front web : popups du site (confirmation, saisie, choix) a la place de celles du navigateur. */
'use strict';

// Popups du site a la place de confirm() / prompt() du navigateur (jamais de popup systeme)
// confirmDialog : true si le bouton ok est touche ; cls 'danger' ou 'warning' pour une action a risque
async function confirmDialog(title, text, ok = 'Continuer', cls = 'primary') {
  return (await askDialog({ title, text, choices: [{ label: ok, value: true, cls }] })) === true;
}

// Raison facultative d'une vérif incomplète, donnée avant de la valider (Verifs.comment, jamais modifiée ensuite) :
// raisons courantes d'un appui, texte libre. { node, value() }
const INCOMPLETE_REASONS = ['QR code illisible', 'Rupture de stock', 'Item introuvable', 'Pas eu le temps de finir'];
const COMMENT_MAX = 300; // Verifs.comment
function reasonField(value = '') {
  // plusieurs lignes : Entrée va à la ligne (jamais de validation par erreur de la vérif incomplète)
  const input = el('textarea', { class: 'reason-input', maxlength: String(COMMENT_MAX), rows: '3',
    autocomplete: 'off', enterkeyhint: 'enter', 'aria-label': 'Raison de la vérif incomplète',
    placeholder: 'Ex. : QR code illisible, rupture de stock…' });
  input.value = value;
  // raison courante : sur sa propre ligne
  const add = (reason) => {
    const text = input.value.replace(/\s+$/, '');
    if (text.toLowerCase().includes(reason.toLowerCase())) return;
    input.value = (text ? `${text}\n` : '') + reason;
  };
  const node = el('div', { class: 'reason-field' },
    el('div', { class: 'reason-label' }, 'Pourquoi ? (facultatif, visible dans le compte rendu et le rapport daté)'),
    el('div', { class: 'reasons' }, ...INCOMPLETE_REASONS.map((reason) =>
      el('button', { type: 'button', class: 'reason-chip', onclick: () => add(reason) }, reason))),
    input);
  // espaces réduits dans chaque ligne, lignes vides en trop retirées (comme views.verif_comment)
  return { node, value: () => input.value.split('\n').map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line, index, lines) => line || (index > 0 && lines[index - 1])).join('\n').trim().slice(0, COMMENT_MAX) };
}

// Confirmation d'une vérif incomplète avec sa raison facultative : la raison ('' sans raison), null si annulée
async function confirmIncomplete(title, text, ok) {
  const field = reasonField();
  const answer = await askDialog({ title, text, body: field.node, choices: [{ label: ok, value: true, cls: 'warning' }] });
  return answer === true ? field.value() : null;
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
