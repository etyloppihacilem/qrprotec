/* QRProtec - bureau : pile des scans (« Derniers scans »), comme la pile de scans du poste (app/src/app/scan_stack.cpp).
 *
 * Chaque code recu (telephone-douchette, saisie) y est note avec ce qu'il est : item, lot, paquet ferme, carte...,
 * puis complete par le serveur (nom du type, du lot, peremption). Un code non reconnu ou d'une autre antenne est en
 * rouge, en haut de l'attention. Deux vues : le panneau a droite de chaque ecran (les derniers, se deplie a chaque scan
 * que l'ecran ouvert n'a pas pris) et l'ecran « Scans » (F1), en liste et fiche. La fiche d'un item ou d'un lot
 * s'ouvre dans la version web existante (un autre onglet, toujours le meme). Gardee en memoire seulement : un code
 * peut porter une cle (etiquette cle d'un lot, carte), rien n'est ecrit sur l'ordinateur.
 */
'use strict';

const SCANS_MAX = 300;
const SCANS_PANEL = 12; // lignes du panneau
const deskScans = [];   // plus recent en premier
let scanSeq = 0;

const SCAN_KINDS = {
  item: 'Item', lot: 'Lot', pack: 'Paquet fermé', count: 'Étiquette de comptage', user: 'Carte de connexion',
  seal: 'Scellé', sealopen: 'Ouverture de scellé', liste: 'Liste de matériel', remote: 'QR de douchette',
  pinreset: 'Déblocage de PIN', poste: 'Connexion d\'un poste', foreign: 'Autre antenne', unknown: 'Code non reconnu',
};
const SCAN_SOURCES = { phone: 'Téléphone', typed: 'Saisi' };

// Adresse de la fiche web existante (celle du telephone), '' sans fiche. Jamais la cle d'un lot : la fiche publique.
function scanFicheUrl(scan) {
  let path = '';
  if (scan.kind === 'item') path = `item?id=${encodeURIComponent(scan.id)}`;
  else if (['lot', 'seal', 'sealopen'].includes(scan.kind)) path = `verif?lot=${encodeURIComponent(scan.id)}`;
  else if (scan.kind === 'count' && scan.lot) path = `verif?lot=${encodeURIComponent(scan.lot)}`;
  else if (scan.kind === 'pack') path = `pack?id=${encodeURIComponent(scan.id)}` + (scan.key ? `&o=${encodeURIComponent(scan.key)}` : '');
  return path ? new URL(path, document.baseURI).href : '';
}

function openScanFiche(entry) {
  const url = scanFicheUrl(entry.scan);
  if (url) window.open(url, 'qrprotec-fiche');
}

function addScan(code, scan, source, remoteId) {
  const entry = {
    id: ++scanSeq, code, scan, source, remoteId, at: new Date(), handledBy: '',
    kind: SCAN_KINDS[scan.kind] || SCAN_KINDS.unknown, name: '', detail: '', state: 'ok',
    pending: ['item', 'lot', 'seal', 'sealopen', 'pack'].includes(scan.kind) || (scan.kind === 'count' && !!scan.lot),
  };
  if (scan.kind === 'item') {
    entry.name = scan.type;
    entry.detail = scan.peremption ? `Périme le ${fmtDate(scan.peremption)}` : '';
    if (scan.peremption && scan.peremption < today()) { entry.state = 'bad'; entry.detail = `Périmé le ${fmtDate(scan.peremption)}`; }
  } else if (['lot', 'seal', 'sealopen'].includes(scan.kind)) {
    entry.name = showIds() ? scan.id : '';
    if (scan.kind === 'lot' && scan.key) entry.kind = 'Étiquette clé du lot';
  } else if (scan.kind === 'pack') {
    entry.name = showIds() ? scan.id : '';
  } else if (scan.kind === 'count') {
    entry.detail = nb(scan.types.length, 'type');
  } else if (scan.kind === 'foreign') {
    entry.state = 'bad';
    entry.detail = `Étiquette d'une autre antenne (${scan.prefix}) : ce matériel n'appartient pas à cette antenne.`;
  } else if (scan.kind === 'unknown') {
    entry.state = 'bad';
    entry.detail = 'Ce code n\'est pas une étiquette QRprotec.';
  } else if (scan.kind === 'user') {
    entry.name = showIds() ? scan.id : '';
    entry.detail = 'Le bureau se connecte par passkey, pas par la carte.';
  }
  deskScans.unshift(entry);
  deskScans.length = Math.min(deskScans.length, SCANS_MAX);
  resolveScan(entry);
  return entry;
}

