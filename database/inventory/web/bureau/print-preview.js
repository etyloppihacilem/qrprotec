/* QRProtec - bureau : apercu avant impression, comme la fenetre « Aperçu d'étiquette » du poste (label_preview.cpp).
 *
 * Le serveur dit ce que la demande imprimera, sans rien enregistrer (POST label-prints/desk/preview/ : la demande comme
 * le poste la lira, cles remplacees). Les etiquettes sont faites et dessinees par le code du poste, dans le moteur
 * WebAssembly de l'editeur (web/bureau/label-render.js, requestPreview : choix du modele selon le style du type,
 * taches, a dechirer, planches, placeholders), avec les modeles gardes par le serveur (labelStore). C'est toujours
 * le poste principal qui imprime : « Envoyer au poste » envoie la demande dans ma file, comme deskPrint.send.
 *
 *   deskPrint.preview(bodies, { title, onSent }) : ecran #apercu (retour du navigateur pour revenir) ; bodies : un ou
 *     plusieurs corps de deskPrint.send ({ kind: 'lots', lots } : serie de lots) ; onSent(rows) apres l'envoi
 *   deskPreviewButton(bodies, options) : bouton « Aperçu » qui l'ouvre (bodies : fonction, lue au clic)
 *
 * Sans moteur (serveur sans `make label-wasm`), l'ecran dit ce qui partira au poste, sans dessin.
 */
'use strict';

