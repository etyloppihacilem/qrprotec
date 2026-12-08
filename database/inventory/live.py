# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          live.py
#       -\-    _|__
#        |\___/  . \        Created on 11 Oct. 2026 at 10:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Suivi des vérifs en direct, et vérifs à plusieurs : relais WebSocket entre les telephones qui scannent et ceux qui
suivent.

    telephone qui verifie --(wss /ws/live/scanner)--> serveur --(wss /ws/live/watch)--> chef de poste

Chaque page de scan publie l'etat de sa verif en cours (lot, items scannes, reste a scanner) ; le serveur le
garde en memoire et le diffuse aux pages de suivi, qui exigent un badge valide. Une verif validee reste
affichee quelques minutes comme terminee ; les verifs passees viennent de la base (POST /api/verifs/recent/).
Les sessions vivent en memoire, dans le processus de `manage.py serve` (comme le telephone-douchette).

Vérif à plusieurs : une session (une verif) a un ou plusieurs participants, chacun sur son telephone. On rejoint une
verif en cours depuis la page de suivi (badge exige). Une verif qui commence sur un lot global ou une autre est deja en
cours (meme lot, ou un autre de ses sous-lots) la rejoint automatiquement : les deux verifs sont fusionnees en une
verif commune de tous leurs lots (hello "merged"), sauf pour qui a quitte la verif commune (hello "solo"). Les scans de chacun sont partages avec les autres, qui voient les memes attendus. Chacun valide sa partie ;
le dernier participant connecte qui valide envoie la verif (POST /api/verifs/ avec "live") : tous les participants
sont enregistres sur la verif et le compte rendu est envoye a tous. Les cles des lots (etiquettes privees) restent
sur le serveur : celui qui a rejoint la verif n'en a pas besoin pour l'envoyer.

Vérif en cascade (lot global avec des sous-lots, ex : VPS > armoires > sacs) : la vérif est celle du lot global, chacun
entre dans un sous-lot et le valide a part (POST /api/verifs/ avec "step"). La vérif commune continue : le lot valide
est note pour tous ("done" de "team"), les scans envoyes sont retires, et chacun quitte la vérif quand il a fini
("leave"). Le dernier participant connecte qui part termine la vérif en direct (affichee « Terminee » avec les lots
valides). Rien n'est enregistre par le serveur pour une vérif en cascade abandonnee : ce qui est valide l'est deja.

