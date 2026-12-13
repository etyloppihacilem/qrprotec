# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          serializers.py
#       -\-    _|__
#        |\___/  . \        Created on 29 Sep. 2026 at 14:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Conversion des modeles en dictionnaires JSON pour les API."""

from __future__ import annotations

import calendar
from datetime import datetime, timedelta
from urllib.parse import urlencode
from typing import TYPE_CHECKING, Any

from django.utils import timezone

from .idendity import SOURCE_VERIFIED, identity_name, is_anonymized
from . import datacache, gauges, packs
from .journal import plural
from .models import MAINTENANCE, PIN_OPTIONAL_ROLES, PUSH_TYPES, WEB_PREFS, ItemStatus, ItemType, LotType, Role, STOCK_LOT_TYPE, STORAGE_KIND_DEFAULT, Verifs, custom_order_key, item_code, lot_code, pack_code, qrprotec_setting
from .reports import item_reports, lot_reports, pack_reports, summary as report_summary
from . import web_sessions
from .restock_notes import note_rows, verif_on
from .services import restock_credit, LotPreload, fixed_slots_missing, optional_lot, periodic_label_only, periodic_due, slot_candidates, assign_slots, optional_types, ordered_requirements, lot_distribution, hidden_in_verif, lot_requirements, virtual_lot, unplaced_lines, out_deadline, requirements_status

if TYPE_CHECKING:
    from datetime import date
    from django.db.models.query import QuerySet
    from inventory.models import (
        ItemRevision, Items, LabelStyle, Lots, NotificationSettings, Operation, SealedPacks, Secouristes,
        ServerSettings,
    )


def public_url(path: str, **params: Any) -> str:
    base = qrprotec_setting('PUBLIC_BASE_URL')
    if not base.endswith('/'):
        base += '/'
    return f"{base}{path}?{urlencode(params, safe=',')}"


def _date(value: datetime | date | None) -> str | None:
    """Date seule (peremption, expiration) ou horodatage en heure locale (verifs, passages)."""
    if not value:
        return None
    if isinstance(value, datetime):
        return timezone.localtime(value).isoformat(timespec='seconds')
    return value.isoformat()


def _who(value: str) -> str:
    # nom court (prenom, initiale en cas d'homonyme) sur l'API publique, voir idendity.anonymized
    return identity_name(value)


def item_type_dict(item_type: ItemType) -> dict[str, Any]:
    return {
        'type': item_type.type,
        'name': item_type.name,
        'description': item_type.description,
        'min_quantity': item_type.min_quantity,
        'perissable': item_type.perissable,
        'default_pack_size': item_type.default_pack_size,
        'tear_off': item_type.tear_off,
        'label_style': item_type.label_style,
        'consumable': item_type.consumable,
        'physical': item_type.physical,  # faux : item sans etiquette
        'counted': item_type.counted,  # item compte (sans etiquette) : compteur a la vérif, stock compte a la main
        'stock_count': item_type.stock_count,
        'stock_counted_at': item_type.stock_counted_at,
        'stock_counted_by': item_type.stock_counted_by,
        # etiquette de comptage du stock (« Combien de … en stock ? »), voir count_labels pour celles des lots
        'count_url': stock_count_url(item_type) if item_type.counted else '',
        'count_storage': item_type.count_storage_id or '',  # rangement ou son etiquette de comptage est collee
        'count_storage_name': item_type.count_storage.name if item_type.count_storage_id else '',
        'tasks': list(item_type.tasks or []),
        # revision du materiel non consommable (0 mois : pas de revision)
        'revision_months': item_type.revision_months,
        'revision_tasks': list(item_type.revision_tasks or []),
        'revision_usable': item_type.revision_usable,
        # desinfection periodique, distincte de la revision (0 mois : pas de desinfection)
        'disinfection_months': item_type.disinfection_months,
        'disinfection_tasks': list(item_type.disinfection_tasks or []),
        'disinfection_usable': item_type.disinfection_usable,
        'archived': item_type.archived,
        # attentes en quantite : type a unites (unit, ex : mL) rempli par ses sous-types, ou sous-type (group) qui en
        # remplit fills unites ; default_subtype : sous-type propose par defaut (reception, commande, reassort)
        # type parent (is_group), a unites (unit) ou sans unite (« Bandes » rempli par « Bandes L » et « Bandes S »)
        'is_group': item_type.is_unit_group,
        'unit': item_type.unit,
        'group': item_type.group_id or '',
        'fills': item_type.fills,
        'default_subtype': item_type.default_subtype_id or '',
        # objet qu'on peut perdre (ordinateur...) : fiche avec le message « objet perdu », sans etat, lot ni verifs
        'lost_object': item_type.lost_object,
        # jamais propose par les barres de recherche du web (liste de materiel, reassort note, etiquettes demandees)
        'web_search_hidden': item_type.web_search_hidden,
        'depart_show': item_type.depart_show,  # « Au départ » : mis en avant, normal ou masque (departs.py)
        # jauge de pression (bouteille d'O2, gauges.py) : cadran de 0 a gauge_max bar en zones de couleur
        'gauge': item_type.gauge,
        **gauge_dial(item_type),
    }


def gauge_dial(item_type: ItemType) -> dict[str, Any]:
    """Cadran de la jauge d'un type (web gauge.js, poste) : maximum, zones de couleur depuis 0, graduations, angles."""
    return {
        'gauge_max': item_type.gauge_max,
        'gauge_zones': gauges.zones(item_type),  # [{"to": bar, "color": red|orange|yellow|green|white}]
        'gauge_ticks': item_type.gauge_ticks or [],  # graduations chiffrees ([] : automatiques)
        'gauge_start_angle': item_type.gauge_start_angle,  # angle du 0 sur le cadran (degres, 0 en haut, sens horaire)
        'gauge_end_angle': item_type.gauge_end_angle,  # angle du maximum
        'gauge_volume': item_type.gauge_volume,  # volume en eau de la bouteille (L, 0 : inconnu)
    }


def gauge_fields(item: Items, lot: Lots | None = None) -> dict[str, Any]:
    """Champs de la jauge d'un item (vides pour un item sans jauge). lot : ou la bouteille est comptee (vérif)."""
    item_type = item.pack.item_type
    if not item_type.gauge:
        return {'gauge': False}
    return {
        'gauge': True,
        **gauge_dial(item_type),
        'gauge_liters': gauges.remaining_liters(item_type, item.gauge_level),  # gaz restant estime (L)
        'gauge_level': item.gauge_level,
        'gauge_zone': gauges.zone(item_type, item.gauge_level),
        'gauge_at': _date(item.gauge_at),
        'gauge_by': _who(item.gauge_by),
        'gauge_replace': item.gauge_replace,
        'gauge_advice': gauges.advice(item, lot),
    }


