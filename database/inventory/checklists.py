# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          checklists.py
#       -\-    _|__
#        |\___/  . \        Created on 16 Oct. 2026 at 08:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Listes de materiel a prendre (ex : un chef demande du materiel a ses equipiers).

Une liste a des lignes : des lots, des types d'items avec une quantite, et des taches libres a cocher (ni lot ni item,
ex : « prendre des bonbons »). Elle se partage par lien et QR code
(`<base>/liste?id=ID`) et se verifie en direct, a plusieurs : chaque scan est enregistre tout de suite sur le serveur
(ChecklistScan, phase out), les pages relisent la liste. Validee, ses items sont sortis du stock (statut « sorti », sans
lot) et elle ne peut plus etre verifiee. Au retour, on scanne ce qui rentre (phase back) : l'item revient en stock tout
de suite. « Clôturer le retour » compte les consommables non rentres comme utilises ; un non consommable reste sorti
jusqu'a ce qu'on le revoie. Sans retour clos, la regle des sorties s'applique (utilise apres OUT_DAYS jours).

Droits : les chefs, la gestion et les admins (LIST_ROLES) creent des listes, voient toutes les listes et tous les
modeles (partages entre eux). Un chef modifie ses listes et tous les modeles, la gestion et les admins modifient tout.
Un secouriste ne cree pas de liste et ne voit que celles qui lui sont attribuees (members) : un chef l'y ajoute, ou il
ouvre son lien ou son QR code (il peut toujours participer a une liste dont il a le lien, et la partager). Il ne voit
pas les modeles. Un modele (is_template) ne se verifie pas : on le duplique, et il n'a pas de secouristes attribues.
"""

from __future__ import annotations

import datetime
from typing import TYPE_CHECKING, Any

from django.db import transaction
from django.utils import timezone

from . import journal, movements, notifications, services
from django.db.models import F, Q

from .idendity import SOURCE_VERIFIED, _fold, format_identity_verified, identity_name
from .models import (
    Checklist, ChecklistLine, ChecklistScan, ChecklistStatus, ItemMovement, ItemStatus, Items, ItemType, Lots, LotType,
    MovementKind, OperationKind, Role, Secouristes, SeenWhile, ServerSettings,
)
from .serializers import _date, _lot_core, public_url

if TYPE_CHECKING:
    from datetime import date
    from django.db.models.query import QuerySet
    from collections.abc import Iterable

MAX_LINES = 100
MAX_UNITS = 100_000
MAX_QUANTITY = 999
MAX_MEMBERS = 100
LIST_ROLES = (Role.CHEF, Role.GESTION, Role.ADMIN)  # creent des listes, voient toutes les listes et les modeles


def identity_of(user: Secouristes) -> str:
    return f'{SOURCE_VERIFIED}:{user.matricule}'


def can_make_lists(user: Secouristes) -> bool:
    return user.role in LIST_ROLES


def can_edit(checklist: Checklist, user: Secouristes) -> bool:
    """Gestion et admin : tout ; chef : ses listes et tous les modeles (partages) ; l'auteur garde la main sur les
    siennes meme s'il n'est plus chef."""
    if user.role in (Role.GESTION, Role.ADMIN) or checklist.owner_id == user.matricule:
        return True
    return user.role == Role.CHEF and checklist.is_template


def _require_edit(checklist: Checklist, user: Secouristes) -> None:
    if not can_edit(checklist, user):
        raise PermissionError("Seul l'auteur de la liste, la gestion ou un admin peut la modifier")


def _require_make(user: Secouristes) -> None:
    if not can_make_lists(user):
        raise PermissionError('Seuls les chefs, la gestion et les admins créent des listes')


def is_member(checklist: Checklist, user: Secouristes) -> bool:
    return checklist.owner_id == user.matricule or any(
        member.matricule == user.matricule for member in checklist.members.all())


def access(checklist: Checklist, user: Secouristes, join: bool = False) -> None:
    """Ouverture d'une liste par son identifiant (lien, QR code, ecran des listes). Un secouriste n'ouvre pas les
    modeles ; une autre liste, il peut y participer : ouverte par son lien (`join`), elle s'ajoute a ses listes."""
    if can_make_lists(user):
        return
    if checklist.is_template:
        raise PermissionError('Modèle réservé aux chefs, à la gestion et aux admins')
    if join and not is_member(checklist, user):
        checklist.members.add(user)


def set_members(checklist: Checklist, user: Secouristes, add: Iterable[str] = (), remove: Iterable[str] = ()) -> None:
    """Secouristes attribues a la liste (pas a un modele) : elle apparait dans leurs listes."""
    _require_edit(checklist, user)
    if checklist.is_template:
        raise ValueError("Un modèle n'a pas de secouristes : dupliquez-le pour en faire une liste")
    add = [str(matricule) for matricule in (add or [])]
    found = list(Secouristes.objects.filter(matricule__in=add, active=True))
    if len(found) != len(set(add)):
        raise ValueError('Utilisateur inconnu ou inactif')
    if checklist.members.count() + len(found) > MAX_MEMBERS:
        raise ValueError(f'Au plus {MAX_MEMBERS} secouristes par liste')
    checklist.members.add(*found)
    checklist.members.remove(*Secouristes.objects.filter(matricule__in=[str(m) for m in (remove or [])]))


def search_users(user: Secouristes, query: str, limit: int = 10) -> list[dict[str, str]]:
    """Secouristes actifs dont un prenom commence par la recherche (sans casse ni accents), pour les attribuer a une
    liste. Noms courts sur le web (identity_name dans le contexte anonymise), jamais de recherche par nom."""
    _require_make(user)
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


def _clean_text(value: str, length: int) -> str:
    return ' '.join(str(value or '').split())[:length]


def set_lines(checklist: Checklist, lines: list[dict[str, Any]]) -> None:
    """Remplace les lignes : [{"lot": id} | {"lot_types": [codes], "quantity": n} | {"type": code, "quantity": n} |
    {"task": texte}], dans l'ordre. lot_types : n'importe quel lot d'un de ces types, choisi en scannant son etiquette ;
    un lot de referentiel (B+, sans etiquette) y est decompose en ses sacs au choix (referentiel_parts). Un lot, un
    type ou une tache n'apparait qu'une fois (les quantites d'un meme type s'ajoutent). Une tache deja cochee le reste."""
    if not isinstance(lines, list):
        raise ValueError('lines : liste de lignes attendue')
    checked = {line.task: line for line in checklist.lines.all() if line.task and line.done} if checklist.pk else {}
    rows: list[ChecklistLine] = []
    lots: set[str] = set()
    types: dict[str, ChecklistLine] = {}
    tasks: set[str] = set()
    lot_types: dict[tuple[str, ...], ChecklistLine] = {}
    for line in lines:
        if not isinstance(line, dict):
            raise ValueError('lines : chaque ligne est un lot, un type avec une quantité ou une tâche')
        if 'task' in line:
            task = _clean_text(line['task'], 200)
            if not task:
                raise ValueError('Tâche vide : écrivez ce qu\'il faut faire')
            if task not in tasks:
                tasks.add(task)
                old = checked.get(task)
                rows.append(ChecklistLine(checklist=checklist, task=task, quantity=1, done=old.done if old else None,
                                          done_by=old.done_by if old else ''))
        elif line.get('lot_types'):
            codes = line['lot_types']
            if not isinstance(codes, list):
                raise ValueError('lot_types : liste de types de lots attendue')
            accepted = []
            for code in codes:
                lot_type = LotType.objects.filter(type=str(code), archived=False, storage=False).first()
                if lot_type is None:
                    raise ValueError(f"Type de lot inconnu ou archivé : {code}")
                if lot_type.type not in accepted:
                    accepted.append(lot_type.type)
            try:
                quantity = int(line.get('quantity', 1))
            except (TypeError, ValueError):
                raise ValueError('quantity : entier attendu')
            if quantity < 1 or quantity > 99:
                raise ValueError('Entre 1 et 99 lots')
            parts = _choice_parts(accepted)
            if parts:  # lot de referentiel (B+) : un sac de soin et un sac O2 au choix, chacun a scanner
                for part_type, count in parts:
                    part_key = (part_type.type,)
                    if part_key in lot_types:
                        lot_types[part_key].quantity = min(99, lot_types[part_key].quantity + quantity * count)
                    else:
                        lot_types[part_key] = ChecklistLine(checklist=checklist, lot_types=[part_type.type],
                                                            quantity=min(99, quantity * count))
                        rows.append(lot_types[part_key])
                continue
            key = tuple(sorted(accepted))
            if key in lot_types:
                lot_types[key].quantity = min(99, lot_types[key].quantity + quantity)
            else:
                lot_types[key] = ChecklistLine(checklist=checklist, lot_types=accepted, quantity=quantity)
                rows.append(lot_types[key])
        elif line.get('lot'):
            lot = Lots.objects.filter(id=str(line['lot']), active=True).first()
            if lot is None:
                raise ValueError(f"Lot inconnu ou archivé : {line['lot']}")
            if lot.id not in lots:
                lots.add(lot.id)
                rows.append(ChecklistLine(checklist=checklist, lot=lot, quantity=1))
        elif line.get('type'):
            item_type = ItemType.objects.filter(type=str(line['type']), archived=False).first()
            if item_type is None:
                raise ValueError(f"Type d'item inconnu ou archivé : {line['type']}")
            try:
                quantity = int(line.get('quantity', 1))
            except (TypeError, ValueError):
                raise ValueError('quantity : entier attendu')
            # type a unites (« 200 mL de sérum phy ») : quantite en unites
            limit = MAX_UNITS if item_type.unit else MAX_QUANTITY
            if quantity < 1 or quantity > limit:
                raise ValueError(f'Quantité entre 1 et {limit}')
            if item_type.type in types:
                types[item_type.type].quantity = min(limit, types[item_type.type].quantity + quantity)
            else:
                types[item_type.type] = ChecklistLine(checklist=checklist, item_type=item_type, quantity=quantity)
                rows.append(types[item_type.type])
        else:
            raise ValueError('lines : chaque ligne est un lot, un type avec une quantité ou une tâche')
    if len(rows) > MAX_LINES:
        raise ValueError(f'Au plus {MAX_LINES} lignes par liste')
    for position, row in enumerate(rows):
        row.position = position
    checklist.lines.all().delete()
    ChecklistLine.objects.bulk_create(rows)


