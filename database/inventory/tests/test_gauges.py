"""Jauges des bouteilles d'O2 (ItemType.gauge, gauges.py) : pression relevee a la vérif, regle du lot (« 2 bouteilles
dans le jaune si une 3e est dans le vert »), la plus vide a remplacer."""

from __future__ import annotations

from typing import Any

from .base import *  # noqa: F401,F403
from .. import gauges
from ..gauges import GaugeVerdict
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)


class GaugeTests(ApiTestCase):
    def setUp(self) -> None:
        super().setUp()
        code, body = self.call('POST', '/api/item-types/', {'type': 'bouo2x', 'name': 'Bouteille O2', 'gauge': True,
                                                            'consumable': False})
        self.assertEqual(code, 201, body)
        self.assertEqual((body['gauge'], body['gauge_max'], [zone['to'] for zone in body['gauge_zones']]),
                         (True, 315, [50, 100, 315]))
        self.o2 = ItemType.objects.get(type='bouo2x')
        self.vps_type = LotType.objects.create(type='vpsxxx', name='VPS')
        LotRequirements.objects.create(lot_type=self.vps_type, item_type=self.o2, quantity=3)
        self.vps = Lots(lot_type=self.vps_type, name='VPS 1', created_by='test')
        self.vps.save()
        self.bottles = [item.iid for item in self.create(self.o2, None, 3)]
        Items.objects.filter(iid__in=self.bottles).update(location=self.vps)

    def verif(self, levels: dict[str, int], items: list[str] | None = None) -> dict[str, Any]:
        data = {'items': items or list(levels), 'user': 'M001', 'gauges': levels}
        code, report = self.call('POST', f'/api/lots/{self.vps.id}/verif/', data)
        self.assertEqual(code, 200, report)
        return report

    def verdicts(self) -> dict[str, str]:
        return dict(Items.objects.filter(pack__item_type__gauge=True).values_list('iid', 'gauge_replace'))

    def rule(self, count: int | None) -> None:
        code, body = self.call('PATCH', '/api/lot-types/vpsxxx/', {'gauge_rules': {'bouo2x': count}})
        self.assertEqual(code, 200, body)

    def test_zones(self) -> None:
        self.assertEqual([gauges.zone(self.o2, level) for level in (None, 0, 49, 50, 99, 100, 315)],
                         ['', 'red', 'red', 'yellow', 'yellow', 'green', 'green'])
        bad = [{'to': 120, 'color': 'red'}, {'to': 100, 'color': 'yellow'}]
        code, body = self.call('PATCH', '/api/item-types/bouo2x/', {'gauge_zones': bad})
        self.assertEqual(code, 400, body)  # zones dans le desordre

    def test_without_rule_all_green(self) -> None:
        a, b, c = self.bottles
        self.assertTrue(self.verif({a: 200, b: 180, c: 150})['complete'])
        report = self.verif({a: 200, b: 180, c: 80})
        self.assertFalse(report['complete'])
        self.assertEqual(self.verdicts()[c], GaugeVerdict.YELLOW)
        self.assertEqual(VerifItem.objects.filter(item_id=c).latest('pk').gauge_level, 80)
        code, body = self.call('GET', f'/api/items/{c}/')
        self.assertTrue(body['expired'])
        self.assertEqual((body['gauge_level'], body['gauge_zone']), (80, 'yellow'))
        self.assertIn('à remplacer par une bouteille dans le vert', body['gauge_advice'])

    def test_rule_accepts_yellow_with_one_green(self) -> None:
        a, b, c = self.bottles
        self.rule(1)
        self.assertEqual(LotType.objects.get(type='vpsxxx').gauge_rules, {'bouo2x': 1})
        self.assertTrue(self.verif({a: 200, b: 80, c: 60})['complete'])  # 2 dans le jaune, une 3e dans le vert
        # plus aucune dans le vert : la plus vide est a remplacer
        report = self.verif({a: 90, b: 80, c: 60})
        self.assertFalse(report['complete'])
        self.assertEqual(self.verdicts(), {a: '', b: '', c: GaugeVerdict.GREEN_MIN})
        code, body = self.call('GET', f'/api/items/{c}/')
        self.assertIn('remplacez la plus vide', body['gauge_advice'])
        self.assertIn('dans VPS 1', body['gauge_advice'])
        # une bouteille pleine du stock la remplace : la plus vide sort du lot, le lot est complet
        full = self.create(self.o2, None, 1)[0].iid
        report = self.verif({a: 90, b: 80, c: 60, full: 200})
        self.assertTrue(report['complete'], report)
        self.assertEqual(report['replaced'], [c])
        self.assertEqual(Items.objects.get(iid=c).status, ItemStatus.REPLACED)
        # le rouge n'est jamais accepte
        self.assertFalse(self.verif({a: 90, b: 40, full: 200})['complete'])
        self.assertEqual(self.verdicts()[b], GaugeVerdict.RED)

    def test_rule_over_sub_lots(self) -> None:
        """Regle du lot global (VPS) : les bouteilles de ses sous-lots comptent ensemble."""
        a, b, c = self.bottles
        LotRequirements.objects.filter(lot_type=self.vps_type).delete()
        sac_type = LotType.objects.create(type='saco2x', name='Sac O2')
        LotRequirements.objects.create(lot_type=sac_type, item_type=self.o2, quantity=1)
        armoire_type = LotType.objects.create(type='armoir', name='Armoire')
        LotRequirements.objects.create(lot_type=armoire_type, item_type=self.o2, quantity=2)
        sac = Lots(lot_type=sac_type, name='Sac O2 VPS', created_by='test', parent=self.vps)
        sac.save()
        armoire = Lots(lot_type=armoire_type, name='Armoire 1', created_by='test', parent=self.vps)
        armoire.save()
        Items.objects.filter(iid=a).update(location=sac)
        Items.objects.filter(iid__in=[b, c]).update(location=armoire)
        self.rule(1)
        places = {a: sac.id, b: armoire.id, c: armoire.id}
        data = {'items': self.bottles, 'user': 'M001', 'gauges': {a: 200, b: 70, c: 60}, 'places': places}
        code, report = self.call('POST', f'/api/lots/{self.vps.id}/verif/', data)
        self.assertEqual(code, 200, report)
        self.assertTrue(report['complete'], report)
        self.assertEqual(set(self.verdicts().values()), {''})

    def test_reading_endpoint(self) -> None:
        a, b, c = self.bottles
        self.rule(1)
        self.verif({a: 200, b: 80, c: 60})
        # la seule bouteille dans le vert est relevee dans le jaune : la plus vide (une autre) est a remplacer
        code, body = self.call('POST', f'/api/items/{a}/gauge/', {'user': 'M001', 'level': '90,4', 'lot': self.vps.id})
        self.assertEqual(code, 200, body)
        self.assertEqual((body['item']['gauge_level'], body['item']['expired']), (90, False))
        self.assertEqual([(row['iid'], row['gauge_replace'], row['expired']) for row in body['changed']],
                         [(c, GaugeVerdict.GREEN_MIN, True)])
        self.assertIn('remplacez la plus vide', body['changed'][0]['gauge_advice'])
        code, body = self.call('POST', f'/api/items/{a}/gauge/', {'user': 'M001', 'level': 400})
        self.assertEqual(code, 400, body)
        code, body = self.call('POST', f'/api/items/{self.create(self.garrot, None, 1)[0].iid}/gauge/',
                               {'user': 'M001', 'level': 100})
        self.assertEqual(code, 400, body)

    def test_rule_validation(self) -> None:
        code, body = self.call('PATCH', '/api/lot-types/vpsxxx/', {'gauge_rules': {'garrot': 1}})
        self.assertEqual(code, 400, body)
        self.rule(0)  # 0 : plus de regle
        self.assertEqual(LotType.objects.get(type='vpsxxx').gauge_rules, {})

    def test_dial_volume_and_liters(self) -> None:
        a = self.bottles[0]
        code, body = self.call('PATCH', '/api/item-types/bouo2x/', {'gauge_start_angle': 240, 'gauge_end_angle': 120,
                                                                     'gauge_volume': '5,0'})
        self.assertEqual(code, 200, body)
        self.assertEqual((body['gauge_start_angle'], body['gauge_end_angle'], body['gauge_volume']), (240, 120, 5.0))
        self.verif({a: 200, self.bottles[1]: 200, self.bottles[2]: 200})
        code, body = self.call('GET', f'/api/items/{a}/', local=False)  # fiche publique, sans connexion
        self.assertEqual((body['gauge_liters'], body['gauge_start_angle']), (1000, 240))
        self.assertEqual(self.call('PATCH', '/api/item-types/bouo2x/', {'gauge_start_angle': 400})[0], 400)

    def test_rule_on_unit_parent_with_two_brands(self) -> None:
        """O2 en unites (litres d'O2), une marque de bouteille par sous-type avec son cadran : la regle sur le type
        parent compte les bouteilles des deux marques ensemble."""
        a, b, c = self.bottles
        o2 = ItemType.objects.create(type='oxygen', name='O2', unit='L')
        ItemType.objects.filter(type='bouo2x').update(group=o2, fills=1000)
        other = ItemType.objects.create(type='bouo2y', name='Bouteille O2 B', gauge=True, gauge_max=200,
                                        gauge_zones=[{'to': 30, 'color': 'red'}, {'to': 60, 'color': 'yellow'},
                                                     {'to': 200, 'color': 'green'}], group=o2, fills=1000, consumable=False)
        LotRequirements.objects.filter(lot_type=self.vps_type).delete()
        LotRequirements.objects.create(lot_type=self.vps_type, item_type=o2, quantity=3000)
        Items.objects.filter(iid=c).delete()
        c = self.create(other, None, 1)[0].iid
        Items.objects.filter(iid=c).update(location=self.vps)
        code, body = self.call('PATCH', '/api/lot-types/vpsxxx/', {'gauge_rules': {'oxygen': 1}})
        self.assertEqual(code, 200, body)
        self.assertTrue(self.verif({a: 80, b: 70, c: 150})['complete'])  # c, de l'autre marque, dans le vert
        # plus aucune dans le vert : la plus vide en part de son cadran (b : 70/315, c : 50/200) a remplacer
        self.verif({a: 80, b: 70, c: 50})
        self.assertEqual(self.verdicts(), {a: '', b: GaugeVerdict.GREEN_MIN, c: ''})

    def test_custom_zones_and_ticks(self) -> None:
        """Cadran de la bouteille Oyan : rouge, jaune, vert jusqu'a 200, blanc jusqu'a 315 (compte comme le vert) ;
        graduations choisies."""
        a, b, c = self.bottles
        zones = [{'to': 50, 'color': 'red'}, {'to': 100, 'color': 'yellow'}, {'to': 200, 'color': 'green'},
                 {'to': 315, 'color': 'white'}]
        code, body = self.call('PATCH', '/api/item-types/bouo2x/', {'gauge_zones': zones,
                                                                     'gauge_ticks': '0, 50; 100 200 315 100'})
        self.assertEqual(code, 200, body)
        self.assertEqual((body['gauge_max'], body['gauge_ticks'], body['gauge_zones'][-1]),
                         (315, [0, 50, 100, 200, 315], {'to': 315, 'color': 'white'}))
        self.assertEqual([gauges.zone(ItemType.objects.get(type='bouo2x'), level)
                          for level in (49, 99, 150, 250, 315)], ['red', 'yellow', 'green', 'green', 'green'])
        self.assertTrue(self.verif({a: 250, b: 300, c: 180})['complete'])
        code, body = self.call('GET', f'/api/items/{a}/')
        self.assertEqual(body['gauge_zone'], 'green')
        cases: tuple[dict[str, Any], ...] = ({'gauge_ticks': [0, 400]}, {'gauge_zones': [{'to': 50, 'color': 'pink'}]},
                    {'gauge_zones': []}, {'gauge_zones': [{'to': 300, 'color': 'red'}]})
        for bad in cases:
            self.assertEqual(self.call('PATCH', '/api/item-types/bouo2x/', bad)[0], 400, bad)  # 300 < graduation 315

    def test_parent_type_from_existing_bottles(self) -> None:
        """Comme au poste : type parent « O2 » cree a part (sans unite), bouteilles existantes rattachees, nouvelle
        marque creee dessous ; le contenu du VPS et sa regle visent le parent."""
        a, b, c = self.bottles
        code, body = self.call('POST', '/api/item-types/', {'type': 'oxygen', 'name': 'O2', 'is_group': True})
        self.assertEqual(code, 201, body)
        code, body = self.call('PATCH', '/api/item-types/bouo2x/', {'is_group': True})
        self.assertEqual(code, 400, body)  # deja des bouteilles : pas parent lui-meme
        code, body = self.call('PATCH', '/api/item-types/bouo2x/', {'group': 'oxygen', 'is_group': False, 'unit': ''})
        self.assertEqual((code, body['group']), (200, 'oxygen'), body)
        code, body = self.call('POST', '/api/item-types/', {'type': 'bouo2y', 'name': 'Bouteille O2 B', 'gauge': True,
                                                            'group': 'oxygen', 'consumable': False})
        self.assertEqual((code, body['group'], body['gauge']), (201, 'oxygen', True), body)
        LotRequirements.objects.filter(lot_type=self.vps_type).update(item_type_id='oxygen')
        code, body = self.call('PATCH', '/api/lot-types/vpsxxx/', {'gauge_rules': {'oxygen': 1}})
        self.assertEqual(code, 200, body)
        self.assertTrue(self.verif({a: 80, b: 70, c: 150})['complete'])

    def test_o2_counted_by_remaining_gas(self) -> None:
        """« 1 m³ d'O2 » des recommandations (Hippolyte, 2026-12-08) : type parent O2 en L, chaque bouteille y compte
        pour le gaz qui lui reste (pression × volume), pas pour sa contenance ; jamais relevee : sa contenance."""
        a, b, c = self.bottles
        o2 = ItemType.objects.create(type='oxygen', name='O2', unit='L', is_group=True)
        ItemType.objects.filter(type='bouo2x').update(group=o2, fills=1000, gauge_volume=5)
        Items.objects.filter(iid=c).delete()
        LotRequirements.objects.filter(lot_type=self.vps_type).delete()
        LotRequirements.objects.create(lot_type=self.vps_type, item_type=o2, quantity=1000)
        self.rule_type('oxygen', 1)
        report = self.verif({a: 110, b: 60})  # 550 + 300 = 850 L
        self.assertFalse(report['complete'], report)
        row = services.requirements_status(Lots.objects.get(pk=self.vps.pk))[0]
        self.assertEqual((row['present'], row['required']), (850, 1000))
        self.assertEqual(services.lacking_text(row), '150 L de O2 (1 × Bouteille O2)')
        self.assertTrue(self.verif({a: 150, b: 60})['complete'])  # 750 + 300 = 1050 L
        self.assertEqual(services.amount_text(1000, 'L', 'O2'), '1000 L (1 m³) de O2')
        self.assertEqual(services.amount_text(1250, 'L', 'O2'), '1250 L (1,25 m³) de O2')

    def rule_type(self, type_id: str, count: int) -> None:
        code, body = self.call('PATCH', '/api/lot-types/vpsxxx/', {'gauge_rules': {type_id: count}})
        self.assertEqual(code, 200, body)
