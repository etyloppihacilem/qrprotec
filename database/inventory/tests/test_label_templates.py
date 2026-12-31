"""Modeles d'etiquettes gardes par le serveur (label_templates.py, routes label-templates/* de desk_patterns) : lus
par tous les postes et le bureau, modifies par la gestion et les admins, refus d'ecraser une modification, versions,
usages, images, import du premier poste. Voir docs/technique/web-bureau-editeur.md."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

from django.core.management import call_command

from .. import label_templates
from ..models import FrontKey, LabelTemplate, LabelTemplateImage, Operation, OperationKind, Role, Secouristes, ServerSettings
from .base import LOCAL, ApiTestCase
from . import test_desk_access
from .test_web_sessions import FakeDevice

API = '/api/label-templates/'
PNG = b'\x89PNG\r\n\x1a\n' + b'\x00' * 32
TEMPLATES_DIR = Path(__file__).resolve().parents[3] / 'app' / 'templates'


def model(name: str = 'Item', category: str = 'item', text: str = '{{code}}') -> str:
    """Texte d'un .qr minimal lisible par le poste."""
    return json.dumps({'version': 2, 'name': name, 'category': category,
                       'media': {'width_mm': 40, 'height_mm': 30, 'pixels_per_mm': 8, 'orientation': 'landscape'},
                       'elements': [{'id': 't', 'type': 'text', 'text': text}]}, indent=2)


