# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          lot_sheet.py
#       -\-    _|__
#        |\___/  . \        Created on 05 Oct. 2026 at 08:30
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

"""Fiche d'inventaire papier d'un lot, en PDF A4.

Liste de controle pour verifier sur le terrain qu'un sac est complet, sans reseau ni poste : les types d'items
attendus, regroupes par emplacement, sur deux colonnes avec une case a cocher. La taille du texte diminue pour que la
liste tienne en une page autant que possible ; au-dela, elle continue sur une page « suite ». Un lot global donne une
page par sous-lot (en profondeur d'abord, comme partout ailleurs) ; un lot de regroupement sans item attendu n'a pas
de page a lui. En haut de la premiere page de chaque lot : le QR code de son etiquette publique et un cadre de
40 x 30 mm ou coller son etiquette cle.

La fiche reste dans le lot au cas ou : elle se lit, rien ne s'y coche ni ne se remonte. Mise en page aux couleurs
de la Protection Civile, lisible aussi imprimee en noir et blanc : barre marine et filet orange en tete, bandeaux
d'emplacement teintes, quantites en marine. Les items a date de peremption ont une ligne ambree, un trait a gauche et
un sablier ; les taches a faire a chaque verif (ItemType.tasks) sont listees sous l'item, et un item sans etiquette
(ItemType.physical faux, ex : gobelets) le dit sous son nom. Une legende explique les marques sur la premiere page du
lot. Aucune information ne repose sur la couleur seule.

Le PDF est ecrit a la main (polices standard Helvetica, encodage WinAnsi) pour ne pas ajouter de dependance.
"""

from __future__ import annotations

import unicodedata
import zlib
from typing import TYPE_CHECKING, Any

from django.utils import timezone

from .models import lot_code, name_key
from .qr import qr_matrix
from .serializers import public_url
from .services import lot_requirements

if TYPE_CHECKING:
    from inventory.models import Lots
    from inventory.services import Requirement

PAGE_WIDTH = 595.28   # A4 en points
PAGE_HEIGHT = 841.89
MARGIN = 36
CONTENT_WIDTH = PAGE_WIDTH - 2 * MARGIN
FOOTER_Y = PAGE_HEIGHT - 22
BODY_BOTTOM = FOOTER_Y - 16

COLUMN_GAP = 18
COLUMN_WIDTH = (CONTENT_WIDTH - COLUMN_GAP) / 2

NO_LOCATION = 'Sans emplacement'

# tailles essayees dans l'ordre, jusqu'a ce que la liste tienne en une page : (texte, interligne, bandeau)
SCALES = [(11, 19, 20), (10, 17, 18), (9, 15, 16), (8, 13, 14)]

GREY_TEXT = 0.42
GREY_BAND = 0.88   # bandeaux gris du rapport d'etat (lot_report)
WHITE = 1.0

MM = 72 / 25.4
QR_SIZE = 25 * MM          # QR code de l'etiquette publique, en haut a droite de la premiere page du lot
KEY_WIDTH = 40 * MM        # cadre ou coller l'etiquette cle (40 x 30 mm, comme le modele lot_prive.qr)
KEY_HEIGHT = 30 * MM
CORNER_GAP = 14
CORNER_WIDTH = KEY_WIDTH + CORNER_GAP + QR_SIZE


# ----------------------------------------------------------------------------------------------------------------------
# Largeur du texte (metriques AFM des polices standard, caracteres 32 a 126)

_HELVETICA = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833,
    722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556,
    556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
    260, 334, 584,
]
_HELVETICA_BOLD = [
    278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556,
    556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833,
    722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611,
    556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389,
    280, 389, 584,
]
_SPECIAL_WIDTHS = {'•': 350, '«': 556, '»': 556, '’': 222, '‘': 222, '–': 556, '—': 1000, '…': 1000, '°': 400,
                   '€': 556, 'œ': 944, 'Œ': 1000, '·': 278, '›': 333, ' ': 278}


