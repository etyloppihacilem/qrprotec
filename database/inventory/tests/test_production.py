"""Tests du back : production (concurrence, journaux, requetes, defauts surs, purge)."""

from __future__ import annotations

from typing import Any

from .base import *  # noqa: F401,F403
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)


class ConcurrencyTests(TransactionTestCase):
    """Requetes envoyees en meme temps, chacune dans son thread avec sa connexion a la base (audit de production :
    « database is locked » a deux verifs simultanees, essais de PIN en parallele comptes une seule fois)."""
    # TransactionTestCase : sous la transaction d'un TestCase, les autres threads ne pourraient pas ecrire. Et une
    # copie de la base de test dans un fichier, comme en production : la base en memoire partagee entre threads
    # repond « database table is locked » sans jamais attendre, le test ne voudrait rien dire.

    @classmethod
    def setUpClass(cls) -> None:
        import sqlite3
        import tempfile
        from django.db import connections
        cls.memory_settings = connections.settings['default']
        cls.memory_connection = connections['default']
        cls.memory_connection.ensure_connection()
        cls.directory = tempfile.TemporaryDirectory()
        path = cls.path = f'{cls.directory.name}/test.sqlite3'
        with sqlite3.connect(path) as target:
            cls.memory_connection.connection.backup(target)  # schema deja migre
        target.close()
        # connections est propre a chaque thread : les threads des requetes liront ces reglages
        connections.settings['default'] = {**cls.memory_settings, 'NAME': path}
        connections['default'] = connections.create_connection('default')
        super().setUpClass()

    @classmethod
    def tearDownClass(cls) -> None:
        from django.db import connections
        super().tearDownClass()
        connections['default'].close()
        connections.settings['default'] = cls.memory_settings
        connections['default'] = cls.memory_connection
        cls.directory.cleanup()

    setUp = ApiTestCase.setUp
    create = ApiTestCase.create

    def parallel(self, requests: list[tuple[str, str, dict[str, Any], dict[str, str]]]) -> list[tuple[int, Any]]:
        """Lance les requetes (method, path, data, extra) ensemble ; renvoie les (code, corps) dans l'ordre."""
        import threading
        from django.db import connection
        from django.test import Client
        barrier = threading.Barrier(len(requests))
        results = [None] * len(requests)

        def run(index: int, method: str, path: str, data: Any, extra: dict[str, Any]) -> None:
            try:
                client = Client()
                barrier.wait()
                response = client.generic(method, path, json.dumps(data), content_type='application/json', **extra)
                is_json = response.get('Content-Type', '').startswith('application/json')
                results[index] = (response.status_code, response.json() if is_json else None)
            finally:
                connection.close()

        threads = [threading.Thread(target=run, args=(index, *request)) for index, request in enumerate(requests)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        return results

    def test_simultaneous_verifs_all_saved(self) -> None:
        lots, requests = [], []
        for number in range(6):
            lot = Lots(lot_type=self.lot_type, name=f'Sac {number}', created_by='test')
            lot.save()
            items = self.create(self.compresses, self.today + timedelta(days=100), 2)
            lots.append(lot)
            requests.append(('POST', f'/api/lots/{lot.id}/verif/', {'items': [item.iid for item in items]},
                             {**LOCAL, 'HTTP_X_QRPROTEC_SESSION': self.operator_session}))
        results = self.parallel(requests)
        self.assertEqual([code for code, _ in results], [200] * len(lots))
        for lot in lots:
            self.assertEqual(Items.objects.filter(location=lot.id, status=ItemStatus.ACTIVE).count(), 2)

    def test_lots_summary_cached_until_database_changes(self) -> None:
        """« État des lots » garde son calcul tant que la base ne change pas (datacache), et le refait des qu'une autre
        connexion (ici une verif dans un autre thread) a ecrit."""
        from .. import datacache
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())  # base dans un fichier : cache actif
        summary = lambda: self.parallel([('POST', '/api/lots/summary/', {}, {})])[0]
        summary()  # premier appel : cree la ligne des reglages du serveur (une ecriture)
        with mock.patch.object(ser, 'lot_list', wraps=ser.lot_list) as lot_list:
            first, second, third = summary(), summary(), summary()
            self.assertEqual(lot_list.call_count, 1)
        self.assertEqual(second, third)
        self.assertEqual(first, second)
        count = lambda body: next(row['item_count'] for row in body if row['id'] == self.lot.id)
        self.assertEqual(count(first[1]), 0)
        items = self.create(self.compresses, self.today + timedelta(days=100), 2)
        code, _ = self.parallel([('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in items]},
                                  {**LOCAL, 'HTTP_X_QRPROTEC_SESSION': self.operator_session})])[0]
        self.assertEqual(code, 200)
        code, body = summary()
        self.assertEqual((code, count(body)), (200, 2))
        datacache.clear()

    def test_lot_detail_cached_and_warmed(self) -> None:
        """Fiches prechauffees (web et poste) : celle d'un lot parent, et celle d'un sac qui se verifie seul (reprise
        par le prechargement hors connexion, prechauffe lui aussi), servies sans rien recalculer ; une ecriture par
        une autre connexion fait tout recalculer."""
        from .. import datacache, verif_cache
        child = Lots(lot_type=self.lot_type, name='Sac B', created_by='test', parent=self.lot)
        child.save()
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        datacache.warm_once()
        datacache.warm_once()  # la 1re passe a pu ecrire (ligne des reglages du serveur) : tout est refait une fois
        poste = {**LOCAL, 'HTTP_X_QRPROTEC_SESSION': self.operator_session}
        with mock.patch.object(ser, 'lot_dict', wraps=ser.lot_dict) as lot_dict, \
                mock.patch.object(ser, '_lot_global', wraps=ser._lot_global) as lot_global, \
                mock.patch.object(verif_cache, '_records', wraps=verif_cache._records) as records:
            web, local, sub_lot, cache = self.parallel([
                ('GET', f'/api/lots/{self.lot.id}/', {}, {}), ('GET', f'/api/lots/{self.lot.id}/', {}, poste),
                ('GET', f'/api/lots/{child.id}/', {}, {}), ('POST', '/api/verifs/cache/', {'buckets': {}}, {})])
            self.assertEqual((lot_dict.call_count, lot_global.call_count, records.call_count), (0, 0, 0))
        self.assertEqual([code for code, _ in (web, local, sub_lot, cache)], [200] * 4)
        self.assertEqual([row['name'] for row in web[1]['descendants']], ['Sac B'])
        self.assertNotIn('verif_key', web[1])  # cles des lots : poste et roles gestion et admin seulement
        self.assertEqual(local[1]['verif_key'], Lots.objects.get(id=self.lot.id).verif_key)
        self.assertEqual(sub_lot[1]['global']['id'], self.lot.id)
        self.assertIn(f'l:{self.lot.id}', {key for bucket in cache[1]['buckets'].values() for key in bucket['records']})
        # une ecriture : la fiche suivante est recalculee, a jour
        items = self.create(self.compresses, self.today + timedelta(days=100), 2)
        code, _ = self.parallel([('POST', f'/api/lots/{child.id}/verif/', {'items': [item.iid for item in items]},
                                  poste)])[0]
        self.assertEqual(code, 200)
        code, body = self.parallel([('GET', f'/api/lots/{self.lot.id}/', {}, {})])[0]
        self.assertEqual(body['descendants'][0]['item_count'], 2)
        datacache.clear()

    def test_wasted_background_time_counted(self) -> None:
        """Vue Serveur : temps de calcul du prechauffage, et part inutile (calcul refait avant qu'une requete s'en
        serve) ; un calcul servi a une requete n'est pas inutile quand il est refait."""
        from .. import datacache
        datacache.clear()
        datacache._stats.clear()
        self.assertIsNotNone(datacache.data_version())
        calls: list[int] = []

        def compute() -> int:
            calls.append(1)
            return models.Operation.objects.count()  # depend du journal

        def warm() -> None:
            datacache.cached(('essai',), compute)

        with mock.patch.object(datacache, '_warmers', [warm]):
            datacache.warm_once()
            models.Operation.objects.create(by='M:M001', kind=models.OperationKind.LOT, summary='Lot modifié')
            datacache.warm_once()  # le 1er calcul n'a servi a personne
            datacache.cached(('essai',), compute)  # servi par le cache
            models.Operation.objects.create(by='M:M001', kind=models.OperationKind.LOT, summary='Lot modifié')
            datacache.warm_once()  # le 2e a servi : pas inutile
        self.assertEqual(len(calls), 3)
        row = next(row for row in datacache.stats()['computations'] if row['name'] == 'essai')
        self.assertEqual((row['warm'], row['hits'], row['wasted']), (3, 1, 1))
        self.assertGreater(row['warm_ms'], row['wasted_ms'])
        self.assertEqual(datacache.stats()['wasted'], 1)
        datacache.clear()
        datacache._stats.clear()

    def test_write_invalidates_only_what_reads_its_table(self) -> None:
        """Chaque calcul garde depend des seules tables qu'il lit (generation par table) : une ligne du journal
        refait le tableau de bord, qui le lit, mais pas l'etat des lots ; un item change refait les deux."""
        from .. import dashboard, datacache, precompute
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        precompute.lots_summary(), precompute.dashboard()  # 1er appel : peut ecrire (ligne des reglages)
        datacache.clear()
        precompute.lots_summary(), precompute.dashboard()
        with mock.patch.object(dashboard, 'compute', wraps=dashboard.compute) as board, \
                mock.patch.object(precompute, 'with_out', wraps=precompute.with_out) as lot_list:
            models.Operation.objects.create(by='M:M001', kind=models.OperationKind.LOT, summary='Lot modifié')
            precompute.lots_summary(), precompute.dashboard()
            self.assertEqual((board.call_count, lot_list.call_count), (1, 0))
            self.create(self.compresses, self.today + timedelta(days=100), 1)
            precompute.lots_summary(), precompute.dashboard()
            self.assertEqual((board.call_count, lot_list.call_count), (2, 1))
        datacache.clear()

    def test_worker_processes_warm_the_server_cache(self) -> None:
        """Processus de prechauffage (cache_worker, deux ici) : ils calculent sur la meme base et renvoient chaque
        resultat au serveur, dont les requetes trouvent tout pret ; leurs familles de calculs sont partagees."""
        import os
        from .. import cache_worker, dashboard, datacache, precompute
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        precompute.lots_summary()  # 1er appel : peut ecrire (ligne des reglages du serveur)
        datacache.clear()
        parts = [{warmer.__qualname__ for warmer in datacache.warmers_of(part, 2)} for part in range(2)]
        self.assertFalse(parts[0] & parts[1])
        self.assertEqual({'_warm_lots', '_warm_parent_lots', '_warm'} & parts[1], set())  # famille des lots ensemble
        with mock.patch.dict(os.environ, {'QRPROTEC_DB_PATH': self.path, 'QRPROTEC_DEBUG': '1'}):
            client = cache_worker.Client(parts=2)
            try:
                self.assertTrue(client.warm())
                deadline = time.monotonic() + 120
                while any(part.busy for part in client.parts) and time.monotonic() < deadline:
                    time.sleep(0.1)
                self.assertFalse(any(part.busy for part in client.parts))
                with mock.patch.object(precompute, 'with_out', wraps=precompute.with_out) as lot_list, \
                        mock.patch.object(dashboard, 'compute') as board:
                    precompute.lots_summary()
                    precompute.dashboard()
                    self.assertEqual((lot_list.call_count, board.call_count), (0, 0))
                names = {row['name']: row for row in datacache.stats()['computations']}
                self.assertGreater(names['lots_summary']['warm'], 0)
                self.assertGreater(names['dashboard']['warm'], 0)
            finally:
                client.stop()
        datacache.clear()

    def test_cache_ignores_session_writes(self) -> None:
        """La generation des donnees ne bouge pas pour les ecritures sans effet sur les calculs gardes (preferences,
        echecs de PIN, derniere utilisation d'un poste), mais bouge pour toute autre ecriture, meme par
        QuerySet.update(), et pour un save() complet d'une table en partie ignoree."""
        from .. import datacache
        datacache.ensure_triggers()
        version = datacache.data_version()
        self.assertIsNotNone(version)
        assert version is not None
        self.assertGreaterEqual(version, 0)  # declencheurs en place : generation, pas data_version seul
        Secouristes.objects.filter(pk=self.user.pk).update(web_prefs={'info': True}, pin_failures=2)
        Secouristes.objects.filter(pk=self.user.pk).update(scanner_volume=3)
        self.assertEqual(datacache.data_version(), version)
        Secouristes.objects.filter(pk=self.user.pk).update(role='gestion')
        changed = datacache.data_version()
        self.assertNotEqual(changed, version)
        self.user.refresh_from_db()
        self.user.save()  # save() complet : toutes les colonnes, compte
        self.assertNotEqual(datacache.data_version(), changed)
        changed = datacache.data_version()
        Items.objects.filter(pk__in=[item.pk for item in self.create(self.compresses, self.today, 1)]).update(
            missed_verifs=1)
        self.assertNotEqual(datacache.data_version(), changed)
        # connexion notee au journal : ni le journal ni toute la base, sa generation a elle (tableau de bord) ;
        # toute autre operation compte
        changed = datacache.data_version()
        gens = datacache.generations()
        assert gens is not None
        login = models.Operation.objects.create(by='M:M001', kind=models.OperationKind.LOGIN, summary='Connexion')
        login.delete()
        after = datacache.generations()
        assert after is not None
        self.assertEqual(datacache.data_version(), changed)
        self.assertEqual(after['inventory_operation'], gens['inventory_operation'])
        self.assertEqual(after[datacache.LOGINS], gens[datacache.LOGINS] + 2)
        models.Operation.objects.create(by='M:M001', kind=models.OperationKind.LOT, summary='Lot modifié')
        self.assertNotEqual(datacache.data_version(), changed)
        # deja en place : rien a reposer (pas d'ecriture, pas de nouvelle generation)
        self.assertFalse(datacache.install_triggers(datacache._connection(datacache._database_path() or '')))

    def test_tasks_cached_until_relevant_write(self) -> None:
        """Liste des taches de la Gestion de la TECH : calculee une fois, gardee malgre les ecritures ignorees,
        recalculee apres une ecriture qui peut la changer."""
        from .. import datacache
        from .. import tasks
        from ..models import TechTodo
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        tasks.todo()  # premier appel : peut creer la ligne des reglages du serveur (une ecriture)
        with mock.patch.object(tasks, '_todo', wraps=tasks._todo) as compute:
            first = tasks.todo()
            Secouristes.objects.filter(pk=self.operator.pk).update(web_prefs={'x': 1})
            self.assertIs(tasks.todo(), first)
            self.assertEqual(compute.call_count, 1)
            TechTodo.objects.create(title='Changer les piles', created_by='test')
            second = tasks.todo()
            self.assertEqual(compute.call_count, 2)
            self.assertIn('Changer les piles', [row['title'] for row in second['tasks']])
        datacache.clear()

    def test_warm_once_prefills_heavy_reads(self) -> None:
        """Le prechauffage calcule d'avance l'etat des lots, les taches, l'À venir, les previsions et le tableau de
        bord : la requete suivante ne recalcule rien. Il refait une entree qui arrive bientot a son echeance (until),
        jamais une entree sans echeance, si vieille soit-elle."""
        import time
        from .. import dashboard, datacache, precompute, tasks
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        datacache.warm_once()
        datacache.warm_once()  # la 1re passe a pu ecrire (ligne des reglages du serveur) : tout est refait une fois
        with mock.patch.object(dashboard, 'compute', wraps=dashboard.compute) as board, \
                mock.patch.object(tasks, '_todo', wraps=tasks._todo) as todo, \
                mock.patch.object(ser, 'lot_list', wraps=ser.lot_list) as lot_list:
            poste = {**LOCAL, 'HTTP_X_QRPROTEC_SESSION': self.operator_session}
            # web, puis poste au lancement (personne de connecte) et connecte en admin
            results = self.parallel([('POST', '/api/lots/summary/', {}, {}), ('GET', '/api/lots/', {}, LOCAL),
                                     ('GET', '/api/lots/', {}, poste)])
            self.assertEqual([code for code, _ in results], [200] * 3)
            precompute.dashboard()
            precompute.stock_forecast()
            tasks.todo()
            tasks.events()
            self.assertEqual((board.call_count, todo.call_count, lot_list.call_count), (0, 0, 0))
            datacache.warm_once()  # rien de change ni n'expire bientot : rien a refaire
            self.assertEqual(board.call_count, 0)
            entry = datacache._entries[next(key for key in datacache._entries if key[0] == 'dashboard')]
            entry.expires = None
            with mock.patch.object(time, 'time', return_value=time.time() + 86400 / 2):  # 12 h plus tard
                datacache.warm_once()
            self.assertEqual(board.call_count, 0)
            entry.expires = time.time() + 60  # echeance dans 1 min
            datacache.warm_once()
            self.assertEqual(board.call_count, 1)
        datacache.clear()

    def test_cache_until_expires_entry_and_callers(self) -> None:
        """Un calcul qui change a une heure precise (until) expire a ce moment-la, et ceux qui le reprennent aussi ;
        un moment passe ne compte pas."""
        import time
        from .. import datacache
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        calls: list[str] = []
        moment = time.time() + 3600

        def inner() -> int:
            calls.append('inner')
            list(Lots.objects.all()[:1])
            datacache.until(moment)
            datacache.until(time.time() - 10)  # deja passe : ignore
            return 1

        def outer() -> int:
            calls.append('outer')
            return datacache.cached(('test_inner',), inner) + 1

        self.assertEqual(datacache.cached(('test_outer',), outer), 2)
        self.assertEqual(datacache.cached(('test_outer',), outer), 2)
        self.assertEqual(calls, ['outer', 'inner'])
        self.assertEqual(datacache._entries[('test_inner',)].expires, moment)
        self.assertEqual(datacache._entries[('test_outer',)].expires, moment)
        datacache.clear()
        datacache.cached(('test_inner',), inner)  # deja en cache : l'appelant reprend son echeance
        calls.clear()
        datacache.cached(('test_outer',), outer)
        self.assertEqual(datacache._entries[('test_outer',)].expires, moment)
        with mock.patch.object(time, 'time', return_value=moment + 1):
            datacache.cached(('test_outer',), outer)
        self.assertEqual(calls, ['outer', 'outer', 'inner'])
        datacache.clear()

    def test_tasks_expire_when_depart_gets_late(self) -> None:
        """Liste des taches : un depart parti il y a 23 h la fait refaire a ses 24 h (« Clore le départ »), sans
        expiration avant."""
        import time
        from datetime import timedelta
        from django.utils import timezone
        from .. import datacache, tasks
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        left = timezone.now() - timedelta(hours=23)
        models.Depart.objects.create(name='Poste', stage=models.DepartStage.OUT, left=left, left_by='M:M001',
                                     created_by='M:M001')
        tasks.todo()
        first = tasks.todo()
        entry = next(value for key, value in datacache._entries.items() if key[0] == 'todo')
        self.assertAlmostEqual(entry.expires or 0, (left + timedelta(hours=tasks.DEPART_LATE_HOURS)).timestamp(), 1)
        self.assertNotIn('Clore le départ « Poste »', [row['title'] for row in first['tasks']])
        with mock.patch.object(time, 'time', return_value=(entry.expires or 0) + 1), \
                mock.patch.object(timezone, 'now', return_value=left + timedelta(hours=24, seconds=1)):
            later = tasks.todo()
        self.assertIsNot(later, first)
        self.assertIn('Clore le départ « Poste »', [row['title'] for row in later['tasks']])
        datacache.clear()

    def test_dashboard_counts_logins_without_other_recomputes(self) -> None:
        """Une connexion refait le tableau de bord (connexions en 30 jours), pas la liste des taches."""
        from .. import dashboard, datacache, precompute, tasks
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        for _ in range(2):  # le 1er appel peut ecrire (ligne des reglages du serveur) : le 2e recalcule alors
            precompute.dashboard()
            tasks.todo()
        with mock.patch.object(dashboard, 'compute', wraps=dashboard.compute) as board, \
                mock.patch.object(tasks, '_todo', wraps=tasks._todo) as todo:
            precompute.dashboard()
            tasks.todo()
            models.Operation.objects.create(by='M:M001', kind=models.OperationKind.LOGIN, summary='Connexion')
            data = precompute.dashboard()
            tasks.todo()
            self.assertEqual((board.call_count, todo.call_count), (1, 0))
        tiles = [tile for part in data['sections'] for tile in part['tiles']]
        self.assertIn('connexions en 30 jours', [tile['label'] for tile in tiles])
        datacache.clear()

    def test_request_cache_use_recorded(self) -> None:
        """Vue Serveur : chaque requete note les calculs lourds trouves dans le cache et ceux calcules pour elle."""
        from .. import datacache, server_stats
        datacache.clear()
        server_stats.clear()
        for _ in range(3):  # le 1er appel peut ecrire (ligne des reglages du serveur) : le 2e recalcule alors
            self.parallel([('POST', '/api/lots/summary/', {}, {})])
        rows = [row for row in server_stats._requests if row.route == 'api/lots/summary/']
        self.assertEqual(((rows[0].hits, rows[0].computed), (rows[-1].hits, rows[-1].computed)), ((0, 1), (1, 0)))
        self.assertGreater(rows[0].queries, rows[-1].queries)  # tout pret : bien moins de SQL
        datacache.clear()
        server_stats.clear()

    def test_warm_loop_warms_once_at_boot(self) -> None:
        """Au demarrage du serveur, le prechauffage part des le premier tour, sans attendre SETTLE secondes."""
        import threading
        from .. import datacache
        stop = threading.Event()
        calls: list[int] = []

        def warm(wait_idle: Any = None) -> int:
            calls.append(1)
            stop.set()
            return 0

        with mock.patch.object(datacache, 'WARM_EVERY', 0.05), mock.patch.object(datacache, 'warm_once', warm):
            thread = threading.Thread(target=datacache.warm_loop, args=(stop,))
            thread.start()
            thread.join(5)
        self.assertEqual(calls, [1])

    def test_cache_stats_count_hits_and_compute_time(self) -> None:
        """Vue « Serveur » : par calcul, demandes servies par le cache, calculs faits pendant une requete et leur
        duree ; un calcul du prechauffage ne compte ni comme demande ni comme hit."""
        from .. import datacache

        def stat() -> dict[str, Any]:
            return next((row for row in datacache.stats()['computations'] if row['name'] == 'stats_test'),
                        {'hits': 0, 'misses': 0, 'warm': 0, 'requests': 0})

        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        before = stat()
        datacache.cached(('stats_test', 1), lambda: 1)
        datacache.cached(('stats_test', 1), lambda: 1)
        datacache.cached(('stats_test', 1), lambda: 1)
        row = stat()
        self.assertEqual((row['misses'] - before['misses'], row['hits'] - before['hits']), (1, 2))
        self.assertGreaterEqual(row['compute_max'], 0)
        self.assertIsNotNone(row['last_at'])
        datacache._warming.active = True
        try:
            datacache.cached(('stats_test', 2), lambda: 2)
            datacache.cached(('stats_test', 2), lambda: 2)
        finally:
            datacache._warming.active = False
        after = stat()
        self.assertEqual((after['warm'] - row['warm'], after['requests'], after['hits']), (1, row['requests'], row['hits']))
        self.assertTrue(datacache.stats()['triggers'])
        datacache.clear()

    def test_same_key_computed_once_when_concurrent(self) -> None:
        """Une requete qui demande un calcul deja en cours (prechauffage) attend son resultat au lieu de le refaire."""
        import threading
        import time
        from .. import datacache
        datacache.clear()
        self.assertIsNotNone(datacache.data_version())
        calls: list[int] = []

        def slow() -> int:
            calls.append(1)
            time.sleep(0.3)
            return 42

        results: list[int] = []
        threads = [threading.Thread(target=lambda: results.append(datacache.cached(('slow',), slow)))
                   for _ in range(3)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(10)
        self.assertEqual((len(calls), results), (1, [42, 42, 42]))
        datacache.clear()
        # temps morts : pas de prechauffage pendant une requete ni juste apres
        datacache.request_started()
        self.assertFalse(datacache.idle(0))
        self.assertFalse(datacache.warm_once(lambda: datacache.idle(0)))  # rien de lance tant qu'on n'est pas au repos
        datacache.request_finished()
        self.assertFalse(datacache.idle(60))
        self.assertTrue(datacache.idle(0))

    def test_parallel_wrong_pins_are_all_counted(self) -> None:
        admin = Secouristes(matricule='A001', nom='Ad', prenom='Min', role='admin')
        admin.renew_key()
        admin.set_pin('482100')
        admin.save()
        attempts = 12
        data = {'matricule': 'A001', 'key': admin.new_key}
        requests: list[tuple[str, str, dict[str, Any], dict[str, Any]]] = [('POST', '/api/auth/', {**data, 'pin': f'{1000 + number}'}, {}) for number in range(attempts)]
        results = self.parallel(requests)
        self.assertTrue(all(code == 403 for code, _ in results))
        admin.refresh_from_db()
        # avant : chaque essai relisait 0 et ecrivait 1. Maintenant les 5 premiers comptent et posent le blocage
        # temporaire, les suivants sont refuses sans etre comptes.
        self.assertEqual(admin.pin_failures_total, models.PIN_MAX_FAILURES)
        self.assertTrue(admin.pin_locked())
        # le bon PIN est refuse pendant le blocage
        code, _ = self.parallel([('POST', '/api/auth/', {**data, 'pin': '482100'}, {})])[0]
        self.assertEqual(code, 403)

    def test_parallel_name_logins_are_all_counted(self) -> None:
        cache.clear()
        self.user.set_pin('246800')
        self.user.save()
        attempts = 8
        requests = [('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': f'{1000 + number}'},
                     {'REMOTE_ADDR': f'10.0.0.{number}'}) for number in range(attempts)]
        results = self.parallel(requests)
        self.assertTrue(all(code == 403 for code, _ in results))
        self.user.refresh_from_db()
        self.assertEqual(self.user.name_login_failures, attempts)
        self.assertIsNotNone(self.user.name_login_locked_until)  # pause posee au 5e essai faux

    def test_parallel_name_logins_respect_address_limit(self) -> None:
        cache.clear()
        attempts = views.NAME_LOGIN_ADDRESS_LIMIT + 4
        requests = [('POST', '/api/auth/name/', {'nom': 'Inconnu', 'prenom': 'Personne', 'pin': '123400'},
                     {'REMOTE_ADDR': '10.0.0.1'}) for _ in range(attempts)]
        codes = sorted(code for code, _ in self.parallel(requests))
        self.assertEqual(codes, [403] * views.NAME_LOGIN_ADDRESS_LIMIT + [429] * 4)


