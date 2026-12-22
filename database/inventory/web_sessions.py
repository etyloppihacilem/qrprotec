# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          web_sessions.py
#       -\-    _|__
#        |\___/  . \        Created on 02 Dec. 2026 at 11:10
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Connexions du front web liees a l'appareil (Hippolyte, 2026-12-02).

Avant : le navigateur gardait dans localStorage la cle de la carte (valable un an) ou un jeton de session (12 h), lisibles
par n'importe quel script de la page et utilisables depuis n'importe quel autre appareil une fois copies.

Maintenant, a la connexion, le navigateur cree une paire de cles ECDSA P-256 *non exportable* (WebCrypto, gardee dans
IndexedDB : le script peut s'en servir mais jamais la lire) et envoie la cle publique (`device_key`). Le serveur ouvre
une WebSession liee a cette cle. Le navigateur ne garde que l'identifiant de la session (pas un secret) ; toutes les
10 min il demande un jeton court (15 min, `session` des identifiants, comme avant) en signant
« qrprotec-session:<id>:<heure en ms> » avec sa cle. Un jeton copie ne vaut que quelques minutes, et l'identifiant
copie ne sert a rien sans la cle.

Durees (reglables dans les Regles du serveur, ServerSettings.web_session_*) :
- passkey, ou carte + PIN : 30 jours sans utilisation, 90 jours au plus ;
- nom (ou matricule) + PIN : 7 jours sans utilisation, 30 jours au plus ;
- carte seule : tant que le badge est valable (comme avant) ;
- QR code de depannage du TECH : 24 h ;
- « Web partagé » : en plus, 1 h sans utilisation (le front deconnecte deja apres 1 h sans geste).
L'outil de debug du web (QR de depannage, cartes d'invites, codes des etiquettes, passkeys) et le deblocage d'un PIN
redemandent le PIN (ou la passkey) toutes les 12 h : `verified_until` (views.common.badge_user, `sensitive`). Le reste
de la gestion et de l'admin ne redemande rien (Hippolyte, 2026-12-02).

Renouveler le badge, bloquer le PIN ou desactiver le compte coupe toutes les sessions, comme pour les jetons du poste.
Le poste (kiosk, ou poste distant avec sa cle de front) garde les jetons de 12 h de sessions.py.
"""

from __future__ import annotations

import base64
import binascii
import secrets
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from django.core import signing
from django.db.models import Q
from django.utils import timezone

from .models import Secouristes, ServerSettings, WebSession

if TYPE_CHECKING:
    from collections.abc import Mapping

ACCESS_SALT = 'qrprotec.web-access'
ACCESS_MAX_AGE = 15 * 60           # jeton court, redemande toutes les 10 min par le front
VERIFIED_HOURS = 12                 # PIN ou passkey redemandes pour l'outil de debug
PROOF_WINDOW_MS = 5 * 60 * 1000     # ecart accepte entre l'heure signee et celle du serveur
SHARED_IDLE_SECONDS = 3600          # « Web partagé » : 1 h sans utilisation
TEMP_HOURS = 24                     # QR code de depannage du TECH
PASSKEY_QR_HOURS = 12               # carte temporaire du telephone (QR code passkey), web partage seulement
MAX_SESSIONS_PER_USER = 20          # au-dela, les plus anciennes sont fermees
PROOF_PREFIX = 'qrprotec-session:'

# moyens de connexion du web (sessions.AUTH_METHODS) : PIN ou passkey verifies a la connexion
STRONG_METHODS = ('card_pin', 'passkey')
PIN_METHODS = ('name_pin', 'matricule_pin')
VERIFIED_METHODS = STRONG_METHODS + PIN_METHODS
WEB_METHODS = ('card', 'temp_qr', 'passkey_qr') + VERIFIED_METHODS


class SessionEnded(Exception):
    """Session web finie (expiree, fermee, badge renouvele...) : le front deconnecte avec ce message."""


class ProofRetry(Exception):
    """Preuve deja vue ou plus ancienne que la derniere acceptee (deux onglets en meme temps) : a refaire."""


def load_device_key(value: Any) -> ec.EllipticCurvePublicKey | None:
    """Cle publique de l'appareil (SPKI DER en base64, exportKey('spki') de WebCrypto), P-256 seulement."""
    if not isinstance(value, str) or not value or len(value) > 400:
        return None
    try:
        key = serialization.load_der_public_key(base64.b64decode(value, validate=True))
    except (ValueError, binascii.Error, TypeError):
        return None
    if not isinstance(key, ec.EllipticCurvePublicKey) or not isinstance(key.curve, ec.SECP256R1):
        return None
    return key


