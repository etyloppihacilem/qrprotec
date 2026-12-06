"""Passkeys du front web : faux authentificateur (vraie cle P-256, reponses WebAuthn signees comme un telephone),
creation, connexion, refus (signature, domaine, origine, defi rejoue, compteur), nom + PIN coupes, carte gardee, QR
code de connexion au poste depuis une session passkey, suppression par un admin."""

from __future__ import annotations

import base64
import hashlib
import json
import struct
import time
from datetime import datetime, timedelta, timezone as dt_timezone
from unittest import mock
from urllib.parse import parse_qs, urlparse
from typing import Any

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from django.core.cache import cache
from django.test import override_settings
from django.utils import timezone as dj_timezone

from .. import passkeys as webauthn
from .. import sessions, views
from ..models import Operation, Passkey, Role, Secouristes, WebSession
from .base import ApiTestCase, quiet_stderr

ORIGIN = 'https://example.com'  # PUBLIC_BASE_URL des tests


def cbor(value: Any) -> bytes:
    """Encodeur CBOR minimal (entiers, octets, texte, listes, maps) pour fabriquer les reponses."""
    def head(major: int, argument: int) -> bytes:
        if argument < 24:
            return bytes([major << 5 | argument])
        for info, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
            if argument < 1 << (8 * size):
                return bytes([major << 5 | info]) + argument.to_bytes(size, 'big')
    if value is None:
        return b'\xf6'
    if isinstance(value, bool):
        return bytes([0xf5 if value else 0xf4])
    if isinstance(value, int):
        return head(0, value) if value >= 0 else head(1, -1 - value)
    if isinstance(value, bytes):
        return head(2, len(value)) + value
    if isinstance(value, str):
        data = value.encode()
        return head(3, len(data)) + data
    if isinstance(value, list):
        return head(4, len(value)) + b''.join(cbor(item) for item in value)
    if isinstance(value, dict):
        return head(5, len(value)) + b''.join(cbor(key) + cbor(item) for key, item in value.items())
    raise TypeError(value)


class FakeAuthenticator:
    """Telephone qui cree et utilise une passkey (attestation « none », comme demande par le serveur)."""

    def __init__(self, rp: str = 'example.com', origin: str = ORIGIN) -> None:
        self.rp, self.origin = rp, origin
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = b'cred-' + bytes(range(27))
        self.count = 0
        self.user_handle = b''

    def cose(self) -> bytes:
        numbers = self.key.public_key().public_numbers()
        return cbor({1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32, 'big'), -3: numbers.y.to_bytes(32, 'big')})

    def auth_data(self, flags: int, credential: bool = False) -> bytes:
        data = hashlib.sha256(self.rp.encode()).digest() + bytes([flags]) + struct.pack('>I', self.count)
        if credential:
            data += bytes(16) + struct.pack('>H', len(self.credential_id)) + self.credential_id + self.cose()
        return data

    def client_data(self, kind: str, challenge: str, origin: str | None = None) -> bytes:
        return json.dumps({'type': kind, 'challenge': challenge, 'origin': origin or self.origin}).encode()

    def create(self, options: dict[str, Any], flags: int = 0x45, origin: str | None = None) -> dict[str, Any]:
        self.user_handle = webauthn.b64decode(options['user']['id'])
        client = self.client_data('webauthn.create', options['challenge'], origin)
        attestation = cbor({'fmt': 'none', 'attStmt': {}, 'authData': self.auth_data(flags, credential=True)})
        return {'id': webauthn.b64encode(self.credential_id), 'type': 'public-key',
                'response': {'clientDataJSON': webauthn.b64encode(client),
                             'attestationObject': webauthn.b64encode(attestation), 'transports': ['internal']}}

    def get(self, options: dict[str, Any], flags: int = 0x05, origin: str | None = None, count_step: int = 1,
            tamper: bool = False) -> dict[str, Any]:
        self.count += count_step
        client = self.client_data('webauthn.get', options['challenge'], origin)
        auth = self.auth_data(flags)
        signature = self.key.sign(auth + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256()))
        if tamper:
            auth = auth[:-1] + bytes([auth[-1] ^ 1])
        return {'id': webauthn.b64encode(self.credential_id), 'type': 'public-key',
                'response': {'clientDataJSON': webauthn.b64encode(client),
                             'authenticatorData': webauthn.b64encode(auth),
                             'signature': webauthn.b64encode(signature),
                             'userHandle': webauthn.b64encode(self.user_handle)}}


