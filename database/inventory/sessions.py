# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          sessions.py
#       -\-    _|__
#        |\___/  . \        Created on 11 Oct. 2026 at 13:30
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Jetons de session des secouristes (reponse de /api/auth/ et de /api/auth/name/).

Le front web et le poste renvoient ce jeton au lieu de redemander le PIN. Apres une connexion par nom et PIN, le
telephone n'a pas la cle du badge : le jeton la remplace dans les identifiants {"matricule", "session"}.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import struct
import time
from typing import TYPE_CHECKING, Any

from django.conf import settings
from django.core import signing

from . import web_sessions
from .models import Secouristes, WebSession

if TYPE_CHECKING:
    from rest_framework.request import Request

SESSION_SALT = 'qrprotec.session'
SESSION_MAX_AGE = 12 * 3600  # jeton de session apres verification du PIN
# Connexion de depannage (QR code temporaire montre par un admin a un secouriste qui a oublie sa carte) : le QR code
# vaut 1h apres sa creation, la session qu'il ouvre sur le telephone 24h
TEMP_LOGIN_SALT = 'qrprotec.temp-login'
TEMP_LOGIN_MAX_AGE = 3600
# Connexion passee a un autre navigateur du meme telephone (Hippolyte, 2026-12-06) : « Ouvrir dans Chrome / Safari »
# pour installer l'appli. Lien a usage unique, valable 5 min, lie au badge et a la session web d'origine.
HANDOFF_SALT = 'qrprotec.handoff'
HANDOFF_MAX_AGE = 300
TEMP_SESSION_SALT = 'qrprotec.temp-session'
TEMP_SESSION_MAX_AGE = 24 * 3600
# QR code de connexion au poste montre par le telephone d'un secouriste connecte au web avec sa passkey (Hippolyte,
# 2026-11-27) : a la connexion, le serveur lui remet une cle OTP valable autant que la session web ; le telephone en
# tire un code toutes les 30 s, meme hors connexion (TOTP, RFC 6238). Le QR code badge?m=...&o=ID&c=CODE ouvre une
# session normale sur le poste. Le code precedent marche encore 10 s (scan juste avant le changement).
POSTE_OTP_SALT = 'qrprotec.poste-otp'
POSTE_OTP_STEP = 30
POSTE_OTP_GRACE = 10
POSTE_OTP_DIGITS = 6


# Moyens de connexion, gardes dans le jeton de session (`a`) et notes au journal des operations (details.auth)
AUTH_METHODS = {
    'card': 'carte',
    'card_pin': 'carte + PIN',
    'name_pin': 'nom + PIN',
    'matricule_pin': 'matricule + PIN',
    'temp_qr': 'QR code de dépannage du TECH',
    'passkey': 'passkey',
    'passkey_qr': 'QR code du téléphone (passkey)',
    'passkey_browser': 'passkey (navigateur de l\'ordinateur)',
    'setup': 'création du premier administrateur',
}


def session_token(user: Secouristes, temporary: bool = False, passkey: bool = False, method: str = '') -> str:
    # lie au badge courant : renouveler le badge invalide les sessions. `pk` : session ouverte avec une passkey (le
    # web a alors une cle OTP pour le QR code de connexion au poste, voir poste_otp). `a` : moyen de connexion (AUTH_METHODS), pour le journal
    data = {'m': user.matricule, 'k': user.key_hash[-8:]}
    if passkey:
        data['pk'] = 1
    if method:
        data['a'] = method
    return signing.dumps(data, salt=TEMP_SESSION_SALT if temporary else SESSION_SALT)


def session_method(token: str) -> str | None:
    """Moyen de connexion d'un jeton de session valide ('' : jeton d'avant ce suivi), None si le jeton est invalide."""
    data = _session_data(token)
    return None if data is None else str(data.get('a') or '')


def auth_label(request: Request | None) -> str:
    """Moyen d'authentification d'une requete, pour le journal des operations : « Web : passkey », « Poste principal :
    carte + PIN », « Poste distant (clé API « Borne B ») : nom + PIN ». '' sans requete ni personne connectee."""
    if request is None:
        return ''
    method = getattr(request, 'qrprotec_auth', None)  # connexion en cours (journal ecrit pendant /api/auth/...)
    front = getattr(request, 'qrprotec_local', False)
    if method is None:
        if front:
            method = session_method(request.META.get('HTTP_X_QRPROTEC_SESSION', ''))
        else:
            try:
                credentials = request.data.get('user') if hasattr(request, 'data') else None
            except Exception:  # corps illisible : pas de moyen de connexion  # noqa: BLE001
                credentials = None
            if isinstance(credentials, dict):
                token = credentials.get('session')
                method = session_method(token) if token else None
                if not method and credentials.get('key'):
                    method = 'card'  # cle du badge envoyee avec la requete
    if method is None:
        return ''
    label = AUTH_METHODS.get(method, 'session ouverte avant le suivi des connexions')
    if not front:
        return f'Web : {label}'
    name = getattr(request, 'qrprotec_front', '')
    return f'Poste distant (clé API « {name} ») : {label}' if name else f'Poste principal : {label}'


