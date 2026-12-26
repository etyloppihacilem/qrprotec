/* QRProtec - bureau : Journal des operations et annulation, comme la fenetre Journal du poste
 * (app/src/ui/windows/journal_window.cpp).
 *
 * Adresses : #journal (liste), #journal/<id> (liste + fiche de l'operation), #journal/<id>/annuler (ecran
 * d'annulation, admins : ce qui sera annule avec elle, motif obligatoire ; retour = retour du navigateur).
 * deskJournalForLot(id) : le journal filtre sur un lot (« Journal du lot » de l'ecran Lots).
 * Filtres du serveur (GET operations/) : qui, quoi, lot (avec ou sans ses sous-lots), du / au, texte, items des
 * derniers scans (pastille « Pile » du poste) ; 200 lignes, puis « Afficher les plus anciennes ». Le filtre du
 * tableau ne cherche que dans les lignes deja chargees.
 * Annulation : operations/<id>/cancel/ (GET apercu, POST reason), admins seulement, memes refus qu'au poste (une
 * connexion ne s'annule jamais, operation d'avant l'annulation des operations, deja annulee...).
 */
'use strict';

const JOURNAL_PAGE = 200;

// Libelles des champs du detail d'une operation, dans l'ordre d'affichage (kDetailLabels du poste)
const JOURNAL_DETAIL_LABELS = [
  ['reason', 'Raison'], ['seal_number', 'Numéro de scellé'], ['forced', 'Scellage forcé'],
  ['signed_after_scan', 'Ouverture anonyme signée après le scan'], ['complete', 'Complète'], ['partial', 'Vérif partielle'],
  ['partial_verif', 'Pendant une vérif partielle'], ['present', 'Présents'], ['missing', 'Manquants'], ['expired', 'Périmés'],
  ['replaced', 'Remplacés'], ['count', 'Nombre d\'items'], ['origins', 'Retirés de'], ['type', 'Type'],
  ['peremption', 'Péremption'], ['sealed_pack', 'Paquet fermé'], ['pack', 'Paquet'], ['matricule', 'Matricule'],
  ['role', 'Droits'], ['fields', 'Champs modifiés'],
];
// listes d'items : chaque iid ouvre la fiche web de l'item
const JOURNAL_ITEM_LISTS = [['items', 'Items'], ['missing_items', 'Items manquants'], ['expired_items', 'Items périmés']];

const journal = {
  rows: [], more: false, loading: false, request: 0, loaded: false,
  people: [], kinds: [], lots: null,
  filters: { by: '', kind: '', lot: '', sub: true, since: '', until: '', q: '', scans: false },
  table: null, split: null, list: null, status: null, moreButton: null, filterNodes: null,
  selected: null, // id de l'operation dont la fiche est ouverte
};

const journalIsAdmin = () => !!(state.user && state.user.role === 'admin');

