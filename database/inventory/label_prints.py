# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          label_prints.py
#       -\-    _|__
#        |\___/  . \        Created on 07 Nov. 2026 at 11:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Impressions demandees au poste depuis ailleurs, lancees dans sa fenetre « Impressions en attente » (voir
models.LabelPrint).

- Web (gestion et admins, Gestion de la TECH, bouton +) : nouvelles etiquettes d'items d'un type existant, nombre,
  peremption si le type est perissable. « Lancer l'impression » cree les items (reception au nom de qui les a
  demandes) puis imprime.
- Web (gestion et admins, fiche d'un paquet ferme) : etiquettes des items du paquet qu'on ouvre (items deja crees a
  la reception), ou son etiquette de paquet ouvert (paquet pre-etiquete, voir packs.py).
- Web (gestion et admins, compte rendu d'une vérif complete d'un lot a scelle obligatoire) : les deux etiquettes du
  nouveau scelle (scelle et ouverture). Le lot est scelle a l'impression (send_seal_labels, print_now).
- Web bureau (/bureau, gestion et admins connectes par passkey, views/bureau_prints.py) : ce que le web ne sait pas
  rendre (modeles .qr du poste), rendu par le poste avec le meme code que ses boutons. Reimpression d'items existants
  (`reprint`), etiquettes d'un lot (`lot` : publique, cle, emplacements, comptage ; nouvelle cle a l'impression),
  carte de connexion d'un utilisateur (`card`, admins ; badge renouvele a l'impression). Cartes d'invites (`card`
  aussi, `options.guest`) : nouvelles cartes, reprise d'un numero ou reactivation avec une carte a son nom, faites a
  l'impression (la cle n'est jamais connue du web). Reception du bureau : etiquettes des items recus (`received`,
  items crees a la reception) et des paquets fermes (`packs`).
- Front d'un autre ordinateur (API distante) : « Imprimer » envoie les etiquettes deja rendues (images 1 bit), que le
  poste imprime telles quelles. Le poste est le poste principal : front de l'API locale du
  serveur, ou kiosk d'une autre machine dont la cle est marquee poste (FrontKey.poste, back sans kiosk).

La fenetre du poste s'ouvre d'elle-meme, meme sans personne de connecte. Une demande pas imprimee expire en 24h.

Files d'impression : une par personne qui demande (LabelPrint.queue), pour que chacun retrouve son ruban quand plusieurs
portables envoient en meme temps. Au poste, on choisit la file (ou on scanne son badge) et on n'imprime qu'elle. Les
admins voient les files de n'importe ou (web, autre ordinateur), les annulent ou les lancent a distance : le poste
imprime une file lancee a son prochain passage.

Le poste interroge la file toutes les 20 s ; apres une premiere demande, il recoit les suivantes en direct pendant
15 min par WebSocket (voir print_live.py) : chaque changement de la file le lui signale (live.changed()). Un autre
ordinateur dont la case « Imprimer automatiquement » est cochee envoie ses etiquettes deja lancees, sur le meme
WebSocket : imprimees aussitot par le poste, sans passer par sa fenetre.
"""

from __future__ import annotations

import base64
import binascii
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from . import datacache
from . import journal
from . import notifications
from .print_live import hub as live
from . import serializers as ser
from .idendity import SOURCE_VERIFIED, format_identity_verified, identity_name, short_name
from . import packs
from .models import (
    STOCK_LOT_TYPE, ItemsPacks, Items, ItemType, LabelPrint, LabelPrintKind, Lots, OperationKind, SealedPacks,
    Secouristes, ServerSettings, lot_code, lot_keys_expire,
)

if TYPE_CHECKING:
    from datetime import date, datetime
    from django.db.models.query import QuerySet

MAX_COUNT = 200          # etiquettes par demande (rouleau de l'imprimante)
RECENT_HOURS = 24        # impressions recentes montrees au poste (reimpression si le rouleau a coince)
WEB_RECENT_DAYS = 7      # impressions faites montrees sur le web
MAX_LABEL_PIXELS = 1200 * 1200  # image d'une etiquette d'un front (largeur x hauteur, 1 bit par pixel)


class PrintError(Exception):
    def __init__(self, message: str, code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.code = code


def _expiry() -> datetime:
    return timezone.now() - timedelta(hours=LabelPrint.EXPIRY_HOURS)


def pending_rows() -> QuerySet:
    """Demandes a imprimer : ni imprimees, ni annulees, ni expirees (plus de 24h)."""
    return LabelPrint.objects.select_related('item_type', 'lot', 'user').filter(
        printed__isnull=True, cancelled__isnull=True, created__gte=_expiry())


def what(row: LabelPrint) -> str:
    """« 5 × Compresses, péremption 31/12/2027 », ou « 3 étiquettes : Lot B+ 1 (clé) » pour celles d'un front."""
    if row.kind == LabelPrintKind.LABELS:
        return journal.plural(row.count, 'étiquette') + (f' : {row.title}' if row.title else '')
    if row.kind == LabelPrintKind.PACK and row.open_label:
        return f'Étiquette de paquet ouvert : {row.item_type.name}'
    if row.kind == LabelPrintKind.SEAL:
        name = row.lot.name if row.lot is not None else 'lot supprimé'
        return (f'Nouveau scellé{f" n°{row.seal_number}" if row.seal_number else ""} : {name} '
                '(étiquettes du scellé et d\'ouverture)')
    if row.kind == LabelPrintKind.REPRINT:
        return journal.plural(row.count, 'étiquette') + ' d\'items à remplacer : ' + ', '.join(row.items[:6]) + (
            '…' if len(row.items) > 6 else '')
    if row.kind == LabelPrintKind.LOT:
        name = row.lot.name if row.lot is not None else 'lot supprimé'
        return f'Lot {name} : {lot_options_text(row.options)}'
    if row.kind == LabelPrintKind.CARD and row.options.get('guest'):
        return guest_what(row)
    if row.kind == LabelPrintKind.CARD:
        name = identity_name(format_identity_verified(row.user_id)) if row.user_id else 'utilisateur supprimé'
        return f'Carte de connexion de {name} (nouveau badge : l\'ancien ne marchera plus)'
    if row.kind == LabelPrintKind.RECEIVED:
        name = row.item_type.name if row.item_type is not None else 'plusieurs types'
        return f'{journal.plural(row.count, "étiquette")} de la réception : {name}'
    if row.kind == LabelPrintKind.PACKS:
        name = f' de {row.item_type.name}' if row.item_type is not None else ''
        ids = list(row.options.get('packs') or [])
        return (f'{"Étiquette du paquet fermé" if len(ids) == 1 else f"Étiquettes de {len(ids)} paquets fermés"}{name} : '
                + ', '.join(ids[:6]) + ('…' if len(ids) > 6 else ''))
    if row.kind == LabelPrintKind.TEMPLATE:
        return f'Test du modèle « {row.title or "sans nom"} »' + (f' ({row.count} exemplaires)' if row.count > 1 else '')
    text = f'{row.count} × {row.item_type.name}'
    if row.peremption:
        text += f", péremption {row.peremption.strftime('%d/%m/%Y')}"
    return text


