"""Tests du back : fiches PDF, journal des operations, rapports d'etat."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from .base import *  # noqa: F401,F403
from .base import setUpModule, tearDownModule  # noqa: F401 (PIN facultatif pendant ces tests)

if TYPE_CHECKING:
    from django.http.response import HttpResponse
    from inventory.models import Lots
    from rest_framework.response import Response


class LotSheetTests(ApiTestCase):
    def sub_lots(self) -> tuple[Lots, Lots]:
        """B+ (regroupement) compose d'un sac de soin et d'un sac O2, trie par emplacement."""
        global_type = LotType.objects.create(type='bplus0', name='B+')
        o2_type = LotType.objects.create(type='sacoxy', name='Sac O2')
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=self.garrot, quantity=1, location='Poche avant')
        LotRequirements.objects.create(lot_type=o2_type, item_type=self.garrot, quantity=3, location='Écran')
        root = Lots(lot_type=global_type, name='B+ 1', created_by='test')
        root.save()
        self.lot.parent = root
        self.lot.save()
        o2 = Lots(lot_type=o2_type, name='Sac O2 1', created_by='test', parent=root)
        o2.save()
        return root, o2

    def pages(self, response: HttpResponse) -> int:
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/pdf')
        pdf = response.content
        self.assertTrue(pdf.startswith(b'%PDF-1.4') and pdf.rstrip().endswith(b'%%EOF'))
        return pdf.count(b'/Type /Page ')

    def page_texts(self, pdf: bytes) -> list[str]:
        import re
        import zlib
        streams = re.findall(rb'stream\n(.*?)\nendstream', pdf, re.S)
        return [zlib.decompress(stream).decode('cp1252') for stream in streams]

    @staticmethod
    def column_rule() -> str:
        """Debut du trace du filet entre les deux colonnes."""
        from .. import lot_sheet
        return (lot_sheet._shade(lot_sheet.RULE, stroke=True) + b' 0.45 w').decode()

    def test_one_page_per_sub_lot(self) -> None:
        root, o2 = self.sub_lots()
        response = self.client.get(f'/api/lots/{root.id}/sheet.pdf')
        self.assertEqual(self.pages(response), 2)  # Sac A, Sac O2 : le B+ sans item attendu n'a pas de page
        texts = self.page_texts(response.content)
        self.assertIn('(Sac A)', texts[0])
        # sac de soin : « Poche avant » avant « Sans emplacement »
        self.assertLess(texts[0].index('(Poche avant)'), texts[0].index('(Sans emplacement)'))
        self.assertIn('(Compresses)', texts[0])
        self.assertIn('dans B+ 1', texts[1])
        self.assertIn('(\xc9cran)', texts[1])
        self.assertNotIn('Signature', texts[0])  # liste de controle, pas de trace de verification
        # legende : le sablier seulement si un item du lot a une date de peremption (compresses du sac, pas le garrot)
        self.assertIn('(Date de p\xe9remption \xe0 v\xe9rifier)', texts[0])
        self.assertNotIn('p\xe9remption', texts[1])
        self.assertNotIn('Cocher', texts[0])  # rien a cocher : la fiche reste dans le lot, rien n'est remonte
        # un sous-lot seul : sa page uniquement ; le B+ seul sans sous-lot actif : une page « aucun item »
        self.assertEqual(self.pages(self.client.get(f'/api/lots/{o2.id}/sheet.pdf')), 1)
        Lots.objects.filter(parent=root).update(active=False)
        response = self.client.get(f'/api/lots/{root.id}/sheet.pdf')
        self.assertEqual(self.pages(response), 1)
        self.assertIn('Aucun item attendu', self.page_texts(response.content)[0])

    def test_long_lot_fits_one_page_then_continues(self) -> None:
        for index in range(70):
            item_type = ItemType.objects.create(type=f'it{index:04d}', name=f'Item {index}')
            LotRequirements.objects.create(lot_type=self.lot_type, item_type=item_type, location=f'Poche {index // 10}')
        response = self.client.get(f'/api/lots/{self.lot.id}/sheet.pdf')
        self.assertEqual(self.pages(response), 1)  # deux colonnes, texte reduit
        self.assertIn(self.column_rule(), self.page_texts(response.content)[0])
        for index in range(70, 200):
            item_type = ItemType.objects.create(type=f'it{index:04d}', name=f'Item {index}')
            LotRequirements.objects.create(lot_type=self.lot_type, item_type=item_type, location=f'Poche {index // 10}')
        response = self.client.get(f'/api/lots/{self.lot.id}/sheet.pdf')
        self.assertGreaterEqual(self.pages(response), 2)
        texts = self.page_texts(response.content)
        self.assertIn('Sac A \\(suite\\)', texts[1])

    def test_short_list_stays_on_one_column(self) -> None:
        """Un seul item sans emplacement : une colonne, le bandeau avec son item, pas de « suite »."""
        lot_type = LotType.objects.create(type='armoir', name='Armoire')
        LotRequirements.objects.create(lot_type=lot_type, item_type=self.garrot, quantity=1)
        lot = Lots(lot_type=lot_type, name='Armoire 1', created_by='test')
        lot.save()
        for count in (1, 3):
            response = self.client.get(f'/api/lots/{lot.id}/sheet.pdf')
            text = self.page_texts(response.content)[0]
            self.assertEqual(text.count('(Sans emplacement'), 1)
            self.assertNotIn('suite', text)
            self.assertNotIn(self.column_rule(), text)  # pas de filet entre deux colonnes
            for index in range(count, 3):
                item_type = ItemType.objects.create(type=f'ar{index:04d}', name=f'Item {index}')
                LotRequirements.objects.create(lot_type=lot_type, item_type=item_type)

    def test_tasks_and_items_without_label(self) -> None:
        """Taches de l'item sous son nom, item sans etiquette (gobelets) signale, legende des taches."""
        self.garrot.tasks = ['Sangle intacte']
        self.garrot.save()
        gobelets = ItemType.objects.create(type='gobele', name='Gobelets', physical=False)
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=self.garrot, quantity=1)
        LotRequirements.objects.create(lot_type=self.lot_type, item_type=gobelets, quantity=5)
        text = self.page_texts(self.client.get(f'/api/lots/{self.lot.id}/sheet.pdf').content)[0]
        self.assertIn('(Sangle intacte)', text)
        self.assertIn('(T\xe2che \xe0 faire \xe0 chaque v\xe9rif)', text)
        self.assertEqual(text.count('(Sans \xe9tiquette : \xe0 v\xe9rifier \xe0 la main)'), 1)

    def test_public_qr_and_key_frame(self) -> None:
        """Premiere page du lot : QR code de l'etiquette publique et cadre de l'etiquette cle ; pas sur la suite."""
        for index in range(200):
            item_type = ItemType.objects.create(type=f'it{index:04d}', name=f'Item {index}')
            LotRequirements.objects.create(lot_type=self.lot_type, item_type=item_type, location=f'Poche {index // 10}')
        texts = self.page_texts(self.client.get(f'/api/lots/{self.lot.id}/sheet.pdf').content)
        self.assertIn('(\xc9tiquette cl\xe9)', texts[0])
        self.assertIn('[3 2] 0 d', texts[0])  # cadre en pointilles
        self.assertNotIn('(\xc9tiquette cl\xe9)', texts[1])

    def test_qr_matrix(self) -> None:
        from ..qr import qr_matrix
        modules = qr_matrix('https://example.com/verif?lot=sacpse00000001')
        self.assertEqual(len(modules), 33)  # version 4
        finder = [[max(abs(x - 3), abs(y - 3)) not in (2, 4) for x in range(7)] for y in range(7)]
        self.assertEqual([row[:7] for row in modules[:7]], finder)
        self.assertEqual([row[-7:] for row in modules[:7]], finder)
        self.assertEqual([row[:7] for row in modules[-7:]], finder)
        self.assertEqual(len(qr_matrix('x' * 150)), 49)  # version 8, avec ses informations de version

    def test_archived_lot_hidden_from_public(self) -> None:
        self.lot.active = False
        self.lot.save()
        self.assertEqual(self.client.get(f'/api/lots/{self.lot.id}/sheet.pdf').status_code, 404)
        self.assertEqual(self.client.get(f'/api/lots/{self.lot.id}/sheet.pdf', **LOCAL).status_code, 200)
        self.assertEqual(self.client.get('/api/lots/inconnu/sheet.pdf').status_code, 404)


