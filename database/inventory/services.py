# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          services.py
#       -\-    _|__
#        |\___/  . \        Created on 29 Sep. 2026 at 14:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Logique metier de l'inventaire : verifs, mouvements d'items, etat des stocks."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Any
from collections.abc import Callable

from django.db import transaction
from django.db.models import Count, F, Q
from django.utils import timezone

from . import counted, datacache, gauges, journal, movements, notifications, packs, webpush
from .idendity import ANONYMOUS_OPENING, SOURCE_DECLARED, parse_identity, short_identity_name
from .models import (
    ItemMovement, ItemRevision, ItemStatus, Items, ItemsPacks, ItemType, LotContent, LotRequirements, Lots, LotType, LotTypeSlot, MovementKind,
    OperationKind, SlotMode,
    ProblemReport, ReportStatus, RestockNote, STOCK_LOT_TYPE, SeenWhile, ServerSettings, VerifItem, Operation, VerifResult,
    Verifs, add_months, generate_key, name_key, MAINTENANCE,
    qrprotec_setting, revision_blocked_q,
)

if TYPE_CHECKING:
    from django.db.models.query import QuerySet
    from collections.abc import Collection, Iterable, Iterator, Mapping, Sequence


class VerifTitles:
    """Noms qui resument une verif (ligne de « Vérifs récentes », carte terminee du suivi en direct) : les lots
    verifies, un lot parent remplacant ses sous-lots seulement s'ils y sont tous (les 2 sacs du B+ → « B+ ») ; un ou
    deux rangements du Stock gardent leur nom, pas « Stock » (Hippolyte, 2026-11-15). Sous-lots comptes : actifs et
    non facultatifs. Un lot verifie dont les sous-lots n'y sont pas tous, sans contenu a lui (le Stock, 0 item) et
    avec un sous-lot nomme n'est qu'un cadre : ni nomme ni compte."""

    def __init__(self, parents: dict[str, str | None] | None = None) -> None:
        self.parents = dict(Lots.objects.values_list('id', 'parent_id')) if parents is None else parents
        self.children = defaultdict(list)
        self.lots: dict[str, Lots | None] = {}
        for lot in Lots.objects.select_related('lot_type').filter(active=True, parent__isnull=False):
            if not optional_lot(lot):
                self.children[lot.parent_id].append(lot.id)
        self.no_own: dict[str, bool] = {}

    def _lot(self, lot_id: str) -> Lots | None:
        if lot_id not in self.lots:
            self.lots[lot_id] = Lots.objects.select_related('lot_type').filter(id=lot_id).first()
        return self.lots[lot_id]

    def _without_content(self, lot_id: str) -> bool:
        # lot sans contenu a lui (B+ de referentiel, lot cache) : verifie par ses sous-lots, pas d'etape a lui
        if lot_id not in self.no_own:
            lot = self._lot(lot_id)
            self.no_own[lot_id] = bool(lot) and (virtual_lot(lot) or hidden_in_verif(lot))
        return self.no_own[lot_id]

    def _ancestors(self, lot_id: str) -> Iterator[str]:
        seen = set()
        while self.parents.get(lot_id) and lot_id not in seen:
            seen.add(lot_id)
            lot_id = self.parents[lot_id]
            yield lot_id

    def names(self, lots: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], set[str]]:
        """lots : [{'id', 'name', 'complete', 'parent', '_own' (contenu a lui compte)}] -> (lots qui nomment la
        verif, ids des lots cadres a ne pas compter)."""
        verified = {lot['id'] for lot in lots}
        memo = {}

        def covered(lot_id: str) -> bool:
            if lot_id not in memo:
                memo[lot_id] = False  # garde contre une boucle
                kids = self.children.get(lot_id, [])
                memo[lot_id] = bool((lot_id in verified or (kids and self._without_content(lot_id)))
                                    and all(covered(kid) for kid in kids))
            return memo[lot_id]

        def top_covered(lot_id: str) -> str:
            while self.parents.get(lot_id) and covered(self.parents[lot_id]):
                lot_id = self.parents[lot_id]
            return lot_id

        by_id = {lot['id']: lot for lot in lots}
        chosen = []
        for lot in lots:
            lot_id = top_covered(lot['id']) if covered(lot['id']) else lot['id']
            if lot_id not in chosen:
                chosen.append(lot_id)
        named_under = {parent for lot_id in chosen for parent in self._ancestors(lot_id)}
        frames = {lot_id for lot_id in chosen
                  if not covered(lot_id) and lot_id in named_under and not by_id[lot_id].get('_own')}
        result = []
        for lot_id in chosen:
            if lot_id in frames:
                continue
            if lot_id in by_id:
                result.append({key: value for key, value in by_id[lot_id].items() if key != '_own'})
            else:
                lot = self._lot(lot_id)
                result.append({'id': lot_id, 'name': lot.name if lot else '?', 'parent': self.parents.get(lot_id),
                               'complete': all(under['complete'] for under in lots
                                               if lot_id in self._ancestors(under['id']))})
        return result, frames

    @staticmethod
    def row(verif: Verifs) -> dict[str, Any]:
        return {'id': verif.lot_id, 'name': verif.lot.name, 'complete': verif.complete, 'parent': verif.lot.parent_id,
                '_own': verif.present_count + verif.missing_count + verif.expired_count > 0}

    def for_verifs(self, verif_ids: list[int]) -> tuple[list[dict[str, Any]], int]:
        """Verifs enregistrees (une par etape d'une cascade, chacune avec sa verif groupee : meme instant, meme
        personne) -> (noms, nombre de lots verifies sans les cadres)."""
        heads = list(Verifs.objects.filter(id__in=verif_ids, lot__isnull=False))
        if not heads:
            return [], 0
        query = Q()
        for head in heads:
            query |= Q(datetime=head.datetime, by=head.by)
        by_lot: dict[str, dict[str, Any]] = {}
        for verif in Verifs.objects.select_related('lot').filter(query, lot__isnull=False).order_by('datetime', 'id'):
            by_lot.pop(verif.lot_id, None)
            by_lot[verif.lot_id] = self.row(verif)  # lot revu a plusieurs etapes : sa derniere verif
        lots = list(by_lot.values())
        names, frames = self.names(lots)
        return names, len(lots) - len(frames)


def restock_credit(lot: Lots, settings_row: ServerSettings | None = None) -> dict[str, Any] | None:
    """Credit de confiance du reassort (reglage restock_verif_recommended decoche) : {'outings_left', 'until'} tant
    que le lot n'a pas eu plus de restock_credit_outings sorties, plus de restock_credit_items items reassortis ni plus
    de restock_credit_days jours depuis sa derniere verif complete, sinon None. None aussi quand le reglage est coche (tout reassort recommande la verif),
    pour un rangement du stock ou un lot jamais verifie."""
    settings_row = settings_row or ServerSettings.get()
    if settings_row.restock_verif_recommended or lot.lot_type.storage or not lot.last_verif:
        return None
    until = lot.last_verif + timedelta(days=settings_row.restock_credit_days)
    left = settings_row.restock_credit_outings - lot.outings
    # score de fiabilite : plus il y a d'items reassortis depuis la derniere verif complete, moins le lot est fiable
    items_left = settings_row.restock_credit_items - lot.restocked_items
    if left < 0 or items_left < 0 or timezone.now() > until:
        return None
    datacache.until(until)  # etat d'un lot garde en cache : le credit se termine a cette heure-la
    return {'outings_left': left, 'items_left': items_left, 'until': until}


def apply_restock(lot: Lots, identity: str, now: datetime, count: int) -> list[str]:
    """Reassort de `count` items dans `lot` sans verif complete. Reglage du serveur coche (defaut) : verif
    recommandee pour les suivants dans tous les cas. Decoche : sous le credit de confiance (restock_credit), le lot
    revient au vert (« réassorti »), meme rentre d'une liste ou marque utilise ; credit epuise : verif recommandee.
    Un scelle ouvert reste recommande. Rien pour un rangement du stock. Renvoie les champs modifies."""
    if lot.lot_type.storage:
        return []
    lot.restocked = now
    lot.restocked_by = identity
    lot.restocked_items += count  # compte dans le credit de confiance des ce reassort
    fields = ['restocked', 'restocked_by', 'restocked_items']
    if restock_credit(lot) is None:
        # la prochaine personne devra verifier tout le lot
        lot.verif_recommended = True
        lot.restocked_count += count
        return fields + ['verif_recommended', 'restocked_count']
    if lot.verif_recommended and (lot.back_from_list or lot.marked_used or lot.restocked_count):
        lot.verif_recommended = False
        lot.back_from_list = ''
        lot.marked_used = None
        lot.marked_used_by = ''
        lot.restocked_count = 0
        fields += ['verif_recommended', 'back_from_list', 'marked_used', 'marked_used_by', 'restocked_count']
    return fields


def count_outing(lots: list[Lots]) -> None:
    """Une sortie de plus (liste de depart validee, lot marque utilise) pour le credit de confiance du reassort."""
    ids = [lot.id for lot in lots if not lot.is_sealed and not lot.lot_type.storage]
    if ids:
        Lots.objects.filter(id__in=ids).update(outings=F('outings') + 1)


def display_name(identity: str | None) -> str:
    return parse_identity(identity)['display_name'] if identity else '?'


def _items_queryset() -> QuerySet:
    return Items.objects.select_related('pack__item_type__group', 'location__lot_type')


def save_items(items: list[Items], fields: list[str]) -> None:
    """Enregistre `fields` de chaque item, comme Items.objects.bulk_update, en un UPDATE par groupe d'items qui
    prennent les memes valeurs. bulk_update ecrit un CASE WHEN par champ et par item : pour une verif de 30 items, sa
    construction coutait plus cher que la verif elle-meme (processeur de portable, Python sur un coeur). Les items
    d'une verif partagent presque tous les memes valeurs (statut, lot, date et auteur du passage) : quelques UPDATE
    courts. Pas de signaux, comme bulk_update."""
    attnames = [Items._meta.get_field(field).attname for field in fields]
    groups = defaultdict(list)
    for item in items:
        groups[tuple(getattr(item, name) for name in attnames)].append(item.pk)
    for values, pks in groups.items():
        for start in range(0, len(pks), 500):  # limite de variables d'une requete SQLite
            Items.objects.filter(pk__in=pks[start:start + 500]).update(**dict(zip(attnames, values)))


def _location_filter(lot: Lots | None) -> Q:
    return Q(location=lot) if lot is not None else Q(location__isnull=True)


def in_stock_q(prefix: str = '') -> Q:
    """Items en stock : hors de tout lot, ou ranges dans un rangement du stock (armoire, tiroir...)."""
    return Q(**{f'{prefix}location__isnull': True}) | Q(**{f'{prefix}location__lot_type__storage': True})


def last_storage(item_type: ItemType) -> str | None:
    """Dernier rangement du stock (actif) ou des items de ce type ont ete ranges : reception directement dans le
    rangement, ou items deplaces dedans ensuite. None si ce type n'a jamais ete range nulle part."""
    places = Lots.objects.filter(lot_type__storage=True, active=True).exclude(lot_type_id=STOCK_LOT_TYPE)
    received = (Items.objects.filter(pack__item_type=item_type, location__in=places)
                .order_by('-added').values_list('added', 'location_id').first())
    moved = (ItemMovement.objects.filter(item_type=item_type, kind=MovementKind.MOVE, to_lot__in=places)
             .order_by('-at').values_list('at', 'to_lot_id').first())
    latest = max((row for row in (received, moved) if row), default=None, key=lambda row: row[0])
    return latest[1] if latest else None


def storage_of_origin(iids: list[str]) -> dict[str, Lots | None]:
    """Rangement du stock d'ou chaque item est sorti (sa derniere sortie), s'il est toujours actif : {iid: lot}, None
    pour un item sorti du stock sans rangement (ou d'un rangement supprime depuis). Au retour d'une liste, chaque item
    y est remis : on fait confiance aux secouristes pour le ranger a sa place."""
    origin = {}
    for move in (ItemMovement.objects.select_related('from_lot__lot_type').filter(item_id__in=list(iids),
                                                                                 kind=MovementKind.OUT)
                 .order_by('at', 'id')):
        lot = move.from_lot
        origin[move.item_id] = lot if lot is not None and lot.active and lot.lot_type.storage else None
    return {iid: origin.get(iid) for iid in iids}


def return_to_origin(iids: list[str], identity: str, context: SeenWhile) -> dict[str, Lots | None]:
    """Remet des items rentres dans le rangement d'ou ils sont sortis (ou dans le stock sans rangement), voir
    storage_of_origin. Rend {iid: lot ou None} de ce qui a ete range."""
    by_place = defaultdict(list)
    places = {}
    for iid, lot in storage_of_origin(iids).items():
        by_place[lot.id if lot else None].append(iid)
        places[lot.id if lot else None] = lot
    done = {}
    for key, group in by_place.items():
        result = move_items(group, places[key], identity, context)
        done.update({iid: places[key] for iid in result['moved']})
    return done


def clean_location(location: str | None) -> str:
    return ' '.join(str(location or '').split())[:64]


@dataclass
class Requirement:
    """Exigence d'un lot : celle de son type, avec les items en plus du lot (extra) et son emplacement dans ce lot."""
    item_type: ItemType
    quantity: int
    location: str
    extra: int = 0
    # facultatif a la verif (voir LotRequirements.optional) : le lot se valide sans, ses items non scannes restent
    # ou ils etaient
    optional: bool = False
    # attendu d'un type a unites (ItemType.unit, ex : 200 mL de serum phy) : quantity est en unites, et chaque item
    # d'un sous-type en remplit fills[sous-type] (noms des sous-types dans names)
    fills: dict = field(default_factory=dict)
    names: dict = field(default_factory=dict)

    @property
    def unit(self) -> str:
        return self.item_type.unit

    @property
    def is_group(self) -> bool:
        """Attendu d'un type parent (a unites, ou sans unite comme « Bandes ») rempli par ses sous-types."""
        return self.item_type.is_unit_group

    @property
    def item_type_id(self) -> str:
        return self.item_type.pk

    @property
    def required(self) -> int:
        """Minimum qui retient le lot : 0 pour un attendu facultatif (quantity reste le nombre prevu)."""
        return 0 if self.optional else self.quantity


def unit_members(preload: LotPreload | None = None) -> dict[str, dict[str, tuple[int, str]]]:
    """Sous-types des types a unites : {type a unites: {sous-type: (unites remplies, nom)}} (ItemType.group)."""
    if preload is not None:
        return preload.unit_members
    result: defaultdict[str, dict[str, tuple[int, str]]] = defaultdict(dict)
    for group_id, type_id, fills, name in (ItemType.objects.filter(group__isnull=False)
                                           .values_list('group_id', 'type', 'fills', 'name')):
        result[group_id][type_id] = (max(1, fills), name)
    return dict(result)


def with_units(rows: list[Requirement], preload: LotPreload | None = None) -> list[Requirement]:
    """Complete les attendus d'un type a unites avec ses sous-types (Requirement.fills et names)."""
    if not any(row.item_type.is_unit_group for row in rows):
        return rows
    members = unit_members(preload)
    for row in rows:
        if row.item_type.is_unit_group:
            subtypes = members.get(row.item_type_id, {})
            row.fills = {code: value[0] for code, value in subtypes.items()}
            row.names = {code: value[1] for code, value in subtypes.items()}
    return rows


def amount_text(count: int, unit: str, name: str, times: str = ' × ') -> str:
    """Quantite d'un type : « 50 mL de Sérum phy » pour un type a unites, « 3 × Bandes » sinon."""
    if unit == 'L' and abs(count) >= 1000:  # O2 : les recommandations parlent en m³ (1 m³ = 1000 L)
        cubic = f'{count / 1000:.2f}'.rstrip('0').rstrip('.').replace('.', ',')
        return f"{count} L ({cubic} m³) de {name}"
    return f"{count} {unit} de {name}" if unit else f"{count}{times}{name}"


def lacking_text(row: dict[str, Any], times: str = ' × ') -> str:
    """Ce qui manque sur une ligne de requirements_status : « 3 × Compresses », ou pour un type parent
    « 50 mL de Sérum phy (2 × Sachet…) » / « 3 × Bandes (3 × Bandes L) » avec le sous-type a prendre."""
    lacking = row['required'] - row['present']
    if not row.get('is_group') or row.get('within'):
        return f"{lacking}{times}{row['type_name']}"
    text = amount_text(lacking, row.get('unit'), row['type_name'], times)
    suggest = row.get('suggest')
    return text + (f" ({suggest['count']} × {suggest['type_name']})" if suggest else '')


def gas_units(item: Items) -> int | None:
    """O2 restant d'une bouteille sous un type parent a unites (Hippolyte, 2026-12-08 : « 1 m³ d'O2 » des
    recommandations) : une bouteille a jauge dont le volume est connu y compte pour le gaz qui lui reste au dernier
    releve (pression × volume, en L : gauges.remaining_liters), pas pour la contenance de son type (fills). None :
    pas une telle bouteille, ou jamais relevee (elle compte alors pour sa contenance, comme pleine)."""
    item_type = item.pack.item_type
    if not item_type.gauge or not item_type.group_id or item.gauge_level is None or not item_type.gauge_volume:
        return None
    if not item_type.group.unit:
        return None  # type parent sans unite : une bouteille compte pour 1
    return round(item.gauge_level * item_type.gauge_volume)


def row_weights(fills: dict[str, dict[str, int]], required: dict[str, int], type_id: str,
                item: Items | None = None) -> list[tuple[str, int]]:
    """Attendus d'un lot que remplit un item de ce type et combien d'unites il y compte : [(attendu, unites)].
    `required` : {attendu: quantite} du lot, `fills` : {attendu a unites: {sous-type: unites}}. Un item compte pour
    son propre type (1) et pour le type a unites dont il est un sous-type (ses unites) : « 200 mL, dont 2 sachets ».
    `item` : une bouteille d'O2 relevee y compte pour son gaz restant (gas_units)."""
    result = [(type_id, 1)] if type_id in required else []
    gas = gas_units(item) if item is not None else None
    for row, members in fills.items():
        if row in required and type_id in members:
            result.append((row, members[type_id] if gas is None else gas))
    return result


