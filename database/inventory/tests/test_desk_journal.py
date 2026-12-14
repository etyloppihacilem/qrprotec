"""Web « bureau » (branche total_web) : écran Journal, annulation d'une opération (operations/<id>/cancel/) ouverte
au web sur un ordinateur aux admins connectés par passkey (garde desk_user). Mêmes refus qu'au poste ; le poste ne
change pas. Voir docs/technique/web-bureau.md."""

from __future__ import annotations

import json
from typing import Any

from .. import views, web_sessions
from ..models import Operation, Passkey, Role, Secouristes, WebSession
from .base import ApiTestCase
from .test_web_sessions import FakeDevice


class DeskJournalTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.ADMIN
        self.user.set_pin('432100')
        self.user.save()
        # une operation annulable : lot marque utilise depuis le web
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/used/',
                               {'user': {'matricule': 'M001', 'key': self.user.new_key}}, local=False)
        self.assertEqual(code, 200, body)
        self.used = Operation.objects.filter(kind='lot_used').latest('id')

    # --- aides -------------------------------------------------------------------------------------------------

    def passkey_token(self, shared: bool = False) -> str:
        """Jeton court d'une session web ouverte avec une passkey (comme apres views.passkey_login)."""
        Passkey.objects.get_or_create(user=self.user, credential_id=f'cred-{self.user.matricule}',
                                      defaults={'public_key': b'x'})
        session = web_sessions.open_session(self.user, 'passkey', self.phone.public, shared=shared)
        return web_sessions.access_token(session)

    def card_pin_token(self) -> str:
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100',
                                                      'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        return str(body['session'])

    def preview(self, operation: Operation, token: str | None) -> tuple[int, Any]:
        """Apercu (GET) depuis le bureau : jeton dans l'en-tete X-QRProtec-Session."""
        extra = {'HTTP_X_QRPROTEC_SESSION': token} if token else {}
        response = self.client.get(f'/api/operations/{operation.id}/cancel/', **extra)
        return response.status_code, response.json()

    def cancel(self, operation: Operation, token: str | None, reason: str = 'Bouton appuyé par erreur') -> tuple[int, Any]:
        """Annulation (POST) depuis le bureau : identifiants dans le corps, comme deskApi du web."""
        data = {'reason': reason, 'user': {'matricule': self.user.matricule, 'session': token}}
        response = self.client.post(f'/api/operations/{operation.id}/cancel/', json.dumps(data),
                                    content_type='application/json')
        return response.status_code, response.json()

    def set_role(self, role: str) -> None:
        self.user.role = role
        self.user.save()

    def assertNotCancelled(self) -> None:
        self.used.refresh_from_db()
        self.assertIsNone(self.used.cancelled_by_id)
        self.lot.refresh_from_db()
        self.assertEqual(self.lot.outings, 1)

    # --- accord -----------------------------------------------------------------------------------------------

    def test_admin_with_passkey_cancels(self) -> None:
        token = self.passkey_token()
        code, body = self.preview(self.used, token)
        self.assertEqual(code, 200, body)
        self.assertEqual((body['operation']['id'], body['together'], body['dependents']), (self.used.id, [], []))
        code, line = self.cancel(self.used, token)
        self.assertEqual(code, 200, line)
        self.assertEqual(line['kind'], 'cancel')
        self.assertEqual(line['by'], 'M:M001')
        self.assertIn('Bouton appuyé par erreur', line['summary'])
        self.assertIn('passkey', line['details']['auth'].lower())
        self.used.refresh_from_db()
        self.assertEqual(self.used.cancelled_by_id, line['id'])
        self.lot.refresh_from_db()
        self.assertEqual(self.lot.outings, 0)
        # journal lu par le bureau : la ligne marquee annulee, avec le motif ; l'annulation s'annule a son tour
        response = self.client.get('/api/operations/?facets=1', HTTP_X_QRPROTEC_SESSION=token)
        rows = {row['id']: row for row in response.json()['operations']}
        self.assertEqual(rows[self.used.id]['cancelled']['reason'], 'Bouton appuyé par erreur')
        code, again = self.cancel(Operation.objects.get(id=line['id']), token, 'Finalement utilisé')
        self.assertEqual(code, 200, again)
        self.lot.refresh_from_db()
        self.assertEqual(self.lot.outings, 1)

    # --- memes refus qu'au poste --------------------------------------------------------------------------------

    def test_same_refusals_as_the_poste(self) -> None:
        token = self.passkey_token()
        code, body = self.cancel(self.used, token, '   ')
        self.assertEqual((code, body['error']), (400, "Un motif est obligatoire pour annuler une opération"))
        self.assertEqual(self.cancel(self.used, token)[0], 200)
        code, body = self.preview(self.used, token)
        self.assertEqual((code, body['error']), (400, 'Opération déjà annulée'))
        self.assertEqual(self.cancel(self.used, token)[0], 400)
        # connexions jamais annulables
        self.card_pin_token()
        login = Operation.objects.filter(kind='login').latest('id')
        for code, body in (self.preview(login, token), self.cancel(login, token)):
            self.assertEqual((code, body['error']), (400, "Une connexion ne s'annule pas"))

    # --- refus du garde ---------------------------------------------------------------------------------------

    def test_gestion_refused_keeps_desk(self) -> None:
        self.set_role(Role.GESTION)
        token = self.passkey_token()
        for code, body in (self.preview(self.used, token), self.cancel(self.used, token)):
            self.assertEqual((code, body['desk'], body['error']), (403, 'role', "Réservé aux administrateurs"))
        self.assertNotCancelled()
        # le journal reste lisible en gestion
        self.assertEqual(self.client.get('/api/operations/', HTTP_X_QRPROTEC_SESSION=token).status_code, 200)

    def test_secouriste_and_chef_refused(self) -> None:
        for role in (Role.NORMAL, Role.CHEF):
            self.set_role(role)
            token = self.passkey_token()
            for code, body in (self.preview(self.used, token), self.cancel(self.used, token)):
                self.assertEqual((code, body['desk']), (403, 'role'), role)
        self.assertNotCancelled()

    def test_without_passkey_refused(self) -> None:
        for token in (None, self.card_pin_token()):
            for code, body in (self.preview(self.used, token), self.cancel(self.used, token)):
                self.assertEqual(code, 403, body)
                self.assertEqual(body['desk'], 'login' if token is None else 'passkey')
        self.assertNotCancelled()

    def test_shared_web_refused(self) -> None:
        token = self.passkey_token(shared=True)
        for code, body in (self.preview(self.used, token), self.cancel(self.used, token)):
            self.assertEqual((code, body['desk']), (403, 'shared'))
        self.assertNotCancelled()

    def test_session_of_someone_else_refused(self) -> None:
        token = self.passkey_token()
        data = {'reason': 'x', 'user': {'matricule': 'P001', 'session': token}}
        response = self.client.post(f'/api/operations/{self.used.id}/cancel/', json.dumps(data),
                                    content_type='application/json')
        self.assertEqual((response.status_code, response.json()['desk']), (403, 'login'))
        self.assertNotCancelled()

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        code, body = self.call('GET', f'/api/operations/{self.used.id}/cancel/')  # admin connecte au poste
        self.assertEqual(code, 200, body)
        # gestion au poste : refus comme avant, sans raison du bureau
        other = Secouristes(matricule='G001', nom='Martin', prenom='Paul', role=Role.GESTION)
        other.renew_key()
        other.save()
        code, body = self.call('POST', f'/api/operations/{self.used.id}/cancel/', {'reason': 'x'},
                               session=views.session_token(other))
        self.assertEqual((code, body['error']), (403, "Réservé aux administrateurs"))
        self.assertNotIn('desk', body)
        code, line = self.call('POST', f'/api/operations/{self.used.id}/cancel/', {'reason': 'Erreur'})
        self.assertEqual(code, 200, line)
        self.assertEqual(WebSession.objects.count(), 0)
