from __future__ import annotations

from typing import TYPE_CHECKING, Any
from collections.abc import Callable

# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          middleware.py
#       -\-    _|__
#        |\___/  . \        Created on 29 Sep. 2026 at 14:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

import hmac
import ipaddress
from pathlib import Path

from django.conf import settings
from django.http import JsonResponse

from . import datacache
from .idendity import anonymized, names_cache

if TYPE_CHECKING:
    from django.core.handlers.wsgi import WSGIHandler
    from django.http.response import HttpResponseBase
    from inventory.models import FrontKey
    from django.http import HttpRequest

ROLE_ENVIRON_KEY = 'qrprotec.role'
LOCAL_TOKEN_HEADER = 'HTTP_X_QRPROTEC_TOKEN'
FRONT_KEY_HEADER = 'HTTP_X_QRPROTEC_KEY'
MAINTENANCE_MESSAGE = "Maintenance en cours, QRprotec n'est pas accessible pour le moment."


class NoIndexMiddleware:
    """Demande aux moteurs de recherche de n'indexer aucune reponse du serveur (pages, fiches, API) et de ne
    suivre aucun lien : le site sert une equipe, pas le public. Complete robots.txt pour les robots qui
    arrivent sur une URL de QR code sans passer par la racine."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponseBase]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponseBase:
        response = self.get_response(request)
        response.setdefault('X-Robots-Tag', 'noindex, nofollow')
        return response


class RoleWSGIHandler:
    """Enveloppe WSGI qui marque les requetes selon le serveur (port) qui les a recues."""

    def __init__(self, application: WSGIHandler, role: str, scheme: str | None = None) -> None:
        self.application = application
        self.role = role
        self.scheme = scheme  # 'https' quand le serveur de developpement chiffre lui-meme (serve --https)

    def __call__(self, environ: dict[str, Any], start_response: Callable[..., Any]) -> Any:
        environ[ROLE_ENVIRON_KEY] = self.role
        if self.scheme:
            environ['wsgi.url_scheme'] = self.scheme
        # requete en cours : le prechauffage du cache attend la fin (temps morts seulement, voir datacache)
        datacache.request_started()
        try:
            return self.application(environ, start_response)
        finally:
            datacache.request_finished()


def local_access_error(remote_address: str, token_header: str) -> str | None:
    """Message d'erreur si le client n'a pas acces a l'API locale (adresse ou jeton), None sinon."""
    config = settings.QRPROTEC
    allowed = config['LOCAL_API_ALLOWED_ADDRESSES']
    if '*' not in allowed and remote_address not in allowed:
        return "Adresse non autorisee sur l'API locale"
    token = config['LOCAL_API_TOKEN']
    if token and not hmac.compare_digest((token_header or '').encode(), token.encode()):
        return "Jeton de l'API locale invalide"
    return None


def trusted_proxy(address: str) -> bool:
    """Adresse d'un proxy de confiance place devant Caddy (QRPROTEC_HTTPS=proxy, QRPROTEC_PROXY_FROM) ?"""
    try:
        ip = ipaddress.ip_address(address.strip('[]'))
    except ValueError:
        return False
    return any(ip in network for network in settings.QRPROTEC['TRUSTED_PROXIES'])


def forwarded_client(forwarded_for: str) -> str:
    """Client d'apres X-Forwarded-For (pose ou complete par Caddy) : la derniere adresse qui n'est pas celle d'un
    proxy de confiance. HTTPS par Caddy : il remplace l'en-tete du client par sa seule adresse. HTTPS par un autre
    proxy : Caddy garde l'en-tete de ce proxy et y ajoute son adresse ; ce qui est plus a gauche vient du client et
    peut etre faux, d'ou la lecture de droite a gauche."""
    addresses = [address.strip() for address in forwarded_for.split(',') if address.strip()]
    for address in reversed(addresses):
        if not trusted_proxy(address):
            return address
    return addresses[0] if addresses else ''


def remote_client_address(remote_address: str, forwarded_for: str | None) -> str:
    """Adresse du front distant : l'API distante n'est joignable que via le reverse proxy (Caddy)."""
    if forwarded_for:
        return forwarded_client(forwarded_for)
    return remote_address or ''