def queue_name(row: LabelPrint) -> str:
    """Nom de la file : la personne qui demande, sinon l'ordinateur d'ou vient l'envoi."""
    if row.by:
        return identity_name(row.by)
    return row.front or 'Demandeur inconnu'


def queues(rows: list[LabelPrint], matricules: bool = False) -> list[dict[str, Any]]:
    """Demandes en attente groupees par file, la plus ancienne demande d'abord. matricules : avec le matricule de qui
    demande, pour que le poste retrouve la file d'un badge scanne (fronts seulement)."""
    groups: dict[str, dict[str, Any]] = {}
    for row in sorted(rows, key=lambda row: row.created):
        group = groups.get(row.queue)
        if group is None:
            group = groups[row.queue] = {'queue': row.queue, 'name': queue_name(row), 'requests': 0, 'labels': 0,
                                         'oldest': ser._date(row.created), 'launch_requested': None,
                                         'launch_requested_by': '', 'ids': []}
            if matricules:
                source, _, payload = row.by.partition(':')
                group['matricule'] = payload if source == SOURCE_VERIFIED else ''
        group['requests'] += 1
        group['labels'] += row.count
        group['ids'].append(row.id)
        if row.launch_requested is not None:
            group['launch_requested'] = ser._date(row.launch_requested)
            group['launch_requested_by'] = identity_name(row.launch_requested_by) if row.launch_requested_by else ''
    return list(groups.values())


def print_dict(row: LabelPrint, full: bool = False) -> dict[str, Any]:
    """full : avec les items crees (etiquettes d'items) ou les images (etiquettes d'un front), pour imprimer."""
    items_kind = row.kind in (LabelPrintKind.ITEMS, LabelPrintKind.PACK, LabelPrintKind.REPRINT,
                              LabelPrintKind.RECEIVED, LabelPrintKind.PACKS)
    data: dict[str, Any] = {
        'id': row.id,
        'kind': row.kind,
        'what': what(row),
        'type': row.item_type_id,
        'type_name': row.item_type.name if items_kind and row.item_type is not None else '',
        'count': row.count,
        'peremption': ser._date(row.peremption),
        'title': row.title,
        'front': row.front,
        'created': ser._date(row.created),
        'by': identity_name(row.by) if row.by else '',
        'printed': ser._date(row.printed),
        'printed_on': row.printed_on,
        'cancelled': ser._date(row.cancelled),
        'cancelled_by': identity_name(row.cancelled_by) if row.cancelled_by else '',
        'expired': row.expired,
        'pending': row.pending,
        'queue': row.queue,
        'queue_name': queue_name(row),
        'launch_requested': ser._date(row.launch_requested),
        'launch_requested_by': identity_name(row.launch_requested_by) if row.launch_requested_by else '',
        'pack': row.sealed_pack_id or '',
        'open_label': row.open_label,
        'lot': row.lot_id or '',
        'seal_number': row.seal_number,
        'options': row.options if row.kind in (LabelPrintKind.LOT, LabelPrintKind.PACKS, LabelPrintKind.CARD) else {},
        'lot_name': row.lot.name if row.lot is not None else '',
    }
    if full and row.kind in (LabelPrintKind.SEAL, LabelPrintKind.LOT) and row.lot is not None:
        # lot scelle a l'impression : ses etiquettes portent les codes du scelle pose (seal_url, seal_open_url) ;
        # etiquettes d'un lot (bureau) : sa cle (renouvelee a l'impression si demande), emplacements et comptage
        data['lot_data'] = ser.lot_dict(row.lot, local=True)
    if full and row.open_label and row.sealed_pack is not None:
        # etiquette de paquet ouvert : imprimee avec la cle actuelle du paquet (une reimpression apres un nouveau
        # pre-etiquetage prend la nouvelle)
        data['pack_data'] = ser.sealed_pack_dict(row.sealed_pack, with_items=False)
        data['pack_data']['open_url'] = ser.pack_open_url(row.sealed_pack)
    elif full and row.kind == LabelPrintKind.PACKS:
        # etiquettes de paquets fermes : rendues comme « Étiquette du paquet » du poste (modele de paquet)
        found = {pack.id: pack for pack in
                 SealedPacks.objects.select_related('item_type').filter(id__in=row.options.get('packs') or [])}
        data['packs_data'] = [ser.sealed_pack_dict(found[pack_id], with_items=False)
                              for pack_id in row.options.get('packs') or [] if pack_id in found]
    elif full and items_kind:
        found = {item.iid: item for item in
                 Items.objects.select_related('pack__item_type', 'location__lot_type').filter(iid__in=row.items)}
        today = timezone.localdate()
        data['items'] = [ser.item_dict(found[iid], today) for iid in row.items if iid in found]
    if full and row.kind == LabelPrintKind.TEMPLATE:
        data['options'] = row.options  # texte du modele et valeurs : seulement pour imprimer (jusqu'a 256 Ko)
    if full and not items_kind:
        data['labels'] = row.labels
    return data


def create(by: str, type_code: str, count: int, peremption: date | None) -> LabelPrint:
    item_type = ItemType.objects.filter(type=type_code).first()
    if item_type is None:
        raise PrintError("Type d'item inconnu", 404)
    if item_type.archived:
        raise PrintError(f"Le type « {item_type.name} » est archivé")
    if not item_type.physical:
        raise PrintError(f"« {item_type.name} » est un item sans étiquette : rien à imprimer")
    if not 1 <= count <= MAX_COUNT:
        raise PrintError(f"Entre 1 et {MAX_COUNT} étiquettes par demande")
    if item_type.perissable and peremption is None:
        raise PrintError(f"« {item_type.name} » est périssable : indiquez la date de péremption")
    row = LabelPrint.objects.create(by=by[:64], item_type=item_type, count=count,
                                    peremption=peremption if item_type.perissable else None)
    live.changed()
    return row


def _check_label(label: dict[str, Any]) -> dict[str, Any]:
    """Etiquette rendue par un front : {description, width, height, ppm, bits} (bits : base64, 1 bit par pixel,
    lignes de gauche a droite, octets de poids fort d'abord)."""
    if not isinstance(label, dict):
        raise PrintError('labels : liste d\'étiquettes attendue')
    try:
        width, height, ppm = int(label.get('width')), int(label.get('height')), float(label.get('ppm', 8))
    except (TypeError, ValueError):
        raise PrintError('Étiquette : largeur, hauteur ou résolution invalide')
    if not (0 < width and 0 < height and width * height <= MAX_LABEL_PIXELS and 1 <= ppm <= 50):
        raise PrintError('Étiquette : dimensions hors limites')
    try:
        bits = base64.b64decode(str(label.get('bits', '')), validate=True)
    except (binascii.Error, ValueError):
        raise PrintError('Étiquette : image illisible')
    if len(bits) != (width * height + 7) // 8:
        raise PrintError('Étiquette : taille de l\'image incohérente')
    checked = {'description': str(label.get('description', ''))[:128], 'width': width, 'height': height, 'ppm': ppm,
               'bits': str(label['bits'])}
    label_type = _check_label_type(label.get('label_type'))
    if label_type:
        checked['label_type'] = label_type
    return checked


