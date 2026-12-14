# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          print_live.py
#       -\-    _|__
#        |\___/  . \        Created on 23 Nov. 2026 at 21:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Impressions en attente en direct : WebSocket entre le poste principal et le serveur (/ws/label-prints), et entre
les autres ordinateurs qui envoient leurs etiquettes au poste et le serveur.

Le poste interroge /api/label-prints/pending/ toutes les 20 s. Des qu'il y voit une nouvelle demande, il ouvre ce
WebSocket : chaque changement de la file (nouvelle demande du web ou d'un autre ordinateur, file lancee ou annulee a
distance, impression faite) lui est signale aussitot, et il relit la file sans attendre son prochain tour. Sans nouvelle
impression pendant 15 min, le poste ferme le WebSocket et reprend l'interrogation toutes les 20 s (le delai est tenu par
le poste, voir app/src/app/label_prints.cpp). Connecte, il relit quand meme la file toutes les minutes : un signal perdu
ne bloque pas une impression lancee a distance.

Le serveur ne fait que signaler ({"type": "changed"}) : le poste relit la file par l'API habituelle, avec ses droits.
Poste principal : API locale, ou cle de front marquee poste (comme /api/label-prints/pending/).

Autre ordinateur (cle de front, sans imprimante) : il se connecte dans les memes conditions, pendant 15 min apres
chaque envoi au poste, ou des que la case « Imprimer automatiquement » de sa fenetre des files est cochee. Ses envois
partent alors deja lances (label_prints.create_labels(launch=True)) : le poste connecte les imprime aussitot, sans que
personne n'appuie. Tant qu'un autre ordinateur est connecte, /api/label-prints/pending/ le dit au poste (« live »),
qui ouvre son propre WebSocket a son prochain tour : la file reste en direct des deux cotes pendant la session.

Messages (JSON, trames texte) :
  serveur -> poste : {"type": "hello"} a la connexion (le poste relit la file : rien de rate pendant la connexion),
                     {"type": "changed"} a chaque changement de la file, {"type": "pong"}
  serveur -> autre ordinateur : les memes, hello avec {"poste": bool} (poste principal connecte en direct), et
                     {"type": "poste", "live": bool} quand le poste principal se connecte ou se deconnecte
  poste -> serveur : {"type": "ping"} toutes les 15 s (sinon le serveur ferme au bout de RECEIVE_TIMEOUT)

Les connexions vivent en memoire, dans le processus de `manage.py serve` (comme le telephone-douchette).
"""

from __future__ import annotations

import json
import logging
import threading
from typing import TYPE_CHECKING

from django.db import transaction

from .remote_scanner import WebSocketClosed

if TYPE_CHECKING:
    from .remote_scanner import WebSocket

logger = logging.getLogger(__name__)


class PrintWatchers:
    """Postes connectes en direct a la file d'impression : le poste principal, et les autres ordinateurs qui lui
    envoient leurs etiquettes."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.sockets: set[WebSocket] = set()
        self.postes: set[WebSocket] = set()  # parmi sockets : connexions du poste principal

    def run(self, websocket: WebSocket, poste: bool = True) -> None:
        """Garde la connexion d'un poste jusqu'a sa fermeture (par le poste, ou poste muet). poste : poste principal
        (sinon autre ordinateur, prevenu quand le poste principal se connecte ou se deconnecte)."""
        with self.lock:
            self.sockets.add(websocket)
            if poste:
                self.postes.add(websocket)
            poste_live = bool(self.postes)
        try:
            websocket.send_json({'type': 'hello'} if poste else {'type': 'hello', 'poste': poste_live})
            if poste:
                self.poste_changed()
            while True:
                try:
                    message = json.loads(websocket.receive())
                except ValueError:
                    continue
                if isinstance(message, dict) and message.get('type') == 'ping':
                    websocket.send_json({'type': 'pong'})
        except WebSocketClosed:
            pass
        finally:
            with self.lock:
                self.sockets.discard(websocket)
                self.postes.discard(websocket)
            if poste:
                self.poste_changed()

    def count(self) -> int:
        with self.lock:
            return len(self.sockets)

    def remote_count(self) -> int:
        """Autres ordinateurs connectes : le poste principal reste en direct tant qu'il y en a un."""
        with self.lock:
            return len(self.sockets - self.postes)

    def poste_live(self) -> bool:
        """Poste principal connecte en direct : ce qu'on lance lui arrive aussitot (bureau : « Le poste est en
        direct »)."""
        with self.lock:
            return bool(self.postes)

    def poste_changed(self) -> None:
        """Poste principal connecte ou deconnecte : les autres ordinateurs l'affichent dans leur fenetre."""
        with self.lock:
            others = list(self.sockets - self.postes)
            live = bool(self.postes)
        for websocket in others:
            websocket.send_json({'type': 'poste', 'live': live})

    def broadcast(self) -> None:
        """Signale le changement a chaque poste connecte ; une connexion morte est oubliee."""
        with self.lock:
            sockets = list(self.sockets)
        for websocket in sockets:
            if not websocket.send_json({'type': 'changed'}):
                with self.lock:
                    self.sockets.discard(websocket)
                    self.postes.discard(websocket)

    def changed(self) -> None:
        """A appeler apres tout changement de la file : signale une fois la transaction validee (le poste qui relit
        aussitot voit le changement). Jamais d'erreur pour la requete qui a fait le changement."""
        def send() -> None:
            try:
                self.broadcast()
            except Exception:  # un signal perdu est rattrape au prochain tour du poste
                logger.exception('Impressions en direct : signal non envoyé')

        if self.sockets:
            transaction.on_commit(send)


hub = PrintWatchers()
