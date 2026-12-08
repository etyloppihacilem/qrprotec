/* QRProtec - front web : onglet « Ergonomie » de la vue Serveur de la Gestion de la TECH (admins, server.js) : ecrans a
   revoir et reglages du suivi. Avant dans un onglet « UX » de l'outil de debug, cache derriere 5 appuis. */
'use strict';

// Suivi de l'ergonomie du web (ux_monitor.py, web/ux-monitor.js) : active ou coupe ici (coupe par defaut : les
// telephones ne chargent rien), duree de conservation, puis les ecrans classes par friction. Le serveur
// (api/debug/ux/) refuse tout autre role que les admins.

// genre de signal : [singulier, pluriel] (« 1 clic sans effet », « 3 clics sans effet »)
const UX_KINDS = {
  dead: ['clic sans effet', 'clics sans effet'], rage: ['série de clics répétés', 'séries de clics répétés'],
  bounce: ['aller-retour', 'allers-retours'], abandon: ['tâche abandonnée', 'tâches abandonnées'],
  search: ['recherche sans résultat', 'recherches sans résultat'], error: ['erreur affichée', 'erreurs affichées'],
  slow: ['visite très longue', 'visites très longues'],
};
const uxKind = (kind) => (UX_KINDS[kind] ? cap(UX_KINDS[kind][0]) : kind);
const UX_KIND_HELP = {
  dead: 'touché un élément qui ne réagit pas : on le croyait cliquable',
  rage: 'plusieurs appuis rapides au même endroit : rien ne semblait se passer',
  bounce: 'écran ouvert puis quitté en moins de 4 s pour revenir : pas ce qu\'on attendait',
  abandon: 'tâche commencée puis laissée en plan à cet écran',
  search: 'texte cherché qui ne trouve rien : vocabulaire différent ?',
  error: 'message d\'erreur montré à l\'utilisateur',
  slow: 'visite plus de 3 fois plus longue que la médiane de tous les écrans (hors tâche en cours)',
};
const UX_PERIODS = [1, 7, 30, 90];
const UX_RETENTIONS = [7, 14, 30, 60, 90, 180, 365];

const ux = {
  data: null,     // reponse de api/debug/ux/ (ux_monitor.report)
  loading: false,
  error: '',
  days: 30,
  who: '',        // matricule : un seul utilisateur
  open: new Set(), // ecrans deplies
  showRecent: false,
};

async function loadUx(body = {}) {
  if (!isAdmin() || ux.loading) return;
  ux.loading = true;
  ux.error = '';
  renderStock();
  try {
    ux.data = await api('debug/ux/', { user: badge(), days: ux.days, who: ux.who, ...body });
    // suivi active ou coupe a l'instant : cette page suit tout de suite
    if (ux.data.settings.enabled) loadUxMonitor();
    else if (window.uxMonitor) window.uxMonitor.stop();
  } catch (e) {
    ux.error = e.message;
    if (sessionLost(e)) { state.user = null; save(); render(); }
  } finally {
    ux.loading = false;
    renderStock();
  }
}

function fmtMs(ms) {
  if (!ms) return '–';
  return ms < 1000 ? '< 1 s' : fmtDuration(ms / 1000);
}

function uxSettingsPart(settings) {
  const toggle = el('input', { type: 'checkbox', switch: '', checked: settings.enabled || null, disabled: ux.loading || null });
  toggle.addEventListener('change', () => loadUx({ action: 'settings', enabled: toggle.checked }));
  const keep = el('select', { disabled: ux.loading || null, 'aria-label': 'Durée de conservation' },
    ...[...new Set([...UX_RETENTIONS, settings.retention_days])].sort((a, b) => a - b).map((days) =>
      el('option', { value: days, selected: days === settings.retention_days || null }, nb(days, 'jour'))));
  keep.addEventListener('change', () => loadUx({ action: 'settings', retention_days: Number(keep.value) }));
  const clear = el('button', { type: 'button', class: 'ux-clear', disabled: !settings.events || ux.loading || null,
    onclick: async () => {
      if (await confirmDialog('Effacer le suivi ?', `Les ${nb(settings.events, 'évènement')} enregistrés seront effacés.`, 'Tout effacer', 'warning')) {
        loadUx({ action: 'clear' });
      }
    } }, icon('trash'), 'Tout effacer');
  return el('div', { class: 'ux-settings' + (settings.enabled ? ' on' : '') },
    el('label', { class: 'ux-toggle' }, toggle,
      el('span', {}, el('b', {}, settings.enabled ? 'Suivi activé' : 'Suivi désactivé'),
        el('span', { class: 'hint' }, settings.enabled
          ? 'Les téléphones et ordinateurs envoient ce que font les utilisateurs du web (nominatif, admins seulement).'
          : 'Rien n\'est chargé ni enregistré sur les téléphones. Activez pour étudier les écrans.'))),
    el('div', { class: 'ux-keep' }, el('span', {}, 'Conservation'), keep),
    el('div', { class: 'ux-keep' },
      el('span', { class: 'hint' }, settings.events
        ? `${nb(settings.events, 'évènement gardé', 'évènements gardés')}, depuis ${fmtDateTime(settings.oldest)}`
        : 'Aucun évènement enregistré.'),
      clear));
}