def _char_width(character: str, bold: bool) -> int:
    table = _HELVETICA_BOLD if bold else _HELVETICA
    code = ord(character)
    if 32 <= code <= 126:
        return table[code - 32]
    if character in _SPECIAL_WIDTHS:
        return _SPECIAL_WIDTHS[character]
    base = unicodedata.normalize('NFKD', character)[:1]  # lettre accentuee : largeur de la lettre de base
    if base and 32 <= ord(base) <= 126:
        return table[ord(base) - 32]
    return 556


def text_width(text: str, size: int | float, bold: bool = False) -> float:
    return sum(_char_width(character, bold) for character in text) * size / 1000


def fit(text: str, width: int | float, size: int | float, bold: bool = False) -> str:
    """Coupe le texte avec « … » pour qu'il tienne dans la largeur."""
    text = ' '.join(str(text).split())
    if text_width(text, size, bold) <= width:
        return text
    while text and text_width(text + '…', size, bold) > width:
        text = text[:-1]
    return text.rstrip() + '…'


def wrap(text: str, width: float, size: int | float, bold: bool = False, max_lines: int = 3) -> list[str]:
    lines = []
    for paragraph in str(text).splitlines():
        line = ''
        for word in paragraph.split():
            candidate = f'{line} {word}' if line else word
            if text_width(candidate, size, bold) <= width or not line:
                line = candidate
            else:
                lines.append(line)
                line = word
        if line:
            lines.append(line)
    if len(lines) > max_lines:
        lines = lines[:max_lines]
        lines[-1] = fit(lines[-1] + ' …', width, size, bold)
    return [fit(line, width, size, bold) for line in lines]


# ----------------------------------------------------------------------------------------------------------------------
# Ecriture du PDF

def _pdf_string(text: str) -> bytes:
    encoded = bytearray()
    for character in str(text):
        try:
            encoded += character.encode('cp1252')
        except UnicodeEncodeError:
            base = unicodedata.normalize('NFKD', character).encode('cp1252', 'ignore')
            encoded += base or b'?'
    return b'(' + bytes(encoded).replace(b'\\', b'\\\\').replace(b'(', b'\\(').replace(b')', b'\\)') + b')'


def _num(value: int | float) -> str:
    return f'{value:.2f}'.rstrip('0').rstrip('.')


# Teinte d'un trace : niveau de gris (0 noir, 1 blanc) ou couleur RVB (0..1)
Shade = float | tuple[float, float, float]


def _shade(shade: Shade, stroke: bool = False) -> bytes:
    """Operateur de couleur de remplissage (g / rg) ou de trait (G / RG)."""
    if isinstance(shade, tuple):
        return b'%s %s %s %s' % (*(_num(value).encode() for value in shade), b'RG' if stroke else b'rg')
    return b'%s %s' % (_num(shade).encode(), b'G' if stroke else b'g')


def rgb(hex_color: str) -> tuple[float, float, float]:
    """« #d11d1d » -> (r, v, b) entre 0 et 1."""
    value = hex_color.lstrip('#')
    return (int(value[0:2], 16) / 255, int(value[2:4], 16) / 255, int(value[4:6], 16) / 255)


# Couleurs de la fiche (identite Protection Civile du web) : le marine s'imprime presque noir et les teintes claires
# en gris clair, la fiche reste lisible sur une imprimante noir et blanc
NAVY = rgb('#14284b')      # barre du haut, titres, bandeaux, cases et quantites
ORANGE = rgb('#f39200')    # orange de marque : seulement le filet sous la barre, comme sur le web
BAND = rgb('#e2e8f2')      # fond des bandeaux d'emplacement
PERISHABLE_FILL = rgb('#fcecc9')  # fond ambre d'un item a date de peremption
PERISHABLE_BAR = rgb('#d4861a')   # trait a gauche d'un item a date de peremption
RULE = rgb('#bcc6d6')      # filets discrets (entre les colonnes, pied de page)
ICON = rgb('#7a4a08')      # sablier des items a date de peremption
OPTIONAL = 0.45            # texte des items facultatifs
NOTE = rgb('#3d5276')      # taches et mentions sous le nom d'un item