def item_dict(item: Items, today: date | None = None) -> dict[str, Any]:
    today = today or timezone.localdate()
    return {
        'iid': item.iid,
        # code imprime sur les etiquettes : prefixe d'antenne + forme courte (D sans date, N pour les zeros du
        # compteur)
        'iid_short': item_code(item.iid),
        # contenu du QR code de l'etiquette : ouvre le front web comme un scan de l'item
        'url': public_url('item', id=item_code(item.iid)),
        'type': item.pack.item_type_id,
        'type_name': item.pack.item_type.name,
        # etiquette a dechirer avant utilisation : un item non scanne a une verif est utilise
        'tear_off': item.pack.item_type.tear_off,
        # style d'etiquette : QR de l'URL, petit QR ou code-barres de l'iid seul
        'label_style': item.pack.item_type.label_style,
        # non consommable : absent a la verif d'un lot, il passe hors lot (ni utilise, ni disparu)
        'consumable': item.pack.item_type.consumable,
        # objet qu'on peut perdre : la fiche affiche le message « objet perdu » (item_detail), sans etat vert, sans
        # lot et sans informations de verif
        'lost_object': item.pack.item_type.lost_object,
        # taches a cocher a la verif (etiquette de taches) : l'item ne compte qu'une fois toutes validees
        'tasks': list(item.pack.item_type.tasks or []),
        'task_url': public_url('task', id=item_code(item.iid)),
        'peremption': _date(item.pack.peremption),
        # materiel a reviser : prochaine revision (en retard : a remplacer si le type ne le permet pas, sinon
        # avertissement), taches de la revision, derniere revision
        'revision': item.pack.item_type.has_revision,
        'revision_due': _date(item.revision_due) if item.pack.item_type.has_revision else None,
        'revision_late': item.revision_late(today),
        'revision_usable': item.pack.item_type.revision_usable,
        'revision_months': item.pack.item_type.revision_months,
        'revision_tasks': list(item.pack.item_type.revision_tasks or []) if item.pack.item_type.has_revision else [],
        'revised_at': _date(item.revised_at),
        'revised_by': _who(item.revised_by),
        # desinfection : memes champs que la revision
        'disinfection': item.pack.item_type.has_disinfection,
        'disinfection_due': _date(item.disinfection_due) if item.pack.item_type.has_disinfection else None,
        'disinfection_late': item.disinfection_late(today),
        'disinfection_usable': item.pack.item_type.disinfection_usable,
        'disinfection_months': item.pack.item_type.disinfection_months,
        'disinfected_at': _date(item.disinfected_at),
        'disinfected_by': _who(item.disinfected_by),
        # revision et desinfection sous une meme forme (fiche de l'item, boutons, evenements a venir)
        'maintenance': maintenance_list(item, today),
        # a remplacer : perime, signale inutilisable ou desactive (ne compte plus dans son lot, voir reports.py)
        'expired': item.needs_replacement(today),
        'outdated': item.is_expired(today),  # perime seulement
        'unusable': item.unusable,
        'reported': item.reported,  # signalement ouvert : jamais marque disparu par une verif
        # signalements ouverts (de l'item ou de son paquet ferme) : popup et bip quand il est scanne
        'reports': item_reports(item),
        # desactive (rappel produit, non-conformite) : invalide comme un perime, a remplacer
        'disabled': item.disabled,
        'disabled_reason': item.disabled_reason,
        # jauge (bouteille d'O2, gauges.py) : cadran, derniere pression relevee et sa zone, verdict et conseil
        **gauge_fields(item),
        'disabled_at': _date(item.disabled_at),
        'disabled_by': _who(item.disabled_by),
        'status': item.status,
        'location': item.location_id,
        'location_name': item.location.name if item.location_id else '',
        # en stock : hors lot, ou range dans un rangement du stock (armoire, tiroir...)
        'in_stock': item.status not in (ItemStatus.OUT, ItemStatus.LOOSE) and (item.location_id is None or item.location.lot_type.storage),
        # sorti du stock sans lot : compte comme utilise a cette date s'il n'est pas revu a une verif
        'out_until': _date(out_deadline(item)) if item.status == ItemStatus.OUT else None,
        'sealed_pack': item.sealed_pack_id,
        'missed_verifs': item.missed_verifs,
        'last_seen': _date(item.last_seen),
        'last_seen_by': _who(item.last_seen_by),
        'last_seen_while': item.last_seen_while,
        'added': _date(item.added),
        'added_by': _who(item.added_by),
        'deleted_reason': item.deleted_reason,
    }


def revision_dict(revision: ItemRevision) -> dict[str, Any]:
    return {'kind': revision.kind, 'label': MAINTENANCE.get(revision.kind, MAINTENANCE['revision'])['label'],
            'at': _date(revision.at), 'by': _who(revision.by), 'tasks': list(revision.tasks or []),
            'next_due': _date(revision.next_due), 'note': revision.note, 'manual': revision.manual}


def maintenance_dict(item: Items, kind: str, today: date | None = None) -> dict[str, Any]:
    """Revision ou desinfection d'un item sous une forme commune : prochaine date, retard, periodicite, taches, derniere
    faite, et ou en est le cycle (debut : derniere faite, sinon prochaine - periodicite ; `cycle_month` : mois en
    cours du cycle, de 1 a `months`)."""
    today = today or timezone.localdate()
    fields = MAINTENANCE[kind]
    item_type = item.pack.item_type
    months = getattr(item_type, fields['months'])
    due = getattr(item, fields['due'])
    done_at = getattr(item, fields['at'])
    start = timezone.localtime(done_at).date() if done_at else None
    if due and (start is None or start >= due):
        index = due.month - 1 - months
        year, month = due.year + index // 12, index % 12 + 1
        start = due.replace(year=year, month=month, day=min(due.day, calendar.monthrange(year, month)[1]))
    cycle_month = None
    if start and due and months:
        elapsed = (today.year - start.year) * 12 + today.month - start.month - (1 if today.day < start.day else 0)
        cycle_month = max(1, min(months, elapsed + 1))
    return {
        'kind': kind, 'label': fields['label'], 'noun': fields['noun'], 'verb': fields['verb'],
        'due': _date(due), 'late': item.maintenance_late(kind, today), 'usable': getattr(item_type, fields['usable']),
        'months': months, 'tasks': list(getattr(item_type, fields['tasks']) or []),
        'done_at': _date(done_at), 'done_by': _who(getattr(item, fields['by'])),
        'cycle_start': _date(start), 'cycle_month': cycle_month,
    }


def cycle_month(start: date | None, due: date, months: int, today: date) -> tuple[date | None, int | None]:
    """Mois en cours d'un cycle d'entretien (de 1 a months), debut = derniere faite, sinon prochaine - periodicite."""
    if due and (start is None or start >= due):
        index = due.month - 1 - months
        year, month = due.year + index // 12, index % 12 + 1
        start = due.replace(year=year, month=month, day=min(due.day, calendar.monthrange(year, month)[1]))
    if not (start and due and months):
        return start, None
    elapsed = (today.year - start.year) * 12 + today.month - start.month - (1 if today.day < start.day else 0)
    return start, max(1, min(months, elapsed + 1))


def lot_maintenance(lot: Lots, kind: str, today: date | None = None) -> dict[str, Any] | None:
    """Revision ou desinfection periodique du lot lui-meme (Lots.revision_months, disinfection_months), `kind` une
    cle de MAINTENANCE, meme forme que maintenance_dict, ou None si le lot n'en a pas."""
    fields = MAINTENANCE[kind]
    months: int = getattr(lot, fields['months'])
    if not months:
        return None
    today = today or timezone.localdate()
    due: date | None = getattr(lot, fields['due'])
    done: datetime | None = getattr(lot, fields['at'])
    start, month = cycle_month(timezone.localtime(done).date() if done else None, due, months, today)
    return {'kind': kind, 'label': fields['label'], 'noun': fields['noun'], 'verb': fields['verb'],
            'lot': lot.id, 'lot_name': lot.name, 'due': _date(due), 'late': bool(due and due < today),
            'usable': True, 'months': months, 'tasks': [], 'done_at': _date(done),
            'done_by': _who(getattr(lot, fields['by'])), 'cycle_start': _date(start), 'cycle_month': month}


def lot_disinfection(lot: Lots, today: date | None = None) -> dict[str, Any] | None:
    """Desinfection periodique du lot lui-meme : lot_maintenance(lot, 'disinfection', today)."""
    return lot_maintenance(lot, 'disinfection', today)


def lot_revision(lot: Lots, today: date | None = None) -> dict[str, Any] | None:
    """Revision periodique du lot lui-meme : lot_maintenance(lot, 'revision', today)."""
    return lot_maintenance(lot, 'revision', today)


def maintenance_list(item: Items, today: date | None = None) -> list[dict[str, Any]]:
    """Revision et desinfection actives sur le type de l'item (vide pour un consommable)."""
    return [maintenance_dict(item, kind, today) for kind in MAINTENANCE if item.pack.item_type.has_maintenance(kind)]


def storage_kind(lot: Lots) -> str:
    """Genre d'un rangement du stock (Lots.storage_kind), vide pour un lot ordinaire et pour le stock."""
    if not lot.lot_type.storage or lot.lot_type_id == STOCK_LOT_TYPE:
        return ''
    return lot.storage_kind or STORAGE_KIND_DEFAULT


def storage_location(lot: Lots) -> str:
    """Ou trouver un rangement du stock (Lots.storage_location), vide pour un lot ordinaire et pour le stock."""
    if not lot.lot_type.storage or lot.lot_type_id == STOCK_LOT_TYPE:
        return ''
    return lot.storage_location


def storage_reserve(lot: Lots) -> bool:
    """Rangement de reserve (Lots.storage_reserve), faux pour un lot ordinaire et pour le stock."""
    return bool(lot.lot_type.storage and lot.lot_type_id != STOCK_LOT_TYPE and lot.storage_reserve)


def item_last_location(item: Items) -> dict[str, Any] | None:
    """Dernier emplacement connu d'un item (fiche d'item du front web) : son lot actuel, ou pour un item qui n'est
    plus actif (sorti, disparu, utilise...) le lot qu'il a quitte en dernier. None : en stock, ou jamais range."""
    lot, at = None, None
    if item.location_id:
        lot, at = item.location, item.last_seen
    elif item.status != ItemStatus.ACTIVE:
        movement = (item.movements.select_related('from_lot__lot_type').filter(from_lot__isnull=False)
                    .order_by('-at', '-id').first())
        if movement:
            lot, at = movement.from_lot, movement.at
    if lot is None or not lot.active:
        return None
    return {
        'id': lot.id,
        'name': lot.name,
        'lot_type_name': lot.lot_type.name,
        'storage': lot.lot_type.storage,
        'storage_kind': storage_kind(lot),
        'storage_location': storage_location(lot),
        'storage_reserve': storage_reserve(lot),
        'path': [{'id': parent.id, 'name': parent.name} for parent in reversed(lot.ancestors())
                 if parent.lot_type_id != STOCK_LOT_TYPE],  # le lot Stock n'existe que pour la base
        'current': item.location_id == lot.id,
        'at': _date(at),
    }