class LabelTemplatesTests(ApiTestCase):
    web = test_desk_access.DeskAccessTests.web
    passkey_token = test_desk_access.DeskAccessTests.passkey_token
    card_pin_token = test_desk_access.DeskAccessTests.card_pin_token
    assertRefused = test_desk_access.DeskAccessTests.assertRefused

    def setUp(self) -> None:
        super().setUp()
        self.phone = FakeDevice()
        self.user.role = Role.GESTION
        self.user.set_pin('432100')
        self.user.save()

    def put(self, name: str, content: str, base: str | None = None, token: str | None = None) -> tuple[int, Any]:
        data = {'content': content, 'base': base}
        if token:
            return self.web('PUT', f'{API}{name}/', token, data)
        return self.call('PUT', f'{API}{name}/', data)

    # --- acces ------------------------------------------------------------------------------------------------

    def test_poste_reads_without_anyone_logged_in(self) -> None:
        self.put('item.qr', model())
        code, body = self.call('GET', API, session=False)
        self.assertEqual(code, 200, body)
        self.assertEqual([row['name'] for row in body['templates']], ['item.qr'])
        self.assertNotIn('content', body['templates'][0])
        self.assertFalse(body['empty'])
        code, body = self.call('GET', f'{API}item.qr/', session=False)
        self.assertEqual((code, body['content']), (200, model()))
        # poste distant (cle de front) : idem
        _, key = FrontKey.create('bureau-tech')
        response = self.client.get(API, **{'qrprotec.role': 'remote', 'REMOTE_ADDR': '127.0.0.1',
                                           'HTTP_X_QRPROTEC_KEY': key})
        self.assertEqual(response.status_code, 200)
        # personne de connecte au poste : pas d'ecriture
        code, body = self.call('PUT', f'{API}autre.qr/', {'content': model()}, session=False)
        self.assertEqual(code, 403, body)

    def test_desk_access(self) -> None:
        self.put('item.qr', model())
        for role in (Role.GESTION, Role.ADMIN):
            self.user.role = role
            self.user.save()
            token = self.passkey_token()
            self.assertEqual(self.web('GET', API, token)[0], 200)
            self.assertEqual(self.web('GET', f'{API}item.qr/', token)[0], 200)
            code, body = self.put(f'{role}.qr', model(), token=token)
            self.assertEqual(code, 200, body)
        self.assertRefused(API, self.card_pin_token(), 'passkey')
        self.assertRefused(API, None, 'login')
        self.assertRefused(API, self.passkey_token(shared=True), 'shared')
        for role in (Role.NORMAL, Role.CHEF):
            self.user.role = role
            self.user.save()
            self.assertRefused(API, self.passkey_token(), 'role')
            code, body = self.put('refuse.qr', model(), token=self.passkey_token())
            self.assertEqual((code, body['desk']), (403, 'role'))
        self.assertFalse(LabelTemplate.objects.filter(name='refuse.qr').exists())
        # import : postes seulement
        code, body = self.web('POST', f'{API}import/', self.passkey_token(), {'templates': []})
        self.assertEqual(code, 403, body)

    # --- modeles ----------------------------------------------------------------------------------------------

    def test_save_versions_and_conflict(self) -> None:
        code, first = self.put('item.qr', model())
        self.assertEqual((code, first['version'], first['category'], first['title']), (200, 1, 'item', 'Item'))
        # nouveau modele avec un nom deja pris : refus
        code, body = self.put('item.qr', model(text='autre'))
        self.assertEqual(code, 409, body)
        code, second = self.put('item.qr', model(text='{{iid}}'), base=first['sha256'])
        self.assertEqual((code, second['version']), (200, 2), second)
        # ouvert avant la modification : refus, rien n'est ecrase
        code, body = self.put('item.qr', model(text='perdu'), base=first['sha256'])
        self.assertEqual(code, 409, body)
        self.assertIn('modifié entre-temps', body['error'])
        self.assertEqual(LabelTemplate.objects.get().content, model(text='{{iid}}'))
        code, body = self.call('GET', f'{API}item.qr/versions/')
        self.assertEqual([row['version'] for row in body['versions']], [1])
        code, body = self.call('POST', f'{API}item.qr/versions/1/restore/', {'base': second['sha256']})
        self.assertEqual((code, body['version'], body['content']), (200, 3, model()), body)
        self.assertEqual(Operation.objects.filter(kind=OperationKind.LABEL_TEMPLATE).count(), 3)

    def test_kept_versions(self) -> None:
        sha = None
        for index in range(label_templates.KEPT_VERSIONS + 5):
            code, body = self.put('item.qr', model(text=str(index)), base=sha)
            sha = body['sha256']
        self.assertEqual(LabelTemplate.objects.get().versions.count(), label_templates.KEPT_VERSIONS)

    def test_invalid_content_and_name(self) -> None:
        for content in ('', 'pas du json', '[]', json.dumps({'name': 'x', 'media': {'width_mm': 40}})):
            code, body = self.put('item.qr', content)
            self.assertEqual(code, 400, (content, body))
        for name in ('item', 'a/b.qr', '.cache.qr', 'x' * 70 + '.qr'):
            code, body = self.call('PUT', f'{API}{name}/', {'content': model()})
            self.assertIn(code, (400, 404), name)
        self.assertFalse(LabelTemplate.objects.exists())

    def test_usages_rename_and_delete(self) -> None:
        sha = self.put('item.qr', model())[1]['sha256']
        self.put('lot.qr', model('Lot', 'lot_public'))
        code, body = self.call('PUT', f'{API}usages/', {'usages': {'item': 'item.qr', 'lot_public': ''}})
        self.assertEqual((code, body['usages']), (200, {'item': 'item.qr', 'lot_public': ''}), body)
        self.assertEqual(ServerSettings.get().label_templates, {'item': 'item.qr', 'lot_public': ''})
        code, body = self.call('PUT', f'{API}usages/', {'usages': {'item': 'inconnu.qr'}})
        self.assertEqual(code, 400, body)
        # supprimer un modele qui sert : refus ; renommer : l'usage suit
        code, body = self.call('DELETE', f'{API}item.qr/')
        self.assertEqual(code, 409, body)
        code, body = self.call('POST', f'{API}item.qr/rename/', {'to': 'item-v2.qr', 'base': sha})
        self.assertEqual((code, body['name']), (200, 'item-v2.qr'), body)
        self.assertEqual(self.call('GET', f'{API}usages/')[1]['usages']['item'], 'item-v2.qr')
        code, body = self.call('POST', f'{API}lot.qr/rename/', {'to': 'item-v2.qr'})
        self.assertEqual(code, 409, body)
        # null : retour au premier modele fait pour l'usage ; puis suppression possible
        self.call('PUT', f'{API}usages/', {'usages': {'item': None}})
        self.assertEqual(self.call('DELETE', f'{API}item-v2.qr/')[0], 200)
        self.assertEqual([row['name'] for row in self.call('GET', API)[1]['templates']], ['lot.qr'])
        self.assertEqual(self.call('GET', f'{API}item-v2.qr/')[0], 404)
        # le nom resservira : nouvelle version du modele supprime
        code, body = self.put('item-v2.qr', model(text='neuf'))
        self.assertEqual((code, body['version']), (200, 2), body)

    def test_images(self) -> None:
        data = base64.b64encode(PNG).decode()
        code, body = self.call('POST', f'{API}images/', {'name': 'images/logo.png', 'data': data})
        self.assertEqual((code, body['name'], body['content_type']), (201, 'logo.png', 'image/png'), body)
        response = self.client.get(f'{API}images/logo.png', **LOCAL)
        self.assertEqual((response.status_code, response.content, response['Content-Type']), (200, PNG, 'image/png'))
        self.assertEqual(self.call('GET', API, session=False)[1]['images'][0]['sha256'], label_templates.sha256(PNG))
        code, body = self.call('GET', f'{API}images/logo.png?base64=1', session=False)  # copie locale du poste
        self.assertEqual((code, base64.b64decode(body['data'])), (200, PNG))
        for name, raw in (('logo.gif', PNG), ('logo.png', b'GIF89a'), ('../x.png', PNG)):
            code, body = self.call('POST', f'{API}images/', {'name': name, 'data': base64.b64encode(raw).decode()})
            self.assertEqual(code, 400, (name, body))
        # bureau : lecture avec la session passkey
        response = self.client.get(f'{API}images/logo.png', HTTP_X_QRPROTEC_SESSION=self.passkey_token())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.client.get(f'{API}images/logo.png').status_code, 403)

    # --- premiere fois ----------------------------------------------------------------------------------------

    def test_import_from_first_poste(self) -> None:
        self.assertTrue(self.call('GET', API, session=False)[1]['empty'])
        payload = {
            'templates': [{'name': 'item.qr', 'content': model()}, {'name': 'casse.qr', 'content': '{'}],
            'images': [{'name': 'logo.png', 'data': base64.b64encode(PNG).decode()}],
            'usages': {'item': 'item.qr', 'lot_public': '', 'seal': 'absent.qr'},
        }
        code, body = self.call('POST', f'{API}import/', payload, session=False)  # kiosk au demarrage
        self.assertEqual((code, body['imported']), (201, {'templates': 1, 'images': 1}), body)
        self.assertEqual(body['usages'], {'item': 'item.qr', 'lot_public': ''})
        self.assertEqual(LabelTemplateImage.objects.get().data, PNG)
        code, body = self.call('POST', f'{API}import/', payload)
        self.assertEqual(code, 409, body)

    def test_import_command_reads_the_shipped_templates(self) -> None:
        before = {path.name: path.read_bytes() for path in TEMPLATES_DIR.glob('*.qr')}
        call_command('import_label_templates', str(TEMPLATES_DIR), stdout=open('/dev/null', 'w'))
        self.assertEqual(set(LabelTemplate.objects.values_list('name', flat=True)), set(before))
        self.assertTrue(LabelTemplateImage.objects.filter(name='protection-civile.png').exists())
        self.assertEqual(LabelTemplate.objects.get(name='item.qr').category, 'item')
        # les .qr fournis ne sont jamais modifies
        self.assertEqual({path.name: path.read_bytes() for path in TEMPLATES_DIR.glob('*.qr')}, before)
        # deuxieme fois : rien ne change
        LabelTemplate.objects.filter(name='item.qr').update(content='{}')
        call_command('import_label_templates', str(TEMPLATES_DIR), stdout=open('/dev/null', 'w'))
        self.assertEqual(LabelTemplate.objects.get(name='item.qr').content, '{}')

    def test_other_user_identity_in_journal(self) -> None:
        token = self.passkey_token()
        self.put('item.qr', model(), token=token)
        self.assertEqual(LabelTemplate.objects.get().updated_by, 'M:M001')
        self.assertEqual(Operation.objects.get(kind=OperationKind.LABEL_TEMPLATE).by, 'M:M001')
        other = Secouristes.objects.get(matricule='P001')
        self.assertEqual(other.role, 'admin')

    def test_template_test_print_from_the_desk(self) -> None:
        token = self.passkey_token()
        code, body = self.web('POST', '/api/label-prints/desk/', token,
                              {'kind': 'template', 'content': model('Essai'), 'values': {'code': 'X1'}, 'copies': 2})
        self.assertEqual((code, body['kind'], body['count']), (201, 'template', 2), body)
        self.assertEqual(body['what'], 'Test du modèle « Essai » (2 exemplaires)')
        self.assertEqual(body['options'], {})  # texte du modele : seulement pour le poste qui imprime
        from .. import label_prints
        from ..models import LabelPrint
        full = label_prints.print_dict(LabelPrint.objects.get(pk=body['id']), full=True)
        self.assertEqual(full['options'], {'content': model('Essai'), 'values': {'code': 'X1'}, 'copies': 2})
        for data in ({'content': 'x'}, {'content': model(), 'values': {'code': 3}}, {'content': model(), 'copies': 50}):
            code, body = self.web('POST', '/api/label-prints/desk/', token, {'kind': 'template', **data})
            self.assertEqual(code, 400, (data, body))
