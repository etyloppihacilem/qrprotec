# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/common.py
#       -\-    _|__
#        |\___/  . \        Created on 29 Sep. 2026 at 14:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""API JSON : aides communes a toutes les vues (erreurs, droits, identite, cles).

Les vues sont reparties dans le paquet views/ (public, local, notif_settings, douchette, lists, prints) ;
views/__init__.py les reexporte toutes : urls.py et les tests ecrivent toujours views.<nom>.

Deux familles de vues :
- publiques (servies sur les deux ports) : toute ecriture exige la cle de l'objet modifie
  (ex: cle du lot pour une verif), sauf si la requete arrive par l'API locale ;
- locales (servies uniquement sur le port local) : gestion complete sans cle.
"""

from __future__ import annotations

import functools
from collections import Counter, defaultdict
import hashlib
import hmac
import re
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any
from collections.abc import Callable

from django.contrib.auth.hashers import check_password, make_password
from django.core import signing
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import Count, Max, Min, Q
from django.http import Http404, HttpResponse, HttpResponseNotAllowed
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .. import debug_codes
from .. import counted
from .. import forecast
from .. import min_advice
from .. import dashboard
from .. import fun_stats
from .. import front_config
from .. import journal
from .. import label_prints
from .. import lot_report
from .. import lot_sheet
from .. import packs
from .. import live
from .. import consumables
from .. import notifications
from .. import print_counts
from .. import reports
from .. import guests
from .. import serializers as ser
from .. import services
from .. import tasks
from .. import undo
from .. import verif_cache
from .. import webpush
from ..idendity import SOURCE_VERIFIED, format_identity_verified, guest_identity, identity_from_request, identity_name, short_name
from ..remote_scanner import hub as scanner_hub
from ..sessions import (  # noqa: F401 (tests)
    HANDOFF_MAX_AGE, SESSION_MAX_AGE, TEMP_LOGIN_MAX_AGE, TEMP_SESSION_MAX_AGE, credentials_user, handoff_data,
    handoff_token, passkey_session, passkey_verified, poste_otp,
    poste_otp_check, session_method, session_token, session_user, session_valid, session_verified, temp_login_data,
    temp_login_token,
    temp_login_user, web_session,
)
from .. import web_sessions
from ..models import (
    DEFAULT_FONCTION, DepartLot, DepartShow, DepartStage, PIN_OPTIONAL_ROLES, PUSH_TYPES, WEB_PREFS, STOCK_LOT_TYPE, ProblemReport, TYPE_LENGTH, Items, ItemsPacks, ItemStatus, ItemType, KeyExpiry, LabelStyle, LotContent, LotRequirements, Lots, LotType, LotTypeSlot,
    SlotMode,
    NotificationSettings, Operation, Passkey, WebSession, OperationChange, OperationKind, PIN_RE, NEW_PIN_RE, NEW_PIN_ERROR, PIN_MIN_LENGTH, PinMode, PushSubscription, SealedPacks, Role, Secouristes, SeenWhile, StockOrder,
    SCANNER_VOLUMES, LOST_OBJECT_MESSAGE_MAX, ConsumableRef, ServerSettings, FrontConfigDownload, FrontKey, VerifItem, VerifResult, Verifs, add_months, custom_order_key, name_key, qrprotec_setting,
    hash_key, keys_match,
    storage_kind_value, MAINTENANCE,
)

if TYPE_CHECKING:
    from django.db.models.query import QuerySet
    from rest_framework.request import Request
    from collections.abc import Iterable
    from django.http import HttpRequest

CODE_RE = re.compile(r'^[A-Za-z0-9]{%d}$' % TYPE_LENGTH)
MATRICULE_RE = re.compile(r'^[A-Za-z0-9_-]{1,16}$')


class ApiError(Exception):
    def __init__(self, message: str, code: int = status.HTTP_400_BAD_REQUEST, **extra: Any) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.extra = extra  # champs ajoutes a la reponse d'erreur (ex: pin_required)


GESTION = (Role.GESTION, Role.ADMIN)
ADMIN = (Role.ADMIN,)
ALL_ROLES = tuple(Role.values)
SESSION_HEADER = 'HTTP_X_QRPROTEC_SESSION'


def is_front(request: Request | HttpRequest) -> bool:
    """Requete d'un poste (API locale, ou API distante avec une cle de front valide)."""
    return getattr(request, 'qrprotec_local', False)