class LoggingTests(TestCase):
    def test_server_errors_reach_stderr(self) -> None:
        """En production (DEBUG=0), les erreurs 500 doivent aller dans le journal, pas seulement par mail."""
        import logging
        logger = logging.getLogger('django.request')
        self.assertTrue(logger.isEnabledFor(logging.ERROR))
        handlers = logging.getLogger('django').handlers
        self.assertTrue(any(type(handler) is logging.StreamHandler for handler in handlers))
        self.assertTrue(logging.getLogger('inventory.live').isEnabledFor(logging.WARNING))


class ServeLogTests(TestCase):
    def test_secrets_redacted_from_access_log(self) -> None:
        from inventory.management.commands.serve import redact_secrets
        self.assertEqual(redact_secrets('GET /ws/scanner/phone?s=XpBL&k=QveV HTTP/1.1'),
                         'GET /ws/scanner/phone?s=***&k=*** HTTP/1.1')
        self.assertEqual(redact_secrets('GET /verif?lot=AB12&key=secret HTTP/1.1'),
                         'GET /verif?lot=AB12&key=*** HTTP/1.1')
        self.assertEqual(redact_secrets('GET /pinreset?m=M001&t=jeton HTTP/1.1'), 'GET /pinreset?m=M001&t=*** HTTP/1.1')
        # autres parametres (ex : ?type=, ?lot=) intacts, valeurs non textuelles laissees telles quelles
        self.assertEqual(redact_secrets('GET /api/receptions/storage/?type=compre'),
                         'GET /api/receptions/storage/?type=compre')
        self.assertEqual(redact_secrets(404), 404)