def _check_label_type(label_type: dict[str, Any] | None) -> dict[str, Any] | None:
    """Type d'etiquette du modele (rouleau) : le poste imprime sur ce rouleau et attend qu'il soit charge.
    Absent ou vide : format libre."""
    if label_type in (None, '', {}):
        return None
    if not isinstance(label_type, dict) or not str(label_type.get('name', '')).strip():
        raise PrintError('Étiquette : type d\'étiquette invalide')
    try:
        width, height = float(label_type.get('width_mm')), float(label_type.get('height_mm'))
        rotation = int(label_type.get('rotation', 0))
    except (TypeError, ValueError):
        raise PrintError('Étiquette : type d\'étiquette invalide')
    support = label_type.get('support', 'direct')
    if not (0 < width <= 300 and 0 < height <= 500 and rotation in (0, 90, 180, 270)
            and support in ('direct', 'transfer')):
        raise PrintError('Étiquette : type d\'étiquette hors limites')
    checked = {'name': str(label_type['name']).strip()[:64], 'width_mm': width, 'height_mm': height,
               'rotation': rotation, 'support': support}
    # marges (mm) : rien n'est imprime en dehors ; margin_mm pour les quatre cotes, puis une cle par cote si
    # elles different ; absentes, le poste prend sa valeur par defaut
    for key in ('margin_mm', 'margin_top_mm', 'margin_bottom_mm', 'margin_left_mm', 'margin_right_mm'):
        if label_type.get(key) is None:
            continue
        try:
            margin = float(label_type[key])
        except (TypeError, ValueError):
            raise PrintError('Étiquette : type d\'étiquette invalide')
        if not 0 <= margin <= 10:
            raise PrintError('Étiquette : type d\'étiquette hors limites')
        checked[key] = margin
    return checked


def create_labels(by: str, front: str, title: str, labels: list[dict[str, Any]], launch: bool = False) -> LabelPrint:
    """« Imprimer » sur le front d'un autre ordinateur : etiquettes deja rendues, envoyees au poste. launch : case
    « Imprimer automatiquement » cochee sur cet ordinateur, l'envoi part deja lance (le poste l'imprime sans que
    personne n'appuie, aussitot s'il est connecte en direct)."""
    if not isinstance(labels, list) or not labels:
        raise PrintError('Aucune étiquette à imprimer')
    if len(labels) > MAX_COUNT:
        raise PrintError(f'Au plus {MAX_COUNT} étiquettes par envoi')
    checked = [_check_label(label) for label in labels]
    row = LabelPrint.objects.create(by=by[:64], kind=LabelPrintKind.LABELS, count=len(checked),
                                    title=str(title or '')[:128], front=str(front or '')[:64], labels=checked,
                                    launch_requested=timezone.now() if launch else None,
                                    launch_requested_by=by[:64] if launch else '')
    live.changed()
    return row


def pending_seal(lot: Lots) -> LabelPrint | None:
    """Etiquettes d'un nouveau scelle du lot encore en attente au poste."""
    return pending_rows().filter(kind=LabelPrintKind.SEAL, lot=lot).order_by('-created').first()


def send_seal_labels(lot: Lots, by: str, seal_number: str = '', force: bool = False) -> LabelPrint:
    """Web, gestion et admins (compte rendu d'une vérif complete d'un lot a scelle obligatoire, ou « Sceller le lot »
    du menu de la fiche, comme la Gestion des lots du poste) : les deux etiquettes du nouveau scelle partent au poste.
    Le lot n'est scelle qu'a l'impression (print_now), avec ce numero : une demande jamais imprimee ne laisse pas un
    scelle sans etiquettes. force : « Sceller quand même » un lot incomplet. Une demande deja en attente pour ce lot
    est remplacee (nouveau numero)."""
    from . import services
    if not lot.active:
        raise PrintError('Lot inactif')
    if lot.storage:
        raise PrintError('Un rangement du stock ne se scelle pas')
    if lot.is_sealed:
        raise PrintError(f'{lot.name} est déjà scellé', 409)
    if not force:
        blocker = services.seal_blocker(lot)
        if blocker:
            raise PrintError(blocker)
    number = ' '.join(str(seal_number or '').split())[:32]
    with transaction.atomic():
        now = timezone.now()
        pending_rows().filter(kind=LabelPrintKind.SEAL, lot=lot).update(cancelled=now, cancelled_by=by[:64])
        row = LabelPrint.objects.create(by=by[:64], kind=LabelPrintKind.SEAL, count=2, lot=lot, seal_number=number,
                                        seal_force=force)
    live.changed()
    return row


# Web bureau : ce que le poste rend avec ses modeles
# ----------------------------------------------------------------------------------------------------------------------

# Etiquettes d'un lot (kind lot) : comme l'onglet Etiquettes de la fiche d'un lot du poste (lot_admin_window.cpp)
# - public : etiquette publique ; key : etiquette cle (rangement du stock : son unique etiquette, de rangement) ;
# - rotate : nouvelle cle a l'impression (« Régénérer la clé » du poste), l'ancienne etiquette cle ne marche plus ;
# - locations : emplacements dont imprimer l'etiquette (noms, dans l'ordre du lot), copies : exemplaires de chacune ;
# - count : etiquettes de comptage des items comptes (une par emplacement, ou par type pour un rangement).
LOT_OPTIONS = ('public', 'key', 'rotate', 'locations', 'copies', 'count')
MAX_COPIES = 20  # « Exemplaires de chaque » du poste
DESK_RECENT_DAYS = 7  # envois du bureau montres apres leur impression


def lot_options_text(options: dict[str, Any]) -> str:
    """« étiquette publique, étiquette clé (nouvelle clé), 3 emplacements × 2, comptage »."""
    parts: list[str] = []
    if options.get('public'):
        parts.append('étiquette publique')
    if options.get('key'):
        parts.append(('étiquette de rangement' if options.get('storage') else 'étiquette clé')
                     + (' (nouvelle clé)' if options.get('rotate') else ''))
    copies = int(options.get('copies') or 1)
    times = f' × {copies}' if copies > 1 else ''
    if options.get('locations'):
        parts.append(journal.plural(len(options['locations']), 'emplacement') + times)
    if options.get('count'):
        parts.append('comptage' + times)
    return ', '.join(parts) or 'rien'


def _active_lot(lot_id: str) -> Lots:
    lot = Lots.objects.select_related('lot_type').filter(id=str(lot_id or '')).first()
    if lot is None:
        raise PrintError('Lot introuvable', 404)
    if not lot.active:
        raise PrintError(f'{lot.name} est archivé')
    if lot.is_stock:
        raise PrintError('Le stock sans rangement n\'a pas d\'étiquette')
    return lot


def lot_label_choices(lot_id: str) -> dict[str, Any]:
    """Ce qui s'imprime pour un lot (bureau) : emplacements de son contenu dans l'ordre de la vérif (comme
    lot_locations du poste), etiquettes de comptage, cle (date d'expiration), en attente au poste."""
    lot = _active_lot(lot_id)
    data = ser.lot_dict(lot, local=True, with_global=False)
    locations: list[str] = []
    for row in data.get('requirements') or []:
        location = row.get('location') or ''
        if location and location not in locations:
            locations.append(location)
    counts = [{'location': label['location'],
               'types': [row['name'] for row in label['types']]} for label in data.get('count_labels') or []]
    pending = pending_rows().filter(kind=LabelPrintKind.LOT, lot=lot).order_by('created')
    return {'id': lot.id, 'name': lot.name, 'lot_type_name': lot.lot_type.name, 'storage': lot.storage,
            'is_sealed': lot.is_sealed, 'virtual': bool(data.get('virtual')), 'locations': locations,
            'count_labels': counts, 'verif_key_expires': ser._date(lot.verif_key_expires),
            'key_expires_applies': lot.verif_key_expires is not None and lot_keys_expire(),
            'pending': [print_dict(row) for row in pending], 'max_copies': MAX_COPIES}


