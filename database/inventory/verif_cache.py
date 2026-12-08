"""Cache de vérif des fronts : tout ce qu'une vérif lit au serveur, chargé d'un coup en arrière-plan.

Une partie de la réserve n'a ni réseau ni wifi : de « Lancer la vérif » à l'envoi, chaque scan doit se traiter sans
attendre le serveur (bip, signalement, désactivation, lot où l'item est rangé). Les fronts chargent donc, au début de
la vérif, le détail de tous les lots actifs, de tous les items qu'on peut encore scanner, des paquets fermés et de
tous les types d'items, puis ne redemandent que ce qui a changé.

Le cache est fait d'enregistrements (« i:<iid> » item, « l:<id> » lot, « p:<id> » paquet fermé, « t:<code> » type
d'item) répartis en BUCKETS seaux selon leur clé. Le front envoie l'empreinte de chacun de ses seaux ; le serveur
renvoie seulement les seaux dont l'empreinte a changé, avec tout leur contenu (un enregistrement absent d'un seau
renvoyé a disparu). Sans empreinte, tout est renvoyé. Le calcul (enregistrements et empreintes) est gardé dans le
cache des calculs lourds (datacache) tant que rien d'utile n'est écrit, et refait en arrière-plan pendant les temps
morts : un front qui charge son cache n'attend plus plusieurs secondes. Les fiches des lots y sont reprises du cache
des fiches (precompute.lot_detail).

Les items d'un lot n'y sont que par leur iid (« items », « missing_items ») : le front les reprend dans les
enregistrements d'items, avec « optional » (items facultatifs dans ce lot). Les clés des lots et les codes des
scellés n'y sont jamais : ils restent contrôlés par le serveur.
"""

from __future__ import annotations

import hashlib
import json
from typing import TYPE_CHECKING, Any

from django.db.models import Q
from django.utils import timezone

from . import datacache, precompute
from . import serializers as ser
from .idendity import anonymized, is_anonymized
from .models import ItemStatus, ItemType, Items, Lots, SealedPacks
from .restock_notes import verif_on

if TYPE_CHECKING:
    from datetime import date

BUCKETS = 256
# items qui ne sont plus dans le stock (supprimes, remplaces) : gardes tant qu'une vieille etiquette peut encore
# trainer dans un sac, pour afficher « Marqué supprimé » sans le serveur
GONE_DAYS = 365
# paquets ouverts depuis plus longtemps : leur etiquette n'est plus scannee
OPENED_PACK_DAYS = 180


def _item_records(today: date) -> dict[str, Any]:
    since = datacache.days_ago(GONE_DAYS)  # a minuit : le cache garde le resultat toute la journee
    queryset = (Items.objects.select_related('pack__item_type', 'location__lot_type')
                .exclude(status__in=(ItemStatus.DELETED, ItemStatus.REPLACED), last_seen__lt=since))
    return {f'i:{item.iid}': ser.item_dict(item, today) for item in queryset.iterator(chunk_size=500)}


def _strip_items(row: dict[str, Any]) -> dict[str, Any]:
    """Lignes d'items d'un lot (detail du lot) remplacees par leurs iids, « optional » a part."""
    optional = [item['iid'] for item in row.get('items', []) + row.get('missing_items', []) if item.get('optional')]
    row['items'] = [item['iid'] for item in row.get('items', [])]
    row['missing_items'] = [item['iid'] for item in row.get('missing_items', [])]
    row['optional_items'] = optional
    return row


def _lot_records() -> dict[str, Any]:
    """Lots globaux et lots seuls, avec tous leurs sous-lots (« descendants ») : le front trouve un sous-lot dans
    l'arbre de son lot global, la vérif se fait toujours depuis le lot global (loadLot)."""
    records = {}
    # lots d'ou part une vérif (Lots.verif_root) : lots seuls ou globaux, et sous-lots d'un parent qui ne « se vérifie
    # pas en entier » (sacs d'un B+) ; un sous-lot du VPS reste dans l'arbre du VPS
    lots = list(Lots.objects.select_related('lot_type', 'replaces').filter(active=True))
    by_id = {lot.id: lot for lot in lots}

    def whole_above(lot: Lots) -> bool:
        seen = {lot.id}
        parent = by_id.get(lot.parent_id or '')
        while parent is not None and parent.id not in seen:
            if parent.lot_type.verif_whole:
                return True
            seen.add(parent.id)
            parent = by_id.get(parent.parent_id or '')
        return False

    roots = [lot for lot in lots if not whole_above(lot)]
    for lot in roots:
        # meme detail que lots/<id>/ (views.lot_detail), sans cle ni depart : la fiche reste en ligne. Repris du cache
        # de la fiche (precompute.lot_detail, prechauffe pour les lots parents), copie avant d'en retirer les items
        data = {key: value for key, value in precompute.lot_detail(lot).items() if key != 'departure'}
        data['verif_live'] = verif_on(lot)
        _strip_items(data)
        data['descendants'] = [_strip_items(dict(row)) for row in data.get('descendants', [])]
        records[f'l:{lot.id}'] = data
    return records