def is_main_poste(request: Request) -> bool:
    """Poste principal : front de l'API locale (meme machine que le back) ou front distant dont la cle est marquee
    « poste principal » (kiosk sur une autre machine, back sans kiosk). Il imprime les « Impressions en attente » et
    gere les ordinateurs connectes."""
    return getattr(request, 'qrprotec_poste', False)


def front_user(request: Request) -> Secouristes | None:
    """Utilisateur connecte sur le poste : le front envoie le jeton de session recu de /api/auth/ (badge, puis PIN
    si besoin) dans l'en-tete X-QRProtec-Session. Le serveur ne croit plus le matricule envoye par le poste."""
    if not is_front(request):
        return None
    if not hasattr(request, 'qrprotec_user'):
        request.qrprotec_user = session_user(request.META.get(SESSION_HEADER, ''))
    return request.qrprotec_user


def is_local(request: Request) -> bool:
    """Poste avec un utilisateur connecte : pas de cle de lot exigee, identite verifiee par la session."""
    return front_user(request) is not None


def is_privileged(request: Request) -> bool:
    user = front_user(request)
    return user is not None and user.role in GESTION


def require_front(request: Request, roles: Any) -> Secouristes:
    """Routes du poste (ex-privilege du localhost) : utilisateur connecte avec l'un des roles."""
    user = front_user(request)
    if user is None:
        raise ApiError("Scannez votre badge pour continuer", status.HTTP_403_FORBIDDEN, login_required=True)
    if user.role not in roles:
        raise ApiError("Réservé aux administrateurs" if tuple(roles) == ADMIN else "Réservé aux rôles gestion et admin",
                       status.HTTP_403_FORBIDDEN)
    return user


# Web « bureau » (branche total_web, docs/technique/web-bureau.md) : routes du poste ouvertes au web sur un
# ordinateur, aux roles gestion et admin connectes par passkey. Raisons d'un refus (champ `desk` de l'erreur et de
# me/desk/), pour que le web dise quoi faire : se connecter, passer par la passkey, confirmer son identite...
DESK_LOGIN = 'login'        # personne de connecte, ou session finie
DESK_ROLE = 'role'          # role hors de ceux de l'ecran
DESK_PASSKEY = 'passkey'    # session ouverte autrement que par une passkey (carte, carte + PIN, nom + PIN, QR...)
DESK_SHARED = 'shared'      # « Web partagé » (tablette de l'antenne) : jamais de bureau
DESK_VERIFY = 'verify'      # passkey ou PIN pas verifies depuis plus de 12 h
DESK_PASSKEY_MESSAGE = "Connectez-vous avec votre passkey pour ouvrir cet écran"


class DeskRefusal(ApiError):
    """Refus du garde desk_user : `reason` (une des raisons DESK_*) en plus du message."""

    def __init__(self, message: str, reason: str, **extra: Any) -> None:
        super().__init__(message, status.HTTP_403_FORBIDDEN, desk=reason, **extra)
        self.reason = reason


def desk_token(request: Request) -> str:
    """Jeton de session d'une requete du web bureau : {"user": {"session"}} dans le corps (comme badge_user), sinon
    l'en-tete X-QRProtec-Session (lectures en GET, qui n'ont pas de corps). Seulement un jeton : la cle de la carte
    ne vaut jamais une passkey."""
    try:
        credentials = request.data.get('user') if hasattr(request, 'data') else None
    except Exception:  # corps illisible : on se rabat sur l'en-tete  # noqa: BLE001
        credentials = None
    if isinstance(credentials, dict) and credentials.get('session'):
        return str(credentials['session'])
    return str(request.META.get(SESSION_HEADER, '') or '')


