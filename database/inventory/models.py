from __future__ import annotations

from typing import TYPE_CHECKING, Any

# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          models.py
#       -\-    _|__
#        |\___/  . \        Created on 23 Sep. 2026 at 18:37
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

import calendar
import hashlib
import hmac
import re
import secrets
import string
import unicodedata
from datetime import timedelta
from decimal import Decimal
from functools import lru_cache

from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.db import models
from django.db.models import Q
from django.db import transaction
from django.utils import timezone

from .base62 import encode_base62

if TYPE_CHECKING:
    import datetime as dt
    from datetime import date, datetime
    from django.db.models.query import QuerySet

# iid = TYPE (6) + YYYYMMDD (8) + compteur base62 (8)
TYPE_LENGTH = 6
DATE_LENGTH = 8
COUNTER_LENGTH = 8
IID_LENGTH = TYPE_LENGTH + DATE_LENGTH + COUNTER_LENGTH
NO_DATE = '00000000'  # date utilisee dans l'iid pour les items non perissables



def compact_iid(iid: str) -> str:
    """Forme courte d'un iid, imprimee sur les etiquettes (plus courte a coder, plus facile a taper) : date
    « 00000000 » ecrite D, zeros de tete du compteur remplaces par N quand cela en retire au moins deux.
    serphy20261029N7 = serphy2026102900000007, lecglyDN6 = lecgly0000000000000006. La base garde l'iid complet,
    les fronts deplient la forme courte (codes.cpp expand_iid, expandIid de web/app/state.js et scanner.js). Le code
    imprime y ajoute le prefixe d'antenne (item_code)."""
    if len(iid) != IID_LENGTH:
        return iid
    date, counter = iid[TYPE_LENGTH:TYPE_LENGTH + DATE_LENGTH], iid[TYPE_LENGTH + DATE_LENGTH:]
    stripped = counter.lstrip('0')
    short = iid[:TYPE_LENGTH] + ('D' if date == NO_DATE else date)
    return short + ('N' + stripped if stripped and len(counter) - len(stripped) >= 2 else counter)


def _expand_plain_iid(code: str) -> str:
    """iid complet d'un iid sans prefixe d'antenne, en forme courte ou deja complet ; '' sinon."""
    match = re.fullmatch(r'([A-Za-z0-9]{%d})(\d{%d}|D)(N[A-Za-z0-9]{1,%d}|[A-Za-z0-9]{%d})'
                         % (TYPE_LENGTH, DATE_LENGTH, COUNTER_LENGTH - 2, COUNTER_LENGTH), code or '')
    if not match:
        return ''
    type_code, date, counter = match.groups()
    if len(counter) < COUNTER_LENGTH:
        counter = counter[1:].rjust(COUNTER_LENGTH, '0')
    return type_code + (NO_DATE if date == 'D' else date) + counter


# Prefixe d'antenne : 2 lettres majuscules ou chiffres (PC pour Paris Centre, 12 pour le 12e) devant l'iid et l'id du
# lot ou du paquet ferme dans chaque code imprime (item, taches, lot, rangement, scelle, ouverture du scelle, paquet).
# Deux antennes peuvent avoir les memes types, les memes dates et les memes compteurs : sans prefixe, leurs etiquettes
# se confondraient. La base garde les id sans prefixe ; on l'ajoute a l'ecriture d'un code (item_code, lot_code,
# pack_code) et on le retire a la lecture (read_iid, read_id). A la lecture :
#   - notre prefixe : retire ;
#   - pas de prefixe (etiquettes imprimees avant) : le code est a nous ;
#   - prefixe d'une autre antenne : refuse (« Étiquette d'une autre antenne (XX) »).
# Meme regle au poste (codes.cpp) et sur le web (web/app/state.js, scanner.js).
CODE_PREFIX_LENGTH = 2
CODE_PREFIX_RE = re.compile(r'[A-Z0-9]{%d}' % CODE_PREFIX_LENGTH)
LOT_ID_LENGTH = TYPE_LENGTH + COUNTER_LENGTH  # type de lot + compteur base62 (Lots._build_id)
PACK_ID_LENGTH = COUNTER_LENGTH               # compteur base62 (SealedPacks.save)
_code_prefix: str | None = None  # lu une fois : fige apres le premier demarrage


def code_prefix() -> str:
    """Prefixe d'antenne de ce serveur ('' : aucun)."""
    global _code_prefix
    if _code_prefix is None:
        _code_prefix = ServerSettings.get().code_prefix
    return _code_prefix


def forget_code_prefix() -> None:
    """Relire le prefixe en base au prochain code_prefix() (apres l'avoir change)."""
    global _code_prefix
    _code_prefix = None


def item_code(iid: str) -> str:
    """Code imprime d'un item (iid seul du petit QR et du code-barres, id= des URLs item et task) : prefixe + forme
    courte."""
    return code_prefix() + compact_iid(iid)


def lot_code(lot_id: str) -> str:
    """Id d'un lot (ou rangement) dans ses codes imprimes (verif?lot=, seal?lot=, unseal?lot=)."""
    return code_prefix() + lot_id


def pack_code(pack_id: str) -> str:
    """Id d'un paquet ferme dans ses codes imprimes (pack?id=)."""
    return code_prefix() + pack_id


def read_iid(code: str) -> tuple[str, str]:
    """(iid complet local, '') d'un code d'item, avec ou sans prefixe, en forme courte ou complete ; ('', XX) pour
    l'item d'une autre antenne XX ; ('', '') si ce n'est pas un iid. Notre prefixe est essaye en premier."""
    code = code or ''
    own = code_prefix()
    if own and code.startswith(own):
        iid = _expand_plain_iid(code[len(own):])
        if iid:
            return iid, ''
    iid = _expand_plain_iid(code)
    if iid:
        return iid, ''
    prefix = code[:CODE_PREFIX_LENGTH]
    if CODE_PREFIX_RE.fullmatch(prefix) and _expand_plain_iid(code[CODE_PREFIX_LENGTH:]):
        return '', prefix
    return '', ''


def expand_iid(code: str) -> str:
    """iid complet d'un code d'item a nous (voir read_iid) ; '' si ce n'est pas un iid ou s'il est d'une autre
    antenne."""
    return read_iid(code)[0]


def read_id(code: str, length: int) -> tuple[str, str]:
    """(id local, '') d'un id de lot (length LOT_ID_LENGTH) ou de paquet (PACK_ID_LENGTH) lu dans un code ; ('', XX)
    pour celui d'une autre antenne XX. Un id d'une autre longueur est rendu tel quel (ancien code, sans prefixe)."""
    code = code or ''
    prefix = code[:CODE_PREFIX_LENGTH]
    if len(code) == length + CODE_PREFIX_LENGTH and CODE_PREFIX_RE.fullmatch(prefix):
        return (code[CODE_PREFIX_LENGTH:], '') if prefix == code_prefix() else ('', prefix)
    return code, ''


KEY_ALPHABET = string.digits + string.ascii_letters
KEY_LENGTH = 24


def generate_key(length: int = KEY_LENGTH) -> str:
    return ''.join(secrets.choice(KEY_ALPHABET) for _ in range(length))


def hash_key(key: str) -> str:
    """Empreinte SHA-256 d'une cle aleatoire (badge, front distant) : seule l'empreinte est conservee."""
    return hashlib.sha256(key.encode()).hexdigest()


def keys_match(expected: str | None, given: str | None) -> bool:
    if not expected or not given:
        return False
    return hmac.compare_digest(expected.encode(), given.encode())


def qrprotec_setting(name: str) -> Any:
    return settings.QRPROTEC[name]


@lru_cache(maxsize=4096)  # appelee des milliers de fois par « État des lots » sur les memes noms
def name_key(name: str) -> str:
    """Forme d'un nom pour detecter les doublons : sans accents ni casse, espaces reduits (meme regle que
    normalize_search dans l'app : « Sac PSE » et « sac pse » sont le meme nom)."""
    text = unicodedata.normalize('NFKD', str(name or '').replace('œ', 'oe').replace('Œ', 'oe')
                                 .replace('æ', 'ae').replace('Æ', 'ae'))
    text = ''.join(character for character in text if not unicodedata.combining(character))
    return ' '.join(text.casefold().split())


def peremption_code(peremption: date | None) -> str:
    return peremption.strftime('%Y%m%d') if peremption else NO_DATE


# « Au départ » (Hippolyte, 2026-12-03) : ce que l'ecran du depart propose. Mis en avant : un bouton direct (lot C,
# VPS, tente) ; normal : par la recherche ; masque : ni bouton ni recherche (kit accouchement, autopiqueur), mais un
# scan l'ajoute toujours. Sur les types de lots et d'items, et sur un lot (vide : comme son type).
class DepartShow(models.TextChoices):
    FEATURED = 'featured', 'Mis en avant'
    NORMAL = 'normal', 'Normal'
    HIDDEN = 'hidden', 'Masqué'


class SeenWhile(models.TextChoices):
    CREATE = 'create', 'Creation'
    VERIF = 'verif', 'Verification'
    ADD = 'add', 'Ajout a un lot'
    REMOVE = 'remove', 'Retour en stock'
    DELETE = 'delete', 'Suppression manuelle'
    RESTORE = 'restore', 'Restauration'
    OPEN = 'open', 'Ouverture de paquet'
    OUT = 'out', 'Sortie du stock'
    CHECKLIST = 'list', 'Liste de matériel'  # listes supprimees (2026-12-03), gardee pour l'historique
    DEPART = 'depart', 'Départ en poste'
    SPLIT = 'split', 'Découpage'


class LabelStyle(models.TextChoices):
    """Etiquette d'un type d'item, choisie par le poste a l'impression (chacune en version normale, liste de taches
    et a dechirer)."""
    QR = 'qr', 'QR code'                   # QR de l'URL de l'item : ouvre le front web a l'appareil photo
    SMALL = 'small', 'QR code réduit'      # petit QR de l'iid seul (moins deforme sur un objet rond)
    BARCODE = 'barcode', 'Code-barres'     # Code 128 de l'iid seul (objets ronds)
    # planche : une etiquette qui se decoupe en plusieurs petites etiquettes d'items (ex : 5 dosettes de serum phy),
    # chacune avec le petit QR de son iid seul. Le poste remplit le modele (placeholders numerotes {{code1}}...).
    SHEET = 'sheet', 'Planche (plusieurs items par étiquette)'


class ItemStatus(models.TextChoices):
    ACTIVE = 'active', 'Present'
    MISSING = 'missing', 'Disparu'
    REPLACED = 'replaced', 'Remplace'
    DELETED = 'deleted', 'Supprime manuellement'
    # Sorti du stock sans lot (ex : pris pour une intervention) : compte comme utilise s'il n'est pas revu a une
    # verif dans les QRPROTEC['OUT_DAYS'] jours, ou a sa peremption (voir services.expire_out_items)
    OUT = 'out', 'Sorti'
    # Hors lot : item non consommable absent a la verif de son lot (retire du lot), ni dans un lot ni en stock. Il
    # passe en stock quand il est scanne (verif du stock, rangement) ou remis en stock a la main (gestion).
    LOOSE = 'loose', 'Hors lot'


# models.py
def add_months(day: date, months: int) -> date:
    """Meme jour `months` mois plus tard (dernier jour du mois s'il n'existe pas, ex : 31 janvier + 1 = 28 fevrier)."""
    index = day.month - 1 + months
    year, month = day.year + index // 12, index % 12 + 1
    return day.replace(year=year, month=month, day=min(day.day, calendar.monthrange(year, month)[1]))


class ItemsPacksManager(models.Manager):
    def add_items(self, item_type: ItemType, peremption: date | None, count: int, user: str, location: Lots | None = None, context: SeenWhile = SeenWhile.CREATE, sealed_pack: SealedPacks | None = None,
                  now: datetime | None = None, order_line: StockOrder | None = None) -> list[Items]:
        if count <= 0:
            raise ValueError("La quantite doit etre positive")
        if not item_type.physical:
            raise ValueError(f"{item_type.name} est un item sans étiquette : rien à réceptionner")
        if item_type.is_unit_group:
            raise ValueError(f"{item_type.name} est rempli par ses sous-types : réceptionnez un de ses sous-types "
                             "(sachet, flacon, taille…), c'est lui qui a une étiquette")
        if item_type.perissable and peremption is None:
            raise ValueError(f"Le type {item_type.type} est perissable : une date de peremption est obligatoire")
        if not item_type.perissable:
            peremption = None
        now = now or timezone.now()  # meme instant pour plusieurs paquets fermes : une seule reception
        pack_id = f"{item_type.type}{peremption_code(peremption)}"
        # materiel a reviser ou a desinfecter : premiere echeance a la reception + la periodicite du type
        revision_due = add_months(timezone.localdate(now), item_type.revision_months) if item_type.has_revision else None
        disinfection_due = (add_months(timezone.localdate(now), item_type.disinfection_months)
                            if item_type.has_disinfection else None)

        with transaction.atomic():
            pack, _ = self.select_for_update().get_or_create(
                id=pack_id,
                defaults={'item_type': item_type, 'peremption': peremption, 'last_sequence': 0}
            )
            start = pack.last_sequence

            new_items = [
                Items(
                    iid=f"{pack_id}{encode_base62(start + i + 1, length=COUNTER_LENGTH)}",
                    pack=pack,
                    location=location,
                    sealed_pack=sealed_pack,
                    order_line=order_line,
                    last_seen=now,
                    last_seen_by=user,
                    last_seen_while=context,
                    added=now,
                    added_by=user,
                    revision_due=revision_due,
                    disinfection_due=disinfection_due,
                )
                for i in range(count)
            ]
            Items.objects.bulk_create(new_items)
            pack.last_sequence = start + count
            pack.save(update_fields=['last_sequence'])

        return new_items


# Create your models here.


class Sequence(models.Model):
    """Compteur generique (paquets scelles, ...)."""
    name = models.CharField(max_length=32, primary_key=True)
    last_sequence = models.PositiveBigIntegerField(default=0)

    @classmethod
    def next(cls, name: str) -> int:
        with transaction.atomic():
            seq, _ = cls.objects.select_for_update().get_or_create(name=name)
            seq.last_sequence += 1
            seq.save(update_fields=['last_sequence'])
            return seq.last_sequence


def default_gauge_zones() -> list[dict[str, object]]:
    """Zones du cadran par defaut (ItemType.gauge_zones) : rouge sous 50 bar, jaune sous 100, vert jusqu'a 315."""
    return [{'to': 50, 'color': 'red'}, {'to': 100, 'color': 'yellow'}, {'to': 315, 'color': 'green'}]