def parse_date(value: str | None) -> datetime.date:
    """Date d'une liste (« 2026-11-16 ») ; vide : aujourd'hui."""
    if value in (None, ''):
        return timezone.localdate()
    try:
        return datetime.date.fromisoformat(str(value)[:10])
    except ValueError:
        raise ValueError(f'Date invalide : {value}') from None


def date_distance(value: str) -> tuple[int, int]:
    """Cle de tri des listes : ecart en jours a aujourd'hui, puis la date a venir avant la date passee."""
    try:
        days = (datetime.date.fromisoformat(value) - timezone.localdate()).days
    except (TypeError, ValueError):
        return (10 ** 6, 1)
    return (abs(days), 0 if days >= 0 else 1)


def create(user: Secouristes, name: str, note: str = '', template: bool = False,
           lines: list[dict[str, Any]] | None = None, date: str | None = None) -> Checklist:
    _require_make(user)
    name = _clean_text(name, 80)
    if not name:
        raise ValueError('Nom de la liste obligatoire')
    with transaction.atomic():
        checklist = Checklist.objects.create(name=name, note=str(note or '').strip()[:500], owner=user,
                                             is_template=bool(template), date=parse_date(date))
        set_lines(checklist, lines or [])
    return checklist


def remove_part(checklist: Checklist, user: Secouristes, lot_id: str) -> str:
    """Croix d'un lot de la liste a preparer : la ligne du lot est retiree (son scan aussi). Croix d'un sac d'un B+ de referentiel (sans etiquette) dans la liste a preparer : le B+, choisi d'un bloc, est
    separe, ce sac retire et ses autres sacs gardes chacun sur sa ligne, a la place du B+ (on part avec un seul
    sac). Son scan eventuel est retire."""
    _require_edit(checklist, user)
    _require_open(checklist)
    with transaction.atomic():
        checklist = Checklist.objects.select_for_update().get(id=checklist.id)
        _require_open(checklist)
        lines = list(checklist.lines.select_related('lot', 'item_type').order_by('position'))
        rows, removed, kept = [], None, []
        for line in lines:
            parts = lot_parts(line.lot) if line.lot_id else []
            if removed is None and line.lot_id == lot_id:
                removed = line.lot
            elif removed is None and line.lot_id and line.lot_id != lot_id and any(part.id == lot_id for part in parts):
                removed = next(part for part in parts if part.id == lot_id)
                kept = [part for part in parts if part.id != lot_id]
                rows += [{'lot': part.id} for part in kept]
            else:
                rows.append(_line_data(line))
        if removed is None:
            raise ValueError("Ce lot n'est pas dans la liste")
        set_lines(checklist, rows)
        _drop_extra_scans(checklist)
        checklist.updated = timezone.now()
        checklist.save(update_fields=['updated'])
    return f'{removed.name} retiré de la liste' + (f' : {", ".join(part.name for part in kept)} part seul' if kept else '')


def update(checklist: Checklist, user: Secouristes, data: dict[str, Any]) -> Checklist:
    """Nom, remarque, modele, lignes : tant que la liste n'est pas validee."""
    _require_edit(checklist, user)
    if checklist.status != ChecklistStatus.DRAFT:
        raise ValueError('Liste déjà validée : elle ne se modifie plus (dupliquez-la)')
    with transaction.atomic():
        if 'name' in data:
            name = _clean_text(data['name'], 80)
            if not name:
                raise ValueError('Nom de la liste obligatoire')
            checklist.name = name
        if 'note' in data:
            checklist.note = str(data['note'] or '').strip()[:500]
        if 'date' in data:
            checklist.date = parse_date(data['date'])
        if 'template' in data:
            template = bool(data['template'])
            if template and checklist.scans.exists():
                raise ValueError('Liste déjà commencée : dupliquez-la pour en faire un modèle')
            checklist.is_template = template
        if 'lines' in data:
            set_lines(checklist, data['lines'])
            # un type retire ou une quantite baissee : les scans en trop sont retires
            _drop_extra_scans(checklist)
        checklist.updated = timezone.now()
        checklist.save()
    return checklist


def _line_data(line: ChecklistLine) -> dict[str, Any]:
    """Ligne enregistree -> ligne de set_lines."""
    return ({'task': line.task} if line.task else {'lot': line.lot_id} if line.lot_id
            else {'lot_types': list(line.lot_types), 'quantity': line.quantity} if line.lot_types
            else {'type': line.item_type_id, 'quantity': line.quantity})


def duplicate(checklist: Checklist, user: Secouristes, name: str | None = None, template: bool = False) -> Checklist:
    """Copie (nouvelle liste a preparer, a l'utilisateur) : modele -> liste a verifier, ou liste a refaire."""
    lines = [_line_data(line) for line in checklist.lines.all() if (line.lot_id is None or line.lot.active)
             and (line.item_type_id is None or not line.item_type.archived)]
    _require_make(user)
    copy = create(user, name or checklist.name, checklist.note, template, lines)
    copy.source = checklist
    copy.save(update_fields=['source'])
    return copy


def delete(checklist: Checklist, user: Secouristes) -> None:
    _require_edit(checklist, user)
    if checklist.status == ChecklistStatus.VALIDATED:
        raise ValueError('Liste sortie : faites son retour avant de la supprimer')
    checklist.delete()


def lot_parts(lot: Lots) -> list[Lots]:
    """Ce qu'on prend physiquement pour un lot de la liste : le lot lui-meme, ou, pour un lot de referentiel sans
    etiquette (services.virtual_lot, ex : Lot B+ 1 = sac de soin + sac O2), ses sacs, chacun avec son etiquette. Dans la
    selection, le B+ reste un ensemble ; dans la liste, on scanne et on coche chacun de ses sacs (Hippolyte,
    2026-11-10). Les sacs facultatifs n'en font pas partie (ils partent quand meme avec, comme les sous-lots)."""
    if lot is None or not services.virtual_lot(lot):
        return [lot] if lot is not None else []
    parts = []
    for child in lot.children.select_related('lot_type', 'parent__lot_type').filter(active=True).order_by(
            F('sort_order').asc(nulls_last=True), 'name'):
        if not services.optional_lot(child):
            parts += lot_parts(child)
    return parts or [lot]


def lot_unit(lot: Lots) -> Lots:
    """Le lot pris quand on scanne cette etiquette : lui-meme, ou le lot de referentiel sans etiquette qui le contient
    (le sac O2 de Lot B+ 1 prend Lot B+ 1 pour une ligne « n'importe quel B+ »)."""
    unit = lot
    while unit.parent_id and services.virtual_lot(unit.parent):
        unit = unit.parent
    return unit


def referentiel_parts(lot_type: LotType) -> list[tuple[LotType, int]]:
    """Ce que demande un lot au choix d'un type de referentiel sans etiquette (B+) : ses sacs, chacun au choix
    (n'importe quel sac de soin et n'importe quel sac O2, Hippolyte 2026-11-30), [(type de sac, nombre)]. La
    composition la plus courante de ses lots (services.virtual_lot, sacs facultatifs a part, comme lot_parts) ; sans
    lot, ses rangements, un de chaque. [] pour un autre type (un VPS unique, un referentiel avec du contenu a lui)."""
    if not lot_type.referentiel or lot_type.storage or lot_type.unique:
        return []
    found: dict[tuple[str, ...], list[Lots]] = {}
    counts: dict[tuple[str, ...], int] = {}
    for lot in Lots.objects.select_related('lot_type', 'parent__lot_type').filter(lot_type=lot_type, active=True):
        if not services.virtual_lot(lot):
            continue
        parts = lot_parts(lot)
        if any(part.id == lot.id for part in parts):
            continue
        key = tuple(sorted(part.lot_type_id for part in parts))
        found.setdefault(key, parts)
        counts[key] = counts.get(key, 0) + 1
    if counts:
        parts = found[max(counts, key=lambda key: counts[key])]  # a egalite, la premiere vue
        result: dict[str, tuple[LotType, int]] = {}
        for part in parts:
            known = result.get(part.lot_type_id)
            result[part.lot_type_id] = (part.lot_type, known[1] + 1 if known else 1)
        return list(result.values())
    if Lots.objects.filter(lot_type=lot_type, active=True).exists() or not services.carried_by_rangements(lot_type):
        return []  # ses lots ont du contenu a eux : on les prend entiers
    return [(rangement, 1) for rangement in lot_type.rangements.filter(archived=False, storage=False).order_by('name')]


def _choice_parts(codes: list[str]) -> list[tuple[LotType, int]]:
    """Ligne « lot au choix » d'un seul type de referentiel sans etiquette : ses sacs au choix (referentiel_parts),
    [] sinon (la ligne reste telle quelle)."""
    if len(codes) != 1:
        return []
    lot_type = LotType.objects.filter(type=codes[0]).first()
    return referentiel_parts(lot_type) if lot_type is not None else []


def choice_unit(lot: Lots, codes: set[str]) -> Lots:
    """Lot pris pour une ligne « lot au choix » quand on scanne cette etiquette : le lot lui-meme si une ligne accepte
    son type (un sac de soin pour « n'importe quel sac de soin »), sinon un lot de referentiel sans etiquette au-dessus
    accepte (le B+ d'une ancienne ligne « n'importe quel B+ »), sinon lot_unit."""
    unit = lot
    while True:
        if unit.lot_type_id in codes:
            return unit
        if not (unit.parent_id and services.virtual_lot(unit.parent)):
            return lot_unit(lot)
        unit = unit.parent


def fixed_choice(lot: Lots) -> bool:
    """Lot jamais pris pour un lot au choix : il tient une place fixe, lui ou son B+ (le sac de soin du B+ du VPS)."""
    unit = lot_unit(lot)
    return services.fixed_place(lot) or (unit.id != lot.id and services.fixed_place(unit))


def unit_complete(unit: Lots, unit_scans: list[ChecklistScan]) -> bool:
    """Lot pris en entier : son etiquette, ou celles de tous ses sacs pour un lot de referentiel sans etiquette."""
    scanned = {scan.lot_id for scan in unit_scans}
    return unit.id in scanned or all(part.id in scanned for part in lot_parts(unit))


