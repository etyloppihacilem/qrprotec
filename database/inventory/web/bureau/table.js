/* QRProtec - bureau : tableau triable et filtrable, selection multiple (comme les listes du poste).
 *
 * deskTable({ columns, rows, rowId, ... }) -> { node, setRows, selected, select, focus }
 *   columns : [{ key, label, value(row) (texte ou nombre du tri et du filtre), render(row) (contenu de la cellule,
 *             par defaut value), sort ('text', 'number' ou 'date' ; false : pas de tri), filter (true : liste des
 *             valeurs de la colonne dans la barre du tableau), width, align }]
 *   rowId(row) : identifiant stable d'une ligne (selection gardee quand les lignes changent)
 *   onSelect(rows, row) : selection changee (row : derniere ligne touchee), onOpen(row) : Entree ou double-clic
 *   rowClass(row) : classe de la ligne (ex. 'bad' : ce qui demande de l'attention), empty : texte sans ligne
 *   sortKey, sortDir : tri de depart ; placeholder : texte du champ de filtre ; multi : selection multiple (vrai)
 *
 * Clic : une ligne ; Ctrl (Cmd sur Mac) + clic : ajoute ou retire ; Maj + clic : plage depuis la derniere ligne
 * cliquee. Clavier (tableau actif) : fleches haut et bas (Maj : etend), Debut/Fin, Ctrl+A : tout, Entree : ouvrir.
 */
'use strict';

