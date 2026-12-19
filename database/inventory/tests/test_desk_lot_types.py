"""Web « bureau » : ecran Types de lots. lot-types/ (creation), lot-types/<code>/ (lecture, modification, archivage),
lot-types/<code>/requirements/ (contenu attendu et emplacements), slots/ (lots exiges) et coverage/ (couverture d'un
referentiel) ouverts au web par le garde desk_user : gestion et admin connectes par passkey, jamais sur un web
partage ; le poste ne change pas. Le journal note la personne et « Web : passkey »."""

from __future__ import annotations

import json
from typing import Any

from .. import web_sessions
from ..models import FrontKey, ItemType, LotRequirements, LotType, LotTypeSlot, Lots, Operation, Passkey, Role, Secouristes
from .base import ApiTestCase
from .test_web_sessions import FakeDevice


class DeskLotTypesTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        self.vps = LotType.objects.create(type='vpsxxx', name='VPS')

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
            ('GET', '/api/lot-types/', None),
            ('POST', '/api/lot-types/', {'type': 'sacsoi', 'name': 'Sac de soin'}),
            ('GET', '/api/lot-types/sacpse/', None),
            ('PATCH', '/api/lot-types/sacpse/', {'description': 'Sac du PSE'}),
            ('PUT', '/api/lot-types/sacpse/requirements/', {'requirements': [
                {'type': 'compre', 'quantity': 4, 'location': 'pochette bleue'}]}),
            ('PUT', '/api/lot-types/vpsxxx/slots/', {'slots': [{'accepted': ['sacpse'], 'quantity': 1}]}),
            ('GET', '/api/lot-types/sacpse/coverage/', None),
        ]

    def make_referentiel(self) -> None:
        self.lot_type.referentiel = True
        self.lot_type.save()

    # --- accord -----------------------------------------------------------------------------------------------

    def test_sac_de_soin_content_slot_and_coverage(self) -> None:
        token = self.passkey_token()
        # referentiel « Lot B+ » et son rangement « Sac de soin », par pochettes
        code, body = self.web('POST', '/api/lot-types/', token, {'type': 'lotbpl', 'name': 'Lot B+', 'referentiel': True})
        self.assertEqual((code, body['referentiel']), (201, True), body)
        code, body = self.web('PUT', '/api/lot-types/lotbpl/requirements/', token, {'requirements': [
            {'type': 'compre', 'quantity': 6}, {'type': 'garrot', 'quantity': 1}]})
        self.assertEqual(code, 200, body)
        code, body = self.web('POST', '/api/lot-types/', token, {'type': 'sacsoi', 'name': 'Sac de soin',
                                                                 'part_of': 'lotbpl', 'gauge_rules': {}})
        self.assertEqual((code, body['part_of']), (201, 'lotbpl'), body)
        code, body = self.web('PUT', '/api/lot-types/sacsoi/requirements/', token, {
            'requirements': [{'type': 'garrot', 'quantity': 1, 'location': 'Pochette rouge'},
                             {'type': 'compre', 'quantity': 4, 'location': 'pochette bleue'}],
            'locations': ['pochette bleue', 'Pochette rouge']})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['locations'], ['pochette bleue', 'Pochette rouge'])
        self.assertEqual([row['type'] for row in body['requirements']], ['compre', 'garrot'])
        # lot exige : le Lot B+ attend un sac de soin, fixe
        code, body = self.web('PUT', '/api/lot-types/lotbpl/slots/', token, {'slots': [
            {'name': '', 'accepted': ['sacsoi'], 'quantity': 1, 'mode': 'fixed'}]})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['slots'][0]['name'], 'Sac de soin')
        # couverture : un Lot B+ avec son sac de soin, 2 compresses manquent a la liste
        bplus = Lots.objects.create(lot_type_id='lotbpl', name='B+ 1', created_by='test')
        Lots.objects.create(lot_type_id='sacsoi', name='Sac de soin 1', parent=bplus, created_by='test')
        code, body = self.web('GET', '/api/lot-types/lotbpl/coverage/', token)
        self.assertEqual(code, 200, body)
        lot = body['lots'][0]
        self.assertEqual((lot['name'], lot['complete'], lot['missing']), ('B+ 1', False, 1))
        # le poste voit la meme chose
        code, body = self.call('GET', '/api/lot-types/sacsoi/')
        self.assertEqual((code, body['locations'], body['part_of']), (200, ['pochette bleue', 'Pochette rouge'], 'lotbpl'))
        # modification (regle des jauges d'O2 comprise) puis archivage (ses lots d'abord)
        ItemType.objects.create(type='bouo2x', name='Bouteille O2', gauge=True, consumable=False)
        code, body = self.web('PATCH', '/api/lot-types/sacsoi/', token, {'seal_required': True, 'depart_show': 'featured',
                                                                         'gauge_rules': {'bouo2x': 2}})
        self.assertEqual((code, body['seal_required'], body['gauge_rules']), (200, True, {'bouo2x': 2}), body)
        code, body = self.web('PATCH', '/api/lot-types/sacsoi/', token, {'archived': True})
        self.assertEqual(code, 400, body)  # Sac de soin 1 encore actif
        Lots.objects.filter(lot_type_id='sacsoi').update(active=False)
        code, body = self.web('PATCH', '/api/lot-types/sacsoi/', token, {'archived': True})
        self.assertEqual((code, body['archived']), (200, True), body)
        # journal : la personne du bureau, connectee par passkey
        operations = Operation.objects.filter(summary__contains='Sac de soin').order_by('id') | Operation.objects.filter(
            summary__contains='Lot B+')
        self.assertGreaterEqual(operations.count(), 7)
        for operation in operations:
            self.assertEqual(operation.by, 'M:M001', operation.summary)
            self.assertEqual(operation.details.get('auth'), 'Web : passkey', operation.summary)

    def test_unique_storage_type_created_with_its_lot(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/lot-types/', token, {
            'type': 'armoi1', 'name': 'Armoire 1', 'storage': True, 'storage_kind': 'armoire',
            'storage_location': 'salle TECH'})
        self.assertEqual(code, 201, body)
        self.assertTrue(body['unique'])
        lot = Lots.objects.get(id=body['created_lot']['id'])
        self.assertEqual((lot.name, lot.created_by, lot.storage_location), ('Armoire 1', 'M:M001', 'salle TECH'))
        self.assertEqual(LotType.objects.get(type='armoi1').created_by, 'M:M001')

    def test_refusals_are_the_server_rules(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/lot-types/', token, {'type': 'sacpse', 'name': 'Autre'})
        self.assertEqual(code, 409, body)
        code, body = self.web('PUT', '/api/lot-types/vpsxxx/slots/', token, {'slots': [{'accepted': ['vpsxxx']}]})
        self.assertEqual(code, 400, body)  # un type ne s'exige pas lui-meme
        code, body = self.web('PUT', '/api/lot-types/sacpse/requirements/', token, {'requirements': [
            {'type': 'compre', 'quantity': 1, 'optional': True}]})
        self.assertEqual(code, 400, body)  # consommable : jamais facultatif
        code, body = self.web('GET', '/api/lot-types/sacpse/coverage/', token)
        self.assertEqual(code, 400, body)  # pas un referentiel
        code, body = self.web('PATCH', '/api/lot-types/sacpse/', token, {'archived': True})
        self.assertEqual(code, 400, body)  # Sac A encore actif
        self.assertIn('Sac A', body['error'])

    def test_admin_with_passkey(self) -> None:
        self.user.role = Role.ADMIN
        self.user.save()
        self.make_referentiel()
        token = self.passkey_token()
        for method, path, data in self.requests():
            code, body = self.web(method, path, token, data)
            self.assertIn(code, (200, 201), (method, path, body))

    # --- refus ------------------------------------------------------------------------------------------------

    def assertAllRefused(self, token: str | None, reason: str) -> None:
        self.make_referentiel()
        for method, path, data in self.requests():
            code, body = self.web(method, path, token, data)
            self.assertEqual((code, body.get('desk')), (403, reason), (method, path, body))
        self.assertFalse(LotType.objects.filter(type='sacsoi').exists())
        self.assertEqual(LotType.objects.get(type='sacpse').description, '')
        self.assertEqual(list(LotRequirements.objects.filter(lot_type_id='sacpse').values_list('quantity', flat=True)), [2])
        self.assertFalse(LotTypeSlot.objects.exists())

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
        self.make_referentiel()
        # personne de connecte : lecture des types comme avant, le reste demande le badge comme avant
        for path in ('/api/lot-types/', '/api/lot-types/sacpse/'):
            self.assertEqual(self.call('GET', path, session=False)[0], 200, path)
        for method, path, data in self.requests()[1:]:
            if method == 'GET' and not path.endswith('coverage/'):
                continue
            code, body = self.call(method, path, data, session=False)
            self.assertEqual((code, body['error']), (403, "Scannez votre badge pour continuer"), (method, path))
            self.assertNotIn('desk', body)
        # admin connecte au poste : tout marche, journal a son nom
        for method, path, data in self.requests():
            code, body = self.call(method, path, data)
            self.assertIn(code, (200, 201), (method, path, body))
        self.assertEqual(LotType.objects.get(type='sacsoi').created_by, 'M:P001')
        self.assertTrue(Operation.objects.filter(by='M:P001', summary__contains='Sac de soin').exists())
        self.assertTrue(Operation.objects.filter(by='M:P001', summary__startswith='contenu attendu modifié : Sac PSE').exists())
        # secouriste au poste : refuse comme avant
        other = Secouristes(matricule='S001', nom='Martin', prenom='Paul')
        other.renew_key()
        other.save()
        from .. import views
        code, body = self.call('PATCH', '/api/lot-types/sacpse/', {'description': 'x'}, session=views.session_token(other))
        self.assertEqual((code, body['error']), (403, "Réservé aux rôles gestion et admin"))

    def test_remote_poste_with_front_key(self) -> None:
        _, key = FrontKey.create('bureau-tech')
        from .. import views
        remote = {'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1', 'HTTP_X_QRPROTEC_KEY': key,
                  'HTTP_X_QRPROTEC_SESSION': views.session_token(self.operator)}
        response = self.client.generic('PATCH', '/api/lot-types/sacpse/', json.dumps({'description': 'Sac du PSE'}),
                                       content_type='application/json', **remote)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(LotType.objects.get(type='sacpse').description, 'Sac du PSE')