class OperationJournalTests(ApiTestCase):
    """Journal des operations : qui fait quoi et quand, filtres de la fenetre Journal (gestion et admin)."""

    def journal(self, query: str = '', session: str | None = None) -> dict[str, Any]:
        code, body = self.call('GET', '/api/operations/' + query, session=session)
        self.assertEqual(code, 200, body)
        return body

    def test_operations_are_recorded_and_filtered(self) -> None:
        items = self.create(self.compresses, self.today + timedelta(days=60), 2)
        user = {'matricule': 'M001', 'key': self.user.new_key}
        # reassort par l'etiquette privee (Jeanne), verif, scellage et ouverture par l'etiquette interieure
        self.call('POST', f'/api/lots/{self.lot.id}/add/', {'items': [items[0].iid], 'key': self.lot.verif_key,
                                                           'user': user}, local=False)
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [item.iid for item in items]})
        code, body = self.call('POST', f'/api/lots/{self.lot.id}/seal/', {'seal_number': 'S9'})
        open_code = body['seal_open_url'].split('c=')[1]
        self.call('POST', f'/api/lots/{self.lot.id}/seal-open/', {'code': open_code}, local=False)
        self.call('POST', '/api/items/to-stock/', {'items': [items[1].iid]})

        body = self.journal('?facets=1')
        kinds = [row['kind'] for row in body['operations']]
        self.assertEqual(kinds, ['remove', 'unseal', 'seal', 'verif', 'restock'])  # plus recent d'abord
        restock = body['operations'][-1]
        self.assertEqual(restock['by_name'], 'Jeanne Dupont')
        self.assertEqual(restock['lot_name'], 'Sac A')
        self.assertEqual(restock['summary'], '1 × Compresses')
        self.assertEqual(restock['details']['items'], [items[0].iid])
        verif = body['operations'][3]
        self.assertEqual(verif['summary'], 'complète : 2 présents')
        self.assertEqual(verif['by_name'], 'Admin Poste')
        self.assertEqual(body['operations'][2]['summary'], 'scellé n°S9')
        unseal = body['operations'][1]
        self.assertEqual(unseal['by_name'], 'Anonyme (étiquette intérieure)')
        self.assertIn("étiquette d'ouverture", unseal['summary'])
        self.assertEqual({person['name'] for person in body['people']},
                         {'Jeanne Dupont', 'Admin Poste', 'Anonyme (étiquette intérieure)'})
        self.assertIn({'kind': 'verif', 'label': 'Vérif'}, body['kinds'])

        # ouverture anonyme signee juste apres : la ligne du journal est attribuee
        self.call('POST', f'/api/lots/{self.lot.id}/seal-open/', {'code': open_code, 'user': user}, local=False)
        unseal = self.journal('?kind=unseal')['operations'][0]
        self.assertEqual(unseal['by_name'], 'Jeanne Dupont')
        self.assertTrue(unseal['details']['signed_after_scan'])

        # filtres : qui, quoi, lot, texte, dates, pages
        self.assertEqual([row['kind'] for row in self.journal('?by=M:M001')['operations']], ['unseal', 'restock'])
        self.assertEqual(len(self.journal('?kind=seal,unseal')['operations']), 2)
        self.assertEqual(len(self.journal('?q=dupont')['operations']), 2)
        self.assertEqual(len(self.journal('?q=S9')['operations']), 2)
        self.assertEqual(len(self.journal(f'?lot={self.lot.id}')['operations']), 5)
        tomorrow = (self.today + timedelta(days=1)).isoformat()
        self.assertEqual(self.journal(f'?since={tomorrow}')['operations'], [])
        self.assertEqual(len(self.journal(f'?until={self.today.isoformat()}')['operations']), 5)
        first = self.journal('?limit=2')
        self.assertTrue(first['more'])
        rest = self.journal(f"?limit=10&before={first['operations'][-1]['id']}")
        self.assertFalse(rest['more'])
        self.assertEqual(len(rest['operations']), 3)
        code, body = self.call('GET', '/api/operations/?kind=inconnu')
        self.assertEqual(code, 400)

    def test_sub_lots_and_management_operations(self) -> None:
        bag = Lots(lot_type=self.lot_type, name='Sac B', created_by='test', parent=self.lot)
        bag.save()
        item = self.create(self.garrot, None, 1)[0]
        self.call('POST', f'/api/lots/{bag.id}/add/', {'items': [item.iid]})
        # le journal d'un lot comprend ses sous-lots (sub=0 : le lot seul)
        self.assertEqual(len(self.journal(f'?lot={self.lot.id}')['operations']), 1)
        self.assertEqual(self.journal(f'?lot={self.lot.id}&sub=0')['operations'], [])
        # operations de gestion : lot archive, badge renouvele, reception
        self.call('PATCH', f'/api/lots/{bag.id}/update/', {'parent': ''})
        self.call('POST', '/api/users/M001/renew-key/')
        self.call('POST', '/api/items/batch/', {'type': 'garrot', 'count': 3})
        rows = self.journal()['operations']
        self.assertEqual([row['kind'] for row in rows[:3]], ['reception', 'user', 'lot'])
        self.assertEqual(rows[0]['summary'], '3 × Garrot')
        self.assertIn('Jeanne Dupont', rows[1]['summary'])
        self.assertEqual(rows[2]['summary'], 'lot modifié : lot indépendant')

    def test_reserved_to_management_roles(self) -> None:
        code, _ = self.call('GET', '/api/operations/', session=False)
        self.assertEqual(code, 403)
        code, _ = self.call('GET', '/api/operations/', session=views.session_token(self.user))
        self.assertEqual(code, 403)
        self.user.role = 'gestion'
        self.user.save()
        code, _ = self.call('GET', '/api/operations/', session=views.session_token(self.user))
        self.assertEqual(code, 200)
        # API publique : ouvert au web bureau (desk_patterns), refuse sans session passkey
        code, body = self.call('GET', '/api/operations/', local=False)
        self.assertEqual((code, body['desk']), (403, 'login'))

    def test_reconstruct_history(self) -> None:
        items = self.create(self.compresses, self.today + timedelta(days=60), 2)
        self.call('POST', f'/api/lots/{self.lot.id}/verif/', {'items': [items[0].iid]})
        self.call('POST', f'/api/lots/{self.lot.id}/add/', {'items': [items[1].iid]})
        self.call('POST', f'/api/lots/{self.lot.id}/seal/', {'force': True})
        Operation.objects.all().delete()
        module = importlib.import_module('inventory.migrations.0016_operations')
        module.reconstruct(django_apps, None)
        rows = Operation.objects.order_by('at', 'id')
        self.assertTrue(all(row.reconstructed for row in rows))
        self.assertEqual({row.kind for row in rows}, {'reception', 'lot', 'verif', 'restock', 'seal', 'catalog'})
        self.assertEqual(rows.filter(kind='verif').count(), 1)
        # l'item range dans le lot pendant la verif ne compte pas comme un reassort
        self.assertEqual(rows.get(kind='restock').details['items'], [items[1].iid])
        self.assertEqual(rows.get(kind='seal').lot_id, self.lot.id)


