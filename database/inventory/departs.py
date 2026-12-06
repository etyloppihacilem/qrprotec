# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          departs.py
#       -\-    _|__
#        |\___/  . \        Created on 03 Dec. 2026 at 11:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Departs en poste de secours (remplacent les listes de materiel, Hippolyte 2026-12-03).

Un depart avance par etapes, les memes pour tous ceux qui y participent (a plusieurs, en direct) :

1. Materiel : on scanne les lots et le materiel qu'on prend. Un lot « pris sans scanner » (LotType.depart_no_scan,
   ex : le VPS) s'ajoute a la main ; ses sous-lots partent avec lui. Le materiel non consommable (T7, tablettes)
   s'ajoute a la main, sans scan ; un consommable se scanne (il sort du stock au depart).
2. Vérifs : les lots pris qui ne sont pas verts (verif_targets), chacun avec sa vérif ;
3. Reassort avant de partir : celui de la fin de chaque vérif (ecran de reassort de la vérif incomplete).
4. On part (leave) : les lots sont « En poste », les consommables sortent du stock. Un lot pas verifie peut partir
   quand meme (on le deconseille), avec une trace (DepartLot.unverified).
5. En poste : chacun note le reassort de ses lots (restock_notes).
6. Retour (back puis close) : reassort, rangement, consommables rescannes (remis dans leur rangement) ; la cloture
   passe les lots en vérif recommandee (comme le retour des listes), les consommables pas rentres sont utilises.

Un depart parti et pas clos depuis LATE_HOURS previent le TECH (une seule notification), sans jamais se clore tout
seul (rares departs de plusieurs jours).

Depart urgent (chefs, gestion, admins ; a cocher seulement pour un declenchement en urgence) : les lots orange
partent sans vérif ; les rouges (scelle ouvert, perimes, signales, reassort pas fini) ont tout de suite leur liste
de courses (urgent_shopping) et gardent leur vérif.

Depart prevu (chefs, gestion, admins) : date, secouristes associes, materiel prevu par type (DepartPlan) ; un de
ses secouristes le commence le jour venu.

« Au départ » (DepartShow) : lots et types mis en avant (boutons), normaux (recherche) ou masques ; certains sont
toujours masques (rangements du stock, places fixes, sacs ranges dans leur lot, types a unites, items sans etiquette).
"""

from __future__ import annotations

import logging
import threading
import time
from collections import Counter
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db import transaction
from django.db.models import Count
from django.utils import timezone

from . import journal, movements, notifications, restock_notes, services
from .idendity import SOURCE_VERIFIED, _fold, format_identity_verified, identity_name
from .models import (
    Depart, DepartItem, DepartLot, DepartPlan, DepartShow, DepartStage, ItemMovement, Items, ItemStatus, ItemType, Lots,
    LotType, MovementKind, OperationKind, Role, Secouristes, SeenWhile, ServerSettings,
)
from .serializers import _date, _lot_core, REPLACE_CASES

if TYPE_CHECKING:
    from collections.abc import Iterable
    from datetime import date, datetime

logger = logging.getLogger(__name__)

LEAD_ROLES = (Role.CHEF, Role.GESTION, Role.ADMIN)  # prevoient des departs, departs urgents
ACTIVE = (DepartStage.PLANNED, DepartStage.PREP, DepartStage.OUT, DepartStage.BACK)
TAKING = (DepartStage.PREP, DepartStage.OUT, DepartStage.BACK)  # le depart tient ses lots
GONE = (DepartStage.OUT, DepartStage.BACK)                       # lots « En poste »
MAX_LOTS = 50
MAX_ITEMS = 300
MAX_PLANS = 30
MAX_QUANTITY = 999
MAX_MEMBERS = 100
LATE_HOURS = 24
FREQUENCY_DAYS = 90   # mise en avant : les plus pris d'abord, sur cette periode
CLOSED_DAYS = 3       # departs clos encore montres (replies) sur l'ecran des departs
LATE_EVERY = 600      # verification des departs en retard (secondes)

# etats d'un lot qu'une vérif remet au vert ; jamais verifie ou incomplet seulement pour un lot sans sous-lot (un
# sac) : un VPS jamais verifie a son niveau ne cache pas les sacs a verifier
VERIF_STATES = {'required', 'recommended', 'opened', 'list_back', 'used', 'seal_opened', 'restock'}
LEAF_VERIF_STATES = {'never', 'incomplete'}
STEP_LABELS = {
    0: 'Prévu',
    1: 'Matériel à prendre',
    2: 'Vérifs avant de partir',
    3: 'Réassort avant de partir',
    4: 'Prêt à partir',
    5: 'En poste',
    6: 'Retour : réassort et rangement',
    7: 'Clos',
}


class NeedsConfirmation(ValueError):
    """Depart demande alors que des lots ne sont pas verifies ou que du materiel prevu n'est pas pris : le front
    montre les listes et ne repart qu'avec « Partir quand même » (force)."""

    def __init__(self, message: str, lots: list[dict[str, Any]], missing: list[dict[str, Any]] | None = None
                 ) -> None:
        super().__init__(message)
        self.lots = lots
        self.missing = missing or []


# -- droits et identites -----------------------------------------------------------------------------------------------

def identity_of(user: Secouristes) -> str:
    return f'{SOURCE_VERIFIED}:{user.matricule}'


def can_plan(user: Secouristes) -> bool:
    """Prevoir un depart a l'avance (date, secouristes, materiel prevu) et cocher « Départ urgent »."""
    return user.role in LEAD_ROLES


def _require_plan(user: Secouristes, what: str) -> None:
    if not can_plan(user):
        raise PermissionError(f'Seuls les chefs, la gestion et les admins {what}')


def is_member(depart: Depart, user: Secouristes) -> bool:
    return any(member.matricule == user.matricule for member in depart.members.all())


def search_users(user: Secouristes, query: str, limit: int = 10) -> list[dict[str, str]]:
    """Secouristes actifs dont un prenom commence par la recherche (sans casse ni accents), pour les associer a un
    depart prevu. Noms courts sur le web (identity_name dans le contexte anonymise), jamais de recherche par nom."""
    _require_plan(user, 'associent des secouristes à un départ')
    words = _fold(str(query or '')).split()
    if not words:
        return []
    rows = []
    for matricule, prenom in Secouristes.objects.filter(active=True).values_list('matricule', 'prenom'):
        parts = _fold(prenom).replace('-', ' ').split()
        if all(any(part.startswith(word) for part in parts) for word in words):
            rows.append(matricule)
    users = [{'matricule': matricule, 'name': identity_name(format_identity_verified(matricule))} for matricule in rows]
    users.sort(key=lambda row: _fold(row['name']))
    return users[:limit]


# -- direct ------------------------------------------------------------------------------------------------------------

def broadcast(ids: Iterable[str]) -> None:
    """Departs modifies : signales apres l'ecriture en base a tous les ecrans connectes (/ws/restock), qui relisent
    les departs ({"type": "departs", "ids": [...]})."""
    rows = sorted(set(ids))
    if rows:
        transaction.on_commit(lambda: restock_notes.hub.send({'type': 'departs', 'ids': rows}))