def pack_open_url(sealed_pack: SealedPacks) -> str:
    """Contenu du QR de l'etiquette de paquet ouvert (avec sa cle : seulement pour l'imprimer, au poste)."""
    return public_url('pack', id=pack_code(sealed_pack.id), o=sealed_pack.open_label_key)


def sealed_pack_dict(sealed_pack: SealedPacks, with_items: bool = True, key: str | None = None) -> dict[str, Any]:
    """Paquet ferme. key : cle de l'etiquette de paquet ouvert scannee (open_label.scanned), voir packs.py."""
    data = {
        'id': sealed_pack.id,
        'type': sealed_pack.item_type_id,
        'type_name': sealed_pack.item_type.name,
        'peremption': _date(sealed_pack.peremption),
        'count': sealed_pack.count,
        'created': _date(sealed_pack.created),
        'created_by': _who(sealed_pack.created_by),
        'opened': _date(sealed_pack.opened),
        'opened_by': _who(sealed_pack.opened_by),
        'url': public_url('pack', id=pack_code(sealed_pack.id)),
        # items desactives (rappel produit, non-conformite) et signalements ouverts du paquet
        'disabled': sealed_pack.items.filter(disabled=True).count(),
        'reported': sealed_pack.reports.exclude(status='resolved').count(),
        'reports': pack_reports(sealed_pack),
        # etiquettes des items imprimees, etiquette de paquet ouvert (paquet pre-etiquete) et ce qui empeche d'en
        # imprimer une ('' : possible)
        'labels_printed': _date(sealed_pack.labels_printed),
        'open_label': packs.open_label_dict(sealed_pack, key),
        'prelabel_blocked': packs.can_prelabel(sealed_pack),
        'prelabel_count': len(packs.candidates(sealed_pack)) if sealed_pack.opened else 0,
    }
    if with_items:
        data['items'] = [item.iid for item in sealed_pack.items.order_by('iid')]
    return data


def suggested_part_of(lot_type: LotType) -> str:
    """Referentiel propose pour un type qui n'en a pas encore (transition) : celui de tous ses lots s'ils sont tous
    des sous-lots de lots d'un meme type (ex : les sacs de soin, tous dans des B+). '' sinon."""
    if lot_type.referentiel or lot_type.part_of_id or lot_type.storage:
        return ''
    parents = set(lot_type.lots_set.filter(active=True).values_list('parent__lot_type', flat=True))
    if len(parents) != 1 or None in parents:
        return ''
    parent_type = parents.pop()
    return '' if parent_type == lot_type.type else parent_type


def lot_type_dict(lot_type: LotType) -> dict[str, Any]:
    # lot unique : son lot (actif de preference, le plus recent s'il y en a eu plusieurs)
    lot = lot_type.lots_set.order_by('-active', '-created').first() if lot_type.unique else None
    return {
        'type': lot_type.type,
        'name': lot_type.name,
        'description': lot_type.description,
        'version': lot_type.version,
        'storage': lot_type.storage,
        'unique': lot_type.unique,
        'seal_required': lot_type.seal_required,
        'archived': lot_type.archived,
        'depart_show': lot_type.depart_show,        # « Au départ » (departs.py)
        'depart_no_scan': lot_type.depart_no_scan,  # pris sans scanner au départ (VPS)
        'verif_whole': lot_type.verif_whole,  # se vérifie en entier (VPS), voir Lots.verif_root
        # regle des jauges {type a jauge: minimum dans le vert} pour ce lot et ses sous-lots (gauges.py)
        'gauge_rules': dict(lot_type.gauge_rules or {}),
        'lot': lot.id if lot else '',
        'lot_count': lot_type.lots_set.count(),
        'locations': list(lot_type.locations or []),
        # referentiel (liste obligatoire, sans emplacements) et rangements (sa repartition entre des sacs)
        'referentiel': lot_type.referentiel,
        'part_of': lot_type.part_of_id or '',
        'part_of_name': lot_type.part_of.name if lot_type.part_of_id else '',
        'rangements': [{'type': row.type, 'name': row.name}
                       for row in lot_type.rangements.order_by('name')] if lot_type.referentiel else [],
        'suggested_part_of': suggested_part_of(lot_type),
        # lots exiges (fixes ou a l'assemblage), avec les types acceptes
        'slots': [
            {'id': slot.id, 'name': slot.name, 'accepted': list(slot.accepted), 'quantity': slot.quantity,
             'mode': slot.mode, 'optional': slot.optional}
            for slot in lot_type.slots.all()
        ],
        'requirements': [
            {
                'type': requirement.item_type_id,
                'type_name': requirement.item_type.name,
                'quantity': requirement.quantity,
                'location': requirement.location,
                # facultatif a la verif : seulement pour du materiel non consommable sans taches
                'optional': requirement.optional and requirement.item_type.can_be_optional,
                'can_be_optional': requirement.item_type.can_be_optional,
            }
            for requirement in ordered_requirements(lot_type)
        ],
    }


STATE_LABELS = {
    'unusable': '✘ Non utilisable (signalé)',
    'unplaced': '✘ Liste pas toute dans les sacs',
    'sealed': '✔ Scellé',
    'sealed_expired': '✘ Scellé, contient des périmés',
    'never': '✘ Jamais vérifié',
    'incomplete': '✘ Incomplet',
    'required': '✘ Vérif nécessaire',
    'restock': '⚠ Réassort à faire',
    'recommended': '⚠ Vérif recommandée, réassort',
    'opened': '✘ Scellé ouvert, vérif complète requise',
    'list_back': '⚠ Vérif recommandée, rentré de poste',
    'used': '⚠ Vérif recommandée, lot utilisé',
    'seal_opened': '✘ Scellé ouvert, vérif complète puis scellé requis',
    'must_seal': '✘ Vérifié, doit être scellé',
    'verified': '✔ Vérifié, complet',
    'optional': '✔ Facultatif, jamais vérifié',
}
KIND_ORDER = {'ok': 0, 'warn': 1, 'bad': 2}


def lot_state(data: dict[str, Any]) -> dict[str, str]:
    """Etat d'un lot seul (memes regles que les fronts) : kind 'ok' (vert), 'warn' (orange) ou 'bad' (rouge)."""
    if data.get('unusable'):
        # signale non utilisable (signalement ouvert sur le lot) : rouge, scelle ou verifie, jusqu'a sa resolution
        code = 'unusable'
    elif data.get('unplaced'):
        # lot d'un referentiel (B+) : des lignes de la liste ne sont dans aucun de ses sacs (onglet Repartition)
        code = 'unplaced'
    elif data.get('verif_required'):
        # « Vérif nécessaire » demandee par la gestion ou un admin : rouge, meme scelle, jusqu'a la prochaine verif
        code = 'required'
    elif data['is_sealed']:
        code = 'sealed_expired' if data['expired_count'] else 'sealed'
    elif not data['last_verif']:
        # sous-lot facultatif : son lot parent se valide sans lui, jamais verifie n'est pas un probleme
        code = 'optional' if data.get('optional') else 'never'
    elif not data['complete']:
        code = 'incomplete'
    elif data.get('seal_required'):
        # type a scelle obligatoire : un lot ouvert est rouge, meme verifie, jusqu'a un nouveau scelle
        code = 'seal_opened' if data['verif_recommended'] else 'must_seal'
    elif data.get('seal_opened'):
        # scelle ouvert (etiquette d'ouverture, vérif, ajout ou retrait) : rouge, un scelle ouvert ne peut pas etre
        # utilise (Hippolyte, 2026-12-03), jusqu'a la prochaine vérif complete ; un reassort ne suffit pas
        code = 'opened'
    elif data.get('restock_todo'):
        # materiel consomme en poste, note (restock_notes) : orange, le rouge l'emporte (il exige une vérif complete)
        code = 'restock'
    elif data['verif_recommended']:
        # sans reassort depuis la derniere verif : recommandee par l'ouverture du scelle (etiquette d'ouverture)
        code = ('recommended' if data['restocked_count'] else 'list_back' if data.get('back_from_list')
                else 'used' if data.get('marked_used') else 'recommended')
    else:
        code = 'verified'
    kind = 'ok' if code in ('sealed', 'verified', 'optional') else 'warn' if code in ('restock', 'recommended', 'list_back', 'used') else 'bad'
    label = STATE_LABELS[code]
    if code == 'sealed_expired' and data.get('outdated_count', data['expired_count']) < data['expired_count']:
        # pas (seulement) des perimes : items signales inutilisables, desactives... (meme texte que le web)
        label = f'✘ Scellé, à ouvrir ({replace_reason(data)})'
    return {'kind': kind, 'code': code, 'label': label}


