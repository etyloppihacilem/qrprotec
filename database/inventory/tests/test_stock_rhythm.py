"""Rythme des verifs du stock d'apres ses sorties (storage_checks) et minimums en stock recommandes (min_advice)."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.utils import timezone

from inventory import min_advice, storage_checks, tasks
from inventory.models import (
    ItemMovement, Items, ItemType, LotRequirements, Lots, LotType, MovementKind, Operation, Verifs,
)

from .base import ApiTestCase, setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)


class StorageRhythmTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        storage_type = LotType.objects.create(type='armoir', name='Armoire', storage=True)
        self.shelf = Lots(lot_type=storage_type, name='Armoire 1', created_by='test')
        self.shelf.save()
        Lots.objects.filter(pk=self.shelf.pk).update(created=timezone.now() - timedelta(days=400))
        self.shelf.refresh_from_db()

    def stock(self, count: int) -> list[Items]:
        items = self.create(self.garrot, None, count)
        Items.objects.filter(iid__in=[item.iid for item in items]).update(location=self.shelf)
        return items

    def out(self, items: list[Items], days_ago: int) -> None:
        for item in items:
            ItemMovement.objects.create(item=item, item_type=self.garrot, kind=MovementKind.MOVE, from_lot=self.shelf,
                                        to_lot=self.lot, at=timezone.now() - timedelta(days=days_ago))

    def check(self) -> storage_checks.PlaceCheck:
        return next(row for row in storage_checks.schedule() if row.lot and row.lot.id == self.shelf.id)

    def test_interval_bounds(self) -> None:
        self.assertEqual(storage_checks.interval_days(100, 0), storage_checks.MAX_DAYS)
        self.assertEqual(storage_checks.interval_days(100, 100), storage_checks.MIN_DAYS)
        self.assertEqual(storage_checks.interval_days(120, 0.5), 60)  # un quart (30) sort en 60 jours

    def test_quiet_storage_every_six_months(self) -> None:
        Verifs.objects.create(lot=None, by='M:M001', datetime=timezone.now() - timedelta(days=100))
        self.stock(40)
        check = self.check()
        self.assertEqual(check.interval, storage_checks.MAX_DAYS)
        self.assertIn('deux fois par an', check.why())
        self.assertNotIn('Vérifier le rangement Armoire 1', [row['title'] for row in tasks.todo()['tasks']])
        events = tasks.events(days=120)['events']
        self.assertIn('Vérifier le rangement Armoire 1', [row['title'] for row in events if row['kind'] == 'storage_verif'])

    def test_busy_storage_checked_sooner(self) -> None:
        Verifs.objects.create(lot=None, by='M:M001', datetime=timezone.now() - timedelta(days=45))
        Verifs.objects.create(lot=self.lot, by='M:M001', datetime=timezone.now() - timedelta(days=180))
        items = self.stock(60)
        self.out(items[:30], 20)  # 30 sorties en 180 jours d'historique : 1 quart (7,5 restants...) vite
        check = self.check()
        self.assertLess(check.interval, storage_checks.MAX_DAYS)
        self.assertGreaterEqual(check.interval, storage_checks.MIN_DAYS)
        self.assertIn('items sortis par mois', check.why())
        # derniere verif du stock il y a 45 jours, delai d'environ 1 mois et demi depasse ou non selon l'historique
        late = check.due <= timezone.localdate()
        titles = [row['title'] for row in tasks.todo()['tasks'] if row['category'] == 'stock_verif']
        self.assertEqual('Vérifier le rangement Armoire 1' in titles, late)

    def test_never_verified_counts_from_creation(self) -> None:
        self.stock(10)
        check = self.check()
        self.assertIsNone(check.last)
        self.assertLess(check.due, timezone.localdate())  # cree il y a 400 jours
        row = next(row for row in tasks.todo()['tasks'] if row['title'] == 'Vérifier le rangement Armoire 1')
        self.assertEqual(row['level'], 'warn')  # plus d'un mois de retard
        self.assertIn('Jamais vérifié', row['detail'])

    def test_stock_itself_never_verified_with_storages(self) -> None:
        """Le Stock n'a pas d'etiquette : avec des rangements, plus de « Vérifier le stock » ; ce qui y est pose hors
        rangement est a ranger, et un Stock vide dont il est sorti des items est l'etat normal (Hippolyte, 2026-12-05)."""
        loose = self.create(self.garrot, None, 6)
        for item in loose[:4]:
            ItemMovement.objects.create(item=item, item_type=self.garrot, kind=MovementKind.MOVE, from_lot=None,
                                        to_lot=self.lot, at=timezone.now() - timedelta(days=40))
        self.assertNotIn(None, [row.lot for row in storage_checks.schedule()])
        todo = tasks.todo()['tasks']
        self.assertNotIn('Vérifier le stock sans rangement', [row['title'] for row in todo])
        unsorted = [row for row in todo if row['category'] == 'unsorted']
        self.assertEqual(len(unsorted), 1)
        self.assertEqual(unsorted[0]['title'], 'Ranger 6 items posés dans le stock hors rangement')
        self.assertIn('Scannez l’étiquette du rangement', unsorted[0]['how'])
        self.assertNotIn('Stock sans rangement', [row['title'] for row in tasks.events(days=400)['events']])
        # tout range : Stock vide, ni verif ni tache
        Items.objects.filter(iid__in=[item.iid for item in loose]).update(location=self.shelf)
        todo = tasks.todo()['tasks']
        self.assertNotIn('Vérifier le stock sans rangement', [row['title'] for row in todo])
        self.assertNotIn('unsorted', [row['category'] for row in todo])

    def test_loose_stock_without_storages_still_verified(self) -> None:
        """Sans aucun rangement (stock en vrac), le stock qui contient des items reste a verifier."""
        self.shelf.delete()
        self.create(self.garrot, None, 3)
        Items.objects.filter(location__isnull=True).update(added=timezone.now() - timedelta(days=400))
        place = next(row for row in storage_checks.schedule() if row.lot is None)
        self.assertEqual(place.content, 3)
        self.assertIn('Vérifier le stock sans rangement', [row['title'] for row in tasks.todo()['tasks']])


class MinAdviceTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        Verifs.objects.create(lot=self.lot, by='M:M001', datetime=timezone.now() - timedelta(days=200))

    def used(self, item_type: ItemType, per_week: list[int]) -> None:
        """Utilisations semaine par semaine, la plus ancienne d'abord, finissant la semaine derniere."""
        today = timezone.localdate()
        monday = today - timedelta(days=today.weekday())
        items = self.create(item_type, None if not item_type.perissable else today + timedelta(days=400),
                            sum(per_week))
        index = 0
        for week, count in enumerate(per_week):
            day = monday - timedelta(days=7 * (len(per_week) - week)) + timedelta(days=2)
            at = timezone.make_aware(timezone.datetime(day.year, day.month, day.day, 12))
            for _ in range(count):
                ItemMovement.objects.create(item=items[index], item_type=item_type, kind=MovementKind.USED, at=at)
                index += 1

    def row(self, type_id: str) -> dict[str, Any]:
        return next(row for row in min_advice.advise()['types'] if row['type'] == type_id)

    def test_refill_floor_without_use(self) -> None:
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=self.garrot, quantity=3)
        row = self.row('garrot')
        self.assertEqual(row['recommended'], 3)
        self.assertIn('Sac A', row['summary'])
        self.assertEqual(row['status'], 'low')  # minimum actuel 2 : on ne pourrait pas refaire Sac A en entier
        LotRequirements.objects.filter(item_type=self.garrot).update(quantity=2)
        self.assertEqual(self.row('garrot')['status'], 'ok')

    def test_consumption_drives_minimum(self) -> None:
        self.used(self.compresses, [10] * 13 + [30] + [10] * 12)  # 26 semaines, une semaine chargee
        row = self.row('compre')
        reasons = {reason['key']: reason for reason in row['reasons']}
        self.assertEqual(set(reasons), {'delay', 'spread', 'surge', 'refill'})
        self.assertGreater(reasons['spread']['value'], 0)
        self.assertGreater(reasons['surge']['value'], 130)  # 3 mois a ~10,8 par semaine
        total = sum(reason['value'] for key, reason in reasons.items() if key != 'refill')
        self.assertLessEqual(abs(row['recommended'] - total), 1)
        self.assertEqual(row['status'], 'low')  # minimum actuel 10
        self.assertIn('Relever le minimum en stock de Compresses',
                      [task['title'] for task in tasks.todo()['tasks']])

    def test_slow_delivery_adds_gap(self) -> None:
        self.used(self.compresses, [7] * 26)
        with self.settings(QRPROTEC={**__import__('django.conf').conf.settings.QRPROTEC, 'ORDER_LEAD_DAYS': 2}):
            row = self.row('compre')
        delay = next(reason for reason in row['reasons'] if reason['key'] == 'delay')
        self.assertGreater(delay['value'], 0)
        self.assertIn('en trop', delay['text'])
        spread = next(reason for reason in row['reasons'] if reason['key'] == 'spread')
        self.assertEqual(spread['value'], 0)  # toujours 7 par semaine

    def web_user(self) -> dict[str, str]:
        self.user.role = 'gestion'
        self.user.save()
        return {'matricule': 'M001', 'key': self.user.new_key}

    def test_web_apply_minimum(self) -> None:
        # toutes les taches du TECH se font aussi sur le web (Hippolyte, 2026-12-05)
        user = self.web_user()
        code, body = self.call('POST', '/api/stock/forecast/summary/', {'user': user}, local=False)
        self.assertEqual(code, 200)
        self.assertIn('types', body['min_advice'])
        self.used(self.compresses, [10] * 26)
        recommended = self.row('compre')['recommended']
        self.assertEqual(self.row('compre')['action'], f'Relever le minimum de 10 à {recommended}')
        code, body = self.call('POST', '/api/min-advice/', {'user': user, 'type': 'compre', 'action': 'apply'},
                               local=False)
        self.assertEqual(code, 200)
        self.compresses.refresh_from_db()
        self.assertEqual(self.compresses.min_quantity, recommended)
        self.assertEqual(next(row for row in body['types'] if row['type'] == 'compre')['status'], 'ok')
        self.assertTrue(Operation.objects.filter(summary__contains='Minimum en stock de Compresses').exists())
        code, _ = self.call('POST', '/api/min-advice/', {'user': user, 'type': 'compre', 'action': 'set',
                                                         'value': 42}, local=False)
        self.compresses.refresh_from_db()
        self.assertEqual(self.compresses.min_quantity, 42)
        code, _ = self.call('POST', '/api/min-advice/', {'type': 'compre', 'action': 'set', 'value': 1}, local=False)
        self.assertIn(code, (401, 403))

    def test_ignore_raise_comes_back_when_higher(self) -> None:
        user = self.web_user()
        self.used(self.compresses, [10] * 26)
        self.assertEqual(self.row('compre')['status'], 'low')
        code, body = self.call('POST', '/api/min-advice/', {'user': user, 'type': 'compre', 'action': 'ignore'},
                               local=False)
        self.assertEqual(code, 200)
        self.assertEqual(self.row('compre')['status'], 'ignored')
        self.assertNotIn('Relever le minimum en stock de Compresses', [task['title'] for task in tasks.todo()['tasks']])
        self.used(self.compresses, [10] * 25 + [40])  # la consommation monte : la hausse revient
        self.assertEqual(self.row('compre')['status'], 'low')

    def test_ignore_lower_until_raise(self) -> None:
        user = self.web_user()
        ItemType.objects.filter(type='compre').update(min_quantity=500)
        self.used(self.compresses, [10] * 26)
        self.assertEqual(self.row('compre')['status'], 'high')
        self.assertIn('Baisser le minimum en stock de Compresses', [task['title'] for task in tasks.todo()['tasks']])
        self.call('POST', '/api/min-advice/', {'user': user, 'type': 'compre', 'action': 'ignore'}, local=False)
        self.assertEqual(self.row('compre')['status'], 'ignored')
        self.assertEqual(self.row('compre')['direction'], 'high')
        self.used(self.compresses, [10] * 20 + [30] * 6)  # recommandation plus basse ou plus haute : toujours ignoree
        if self.row('compre')['direction'] == 'high':
            self.assertEqual(self.row('compre')['status'], 'ignored')
        self.used(self.compresses, [60] * 26)  # devenue une hausse : elle revient
        self.assertEqual(self.row('compre')['status'], 'low')

    def test_forecast_carries_advice(self) -> None:
        code, body = self.call('GET', '/api/stock/forecast/')
        self.assertEqual(code, 200)
        self.assertIn('min_advice', body)


