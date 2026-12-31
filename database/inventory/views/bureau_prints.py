# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/bureau_prints.py
#       -\-    _|__
#        |\___/  . \        Created on 14 Dec. 2026 at 09:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Web « bureau » : etiquettes demandees depuis l'ordinateur et rendues par le poste principal (label_prints.py,
kinds reprint, lot, card, received et packs). Le web ne sait pas rendre les modeles .qr : il dit quoi imprimer, le poste le rend avec
le meme code que ses boutons et l'imprime depuis sa fenetre « Impressions en attente », dans la file de la personne
qui a demande (comme les autres demandes du web).

Routes de desk_patterns (garde desk_user : gestion et admins connectes par passkey ; la carte de connexion, admins
seulement). Le poste peut aussi les appeler (require_front)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .. import label_prints
from ..idendity import SOURCE_VERIFIED
from ..models import LabelPrintKind, Role
from .common import ADMIN, GESTION, ApiError, desk_sensitive, desk_user, handle_errors

if TYPE_CHECKING:
    from rest_framework.request import Request

__all__ = ['desk_label_prints', 'desk_label_print_lot', 'desk_label_print_cancel']


def _call(function: Any, *args: Any) -> Any:
    try:
        return function(*args)
    except label_prints.PrintError as exc:
        raise ApiError(exc.message, exc.code)


@api_view(['GET', 'POST'])
@handle_errors
def desk_label_prints(request: Request) -> Response:
    """GET : mes envois au poste (en attente, puis des 7 derniers jours), lots et, pour les admins, utilisateurs dont
    imprimer la carte. POST : nouvelle demande au poste
    - {"kind": "reprint", "items": [iid...]} : etiquettes d'items a remplacer ;
    - {"kind": "lot", "lot", "options": {public, key, rotate, locations, copies, count}} : etiquettes d'un lot ;
    - {"kind": "card", "matricule"} : carte de connexion (admins), badge renouvele a l'impression ;
    - {"kind": "received", "items": [iid...]} : etiquettes des items d'une reception (numerotees 1/N) ;
    - {"kind": "packs", "packs": [id...]} : etiquettes de paquets fermes ;
    - {"kind": "template", "content", "values", "copies"} : test d'un modele de l'editeur d'etiquettes."""
    if request.method == 'GET':
        user = desk_user(request, GESTION)
        return Response(label_prints.desk_list(f'{SOURCE_VERIFIED}:{user.matricule}', user.role == Role.ADMIN))
    data = request.data
    kind = data.get('kind')
    user = desk_user(request, ADMIN if kind == LabelPrintKind.CARD else GESTION)
    if kind == LabelPrintKind.CARD:
        desk_sensitive(request, user)  # nouveau badge a l'impression : l'ancienne carte ne marchera plus
    by = f'{SOURCE_VERIFIED}:{user.matricule}'
    if kind == LabelPrintKind.REPRINT:
        row = _call(label_prints.create_reprint, by, data.get('items'))
    elif kind == LabelPrintKind.LOT:
        row = _call(label_prints.create_lot_labels, by, str(data.get('lot') or ''), data.get('options') or {})
    elif kind == LabelPrintKind.CARD:
        row = _call(label_prints.create_card, by, str(data.get('matricule') or ''))
    elif kind == LabelPrintKind.RECEIVED:
        row = _call(label_prints.create_received, by, data.get('items'))
    elif kind == LabelPrintKind.PACKS:
        row = _call(label_prints.create_pack_labels, by, data.get('packs'))
    elif kind == LabelPrintKind.TEMPLATE:
        row = _call(label_prints.create_template_test, by, data.get('content'), data.get('values'), data.get('copies'))
    else:
        raise ApiError('kind : reprint, lot, card, received, packs ou template attendu')
    return Response(label_prints.print_dict(row), status=status.HTTP_201_CREATED)


@api_view(['GET'])
@handle_errors
def desk_label_print_lot(request: Request, lot_id: str) -> Response:
    """Ce qui s'imprime pour un lot : emplacements, etiquettes de comptage, cle, demande deja en attente."""
    desk_user(request, GESTION)
    return Response(_call(label_prints.lot_label_choices, lot_id))


@api_view(['POST'])
@handle_errors
def desk_label_print_cancel(request: Request, print_id: int) -> Response:
    """Annule une demande pas encore imprimee (gestion et admins, comme label-prints/<id>/cancel/ du telephone)."""
    user = desk_user(request, GESTION)
    row = _call(label_prints.cancel, print_id, f'{SOURCE_VERIFIED}:{user.matricule}')
    return Response(label_prints.print_dict(row))