class ItemType(models.Model):
    type = models.CharField(max_length=TYPE_LENGTH, primary_key=True, editable=False)
    name = models.CharField(max_length=64)
    description = models.TextField(blank=True, default='')
    min_quantity = models.PositiveIntegerField(default=0) # minimum value that should be in stock
    perissable = models.BooleanField(default=False) # if false, date is not mandatory
    default_pack_size = models.PositiveIntegerField(default=1) # nombre d'items dans un paquet a la reception
    low_notified = models.BooleanField(default=False) # alerte "stock bas" deja envoyee (remis a zero au-dessus du minimum)
    empty_notified = models.BooleanField(default=False) # notification "stock vide" deja envoyee (remis a zero au-dessus de 0)
    order_notified = models.BooleanField(default=False) # alerte "commande a passer" deja envoyee (remis a zero sans commande due)
    # Etiquette a dechirer avant utilisation (ex : sachet de plusieurs serums phy etiquete une seule fois) : un
    # item non scanne a une verif est considere comme utilise tout de suite, et les restes du sachet sont perdus.
    tear_off = models.BooleanField(default=False)
    # Etiquette : QR de l'URL, petit QR de l'iid seul ou code-barres de l'iid seul (objets ronds, ou un grand QR
    # deforme par la courbure se lit mal). Le poste choisit le modele de ce style (normal, liste de taches ou a
    # dechirer). Un type ne peut pas etre a la fois a dechirer et a taches.
    label_style = models.CharField(max_length=8, choices=LabelStyle.choices, default=LabelStyle.QR)
    # Consommable (par defaut). Un item non consommable (ex : lecteur de glycemie) ne s'use pas : absent a la verif
    # d'un lot ordinaire, il a ete retire du lot et passe « hors lot » au lieu d'etre compte comme utilise ou disparu.
    consumable = models.BooleanField(default=True)
    # Taches a faire a chaque verif (ex : DAE « voyant vert allume », « electrodes dans leur date ») : scanner l'item
    # (son etiquette de taches ou d'item) ouvre la liste a cocher sur les fronts, et l'item n'est compte comme vu
    # qu'une fois toutes les taches cochees et validees. Liste de libelles, vide = item ordinaire.
    tasks = models.JSONField(default=list, blank=True)
    # Revision periodique du materiel non consommable (ex : aspirateur de mucosites, tous les 3 mois) : 0 = pas de
    # revision. La prochaine revision de chaque item (Items.revision_due) vaut par defaut la date de la revision + ce
    # nombre de mois. Taches de revision a cocher (comme tasks). En retard, l'item reste utilisable (avertissement) si
    # revision_usable, sinon il est a remplacer comme un perime.
    revision_months = models.PositiveIntegerField(default=0)
    revision_tasks = models.JSONField(default=list, blank=True)
    revision_usable = models.BooleanField(default=True)
    # Desinfection periodique (ex : BAVU, attelles a depression), meme principe que la revision mais distincte : un
    # item peut avoir les deux, chacune avec sa periodicite, ses taches et sa prochaine date (Items.disinfection_due).
    disinfection_months = models.PositiveIntegerField(default=0)
    disinfection_tasks = models.JSONField(default=list, blank=True)
    disinfection_usable = models.BooleanField(default=True)
    archived = models.BooleanField(default=False) # plus propose (reception, contenu des lots), desarchivable
    # Item physique (par defaut), avec une etiquette. Faux : item « sans etiquette » (ex : 5 gobelets, 15 sucres, « piles
    # verifiees ») : pas d'etiquette, pas de stock, pas de peremption ; dans un lot, la vérif le coche a la main.
    physical = models.BooleanField(default=True)
    # Item compte (Hippolyte, 2026-12-03) : un item sans etiquette (physical faux) qu'on compte au lieu de le cocher
    # (sucres, gobelets, piles AA). Une etiquette de comptage (dans la pochette, ou dans le stock) ouvre a la vérif
    # un compteur ; le compte est garde par lot (Lots.counts). Le stock est compte a la main de temps en temps
    # (stock_count), et estime entre deux comptes : + receptions, - ce qu'on remet dans les lots (CountMovement).
    counted = models.BooleanField(default=False)
    stock_count = models.IntegerField(null=True, blank=True)  # dernier compte du stock (None : jamais compte)
    stock_counted_at = models.DateTimeField(null=True, blank=True)
    stock_counted_by = models.CharField(max_length=64, blank=True, default='')
    # rangement du stock ou il est range (Hippolyte, 2026-12-03) : son etiquette de comptage du stock y est collee et
    # s'imprime depuis sa fiche (None : stock sans rangement). Le compte reste celui de tout le stock.
    count_storage = models.ForeignKey('Lots', null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    # Attentes en quantite (ex : « 200 mL de serum phy » des recommandations) : un type a unites (unit non vide,
    # ex : « Sérum phy », mL) ne s'imprime pas et n'a pas d'items a lui. Ses sous-types (group) sont des types d'items
    # ordinaires, interchangeables, qui remplissent chacun `fills` unites de ses attentes (sachet de 5 dosettes de
    # 5 mL : 25, flacon : 50). Un attendu du type a unites se compte en unites ; un attendu d'un sous-type dans le
    # meme lot est un minimum de ce sous-type compris dedans (« 200 mL, dont 2 sachets »). Un seul niveau.
    # Type parent sans unite (is_group sans unit, ex : « Bandes » rempli par « Bandes L » et « Bandes S ») : chaque
    # item d'un sous-type y compte pour 1 (fills = 1). is_group est vrai pour tout type parent, avec ou sans unite.
    is_group = models.BooleanField(default=False)
    unit = models.CharField(max_length=16, blank=True, default='')
    group = models.ForeignKey('self', on_delete=models.PROTECT, null=True, blank=True, related_name='subtypes')
    fills = models.PositiveIntegerField(default=1)
    # sous-type propose par defaut (reception, commande, reassort) d'un type a unites
    default_subtype = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    # Objet qu'on peut perdre (ex : ordinateur) : la fiche ouverte par le scan de son etiquette affiche le message
    # « objet perdu » (ServerSettings.lost_object_message, le meme pour tous), sans etat vert, sans lot et sans
    # informations de verif (ces objets ne sont souvent dans aucune verif).
    lost_object = models.BooleanField(default=False)
    # Masque des barres de recherche du web (liste de materiel, reassort note, etiquettes demandees) : type qu'on n'y
    # choisit jamais (ex : serum phy unite (mL)). Il reste partout ailleurs : etat des stocks, lots, verifs, poste.
    web_search_hidden = models.BooleanField(default=False)
    # Jauge de pression (Hippolyte, 2026-12-08, bouteilles d'O2) : a la vérif, scanner l'item ouvre une jauge virtuelle
    # (cadran de 0 a gauge_max bar, en zones de couleur) ou le secouriste place l'aiguille comme sur le manometre de la
    # bouteille et valide (Items.gauge_level). Une bouteille dans le rouge est a remplacer ; dans le jaune, seulement si
    # la regle du lot ne l'accepte pas (LotType.gauge_rules, gauges.py).
    gauge = models.BooleanField(default=False)
    gauge_max = models.PositiveIntegerField(default=315)  # fin de la derniere zone (gauge_zones), garde a jour
    # zones de couleur du cadran, dans l'ordre depuis 0 : [{"to": bar, "color": GAUGE_COLORS}], la derniere finit au
    # maximum (ex : rouge jusqu'a 50, jaune 100, vert 200, blanc 315). Le blanc et le vert comptent comme le vert,
    # l'orange comme le jaune (gauges.GAUGE_STATE).
    gauge_zones = models.JSONField(default=default_gauge_zones)
    # graduations chiffrees affichees sur le cadran (bar, croissantes ; vide : tous les 50 bar environ)
    gauge_ticks = models.JSONField(default=list, blank=True)
    # cadran comme celui de la bouteille (Hippolyte, 2026-12-08) : angle du 0 et angle du maximum, en degres comme sur
    # une horloge (0 : en haut, 90 : a droite), l'aiguille allant du 0 au maximum dans le sens des aiguilles d'une
    # montre (par defaut 0 en bas a gauche, maximum en bas a droite, 270 degres de course)
    gauge_start_angle = models.PositiveSmallIntegerField(default=225)
    gauge_end_angle = models.PositiveSmallIntegerField(default=135)
    # volume en eau de la bouteille (L, 0 : inconnu) : gaz restant ≈ pression × volume, autonomie a chaque debit
    gauge_volume = models.FloatField(default=0)
    # « Au départ » (DepartShow) : mis en avant, normal (recherche) ou masque de l'ecran du depart
    depart_show = models.CharField(max_length=8, choices=DepartShow.choices, default=DepartShow.NORMAL)
    # « Ignorer la valeur recommandée » du minimum en stock (min_advice, Hippolyte 2026-12-05) : sens ignore ('low' :
    # hausse, 'high' : baisse) et valeur recommandee a ce moment. Une hausse ignoree revient si la recommandation monte
    # encore ; une baisse ignoree ne revient que changee en hausse. Effacees quand le minimum change.
    min_ignored_kind = models.CharField(max_length=8, blank=True, default='')
    min_ignored_value = models.PositiveIntegerField(null=True, blank=True)

    @property
    def is_unit_group(self) -> bool:
        """Type parent (attentes en mL, ou sans unite comme « Bandes ») : ni etiquette ni item a lui, rempli par ses
        sous-types."""
        return self.is_group or bool(self.unit)

    @property
    def has_revision(self) -> bool:
        return self.revision_months > 0 and not self.consumable

    @property
    def has_disinfection(self) -> bool:
        return self.disinfection_months > 0 and not self.consumable

    def has_maintenance(self, kind: str) -> bool:
        """Revision ou desinfection periodique (MAINTENANCE) activee sur ce type."""
        return getattr(self, MAINTENANCE[kind]['months']) > 0 and not self.consumable

    @property
    def can_be_optional(self) -> bool:
        """Attendu facultatif d'un type de lot (LotRequirements.optional) : seulement du materiel non consommable sans
        taches a cocher (ex : les casques du VPS). Un sous-lot facultatif (Lots.optional) l'est en entier."""
        return not self.consumable and not self.tasks and self.physical

    def save(self, *args: Any, **kwargs: Any) -> None:
        if self.unit:
            self.is_group = True  # un type a unites est un type parent
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return f"{self.name} ({self.type})"


# Entretien periodique du materiel non consommable : revision et desinfection, deux suivis distincts de meme forme.
# Noms des champs de chacun (ItemType : periodicite, taches, utilisable en retard ; Items : prochaine date, derniere
# faite et par qui) et libelles des fronts.
MAINTENANCE = {
    'revision': {'months': 'revision_months', 'tasks': 'revision_tasks', 'usable': 'revision_usable',
                 'due': 'revision_due', 'at': 'revised_at', 'by': 'revised_by',
                 'label': 'Révision', 'noun': 'révision', 'verb': 'Réviser', 'todo': 'à réviser',
                 'late': 'révision en retard'},
    'disinfection': {'months': 'disinfection_months', 'tasks': 'disinfection_tasks', 'usable': 'disinfection_usable',
                     'due': 'disinfection_due', 'at': 'disinfected_at', 'by': 'disinfected_by',
                     'label': 'Désinfection', 'noun': 'désinfection', 'verb': 'Désinfecter', 'todo': 'à désinfecter',
                     'late': 'désinfection en retard'},
}


def revision_blocked_q(today: date, prefix: str = '') -> Q:
    """Items dont la revision ou la desinfection en retard les rend inutilisables (meme regle que
    Items.needs_replacement)."""
    type_prefix = f'{prefix}pack__item_type__'
    query = Q()
    for fields in MAINTENANCE.values():
        query |= Q(**{f'{prefix}{fields["due"]}__lt': today, f'{type_prefix}{fields["months"]}__gt': 0,
                      f'{type_prefix}consumable': False, f'{type_prefix}{fields["usable"]}': False})
    return query


class ItemsPacks(models.Model):
    """Regroupe les items d'un meme type et d'une meme date : sert de prefixe a l'iid."""
    id = models.CharField(max_length=TYPE_LENGTH + DATE_LENGTH, primary_key=True, editable=False)
    item_type = models.ForeignKey(ItemType, on_delete=models.PROTECT, db_column="type", to_field="type")
    peremption = models.DateField(blank=True, null=True)
    last_sequence = models.PositiveIntegerField(default=0)

    objects = ItemsPacksManager()

    def save(self, *args: Any, **kwargs: Any) -> None:
        if not self.id:
            self.id = self._build_id()
            self.verif_key_expires = self.key_expiration()
        super().save(*args, **kwargs)

    def _build_id(self) -> str:
        return f"{self.item_type_id}{peremption_code(self.peremption)}"


class SealedPacks(models.Model):
    """Paquet ferme (ex: boite de compresses). Les items existent deja en base, leurs etiquettes
    individuelles sont imprimees a l'ouverture du paquet."""
    id = models.CharField(max_length=COUNTER_LENGTH, primary_key=True, editable=False)
    item_type = models.ForeignKey(ItemType, on_delete=models.PROTECT)
    peremption = models.DateField(blank=True, null=True)
    count = models.PositiveIntegerField()
    created = models.DateTimeField(default=timezone.now)
    created_by = models.CharField(max_length=32)
    opened = models.DateTimeField(blank=True, null=True)
    opened_by = models.CharField(max_length=32, blank=True, default='')
    # etiquettes individuelles des items imprimees (au poste, a l'ouverture ou depuis la demande envoyee du web) :
    # seulement alors le contenu peut etre pre-etiquete (voir packs.py)
    labels_printed = models.DateTimeField(blank=True, null=True)
    # Paquet pre-etiquete : ouvert, items etiquetes puis remis dans le paquet, ferme par une etiquette de paquet
    # ouvert (pack?id=ID&o=CLE) a dechirer a l'ouverture. Elle compte en verif les items qu'elle couvre
    # (open_label_items) tant qu'aucun n'a ete scanne seul, n'a change de lot ou n'est sorti du stock. Nouvelle cle a
    # chaque impression : une ancienne etiquette ne vaut plus rien.
    open_label_key = models.CharField(max_length=32, blank=True, default='')
    open_label_at = models.DateTimeField(blank=True, null=True)
    open_label_by = models.CharField(max_length=64, blank=True, default='')
    open_label_items = models.JSONField(default=list, blank=True)
    open_label_broken = models.DateTimeField(blank=True, null=True)
    open_label_broken_reason = models.CharField(max_length=128, blank=True, default='')

    def check_open_label(self, key: str) -> bool:
        return bool(self.open_label_key) and keys_match(self.open_label_key, key)

    def save(self, *args: Any, **kwargs: Any) -> None:
        if not self.id:
            self.id = encode_base62(Sequence.next('sealed_pack'), length=COUNTER_LENGTH)
        super().save(*args, **kwargs)


class Items(models.Model):
    iid = models.CharField(max_length=IID_LENGTH, primary_key=True, editable=False)
    pack = models.ForeignKey(ItemsPacks, on_delete=models.PROTECT, related_name="items")
    location = models.ForeignKey(
        'Lots',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='items',
    ) # None = en stock
    sealed_pack = models.ForeignKey(
        SealedPacks, on_delete=models.SET_NULL, null=True, blank=True, related_name='items'
    )
    status = models.CharField(max_length=8, choices=ItemStatus.choices, default=ItemStatus.ACTIVE, db_index=True)
    missed_verifs = models.PositiveIntegerField(default=0) # nombre de verifs consecutives sans le voir
    last_seen = models.DateTimeField()
    last_seen_by = models.CharField(max_length=64) # should be user id but could be something else
    last_seen_while = models.CharField(max_length=8, choices=SeenWhile.choices)
    added = models.DateTimeField()
    added_by = models.CharField(max_length=32) # should be user as well (and admin)
    deleted = models.DateTimeField(blank=True, null=True)
    deleted_by = models.CharField(max_length=32, blank=True, default='')
    deleted_reason = models.CharField(max_length=128, blank=True, default='')
    # signalements ouverts (ProblemReport non resolus, voir reports.refresh_item) : signale, et signale comme
    # inutilisable (a remplacer comme un perime : il ne compte plus dans le lot)
    reported = models.BooleanField(default=False)
    unusable = models.BooleanField(default=False)
    # desactive par un responsable (rappel produit, non-conformite) : invalide comme un perime, a remplacer
    disabled = models.BooleanField(default=False)
    disabled_reason = models.CharField(max_length=128, blank=True, default='')
    disabled_at = models.DateTimeField(blank=True, null=True)
    disabled_by = models.CharField(max_length=64, blank=True, default='')
    # revision (ItemType.revision_months) : date de la prochaine revision et derniere revision faite
    revision_due = models.DateField(blank=True, null=True)
    revised_at = models.DateTimeField(blank=True, null=True)
    revised_by = models.CharField(max_length=64, blank=True, default='')
    # desinfection (ItemType.disinfection_months) : meme principe que la revision, suivie a part
    disinfection_due = models.DateField(blank=True, null=True)
    disinfected_at = models.DateTimeField(blank=True, null=True)
    disinfected_by = models.CharField(max_length=64, blank=True, default='')
    # ligne de commande fournisseur d'ou vient l'item (reception d'une commande, voir purchases.py) : son prix d'achat
    order_line = models.ForeignKey('StockOrder', on_delete=models.SET_NULL, null=True, blank=True, related_name='items')
    # jauge (ItemType.gauge) : derniere pression relevee (bar, None : jamais relevee), quand et par qui, et verdict de
    # gauges.refresh (GaugeVerdict, '' : bonne) : une bouteille a remplacer ne compte plus dans son lot
    gauge_level = models.PositiveIntegerField(null=True, blank=True)
    gauge_at = models.DateTimeField(null=True, blank=True)
    gauge_by = models.CharField(max_length=64, blank=True, default='')
    gauge_replace = models.CharField(max_length=8, blank=True, default='')

    @property
    def item_type(self) -> ItemType:
        return self.pack.item_type

    @property
    def peremption(self) -> date | None:
        return self.pack.peremption

    def is_expired(self, today: date | None = None) -> bool:
        peremption = self.pack.peremption
        if peremption is None:
            return False
        return peremption < (today or timezone.localdate())

    def maintenance_late(self, kind: str, today: date | None = None) -> bool:
        """Revision ou desinfection en retard (date prevue passee)."""
        due = getattr(self, MAINTENANCE[kind]['due'])
        return self.item_type.has_maintenance(kind) and due is not None and due < (today or timezone.localdate())

    def revision_late(self, today: date | None = None) -> bool:
        """Revision en retard (date de prochaine revision passee)."""
        return self.maintenance_late('revision', today)

    def disinfection_late(self, today: date | None = None) -> bool:
        return self.maintenance_late('disinfection', today)

    def maintenance_blocked(self, today: date | None = None) -> bool:
        """Revision ou desinfection en retard sur un type qui ne permet pas de l'utiliser en retard."""
        return any(self.maintenance_late(kind, today) and not getattr(self.item_type, fields['usable'])
                   for kind, fields in MAINTENANCE.items())

    def needs_replacement(self, today: date | None = None) -> bool:
        """Perime, signale inutilisable, desactive ou revision/desinfection en retard bloquante : ne compte plus dans
        son lot et doit etre remplace."""
        return (self.unusable or self.disabled or self.is_expired(today) or self.maintenance_blocked(today)
                or bool(self.gauge_replace))

    def touch(self, user: str, context: SeenWhile, now: datetime | None = None) -> None:
        self.last_seen = now or timezone.now()
        self.last_seen_by = user
        self.last_seen_while = context


class ItemRevision(models.Model):
    """Revision ou desinfection faite sur un item (materiel non consommable, ItemType.revision_months ou
    disinfection_months) : taches cochees, prochaine echeance prevue. `manual` : date saisie a la main par le TECH
    (cycle recale, pas d'entretien fait dans le logiciel)."""
    item = models.ForeignKey(Items, on_delete=models.CASCADE, related_name='revisions')
    kind = models.CharField(max_length=16, default='revision')  # cle de MAINTENANCE
    manual = models.BooleanField(default=False)
    at = models.DateTimeField(default=timezone.now)
    by = models.CharField(max_length=64)
    tasks = models.JSONField(default=list, blank=True)  # taches cochees
    next_due = models.DateField()
    note = models.CharField(max_length=256, blank=True, default='')

    class Meta:
        ordering = ['-at']


class LotType(models.Model):
    type = models.CharField(max_length=TYPE_LENGTH, primary_key=True)
    name = models.CharField(max_length=64)
    description = models.TextField(blank=True, default='')
    created = models.DateTimeField(default=timezone.now)
    created_by = models.CharField(max_length=32, blank=True, default='')
    version = models.PositiveIntegerField(default=1)
    valid_version = models.PositiveIntegerField(default=1)
    # Rangement du stock (armoire, tiroir...) : les items ranges dans un lot de ce type restent en stock.
    # Un rangement est toujours un lot unique, sans contenu attendu, et son etiquette privee n'expire pas.
    storage = models.BooleanField(default=False)
    # Lot unique (ex : un VPS, une de ses armoires) : son lot est cree avec le type et il n'y en a jamais d'autre
    unique = models.BooleanField(default=False)
    # Scelle obligatoire (ex : kit accouchement) : un lot de ce type ouvert est rouge, et reste rouge (« doit etre
    # scelle ») apres une verif complete, jusqu'a un nouveau scelle.
    seal_required = models.BooleanField(default=False)
    archived = models.BooleanField(default=False) # plus propose a la creation de lots, desarchivable
    # Emplacements du contenu attendu (ex : pochette bleue, poche avant), dans l'ordre de la vérif : les attendus sont
    # regroupes par emplacement dans cet ordre (fiche, verif, fiche PDF). Tenu a jour avec les exigences.
    locations = models.JSONField(default=list, blank=True)
    # Referentiel (ex : la liste du B+ d'apres les recommandations du ministere) : seulement le contenu obligatoire,
    # sans emplacements. Quand des rangements le repartissent (part_of), un lot de ce type n'attend rien lui-meme :
    # son contenu est porte par ses sous-lots (ses sacs), et la couverture compare leur somme a cette liste.
    referentiel = models.BooleanField(default=False)
    # Rangement d'un referentiel (ex : « Sac de soin » et « Sac O2 » du B+, « Sac de soin du VPS ») : contenu range
    # par emplacements, sa part de la liste du referentiel et ce qu'il a en plus.
    part_of = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='rangements')
    # « Au départ » (DepartShow) : mis en avant, normal (recherche) ou masque de l'ecran du depart
    depart_show = models.CharField(max_length=8, choices=DepartShow.choices, default=DepartShow.NORMAL)
    # pris sans scanner au depart (ex : le VPS, dont on ne scanne pas l'etiquette) : ajoute a la main seulement, ses
    # sous-lots a place fixe partent avec lui
    depart_no_scan = models.BooleanField(default=False)
    # « Se vérifie en entier » (Hippolyte, 2026-12-05) : le VPS part et rentre en bloc, scanner une de ses armoires
    # lance la vérif en cascade de tout le VPS. Decoche (B+, simple raccourci pour deux sacs) : scanner un sac = la
    # vérif de ce sac seul, sans parler du B+ (Lots.verif_root).
    verif_whole = models.BooleanField(default=False)
    # Regle des jauges (Hippolyte, 2026-12-08 : « dans le VPS, on accepte 2 bouteilles d'O2 dans le jaune si une 3e est
    # dans le vert ») : {type d'item a jauge: N}, dans un lot de ce type et ses sous-lots, au moins N items de ce type
    # dans le vert, les autres peuvent etre dans le jaune. Sans regle (ni sur le lot ni sur un lot parent), toutes
    # doivent etre dans le vert. Voir gauges.py.
    gauge_rules = models.JSONField(default=dict, blank=True)

    def __str__(self) -> str:
        return f"{self.name} ({self.type})"