// Date locale AAAA-MM-JJ, `days` jours avant aujourd'hui
function journalIsoDay(days = 0) {
  const d = today();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Items des derniers scans (pile du poste) : iids envoyes quand la pastille est cochee
function journalScanIids() {
  return [...new Set(deskScans.filter((entry) => entry.scan.kind === 'item').map((entry) => entry.scan.id))];
}

function journalQuery(before) {
  const f = journal.filters;
  const params = new URLSearchParams({ limit: String(JOURNAL_PAGE) });
  if (f.by) params.set('by', f.by);
  if (f.kind) params.set('kind', f.kind);
  if (f.lot) { params.set('lot', f.lot); if (!f.sub) params.set('sub', '0'); }
  if (f.since) params.set('since', f.since);
  if (f.until) params.set('until', f.until);
  if (f.q.trim()) params.set('q', f.q.trim());
  if (f.scans) params.set('iids', journalScanIids().join(',') || '-'); // pile sans item : aucune operation
  if (before) params.set('before', String(before));
  else params.set('facets', '1');
  return `operations/?${params}`;
}

// first : nouvelle recherche (sinon page suivante, apres la derniere ligne affichee)
async function loadJournal(first = true) {
  const request = ++journal.request;
  journal.loading = true;
  renderJournalStatus();
  try {
    const last = journal.rows[journal.rows.length - 1];
    const data = await deskApi(journalQuery(first || !last ? 0 : last.id));
    if (request !== journal.request) return; // recherche remplacee depuis
    if (first) {
      journal.rows = data.operations;
      journal.kinds = data.kinds || journal.kinds;
      journal.people = (data.people || journal.people).map((person) => ({
        ...person, label: person.verified ? person.name : `${person.name} (nom déclaré)` }));
      renderJournalFilters();
    } else {
      journal.rows = journal.rows.concat(data.operations);
    }
    journal.more = !!data.more;
    journal.loaded = true;
  } catch (e) {
    if (request !== journal.request) return;
    toast(`Journal : ${e.message}`, true);
  } finally {
    if (request === journal.request) journal.loading = false;
  }
  if (request !== journal.request) return;
  if (journal.table) journal.table.setRows(journal.rows);
  renderJournalStatus();
  // fiche ouverte par l'adresse (#journal/<id>) : montree des que sa ligne est chargee
  if (journal.selected) showJournalFiche(journal.selected, { quiet: true });
}

// Lots du filtre (comme le catalogue du poste) : tous les lots actifs, sous-lots en retrait
async function loadJournalLots() {
  if (journal.lots) return;
  try {
    const rows = await rawApi('lots/summary/', {});
    const byId = new Map(rows.map((row) => [row.id, row]));
    const depth = (row) => { let n = 0; for (let p = row.parent; p && byId.has(p) && n < 10; p = byId.get(p).parent) n += 1; return n; };
    journal.lots = rows.map((row) => ({ id: row.id, name: row.name, depth: depth(row) }));
  } catch (e) {
    journal.lots = [];
  }
  renderJournalFilters();
}

// ------------------------------------------------------------------------------------------------
// Ecran

deskScreen('journal', {
  title: 'Journal', icon: '📜', key: '',
  render: renderJournal,
  update(rest) {
    if (!journal.table || !$('#desk-screen').contains(journal.table.node)) return false;
    const [id, sub] = rest.split('/');
    if (sub) return false; // ecran d'annulation : rendu a part
    journal.selected = Number(id) || null;
    if (journal.selected) showJournalFiche(journal.selected, { quiet: true });
    else { journal.split.clearFiche(); journal.table.select([]); }
    return true;
  },
  escape() {
    if (deskRoute().rest.endsWith('/annuler')) { journalBack(journal.selected); return true; }
    if (journal.selected && journal.split && journal.split.ficheShown()) { deskGo('journal'); return true; }
    return false;
  },
  scan(scan) {
    // item scanne, journal ouvert : la pastille « Derniers scans » se met a jour, et la liste si elle est cochee
    // (comme la pastille « Pile » du poste). Le scan reste dans les derniers scans (false).
    if (scan.kind === 'item') setTimeout(() => { renderJournalFilters(); if (journal.filters.scans) loadJournal(true); });
    return false;
  },
});

deskGotoSources.push((query) => (query ? [{ label: '📜 Journal des opérations', hint: 'annuler une opération', run: () => deskGo('journal') }] : []));

function renderJournal(root, rest) {
  const [id, sub] = rest.split('/');
  journal.selected = Number(id) || null;
  if (journal.selected && sub === 'annuler') { renderJournalCancel(root, journal.selected); return; }

  journal.filterNodes = el('div', { class: 'desk-journal-filters' });
  journal.table = deskTable({
    columns: [
      { key: 'at', label: 'Quand', value: (row) => row.at, render: (row) => fmtDateTime(row.at), sort: 'date', width: '150px' },
      { key: 'by', label: 'Qui', value: (row) => row.by_name, width: '170px',
        render: (row) => (row.verified ? row.by_name : el('span', { class: 'desk-warn-text', title: 'Identité non vérifiée par un badge' }, row.by_name)) },
      { key: 'kind', label: 'Opération', value: (row) => row.kind_label, width: '170px',
        render: (row) => el('span', { class: `desk-op ${journalKindClass(row)}` }, row.kind_label) },
      { key: 'lot', label: 'Lot', value: (row) => row.lot_name || '', width: '150px' },
      { key: 'summary', label: 'Détail', value: (row) => row.summary, sort: false, render: journalSummaryCell },
    ],
    rows: journal.rows,
    rowId: (row) => row.id,
    multi: false,
    sortKey: '',
    placeholder: 'Chercher dans les lignes chargées…',
    empty: 'Aucune opération ne correspond à ces filtres.',
    rowClass: (row) => (row.cancelled ? 'desk-cancelled' : ''),
    onSelect: (rows, row) => { if (row) openJournalRow(row.id); },
    onOpen: (row) => openJournalRow(row.id),
  });
  journal.status = el('span', { class: 'desk-count' });
  journal.moreButton = el('button', { type: 'button', class: 'secondary small', onclick: () => loadJournal(false) }, 'Afficher les plus anciennes');
  journal.list = el('div', { class: 'desk-journal-list' }, journal.filterNodes, journal.table.node,
    el('div', { class: 'desk-journal-foot' }, journal.status, journal.moreButton));
  journal.split = deskSplit({ list: journal.list, id: 'journal', empty: 'Choisissez une opération pour voir son détail.' });
  root.replaceChildren(journal.split.node);
  renderJournalFilters();
  renderJournalStatus();
  loadJournalLots();
  if (journal.loaded) {
    if (journal.selected) showJournalFiche(journal.selected, { quiet: true });
    loadJournal(true); // a jour (une annulation, une autre personne...)
  } else {
    loadJournal(true);
  }
}

// « Journal du lot » (ecran Lots, comme le bouton de la fiche d'un lot du poste) : le journal filtre sur ce lot et ses
// sous-lots, les autres filtres remis a zero
function deskJournalForLot(lotId, name = '') {
  journal.filters = { by: '', kind: '', lot: lotId, sub: true, since: '', until: '', q: '', scans: false };
  journal.lotName = { id: lotId, name: name || lotId };
  journal.selected = null;
  journal.loaded = false;
  journal.rows = [];
  deskGo('journal');
}

function openJournalRow(id) {
  journal.selected = id;
  showJournalFiche(id);
  deskGo(`journal/${id}`, { quiet: true, replace: deskRoute().rest !== '' });
}

// Couleur de l'operation, comme au poste (kind_color) : annulee grise, vérif incomplete rouge...
function journalKindClass(row) {
  if (row.cancelled) return 'muted';
  if (row.kind === 'cancel' || row.kind === 'unseal' || row.kind === 'item_delete') return 'warn';
  if (row.kind === 'verif' || row.kind === 'stock_verif') return (row.details || {}).complete === false ? 'bad' : 'ok';
  if (row.kind === 'seal') return 'ok';
  return '';
}

function journalCancelledText(row) {
  const cancel = row.cancelled;
  return `Annulée ${fmtDateTime(cancel.at, { on: true })} par ${cancel.by_name} : ${cancel.reason}`;
}

function journalSummaryCell(row) {
  if (row.cancelled) {
    return el('span', { title: journalCancelledText(row) }, el('strong', { class: 'desk-warn-text' }, 'ANNULÉE '),
      el('span', { class: 'hint' }, row.summary));
  }
  if (row.reconstructed) return el('span', { class: 'hint', title: 'Reconstitué depuis l\'historique enregistré avant le journal.' }, row.summary);
  return row.summary;
}

function renderJournalStatus() {
  if (!journal.status) return;
  const n = journal.rows.length;
  journal.status.textContent = journal.loading ? 'Chargement…'
    : !n ? (journal.loaded ? 'Aucune opération ne correspond à ces filtres.' : '')
      : `${nb(n, 'opération')}${journal.more ? ', d\'autres plus anciennes' : ''}`;
  journal.moreButton.hidden = !journal.more || journal.loading;
}

// ------------------------------------------------------------------------------------------------
// Filtres (serveur)

function renderJournalFilters() {
  const box = journal.filterNodes;
  if (!box) return;
  const f = journal.filters;
  const changed = () => loadJournal(true);
  const select = (label, value, options, onchange, all) => {
    const node = el('select', { 'aria-label': label },
      el('option', { value: '' }, all), ...options.map(([v, text]) => el('option', { value: v }, text)));
    node.value = options.some(([v]) => v === value) ? value : '';
    node.addEventListener('change', () => { onchange(node.value); changed(); });
    return el('label', { class: 'desk-jfield' }, el('span', {}, label), node);
  };
  const dateField = (label, key) => {
    const input = el('input', { type: 'date', value: f[key], 'aria-label': label });
    input.addEventListener('change', () => { f[key] = input.value; changed(); });
    return el('label', { class: 'desk-jfield' }, el('span', {}, label), input);
  };
  const preset = (label, since, until) => el('button', { type: 'button', class: 'secondary small',
    onclick: () => { f.since = since; f.until = until; renderJournalFilters(); changed(); } }, label);

  const text = el('input', { type: 'search', value: f.q, placeholder: 'n° de scellé, item, nom… puis Entrée',
    'aria-label': 'Texte cherché', title: 'Cherche dans le résumé de l\'opération, le nom du lot et le nom ou le matricule de la personne.' });
  text.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); f.q = text.value; changed(); }
  });
  text.addEventListener('change', () => { if (f.q !== text.value) { f.q = text.value; changed(); } });

  const scanCount = journalScanIids().length;
  const scans = el('label', { class: `desk-jchip${f.scans ? ' on' : ''}`, title: 'Opérations qui ont modifié les items des derniers scans' },
    el('input', { type: 'checkbox', checked: f.scans ? 'checked' : null,
      onchange: (event) => { f.scans = event.target.checked; renderJournalFilters(); changed(); } }),
    `● Derniers scans (${nb(scanCount, 'item')})`);

  const lots = (journal.lots || []).map((lot) => [lot.id, `${'\u00a0\u00a0\u00a0'.repeat(lot.depth)}${lot.name}`]);
  // lot choisi hors de la liste (lot archive, « Journal du lot » de l'ecran Lots) : nomme quand meme
  if (f.lot && journal.lotName && journal.lotName.id === f.lot && !lots.some(([id]) => id === f.lot)) lots.unshift([f.lot, journal.lotName.name]);
  if (f.lot && !lots.some(([id]) => id === f.lot)) lots.unshift([f.lot, f.lot]); // lot archive, venu d'un lien

  box.replaceChildren(
    el('div', { class: 'desk-journal-row' },
      select('Qui', f.by, journal.people.map((p) => [p.by, p.label]), (v) => { f.by = v; }, 'Tout le monde'),
      select('Quoi', f.kind, journal.kinds.map((k) => [k.kind, k.label]), (v) => { f.kind = v; }, 'Toutes les opérations'),
      select('Lot', f.lot, lots, (v) => { f.lot = v; }, journal.lots ? 'Tous les lots' : 'Tous les lots (chargement…)'),
      f.lot ? el('label', { class: 'desk-journal-check' }, el('input', { type: 'checkbox', checked: f.sub ? 'checked' : null,
        onchange: (event) => { f.sub = event.target.checked; changed(); } }), 'avec ses sous-lots') : ''),
    el('div', { class: 'desk-journal-row' },
      dateField('Du', 'since'), dateField('Au (inclus)', 'until'),
      preset('Aujourd\'hui', journalIsoDay(0), journalIsoDay(0)), preset('7 jours', journalIsoDay(6), ''),
      preset('30 jours', journalIsoDay(29), '')),
    el('div', { class: 'desk-journal-row' },
      el('label', { class: 'desk-jfield grow' }, el('span', {}, 'Texte'), text),
      scans,
      el('button', { type: 'button', class: 'secondary small', onclick: () => {
        journal.filters = { by: '', kind: '', lot: '', sub: true, since: '', until: '', q: '', scans: false };
        renderJournalFilters();
        changed();
      } }, 'Effacer les filtres'),
      el('button', { type: 'button', class: 'secondary small', onclick: changed }, icon('refresh'), 'Actualiser')));
}

