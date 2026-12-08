"""Connexions du front web liees a l'appareil (web_sessions.py) : cle de l'appareil a la connexion, jeton court
renouvele par une preuve signee, durees selon le moyen de connexion, PIN redemande pour l'outil de debug apres
12 h, deconnexion, appareils connectes, passage des appareils deja connectes, poste inchange."""

from __future__ import annotations

import base64
import time
from datetime import timedelta
from typing import Any
from unittest import mock

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from django.core import signing
from django.core.cache import cache
from django.utils import timezone

from .. import views, web_sessions
from ..models import Operation, Role, ServerSettings, WebSession
from .base import ApiTestCase


class FakeDevice:
    """Navigateur : cle P-256 « non exportable » (ici, seulement la publique sort), preuves signees comme WebCrypto
    (signature r || s brute, en base64url)."""

    def __init__(self) -> None:
        self.key = ec.generate_private_key(ec.SECP256R1())

    @property
    def public(self) -> str:
        der = self.key.public_key().public_bytes(serialization.Encoding.DER,
                                                 serialization.PublicFormat.SubjectPublicKeyInfo)
        return base64.b64encode(der).decode()

    def proof(self, session_id: str, at: int | None = None) -> dict[str, Any]:
        at = int(time.time() * 1000) if at is None else at
        r, s = decode_dss_signature(self.key.sign(web_sessions.proof_message(session_id, at),
                                                  ec.ECDSA(hashes.SHA256())))
        raw = r.to_bytes(32, 'big') + s.to_bytes(32, 'big')
        return {'id': session_id, 'at': at, 'sig': base64.urlsafe_b64encode(raw).decode().rstrip('=')}


class WebSessionBase(ApiTestCase):
    """Connexions du web liees a l'appareil : telephone, carte ou nom + PIN, preuves."""

    def setUp(self) -> None:
        super().setUp()
        cache.clear()
        self.user.set_pin('432100')
        self.user.pin_at_login = False  # PIN seulement pour la connexion par nom : la carte seule connecte
        self.user.save()
        self.phone = FakeDevice()

    def card_login(self, user: Any = None, **extra: Any) -> tuple[int, dict[str, Any]]:
        user = user or self.user
        return self.call('POST', '/api/auth/', {'matricule': user.matricule, 'key': user.new_key,
                                                'device_key': self.phone.public, **extra}, local=False)

    def name_login(self, **extra: Any) -> tuple[int, dict[str, Any]]:
        return self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '432100',
                                                     'device_key': self.phone.public, **extra}, local=False)

    def refresh(self, session_id: str, at: int | None = None, device: FakeDevice | None = None
                ) -> tuple[int, dict[str, Any]]:
        return self.call('POST', '/api/auth/refresh/', (device or self.phone).proof(session_id, at), local=False)

    def creds(self, body: dict[str, Any], matricule: str = 'M001') -> dict[str, str]:
        return {'matricule': matricule, 'session': body['session']}

    def manager(self, pin_at_login: bool = True) -> Any:
        manager = self.user
        manager.role = Role.GESTION
        manager.pin_at_login = pin_at_login
        manager.save()
        return manager



