"""Vue « Serveur » de la Gestion de la TECH (server_stats.py) : temps de reponse de l'API, cache, machine."""

from __future__ import annotations

from .. import server_stats
from .base import *  # noqa: F401,F403
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)


class ServerStatsTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        server_stats.clear()
        self.addCleanup(server_stats.clear)

    def admin(self) -> dict[str, str]:
        return {'matricule': 'P001', 'key': self.operator.new_key, 'session': self.operator_session}

    def test_summary_gives_percentiles_and_worst_five_percent(self) -> None:
        stats = server_stats.summary(float(ms) for ms in range(1, 101))  # 1 a 100 ms
        self.assertEqual(stats['count'], 100)
        self.assertEqual((stats['median'], stats['p95'], stats['p99'], stats['max']), (50, 95, 99, 100))
        self.assertAlmostEqual(stats['mean'], 50.5)
        self.assertAlmostEqual(stats['worst5_mean'], 98)  # 96 a 100
        self.assertEqual(server_stats.summary([])['count'], 0)
        self.assertEqual(server_stats.summary([7.0])['p95'], 7.0)

    def test_api_requests_recorded_by_route_and_side(self) -> None:
        self.call('GET', '/api/health/', local=False)
        self.call('GET', '/api/health/')
        self.call('GET', f'/api/lots/{self.lot.id}/')
        self.client.get('/')  # page du web : pas l'API, pas comptee
        report = server_stats.requests_report('1h')
        self.assertEqual(report['total']['count'], 3)
        self.assertEqual(report['sides']['web']['count'], 1)
        self.assertEqual(report['sides']['poste']['count'], 2)
        routes = {row['route']: row['count'] for row in report['endpoints']}
        self.assertEqual(routes['api/health/'], 2)
        self.assertTrue(any('<' in route for route in routes), routes)  # route Django, pas l'id du lot
        self.assertEqual(sum(hour['count'] for hour in report['hours']), 3)

    def test_old_requests_left_out_of_period(self) -> None:
        import time
        now = time.time()
        server_stats.record('api/a/', 'web', 200, 10, at=now - 2 * 3600)
        server_stats.record('api/b/', 'web', 500, 2000, at=now - 60)
        server_stats.record('api/c/', 'poste', 404, 5, at=now - 8 * 86400)  # plus vieux qu'une semaine : oublie
        hour = server_stats.requests_report('1h', now)
        self.assertEqual((hour['total']['count'], hour['errors']), (1, 1))
        self.assertEqual(hour['slowest'][0]['route'], 'api/b/')
        week = server_stats.requests_report('7j', now)
        self.assertEqual((week['total']['count'], week['client_errors']), (2, 0))
        self.assertEqual([row['route'] for row in week['endpoints']], ['api/b/', 'api/a/'])  # le plus lent d'abord

    def test_background_preload_counted_apart(self) -> None:
        """Le prechargement du cache de verif hors connexion (en arriere-plan, personne n'attend) est compte a part,
        hors des chiffres d'ensemble et des requetes les plus lentes."""
        self.call('POST', '/api/verifs/cache/', {'buckets': {}}, local=False)
        self.call('GET', '/api/health/', local=False)
        report = server_stats.requests_report('1h')
        self.assertEqual(report['total']['count'], 1)
        self.assertEqual(report['sides']['fond']['count'], 1)
        self.assertEqual([row['route'] for row in report['slowest']], ['api/health/'])
        self.assertEqual(report['endpoints'][-1]['route'], 'api/verifs/cache/')
        self.assertTrue(report['endpoints'][-1]['background'])

    def test_report_admins_only(self) -> None:
        user = {'matricule': 'M001', 'key': self.user.new_key}
        code, _ = self.call('POST', '/api/debug/server/', {'user': user}, local=False)
        self.assertEqual(code, 403)
        code, body = self.call('POST', '/api/debug/server/', {'user': self.admin(), 'period': '24h'}, local=False)
        self.assertEqual(code, 200)
        self.assertEqual(set(body), {'requests', 'cache', 'machine'})
        self.assertEqual(body['requests']['period'], '24h')
        self.assertIn('hit_rate', body['cache'])
        self.assertGreater(body['machine']['uptime'], 0)
        code, _ = self.call('POST', '/api/debug/server/', {'user': self.admin(), 'period': 'an'}, local=False)
        self.assertEqual(code, 400)