def create_reprint(by: str, iids: list[str]) -> LabelPrint:
    """Bureau : etiquettes d'items existants a remplacer (abimees, decollees), comme « Réimprimer » de la fenetre
    Items du poste. Rien ne change dans la base : le poste imprime leur etiquette telle quelle."""
    row = _reprint_row(by, iids)
    row.save()
    live.changed()
    return row


def _reprint_row(by: str, iids: list[str]) -> LabelPrint:
    if not isinstance(iids, list) or not iids:
        raise PrintError('Aucun item à réimprimer')
    wanted: list[str] = []
    for iid in iids:
        code = str(iid or '').strip()
        if code and code not in wanted:
            wanted.append(code)
    if len(wanted) > MAX_COUNT:
        raise PrintError(f'Au plus {MAX_COUNT} étiquettes par demande')
    found = {item.iid: item for item in Items.objects.select_related('pack__item_type').filter(iid__in=wanted)}
    missing = [iid for iid in wanted if iid not in found]
    if missing:
        raise PrintError(f'Item introuvable : {", ".join(missing[:5])}', 404)
    deleted = [iid for iid in wanted if found[iid].deleted is not None]
    if deleted:
        raise PrintError(f'Item supprimé : {", ".join(deleted[:5])} (restaurez-le d\'abord)')
    no_label = [iid for iid in wanted if not found[iid].pack.item_type.physical]
    if no_label:
        raise PrintError(f'Item sans étiquette : {", ".join(no_label[:5])}')
    types = {found[iid].pack.item_type_id for iid in wanted}
    return LabelPrint(by=by[:64], kind=LabelPrintKind.REPRINT, count=len(wanted), items=wanted,
                      item_type_id=types.pop() if len(types) == 1 else None)


def create_received(by: str, iids: list[str]) -> LabelPrint:
    """Bureau, reception : etiquettes des items qu'on vient de recevoir (crees par items/batch/), numerotees 1/N comme
    a la reception du poste. Rien ne change dans la base a l'impression."""
    row = _received_row(by, iids)
    row.save()
    live.changed()
    return row


def _received_row(by: str, iids: list[str]) -> LabelPrint:
    if not isinstance(iids, list) or not iids:
        raise PrintError('Aucun item à étiqueter')
    wanted = list(dict.fromkeys(str(iid or '').strip() for iid in iids if str(iid or '').strip()))
    if len(wanted) > MAX_COUNT:
        raise PrintError(f'Au plus {MAX_COUNT} étiquettes par demande : envoyez la réception en plusieurs fois')
    found = {item.iid: item for item in Items.objects.select_related('pack__item_type').filter(iid__in=wanted)}
    missing = [iid for iid in wanted if iid not in found]
    if missing:
        raise PrintError(f'Item introuvable : {", ".join(missing[:5])}', 404)
    if any(found[iid].deleted is not None for iid in wanted):
        raise PrintError('Un de ces items a été supprimé depuis la réception')
    if any(not found[iid].pack.item_type.physical for iid in wanted):
        raise PrintError('Item sans étiquette : rien à imprimer')
    types = {found[iid].pack.item_type_id for iid in wanted}
    return LabelPrint(by=by[:64], kind=LabelPrintKind.RECEIVED, count=len(wanted), items=wanted,
                      item_type_id=types.pop() if len(types) == 1 else None)


def create_pack_labels(by: str, pack_ids: list[str]) -> LabelPrint:
    """Bureau : etiquettes de paquets fermes (reception d'un ou plusieurs paquets, fiche d'un paquet), comme
    « Étiquette(s) du paquet » du poste. Rien ne change dans la base a l'impression."""
    row = _packs_row(by, pack_ids)
    row.save()
    live.changed()
    return row


def _packs_row(by: str, pack_ids: list[str]) -> LabelPrint:
    if not isinstance(pack_ids, list) or not pack_ids:
        raise PrintError('Aucun paquet')
    wanted = list(dict.fromkeys(str(pack_id or '').strip() for pack_id in pack_ids if str(pack_id or '').strip()))
    if len(wanted) > MAX_COUNT:
        raise PrintError(f'Au plus {MAX_COUNT} étiquettes par demande')
    found = {pack.id: pack for pack in SealedPacks.objects.filter(id__in=wanted)}
    missing = [pack_id for pack_id in wanted if pack_id not in found]
    if missing:
        raise PrintError(f'Paquet introuvable : {", ".join(missing[:5])}', 404)
    types = {found[pack_id].item_type_id for pack_id in wanted}
    return LabelPrint(by=by[:64], kind=LabelPrintKind.PACKS, count=len(wanted), options={'packs': wanted},
                      item_type_id=types.pop() if len(types) == 1 else None)


def create_template_test(by: str, content: Any, values: Any, copies: Any = 1) -> LabelPrint:
    """Bureau, editeur d'etiquettes : impression de test d'un modele (meme pas enregistre), comme « Imprimer un test »
    de l'editeur du poste. `content` : texte du .qr ; `values` : valeurs des placeholders saisies (les autres prennent
    leur exemple). Rien ne change dans la base a l'impression."""
    from . import label_templates  # importe les modeles, comme ce module
    try:
        data = label_templates.parse_content(content)
    except label_templates.TemplateError as exc:
        raise PrintError(exc.message)
    if values is None:
        values = {}
    if not isinstance(values, dict) or not all(isinstance(value, str) for value in values.values()):
        raise PrintError('values : objet {placeholder: texte} attendu')
    try:
        count = int(copies or 1)
    except (TypeError, ValueError):
        raise PrintError('copies : nombre attendu')
    if not 1 <= count <= 20:
        raise PrintError('copies : de 1 à 20')
    row = LabelPrint.objects.create(by=by[:64], kind=LabelPrintKind.TEMPLATE, count=count,
                                    title=str(data.get('name') or '')[:64],
                                    options={'content': content, 'values': values, 'copies': count})
    live.changed()
    return row


def create_lot_labels(by: str, lot_id: str, options: dict[str, Any]) -> LabelPrint:
    """Bureau : etiquettes d'un lot (voir LOT_OPTIONS). Une demande en attente pour ce lot est remplacee. La cle
    n'est renouvelee qu'a l'impression (print_now)."""
    row = _lot_row(by, lot_id, options)
    with transaction.atomic():
        _replace_pending_lot(by, row.lot)
        row.save()
    live.changed()
    return row


def _replace_pending_lot(by: str, lot: Lots | None) -> None:
    pending_rows().filter(kind=LabelPrintKind.LOT, lot=lot).update(cancelled=timezone.now(), cancelled_by=by[:64])


