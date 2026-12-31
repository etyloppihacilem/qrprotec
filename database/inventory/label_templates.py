"""Modeles d'etiquettes gardes par le serveur (choix d'Hippolyte, 2026-12-31) : fichiers .qr de l'editeur du poste,
leurs images et le modele de chaque usage, pour tous les postes et le web bureau. Voir
docs/technique/web-bureau-editeur.md.

- Le serveur garde le texte de chaque .qr tel que le poste l'ecrit (LabelTemplate), ses versions precedentes
  (LabelTemplateVersion, KEPT_VERSIONS dernieres), les images (LabelTemplateImage, referencees en images/<nom>) et
  l'usage -> modele (ServerSettings.label_templates). Il ne rend rien : le rendu et la validation fine restent au C++
  (poste, et son moteur en WebAssembly au bureau). Il verifie seulement que le texte est un .qr lisible.
- Les postes en gardent une copie locale pour imprimer, meme sans reseau, et la mettent a jour en comparant les
  empreintes (sha256) de state().
- Ecrire suppose l'empreinte de depart (`base`) : si le modele a change depuis, refus 409, on n'ecrase jamais la
  modification d'un autre.
- Premiere fois (serveur sans modele) : le premier poste connecte envoie son dossier de modeles (import_folder), ou
  `manage.py import_label_templates <dossier>`.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from typing import TYPE_CHECKING, Any

from django.db import transaction
from django.utils import timezone

from . import journal
from .models import LabelTemplate, LabelTemplateImage, LabelTemplateVersion, OperationKind, ServerSettings

if TYPE_CHECKING:
    from pathlib import Path

KEPT_VERSIONS = 20
MAX_TEMPLATE_BYTES = 256 * 1024
MAX_IMAGE_BYTES = 2 * 1024 * 1024
NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,59}\.qr$')
IMAGE_NAME_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}\.(png|jpe?g)$', re.IGNORECASE)
USAGE_RE = re.compile(r'^[a-z][a-z0-9_]{0,31}$')
# cles que load_template du poste exige (app/src/core/template_io.cpp), le format sous « media »
REQUIRED_KEYS = ('name', 'width_mm', 'height_mm', 'pixels_per_mm')


class TemplateError(Exception):
    def __init__(self, message: str, code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def sha256(data: bytes | str) -> str:
    return hashlib.sha256(data.encode('utf-8') if isinstance(data, str) else data).hexdigest()


def check_name(name: str) -> str:
    if not NAME_RE.match(name or ''):
        raise TemplateError("Nom de fichier invalide : lettres, chiffres, « - », « _ » ou « . », terminé par .qr "
                            "(ex : item.qr)")
    return name


def parse_content(content: Any) -> dict[str, Any]:
    """Texte d'un .qr lisible par le poste : objet JSON avec nom, format et resolution. Renvoie l'objet."""
    if not isinstance(content, str) or not content.strip():
        raise TemplateError('content : texte du modèle (.qr) attendu')
    if len(content.encode('utf-8')) > MAX_TEMPLATE_BYTES:
        raise TemplateError(f'Modèle trop gros (plus de {MAX_TEMPLATE_BYTES // 1024} Ko)')
    try:
        data = json.loads(content)
    except ValueError:
        raise TemplateError('Modèle illisible : JSON invalide')
    if not isinstance(data, dict):
        raise TemplateError('Modèle illisible : objet JSON attendu')
    media = data.get('media') if isinstance(data.get('media'), dict) else {}
    missing = [key for key in REQUIRED_KEYS if key not in data and key not in media]
    if missing:
        raise TemplateError('Modèle incomplet : ' + ', '.join(missing) + ' absent(s)')
    return data


# --- lecture ----------------------------------------------------------------------------------------------------

def template_dict(template: LabelTemplate, content: bool = False) -> dict[str, Any]:
    row: dict[str, Any] = {
        'name': template.name, 'title': template.title, 'category': template.category, 'sha256': template.sha256,
        'version': template.version, 'updated_at': template.updated_at.isoformat(), 'updated_by': template.updated_by,
        'size': len(template.content.encode('utf-8')),
    }
    if content:
        row['content'] = template.content
    return row


def usages() -> dict[str, str]:
    value = ServerSettings.get().label_templates
    return {str(key): str(name) for key, name in value.items()} if isinstance(value, dict) else {}


def state() -> dict[str, Any]:
    """Ce qu'un poste ou le bureau doit savoir pour sa copie : modeles (sans leur texte), images (empreintes),
    usages. `empty` : aucun modele, un poste peut envoyer son dossier (import_folder)."""
    templates = list(LabelTemplate.objects.filter(archived=False))
    images = [{'name': image.name, 'sha256': image.sha256, 'size': len(image.data), 'content_type': image.content_type}
              for image in LabelTemplateImage.objects.defer('data')]
    return {
        'templates': [template_dict(template) for template in templates],
        'images': images,
        'usages': usages(),
        'empty': not LabelTemplate.objects.exists(),
    }


def get_template(name: str) -> LabelTemplate:
    template = LabelTemplate.objects.filter(name=name).first()
    if template is None:
        raise TemplateError(f'Modèle {name} introuvable', 404)
    return template


def get_image(name: str) -> LabelTemplateImage:
    image = LabelTemplateImage.objects.filter(name=name).first()
    if image is None:
        raise TemplateError(f'Image {name} introuvable', 404)
    return image


def versions(name: str) -> list[dict[str, Any]]:
    template = get_template(name)
    return [{'version': row.version, 'sha256': row.sha256, 'saved_at': row.saved_at.isoformat(),
             'saved_by': row.saved_by} for row in template.versions.all()]


# --- ecriture ---------------------------------------------------------------------------------------------------

def _keep_version(template: LabelTemplate) -> None:
    LabelTemplateVersion.objects.create(template=template, version=template.version, content=template.content,
                                        sha256=template.sha256, saved_at=template.updated_at,
                                        saved_by=template.updated_by)
    old = template.versions.values_list('pk', flat=True)[KEPT_VERSIONS:]
    LabelTemplateVersion.objects.filter(pk__in=list(old)).delete()


def _fill(template: LabelTemplate, content: str, data: dict[str, Any], by: str) -> None:
    template.content = content
    template.sha256 = sha256(content)
    template.title = str(data.get('name') or '')[:128]
    template.category = str(data.get('category') or '')[:32]
    template.updated_at = timezone.now()
    template.updated_by = by[:64]
    template.archived = False


@transaction.atomic
def save(name: str, content: Any, base: str | None, by: str) -> LabelTemplate:
    """Enregistre un modele. `base` : empreinte du modele ouvert (None ou "" : nouveau modele). Refus 409 si le
    modele a change depuis (ou existe deja pour un nouveau)."""
    check_name(name)
    data = parse_content(content)
    assert isinstance(content, str)
    template = LabelTemplate.objects.select_for_update().filter(name=name).first()
    if template is None:
        if base:
            raise TemplateError(f'Modèle {name} supprimé entre-temps : enregistrez-le sous un autre nom ou rouvrez-le',
                                409)
        template = LabelTemplate(name=name)
        _fill(template, content, data, by)
        template.save()
        journal.record(OperationKind.LABEL_TEMPLATE, by, f"Modèle d'étiquette créé : {name}", template=name)
        return template
    if template.archived and not base:
        base = template.sha256  # nom d'un modele supprime repris : nouvelle version du meme modele
    if base != template.sha256:
        raise TemplateError(f'{name} a été modifié entre-temps (version {template.version}, '
                            f'{template.updated_by or "?"}) : rechargez-le avant d\'enregistrer', 409)
    if content == template.content and not template.archived:
        return template
    _keep_version(template)
    _fill(template, content, data, by)
    template.version += 1
    template.save()
    journal.record(OperationKind.LABEL_TEMPLATE, by, f"Modèle d'étiquette modifié : {name}", template=name,
                   version=template.version)
    return template


@transaction.atomic
def rename(name: str, new_name: str, base: str | None, by: str) -> LabelTemplate:
    """Renomme un modele (nom de fichier) ; les usages qui le prenaient suivent."""
    check_name(new_name)
    template = get_template(name)
    if template.archived:
        raise TemplateError(f'Modèle {name} introuvable', 404)
    if base and base != template.sha256:
        raise TemplateError(f'{name} a été modifié entre-temps : rechargez-le', 409)
    if new_name == name:
        return template
    if LabelTemplate.objects.filter(name=new_name).exists():
        raise TemplateError(f'Un modèle {new_name} existe déjà', 409)
    template.name = new_name
    template.save(update_fields=['name'])
    settings_row = ServerSettings.get()
    current = usages()
    if name in current.values():
        settings_row.label_templates = {key: (new_name if value == name else value) for key, value in current.items()}
        settings_row.save(update_fields=['label_templates'])
    journal.record(OperationKind.LABEL_TEMPLATE, by, f"Modèle d'étiquette renommé : {name} → {new_name}",
                   template=new_name, previous=name)
    return template


@transaction.atomic
def archive(name: str, by: str) -> None:
    """Supprime un modele (archive : ses versions restent, le nom peut resservir). Refuse s'il sert a un usage."""
    template = get_template(name)
    if template.archived:
        return
    used = sorted(key for key, value in usages().items() if value == name)
    if used:
        raise TemplateError(f'{name} sert à un usage ({", ".join(used)}) : choisissez un autre modèle avant', 409)
    template.archived = True
    template.save(update_fields=['archived'])
    journal.record(OperationKind.LABEL_TEMPLATE, by, f"Modèle d'étiquette supprimé : {name}", template=name)