class QueryCountTests(ApiTestCase):
    """Listes de lots et d'utilisateurs : un nombre de requetes SQL qui ne grandit pas avec le nombre de lots."""

    def add_lots(self, count: int) -> None:
        for index in range(count):
            parent = Lots(lot_type=self.lot_type, name=f'Global {index}', created_by='test')
            parent.save()
            child = Lots(lot_type=self.lot_type, name=f'Sous-lot {index}', created_by='test', parent=parent)
            child.save()
            items = self.create(self.compresses, self.today + timedelta(days=100), 2)
            services.perform_verif(child, [item.iid for item in items], 'M:P001')

    def setUp(self) -> None:
        super().setUp()
        models.ServerSettings.get()  # cree une fois pour toutes, hors des comptes

    def count(self, method: str, path: str, data: dict[str, dict[str, str]] | None = None, local: bool = True) -> int:
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        with CaptureQueriesContext(connection) as queries:
            code, body = self.call(method, path, data, local=local)
        self.assertEqual(code, 200, body)

        return len(queries)

    def test_lot_lists_do_not_grow_with_lots(self) -> None:
        manager = Secouristes(matricule='G001', nom='Gest', prenom='Ion', role='gestion')
        manager.renew_key()
        manager.save()
        badge = {'user': {'matricule': manager.matricule, 'key': manager.new_key}}
        self.add_lots(2)
        # premiere requete d'ecriture de la connexion : verifie la capture des ecritures (undo.py) d'un test precedent
        self.count('POST', '/api/lots/summary/', {}, local=False)
        before = [self.count('POST', '/api/lots/summary/', {}, local=False), self.count('GET', '/api/lots/'),
                  self.count('POST', '/api/tasks/summary/', badge, local=False)]
        self.add_lots(6)
        after = [self.count('POST', '/api/lots/summary/', {}, local=False), self.count('GET', '/api/lots/'),
                 self.count('POST', '/api/tasks/summary/', badge, local=False)]
        self.assertEqual(before, after)

    def test_lot_detail_reads_tree_at_once(self) -> None:
        """Fiche d'un sous-lot : le lot global (etat de tous ses lots) est lu en quelques requetes pour tout l'arbre
        (LotPreload), pas une quinzaine par sous-lot."""
        child = Lots(lot_type=self.lot_type, name='Sac B', created_by='test', parent=self.lot)
        child.save()
        self.count('GET', f'/api/lots/{child.id}/')

        def siblings(count: int) -> None:
            for index in range(count):
                sibling = Lots(lot_type=self.lot_type, name=f'Sac {index}', created_by='test', parent=self.lot)
                sibling.save()
                Items.objects.filter(pk__in=[item.pk for item in self.create(
                    self.compresses, self.today + timedelta(days=100), 2)]).update(location=sibling)
        siblings(2)
        before = self.count('GET', f'/api/lots/{child.id}/')
        siblings(6)
        self.assertEqual(self.count('GET', f'/api/lots/{child.id}/'), before)

    def test_users_list_reads_settings_once(self) -> None:
        for index in range(5):
            Secouristes(matricule=f'U{index}', nom='Nom', prenom='Prenom').save()
        before = self.count('GET', '/api/users/')
        for index in range(5, 15):
            Secouristes(matricule=f'U{index}', nom='Nom', prenom='Prenom').save()
        self.assertEqual(self.count('GET', '/api/users/'), before)


