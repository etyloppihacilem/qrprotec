"""Web « bureau », écran Réception (total_web, prompt 7) : routes du poste ouvertes au web par desk_user (nouvelle
réception, items comptés reçus, rangement proposé et rangement d'une réception, paquets fermés : liste, refermer), et
étiquettes de la réception rendues par le poste (kinds received et packs de label-prints/desk/). Gestion et admin
connectés par passkey seulement ; le poste ne change pas. Voir docs/technique/web-bureau.md."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from ..models import (
    FrontKey, Items, ItemType, LabelPrint, LabelPrintKind, Lots, LotType, Operation, OperationKind, Role, SealedPacks,
)
from .base import LOCAL, ApiTestCase
from . import test_desk_access, test_desk_items
from .test_web_sessions import FakeDevice

DESK = '/api/label-prints/desk/'


class DeskReceptionTests(ApiTestCase):
    # aides de DeskAccessTests et DeskItemsTests (lues par leur module : leurs tests ne tournent pas deux fois) :
    # requete du bureau (POST avec {"user": {matricule, session}} dans le corps), jetons passkey et carte + PIN
    web = test_desk_items.DeskItemsTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        storage_type = LotType.objects.create(type='armoir', name='Armoire', storage=True)
        self.armoire = Lots(lot_type=storage_type, name='Armoire 1', created_by='test')
        self.armoire.save()
        self.counted = ItemType.objects.create(type='sucres', name='Sucres', perissable=False, counted=True,
                                               physical=False)
        self.pack = self.receive_pack()

    def receive_pack(self) -> SealedPacks:
        """Paquet ferme de 5 garrots recu au poste."""
        code, body = self.call('POST', '/api/items/batch/', {'type': 'garrot', 'count': 5, 'sealed_pack': True})
        self.assertEqual(code, 201, body)
        return SealedPacks.objects.get(id=body['sealed_pack']['id'])

    def routes(self) -> list[tuple[str, str, dict[str, Any] | None]]:
        """Routes ouvertes par cette PR, avec une requete qui passe (gestion)."""
        first = Items.objects.filter(sealed_pack=self.pack).order_by('iid').first()
        assert first is not None
        expiry = (self.today + timedelta(days=200)).isoformat()
        return [
            ('POST', '/api/items/batch/', {'type': 'compre', 'count': 2, 'peremption': expiry}),
            ('GET', '/api/receptions/storage/?type=compre', None),
            ('POST', '/api/receptions/store/', {'reception': first.iid, 'location': self.armoire.id}),
            ('POST', '/api/counts/reception/', {'type': 'sucres', 'quantity': 3}),
            ('GET', '/api/packs/', None),
            ('POST', f'/api/packs/{self.pack.id}/close/', {}),
        ]

    # --- accord -----------------------------------------------------------------------------------------------

    def test_gestion_with_passkey(self) -> None:
        token = self.passkey_token()
        for method, path, data in self.routes():
            code, body = self.web(method, path, token, data)
            self.assertIn(code, (200, 201), (path, body))

    def test_reception_from_the_desk(self) -> None:
        """Recevoir 10 compresses et un paquet ferme de 5 garrots, les ranger, imprimer leurs etiquettes au poste."""
        token = self.passkey_token()
        expiry = (self.today + timedelta(days=300)).isoformat()
        code, body = self.web('POST', '/api/items/batch/', token, {'type': 'compre', 'count': 10, 'peremption': expiry,
                                                                   'location': self.armoire.id})
        self.assertEqual((code, len(body['items'])), (201, 10), body)
        compresses = [item['iid'] for item in body['items']]
        self.assertEqual(Items.objects.filter(iid__in=compresses, location=self.armoire).count(), 10)
        operation = Operation.objects.filter(kind=OperationKind.RECEPTION).latest('id')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))
        # rangement propose a la prochaine reception de ce type : l'armoire
        code, body = self.web('GET', '/api/receptions/storage/?type=compre', token)
        self.assertEqual((code, body['location']), (200, self.armoire.id))
        # paquet ferme de 5 garrots, en vrac dans le stock, puis range d'un coup depuis les receptions passees
        code, body = self.web('POST', '/api/items/batch/', token, {'type': 'garrot', 'count': 5, 'sealed_pack': True,
                                                                   'packs': 1})
        self.assertEqual(code, 201, body)
        pack_id = body['sealed_packs'][0]['id']
        code, body = self.web('POST', '/api/receptions/store/', token, {'reception': body['items'][0]['iid'],
                                                                        'location': self.armoire.id})
        self.assertEqual((code, body['count']), (200, 5), body)
        # etiquettes au poste : celles des compresses (numerotees), celle du paquet
        code, body = self.web('POST', DESK, token, {'kind': 'received', 'items': compresses})
        self.assertEqual((code, body['kind'], body['count']), (201, 'received', 10), body)
        self.assertEqual(body['what'], '10 étiquettes de la réception : Compresses')
        received = body['id']
        code, body = self.web('POST', DESK, token, {'kind': 'packs', 'packs': [pack_id]})
        self.assertEqual((code, body['kind'], body['count']), (201, 'packs', 1), body)
        self.assertEqual(body['what'], f'Étiquette du paquet fermé de Garrot : {pack_id}')
        # le poste les imprime : items de la reception, paquet avec son URL
        code, printed = self.call('POST', f'/api/label-prints/{received}/print/', {}, session=False)
        self.assertEqual(code, 200, printed)
        self.assertEqual([item['iid'] for item in printed['items']], compresses)
        self.assertEqual(printed['type_name'], 'Compresses')
        code, printed = self.call('POST', f'/api/label-prints/{body["id"]}/print/', {}, session=False)
        self.assertEqual(code, 200, printed)
        self.assertEqual([pack['id'] for pack in printed['packs_data']], [pack_id])
        self.assertTrue(printed['packs_data'][0]['url'])
        # mes envois : les deux, imprimes
        code, body = self.web('GET', DESK, token)
        self.assertEqual({row['kind'] for row in body['prints']}, {'received', 'packs'})
        self.assertTrue(all(row['printed'] for row in body['prints']))

    def test_counted_reception(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/counts/reception/', token, {'type': 'sucres', 'quantity': 12})
        self.assertEqual((code, body['stock_estimate']), (200, 12), body)
        operation = Operation.objects.filter(kind=OperationKind.RECEPTION).latest('id')
        self.assertEqual(operation.details.get('auth'), 'Web : passkey')
        code, body = self.web('POST', '/api/counts/reception/', token, {'type': 'garrot', 'quantity': 1})
        self.assertEqual(code, 400, body)  # pas un item compte

    def test_packs_list_and_close(self) -> None:
        token = self.passkey_token()
        code, body = self.web('GET', '/api/packs/?opened=0', token)
        self.assertEqual((code, [row['id'] for row in body]), (200, [self.pack.id]))
        # ouvert depuis le web (fiche du paquet, route publique du telephone) : etiquettes des items au poste
        code, body = self.web('POST', f'/api/packs/{self.pack.id}/send-labels/', token)
        self.assertEqual((code, body['print']['count']), (200, 5), body)
        self.assertEqual(self.web('GET', '/api/packs/?opened=0', token)[1], [])
        # refermer (ouvert par erreur) : journal au nom de la personne du bureau
        code, body = self.web('POST', f'/api/packs/{self.pack.id}/close/', token)
        self.assertEqual((code, body['opened']), (200, None), body)
        operation = Operation.objects.filter(kind=OperationKind.PACK_CLOSE).latest('id')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))

    def test_print_requests_checked(self) -> None:
        token = self.passkey_token()
        for data, message in (({'kind': 'received', 'items': []}, 'Aucun item à étiqueter'),
                              ({'kind': 'received', 'items': ['inconnu']}, 'Item introuvable : inconnu'),
                              ({'kind': 'packs', 'packs': []}, 'Aucun paquet'),
                              ({'kind': 'packs', 'packs': ['zzz']}, 'Paquet introuvable : zzz')):
            code, body = self.web('POST', DESK, token, data)
            self.assertIn(code, (400, 404), body)
            self.assertEqual(body['error'], message)
        self.assertFalse(LabelPrint.objects.exists())

    # --- refus ------------------------------------------------------------------------------------------------

    def test_refusals(self) -> None:
        card_pin = self.card_pin_token()
        shared = self.passkey_token(shared=True)
        before = Items.objects.count()
        for method, path, data in self.routes():
            for token, reason in ((None, 'login'), (card_pin, 'passkey'), (shared, 'shared')):
                code, body = self.web(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, reason), (path, reason, body))
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            token = self.passkey_token()
            for method, path, data in self.routes():
                code, body = self.web(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, 'role'), (role, path, body))
            for data in ({'kind': 'received', 'items': ['x']}, {'kind': 'packs', 'packs': [self.pack.id]}):
                code, body = self.web('POST', DESK, token, data)
                self.assertEqual((code, body.get('desk')), (403, 'role'), body)
        self.assertEqual(Items.objects.count(), before)
        self.assertFalse(LabelPrint.objects.exists())

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        for method, path, data in self.routes():
            code, body = self.call(method, path, data)  # admin connecte au poste
            self.assertIn(code, (200, 201), (path, body))
        # personne de connecte : badge demande, comme avant
        for method, path, data in self.routes():
            code, body = self.call(method, path, data, session=False)
            self.assertEqual((code, body['error']), (403, 'Scannez votre badge pour continuer'), path)
            self.assertNotIn('desk', body)
        # poste distant (cle de front) : idem
        _, key = FrontKey.create('bureau-tech')
        remote = {'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1', 'HTTP_X_QRPROTEC_KEY': key,
                  'HTTP_X_QRPROTEC_SESSION': self.operator_session}
        self.assertEqual(self.client.get('/api/packs/', **remote).status_code, 200)
        # ouverture et etiquettes imprimees au poste : toujours au poste seulement
        self.assertEqual(self.call('POST', f'/api/packs/{self.pack.id}/open/', {})[0], 200)
        self.assertEqual(self.call('POST', f'/api/packs/{self.pack.id}/printed/', {})[0], 200)
        token = self.passkey_token()
        for action in ('open', 'printed'):
            response = self.client.post(f'/api/packs/{self.pack.id}/{action}/', {'user': {'matricule': 'M001',
                                        'session': token}}, content_type='application/json')
            self.assertIn(response.status_code, (404, 405), action)
        self.assertEqual(self.client.get('/api/packs/', **LOCAL).status_code, 403)  # local sans session
