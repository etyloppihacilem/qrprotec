# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/printers.py
#       -\-    _|__
#        |\___/  . \        Created on 01 Jan. 2027 at 11:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Imprimantes gardees par le serveur (printers.py).

- Machine qui pilote une imprimante (service d'impression sans ecran, ou poste) : routes de local_patterns, sans
  personne de connecte, la machine suffit (API locale ou cle de front) : printers/me/ (annonce, reglages, operations
  a faire), printers/me/state/, printers/me/commands/<id>/done/.
- Bureau (gestion et admins connectes par passkey) : routes de desk_patterns : printers/ (liste), printers/<id>/
  (reglages ; DELETE admins), printers/<id>/roll/ (rouleau en place), printers/<id>/commands/ (maintenance).
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .. import printers
from .common import ADMIN, GESTION, ApiError, desk_identity, desk_user, handle_errors, is_front

if TYPE_CHECKING:
    from rest_framework.request import Request

__all__ = ['printer_me', 'printer_me_state', 'printer_me_command_done', 'printers_list', 'printer_detail',
           'printer_roll', 'printer_commands']


def _call(function: Any, *args: Any) -> Any:
    try:
        return function(*args)
    except printers.PrinterError as exc:
        raise ApiError(exc.message, exc.code)


def _machine(request: Request) -> str:
    """Nom de la machine qui pilote l'imprimante : sa cle de front, vide pour l'API locale (machine du serveur)."""
    if not is_front(request):
        raise ApiError('Réservé aux machines qui pilotent une imprimante', status.HTTP_403_FORBIDDEN)
    return getattr(request, 'qrprotec_front', '') or printers.SERVER_FRONT


def _body(request: Request) -> dict[str, Any]:
    data = request.data
    if not isinstance(data, dict):
        raise ApiError('Objet JSON attendu')
    return data


@api_view(['POST'])
@handle_errors
def printer_me(request: Request) -> Response:
    """Machine qui pilote une imprimante, a son demarrage puis au moins toutes les minutes et a chaque signal de
    /ws/label-prints {"headless", "kind"?, "version"?} : son imprimante (creee a la premiere annonce), ses reglages,
    le rouleau en place et les operations de maintenance a faire. Une machine sans ecran lance ici d'office les
    demandes en attente (`launched`)."""
    front = _machine(request)
    data = _call(printers.announce, front, _body(request), request.META.get('REMOTE_ADDR', '') or '')
    data['launched'] = printers.launch_pending(front) if data['headless'] else 0
    return Response(data)


@api_view(['POST'])
@handle_errors
def printer_me_state(request: Request) -> Response:
    """Etat de la file et de l'imprimante, envoye par la machine a chaque changement (voir printers.report_state)."""
    return Response(_call(printers.report_state, _machine(request), _body(request)))


@api_view(['POST'])
@handle_errors
def printer_me_command_done(request: Request, command_id: int) -> Response:
    """Resultat d'une operation de maintenance {"ok", "reply"?, "error"?}."""
    return Response(_call(printers.finish_command, _machine(request), command_id, _body(request)))


@api_view(['GET'])
@handle_errors
def printers_list(request: Request) -> Response:
    """Bureau : imprimantes, leur etat, leurs dernieres operations, les modeles et les reglages par defaut."""
    desk_user(request, GESTION)
    return Response(printers.printer_list())


@api_view(['GET', 'PATCH', 'DELETE'])
@handle_errors
def printer_detail(request: Request, printer_id: int) -> Response:
    """Bureau. GET : une imprimante. PATCH {"name"?, "kind"?, "settings"?} : reglages (gestion et admins, comme les
    Reglages du poste). DELETE : l'oublier (admins)."""
    if request.method == 'DELETE':
        desk_user(request, ADMIN)
        _call(printers.delete, printer_id, desk_identity(request))
        return Response(status=status.HTTP_204_NO_CONTENT)
    desk_user(request, GESTION)
    if request.method == 'PATCH':
        return Response(_call(printers.update, printer_id, _body(request), desk_identity(request)))
    printer = _call(printers.get_printer, printer_id)
    return Response(printers.printer_dict(printer, commands=True))


@api_view(['POST'])
@handle_errors
def printer_roll(request: Request, printer_id: int) -> Response:
    """Bureau : rouleau mis en place {"label_type", "label"?: {width_mm, height_mm, support}}."""
    desk_user(request, GESTION)
    return Response(_call(printers.set_loaded_roll, printer_id, _body(request), desk_identity(request)))


@api_view(['POST'])
@handle_errors
def printer_commands(request: Request, printer_id: int) -> Response:
    """Bureau : operation de maintenance {"action"} (calibrate, feed, config, factory, diagnostic, calibration,
    status, read_config, resume, cancel), faite par la machine a son prochain passage."""
    desk_user(request, GESTION)
    command = _call(printers.request_command, printer_id, _body(request).get('action'), desk_identity(request))
    return Response(command, status=status.HTTP_201_CREATED)
