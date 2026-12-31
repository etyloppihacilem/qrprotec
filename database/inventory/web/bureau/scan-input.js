/* QRProtec - bureau : entree des scans.
 *
 * Tous les codes du bureau passent par deskScanInput : telephone-douchette a distance (phone.js), code saisi a la
 * main (champ « Saisir un code » de la barre du haut, ou Ctrl+K). Le code est lu comme au telephone (parseCode,
 * web/app/codes.js), note dans la pile des « Derniers scans » (scans.js), puis passe a l'ecran ouvert : un ecran qui
 * sait quoi en faire (scan(scan, entry) renvoie true) le prend ; sinon le panneau « Derniers scans » s'ouvre sur lui,
 * d'ou l'on ouvre la fiche web de l'item ou du lot.
 */
'use strict';

// Codes pris quel que soit l'ecran ouvert, quand il ne les prend pas lui-meme : fonctions (scan, entry) qui renvoient
// true si elles le prennent (etiquette de comptage du stock : stock-count.js)
const deskScanFallbacks = [];

// source : 'phone' (telephone-douchette) ou 'typed' (saisi a la main) ; remoteId : numero du scan cote telephone
// (« Annuler le dernier » du telephone). Renvoie l'entree de la pile, null pour un code vide.
function deskScanInput(raw, source = 'typed', remoteId = null) {
  const code = String(raw || '').trim();
  if (!code) return null;
  const scan = parseCode(code);
  const entry = addScan(code, scan, source, remoteId);
  const screen = deskCurrentScreen();
  let handled = false;
  if (screen && typeof screen.scan === 'function') {
    try {
      handled = screen.scan(scan, entry) === true;
    } catch (e) {
      console.error(e);
    }
  }
  let by = handled ? screen.title : '';
  for (const fallback of handled ? [] : deskScanFallbacks) {
    try {
      handled = fallback(scan, entry) === true;
    } catch (e) {
      console.error(e);
    }
    if (handled) { by = 'Bureau'; break; }
  }
  entry.handledBy = by;
  if (entry.state === 'bad') feedback.bad(); else feedback.info();
  if (!handled) revealScan(entry);
  renderScans();
  return entry;
}

// Champ « Saisir un code » (barre du haut) : Entree l'envoie comme un scan
function bindCodeField(form, input) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const entry = deskScanInput(input.value, 'typed');
    if (entry) input.value = '';
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && input.value) { event.preventDefault(); event.stopPropagation(); input.value = ''; }
  });
}