function uxFiltersPart(data) {
  const periods = UX_PERIODS.filter((days) => days <= Math.max(data.settings.retention_days, 1) || days === 1);
  const period = el('div', { class: 'segmented ux-period', role: 'tablist', 'aria-label': 'Période' },
    ...periods.map((days) => el('button', { type: 'button', class: ux.days === days ? 'active' : '',
      'aria-selected': String(ux.days === days), onclick: () => { ux.days = days; loadUx(); } },
    days === 1 ? '24 h' : `${days} j`)));
  const who = el('select', { 'aria-label': 'Utilisateur' },
    el('option', { value: '' }, 'Tout le monde'),
    ...data.users.map((user) => el('option', { value: user.matricule, selected: ux.who === user.matricule || null },
      `${user.name} (${user.events})`)));
  who.addEventListener('change', () => { ux.who = who.value; loadUx(); });
  return el('div', { class: 'ux-filters' }, period, who);
}

function uxScreenRow(screen, rank) {
  const open = ux.open.has(screen.screen);
  const counts = { ...screen.counts, ...(screen.slow ? { slow: screen.slow } : {}) };
  const chips = Object.entries(UX_KINDS).filter(([kind]) => counts[kind])
    .map(([kind, [one, many]]) => el('span', { class: 'ux-chip ' + kind, title: UX_KIND_HELP[kind] }, nb(counts[kind], one, many)));
  const level = screen.score >= 20 ? 'bad' : screen.score >= 5 ? 'warn' : 'ok';
  const head = el('button', { type: 'button', class: 'ux-screen-head', 'aria-expanded': String(open),
    onclick: () => { if (open) ux.open.delete(screen.screen); else ux.open.add(screen.screen); renderStock(); } },
  el('span', { class: 'ux-rank' }, String(rank)),
  el('span', { class: 'ux-screen-name' }, el('b', {}, screen.screen),
    el('span', { class: 'hint' }, [nb(screen.views, 'visite'), `médiane ${fmtMs(screen.median_ms)}`,
      nb(screen.people, 'personne')].join(' · '))),
  el('span', { class: 'ux-score ' + level, title: 'Friction : signaux pondérés (abandon 4, clics répétés 3, aller-retour 2, erreur 2, clic sans effet 1, recherche vide 1, visite longue 1)' },
    String(Math.round(screen.score)), screen.rate != null ? el('small', {}, `${Math.round(screen.rate)} / 100 vis.`) : ''),
  el('span', { class: 'ux-fold' }, open ? '−' : '+'));
  const parts = [head];
  if (chips.length) parts.push(el('div', { class: 'ux-chips' }, ...chips));
  if (open) {
    if (!screen.elements.length) parts.push(el('p', { class: 'hint' }, 'Aucun élément problématique : seulement des visites.'));
    parts.push(...screen.elements.map((element) => el('div', { class: 'ux-element ' + element.kind },
      el('div', { class: 'ux-element-head' },
        el('span', { class: 'ux-chip ' + element.kind }, uxKind(element.kind)),
        el('b', {}, element.target || '–'),
        el('span', { class: 'ux-count' }, `×${element.count}`)),
      element.samples.length ? el('div', { class: 'ux-samples' }, ...element.samples.map((text) => el('code', {}, text))) : '',
      el('div', { class: 'hint' }, `${element.users.join(', ')}${element.more_users ? ` et ${element.more_users} autres` : ''}`
        + ` · dernier ${fmtDateTime(element.last)}`))));
  }
  return el('div', { class: 'ux-screen ' + level }, ...parts);
}

