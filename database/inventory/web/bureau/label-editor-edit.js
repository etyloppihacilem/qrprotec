/* QRProtec - bureau : edition d'un modele d'etiquette (#editeur/modele/<nom>, #editeur/nouveau), comme l'onglet
 * Edition de l'editeur du poste (app/src/ui/editor.cpp) : calques a gauche, etiquette au centre (apercu au pixel
 * pres par le moteur du poste en WebAssembly, cadres et poignees par-dessus), proprietes a droite (Element,
 * Etiquette, Placeholders). Voir docs/technique/web-bureau-editeur.md.
 *
 * Le modele est le texte .qr lui-meme (objet JSON) : la page change ses champs, le moteur le relit a chaque apercu ;
 * ce qui suit des regles du poste (type d'etiquette, sens du modele, usage, nouveau modele, ecriture du fichier)
 * passe par le moteur (labelRender : applyLabelType, setDesignRotation, setCategory, newTemplate, normalize).
 *
 * Un modele modifie et pas encore enregistre reste ouvert en memoire (brouillon) tant que la page n'est pas
 * rechargee : on peut aller sur un autre ecran et revenir. Le navigateur demande confirmation avant de quitter la
 * page s'il reste un brouillon.
 */
'use strict';

window.labelEdit = (() => {
  const MIN_QR_MM = 5;
  const GRID_MM = 0.5;
  const HANDLE_PX = 5;
  const PIXEL_FONT_ROWS = 7;
  const PIXEL_FONT_CAP = 5;
  const PIXEL_FONT_PITCH = 8;
  const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}\.qr$/;
  const KIND_TAGS = { text: 'T', qr: 'QR', barcode: '|||', image: 'IMG' };

  const drafts = new Map(); // nom ('' : nouveau) -> etat d'edition
  let ed = null;            // modele ouvert
  let root = null;
  let view = { scale: 0, grid: false, snap: true, frames: false, fit: true };
  let clipboard = null;
  let rendering = false;
  let renderAgain = false;

  // --- modele ---------------------------------------------------------------------------------------------------

  const text = () => JSON.stringify(ed.doc);
  const r2 = (value) => Math.round(value * 100) / 100;
  const rotationOf = (element) => ((((element.rotation || 0) % 360) + 360) % 360);
  const turned = (element) => rotationOf(element) % 180 === 90;
  const isDirty = (state) => !!state && (state.name === '' || JSON.stringify(state.doc) !== state.saved);
  const elements = () => ed.doc.elements || (ed.doc.elements = []);
  const selected = () => (ed.selected >= 0 ? elements()[ed.selected] || null : null);
  const parameters = () => ed.doc.parameters || (ed.doc.parameters = {});
  const media = () => ed.doc.media || (ed.doc.media = { width_mm: 40, height_mm: 30, pixels_per_mm: 8, orientation: 'landscape' });

  function size() {
    const m = media();
    return m.orientation === 'portrait' ? { w: Number(m.height_mm), h: Number(m.width_mm) } : { w: Number(m.width_mm), h: Number(m.height_mm) };
  }

  function box(element) {
    const b = element.kind === 'qr'
      ? { x: element.x_mm, y: element.y_mm, w: element.size_mm, h: element.size_mm }
      : { x: element.x_mm, y: element.y_mm, w: element.width_mm, h: element.height_mm };
    return turned(element) ? { ...b, w: b.h, h: b.w } : b;
  }

  function setBox(element, value) {
    const b = turned(element) ? { ...value, w: value.h, h: value.w } : value;
    element.x_mm = r2(b.x);
    element.y_mm = r2(b.y);
    if (element.kind === 'qr') element.size_mm = r2(Math.max(MIN_QR_MM, Math.max(b.w, b.h)));
    else {
      element.width_mm = r2(Math.max(0.1, b.w));
      element.height_mm = r2(Math.max(0.1, b.h));
    }
  }

  // Annuler / retablir : une etape par geste ; les frappes dans un meme champ en font une seule
  function change(key, mutate, { structural = false } = {}) {
    const now = Date.now();
    if (!key || key !== ed.lastKey || now - ed.lastAt > 1500) {
      ed.undo.push(JSON.stringify({ doc: ed.doc, selected: ed.selected }));
      if (ed.undo.length > 200) ed.undo.shift();
      ed.redo = [];
    }
    ed.lastKey = key;
    ed.lastAt = now;
    mutate();
    changed(structural);
  }

  function changed(structural) {
    ed.message = '';
    schedulePreview();
    paintToolbar();
    paintOverlay();
    if (structural) { paintLayers(); paintSide(); }
  }

  function restore(stack, other) {
    if (!stack.length) return;
    other.push(JSON.stringify({ doc: ed.doc, selected: ed.selected }));
    const state = JSON.parse(stack.pop());
    ed.doc = state.doc;
    ed.selected = state.selected;
    ed.lastKey = '';
    changed(true);
  }
  const undo = () => restore(ed.undo, ed.redo);
  const redo = () => restore(ed.redo, ed.undo);

  async function engine(op, ...args) {
    const result = await labelRender.call(op, ...args);
    if (result && result.ok === false) throw new Error(result.error);
    return result;
  }

  // operation du moteur qui reecrit le modele (type, sens, usage)
  async function rewrite(key, op, ...args) {
    try {
      const result = await engine(op, text(), ...args);
      change(key, () => { ed.doc = JSON.parse(result.text); }, { structural: true });
      view.fit = true;
    } catch (e) { say(e.message, true); }
  }

  function uniqueId(base) {
    const taken = (id) => elements().some((element) => element.id === id);
    if (!taken(base)) return base;
    for (let suffix = 2; ; suffix++) if (!taken(`${base}-${suffix}`)) return `${base}-${suffix}`;
  }

  function addElement(element) {
    change('', () => {
      element.id = uniqueId(element.id);
      elements().push(element);
      ed.selected = elements().length - 1;
      ed.tab = 'element';
    }, { structural: true });
  }

  function addKind(kind) {
    const { w, h } = size();
    if (kind === 'text') {
      const height = Math.min(8, h);
      addElement({ id: 'texte', kind: 'text', text: 'Texte', x_mm: 2, y_mm: r2((h - height) / 2), width_mm: r2(Math.max(1, w - 4)), height_mm: height,
        font_size_mm: 3, bold: 0, align: 'left' });
    } else if (kind === 'qr') {
      const side = Math.max(MIN_QR_MM, Math.min(16, Math.min(w, h) - 4));
      addElement({ id: 'qr', kind: 'qr', payload: '{{code}}', x_mm: r2((w - side) / 2), y_mm: r2((h - side) / 2), size_mm: side, ecc: 1, quiet_zone: 0 });
    } else if (kind === 'barcode') {
      const bw = Math.max(1, w - 4);
      const bh = Math.max(1, Math.min(12, h - 4));
      addElement({ id: 'code-barres', kind: 'barcode', payload: '{{iid}}', x_mm: r2((w - bw) / 2), y_mm: r2((h - bh) / 2), width_mm: r2(bw), height_mm: r2(bh), quiet_zone: 10 });
    } else if (kind === 'image') {
      const first = [...labelStore.images.keys()].sort()[0];
      addElement({ id: 'image', kind: 'image', path: `images/${first || 'protection-civile.png'}`, x_mm: r2((w - 10) / 2), y_mm: r2((h - 10) / 2),
        width_mm: 10, height_mm: 10, dither: 0, threshold: 128 });
    } else if (kind === 'titre') {
      parameters().titre = LABEL_TITLE;
      addElement({ id: 'nom-antenne', kind: 'text', text: '{{titre}}', x_mm: 1, y_mm: 1, width_mm: r2(Math.max(1, w - 2)), height_mm: 8,
        font_size_mm: 3, bold: 1, align: 'center' });
    }
  }

  function deleteSelected() {
    if (!selected()) return;
    change('', () => { elements().splice(ed.selected, 1); ed.selected = -1; }, { structural: true });
  }

  function shifted(element) {
    const copy = JSON.parse(JSON.stringify(element));
    const b = box(copy);
    setBox(copy, { ...b, x: b.x + 1, y: b.y + 1 }); // decale pour ne pas masquer l'original
    return copy;
  }
  const duplicateSelected = () => { if (selected()) addElement(shifted(selected())); };
  const copySelected = () => { if (selected()) clipboard = JSON.parse(JSON.stringify(selected())); };
  function paste() {
    if (!clipboard) return;
    clipboard = shifted(clipboard);
    addElement(JSON.parse(JSON.stringify(clipboard)));
  }

  function moveElement(from, to) {
    const list = elements();
    if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return;
    change('', () => {
      const [element] = list.splice(from, 1);
      list.splice(to, 0, element);
      if (ed.selected === from) ed.selected = to;
      else if (from < ed.selected && to >= ed.selected) ed.selected--;
      else if (from > ed.selected && to <= ed.selected) ed.selected++;
    }, { structural: true });
  }
  const moveSelected = (delta) => { if (selected()) moveElement(ed.selected, ed.selected + delta); };

  function alignSelected(horizontal, vertical) {
    const element = selected();
    if (!element) return;
    const { w, h } = size();
    change('', () => {
      const b = box(element);
      if (horizontal !== 2) b.x = horizontal < 0 ? 0 : horizontal === 0 ? (w - b.w) / 2 : w - b.w;
      if (vertical !== 2) b.y = vertical < 0 ? 0 : vertical === 0 ? (h - b.h) / 2 : h - b.h;
      setBox(element, b);
    }, { structural: true });
  }

  function rotateSelected(quarters) {
    const element = selected();
    if (!element) return;
    change('', () => { // autour du centre de sa zone
      const before = box(element);
      element.rotation = (((rotationOf(element) + quarters * 90) % 360) + 360) % 360;
      if (!element.rotation) delete element.rotation;
      const after = box(element);
      setBox(element, { ...after, x: before.x + (before.w - after.w) / 2, y: before.y + (before.h - after.h) / 2 });
    }, { structural: true });
  }

  function nudgeSelected(dx, dy) {
    const element = selected();
    if (!element) return;
    change('nudge', () => { const b = box(element); setBox(element, { ...b, x: b.x + dx, y: b.y + dy }); }, { structural: true });
  }

  function insertPlaceholder(name) {
    const token = `{{${name}}}`;
    const element = selected();
    if (!element || element.kind === 'image') {
      navigator.clipboard && navigator.clipboard.writeText(token).catch(() => {});
      say(`${token} copié dans le presse-papier.`);
      return;
    }
    change('', () => {
      if (element.kind === 'text') element.text = (element.text || '') + token;
      else element.payload = token;
      if (parameters()[name] === undefined) {
        const known = placeholderInfo(name);
        parameters()[name] = known ? known.example : name;
      }
    }, { structural: true });
  }

  function placeholderInfo(name) {
    for (const entry of [...labelStore.common, ...labelStore.categories.flatMap((category) => category.placeholders)]) {
      if (entry.name === name) return entry;
    }
    return null;
  }

  // --- ouverture, enregistrement --------------------------------------------------------------------------------

  function newState(name, doc, base) {
    const saved = JSON.stringify(doc);
    return { name, doc, saved, base, undo: [], redo: [], selected: -1, tab: 'label', lastKey: '', lastAt: 0, message: '',
      bad: false, info: null, form: null, conflict: null };
  }

  async function open(name) {
    if (drafts.has(name)) return drafts.get(name);
    await labelStore.load();
    const row = await labelStore.content(name);
    const normalized = await engine('normalize', row.content);
    const state = newState(name, JSON.parse(normalized.text), row.sha256);
    state.version = row.version;
    drafts.set(name, state);
    return state;
  }

  async function create() {
    if (drafts.has('')) { deskGo('editeur/nouveau'); return; }
    try {
      const fresh = await engine('newTemplate', 40, 30, LABEL_TITLE);
      const state = newState('', JSON.parse(fresh.text), '');
      state.tab = 'label';
      drafts.set('', state);
      deskGo('editeur/nouveau');
    } catch (e) { toast(e.message, true); }
  }

  async function save(asName = null, force = false) {
    const name = asName || ed.name;
    if (!name) { ed.form = 'saveas'; paintToolbar(); return; }
    try {
      const normalized = await engine('normalize', text());
      const base = asName && asName !== ed.name ? '' : ed.base;
      let result;
      try {
        result = await deskApi(labelStore.path(name), { content: normalized.text, base: force ? ed.conflict.sha256 : base }, false, 'PUT');
      } catch (e) {
        if (e.status !== 409) throw e;
        // modifie ailleurs : le dire sur place, sans perdre ce qui est en cours
        const current = await deskApi(labelStore.path(name)).catch(() => null);
        ed.conflict = current ? { sha256: current.sha256, version: current.version, by: current.updated_by, message: e.message } : { message: e.message };
        paintToolbar();
        return;
      }
      labelStore.remember(result);
      const doc = JSON.parse(normalized.text);
      const previous = ed.name;
      drafts.delete(previous);
      Object.assign(ed, { name: result.name, doc, saved: JSON.stringify(doc), base: result.sha256, version: result.version, form: null, conflict: null });
      drafts.set(ed.name, ed);
      say(`${ed.name} enregistré (version ${result.version}).`);
      if (previous !== ed.name) deskGo(`editeur/modele/${encodeURIComponent(ed.name)}`, { replace: true, quiet: true });
      paintToolbar();
    } catch (e) { say(e.message, true); }
  }

  async function reloadFromServer() {
    drafts.delete(ed.name);
    const name = ed.name;
    ed = await open(name);
    say('Modèle relu depuis le serveur.');
    paint();
  }

  async function rename(to) {
    try {
      if (isDirty(ed)) throw new Error('Enregistrez d\'abord les modifications.');
      const result = await deskApi(`${labelStore.path(ed.name)}rename/`, { to, base: ed.base });
      labelStore.forget(ed.name);
      labelStore.remember(result);
      drafts.delete(ed.name);
      ed.name = result.name;
      ed.base = result.sha256;
      ed.form = null;
      drafts.set(ed.name, ed);
      say(`Renommé en ${ed.name} (les usages suivent).`);
      deskGo(`editeur/modele/${encodeURIComponent(ed.name)}`, { replace: true, quiet: true });
      paintToolbar();
    } catch (e) { say(e.message, true); }
  }

  async function remove() {
    if (!await confirmDialog(`Supprimer ${ed.name} ?`, 'Ses versions restent au serveur ; le nom pourra resservir.', 'Supprimer', 'danger')) return;
    try {
      await deskApi(labelStore.path(ed.name), {}, false, 'DELETE');
      labelStore.forget(ed.name);
      drafts.delete(ed.name);
      toast(`${ed.name} supprimé.`);
      ed = null;
      deskGo('editeur', { replace: true });
    } catch (e) { say(e.message, true); }
  }

  async function baseOn(name) {
    try {
      const row = await labelStore.content(name);
      const other = JSON.parse((await engine('normalize', row.content)).text);
      change('', () => { // le design seulement : nom, usage, format et type gardes
        ed.doc.elements = other.elements || [];
        for (const [key, value] of Object.entries(other.parameters || {})) if (parameters()[key] === undefined) parameters()[key] = value;
        ed.selected = -1;
        ed.form = null;
      }, { structural: true });
      say(`Design repris de ${name} (Ctrl+Z pour revenir).`);
      paintToolbar();
    } catch (e) { say(e.message, true); }
  }

  async function exportPng() {
    try {
      const rendered = await engine('render', text(), null, LABEL_TITLE);
      const link = el('a', { href: labelRender.paint(document.createElement('canvas'), rendered).toDataURL('image/png'),
        download: (ed.name || 'etiquette.qr').replace(/\.qr$/, '') + '.png' });
      document.body.append(link);
      link.click();
      link.remove();
    } catch (e) { say(e.message, true); }
  }

  async function uploadImage(file) {
    if (!file) return;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error('Image trop grosse (2 Mo au plus).');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      const name = file.name.replace(/[^A-Za-z0-9_.-]/g, '-');
      const result = await deskApi('label-templates/images/', { name, data: btoa(binary) });
      await labelStore.load();
      const element = selected();
      if (element && element.kind === 'image') change('', () => { element.path = `images/${result.name}`; }, { structural: true });
      else paintSide();
      schedulePreview();
      say(`Image ${result.name} envoyée au serveur.`);
    } catch (e) { say(e.message, true); }
  }

  // --- ecran --------------------------------------------------------------------------------------------------------

  function say(message, bad = false) {
    if (!ed) return;
    ed.message = message;
    ed.bad = bad;
    paintToolbar();
  }

  async function render(node, name) {
    root = node;
    root.replaceChildren(el('div', { class: 'desk-page desk-le' }, el('p', { class: 'hint le-pad' }, 'Ouverture du modèle…')));
    try {
      await labelStore.load();
      ed = name === '' ? drafts.get('') : await open(name);
      if (!ed) { deskGo('editeur', { replace: true }); return; }
      view.fit = true;
      paint();
    } catch (e) {
      root.replaceChildren(el('div', { class: 'desk-page desk-le' }, el('p', { class: 'error' }, e.message || String(e)),
        el('button', { type: 'button', class: 'secondary', onclick: () => history.back() }, 'Retour')));
    }
  }

  function update(name) {
    if (!ed || ed.name !== name) return false;
    return true;
  }

  function paint() {
    if (!root || !ed) return;
    root.replaceChildren(el('div', { class: 'le-editor' },
      el('div', { class: 'le-toolbar', id: 'le-toolbar' }),
      el('aside', { class: 'le-layers', id: 'le-layers' }),
      el('section', { class: 'le-canvas-pane' },
        el('div', { class: 'le-canvas-bar', id: 'le-canvas-bar' }),
        el('div', { class: 'le-canvas', id: 'le-canvas', tabindex: '0' },
          el('div', { class: 'le-stage', id: 'le-stage' },
            el('canvas', { id: 'le-image' }),
            svg('svg', { id: 'le-overlay' }))),
        el('div', { class: 'le-canvas-status hint', id: 'le-canvas-status' })),
      el('aside', { class: 'le-side', id: 'le-side' })));
    bindCanvas();
    paintToolbar();
    paintLayers();
    paintCanvasBar();
    paintSide();
    schedulePreview();
  }

  // --- barre d'outils -------------------------------------------------------------------------------------------

  function button(label, onclick, { title = '', disabled = false, cls = 'secondary', iconName = '' } = {}) {
    return el('button', { type: 'button', class: cls, title, disabled, onclick }, iconName ? icon(iconName) : '', label);
  }

  function paintToolbar() {
    const bar = root && root.querySelector('#le-toolbar');
    if (!bar) return;
    const issues = ed.info && ed.info.ok ? ed.info.issues : [];
    const status = [];
    status.push(el('strong', {}, ed.doc.name || 'Sans nom'));
    status.push(el('span', { class: 'hint' }, ed.name ? `(${ed.name}${ed.version ? `, version ${ed.version}` : ''})` : '(pas encore enregistré)'));
    if (isDirty(ed) && ed.name) status.push(el('span', { class: 'le-dirty' }, 'modifié'));
    status.push(issues.length ? el('span', { class: 'le-bad', title: issues.map((issue) => issue.message).join('\n') }, issues[0].message + (issues.length > 1 ? ` (+${issues.length - 1})` : ''))
      : el('span', { class: 'hint' }, ed.info ? 'Modèle valide' : ''));
    if (ed.message) status.push(el('span', { class: ed.bad ? 'le-bad' : '' }, ed.message));
    const names = labelStore.data ? labelStore.data.templates.map((template) => template.name).sort((a, b) => a.localeCompare(b, 'fr')) : [];
    bar.replaceChildren(
      el('div', { class: 'le-toolbar-row' },
        button('Modèles', () => deskGo('editeur'), { title: 'Toutes les étiquettes (Ctrl+O)', iconName: 'template' }),
        button('Nouveau', () => create(), { title: 'Nouveau modèle (Ctrl+N)', iconName: 'plus' }),
        button('Enregistrer', () => save(), { title: 'Enregistrer au serveur (Ctrl+S) : tous les postes le reprennent', cls: isDirty(ed) ? '' : 'secondary', iconName: 'save' }),
        button('Enregistrer sous…', () => { ed.form = 'saveas'; paintToolbar(); }, { title: 'Sous un autre nom de fichier (Ctrl+Maj+S)' }),
        button('Baser sur…', () => { ed.form = 'base'; paintToolbar(); },
          { title: 'Reprendre tout le design (les éléments) d\'un autre modèle, sans toucher au nom, à l\'usage, au format ni au type d\'étiquette de celui-ci. Ctrl+Z pour revenir en arrière.' }),
        el('span', { class: 'le-sep' }),
        button('Annuler', undo, { title: 'Annuler la dernière modification (Ctrl+Z)', disabled: !ed.undo.length, iconName: 'undo' }),
        button('Rétablir', redo, { title: 'Rétablir (Ctrl+Y)', disabled: !ed.redo.length }),
        el('span', { class: 'le-sep' }),
        button('Tester au poste', () => { labelEditorTest(ed.name || 'nouveau.qr', text()); }, { title: 'Aperçu avec vos valeurs et impression au poste', iconName: 'send' }),
        button('Exporter PNG', exportPng, { title: 'Image de l\'étiquette, à la taille d\'impression' }),
        ed.name ? button('Versions', () => deskGo(`editeur/versions/${encodeURIComponent(ed.name)}`), { title: 'Versions précédentes (revenir en arrière)', iconName: 'history' }) : '',
        ed.name ? button('Renommer…', () => { ed.form = 'rename'; paintToolbar(); }) : '',
        ed.name ? button('Supprimer', remove, { cls: 'secondary danger', iconName: 'trash' }) : ''),
      el('div', { class: 'le-toolbar-status' }, ...status),
      ed.conflict ? el('div', { class: 'desk-alert bad le-form' },
        el('span', {}, `${ed.conflict.message}${ed.conflict.by ? ` (dernier enregistrement : ${ed.conflict.by})` : ''}.`),
        button('Relire le modèle du serveur', reloadFromServer, { title: 'Vos modifications sont perdues' }),
        button('Enregistrer sous un autre nom…', () => { ed.conflict = null; ed.form = 'saveas'; paintToolbar(); }),
        ed.conflict.sha256 ? button('Écraser avec ma version', () => save(null, true), { cls: 'secondary danger' }) : '',
        button('Fermer', () => { ed.conflict = null; paintToolbar(); })) : '',
      ed.form === 'saveas' || ed.form === 'rename' ? nameForm(ed.form) : '',
      ed.form === 'base' ? el('div', { class: 'le-form' },
        el('label', { for: 'le-base' }, 'Reprendre le design de'),
        el('select', { id: 'le-base' }, ...names.filter((name) => name !== ed.name).map((name) => el('option', { value: name }, name))),
        button('Reprendre', () => baseOn(root.querySelector('#le-base').value), { cls: '' }),
        button('Fermer', () => { ed.form = null; paintToolbar(); })) : '');
  }

  function nameForm(kind) {
    const input = el('input', { id: 'le-name', type: 'text', value: kind === 'rename' ? ed.name : (ed.name ? ed.name.replace(/\.qr$/, '-copie.qr') : 'nouveau.qr'),
      spellcheck: 'false', autocomplete: 'off' });
    const error = el('span', { class: 'le-bad' });
    const go = () => {
      let name = input.value.trim();
      if (name && !name.endsWith('.qr')) name += '.qr';
      if (!NAME_RE.test(name)) { error.textContent = 'Nom de fichier : lettres, chiffres, - _ . et .qr à la fin.'; return; }
      if (name !== ed.name && labelStore.data && labelStore.data.templates.some((template) => template.name === name)) {
        error.textContent = `${name} existe déjà.`;
        return;
      }
      if (kind === 'rename') rename(name); else save(name);
    };
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); go(); } });
    setTimeout(() => { input.focus(); input.select(); }, 0);
    return el('div', { class: 'le-form' },
      el('label', { for: 'le-name' }, kind === 'rename' ? 'Nouveau nom de fichier' : 'Enregistrer sous'),
      input, button(kind === 'rename' ? 'Renommer' : 'Enregistrer', go, { cls: '' }),
      button('Fermer', () => { ed.form = null; paintToolbar(); }), error);
  }

  // --- calques --------------------------------------------------------------------------------------------------

  function paintLayers() {
    const pane = root && root.querySelector('#le-layers');
    if (!pane) return;
    const list = elements();
    const rows = [];
    for (let index = list.length - 1; index >= 0; index--) {
      const element = list[index];
      const row = el('li', { class: index === ed.selected ? 'active' : '', draggable: 'true', 'data-index': String(index) },
        el('button', { type: 'button', onclick: () => select(index) },
          el('span', { class: 'le-kind' }, KIND_TAGS[element.kind] || '?'), element.id || '(sans nom)'));
      row.addEventListener('dragstart', (event) => { event.dataTransfer.setData('text/x-qrprotec-layer', String(index)); });
      row.addEventListener('dragover', (event) => { event.preventDefault(); });
      row.addEventListener('drop', (event) => {
        event.preventDefault();
        const from = Number(event.dataTransfer.getData('text/x-qrprotec-layer'));
        if (Number.isInteger(from)) moveElement(from, index);
      });
      rows.push(row);
    }
    const has = !!selected();
    pane.replaceChildren(
      el('h3', {}, 'Ajouter'),
      el('div', { class: 'le-add' },
        button('Texte', () => addKind('text'), { title: 'Zone de texte libre. Les {{placeholders}} sont remplacés à l\'impression.\n{[Exp. ]{peremption}} : « Exp. » imprimé seulement si la valeur n\'est pas vide (aussi derrière : {{peremption}[ inclus]}).\n{{peremption}![Non périssable]} : « Non périssable » imprimé à la place d\'une valeur vide.' }),
        button('QR code', () => addKind('qr')),
        button('Code-barres', () => addKind('barcode'), { title: 'Code-barres Code 128 (lettres et chiffres), lisible sur un objet rond.\nPour un item : {{iid}} seul, une URL serait trop longue.' }),
        button('Image', () => addKind('image'), { title: 'Logo ou image PNG / JPEG des modèles du serveur.' }),
        button('Nom de l\'antenne', () => addKind('titre'), { title: `Ajoute le nom de l'antenne, centré et en gras. Il se change dans les Réglages du poste et s'applique à toutes les étiquettes.` })),
      el('h3', {}, 'Calques'),
      el('p', { class: 'hint' }, 'En haut de la liste = au premier plan. Glissez un calque pour le déplacer.'),
      rows.length ? el('ul', { class: 'le-layer-list' }, ...rows) : el('p', { class: 'hint' }, 'Étiquette vide.'),
      el('div', { class: 'le-add' },
        button('Avancer', () => moveSelected(1), { title: 'Passer devant l\'élément du dessus (Page préc.)', disabled: !has || ed.selected + 1 >= list.length }),
        button('Reculer', () => moveSelected(-1), { title: 'Passer derrière l\'élément du dessous (Page suiv.)', disabled: !has || ed.selected <= 0 }),
        button('Dupliquer', duplicateSelected, { title: 'Ctrl+D', disabled: !has }),
        button('Supprimer', deleteSelected, { title: 'Suppr', disabled: !has, cls: 'secondary danger' })));
  }

  function select(index) {
    if (index !== ed.selected && index >= 0) ed.tab = 'element';
    ed.selected = index;
    ed.lastKey = '';
    paintLayers();
    paintSide();
    paintOverlay();
  }

  // --- etiquette (canevas) ------------------------------------------------------------------------------------------

  function svg(tag, attrs = {}, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) if (value !== false && value != null) node.setAttribute(key, value);
    for (const child of children) if (child) node.append(child);
    return node;
  }

  function paintCanvasBar() {
    const bar = root && root.querySelector('#le-canvas-bar');
    if (!bar) return;
    const toggle = (key, label, title) => el('label', { title },
      el('input', { type: 'checkbox', checked: view[key] ? 'checked' : false, onchange: (event) => { view[key] = event.target.checked; paintOverlay(); } }), label);
    bar.replaceChildren(
      button('−', () => zoom(0.8), { title: 'Dézoomer (Ctrl+-, ou Ctrl+molette)' }),
      el('span', { id: 'le-zoom' }, `${Math.round(view.scale / 4 * 100)} %`),
      button('+', () => zoom(1.25), { title: 'Zoomer (Ctrl++, ou Ctrl+molette)' }),
      button('Ajuster', () => { view.fit = true; layout(); }, { title: 'Afficher toute l\'étiquette (Ctrl+0)' }),
      el('span', { class: 'le-sep' }),
      toggle('grid', 'Grille', 'Grille de 1 mm (traits plus marqués tous les 5 mm), visible quand le zoom le permet.'),
      toggle('snap', 'Magnétisme', 'Aligne les éléments déplacés sur une grille de 0,5 mm et sur le centre de l\'étiquette. Maintenez Alt pendant le déplacement pour le désactiver.'),
      toggle('frames', 'Cadres', 'Affiche le cadre de chaque élément (utile pour les zones de texte).'),
      el('span', { class: 'hint le-help', title: 'Clic : sélectionner   Glisser : déplacer   Poignées : redimensionner\nMaj pendant le déplacement : un seul axe   Alt : sans magnétisme\nFlèches : déplacer de 0,1 mm (Maj : 1 mm)   Suppr : supprimer\nCtrl+C / Ctrl+V / Ctrl+D : copier, coller, dupliquer\nCtrl+Z / Ctrl+Y : annuler, rétablir   Ctrl+S : enregistrer\nCtrl+molette : zoom   Ctrl+0 : ajuster\nEspace + glisser ou clic molette + glisser : déplacer la vue\nClic droit : menu (premier plan, centrer...)' }, 'Aide (?)'));
  }

  function zoom(factor) {
    view.scale = Math.min(80, Math.max(0.5, view.scale * factor));
    view.fit = false;
    layout();
  }

  // taille de l'etiquette a l'ecran (view.scale : pixels ecran par mm ; 100 % = pixels de l'imprimante a 4 px/mm)
  function layout() {
    const pane = root && root.querySelector('#le-canvas');
    const stage = root && root.querySelector('#le-stage');
    if (!pane || !stage) return;
    const { w, h } = size();
    if (view.fit || !view.scale) {
      const width = Math.max(100, pane.clientWidth - 48);
      const height = Math.max(100, pane.clientHeight - 48);
      view.scale = Math.max(0.5, Math.min(width / w, height / h));
      view.fit = true;
    }
    stage.style.width = `${w * view.scale}px`;
    stage.style.height = `${h * view.scale}px`;
    const zoomLabel = root.querySelector('#le-zoom');
    if (zoomLabel) zoomLabel.textContent = `${Math.round(view.scale / 4 * 100)} %`;
    paintOverlay();
  }

  function schedulePreview() {
    if (rendering) { renderAgain = true; return; }
    rendering = true;
    requestAnimationFrame(async () => {
      const state = ed;
      try {
        const source = text();
        const [rendered, info] = await Promise.all([
          labelRender.call('render', source, null, LABEL_TITLE),
          labelRender.call('info', source, LABEL_TITLE),
        ]);
        if (state === ed && root && root.isConnected) {
          const canvas = root.querySelector('#le-image');
          if (rendered.ok && canvas) labelRender.paint(canvas, rendered);
          state.info = info;
          if (!info.ok) say(info.error, true);
          paintToolbar();
          paintReadouts();
          layout();
        }
      } catch (e) {
        if (state === ed) say(e.message || String(e), true);
      }
      rendering = false;
      if (renderAgain) { renderAgain = false; schedulePreview(); }
    });
  }

  function paintOverlay() {
    const overlay = root && root.querySelector('#le-overlay');
    if (!overlay || !ed) return;
    const { w, h } = size();
    const scale = view.scale || 1;
    overlay.setAttribute('viewBox', `0 0 ${w} ${h}`);
    overlay.setAttribute('width', w * scale);
    overlay.setAttribute('height', h * scale);
    const nodes = [];
    if (view.grid) {
      const step = scale >= 6 ? 1 : scale * 5 >= 6 ? 5 : 0;
      for (let mm = step; step && mm < w; mm += step) nodes.push(svg('line', { x1: mm, y1: 0, x2: mm, y2: h, class: mm % 5 ? 'le-grid-line' : 'le-grid-line strong' }));
      for (let mm = step; step && mm < h; mm += step) nodes.push(svg('line', { x1: 0, y1: mm, x2: w, y2: mm, class: mm % 5 ? 'le-grid-line' : 'le-grid-line strong' }));
    }
    // cadre des marges du type d'etiquette : rien n'est imprime en dehors
    const margins = ed.info && ed.info.ok ? ed.info.margins : null;
    if (margins && (margins.top || margins.bottom || margins.left || margins.right)) {
      const inner = { x: margins.left, y: margins.top, w: w - margins.left - margins.right, h: h - margins.top - margins.bottom };
      nodes.push(svg('path', { class: 'le-margin-shade', 'fill-rule': 'evenodd',
        d: `M0 0H${w}V${h}H0Z M${inner.x} ${inner.y}V${inner.y + inner.h}H${inner.x + inner.w}V${inner.y}Z` }));
      nodes.push(svg('rect', { class: 'le-margin', x: inner.x, y: inner.y, width: inner.w, height: inner.h }));
    }
    elements().forEach((element, index) => {
      if (index === ed.selected) return;
      const b = box(element);
      nodes.push(svg('rect', { class: view.frames ? 'le-frame shown' : 'le-frame', x: b.x, y: b.y, width: b.w, height: b.h, 'data-index': index }));
    });
    const element = selected();
    if (element) {
      const b = box(element);
      nodes.push(svg('rect', { class: 'le-selection', x: b.x, y: b.y, width: b.w, height: b.h }));
      const r = HANDLE_PX / scale;
      handles(b).forEach((point, handle) => {
        if (element.kind === 'qr' && handle % 2 === 1) return; // QR : coins seulement
        nodes.push(svg('rect', { class: `le-handle h${handle}`, x: point.x - r, y: point.y - r, width: 2 * r, height: 2 * r, 'data-handle': handle }));
      });
      if (drag && drag.mode !== 'pan') {
        nodes.push(svg('text', { class: 'le-drag-info', x: b.x, y: b.y + b.h + 14 / scale, 'font-size': 12 / scale },
          document.createTextNode(`${b.x.toFixed(1)} ; ${b.y.toFixed(1)}  -  ${b.w.toFixed(1)} x ${b.h.toFixed(1)} mm`)));
      }
    }
    if (drag && drag.guideX) nodes.push(svg('line', { class: 'le-guide', x1: w / 2, y1: 0, x2: w / 2, y2: h }));
    if (drag && drag.guideY) nodes.push(svg('line', { class: 'le-guide', x1: 0, y1: h / 2, x2: w, y2: h / 2 }));
    overlay.replaceChildren(...nodes);
  }

  // poignees : 0 haut-gauche, puis sens horaire (1 haut, 2 haut-droite, 3 droite...)
  function handles(b) {
    return [{ x: b.x, y: b.y }, { x: b.x + b.w / 2, y: b.y }, { x: b.x + b.w, y: b.y }, { x: b.x + b.w, y: b.y + b.h / 2 },
      { x: b.x + b.w, y: b.y + b.h }, { x: b.x + b.w / 2, y: b.y + b.h }, { x: b.x, y: b.y + b.h }, { x: b.x, y: b.y + b.h / 2 }];
  }

  let drag = null;
  let spaceHeld = false;

  function pointMm(event) {
    const overlay = root.querySelector('#le-overlay');
    const rect = overlay.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / view.scale, y: (event.clientY - rect.top) / view.scale };
  }

  function hit(point) {
    const list = elements();
    for (let index = list.length - 1; index >= 0; index--) {
      const b = box(list[index]);
      if (point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + b.h) return index;
    }
    return -1;
  }

  function bindCanvas() {
    const pane = root.querySelector('#le-canvas');
    const overlay = root.querySelector('#le-overlay');
    new ResizeObserver(() => { if (view.fit) layout(); }).observe(pane);
    pane.addEventListener('wheel', (event) => {
      if (!event.ctrlKey) return; // defilement natif ; Ctrl : zoom
      event.preventDefault();
      zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15);
    }, { passive: false });
    pane.addEventListener('pointerdown', (event) => {
      pane.focus({ preventScroll: true });
      closeMenu();
      if (event.button === 1 || (event.button === 0 && spaceHeld)) { // deplacer la vue
        drag = { mode: 'pan', x: event.clientX, y: event.clientY, left: pane.scrollLeft, top: pane.scrollTop };
        pane.setPointerCapture(event.pointerId);
        event.preventDefault();
        return;
      }
      if (event.button !== 0 || !overlay.contains(event.target) && event.target !== pane && !root.querySelector('#le-stage').contains(event.target)) return;
      const point = pointMm(event);
      const handle = event.target.dataset && event.target.dataset.handle !== undefined ? Number(event.target.dataset.handle) : -1;
      if (handle < 0) {
        const index = hit(point);
        if (index !== ed.selected) select(index);
        if (index < 0) return;
      }
      drag = { mode: handle >= 0 ? 'resize' : 'move', handle, start: point, box: box(selected()), moved: false };
      pane.setPointerCapture(event.pointerId);
    });
    pane.addEventListener('pointermove', (event) => {
      const point = pointMm(event);
      const status = root.querySelector('#le-canvas-status');
      const { w, h } = size();
      if (status) status.textContent = point.x >= 0 && point.y >= 0 && point.x <= w && point.y <= h
        ? `x ${point.x.toFixed(1)} mm   y ${point.y.toFixed(1)} mm` : `${w} x ${h} mm`;
      if (!drag) return;
      if (drag.mode === 'pan') {
        pane.scrollLeft = drag.left - (event.clientX - drag.x);
        pane.scrollTop = drag.top - (event.clientY - drag.y);
        return;
      }
      let dx = point.x - drag.start.x;
      let dy = point.y - drag.start.y;
      if (!drag.moved && Math.hypot(dx, dy) * view.scale < 3) return; // un simple clic ne deplace rien
      if (!drag.moved) { change('', () => {}); drag.moved = true; }
      const snapping = view.snap && !event.altKey;
      const snap = (value) => (snapping ? Math.round(value / GRID_MM) * GRID_MM : value);
      const element = selected();
      const b = { ...drag.box };
      drag.guideX = drag.guideY = false;
      if (drag.mode === 'move') {
        if (event.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; } // un seul axe
        b.x = snap(b.x + dx);
        b.y = snap(b.y + dy);
        if (snapping) { // centre de l'etiquette, avec un repere
          const tolerance = 6 / view.scale;
          if (Math.abs(b.x + b.w / 2 - w / 2) < tolerance) { b.x = (w - b.w) / 2; drag.guideX = true; }
          if (Math.abs(b.y + b.h / 2 - h / 2) < tolerance) { b.y = (h - b.h) / 2; drag.guideY = true; }
        }
      } else {
        const handle = drag.handle;
        const left = handle === 0 || handle === 6 || handle === 7;
        const right = handle >= 2 && handle <= 4;
        const top = handle <= 2;
        const bottom = handle >= 4 && handle <= 6;
        const minimum = element.kind === 'qr' ? MIN_QR_MM : 1;
        let x0 = b.x; let y0 = b.y; let x1 = b.x + b.w; let y1 = b.y + b.h;
        if (left) x0 = Math.min(snap(x0 + dx), x1 - minimum);
        if (right) x1 = Math.max(snap(x1 + dx), x0 + minimum);
        if (top) y0 = Math.min(snap(y0 + dy), y1 - minimum);
        if (bottom) y1 = Math.max(snap(y1 + dy), y0 + minimum);
        if (element.kind === 'qr') { // reste carre, ancre au coin oppose
          const side = Math.max(x1 - x0, y1 - y0);
          if (left) x0 = x1 - side; else x1 = x0 + side;
          if (top) y0 = y1 - side; else y1 = y0 + side;
        }
        Object.assign(b, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
      setBox(element, b);
      ed.lastKey = 'drag';
      schedulePreview();
      paintOverlay();
    });
    const end = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      paintOverlay();
      if (moved) { paintToolbar(); paintSide(); }
    };
    pane.addEventListener('pointerup', end);
    pane.addEventListener('pointercancel', end);
    pane.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const index = hit(pointMm(event));
      if (index >= 0 && index !== ed.selected) select(index);
      openMenu(event.clientX, event.clientY);
    });
    pane.addEventListener('keydown', (event) => {
      if (event.key === ' ') { spaceHeld = true; event.preventDefault(); return; }
      if (!selected() || event.ctrlKey || event.metaKey) return;
      const step = event.shiftKey ? 1 : 0.1; // fleches : 0,1 mm (Maj : 1 mm)
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[event.key]) { event.preventDefault(); nudgeSelected(...moves[event.key]); }
    });
    pane.addEventListener('keyup', (event) => { if (event.key === ' ') spaceHeld = false; });
  }

  let menu = null;
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function openMenu(x, y) {
    closeMenu();
    const has = !!selected();
    const last = elements().length - 1;
    const item = (label, run, enabled = true, hint = '') => el('button', { type: 'button', disabled: !enabled,
      onclick: () => { closeMenu(); run(); } }, label, hint ? el('span', { class: 'hint' }, hint) : '');
    menu = el('div', { class: 'le-menu', role: 'menu' },
      item('Dupliquer', duplicateSelected, has, 'Ctrl+D'),
      item('Copier', copySelected, has, 'Ctrl+C'),
      item('Coller', paste, !!clipboard, 'Ctrl+V'),
      item('Supprimer', deleteSelected, has, 'Suppr'),
      el('hr'),
      item('Premier plan', () => moveElement(ed.selected, last), has && ed.selected < last),
      item('Avancer', () => moveSelected(1), has && ed.selected < last, 'Page préc.'),
      item('Reculer', () => moveSelected(-1), has && ed.selected > 0, 'Page suiv.'),
      item('Arrière-plan', () => moveElement(ed.selected, 0), has && ed.selected > 0),
      el('hr'),
      item('Tourner à droite (90°)', () => rotateSelected(1), has, 'Ctrl+R'),
      item('Tourner à gauche (90°)', () => rotateSelected(-1), has, 'Ctrl+Maj+R'),
      el('hr'),
      item('Centrer horizontalement', () => alignSelected(0, 2), has),
      item('Centrer verticalement', () => alignSelected(2, 0), has),
      el('hr'),
      item('Ajuster la vue', () => { view.fit = true; layout(); }, true, 'Ctrl+0'));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    if (rect.bottom > innerHeight) menu.style.top = `${Math.max(0, innerHeight - rect.height - 4)}px`;
    if (rect.right > innerWidth) menu.style.left = `${Math.max(0, innerWidth - rect.width - 4)}px`;
    setTimeout(() => document.addEventListener('pointerdown', (event) => { if (menu && !menu.contains(event.target)) closeMenu(); }, { once: true }), 0);
  }

  // --- proprietes ---------------------------------------------------------------------------------------------------

  const SIDE_TABS = [['element', 'Élément'], ['label', 'Étiquette'], ['placeholders', 'Placeholders']];

  function paintSide() {
    const pane = root && root.querySelector('#le-side');
    if (!pane) return;
    const tabs = el('div', { class: 'desk-tabs small', role: 'tablist' }, ...SIDE_TABS.map(([id, label]) =>
      el('button', { type: 'button', role: 'tab', class: ed.tab === id ? 'active' : '', 'aria-selected': String(ed.tab === id),
        onclick: () => { ed.tab = id; paintSide(); } }, label)));
    const body = ed.tab === 'label' ? labelTab() : ed.tab === 'placeholders' ? placeholdersTab() : elementTab();
    pane.replaceChildren(tabs, el('div', { class: 'le-side-body' }, ...body));
    paintReadouts();
  }

  // champ lie a une propriete : une etape d'annulation par champ, sans redessiner le panneau (le focus reste)
  function field(label, element, key, { type = 'number', step = '0.1', min = null, max = null, get = null, set = null, title = '' } = {}) {
    const id = `le-f-${key}`;
    const value = get ? get() : element[key];
    const input = el('input', { id, type, step, min, max, value: value === undefined || value === null ? '' : String(type === 'number' ? r2(Number(value)) : value) });
    input.addEventListener('input', () => {
      const raw = type === 'number' ? Number(input.value) : input.value;
      if (type === 'number' && (input.value === '' || !Number.isFinite(raw))) return;
      const clamped = type === 'number' ? Math.min(max ?? Infinity, Math.max(min ?? -Infinity, raw)) : raw;
      change(`${ed.selected}:${key}`, () => { if (set) set(clamped); else element[key] = clamped; });
      if (key === 'id') paintLayers();
    });
    return el('div', { class: 'dl-row', title }, el('label', { for: id }, label), input);
  }

  function textArea(label, element, key, rows = 4) {
    const input = el('textarea', { rows: String(rows), spellcheck: 'false' });
    input.value = element[key] || '';
    input.addEventListener('input', () => change(`${ed.selected}:${key}`, () => { element[key] = input.value; }));
    return el('div', { class: 'le-block' }, el('label', {}, label), input);
  }

  function choice(label, options, current, onchange, title = '') {
    const select = el('select', { onchange: (event) => onchange(event.target.value) },
      ...options.map(([value, text]) => el('option', { value, selected: String(value) === String(current) ? 'selected' : false }, text)));
    return el('div', { class: 'dl-row', title }, el('label', {}, label), select);
  }

  function elementTab() {
    const element = selected();
    if (!element) return [el('p', { class: 'hint' }, 'Cliquez sur un élément de l\'étiquette (ou dans les calques) pour le modifier.')];
    const out = [field('Identifiant', element, 'id', { type: 'text', title: 'Nom du calque (pour s\'y retrouver).' })];
    if (element.kind === 'text') out.push(textArea('Texte (Entrée = nouvelle ligne)', element, 'text', 5));
    else if (element.kind === 'qr') out.push(textArea('Contenu du QR code', element, 'payload', 3));
    else if (element.kind === 'barcode') out.push(textArea('Contenu du code-barres', element, 'payload', 1));
    else {
      const names = [...labelStore.images.keys()].sort().map((name) => `images/${name}`);
      if (element.path && !names.includes(element.path)) names.unshift(element.path);
      out.push(choice('Image', names.map((name) => [name, name]), element.path,
        (value) => change('', () => { element.path = value; }, { structural: true })));
      out.push(el('div', { class: 'dl-row' }, el('span', {}, ''),
        el('label', { class: 'button-link secondary le-upload' }, 'Envoyer une image…',
          el('input', { type: 'file', accept: 'image/png,image/jpeg', hidden: true, onchange: (event) => uploadImage(event.target.files[0]) }))));
      out.push(el('p', { class: 'hint' }, 'PNG ou JPEG de 2 Mo au plus, gardé par le serveur avec les modèles.'));
    }
    const qr = element.kind === 'qr';
    const b = () => box(element);
    const setPart = (part) => (value) => { const current = b(); current[part] = value; if (qr && part === 'w') current.h = value; setBox(element, current); };
    out.push(el('h4', {}, 'Position et taille (mm)'),
      field('X', element, 'x', { get: () => b().x, set: setPart('x') }),
      field('Y', element, 'y', { get: () => b().y, set: setPart('y') }));
    if (qr) out.push(field('Taille', element, 'w', { step: '0.5', min: MIN_QR_MM, max: 100, get: () => b().w, set: setPart('w') }));
    else out.push(field('Largeur', element, 'w', { get: () => b().w, set: setPart('w') }), field('Hauteur', element, 'h', { get: () => b().h, set: setPart('h') }));
    out.push(el('div', { class: 'dl-row' }, el('span', {}, `Rotation : ${rotationOf(element)}°`),
      el('div', { class: 'le-buttons' },
        button('Gauche', () => rotateSelected(-1), { title: 'Tourner d\'un quart de tour vers la gauche (Ctrl+Maj+R)' }),
        button('Droite', () => rotateSelected(1), { title: 'Tourner d\'un quart de tour vers la droite (Ctrl+R)' }))));
    out.push(el('div', { class: 'le-block' }, el('span', {}, 'Aligner sur l\'étiquette'),
      el('div', { class: 'le-align' },
        button('Gauche', () => alignSelected(-1, 2)), button('Centre', () => alignSelected(0, 2)), button('Droite', () => alignSelected(1, 2)),
        button('Haut', () => alignSelected(2, -1)), button('Milieu', () => alignSelected(2, 0)), button('Bas', () => alignSelected(2, 1)))));
    if (element.kind === 'text') {
      out.push(el('h4', {}, 'Texte'),
        choice('Police', [['', 'Normale (DejaVu Sans)'], ['mono', 'Chasse fixe (DejaVu Sans Mono)'], ['pixel', 'Pixel, très petite']], element.font || '',
          (value) => change('', () => { if (value) element.font = value; else delete element.font; }, { structural: true }),
          'Chasse fixe : tous les caractères ont la même largeur (codes, numéros alignés).\nPixel : police dessinée point par point, sans lissage, lisible jusqu\'à 1 pixel par point (ligne de 8 px, 1 mm à 203 dpi). La taille est arrondie à un nombre entier de pixels par point.'),
        field('Taille police (mm)', element, 'font_size_mm', { step: '0.1', min: 0.5, max: 30 }));
      if (element.font === 'pixel') {
        const ppmm = Number(media().pixels_per_mm) || 8;
        const dot = Math.max(1, Math.round(Number(element.font_size_mm) * ppmm / PIXEL_FONT_ROWS));
        out.push(el('p', { class: 'hint' }, `${dot} px par point : capitales de ${PIXEL_FONT_CAP * dot} px, ligne de ${PIXEL_FONT_PITCH * dot} px (${(PIXEL_FONT_PITCH * dot / ppmm).toFixed(2)} mm) `,
          button('Plus petite possible', () => change('', () => { element.font_size_mm = r2(Math.max(0.5, PIXEL_FONT_ROWS / ppmm)); }, { structural: true }))));
      }
      out.push(el('div', { class: 'dl-row' }, el('span', {}, ''),
        el('label', {}, el('input', { type: 'checkbox', checked: element.bold ? 'checked' : false,
          onchange: (event) => change('', () => { element.bold = event.target.checked ? 1 : 0; }) }), 'Gras')),
      choice('Alignement du texte', [['left', 'Gauche'], ['center', 'Centré'], ['right', 'Droite']], element.align || 'left',
        (value) => change('', () => { element.align = value; })));
    } else if (qr) {
      out.push(el('h4', {}, 'QR code'),
        choice('Correction', [[0, 'L (7 %)'], [1, 'M (15 %)'], [2, 'Q (25 %)'], [3, 'H (30 %)']], element.ecc ?? 1,
          (value) => change('', () => { element.ecc = Number(value); }),
          'Plus la correction est élevée, plus le QR résiste aux salissures, mais plus il contient de modules (donc de petits carrés) pour la même taille.'),
        field('Marge (modules)', element, 'quiet_zone', { step: '1', min: 0, max: 4, title: 'Zone blanche autour du QR, comprise dans sa taille. La norme recommande 4 modules ; 2 suffisent en général pour une douchette.' }),
        el('p', { class: 'le-readout', 'data-readout': 'qr' }),
        el('p', { class: 'hint' }, 'Le masque est choisi automatiquement (le meilleur des 8 de la norme).'));
    } else if (element.kind === 'barcode') {
      out.push(el('h4', {}, 'Code-barres (Code 128)'),
        field('Marge (modules)', element, 'quiet_zone', { step: '1', min: 0, max: 20, title: 'Zone blanche de chaque côté, comprise dans la largeur. La norme en demande 10 ; une douchette se contente souvent de 5.' }),
        el('p', { class: 'le-readout', 'data-readout': 'barcode' }),
        el('p', { class: 'hint' }, 'Sur un objet rond, faites courir le code dans la longueur : les barres font le tour de l\'objet.'));
    } else {
      out.push(el('h4', {}, 'Rendu noir et blanc'),
        el('div', { class: 'dl-row' }, el('span', {}, ''),
          el('label', {}, el('input', { type: 'checkbox', checked: element.dither ? 'checked' : false,
            onchange: (event) => change('', () => { element.dither = event.target.checked ? 1 : 0; }) }), 'Tramage (niveaux de gris)')),
        field('Seuil noir/blanc', element, 'threshold', { type: 'range', step: '1', min: 0, max: 255 }));
    }
    out.push(el('div', { class: 'le-buttons le-end' },
      button('Dupliquer', duplicateSelected, { title: 'Ctrl+D' }),
      button('Supprimer', deleteSelected, { title: 'Suppr', cls: 'secondary danger' })));
    return out;
  }

  // lisibilite des codes : pixels par module, calcules par le moteur (info.qr_modules)
  function paintReadouts() {
    const node = root && root.querySelector('[data-readout]');
    const element = selected();
    if (!node || !element || !ed.info || !ed.info.ok) return;
    const module = ed.info.qr_modules[element.id];
    if (node.dataset.readout === 'qr') {
      node.className = `le-readout ${module >= 3 ? 'good' : module === 2 ? 'warn' : 'bad'}`;
      node.textContent = module >= 3 ? `${module} px par module : bonne lisibilité` : module === 2 ? '2 px par module : lisible, sans marge d\'erreur' : 'QR trop petit pour son contenu';
    } else {
      node.className = `le-readout ${module >= 2 ? 'good' : module === 1 ? 'warn' : 'bad'}`;
      node.textContent = module >= 2 ? `${module} px par barre fine : bonne lisibilité` : module === 1 ? '1 px par barre fine : lisible à la douchette, téléphone à tenir près'
        : 'Code-barres trop étroit pour son contenu, ou contenu vide ou non encodable (accents ?)';
    }
  }

  // types d'etiquettes connus : ceux des modeles du serveur (comme la liste du poste, reconstruite a la lecture)
  function knownTypes() {
    const types = new Map();
    for (const state of [...drafts.values()]) if (state.doc.label_type && state.doc.label_type.name) types.set(state.doc.label_type.name, state.doc.label_type);
    for (const type of labelTypes.memory) if (!types.has(type.name)) types.set(type.name, type);
    for (const [name, entry] of labelTypes.list) types.set(name, entry.type);
    return [...types.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }

  function labelTab() {
    const doc = ed.doc;
    const m = media();
    const out = [
      field('Nom', doc, 'name', { type: 'text', title: 'Nom affiché dans la liste des modèles.' }),
      choice('Usage', labelStore.categories.map((category) => [category.id, category.label]), doc.category || 'generic',
        (value) => rewrite('', 'setCategory', value), (labelStore.category(doc.category) || {}).description || ''),
      el('p', { class: 'hint' }, `Fichier : ${ed.name || 'pas encore enregistré'}`),
      el('h4', {}, 'Format'),
    ];
    const types = knownTypes();
    const current = doc.label_type ? doc.label_type.name : '';
    out.push(choice('Type d\'étiquette', [['', current ? '(format libre)' : '(format libre, choisi par le poste à l\'impression)'], ...types.map((type) => [type.name, type.name])], current,
      (value) => rewrite('', 'applyLabelType', value ? types.find((type) => type.name === value) : null),
      'Rouleau sur lequel ce modèle s\'imprime : format, orientation d\'impression et support. Les types se gèrent dans l\'onglet « Types d\'étiquettes ».'));
    if (doc.label_type) {
      out.push(el('p', { class: 'hint', id: 'le-type-summary' }));
      engine('labelTypeInfo', doc.label_type).then((info) => {
        const node = root.querySelector('#le-type-summary');
        if (node) node.textContent = info.summary;
      }).catch(() => {});
      const known = labelTypes.list.get(doc.label_type.name);
      if (known && JSON.stringify(known.type) !== JSON.stringify(doc.label_type)) {
        out.push(el('p', { class: 'le-warn' }, 'Le type a changé depuis. ', button('Mettre à jour', () => rewrite('', 'applyLabelType', known.type))));
      }
    }
    out.push(el('p', {}, button('Types d\'étiquettes…', () => deskGo('editeur/types'))));
    const locked = !!doc.label_type; // format donne par le type
    const sizeField = (label, key) => {
      const node = field(label, m, key, { step: '1', min: 1, max: 300, set: (value) => { m[key] = value; view.fit = true; } });
      if (locked) node.querySelector('input').disabled = true;
      return node;
    };
    out.push(sizeField('Largeur (mm)', 'width_mm'), sizeField('Hauteur (mm)', 'height_mm'));
    if (!locked) {
      out.push(choice('Orientation', [['portrait', 'Portrait'], ['landscape', 'Paysage']], m.orientation || 'landscape',
        (value) => { view.fit = true; change('', () => { m.orientation = value; }, { structural: true }); }));
    } else {
      out.push(designRotation());
    }
    out.push(field('Pixels / mm', m, 'pixels_per_mm', { step: '1', min: 1, max: 20, set: (value) => { m.pixels_per_mm = value; },
      title: 'Résolution de l\'imprimante (8 px/mm = 203 dpi : Niimbot B1, imprimantes TSPL / ZPL en 203 dpi).' }));
    const { w, h } = size();
    const ppmm = Number(m.pixels_per_mm) || 8;
    out.push(el('p', { class: 'hint' }, `Résolution : ${Math.round(w * ppmm)} x ${Math.round(h * ppmm)} px`));
    out.push(el('h4', {}, 'Valeurs d\'aperçu'),
      el('p', { class: 'hint' }, 'Remplacent les placeholders dans l\'aperçu ; à l\'impression, ce sont les vraies valeurs. Les URLs et iid courts suivent ceux du serveur (code de l\'antenne compris) : le QR a la taille du vrai.'));
    const names = ed.info && ed.info.ok ? ed.info.placeholders : [];
    for (const name of names) {
      const node = field(name, parameters(), name, { type: 'text', get: () => (name === 'titre' ? LABEL_TITLE : (ed.info.parameters[name] ?? parameters()[name] ?? '')) });
      if (name === 'titre') { node.querySelector('input').disabled = true; node.title = 'Nom de l\'antenne, défini dans les Réglages du poste.'; }
      out.push(node);
    }
    if (!names.length) out.push(el('p', { class: 'hint' }, 'Aucun placeholder dans ce modèle.'));
    return out;
  }

  function designRotation() {
    const quarter = (((ed.doc.design_rotation || 0) % 360) + 360) % 360 / 90;
    const names = ['Comme le type', 'Quart de tour horaire', 'Retourné', 'Quart de tour anti-horaire'];
    return choice('Sens du modèle', names.map((name, index) => [index, name]), quarter, (value) => { view.fit = true; rewrite('', 'setDesignRotation', Number(value)); },
      'Pour ce modèle seulement : le modèle se dessine dans ce sens et il est tourné à l\'impression pour tenir sur le même rouleau, dans le même sens de défilement. Le type d\'étiquette ne change pas (même rouleau chargé, mêmes autres modèles).');
  }

  function placeholdersTab() {
    const category = labelStore.category(ed.doc.category) || { label: 'Générique', description: '', placeholders: [] };
    const table = (list) => el('table', { class: 'le-ph' }, el('tbody', {}, ...list.map((entry) => el('tr', {},
      el('td', {}, el('button', { type: 'button', class: 'linkish', onclick: () => insertPlaceholder(entry.name) }, `{{${entry.name}}}`)),
      el('td', {}, entry.description, el('div', { class: 'hint' }, `ex : ${entry.example}`))))));
    const out = [
      el('p', {}, `Usage du modèle : ${category.label}. ${category.description}`),
      el('p', { class: 'hint' }, 'Cliquez sur un nom pour l\'insérer dans l\'élément sélectionné (texte : ajouté à la fin, QR : remplacé).'),
    ];
    if (category.placeholders.length) out.push(el('h4', {}, 'Spécifiques'), table(category.placeholders));
    out.push(el('h4', {}, 'Communs à toutes les étiquettes'), table(labelStore.common));
    const others = labelStore.categories.filter((other) => other.id !== ed.doc.category && other.placeholders.length);
    if (others.length) {
      out.push(el('details', {}, el('summary', {}, 'Autres usages'),
        ...others.map((other) => el('details', { class: 'le-sub' }, el('summary', {}, other.label), table(other.placeholders)))));
    }
    return out;
  }

  // --- raccourcis -----------------------------------------------------------------------------------------------

  document.addEventListener('keydown', (event) => {
    if (!ed || !root || !root.isConnected || !root.querySelector('.le-editor')) return;
    if (document.querySelector('dialog[open], .dialog-backdrop')) return;
    const key = event.key.toLowerCase();
    const ctrl = event.ctrlKey || event.metaKey;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
    const run = (fn) => { event.preventDefault(); fn(); };
    if (ctrl && key === 's') return run(() => (event.shiftKey ? (ed.form = 'saveas', paintToolbar()) : save()));
    if (ctrl && key === 'o') return run(() => deskGo('editeur'));
    if (ctrl && event.altKey && key === 'n') return run(() => create()); // Ctrl+N est pris par le navigateur
    if (typing) return; // un champ garde ses propres raccourcis
    if (ctrl && key === 'z') return run(event.shiftKey ? redo : undo);
    if (ctrl && key === 'y') return run(redo);
    if (ctrl && key === 'd') return run(duplicateSelected);
    if (ctrl && key === 'r') return run(() => rotateSelected(event.shiftKey ? -1 : 1));
    if (ctrl && key === 'c' && selected()) return run(copySelected);
    if (ctrl && key === 'x' && selected()) return run(() => { copySelected(); deleteSelected(); });
    if (ctrl && key === 'v' && clipboard) return run(paste);
    if (ctrl && (key === '0')) return run(() => { view.fit = true; layout(); });
    if (ctrl && (key === '=' || key === '+')) return run(() => zoom(1.25));
    if (ctrl && key === '-') return run(() => zoom(0.8));
    if (!ctrl && (event.key === 'Delete' || event.key === 'Backspace') && selected()) return run(deleteSelected);
    if (event.key === 'PageUp' && selected()) return run(() => moveSelected(1));
    if (event.key === 'PageDown' && selected()) return run(() => moveSelected(-1));
    return undefined;
  });

  // brouillon pas enregistre : le navigateur demande avant de quitter la page
  window.addEventListener('beforeunload', (event) => {
    if ([...drafts.values()].some(isDirty)) { event.preventDefault(); event.returnValue = ''; }
  });

  function escape() {
    if (menu) { closeMenu(); return true; }
    if (ed && ed.form) { ed.form = null; paintToolbar(); return true; }
    if (ed && ed.selected >= 0) { select(-1); return true; }
    return false;
  }

  // --- types d'etiquettes (onglet du poste) --------------------------------------------------------------------------

  // list : types lus dans les modeles du serveur (nom -> { type, uses: [noms], conflict }) ; memory : crees ici
  const labelTypes = { list: new Map(), memory: [] };

  async function loadTypes() {
    await labelStore.load();
    const list = new Map();
    for (const template of labelStore.data.templates) {
      const row = await labelStore.content(template.name);
      let doc;
      try { doc = JSON.parse(row.content); } catch (e) { continue; }
      const type = doc.label_type;
      if (!type || !type.name) continue;
      const normalized = (await engine('labelTypeInfo', type)).type;
      const entry = list.get(type.name);
      if (!entry) list.set(type.name, { type: normalized, saved: normalized, uses: [template.name], conflict: false });
      else {
        entry.uses.push(template.name);
        entry.conflict = entry.conflict || JSON.stringify(entry.saved) !== JSON.stringify(normalized);
      }
    }
    // modifications pas encore enregistrees : gardees a la relecture
    for (const [name, entry] of labelTypes.list) {
      const fresh = list.get(name);
      if (fresh && JSON.stringify(entry.type) !== JSON.stringify(entry.saved) && JSON.stringify(fresh.saved) === JSON.stringify(entry.saved)) fresh.type = entry.type;
    }
    labelTypes.list = list;
    labelTypes.memory = labelTypes.memory.filter((type) => !list.has(type.name));
  }

  let typesRoot = null;
  let typeSelected = '';
  let typeMessage = '';

  async function renderTypes(node) {
    typesRoot = node;
    node.replaceChildren(el('div', { class: 'desk-page desk-le' }, el('p', { class: 'hint le-pad' }, 'Lecture des types des modèles…')));
    try {
      await loadTypes();
      paintTypes();
    } catch (e) {
      node.replaceChildren(el('div', { class: 'desk-page desk-le' }, el('p', { class: 'error' }, e.message || String(e))));
    }
  }

  function typeEntry(name) {
    if (labelTypes.list.has(name)) return labelTypes.list.get(name);
    const type = labelTypes.memory.find((entry) => entry.name === name);
    return type ? { type, saved: type, uses: [], conflict: false, memory: true } : null;
  }

  function paintTypes() {
    if (!typesRoot || !typesRoot.isConnected) return;
    const names = [...labelTypes.list.keys(), ...labelTypes.memory.map((type) => type.name)].sort((a, b) => a.localeCompare(b, 'fr'));
    const rows = names.map((name) => {
      const entry = typeEntry(name);
      let stateText = entry.memory ? 'en mémoire' : nb(entry.uses.length, 'modèle');
      if (!entry.memory && JSON.stringify(entry.type) !== JSON.stringify(entry.saved)) stateText += ', modifié';
      if (entry.conflict) stateText += ', valeurs différentes';
      return el('li', { class: name === typeSelected ? 'active' : '' },
        el('button', { type: 'button', onclick: () => { typeSelected = name; paintTypes(); } },
          el('strong', {}, name), el('span', { class: 'hint' }, ` ${stateText}`)));
    });
    const entry = typeSelected ? typeEntry(typeSelected) : null;
    typesRoot.replaceChildren(el('div', { class: 'desk-page desk-le' },
      el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist' },
        el('button', { type: 'button', role: 'tab', onclick: () => deskGo('editeur') }, 'Modèles'),
        el('button', { type: 'button', role: 'tab', onclick: () => deskGo('editeur/usages') }, 'Usages'),
        el('button', { type: 'button', role: 'tab', class: 'active', 'aria-selected': 'true' }, 'Types d\'étiquettes')),
      el('p', { class: 'hint le-pad' }, 'Un type d\'étiquette décrit un rouleau : sa taille (largeur dans le sens de la tête d\'impression), l\'orientation d\'impression du modèle et le support. Chaque modèle garde son type dans son fichier ; la liste est reconstruite à la lecture des modèles. Un type créé ici reste en mémoire jusqu\'à ce qu\'un modèle l\'enregistre.'),
      el('div', { class: 'desk-list-bar' }, button('Nouveau type', newType, { iconName: 'plus', cls: '' }), typeMessage ? el('span', {}, typeMessage) : ''),
      el('div', { class: 'le-types' },
        rows.length ? el('ul', { class: 'le-layer-list' }, ...rows) : el('p', { class: 'hint' }, 'Aucun type pour l\'instant.'),
        el('div', { class: 'le-type-form' }, ...(entry ? typeForm(entry) : [el('p', { class: 'hint' }, 'Choisissez un type à gauche, ou créez-en un.')])))));
  }

  function newType() {
    let name = 'Nouveau type';
    for (let suffix = 2; typeEntry(name); suffix++) name = `Nouveau type ${suffix}`;
    labelTypes.memory.push({ name, width_mm: 40, height_mm: 30, rotation: 0, support: 'direct' });
    typeSelected = name;
    paintTypes();
  }

  function typeForm(entry) {
    const type = entry.type;
    const update = (mutate) => {
      const next = { ...type };
      mutate(next);
      engine('labelTypeInfo', next).then((info) => {
        if (entry.memory) labelTypes.memory[labelTypes.memory.indexOf(type)] = info.type;
        else entry.type = info.type;
        if (info.type.name !== typeSelected) typeSelected = info.type.name;
        if (!entry.memory && info.type.name !== entry.saved.name) { // renomme : la liste suit le nouveau nom
          labelTypes.list.delete(entry.saved.name);
          labelTypes.list.set(info.type.name, entry);
        }
        paintTypes();
      }).catch((e) => { typeMessage = e.message; paintTypes(); });
    };
    const number = (label, key, { min, max, step = '0.1', title = '' }) => {
      const input = el('input', { type: 'number', min, max, step, value: String(type[key] ?? '') });
      input.addEventListener('change', () => { const value = Number(input.value); if (Number.isFinite(value)) update((next) => { next[key] = Math.min(max, Math.max(min, value)); }); });
      return el('div', { class: 'dl-row', title }, el('label', {}, label), input);
    };
    const name = el('input', { type: 'text', value: type.name });
    name.addEventListener('change', () => {
      const value = name.value.trim();
      if (!value || (value !== type.name && typeEntry(value))) { name.value = type.name; return; }
      update((next) => { next.name = value; });
    });
    const uniform = type.margin_top_mm === undefined;
    const marginHelp = 'Cadre pointillé orange dans l\'éditeur : rien n\'est imprimé en dehors. 1 mm par défaut : l\'imprimante peut se décaler de quelques dixièmes sans rien couper.';
    const out = [
      el('div', { class: 'dl-row', title: 'Nom unique, choisi pour l\'étiquette chargée dans les Réglages du poste.' }, el('label', {}, 'Nom'), name),
      number('Largeur (mm)', 'width_mm', { min: 1, max: 300, step: '1', title: 'Dans le sens de la tête d\'impression (largeur du rouleau, sans le support).' }),
      number('Hauteur (mm)', 'height_mm', { min: 1, max: 500, step: '1', title: 'Dans le sens du défilement, sans l\'espace entre deux étiquettes.' }),
      choice('Orientation d\'impression', [[0, 'Droite'], [90, 'Quart de tour horaire'], [180, 'Retournée'], [270, 'Quart de tour anti-horaire']], type.rotation || 0,
        (value) => update((next) => { next.rotation = Number(value); }), 'Comment le modèle est posé sur l\'étiquette qui sort de l\'imprimante.'),
      choice('Support', [['direct', 'Thermique direct (sans ruban)'], ['transfer', 'Transfert thermique (ruban)']], type.support || 'direct',
        (value) => update((next) => { next.support = value; }), 'Imprimantes TSPL / ZPL : ruban ou non. La Niimbot B1 imprime toujours en thermique direct.'),
      el('div', { class: 'dl-row' }, el('span', {}, ''), el('label', { title: 'Décochée : une marge pour chaque côté (haut, bas, gauche, droite).' },
        el('input', { type: 'checkbox', checked: uniform ? 'checked' : false, onchange: (event) => update((next) => {
          const all = next.margin_top_mm ?? next.margin_mm ?? 1;
          for (const side of ['top', 'bottom', 'left', 'right']) delete next[`margin_${side}_mm`];
          if (event.target.checked) next.margin_mm = all;
          else { delete next.margin_mm; for (const side of ['top', 'bottom', 'left', 'right']) next[`margin_${side}_mm`] = all; }
        }) }), 'Même marge des quatre côtés')),
    ];
    if (uniform) out.push(number('Marge de chaque côté (mm)', 'margin_mm', { min: 0, max: 10, title: marginHelp }));
    else {
      out.push(number('Marge en haut (mm)', 'margin_top_mm', { min: 0, max: 10, title: `Bord de l'étiquette qui sort en premier de l'imprimante. ${marginHelp}` }),
        number('Marge en bas (mm)', 'margin_bottom_mm', { min: 0, max: 10, title: `Bord de l'étiquette qui sort en dernier de l'imprimante. ${marginHelp}` }),
        number('Marge à gauche (mm)', 'margin_left_mm', { min: 0, max: 10, title: `À gauche de l'étiquette qui sort de l'imprimante, vue de face. ${marginHelp}` }),
        number('Marge à droite (mm)', 'margin_right_mm', { min: 0, max: 10, title: `À droite de l'étiquette qui sort de l'imprimante, vue de face. ${marginHelp}` }));
    }
    if (type.margin_mm === undefined && uniform) type.margin_mm = 1; // defaut du poste (ecrit seulement s'il change)
    const summary = el('p', { class: 'hint' });
    engine('labelTypeInfo', type).then((info) => { summary.textContent = `${info.summary}. Format des modèles de ce type : ${info.design_width_mm.toFixed(1)} x ${info.design_height_mm.toFixed(1)} mm`; }).catch(() => {});
    out.push(summary);
    if (!entry.memory) {
      const changedType = JSON.stringify(entry.type) !== JSON.stringify(entry.saved);
      out.push(el('p', {}, `Utilisé par ${nb(entry.uses.length, 'modèle')} : ${entry.uses.join(', ')}.`));
      if (entry.conflict) out.push(el('p', { class: 'le-warn' }, 'Ces modèles n\'ont pas tous les mêmes valeurs pour ce type.'));
      out.push(el('div', { class: 'le-actions' },
        button(entry.uses.length === 1 ? 'Enregistrer dans le modèle' : `Enregistrer dans les ${nb(entry.uses.length, 'modèle')}`, () => saveType(entry),
          { cls: '', disabled: !changedType && !entry.conflict }),
        button('Annuler les changements', () => { entry.type = entry.saved; if (entry.saved.name !== typeSelected) { labelTypes.list.delete(typeSelected); labelTypes.list.set(entry.saved.name, entry); typeSelected = entry.saved.name; } paintTypes(); },
          { disabled: !changedType })),
      el('p', { class: 'hint' }, 'Le format des modèles suit le type : vérifiez ensuite qu\'aucun élément ne dépasse.'));
    } else {
      const open = ed ? (ed.name || 'nouveau modèle') : '';
      out.push(el('p', {}, 'En mémoire : choisissez ce type pour un modèle, puis enregistrez le modèle.'),
        el('div', { class: 'le-actions' },
          open ? button(`Utiliser pour ${open}`, async () => {
            const target = ed;
            const result = await engine('applyLabelType', JSON.stringify(target.doc), type).catch((e) => { typeMessage = e.message; paintTypes(); return null; });
            if (!result) return;
            target.undo.push(JSON.stringify({ doc: target.doc, selected: target.selected }));
            target.doc = JSON.parse(result.text);
            view.fit = true;
            deskGo(target.name ? `editeur/modele/${encodeURIComponent(target.name)}` : 'editeur/nouveau');
          }) : '',
          button('Supprimer', () => { labelTypes.memory = labelTypes.memory.filter((entry2) => entry2 !== type); typeSelected = ''; paintTypes(); }, { cls: 'secondary danger' })));
    }
    return out;
  }

  // type modifie : enregistre dans chaque modele qui le porte (nouvelle version de chacun), sens de chaque modele garde
  async function saveType(entry) {
    let saved = 0;
    try {
      for (const name of entry.uses) {
        const row = await labelStore.content(name);
        const result = await engine('applyLabelType', row.content, entry.type);
        const normalized = await engine('normalize', result.text);
        const fresh = await deskApi(labelStore.path(name), { content: normalized.text, base: row.sha256 }, false, 'PUT');
        labelStore.remember(fresh);
        const draft = drafts.get(name);
        if (draft && !isDirty(draft)) drafts.delete(name); // relu a la prochaine ouverture
        else if (draft) { // brouillon : il suit le type, a enregistrer avec lui
          const updated = await engine('applyLabelType', JSON.stringify(draft.doc), entry.type);
          draft.doc = JSON.parse(updated.text);
          draft.base = fresh.sha256;
        }
        saved++;
      }
      typeMessage = `Type « ${entry.type.name} » enregistré dans ${nb(saved, 'modèle')}.`;
      typeSelected = entry.type.name;
      await loadTypes();
    } catch (e) {
      typeMessage = `${e.message} (${nb(saved, 'modèle')} enregistré${saved > 1 ? 's' : ''} avant l'erreur)`;
    }
    paintTypes();
  }

  // --- versions -------------------------------------------------------------------------------------------------------

  async function renderVersions(node, name) {
    node.replaceChildren(el('div', { class: 'desk-page desk-le' }, el('p', { class: 'hint le-pad' }, 'Lecture des versions…')));
    try {
      await labelStore.load();
      const current = await labelStore.content(name);
      const { versions } = await deskApi(`${labelStore.path(name)}versions/`);
      const draft = drafts.get(name);
      const rows = versions.map((version) => el('li', {},
        el('div', {}, el('strong', {}, `Version ${version.version}`), el('span', { class: 'hint' }, ` ${new Date(version.saved_at).toLocaleString('fr-FR')} · ${version.saved_by || '?'}`)),
        button('Revenir à cette version', async () => {
          if (draft && isDirty(draft) && !await confirmDialog('Modifications non enregistrées', `Les modifications en cours de ${name} seront perdues.`, 'Revenir', 'danger')) return;
          try {
            const result = await deskApi(`${labelStore.path(name)}versions/${version.version}/restore/`, { base: current.sha256 });
            labelStore.remember(result);
            drafts.delete(name);
            toast(`${name} : version ${version.version} reprise (nouvelle version ${result.version}).`);
            deskGo(`editeur/modele/${encodeURIComponent(name)}`, { replace: true });
          } catch (e) { toast(e.message, true); }
        })));
      node.replaceChildren(el('div', { class: 'desk-page desk-le' },
        deskFicheHead(`Versions de ${name}`, `Version actuelle : ${current.version}, ${current.updated_by || '?'}. Revenir à une version en fait une nouvelle : rien n'est perdu.`,
          button('Ouvrir le modèle', () => deskGo(`editeur/modele/${encodeURIComponent(name)}`))),
        rows.length ? el('ul', { class: 'le-versions' }, ...rows) : el('p', { class: 'hint' }, 'Pas encore de version précédente.')));
    } catch (e) {
      node.replaceChildren(el('div', { class: 'desk-page desk-le' }, el('p', { class: 'error' }, e.message || String(e))));
    }
  }

  return {
    render, update, escape, create, renderTypes, renderVersions,
    dirtyNames: () => [...drafts.values()].filter(isDirty).map((state) => state.name || 'nouveau modèle'),
  };
})();