class PasskeyTests(ApiTestCase):

    def setUp(self) -> None:
        super().setUp()
        cache.clear()  # essais de connexion comptes par adresse (limite de 10)
        self.user.set_pin('432100')
        self.user.save()
        self.phone = FakeAuthenticator()

    def card(self) -> dict[str, str]:
        return {'matricule': 'M001', 'key': self.user.new_key, 'session': views.session_token(self.user)}

    def register(self, phone: FakeAuthenticator | None = None, **kwargs: Any) -> tuple[int, Any]:
        phone = phone or self.phone
        code, body = self.call('POST', '/api/me/passkeys/', {'user': self.card(), 'action': 'options'}, local=False)
        self.assertEqual(code, 200, body)
        options = body['publicKey']
        self.assertEqual(options['rp']['id'], 'example.com')
        self.assertEqual(options['authenticatorSelection']['userVerification'], 'required')
        self.assertNotIn('Dupont', json.dumps(options))  # jamais de nom de famille sur le web
        credential = phone.create(options, **kwargs)
        return self.call('POST', '/api/me/passkeys/', {'user': self.card(), 'action': 'create',
                                                       'credential': credential}, local=False)

    def login(self, phone: str | None = None, **kwargs: Any) -> tuple[int, dict[str, Any]]:
        phone = phone or self.phone
        code, body = self.call('POST', '/api/auth/passkey/options/', {}, local=False)
        self.assertEqual(code, 200)
        self.assertEqual(body['publicKey']['rpId'], 'example.com')
        return self.call('POST', '/api/auth/passkey/', {'credential': phone.get(body['publicKey'], **kwargs)},
                         local=False)

    def name_login(self) -> tuple[int, dict[str, Any]]:
        return self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '432100'}, local=False)

    def test_register_then_login(self) -> None:
        code, body = self.register()
        self.assertEqual(code, 200, body)
        self.assertEqual(len(body['passkeys']), 1)
        self.assertTrue(Operation.objects.filter(summary__contains='passkey créée').exists())
        code, user = self.login()
        self.assertEqual(code, 200, user)
        self.assertEqual(user['matricule'], 'M001')
        self.assertTrue(user['passkey_session'])
        self.assertNotIn('nom', user)
        passkey = Passkey.objects.get()
        self.assertEqual(passkey.sign_count, 1)
        self.assertIsNotNone(passkey.last_used)
        # la session sert d'identifiant comme apres une connexion par nom et PIN
        code, _ = self.call('POST', '/api/me/prefs/', {'user': {'matricule': 'M001', 'session': user['session']},
                                                       'web_prefs': {'scan_bubble': True}}, local=False)
        self.assertEqual(code, 200)

    def test_passkey_disables_name_login_but_not_the_card(self) -> None:
        code, _ = self.name_login()
        self.assertEqual(code, 200)
        self.register()
        code, body = self.name_login()
        self.assertEqual(code, 403)
        self.assertTrue(body['passkey_required'])
        self.assertIn('passkey', body['error'])
        # PIN faux : refus general, qui ne dit rien de la passkey
        code, body = self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '000000'},
                               local=False)
        self.assertEqual(code, 403)
        self.assertNotIn('passkey_required', body)
        # matricule seul + PIN : coupe aussi
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'pin': '432100'}, local=False)
        self.assertEqual(code, 403)
        self.assertTrue(body.get('passkey_required'))
        # au poste (kiosk ou poste distant avec sa cle de front), le nom et le PIN marchent toujours
        code, body = self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '432100'},
                               session=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(body['matricule'], 'M001')
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'pin': '432100'}, session=False)
        self.assertEqual(code, 200, body)
        # la carte marche toujours
        code, _ = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100'},
                            local=False)
        self.assertEqual(code, 200)
        # sans passkey (supprimee par l'utilisateur), le nom et le PIN remarchent
        passkey_id = Passkey.objects.get().pk
        code, body = self.call('POST', '/api/me/passkeys/', {'user': self.card(), 'action': 'delete', 'id': passkey_id},
                               local=False)
        self.assertEqual(code, 200)
        self.assertEqual(body['passkeys'], [])
        code, _ = self.name_login()
        self.assertEqual(code, 200)

    def test_refusals(self) -> None:
        with quiet_stderr():
            # utilisateur non verifie (pas d'empreinte ni de code)
            code, _ = self.register(flags=0x41)
            self.assertEqual(code, 400)
            # autre origine
            code, _ = self.register(origin='https://evil.example.org')
            self.assertEqual(code, 400)
            # passkey creee pour un autre domaine
            code, _ = self.register(phone=FakeAuthenticator(rp='evil.example.org'))
            self.assertEqual(code, 400)
            self.assertFalse(Passkey.objects.exists())
            self.register()
            # signature fausse
            with self.assertLogs('inventory.passkeys', 'WARNING') as logs:
                code, body = self.login(tamper=True)
            self.assertEqual(code, 403)
            self.assertIn('signature fausse', logs.output[0])
            self.assertNotIn('signature', body['error'])
            # compteur qui recule (passkey clonee)
            code, _ = self.login()
            self.assertEqual(code, 200)
            code, _ = self.login(count_step=0)
            self.assertEqual(code, 403)
            # defi rejoue
            code, options = self.call('POST', '/api/auth/passkey/options/', {}, local=False)
            first = self.phone.get(options['publicKey'])
            self.assertEqual(self.call('POST', '/api/auth/passkey/', {'credential': first}, local=False)[0], 200)
            again = self.phone.get(options['publicKey'])
            self.assertEqual(self.call('POST', '/api/auth/passkey/', {'credential': again}, local=False)[0], 403)
            # defi expire
            code, options = self.call('POST', '/api/auth/passkey/options/', {}, local=False)
            late = self.phone.get(options['publicKey'])
            with mock.patch('django.core.signing.time.time', return_value=time.time() + 400):
                self.assertEqual(self.call('POST', '/api/auth/passkey/', {'credential': late}, local=False)[0], 403)
            # compte desactive
            self.user.active = False
            self.user.save()
            self.assertEqual(self.login()[0], 403)

    def test_unknown_passkey(self) -> None:
        with quiet_stderr():
            code, body = self.login()
        self.assertEqual(code, 403)
        self.assertTrue(body['passkey_unknown'])

    @override_settings(DEBUG=True)
    def test_localhost_in_development(self) -> None:
        phone = FakeAuthenticator(rp='localhost', origin='http://localhost:8000')
        _, body = self.call('POST', '/api/me/passkeys/', {'user': self.card(), 'action': 'options'}, local=False)
        self.assertEqual(body['publicKey']['rp']['id'], 'example.com')  # hote testserver : domaine configure
        options = self.client.post('/api/me/passkeys/', {'user': self.card(), 'action': 'options'},
                                   content_type='application/json', HTTP_HOST='localhost:8000').json()['publicKey']
        self.assertEqual(options['rp']['id'], 'localhost')
        response = self.client.post('/api/me/passkeys/', {'user': self.card(), 'action': 'create',
                                                          'credential': phone.create(options)},
                                    content_type='application/json', HTTP_HOST='localhost:8000')
        self.assertEqual(response.status_code, 200, response.content)

    def otp_scan(self, otp: dict[str, Any], at: float, code: str | None = None, local: bool = True,
                 matricule: str = 'M001') -> tuple[int, Any]:
        """Scan au poste du QR code que le telephone calcule a l'heure `at` (badge?m=...&o=ID&c=CODE)."""
        if code is None:
            secret = base64.urlsafe_b64decode(otp['secret'] + '=' * (-len(otp['secret']) % 4))
            code = sessions.totp(secret, int(at // otp['step']))
        body = {'matricule': matricule, 'token': otp['id'], 'code': code}
        with mock.patch('inventory.sessions.time.time', return_value=at):
            if local:
                return self.call('POST', '/api/auth/temp/', body, session=False)
            return self.call('POST', '/api/auth/temp/', body, local=False)

    def test_poste_otp_only_from_a_passkey_session(self) -> None:
        self.register()
        # connexion par la carte : pas de cle OTP
        code, card = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key, 'pin': '432100'},
                               local=False)
        self.assertEqual(code, 200, card)
        self.assertNotIn('poste_otp', card)
        _, user = self.login()
        otp = user['poste_otp']
        self.assertEqual((otp['step'], otp['digits']), (30, 6))
        self.assertGreater(otp['expires'], otp['server_time'] + 11 * 3600 * 1000)  # autant que la session web
        start = (int(time.time()) // 30 + 1) * 30 + 15.0  # milieu d'une periode
        # un telephone ne s'en sert pas : c'est pour la douchette d'un poste
        code, _ = self.otp_scan(otp, start, local=False)
        self.assertEqual(code, 403)
        # mauvais code, autre matricule, cle modifiee
        self.assertEqual(self.otp_scan(otp, start, code='000000')[0], 403)
        self.assertEqual(self.otp_scan(otp, start, matricule='P001')[0], 403)
        self.assertEqual(self.otp_scan({**otp, 'id': otp['id'][:-2] + 'xx'}, start)[0], 403)
        cache.clear()
        code, poste = self.otp_scan(otp, start)
        self.assertEqual(code, 200, poste)
        self.assertNotIn('temporary', poste)  # session normale du poste
        self.assertEqual(poste['nom'], 'Dupont')
        login = Operation.objects.filter(kind='login').latest('id')
        self.assertEqual(login.details['auth'], 'Poste principal : QR code du téléphone (passkey)')
        # une seule fois, et plus aucun code d'avant
        self.assertEqual(self.otp_scan(otp, start)[0], 403)
        # code suivant (30 s plus tard) : accepte
        self.assertEqual(self.otp_scan(otp, start + 30)[0], 200)

    def test_poste_otp_timing(self) -> None:
        self.register()
        _, user = self.login()
        otp = user['poste_otp']
        secret = base64.urlsafe_b64decode(otp['secret'] + '=' * (-len(otp['secret']) % 4))
        base = (int(time.time()) // 30 + 2) * 30.0  # debut d'une periode
        previous = sessions.totp(secret, int(base // 30) - 1)
        # le code precedent marche encore 10 s apres le changement, pas au-dela
        self.assertEqual(self.otp_scan(otp, base + 12, code=previous)[0], 403)
        cache.clear()
        self.assertEqual(self.otp_scan(otp, base + 8, code=previous)[0], 200)
        # horloge du telephone en avance : le code suivant, 10 s avant son debut
        cache.clear()
        following = sessions.totp(secret, int(base // 30) + 2)
        self.assertEqual(self.otp_scan(otp, base + 30 + 25, code=following)[0], 200)
        # cle d'une session de plus de 12 h : refusee
        cache.clear()
        self.assertEqual(self.otp_scan(otp, base + 13 * 3600 + 15)[0], 403)  # time.time de signing aussi
        # passkey supprimee : la cle ne sert plus
        cache.clear()
        self.user.passkeys.all().delete()
        self.assertEqual(self.otp_scan(otp, base + 180)[0], 403)

    def test_poste_otp_for_an_admin(self) -> None:
        # admin connecte avec sa passkey : QR code de connexion au poste aussi (Hippolyte, 2026-11-27)
        self.user.role = Role.ADMIN
        self.user.save()
        self.register()
        _, user = self.login()
        code, poste = self.otp_scan(user['poste_otp'], (int(time.time()) // 30 + 1) * 30 + 15.0)
        self.assertEqual(code, 200, poste)
        self.assertEqual(poste['role'], 'admin')
        # le QR code de depannage du TECH, lui, n'est jamais pour un admin
        code, _ = self.call('POST', '/api/auth/temp/', {'matricule': 'M001', 'token': views.temp_login_token(self.user)},
                            local=False)
        self.assertEqual(code, 403)

    def test_otp_temporary_card_on_shared_web(self) -> None:
        # la passkey remplace la carte (Hippolyte, 2026-12-05) : le QR code du telephone est une carte temporaire qui
        # connecte aussi un web partage (tablette de l'antenne), jamais un appareil personnel
        from .test_web_sessions import FakeDevice
        self.register()
        _, user = self.login()
        otp = user['poste_otp']
        start = (int(time.time()) // 30 + 1) * 30 + 15.0
        secret = base64.urlsafe_b64decode(otp['secret'] + '=' * (-len(otp['secret']) % 4))
        tablet = FakeDevice()
        body = {'matricule': 'M001', 'token': otp['id'], 'code': sessions.totp(secret, int(start // 30)),
                'device_key': tablet.public}
        with mock.patch('inventory.sessions.time.time', return_value=start):
            code, refused = self.call('POST', '/api/auth/temp/', body, local=False)
            self.assertEqual(code, 403)
            self.assertIn('web partagé', refused['error'])
            cache.clear()
            code, web = self.call('POST', '/api/auth/temp/', {**body, 'shared': True}, local=False)
        self.assertEqual(code, 200, web)
        self.assertNotIn('nom', web)  # jamais de nom de famille sur le web
        session = WebSession.objects.get(user=self.user)
        self.assertEqual((session.method, session.shared, session.idle_seconds), ('passkey_qr', True, 3600))
        self.assertIsNotNone(session.expires)
        assert session.expires is not None
        self.assertLessEqual(session.expires - session.created, timedelta(hours=12))
        self.assertIsNone(session.verified_until)  # pas de PIN ni de passkey sur la tablette

    def test_expired_card_replaced_by_passkey(self) -> None:
        # carte expiree d'un secouriste qui a une passkey : plus de rappel de renouvellement, la passkey, ses sessions
        # et la carte temporaire marchent toujours ; la carte elle-meme est refusee avec une explication
        from .. import notifications, tasks
        self.register()
        today = dj_timezone.localdate()
        Secouristes.objects.filter(pk=self.user.pk).update(key_expires=today - timedelta(days=3))
        code, user = self.login()
        self.assertEqual(code, 200, user)
        self.assertTrue(user['has_passkey'])
        code, refused = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key,
                                                         'pin': '432100'}, local=False)
        self.assertEqual(code, 403)
        self.assertTrue(refused.get('card_expired'), refused)
        self.assertIn('passkey la remplace', refused['error'])
        # au poste, nom et PIN toujours possibles
        code, poste = self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '432100'},
                                session=False)
        self.assertEqual(code, 200, poste)
        cache.clear()
        code, _ = self.otp_scan(user['poste_otp'], (int(time.time()) // 30 + 1) * 30 + 15.0)
        self.assertEqual(code, 200)
        # aucun rappel : ni tache du TECH, ni « À venir », ni notification
        self.assertFalse([row for row in tasks._periodic_tasks(today) if row['title'].startswith('Renouveler la carte')])
        self.assertFalse([row for row in tasks._expiry_key_events(today, 60) if row.get('kind') == 'badge'])
        self.assertEqual(notifications.check_key_expirations(today)['badge_expiring'], [])
        # sans passkey : de nouveau carte expiree, rappels revenus
        self.user.passkeys.all().delete()
        self.user.refresh_from_db()
        self.assertFalse(self.user.access_valid())
        self.assertTrue([row for row in tasks._periodic_tasks(today) if row['title'].startswith('Renouveler la carte')])

    def browser_approve(self, request_id: str, **kwargs: Any) -> tuple[int, dict[str, Any]]:
        _, body = self.call('POST', '/api/auth/passkey/options/', {}, local=False)
        return self.call('POST', '/api/auth/poste-browser/approve/',
                         {'request': request_id, 'credential': self.phone.get(body['publicKey'], **kwargs)}, local=False)

    def test_poste_login_by_browser_passkey(self) -> None:
        # poste non kiosk (Hippolyte, 2026-11-27) : le poste ouvre le navigateur, la passkey y est validee
        self.register()
        code, _ = self.call('POST', '/api/auth/poste-browser/', {}, local=False)
        self.assertEqual(code, 403)  # demande seulement d'un poste
        code, start = self.call('POST', '/api/auth/poste-browser/', {}, session=False)
        self.assertEqual(code, 200, start)
        self.assertRegex(start['code'], r'^\d{4}$')
        self.assertEqual(start['seconds'], 300)
        url = urlparse(start['url'])
        self.assertEqual((url.path, parse_qs(url.query)['r'][0]), ('/poste', start['request']))
        poll = {'request': start['request'], 'poll': start['poll']}
        # le navigateur voit le code, pas le secret du poste
        code, info = self.call('POST', '/api/auth/poste-browser/info/', {'request': start['request']}, local=False)
        self.assertEqual((code, info['code']), (200, start['code']))
        self.assertNotIn('poll', info)
        code, body = self.call('POST', '/api/auth/poste-browser/poll/', poll, session=False)
        self.assertEqual((code, body.get('pending')), (200, True))
        # sans le secret du poste, ni depuis le web : rien
        code, _ = self.call('POST', '/api/auth/poste-browser/poll/', {**poll, 'poll': 'x'}, session=False)
        self.assertEqual(code, 403)
        code, _ = self.call('POST', '/api/auth/poste-browser/poll/', poll, local=False)
        self.assertEqual(code, 403)
        # passkey falsifiee : refusee, la demande attend toujours
        code, _ = self.browser_approve(start['request'], tamper=True)
        self.assertEqual(code, 403)
        code, body = self.browser_approve(start['request'])
        self.assertEqual((code, body), (200, {'prenom': 'Jeanne'}))
        code, _ = self.browser_approve(start['request'])
        self.assertEqual(code, 409)  # une seule validation
        code, poste = self.call('POST', '/api/auth/poste-browser/poll/', poll, session=False)
        self.assertEqual(code, 200, poste)
        self.assertEqual((poste['matricule'], poste['nom']), ('M001', 'Dupont'))  # session normale du poste
        self.assertNotIn('temporary', poste)
        self.assertEqual(views.session_user(poste['session']), self.user)
        self.assertTrue(Operation.objects.filter(summary__contains='par la passkey du navigateur').exists())
        code, _ = self.call('POST', '/api/auth/poste-browser/poll/', poll, session=False)
        self.assertEqual(code, 404)  # une seule connexion
        # le navigateur, lui, n'est pas connecte : la reponse de validation n'a pas de session
        self.assertNotIn('session', body)

    def test_poste_browser_approved_by_recent_passkey_session(self) -> None:
        # QR code du poste scanne dans l'appli (Hippolyte, 2026-12-06) : passkey verifiee il y a moins de 12 h, pas de
        # nouvelle confirmation ; sinon 403 passkey_required et le web demande la passkey
        from .test_web_sessions import FakeDevice
        self.register()

        def approve(credentials: dict[str, Any]) -> tuple[int, dict[str, Any], dict[str, str]]:
            _, start = self.call('POST', '/api/auth/poste-browser/', {}, session=False)
            code, body = self.call('POST', '/api/auth/poste-browser/approve/',
                                   {'request': start['request'], 'user': credentials}, local=False)
            return code, body, {'request': start['request'], 'poll': start['poll']}

        # jeton passkey de 12 h (connexion sans session liee a l'appareil)
        _, legacy = self.login()
        code, body, poll = approve({'matricule': 'M001', 'session': legacy['session']})
        self.assertEqual((code, body), (200, {'prenom': 'Jeanne'}))
        code, poste = self.call('POST', '/api/auth/poste-browser/poll/', poll, session=False)
        self.assertEqual((code, poste['matricule']), (200, 'M001'))
        # connexion par nom et PIN, ou sans identifiants : la passkey est demandee
        _, by_name = self.call('POST', '/api/auth/name/', {'nom': 'Dupont', 'prenom': 'Jeanne', 'pin': '432100'},
                               local=False)
        for credentials in ({'matricule': 'M001', 'session': by_name.get('session', 'x')}, {}):
            code, body, _ = approve(credentials)
            self.assertEqual((code, body.get('passkey_required')), (403, True), body)
        # session liee a l'appareil, ouverte avec la passkey : verifiee il y a moins de 12 h, puis plus
        _, options = self.call('POST', '/api/auth/passkey/options/', {}, local=False)
        code, device = self.call('POST', '/api/auth/passkey/', {'credential': self.phone.get(options['publicKey']),
                                                                'device_key': FakeDevice().public}, local=False)
        self.assertEqual(code, 200, device)
        credentials = {'matricule': 'M001', 'session': device['session']}
        code, body, _ = approve(credentials)
        self.assertEqual(code, 200, body)
        WebSession.objects.filter(user=self.user).update(verified_until=dj_timezone.now() - timedelta(minutes=1))
        code, body, _ = approve(credentials)
        self.assertEqual((code, body.get('passkey_required')), (403, True), body)

    def test_poste_browser_request_expires(self) -> None:
        self.register()
        _, start = self.call('POST', '/api/auth/poste-browser/', {}, session=False)
        later = time.time() + 301
        with mock.patch('django.utils.timezone.now', return_value=datetime.fromtimestamp(later, tz=dt_timezone.utc)):
            code, _ = self.browser_approve(start['request'])
            self.assertEqual(code, 404)
            code, _ = self.call('POST', '/api/auth/poste-browser/poll/',
                                {'request': start['request'], 'poll': start['poll']}, session=False)
            self.assertEqual(code, 404)
        code, _ = self.call('POST', '/api/auth/poste-browser/info/', {'request': 'inconnue'}, local=False)
        self.assertEqual(code, 404)

    def test_admin_deletes_passkeys(self) -> None:
        self.register()
        admin = {'matricule': 'P001', 'key': self.operator.new_key, 'session': self.operator_session}
        code, _ = self.call('POST', '/api/debug/passkeys/', {'user': self.card(), 'matricule': 'M001'}, local=False)
        self.assertEqual(code, 403)  # pas un admin
        code, body = self.call('POST', '/api/debug/passkeys/', {'user': admin, 'matricule': 'M001'}, local=False)
        self.assertEqual(code, 200)
        self.assertEqual(len(body['passkeys']), 1)
        code, body = self.call('POST', '/api/debug/passkeys/', {'user': admin, 'matricule': 'M001', 'action': 'delete'},
                               local=False)
        self.assertEqual(body['passkeys'], [])
        self.assertEqual(self.name_login()[0], 200)
        self.assertTrue(Operation.objects.filter(summary__contains='1 passkey de').exists())
        # au poste : nombre de passkeys dans la fenetre Utilisateurs, suppression par PATCH
        self.register(phone=FakeAuthenticator())
        code, users = self.call('GET', '/api/users/')
        self.assertEqual(next(row for row in users if row['matricule'] == 'M001')['passkeys'], 1)
        code, row = self.call('PATCH', '/api/users/M001/', {'delete_passkeys': True})
        self.assertEqual(code, 200)
        self.assertEqual(row['passkeys'], 0)

    def test_first_login_passkey_before_pin(self) -> None:
        """Premiere connexion au web : passkey creee avec la carte seule tant que le code obligatoire n'est pas
        choisi, puis le code (Hippolyte, 2026-11-21)."""
        self.user.pin_hash = ''
        self.user.set_pin_mode('required')
        self.user.save()
        card = {'matricule': 'M001', 'key': self.user.new_key}
        code, body = self.call('POST', '/api/auth/', card, local=False)
        self.assertEqual(code, 403)
        self.assertTrue(body['pin_setup_required'])
        self.assertTrue(body['passkey_offer'])
        # la carte seule : options et creation, rien d'autre (ni la liste, ni la suppression)
        code, body = self.call('POST', '/api/me/passkeys/', {'user': card, 'action': 'list'}, local=False)
        self.assertEqual(code, 403)
        code, body = self.call('POST', '/api/me/passkeys/', {'user': card, 'action': 'options'}, local=False)
        self.assertEqual(code, 200, body)
        credential = self.phone.create(body['publicKey'])
        code, body = self.call('POST', '/api/me/passkeys/', {'user': card, 'action': 'create',
                                                             'credential': credential}, local=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(len(body['passkeys']), 1)
        # ensuite le code obligatoire, avec la carte, comme avant ; plus de passkey a proposer
        code, body = self.call('POST', '/api/auth/', card, local=False)
        self.assertEqual(code, 403)
        self.assertFalse(body['passkey_offer'])
        code, body = self.call('POST', '/api/auth/', {**card, 'new_pin': '135790'}, local=False)
        self.assertEqual(code, 200, body)
        self.assertTrue(body['has_passkey'])
        # code choisi : la carte seule ne suffit plus pour creer une passkey
        code, _ = self.call('POST', '/api/me/passkeys/', {'user': card, 'action': 'options'}, local=False)
        self.assertEqual(code, 403)

    def test_first_login_passkey_offer_once(self) -> None:
        self.user.pin_hash = ''
        self.user.set_pin_mode('required')
        self.user.web_prefs = {'passkey_offered': True}
        self.user.save()
        code, body = self.call('POST', '/api/auth/', {'matricule': 'M001', 'key': self.user.new_key}, local=False)
        self.assertEqual(code, 403)
        self.assertFalse(body['passkey_offer'])


class CborTests(ApiTestCase):

    def test_decoder(self) -> None:
        value = {1: -7, 'a': [b'\x01', 'é', True, None], -3: 2 ** 40}
        self.assertEqual(webauthn.cbor_loads(cbor(value)), value)
        with self.assertRaises(webauthn.PasskeyError):
            webauthn.cbor_loads(cbor(value)[:-1])
        with self.assertRaises(webauthn.PasskeyError):
            webauthn.cbor_loads(cbor(value) + b'\x00')