def passkey_session(user: Secouristes, token: str) -> bool:
    """Jeton de session valide de cet utilisateur, ouvert avec une passkey ?"""
    data = _session_data(token)
    return data is not None and data.get('pk') == 1 and session_valid(user, token)


def _session_data(token: str | None) -> dict[str, Any] | None:
    """Contenu d'un jeton de session (normale 12h, ou de depannage 24h, ou jeton court d'une session web liee a
    l'appareil, voir web_sessions.py), None s'il est invalide ou expire."""
    for salt, max_age in ((SESSION_SALT, SESSION_MAX_AGE), (TEMP_SESSION_SALT, TEMP_SESSION_MAX_AGE)):
        try:
            return signing.loads(str(token or ''), salt=salt, max_age=max_age)
        except signing.BadSignature:
            continue
    return web_sessions.access_data(token)


def temp_login_token(user: Secouristes) -> str:
    """Jeton du QR code de connexion de depannage (1h), lie au badge courant comme les sessions."""
    return signing.dumps({'m': user.matricule, 'k': user.key_hash[-8:]}, salt=TEMP_LOGIN_SALT)


def handoff_token(user: Secouristes, session: WebSession) -> str:
    """Jeton du lien qui passe la connexion de cette session web a un autre navigateur (5 min, une seule fois)."""
    return signing.dumps({'m': user.matricule, 'k': user.key_hash[-8:], 's': session.pk, 'n': secrets.token_urlsafe(9)},
                         salt=HANDOFF_SALT)


def handoff_data(matricule: str, token: str) -> tuple[Secouristes, WebSession, str] | None:
    """(secouriste, session web d'origine encore valable, nonce) d'un lien de passage valide, None sinon. Le nonce
    sert a n'accepter le lien qu'une fois (cache, voir views.public.auth_handoff)."""
    try:
        data = signing.loads(str(token or ''), salt=HANDOFF_SALT, max_age=HANDOFF_MAX_AGE)
    except signing.BadSignature:
        return None
    user = Secouristes.objects.filter(matricule=str(data.get('m', ''))[:16]).first()
    if (user is None or user.matricule != str(matricule or '') or data.get('k') != user.key_hash[-8:]
            or not user.access_valid() or user.pin_blocked is not None):
        return None
    session = web_sessions.session_of({'s': data.get('s')}, user)
    if session is None or session.shared:
        return None
    return user, session, str(data.get('n') or '')


def temp_login_data(token: str) -> dict[str, Any] | None:
    """Contenu d'un jeton de QR code de connexion de depannage valide (1h), None sinon."""
    try:
        return signing.loads(str(token or ''), salt=TEMP_LOGIN_SALT, max_age=TEMP_LOGIN_MAX_AGE)
    except signing.BadSignature:
        return None


def _poste_otp_secret(nonce: str) -> bytes:
    """Cle OTP d'une connexion passkey : tiree de la cle secrete du serveur, rien a garder dans la base."""
    return hmac.new(settings.SECRET_KEY.encode(), b'qrprotec.poste-otp:' + nonce.encode(), hashlib.sha256).digest()


