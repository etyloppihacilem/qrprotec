"""Web « bureau » : compte du stock des items comptes (Stock › Compter, counts/stock/ comme le telephone),
etiquettes de comptage du stock rendues par le poste (label-prints/desk/, kind count) et « Modifier en groupe » des
items : ranger une selection dans un rangement du stock (items/store/, garde desk_user). Voir
docs/technique/web-bureau.md."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from ..models import (
    ItemStatus, Items, ItemType, LabelPrint, LabelPrintKind, Lots, LotType, Operation, OperationKind, Role, Secouristes,
)
from .base import ApiTestCase
from . import test_desk_access
from .test_web_sessions import FakeDevice

DESK_PRINTS = '/api/label-prints/desk/'
STORE = '/api/items/store/'


class DeskStockCountTests(ApiTestCase):
    web = test_desk_access.DeskAccessTests.web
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
        self.sucres = ItemType.objects.create(type='sucres', name='Sucres', perissable=False, physical=False,
                                              counted=True, min_quantity=20, count_storage=self.armoire)
        self.items = self.create(self.compresses, self.today + timedelta(days=90), 4)

    def post(self, path: str, token: str | None, data: dict[str, Any], user: Secouristes | None = None
             ) -> tuple[int, Any]:
        """POST du bureau : identifiants dans le corps, comme deskApi (web/bureau/api.js)."""
        user = user or self.user
        body = dict(data)
        if token:
            body['user'] = {'matricule': user.matricule, 'session': token}
        return self.web('POST', path, data=body)

    # --- compte du stock ----------------------------------------------------------------------------------------

    def test_count_stock_from_the_desk(self) -> None:
        token = self.passkey_token()
        code, body = self.post('/api/counts/stock/', token, {'types': []})
        self.assertEqual(code, 200, body)
        self.assertEqual([(row['type'], row['count_storage'], row['count_storage_name']) for row in body],
                         [('sucres', self.armoire.id, 'Armoire 1')])
        code, body = self.post('/api/counts/stock/', token, {'counts': {'sucres': 35}})
        self.assertEqual((code, body[0]['stock_count']), (200, 35), body)
        operation = Operation.objects.filter(kind=OperationKind.STOCK_VERIF).latest('id')
        self.assertIn('35 × Sucres', operation.summary)

    # --- etiquettes de comptage du stock ------------------------------------------------------------------------

    def test_count_labels_printed_by_the_poste(self) -> None:
        token = self.passkey_token()
        code, body = self.post(DESK_PRINTS, token, {'kind': 'count', 'types': ['sucres']})
        self.assertEqual(code, 201, body)
        self.assertEqual((body['kind'], body['count']), ('count', 1))
        self.assertIn('comptage du stock : Sucres', body['what'])
        self.assertNotIn('types_data', body)
        code, printed = self.call('POST', f"/api/label-prints/{body['id']}/print/", {}, session=False)
        self.assertEqual(code, 200, printed)
        self.assertEqual([(row['type'], row['count_storage_name']) for row in printed['types_data']],
                         [('sucres', 'Armoire 1')])
        self.assertIn('/count?', printed['types_data'][0]['count_url'])
        # pas un item compte, type inconnu, rien : refuses
        for types in (['compre'], ['inconnu'], []):
            code, body = self.post(DESK_PRINTS, token, {'kind': 'count', 'types': types})
            self.assertIn(code, (400, 404), (types, body))
        self.assertEqual(LabelPrint.objects.filter(kind=LabelPrintKind.COUNT).count(), 1)

    def test_count_labels_refusals(self) -> None:
        data = {'kind': 'count', 'types': ['sucres']}
        self.assertEqual(self.post(DESK_PRINTS, self.card_pin_token(), data)[1]['desk'], 'passkey')
        self.assertEqual(self.post(DESK_PRINTS, self.passkey_token(shared=True), data)[1]['desk'], 'shared')
        self.user.role = Role.CHEF
        self.user.save()
        self.assertEqual(self.post(DESK_PRINTS, self.passkey_token(), data)[1]['desk'], 'role')
        self.assertFalse(LabelPrint.objects.exists())
        code, body = self.call('POST', DESK_PRINTS, data)  # poste : accorde
        self.assertEqual(code, 201, body)

    # --- ranger une selection dans un rangement -----------------------------------------------------------------

    def test_store_selection(self) -> None:
        token = self.passkey_token()
        iids = [item.iid for item in self.items]
        Items.objects.filter(iid=iids[3]).update(location=self.lot)  # dans un lot : reste ou il est
        code, body = self.post(STORE, token, {'items': iids, 'location': self.armoire.id})
        self.assertEqual(code, 200, body)
        self.assertEqual((body['count'], body['location']), (3, self.armoire.id))
        self.assertEqual(body['refused'], [{'iid': iids[3], 'reason': 'dans le lot Sac A'}])
        self.assertEqual(Items.objects.filter(location=self.armoire).count(), 3)
        self.assertEqual(Items.objects.get(iid=iids[3]).location_id, self.lot.id)
        operation = Operation.objects.latest('id')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))
        # de nouveau : deja ranges ici, rien ne bouge
        code, body = self.post(STORE, token, {'items': iids[:3], 'location': self.armoire.id})
        self.assertEqual(code, 400, body)
        # en vrac dans le stock
        code, body = self.post(STORE, token, {'items': iids[:2], 'location': ''})
        self.assertEqual((code, body['count'], body['location']), (200, 2, None), body)
        self.assertEqual(Items.objects.filter(location__isnull=True).count(), 2)
        # supprime : refuse ; un lot qui n'est pas un rangement : refuse
        Items.objects.filter(iid=iids[0]).update(status=ItemStatus.DELETED)
        code, body = self.post(STORE, token, {'items': [iids[0]], 'location': self.armoire.id})
        self.assertEqual(code, 400, body)
        code, body = self.post(STORE, token, {'items': [iids[1]], 'location': self.lot.id})
        self.assertEqual((code, body['error']), (400, "Sac A n'est pas un rangement du stock"))
        code, body = self.post(STORE, token, {'items': [], 'location': ''})
        self.assertEqual(code, 400)

    def test_store_refusals_and_poste(self) -> None:
        iids = [self.items[0].iid]
        data = {'items': iids, 'location': self.armoire.id}
        for token, reason in ((None, 'login'), (self.card_pin_token(), 'passkey'),
                              (self.passkey_token(shared=True), 'shared')):
            code, body = self.post(STORE, token, data)
            self.assertEqual((code, body.get('desk')), (403, reason), body)
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            code, body = self.post(STORE, self.passkey_token(), data)
            self.assertEqual((code, body.get('desk')), (403, 'role'), body)
        self.assertFalse(Items.objects.filter(location=self.armoire).exists())
        # poste : admin connecte, accorde ; personne de connecte, badge demande comme les autres routes
        code, body = self.call('POST', STORE, data, session=False)
        self.assertEqual((code, body['error']), (403, "Scannez votre badge pour continuer"))
        code, body = self.call('POST', STORE, data)
        self.assertEqual((code, body['count']), (200, 1), body)