def _lot_rows(line: ChecklistLine) -> list[ChecklistLine]:
    """Ligne « lot » telle qu'on la coche : elle-meme, ou une ligne par sac d'un lot de referentiel sans etiquette
    (lignes pas enregistrees, seulement pour l'avancement et l'affichage ; id negatif, `part_of` = le lot choisi)."""
    parts = lot_parts(line.lot)
    if len(parts) == 1 and parts[0].id == line.lot_id:
        return [line]
    rows = []
    for index, part in enumerate(parts):
        row = ChecklistLine(id=-(line.id * 100 + index + 1), checklist_id=line.checklist_id, lot=part, quantity=1,
                            position=line.position)
        row.part_of = line.lot
        rows.append(row)
    return rows


def _out_scans(checklist: Checklist) -> list[ChecklistScan]:
    return [scan for scan in checklist.scans.all() if scan.phase == ChecklistScan.OUT]


def lot_type_units(lines: list[ChecklistLine], scans: list[ChecklistScan]
                  ) -> dict[int, list[tuple[Lots, list[ChecklistScan]]]]:
    """Lots pris pour les lignes « n'importe quel lot de ce type » : {id de ligne: [(lot, scans)]}, chaque lot dans la
    premiere ligne qui l'accepte et a encore de la place (les lots d'une ligne « lot » precis n'y comptent pas). Un lot
    de referentiel sans etiquette (B+) se prend sac par sac : ses scans sont ceux de ses sacs, il compte quand tous
    sont scannes (unit_complete) ; commence, il tient deja sa place."""
    result: dict[int, list[tuple[Lots, list[ChecklistScan]]]] = {line.id: [] for line in lines if line.lot_types}
    if not result:
        return result
    fixed = {line.lot_id for line in lines if line.lot_id}
    fixed |= {part.id for line in lines if line.lot_id for part in lot_parts(line.lot)}
    codes = {code for line in lines for code in line.lot_types or []}
    units: dict[str, tuple[Lots, list[ChecklistScan]]] = {}
    for scan in scans:
        if not scan.lot_id or scan.lot_id in fixed:
            continue
        unit = choice_unit(scan.lot, codes)
        units.setdefault(unit.id, (unit, []))[1].append(scan)
    for unit, unit_scans in units.values():
        for line in lines:
            if line.lot_types and unit.lot_type_id in line.lot_types and len(result[line.id]) < line.quantity:
                result[line.id].append((unit, unit_scans))
                break
    return result


def line_weight(line: ChecklistLine, item_type: ItemType) -> int:
    """Ce que compte un item de ce type sur une ligne de matériel : 1 pour son type, ses unites sur une ligne d'un type
    a unites dont il est un sous-type (« 200 mL de sérum phy » : un flacon de 50 mL compte 50), 0 sinon."""
    if not line.item_type_id:
        return 0
    if line.item_type_id == item_type.type:
        return 1
    if line.item_type.is_unit_group and item_type.group_id == line.item_type_id:
        return max(1, item_type.fills)
    return 0


def item_line(lines: list[ChecklistLine], item_type: ItemType) -> ChecklistLine | None:
    """Ligne de matériel ou va un item : celle de son type, sinon celle de son type a unites."""
    return (next((line for line in lines if line.item_type_id == item_type.type), None)
            or next((line for line in lines if line_weight(line, item_type)), None))


def line_amount(line: ChecklistLine, done: list[Any]) -> int:
    """Avancement d'une ligne : items scannes, en unites pour une ligne d'un type a unites."""
    if line.item_type_id and not line.task:
        return sum(line_weight(line, scan.item.pack.item_type) for scan in done)
    return len(done)


def _drop_extra_scans(checklist: Checklist) -> None:
    lines = list(checklist.lines.select_related('item_type'))
    wanted = {line.id: line.quantity for line in lines if line.item_type_id}
    lots = {line.lot_id for line in lines if line.lot_id}
    lots |= {part.id for line in lines if line.lot_id for part in lot_parts(line.lot)}
    scans = _out_scans(checklist)
    lots |= {scan.lot_id for units in lot_type_units(lines, scans).values() for _, unit_scans in units
             for scan in unit_scans}
    counts: dict[int, int] = {}
    for scan in scans:
        if scan.lot_id:
            if scan.lot_id not in lots:
                scan.delete()
            continue
        line = item_line(lines, scan.item.pack.item_type)
        if line is None or counts.get(line.id, 0) >= wanted[line.id]:
            scan.delete()
            continue
        counts[line.id] = counts.get(line.id, 0) + line_weight(line, scan.item.pack.item_type)


def _require_open(checklist: Checklist) -> None:
    if checklist.is_template:
        raise ValueError("C'est un modèle : dupliquez-le pour faire une liste à vérifier")
    if checklist.status != ChecklistStatus.DRAFT:
        raise ValueError('Liste déjà validée : elle ne peut plus être vérifiée')


def lot_taken_by(lot: Lots, checklist: Checklist | None = None) -> Checklist | None:
    """Liste (a preparer ou sortie, pas rentree) qui a deja pris ce lot, hors `checklist` : None s'il est libre. Un lot
    de referentiel sans etiquette est pris des qu'un de ses sacs l'est."""
    ids = {lot.id} | {part.id for part in lot_parts(lot)}
    scans = (ChecklistScan.objects.filter(lot_id__in=ids, phase=ChecklistScan.OUT,
                                          checklist__status__in=(ChecklistStatus.DRAFT, ChecklistStatus.VALIDATED))
             .select_related('checklist'))
    if checklist is not None:
        scans = scans.exclude(checklist=checklist)
    for scan in scans:
        other = scan.checklist
        if other.status == ChecklistStatus.DRAFT or not other.scans.filter(lot_id=scan.lot_id,
                                                                            phase=ChecklistScan.BACK).exists():
            return other
    return None


def _departure_hint(lot: Lots) -> str:
    """Ce qu'il reste a faire sur un lot pris pour partir : rien s'il est valide, sinon son etat ; la vérif complete
    si le reglage la demande (jamais pour un lot scelle)."""
    state = _lot_core(lot, timezone.localdate())['state']
    hint = '' if state['kind'] == 'ok' else f" (⚠ {state['label'].lstrip('✔✘⚠ ')})"
    if ServerSettings.get().departure_full_verif and not lot.is_sealed:
        hint += ' : vérif complète à faire avant de partir'
    return hint


class NotInList(ValueError):
    """Lot ou item pas demande dans la liste a preparer (ou en plus de la quantite demandee), scanne par qui peut la
    modifier : le front garde l'alerte « pas dans la liste » et propose « Ajouter à la liste » (action add-lot ou
    add-item), ou l'ajoute tout de suite en mode ajout (scan avec add). proposal : {kind: 'lot', lot, lot_name, unit,
    unit_name, replaces} ou {kind: 'item', item, name, type, quantity (0 : pas de ligne), after, unit}."""

    def __init__(self, message: str, proposal: dict[str, Any]) -> None:
        super().__init__(message)
        self.proposal = proposal


def _replaceable_line(lines: list[ChecklistLine], scans: list[ChecklistScan], unit: Lots) -> ChecklistLine | None:
    """Ligne d'un lot fixe du meme type que unit, pas encore coche (ni lui ni ses sacs) : le lot scanne le remplace
    (« Sac PSE B » a la place de « Sac PSE A » encore au local)."""
    scanned = {row.lot_id for row in scans}
    for line in lines:
        if not line.lot_id or line.lot_id == unit.id or line.lot.lot_type_id != unit.lot_type_id:
            continue
        if line.lot_id in scanned or any(part.id in scanned for part in lot_parts(line.lot)):
            continue
        return line
    return None


def _not_in_list(checklist: Checklist, user: Secouristes | None, lines: list[ChecklistLine],
                 scans: list[ChecklistScan], lot: Lots, message: str = '') -> ValueError | NotInList:
    """Lot hors de la liste (ou en plus du nombre demande, message) : la question d'ajout si l'utilisateur peut
    modifier la liste et que le lot peut partir, sinon l'erreur habituelle."""
    unit = lot_unit(lot)
    message = message or f"{lot.name} : pas demandé dans cette liste"
    if user is None or not can_edit(checklist, user) or checklist.is_template or unit.lot_type.storage:
        return ValueError(message)
    other = lot_taken_by(unit, checklist)
    if other is not None:
        return ValueError(f'{unit.name} : pas dans cette liste, et déjà pris pour la liste « {other.name} »')
    line = _replaceable_line(lines, scans, unit)
    return NotInList(message, {'kind': 'lot', 'lot': lot.id, 'lot_name': lot.name, 'unit': unit.id, 'unit_name': unit.name,
                               'replaces': {'lot': line.lot_id, 'lot_name': line.lot.name} if line else None})


def add_lot(checklist: Checklist, user: Secouristes, lot_id: str) -> str:
    """Reponse oui a « Ajouter ce lot à la liste ? » : le lot (le B+ entier pour un de ses sacs) remplace le lot du
    meme type pas encore coche, sinon s'ajoute a la fin ; puis il est coche comme par un scan."""
    _require_edit(checklist, user)
    _require_open(checklist)
    with transaction.atomic():
        checklist = Checklist.objects.select_for_update().get(id=checklist.id)
        _require_open(checklist)
        lot = Lots.objects.select_related('lot_type', 'parent__lot_type').filter(id=lot_id, active=True).first()
        if lot is None:
            raise ValueError('Lot inconnu ou archivé')
        unit = lot_unit(lot)
        lines = list(checklist.lines.select_related('lot', 'item_type').order_by('position'))
        replaced = None
        if not any(line.lot_id == unit.id for line in lines):
            other = lot_taken_by(unit, checklist)
            if other is not None:
                raise ValueError(f'{unit.name} : déjà pris pour la liste « {other.name} »')
            replaced = _replaceable_line(lines, _out_scans(checklist), unit)
            rows = [{'lot': unit.id} if line is replaced else _line_data(line) for line in lines]
            if replaced is None:
                rows.append({'lot': unit.id})
            set_lines(checklist, rows)
            _drop_extra_scans(checklist)
    message = scan(checklist, user, lot_id=lot_id)
    head = f'{unit.name} remplace {replaced.lot.name}' if replaced else f'{unit.name} ajouté à la liste'
    done = f'{lot.name} : coché'
    return head + (', coché' + message[len(done):] if message.startswith(done) else f' · {message}')