def totp(secret: bytes, step: int) -> str:
    """Code a 6 chiffres de la periode `step` (RFC 6238 / RFC 4226, HMAC-SHA1), comme le telephone le calcule."""
    digest = hmac.new(secret, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return str(value % 10 ** POSTE_OTP_DIGITS).zfill(POSTE_OTP_DIGITS)


def poste_otp(user: Secouristes, until: float | None = None) -> dict[str, Any]:
    """Cle OTP remise a une connexion passkey : `id` (jeton signe, lie au badge, valable 12 h, ou jusqu'a `until`
    (timestamp) : fin de la verification de la passkey d'une session web), `secret` (base64url, pour le telephone) et
    de quoi calculer les codes hors connexion."""
    nonce = secrets.token_urlsafe(9)
    now = time.time()
    end = min(until, now + SESSION_MAX_AGE) if until is not None else now + SESSION_MAX_AGE
    key_id = signing.dumps({'m': user.matricule, 'k': user.key_hash[-8:], 'o': nonce, 'e': int(end)},
                           salt=POSTE_OTP_SALT)
    return {
        'id': key_id,
        'secret': base64.urlsafe_b64encode(_poste_otp_secret(nonce)).decode().rstrip('='),
        'step': POSTE_OTP_STEP,
        'digits': POSTE_OTP_DIGITS,
        'server_time': int(now * 1000),  # le telephone corrige l'ecart de son horloge
        'expires': int(end * 1000),
    }


def poste_otp_check(matricule: str, key_id: str, code: str,
                    now: float | None = None) -> tuple[Secouristes, str, int] | None:
    """Utilisateur, nonce et periode d'un code OTP valable (cle de moins de 12 h, meme badge, passkey toujours
    enregistree, PIN non bloque) : periode en cours, la precedente pendant ses 10 premieres secondes de retard, la
    suivante 10 s avant son debut (horloge du telephone en avance). None sinon. L'usage unique est verifie par
    l'appelant (views.public.auth_temp)."""
    try:
        data = signing.loads(str(key_id or ''), salt=POSTE_OTP_SALT, max_age=SESSION_MAX_AGE)
    except signing.BadSignature:
        return None
    code = str(code or '')
    nonce = str(data.get('o') or '')
    if not nonce or len(code) != POSTE_OTP_DIGITS or not code.isdigit():
        return None
    if isinstance(data.get('e'), int) and (time.time() if now is None else now) > data['e']:
        return None  # passkey verifiee il y a plus de 12 h (session web liee a l'appareil)
    user = Secouristes.objects.filter(matricule=str(data.get('m', ''))[:16]).first()
    if (user is None or user.matricule != str(matricule or '') or data.get('k') != user.key_hash[-8:]
            or not user.access_valid() or user.pin_blocked is not None or not user.passkeys.exists()):
        return None
    now = time.time() if now is None else now
    current = int(now // POSTE_OTP_STEP)
    steps = [current]
    if now - current * POSTE_OTP_STEP < POSTE_OTP_GRACE:
        steps.append(current - 1)
    if (current + 1) * POSTE_OTP_STEP - now < POSTE_OTP_GRACE:
        steps.append(current + 1)
    secret = _poste_otp_secret(nonce)
    for step in steps:
        if hmac.compare_digest(totp(secret, step), code):
            return user, nonce, step
    return None


def temp_login_user(matricule: str, token: str) -> Secouristes | None:
    """Secouriste d'un QR code de depannage valide (moins d'1h, meme badge, PIN non bloque), None sinon."""
    data = temp_login_data(token)
    if data is None:
        return None
    user = Secouristes.objects.filter(matricule=str(data.get('m', ''))[:16]).first()
    if (user is None or user.matricule != str(matricule or '') or data.get('k') != user.key_hash[-8:]
            or not user.access_valid() or user.pin_blocked is not None):
        return None
    return user


def session_user(token: str) -> Secouristes | None:
    """Utilisateur d'un jeton de session valide (badge valide, PIN non bloque), None sinon."""
    data = _session_data(token)
    if data is None:
        return None
    user = Secouristes.objects.filter(matricule=str(data.get('m', ''))).first()
    if user is None or not user.access_valid() or not session_valid(user, token):
        return None
    return user


def session_valid(user: Secouristes, token: str | None) -> bool:
    data = _session_data(token)
    if data is None:
        return False
    # un PIN bloque coupe aussi les sessions deja ouvertes
    if not (data.get('m') == user.matricule and data.get('k') == user.key_hash[-8:] and user.pin_blocked is None):
        return False
    # jeton court du web : sa session (WebSession) doit etre encore ouverte
    return 's' not in data or web_sessions.session_of(data, user) is not None


def web_session(user: Secouristes, token: str | None) -> WebSession | None:
    """Session web liee a l'appareil d'un jeton court valable de cet utilisateur, None pour tout autre jeton."""
    data = web_sessions.access_data(token)
    if data is None or data.get('m') != user.matricule or data.get('k') != user.key_hash[-8:]:
        return None
    return web_sessions.session_of(data, user)


def session_verified(user: Secouristes, token: str | None) -> bool:
    """Jeton de session qui vaut verification du PIN (ou de la passkey) : jeton du poste valable (12 h depuis le PIN),
    ou session web dont le PIN ou la passkey ont ete verifies il y a moins de 12 h."""
    if not session_valid(user, token):
        return False
    session = web_session(user, token)
    if session is not None:
        return web_sessions.is_verified(session)
    return web_sessions.access_data(token) is None


def passkey_verified(user: Secouristes, token: str | None) -> bool:
    """Passkey verifiee il y a moins de 12 h par ce jeton : session web liee a l'appareil ouverte avec une passkey et
    confirmee depuis moins de 12 h, ou jeton de session passkey de 12 h (avant les sessions liees a l'appareil). Vaut
    validation d'une demande de connexion d'un poste (QR code scanne dans l'appli, Hippolyte, 2026-12-06)."""
    if not session_valid(user, token) or not user.passkeys.exists():
        return False
    session = web_session(user, token)
    if session is not None:
        return session.method == 'passkey' and web_sessions.is_verified(session)
    return passkey_session(user, str(token or ''))


def credentials_user(credentials: str | dict[str, str] | None) -> Secouristes | None:
    """Secouriste d'identifiants {"matricule", "key"} (badge) ou {"matricule", "session"} (jeton de connexion, seul
    identifiant du telephone apres une connexion par nom et PIN). None s'ils ne sont pas valides."""
    if not isinstance(credentials, dict):
        return None
    user = Secouristes.objects.filter(matricule=str(credentials.get('matricule', ''))[:16]).first()
    if user is None:
        return None
    if user.check_key(credentials.get('key')):
        return user
    token = credentials.get('session')
    if token and user.access_valid() and session_valid(user, token):
        return user
    return None
