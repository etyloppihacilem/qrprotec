/* QRProtec - bureau : demarrage de la page (dernier script charge par bureau.html). */
'use strict';

function renderDeskUser() {
  const user = state.user;
  $('#desk-user').textContent = user ? `${user.prenom} · ${ROLE_LABELS[user.role] || user.role}` : '';
}

function showDesk() {
  $('#desk-gate').hidden = true;
  $('#desk').hidden = false;
  document.body.classList.add('desk-open');
  const first = !deskStarted;
  deskStarted = true;
  renderDeskUser();
  renderNav();
  renderPhoneChip();
  renderScans();
  showRoute(true);
  if (first) resumePhone();
}

async function bootDesk() {
  restore(); // connexion gardee par ce navigateur (la meme que la version telephone)
  restoreScansPanel();
  bindCodeField($('#desk-code-form'), $('#desk-code'));
  $('#desk-scans-toggle').addEventListener('click', () => setScansPanel(!scansPanelOpen()));
  $('#desk-scans-all').addEventListener('click', () => deskGo('scans'));
  $('#desk-scans-clear').addEventListener('click', async () => {
    if (deskScans.length && await confirmDialog('Vider les derniers scans ?', 'Les codes scannés disparaissent de cette liste (rien n\'est changé sur le serveur).', 'Vider')) {
      removeScans(deskScans.map((entry) => entry.id));
    }
  });
  $('#desk-goto-open').addEventListener('click', openGoto);
  $('#desk-phone-chip').addEventListener('click', () => deskGo('douchette'));
  $('#desk-logout').addEventListener('click', askLogout);
  $('#desk-gate-logout').addEventListener('click', () => logout());
  // sons des scans : le navigateur les permet apres un premier geste
  for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, unlockAudio, { once: true, capture: true });
  if (!state.user) {
    showGate({ reason: 'login' });
    // derniere connexion de ce navigateur par passkey : la demande s'ouvre d'elle-meme
    if (lastLoginWasPasskey() && passkeySupported()) deskPasskeyLogin({ quiet: true });
    return;
  }
  $('#desk-gate-text').textContent = 'Connexion…';
  await enterDesk();
}

bootDesk();
