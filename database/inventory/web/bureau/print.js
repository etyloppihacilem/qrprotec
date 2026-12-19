/* QRProtec - bureau : impressions rendues par le poste.
 *
 * Le web ne sait pas rendre les etiquettes (modeles .qr et rendu C++ du poste). Le bureau dit au serveur quoi
 * imprimer (label-prints/desk/, database/inventory/label_prints.py) ; le poste principal le rend avec le meme code que
 * ses boutons et l'imprime depuis sa fenetre « Impressions en attente », dans la file de la personne qui a demande.
 * Reutilisable par tous les domaines :
 *   deskPrint.send(body) : nouvelle demande ({ kind: 'reprint', items } | { kind: 'lot', lot, options }
 *                          | { kind: 'card', matricule } | { kind: 'received', items } | { kind: 'packs', packs }) ;
 *                          repond la demande, la liste « Envoyés au poste » suit
 *   deskPrint.panel()    : liste de mes envois au poste et leur etat (en attente, lancee, imprimee, annulee,
 *                          expiree), avec « Lancer l'impression » de ma file et « Annuler » ; relue toutes les 10 s
 *                          tant qu'une demande attend
 *   deskPrint.load()     : relit mes envois (et ce qu'on peut demander : lots, utilisateurs pour les admins)
 *   deskPrint.onChange(fn) : fn(data) a chaque lecture
 */
'use strict';

const PRINT_POLL_MS = 10000;

const deskPrint = (() => {
  let data = null;          // reponse de label-prints/desk/ (GET)
  let loading = null;       // lecture en cours
  let timer = 0;
  const listeners = new Set();
  const panels = new Set(); // listes affichees (retirees quand elles quittent la page)

  // Etat d'une demande, comme au poste : ce qui reste a faire en premier
  function stateOf(row) {
    if (row.printed) return { cls: 'ok', text: `Imprimée ${fmtOn(row.printed)}${row.printed_on ? ` sur ${row.printed_on}` : ''}` };
    if (row.cancelled) return { cls: 'muted', text: `Annulée${row.cancelled_by ? ` par ${row.cancelled_by}` : ''}` };
    if (row.expired) return { cls: 'bad', text: 'Expirée : pas imprimée en 24 h, refaites la demande' };
    if (row.launch_requested) return { cls: 'warn', text: 'Lancée : le poste l\'imprime dans la minute' };
    return { cls: 'warn', text: 'En attente au poste' };
  }

  async function load() {
    if (loading) return loading;
    loading = (async () => {
      try {
        data = await deskApi('label-prints/desk/');
        for (const fn of listeners) fn(data);
        paint();
      } finally {
        loading = null;
        schedule();
      }
      return data;
    })();
    return loading;
  }

  // relue tant qu'une demande attend et qu'une liste est affichee
  function schedule() {
    clearTimeout(timer);
    for (const node of [...panels]) if (!node.isConnected) panels.delete(node);
    const waiting = data && data.prints.some((row) => row.pending);
    if (waiting && panels.size) timer = setTimeout(() => { load().catch(() => {}); }, PRINT_POLL_MS);
  }

  async function send(body) {
    const row = await deskApi('label-prints/desk/', body);
    toast('Envoyé au poste : lancez l\'impression ici ou dans sa fenêtre « Impressions en attente ».');
    load().catch(() => {});
    return row;
  }

  async function cancel(row) {
    if (!await confirmDialog('Annuler cette impression ?', row.what, 'Annuler l\'impression', 'danger')) return;
    try {
      await deskApi(`label-prints/desk/${row.id}/cancel/`, {});
      toast('Impression annulée.');
    } catch (e) {
      toast(e.message, true);
    }
    load().catch(() => {});
  }

  // « Lancer l'impression » de ma file : le poste l'imprime a son prochain passage (moins d'une minute), sans que
  // personne n'y touche (meme route que la file d'impression du telephone)
  async function launch() {
    if (!data) return;
    try {
      const result = await api('label-prints/queues/launch/', { queue: data.queue });
      toast(`${nb(result.launched, 'impression lancée', 'impressions lancées')} : le poste les imprime dans la minute.`);
    } catch (e) {
      toast(e.message, true);
    }
    load().catch(() => {});
  }

  function row(print) {
    const st = stateOf(print);
    return el('li', { class: `desk-print ${print.pending ? st.cls : ''}` },
      el('div', { class: 'desk-print-main' },
        el('span', { class: 'desk-print-what' }, print.what),
        el('span', { class: `desk-print-state ${st.cls}` }, st.text),
        el('span', { class: 'hint' }, `Demandée ${fmtOn(print.created)}`)),
      print.pending ? el('button', { type: 'button', class: 'text-link', onclick: () => cancel(print) }, 'Annuler') : '');
  }

  function paintPanel(node) {
    const list = node.querySelector('.desk-print-list');
    const head = node.querySelector('.desk-print-head');
    if (!data) { list.replaceChildren(el('li', { class: 'desk-empty' }, 'Lecture…')); return; }
    const pending = data.prints.filter((print) => print.pending);
    const labels = pending.reduce((sum, print) => sum + print.count, 0);
    head.replaceChildren();
    if (pending.length) {
      head.append(el('p', {}, `${nb(labels, 'étiquette')} en attente au poste, dans votre file.`),
        data.launch_requested
          ? el('p', { class: 'hint' }, 'Impression lancée : le poste l\'imprime dans la minute.')
          : el('button', { type: 'button', class: 'primary', onclick: launch }, 'Lancer l\'impression'),
        el('p', { class: 'hint' }, data.poste_live ? 'Le poste est en direct : il la reçoit aussitôt.'
          : 'Ou au poste : fenêtre « Impressions en attente », qui s\'ouvre d\'elle-même.'));
    }
    list.replaceChildren(...(data.prints.length ? data.prints.map(row)
      : [el('li', { class: 'desk-empty' }, 'Rien envoyé au poste ces 7 derniers jours.')]));
  }

  function paint() { for (const node of panels) if (node.isConnected) paintPanel(node); }

  function panel() {
    const node = el('section', { class: 'desk-print-panel', 'aria-live': 'polite' },
      el('h3', {}, 'Envoyés au poste'),
      el('div', { class: 'desk-print-head' }),
      el('ol', { class: 'desk-print-list' }));
    panels.add(node);
    paintPanel(node);
    load().catch((e) => { node.querySelector('.desk-print-list').replaceChildren(el('li', { class: 'desk-empty' }, e.message)); });
    return node;
  }

  return {
    load, send, panel, stateOf,
    get data() { return data; },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
})();