class LotSequence(models.Model):
    lot_type = models.OneToOneField(LotType, on_delete=models.PROTECT, primary_key=True)
    last_sequence = models.PositiveIntegerField(default=0)


class LotRequirements(models.Model): # Pour mettre un item dans un lot
    lot_type = models.ForeignKey(LotType, on_delete=models.CASCADE, related_name="requirements")
    item_type = models.ForeignKey(ItemType, on_delete=models.PROTECT)
    quantity = models.PositiveIntegerField(default=1)
    location = models.CharField(max_length=64, blank=True, default='') # ex: "pochette bleue"
    # facultatif a la verif (ex : les casques du VPS) : le lot se valide sans, mais on peut les scanner pour savoir ou
    # ils sont. Non scannes, ils restent ou ils etaient (ni manquants, ni hors lot). Seulement pour du materiel non
    # consommable sans taches (ItemType.can_be_optional), sinon sans effet.
    optional = models.BooleanField(default=False)

    class Meta:
        unique_together = [('lot_type', 'item_type')]


class SlotMode(models.TextChoices):
    FIXED = 'fixed', 'Fixe'
    ASSEMBLY = 'assembly', "À l'assemblage"


class LotTypeSlot(models.Model):
    """Lot exige par un type de lot (ex : « 1 lot B+ » dans le VPS ou le C, « Lot V ou B+ ou VPS » dans le CAI).

    - fixe : le sous-lot y est range pour de bon (le B+ du VPS) ; il n'est jamais propose ailleurs. Il peut etre
      remplace par un lot non fixe d'un type accepte quand il a un probleme (Lots.replaces), jamais l'inverse ;
    - a l'assemblage : n'importe quel lot libre d'un type accepte, choisi quand on assemble (le B+ d'un C), et libere
      ensuite (Lots.assembled).
    Une place fixe non facultative vide rend le lot incomplet ; une place a l'assemblage vide montre les lots
    disponibles."""
    lot_type = models.ForeignKey(LotType, on_delete=models.CASCADE, related_name='slots')
    name = models.CharField(max_length=64)
    accepted = models.JSONField(default=list)  # codes des types de lots acceptes
    quantity = models.PositiveIntegerField(default=1)
    mode = models.CharField(max_length=8, choices=SlotMode.choices, default=SlotMode.FIXED)
    optional = models.BooleanField(default=False)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ['order', 'pk']


class KeyExpiry(models.IntegerChoices):
    """Etape d'expiration d'une cle (etiquette privee de lot, badge) deja annoncee aux admins : une seule alerte
    par etape, remise a zero au renouvellement."""
    VALID = 0, 'Valide'
    SOON = 1, 'Expire bientôt'
    EXPIRED = 2, 'Expirée'

    @classmethod
    def of(cls, expires: date, today: date, warning_days: int) -> KeyExpiry:
        if expires < today:
            return cls.EXPIRED
        if expires <= today + timedelta(days=warning_days):
            return cls.SOON
        return cls.VALID


# Le stock : lot global de tous les rangements du stock (armoires, tiroirs), pour les verifier a la suite. Il existe
# toujours (cree par la migration 0024) et ne peut etre ni cree ni archive par les utilisateurs.
STOCK_LOT_TYPE = 'stock0'
STOCK_LOT_NAME = 'Stock'
# Genre d'un rangement du stock par defaut (Lots.storage_kind)
STORAGE_KIND_DEFAULT = 'rangement'


def storage_kind_value(value: str | None) -> str:
    """Genre de rangement saisi : texte libre, 32 caracteres, « rangement » s'il est vide."""
    return ' '.join(str(value or '').split())[:32] or STORAGE_KIND_DEFAULT


def stock_lot_name(taken: QuerySet) -> str:
    """Nom du lot du stock : « Stock », sauf si un autre lot actif porte deja ce nom (taken : noms deja pris)."""
    keys = {name_key(name) for name in taken}
    for name in (STOCK_LOT_NAME, 'Stock général', 'Stock (rangements)'):
        if name_key(name) not in keys:
            return name
    return f'Stock {generate_key(4)}'


def lot_keys_expire() -> bool:
    """Les etiquettes cles n'autorisent plus rien quand le badge est obligatoire (nom declare desactive) : avec un
    badge, l'etiquette publique suffit. Leur date d'expiration n'est alors plus appliquee (ni refus, ni alerte, ni
    tache) ; elle reprend effet si le nom declare est autorise."""
    return ServerSettings.get().declared_identity


def default_lot_key_expiration() -> date:
    return timezone.localdate() + timedelta(days=qrprotec_setting('LOT_KEY_VALIDITY_DAYS'))


def custom_order_key(lot: Lots) -> tuple[bool, int]:
    """Cle de tri de l'ordre choisi (Lots.sort_order) : les lots ranges d'abord, dans leur ordre, les autres apres.
    A combiner avec l'ordre d'origine, ou dans un tri stable."""
    return (lot.sort_order is None, lot.sort_order or 0)


class Lots(models.Model):
    id = models.CharField(max_length=16, primary_key=True, editable=False)
    lot_type = models.ForeignKey(LotType, on_delete=models.PROTECT, db_column='type', to_field='type')
    version = models.PositiveIntegerField()
    verif_key = models.CharField(max_length=32, default=generate_key)
    # vide : n'expire jamais (rangement du stock, etiquette a l'interieur d'une salle fermee)
    verif_key_expires = models.DateField(default=default_lot_key_expiration, null=True, blank=True)
    key_expiry_stage = models.PositiveSmallIntegerField(default=0)  # alerte d'expiration envoyee (voir KeyExpiry)
    created = models.DateTimeField(default=timezone.now)
    created_by = models.CharField(max_length=32)
    last_used = models.DateTimeField(blank=True, null=True)
    last_used_by = models.CharField(max_length=64, blank=True, default='')
    last_verif = models.DateTimeField(blank=True, null=True)
    last_verif_by = models.CharField(max_length=64, blank=True, default='')
    last_verif_while = models.CharField(max_length=8, blank=True, default='')
    # Scelle : le lot ne peut pas etre ouvert sans briser le scelle, il n'a donc pas besoin de verif.
    # seal_code change a chaque scellage : l'etiquette d'un ancien scelle n'est plus valide.
    is_sealed = models.BooleanField(default=False)
    sealed = models.DateTimeField(blank=True, null=True)
    sealed_by = models.CharField(max_length=64, blank=True, default='')
    seal_number = models.CharField(max_length=32, blank=True, default='') # numero du scelle physique
    seal_code = models.CharField(max_length=32, blank=True, default='')
    # Etiquette d'ouverture, rangee a l'interieur du lot scelle : la scanner ouvre le scelle. Le code est garde
    # apres l'ouverture (scan anonyme signe ensuite) et change au prochain scellage.
    seal_open_code = models.CharField(max_length=32, blank=True, default='')
    unsealed = models.DateTimeField(blank=True, null=True)
    unsealed_by = models.CharField(max_length=64, blank=True, default='')
    # Reassort : items ajoutes sans verif complete. Le lot est signale « verif recommandee » (orange)
    # jusqu'a la prochaine verif.
    verif_recommended = models.BooleanField(default=False)
    restocked = models.DateTimeField(blank=True, null=True)
    restocked_by = models.CharField(max_length=64, blank=True, default='')
    restocked_count = models.PositiveIntegerField(default=0)  # items ajoutes depuis la derniere verif
    # Rentre avec une liste de materiel (nom de la liste) : verif recommandee jusqu'a la prochaine verif
    back_from_list = models.CharField(max_length=80, blank=True, default='')
    # Marque « utilise » par un secouriste (bouton de la fiche) : verif recommandee jusqu'a la prochaine verif
    marked_used = models.DateTimeField(blank=True, null=True)
    marked_used_by = models.CharField(max_length=64, blank=True, default='')
    # Sorties depuis la derniere verif complete (liste de depart validee avec le lot, lot marque utilise) : credit de
    # confiance du reassort quand le reglage restock_verif_recommended est decoche (ServerSettings.restock_credit_*)
    outings = models.PositiveIntegerField(default=0)
    # Items reassortis depuis la derniere verif complete (tous les reassorts, credit ou non) : plus il y en a, moins
    # le lot est fiable ; au-dela de ServerSettings.restock_credit_items, le credit de confiance est epuise
    restocked_items = models.PositiveIntegerField(default=0)
    # « Vérif nécessaire » (bouton de la gestion et des admins sur la fiche) : rouge jusqu'a la prochaine verif
    verif_required = models.BooleanField(default=False)
    verif_required_at = models.DateTimeField(blank=True, null=True)
    verif_required_by = models.CharField(max_length=64, blank=True, default='')
    # Materiel le plus utilise du lot ({type: items utilises sur l'annee}, les plus utilises seulement), recalcule au
    # demarrage du serveur puis chaque jour (restock_notes.update_usage) : ordre de la liste « Noter le réassort »
    restock_usage = models.JSONField(default=dict, blank=True)
    # Revision et desinfection periodiques du lot lui-meme (ex : la cellule du VPS), reglees lot par lot (0 mois :
    # aucune) : date prevue, derniere faite et par qui. En retard : avertissement seulement, le lot reste utilisable.
    # Memes noms de champs que pour les items (MAINTENANCE).
    revision_months = models.PositiveIntegerField(default=0)
    revision_due = models.DateField(blank=True, null=True)
    revised_at = models.DateTimeField(blank=True, null=True)
    revised_by = models.CharField(max_length=64, blank=True, default='')
    disinfection_months = models.PositiveIntegerField(default=0)
    disinfection_due = models.DateField(blank=True, null=True)
    disinfected_at = models.DateTimeField(blank=True, null=True)
    disinfected_by = models.CharField(max_length=64, blank=True, default='')
    active = models.BooleanField(default=True)
    name = models.CharField(max_length=64)
    # Lot global (ex : un B+ compose d'un sac de soin et d'un sac d'O2, un VPS compose d'armoires et d'un B+).
    # Chaque sous-lot a ses propres etiquettes et se verifie seul ou avec les autres sous-lots du meme lot global.
    parent = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='children')
    # Ou trouver l'etiquette privee dans le lot (ex : « poche intérieure du couvercle »), affiche quand elle manque
    key_location = models.CharField(max_length=128, blank=True, default='')
    # Ordre des emplacements propre a ce lot (ex : le sac du VPS n'est pas range comme celui du lot A). Vide : celui
    # du type de lot (LotType.locations). Tenu a jour avec le contenu propre du lot (LotContent).
    locations = models.JSONField(default=list, blank=True)
    # sous-lot facultatif a la verif de son lot parent : le parent se valide sans lui (son etat compte quand meme dans
    # celui du lot global, pas sa date de verif), et tout son contenu est facultatif (voir LotRequirements.optional), sauf en « vérif complète »
    optional = models.BooleanField(default=False)
    # Sous-lot facultatif a vérif periodique (Hippolyte, 2026-12-03, ex : la boite de piles de rechange) : entre deux
    # echeances, scanner son etiquette de l'exterieur suffit a la vérif de son parent (comme un scelle) ; a l'echeance
    # (storage_checks.optional_due : d'apres ce qu'on en consomme, de 1 a 6 mois), il faut l'ouvrir et le verifier.
    # content_checked : derniere vérif ou il a ete ouvert (son contenu verifie), pas un simple scan de l'etiquette.
    optional_periodic = models.BooleanField(default=False)
    content_checked = models.DateTimeField(blank=True, null=True)
    optional_due = models.DateField(blank=True, null=True)  # prochaine ouverture (None : jamais ouvert, a ouvrir)
    # Items sans etiquette (ItemType.physical faux) laisses non coches a la derniere vérif de ce lot : ils manquent jusqu'a
    # la prochaine. Vide : tout est la (on fait confiance aux secouristes entre deux vérifs).
    unchecked = models.JSONField(default=list, blank=True)
    # Items comptes (ItemType.counted) : {type: nombre} du dernier compte a la vérif de ce lot. Absent : jamais
    # compte, on fait confiance (le compte attendu est la).
    counts = models.JSONField(default=dict, blank=True)
    # Sous-lot range dans son parent par une place « a l'assemblage » (LotTypeSlot) : temporaire, libere ensuite
    assembled = models.BooleanField(default=False)
    # Lot qui tient la place fixe d'un autre (le sac de soin du VPS en panne) et lot parent d'ou il vient, pour l'y
    # remettre quand l'original reprend sa place
    replaces = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='replaced_by')
    borrowed_from = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='lent')
    # Sac de rechange : un lot d'un rangement (LotType.part_of, ex : un sac de soin du B+) se range toujours dans un
    # lot ; seul un sac de rechange peut rester libre (assemblage, remplacement d'un sac en panne)
    spare = models.BooleanField(default=False)
    # Web, hors de la fiche du lot : nom seul, sans son type dessous (le nom le dit deja : « Sac PSE A »). Coche tout
    # seul quand le nom donne au lot contient son type (type_in_name), modifiable a la main au poste
    hide_type = models.BooleanField(default=False)
    # Cache dans la hierarchie de la vérif en cascade (ex : le B+ du VPS) : ses sous-lots y apparaissent comme s'ils
    # etaient directement dans son parent. Sans effet sur un lot qui attend ou contient des items lui-meme
    # (services.hidden_in_verif). La gestion affiche toujours la vraie hierarchie.
    hidden_in_verif = models.BooleanField(default=False)
    # « Au départ » de ce lot (DepartShow), vide : comme son type (ex : un B+ de reserve masque)
    depart_show = models.CharField(max_length=8, blank=True, default='')
    # Ordre choisi par la TECH parmi les lots du meme niveau (lots globaux entre eux, sous-lots d'un meme lot entre
    # eux), ecran « Ordre des lots » : departage les lots de meme couleur apres le tri rouge > orange > vert. Vide :
    # apres les lots ranges, dans l'ordre d'origine (type puis nom pour les lots globaux, nom pour les sous-lots).
    sort_order = models.PositiveIntegerField(null=True, blank=True)
    # Genre d'un rangement du stock (ex : pièce, armoire, tiroir, carton), texte libre : affiche a cote de son nom
    # et placeholder {{rangement}} de son etiquette (« {{rangement}} du stock » → « armoire du stock »). Sans effet
    # sur un lot ordinaire.
    storage_kind = models.CharField(max_length=32, blank=True, default=STORAGE_KIND_DEFAULT)
    # Ou se trouve un rangement du stock, pour qui doit le chercher (ex : « sous-sol, porte du fond à gauche »), texte
    # libre affiche a la loupe de l'ecran de reassort du web. Sans effet sur un lot ordinaire.
    storage_location = models.CharField(max_length=200, blank=True, default='')
    # Rangement de reserve (et tout ce qu'il contient) : absent de « ou prendre » de l'ecran de reassort du web tant
    # qu'un autre rangement a l'item, pour que les secouristes vident d'abord les autres. Sans effet sur un lot ordinaire.
    storage_reserve = models.BooleanField(default=False)

    def save(self, *args: Any, **kwargs: Any) -> None:
        if not self.version:
            self.version = self.lot_type.version
        if not self.id:
            self.id = self._build_id()
            self.verif_key_expires = self.key_expiration()
        super().save(*args, **kwargs)

    def _build_id(self) -> str:
        with transaction.atomic():
            seq, _ = LotSequence.objects.select_for_update().get_or_create(
                lot_type=self.lot_type
            )
            seq.last_sequence += 1
            seq.save(update_fields=['last_sequence'])
            unique_part = encode_base62(seq.last_sequence, length=8)
        return f"{self.lot_type_id}{unique_part}"

    def key_expiration(self) -> date | None:
        """Expiration d'une nouvelle cle : aucune pour un rangement du stock."""
        return None if self.lot_type.storage else default_lot_key_expiration()

    def check_key(self, key: str | None) -> bool:
        return self.key_status(key) == 'valid'

    def key_status(self, key: str | None) -> str:
        """Cle d'une etiquette privee scannee : 'valid', 'expired' (bonne cle, date depassee) ou 'wrong'."""
        if not keys_match(self.verif_key, key):
            return 'wrong'
        if self.verif_key_expires is not None and self.verif_key_expires < timezone.localdate() and lot_keys_expire():
            return 'expired'
        return 'valid'

    def key_hint(self) -> str:
        """Explication de l'etiquette privee pour qui ne la connait pas, avec son emplacement s'il est renseigne."""
        hint = "L'étiquette clé est un QR code rangé à l'intérieur du lot"
        return hint + (f" ({self.key_location})." if self.key_location else ".")

    def rotate_key(self) -> None:
        self.verif_key = generate_key()
        self.verif_key_expires = self.key_expiration()
        self.key_expiry_stage = KeyExpiry.VALID

    def check_seal(self, code: str) -> bool:
        return self.is_sealed and keys_match(self.seal_code, code)

    def check_seal_open(self, code: str) -> bool:
        return bool(self.seal_open_code) and keys_match(self.seal_open_code, code)

    @property
    def storage(self) -> bool:
        return self.lot_type.storage

    @property
    def is_stock(self) -> bool:
        """Lot du stock (lot global des rangements du stock)."""
        return self.lot_type_id == STOCK_LOT_TYPE

    @classmethod
    def stock(cls) -> Lots | None:
        """Lot du stock, recree s'il manque (base creee avant la migration 0024 puis videe, par exemple)."""
        lot = cls.objects.select_related('lot_type').filter(lot_type_id=STOCK_LOT_TYPE).order_by('-active', 'created').first()
        if lot is None:
            lot_type, _ = LotType.objects.get_or_create(type=STOCK_LOT_TYPE, defaults={
                'name': STOCK_LOT_NAME, 'description': 'Lot global de tous les rangements du stock.',
                'storage': True, 'unique': True, 'created_by': 'qrprotec'})
            name = stock_lot_name(cls.objects.filter(active=True).values_list('name', flat=True))
            lot = cls(lot_type=lot_type, name=name, created_by='qrprotec')
            lot.save()
        elif not lot.active:
            lot.active = True
            lot.save(update_fields=['active'])
        return lot

    def ancestors(self) -> list[Lots]:
        """Lots parents, du parent direct au lot global."""
        chain = []
        seen = {self.id}
        lot = self.parent
        while lot is not None and lot.id not in seen:
            chain.append(lot)
            seen.add(lot.id)
            lot = lot.parent
        return chain

    def type_in_name(self) -> bool:
        """Le nom du lot contient deja son type, sans casse ni accents. Jamais pour un rangement du stock : son
        genre (Armoire, Tiroir...) reste toujours sous son nom."""
        if self.lot_type.storage:
            return False
        return bool(name_key(self.lot_type.name)) and name_key(self.lot_type.name) in name_key(self.name)

    def root(self) -> Lots:
        chain = self.ancestors()
        return chain[-1] if chain else self

    def verif_root(self) -> Lots:
        """Lot d'ou part la vérif de ce lot : le plus haut parent dont le type « se vérifie en entier » (VPS), sinon
        le lot lui-meme (un sac du B+ se verifie seul)."""
        top = self
        for parent in self.ancestors():
            if parent.lot_type.verif_whole:
                top = parent
        return top

    def descendants(self, include_self: bool = True) -> list[Lots]:
        """Sous-lots actifs, en profondeur d'abord (ordre d'affichage), le lot lui-meme en tete."""
        by_parent: dict[str | None, list[Lots]] = {}
        for lot in Lots.objects.select_related('lot_type').filter(active=True, parent__isnull=False):
            by_parent.setdefault(lot.parent_id, []).append(lot)
        for children in by_parent.values():
            children.sort(key=lambda child: (*custom_order_key(child), child.name.lower(), child.id))
        result = []
        seen = set()

        def walk(lot: Lots, depth: int) -> None:
            if lot.id in seen:
                return
            seen.add(lot.id)
            lot.depth = depth
            result.append(lot)
            for child in by_parent.get(lot.id, []):
                walk(child, depth + 1)

        walk(self, 0)
        return result if include_self else result[1:]

    def __str__(self) -> str:
        return f"{self.name} ({self.id})"


