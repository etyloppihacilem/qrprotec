"""Tests du back : taches du TECH (Gestion de la TECH) et bouton « Marquer ce lot comme utilisé »."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .base import *  # noqa: F401,F403
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)
from inventory import tasks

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
        self.assertIn('jamais été vérifié', body['tasks'][0]['detail'])
        code, _ = self.call('POST', '/api/reports/', {'lot': self.lot.id, 'comment': 'fermeture cassée', 'usable': True})
        self.assertEqual(code, 201)
        code, body = self.call('GET', '/api/tasks/')
        self.assertEqual(self.categories(body), ['reports', 'invalid'])
        self.assertEqual([row['key'] for row in body['categories']][:5], ['debug', 'reports', 'seal', 'invalid', 'recommended'])
        self.assertEqual(body['categories'][1]['count'], 1)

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
        self.assertIn('À remplacer : 1 périmé (Compresses), 1 désactivé (Compresses)', detail)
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
        self.assertIn('Marqué utilisé', recommended[0]['detail'])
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

    def test_sub_lot_verifs_grouped(self) -> None:
        # le VPS est à vérifier : une seule tache pour le lot global, pas une par sous-lot (Hippolyte, 2026-12-06)
        vps = Lots(lot_type=LotType.objects.create(type='vps', name='VPS'), name='VPS 1', created_by='test')
        vps.save()
        subs = []
        for name in ('Sac 1', 'Sac 2'):
            sub = Lots(lot_type=self.lot_type, name=name, created_by='test', parent=vps)
            sub.save()
            items = self.create(self.compresses, self.today + timedelta(days=200), 2)
            self.call('POST', f'/api/lots/{sub.id}/verif/', {'items': [item.iid for item in items], 'user': 'M001'})
            subs.append((sub, items))
        code, _ = self.call('POST', f'/api/lots/{vps.id}/used/', {'user': self.badge(self.user)}, local=False)
        self.assertEqual(code, 200)
        code, body = self.call('GET', '/api/tasks/')
        recommended = [row for row in body['tasks'] if row['category'] == 'recommended']
        self.assertEqual([row['title'] for row in recommended], ['Faire la vérif de VPS 1'])
        self.assertEqual(recommended[0]['lot'], vps.id)
        self.assertIn('Sac 1 : marqué utilisé', recommended[0]['detail'])
        self.assertIn('Sac 2 : marqué utilisé', recommended[0]['detail'])
        # un seul sous-lot encore a verifier : sa tache a lui, comme avant
        sub, items = subs[0]
        self.call('POST', f'/api/lots/{sub.id}/verif/', {'items': [item.iid for item in items], 'user': 'M001'})
        code, body = self.call('GET', '/api/tasks/')
        recommended = [row for row in body['tasks'] if row['category'] == 'recommended']
        self.assertEqual([row['title'] for row in recommended], ['Faire la vérif de VPS 1 › Sac 2'])
        self.assertEqual(recommended[0]['lot'], subs[1][0].id)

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
        # la suggestion part ; a la place, la tache de completer la commande au poste (fournisseur, prix)
        self.assertEqual([row['link'] for row in orders(body) if row.get('type') == 'compre'], ['complete_order'])
        count = body['count']
        self.assertEqual([(row['type'], row['quantity'], row['received'], row['incomplete'])
                          for row in body['orders_placed']], [('compre', quantity, 0, True)])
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
        late = [row for row in body['tasks'] if row.get('order') == order and row['link'] != 'complete_order']
        self.assertEqual(len(late), 1)
        self.assertIn('Relancer la commande', late[0]['title'])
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

    def test_lot_sandbox_task(self) -> None:
        """Bac a sable des lots (outil de debug) : coupe par defaut ; active au poste (regles du serveur, journal), tache
        rouge en tete « à ne pas mettre en production », que le web desactive seulement (journal), vérifs marquees."""
        self.assertFalse(models.ServerSettings.get().lot_sandbox)
        self.assertNotIn('debug', [row['category'] for row in tasks.todo()['tasks']])
        code, body = self.call('PATCH', '/api/server-settings/', {'lot_sandbox': True})
        self.assertEqual((code, body['lot_sandbox']), (200, True))
        self.assertTrue(self.call('GET', '/api/health/', local=False)[1]['lot_sandbox'])
        self.assertTrue(models.Operation.objects.filter(summary__contains='bac à sable des lots (outil de debug du web) '
                                                                          'activé').exists())
        row = tasks.todo()['tasks'][0]
        self.assertEqual((row['category'], row['level'], row['link']), ('debug', 'bad', 'lot_sandbox'))
        self.assertIn('pas mettre en production', row['subtitle'])
        verif = models.Verifs.objects.create(lot=self.lot, by='test')
        self.assertTrue(verif.sandbox)
        # web : desactivation par la gestion, jamais de reactivation par ce chemin
        code, _ = self.call('POST', '/api/debug/lot-sandbox/off/', {}, local=False)
        self.assertEqual(code, 403)
        self.user.role = 'gestion'
        self.user.save()
        code, body = self.call('POST', '/api/debug/lot-sandbox/off/', {'user': self.badge(self.user)}, local=False)
        self.assertEqual(code, 200)
        self.assertFalse(models.ServerSettings.get().lot_sandbox)
        self.assertNotIn('debug', [row['category'] for row in body['tasks']['tasks']])
        self.assertTrue(models.Operation.objects.filter(summary__contains='bac à sable des lots (outil de debug du web) '
                                                                          'désactivé').exists())
        self.assertFalse(models.Verifs.objects.create(lot=self.lot, by='test').sandbox)
        verif.refresh_from_db()
        self.assertTrue(verif.sandbox)  # garde le reglage du moment

    def test_todos(self) -> None:
        # rappels du TECH ajoutes a la main (contrôle des extincteurs), web : sans date = tache, date = évènement
        self.user.role = 'gestion'
        self.user.save()
        user = self.badge(self.user)
        code, body = self.call('POST', '/api/todos/', {'user': user, 'title': ''}, local=False)
        self.assertEqual(code, 400)
        code, body = self.call('POST', '/api/todos/', {'user': user, 'title': 'Racheter du scotch'}, local=False)
        self.assertEqual(code, 200)
        manual = [row for row in body['tasks']['tasks'] if row['category'] == 'manual']
        self.assertEqual([row['title'] for row in manual], ['Racheter du scotch'])
        self.assertEqual(manual[0]['link'], 'todo')
        far = (self.today + timedelta(days=60)).isoformat()
        code, body = self.call('POST', '/api/todos/', {'user': user, 'title': 'Contrôle des extincteurs', 'due': far,
                                                      'every_months': 12, 'detail': 'Appeler la société'}, local=False)
        self.assertEqual(code, 200)
        titles = [row['title'] for row in body['tasks']['tasks'] if row['category'] == 'manual']
        self.assertNotIn('Contrôle des extincteurs', titles)  # dans 60 jours : pas encore une tache
        events = tasks.events(days=90)['events']
        event = next(row for row in events if row['kind'] == 'todo')
        self.assertEqual(event['title'], 'Contrôle des extincteurs')
        self.assertEqual(event['detail'], 'Appeler la société. À refaire tous les ans.')  # précision séparée
        todo = models.TechTodo.objects.get(title='Contrôle des extincteurs')
        models.TechTodo.objects.filter(pk=todo.pk).update(due=self.today - timedelta(days=2))
        row = next(row for row in tasks.todo()['tasks'] if row['title'] == 'Contrôle des extincteurs')
        self.assertEqual(row['level'], 'warn')
        self.assertIn('En retard de 2 jours', row['detail'])
        # « Fait » : revient l'an prochain
        code, body = self.call('POST', f'/api/todos/{todo.pk}/done/', {'user': user}, local=False)
        self.assertEqual(code, 200)
        todo.refresh_from_db()
        self.assertIsNone(todo.done)
        self.assertEqual(todo.due, models.add_months(self.today - timedelta(days=2), 12))
        # une seule fois : clos ; supprime
        once = models.TechTodo.objects.get(title='Racheter du scotch')
        self.call('POST', f'/api/todos/{once.pk}/done/', {'user': user}, local=False)
        once.refresh_from_db()
        self.assertIsNotNone(once.done)
        code, body = self.call('POST', f'/api/todos/{todo.pk}/delete/', {'user': user}, local=False)
        self.assertEqual(code, 200)
        self.assertEqual(body['todos'], [])
        self.assertEqual(self.call('POST', '/api/todos/', {'user': {'matricule': 'x', 'key': 'y'}, 'title': 'a'},
                                   local=False)[0], 403)