def _touch(depart: Depart, now: datetime | None = None) -> None:
    depart.updated = now or timezone.now()
    Depart.objects.filter(id=depart.id).update(updated=depart.updated)
    broadcast([depart.id])


# -- lots ------------------------------------------------------------------------------------------------------------

def lot_unit(lot: Lots) -> Lots:
    """Le lot de referentiel sans etiquette (B+) qui contient ce sac, ou le lot lui-meme."""
    unit = lot
    while unit.parent_id and services.virtual_lot(unit.parent):
        unit = unit.parent
    return unit


def lot_parts(lot: Lots) -> list[Lots]:
    """Ce qu'on scanne pour un lot : le lot lui-meme, ou, pour un lot de referentiel sans etiquette (B+), ses sacs."""
    if not services.virtual_lot(lot):
        return [lot]
    parts = []
    for child in lot.children.select_related('lot_type', 'parent__lot_type').filter(active=True).order_by('name'):
        if not services.optional_lot(child):
            parts += lot_parts(child)
    return parts or [lot]


def _taken_ids() -> dict[str, Depart]:
    """{id de lot: depart} des lots tenus par un depart en preparation, parti ou au retour (sans leurs sous-lots)."""
    rows = DepartLot.objects.select_related('depart').filter(depart__stage__in=TAKING)
    return {row.lot_id: row.depart for row in rows}


def taken_by(lot: Lots, exclude: Depart | None = None, taken: dict[str, Depart] | None = None) -> Depart | None:
    """Depart (en preparation, parti ou au retour) qui tient ce lot ou un lot au-dessus de lui, hors `exclude`."""
    taken = _taken_ids() if taken is None else taken
    for row in [lot, *lot.ancestors()]:
        depart = taken.get(row.id)
        if depart is not None and (exclude is None or depart.id != exclude.id):
            return depart
    return None


def lot_show(lot: Lots) -> str:
    """« Au départ » d'un lot : masque d'office (rangement du stock, place fixe dans son lot, sac range dans son lot,
    lot inactif), sinon son reglage, sinon celui de son type."""
    if not lot.active or lot.lot_type.storage or lot.lot_type.archived:
        return DepartShow.HIDDEN
    if services.fixed_place(lot):
        return DepartShow.HIDDEN
    if lot.parent_id and lot.lot_type.part_of_id and not lot.spare and not services.virtual_lot(lot.parent):
        return DepartShow.HIDDEN
    return lot.depart_show or lot.lot_type.depart_show


def type_show(item_type: ItemType) -> str:
    """« Au départ » d'un type d'item : masque d'office (archive, type a unites, item sans etiquette ou compte, masque des
    recherches du web), sinon son reglage."""
    if (item_type.archived or item_type.is_unit_group or not item_type.physical or item_type.counted
            or item_type.web_search_hidden):
        return DepartShow.HIDDEN
    return item_type.depart_show


def lot_type_show(lot_type: LotType) -> str:
    if lot_type.archived or lot_type.storage or (lot_type.part_of_id and not lot_type.referentiel):
        return DepartShow.HIDDEN
    return lot_type.depart_show


def _states(root: Lots, today: date) -> tuple[list[Lots], dict[str, dict[str, Any]]]:
    tree = root.descendants()
    by_parent: dict[str | None, list[Lots]] = {}
    for lot in tree:
        by_parent.setdefault(lot.parent_id, []).append(lot)
    for lot in tree:
        lot.children_in_order = by_parent.get(lot.id, [])
    cores = {lot.id: _lot_core(lot, today) for lot in tree}
    return tree, cores


def _verif_skipped(lot: Lots) -> bool:
    return services.virtual_lot(lot) or services.hidden_in_verif(lot)


def _targets(lot: Lots, cores: dict[str, dict[str, Any]], urgent: bool, full_since: datetime | None) -> list[Lots]:
    """Lots a verifier avant de partir avec `lot` : lui-meme s'il en a besoin (une seule vérif complete, sous-lots
    compris), sinon ceux de ses sous-lots qui en ont besoin. Jamais un lot scelle ni son contenu (son scelle intact
    suffit). Urgent : seulement les rouges. `full_since` : reglage « vérif complète à chaque départ », une vérif
    complete depuis cette date (l'ajout au depart) est demandee a chaque lot non scelle."""
    if not lot.active or lot.is_sealed or lot.lot_type.storage:
        return []
    state = cores[lot.id]['state']
    code = state['code']
    needs = code in VERIF_STATES or (code in LEAF_VERIF_STATES and not lot.children_in_order)
    if full_since is not None and not _verif_skipped(lot) and not (lot.last_verif and lot.last_verif >= full_since
                                                                   and cores[lot.id]['complete']):
        needs = True
    if urgent and state['kind'] != 'bad':
        needs = False
    if not _verif_skipped(lot) and needs:
        return [lot]
    targets = []
    for child in lot.children_in_order:
        targets += _targets(child, cores, urgent, full_since)
    return targets


def _worst(tree: list[Lots], cores: dict[str, dict[str, Any]]) -> dict[str, str]:
    rank = {'ok': 0, 'warn': 1, 'bad': 2}
    worst = cores[tree[0].id]['state']
    for lot in tree:
        state = cores[lot.id]['state']
        if rank[state['kind']] > rank[worst['kind']]:
            worst = state
    return worst


def _clean_quantity(value: Any) -> int:
    try:
        quantity = int(value)
    except (TypeError, ValueError):
        raise ValueError('Quantité invalide')
    if not 0 <= quantity <= MAX_QUANTITY:
        raise ValueError(f'Quantité entre 0 et {MAX_QUANTITY}')
    return quantity


def _require_stage(depart: Depart, *stages: str, what: str = '') -> None:
    if depart.stage in stages:
        return
    if depart.stage == DepartStage.PLANNED:
        raise ValueError('Départ prévu : commencez-le d\'abord' + (f' pour {what}' if what else ''))
    if depart.stage == DepartStage.CLOSED:
        raise ValueError('Ce départ est clos')
    if depart.stage in GONE and DepartStage.PREP in stages:
        raise ValueError('Ce départ est déjà parti : on ne change plus ce qu\'il emporte')
    raise ValueError('Pas possible à cette étape du départ')


def _locked(depart: Depart) -> Depart:
    return Depart.objects.select_for_update().get(id=depart.id)


# -- creation et modification --------------------------------------------------------------------------------------

def _default_name(day: date | None = None) -> str:
    return f"Départ du {(day or timezone.localdate()).strftime('%d/%m')}"


def _parse_date(value: Any) -> date | None:
    if value in (None, ''):
        return None
    try:
        from datetime import date as date_type
        return date_type.fromisoformat(str(value)[:10])
    except ValueError:
        raise ValueError('Date invalide')