class ProductionDefaultsTests(TestCase):
    """Hors RPM, le back ne demarre pas en DEBUG ni avec la cle secrete publique du depot."""

    def settings_error(self, **env: str) -> tuple[int, str]:
        import os
        import subprocess
        import sys
        from pathlib import Path
        environment = {key: value for key, value in os.environ.items() if not key.startswith('QRPROTEC_')}
        # memes modules que ce processus (RPM : PYTHONPATH relatif database:vendor, faux depuis un autre dossier)
        environment.update(env, DJANGO_SETTINGS_MODULE='qrprotecDB.settings',
                           PYTHONPATH=os.pathsep.join(path for path in map(os.path.abspath, sys.path) if path))
        result = subprocess.run(
            [sys.executable, '-c', 'from django.conf import settings; print(settings.DEBUG, settings.ALLOWED_HOSTS)'],
            cwd=Path(__file__).resolve().parents[2], env=environment, capture_output=True, text=True)
        return result.returncode, result.stdout + result.stderr

    def test_secret_key_required_without_debug(self) -> None:
        code, output = self.settings_error()
        self.assertNotEqual(code, 0)
        self.assertIn('QRPROTEC_SECRET_KEY manquante', output)
        from qrprotecDB.settings import _INSECURE_SECRET_KEY
        code, output = self.settings_error(QRPROTEC_SECRET_KEY=_INSECURE_SECRET_KEY)  # cle publique du depot
        self.assertNotEqual(code, 0)
        code, output = self.settings_error(QRPROTEC_SECRET_KEY='une-cle-aleatoire')
        self.assertEqual(code, 0, output)
        self.assertIn("False ['localhost', '127.0.0.1', '[::1]']", output)  # DEBUG coupe, aucune IP en plus

    def test_debug_is_explicit(self) -> None:
        code, output = self.settings_error(QRPROTEC_DEBUG='1')
        self.assertEqual(code, 0, output)
        self.assertIn("True ['localhost', '127.0.0.1', '[::1]']", output)


    def test_https_mode_checked(self) -> None:
        """QRPROTEC_HTTPS et QRPROTEC_PROXY_FROM faux : le back refuse de demarrer plutot que de mal lire les adresses."""
        code, output = self.settings_error(QRPROTEC_DEBUG='1', QRPROTEC_HTTPS='nginx')
        self.assertNotEqual(code, 0)
        self.assertIn('QRPROTEC_HTTPS', output)
        code, output = self.settings_error(QRPROTEC_DEBUG='1', QRPROTEC_HTTPS='proxy', QRPROTEC_PROXY_FROM='10.0.0.0/8 box')
        self.assertNotEqual(code, 0)
        self.assertIn('QRPROTEC_PROXY_FROM', output)
        code, output = self.settings_error(QRPROTEC_DEBUG='1', QRPROTEC_HTTPS='proxy',
                                           QRPROTEC_PROXY_FROM='10.0.0.0/8, 192.168.1.2 [fd00::1]')
        self.assertEqual(code, 0, output)