def _desk_web_user(request: Request, roles: Any) -> Secouristes:
    """desk_user sur le web (pas un poste) : voir desk_user. Ordre des refus : connexion, role, web partage,
    passkey, verification de moins de 12 h (le web propose a chaque fois la bonne suite)."""
    token = desk_token(request)
    user = session_user(token) if token else None
    if user is None:
        raise DeskRefusal(DESK_PASSKEY_MESSAGE, DESK_LOGIN, login_required=True, passkey_required=True)
    credentials = request.data.get('user') if hasattr(request, 'data') else None
    if isinstance(credentials, dict) and credentials.get('matricule') and str(credentials['matricule']) != user.matricule:
        raise DeskRefusal(DESK_PASSKEY_MESSAGE, DESK_LOGIN, login_required=True, passkey_required=True)
    if user.role not in roles:
        raise DeskRefusal("Réservé aux administrateurs" if tuple(roles) == ADMIN
                          else "Réservé aux rôles gestion et admin", DESK_ROLE)
    session = web_session(user, token)
    if session is not None and session.shared:
        raise DeskRefusal("Écran fermé sur un web partagé : ouvrez-le sur votre ordinateur, connecté avec votre "
                          "passkey", DESK_SHARED)
    if not passkey_session(user, token):
        raise DeskRefusal(DESK_PASSKEY_MESSAGE, DESK_PASSKEY, passkey_required=True)
    if not session_verified(user, token):
        # meme champ que badge_user : le web redemande la passkey (ou le PIN, auth/verify/) et refait l'appel
        raise DeskRefusal("Confirmez votre identité (passkey ou code PIN) pour ouvrir cet écran", DESK_VERIFY,
                          pin_required=True, verify_required=True)
    request.qrprotec_desk_user = user
    return user


# Action sensible du bureau (creer un compte, changer des droits, un PIN, une carte...) : la passkey (ou le PIN) est
# redemandee si sa derniere verification date de plus de DESK_SENSITIVE_MINUTES. Propose par le prompt 12 de total_web,
# a confirmer par Hippolyte : None coupe ce rappel (les 12 h de desk_user restent).
DESK_SENSITIVE_MINUTES: int | None = 15


def desk_sensitive(request: Request, user: Secouristes) -> None:
    """Apres desk_user, pour une action sensible : rien au poste ; sur le web, refus DESK_VERIFY (`verify_required`,
    comme desk_user apres 12 h : le web redemande la passkey puis refait l'appel) si la passkey ou le PIN n'ont pas
    ete verifies depuis DESK_SENSITIVE_MINUTES."""
    if is_front(request) or DESK_SENSITIVE_MINUTES is None:
        return
    session = web_session(user, desk_token(request))
    if session is not None and web_sessions.verified_within(session, timedelta(minutes=DESK_SENSITIVE_MINUTES)):
        return
    raise DeskRefusal(f"Action sensible : confirmez votre passkey (redemandée après {DESK_SENSITIVE_MINUTES} min)",
                      DESK_VERIFY, pin_required=True, verify_required=True, sensitive=True)


def desk_user(request: Request, roles: Any) -> Secouristes:
    """Garde des routes du poste ouvertes au web « bureau » (urls.desk_patterns).

    - Poste (API locale, ou distante avec une cle de front) : exactement require_front, rien ne change.
    - Web : jeton de session (corps {"user": {"session"}} ou en-tete X-QRProtec-Session) d'une session ouverte avec une
      passkey (sessions.passkey_session), passkey ou PIN verifies il y a moins de 12 h (sessions.session_verified),
      role dans `roles`, et pas sur un « Web partagé » (WebSession.shared).
    Refus : 403 avec `error` (message a montrer), `desk` (raison DESK_*), `passkey_required` quand la passkey regle le
    probleme (le web la propose), `verify_required` quand il suffit de la reconfirmer."""
    if is_front(request):
        return require_front(request, roles)
    return _desk_web_user(request, roles)


