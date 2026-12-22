"""Web « bureau », écrans Stock et TECH (total_web, prompt 11) : versions complètes du poste ouvertes au web par
desk_user (état du stock, prévisions, vérif de la réserve, tâches, à venir, tableau de bord). Gestion et admin
connectés par passkey seulement, jamais sur un web partagé ; le poste ne change pas, les résumés du téléphone
(*/summary/) non plus. Voir docs/technique/web-bureau.md."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

from .. import services, web_sessions
from ..models import ItemStatus, Items, Passkey, Role, Secouristes, Verifs
from .base import ApiTestCase
from .test_web_sessions import FakeDevice

# lectures ouvertes par cette PR (GET), avec leurs parametres du poste
DESK_READS = ('/api/stock/', '/api/stock/forecast/?months=6', '/api/tasks/', '/api/events/?days=90', '/api/dashboard/')


class DeskStockTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        self.items = self.create(self.compresses, self.today + timedelta(days=90), 3)

    # --- aides -------------------------------------------------------------------------------------------------

    def passkey_token(self, user: Secouristes | None = None, shared: bool = False) -> str:
        """Jeton court d'une session web ouverte avec une passkey (comme apres views.passkey_login)."""
        user = user or self.user
        Passkey.objects.get_or_create(user=user, credential_id=f'cred-{user.matricule}', defaults={'public_key': b'x'})
        session = web_sessions.open_session(user, 'passkey', self.phone.public, shared=shared)
        return web_sessions.access_token(session)

    def card_pin_token(self) -> str:
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100',
                                                      'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        return str(body['session'])

    def web(self, method: str, path: str, token: str | None, data: dict[str, Any] | None = None) -> tuple[int, Any]:
        """Requete du bureau : GET avec le jeton dans l'en-tete, POST avec {"user": {matricule, session}} dans le
        corps (comme deskApi de web/bureau/api.js)."""
        if method == 'GET':
            extra = {'HTTP_X_QRPROTEC_SESSION': token} if token else {}
            response = self.client.get(path, **extra)
        else:
            body = dict(data or {})
            if token:
                body['user'] = {'matricule': self.user.matricule, 'session': token}
            response = self.client.post(path, json.dumps(body), content_type='application/json')
        return response.status_code, response.json()

    def verif(self, token: str | None, iids: list[str]) -> tuple[int, Any]:
        return self.web('POST', '/api/stock/verif/', token, {'items': iids})

    def set_role(self, role: str) -> None:
        self.user.role = role
        self.user.save()

    def assertNoStockVerif(self) -> None:
        self.assertFalse(Verifs.objects.filter(lot=None).exists())

    # --- accord -----------------------------------------------------------------------------------------------

    def test_gestion_and_admin_with_passkey_read_the_poste_versions(self) -> None:
        for role in (Role.GESTION, Role.ADMIN):
            self.set_role(role)
            token = self.passkey_token()
            for path in DESK_READS:
                code, body = self.web('GET', path, token)
                self.assertEqual(code, 200, (role, path, body))
                # memes chiffres qu'au poste
                self.assertEqual(body, self.call('GET', path)[1], (role, path))
        token = self.passkey_token()
        stock = {row['type']: row for row in self.web('GET', '/api/stock/', token)[1]}
        self.assertEqual(stock['compre']['stock_fresh'], 3)
        forecast = self.web('GET', '/api/stock/forecast/?months=3', token)[1]
        self.assertEqual(forecast['months'], 3)
        self.assertIn('min_advice', forecast)
        self.assertEqual(self.web('GET', '/api/stock/forecast/?months=99', token)[0], 400)
        # liste du poste : avec les taches des consommables (le resume du telephone ne les a pas)
        tasks = self.web('GET', '/api/tasks/', token)[1]
        self.assertIn('categories', tasks)
        self.assertEqual(self.web('GET', '/api/events/?days=30', token)[1]['days'], 30)

    def test_stock_verif_from_the_desk(self) -> None:
        token = self.passkey_token()
        seen, unseen = self.items[0].iid, self.items[1].iid
        code, report = self.verif(token, [seen, self.items[2].iid])
        self.assertEqual(code, 200, report)
        self.assertIn(seen, report['present'])
        self.assertIn(unseen, report['missing'])
        verif = Verifs.objects.get(lot=None)
        self.assertEqual(verif.by, f'M:{self.user.matricule}')
        # meme effet qu'au poste : l'item non scanne a manque une vérif
        self.assertEqual(Items.objects.get(iid=unseen).missed_verifs, 1)
        self.assertEqual(Items.objects.get(iid=seen).status, ItemStatus.ACTIVE)

    # --- refus du garde ---------------------------------------------------------------------------------------

    def test_secouriste_and_chef_refused(self) -> None:
        for role in (Role.NORMAL, Role.CHEF):
            self.set_role(role)
            token = self.passkey_token()
            for path in DESK_READS:
                code, body = self.web('GET', path, token)
                self.assertEqual((code, body['desk']), (403, 'role'), (role, path))
            code, body = self.verif(token, [self.items[0].iid])
            self.assertEqual((code, body['desk']), (403, 'role'), role)
        self.assertNoStockVerif()

    def test_without_passkey_refused(self) -> None:
        for token in (None, self.card_pin_token()):
            for path in DESK_READS:
                code, body = self.web('GET', path, token)
                self.assertEqual(code, 403, (path, body))
                self.assertEqual(body['desk'], 'login' if token is None else 'passkey', path)
            code, body = self.verif(token, [self.items[0].iid])
            self.assertEqual(code, 403, body)
        self.assertNoStockVerif()

    def test_shared_web_refused(self) -> None:
        token = self.passkey_token(shared=True)
        for path in DESK_READS:
            code, body = self.web('GET', path, token)
            self.assertEqual((code, body['desk']), (403, 'shared'), path)
        code, body = self.verif(token, [self.items[0].iid])
        self.assertEqual((code, body['desk']), (403, 'shared'))
        self.assertNoStockVerif()

    # --- poste et telephone inchanges --------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        for path in DESK_READS:
            code, body = self.call('GET', path)  # admin connecte au poste
            self.assertEqual(code, 200, (path, body))
        # personne de connecte : previsions lues comme avant, le reste demande le badge
        self.assertEqual(self.call('GET', '/api/stock/forecast/', session=False)[0], 200)
        for path in ('/api/stock/', '/api/tasks/', '/api/events/', '/api/dashboard/'):
            self.assertEqual(self.call('GET', path, session=False)[0], 403, path)
        self.assertEqual(self.call('POST', '/api/stock/verif/', {'items': []}, session=False)[0], 403)
        code, report = self.call('POST', '/api/stock/verif/', {'items': [self.items[0].iid]})
        self.assertEqual(code, 200, report)
        self.assertIn(self.items[0].iid, report['present'])

    def test_phone_summaries_unchanged(self) -> None:
        # telephone connecte par carte + PIN : ses resumes marchent comme avant
        badge = {'matricule': self.user.matricule, 'session': self.card_pin_token()}
        for path, data in (('/api/stock/summary/', {}), ('/api/stock/forecast/summary/', {'months': 3}),
                           ('/api/tasks/summary/', {}), ('/api/events/summary/', {}),
                           ('/api/dashboard/summary/', {})):
            code, body = self.call('POST', path, {'user': badge, **data}, local=False)
            self.assertEqual(code, 200, (path, body))
        self.assertEqual(len(services.stock_status()), len(self.call('POST', '/api/stock/summary/', {'user': badge},
                                                                       local=False)[1]))