class LotContent(models.Model):
    """Contenu propre a un lot, par-dessus celui de son type (LotRequirements) : items en plus (extra, ajoutes a la
    quantite du type, ou seuls si le type n'en attend pas) et emplacement dans ce lot. Un rangement du stock n'en a
    jamais."""
    lot = models.ForeignKey(Lots, on_delete=models.CASCADE, related_name='content')
    item_type = models.ForeignKey(ItemType, on_delete=models.PROTECT)
    extra = models.PositiveIntegerField(default=0)
    # Retires de la quantite du type dans ce lot : repartition du referentiel entre les sacs d'un lot global (la
    # cardio-pompe dans le sac d'O2 de ce B+ au lieu de son sac de soin). Seulement pour un lot d'un rangement.
    removed = models.PositiveIntegerField(default=0)
    # None : l'emplacement du type de lot ; '' : sans emplacement dans ce lot
    location = models.CharField(max_length=64, null=True, blank=True)

    class Meta:
        unique_together = [('lot', 'item_type')]


class OperationKind(models.TextChoices):
    VERIF = 'verif', 'Vérif'
    STOCK_VERIF = 'stock_verif', 'Vérif du stock'
    RESTOCK = 'restock', 'Réassort'
    REMOVE = 'remove', 'Retrait vers le stock'
    SEAL = 'seal', 'Scellage'
    UNSEAL = 'unseal', 'Ouverture de scellé'
    RECEPTION = 'reception', 'Réception'
    ITEM_DELETE = 'item_delete', "Suppression d'item"
    ITEM_RESTORE = 'item_restore', "Restauration d'item"
    ITEM_DISABLE = 'item_disable', "Désactivation d'item"
    ITEM_ENABLE = 'item_enable', "Réactivation d'item"
    ITEM_SPLIT = 'item_split', "Découpage d'item"
    ITEM_OUT = 'item_out', 'Sortie du stock'
    ITEM_OUT_USED = 'item_out_used', 'Sortie non revenue'
    PACK_OPEN = 'pack_open', 'Ouverture de paquet'
    PACK_CLOSE = 'pack_close', 'Paquet refermé'
    PACK_PRELABEL = 'pack_label', 'Paquet pré-étiqueté'
    LOT = 'lot', 'Gestion des lots'
    LOT_KEY = 'lot_key', 'Étiquette clé renouvelée'
    CATALOG = 'catalog', "Types d'items et de lots"
    USER = 'user', 'Utilisateurs'
    SETTINGS = 'settings', 'Réglages'
    REPORT = 'report', 'Signalement'
    REVISION = 'revision', 'Révision de matériel'
    DISINFECTION = 'disinfection', 'Désinfection de matériel'
    CHECKLIST = 'checklist', 'Liste de matériel'  # listes supprimees (2026-12-03), gardee pour l'historique
    DEPART = 'depart', 'Départ en poste'
    LOT_USED = 'lot_used', 'Lot marqué utilisé'
    LOT_REPORT = 'lot_report', "Rapport d'état de lot"
    ORDER = 'order', 'Commande'
    TODO = 'todo', 'Rappel du TECH'
    CANCEL = 'cancel', 'Annulation'
    LOGIN = 'login', 'Connexion'
    LABEL_TEMPLATE = 'label_tpl', "Modèles d'étiquettes"
    PRINTER = 'printer', 'Imprimantes'


class Operation(models.Model):
    """Journal des operations (qui fait quoi et quand) : fenetre Journal du poste, roles gestion et admin.

    `by` est l'identite stockee (M:matricule ou D:nom). `lot_name` garde le nom du lot au moment de l'operation.
    `reconstructed` : ligne reconstituee depuis les donnees anterieures au journal (verifs, mouvements, scelles).
    """
    at = models.DateTimeField(default=timezone.now, db_index=True)
    by = models.CharField(max_length=64, blank=True, default='', db_index=True)
    kind = models.CharField(max_length=16, choices=OperationKind.choices, db_index=True)
    lot = models.ForeignKey(Lots, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    lot_name = models.CharField(max_length=64, blank=True, default='')
    summary = models.CharField(max_length=255, blank=True, default='')
    details = models.JSONField(default=dict, blank=True)
    reconstructed = models.BooleanField(default=False)
    # Operations enregistrees par la meme requete (ex : une verif en cascade, ses reassorts et ses retraits) : elles
    # s'annulent ensemble. Leurs ecritures dans la base sont gardees dans OperationChange (voir undo.py). None :
    # operation d'avant l'annulation (ou faite hors requete), qui ne peut pas etre annulee.
    batch = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    # Ligne d'annulation (kind CANCEL) qui a annule cette operation ; remis a vide si l'annulation est annulee
    cancelled_by = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True,
                                     related_name='cancelled_operations')

    class Meta:
        indexes = [models.Index(fields=['lot', 'at'])]


class OperationChange(models.Model):
    """Une ligne de la base ecrite par un lot d'operations (Operation.batch) : de quoi l'annuler (voir undo.py).

    act : I (ligne ajoutee, `new` = toute la ligne), D (supprimee, `old` = toute la ligne) ou U (modifiee : `old` et
    `new` = colonnes changees, `written` = colonnes ecrites, meme sans changer de valeur).
    """
    batch = models.PositiveIntegerField(db_index=True)
    seq = models.PositiveIntegerField()
    at = models.DateTimeField(default=timezone.now)
    table = models.CharField(max_length=64)
    row = models.CharField(max_length=64)  # valeur de la cle primaire de la ligne
    act = models.CharField(max_length=1)
    old = models.JSONField(null=True, blank=True)
    new = models.JSONField(null=True, blank=True)
    written = models.JSONField(default=list, blank=True)

    class Meta:
        indexes = [models.Index(fields=['table', 'row'])]


# PIN tape a la connexion : 4 chiffres au moins (codes choisis avant le passage a 6 chiffres, toujours valables)
PIN_RE = re.compile(r'^\d{4,64}$')
# Nouveau PIN : 6 chiffres au moins (Hippolyte, 2026-11-20). Pas de vraie limite haute : le PIN est hache (PBKDF2,
# sans troncature) ; 64 chiffres au plus seulement pour ne pas hacher n'importe quoi.
PIN_MIN_LENGTH = 6
PIN_MAX_LENGTH = 64
GUEST_COMMENT_LENGTH = 120        # commentaire d'une carte d'invite
NEW_PIN_RE = re.compile(r'^\d{%d,%d}$' % (PIN_MIN_LENGTH, PIN_MAX_LENGTH))
NEW_PIN_ERROR = f'Le PIN doit comporter au moins {PIN_MIN_LENGTH} chiffres'
PIN_MAX_FAILURES = 5              # essais faux consecutifs avant blocage
PIN_LOCK_DURATION = timedelta(minutes=5)
# Etat du PIN relu sous verrou avant de compter un essai (essais simultanes, voir Secouristes.check_pin)
PIN_STATE_FIELDS = ['pin_hash', 'pin_failures', 'pin_failures_total', 'pin_locked_until', 'pin_blocked',
                    'pin_forgotten', 'pin_reset_notified']
# Au-dela de QRPROTEC['PIN_BLOCK_AFTER_FAILURES'] echecs depuis le dernier PIN correct (50 par defaut), le PIN
# est bloque jusqu'a sa reinitialisation par un administrateur (lien envoye depuis le front web).


class PinMode(models.TextChoices):
    DEFAULT = '', 'Réglage par défaut'   # obligatoire si le role est dans ServerSettings.pin_required_roles
    REQUIRED = 'required', 'Obligatoire'  # choisi a la prochaine connexion s'il n'existe pas encore
    LOGIN = 'login', 'Obligatoire à chaque connexion'  # obligatoire et demande apres le badge a chaque connexion
    DISABLED = 'disabled', 'Désactivé'    # pas de PIN (refuse pour un administrateur)


class Role(models.TextChoices):
    NORMAL = 'normal', 'Secouriste'
    CHEF = 'chef', 'Chef'            # departs prevus et urgents, rien dans la gestion de la TECH
    GESTION = 'gestion', 'Gestion'   # consultation et gestion de l'inventaire, sans les reglages du front
    ADMIN = 'admin', 'Administrateur'


# Roles dont le code peut etre rendu obligatoire par le reglage du serveur (ServerSettings.pin_required_roles) :
# toujours obligatoire pour un admin
PIN_OPTIONAL_ROLES = ('normal', 'chef', 'gestion')


def default_pin_required_roles() -> list[str]:
    """Code obligatoire par defaut pour tous les roles (a choisir a la premiere connexion), decochable par role."""
    return list(PIN_OPTIONAL_ROLES)


# Types de notifications web : libelle, roles qui peuvent les recevoir, valeur par defaut a l'abonnement.
# Un admin peut en couper certains par utilisateur (Secouristes.push_disabled, fenetre Utilisateurs).
_GESTION_ROLES = (Role.GESTION, Role.ADMIN)
_ADMIN_ROLES = (Role.ADMIN,)
_ALL_ROLES = tuple(Role)
PUSH_TYPES = {
    # menage des notifications du TECH (Hippolyte, 2026-12-05) : plus de « stock bas » (doublon de « commande à
    # passer »), plus d'alertes d'etiquette cle (pas en place), un seul resume quotidien (expired_daily, avec les
    # revisions et desinfections). Les champs des abonnements restent en base, sans effet : wants() ne lit que ce
    # dictionnaire.
    'stock_empty': ('Stock vide (0 en stock)', _GESTION_ROLES, True),
    'pin_blocked': ("PIN d'un utilisateur bloqué (lien de déblocage)", _ADMIN_ROLES, True),
    'badge_renewed': ("Badge d'un utilisateur renouvelé", _ADMIN_ROLES, False),
    'badge_expiring': ('Badge qui expire bientôt ou a expiré', _ADMIN_ROLES, False),
    'order_due': ('Commande à passer (prévisions de stock)', _GESTION_ROLES, True),
    'problem_report': ("Signalement d'un problème sur un item ou un lot", _ADMIN_ROLES, True),
    'seal_broken': ("Ouverture d'un lot scellé (étiquette d'ouverture, vérif, ajout ou retrait)", _GESTION_ROLES, True),
    'expired_daily': ('Résumé quotidien du matériel à traiter : périmés, révisions, désinfections (7h45)',
                      _GESTION_ROLES, True),
    # depart en poste parti depuis plus de 24 h et pas clos (une seule notification par depart, departs.py)
    'depart_late': ('Départ en poste pas clos 24 h après le départ', _GESTION_ROLES, True),
    # active par defaut (Hippolyte, 2026-12-05) : un sac reste rouge apres la vérif d'un secouriste, le TECH doit le savoir
    'verif_problem': ('Lot resté rouge après une vérif (manquants, périmés, disparus)', _GESTION_ROLES, True),
    # sauvegarde ou envoi sur la machine distante en echec, erreur 500... : le detail est dans les journaux
    'server_problem': ('Problème de serveur (sauvegarde, envoi des sauvegardes, erreur à lire dans les journaux)',
                       _ADMIN_ROLES, False),
    # tous les roles (Hippolyte, 2026-11-27) : l'application d'un ordinateur demande a vous connecter avec votre
    # passkey ; le clic ouvre la page de validation (views/passkeys.py, poste_browser_start)
    'login_request': ("Demande de connexion à l'application QRProtec d'un ordinateur (passkey)", _ALL_ROLES, True),
}


DEFAULT_FONCTION = 'Secouriste'


# Reglages du front web de chaque utilisateur : nom -> (libelle, valeur par defaut). Booleens seulement.
WEB_PREFS = {
    # popup explicative de la vérif (3 points) plus affichee apres la connexion : « ne plus afficher ce message »
    'verif_help_hidden': ("Explication de la vérif masquée", False),
    # popup explicative de « Faire le réassort » (3 points), masquable a part de celle de la vérif
    'restock_help_hidden': ("Explication du réassort masquée", False),
    # bouton ↘ de l'ecran de scan : camera reduite dans un coin (sinon la camera reste en haut)
    'scan_bubble': ('Bulle de scan', False),
    # passkey deja proposee a la premiere connexion au web : plus de proposition, elle reste dans ⚙ Reglages. Decocher
    # (poste, Utilisateurs) la repropose a sa prochaine connexion.
    'passkey_offered': ('Passkey déjà proposée', False),
}