def desk_status(request: Request, roles: Any = GESTION) -> dict[str, Any]:
    """Droit au bureau de la requete, sans refus (me/desk/) : {"allowed", "reason" (raison DESK_* ou null),
    "message", "passkey_required", "verify_required", "has_passkey" (le compte a deja une passkey : la proposer,
    sinon en creer une), "role"}."""
    result: dict[str, Any] = {'allowed': True, 'reason': None, 'message': '', 'passkey_required': False,
                              'verify_required': False, 'has_passkey': False, 'role': None}
    try:
        user = desk_user(request, roles)
    except DeskRefusal as exc:
        result.update(allowed=False, reason=exc.reason, message=exc.message,
                      passkey_required=bool(exc.extra.get('passkey_required')),
                      verify_required=bool(exc.extra.get('verify_required')))
        token = desk_token(request)
        user = session_user(token) if token and exc.reason != DESK_LOGIN else None
    except ApiError as exc:  # poste : require_front
        result.update(allowed=False, reason=DESK_ROLE if not exc.extra.get('login_required') else DESK_LOGIN,
                      message=exc.message)
        user = front_user(request)
    if user is not None:
        result.update(has_passkey=user.passkeys.exists(), role=user.role)
    return result


def debug_options(request: Request) -> bool:
    """Options de debug du poste (reglage « Activer les options de débug ») : {"debug": true} n'est pris en compte
    que pour un admin connecte sur un poste. Elles levent les refus des deplacements d'items (items perimes,
    supprimes, remplaces... ranges dans un lot), pour construire des lots inacceptables en vrai et tester l'affichage.
    Demandees par quelqu'un d'autre qu'un admin au poste : refusees, pas ignorees."""
    if not request.data.get('debug'):
        return False
    user = front_user(request)
    if user is None or user.role != Role.ADMIN:
        raise ApiError("Options de débug réservées aux administrateurs, au poste", status.HTTP_403_FORBIDDEN)
    return True


def operation_identity(request: Request, data: dict[str, Any] | None = None) -> str:
    """Identite d'une operation : utilisateur verifie, ou nom declare si le reglage du serveur l'autorise."""
    allowed = ServerSettings.get().declared_identity
    identity = identity_from_request(request.data if data is None else data, front_user(request), allowed)
    if identity is None:
        raise ApiError("Scannez votre badge ou indiquez votre nom" if allowed else "Scannez votre badge pour continuer",
                       status.HTTP_403_FORBIDDEN, login_required=True, declared_identity=allowed)
    return identity


def team_identity(request: Request, team: dict[str, Any]) -> str:
    """Vérif à plusieurs : il faut au moins un secouriste connecte et authentifie parmi les participants. Un invite
    (sans compte, {"guest": true, "name": prenom facultatif}) peut l'envoyer, meme sans le reglage du nom declare :
    elle est enregistree au nom d'un secouriste connecte, l'invite parmi les participants."""
    own = identity_from_request(request.data, front_user(request), ServerSettings.get().declared_identity)
    if own is None and request.data.get('guest'):
        own = guest_identity(request.data.get('name'))
    verified = [value for value in ([own] if own else []) + team['identities'] if is_verified(value)]
    if not verified:
        raise ApiError("Il faut au moins un secouriste connecté pour valider une vérif à plusieurs : scannez votre "
                       "badge, ou attendez qu'un secouriste connecté vous rejoigne.", status.HTTP_403_FORBIDDEN,
                       login_required=True, declared_identity=ServerSettings.get().declared_identity)
    if own is None:
        raise ApiError("Scannez votre badge ou indiquez votre prénom", status.HTTP_403_FORBIDDEN, login_required=True,
                       declared_identity=ServerSettings.get().declared_identity)
    if not is_verified(own):  # enregistree au nom d'un secouriste connecte, l'invite parmi les participants
        team['identities'] = [own, *team['identities']]
        return verified[0]
    return own


