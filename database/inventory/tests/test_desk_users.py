"""Web « bureau », écran Utilisateurs (total_web, prompt 12) : routes users/* du poste ouvertes au web par desk_user
(admins connectés par passkey), écritures = actions sensibles (passkey redemandée après 15 min, desk_sensitive),
cartes (badge, invités) imprimées par le poste sans que le web connaisse leur clé. Le poste ne change pas. Voir
docs/technique/web-bureau.md."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.utils import timezone

from .. import web_sessions
from ..models import (
    LabelPrint, LabelPrintKind, Operation, OperationKind, Passkey, Role, Secouristes, WebSession,
)
from ..views import common
from .base import ApiTestCase
from . import test_desk_access
from .test_web_sessions import FakeDevice


class DeskUsersTests(ApiTestCase):
    # aides de DeskAccessTests (lue par son module : ses tests ne tournent pas deux fois)
    web = test_desk_access.DeskAccessTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.ADMIN
        self.user.set_pin('432100')
        self.user.save()
        self.other = Secouristes(matricule='S001', nom='Martin', prenom='Paul')
        self.other.renew_key()
        self.other.save()

    # --- aides -------------------------------------------------------------------------------------------------

    def send(self, method: str, path: str, token: str | None, data: dict[str, Any] | None = None) -> tuple[int, Any]:
        """Ecriture du bureau : identifiants dans le corps, comme deskApi / deskPatch (web/bureau/api.js)."""
        body = dict(data or {})
        if token:
            body['user'] = {'matricule': self.user.matricule, 'session': token}
        return self.web(method, path, None, body)

    def make_old(self, token: str, minutes: int = 20) -> None:
        """Passkey verifiee il y a `minutes` minutes (verified_until = verification + 12 h)."""
        data = web_sessions.access_data(token)
        assert data is not None
        WebSession.objects.filter(pk=data['s']).update(
            verified_until=timezone.now() + timedelta(hours=web_sessions.VERIFIED_HOURS, minutes=-minutes))

    def verify(self, token: str) -> None:
        data = web_sessions.access_data(token)
        assert data is not None
        web_sessions.verify(WebSession.objects.get(pk=data['s']))

    def guest_card(self, activated: bool = False) -> Secouristes:
        code, body = self.call('POST', '/api/users/guests/', {'count': 1})
        self.assertEqual(code, 201, body)
        card = Secouristes.objects.get(matricule=body['cards'][0]['matricule'])
        if activated:
            card.nom, card.prenom, card.guest_antenna = 'Durand', 'Léa', 'Lyon'
            card.guest_activated = timezone.now() - timedelta(days=5)
            card.save()
        return card

    def routes(self, card: Secouristes) -> list[tuple[str, str, dict[str, Any] | None]]:
        """Routes ouvertes par cette PR, avec une requete qui passe (admin en passkey)."""
        return [
            ('GET', '/api/users/', None),
            ('GET', '/api/users/S001/', None),
            ('GET', '/api/users/guests/', None),
            ('PATCH', '/api/users/S001/', {'fonction': 'OPÉ'}),
            ('POST', '/api/users/', {'matricule': 'N001', 'nom': 'Neuf', 'prenom': 'Nina'}),
            ('POST', '/api/users/S001/renew-key/', {}),
            ('POST', '/api/users/guests/', {'count': 2}),
            ('POST', f'/api/users/guests/{card.matricule}/', {'action': 'reuse'}),
        ]

    def request(self, method: str, path: str, token: str | None, data: dict[str, Any] | None) -> tuple[int, Any]:
        return self.web('GET', path, token) if method == 'GET' else self.send(method, path, token, data)

    # --- accord -----------------------------------------------------------------------------------------------

    def test_admin_with_passkey(self) -> None:
        card = self.guest_card()
        token = self.passkey_token()
        for method, path, data in self.routes(card):
            code, body = self.request(method, path, token, data)
            self.assertIn(code, (200, 201), (path, body))

    def test_full_names_but_never_a_key(self) -> None:
        token = self.passkey_token()
        code, users = self.web('GET', '/api/users/', token)
        self.assertEqual(code, 200)
        other = next(row for row in users if row['matricule'] == 'S001')
        self.assertEqual(other['nom'], 'Martin')  # exception d'Hippolyte : noms complets a la gestion des comptes
        self.assertNotIn('badge_url', other)
        # creation : ni cle ni adresse du badge dans la reponse, journal au nom de l'admin, venu du web en passkey
        code, body = self.send('POST', '/api/users/', token, {'matricule': 'N001', 'nom': 'Neuf', 'prenom': 'Nina',
                                                             'role': 'gestion', 'pin': '135790'})
        self.assertEqual(code, 201, body)
        self.assertEqual((body['nom'], body['role']), ('Neuf', 'gestion'))
        self.assertNotIn('key', body)
        self.assertNotIn('badge_url', body)
        operation = Operation.objects.filter(kind=OperationKind.USER).latest('id')
        self.assertEqual((operation.by, operation.details.get('auth')), ('M:M001', 'Web : passkey'))
        # carte imprimee au poste : badge renouvele a l'impression, avec son nom complet
        code, sent = self.send('POST', '/api/label-prints/desk/', token, {'kind': 'card', 'matricule': 'N001'})
        self.assertEqual(code, 201, sent)
        code, printed = self.call('POST', f'/api/label-prints/{sent["id"]}/print/', {}, session=False)
        self.assertEqual(code, 200, printed)
        self.assertEqual(printed['user_data']['nom'], 'Neuf')
        self.assertTrue(printed['user_data']['badge_url'])

    def test_user_settings_from_the_desk(self) -> None:
        token = self.passkey_token()
        Passkey.objects.create(user=self.other, credential_id='cred-S001', public_key=b'x')
        web_sessions.open_session(self.other, 'passkey', FakeDevice().public)
        code, body = self.web('GET', '/api/users/S001/', token)
        self.assertEqual((code, body['passkeys'], body['web_sessions']), (200, 1, 1))
        data: dict[str, Any]
        for data in ({'role': 'chef', 'fonction': 'OPÉ', 'pin_contact': 'M001'}, {'pin': '246800'},
                     {'pin_mode': 'required'}, {'push_disabled': []}, {'web_prefs': {}}, {'active': False},
                     {'active': True}):
            code, body = self.send('PATCH', '/api/users/S001/', token, data)
            self.assertEqual(code, 200, (data, body))
        self.other.refresh_from_db()
        self.assertEqual((self.other.role, self.other.fonction, self.other.pin_contact_id), ('chef', 'OPÉ', 'M001'))
        self.assertTrue(self.other.check_pin('246800'))
        code, body = self.send('PATCH', '/api/users/S001/', token, {'delete_passkeys': True, 'logout_web': True})
        self.assertEqual((code, body['passkeys'], body['web_sessions']), (200, 0, 0), body)

    def test_block_card_then_print_a_new_one(self) -> None:
        token = self.passkey_token()
        old_key = self.other.new_key
        code, body = self.send('POST', '/api/users/S001/renew-key/', token)
        self.assertEqual(code, 200, body)
        self.assertNotIn('badge_url', body)  # la cle ne part jamais vers le web
        self.other.refresh_from_db()
        self.assertFalse(self.other.check_key(old_key))  # l'ancienne carte ne marche plus, tout de suite

    # --- passkey redemandee avant une action sensible ------------------------------------------------------------

    def test_sensitive_actions_ask_for_the_passkey_again(self) -> None:
        card = self.guest_card()
        token = self.passkey_token()
        self.make_old(token)
        for method, path, data in self.routes(card):
            code, body = self.request(method, path, token, data)
            if method == 'GET':  # les lectures passent
                self.assertEqual(code, 200, (path, body))
                continue
            self.assertEqual((code, body.get('desk'), body.get('verify_required'), body.get('sensitive')),
                             (403, 'verify', True, True), (path, body))
        code, body = self.send('POST', '/api/label-prints/desk/', token, {'kind': 'card', 'matricule': 'S001'})
        self.assertEqual((code, body.get('desk')), (403, 'verify'), body)
        self.assertFalse(Secouristes.objects.filter(matricule='N001').exists())
        # passkey redonnee (auth/verify/) : l'action passe
        self.verify(token)
        code, body = self.send('PATCH', '/api/users/S001/', token, {'fonction': 'OPÉ'})
        self.assertEqual(code, 200, body)
        # moins de 15 min : rien n'est redemande
        self.make_old(token, minutes=10)
        self.assertEqual(self.send('PATCH', '/api/users/S001/', token, {'fonction': 'TECH'})[0], 200)

    def test_sensitive_delay_can_be_turned_off(self) -> None:
        token = self.passkey_token()
        self.make_old(token, minutes=60)
        before = common.DESK_SENSITIVE_MINUTES
        common.DESK_SENSITIVE_MINUTES = None
        self.addCleanup(setattr, common, 'DESK_SENSITIVE_MINUTES', before)
        self.assertEqual(self.send('PATCH', '/api/users/S001/', token, {'fonction': 'OPÉ'})[0], 200)

    def test_verification_capped_by_the_session_end_is_asked_again(self) -> None:
        token = self.passkey_token()
        data = web_sessions.access_data(token)
        assert data is not None
        end = timezone.now() + timedelta(hours=2)
        WebSession.objects.filter(pk=data['s']).update(expires=end, verified_until=end)
        code, body = self.send('PATCH', '/api/users/S001/', token, {'fonction': 'OPÉ'})
        self.assertEqual((code, body.get('desk')), (403, 'verify'), body)

    # --- cartes d'invites ---------------------------------------------------------------------------------------

    def test_new_guest_cards_are_created_at_print(self) -> None:
        token = self.passkey_token()
        code, body = self.send('POST', '/api/users/guests/', token, {'count': 3, 'guest_hours': 24, 'comment': 'VPS'})
        self.assertEqual(code, 201, body)
        self.assertEqual(body['cards'], [])
        self.assertEqual((body['print']['kind'], body['print']['count']), (LabelPrintKind.CARD, 3))
        self.assertIn("3 cartes d'invités", body['print']['what'])
        self.assertFalse(Secouristes.objects.filter(guest=True).exists())  # rien tant que rien n'est imprime
        code, printed = self.call('POST', f'/api/label-prints/{body["print"]["id"]}/print/', {}, session=False)
        self.assertEqual(code, 200, printed)
        self.assertEqual(len(printed['guest_cards']), 3)
        self.assertTrue(all(card['badge_url'] and card['hours'] == 24 and card['comment'] == 'VPS'
                            for card in printed['guest_cards']))
        self.assertEqual(Secouristes.objects.filter(guest=True, guest_created_by=self.user).count(), 3)
        self.assertEqual(Operation.objects.filter(kind=OperationKind.USER, by='M:M001',
                                                  summary__contains='imprimée au poste depuis le bureau').count(), 3)
        # reimpression depuis les dernieres 24 h : plus de cle
        code, detail = self.call('GET', f'/api/label-prints/{body["print"]["id"]}/detail/', session=False)
        self.assertNotIn('guest_cards', detail)

    def test_reuse_and_reactivate_from_the_desk(self) -> None:
        unused = self.guest_card()
        old_hash = unused.key_hash
        token = self.passkey_token()
        code, body = self.send('POST', f'/api/users/guests/{unused.matricule}/', token, {'action': 'reuse'})
        self.assertEqual(code, 201, body)
        unused.refresh_from_db()
        self.assertEqual(unused.key_hash, old_hash)  # l'ancienne carte marche jusqu'a l'impression
        printed = self.call('POST', f'/api/label-prints/{body["print"]["id"]}/print/', {}, session=False)[1]
        unused.refresh_from_db()
        self.assertNotEqual(unused.key_hash, old_hash)
        self.assertEqual(printed['guest_cards'][0]['matricule'], unused.matricule)
        # invite qui revient : sans nouvelle carte, tout de suite ; avec, a l'impression
        back = self.guest_card(activated=True)
        code, body = self.send('POST', f'/api/users/guests/{back.matricule}/', token,
                               {'action': 'reactivate', 'guest_hours': 12})
        self.assertEqual((code, body['state'], body['hours']), (200, 'active', 12), body)
        self.assertNotIn('badge_url', body)
        back.guest_activated = timezone.now() - timedelta(days=5)
        back.save()
        code, body = self.send('POST', f'/api/users/guests/{back.matricule}/', token,
                               {'action': 'reactivate', 'guest_hours': 6, 'new_card': True})
        self.assertEqual(code, 201, body)
        back.refresh_from_db()
        self.assertEqual(back.guest_state(), 'expired')
        printed = self.call('POST', f'/api/label-prints/{body["print"]["id"]}/print/', {}, session=False)[1]
        back.refresh_from_db()
        self.assertEqual((back.guest_state(), back.guest_hours), ('active', 6))
        self.assertEqual(printed['guest_cards'][0]['prenom'], 'Léa')
        operation = Operation.objects.filter(kind=OperationKind.USER).latest('id')
        self.assertTrue(operation.details.get('guest_activation'))
        # mauvaise action : refusee avant l'impression
        code, body = self.send('POST', f'/api/users/guests/{back.matricule}/', token, {'action': 'reuse'})
        self.assertEqual(code, 400, body)

    def test_guest_card_settings_from_the_desk(self) -> None:
        card = self.guest_card()
        token = self.passkey_token()
        for data in ({'guest_hours': 72}, {'comment': 'Rangée dans le VPS'}, {'active': False}):
            code, body = self.send('PATCH', f'/api/users/{card.matricule}/', token, data)
            self.assertEqual(code, 200, (data, body))
        card.refresh_from_db()
        self.assertEqual((card.guest_hours, card.guest_comment, card.active), (72, 'Rangée dans le VPS', False))
        code, body = self.web('GET', '/api/users/guests/', token)
        self.assertEqual(body['cards'][0]['state'], 'disabled')

    # --- refus ------------------------------------------------------------------------------------------------

    def test_refusals(self) -> None:
        card = self.guest_card()
        card_pin = self.card_pin_token()
        shared = self.passkey_token(shared=True)
        for method, path, data in self.routes(card):
            for token, reason in ((None, 'login'), ('pas un jeton', 'login'), (card_pin, 'passkey'), (shared, 'shared')):
                code, body = self.request(method, path, token, data)
                self.assertEqual((code, body.get('desk')), (403, reason), (path, reason, body))
        self.assertFalse(Secouristes.objects.filter(matricule='N001').exists())
        self.assertEqual(Secouristes.objects.filter(guest=True).count(), 1)
        self.assertFalse(LabelPrint.objects.exists())

    def test_gestion_secouriste_and_chef_refused(self) -> None:
        card = self.guest_card()
        for role in (Role.NORMAL, Role.CHEF, Role.GESTION):
            self.user.role = role
            self.user.save()
            token = self.passkey_token()
            for method, path, data in self.routes(card):
                code, body = self.request(method, path, token, data)
                self.assertEqual((code, body.get('desk'), body.get('error')), (403, 'role', 'Réservé aux administrateurs'),
                                 (role, path, body))
        self.assertFalse(Secouristes.objects.filter(matricule='N001').exists())

    def test_first_admin_only_at_the_poste(self) -> None:
        Secouristes.objects.filter(role=Role.ADMIN).update(role=Role.NORMAL)
        code, body = self.web('POST', '/api/users/', None, {'matricule': 'Z001', 'nom': 'Pirate', 'prenom': 'Paul'})
        self.assertEqual((code, body.get('desk')), (403, 'login'), body)
        self.assertFalse(Secouristes.objects.filter(matricule='Z001').exists())
        code, body = self.call('POST', '/api/users/', {'matricule': 'Z001', 'nom': 'Premier', 'prenom': 'Admin'},
                               session=False)
        self.assertEqual((code, body['role']), (201, 'admin'), body)

    # --- poste inchange ---------------------------------------------------------------------------------------

    def test_poste_unchanged(self) -> None:
        card = self.guest_card()
        for method, path, data in self.routes(card):
            code, body = self.call(method, path, data)  # admin connecte au poste
            self.assertIn(code, (200, 201), (path, body))
        # le poste recoit toujours les cles a imprimer, et cree les cartes d'invites tout de suite
        code, body = self.call('POST', '/api/users/', {'matricule': 'N002', 'nom': 'Neuf', 'prenom': 'Noé'})
        self.assertTrue(body['badge_url'])
        code, body = self.call('POST', '/api/users/S001/renew-key/', {})
        self.assertTrue(body['badge_url'])
        code, body = self.call('POST', '/api/users/guests/', {'count': 2})
        self.assertEqual((code, len(body['cards'])), (201, 2))
        self.assertTrue(body['cards'][0]['badge_url'])
        self.assertFalse(LabelPrint.objects.exists())
        # personne de connecte : badge demande ; gestion : refuse, comme avant
        for method, path, data in self.routes(card):
            code, body = self.call(method, path, data, session=False)
            self.assertEqual((code, body['error']), (403, 'Scannez votre badge pour continuer'), path)
            self.assertNotIn('desk', body)
        from .. import views
        self.user.role = Role.GESTION
        self.user.save()
        code, body = self.call('GET', '/api/users/', session=views.session_token(self.user))
        self.assertEqual((code, body['error']), (403, 'Réservé aux administrateurs'))