def _lot_row(by: str, lot_id: str, options: dict[str, Any]) -> LabelPrint:
    if not isinstance(options, dict):
        raise PrintError('options : objet attendu')
    choices = lot_label_choices(lot_id)
    lot = _active_lot(lot_id)
    storage = choices['storage']
    try:
        copies = int(options.get('copies') or 1)
    except (TypeError, ValueError):
        raise PrintError('copies : nombre attendu')
    if not 1 <= copies <= MAX_COPIES:
        raise PrintError(f'Entre 1 et {MAX_COPIES} exemplaires')
    locations = options.get('locations') or []
    if not isinstance(locations, list):
        raise PrintError('locations : liste d\'emplacements attendue')
    unknown = [str(name) for name in locations if name not in choices['locations']]
    if unknown:
        raise PrintError(f'Emplacement inconnu dans {lot.name} : {", ".join(unknown[:3])}')
    # dans l'ordre du lot, comme au poste
    locations = [name for name in choices['locations'] if name in locations] if not storage else []
    public = bool(options.get('public')) and not storage
    key = bool(options.get('key'))
    rotate = bool(options.get('rotate'))
    if rotate and not key:
        raise PrintError('Une nouvelle clé s\'imprime avec son étiquette : cochez l\'étiquette clé')
    count = bool(options.get('count')) and bool(choices['count_labels'])
    total = int(public) + int(key) + len(locations) * copies + (len(choices['count_labels']) * copies if count else 0)
    if total == 0:
        raise PrintError('Rien à imprimer : cochez au moins une étiquette')
    if total > MAX_COUNT:
        raise PrintError(f'Au plus {MAX_COUNT} étiquettes par demande')
    checked = {'public': public, 'key': key, 'rotate': rotate, 'locations': locations, 'copies': copies,
               'count': count, 'storage': storage}
    return LabelPrint(by=by[:64], kind=LabelPrintKind.LOT, count=total, lot=lot, options=checked)


# Serie de lots (bureau, apres « Créer N lots ») : leurs etiquettes en un seul envoi, comme « Voir toutes les
# étiquettes après création (publiques puis clés, groupées) » du poste (lot_admin_window.cpp, preview_lots) : la
# publique de chaque lot (sauf scelle obligatoire), puis sa cle si le nom declare est permis (sinon le badge suffit) ;
# un rangement du stock, son etiquette de rangement ; un lot de referentiel (B+), rien (celles de ses sacs).
MAX_SERIES = 200


def series_options(lot_ids: list[str]) -> list[tuple[str, dict[str, Any]]]:
    """(lot, options) de chaque lot de la serie qui a une etiquette, dans l'ordre donne."""
    if not isinstance(lot_ids, list) or not lot_ids:
        raise PrintError('Aucun lot')
    wanted = list(dict.fromkeys(str(lot_id or '').strip() for lot_id in lot_ids if str(lot_id or '').strip()))
    if len(wanted) > MAX_SERIES:
        raise PrintError(f'Au plus {MAX_SERIES} lots à la fois')
    found = {lot.id: lot for lot in Lots.objects.select_related('lot_type').filter(id__in=wanted)}
    missing = [lot_id for lot_id in wanted if lot_id not in found]
    if missing:
        raise PrintError(f'Lot introuvable : {", ".join(missing[:5])}', 404)
    declared = ServerSettings.get().declared_identity
    chosen: list[tuple[str, dict[str, Any]]] = []
    for lot_id in wanted:
        lot = found[lot_id]
        if not lot.active or lot.is_stock or _virtual(lot):
            continue
        # rangement du stock : son unique etiquette, de rangement (preview_lot du poste)
        options = ({'key': True} if lot.storage
                   else {'public': not lot.lot_type.seal_required, 'key': declared})
        if options.get('public') or options.get('key'):
            chosen.append((lot_id, options))
    if not chosen:
        raise PrintError('Aucune étiquette pour ces lots (lots à scellé sans nom déclaré, lots de référentiel)')
    return chosen


def _virtual(lot: Lots) -> bool:
    """Lot de referentiel (B+) : pas d'etiquette, celles de ses sacs."""
    from .services import virtual_lot
    return bool(virtual_lot(lot))


def create_series(by: str, lot_ids: list[str]) -> list[LabelPrint]:
    """Bureau : etiquettes d'une serie de lots, une demande par lot, toutes dans la file de `by` en une fois (le
    poste les imprime ensemble au lancement). Ordre : celui de la serie."""
    rows = [_lot_row(by, lot_id, options) for lot_id, options in series_options(lot_ids)]
    with transaction.atomic():
        for row in rows:
            _replace_pending_lot(by, row.lot)
            row.save()
    live.changed()
    return rows


# Apercu avant impression (bureau) : la demande telle que le poste la lira (print_dict avec full), sans rien
# enregistrer. Le bureau en fait les etiquettes avec le code du poste (moteur WebAssembly, app/wasm/request_api.cpp).
# Les cles ne partent jamais vers le web : celle d'un lot, d'un badge ou d'un paquet ouvert est remplacee par
# PREVIEW_KEY (le QR a la forme du vrai, mais ne marche pas) ; la vraie est mise par le poste a l'impression.
PREVIEW_KEY = 'APERCU'


def preview_rows(by: str, data: dict[str, Any]) -> list[LabelPrint]:
    """Demandes que `data` (corps de POST label-prints/desk/) enregistrerait, verifiees comme a l'envoi. Cartes
    d'invites : pas d'apercu (creees a l'impression)."""
    kind = data.get('kind')
    rows: list[LabelPrint]
    if kind == LabelPrintKind.REPRINT:
        rows = [_reprint_row(by, data.get('items'))]
    elif kind == LabelPrintKind.RECEIVED:
        rows = [_received_row(by, data.get('items'))]
    elif kind == LabelPrintKind.PACKS:
        rows = [_packs_row(by, data.get('packs'))]
    elif kind == LabelPrintKind.LOT:
        rows = [_lot_row(by, str(data.get('lot') or ''), data.get('options') or {})]
    elif kind == SERIES_KIND:
        rows = [_lot_row(by, lot_id, options) for lot_id, options in series_options(data.get('lots'))]
    elif kind == LabelPrintKind.CARD:
        rows = [_card_row(by, str(data.get('matricule') or ''))]
    else:
        raise PrintError('kind : reprint, received, packs, lot, lots ou card attendu')
    now = timezone.now()
    for row in rows:
        row.created = now  # pas enregistree : ni en attente, ni expiree
    return rows


def preview_dict(row: LabelPrint) -> dict[str, Any]:
    """Demande non enregistree, comme GET label-prints/<id>/ du poste, cles remplacees (PREVIEW_KEY)."""
    data = print_dict(row, full=True)
    data['preview'] = True
    lot = data.get('lot_data')
    if lot is not None:
        code = lot_code(row.lot_id)
        lot['verif_key'] = PREVIEW_KEY
        lot['private_url'] = ser.public_url('verif', lot=code, key=PREVIEW_KEY)
        if lot.get('seal_open_url'):
            lot['seal_open_url'] = ser.public_url('unseal', lot=code, c=PREVIEW_KEY)
        if row.options.get('rotate'):
            # nouvelle cle a l'impression : sa date d'expiration aussi
            lot['verif_key_expires'] = None
    if row.kind == LabelPrintKind.CARD and row.user is not None:
        user = ser.user_dict(row.user, local=True)
        user['badge_url'] = ser.public_url('badge', m=row.user.matricule, key=PREVIEW_KEY)
        user['key_expires'] = None  # badge renouvele a l'impression
        data['user_data'] = user
    return data


