# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          serve.py
#       -\-    _|__
#        |\___/  . \        Created on 29 Sep. 2026 at 14:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Lance l'API publique, l'API locale et l'API distante, chacune sur son port.

    python manage.py serve
    python manage.py serve --public 0.0.0.0:8000 --local 127.0.0.1:8001 --remote 127.0.0.1:8002
    python manage.py serve --https            # API publique en HTTPS (certificat de developpement)

--https chiffre l'API publique avec un certificat auto-signe genere dans database/.dev-certs/ (couvre
localhost et les hotes de ALLOWED_HOSTS, dont les hotes de debug) : suffisant pour tester la camera d'un
telephone sur le reseau local, apres avoir accepte l'avertissement du navigateur. En production, placer
un reverse proxy HTTPS (nginx, caddy) devant l'API publique. L'API locale reste en HTTP.

L'API distante sert les fronts d'autres machines : memes routes que l'API locale, mais chaque requete
doit porter une cle de front (`manage.py frontkey add NOM`, en-tete X-QRProtec-Key). Elle ecoute sur la
boucle locale et doit etre exposee par le reverse proxy HTTPS (voir packaging/files/qrprotec.caddyfile).

Cette commande gere aussi les WebSockets du telephone-douchette (/ws/scanner/..., voir
inventory/remote_scanner.py), du suivi des verifs en direct (/ws/live/..., voir inventory/live.py) et des impressions
en attente du poste (/ws/label-prints, voir inventory/print_live.py) et des listes de reassort (/ws/restock, voir
inventory/restock_notes.py) : le reverse proxy doit transmettre les en-tetes
Upgrade/Connection.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import ipaddress
import re
import shutil
import socketserver
import ssl
import subprocess
import sys
import threading
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.core.servers.basehttp import WSGIRequestHandler, WSGIServer, get_internal_wsgi_application

from inventory.middleware import (RoleWSGIHandler, authenticate_front, local_access_error, maintenance_refusal,
                                  remote_client_address)
from inventory.live import hub as live_hub
from inventory.print_live import hub as print_hub
# precompute et verif_cache : enregistrent leurs calculs aupres du prechauffage (datacache.register)
from inventory import datacache, departs, precompute, restock_notes, verif_cache  # noqa: F401
from inventory.restock_notes import hub as notes_hub
from inventory.remote_scanner import RECEIVE_TIMEOUT, WebSocket, accept_key, hub

if TYPE_CHECKING:
    from django.core.management.base import CommandParser, OutputWrapper

CERT_DIR = Path(settings.BASE_DIR) / '.dev-certs'

# Connexions simultanees par API au plus (un thread chacune) : au-dela, les nouvelles connexions attendent dans la file
# du noyau au lieu de creer des threads sans limite. Les WebSockets (douchette, suivi en direct) en occupent une chacun.
MAX_CONNECTIONS = 128
# Delai maximal d'une lecture ou d'une ecriture sur une connexion HTTP (requete qui n'arrive pas, client muet) : la
# connexion est fermee et son thread libere. Les WebSockets ont leur propre delai (RECEIVE_TIMEOUT).
CONNECTION_TIMEOUT = 30
# Parametres secrets des URLs : cle d'un lot ou d'un badge (key), cle et session du telephone-douchette (k, s), jeton
# de deblocage du PIN (t). Masques dans le journal (journalctl), qui n'a pas a contenir de quoi ouvrir un lot.
SECRET_PARAMS_RE = re.compile(r'([?&](?:key|k|s|t)=)[^&\s#"]*')


def redact_secrets(text: str | int) -> str | int:
    """Ligne de journal sans les valeurs des parametres secrets (?key=..., &k=..., ...)."""
    return SECRET_PARAMS_RE.sub(r'\1***', text) if isinstance(text, str) else text


def parse_address(value: str, default_address: str) -> tuple[str, int]:
    if ':' in value and not value.startswith('['):
        address, _, port = value.rpartition(':')
    else:
        address, port = default_address, value
    try:
        return address or default_address, int(port)
    except ValueError:
        raise CommandError(f"Adresse invalide : {value}")


