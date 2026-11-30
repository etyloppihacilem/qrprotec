"""Suivi de l'ergonomie du web (ux_monitor.py) : coupe par defaut, envoi des signaux, onglet UX des admins."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.utils import timezone

from .. import ux_monitor, web_views
from ..models import ServerSettings, UxEvent
from ..views import ux as ux_views
from .base import ApiTestCase


class UxMonitorTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        ux_monitor._last_purge = None
        ux_views._anon.update(hour=0, count=0)

    def admin(self) -> dict[str, str]:
        return {'matricule': 'P001', 'key': self.operator.new_key, 'session': self.operator_session}

    def send(self, events: list[dict[str, Any]], user: dict[str, str] | None = None, session: str = 's1') -> Any:
        body: dict[str, Any] = {'session': session, 'events': events}
        if user:
            body['user'] = user
        return self.call('POST', '/api/ux/events/', body, local=False)

    def enable(self, **settings: Any) -> Any:
        code, body = self.call('POST', '/api/debug/ux/', {'user': self.admin(), 'action': 'settings', **settings},
                               local=False)
        self.assertEqual(code, 200)
        return body

    def test_off_by_default_nothing_loaded_nothing_saved(self) -> None:
        self.assertFalse(ServerSettings.get().ux_monitoring)
        code, health = self.call('GET', '/api/health/', local=False)
        self.assertFalse(health['ux_monitoring'])
        code, body = self.send([{'kind': 'dead', 'screen': 'Accueil', 'target': 'Texte'}])
        self.assertEqual((code, body), (200, {'enabled': False, 'saved': 0}))
        self.assertEqual(UxEvent.objects.count(), 0)
        # le script du suivi n'est jamais garde pour le hors connexion (telecharge seulement s'il est active)
        self.assertNotIn('web/ux-monitor.js', web_views.offline_files())
        self.assertIn('ux-monitor.js', web_views.ASSETS)

    def test_admin_only(self) -> None:
        user = {'matricule': 'M001', 'key': self.user.new_key}
        code, _ = self.call('POST', '/api/debug/ux/', {'user': user, 'action': 'settings', 'enabled': True},
                            local=False)
        self.assertEqual(code, 403)
        self.assertFalse(ServerSettings.get().ux_monitoring)
        code, _ = self.call('POST', '/api/debug/ux/', {'user': user}, local=False)
        self.assertEqual(code, 403)

    def test_events_recorded_with_user_and_report_ranks_screens(self) -> None:
        body = self.enable(enabled=True)
        self.assertTrue(body['settings']['enabled'])
        self.assertTrue(self.call('GET', '/api/health/', local=False)[1]['ux_monitoring'])
        user = {'matricule': 'M001', 'key': self.user.new_key}
        events = [
            {'kind': 'view', 'screen': 'Accueil', 'value': 4000},
            {'kind': 'view', 'screen': 'Fiche de lot', 'value': 6000},
            {'kind': 'dead', 'screen': 'Fiche de lot', 'target': 'Texte « Compresses #/# »', 'ago': 500},
            {'kind': 'dead', 'screen': 'Fiche de lot', 'target': 'Texte « Compresses #/# »'},
            {'kind': 'rage', 'screen': 'Fiche de lot', 'target': 'Bouton « Lancer une vérif »', 'value': 4},
            {'kind': 'search', 'screen': 'Départ', 'target': 'Recherche « Rechercher un lot »', 'detail': 'sac rouge'},
            {'kind': 'abandon', 'screen': 'Vérif › À scanner', 'target': 'Vérif', 'detail': '3 scannés', 'value': 60000},
            {'kind': 'done', 'screen': 'Vérif › À scanner', 'target': 'Vérif', 'value': 120000},
            {'kind': 'nimporte', 'screen': 'Accueil'},  # ignore
            {'kind': 'dead', 'screen': ''},             # ignore
            'pas un objet',                             # ignore
        ]
        code, body = self.send(events, user)
        self.assertEqual((code, body), (200, {'enabled': True, 'saved': 8}))
        self.assertEqual(UxEvent.objects.filter(user=self.user, role='normal').count(), 8)
        # session expiree ou identifiants faux : enregistre comme non connecte, sans erreur
        code, body = self.send([{'kind': 'error', 'screen': 'Accueil', 'target': 'Message rouge', 'detail': 'Oups'}],
                               {'matricule': 'M001', 'key': 'faux'}, session='s2')
        self.assertEqual(body['saved'], 1)
        self.assertEqual(UxEvent.objects.filter(user=None).count(), 1)

        code, report = self.call('POST', '/api/debug/ux/', {'user': self.admin()}, local=False)
        self.assertEqual(code, 200)
        screens = [screen['screen'] for screen in report['screens']]
        # fiche de lot : 2 clics sans effet (1) + clics repetes (3) = 5 ; vérif : abandon (4) ; départ : recherche (1)
        self.assertEqual(screens[:2], ['Fiche de lot', 'Vérif › À scanner'])
        fiche = report['screens'][0]
        self.assertEqual(fiche['score'], 5)
        self.assertEqual(fiche['rate'], 500.0)  # 5 pour 1 visite
        self.assertEqual(fiche['elements'][0]['target'], 'Bouton « Lancer une vérif »')  # le plus lourd en premier
        dead = fiche['elements'][1]
        self.assertEqual((dead['kind'], dead['count'], dead['users']), ('dead', 2, ['Jeanne (2)']))  # jamais le nom
        depart = next(screen for screen in report['screens'] if screen['screen'] == 'Départ')
        self.assertEqual(depart['elements'][0]['samples'], ['sac rouge'])
        task = report['tasks'][0]
        self.assertEqual((task['task'], task['done'], task['abandoned']), ('Vérif', 1, 1))
        self.assertEqual(task['steps'], [{'step': 'Vérif › À scanner : 3 scannés', 'count': 1}])
        self.assertEqual(report['totals']['sessions'], 2)
        self.assertEqual(report['users'], [{'matricule': 'M001', 'name': 'Jeanne', 'events': 8}])
        self.assertEqual(report['recent'][0]['user'], 'Non connecté')
        # une seule personne
        code, report = self.call('POST', '/api/debug/ux/', {'user': self.admin(), 'who': 'M001'}, local=False)
        self.assertEqual(report['totals']['events'], 8)

    def test_retention_and_clear(self) -> None:
        self.enable(enabled=True, retention_days=7)
        self.send([{'kind': 'dead', 'screen': 'Accueil', 'target': 'Texte'}])
        UxEvent.objects.create(at=timezone.now() - timedelta(days=8), session='old', kind='dead', screen='Accueil')
        code, report = self.call('POST', '/api/debug/ux/', {'user': self.admin(), 'days': 30}, local=False)
        self.assertEqual(report['settings']['events'], 1)  # la vieille est effacee
        self.assertEqual(report['settings']['retention_days'], 7)
        self.assertEqual(self.call('POST', '/api/debug/ux/', {'user': self.admin(), 'action': 'settings',
                                                              'retention_days': 0}, local=False)[0], 400)
        code, report = self.call('POST', '/api/debug/ux/', {'user': self.admin(), 'action': 'clear'}, local=False)
        self.assertEqual(report['settings']['events'], 0)
        # coupe : le front s'arrete a l'envoi suivant
        self.enable(enabled=False)
        self.assertEqual(self.send([{'kind': 'dead', 'screen': 'Accueil'}])[1], {'enabled': False, 'saved': 0})

    def test_slow_views_exclude_tasks(self) -> None:
        self.enable(enabled=True)
        user = {'matricule': 'M001', 'key': self.user.new_key}
        quick = [{'kind': 'view', 'screen': 'Accueil', 'value': 5000}] * 6
        slow = [{'kind': 'view', 'screen': 'Gestion de la TECH › À faire', 'value': 120000}]
        verif = [{'kind': 'view', 'screen': 'Vérif › À scanner', 'value': 300000, 'detail': 'task'}]
        self.send(quick + slow + verif, user)
        code, report = self.call('POST', '/api/debug/ux/', {'user': self.admin()}, local=False)
        by_name = {screen['screen']: screen for screen in report['screens']}
        self.assertEqual(by_name['Gestion de la TECH › À faire']['slow'], 1)
        self.assertEqual(by_name['Vérif › À scanner']['slow'], 0)  # une vérif prend du temps : normal

    def test_anonymous_events_capped(self) -> None:
        self.enable(enabled=True)
        ux_views._anon.update(hour=int(__import__('time').time() // 3600), count=ux_views.ANON_MAX - 1)
        code, body = self.send([{'kind': 'dead', 'screen': 'Accueil'}] * 5)
        self.assertEqual(body['saved'], 1)
        self.assertEqual(self.send([{'kind': 'dead', 'screen': 'Accueil'}])[1]['saved'], 0)