class OrderSizeTests(ApiTestCase):
    def test_shipping_pushes_bigger_orders(self) -> None:
        from inventory import order_size
        costs = order_size.Costs(shipping=15.0, supplier='Pharma', price=0.1)
        size = order_size.choose(costs, 30, 20, perissable=False)
        self.assertGreater(size['months'], order_size.DEFAULT_MONTHS)  # port cher, items pas chers
        self.assertIn('Pharma', size['why'][0])
        cheap = order_size.choose(order_size.Costs(shipping=0.0, supplier='Local', price=5.0), 30, 20, False)
        self.assertEqual(cheap['months'], 1)  # port gratuit : commander souvent, peu de stock qui dort

    def test_expiry_caps_order(self) -> None:
        from inventory import order_size
        # 30 par mois, reserve de 30 (1 mois), dure 100 jours : au-dela d'environ 2 mois, ca perime
        costs = order_size.Costs(shipping=50.0, supplier='Pharma', price=2.0, shelf_days=100)
        size = order_size.choose(costs, 30, 30, perissable=True)
        self.assertLessEqual(size['months'], 3)
        unknown = order_size.choose(order_size.Costs(shelf_days=40), 30, 30, perissable=True)
        self.assertEqual(unknown['months'], 1)
        self.assertIn('périmeraient', unknown['why'][0])
        self.assertEqual(order_size.choose(None, 30, 30, False)['months'], order_size.DEFAULT_MONTHS)