def _scan_any_lot(checklist: Checklist, lines: list[ChecklistLine], scans: list[ChecklistScan], lot_id: str,
                  identity: str, user: Secouristes | None = None) -> str:
    """Etiquette d'un lot pour une ligne « n'importe quel lot de ce type » : jamais un lot fixe (le sac du VPS pour un
    lot A), ni un lot deja pris par une autre liste. Un lot de referentiel sans etiquette (B+) se prend par les
    etiquettes de ses sacs ; pris sans scanner (son nom dans « Disponibles »), tous ses sacs sont coches."""
    lot = Lots.objects.select_related('lot_type', 'parent__lot_type').filter(id=lot_id, active=True).first()
    if lot is None:
        raise ValueError('Lot inconnu ou archivé')
    unit = choice_unit(lot, {code for line in lines for code in line.lot_types or []})
    accepting = [line for line in lines if line.lot_types and unit.lot_type_id in line.lot_types]
    if not accepting:
        raise _not_in_list(checklist, user, lines, scans, lot)
    parts = lot_parts(unit)
    wanted = parts if lot.id == unit.id else [lot]
    scanned = {row.lot_id for row in scans}
    if unit.id in scanned or all(part.id in scanned for part in wanted):
        return f'{lot.name} : déjà pris'
    if fixed_choice(unit):
        place = unit if services.fixed_place(unit) else lot_unit(unit)
        raise ValueError(f'{place.name} est rangé pour de bon dans {place.parent.name} : prenez un autre '
                         f'{unit.lot_type.name}')
    other = lot_taken_by(unit, checklist)
    if other is not None:
        raise ValueError(f'{unit.name} : déjà pris pour la liste « {other.name} »')
    taken = lot_type_units(lines, scans)
    started = any(row.id == unit.id for line in accepting for row, _ in taken[line.id])
    if not started and not any(len(taken[line.id]) < line.quantity for line in accepting):
        line = accepting[0]
        raise _not_in_list(checklist, user, lines, scans, lot,
                           f'{unit.lot_type.name} : déjà {line.quantity}/{line.quantity}, rien de plus à prendre')
    for part in wanted:
        if part.id not in scanned:
            ChecklistScan.objects.create(checklist=checklist, lot=part, by=identity)
    left = [part.name for part in parts if part.id not in scanned | {part.id for part in wanted}]
    if left:  # B+ commence : il reste des sacs a scanner
        return f'{lot.name} : pris pour {unit.name}, reste à scanner : {", ".join(left)}'
    taken = lot_type_units(lines, _out_scans(checklist))
    line = next(line for line in accepting if any(row.id == unit.id for row, _ in taken[line.id]))
    count = sum(1 for row, unit_scans in taken[line.id] if unit_complete(row, unit_scans))
    return f'{unit.name} : {count}/{line.quantity}' + _departure_hint(unit)


def _item_unavailable(checklist: Checklist, item: Items) -> str:
    """Pourquoi cet item ne peut pas etre pris pour la liste (pas en stock, perime, deja pris ailleurs), '' s'il
    peut l'etre."""
    name = item.pack.item_type.name
    if item.status != ItemStatus.ACTIVE or (item.location_id and not item.location.lot_type.storage):
        where = f'dans le lot {item.location.name}' if item.location_id else item.get_status_display().lower()
        return f'{name} : pas en stock ({where}), prenez-en un dans le stock'
    if item.needs_replacement():
        return f'{name} : périmé ou inutilisable, prenez-en un autre'
    other = (ChecklistScan.objects.filter(item=item, phase=ChecklistScan.OUT, checklist__status=ChecklistStatus.DRAFT)
             .exclude(checklist=checklist).select_related('checklist').first())
    if other is not None:
        return f'{name} : déjà pris pour la liste « {other.checklist.name} »'
    return ''


def _item_not_in_list(checklist: Checklist, user: Secouristes | None, item: Items, line: ChecklistLine | None,
                      taken: int, message: str) -> ValueError | NotInList:
    """Item disponible mais pas demande (line None) ou en plus de la quantite : la question d'ajout si l'utilisateur
    peut modifier la liste (une ligne de son type, ou la quantite de sa ligne augmentee), sinon l'erreur habituelle."""
    item_type = item.pack.item_type
    if user is None or not can_edit(checklist, user) or checklist.is_template or item_type.archived:
        return ValueError(message)
    after = 1 if line is None else taken + line_weight(line, item_type)
    unit_type = item_type if line is None else line.item_type
    if after > (MAX_UNITS if unit_type.unit else MAX_QUANTITY):
        return ValueError(message)
    return NotInList(message, {'kind': 'item', 'item': item.iid, 'name': item_type.name, 'type': unit_type.type,
                               'type_name': unit_type.name, 'quantity': line.quantity if line else 0, 'after': after,
                               'unit': unit_type.unit or ''})


def add_item(checklist: Checklist, user: Secouristes, iid: str) -> str:
    """Reponse oui a « Ajouter à la liste ? » pour un item : une ligne de son type (1), ou la quantite de sa ligne
    augmentee de ce qu'il compte ; puis il est scanne comme d'habitude."""
    _require_edit(checklist, user)
    _require_open(checklist)
    with transaction.atomic():
        checklist = Checklist.objects.select_for_update().get(id=checklist.id)
        _require_open(checklist)
        item = Items.objects.select_related('pack__item_type', 'location__lot_type').filter(iid=iid).first()
        if item is None:
            raise ValueError('Item inconnu')
        problem = _item_unavailable(checklist, item)
        if problem:
            raise ValueError(problem)
        item_type = item.pack.item_type
        lines = list(checklist.lines.select_related('lot', 'item_type').order_by('position'))
        line = item_line(lines, item_type)
        scans = _out_scans(checklist)
        if not any(row.item_id == item.iid for row in scans):
            if line is None:
                if item_type.archived:
                    raise ValueError(f"{item_type.name} : type archivé, il ne peut plus être ajouté")
                set_lines(checklist, [_line_data(row) for row in lines] + [{'type': item_type.type, 'quantity': 1}])
            else:
                taken = sum(line_weight(line, row.item.pack.item_type) for row in scans if row.item_id)
                needed = taken + line_weight(line, item_type)
                limit = MAX_UNITS if line.item_type.unit else MAX_QUANTITY
                if needed > limit:
                    raise ValueError(f'Quantité entre 1 et {limit}')
                if line.quantity < needed:
                    line.quantity = needed
                    line.save(update_fields=['quantity'])
    return 'Ajouté à la liste · ' + scan(checklist, user, iid=iid)


def add_scanned(checklist: Checklist, user: Secouristes, proposal: dict[str, Any]) -> str:
    """Mode ajout : le lot ou l'item hors liste d'un scan (proposal de NotInList) est ajoute sans question."""
    if proposal.get('kind') == 'item':
        return add_item(checklist, user, str(proposal['item']))
    return add_lot(checklist, user, str(proposal['lot']))


def scan(checklist: Checklist, user: Secouristes, iid: str = '', lot_id: str = '') -> str:
    """Scan a la verif d'une liste : un item du stock d'un type demande (dans la quantite), ou l'etiquette d'un lot de
    la liste. Repond un message pour le scanneur."""
    _require_open(checklist)
    identity = identity_of(user)
    with transaction.atomic():
        checklist = Checklist.objects.select_for_update().get(id=checklist.id)
        _require_open(checklist)
        lines = list(checklist.lines.select_related('lot', 'item_type'))
        scans = _out_scans(checklist)
        if lot_id:
            # ligne de ce lot, ou du lot de referentiel sans etiquette (B+) dont c'est un sac
            line, parts = None, []
            for row in lines:
                if row.lot_id:
                    parts = lot_parts(row.lot)
                    if row.lot_id == lot_id or any(part.id == lot_id for part in parts):
                        line = row
                        break
            if line is None:
                message = _scan_any_lot(checklist, lines, scans, lot_id, identity, user)
            else:
                # le B+ lui-meme (coche a la main par un ancien front) : tous ses sacs
                wanted = parts if lot_id == line.lot_id else [part for part in parts if part.id == lot_id]
                name = wanted[0].name if len(wanted) == 1 else line.lot.name
                scanned = {row.lot_id for row in scans}
                if line.lot_id in scanned or all(part.id in scanned for part in wanted):
                    return f'{name} : déjà coché'
                for part in wanted:
                    if part.id not in scanned:
                        ChecklistScan.objects.create(checklist=checklist, lot=part, by=identity)
                message = f'{name} : coché'
                if len(parts) > 1:
                    left = [part.name for part in parts if part.id not in scanned | {part.id for part in wanted}]
                    message += f' ({line.lot.name} : ' + (f'reste {", ".join(left)})' if left else 'complet)')
                message += _departure_hint(wanted[0] if len(wanted) == 1 else line.lot)
        else:
            item = Items.objects.select_related('pack__item_type', 'location__lot_type').filter(iid=iid).first()
            if item is None:
                raise ValueError('Item inconnu')
            name = item.pack.item_type.name
            line = item_line(lines, item.pack.item_type)
            problem = _item_unavailable(checklist, item)
            if line is None:
                message = f"{name} : pas demandé dans cette liste"
                raise _item_not_in_list(checklist, user, item, None, 0, message) if not problem else ValueError(message)
            if any(row.item_id == item.iid for row in scans):
                return f'{name} : déjà scanné'
            if problem:
                raise ValueError(problem)
            taken = sum(line_weight(line, row.item.pack.item_type) for row in scans if row.item_id)
            unit = f' {line.item_type.unit}' if line.item_type.unit else ''
            if taken >= line.quantity:
                raise _item_not_in_list(checklist, user, item, line, taken,
                                        f'{name} : déjà {line.quantity}/{line.quantity}{unit}, rien de plus à prendre')
            ChecklistScan.objects.create(checklist=checklist, item=item, by=identity)
            message = f'{name} : {taken + line_weight(line, item.pack.item_type)}/{line.quantity}{unit}'
        checklist.updated = timezone.now()
        checklist.save(update_fields=['updated'])
    return message