def certificate_names() -> str:
    """Noms couverts par le certificat : localhost + hotes autorises (sauf jokers)."""
    names = ['localhost', '127.0.0.1', '::1']
    for host in settings.ALLOWED_HOSTS:
        host = host.strip().strip('[]')
        if host and '*' not in host and not host.startswith('.') and host not in names:
            names.append(host)
    entries = []
    for name in names:
        try:
            ipaddress.ip_address(name)
            entries.append(f'IP:{name}')
        except ValueError:
            entries.append(f'DNS:{name}')
    return ','.join(entries)


def development_certificate(stdout: OutputWrapper) -> tuple[Path, Path]:
    """Genere (ou reutilise) un certificat auto-signe couvrant les hotes courants."""
    cert, key, names_file = CERT_DIR / 'cert.pem', CERT_DIR / 'key.pem', CERT_DIR / 'names.txt'
    names = certificate_names()
    if cert.exists() and key.exists() and names_file.exists() and names_file.read_text() == names:
        return cert, key
    if not shutil.which('openssl'):
        raise CommandError("openssl est introuvable : installez-le ou fournissez --cert et --key")
    CERT_DIR.mkdir(exist_ok=True)
    subprocess.run(
        ['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825',
         '-keyout', str(key), '-out', str(cert), '-subj', '/CN=QRProtec developpement',
         '-addext', f'subjectAltName={names}'],
        check=True, capture_output=True,
    )
    key.chmod(0o600)
    names_file.write_text(names)
    stdout.write(f"Certificat de developpement genere pour : {names}")
    return cert, key


def tls_server_class(cert: Path, key: Path) -> type[WSGIServer]:
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(str(cert), str(key))

    class TLSWSGIServer(WSGIServer):
        def server_bind(self) -> None:
            super().server_bind()
            # la poignee de main TLS se fait dans le thread de la requete, pas dans la boucle d'accept
            self.socket = context.wrap_socket(self.socket, server_side=True, do_handshake_on_connect=False)

        def handle_error(self, request: Any, client_address: Any) -> None:
            # navigateur qui refuse le certificat auto-signe : pas de trace a chaque tentative
            if isinstance(sys.exc_info()[1], (ssl.SSLError, ConnectionError)):
                return
            super().handle_error(request, client_address)

    return TLSWSGIServer


