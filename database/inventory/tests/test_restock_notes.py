"""Tests du back : reassort note en poste (« Noter le réassort », « Faire le réassort »), vérif nécessaire, score de
fiabilite du reassort, vérifs récentes et liste de materiel."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .base import *  # noqa: F401,F403
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)
from .. import restock_notes
from ..live import LiveSession, Participant, hub as live_hub
from ..models import RestockNote, SeenWhile

if TYPE_CHECKING:
    from inventory.models import Items


class RestockNotesTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.inside = self.create(self.compresses, self.today + timedelta(days=60), 2)
        self.items_in(self.inside)
        Lots.objects.filter(id=self.lot.id).update(last_verif=timezone.now())
        self.badge = {'matricule': 'M001', 'key': self.user.new_key}

    def items_in(self, items: list[Items]) -> None:
        Items.objects.filter(iid__in=[item.iid for item in items]).update(location=self.lot)

    def lot_data(self) -> Any:
        return self.call('GET', f'/api/lots/{self.lot.id}/', local=False)[1]

    def note(self, data: dict[str, Any], local: bool = False) -> Any:
        return self.call('POST', f'/api/lots/{self.lot.id}/restock-notes/', dict(data, user=self.badge), local=local)

    def test_note_then_restock(self) -> None:
        self.assertEqual(self.lot_data()['state']['code'], 'verified')
        # liste et types proposes (ceux du lot d'abord)
        code, body = self.note({})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['notes'], [])
        self.assertEqual(body['types'][0]['type'], 'compre')
        self.assertTrue(body['types'][0]['expected'])
        # deux secouristes notent : la meme liste
        code, body = self.note({'type': 'compre', 'add': 1})
        self.assertEqual(code, 200, body)
        code, body = self.note({'type': 'compre', 'add': 1})
        self.assertEqual(body['notes'][0]['quantity'], 2)
        self.assertEqual(body['lot']['state']['code'], 'restock')
        self.assertEqual(body['lot']['state']['kind'], 'warn')
        self.assertEqual(body['lot']['restock_todo'], 2)
        # sans badge : refuse
        code, _ = self.call('POST', f'/api/lots/{self.lot.id}/restock-notes/', {'type': 'compre', 'add': 1},
                            local=False)
        self.assertEqual(code, 403)
        # rouge l'emporte sur orange
        RestockNote.objects.filter(lot=self.lot).update(quantity=2)
        Lots.objects.filter(id=self.lot.id).update(verif_required=True)
        self.assertEqual(self.lot_data()['state']['code'], 'required')
        Lots.objects.filter(id=self.lot.id).update(verif_required=False)
        # faire le reassort : 1 seule compresse dans le stock
        new = self.create(self.compresses, self.today + timedelta(days=200), 1)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock/',
                               {'items': [new[0].iid], 'labels': [self.lot.id], 'user': self.badge}, local=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(body['moved'], [new[0].iid])
        self.assertEqual(body['lots'][0]['added'], 1)
        self.assertEqual(body['lots'][0]['consumed'], 2)
        self.assertEqual(body['lots'][0]['left'], 1)
        # les deux compresses consommees sont retirees, la nouvelle est la
        statuses = dict(Items.objects.filter(iid__in=[item.iid for item in self.inside + new])
                        .values_list('iid', 'status'))
        self.assertEqual(statuses[new[0].iid], ItemStatus.ACTIVE)
        self.assertEqual(sorted(statuses[item.iid] for item in self.inside), [ItemStatus.MISSING] * 2)
        lot = self.lot_data()
        self.assertEqual(lot['restock_notes'][0]['quantity'], 1)  # pas pu tout remettre : reste sur la liste
        self.assertEqual(lot['state']['code'], 'incomplete')  # rouge : il manque une compresse
        # second reassort : plus rien a retirer (deja fait), la liste se vide
        more = self.create(self.compresses, self.today + timedelta(days=200), 1)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock/',
                               {'items': [more[0].iid], 'labels': [self.lot.id], 'user': self.badge}, local=False)
        self.assertEqual(body['lots'][0]['consumed'], 0)
        lot = self.lot_data()
        self.assertEqual(lot['restock_notes'], [])
        self.assertTrue(lot['complete'])
        self.assertEqual(lot['state']['code'], 'recommended')  # reglage par defaut : vérif recommandee
        self.assertEqual(lot['restocked_items'], 2)
        # vérifs récentes : le reassort y est, avec son resume
        code, rows = self.call('POST', '/api/verifs/recent/', {'user': self.badge}, local=False)
        self.assertEqual(code, 200, rows)
        restocks = [row for row in rows if row.get('kind') == 'restock']
        self.assertEqual(len(restocks), 2)
        self.assertTrue(restocks[0]['noted'])
        self.assertEqual(restocks[1]['consumed'], 2)
        self.assertIn('Compresses', restocks[1]['summary'])
        # le premier, valide avant la fin (une compresse pas remise) : « réassort incomplet »
        self.assertEqual((restocks[1]['left'], restocks[0]['left']), (1, 0))

    def test_present_items_reduce_restock(self) -> None:
        # 2 compresses attendues, 2 notées utilisées : l'une scannée déjà là, il n'en reste qu'une à remettre ;
        # les deux scannées déjà là : le réassort est fait sans rien ajouter
        self.note({'type': 'compre', 'add': 2})
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock/',
                               {'items': [self.inside[0].iid], 'labels': [self.lot.id], 'user': self.badge}, local=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(body['lots'][0]['left'], 1)
        self.note({'type': 'compre', 'add': 1})  # de nouveau 2 notées
        self.assertEqual(RestockNote.objects.get(lot=self.lot).quantity, 2)
        self.items_in(self.inside)
        Items.objects.filter(iid__in=[item.iid for item in self.inside]).update(status=ItemStatus.ACTIVE)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock/',
                               {'items': [item.iid for item in self.inside], 'labels': [self.lot.id], 'user': self.badge},
                               local=False)
        self.assertEqual(code, 200, body)
        self.assertFalse(RestockNote.objects.filter(lot=self.lot).exists())
        self.assertEqual(Items.objects.filter(iid__in=[item.iid for item in self.inside], status=ItemStatus.ACTIVE).count(), 2)

    def test_left_after_units(self) -> None:
        # sérum attendu en mL (100 mL), rempli par des flacons de 10 mL et des sachets de 5 mL ; 2 flacons notés
        rows = [{'type': 'serum0', 'required': 100, 'fills': {'flacon': 10, 'sachet': 5}},
                {'type': 'compre', 'required': 4}]
        self.assertEqual(restock_notes._left_after(rows, 'flacon', ['flacon'] * 8 + ['sachet'], {}), 2)  # 85 mL : 15 mL, 2 flacons
        self.assertEqual(restock_notes._left_after(rows, 'flacon', ['flacon'] * 9, {'sachet': 2}), 0)
        self.assertEqual(restock_notes._left_after(rows, 'sachet', ['flacon'] * 9, {}), 2)
        self.assertEqual(restock_notes._left_after(rows, 'compre', ['compre'] * 3, {}), 1)
        self.assertEqual(restock_notes._left_after(rows, 'compre', ['compre'] * 3, {'compre': 1}), 0)
        self.assertIsNone(restock_notes._left_after(rows, 'gants0', [], {}))

    def test_restock_validated_empty_stays_in_recent(self) -> None:
        # réassort validé sans rien ranger : rien ne bouge, mais il est dans le suivi, incomplet
        self.note({'type': 'compre', 'add': 1})
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock/',
                               {'items': [], 'labels': [self.lot.id], 'user': self.badge}, local=False)
        self.assertEqual(code, 200, body)
        code, rows = self.call('POST', '/api/verifs/recent/', {'user': self.badge}, local=False)
        restocks = [row for row in rows if row.get('kind') == 'restock']
        self.assertEqual([row['left'] for row in restocks], [1])

    def test_restock_keeps_scanned_items(self) -> None:
        # une compresse notee utilisee ; au reassort on scanne celle qui reste (deja dans le lot) et une nouvelle :
        # la compresse vue n'est jamais retiree comme consommee, c'est l'autre
        self.note({'type': 'compre', 'add': 1})
        kept = min(self.inside, key=lambda item: item.iid)  # celle que l'ordre de retrait prendrait d'abord
        gone = max(self.inside, key=lambda item: item.iid)
        new = self.create(self.compresses, self.today + timedelta(days=200), 1)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock/',
                               {'items': [kept.iid, new[0].iid], 'labels': [self.lot.id], 'user': self.badge},
                               local=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(body['present'], [kept.iid])
        self.assertEqual(body['moved'], [new[0].iid])
        self.assertEqual(body['lots'][0]['consumed'], 1)
        statuses = dict(Items.objects.filter(iid__in=[kept.iid, gone.iid]).values_list('iid', 'status'))
        self.assertEqual(statuses, {kept.iid: ItemStatus.ACTIVE, gone.iid: ItemStatus.MISSING})
        # la compresse deja la est notee vue (derniere vue au reassort), sans bouger
        seen = Items.objects.get(iid=kept.iid)
        self.assertEqual(seen.last_seen_while, SeenWhile.ADD)
        self.assertEqual((seen.location_id, seen.missed_verifs), (self.lot.id, 0))
        # tout scanne et rien de nouveau : rien n'est retire, meme note
        self.note({'type': 'compre', 'add': 1})
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock/',
                               {'items': [kept.iid, new[0].iid], 'labels': [self.lot.id], 'user': self.badge},
                               local=False)
        self.assertEqual(code, 200, body)
        self.assertEqual(sorted(body['present']), sorted([kept.iid, new[0].iid]))
        self.assertEqual(body['lots'][0]['consumed'], 0)
        self.assertEqual(Items.objects.filter(iid__in=[kept.iid, new[0].iid], status=ItemStatus.ACTIVE).count(), 2)

    def test_sealed_storage_and_live_verif_refused(self) -> None:
        Lots.objects.filter(id=self.lot.id).update(is_sealed=True)
        code, body = self.note({'type': 'compre', 'add': 1})
        self.assertEqual(code, 400)
        self.assertIn('scellé', body['error'])
        Lots.objects.filter(id=self.lot.id).update(is_sealed=False)
        # vérif en cours sur le lot (suivi en direct) : plus de reassort
        session = LiveSession()
        participant = Participant(identity='M:M001', who='Jeanne')
        participant.state = {'lot': {'id': self.lot.id, 'name': 'Sac A'}, 'root': self.lot.id, 'lots': [],
                             'restock': False}
        session.participants['p'] = participant
        live_hub.sessions[session.id] = session
        self.addCleanup(live_hub.sessions.pop, session.id, None)
        code, body = self.note({'type': 'compre', 'add': 1})
        self.assertEqual(code, 400)
        self.assertIn('Vérif en cours', body['error'])
        self.assertEqual(self.lot_data()['verif_live'], 'Jeanne')
        # un ecran de reassort n'est pas une vérif
        participant.state['restock'] = True
        self.assertIsNone(self.lot_data()['verif_live'])
        self.assertEqual(self.note({'type': 'compre', 'add': 1})[0], 200)

    def test_verif_replaces_or_clears_list(self) -> None:
        self.note({'type': 'garrot', 'add': 3})
        # vérif incomplete : la liste devient ce qui manque (plus fiable)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [self.inside[0].iid]})
        self.assertEqual(code, 200, body)
        notes = self.lot_data()['restock_notes']
        self.assertEqual([(row['type'], row['quantity'], row['from_verif']) for row in notes], [('compre', 1, True)])
        self.assertEqual(RestockNote.objects.get(lot=self.lot).consumed, 0)
        # vérif complete : vide
        new = self.create(self.compresses, self.today + timedelta(days=200), 1)
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [self.inside[0].iid, new[0].iid]})
        self.assertEqual(self.lot_data()['restock_notes'], [])

    def test_verif_required_button(self) -> None:
        # gestion et admin seulement
        code, _ = self.call('POST', f'/api/lots/{self.lot.id}/required/', {'on': True, 'user': self.badge},
                            local=False)
        self.assertEqual(code, 403)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/required/', {'on': True})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['state']['code'], 'required')
        self.assertEqual(body['state']['kind'], 'bad')
        self.assertEqual(self.lot_data()['verif_required_by'], self.operator.prenom)  # qui l'a demandée (web : prénom)
        # seule une vérif complète la retire, même pour un admin
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/required/', {'on': False})
        self.assertEqual(code, 400)
        self.assertIn('vérif complète', body['error'])
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in self.inside]})
        self.assertFalse(Lots.objects.get(id=self.lot.id).verif_required)

    def test_verif_required_skips_sealed_sub_lots(self) -> None:
        # un sous-lot scelle (et ce qu'il contient) n'est pas marque par la demande sur son parent
        sealed = Lots.objects.create(lot_type=self.lot_type, name='Sac scellé', created_by='test', is_sealed=True,
                                     parent=self.lot)
        inside = Lots.objects.create(lot_type=self.lot_type, name='Trousse', created_by='test', parent=sealed)
        open_sub = Lots.objects.create(lot_type=self.lot_type, name='Sac ouvert', created_by='test', parent=self.lot)
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/required/', {'on': True})
        self.assertEqual(code, 200, body)
        self.assertEqual(sorted(body['marked']), sorted([self.lot.name, 'Sac ouvert']))
        self.assertEqual(body['sealed'], ['Sac scellé'])
        required = dict(Lots.objects.filter(id__in=[sealed.id, inside.id, open_sub.id])
                        .values_list('name', 'verif_required'))
        self.assertEqual(required, {'Sac scellé': False, 'Trousse': False, 'Sac ouvert': True})
        # demande faite sur la fiche du lot scelle : il est marque, avec ce qu'il contient
        code, body = self.call('POST', f'/api/lots/{sealed.id}/required/', {'on': True})
        self.assertEqual(code, 200, body)
        self.assertEqual(sorted(body['marked']), ['Sac scellé', 'Trousse'])
        self.assertEqual(body['sealed'], [])

    def test_reliability_items_credit(self) -> None:
        code, body = self.call('PATCH', '/api/server-settings/', {'restock_verif_recommended': False,
                                                                 'restock_credit_items': 2,
                                                                 'used_button_managers': True})
        self.assertEqual(code, 200, body)
        self.assertTrue(body['used_button_managers'])
        self.assertTrue(self.call('GET', '/api/health/')[1]['used_button_managers'])
        self.assertEqual(self.lot_data()['restock_credit']['items_left'], 2)
        new = self.create(self.compresses, self.today + timedelta(days=90), 3)
        self.call('POST', f'/api/lots/{self.lot.id}/add/', {'items': [new[0].iid, new[1].iid]})
        lot = self.lot_data()
        self.assertFalse(lot['verif_recommended'])
        self.assertEqual(lot['restock_credit']['items_left'], 0)
        self.call('POST', f'/api/lots/{self.lot.id}/add/', {'items': [new[2].iid]})
        lot = self.lot_data()
        self.assertTrue(lot['verif_recommended'])  # plus assez fiable : vérif recommandee
        self.assertIsNone(lot['restock_credit'])

    def test_restock_and_ws(self) -> None:
        sent: list[dict[str, Any]] = []
        self.addCleanup(setattr, restock_notes.hub, 'send', restock_notes.hub.send)
        restock_notes.hub.send = sent.append  # type: ignore[method-assign]
        with self.captureOnCommitCallbacks(execute=True):
            self.note({'type': 'compre', 'add': 1})
        self.assertEqual(sent, [{'type': 'changed', 'lots': [self.lot.id]}])

    def test_most_used_first(self) -> None:
        # materiel le plus utilise du lot : en tete des types proposes, recalcule par update_usage
        from ..models import ItemMovement, MovementKind
        other = self.create(self.garrot, self.today + timedelta(days=60), 3)
        for item in other:
            ItemMovement.objects.create(item=item, item_type=item.item_type, kind=MovementKind.USED, by='M:M001',
                                        from_lot=self.lot)
        self.assertGreaterEqual(restock_notes.update_usage(), 1)
        self.assertEqual(Lots.objects.get(id=self.lot.id).restock_usage, {'garrot': 3})
        self.assertEqual(restock_notes.update_usage(), 0)  # rien de change : rien d'ecrit
        code, body = self.note({})
        self.assertEqual(code, 200, body)
        self.assertEqual(body['types'][0]['type'], 'garrot')
        self.assertEqual(body['types'][0]['used'], 3)
        self.assertEqual(body['types'][1]['type'], 'compre')  # puis le materiel prevu dans le lot
        self.assertGreater(body['types'][1]['planned'], 0)  # contenu prevu : au-dela, « N en plus »

    def test_minus_only_own_recent_adds(self) -> None:
        # un secouriste ne retire que ses propres ajouts des 5 dernieres minutes ; la gestion, tout
        code, body = self.note({'type': 'compre', 'add': 2})
        self.assertEqual(body['notes'][0]['undoable'], 2)
        self.assertFalse(body['free'])
        code, body = self.note({'type': 'compre', 'add': -1})  # erreur de saisie : permis
        self.assertEqual(code, 200, body)
        self.assertEqual(body['notes'][0]['quantity'], 1)
        # plus tard : le « − » ne sert pas a dire qu'on a reassorti
        note = RestockNote.objects.get(lot=self.lot)
        old = (timezone.now() - timedelta(minutes=restock_notes.UNDO_MINUTES + 1)).isoformat()
        note.recent = [[entry[0], old, entry[2]] for entry in note.recent]
        note.save()
        code, body = self.note({'type': 'compre', 'add': -1})
        self.assertEqual(code, 400)
        self.assertIn('faites le réassort', body['error'])
        self.assertFalse(body.get('confirm_undo'))
        code, body = self.note({'type': 'compre', 'quantity': 0})
        self.assertEqual(code, 400)
        # gestion / admin (poste local) : permis, mais confirme
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock-notes/', {'type': 'compre', 'add': -1})
        self.assertEqual(code, 400)
        self.assertTrue(body['confirm_undo'])
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/restock-notes/', {'type': 'compre', 'add': -1,
                                                                                   'confirm': True})
        self.assertEqual(code, 200, body)
        self.assertTrue(body['free'])
        self.assertEqual(body['notes'], [])
