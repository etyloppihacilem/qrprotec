"""Imprimantes gardees par le serveur (printers.py) : machine qui pilote l'imprimante (service d'impression sans
ecran ou poste, routes printers/me/*) et bureau (routes printers/*, garde desk_user)."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

from django.utils import timezone

from .. import printers, tasks
from ..models import FrontKey, LabelPrint, Operation, OperationKind, Printer, PrinterCommand, Role
from .base import ApiTestCase
from . import test_desk_access
from .test_web_sessions import FakeDevice

ME = '/api/printers/me/'


class PrinterTests(ApiTestCase):
    web = test_desk_access.DeskAccessTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token
    assertRefused = test_desk_access.DeskAccessTests.assertRefused

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        _, self.key = FrontKey.create('boitier-imprimante')

    # --- aides -------------------------------------------------------------------------------------------------

    def machine(self, method: str, path: str, data: Any = None, remote: bool = True) -> tuple[int, Any]:
        """Machine qui pilote l'imprimante, sans personne de connecte : cle de front (petite machine) ou API locale
        (service sur la machine du serveur)."""
        if not remote:
            return self.call(method, path, data, session=False)
        response = self.client.generic(method, path, self.json(data), content_type='application/json',
                                       **{'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1',
                                          'HTTP_X_QRPROTEC_KEY': self.key})
        return response.status_code, response.json()

    @staticmethod
    def json(data: Any) -> str:
        return json.dumps(data) if data is not None else ''

    def desk(self, method: str, path: str, data: dict[str, Any] | None = None) -> tuple[int, Any]:
        """Requete du bureau (passkey), jeton dans l'en-tete comme deskApi."""
        response = self.client.generic(method, path, self.json(data), content_type='application/json',
                                       HTTP_X_QRPROTEC_SESSION=self.passkey_token())
        return response.status_code, response.json() if response.content else None

    def announce(self, remote: bool = True, **data: Any) -> dict[str, Any]:
        code, body = self.machine('POST', ME, {'headless': True, 'kind': 'zpl', 'version': '1.2', **data}, remote)
        self.assertEqual(code, 200, body)
        return dict(body)

    # --- machine -----------------------------------------------------------------------------------------------

    def test_first_announce_creates_printer(self) -> None:
        body = self.announce()
        self.assertEqual(body['name'], 'Imprimante de boitier-imprimante')
        self.assertEqual((body['front'], body['headless'], body['kind'], body['version']),
                         ('boitier-imprimante', True, 'zpl', '1.2'))
        self.assertTrue(body['online'])
        self.assertEqual(body['settings'], printers.default_settings())
        self.assertEqual(body['commands'], [])
        # la meme machine retrouve la meme imprimante ; le serveur (API locale) en a une a lui
        self.assertEqual(self.announce()['id'], body['id'])
        server = self.announce(remote=False)
        self.assertEqual((server['name'], server['on_server']), (printers.SERVER_NAME, True))
        self.assertEqual(Printer.objects.count(), 2)

    def test_public_api_refused(self) -> None:
        for path in (ME, '/api/printers/me/state/'):
            response = self.client.post(path, '{}', content_type='application/json')
            self.assertIn(response.status_code, (403, 404), path)
        self.assertFalse(Printer.objects.exists())

    def test_headless_launches_pending(self) -> None:
        row = LabelPrint.objects.create(by='M:M001', item_type=self.compresses, count=2,
                                        peremption=self.today + timedelta(days=30))
        # un poste (avec un ecran) ne lance rien : quelqu'un clique « Lancer l'impression »
        self.assertEqual(self.announce(headless=False)['launched'], 0)
        row.refresh_from_db()
        self.assertIsNone(row.launch_requested)
        body = self.announce()
        self.assertEqual(body['launched'], 1)
        row.refresh_from_db()
        self.assertIsNotNone(row.launch_requested)
        self.assertEqual(row.launch_requested_by, 'imprimante:Imprimante de boitier-imprimante')
        self.assertEqual(self.announce()['launched'], 0)  # deja lancee
        # la file du poste la montre lancee, la machine l'imprime comme le poste
        code, pending = self.machine('GET', '/api/label-prints/pending/')
        self.assertEqual(code, 200, pending)
        self.assertEqual([item['id'] for item in pending['pending']], [row.id])
        code, printed = self.machine('POST', f'/api/label-prints/{row.id}/print/', {})
        self.assertEqual(code, 200, printed)
        self.assertEqual(len(printed['items']), 2)

    def test_state_and_pause_task(self) -> None:
        self.announce()
        paused = {'pending': 3, 'paused': True, 'needed_label_type': 'Item 40 x 30', 'current': 'x' * 400}
        code, body = self.machine('POST', '/api/printers/me/state/', paused)
        self.assertEqual(code, 200, body)
        self.assertEqual(body['state']['pending'], 3)
        self.assertEqual(len(body['state']['current']), printers.MAX_STATE_TEXT)
        printer = Printer.objects.get()
        self.assertIsNotNone(printer.paused_since)
        since = printer.paused_since
        self.machine('POST', '/api/printers/me/state/', paused)  # toujours en pause : meme debut
        printer.refresh_from_db()
        self.assertEqual(printer.paused_since, since)
        # pas de tache tout de suite (un rouleau se change en quelques minutes), puis une tache de la TECH
        self.assertFalse([row for row in tasks._periodic_tasks(self.today) if 'imprimante' in row['title']])
        Printer.objects.update(paused_since=timezone.now() - timedelta(minutes=printers.PAUSE_TASK_MINUTES + 1))
        rows = [row for row in tasks._periodic_tasks(self.today) if 'imprimante' in row['title']]
        self.assertEqual(len(rows), 1)
        self.assertIn('chargez le rouleau « Item 40 x 30 »', rows[0]['detail'])
        # reprise : plus de pause ni de tache
        self.machine('POST', '/api/printers/me/state/', {'pending': 0, 'paused': False})
        printer.refresh_from_db()
        self.assertIsNone(printer.paused_since)
        self.assertFalse([row for row in tasks._periodic_tasks(self.today) if 'imprimante' in row['title']])
        # tete ouverte lue aupres de l'imprimante : arretee aussi
        self.machine('POST', '/api/printers/me/state/', {'printer_state_blocking': True, 'printer_state': 'Tête ouverte'})
        printer.refresh_from_db()
        self.assertIsNotNone(printer.paused_since)

    def test_state_before_announce(self) -> None:
        code, body = self.machine('POST', '/api/printers/me/state/', {'paused': True})
        self.assertEqual(code, 404, body)

    # --- bureau ------------------------------------------------------------------------------------------------

    def test_desk_access(self) -> None:
        printer_id = self.announce()['id']
        for path in ('/api/printers/', f'/api/printers/{printer_id}/'):
            self.assertEqual(self.desk('GET', path)[0], 200, path)
            self.assertRefused(path, None, 'login')
            self.assertRefused(path, self.card_pin_token(), 'passkey')
        self.user.role = Role.CHEF
        self.user.save()
        self.assertRefused('/api/printers/', self.passkey_token(), 'role')
        # une machine (sans personne de connecte) ne change pas les reglages du bureau
        code, _ = self.machine('PATCH', f'/api/printers/{printer_id}/', {'settings': {'darkness': 15}})
        self.assertEqual(code, 403)

    def test_desk_settings(self) -> None:
        body = self.announce()
        version = body['settings_version']
        code, body = self.desk('PATCH', f"/api/printers/{body['id']}/",
                               {'name': 'Zebra du local', 'settings': {'darkness': 12, 'offset_y_mm': 2, 'ribbon': False}})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['name'], 'Zebra du local')
        self.assertEqual((body['settings']['darkness'], body['settings']['offset_y_mm'], body['settings']['ribbon']),
                         (12, 2.0, False))
        self.assertEqual(body['settings']['gap_mm'], 2.0)  # inchange : valeur par defaut
        self.assertEqual(body['settings_version'], version + 1)
        self.assertTrue(Operation.objects.filter(kind=OperationKind.PRINTER).exists())
        # la machine recoit les nouveaux reglages a sa prochaine annonce
        self.assertEqual(self.announce()['settings']['darkness'], 12)
        # valeurs refusees, rien d'enregistre
        for bad in ({'darkness': 16}, {'darkness': 2.5}, {'offset_x_mm': 'a'}, {'ribbon': 1}, {'inconnu': 1},
                    {'address': ''}, {'speed_ips': True}):
            code, refused = self.desk('PATCH', f"/api/printers/{body['id']}/", {'settings': bad})
            self.assertEqual(code, 400, (bad, refused))
        self.assertEqual(Printer.objects.get().settings_version, version + 1)
        code, _ = self.desk('PATCH', f"/api/printers/{body['id']}/", {'kind': 'epson'})
        self.assertEqual(code, 400)

    def test_loaded_roll(self) -> None:
        printer_id = self.announce()['id']
        roll = {'label_type': 'Item 40 x 30', 'label': {'width_mm': 40, 'height_mm': 30, 'support': 'direct'}}
        code, body = self.desk('POST', f'/api/printers/{printer_id}/roll/', roll)
        self.assertEqual(code, 200, body)
        self.assertEqual((body['loaded_label_type'], body['loaded_label']['width_mm'], body['loaded_by']),
                         ('Item 40 x 30', 40.0, 'M:M001'))
        self.assertEqual(self.announce()['loaded_label_type'], 'Item 40 x 30')
        code, _ = self.desk('POST', f'/api/printers/{printer_id}/roll/', {'label_type': ''})
        self.assertEqual(code, 400)
        code, _ = self.desk('POST', f'/api/printers/{printer_id}/roll/',
                            {'label_type': 'X', 'label': {'width_mm': 1, 'height_mm': 30}})
        self.assertEqual(code, 400)

    def test_commands(self) -> None:
        printer_id = self.announce()['id']
        code, command = self.desk('POST', f'/api/printers/{printer_id}/commands/', {'action': 'calibrate'})
        self.assertEqual(code, 201, command)
        code, _ = self.desk('POST', f'/api/printers/{printer_id}/commands/', {'action': 'rm -rf'})
        self.assertEqual(code, 400)
        # la machine la voit a sa prochaine annonce, la fait et rend le resultat
        self.assertEqual([row['action'] for row in self.announce()['commands']], ['calibrate'])
        code, done = self.machine('POST', f"/api/printers/me/commands/{command['id']}/done/",
                                  {'ok': True, 'reply': 'PRINT WIDTH 320'})
        self.assertEqual(code, 200, done)
        self.assertTrue(done['ok'])
        self.assertEqual(self.announce()['commands'], [])
        listed = self.desk('GET', '/api/printers/')[1]['printers'][0]['commands']
        self.assertEqual((listed[0]['action'], listed[0]['reply']), ('calibrate', 'PRINT WIDTH 320'))
        # une autre machine ne rend pas le resultat d'une operation qui n'est pas la sienne
        other = self.announce(remote=False)
        command = printers.request_command(other['id'], 'feed', 'M:M001')
        code, _ = self.machine('POST', f"/api/printers/me/commands/{command['id']}/done/", {'ok': True})
        self.assertEqual(code, 404)
        # operation jamais prise : abandonnee
        PrinterCommand.objects.filter(id=command['id']).update(
            created=timezone.now() - timedelta(minutes=printers.COMMAND_EXPIRY_MINUTES + 1))
        self.assertEqual(self.announce(remote=False)['commands'], [])

    def test_delete_admin_only(self) -> None:
        printer_id = self.announce()['id']
        code, _ = self.desk('DELETE', f'/api/printers/{printer_id}/')
        self.assertEqual(code, 403)
        self.user.role = Role.ADMIN
        self.user.save()
        code, _ = self.desk('DELETE', f'/api/printers/{printer_id}/')
        self.assertEqual(code, 204)
        self.assertFalse(Printer.objects.exists())
