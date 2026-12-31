/* QRProtec - bureau : ecran Editeur d'etiquettes, les modeles (.qr) gardes par le serveur (label_templates.py),
 * dessines par le moteur du poste en WebAssembly (web/bureau/label-render.js). Voir docs/technique/web-bureau-editeur.md.
 *
 *   - Modeles (#editeur) : toutes les etiquettes en vignettes, comme « Toutes les étiquettes » de l'editeur du poste ;
 *     celles qui ont un probleme (validation) en premier, puis par usage. Un appui ouvre le modele (edition,
 *     web/bureau/label-editor-edit.js), « Tester » l'envoie au poste avec des valeurs a soi ;
 *   - Usages (#editeur/usages) : le modele de chaque usage (Items, Lot public, Scelle...), partage par tous les postes,
 *     comme « Modèles d'étiquettes » des Reglages du poste ;
 *   - Types d'etiquettes (#editeur/types), edition d'un modele (#editeur/modele/<nom>, #editeur/nouveau) et ses
 *     versions (#editeur/versions/<nom>) : web/bureau/label-editor-edit.js ;
 *   - Tester (#editeur/test/<nom>) : apercu au pixel pres, valeurs des placeholders, exemplaires, envoi au poste
 *     (LabelPrint kind template, rendu et imprime par le poste comme ses autres impressions du bureau).
 *
 * labelStore (partage avec l'edition) : etat du serveur, texte des modeles (cache par empreinte), images envoyees au
 * moteur de rendu.
 */
'use strict';

const labelStore = (() => {
  let data = null;          // label-templates/ : { templates, images, usages, empty }
  let categories = null;    // moteur : { categories: [{ id, label, description, placeholders }], common }
  const contents = new Map(); // nom -> { sha256, content, ... } (label-templates/<nom>/)
  const images = new Map();   // nom -> { sha256, bytes }
  let imagesKey = '';         // empreintes envoyees au moteur
  let loading = null;

  const path = (name) => `label-templates/${encodeURIComponent(name)}/`;

  async function syncImages() {
    for (const image of data.images) {
      const known = images.get(image.name);
      if (known && known.sha256 === image.sha256) continue;
      const row = await deskApi(`label-templates/images/${encodeURIComponent(image.name)}?base64=1`);
      const bytes = Uint8Array.from(atob(row.data), (c) => c.charCodeAt(0));
      images.set(image.name, { sha256: row.sha256, bytes });
    }
    for (const name of [...images.keys()]) if (!data.images.some((image) => image.name === name)) images.delete(name);
    const key = [...images.entries()].map(([name, image]) => `${name}:${image.sha256}`).sort().join('|');
    if (key !== imagesKey && labelRender) {
      await labelRender.setImages([...images.entries()].map(([name, image]) => ({ name, bytes: image.bytes.slice().buffer })));
      imagesKey = key;
    }
  }

  async function load() {
    if (!loading) {
      loading = (async () => {
        data = await deskApi('label-templates/');
        try {
          if (!categories) categories = await labelRender.call('categories');
          await syncImages();
        } catch (e) { /* moteur absent : la liste s'affiche, les apercus disent pourquoi */ }
        return data;
      })();
      loading.finally(() => { loading = null; });
    }
    return loading;
  }

  async function content(name) {
    const row = data && data.templates.find((template) => template.name === name);
    const known = contents.get(name);
    if (known && (!row || known.sha256 === row.sha256)) return known;
    const fresh = await deskApi(path(name));
    contents.set(name, fresh);
    return fresh;
  }

  // apres un enregistrement : modele a jour sans relire tout l'etat
  function remember(template) {
    contents.set(template.name, template);
    if (!data) return;
    const { content: ignored, ...row } = template;
    const index = data.templates.findIndex((entry) => entry.name === template.name);
    if (index >= 0) data.templates[index] = row; else data.templates.push(row);
  }

  function forget(name) {
    contents.delete(name);
    if (data) data.templates = data.templates.filter((template) => template.name !== name);
  }

  const category = (id) => (categories ? categories.categories.find((entry) => entry.id === id) : null);
  const categoryLabel = (id) => { const found = category(id); return found ? found.label : (id || 'Générique'); };
  const usedBy = (name) => (data ? Object.entries(data.usages).filter(([, file]) => file === name).map(([usage]) => usage) : []);

  return {
    load, content, remember, forget, path, category, categoryLabel, usedBy, syncImages,
    get data() { return data; },
    get categories() { return categories ? categories.categories : []; },
    get common() { return categories ? categories.common : []; },
    get images() { return images; },
  };
})();

