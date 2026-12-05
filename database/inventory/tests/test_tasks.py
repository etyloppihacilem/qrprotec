"""Tests du back : taches du TECH (Gestion de la TECH) et bouton « Marquer ce lot comme utilisé »."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .base import *  # noqa: F401,F403
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)

if TYPE_CHECKING:
    from inventory.models import Items, Lots, Secouristes


class TasksTests(ApiTestCase):
    """Liste de taches de la gestion (Gestion de la TECH) et bouton « Marquer ce lot comme utilisé »."""

    def badge(self, user: Secouristes) -> dict[str, str]:
        return {'matricule': user.matricule, 'key': user.new_key}

    def fill_lot(self) -> list[Items]:
        items = self.create(self.compresses, self.today + timedelta(days=200), 2)
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in items], 'user': 'M001'})
        return items

    def categories(self, body: dict[str, Any]) -> list[str]:
        # les types sous le minimum donnent aussi des commandes : hors de ces tests
        return [row['category'] for row in body['tasks'] if row['category'] != 'orders']

    def test_priorities(self) -> None:
        # lot jamais verifie : invalide ; signalement : en tete
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(code, 200)
        self.assertEqual(self.categories(body), ['invalid'])
        self.assertEqual(body['tasks'][0]['lot'], self.lot.id)
        self.assertIn('jamais vérifié', body['tasks'][0]['detail'])
        code, _ = self.call('POST', '/api/reports/', {'lot': self.lot.id, 'comment': 'fermeture cassée', 'usable': True})
        self.assertEqual(code, 201)
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(self.categories(body), ['reports', 'invalid'])
        self.assertEqual([row['key'] for row in body['categories']][:4], ['reports', 'seal', 'invalid', 'recommended'])
        self.assertEqual(body['categories'][0]['count'], 1)

    def test_invalid_lot_replace_cases(self) -> None:
        # le cas exact de chaque item a remplacer, par type, plutot que « périmé, inutilisable ou désactivé »
        items = self.fill_lot()
        items += self.create(self.compresses, self.today - timedelta(days=1), 1)
        Items.objects.filter(iid=items[2].iid).update(location=self.lot)
        Items.objects.filter(iid=items[0].iid).update(disabled=True, disabled_reason='test')
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(code, 200)
        invalid = [row for row in body['tasks'] if row['category'] == 'invalid']
        self.assertEqual(len(invalid), 1)
        detail = invalid[0]['detail']
        self.assertIn('à remplacer : 1 périmé (Compresses), 1 désactivé (Compresses)', detail)
        self.assertNotIn('inutilisable ou désactivé', detail)
        # l'item a remplacer n'est pas compte une 2e fois dans « manque »
        self.assertNotIn('manque', detail, detail)
        Items.objects.filter(iid=items[1].iid).update(disabled=True, disabled_reason='test')
        code, body = self.call('GET', '/api/tasks/')
        detail = [row for row in body['tasks'] if row['category'] == 'invalid'][0]['detail']
        self.assertIn('1 périmé (Compresses), 2 désactivés (2 × Compresses)', detail)

    def test_mark_used_and_stock_verif(self) -> None:
        self.fill_lot()
        code, body = self.call('GET', '/api/tasks/')
        self.assertNotIn('recommended', self.categories(body))
        # tout secouriste, depuis le web, sans la cle du lot
        code, lot = self.call('POST', f'/api/lots/{self.lot.id}/used/', {'user': self.badge(self.user)}, local=False)
        self.assertEqual(code, 200)
        self.assertEqual(lot['state']['code'], 'used')
        self.assertEqual(lot['state']['kind'], 'warn')
        code, _ = self.call('POST', f'/api/lots/{self.lot.id}/used/', {}, local=False)
        self.assertEqual(code, 403)
        code, body = self.call('GET', '/api/tasks/')
        recommended = [row for row in body['tasks'] if row['category'] == 'recommended']
        self.assertEqual(len(recommended), 1)
        self.assertIn('marqué utilisé', recommended[0]['detail'])
        # une verif complete leve la recommandation
        iids = list(Items.objects.filter(location=self.lot).values_list('iid', flat=True))
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': iids, 'user': 'M001'})
        code, lot = self.call('GET', f'/api/lots/{self.lot.id}/', local=False)
        self.assertEqual(lot['state']['code'], 'verified')
        self.assertIsNone(lot['marked_used'])
        # sorties du stock : plus de vérif du stock au nombre de sorties, seulement a son delai (test_stock_rhythm)
        out = self.create(self.garrot, None, 4)
        code, _ = self.call('POST', '/api/items/out/', {'items': [out[0].iid, out[1].iid], 'user': 'M001'})
        self.assertEqual(code, 200)
        code, body = self.call('GET', '/api/tasks/')
        self.assertNotIn('stock_verif', self.categories(body))

    def test_unsorted_last_priority(self) -> None:
        """Items du stock sans rangement : a ranger, en toute derniere priorite, seulement s'il y a des rangements."""
        self.create(self.compresses, self.today + timedelta(days=200), 2)
        code, body = self.call('GET', '/api/tasks/')
        self.assertNotIn('unsorted', self.categories(body))  # pas de rangement : stock en vrac
        storage_type = LotType.objects.create(type='armoir', name='Armoire', storage=True)
        Lots(lot_type=storage_type, name='Armoire', created_by='test', parent=Lots.stock()).save()
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(body['categories'][-1]['key'], 'unsorted')
        self.assertEqual(self.categories(body)[-1], 'unsorted')
        row = body['tasks'][-1]
        self.assertEqual((row['level'], row['link']), ('info', 'inventory'))
        self.assertIn('2 × Compresses', row['detail'])

    def test_mark_used_sealed_refused(self) -> None:
        self.fill_lot()
        code, _ = self.call('POST', f'/api/lots/{self.lot.id}/seal/', {'user': 'M001'})
        self.assertEqual(code, 200)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/used/', {'user': self.badge(self.user)}, local=False)
        self.assertEqual(code, 400)
        self.assertIn("étiquette d'ouverture", body['error'])

    def test_upcoming_expiries_not_tasks(self) -> None:
        # lot valide dont des items periment dans les 30 jours : pas une tache, seulement un evenement a venir
        items = (self.create(self.compresses, self.today + timedelta(days=20), 1)
                 + self.create(self.compresses, self.today + timedelta(days=1), 1))
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in items], 'user': 'M001'})
        self.create(self.compresses, self.today + timedelta(days=5), 2)  # stock
        self.create(self.compresses, self.today + timedelta(days=40), 1)  # au-dela de 30 jours
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(code, 200)
        self.assertFalse([row for row in body['tasks'] if 'Péremption' in row['title']])
        self.assertEqual(body['count'], len(body['tasks']))
        self.assertNotIn('upcoming', body)
        code, body = self.call('GET', '/api/events/?days=30')
        self.assertEqual(code, 200)
        # plus une carte par peremption : regroupees par mois a la fin, repliees
        self.assertFalse([row for row in body['events'] if row['kind'] == 'expiry'])
        upcoming = [row for group in body['groups'] if group['kind'] == 'expiry' for row in group['rows']]
        self.assertEqual(sorted((row['days'], row['level'], row['text']) for row in upcoming),
                         [(1, 'warn', '1 × Compresses'), (5, 'soon', '2 × Compresses'), (20, 'info', '1 × Compresses')])
        self.assertEqual(sum(group['count'] for group in body['groups'] if group['kind'] == 'expiry'), 4)
        self.assertEqual({row['key']: row['count'] for row in body['kinds']}['expiry'], 4)
        # ordre chronologique dans le mois (ce qui perime en premier en tete), le lot avant le stock a date egale
        for group in body['groups']:
            self.assertTrue(group['title'].startswith('Péremptions d'))
            keys = [(row['date'], row['lot'] is None) for row in group['rows']]
            self.assertEqual(keys, sorted(keys))
        stock = next(row for row in upcoming if row['lot'] is None)
        self.assertEqual((stock['section'], stock['link']), ('Stock', 'stock'))
        # horizon plus long : la peremption a 40 jours apparait
        code, body = self.call('GET', '/api/events/?days=90')
        self.assertIn(40, [row['days'] for group in body['groups'] for row in group['rows']])
        # web : badge gestion/admin, refuse a un secouriste
        code, _ = self.call('POST', '/api/events/summary/', {'user': self.badge(self.user)}, local=False)
        self.assertEqual(code, 403)

    def test_order_placed(self) -> None:
        orders = lambda body: [row for row in body['tasks'] if row['category'] == 'orders']
        code, body = self.call('GET', '/api/tasks/')
        suggestion = next(row for row in orders(body) if row['type'] == 'compre')
        quantity = suggestion['quantity']
        self.assertGreaterEqual(quantity, 10)
        # secouriste : refuse
        code, _ = self.call('POST', '/api/orders/', {'user': self.badge(self.user), 'type': 'compre',
                                                     'quantity': quantity}, local=False)
        self.assertEqual(code, 403)
        code, body = self.call('POST', '/api/orders/', {'type': 'compre', 'quantity': quantity})
        self.assertEqual(code, 201)
        self.assertFalse([row for row in orders(body) if row.get('type') == 'compre'])
        count = body['count']
        self.assertEqual([(row['type'], row['quantity'], row['received']) for row in body['orders_placed']],
                         [('compre', quantity, 0)])
        # livraison partielle puis complete : la commande se clot toute seule
        self.create(self.compresses, self.today + timedelta(days=300), quantity - 1)
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(body['orders_placed'][0]['received'], quantity - 1)
        self.assertEqual(body['count'], count)
        self.create(self.compresses, self.today + timedelta(days=300), 1)
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(body['orders_placed'], [])
        self.assertIsNotNone(models.StockOrder.objects.get().delivered)

    def test_order_cancel_and_late(self) -> None:
        code, body = self.call('POST', '/api/orders/', {'type': 'compre', 'quantity': 20})
        order = body['orders_placed'][0]['id']
        # pas livree au bout de 30 jours : de nouveau une tache
        models.StockOrder.objects.filter(pk=order).update(placed=timezone.now() - timedelta(days=31))
        code, body = self.call('GET', '/api/tasks/')
        late = [row for row in body['tasks'] if row.get('order') == order]
        self.assertEqual(len(late), 1)
        self.assertIn('pas livrée', late[0]['title'])
        self.assertTrue(body['orders_placed'][0]['late'])
        # decochee : la suggestion revient
        code, body = self.call('POST', f'/api/orders/{order}/cancel/', {})
        self.assertEqual(code, 200)
        self.assertEqual(body['orders_placed'], [])
        self.assertTrue([row for row in body['tasks'] if row.get('type') == 'compre' and 'quantity' in row])

    def test_web_access(self) -> None:
        code, _ = self.call('POST', '/api/tasks/summary/', {'user': self.badge(self.user)}, local=False)
        self.assertEqual(code, 403)
        self.user.role = 'gestion'
        self.user.save()
        code, body = self.call('POST', '/api/tasks/summary/', {'user': self.badge(self.user)}, local=False)
        self.assertEqual(code, 200)
        self.assertEqual(body['count'], len(body['tasks']))