function deskTable({ columns, rows = [], rowId, onSelect = null, onOpen = null, rowClass = null, empty = 'Aucune ligne.',
  sortKey = '', sortDir = 1, placeholder = 'Filtrer…', multi = true }) {
  let all = rows;
  let shown = [];
  let sort = { key: sortKey, dir: sortDir };
  let text = '';
  const filters = {}; // key de colonne -> valeur choisie ('' : toutes)
  let selected = new Set();
  let anchor = null; // derniere ligne cliquee (Maj + clic)
  let cursor = null; // ligne active au clavier

  const valueOf = (column, row) => {
    const value = column.value ? column.value(row) : row[column.key];
    return value == null ? '' : value;
  };
  const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
  const normalize = (value) => String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  const input = el('input', { type: 'search', class: 'desk-filter', placeholder, 'aria-label': placeholder,
    autocomplete: 'off', spellcheck: 'false' });
  input.addEventListener('input', () => { text = input.value; refresh(); });
  input.addEventListener('keydown', (event) => {
    // fleche bas depuis le filtre : on descend dans le tableau
    if (event.key === 'ArrowDown' && shown.length) { event.preventDefault(); body.focus(); move(cursor ? 0 : 1, false); }
    if (event.key === 'Escape' && input.value) { event.preventDefault(); event.stopPropagation(); input.value = ''; text = ''; refresh(); }
  });
  const count = el('span', { class: 'desk-count' });
  const selects = columns.filter((column) => column.filter).map((column) => {
    const select = el('select', { 'aria-label': column.label });
    select.addEventListener('change', () => { filters[column.key] = select.value; refresh(); });
    return { column, select };
  });
  const toolbar = el('div', { class: 'desk-table-bar' }, input, ...selects.map(({ select }) => select), count);

  const head = el('tr');
  const thead = el('thead', {}, head);
  const body = el('tbody', { tabindex: '0' });
  const table = el('table', { class: 'desk-table', 'aria-multiselectable': multi ? 'true' : 'false' }, thead, body);
  const scroller = el('div', { class: 'desk-table-scroll' }, table);
  const node = el('div', { class: 'desk-table-box' }, toolbar, scroller);

  function renderHead() {
    head.replaceChildren(...columns.map((column) => {
      const sortable = column.sort !== false;
      const active = sort.key === column.key;
      const th = el('th', { scope: 'col', style: column.width ? `width:${column.width}` : null,
        class: (sortable ? 'sortable' : '') + (column.align === 'right' ? ' right' : ''),
        'aria-sort': active ? (sort.dir > 0 ? 'ascending' : 'descending') : null },
      column.label, active ? el('span', { class: 'sort-mark', 'aria-hidden': 'true' }, sort.dir > 0 ? ' ▲' : ' ▼') : '');
      if (sortable) th.addEventListener('click', () => {
        sort = active ? { key: column.key, dir: -sort.dir } : { key: column.key, dir: 1 };
        renderHead();
        refresh();
      });
      return th;
    }));
  }

  function compare(a, b) {
    const column = columns.find((c) => c.key === sort.key);
    if (!column) return 0;
    const x = valueOf(column, a);
    const y = valueOf(column, b);
    let result;
    if (column.sort === 'number') result = (Number(x) || 0) - (Number(y) || 0);
    else if (column.sort === 'date') result = String(x).localeCompare(String(y));
    else result = collator.compare(String(x), String(y));
    // vides toujours en bas, quel que soit le sens
    if (x === '' && y !== '') return 1;
    if (y === '' && x !== '') return -1;
    return result * sort.dir;
  }

  function refresh() {
    // valeurs des listes de filtres : celles des lignes
    for (const { column, select } of selects) {
      const values = [...new Set(all.map((row) => String(valueOf(column, row))).filter(Boolean))].sort(collator.compare);
      const current = filters[column.key] || '';
      select.replaceChildren(el('option', { value: '' }, `${column.label} : tout`),
        ...values.map((value) => el('option', { value }, value)));
      select.value = values.includes(current) ? current : '';
      filters[column.key] = select.value;
    }
    const words = normalize(text).split(/\s+/).filter(Boolean);
    shown = all.filter((row) => {
      for (const { column } of selects) {
        if (filters[column.key] && String(valueOf(column, row)) !== filters[column.key]) return false;
      }
      if (!words.length) return true;
      const haystack = normalize(columns.map((column) => valueOf(column, row)).join(' '));
      return words.every((word) => haystack.includes(word));
    });
    if (sort.key) shown = shown.slice().sort(compare);
    const ids = new Set(shown.map(rowId));
    selected = new Set([...selected].filter((id) => ids.has(id))); // lignes cachees par le filtre : plus choisies
    if (cursor !== null && !ids.has(cursor)) cursor = null;
    count.textContent = shown.length === all.length ? nb(all.length, 'ligne') : `${shown.length} sur ${all.length}`;
    renderBody();
  }

  function renderBody() {
    if (!shown.length) {
      body.replaceChildren(el('tr', { class: 'empty' }, el('td', { colspan: String(columns.length) },
        all.length ? 'Aucune ligne ne correspond au filtre.' : empty)));
      return;
    }
    body.replaceChildren(...shown.map((row) => {
      const id = rowId(row);
      const tr = el('tr', { class: [rowClass ? rowClass(row) : '', selected.has(id) ? 'selected' : '', cursor === id ? 'cursor' : '']
        .filter(Boolean).join(' '), 'aria-selected': selected.has(id) ? 'true' : 'false', 'data-id': String(id) },
      ...columns.map((column) => {
        const content = column.render ? column.render(row) : valueOf(column, row);
        return el('td', { class: column.align === 'right' ? 'right' : null }, content);
      }));
      tr.addEventListener('click', (event) => click(id, event));
      tr.addEventListener('dblclick', () => { if (onOpen) onOpen(row); });
      return tr;
    }));
  }

  const rowById = (id) => shown.find((row) => rowId(row) === id) || null;
  function changed(last) {
    renderBody();
    if (onSelect) onSelect(shown.filter((row) => selected.has(rowId(row))), last ? rowById(last) : null);
  }

  function click(id, event) {
    body.focus({ preventScroll: true });
    const ids = shown.map(rowId);
    if (multi && event.shiftKey && anchor !== null && ids.includes(anchor)) {
      const [from, to] = [ids.indexOf(anchor), ids.indexOf(id)].sort((a, b) => a - b);
      const range = ids.slice(from, to + 1);
      selected = event.ctrlKey || event.metaKey ? new Set([...selected, ...range]) : new Set(range);
    } else if (multi && (event.ctrlKey || event.metaKey)) {
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      anchor = id;
    } else {
      selected = new Set([id]);
      anchor = id;
    }
    cursor = id;
    changed(id);
  }

  // fleches : ligne suivante ou precedente (Maj : etend la selection)
  function move(step, extend) {
    if (!shown.length) return;
    const ids = shown.map(rowId);
    const at = cursor !== null ? ids.indexOf(cursor) : -1;
    const next = ids[Math.max(0, Math.min(ids.length - 1, at < 0 ? (step > 0 ? 0 : ids.length - 1) : at + step))];
    cursor = next;
    if (multi && extend && anchor !== null && ids.includes(anchor)) {
      const [from, to] = [ids.indexOf(anchor), ids.indexOf(next)].sort((a, b) => a - b);
      selected = new Set(ids.slice(from, to + 1));
    } else {
      selected = new Set([next]);
      anchor = next;
    }
    changed(next);
    const tr = body.querySelector(`tr[data-id="${CSS.escape(String(next))}"]`);
    if (tr) tr.scrollIntoView({ block: 'nearest' });
  }

  body.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1, event.shiftKey);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      move(event.key === 'Home' ? -shown.length : shown.length, event.shiftKey);
    } else if (multi && event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      selected = new Set(shown.map(rowId));
      changed(cursor);
    } else if (event.key === 'Enter' && cursor !== null && onOpen) {
      event.preventDefault();
      event.stopPropagation();
      const row = rowById(cursor);
      if (row) onOpen(row);
    }
  });

  renderHead();
  refresh();
  return {
    node,
    setRows(next) { all = next || []; refresh(); },
    selected: () => shown.filter((row) => selected.has(rowId(row))),
    // choisit ces lignes (ids), sans prevenir onSelect
    select(ids) {
      selected = new Set(ids);
      cursor = ids.length ? ids[ids.length - 1] : null;
      anchor = cursor;
      renderBody();
    },
    focus() { body.focus(); },
    focusFilter() { input.focus(); input.select(); },
  };
}
