"""Items comptes (sucres, gobelets : compteur a la vérif, stock compte a la main) et sous-lots facultatifs a vérif
periodique (boite de piles : etiquette suffit entre deux ouvertures)."""

from __future__ import annotations

from typing import Any

from .base import *  # noqa: F401,F403
from .. import counted, tasks
from ..models import CountKind, CountMovement, StockOrder
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)


class CountedItemsTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        code, body = self.call('POST', '/api/item-types/', {'type': 'sucres', 'name': 'Sucres', 'physical': False,
                                                            'counted': True, 'min_quantity': 20})
        self.assertEqual(code, 201, body)
        self.assertTrue(body['counted'])
        self.sucres = ItemType.objects.get(type='sucres')
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=self.sucres, quantity=15)
        self.url = f'/api/lots/{self.lot.id}/'
        self.fresh = [item.iid for item in self.create(self.compresses, self.today + timedelta(days=90), 2)]

    def row(self, body: dict[str, Any]) -> dict[str, Any]:
        return next(row for row in body['requirements'] if row['type'] == 'sucres')

    def verif(self, count: int | None) -> dict[str, Any]:
        data: dict[str, Any] = {'items': self.fresh, 'user': 'M001', 'checked': {},
                                'counts': {} if count is None else {self.lot.id: {'sucres': count}}}
        code, report = self.call('POST', f'{self.url}verif/', data)
        self.assertEqual(code, 200, report)
        return report

    def test_count_at_verif(self) -> None:
        row = self.row(self.call('GET', self.url)[1])
        self.assertTrue(row['counted'] and row['check'])
        self.assertEqual((row['present'], row['last_count']), (0, None))  # jamais compte : 0 (mise en place)
        # compte sous le minimum : le lot est incomplet ; premier compte : les 9 sont pris dans le stock
        report = self.verif(9)
        self.assertFalse(report['complete'])
        self.assertEqual(Lots.objects.get(id=self.lot.id).counts, {'sucres': 9})
        self.assertEqual(self.row(report)['present'], 9)
        # pas compte : manque comme un item sans etiquette
        report = self.verif(None)
        self.assertEqual(self.row(report)['present'], 0)
        self.assertEqual(Lots.objects.get(id=self.lot.id).unchecked, ['sucres'])
        # recompte plein : pris dans le stock (reassort), puis consommation
        self.assertTrue(self.verif(15)['complete'])
        self.verif(11)
        kinds = list(CountMovement.objects.filter(lot=self.lot).values_list('kind', 'delta'))
        self.assertEqual(kinds, [(CountKind.REFILL, 9), (CountKind.REFILL, 6), (CountKind.USED, -4)])
        self.assertEqual(list(CountMovement.objects.filter(lot__isnull=True, kind=CountKind.REFILL)
                              .values_list('delta', flat=True)), [-9, -6])

    def test_partial_verif_needs_count(self) -> None:
        data = {'items': self.fresh, 'checked': {}, 'partial': True, 'counts': {self.lot.id: {'sucres': 3}}}
        self.assertFalse(self.call('POST', f'{self.url}verif/', data)[1]['lots'][0]['verified'])
        data['counts'] = {self.lot.id: {'sucres': 15}}
        self.assertTrue(self.call('POST', f'{self.url}verif/', data)[1]['complete'])

    def test_stock_count_estimate_and_task(self) -> None:
        titles = [row['title'] for row in tasks.todo()['tasks']]
        self.assertIn('Compter les Sucres', titles)  # jamais compte
        code, body = self.call('POST', '/api/counts/stock/', {'counts': {'sucres': 100}})
        self.assertEqual(code, 200, body)
        self.assertEqual(body[0]['stock_estimate'], 100)
        self.call('POST', '/api/counts/reception/', {'type': 'sucres', 'quantity': 50})
        self.verif(10)  # premier compte du lot (mise en place) : 10 pris dans le stock
        self.verif(15)  # 5 de plus
        self.assertEqual(counted.estimate(ItemType.objects.get(type='sucres')), 135)
        row = next(row for row in services.stock_status() if row['type'] == 'sucres')
        self.assertEqual((row['stock_fresh'], row['lots_fresh'], row['counted']), (135, 15, True))
        # compte a jour : plus de tache ce mois-ci, prochaine dans un mois (premiers comptes)
        self.assertNotIn('Compter les Sucres', [row['title'] for row in tasks.todo()['tasks']])
        check = next(check for check in counted.count_schedule() if check.item_type.type == 'sucres')
        self.assertEqual(check.interval, 30)
        # recompte : l'ecart avec le stock estime est journalise
        code, body = self.call('POST', '/api/counts/stock/', {'counts': {'sucres': 130}})
        self.assertEqual(CountMovement.objects.filter(kind=CountKind.COUNT).last().delta, -5)
        code, _ = self.call('POST', '/api/counts/stock/', {'counts': {'compre': 3}})
        self.assertEqual(code, 400)  # pas un item compte

    def test_web_stock_count_gestion_only(self) -> None:
        badge = {'matricule': 'M001', 'key': self.user.new_key}
        code, _ = self.call('POST', '/api/counts/stock/', {'user': badge, 'counts': {'sucres': 4}}, local=False)
        self.assertEqual(code, 403)
        self.user.role = 'gestion'
        self.user.save()
        code, body = self.call('POST', '/api/counts/stock/', {'user': badge, 'counts': {'sucres': 4}}, local=False)
        self.assertEqual((code, body[0]['stock_count']), (200, 4))
        code, body = self.call('POST', '/api/counts/stock/', {'user': badge, 'types': ['sucres']}, local=False)
        self.assertEqual((code, body[0]['stock_estimate']), (200, 4))  # lecture (defaut du compteur)

    def test_forecast_and_order(self) -> None:
        self.call('POST', '/api/counts/stock/', {'counts': {'sucres': 25}})
        CountMovement.objects.create(item_type=self.sucres, lot=None, kind=CountKind.REFILL, delta=-60, count=0,
                                     at=timezone.now() - timedelta(days=40))
        row = next(row for row in views.forecast.forecast()['types'] if row['type'] == 'sucres')
        self.assertTrue(row['counted'])
        self.assertEqual(row['stock_now'], 25)
        self.assertGreater(row['per_month'], 0)
        self.assertIsNotNone(row['order'])
        self.assertIn('size_why', row['order'])

    def test_supplier_order_and_checked_order(self) -> None:
        """Item compte (autopiqueurs, sucres) : se commande et se receptionne sans etiquette, le stock estime augmente
        et la ligne se remplit ; un item sans etiquette non compte n'a pas de stock : refuse."""
        self.call('POST', '/api/counts/stock/', {'counts': {'sucres': 10}})
        code, order = self.call('POST', '/api/purchases/orders/', {
            'supplier': 'Medisafe', 'number': 'C1', 'ordered': self.today.isoformat(), 'shipping': '0',
            'lines': [{'type': 'sucres', 'quantity': 100, 'unit_price': '0,02'}]})
        self.assertEqual(code, 201, order)
        line = order['lines'][0]
        self.assertTrue(line['counted'])
        code, body = self.call('POST', f"/api/purchases/orders/{order['id']}/receive/",
                               {'receptions': [{'line': line['id'], 'count': 60}]})
        self.assertEqual(code, 201, body)
        self.assertEqual((body['items'], body['counted']), ([], 60))
        self.assertEqual(counted.estimate(self.sucres), 70)
        self.assertEqual(body['order']['lines'][0]['received'], 60)
        self.assertEqual(body['order']['state'], 'partial')
        movement = CountMovement.objects.get(kind=CountKind.RECEPTION)
        self.assertEqual(movement.order_line_id, line['id'])
        # deja recu : ni annulable, ni sous la quantite recue
        code, body = self.call('POST', f"/api/purchases/orders/{order['id']}/cancel/")
        self.assertEqual(code, 400)
        code, body = self.call('POST', f"/api/purchases/orders/{order['id']}/receive/",
                               {'receptions': [{'line': line['id'], 'count': 40}]})
        self.assertEqual(body['order']['state'], 'received')
        self.assertIsNotNone(StockOrder.objects.get(pk=line['id']).delivered)
        # case « Commandé » : remplie par une reception hors commande
        code, _ = self.call('POST', '/api/orders/', {'type': 'sucres', 'quantity': 30})
        self.assertEqual(code, 201)
        self.assertEqual([row['received'] for row in tasks.todo()['orders_placed']], [0])
        self.call('POST', '/api/counts/reception/', {'type': 'sucres', 'quantity': 30})
        self.assertEqual(tasks.todo()['orders_placed'], [])
        # item sans etiquette non compte : pas de stock, rien a commander
        ItemType.objects.create(type='gobele', name='Gobelets', physical=False)
        code, body = self.call('POST', '/api/purchases/orders/', {
            'supplier': 'Medisafe', 'number': 'C2', 'ordered': self.today.isoformat(), 'shipping': '0',
            'lines': [{'type': 'gobele', 'quantity': 10}]})
        self.assertEqual(code, 400)
        self.assertIn('non compté', body['error'])

    def test_count_labels_grouped(self) -> None:
        self.call('POST', '/api/item-types/', {'type': 'gobele', 'name': 'Gobelets', 'physical': False,
                                               'counted': True})
        gobelets = ItemType.objects.get(type='gobele')
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=gobelets, quantity=5)
        code, body = self.call('GET', self.url)
        self.assertEqual(code, 200, body)
        labels = body['count_labels']
        self.assertEqual(len(labels), 1)  # meme emplacement : une seule etiquette pour les deux
        self.assertEqual(sorted(row['type'] for row in labels[0]['types']), ['gobele', 'sucres'])
        self.assertIn('/count?lot=', labels[0]['url'])
        self.assertTrue(labels[0]['url'].endswith(('t=sucres,gobele', 't=gobele,sucres')))
        self.assertIn('count?t=sucres', self.call('GET', '/api/item-types/sucres/')[1]['count_url'])

    def test_stock_count_label_in_storage(self) -> None:
        storage_type = LotType.objects.create(type='armoir', name='Armoire', storage=True)
        armoire = Lots(lot_type=storage_type, name='Armoire 2', created_by='test')
        armoire.save()
        code, body = self.call('PATCH', '/api/item-types/sucres/', {'count_storage': armoire.id})
        self.assertEqual((code, body['count_storage'], body['count_storage_name']), (200, armoire.id, 'Armoire 2'),
                         body)
        self.assertIn('&r=', body['count_url'])
        labels = self.call('GET', f'/api/lots/{armoire.id}/')[1]['count_labels']
        self.assertEqual([(label['stock'], label['types'][0]['type']) for label in labels], [(True, 'sucres')])
        self.assertEqual(labels[0]['url'], body['count_url'])
        code, _ = self.call('PATCH', '/api/item-types/sucres/', {'count_storage': self.lot.id})
        self.assertEqual(code, 400)  # pas un rangement du stock
        self.assertIn('Armoire 2', ' '.join(row['detail'] for row in tasks.todo()['tasks']
                                              if row['title'] == 'Compter les Sucres'))

    def test_debug_codes_count_labels(self) -> None:
        """Outil de debug des codes : les etiquettes de comptage d'un lot (une par emplacement) sont dans son contenu,
        comme des items ; celle du compte du stock dans son rangement."""
        models.ServerSettings.objects.update_or_create(pk=1, defaults={'lot_sandbox': True})  # debug des etiquettes active
        from .. import debug_codes
        gobelets = ItemType.objects.create(type='gobele', name='Gobelets', physical=False, counted=True)
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=gobelets, quantity=5)
        storage_type = LotType.objects.create(type='armoir', name='Armoire', storage=True)
        armoire = Lots(lot_type=storage_type, name='Armoire 2', created_by='test')
        armoire.save()
        self.sucres.count_storage = armoire
        self.sucres.save()
        lots = {row['id']: row for row in debug_codes.catalog()['lots']}
        counts = lots[self.lot.id]['counts']
        self.assertEqual(len(counts), 1)  # meme emplacement : une seule etiquette
        self.assertEqual(counts[0]['kind'], 'count')
        self.assertIn(counts[0]['question'], ('Combien de Sucres et de Gobelets ?', 'Combien de Gobelets et de Sucres ?'))
        self.assertEqual(counts[0]['required'], 20)
        self.assertEqual(counts[0]['code'], self.call('GET', self.url)[1]['count_labels'][0]['url'] + '&debug=1')
        stock = lots[armoire.id]['counts']
        self.assertEqual([(row['kind'], row['question']) for row in stock], [('stockcount', 'Combien de Sucres en stock ?')])
        self.assertEqual(debug_codes.count_question(['A', 'B', 'C'], False), 'Combien de A, de B et de C ?')

    def test_counted_only_without_label(self) -> None:
        code, _ = self.call('PATCH', '/api/item-types/compre/', {'counted': True})
        self.assertEqual(code, 200)
        self.assertFalse(ItemType.objects.get(type='compre').counted)  # a des etiquettes : pas compte


class PeriodicOptionalTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        vps_type = LotType.objects.create(type='vpsxxx', name='VPS')
        self.vps = Lots(lot_type=vps_type, name='VPS 1', created_by='test')
        self.vps.save()
        box_type = LotType.objects.create(type='piles0', name='Boîte de piles')
        LotRequirements.objects.create(lot_type=box_type, item_type=self.garrot, quantity=2)
        self.box = Lots(lot_type=box_type, name='Piles', created_by='test', parent=self.vps)
        self.box.save()
        code, body = self.call('PATCH', f'/api/lots/{self.box.id}/update/', {'optional': True,
                                                                               'optional_periodic': True})
        self.assertEqual(code, 200, body)
        self.assertTrue(body['optional_periodic'])
        self.items = [item.iid for item in self.create(self.garrot, None, 2)]
        Items.objects.filter(iid__in=self.items).update(location=self.box)

    def test_first_time_must_open_then_label_only(self) -> None:
        box = Lots.objects.get(id=self.box.id)
        self.assertTrue(services.periodic_due(box))  # jamais ouvert
        self.assertFalse(services.optional_lot(box))
        # verif du VPS sans ouvrir la boite : ses items manquent (elle etait a ouvrir)
        report = services.perform_verif(Lots.objects.get(id=self.vps.id), [], 'M001', labels=[self.vps.id])
        self.assertEqual(sorted(report['missing']), sorted(self.items))
        Items.objects.filter(iid__in=self.items).update(status=ItemStatus.ACTIVE, location=self.box)
        report = services.perform_verif(Lots.objects.get(id=self.vps.id), self.items, 'M001', labels=[self.vps.id])
        box = Lots.objects.get(id=self.box.id)
        self.assertIsNotNone(box.content_checked)
        self.assertGreater(box.optional_due, self.today)  # prochaine ouverture : 6 mois sans consommation
        self.assertTrue(services.periodic_label_only(box))
        checked = box.content_checked
        # entre deux echeances : sans son etiquette, laissee telle quelle
        before = box.last_verif
        services.perform_verif(Lots.objects.get(id=self.vps.id), [], 'M001', labels=[self.vps.id])
        box = Lots.objects.get(id=self.box.id)
        self.assertEqual(box.last_verif, before)
        self.assertEqual(Items.objects.filter(iid__in=self.items, status=ItemStatus.ACTIVE).count(), 2)
        # etiquette scannee de l'exterieur : verifiee sans l'ouvrir
        services.perform_verif(Lots.objects.get(id=self.vps.id), [], 'M001', labels=[self.vps.id, self.box.id])
        box = Lots.objects.get(id=self.box.id)
        self.assertGreater(box.last_verif, before)
        self.assertEqual(box.content_checked, checked)
        self.assertEqual(Items.objects.filter(iid__in=self.items, status=ItemStatus.ACTIVE).count(), 2)
        # echeance passee : de nouveau a ouvrir
        Lots.objects.filter(id=self.box.id).update(optional_due=self.today)
        self.assertFalse(services.optional_lot(Lots.objects.get(id=self.box.id)))