def lifetime(method: str, settings_row: ServerSettings) -> tuple[timedelta | None, timedelta | None]:
    """(inactivite maximale, duree maximale) d'une session ouverte par ce moyen. None : pas de limite."""
    if method == 'card':
        return None, None
    if method == 'temp_qr':
        return None, timedelta(hours=TEMP_HOURS)
    if method == 'passkey_qr':
        return None, timedelta(hours=PASSKEY_QR_HOURS)
    if method in STRONG_METHODS:
        return (timedelta(days=settings_row.web_session_strong_idle_days),
                timedelta(days=settings_row.web_session_strong_max_days))
    return timedelta(days=settings_row.web_session_pin_idle_days), timedelta(days=settings_row.web_session_pin_max_days)


def open_filter(prefix: str = '', now: datetime | None = None) -> Q:
    """Sessions pas encore expirees (fin absolue ni inactivite), `prefix` : chemin depuis un autre modele."""
    now = now or timezone.now()
    return ((Q(**{f'{prefix}expires__isnull': True}) | Q(**{f'{prefix}expires__gt': now}))
            & (Q(**{f'{prefix}idle_expires__isnull': True}) | Q(**{f'{prefix}idle_expires__gt': now})))


def _purge(now: datetime) -> None:
    """Sessions finies : effacees a chaque nouvelle connexion (rien a garder, le journal note les connexions)."""
    WebSession.objects.filter(Q(expires__lt=now) | Q(idle_expires__lt=now)).delete()


def open_session(user: Secouristes, method: str, device_key: str, device: str = '', shared: bool = False,
                 verified: bool | None = None) -> WebSession:
    """Nouvelle session web liee a la cle de l'appareil. ValueError si la cle n'est pas une cle P-256 valable.
    `verified` : PIN ou passkey verifies a l'instant (par defaut : selon le moyen de connexion)."""
    if load_device_key(device_key) is None:
        raise ValueError('cle de l\'appareil invalide')
    now = timezone.now()
    _purge(now)
    idle, longest = lifetime(method, ServerSettings.get())
    if shared:
        idle = min(idle, timedelta(seconds=SHARED_IDLE_SECONDS)) if idle else timedelta(seconds=SHARED_IDLE_SECONDS)
    expires = now + longest if longest else None
    if verified is None:
        verified = method in VERIFIED_METHODS
    session = WebSession.objects.create(
        id=secrets.token_urlsafe(18), user=user, method=method, public_key=device_key, key_suffix=user.key_hash[-8:],
        device=device[:64], shared=shared, created=now, last_used=now,
        idle_seconds=int(idle.total_seconds()) if idle else None, idle_expires=now + idle if idle else None,
        expires=expires, verified_until=_verified_until(now, expires) if verified else None)
    stale = list(user.web_sessions.order_by('-last_used').values_list('pk', flat=True)[MAX_SESSIONS_PER_USER:])
    if stale:
        WebSession.objects.filter(pk__in=stale).delete()
    return session


def _verified_until(now: datetime, expires: datetime | None) -> datetime:
    until = now + timedelta(hours=VERIFIED_HOURS)
    return min(until, expires) if expires else until


def end_reason(session: WebSession, now: datetime | None = None) -> str | None:
    """Pourquoi la session ne vaut plus (message pour la personne), None si elle vaut encore."""
    now = now or timezone.now()
    user = session.user
    if not user.access_valid():
        return 'Compte désactivé ou badge expiré : voyez le TECH.'
    if session.key_suffix != user.key_hash[-8:]:
        return 'Votre carte a été renouvelée : reconnectez-vous.'
    if user.pin_blocked is not None:
        return 'Code PIN bloqué : reconnectez-vous avec votre carte.'
    if session.expires is not None and session.expires <= now:
        return 'Connexion expirée : reconnectez-vous.'
    if session.idle_expires is not None and session.idle_expires <= now:
        return 'Connexion expirée après une longue période sans utilisation : reconnectez-vous.'
    return None


def access_token(session: WebSession) -> str:
    """Jeton court des identifiants {"matricule", "session"} : meme forme que sessions.session_token, plus `s`."""
    data: dict[str, Any] = {'m': session.user.matricule, 'k': session.key_suffix, 's': session.pk, 'a': session.method}
    if session.method == 'passkey':
        data['pk'] = 1
    return signing.dumps(data, salt=ACCESS_SALT)


def access_data(token: str | None) -> dict[str, Any] | None:
    """Contenu d'un jeton court valable (signature et 15 min), None sinon. La session est verifiee a part (alive)."""
    try:
        data = signing.loads(str(token or ''), salt=ACCESS_SALT, max_age=ACCESS_MAX_AGE)
    except signing.BadSignature:
        return None
    return data if isinstance(data, dict) and data.get('s') else None


def session_of(data: Mapping[str, Any], user: Secouristes) -> WebSession | None:
    """Session encore valable d'un jeton court de cet utilisateur, None si elle est finie ou fermee."""
    session = WebSession.objects.filter(pk=str(data.get('s') or ''), user=user).select_related('user').first()
    if session is None or end_reason(session) is not None:
        return None
    return session