// Nom et etat lus sur le serveur (fiches publiques, comme le telephone)
async function resolveScan(entry) {
  const { scan } = entry;
  const lotId = ['lot', 'seal', 'sealopen'].includes(scan.kind) ? scan.id : scan.kind === 'count' ? scan.lot : '';
  try {
    if (scan.kind === 'item') {
      const item = await rawApi(`items/${encodeURIComponent(scan.id)}/`);
      entry.name = item.type_name || entry.name;
      const where = item.location_name || (item.in_stock ? 'Stock' : '');
      const parts = [];
      if (item.peremption) parts.push(`${item.expired ? 'Périmé' : 'Périme'} le ${fmtDate(item.peremption)}`);
      if (where) parts.push(where);
      if (item.disabled) parts.push('Désactivé');
      entry.detail = parts.join(' · ');
      entry.state = item.expired || item.disabled || item.unusable ? 'bad' : item.reported ? 'warn' : 'ok';
    } else if (lotId) {
      const lot = await rawApi(`lots/${encodeURIComponent(lotId)}/`);
      entry.name = lot.name || entry.name;
      if (scan.kind !== 'count') entry.detail = lotKindShown(lot) || entry.detail;
    } else if (scan.kind === 'pack') {
      const pack = await rawApi(`packs/${encodeURIComponent(scan.id)}/`);
      entry.name = pack.type_name || entry.name;
      entry.detail = `${pack.count} × ${pack.type_name}${pack.peremption ? ` · périme le ${fmtDate(pack.peremption)}` : ''}`;
    } else {
      entry.pending = false;
      return;
    }
  } catch (e) {
    if (e.status === 404) { entry.state = 'bad'; entry.detail = 'Inconnu du serveur (supprimé, ou d\'une autre base).'; }
    else if (e.status !== 0) entry.detail = e.message;
  }
  entry.pending = false;
  renderScans();
  scansScreenRefresh();
}

function removeScans(ids) {
  const set = new Set(ids);
  for (let i = deskScans.length - 1; i >= 0; i -= 1) if (set.has(deskScans[i].id)) deskScans.splice(i, 1);
  renderScans();
  scansScreenRefresh();
}

// « Annuler le dernier » du telephone : son scan sort de la pile
function undoRemoteScan(remoteId) {
  const entry = deskScans.find((row) => row.source === 'phone' && row.remoteId === remoteId);
  if (entry) { removeScans([entry.id]); toast('Dernier scan du téléphone annulé.'); }
}

// ------------------------------------------------------------------------------------------------
// Panneau « Derniers scans » (a droite de chaque ecran)

const STORAGE_SCANS_PANEL = 'qrprotec.bureau.scans-panel';
function scansPanelOpen() { return !document.body.classList.contains('scans-closed'); }
function setScansPanel(open) {
  document.body.classList.toggle('scans-closed', !open);
  try { localStorage.setItem(STORAGE_SCANS_PANEL, open ? '1' : '0'); } catch (e) { /* ignore */ }
  $('#desk-scans-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
}
function restoreScansPanel() {
  let open = true;
  try { open = localStorage.getItem(STORAGE_SCANS_PANEL) !== '0'; } catch (e) { /* ignore */ }
  setScansPanel(open);
}

let flashScan = 0;
function revealScan(entry) {
  flashScan = entry.id;
  if (!scansPanelOpen()) setScansPanel(true);
}

function scanLine(entry) {
  const url = scanFicheUrl(entry.scan);
  return el('li', { class: `desk-scan ${entry.state}${entry.id === flashScan ? ' fresh' : ''}`, title: entry.code.length < 120 ? entry.code : '' },
    el('button', { type: 'button', class: 'desk-scan-main', onclick: () => deskGo(`scans/${entry.id}`) },
      el('span', { class: 'desk-scan-kind' }, entry.kind,
        el('span', { class: 'desk-scan-time' }, entry.at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }))),
      entry.name || entry.pending ? el('span', { class: 'desk-scan-name' }, entry.name || '…') : '',
      entry.detail ? el('span', { class: 'desk-scan-detail' }, entry.detail) : '',
      entry.handledBy ? el('span', { class: 'desk-scan-detail' }, `Pris par ${entry.handledBy}`) : ''),
    url ? el('button', { type: 'button', class: 'desk-scan-open', title: 'Ouvrir la fiche web (autre onglet)',
      'aria-label': 'Ouvrir la fiche web', onclick: () => openScanFiche(entry) }, '↗') : '');
}

function renderScans() {
  const list = $('#desk-scans-list');
  if (!list) return;
  $('#desk-scans-count').textContent = deskScans.length ? String(deskScans.length) : '';
  $('#desk-scans-toggle-count').textContent = deskScans.length ? ` (${deskScans.length})` : '';
  // ce qui demande de l'attention (code refuse, perime) d'abord parmi les plus recents, comme partout
  const recent = deskScans.slice(0, SCANS_PANEL);
  if (!recent.length) {
    list.replaceChildren(el('li', { class: 'desk-empty' }, phoneConnected()
      ? 'Scannez une étiquette avec le téléphone.'
      : 'Aucun scan. Branchez le téléphone douchette (📱) ou saisissez un code en haut.'));
    return;
  }
  list.replaceChildren(...recent.map(scanLine));
}