def front_identity(request: Request) -> str:
    """Identite stockee de l'utilisateur connecte sur le poste (operations de gestion du journal)."""
    user = front_user(request)
    return f'{SOURCE_VERIFIED}:{user.matricule}' if user else ''


def desk_identity(request: Request) -> str:
    """Identite stockee de la personne d'une route du bureau (journal) : celle du poste (front_identity), ou celle que
    desk_user a reconnue sur le web. A appeler apres desk_user."""
    user = front_user(request) if is_front(request) else getattr(request, 'qrprotec_desk_user', None)
    return f'{SOURCE_VERIFIED}:{user.matricule}' if user else ''


def desk_requested(request: Request) -> bool:
    """Le bureau le demande ({"desk": true} dans le corps, ?desk=1 pour une lecture) sur une route publique que le
    telephone appelle aussi : le garde desk_user s'applique alors, et le telephone (qui ne l'envoie jamais) ne change
    pas."""
    if is_front(request):
        return False
    if request.method == 'GET':
        return request.query_params.get('desk') == '1'
    return isinstance(request.data, dict) and bool(request.data.get('desk'))


def changed_fields(data: dict[str, Any], labels: dict[str, str]) -> str:
    """Libelles des champs modifies par une requete PATCH (journal), dans l'ordre de `labels`."""
    return ', '.join(label for field, label in labels.items() if field in data)


def error(message: str, code: int = status.HTTP_400_BAD_REQUEST, **extra: Any) -> Response:
    return Response({'error': message, **extra}, status=code)


def handle_errors(view: Callable[..., HttpResponse]) -> Callable[..., HttpResponse]:
    def wrapper(request: Request, *args: Any, **kwargs: Any) -> HttpResponse:
        previous = journal.set_request(request)  # moyen d'authentification note au journal des operations
        try:
            return view(request, *args, **kwargs)
        except ApiError as exc:
            return error(exc.message, exc.code, **exc.extra)
        except ValueError as exc:
            return error(str(exc))
        finally:
            journal.set_request(previous)  # vue appelee depuis une autre : on rend la requete exterieure
    wrapper.__name__ = view.__name__
    wrapper.__doc__ = view.__doc__
    return wrapper


def parse_date(value: str | None, field: str) -> date | None:
    if value in (None, ''):
        return None
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        raise ApiError(f"{field} : date invalide (format AAAA-MM-JJ attendu)")


def parse_int(value: str | int, field: str, minimum: int = 0, maximum: int | None = None) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise ApiError(f"{field} : entier attendu")
    if number < minimum or (maximum is not None and number > maximum):
        raise ApiError(f"{field} : valeur hors limites")
    return number


MAX_TASKS = 20
MAX_REVISION_MONTHS = 120
TASK_LENGTH = 120


def parse_label_style(value: str | LabelStyle) -> str | LabelStyle:
    if value not in LabelStyle.values:
        raise ApiError("label_style : " + ', '.join(LabelStyle.values) + " attendu")
    return value


def check_tear_off_tasks(tear_off: bool, tasks: list[str]) -> None:
    """Une etiquette a dechirer disparait a l'ouverture : elle ne peut pas porter de taches a cocher."""
    if tear_off and tasks:
        raise ApiError("Un type à étiquette à déchirer ne peut pas avoir de tâches à la vérif")


def check_physical(physical: bool, perissable: bool, tear_off: bool, revision_months: int) -> None:
    """Un item sans etiquette n'a ni date de peremption, ni etiquette a dechirer, ni revision ou
    desinfection (revision_months : somme des deux periodicites)."""
    if not physical and (perissable or tear_off or revision_months):
        raise ApiError("Un item sans étiquette n'a ni péremption, ni étiquette à déchirer, ni révision "
                       "ou désinfection")


MAX_FILLS = 1_000_000


