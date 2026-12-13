# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/bureau_access.py
#       -\-    _|__
#        |\___/  . \        Created on 13 Dec. 2026 at 22:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Web « bureau » : droit d'acces aux ecrans du poste ouverts au web sur un ordinateur (docs/technique/web-bureau.md).
Le garde lui-meme est views.common.desk_user ; ici, la route qui dit au web s'il y a droit et pourquoi pas."""

from __future__ import annotations

from typing import TYPE_CHECKING

from rest_framework.decorators import api_view
from rest_framework.response import Response

from .common import GESTION, desk_status, handle_errors

if TYPE_CHECKING:
    from rest_framework.request import Request

__all__ = ['my_desk']


@api_view(['GET', 'POST'])
@handle_errors
def my_desk(request: Request) -> Response:
    """Droit au bureau (roles gestion et admin) de la personne connectee : toujours 200, voir common.desk_status.
    Identifiants : en-tete X-QRProtec-Session (GET) ou {"user": {"matricule", "session"}} (POST), comme desk_user."""
    return Response(desk_status(request, GESTION))
