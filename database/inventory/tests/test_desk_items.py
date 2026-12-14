"""Web « bureau », écran Items (total_web, prompt 4) : routes du poste ouvertes au web par desk_user (désactiver,
supprimer, restaurer, découper, remettre en stock, réceptions d'un item, entretien). Gestion et admin connectés par
passkey seulement ; le poste ne change pas. Voir docs/technique/web-bureau.md."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

from .. import views, web_sessions
from ..models import ItemStatus, Items, Operation, OperationKind, Passkey, Role, Secouristes
from .base import ApiTestCase
from .test_web_sessions import FakeDevice

PASSKEY_MESSAGE = "Connectez-vous avec votre passkey pour ouvrir cet écran"


class DeskItemsTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        self.items = self.create(self.compresses, self.today + timedelta(days=90), 4)
        self.iid = self.items[0].iid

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

    def routes(self) -> list[tuple[str, str, dict[str, Any] | None]]:
        """Routes ouvertes par cette PR, avec une requete qui passe (gestion, sauf la desactivation : admin)."""
        iid = self.iid
        return [
            ('GET', '/api/maintenance/', None),
            ('GET', '/api/revisions/', None),
            ('GET', f'/api/receptions/?item={iid}', None),
            ('GET', f'/api/items/{iid}/split/', None),
            ('POST', '/api/items/to-stock/', {'items': [iid]}),
            ('POST', f'/api/items/{iid}/delete/', {'reason': 'Cassé'}),
            ('POST', f'/api/items/{iid}/restore/', {}),
            ('POST', '/api/items/disable/', {'items': [iid], 'disabled': True, 'reason': 'Rappel produit'}),
        ]

    # --- accord -----------------------------------------------------------------------------------------------

    def test_admin_with_passkey(self) -> None:
        self.user.role = Role.ADMIN
        self.user.save()
        token = self.passkey_token()
        for method, path, data in self.routes():
            code, body = self.web(method, path, token, data)
            self.assertEqual(code, 200, (path, body))

    def test_actions_from_the_desk(self) -> None:
        token = self.passkey_token()
        # recherche, reception de l'item (« Toute sa réception » : 4 items recus ensemble)
        code, body = self.web('GET', f'/api/receptions/?item={self.iid}', token)
        self.assertEqual((code, body[0]['count']), (200, 4))
        # supprimer puis restaurer, note au journal comme venant du web en passkey
        code, body = self.web('POST', f'/api/items/{self.iid}/delete/', token, {'reason': 'Cassé'})
        self.assertEqual((code, body['status']), (200, ItemStatus.DELETED), body)
        operation = Operation.objects.filter(kind=OperationKind.ITEM_DELETE).latest('id')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))
        code, body = self.web('POST', f'/api/items/{self.iid}/delete/', token, {'reason': ''})
        self.assertEqual(code, 400)
        code, body = self.web('POST', f'/api/items/{self.iid}/restore/', token)
        self.assertEqual((code, body['status']), (200, ItemStatus.ACTIVE), body)
        # remettre en stock un item range dans un lot
        Items.objects.filter(iid=self.iid).update(location=self.lot)
        code, body = self.web('POST', '/api/items/to-stock/', token, {'items': [self.iid]})
        self.assertEqual(code, 200, body)
        self.assertIsNone(Items.objects.get(iid=self.iid).location_id)
        # options de debug : jamais depuis le web
        code, body = self.web('POST', '/api/items/to-stock/', token, {'items': [self.iid], 'debug': True})
        self.assertEqual(code, 403, body)
        # entretien : la liste et les revisions a venir se lisent
        code, body = self.web('GET', '/api/maintenance/', token)
        self.assertEqual((code, set(body)), (200, {'items', 'lots'}))
        code, body = self.web('GET', f'/api/items/{self.iid}/split/', token)
        self.assertEqual((code, body), (200, {'targets': []}))

    def test_disable_three_at_once_admins_only(self) -> None:
        iids = [item.iid for item in self.items[:3]]
        token = self.passkey_token()
        code, body = self.web('POST', '/api/items/disable/', token, {'items': iids, 'disabled': True, 'reason': 'Rappel'})
        self.assertEqual((code, body['desk'], body['error']), (403, 'role', 'Réservé aux administrateurs'))
        self.user.role = Role.ADMIN
        self.user.save()
        code, body = self.web('POST', '/api/items/disable/', token, {'items': iids, 'disabled': True, 'reason': 'Rappel'})
        self.assertEqual((code, body['count']), (200, 3), body)
        self.assertEqual(Items.objects.filter(disabled=True).count(), 3)
        operation = Operation.objects.latest('id')
        self.assertEqual(operation.details.get('auth'), 'Web : passkey')
        # toute la reception de l'item, puis reactivation
        code, body = self.web('POST', '/api/items/disable/', token, {'reception': self.iid, 'disabled': True,
                                                                     'reason': 'Rappel'})
        self.assertEqual((code, body['count'], body['total']), (200, 1, 4), body)
        code, body = self.web('POST', '/api/items/disable/', token, {'items': iids, 'disabled': False})
        self.assertEqual((code, body['count']), (200, 3), body)

    # --- refus ------------------------------------------------------------------------------------------------

    def test_refusals(self) -> None:
        self.user.role = Role.ADMIN
        self.user.save()
        card_pin = self.card_pin_token()
        shared = self.passkey_token(shared=True)
        for method, path, data in self.routes():
            for token, reason in ((None, 'login'), ('pas un jeton', 'login'), (card_pin, 'passkey'), (shared, 'shared')):
                code, body = self.web(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, reason), (path, reason, body))
                if reason == 'passkey':
                    self.assertEqual(body['error'], PASSKEY_MESSAGE)
        self.assertFalse(Items.objects.exclude(status=ItemStatus.ACTIVE).exists())
        self.assertFalse(Items.objects.filter(disabled=True).exists())

    def test_secouriste_and_chef_refused(self) -> None:
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            token = self.passkey_token()
            for method, path, data in self.routes():
                code, body = self.web(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, 'role'), (role, path, body))
        self.assertFalse(Items.objects.exclude(status=ItemStatus.ACTIVE).exists())

    def test_reception_stays_at_the_poste(self) -> None:
        # items/batch/ cree des items (reception) : ecran Reception, pas encore ouvert au web
        token = self.passkey_token()
        code, body = self.web('POST', '/api/items/batch/', token, {'type': 'garrot', 'count': 2})
        self.assertIn(code, (404, 405), body)  # pris pour la fiche publique d'un item « batch », en lecture seule
        self.assertEqual(Items.objects.count(), 4)

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        for method, path, data in self.routes():
            code, body = self.call(method, path, data)  # admin connecte au poste
            self.assertEqual(code, 200, (path, body))
        # personne de connecte : badge demande, comme avant (revisions/ : lue sans garde par le poste)
        for method, path, data in self.routes():
            code, body = self.call(method, path, data, session=False)
            if path == '/api/revisions/':
                self.assertEqual(code, 200)
                continue
            self.assertEqual((code, body['error']), (403, "Scannez votre badge pour continuer"), path)
            self.assertNotIn('desk', body)
        # gestion connecte au poste par carte : desactivation refusee (admins), le reste accorde
        gestion = views.session_token(self.user)
        code, body = self.call('POST', '/api/items/disable/', {'items': [self.iid], 'reason': 'x'}, session=gestion)
        self.assertEqual((code, body['error']), (403, 'Réservé aux administrateurs'))
        self.assertEqual(self.call('GET', '/api/maintenance/', session=gestion)[0], 200)
        # la reception reste au poste
        code, body = self.call('POST', '/api/items/batch/', {'type': 'garrot', 'count': 2})
        self.assertEqual(code, 201, body)