def apply_units(item_type: ItemType, data: dict[str, Any]) -> None:
    """Attentes en quantite (ItemType.is_group, unit, group, fills, default_subtype) d'un type d'item, depuis les
    champs presents dans data. Un type parent (is_group : a unites, ex : « Sérum phy » en mL, ou sans unite, ex :
    « Bandes ») n'a ni etiquette ni item a lui : ce sont ses sous-types qu'on receptionne et qu'on imprime ; un seul
    niveau (un type parent n'est le sous-type de personne). Une unite fait d'un type un type parent ; sous un type
    parent sans unite, chaque item d'un sous-type compte pour 1 (fills = 1)."""
    was_group = item_type.is_unit_group
    had_unit = item_type.unit
    if 'is_group' in data:
        item_type.is_group = bool(data['is_group'])
    if 'unit' in data:
        item_type.unit = ' '.join(str(data['unit'] or '').split())[:16]
        if item_type.unit:
            item_type.is_group = True
    if item_type.unit:
        item_type.is_group = True
    if item_type.is_group and not was_group and item_type.pk \
            and ItemsPacks.objects.filter(item_type=item_type).exists():
        raise ApiError("Des items de ce type ont déjà des étiquettes : créez un nouveau type parent (ex : « Sérum "
                       "phy » en mL, ou « Bandes ») et faites de celui-ci un de ses sous-types")
    if (had_unit and not item_type.unit or was_group and not item_type.is_group) and item_type.pk \
            and ItemType.objects.filter(group=item_type).exists():
        raise ApiError("Ce type a des sous-types : retirez-les d'abord")
    if 'group' in data:
        code = str(data['group'] or '')
        if not code:
            item_type.group = None
        else:
            group = ItemType.objects.filter(type=code).first()
            if group is None or not group.is_unit_group:
                raise ApiError("Le type parent doit être un type parent (ex : « Sérum phy » en mL, ou « Bandes »)")
            if group.pk == item_type.pk:
                raise ApiError("Un type ne peut pas être son propre sous-type")
            item_type.group = group
    if 'fills' in data:
        item_type.fills = parse_int(data['fills'], 'fills', 1, MAX_FILLS)
    if item_type.group_id and not item_type.group.unit:
        item_type.fills = 1  # type parent sans unite : un item compte pour 1
    if 'default_subtype' in data:
        code = str(data['default_subtype'] or '')
        if code and not (item_type.pk and ItemType.objects.filter(type=code, group=item_type).exists()):
            raise ApiError("Le sous-type par défaut doit être un sous-type de ce type")
        item_type.default_subtype_id = code or None
    if item_type.is_group:
        if item_type.group_id:
            raise ApiError("Un type parent ne peut pas être lui-même un sous-type (un seul niveau)")
        if not item_type.physical or item_type.tear_off or item_type.tasks or item_type.perissable:
            raise ApiError("Un type parent ne peut pas être un item sans étiquette, et n'a ni péremption, ni étiquette à "
                           "déchirer, ni tâches (réglez-les sur ses sous-types)")
    else:
        item_type.default_subtype_id = None
    if item_type.group_id and not item_type.physical:
        raise ApiError("Un item sans étiquette ne peut pas être le sous-type d'un type parent")


def parse_tasks(value: str | list[str] | None) -> list[str]:
    """Taches d'un type d'item (etiquette de taches) : liste de libelles, sans vides ni doublons."""
    if value is None:
        return []
    if not isinstance(value, list):
        raise ApiError("tasks : liste de tâches attendue")
    tasks = []
    for task in value:
        text = ' '.join(str(task).split())[:TASK_LENGTH]
        if text and text not in tasks:
            tasks.append(text)
    if len(tasks) > MAX_TASKS:
        raise ApiError(f"Au plus {MAX_TASKS} tâches par type d'item")
    return tasks


def ensure_name_free(queryset: Iterable[Any], name: str, what: str) -> None:
    """Refuse un nom deja pris dans `queryset` (sans accents ni casse, voir name_key). Les fronts font la meme
    verification pendant la saisie."""
    key = name_key(name)
    for other in queryset:
        if name_key(other.name) == key:
            archived = getattr(other, 'archived', False) or not getattr(other, 'active', True)
            raise ApiError(f"{what} « {other.name} » existe déjà" + (' (archivé)' if archived else ''),
                           status.HTTP_409_CONFLICT)