def replace_reason(data: dict[str, Any]) -> str:
    """Pourquoi des items d'un lot sont a remplacer, en quelques mots (« périmés », « signalé », « à remplacer ») :
    meme regle que replaceReason du web."""
    total = data['expired_count']
    outdated = data.get('outdated_count', total)
    unusable = data.get('unusable_count', 0)
    parts = []
    if outdated:
        parts.append('périmé' if outdated == 1 else 'périmés')
    if unusable:
        parts.append('signalé' if unusable == 1 else 'signalés')
    if total - outdated - unusable > 0:
        parts.append('à remplacer')
    return ', '.join(parts)


# cas exacts d'un item a remplacer, dans l'ordre d'affichage (une seule cause par item, la premiere qui s'applique)
REPLACE_CASES: dict[str, tuple[str, str]] = {
    'outdated': ('périmé', 'périmés'),
    'unusable': ('signalé inutilisable', 'signalés inutilisables'),
    'disabled': ('désactivé', 'désactivés'),
    'revision': ('en retard de révision', 'en retard de révision'),
    'disinfection': ('en retard de désinfection', 'en retard de désinfection'),
    'gauge': ('à remplir', 'à remplir'),
}


def replace_case(item: Items, today: date) -> str:
    """Cause exacte pour laquelle un item (needs_replacement) est a remplacer : une cle de REPLACE_CASES."""
    if item.is_expired(today):
        return 'outdated'
    if item.unusable:
        return 'unusable'
    if item.disabled:
        return 'disabled'
    for kind, fields in MAINTENANCE.items():
        if item.maintenance_late(kind, today) and not getattr(item.item_type, fields['usable']):
            return kind
    if item.gauge_replace:
        return 'gauge'
    return 'disabled'


def seal_opened(lot: Lots) -> bool:
    """Scelle ouvert (etiquette d'ouverture, vérif, ajout ou retrait) et pas de vérif depuis : le lot ne peut pas
    etre utilise tel quel (rouge, Hippolyte 2026-12-03). La vérif complete qui suit le remet en etat ; un nouveau
    scelle aussi."""
    return bool(lot.unsealed and not lot.is_sealed and lot.verif_recommended
                and (lot.last_verif is None or lot.unsealed > lot.last_verif))


def replace_cases(items: list[Items], today: date) -> list[dict[str, Any]]:
    """Items a remplacer d'un lot par cause puis par type : [{'case', 'type', 'type_name', 'count'}], causes dans l'ordre de
    REPLACE_CASES, types dans l'ordre d'apparition (Gestion de la TECH : « 1 périmé (Compresse) · 2 désactivés »)."""
    counts: dict[tuple[str, str], int] = {}
    for item in items:
        key = (replace_case(item, today), item.pack.item_type_id, item.pack.item_type.name)
        counts[key] = counts.get(key, 0) + 1
    order = list(REPLACE_CASES)
    return [{'case': case, 'type': type_id, 'type_name': name, 'count': count}
            for (case, type_id, name), count in sorted(counts.items(), key=lambda entry: order.index(entry[0][0]))]


def _credit_dict(credit: dict[str, Any] | None) -> dict[str, Any] | None:
    return None if credit is None else {'outings_left': credit['outings_left'], 'items_left': credit['items_left'],
                                        'until': _date(credit['until'])}


def _lot_core(lot: Lots, today: date, items: list[Items] | None = None, preload: LotPreload | None = None
             ) -> dict[str, Any]:
    """Champs communs a toutes les vues d'un lot (sans cles ni contenu detaille)."""
    if items is None:
        items = list(lot.items.select_related('pack__item_type').filter(status=ItemStatus.ACTIVE).order_by('iid'))
    requirements = requirements_status(lot, today, items, preload)
    expired = [item for item in items if item.needs_replacement(today)]
    soon_limit = today + timedelta(days=30)
    soon = [item for item in items if item.pack.peremption and today <= item.pack.peremption <= soon_limit]
    revised = [item for item in items if item.pack.item_type.has_revision and item.revision_due]
    disinfected = [item for item in items if item.pack.item_type.has_disinfection and item.disinfection_due]
    data = {
        'id': lot.id,
        'lot_type': lot.lot_type_id,
        'lot_type_name': lot.lot_type.name,
        'storage': lot.lot_type.storage,
        # lot unique (un VPS, une de ses armoires) : le web ecrit son nom en plus grand, sans le type dessous
        'unique': lot.lot_type.unique,
        # genre d'un rangement du stock (pièce, armoire...), vide pour un lot ordinaire et pour le stock lui-meme
        'storage_kind': storage_kind(lot),
        'storage_location': storage_location(lot),
        'storage_reserve': storage_reserve(lot),
        'seal_required': lot.lot_type.seal_required,
        'name': lot.name,
        'version': lot.version,
        'active': lot.active,
        'parent': lot.parent_id,
        'key_location': lot.key_location,
        # place a l'assemblage (temporaire) ; lot qui tient la place fixe d'un autre (remplacement)
        'assembled': lot.assembled,
        'replaces': lot.replaces_id or '',
        'replaces_name': lot.replaces.name if lot.replaces_id and preload is None else '',
        # sous-lot facultatif a la verif de son parent (services.optional_lot)
        'optional': optional_lot(lot),
        # facultatif a vérif periodique (boite de piles) : entre deux echeances, son etiquette suffit (label_only) ;
        # a l'echeance (optional_due, None : jamais ouvert), il faut l'ouvrir
        'optional_set': lot.optional,  # case de la gestion (optional : l'effet, faux a l'echeance d'un periodique)
        'optional_periodic': lot.optional_periodic,
        'optional_due': lot.optional_due,
        'content_checked': lot.content_checked,
        'label_only': periodic_label_only(lot),
        'periodic_due': periodic_due(lot),
        'hide_type': lot.hide_type,  # web : pas de type sous le nom hors de la fiche (le nom le dit deja)
        'spare': lot.spare,  # sac de rechange (rangement libre, voir Lots.spare)
        'hidden_in_verif': lot.hidden_in_verif,  # case de la gestion (effet reel : 'hidden' des descendants)
        'depart_show': lot.depart_show,  # « Au départ » propre au lot, '' : comme son type (departs.py)
        'is_sealed': lot.is_sealed,
        'sealed': _date(lot.sealed) if lot.is_sealed else None,
        'sealed_by': _who(lot.sealed_by) if lot.is_sealed else '',
        'seal_number': lot.seal_number if lot.is_sealed else '',
        'unsealed': _date(lot.unsealed),
        'unsealed_by': _who(lot.unsealed_by),
        # scelle ouvert depuis la derniere vérif : rouge jusqu'a une vérif complete (lot_state, memes regles au web
        # et au poste)
        'seal_opened': seal_opened(lot),
        # un lot scelle reste valide jusqu'a la premiere peremption de son contenu
        'valid_until': _date(min((item.pack.peremption for item in items if item.pack.peremption), default=None)),
        'created': _date(lot.created),
        'last_verif': _date(lot.last_verif),
        'last_verif_by': _who(lot.last_verif_by),
        'verif_recommended': lot.verif_recommended,
        'restocked': _date(lot.restocked) if lot.verif_recommended else None,
        'restocked_by': _who(lot.restocked_by) if lot.verif_recommended else '',
        'restocked_count': lot.restocked_count if lot.verif_recommended else 0,
        'back_from_list': lot.back_from_list if lot.verif_recommended else '',
        # marque « utilise » par un secouriste (bouton de la fiche)
        'marked_used': _date(lot.marked_used) if lot.verif_recommended else None,
        'marked_used_by': _who(lot.marked_used_by) if lot.verif_recommended and lot.marked_used else '',
        # credit de confiance du reassort (reglage decoche) : sorties restantes et date limite, sinon None
        'restock_credit': _credit_dict(restock_credit(lot, preload.settings if preload else None)),
        'restocked_items': lot.restocked_items,
        # « Vérif nécessaire » (gestion, admin) : rouge jusqu'a la prochaine verif
        'verif_required': lot.verif_required,
        'verif_required_at': _date(lot.verif_required_at) if lot.verif_required else None,
        'verif_required_by': _who(lot.verif_required_by) if lot.verif_required else '',
        # reassort note en poste (restock_notes) : lignes a remettre dans le lot, et leur total
        'restock_notes': note_rows(preload.notes[lot.id] if preload is not None
                                   else list(lot.restock_notes.select_related('item_type'))),
        'item_count': len(items),
        'expired_count': len(expired),
        # pourquoi ces items sont a remplacer (le web l'ecrit dans l'etat : « Incomplet (signalé) » plutot que
        # « (périmés) ») : perimes par la date, signales inutilisables, le reste (desactives, revision bloquante)
        'outdated_count': sum(1 for item in expired if item.is_expired(today)),
        'unusable_count': sum(1 for item in expired if item.unusable and not item.is_expired(today)),
        # cas exacts, par type (Gestion de la TECH, lots invalides) : voir replace_cases
        'replace_cases': replace_cases(expired, today),
        'expiring_soon_count': len(soon),
        # materiel a reviser : prochaine revision, revisions en retard et dans les 30 jours
        'next_revision': _date(min((item.revision_due for item in revised), default=None)),
        'revision_late_count': sum(1 for item in revised if item.revision_due < today),
        'revision_soon_count': sum(1 for item in revised if today <= item.revision_due <= soon_limit),
        # revision et desinfection du lot lui-meme (cellule du VPS...), None si aucune
        'lot_revision': lot_revision(lot, today),
        'lot_disinfection': lot_disinfection(lot, today),
        # materiel a desinfecter : memes comptes que la revision
        'next_disinfection': _date(min((item.disinfection_due for item in disinfected), default=None)),
        'disinfection_late_count': sum(1 for item in disinfected if item.disinfection_due < today),
        'disinfection_soon_count': sum(1 for item in disinfected if today <= item.disinfection_due <= soon_limit),
        'requirements': requirements,
        # complet des que le minimum d'items frais est la : un perime en trop ne le rend pas incomplet
        # places fixes (lots exiges, LotTypeSlot) vides : le lot est incomplet
        'slots_missing': fixed_slots_missing(lot, preload),
        'public_url': public_url('verif', lot=lot_code(lot.id)),
        # signalements ouverts du lot lui-meme (ou d'un type d'item du lot) : toujours affiches sur sa fiche ; un
        # seul inutilisable rend le lot non utilisable
        'reports': ([report_summary(report) for report in preload.reports[lot.id]] if preload is not None
                    else lot_reports(lot)),
    }
    data['restock_todo'] = sum(row['quantity'] for row in data['restock_notes'])
    data['unusable'] = any(not report['usable'] for report in data['reports'])
    # lot d'un referentiel reparti entre ses sacs : lignes de la liste placees dans aucun sac (attendues nulle part)
    data['unplaced'] = unplaced_lines(lot)
    # sous-lot facultatif : facultatif a la vérif de son parent seulement ; son etat juge tout son contenu (les casques
    # du VPS doivent y etre, Hippolyte, 2026-12-03), pas le minimum 0 de la vérif
    need = 'expected' if data['optional'] else 'required'
    data['complete'] = (all(row['present'] >= row.get(need, row['required']) for row in requirements)
                        and not data['slots_missing'] and not data['unplaced'])
    data['state'] = lot_state(data)
    return data