BAR_HEIGHT = 20            # barre marine en haut de chaque page
ACCENT_WIDTH = 3           # trait marine a gauche des bandeaux d'emplacement


class Page:
    """Operations de dessin d'une page, en coordonnees « depuis le haut » (y croit vers le bas)."""

    def __init__(self) -> None:
        self.ops: list[bytes] = []

    def text(self, x: int | float, y: int | float, text: str, size: int | float = 10, bold: bool = False,
             grey: Shade = 0.0, align: str = 'left') -> None:
        if align == 'right':
            x -= text_width(text, size, bold)
        elif align == 'center':
            x -= text_width(text, size, bold) / 2
        font = b'/F2' if bold else b'/F1'
        self.ops.append(b'%s BT %s %s Tf %s %s Td %s Tj ET' % (
            _shade(grey), font, _num(size).encode(), _num(x).encode(), _num(PAGE_HEIGHT - y).encode(),
            _pdf_string(text)))

    def rect(self, x: int | float, y: int | float, width: float, height: int | float, fill: Shade | None = None,
             stroke: bool = True, line_width: int | float = 0.6, dash: tuple[float, float] | None = None,
             stroke_shade: Shade = 0.0) -> None:
        """Rectangle de coin superieur gauche (x, y). fill : niveau de gris ou couleur, ou None. dash : (trait,
        espace). stroke_shade : teinte du trait."""
        ops = [b'%s w' % _num(line_width).encode()]
        if dash:
            ops.append(b'[%s %s] 0 d' % (_num(dash[0]).encode(), _num(dash[1]).encode()))
        if fill is not None:
            ops.append(_shade(fill))
        ops.append(b'%s %s %s %s re' % (_num(x).encode(), _num(PAGE_HEIGHT - y - height).encode(),
                                        _num(width).encode(), _num(height).encode()))
        ops.append(b'B' if fill is not None and stroke else b'f' if fill is not None else b'S')
        if dash:
            ops.append(b'[] 0 d')
        self.ops.append(_shade(stroke_shade, stroke=True) + b' ' + b' '.join(ops))

    def polygon(self, points: list[tuple[float, float]], fill: Shade) -> None:
        """Polygone plein (coordonnees depuis le haut)."""
        path = [b'%s %s %s' % (_num(x).encode(), _num(PAGE_HEIGHT - y).encode(), b'l' if index else b'm')
                for index, (x, y) in enumerate(points)]
        self.ops.append(_shade(fill) + b' ' + b' '.join(path) + b' h f')

    def hourglass(self, x: float, y: float, height: float, shade: Shade = ICON) -> None:
        """Petit sablier (item a date de peremption), coin superieur gauche (x, y)."""
        width = height * 0.7
        bar = height * 0.12
        self.rect(x, y, width, bar, fill=shade, stroke=False)
        self.rect(x, y + height - bar, width, bar, fill=shade, stroke=False)
        middle = y + height / 2
        inset = width * 0.12
        self.polygon([(x + inset, y + bar), (x + width - inset, y + bar), (x + width / 2, middle)], shade)
        self.polygon([(x + width / 2, middle), (x + width - inset, y + height - bar), (x + inset, y + height - bar)],
                     shade)

    def qr(self, x: float, y: int | float, size: float, text: str) -> None:
        """QR code de text, carre de cote size depuis (x, y), modules noirs fusionnes par ligne."""
        modules = qr_matrix(text)
        unit = size / len(modules)
        ops = [b'0 g']
        for row, line in enumerate(modules):
            column = 0
            while column < len(line):
                if not line[column]:
                    column += 1
                    continue
                start = column
                while column < len(line) and line[column]:
                    column += 1
                values = (x + start * unit, PAGE_HEIGHT - y - (row + 1) * unit, (column - start) * unit, unit)
                ops.append(b'%s %s %s %s re' % tuple(_num(value).encode() for value in values))
        ops.append(b'f')
        self.ops.append(b' '.join(ops))

    def line(self, x1: int | float, y1: int | float, x2: float, y2: int | float, line_width: float = 0.6,
             grey: Shade = 0.0) -> None:
        self.ops.append(b'%s %s w %s %s m %s %s l S' % (
            _shade(grey, stroke=True), _num(line_width).encode(), _num(x1).encode(), _num(PAGE_HEIGHT - y1).encode(),
            _num(x2).encode(), _num(PAGE_HEIGHT - y2).encode()))

    def stream(self) -> bytes:
        return zlib.compress(b'\n'.join(self.ops))