def iid_list(data: dict[str, Any]) -> list[str]:
    items = data.get('items', [])
    if not isinstance(items, list) or not all(isinstance(iid, str) for iid in items):
        raise ApiError("items : liste d'iids attendue")
    return [iid.strip() for iid in items if iid.strip()]


def checked_map(data: dict[str, Any]) -> dict[str, list[str]] | None:
    """"checked" d'une verif : {lot id: [types d'items sans etiquette coches]}, None si absent (ancien front)."""
    value = data.get('checked')
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ApiError("checked : {lot: [types]} attendu")
    return {str(lot_id)[:16]: [str(code)[:16] for code in types] for lot_id, types in value.items()
            if isinstance(types, list)}


def label_list(data: dict[str, Any], extra: Iterable[str] = ()) -> list[str] | None:
    """"labels" d'une verif (lots dont l'etiquette a ete scannee) plus ceux des autres participants, None si absent
    (ancien front)."""
    value = data.get('labels')
    if not isinstance(value, list):
        return None
    return [str(lot_id)[:16] for lot_id in value[:200] if lot_id] + list(extra)


def counts_map(data: dict[str, Any]) -> dict[str, dict[str, int]] | None:
    """"counts" d'une verif : {lot id: {type d'item compte: nombre compte}}, None si absent (ancien front)."""
    value = data.get('counts')
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ApiError("counts : {lot: {type: nombre}} attendu")
    result: dict[str, dict[str, int]] = {}
    for lot_id, types in value.items():
        if not isinstance(types, dict):
            continue
        for code, count in types.items():
            result.setdefault(str(lot_id)[:16], {})[str(code)[:16]] = parse_int(count, 'counts', 0, 100000)
    return result


def gauge_map(data: dict[str, Any]) -> dict[str, int] | None:
    """"gauges" d'une verif : {iid: bar} pressions relevees sur la jauge des bouteilles scannees (gauges.py)."""
    value = data.get('gauges')
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ApiError("gauges : {iid: bar} attendu")
    return {str(iid)[:32]: parse_int(level, 'gauges', 0, 100000) for iid, level in value.items()
            if level not in (None, '')}


def place_map(data: dict[str, Any]) -> dict[str, str]:
    """"places" d'une verif : {iid: id du lot dont l'etiquette a ete scannee en dernier avant l'item}."""
    places = data.get('places') or {}
    if not isinstance(places, dict):
        raise ApiError("places : objet {iid: lot} attendu")
    return {str(iid): str(lot) for iid, lot in places.items() if isinstance(lot, str)}


def parse_role(data: dict[str, Any]) -> str | Role | None:
    """Role demande ('role', ou l'ancien booleen 'privileged' = admin), None si absent."""
    if 'role' in data:
        role = str(data['role'])
        if role not in Role.values:
            raise ApiError(f"Role inconnu : {role} (normal, chef, gestion ou admin)")
        return role
    if 'privileged' in data:
        return Role.ADMIN if data['privileged'] else Role.NORMAL
    return None