@transaction.atomic
def restore_version(name: str, version: int, base: str | None, by: str) -> LabelTemplate:
    """Revenir a une version : nouvelle version au contenu de l'ancienne."""
    template = get_template(name)
    row = template.versions.filter(version=version).first()
    if row is None:
        raise TemplateError(f'Version {version} de {name} introuvable', 404)
    return save(name, row.content, base or template.sha256, by)


@transaction.atomic
def set_usages(values: Any, by: str) -> dict[str, str]:
    """Modele de chaque usage ({usage: nom de fichier, "" = aucun, null = le premier modele fait pour lui}). Seuls
    les usages donnes changent."""
    if not isinstance(values, dict):
        raise TemplateError('usages : objet {usage: modèle} attendu')
    known = set(LabelTemplate.objects.filter(archived=False).values_list('name', flat=True))
    current = usages()
    changed: list[str] = []
    for key, value in values.items():
        if not USAGE_RE.match(str(key)):
            raise TemplateError(f'Usage invalide : {key}')
        if value is None:
            if key in current:
                del current[key]
                changed.append(key)
            continue
        if not isinstance(value, str) or (value and value not in known):
            raise TemplateError(f'Modèle {value} introuvable pour l\'usage {key}')
        if current.get(key) != value:
            current[key] = value
            changed.append(key)
    if changed:
        settings_row = ServerSettings.get()
        settings_row.label_templates = current
        settings_row.save(update_fields=['label_templates'])
        journal.record(OperationKind.LABEL_TEMPLATE, by,
                       "Modèle d'étiquette de l'usage " + ', '.join(sorted(changed)) + ' choisi', usages=changed)
    return current