def authenticate_front(key: str, address: str) -> tuple[FrontKey | None, str | None]:
    """(FrontKey, None) si la cle de front distant est valide, (None, message d'erreur) sinon."""
    from .models import FrontKey  # le middleware est charge avant les applications

    if not key:
        return None, "Cle API du front manquante (en-tete X-QRProtec-Key)"
    front = FrontKey.authenticate(key, address)
    if front is None:
        return None, "Cle API du front invalide ou revoquee"
    return front, None


def maintenance_refusal(front_name: str) -> str | None:
    """Message de maintenance si le site est en maintenance et que ce front distant n'y est pas admis, None sinon.

    Pendant la maintenance, Caddy ne laisse passer jusqu'a l'API distante que les requetes a cle de front, et
    seulement si `qrprotec-manage maintenance on --front NOM` a ecrit le fichier « fronts » (un nom par ligne, « * »
    pour tous) : c'est ici que les autres cles valides sont refusees. Lu a chaque requete (petit fichier)."""
    folder = Path(settings.QRPROTEC['MAINTENANCE_DIR'])
    if not (folder / 'index.html').is_file():
        return None
    try:
        lines = (folder / 'fronts').read_text(encoding='utf-8').splitlines()
    except OSError:
        lines = []
    allowed = {line.strip() for line in lines if line.strip() and not line.lstrip().startswith('#')}
    if '*' in allowed or front_name in allowed:
        return None
    return MAINTENANCE_MESSAGE


class ApiRoleMiddleware:
    """Choisit le jeu d'URLs (public ou local) et protege l'API locale.

    Une requete n'est locale que si elle a ete recue par le serveur local (voir la commande
    `manage.py serve` ou `qrprotecDB.wsgi.local_application`). L'API locale n'accepte en plus que
    les adresses de QRPROTEC['LOCAL_API_ALLOWED_ADDRESSES'] et, si configure, le jeton
    QRPROTEC['LOCAL_API_TOKEN'] dans l'en-tete X-QRProtec-Token.

    Le serveur distant (role 'remote', derriere Caddy) donne aux fronts d'autres machines le meme
    jeu d'URLs que l'API locale (sans l'admin Django), mais chaque requete doit porter une cle de front
    valide (modele FrontKey) dans l'en-tete X-QRProtec-Key.

    Sur les deux, les routes de gestion exigent en plus l'utilisateur connecte sur le poste (jeton de
    session dans l'en-tete X-QRProtec-Session, voir views.require_front) : la cle ou le localhost
    identifient la machine, le badge et le PIN la personne.
    """

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponseBase]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponseBase:
        config = settings.QRPROTEC
        role = request.META.get(ROLE_ENVIRON_KEY, config['DEFAULT_API_ROLE'])
        request.qrprotec_local = False
        if role == 'local':
            problem = local_access_error(request.META.get('REMOTE_ADDR'), request.META.get(LOCAL_TOKEN_HEADER, ''))
            if problem:
                return JsonResponse({'error': problem}, status=403)
            request.qrprotec_local = True
            request.qrprotec_poste = True
            request.urlconf = 'qrprotecDB.urls_local'
        elif role == 'remote':
            address = remote_client_address(request.META.get('REMOTE_ADDR'), request.META.get('HTTP_X_FORWARDED_FOR'))
            front, problem = authenticate_front(request.META.get(FRONT_KEY_HEADER, ''), address)
            if problem:
                return JsonResponse({'error': problem}, status=401)
            refusal = maintenance_refusal(front.name)
            if refusal:
                return JsonResponse({'error': refusal, 'maintenance': True}, status=503)
            request.qrprotec_local = True
            request.qrprotec_front = front.name
            # poste principal (kiosk sur une autre machine) : memes droits que le front de l'API locale
            request.qrprotec_poste = front.poste
            request.urlconf = 'qrprotecDB.urls_remote'
        else:
            # API publique : les noms des secouristes sont raccourcis (prenom, initiale en cas d'homonyme)
            with anonymized():
                return self.get_response(request)
        with names_cache():
            return self.get_response(request)