def unscan(checklist: Checklist, user: Secouristes, iid: str = '', lot_id: str = '') -> None:
    """Retire un scan (erreur de scan, item reposé)."""
    _require_open(checklist)
    query = checklist.scans.filter(phase=ChecklistScan.OUT)
    if lot_id:  # un lot de referentiel sans etiquette (B+ d'une ligne « n'importe quel B+ ») : ses sacs
        lot = Lots.objects.select_related('lot_type').filter(id=lot_id).first()
        query = query.filter(lot_id__in={lot_id} | {part.id for part in lot_parts(lot)})
    else:
        query = query.filter(item_id=iid)
    if not query.delete()[0]:
        raise ValueError("Ce scan n'est pas dans la liste")
    checklist.updated = timezone.now()
    checklist.save(update_fields=['updated'])


def check_task(checklist: Checklist, user: Secouristes, line_id: int, done: bool = True) -> str:
    """Coche (ou decoche) une tache libre de la liste a sa verif."""
    _require_open(checklist)
    line = checklist.lines.filter(id=line_id).exclude(task='').first()
    if line is None:
        raise ValueError("Cette tâche n'est pas dans la liste")
    line.done = timezone.now() if done else None
    line.done_by = identity_of(user) if done else ''
    line.save(update_fields=['done', 'done_by'])
    checklist.updated = timezone.now()
    checklist.save(update_fields=['updated'])
    return f'{line.task} : ' + ('fait' if done else 'à faire')


def progress(checklist: Checklist) -> Any:
    """Avancement de chaque ligne a la verif : (ligne, scans) et complet. Une tache cochee compte comme un scan. Une
    ligne « n'importe quel lot » : (ligne, [(lot, scans)] des lots pris en entier). Un lot de referentiel sans
    etiquette (B+) : une ligne par sac (_lot_rows)."""
    scans = _out_scans(checklist)
    rows: list[tuple[ChecklistLine, list[Any]]] = []
    lines = list(checklist.lines.select_related('item_type'))
    by_type = lot_type_units(lines, scans)
    for line in lines:
        if line.task:
            done = [line] if line.done else []
        elif line.lot_types:
            done = [(unit, unit_scans) for unit, unit_scans in by_type[line.id] if unit_complete(unit, unit_scans)]
        elif line.lot_id:
            for row in _lot_rows(line):
                rows.append((row, [scan for scan in scans if scan.lot_id in (row.lot_id, line.lot_id)]))
            continue
        else:
            done = [scan for scan in scans if scan.item_id and item_line(lines, scan.item.pack.item_type) is line]
        rows.append((line, done))
    complete = bool(rows) and all(line_amount(line, done) >= line.quantity for line, done in rows)
    return rows, complete


def validate(checklist: Checklist, user: Secouristes, partial: bool = False) -> Checklist:
    """Liste verifiee : ses items sortent du stock (statut sorti) et la liste est sortie, retour a scanner ; ses lots
    passent en vérif recommandee au retour. Incomplete, il faut `partial` (ce qui manque n'est pas pris)."""
    _require_open(checklist)
    identity = identity_of(user)
    with transaction.atomic():
        checklist = Checklist.objects.select_for_update().get(id=checklist.id)
        _require_open(checklist)
        rows, complete = progress(checklist)
        if not _out_scans(checklist) and not any(done for line, done in rows if line.task):
            raise ValueError('Rien de fait : scannez le matériel ou cochez les tâches de la liste avant de la valider')
        if not complete and not partial:
            raise ValueError('Liste incomplète : validez-la incomplète ou finissez de la scanner')
        if ServerSettings.get().departure_full_verif:
            # reglage : chaque lot non scelle pris avec la liste est verifie (complet) apres avoir ete pris
            late = [scan.lot.name for scan in _out_scans(checklist) if scan.lot_id and not scan.lot.is_sealed
                    and not (scan.lot.last_verif and scan.lot.last_verif >= scan.at
                             and _lot_core(scan.lot, timezone.localdate())['complete'])]
            if late:
                raise ValueError('Vérif complète à faire avant de partir : ' + ', '.join(late))
        now = timezone.now()
        iids = [scan.item_id for scan in _out_scans(checklist) if scan.item_id]
        if iids:
            result = services.mark_out(iids, identity)
            refused = [scan for scan in _out_scans(checklist) if scan.item_id and scan.item_id not in result['out']]
            for scan_row in refused:
                scan_row.delete()  # plus en stock entre-temps : pas sorti avec la liste
        went_out = bool(_out_scans(checklist))
        # une sortie de plus pour chaque lot pris (et ses sous-lots) : credit de confiance du reassort
        services.count_outing(_taken_lots(checklist))
        # quelque chose est sorti : la liste est « Sortie » jusqu'au retour (scans de ce qui rentre, puis « Clôturer le
        # retour ») ; les lots ne passent en vérif recommandee qu'au retour, pas pendant le poste (Hippolyte,
        # 2026-11-09). Rien de sorti (taches seulement) : terminee tout de suite
        checklist.status = ChecklistStatus.VALIDATED if went_out else ChecklistStatus.RETURNED
        checklist.validated = now
        checklist.validated_by = identity
        checklist.returned = None if went_out else now
        checklist.returned_by = '' if went_out else identity
        checklist.updated = now
        checklist.save()
        journal.record(OperationKind.CHECKLIST, identity,
                       f'liste « {checklist.name} » ' + ('sortie' if went_out else 'faite')
                       + ('' if complete else ' (incomplète)'), at=now, checklist=checklist.id, items=iids)
    return checklist


def _taken_lots(checklist: Checklist) -> list[Lots]:
    """Lots pris avec la liste, avec leurs sous-lots (un B+ part avec ses sacs)."""
    taken, units = {}, {}
    for scan in _out_scans(checklist):
        if scan.lot_id:
            taken.update({lot.id: lot for lot in scan.lot.descendants()})
            unit = lot_unit(scan.lot)
            if unit.id != scan.lot_id:
                units[unit.id] = unit
    for unit in units.values():  # B+ dont tous les sacs sont partis
        if all(part.id in taken for part in lot_parts(unit)):
            taken[unit.id] = unit
    return list(taken.values())


def restock_rows(checklist: Checklist) -> list[dict[str, Any]]:
    """Reassort de la liste (etape du retour de poste) : la liste de reassort notee de chaque lot pris avec elle (et
    de ses sous-lots), rien de plus. [{"lot", "lot_name", "notes": [...], "todo"}], dans l'ordre des lots."""
    from .restock_notes import notes_by_lot
    if checklist.is_template:
        return []
    lots = [lot for lot in _taken_lots(checklist) if not lot.lot_type.storage]
    notes = notes_by_lot([lot.id for lot in lots])
    return [{'lot': lot.id, 'lot_name': lot.name, 'notes': notes[lot.id],
             'todo': sum(row['quantity'] for row in notes[lot.id])}
            for lot in lots if notes.get(lot.id)]


REOPEN_MINUTES = 30


def can_reopen(checklist: Checklist, user: Secouristes | None = None) -> bool:
    """Depart valide par erreur : rouvrable pendant REOPEN_MINUTES par l'auteur, un secouriste de la liste, la gestion
    ou un admin, tant que rien n'est rentre (sortie) ; une liste sans rien de sorti, terminee a la validation, aussi."""
    if checklist.is_template or not checklist.validated:
        return False
    if checklist.status != ChecklistStatus.VALIDATED and not (
            checklist.status == ChecklistStatus.RETURNED and checklist.returned == checklist.validated):
        return False  # retour clos
    if timezone.now() - checklist.validated > timezone.timedelta(minutes=REOPEN_MINUTES):
        return False
    if any(scan.phase == ChecklistScan.BACK for scan in checklist.scans.all()):
        return False
    return user is None or can_edit(checklist, user) or is_member(checklist, user)


def reopen(checklist: Checklist, user: Secouristes) -> Checklist:
    """Annule la validation (depart valide par erreur) : les items sortis retournent ou ils etaient (stock ou
    rangement), les lots mis en vérif recommandee par cette liste reviennent a leur etat, la liste est de nouveau a
    preparer avec ses scans."""
    if not can_reopen(checklist, user):
        raise ValueError(f'Seul un départ validé depuis moins de {REOPEN_MINUTES} minutes peut être rouvert')
    identity = identity_of(user)
    with transaction.atomic():
        checklist = Checklist.objects.select_for_update().get(id=checklist.id)
        if not can_reopen(checklist, user):
            raise ValueError(f'Seul un départ validé depuis moins de {REOPEN_MINUTES} minutes peut être rouvert')
        out = [scan.item_id for scan in _out_scans(checklist) if scan.item_id and scan.item.status == ItemStatus.OUT]
        if out:
            services.return_to_origin(out, identity, SeenWhile.CHECKLIST)
        # depart annule : la sortie ne compte plus pour le credit de confiance du reassort
        Lots.objects.filter(id__in=[lot.id for lot in _taken_lots(checklist)], outings__gt=0).update(
            outings=F('outings') - 1)
        for lot in {scan.lot for scan in _out_scans(checklist) if scan.lot_id}:
            if lot.verif_recommended and lot.back_from_list == checklist.name and lot.restocked == checklist.validated:
                lot.verif_recommended = False
                lot.back_from_list = ''
                lot.save(update_fields=['verif_recommended', 'back_from_list'])
        checklist.status = ChecklistStatus.DRAFT
        checklist.validated = None
        checklist.validated_by = ''
        checklist.returned = None
        checklist.returned_by = ''
        checklist.updated = timezone.now()
        checklist.save()
        journal.record(OperationKind.CHECKLIST, identity, f'liste « {checklist.name} » rouverte (départ annulé)',
                       checklist=checklist.id)
    return checklist


def _require_return(checklist: Checklist) -> None:
    if checklist.status != ChecklistStatus.VALIDATED:
        raise ValueError("Pas de retour à faire : la liste n'est pas sortie" if checklist.status == ChecklistStatus.DRAFT
                         else 'Retour déjà clos')