const deskPreview = (() => {
  let wanted = null;  // { bodies, title, onSent }
  let shown = null;   // { requests, printed_by, jobs, notices, error, index }
  let root = null;
  let sending = false;
  let generation = 0;

  const ITEM_SUBSETS = { reprint: 'items', packs: 'packs' }; // demandes dont une etiquette s'envoie seule

  function open(bodies, { title = 'Aperçu avant impression', onSent = null } = {}) {
    wanted = { bodies: Array.isArray(bodies) ? bodies : [bodies], title, onSent };
    shown = null;
    if (deskCurrent && deskCurrent.id === 'apercu') {
      // deja sur l'apercu (autre demande) : meme entree de l'historique, redessine
      paint();
      load();
      return;
    }
    deskGo('apercu');
  }

  const total = () => (shown ? shown.requests.reduce((sum, request) => sum + request.count, 0) : 0);

  // modele de chaque usage : celui choisi au serveur, sinon le premier fait pour lui (comme le poste)
  async function models(usages) {
    await labelStore.load();
    const data = labelStore.data;
    const chosen = {};
    for (const usage of usages) {
      const name = (data.usages && data.usages[usage])
        || ((data.templates || []).find((template) => template.category === usage) || {}).name;
      if (!name) continue;
      try {
        chosen[usage] = (await labelStore.content(name)).content;
      } catch (e) { /* modele illisible : le poste dirait pareil, « code seul » */ }
    }
    return chosen;
  }

  const today = () => new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });

  async function draw(requests, printedBy) {
    const jobs = [];
    const notices = [];
    for (let index = 0; index < requests.length; index++) {
      const request = requests[index];
      const usages = await labelRender.call('requestUsages', request);
      if (!usages.ok) throw new Error(usages.error);
      const preview = await labelRender.call('requestPreview', request, await models(usages.usages),
        { today: today(), printed_by: printedBy, title: LABEL_TITLE, label_width_mm: 40, label_height_mm: 30 });
      if (!preview.ok) throw new Error(preview.error);
      for (const notice of preview.notices) if (!notices.includes(notice)) notices.push(notice);
      for (const job of preview.jobs) jobs.push({ ...job, request: index });
    }
    return { jobs, notices };
  }

  async function load() {
    const mine = ++generation;
    shown = null;
    paint();
    let data;
    try {
      data = await deskApi('label-prints/desk/preview/', { requests: wanted.bodies });
    } catch (e) {
      if (mine === generation) { shown = { requests: [], jobs: [], notices: [], error: e.message, index: 0 }; paint(); }
      return;
    }
    if (mine !== generation) return;
    shown = { requests: data.requests, printed_by: data.printed_by, jobs: null, notices: [], error: '', engine: '', index: 0 };
    paint();
    try {
      const drawn = await draw(data.requests, data.printed_by);
      if (mine !== generation) return;
      shown.jobs = drawn.jobs;
      shown.notices = drawn.notices;
    } catch (e) {
      if (mine !== generation) return;
      shown.jobs = [];
      shown.engine = e.message;
    }
    paint();
  }

  // ------------------------------------------------------------------------------------------------
  // Envoi au poste

  async function send(bodies, label) {
    if (sending) return;
    sending = true;
    paint();
    const rows = [];
    try {
      for (const body of bodies) rows.push(await deskApi('label-prints/desk/', body));
      toast(`${label} : envoyé au poste. Lancez l'impression ici ou dans sa fenêtre « Impressions en attente ».`);
      deskPrint.load().catch(() => {});
      const after = wanted && wanted.onSent;
      back();
      if (after) after(rows);
    } catch (e) {
      toast(rows.length ? `${e.message} (${nb(rows.length, 'envoi')} déjà parti${rows.length > 1 ? 's' : ''} au poste)` : e.message, true);
    } finally {
      sending = false;
      paint();
    }
  }

  async function sendAll() {
    // nouvelle carte : l'ancienne ne marchera plus a l'impression, comme l'envoi sans apercu
    if (wanted.bodies.some((body) => body.kind === 'card') && !await confirmDialog('Envoyer la nouvelle carte au poste ?',
      'Son ancienne carte ne marchera plus dès que le poste imprimera la nouvelle.', 'Envoyer au poste')) return;
    send(wanted.bodies, nb(total(), 'étiquette'));
  }

  // une seule etiquette (ou une planche) d'une reimpression ou de paquets fermes : la meme demande, ses items seuls
  function oneBody(job) {
    const request = shown.requests[job.request];
    const key = ITEM_SUBSETS[request.kind];
    if (!key) return null;
    const ids = key === 'items' ? (request.items || []).map((item) => item.iid) : (request.packs_data || []).map((pack) => pack.id);
    const chosen = job.sources.map((source) => ids[source]).filter(Boolean);
    return chosen.length ? { kind: request.kind, [key]: chosen } : null;
  }

  function back() {
    generation++;
    if (history.state && history.state.desk) history.back();
    else deskGo('scans', { replace: true });
  }

  // ------------------------------------------------------------------------------------------------
  // Ecran

  function canvasOf(job, cls) {
    const canvas = el('canvas', { class: cls, role: 'img', 'aria-label': job.description });
    if (job.ok) labelRender.paint(canvas, job);
    return canvas;
  }

  function current() {
    const jobs = shown.jobs;
    const index = Math.min(Math.max(0, shown.index), jobs.length - 1);
    shown.index = index;
    const job = jobs[index];
    const go = (delta) => { shown.index = index + delta; paint(); };
    const big = job.ok ? canvasOf(job, 'desk-pv-label') : el('p', { class: 'desk-alert bad' }, job.error || 'Rendu impossible');
    if (job.ok) big.style.width = `${Math.min(3, 480 / Math.max(1, job.width), 380 / Math.max(1, job.height)) * job.width}px`;
    return el('section', { class: 'desk-pv-current' },
      el('p', { class: 'desk-pv-what' }, job.description),
      el('p', { class: 'hint' }, `Modèle : ${job.model}${job.ok ? ` – ${job.width} × ${job.height} points` : ''}`),
      el('div', { class: 'desk-pv-frame' }, big),
      jobs.length > 1 ? el('div', { class: 'desk-pv-nav' },
        el('button', { type: 'button', class: 'secondary', disabled: index === 0 ? 'disabled' : false, 'aria-label': 'Étiquette précédente', onclick: () => go(-1) }, '◀'),
        el('span', {}, `Étiquette ${index + 1} / ${jobs.length}`),
        el('button', { type: 'button', class: 'secondary', disabled: index + 1 >= jobs.length ? 'disabled' : false, 'aria-label': 'Étiquette suivante', onclick: () => go(1) }, '▶'))
        : '');
  }

  function strip() {
    if (shown.jobs.length < 2) return '';
    return el('ol', { class: 'desk-pv-strip', 'aria-label': 'Toutes les étiquettes' }, ...shown.jobs.map((job, index) => el('li', {},
      el('button', { type: 'button', class: index === shown.index ? 'active' : '', title: job.description,
        onclick: () => { shown.index = index; paint(); } },
      job.ok ? canvasOf(job, 'desk-pv-thumb') : el('span', { class: 'desk-bad-text' }, '⚠'),
      el('span', { class: 'hint' }, String(index + 1))))));
  }

  // sans dessin : ce qui partira au poste, demande par demande
  function plainList() {
    return el('ul', { class: 'desk-pv-plain' }, ...shown.requests.map((request) => el('li', {},
      el('span', {}, request.what), el('span', { class: 'hint' }, ` (${nb(request.count, 'étiquette')})`))));
  }

  function actions() {
    const count = total();
    const all = el('button', { type: 'button', class: 'primary', disabled: sending || !count ? 'disabled' : false, onclick: sendAll },
      sending ? 'Envoi…' : count > 1 ? `Envoyer au poste les ${count} étiquettes` : 'Envoyer au poste');
    const job = shown.jobs && shown.jobs.length > 1 ? shown.jobs[shown.index] : null;
    const one = job ? oneBody(job) : null;
    return el('div', { class: 'desk-actions' }, all,
      one ? el('button', { type: 'button', class: 'secondary', disabled: sending ? 'disabled' : false,
        onclick: () => send([one], job.sources.length > 1 ? 'Planche' : 'Étiquette') }, 'Envoyer celle-ci') : '',
      el('button', { type: 'button', class: 'secondary', onclick: back }, 'Fermer'));
  }

  function paint() {
    if (!root || !root.isConnected) return;
    const head = deskFicheHead(wanted ? wanted.title : 'Aperçu avant impression', 'C\'est le poste principal qui imprime.',
      el('button', { type: 'button', class: 'text-link desk-back', onclick: back }, '← Retour'));
    if (!wanted) {
      root.replaceChildren(el('div', { class: 'desk-page desk-pv' }, head,
        el('p', {}, 'Rien à prévisualiser : ouvrez l\'aperçu depuis l\'écran qui imprime (Items, Lots, Réception…).')));
      return;
    }
    const parts = [head];
    if (!shown) parts.push(el('p', { class: 'hint' }, 'Lecture de la demande…'));
    else if (shown.error) parts.push(el('p', { class: 'desk-alert bad' }, shown.error));
    else {
      // ce qui demande de l'attention d'abord : modele absent ou illisible, cle remplacee a l'impression
      for (const notice of shown.notices) parts.push(el('p', { class: 'desk-alert warn' }, notice));
      if (shown.requests.some((request) => request.user_data || (request.lot_data && request.options && request.options.key))) {
        parts.push(el('p', { class: 'hint' }, 'Les QR des clés (lot, badge) sont des exemples : la vraie clé est mise par le poste à l\'impression.'));
      }
      if (shown.jobs === null) parts.push(plainList(), el('p', { class: 'hint' }, 'Dessin des étiquettes…'));
      else if (shown.engine) {
        parts.push(el('p', { class: 'desk-alert warn' }, `Pas de dessin : ${shown.engine} Voici ce qui partira au poste :`), plainList());
      } else if (!shown.jobs.length) parts.push(el('p', { class: 'desk-alert bad' }, 'Aucune étiquette : modèle illisible (voir plus haut).'));
      else parts.push(current(), strip());
      parts.push(actions());
    }
    root.replaceChildren(el('div', { class: 'desk-page desk-pv' }, ...parts));
  }

  deskScreen('apercu', {
    title: 'Aperçu avant impression', icon: '🖨', extra: true,
    render(node) {
      root = node;
      paint();
      if (wanted && !shown) load();
    },
    escape() { back(); return true; },
  });

  // comme au poste : Entree envoie tout, fleches d'une etiquette a l'autre (hors d'un champ ou d'un bouton)
  document.addEventListener('keydown', (event) => {
    if (!deskCurrent || deskCurrent.id !== 'apercu' || !shown || !shown.jobs || sending) return;
    if (document.querySelector('dialog[open]') || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, button, a')) return;
    let done = true;
    if (event.key === 'Enter') sendAll();
    else if (event.key === 'ArrowLeft' && shown.index > 0) { shown.index -= 1; paint(); }
    else if (event.key === 'ArrowRight' && shown.index + 1 < shown.jobs.length) { shown.index += 1; paint(); }
    else done = false;
    if (done) event.preventDefault();
  });

  return { open };
})();

deskPrint.preview = deskPreview.open;

// Bouton « Aperçu » a cote d'un envoi au poste : bodies() donne le ou les corps de deskPrint.send au clic
function deskPreviewButton(bodies, options = {}, label = 'Aperçu') {
  return el('button', { type: 'button', class: 'secondary', title: 'Voir les étiquettes avant de les envoyer au poste',
    onclick: () => {
      const wanted = typeof bodies === 'function' ? bodies() : bodies;
      if (wanted) deskPreview.open(wanted, options);
    } }, label);
}