Messages (JSON, trames texte) :
  scanner -> serveur : {"type": "hello", "id", "pid", "token", "join": id de la verif a rejoindre (facultatif),
                        "solo": bool (nouvelle verif a ne pas fusionner),
                        "user": {...} | "name": "..."},
                       {"type": "state", "lot": {"id", "name"}, "root": id du lot global, "lots": [...],
                        "scanned": [...], "count": n, "remaining": n, "entries": [scans partages],
                        "keys": [{"id", "key"}], "labels": [ids des lots dont l'etiquette a ete scannee],
                        "cascade": bool, "level": {"id", "name"} (lot ou l'on se trouve)},
                       {"type": "validate", "partial": bool}, {"type": "unvalidate"}, {"type": "leave"},
                       {"type": "restock", "check": type | "later": lot id, "on": bool | "reset": true},
                       {"type": "done", "complete": bool, "partial": bool, "present": n},
                       {"type": "identity", ...}, {"type": "cancel"}, {"type": "ping"}
  serveur -> scanner : {"type": "hello", "id", "pid", "token", "merged": bool, "who"}, {"type": "error", "message"},
                       {"type": "team", "participants": [...], "lots": [...], "keyed": [...], "labeled": [...],
                        "entries": [...],
                        "nearby": [...], "done": {lot id: {"at", "by", "complete", "sealed"}},
                        "restock": {"checked": {type: qui}, "later": [lot ids]}},
                       {"type": "validate", "submit": bool, "waiting": [noms]}, {"type": "submit", "partial": bool},
                       {"type": "report", "report": {...}},
                       {"type": "step", "by", "lots": [...], "items": [...]} (vérif en cascade : lot valide)
  suivi -> serveur   : {"type": "hello", "user": {"matricule", "key"}}, {"type": "ping"}
  serveur -> suivi   : {"type": "snapshot", "sessions": [...]}, {"type": "update", "session": {...}},
                       {"type": "remove", "id": "..."}, {"type": "error", "message": "..."}
"""

from __future__ import annotations

import hmac
import json
import logging
import secrets
import threading
import time
from typing import TYPE_CHECKING, Any

from django.db import close_old_connections
from django.utils import timezone

from .remote_scanner import ALPHABET, WebSocketClosed

if TYPE_CHECKING:
    from inventory.remote_scanner import WebSocket
    from datetime import datetime

logger = logging.getLogger(__name__)

MAX_SESSIONS = 200          # verifs suivies en meme temps (au-dela, les nouvelles ne sont pas publiees)
MAX_PARTICIPANTS = 8        # personnes sur une meme verif
GUEST_IDENTITY = 'D:Invité'  # idendity.guest_identity() : participant sans compte ni prenom
MAX_SCANNED = 150           # derniers scans gardes par verif (affichage du suivi)
MAX_ENTRIES = 300           # scans partages par participant
MAX_LOTS = 20               # lots d'une verif groupee
LOST_KEEP = 15 * 60         # verif dont les telephones sont deconnectes : gardee (rechargement de la page), puis
                            # abandonnee, ou enregistree par le serveur si elle est complete ou si quelqu'un a valide
EMPTY_KEEP = 2 * 60          # verif sans telephone connecte ou rien n'a ete scanne ni valide : fermee bien plus vite
                            # (le temps d'un rechargement de la page ou d'un ecran mis en veille)
DONE_KEEP = 10 * 60         # verif terminee : encore affichee comme terminee
GRACE = 20                  # participant deconnecte depuis GRACE s : il ne retient plus l'envoi de la verif commune
REAPER_PERIOD = 10.0


def _text(value: str | None, size: int) -> str:
    return str(value or '')[:size]


def _verif_ids(values: list[int]) -> list[int]:
    """Verifs enregistrees d'une session terminee (compte rendu ouvert depuis le suivi) : ids distincts, dans
    l'ordre, une par etape d'une vérif en cascade."""
    ids = []
    for value in values:
        if isinstance(value, int) and not isinstance(value, bool) and value > 0 and value not in ids:
            ids.append(value)
    return ids[:100]


def _number(value: str | int) -> int:
    try:
        return max(0, min(100000, int(value)))
    except (TypeError, ValueError):
        return 0


def _token(size: int) -> str:
    return ''.join(secrets.choice(ALPHABET) for _ in range(size))


def public_name(identity: str) -> str:
    """Nom affiche dans le suivi (identite stockee M:matricule ou D:nom), anonymise comme sur l'API publique."""
    from .idendity import anonymized, identity_name
    try:
        with anonymized():
            return identity_name(identity)
    finally:
        close_old_connections()


def badge_identity(credentials: Any) -> str | None:
    """Identite stockee d'un badge valide ({"matricule", "key"}, ou "session" apres une connexion par nom et PIN),
    None sinon. Acces base : appele hors verrou."""
    from .idendity import SOURCE_VERIFIED
    from .sessions import credentials_user
    if not isinstance(credentials, dict):
        return None
    try:
        user = credentials_user(credentials)
        if user is None:
            return None
        return f'{SOURCE_VERIFIED}:{user.matricule}'
    finally:
        close_old_connections()


def is_gestion(credentials: dict[str, str]) -> bool:
    """Badge (ou jeton de connexion) valide d'un utilisateur actif des roles gestion ou admin. Acces base : appele hors
    verrou."""
    from .models import Role
    from .sessions import credentials_user
    if not isinstance(credentials, dict):
        return False
    try:
        user = credentials_user(credentials)
        return bool(user and user.active and user.role in (Role.GESTION, Role.ADMIN))
    finally:
        close_old_connections()


def scanner_identity(message: dict[str, str]) -> tuple[str, str, bool]:
    """(identite stockee, nom affiche, badge verifie) d'une page de scan : badge verifie, sinon nom declare (marque
    comme tel), sinon personne."""
    from .idendity import SOURCE_DECLARED
    identity = badge_identity(message.get('user'))
    if identity:
        return identity, public_name(identity), True
    name = _text(message.get('name'), 30).strip()
    if message.get('guest'):  # invite d'une vérif à plusieurs, sans compte : prenom facultatif
        from .idendity import guest_identity
        identity = guest_identity(name)
        return identity, public_name(identity), False
    if name:
        identity = f'{SOURCE_DECLARED}:{name}'
        return identity, public_name(identity), False
    return '', '', False


def clean_state(message: dict[str, Any]) -> dict[str, Any] | None:
    """Etat publie par une page de scan, borne et nettoye (rien n'est cru : c'est de l'affichage)."""
    lot = message.get('lot')
    if not isinstance(lot, dict) or not lot.get('id'):
        return None
    scanned = []
    for entry in (message.get('scanned') if isinstance(message.get('scanned'), list) else [])[-MAX_SCANNED:]:
        if isinstance(entry, dict):
            scanned.append({'name': _text(entry.get('name'), 64), 'expired': bool(entry.get('expired')),
                            'error': bool(entry.get('error')), 'extra': bool(entry.get('extra')),
                            # perime que la verif retire du lot, a jeter : pas de rouge dans le suivi
                            'discard': bool(entry.get('discard'))})
    lots = message.get('lots') if isinstance(message.get('lots'), list) else []
    level = message.get('level') if isinstance(message.get('level'), dict) else {}
    return {
        'lot': {'id': _text(lot.get('id'), 16), 'name': _text(lot.get('name'), 64)},
        # vérif en cascade : lot ou se trouve le participant (sous-lot du lot global en cours de verif)
        'cascade': bool(message.get('cascade')),
        'level': {'id': _text(level.get('id'), 16), 'name': _text(level.get('name'), 64)} if level.get('id') else None,
        'root': _text(message.get('root') or lot.get('id'), 16),
        'lots': [_text(name, 64) for name in lots[:MAX_LOTS]],
        'scanned': scanned,
        'count': _number(message.get('count')),
        'remaining': _number(message.get('remaining')),
        'optional': bool(message.get('optional')),  # du materiel facultatif dans la vérif
        # ecran de scan ouvert pour « Faire le réassort » (restock_notes) : pas une vérif du lot
        'restock': bool(message.get('restock')),
    }


def clean_entries(value: Any) -> list[dict[str, Any]]:
    """Scans d'un participant, partages avec les autres participants (attendus et liste des scans chez eux). Ce ne
    sont que des iids : la verif envoyee est controlee par le serveur comme toute autre verif."""
    entries = []
    for entry in (value if isinstance(value, list) else [])[:MAX_ENTRIES]:
        # 'seal' : etiquette du scelle d'un lot (iid : id du lot, key : code du scelle), scelle intact ; 'check' : item
        # sans etiquette coche a la main (iid : id du lot, info.type : son type d'item)
        if not isinstance(entry, dict) or entry.get('kind') not in ('item', 'pack', 'seal', 'check'):
            continue
        info = entry.get('info') if isinstance(entry.get('info'), dict) else None
        items = entry.get('items') if isinstance(entry.get('items'), list) else []
        entries.append({
            'code': _text(entry.get('code'), 200),
            'kind': entry['kind'],
            'iid': _text(entry.get('iid'), 32),
            'expired': bool(entry.get('expired')),
            'error': _text(entry.get('error'), 64),
            'items': [_text(iid, 32) for iid in items[:500]],
            'place': _text(entry.get('place'), 16),  # lot de la derniere etiquette scannee avant (assign_items)
            'key': _text(entry.get('key'), 32) if entry['kind'] == 'seal' else '',
            # bouteille (gauges.py) : pression relevee sur la jauge (bar), None : pas de releve
            'gauge': _number(entry.get('gauge')) if entry['kind'] == 'item' and entry.get('gauge') is not None else None,
            'info': None if info is None else {
                'type': _text(info.get('type'), 16), 'type_name': _text(info.get('type_name'), 64),
                'peremption': _text(info.get('peremption'), 32) or None, 'count': _number(info.get('count')),
                **{flag: bool(info.get(flag)) for flag in ('revision_late', 'outdated', 'unusable', 'disabled',
                                                           'counted')},
            },
        })
    return entries


def gauge_entries(entries: list[dict[str, Any]]) -> dict[str, int]:
    """{iid: bar} des bouteilles relevees (scans 'item' avec gauge) : les "gauges" d'une verif (gauges.py). Une
    pression relevee hors connexion n'est arrivee au serveur qu'avec les scans partages."""
    return {entry['iid']: entry['gauge'] for entry in entries
            if entry['kind'] == 'item' and entry.get('gauge') is not None and not entry['error']}


def checked_entries(entries: list[dict[str, Any]]) -> dict[Any, Any]:
    """{lot id: [types]} des items sans etiquette coches (scans 'check') : le "checked" d'une verif."""
    checked: dict[str, list[str]] = {}
    for entry in entries:
        if entry['kind'] == 'check' and entry['info'] and entry['info']['type']:
            checked.setdefault(entry['iid'], [])
            if entry['info']['type'] not in checked[entry['iid']]:
                checked[entry['iid']].append(entry['info']['type'])
    return checked


def counted_entries(entries: list[dict[str, Any]]) -> dict[str, dict[str, int]]:
    """{lot id: {type: nombre}} des items comptes (scans 'check' avec info.counted, info.count : le compte) : les
    "counts" d'une verif (counted.py)."""
    counts: dict[str, dict[str, int]] = {}
    for entry in entries:
        info = entry['info']
        if entry['kind'] == 'check' and info and info['type'] and info.get('counted'):
            counts.setdefault(entry['iid'], {})[info['type']] = info['count']
    return counts


def clean_labels(value: Any) -> list[str]:
    """Lots dont l'etiquette (publique ou cle) a ete scannee pendant la verif : la verif est bien celle de ces lots."""
    return [_text(lot_id, 16) for lot_id in (value if isinstance(value, list) else [])[:MAX_LOTS] if lot_id]


def clean_keys(value: Any) -> list[tuple[str, str]]:
    """Lots de la verif et leurs cles ([{"id", "key"}]) : gardes sur le serveur, jamais renvoyes."""
    result = []
    for entry in (value if isinstance(value, list) else [])[:MAX_LOTS]:
        if isinstance(entry, dict) and entry.get('id'):
            result.append((_text(entry.get('id'), 16), _text(entry.get('key'), 64)))
    return result


MAX_RESTOCK = 100  # cases de la liste de reassort d'une verif


def set_restock(session: LiveSession, message: dict[str, Any], who: str) -> None:
    """Liste de reassort partagee : {"check": type, "on"} coche ou decoche un type, {"later": lot, "on"} met un lot
    au reassort de fin de vérif en cascade (ou l'en retire), {"reset": true} vide la liste (reassort valide)."""
    if message.get('reset'):
        session.restock_checked.clear()
        session.restock_later.clear()
    type_id = _text(message.get('check'), 16)
    if type_id:
        if not message.get('on'):
            session.restock_checked.pop(type_id, None)
        elif len(session.restock_checked) < MAX_RESTOCK:
            session.restock_checked[type_id] = who or 'Invité'
    lot_id = _text(message.get('later'), 16)
    if lot_id:
        if not message.get('on'):
            session.restock_later = [lot for lot in session.restock_later if lot != lot_id]
        elif lot_id not in session.restock_later and len(session.restock_later) < MAX_LOTS:
            session.restock_later.append(lot_id)
    session.updated = timezone.now()


class Participant:
    def __init__(self, identity: str = '', who: str = '', verified: bool = False) -> None:
        self.id = _token(12)
        self.token = _token(24)
        self.identity = identity   # identite stockee (M:matricule ou D:nom), enregistree sur la verif
        self.who = who
        self.verified = verified
        self.socket: WebSocket | None = None
        self.lost = time.monotonic()
        self.state: dict[str, Any] | None = None  # dernier etat publie (None : rien a montrer)
        self.updated: datetime | None = None
        self.entries: list[dict[str, Any]] = []
        self.validated = False     # a valide sa partie de la verif
        self.partial = False

    def public(self) -> dict[str, Any]:
        return {'who': self.who, 'verified': self.verified, 'connected': self.socket is not None,
                'validated': self.validated, 'level': (self.state or {}).get('level')}


class LiveSession:
    def __init__(self) -> None:
        self.id = _token(12)
        self.participants: dict[str, Participant] = {}     # id -> Participant, dans l'ordre d'arrivee
        self.lots: dict[str, str] = {}             # id -> cle (vide si inconnue), dans l'ordre d'ajout
        self.labels: set[str] = set()        # lots dont l'etiquette (publique ou cle) a ete scannee par un participant
        self.started = timezone.now()
        self.updated = self.started
        self.done: dict[str, Any] | None = None  # {"complete", "partial", "present", "at"} une fois validee
        self.submitting: str | None = None       # participant qui envoie la verif commune
        self.saving = False        # verif sans participant en cours d'enregistrement par le serveur
        self.solo = False          # « Quitter » la verif commune : pas de fusion automatique
        self.finished = 0          # fin de la verif (time.monotonic), pour DONE_KEEP
        self.steps: dict[str, dict[str, Any]] = {}  # vérif en cascade : lot id -> {"at", "by", "complete", "sealed"}, lots deja valides
        # « vérif complète » activee par la gestion ou un admin (scanner ou suivi) : items et sous-lots facultatifs
        # obligatoires pour tous les participants (services.perform_verif strict)
        self.full = False
        self.full_by = ''
        # ecran de reassort du web : cases cochees de la liste de reassort (type d'item -> qui l'a coche) et lots dont
        # le reassort est fait a la fin de la vérif en cascade (ids, dans l'ordre), partages entre les participants
        self.restock_checked: dict[str, str] = {}
        self.restock_later: list[str] = []

    @property
    def state(self) -> dict[str, Any] | None:
        """Dernier etat publie par un participant (chacun publie toute la verif, scans des autres compris)."""
        published = [p for p in self.participants.values() if p.state]
        return max(published, key=lambda p: p.updated).state if published else None

    @property
    def connected(self) -> bool:
        return any(p.socket is not None for p in self.participants.values())

    @property
    def lost(self) -> float:
        return max((p.lost for p in self.participants.values()), default=0)

    def people(self, me: Participant | None = None) -> list[dict[str, Any]]:
        """Participants tels qu'affiches : une personne une seule fois, meme connectee sur plusieurs telephones ou
        onglets (meme identite). Connectee si l'un l'est, a valide si tous l'ont fait, niveau du plus recent."""
        groups: dict[str, list[Participant]] = {}
        for p in self.participants.values():
            # deux invites sans prenom sont deux personnes
            groups.setdefault(p.identity if p.identity and p.identity != GUEST_IDENTITY else p.id, []).append(p)
        rows = []
        for group in groups.values():
            latest = max(group, key=lambda p: (p.socket is not None, p.updated.timestamp() if p.updated else 0))
            row = dict(latest.public(), connected=any(p.socket is not None for p in group),
                       validated=all(p.validated for p in group))
            if me is not None:
                row['me'] = me in group
            rows.append(row)
        return rows

    @property
    def who(self) -> str:
        return ', '.join(row['who'] or 'Non connecté' for row in self.people())

    def public(self) -> dict[str, Any]:
        state = self.state or {}
        participants = list(self.participants.values())
        return {
            'id': self.id,
            'who': self.who,
            'verified': bool(participants) and all(p.verified for p in participants),
            'participants': self.people(),
            'started': self.started.isoformat(timespec='seconds'),
            'updated': self.updated.isoformat(timespec='seconds'),
            'connected': self.connected,
            'lot': state.get('lot'),
            'lots': state.get('lots', []),
            'scanned': state.get('scanned', []),
            'count': state.get('count', 0),
            'remaining': state.get('remaining', 0),
            'cascade': bool(state.get('cascade')),  # count/remaining : avancement de tout le lot, sous-lots compris
            'done': self.done,
            'full': self.full,
            'full_by': self.full_by,
            # la vérif contient du facultatif (publie par les pages de scan) : bouton « Rendre la vérif complète »
            'optional': bool(state.get('optional')),
        }


class LiveHub:
    """Verifs en cours et pages de suivi, en memoire, partagees par les serveurs du meme processus."""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.sessions: dict[str, LiveSession] = {}
        self.watchers: set[WebSocket] = set()
        self._reaper: threading.Thread | None = None

    # -- diffusion -----------------------------------------------------------------------------------------------------

    def visible(self) -> list[dict[str, Any]]:
        with self.lock:
            return [session.public() for session in self.sessions.values() if session.state or session.done]

    def broadcast(self, message: dict[str, Any]) -> None:
        with self.lock:
            watchers = list(self.watchers)
        for websocket in watchers:
            websocket.send_json(message)
        # vérifs en cours, pour les ecrans des lots (« Vérif en cours », plus de reassort pendant ce temps)
        from .restock_notes import hub as notes_hub
        notes_hub.live_changed(self.verifying())

    def verifying(self) -> list[dict[str, Any]]:
        """Vérifs en cours (pas terminees, pas un reassort) : [{"lots": [lot de depart, lots dont la cle est connue],
        "who"}]. Un lot est en vérif si lui ou un lot qui le contient y figure."""
        rows = []
        with self.lock:
            for session in self.sessions.values():
                state = session.state
                if session.done or not state or state.get('restock'):
                    continue
                lots = list(dict.fromkeys([state['lot']['id'], *session.lots]))
                rows.append({'lots': lots, 'who': session.who})
        return sorted(rows, key=lambda row: row['lots'])

    def _nearby(self, session: LiveSession) -> list[Any]:
        """Autres verifs en cours sur le meme lot global, pas fusionnees (quelqu'un a quitte la verif commune pour
        continuer seul, ou trop de participants) : affichees au scanner, sans bouton pour les rejoindre, la verif d'un
        lot deja en cours se rejoint d'office (_merge). Une verif abandonnee sans rien dedans n'est pas citee."""
        state = session.state
        if not state or session.done or state.get('restock'):
            return []
        return [{'id': other.id, 'who': other.who, 'lot': other.state['lot']} for other in self.sessions.values()
                if other is not session and not other.done and other.state and other.state['root'] == state['root']
                and not other.state.get('restock') and not self._abandoned(other)]

    def _team(self, session: LiveSession, me: Participant) -> dict[str, Any]:
        return {
            'type': 'team',
            'id': session.id,
            'participants': session.people(me),
            'lots': list(session.lots),
            'keyed': [lot for lot, key in session.lots.items() if key],
            'labeled': sorted(session.labels),
            'entries': [dict(entry, who=p.who) for p in session.participants.values() if p is not me
                        for entry in p.entries],
            'nearby': self._nearby(session),
            'done': session.steps,
            'full': session.full,
            'full_by': session.full_by,
            'restock': {'checked': dict(session.restock_checked), 'later': list(session.restock_later)},
        }

    def _changed(self, session: LiveSession) -> None:
        """Une verif a change : pages de suivi, participants, et participants des verifs du meme lot global."""
        self._name_done(session)
        with self.lock:
            alive = self.sessions.get(session.id) is session
            root = (session.state or {}).get('root')
            related = [session] + [other for other in self.sessions.values() if other is not session and root
                                   and (other.state or {}).get('root') == root]
            messages = [(p.socket, self._team(s, p)) for s in related if self.sessions.get(s.id) is s
                        for p in s.participants.values() if p.socket is not None]
            public = session.public() if alive and (session.state or session.done) else None
        for websocket, message in messages:
            websocket.send_json(message)
        if public:
            self.broadcast({'type': 'update', 'session': public})
        else:
            self.broadcast({'type': 'remove', 'id': session.id})

    def remove(self, session_id: str) -> bool:
        with self.lock:
            session = self.sessions.pop(session_id, None)
        if session is not None:
            self.broadcast({'type': 'remove', 'id': session_id})
        return session is not None

    def leave_cascade(self, session: LiveSession, participant: Participant) -> None:
        """Vérif en cascade terminee par un participant. S'il reste d'autres participants connectes, la vérif commune
        continue sans lui ; sinon elle est terminee : affichee comme validee (lots valides) dans le suivi, ou retiree si
        rien n'a ete valide. Les participants deconnectes ne la retiennent pas : tout ce qui est valide est enregistre."""
        with self.lock:
            if session.done or self.sessions.get(session.id) is not session:
                return
            participant.socket = None
            participant.lost = time.monotonic()
            if any(p is not participant and p.socket is not None for p in session.participants.values()):
                self._leave(session, participant)
            elif session.steps:
                self._close_cascade(session)
            else:
                self.sessions.pop(session.id, None)
        self._changed(session)

    @staticmethod
    def _name_done(session: LiveSession) -> None:
        """Verif terminee : les lots qui la nomment sur sa carte (services.VerifTitles, comme « Vérifs récentes ») et,
        pour une cascade, le nombre de lots valides sans les cadres (le Stock dont on n'a fait qu'un rangement)."""
        done = session.done
        if not done or 'names' in done or not done.get('verifs'):
            return
        from . import services  # import tardif : live est charge par les vues
        try:
            names, counted = services.VerifTitles().for_verifs(done['verifs'])
        except Exception:  # le suivi ne doit pas tomber pour un titre
            logger.exception('Suivi : noms de la vérif terminée')
            return
        finally:  # thread de la WebSocket, hors requete : connexion fermee comme pour badge_identity
            close_old_connections()
        if done.get('lots') is not None and counted:
            done['lots'] = counted
        done['names'] = [name['name'] for name in names]

    @staticmethod
    def _close_cascade(session: LiveSession) -> None:
        """Vérif en cascade terminee (sous verrou) : resume des lots valides, gardee DONE_KEEP dans le suivi."""
        steps = list(session.steps.values())
        incomplete = sum(1 for step in steps if not step['complete'] and not step['sealed'])
        session.done = {'complete': not incomplete, 'partial': False, 'present': 0, 'lots': len(steps),
                        'incomplete': incomplete, 'verifs': _verif_ids(step.get('verif') for step in steps), 'at': timezone.now().isoformat(timespec='seconds')}
        session.updated = timezone.now()
        session.submitting = None
        session.finished = time.monotonic()

    def _leave(self, session: LiveSession, participant: Participant) -> None:
        """Retire un participant (il rejoint une autre verif) ; une verif sans participant disparait."""
        session.participants.pop(participant.id, None)
        if session.submitting == participant.id:
            session.submitting = None
        if not session.participants:
            self.sessions.pop(session.id, None)

    # -- ramasseur -----------------------------------------------------------------------------------------------------

    def reap(self, now: float | None = None) -> list[str]:
        """Retire les verifs terminees depuis DONE_KEEP et celles dont les telephones ont disparu depuis LOST_KEEP
        (abandonnees), sauf celles qui sont completes ou qu'un participant a validees : le serveur les enregistre.
        Verif a plusieurs dont tous les participants encore connectes ont valide (les autres sont partis) : un de
        ceux qui ont valide est charge de l'envoyer."""
        now = time.monotonic() if now is None else now
        expired = []
        submits = []
        unattended = []
        closed = []
        pruned: list[LiveSession] = []
        with self.lock:
            for session in self.sessions.values():
                if not session.connected:
                    keep = DONE_KEEP if session.done else EMPTY_KEEP if self._abandoned(session) else LOST_KEEP
                    if session.saving or now - max(session.lost, session.finished) <= keep:
                        continue
                    if not session.done and session.steps and (session.state or {}).get('cascade'):
                        self._close_cascade(session)  # vérif en cascade abandonnee : les lots valides sont enregistres
                        closed.append(session)
                    elif not session.done and not session.saving and self._worth_saving(session):
                        session.saving = True
                        unattended.append(session)
                    else:
                        expired.append(session.id)
                    continue
                if self._prune(session, now):
                    pruned.append(session)
                participant = self._submitter(session, now)
                if participant is not None:
                    session.submitting = participant.id
                    submits.append((participant.socket, {'type': 'submit', 'partial': participant.partial}))
        for session_id in expired:
            self.remove(session_id)
        for session in pruned + closed:
            self._changed(session)
        for session in unattended:
            if not self.save_unattended(session):
                self.remove(session.id)
        for websocket, message in submits:
            websocket.send_json(message)
        return expired

    @staticmethod
    def _worth_saving(session: LiveSession) -> bool:
        """Verif sans participant a enregistrer plutot qu'a abandonner : quelqu'un a valide sa partie, ou tout
        ce qui etait attendu a ete scanne."""
        state = session.state or {}
        if state.get('cascade'):
            return False  # vérif en cascade : chaque lot a ete enregistre a sa validation, le reste n'est pas fini
        complete = bool(state.get('count')) and not state.get('remaining')
        return any(p.validated for p in session.participants.values()) or complete

    def save_unattended(self, session: LiveSession) -> bool:
        """Enregistre la verif commune comme si son dernier participant l'avait envoyee : scans de tous, cles des lots
        gardees par le serveur, au nom de celui qui a valide (sinon du premier participant). False si impossible."""
        from . import services, undo
        from .debug_codes import debug_marked
        from .views import ApiError, is_verified, require_label, sealed_targets, verif_lots
        with self.lock:
            participants = list(session.participants.values())
            entries = [entry for p in participants for entry in p.entries if not entry['error']]
            lots = [{'id': lot_id, 'key': key} for lot_id, key in session.lots.items()]
            labels = set(session.labels)
            validated = [p for p in participants if p.validated]
            partial = any(p.partial for p in validated)
            guest = GUEST_IDENTITY if len(participants) > 1 else ''  # seul et sans compte : rien a enregistrer
            identities = [p.identity or guest for p in validated + participants if p.validated or p.entries]
            identities = [value for value in identities if value]
        # vérif à plusieurs : enregistree au nom d'un secouriste connecte (au moins un est exige), invites ensuite
        identities = sorted(dict.fromkeys(identities), key=lambda value: not value.startswith('M:'))
        if len(participants) > 1 and not any(value.startswith('M:') for value in identities):
            identities = []
        iids = [entry['iid'] for entry in entries if entry['kind'] == 'item']
        iids += [iid for entry in entries if entry['kind'] == 'pack' for iid in entry['items']]
        places = {iid: entry['place'] for entry in entries if entry['place']
                  for iid in ([entry['iid']] if entry['kind'] == 'item' else entry['items'])}
        sealed = [{'id': entry['iid'], 'code': entry['key']} for entry in entries if entry['kind'] == 'seal']
        checked = checked_entries(entries)
        item_counts = counted_entries(entries)
        if not identities or not lots or not (iids or sealed or checked):
            return False
        try:
            targets = verif_lots(lots, False, verified=is_verified(identities[0]))
            sealed_lots = sealed_targets({'sealed': sealed}, targets)
            require_label(targets, {}, sealed=sealed_lots, extra=labels, iids=iids)
            with undo.capture():  # verif annulable depuis le journal, comme une verif envoyee par une requete
                report = services.perform_verif(targets, iids, identities[0], partial, identities[1:], places,
                                                sealed_lots, strict=session.full, checked=checked,
                                                item_counts=item_counts, labels=list(labels),
                                                debug_scan=any(debug_marked(entry['code']) for entry in entries),
                                                gauge_levels=gauge_entries(entries))
        except Exception as exc:  # cle expiree, etiquette d'aucun lot scannee, lot archive... : la verif est abandonnee
            if isinstance(exc, (ApiError, ValueError)):
                logger.warning('Verif commune %s abandonnee : %s', session.id, getattr(exc, 'message', exc))
            else:
                logger.exception('Verif commune %s : erreur a l\'enregistrement', session.id)
            with self.lock:
                session.saving = False
            return False
        finally:
            close_old_connections()
        self.finish({'id': session.id, 'pid': None}, report)
        return True

    @staticmethod
    def _submitter(session: LiveSession, now: float) -> Participant | None:
        if session.done or len(session.participants) < 2:
            return None
        submitting = session.participants.get(session.submitting)
        if submitting is not None and (submitting.socket is not None or now - submitting.lost < GRACE):
            return None
        participants = list(session.participants.values())
        if any(not p.validated and (p.socket is not None or now - p.lost < GRACE) for p in participants):
            return None
        ready = [p for p in participants if p.validated and p.socket is not None]
        return ready[-1] if ready else None

    def _start_reaper(self) -> None:
        with self.lock:
            if self._reaper is None or not self._reaper.is_alive():
                self._reaper = threading.Thread(target=self._reap_loop, daemon=True, name='live-reaper')
                self._reaper.start()

    def _reap_loop(self) -> None:
        while True:
            time.sleep(REAPER_PERIOD)
            try:
                self.reap()
            except Exception:  # le ramasseur ne doit jamais mourir
                logger.exception('Erreur du ramasseur des verifs en direct')
            with self.lock:
                if not self.sessions:
                    self._reaper = None
                    return

    # -- page de scan --------------------------------------------------------------------------------------------------

    def _find(self, credentials: dict[str, Any] | None) -> tuple[LiveSession | None, Participant | None]:
        """(verif, participant) designes par {"id", "pid", "token"}, (None, None) si inconnus."""
        if not isinstance(credentials, dict):
            return None, None
        session = self.sessions.get(_text(credentials.get('id'), 16))
        participant = session.participants.get(_text(credentials.get('pid'), 16)) if session else None
        if participant is None or not hmac.compare_digest(participant.token.encode(),
                                                          _text(credentials.get('token'), 32).encode()):
            return None, None
        return session, participant

    def attach_scanner(self, message: dict[str, Any], websocket: WebSocket
                       ) -> tuple[LiveSession | None, Participant | None, str | None]:
        """Reprend le participant {"id", "pid", "token"} s'il existe encore (rechargement de la page), lui fait
        rejoindre la verif "join" (badge exige), sinon cree une nouvelle verif. Renvoie (verif, participant, erreur)."""
        identity, who, verified = scanner_identity(message)
        left = stale = None
        with self.lock:
            session, participant = self._find(message)
            join = _text(message.get('join'), 16)
            if join and (session is None or session.id != join):
                target = self.sessions.get(join)
                if not verified:
                    return None, None, 'Scannez votre badge pour rejoindre une vérif.'
                if target is None or target.done:
                    return None, None, 'Cette vérif est terminée.'
                if len(target.participants) >= MAX_PARTICIPANTS:
                    return None, None, 'Trop de participants sur cette vérif.'
                if participant is not None:
                    self._leave(session, participant)
                    left = session
                    if participant.socket is not websocket:
                        stale = participant.socket
                session, participant = target, Participant()
                session.participants[participant.id] = participant
            elif participant is None:
                if len(self.sessions) >= MAX_SESSIONS:
                    return None, None, 'trop de vérifs suivies en même temps'
                session, participant = LiveSession(), Participant()
                session.solo = bool(message.get('solo'))
                session.participants[participant.id] = participant
                self.sessions[session.id] = session
            previous = participant.socket
            participant.socket = websocket
            participant.identity, participant.who, participant.verified = identity, who, verified
        if previous is not None and previous is not websocket:
            previous.close()
        if stale is not None:
            stale.close()
        if left is not None:
            self._changed(left)
        self._start_reaper()
        return session, participant, None

    def _session_of(self, participant: Participant, hint: LiveSession) -> LiveSession | None:
        """Verif ou se trouve le participant (une fusion a pu le deplacer), None s'il l'a quittee."""
        if self.sessions.get(hint.id) is hint and hint.participants.get(participant.id) is participant:
            return hint
        return next((session for session in self.sessions.values()
                     if session.participants.get(participant.id) is participant), None)

    @staticmethod
    def _idle(participant: Participant, now: float) -> bool:
        """Participant parti sans rien laisser : deconnecte depuis GRACE, aucun scan, rien valide."""
        return (participant.socket is None and not participant.entries and not participant.validated
                and now - participant.lost >= GRACE)

    @staticmethod
    def _abandoned(session: LiveSession) -> bool:
        """Verif dont tous les telephones sont partis sans scanner ni valider quoi que ce soit."""
        return (not session.connected and not session.steps
                and not any(p.entries or p.validated for p in session.participants.values()))

    def _prune(self, session: LiveSession, now: float) -> bool:
        """Retire d'une verif commune les participants partis sans rien laisser (appele sous self.lock). Le dernier
        participant reste toujours. True si quelqu'un a ete retire."""
        idle = [pid for pid, p in session.participants.items() if self._idle(p, now)]
        if len(idle) >= len(session.participants):
            idle = idle[:-1]
        for pid in idle:
            session.participants.pop(pid, None)
        return bool(idle)

    def _merge(self, session: LiveSession) -> LiveSession | None:
        """Une verif est deja en cours sur le meme lot global (meme lot, ou un autre sous-lot du meme lot) : les
        verifs sont fusionnees dans la plus ancienne, une verif commune de tous leurs lots. Les participants des autres
        recoivent un nouveau hello (meme pid et jeton) marque "merged". Renvoie la verif commune, None sinon."""
        with self.lock:
            root = (session.state or {}).get('root')
            # « Faire le réassort » (restock) n'est pas une vérif : jamais fusionne avec une vérif du lot, ni l'inverse
            if (not root or session.done or session.solo or session.saving or session.state.get('restock')
                    or self.sessions.get(session.id) is not session):
                return None
            now = time.monotonic()
            # verif abandonnee sans rien dedans (etiquette scannee puis telephone ferme) : on ne la rejoint pas, ses
            # telephones deconnectes s'afficheraient comme des participants fantomes (« Vérif commune avec Invité »)
            group = [session] + [other for other in self.sessions.values()
                                 if other is not session and not other.done and not other.solo and not other.saving
                                 and other.state and other.state['root'] == root and not other.state.get('restock')
                                 and not self._abandoned(other)]
            if len(group) < 2:
                return None
            group.sort(key=lambda other: other.started)
            target = group[0]
            moving = []
            for other in group[1:]:
                if len(target.participants) + len(other.participants) > MAX_PARTICIPANTS:
                    continue
                for participant in other.participants.values():
                    target.participants[participant.id] = participant
                    moving.append(participant)
                for lot_id, key in other.lots.items():
                    if key or lot_id not in target.lots:
                        target.lots[lot_id] = key
                target.labels |= other.labels
                for type_id, who in other.restock_checked.items():
                    target.restock_checked.setdefault(type_id, who)
                target.restock_later += [lot for lot in other.restock_later if lot not in target.restock_later]
                self.sessions.pop(other.id, None)
            if not moving:
                return None
            self._prune(target, now)
            removed = [other.id for other in group[1:] if other.id not in self.sessions]
            target.updated = timezone.now()
            hellos = [(p.socket, {'type': 'hello', 'id': target.id, 'pid': p.id, 'token': p.token, 'merged': True,
                                  'who': ', '.join(o.who or 'Non connecté' for o in target.participants.values()
                                                   if o not in moving)})
                      for p in moving if p.socket is not None]
        for websocket, message in hellos:
            websocket.send_json(message)
        for session_id in removed:
            self.broadcast({'type': 'remove', 'id': session_id})
        return target

    def _restart(self, participant: Participant, websocket: WebSocket) -> tuple[LiveSession, Participant]:
        """Nouveau scan apres la fin d'une verif : le participant repart sur une nouvelle verif (la verif terminee
        reste affichee, ce telephone n'y est plus connecte)."""
        with self.lock:
            fresh = LiveSession()
            moved = Participant(participant.identity, participant.who, participant.verified)
            moved.socket = websocket
            fresh.participants[moved.id] = moved
            self.sessions[fresh.id] = fresh
            participant.socket = None
            participant.lost = time.monotonic()
        websocket.send_json({'type': 'hello', 'id': fresh.id, 'pid': moved.id, 'token': moved.token})
        return fresh, moved

    def run_scanner(self, websocket: WebSocket) -> None:
        session = participant = None
        try:
            hello = self._parse(websocket.receive())
            if hello.get('type') != 'hello':
                return
            session, participant, problem = self.attach_scanner(hello, websocket)
            if problem:
                websocket.send_json({'type': 'error', 'message': problem, 'join': bool(hello.get('join'))})
                return
            websocket.send_json({'type': 'hello', 'id': session.id, 'pid': participant.id, 'token': participant.token})
            self._changed(session)
            while True:
                message = self._parse(websocket.receive())
                kind = message.get('type')
                with self.lock:
                    session = self._session_of(participant, session)
                if session is None:
                    return  # parti sur une autre verif
                if kind == 'state':
                    if session.done:
                        previous = session
                        session, participant = self._restart(participant, websocket)
                        self._changed(previous)
                    with self.lock:
                        before = (session.state or {}).get('root')
                        participant.state = clean_state(message)
                        # « Quitter » la verif commune ne vaut que pour ce lot : la verif d'un autre lot global se
                        # fusionne de nouveau (rejointe d'office si elle est deja en cours)
                        if session.solo and before and participant.state and participant.state.get('root') != before:
                            session.solo = False
                        participant.entries = clean_entries(message.get('entries'))
                        for lot_id, key in clean_keys(message.get('keys')):
                            if key or lot_id not in session.lots:
                                session.lots[lot_id] = key
                        session.labels.update(clean_labels(message.get('labels')))
                        participant.updated = session.updated = timezone.now()
                    merged = self._merge(session)
                    self._changed(merged or session)
                elif kind == 'identity':
                    identity, who, verified = scanner_identity(message)
                    with self.lock:
                        participant.identity, participant.who, participant.verified = identity, who, verified
                    self._changed(session)
                elif kind == 'validate':
                    with self.lock:
                        # meme personne sur plusieurs telephones : sa validation vaut pour tous
                        mine = [p for p in session.participants.values() if p is participant
                                or (participant.identity and p.identity == participant.identity)]
                        for p in mine:
                            p.validated = True
                            p.partial = bool(message.get('partial'))
                        waiting = list(dict.fromkeys(p.who or 'Invité' for p in session.participants.values()
                                                     if p not in mine and p.socket is not None and not p.validated))
                        busy = session.submitting not in (None, participant.id) and session.submitting in session.participants
                        submit = not waiting and not busy and not session.done
                        if submit:
                            session.submitting = participant.id
                    websocket.send_json({'type': 'validate', 'submit': submit, 'waiting': waiting})
                    self._changed(session)
                elif kind == 'unvalidate':
                    with self.lock:
                        participant.validated = False
                        if session.submitting == participant.id:
                            session.submitting = None
                    self._changed(session)
                elif kind == 'done':
                    with self.lock:
                        session.done = {'complete': bool(message.get('complete')), 'partial': bool(message.get('partial')),
                                        'present': _number(message.get('present')),
                                        'verifs': _verif_ids([message.get('verif')]),
                                        'at': timezone.now().isoformat(timespec='seconds')}
                        session.updated = timezone.now()
                        session.finished = time.monotonic()
                    self._changed(session)
                elif kind == 'leave':
                    # vérif en cascade terminee par ce participant : les autres continuent sans lui
                    self.leave_cascade(session, participant)
                    return
                elif kind == 'full':
                    self.set_full(session.id, message.get('on'), message.get('user'))
                elif kind == 'restock':
                    with self.lock:
                        set_restock(session, message, participant.who)
                    self._changed(session)
                elif kind == 'cancel':
                    with self.lock:
                        participant.state = None
                        participant.entries = []
                        participant.validated = False
                    self._changed(session)
        except WebSocketClosed:
            pass
        finally:
            if participant is not None:
                with self.lock:
                    session = self._session_of(participant, session) or session
                    current = participant.socket is websocket
                    if current:
                        participant.socket = None
                        participant.lost = time.monotonic()
                if current:
                    self._changed(session)

    # -- envoi de la verif (vue POST /api/verifs/) ---------------------------------------------------------------------

    def verif_team(self, credentials: dict[str, str] | None, step: set[str] | None = None) -> dict[str, Any] | None:
        """Verif a plusieurs envoyee par un de ses participants ({"id", "pid", "token"}) : cles des lots connues du
        serveur et identites des autres participants (ceux qui ont valide ou scanne, « Invité » sans compte ni prenom ;
        celui qui envoie donne la sienne dans la requete). None si inconnue.
        step : vérif en cascade, iids (et lots scelles) envoyes : seuls ceux qui en ont scanne y participent.
        debug : un participant a scanne un QR code de l'outil de debug (Verifs.debug_scan)."""
        from .debug_codes import debug_marked
        with self.lock:
            session, participant = self._find(credentials)
            if session is None or session.done or session.saving:
                return None
            # un participant sans compte ni prenom qui a scanne ou valide est note « Invité »
            if step is None:
                identities = [p.identity or GUEST_IDENTITY for p in session.participants.values()
                              if p is not participant and (p.validated or p.entries)]
            else:
                identities = [p.identity or GUEST_IDENTITY for p in session.participants.values()
                              if p is not participant and any(self._entry_in(entry, step) for entry in p.entries)]
            return {'id': session.id, 'pid': participant.id, 'keys': dict(session.lots), 'labels': set(session.labels),
                    'identities': list(dict.fromkeys(identities)), 'full': session.full,
                    'shared': len(session.participants) > 1,
                    'debug': any(debug_marked(entry['code']) for p in session.participants.values()
                                 for entry in p.entries),
                    # pressions relevees par les autres participants (jauges), envoyees avec la verif
                    'gauges': gauge_entries([entry for p in session.participants.values() if p is not participant
                                             for entry in p.entries])}

    @staticmethod
    def _entry_in(entry: dict[str, Any], iids: set[str]) -> bool:
        """Scan partage compris dans les iids (et lots scelles) d'une vérif envoyee."""
        if entry['kind'] == 'pack':
            return bool(iids & set(entry['items']))
        return entry['iid'] in iids

    def step(self, team: dict[str, Any], report: dict[str, Any], iids: list[str], final: bool = False) -> None:
        """Vérif en cascade : un participant a valide un lot (et ses sous-lots faits). La vérif commune continue : le
        lot est note valide pour tous, les scans envoyes sont retires des scans partages. final : le lot global a ete
        valide, ce participant a fini (comme "leave", sans attendre son message)."""
        rows = [row for row in report.get('lots') or [] if row.get('verified') or row.get('sealed')]
        sent = set(iids) | {row['id'] for row in rows if row.get('sealed')}
        with self.lock:
            session = self.sessions.get(team['id'])
            if session is None:
                return
            poster = session.participants.get(team['pid'])
            who = poster.who if poster is not None else ''
            at = timezone.now().isoformat(timespec='seconds')
            for row in rows:
                if len(session.steps) < 500 or row['id'] in session.steps:
                    session.steps[row['id']] = {'at': at, 'by': who, 'complete': bool(row.get('complete')),
                                                'sealed': bool(row.get('sealed')), 'verif': report.get('verif_id')}
            done = {row['id'] for row in rows}
            for participant in session.participants.values():
                participant.entries = [entry for entry in participant.entries if not self._entry_in(entry, sent)
                                       and not (entry['kind'] == 'check' and entry['iid'] in done)]
            session.updated = timezone.now()
            sockets = [p.socket for p in session.participants.values() if p.id != team['pid'] and p.socket is not None]
        message = {'type': 'step', 'by': who, 'items': sorted(sent), 'verif': report.get('verif_id'),
                   'lots': [{'id': row['id'], 'name': row['name'], 'complete': bool(row.get('complete')),
                             'sealed': bool(row.get('sealed'))} for row in rows]}
        for websocket in sockets:
            websocket.send_json(message)
        if final and poster is not None:
            self.leave_cascade(session, poster)
        else:
            self._changed(session)

    def finish(self, team: dict[str, Any], report: dict[str, Any]) -> None:
        """Verif enregistree : affichee comme terminee, compte rendu envoye aux autres participants."""
        with self.lock:
            session = self.sessions.get(team['id'])
            if session is None:
                return
            session.done = {'complete': bool(report.get('complete')), 'partial': bool(report.get('partial')),
                            'present': len(report.get('present') or []),
                            'verifs': _verif_ids([report.get('verif_id')]),
                            'at': timezone.now().isoformat(timespec='seconds')}
            session.updated = timezone.now()
            session.submitting = None
            session.saving = False
            session.finished = time.monotonic()
            sockets = [p.socket for p in session.participants.values() if p.id != team['pid'] and p.socket is not None]
        for websocket in sockets:
            websocket.send_json({'type': 'report', 'report': report})
        self._changed(session)

    def set_full(self, session_id: str, on: bool, credentials: dict[str, str]) -> bool:
        """« Rendre la vérif complète » (ou revenir au facultatif) pour tous les participants : roles gestion et admin,
        depuis la page de scan d'un participant ou la page de suivi. Renvoie False si refuse."""
        if not is_gestion(credentials):
            return False
        who = public_name(badge_identity(credentials) or '')
        with self.lock:
            session = self.sessions.get(str(session_id or ''))
            if session is None or session.done:
                return False
            session.full = bool(on)
            session.full_by = who if session.full else ''
            session.updated = timezone.now()
        self._changed(session)
        return True

    # -- page de suivi -------------------------------------------------------------------------------------------------

    def run_watcher(self, websocket: WebSocket) -> None:
        try:
            hello = self._parse(websocket.receive())
            if hello.get('type') != 'hello' or not badge_identity(hello.get('user')):
                websocket.send_json({'type': 'error', 'message': 'Scannez votre badge pour suivre les vérifs.',
                                     'login_required': True})
                return
            with self.lock:
                self.watchers.add(websocket)
            websocket.send_json({'type': 'snapshot', 'sessions': self.visible()})
            while True:
                message = self._parse(websocket.receive())  # pings du client, ou « vérif complète » (gestion, admin)
                if message.get('type') == 'full' and not self.set_full(message.get('id'), message.get('on'),
                                                                      hello.get('user')):
                    websocket.send_json({'type': 'error', 'message': 'Réservé aux rôles gestion et admin.'})
        except WebSocketClosed:
            pass
        finally:
            with self.lock:
                self.watchers.discard(websocket)

    @staticmethod
    def _parse(text: str) -> dict[str, Any]:
        try:
            message = json.loads(text)
        except ValueError:
            return {}
        return message if isinstance(message, dict) else {}


hub = LiveHub()