SERIES_KIND = 'lots'  # serie de lots : une demande `lot` par lot (create_series)


def card_choices() -> list[dict[str, Any]]:
    """Bureau, admins : utilisateurs dont imprimer la carte de connexion (actifs, pas les cartes d'invites)."""
    users = Secouristes.objects.filter(active=True, guest=False).order_by('prenom', 'nom')
    return [{'matricule': user.matricule, 'name': identity_name(format_identity_verified(user.matricule)),
             'role': user.role, 'role_label': user.get_role_display(), 'key_expires': ser._date(user.key_expires),
             'passkeys': user.passkeys.exists()} for user in users]


def create_card(by: str, matricule: str) -> LabelPrint:
    """Bureau, admins : carte de connexion d'un utilisateur. La cle de son badge n'est connue qu'a son
    renouvellement : le badge est renouvele a l'impression (print_now), l'ancienne carte marche jusque-la. Une demande
    en attente pour lui est remplacee."""
    row = _card_row(by, matricule)
    with transaction.atomic():
        pending_rows().filter(kind=LabelPrintKind.CARD, user=row.user).update(cancelled=timezone.now(),
                                                                             cancelled_by=by[:64])
        row.save()
    live.changed()
    return row


def _card_row(by: str, matricule: str) -> LabelPrint:
    """Carte de connexion (create_card, apercu) : verifiee, pas encore enregistree."""
    user = Secouristes.objects.filter(matricule=str(matricule or '')).first()
    if user is None:
        raise PrintError('Utilisateur introuvable', 404)
    if not user.active:
        raise PrintError('Compte désactivé : réactivez-le au poste d\'abord')
    if user.guest:
        raise PrintError('Carte d\'invité : elle se gère au poste (Administration › Utilisateurs, Cartes d\'invités)')
    return LabelPrint(by=by[:64], kind=LabelPrintKind.CARD, count=1, user=user)


# Cartes d'invites demandees depuis le bureau (kind card, options.guest) : le web ne sait pas les rendre et ne doit pas
# connaitre leur cle. La demande dit quoi faire ; le poste le fait a l'impression (comme la carte de connexion) :
# - {"guest": "new", "count", "hours", "comment"} : nouvelles cartes, creees a l'impression ;
# - {"guest": "reuse"} (user) : numero d'une carte jamais activee repris, nouvelle cle a l'impression ;
# - {"guest": "reactivate", "hours"} (user) : invite qui revient, nouvelle periode et carte a son nom a l'impression.
GUEST_ACTIONS = ('new', 'reuse', 'reactivate')


def guest_what(row: LabelPrint) -> str:
    options = row.options
    action = options.get('guest')
    if action == 'new':
        text = f"{journal.plural(row.count, 'carte')} d'invité{'s' if row.count > 1 else ''}, valable{'s' if row.count > 1 else ''} "
        text += f"{options.get('hours')}h après la 1re connexion"
        return text + (f" (« {options['comment']} »)" if options.get('comment') else '')
    number = row.user_id or 'carte supprimée'
    if action == 'reuse':
        return f"Carte d'invité {number} : numéro repris (nouvelle carte, l'ancienne ne marchera plus)"
    name = identity_name(format_identity_verified(row.user_id)) if row.user_id else ''
    return (f"Carte d'invité {number}{f' ({name})' if name else ''} : réactivée {options.get('hours')}h à "
            "l'impression, carte à son nom")


def _replace_pending_guest(by: str, card: Secouristes | None) -> None:
    if card is not None:
        pending_rows().filter(kind=LabelPrintKind.CARD, user=card).update(cancelled=timezone.now(), cancelled_by=by[:64])


def create_guest_cards(by: str, count: int, hours: int | None, comment: str) -> LabelPrint:
    """Bureau, admins : `count` cartes d'invites a imprimer au poste, creees a l'impression."""
    from . import guests
    if not 1 <= count <= guests.GUEST_MAX_CARDS:
        raise PrintError(f'De 1 à {guests.GUEST_MAX_CARDS} cartes à la fois')
    options = {'guest': 'new', 'count': count, 'hours': hours or ServerSettings.get().guest_hours,
               'comment': guests.clean_comment(comment)}
    row = LabelPrint.objects.create(by=by[:64], kind=LabelPrintKind.CARD, count=count, options=options)
    live.changed()
    return row


def create_guest_card_print(by: str, card: Secouristes, action: str, hours: int | None) -> LabelPrint:
    """Bureau, admins : nouvelle carte pour une carte d'invite existante, reprise (`reuse`, jamais activee) ou
    reactivation (`reactivate`, deja activee), faite a l'impression. Une demande en attente pour elle est remplacee."""
    if not card.guest:
        raise PrintError("Ce n'est pas une carte d'invité", 404)
    if action == 'reuse' and card.guest_activated is not None:
        raise PrintError("Carte déjà activée : réactivez-la pour son invité plutôt que de reprendre son numéro")
    if action == 'reactivate' and card.guest_activated is None:
        raise PrintError("Carte jamais activée : elle s'active à sa première connexion")
    if action not in ('reuse', 'reactivate'):
        raise PrintError('action : reuse ou reactivate')
    options: dict[str, Any] = {'guest': action}
    if action == 'reactivate':
        options['hours'] = hours or card.guest_hours
    with transaction.atomic():
        _replace_pending_guest(by, card)
        row = LabelPrint.objects.create(by=by[:64], kind=LabelPrintKind.CARD, count=1, user=card, options=options)
    live.changed()
    return row


def _guest_cards_at_print(row: LabelPrint) -> list[dict[str, Any]]:
    """Cartes d'invites du bureau : creees, reprises ou reactivees maintenant, au nom de l'admin qui les a demandees
    (memes lignes du journal qu'au poste). Leurs lignes (guests.card_row) avec la cle en clair (badge_url)."""
    from . import guests
    source, _, matricule = row.by.partition(':')
    admin = Secouristes.objects.filter(matricule=matricule).first() if source == SOURCE_VERIFIED else None
    if admin is None:
        raise PrintError('Demandeur inconnu : refaites la demande depuis le bureau', 410)
    options = row.options
    action = options.get('guest')
    cards: list[Secouristes] = []
    try:
        if action == 'new':
            comment = str(options.get('comment') or '')
            for _ in range(max(1, min(int(options.get('count') or 1), guests.GUEST_MAX_CARDS))):
                card = guests.create_guest_card(admin, int(options.get('hours') or 0) or None, comment=comment)
                journal.record(OperationKind.USER, row.by,
                               f"carte d'invité {card.matricule} créée par {admin}, valable {card.guest_hours}h "
                               "après sa première connexion" + (f" (« {comment} »)" if comment else '')
                               + ', imprimée au poste depuis le bureau', matricule=card.matricule, label_print=row.id)
                cards.append(card)
        else:
            card = Secouristes.objects.filter(matricule=row.user_id, guest=True).first() if row.user_id else None
            if card is None:
                raise PrintError("Carte d'invité supprimée depuis la demande", 410)
            if action == 'reuse':
                guests.reuse(card)
                journal.record(OperationKind.USER, row.by, f"carte d'invité {card.matricule} reprise par {admin} "
                               "(jamais activée : nouvelle carte, l'ancienne ne marche plus), imprimée au poste depuis "
                               "le bureau", matricule=card.matricule, label_print=row.id)
            elif action == 'reactivate':
                guests.reactivate(card, int(options.get('hours') or card.guest_hours), new_card=True)
                # une reactivation ouvre une nouvelle periode : l'annuler annule ce que l'invite a fait depuis
                journal.record(OperationKind.USER, row.by, f"carte d'invité {card.matricule} ({card}) réactivée par "
                               f"{admin} pour {card.guest_hours}h, nouvelle carte imprimée au poste depuis le bureau",
                               matricule=card.matricule, guest_activation=True, label_print=row.id)
            else:
                raise PrintError("Demande de carte d'invité illisible : refaites-la", 400)
            cards.append(card)
    except ValueError as exc:
        raise PrintError(str(exc), 409)
    rows = []
    for card in cards:
        data = guests.card_row(card)
        data['badge_url'] = ser.public_url('badge', m=card.matricule, key=card.new_key)
        rows.append(data)
    return rows