class QRProtecRequestHandler(WSGIRequestHandler):
    """Requetes HTTP ordinaires, plus les WebSockets du telephone-douchette (/ws/scanner/phone et /front), du
    suivi des verifs en direct (/ws/live/scanner et /watch, authentifies par leur premier message) et des impressions
    en attente du poste principal et des ordinateurs qui lui envoient leurs etiquettes (/ws/label-prints)."""

    timeout = CONNECTION_TIMEOUT  # StreamRequestHandler.setup : delai sur chaque lecture et ecriture du socket

    def log_message(self, format: str, *args: Any) -> None:
        super().log_message(format, *(redact_secrets(arg) for arg in args))

    def handle_one_request(self) -> None:
        try:
            self.raw_requestline = self.rfile.readline(65537)
        except TimeoutError:
            # connexion gardee ouverte sans requete (keep-alive inactif, client lent ou malveillant) : on la ferme
            self.close_connection = True
            return
        if len(self.raw_requestline) > 65536:
            self.requestline = self.request_version = self.command = ''
            self.send_error(414)
            return
        if not self.parse_request():
            return
        path = urlsplit(self.path).path
        if path.startswith('/ws/') and self.headers.get('Upgrade', '').lower() == 'websocket':
            self.close_connection = True
            self.handle_websocket(path)
            return
        # meme traitement que WSGIRequestHandler.handle_one_request
        from django.core.servers.basehttp import ServerHandler
        handler = ServerHandler(self.rfile, self.wfile, self.get_stderr(), self.get_environ())
        handler.request_handler = self
        handler.run(self.server.get_app())

    def refuse(self, code: int, message: str) -> None:
        body = message.encode()
        self.send_response(code)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_websocket(self, path: str) -> None:
        role = getattr(self.server, 'qrprotec_role', 'public')
        params = {key: values[0] for key, values in parse_qs(urlsplit(self.path).query).items()}
        key = self.headers.get('Sec-WebSocket-Key', '')
        if not key:
            return self.refuse(400, 'Sec-WebSocket-Key manquant')
        session = None
        if path in ('/ws/live/scanner', '/ws/live/watch', '/ws/restock'):
            pass
        elif path == '/ws/scanner/phone':
            session = hub.check_key(params.get('s', ''), params.get('k', ''))
            if session is None:
                return self.refuse(404, 'Session inconnue ou fermee : scannez un nouveau QR code')
        elif path == '/ws/scanner/front':
            refusal = self.front_refusal(role)
            if refusal:
                return self.refuse(*refusal)
            session = hub.get(params.get('s', ''))
            if session is None:
                return self.refuse(404, 'Session inconnue ou fermee')
        elif path == '/ws/scanner/desk':
            # bureau (web sur ordinateur) : la cle remise par remote-scanner/ (garde desk_user) tient lieu de jeton
            session = hub.check_desk_key(params.get('s', ''), params.get('d', ''))
            if session is None:
                return self.refuse(404, 'Session inconnue ou fermee')
        elif path == '/ws/label-prints':
            # poste principal, ou autre ordinateur qui lui envoie ses etiquettes (cle de front)
            refusal = self.front_refusal(role)
            if refusal:
                return self.refuse(*refusal)
            main_poste = self.is_main_poste(role)
        else:
            return self.refuse(404, 'Inconnu')
        self.send_response(101, 'Switching Protocols')
        self.send_header('Upgrade', 'websocket')
        self.send_header('Connection', 'Upgrade')
        self.send_header('Sec-WebSocket-Accept', accept_key(key))
        self.end_headers()
        self.wfile.flush()
        self.connection.settimeout(RECEIVE_TIMEOUT)
        websocket = WebSocket(self.rfile, self.wfile, self.connection)
        try:
            if path == '/ws/live/scanner':
                live_hub.run_scanner(websocket)
            elif path == '/ws/live/watch':
                live_hub.run_watcher(websocket)
            elif path == '/ws/scanner/phone':
                hub.run_phone(session, websocket, self.headers.get('User-Agent', ''))
            elif path == '/ws/label-prints':
                print_hub.run(websocket, poste=main_poste)
            elif path == '/ws/restock':
                notes_hub.run(websocket)
            else:
                hub.run_front(session, websocket)
        finally:
            websocket.close()

    def is_main_poste(self, role: str) -> bool:
        """Front deja accepte par front_refusal : poste principal (API locale, ou cle marquee poste) ?"""
        if role == 'local':
            return True
        address = remote_client_address(self.client_address[0], self.headers.get('X-Forwarded-For', ''))
        front, _ = authenticate_front(self.headers.get('X-QRProtec-Key', ''), address)
        return front is not None and front.poste

    def front_refusal(self, role: str) -> tuple[int, str] | None:
        """WebSocket d'un front : API locale (jeton du poste), ou API distante avec une cle de front valide. None si
        accepte, sinon (code HTTP, message)."""
        if role == 'local':
            problem = local_access_error(self.client_address[0], self.headers.get('X-QRProtec-Token', ''))
            return (403, problem) if problem else None
        if role != 'remote':
            return 404, 'Inconnu'
        address = remote_client_address(self.client_address[0], self.headers.get('X-Forwarded-For', ''))
        front, problem = authenticate_front(self.headers.get('X-QRProtec-Key', ''), address)
        if problem or front is None:
            return 401, problem or 'Clé de front invalide'
        refusal = maintenance_refusal(front.name)
        if refusal:
            return 503, refusal
        return None


class BoundedThreadingMixIn(socketserver.ThreadingMixIn):
    """Un thread par connexion, comme ThreadingMixIn, mais au plus MAX_CONNECTIONS a la fois."""

    connection_slots: threading.BoundedSemaphore

    def process_request(self, request: Any, client_address: Any) -> None:
        self.connection_slots.acquire()
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connection_slots.release()
            raise

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connection_slots.release()