// ------------------------------------------------------------------------------------------------
// Ecran « Scans » : toute la pile en liste et fiche

let scansView = null; // { split, table, rest }

function scansScreenRefresh() {
  if (!scansView || !scansView.split.node.isConnected) { scansView = null; return; }
  scansView.table.setRows(deskScans.slice());
  showScanFiche(scansView.rest);
}

function scanRows() { return deskScans.slice(); }

function renderScansScreen(root, rest) {
  const table = deskTable({
    columns: [
      { key: 'at', label: 'Heure', width: '7em', sort: 'date', value: (row) => row.at.toISOString(),
        render: (row) => row.at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) },
      { key: 'kind', label: 'Genre', filter: true, width: '11em' },
      { key: 'name', label: 'Nom' },
      { key: 'detail', label: 'Détail' },
      { key: 'source', label: 'Source', filter: true, width: '7em', value: (row) => SCAN_SOURCES[row.source] || row.source },
    ],
    rows: scanRows(),
    rowId: (row) => row.id,
    sortKey: 'at', sortDir: -1,
    rowClass: (row) => row.state,
    empty: 'Aucun scan pour le moment : branchez le téléphone douchette ou saisissez un code.',
    placeholder: 'Filtrer les scans…',
    onSelect: (rows) => {
      if (rows.length > 1) {
        scansView.rest = '';
        deskGo('scans', { replace: true, quiet: true });
        showScanSelection(rows);
        return;
      }
      scansView.rest = rows.length ? String(rows[0].id) : '';
      deskGo(scansView.rest ? `scans/${scansView.rest}` : 'scans', { replace: true, quiet: true });
      showScanFiche(scansView.rest);
    },
    onOpen: (row) => openScanFiche(row),
  });
  const split = deskSplit({ list: table.node, id: 'scans', empty: 'Choisissez un scan pour voir ce qu\'il est.' });
  scansView = { split, table, rest };
  root.append(split.node);
  showScanFiche(rest);
  if (rest) table.select([Number(rest)]);
}

function showScanFiche(rest) {
  if (!scansView) return;
  const entry = deskScans.find((row) => String(row.id) === String(rest));
  if (!entry) { scansView.split.clearFiche(); return; }
  const url = scanFicheUrl(entry.scan);
  const facts = el('dl', { class: 'facts' },
    el('dt', {}, 'Genre'), el('dd', {}, entry.kind),
    entry.name ? [el('dt', {}, 'Nom'), el('dd', {}, entry.name)] : '',
    entry.detail ? [el('dt', {}, 'Détail'), el('dd', {}, entry.detail)] : '',
    el('dt', {}, 'Scanné'), el('dd', {}, `${fmtDateTime(entry.at)} (${(SCAN_SOURCES[entry.source] || entry.source).toLowerCase()})`),
    entry.handledBy ? [el('dt', {}, 'Pris par'), el('dd', {}, entry.handledBy)] : '',
    showIds() && entry.scan.id ? [el('dt', {}, 'Identifiant'), el('dd', { class: 'break' }, entry.scan.id)] : '');
  scansView.split.showFiche(
    deskFicheHead(entry.name || entry.kind, entry.name ? entry.kind : '',
      url ? el('button', { type: 'button', class: 'primary', onclick: () => openScanFiche(entry) }, 'Ouvrir la fiche ↗') : '',
      el('button', { type: 'button', class: 'secondary', onclick: () => {
        removeScans([entry.id]);
        deskGo('scans', { replace: true });
      } }, 'Retirer')),
    entry.state === 'bad' ? el('div', { class: 'desk-alert bad' }, entry.detail || entry.kind) : '',
    facts,
    url ? el('p', { class: 'hint' }, 'La fiche s\'ouvre dans la version web habituelle, dans un autre onglet (toujours le même).') : '');
}

function showScanSelection(rows) {
  scansView.split.showFiche(
    deskFicheHead(`${nb(rows.length, 'scan')} choisis`, 'Ctrl + clic pour ajouter ou retirer, Maj + clic pour une plage',
      el('button', { type: 'button', class: 'secondary', onclick: () => removeScans(rows.map((row) => row.id)) },
        `Retirer ${nb(rows.length, 'scan')}`)));
}

deskScreen('scans', {
  title: 'Scans', icon: '📷', key: 'F1',
  render: renderScansScreen,
  update: (rest) => {
    if (!scansView) return false;
    scansView.rest = rest;
    scansView.table.select(rest ? [Number(rest)] : []);
    showScanFiche(rest);
    return true;
  },
  escape: () => {
    if (!scansView || !scansView.rest) return false;
    deskGo('scans', { replace: true });
    return true;
  },
});
