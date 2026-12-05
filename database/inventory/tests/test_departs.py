"""Tests du back : departs en poste (departs.py), mise en avant au depart, scelle ouvert rouge."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .base import *  # noqa: F401,F403
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)

if TYPE_CHECKING:
    from inventory.models import Secouristes


class DepartTests(ApiTestCase):
    """Un depart : materiel scanne ou ajoute a la main, vérifs, depart, retour, cloture ; a plusieurs."""

    def setUp(self) -> None:
        super().setUp()
        self.chief = Secouristes(matricule='M003', nom='Chef', prenom='Claire', role='chef')
        self.chief.renew_key()
        self.chief.save()
        self.other = Secouristes(matricule='M002', nom='Martin', prenom='Paul')
        self.other.renew_key()
        self.other.save()
        self.garrot.consumable = False  # materiel : pas besoin de le scanner
        self.garrot.save()
        self.fresh = self.create(self.compresses, self.today + timedelta(days=200), 4)
        # Sac A verifie et complet : vert
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in self.fresh[:2]],
                                                               'user': 'M001'})

    def as_(self, user: Secouristes, path: str, data: Any = None) -> Any:
        return self.call('POST', path, {**(data or {}), 'user': {'matricule': user.matricule, 'key': user.new_key}},
                         local=False)

    def new_depart(self, user: Secouristes | None = None, **extra: Any) -> dict[str, Any]:
        code, body = self.as_(user or self.user, '/api/departs/', extra)
        self.assertEqual(code, 201, body)
        return body

    def act(self, depart: dict[str, Any], action: str, user: Secouristes | None = None, **data: Any) -> Any:
        return self.as_(user or self.user, f"/api/departs/{depart['id']}/{action}/", data)

    def test_verif_label_scanned_at_depart(self) -> None:
        """Lot pris en scannant son etiquette : sa vérif ne la redemande pas si la plupart des items y sont deja."""
        inside = [item.iid for item in self.fresh[:2]]
        stock = [item.iid for item in self.fresh[2:]]

        def verif(iids: list[str]) -> Any:
            return self.as_(self.user, '/api/verifs/', {'lots': [{'id': self.lot.id}], 'items': iids})

        code, body = verif(inside)
        self.assertEqual(code, 403)  # pas de depart : etiquette demandee
        self.assertTrue(body['label_required'])
        depart = self.new_depart()
        self.act(depart, 'scan', lot=self.lot.id)
        code, body = verif(stock)
        self.assertEqual(code, 403)  # items venus d'ailleurs : ambiguite, etiquette demandee
        code, body = verif(inside + stock[:1])
        self.assertEqual(code, 200, body)
        self.act(depart, 'leave')
        code, body = verif(inside)
        self.assertEqual(code, 403)  # parti : plus en preparation

    def test_full_flow(self) -> None:
        depart = self.new_depart()
        self.assertEqual((depart['stage'], depart['step'], depart['member']), ('prep', 1, True))
        code, body = self.act(depart, 'scan', lot=self.lot.id)
        self.assertEqual(code, 200, body)
        self.assertEqual(body['message'], 'Sac A pris')
        self.assertEqual(body['step'], 4)  # vert : pret a partir
        loose = self.fresh[2]
        code, body = self.act(depart, 'scan', self.other, item=loose.iid)  # a plusieurs : un autre secouriste
        self.assertEqual(code, 200, body)
        self.assertEqual([row['consumable'] for row in body['items']], [True])
        self.assertEqual({member['matricule'] for member in body['members']}, {'M001', 'M002'})
        garrot = self.create(self.garrot, None, 1)[0]
        code, body = self.act(depart, 'scan', item=garrot.iid)  # non consommable : compte a la main
        self.assertIn('pas besoin de scanner', body['message'])
        code, body = self.act(depart, 'count', type='garrot', delta=1)
        self.assertEqual(code, 200, body)
        row = next(row for row in body['items'] if row['type'] == 'garrot')
        self.assertEqual((row['quantity'], row['consumable']), (2, False))
        code, body = self.act(depart, 'leave')
        self.assertEqual(code, 200, body)
        self.assertEqual((body['stage'], body['step']), ('out', 5))
        loose.refresh_from_db()
        self.assertEqual(loose.status, 'out')  # le consommable sort du stock
        garrot.refresh_from_db()
        self.assertEqual(garrot.status, 'active')  # le materiel non consommable ne bouge pas
        self.assertEqual(Lots.objects.get(id=self.lot.id).outings, 1)
        lots = self.call('GET', '/api/lots/')[1]
        self.assertEqual(next(row for row in lots if row['id'] == self.lot.id)['out_with'], depart['name'])
        self.assertFalse(Lots.objects.get(id=self.lot.id).verif_recommended)  # pas pendant le poste
        code, body = self.act(depart, 'back')
        self.assertEqual((body['stage'], body['step'], body['to_return']), ('back', 6, 1))
        code, body = self.act(depart, 'scan', item=loose.iid)
        self.assertEqual(code, 200, body)
        self.assertIn('remis en stock', body['message'])
        loose.refresh_from_db()
        self.assertEqual(loose.status, 'active')
        code, body = self.act(depart, 'close')
        self.assertEqual(code, 200, body)
        self.assertEqual(body['stage'], 'closed')
        self.assertEqual(body['lots'][0]['id'], self.lot.id)  # les lots du depart, pas ecrases par le resume
        self.assertEqual(body['closed_summary']['lots'][0], self.lot.name)
        lot = Lots.objects.get(id=self.lot.id)
        self.assertTrue(lot.verif_recommended)
        self.assertEqual(lot.back_from_list, depart['name'])
        state = self.call('GET', f'/api/lots/{self.lot.id}/')[1]['state']
        self.assertEqual(state['label'], '⚠ Vérif recommandée, rentré de poste')
        self.assertEqual(Operation.objects.filter(kind=OperationKind.DEPART).count(), 4)

    def test_unreturned_consumable_used(self) -> None:
        depart = self.new_depart()
        self.act(depart, 'scan', item=self.fresh[3].iid)
        self.act(depart, 'leave')
        code, body = self.act(depart, 'close-preview')
        self.assertEqual(body['used'], ['Compresses'])
        self.act(depart, 'close')
        item = Items.objects.get(iid=self.fresh[3].iid)
        self.assertEqual(item.status, 'missing')
        self.assertTrue(ItemMovement.objects.filter(item=item, kind=MovementKind.USED).exists())

    def test_verif_before_leaving(self) -> None:
        never = Lots.objects.create(lot_type=self.lot_type, name='Sac B', created_by='test')
        depart = self.new_depart()
        code, body = self.act(depart, 'scan', lot=never.id)
        self.assertIn('Jamais vérifié', body['message'])
        self.assertEqual(body['step'], 2)
        self.assertEqual(body['lots'][0]['verifs'][0]['id'], never.id)
        code, body = self.act(depart, 'leave')
        self.assertEqual(code, 409, body)  # le front deconseille fortement, puis « Partir quand même »
        self.assertTrue(body['confirm'])
        self.assertEqual(body['lots'][0]['name'], 'Sac B')
        code, body = self.act(depart, 'leave', force=True)
        self.assertEqual(code, 200, body)
        self.assertTrue(body['lots'][0]['unverified'])
        self.assertEqual(body['lots'][0]['unverified_state'], 'Jamais vérifié')

    def test_urgent_skips_orange_and_lists_red(self) -> None:
        orange = self.lot
        Lots.objects.filter(id=orange.id).update(verif_recommended=True, marked_used=timezone.now())
        red = Lots.objects.create(lot_type=self.lot_type, name='Sac R', created_by='test')
        old = self.create(self.compresses, self.today - timedelta(days=2), 2)
        self.call('POST', f'/api/lots/{red.id}/verif/', {'items': [self.fresh[2].iid], 'user': 'M001'})
        Items.objects.filter(iid=old[0].iid).update(location=red, status='active')  # un perime reste dedans
        code, body = self.as_(self.user, '/api/departs/', {'urgent': True})
        self.assertEqual(code, 403, body)  # un secouriste ne cree pas de depart urgent
        depart = self.new_depart(self.chief, urgent=True)
        self.act(depart, 'scan', self.chief, lot=orange.id)
        code, body = self.act(depart, 'scan', self.chief, lot=red.id)
        rows = {row['id']: row for row in body['lots']}
        self.assertEqual(rows[orange.id]['verifs'], [])  # orange : pas de vérif en urgence
        self.assertEqual(rows[orange.id]['shopping'], [])
        shopping = rows[red.id]['shopping']
        self.assertEqual((shopping[0]['type'], shopping[0]['quantity']), ('compre', 1))
        self.assertIn('1 périmé', shopping[0]['reasons'])
        self.assertEqual([verif['id'] for verif in rows[red.id]['verifs']], [red.id])  # le rouge garde sa vérif

    def test_quick_depart_named_and_mine_first(self) -> None:
        """« Créer un départ » sans rien : « Départ du <date> », le créateur dedans, son départ en tête de liste."""
        other = self.new_depart(self.other)
        mine = self.new_depart(self.user)
        self.assertEqual(mine['name'], 'Départ du ' + self.today.strftime('%d/%m'))
        self.assertTrue(mine['member'])
        self.assertEqual(self.as_(self.user, '/api/departs/list/')[1]['departs'][0]['id'], mine['id'])
        self.assertEqual(self.as_(self.other, '/api/departs/list/')[1]['departs'][0]['id'], other['id'])

    def test_planned_by_chief(self) -> None:
        code, body = self.as_(self.user, '/api/departs/', {'planned': True, 'date': self.today.isoformat()})
        self.assertEqual(code, 403, body)  # seuls les chefs prevoient
        depart = self.new_depart(self.chief, planned=True, date=(self.today + timedelta(days=3)).isoformat(),
                                 members=['M002'], plans=[{'lot_type': 'sacpse', 'quantity': 1},
                                                          {'type': 'garrot', 'quantity': 2}], name='Concert')
        self.assertEqual((depart['stage'], depart['step']), ('planned', 0))
        listed = self.as_(self.other, '/api/departs/list/')[1]
        self.assertTrue(listed['departs'][0]['member'])  # « Vous faites partie de ce départ »
        self.assertFalse(listed['can_plan'])
        code, body = self.act(depart, 'scan', self.other, lot=self.lot.id)
        self.assertEqual(code, 400)  # a commencer d'abord
        code, body = self.act(depart, 'start', self.other)
        self.assertEqual((code, body['stage']), (200, 'prep'))
        code, body = self.act(depart, 'scan', self.other, lot=self.lot.id)
        plans = {row.get('lot_type') or row.get('type'): row for row in body['plans']}
        self.assertEqual((plans['sacpse']['taken'], plans['garrot']['taken']), (1, 0))
        from .. import tasks
        kinds = [row['kind'] for row in tasks.events(self.today)['events']]
        self.assertNotIn('depart', kinds)  # commence : plus dans « À venir »

    def test_lots_rules(self) -> None:
        from ..models import LotTypeSlot
        vps_type = LotType.objects.create(type='vpsxxx', name='VPS', unique=True, depart_no_scan=True)
        LotTypeSlot.objects.create(lot_type=vps_type, name='Sac', accepted=['sacpse'])
        vps = Lots.objects.create(lot_type=vps_type, name='VPS', created_by='test')
        Lots.objects.filter(id=self.lot.id).update(parent=vps)
        depart = self.new_depart()
        code, body = self.act(depart, 'scan', lot=self.lot.id)
        self.assertEqual(code, 400)  # place fixe : on prend le VPS
        self.assertIn('ajoutez-le à la main', body['error'])
        free = Lots.objects.create(lot_type=self.lot_type, name='Sac F', created_by='test')
        code, body = self.act(depart, 'add-lot', lot=free.id)
        self.assertEqual(code, 400)  # un lot qui se scanne ne s'ajoute pas a la main
        code, body = self.act(depart, 'add-lot', lot=vps.id)
        self.assertEqual(code, 200, body)  # VPS : pris sans scanner
        self.assertEqual(body['lots'][0]['sub_lots'], ['Sac A'])
        other = self.new_depart(self.other)
        code, body = self.act(other, 'add-lot', self.other, lot=vps.id)
        self.assertEqual(code, 400)  # deja pris par un autre depart
        self.assertIn('déjà pris', body['error'])
        code, body = self.act(depart, 'cancel', self.other)
        self.assertEqual(code, 403)  # ni membre, ni chef
        code, body = self.act(depart, 'cancel')
        self.assertEqual(code, 200, body)
        code, body = self.act(other, 'add-lot', self.other, lot=vps.id)
        self.assertEqual(code, 200, body)  # annule : le VPS est libre

    def test_planned_no_scan_taken_and_missing_stays_step_1(self) -> None:
        """Test d'Hippolyte (2026-12-05) : VPS prevu (pris sans scanner) pris d'office au commencement, sans
        « Prendre » ; la trousse prevue pas scannee garde l'etape 1, et « Partir » demande confirmation."""
        from ..models import LotTypeSlot
        vps_type = LotType.objects.create(type='vpsxxx', name='VPS', unique=True, depart_no_scan=True)
        LotTypeSlot.objects.create(lot_type=vps_type, name='Sac', accepted=['sacpse'])
        vps = Lots.objects.create(lot_type=vps_type, name='VPS A', created_by='test')
        Lots.objects.filter(id=self.lot.id).update(parent=vps)
        kit_type = LotType.objects.create(type='trousse', name='Trousse de secours')
        Lots.objects.create(lot_type=kit_type, name='Trousse 1', created_by='test')
        depart = self.new_depart(self.chief, planned=True, date=self.today.isoformat(), members=['M002'],
                                 plans=[{'lot_type': 'vpsxxx', 'quantity': 1}, {'lot_type': 'trousse', 'quantity': 1}])
        listed = self.as_(self.other, '/api/departs/list/')[1]['departs'][0]
        self.assertTrue(listed['top'] and listed['today'])  # prevu aujourd'hui, le sien : en haut
        code, body = self.act(depart, 'start', self.other)
        self.assertEqual(code, 200, body)
        plans = {row['lot_type']: row for row in body['plans']}
        self.assertEqual(plans['vpsxxx']['taken'], 1)  # pris d'office
        self.assertEqual(plans['vpsxxx']['lots'][0]['name'], 'VPS A')
        self.assertTrue(plans['vpsxxx']['lots'][0]['manual'])
        self.assertEqual(plans['trousse']['taken'], 0)
        self.assertEqual(body['step'], 1)  # trousse pas prise : toujours « Matériel à prendre »
        self.assertEqual([row['name'] for row in body['missing']], ['Trousse de secours'])
        code, body = self.act(depart, 'leave', self.other)
        self.assertEqual(code, 409, body)
        self.assertEqual(body['missing'][0]['name'], 'Trousse de secours')
        code, body = self.act(depart, 'leave', self.other, force=True)
        self.assertEqual((code, body['stage']), (200, 'out'))

    def test_list_order_in_progress_on_top(self) -> None:
        """Liste des departs : en cours en haut (au-dessus des boutons), prevus des autres jours en dessous."""
        later = self.new_depart(self.chief, planned=True, date=(self.today + timedelta(days=2)).isoformat(),
                                members=['M001'])
        running = self.new_depart(self.other)
        rows = self.as_(self.user, '/api/departs/list/')[1]['departs']
        self.assertEqual([(row['id'], row['top']) for row in rows], [(running['id'], True), (later['id'], False)])

    def test_options_featured_hidden(self) -> None:
        from .. import departs
        LotType.objects.filter(type='sacpse').update(depart_show='featured')
        kit = LotType.objects.create(type='kitacc', name='Kit accouchement', depart_show='hidden')
        Lots.objects.create(lot_type=kit, name='Kit 1', created_by='test')
        ItemType.objects.filter(type='garrot').update(depart_show='featured')
        storage = LotType.objects.create(type='armoir', name='Armoire', storage=True, unique=True)
        Lots.objects.create(lot_type=storage, name='Armoire 1', created_by='test')
        Lots.objects.create(lot_type=self.lot_type, name='Sac réserve', created_by='test', depart_show='hidden')
        body = self.as_(self.user, '/api/departs/options/')[1]
        names = [row['name'] for row in body['lots']]
        self.assertEqual(names, ['Sac A'])  # ni le kit masque, ni le rangement, ni le lot masque
        self.assertTrue(body['lots'][0]['featured'])
        self.assertEqual(body['types'][0]['type'], 'garrot')
        self.assertEqual([row['type'] for row in body['lot_types']], ['sacpse'])
        # le scan prend quand meme un lot masque
        depart = self.new_depart()
        kit_lot = Lots.objects.get(name='Kit 1')
        code, body = self.act(depart, 'scan', lot=kit_lot.id)
        self.assertEqual(code, 200, body)
        self.assertEqual(departs.type_show(ItemType(type='x', name='x', physical=False)), 'hidden')

    def test_poste_settings(self) -> None:
        """Poste : « Au départ » des types de lots, types d'items et lots, « Pris sans scanner au départ »."""
        code, body = self.call('PATCH', '/api/lot-types/sacpse/', {'depart_show': 'featured', 'depart_no_scan': True})
        self.assertEqual(code, 200, body)
        self.assertEqual((body['depart_show'], body['depart_no_scan']), ('featured', True))
        code, body = self.call('PATCH', '/api/item-types/garrot/', {'depart_show': 'hidden'})
        self.assertEqual((code, body['depart_show']), (200, 'hidden'))
        code, body = self.call('PATCH', f'/api/lots/{self.lot.id}/update/', {'depart_show': 'hidden'})
        self.assertEqual((code, body['depart_show']), (200, 'hidden'))
        code, body = self.call('PATCH', f'/api/lots/{self.lot.id}/update/', {'depart_show': ''})
        self.assertEqual((code, body['depart_show']), (200, ''))  # comme son type
        code, body = self.call('PATCH', '/api/item-types/garrot/', {'depart_show': 'bof'})
        self.assertEqual(code, 400)

    def test_late_notification_once(self) -> None:
        from .. import departs
        from ..models import Depart
        depart = self.new_depart()
        self.act(depart, 'scan', lot=self.lot.id)
        self.act(depart, 'leave')
        sent: list[str] = []
        self.addCleanup(setattr, departs.notifications, 'notify_admins', departs.notifications.notify_admins)
        departs.notifications.notify_admins = lambda event, title, message, **web: sent.append(event) or 1  # type: ignore[assignment,func-returns-value]
        self.assertEqual(departs.check_late(), [])
        later = timezone.now() + timedelta(hours=25)
        self.assertEqual(departs.check_late(later), [depart['name']])
        self.assertEqual(departs.check_late(later), [])  # une seule fois
        self.assertEqual(sent, ['depart_late'])
        self.assertEqual(Depart.objects.get(id=depart['id']).stage, 'out')  # jamais clos tout seul

    def test_live_broadcast(self) -> None:
        from .. import restock_notes
        sent: list[dict[str, Any]] = []
        self.addCleanup(setattr, restock_notes.hub, 'send', restock_notes.hub.send)
        restock_notes.hub.send = sent.append  # type: ignore[method-assign]
        with self.captureOnCommitCallbacks(execute=True):
            depart = self.new_depart()
        with self.captureOnCommitCallbacks(execute=True):
            self.act(depart, 'scan', lot=self.lot.id)
        self.assertEqual(sent[-1], {'type': 'departs', 'ids': [depart['id']]})

    def test_fiche_departure(self) -> None:
        depart = self.new_depart(lots=[self.lot.id])  # « Créer un départ avec ce lot »
        self.assertEqual([row['id'] for row in depart['lots']], [self.lot.id])
        body = self.call('GET', f'/api/lots/{self.lot.id}/')[1]
        self.assertEqual(body['departure']['depart']['id'], depart['id'])
        self.assertFalse(body['departure']['depart']['out'])


class SealOpenedTests(ApiTestCase):
    """Un scelle ouvert ne peut pas etre utilise : rouge partout jusqu'a une vérif complete (Hippolyte, 2026-12-03)."""

    def test_opened_seal_is_red(self) -> None:
        items = self.create(self.compresses, self.today + timedelta(days=200), 2)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in items],
                                                                            'user': 'M001'})
        self.assertEqual(code, 200, body)
        services.seal_lot(Lots.objects.get(id=self.lot.id), 'M:M001', '42')
        services.open_seal_with_label(Lots.objects.get(id=self.lot.id), 'M:M001')
        state = self.call('GET', f'/api/lots/{self.lot.id}/')[1]['state']
        self.assertEqual((state['kind'], state['code']), ('bad', 'opened'))
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in items], 'user': 'M001'})
        state = self.call('GET', f'/api/lots/{self.lot.id}/')[1]['state']
        self.assertEqual(state['kind'], 'ok')