def desk_list(by: str, admin: bool) -> dict[str, Any]:
    """Bureau : mes envois au poste (en attente d'abord, puis ceux des 7 derniers jours) et ce que je peux demander.
    Une file par personne : la mienne est `by`."""
    since = timezone.now() - timedelta(days=DESK_RECENT_DAYS)
    rows = LabelPrint.objects.select_related('item_type', 'lot', 'user').filter(by=by).filter(
        Q(created__gte=since) | Q(printed__isnull=True, cancelled__isnull=True, created__gte=_expiry()))
    rows = sorted(rows, key=lambda row: (not row.pending, -row.created.timestamp()))
    lots = (Lots.objects.select_related('lot_type').filter(active=True).exclude(lot_type__type=STOCK_LOT_TYPE)
            .order_by('name'))
    pending = [row for row in rows if row.pending]
    data = {'queue': by, 'prints': [print_dict(row) for row in rows], 'max_count': MAX_COUNT,
            'expiry_hours': LabelPrint.EXPIRY_HOURS,
            'launch_requested': bool(pending) and all(row.launch_requested is not None for row in pending),
            'poste_live': live.poste_live(),
            'lots': [{'id': lot.id, 'name': lot.name, 'lot_type_name': lot.lot_type.name, 'storage': lot.storage}
                     for lot in lots]}
    if admin:
        data['users'] = card_choices()
    return data


def web_list() -> dict[str, Any]:
    """Types proposes (non archives) et etiquettes d'items demandees depuis le web : en attente, puis recentes."""
    since = timezone.now() - timedelta(days=WEB_RECENT_DAYS)
    rows = LabelPrint.objects.select_related('item_type', 'lot', 'user').filter(
        kind__in=[LabelPrintKind.ITEMS, LabelPrintKind.PACK, LabelPrintKind.SEAL]).filter(
        Q(created__gte=since) | Q(printed__isnull=True, cancelled__isnull=True, created__gte=_expiry()))
    rows = sorted(rows, key=lambda row: (not row.pending, -row.created.timestamp()))
    types = [{'type': t.type, 'name': t.name, 'perissable': t.perissable, 'description': t.description,
              'search_hidden': t.web_search_hidden}
             for t in ItemType.objects.filter(archived=False, physical=True).order_by('name')]
    return {'types': types, 'prints': [print_dict(row) for row in rows], 'max_count': MAX_COUNT,
            'expiry_hours': LabelPrint.EXPIRY_HOURS}


def cancel(print_id: int, by: str) -> LabelPrint:
    with transaction.atomic():
        row = LabelPrint.objects.select_related('item_type', 'lot', 'user').filter(id=print_id).first()
        if row is None:
            raise PrintError('Impression introuvable', 404)
        if row.printed is not None:
            raise PrintError('Déjà imprimée au poste', 409)
        if row.cancelled is None:
            row.cancelled = timezone.now()
            row.cancelled_by = by[:64]
            row.save(update_fields=['cancelled', 'cancelled_by'])
            live.changed()
    return row


def poste_list() -> dict[str, Any]:
    """Fenetre du poste (interrogee toutes les 20 s, donc sans les images ni les items) : demandes en attente (les
    plus anciennes d'abord) et impressions des dernieres 24h."""
    since = timezone.now() - timedelta(hours=RECENT_HOURS)
    recent = LabelPrint.objects.select_related('item_type', 'lot', 'user').filter(printed__gte=since).order_by('-printed')
    pending = list(pending_rows().order_by('created'))
    # live : un autre ordinateur est connecte en direct (il envoie des etiquettes pendant sa session) ; le poste ouvre
    # alors son WebSocket sans attendre une nouvelle demande, ses prochains envois sont imprimes aussitot
    return {'pending': [print_dict(row) for row in pending], 'queues': queues(pending, matricules=True),
            'recent': [print_dict(row) for row in recent], 'expiry_hours': LabelPrint.EXPIRY_HOURS,
            'live': live.remote_count() > 0}


def admin_queues(matricules: bool = False) -> dict[str, Any]:
    """Admins, de n'importe ou (web, autre ordinateur) : files en attente au poste, avec leurs demandes."""
    pending = list(pending_rows().order_by('created'))
    listed = queues(pending, matricules)
    by_queue: dict[str, list[dict[str, Any]]] = {}
    for row in pending:
        by_queue.setdefault(row.queue, []).append(print_dict(row))
    for group in listed:
        group['prints'] = by_queue.get(group['queue'], [])
    return {'queues': listed, 'expiry_hours': LabelPrint.EXPIRY_HOURS}


def _queue_rows(queue: str) -> list[LabelPrint]:
    if not isinstance(queue, str):
        raise PrintError('queue : file attendue')
    rows = [row for row in pending_rows().order_by('created') if row.queue == queue]
    if not rows:
        raise PrintError("Plus rien en attente dans cette file (déjà imprimée, annulée ou expirée)", 404)
    return rows


def launch_queue(queue: str, by: str) -> int:
    """« Lancer l'impression » a distance (admins) : le poste imprime ces demandes a son prochain passage, sans que
    personne n'appuie sur le bouton. Repond le nombre de demandes lancees."""
    with transaction.atomic():
        rows = _queue_rows(queue)
        now = timezone.now()
        LabelPrint.objects.filter(id__in=[row.id for row in rows]).update(launch_requested=now,
                                                                          launch_requested_by=by[:64])
        live.changed()
    return len(rows)


def cancel_queue(queue: str, by: str) -> int:
    """Annule toute une file (admins, de n'importe ou). Repond le nombre de demandes annulees."""
    with transaction.atomic():
        rows = _queue_rows(queue)
        LabelPrint.objects.filter(id__in=[row.id for row in rows]).update(cancelled=timezone.now(),
                                                                          cancelled_by=by[:64])
        live.changed()
    return len(rows)


