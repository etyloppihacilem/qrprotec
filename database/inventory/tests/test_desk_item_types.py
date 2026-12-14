"""Web « bureau » : ecran Types d'items. item-types/ (creation), item-types/<code>/ (lecture, modification,
archivage) et lost-object-message/ ouverts au web par le garde desk_user : gestion et admin connectes par passkey,
jamais sur un web partage ; le poste ne change pas. Le journal note la personne et « Web : passkey »."""

from __future__ import annotations

import json
from typing import Any

from .. import web_sessions
from ..models import FrontKey, ItemType, Operation, Passkey, Role, Secouristes, ServerSettings
from .base import LOCAL, ApiTestCase
from .test_web_sessions import FakeDevice

PASSKEY_MESSAGE = "Connectez-vous avec votre passkey pour ouvrir cet écran"


class DeskItemTypesTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()

    def web(self, method: str, path: str, token: str | None = None, data: Any = None) -> tuple[int, Any]:
        """Requete du web (API publique) : jeton dans le corps {"user"} pour une ecriture, comme le bureau (deskApi),
        dans l'en-tete X-QRProtec-Session pour une lecture."""
        extra: dict[str, str] = {}
        if data is not None and token:
            data = {**data, 'user': {'matricule': self.user.matricule, 'session': token}}
        elif token:
            extra['HTTP_X_QRPROTEC_SESSION'] = token
        response = self.client.generic(method, path, json.dumps(data) if data is not None else '',
                                       content_type='application/json', **extra)
        return response.status_code, response.json()

    def passkey_token(self, user: Secouristes | None = None, shared: bool = False) -> str:
        user = user or self.user
        Passkey.objects.get_or_create(user=user, credential_id=f'cred-{user.matricule}', defaults={'public_key': b'x'})
        session = web_sessions.open_session(user, 'passkey', self.phone.public, shared=shared)
        return web_sessions.access_token(session)

    def card_pin_token(self) -> str:
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100',
                                                      'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        return str(body['session'])

    # routes de l'ecran, avec un corps d'ecriture valide
    def requests(self) -> list[tuple[str, str, dict[str, Any] | None]]:
        return [
            ('GET', '/api/item-types/', None),
            ('POST', '/api/item-types/', {'type': 'bandes', 'name': 'Bandes'}),
            ('GET', '/api/item-types/compre/', None),
            ('PATCH', '/api/item-types/compre/', {'min_quantity': 12}),
            ('GET', '/api/lost-object-message/', None),
            ('PATCH', '/api/lost-object-message/', {'message': 'Rapportez-le au local'}),
        ]

    # --- accord -----------------------------------------------------------------------------------------------

    def test_type_with_two_subtypes_created_modified_archived(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/item-types/', token, {'type': 'bandes', 'name': 'Bandes', 'is_group': True,
                                                                  'perissable': False})
        self.assertEqual(code, 201, body)
        self.assertTrue(body['is_group'])
        for code_, name in (('bandeL', 'Bandes L'), ('bandeS', 'Bandes S')):
            code, body = self.web('POST', '/api/item-types/', token, {'type': code_, 'name': name, 'group': 'bandes',
                                                                      'perissable': False, 'min_quantity': 3})
            self.assertEqual(code, 201, body)
            self.assertEqual(body['group'], 'bandes')
        code, body = self.web('PATCH', '/api/item-types/bandes/', token, {'default_subtype': 'bandeL',
                                                                          'description': 'Bandes de crêpe'})
        self.assertEqual(code, 200, body)
        # le poste voit les memes valeurs
        code, body = self.call('GET', '/api/item-types/bandes/')
        self.assertEqual((code, body['default_subtype'], body['description']), (200, 'bandeL', 'Bandes de crêpe'))
        self.assertEqual({row['type'] for row in self.call('GET', '/api/item-types/')[1] if row['group'] == 'bandes'},
                         {'bandeL', 'bandeS'})
        # archivage (les sous-types d'abord : un parent ne perd pas ses sous-types en douce)
        code, body = self.web('PATCH', '/api/item-types/bandeS/', token, {'archived': True})
        self.assertEqual((code, body['archived']), (200, True), body)
        self.assertTrue(ItemType.objects.get(type='bandeS').archived)
        # journal : la personne du bureau, connectee par passkey
        operations = Operation.objects.filter(details__type__in=['bandes', 'bandeL', 'bandeS']).order_by('id')
        self.assertEqual(operations.count(), 5)
        for operation in operations:
            self.assertEqual(operation.by, 'M:M001')
            self.assertEqual(operation.details.get('auth'), 'Web : passkey')

    def test_refusals_are_the_server_rules(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/item-types/', token, {'type': 'compre', 'name': 'Autres'})
        self.assertEqual(code, 409, body)
        code, body = self.web('PATCH', '/api/item-types/compre/', token, {'tear_off': True, 'tasks': ['Voyant vert']})
        self.assertEqual(code, 400, body)
        lot_type_users = self.web('PATCH', '/api/item-types/compre/', token, {'archived': True})
        self.assertEqual(lot_type_users[0], 400)  # encore attendu dans le Sac PSE
        self.assertIn('Sac PSE', lot_type_users[1]['error'])

    def test_lost_object_message(self) -> None:
        token = self.passkey_token()
        code, body = self.web('PATCH', '/api/lost-object-message/', token, {'message': ' Rapportez-le au local '})
        self.assertEqual((code, body['message']), (200, 'Rapportez-le au local'), body)
        self.assertEqual(ServerSettings.get().lost_object_message, 'Rapportez-le au local')
        code, body = self.web('GET', '/api/lost-object-message/', token)
        self.assertEqual((code, body['message']), (200, 'Rapportez-le au local'))
        self.assertEqual(self.call('GET', '/api/lost-object-message/')[1]['message'], 'Rapportez-le au local')
        operation = Operation.objects.get(summary='message objet perdu modifié')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))

    def test_admin_with_passkey(self) -> None:
        self.user.role = Role.ADMIN
        self.user.save()
        token = self.passkey_token()
        for method, path, data in self.requests():
            code, body = self.web(method, path, token, data)
            self.assertIn(code, (200, 201), (method, path, body))

    # --- refus ------------------------------------------------------------------------------------------------

    def assertAllRefused(self, token: str | None, reason: str) -> None:
        for method, path, data in self.requests():
            code, body = self.web(method, path, token, data)
            self.assertEqual((code, body.get('desk')), (403, reason), (method, path, body))
        self.assertFalse(ItemType.objects.filter(type='bandes').exists())
        self.assertEqual(ItemType.objects.get(type='compre').min_quantity, 10)
        self.assertNotEqual(ServerSettings.get().lost_object_message, 'Rapportez-le au local')

    def test_without_session(self) -> None:
        self.assertAllRefused(None, 'login')

    def test_card_pin_refused(self) -> None:
        self.assertAllRefused(self.card_pin_token(), 'passkey')

    def test_secouriste_and_chef_refused(self) -> None:
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            self.assertAllRefused(self.passkey_token(), 'role')

    def test_shared_web_refused(self) -> None:
        self.assertAllRefused(self.passkey_token(shared=True), 'shared')

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        # personne de connecte : lecture comme avant, ecritures refusees comme avant
        for path in ('/api/item-types/', '/api/item-types/compre/', '/api/lost-object-message/'):
            self.assertEqual(self.call('GET', path, session=False)[0], 200, path)
        code, body = self.call('PATCH', '/api/item-types/compre/', {'min_quantity': 12}, session=False)
        self.assertEqual((code, body['error']), (403, "Scannez votre badge pour continuer"))
        self.assertNotIn('desk', body)
        # admin connecte au poste : tout marche, journal a son nom
        for method, path, data in self.requests():
            code, body = self.call(method, path, data)
            self.assertIn(code, (200, 201), (method, path, body))
        self.assertTrue(Operation.objects.filter(by='M:P001', details__type='bandes').exists())
        # secouriste au poste : refuse comme avant
        other = Secouristes(matricule='S001', nom='Martin', prenom='Paul')
        other.renew_key()
        other.save()
        from .. import views
        code, body = self.call('PATCH', '/api/item-types/compre/', {'min_quantity': 1},
                               session=views.session_token(other))
        self.assertEqual((code, body['error']), (403, "Réservé aux rôles gestion et admin"))

    def test_remote_poste_with_front_key(self) -> None:
        _, key = FrontKey.create('bureau-tech')
        from .. import views
        remote = {'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1', 'HTTP_X_QRPROTEC_KEY': key,
                  'HTTP_X_QRPROTEC_SESSION': views.session_token(self.operator)}
        response = self.client.generic('PATCH', '/api/item-types/compre/', json.dumps({'min_quantity': 7}),
                                       content_type='application/json', **remote)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(ItemType.objects.get(type='compre').min_quantity, 7)
        self.assertEqual(self.client.get('/api/lost-object-message/', **LOCAL).status_code, 200)