def main_row(weights: list[tuple[str, int]], type_id: str) -> tuple[str, int]:
    """Attendu principal d'un item parmi ses row_weights : celui du type a unites s'il y en a un, sinon son type."""
    for row, units in weights:
        if row != type_id:
            return row, units
    return type_id, 1


def optional_lot(lot: Lots, today: date | None = None) -> bool:
    """Sous-lot facultatif a la verif de son lot parent (Lots.optional), un lot global ou un rangement ne l'est
    jamais. A vérif periodique (Lots.optional_periodic) : plus facultatif a son echeance (a ouvrir et verifier), ni
    tant qu'il n'a jamais ete ouvert."""
    if not (lot.optional and lot.parent_id and not lot.lot_type.storage):
        return False
    return not periodic_due(lot, today)


def periodic_due(lot: Lots, today: date | None = None) -> bool:
    """Sous-lot facultatif a vérif periodique a ouvrir a cette vérif : echeance passee, ou jamais ouvert."""
    if not lot.optional_periodic:
        return False
    return lot.optional_due is None or lot.optional_due <= (today or timezone.localdate())


def periodic_label_only(lot: Lots, today: date | None = None) -> bool:
    """Sous-lot facultatif a vérif periodique entre deux echeances : a la vérif de son parent, scanner son etiquette
    de l'exterieur suffit (comme un scelle), sans l'ouvrir."""
    return bool(lot.optional_periodic and optional_lot(lot, today))


def hidden_in_verif(lot: Lots, core: dict[str, Any] | None = None) -> bool:
    """Lot cache dans la hierarchie de la vérif en cascade (Lots.hidden_in_verif, ex : le B+ du VPS) : ses sous-lots
    y apparaissent comme s'ils etaient directement dans son parent. Seulement un sous-lot (pas un lot global) qui n'a
    ni contenu attendu ni item a lui : sinon on ne pourrait plus le verifier, il reste affiche. `core` : ligne deja
    calculee (serializers._lot_core) pour ne pas relire son contenu."""
    if not (lot.hidden_in_verif and lot.parent_id) or lot.lot_type.storage:
        return False
    # liste pas toute dans les sacs (unplaced_lines) : il reste affiche, rouge, pour qu'on voie le probleme
    if core is not None:
        return not core['requirements'] and not core['item_count'] and not core.get('unplaced')
    return (not lot_requirements(lot) and not lot.items.filter(status=ItemStatus.ACTIVE).exists()
            and not unplaced_lines(lot))


def virtual_lot(lot: Lots) -> bool:
    """Lot d'un referentiel (B+) : il n'existe pas physiquement, c'est l'ensemble de ses sacs. Pas d'etiquette a lui ;
    il n'est verifie qu'en verifiant tous ses sacs (verify_hidden_parents). Seulement s'il n'a ni contenu attendu
    ni item a lui."""
    return (lot.lot_type.referentiel and not lot.lot_type.storage and lot.children.filter(active=True).exists()
            and not lot_requirements(lot) and not lot.items.filter(status=ItemStatus.ACTIVE).exists())


def verify_hidden_parents(lots: list[Lots], identity: str, now: datetime) -> list[tuple[Lots, Verifs]]:
    """Vérif en cascade : un lot cache (hidden_in_verif) ou un lot de referentiel (virtual_lot) n'a pas d'etape a lui, il est valide des que tous ses
    sous-lots l'ont ete depuis sa derniere verif (ex : les deux sacs du B+ du VPS). Complet si leurs dernieres
    verifs le sont. Remonte les lots caches imbriques."""
    done = []
    seen = set()
    pending = [lot.parent_id for lot in lots if lot.parent_id]
    while pending:
        parent_id = pending.pop()
        if parent_id in seen:
            continue
        seen.add(parent_id)
        parent = Lots.objects.select_related('lot_type').filter(id=parent_id, active=True).first()
        if parent is None or not (hidden_in_verif(parent) or virtual_lot(parent)):
            continue
        children = [child for child in parent.children.filter(active=True) if not optional_lot(child)]
        if not children or any(child.last_verif is None or (parent.last_verif and child.last_verif <= parent.last_verif)
                               for child in children):
            continue
        latest = {child.id: Verifs.objects.filter(lot=child).order_by('-datetime').first() for child in children}
        verif = Verifs.objects.create(lot=parent, datetime=now, by=identity,
                                      complete=all(row is not None and row.complete for row in latest.values()),
                                      debug_scan=any(row is not None and row.debug_scan for row in latest.values()),
                                      lot_type_version=parent.lot_type.version, lot_version=parent.version)
        parent.last_verif = now
        parent.last_verif_by = identity
        parent.last_verif_while = SeenWhile.VERIF
        parent.verif_recommended = False
        parent.restocked_count = 0
        parent.restocked_items = 0
        parent.verif_required = False
        parent.outings = 0
        parent.back_from_list = ''
        parent.marked_used = None
        parent.marked_used_by = ''
        parent.save(update_fields=['last_verif', 'last_verif_by', 'last_verif_while', 'verif_recommended',
                                   'restocked_count', 'restocked_items', 'verif_required', 'outings', 'back_from_list', 'marked_used',
                                   'marked_used_by'])
        journal.record(OperationKind.VERIF, identity,
                       ('complète' if verif.complete else 'incomplète') + ' : ses sous-lots sont vérifiés',
                       lot=parent, at=now, verif=verif.id, complete=verif.complete, hidden_in_verif=True)
        done.append((parent, verif))
        if parent.parent_id:
            pending.append(parent.parent_id)
    return done


def optional_in_lot(lot: Lots, item_type: ItemType, requirement_optional: bool = False) -> bool:
    """Un type d'item est facultatif dans un lot : marque facultatif dans le contenu du type de lot
    (requirement_optional, seulement du materiel non consommable sans taches), ou range dans un sous-lot facultatif
    (tout son contenu l'est)."""
    return (requirement_optional and item_type.can_be_optional) or optional_lot(lot)


def optional_types(lot: Lots, requirements: Iterable[Requirement] | None = None, strict: bool = False
                  ) -> tuple[set[str], Callable[[Items], bool]]:
    """Types d'items facultatifs d'un lot (attendus marques facultatifs), et fonction item -> facultatif dans ce
    lot (attendu facultatif, ou tout item d'un sous-lot facultatif). strict : vérif complete demandee par un admin,
    rien n'est facultatif."""
    if strict:
        return set(), lambda item: False
    if requirements is None:
        requirements = lot_requirements(lot)
    types = {row.item_type_id for row in requirements if row.optional}
    whole = optional_lot(lot)

    def check(item: Items) -> bool:
        return whole or item.pack.item_type_id in types
    return types, check


def sort_requirements(requirements: Iterable[LotRequirements | Requirement], locations: Sequence[str] = ()
                     ) -> list[LotRequirements | Requirement]:
    """Exigences regroupees par emplacement, dans l'ordre choisi par la TECH (locations), « sans emplacement » en
    dernier, et les types d'items par nom dans chaque emplacement."""
    order: dict[str, int] = {}
    for name in locations or []:
        order.setdefault(name_key(name), len(order))

    def key(requirement: LotRequirements | Requirement) -> tuple[bool, int, str, str, str]:
        place = name_key(requirement.location)
        return (place == '', order.get(place, len(order)), place, name_key(requirement.item_type.name),
                requirement.item_type_id)
    return sorted(requirements, key=key)


def ordered_requirements(lot_type: LotType, requirements: QuerySet[LotRequirements] | None = None
                         ) -> list[LotRequirements | Requirement]:
    """Exigences d'un type de lot, dans l'ordre de ses emplacements (LotType.locations)."""
    if requirements is None:
        requirements = LotRequirements.objects.select_related('item_type').filter(lot_type=lot_type)
    return sort_requirements(requirements, lot_type.locations)


def lot_type_content_snapshot(lot_type: LotType) -> tuple[list[tuple[str, int, str, bool]], list[str]]:
    """Contenu attendu d'un type de lot, comparable avant/apres un enregistrement (exigences et ordre des
    emplacements)."""
    rows = sorted((row.item_type_id, row.quantity, row.location, row.optional)
                  for row in LotRequirements.objects.filter(lot_type=lot_type))
    return rows, list(lot_type.locations or [])


def lot_content_snapshot(lot: Lots) -> tuple[list[tuple[str, int, int, str | None]], list[str]]:
    """Contenu propre d'un lot, comparable avant/apres un enregistrement."""
    rows = sorted((row.item_type_id, row.extra, row.removed, row.location) for row in LotContent.objects.filter(lot=lot))
    return rows, list(lot.locations or [])


def bump_lot_type_version(lot_type: LotType) -> bool:
    """Contenu du type de lot modifie : nouvelle version seulement si une verif d'un lot de ce type a ete faite sur
    la version en cours ; sinon la version en cours est corrigee en place. Renvoie vrai si la version a change (a
    enregistrer ensuite)."""
    if not lot_type.type or not Verifs.objects.filter(lot__lot_type=lot_type,
                                                      lot_type_version=lot_type.version).exists():
        return False
    lot_type.version += 1
    lot_type.valid_version = lot_type.version
    return True


def bump_lot_version(lot: Lots) -> bool:
    """Contenu propre du lot modifie : nouvelle version seulement si une verif de ce lot a ete faite sur la version
    en cours. Renvoie vrai si la version a change (a enregistrer ensuite)."""
    if not Verifs.objects.filter(lot=lot, lot_version=lot.version).exists():
        return False
    lot.version += 1
    return True


def lot_requirements(lot: Lots, preload: LotPreload | None = None, strict: bool = False) -> list[Requirement]:
    """Contenu attendu d'un lot (Requirement) : celui de son type, plus son contenu propre (LotContent : items en
    plus, emplacements de ce lot), dans l'ordre des emplacements du lot (Lots.locations, sinon ceux du type).
    `preload` (LotPreload) : exigences et contenus deja lus pour une liste de lots. strict : vérif complete demandee
    par un admin, aucun attendu n'est facultatif."""
    if lot.lot_type.storage:
        return []  # un rangement du stock n'attend rien
    if carried_by_rangements(lot.lot_type, preload):
        return []  # referentiel reparti entre des rangements : le contenu est porte par ses sous-lots
    if preload is not None:
        own_rows, type_rows = preload.content[lot.id], preload.requirements[lot.lot_type_id]
    else:
        own_rows = LotContent.objects.select_related('item_type').filter(lot=lot).order_by('pk')
        type_rows = LotRequirements.objects.select_related('item_type').filter(lot_type_id=lot.lot_type_id).order_by('pk')
    own = {row.item_type_id: row for row in own_rows}
    rows = []
    for requirement in type_rows:
        custom = own.pop(requirement.item_type_id, None)
        location = requirement.location if custom is None or custom.location is None else custom.location
        extra = custom.extra if custom else 0
        quantity = requirement.quantity + extra - (custom.removed if custom else 0)
        if quantity <= 0:
            continue  # reparti dans un autre sac de son lot global (LotContent.removed)
        rows.append(Requirement(requirement.item_type, quantity, location, extra,
                                not strict and optional_in_lot(lot, requirement.item_type, requirement.optional)))
    for custom in own.values():
        if custom.extra > 0:
            rows.append(Requirement(custom.item_type, custom.extra, custom.location or '', custom.extra,
                                    not strict and optional_in_lot(lot, custom.item_type)))
    return with_units(sort_requirements(rows, lot_locations(lot)), preload)


def distribution_sacs(lot: Lots) -> defaultdict[LotType | None, list[Lots]]:
    """Sacs d'un lot global par referentiel : ses sous-lots actifs dont le type est un rangement (le sac de soin et
    le sac d'O2 du B+), {referentiel: [sacs]} dans l'ordre des noms."""
    groups = defaultdict(list)
    for child in (lot.children.select_related('lot_type__part_of').filter(active=True, lot_type__part_of__isnull=False)
                  .order_by('name', 'id')):
        groups[child.lot_type.part_of].append(child)
    return groups


def unplaced_lines(lot: Lots) -> list[dict[str, Any]]:
    """Lot d'un referentiel reparti entre ses sacs (le B+) : lignes de la liste que ses sacs ne placent pas en
    entier, attendues nulle part ([{type, type_name, missing}]). Le lot est incomplet tant qu'il y en a."""
    if not lot.lot_type.referentiel or lot.lot_type.storage or not lot.active:
        return []
    result = []
    for group in lot_distribution(lot):
        for line in group['lines']:
            if line['placed'] < line['required']:
                result.append({'type': line['type'], 'type_name': line['type_name'],
                               'missing': line['required'] - line['placed']})
    return result


def lot_distribution(lot: Lots) -> list[dict[str, Any]]:
    """Repartition du contenu d'un referentiel entre les sacs d'un lot global : pour chaque ligne du referentiel, la
    quantite et l'emplacement dans chaque sac (contenu attendu du sac : son type, puis ce que ce lot y change), et ce
    qui est place en tout. Le type de chaque rangement donne la repartition par defaut. Une ligne d'un type a unites
    (20 mL de serum phy) est aussi placee par ses sous-types attendus dans un sac (4 dosettes de 5 mL : 20 mL) :
    'units' et 'subtypes' de chaque sac, 'quantity' reste ce que le sac attend du type a unites lui-meme."""
    result = []
    for referentiel, sacs in sorted(distribution_sacs(lot).items(), key=lambda pair: pair[0].name.lower()):
        placed = {sac.id: {row.item_type_id: row for row in lot_requirements(sac, strict=True)} for sac in sacs}
        defaults = {}
        for row in LotRequirements.objects.filter(lot_type_id__in={sac.lot_type_id for sac in sacs}):
            defaults[(row.lot_type_id, row.item_type_id)] = row.location
        lines = []
        for requirement in ordered_requirements(referentiel):
            type_id = requirement.item_type_id
            unit = requirement.item_type.unit
            is_group = requirement.item_type.is_unit_group
            places = []
            for sac in sacs:
                row = placed[sac.id].get(type_id)
                place = {'lot': sac.id, 'quantity': row.quantity if row else 0,
                         'location': row.location if row else defaults.get((sac.lot_type_id, type_id), '')}
                if is_group:
                    # type parent (20 mL de serum phy, ou 4 bandes) : les sous-types attendus dans le sac (4 dosettes de 5 mL)
                    # le remplissent ; avec une ligne du type a unites dans le meme sac, ils sont compris dedans
                    subtypes = [{'type': sub.item_type_id, 'type_name': sub.item_type.name, 'quantity': sub.quantity,
                                 'fills': max(1, sub.item_type.fills)}
                                for sub in placed[sac.id].values() if sub.item_type.group_id == type_id]
                    place['units'] = sum(sub['quantity'] * sub['fills'] for sub in subtypes)
                    place['subtypes'] = subtypes
                places.append(place)
            lines.append({'type': type_id, 'type_name': requirement.item_type.name, 'required': requirement.quantity,
                          'unit': unit, 'is_group': is_group, 'places': places,
                          'placed': sum(max(place['quantity'], place.get('units', 0)) for place in places)})
        result.append({
            'referentiel': referentiel.type, 'referentiel_name': referentiel.name,
            'sacs': [{'id': sac.id, 'name': sac.name, 'lot_type': sac.lot_type_id, 'lot_type_name': sac.lot_type.name,
                      'locations': list(dict.fromkeys([*lot_locations(sac), *sac.lot_type.locations]))}
                     for sac in sacs],
            'lines': lines,
        })
    return result


def carried_by_rangements(lot_type: LotType, preload: LotPreload | None = None) -> bool:
    """Un referentiel dont des rangements se partagent la liste (ex : le B+, reparti entre le sac de soin et le sac
    O2) : ses lots n'attendent rien eux-memes, leur contenu est porte par leurs sous-lots."""
    if not lot_type.referentiel:
        return False
    if preload is not None:
        return lot_type.type in preload.carried
    return LotType.objects.filter(part_of=lot_type).exists()


def share_packs(items: QuerySet[Items]) -> QuerySet[Items]:
    """Items (lus sans select_related) dont chaque pack et chaque type d'item sont lus une fois et partages :
    select_related('pack__item_type') construit un pack et un ItemType complet (en decodant ses champs JSON) pour
    chaque item, ce qui dominait le temps de l'« État des lots » (2 400 items pour 600 packs et 40 types). Les items
    ne sont que lus."""
    items = list(items)
    packs = ItemsPacks.objects.in_bulk({item.pack_id for item in items})
    types = ItemType.objects.in_bulk({pack.item_type_id for pack in packs.values()})
    for pack in packs.values():
        pack.item_type = types[pack.item_type_id]
    for item in items:
        item.pack = packs[item.pack_id]
    return items