def is_verified(session: WebSession, now: datetime | None = None) -> bool:
    """PIN ou passkey verifies il y a moins de 12 h."""
    return session.verified_until is not None and session.verified_until > (now or timezone.now())


def verified_within(session: WebSession, delay: timedelta, now: datetime | None = None) -> bool:
    """PIN ou passkey verifies il y a moins de `delay` (action sensible du bureau, views.common.desk_sensitive).
    L'heure de la verification se deduit de `verified_until` (elle + VERIFIED_HOURS) ; ramenee a la fin de la session,
    elle n'est plus connue : on redemande."""
    now = now or timezone.now()
    until = session.verified_until
    if until is None or until <= now or (session.expires is not None and until >= session.expires):
        return False
    return until - timedelta(hours=VERIFIED_HOURS) >= now - delay


def verify(session: WebSession) -> None:
    """PIN ou passkey verifies a l'instant : outil de debug pour 12 h de plus (sans depasser la fin de la session)."""
    session.verified_until = _verified_until(timezone.now(), session.expires)
    session.save(update_fields=['verified_until'])


def proof_message(session_id: str, at: int) -> bytes:
    return f'{PROOF_PREFIX}{session_id}:{at}'.encode()


def _signature(value: Any) -> bytes | None:
    """Signature WebCrypto (r || s, 64 octets, base64url) en DER pour `cryptography`."""
    if not isinstance(value, str) or len(value) > 200:
        return None
    try:
        raw = base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))
    except (ValueError, binascii.Error):
        return None
    if len(raw) != 64:
        return None
    return encode_dss_signature(int.from_bytes(raw[:32], 'big'), int.from_bytes(raw[32:], 'big'))


def check_proof(session: WebSession, at: Any, signature: Any, now_ms: int | None = None) -> bool:
    """Signature de « qrprotec-session:<id>:<at> » par la cle de l'appareil, `at` a moins de 5 min de l'heure du
    serveur (le front corrige l'ecart de son horloge avec server_time)."""
    if not isinstance(at, int) or isinstance(at, bool):
        return False
    now_ms = int(timezone.now().timestamp() * 1000) if now_ms is None else now_ms
    if abs(now_ms - at) > PROOF_WINDOW_MS:
        return False
    key = load_device_key(session.public_key)
    der = _signature(signature)
    if key is None or der is None:
        return False
    try:
        key.verify(der, proof_message(session.pk, at), ec.ECDSA(hashes.SHA256()))
    except InvalidSignature:
        return False
    return True


def refresh(session_id: Any, at: Any, signature: Any) -> WebSession:
    """Session prouvee par l'appareil : utilisation notee (inactivite repoussee). SessionEnded si elle est finie ou
    si la signature ne correspond pas a sa cle, ProofRetry si la preuve a deja servi."""
    session = WebSession.objects.filter(pk=str(session_id or '')[:32]).select_related('user').first()
    if session is None:
        raise SessionEnded('Vous avez été déconnecté de cet appareil : reconnectez-vous.')
    reason = end_reason(session)
    if reason:
        session.delete()
        raise SessionEnded(reason)
    if not check_proof(session, at, signature):
        raise SessionEnded('Connexion de cet appareil non reconnue : reconnectez-vous.')
    now = timezone.now()
    idle_expires = now + timedelta(seconds=session.idle_seconds) if session.idle_seconds else None
    # une preuve ne sert qu'une fois : heure strictement plus recente que la derniere acceptee
    if not WebSession.objects.filter(pk=session.pk, last_proof__lt=at).update(last_proof=at, last_used=now,
                                                                             idle_expires=idle_expires):
        raise ProofRetry()
    session.last_proof, session.last_used, session.idle_expires = at, now, idle_expires
    return session


def state(session: WebSession) -> dict[str, Any]:
    """Ce que le front garde de sa session (et le jeton court du moment)."""
    return {
        'session': access_token(session),
        'device_session': {
            'id': session.pk,
            'method': session.method,
            'expires': session.expires.isoformat() if session.expires else None,
            'idle_days': round(session.idle_seconds / 86400, 2) if session.idle_seconds else None,
            'verified_until': session.verified_until.isoformat() if session.verified_until else None,
            'ttl': ACCESS_MAX_AGE,
            'server_time': int(timezone.now().timestamp() * 1000),
        },
    }


def describe(session: WebSession, current: str = '') -> dict[str, Any]:
    """Ligne de la liste « Appareils connectés » des reglages web."""
    from .sessions import AUTH_METHODS
    return {
        'id': session.pk,
        'device': session.device or 'Appareil inconnu',
        'method': AUTH_METHODS.get(session.method, session.method),
        'created': session.created.isoformat(),
        'last_used': session.last_used.isoformat(),
        'expires': session.expires.isoformat() if session.expires else None,
        'shared': session.shared,
        'current': session.pk == current,
    }