def return_scan(checklist: Checklist, user: Secouristes, iid: str = '', lot_id: str = '') -> str:
    """Retour : un item sorti avec la liste revient tout de suite dans le rangement du stock d'ou il est sorti (le stock
    sans rangement s'il n'etait pas range) ; l'etiquette d'un lot de la liste le note rentre."""
    _require_return(checklist)
    identity = identity_of(user)
    with transaction.atomic():
        back = [scan for scan in checklist.scans.all() if scan.phase == ChecklistScan.BACK]
        if lot_id:
            out = {scan.lot_id: scan.lot for scan in _out_scans(checklist) if scan.lot_id}
            name = out[lot_id].name if lot_id in out else ''
            lots = [out[lot_id]] if lot_id in out else []
            if not lots:  # lot de referentiel sans etiquette (B+, « Retour de ce lot » sur sa fiche) : ses sacs sortis
                unit = Lots.objects.select_related('lot_type').filter(id=lot_id).first()
                lots = [part for part in lot_parts(unit) if part.id in out] if unit else []
                name = unit.name if unit else ''
            if not lots:
                raise ValueError("Ce lot n'est pas sorti avec la liste")
            back_ids = {scan.lot_id for scan in back if scan.lot_id}
            todo = [lot for lot in lots if lot.id not in back_ids]
            if not todo:
                return f'{name} : déjà rentré'
            sealed = True
            for lot in todo:
                ChecklistScan.objects.create(checklist=checklist, lot=lot, phase=ChecklistScan.BACK, by=identity)
                if lot.is_sealed:
                    continue
                # le contenu a pu servir : verif recommandee (orange) jusqu'a la prochaine verif
                sealed = False
                now = timezone.now()
                lot.verif_recommended = True
                lot.back_from_list = checklist.name
                lot.restocked = now
                lot.restocked_by = identity
                lot.save(update_fields=['verif_recommended', 'back_from_list', 'restocked', 'restocked_by'])
            message = f'{name} : rentré, ' + ('toujours scellé' if sealed else 'vérif recommandée')
        else:
            out = next((scan for scan in _out_scans(checklist) if scan.item_id == iid), None)
            if out is None:
                raise ValueError("Cet item n'est pas sorti avec la liste")
            name = out.item.pack.item_type.name
            if any(scan.item_id == iid for scan in back):
                return f'{name} : déjà rentré'
            item = out.item
            place = item.location
            if item.status in (ItemStatus.OUT, ItemStatus.MISSING) or item.location_id is None:
                # retour a sa place : le rangement d'ou il est sorti, ou le stock s'il n'etait pas range
                place = services.return_to_origin([iid], identity, SeenWhile.CHECKLIST).get(iid)
            ChecklistScan.objects.create(checklist=checklist, item=item, phase=ChecklistScan.BACK, by=identity)
            message = f'{name} : à ranger dans {place.name}' if place else f'{name} : remis en stock'
        checklist.updated = timezone.now()
        checklist.save(update_fields=['updated'])
    return message


def _return_left(checklist: Checklist) -> Any:
    """Liste sortie (retour a scanner) : ce que « Clôturer le retour » laisse de cote. Lots sortis et pas
    rescannes, non scelles (ils passent en vérif recommandee), consommables encore
    sortis (comptes utilises), non consommables encore sortis (ils rentreront quand on les reverra)."""
    back = [scan for scan in checklist.scans.all() if scan.phase == ChecklistScan.BACK]
    back_lots = {scan.lot_id for scan in back if scan.lot_id}
    back_items = {scan.item_id for scan in back if scan.item_id}
    out = _out_scans(checklist)
    lots = list({scan.lot_id: scan.lot for scan in out if scan.lot_id and scan.lot_id not in back_lots
                 and scan.lot.active and not scan.lot.is_sealed}.values())
    missing = [scan.item for scan in out if scan.item_id and scan.item_id not in back_items]
    used = [item for item in missing if item.status == ItemStatus.OUT and item.pack.item_type.consumable]
    still_out = [item for item in missing if item.status == ItemStatus.OUT and not item.pack.item_type.consumable]
    return back, lots, used, still_out


def return_preview(checklist: Checklist) -> dict[str, Any]:
    """Pour la fenetre « Clôturer le retour ? » (web et poste) : noms de ce qui n'est pas rentre et ce qui en sera fait."""
    back, lots, used, still_out = _return_left(checklist)
    return {'back': len(back), 'lots': [lot.name for lot in lots],
            'used': [item.pack.item_type.name for item in used],
            'still_out': [item.pack.item_type.name for item in still_out]}


def lot_return(lot: Lots, user: Secouristes) -> tuple[str, Checklist]:
    """Fiche du lot, bouton « Retour de ce lot » : le lot parti avec une liste sortie (lui ou le lot au-dessus avec
    lequel il est parti) est scanne rentre sur cette liste, comme au retour par la liste (vérif recommandee s'il
    n'est pas scelle : son contenu a pu servir pendant le poste)."""
    gone = lot_gone_with(lot)
    if gone is None:
        raise ValueError(f"{lot.name} n'est pas parti avec une liste")
    parent, checklist = gone
    message = return_scan(checklist, user, lot_id=parent.id)
    _, lots, used, still_out = _return_left(checklist)
    if not (lots or used or still_out):  # tout est rentre : le retour de la liste est clos d'office
        close_return(checklist, user)
        message += '. Tout est rentré : liste close'
    return message, checklist


def close_return(checklist: Checklist, user: Secouristes) -> dict[str, list[str]]:
    """Retour clos : les lots pas rescannes (non scelles) passent en vérif recommandee (leur contenu a pu servir),
    les consommables sortis et pas rentres sont comptes utilises, les non consommables restent sortis (ils rentreront
    quand on les reverra). La liste ne sert plus."""
    _require_return(checklist)
    identity = identity_of(user)
    now = timezone.now()
    with transaction.atomic():
        back, lots, used, still_out = _return_left(checklist)
        for lot in lots:
            if lot.verif_recommended:
                continue  # deja recommandee : sa raison reste
            lot.verif_recommended = True
            lot.back_from_list = checklist.name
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
        checklist.status = ChecklistStatus.RETURNED
        checklist.returned = now
        checklist.returned_by = identity
        checklist.updated = now
        checklist.save()
        journal.record(OperationKind.CHECKLIST, identity,
                       f'retour de la liste « {checklist.name} » : {journal.plural(len(back), "rentré")}, '
                       f'{journal.plural(len(used), "utilisé")}',
                       at=now, checklist=checklist.id, items=[item.iid for item in used])
    return {'used': [item.iid for item in used], 'still_out': [item.iid for item in still_out],
            'lots': [lot.id for lot in lots]}


def _scan_dict(scan: ChecklistScan) -> dict[str, Any]:
    data: dict[str, Any] = {'phase': scan.phase, 'at': _date(scan.at), 'by': identity_name(scan.by)}
    if scan.item_id:
        item = scan.item
        data.update({'iid': item.iid, 'type': item.pack.item_type_id, 'type_name': item.pack.item_type.name,
                     'peremption': _date(item.pack.peremption), 'status': item.status,
                     'consumable': item.pack.item_type.consumable})
    else:
        data.update({'lot': scan.lot_id, 'lot_name': scan.lot.name, 'verif_recommended': needs_verif(scan.lot)})
    return data


def _unit_dict(unit: Lots, unit_scans: list[ChecklistScan], back_lots: set[str]) -> dict[str, Any]:
    """Lot pris pour une ligne « n'importe quel lot » : le scan de son etiquette, ou pour un lot de referentiel sans
    etiquette (B+) ses sacs scannes et ceux qui restent (`missing`), `returned` quand tous sont rentres."""
    if len(unit_scans) == 1 and unit_scans[0].lot_id == unit.id:
        data = _scan_dict(unit_scans[0])
        data['returned'] = unit.id in back_lots
        return data
    scanned = {scan.lot_id: scan for scan in unit_scans}
    parts = lot_parts(unit)
    first = min(unit_scans, key=lambda scan: scan.at)
    names = list(dict.fromkeys(identity_name(scan.by) for scan in unit_scans))
    return {'phase': first.phase, 'at': _date(first.at), 'by': ', '.join(name for name in names if name),
            'lot': unit.id, 'lot_name': unit.name,
            'verif_recommended': any(needs_verif(part) for part in parts if part.id in scanned),
            'parts': [{'lot': part.id, 'lot_name': part.name, 'scanned': part.id in scanned,
                       'returned': part.id in back_lots} for part in parts],
            'missing': [part.name for part in parts if part.id not in scanned and unit.id not in scanned],
            'returned': all(scan.lot_id in back_lots for scan in unit_scans)}


def needs_verif(lot: Lots) -> bool:
    """Lot en vérif recommandée (rentré d'un poste, marqué utilisé, réassorti...) : la liste propose de lancer sa vérif
    avant de partir. Jamais un lot scellé : son scellé intact suffit."""
    return bool(lot.verif_recommended and not lot.is_sealed)


# etats d'un lot qu'une vérif remet au vert : vérif recommandee (reassort, ouvert, rentre d'un poste, marque utilise),
# scelle ouvert (vérif complete avant le nouveau scelle) ; jamais verifie ou incomplet seulement pour un lot sans
# sous-lot (un sac) : un VPS jamais verifie a son niveau ne cache pas les sacs a verifier
VERIF_STATES = {'required', 'recommended', 'opened', 'list_back', 'used', 'seal_opened'}
LEAF_VERIF_STATES = {'never', 'incomplete'}


def _verif_skipped(lot: Lots) -> bool:
    """Lot qu'on ne verifie pas a part : lot de referentiel sans etiquette (B+) ou cache dans la cascade, valide par
    ses sacs ; on regarde ses sous-lots."""
    return services.virtual_lot(lot) or services.hidden_in_verif(lot)


def _verif_targets(lot: Lots, states: dict[str, dict[str, str]]) -> list[Lots]:
    """Lots a verifier avant de partir avec `lot` : lui-meme s'il a besoin d'une vérif (une seule vérif complete,
    sous-lots compris), sinon ceux de ses sous-lots qui en ont besoin (sac de soin et sac O2 marques utilises d'un VPS).
    Jamais un lot scelle ni ce qu'il contient : son scelle intact suffit."""
    if not lot.active or lot.is_sealed or lot.lot_type.storage:
        return []
    code = states[lot.id]['code']
    if not _verif_skipped(lot) and (code in VERIF_STATES or (code in LEAF_VERIF_STATES and not lot.children_in_order)):
        return [lot]
    targets = []
    for child in lot.children_in_order:
        targets += _verif_targets(child, states)
    return targets