class LotPreload:
    """Ce que l'etat d'une liste de lots demande, lu en quelques requetes pour tous les lots a la fois (pages
    « État des lots », Gestion de la TECH, liste des lots du poste) au lieu de cinq requetes par lot : items actifs
    par lot, exigences par type de lot, contenu propre par lot, et l'arborescence (parents, sous-lots actifs)."""

    def __init__(self, lots: list[Lots]) -> None:
        ids = [lot.id for lot in lots]
        self.settings = ServerSettings.get()  # credit de confiance du reassort (restock_credit)
        self.notes = defaultdict(list)  # reassort note en poste (restock_notes)
        for note in RestockNote.objects.select_related('item_type').filter(lot_id__in=ids):
            self.notes[note.lot_id].append(note)
        self.items = defaultdict(list)
        by_id = {lot.id: lot for lot in lots}
        for item in share_packs(Items.objects
                                .filter(location_id__in=ids, status=ItemStatus.ACTIVE).order_by('iid')):
            item.location = by_id[item.location_id]  # comme lot.items : le lot de l'item sans le relire
            self.items[item.location_id].append(item)
        self.requirements = defaultdict(list)
        for row in (LotRequirements.objects.select_related('item_type')
                    .filter(lot_type_id__in={lot.lot_type_id for lot in lots}).order_by('pk')):
            self.requirements[row.lot_type_id].append(row)
        # signalements ouverts sur les lots eux-memes (ou un type d'item d'un lot) : lot non utilisable s'il y en a un
        # inutilisable (voir reports.lot_reports)
        self.reports = defaultdict(list)
        for report in (ProblemReport.objects.select_related('item_type')
                       .filter(lot_id__in=ids, item__isnull=True, sealed_pack__isnull=True)
                       .exclude(status=ReportStatus.RESOLVED).order_by('usable', 'created', 'id')):
            self.reports[report.lot_id].append(report)
        # referentiels repartis entre des rangements (voir carried_by_rangements)
        self.carried = set(LotType.objects.filter(part_of__isnull=False).values_list('part_of_id', flat=True))
        self.content = defaultdict(list)
        for row in LotContent.objects.select_related('item_type').filter(lot_id__in=ids).order_by('pk'):
            self.content[row.lot_id].append(row)
        # arborescence : tous les lots (un parent peut etre hors de la liste), quelques champs seulement
        self.tree = {lot.id: lot for lot in Lots.objects.only('id', 'name', 'parent_id', 'active', 'lot_type_id', 'hidden_in_verif',
                                                                  'assembled')}
        # lots exiges par type (voir fixed_slots_missing)
        self.slots = defaultdict(list)
        for slot in LotTypeSlot.objects.all():
            self.slots[slot.lot_type_id].append(slot)
        self.unit_members = unit_members()  # sous-types des types a unites (attentes en mL)
        self.children = defaultdict(list)
        for lot in self.tree.values():
            if lot.active and lot.parent_id is not None:
                self.children[lot.parent_id].append(lot)

    def ancestors(self, lot: Lots) -> list[Lots]:
        """Comme Lots.ancestors : du parent direct au lot global."""
        chain = []
        seen = {lot.id}
        parent = self.tree.get(lot.parent_id)
        while parent is not None and parent.id not in seen:
            chain.append(parent)
            seen.add(parent.id)
            parent = self.tree.get(parent.parent_id)
        return chain


def assign_slots(slots: list[LotTypeSlot], children: list[Lots]
                ) -> tuple[list[tuple[LotTypeSlot, list[Lots]]], list[Lots]]:
    """Repartit les sous-lots actifs d'un lot entre les lots exiges de son type, dans l'ordre des places : une place
    fixe prend les sous-lots ranges pour de bon, une place a l'assemblage les sous-lots assembles, d'un type accepte.
    Renvoie [(place, [sous-lots])] et les sous-lots sans place (simples sous-lots, comme avant)."""
    left = sorted(children, key=lambda child: child.name.lower())
    result = []
    for slot in slots:
        assembly = slot.mode == SlotMode.ASSEMBLY
        taken = [child for child in left
                 if child.lot_type_id in slot.accepted and bool(child.assembled) == assembly][:slot.quantity]
        left = [child for child in left if child not in taken]
        result.append((slot, taken))
    return result, left


def fixed_slots_missing(lot: Lots, preload: LotPreload | None = None) -> list[str]:
    """Places fixes non facultatives du type du lot qui ne sont pas toutes occupees : « Sac de soin » ou
    « Kit AES (3/5) ». Un lot auquel il en manque est incomplet."""
    slots = preload.slots.get(lot.lot_type_id, []) if preload is not None else list(lot.lot_type.slots.all())
    slots = [slot for slot in slots if slot.mode == SlotMode.FIXED and not slot.optional]
    if not slots:
        return []
    children = (preload.children.get(lot.id, []) if preload is not None
                else list(lot.children.filter(active=True).only('id', 'name', 'lot_type_id', 'assembled')))
    missing = []
    for slot, taken in assign_slots(slots, children)[0]:
        if len(taken) < slot.quantity:
            missing.append(slot.name if slot.quantity == 1 else f'{slot.name} ({len(taken)}/{slot.quantity})')
    return missing


def fixed_place(lot: Lots) -> bool:
    """Le lot tient-il une place fixe dans son parent ? Un lot fixe n'est jamais propose ailleurs (assemblage,
    remplacement) : on ne part pas avec le sac du VPS pour un lot A."""
    if lot.parent_id is None or lot.assembled:
        return False
    parent = lot.parent
    slots = list(parent.lot_type.slots.filter(mode=SlotMode.FIXED))
    if not slots:
        return False
    children = list(parent.children.filter(active=True).only('id', 'name', 'lot_type_id', 'assembled'))
    return any(lot.id in {child.id for child in taken} for _, taken in assign_slots(slots, children)[0])


def slot_candidates(lot: Lots, slot: LotTypeSlot) -> list[Lots]:
    """Lots qu'on peut mettre dans une place du lot : pour une place a l'assemblage, les lots libres (sans parent)
    d'un type accepte ; pour une place fixe (remplacement), tous les lots d'un type accepte qui ne tiennent pas
    eux-memes une place fixe. Jamais le lot lui-meme, ses lots parents ou ses sous-lots."""
    tree = {other.id for other in lot.descendants()} | {other.id for other in lot.ancestors()} | {lot.id}
    queryset = (Lots.objects.select_related('lot_type', 'parent__lot_type')
                .filter(active=True, lot_type_id__in=slot.accepted).exclude(id__in=tree).order_by('name'))
    if slot.mode == SlotMode.ASSEMBLY:
        return list(queryset.filter(parent__isnull=True))
    return [other for other in queryset if not fixed_place(other)]


def coverage_lots(referentiel: LotType) -> list[Lots]:
    """Lots qui doivent couvrir la liste d'un referentiel : ses lots (ex : B+ 1, B+ 2), et les lots d'un de ses
    rangements qui ne sont pas dans un lot du referentiel (ex : un kit range sans lot global)."""
    lots = list(Lots.objects.select_related('lot_type', 'parent').filter(
        Q(lot_type=referentiel) | Q(lot_type__part_of=referentiel), active=True).order_by('name', 'id'))
    result = []
    for lot in lots:
        if lot.lot_type_id != referentiel.type and any(
                parent.lot_type_id == referentiel.type for parent in lot.ancestors()):
            continue  # sac d'un B+ : couvert avec son B+
        result.append(lot)
    return result


def lot_coverage(lot: Lots, referentiel: LotType) -> dict[str, Any]:
    """Compare la liste d'un referentiel au contenu attendu d'un lot et de ses sous-lots (ses sacs, rangements par
    emplacements) : pour chaque ligne du referentiel, la quantite placee et ou elle l'est, puis ce qui est en plus.
    Un sous-lot d'un autre referentiel (le B+ d'un VPS) n'est pas compte : il couvre sa propre liste."""
    placed: defaultdict[str, int] = defaultdict(int)
    places = defaultdict(list)
    names = {}
    converted = {}  # sous-type -> type a unites dans lequel il est compte
    stack = [lot]
    while stack:
        node = stack.pop()
        if node.lot_type.storage:
            continue
        if node is not lot and (
                (node.lot_type.referentiel and node.lot_type_id != referentiel.type)
                or (node.lot_type.part_of_id not in (None, referentiel.type))):
            continue
        node_rows = lot_requirements(node, strict=True)
        node_types = {requirement.item_type_id for requirement in node_rows}
        for requirement in node_rows:
            type_id = requirement.item_type_id
            group = requirement.item_type.group
            if group is not None and group.is_unit_group and group.type not in node_types:
                # sous-type range sans attendu de son type a unites dans ce sac (8 sachets de 25 mL) : il couvre
                # la ligne du type a unites (200 mL de serum phy)
                converted[type_id] = group.type
                names[group.type] = group.name
                placed[group.type] += requirement.quantity * max(1, requirement.item_type.fills)
                places[group.type].append({'lot': node.id, 'lot_name': node.name, 'location': requirement.location,
                                           'quantity': requirement.quantity * max(1, requirement.item_type.fills)})
            names[type_id] = requirement.item_type.name
            placed[type_id] += requirement.quantity
            places[type_id].append({'lot': node.id, 'lot_name': node.name, 'location': requirement.location,
                                    'quantity': requirement.quantity})
        stack.extend(reversed(list(node.children.select_related('lot_type').filter(active=True).order_by(
            F('sort_order').asc(nulls_last=True), 'name'))))
    lines = []
    wanted = set()
    for requirement in ordered_requirements(referentiel):
        type_id = requirement.item_type_id
        wanted.add(type_id)
        lines.append({'type': type_id, 'type_name': requirement.item_type.name, 'required': requirement.quantity,
                      'placed': placed.get(type_id, 0), 'places': places.get(type_id, []),
                      'unit': requirement.item_type.unit, 'is_group': requirement.item_type.is_unit_group})
    wanted_groups = {line['type'] for line in lines if line['is_group']}
    extra = [{'type': type_id, 'type_name': names[type_id], 'required': 0, 'placed': placed[type_id],
              'places': places[type_id]}
             for type_id in sorted(set(placed) - wanted, key=lambda key: (name_key(names[key]), key))
             if converted.get(type_id) not in wanted_groups]
    missing = [line for line in lines if line['placed'] < line['required']]
    return {'id': lot.id, 'name': lot.name, 'type': lot.lot_type_id, 'type_name': lot.lot_type.name,
            'complete': not missing, 'missing': len(missing), 'lines': lines, 'extra': extra}


def lot_locations(lot: Lots) -> list[str]:
    """Ordre des emplacements d'un lot : le sien s'il en a un, sinon celui de son type."""
    return list(lot.locations or lot.lot_type.locations or [])


def location_order(rows: list[dict[str, Any]], order: Iterable[str] = (), known: Iterable[str] = ()) -> dict[str, str]:
    """{cle: emplacement} des emplacements utilises par des exigences [{location}], dans l'ordre demande puis dans
    l'ordre d'apparition des nouveaux. Deux emplacements qui ne different que par la casse ou les accents sont le meme
    (l'orthographe deja connue, celle de known, est gardee)."""
    locations = [clean_location(row.get('location')) for row in rows]
    used = {name_key(location) for location in locations if location}
    spelling: dict[str, str] = {}
    for location in [*map(clean_location, known), *map(clean_location, order), *locations]:
        spelling.setdefault(name_key(location), location)
    result: dict[str, str] = {}
    for location in [*map(clean_location, order), *locations]:
        if name_key(location) in used:
            result.setdefault(name_key(location), spelling[name_key(location)])
    return result