class WebSessionTests(WebSessionBase):

    def test_card_login_keeps_no_card_key(self) -> None:
        code, body = self.card_login()
        self.assertEqual(code, 200, body)
        session = WebSession.objects.get()
        self.assertEqual(body['device_session']['id'], session.pk)
        self.assertEqual(session.method, 'card')  # PIN pas demande apres la carte (role normal, case decochee)
        self.assertIsNone(session.expires)       # carte seule : tant que le badge vaut, comme avant
        self.assertIsNone(session.idle_expires)
        # le jeton court suffit comme identifiant, sans la cle de la carte
        code, _ = self.call('POST', '/api/verifs/recent/', {'user': self.creds(body)}, local=False)
        self.assertEqual(code, 200)
        self.assertIsNotNone(views.credentials_user(self.creds(body)))

    def test_durations_by_method(self) -> None:
        now = timezone.now()
        _, body = self.name_login()
        session = WebSession.objects.get(pk=body['device_session']['id'])
        self.assertEqual(session.method, 'name_pin')
        self.assertAlmostEqual((session.expires - now).total_seconds(), 30 * 86400, delta=60)
        self.assertAlmostEqual((session.idle_expires - now).total_seconds(), 7 * 86400, delta=60)
        self.manager()
        self.phone = FakeDevice()
        _, body = self.card_login(pin='432100')
        session = WebSession.objects.get(pk=body['device_session']['id'])
        self.assertEqual(session.method, 'card_pin')
        self.assertAlmostEqual((session.expires - now).total_seconds(), 90 * 86400, delta=60)
        self.assertAlmostEqual((session.idle_expires - now).total_seconds(), 30 * 86400, delta=60)
        self.assertAlmostEqual((session.verified_until - now).total_seconds(), 12 * 3600, delta=60)
        # « Web partagé » : 1 h sans utilisation, en plus
        self.phone = FakeDevice()
        _, body = self.card_login(pin='432100', shared=True)
        session = WebSession.objects.get(pk=body['device_session']['id'])
        self.assertTrue(session.shared)
        self.assertAlmostEqual((session.idle_expires - now).total_seconds(), 3600, delta=60)

    def test_server_rules_change_durations(self) -> None:
        code, body = self.call('PATCH', '/api/server-settings/', {'web_session_pin_idle_days': 3,
                                                                  'web_session_pin_max_days': 10})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['web_session_pin_max_days'], 10)
        code, body = self.call('PATCH', '/api/server-settings/', {'web_session_strong_idle_days': 100})
        self.assertEqual(code, 400)  # sans utilisation plus long que la duree maximale (90)
        now = timezone.now()
        _, body = self.name_login()
        session = WebSession.objects.get(pk=body['device_session']['id'])
        self.assertAlmostEqual((session.expires - now).total_seconds(), 10 * 86400, delta=60)
        self.assertAlmostEqual((session.idle_expires - now).total_seconds(), 3 * 86400, delta=60)

    def test_refresh_needs_the_device_key(self) -> None:
        _, body = self.name_login()
        session_id = body['device_session']['id']
        code, fresh = self.refresh(session_id)
        self.assertEqual(code, 200, fresh)
        self.assertEqual(fresh['user']['matricule'], 'M001')
        self.assertIsNotNone(views.credentials_user(self.creds(fresh)))
        # un autre appareil (identifiant copie sans la cle) : refuse, et la session est consideree comme finie
        code, refused = self.refresh(session_id, device=FakeDevice())
        self.assertEqual(code, 401)
        self.assertTrue(refused['session_ended'])
        # preuve rejouee ou plus ancienne : a refaire (deux onglets)
        proof = self.phone.proof(session_id)
        self.assertEqual(self.call('POST', '/api/auth/refresh/', proof, local=False)[0], 200)
        code, retry = self.call('POST', '/api/auth/refresh/', proof, local=False)
        self.assertEqual(code, 409)
        self.assertTrue(retry['proof_retry'])
        # heure trop loin de celle du serveur
        self.assertEqual(self.refresh(session_id, int(time.time() * 1000) + 10 * 60 * 1000)[0], 401)

    def test_access_token_is_short(self) -> None:
        _, body = self.name_login()
        token = body['session']
        self.assertIsNotNone(views.credentials_user(self.creds(body)))
        later = time.time() + web_sessions.ACCESS_MAX_AGE + 5
        with mock.patch('django.core.signing.time.time', return_value=later):
            self.assertIsNone(views.credentials_user({'matricule': 'M001', 'session': token}))

    def test_idle_and_absolute_end(self) -> None:
        _, body = self.name_login()
        session = WebSession.objects.get(pk=body['device_session']['id'])
        session.idle_expires = timezone.now() - timedelta(seconds=1)
        session.save()
        self.assertIsNone(views.credentials_user(self.creds(body)))  # jeton court encore signe, session finie
        code, refused = self.refresh(session.pk)
        self.assertEqual(code, 401)
        self.assertIn('sans utilisation', refused['error'])
        self.assertFalse(WebSession.objects.filter(pk=session.pk).exists())
        # utilisee : l'inactivite repart de zero
        self.phone = FakeDevice()
        _, body = self.name_login()
        session = WebSession.objects.get(pk=body['device_session']['id'])
        WebSession.objects.filter(pk=session.pk).update(idle_expires=timezone.now() + timedelta(days=1))
        self.assertEqual(self.refresh(session.pk)[0], 200)
        session.refresh_from_db()
        self.assertGreater(session.idle_expires, timezone.now() + timedelta(days=6))
        session.expires = timezone.now() - timedelta(seconds=1)
        session.save()
        self.assertEqual(self.refresh(session.pk)[0], 401)

    def test_badge_renewal_and_pin_block_end_sessions(self) -> None:
        _, body = self.name_login()
        self.user.renew_key()
        self.user.save()
        self.assertIsNone(views.credentials_user(self.creds(body)))
        self.assertEqual(self.refresh(body['device_session']['id'])[0], 401)
        self.phone = FakeDevice()
        _, body = self.card_login()
        self.user.pin_blocked = timezone.now()
        self.user.save()
        self.assertIsNone(views.credentials_user(self.creds(body)))

    def expire_verification(self) -> None:
        WebSession.objects.update(verified_until=timezone.now() - timedelta(seconds=1))

    def test_management_never_asks_the_pin_again(self) -> None:
        # Hippolyte, 2026-12-02 : gestion et admin ne redemandent rien, seulement l'outil de debug
        self.manager()
        _, body = self.card_login(pin='432100')
        self.expire_verification()
        creds = self.creds(body)
        self.assertEqual(self.call('POST', '/api/stock/summary/', {'user': creds}, local=False)[0], 200)
        self.assertEqual(self.call('POST', '/api/verifs/recent/', {'user': creds}, local=False)[0], 200)

    def test_debug_tool_asks_the_pin_again_after_12h(self) -> None:
        self.user.role = Role.ADMIN
        self.user.save()
        _, body = self.card_login(pin='432100')
        self.assertEqual(WebSession.objects.get().method, 'card_pin')
        creds = self.creds(body)
        self.assertEqual(self.call('POST', '/api/debug/codes/', {'user': creds}, local=False)[0], 200)
        self.expire_verification()
        self.assertEqual(self.call('POST', '/api/stock/summary/', {'user': creds}, local=False)[0], 200)
        for path in ('/api/debug/codes/', '/api/debug/guest-cards/', '/api/debug/ux/', '/api/debug/server/'):
            code, refused = self.call('POST', path, {'user': creds}, local=False)
            self.assertEqual(code, 403, path)
            self.assertTrue(refused['verify_required'], path)
        code, refused = self.call('POST', '/api/debug/temp-login/', {'user': creds, 'matricule': 'P001'}, local=False)
        self.assertTrue(refused['verify_required'])
        code, refused = self.call('POST', '/api/pin-reset/', {'user': creds, 'matricule': 'P001', 'token': 'x'},
                                  local=False)
        self.assertTrue(refused['verify_required'])  # deblocage du PIN d'un autre : meme controle
        code, refused = self.call('POST', '/api/auth/verify/', {'user': creds, 'pin': '999999'}, local=False)
        self.assertEqual(code, 403)
        self.user.refresh_from_db()
        self.assertEqual(self.user.pin_failures, 1)  # compte comme un essai faux
        code, verified = self.call('POST', '/api/auth/verify/', {'user': creds, 'pin': '432100'}, local=False)
        self.assertEqual(code, 200, verified)
        self.assertEqual(self.call('POST', '/api/debug/codes/', {'user': self.creds(verified)}, local=False)[0], 200)

    def test_legacy_tokens_unchanged(self) -> None:
        # sans session liee (poste, ancien navigateur) : jeton de 12 h exige si le PIN est demande a chaque connexion
        self.manager()
        self.assertTrue(self.user.pin_required)
        code, refused = self.call('POST', '/api/stock/summary/', {'user': {'matricule': 'M001', 'key': self.user.new_key}},
                                  local=False)
        self.assertEqual(code, 403)
        self.assertNotIn('verify_required', refused)
        creds = {'matricule': 'M001', 'key': self.user.new_key, 'session': views.session_token(self.user)}
        self.assertEqual(self.call('POST', '/api/stock/summary/', {'user': creds}, local=False)[0], 200)

    def test_logout_and_my_sessions(self) -> None:
        _, first = self.name_login()
        self.phone = FakeDevice()
        _, second = self.card_login()
        code, body = self.call('POST', '/api/me/sessions/', {'user': self.creds(second)}, local=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(len(body['sessions']), 2)
        self.assertEqual([row['current'] for row in body['sessions']].count(True), 1)
        self.assertNotIn('public_key', body['sessions'][0])
        code, body = self.call('POST', '/api/me/sessions/', {'user': self.creds(second), 'action': 'revoke_others'},
                               local=False)
        self.assertEqual(len(body['sessions']), 1)
        self.assertIsNone(views.credentials_user(self.creds(first)))
        self.assertTrue(Operation.objects.filter(summary__contains='autres appareils').exists())
        self.assertEqual(self.call('POST', '/api/auth/logout/', {'user': self.creds(second)}, local=False)[0], 200)
        self.assertFalse(WebSession.objects.exists())
        self.assertIsNone(views.credentials_user(self.creds(second)))

    def test_admin_logs_user_out_of_the_web(self) -> None:
        _, body = self.name_login()
        code, user = self.call('GET', '/api/users/M001/')
        self.assertEqual(user['web_sessions'], 1)
        code, user = self.call('PATCH', '/api/users/M001/', {'logout_web': True})
        self.assertEqual(code, 200, user)
        self.assertEqual(user['web_sessions'], 0)
        self.assertIsNone(views.credentials_user(self.creds(body)))
        code, users = self.call('GET', '/api/users/')
        self.assertEqual(next(row for row in users if row['matricule'] == 'M001')['web_sessions'], 0)

    def test_bind_existing_device(self) -> None:
        # appareil connecte avant : cle de la carte gardee par le navigateur, echangee contre une session liee
        code, body = self.call('POST', '/api/auth/bind/', {'user': {'matricule': 'M001', 'key': self.user.new_key},
                                                           'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        session = WebSession.objects.get()
        self.assertEqual(session.method, 'card')
        self.assertIsNone(session.verified_until)
        # jeton de 12 h d'une connexion par nom et PIN
        token = views.session_token(self.user, method='name_pin')
        code, body = self.call('POST', '/api/auth/bind/', {'user': {'matricule': 'M001', 'session': token},
                                                           'device_key': FakeDevice().public}, local=False)
        self.assertEqual(WebSession.objects.get(pk=body['device_session']['id']).method, 'name_pin')
        code, _ = self.call('POST', '/api/auth/bind/', {'user': {'matricule': 'M001', 'key': 'faux'},
                                                        'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 401)

    def test_poste_and_old_browsers_keep_12h_tokens(self) -> None:
        # poste : jamais de session liee a l'appareil, meme avec une cle
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100',
                                                      'device_key': self.phone.public})
        self.assertEqual(code, 200, body)
        self.assertNotIn('device_session', body)
        self.assertEqual(signing.loads(body['session'], salt='qrprotec.session')['m'], 'M001')
        # navigateur sans WebCrypto (pas de cle, ou cle invalide) : jeton de 12 h, comme avant
        _, body = self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '432100',
                                                        'device_key': 'pas une cle'}, local=False)
        self.assertNotIn('device_session', body)
        self.assertFalse(WebSession.objects.exists())

    def test_device_key_must_be_p256(self) -> None:
        other = ec.generate_private_key(ec.SECP384R1()).public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.assertIsNone(web_sessions.load_device_key(base64.b64encode(other).decode()))
        self.assertIsNotNone(web_sessions.load_device_key(self.phone.public))

    def test_old_sessions_purged_and_capped(self) -> None:
        _, body = self.name_login()
        WebSession.objects.update(expires=timezone.now() - timedelta(days=1))
        for _ in range(web_sessions.MAX_SESSIONS_PER_USER + 2):
            self.phone = FakeDevice()
            self.name_login()
        self.assertFalse(WebSession.objects.filter(pk=body['device_session']['id']).exists())
        self.assertEqual(WebSession.objects.count(), web_sessions.MAX_SESSIONS_PER_USER)
        self.assertEqual(ServerSettings.get().web_session_pin_idle_days, 7)


class PasskeyWebSessionTests(ApiTestCase):
    """Session web ouverte avec une passkey : 30/90 jours, passkey redonnee pour l'outil de debug, QR code de connexion
    au poste seulement tant que la passkey a ete verifiee il y a moins de 12 h."""

    def setUp(self) -> None:
        super().setUp()
        from .test_passkeys import FakeAuthenticator
        cache.clear()
        self.user.role = Role.ADMIN
        self.user.set_pin('432100')
        self.user.save()
        self.authenticator = FakeAuthenticator()
        card = {'matricule': 'M001', 'key': self.user.new_key, 'session': views.session_token(self.user)}
        _, body = self.call('POST', '/api/me/passkeys/', {'user': card, 'action': 'options'}, local=False)
        code, body = self.call('POST', '/api/me/passkeys/', {'user': card, 'action': 'create',
                                                             'credential': self.authenticator.create(body['publicKey'])},
                               local=False)
        self.assertEqual(code, 200, body)
        self.phone = FakeDevice()

    def assertion(self) -> dict[str, Any]:
        _, body = self.call('POST', '/api/auth/passkey/options/', {}, local=False)
        return self.authenticator.get(body['publicKey'])

    def test_passkey_session(self) -> None:
        now = timezone.now()
        code, body = self.call('POST', '/api/auth/passkey/', {'credential': self.assertion(),
                                                              'device_key': self.phone.public}, local=False)
        self.assertEqual(code, 200, body)
        session = WebSession.objects.get()
        self.assertEqual(session.method, 'passkey')
        self.assertAlmostEqual((session.expires - now).total_seconds(), 90 * 86400, delta=60)
        self.assertTrue(body['passkey_session'])
        self.assertIn('poste_otp', body)
        creds = {'matricule': 'M001', 'session': body['session']}
        self.assertTrue(views.passkey_session(self.user, body['session']))
        code, fresh = self.call('POST', '/api/auth/refresh/', self.phone.proof(session.pk), local=False)
        self.assertIn('poste_otp', fresh)
        # passkey verifiee il y a plus de 12 h : plus de QR code poste ni de gestion, jusqu'a la passkey redonnee
        WebSession.objects.update(verified_until=timezone.now() - timedelta(seconds=1))
        code, fresh = self.call('POST', '/api/auth/refresh/', self.phone.proof(session.pk), local=False)
        self.assertEqual(code, 200)
        self.assertNotIn('poste_otp', fresh)
        creds = {'matricule': 'M001', 'session': fresh['session']}
        self.assertEqual(self.call('POST', '/api/stock/summary/', {'user': creds}, local=False)[0], 200)
        code, refused = self.call('POST', '/api/debug/codes/', {'user': creds}, local=False)
        self.assertTrue(refused['verify_required'])
        code, verified = self.call('POST', '/api/auth/verify/', {'user': creds, 'credential': self.assertion()},
                                   local=False)
        self.assertEqual(code, 200, verified)
        self.assertIn('poste_otp', verified)
        self.assertLessEqual(verified['poste_otp']['expires'] / 1000, time.time() + 12 * 3600 + 5)
        creds = {'matricule': 'M001', 'session': verified['session']}
        self.assertEqual(self.call('POST', '/api/debug/codes/', {'user': creds}, local=False)[0], 200)

    def test_poste_otp_ends_with_the_verification(self) -> None:
        from .. import sessions
        otp = sessions.poste_otp(self.user, until=time.time() + 60)
        code = sessions.totp(base64.urlsafe_b64decode(otp['secret'] + '=='), int(time.time()) // 30)
        self.assertIsNotNone(sessions.poste_otp_check('M001', otp['id'], code))
        later = time.time() + 120
        code = sessions.totp(base64.urlsafe_b64decode(otp['secret'] + '=='), int(later) // 30)
        self.assertIsNone(sessions.poste_otp_check('M001', otp['id'], code, now=later))


class HandoffTests(WebSessionBase):
    """« Ouvrir dans Chrome / Safari » pour installer l'appli (Hippolyte, 2026-12-06) : la connexion passe a l'autre
    navigateur du telephone par un lien a usage unique, par le meme moyen, sans finir plus tard."""

    def handoff(self, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        return self.call('POST', '/api/me/handoff/', {'user': self.creds(body)}, local=False)

    def take(self, token: str, device: FakeDevice, matricule: str = 'M001') -> tuple[int, dict[str, Any]]:
        return self.call('POST', '/api/auth/handoff/', {'matricule': matricule, 'token': token,
                                                        'device_key': device.public}, local=False)

    def test_session_passed_once_with_same_limits(self) -> None:
        _, body = self.name_login()
        origin = WebSession.objects.get(pk=body['device_session']['id'])
        origin.expires = timezone.now() + timedelta(days=2)
        origin.save(update_fields=['expires'])
        code, link = self.handoff(body)
        self.assertEqual(code, 200, link)
        chrome = FakeDevice()
        code, other = self.take(link['token'], chrome)
        self.assertEqual(code, 200, other)
        session = WebSession.objects.get(pk=other['device_session']['id'])
        self.assertNotEqual(session.pk, origin.pk)
        self.assertEqual(session.method, 'name_pin')
        self.assertEqual(session.expires, origin.expires)  # pas une session neuve de 30 jours
        self.assertEqual(session.verified_until, origin.verified_until)  # verification pas rallongee
        self.assertEqual(self.refresh(session.pk, device=chrome)[0], 200)
        self.assertTrue(Operation.objects.filter(summary__contains='passée à un autre navigateur').exists())
        # une seule fois
        code, refused = self.take(link['token'], FakeDevice())
        self.assertEqual(code, 403, refused)

    def test_verification_not_extended(self) -> None:
        self.manager()
        _, body = self.card_login(pin='432100')
        origin = WebSession.objects.get(pk=body['device_session']['id'])
        origin.verified_until = timezone.now() + timedelta(hours=1)
        origin.save(update_fields=['verified_until'])
        _, link = self.handoff(body)
        code, other = self.take(link['token'], FakeDevice())
        self.assertEqual(code, 200, other)
        session = WebSession.objects.get(pk=other['device_session']['id'])
        self.assertEqual(session.method, 'card_pin')
        self.assertEqual(session.verified_until, origin.verified_until)

    def test_refused(self) -> None:
        _, body = self.name_login()
        _, link = self.handoff(body)
        self.assertEqual(self.take(link['token'], FakeDevice(), matricule='M002')[0], 403)  # autre matricule
        self.assertEqual(self.take(link['token'] + 'x', FakeDevice())[0], 403)              # jeton modifie
        # session d'origine fermee : le lien ne vaut plus
        WebSession.objects.all().delete()
        self.assertEqual(self.take(link['token'], FakeDevice())[0], 403)
        # web partage : pas de lien
        self.phone = FakeDevice()
        _, body = self.card_login(shared=True)
        self.assertEqual(self.handoff(body)[0], 403)

    def test_link_expires(self) -> None:
        _, body = self.name_login()
        _, link = self.handoff(body)
        with mock.patch('django.core.signing.time.time', return_value=time.time() + 400):
            self.assertEqual(self.take(link['token'], FakeDevice())[0], 403)
