"""Web « bureau » (branche total_web) : garde desk_user des routes du poste ouvertes au web sur un ordinateur
(urls.desk_patterns) et route me/desk/. Gestion et admin connectes par passkey seulement, verification de moins de
12 h, jamais sur un web partage ; le poste ne change pas. Voir docs/technique/web-bureau.md."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

from django.utils import timezone

from .. import views, web_sessions
from ..models import FrontKey, Passkey, Role, Secouristes, WebSession
from .base import LOCAL, ApiTestCase
from .test_web_sessions import FakeDevice

# routes de desk_patterns ouvertes en lecture dans cette PR
DESK_READS = ('/api/items/', '/api/item-types/', '/api/lot-types/', '/api/operations/')
PASSKEY_MESSAGE = "Connectez-vous avec votre passkey pour ouvrir cet écran"


class DeskAccessTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()

    # --- aides -------------------------------------------------------------------------------------------------

    def web(self, method: str, path: str, token: str | None = None, data: Any = None) -> tuple[int, Any]:
        """Requete du web (API publique), jeton dans l'en-tete X-QRProtec-Session comme le fera le bureau."""
        extra = {'HTTP_X_QRPROTEC_SESSION': token} if token else {}
        response = self.client.generic(method, path, json.dumps(data) if data is not None else '',
                                       content_type='application/json', **extra)
        return response.status_code, response.json()

    def passkey_token(self, user: Secouristes | None = None, shared: bool = False) -> str:
        """Jeton court d'une session web ouverte avec une passkey (comme apres views.passkey_login)."""
        user = user or self.user
        Passkey.objects.get_or_create(user=user, credential_id=f'cred-{user.matricule}', defaults={'public_key': b'x'})
        session = web_sessions.open_session(user, 'passkey', self.phone.public, shared=shared)
        return web_sessions.access_token(session)

    def card_pin_token(self) -> str:
        """Vraie connexion du web par carte + PIN, session liee a l'appareil."""
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100',
                                                      'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(WebSession.objects.get(pk=body['device_session']['id']).method, 'card_pin')
        return str(body['session'])

    def assertRefused(self, path: str, token: str | None, reason: str, message: str | None = None) -> dict[str, Any]:
        code, body = self.web('GET', path, token)
        self.assertEqual(code, 403, body)
        self.assertEqual(body['desk'], reason, body)
        if message is not None:
            self.assertEqual(body['error'], message)
        return body

    # --- accord -----------------------------------------------------------------------------------------------

    def test_gestion_and_admin_with_passkey_read(self) -> None:
        self.create(self.compresses, self.today + timedelta(days=90), 3)
        for role in (Role.GESTION, Role.ADMIN):
            self.user.role = role
            self.user.save()
            token = self.passkey_token()
            for path in DESK_READS:
                code, body = self.web('GET', path, token)
                self.assertEqual(code, 200, (role, path, body))
            code, body = self.web('GET', '/api/items/', token)
            self.assertEqual(len(body), 3)
            code, body = self.web('GET', '/api/item-types/', token)
            self.assertEqual({row['type'] for row in body}, {'compre', 'garrot'})

    def test_session_in_the_body_works_too(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/me/desk/', data={'user': {'matricule': 'M001', 'session': token}})
        self.assertEqual(code, 200, body)
        self.assertTrue(body['allowed'], body)
        # jeton d'un autre que le matricule annonce : refuse
        code, body = self.web('POST', '/api/me/desk/', data={'user': {'matricule': 'P001', 'session': token}})
        self.assertEqual((body['allowed'], body['reason']), (False, 'login'))

    def test_legacy_12h_passkey_token(self) -> None:
        # jeton de session passkey de 12 h (navigateur sans cle d'appareil) : ouvert avec une passkey, verifie
        self.assertEqual(self.web('GET', '/api/items/', views.session_token(self.user, passkey=True))[0], 200)
        self.assertRefused('/api/items/', views.session_token(self.user), 'passkey', PASSKEY_MESSAGE)

    # --- refus ------------------------------------------------------------------------------------------------

    def test_card_pin_refused_with_passkey_message(self) -> None:
        token = self.card_pin_token()
        for path in DESK_READS:
            body = self.assertRefused(path, token, 'passkey', PASSKEY_MESSAGE)
            self.assertTrue(body['passkey_required'])
            self.assertNotIn('verify_required', body)

    def test_name_pin_refused(self) -> None:
        code, body = self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '432100',
                                                           'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        self.assertRefused('/api/items/', body['session'], 'passkey', PASSKEY_MESSAGE)

    def test_without_session(self) -> None:
        for token in (None, 'pas un jeton'):
            body = self.assertRefused('/api/operations/', token, 'login', PASSKEY_MESSAGE)
            self.assertTrue(body['login_required'])
            self.assertTrue(body['passkey_required'])

    def test_secouriste_and_chef_refused(self) -> None:
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            body = self.assertRefused('/api/items/', self.passkey_token(), 'role', "Réservé aux rôles gestion et admin")
            self.assertNotIn('passkey_required', body)

    def test_shared_web_refused(self) -> None:
        body = self.assertRefused('/api/items/', self.passkey_token(shared=True), 'shared')
        self.assertNotIn('passkey_required', body)

    def test_verification_older_than_12h(self) -> None:
        token = self.passkey_token()
        WebSession.objects.update(verified_until=timezone.now() - timedelta(minutes=1))
        body = self.assertRefused('/api/items/', token, 'verify')
        self.assertTrue(body['verify_required'])
        self.assertTrue(body['pin_required'])
        web_sessions.verify(WebSession.objects.get())  # auth/verify/ : passkey (ou PIN) confirmes
        self.assertEqual(self.web('GET', '/api/items/', token)[0], 200)

    def test_ended_session_refused(self) -> None:
        token = self.passkey_token()
        self.user.renew_key()  # badge renouvele : toutes les sessions tombent
        self.user.save()
        self.assertRefused('/api/items/', token, 'login')

    def test_writes_stay_at_the_poste(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/item-types/', token, {'type': 'bandeX', 'name': 'Bandes'})
        self.assertEqual(code, 403, body)
        code, body = self.web('POST', '/api/lot-types/', token, {'type': 'sacO2X', 'name': 'Sac O2'})
        self.assertEqual(code, 403, body)
        self.assertEqual(len(self.web('GET', '/api/item-types/', token)[1]), 2)
        # routes du poste pas encore ouvertes : toujours absentes de l'API publique
        for path in ('/api/users/', '/api/stock/', '/api/item-types/compre/'):
            self.assertEqual(self.client.get(path, HTTP_X_QRPROTEC_SESSION=token).status_code, 404, path)

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        for path in DESK_READS:
            code, body = self.call('GET', path)  # admin connecte au poste
            self.assertEqual(code, 200, (path, body))
        # personne de connecte : types lisibles comme avant, items et journal demandent le badge
        for path in ('/api/item-types/', '/api/lot-types/'):
            self.assertEqual(self.call('GET', path, session=False)[0], 200)
        for path in ('/api/items/', '/api/operations/'):
            code, body = self.call('GET', path, session=False)
            self.assertEqual((code, body['error']), (403, "Scannez votre badge pour continuer"))
            self.assertNotIn('desk', body)
        # secouriste connecte au poste : refuse comme avant (carte + PIN suffit au poste, pas de passkey)
        other = Secouristes(matricule='S001', nom='Martin', prenom='Paul')
        other.renew_key()
        other.save()
        secouriste = views.session_token(other)
        code, body = self.call('GET', '/api/items/', session=secouriste)
        self.assertEqual((code, body['error']), (403, "Réservé aux rôles gestion et admin"))
        self.assertEqual(self.call('GET', '/api/items/', session=views.session_token(self.user))[0], 200)
        # ecritures du poste inchangees
        code, body = self.call('POST', '/api/item-types/', {'type': 'bandeX', 'name': 'Bandes'})
        self.assertEqual(code, 201, body)

    def test_poste_card_pin_still_enough(self) -> None:
        token = self.card_pin_poste()
        response = self.client.get('/api/items/', **{**LOCAL, 'HTTP_X_QRPROTEC_SESSION': token})
        self.assertEqual(response.status_code, 200)
        # poste distant (cle de front) : idem
        _, key = FrontKey.create('bureau-tech')
        remote = {'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1', 'HTTP_X_QRPROTEC_KEY': key}
        for path in DESK_READS:
            response = self.client.get(path, **remote, HTTP_X_QRPROTEC_SESSION=token)
            self.assertEqual(response.status_code, 200, path)

    def card_pin_poste(self) -> str:
        """Connexion au poste par carte + PIN : jeton de 12 h, pas de passkey, suffit au poste."""
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100'})
        self.assertEqual(code, 200, body)
        return str(body['session'])

    # --- me/desk/ ---------------------------------------------------------------------------------------------

    def test_me_desk(self) -> None:
        code, body = self.web('GET', '/api/me/desk/', self.passkey_token())
        self.assertEqual(code, 200)
        self.assertEqual((body['allowed'], body['reason'], body['role'], body['has_passkey']),
                         (True, None, 'gestion', True))
        Passkey.objects.all().delete()
        code, body = self.web('GET', '/api/me/desk/', self.card_pin_token())
        self.assertEqual(code, 200)
        self.assertEqual((body['allowed'], body['reason'], body['message'], body['passkey_required'],
                          body['has_passkey'], body['role']), (False, 'passkey', PASSKEY_MESSAGE, True, False, 'gestion'))
        code, body = self.web('GET', '/api/me/desk/')
        self.assertEqual((code, body['allowed'], body['reason'], body['role']), (200, False, 'login', None))
        # poste : droit si gestion ou admin connecte
        code, body = self.call('GET', '/api/me/desk/')
        self.assertEqual((code, body['allowed'], body['role']), (200, True, 'admin'))
        code, body = self.call('GET', '/api/me/desk/', session=False)
        self.assertEqual((body['allowed'], body['reason']), (False, 'login'))