def detail(print_id: int) -> dict[str, Any]:
    """Demande complete (items ou images), pour « Réimprimer » au poste."""
    row = LabelPrint.objects.select_related('item_type', 'lot', 'user').filter(id=print_id).first()
    if row is None:
        raise PrintError('Impression introuvable', 404)
    return print_dict(row, full=True)


def print_now(print_id: int, front_name: str = '') -> dict[str, Any]:
    """« Lancer l'impression » au poste. Etiquettes d'items : cree les items (reception au nom de qui les a
    demandes, au stock). Repond la demande complete, dont le poste imprime les etiquettes. Une seule fois : un second
    poste qui lance la meme demande est refuse, comme une demande annulee ou expiree."""
    with transaction.atomic():
        row = LabelPrint.objects.select_for_update().select_related('item_type', 'lot', 'user').filter(id=print_id).first()
        if row is None:
            raise PrintError('Impression introuvable', 404)
        if row.cancelled is not None:
            raise PrintError(f'Impression annulée par {identity_name(row.cancelled_by)}', 409)
        if row.printed is not None:
            raise PrintError('Déjà imprimée' + (f' sur {row.printed_on}' if row.printed_on else ''), 409)
        if row.expired:
            raise PrintError(f'Demande expirée (pas imprimée en {LabelPrint.EXPIRY_HOURS}h) : refaites-la', 410)
        row.printed = timezone.now()
        row.printed_on = front_name[:64]
        if row.kind == LabelPrintKind.ITEMS:
            if row.item_type.perissable and row.peremption is None:
                raise PrintError(f"« {row.item_type.name} » est devenu périssable : refaites la demande")
            created = ItemsPacks.objects.add_items(row.item_type, row.peremption, row.count, row.by[:32])
            row.items = [item.iid for item in created]
            summary = what(row) + ' (étiquettes demandées depuis le web, imprimées au poste'
            summary += f' {front_name})' if front_name else ')'
            journal.record(OperationKind.RECEPTION, row.by, summary, type=row.item_type_id, count=row.count,
                           peremption=row.peremption.isoformat() if row.peremption else None,
                           items=journal.item_ids(created), label_print=row.id)
            notifications.check_stock_levels([row.item_type_id])
        if row.kind == LabelPrintKind.PACK and row.sealed_pack is not None and not row.open_label:
            # etiquettes des items du paquet ouvert depuis le web (crees a la reception)
            row.items = list(Items.objects.filter(sealed_pack=row.sealed_pack, deleted__isnull=True)
                             .order_by('iid').values_list('iid', flat=True))
            packs.mark_labels_printed(row.sealed_pack, row.printed)
        if row.kind == LabelPrintKind.PACK and row.sealed_pack is not None and row.open_label \
                and not row.sealed_pack.open_label_key:
            raise PrintError("Ce paquet n'est plus pré-étiqueté : refaites la demande depuis sa fiche", 409)
        if row.kind == LabelPrintKind.SEAL:
            _seal_at_print(row)
        if row.kind == LabelPrintKind.LOT:
            _lot_at_print(row)
        guest = row.kind == LabelPrintKind.CARD and bool(row.options.get('guest'))
        user = _card_at_print(row) if row.kind == LabelPrintKind.CARD and not guest else None
        cards = _guest_cards_at_print(row) if guest else None
        row.save(update_fields=['printed', 'printed_on', 'items'])
        live.changed()
    data = print_dict(row, full=True)
    if cards is not None:
        # cartes d'invites : leurs cles n'existent que dans cette reponse, comme celles de POST users/guests/
        data['guest_cards'] = cards
    if user is not None:
        # la cle du nouveau badge n'existe que dans cette reponse (seule son empreinte est en base)
        data['user_data'] = ser.user_dict(user, local=True)
    return data


def _lot_at_print(row: LabelPrint) -> None:
    """Etiquettes d'un lot : nouvelle cle maintenant si demande (comme « Régénérer la clé » du poste), au nom de qui
    l'a demandee."""
    lot = Lots.objects.select_related('lot_type').filter(id=row.lot_id).first() if row.lot_id else None
    if lot is None or not lot.active:
        raise PrintError('Lot supprimé ou archivé depuis la demande', 410)
    if row.options.get('rotate'):
        lot.rotate_key()
        lot.save(update_fields=['verif_key', 'verif_key_expires', 'key_expiry_stage'])
        journal.record(OperationKind.LOT_KEY, row.by, 'étiquette clé renouvelée (ancienne invalidée), imprimée au poste '
                       'depuis le bureau', lot=lot, label_print=row.id)
        source, _, matricule = row.by.partition(':')
        notifications.notify_admins('lot_key_renewed', 'étiquette de lot renouvelée',
                                    f'étiquette clé du lot {lot.name} renouvelée par '
                                    f'{short_name(matricule) if source == SOURCE_VERIFIED else identity_name(row.by)}')
    row.lot = lot


def _card_at_print(row: LabelPrint) -> Secouristes:
    """Carte de connexion : badge renouvele maintenant, au nom de l'admin qui l'a demandee (comme « Renouveler » de la
    fenetre Utilisateurs du poste). L'ancienne carte ne marche plus."""
    user = Secouristes.objects.filter(matricule=row.user_id).first() if row.user_id else None
    if user is None:
        raise PrintError('Utilisateur supprimé depuis la demande', 410)
    if not user.active:
        raise PrintError(f'Le compte de {short_name(user.matricule)} a été désactivé depuis la demande', 409)
    user.renew_key()
    user.save(update_fields=['key_hash', 'key_expires', 'key_expiry_stage'])
    journal.record(OperationKind.USER, row.by, f'badge renouvelé : {user} ({user.matricule}), carte imprimée au poste '
                   'depuis le bureau', matricule=user.matricule, label_print=row.id)
    source, _, matricule = row.by.partition(':')
    notifications.notify_admins('badge_renewed', 'badge renouvelé',
                                f'badge de {short_name(user.matricule)} renouvelé par '
                                f'{short_name(matricule) if source == SOURCE_VERIFIED else identity_name(row.by)}')
    return user


def _seal_at_print(row: LabelPrint) -> None:
    """Etiquettes d'un nouveau scelle : le lot est scelle maintenant, au nom de qui les a demandees."""
    from . import services
    lot = Lots.objects.select_related('lot_type').filter(id=row.lot_id).first() if row.lot_id else None
    if lot is None:
        raise PrintError('Lot supprimé : rien à sceller', 410)
    if lot.is_sealed:
        raise PrintError(f'{lot.name} a été scellé depuis la demande : imprimez ses étiquettes depuis la Gestion '
                         'des lots', 409)
    try:
        services.seal_lot(lot, row.by, row.seal_number, force=row.seal_force)
    except ValueError as error:
        raise PrintError(f'{lot.name} : {error}', 409)
    row.lot = lot


def pending_tasks() -> list[tuple[LabelPrint, str]]:
    """Liste de taches de la gestion (De temps en temps) : demandes pas encore imprimees au poste."""
    rows = list(pending_rows().order_by('created'))
    if rows:  # liste de taches gardee en cache : la plus ancienne demande expire a cette heure-la
        datacache.until(rows[0].created + timedelta(hours=LabelPrint.EXPIRY_HOURS))
    return [(row, what(row)) for row in rows]