def _set_plans(depart: Depart, plans: list[dict[str, Any]]) -> None:
    """Materiel prevu : [{"lot_type": code, "quantity"} | {"type": code d'item, "quantity"}], dans l'ordre."""
    if not isinstance(plans, list):
        raise ValueError('Matériel prévu invalide')
    if len(plans) > MAX_PLANS:
        raise ValueError(f'Au plus {MAX_PLANS} lignes de matériel prévu')
    rows = []
    seen: set[tuple[str, str]] = set()
    for position, plan in enumerate(plans):
        if not isinstance(plan, dict):
            raise ValueError('Matériel prévu invalide')
        quantity = _clean_quantity(plan.get('quantity', 1))
        if quantity < 1:
            continue
        if plan.get('lot_type'):
            lot_type = LotType.objects.filter(type=str(plan['lot_type'])).first()
            if lot_type is None or lot_type.archived or lot_type.storage:
                raise ValueError(f"Type de lot inconnu : {plan['lot_type']}")
            key = ('lot', lot_type.type)
            row = DepartPlan(depart=depart, position=position, lot_type=lot_type, quantity=quantity)
        elif plan.get('type'):
            item_type = ItemType.objects.filter(type=str(plan['type'])).first()
            if item_type is None or item_type.archived:
                raise ValueError(f"Type d'item inconnu : {plan['type']}")
            key = ('item', item_type.type)
            row = DepartPlan(depart=depart, position=position, item_type=item_type, quantity=quantity)
        else:
            raise ValueError('Matériel prévu invalide')
        if key in seen:
            continue
        seen.add(key)
        rows.append(row)
    depart.plans.all().delete()
    DepartPlan.objects.bulk_create(rows)


def _set_members(depart: Depart, add: Iterable[Any] = (), remove: Iterable[Any] = ()) -> None:
    add_ids = [str(matricule) for matricule in (add or [])]
    found = list(Secouristes.objects.filter(matricule__in=add_ids, active=True))
    if len(found) != len(set(add_ids)):
        raise ValueError('Utilisateur inconnu ou inactif')
    if depart.members.count() + len(found) > MAX_MEMBERS:
        raise ValueError(f'Au plus {MAX_MEMBERS} secouristes par départ')
    depart.members.add(*found)
    depart.members.remove(*Secouristes.objects.filter(matricule__in=[str(m) for m in (remove or [])]))


def create(user: Secouristes, data: dict[str, Any]) -> Depart:
    """« Créer un départ » (tout connecte) : en preparation tout de suite, le createur y participe. `planned` (chefs,
    gestion, admins) : depart prevu avec une date, des secouristes et du materiel prevu par type. `urgent` (chefs,
    gestion, admins) : depart urgent. `lots` : lots deja pris (fiche d'un lot : « Créer un départ avec ce lot »)."""
    planned = bool(data.get('planned'))
    urgent = bool(data.get('urgent'))
    if planned:
        _require_plan(user, 'prévoient un départ à l\'avance')
    if urgent:
        _require_plan(user, 'créent un départ urgent')
    day = _parse_date(data.get('date'))
    if planned and day is None:
        raise ValueError('Choisissez la date du départ prévu')
    if planned and day < timezone.localdate():
        raise ValueError('La date du départ prévu est déjà passée')
    name = ' '.join(str(data.get('name') or '').split())[:80] or _default_name(day)
    identity = identity_of(user)
    now = timezone.now()
    with transaction.atomic():
        depart = Depart.objects.create(
            name=name, note=str(data.get('note') or '').strip()[:500], created=now, created_by=identity, updated=now,
            date=day if planned else None, urgent=urgent,
            stage=DepartStage.PLANNED if planned else DepartStage.PREP,
            started=None if planned else now, started_by='' if planned else identity)
        if planned:
            _set_members(depart, data.get('members') or [])
            _set_plans(depart, data.get('plans') or [])
        else:
            depart.members.add(user)
        journal.record(OperationKind.DEPART, identity,
                       f'départ « {depart.name} » ' + ('prévu le ' + day.strftime('%d/%m/%Y') if planned
                                                         else 'créé') + (' (urgent)' if urgent else ''),
                       depart=depart.id)
        for lot_id in data.get('lots') or []:
            lot = Lots.objects.select_related('lot_type', 'parent__lot_type').filter(id=str(lot_id)).first()
            if lot is None:
                raise ValueError(f'Lot inconnu : {lot_id}')
            add_lot(depart, user, lot, manual=True, any_lot=True)
        broadcast([depart.id])
    return depart


def update(depart: Depart, user: Secouristes, data: dict[str, Any]) -> Depart:
    """Nom et note (tout participant, avant de partir) ; date, secouristes, materiel prevu (chefs, gestion,
    admins, depart prevu ou en preparation) ; « Départ urgent » (chefs, gestion, admins, avant de partir)."""
    _require_stage(depart, DepartStage.PLANNED, DepartStage.PREP, what='le modifier')
    with transaction.atomic():
        depart = _locked(depart)
        if 'name' in data:
            depart.name = ' '.join(str(data.get('name') or '').split())[:80] or depart.name
        if 'note' in data:
            depart.note = str(data.get('note') or '').strip()[:500]
        if 'urgent' in data:
            _require_plan(user, 'créent un départ urgent')
            depart.urgent = bool(data['urgent'])
        if 'date' in data:
            _require_plan(user, 'prévoient un départ à l\'avance')
            day = _parse_date(data['date'])
            if depart.stage == DepartStage.PLANNED and day is None:
                raise ValueError('Un départ prévu a une date')
            depart.date = day
        if 'plans' in data:
            _require_plan(user, 'prévoient le matériel d\'un départ')
            _set_plans(depart, data['plans'])
            if depart.stage == DepartStage.PREP:
                take_planned(depart, user)
        if 'members' in data or 'add' in data or 'remove' in data:
            _require_plan(user, 'associent des secouristes à un départ')
            _set_members(depart, data.get('add') or [], data.get('remove') or [])
        depart.updated = timezone.now()
        depart.save()
        broadcast([depart.id])
    return depart


def start(depart: Depart, user: Secouristes) -> Depart:
    """Depart prevu commence (par n'importe qui, un de ses secouristes le plus souvent) : on prend le materiel."""
    with transaction.atomic():
        depart = _locked(depart)
        if depart.stage != DepartStage.PLANNED:
            raise ValueError('Ce départ est déjà commencé')
        now = timezone.now()
        depart.stage = DepartStage.PREP
        depart.started = now
        depart.started_by = identity_of(user)
        depart.updated = now
        depart.save()
        depart.members.add(user)
        journal.record(OperationKind.DEPART, identity_of(user), f'départ « {depart.name} » commencé', at=now,
                       depart=depart.id)
        take_planned(depart, user)
        broadcast([depart.id])
    return depart


def cancel(depart: Depart, user: Secouristes) -> None:
    """Annuler un depart pas encore parti : son createur, ses secouristes, les chefs, la gestion et les admins. Rien
    n'est sorti du stock : le depart disparait."""
    _require_stage(depart, DepartStage.PLANNED, DepartStage.PREP, what='l\'annuler')
    if not (can_plan(user) or depart.created_by == identity_of(user) or is_member(depart, user)):
        raise PermissionError('Seuls ceux qui font partie du départ, les chefs, la gestion et les admins l\'annulent')
    with transaction.atomic():
        journal.record(OperationKind.DEPART, identity_of(user), f'départ « {depart.name} » annulé', depart=depart.id)
        broadcast([depart.id])
        depart.delete()