def decode_image(name: Any, data: Any) -> tuple[str, bytes, str]:
    """Image envoyee en base64 : nom, contenu, type (PNG ou JPEG, reconnu a ses premiers octets)."""
    if not isinstance(name, str) or not IMAGE_NAME_RE.match(name.removeprefix('images/')):
        raise TemplateError("Nom d'image invalide : lettres, chiffres, « - », « _ » ou « . », en .png ou .jpg")
    try:
        raw = base64.b64decode(str(data or ''), validate=True)
    except (binascii.Error, ValueError):
        raise TemplateError('Image illisible (base64 attendu)')
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        raise TemplateError(f'Image vide ou trop grosse (plus de {MAX_IMAGE_BYTES // (1024 * 1024)} Mo)')
    if raw.startswith(b'\x89PNG\r\n\x1a\n'):
        content_type = 'image/png'
    elif raw.startswith(b'\xff\xd8\xff'):
        content_type = 'image/jpeg'
    else:
        raise TemplateError('Image PNG ou JPEG attendue')
    return name.removeprefix('images/'), raw, content_type


@transaction.atomic
def save_image(name: Any, data: Any, by: str) -> LabelTemplateImage:
    image_name, raw, content_type = decode_image(name, data)
    image, created = LabelTemplateImage.objects.get_or_create(
        name=image_name, defaults={'data': raw, 'sha256': sha256(raw), 'content_type': content_type, 'updated_by': by[:64]})
    if not created:
        image.data, image.sha256, image.content_type = raw, sha256(raw), content_type
        image.updated_at, image.updated_by = timezone.now(), by[:64]
        image.save()
    journal.record(OperationKind.LABEL_TEMPLATE, by,
                   f"Image d'étiquette {'ajoutée' if created else 'remplacée'} : {image_name}", image=image_name)
    return image