def run_server(address: str, port: int, handler: RoleWSGIHandler, server_cls: type[WSGIServer], role: str) -> None:
    httpd_cls = type('QRProtecServer', (BoundedThreadingMixIn, server_cls), {})
    httpd = httpd_cls((address, port), QRProtecRequestHandler, ipv6=':' in address)
    httpd.connection_slots = threading.BoundedSemaphore(MAX_CONNECTIONS)
    httpd.daemon_threads = True
    httpd.qrprotec_role = role
    httpd.set_app(handler)
    httpd.serve_forever()


class Command(BaseCommand):
    help = "Lance l'API publique, l'API locale et l'API distante (ports distincts)."

    def add_arguments(self, parser: CommandParser) -> None:
        config = settings.QRPROTEC
        parser.add_argument('--public', default=f"{config['PUBLIC_API_ADDRESS']}:{config['PUBLIC_API_PORT']}")
        parser.add_argument('--local', default=f"{config['LOCAL_API_ADDRESS']}:{config['LOCAL_API_PORT']}")
        parser.add_argument('--remote', default=f"{config['REMOTE_API_ADDRESS']}:{config['REMOTE_API_PORT']}",
                            help="API distante des fronts d'autres machines (cle X-QRProtec-Key obligatoire)")
        parser.add_argument('--no-public', action='store_true', help="Ne lance pas l'API publique")
        parser.add_argument('--no-remote', action='store_true', help="Ne lance pas l'API distante")
        parser.add_argument('--https', action='store_true',
                            help="API publique en HTTPS (certificat auto-signe genere si --cert/--key absents)")
        parser.add_argument('--cert', help="Certificat PEM a utiliser avec --https")
        parser.add_argument('--key', help="Cle privee PEM a utiliser avec --https")

    def handle(self, *args: Any, **options: Any) -> None:
        application = get_internal_wsgi_application()
        public_server_cls = WSGIServer
        scheme = 'http'
        if options['https'] or options['cert']:
            if bool(options['cert']) != bool(options['key']):
                raise CommandError("--cert et --key vont ensemble")
            if options['cert']:
                cert, key = Path(options['cert']), Path(options['key'])
            else:
                cert, key = development_certificate(self.stdout)
            public_server_cls = tls_server_class(cert, key)
            scheme = 'https'

        servers = [('local', parse_address(options['local'], '127.0.0.1'), WSGIServer, 'http')]
        if not options['no_public']:
            servers.append(('public', parse_address(options['public'], '0.0.0.0'), public_server_cls, scheme))
        if not options['no_remote']:
            servers.append(('remote', parse_address(options['remote'], '127.0.0.1'), WSGIServer, 'http'))
        threads = []
        hub.enabled = True  # le telephone-douchette (WebSockets) fonctionne avec cette commande
        for role, (address, port), server_cls, url_scheme in servers:
            self.stdout.write(f"API {role} : {url_scheme}://{address}:{port}/api/")
            handler = RoleWSGIHandler(application, role, 'https' if url_scheme == 'https' else None)
            thread = threading.Thread(
                target=run_server, args=(address, port, handler, server_cls, role), daemon=True,
            )
            thread.start()
            threads.append(thread)
        # ordre du materiel le plus utilise de chaque lot (« Noter le réassort ») : au demarrage puis chaque jour
        threading.Thread(target=restock_notes.usage_loop, daemon=True, name='restock-usage').start()
        # departs en poste partis et pas clos depuis 24 h : une notification au TECH (departs.check_late)
        departs.start_late_loop()
        # calculs lourds (etat des lots, fiches des lots parents, taches, previsions, tableau de bord, prechargement
        # hors connexion) refaits pendant les temps morts
        datacache.start_warm_loop()
        if scheme == 'https':
            self.stdout.write("Certificat auto-signe : acceptez l'avertissement du navigateur a la premiere visite.")
        try:
            for thread in threads:
                thread.join()
        except KeyboardInterrupt:
            self.stdout.write("Arret.")