def _join(depart: Depart, user: Secouristes) -> None:
    """Qui agit sur un depart en devient un des secouristes (« Vous faites partie de ce départ »)."""
    if not is_member(depart, user):
        depart.members.add(user)


# -- materiel ------------------------------------------------------------------------------------------------------

def add_lot(depart: Depart, user: Secouristes, lot: Lots, manual: bool = False, any_lot: bool = False) -> str:
    """Lot pris (etiquette scannee, ou ajoute a la main pour un lot pris sans scanner) : ses sous-lots partent avec
    lui. Refuse un rangement du stock, un lot tenu par un autre depart, et un sous-lot a place fixe (on prend son
    lot). Un sac de B+ (referentiel sans etiquette) se prend seul ; ses sacs pris, le B+ est pris. `any_lot` :
    ajout a la main de n'importe quel lot (creation depuis sa fiche)."""
    _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
    if not lot.active:
        raise ValueError(f'{lot.name} est archivé')
    if lot.lot_type.storage:
        raise ValueError(f'{lot.name} est un rangement du stock : on ne part pas avec')
    if manual and not any_lot and not lot.lot_type.depart_no_scan:
        if services.virtual_lot(lot):
            names = ' et '.join(part.name for part in lot_parts(lot))
            raise ValueError(f'Scannez les étiquettes de {names}')
        raise ValueError(f"Scannez l'étiquette de {lot.name}")
    identity = identity_of(user)
    with transaction.atomic():
        depart = _locked(depart)
        _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
        rows = {row.lot_id: row for row in depart.lots.select_related('lot')}
        for parent in lot.ancestors():
            if parent.id in rows:
                return f'{lot.name} part déjà avec {parent.name}'
        if lot.id in rows:
            return f'{lot.name} : déjà pris'
        other = taken_by(lot, exclude=depart)
        if other is not None:
            raise ValueError(f'{lot.name} est déjà pris par le départ « {other.name} »'
                             + (' (en poste)' if other.stage in GONE else ''))
        if services.fixed_place(lot):
            parent = lot.parent
            hint = ' (ajoutez-le à la main)' if parent.lot_type.depart_no_scan else ''
            raise ValueError(f'{lot.name} est rangé pour de bon dans {parent.name} : prenez {parent.name}{hint}')
        if len(rows) >= MAX_LOTS:
            raise ValueError(f'Au plus {MAX_LOTS} lots par départ')
        # sous-lots deja pris : ils partent maintenant avec ce lot
        inside = {child.id for child in lot.descendants(include_self=False)}
        DepartLot.objects.filter(depart=depart, lot_id__in=inside).delete()
        DepartLot.objects.create(depart=depart, lot=lot, added_by=identity, manual=manual)
        # B+ sans etiquette : ses sacs tous pris, c'est le B+ qui part
        unit = lot_unit(lot)
        if unit.id != lot.id:
            parts = {part.id for part in lot_parts(unit)}
            taken = set(DepartLot.objects.filter(depart=depart).values_list('lot_id', flat=True))
            if parts <= taken:
                DepartLot.objects.filter(depart=depart, lot_id__in=parts).delete()
                DepartLot.objects.create(depart=depart, lot=unit, added_by=identity, manual=manual)
        _join(depart, user)
        _touch(depart)
    state = _lot_core(lot, timezone.localdate())['state']
    return f'{lot.name} pris' + ('' if state['kind'] == 'ok' else f" ({state['label'].lstrip('✔✘⚠ ')})")


def take_planned(depart: Depart, user: Secouristes) -> list[str]:
    """Lots pris sans scanner (VPS) prevus dans le depart : pris d'office quand le depart commence (ou que le
    materiel prevu change en preparation), sans passer par « Prendre » (Hippolyte, 2026-12-05). Pour chaque type
    prevu, autant de lots disponibles qu'il en manque : vert avant orange avant rouge, puis le plus pris des derniers
    mois. Un lot tenu par un autre depart ou masque au depart n'est pas pris ; s'il n'y en a pas assez, la ligne du
    materiel prevu reste a prendre a la main. Renvoie les noms des lots pris."""
    if depart.stage != DepartStage.PREP:
        return []
    today = timezone.localdate()
    rank = {'ok': 0, 'warn': 1, 'bad': 2}
    lot_freq: Counter[str] | None = None
    taken = _taken_ids()
    names: list[str] = []
    for plan in depart.plans.select_related('lot_type').filter(lot_type__isnull=False):
        if not plan.lot_type.depart_no_scan:
            continue
        have = sum(1 for row in depart.lots.select_related('lot') if row.lot.lot_type_id == plan.lot_type_id)
        if have >= plan.quantity:
            continue
        if lot_freq is None:
            lot_freq = _frequencies()[0]
        freq = lot_freq
        candidates = [lot for lot in Lots.objects.select_related('lot_type', 'parent__lot_type').filter(
            lot_type=plan.lot_type, active=True)
            if lot_show(lot) != DepartShow.HIDDEN and taken_by(lot, taken=taken) is None]
        candidates.sort(key=lambda lot: (rank[_lot_core(lot, today)['state']['kind']], -freq[lot.id],
                                         lot.name.lower()))
        for lot in candidates[:plan.quantity - have]:
            try:
                add_lot(depart, user, lot, manual=True)
            except ValueError:
                continue
            if not depart.lots.filter(lot=lot).exists():  # deja parti avec un lot au-dessus de lui
                continue
            taken[lot.id] = depart
            names.append(lot.name)
    return names


def remove_lot(depart: Depart, user: Secouristes, lot_id: str) -> str:
    _require_stage(depart, DepartStage.PREP, what='retirer du matériel')
    with transaction.atomic():
        row = DepartLot.objects.select_related('lot').filter(depart=depart, lot_id=str(lot_id)).first()
        if row is None:
            raise ValueError('Ce lot ne fait pas partie du départ')
        row.delete()
        _touch(depart)
    return f'{row.lot.name} retiré du départ'


def add_item(depart: Depart, user: Secouristes, item: Items) -> str:
    """Item scanne : un consommable en stock est pris (il sortira du stock au depart) ; un non consommable compte un
    de plus de son type, sans scan necessaire ni sortie du stock (T7, tablettes)."""
    _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
    item_type = item.pack.item_type
    if not item_type.consumable:
        set_count(depart, user, item_type.type, delta=1)
        return f'{item_type.name} : un de plus (pas besoin de scanner ce matériel, + et − suffisent)'
    if item.status not in (ItemStatus.ACTIVE, ItemStatus.OUT):
        raise ValueError(f'{item_type.name} : {item.get_status_display().lower()}, pas en stock')
    if item.location_id and not item.location.lot_type.storage:
        raise ValueError(f'{item_type.name} est dans le lot {item.location.name} : prenez le lot, ou retirez-le '
                         'd\'abord du lot')
    if item.pack.peremption and item.pack.peremption < timezone.localdate():
        raise ValueError(f'{item_type.name} : périmé, à jeter')
    with transaction.atomic():
        depart = _locked(depart)
        _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
        if DepartItem.objects.filter(depart=depart, item=item).exists():
            return f'{item_type.name} : déjà pris'
        other = (DepartItem.objects.select_related('depart').filter(item=item, depart__stage__in=TAKING,
                                                                    returned__isnull=True)
                 .exclude(depart=depart).first())
        if other is not None:
            raise ValueError(f'{item_type.name} est déjà pris par le départ « {other.depart.name} »')
        if depart.items.count() >= MAX_ITEMS:
            raise ValueError(f'Au plus {MAX_ITEMS} items par départ')
        DepartItem.objects.create(depart=depart, item=item, item_type=item_type, added_by=identity_of(user))
        _join(depart, user)
        _touch(depart)
    return f'{item_type.name} pris'