def build_pdf(pages: list[Page], title: str = '') -> bytes:
    objects: list[bytes | None] = []  # contenu des objets 1..n

    def add(content: bytes | None) -> int:
        objects.append(content)
        return len(objects)

    catalog = add(None)
    pages_id = add(None)
    font = add(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
    font_bold = add(b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
    kids = []
    for page in pages:
        data = page.stream()
        content = add(b'<< /Length %d /Filter /FlateDecode >>\nstream\n%s\nendstream' % (len(data), data))
        kids.append(add(b'<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %s %s] /Contents %d 0 R '
                        b'/Resources << /Font << /F1 %d 0 R /F2 %d 0 R >> >> >>' % (
                            pages_id, _num(PAGE_WIDTH).encode(), _num(PAGE_HEIGHT).encode(), content, font,
                            font_bold)))
    objects[catalog - 1] = b'<< /Type /Catalog /Pages %d 0 R >>' % pages_id
    objects[pages_id - 1] = b'<< /Type /Pages /Kids [%s] /Count %d >>' % (
        b' '.join(b'%d 0 R' % kid for kid in kids), len(kids))
    info = add(b'<< /Title %s /Producer (QRProtec) >>' % _pdf_string(title))

    out = bytearray(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
    offsets = []
    for number, content in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b'%d 0 obj\n%s\nendobj\n' % (number, content)
    xref = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1)
    for offset in offsets:
        out += b'%010d 00000 n \n' % offset
    out += b'trailer\n<< /Size %d /Root %d 0 R /Info %d 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (
        len(objects) + 1, catalog, info, xref)
    return bytes(out)


# ----------------------------------------------------------------------------------------------------------------------
# Contenu de la fiche

def requirement_groups(lot: Lots) -> list[tuple[str, list[Requirement]]]:
    """[(emplacement, [exigences])] dans l'ordre des emplacements du lot (les siens, sinon ceux de son type), « sans
    emplacement » en dernier, et les types d'items par nom dans chaque emplacement."""
    groups: dict[str, list[Requirement]] = {}
    labels: dict[str, str] = {}
    for requirement in lot_requirements(lot):
        key = name_key(requirement.location)
        labels.setdefault(key, ' '.join(requirement.location.split()))
        groups.setdefault(key, []).append(requirement)
    return [(labels[key] or NO_LOCATION, rows) for key, rows in groups.items()]


# Entree de la liste : (« location », emplacement, hauteur) ou (« item », (exigence, lignes du nom, lignes sous le
# nom : taches, « sans etiquette »), hauteur)
ItemLine = tuple['Requirement', list[str], list[str]]
Entry = tuple[str, str | ItemLine, int]
Scale = tuple[int, int, int]


class SheetWriter:
    def __init__(self, root: Lots) -> None:
        self.root = root
        self.lots = root.descendants()
        self.edited = timezone.localtime()
        self.pages: list[tuple[Page, Lots]] = []        # [(page, lot)]
        self._groups: dict[str, list[tuple[str, list[Requirement]]]] = {}

    def groups(self, lot: Lots) -> list[tuple[str, list[Requirement]]]:
        if lot.id not in self._groups:
            self._groups[lot.id] = requirement_groups(lot)
        return self._groups[lot.id]

    # -- en-tete ------------------------------------------------------------------------------------------------------

    def header(self, lot: Lots, continued: bool, page: Page | None = None) -> int | float:
        """Dessine l'en-tete (si page) et renvoie la hauteur occupee depuis le haut de la page."""
        def text(*args: Any, **kwargs: Any) -> None:
            if page is not None:
                page.text(*args, **kwargs)

        y: float = MARGIN
        # barre marine et filet orange, comme les barres du web
        edited = 'Éditée le ' + self.edited.strftime('%d/%m/%Y')
        if page is not None:
            page.rect(MARGIN, y, CONTENT_WIDTH, BAR_HEIGHT, fill=NAVY, stroke=False)
            page.rect(MARGIN, y + BAR_HEIGHT, CONTENT_WIDTH, 2.5, fill=ORANGE, stroke=False)
        text(MARGIN + 8, y + 13.5, "FICHE D'INVENTAIRE", size=9.5, bold=True, grey=WHITE)
        text(PAGE_WIDTH - MARGIN - 8, y + 13.5, edited, size=8.5, grey=WHITE, align='right')
        y += BAR_HEIGHT + 2.5 + 10
        # premiere page du lot : QR code de l'etiquette publique dans le coin, cadre de l'etiquette cle a cote
        corner = not continued
        top = y
        width = CONTENT_WIDTH - (CORNER_WIDTH + 12 if corner else 0)
        if corner and page is not None:
            self.corner(page, lot, top)
        # items sans etiquette sur la fiche (un attendu en unites, ex : 200 mL de serum phy, n'est pas un nombre d'items ;
        # un type parent sans unite, ex : 4 bandes, si)
        groups = self.groups(lot)
        count = sum(requirement.quantity for _, rows in groups for requirement in rows if not requirement.unit)
        title = lot.name + (' (suite)' if continued else '')
        y += 17
        text(MARGIN, y, fit(title, width, 20, True), size=20, bold=True, grey=NAVY)
        y += 15
        ancestors = lot.ancestors()
        details = [lot.lot_type.name, lot.id, f'{count} item' + ('s' if count > 1 else '')]
        if len(groups) > 1:
            details.append(f'{len(groups)} emplacements')
        if ancestors:
            details.insert(0, 'dans ' + ' › '.join(parent.name for parent in reversed(ancestors)))
        text(MARGIN, y, fit(' · '.join(details), width, 9.5), size=9.5, grey=GREY_TEXT)
        y += 13
        children = [sub for sub in self.lots if sub.parent_id == lot.id]
        if children and not continued:
            names = ', '.join(sub.name for sub in children)
            text(MARGIN, y, fit('Sous-lots (une page chacun) : ' + names, width, 9.5), size=9.5)
            y += 13
        if corner:
            y = self.legend(page, lot, y + 4, width)
            y = max(y, top + KEY_HEIGHT)
        return y + 12

    def legend(self, page: Page | None, lot: Lots, y: float, width: float) -> float:
        """Legende des marques de la liste, sous le titre ; renvoie le bas de la legende."""
        rows = [row for _, rows in self.groups(lot) for row in rows]
        marks = []
        if any(row.item_type.perissable for row in rows):
            marks.append(('perishable', 'Date de péremption à vérifier'))
        if any(row.item_type.tasks for row in rows):
            marks.append(('task', 'Tâche à faire à chaque vérif'))
        size, icon, gap = 8, 8.0, 16
        x, baseline = MARGIN, y + 8
        for kind, label in marks:
            needed = icon + 5 + text_width(label, size)
            if x > MARGIN and x + needed > MARGIN + width:
                x, baseline = MARGIN, baseline + 13
            if page is not None:
                top = baseline - icon * 0.85
                if kind == 'perishable':
                    page.rect(x - 1, top - 1.5, icon + 2, icon + 3, fill=PERISHABLE_FILL, stroke=False)
                    page.rect(x - 1, top - 1.5, 1.5, icon + 3, fill=PERISHABLE_BAR, stroke=False)
                    page.hourglass(x + 2, top, icon)
                else:
                    page.text(x + 1, baseline, '•', size=size + 2, bold=True, grey=NOTE)
                page.text(x + icon + 5, baseline, label, size=size, grey=GREY_TEXT)
            x += needed + gap
        return baseline + 4

    @staticmethod
    def corner(page: Page, lot: Lots, top: float) -> None:
        right = PAGE_WIDTH - MARGIN
        page.qr(right - QR_SIZE, top, QR_SIZE, public_url('verif', lot=lot_code(lot.id)))
        page.text(right - QR_SIZE / 2, top + QR_SIZE + 9, 'Étiquette publique', size=7, grey=GREY_TEXT,
                  align='center')
        x = right - CORNER_WIDTH
        page.rect(x, top, KEY_WIDTH, KEY_HEIGHT, line_width=0.6, dash=(3, 2), stroke_shade=NAVY)
        page.text(x + KEY_WIDTH / 2, top + KEY_HEIGHT / 2 - 2, 'Étiquette clé', size=8, bold=True, grey=NAVY,
                  align='center')
        page.text(x + KEY_WIDTH / 2, top + KEY_HEIGHT / 2 + 9, '40 × 30 mm', size=7, grey=GREY_TEXT, align='center')

    # -- liste ----------------------------------------------------------------------------------------------------

    @staticmethod
    def entries(groups: list[tuple[str, list[Requirement]]], scale: Scale) -> list[Entry]:
        """Bandeau d'emplacement puis ses items, le nom sur deux lignes au plus, suivi de ses taches."""
        size, line_height, band = scale
        result: list[Entry] = []
        for location, rows in groups:
            result.append(('location', location, band + 3))
            for requirement in rows:
                name = requirement.item_type.name + (' (facultatif)' if requirement.optional else '')
                if requirement.unit:
                    # type a unites : « 200 × Sérum phy (mL, sachets ou flacons) »
                    name += f" ({requirement.unit}, {' ou '.join(sorted(requirement.names.values()))})" \
                        if requirement.names else f' ({requirement.unit})'
                elif requirement.is_group and requirement.names:
                    # type parent sans unite : « 4 × Bandes (Bandes L ou Bandes S) »
                    name += f" ({' ou '.join(sorted(requirement.names.values()))})"
                elif requirement.item_type.group_id and any(
                        row.item_type_id == requirement.item_type.group_id for _, other in groups for row in other):
                    name = 'dont ' + name  # minimum d'un sous-type compris dans son type a unites
                lines = wrap(name, name_width(size), size, max_lines=2)
                notes = item_notes(requirement, size)
                result.append(('item', (requirement, lines, notes),
                               line_height + (len(lines) - 1) * (size + 1) + (len(notes) * (note_size(size) + 2) + 2 if notes else 0)))
        return result

    def layout(self, lot: Lots, entries: list[Entry], scale: Scale, bottom: int | float = BODY_BOTTOM
              ) -> list[list[tuple[int, float, Entry]]]:
        """Place les entrees colonne par colonne : [[(colonne, y, entree)] par page]. Un emplacement ne commence pas
        en bas de colonne sans son premier item ; coupe, il est repete en tete de la colonne suivante (« suite »)."""
        band = scale[2] + 3
        pages: list[list[tuple[int, float, Entry]]] = []
        top = self.header(lot, False)
        column, y = 0, top
        location: str | None = None
        pages.append([])

        def next_column() -> None:
            nonlocal column, y, top
            column += 1
            if column == 2:
                top = self.header(lot, True)
                pages.append([])
                column = 0
            y = top

        for index, entry in enumerate(entries):
            kind, content, height = entry
            if kind == 'location':
                assert isinstance(content, str)
                location = content
                following = entries[index + 1][2] if index + 1 < len(entries) else 0
                if y + height + following > bottom and y > top:
                    next_column()
            else:
                if y + height > bottom and y > top:
                    next_column()
                    if location is not None:
                        pages[-1].append((column, y, ('location', location + ' (suite)', band)))
                        y += band
            pages[-1].append((column, y, entry))
            y += height
        return pages

    def lot_pages(self, lot: Lots) -> None:
        groups = self.groups(lot)
        for scale in SCALES:
            entries = self.entries(groups, scale)
            layouts = self.layout(lot, entries, scale)
            if len(layouts) == 1:
                break
        if len(layouts) == 1:
            # colonnes equilibrees : la plus petite hauteur de colonne qui garde la liste sur une page, sans colonne
            # faite d'un bandeau seul ni emplacement coupe pour un item isole ; une liste courte reste sur une colonne
            top = self.header(lot, False)
            for bottom in range(int(top) + 1, int(BODY_BOTTOM)):
                placed = self.layout(lot, entries, scale, bottom)
                if len(placed) == 1 and self.balanced(placed[0], bottom):
                    layouts = placed
                    break
        for number, placed_page in enumerate(layouts):
            page = Page()
            self.pages.append((page, lot))
            top = self.header(lot, number > 0, page)
            if any(column == 1 for column, _, _ in placed_page):  # filet entre les deux colonnes, sous les lignes
                x = MARGIN + COLUMN_WIDTH + COLUMN_GAP / 2
                bottom_y = max(y + height for _, y, (_, _, height) in placed_page)
                page.line(x, top, x, bottom_y, line_width=0.45, grey=RULE)
            for column, y, entry in placed_page:
                self.draw(page, MARGIN + column * (COLUMN_WIDTH + COLUMN_GAP), y, entry, scale)
            if not placed_page:
                page.text(MARGIN, top + 12, 'Aucun item attendu dans ce lot.', size=11, bold=True, grey=NAVY)

    @staticmethod
    def balanced(placed: list[tuple[int, float, Entry]], bottom: int) -> bool:
        """Repartition acceptable : tout tient au-dessus de bottom, chaque colonne a au moins un item, et un emplacement
        coupe garde au moins deux items de chaque cote."""
        if any(y + height > bottom for _, y, (_, _, height) in placed):
            return False
        counts: dict[tuple[int, str | None], int] = {}  # (colonne, emplacement) -> nombre d'items
        location: str | None = None
        for column, _, (kind, content, _) in placed:
            if kind == 'location':
                assert isinstance(content, str)
                location = content.removesuffix(' (suite)')
                counts.setdefault((column, location), 0)
            else:
                counts[column, location] = counts.get((column, location), 0) + 1
        for column in {column for column, _ in counts}:
            if not any(counts[key] for key in counts if key[0] == column):
                return False
        locations = [location for _, location in counts]
        return all(count >= 2 for (_, location), count in counts.items() if locations.count(location) > 1)

    @staticmethod
    def draw(page: Page, x: float, y: float, entry: Entry, scale: Scale) -> None:
        size, line_height, _ = scale
        kind, content, height = entry
        if kind == 'location':
            assert isinstance(content, str)
            band = height - 3
            page.rect(x, y, COLUMN_WIDTH, band, fill=BAND, stroke=False)
            page.rect(x, y, ACCENT_WIDTH, band, fill=NAVY, stroke=False)
            page.text(x + ACCENT_WIDTH + 6, y + band / 2 + size * 0.36,
                      fit(content, COLUMN_WIDTH - ACCENT_WIDTH - 12, size, True), size=size, bold=True, grey=NAVY)
            return
        assert isinstance(content, tuple)
        requirement, lines, notes = content
        perishable = requirement.item_type.perissable
        if perishable:  # a date de peremption : ligne ambree, trait a gauche et sablier a la place de la case
            page.rect(x, y + 1, COLUMN_WIDTH, height - 2, fill=PERISHABLE_FILL, stroke=False)
            page.rect(x, y + 1, ACCENT_WIDTH, height - 2, fill=PERISHABLE_BAR, stroke=False)
        baseline = y + (line_height + size * 0.72) / 2
        if perishable:
            icon = size * 0.9
            page.hourglass(x + ACCENT_WIDTH + 3, baseline - icon * 0.85, icon)
        optional = requirement.optional
        quantity_right = x + lead_width(size) - text_width(' ×', size) - 6
        page.text(quantity_right, baseline, f'{requirement.quantity}', size=size, bold=True,
                  grey=OPTIONAL if optional else NAVY, align='right')
        page.text(quantity_right + 2, baseline, '×', size=size * 0.8, grey=GREY_TEXT)
        name_x = x + lead_width(size)
        for line in lines:
            page.text(name_x, baseline, line, size=size, grey=OPTIONAL if optional else 0.0)
            baseline += size + 1
        small = note_size(size)
        baseline += small + 3 - (size + 1)
        for note in notes:
            if note.startswith(('• ', '  ')):  # tache : puce marine (sauf la suite d'une tache), texte en retrait
                if note.startswith('•'):
                    page.text(name_x + 1, baseline, '•', size=small, bold=True, grey=NOTE)
                page.text(name_x + 1 + NOTE_INDENT, baseline, note[2:], size=small, grey=NOTE)
            else:
                page.text(name_x, baseline, note, size=small, grey=NOTE)
            baseline += small + 2
        if not perishable:  # filet discret sous l'item
            page.line(name_x, y + height, x + COLUMN_WIDTH, y + height, line_width=0.3, grey=RULE)

    def write(self) -> bytes:
        for lot in self.lots:
            # un lot de regroupement (sans item attendu) n'a pas de page, sauf s'il est seul
            if self.groups(lot) or self.lots == [lot]:
                self.lot_pages(lot)
        if not self.pages:  # aucun lot n'attend d'item
            self.lot_pages(self.root)
        total = len(self.pages)
        for number, (page, lot) in enumerate(self.pages, start=1):
            page.line(MARGIN, FOOTER_Y - 10, PAGE_WIDTH - MARGIN, FOOTER_Y - 10, line_width=0.5, grey=RULE)
            where = f'{self.root.name} › {lot.name}' if lot is not self.root else lot.name
            page.text(MARGIN, FOOTER_Y, 'QRProtec', size=8, bold=True, grey=NAVY)
            page.text(MARGIN + text_width('QRProtec ', 8, True), FOOTER_Y,
                      fit(f'· {where} ({lot.id}) · version {lot.version}', CONTENT_WIDTH - 120, 8), size=8,
                      grey=GREY_TEXT)
            page.text(PAGE_WIDTH - MARGIN, FOOTER_Y, f'page {number}/{total}', size=8, grey=GREY_TEXT, align='right')
        return build_pdf([page for page, _ in self.pages], title=f"Fiche d'inventaire - {self.root.name}")


NOTE_INDENT = 7  # retrait du texte d'une tache apres sa puce


def lead_width(size: int) -> float:
    """Debut du nom d'un item dans sa colonne : place du sablier, puis la quantite et « × »."""
    return ACCENT_WIDTH + 3 + size * 0.9 * 0.7 + 6 + text_width('000', size, True) + text_width(' ×', size) + 6


def name_width(size: int) -> float:
    """Largeur du nom d'un item : la colonne moins le sablier et la quantite."""
    return COLUMN_WIDTH - lead_width(size) - 4


def note_size(size: int) -> float:
    """Taille du texte sous le nom d'un item (taches, « sans etiquette »)."""
    return size - 2


def item_notes(requirement: Requirement, size: int) -> list[str]:
    """Lignes sous le nom d'un item : « Sans étiquette » pour un item a compter a la main (gobelets), puis ses taches
    a faire a chaque verif, une puce chacune (une tache longue continue sur la ligne suivante, sans puce)."""
    small = note_size(size)
    width = name_width(size)
    notes: list[str] = []
    if not requirement.item_type.physical:
        notes.append(fit('Sans étiquette : à vérifier à la main', width, small))
    for task in requirement.item_type.tasks or []:
        lines = wrap(str(task), width - 1 - NOTE_INDENT, small, max_lines=2)
        if lines:
            notes += ['• ' + lines[0]] + ['  ' + line for line in lines[1:]]
    return notes


def lot_sheet_pdf(lot: Lots) -> bytes:
    """PDF de la fiche du lot et de ses sous-lots actifs (une page par lot qui contient des items, plus si besoin)."""
    return SheetWriter(lot).write()
