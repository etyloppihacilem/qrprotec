"""Web « bureau », écran Commandes (total_web, prompt 10) : commandes fournisseurs ouvertes au web par desk_user
(fournisseurs, commandes : nouvelle, corriger, annuler, clore, rouvrir, réception d'une commande, suggestions,
statistiques). Une case « Commandé » cochée sur le téléphone se complète au bureau. Gestion et admin connectés par
passkey seulement ; le poste ne change pas. Voir docs/technique/web-bureau.md."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from ..models import FrontKey, Items, Operation, OperationKind, Role, StockOrder, SupplierOrder
from .base import LOCAL, ApiTestCase
from . import test_desk_access, test_desk_items
from .test_web_sessions import FakeDevice

DESK = '/api/label-prints/desk/'


class DeskPurchasesTests(ApiTestCase):
    # aides de DeskAccessTests et DeskItemsTests (lues par leur module : leurs tests ne tournent pas deux fois)
    web = test_desk_items.DeskItemsTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        code, body = self.call('POST', '/api/purchases/orders/', self.order_data('P1'))  # saisie au poste
        self.assertEqual(code, 201, body)
        self.order = body

    def order_data(self, number: str, **extra: Any) -> dict[str, Any]:
        return {'supplier': 'Medisafe', 'number': number, 'ordered': self.today.isoformat(), 'shipping': '8,50',
                'lines': [{'type': 'compre', 'quantity': 20, 'unit_price': '0,12'},
                          {'type': 'garrot', 'quantity': 2, 'unit_price': 9}], **extra}

    def routes(self) -> list[tuple[str, str, dict[str, Any] | None]]:
        """Routes ouvertes par cette PR, avec une requete qui passe (gestion). Annuler, clore et recevoir sont essayes
        a part (ils changent la commande)."""
        order = self.order['id']
        return [
            ('GET', '/api/purchases/suppliers/', None),
            ('GET', '/api/purchases/orders/', None),
            ('GET', '/api/purchases/orders/?open=1', None),
            ('GET', f'/api/purchases/orders/{order}/', None),
            ('GET', '/api/purchases/suggestions/', None),
            ('GET', '/api/purchases/stats/', None),
            ('POST', '/api/purchases/orders/', self.order_data('W1')),
            ('POST', f'/api/purchases/orders/{order}/', {**self.order_data('P1'), 'note': 'promo'}),
            ('POST', f'/api/purchases/orders/{order}/close/', {}),
            ('POST', f'/api/purchases/orders/{order}/close/', {'reopen': True}),
        ]

    def writes(self) -> list[tuple[str, dict[str, Any]]]:
        """Toutes les ecritures (refus : rien ne doit changer)."""
        order = self.order['id']
        line = self.order['lines'][1]['id']
        return [
            ('/api/purchases/orders/', self.order_data('W2')),
            (f'/api/purchases/orders/{order}/', {**self.order_data('P1'), 'note': 'x'}),
            (f'/api/purchases/orders/{order}/cancel/', {}),
            (f'/api/purchases/orders/{order}/close/', {}),
            (f'/api/purchases/orders/{order}/receive/', {'receptions': [{'line': line, 'count': 2}]}),
        ]

    # --- accord -----------------------------------------------------------------------------------------------

    def test_gestion_with_passkey(self) -> None:
        token = self.passkey_token()
        for method, path, data in self.routes():
            code, body = self.web(method, path, token, data)
            self.assertIn(code, (200, 201), (path, body))
        # nouvelle commande du bureau : journal au nom de la personne, « Web : passkey »
        created = SupplierOrder.objects.get(number='W1')
        self.assertEqual(created.created_by, 'M:M001')
        operation = Operation.objects.filter(kind=OperationKind.ORDER).latest('id')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))
        self.assertEqual(SupplierOrder.objects.get(pk=self.order['id']).note, 'promo')

    def test_checked_on_phone_completed_on_desk_then_received(self) -> None:
        """Cocher « Commandé » sur le téléphone, compléter la commande au bureau, la recevoir et envoyer les
        étiquettes au poste."""
        phone = {'matricule': self.user.matricule, 'session': self.card_pin_token()}  # telephone : carte + PIN
        code, body = self.call('POST', '/api/orders/', {'user': phone, 'type': 'compre', 'quantity': 30}, local=False)
        self.assertEqual(code, 201, body)
        checked = next(row['id'] for row in body['orders_placed'] if row['incomplete'])
        task = next(row for row in body['tasks'] if row['link'] == 'complete_order')
        self.assertEqual(task['desk'], f'commandes/completer/{checked}')
        token = self.passkey_token()
        # cases a completer lues par le bureau (taches du TECH, route du telephone)
        code, body = self.web('POST', '/api/tasks/summary/', token, {})
        self.assertEqual(code, 200, body)
        self.assertEqual([row['id'] for row in body['orders_placed'] if row['incomplete']], [checked])
        # au bureau : fournisseur, quantite reellement commandee et prix
        data = {'supplier': 'Pharma+', 'number': 'B7', 'ordered': self.today.isoformat(), 'shipping': '0',
                'lines': [{'type': 'compre', 'quantity': 40, 'unit_price': '0,10', 'checked': checked}]}
        code, order = self.web('POST', '/api/purchases/orders/', token, data)
        self.assertEqual(code, 201, order)
        line = StockOrder.objects.get(pk=checked)
        self.assertEqual((line.supplier_order_id, line.quantity), (order['id'], 40))
        code, body = self.call('GET', '/api/tasks/')
        self.assertFalse([row for row in body['tasks'] if row['link'] == 'complete_order'])
        # reception : 30 maintenant (deux dates), le reste attendu
        soon = (self.today + timedelta(days=200)).isoformat()
        later = (self.today + timedelta(days=400)).isoformat()
        code, body = self.web('POST', f"/api/purchases/orders/{order['id']}/receive/", token, {'receptions': [
            {'line': checked, 'count': 20, 'peremption': soon}, {'line': checked, 'count': 10, 'peremption': later}]})
        self.assertEqual(code, 201, body)
        self.assertEqual((len(body['items']), len(body['receptions'])), (30, 2))
        self.assertEqual(body['order']['state'], 'partial')
        self.assertEqual(Items.objects.filter(order_line_id=checked).count(), 30)
        operation = Operation.objects.filter(kind=OperationKind.RECEPTION).latest('id')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))
        # etiquettes de chaque reception au poste (numerotees 1/N par reception)
        for reception in body['receptions']:
            iids = [item['iid'] for item in reception['items']]
            code, sent = self.web('POST', DESK, token, {'kind': 'received', 'items': iids})
            self.assertEqual((code, sent['count']), (201, len(iids)), sent)
        # le reste ne viendra pas : clore
        code, body = self.web('POST', f"/api/purchases/orders/{order['id']}/close/", token, {})
        self.assertEqual((code, body['state']), (200, 'closed'), body)

    def test_cancel_and_sealed_reception(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', f"/api/purchases/orders/{self.order['id']}/cancel/", token, {})
        self.assertEqual((code, body['state']), (200, 'cancelled'), body)
        code, order = self.web('POST', '/api/purchases/orders/', token, self.order_data('S1'))
        self.assertEqual(code, 201, order)
        line = order['lines'][1]['id']  # 2 garrots, en un paquet ferme
        code, body = self.web('POST', f"/api/purchases/orders/{order['id']}/receive/", token, {'receptions': [
            {'line': line, 'count': 2, 'sealed_pack': True, 'packs': 1}]})
        self.assertEqual(code, 201, body)
        self.assertEqual(len(body['sealed_packs']), 1)
        code, sent = self.web('POST', DESK, token, {'kind': 'packs', 'packs': [body['sealed_packs'][0]['id']]})
        self.assertEqual(code, 201, sent)

    # --- refus ------------------------------------------------------------------------------------------------

    def test_refusals(self) -> None:
        card_pin = self.card_pin_token()
        shared = self.passkey_token(shared=True)
        orders, items = SupplierOrder.objects.count(), Items.objects.count()
        for token, reason in ((None, 'login'), (card_pin, 'passkey'), (shared, 'shared')):
            for method, path, data in self.routes():
                code, body = self.web(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, reason), (path, reason, body))
            for path, data in self.writes():
                code, body = self.web('POST', path, token, data)
                self.assertEqual((code, body.get('desk')), (403, reason), (path, reason, body))
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            token = self.passkey_token()
            for method, path, data in self.routes():
                code, body = self.web(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, 'role'), (role, path, body))
            for path, data in self.writes():
                code, body = self.web('POST', path, token, data)
                self.assertEqual((code, body.get('desk')), (403, 'role'), (role, path, body))
        self.assertEqual((SupplierOrder.objects.count(), Items.objects.count()), (orders, items))
        order = SupplierOrder.objects.get(pk=self.order['id'])
        self.assertEqual((order.closed, order.cancelled, order.note), (None, None, ''))

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        for method, path, data in self.routes():
            code, body = self.call(method, path, data)  # admin connecte au poste
            self.assertIn(code, (200, 201), (path, body))
        code, order = self.call('GET', f"/api/purchases/orders/{self.order['id']}/")
        code, body = self.call('POST', f"/api/purchases/orders/{self.order['id']}/receive/",
                               {'receptions': [{'line': order['lines'][1]['id'], 'count': 2}]})
        self.assertEqual(code, 201, body)
        # personne de connecte : badge demande, comme avant
        for method, path, data in self.routes():
            code, body = self.call(method, path, data, session=False)
            self.assertEqual((code, body['error']), (403, 'Scannez votre badge pour continuer'), path)
            self.assertNotIn('desk', body)
        # poste distant (cle de front) : idem
        _, key = FrontKey.create('bureau-tech')
        remote = {'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1', 'HTTP_X_QRPROTEC_KEY': key,
                  'HTTP_X_QRPROTEC_SESSION': self.operator_session}
        self.assertEqual(self.client.get('/api/purchases/orders/', **remote).status_code, 200)
        self.assertEqual(self.client.get('/api/purchases/orders/', **LOCAL).status_code, 403)  # local sans session