def _list_roots(checklist: Checklist, lines: list[ChecklistLine], scans: list[ChecklistScan]
               ) -> list[tuple[Lots | None, bool]]:
    """Lots qu'on prend avec la liste, dans son ordre : les lots fixes (pris ou non) et les lots au choix deja pris,
    avec `taken` (etiquette scannee, ou tous ses sacs pour un B+)."""
    scanned = {scan.lot_id for scan in scans if scan.lot_id}
    units = lot_type_units(lines, scans)
    roots = []
    for line in lines:
        if line.lot_id and line.lot.active:
            parts = lot_parts(line.lot)
            roots.append((line.lot, line.lot_id in scanned or all(part.id in scanned for part in parts)))
        for unit, unit_scans in units.get(line.id, []):
            roots.append((unit, unit_complete(unit, unit_scans)))
    return roots


def verif_rows(checklist: Checklist, save: bool = True) -> list[dict[str, Any]]:
    """Cases « Vérif <lot> » d'une liste a preparer, en haut, avant « Prendre <lot> » : pour chaque lot de la liste,
    lui-meme s'il a besoin d'une vérif complete, sinon chacun de ses sous-lots qui en a besoin (Hippolyte,
    2026-11-16). Une case se coche quand son lot redevient vert apres sa vérif : les lots vus sont retenus
    (Checklist.verif_lots) pour que la case reste, cochee, une fois la vérif faite. Rien pour un modele ou une liste
    sortie."""
    if checklist.is_template or checklist.status != ChecklistStatus.DRAFT:
        return []
    lines = list(checklist.lines.select_related('lot__lot_type', 'lot__parent__lot_type', 'item_type').order_by('position'))
    roots = _list_roots(checklist, lines, _out_scans(checklist))
    if not roots:
        return []
    today = timezone.localdate()
    seen = set(checklist.verif_lots or [])
    rows, added, listed = [], [], set()
    for root, taken in roots:
        tree = root.descendants()
        by_parent: dict[str | None, list[Lots]] = {}
        for lot in tree:
            by_parent.setdefault(lot.parent_id, []).append(lot)
        for lot in tree:
            lot.children_in_order = by_parent.get(lot.id, [])
        states = {lot.id: _lot_core(lot, today)['state'] for lot in tree}
        needed = {lot.id for lot in _verif_targets(root, states)}
        chosen: list[str] = []
        checked: list[str] = []
        for lot in tree:
            if lot.id in listed or not (lot.id in needed or lot.id in seen):
                continue
            # un lot au-dessus a sa case (vérif complete du VPS) : pas de case pour ses sacs, sauf un sac a verifier
            # de nouveau sous un VPS deja verifie
            above = {parent.id for parent in lot.ancestors()}
            if above & set(chosen):
                continue
            state = states[lot.id]
            # deja vu : sa case reste, cochee, une fois le lot vert (verifie, ou a sceller apres sa vérif) ; ni a
            # verifier ni vert (signale inutilisable...), elle s'en va
            done = lot.id not in needed and (state['kind'] == 'ok' or state['code'] == 'must_seal')
            if lot.id not in needed and (not done or _verif_skipped(lot) or above & set(checked)):
                continue
            (checked if done else chosen).append(lot.id)
            listed.add(lot.id)
            if lot.id not in seen:
                added.append(lot.id)
            rows.append({'lot': lot.id, 'lot_name': lot.name, 'lot_type_name': lot.lot_type.name,
                         'root': root.id, 'root_name': root.name, 'taken': taken, 'done': done, 'state': state})
    if added and save:
        Checklist.objects.filter(id=checklist.id).update(verif_lots=[*(checklist.verif_lots or []), *added])
        checklist.verif_lots = [*(checklist.verif_lots or []), *added]
    return rows


def available_lots(codes: list[str], checklist: Checklist | None = None, limit: int = 8) -> list[dict[str, Any]]:
    """Lots qu'on peut prendre pour une ligne « n'importe quel lot de ce type » : ni fixes ailleurs, ni pris par une
    autre liste, les valides en premier (nom, etat)."""
    today = timezone.localdate()
    rows = []
    for lot in Lots.objects.select_related('lot_type', 'parent__lot_type').filter(active=True, lot_type_id__in=codes):
        if fixed_choice(lot) or lot_taken_by(lot, checklist) is not None:
            continue
        state = _lot_core(lot, today)['state']
        rows.append({'id': lot.id, 'name': lot.name, 'state': state})
    order = {'ok': 0, 'warn': 1, 'bad': 2}
    rows.sort(key=lambda row: (order[row['state']['kind']], row['name'].lower()))
    return rows[:limit]


def departure_lines(lot_type: LotType) -> list[dict[str, Any]]:
    """Lignes d'une liste de depart pour un type de lot : un lot de ce type s'il en existe (on prend le lot entier,
    ses sous-lots avec lui ; un lot C scelle pret au depart), sinon son contenu : ses lots exiges (n'importe quel lot
    d'un type accepte), ses rangements s'ils portent sa liste, sinon les items de sa liste (les items a cocher en
    taches)."""
    if lot_type.lots_set.filter(active=True).exists():
        # B+ (referentiel sans etiquette) : un sac de soin et un sac O2 au choix
        parts = referentiel_parts(lot_type)
        return ([{'lot_types': [part.type], 'quantity': count} for part, count in parts] if parts
                else [{'lot_types': [lot_type.type], 'quantity': 1}])
    lines = [{'lot_types': list(slot.accepted), 'quantity': slot.quantity}
             for slot in lot_type.slots.all() if not slot.optional]
    rangements = list(lot_type.rangements.filter(archived=False, storage=False).order_by('name'))
    if lot_type.referentiel and rangements:
        lines += [{'lot_types': [rangement.type], 'quantity': 1} for rangement in rangements]
    else:
        for requirement in services.ordered_requirements(lot_type):
            if requirement.optional:
                continue
            if requirement.item_type.physical:
                lines.append({'type': requirement.item_type_id, 'quantity': requirement.quantity})
            else:
                lines.append({'task': f'{requirement.quantity} × {requirement.item_type.name}'})
    return lines


def departure(user: Secouristes, lot_type: LotType) -> Checklist:
    """« Partir avec » : liste a preparer generee depuis un type de lot, a l'utilisateur (secouristes compris : ils
    ne creent pas d'autres listes), qui y est attribue."""
    if lot_type.archived or lot_type.storage:
        raise ValueError(f'{lot_type.name} : on ne part pas avec ce type de lot')
    lines = departure_lines(lot_type)
    if not lines:
        raise ValueError(f"{lot_type.name} n'a ni lot, ni lots exigés, ni contenu : rien à prendre")
    name = f"Départ {lot_type.name} du {timezone.localtime().strftime('%d/%m')}"
    with transaction.atomic():
        checklist = Checklist.objects.create(name=name[:80], owner=user)
        set_lines(checklist, lines)
        checklist.members.add(user)
    journal.record(OperationKind.CHECKLIST, identity_of(user), f'liste « {checklist.name} » créée (départ)',
                   checklist=checklist.id)
    return checklist


def departure_blocked() -> dict[str, str]:
    """Lots qu'on ne peut pas cocher sur la page « Départ » : {id: raison} pour les lots deja pris par une liste (a
    preparer ou sortie) et les sous-lots qui tiennent une place fixe dans leur lot (on part avec le lot entier)."""
    blocked = {}
    scanned = (ChecklistScan.objects.filter(phase=ChecklistScan.OUT, lot__isnull=False,
                                            checklist__status__in=(ChecklistStatus.DRAFT, ChecklistStatus.VALIDATED))
               .values_list('lot_id', flat=True).distinct())
    for lot in Lots.objects.filter(id__in=list(scanned), active=True):
        other = lot_taken_by(lot)
        if other is not None:
            blocked[lot.id] = (f'En poste avec « {other.name} »' if other.status == ChecklistStatus.VALIDATED
                               else f'Pris pour « {other.name} »')
            unit = lot_unit(lot)
            if unit.id != lot.id:  # un sac pris : son B+ (lot de referentiel sans etiquette) aussi
                blocked.setdefault(unit.id, blocked[lot.id])
    taken = dict(blocked)
    for lot in Lots.objects.select_related('parent__lot_type').filter(active=True, parent__isnull=False):
        if lot.id in blocked:
            continue
        parent = next((parent for parent in lot.ancestors() if parent.id in taken), None)
        if parent is not None:  # pris avec son lot
            blocked[lot.id] = taken[parent.id]
        elif services.fixed_place(lot):
            blocked[lot.id] = f'Part avec {lot.parent.name}'
    return blocked


def lot_gone_with(lot: Lots) -> tuple[Lots, Checklist] | None:
    """Lot en poste : (lot parti, liste sortie) si lui ou un lot au-dessus de lui est parti avec une liste validee
    (sortie) dont le retour ne l'a pas encore scanne ; None sinon."""
    for gone in [lot, *lot.ancestors()]:
        other = lot_taken_by(gone)
        if other is not None and other.status == ChecklistStatus.VALIDATED:
            return gone, other
    return None


def lots_out() -> dict[str | None, str]:
    """État des lots : {id du lot: nom de la liste} pour les lots partis avec une liste sortie et pas encore rentres
    (sans leurs sous-lots : le front les deduit de l'arborescence)."""
    out = {}
    scans = (ChecklistScan.objects.filter(lot__isnull=False, checklist__status=ChecklistStatus.VALIDATED)
             .select_related('checklist').order_by('at'))
    back = {(scan.checklist_id, scan.lot_id) for scan in scans if scan.phase == ChecklistScan.BACK}
    for scan in scans:
        if scan.phase == ChecklistScan.OUT and (scan.checklist_id, scan.lot_id) not in back:
            out[scan.lot_id] = scan.checklist.name
    # B+ (lot de referentiel sans etiquette) dont tous les sacs sont en poste : en poste aussi
    for lot in Lots.objects.select_related('lot_type', 'parent__lot_type').filter(id__in=list(out), active=True):
        unit = lot_unit(lot)
        if unit.id != lot.id and unit.id not in out and all(part.id in out for part in lot_parts(unit)):
            out[unit.id] = out[lot.id]
    return out