# --- premiere fois ----------------------------------------------------------------------------------------------

@transaction.atomic
def import_folder(templates: Any, images: Any, usage_values: Any, by: str) -> dict[str, int]:
    """Premier remplissage (serveur sans modele) : modeles et images d'un dossier de poste, usages de son app.conf.
    Refus 409 des qu'il y a un modele. Un modele illisible est passe (le poste l'ignorait aussi)."""
    if LabelTemplate.objects.select_for_update().exists():
        raise TemplateError('Le serveur a déjà des modèles d\'étiquettes', 409)
    if not isinstance(templates, list) or not isinstance(images or [], list):
        raise TemplateError('templates : liste [{name, content}] attendue')
    now = timezone.now()
    names: set[str] = set()
    for row in templates:
        if not isinstance(row, dict):
            continue
        try:
            name = check_name(str(row.get('name') or ''))
            data = parse_content(row.get('content'))
        except TemplateError:
            continue
        if name in names:
            continue
        names.add(name)
        template = LabelTemplate(name=name)
        _fill(template, str(row['content']), data, by)
        template.updated_at = now
        template.save()
    image_count = 0
    for row in images or []:
        if not isinstance(row, dict):
            continue
        try:
            image_name, raw, content_type = decode_image(row.get('name'), row.get('data'))
        except TemplateError:
            continue
        LabelTemplateImage.objects.update_or_create(name=image_name, defaults={
            'data': raw, 'sha256': sha256(raw), 'content_type': content_type, 'updated_by': by[:64]})
        image_count += 1
    if isinstance(usage_values, dict):
        kept = {str(key): str(value) for key, value in usage_values.items()
                if USAGE_RE.match(str(key)) and isinstance(value, str) and (value == '' or value in names)}
        settings_row = ServerSettings.get()
        settings_row.label_templates = kept
        settings_row.save(update_fields=['label_templates'])
    if names:
        journal.record(OperationKind.LABEL_TEMPLATE, by,
                       f"Modèles d'étiquettes importés : {journal.plural(len(names), 'modèle')}, "
                       f"{journal.plural(image_count, 'image')}", templates=sorted(names)[:50])
    return {'templates': len(names), 'images': image_count}


def import_directory(directory: Path, by: str) -> dict[str, int]:
    """manage.py import_label_templates : modeles *.qr du dossier et images de son sous-dossier images/."""
    templates = [{'name': path.name, 'content': path.read_text(encoding='utf-8')}
                 for path in sorted(directory.glob('*.qr')) if path.is_file()]
    image_dir = directory / 'images'
    images = [{'name': path.name, 'data': base64.b64encode(path.read_bytes()).decode()}
              for path in sorted(image_dir.iterdir()) if path.is_file()] if image_dir.is_dir() else []
    return import_folder(templates, images, None, by)