class Secouristes(models.Model):
    matricule = models.CharField(max_length=16, primary_key=True, editable=False)
    nom = models.CharField(max_length=32)
    prenom = models.CharField(max_length=32)
    # Empreinte SHA-256 de la cle du badge : la cle n'est connue qu'a sa creation (impression du badge)
    key_hash = models.CharField(max_length=64, blank=True, default='')
    key_expires = models.DateField(blank=True, null=True)
    key_expiry_stage = models.PositiveSmallIntegerField(default=0)  # alerte d'expiration envoyee (voir KeyExpiry)
    role = models.CharField(max_length=8, choices=Role.choices, default=Role.NORMAL)
    # Role dans l'equipe (l'autorite, l'OPE, le TECH...) : texte libre, purement descriptif, sans lien avec les droits
    fonction = models.CharField(max_length=32, default=DEFAULT_FONCTION)
    active = models.BooleanField(default=True)
    created = models.DateTimeField(default=timezone.now)
    # PIN de connexion (6 chiffres ou plus, hache ; les anciens codes de 4 ou 5 chiffres restent valables) : obligatoire pour les admins, facultatif sinon
    pin_hash = models.CharField(max_length=128, blank=True, default='')
    pin_failures = models.PositiveIntegerField(default=0)
    pin_locked_until = models.DateTimeField(blank=True, null=True)
    pin_failures_total = models.PositiveIntegerField(default=0)  # echecs depuis le dernier PIN correct
    pin_blocked = models.DateTimeField(blank=True, null=True)    # blocage leve seulement par un admin
    pin_reset_required = models.BooleanField(default=False)      # PIN reinitialise : a choisir a la connexion
    pin_forgotten = models.BooleanField(default=False)           # blocage demande par l'utilisateur (code oublie)
    pin_reset_notified = models.BooleanField(default=False)      # admins deja prevenus de ce blocage (une seule fois)
    # PIN obligatoire ou desactive pour ce secouriste, ou reglage par defaut du serveur (voir PinMode)
    pin_mode = models.CharField(max_length=8, choices=PinMode.choices, blank=True, default=PinMode.DEFAULT)
    # « Demander a chaque connexion » : PIN demande apres le badge. Decoche, le PIN ne sert qu'a la connexion sans
    # badge (nom + prenom + PIN, ou matricule + PIN). Toujours demande pour un admin (case ignoree).
    pin_at_login = models.BooleanField(default=True)
    # Connexion sans badge (nom, prenom et PIN) : echecs comptes a part du PIN, pour qu'un inconnu qui connait le
    # nom ne puisse pas bloquer le PIN du badge. Remis a zero par une connexion reussie.
    name_login_failures = models.PositiveIntegerField(default=0)
    name_login_locked_until = models.DateTimeField(blank=True, null=True)
    # Administrateur a prevenir quand le PIN est bloque (affiche sur le telephone avec le lien de deblocage)
    pin_contact = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    # Admin a contacter par defaut (un seul) : pour les utilisateurs sans admin a contacter choisi
    default_contact = models.BooleanField(default=False)
    # Types de notifications web coupes par un admin pour cet utilisateur (voir PUSH_TYPES)
    push_disabled = models.JSONField(default=list, blank=True)
    # Volume de la douchette (SDK Inateck : 0 muet, 2, 4, 8) choisi par l'utilisateur, applique a sa connexion
    # sur un poste. Vide : volume par defaut du serveur (ServerSettings.scanner_volume_default).
    scanner_volume = models.PositiveSmallIntegerField(blank=True, null=True)
    # Reglages du front web de l'utilisateur (voir WEB_PREFS) : absents, c'est la valeur par defaut. Modifiables par
    # l'utilisateur (Reglages du web) et par un admin (poste, fenetre Utilisateurs).
    web_prefs = models.JSONField(default=dict, blank=True)
    # Carte d'invite : secouriste d'une autre antenne, sans compte ni matricule (le matricule est un numero de carte
    # tire au hasard, INV...). Imprimee a l'avance (poste) ou montree a l'ecran (outil de debug du web), sans nom :
    # le nom et le prenom sont demandes a la premiere connexion, qui l'active. Role secouriste, jamais de PIN. Elle
    # vaut `guest_hours` heures apres son activation ; une carte du web doit en plus etre activee avant
    # `guest_activate_before` (24h). Un admin la desactive (active), activee ou non.
    guest = models.BooleanField(default=False)
    guest_hours = models.PositiveSmallIntegerField(default=48)
    guest_activated = models.DateTimeField(blank=True, null=True)  # debut de la periode en cours (reactivation)
    guest_antenna = models.CharField(max_length=64, blank=True, default='')  # antenne d'origine de l'invite
    guest_activate_before = models.DateTimeField(blank=True, null=True)
    guest_created_by = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    # note des admins sur la carte (« rangée dans le VPS au cas où »), modifiable a tout moment, jamais montree a
    # l'invite
    guest_comment = models.CharField(max_length=GUEST_COMMENT_LENGTH, blank=True, default='')

    @property
    def guest_expires(self) -> datetime | None:
        """Fin de validite d'une carte d'invite activee (None : pas une carte d'invite, ou pas encore activee)."""
        if not self.guest or self.guest_activated is None:
            return None
        return self.guest_activated + timedelta(hours=self.guest_hours)

    def guest_state(self, now: datetime | None = None) -> str:
        """Etat d'une carte d'invite : disabled, unused (a activer), expired_unused (pas activee a temps), active,
        expired."""
        now = now or timezone.now()
        if not self.active:
            return 'disabled'
        if self.guest_activated is None:
            late = (self.guest_activate_before is not None and now > self.guest_activate_before) or (
                self.key_expires is None or self.key_expires < timezone.localdate())
            return 'expired_unused' if late else 'unused'
        return 'active' if now < self.guest_expires else 'expired'

    def web_pref(self, name: str) -> bool:
        """Valeur d'un reglage du web (WEB_PREFS), sa valeur par defaut s'il n'a jamais ete change."""
        return bool((self.web_prefs or {}).get(name, WEB_PREFS[name][1]))

    def web_prefs_full(self) -> dict[str, bool]:
        """Tous les reglages du web, valeurs par defaut comprises."""
        return {name: self.web_pref(name) for name in WEB_PREFS}

    def contact_admin(self) -> Secouristes | None:
        """Admin a contacter si le PIN est bloque : celui choisi pour l'utilisateur, sinon l'admin par defaut."""
        contact = self.pin_contact
        if contact is None or not contact.active or contact.role != Role.ADMIN:
            contact = Secouristes.objects.filter(default_contact=True, active=True, role=Role.ADMIN).first()
        return None if contact is None or contact.matricule == self.matricule else contact

    def push_role_types(self) -> list[str]:
        """Types de notifications web que le role permet (presque tous pour gestion et admin ; les demandes de
        connexion pour tous, s'ils ont une passkey : c'est elle qui valide). Jamais pour une carte d'invite."""
        if self.guest:
            return []
        names = [name for name, (_, roles, _) in PUSH_TYPES.items() if self.role in roles]
        count = getattr(self, 'passkey_count', None)  # annote par la liste des utilisateurs (une requete en tout)
        has_passkey = bool(count) if count is not None else self.pk is not None and self.passkeys.exists()
        if 'login_request' in names and not has_passkey:
            names.remove('login_request')
        return names

    def push_types(self) -> list[str]:
        """Types que cet utilisateur peut recevoir : ceux de son role, moins ceux qu'un admin a coupes."""
        if not self.active:
            return []
        disabled = set(self.push_disabled or [])
        return [name for name in self.push_role_types() if name not in disabled]

    @property
    def has_pin(self) -> bool:
        return bool(self.pin_hash)

    @property
    def pin_required(self) -> bool:
        """PIN demande apres le badge : toujours pour un admin, jamais si desactive, sinon s'il est obligatoire et pas
        encore choisi (choisi a cette connexion), ou s'il existe et que « Demander a chaque connexion » est coche."""
        if self.role == Role.ADMIN or self.pin_reset_required:
            return True
        if self.pin_mode == PinMode.DISABLED:
            return False
        if self.pin_at_login_locked:
            return True
        if self.has_pin:
            return self.pin_at_login
        return self.pin_mandatory

    @property
    def pin_mandatory(self) -> bool:
        """Code obligatoire (a choisir a la prochaine connexion s'il n'existe pas) : toujours pour un admin, pour ce
        secouriste (pin_mode required) ou pour son role (reglage du serveur pin_required_roles), sauf si desactive."""
        if self.pin_mode == PinMode.REQUIRED or self.pin_at_login_locked:
            return True
        return self.pin_mode != PinMode.DISABLED and self.role in self._pin_required_roles()

    @property
    def pin_at_login_locked(self) -> bool:
        """« Code a la connexion obligatoire » : code obligatoire ET demande apres le badge a chaque connexion, la case
        « Demander a chaque connexion » est cochee et grisee. Toujours pour un admin, pour ce secouriste (pin_mode
        login) ou pour son role (reglage du serveur pin_login_roles), sauf si son PIN est desactive."""
        if self.role == Role.ADMIN or self.pin_mode == PinMode.LOGIN:
            return True
        return self.pin_mode != PinMode.DISABLED and self.role in self._pin_login_roles()

    def _pin_login_roles(self) -> list[str]:
        """Reglage du serveur « code a la connexion obligatoire » par role (meme principe que _pin_required_roles)."""
        value = getattr(self, 'server_pin_login_roles', None)
        return ServerSettings.get().pin_login_roles if value is None else value

    def _pin_required_roles(self) -> list[str]:
        """Reglage du serveur « code obligatoire » par role. Une liste d'utilisateurs le pose une fois pour tous dans
        `server_pin_required_roles` (sans quoi chaque utilisateur relirait les reglages, plusieurs fois)."""
        value = getattr(self, 'server_pin_required_roles', None)
        return ServerSettings.get().pin_required_roles if value is None else value

    @property
    def pin_can_disable(self) -> bool:
        """L'utilisateur peut supprimer lui-meme son PIN : jamais un admin, ni un PIN rendu obligatoire par un admin
        (pour lui, ou pour son role par le reglage du serveur, sauf s'il l'a desactive pour lui)."""
        return not self.pin_mandatory

    def set_pin_at_login(self, value: bool) -> None:
        """Case « Demander a chaque connexion » (toujours cochee pour un admin)."""
        self.pin_at_login = True if self.pin_at_login_locked else bool(value)

    def set_pin_mode(self, mode: str) -> None:
        """PIN obligatoire, desactive (le PIN existant est supprime) ou reglage par defaut."""
        if mode not in PinMode.values:
            raise ValueError('pin_mode : required, disabled ou vide (réglage par défaut)')
        if mode == PinMode.DISABLED:
            if self.role == Role.ADMIN:
                raise ValueError('Le PIN est obligatoire pour un administrateur')
            self.pin_hash = ''
            self._clear_pin_failures()
            self.pin_reset_required = False
        self.pin_mode = mode

    def set_pin(self, pin: str) -> None:
        """pin vide : supprime le PIN (refuse pour un admin). Leve ValueError si le format est invalide."""
        pin = str(pin or '').strip()
        if pin and self.pin_mode == PinMode.DISABLED:
            self.pin_mode = PinMode.DEFAULT  # un PIN choisi par un admin reactive le PIN
        if not pin:
            if self.role == Role.ADMIN:
                raise ValueError('Le PIN est obligatoire pour un administrateur')
            self.pin_hash = ''
        elif not NEW_PIN_RE.match(pin):
            raise ValueError(NEW_PIN_ERROR)
        else:
            self.pin_hash = make_password(pin)
        self._clear_pin_failures()
        self.pin_reset_required = False

    def reset_pin(self) -> None:
        """Deblocage par un admin : plus de PIN, l'utilisateur en choisit un nouveau a sa prochaine connexion."""
        self.pin_hash = ''
        self._clear_pin_failures()
        self.pin_reset_required = True

    def forget_pin(self) -> None:
        """Code oublie : le PIN est bloque jusqu'a ce qu'un admin le reinitialise (meme lien que les 50 essais)."""
        if self.pin_blocked is None:
            self.pin_blocked = timezone.now()
            self.pin_forgotten = True
            self.pin_failures = 0
            self.pin_locked_until = None

    def _clear_pin_failures(self) -> None:
        self.pin_failures = 0
        self.pin_failures_total = 0
        self.pin_locked_until = None
        self.pin_blocked = None
        self.pin_forgotten = False
        self.pin_reset_notified = False

    def pin_locked(self) -> bool:
        return self.pin_locked_until is not None and self.pin_locked_until > timezone.now()

    def check_pin(self, pin: str) -> bool:
        """Verifie le PIN et compte les echecs : blocage temporaire apres PIN_MAX_FAILURES, puis blocage jusqu'a
        intervention d'un admin apres PIN_BLOCK_AFTER_FAILURES echecs depuis le dernier PIN correct.

        Des essais envoyes en meme temps sont comptes un par un : les compteurs sont relus et ecrits dans une
        transaction qui prend le verrou d'ecriture des le debut (SQLite en mode IMMEDIATE, select_for_update
        ailleurs). Un essai juste arrive apres un blocage pose par un essai voisin est refuse, meme si le PIN est bon.
        """
        if self.pin_blocked or self.pin_locked() or not self.pin_hash:
            return False
        checked_hash = self.pin_hash
        correct = check_password(str(pin or ''), checked_hash)  # hors transaction : le hachage est lent
        with transaction.atomic():
            self.refresh_from_db(fields=PIN_STATE_FIELDS,
                                 from_queryset=Secouristes.objects.select_for_update())
            if self.pin_blocked or self.pin_locked() or self.pin_hash != checked_hash:
                return False
            if correct:
                if self.pin_failures or self.pin_failures_total:
                    self.pin_failures = 0
                    self.pin_failures_total = 0
                    self.save(update_fields=['pin_failures', 'pin_failures_total'])
                return True
            self.pin_failures += 1
            self.pin_failures_total += 1
            if self.pin_failures_total >= qrprotec_setting('PIN_BLOCK_AFTER_FAILURES'):
                self.pin_failures = 0
                self.pin_blocked = timezone.now()
            elif self.pin_failures >= PIN_MAX_FAILURES:
                self.pin_failures = 0
                self.pin_locked_until = timezone.now() + PIN_LOCK_DURATION
            self.save(update_fields=['pin_failures', 'pin_failures_total', 'pin_locked_until', 'pin_blocked'])
        return False

    @property
    def effective_scanner_volume(self) -> int:
        """Volume de la douchette a appliquer quand il se connecte : le sien, sinon celui du serveur."""
        if self.scanner_volume is not None:
            return self.scanner_volume
        return ServerSettings.get().scanner_volume_default

    @property
    def privileged(self) -> bool:
        """Mode privilegie du front (gestion ou admin)."""
        return self.role in (Role.GESTION, Role.ADMIN)

    def renew_key(self) -> str:
        """Nouvelle cle de badge, retournee en clair et gardee dans `new_key` le temps de la requete (reponse de
        creation ou de renouvellement, pour imprimer le badge). Seule son empreinte est enregistree."""
        self.new_key = generate_key()
        self.key_hash = hash_key(self.new_key)
        self.key_expires = timezone.localdate() + timedelta(days=qrprotec_setting('USER_KEY_VALIDITY_DAYS'))
        self.key_expiry_stage = KeyExpiry.VALID
        return self.new_key

    def badge_valid(self) -> bool:
        """Compte actif et badge non expire (la cle elle-meme est verifiee par check_key). Carte d'invite : en plus,
        activee a temps et pas plus vieille que sa duree de vie."""
        if not (self.active and self.key_expires is not None and self.key_expires >= timezone.localdate()):
            return False
        return not self.guest or self.guest_state() in ('unused', 'active')

    def access_valid(self) -> bool:
        """Compte utilisable sans la carte (passkey, sessions, QR codes de connexion) : badge valide, ou, pour un
        secouriste qui a une passkey, compte actif meme si sa carte a expire. La passkey remplace la carte : plus de
        renouvellement annuel pour lui (Hippolyte, 2026-12-05) ; la carte expiree reste refusee (check_key)."""
        if self.badge_valid():
            return True
        return self.active and not self.guest and self.passkeys.exists()

    def check_key(self, key: str | None) -> bool:
        return (
            self.badge_valid()
            and isinstance(key, str)
            and keys_match(self.key_hash, hash_key(key))
        )

    def __str__(self) -> str:
        if self.guest:
            if not self.prenom and not self.nom:
                return f"Carte d'invité {self.matricule}"
            return f"{self.prenom} {self.nom} (invité)"
        return f"{self.prenom} {self.nom}"


class VerifResult(models.TextChoices):
    PRESENT = 'present', 'Present'
    MISSING = 'missing', 'Absent'
    REPLACED = 'replaced', 'Remplace'


class RestockNote(models.Model):
    """Reassort a faire d'un lot : materiel consomme en poste, note par les secouristes connectes (« Noter le
    réassort »), une ligne par type d'item. Liste partagee et suivie en direct (restock_notes.py, /ws/restock). Le lot
    passe en orange « Réassort à faire » (le rouge l'emporte) jusqu'au reassort (« Faire le réassort »). La fin d'une
    verif incomplete remplace la liste par ce qui manque (plus fiable) ; une verif complete la vide.

    quantity : items a remettre dans le lot. consumed : items consommes encore enregistres dans le lot, retires (comptes
    utilises) a la fin du reassort ; 0 pour une liste venue d'une verif (elle a deja compte les manquants)."""
    lot = models.ForeignKey(Lots, on_delete=models.CASCADE, related_name='restock_notes')
    item_type = models.ForeignKey(ItemType, on_delete=models.CASCADE, related_name='+')
    quantity = models.PositiveIntegerField(default=1)
    consumed = models.PositiveIntegerField(default=0)
    from_verif = models.BooleanField(default=False)
    by = models.CharField(max_length=64, blank=True, default='')
    updated = models.DateTimeField(default=timezone.now)
    # changements recents [[identite, horodatage ISO, +n / -n]] (restock_notes.UNDO_MINUTES) : un secouriste ne peut
    # retirer que ses propres ajouts recents (erreur de saisie) ; remettre du materiel, c'est le reassort scanne
    recent = models.JSONField(default=list, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['lot', 'item_type'], name='restock_note_lot_type')]


# longueur maximale du commentaire d'une vérif incomplete (Verifs.comment)
COMMENT_MAX = 300


class Verifs(models.Model):
    lot = models.ForeignKey(Lots, on_delete=models.CASCADE, null=True, blank=True) # None = verif du stock
    # heure de la verif : celle des scans, prise sur l'appareil pour une verif faite hors connexion (views.verif_time)
    datetime = models.DateTimeField(default=timezone.now)
    # heure de reception par le serveur (envoi) : differe de datetime pour une verif envoyee apres coup, hors
    # connexion ; montree a cote pour reperer un antidatage (None : verifs d'avant ce champ)
    received = models.DateTimeField(default=timezone.now, null=True, blank=True)
    # debut de la verif (etiquette du lot scannee, ou fin de l'etape precedente d'une vérif en cascade), heure de
    # l'appareil recalee comme datetime : duree de la verif (rapport d'etat, statistiques). None : front d'avant ce
    # champ, ou verif sans scan (scelle intact enregistre seul)
    started = models.DateTimeField(null=True, blank=True)
    by = models.CharField(max_length=64)
    # vérif à plusieurs : identites stockees des autres participants (by : celui qui a envoye la verif)
    participants = models.JSONField(default=list, blank=True)
    complete = models.BooleanField(default=False) # toutes les exigences du type de lot sont remplies
    present_count = models.PositiveIntegerField(default=0)
    missing_count = models.PositiveIntegerField(default=0)
    expired_count = models.PositiveIntegerField(default=0)
    replaced_count = models.PositiveIntegerField(default=0)
    # Versions du contenu attendu verifie (type de lot, contenu propre du lot) : une modification du contenu ne cree
    # une nouvelle version que si une verif a deja ete faite sur la version en cours (sinon elle est corrigee en place)
    lot_type_version = models.PositiveIntegerField(null=True, blank=True)
    lot_version = models.PositiveIntegerField(null=True, blank=True)
    # faite alors que le bac a sable des lots de l'outil de debug etait active (ServerSettings.lot_sandbox) : peut-etre
    # une vérif de test, signalee dans le rapport d'etat date (lot_report)
    sandbox = models.BooleanField(default=False)
    # un QR code de l'outil de debug du web (marque debug=1, debug_codes.DEBUG_PARAM) a ete scanne pendant la verif :
    # vérif de test, invalide dans le rapport d'etat date (lot_report) ; montre nulle part ailleurs
    debug_scan = models.BooleanField(default=False)
    # version de release du serveur a l'enregistrement de la verif (version.release_version, rapport d'etat date) :
    # '' hors paquet (developpement), None pour les verifs d'avant ce champ
    version = models.CharField(max_length=64, null=True, blank=True)
    # raison d'une vérif incomplete, facultative, donnee avant de la valider (QR code illisible, rupture de stock...),
    # jamais modifiee ensuite : montree dans le compte rendu et le rapport d'etat date. Meme texte sur chaque lot
    # incomplet de la vérif (services.perform_verif) ; comment_by / comment_at : qui l'a donnee et quand
    comment = models.CharField(max_length=COMMENT_MAX, blank=True, default='')
    comment_by = models.CharField(max_length=64, blank=True, default='')
    comment_at = models.DateTimeField(null=True, blank=True)

    def save(self, *args: Any, **kwargs: Any) -> None:
        if self._state.adding and not self.sandbox:
            self.sandbox = ServerSettings.get().lot_sandbox  # reglage du moment, garde avec la verif
        if self._state.adding and self.version is None:
            from .version import release_version
            self.version = release_version()
        super().save(*args, **kwargs)

    # recue plus de SENT_GAP apres son heure : faite hors connexion, envoyee plus tard
    SENT_GAP = timedelta(minutes=2)

    def sent_late(self) -> dt.datetime | None:  # dt : le champ `datetime` masque la classe ici
        """Heure de reception d'une verif faite hors connexion et envoyee plus tard (montree a cote de l'heure des
        scans pour reperer un antidatage : compte rendu, vérifs récentes, rapport d'état), None si envoyee tout de
        suite."""
        if self.received is None or self.received - self.datetime < self.SENT_GAP:
            return None
        return self.received


class VerifItem(models.Model):
    verif = models.ForeignKey(Verifs, on_delete=models.CASCADE, related_name='entries')
    item = models.ForeignKey(Items, on_delete=models.CASCADE)
    result = models.CharField(max_length=8, choices=VerifResult.choices, default=VerifResult.PRESENT)
    expired = models.BooleanField(default=False)
    # heure du scan de l'item pendant la verif (heure de l'appareil recalee comme Verifs.datetime), None : heure de la
    # verif (front d'avant ce champ, scan d'un autre participant)
    scanned_at = models.DateTimeField(null=True, blank=True)
    # item a taches scanne : taches cochees (le front ne compte l'item qu'une fois toutes ses taches cochees), gardees
    # telles qu'elles etaient ce jour-la (rapport d'etat)
    tasks = models.JSONField(default=list, blank=True)
    # item a jauge scanne : pression relevee pendant cette vérif (bar), None : pas de releve
    gauge_level = models.PositiveIntegerField(null=True, blank=True)


class MovementKind(models.TextChoices):
    MOVE = 'move', 'Déplacement'
    USED = 'used', 'Utilisé'                  # premiere absence d'un item non perime a une verif
    DISCARDED = 'discarded', 'Jeté (périmé)'  # premiere absence d'un item perime a une verif
    REPLACED = 'replaced', 'Remplacé'         # perime sorti du lot a la verif, remplace par un frais
    DELETED = 'deleted', 'Supprimé'
    RESTORED = 'restored', 'Restauré'
    OUT = 'out', 'Sorti du stock'             # sorti sans lot : devient USED/DISCARDED s'il ne revient pas


# Absences : comptees comme sorties tant que l'item n'est pas retrouve
ABSENCE_KINDS = (MovementKind.USED, MovementKind.DISCARDED)


