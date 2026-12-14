"""Web « bureau » : etiquettes demandees depuis l'ordinateur et rendues par le poste (label_prints.py, kinds reprint,
lot et card ; routes label-prints/desk/ de desk_patterns, garde desk_user). Voir docs/technique/web-bureau.md."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from django.utils import timezone

from .. import tasks
from ..models import (
    FrontKey, Items, ItemType, LabelPrint, LabelPrintKind, LotRequirements, Operation, OperationKind, Role, Secouristes,
    ServerSettings,
)
from .base import ApiTestCase
from . import test_desk_access
from .test_web_sessions import FakeDevice

DESK = '/api/label-prints/desk/'


class DeskPrintTests(ApiTestCase):
    # aides de DeskAccessTests (lue par son module : ses tests ne tournent pas deux fois) : requete du web, jetons
    # passkey et carte + PIN, refus attendu
    web = test_desk_access.DeskAccessTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token
    assertRefused = test_desk_access.DeskAccessTests.assertRefused

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()  # comme test_desk_access.DeskAccessTests.setUp
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        self.items = self.create(self.compresses, self.today + timedelta(days=90), 3)
        self.counted = ItemType.objects.create(type='sucres', name='Sucres', perissable=False, counted=True)
        LotRequirements.objects.filter(lot_type=self.lot_type).update(location='Poche avant')
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=self.garrot, quantity=1, location='Poche arrière')
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=self.counted, quantity=4, location='Poche avant')

    def desk_post(self, token: str, data: dict[str, Any], user: Secouristes | None = None) -> tuple[int, Any]:
        """POST du bureau : identifiants dans le corps, comme deskApi (web/bureau/api.js)."""
        user = user or self.user
        return self.web('POST', DESK, data={**data, 'user': {'matricule': user.matricule, 'session': token}})

    def poste_print(self, print_id: int) -> dict[str, Any]:
        code, body = self.call('POST', f'/api/label-prints/{print_id}/print/', {}, session=False)
        self.assertEqual(code, 200, body)
        return dict(body)

    # --- acces ------------------------------------------------------------------------------------------------

    def test_access(self) -> None:
        for path in (DESK, f'/api/label-prints/desk/lots/{self.lot.id}/'):
            self.assertEqual(self.web('GET', path, self.passkey_token())[0], 200, path)
            self.assertRefused(path, None, 'login')
            self.assertRefused(path, self.card_pin_token(), 'passkey')
            self.assertRefused(path, self.passkey_token(shared=True), 'shared')
            for role in (Role.NORMAL, Role.CHEF):
                self.user.role = role
                self.user.save()
                self.assertRefused(path, self.passkey_token(), 'role')
            self.user.role = Role.GESTION
            self.user.save()
        # ecriture : memes refus
        reprint = {'kind': 'reprint', 'items': [self.items[0].iid]}
        code, body = self.desk_post(self.card_pin_token(), reprint)
        self.assertEqual((code, body['desk']), (403, 'passkey'))
        self.user.role = Role.CHEF
        self.user.save()
        code, body = self.desk_post(self.passkey_token(), reprint)
        self.assertEqual((code, body['desk']), (403, 'role'))
        self.assertFalse(LabelPrint.objects.exists())

    def test_poste_still_works(self) -> None:
        code, body = self.call('GET', DESK)  # admin connecte au poste
        self.assertEqual(code, 200, body)
        self.assertIn('users', body)
        code, body = self.call('POST', DESK, {'kind': 'reprint', 'items': [self.items[0].iid]})
        self.assertEqual(code, 201, body)
        # poste distant (cle de front) : idem
        _, key = FrontKey.create('bureau-tech')
        response = self.client.get(DESK, **{'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1',
                                            'HTTP_X_QRPROTEC_KEY': key, 'HTTP_X_QRPROTEC_SESSION': self.operator_session})
        self.assertEqual(response.status_code, 200)
        # file du poste inchangee : la demande y est, avec ses items a l'impression
        code, body = self.call('GET', '/api/label-prints/pending/', session=False)
        self.assertEqual([row['kind'] for row in body['pending']], ['reprint'])

    # --- reimpression d'items ---------------------------------------------------------------------------------

    def test_reprint_items(self) -> None:
        token = self.passkey_token()
        iids = [item.iid for item in self.items[:2]]
        code, body = self.desk_post(token, {'kind': 'reprint', 'items': iids + [iids[0]]})
        self.assertEqual(code, 201, body)
        self.assertEqual((body['kind'], body['count'], body['type_name']), ('reprint', 2, 'Compresses'))
        self.assertEqual(body['queue'], 'M:M001')
        # file de la personne : mes envois, en attente
        code, listed = self.web('GET', DESK, token)
        self.assertEqual([row['id'] for row in listed['prints']], [body['id']])
        self.assertTrue(listed['prints'][0]['pending'])
        self.assertNotIn('users', listed)  # gestion : pas de carte de connexion
        # le poste l'imprime : items deja la, rien de cree
        before = Items.objects.count()
        printed = self.poste_print(body['id'])
        self.assertEqual([item['iid'] for item in printed['items']], iids)
        self.assertEqual(Items.objects.count(), before)
        code, listed = self.web('GET', DESK, token)
        self.assertFalse(listed['prints'][0]['pending'])
        self.assertTrue(listed['prints'][0]['printed'])

    def test_reprint_refusals(self) -> None:
        token = self.passkey_token()
        self.assertEqual(self.desk_post(token, {'kind': 'reprint', 'items': []})[0], 400)
        self.assertEqual(self.desk_post(token, {'kind': 'reprint', 'items': ['compre99999999xx']})[0], 404)
        self.items[0].deleted = timezone.now()
        self.items[0].save()
        code, body = self.desk_post(token, {'kind': 'reprint', 'items': [self.items[0].iid]})
        self.assertEqual(code, 400, body)
        self.assertIn('supprimé', body['error'])
        self.assertEqual(self.desk_post(token, {'kind': 'nimporte'})[0], 400)

    # --- etiquettes d'un lot ----------------------------------------------------------------------------------

    def test_lot_choices(self) -> None:
        code, body = self.web('GET', f'/api/label-prints/desk/lots/{self.lot.id}/', self.passkey_token())
        self.assertEqual(code, 200, body)
        self.assertEqual(body['locations'], ['Poche arrière', 'Poche avant'])  # ordre de la TECH (ici alphabetique)
        self.assertEqual([label['types'] for label in body['count_labels']], [['Sucres']])
        self.assertNotIn('verif_key', body)  # la cle ne sort que vers le poste
        self.assertEqual(self.web('GET', '/api/label-prints/desk/lots/nope/', self.passkey_token())[0], 404)

    def test_lot_labels_without_new_key(self) -> None:
        token = self.passkey_token()
        key = self.lot.verif_key
        options = {'public': True, 'key': True, 'locations': ['Poche arrière'], 'copies': 2, 'count': True}
        code, body = self.desk_post(token, {'kind': 'lot', 'lot': self.lot.id, 'options': options})
        self.assertEqual(code, 201, body)
        self.assertEqual(body['count'], 1 + 1 + 2 + 2)
        self.assertNotIn('lot_data', body)
        printed = self.poste_print(body['id'])
        self.assertEqual(printed['lot_data']['verif_key'], key)
        self.assertEqual(printed['options']['locations'], ['Poche arrière'])
        self.assertEqual(len(printed['lot_data']['count_labels']), 1)
        self.lot.refresh_from_db()
        self.assertEqual(self.lot.verif_key, key)

    def test_lot_new_key_at_print_only(self) -> None:
        token = self.passkey_token()
        key = self.lot.verif_key
        code, body = self.desk_post(token, {'kind': 'lot', 'lot': self.lot.id,
                                            'options': {'key': True, 'rotate': True}})
        self.assertEqual(code, 201, body)
        self.assertIn('nouvelle clé', body['what'])
        self.lot.refresh_from_db()
        self.assertEqual(self.lot.verif_key, key)  # demande pas imprimee : l'ancienne marche encore
        printed = self.poste_print(body['id'])
        self.lot.refresh_from_db()
        self.assertNotEqual(self.lot.verif_key, key)
        self.assertEqual(printed['lot_data']['verif_key'], self.lot.verif_key)
        operation = Operation.objects.filter(kind=OperationKind.LOT_KEY).get()
        self.assertEqual(operation.by, 'M:M001')

    def test_lot_refusals_and_replacement(self) -> None:
        token = self.passkey_token()
        lot = {'kind': 'lot', 'lot': self.lot.id}
        self.assertEqual(self.desk_post(token, {**lot, 'options': {}})[0], 400)  # rien coche
        self.assertEqual(self.desk_post(token, {**lot, 'options': {'rotate': True}})[0], 400)  # cle sans etiquette
        self.assertEqual(self.desk_post(token, {**lot, 'options': {'locations': ['Ailleurs']}})[0], 400)
        self.assertEqual(self.desk_post(token, {**lot, 'options': {'public': True, 'copies': 99}})[0], 400)
        first = self.desk_post(token, {**lot, 'options': {'public': True}})[1]
        second = self.desk_post(token, {**lot, 'options': {'key': True}})[1]
        self.assertIsNotNone(LabelPrint.objects.get(id=first['id']).cancelled)  # remplacee
        self.assertIsNone(LabelPrint.objects.get(id=second['id']).cancelled)

    # --- carte de connexion -----------------------------------------------------------------------------------

    def test_card_admin_only_and_renewed_at_print(self) -> None:
        other = Secouristes(matricule='S001', nom='Martin', prenom='Paul')
        other.renew_key()
        other.save()
        old_hash = other.key_hash
        # gestion : refuse
        code, body = self.desk_post(self.passkey_token(), {'kind': 'card', 'matricule': 'S001'})
        self.assertEqual((code, body['desk']), (403, 'role'))
        self.user.role = Role.ADMIN
        self.user.save()
        token = self.passkey_token()
        code, listed = self.web('GET', DESK, token)
        self.assertIn('S001', [user['matricule'] for user in listed['users']])
        code, body = self.desk_post(token, {'kind': 'card', 'matricule': 'S001'})
        self.assertEqual(code, 201, body)
        self.assertEqual(body['kind'], LabelPrintKind.CARD)
        self.assertNotIn('Martin', body['what'])  # API publique : pas de nom de famille
        other.refresh_from_db()
        self.assertEqual(other.key_hash, old_hash)  # l'ancienne carte marche tant que rien n'est imprime
        printed = self.poste_print(body['id'])
        other.refresh_from_db()
        self.assertNotEqual(other.key_hash, old_hash)
        self.assertTrue(printed['user_data']['badge_url'])
        self.assertEqual(printed['user_data']['nom'], 'Martin')  # poste : nom complet pour la carte
        # reimpression depuis les dernieres 24 h : la cle n'est plus connue
        code, detail = self.call('GET', f'/api/label-prints/{body["id"]}/detail/', session=False)
        self.assertEqual(code, 200)
        self.assertNotIn('user_data', detail)

    def test_card_refused_for_guest_and_inactive(self) -> None:
        self.user.role = Role.ADMIN
        self.user.save()
        token = self.passkey_token()
        other = Secouristes(matricule='S001', nom='Martin', prenom='Paul', active=False)
        other.renew_key()
        other.save()
        self.assertEqual(self.desk_post(token, {'kind': 'card', 'matricule': 'S001'})[0], 400)
        self.assertEqual(self.desk_post(token, {'kind': 'card', 'matricule': 'X999'})[0], 404)

    # --- annulation, file ---------------------------------------------------------------------------------------

    def test_cancel(self) -> None:
        token = self.passkey_token()
        body = self.desk_post(token, {'kind': 'reprint', 'items': [self.items[0].iid]})[1]
        code, cancelled = self.web('POST', f'/api/label-prints/desk/{body["id"]}/cancel/',
                                   data={'user': {'matricule': 'M001', 'session': token}})
        self.assertEqual(code, 200, cancelled)
        self.assertTrue(cancelled['cancelled'])
        code, error = self.call('POST', f'/api/label-prints/{body["id"]}/print/', {}, session=False)
        self.assertEqual(code, 409)

    def test_key_and_card_tasks_point_to_the_desk(self) -> None:
        settings = ServerSettings.get()
        settings.declared_identity = True  # les cles des lots n'expirent qu'avec le nom declare
        settings.save()
        Secouristes.objects.filter(matricule='M001').update(key_expires=self.today + timedelta(days=3))
        type(self.lot).objects.filter(id=self.lot.id).update(verif_key_expires=self.today + timedelta(days=3))
        rows = {row['link']: row for row in tasks._periodic_tasks(self.today)
                if row['title'].startswith('Renouveler')}
        self.assertEqual(rows['users']['desk'], 'etiquettes/carte')
        self.assertEqual(rows['lot_admin']['desk'], f'etiquettes/lot/{self.lot.id}/cle')
        for row in rows.values():
            self.assertIn('bureau', row['how'])