// ------------------------------------------------------------------------------------------------
// Fiche d'une operation

function showJournalFiche(id, { quiet = false } = {}) {
  const row = journal.rows.find((r) => r.id === id);
  if (!journal.split) return;
  if (!row) {
    if (!journal.loading) journal.split.showFiche(el('p', { class: 'desk-empty' }, 'Opération absente des lignes chargées (filtres, ou plus ancienne).'));
    return;
  }
  if (quiet) journal.table.select([id]);
  const details = row.details || {};
  const lines = [];
  if (row.cancelled) lines.push(el('p', { class: 'desk-alert warn' }, journalCancelledText(row)));
  if (!row.verified) lines.push(el('p', { class: 'desk-warn-text' }, `Identité non vérifiée par un badge (${row.by})`));
  if (details.auth) lines.push(el('p', { class: 'hint' }, `Connexion : ${details.auth}`));
  if (row.lot_name) {
    lines.push(el('p', {}, 'Lot : ', row.lot
      ? el('a', { href: new URL(`verif?lot=${encodeURIComponent(row.lot)}`, document.baseURI).href, target: 'qrprotec-fiche' }, row.lot_name)
      : `${row.lot_name} (supprimé)`, showIds() && row.lot ? el('span', { class: 'hint' }, ` (${row.lot})`) : ''));
  }
  lines.push(el('p', { class: 'desk-journal-summary' }, row.summary));
  if (row.reconstructed) lines.push(el('p', { class: 'hint' }, 'Reconstitué depuis l\'historique enregistré avant le journal.'));
  for (const lack of details.lacking || []) {
    lines.push(el('p', { class: 'desk-bad-text' }, `Manque ${lack.required - lack.present} ${lack.type_name} (${lack.present}/${lack.required})`));
  }
  const dl = el('dl', { class: 'desk-journal-details' });
  for (const [key, label] of JOURNAL_DETAIL_LABELS) {
    const value = details[key];
    if (value == null || (Array.isArray(value) && !value.length)) continue;
    dl.append(el('dt', {}, label), el('dd', {}, journalDetailText(value)));
  }
  for (const [key, label] of JOURNAL_ITEM_LISTS) {
    const value = details[key];
    if (!Array.isArray(value) || !value.length) continue;
    dl.append(el('dt', {}, label), el('dd', { class: 'desk-journal-iids' }, ...value.map((iid) => el('a', {
      href: new URL(`item?id=${encodeURIComponent(iid)}`, document.baseURI).href, target: 'qrprotec-fiche' }, String(iid)))));
  }
  journal.split.showFiche(
    deskFicheHead(row.kind_label, `${row.by_name}, ${fmtDateTime(row.at, { long: true, on: true })}`, ...journalCancelButton(row)),
    ...lines, dl.children.length ? dl : '');
}

