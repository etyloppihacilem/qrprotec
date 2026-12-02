# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          views/device_sessions.py
#       -\-    _|__
#        |\___/  . \        Created on 02 Dec. 2026 at 11:40
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Sessions du front web liees a l'appareil (voir inventory/web_sessions.py) : jeton court renouvele par une preuve de
l'appareil, PIN ou passkey redemandes pour l'outil de debug, deconnexion, appareils connectes."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .common import *  # noqa: F401,F403
from .public import *  # noqa: F401,F403
from .passkeys import passkey_user

if TYPE_CHECKING:
    from inventory.models import Secouristes, WebSession
    from rest_framework.request import Request


def _with_otp(session: WebSession, data: dict[str, Any]) -> dict[str, Any]:
    """Session passkey verifiee (moins de 12 h) : nouvelle cle OTP du QR code de connexion au poste, valable jusqu'a la
    fin de la verification (le poste ouvre une session complete : pas plus longtemps que la passkey ne le permet)."""
    if session.method == 'passkey' and web_sessions.is_verified(session) and session.verified_until is not None:
        data['poste_otp'] = poste_otp(session.user, until=session.verified_until.timestamp())
    return data


@api_view(['POST'])
@handle_errors
def auth_refresh(request: Request) -> Response:
    """Nouveau jeton court : {"id", "at" (heure en ms), "sig"} (signature de « qrprotec-session:<id>:<at> » par la cle
    de l'appareil). 401 `session_ended` si la session est finie (le front deconnecte avec le message), 409
    `proof_retry` si la preuve a deja servi (deux onglets : le front refait une preuve)."""
    if is_front(request):
        raise ApiError("Réservé au front web", status.HTTP_403_FORBIDDEN)
    try:
        session = web_sessions.refresh(request.data.get('id'), request.data.get('at'), request.data.get('sig'))
    except web_sessions.SessionEnded as exc:
        raise ApiError(str(exc), status.HTTP_401_UNAUTHORIZED, session_ended=True)
    except web_sessions.ProofRetry:
        raise ApiError("Preuve déjà utilisée : réessayez", status.HTTP_409_CONFLICT, proof_retry=True)
    data = web_sessions.state(session)
    user = session.user
    data['user'] = user_payload(user)  # role, droits, reglages : a jour sans se reconnecter
    return Response(_with_otp(session, data))


def _current_session(request: Request) -> tuple[Secouristes, WebSession]:
    """Utilisateur et session web du jeton court envoye ({"user": {"matricule", "session"}})."""
    credentials = request.data.get('user')
    token = credentials.get('session') if isinstance(credentials, dict) else None
    user = credentials_user(credentials) if token else None
    session = web_session(user, token) if user is not None else None
    if user is None or session is None:
        raise ApiError("Connexion expirée : reconnectez-vous", status.HTTP_401_UNAUTHORIZED, session_ended=True)
    return user, session


@api_view(['POST'])
@handle_errors
def auth_verify(request: Request) -> Response:
    """PIN ou passkey redemandes (toutes les 12 h pour l'outil de debug et le deblocage d'un PIN) : {"user", "pin"} ou {"user",
    "credential"} (navigator.credentials.get() avec les options de auth/passkey/options/). Meme reponse que
    auth/refresh/, avec `verified_until` repousse de 12 h."""
    user, session = _current_session(request)
    if request.data.get('credential') is not None:
        if passkey_user(request, request.data.get('credential')) != user:
            raise ApiError("Cette passkey n'est pas la vôtre", status.HTTP_403_FORBIDDEN)
    else:
        check_verify_pin(user, str(request.data.get('pin', '') or ''))
    web_sessions.verify(session)
    data = web_sessions.state(session)
    return Response(_with_otp(session, data))


