# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          tasks.py
#       -\-    _|__
#        |\___/  . \        Created on 16 Oct. 2026 at 21:30
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Liste de taches de la gestion du stock (« Gestion de la TECH », roles gestion et admin) : ce qu'il y a a faire,
par priorite, pour qu'une personne qui reprend la gestion ne soit pas perdue.

Ordre des categories (choix d'Hippolyte) : signalements, lots a sceller, lots invalides, verifs recommandees,
revisions du materiel, verifs du stock, commandes et deplacements recommandes, puis les taches de temps en temps
(etiquettes et badges qui expirent, perimes du stock, listes pas rentrees, materiel hors lot, verifs de routine), et
en tout dernier le materiel du stock sans rangement a ranger.

Les peremptions des 30 jours ne sont pas des taches (choix d'Hippolyte, 2026-11-11) : les secouristes remplacent les
items une fois perimes, pendant la verif du lot rouge. Seuls comptent ce qu'elles demandent au TECH : une commande
(categorie orders) ou un echange pour utiliser plus tot ce qui va perimer (transfers). Elles sont dans les evenements
a venir (`events`, onglet « À venir » de la Gestion de la TECH, separe des taches, 2026-11-17) avec les revisions, les
desinfections, les departs prevus et les etiquettes cles et badges qui expirent, dans l'ordre des dates.

Chaque tache : {category, level ('bad' rouge, 'warn' orange, 'info'), title, detail, date, lot, item, report, link}.
`link` dit ou la traiter : 'lot' (fiche du lot), 'item' (fiche de l'item), 'count' (compteur du stock d'un item
compte, `type`), 'reports', 'forecast', 'depart' (ecran des departs), 'users',
'inventory', 'lot_admin', 'label_prints' (fenetres du poste ou pages du web), 'consumables' (poste seulement).
"""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from django.db.models import Max
from django.utils import timezone

from . import consumables
from . import counted
from . import forecast as stock_forecast
from . import label_prints
from . import min_advice
from . import order_explain
from . import serializers as ser
from . import services
from . import storage_checks
from .idendity import format_identity_verified, identity_name
from .journal import plural
from .models import (
    MAINTENANCE, Depart, DepartStage, ItemMovement, Items, ItemStatus, Lots, MovementKind, ProblemReport,
    ReportStatus,
    STOCK_LOT_TYPE, Secouristes, ServerSettings, StockOrder, Verifs, lot_keys_expire, qrprotec_setting,
)
from .reports import target_name

if TYPE_CHECKING:
    from datetime import date

CATEGORIES = [
    ('reports', 'Signalements', 'Problèmes signalés par les secouristes : les prendre en charge, puis les résoudre.'),
    ('seal', 'Lots à sceller', 'Lots à scellé obligatoire ouverts, ou vérifiés sans scellé : vérif complète puis scellé.'),
    ('invalid', 'Lots invalides', 'Lots incomplets, avec des périmés ou jamais vérifiés : les compléter, puis une vérif.'),
    ('recommended', 'Vérifs recommandées', 'Lots réassortis, ouverts, rentrés d\'une liste ou marqués utilisés : une '
                                          'vérif complète les remet au vert. Réassorts notés en poste à faire.'),
    ('revisions', 'Révisions et désinfections', 'Matériel à réviser ou à désinfecter, en retard ou dans les 30 '
                                                'jours.'),
    ('stock_verif', 'Vérifs du stock', 'Rangements dont le délai de vérif est passé : de 1 à 6 mois, plus court quand '
                                       'il en sort beaucoup. Une vérif contrôle que chaque item est bien à sa place. Le '
                                       'stock lui-même ne se vérifie pas : ce qui y est posé hors rangement est à ranger.'),
    ('orders', 'Commandes', 'Commandes à passer dans les 30 jours pour ne pas passer sous le minimum (prévisions). '
                            'Cochez « Commandé » une fois passée : elle attend sa livraison et se clôt à la réception.'),
    ('transfers', 'Déplacements', 'Échanges qui évitent de laisser périmer du matériel dans les 30 jours (prévisions).'),
    ('periodic', 'De temps en temps', 'Étiquettes à imprimer au poste, étiquettes et badges qui expirent, '
                                      'périmés du stock, listes pas rentrées, matériel hors lot, vérifs de routine.'),
    ('unsorted', 'Sans rangement', 'Matériel posé dans le stock hors de tout rangement : le ranger dans un rangement '
                                   'du stock (scan de son étiquette, des items, puis « Ajouter »).'),
]
ORDER_WINDOW_DAYS = 30
REVISION_WINDOW_DAYS = 30
DEPART_LATE_HOURS = 24  # depart parti et pas clos depuis plus longtemps : retour a verifier (departs.LATE_HOURS)
LEVEL_ORDER = {'bad': 0, 'warn': 1, 'info': 2}
SEAL_ORDER = {'seal_opened': 0, 'must_seal': 1}
INVALID_ORDER = {'unusable': 0, 'sealed_expired': 1, 'incomplete': 2, 'never': 3}
ORDER_DELIVERY_DAYS = 30  # commande passee pas livree au bout de 30 jours : de nouveau une tache
UPCOMING_DAYS = 30  # peremptions a venir : items qui periment dans les 30 jours (horizon par defaut d'upcoming_expiries)
UPCOMING_YELLOW_DAYS = 7  # jaune dans les 7 jours
UPCOMING_ORANGE_DAYS = 2  # orange dans les 2 jours
EVENTS_DAYS = 90  # evenements a venir : horizon par defaut (les fronts proposent 30 jours, 3 mois, 1 an)


def _iso(value: str | datetime | date | None) -> str | None:
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, datetime):
        return timezone.localtime(value).isoformat(timespec='seconds')
    return value.isoformat()


def _day(value: datetime | date) -> str:
    """JJ/MM/AAAA d'une date ou d'un horodatage (texte des taches)."""
    if isinstance(value, datetime):
        value = timezone.localtime(value).date()
    return value.strftime('%d/%m/%Y')


def task(category: str, level: str, title: str, detail: str = '', date: str | datetime | date | None = None,
         link: str = '', lot: str | None = None, item: str | None = None, report: int | None = None,
         sort: int | tuple[int, int] | tuple[int, float] = 0) -> dict[str, Any]:
    return {'category': category, 'level': level, 'title': title, 'detail': detail, 'date': _iso(date), 'link': link,
            'lot': lot, 'item': item, 'report': report, '_sort': sort}


def _report_tasks() -> list[dict[str, Any]]:
    tasks = []
    for report in ProblemReport.objects.select_related('item_type').exclude(status=ReportStatus.RESOLVED):
        fresh = report.status == ReportStatus.NEW
        what = 'à prendre en charge' if fresh else 'en cours de résolution'
        usable = 'toujours utilisable' if report.usable else 'inutilisable'
        detail = f'{what} · {usable} · signalé par {identity_name(report.by)}'
        if report.comment:
            detail += f' : « {report.comment[:120]} »'
        level = 'bad' if fresh or not report.usable else 'warn'
        tasks.append(task('reports', level, target_name(report), detail, report.created, 'reports', lot=report.lot_id,
                          item=report.item_id, report=report.id, sort=(0 if fresh else 1, report.created.timestamp())))
    return tasks


def _missing_text(row: dict[str, Any]) -> str:
    # un item a remplacer ne compte plus dans le lot : il manque deja a son attendu. Il est ecrit une fois, dans « à
    # remplacer » (_replace_text), « manque » ne garde que ce qui n'est pas dans le lot du tout. req['expired'] : ces
    # items comptes comme req['present'] (unites des sous-types pour un type a unites)
    parts = []
    for req in row['requirements']:
        lacking = req['required'] - req['present']
        known = min(lacking, req.get('expired', 0))
        if lacking > known:
            parts.append(services.lacking_text(_without_replaced(req, known)))
    text = ', '.join(parts[:4]) + (f" et {plural(len(parts) - 4, 'autre')}" if len(parts) > 4 else '')
    return f'manque {text}' if parts else ''


def _without_replaced(req: dict[str, Any], known: int) -> dict[str, Any]:
    """Ligne d'attendu ou les items a remplacer comptent comme presents : il ne manque que le reste, sous-type a
    proposer recompte pour ce reste."""
    lacking = req['required'] - req['present'] - known
    result = {**req, 'present': req['present'] + known}
    suggest = req.get('suggest')
    if suggest and known:
        result['suggest'] = {**suggest, 'count': -(-lacking // req['fills'][suggest['type']])}
    return result


def _replace_text(row: dict[str, Any]) -> str:
    """Items a remplacer d'un lot, cause par cause : « à remplacer : 1 périmé (Compresse), 2 désactivés (2 × Sérum) ».
    Serveur sans replace_cases (ne devrait pas arriver) : le nombre seul."""
    cases = row.get('replace_cases')
    if not cases:
        return f"{plural(row['expired_count'], 'item')} à remplacer" if row['expired_count'] else ''
    by_case: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for entry in cases:
        by_case[entry['case']].append(entry)
    parts = []
    for case, (one, many) in ser.REPLACE_CASES.items():
        entries = by_case.get(case)
        if not entries:
            continue
        count = sum(entry['count'] for entry in entries)
        names = [entry['type_name'] if entry['count'] == 1 else f"{entry['count']} × {entry['type_name']}"
                 for entry in entries]
        types = ', '.join(names[:3]) + (f" et {plural(len(names) - 3, 'autre')}" if len(names) > 3 else '')
        parts.append(f'{plural(count, one, many)} ({types})')
    return 'à remplacer : ' + ', '.join(parts)


def _recommended_reason(row: dict[str, Any]) -> tuple[str, str | None]:
    if row.get('restock_todo'):
        notes = row.get('restock_notes') or []
        return (f"réassort à faire : {', '.join(f'{note['quantity']} × {note['type_name']}' for note in notes[:4])}"
                + (f" et {plural(len(notes) - 4, 'autre')}" if len(notes) > 4 else ''),
                max((note['at'] for note in notes if note['at']), default=None))
    if row['restocked_count']:
        return (f"réassort de {plural(row['restocked_count'], 'item')}"
                + (f" par {row['restocked_by']}" if row['restocked_by'] else ''), row['restocked'])
    if row['back_from_list']:
        return f"sorti avec la liste « {row['back_from_list']} »", None
    if row.get('marked_used'):
        return ('marqué utilisé' + (f" par {row['marked_used_by']}" if row['marked_used_by'] else ''),
                row['marked_used'])
    return ('scellé ouvert' + (f" par {row['unsealed_by']}" if row['unsealed_by'] else ''), row['unsealed'])


def _lot_tasks(rows: list[dict[str, Any]], today: date) -> list[dict[str, Any]]:
    tasks = []
    routine_days = qrprotec_setting('ROUTINE_VERIF_DAYS')
    has_children = {row['parent'] for row in rows if row['parent']}
    for row in rows:
        # comme le voyant « lots a traiter » du poste : ni les rangements du stock, ni les simples regroupements
        if row['storage'] or (not row['requirements'] and not row['item_count'] and row['id'] in has_children):
            continue
        state = row.get('effective') or row['state']
        code = state['code']
        where = ' › '.join([part['name'] for part in row.get('path', [])] + [row['name']])
        common = {'link': 'lot', 'lot': row['id']}
        if code in SEAL_ORDER:
            detail = ('scellé ouvert : vérif complète, puis le resceller' if code == 'seal_opened'
                      else 'vérifié complet : poser un scellé')
            tasks.append(task('seal', 'bad', where, detail, row['unsealed'] or row['last_verif'], **common,
                              sort=SEAL_ORDER[code]))
        elif state['kind'] == 'bad':
            parts = []
            if code == 'unusable':
                parts.append('signalé non utilisable : voir les signalements')
            elif code == 'never':
                parts.append('jamais vérifié')
            elif code == 'required':
                parts.append('vérif nécessaire' + (f" (demandée par {row['verif_required_by']})"
                                                   if row.get('verif_required_by') else ''))
            elif code == 'sealed_expired':
                parts.append('scellé : à ouvrir')
            missing = _missing_text(row)
            if missing:
                parts.append(missing)
            if row['expired_count']:
                parts.append(_replace_text(row))
            tasks.append(task('invalid', 'bad', where, ' · '.join(parts) or state['label'], row['last_verif'],
                              **common, sort=INVALID_ORDER.get(code, 3)))
        elif state['kind'] == 'warn':
            reason, when = _recommended_reason(row)
            tasks.append(task('recommended', 'warn', where, reason, when, **common, sort=-(row['item_count'])))
        elif code == 'verified' and routine_days and row['last_verif']:
            last = datetime.fromisoformat(row['last_verif']).date()
            if (today - last).days >= routine_days:
                tasks.append(task('periodic', 'info', f'Vérif de routine : {where}',
                                  f'dernière vérif il y a {(today - last).days} jours', row['last_verif'], **common,
                                  sort=(3, last.toordinal())))
    return tasks


def _place(item: Items) -> str:
    return (item.location.name if item.location_id else 'stock' if item.status == ItemStatus.ACTIVE
            else item.get_status_display().lower())


def _revision_tasks(today: date) -> list[dict[str, Any]]:
    """Revisions et desinfections en retard ou dans les 30 jours (une tache par item et par entretien)."""
    tasks = []
    for kind, item, due in services.maintenance_due(today, REVISION_WINDOW_DAYS):
        fields = MAINTENANCE[kind]
        usable = getattr(item.pack.item_type, fields['usable'])
        late = due < today
        if late:
            detail = f'en retard depuis le {_day(due)}'
            if not usable:
                detail += f" : inutilisable tant que pas {'révisé' if kind == 'revision' else 'désinfecté'}"
        else:
            detail = f'à faire avant le {_day(due)}'
        title = f'{item.pack.item_type.name} {item.iid}' if kind == 'revision' \
            else f"{fields['label']} : {item.pack.item_type.name} {item.iid}"
        tasks.append(task('revisions', 'bad' if late and not usable else 'warn' if late else 'info', title,
                          f'{detail} · {_place(item)}', due, 'item', lot=item.location_id, item=item.iid,
                          sort=due.toordinal()))
    # revision et desinfection des lots eux-memes (cellule du VPS) : jamais bloquantes
    for kind, lot, due in services.lots_maintenance_due(today, REVISION_WINDOW_DAYS):
        late = due < today
        tasks.append(task('revisions', 'warn' if late else 'info', f"{MAINTENANCE[kind]['label']} du lot : {lot.name}",
                          f'en retard depuis le {_day(due)}' if late else f'à faire avant le {_day(due)}', due, 'lot',
                          lot=lot.id, sort=due.toordinal()))
    return tasks


def _stock_verif_tasks(today: date) -> list[dict[str, Any]]:
    """Verifs du stock, par lieu : chaque rangement (sa propre verif compte aussi), ou le stock en vrac s'il n'y a aucun
    rangement, quand le delai depuis sa derniere verif est passe. Ce delai depend de ce qui sort du lieu (storage_checks :
    de 1 a 6 mois, Hippolyte, 2026-12-03) ; il remplace la vérif proposee au bout de 10 sorties. Au retour d'une liste, chaque item est
    remis dans le rangement d'ou il est sorti (on fait confiance aux secouristes) : la vérif controle qu'il y est. Le
    detail dit pourquoi ce delai et ce qui est sorti depuis la derniere verif."""
    tasks = []
    for check in storage_checks.schedule(today):
        if check.due > today:
            continue
        lot = check.lot
        outs = ItemMovement.objects.select_related('item_type').filter(kind__in=storage_checks.OUT_KINDS,
                                                                       cancelled__isnull=True, from_lot=lot)
        if check.last:
            outs = outs.filter(at__gt=check.last)
        counts = Counter(move.item_type.name for move in outs if move.kind != MovementKind.MOVE or move.to_lot_id
                         != move.from_lot_id)
        when = f'dernière vérif le {_day(check.last)}' if check.last else 'jamais vérifié'
        parts = [f'vérif {check.why()}', when]
        if counts:
            summary = ', '.join(f'{count} × {name}' for name, count in counts.most_common(4))
            if len(counts) > 4:
                summary += f" et {plural(len(counts) - 4, 'autre type', 'autres types')}"
            parts.append(f"{plural(sum(counts.values()), 'item sorti', 'items sortis')} depuis : {summary}")
        late = (today - check.due).days
        tasks.append(task('stock_verif', 'warn' if late > 30 else 'info',
                          f'Vérifier {lot.name}' if lot else 'Vérifier le stock', ' · '.join(parts), check.due,
                          'lot' if lot else 'stock', lot=lot.id if lot else None, sort=(-late, 0)))
    return tasks


def open_orders() -> dict[str, list[StockOrder]]:
    """Commandes passees en cours (case « Commandé »), par type d'item. Clot au passage celles qui sont livrees : les
    items de ce type receptionnes depuis la commande la remplissent, les plus anciennes commandes d'abord."""
    by_type = defaultdict(list)
    for order in StockOrder.objects.select_related('item_type', 'supplier_order__supplier').filter(delivered__isnull=True,
                                                                                         cancelled__isnull=True):
        by_type[order.item_type_id].append(order)
    now = timezone.now()
    for type_id, orders in list(by_type.items()):
        orders.sort(key=lambda order: order.placed)
        # case « Commandé » : remplie par les items de ce type recus hors commande fournisseur ; ligne de commande
        # fournisseur : par les items recus pour elle (page de reception, Items.order_line)
        plain = [order for order in orders if order.supplier_order_id is None]
        received = Items.objects.filter(pack__item_type_id=type_id, added__gt=plain[0].placed,
                                        order_line__isnull=True).count() if plain else 0
        still = []
        for order in orders:
            if order.supplier_order_id is not None:
                order.received = min(order.items.count(), order.quantity)
            else:
                order.received = min(received, order.quantity)
                received -= order.received
            if order.received >= order.quantity:
                order.delivered = now
                order.save(update_fields=['delivered'])
            else:
                still.append(order)
        by_type[type_id] = still
    return {type_id: orders for type_id, orders in by_type.items() if orders}


def expected_deliveries(orders: dict[str, list[StockOrder]]) -> dict[int, date]:
    """Livraison prevue des commandes fournisseurs dont des lignes sont en cours (vide sans commande fournisseur)."""
    if not any(order.supplier_order_id for type_orders in orders.values() for order in type_orders):
        return {}
    from . import purchases  # purchases lit open_orders
    return purchases.expected_dates()


def order_dict(order: StockOrder, today: date, expected: dict[int, date] | None = None) -> dict[str, Any]:
    days = (today - timezone.localtime(order.placed).date()).days
    late = days >= ORDER_DELIVERY_DAYS
    supplier = ''
    if order.supplier_order is not None:
        # ligne d'une commande fournisseur : en retard apres sa livraison prevue (delai habituel du fournisseur)
        from . import purchases  # purchases lit open_orders
        supplier = purchases.order_label(order.supplier_order)
        due = (expected or {}).get(order.supplier_order.id)
        late = due is not None and today > due
    return {'id': order.id, 'type': order.item_type_id, 'name': order.item_type.name, 'quantity': order.quantity,
            'received': order.received, 'placed': _iso(order.placed), 'placed_by': identity_name(order.placed_by),
            'days': days, 'late': late, 'supplier': supplier}


def _count_tasks(today: date) -> list[dict[str, Any]]:
    """Comptes a la main du stock des items comptes (sucres, gobelets...) dont l'echeance est passee
    (counted.count_schedule : tous les mois au debut, puis d'apres ce qui sort du stock)."""
    tasks = []
    for check in counted.count_schedule(today):
        if check.due > today:
            continue
        item_type = check.item_type
        parts = [check.why()]
        if item_type.count_storage_id:
            parts.append(f'étiquette de comptage dans {item_type.count_storage.name}')
        if item_type.stock_counted_at:
            parts.append(f'dernier compte le {_day(item_type.stock_counted_at)} : {item_type.stock_count}')
        if check.estimate is not None:
            parts.append(f'stock estimé : {check.estimate}')
        row = task('stock_verif', 'info', f'Compter les {item_type.name}', ' · '.join(parts), check.due, 'count',
                   sort=(-(today - check.due).days, 1))
        row.update(type=item_type.type, name=item_type.name)
        tasks.append(row)
    return tasks


def _min_tasks(today: date) -> list[dict[str, Any]]:
    """Minimums en stock trop bas d'apres la consommation (min_advice) : une seule tache pour tous les types, a revoir
    dans les Prévisions (« Minimums recommandés », avec les raisons de chaque minimum)."""
    rows = [row for row in min_advice.advise(today)['types'] if row['status'] == 'low']
    if not rows:
        return []
    names = [f"{row['name']} {row['current']} → {row['recommended']}" + (f" {row['unit']}" if row['unit'] else '')
             for row in rows]
    detail = ', '.join(names[:4]) + (f" et {plural(len(names) - 4, 'autre')}" if len(names) > 4 else '')
    title = (f"Relever le minimum en stock de {rows[0]['name']}" if len(rows) == 1 else
             f"Relever les minimums en stock ({len(rows)} types)")
    return [task('orders', 'info', title, f'{detail} · trop bas pour la consommation : risque de tomber en rade '
                 '(Prévisions > Minimums recommandés)', None, 'forecast', sort=today.toordinal() + 10000)]


def _forecast_tasks(today: date, orders: dict[str, list[StockOrder]]) -> list[dict[str, Any]]:
    data = stock_forecast.forecast(months=6, weekly=True)
    limit = today + timedelta(days=ORDER_WINDOW_DAYS)
    tasks = []
    shown = [row for row in data['types'] if row['order'] and row['order']['before'] <= limit
             and (row['order'].get('subtype') or row['type']) not in orders]
    explained = order_explain.for_rows(data, shown, today)
    for row in data['types']:
        order = row['order']
        # deja commande (case « Commandé ») : la commande attend sa livraison, pas de nouvelle suggestion
        # type a unites (serum phy en mL) : la commande porte sur un sous-type (sachets), c'est lui qui est commande
        if not order:
            continue
        ordered_type, ordered_name = order.get('subtype') or row['type'], order.get('subtype_name') or row['name']
        if order['before'] > limit or ordered_type in orders:
            continue
        detail = ('dès que possible' if order['urgent'] else f"avant le {_day(order['before'])}")
        if order['below_min']:
            detail += f" · sous le minimum le {_day(order['below_min'])}"
        unit = f" {row['unit']}" if row.get('unit') else ''
        detail += f" · {row['name']} : stock {row['stock_now']}{unit}, minimum {row['min_quantity']}{unit}" \
            if row.get('is_group') \
            else f" · stock {row['stock_now']}, minimum {row['min_quantity']}"
        row_task = task('orders', 'warn' if order['urgent'] else 'info', f"Commander {order['quantity']} × {ordered_name}",
                        detail, order['before'], 'forecast', sort=order['before'].toordinal())
        row_task.update(type=ordered_type, name=ordered_name, quantity=order['quantity'],  # case « Commandé »
                        explain=explained.get(row['type']))  # « Pourquoi cette commande ? »
        tasks.append(row_task)
    # commandes passees pas livrees au bout de 30 jours (commande fournisseur : apres sa livraison prevue) :
    # relancer le fournisseur, ou la decocher
    expected = expected_deliveries(orders)
    for type_orders in orders.values():
        for order in type_orders:
            info = order_dict(order, today, expected)
            if not info['late']:
                continue
            got = f" (reçu {order.received}/{order.quantity})" if order.received else ''
            detail = (f"commande {info['supplier']}{got} : livraison prévue dépassée, relancer le fournisseur, ou "
                      'clore la commande (Réception > Commandes) si le reste ne viendra pas') if info['supplier'] else \
                (f"commandée le {_day(order.placed)} par {info['placed_by'] or '?'}{got} : relancer le "
                 'fournisseur, ou la décocher si elle ne viendra pas')
            row_task = task('orders', 'warn', f'Commande pas livrée : {order.quantity} × {order.item_type.name}',
                            detail, order.placed, 'forecast', sort=order.placed.toordinal() - 10 ** 6)
            row_task.update(type=order.item_type_id, order=order.id)
            tasks.append(row_task)
    for group in data['transfers']:
        if group['before'] > limit:
            continue
        moves = [f"{move['type_name']} ×{len(move['take'])} à échanger avec "
                 + ('le stock' if move['target']['id'] is None else f"« {move['target']['name']} »")
                 for move in group['moves']]
        source = group['source']
        when = ('scellé, à ouvrir avant le ' if source['sealed'] else 'avant le ') + _day(group['before'])
        tasks.append(task('transfers', 'warn' if source['sealed'] else 'info', f"Échanges dans {source['path']}",
                          f"{when} · " + ', '.join(moves[:3]) + (f" et {plural(len(moves) - 3, 'autre')}" if len(moves) > 3 else ''),
                          group['before'], 'forecast', lot=source['id'], sort=group['before'].toordinal()))
    return tasks


def _periodic_tasks(today: date) -> list[dict[str, Any]]:
    tasks = []
    # etiquettes d'items demandees depuis le web, pas encore imprimees au poste
    for row, text in label_prints.pending_tasks():
        who = identity_name(row.by) if row.by else ''
        if row.front:
            who = f'{who} sur {row.front}' if who else row.front
        tasks.append(task('periodic', 'info', f'Étiquettes à imprimer : {text}',
                          f'demandées par {who or "?"} le {_day(row.created)} : au poste, fenêtre « Impressions en '
                          'attente », Lancer l\'impression (expire après 24h)', row.created,
                          'label_prints' if row.kind == 'items' else '', sort=(-1, row.created.timestamp())))
    warning = timedelta(days=qrprotec_setting('KEY_EXPIRY_WARNING_DAYS'))
    # etiquettes privees des lots (cle) qui expirent : a renouveler et reimprimer (seulement si le nom declare est
    # autorise, sinon elles n'expirent plus)
    lots = Lots.objects.filter(active=True, verif_key_expires__isnull=False, verif_key_expires__lte=today + warning)
    for lot in lots.order_by('verif_key_expires') if lot_keys_expire() else ():
        expired = lot.verif_key_expires < today
        tasks.append(task('periodic', 'warn' if expired else 'info', f'Étiquette clé : {lot.name}',
                          ('expirée depuis le ' if expired else 'expire le ') + _day(lot.verif_key_expires)
                          + ' : la renouveler et la réimprimer (fiche du lot, onglet Étiquettes)', lot.verif_key_expires,
                          'lot_admin', lot=lot.id, sort=(0, lot.verif_key_expires.toordinal())))
    # badges qui expirent (pas pour qui a une passkey : elle remplace la carte, Hippolyte 2026-12-05)
    for user in Secouristes.objects.filter(active=True, guest=False, key_expires__isnull=False, passkeys__isnull=True,
                                           key_expires__lte=today + warning).order_by('key_expires'):
        expired = user.key_expires < today
        tasks.append(task('periodic', 'warn' if expired else 'info', f'Badge : {identity_name(format_identity_verified(user.matricule))}',
                          ('expiré depuis le ' if expired else 'expire le ') + _day(user.key_expires)
                          + ' : renouveler la clé et réimprimer le badge (Utilisateurs, admin)', user.key_expires,
                          'users', sort=(0, user.key_expires.toordinal())))
    # perimes (ou inutilisables) qui restent dans le stock
    expired_items = [item for item in Items.objects.select_related('pack__item_type', 'location__lot_type')
                     .filter(services.in_stock_q(), status=ItemStatus.ACTIVE) if item.needs_replacement(today)]
    if expired_items:
        counts = Counter(item.pack.item_type.name for item in expired_items)
        summary = ', '.join(f'{count} × {name}' for name, count in counts.most_common(5))
        tasks.append(task('periodic', 'warn', 'Retirer les périmés du stock',
                          f"{plural(len(expired_items), 'item périmé, inutilisable ou désactivé', 'items périmés, inutilisables ou désactivés')} : "
                          f'{summary}',
                          None, 'inventory', sort=(1, 0)))
    # departs en poste partis et pas clos depuis 24 h (rares departs de plusieurs jours : jamais clos tout seuls)
    since = timezone.now() - timedelta(hours=DEPART_LATE_HOURS)
    for depart in Depart.objects.filter(stage__in=(DepartStage.OUT, DepartStage.BACK),
                                        left__lte=since).order_by('left'):
        tasks.append(task('periodic', 'warn', f'Départ pas clos : « {depart.name} »',
                          f'parti le {_day(depart.left)} par {identity_name(depart.left_by)} : retour, réassort et '
                          'rangement à vérifier, puis clore le départ', depart.left, 'depart',
                          sort=(1, depart.left.timestamp())))
    # materiel non consommable retire d'un lot, ni dans un lot ni en stock
    loose = list(Items.objects.select_related('pack__item_type').filter(status=ItemStatus.LOOSE))
    if loose:
        counts = Counter(item.pack.item_type.name for item in loose)
        summary = ', '.join(f'{count} × {name}' for name, count in counts.most_common(5))
        tasks.append(task('periodic', 'info', 'Ranger le matériel hors lot',
                          f"{plural(len(loose), 'item retiré', 'items retirés')} d'un lot, ni en stock ni dans un lot : {summary}", None,
                          'inventory', sort=(1, 1)))
    return tasks


def _unsorted_tasks() -> list[dict[str, Any]]:
    """Items en stock sans rangement, quand il y a des rangements ou les mettre : derniere priorite du TECH."""
    if not Lots.objects.filter(active=True, lot_type__storage=True).exclude(lot_type_id=STOCK_LOT_TYPE).exists():
        return []  # pas de rangements : le stock est en vrac, rien a ranger
    items = list(Items.objects.select_related('pack__item_type').filter(location__isnull=True,
                                                                       status=ItemStatus.ACTIVE))
    if not items:
        return []
    counts = Counter(item.pack.item_type.name for item in items)
    summary = ', '.join(f'{count} × {name}' for name, count in counts.most_common(5))
    if len(counts) > 5:
        summary += f" et {plural(len(counts) - 5, 'autre type', 'autres types')}"
    # le Stock n'a pas d'etiquette et ne se verifie pas (storage_checks.schedule) : ce qui y est pose hors rangement
    # doit etre range dans un rangement, qui lui se verifie (Hippolyte, 2026-12-05)
    how = ('scannez l’étiquette du rangement où vous les posez, scannez-les, puis « Ajouter » : ils y sont rangés et '
           'seront contrôlés à la vérif de ce rangement')
    return [task('unsorted', 'info', f"Ranger {plural(len(items), 'item posé', 'items posés')} dans le stock hors "
                 'rangement', f'{summary} · {how}', None, 'inventory')]


def upcoming_expiries(rows: list[dict[str, Any]], today: date, days: int = UPCOMING_DAYS) -> list[dict[str, Any]]:
    """Peremptions a venir (pas des taches) : items actifs, non desactives, qui periment dans les `days` jours, une
    ligne par lieu, type et date, ce qui perime en premier en tete. level : 'warn' (orange, 2 jours), 'soon' (jaune,
    7 jours), 'info'."""
    places = {row['id']: ' › '.join([part['name'] for part in row.get('path', [])] + [row['name']]) for row in rows}
    items = (Items.objects.select_related('pack__item_type')
             .filter(status=ItemStatus.ACTIVE, disabled=False, pack__peremption__gte=today,
                     pack__peremption__lte=today + timedelta(days=days))
             .exclude(location__active=False))
    groups = Counter((item.pack.peremption, item.location_id or '', item.pack.item_type.name) for item in items)
    result = []
    for (date, lot, name), count in sorted(groups.items(), key=lambda pair: (pair[0][0], places.get(pair[0][1], ''),
                                                                            pair[0][2])):
        days = (date - today).days
        when = ("aujourd'hui" if days == 0 else 'demain' if days == 1 else f'dans {days} jours')
        level = ('warn' if days <= UPCOMING_ORANGE_DAYS else 'soon' if days <= UPCOMING_YELLOW_DAYS else 'info')
        place = places.get(lot, '') if lot else 'stock'
        result.append({'level': level, 'title': f'{count} × {name}', 'detail': f'périme {when} ({_day(date)}) · '
                       + (place or 'lot'), 'date': _iso(date), 'days': days, 'link': 'lot' if lot else 'stock',
                       'lot': lot or None, 'place': place or 'lot', 'count': count, 'name': name})
    return result


def _consumable_tasks(today: date) -> list[dict[str, Any]]:
    """Bobines ou rubans a commander (poste seulement : le web ne montre pas les consommables)."""
    return [task('orders', row['level'], row['title'], row['detail'], None, 'consumables', sort=row['autonomy'])
            for row in consumables.order_tasks(today)]


def todo(today: date | None = None, consumables_tasks: bool = False) -> dict[str, Any]:
    """Taches a faire, par categorie dans l'ordre de priorite, la plus urgente en tete de chaque categorie.
    consumables_tasks : bobines et rubans a commander (fronts du poste, pas le web)."""
    today = today or timezone.localdate()
    lots = Lots.objects.select_related('lot_type').filter(active=True).order_by('lot_type__name', 'name')
    rows = ser.lot_list(lots, today=today)
    orders = open_orders()
    tasks = (_report_tasks() + _lot_tasks(rows, today) + _revision_tasks(today) + _stock_verif_tasks(today) + _count_tasks(today)
             + _forecast_tasks(today, orders) + _min_tasks(today) + (_consumable_tasks(today) if consumables_tasks else [])
             + _periodic_tasks(today) + _unsorted_tasks())
    rank = {key: index for index, (key, _, _) in enumerate(CATEGORIES)}
    tasks.sort(key=lambda row: (rank[row['category']], LEVEL_ORDER[row['level']], row['_sort']))
    for row in tasks:
        del row['_sort']
    categories = []
    for key, title, help_text in CATEGORIES:
        rows_of = [row for row in tasks if row['category'] == key]
        level = min((row['level'] for row in rows_of), key=LEVEL_ORDER.get, default='')
        categories.append({'key': key, 'title': title, 'help': help_text, 'count': len(rows_of), 'level': level})
    # peremptions a venir : plus ici, dans les evenements a venir (events)
    # commandes passees en attente de livraison : sous les commandes, hors du compte (sauf en retard : tache)
    expected = expected_deliveries(orders)
    placed = sorted((order_dict(order, today, expected) for type_orders in orders.values() for order in type_orders),
                    key=lambda row: row['placed'])
    return {'today': today, 'count': len(tasks), 'categories': categories, 'tasks': tasks, 'orders_placed': placed}


# ---- Evenements a venir : a part des taches (onglet « À venir »), dans l'ordre des dates ----

EVENT_KINDS = {
    'revision': 'Révision',
    'disinfection': 'Désinfection',
    'expiry': 'Péremption',
    'depart': 'Départ prévu',
    'lot_key': 'Étiquette clé',
    'badge': 'Badge',
    'order': 'Commande',
    'storage_verif': 'Vérif du stock',
    'count': 'Compte du stock',
}
EVENT_LEVEL_ORDER = {'bad': 0, 'warn': 1, 'soon': 2, 'info': 3}
# precise en petit au-dessus de la date de la carte : une echeance (« avant le ») ou un jour fixe (« le »)
EVENT_DATE_LABELS = {'depart': 'le'}


def _when(days: int) -> str:
    if days < 0:
        return f"en retard de {plural(-days, 'jour')}"
    return "aujourd'hui" if days == 0 else 'demain' if days == 1 else f'dans {days} jours'


def event(kind: str, date: date, today: date, title: str, detail: str = '', level: str | None = None, link: str = '',
          lot: str | None = None, item: str | None = None, **extra: Any) -> dict[str, Any]:
    days = (date - today).days
    if level is None:
        level = ('bad' if days < 0 else 'warn' if days <= UPCOMING_ORANGE_DAYS else
                 'soon' if days <= UPCOMING_YELLOW_DAYS else 'info')
    return {'kind': kind, 'kind_label': EVENT_KINDS[kind], 'date': _iso(date), 'days': days, 'when': _when(days),
            'date_label': EVENT_DATE_LABELS.get(kind, 'avant le'), 'late': days < 0, 'level': level, 'title': title, 'detail': detail, 'link': link, 'lot': lot,
            'item': item, **extra}


def _maintenance_events(today: date, days: int) -> list[dict[str, Any]]:
    """Revisions et desinfections en retard ou dans l'horizon, une par item et par entretien, avec de quoi la faire
    (« Réviser », « Désinfecter ») ou en saisir la date a la main depuis l'evenement."""
    rows = []
    for kind, item, due in services.maintenance_due(today, days):
        fields = MAINTENANCE[kind]
        info = ser.maintenance_dict(item, kind, today)
        late = due < today
        parts = [_place(item)]
        if info['cycle_month'] and info['months'] > 1 and not late:
            parts.append(f"mois {info['cycle_month']} sur {info['months']} du cycle")
        parts.append('tous les mois' if info['months'] == 1 else f"tous les {info['months']} mois")
        if info['done_at']:
            parts.append(f"dernière le {_day(datetime.fromisoformat(info['done_at']))}")
        if late:
            parts.insert(0, ('toujours utilisable' if info['usable'] else
                             f"inutilisable tant que pas {'révisé' if kind == 'revision' else 'désinfecté'}"))
        level = ('bad' if late and not info['usable'] else 'warn' if late else None)
        # iid a part (le web ne le montre qu'aux admins, le poste toujours)
        rows.append(event(kind, due, today, item.pack.item_type.name, ' · '.join(parts), level,
                          'item', lot=item.location_id, item=item.iid, iid=item.iid,
                          maintenance={**info, 'iid': item.iid, 'type_name': item.pack.item_type.name}))
    return rows


def _lot_maintenance_events(today: date, days: int) -> list[dict[str, Any]]:
    rows = []
    for kind, lot, due in services.lots_maintenance_due(today, days):
        info = ser.lot_maintenance(lot, kind, today)
        if info is None:
            continue
        parts = ['lot entier']
        if info['cycle_month'] and info['months'] > 1 and not info['late']:
            parts.append(f"mois {info['cycle_month']} sur {info['months']} du cycle")
        parts.append('tous les mois' if info['months'] == 1 else f"tous les {info['months']} mois")
        if info['done_at']:
            parts.append(f"dernière le {_day(datetime.fromisoformat(info['done_at']))}")
        rows.append(event(kind, due, today, lot.name, ' · '.join(parts),
                          'warn' if info['late'] else None, 'lot', lot=lot.id, lot_maintenance=info))
    return rows


MONTH_NAMES = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre',
               'novembre', 'décembre']
SHORT_MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.']


def _month_name(date: date, today: date) -> str:
    """« décembre », avec l'annee seulement si ce n'est pas celle d'aujourd'hui (« janvier 2027 »)."""
    name = MONTH_NAMES[date.month - 1]
    return name if date.year == today.year else f'{name} {date.year}'


def _month_of(name: str) -> str:
    """« Péremptions de décembre », « Péremptions d'avril », « Péremptions d'août »."""
    return f"d'{name}" if name[0] in 'aeiouéèêâàîôûœ' else f'de {name}'


def _expiry_groups(rows: list[dict[str, Any]], today: date, days: int) -> list[dict[str, Any]]:
    """Peremptions a venir regroupees par mois, a la fin de la liste (pas une carte par peremption : trop nombreuses).
    Un groupe par mois, compte en items, avec le detail compact dans l'ordre chronologique (ce qui perime en premier en
    tete), puis par lot (le stock apres les lots), puis par type."""
    months = defaultdict(list)
    for row in upcoming_expiries(rows, today, days):
        date = datetime.fromisoformat(row['date']).date()
        months[(date.year, date.month)].append((date, row))
    groups = []
    for (year, month), entries in sorted(months.items()):
        name = _month_name(entries[0][0], today)
        entries.sort(key=lambda pair: (pair[0], pair[1]['lot'] is None, pair[1]['place'].lower(),
                                       pair[1]['name'].lower()))
        level = min((row['level'] for _, row in entries), key=EVENT_LEVEL_ORDER.get)
        count = sum(row['count'] for _, row in entries)
        groups.append({
            'key': f'expiry-{year}-{month:02d}', 'kind': 'expiry', 'title': f'Péremptions {_month_of(name)}',
            'count': count, 'level': level,
            'rows': [{'section': row['place'] if row['lot'] else 'Stock', 'lot': row['lot'], 'link': row['link'],
                      'text': row['title'], 'name': row['name'], 'count': row['count'], 'date': row['date'],
                      'days': row['days'], 'when': f'{date.day} {SHORT_MONTHS[date.month - 1]}',
                      'level': row['level']} for date, row in entries]})
    return groups


def _list_events(today: date, days: int) -> list[Any]:
    """Departs prevus par un chef, dates dans l'horizon."""
    departs = (Depart.objects.filter(stage=DepartStage.PLANNED, date__gte=today,
                                     date__lte=today + timedelta(days=days)).order_by('date', 'name'))
    return [event('depart', depart.date, today, f'« {depart.name} »',
                  'départ prévu · par ' + identity_name(depart.created_by), 'info', 'depart', depart=depart.id)
            for depart in departs]


def _expiry_key_events(today: date, days: int) -> list[dict[str, Any]]:
    limit = today + timedelta(days=days)
    rows = []
    if lot_keys_expire():
        for lot in Lots.objects.filter(active=True, verif_key_expires__isnull=False, verif_key_expires__lte=limit):
            rows.append(event('lot_key', lot.verif_key_expires, today, lot.name,
                              'à renouveler et réimprimer (fiche du lot, onglet Étiquettes)', None, 'lot_admin', lot=lot.id))
    for user in Secouristes.objects.filter(active=True, guest=False, key_expires__isnull=False, passkeys__isnull=True,
                                           key_expires__lte=limit):
        rows.append(event('badge', user.key_expires, today, identity_name(format_identity_verified(user.matricule)),
                          'renouveler la clé et réimprimer le badge (Utilisateurs, admin)', None, 'users'))
    return rows


def _order_events(today: date, days: int) -> list[dict[str, Any]]:
    """Commandes recommandees par les previsions dont la date limite tombe dans l'horizon (anticipables : on les voit
    venir), sauf celles deja commandees (case « Commandé »). Chacune avec son detail (« Pourquoi cette commande ? »)
    et de quoi la cocher « Commandé ». Date de l'evenement : la date limite pour commander."""
    months = min(24, max(6, math.ceil(days / 30) + 2))
    data = stock_forecast.forecast(months=months, weekly=True)
    orders = open_orders()
    limit = today + timedelta(days=days)
    rows = [row for row in data['types'] if row['order'] and row['order']['before'] <= limit
            and (row['order'].get('subtype') or row['type']) not in orders]
    explained = order_explain.for_rows(data, rows, today)
    result = []
    for row in rows:
        order = row['order']
        ordered_type, ordered_name = order.get('subtype') or row['type'], order.get('subtype_name') or row['name']
        unit = f" {row['unit']}" if row.get('unit') else ''
        detail = (f"stock {row['stock_now']}{unit}, minimum {row['min_quantity']}{unit}"
                  + (f" · sous le minimum le {_day(order['below_min'])}" if order['below_min'] > today else
                     ' · déjà sous le minimum'))
        level = 'bad' if order['below_min'] <= today else 'warn' if order['urgent'] else None
        result.append(event('order', order['before'], today, f"Commander {order['quantity']} × {ordered_name}",
                            detail, level, 'forecast', type=ordered_type, name=ordered_name,
                            quantity=order['quantity'], explain=explained.get(row['type'])))
    return result


def _storage_verif_events(today: date, days: int) -> list[dict[str, Any]]:
    """Prochaine vérif de chaque rangement (ou du stock en vrac sans aucun rangement) d'apres ce qui en sort
    (storage_checks), dans l'horizon. En retard : aussi une tache (Vérifs du stock)."""
    limit = today + timedelta(days=days)
    rows = []
    for check in storage_checks.schedule(today):
        if check.due > limit:
            continue
        when = f"dernière le {_day(check.last)}" if check.last else 'jamais vérifié'
        rows.append(event('storage_verif', check.due, today, check.name, f'{check.why()} · {when}',
                          'warn' if check.due < today else None, 'lot' if check.lot else 'stock',
                          lot=check.lot.id if check.lot else None))
    return rows


def _count_events(today: date, days: int) -> list[dict[str, Any]]:
    """Prochain compte a la main du stock de chaque item compte, dans l'horizon."""
    limit = today + timedelta(days=days)
    return [event('count', check.due, today, f'Compter les {check.item_type.name}', check.why(),
                  'warn' if check.due < today else None, 'count', type=check.item_type.type,
                  name=check.item_type.name)
            for check in counted.count_schedule(today) if check.due <= limit]


def events(today: date | None = None, days: int = EVENTS_DAYS) -> dict[str, Any]:
    """Evenements a venir sur `days` jours, separes des taches : revisions et desinfections (en retard d'abord),
    departs prevus, etiquettes cles et badges qui expirent, commandes recommandees. Un evenement par
    ligne, par date croissante (le retard en tete) ; a date egale, le plus grave d'abord. Pas les cartes d'invites : ce ne sont pas des
    echeances (onglet Cartes d'invités des Utilisateurs).
    groups : a la fin, replies, les peremptions par mois (« Péremptions de décembre : 34 »)."""
    today = today or timezone.localdate()
    lots = Lots.objects.select_related('lot_type').filter(active=True).order_by('lot_type__name', 'name')
    rows = ser.lot_list(lots, today=today)
    result = (_maintenance_events(today, days) + _lot_maintenance_events(today, days) + _list_events(today, days)
              + _expiry_key_events(today, days) + _order_events(today, days) + _storage_verif_events(today, days)
              + _count_events(today, days))
    kind_rank = {key: index for index, key in enumerate(EVENT_KINDS)}
    result.sort(key=lambda row: (row['date'], EVENT_LEVEL_ORDER[row['level']], kind_rank[row['kind']],
                                 row['title']))
    groups = _expiry_groups(rows, today, days)
    counts = Counter(row['kind'] for row in result)
    for group in groups:
        counts[group['kind']] += group['count']
    return {'today': today, 'days': days, 'count': sum(counts.values()),
            'late': sum(1 for row in result if row['late']),
            'kinds': [{'key': key, 'label': label, 'count': counts[key]} for key, label in EVENT_KINDS.items()
                      if counts[key]],
            'events': result, 'groups': groups}
