# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          restock_notes.py
#       -\-    _|__
#        |\___/  . \        Created on 29 Nov. 2026 at 19:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Reassort a faire : le materiel consomme en poste, note au fur et a mesure par les secouristes (« Noter le
réassort »), lot par lot, puis remis dans le lot a la fin du poste (« Faire le réassort »).

- La liste d'un lot (RestockNote, une ligne par type d'item) est partagee : chaque secouriste connecte y ajoute ce
  qu'il a utilise. Les fronts connectes (web, poste) la suivent en direct par le WebSocket /ws/restock : le serveur
  signale chaque changement ({"type": "changed", "lots": [ids]}), le front relit le lot par l'API habituelle.
- Un lot avec une liste passe en orange « Réassort à faire » (le rouge l'emporte toujours : il exige une vérif
  complete). Pas de liste pour un rangement du stock, ni pour un lot scelle (il faudrait d'abord ouvrir le scelle).
- Pendant une vérif en cours du lot (ou d'un lot qui le contient), pas de reassort : la vérif s'en charge. Le
  WebSocket diffuse aussi les vérifs en cours ({"type": "verifs", "verifs": [{"lots": [ids], "who"}]}) pour que
  l'ecran d'un lot le dise. Fin de vérif : complete, la liste est videe ; incomplete, elle est remplacee par ce qui
  manque (after_verif).
- Faire le reassort (finish) : on scanne chaque item remis. Un item d'un type note va dans le lot (ou le sous-lot) qui
  l'a note ; un item non note va dans le lot comme d'habitude. Les items consommes (notes) sont retires du lot,
  comptes utilises ; ce qui n'a pas pu etre remis (plus rien dans le stock) reste sur la liste. Le lot suit ensuite la
  regle habituelle du reassort (services.apply_restock : vérif recommandee, ou credit de confiance).

Messages (JSON, trames texte) :
  serveur -> front : {"type": "hello"}, {"type": "changed", "lots": [ids]}, {"type": "verifs", "verifs": [...]},
                     {"type": "pong"}
  front -> serveur : {"type": "ping"} toutes les 15 s
"""

from __future__ import annotations

import json
import logging
import threading
from collections import defaultdict
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from django.db import transaction
from django.utils import timezone

from . import journal, movements
from .models import (ItemMovement, Items, ItemStatus, ItemType, Lots, MovementKind, Operation, OperationKind, RestockNote,
                     SeenWhile)
from .remote_scanner import WebSocketClosed

if TYPE_CHECKING:
    from datetime import datetime

    from .remote_scanner import WebSocket

logger = logging.getLogger(__name__)

MAX_QUANTITY = 999
UNDO_MINUTES = 5      # un secouriste peut retirer ses propres ajouts de moins de 5 min (erreur de saisie)
UNDO_REFUSED = ("Pour retirer du matériel noté, faites le réassort : scannez ce que vous remettez dans le lot. "
                f"Le « − » n'annule que vos propres ajouts des {UNDO_MINUTES} dernières minutes.")
CONFIRM_UNDO = ("Ce n'est pas un de vos ajouts des 5 dernières minutes (pour un secouriste, le « − » serait grisé). "
                "Retirer quand même ?")
USAGE_DAYS = 365      # consommation comptee pour l'ordre du materiel le plus utilise
USAGE_TOP = 40        # types gardes par lot
USAGE_EVERY = 86400   # recalcul quotidien (et au demarrage)


class NotesWatchers:
    """Fronts connectes en direct aux listes de reassort (et aux vérifs en cours)."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.sockets: set[WebSocket] = set()
        self.verifs: list[dict[str, Any]] = []  # dernieres vérifs en cours diffusees

    def run(self, websocket: WebSocket) -> None:
        with self.lock:
            self.sockets.add(websocket)
            verifs = list(self.verifs)
        try:
            websocket.send_json({'type': 'hello'})
            websocket.send_json({'type': 'verifs', 'verifs': verifs})
            while True:
                try:
                    message = json.loads(websocket.receive())
                except ValueError:
                    continue
                if isinstance(message, dict) and message.get('type') == 'ping':
                    websocket.send_json({'type': 'pong'})
        except WebSocketClosed:
            pass
        finally:
            with self.lock:
                self.sockets.discard(websocket)

    def send(self, message: dict[str, Any]) -> None:
        with self.lock:
            sockets = list(self.sockets)
        for websocket in sockets:
            try:
                websocket.send_json(message)
            except Exception:  # connexion morte : run() la retire a sa fermeture
                logger.debug('restock: envoi impossible', exc_info=True)

    def changed(self, lot_ids: list[str]) -> None:
        """Liste de reassort modifiee : signalee apres l'ecriture en base (le front relit le lot)."""
        ids = sorted(set(lot_ids))
        if ids:
            transaction.on_commit(lambda: self.send({'type': 'changed', 'lots': ids}))

    def live_changed(self, verifs: list[dict[str, Any]]) -> None:
        """Vérifs en cours (live.LiveHub) : diffusees quand elles changent."""
        with self.lock:
            if verifs == self.verifs:
                return
            self.verifs = verifs
        self.send({'type': 'verifs', 'verifs': verifs})


hub = NotesWatchers()


# -- vérifs en cours ---------------------------------------------------------------------------------------------------

def live_verifs() -> list[dict[str, Any]]:
    """Vérifs en cours (suivi en direct) : [{"lots": ids des lots verifies, "who"}]. Un ecran de reassort publie
    aussi son etat (vérif lancee pour un reassort) : il n'est pas une vérif."""
    from .live import hub as live_hub
    return live_hub.verifying()


def verif_on(lot: Lots) -> str | None:
    """Qui verifie ce lot en ce moment (vérif en cours du lot ou d'un lot qui le contient), None sinon."""
    verifs = live_verifs()
    if not verifs:
        return None
    ids = {lot.id} | {parent.id for parent in lot.ancestors()}
    for verif in verifs:
        if ids & set(verif['lots']):
            return verif['who'] or 'un secouriste'
    return None


# -- liste -------------------------------------------------------------------------------------------------------------

def update_usage() -> int:
    """Materiel le plus utilise de chaque lot (Lots.restock_usage) : items sortis du lot comme utilises (absences non
    annulees, reassorts notes compris) sur USAGE_DAYS jours. Renvoie le nombre de lots mis a jour."""
    from django.db.models import Count
    since = timezone.now() - timedelta(days=USAGE_DAYS)
    counts: defaultdict[str, dict[str, int]] = defaultdict(dict)
    rows = (ItemMovement.objects.filter(kind=MovementKind.USED, cancelled__isnull=True, at__gte=since,
                                        from_lot__isnull=False)
            .values('from_lot_id', 'item_type_id').annotate(n=Count('id')))
    for row in rows:
        counts[row['from_lot_id']][row['item_type_id']] = row['n']
    changed: list[Lots] = []
    for lot in Lots.objects.only('id', 'restock_usage'):
        usage = dict(sorted(counts.get(lot.id, {}).items(), key=lambda pair: (-pair[1], pair[0]))[:USAGE_TOP])
        if usage != (lot.restock_usage or {}):
            lot.restock_usage = usage
            changed.append(lot)
    if changed:
        Lots.objects.bulk_update(changed, ['restock_usage'], batch_size=200)
    return len(changed)


def usage_loop() -> None:
    """Thread du serveur (manage.py serve) : update_usage au demarrage, puis une fois par jour."""
    from django.db import close_old_connections
    stop = threading.Event()
    while True:
        try:
            update_usage()
        except Exception:  # noqa: BLE001 (un echec ne doit pas arreter le thread : on reessaie demain)
            logger.exception("Ordre du matériel le plus utilisé : échec du calcul")
        finally:
            close_old_connections()
        stop.wait(USAGE_EVERY)


def usage_of(lot: Lots) -> dict[str, int]:
    """Materiel le plus utilise du lot et de ses sous-lots, additionne."""
    total: defaultdict[str, int] = defaultdict(int)
    for sub in lot.descendants():
        for code, count in (sub.restock_usage or {}).items():
            total[code] += int(count)
    return dict(total)


def note_rows(notes: list[RestockNote]) -> list[dict[str, Any]]:
    """Lignes d'une liste de reassort (item_type charge), dans l'ordre des noms."""
    from .serializers import _date, _who
    return [{'type': note.item_type_id, 'type_name': note.item_type.name, 'quantity': note.quantity,
             'from_verif': note.from_verif, 'by': _who(note.by), 'at': _date(note.updated)}
            for note in sorted(notes, key=lambda row: (row.item_type.name.lower(), row.item_type_id))]


def lot_notes(lot: Lots) -> list[dict[str, Any]]:
    return note_rows(list(lot.restock_notes.select_related('item_type')))


def notes_by_lot(lot_ids: list[str]) -> dict[str, list[dict[str, Any]]]:
    grouped: defaultdict[str, list[RestockNote]] = defaultdict(list)
    for note in RestockNote.objects.select_related('item_type').filter(lot_id__in=lot_ids):
        grouped[note.lot_id].append(note)
    return {lot_id: note_rows(notes) for lot_id, notes in grouped.items()}


def edit_refusal(lot: Lots) -> str:
    """Pourquoi la liste de reassort de ce lot ne peut pas etre modifiee ('' si elle peut l'etre)."""
    if not lot.active:
        return f'{lot.name} est désactivé'
    if lot.lot_type.storage:
        return f"{lot.name} est un rangement du stock : pas de réassort à noter"
    if lot.is_sealed:
        return f"{lot.name} est scellé : scannez l'étiquette d'ouverture du scellé avant de noter ce qui a servi"
    who = verif_on(lot)
    if who:
        return f'Vérif en cours sur {lot.name} ({who}) : le réassort se fera pendant la vérif'
    return ''


class UndoRefused(ValueError):
    """« − » au-dela de ses propres ajouts recents : refuse (secouriste) ou a confirmer (gestion, admin)."""
    def __init__(self, message: str, needs_confirm: bool) -> None:
        super().__init__(message)
        self.needs_confirm = needs_confirm


def _recent(note: RestockNote | None, now: datetime) -> list[list[Any]]:
    """Changements de la ligne de moins de UNDO_MINUTES."""
    cutoff = (now - timedelta(minutes=UNDO_MINUTES)).isoformat()
    return [entry for entry in (note.recent if note is not None else []) or []
            if isinstance(entry, list) and len(entry) == 3 and str(entry[1]) >= cutoff]


def undoable(note: RestockNote | None, identity: str, now: datetime | None = None) -> int:
    """Items de la ligne que cette personne peut encore retirer : ses ajouts recents, moins ses retraits."""
    total = sum(int(entry[2]) for entry in _recent(note, now or timezone.now()) if entry[0] == identity)
    return max(0, min(total, note.quantity if note is not None else 0))


def set_note(lot: Lots, item_type: ItemType, quantity: int, identity: str, free: bool = False,
             confirmed: bool = False) -> None:
    """Quantite a reassortir d'un type dans le lot (0 : la ligne est retiree). Les items consommes suivent la
    quantite : en ajouter, c'est aussi des items consommes de plus a retirer du lot au reassort. Baisser la quantite
    n'est permis que sur ses propres ajouts recents : une erreur de saisie se corrige tout de suite ; du materiel
    remis passe par le reassort scanne, pas par le « − ». free (gestion, admin) : permis, mais confirme (confirmed)."""
    refusal = edit_refusal(lot)
    if refusal:
        raise ValueError(refusal)
    if item_type.archived:
        raise ValueError(f'{item_type.name} est archivé')
    quantity = max(0, min(MAX_QUANTITY, int(quantity)))
    now = timezone.now()
    with transaction.atomic():
        note = RestockNote.objects.select_for_update().filter(lot=lot, item_type=item_type).first()
        before = note.quantity if note is not None else 0
        if quantity < before and before - quantity > undoable(note, identity, now) and not (free and confirmed):
            raise UndoRefused(CONFIRM_UNDO if free else UNDO_REFUSED, needs_confirm=free)
        if quantity == 0:
            if note is not None:
                note.delete()
        else:
            if note is None:
                note = RestockNote(lot=lot, item_type=item_type, quantity=0, consumed=0)
            delta = quantity - note.quantity
            note.consumed = max(0, min(quantity, note.consumed + delta))
            note.quantity = quantity
            note.by = identity
            note.updated = now
            if delta:
                note.recent = [*_recent(note, now), [identity, now.isoformat(), delta]]
            note.save()
        hub.changed([lot.id])


def clear(lot: Lots) -> None:
    if RestockNote.objects.filter(lot=lot).delete()[0]:
        hub.changed([lot.id])


def after_verif(lot: Lots, requirements: list[dict[str, Any]], identity: str, now: datetime) -> None:
    """Vérif du lot enregistree : la liste est videe (vérif complete) ou remplacee par ce qui manque (vérif incomplete,
    plus fiable que ce qui avait ete note). Les manquants sont deja comptes par la vérif : rien a retirer au reassort."""
    missing: dict[str, int] = {}
    for row in requirements:
        if row.get('check') or row.get('optional'):
            continue  # items sans etiquette : pas de reassort a scanner ; le facultatif ne manque jamais
        lacking = row['required'] - row['present']
        if lacking <= 0:
            continue
        if row.get('suggest'):  # type a unites : le sous-type a proposer, en items
            missing[row['suggest']['type']] = missing.get(row['suggest']['type'], 0) + row['suggest']['count']
        elif not row.get('is_group'):
            missing[row['type']] = missing.get(row['type'], 0) + lacking
    had = RestockNote.objects.filter(lot=lot).exists()
    if not had and not missing:
        return
    RestockNote.objects.filter(lot=lot).delete()
    known = set(ItemType.objects.filter(type__in=list(missing)).values_list('type', flat=True))
    RestockNote.objects.bulk_create([
        RestockNote(lot=lot, item_type_id=type_id, quantity=min(count, MAX_QUANTITY), consumed=0, from_verif=True,
                    by=identity, updated=now)
        for type_id, count in missing.items() if type_id in known])
    hub.changed([lot.id])


# -- faire le reassort -------------------------------------------------------------------------------------------------

def _target(item: Items, lots: list[Lots], remaining: dict[tuple[str, str], int], needs: dict[str, set[str]]) -> Lots:
    """Lot ou va un item scanne pendant le reassort : celui qui a note son type (et en attend encore), sinon le lot
    (ou le sous-lot) ou son type manque, sinon le lot du reassort."""
    type_id = item.pack.item_type_id
    for lot in lots:
        if remaining.get((lot.id, type_id), 0) > 0:
            remaining[(lot.id, type_id)] -= 1
            return lot
    for lot in lots:
        if type_id in needs.get(lot.id, set()):
            return lot
    return lots[0]


def _left_after(rows: list[dict[str, Any]], type_id: str, seen: list[str], added: dict[str, int]) -> int | None:
    """Objets de `type_id` encore a remettre d'apres l'attendu du lot (lignes de requirements_status), une fois comptes
    les objets deja la scannes (`seen` : leurs types) et ceux ajoutes (`added` : par type) : 4 compresses attendues, 2
    notees, 3 deja la scannees : 1 ; 4 : 0. Type a unites (serum en mL rempli par des flacons de 10 mL) : en unites,
    converti en objets de ce type, arrondi au-dessus. None : pas d'attendu pour ce type (la liste notee seule)."""
    row = next((row for row in rows if row['type'] == type_id and not row.get('fills')), None) \
        or next((row for row in rows if row.get('fills') and type_id in row['fills']), None)
    if row is None:
        return None
    fills: dict[str, int] = row.get('fills') or {}

    def weight(code: str) -> int:
        return fills.get(code, 0) if fills else int(code == row['type'])
    have = sum(weight(code) for code in seen) + sum(weight(code) * count for code, count in added.items())
    per = weight(type_id) or 1
    return -(-max(0, row['required'] - have) // per)


def finish(root: Lots, iids: list[str], identity: str, declared: bool = False, debug: bool = False
           ) -> dict[str, Any]:
    """« Faire le réassort » de `root` (et de ses sous-lots) : range les items scannes la ou ils sont attendus,
    retire du lot les items consommes notes, et garde sur la liste ce qui n'a pas pu etre remis. Renvoie
    {"moved", "refused", "unknown", "present", "lots": [{"id", "name", "added", "consumed", "left"}]}. Les items
    scannes deja dans le lot (`present`) n'y bougent pas : on les a vus, ils ne sont jamais retires comme consommes."""
    from . import services
    who = verif_on(root)
    if who:
        raise ValueError(f'Vérif en cours sur {root.name} ({who}) : le réassort se fera pendant la vérif')
    now = timezone.now()
    today = timezone.localdate(now)
    lots = [lot for lot in root.descendants() if not lot.lot_type.storage and not lot.is_sealed]
    if root.lot_type.storage or not lots:
        raise ValueError(f"Pas de réassort pour {root.name}")
    ids = [lot.id for lot in lots]
    result: dict[str, Any] = {'moved': [], 'refused': [], 'unknown': [], 'present': [], 'lots': []}
    with transaction.atomic():
        notes = list(RestockNote.objects.select_for_update().select_related('item_type').filter(lot_id__in=ids))
        remaining = {(note.lot_id, note.item_type_id): note.quantity for note in notes}
        status = {lot.id: services.requirements_status(lot, today) for lot in lots}
        needs = {lot_id: {row['type'] for row in rows if row['present'] < row['required']} for lot_id, rows in status.items()}
        # attendus du lot : des objets deja la scannes en nombre suffisant reduisent le reassort (_left_after)
        required = {lot_id: [row for row in rows if not row.get('optional')] for lot_id, rows in status.items()}
        requested = list(dict.fromkeys(iids))
        items = {item.iid: item for item in Items.objects.select_related('pack__item_type').filter(iid__in=requested)}
        targets: defaultdict[str, list[str]] = defaultdict(list)
        by_id = {lot.id: lot for lot in lots}
        for iid in requested:
            item = items.get(iid)
            if item is None:
                result['unknown'].append(iid)
            elif item.location_id in by_id and item.status == ItemStatus.ACTIVE:
                result['present'].append(iid)  # deja dans le lot : rien a ranger, mais vu present
            else:
                targets[_target(item, lots, remaining, needs).id].append(iid)
        # scannes par erreur ou en passant (deja dans le lot) : notes vus, rien d'autre (le reassort n'est pas une vérif)
        present = [items[iid] for iid in result['present']]
        for item in present:
            item.missed_verifs = 0
            item.touch(identity, SeenWhile.ADD, now)
        services.save_items(present, ['missed_verifs', 'last_seen', 'last_seen_by', 'last_seen_while'])
        added: defaultdict[str, defaultdict[str, int]] = defaultdict(lambda: defaultdict(int))
        moved_iids: set[str] = set()
        for lot_id, lot_iids in targets.items():
            lot = by_id[lot_id]
            try:
                moved = services.move_items(lot_iids, lot, identity, SeenWhile.ADD, declared=declared, debug=debug,
                                            journal_extra={'noted_restock': True}, now=now)
            except ValueError as exc:
                result['refused'].extend({'iid': iid, 'reason': str(exc)} for iid in lot_iids)
                continue
            result['moved'].extend(moved['moved'])
            result['refused'].extend(moved['refused'])
            result['unknown'].extend(moved['unknown'])
            moved_iids.update(moved['moved'])
            for iid in moved['moved']:
                added[lot_id][items[iid].pack.item_type_id] += 1
        # items consommes : retires du lot (comptes utilises), le plus proche de sa peremption d'abord, jamais un item
        # scanne pendant le reassort (il est la : celui qui a ete utilise est forcement un autre)
        seen = moved_iids | set(result['present'])
        retired: defaultdict[str, list[Items]] = defaultdict(list)
        for note in notes:
            if note.consumed:
                old = list(Items.objects.select_related('pack__item_type').filter(
                    location_id=note.lot_id, pack__item_type_id=note.item_type_id, status=ItemStatus.ACTIVE)
                    .exclude(iid__in=seen).order_by('pack__peremption', 'iid'))
                old.sort(key=lambda item: (item.pack.peremption is None, item.pack.peremption or today, item.iid))
                retired[note.lot_id].extend(old[:note.consumed])
            note.consumed = 0
            done = added[note.lot_id].get(note.item_type_id, 0)
            note.quantity = max(0, note.quantity - done)
            seen_types = [items[iid].pack.item_type_id for iid in result['present'] if items[iid].location_id == note.lot_id]
            cap = _left_after(required.get(note.lot_id, []), note.item_type_id, seen_types, added[note.lot_id])
            if cap is not None:
                note.quantity = min(note.quantity, cap)
        gone = [item for rows in retired.values() for item in rows]
        if gone:
            ItemMovement.objects.bulk_create([movements.absence(item, now, identity) for item in gone])
            for item in gone:
                item.status = ItemStatus.MISSING
                item.missed_verifs = 1  # absence deja comptee : une vérif n'en ajoute pas une autre
            services.save_items(gone, ['status', 'missed_verifs'])
            for lot_id, rows in retired.items():
                journal.record(OperationKind.RESTOCK, identity,
                               f'utilisés en poste : {journal.types_summary(rows)}', lot=by_id[lot_id], at=now,
                               count=0, consumed=len(rows), items=journal.item_ids(rows), noted_restock=True)
        RestockNote.objects.filter(id__in=[note.id for note in notes if note.quantity <= 0]).delete()
        for note in notes:
            if note.quantity > 0:
                note.save(update_fields=['quantity', 'consumed'])
        left_by_lot: dict[str, int] = {}
        for lot in lots:
            count = sum(added[lot.id].values())
            left = sum(note.quantity for note in notes if note.lot_id == lot.id)
            left_by_lot[lot.id] = left
            if count or retired.get(lot.id) or any(note.lot_id == lot.id for note in notes):
                result['lots'].append({'id': lot.id, 'name': lot.name, 'added': count,
                                       'consumed': len(retired.get(lot.id, [])), 'left': left})
        # reste a remettre, garde dans le journal pour « Vérifs récentes » (« réassort incomplet ») ; rien range ni
        # retire : une ligne vide (empty, sans items) pour que le reassort valide y soit quand meme
        operations = list(Operation.objects.filter(kind=OperationKind.RESTOCK, at=now, lot_id__in=ids))
        for operation in operations:
            operation.details = {**operation.details, 'left': left_by_lot.get(operation.lot_id or '', 0)}
            operation.save(update_fields=['details'])
        total_left = sum(left_by_lot.values())
        if not operations and total_left:
            journal.record(OperationKind.RESTOCK, identity, 'rien de rangé', lot=root, at=now, count=0, left=total_left,
                           noted_restock=True, empty=True)
        hub.changed(ids)
    return result