def aggregate_tree(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Etat d'un lot global a partir de ses lots (lignes de _lot_core avec 'depth', en profondeur d'abord).

    - un lot qui ne contient rien et n'attend rien mais a des sous-lots (simple regroupement) ne compte pas ;
    - un sous-lot d'un lot scelle intact est valide tant qu'il ne contient pas de perimes ;
    - un sous-lot facultatif (services.optional_lot) est facultatif seulement a la vérif : son etat compte dans le lot
      global (les casques du VPS doivent y etre), mais pas sa derniere verif (on ne le sort pas a chaque fois) ;
    - le lot global est valide si tous ses lots le sont, et sa derniere verif est la plus ancienne des
      dernieres verifs de ses lots (aucune si l'un d'eux n'a jamais ete verifie).
    Ajoute a chaque ligne 'counted' et 'effective' (etat dans le lot global).
    """
    parents = {row['id']: row['parent'] for row in rows}
    by_id = {row['id']: row for row in rows}
    has_children = {row['parent'] for row in rows if row['parent']}
    kind = 'ok'
    oldest = None
    never = False
    counted = 0
    problems = 0
    for row in rows:
        covered = False
        parent = parents.get(row['id'])
        while parent in by_id:
            if by_id[parent]['state']['code'] == 'sealed':
                covered = True
                break
            parent = parents.get(parent)
        # un sous-lot facultatif compte comme les autres (Hippolyte, 2026-12-03) : facultatif a la vérif seulement
        row['counted'] = bool(row['requirements'] or row['item_count'] or row.get('slots_missing') or row.get('unplaced')
                              or row['id'] not in has_children)
        if covered and not row['expired_count'] and not row.get('unusable'):
            row['effective'] = {'kind': 'ok', 'code': 'covered', 'label': '✔ Dans un lot scellé'}
        else:
            row['effective'] = row['state']
        if not row['counted']:
            continue
        counted += 1
        effective = row['effective']
        if KIND_ORDER[effective['kind']] > KIND_ORDER[kind]:
            kind = effective['kind']
        if effective['kind'] != 'ok':
            problems += 1
        if effective['code'] == 'covered' or row.get('optional'):
            continue  # facultatif : pas verifie a chaque fois, sa date ne vieillit pas le lot global
        if row['is_sealed'] and not row['last_verif']:
            stamp = row['sealed']
        else:
            stamp = row['last_verif']
        if not stamp:
            never = True
        elif oldest is None or stamp < oldest:
            oldest = stamp
    if kind == 'ok':
        label = '✔ Tous les lots sont valides'
    elif kind == 'warn':
        label = f'⚠ Vérif recommandée ({plural(problems, "lot")})'
    else:
        label = f'✘ {plural(problems, "lot")} à traiter'
    return {
        'kind': kind,
        'label': label,
        'complete': kind == 'ok',
        'last_verif': None if never else oldest,
        'never_verified': never,
        'lot_count': counted,
    }


def attention_rank(row: dict[str, Any]) -> int:
    """Ce qu'un lot demande comme attention, pour le ranger : 3 rouge (a traiter), 2 orange (verif recommandee),
    1 valide mais une peremption ou une revision approche, 0 rien a faire, -1 lot archive. Un simple regroupement
    (rien d'attendu, rien dedans) ne compte que par ses sous-lots."""
    if not row.get('active', True):
        return -1
    if row.get('counted') is False:
        return 0
    kind = (row.get('effective') or row['state'])['kind']
    if kind != 'ok':
        return 3 if kind == 'bad' else 2
    soon = sum(row.get(key, 0) for key in ('expiring_soon_count', 'revision_late_count', 'revision_soon_count',
                                           'disinfection_late_count', 'disinfection_soon_count'))
    return 1 if soon else 0


def attention_order(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Lignes de lots en profondeur d'abord ('id', 'parent') reordonnees pour que, a chaque niveau, les branches a
    traiter passent devant les autres : l'arborescence reste intacte (chaque lot suivi de ses sous-lots) et l'ordre
    d'origine departage les egalites. Une branche vaut le lot le plus a traiter qu'elle contient."""
    ids = {row['id'] for row in rows}
    children: dict[str, list[dict[str, Any]]] = {}
    roots = []
    for row in rows:
        if row.get('parent') in ids and row['parent'] != row['id']:
            children.setdefault(row['parent'], []).append(row)
        else:
            roots.append(row)
    ranks = {}

    def rank(row: dict[str, Any]) -> int:
        if row['id'] not in ranks:
            ranks[row['id']] = attention_rank(row)  # garde-fou contre un cycle
            ranks[row['id']] = max([ranks[row['id']]] + [rank(child) for child in children.get(row['id'], [])])
        return ranks[row['id']]

    ordered = []
    done = set()

    def walk(level: list[dict[str, Any]]) -> None:
        for row in sorted(level, key=lambda row: -rank(row)):  # tri stable : ordre d'origine a egalite
            if row['id'] in done:
                continue
            done.add(row['id'])
            ordered.append(row)
            walk(children.get(row['id'], []))

    walk(roots)
    walk(rows)  # cycle eventuel (ne devrait pas exister)
    return ordered


def _preloaded_core(lot: Lots, today: date, preload: LotPreload) -> dict[str, Any]:
    """_lot_core d'un lot d'un arbre deja lu (LotPreload) : memes champs que sans preload, nom du lot remplace
    compris (que _lot_core laisse vide pour les listes)."""
    row = _lot_core(lot, today, preload.items[lot.id], preload)
    if lot.replaces_id:
        replaced = preload.tree.get(lot.replaces_id)
        row['replaces_name'] = replaced.name if replaced is not None else lot.replaces.name
    return row


def _lot_global(root: Lots, today: date) -> dict[str, Any] | None:
    tree = root.descendants()
    if len(tree) <= 1:
        return None
    # tout l'arbre lu en quelques requetes (items, exigences, signalements...) au lieu d'une quinzaine par sous-lot
    preload = LotPreload(tree)
    rows = []
    for sub_lot in tree:
        row = _preloaded_core(sub_lot, today, preload)
        row['depth'] = sub_lot.depth
        rows.append(row)
    for sub_lot, row in zip(tree, rows):
        # cache dans la hierarchie (B+ du VPS) : les fronts l'enlevent de l'arbre, hors gestion des lots du poste
        row['hidden'] = hidden_in_verif(sub_lot, row)
    summary = aggregate_tree(rows)
    rows = attention_order(rows)  # sous-lots a traiter en haut, sous leur parent
    keep = ('id', 'name', 'lot_type_name', 'storage', 'storage_kind', 'seal_required', 'parent', 'depth', 'is_sealed', 'sealed',
            'last_verif', 'last_verif_by', 'item_count', 'expired_count', 'revision_late_count', 'disinfection_late_count', 'complete', 'verif_recommended', 'state', 'effective',
            'counted', 'optional', 'optional_periodic', 'optional_due', 'label_only', 'periodic_due', 'unusable', 'hide_type', 'slots_missing', 'assembled', 'replaces_name', 'hidden', 'unplaced')
    summary.update({
        'id': root.id,
        'name': root.name,
        'lots': [{key: row[key] for key in keep} for row in rows],
    })
    return summary


def lot_global(lot: Lots, today: date) -> dict[str, Any] | None:
    """Lot global (racine) du lot et etat de chacun de ses lots ; None si le lot n'a ni parent ni sous-lot.
    Garde en cache (datacache) pour tout l'arbre : la fiche d'un sac du VPS reprend le calcul fait pour le VPS ou
    un autre de ses sacs. Resultat partage : ne pas le modifier."""
    root = lot.root()
    return datacache.cached(('lot_global', root.id, is_anonymized(), today), lambda: _lot_global(root, today))


def lot_dict(lot: Lots, local: bool = False, with_items: bool = False, today: date | None = None,
             with_global: bool = True, preload: LotPreload | None = None) -> dict[str, Any]:
    """`preload` (services.LotPreload) : donnees de toute une liste de lots deja lues (lot_list)."""
    today = today or timezone.localdate()
    if preload is not None:
        items = preload.items[lot.id]
        ancestors = preload.ancestors(lot)
        children = preload.children[lot.id]
    else:
        items = list(lot.items.select_related('pack__item_type').filter(status=ItemStatus.ACTIVE).order_by('iid'))
        ancestors = lot.ancestors()
        children = lot.children.filter(active=True)
    data = _lot_core(lot, today, items, preload)
    # le lot Stock (stock0) n'existe que pour la base : jamais dans le chemin ni comme parent affiche (Hippolyte,
    # 2026-12-05 : « pourquoi le stock est dans la salle tech ? »)
    ancestors = [parent for parent in ancestors if parent.lot_type_id != STOCK_LOT_TYPE]
    data['parent_name'] = ancestors[0].name if ancestors else ''
    # hidden : lot cache dans la hierarchie (B+ du VPS), saute par le fil « Dans : » du web
    data['path'] = [{'id': parent.id, 'name': parent.name, 'hidden': hidden_in_verif(parent)}
                    for parent in reversed(ancestors)]
    data['children'] = [
        {'id': child.id, 'name': child.name}
        for child in sorted(children, key=lambda child: (child.name.lower(), child.id))
    ]
    if with_global:
        data['global'] = lot_global(lot, today)
    if preload is None:
        # lot d'ou part sa vérif (Lots.verif_root) : les fronts y chargent la vérif en cascade (le VPS pour ses
        # armoires) ; un sac du B+ se verifie seul. Pas dans les listes (preload) : le detail du lot suffit
        data['verif_root'] = lot.verif_root().id
    descendants: list[Lots] = []
    sub_preload: LotPreload | None = None
    if preload is None and (with_items or (lot.is_sealed and children)):
        # sous-lots (en profondeur d'abord) lus en une fois, avec leurs items, exigences... (LotPreload)
        descendants = lot.descendants(include_self=False)
        sub_preload = LotPreload(descendants) if descendants else None
    if preload is None and lot.is_sealed and children:
        # lot scelle : valide jusqu'a la premiere peremption sous le scelle, sous-lots compris (comme lot_list)
        sealed_items = items + [item for sub_lot in descendants for item in sub_preload.items[sub_lot.id]]
        data['valid_until'] = _date(min((item.pack.peremption for item in sealed_items if item.pack.peremption),
                                        default=None))
    if preload is None:
        data['slots'] = lot_slots(lot, children, today)
        # lot d'un referentiel (B+) : pas d'etiquette, verifie par ses sacs (services.virtual_lot)
        data['virtual'] = virtual_lot(lot)
    if with_items:
        # fiche du lot : vérif en cours (suivi en direct) sur ce lot ou un lot qui le contient, qui la fait
        data['verif_live'] = verif_on(lot)
        _add_items(data, lot, items, today)
        # sous-lots (en profondeur d'abord) : une verif du lot les couvre aussi
        data['descendants'] = []
        for sub_lot in descendants:
            sub_items = sub_preload.items[sub_lot.id]
            row = _preloaded_core(sub_lot, today, sub_preload)
            row['depth'] = sub_lot.depth
            row['parent'] = sub_lot.parent_id  # repartition des items par lot (services.assign_items)
            # cache dans la vérif en cascade : les fronts remontent ses sous-lots dans son parent (parentIdOf)
            row['hidden'] = hidden_in_verif(sub_lot, row)
            row['virtual'] = virtual_lot(sub_lot)
            _add_items(row, sub_lot, sub_items, today)
            data['descendants'].append(row)
    if local:
        data.update(lot_local_fields(lot, preload))
    return data


def lot_local_fields(lot: Lots, preload: LotPreload | None = None) -> dict[str, Any]:
    """Champs du detail d'un lot reserves au poste et aux roles gestion et admin (local=True de lot_dict) : cles et
    URLs des etiquettes, contenu propre, etiquettes de comptage, repartition du referentiel."""
    data: dict[str, Any] = {
        'verif_key': lot.verif_key,
        'verif_key_expires': _date(lot.verif_key_expires),
        'private_url': public_url('verif', lot=lot_code(lot.id), key=lot.verif_key),
        'seal_url': public_url('seal', lot=lot_code(lot.id), s=lot.seal_code) if lot.is_sealed else '',
        # etiquette d'ouverture, a ranger dans le lot scelle : la scanner ouvre le scelle
        'seal_open_url': (public_url('unseal', lot=lot_code(lot.id), c=lot.seal_open_code)
                          if lot.is_sealed and lot.seal_open_code else ''),
        'own_content': lot_own_content(lot, preload),
    }
    if preload is None:
        data['count_labels'] = count_labels(lot)
        data['distribution'] = lot_distribution(lot)  # repartition du referentiel entre ses sacs
    return data


def stock_count_url(item_type: ItemType) -> str:
    """Etiquette de comptage du stock d'un item compte : <base>/count?t=<type>, avec le rangement ou elle est collee
    (r, pour l'afficher) ; le compte est celui de tout le stock."""
    if item_type.count_storage_id:
        return public_url('count', t=item_type.type, r=lot_code(item_type.count_storage_id))
    return public_url('count', t=item_type.type)


def count_labels(lot: Lots, preload: LotPreload | None = None) -> list[dict[str, Any]]:
    """Etiquettes de comptage d'un lot (« Combien de … ? ») : une par emplacement, avec tous les items comptes qui y
    sont attendus (pochette sucre : sucres + gobelets ; boite de piles : AA + AAA). La scanner a la vérif ouvre leurs
    compteurs (<base>/count?lot=<lot>&t=<types>). `preload` : exigences deja lues pour tous les lots (debug_codes)."""
    if lot.lot_type.storage:
        # rangement du stock : etiquettes de comptage du stock des items comptes qui y sont ranges (une par type)
        return [{'location': '', 'stock': True,
                 'types': [{'type': item_type.type, 'name': item_type.name, 'required': 0}],
                 'url': stock_count_url(item_type)}
                for item_type in ItemType.objects.filter(counted=True, archived=False, count_storage=lot).order_by('name')]
    groups: dict[str, list[Any]] = {}
    for row in lot_requirements(lot, preload):
        if row.item_type.counted:
            groups.setdefault(row.location or '', []).append(row)
    return [{
        'location': location, 'stock': False,
        'types': [{'type': row.item_type_id, 'name': row.item_type.name, 'required': row.required} for row in rows],
        'url': public_url('count', lot=lot_code(lot.id), t=','.join(row.item_type_id for row in rows)),
    } for location, rows in groups.items()]


def _slot_lot(lot: Lots, today: date) -> dict[str, Any]:
    core = _lot_core(lot, today)
    return {'id': lot.id, 'name': lot.name, 'lot_type': lot.lot_type_id, 'lot_type_name': lot.lot_type.name,
            'state': core['state'], 'parent_name': lot.parent.name if lot.parent_id else '',
            'replaces': lot.replaces_id or '', 'replaces_name': lot.replaces.name if lot.replaces_id else ''}


def lot_slots(lot: Lots, children: QuerySet, today: date) -> list[dict[str, Any]]:
    """Lots exiges du type du lot (LotTypeSlot) et ce qui les occupe : sous-lots ranges dans chaque place, places
    vides, lots disponibles pour une place a l'assemblage (valides en premier) et lots qui peuvent remplacer un lot
    fixe (Gestion des lots du poste)."""
    slots = list(lot.lot_type.slots.all())
    if not slots:
        return []
    names = dict(LotType.objects.filter(type__in={code for slot in slots for code in slot.accepted})
                 .values_list('type', 'name'))
    children = list(lot.children.select_related('lot_type', 'replaces').filter(active=True))
    rows = []
    for slot, taken in assign_slots(slots, children)[0]:
        candidates = [_slot_lot(other, today) for other in slot_candidates(lot, slot)]
        candidates.sort(key=lambda row: KIND_ORDER[row['state']['kind']])  # valides en premier (tri stable)
        rows.append({
            'id': slot.id, 'name': slot.name, 'mode': slot.mode, 'quantity': slot.quantity, 'optional': slot.optional,
            'accepted': [{'type': code, 'name': names.get(code, code)} for code in slot.accepted],
            'lots': [_slot_lot(child, today) for child in taken],
            'missing': slot.quantity - len(taken),
            'available': candidates if slot.mode == 'assembly' else [],
            'available_ok': sum(1 for row in candidates if row['state']['kind'] == 'ok'),
            'candidates': candidates if slot.mode == 'fixed' else [],
        })
    return rows


def lot_own_content(lot: Lots, preload: LotPreload | None = None) -> dict[str, Any]:
    """Contenu propre d'un lot, tel que la TECH l'edite (Gestion des lots) : items en plus du type (extra) et
    emplacements de ce lot (location None : celui du type), ordre de ses emplacements (vide : celui du type)."""
    if preload is not None:
        content = sorted(preload.content[lot.id], key=lambda row: (row.item_type.name, row.item_type_id))
    else:
        content = lot.content.select_related('item_type').order_by('item_type__name', 'item_type_id')
    return {
        'locations': list(lot.locations or []),
        'rows': [
            {'type': row.item_type_id, 'type_name': row.item_type.name, 'extra': row.extra, 'removed': row.removed,
             'location': row.location}
            for row in content
        ],
    }


def seal_opening_dict(lot: Lots) -> dict[str, Any]:
    """Scelle tel qu'il etait quand son etiquette d'ouverture a ete scannee (ecran d'ouverture des fronts) : pose
    quand, par qui, valide ou non a l'ouverture (aucun item perime, inutilisable ou desactive sous le scelle) et
    jusqu'a quand le contenu etait valide (premiere peremption, sous-lots compris)."""
    opened = timezone.localtime(lot.unsealed).date() if lot.unsealed else timezone.localdate()
    items = [item for sub_lot in lot.descendants()
             for item in sub_lot.items.select_related('pack__item_type').filter(status=ItemStatus.ACTIVE)]
    return {
        'sealed': _date(lot.sealed),
        'sealed_by': _who(lot.sealed_by),
        'seal_number': lot.seal_number,
        'opened': _date(lot.unsealed),
        'valid': lot.sealed is not None and not any(item.needs_replacement(opened) for item in items),
        'valid_until': _date(min((item.pack.peremption for item in items if item.pack.peremption), default=None)),
    }


def _add_items(data: dict[str, Any], lot: Lots, items: list[Items], today: date) -> None:
    # facultatif dans ce lot (attendu facultatif ou sous-lot facultatif) : non scanne, il ne retient pas le lot
    _, optional = optional_types(lot)

    def row(item: Items) -> dict[str, Any]:
        result = item_dict(item, today)
        result['optional'] = optional(item)
        return result
    data['items'] = [row(item) for item in items]
    data['missing_items'] = [
        row(item)
        for item in lot.items.select_related('pack__item_type').filter(status=ItemStatus.MISSING).order_by('iid')
    ]


def _subtree_valid_until(row: dict[str, Any], by_parent: dict[str | None, list[dict[str, Any]]]) -> str | None:
    """Premiere peremption d'un lot et de tous ses sous-lots (lignes de lot_list, 'valid_until' de chacun)."""
    dates: list[str] = []
    seen: set[str] = set()
    stack = [row]
    while stack:
        current = stack.pop()
        if current['id'] in seen:  # garde-fou contre un cycle
            continue
        seen.add(current['id'])
        if current['valid_until']:
            dates.append(current['valid_until'])
        stack.extend(by_parent.get(current['id'], []))
    return min(dates, default=None)  # dates ISO : l'ordre des chaines est celui des dates


def lot_list(lots: QuerySet, local: bool = False, today: date | None = None, attention: bool = False
            ) -> list[dict[str, Any]]:
    """Liste de lots dans l'ordre de l'arborescence (chaque lot global suivi de ses sous-lots), avec pour chaque
    lot sa profondeur et l'etat de son lot global. 'attention_order' donne la place du lot quand les lots a traiter
    passent en haut (attention_order) ; attention=True renvoie directement la liste dans cet ordre."""
    today = today or timezone.localdate()
    lots = list(lots)
    ids = {lot.id for lot in lots}
    children: dict[str | None, list[Lots]] = {}
    for lot in lots:
        if lot.parent_id in ids:
            children.setdefault(lot.parent_id, []).append(lot)
    for siblings in children.values():
        siblings.sort(key=lambda child: (*custom_order_key(child), child.name.lower(), child.id))  # comme Lots.descendants
    ordered = []
    seen = set()

    def walk(lot: Lots, depth: int, root: Lots) -> None:
        if lot.id in seen:
            return
        seen.add(lot.id)
        ordered.append((lot, depth, root))
        for child in children.get(lot.id, []):
            walk(child, depth + 1, root)

    # lots globaux dans l'ordre choisi, puis dans celui de la requete (tri stable)
    for lot in sorted((lot for lot in lots if lot.parent_id not in ids), key=custom_order_key):
        walk(lot, 0, lot)
    for lot in lots:  # cycle eventuel (ne devrait pas exister)
        walk(lot, 0, lot)
    rows: list[dict[str, Any]] = []
    trees: dict[str, list[dict[str, Any]]] = {}
    preload = LotPreload(lots)  # quelques requetes pour toute la liste, au lieu de cinq par lot
    for lot, depth, root in ordered:
        row = lot_dict(lot, local=local, today=today, with_global=False, preload=preload)
        row['depth'] = depth
        row['root'] = root.id
        row['hidden'] = hidden_in_verif(lot, row)  # cache dans la hierarchie : saute par l'Etat des lots du web
        row['virtual'] = virtual_lot(lot)  # B+ de referentiel : un de ses sacs coche au « Départ » coche le B+
        row['description'] = lot.lot_type.description  # recherche de la page « Départ » (autres noms, marques)
        row['sort_order'] = lot.sort_order  # ordre choisi parmi ses freres (ecran « Ordre des lots »), None : pas range
        row['tree_order'] = len(rows)  # place dans l'arborescence sans le tri par couleur (ecran « Ordre des lots »)
        rows.append(row)
        trees.setdefault(root.id, []).append(row)
    # lot scelle : valide jusqu'a la premiere peremption sous le scelle, sous-lots compris (Etat des lots)
    by_parent: dict[str | None, list[dict[str, Any]]] = {}
    for row in rows:
        by_parent.setdefault(row['parent'], []).append(row)
    for row in rows:
        if row['is_sealed']:
            row['valid_until'] = _subtree_valid_until(row, by_parent)
    for root_id, tree in trees.items():
        if len(tree) <= 1:
            continue
        summary = aggregate_tree(tree)
        summary.update({'id': root_id, 'name': tree[0]['name']})
        for row in tree:
            row['global'] = summary
    ordered = attention_order(rows)
    for index, row in enumerate(ordered):
        row['attention_order'] = index
    return ordered if attention else rows


def user_dict(user: Secouristes, local: bool = False) -> dict[str, Any]:
    data = {
        'matricule': user.matricule,
        'prenom': user.prenom,
        'role': user.role,
        'role_label': user.get_role_display(),
        'fonction': user.fonction,  # role dans l'equipe, texte libre (sans effet sur les droits)
        'privileged': user.privileged,  # gestion ou admin (mode privilegie du front)
        'has_pin': user.has_pin,
        'pin_required': user.pin_required,
        'pin_mode': user.pin_mode,  # '' : reglage par defaut du serveur, 'required' ou 'disabled'
        'pin_can_disable': user.pin_can_disable,  # PIN facultatif : l'utilisateur peut le supprimer (reglages web)
        'pin_mandatory': user.pin_mandatory,  # code obligatoire (admin, pin_mode required ou role du reglage serveur)
        'pin_at_login': user.pin_at_login or user.pin_at_login_locked,  # « Demander a chaque connexion »
        'pin_at_login_locked': user.pin_at_login_locked,  # code a la connexion obligatoire (admin, mode, role)
        'active': user.active,
        'key_expires': _date(user.key_expires),
        'pin_blocked': user.pin_blocked is not None,
        'pin_reset_required': user.pin_reset_required,
        'default_contact': user.default_contact,
        'web_prefs': user.web_prefs_full(),  # reglages du front web (models.WEB_PREFS), valeurs par defaut comprises
        'guest': user.guest,  # carte d'invite (secouriste d'une autre antenne, sans matricule)
    }
    if user.guest:
        expires = user.guest_expires
        data['guest_expires'] = _date(expires)  # fin de la carte, une fois activee
        data['guest_hours'] = user.guest_hours
        data['guest_antenna'] = user.guest_antenna
    if local:
        data['nom'] = user.nom  # pas de nom de famille sur l'API publique (front web)
        contact = user.pin_contact
        data['pin_blocked_since'] = _date(user.pin_blocked)
        data['pin_failures'] = user.pin_failures_total
        data['pin_forgotten'] = user.pin_forgotten
        data['pin_contact'] = contact.matricule if contact else ''
        data['pin_contact_name'] = str(contact) if contact else ''
        data['scanner_volume'] = user.scanner_volume  # choisi par l'utilisateur, null : defaut du serveur
        # notifications web : types permis par le role, et ceux qu'un admin a coupes
        disabled = set(user.push_disabled or [])
        data['push_types'] = [{'type': name, 'label': PUSH_TYPES[name][0], 'enabled': name not in disabled}
                              for name in user.push_role_types()]
        count = getattr(user, 'push_device_count', None)
        data['push_devices'] = user.push_subscriptions.count() if count is None else count
        # passkeys du front web : tant qu'il en a une, plus de connexion par nom et PIN (un admin peut les supprimer)
        passkeys = getattr(user, 'passkey_count', None)
        data['passkeys'] = user.passkeys.count() if passkeys is None else passkeys
        # appareils connectes au front web (web_sessions.py) : bouton « Déconnecter du web » du poste
        sessions = getattr(user, 'web_session_count', None)
        data['web_sessions'] = (user.web_sessions.filter(web_sessions.open_filter()).count() if sessions is None
                                else sessions)
        # reglages du front web avec leur libelle, pour les cases de la fenetre Utilisateurs du poste
        data['web_prefs_list'] = [{'name': name, 'label': label, 'value': user.web_pref(name)}
                                  for name, (label, _) in WEB_PREFS.items()]
        # La cle du badge n'est connue qu'a sa creation ou son renouvellement (seule son empreinte est en base) :
        # elle n'apparait que dans cette reponse-la, pour imprimer le badge.
        key = getattr(user, 'new_key', None)
        if key:
            data['key'] = key
            data['badge_url'] = public_url('badge', m=user.matricule, key=key)
    return data


# Verif envoyee plus de VERIF_SENT_GAP apres son heure (faite hors connexion) : l'heure d'envoi est montree a cote
VERIF_SENT_GAP = Verifs.SENT_GAP


def verif_sent(verif: Verifs) -> str | None:
    """Heure de reception d'une verif faite hors connexion et envoyee plus tard (Verifs.sent_late), None si elle a ete
    envoyee tout de suite."""
    return _date(verif.sent_late())


def verif_dict(verif: Verifs) -> dict[str, Any]:
    return {
        'id': verif.id,
        'lot': verif.lot_id,
        'datetime': _date(verif.datetime),
        'sent': verif_sent(verif),
        'by': _who(verif.by),
        'participants': [_who(value) for value in verif.participants],
        'complete': verif.complete,
        'present_count': verif.present_count,
        'missing_count': verif.missing_count,
        'expired_count': verif.expired_count,
        'replaced_count': verif.replaced_count,
    }


def operation_dict(operation: Operation, names: dict[str, str], undoable: bool = False) -> dict[str, Any]:
    """Ligne du journal des operations. `names` : noms affiches des identites (journal.names). `undoable` : lot
    d'operations qui a garde ses ecritures (voir undo.py) ; annulee, la ligne d'annulation (cancelled_by) doit etre
    chargee avec (select_related)."""
    cancel = operation.cancelled_by
    return {
        'id': operation.id,
        'at': _date(operation.at),
        'kind': operation.kind,
        'kind_label': operation.get_kind_display(),
        'by': operation.by,
        'by_name': names.get(operation.by, operation.by),
        'verified': operation.by.startswith(SOURCE_VERIFIED + ':'),
        'lot': operation.lot_id,
        'lot_name': operation.lot_name,
        'summary': operation.summary,
        'details': operation.details,
        'reconstructed': operation.reconstructed,
        # annulation (admins, page Journal du poste) : annulable, annulee par quelle ligne, quand, par qui, motif
        'undoable': undoable,
        'cancelled': None if cancel is None else {
            'id': cancel.id, 'at': _date(cancel.at), 'by': cancel.by, 'by_name': names.get(cancel.by, cancel.by),
            'reason': cancel.details.get('reason', ''),
        },
    }


# Destinataire SMS : API SMS plus maintenue (voir notifications.py), garde en commentaire.
# def recipient_dict(recipient):
#     # la cle d'identification n'est jamais renvoyee
#     return {
#         'id': recipient.id,
#         'name': recipient.name,
#         'user': recipient.user,
#         'has_password': bool(recipient.password),
#         'active': recipient.active,
#         'last_sent': _date(recipient.last_sent),
#         'last_status': recipient.last_status,
#     }


def server_settings_dict(settings_row: ServerSettings) -> dict[str, Any]:
    return {
        'declared_identity': settings_row.declared_identity,
        'pin_required_roles': list(settings_row.pin_required_roles or []),  # code obligatoire, en plus des admins
        'pin_login_roles': list(settings_row.pin_login_roles or []),  # code a la connexion obligatoire, idem
        'pin_role_choices': [{'value': role, 'label': Role(role).label} for role in PIN_OPTIONAL_ROLES],
        'scanner_volume_default': settings_row.scanner_volume_default,
        'web_barcodes': settings_row.web_barcodes,
        'antenna_name': settings_row.antenna_name,
        # code de l'antenne devant les codes imprimes (fige, voir models.code_prefix) : affiche seulement
        'code_prefix': settings_row.code_prefix,
        'departure_full_verif': settings_row.departure_full_verif,
        'restock_verif_recommended': settings_row.restock_verif_recommended,
        'restock_credit_outings': settings_row.restock_credit_outings,
        'restock_credit_days': settings_row.restock_credit_days,
        'restock_credit_items': settings_row.restock_credit_items,
        'used_button_managers': settings_row.used_button_managers,
        # echanges des previsions proposes seulement s'ils evitent de jeter au moins ce montant (euros, 0 : tous)
        'transfer_min_value': float(settings_row.transfer_min_value),
        'lot_sandbox': settings_row.lot_sandbox,  # bac a sable des lots de l'outil de debug du web
        'guest_hours': settings_row.guest_hours,  # duree de vie des cartes d'invites (heures apres activation)
        # duree des connexions du front web (web_sessions.py), en jours : sans utilisation / au plus
        'web_session_strong_idle_days': settings_row.web_session_strong_idle_days,
        'web_session_strong_max_days': settings_row.web_session_strong_max_days,
        'web_session_pin_idle_days': settings_row.web_session_pin_idle_days,
        'web_session_pin_max_days': settings_row.web_session_pin_max_days,
        'lost_object_message': settings_row.lost_object_message,
    }


def notification_settings_dict(settings_row: NotificationSettings) -> dict[str, int]:
    # delai de l'alerte « expire bientot » des etiquettes privees de lot et des badges (notifications web) ; les
    # evenements et destinataires SMS ne sont plus exposes (API SMS plus maintenue, voir notifications.py)
    return {'key_expiry_warning_days': settings_row.expiry_warning_days}
