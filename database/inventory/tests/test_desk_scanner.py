"""Web « bureau » : telephone-douchette (remote-scanner/) ouvert au bureau par le garde desk_user. Le poste ne change
pas (creation sans personne de connecte) ; sur le web, gestion et admin connectes par passkey seulement, et seulement
la session creee par ce bureau (cle desk_key). Le relais par WebSocket est teste dans test_live.py."""

from __future__ import annotations

import json
from typing import Any

from .. import web_sessions
from ..models import Passkey, Role, Secouristes
from ..remote_scanner import hub
from .base import ApiTestCase
from .test_web_sessions import FakeDevice


class DeskScannerTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        self.enabled = hub.enabled
        hub.enabled = True  # comme sous `manage.py serve`
        self.addCleanup(self.restore_hub)

    def restore_hub(self) -> None:
        hub.enabled = self.enabled
        for session_id in list(hub.sessions):
            hub.close(session_id, 'fin du test')

    def web(self, method: str, path: str, token: str | None = None, data: Any = None) -> tuple[int, Any]:
        extra = {'HTTP_X_QRPROTEC_SESSION': token} if token else {}
        response = self.client.generic(method, path, json.dumps(data) if data is not None else '',
                                       content_type='application/json', **extra)
        return response.status_code, response.json()

    def passkey_token(self, user: Secouristes | None = None, shared: bool = False) -> str:
        user = user or self.user
        Passkey.objects.get_or_create(user=user, credential_id=f'cred-{user.matricule}', defaults={'public_key': b'x'})
        session = web_sessions.open_session(user, 'passkey', self.phone.public, shared=shared)
        return web_sessions.access_token(session)

    def card_pin_token(self) -> str:
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100',
                                                      'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        return str(body['session'])

    def test_desk_creates_reads_and_closes_its_session(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/remote-scanner/', token, {'timeout_minutes': 30})
        self.assertEqual(code, 201, body)
        self.assertTrue(body['url'].startswith('https://example.com/scanner?'))
        self.assertEqual(body['timeout'], 30 * 60)
        session_id, desk_key = body['id'], body['desk_key']
        self.assertIsNotNone(hub.check_desk_key(session_id, desk_key))
        # le corps {"user": {"session"}} marche aussi
        code, _ = self.web('POST', '/api/remote-scanner/', None, {'user': {'matricule': 'M001', 'session': token}})
        self.assertEqual(code, 201)
        # lecture et fermeture : seulement avec la cle de ce bureau
        code, status = self.web('GET', f'/api/remote-scanner/{session_id}/?d={desk_key}', token)
        self.assertEqual((code, status['phone_connected']), (200, False))
        self.assertEqual(self.web('GET', f'/api/remote-scanner/{session_id}/?d=faux', token)[0], 404)
        self.assertEqual(self.web('DELETE', f'/api/remote-scanner/{session_id}/', token)[0], 404)
        code, closed = self.web('DELETE', f'/api/remote-scanner/{session_id}/?d={desk_key}', token)
        self.assertEqual((code, closed), (200, {'closed': True}))
        self.assertIsNone(hub.get(session_id))

    def test_refusals(self) -> None:
        # sans session, carte + PIN, secouriste ou chef, web partage
        code, body = self.web('POST', '/api/remote-scanner/', None, {})
        self.assertEqual((code, body['desk']), (403, 'login'))
        code, body = self.web('POST', '/api/remote-scanner/', self.card_pin_token(), {})
        self.assertEqual((code, body['desk'], body['passkey_required']), (403, 'passkey', True))
        code, body = self.web('POST', '/api/remote-scanner/', self.passkey_token(shared=True), {})
        self.assertEqual((code, body['desk']), (403, 'shared'))
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            code, body = self.web('POST', '/api/remote-scanner/', self.passkey_token(), {})
            self.assertEqual((code, body['desk']), (403, 'role'))
        self.assertFalse(hub.sessions)
        # la session d'un poste n'est pas lisible depuis le web, meme par un bureau autorise
        self.user.role = Role.ADMIN
        self.user.save()
        code, body = self.call('POST', '/api/remote-scanner/', {})
        self.assertEqual(code, 201)
        self.assertEqual(self.web('GET', f"/api/remote-scanner/{body['id']}/", self.passkey_token())[0], 404)

    def test_poste_unchanged(self) -> None:
        # poste : creation, lecture et fermeture sans personne de connecte, pas de cle de bureau
        code, body = self.call('POST', '/api/remote-scanner/', {'timeout_minutes': 5}, session=False)
        self.assertEqual(code, 201, body)
        self.assertNotIn('desk_key', body)
        code, status = self.call('GET', f"/api/remote-scanner/{body['id']}/", session=False)
        self.assertEqual((code, status['id']), (200, body['id']))
        code, closed = self.call('DELETE', f"/api/remote-scanner/{body['id']}/", session=False)
        self.assertEqual((code, closed), (200, {'closed': True}))

    def test_phone_check_stays_public(self) -> None:
        # check/ (page du telephone) passe avant remote-scanner/<session_id>/ sur l'API publique
        code, body = self.call('POST', '/api/remote-scanner/', {}, session=False)
        from urllib.parse import parse_qs, urlsplit
        key = parse_qs(urlsplit(body['url']).query)['k'][0]
        response = self.client.get(f"/api/remote-scanner/check/?s={body['id']}&k={key}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['open'], True)
