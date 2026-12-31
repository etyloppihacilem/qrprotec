"""Web « bureau » : apercu avant impression (label-prints/desk/preview/, rien d'enregistre, cles remplacees) et
etiquettes d'une serie de lots envoyees ensemble (kind `lots` de label-prints/desk/). Voir docs/technique/web-bureau.md,
« Aperçu avant impression »."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from .. import label_prints
from ..models import LabelPrint, LabelPrintKind, LotType, Lots, Role, Secouristes, ServerSettings
from .base import ApiTestCase
from . import test_desk_access
from .test_web_sessions import FakeDevice

DESK = '/api/label-prints/desk/'
PREVIEW = '/api/label-prints/desk/preview/'


class DeskPrintPreviewTests(ApiTestCase):
    web = test_desk_access.DeskAccessTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()
        self.items = self.create(self.compresses, self.today + timedelta(days=90), 3)

    def post(self, path: str, token: str, data: dict[str, Any]) -> tuple[int, Any]:
        """POST du bureau : identifiants dans le corps, comme deskApi (web/bureau/api.js)."""
        return self.web('POST', path, data={**data, 'user': {'matricule': self.user.matricule, 'session': token}})

    def set_role(self, role: str) -> None:
        self.user.role = role
        self.user.save()

    # --- acces ------------------------------------------------------------------------------------------------

    def test_preview_access(self) -> None:
        body = {'kind': 'reprint', 'items': [self.items[0].iid]}
        self.assertEqual(self.post(PREVIEW, self.passkey_token(), body)[0], 200)
        code, answer = self.web('POST', PREVIEW, data=body)
        self.assertEqual((code, answer['desk']), (403, 'login'))
        code, answer = self.post(PREVIEW, self.card_pin_token(), body)
        self.assertEqual((code, answer['desk']), (403, 'passkey'))
        code, answer = self.post(PREVIEW, self.passkey_token(shared=True), body)
        self.assertEqual((code, answer['desk']), (403, 'shared'))
        for role in (Role.NORMAL, Role.CHEF):
            self.set_role(role)
            code, answer = self.post(PREVIEW, self.passkey_token(), body)
            self.assertEqual((code, answer['desk']), (403, 'role'))
        self.assertFalse(LabelPrint.objects.exists())

    def test_poste_still_works(self) -> None:
        code, answer = self.call('POST', PREVIEW, {'kind': 'reprint', 'items': [self.items[0].iid]})
        self.assertEqual(code, 200, answer)
        code, answer = self.call('POST', DESK, {'kind': 'lots', 'lots': [self.lot.id]})
        self.assertEqual(code, 201, answer)

    # --- apercu -----------------------------------------------------------------------------------------------

    def test_reprint_preview_creates_nothing(self) -> None:
        iids = [item.iid for item in self.items]
        code, answer = self.post(PREVIEW, self.passkey_token(), {'kind': 'reprint', 'items': iids})
        self.assertEqual(code, 200, answer)
        [request] = answer['requests']
        self.assertEqual((request['kind'], request['count'], request['preview']), ('reprint', 3, True))
        # comme le poste la lira (GET label-prints/<id>/) : les items complets, dans l'ordre
        self.assertEqual([item['iid'] for item in request['items']], iids)
        self.assertEqual(request['items'][0]['type_name'], 'Compresses')
        self.assertTrue(answer['printed_by'])
        self.assertFalse(LabelPrint.objects.exists())

    def test_preview_same_refusals_as_sending(self) -> None:
        token = self.passkey_token()
        self.assertEqual(self.post(PREVIEW, token, {'kind': 'reprint', 'items': ['inconnu']})[0], 404)
        self.assertEqual(self.post(PREVIEW, token, {'kind': 'lot', 'lot': self.lot.id, 'options': {}})[0], 400)
        self.assertEqual(self.post(PREVIEW, token, {'kind': 'items'})[0], 400)
        self.assertEqual(self.post(PREVIEW, token, {'requests': []})[0], 400)
        many = [{'kind': 'reprint', 'items': [self.items[0].iid]}] * 21
        self.assertEqual(self.post(PREVIEW, token, {'requests': many})[0], 400)

    def test_lot_preview_hides_the_key(self) -> None:
        key = self.lot.verif_key
        options = {'public': True, 'key': True, 'rotate': True}
        code, answer = self.post(PREVIEW, self.passkey_token(), {'kind': 'lot', 'lot': self.lot.id, 'options': options})
        self.assertEqual(code, 200, answer)
        [request] = answer['requests']
        lot = request['lot_data']
        self.assertEqual(lot['verif_key'], label_prints.PREVIEW_KEY)
        self.assertIn(label_prints.PREVIEW_KEY, lot['private_url'])
        self.assertNotIn(key, str(answer))  # la cle ne part jamais vers le web
        self.assertIsNone(lot['verif_key_expires'])  # nouvelle cle : sa date n'est connue qu'a l'impression
        self.lot.refresh_from_db()
        self.assertEqual(self.lot.verif_key, key)
        self.assertFalse(LabelPrint.objects.exists())

    def test_card_preview_admins_only_badge_unchanged(self) -> None:
        other = Secouristes(matricule='S001', nom='Martin', prenom='Paul')
        other.renew_key()
        other.save()
        old_hash = other.key_hash
        body = {'kind': 'card', 'matricule': 'S001'}
        code, answer = self.post(PREVIEW, self.passkey_token(), body)
        self.assertEqual((code, answer['desk']), (403, 'role'))
        self.set_role(Role.ADMIN)
        code, answer = self.post(PREVIEW, self.passkey_token(), body)
        self.assertEqual(code, 200, answer)
        user = answer['requests'][0]['user_data']
        self.assertIn(label_prints.PREVIEW_KEY, user['badge_url'])
        self.assertEqual(user['prenom'], 'Paul')
        other.refresh_from_db()
        self.assertEqual(other.key_hash, old_hash)
        self.assertFalse(LabelPrint.objects.exists())

    # --- serie de lots ----------------------------------------------------------------------------------------

    def make_lot(self, name: str, lot_type: LotType | None = None) -> Lots:
        lot = Lots(lot_type=lot_type or self.lot_type, name=name, created_by='test')
        lot.save()
        return lot

    def test_series_sent_together(self) -> None:
        second = self.make_lot('Sac B')
        sealed_type = LotType.objects.create(type='kitscel', name='Kit scellé', seal_required=True)
        sealed = self.make_lot('Kit 1', sealed_type)
        token = self.passkey_token()
        ids = [self.lot.id, second.id, sealed.id]
        # apercu : une demande par lot qui a une etiquette, rien d'enregistre
        code, answer = self.post(PREVIEW, token, {'kind': 'lots', 'lots': ids})
        self.assertEqual(code, 200, answer)
        self.assertEqual([request['lot'] for request in answer['requests']], [self.lot.id, second.id])
        self.assertFalse(LabelPrint.objects.exists())
        # sans nom declare : la publique seulement (le badge suffit), pas pour un lot a scelle obligatoire
        code, answer = self.post(DESK, token, {'kind': 'lots', 'lots': ids})
        self.assertEqual(code, 201, answer)
        self.assertEqual(answer['count'], 2)
        rows = list(LabelPrint.objects.order_by('id'))
        self.assertEqual([(row.kind, row.lot_id) for row in rows], [(LabelPrintKind.LOT, self.lot.id),
                                                                     (LabelPrintKind.LOT, second.id)])
        self.assertEqual({row.queue for row in rows}, {f'M:{self.user.matricule}'})
        self.assertTrue(all(row.options['public'] and not row.options['key'] for row in rows))
        # nom declare permis : cles aussi (celle du kit a scelle seule), la demande en attente d'un lot remplacee
        settings = ServerSettings.get()
        settings.declared_identity = True
        settings.save()
        code, answer = self.post(DESK, token, {'kind': 'lots', 'lots': ids})
        self.assertEqual((code, answer['count']), (201, 5))
        kit = LabelPrint.objects.get(lot=sealed)
        self.assertEqual((kit.options['public'], kit.options['key']), (False, True))
        for row in rows:
            row.refresh_from_db()
            self.assertIsNotNone(row.cancelled)

    def test_series_storage_and_refusals(self) -> None:
        storage_type = LotType.objects.create(type='armoire', name='Armoire', storage=True)
        storage = self.make_lot('Armoire 1', storage_type)
        token = self.passkey_token()
        code, answer = self.post(DESK, token, {'kind': 'lots', 'lots': [storage.id]})
        self.assertEqual(code, 201, answer)
        row = LabelPrint.objects.get()
        self.assertEqual((row.options['key'], row.options['public'], row.count), (True, False, 1))  # etiquette de rangement
        self.assertEqual(self.post(DESK, token, {'kind': 'lots', 'lots': []})[0], 400)
        self.assertEqual(self.post(DESK, token, {'kind': 'lots', 'lots': ['inconnu']})[0], 404)