def set_count(depart: Depart, user: Secouristes, type_id: str, quantity: Any = None, delta: int = 0) -> str:
    """Materiel non consommable ajoute a la main (+ et −, ou une quantite) : rien a scanner. Un consommable se
    scanne (il sort du stock)."""
    _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
    item_type = ItemType.objects.filter(type=str(type_id)).first()
    if item_type is None:
        raise ValueError('Type d\'item inconnu')
    if item_type.consumable or item_type.is_unit_group or not item_type.physical:
        raise ValueError(f'{item_type.name} : scannez chaque item que vous prenez')
    with transaction.atomic():
        depart = _locked(depart)
        _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
        row = DepartItem.objects.filter(depart=depart, item__isnull=True, item_type=item_type).first()
        current = row.quantity if row else 0
        wanted = _clean_quantity(current + delta if quantity is None else quantity)
        if wanted == 0:
            if row is not None:
                row.delete()
        elif row is None:
            DepartItem.objects.create(depart=depart, item_type=item_type, quantity=wanted, added_by=identity_of(user))
        else:
            row.quantity = wanted
            row.save(update_fields=['quantity'])
        _join(depart, user)
        _touch(depart)
    return f'{item_type.name} : {wanted}'


def remove_item(depart: Depart, user: Secouristes, row_id: Any) -> str:
    _require_stage(depart, DepartStage.PREP, what='retirer du matériel')
    with transaction.atomic():
        row = DepartItem.objects.select_related('item_type').filter(depart=depart, id=row_id).first()
        if row is None:
            raise ValueError('Ce matériel ne fait pas partie du départ')
        row.delete()
        _touch(depart)
    return f'{row.item_type.name} retiré du départ'


def scan(depart: Depart, user: Secouristes, iid: str = '', lot_id: str = '') -> str:
    """Scan sur l'ecran d'un depart : avant de partir, le materiel est pris ; au retour, un consommable rentre (remis
    dans son rangement). Parti, le scan dit seulement ou en est le lot."""
    if lot_id:
        lot = Lots.objects.select_related('lot_type', 'parent__lot_type').filter(id=str(lot_id)).first()
        if lot is None:
            raise ValueError('Lot inconnu')
        if depart.stage == DepartStage.PREP:
            return add_lot(depart, user, lot)
        if depart.stage in GONE:
            mine = taken_by(lot)
            if mine is not None and mine.id == depart.id:
                return (f'{lot.name} : fait partie de ce départ'
                        + (' ; notez son réassort, puis faites-le au retour' if depart.stage == DepartStage.OUT
                           else ' ; faites son réassort puis rangez-le'))
            raise ValueError(f'{lot.name} ne fait pas partie de ce départ')
        _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
    item = Items.objects.select_related('pack__item_type', 'location__lot_type').filter(iid=str(iid)).first()
    if item is None:
        raise ValueError('Item inconnu')
    if depart.stage == DepartStage.PREP:
        return add_item(depart, user, item)
    if depart.stage in GONE:
        return return_item(depart, user, item)
    _require_stage(depart, DepartStage.PREP, what='prendre du matériel')
    return ''


def return_item(depart: Depart, user: Secouristes, item: Items) -> str:
    """Retour d'un consommable pris a part : il revient dans le rangement d'ou il est sorti (ou le stock)."""
    name = item.pack.item_type.name
    identity = identity_of(user)
    with transaction.atomic():
        row = DepartItem.objects.filter(depart=depart, item=item).first()
        if row is None:
            raise ValueError(f'{name} ne fait pas partie de ce départ')
        if row.returned:
            return f'{name} : déjà rentré'
        place = item.location
        if item.status in (ItemStatus.OUT, ItemStatus.MISSING) or item.location_id is None:
            place = services.return_to_origin([item.iid], identity, SeenWhile.DEPART).get(item.iid)
        row.returned = timezone.now()
        row.returned_by = identity
        row.save(update_fields=['returned', 'returned_by'])
        _join(depart, user)
        _touch(depart)
    return f'{name} : à ranger dans {place.name}' if place else f'{name} : remis en stock'


# -- etapes --------------------------------------------------------------------------------------------------------

def _roots(depart: Depart) -> list[DepartLot]:
    return [row for row in depart.lots.all() if row.lot.active]


def lot_rows(depart: Depart, today: date | None = None) -> list[dict[str, Any]]:
    """Lots du depart, chacun avec son etat (le pire de son arborescence), ses vérifs a faire avant de partir
    (`verifs`), son reassort note (`notes`) et la liste de courses d'un depart urgent (`shopping`, lots rouges)."""
    today = today or timezone.localdate()
    full = ServerSettings.get().departure_full_verif and depart.stage == DepartStage.PREP
    rows = []
    for row in _roots(depart):
        tree, cores = _states(row.lot, today)
        targets = _targets(row.lot, cores, depart.urgent, row.added if full else None)
        worst = _worst(tree, cores)
        notes = restock_notes.notes_by_lot([lot.id for lot in tree])
        data: dict[str, Any] = {
            'id': row.lot_id, 'name': row.lot.name, 'lot_type': row.lot.lot_type_id,
            'lot_type_name': row.lot.lot_type.name, 'hide_type': row.lot.hide_type or row.lot.lot_type.unique,
            'manual': row.manual, 'no_scan': row.lot.lot_type.depart_no_scan, 'is_sealed': row.lot.is_sealed,
            'state': worst, 'added': _date(row.added), 'added_by': identity_name(row.added_by),
            'unverified': row.unverified, 'unverified_state': row.unverified_state,
            'verifs': [{'id': lot.id, 'name': lot.name, 'state': cores[lot.id]['state'],
                        'root': lot.id == row.lot_id} for lot in targets],
            'notes': [{'lot': lot.id, 'lot_name': lot.name, **note} for lot in tree for note in notes.get(lot.id, [])],
            'restock_todo': sum(note['quantity'] for lot in tree for note in notes.get(lot.id, [])),
            'sub_lots': [lot.name for lot in tree[1:]],
            'sub_ids': [lot.id for lot in tree[1:]],
        }
        if depart.urgent and depart.stage == DepartStage.PREP:
            data['shopping'] = _shopping(tree, cores, notes)
        rows.append(data)
    return rows