def lot_departure(lot: Lots) -> dict[str, Any]:
    """Fiche du lot, bouton « Partir avec ce lot » (memes regles que departure_lots) : {"blocked": raison si on ne
    peut pas partir avec ce lot seul ('' si on peut), "list": liste qui l'a pris (lui ou un lot au-dessus) ou None}.
    Pris par une liste a preparer : le bouton ouvre la liste (« Continuer le départ ») ; parti avec une liste sortie
    (`out`) : le bouton devient « Retour de ce lot » (`gone` : le lot parti, lui ou un lot au-dessus)."""
    gone = lot_gone_with(lot)
    if gone is not None:
        parent, checklist = gone
        return {'blocked': f'Parti avec « {checklist.name} »',
                'list': {'id': checklist.id, 'name': checklist.name, 'out': True,
                         'gone': {'id': parent.id, 'name': parent.name}}}
    for taken in [lot, *lot.ancestors()]:
        other = lot_taken_by(taken)
        if other is not None:
            return {'blocked': f'Pris pour « {other.name} »',
                    'list': {'id': other.id, 'name': other.name, 'out': False}}
    if not lot.active or lot.lot_type.storage:
        return {'blocked': 'Pas de départ avec ce lot', 'list': None}
    if services.fixed_place(lot):
        return {'blocked': f'Part avec {lot.parent.name}', 'list': None}
    return {'blocked': '', 'list': None}


def departure_lots(user: Secouristes, lot_ids: list[str]) -> Checklist:
    """Page « Départ » : liste a preparer avec les lots coches (un sous-lot coche avec son lot part avec lui), a
    l'utilisateur (secouristes compris), qui y est attribue ; on scanne ensuite l'etiquette de chaque lot."""
    ids = [str(lot_id) for lot_id in (lot_ids or []) if lot_id]
    if not ids:
        raise ValueError('Cochez au moins un lot')
    if len(ids) > 50:
        raise ValueError('Trop de lots pour une liste (50 au plus)')
    lots = {lot.id: lot for lot in Lots.objects.select_related('lot_type', 'parent__lot_type').filter(id__in=ids)}
    # un sac d'un B+ de referentiel (sans etiquette) coche : le B+ entier (separable ensuite par la croix du sac dans
    # la liste, remove_part)
    for lot_id, lot in list(lots.items()):
        if lot.active and lot_unit(lot).id != lot.id:
            unit = lot_unit(lot)
            lots[lot_id] = unit
            lots.setdefault(unit.id, unit)
    chosen: list[Lots] = []
    for lot_id in dict.fromkeys(ids):
        lot = lots.get(lot_id)
        if lot is None or not lot.active:
            raise ValueError(f'Lot inconnu ou archivé : {lot_id}')
        if any(row.id == lot.id for row in chosen):
            continue
        if lot.lot_type.storage:
            raise ValueError(f'{lot.name} est un rangement du stock : on ne part pas avec')
        if any(parent.id in lots for parent in lot.ancestors()):
            continue  # part avec son lot
        if services.fixed_place(lot):
            raise ValueError(f'{lot.name} est rangé pour de bon dans {lot.parent.name} : partez avec {lot.parent.name}')
        for taken in [lot, *lot.ancestors()]:
            other = lot_taken_by(taken)
            if other is not None:
                raise ValueError(f'{lot.name} : déjà pris pour la liste « {other.name} »')
        chosen.append(lot)
    names = ', '.join(lot.name for lot in chosen)
    name = f"Départ du {timezone.localtime().strftime('%d/%m')} : {names}"
    if len(name) > 80:
        name = name[:79] + '…'
    with transaction.atomic():
        checklist = Checklist.objects.create(name=name, owner=user)
        set_lines(checklist, [{'lot': lot.id} for lot in chosen])
        checklist.members.add(user)
    journal.record(OperationKind.CHECKLIST, identity_of(user), f'liste « {checklist.name} » créée (départ)',
                   checklist=checklist.id)
    return checklist


def checklist_dict(checklist: Checklist, user: Secouristes | None = None, full: bool = True) -> dict[str, Any]:
    owner = checklist.owner
    data = {
        'id': checklist.id,
        'name': checklist.name,
        'note': checklist.note,
        'owner': owner.matricule,
        'owner_name': identity_name(format_identity_verified(owner.matricule)),
        'template': checklist.is_template,
        'status': checklist.status,
        'status_label': 'Modèle' if checklist.is_template else 'Terminée' if (
            checklist.status == ChecklistStatus.RETURNED and not _out_scans(checklist)) else 'Validée' if (
            checklist.status == ChecklistStatus.RETURNED
            and not any(scan.phase == ChecklistScan.BACK for scan in checklist.scans.all())) else checklist.get_status_display(),
        'went_out': bool(_out_scans(checklist)),
        'date': checklist.date.isoformat() if checklist.date else '',
        'created': _date(checklist.created),
        'updated': _date(checklist.updated),
        'validated': _date(checklist.validated),
        'validated_by': identity_name(checklist.validated_by),
        'returned': _date(checklist.returned),
        'returned_by': identity_name(checklist.returned_by),
        'url': public_url('liste', id=checklist.id),
        'can_edit': bool(user and can_edit(checklist, user)),
        'can_duplicate': bool(user and can_make_lists(user)),
        'can_reopen': bool(user and can_reopen(checklist, user)),
        'source': checklist.source_id,
    }
    rows, complete = progress(checklist)
    data['line_count'] = len(rows)
    data['done_count'] = sum(1 for line, done in rows if line_amount(line, done) >= line.quantity)
    data['complete'] = complete
    if not full:
        return data
    back = [scan for scan in checklist.scans.all() if scan.phase == ChecklistScan.BACK]
    back_lots = {scan.lot_id for scan in back if scan.lot_id}
    units = lot_type_units([line for line in checklist.lines.all()], _out_scans(checklist))
    lines = []
    for line, done in rows:
        row = {'id': line.id, 'quantity': line.quantity, 'scanned': line_amount(line, done)}
        if line.task:
            row.update({'kind': 'task', 'task': line.task, 'scans': [], 'done': _date(line.done),
                        'done_by': identity_name(line.done_by), 'back': 0})
            lines.append(row)
            continue
        if line.lot_types:
            names = dict(LotType.objects.filter(type__in=line.lot_types).values_list('type', 'name'))
            label = ' ou '.join(names.get(code, code) for code in line.lot_types)
            taken = units.get(line.id, [])
            row['scans'] = [_unit_dict(unit, unit_scans, back_lots) for unit, unit_scans in taken]
            row.update({'kind': 'lot_type', 'lot_types': list(line.lot_types), 'type_name': label,
                        'back': sum(1 for unit, unit_scans in done
                                    if all(scan.lot_id in back_lots for scan in unit_scans))})
            if checklist.status == ChecklistStatus.DRAFT and not checklist.is_template:
                row['available'] = available_lots(line.lot_types, checklist)
            lines.append(row)
            continue
        row['scans'] = [_scan_dict(scan) for scan in done]
        if line.lot_id:
            part_of = getattr(line, 'part_of', None)
            row.update({'kind': 'lot', 'lot': line.lot_id, 'lot_name': line.lot.name,
                        'lot_type_name': line.lot.lot_type.name, 'verif_recommended': needs_verif(line.lot),
                        'back': line.lot_id in back_lots or (part_of is not None and part_of.id in back_lots)})
            if part_of is not None:  # sac d'un lot de referentiel sans etiquette (B+) : coche a part
                row.update({'part_of': part_of.id, 'part_of_name': part_of.name,
                            'part_of_type_name': part_of.lot_type.name})
        else:
            row.update({'kind': 'type', 'type': line.item_type_id, 'type_name': line.item_type.name,
                        'back': line_amount(line, [scan for scan in back if scan.item_id and any(
                            scan.item_id == out.item_id for out in done)])})
            if line.item_type.is_unit_group:
                # ligne d'un type parent (« 200 mL de sérum phy », « 4 bandes ») : quantites en unites (en items sans
                # unite), n'importe quel sous-type
                row.update({'is_group': True, 'unit': line.item_type.unit, 'subtypes': [
                    {'type': sub.type, 'type_name': sub.name, 'fills': sub.fills}
                    for sub in line.item_type.subtypes.filter(archived=False).order_by('-fills', 'name')]})
        lines.append(row)
    data['lines'] = lines
    data['verifs'] = verif_rows(checklist)
    data['members'] = sorted(({'matricule': member.matricule,
                               'name': identity_name(format_identity_verified(member.matricule))}
                              for member in checklist.members.all()), key=lambda row: _fold(row['name']))
    data['back'] = [_scan_dict(scan) for scan in back]
    data['restock'] = restock_rows(checklist)
    if checklist.status == ChecklistStatus.VALIDATED and not checklist.is_template:
        data['return_preview'] = return_preview(checklist)
    return data


def visible(user: Secouristes, show: str = 'mine') -> QuerySet:
    """Listes affichees : les siennes et celles qui lui sont attribuees, les modeles (de tous, seulement dans l'onglet
    Modeles), ou toutes les listes ; modeles et toutes les listes pour les chefs, la gestion et les admins. Les
    modeles ne sont ni dans « Mes listes » ni dans « Toutes ». « assigned » : celles qui lui sont attribuees (members)
    et pas encore rentrees, pour la page « Départ » du web."""
    queryset = Checklist.objects.select_related('owner').prefetch_related(
        'lines__lot', 'lines__item_type', 'scans__item__pack__item_type', 'scans__lot')
    if show == 'templates':
        return queryset.filter(is_template=True) if can_make_lists(user) else queryset.none()
    queryset = queryset.filter(is_template=False)
    if show == 'assigned':  # page « Départ » : listes attribuees (members), pas encore rentrees
        return queryset.filter(members=user, status__in=(ChecklistStatus.DRAFT, ChecklistStatus.VALIDATED)).distinct()
    if show == 'all' and can_make_lists(user):
        return queryset
    return queryset.filter(Q(owner=user) | Q(members=user)).distinct()
