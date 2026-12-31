/* QRProtec - bureau : ecran Etiquettes (F10), ce que le poste imprime pour le bureau (web/bureau/print.js).
 *
 * Trois demandes, rendues par le poste avec le code de ses boutons :
 *   - Items a remplacer : etiquettes d'items existants (abimees, decollees), comme « Réimprimer » de la fenetre Items ;
 *     un item scanne (telephone-douchette) ou saisi s'ajoute a la liste ;
 *   - Etiquettes d'un lot : publique, cle (nouvelle cle possible, renouvelee a l'impression), emplacements, comptage,
 *     comme l'onglet Etiquettes de la fiche d'un lot du poste ; un lot scanne est choisi ;
 *   - Carte de connexion (admins) : badge renouvele a l'impression, comme « Renouveler » de la fenetre Utilisateurs ;
 *     les cartes expirees ou qui expirent en premier.
 * A droite, « Envoyés au poste » : l'etat de chaque demande.
 *
 * Adresses : #etiquettes (items), #etiquettes/lot/<id>[/cle] (cle : etiquette cle et nouvelle cle cochees, tache TECH
 * « Renouveler l'étiquette clé »), #etiquettes/carte[/<matricule>] (tache « Renouveler la carte de connexion »).
 */
'use strict';

(() => {
  const TABS = [
    { id: 'items', title: 'Items à remplacer' },
    { id: 'lot', title: 'Étiquettes d\'un lot' },
    { id: 'carte', title: 'Carte de connexion', admin: true },
  ];
  let tab = 'items';
  let root = null;
  const reprint = [];       // iids a reimprimer (dans l'ordre d'ajout)
  let lotId = '';
  let lotFocusKey = false;  // adresse .../cle : seulement l'etiquette cle, nouvelle cle
  let lotChoices = null;    // label-prints/desk/lots/<id>/
  let lotOptions = null;    // choix en cours pour lotChoices
  let cardUser = '';
  let lotFilter = '';
  let cardFilter = '';

  const isAdmin = () => !!(deskPrint.data && deskPrint.data.users) || (state.user && state.user.role === 'admin');

  function parseRest(rest) {
    const parts = String(rest || '').split('/').filter(Boolean);
    if (parts[0] === 'lot') {
      tab = 'lot';
      const focusKey = parts[2] === 'cle';
      if ((parts[1] || '') !== lotId || focusKey !== lotFocusKey) lotChoices = null; // autre lot : choix de depart
      lotId = parts[1] || '';
      lotFocusKey = focusKey;
    } else if (parts[0] === 'carte') {
      tab = 'carte';
      cardUser = parts[1] || '';
    } else {
      tab = 'items';
    }
  }

  function render(node, rest) {
    root = node;
    parseRest(rest);
    paint();
    deskPrint.load().then(() => { if (root && root.isConnected) paintTab(); }).catch(() => {});
  }

  function paint() {
    const tabs = el('div', { class: 'desk-tabs', role: 'tablist' }, ...TABS.filter((t) => !t.admin || isAdmin()).map((t) =>
      el('button', { type: 'button', role: 'tab', class: t.id === tab ? 'active' : '', 'aria-selected': t.id === tab ? 'true' : 'false',
        onclick: () => deskGo(t.id === 'items' ? 'etiquettes' : `etiquettes/${t.id}`) },
      t.title)));
    root.replaceChildren(el('div', { class: 'desk-labels' },
      el('div', { class: 'desk-labels-form' },
        el('p', { class: 'hint' }, 'Le poste rend et imprime ces étiquettes, comme si on les avait lancées au poste. '
          + 'Elles attendent dans votre file de sa fenêtre « Impressions en attente » (24 h au plus).'),
        tabs, el('div', { id: 'desk-labels-tab' })),
      deskPrint.panel()));
    paintTab();
  }

  function paintTab() {
    const box = root && root.querySelector('#desk-labels-tab');
    if (!box) return;
    if (tab === 'lot') box.replaceChildren(...lotTab());
    else if (tab === 'carte') box.replaceChildren(...cardTab());
    else box.replaceChildren(...itemsTab());
  }

  async function sendWith(button, body, after) {
    button.disabled = true;
    try {
      await deskPrint.send(body);
      if (after) after();
    } catch (e) {
      toast(e.message, true);
    } finally {
      button.disabled = false;
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Items a remplacer

  function addIids(text) {
    let added = 0;
    for (const word of String(text).split(/[\s,;]+/).filter(Boolean)) {
      const scan = parseCode(word);
      const iid = scan.kind === 'item' ? scan.id : '';
      if (!iid) { toast(`« ${word} » n'est pas une étiquette d'item.`, true); continue; }
      if (!reprint.includes(iid)) { reprint.push(iid); added += 1; }
    }
    return added;
  }

  function itemsTab() {
    const input = el('input', { type: 'text', placeholder: 'iid ou adresse d\'étiquette, Entrée pour ajouter', spellcheck: 'false',
      autocomplete: 'off', 'aria-label': 'Ajouter un item' });
    const form = el('form', { class: 'desk-inline-form', autocomplete: 'off',
      onsubmit: (event) => { event.preventDefault(); if (addIids(input.value)) { input.value = ''; paintTab(); } } },
    input, el('button', { type: 'submit', class: 'secondary' }, 'Ajouter'));
    const max = deskPrint.data ? deskPrint.data.max_count : 200;
    const send = el('button', { type: 'button', class: 'primary', disabled: reprint.length ? false : 'disabled',
      onclick: () => sendWith(send, { kind: 'reprint', items: reprint.slice() }, () => { reprint.length = 0; paintTab(); }) },
    reprint.length ? `Envoyer au poste (${nb(reprint.length, 'étiquette')})` : 'Envoyer au poste');
    return [
      el('p', {}, 'Étiquette abîmée ou décollée : scannez l\'item (téléphone-douchette) ou saisissez son iid. Rien ne change '
        + 'dans la base, le poste réimprime son étiquette telle quelle.'),
      form,
      el('ol', { class: 'desk-chosen' }, ...(reprint.length ? reprint.map((iid) => el('li', {},
        el('span', { class: 'mono' }, iid),
        el('button', { type: 'button', class: 'text-link', onclick: () => { reprint.splice(reprint.indexOf(iid), 1); paintTab(); } }, 'Retirer')))
        : [el('li', { class: 'desk-empty' }, 'Aucun item : scannez-en un.')])),
      reprint.length > max ? el('p', { class: 'desk-alert bad' }, `Au plus ${max} étiquettes par envoi.`) : '',
      el('div', { class: 'desk-actions' }, send,
        reprint.length ? deskPreviewButton(() => ({ kind: 'reprint', items: reprint.slice() }),
          { title: 'Étiquettes à remplacer', onSent: () => { reprint.length = 0; } }) : '',
        reprint.length ? el('button', { type: 'button', class: 'secondary', onclick: () => { reprint.length = 0; paintTab(); } }, 'Vider la liste') : ''),
    ];
  }

  // ----------------------------------------------------------------------------------------------
  // Etiquettes d'un lot

  async function loadLot(id) {
    try {
      lotChoices = await deskApi(`label-prints/desk/lots/${encodeURIComponent(id)}/`);
      lotOptions = lotFocusKey
        ? { public: false, key: true, rotate: true, locations: [], copies: 1, count: false }
        : { public: !lotChoices.storage, key: true, rotate: false, locations: lotChoices.locations.slice(), copies: 1, count: false };
    } catch (e) {
      lotChoices = { error: e.message };
    }
    if (tab === 'lot') paintTab();
  }

  function lotPicker() {
    const lots = deskPrint.data ? deskPrint.data.lots : [];
    const words = normalizeText(lotFilter).split(/\s+/).filter(Boolean);
    const shown = lots.filter((lot) => words.every((word) => normalizeText(`${lot.name} ${lot.lot_type_name}`).includes(word))).slice(0, 60);
    const input = el('input', { type: 'search', class: 'desk-filter', placeholder: 'Chercher un lot (ou scannez son étiquette)',
      value: lotFilter, 'aria-label': 'Chercher un lot', spellcheck: 'false', autocomplete: 'off' });
    input.addEventListener('input', () => {
      lotFilter = input.value;
      const list = root.querySelector('.desk-pick');
      if (list) list.replaceWith(lotPicker().querySelector('.desk-pick'));
    });
    return el('div', { class: 'desk-picker' }, input,
      el('ul', { class: 'desk-pick' }, ...(shown.length ? shown.map((lot) => el('li', {},
        el('button', { type: 'button', class: lot.id === lotId ? 'active' : '', onclick: () => deskGo(`etiquettes/lot/${lot.id}`) },
          el('span', {}, lot.name), el('span', { class: 'hint' }, lot.storage ? 'Rangement du stock' : lot.lot_type_name))))
        : [el('li', { class: 'desk-empty' }, deskPrint.data ? 'Aucun lot ne correspond.' : 'Lecture…')])));
  }

  function check(label, checked, onchange, hint = '') {
    const box = el('input', { type: 'checkbox', checked: checked ? 'checked' : false });
    box.addEventListener('change', () => onchange(box.checked));
    return el('label', { class: 'desk-check' }, box, el('span', {}, label, hint ? el('span', { class: 'hint' }, ` ${hint}`) : ''));
  }

  function lotTab() {
    const picker = lotPicker();
    if (!lotId) return [el('p', {}, 'Choisissez le lot, ou scannez son étiquette.'), picker];
    if (!lotChoices) { loadLot(lotId); return [picker, el('p', { class: 'hint' }, 'Lecture du lot…')]; }
    if (lotChoices.error) return [picker, el('p', { class: 'desk-alert bad' }, lotChoices.error)];
    const lot = lotChoices;
    const o = lotOptions;
    const set = (key) => (value) => { o[key] = value; paintTab(); };
    const parts = [];
    if (lot.pending.length) {
      parts.push(el('p', { class: 'desk-alert warn' }, `Déjà en attente au poste : ${lot.pending.map((row) => row.what).join(' ; ')}. `
        + 'Un nouvel envoi la remplace.'));
    }
    if (lot.virtual) {
      parts.push(el('p', { class: 'desk-alert warn' }, `${lot.name} est l'ensemble de ses sacs : il n'a pas d'étiquette à lui. `
        + 'Imprimez plutôt celles de ses sacs.'));
    }
    const keyHint = lot.verif_key_expires && lot.key_expires_applies ? `(valable jusqu'au ${fmtDate(lot.verif_key_expires)})` : '';
    if (lot.storage) {
      parts.push(el('p', {}, 'Rangement du stock : une seule étiquette, à coller à l\'intérieur.'),
        check('Étiquette de rangement', o.key, (v) => { o.key = v; if (!v) o.rotate = false; paintTab(); }));
    } else {
      parts.push(check('Étiquette publique', o.public, set('public'), '(à coller dehors, tout le monde peut la scanner)'),
        check('Étiquette clé', o.key, (v) => { o.key = v; if (!v) o.rotate = false; paintTab(); }, `(rangée dans le lot, elle valide une vérif) ${keyHint}`));
    }
    parts.push(el('div', { class: 'desk-sub' },
      check('Nouvelle clé', o.rotate, (v) => { o.rotate = v; if (v) o.key = true; paintTab(); },
        '(étiquette clé perdue ou copiée, ou qui expire : l\'ancienne ne marche plus dès l\'impression)')));
    if (o.rotate) {
      parts.push(el('p', { class: 'desk-alert warn' }, 'La clé est renouvelée quand le poste imprime : collez la nouvelle étiquette '
        + 'à la place de l\'ancienne. Tant que ce n\'est pas imprimé, l\'ancienne marche encore.'));
    }
    if (!lot.storage) {
      if (lot.locations.length) {
        parts.push(el('h4', {}, 'Étiquettes d\'emplacement'),
          el('p', { class: 'hint' }, 'Le nom de chaque emplacement coché, à coller dessus (pochettes d\'un sac…). Pas de QR code.'),
          el('div', { class: 'desk-actions small' },
            el('button', { type: 'button', class: 'text-link', onclick: () => { o.locations = lot.locations.slice(); paintTab(); } }, 'Tout cocher'),
            el('button', { type: 'button', class: 'text-link', onclick: () => { o.locations = []; paintTab(); } }, 'Tout décocher')),
          el('div', { class: 'desk-checks' }, ...lot.locations.map((name) => check(name, o.locations.includes(name), (v) => {
            o.locations = lot.locations.filter((other) => (other === name ? v : o.locations.includes(other)));
            paintTab();
          }))));
      } else {
        parts.push(el('p', { class: 'hint' }, 'Aucun emplacement dans le contenu de ce lot.'));
      }
    }
    if (lot.count_labels.length) {
      parts.push(el('h4', {}, 'Étiquettes de comptage'),
        check(lot.storage ? 'Une étiquette « Combien de … en stock ? » par type rangé ici' : 'Une étiquette « Combien de … ? » par emplacement',
          o.count, set('count')),
        el('ul', { class: 'hint' }, ...lot.count_labels.map((label) => el('li', {}, `${label.types.join(', ')}${label.location ? ` – ${label.location}` : ''}`))));
    }
    const multi = (!lot.storage && o.locations.length) || o.count;
    if (multi) {
      const copies = el('input', { type: 'number', min: '1', max: String(lot.max_copies), value: String(o.copies), class: 'desk-number' });
      copies.addEventListener('change', () => { o.copies = Math.max(1, Math.min(lot.max_copies, Number(copies.value) || 1)); paintTab(); });
      parts.push(el('label', { class: 'desk-inline' }, 'Exemplaires de chaque ', copies,
        el('span', { class: 'hint' }, ' (plusieurs sacs du même type : une par sac)')));
    }
    const total = (lot.storage ? 0 : Number(o.public)) + Number(o.key) + (lot.storage ? 0 : o.locations.length * o.copies)
      + (o.count ? lot.count_labels.length * o.copies : 0);
    const send = el('button', { type: 'button', class: 'primary', disabled: total ? false : 'disabled', onclick: () => sendWith(send,
      { kind: 'lot', lot: lot.id, options: { ...o } }, () => { lotChoices = null; paintTab(); }) },
    total ? `Envoyer au poste (${nb(total, 'étiquette')})` : 'Cochez au moins une étiquette');
    return [picker, el('div', { class: 'desk-card' },
      el('h3', {}, lot.name, el('span', { class: 'hint' }, ` ${lot.storage ? 'Rangement du stock' : lot.lot_type_name}`)),
      ...parts, el('div', { class: 'desk-actions' }, send,
        total ? deskPreviewButton(() => ({ kind: 'lot', lot: lot.id, options: { ...o } }),
          { title: `Étiquettes de ${lot.name}`, onSent: () => { lotChoices = null; } }) : ''))];
  }

  // ----------------------------------------------------------------------------------------------
  // Carte de connexion (admins)

  function cardTab() {
    if (!deskPrint.data) return [el('p', { class: 'hint' }, 'Lecture…')];
    const users = deskPrint.data.users || [];
    if (!deskPrint.data.users) return [el('p', { class: 'desk-alert warn' }, 'Réservé aux administrateurs.')];
    const now = isoToday();
    // carte expiree puis qui expire le plus tot en haut ; avec une passkey, la carte n'a plus besoin d'etre renouvelee
    const rank = (user) => (user.passkeys ? '2' : user.key_expires && user.key_expires < now ? '0' : '1') + (user.key_expires || '9999');
    const words = normalizeText(cardFilter).split(/\s+/).filter(Boolean);
    const shown = users.filter((user) => words.every((word) => normalizeText(`${user.name} ${user.role_label}`).includes(word)))
      .sort((a, b) => rank(a).localeCompare(rank(b)));
    const input = el('input', { type: 'search', class: 'desk-filter', placeholder: 'Chercher une personne (ou scannez sa carte)',
      value: cardFilter, 'aria-label': 'Chercher une personne', autocomplete: 'off', spellcheck: 'false' });
    input.addEventListener('input', () => { cardFilter = input.value; paintTab(); const again = root.querySelector('#desk-labels-tab .desk-filter'); if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); } });
    const chosen = users.find((user) => user.matricule === cardUser);
    const parts = [
      el('p', {}, 'Nouvelle carte de connexion : le badge est renouvelé quand le poste l\'imprime, l\'ancienne carte ne marche plus. '
        + 'Seule la carte imprimée porte la nouvelle clé. Ses connexions au web se ferment aussi : il se reconnecte avec sa passkey '
        + 'ou sa nouvelle carte.'),
      el('div', { class: 'desk-picker' }, input, el('ul', { class: 'desk-pick' }, ...(shown.length ? shown.slice(0, 80).map((user) => {
        const expired = user.key_expires && user.key_expires < now;
        return el('li', {}, el('button', { type: 'button', class: `${user.matricule === cardUser ? 'active' : ''} ${expired && !user.passkeys ? 'bad' : ''}`,
          onclick: () => deskGo(`etiquettes/carte/${user.matricule}`) },
        el('span', {}, user.name),
        el('span', { class: 'hint' }, `${user.role_label} · ${user.passkeys ? 'passkey' : user.key_expires
          ? `${expired ? 'carte expirée le' : 'carte jusqu\'au'} ${fmtDate(user.key_expires)}` : 'sans carte'}`)));
      }) : [el('li', { class: 'desk-empty' }, 'Personne ne correspond.')]))),
    ];
    if (chosen) {
      const send = el('button', { type: 'button', class: 'primary', onclick: async () => {
        if (!await confirmDialog(`Nouvelle carte pour ${chosen.name} ?`, 'Son ancienne carte ne marchera plus dès que le poste '
          + 'imprimera la nouvelle.', 'Envoyer au poste')) return;
        sendWith(send, { kind: 'card', matricule: chosen.matricule });
      } }, `Envoyer au poste la carte de ${chosen.name}`);
      parts.push(el('div', { class: 'desk-card' },
        el('h3', {}, chosen.name, el('span', { class: 'hint' }, ` ${chosen.role_label}`)),
        state.user && chosen.matricule === state.user.matricule ? el('p', { class: 'desk-alert warn' }, 'C\'est votre carte : '
          + 'ce bureau sera déconnecté quand le poste l\'imprimera. Reconnectez-vous avec votre passkey.') : '',
        chosen.passkeys ? el('p', { class: 'hint' }, 'A une passkey : elle remplace la carte, pas besoin de la renouveler '
          + 'chaque année. Une carte sert encore au poste et aux tablettes partagées.') : '',
        el('div', { class: 'desk-actions' }, send,
          deskPreviewButton(() => ({ kind: 'card', matricule: chosen.matricule }), { title: `Carte de ${chosen.name}` }))));
    }
    return parts;
  }

  // ----------------------------------------------------------------------------------------------

  deskScreen('etiquettes', {
    render,
    update(rest) { parseRest(rest); paint(); return true; },
    // un item scanne s'ajoute aux items a remplacer, un lot est choisi, une carte choisit la personne (admins)
    scan(scan) {
      if (scan.kind === 'item' && tab === 'items') {
        if (addIids(scan.id)) paintTab();
        return true;
      }
      if (['lot', 'seal', 'sealopen'].includes(scan.kind) && tab === 'lot') {
        deskGo(`etiquettes/lot/${scan.id}`);
        return true;
      }
      if (scan.kind === 'user' && tab === 'carte' && isAdmin()) {
        deskGo(`etiquettes/carte/${scan.id}`);
        return true;
      }
      return false;
    },
    escape() {
      if (tab === 'lot' && lotId) { deskGo('etiquettes/lot'); return true; }
      if (tab === 'carte' && cardUser) { deskGo('etiquettes/carte'); return true; }
      return false;
    },
  });
  deskGotoSources.push(() => [
    { label: '🏷 Réimprimer des étiquettes d\'items', hint: 'Étiquettes', run: () => deskGo('etiquettes') },
    { label: '🏷 Étiquettes d\'un lot', hint: 'Étiquettes', run: () => deskGo('etiquettes/lot') },
    ...(isAdmin() ? [{ label: '🏷 Carte de connexion', hint: 'Étiquettes', run: () => deskGo('etiquettes/carte') }] : []),
  ]);
  deskGotoSources.push((query) => (query && deskPrint.data ? deskPrint.data.lots.map((lot) => ({
    label: `🏷 Étiquettes de ${lot.name}`, hint: lot.storage ? 'rangement' : lot.lot_type_name, run: () => deskGo(`etiquettes/lot/${lot.id}`),
  })) : []));
})();