function uxTasksPart(tasks) {
  if (!tasks.length) return [];
  return [el('h3', {}, 'Tâches'),
    el('div', { class: 'ux-tasks' }, ...tasks.map((task) => {
      const total = task.done + task.abandoned;
      const rate = total ? Math.round((100 * task.abandoned) / total) : 0;
      return el('div', { class: 'ux-task' + (rate >= 30 ? ' bad' : rate >= 10 ? ' warn' : '') },
        el('div', { class: 'ux-element-head' }, el('b', {}, task.task),
          el('span', { class: 'ux-count' }, `${rate} % d'abandons`)),
        el('div', { class: 'hint' }, `${nb(task.done, 'terminée')} (médiane ${fmtMs(task.median_ms)}) · ${nb(task.abandoned, 'abandonnée')}`),
        task.steps.length ? el('ul', { class: 'ux-steps' }, ...task.steps.map((step) => el('li', {}, `${step.step} `, el('span', { class: 'hint' }, `×${step.count}`)))) : '');
    }))];
}

function uxRecentPart(recent) {
  if (!recent.length) return [];
  const toggle = el('button', { type: 'button', class: 'ux-more', onclick: () => { ux.showRecent = !ux.showRecent; renderStock(); } },
    ux.showRecent ? '[−] Derniers signaux' : `[+] Derniers signaux (${recent.length})`);
  if (!ux.showRecent) return [toggle];
  return [toggle, el('div', { class: 'ux-recent' }, ...recent.map((row) => el('div', { class: 'ux-recent-row' },
    el('span', { class: 'ux-chip ' + row.kind }, uxKind(row.kind)),
    el('span', {}, el('b', {}, row.screen), row.target ? ` › ${row.target}` : '', row.detail ? el('code', {}, row.detail) : ''),
    el('span', { class: 'hint' }, `${row.user}, ${fmtDateTime(row.at)}`))))];
}

// Onglet « Ergonomie » de la vue Serveur
function uxReportParts() {
  if (!ux.data && !ux.loading && !ux.error) loadUx();
  const parts = [];
  if (ux.error) parts.push(el('p', { class: 'pin-error' }, ux.error));
  if (!ux.data) { parts.push(el('p', { class: 'hint' }, 'Chargement…')); return parts; }
  const data = ux.data;
  parts.push(uxSettingsPart(data.settings));
  if (!data.settings.events && !data.totals.events) {
    parts.push(el('p', { class: 'hint' }, data.settings.enabled
      ? 'Le suivi vient d\'être activé : les écrans apparaîtront ici au fil de l\'utilisation du web.'
      : 'Une fois le suivi activé, chaque écran du web est classé ici par friction : clics sans effet, clics répétés, '
        + 'allers-retours, tâches abandonnées, recherches sans résultat, erreurs et visites anormalement longues.'));
    return parts;
  }
  parts.push(uxFiltersPart(data));
  const totals = data.totals;
  const problems = ['dead', 'rage', 'bounce', 'abandon', 'search', 'error'].reduce((sum, kind) => sum + (totals.kinds[kind] || 0), 0);
  parts.push(el('p', { class: 'hint ux-totals' }, [nb(totals.kinds.view || 0, 'visite'), nb(totals.sessions, 'ouverture du web', 'ouvertures du web'),
    nb(totals.people, 'personne connectée', 'personnes connectées'), nb(problems, 'signal', 'signaux'),
    `visite médiane ${fmtMs(totals.median_view_ms)}`].join(' · ')));
  const screens = data.screens.filter((screen) => screen.score > 0);
  parts.push(el('h3', {}, 'Écrans à revoir'));
  if (!screens.length) parts.push(el('p', { class: 'hint' }, 'Aucun signal de friction sur la période.'));
  else {
    parts.push(el('p', { class: 'hint' }, 'Classés par friction (signaux pondérés). Touchez un écran pour voir les éléments en cause et qui les a rencontrés.'));
    parts.push(el('div', { class: 'ux-screens' }, ...screens.map((screen, i) => uxScreenRow(screen, i + 1))));
  }
  parts.push(...uxTasksPart(data.tasks));
  const calm = data.screens.filter((screen) => !screen.score);
  if (calm.length) {
    parts.push(el('p', { class: 'hint ux-calm' }, `Sans friction : ${calm.map((screen) => `${screen.screen} (${screen.views})`).join(', ')}.`));
  }
  parts.push(...uxRecentPart(data.recent));
  return parts;
}