def check_verify_pin(user: Secouristes, pin: str) -> None:
    """PIN redemande par une session web : memes essais comptes et blocages qu'a la connexion avec la carte."""
    if user.pin_blocked:
        raise pin_blocked_error(user)
    if user.pin_locked():
        minutes = max(1, int((user.pin_locked_until - timezone.now()).total_seconds() // 60) + 1)
        raise ApiError(f"Trop d'essais : PIN bloqué pendant {minutes} min", status.HTTP_403_FORBIDDEN,
                       pin_required=True, pin_locked=True)
    if not user.has_pin:
        raise ApiError("Vous n'avez pas de code PIN : reconnectez-vous avec votre carte ou votre passkey",
                       status.HTTP_401_UNAUTHORIZED, session_ended=True)
    if not PIN_RE.match(pin):
        raise ApiError("Saisissez votre code PIN", status.HTTP_403_FORBIDDEN, pin_required=True)
    if not user.check_pin(pin):
        if user.pin_blocked:
            raise pin_blocked_error(user)
        raise ApiError("PIN bloqué 5 min après trop d'essais" if user.pin_locked() else "Code PIN incorrect",
                       status.HTTP_403_FORBIDDEN, pin_required=True, pin_locked=user.pin_locked())


@api_view(['POST'])
@handle_errors
def auth_logout(request: Request) -> Response:
    """Deconnexion de cet appareil : {"user"} (jeton court). La session est fermee ; rien a faire si elle l'etait."""
    credentials = request.data.get('user')
    token = credentials.get('session') if isinstance(credentials, dict) else None
    data = web_sessions.access_data(token)
    if data is not None:
        WebSession.objects.filter(pk=str(data['s']), user__matricule=str(data.get('m') or '')).delete()
    return Response({'ok': True})


@api_view(['POST'])
@handle_errors
def auth_bind(request: Request) -> Response:
    """Passage d'un appareil deja connecte avant les sessions liees a l'appareil : {"user"} (cle de la carte, ou jeton
    de 12 h d'une connexion par nom et PIN), {"device_key", "shared"}. Ouvre une session web du meme moyen de connexion,
    le PIN (ou la passkey) sera redemande pour l'outil de debug. Le front oublie ensuite la cle de la carte."""
    if is_front(request):
        raise ApiError("Réservé au front web", status.HTTP_403_FORBIDDEN)
    credentials = request.data.get('user')
    user = credentials_user(credentials)
    if user is None or not isinstance(credentials, dict) or web_sessions.access_data(credentials.get('session')):
        raise ApiError("Connexion expirée : reconnectez-vous", status.HTTP_401_UNAUTHORIZED, session_ended=True)
    method = session_method(credentials.get('session')) if credentials.get('session') else None
    if method not in web_sessions.WEB_METHODS:
        method = 'card' if user.check_key(credentials.get('key')) else 'name_pin'
    if method == 'card' and user.pin_required:
        method = 'card_pin'  # PIN demande a chaque connexion : durees de la carte + PIN, PIN redemande pour le debug
    try:
        session = web_sessions.open_session(user, method, request.data.get('device_key'),
                                            webpush.device_name(request.META.get('HTTP_USER_AGENT')),
                                            shared=bool(request.data.get('shared')), verified=False)
    except ValueError:
        raise ApiError("Clé de l'appareil invalide")
    return Response(web_sessions.state(session))


@api_view(['POST'])
@handle_errors
def my_sessions(request: Request) -> Response:
    """Appareils connectes au web (reglages) : {"user", "action"} : "list" (defaut), "revoke" {"id"} (deconnecte cet
    appareil), "revoke_others" (tous sauf celui-ci)."""
    user = badge_user(request)
    current = web_session(user, (request.data.get('user') or {}).get('session'))
    current_id = current.pk if current is not None else ''
    action = str(request.data.get('action') or 'list')
    by = f'{SOURCE_VERIFIED}:{user.matricule}'
    if action == 'revoke':
        session = user.web_sessions.filter(pk=str(request.data.get('id') or '')).first()
        if session is None:
            raise ApiError("Appareil introuvable (déjà déconnecté ?)", status.HTTP_404_NOT_FOUND)
        session.delete()
        journal.record(OperationKind.USER, by, f'{user} ({user.matricule}) a déconnecté du web : {session.device}',
                       matricule=user.matricule)
    elif action == 'revoke_others':
        count, _ = user.web_sessions.exclude(pk=current_id).delete()
        if count:
            journal.record(OperationKind.USER, by, f'{user} ({user.matricule}) a déconnecté du web ses autres '
                           f'appareils ({count})', matricule=user.matricule)
    elif action != 'list':
        raise ApiError('action : list, revoke ou revoke_others')
    now = timezone.now()
    rows = [web_sessions.describe(session, current_id) for session in user.web_sessions.select_related('user')
            .order_by('-last_used') if web_sessions.end_reason(session, now) is None]
    return Response({'sessions': rows})