function journalDetailText(value) {
  if (typeof value === 'boolean') return value ? 'oui' : 'non';
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(', ');
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

// Bouton « Annuler cette opération… » (admins) : ecran d'annulation ; grise si elle ne peut pas l'etre
function journalCancelButton(row) {
  if (!journalIsAdmin() || row.cancelled) return [];
  const label = row.kind === 'cancel' ? 'Annuler cette annulation…' : 'Annuler cette opération…';
  if (!row.undoable) {
    return [el('button', { type: 'button', class: 'secondary', disabled: 'disabled',
      title: row.kind === 'login' ? 'Une connexion ne s\'annule pas.'
        : 'Opération enregistrée avant l\'annulation des opérations (ou qui n\'a rien changé) : elle ne peut pas être annulée.' }, label)];
  }
  return [el('button', { type: 'button', class: 'danger', onclick: () => deskGo(`journal/${row.id}/annuler`) }, label)];
}

// ------------------------------------------------------------------------------------------------
// Annulation (ecran a part, pas une popup : la liste de ce qui sera annule peut etre longue)

function journalOperationLine(row) {
  return el('li', {}, el('span', { class: 'hint' }, `${fmtDateTime(row.at)} · `),
    el('strong', {}, row.kind_label), row.lot_name ? `, ${row.lot_name}` : '', ` : ${row.summary}`);
}

async function renderJournalCancel(root, id) {
  const back = el('button', { type: 'button', class: 'secondary', onclick: () => journalBack(id) }, '← Retour au journal');
  const page = el('div', { class: 'desk-page desk-journal-cancel' }, back, el('h2', {}, 'Annuler une opération'), el('p', { class: 'hint' }, 'Chargement…'));
  root.replaceChildren(page);
  if (!journalIsAdmin()) {
    page.replaceChildren(back, el('h2', {}, 'Annuler une opération'), el('p', { class: 'desk-alert bad' }, 'Réservé aux administrateurs.'));
    return;
  }
  let preview;
  try {
    preview = await deskApi(`operations/${id}/cancel/`);
  } catch (e) {
    if (!root.contains(page)) return;
    page.replaceChildren(back, el('h2', {}, 'Annuler une opération'), el('p', { class: 'desk-alert bad' }, e.message));
    return;
  }
  if (!root.contains(page)) return; // ecran quitte pendant le chargement
  const op = preview.operation;
  const isCancel = op.kind === 'cancel';
  const reason = el('input', { type: 'text', maxlength: '200', class: 'desk-journal-reason', autocomplete: 'off',
    placeholder: 'Motif (obligatoire), ex : vérif bâclée', 'aria-label': 'Motif de l\'annulation' });
  const go = el('button', { type: 'button', class: 'danger', disabled: 'disabled' }, isCancel ? 'Annuler l\'annulation' : 'Annuler l\'opération');
  const error = el('p', { class: 'desk-alert bad', hidden: 'hidden' });
  let sending = false;
  const refresh = () => { go.disabled = sending || !reason.value.trim(); };
  reason.addEventListener('input', refresh);
  const send = async () => {
    if (go.disabled) return;
    sending = true;
    refresh();
    error.hidden = true;
    try {
      const line = await deskApi(`operations/${id}/cancel/`, { reason: reason.value.trim() });
      toast(`Annulé : ${line.summary}`);
      journal.selected = line.id;
      deskGo(`journal/${line.id}`, { replace: true }); // la ligne d'annulation, dans le journal recharge
    } catch (e) {
      error.textContent = e.message;
      error.hidden = false;
      sending = false;
      refresh();
    }
  };
  go.addEventListener('click', send);
  reason.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); send(); } });

  page.replaceChildren(back, el('h2', {}, isCancel ? 'Annuler une annulation' : 'Annuler une opération'),
    el('p', {}, isCancel ? 'Annuler cette annulation rétablit l\'opération qu\'elle avait annulée :' : 'Tous les effets de cette opération seront défaits :'),
    el('ul', { class: 'desk-journal-ops' }, journalOperationLine(op)),
    preview.together.length ? el('p', {}, 'Enregistrées en même temps, annulées avec elle :') : '',
    preview.together.length ? el('ul', { class: 'desk-journal-ops' }, ...preview.together.map(journalOperationLine)) : '',
    preview.dependents.length ? el('p', { class: 'desk-warn-text' }, 'Opérations faites depuis qui en dépendent, annulées aussi :') : '',
    preview.dependents.length ? el('ul', { class: 'desk-journal-ops' }, ...preview.dependents.map(journalOperationLine)) : '',
    el('p', { class: 'hint' }, 'Ce qui a été changé depuis par d\'autres opérations est gardé (une vérif faite après reste valable). '
      + 'L\'annulation aura sa propre ligne dans le journal et pourra être annulée à son tour.'),
    reason, error, el('div', { class: 'desk-journal-actions' }, go));
  reason.focus();
}

// Retour au journal : retour du navigateur si on vient de la fiche, sinon la fiche de l'operation
function journalBack(id) {
  if (history.state && history.state.desk) history.back();
  else deskGo(`journal/${id}`, { replace: true });
}
