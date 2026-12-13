"""Historique recent des fiches web (gestion et admin) : operations d'un lot, entrees et sorties d'un lot et du stock
d'un type, evenements d'un item."""

from __future__ import annotations

from typing import Any

from .base import ApiTestCase, setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)
from ..models import Items, Lots


class HistoryTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.web = {'matricule': 'M001', 'key': self.user.new_key}
        self.items = self.create(self.compresses, self.today.replace(year=self.today.year + 2), 3)
        self.sub = Lots(lot_type=self.lot_type, name='Poche B', created_by='test', parent=self.lot)
        self.sub.save()

    def add(self, lot: Lots, items: list[Items]) -> None:
        code, body = self.call('POST', f'/api/lots/{lot.id}/add/',
                               {'items': [item.iid for item in items], 'key': lot.verif_key, 'user': self.web},
                               local=False)
        self.assertEqual(code, 200, body)

    def history(self, path: str, data: dict[str, Any]) -> Any:
        code, body = self.call('POST', path, {'user': self.web, **data}, local=False)
        self.assertEqual(code, 200, body)
        return body

    def test_rights(self) -> None:
        for path in (f'/api/lots/{self.lot.id}/history/', f'/api/items/{self.items[0].iid}/history/'):
            self.assertEqual(self.call('POST', path, {'user': self.web}, local=False)[0], 403)
        self.user.role = 'gestion'
        self.user.save()
        for path in (f'/api/lots/{self.lot.id}/history/', f'/api/items/{self.items[0].iid}/history/'):
            self.assertEqual(self.call('POST', path, {'user': self.web}, local=False)[0], 200)

    def test_lot_operations_and_flows(self) -> None:
        self.user.role = 'gestion'
        self.user.save()
        self.add(self.lot, self.items[:2])
        self.add(self.sub, self.items[2:])
        body = self.history(f'/api/lots/{self.lot.id}/history/', {})
        self.assertFalse(body['more'])
        self.assertTrue(body['operations'])
        # operation du sous-lot : son nom est donne, celle du lot lui-meme non ; prenom seulement
        lots = {row['lot_name'] for row in body['operations']}
        self.assertEqual(lots, {'', 'Poche B'})
        self.assertTrue(all(row['by'] in ('Jeanne', '') for row in body['operations']))
        self.assertNotIn('Dupont', str(body))

        body = self.history(f'/api/lots/{self.lot.id}/history/', {'view': 'flows'})
        self.assertEqual(body['days'], 30)
        self.assertEqual(body['next_days'], 90)
        entries = [row for row in body['flows'] if row['direction'] == 'in']
        # le stock vers le lot et vers le sous-lot : deux lignes ; rien entre le lot et son sous-lot
        self.assertEqual(sum(row['count'] for row in entries), 3)
        self.assertTrue(all(row['label'] == 'Arrivé du stock' for row in entries))
        self.assertEqual(entries[0]['types'], [{'name': 'Compresses', 'count': entries[0]['count']}])
        # sous-lot nomme sur sa ligne, pas le lot de la fiche
        self.assertEqual(sorted((row['where'], row['count']) for row in entries), [('', 2), ('Poche B', 1)])

        # du lot vers son sous-lot : deplacement interne, rien de nouveau
        self.add(self.sub, self.items[:1])
        again = self.history(f'/api/lots/{self.lot.id}/history/', {'view': 'flows'})
        self.assertEqual(sum(row['count'] for row in again['flows']), 3)
        # vu du sous-lot : une arrivee du lot
        sub = self.history(f'/api/lots/{self.sub.id}/history/', {'view': 'flows'})
        self.assertIn(f'Arrivé de {self.lot.name}', [row['label'] for row in sub['flows']])

    def test_item_and_type_stock(self) -> None:
        self.user.role = 'gestion'
        self.user.save()
        self.add(self.lot, self.items[:1])
        body = self.history(f'/api/items/{self.items[0].iid}/history/', {})
        labels = [row['label'] for row in body['events']]
        self.assertEqual(labels[-1], 'Ajouté')
        self.assertIn('Déplacé', labels)
        moved = next(row for row in body['events'] if row['label'] == 'Déplacé')
        self.assertEqual(moved['summary'], f'Stock → {self.lot.name}')

        stock = self.history(f'/api/items/{self.items[0].iid}/history/', {'view': 'stock', 'days': 90})
        self.assertEqual(stock['type_name'], 'Compresses')
        self.assertEqual(stock['days'], 90)
        received = [row for row in stock['flows'] if row['direction'] == 'in']
        self.assertEqual(sum(row['count'] for row in received), 3)
        self.assertEqual(received[0]['label'], 'Reçu (nouvelle étiquette)')
        left = [row for row in stock['flows'] if row['direction'] == 'out']
        self.assertEqual([(row['label'], row['count']) for row in left], [(f'Parti vers {self.lot.name}', 1)])
