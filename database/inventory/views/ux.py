# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/ux.py
#       -\-    _|__
#        |\___/  . \        Created on 30 Nov. 2026 at 23:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Suivi de l'ergonomie du front web (voir ux_monitor.py) : envoi des signaux par le front, tableau des admins. Etat du
serveur (server_stats.py) pour la vue « Serveur » de la Gestion de la TECH."""

from __future__ import annotations

import time
from typing import TYPE_CHECKING

from rest_framework.decorators import api_view
from rest_framework.response import Response

from .. import server_stats, ux_monitor
from ..sessions import credentials_user
from .common import ADMIN, ApiError, handle_errors, parse_int
from .public import connected_user

if TYPE_CHECKING:
    from rest_framework.request import Request

__all__ = ['ux_events', 'debug_ux', 'debug_server']

# Evenements sans utilisateur connecte (ecran de connexion, etiquette scannee par un passant...) : l'API publique est
# ouverte a tous, on en garde au plus ANON_MAX par heure (par processus) pour qu'elle ne remplisse pas la base.
ANON_MAX = 3000
_anon = {'hour': 0, 'count': 0}


@api_view(['POST'])
@handle_errors
def ux_events(request: Request) -> Response:
    """Signaux du front web (web/ux-monitor.js) : {"user"?, "session", "events": [{kind, screen, target, detail,
    value, ago}]}. Repond {"enabled"} : le front s'arrete (et retire ses ecouteurs) quand un admin coupe le suivi.
    Un utilisateur mal identifie (session expiree) est enregistre comme non connecte, sans erreur."""
    if not ux_monitor.enabled():
        return Response({'enabled': False, 'saved': 0})
    user = credentials_user(request.data.get('user'))
    events = request.data.get('events')
    if user is None:
        hour = int(time.time() // 3600)
        if _anon['hour'] != hour:
            _anon.update(hour=hour, count=0)
        if not isinstance(events, list) or _anon['count'] >= ANON_MAX:
            return Response({'enabled': True, 'saved': 0})
        events = events[:ANON_MAX - _anon['count']]
    saved = ux_monitor.record(user, str(request.data.get('session') or ''), events)
    if user is None:
        _anon['count'] += saved
    return Response({'enabled': True, 'saved': saved})


@api_view(['POST'])
@handle_errors
def debug_ux(request: Request) -> Response:
    """Onglet « UX » de l'outil de debug du web (admins seulement, verifie ici) : {"user", "action"?}.
    - "report" (defaut) {"days"?: 1 a 365, "who"?: matricule} : ecrans a revoir (ux_monitor.report) ;
    - "settings" {"enabled"?, "retention_days"?} : active ou coupe le suivi, duree de conservation ;
    - "clear" : efface tous les evenements."""
    connected_user(request, ADMIN, sensitive=True)
    data = request.data
    action = str(data.get('action') or 'report')
    if action == 'settings':
        retention = parse_int(data['retention_days'], 'retention_days', ux_monitor.RETENTION_MIN,
                              ux_monitor.RETENTION_MAX) if data.get('retention_days') not in (None, '') else None
        enable = bool(data['enabled']) if 'enabled' in data else None
        ux_monitor.update_settings(enable, retention)
    elif action == 'clear':
        ux_monitor.clear()
    elif action != 'report':
        raise ApiError('action : report, settings ou clear')
    days = parse_int(data.get('days') or 30, 'days', 1, ux_monitor.RETENTION_MAX)
    return Response(ux_monitor.report(days, str(data.get('who') or '')[:16]))


@api_view(['POST'])
@handle_errors
def debug_server(request: Request) -> Response:
    """Vue « Serveur » de la Gestion de la TECH (admins seulement, verifie ici) : {"user", "period"?: "1h", "24h"
    ou "7j"} -> temps de reponse de l'API, cache des calculs, machine (server_stats.report)."""
    connected_user(request, ADMIN, sensitive=True)
    period = str(request.data.get('period') or '24h')
    if period not in server_stats.PERIODS:
        raise ApiError('period : 1h, 24h ou 7j')
    return Response(server_stats.report(period))
