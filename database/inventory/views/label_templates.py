"""Modeles d'etiquettes gardes par le serveur (label_templates.py) : lus par tous les postes (copie locale pour
imprimer) et par le web bureau (editeur d'etiquettes), modifies par la gestion et les admins, au poste comme au bureau.
Routes de desk_patterns, servies par les trois API. Voir docs/technique/web-bureau-editeur.md.

- Lecture : tout poste, meme sans personne de connecte (copie locale au demarrage), ou desk_user(GESTION).
- Ecriture : desk_user(GESTION) (poste : require_front, gestion ou admin connecte).
- Import du dossier d'un poste : un poste seulement, serveur encore sans modele."""

from __future__ import annotations

import base64
from typing import TYPE_CHECKING, Any

from django.http import HttpResponse
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .. import label_templates
from ..idendity import format_identity_declared
from .common import GESTION, ApiError, desk_identity, desk_user, front_identity, handle_errors, is_front

if TYPE_CHECKING:
    from rest_framework.request import Request

__all__ = ['label_templates_state', 'label_templates_import', 'label_templates_usages', 'label_template_images',
           'label_template_image', 'label_template_detail', 'label_template_rename', 'label_template_versions',
           'label_template_restore']


def _read(request: Request) -> None:
    """Lecture : un poste (meme sans personne de connecte), sinon le bureau."""
    if not is_front(request):
        desk_user(request, GESTION)


def _writer(request: Request) -> str:
    desk_user(request, GESTION)
    return desk_identity(request)


def _call(function: Any, *args: Any) -> Any:
    try:
        return function(*args)
    except label_templates.TemplateError as exc:
        raise ApiError(exc.message, exc.code)


@api_view(['GET'])
@handle_errors
def label_templates_state(request: Request) -> Response:
    """Modeles (sans leur texte, avec leur empreinte), images, usages, `empty` (serveur sans modele)."""
    _read(request)
    return Response(label_templates.state())


@api_view(['POST'])
@handle_errors
def label_templates_import(request: Request) -> Response:
    """Premier remplissage depuis le dossier d'un poste : {"templates": [{name, content}], "images": [{name, data
    (base64)}], "usages": {usage: fichier}}. Postes seulement ; refus 409 des que le serveur a un modele."""
    if not is_front(request):
        raise ApiError("Réservé aux postes", status.HTTP_403_FORBIDDEN)
    by = front_identity(request) or format_identity_declared('Poste')
    data = request.data
    counts = _call(label_templates.import_folder, data.get('templates'), data.get('images'), data.get('usages'), by)
    return Response({'imported': counts, **label_templates.state()}, status=status.HTTP_201_CREATED)


@api_view(['GET', 'PUT'])
@handle_errors
def label_templates_usages(request: Request) -> Response:
    """GET : usage -> modele. PUT {"usages": {usage: fichier, "" = aucun, null = le premier fait pour lui}}."""
    if request.method == 'GET':
        _read(request)
        return Response({'usages': label_templates.usages()})
    by = _writer(request)
    return Response({'usages': _call(label_templates.set_usages, request.data.get('usages'), by)})


@api_view(['POST'])
@handle_errors
def label_template_images(request: Request) -> Response:
    """Nouvelle image (ou remplacee) : {"name": "logo.png", "data": base64}, PNG ou JPEG de 2 Mo au plus."""
    by = _writer(request)
    image = _call(label_templates.save_image, request.data.get('name'), request.data.get('data'), by)
    return Response({'name': image.name, 'sha256': image.sha256, 'size': len(image.data),
                     'content_type': image.content_type}, status=status.HTTP_201_CREATED)


@api_view(['GET'])
@handle_errors
def label_template_image(request: Request, name: str) -> HttpResponse:
    """Contenu d'une image (moteur de rendu du bureau) ; ?base64=1 : {"name", "sha256", "data"} en JSON (copie
    locale des postes, dont le client ne lit que du JSON)."""
    _read(request)
    image = _call(label_templates.get_image, name)
    if request.query_params.get('base64') == '1':
        return Response({'name': image.name, 'sha256': image.sha256, 'content_type': image.content_type,
                         'data': base64.b64encode(bytes(image.data)).decode()})
    response = HttpResponse(bytes(image.data), content_type=image.content_type)
    response['ETag'] = f'"{image.sha256}"'
    response['Cache-Control'] = 'no-cache'
    response['X-Content-Type-Options'] = 'nosniff'
    return response


@api_view(['GET', 'PUT', 'DELETE'])
@handle_errors
def label_template_detail(request: Request, name: str) -> Response:
    """GET : modele avec son texte. PUT {"content", "base": empreinte du modele ouvert (vide : nouveau)} : 409 si
    le modele a change depuis. DELETE : supprime (archive), refuse s'il sert a un usage."""
    if request.method == 'GET':
        _read(request)
        template = _call(label_templates.get_template, name)
        if template.archived:
            raise ApiError(f'Modèle {name} introuvable', status.HTTP_404_NOT_FOUND)
        return Response(label_templates.template_dict(template, content=True))
    by = _writer(request)
    if request.method == 'DELETE':
        _call(label_templates.archive, name, by)
        return Response({'ok': True})
    template = _call(label_templates.save, name, request.data.get('content'), request.data.get('base') or None, by)
    return Response(label_templates.template_dict(template, content=True))


@api_view(['POST'])
@handle_errors
def label_template_rename(request: Request, name: str) -> Response:
    """{"to": nouveau nom, "base": empreinte} : les usages qui le prenaient suivent."""
    by = _writer(request)
    template = _call(label_templates.rename, name, str(request.data.get('to') or ''), request.data.get('base') or None,
                     by)
    return Response(label_templates.template_dict(template, content=True))


@api_view(['GET'])
@handle_errors
def label_template_versions(request: Request, name: str) -> Response:
    """Versions precedentes (les plus recentes d'abord)."""
    _read(request)
    return Response({'versions': _call(label_templates.versions, name)})


@api_view(['POST'])
@handle_errors
def label_template_restore(request: Request, name: str, version: int) -> Response:
    """Revenir a une version : nouvelle version au contenu de l'ancienne ({"base": empreinte du modele ouvert})."""
    by = _writer(request)
    template = _call(label_templates.restore_version, name, version, request.data.get('base') or None, by)
    return Response(label_templates.template_dict(template, content=True))