(() => {
  let root = null;
  let route = { tab: 'modeles', name: '' };
  let filter = '';
  const thumbs = new Map();  // nom -> { sha256, url | error }
  const infos = new Map();   // nom -> { sha256, info } (problemes de validation)
  let usageDraft = null;     // usages en cours de modification (onglet Usages)
  let test = null;           // { name, content, info, values, copies, error }

  const TABS = [{ id: 'modeles', title: 'Modèles' }, { id: 'usages', title: 'Usages' }, { id: 'types', title: 'Types d\'étiquettes' }];
  let testOverride = null;   // { name, content } : test du modele ouvert, avec ses modifications pas enregistrees

  function parseRest(rest) {
    const parts = String(rest || '').split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'usages') return { tab: 'usages', name: '' };
    if (parts[0] === 'types') return { tab: 'types', name: '' };
    if (parts[0] === 'nouveau') return { tab: 'modele', name: '' };
    if (parts[0] === 'versions' && parts[1]) return { tab: 'versions', name: parts[1] };
    if (parts[0] === 'test' && parts[1]) return { tab: 'test', name: parts[1] };
    if (parts[0] === 'modele' && parts[1]) return { tab: 'modele', name: parts[1] };
    return { tab: 'modeles', name: '' };
  }

  function render(node, rest) {
    root = node;
    route = parseRest(rest);
    if (route.tab === 'modele') { labelEdit.render(node, route.name); return; }
    if (route.tab === 'types') { labelEdit.renderTypes(node); return; }
    if (route.tab === 'versions') { labelEdit.renderVersions(node, route.name); return; }
    if (route.tab !== 'usages') usageDraft = null;
    paint();
    labelStore.load().then(() => { if (root && root.isConnected) paint(); }).catch((e) => showError(e));
  }

  function showError(e) {
    const box = root && root.querySelector('#le-status');
    if (box) box.replaceChildren(el('p', { class: 'error' }, e.message || String(e)));
  }

  function tabs() {
    return el('div', { class: 'desk-tabs desk-screen-tabs', role: 'tablist', 'aria-label': 'Éditeur d\'étiquettes' },
      ...TABS.map((t) => el('button', { type: 'button', role: 'tab', class: t.id === route.tab ? 'active' : '',
        'aria-selected': String(t.id === route.tab), onclick: () => deskGo(t.id === 'modeles' ? 'editeur' : `editeur/${t.id}`) }, t.title)));
  }

  function paint() {
    if (!root) return;
    if (route.tab === 'test') { paintTest(); return; }
    const body = route.tab === 'usages' ? usagesTab() : modelsTab();
    root.replaceChildren(el('div', { class: 'desk-page desk-le' }, tabs(), el('div', { id: 'le-status' }), body));
    if (route.tab === 'modeles') paintGrid();
  }

  // --- Modeles ----------------------------------------------------------------------------------------------------

  function problems(name) {
    const known = infos.get(name);
    return known && known.info && known.info.ok ? known.info.issues.length : 0;
  }

  function sortedTemplates() {
    const data = labelStore.data;
    if (!data) return [];
    const words = filter.trim().toLowerCase();
    return data.templates
      .filter((template) => !words || `${template.name} ${template.title} ${labelStore.categoryLabel(template.category)}`.toLowerCase().includes(words))
      .sort((a, b) => (problems(b.name) > 0) - (problems(a.name) > 0)
        || labelStore.categoryLabel(a.category).localeCompare(labelStore.categoryLabel(b.category), 'fr')
        || a.name.localeCompare(b.name, 'fr'));
  }

  function modelsTab() {
    const data = labelStore.data;
    const bar = el('div', { class: 'desk-list-bar' },
      el('button', { type: 'button', onclick: () => labelEdit.create() }, icon('plus'), 'Nouveau modèle'),
      el('input', { type: 'search', placeholder: 'Filtrer…', value: filter, 'aria-label': 'Filtrer les modèles',
        oninput: (event) => { filter = event.target.value; paintGrid(); } }),
      el('button', { type: 'button', class: 'secondary', onclick: () => { thumbs.clear(); infos.clear(); render(root, ''); } },
        icon('refresh'), 'Actualiser'));
    if (!data) return [bar, el('p', { class: 'hint le-pad' }, 'Chargement des modèles…')];
    if (data.empty) {
      return [bar, el('p', { class: 'hint le-pad' }, 'Le serveur n\'a encore aucun modèle. Le premier poste qui se connecte '
        + 'lui envoie ceux de son dossier (app/templates) ; on peut aussi en créer un ici.')];
    }
    return [bar, el('div', { class: 'le-grid', id: 'le-grid' })];
  }

  function paintGrid() {
    const grid = root && root.querySelector('#le-grid');
    if (!grid) return;
    const rows = sortedTemplates();
    grid.replaceChildren(...(rows.length ? rows.map(card) : [el('p', { class: 'hint' }, 'Aucun modèle ne correspond.')]));
    for (const row of rows) loadThumb(row);
  }

  function card(template) {
    const usages = labelStore.usedBy(template.name).map((usage) => labelStore.categoryLabel(usage));
    const thumb = thumbs.get(template.name);
    const issues = problems(template.name);
    const draft = labelEdit.dirtyNames().includes(template.name);
    const picture = thumb && thumb.sha256 === template.sha256
      ? (thumb.url ? el('img', { src: thumb.url, alt: '' }) : el('span', { class: 'hint' }, thumb.error))
      : el('span', { class: 'hint' }, 'Aperçu…');
    return el('article', { class: 'le-card' + (issues ? ' le-card-bad' : ''), 'data-name': template.name },
      el('button', { type: 'button', class: 'le-thumb', title: 'Ouvrir le modèle', onclick: () => deskGo(`editeur/modele/${encodeURIComponent(template.name)}`) }, picture),
      el('div', { class: 'le-card-text' },
        el('strong', {}, template.title || template.name),
        el('span', { class: 'hint' }, `${template.name} · ${labelStore.categoryLabel(template.category)}`),
        issues ? el('span', { class: 'le-bad' }, `⚠ ${nb(issues, 'problème')}`) : '',
        draft ? el('span', { class: 'le-dirty' }, 'Modifié, pas encore enregistré') : '',
        usages.length ? el('span', { class: 'le-usage' }, `Usage : ${usages.join(', ')}`) : ''),
      el('div', { class: 'le-card-buttons' },
        el('button', { type: 'button', class: 'secondary', onclick: () => { testOverride = null; test = null; deskGo(`editeur/test/${encodeURIComponent(template.name)}`); } },
          icon('send'), 'Tester')));
  }

  async function loadThumb(template) {
    const known = thumbs.get(template.name);
    if (known && (known.sha256 === template.sha256 || known.pending === template.sha256)) return;
    thumbs.set(template.name, { ...(known || {}), pending: template.sha256 });
    let result;
    try {
      const row = await labelStore.content(template.name);
      const info = await labelRender.call('info', row.content, LABEL_TITLE);
      infos.set(template.name, { sha256: row.sha256, info });
      result = { sha256: row.sha256, url: await labelRender.thumbnail(row.content) };
    } catch (e) {
      result = { sha256: template.sha256, error: e.message || String(e) };
    }
    thumbs.set(template.name, result);
    const node = root && root.isConnected && root.querySelector(`#le-grid [data-name="${CSS.escape(template.name)}"]`);
    if (!node) return;
    if (problems(template.name)) paintGrid(); else node.replaceWith(card(template));
  }

  // --- Usages -----------------------------------------------------------------------------------------------------

  function usagesTab() {
    const data = labelStore.data;
    if (!data) return el('p', { class: 'hint le-pad' }, 'Chargement…');
    if (!usageDraft) usageDraft = { ...data.usages };
    const categories = labelStore.categories.filter((entry) => entry.id !== 'generic');
    const changed = categories.some((entry) => (usageDraft[entry.id] || '') !== (data.usages[entry.id] || ''));
    const rows = categories.map((entry) => {
      const current = usageDraft[entry.id] || '';
      const select = el('select', { 'aria-label': entry.label, onchange: (event) => { usageDraft[entry.id] = event.target.value; paint(); } },
        el('option', { value: '' }, '(aucun)'),
        ...data.templates.slice().sort((a, b) => (b.category === entry.id) - (a.category === entry.id) || a.name.localeCompare(b.name, 'fr'))
          .map((template) => el('option', { value: template.name, selected: template.name === current ? 'selected' : false },
            template.category === entry.id ? template.name : `${template.name}  [usage : ${labelStore.categoryLabel(template.category)}]`)));
      const wrong = current && data.templates.some((template) => template.name === current && template.category !== entry.id);
      const missing = current && !data.templates.some((template) => template.name === current);
      return el('div', { class: 'dl-row' },
        el('span', {}, entry.label),
        el('div', {}, select,
          missing ? el('p', { class: 'error' }, `${current} n'existe plus : choisissez un autre modèle.`) : '',
          wrong ? el('p', { class: 'hint' }, 'Ce modèle est fait pour un autre usage : ses placeholders peuvent rester vides.') : '',
          el('p', { class: 'hint' }, entry.description)));
    });
    return el('div', { class: 'le-usages' },
      el('p', { class: 'hint' }, 'Le modèle de chaque usage sert à tous les postes. « (aucun) » : le premier modèle fait pour '
        + 'cet usage, comme au poste.'),
      ...(categories.length ? rows : [el('p', { class: 'hint' }, 'Moteur de rendu indisponible : liste des usages inconnue.')]),
      el('div', { class: 'le-actions' },
        el('button', { type: 'button', disabled: !changed, onclick: saveUsages }, 'Enregistrer'),
        el('button', { type: 'button', class: 'secondary', disabled: !changed, onclick: () => { usageDraft = null; paint(); } }, 'Annuler')));
  }

  async function saveUsages() {
    const data = labelStore.data;
    const changes = {};
    for (const [usage, file] of Object.entries(usageDraft)) if ((data.usages[usage] || '') !== (file || '')) changes[usage] = file || '';
    try {
      const result = await deskApi('label-templates/usages/', { usages: changes }, false, 'PUT');
      data.usages = result.usages;
      usageDraft = null;
      toast('Modèles des usages enregistrés.');
      paint();
    } catch (e) { showError(e); }
  }

  // --- Tester -----------------------------------------------------------------------------------------------------

  async function openTest(name) {
    test = { name, content: '', info: null, values: {}, copies: 1, error: '' };
    try {
      await labelStore.load();
      test.content = testOverride && testOverride.name === name ? testOverride.content : (await labelStore.content(name)).content;
      test.info = await labelRender.call('info', row.content, LABEL_TITLE);
      if (!test.info.ok) throw new Error(test.info.error);
      test.values = { ...test.info.parameters };
    } catch (e) {
      test.error = e.message || String(e);
    }
  }

  function paintTest() {
    if (!test || test.name !== route.name) {
      root.replaceChildren(el('div', { class: 'desk-page desk-le' }, el('p', { class: 'hint le-pad' }, 'Chargement…')));
      openTest(route.name).then(() => { if (root && root.isConnected && route.tab === 'test') paintTest(); });
      test = test || { name: route.name };
      return;
    }
    if (!test.info && !test.error) return;
    const canvas = el('canvas', { class: 'le-preview' });
    const fields = (test.info ? test.info.placeholders : []).filter((name) => name !== 'titre').map((name) => {
      const known = [...labelStore.common, ...(labelStore.category(test.info.category) || { placeholders: [] }).placeholders]
        .find((entry) => entry.name === name);
      return el('div', { class: 'dl-row' },
        el('label', { for: `le-value-${name}` }, `{{${name}}}`),
        el('div', {},
          el('input', { id: `le-value-${name}`, type: 'text', value: test.values[name] || '',
            oninput: (event) => { test.values[name] = event.target.value; schedulePreview(canvas); } }),
          known && known.description ? el('p', { class: 'hint' }, known.description) : ''));
    });
    const form = el('div', { class: 'desk-labels-form' },
      deskFicheHead(`Tester ${test.name}`, test.info ? `${labelStore.categoryLabel(test.info.category)} · ${test.info.width_mm} × ${test.info.height_mm} mm` : ''),
      test.error ? el('p', { class: 'error' }, test.error) : '',
      el('div', { class: 'le-preview-box' }, canvas),
      el('p', { class: 'hint' }, 'Aperçu rendu par le moteur du poste. {{titre}} : le titre des Réglages du poste qui imprime.'),
      ...fields,
      el('div', { class: 'dl-row' },
        el('label', { for: 'le-copies' }, 'Exemplaires'),
        el('input', { id: 'le-copies', type: 'number', min: '1', max: '20', value: String(test.copies),
          oninput: (event) => { test.copies = Math.max(1, Math.min(20, Number(event.target.value) || 1)); } })),
      el('div', { class: 'le-actions' },
        el('button', { type: 'button', disabled: !!test.error, onclick: sendTest }, icon('send'), 'Imprimer au poste'),
        el('button', { type: 'button', class: 'secondary', onclick: () => history.back() }, 'Retour')),
      testOverride && testOverride.name === test.name ? el('p', { class: 'hint' }, 'Modèle tel qu\'il est ouvert, modifications pas encore enregistrées comprises.') : '');
    root.replaceChildren(el('div', { class: 'desk-labels' }, form, deskPrint.panel()));
    deskPrint.load().catch(() => {});
    if (!test.error) preview(canvas);
  }

  let previewTimer = 0;
  function schedulePreview(canvas) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => preview(canvas), 150);
  }

  async function preview(canvas) {
    const rendered = await labelRender.call('render', test.content, test.values, LABEL_TITLE).catch((e) => ({ ok: false, error: e.message }));
    if (rendered.ok) labelRender.paint(canvas, rendered);
    else canvas.replaceWith(el('p', { class: 'error' }, rendered.error));
  }

  async function sendTest() {
    try {
      const values = {};
      for (const name of test.info.placeholders) if (name !== 'titre') values[name] = test.values[name] || '';
      await deskPrint.send({ kind: 'template', content: test.content, values, copies: test.copies });
      toast(`Test de ${test.name} envoyé au poste.`);
    } catch (e) { toast(e.message || String(e), true); }
  }

  // « Tester au poste » de l'edition : le modele tel qu'il est ouvert
  window.labelEditorTest = (name, content) => {
    testOverride = { name, content };
    test = null;
    deskGo(`editeur/test/${encodeURIComponent(name)}`);
  };

  deskScreen('editeur', {
    render,
    // meme modele ouvert (adresse de sa sous-page) : l'edition se met a jour sans tout redessiner
    update(rest) {
      const next = parseRest(rest);
      if (next.tab !== 'modele' || route.tab !== 'modele') return false;
      return labelEdit.update(next.name);
    },
    escape() {
      if (route.tab === 'modele' && labelEdit.escape()) return true;
      if (route.tab === 'test') { history.back(); return true; }
      return false;
    },
  });
  deskGotoSources.push(() => [
    { label: '✏ Modèles d\'étiquettes', hint: 'Éditeur d\'étiquettes', run: () => deskGo('editeur') },
    { label: '✏ Modèle de chaque usage', hint: 'Éditeur d\'étiquettes', run: () => deskGo('editeur/usages') },
  ]);
  deskGotoSources.push((query) => (query && labelStore.data ? labelStore.data.templates.map((template) => ({
    label: `✏ ${template.title || template.name}`, hint: template.name, run: () => deskGo(`editeur/modele/${encodeURIComponent(template.name)}`),
  })) : []));
})();