class ItemMovement(models.Model):
    """Journal des mouvements d'items : sert a mesurer la consommation de chaque lot (previsions de stock).

    lot None = stock (hors lot). Une absence (USED, DISCARDED) est annulee (`cancelled`) si l'item est
    retrouve ensuite (verif mal faite, item range ailleurs) : elle ne compte alors plus dans la consommation.
    """
    item = models.ForeignKey(Items, on_delete=models.CASCADE, related_name='movements')
    item_type = models.ForeignKey(ItemType, on_delete=models.PROTECT, related_name='+')
    kind = models.CharField(max_length=10, choices=MovementKind.choices)
    at = models.DateTimeField(default=timezone.now, db_index=True)
    by = models.CharField(max_length=64, blank=True, default='')
    from_lot = models.ForeignKey(Lots, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    to_lot = models.ForeignKey(Lots, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    verif = models.ForeignKey('Verifs', on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    cancelled = models.DateTimeField(blank=True, null=True)  # absence annulee : item retrouve
    cancelled_by = models.CharField(max_length=64, blank=True, default='')
    reconstructed = models.BooleanField(default=False)  # reconstitue depuis les verifs anterieures au journal

    class Meta:
        indexes = [models.Index(fields=['item', 'kind', 'cancelled'])]


class CountKind(models.TextChoices):
    COUNT = 'count', 'Compté'           # compte du stock a la main (delta : ecart avec le stock estime)
    USED = 'used', 'Utilisé'            # lot compte avec moins qu'a sa vérif d'avant (consommation)
    REFILL = 'refill', 'Réassort'       # lot compte avec plus : pris dans le stock
    RECEPTION = 'reception', 'Reçu'     # reception dans le stock


class CountMovement(models.Model):
    """Journal des items comptes (ItemType.counted) : consommation des lots (vérifs) et stock estime entre deux
    comptes a la main. lot None : le stock."""
    item_type = models.ForeignKey(ItemType, on_delete=models.CASCADE, related_name='count_movements')
    lot = models.ForeignKey(Lots, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    kind = models.CharField(max_length=10, choices=CountKind.choices)
    delta = models.IntegerField()
    count = models.IntegerField()  # nombre dans ce lieu apres le mouvement (stock : stock estime)
    at = models.DateTimeField(default=timezone.now, db_index=True)
    by = models.CharField(max_length=64, blank=True, default='')
    verif = models.ForeignKey('Verifs', on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    # reception d'une commande fournisseur (ligne d'ou vient la quantite recue, comme Items.order_line)
    order_line = models.ForeignKey('StockOrder', on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name='count_receptions')


class Supplier(models.Model):
    """Fournisseur des commandes : son nom est propose a la saisie des commandes suivantes (comme les noms des
    modeles d'etiquettes). Cree a la premiere commande qui le nomme."""
    name = models.CharField(max_length=80, unique=True)
    created = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ['name']


class SupplierOrder(models.Model):
    """Commande fournisseur saisie au poste, identifiee par sa date, son fournisseur et son numero : ses lignes sont
    des StockOrder (type, quantite en items, prix unitaire), plus les frais de livraison. Les items recus depuis la
    page de reception sont rattaches a leur ligne (Items.order_line). `closed` : le reste ne viendra pas (reçue en
    partie) ; `cancelled` : commande annulee, rien recu (hors des statistiques)."""
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name='orders')
    number = models.CharField(max_length=64, blank=True, default='')
    ordered = models.DateField(default=timezone.localdate)
    shipping = models.DecimalField(max_digits=9, decimal_places=2, default=0)
    note = models.CharField(max_length=200, blank=True, default='')
    created = models.DateTimeField(default=timezone.now)
    created_by = models.CharField(max_length=64, blank=True, default='')
    closed = models.DateTimeField(blank=True, null=True)
    closed_by = models.CharField(max_length=64, blank=True, default='')
    cancelled = models.DateTimeField(blank=True, null=True)
    cancelled_by = models.CharField(max_length=64, blank=True, default='')

    class Meta:
        ordering = ['-ordered', '-id']


class StockOrder(models.Model):
    """Commande passee : case « Commandé » d'une commande suggeree dans les taches du TECH, ou ligne d'une commande
    fournisseur (`supplier_order`, avec son prix unitaire).

    Tant qu'elle est en cours, la suggestion de commande de ce type ne revient pas dans les taches : la commande
    attend sa livraison. Elle se clot toute seule (`delivered`) des que `quantity` items lui ont ete receptionnes : les
    items de ce type recus depuis `placed` hors commande fournisseur pour une case cochee, les items recus pour elle
    (Items.order_line) pour une ligne de commande fournisseur. Un item compte (ItemType.counted, sans etiquette) se
    commande aussi : ses receptions (CountMovement RECEPTION, order_line pour une ligne de commande fournisseur)
    remplissent la commande comme des items. Ou a la main (`cancelled` : decochee, livraison
    abandonnee, commande fournisseur close ou annulee).
    """
    item_type = models.ForeignKey(ItemType, on_delete=models.CASCADE, related_name='orders')
    supplier_order = models.ForeignKey(SupplierOrder, on_delete=models.CASCADE, null=True, blank=True,
                                       related_name='lines')
    unit_price = models.DecimalField(max_digits=10, decimal_places=4, null=True, blank=True)  # euros par item
    quantity = models.PositiveIntegerField()
    placed = models.DateTimeField(default=timezone.now)
    placed_by = models.CharField(max_length=64, blank=True, default='')
    delivered = models.DateTimeField(blank=True, null=True)
    cancelled = models.DateTimeField(blank=True, null=True)
    cancelled_by = models.CharField(max_length=64, blank=True, default='')

    class Meta:
        ordering = ['placed']


class TechTodo(models.Model):
    """Rappel ajoute a la main par le TECH dans sa gestion (Hippolyte, 2026-12-05 : « contrôle des extincteurs ») :
    une chose a faire, datee ou non, qui peut revenir tous les `every_months` mois.

    Sans date : une tache tout de suite. Datee : un evenement « À venir », puis une tache dans les 30 jours qui
    precedent (comme les revisions). « Fait » : clos (`done`), ou, s'il revient, `due` avance de `every_months` mois
    depuis l'echeance et `last_done` garde la derniere fois.
    """
    title = models.CharField(max_length=120)
    detail = models.TextField(blank=True, default='')
    due = models.DateField(null=True, blank=True)
    every_months = models.PositiveIntegerField(default=0)  # 0 : une seule fois
    created = models.DateTimeField(default=timezone.now)
    created_by = models.CharField(max_length=64, blank=True, default='')
    last_done = models.DateTimeField(null=True, blank=True)
    last_done_by = models.CharField(max_length=64, blank=True, default='')
    done = models.DateTimeField(null=True, blank=True)  # clos (une seule fois, ou supprime)

    class Meta:
        ordering = ['due', 'created']


class LabelSupport(models.TextChoices):
    DIRECT = 'direct', 'thermique direct'
    TRANSFER = 'transfer', 'transfert thermique'


class PrintCount(models.Model):
    """Etiquettes envoyees a l'imprimante par les fronts (compteur des consommables), par jour et par categorie.

    Une etiquette compte quand l'imprimante a accepte l'envoi : erreur, file en pause (mauvais rouleau) ou annulation
    ne comptent pas ; reimpressions et tests de l'editeur comptent (ils consomment). Categorie : largeur x hauteur de
    l'etiquette physique (mm, sens de la tete x sens du defilement, sans l'orientation du modele) et support (direct ou
    transfert). `front` : nom de la cle du front qui a imprime, vide pour le poste local. Comptees seulement a partir
    de cette version (rien avant)."""
    day = models.DateField(db_index=True)
    width_mm = models.DecimalField(max_digits=5, decimal_places=1)
    height_mm = models.DecimalField(max_digits=5, decimal_places=1)
    support = models.CharField(max_length=8, choices=LabelSupport.choices)
    front = models.CharField(max_length=64, blank=True, default='')
    count = models.PositiveIntegerField(default=0)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['day', 'width_mm', 'height_mm', 'support', 'front'],
                                               name='print_count_day_category_front')]


class PrintCountBatch(models.Model):
    """Envoi de compteurs d'un front, identifie par le front : renvoye apres une reponse perdue, il n'est pas compte
    deux fois."""
    id = models.CharField(max_length=64, primary_key=True)
    received = models.DateTimeField(default=timezone.now)
    front = models.CharField(max_length=64, blank=True, default='')


class ConsumableKind(models.TextChoices):
    LABELS = 'labels', 'Bobines d\'étiquettes'
    RIBBON = 'ribbon', 'Rubans de transfert'


class ConsumableRef(models.Model):
    """Reference de consommable achetee : bobines d'etiquettes ou rubans de transfert, par boites.

    Bobines : categorie d'etiquette (largeur x hauteur, support, comme PrintCount), `per_roll` etiquettes par bobine.
    Rubans : `length_m` metres par rouleau (un rouleau fait plusieurs bobines : le ruban s'use a la longueur des
    etiquettes de transfert imprimees). `per_box` bobines ou rouleaux par boite, `box_price` prix d'une boite (euros,
    facultatif) pour estimer les couts. Plusieurs references (fournisseurs) peuvent avoir la meme categorie : elles
    remplissent le meme stock."""
    kind = models.CharField(max_length=8, choices=ConsumableKind.choices)
    name = models.CharField(max_length=80)
    supplier = models.CharField(max_length=80, blank=True, default='')
    width_mm = models.DecimalField(max_digits=5, decimal_places=1, null=True, blank=True)
    height_mm = models.DecimalField(max_digits=5, decimal_places=1, null=True, blank=True)
    support = models.CharField(max_length=8, choices=LabelSupport.choices, blank=True, default='')
    per_roll = models.PositiveIntegerField(default=0)  # bobines : etiquettes par bobine
    length_m = models.DecimalField(max_digits=7, decimal_places=1, null=True, blank=True)  # rubans : metres
    per_box = models.PositiveIntegerField(default=1)
    box_price = models.DecimalField(max_digits=9, decimal_places=2, null=True, blank=True)
    archived = models.BooleanField(default=False)
    created = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ['kind', 'name']


class ConsumableMoveKind(models.TextChoices):
    RECEPTION = 'reception', 'Réception'
    INVENTORY = 'inventory', 'Inventaire'


class ConsumableMove(models.Model):
    """Reception de consommables (le stock augmente) ou inventaire (le stock compte devient le stock, toutes
    references de la meme categorie confondues). `units` : etiquettes (bobines) ou millimetres (rubans)."""
    ref = models.ForeignKey(ConsumableRef, on_delete=models.PROTECT, related_name='moves')
    kind = models.CharField(max_length=10, choices=ConsumableMoveKind.choices)
    boxes = models.PositiveIntegerField(default=0)
    rolls = models.PositiveIntegerField(default=0)
    loose = models.PositiveIntegerField(default=0)  # etiquettes ou metres hors bobines entieres (inventaire)
    units = models.PositiveBigIntegerField(default=0)
    created = models.DateTimeField(default=timezone.now, db_index=True)
    by = models.CharField(max_length=64, blank=True, default='')

    class Meta:
        ordering = ['created']


class LabelLossReason(models.TextChoices):
    CALIBRATION = 'calibration', 'Calibrage'
    MISPRINT = 'misprint', 'Étiquettes ratées'
    ACCIDENT = 'accident', 'Accident (bourrage, rouleau abîmé)'
    OTHER = 'other', 'Autre'


class LabelLoss(models.Model):
    """Etiquettes perdues du rouleau, notees a la main au poste : sorties de l'imprimante sans etre comptees comme
    impressions (calibrage, etiquettes ratees ou blanches, bourrage, rouleau abime). Meme categorie que PrintCount
    (largeur x hauteur de l'etiquette physique, support). Elles baissent le stock estime des bobines (et du ruban pour
    le transfert) et comptent dans le rythme de consommation, sauf les accidents ponctuels (voir consumables.py).
    `front` : nom de la cle du front, vide pour le poste local ; `by` : identite de la personne connectee."""
    day = models.DateField(db_index=True)
    width_mm = models.DecimalField(max_digits=5, decimal_places=1)
    height_mm = models.DecimalField(max_digits=5, decimal_places=1)
    support = models.CharField(max_length=8, choices=LabelSupport.choices)
    count = models.PositiveIntegerField()
    reason = models.CharField(max_length=12, choices=LabelLossReason.choices, default=LabelLossReason.CALIBRATION)
    front = models.CharField(max_length=64, blank=True, default='')
    by = models.CharField(max_length=64, blank=True, default='')
    created = models.DateTimeField(default=timezone.now, db_index=True)

    class Meta:
        ordering = ['created']


class NotificationSettings(models.Model):
    """Reglages des notifications (une seule ligne, pk=1).

    Seul key_expiry_warning_days sert encore : enabled et les evenements reglaient les SMS, dont l'API n'est plus
    maintenue (voir notifications.py). Les champs restent en base, inutilises."""
    enabled = models.BooleanField(default=False)
    stock_low = models.BooleanField(default=True)        # stock d'un type sous son minimum
    verif_problem = models.BooleanField(default=True)    # verif de lot incomplete, perimes, disparus
    seal_broken = models.BooleanField(default=True)      # scelle d'un lot ouvert ou brise
    expired_daily = models.BooleanField(default=False)   # resume des lots contenant des perimes (commande check_alerts)
    pin_blocked = models.BooleanField(default=True)      # PIN d'un utilisateur bloque (50 essais ou code oublie)
    lot_key_renewed = models.BooleanField(default=False)   # etiquette privee d'un lot renouvelee
    lot_key_expiring = models.BooleanField(default=False)  # etiquette privee qui expire bientot ou a expire (check_alerts)
    badge_renewed = models.BooleanField(default=False)     # badge d'un utilisateur renouvele
    badge_expiring = models.BooleanField(default=False)    # badge qui expire bientot ou a expire (check_alerts)
    order_due = models.BooleanField(default=False)         # commande a passer d'apres les previsions (check_alerts)
    problem_report = models.BooleanField(default=True)     # probleme signale sur un item ou un lot
    # jours avant l'expiration pour l'alerte « expire bientot » (vide : QRPROTEC_KEY_EXPIRY_WARNING_DAYS)
    key_expiry_warning_days = models.PositiveSmallIntegerField(blank=True, null=True)

    @property
    def expiry_warning_days(self) -> int:
        if self.key_expiry_warning_days is None:
            return qrprotec_setting('KEY_EXPIRY_WARNING_DAYS')
        return self.key_expiry_warning_days

    @classmethod
    def get(cls) -> NotificationSettings:
        settings_row, _ = cls.objects.get_or_create(pk=1)
        return settings_row


# Volumes de la douchette acceptes par le SDK Inateck (flag 1001) : muet, faible, moyen, fort
SCANNER_VOLUMES = (0, 2, 4, 8)


DEFAULT_LOST_OBJECT_MESSAGE = ("Cet objet appartient à une équipe de secouristes. Vous l'avez trouvé ? Merci de "
                               "le rapporter ou de nous contacter.")
LOST_OBJECT_MESSAGE_MAX = 2000


class ServerSettings(models.Model):
    """Reglages du serveur communs a tous les fronts (une seule ligne, pk=1)."""
    # Operations sur un lot (verif, ajout d'items, ouverture du scelle) sans badge, sous un nom declare et non
    # verifie (identite D:nom). Desactive (defaut) : badge, ou utilisateur connecte sur le poste, obligatoire.
    declared_identity = models.BooleanField(default=False)
    # Roles pour qui le code (PIN) est obligatoire, en plus des admins (toujours) : ceux qui n'en ont pas le
    # choisissent a leur prochaine connexion, sauf ceux dont le PIN est desactive. Tous les roles par defaut (a
    # decocher). Obligatoire ne veut pas dire demande a chaque connexion : c'est la case « Demander a chaque
    # connexion » du secouriste (Secouristes.pin_at_login), cochee par defaut quand le code est obligatoire.
    pin_required_roles = models.JSONField(default=default_pin_required_roles, blank=True)
    # Roles pour qui le « code a la connexion » est obligatoire, en plus des admins (toujours) : code obligatoire et
    # demande apres le badge a chaque connexion, la case « Demander a chaque connexion » ne se decoche plus. Vide
    # (defaut) : admins seulement.
    pin_login_roles = models.JSONField(default=list, blank=True)
    # Volume de la douchette des utilisateurs qui n'en ont pas choisi, et quand personne n'est connecte
    scanner_volume_default = models.PositiveSmallIntegerField(default=4)
    # Lecture des codes-barres Code 128 a la camera du front web et du telephone-douchette (web/code128.js) : inutile
    # tant qu'aucune etiquette a code-barres n'est en circulation, la page ne charge alors pas le decodeur. Active
    # d'office quand un type d'item passe au style code-barres ; a desactiver a la main quand il n'y en a plus.
    web_barcodes = models.BooleanField(default=False)
    # Nom de l'antenne, dans la case « Certifié par le TECH <antenne> » des rapports d'etat de lot (retenu a chaque
    # rapport edite depuis le front web)
    antenna_name = models.CharField(max_length=64, blank=True, default='')
    # Code de l'antenne devant les iid et les id de lots et de paquets dans les codes imprimes (voir code_prefix) :
    # vide = pas de prefixe. Ecrit une fois au demarrage depuis QRPROTEC_CODE_PREFIX, puis fige (le changer rendrait
    # etrangeres toutes les etiquettes deja imprimees) : `manage.py code_prefix XX --force` seulement.
    code_prefix = models.CharField(max_length=CODE_PREFIX_LENGTH, blank=True, default='')
    # Modele d'etiquette de chaque usage (id de categorie du poste, ex : « item » -> « item.qr »), gardes par le serveur
    # pour tous les postes et le bureau (label_templates.py). Usage absent : le premier modele fait pour lui, comme au
    # poste ; "" : aucun modele (choix « (aucun) »).
    label_templates = models.JSONField(default=dict, blank=True)
    # Depart avec une liste (« Partir avec ») : verif complete de chaque lot non scelle avant de partir. Desactive
    # (defaut) : on fait confiance aux secouristes, l'etiquette du lot suffit, et la verif se fait au retour
    # (« Vérif recommandée »). Jamais pour un lot scelle.
    departure_full_verif = models.BooleanField(default=False)
    # Reassort (« Ajouter au lot », verif partielle) : le lot passe en « vérif recommandée » pour les suivants, dans
    # tous les cas (coche par defaut). Decoche : credit de confiance, le reassort remet le lot au vert (« réassorti »)
    # tant qu'il n'a pas eu plus de restock_credit_outings sorties ni plus de restock_credit_days jours depuis sa
    # derniere verif complete ; au-dela, verif recommandee. Jamais pour un rangement du stock.
    restock_verif_recommended = models.BooleanField(default=True)
    restock_credit_outings = models.PositiveSmallIntegerField(default=3)
    restock_credit_days = models.PositiveSmallIntegerField(default=15)
    # Score de fiabilite du reassort : le credit de confiance s'epuise aussi au-dela de ce nombre d'items reassortis
    # depuis la derniere verif complete (Lots.restocked_items)
    restock_credit_items = models.PositiveSmallIntegerField(default=20)
    # Bouton « Vérif recommandée » (lot utilise) des fiches de lot : plus utile aux secouristes, qui notent le
    # reassort. Coche : affiche quand meme a la gestion et aux admins (le bouton « Vérif nécessaire » l'est toujours)
    used_button_managers = models.BooleanField(default=False)
    # Consommables d'etiquettes (bobines, rubans) : tache « Commander » au poste quand le stock estime tient moins de
    # ce nombre de jours au rythme des impressions (delai de commande et de livraison compris)
    consumable_alert_days = models.PositiveSmallIntegerField(default=60)
    # Categorie des etiquettes d'items (cle de consumables.pool_key, ex : 40x30-direct) : son rythme ne descend jamais
    # sous la consommation d'items (un item utilise ou jete = une etiquette a imprimer pour le remplacer). Vide :
    # la categorie d'etiquettes la plus imprimee.
    item_label_pool = models.CharField(max_length=32, blank=True, default='')
    # Message « objet perdu », le meme pour tous les types d'items coches ItemType.lost_object : affiche sur la fiche
    # ouverte par le scan de l'etiquette (appareil photo de la personne qui l'a trouve). Modifiable par la gestion.
    lost_object_message = models.TextField(blank=True, default=DEFAULT_LOST_OBJECT_MESSAGE)
    # Cartes d'invites : duree de vie apres la premiere connexion (heures), reprise par chaque nouvelle carte et
    # modifiable carte par carte au poste
    guest_hours = models.PositiveSmallIntegerField(default=48)
    # Duree des connexions du front web (web_sessions.py) : sans utilisation pendant *_idle_days jours, ou au plus
    # *_max_days jours apres la connexion. « strong » : passkey, ou carte + PIN ; « pin » : nom (ou matricule) + PIN.
    # L'outil de debug du web redemande le PIN ou la passkey toutes les 12 h.
    web_session_strong_idle_days = models.PositiveSmallIntegerField(default=30)
    web_session_strong_max_days = models.PositiveSmallIntegerField(default=90)
    web_session_pin_idle_days = models.PositiveSmallIntegerField(default=7)
    web_session_pin_max_days = models.PositiveSmallIntegerField(default=30)
    # Suivi de l'ergonomie du front web (ux_monitor.py), reserve aux admins (onglet UX de l'outil de debug) : decoche
    # (defaut), le front ne charge meme pas le script qui ecoute les clics, et le serveur refuse tout evenement.
    # Les evenements (nominatifs) sont effaces au bout de ux_retention_days jours.
    ux_monitoring = models.BooleanField(default=False)
    ux_retention_days = models.PositiveSmallIntegerField(default=30)
    # Bac a sable des lots de l'outil de debug du web (web/app/sandbox.js, admins) : decoche, l'ecran n'est plus
    # propose (ses vérifs de test vont dans la vraie base). Active (au poste seulement) : tache rouge du TECH « à ne
    # pas laisser en production », desactivable du web ; les verifs faites pendant ce temps sont marquees
    # (Verifs.sandbox) et signalees dans les rapports d'etat dates. Activation et desactivation au journal.
    lot_sandbox = models.BooleanField(default=False)
    # Echanges des previsions (forecast._transfers) : un type dont les echanges evitent de jeter moins que ce montant
    # (items sauves x prix unitaire connu) n'en propose pas, pour ne pas deplacer du materiel pour quelques centimes.
    # 0 : tous les echanges. Un type sans prix connu garde les siens (on ne sait pas ce qu'ils valent).
    transfer_min_value = models.DecimalField(max_digits=7, decimal_places=2, default=Decimal('2.00'))

    @classmethod
    def get(cls) -> ServerSettings:
        settings_row, _ = cls.objects.get_or_create(pk=1)
        return settings_row


class UxEventKind(models.TextChoices):
    """Signaux du suivi de l'ergonomie du web (ux_monitor.py)."""
    VIEW = 'view', 'Visite'                  # temps passe sur un ecran (value : millisecondes)
    DEAD = 'dead', 'Clic sans effet'         # clic sur un element qui ne reagit pas (texte, icone, jauge...)
    RAGE = 'rage', 'Clics répétés'           # 3 clics ou plus en une seconde au meme endroit (value : nombre)
    BOUNCE = 'bounce', 'Aller-retour'        # ecran ouvert puis quitte aussitot pour revenir au precedent
    ABANDON = 'abandon', 'Tâche abandonnée'  # vérif, liste, reassort, signalement commence puis laisse (value : ms)
    DONE = 'done', 'Tâche terminée'          # la meme tache menee a son terme (value : ms)
    SEARCH = 'search', 'Recherche sans résultat'
    ERROR = 'error', 'Erreur affichée'       # message d'erreur montre a l'utilisateur, ou erreur du script


class UxEvent(models.Model):
    """Un signal du suivi de l'ergonomie du web, nominatif (utilisateur connecte, sinon personne), garde
    ServerSettings.ux_retention_days jours."""
    at = models.DateTimeField(default=timezone.now, db_index=True)
    session = models.CharField(max_length=16)  # ouverture de la page (au hasard), pour suivre un parcours
    user = models.ForeignKey(Secouristes, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    role = models.CharField(max_length=8, blank=True, default='')
    kind = models.CharField(max_length=8, choices=UxEventKind.choices)
    screen = models.CharField(max_length=64)   # ecran (page de l'accueil, fiche, popup, lecteur...)
    target = models.CharField(max_length=120, blank=True, default='')  # element touche, tache ou champ
    detail = models.CharField(max_length=160, blank=True, default='')  # texte cherche, message d'erreur, etape
    value = models.PositiveIntegerField(default=0)

    class Meta:
        indexes = [models.Index(fields=['screen', 'kind'])]


class SmsRecipient(models.Model):
    """Destinataire de l'API SMS de Free Mobile (identifiant + cle d'identification de l'espace abonne).

    API SMS plus maintenue (voir notifications.py) : table gardee en base, plus lue ni exposee."""
    name = models.CharField(max_length=64)
    user = models.CharField(max_length=32)
    password = models.CharField(max_length=64)
    active = models.BooleanField(default=True)
    last_sent = models.DateTimeField(blank=True, null=True)
    last_status = models.CharField(max_length=128, blank=True, default='')

    def __str__(self) -> str:
        return self.name


class PushKeys(models.Model):
    """Cles VAPID du serveur pour les notifications web (une seule ligne, pk=1, generee au premier usage)."""
    private_key = models.TextField()                # PEM PKCS8 (P-256)
    public_key = models.CharField(max_length=128)   # point non compresse, base64url (applicationServerKey)
    created = models.DateTimeField(default=timezone.now)


class Passkey(models.Model):
    """Passkey (WebAuthn) d'un secouriste pour se connecter au front web sans badge (voir passkeys.py). Seule la cle
    publique est gardee. Tant qu'il en a une, la connexion par nom (ou matricule) et PIN lui est refusee ; la carte
    reste valable jusqu'a son expiration, sans rappel de renouvellement (Secouristes.access_valid). Un admin la
    supprime (poste, fenetre Utilisateurs, ou outil de debug du web)."""
    user = models.ForeignKey(Secouristes, on_delete=models.CASCADE, related_name='passkeys')
    credential_id = models.CharField(max_length=1400, unique=True)  # identifiant de l'authentificateur (base64url)
    public_key = models.BinaryField()                               # cle publique COSE
    sign_count = models.PositiveBigIntegerField(default=0)          # compteur de signatures (0 : pas de compteur)
    transports = models.JSONField(default=list, blank=True)
    device = models.CharField(max_length=64, blank=True, default='')  # navigateur et systeme a la creation
    created = models.DateTimeField(default=timezone.now)
    last_used = models.DateTimeField(blank=True, null=True)

    def __str__(self) -> str:
        return f'passkey {self.device or self.pk} de {self.user}'


class WebSession(models.Model):
    """Connexion d'un appareil au front web, liee a une cle de cet appareil (Hippolyte, 2026-12-02 ; voir
    web_sessions.py). Le navigateur garde une cle privee ECDSA P-256 non exportable (WebCrypto, IndexedDB) et
    n'enregistre ni la cle de la carte ni de jeton durable : il demande toutes les 10 min un jeton court (15 min) en
    signant avec cette cle. Supprimer la ligne deconnecte l'appareil."""
    id = models.CharField(max_length=32, primary_key=True)                  # identifiant aleatoire (pas un secret)
    user = models.ForeignKey(Secouristes, on_delete=models.CASCADE, related_name='web_sessions')
    method = models.CharField(max_length=32)                                # moyen de connexion (sessions.AUTH_METHODS)
    public_key = models.TextField()                                         # cle publique de l'appareil (SPKI, base64)
    key_suffix = models.CharField(max_length=8)                             # badge de la connexion : le renouveler deconnecte
    device = models.CharField(max_length=64, blank=True, default='')        # navigateur et systeme
    shared = models.BooleanField(default=False)                             # « Web partagé » coche sur l'appareil
    created = models.DateTimeField(default=timezone.now)
    last_used = models.DateTimeField(default=timezone.now)                  # dernier jeton demande
    last_proof = models.BigIntegerField(default=0)                          # heure (ms) de la derniere preuve : pas de rejeu
    idle_seconds = models.PositiveIntegerField(blank=True, null=True)       # None : pas de limite d'inactivite
    idle_expires = models.DateTimeField(blank=True, null=True)              # last_used + idle_seconds
    expires = models.DateTimeField(blank=True, null=True)                   # fin absolue (None : fin du badge)
    # PIN ou passkey verifie jusqu'a cette heure : outil de debug du web et deblocage d'un PIN sans le redemander (12 h)
    verified_until = models.DateTimeField(blank=True, null=True)

    class Meta:
        indexes = [models.Index(fields=['user', 'last_used'])]

    def __str__(self) -> str:
        return f'connexion web {self.device or self.pk} de {self.user}'


class PushSubscription(models.Model):
    """Abonnement d'un navigateur aux notifications web, un par appareil (tous les roles : chacun ne recoit que les
    types de son role, voir PUSH_TYPES)."""
    user = models.ForeignKey(Secouristes, on_delete=models.CASCADE, related_name='push_subscriptions')
    endpoint = models.URLField(max_length=1024, unique=True)
    p256dh = models.CharField(max_length=128)
    auth = models.CharField(max_length=64)
    stock_low = models.BooleanField(default=True)     # un type passe sous son minimum
    stock_empty = models.BooleanField(default=True)   # un type arrive a 0
    order_due = models.BooleanField(default=True)     # commande a passer d'apres les previsions
    pin_blocked = models.BooleanField(default=True)   # PIN d'un utilisateur bloque : lien de deblocage
    lot_key_renewed = models.BooleanField(default=False)
    lot_key_expiring = models.BooleanField(default=False)
    badge_renewed = models.BooleanField(default=False)
    badge_expiring = models.BooleanField(default=False)
    problem_report = models.BooleanField(default=True)  # probleme signale sur un item ou un lot (admins)
    seal_broken = models.BooleanField(default=True)     # scelle d'un lot ouvert
    expired_daily = models.BooleanField(default=True)   # resume quotidien des lots contenant des perimes (check_alerts)
    revision_daily = models.BooleanField(default=True)  # resume quotidien des revisions de materiel a faire
    verif_problem = models.BooleanField(default=False)  # verif de lot incomplete (manquants, perimes, disparus)
    server_problem = models.BooleanField(default=False)  # sauvegarde, envoi des sauvegardes, erreur du serveur (admins)
    login_request = models.BooleanField(default=True)  # demande de connexion de l'application d'un ordinateur (tous)
    depart_late = models.BooleanField(default=True)  # depart en poste pas clos 24 h apres le depart
    device = models.CharField(max_length=64, blank=True, default='')  # navigateur et systeme, d'apres le User-Agent
    created = models.DateTimeField(default=timezone.now)
    last_sent = models.DateTimeField(blank=True, null=True)
    last_status = models.CharField(max_length=128, blank=True, default='')

    def __str__(self) -> str:
        return f'{self.user_id} : {self.endpoint[:48]}'

    def wants(self, name: str) -> bool:
        """Type choisi sur cet appareil et permis a son utilisateur."""
        return getattr(self, name) and name in self.user.push_types()


class ServerProblem(models.Model):
    """Probleme du serveur en cours, par source (sauvegarde, envoi des sauvegardes, erreur du back) : sert a ne pas
    renvoyer la notification « Problème de serveur » a chaque erreur (voir notifications.server_problem). La ligne est
    supprimee quand la source refonctionne (sauvegarde reussie), pour qu'un nouvel echec soit annonce tout de suite."""
    source = models.CharField(max_length=32, primary_key=True)
    message = models.CharField(max_length=300, blank=True, default='')  # derniere erreur
    count = models.PositiveIntegerField(default=0)                       # erreurs depuis la premiere
    first_seen = models.DateTimeField(default=timezone.now)
    last_seen = models.DateTimeField(default=timezone.now)
    notified = models.DateTimeField(blank=True, null=True)               # derniere notification envoyee

    def __str__(self) -> str:
        return f'{self.source} : {self.message}'


class FrontKey(models.Model):
    """Cle API d'un front distant (autre machine) : acces complet a l'API locale via l'API distante.

    Seule l'empreinte SHA-256 de la cle est conservee : la cle n'est affichee qu'a sa creation
    (`manage.py frontkey add NOM`).
    """
    PREFIX = 'qrpf_'

    name = models.CharField(max_length=64, unique=True)
    key_hash = models.CharField(max_length=64, unique=True)
    created = models.DateTimeField(default=timezone.now)
    last_used = models.DateTimeField(blank=True, null=True)
    last_address = models.CharField(max_length=64, blank=True, default='')
    revoked = models.BooleanField(default=False)
    # Poste principal (borne du kiosk sur une autre machine que le back) : memes droits que le front de l'API locale,
    # imprime les « Impressions en attente » et gere les ordinateurs connectes. Un back sans kiosk en a besoin.
    poste = models.BooleanField(default=False)

    @staticmethod
    def hash_key(key: str) -> str:
        return hash_key(key)

    @classmethod
    def create(cls, name: str, poste: bool = False) -> tuple[FrontKey, str]:
        """Cree une cle et retourne (FrontKey, cle en clair)."""
        key = cls.PREFIX + secrets.token_urlsafe(32)
        return cls.objects.create(name=name, key_hash=cls.hash_key(key), poste=bool(poste)), key

    @classmethod
    def authenticate(cls, key: str, address: str = '') -> FrontKey | None:
        """FrontKey valide correspondant a `key`, ou None. Note la derniere utilisation (au plus 1/min)."""
        if not key or not key.startswith(cls.PREFIX) or len(key) > 128:
            return None
        front = cls.objects.filter(key_hash=cls.hash_key(key), revoked=False).first()
        if front is None:
            return None
        now = timezone.now()
        if front.last_used is None or now - front.last_used > timedelta(minutes=1) or front.last_address != address:
            cls.objects.filter(pk=front.pk).update(last_used=now, last_address=address[:64])
        return front

    def __str__(self) -> str:
        return self.name


class FrontConfigDownload(models.Model):
    """Fichier de configuration chiffre d'un front distant, cree au poste par un admin (fenetre
    Utilisateurs > Ordinateurs connectes) et telechargeable par son lien (QR code) pendant quelques minutes :
    https://serveur/front-config/<token>. Supprime a expiration (voir inventory.front_config)."""
    token = models.CharField(max_length=64, unique=True)
    front = models.ForeignKey(FrontKey, on_delete=models.CASCADE, related_name='config_downloads')
    content = models.TextField()  # texte du fichier, deja chiffre (AES-256-GCM, mot de passe jamais stocke)
    created = models.DateTimeField(default=timezone.now)
    expires = models.DateTimeField()
    downloads = models.PositiveIntegerField(default=0)

    def __str__(self) -> str:
        return f'{self.front.name} (jusqu\'a {self.expires:%H:%M})'


class ReportStatus(models.TextChoices):
    NEW = 'new', 'Nouveau'                          # rouge : pas encore pris en charge
    IN_PROGRESS = 'progress', 'En cours de résolution'  # orange (inutilisable) ou vert (toujours utilisable)
    RESOLVED = 'resolved', 'Résolu'                  # vert


class ReportResolution(models.TextChoices):
    """Issue d'un signalement resolu sur un item (ou un paquet ferme, pour tous ses items) : remis en service,
    desactive (non conforme, a remplacer a la prochaine verif comme un perime) ou retire de l'inventaire (deja jete)."""
    NONE = '', '-'
    OK = 'ok', 'Remis en service'
    DISABLED = 'disabled', 'Désactivé'
    REMOVED = 'removed', 'Retiré'


class ProblemReport(models.Model):
    """Probleme signale sur un item, sur un type d'item d'un lot, ou sur un lot, par un utilisateur connecte.

    Envoye aux admins (SMS et notifications web), suivi en lecture seule par tout utilisateur connecte. `usable` :
    reponse de l'utilisateur a « l'objet est-il toujours utilisable ? », modifiable par l'admin qui le prend en
    charge. Un item signale inutilisable doit etre remplace (comme un perime) tant que le signalement est ouvert ;
    un item signale n'est jamais marque disparu par une verif.
    """
    created = models.DateTimeField(default=timezone.now, db_index=True)
    by = models.CharField(max_length=64)  # identite stockee (M:matricule)
    lot = models.ForeignKey(Lots, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    lot_name = models.CharField(max_length=64, blank=True, default='')
    item = models.ForeignKey(Items, on_delete=models.SET_NULL, null=True, blank=True, related_name='reports')
    item_type = models.ForeignKey(ItemType, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    # paquet ferme signale (etiquette du paquet scannee) : vaut pour tous ses items
    sealed_pack = models.ForeignKey(SealedPacks, on_delete=models.SET_NULL, null=True, blank=True,
                                    related_name='reports')
    comment = models.TextField(blank=True, default='')
    usable = models.BooleanField(default=True)
    status = models.CharField(max_length=8, choices=ReportStatus.choices, default=ReportStatus.NEW, db_index=True)
    # reponses du TECH, visibles de tous : en passant « en cours » (remplacee a chaque fois), puis a la resolution
    note = models.TextField(blank=True, default='')
    resolution_note = models.TextField(blank=True, default='')
    updated = models.DateTimeField(blank=True, null=True)
    updated_by = models.CharField(max_length=64, blank=True, default='')
    resolved = models.DateTimeField(blank=True, null=True)
    resolved_by = models.CharField(max_length=64, blank=True, default='')
    resolution = models.CharField(max_length=8, choices=ReportResolution.choices, blank=True, default='')

    @property
    def open(self) -> bool:
        return self.status != ReportStatus.RESOLVED

    @property
    def color(self) -> str:
        """red (nouveau), orange (en cours, inutilisable) ou green (en cours et utilisable, ou resolu)."""
        if self.status == ReportStatus.NEW:
            return 'red'
        if self.status == ReportStatus.IN_PROGRESS and not self.usable:
            return 'orange'
        return 'green'


class DepartStage(models.TextChoices):
    """Etape d'un depart en poste (departs.py). Les etapes 1 a 3 de l'ecran (materiel, vérifs, reassort avant de
    partir) sont celles de la preparation : on peut scanner, verifier et reassortir dans l'ordre qu'on veut."""
    PLANNED = 'planned', 'Prévu'        # prevu a l'avance par un chef (date, secouristes, materiel prevu)
    PREP = 'prep', 'Préparation'        # 1. materiel 2. vérifs 3. reassort avant de partir
    OUT = 'out', 'En poste'             # 4. parti ; 5. reassort note pendant le poste
    BACK = 'back', 'Retour'             # 6. rentre : reassort, rangement, consommables a rescanner
    CLOSED = 'closed', 'Clos'


class Depart(models.Model):
    """Depart en poste de secours (remplace les listes de materiel, Hippolyte 2026-12-03) : le materiel scanne ou
    ajoute a la main, les vérifs des lots qui ne sont pas verts (et leur reassort), le depart, le reassort note en
    poste, puis le retour (reassort, rangement, vérif recommandee). Fait a plusieurs : tout connecte voit les departs
    en cours et y participe, les ecrans suivent les changements en direct (/ws/restock, message « departs »).

    Prevu a l'avance (chefs, gestion, admins) : une date, des secouristes associes et le materiel prevu par type
    (DepartPlan) ; il devient un depart en cours quand un de ses secouristes le commence. Urgent (chefs, gestion,
    admins, a cocher seulement pour un declenchement en urgence) : pas de vérif pour les lots orange ; les rouges
    ont tout de suite leur liste de courses et gardent leur vérif."""
    id = models.CharField(max_length=12, primary_key=True, editable=False)
    name = models.CharField(max_length=80)
    note = models.CharField(max_length=500, blank=True, default='')
    created = models.DateTimeField(default=timezone.now)
    created_by = models.CharField(max_length=64)  # identite stockee (M:matricule)
    updated = models.DateTimeField(default=timezone.now)
    # depart prevu : sa date et ses secouristes (« Vous faites partie de ce départ »)
    date = models.DateField(blank=True, null=True)
    members: models.ManyToManyField[Secouristes, Any] = models.ManyToManyField(
        'Secouristes', blank=True, related_name='departs')
    urgent = models.BooleanField(default=False)
    stage = models.CharField(max_length=8, choices=DepartStage.choices, default=DepartStage.PREP)
    started = models.DateTimeField(blank=True, null=True)  # preparation commencee (creation, ou depart prevu commence)
    started_by = models.CharField(max_length=64, blank=True, default='')
    left = models.DateTimeField(blank=True, null=True)
    left_by = models.CharField(max_length=64, blank=True, default='')
    back = models.DateTimeField(blank=True, null=True)
    back_by = models.CharField(max_length=64, blank=True, default='')
    closed = models.DateTimeField(blank=True, null=True)
    closed_by = models.CharField(max_length=64, blank=True, default='')
    # TECH deja prevenu : depart parti et pas clos depuis 24 h (une seule notification)
    late_notified = models.DateTimeField(blank=True, null=True)

    class Meta:
        ordering = ['-updated']

    def save(self, *args: Any, **kwargs: Any) -> None:
        if not self.id:
            self.id = generate_key(12)
        super().save(*args, **kwargs)

    def __str__(self) -> str:
        return self.name


class DepartPlan(models.Model):
    """Materiel prevu d'un depart prevu, par type : « 1 lot C », « 1 VPS », « 2 tentes » (rempli en scannant)."""
    depart = models.ForeignKey(Depart, on_delete=models.CASCADE, related_name='plans')
    position = models.PositiveIntegerField(default=0)
    lot_type = models.ForeignKey(LotType, on_delete=models.CASCADE, null=True, blank=True, related_name='+')
    item_type = models.ForeignKey(ItemType, on_delete=models.CASCADE, null=True, blank=True, related_name='+')
    quantity = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ['position', 'id']


class DepartLot(models.Model):
    """Lot pris avec un depart (ses sous-lots partent avec lui), scanne ou ajoute a la main (lot pris sans scanner,
    comme le VPS). `unverified` : parti sans sa vérif (trace sur le depart et la fiche du lot)."""
    depart = models.ForeignKey(Depart, on_delete=models.CASCADE, related_name='lots')
    lot = models.ForeignKey(Lots, on_delete=models.CASCADE, related_name='departs')
    added = models.DateTimeField(default=timezone.now)
    added_by = models.CharField(max_length=64)
    manual = models.BooleanField(default=False)
    unverified = models.BooleanField(default=False)
    unverified_state = models.CharField(max_length=80, blank=True, default='')  # son etat au depart

    class Meta:
        ordering = ['added', 'id']


class DepartItem(models.Model):
    """Materiel pris a part d'un depart : un consommable scanne (`item`, il sort du stock au depart et se rescanne au
    retour, sinon il est compte utilise), ou du materiel non consommable ajoute a la main (`item_type` et `quantity`,
    ex : T7, tablettes : rien a scanner, ni sortie ni retour du stock)."""
    depart = models.ForeignKey(Depart, on_delete=models.CASCADE, related_name='items')
    item = models.ForeignKey(Items, on_delete=models.CASCADE, null=True, blank=True, related_name='departs')
    item_type = models.ForeignKey(ItemType, on_delete=models.PROTECT, related_name='+')
    quantity = models.PositiveIntegerField(default=1)
    added = models.DateTimeField(default=timezone.now)
    added_by = models.CharField(max_length=64)
    returned = models.DateTimeField(blank=True, null=True)  # consommable rescanne au retour
    returned_by = models.CharField(max_length=64, blank=True, default='')

    class Meta:
        ordering = ['added', 'id']


class LabelPrintKind(models.TextChoices):
    ITEMS = 'items', "Nouvelles étiquettes d'items (web)"
    LABELS = 'labels', "Étiquettes d'un autre ordinateur"
    PACK = 'pack', "Étiquettes d'un paquet ouvert (web)"
    SEAL = 'seal', "Étiquettes d'un nouveau scellé (web)"
    REPRINT = 'reprint', "Réimpression d'étiquettes d'items (bureau)"
    LOT = 'lot', "Étiquettes d'un lot (bureau)"
    CARD = 'card', "Carte de connexion (bureau)"
    RECEIVED = 'received', "Étiquettes d'items reçus (bureau)"
    PACKS = 'packs', "Étiquettes de paquets fermés (bureau)"
    TEMPLATE = 'template', "Test d'un modèle d'étiquette (bureau)"


class LabelPrint(models.Model):
    """Impression demandee au poste (poste principal : API locale ou cle marquee poste, avec l'imprimante), depuis ailleurs.

    - `items` : etiquettes d'items demandees depuis le front web (admins, Gestion de la TECH, bouton +). Exemple : un
      secouriste rentre de poste avec du reassort des pompiers ; un admin demande « 5 × Compresses, perime le ... »
      depuis son telephone, et le secouriste lance l'impression au poste puis colle lui-meme les etiquettes. Les items
      ne sont crees qu'a l'impression (`items` : leurs iids), au nom de l'admin qui les a demandes, au stock.
    - `labels` : etiquettes deja pretes d'un front sur un autre ordinateur (API distante, cle de front), qui n'a pas
      l'imprimante : « Imprimer » y envoie les images 1 bit des etiquettes (`labels`), que le poste imprime telles
      quelles. `front` : nom de ce front.
    - `pack` : etiquettes d'un paquet ferme ouvert depuis le web (gestion et admins, fiche du paquet) : celles de ses
      items (deja crees a la reception), ou son etiquette de paquet ouvert (`open_label`, paquet pre-etiquete, voir
      packs.py). L'impression marque les etiquettes des items comme imprimees (SealedPacks.labels_printed).
    - `seal` : les deux etiquettes d'un nouveau scelle (celle du scelle et celle d'ouverture), demandees depuis le web
      (gestion et admins) : compte rendu d'une vérif complete d'un lot a scelle obligatoire, ou « Sceller le lot » du
      menu de sa fiche. Le lot (`lot`) est scelle a l'impression (numero `seal_number`, au nom de qui l'a demande,
      `seal_force` : scelle meme incomplet) : les etiquettes portent toujours les codes du scelle pose.
    - `reprint` : etiquettes d'items existants a remplacer, demandees depuis le web bureau (`items` : leurs iids, des
      la demande). Le poste les rend comme son bouton « Réimprimer » (Items).
    - `lot` : etiquettes d'un lot demandees depuis le bureau (`lot`, `options` : publique, cle, emplacements,
      comptage, exemplaires, `rotate` : nouvelle cle). La cle n'est renouvelee qu'a l'impression : une demande jamais
      imprimee ne laisse pas un lot dont l'etiquette cle ne marche plus.
    - `card` : carte de connexion d'un utilisateur (`user`), demandee depuis le bureau (admins). La cle du badge
      n'est connue qu'a son renouvellement : elle est renouvelee a l'impression, l'ancienne carte marche jusque-la.
    - `received` : etiquettes des items d'une reception faite au bureau (`items` : leurs iids, crees a la reception),
      numerotees 1/N comme celles de la reception du poste.
    - `packs` : etiquettes de paquets fermes (`options` : {"packs": [ids]}), demandees depuis la reception du bureau
      (paquets crees) ou la fiche d'un paquet.

    Le poste ouvre la fenetre « Impressions en attente » meme sans personne de connecte, une file par personne qui
    demande (`queue`). Une demande pas imprimee expire au bout de 24h (EXPIRY_HOURS). `printed_on` : nom du front qui a imprime, vide pour le poste local.
    """
    EXPIRY_HOURS = 24

    created = models.DateTimeField(default=timezone.now, db_index=True)
    by = models.CharField(max_length=64, blank=True, default='')  # identite stockee de qui demande (M:matricule)
    kind = models.CharField(max_length=8, choices=LabelPrintKind.choices, default=LabelPrintKind.ITEMS)
    item_type = models.ForeignKey(ItemType, on_delete=models.PROTECT, related_name='+', null=True, blank=True)
    count = models.PositiveIntegerField()
    peremption = models.DateField(null=True, blank=True)
    title = models.CharField(max_length=128, blank=True, default='')  # etiquettes d'un front : ce qui est imprime
    front = models.CharField(max_length=64, blank=True, default='')   # front qui demande (etiquettes d'un front)
    labels = models.JSONField(default=list, blank=True)  # [{description, width, height, ppm, bits (base64)}]
    printed = models.DateTimeField(null=True, blank=True, db_index=True)
    printed_on = models.CharField(max_length=64, blank=True, default='')
    items = models.JSONField(default=list, blank=True)
    cancelled = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.CharField(max_length=64, blank=True, default='')
    # « Lancer l'impression » a distance (admin, web ou autre ordinateur) : le poste l'imprime a son prochain passage
    launch_requested = models.DateTimeField(null=True, blank=True)
    launch_requested_by = models.CharField(max_length=64, blank=True, default='')
    # etiquettes d'un paquet (kind pack) : celles de ses items, ou son etiquette de paquet ouvert
    sealed_pack = models.ForeignKey(SealedPacks, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    open_label = models.BooleanField(default=False)
    # etiquettes d'un nouveau scelle (kind seal) : le lot scelle a l'impression, numero du scelle physique (facultatif)
    lot = models.ForeignKey(Lots, on_delete=models.SET_NULL, null=True, blank=True, related_name='+')
    seal_number = models.CharField(max_length=32, blank=True, default='')
    seal_force = models.BooleanField(default=False)  # « Sceller quand même » : lot incomplet scelle tel quel
    # etiquettes d'un lot (kind lot) : ce qui est demande (label_prints.LOT_OPTIONS)
    options = models.JSONField(default=dict, blank=True)
    # carte de connexion (kind card) : son badge est renouvele a l'impression
    user = models.ForeignKey('Secouristes', on_delete=models.SET_NULL, null=True, blank=True, related_name='+')

    @property
    def queue(self) -> str:
        """File d'impression : une par personne qui demande (identite stockee), sinon par ordinateur d'origine. Avec
        plusieurs portables qui envoient en meme temps, chacun retrouve son ruban."""
        if self.by:
            return self.by
        return f'front:{self.front}' if self.front else ''

    @property
    def expired(self) -> bool:
        return (self.printed is None and self.cancelled is None
                and self.created < timezone.now() - timedelta(hours=self.EXPIRY_HOURS))

    @property
    def pending(self) -> bool:
        return self.printed is None and self.cancelled is None and not self.expired


class LabelTemplate(models.Model):
    """Modele d'etiquette (fichier .qr de l'editeur du poste), garde par le serveur pour tous les postes et le web
    bureau (label_templates.py). `content` : texte du .qr tel que le poste l'ecrit ; `sha256` sert a voir ce qui a
    change (copie locale des postes) et a refuser d'ecraser la modification d'un autre. Archive : plus propose ni
    copie par les postes, ses versions restent."""
    name = models.CharField(max_length=64, unique=True)  # nom de fichier : item.qr
    content = models.TextField()
    sha256 = models.CharField(max_length=64)
    title = models.CharField(max_length=128, blank=True, default='')  # « name » du .qr
    category = models.CharField(max_length=32, blank=True, default='')  # usage du .qr (generic, item...)
    version = models.PositiveIntegerField(default=1)
    updated_at = models.DateTimeField(default=timezone.now)
    updated_by = models.CharField(max_length=64, blank=True, default='')
    archived = models.BooleanField(default=False)

    class Meta:
        ordering = ['name']


class LabelTemplateVersion(models.Model):
    """Version precedente d'un modele d'etiquette (« Revenir à cette version »), les plus recentes seulement
    (label_templates.KEPT_VERSIONS)."""
    template = models.ForeignKey(LabelTemplate, on_delete=models.CASCADE, related_name='versions')
    version = models.PositiveIntegerField()
    content = models.TextField()
    sha256 = models.CharField(max_length=64)
    saved_at = models.DateTimeField()
    saved_by = models.CharField(max_length=64, blank=True, default='')

    class Meta:
        ordering = ['-version']
        constraints = [models.UniqueConstraint(fields=['template', 'version'], name='label_template_version_unique')]


class LabelTemplateImage(models.Model):
    """Image des modeles d'etiquettes (logo...), referencee en images/<name> dans les .qr. PNG ou JPEG."""
    name = models.CharField(max_length=128, unique=True)  # protection-civile.png
    data = models.BinaryField()
    sha256 = models.CharField(max_length=64)
    content_type = models.CharField(max_length=32)
    updated_at = models.DateTimeField(default=timezone.now)
    updated_by = models.CharField(max_length=64, blank=True, default='')

    class Meta:
        ordering = ['name']


class PrinterKind(models.TextChoices):
    """Modele d'imprimante, comme PrinterKind du poste (app/src/printer/printer.hpp)."""
    NIIMBOT_B1 = 'b1', 'Niimbot B1'
    TSPL = 'tspl', 'TSPL (TSC, IDPRT, Munbyn...)'
    ZPL = 'zpl', 'ZPL (Zebra)'


class Printer(models.Model):
    """Imprimante d'etiquettes pilotee par une machine : le service d'impression sans ecran (qrprotec-printd, sur le
    serveur ou une petite machine pres de l'imprimante) ou un poste. Voir printers.py.

    Le serveur garde ce que le poste gardait dans son app.conf (reglages de l'imprimante, rouleau en place), pour
    qu'on les regle depuis le bureau quand il n'y a plus de poste. `front` : nom de la cle de front de la machine qui
    la pilote, vide pour l'API locale (service sur la machine du serveur). `headless` : machine sans ecran, personne
    ne clique « Lancer l'impression » : les demandes en attente sont lancees d'office quand elle lit la file.
    `state` : dernier etat envoye par la machine (file, pause, etat lu aupres de l'imprimante)."""
    name = models.CharField(max_length=64, unique=True)
    front = models.CharField(max_length=64, unique=True, blank=True, default='')
    headless = models.BooleanField(default=False)
    kind = models.CharField(max_length=8, choices=PrinterKind.choices, default=PrinterKind.ZPL)
    settings = models.JSONField(default=dict, blank=True)  # printers.SETTINGS : adresse, noirceur, decalages...
    # rouleau en place : nom du type d'etiquette (modeles .qr) et son format en clair, qui l'a declare et quand
    loaded_label_type = models.CharField(max_length=64, blank=True, default='')
    loaded_label = models.JSONField(default=dict, blank=True)  # {width_mm, height_mm, support}
    loaded_at = models.DateTimeField(null=True, blank=True)
    loaded_by = models.CharField(max_length=64, blank=True, default='')
    settings_version = models.PositiveIntegerField(default=1)  # augmente a chaque changement (reglages, rouleau)
    created = models.DateTimeField(default=timezone.now)
    last_seen = models.DateTimeField(null=True, blank=True)
    last_address = models.CharField(max_length=64, blank=True, default='')
    version = models.CharField(max_length=32, blank=True, default='')  # version du programme qui la pilote
    state = models.JSONField(default=dict, blank=True)
    state_at = models.DateTimeField(null=True, blank=True)
    # la file s'est arretee (erreur, mauvais rouleau) : depuis quand, pour la tache TECH
    paused_since = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['name']


class PrinterCommandAction(models.TextChoices):
    """Operations de maintenance, comme Maintenance du poste (app/src/printer/label_languages.hpp) et les boutons de
    ses Reglages."""
    CALIBRATE = 'calibrate', 'Calibrer'
    FEED = 'feed', 'Avancer d\u2019une étiquette'
    CONFIG = 'config', 'Page de configuration'
    FACTORY = 'factory', 'Réglages d\u2019usine'
    DIAGNOSTIC = 'diagnostic', 'Étiquettes de diagnostic'
    CALIBRATION_LABEL = 'calibration', 'Étiquette d\u2019étalonnage'
    STATUS = 'status', 'Lire l\u2019état'
    READ_CONFIG = 'read_config', 'Relire la configuration'
    RESUME = 'resume', 'Reprendre la file'
    CANCEL = 'cancel', 'Vider la file'


class PrinterCommand(models.Model):
    """Operation demandee a une imprimante depuis le bureau, faite par la machine qui la pilote (printers.py) : elle
    la lit a son prochain passage (signalee en direct par /ws/label-prints) et renvoie le resultat (`reply` : etat
    ou configuration relus, `error`). Une operation pas prise en COMMAND_EXPIRY_MINUTES est abandonnee."""
    printer = models.ForeignKey(Printer, on_delete=models.CASCADE, related_name='commands')
    action = models.CharField(max_length=16, choices=PrinterCommandAction.choices)
    created = models.DateTimeField(default=timezone.now)
    by = models.CharField(max_length=64, blank=True, default='')
    done = models.DateTimeField(null=True, blank=True)
    ok = models.BooleanField(default=False)
    reply = models.TextField(blank=True, default='')
    error = models.CharField(max_length=256, blank=True, default='')

    class Meta:
        ordering = ['created']