def _pack_records() -> dict[Any, Any]:
    since = datacache.days_ago(OPENED_PACK_DAYS)
    # paquet pre-etiquete (etiquette de paquet ouvert pas dechiree) : garde tant qu'il peut rester dans un sac
    queryset = (SealedPacks.objects.select_related('item_type')
                .exclude(Q(opened__lt=since) & (Q(open_label_key='') | Q(open_label_broken__isnull=False))))
    return {f'p:{pack.id}': ser.sealed_pack_dict(pack) for pack in queryset}


def _type_records() -> dict[str, Any]:
    return {f't:{item_type.type}': ser.item_type_dict(item_type) for item_type in ItemType.objects.all()}


def _records() -> dict[str, Any]:
    """Tous les enregistrements du cache, {cle: valeur}."""
    today = timezone.localdate()
    return {**_type_records(), **_item_records(today), **_pack_records(), **_lot_records()}


def build() -> dict[str, Any]:
    """Tous les enregistrements du cache, {cle: valeur}, garde tant que rien d'utile n'est ecrit (datacache)."""
    return _snapshot()[1]


def _snapshot() -> tuple[dict[int, Any], dict[str, Any]]:
    """(snapshot, enregistrements), gardes en cache (datacache) tant que rien d'utile n'est ecrit et prechauffes
    pendant les temps morts : plusieurs fronts qui chargent leur cache ou se mettent a jour reprennent le meme calcul
    au lieu de le refaire (plusieurs secondes sur la borne). Noms courts sur l'API publique, complets sur l'API
    locale ou distante : une entree par API."""
    def compute() -> tuple[dict[int, Any], dict[str, Any]]:
        records = _records()
        return snapshot(records), records
    return datacache.cached(('verifs_cache', is_anonymized(), timezone.localdate()), compute)


@datacache.register
@datacache.family('lots')  # reprend les fiches des lots (precompute.lot_detail)
def _warm() -> None:
    with anonymized():
        _snapshot()  # web (API publique)
    _snapshot()      # postes


def forget() -> None:
    """Prochain build() recalcule tout (tests, apres une ecriture)."""
    datacache.clear()


def bucket_of(key: str) -> int:
    return hashlib.sha1(key.encode()).digest()[0] % BUCKETS


def _serialized(value: dict[str, Any]) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), default=str)


def snapshot(records: dict[str, Any]) -> dict[int, Any]:
    """{seau: (empreinte, {cle: valeur})} ; empreinte : sha1 des enregistrements du seau, tries par cle."""
    buckets: dict[str, dict[str, Any]] = {}
    for key, value in records.items():
        buckets.setdefault(bucket_of(key), {})[key] = value
    result = {}
    for index in range(BUCKETS):
        content = buckets.get(index, {})
        digest = hashlib.sha1()
        for key in sorted(content):
            digest.update(key.encode())
            digest.update(b'\0')
            digest.update(_serialized(content[key]).encode())
            digest.update(b'\0')
        result[index] = (digest.hexdigest()[:16], content)
    return result


def diff(known: dict[str, str] | None) -> dict[str, Any]:
    """Réponse du serveur au front qui a déjà les seaux `known` ({seau: empreinte}) : les seaux changés seulement.

    {"version": empreinte de tout le cache, "generated": date, "buckets": {seau: {"hash", "records"}}, "count"}"""
    known = known if isinstance(known, dict) else {}
    buckets = _snapshot()[0]
    changed = {}
    total = hashlib.sha1()
    for index in range(BUCKETS):
        digest, content = buckets[index]
        total.update(digest.encode())
        if str(known.get(str(index), known.get(index, ''))) != digest:
            changed[str(index)] = {'hash': digest, 'records': content}
    return {
        'version': total.hexdigest()[:16],
        'generated': timezone.now().isoformat(),
        'buckets_count': BUCKETS,
        'count': sum(len(content) for _, content in buckets.values()),
        'buckets': changed,
    }