class PurgeHistoryTests(ApiTestCase):
    """Retention de l'historique : au-dela de 3 ans tout part, sauf ce dont l'etat actuel depend."""

    def test_purge_keeps_current_state(self) -> None:
        from inventory.management.commands.purge_history import purge
        from inventory.models import ItemMovement, Operation, Verifs
        items = self.create(self.compresses, self.today + timedelta(days=100), 2)
        services.perform_verif(self.lot, [item.iid for item in items], 'M:P001')  # vieille verif
        services.perform_verif(self.lot, [items[0].iid], 'M:P001')  # derniere verif, vieille aussi
        old = timezone.now() - timedelta(days=4 * 365)
        Verifs.objects.update(datetime=old)
        ItemMovement.objects.update(at=old)
        Operation.objects.update(at=old)
        last = Verifs.objects.filter(lot=self.lot).latest('id')
        moves_before = ItemMovement.objects.count()
        dry = purge(3, dry_run=True)
        self.assertEqual(Verifs.objects.count(), 2)  # --dry-run ne supprime rien
        counts = purge(3)
        self.assertEqual(counts['verifs'], dry['verifs'])
        self.assertEqual(counts['items'], 0)  # items encore dans le lot
        self.assertEqual(list(Verifs.objects.values_list('id', flat=True)), [last.id])  # derniere verif gardee
        # dernier mouvement de chaque item garde
        self.assertEqual(ItemMovement.objects.count(), min(moves_before, len({m.item_id for m in ItemMovement.objects.all()})))
        for item in items:
            self.assertTrue(ItemMovement.objects.filter(item=item).exists() or moves_before == 0)
        self.assertEqual(Operation.objects.count(), 0)
        # rien d'ancien : rien a supprimer, et une retention plus longue garde tout
        self.assertFalse(any(purge(5).values()))

    def test_purge_gone_items_without_references(self) -> None:
        from inventory.management.commands.purge_history import purge
        from inventory.models import Items, ItemsPacks, ItemStatus, ProblemReport, VerifItem
        gone, recent, reported = self.create(self.compresses, self.today + timedelta(days=100), 3)
        old = timezone.now() - timedelta(days=6 * 365)
        Items.objects.filter(iid__in=[gone.iid, reported.iid]).update(status=ItemStatus.REPLACED, last_seen=old)
        Items.objects.filter(iid=recent.iid).update(status=ItemStatus.MISSING, last_seen=timezone.now())
        ProblemReport.objects.create(by='M:P001', item=reported, comment='x')  # signalement ouvert : garde
        counts = purge(5)
        self.assertEqual(counts['items'], 1)
        self.assertEqual(set(Items.objects.values_list('iid', flat=True)), {recent.iid, reported.iid})
        # le compteur du paquet reste : un iid deja imprime n'est jamais redonne
        self.assertTrue(ItemsPacks.objects.filter(id=gone.pack_id).exists())
        again = self.create(self.compresses, self.today + timedelta(days=100), 1)[0]
        self.assertNotIn(again.iid, (gone.iid, recent.iid, reported.iid))

    def test_weekly_and_disabled(self) -> None:
        out = StringIO()
        call_command('purge_history', '--years', '0', stdout=out)
        self.assertIn('desactivee', out.getvalue())