def _shopping(tree: list[Lots], cores: dict[str, dict[str, Any]], notes: dict[str, list[dict[str, Any]]]
              ) -> list[dict[str, Any]]:
    """Depart urgent : liste de courses des lots rouges, tout de suite (Hippolyte, 2026-12-03). Par type : ce qui
    manque au minimum du lot (les items perimes, signales ou desactives ne comptent plus : ils sont a remplacer) et le
    reassort note en poste pas encore fait (ne devrait pas arriver), avec les raisons."""
    rows: dict[str, dict[str, Any]] = {}

    def need(type_id: str, name: str, quantity: int, reason: str, lot: Lots, unit: str = '') -> None:
        row = rows.setdefault(type_id, {'type': type_id, 'type_name': name, 'quantity': 0, 'unit': unit,
                                        'reasons': [], 'lots': []})
        row['quantity'] += quantity
        if reason and reason not in row['reasons']:
            row['reasons'].append(reason)
        if lot.name not in row['lots']:
            row['lots'].append(lot.name)

    for lot in tree:
        core = cores[lot.id]
        if core['state']['kind'] != 'bad':
            continue
        cases: dict[str, list[str]] = {}
        for case in core['replace_cases']:
            singular, plural = REPLACE_CASES[case['case']]
            cases.setdefault(case['type'], []).append(f"{case['count']} {singular if case['count'] == 1 else plural}")
        for requirement in core['requirements']:
            if requirement.get('check'):
                continue  # items sans etiquette ou comptes : la vérif s'en charge
            lacking = requirement['required'] - requirement['present']
            if lacking > 0:
                reason = ', '.join(cases.get(requirement['type'], [])) or 'manquant'
                suggest = requirement.get('suggest')
                if suggest:  # type a unites : le sous-type a prendre, en items
                    need(suggest['type'], suggest['type_name'], suggest['count'], reason, lot)
                else:
                    need(requirement['type'], requirement['type_name'], lacking, reason, lot)
        for note in notes.get(lot.id, []):
            if not note['from_verif']:  # manquant d'une vérif : deja compte dans ce qui manque
                need(note['type'], note['type_name'], note['quantity'], 'réassort noté pas fait', lot)
    return sorted(rows.values(), key=lambda row: row['type_name'].lower())


def item_rows(depart: Depart) -> list[dict[str, Any]]:
    rows = []
    for row in depart.items.all():
        rows.append({'row': row.id, 'type': row.item_type_id, 'type_name': row.item_type.name,
                     'consumable': row.item is not None, 'iid': row.item_id or '', 'quantity': row.quantity,
                     'returned': _date(row.returned), 'added_by': identity_name(row.added_by)})
    return rows