class LotStateReportTests(ApiTestCase):  # meme base que LotSheetTests, sans ses tests
    """Rapport d'etat d'un lot a une date donnee (PDF, admins, front web)."""

    def setUp(self) -> None:
        super().setUp()
        self.admin_badge = {'matricule': 'P001', 'key': self.operator.new_key,
                            'session': views.session_token(self.operator)}
        global_type = LotType.objects.create(type='bplus0', name='B+')
        self.root = Lots(lot_type=global_type, name='B+ 1', created_by='test')
        self.root.save()
        self.lot.parent = self.root
        self.lot.save()
        o2_type = LotType.objects.create(type='sacoxy', name='Sac O2')
        self.o2 = Lots(lot_type=o2_type, name='Sac O2 1', created_by='test', parent=self.root)
        self.o2.save()
        now = timezone.now()
        self.ago = lambda days: now - timedelta(days=days)
        Lots.objects.filter(id__in=[self.root.id, self.lot.id, self.o2.id]).update(created=self.ago(30))
        self.items = self.create(self.compresses, self.today + timedelta(days=200), 3)
        i1, i2, i3 = self.items
        Items.objects.filter(iid__in=[i1.iid, i2.iid]).update(added=self.ago(10))
        Items.objects.filter(iid=i3.iid).update(added=self.ago(1), location=self.lot)
        Items.objects.filter(iid=i2.iid).update(location=self.lot)
        move = lambda item, days, src, dst, kind=MovementKind.MOVE, **extra: ItemMovement.objects.create(
            item=item, item_type=self.compresses, kind=kind, at=self.ago(days), by='M:M001', from_lot=src, to_lot=dst,
            **extra)
        move(i1, 8, None, self.lot)
        move(i2, 8, None, self.lot)
        move(i1, 3, self.lot, None)  # i1 ressorti vers le stock il y a 3 jours
        # i2 note absent il y a 4 jours, retrouve il y a 2 jours
        move(i2, 4, self.lot, None, kind=MovementKind.USED, cancelled=self.ago(2))
        Verifs.objects.create(lot=self.lot, datetime=self.ago(7), received=self.ago(7), by='M:M001', complete=True,
                              present_count=2, participants=['M:M001', 'M:P001'])

    def report(self, days: float | None = None, **extra: Any) -> Any:
        at = '' if days is None else timezone.localtime(self.ago(days)).strftime('%Y-%m-%dT%H:%M')
        response = self.client.post(f'/api/lots/{self.root.id}/state-report/',
                                    json.dumps({'user': self.admin_badge, 'at': at, **extra}),
                                    content_type='application/json')
        return response

    def text(self, response: HttpResponse) -> str:
        self.assertEqual(response.status_code, 200, response.content[:300])
        self.assertEqual(response['Content-Type'], 'application/pdf')
        return '\n'.join(LotSheetTests.page_texts(self, response.content))

    def words(self, response: HttpResponse) -> str:
        """Texte des lignes mis bout a bout : le retour a la ligne depend de la longueur des dates."""
        return ' '.join(re.findall(r'\(((?:\\.|[^\\)])*)\) Tj', self.text(response)))

    def noon(self, days: int) -> datetime:
        """Midi (heure locale) il y a `days` jours : une vérif finie juste avant ne passe pas minuit, quelle que
        soit l'heure à laquelle les tests tournent (sinon « terminée le <date> à » au lieu de « terminée à »)."""
        return timezone.localtime(self.ago(days)).replace(hour=12, minute=0, second=0, microsecond=0)

    def test_incomplete_verif_comment(self) -> None:
        """Raison de la vérif incomplete (donnee a la validation) sous « Dernière vérif » du lot."""
        Verifs.objects.filter(lot=self.lot).update(complete=False, comment='Rupture de stock de compresses\nQR code illisible',
                                                   comment_by='M:M001', comment_at=self.ago(7))
        words = self.words(self.report(5))
        self.assertIn('Raison de la v\xe9rif incompl\xe8te : \xab Rupture de stock de compresses QR code illisible \xbb',
                      words)  # une ligne du PDF par ligne de la raison

    def test_state_at_past_date(self) -> None:
        i1, i2, i3 = self.items
        text = self.text(self.report(5, antenna='  Paris   15 '))
        self.assertIn(f'({i1.iid})', text)
        self.assertIn(f'({i2.iid})', text)
        self.assertNotIn(i3.iid, text)  # ajoute apres la date du rapport
        self.assertIn('(Complet \xe0 cette date \\(tous les sous-lots\\))', text)
        self.assertIn('Derni\xe8re v\xe9rif : ', text)
        self.assertIn('par Jeanne Dupont et Admin Poste', text)
        # secouristes cites une fois avec leur matricule, en tete ; le nom seul ensuite
        self.assertIn('(Jeanne Dupont \\(M001\\) et Admin Poste \\(P001\\).)', text)
        self.assertEqual(text.count('M001'), 1)
        self.assertNotIn('hors connexion', text)
        self.assertIn('Sous-lot \xb7 Sac A', text)
        self.assertIn('Sous-lot \xb7 Sac O2 1', text)
        self.assertIn('(Certifi\xe9 par le TECH Paris 15)', text)
        self.assertIn('Signature :', text)
        self.assertIn('par Admin Poste)', text)  # qui a edite le rapport
        self.assertEqual(models.ServerSettings.get().antenna_name, 'Paris 15')
        op = Operation.objects.get(kind='lot_report')
        self.assertEqual((op.lot_id, op.by), (self.root.id, 'M:P001'))

    def test_offline_verif_shows_reception_time(self) -> None:
        # vérif faite hors connexion il y a 7 jours, reçue par le serveur il y a 6 jours
        Verifs.objects.filter(lot=self.lot).update(received=self.ago(6))
        # texte des lignes mis bout a bout : le retour a la ligne depend de la longueur de la date (jour de la
        # semaine, heure du jour) et peut tomber dans « faite hors connexion »
        self.assertIn('faite hors connexion, re\xe7ue par le serveur le', self.words(self.report(5)))

    def test_absent_and_moved_items(self) -> None:
        i1, i2, i3 = self.items
        text = self.text(self.report(3.5))  # i2 absent (pas encore retrouve), i1 encore dans le sac
        # le rapport prouve ce qui etait dans le lot : i2 n'y figure pas, son type a une ligne « manquant »
        self.assertNotIn(i2.iid, text)
        self.assertIn(i1.iid, text)
        self.assertNotIn('absent', text)
        self.assertIn('(manquant)', text)
        self.assertIn('Incomplet \xe0 cette date : Sac A', text)
        text = self.text(self.report())  # maintenant : i2 retrouve, i3 ajoute, i1 sorti
        self.assertNotIn(i1.iid, text)
        self.assertIn(i2.iid, text)
        self.assertIn(i3.iid, text)
        self.assertNotIn('absent', text)
        self.assertIn('(Certifi\xe9 par le TECH)', text)

    def test_expired_at_report_date(self) -> None:
        old = self.create(self.compresses, self.today - timedelta(days=1), 1)[0]
        Items.objects.filter(iid=old.iid).update(location=self.lot, added=self.ago(9))
        text = self.text(self.report(5))
        self.assertIn(old.iid, text)
        self.assertNotIn('(p\xe9rim\xe9)', text)  # encore bon il y a 5 jours
        text = self.text(self.report())
        self.assertIn('(p\xe9rim\xe9)', text)

    def test_scan_times_duration_tasks_and_extra(self) -> None:
        i1, i2, i3 = self.items
        verif = Verifs.objects.get(lot=self.lot)
        Verifs.objects.filter(id=verif.id).update(datetime=self.noon(7), received=self.noon(7),
                                                  started=self.noon(7) - timedelta(minutes=12, seconds=30))
        verif.refresh_from_db()
        VerifItem.objects.create(verif=verif, item=i2, scanned_at=verif.datetime - timedelta(minutes=3, seconds=7),
                                 tasks=['Sachet intact', 'Rangé à plat'])
        # 2 compresses attendues : la 3e (ajoutee il y a 1 jour) est en plus
        LotRequirements.objects.filter(lot_type=self.lot.lot_type, item_type=self.compresses).update(quantity=2)
        Items.objects.filter(iid=i1.iid).update(location=self.lot)
        ItemMovement.objects.filter(item=i1, from_lot=self.lot, to_lot=None).delete()
        Operation.objects.create(kind=OperationKind.CATALOG, by='M:P001', at=self.ago(20),
                                 summary=f'contenu attendu modifié : {self.lot.lot_type}',
                                 details={'type': self.lot.lot_type_id})
        response = self.report()
        text, words = self.text(response), self.words(response)
        local = timezone.localtime(verif.datetime)
        self.assertIn(f"terminée à {local.strftime('%H:%M:%S')} \\(durée 12 min 30 s\\)", words)
        scan = timezone.localtime(verif.datetime - timedelta(minutes=3, seconds=7)).strftime('%d/%m/%Y %H:%M:%S')
        self.assertIn(f'({scan})', text)
        self.assertIn('(Tâches cochées au dernier scan : Sachet intact · Rangé à plat)', text)
        self.assertIn('(présent, en plus)', text)
        self.assertIn('dont 1 en plus des attendus', text)
        self.assertIn('Contenu attendu modifié pour la dernière fois le', text)
        self.assertIn('par Admin Poste', text)
        # couleurs du web : vert pour present, bleu pour en plus
        self.assertIn('0.12 0.56 0.23 rg BT /F1 7.5 Tf', text)
        self.assertIn('0.14 0.39 0.7 rg BT /F2 7.5 Tf', text)

    def test_sandbox_verif_flagged(self) -> None:
        """Derniere vérif faite alors que le bac a sable des lots etait active : encadre rouge en tete du rapport et
        mention sous la vérif du lot."""
        self.assertNotIn('bac \xe0 sable', self.words(self.report()))
        Verifs.objects.filter(lot=self.lot).update(sandbox=True)
        words = self.words(self.report())
        self.assertIn('Attention : la derni\xe8re v\xe9rif de Sac A a \xe9t\xe9 faite alors que le bac \xe0 sable', words)
        self.assertIn('V\xe9rif faite avec le bac \xe0 sable des lots', words)

    def test_software_version_on_verif(self) -> None:
        """Version du logiciel a la date de la vérif, a cote de la vérif du lot ; developpement hors paquet, non
        enregistree pour une vérif d'avant le champ."""
        self.assertEqual(Verifs.objects.get(lot=self.lot).version, '')  # copie de travail : pas de fichier VERSION
        self.assertIn('QRProtec version de d\xe9veloppement', self.words(self.report()))
        Verifs.objects.filter(lot=self.lot).update(version='1.4.0')
        self.assertIn('QRProtec version 1.4.0', self.words(self.report()))
        Verifs.objects.filter(lot=self.lot).update(version=None)
        self.assertIn('version du logiciel non enregistr\xe9e', self.words(self.report()))

    def test_debug_scan_verif_invalid(self) -> None:
        """Derniere vérif ou un QR code de l'outil de debug a ete scanne : vérif invalide dans le rapport (encadre en
        tete, resume, verdict du lot et mention sous la vérif), meme si le contenu est complet."""
        self.assertNotIn('V\xe9rif invalide', self.words(self.report()))
        Verifs.objects.filter(lot=self.lot).update(debug_scan=True, sandbox=True)
        words = self.words(self.report())
        self.assertIn('V\xe9rif invalide : pendant la derni\xe8re v\xe9rif de Sac A', words)
        self.assertIn('V\xe9rif invalide \xe0 cette date : Sac A', words)
        self.assertIn("V\xe9rif invalide : un QR code de l'outil de debug du web y a \xe9t\xe9 scann\xe9", words)
        self.assertNotIn('bac \xe0 sable', words)  # deja dit : pas l'encadre du bac a sable en plus

    def test_cascade_duration_on_parent(self) -> None:
        # vérif en cascade : Sac A (12:00 -> 12:05), Sac O2 1 (12:05 -> 12:07), puis B+ 1 valide a 12:07:02
        end = self.noon(2) + timedelta(minutes=7, seconds=2)  # avant le rapport a -12 h, a toute heure
        sac_a = Verifs.objects.get(lot=self.lot)
        Verifs.objects.filter(id=sac_a.id).update(started=end - timedelta(minutes=7, seconds=2),
                                                  datetime=end - timedelta(minutes=2, seconds=2))
        Verifs.objects.create(lot=self.o2, by='M:M001', datetime=end - timedelta(seconds=2),
                              started=end - timedelta(minutes=2, seconds=2), complete=True)
        Verifs.objects.create(lot=self.root, by='M:M001', datetime=end, started=end - timedelta(seconds=1),
                              complete=True)
        # vérif plus ancienne du Sac O2, hors de cette cascade : ne compte pas
        Verifs.objects.create(lot=self.o2, by='M:M001', datetime=end - timedelta(hours=3),
                              started=end - timedelta(hours=4), complete=True)
        text = self.words(self.report(0.5))
        self.assertIn('\\(dur\xe9e 7 min 02 s, sous-lots compris\\)', text)  # B+ 1 : toute la cascade
        self.assertIn('\\(dur\xe9e 2 min 00 s\\)', text)  # Sac O2 1 : son etape seule

    def test_revision_and_disinfection_at_report_date(self) -> None:
        # garrot revise tous les mois (inutilisable en retard), desinfecte tous les 6 mois ; recu il y a 100 jours
        ItemType.objects.filter(type='garrot').update(consumable=False, revision_months=1, revision_usable=False,
                                                      revision_tasks=['Sangle intacte'], disinfection_months=6)
        garrot = self.create(ItemType.objects.get(type='garrot'), None, 1)[0]
        Items.objects.filter(iid=garrot.iid).update(location=self.lot, added=self.ago(100))
        due = self.today + timedelta(days=20)
        models.ItemRevision.objects.create(item=garrot, kind='revision', at=self.ago(10), by='M:M001',
                                           tasks=['Sangle intacte'], next_due=due)
        Operation.objects.create(kind=OperationKind.REVISION, by='M:M001', at=self.ago(10),
                                 details={'items': [garrot.iid], 'next_due': due.isoformat()})
        Lots.objects.filter(id=self.lot.id).update(disinfection_months=6)
        lot_due = self.today + timedelta(days=170)
        Operation.objects.create(kind=OperationKind.DISINFECTION, by='M:P001', at=self.ago(9), lot=self.lot,
                                 details={'next_due': lot_due.isoformat(), 'manual': False})
        text = ' '.join(self.text(self.report()).split())
        done = timezone.localdate(self.ago(10)).strftime('%d/%m/%Y')
        self.assertIn(f"(R\xe9vision : derni\xe8re le {done} \\(t\xe2ches coch\xe9es : Sangle intacte\\), prochaine le "
                      f"{due.strftime('%d/%m/%Y')})", text)
        # desinfection jamais faite : premiere echeance a la reception + 6 mois
        self.assertIn('D\xe9sinfection : aucune enregistr\xe9e avant cette date, prochaine le', text)
        self.assertIn(f"(D\xe9sinfection du lot : derni\xe8re le {timezone.localdate(self.ago(9)).strftime('%d/%m/%Y')}, "
                      f"prochaine le {lot_due.strftime('%d/%m/%Y')})", text)
        # il y a 20 jours : revision du mois en retard depuis la reception, le garrot est inutilisable a cette date
        text = ' '.join(self.text(self.report(20)).split())
        self.assertIn('EN RETARD \xe0 cette date', text)
        self.assertIn('(r\xe9vision en retard)', text)
        self.assertNotIn('Désinfection du lot : dernière', text)

    def test_admins_only_and_past_dates(self) -> None:
        badge = {'matricule': 'M001', 'key': self.user.new_key}
        response = self.client.post(f'/api/lots/{self.root.id}/state-report/', json.dumps({'user': badge}),
                                    content_type='application/json')
        self.assertEqual(response.status_code, 403)
        response = self.client.post(f'/api/lots/{self.root.id}/state-report/', '{}', content_type='application/json')
        self.assertEqual(response.status_code, 403)
        response = self.report(-2)
        self.assertEqual(response.status_code, 400)
        self.assertIn('venir', response.json()['error'])
        response = self.client.post(f'/api/lots/{self.root.id}/state-report/',
                                    json.dumps({'user': self.admin_badge, 'at': 'hier'}),
                                    content_type='application/json')
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Operation.objects.filter(kind='lot_report').exists())