def badge_user(request: Request, roles: Any = None, sensitive: bool = False) -> Secouristes:
    """Secouriste authentifie par son badge ({"user": {"matricule", "key"}}) ou par son jeton de session
    ({"user": {"matricule", "session"}}), avec l'un des roles donnes. `sensitive` : appel qui peut fabriquer un acces
    (outil de debug : QR de depannage, cartes d'invites, codes des etiquettes, passkeys ; deblocage d'un PIN) : une
    session web doit avoir verifie le PIN ou la passkey il y a moins de 12 h."""
    credentials = request.data.get('user')
    if not isinstance(credentials, dict):
        raise ApiError("Scannez votre badge", status.HTTP_403_FORBIDDEN)
    user = credentials_user(credentials)  # badge, ou jeton de session (connexion par nom et PIN)
    if user is None:
        raise ApiError("Badge invalide ou expire", status.HTTP_403_FORBIDDEN)
    if roles and user.role not in roles:
        message = "Réservé aux administrateurs" if tuple(roles) == (Role.ADMIN,) else "Réservé aux rôles gestion et admin"
        raise ApiError(message, status.HTTP_403_FORBIDDEN)
    if roles and not verification_ok(user, credentials.get('session'), sensitive):
        if web_session(user, credentials.get('session')) is not None:
            # session web liee a l'appareil : le front redemande le PIN ou la passkey (auth/verify/) et refait l'appel
            raise ApiError("Confirmez votre identité (code PIN ou passkey) pour continuer", status.HTTP_403_FORBIDDEN,
                           pin_required=True, verify_required=True)
        raise ApiError("Session expirée : scannez à nouveau votre badge", status.HTTP_403_FORBIDDEN, pin_required=True)
    return user


def verification_ok(user: Secouristes, token: str | None, sensitive: bool = False) -> bool:
    """PIN (ou passkey) verifie assez recemment pour un appel reserve a des roles.

    Session web liee a l'appareil : seulement pour un appel `sensitive` (outil de debug, deblocage d'un PIN), PIN ou
    passkey verifies il y a moins de 12 h (Hippolyte, 2026-12-02 : le reste de la gestion et de l'admin ne redemande
    rien). Sans elle (cle du badge, jeton du poste ou de 12 h) : comme avant, le jeton de 12 h est exige si le PIN est
    demande a chaque connexion."""
    if web_session(user, token) is not None:
        return not sensitive or session_verified(user, token)
    return not user.pin_required or session_verified(user, token)


def require_lot_key(request: Request, lot: Lots) -> None:
    """Sur l'API publique, toute ecriture sur un lot exige sa cle."""
    if is_local(request):
        return
    if not lot.check_key(request.data.get('key')):
        raise ApiError(key_error(lot, request.data.get('key')), status.HTTP_403_FORBIDDEN)


def key_error(lot: Lots, key: str | None) -> str:
    """Message quand l'etiquette privee d'un lot manque ou ne vaut plus : dit ce qu'elle est et ou la trouver."""
    state = lot.key_status(key) if key else 'missing'
    if state == 'expired':
        return (f"L'étiquette clé de {lot.name} a expiré le {lot.verif_key_expires.strftime('%d/%m/%Y')} : "
                "demandez à un responsable de la réimprimer.")
    if state == 'wrong':
        return (f"L'étiquette clé scannée n'est plus celle de {lot.name} (clé régénérée) : "
                "demandez à un responsable de la réimprimer.")
    return f"Scannez l'étiquette clé de {lot.name} pour valider. " + lot.key_hint()


def is_verified(identity: str) -> bool:
    """Identite d'un secouriste reconnu (badge, ou nom et PIN), pas un nom declare."""
    return identity.startswith(f'{SOURCE_VERIFIED}:')


def parse_scanner_volume(value: int) -> int:
    try:
        volume = int(value)
    except (TypeError, ValueError):
        volume = -1
    if volume not in SCANNER_VOLUMES:
        raise ApiError("Volume de la douchette : 0, 2, 4 ou 8")
    return volume


def parse_web_prefs(value: Any) -> dict[str, bool]:
    """Reglages du front web a changer ({nom: booleen}, noms de models.WEB_PREFS) : les autres restent tels quels."""
    if not isinstance(value, dict) or not all(name in WEB_PREFS and isinstance(flag, bool) for name, flag in value.items()):
        raise ApiError("web_prefs : réglages attendus (" + ', '.join(WEB_PREFS) + ") avec true ou false")
    return value


def _permission_call(action: Callable[[], Any]) -> Any:
    try:
        return action()
    except PermissionError as exc:
        raise ApiError(str(exc), status.HTTP_403_FORBIDDEN)
