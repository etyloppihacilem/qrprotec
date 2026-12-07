# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          debug_codes.py
#       -\-    _|__
#        |\___/  . \        Created on 30 Oct. 2026 at 15:30
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Outil de debug des codes (front web, admins seulement) : contenu de toutes les etiquettes que le poste a pu
imprimer, pour les reafficher a l'ecran et les scanner a la douchette.

Items (QR de l'URL, QR reduit ou code-barres de l'iid court, version taches), lots (etiquette publique, etiquette
cle, scelle et etiquette d'ouverture du scelle en cours, etiquettes de comptage des items comptes), paquets scelles. Jamais les badges
ni les liens de deblocage de PIN : ce sont des identifiants de personnes. Les secouristes sont listes (nom court)
pour leur creer a la demande un QR code de connexion temporaire (views.debug_temp_login), jamais leur badge.
Les codes en adresse portent la marque debug=1 (debug_url) : une vérif ou l'un d'eux est scanne est une vérif de test.
"""

from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlsplit

from django.db.models import Q
from django.utils import timezone

from . import serializers as ser
from . import services
from .idendity import short_names
from .models import (
    MAINTENANCE, Items, LabelStyle, Lots, Role, SealedPacks, Secouristes, ServerSettings, lot_code, pack_code,
)
from .models import item_code as printed_iid

if TYPE_CHECKING:
    from .services import LotPreload


# Marque des codes affiches par l'outil de debug (adresse ...&debug=1) : un tel code scanne pendant une verif la
# marque (Verifs.debug_scan), invalide dans le rapport d'etat date. Le front web et le poste lisent le code comme
# l'etiquette imprimee ; seuls les codes en adresse la portent (le QR reduit et le code-barres d'un item ne sont que
# son iid court, sans place pour une marque).
DEBUG_PARAM = 'debug'


def debug_url(code: str) -> str:
    """Code d'une etiquette marque comme affiche par l'outil de debug ; un iid seul reste tel quel."""
    if '?' not in code:
        return code
    return f'{code}&{DEBUG_PARAM}=1'


def debug_marked(code: str) -> bool:
    """Code scanne venu de l'outil de debug (debug_url)."""
    if '?' not in code:
        return False
    return parse_qs(urlsplit(code).query).get(DEBUG_PARAM, [''])[0] == '1'


def item_code(item: Items) -> str:
    """Contenu du code imprime sur l'etiquette de l'item, d'apres le style de son type (voir LabelStyle), marque
    comme venu du debug (debug_url)."""
    item_type = item.pack.item_type
    short = printed_iid(item.iid)
    if item_type.label_style != LabelStyle.QR:
        return short  # QR reduit et code-barres : l'iid court seul
    return debug_url(ser.public_url('task' if item_type.tasks else 'item', id=short))


SOON_DAYS = 30  # peremption proche : mention orange


def item_alerts(item: Items, today: date) -> list[dict[str, str]]:
    """Mentions en couleur du lecteur de debug, pour savoir ce que l'on scanne pendant un test : `bad` (rouge) =
    invalide, a remplacer (Items.needs_replacement) ; `warn` (orange) = a surveiller. Le statut (sorti, disparu...)
    est ajoute par le front.
    Jamais qui a desactive ou signale (pas de matricule dans le catalogue)."""
    alerts: list[dict[str, str]] = []
    item_type = item.pack.item_type
    peremption = item.pack.peremption
    if peremption is not None and peremption < today:
        alerts.append({'level': 'bad', 'text': 'Périmé'})
    elif peremption is not None and (peremption - today).days <= SOON_DAYS:
        days = (peremption - today).days
        alerts.append({'level': 'warn', 'text': "Périme aujourd'hui" if days == 0 else
                       f"Périme dans {days} jour{'s' if days > 1 else ''}"})
    if item.disabled:
        alerts.append({'level': 'bad', 'text': 'Désactivé' + (f' : {item.disabled_reason}' if item.disabled_reason else '')})
    if item.unusable:
        alerts.append({'level': 'bad', 'text': 'Signalé inutilisable'})
    elif item.reported:
        alerts.append({'level': 'warn', 'text': 'Signalé'})
    for kind, fields in MAINTENANCE.items():
        if item.maintenance_late(kind, today):
            usable = getattr(item_type, fields['usable'])
            alerts.append({'level': 'warn' if usable else 'bad',
                           'text': fields['late'].capitalize() + ('' if usable else ' (inutilisable)')})
    return alerts


def item_row(item: Items, today: date | None = None) -> dict[str, Any]:
    item_type = item.pack.item_type
    return {
        'iid': item.iid,
        'short': printed_iid(item.iid),
        'type': item_type.type,
        'type_name': item_type.name,
        'peremption': ser._date(item.pack.peremption),
        'status': item.status,
        'disabled': item.disabled,
        'lot': item.location_id or '',
        'pack': item.sealed_pack_id or '',
        'style': item_type.label_style,
        'tasks': bool(item_type.tasks),
        'code': item_code(item),
        'alerts': item_alerts(item, today or timezone.localdate()),
        'missed': item.missed_verifs,  # verifs consecutives sans le voir (bac a sable : l'app le croit encore la)
    }


def lot_codes(lot: Lots, virtual: bool = False) -> list[dict[str, str]]:
    """Etiquettes du lot : publique, cle (seule etiquette d'un rangement), scelle et ouverture du scelle en cours.
    Un lot de referentiel sans contenu a lui (services.virtual_lot, ex : le B+) n'a ni etiquette publique ni cle."""
    codes = []
    if not lot.storage and not virtual:
        codes.append({'kind': 'public', 'label': 'Étiquette publique',
                      'code': debug_url(ser.public_url('verif', lot=lot_code(lot.id)))})
    if not virtual:
        codes.append({'kind': 'key', 'label': 'Étiquette de rangement' if lot.storage else 'Étiquette clé',
                      'code': debug_url(ser.public_url('verif', lot=lot_code(lot.id), key=lot.verif_key))})
    if lot.is_sealed and lot.seal_code:
        codes.append({'kind': 'seal', 'label': 'Scellé',
                      'code': debug_url(ser.public_url('seal', lot=lot_code(lot.id), s=lot.seal_code))})
    if lot.is_sealed and lot.seal_open_code:
        codes.append({'kind': 'sealopen', 'label': 'Ouverture du scellé',
                      'code': debug_url(ser.public_url('unseal', lot=lot_code(lot.id), c=lot.seal_open_code))})
    return codes


def count_question(names: list[str], stock: bool) -> str:
    """Question imprimee sur l'etiquette de comptage, comme au poste (labels.cpp count_question) : « Combien de Sucres
    et de Gobelets ? », « Combien de Piles AA en stock ? »."""
    text = names[0] if len(names) == 1 else ', de '.join(names[:-1]) + ' et de ' + names[-1]
    return f"Combien de {text}{' en stock' if stock else ''} ?"


def count_codes(lot: Lots, preload: LotPreload | None = None) -> list[dict[str, Any]]:
    """Etiquettes de comptage collees dans le lot (serializers.count_labels) : une par emplacement pour un lot (scannee
    a la vérif comme un item, elle ouvre le compteur), une par type pour un rangement du stock (compte du stock)."""
    return [{
        'kind': 'stockcount' if label['stock'] else 'count',
        'question': count_question([row['name'] for row in label['types']], label['stock']),
        'location': label['location'],
        'types': [row['name'] for row in label['types']],
        'required': sum(row['required'] for row in label['types']),
        'code': debug_url(label['url']),
    } for label in ser.count_labels(lot, preload) if label['types']]


def lot_tree() -> list[tuple[Lots, int]]:
    """Tous les lots, actifs d'abord, en arbre (profondeur d'abord, freres par nom) : chaque lot suit son parent."""
    lots = list(Lots.objects.select_related('lot_type').all())
    by_parent: dict[str | None, list[Lots]] = {}
    known = {lot.id for lot in lots}
    for lot in lots:
        by_parent.setdefault(lot.parent_id if lot.parent_id in known else None, []).append(lot)
    for children in by_parent.values():
        children.sort(key=lambda lot: (not lot.active, lot.is_stock, lot.name.lower(), lot.id))
    rows, seen = [], set()

    def walk(lot: Lots, depth: int) -> None:
        if lot.id in seen:
            return
        seen.add(lot.id)
        rows.append((lot, depth))
        for child in by_parent.get(lot.id, []):
            walk(child, depth + 1)

    for lot in by_parent.get(None, []):
        walk(lot, 0)
    for lot in lots:  # cycle de parents (ne devrait pas arriver) : rien n'est oublie
        walk(lot, 0)
    return rows


def rescuers() -> list[dict[str, Any]]:
    """Secouristes qui peuvent recevoir un QR code de connexion temporaire : actifs, badge valide (ou passkey, qui
    remplace la carte : Secouristes.access_valid), pas admin."""
    users = list(Secouristes.objects.filter(active=True, guest=False)
                 .filter(Q(key_expires__gte=timezone.localdate()) | Q(passkeys__isnull=False)).distinct()
                 .exclude(role=Role.ADMIN))
    names = short_names((user.matricule, user.prenom, user.nom) for user in Secouristes.objects.all())
    rows = [{'matricule': user.matricule, 'name': names.get(user.matricule, user.prenom), 'fonction': user.fonction,
             'pin_blocked': user.pin_blocked is not None} for user in users]
    return sorted(rows, key=lambda row: row['name'].lower())


def lot_row(lot: Lots, depth: int, preload: LotPreload | None = None) -> dict[str, Any]:
    virtual = services.virtual_lot(lot)
    return {
        'id': lot.id,
        'name': lot.name,
        'type_name': lot.lot_type.name,
        'parent': lot.parent_id or '',
        'depth': depth,
        'storage': lot.storage,
        'stock': lot.is_stock,
        'active': lot.active,
        'sealed': lot.is_sealed,
        'seal_number': lot.seal_number,
        'virtual': virtual,  # referentiel sans etiquette, verifie par ses sacs
        'hidden': services.hidden_in_verif(lot),  # absent de la vérif en cascade, ses sous-lots sont dans son parent
        'codes': lot_codes(lot, virtual),
        'counts': count_codes(lot, preload),
        'needs': lot_needs(lot, preload),
    }


def lot_needs(lot: Lots, preload: LotPreload | None = None) -> list[dict[str, Any]]:
    """Contenu attendu du lot (services.lot_requirements) pour le bac a sable : une ligne par type, avec ce que chaque
    sous-type remplit d'un attendu a unites ou d'un type parent (fills, comme les vérifs)."""
    return [{
        'type': row.item_type_id,
        'name': row.item_type.name,
        'quantity': row.quantity,
        'location': row.location or '',
        'optional': row.optional,
        'unit': row.unit or '',
        'fills': dict(row.fills),
    } for row in services.lot_requirements(lot, preload)]


def catalog() -> dict[str, Any]:
    """Codes de toutes les etiquettes, seulement quand le debug des etiquettes est active dans les reglages du serveur
    (ServerSettings.lot_sandbox, coche au poste) : sinon ni lots, ni items, ni paquets (onglet Étiquettes et bac a
    sable vides), seulement les secouristes de la connexion de depannage (onglet Cartes)."""
    if not ServerSettings.get().lot_sandbox:
        return {'codes': False, 'lots': [], 'items': [], 'packs': [], 'users': rescuers()}
    items = list(Items.objects.select_related('pack__item_type')
                 .order_by('pack__item_type__name', 'pack__peremption', 'iid'))
    today = timezone.localdate()
    tree = lot_tree()
    preload = services.LotPreload([lot for lot, _depth in tree])  # exigences de tous les lots en quelques requetes
    return {
        'codes': True,
        'lots': [lot_row(lot, depth, preload) for lot, depth in tree],
        'items': [item_row(item, today) for item in items],
        'packs': [{
            'id': pack.id,
            'type_name': pack.item_type.name,
            'peremption': ser._date(pack.peremption),
            'count': pack.count,
            'opened': pack.opened is not None,
            'expired': pack.peremption is not None and pack.peremption < today,
            'code': debug_url(ser.public_url('pack', id=pack_code(pack.id))),
        } for pack in SealedPacks.objects.select_related('item_type').order_by('opened', '-created')],
        'users': rescuers(),
    }