def requirements_status(lot: Lots, today: date | None = None, items: list[Items] | None = None,
                        preload: LotPreload | None = None, strict: bool = False) -> list[dict[str, Any]]:
    """Compare le contenu d'un lot aux exigences de son type.

    Seuls les items vus lors de la derniere verif (ou ajoutes depuis) comptent comme presents : un item
    manque a la derniere verif est encore attendu mais n'est plus considere comme fiable. `items` : items actifs
    du lot deja lus (evite une requete), `preload` : voir LotPreload.
    """
    today = today or timezone.localdate()
    fresh: defaultdict[str, int] = defaultdict(int)
    expired: defaultdict[str, int] = defaultdict(int)
    unconfirmed: defaultdict[str, int] = defaultdict(int)
    if items is None:
        items = _items_queryset().filter(location=lot, status=ItemStatus.ACTIVE)
    # bouteilles d'O2 relevees sous un type parent a unites : gaz restant au lieu de la contenance (gas_units), en
    # ecart a ajouter aux unites de leur sous-type
    gas: dict[str, defaultdict[str, int]] = {'fresh': defaultdict(int), 'expired': defaultdict(int),
                                             'unconfirmed': defaultdict(int)}
    for item in items:
        bucket = 'unconfirmed' if item.missed_verifs > 0 else 'expired' if item.needs_replacement(today) else 'fresh'
        {'unconfirmed': unconfirmed, 'expired': expired, 'fresh': fresh}[bucket][item.pack.item_type_id] += 1
        remaining = gas_units(item)
        if remaining is not None:
            gas[bucket][item.pack.item_type_id] += remaining - max(1, item.pack.item_type.fills)
    rows = []
    unchecked = set(lot.unchecked or [])
    requirements = lot_requirements(lot, preload, strict)
    unit_rows = {row.item_type_id: row for row in requirements if row.fills}
    within = {code: row.item_type_id for row in unit_rows.values() for code in row.fills}

    def units(counts: Mapping[str, int], requirement: Requirement, delta: Mapping[str, int] | None = None) -> int:
        """Items d'un attendu : son type, plus les unites de ses sous-types pour un type a unites (et l'ecart du gaz
        restant des bouteilles d'O2, `delta`)."""
        return counts.get(requirement.item_type_id, 0) + sum(
            counts.get(code, 0) * value + (delta or {}).get(code, 0) for code, value in requirement.fills.items())
    for requirement in requirements:
        type_id = requirement.item_type_id
        if not requirement.item_type.physical:
            # item sans etiquette : la a moins d'avoir ete laisse non coche a la derniere vérif ; item compte : le compte de
            # la derniere vérif, 0 s'il n'a jamais ete compte (mise en place : rien avant la premiere vérif) ou s'il
            # ne l'a pas ete a la derniere
            is_counted = requirement.item_type.counted
            last = (lot.counts or {}).get(type_id) if is_counted else None
            present = 0 if type_id in unchecked else last if last is not None else 0 if is_counted else requirement.quantity
            rows.append({
                'type': type_id, 'type_name': requirement.item_type.name, 'location': requirement.location,
                'required': requirement.required, 'expected': requirement.quantity, 'optional': requirement.optional,
                'extra': requirement.extra, 'check': True, 'tasks': list(requirement.item_type.tasks or []),
                'counted': is_counted, 'last_count': last,
                'present': present, 'expired': 0, 'unconfirmed': 0,
            })
            continue
        rows.append({
            'type': type_id,
            'type_name': requirement.item_type.name,
            'location': requirement.location,
            # minimum qui retient le lot : 0 pour un attendu facultatif, expected est alors le nombre prevu
            'required': requirement.required,
            'expected': requirement.quantity,
            'optional': requirement.optional,
            'extra': requirement.extra,  # dont en plus du type de lot (contenu propre du lot)
            'present': units(fresh, requirement, gas['fresh']),
            'expired': units(expired, requirement, gas['expired']),
            'unconfirmed': units(unconfirmed, requirement, gas['unconfirmed']),
        })
        if requirement.fills:
            # type a unites : quantites en unites (unit), ce que remplit chaque sous-type, et le sous-type a proposer
            # pour ce qui manque (sous-type par defaut, sinon celui qui en remplit le plus)
            row = rows[-1]
            row['is_group'] = True  # type parent, a unites (unit) ou sans unite (unit vide : compte en items)
            row['unit'] = requirement.unit
            row['fills'] = dict(requirement.fills)
            row['subtypes'] = [{'type': code, 'type_name': requirement.names.get(code, code), 'fills': value,
                                'present': fresh.get(code, 0)}
                               for code, value in sorted(requirement.fills.items(), key=lambda pair: (-pair[1], pair[0]))]
            lacking = row['required'] - row['present']
            if lacking > 0:
                default = requirement.item_type.default_subtype_id
                code = default if default in requirement.fills else row['subtypes'][0]['type']
                row['suggest'] = {'type': code, 'type_name': requirement.names.get(code, code),
                                  'count': -(-lacking // requirement.fills[code])}
        elif type_id in within:
            # sous-type d'un type a unites aussi attendu dans ce lot : minimum compris dedans (« dont 2 sachets »)
            parent = unit_rows[within[type_id]]
            rows[-1]['within'] = parent.item_type_id
            rows[-1]['within_name'] = parent.item_type.name
            rows[-1]['within_units'] = parent.fills[type_id]
            rows[-1]['unit'] = parent.unit
    return rows


def verif_lots(lots: list[Lots]) -> list[Lots]:
    """Lots couverts par une verif : chaque lot demande suivi de ses sous-lots actifs, sans doublon."""
    result = []
    seen = set()
    for lot in lots:
        for sub_lot in lot.descendants():
            if sub_lot.id not in seen:
                seen.add(sub_lot.id)
                result.append(sub_lot)
    return result


def _required_by_lot(group: list[Lots], strict: bool = False
                    ) -> tuple[dict[str, dict[str, int]], dict[str, dict[str, dict[str, int]]]]:
    """{lot id: {type d'item: quantite}} d'apres le contenu attendu de chaque lot (son type et son contenu propre) ;
    0 pour un attendu facultatif, sauf en vérif complete (strict). Et {lot id: {attendu a unites: {sous-type:
    unites}}} : un attendu d'un type a unites se compte en unites (voir row_weights)."""
    required, fills = {}, {}
    for lot in group:
        rows = [row for row in lot_requirements(lot, strict=strict) if row.item_type.physical]
        required[lot.id] = {row.item_type_id: row.required for row in rows}
        fills[lot.id] = {row.item_type_id: row.fills for row in rows if row.fills}
    return required, fills


def counted_needs(group: list[Lots], strict: bool = False) -> dict[str, dict[str, int]]:
    """{lot id: {type compte: minimum}} (attendus non facultatifs d'items comptes)."""
    return {lot.id: {row.item_type_id: row.required for row in lot_requirements(lot, strict=strict)
                     if row.item_type.counted and row.required > 0} for lot in group}


def checks_by_lot(group: list[Lots], strict: bool = False) -> dict[str, list[str]]:
    """{lot id: [types d'items sans etiquette qui retiennent le lot]} (attendus non physiques, hors facultatifs)."""
    return {lot.id: [row.item_type_id for row in lot_requirements(lot, strict=strict)
                     if not row.item_type.physical and row.required > 0] for lot in group}


def assign_items(group: list[Lots], scanned: list[Items], today: date, places: dict[str, str] | None = None,
                 cascade: bool = False, strict: bool = False) -> dict[str, str]:
    """Lot de destination de chaque item scanne pendant une verif de plusieurs lots.

    Un item deja range dans un des lots y reste (on l'a trouve la, meme scanne pendant qu'on verifiait un autre
    lot). Vérif en cascade (`cascade`) : `places` est le lot ou l'on etait entre au scan, un item range dans un lot
    qui n'est pas celui-ci ni un de ses sous-lots y a ete trouve, il y va comme un item venu d'ailleurs. Un item venu d'ailleurs (stock, autre lot hors de la verif) va dans le lot dont l'etiquette (publique ou
    cle) a ete scannee en dernier avant lui (`places` : {iid: id du lot}) : ce lot ou un de ses sous-lots, celui qui
    en attend encore, sinon le premier qui en contient dans sa definition, sinon ce lot lui-meme. Sans lot connu :
    le premier lot de la verif qui en attend encore, sinon le premier qui en contient, sinon le premier lot.
    Meme regle dans les fronts (planSession du front web, App::plan_verif du poste).
    """
    places = places or {}
    ids = {lot.id for lot in group}
    parent = {lot.id: lot.parent_id for lot in group}

    def under(lot_id: str | None, place: str) -> bool:
        """lot_id est le lot `place` ou un de ses sous-lots (dans la verif)."""
        while lot_id is not None:
            if lot_id == place:
                return True
            lot_id = parent.get(lot_id)
        return False

    required, fills = _required_by_lot(group, strict)
    deficit = {lot_id: dict(rows) for lot_id, rows in required.items()}

    def weights(lot_id: str, type_id: str, item: Items | None = None) -> list[tuple[str, int]]:
        return row_weights(fills[lot_id], required[lot_id], type_id, item)

    def take(lot_id: str, type_id: str, item: Items | None = None) -> bool:
        """L'item remplit un manque de ce lot (en unites pour un type a unites) : il y est compte."""
        rows = weights(lot_id, type_id, item)
        if not any(deficit[lot_id][row] > 0 for row, _ in rows):
            return False
        for row, units in rows:
            deficit[lot_id][row] -= units
        return True
    target = {}
    newcomers = []
    for item in scanned:
        place = places.get(item.iid)
        if item.location_id in ids and (not cascade or place not in ids or under(item.location_id, place)):
            target[item.iid] = item.location_id
            if not item.needs_replacement(today):
                take(item.location_id, item.pack.item_type_id, item)
        else:
            newcomers.append(item)
    # items frais d'abord : ce sont eux qui remplissent les manques
    newcomers.sort(key=lambda item: (item.needs_replacement(today), item.iid))
    for item in newcomers:
        type_id = item.pack.item_type_id
        place = places.get(item.iid)
        scope = [lot.id for lot in group if place not in ids or under(lot.id, place)]
        candidates = [lot_id for lot_id in scope if weights(lot_id, type_id)]
        choice = None
        if not item.needs_replacement(today):
            choice = next((lot_id for lot_id in candidates if take(lot_id, type_id, item)), None)
        if choice is None:
            choice = candidates[0] if candidates else scope[0]
        target[item.iid] = choice
    return target


def _with_ancestors(lots: list[Lots] | QuerySet) -> list[Lots]:
    """Les lots et leurs lots parents : ouvrir un sous-lot suppose d'ouvrir le lot qui le contient."""
    result = {}
    for lot in lots:
        result[lot.id] = lot
        for parent in lot.ancestors():
            result.setdefault(parent.id, parent)
    return list(result.values())


def perform_verif(lot: Lots | list[Lots] | None, iids: list[str], identity: str, partial: bool = False, participants: tuple[()] | list[str] = (), places: dict[str, str] | None = None, sealed: list[Lots] | tuple[()] = (), exclude: list[Lots] | tuple[()] = (),
                  strict: bool = False, checked: dict[str, list[str]] | None = None, now: datetime | None = None,
                  started: datetime | None = None, scan_times: dict[str, datetime] | None = None,
                  item_counts: dict[str, dict[str, int]] | None = None, labels: list[str] | None = None,
                  debug_scan: bool = False, gauge_levels: dict[str, int] | None = None,
                  comment: str = '') -> dict[str, Any]:
    """Verifie un lot, plusieurs lots d'un meme lot global, ou le stock (lot None), a partir des iids scannes.

    - lot peut etre un lot ou une liste de lots : chaque lot est verifie avec ses sous-lots ;
    - les items scannes sont places dans leur lot (voir assign_items) et marques presents. Pour le stock,
      un item range dans un rangement du stock y reste ;
    - un item perime scanne alors que des items frais du meme type sont arrives dans le meme lot est
      considere comme remplace (il sort du lot) ;
    - les items attendus mais non scannes voient leur compteur de verifs manquees augmenter, et
      passent en 'disparu' s'ils sont perimes ou manques trop souvent ;
    - verif partielle : seuls les lots que les items scannes rendent complets sont verifies. Les items scannes
      destines aux autres lots y sont ajoutes comme un reassort (lot « verif recommandee »), sans toucher au
      reste de leur contenu ;
    - un item a etiquette a dechirer (ItemType.tear_off) non scanne est utilise : il passe tout de suite en
      'disparu' (l'etiquette est arrachee a l'ouverture du sachet, les restes du sachet sont perdus) ;
    - un item non consommable (ItemType.consumable faux) non scanne dans un lot ordinaire verifie en a ete retire :
      il passe « hors lot » (ni dans un lot ni en stock), sans compter comme utilise ni manquant. Il rejoint le stock
      quand il y est scanne ou remis a la main. Dans un rangement du stock, il manque comme les autres ;
    - participants : autres personnes de la verif a plusieurs (identites stockees), enregistrees sur la verif ;
    - comment : raison facultative d'une vérif incomplete, donnee avant de valider (QR code illisible, rupture de
      stock...) : gardee sur les lots verifies incomplets (Verifs.comment), jamais modifiee ensuite ;
    - places : {iid: id du lot} dernier lot dont l'etiquette a ete scannee avant l'item (voir assign_items) ;
    - sealed : lots scelles dont l'etiquette du scelle a ete scannee pendant la verif (scelle intact constate, voir
      views.sealed_targets). Ils comptent comme verifies avec leurs sous-lots, sans etre ouverts ni scannes : leur
      contenu n'est ni attendu ni signale manquant, et ils ne recoivent pas d'items. Un lot dont un item est scanne
      a ete ouvert : il est verifie normalement ;
    - un item facultatif (attendu facultatif ou sous-lot facultatif, voir optional_types) non scanne reste ou il
      etait : ni manquant, ni hors lot, et il ne retient pas le lot. Scanne, il est compte et place comme les autres ;
    - strict : « vérif complète » demandee par un admin, rien n'est facultatif (attendus et sous-lots facultatifs
      sont obligatoires le temps de cette verif) ;
    - exclude : sous-lots des lots verifies laisses de cote avec leurs propres sous-lots (vérif en cascade : deja
      valides pendant cette vérif, pas encore faits, ou faits par un autre participant). Ils ne sont ni attendus, ni
      verifies, ni ouverts ;
    - labels : lots dont l'etiquette a ete scannee. Un sous-lot facultatif a vérif periodique entre deux echeances
      (periodic_label_only) n'est verifie que si son etiquette l'a ete (ou un item scanne dedans) : sinon il est
      laisse tel quel. Ouvert (a son echeance, ou un item scanne dedans), sa prochaine echeance est recalculee
      (storage_checks.optional_interval). None (ancien front) : comme avant ;
    - item_counts : {lot id: {type: nombre}} items comptes (ItemType.counted) pendant la vérif : le compte du lot
      (counted.apply_verif_counts). Un type compte qui ne l'est pas manque comme un item sans etiquette non coche ;
    - debug_scan : un QR code de l'outil de debug du web a ete scanne pendant la vérif (Verifs.debug_scan) : vérif
      de test, invalide dans le rapport d'etat date, et rien d'autre ne change ;
    - checked : {lot id: [types]} items sans etiquette (ItemType.physical faux) coches pendant la vérif. Ceux d'un lot
      verifie qui ne le sont pas manquent jusqu'a sa prochaine vérif (Lots.unchecked). None (ancien front) : rien ne
      change ; en verif partielle, un lot n'est complet que si ses items sans etiquette le sont ;
    - now : heure de la verif, celle des scans pour une verif faite hors connexion et envoyee plus tard
      (views.verif_time) : verifs, journal, passages et mouvements y sont dates, les peremptions jugees ce jour-la.
      L'heure de reception reste sur la verif (Verifs.received).
    - started : debut de la verif (Verifs.started), scan_times : {iid: heure du scan} (VerifItem.scanned_at, et
      dernier passage de l'item), heures de l'appareil recalees (views.device_times). Jamais apres now ; un scan
      plus tot que started avance le debut.
    - gauge_levels : {iid: bar} pressions relevees sur la jauge des bouteilles scannees (ItemType.gauge, gauges.py),
      enregistrees avant tout calcul : une bouteille trop vide est a remplacer comme un perime (sans etre jetee),
      d'apres la regle du lot (LotType.gauge_rules).
    """
    now = now or timezone.now()
    scan_times = {iid: min(at, now) for iid, at in (scan_times or {}).items()}
    if started is not None or scan_times:
        started = min([value for value in (started, *scan_times.values()) if value is not None] + [now])
    today = timezone.localdate(now)
    requested = list(dict.fromkeys(iids))
    participants = [value[:64] for value in dict.fromkeys(participants) if value and value != identity]
    threshold = qrprotec_setting('MISSING_AFTER_VERIFS')
    if lot is None:
        group = None
    else:
        group = verif_lots(lot if isinstance(lot, (list, tuple)) else [lot])
        if exclude:
            left_out = {sub_lot.id for excluded in exclude for sub_lot in excluded.descendants()}
            group = [sub_lot for sub_lot in group if sub_lot.id not in left_out]
    by_id = {sub_lot.id: sub_lot for sub_lot in group or []}

    with transaction.atomic():
        scanned = list(_items_queryset().select_for_update(of=('self',)).filter(iid__in=requested).order_by('iid'))
        scanned_ids = {item.iid for item in scanned}
        unknown = [iid for iid in requested if iid not in scanned_ids]
        # etiquette de paquet ouvert dont un item est scanne seul : le paquet a ete ouvert (packs.py)
        packs.break_open_labels(sorted(scanned_ids), now)
        # bouteilles (jauge) : pressions relevees enregistrees, verdicts recalcules la ou elles ont ete scannees
        bottles = [item for item in scanned if item.pack.item_type.gauge]
        readings: dict[str, int] = {}
        for item in bottles:
            if item.iid in (gauge_levels or {}):
                try:
                    readings[item.iid] = gauges.parse_level(item.pack.item_type, (gauge_levels or {})[item.iid])
                except ValueError:
                    continue
                gauges.record(item, readings[item.iid], identity, scan_times.get(item.iid) or now)
        if bottles:
            gauges.refresh({item.iid: (places or {}).get(item.iid, item.location_id) for item in bottles}, scanned)

        # Lots scelles intacts (etiquette du scelle scannee) : eux et leurs sous-lots sont mis de cote
        intact: list[Lots] = []
        if group is not None:
            opened_from = {item.location_id for item in scanned if item.location_id}
            for sealed_lot in sealed:
                subtree = sealed_lot.descendants()
                if sealed_lot.is_sealed and not opened_from & {sub_lot.id for sub_lot in subtree}:
                    intact += [sub_lot for sub_lot in subtree if sub_lot.id not in {done.id for done in intact}]
        intact_ids = {sub_lot.id for sub_lot in intact}
        if intact_ids:
            depths = {sub_lot.id: sub_lot.depth for sub_lot in group}
            for sub_lot in intact:
                sub_lot.depth = depths.get(sub_lot.id, sub_lot.depth)
            group = [sub_lot for sub_lot in group if sub_lot.id not in intact_ids]
            by_id = {sub_lot.id: sub_lot for sub_lot in group}
            if scanned and not group:
                raise ValueError('Items scannés hors des lots scellés : vérifiez aussi le lot qui doit les recevoir')
        scope = Q(location_id__in=list(by_id)) if group is not None else Q(location__isnull=True)
        not_seen = list(
            _items_queryset().select_for_update(of=('self',))
            .filter(scope, status__in=[ItemStatus.ACTIVE, ItemStatus.MISSING])
            .exclude(iid__in=scanned_ids)
            .exclude(reported=True)  # signale (signalement ouvert) : jamais marque disparu
            .order_by('iid')
        )
        # items facultatifs non scannes (casques du VPS) : ils restent ou ils etaient, sans manquer ni retenir le lot
        optional_checks = {sub_lot.id: optional_types(sub_lot, strict=strict)[1] for sub_lot in group or []}
        not_seen = [item for item in not_seen
                    if not (item.location_id in optional_checks and optional_checks[item.location_id](item))]

        # Destination de chaque item scanne
        if group is None:
            target = {
                item.iid: item.location_id if item.location_id and item.location.lot_type.storage else None
                for item in scanned
            }
        else:
            # un seul lot verifie avec ses sous-lots : vérif en cascade des fronts (plusieurs lots : vérif groupee)
            cascade = not isinstance(lot, (list, tuple)) or len(lot) == 1
            target = assign_items(group, scanned, today, places, cascade, strict)
        if bottles:
            # verdicts recalcules dans les lots ou les bouteilles vont (la plus vide d'un lot qui en recoit une pleine)
            gauges.refresh({item.iid: target[item.iid] for item in bottles}, scanned + not_seen)

        # Detection des remplacements, par lot et par type. Un perime (inutilisable, desactive) scanne est retire du
        # lot, a jeter, des que le lot a son minimum d'items frais de ce type (meme deja presents avant la verif) ;
        # sinon il reste a remplacer. Un perime scanne qui n'etait pas dans ce lot (stock, autre lot, hors lot) n'y
        # entre jamais : il est a jeter. Un item a la revision en retard n'est pas jete : seulement remplace par un
        # item frais nouvellement arrive. Meme regle dans les fronts (planSession, App::plan_verif).
        # Type a unites (attentes en mL) : les comptes se font en unites de chaque attendu (row_weights), et un
        # perime est remplace par des unites fraiches de son attendu principal (main_row).
        required, fills = _required_by_lot(group, strict) if group is not None else ({}, {})

        def weights(lot_id: str, type_id: str, item: Items | None = None) -> list[tuple[str, int]]:
            return row_weights(fills.get(lot_id, {}), required.get(lot_id, {}), type_id, item)
        fresh: defaultdict[tuple[str, str], int] = defaultdict(int)
        new_fresh: defaultdict[tuple[str, str], int] = defaultdict(int)
        expired_by_key = defaultdict(list)
        for item in scanned:
            lot_id, type_id = target[item.iid], item.pack.item_type_id
            if item.needs_replacement(today):
                expired_by_key[(lot_id, type_id)].append(item)
                continue
            fresh_new = item.location_id != lot_id or item.status != ItemStatus.ACTIVE
            rows = weights(lot_id, type_id, item) or [(type_id, 1)]
            for row, units in rows:
                fresh[(lot_id, row)] += units
            row, units = main_row(rows, type_id)
            if fresh_new:
                new_fresh[(lot_id, row)] += units
        replaced = set()
        for key, expired_items in expired_by_key.items():
            lot_id, type_id = key
            rows = weights(lot_id, type_id) or [(type_id, 1)]
            covered = all(fresh[(lot_id, row)] >= required.get(lot_id, {}).get(row, 0) for row, _ in rows)
            main, units = main_row(rows, type_id)
            for item in expired_items:
                if discardable(item, today) and (covered or item.location_id != lot_id):
                    replaced.add(item.iid)
                elif new_fresh.get((lot_id, main), 0) >= units:
                    replaced.add(item.iid)
                    new_fresh[(lot_id, main)] -= units

        # Lots verifies : tous, ou seulement ceux que la verif partielle rend complets
        if group is None:
            verified_ids = set()
        elif partial:
            verified_ids = _complete_lots(group, scanned, not_seen, target, today, strict, checked, item_counts)
        else:
            verified_ids = set(by_id)
        if group is not None and partial and not verified_ids and not scanned and not intact and not checked:
            raise ValueError('Rien à valider : aucun item scanné')
        # lots caches (B+ du VPS) et lots de referentiel : pas de vérif a eux, valides par leurs sous-lots (plus bas)
        derived = {lot_id for lot_id, sub_lot in by_id.items() if hidden_in_verif(sub_lot) or virtual_lot(sub_lot)}
        verified_ids -= derived
        # sous-lot facultatif a vérif periodique entre deux echeances : son etiquette scannee de l'exterieur le valide,
        # sinon il reste tel quel (ni verifie, ni manquant)
        opened = {target[item.iid] for item in scanned if group is not None}
        if labels is not None and group is not None:
            verified_ids -= {lot_id for lot_id, sub_lot in by_id.items() if periodic_label_only(sub_lot, today)
                             and lot_id not in labels and lot_id not in opened}
        not_seen = [item for item in not_seen if group is None or item.location_id in verified_ids]
        # items non consommables absents d'un lot ordinaire verifie : retires du lot, ils passent hors lot
        loose = [item for item in not_seen if leaves_lot(item)]
        not_seen = [item for item in not_seen if not leaves_lot(item)]

        # Scelles : lots verifies, lots ou des items sont ajoutes, lots d'ou des items sont retires, et leurs parents
        opened_ids = set(verified_ids)
        opened_ids |= {target[item.iid] for item in scanned if target[item.iid] is not None}
        opened_ids |= {item.location_id for item in scanned if item.location_id and item.location_id != target[item.iid]}
        opened = list(Lots.objects.select_related('parent').filter(id__in=opened_ids))
        unsealed, broken = [], []
        for sealed in _with_ancestors(opened):
            if sealed.is_sealed:
                if sealed.id in verified_ids:
                    reason = 'vérif'
                elif sealed.id in by_id:
                    reason = 'ajout'
                else:
                    reason = 'retrait' if sealed.id in opened_ids else 'ouverture d\'un sous-lot'
                break_seal(sealed, identity, reason, now, notify=False)
                unsealed.append(sealed.name)
                broken.append((sealed, reason))
                if sealed.id in by_id:
                    by_id[sealed.id].refresh_from_db(fields=['is_sealed', 'seal_code', 'unsealed', 'unsealed_by'])
        notify_seals_broken(broken, identity)
        was_missing = {item.iid for item in not_seen if item.status == ItemStatus.MISSING}

        verifs: dict[str | None, Verifs] = {}
        if group is None:
            verifs[None] = Verifs.objects.create(lot=None, datetime=now, by=identity, participants=participants,
                                                 started=started, debug_scan=debug_scan)
        for lot_id in verified_ids:
            verifs[lot_id] = Verifs.objects.create(lot=by_id[lot_id], datetime=now, by=identity, started=started,
                                                   participants=participants, debug_scan=debug_scan,
                                                   lot_type_version=by_id[lot_id].lot_type.version,
                                                   lot_version=by_id[lot_id].version)

        report = {'present': [], 'expired': [], 'replaced': [], 'missing': [], 'unknown': unknown, 'reactivated': [],
                  'restocked': [], 'torn': [], 'unusable': [], 'loose': [item.iid for item in loose]}
        entries = []
        moves = []
        origin = {item.iid: item.location_id for item in scanned}
        # items retrouves apres avoir ete notes absents : leur absence ne compte plus comme une utilisation
        movements.found_again([item.iid for item in scanned + loose if movements.may_be_absent(item)], now, identity)
        counts: defaultdict[str, defaultdict[str, int]] = defaultdict(lambda: defaultdict(int))  # lot id -> compteurs de la verif
        restocked: defaultdict[str, int] = defaultdict(int)
        restocked_items = defaultdict(list)  # lot id -> items ranges par reassort (journal)
        for item in scanned:
            destination = target[item.iid]
            expired = item.needs_replacement(today)
            if group is not None and destination not in verified_ids:
                # reassort (verif partielle) : l'item est range dans son lot sans verif de ce lot
                if item.location_id != destination:
                    restocked[destination] += 1
                    restocked_items[destination].append(item)
                    report['restocked'].append(item.iid)
                item.touch(identity, SeenWhile.ADD, now)
                item.missed_verifs = 0
                item.status = ItemStatus.ACTIVE
                item.location = by_id[destination]
                continue
            verif = verifs[destination if group is not None else None]
            seen_at = scan_times.get(item.iid)
            item.touch(identity, SeenWhile.VERIF, seen_at or now)
            # item a taches : compte seulement une fois toutes ses taches cochees (front), gardees comme ce jour-la
            done_tasks = list(item.pack.item_type.tasks or [])
            item.missed_verifs = 0
            if item.status != ItemStatus.ACTIVE:
                report['reactivated'].append(item.iid)
            if item.iid in replaced:
                item.status = ItemStatus.REPLACED
                item.location = None
                report['replaced'].append(item.iid)
                counts[destination]['replaced'] += 1
                entries.append(VerifItem(verif=verif, item=item, result=VerifResult.REPLACED, expired=expired,
                                         scanned_at=seen_at, tasks=done_tasks, gauge_level=readings.get(item.iid)))
            else:
                item.status = ItemStatus.ACTIVE
                if group is not None:
                    item.location = by_id[destination]
                elif destination is None:
                    item.location = None  # sinon : reste dans son rangement du stock
                report['present'].append(item.iid)
                counts[destination]['present'] += 1
                if expired:
                    report['expired'].append(item.iid)
                    counts[destination]['expired'] += 1
                if item.unusable or item.disabled:
                    # signale inutilisable ou desactive : a remplacer (compte aussi dans expired)
                    report['unusable'].append(item.iid)
                entries.append(VerifItem(verif=verif, item=item, result=VerifResult.PRESENT, expired=expired,
                                         scanned_at=seen_at, tasks=done_tasks, gauge_level=readings.get(item.iid)))
        # items hors definition du lot absents : disparus d'office, puis oublies du lot (_forget_extra, plus bas)
        forgotten = _outside_definition(not_seen) if group is not None else []
        forgotten_ids = {item.iid for item in forgotten}
        for item in not_seen:
            expired = item.needs_replacement(today)
            verif = verifs[item.location_id if group is not None else None]
            if item.missed_verifs == 0:
                moves.append(movements.absence(item, now, identity, verif))
            item.missed_verifs += 1
            torn = item.pack.item_type.tear_off
            if expired or torn or item.iid in forgotten_ids or item.missed_verifs >= threshold:
                item.status = ItemStatus.MISSING
            if torn:
                report['torn'].append(item.iid)
            report['missing'].append(item.iid)
            counts[item.location_id]['missing'] += 1
            entries.append(VerifItem(verif=verif, item=item, result=VerifResult.MISSING, expired=expired))

        save_items(scanned, ['status', 'location', 'missed_verifs', 'last_seen', 'last_seen_by', 'last_seen_while'])
        save_items(not_seen, ['status', 'missed_verifs'])
        _set_loose(loose, identity, now)
        for item in scanned:
            if item.status == ItemStatus.REPLACED:
                moves.append(movements.movement(item, MovementKind.REPLACED, now, identity, origin[item.iid]))
            elif item.location_id != origin[item.iid]:
                moves.append(movements.movement(item, MovementKind.MOVE, now, identity, origin[item.iid],
                                                  item.location_id))
        ItemMovement.objects.bulk_create(moves)
        by_iid_location = {item.iid: item.location_id for item in not_seen}
        # hors definition oublies : rien ne les attendait, pas de signalement « disparu »
        newly_missing = [item for item in not_seen if item.status == ItemStatus.MISSING and item.iid not in was_missing
                         and item.iid not in forgotten_ids]
        VerifItem.objects.bulk_create(entries)
        if bottles or any(item.pack.item_type.gauge for item in not_seen):
            gauges.refresh()  # bouteilles rangees, remplacees ou disparues : verdicts a jour

        lots_report = []
        complete = True
        for sub_lot in intact:
            # scelle intact constate : le lot (et ses sous-lots) est valide sans etre ouvert
            lots_report.append({'id': sub_lot.id, 'name': sub_lot.name, 'parent': sub_lot.parent_id,
                                'depth': sub_lot.depth, 'verified': False, 'sealed': True, 'complete': True,
                                'restocked': 0})
            journal.record(OperationKind.VERIF, identity, 'scellé intact constaté pendant une vérif', lot=sub_lot,
                           at=now, sealed_intact=True)
        for sub_lot in group or []:
            if sub_lot.id in derived:
                continue  # ligne ajoutee s'il est valide par ses sous-lots (verify_hidden_parents)
            row = {'id': sub_lot.id, 'name': sub_lot.name, 'parent': sub_lot.parent_id, 'depth': sub_lot.depth,
                   'verified': sub_lot.id in verified_ids, 'restocked': restocked.get(sub_lot.id, 0)}
            # verif faite hors connexion envoyee apres une verif plus recente du meme lot : elle est enregistree a son
            # heure, sans ramener l'etat du lot (derniere vérif, reassorts depuis...) en arriere
            stale = sub_lot.last_verif is not None and sub_lot.last_verif > now
            if sub_lot.id in verified_ids and not stale:
                sub_lot.last_verif = now
                sub_lot.last_verif_by = identity
                sub_lot.last_verif_while = SeenWhile.VERIF
                if sub_lot.optional_periodic and (not periodic_label_only(sub_lot, today) or sub_lot.id in opened):
                    # ouvert et verifie : prochaine ouverture d'apres ce qu'on en consomme
                    from . import storage_checks
                    sub_lot.content_checked = now
                    sub_lot.optional_due = today + timedelta(days=storage_checks.optional_interval(sub_lot)[0])
                    sub_lot.save(update_fields=['content_checked', 'optional_due'])
                sub_lot.last_used = now
                sub_lot.last_used_by = identity
                sub_lot.verif_recommended = False
                sub_lot.restocked_count = 0
                sub_lot.restocked_items = 0
                sub_lot.verif_required = False
                sub_lot.outings = 0
                sub_lot.back_from_list = ''
                sub_lot.marked_used = None
                sub_lot.marked_used_by = ''
                if checked is not None or item_counts is not None:
                    lot_counts = (item_counts or {}).get(sub_lot.id, {})
                    ticked = set((checked or {}).get(sub_lot.id, ())) | set(lot_counts)
                    sub_lot.unchecked = [type_id for type_id in checks_by_lot([sub_lot], strict)[sub_lot.id]
                                         if type_id not in ticked]
                    counted_types = {row.item_type_id for row in lot_requirements(sub_lot)
                                     if row.item_type.counted}
                    if counted_types & set(lot_counts):
                        counted.apply_verif_counts(sub_lot, lot_counts, counted_types, identity, now)
                sub_lot.save(update_fields=['last_verif', 'last_verif_by', 'last_verif_while', 'last_used',
                                            'last_used_by', 'verif_recommended', 'restocked_count',
                                            'restocked_items', 'verif_required', 'outings',
                                            'back_from_list', 'marked_used', 'marked_used_by', 'unchecked',
                                            'counts'])
            if sub_lot.id in verified_ids:
                requirements = requirements_status(sub_lot, today, strict=strict)
                lot_expired = [iid for iid in report['expired'] if target.get(iid) == sub_lot.id]
                # complet des que le minimum d'items frais est la, meme s'il reste un perime en trop
                lot_complete = all(r['present'] >= r['required'] for r in requirements)
                verif = verifs[sub_lot.id]
                verif.complete = lot_complete
                verif.present_count = counts[sub_lot.id]['present']
                verif.missing_count = counts[sub_lot.id]['missing']
                verif.expired_count = counts[sub_lot.id]['expired']
                verif.replaced_count = counts[sub_lot.id]['replaced']
                if comment and not lot_complete:  # raison donnee avant de valider incomplet, sur les lots incomplets
                    verif.comment, verif.comment_by, verif.comment_at = comment, identity, now
                verif.save()
                row.update({'complete': lot_complete, 'requirements': requirements, 'verif_id': verif.id})
                _record_verif(sub_lot, identity, now, verif, requirements, partial,
                              [iid for iid in report['missing'] if by_iid_location.get(iid) == sub_lot.id],
                              lot_expired)
                if not stale:
                    # reassort note : vide par une verif complete, remplace par ce qui manque sinon (plus fiable)
                    from . import restock_notes
                    restock_notes.after_verif(sub_lot, requirements, identity, now)
                if not lot_complete:
                    lot_missing = [item for item in newly_missing if item.location_id == sub_lot.id]
                    notify_verif_problem(sub_lot, identity, requirements,
                                         {'expired': lot_expired}, lot_missing)
            else:
                complete = False
                row['complete'] = None
                if restocked.get(sub_lot.id):
                    sub_lot.last_used = now
                    sub_lot.last_used_by = identity
                    fields = ['last_used', 'last_used_by'] + apply_restock(sub_lot, identity, now,
                                                                           restocked[sub_lot.id])
                    sub_lot.save(update_fields=fields)
                    items = restocked_items[sub_lot.id]
                    journal.record(OperationKind.RESTOCK, identity, f"{journal.types_summary(items)} (vérif partielle)",
                                   lot=sub_lot, at=now, count=len(items), items=journal.item_ids(items),
                                   partial_verif=True)
            complete = complete and row['complete'] is not False
            lots_report.append(row)

        if group is None:
            verif = verifs[None]
            verif.complete = True
            verif.present_count = len(report['present'])
            verif.missing_count = len(report['missing'])
            verif.expired_count = len(report['expired'])
            verif.replaced_count = len(report['replaced'])
            verif.save()
            _record_verif(None, identity, now, verif, [], False, report['missing'], report['expired'])

        if group is not None:
            # lots caches dans la vérif en cascade (B+ du VPS) : valides avec le dernier de leurs sous-lots
            for parent, verif in verify_hidden_parents([by_id[lot_id] for lot_id in verified_ids] + intact, identity, now):
                lots_report.append({'id': parent.id, 'name': parent.name, 'parent': parent.parent_id,
                                    'depth': by_id[parent.id].depth if parent.id in by_id else 0, 'verified': True,
                                    'complete': verif.complete, 'requirements': [], 'verif_id': verif.id,
                                    'restocked': 0})

        # items hors definition absents : disparus et oublies, ils quittent le lot (plus listes dans sa fiche)
        _forget_extra(forgotten, identity, now)
        if any(item.pack.item_type.gauge for item in forgotten):
            gauges.refresh()

        affected = {item.pack.item_type_id for item in scanned + not_seen + loose}
        notifications.check_stock_levels(affected)

    verified_rows = [row for row in lots_report if row['verified']]
    report['lots'] = lots_report
    report['partial'] = group is not None and any(not row['verified'] and not row.get('sealed') for row in lots_report)
    report['sealed_lots'] = [row['name'] for row in lots_report if row.get('sealed')]
    report['complete'] = complete
    # raison de la vérif incomplete (donnee a la validation), si un lot verifie est incomplet
    report['comment'] = comment if any(row['verified'] and row['complete'] is False for row in lots_report) else ''
    report['verif_id'] = verifs[None].id if group is None else (verified_rows[0]['verif_id'] if verified_rows else None)
    # exigences des lots verifies (nom du lot precise quand la verif en couvre plusieurs)
    report['requirements'] = [
        dict(requirement, lot=row['id'], lot_name=row['name']) if len(lots_report) > 1 else requirement
        for row in verified_rows for requirement in row['requirements']
    ]
    report['unsealed'] = bool(unsealed)
    report['unsealed_lots'] = unsealed
    return report


def discardable(item: Items, today: date | None = None) -> bool:
    """Perime, signale inutilisable ou desactive : a retirer du lot et a jeter. Un item dont seule la revision est
    en retard n'est pas jete (il part en revision)."""
    return item.is_expired(today) or item.unusable or item.disabled


def leaves_lot(item: Items) -> bool:
    """Item non consommable range dans un lot ordinaire : absent a la verif du lot, il en a ete retire et passe hors
    lot (un lecteur de glycemie ne s'use pas). Dans un rangement du stock (ou hors lot), il manque normalement."""
    return (not item.pack.item_type.consumable and item.location_id is not None
            and not item.location.lot_type.storage)


def _set_loose(items: list[Items], identity: str, now: datetime) -> None:
    """Items non consommables absents a la verif de leur lot : sortis du lot, « hors lot » (pas encore en stock)."""
    if not items:
        return
    ItemMovement.objects.bulk_create([movements.movement(item, MovementKind.MOVE, now, identity, item.location_id)
                                      for item in items])
    by_origin = defaultdict(list)
    for item in items:
        by_origin[item.location_id].append(item)
    for origin_items in by_origin.values():
        journal.record(OperationKind.REMOVE, identity,
                       f"{journal.types_summary(origin_items)} (non consommable absent à la vérif : hors lot)",
                       lot=origin_items[0].location, at=now, count=len(origin_items),
                       items=journal.item_ids(origin_items), non_consumable=True)
    for item in items:
        item.location = None
        item.status = ItemStatus.LOOSE
        item.missed_verifs = 0
    save_items(items, ['location', 'status', 'missed_verifs'])


def _outside_definition(items: list[Items]) -> list[Items]:
    """Items ranges dans un lot ordinaire dont le type est hors de sa definition (ni attendu, ni sous-type d'un
    attendu a unites) : les « autres objets du lot (hors définition) ». Un rangement du stock n'attend rien (tout y
    est attendu), un lot sans aucun attendu (referentiel porte par ses sacs) n'a pas de hors definition."""
    by_lot: defaultdict[str, list[Items]] = defaultdict(list)
    for item in items:
        if item.location_id is not None and not item.location.lot_type.storage:
            by_lot[item.location_id].append(item)
    outside: list[Items] = []
    for lot_items in by_lot.values():
        requirements = lot_requirements(lot_items[0].location)
        if not requirements:
            continue
        expected = {row.item_type_id for row in requirements} | {code for row in requirements for code in row.fills}
        outside += [item for item in lot_items if item.pack.item_type_id not in expected]
    return outside


def _forget_extra(items: list[Items], identity: str, now: datetime) -> None:
    """Items hors definition absents a la verif de leur lot : rien ne les attend, ils sont disparus d'office (sans
    attendre MISSING_AFTER_VERIFS vérifs) et oublies, ils quittent le lot (location None) et ne sont plus listes dans
    sa fiche ni dans ses vérifs (Hippolyte, 2026-12-12 : « une fois les items en trop disparus, ils sont disparus »).
    Un item retrouve plus tard au scan revient comme tout item disparu. Les items attendus disparus restent dans leur
    lot (ligne « disparu » de leur jauge)."""
    by_lot: defaultdict[str, list[Items]] = defaultdict(list)
    for item in items:
        by_lot[item.location_id].append(item)
    for lot_items in by_lot.values():
        journal.record(OperationKind.REMOVE, identity,
                       f"{journal.types_summary(lot_items)} (hors définition, absent à la vérif : oublié du lot)",
                       lot=lot_items[0].location, at=now, count=len(lot_items), items=journal.item_ids(lot_items),
                       forgotten_extra=True)
    for item in items:
        item.location = None
    save_items(items, ['location'])


def _record_verif(lot: Lots | None, identity: str, now: datetime, verif: Verifs, requirements: list[dict[str, Any]],
                  partial: bool, missing: list[str], expired: list[str]) -> None:
    """Verif d'un lot (ou du stock, lot None) dans le journal des operations."""
    counts = [(verif.present_count, 'présent'), (verif.missing_count, 'manquant'), (verif.expired_count, 'périmé'),
              (verif.replaced_count, 'remplacé')]
    parts = [journal.plural(count, word) for count, word in counts if count]
    lacking = [{'type': row['type'], 'type_name': row['type_name'], 'required': row['required'],
                'present': row['present'],
                # type a unites : unite et sous-type a prendre (compte rendu « Manque 50 mL de Sérum phy »)
                **{key: row[key] for key in ('is_group', 'unit', 'within', 'suggest', 'subtypes') if key in row}}
               for row in requirements if row['present'] < row['required']]
    if lot is None:
        summary = ', '.join(parts) or 'aucun item'
    else:
        summary = ('complète' if verif.complete else 'incomplète') + (' : ' + ', '.join(parts) if parts else '')
    if partial:
        summary += ' (vérif partielle)'
    if verif.participants:
        summary += f' (à {len(verif.participants) + 1})'
    journal.record(OperationKind.STOCK_VERIF if lot is None else OperationKind.VERIF, identity, summary, lot=lot,
                   at=now, verif=verif.id, participants=verif.participants, complete=verif.complete, partial=partial, present=verif.present_count,
                   missing=verif.missing_count, expired=verif.expired_count, replaced=verif.replaced_count,
                   lacking=lacking, missing_items=missing[:journal.MAX_LISTED_ITEMS],
                   expired_items=expired[:journal.MAX_LISTED_ITEMS])


def _complete_lots(group: list[Lots], scanned: list[Items], not_seen: list[Items], target: dict[str, str], today: date,
                   strict: bool = False, checked: dict[str, list[str]] | None = None,
                   counts: dict[str, dict[str, int]] | None = None) -> set[str]:
    """Lots que les items scannes rendent complets (verif partielle). Un lot sans aucun item scanne n'est retenu
    que s'il ne contient rien : sinon tout son contenu serait signale manquant. Un rangement du stock n'a pas de
    contenu attendu : ses items sont ses attendus, il n'est complet que si tous ont ete scannes. Un item a
    etiquette a dechirer (utilise) ou non consommable (passe hors lot) non scanne ne compte pas. Meme regle dans
    les fronts (planSession, App::plan_verif)."""
    required, fills = _required_by_lot(group, strict)
    fresh: defaultdict[str, defaultdict[str, int]] = defaultdict(lambda: defaultdict(int))
    touched = set()
    for item in scanned:
        destination = target[item.iid]
        touched.add(destination)
        if not item.needs_replacement(today):
            type_id = item.pack.item_type_id
            for row, units in (row_weights(fills.get(destination, {}), required.get(destination, {}), type_id, item)
                               or [(type_id, 1)]):
                fresh[destination][row] += units
    # un item a dechirer ou non consommable (passe hors lot) non scanne ne retient pas son lot, ni un perime (a
    # remplacer) non scanne d'un rangement du stock : on ne le scanne pas, il passe disparu (jete)
    holding = {item.location_id for item in not_seen if not item.pack.item_type.tear_off and not leaves_lot(item)
               and not (item.location.lot_type.storage and item.needs_replacement(today))}
    tracked = checked is not None or counts is not None
    checks = checks_by_lot(group, strict) if tracked else {}
    needs = counted_needs(group, strict) if tracked else {}
    complete = set()
    for lot in group:
        if lot.id in holding and (lot.id not in touched or lot.lot_type.storage):
            continue
        lot_counts = (counts or {}).get(lot.id, {})
        if tracked and not set(checks[lot.id]) <= set((checked or {}).get(lot.id, ())) | set(lot_counts):
            continue  # un item sans etiquette ne l'est pas, ou un item compte ne l'est pas
        if any(lot_counts.get(type_id, 0) < need for type_id, need in needs.get(lot.id, {}).items()
               if type_id in lot_counts):
            continue  # compte sous le minimum
        # un perime en trop ne retient pas le lot : seul compte le minimum d'items frais
        if all(fresh[lot.id][type_id] >= quantity for type_id, quantity in required[lot.id].items()):
            complete.add(lot.id)
    return complete


def notify_verif_problem(lot: Lots, identity: str, requirements: list[dict[str, Any]], report: dict[str, list[str]],
                         newly_missing: list[Items]) -> int:
    """Vérif incomplète : notification web (type verif_problem, désactivé par défaut), qui ouvre la fiche du lot."""
    parts = []
    lacking = [lacking_text(row, ' ') for row in requirements if row['present'] < row['required']]
    if lacking:
        parts.append('manque ' + ', '.join(lacking))
    if report['expired']:
        parts.append(journal.plural(len(report['expired']), 'périmé'))
    if newly_missing:
        parts.append(journal.plural(len(newly_missing), 'item signalé disparu', 'items signalés disparus'))
    return notifications.notify_admins(
        'verif_problem', 'lot resté rouge',
        f'{lot.name} reste rouge après la vérif de {short_identity_name(identity)} : ' + ' ; '.join(parts),
        url=f'../verif?lot={lot.id}', tag=f'verif-{lot.id}', tab='lot')


def seal_blocker(lot: Lots) -> str:
    """Ce qui empeche de sceller le lot sans forcer, '' sinon : un lot global est scelle avec ses sous-lots, tous
    doivent etre complets et sans perime."""
    today = timezone.localdate()
    for sub_lot in lot.descendants():
        rows = requirements_status(sub_lot, today)
        expired = Items.objects.filter(Q(pack__peremption__lt=today) | Q(unusable=True) | Q(disabled=True)
                                       | revision_blocked_q(today),
                                       location=sub_lot,
                                       status=ItemStatus.ACTIVE).exists()
        if expired or any(row['present'] < row['required'] for row in rows):
            what = 'Lot' if sub_lot.id == lot.id else f'Sous-lot {sub_lot.name}'
            return f'{what} incomplet ou contenant des périmés : faites une vérif complète avant de sceller'
    return ''


def seal_lot(lot: Lots, identity: str, seal_number: str = '', force: bool = False) -> Lots:
    """Scelle un lot : il reste valide sans verif tant que le scelle n'est pas brise."""
    if not lot.active:
        raise ValueError('Lot inactif')
    if not force:
        blocker = seal_blocker(lot)
        if blocker:
            raise ValueError(blocker + ' (ou forcez le scellage)')
    now = timezone.now()
    lot.is_sealed = True
    lot.sealed = now
    lot.sealed_by = identity
    lot.seal_number = seal_number[:32]
    lot.seal_code = generate_key(16)
    lot.seal_open_code = generate_key(16)
    lot.unsealed = None
    lot.unsealed_by = ''
    lot.last_used = now
    lot.last_used_by = identity
    lot.save()
    number = f'scellé n°{lot.seal_number}' if lot.seal_number else 'scellé sans numéro'
    journal.record(OperationKind.SEAL, identity, number + (' (forcé)' if force else ''), lot=lot, at=now,
                   seal_number=lot.seal_number, forced=force)
    return lot


def break_seal(lot: Lots, identity: str, reason: str, now: datetime | None = None, notify: bool = True) -> bool:
    """Brise le scelle d'un lot (ouverture, vérif, ajout ou retrait d'items). notify=False : l'appelant envoie une
    seule notification pour tous les scelles ouverts par la meme operation (notify_seals_broken)."""
    if not lot.is_sealed:
        return False
    lot.is_sealed = False
    lot.seal_code = ''
    lot.unsealed = now or timezone.now()
    lot.unsealed_by = identity
    lot.save(update_fields=['is_sealed', 'seal_code', 'unsealed', 'unsealed_by'])
    number = f' n°{lot.seal_number}' if lot.seal_number else ''
    journal.record(OperationKind.UNSEAL, identity, f'scellé{number} ouvert ({reason})', lot=lot, at=lot.unsealed,
                   seal_number=lot.seal_number, reason=reason)
    if notify:
        notify_seals_broken([(lot, reason)], identity)
    return True


def notify_seals_broken(opened: list[tuple[Lots, str]], identity: str) -> int:
    """Scelles ouverts par une meme operation ([(lot, raison)], le lot le plus bas d'abord) : une notification aux
    admins (notification web), qui ouvre la fiche du premier lot."""
    if not opened:
        return 0
    who = short_identity_name(identity)
    names = [f'{lot.name}' + (f' (scellé n°{lot.seal_number})' if lot.seal_number else '') for lot, _ in opened]
    first, reason = opened[0]
    text = f'{names[0]} ouvert ({reason}) par {who}'
    if len(opened) > 1:
        text += ', avec ' + ', '.join(names[1:])
    return notifications.notify_admins('seal_broken', 'scellé ouvert', f'scellé ouvert : {text}',
                                       url=f'../verif?lot={first.id}', tag=f'seal-{first.id}', tab='lot')


# Scelle ouvert par l'etiquette d'ouverture sans utilisateur identifie
SEAL_OPENED_ANONYMOUSLY = f"{SOURCE_DECLARED}:{ANONYMOUS_OPENING}"
# delai pour signer une ouverture anonyme (l'utilisateur se connecte juste apres le scan)
SEAL_OPENING_SIGN_DELAY = timedelta(hours=1)


def open_seal_with_label(lot: Lots, identity: str | None) -> str:
    """Etiquette d'ouverture scannee (elle est a l'interieur du lot) : le scan suffit a ouvrir le scelle, que
    quelqu'un soit identifie ou non. Une ouverture anonyme peut etre signee juste apres (connexion apres le scan).

    Renvoie 'opened' (scelle ouvert par ce scan), 'signed' (ouverture anonyme attribuee) ou 'already'.
    """
    if lot.is_sealed:
        now = timezone.now()
        # un sous-lot est range dans son lot parent : l'ouvrir suppose d'ouvrir aussi le parent
        opened, broken = [], []
        for sealed in _with_ancestors([lot]):
            if sealed.is_sealed:
                reason = "étiquette d'ouverture" if sealed.id == lot.id else "ouverture d'un sous-lot"
                break_seal(sealed, identity or SEAL_OPENED_ANONYMOUSLY, reason, now, notify=False)
                opened.append(sealed)
                broken.append((sealed, reason))
        notify_seals_broken(broken, identity or SEAL_OPENED_ANONYMOUSLY)
        # le contenu a pu etre utilise : verif recommandee (orange) pour le lot, ses sous-lots (ils etaient sous
        # le scelle) et les lots parents ouverts avec lui
        recommended = {sub_lot.id: sub_lot for sub_lot in lot.descendants()}
        recommended.update({sealed.id: sealed for sealed in opened})
        for target in recommended.values():
            if not target.verif_recommended or target.back_from_list or target.marked_used:
                target.verif_recommended = True
                target.back_from_list = ''
                target.marked_used = None
                target.marked_used_by = ''
                target.save(update_fields=['verif_recommended', 'back_from_list', 'marked_used', 'marked_used_by'])
        return 'opened'
    if (identity and lot.unsealed_by == SEAL_OPENED_ANONYMOUSLY and lot.unsealed
            and timezone.now() - lot.unsealed <= SEAL_OPENING_SIGN_DELAY):
        # les lots parents ouverts par le meme scan sont signes aussi
        for opened in _with_ancestors([lot]):
            if opened.unsealed_by == SEAL_OPENED_ANONYMOUSLY and opened.unsealed == lot.unsealed:
                opened.unsealed_by = identity
                opened.save(update_fields=['unsealed_by'])
                for operation in Operation.objects.filter(kind=OperationKind.UNSEAL, lot=opened, at=opened.unsealed,
                                                          by=SEAL_OPENED_ANONYMOUSLY):
                    operation.by = identity
                    operation.details['signed_after_scan'] = True
                    operation.save(update_fields=['by', 'details'])
        # la notification web de l'ouverture (meme tag) est remplacee par une version signee
        webpush.notify_event('seal_broken', 'QRProtec : scellé ouvert',
                             f"scellé ouvert : {lot.name} ouvert (étiquette d'ouverture) par {short_identity_name(identity)}",
                             url=f'../verif?lot={lot.id}', tag=f'seal-{lot.id}', tab='lot')
        return 'signed'
    return 'already'


def mark_used(lot: Lots, identity: str) -> list[Lots]:
    """Bouton « Marquer ce lot comme utilisé » (tout secouriste) : le lot et ses sous-lots non scelles passent en
    verif recommandee (orange) pour les suivants, jusqu'a la prochaine verif. Un lot scelle s'ouvre avec l'etiquette
    d'ouverture (rangee a l'interieur), pas avec ce bouton. Renvoie les lots marques."""
    if not lot.active:
        raise ValueError('Lot inactif')
    if lot.is_sealed:
        raise ValueError("Lot scellé : scannez l'étiquette d'ouverture rangée à l'intérieur pour l'ouvrir")
    now = timezone.now()
    marked = []
    for target in lot.descendants():
        if target.is_sealed or target.lot_type.storage or not target.active:
            continue
        target.verif_recommended = True
        target.marked_used = now
        target.marked_used_by = identity
        target.last_used = now
        target.last_used_by = identity
        target.outings += 1  # une sortie de plus pour le credit de confiance du reassort
        target.save(update_fields=['verif_recommended', 'marked_used', 'marked_used_by', 'last_used', 'last_used_by',
                                   'outings'])
        marked.append(target)
    if not marked:
        raise ValueError('Rien à marquer : rangement du stock ou sous-lots scellés')
    others = [target.name for target in marked if target.id != lot.id]
    journal.record(OperationKind.LOT_USED, identity,
                   'vérif recommandée' + (f" (avec {', '.join(others)})" if others else ''), lot=lot, at=now,
                   lots=[target.id for target in marked])
    return marked


def mark_required(lot: Lots, identity: str, on: bool = True) -> tuple[list[Lots], list[Lots]]:
    """Bouton « Vérif nécessaire » (gestion, admin) : le lot et ses sous-lots (pas les rangements du stock) passent en
    rouge jusqu'a leur prochaine verif. Seule une verif complete la retire (l'API refuse on=False, meme pour un admin).

    Un sous-lot scelle (et ce qu'il contient) n'est pas marque : il est scelle, sa demande se fait seulement sur sa
    propre fiche. Le lot demande lui-meme est marque meme s'il est scelle (demande faite sur sa fiche).
    Renvoie (lots changes, sous-lots scelles laisses de cote)."""
    if not lot.active:
        raise ValueError('Lot inactif')
    now = timezone.now()
    changed = []
    sealed: list[Lots] = []
    under_seal: set[str] = set()
    for target in lot.descendants():
        if target.parent_id in under_seal:
            under_seal.add(target.id)
            continue
        if target.id != lot.id and target.is_sealed:
            under_seal.add(target.id)
            sealed.append(target)
            continue
        if target.lot_type.storage or not target.active or target.verif_required == on:
            continue
        target.verif_required = on
        target.verif_required_at = now if on else None
        target.verif_required_by = identity if on else ''
        target.save(update_fields=['verif_required', 'verif_required_at', 'verif_required_by'])
        changed.append(target)
    if not changed:
        if sealed and on:
            raise ValueError(f"Sous-lots scellés ({', '.join(target.name for target in sealed)}) : "
                             'demandez leur vérif depuis leur propre fiche')
        raise ValueError('Rien à changer' if not on else 'Déjà en vérif nécessaire')
    others = [target.name for target in changed if target.id != lot.id]
    journal.record(OperationKind.LOT_USED, identity,
                   ('vérif nécessaire' if on else 'vérif nécessaire retirée')
                   + (' (lot scellé)' if lot.is_sealed and on else '')
                   + (f" (avec {', '.join(others)})" if others else '')
                   + (f" (scellés laissés de côté : {', '.join(target.name for target in sealed)})" if sealed else ''),
                   lot=lot, at=now, lots=[target.id for target in changed], required=on)
    return changed, sealed


def move_refusal(item: Items, lot: Lots | None, today: date, declared: bool = False, tree: Collection[str] = ()) -> str:
    """Raison pour laquelle un item ne peut pas etre range dans `lot` (None : en stock), ou '' s'il peut l'etre.

    - un item supprime ou remplace (jete) ne revient jamais par un reassort : la gestion le restaure d'abord ;
    - un item perime, signale inutilisable ou desactive n'entre pas dans un lot ordinaire (il est a jeter). Un
      rangement du stock ou le stock l'acceptent : il y attend d'etre jete ;
    - sous un nom declare (cle du lot, sans badge), seuls les items en stock ou deja dans le lot (ou ses sous-lots)
      peuvent y etre ranges : la cle d'un lot ne permet pas de vider un autre lot, ni d'en briser le scelle.
    Les options de debug du poste (admins seulement) levent ces refus, voir views.debug_options."""
    if item.status == ItemStatus.DELETED:
        return 'supprimé : à restaurer depuis la gestion'
    if item.status == ItemStatus.REPLACED:
        return 'remplacé (jeté)'
    if lot is not None and not lot.lot_type.storage and discardable(item, today):
        if item.disabled:
            return 'désactivé : à jeter, pas dans un lot'
        if item.unusable:
            return 'signalé inutilisable : à jeter, pas dans un lot'
        return 'périmé : à jeter, pas dans un lot'
    if declared and item.location_id and item.location_id not in tree and not item.location.lot_type.storage:
        return f'dans le lot {item.location.name} : scannez votre badge pour le déplacer'
    return ''


def move_items(iids: list[str], lot: Lots | None, identity: str, context: SeenWhile, declared: bool = False,
               debug: bool = False, journal_extra: dict[str, Any] | None = None, now: datetime | None = None,
               restock: bool = True) -> dict[str, Any]:
    """Deplace des items dans un lot (ou en stock si lot est None) sans toucher aux autres.

    Les items qui ne peuvent pas y aller (voir move_refusal) restent ou ils sont et sont rendus dans "refused" ;
    si aucun item ne bouge a cause d'eux, l'operation est refusee en entier. declared : identite declaree (nom, sans
    badge). debug : options de debug d'un admin au poste, aucun refus (lots inacceptables en vrai, pour tester).
    journal_extra : details en plus sur la ligne du reassort dans le journal (reassort note, restock_notes), et du
    retrait vers le stock. restock False : un echange des previsions (un item plus frais a la place d'un autre du meme
    type), pas un reassort : le lot ne passe pas en « vérif recommandée » et n'use pas son credit de confiance."""
    now = now or timezone.now()
    today = timezone.localdate(now)
    requested = list(dict.fromkeys(iids))
    with transaction.atomic():
        candidates = list(Items.objects.select_for_update(of=('self',))
                          .select_related('pack__item_type', 'location__lot_type').filter(iid__in=requested))
        found = {item.iid for item in candidates}
        tree = {sub_lot.id for sub_lot in lot.descendants()} if lot is not None and declared else set()
        items, refused = [], []
        for item in candidates:
            reason = '' if debug else move_refusal(item, lot, today, declared, tree)
            if reason:
                refused.append({'iid': item.iid, 'reason': reason})
            else:
                items.append(item)
        if refused and not items:
            reasons = ', '.join(f"{row['iid']} ({row['reason']})" for row in refused)
            raise ValueError(('Aucun item ajouté : ' if lot is not None else 'Aucun item remis en stock : ') + reasons)
        # ajouter ou retirer des items d'un lot scelle brise son scelle
        touched_lots = {item.location_id for item in items if item.location_id and item.location_id != (lot.id if lot else None)}
        if lot is not None and items:
            touched_lots.add(lot.id)
        # un sous-lot est range dans son lot parent : l'ouvrir brise aussi le scelle du parent
        broken = []
        for sealed in _with_ancestors(Lots.objects.select_related('parent').filter(id__in=touched_lots)):
            if not sealed.is_sealed:
                continue
            if lot is not None and sealed.id == lot.id:
                reason = 'ajout'
            else:
                reason = 'retrait' if sealed.id in touched_lots else "ouverture d'un sous-lot"
            break_seal(sealed, identity, reason, now, notify=False)
            broken.append((sealed, reason))
        notify_seals_broken(broken, identity)
        if lot is not None:
            lot.refresh_from_db(fields=['is_sealed', 'seal_code', 'unsealed', 'unsealed_by'])
        movements.found_again([item.iid for item in items if movements.may_be_absent(item)], now, identity)
        moves = [
            movements.movement(item, MovementKind.MOVE, now, identity, item.location_id, lot.id if lot else None)
            for item in items if item.location_id != (lot.id if lot else None)
        ]
        ItemMovement.objects.bulk_create(moves)
        _record_moves(items, lot, identity, context, now, journal_extra)
        for item in items:
            item.location = lot
            item.status = ItemStatus.ACTIVE
            item.missed_verifs = 0
            item.touch(identity, context, now)
        save_items(items, ['location', 'status', 'missed_verifs', 'last_seen', 'last_seen_by', 'last_seen_while'])
        if lot is not None:
            lot.last_used = now
            lot.last_used_by = identity
            fields = ['last_used', 'last_used_by']
            if items and restock:
                # reassort sans verif complete (un rangement du stock n'a pas de contenu attendu : y ranger des items
                # est l'usage normal)
                fields += apply_restock(lot, identity, now, len(items))
            lot.save(update_fields=fields)
        notifications.check_stock_levels({item.pack.item_type_id for item in items})
    moved = {item.iid for item in items}
    return {'moved': [iid for iid in requested if iid in moved], 'refused': refused,
            'unknown': [iid for iid in requested if iid not in found]}


def _record_moves(items: list[Items], lot: Lots | None, identity: str, context: SeenWhile, now: datetime,
                  extra: dict[str, Any] | None = None) -> None:
    """Reassort (items ranges dans un lot) ou retrait vers le stock (un par lot d'origine) dans le journal."""
    destination = lot.id if lot else None
    moved = [item for item in items if item.location_id != destination]
    if lot is not None:
        if moved:
            origins = sorted({item.location.name for item in moved if item.location_id})
            prefix = 'Échange : ' if (extra or {}).get('transfer') else ''  # echange des previsions, pas un reassort
            journal.record(OperationKind.RESTOCK, identity, prefix + journal.types_summary(moved), lot=lot, at=now,
                           count=len(moved), items=journal.item_ids(moved), origins=origins, context=context,
                           **(extra or {}))
        return
    by_origin = defaultdict(list)
    for item in moved:
        by_origin[item.location_id].append(item)
    for origin_items in by_origin.values():
        journal.record(OperationKind.REMOVE, identity,
                       ('Échange : ' if (extra or {}).get('transfer') else '') + journal.types_summary(origin_items),
                       lot=origin_items[0].location, at=now, count=len(origin_items),
                       items=journal.item_ids(origin_items), **(extra or {}))


def mark_out(iids: list[str], identity: str) -> dict[str, Any]:
    """Items sortis du stock sans lot (ex : pris pour une intervention) : ils passent « sorti » et quittent le stock.

    Seuls les items en stock (hors lot ou dans un rangement du stock) peuvent sortir ; un item deja sorti repart pour
    un nouveau delai. Un item sorti qui reapparait (verif, ajout a un lot, retour en stock) redevient actif. Sinon il
    est compte comme utilise (ou jete s'il est perime) apres QRPROTEC['OUT_DAYS'] jours ou a sa peremption, voir
    expire_out_items. Un item non consommable ne s'use pas : il reste « sorti » jusqu'a son retour.
    """
    now = timezone.now()
    requested = list(dict.fromkeys(iids))
    with transaction.atomic():
        items = list(_items_queryset().select_for_update(of=('self',)).filter(iid__in=requested).order_by('iid'))
        found = {item.iid for item in items}
        refused = []
        out = []
        for item in items:
            if item.status not in (ItemStatus.ACTIVE, ItemStatus.OUT):
                refused.append({'iid': item.iid, 'reason': f'{item.get_status_display().lower()} : pas en stock'})
            elif item.location_id and not item.location.lot_type.storage:
                refused.append({'iid': item.iid,
                                'reason': f'dans le lot {item.location.name} : scannez son étiquette pour le retirer'})
            else:
                out.append(item)
        if not out:
            if refused:
                raise ValueError('Aucun item sorti : ' + ', '.join(f"{row['iid']} ({row['reason']})" for row in refused))
            raise ValueError('Rien à sortir : aucun item scanné')
        moves = [movements.movement(item, MovementKind.OUT, now, identity, item.location_id) for item in out]
        ItemMovement.objects.bulk_create(moves)
        origins = sorted({item.location.name for item in out if item.location_id})
        journal.record(OperationKind.ITEM_OUT, identity, journal.types_summary(out), at=now, count=len(out),
                       items=journal.item_ids(out), origins=origins)
        for item in out:
            item.location = None
            item.status = ItemStatus.OUT
            item.missed_verifs = 0
            item.touch(identity, SeenWhile.OUT, now)
        save_items(out, ['location', 'status', 'missed_verifs', 'last_seen', 'last_seen_by',
                                        'last_seen_while'])
        notifications.check_stock_levels({item.pack.item_type_id for item in out})
    return {
        'out': [item.iid for item in out],
        'refused': refused,
        'unknown': [iid for iid in requested if iid not in found],
        'until': _date_iso(out_deadline(out[0], now)) if len(out) == 1 else None,
        'days': qrprotec_setting('OUT_DAYS'),
    }


def _date_iso(value: date | None) -> str | None:
    return value.isoformat() if value else None


def out_deadline(item: Items, since: datetime | None = None) -> date | None:
    """Date a laquelle un item sorti non revu compte comme utilise : OUT_DAYS jours apres sa sortie, ou sa
    peremption si elle tombe avant. None pour un item non consommable : il ne s'use pas, il reste sorti."""
    if not item.pack.item_type.consumable:
        return None
    deadline = timezone.localdate(since or item.last_seen) + timedelta(days=qrprotec_setting('OUT_DAYS'))
    peremption = item.pack.peremption
    return min(deadline, peremption) if peremption else deadline


def expire_out_items(now: datetime | None = None) -> list[str]:
    """Items sortis non revus dans le delai (ou arrives a peremption) : comptes comme utilises (ils etaient bons a la
    sortie), statut « disparu ». S'ils reapparaissent ensuite, l'utilisation est annulee comme apres une verif."""
    now = now or timezone.now()
    today = timezone.localdate(now)
    expired = []
    with transaction.atomic():
        for item in _items_queryset().select_for_update(of=('self',)).filter(status=ItemStatus.OUT).order_by('iid'):
            deadline = out_deadline(item)
            if deadline is not None and deadline <= today:
                expired.append(item)
        if not expired:
            return []
        moves = []
        for item in expired:
            moves.append(movements.movement(item, MovementKind.USED, now, item.last_seen_by))
            item.status = ItemStatus.MISSING
            item.missed_verifs = 1  # absence deja comptee : une verif du stock n'en ajoute pas une autre
        ItemMovement.objects.bulk_create(moves)
        save_items(expired, ['status', 'missed_verifs'])
        journal.record(OperationKind.ITEM_OUT_USED, '',
                       f"{journal.types_summary(expired)} : {journal.pl(len(expired), 'non revu', 'non revus')} après la sortie, "
                       f"{journal.pl(len(expired), 'compté utilisé', 'comptés utilisés')}",
                       at=now, count=len(expired), items=journal.item_ids(expired))
        notifications.check_stock_levels({item.pack.item_type_id for item in expired})
    return [item.iid for item in expired]


def mark_deleted(item: Items, identity: str, reason: str) -> None:
    now = timezone.now()
    ItemMovement.objects.create(item=item, item_type_id=item.pack.item_type_id, kind=MovementKind.DELETED, at=now,
                                by=identity[:64], from_lot_id=item.location_id)
    journal.record(OperationKind.ITEM_DELETE, identity, f'{item.pack.item_type.name} {item.iid} : {reason}',
                   lot=item.location, at=now, items=[item.iid], reason=reason)
    item.status = ItemStatus.DELETED
    item.deleted = now
    item.deleted_by = identity
    item.deleted_reason = reason[:128]
    item.location = None
    item.touch(identity, SeenWhile.DELETE, now)
    item.save()
    notifications.check_stock_levels([item.pack.item_type_id])


def split_targets(item_type: ItemType) -> list[tuple[ItemType, int]]:
    """Sous-types en lesquels un item de `item_type` peut etre decoupe, avec le nombre d'items obtenus : les autres
    sous-types du meme type a unites qui en remplissent une part entiere (sachet de 5 dosettes de 5 mL, fills 25 →
    5 dosettes, fills 5). Liste de (type, nombre), du plus petit conditionnement au plus gros."""
    if not item_type.group_id or item_type.fills < 2:
        return []
    targets = []
    for target in ItemType.objects.filter(group_id=item_type.group_id, archived=False, physical=True, unit='', is_group=False) \
            .exclude(type=item_type.type):
        if 0 < target.fills < item_type.fills and item_type.fills % target.fills == 0:
            targets.append((target, item_type.fills // target.fills))
    return sorted(targets, key=lambda pair: (pair[0].fills, pair[0].name))


def split_item(item: Items, target_type: ItemType, identity: str) -> list[Items]:
    """Decoupe un item en plusieurs items d'un sous-type plus petit du meme type a unites (ex : un sachet de 5
    serums phy en 5 dosettes etiquetees chacune) : meme peremption, meme place (lot ou stock). L'item decoupe est
    « remplace » (son etiquette est jetee, il ne revient jamais) ; les nouveaux items sont renvoyes, a etiqueter."""
    source_type = item.pack.item_type
    if item.status != ItemStatus.ACTIVE:
        raise ValueError(f"{item.iid} n'est pas présent ({item.get_status_display().lower()}) : rien à découper")
    if item.needs_replacement():
        raise ValueError(f"{item.iid} est à jeter (périmé, désactivé ou inutilisable) : pas de découpage")
    count = dict((target.type, number) for target, number in split_targets(source_type)).get(target_type.type)
    if not count:
        if not source_type.group_id:
            raise ValueError(f"{source_type.name} n'est le sous-type d'aucun type à unités : rien à découper")
        raise ValueError(f"{source_type.name} ({source_type.fills} {source_type.group.unit}) ne se découpe pas en "
                         f"{target_type.name} ({target_type.fills} {source_type.group.unit})")
    now = timezone.now()
    with transaction.atomic():
        created = ItemsPacks.objects.add_items(target_type, item.pack.peremption, count, identity[:64],
                                               location=item.location, context=SeenWhile.SPLIT)
        reason = f'Découpé en {count} × {target_type.name}'
        ItemMovement.objects.create(item=item, item_type_id=source_type.type, kind=MovementKind.DELETED, at=now,
                                    by=identity[:64], from_lot_id=item.location_id)
        item.status = ItemStatus.REPLACED
        item.deleted = now
        item.deleted_by = identity[:32]
        item.deleted_reason = reason[:128]
        lot = item.location
        item.location = None
        item.touch(identity[:64], SeenWhile.SPLIT, now)
        item.save()
        journal.record(OperationKind.ITEM_SPLIT, identity, f'{source_type.name} {item.iid} : {reason[0].lower()}{reason[1:]}',
                       lot=lot, at=now, items=[item.iid] + [new.iid for new in created],
                       source=item.iid, type=target_type.type, count=count)
    notifications.check_stock_levels([source_type.type, target_type.type])
    return created


def set_disabled(items: list[Items], identity: str, disabled: bool, reason: str = '') -> list[Items]:
    """Desactive (rappel produit, non-conformite) ou reactive des items. Desactive, un item est invalide comme un
    perime : il ne compte plus dans son lot et doit etre remplace (le remplacant le sort du lot a la verif)."""
    reason = str(reason or '').strip()[:128]
    if disabled and not reason:
        raise ValueError('Une raison est obligatoire pour désactiver un item')
    items = [item for item in items if item.disabled != bool(disabled)]
    if not items:
        return []
    now = timezone.now()
    with transaction.atomic():
        for item in items:
            item.disabled = bool(disabled)
            item.disabled_reason = reason if disabled else ''
            item.disabled_at = now if disabled else None
            item.disabled_by = identity[:64] if disabled else ''
            item.save(update_fields=['disabled', 'disabled_reason', 'disabled_at', 'disabled_by'])
        first = items[0]
        what = first.pack.item_type.name + (f' ({len(items)} items)' if len(items) > 1 else f' {first.iid}')
        if disabled:
            journal.record(OperationKind.ITEM_DISABLE, identity, f'{what} : {reason}', at=now,
                           items=[item.iid for item in items], reason=reason)
        else:
            journal.record(OperationKind.ITEM_ENABLE, identity, what, at=now, items=[item.iid for item in items])
    notifications.check_stock_levels(sorted({item.pack.item_type_id for item in items}))
    return items


def maintain_item(item: Items, identity: str, kind: str = 'revision', tasks: list[str] | None = None,
                  next_due: date | None = None, note: str = '') -> Items:
    """Revision ou desinfection d'un item (materiel non consommable, MAINTENANCE) : toutes ses taches cochees. La
    prochaine echeance est `next_due` (date saisie) ou, par defaut, aujourd'hui + la periodicite du type."""
    fields = MAINTENANCE.get(kind)
    if fields is None:
        raise ValueError(f'Entretien inconnu : {kind}')
    item_type = item.pack.item_type
    if not item_type.has_maintenance(kind):
        raise ValueError(f"Ce type d'item n'a pas de {fields['noun']}")
    if item.status in (ItemStatus.DELETED, ItemStatus.REPLACED):
        raise ValueError(f"Item supprimé : pas de {fields['noun']}")
    expected = list(getattr(item_type, fields['tasks']) or [])
    done = [task for task in expected if task in (tasks or [])]
    if len(done) != len(expected):
        raise ValueError(f"Cochez toutes les tâches de la {fields['noun']}")
    now = timezone.now()
    today = timezone.localdate(now)
    due = next_due or add_months(today, getattr(item_type, fields['months']))
    if due <= today:
        raise ValueError(f"La prochaine {fields['noun']} doit être après aujourd'hui")
    note = str(note or '').strip()[:256]
    with transaction.atomic():
        ItemRevision.objects.create(item=item, kind=kind, at=now, by=identity[:64], tasks=done, next_due=due, note=note)
        setattr(item, fields['due'], due)
        setattr(item, fields['at'], now)
        setattr(item, fields['by'], identity[:64])
        item.save(update_fields=[fields['due'], fields['at'], fields['by']])
        journal.record(OperationKind.REVISION if kind == 'revision' else OperationKind.DISINFECTION, identity,
                       f'{item_type.name} {item.iid} : prochaine {fields["noun"]} le {due.strftime("%d/%m/%Y")}'
                       + (f' ({note})' if note else ''), at=now, items=[item.iid], next_due=due.isoformat())
    return item


def revise_item(item: Items, identity: str, tasks: list[str] | None = None, next_due: date | None = None,
                note: str = '') -> Items:
    return maintain_item(item, identity, 'revision', tasks, next_due, note)


def schedule_maintenance(item: Items, identity: str, kind: str, next_due: date | None = None,
                         last_done: date | None = None, note: str = '') -> Items:
    """Date de revision ou de desinfection saisie a la main par le TECH (gestion/admin), sans entretien fait dans le
    logiciel : materiel deja revise ailleurs, cycle a recaler. `last_done` : date de la derniere faite (passee) ;
    `next_due` : prochaine echeance (par defaut last_done + la periodicite du type). Au moins l'une des deux. La
    prochaine peut etre passee (retard constate)."""
    fields = MAINTENANCE.get(kind)
    if fields is None:
        raise ValueError(f'Entretien inconnu : {kind}')
    item_type = item.pack.item_type
    if not item_type.has_maintenance(kind):
        raise ValueError(f"Ce type d'item n'a pas de {fields['noun']}")
    if item.status in (ItemStatus.DELETED, ItemStatus.REPLACED):
        raise ValueError(f"Item supprimé : pas de {fields['noun']}")
    now = timezone.now()
    today = timezone.localdate(now)
    if last_done is not None and last_done > today:
        raise ValueError(f"La dernière {fields['noun']} ne peut pas être dans le futur")
    if next_due is None:
        if last_done is None:
            raise ValueError(f"Date de la dernière ou de la prochaine {fields['noun']} attendue")
        next_due = add_months(last_done, getattr(item_type, fields['months']))
    if last_done is not None and next_due <= last_done:
        raise ValueError(f"La prochaine {fields['noun']} doit être après la dernière")
    note = str(note or '').strip()[:256]
    with transaction.atomic():
        update = [fields['due']]
        setattr(item, fields['due'], next_due)
        if last_done is not None:
            # debut du cycle : la derniere faite, a midi (date seule saisie)
            done_at = timezone.make_aware(datetime.combine(last_done, datetime.min.time()).replace(hour=12))
            setattr(item, fields['at'], done_at)
            setattr(item, fields['by'], identity[:64])
            update += [fields['at'], fields['by']]
            ItemRevision.objects.create(item=item, kind=kind, at=done_at, by=identity[:64], tasks=[], next_due=next_due,
                                        note=note or 'date saisie à la main', manual=True)
        item.save(update_fields=update)
        summary = f'{item_type.name} {item.iid} : prochaine {fields["noun"]} le {next_due.strftime("%d/%m/%Y")}'
        if last_done is not None:
            summary += f', dernière le {last_done.strftime("%d/%m/%Y")}'
        journal.record(OperationKind.REVISION if kind == 'revision' else OperationKind.DISINFECTION, identity,
                       summary + ' (date saisie à la main)' + (f' ({note})' if note else ''), at=now,
                       items=[item.iid], next_due=next_due.isoformat(), manual=True)
    return item


def maintenance_due(today: date | None = None, days: int = 30, kinds: Collection[str] | None = None
                   ) -> list[tuple[str, Items, date]]:
    """Revisions et desinfections en retard ou dans les `days` jours : liste de (kind, item, date), la plus proche
    d'abord. Items actifs, sortis ou hors lot (pas supprimes)."""
    today = today or timezone.localdate()
    rows = []
    for kind, fields in MAINTENANCE.items():
        if kinds and kind not in kinds:
            continue
        items = (Items.objects.select_related('pack__item_type', 'location')
                 .filter(status__in=(ItemStatus.ACTIVE, ItemStatus.OUT, ItemStatus.LOOSE),
                         **{f'{fields["due"]}__isnull': False, f'{fields["due"]}__lte': today + timedelta(days=days),
                            f'pack__item_type__{fields["months"]}__gt': 0}, pack__item_type__consumable=False))
        rows += [(kind, item, getattr(item, fields['due'])) for item in items]
    rows.sort(key=lambda row: (row[2], row[1].iid, row[0]))
    return rows


def maintain_lot(lot: Lots, kind: str, identity: str, months: int | None = None, done: bool = False,
                 next_due: date | None = None, last_done: date | None = None, note: str = '') -> Lots:
    """Revision ou desinfection du lot lui-meme (cellule du VPS...), `kind` une cle de MAINTENANCE, roles gestion et
    admin :
    - months : periodicite (0 : plus de suivi ; active sans date : aujourd'hui + months) ;
    - done : faite maintenant, prochaine = next_due (apres aujourd'hui) ou aujourd'hui + months ;
    - sinon last_done et/ou next_due : dates saisies a la main (cycle recale, la prochaine peut etre passee)."""
    if kind not in MAINTENANCE:
        raise ValueError(f'Entretien inconnu : {kind}')
    fields = MAINTENANCE[kind]
    noun = fields['noun']
    months_field, due_field, at_field, by_field = fields['months'], fields['due'], fields['at'], fields['by']
    now = timezone.now()
    today = timezone.localdate(now)
    note = str(note or '').strip()[:256]
    with transaction.atomic():
        if months is not None:
            setattr(lot, months_field, months)
            if not months:
                setattr(lot, due_field, None)
            elif getattr(lot, due_field) is None:
                setattr(lot, due_field, add_months(today, months))
            lot.save(update_fields=[months_field, due_field])
            journal.record(OperationKind.LOT, identity, f'{lot.name} : {noun} '
                           + (f'tous les {months} mois' if months else 'retirée'), lot=lot, months=months,
                           maintenance=kind)
            if not done and next_due is None and last_done is None:
                return lot
        cycle = getattr(lot, months_field)
        if not cycle:
            raise ValueError(f"Ce lot n'a pas de {noun} : réglez sa périodicité d'abord")
        if done:
            due = next_due or add_months(today, cycle)
            if due <= today:
                raise ValueError(f"La prochaine {noun} doit être après aujourd'hui")
            setattr(lot, at_field, now)
            setattr(lot, by_field, identity[:64])
            setattr(lot, due_field, due)
            summary = f'{lot.name} : {noun} faite, prochaine le {due.strftime("%d/%m/%Y")}'
        else:
            if last_done is not None and last_done > today:
                raise ValueError(f'La dernière {noun} ne peut pas être dans le futur')
            if next_due is None:
                if last_done is None:
                    raise ValueError(f'Date de la dernière ou de la prochaine {noun} attendue')
                next_due = add_months(last_done, cycle)
            if last_done is not None and next_due <= last_done:
                raise ValueError(f'La prochaine {noun} doit être après la dernière')
            if last_done is not None:
                setattr(lot, at_field,
                        timezone.make_aware(datetime.combine(last_done, datetime.min.time()).replace(hour=12)))
                setattr(lot, by_field, identity[:64])
            setattr(lot, due_field, next_due)
            summary = (f'{lot.name} : prochaine {noun} le {next_due.strftime("%d/%m/%Y")}'
                       + (f', dernière le {last_done.strftime("%d/%m/%Y")}' if last_done else '')
                       + ' (date saisie à la main)')
        lot.save(update_fields=[at_field, by_field, due_field])
        operation = OperationKind.REVISION if kind == 'revision' else OperationKind.DISINFECTION
        journal.record(operation, identity, summary + (f' ({note})' if note else ''), at=now, lot=lot,
                       next_due=getattr(lot, due_field).isoformat(), manual=not done)
        # desinfecter un lot desinfecte aussi ses sous-lots (la cellule et ses armoires) : ceux qui ont leur propre
        # desinfection repartent de cette date, chacun avec sa periodicite. Pas la revision : un sous-lot se revise
        # a part (Hippolyte, 2026-12-03).
        if kind == 'disinfection' and (done or last_done is not None):
            _disinfect_sub_lots(lot, identity, now if done else getattr(lot, at_field), manual=not done, note=note)
    return lot


def _disinfect_sub_lots(lot: Lots, identity: str, at: datetime, manual: bool, note: str) -> None:
    """Desinfection d'un lot faite (ou date de la derniere saisie) : meme date pour ses sous-lots actifs suivis."""
    day = timezone.localdate(at)
    for sub in lot.descendants(include_self=False):
        if not sub.disinfection_months or (sub.disinfected_at is not None and sub.disinfected_at > at):
            continue  # pas suivi, ou desinfecte a part depuis : sa date ne recule pas
        due = add_months(day, sub.disinfection_months)
        sub.disinfected_at, sub.disinfected_by, sub.disinfection_due = at, identity[:64], due
        sub.save(update_fields=['disinfected_at', 'disinfected_by', 'disinfection_due'])
        summary = (f'{sub.name} : désinfection faite avec {lot.name}, prochaine le {due.strftime("%d/%m/%Y")}'
                   + (' (date saisie à la main)' if manual else ''))
        journal.record(OperationKind.DISINFECTION, identity, summary + (f' ({note})' if note else ''), lot=sub,
                       next_due=due.isoformat(), manual=manual, with_lot=lot.id)


def disinfect_lot(lot: Lots, identity: str, months: int | None = None, done: bool = False, next_due: date | None = None,
                  last_done: date | None = None, note: str = '') -> Lots:
    """Desinfection du lot lui-meme : maintain_lot(lot, 'disinfection', ...)."""
    return maintain_lot(lot, 'disinfection', identity, months, done, next_due, last_done, note)


def lots_maintenance_due(today: date | None = None, days: int = 30, kinds: Collection[str] | None = None
                         ) -> list[tuple[str, Lots, date]]:
    """Revisions et desinfections de lots actifs en retard ou dans les `days` jours : (kind, lot, date), la plus
    proche d'abord."""
    today = today or timezone.localdate()
    rows: list[tuple[str, Lots, date]] = []
    for kind, fields in MAINTENANCE.items():
        if kinds and kind not in kinds:
            continue
        lots = Lots.objects.filter(active=True, **{f'{fields["months"]}__gt': 0, f'{fields["due"]}__isnull': False,
                                                  f'{fields["due"]}__lte': today + timedelta(days=days)})
        rows += [(kind, lot, getattr(lot, fields['due'])) for lot in lots]
    rows.sort(key=lambda row: (row[2], row[1].name, row[0]))
    return rows


def lots_disinfection_due(today: date | None = None, days: int = 30) -> list[Lots]:
    """Lots actifs dont la desinfection est en retard ou dans les `days` jours, la plus proche d'abord."""
    return [lot for _, lot, _ in lots_maintenance_due(today, days, kinds=('disinfection',))]


def maintenance_overview(today: date | None = None) -> tuple[list[Items], list[Lots]]:
    """Onglet Materiel de l'Inventaire (poste) : tout le materiel non consommable ou suivi (revision, desinfection),
    pas supprime, la prochaine echeance d'abord (sans echeance a la fin), et les lots suivis eux-memes (revision,
    desinfection), meme ordre."""
    today = today or timezone.localdate()
    tracked = Q(pack__item_type__revision_months__gt=0) | Q(pack__item_type__disinfection_months__gt=0)
    items = list(Items.objects.select_related('pack__item_type', 'location__lot_type')
                 .filter(tracked | Q(pack__item_type__consumable=False))
                 .exclude(status__in=(ItemStatus.DELETED, ItemStatus.REPLACED)))
    far = date.max
    def next_date(item: Items) -> date:
        dates = [getattr(item, MAINTENANCE[kind]['due']) for kind in MAINTENANCE
                 if item.pack.item_type.has_maintenance(kind) and getattr(item, MAINTENANCE[kind]['due'])]
        return min(dates, default=far)
    items.sort(key=lambda item: (next_date(item), item.pack.item_type.name, item.iid))
    lots = list(Lots.objects.select_related('lot_type')
                .filter(Q(revision_months__gt=0) | Q(disinfection_months__gt=0), active=True))
    def lot_next(lot: Lots) -> date:
        dates = [getattr(lot, fields['due']) for fields in MAINTENANCE.values()
                 if getattr(lot, fields['months']) and getattr(lot, fields['due'])]
        return min(dates, default=far)
    lots.sort(key=lambda lot: (lot_next(lot), lot.name))
    return items, lots


def revisions_due(today: date | None = None, days: int = 30) -> list[Items]:
    """Items actifs a reviser en retard ou dans les `days` jours, prochaine revision d'abord."""
    return [item for _, item, _ in maintenance_due(today, days, kinds=('revision',))]


def restore(item: Items, identity: str) -> None:
    now = timezone.now()
    movements.found_again([item.iid], now, identity)
    ItemMovement.objects.create(item=item, item_type_id=item.pack.item_type_id, kind=MovementKind.RESTORED, at=now,
                                by=identity[:64], to_lot_id=item.location_id)
    journal.record(OperationKind.ITEM_RESTORE, identity, f'{item.pack.item_type.name} {item.iid}', lot=item.location,
                   at=now, items=[item.iid])
    item.status = ItemStatus.ACTIVE
    item.deleted = None
    item.deleted_by = ''
    item.deleted_reason = ''
    item.missed_verifs = 0
    item.touch(identity, SeenWhile.RESTORE)
    item.save()
    notifications.check_stock_levels([item.pack.item_type_id])


def stock_status(soon_days: int = 30) -> list[dict[str, Any]]:
    """Etat des stocks par type d'item (une ligne par ItemType)."""
    today = timezone.localdate()
    soon = today + timedelta(days=soon_days)
    items = 'itemspacks__items'
    active = Q(**{f'{items}__status': ItemStatus.ACTIVE})
    # un item desactive (rappel produit, non-conformite) compte avec les perimes
    disabled = Q(**{f'{items}__disabled': True})
    for fields in MAINTENANCE.values():  # revision ou desinfection en retard bloquante
        disabled |= Q(**{f'{items}__{fields["due"]}__lt': today, f'{fields["months"]}__gt': 0, 'consumable': False,
                         fields['usable']: False})
    fresh = (Q(itemspacks__peremption__isnull=True) | Q(itemspacks__peremption__gte=today)) & ~disabled
    expired = Q(itemspacks__peremption__lt=today) | disabled
    # les rangements du stock (armoires, tiroirs) comptent dans le stock, pas dans les lots
    in_stock = in_stock_q(f'{items}__')
    in_lot = Q(**{f'{items}__location__isnull': False, f'{items}__location__lot_type__storage': False})
    soon_filter = Q(itemspacks__peremption__gte=today) & Q(itemspacks__peremption__lte=soon)
    queryset = ItemType.objects.filter(archived=False, physical=True).order_by('name').annotate(
        stock_fresh=Count(items, filter=active & fresh & in_stock),
        stock_expired=Count(items, filter=active & expired & in_stock),
        lots_fresh=Count(items, filter=active & fresh & in_lot),
        lots_expired=Count(items, filter=active & expired & in_lot),
        expiring_soon=Count(items, filter=active & soon_filter),
        # parts du stock / des lots non perimes qui periment bientot (tri « bientot vide »)
        stock_expiring_soon=Count(items, filter=active & fresh & soon_filter & in_stock),
        lots_expiring_soon=Count(items, filter=active & fresh & soon_filter & in_lot),
        missing=Count(items, filter=Q(**{f'{items}__status': ItemStatus.MISSING})),
        out=Count(items, filter=Q(**{f'{items}__status': ItemStatus.OUT})),
        loose=Count(items, filter=Q(**{f'{items}__status': ItemStatus.LOOSE})),
    )
    rows = [
        {
            'type': row.type,
            'name': row.name,
            'min_quantity': row.min_quantity,
            'perissable': row.perissable,
            'stock_fresh': row.stock_fresh,
            'stock_expired': row.stock_expired,
            'lots_fresh': row.lots_fresh,
            'lots_expired': row.lots_expired,
            'expiring_soon': row.expiring_soon,
            'stock_expiring_soon': row.stock_expiring_soon,
            'lots_expiring_soon': row.lots_expiring_soon,
            'missing': row.missing,
            'out': row.out,
            'loose': row.loose,
            # attentes en quantite : un type a unites compte en unites ce que ses sous-types remplissent
            'is_group': row.is_unit_group,
            'unit': row.unit,
            'group': row.group_id or '',
            'fills': row.fills,
            'default_subtype': row.default_subtype_id or '',
        }
        for row in queryset
    ]
    rows += counted_stock_rows()
    rows.sort(key=lambda row: row['name'].lower())
    return with_unit_totals(rows)


def counted_stock_rows() -> list[dict[str, Any]]:
    """Lignes de l'etat des stocks des items comptes (counted.py) : stock estime (dernier compte + receptions -
    reassorts), et ce que les lots en contiennent a leur dernier compte (sinon ce qu'ils attendent)."""
    types = list(ItemType.objects.filter(archived=False, counted=True).order_by('name'))
    if not types:
        return []
    estimates = counted.stock_estimates([item_type.type for item_type in types])
    in_lots: defaultdict[str, int] = defaultdict(int)
    lots = list(Lots.objects.select_related('lot_type').filter(active=True, lot_type__storage=False))
    preload = LotPreload(lots)
    for lot in lots:
        for requirement in lot_requirements(lot, preload):
            if requirement.item_type.counted:
                last = (lot.counts or {}).get(requirement.item_type_id)
                in_lots[requirement.item_type_id] += requirement.quantity if last is None else last
    rows = []
    for item_type in types:
        estimate = estimates.get(item_type.type)
        rows.append({
            'type': item_type.type, 'name': item_type.name, 'min_quantity': item_type.min_quantity,
            'perissable': False, 'stock_fresh': estimate or 0, 'stock_expired': 0,
            'lots_fresh': in_lots[item_type.type], 'lots_expired': 0, 'expiring_soon': 0, 'stock_expiring_soon': 0,
            'lots_expiring_soon': 0, 'missing': 0, 'out': 0, 'loose': 0, 'is_group': False, 'unit': '', 'group': '',
            'fills': 1, 'default_subtype': '',
            # item compte : stock estime entre deux comptes a la main (None : jamais compte)
            'counted': True, 'stock_estimate': estimate,
            'stock_counted_at': item_type.stock_counted_at, 'stock_counted_by': item_type.stock_counted_by,
        })
    return rows


STOCK_COUNTS = ('stock_fresh', 'stock_expired', 'lots_fresh', 'lots_expired', 'expiring_soon', 'stock_expiring_soon',
                'lots_expiring_soon', 'missing', 'out', 'loose')


def with_unit_totals(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Lignes de l'etat des stocks : celle d'un type a unites (« Sérum phy », mL) additionne les unites de ses
    sous-types (2 sachets de 25 mL + 1 flacon de 50 mL : 100 mL) ; son minimum est en unites, celui de chaque
    sous-type en items."""
    by_type = {row['type']: row for row in rows}
    for row in rows:
        group = by_type.get(row['group'])
        if group is None or not group['is_group']:
            continue
        for key in STOCK_COUNTS:
            group[key] += row[key] * max(1, row['fills'])
    return rows
