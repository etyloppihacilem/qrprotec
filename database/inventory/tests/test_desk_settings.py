"""Web « bureau », écrans Administration et Impression (total_web, prompt 13) : règles du serveur et notifications
(admins ; modifier les règles est une action sensible), compteur d'impressions et consommables (gestion et admin),
documentation docs/ en lecture (admins). Routes du poste ouvertes au web par desk_user ; le poste ne change pas.
Voir docs/technique/web-bureau.md."""

from __future__ import annotations

from typing import Any

from ..models import ConsumableRef, LabelLoss, Operation, OperationKind, Role, ServerSettings
from ..views import bureau_docs
from .base import ApiTestCase
from . import test_desk_access
from . import test_desk_users
from .test_web_sessions import FakeDevice

REF = {'kind': 'labels', 'name': 'Vélin 40 x 30', 'supplier': 'Fournisseur', 'width_mm': 40, 'height_mm': 30,
       'support': 'direct', 'per_roll': 1000, 'per_box': 4, 'box_price': '57.00'}
LOSS = {'width_mm': 40, 'height_mm': 30, 'support': 'direct', 'count': 3, 'reason': 'calibration'}


class DeskSettingsTests(ApiTestCase):
    web = test_desk_access.DeskAccessTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token
    send = test_desk_users.DeskUsersTests.send
    make_old = test_desk_users.DeskUsersTests.make_old
    request = test_desk_users.DeskUsersTests.request

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.ADMIN
        self.user.set_pin('432100')
        self.user.save()

    def set_role(self, role: str) -> None:
        self.user.role = role
        self.user.save()

    def admin_routes(self) -> list[tuple[str, str, dict[str, Any] | None]]:
        return [
            ('GET', '/api/server-settings/', None),
            ('PATCH', '/api/server-settings/', {'guest_hours': 24}),
            ('GET', '/api/notifications/', None),
            ('PATCH', '/api/notifications/', {'key_expiry_warning_days': 20}),
            ('GET', '/api/docs/', None),
            ('GET', '/api/docs/README.md', None),
        ]

    def gestion_routes(self) -> list[tuple[str, str, dict[str, Any] | None]]:
        ref = ConsumableRef.objects.order_by('id').first()
        ref_id = ref.id if ref else 0
        return [
            ('GET', '/api/print-counts/', None),
            ('GET', '/api/consumables/', None),
            ('PATCH', '/api/consumables/', {'alert_days': 45}),
            ('POST', '/api/consumables/refs/', REF),
            ('PATCH', f'/api/consumables/refs/{ref_id}/', {**REF, 'name': 'Vélin 40 x 30 (bis)'}),
            ('POST', '/api/consumables/moves/', {'ref': ref_id, 'kind': 'reception', 'boxes': 1, 'rolls': 0, 'loose': 0}),
            ('POST', '/api/consumables/losses/', LOSS),
        ]

    def with_ref(self) -> None:
        self.assertEqual(self.call('POST', '/api/consumables/refs/', REF)[0], 201)

    # --- accord -----------------------------------------------------------------------------------------------

    def test_admin_with_passkey(self) -> None:
        self.with_ref()
        token = self.passkey_token()
        for method, path, data in self.admin_routes() + self.gestion_routes():
            code, body = self.request(method, path, token, data)
            self.assertIn(code, (200, 201), (path, body))
        self.assertEqual(ServerSettings.get().guest_hours, 24)
        self.assertEqual(ServerSettings.get().consumable_alert_days, 45)
        # journal : au nom de la personne du bureau
        operation = Operation.objects.filter(kind=OperationKind.SETTINGS).order_by('-id').first()
        assert operation is not None
        self.assertEqual(operation.by, f'M:{self.user.matricule}')
        loss = LabelLoss.objects.get()
        self.assertEqual((loss.by, loss.front), (f'M:{self.user.matricule}', 'bureau (web)'))

    def test_same_answers_as_the_poste(self) -> None:
        self.with_ref()
        token = self.passkey_token()
        for path in ('/api/server-settings/', '/api/notifications/', '/api/print-counts/', '/api/consumables/'):
            self.assertEqual(self.web('GET', path, token)[1], self.call('GET', path)[1], path)

    def test_gestion_reads_and_writes_consumables_only(self) -> None:
        self.with_ref()
        self.set_role(Role.GESTION)
        token = self.passkey_token()
        for method, path, data in self.gestion_routes():
            code, body = self.request(method, path, token, data)
            self.assertIn(code, (200, 201), (path, body))
        for method, path, data in self.admin_routes():
            code, body = self.request(method, path, token, data)
            self.assertEqual((code, body.get('desk')), (403, 'role'), (path, body))
        self.assertEqual(ServerSettings.get().guest_hours, 48)

    def test_server_rules_are_sensitive(self) -> None:
        token = self.passkey_token()
        self.make_old(token)
        self.assertEqual(self.web('GET', '/api/server-settings/', token)[0], 200)
        code, body = self.send('PATCH', '/api/server-settings/', token, {'declared_identity': True})
        self.assertEqual((code, body.get('desk'), body.get('sensitive')), (403, 'verify', True), body)
        self.assertFalse(ServerSettings.get().declared_identity)
        # notifications et consommables : pas sensibles
        self.assertEqual(self.send('PATCH', '/api/notifications/', token, {'key_expiry_warning_days': 10})[0], 200)
        self.assertEqual(self.send('PATCH', '/api/consumables/', token, {'alert_days': 30})[0], 200)

    def test_print_counts_still_sent_by_the_postes_only(self) -> None:
        token = self.passkey_token()
        counts = [{'day': self.today.isoformat(), 'width_mm': 40, 'height_mm': 30, 'support': 'direct', 'count': 5}]
        code, body = self.send('POST', '/api/print-counts/', token, {'batch': 'web-1', 'counts': counts})
        self.assertEqual((code, body['error']), (403, 'Réservé aux postes'), body)
        self.assertEqual(self.web('GET', '/api/print-counts/', token)[1]['total'], 0)

    # --- documentation ----------------------------------------------------------------------------------------

    def test_docs_pages(self) -> None:
        token = self.passkey_token()
        code, body = self.web('GET', '/api/docs/', token)
        self.assertEqual(code, 200, body)
        self.assertTrue(body['available'])
        paths = [page['path'] for page in body['pages']]
        self.assertEqual(paths[0], 'README.md')
        self.assertIn('technique/web-bureau.md', paths)
        self.assertFalse(any(path.startswith('pdf/') for path in paths))
        code, page = self.web('GET', '/api/docs/technique/web-bureau.md', token)
        self.assertEqual(code, 200, page)
        self.assertTrue(page['text'].startswith('# '))
        self.assertEqual(page['title'], page['text'].splitlines()[0][2:].strip())
        # rien en dehors des pages de docs/
        for path in ('../README.md', 'technique/../../CLAUDE.md', '%2e%2e/CLAUDE.md', 'pdf/print.css', 'nope.md',
                     'technique', '/etc/passwd'):
            code, body = self.web('GET', f'/api/docs/{path}', token)
            self.assertEqual(code, 404, (path, body))

    def test_docs_missing_on_the_server(self) -> None:
        before = bureau_docs.DOCS_DIR
        bureau_docs.DOCS_DIR = before / 'absent'
        self.addCleanup(setattr, bureau_docs, 'DOCS_DIR', before)
        token = self.passkey_token()
        self.assertEqual(self.web('GET', '/api/docs/', token)[1], {'pages': [], 'available': False})
        self.assertEqual(self.web('GET', '/api/docs/README.md', token)[0], 404)

    # --- refus ------------------------------------------------------------------------------------------------

    def test_refusals(self) -> None:
        self.with_ref()
        card_pin = self.card_pin_token()
        shared = self.passkey_token(shared=True)
        for method, path, data in self.admin_routes() + self.gestion_routes():
            for token, reason in ((None, 'login'), ('pas un jeton', 'login'), (card_pin, 'passkey'), (shared, 'shared')):
                code, body = self.request(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, reason), (path, reason, body))
        self.assertEqual(ConsumableRef.objects.count(), 1)
        self.assertFalse(LabelLoss.objects.exists())
        self.assertEqual(ServerSettings.get().guest_hours, 48)

    def test_secouriste_and_chef_refused(self) -> None:
        self.with_ref()
        for role in (Role.NORMAL, Role.CHEF):
            self.set_role(role)
            token = self.passkey_token()
            for method, path, data in self.admin_routes() + self.gestion_routes():
                code, body = self.request(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, 'role'), (role, path, body))
        self.assertEqual(ConsumableRef.objects.count(), 1)

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        self.with_ref()
        for method, path, data in self.admin_routes() + self.gestion_routes():
            code, body = self.call(method, path, data)  # admin connecte au poste
            self.assertIn(code, (200, 201), (path, body))
        loss = LabelLoss.objects.get()
        self.assertEqual(loss.by, 'M:P001')
        for method, path, data in self.admin_routes() + self.gestion_routes():
            code, body = self.call(method, path, data, session=False)
            self.assertEqual((code, body['error']), (403, 'Scannez votre badge pour continuer'), path)
            self.assertNotIn('desk', body)
