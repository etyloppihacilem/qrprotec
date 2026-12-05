# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/departs.py
#       -\-    _|__
#        |\___/  . \        Created on 03 Dec. 2026 at 11:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Departs en poste (departs.py) : utilisateur connecte (badge ou session). Tout connecte voit les departs en cours et
y participe ; les chefs, la gestion et les admins prevoient des departs et cochent « Départ urgent »."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .common import *  # noqa: F401,F403
from .common import _permission_call
from .public import *  # noqa: F401,F403
from .local import *  # noqa: F401,F403
from .notif_settings import *  # noqa: F401,F403
from .douchette import *  # noqa: F401,F403

if TYPE_CHECKING:
    from inventory.models import Depart


def _depart(depart_id: str) -> Depart:
    from ..models import Depart
    return get_object_or_404(Depart.objects.prefetch_related(
        'members', 'plans__lot_type', 'plans__item_type', 'lots__lot__lot_type', 'items__item_type'), id=depart_id)


@api_view(['POST'])
@handle_errors
def departs_list(request: Request) -> Response:
    """Ecran des departs : {"user"} → {"departs": [en cours], "closed": [clos des derniers jours], "can_plan"}."""
    from .. import departs
    user = connected_user(request)
    return Response(departs.visible(user))


@api_view(['POST'])
@handle_errors
def departs_options(request: Request) -> Response:
    """Ce que l'ecran du depart propose (lots, types de lots, types d'items, mis en avant d'abord) : {"user",
    "depart"?}."""
    from .. import departs
    from ..models import Depart
    connected_user(request)
    depart = Depart.objects.filter(id=str(request.data.get('depart') or '')).first()
    return Response(departs.options(depart))


@api_view(['POST'])
@handle_errors
def departs_users(request: Request) -> Response:
    """Recherche de secouristes par prenom pour un depart prevu : {"user", "q"} (chefs, gestion, admins)."""
    from .. import departs
    user = connected_user(request)
    return Response({'users': _permission_call(lambda: departs.search_users(user, request.data.get('q')))})


@api_view(['POST'])
@handle_errors
def departs_create(request: Request) -> Response:
    """Nouveau depart : {"user", "name"?, "note"?, "urgent"?, "lots"?: [ids]} ; depart prevu (chefs, gestion,
    admins) : en plus {"planned": true, "date": AAAA-MM-JJ, "members": [matricules], "plans": [{"lot_type",
    "quantity"} | {"type", "quantity"}]}."""
    from .. import departs
    user = connected_user(request)
    data = request.data
    if not isinstance(data, dict):
        raise ApiError('Objet JSON attendu')
    depart = _permission_call(lambda: departs.create(user, data))
    return Response(departs.depart_dict(_depart(depart.id), user), status=status.HTTP_201_CREATED)


def _confirm_error(exc: Exception) -> ApiError:
    lots: list[dict[str, Any]] = getattr(exc, 'lots', [])
    missing: list[dict[str, Any]] = getattr(exc, 'missing', [])
    return ApiError(str(exc), status.HTTP_409_CONFLICT, confirm=True, lots=lots, missing=missing)


@api_view(['POST'])
@handle_errors
def depart_action(request: Request, depart_id: str, action: str = '') -> Response:
    """Un depart : {"user"} lit ; update {name, note, urgent, date, plans, add, remove} ; start (depart prevu
    commence) ; cancel ; scan {item | lot} ; add-lot {lot} (lot pris sans scanner, ajoute a la main) ; remove-lot
    {lot} ; count {type, quantity | delta} (materiel non consommable a la main) ; remove-item {row} ; leave {force}
    (des lots pas verifies : 409 avec confirm et lots, sauf force) ; back ; close-preview ; close (closed_summary :
    {lots, used})."""
    from .. import departs
    from ..models import Lots
    user = connected_user(request)
    depart = _depart(depart_id)
    data = request.data
    iid, lot_id = str(data.get('item') or ''), str(data.get('lot') or '')
    message = ''
    extra: dict[str, Any] = {}
    if action == 'update':
        _permission_call(lambda: departs.update(depart, user, data))
    elif action == 'start':
        departs.start(depart, user)
    elif action == 'cancel':
        _permission_call(lambda: departs.cancel(depart, user))
        return Response({'deleted': depart_id})
    elif action == 'scan':
        if not iid and not lot_id:
            raise ApiError('Item ou lot attendu')
        message = departs.scan(depart, user, iid, lot_id)
    elif action == 'add-lot':
        lot = get_object_or_404(Lots.objects.select_related('lot_type', 'parent__lot_type'), id=lot_id)
        message = departs.add_lot(depart, user, lot, manual=True)
    elif action == 'remove-lot':
        message = departs.remove_lot(depart, user, lot_id)
    elif action == 'count':
        if 'delta' in data:
            message = departs.set_count(depart, user, str(data.get('type') or ''),
                                        delta=parse_int(data.get('delta'), 'delta', -departs.MAX_QUANTITY))
        else:
            message = departs.set_count(depart, user, str(data.get('type') or ''), data.get('quantity'))
    elif action == 'remove-item':
        message = departs.remove_item(depart, user, parse_int(data.get('row'), 'row'))
    elif action == 'leave':
        try:
            extra = departs.leave(depart, user, force=data.get('force') is True)
        except departs.NeedsConfirmation as exc:
            raise _confirm_error(exc)
    elif action == 'back':
        departs.come_back(depart, user)
    elif action == 'close-preview':
        return Response(departs.close_preview(depart))
    elif action == 'close':
        extra = {'closed_summary': departs.close(depart, user)}  # sans ecraser les lots du depart
    elif action:
        raise ApiError('Action inconnue', status.HTTP_404_NOT_FOUND)
    return Response({**departs.depart_dict(_depart(depart_id), user), 'message': message, **extra})