def plan_rows(depart: Depart, lots: list[dict[str, Any]], items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Materiel prevu, avec ce qui est deja pris : un lot compte pour son type (un sac de B+ pour le type du B+ quand
    tous ses sacs sont pris, add_lot), le materiel par type."""
    taken = Counter(row['lot_type'] for row in lots)
    counts: Counter[str] = Counter()
    for row in items:
        counts[row['type']] += row['quantity']
    rows = []
    for plan in depart.plans.all():
        if plan.lot_type_id:
            mine = [row for row in lots if row['lot_type'] == plan.lot_type_id]
            # les lots pris pour cette ligne, et s'il leur faut une vérif avant de partir (dit clairement sur la
            # ligne, Hippolyte 2026-12-05)
            rows.append({'kind': 'lot', 'lot_type': plan.lot_type_id, 'name': plan.lot_type.name,
                         'quantity': plan.quantity, 'taken': min(taken[plan.lot_type_id], plan.quantity),
                         'no_scan': plan.lot_type.depart_no_scan,
                         'lots': [{'id': row['id'], 'name': row['name'], 'manual': row['manual'],
                                   'verifs': [verif['name'] for verif in row['verifs']]} for row in mine]})
        else:
            rows.append({'kind': 'item', 'type': plan.item_type_id, 'name': plan.item_type.name,
                         'quantity': plan.quantity, 'taken': min(counts[plan.item_type_id], plan.quantity),
                         'consumable': plan.item_type.consumable})
    return rows


def missing_plans(plans: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Lignes du materiel prevu pas encore toutes prises."""
    return [{'name': plan['name'], 'taken': plan['taken'], 'quantity': plan['quantity'], 'kind': plan['kind']}
            for plan in plans if plan['taken'] < plan['quantity']]


def step_of(depart: Depart, lots: list[dict[str, Any]], items: list[dict[str, Any]],
            plans: list[dict[str, Any]] | None = None) -> int:
    """Etape affichee (1 a 7) : 0 prevu ; en preparation, 1 tant que rien n'est pris ou que du materiel prevu manque
    (une trousse prevue pas scannee, Hippolyte 2026-12-05), 2 s'il reste des vérifs, 3 s'il reste une liste de
    courses (urgent), 4 pret a partir ; 5 en poste, 6 retour, 7 clos."""
    if depart.stage == DepartStage.PLANNED:
        return 0
    if depart.stage == DepartStage.PREP:
        if (not lots and not items) or (plans and missing_plans(plans)):
            return 1
        if any(row['verifs'] for row in lots):
            return 2
        if any(row.get('shopping') for row in lots):
            return 3
        return 4
    return {DepartStage.OUT: 5, DepartStage.BACK: 6}.get(depart.stage, 7)


def _late(depart: Depart, now: datetime | None = None) -> bool:
    now = now or timezone.now()
    return depart.stage in GONE and depart.left is not None and now - depart.left >= timedelta(hours=LATE_HOURS)


def depart_dict(depart: Depart, user: Secouristes | None = None, full: bool = True) -> dict[str, Any]:
    lots = lot_rows(depart)
    items = item_rows(depart)
    plans = plan_rows(depart, lots, items)
    step = step_of(depart, lots, items, plans)
    members = list(depart.members.all())
    data: dict[str, Any] = {
        'id': depart.id, 'name': depart.name, 'note': depart.note, 'stage': depart.stage,
        'stage_label': depart.get_stage_display(), 'step': step, 'step_label': STEP_LABELS[step],
        'urgent': depart.urgent, 'date': depart.date.isoformat() if depart.date else None,
        'created': _date(depart.created), 'created_by': identity_name(depart.created_by),
        'updated': _date(depart.updated),
        'started': _date(depart.started), 'started_by': identity_name(depart.started_by) if depart.started_by else '',
        'left': _date(depart.left), 'left_by': identity_name(depart.left_by) if depart.left_by else '',
        'back': _date(depart.back), 'back_by': identity_name(depart.back_by) if depart.back_by else '',
        'closed': _date(depart.closed), 'closed_by': identity_name(depart.closed_by) if depart.closed_by else '',
        'late': _late(depart),
        'members': [{'matricule': member.matricule,
                     'name': identity_name(format_identity_verified(member.matricule))} for member in members],
        'member': user is not None and any(member.matricule == user.matricule for member in members),
        'lots': lots, 'items': items, 'plans': plans, 'missing': missing_plans(plans),
        'verif_count': sum(len(row['verifs']) for row in lots),
        'unverified_count': sum(1 for row in lots if row['unverified']),
        'restock_todo': sum(row['restock_todo'] for row in lots),
        'to_return': sum(1 for row in items if row['consumable'] and not row['returned']),
    }
    if user is not None:
        mine = depart.created_by == identity_of(user)
        data['can_plan'] = can_plan(user)
        data['can_cancel'] = depart.stage in (DepartStage.PLANNED, DepartStage.PREP) and (
            can_plan(user) or mine or data['member'])
    return data


def visible(user: Secouristes) -> dict[str, Any]:
    """Ecran des departs : en cours (prevus, en preparation, partis, au retour) pour tous les connectes, plus les
    departs clos des derniers jours (replies en bas)."""
    since = timezone.now() - timedelta(days=CLOSED_DAYS)
    active = list(Depart.objects.filter(stage__in=ACTIVE).prefetch_related(
        'members', 'plans__lot_type', 'plans__item_type', 'lots__lot__lot_type', 'items__item_type'))
    closed = list(Depart.objects.filter(stage=DepartStage.CLOSED, closed__gte=since).order_by('-closed')[:20])
    order = {DepartStage.BACK: 0, DepartStage.OUT: 1, DepartStage.PREP: 2, DepartStage.PLANNED: 3}
    today = timezone.localdate().isoformat()
    rows = [depart_dict(depart, user) for depart in active]
    for row in rows:
        # en haut de l'ecran, au-dessus des boutons (Hippolyte, 2026-12-05) : le depart prevu aujourd'hui du
        # secouriste connecte, puis les departs en cours (les siens d'abord) ; les departs prevus des autres jours
        # restent sous les boutons
        row['today'] = row['stage'] == DepartStage.PLANNED and row['date'] == today
        row['top'] = row['stage'] != DepartStage.PLANNED or (row['today'] and row['member'])
    rows.sort(key=lambda row: (not row['top'], not (row['today'] and row['member']), not row['member'],
                               order[row['stage']], row['date'] or '', row['created']))
    return {'departs': rows,
            'closed': [{'id': depart.id, 'name': depart.name, 'closed': _date(depart.closed),
                        'urgent': depart.urgent} for depart in closed],
            'can_plan': can_plan(user)}


# -- partir, rentrer, clore ----------------------------------------------------------------------------------------

def leave(depart: Depart, user: Secouristes, force: bool = False) -> dict[str, Any]:
    """On part : les lots sont « En poste », les consommables sortent du stock. Des lots pas verifies : refuse sans
    `force` (le front le deconseille fortement), sinon trace sur le lot du depart (unverified)."""
    _require_stage(depart, DepartStage.PREP, what='partir')
    identity = identity_of(user)
    with transaction.atomic():
        depart = _locked(depart)
        _require_stage(depart, DepartStage.PREP, what='partir')
        lots = lot_rows(depart)
        if not lots and not depart.items.exists():
            raise ValueError('Rien de pris : scannez ce que vous emportez avant de partir')
        pending = [row for row in lots if row['verifs']]
        missing = missing_plans(plan_rows(depart, lots, item_rows(depart)))
        if (pending or missing) and not force:
            raise NeedsConfirmation(
                'Des lots ne sont pas vérifiés : faites leur vérif avant de partir' if pending
                else 'Du matériel prévu n\'est pas pris',
                [{'id': row['id'], 'name': row['name'], 'state': row['state'],
                  'verifs': [verif['name'] for verif in row['verifs']]} for row in pending], missing)
        now = timezone.now()
        for row in pending:
            DepartLot.objects.filter(depart=depart, lot_id=row['id']).update(
                unverified=True, unverified_state=row['state']['label'].lstrip('✔✘⚠ ')[:80])
        consumables = list(depart.items.select_related('item').filter(item__isnull=False))
        refused: list[str] = []
        if consumables:
            try:
                result = services.mark_out([row.item_id for row in consumables], identity)
                gone = set(result['out'])
            except ValueError:
                gone = set()
            for row in consumables:
                if row.item_id not in gone:
                    refused.append(row.item_type.name)
                    row.delete()  # plus en stock entre-temps : pas parti
        roots = [row.lot for row in depart.lots.select_related('lot__lot_type')]
        services.count_outing([lot for root in roots for lot in root.descendants()])
        depart.stage = DepartStage.OUT
        depart.left = now
        depart.left_by = identity
        depart.updated = now
        depart.save()
        _join(depart, user)
        names = ', '.join(root.name for root in roots)
        journal.record(OperationKind.DEPART, identity,
                       f'départ « {depart.name} » parti' + (f' avec {names}' if names else '')
                       + (f" ({len(pending)} sans vérif)" if pending else '') + (' (urgent)' if depart.urgent else ''),
                       at=now, depart=depart.id, lots=[root.id for root in roots],
                       unverified=[row['id'] for row in pending],
                       items=[row.item_id for row in consumables if row.item_type.name not in refused])
        broadcast([depart.id])
    return {'refused': refused}


def come_back(depart: Depart, user: Secouristes) -> Depart:
    """« On est rentrés » : etape du retour (reassort, rangement, consommables a rescanner)."""
    with transaction.atomic():
        depart = _locked(depart)
        _require_stage(depart, DepartStage.OUT, what='noter le retour')
        now = timezone.now()
        depart.stage = DepartStage.BACK
        depart.back = now
        depart.back_by = identity_of(user)
        depart.updated = now
        depart.save()
        _join(depart, user)
        journal.record(OperationKind.DEPART, identity_of(user), f'départ « {depart.name} » rentré', at=now,
                       depart=depart.id)
        broadcast([depart.id])
    return depart


def _close_left(depart: Depart) -> tuple[list[Lots], list[Items]]:
    """Ce que fait la cloture : lots (et sous-lots) non scelles a passer en vérif recommandee, consommables pas
    rentres (comptes utilises)."""
    lots = []
    for row in depart.lots.select_related('lot__lot_type'):
        lots += [lot for lot in row.lot.descendants() if lot.active and not lot.is_sealed
                 and not lot.lot_type.storage]
    used = [row.item for row in depart.items.select_related('item__pack__item_type').filter(
        item__isnull=False, returned__isnull=True) if row.item.status == ItemStatus.OUT]
    return lots, used


def close_preview(depart: Depart) -> dict[str, Any]:
    lots, used = _close_left(depart)
    notes = restock_notes.notes_by_lot([lot.id for lot in lots])
    return {'lots': [lot.name for lot in lots], 'used': [item.pack.item_type.name for item in used],
            'restock': [lot.name for lot in lots if notes.get(lot.id)]}


def close(depart: Depart, user: Secouristes) -> dict[str, Any]:
    """Depart clos (apres le reassort et le rangement) : ses lots non scelles passent en vérif recommandee (leur
    contenu a servi), les consommables pas rentres sont comptes utilises. Le reassort note pas fait reste sur les
    lots (orange « Réassort à faire »)."""
    identity = identity_of(user)
    now = timezone.now()
    with transaction.atomic():
        depart = _locked(depart)
        _require_stage(depart, DepartStage.OUT, DepartStage.BACK, what='le clore')
        lots, used = _close_left(depart)
        for lot in lots:
            if lot.verif_recommended:
                continue  # deja recommandee : sa raison reste
            lot.verif_recommended = True
            lot.back_from_list = depart.name
            lot.restocked = now
            lot.restocked_by = identity
            lot.save(update_fields=['verif_recommended', 'back_from_list', 'restocked', 'restocked_by'])
        if used:
            ItemMovement.objects.bulk_create([movements.movement(item, MovementKind.USED, now, identity)
                                              for item in used])
            for item in used:
                item.status = ItemStatus.MISSING
                item.missed_verifs = 1  # absence deja comptee : une verif du stock n'en ajoute pas une autre
            services.save_items(used, ['status', 'missed_verifs'])
            notifications.check_stock_levels({item.pack.item_type_id for item in used})
        if depart.back is None:
            depart.back = now
            depart.back_by = identity
        depart.stage = DepartStage.CLOSED
        depart.closed = now
        depart.closed_by = identity
        depart.updated = now
        depart.save()
        journal.record(OperationKind.DEPART, identity,
                       f'départ « {depart.name} » clos : {journal.plural(len(lots), "lot")} en vérif recommandée'
                       + (f', {journal.plural(len(used), "consommable")} utilisé' + ('s' if len(used) > 1 else '')
                          if used else ''),
                       at=now, depart=depart.id, lots=[lot.id for lot in lots], items=[item.iid for item in used])
        broadcast([depart.id])
    return {'lots': [lot.name for lot in lots], 'used': [item.iid for item in used]}


# -- fiches, etat des lots, options ----------------------------------------------------------------------------------

def lots_out() -> dict[str | None, str]:
    """État des lots : {id du lot: nom du depart} des lots partis (en poste ou au retour), sans leurs sous-lots (le
    front les deduit de l'arborescence)."""
    out: dict[str | None, str] = {}
    for row in DepartLot.objects.select_related('depart').filter(depart__stage__in=GONE):
        out[row.lot_id] = row.depart.name
    return out


def lot_departure(lot: Lots) -> dict[str, Any]:
    """Fiche du lot : le depart qui le tient (lui ou un lot au-dessus), ou pourquoi on ne peut pas creer un depart
    avec lui seul ('' si on peut)."""
    depart = taken_by(lot)
    if depart is not None:
        return {'blocked': f'Pris par le départ « {depart.name} »',
                'depart': {'id': depart.id, 'name': depart.name, 'stage': depart.stage,
                           'out': depart.stage in GONE}}
    if not lot.active or lot.lot_type.storage:
        return {'blocked': 'Pas de départ avec ce lot', 'depart': None}
    if services.fixed_place(lot):
        return {'blocked': f'Part avec {lot.parent.name}', 'depart': None}
    return {'blocked': '', 'depart': None}


def _frequencies() -> tuple[Counter[str], Counter[str], Counter[str]]:
    """Departs des FREQUENCY_DAYS derniers jours : combien de fois chaque lot, type de lot et type d'item est parti."""
    since = timezone.now() - timedelta(days=FREQUENCY_DAYS)
    lots: Counter[str] = Counter()
    lot_types: Counter[str] = Counter()
    for lot_id, lot_type in DepartLot.objects.filter(depart__left__gte=since).values_list('lot_id', 'lot__lot_type'):
        lots[lot_id] += 1
        lot_types[lot_type] += 1
    types: Counter[str] = Counter(dict(DepartItem.objects.filter(depart__left__gte=since).values('item_type')
                                       .annotate(count=Count('id')).values_list('item_type', 'count')))
    return lots, lot_types, types


def options(depart: Depart | None = None) -> dict[str, Any]:
    """Ce que l'ecran du depart propose : lots, types de lots (depart prevu) et types d'items, mis en avant ou
    normaux (les masques n'y sont pas, un scan les prend quand meme). Les mis en avant d'abord, les plus pris des
    derniers mois en tete ; les lots d'un meme type, vert avant orange avant rouge."""
    today = timezone.localdate()
    lot_freq, type_freq, item_freq = _frequencies()
    taken = _taken_ids()
    rank = {'ok': 0, 'warn': 1, 'bad': 2}
    lots = []
    for lot in Lots.objects.select_related('lot_type', 'parent__lot_type').filter(active=True,
                                                                                   lot_type__storage=False):
        show = lot_show(lot)
        if show == DepartShow.HIDDEN:
            continue
        other = taken_by(lot, exclude=depart, taken=taken)
        state = _lot_core(lot, today)['state']
        row: dict[str, Any] = {
            'id': lot.id, 'name': lot.name, 'lot_type': lot.lot_type_id, 'lot_type_name': lot.lot_type.name,
            'hide_type': lot.hide_type or lot.lot_type.unique, 'featured': show == DepartShow.FEATURED,
            'no_scan': lot.lot_type.depart_no_scan, 'state': state, 'parent': lot.parent_id or '',
            'taken': other.name if other is not None else '', 'count': lot_freq[lot.id],
            'description': lot.lot_type.description}
        if services.virtual_lot(lot):
            row['parts'] = [part.name for part in lot_parts(lot)]
        lots.append(row)
    lots.sort(key=lambda row: (not row['featured'], -type_freq[row['lot_type']], row['lot_type_name'].lower(),
                               bool(row['taken']), rank[row['state']['kind']], -row['count'], row['name'].lower()))
    lot_types = []
    for lot_type in LotType.objects.filter(archived=False, storage=False):
        show = lot_type_show(lot_type)
        if show == DepartShow.HIDDEN:
            continue
        lot_types.append({'type': lot_type.type, 'name': lot_type.name, 'featured': show == DepartShow.FEATURED,
                          'no_scan': lot_type.depart_no_scan, 'count': type_freq[lot_type.type],
                          'description': lot_type.description})
    lot_types.sort(key=lambda row: (not row['featured'], -row['count'], row['name'].lower()))
    types = []
    for item_type in ItemType.objects.filter(archived=False):
        show = type_show(item_type)
        if show == DepartShow.HIDDEN:
            continue
        types.append({'type': item_type.type, 'name': item_type.name, 'featured': show == DepartShow.FEATURED,
                      'consumable': item_type.consumable, 'count': item_freq[item_type.type],
                      'description': item_type.description})
    types.sort(key=lambda row: (not row['featured'], -row['count'], row['name'].lower()))
    return {'lots': lots, 'lot_types': lot_types, 'types': types}


# -- retard --------------------------------------------------------------------------------------------------------

def check_late(now: datetime | None = None) -> list[str]:
    """Departs partis depuis LATE_HOURS et pas clos : une notification au TECH par depart (jamais de cloture
    automatique). Renvoie les noms annonces."""
    now = now or timezone.now()
    late = list(Depart.objects.filter(stage__in=GONE, left__lte=now - timedelta(hours=LATE_HOURS),
                                      late_notified__isnull=True))
    if not late:
        return []
    Depart.objects.filter(id__in=[depart.id for depart in late]).update(late_notified=now)
    for depart in late:
        notifications.notify_admins(
            'depart_late', 'départ pas clos',
            f'« {depart.name} » est parti le {timezone.localtime(depart.left).strftime("%d/%m à %H:%M")} et '
            'n\'est pas clos : retour, réassort et rangement à vérifier.', tag=f'depart-{depart.id}', tab='departs')
    return [depart.name for depart in late]


def late_loop() -> None:
    """Thread du serveur (serve) : departs en retard toutes les LATE_EVERY secondes."""
    while True:
        try:
            check_late()
        except Exception:
            logger.exception('departs : vérification des départs en retard')
        time.sleep(LATE_EVERY)


def start_late_loop() -> None:
    threading.Thread(target=late_loop, daemon=True, name='departs-late').start()

