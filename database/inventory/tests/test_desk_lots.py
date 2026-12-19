"""Web « bureau » : ecran Lots. Les routes de la Gestion des lots du poste ouvertes au web par le garde desk_user
(gestion et admin connectes par passkey, jamais sur un web partage) : lots/ (liste avec les cles, creation),
lots/batch/, lots/order/, lots/<id>/update|content|distribution|rotate-key|verifs/, lots/<id>/slots/<action>/, la fiche
lots/<id>/?desk=1 (champs de la gestion) et lots/<id>/unseal/ avec {"desk": true} (sans la cle). Le poste ne change
pas, le telephone non plus. Le journal note la personne et « Web : passkey »."""

from __future__ import annotations

import json
from typing import Any

from .. import web_sessions
from ..models import FrontKey, LotRequirements, LotType, Lots, Operation, Passkey, Role, Secouristes
from .base import LOCAL
from .test_sublots import SubLotCase
from .test_web_sessions import FakeDevice


class DeskLotsTests(SubLotCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        # B+ reparti entre ses sacs (onglet Repartition)
        self.global_type.referentiel = True
        self.global_type.save()
        LotRequirements.objects.create(lot_type=self.global_type, item_type=self.o2, quantity=1)
        LotType.objects.filter(type__in=['sacpse', 'saco2x']).update(part_of=self.global_type)
        LotType.objects.create(type='trouss', name='Trousse')  # lots crees au bureau (ni sac du B+, ni unique)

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

    # routes de l'ecran, avec un corps valide
    def requests(self) -> list[tuple[str, str, dict[str, Any] | None]]:
        lot = self.lot.id
        return [
            ('GET', '/api/lots/?all=1', None),
            ('GET', f'/api/lots/{lot}/?desk=1', None),
            ('GET', f'/api/lots/{lot}/verifs/', None),
            ('POST', '/api/lots/', {'lot_type': 'trouss', 'name': 'Sac Z'}),
            ('POST', '/api/lots/batch/', {'lot_type': 'trouss', 'preview': True, 'count': 2}),
            ('POST', '/api/lots/order/', {'parent': '', 'lots': [lot]}),
            ('PATCH', f'/api/lots/{lot}/update/', {'key_location': 'poche du haut'}),
            ('PUT', f'/api/lots/{lot}/content/', {'content': [{'type': 'garrot', 'extra': 1}]}),
            ('PUT', f"/api/lots/{self.bplus['id']}/distribution/", {'referentiel': 'bplusx', 'rows': [
                {'lot': self.soin['id'], 'type': 'bouo2x', 'quantity': 1}]}),
            ('POST', f'/api/lots/{lot}/rotate-key/', {}),
        ]

    # --- accord -----------------------------------------------------------------------------------------------

    def test_create_from_type_own_content_key_seal_archive(self) -> None:
        """Le parcours « À tester » du prompt : creer un lot depuis un type, lui ajouter un contenu propre, changer sa
        cle, le sceller (etiquettes au poste, scelle a l'impression), briser le scelle, l'archiver."""
        token = self.passkey_token()
        code, lot = self.web('POST', '/api/lots/', token, {'lot_type': 'trouss', 'name': 'Sac B',
                                                          'key_location': 'poche intérieure'})
        self.assertEqual(code, 201, lot)
        self.assertEqual(Lots.objects.get(id=lot['id']).created_by, 'M:M001')
        self.assertIn('verif_key', lot)
        # liste du bureau : avec les cles, comme au poste connecte
        code, rows = self.web('GET', '/api/lots/', token)
        self.assertEqual(code, 200)
        self.assertTrue(next(row for row in rows if row['id'] == lot['id'])['verif_key'])
        # fiche du bureau : champs de la gestion ; sans ?desk=1 (telephone), rien ne change
        code, fiche = self.web('GET', f"/api/lots/{lot['id']}/?desk=1", token)
        self.assertEqual((code, fiche['verif_key']), (200, lot['verif_key']), fiche)
        self.assertIn('own_content', fiche)
        code, phone = self.web('GET', f"/api/lots/{lot['id']}/", token)
        self.assertNotIn('verif_key', phone)
        # contenu propre et ordre des emplacements
        code, body = self.web('PUT', f"/api/lots/{lot['id']}/content/", token, {
            'content': [{'type': 'garrot', 'extra': 1, 'location': 'Poche avant'}], 'locations': ['Poche avant']})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['own_content']['rows'][0]['type'], 'garrot')
        self.assertIn('garrot', [row['type'] for row in body['requirements']])
        # nouvelle cle tout de suite (l'ancienne ne marche plus)
        old_key = lot['verif_key']
        code, body = self.web('POST', f"/api/lots/{lot['id']}/rotate-key/", token, {})
        self.assertEqual(code, 200, body)
        self.assertNotEqual(Lots.objects.get(id=lot['id']).verif_key, old_key)
        # scelle : etiquettes envoyees au poste (route du web deja ouverte aux roles gestion), scelle a l'impression
        code, body = self.web('POST', f"/api/lots/{lot['id']}/seal-labels/", token, {'seal_number': 'S-12', 'force': True})
        self.assertEqual(code, 200, body)
        # briser le scelle d'un lot scelle, sans la cle du lot
        sealed = Lots.objects.get(id=lot['id'])
        from .. import services
        services.seal_lot(sealed, 'M:M001', 'S-12', force=True)
        code, body = self.web('POST', f"/api/lots/{lot['id']}/unseal/", token, {'desk': True, 'reason': 'contrôle'})
        self.assertEqual(code, 200, body)
        self.assertFalse(Lots.objects.get(id=lot['id']).is_sealed)
        self.assertIn('verif_key', body)
        # archivage
        code, body = self.web('PATCH', f"/api/lots/{lot['id']}/update/", token, {'active': False})
        self.assertEqual((code, body['active']), (200, False), body)
        code, rows = self.web('GET', '/api/lots/?all=1', token)
        self.assertFalse(next(row for row in rows if row['id'] == lot['id'])['active'])
        # fiche d'un lot archive : au bureau seulement (le telephone ne le connait plus)
        code, fiche = self.web('GET', f"/api/lots/{lot['id']}/?desk=1", token)
        self.assertEqual((code, fiche['active']), (200, False), fiche)
        self.assertEqual(self.web('GET', f"/api/lots/{lot['id']}/", token)[0], 404)
        # journal : la personne du bureau, connectee par passkey
        operations = Operation.objects.filter(lot_id=lot['id'], by='M:M001').exclude(kind='seal')
        self.assertGreaterEqual(operations.count(), 5)
        for operation in operations:
            self.assertEqual(operation.details.get('auth'), 'Web : passkey', operation.summary)

    def test_batch_order_distribution_slots_verifs(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/lots/batch/', token, {'lot_type': 'trouss', 'preview': True, 'count': 2,
                                                                 'name': 'Trousse'})
        self.assertEqual(code, 200, body)
        code, body = self.web('POST', '/api/lots/batch/', token, {'lot_type': 'trouss', 'lots': body['lots']})
        self.assertEqual((code, len(body['lots'])), (201, 2), body)
        code, body = self.web('POST', '/api/lots/order/', token, {'parent': self.bplus['id'],
                                                                 'lots': [self.sac_o2['id'], self.soin['id']]})
        self.assertEqual(code, 200, body)
        self.assertEqual(Lots.objects.get(id=self.sac_o2['id']).sort_order, 1)
        code, body = self.web('PUT', f"/api/lots/{self.bplus['id']}/distribution/", token, {
            'referentiel': 'bplusx', 'rows': [{'lot': self.sac_o2['id'], 'type': 'bouo2x', 'quantity': 0},
                                              {'lot': self.soin['id'], 'type': 'bouo2x', 'quantity': 1}]})
        self.assertEqual(code, 200, body)
        self.assertTrue(Operation.objects.filter(summary__startswith='répartition de B+', by='M:M001').exists())
        code, body = self.web('GET', f'/api/lots/{self.lot.id}/verifs/', token)
        self.assertEqual((code, body), (200, []))
        # place inconnue : refus de la regle (404), pas du garde
        code, body = self.web('POST', f"/api/lots/{self.bplus['id']}/slots/release/", token, {'lot': self.soin['id']})
        self.assertEqual(code, 400, body)
        self.assertNotIn('desk', body)

    def test_admin_with_passkey(self) -> None:
        self.user.role = Role.ADMIN
        self.user.save()
        token = self.passkey_token()
        for method, path, data in self.requests():
            code, body = self.web(method, path, token, data)
            self.assertIn(code, (200, 201), (method, path, body))

    def test_phone_unchanged(self) -> None:
        """Sans le drapeau du bureau, le telephone garde ses regles : briser un scelle exige la cle, meme en passkey."""
        token = self.passkey_token()
        lot = Lots.objects.get(id=self.lot.id)
        from .. import services
        services.seal_lot(lot, 'M:M001', 'S-1', force=True)
        code, body = self.web('POST', f'/api/lots/{lot.id}/unseal/', token, {'reason': 'contrôle'})
        self.assertEqual(code, 403, body)
        self.assertNotIn('desk', body)
        self.assertTrue(Lots.objects.get(id=lot.id).is_sealed)
        code, body = self.web('POST', f'/api/lots/{lot.id}/unseal/', token, {'reason': 'contrôle', 'key': lot.verif_key})
        self.assertEqual(code, 200, body)
        self.assertNotIn('verif_key', body)

    # --- refus ------------------------------------------------------------------------------------------------

    def assertAllRefused(self, token: str | None, reason: str) -> None:
        before = Lots.objects.get(id=self.lot.id)
        for method, path, data in [*self.requests(),
                                   ('POST', f'/api/lots/{self.lot.id}/unseal/', {'desk': True, 'reason': 'x'}),
                                   ('POST', f"/api/lots/{self.bplus['id']}/slots/release/", {'lot': self.soin['id']})]:
            code, body = self.web(method, path, token, data)
            self.assertEqual((code, body.get('desk')), (403, reason), (method, path, body))
        after = Lots.objects.get(id=self.lot.id)
        self.assertEqual((after.verif_key, after.key_location, after.sort_order), (before.verif_key, '', None))
        self.assertFalse(Lots.objects.filter(name='Sac Z').exists())
        self.assertFalse(after.content.exists())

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
        # personne de connecte : la liste se lit comme avant (sans les cles), les ecritures sont refusees comme avant
        code, rows = self.call('GET', '/api/lots/', session=False)
        self.assertEqual(code, 200)
        self.assertNotIn('verif_key', rows[0])
        code, body = self.call('PATCH', f'/api/lots/{self.lot.id}/update/', {'key_location': 'x'}, session=False)
        self.assertEqual((code, body['error']), (403, "Scannez votre badge pour continuer"))
        self.assertNotIn('desk', body)
        # admin connecte au poste : tout marche, journal a son nom
        for method, path, data in self.requests():
            code, body = self.call(method, path, data)
            self.assertIn(code, (200, 201), (method, path, body))
        self.assertTrue(Operation.objects.filter(by='M:P001', lot_id=self.lot.id, summary__startswith='lot modifié')
                        .exists())
        code, rows = self.call('GET', '/api/lots/')
        self.assertTrue(rows[0]['verif_key'])
        # secouriste au poste : refuse comme avant
        other = Secouristes(matricule='S001', nom='Martin', prenom='Paul')
        other.renew_key()
        other.save()
        from .. import views
        code, body = self.call('PATCH', f'/api/lots/{self.lot.id}/update/', {'key_location': 'x'},
                               session=views.session_token(other))
        self.assertEqual((code, body['error']), (403, "Réservé aux rôles gestion et admin"))

    def test_remote_poste_with_front_key(self) -> None:
        _, key = FrontKey.create('bureau-tech')
        from .. import views
        remote = {'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1', 'HTTP_X_QRPROTEC_KEY': key,
                  'HTTP_X_QRPROTEC_SESSION': views.session_token(self.operator)}
        response = self.client.generic('PATCH', f'/api/lots/{self.lot.id}/update/',
                                       json.dumps({'key_location': 'poche'}), content_type='application/json', **remote)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(Lots.objects.get(id=self.lot.id).key_location, 'poche')
        self.assertEqual(self.client.get('/api/lots/', **LOCAL).status_code, 200)
