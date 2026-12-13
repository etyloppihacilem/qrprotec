#!/usr/bin/env python3
"""Police des emojis du front web : ceux d'Android (Noto Color Emoji) sur iPhone, iPad et Mac.

Les emojis de l'appli (boutons, titres, fiches) ont l'allure d'Android partout. La police complete pese ~10 Mo : elle
est reduite a la construction aux seuls emojis ecrits dans le code du front et du back (database/inventory : .js,
.html, .css, .py), relus a chaque construction. Un nouvel emoji dans le code est donc pris d'office au paquet suivant,
sans liste a tenir a jour.

Safari ne lit aucun des deux formats de Noto : la version vectorielle (COLRv1, celle de Fedora) est redessinee en
SVG puis en images PNG (rsvg-convert), la version en images PNG (CBDT/CBLC, celle d'Ubuntu) recopiee telle quelle ;
les images vont en table sbix (format d'Apple, celui de ses propres emojis), lue par Safari, iOS et macOS. Pas de
table « SVG  » : iOS l'accepte mais n'en dessine pas toujours les glyphes, et tout le texte autour disparait.
Le front ne charge la police que sur les appareils Apple (viewport.js), Android ayant deja ces emojis.

Sortie, dans database/inventory/web/ :
  emoji.ttf  la police reduite (quelques centaines de Ko)
  emoji.css  son @font-face (unicode-range : seuls ces caracteres la prennent) et la pile de polices du front

Sans police source (paquet google-noto-color-emoji-fonts de Fedora, ou --source), rien n'est ecrit : le front garde
les emojis du systeme (web_views.py ne sert emoji.css et emoji.ttf que s'ils existent).

    python3 packaging/emoji-font.py                       # police de Fedora (ou d'Ubuntu/Debian)
    python3 packaging/emoji-font.py --source Noto.ttf     # autre fichier
    python3 packaging/emoji-font.py --check               # liste des emojis retenus, sans rien ecrire
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from collections.abc import Iterable

    from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
SCANNED = ROOT / 'database' / 'inventory'
SKIPPED_DIRS = {'vendor', 'tests', 'migrations', '__pycache__'}
SUFFIXES = {'.js', '.html', '.css', '.py'}
WEB_DIR = SCANNED / 'web'
FAMILY = 'QRProtec Emoji'
SBIX_PPEM = 109  # taille des images de Noto Color Emoji (CBDT) : 136 x 128 pixels

# Ou les distributions installent Noto Color Emoji (format CBDT, celui d'Android)
SOURCES = (
    '/usr/share/fonts/google-noto-color-emoji-fonts/Noto-COLRv1.ttf',  # Fedora (vectorielle, COLRv1)
    '/usr/share/fonts/google-noto-color-emoji-fonts/NotoColorEmoji.ttf',  # Fedora plus ancien
    '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf',  # Ubuntu, Debian
    '/usr/share/fonts/noto/NotoColorEmoji.ttf',  # Arch
)

VS16 = 0xFE0F  # selecteur « en emoji »
ZWJ = 0x200D  # sequences (👩‍🚒...)

# Caracteres du plan de base affiches en emoji par defaut (Emoji_Presentation=Yes, emoji-data.txt d'Unicode). Les
# autres (✔, ✓, ↘, ▶...) servent de symboles dans le texte : ils restent ceux de la police du texte, sauf suivis de
# U+FE0F dans le code (⚠️). Au-dela de U+1F000, tout pictogramme est un emoji.
BMP_EMOJI_PRESENTATION = (
    (0x231A, 0x231B), (0x23E9, 0x23EC), (0x23F0, 0x23F0), (0x23F3, 0x23F3), (0x25FD, 0x25FE), (0x2614, 0x2615),
    (0x2648, 0x2653), (0x267F, 0x267F), (0x2693, 0x2693), (0x26A1, 0x26A1), (0x26AA, 0x26AB), (0x26BD, 0x26BE),
    (0x26C4, 0x26C5), (0x26CE, 0x26CE), (0x26D4, 0x26D4), (0x26EA, 0x26EA), (0x26F2, 0x26F3), (0x26F5, 0x26F5),
    (0x26FA, 0x26FA), (0x26FD, 0x26FD), (0x2705, 0x2705), (0x270A, 0x270B), (0x2728, 0x2728), (0x274C, 0x274C),
    (0x274E, 0x274E), (0x2753, 0x2755), (0x2757, 0x2757), (0x2795, 0x2797), (0x27B0, 0x27B0), (0x27BF, 0x27BF),
    (0x2B1B, 0x2B1C), (0x2B50, 0x2B50), (0x2B55, 0x2B55),
)


def default_emoji(code: int) -> bool:
    if code >= 0x1F000:
        return True
    return any(low <= code <= high for low, high in BMP_EMOJI_PRESENTATION)


def source_files() -> Iterable[Path]:
    for path in sorted(SCANNED.rglob('*')):
        if path.suffix in SUFFIXES and path.is_file() and not SKIPPED_DIRS & set(path.relative_to(SCANNED).parts):
            yield path


def used_emojis(mapped: set[int]) -> set[int]:
    """Caracteres a dessiner en emoji : ceux de la police que le code ecrit en emoji (par defaut, ou suivis de
    U+FE0F), plus les caracteres qui les composent en sequence (ZWJ, FE0F, teintes de peau, drapeaux)."""
    codes: set[int] = set()
    for path in source_files():
        text = path.read_text(encoding='utf-8', errors='ignore')
        for index, char in enumerate(text):
            code = ord(char)
            if code < 0x2000 or code not in mapped or code in (VS16, ZWJ):
                continue
            following = ord(text[index + 1]) if index + 1 < len(text) else 0
            if default_emoji(code) or following == VS16:
                codes.add(code)
                # liaisons d'une sequence (les emojis qu'elle relie sont vus a leur tour par la boucle)
                if following in (VS16, ZWJ) or 0x1F3FB <= following <= 0x1F3FF:
                    codes.add(following)
    return {code for code in codes if code in mapped}


def find_source(given: str | None) -> Path | None:
    if given:
        return Path(given)
    found = next((Path(path) for path in SOURCES if Path(path).is_file()), None)
    # autre emplacement ou autre nom : la premiere police Noto d'emojis en couleur du systeme
    fonts = Path('/usr/share/fonts')
    candidates = sorted([*fonts.rglob('Noto-COLRv1*.ttf'), *fonts.rglob('NotoColorEmoji*.ttf')])
    return found or next(iter(candidates), None)


def empty_outlines(font: TTFont) -> None:
    """Glyphes sans contours en glyf : la police n'est lue que pour ses images (sbix)."""
    from fontTools.ttLib import newTable
    from fontTools.ttLib.tables._g_l_y_f import Glyph

    glyf = newTable('glyf')
    glyf.glyphs = {}
    glyf.glyphOrder = font.getGlyphOrder()
    for name in glyf.glyphOrder:
        glyph = Glyph()
        glyph.numberOfContours = 0
        glyf.glyphs[name] = glyph
    font['glyf'] = glyf
    font['loca'] = newTable('loca')
    maxp = font['maxp']
    maxp.tableVersion = 0x00010000
    for field in ('maxZones', 'maxTwilightPoints', 'maxStorage', 'maxFunctionDefs', 'maxInstructionDefs',
                  'maxStackElements', 'maxSizeOfInstructions', 'maxComponentElements', 'maxPoints', 'maxContours',
                  'maxCompositePoints', 'maxCompositeContours', 'maxComponentDepth'):
        setattr(maxp, field, 1 if field == 'maxZones' else 0)
    font['head'].indexToLocFormat = 0
    font['head'].glyphDataFormat = 0
    for tag in ('vhea', 'vmtx', 'gasp', 'fpgm', 'prep', 'cvt '):
        if tag in font:
            del font[tag]


# Modes de PaintComposite rendus par mix-blend-mode ; les autres (SRC_IN...) sont dessines par-dessus (SRC_OVER)
BLEND_MODES = {
    'SCREEN': 'screen', 'OVERLAY': 'overlay', 'DARKEN': 'darken', 'LIGHTEN': 'lighten', 'COLOR_DODGE': 'color-dodge',
    'COLOR_BURN': 'color-burn', 'HARD_LIGHT': 'hard-light', 'SOFT_LIGHT': 'soft-light', 'DIFFERENCE': 'difference',
    'EXCLUSION': 'exclusion', 'MULTIPLY': 'multiply', 'HSL_HUE': 'hue', 'HSL_SATURATION': 'saturation',
    'HSL_COLOR': 'color', 'HSL_LUMINOSITY': 'luminosity',
}
EXTEND = {0: 'pad', 1: 'repeat', 2: 'reflect'}
Matrix = tuple[float, float, float, float, float, float]
IDENTITY: Matrix = (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)


def multiply(first: Matrix, second: Matrix) -> Matrix:
    """first puis second applique dans le repere de first (comme deux transform SVG imbriques)."""
    a, b, c, d, e, f = first
    a2, b2, c2, d2, e2, f2 = second
    return (a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f)


def number(value: float) -> str:
    return format(round(value, 3), 'g')


class ColrToSvg:
    """Emojis COLRv1 (Noto-COLRv1, celle de Fedora) redessines en documents SVG (rendus ensuite en PNG) :
    chaque peinture (calques, aplats, degrades, transformations, melanges) devient l'element SVG equivalent, en
    unites de la police, l'axe vertical retourne (SVG vers le bas)."""

    def __init__(self, font: TTFont) -> None:
        from fontTools.pens.svgPathPen import SVGPathPen

        self.font = font
        self.colr = font['COLR'].table
        self.palette = font['CPAL'].palettes[0]
        self.glyphs = font.getGlyphSet()
        self.pen_class = SVGPathPen
        self.paths: dict[str, str] = {}
        self.defs: list[str] = []
        self.ids = 0

    def path(self, name: str) -> str:
        if name not in self.paths:
            pen = self.pen_class(self.glyphs)
            self.glyphs[name].draw(pen)
            self.paths[name] = pen.getCommands()
        return self.paths[name]

    def new_id(self, prefix: str) -> str:
        self.ids += 1
        return f'{prefix}{self.ids}'

    def color(self, index: int, alpha: float) -> tuple[str, float]:
        if index == 0xFFFF:
            return 'currentColor', alpha
        color = self.palette[index]
        return f'#{color.red:02x}{color.green:02x}{color.blue:02x}', alpha * color.alpha / 255

    def gradient(self, paint: Any, matrix: Matrix) -> str:
        """Degrade lineaire ou radial en <defs>, transforme par les PaintTransform traverses ; renvoie url(#id)."""
        line = paint.ColorLine
        stops = []
        for stop in line.ColorStop:
            color, alpha = self.color(stop.PaletteIndex, stop.Alpha)
            opacity = '' if alpha >= 1 else f' stop-opacity="{number(alpha)}"'
            stops.append(f'<stop offset="{number(stop.StopOffset)}" stop-color="{color}"{opacity}/>')
        ident = self.new_id('g')
        common = (f'id="{ident}" gradientUnits="userSpaceOnUse" spreadMethod="{EXTEND.get(line.Extend, "pad")}"'
                  + ('' if matrix == IDENTITY else f' gradientTransform="matrix({" ".join(map(number, matrix))})"'))
        if paint.Format in (4, 5):  # lineaire : p0 -> p1, dont la direction est tournee par p2
            x0, y0, x1, y1, x2, y2 = paint.x0, paint.y0, paint.x1, paint.y1, paint.x2, paint.y2
            wx, wy = x2 - x0, y2 - y0
            vx, vy = x1 - x0, y1 - y0
            dot = wx * wx + wy * wy
            k = (vx * wx + vy * wy) / dot if dot else 0.0
            x3, y3 = x0 + vx - k * wx, y0 + vy - k * wy
            self.defs.append(f'<linearGradient {common} x1="{number(x0)}" y1="{number(y0)}" x2="{number(x3)}" '
                             f'y2="{number(y3)}">{"".join(stops)}</linearGradient>')
        else:  # radial : cercle de depart (c0, r0) -> cercle d'arrivee (c1, r1)
            self.defs.append(f'<radialGradient {common} fx="{number(paint.x0)}" fy="{number(paint.y0)}" '
                             f'fr="{number(paint.r0)}" cx="{number(paint.x1)}" cy="{number(paint.y1)}" '
                             f'r="{number(paint.r1)}">{"".join(stops)}</radialGradient>')
        return f'url(#{ident})'

    def fill(self, paint: Any, matrix: Matrix = IDENTITY) -> str | None:
        """Remplissage direct d'un contour (aplat, degrade sous des transformations) ; None si la peinture est plus
        complexe (calques, melanges) et doit etre decoupee par le contour."""
        if paint.Format in (2, 3):
            color, alpha = self.color(paint.PaletteIndex, paint.Alpha)
            return f'fill="{color}"' + ('' if alpha >= 1 else f' fill-opacity="{number(alpha)}"')
        if paint.Format in (4, 5, 6, 7):
            return f'fill="{self.gradient(paint, matrix)}"'
        transform = self.matrix(paint)
        if transform is not None:
            return self.fill(paint.Paint, multiply(matrix, transform))
        return None

    def matrix(self, paint: Any) -> Matrix | None:
        """Matrice d'une peinture de transformation (PaintTransform, Translate, Scale, Rotate, Skew), sinon None."""
        import math

        fmt = paint.Format
        if fmt in (12, 13):
            t = paint.Transform
            return (t.xx, t.yx, t.xy, t.yy, t.dx, t.dy)
        if fmt in (14, 15):
            return (1.0, 0.0, 0.0, 1.0, paint.dx, paint.dy)
        center = (getattr(paint, 'centerX', 0.0), getattr(paint, 'centerY', 0.0))
        if 16 <= fmt <= 23:
            sx = getattr(paint, 'scaleX', getattr(paint, 'scale', 1.0))
            sy = getattr(paint, 'scaleY', getattr(paint, 'scale', 1.0))
            core: Matrix = (sx, 0.0, 0.0, sy, 0.0, 0.0)
        elif 24 <= fmt <= 27:
            angle = paint.angle * math.pi
            core = (math.cos(angle), math.sin(angle), -math.sin(angle), math.cos(angle), 0.0, 0.0)
        elif 28 <= fmt <= 31:
            core = (1.0, math.tan(paint.yAngle * math.pi), -math.tan(paint.xAngle * math.pi), 1.0, 0.0, 0.0)
        else:
            return None
        to_center: Matrix = (1.0, 0.0, 0.0, 1.0, center[0], center[1])
        back: Matrix = (1.0, 0.0, 0.0, 1.0, -center[0], -center[1])
        return multiply(multiply(to_center, core), back)

    def shapes(self, paint: Any) -> list[str] | None:
        """Contours d'une peinture faite seulement de contours opaques (PaintGlyph, ou calques de PaintGlyph), pour
        s'en servir de forme ; None sinon."""
        if paint.Format == 10:
            inner = paint.Paint
            opaque = inner.Format != 2 or inner.Alpha >= 1
            return [paint.Glyph] if opaque and inner.Format in (2, 4, 6) else None
        if paint.Format == 1:
            names: list[str] = []
            for layer in self.colr.LayerList.Paint[paint.FirstLayerIndex:paint.FirstLayerIndex + paint.NumLayers]:
                found = self.shapes(layer)
                if found is None:
                    return None
                names += found
            return names
        return None

    def masked(self, paint: Any) -> str | None:
        """SRC_IN / DEST_IN (Noto : ombres et reflets limites a une forme) : la peinture remplit l'union des
        contours de l'autre, en un seul chemin (pas de double opacite aux recouvrements). Sinon : masque SVG."""
        mode = paint.CompositeMode.name
        if mode not in ('SRC_IN', 'DEST_IN'):
            return None
        filler, shape = (paint.SourcePaint, paint.BackdropPaint) if mode == 'SRC_IN' else (paint.BackdropPaint, paint.SourcePaint)
        if shape.Format == 2:  # forme = toute la zone, d'une opacite : la peinture a cette opacite
            alpha = self.color(shape.PaletteIndex, shape.Alpha)[1]
            return f'<g opacity="{number(alpha)}">{self.render(filler)}</g>'
        names = self.shapes(shape)
        fill = self.fill(filler)
        if names is not None:
            union = "".join(self.path(name) for name in names)
            if fill is not None:
                return f'<path d="{union}" {fill}/>'
            clip = self.new_id('c')
            self.defs.append(f'<clipPath id="{clip}"><path d="{union}"/></clipPath>')
            return f'<g clip-path="url(#{clip})">{self.render(filler)}</g>'
        mask = self.new_id('m')
        self.defs.append(f'<mask id="{mask}" style="mask-type:alpha">{self.render(shape)}</mask>')
        return f'<g mask="url(#{mask})">{self.render(filler)}</g>'

    def render(self, paint: Any) -> str:
        fmt = paint.Format
        if fmt == 1:  # calques
            layers = self.colr.LayerList.Paint[paint.FirstLayerIndex:paint.FirstLayerIndex + paint.NumLayers]
            return ''.join(self.render(layer) for layer in layers)
        if fmt == 10:  # contour rempli
            fill = self.fill(paint.Paint)
            if fill is not None:
                return f'<path d="{self.path(paint.Glyph)}" {fill}/>'
            clip = self.new_id('c')
            self.defs.append(f'<clipPath id="{clip}"><path d="{self.path(paint.Glyph)}"/></clipPath>')
            return f'<g clip-path="url(#{clip})">{self.render(paint.Paint)}</g>'
        if fmt == 11:  # autre emoji en COLR
            record = next(r for r in self.colr.BaseGlyphList.BaseGlyphPaintRecord if r.BaseGlyph == paint.Glyph)
            return self.render(record.Paint)
        if fmt in (2, 3, 4, 5, 6, 7):  # remplit toute la zone (decoupee plus haut)
            return f'<rect x="-10000" y="-10000" width="20000" height="20000" {self.fill(paint)}/>'
        if fmt == 32:  # melange
            masked = self.masked(paint)
            if masked is not None:
                return masked
            mode = BLEND_MODES.get(paint.CompositeMode.name)
            source = self.render(paint.SourcePaint)
            if mode:
                source = f'<g style="mix-blend-mode:{mode}">{source}</g>'
            return f'<g style="isolation:isolate">{self.render(paint.BackdropPaint)}{source}</g>'
        transform = self.matrix(paint)
        if transform is not None:
            return f'<g transform="matrix({" ".join(map(number, transform))})">{self.render(paint.Paint)}</g>'
        return ''

    def document(self, paint: Any, width: int, top: int, height: int) -> str:
        """Image SVG d'un emoji : la case du glyphe (avance x de la ligne de base a top au-dessus, height de haut),
        en unites de la police."""
        self.defs = []
        body = self.render(paint)
        defs = f'<defs>{"".join(self.defs)}</defs>' if self.defs else ''
        return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 {-top} {width} {height}">{defs}'
                f'<g transform="scale(1,-1)">{body}</g></svg>')


def rasterizer() -> str | None:
    """rsvg-convert (paquet librsvg2-tools de Fedora, librsvg2-bin d'Ubuntu) : SVG -> PNG des emojis COLRv1."""
    import shutil

    return shutil.which('rsvg-convert')


def colr_to_sbix(font: TTFont, ppem: int = SBIX_PPEM) -> None:
    """COLRv1 (Fedora) redessine en SVG puis en images PNG (rsvg-convert), rangees en sbix comme celles de CBDT :
    meme taille d'image que Noto Color Emoji (109 ppem, 136 x 128). Puis contours et COLR retires.

    Pas de table SVG : Safari l'accepte mais iOS n'en dessine pas toujours les glyphes, et alors tout le texte qui
    contient un de ces emojis disparait (nom du bouton de connexion, icones des tuiles de l'accueil)."""
    import subprocess
    import tempfile

    from fontTools.ttLib import newTable
    from fontTools.ttLib.tables.sbixGlyph import Glyph as SbixGlyph
    from fontTools.ttLib.tables.sbixStrike import Strike

    tool = rasterizer()
    if tool is None:
        raise RuntimeError('rsvg-convert manquant (paquet librsvg2-tools ou librsvg2-bin)')
    converter = ColrToSvg(font)
    upem = font['head'].unitsPerEm
    top, bottom = font['hhea'].ascent, font['hhea'].descent
    height = top - bottom
    pixels = round(height * ppem / upem)
    strike = Strike(ppem=ppem, resolution=72)
    with tempfile.TemporaryDirectory() as tmp:
        svg = Path(tmp) / 'glyph.svg'
        png = Path(tmp) / 'glyph.png'
        for record in converter.colr.BaseGlyphList.BaseGlyphPaintRecord:
            name = record.BaseGlyph
            advance = font['hmtx'][name][0]
            svg.write_text(converter.document(record.Paint, advance, top, height), encoding='utf-8')
            width = max(1, round(advance * ppem / upem))
            subprocess.run([tool, '--width', str(width), '--height', str(pixels), '--keep-aspect-ratio',
                            '--output', str(png), str(svg)], check=True)
            strike.glyphs[name] = SbixGlyph(glyphName=name, graphicType='png ', imageData=png.read_bytes(),
                                            originOffsetX=0, originOffsetY=round(bottom * ppem / upem))
    sbix = newTable('sbix')
    sbix.version = 1
    sbix.flags = 1  # comme cbdt_to_sbix : seulement l'image
    sbix.strikes = {ppem: strike}
    font['sbix'] = sbix
    for tag in ('COLR', 'CPAL'):
        del font[tag]
    empty_outlines(font)


def cbdt_to_sbix(font: TTFont) -> None:
    """Images PNG de CBDT/CBLC (Google) recopiees en sbix (Apple), meme taille et meme position ; glyphes vides en
    glyf (Safari veut des contours, meme vides, a cote des images)."""
    from fontTools.ttLib import newTable
    from fontTools.ttLib.tables.sbixGlyph import Glyph as SbixGlyph
    from fontTools.ttLib.tables.sbixStrike import Strike

    sbix = newTable('sbix')
    sbix.version = 1
    sbix.flags = 1  # bit 0 toujours mis ; bit 1 a zero : seulement l'image, pas les contours par-dessus
    sbix.strikes = {}
    for size, glyphs in zip(font['CBLC'].strikes, font['CBDT'].strikeData):
        ppem = size.bitmapSizeTable.ppemY
        strike = Strike(ppem=ppem, resolution=72)
        for name, bitmap in glyphs.items():
            metrics = bitmap.metrics
            bearing_x = getattr(metrics, 'BearingX', getattr(metrics, 'horiBearingX', 0))
            bearing_y = getattr(metrics, 'BearingY', getattr(metrics, 'horiBearingY', 0))
            strike.glyphs[name] = SbixGlyph(glyphName=name, graphicType='png ', imageData=bitmap.imageData,
                                            originOffsetX=bearing_x, originOffsetY=bearing_y - metrics.height)
        sbix.strikes[ppem] = strike
    font['sbix'] = sbix
    for tag in ('CBDT', 'CBLC', 'vhea', 'vmtx'):
        if tag in font:
            del font[tag]

    empty_outlines(font)


def rename(font: TTFont) -> None:
    """Famille a part : jamais confondue avec un Noto Color Emoji installe sur l'appareil."""
    name = font['name']
    for record in list(name.names):
        if record.nameID in (1, 3, 4, 16, 17, 6):
            name.removeNames(nameID=record.nameID)
    name.setName(FAMILY, 1, 3, 1, 0x409)
    name.setName('Regular', 2, 3, 1, 0x409)
    name.setName(FAMILY, 4, 3, 1, 0x409)
    name.setName('QRProtecEmoji-Regular', 6, 3, 1, 0x409)
    name.setName(f'{FAMILY} (Noto Color Emoji)', 3, 3, 1, 0x409)


def unicode_range(codes: Iterable[int]) -> str:
    return ', '.join(f'U+{code:X}' for code in sorted(codes))


CSS = """/* Genere par packaging/emoji-font.py a la construction : ne pas modifier. Emojis d'Android (Noto Color Emoji,
   licence SIL OFL 1.1) sur les appareils Apple (classe emoji-font, viewport.js), reduits aux {count} emojis du code.
   Empreinte : {version}. */
@font-face {{
  font-family: "{family}";
  src: url("emoji.ttf") format("truetype");
  font-display: fallback;
  unicode-range: {ranges};
}}
html.emoji-font body, html.emoji-font input, html.emoji-font textarea, html.emoji-font select {{
  font-family: "{family}", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
}}
"""


def build(source: Path, codes: set[int], out: Path) -> int:
    from fontTools import subset
    from fontTools.ttLib import TTFont

    options = subset.Options()
    options.layout_features = ['*']  # ligatures : sequences ZWJ, drapeaux, teintes
    options.notdef_outline = False
    options.name_IDs = ['*']
    options.name_languages = ['*']
    options.drop_tables = [*options.drop_tables, 'DSIG']
    font = TTFont(source)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=codes)
    subsetter.subset(font)
    if 'COLR' in font:
        colr_to_sbix(font)
    else:
        cbdt_to_sbix(font)
    rename(font)
    font.save(out)
    return out.stat().st_size


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--source', help='police Noto a reduire (Noto-COLRv1.ttf ou NotoColorEmoji.ttf)')
    parser.add_argument('--out', default=str(WEB_DIR), help='dossier de sortie (defaut : database/inventory/web)')
    parser.add_argument('--check', action='store_true', help='afficher les emojis retenus sans rien ecrire')
    parser.add_argument('--required', action='store_true', help='erreur si la police source manque')
    args = parser.parse_args(argv)

    source = find_source(args.source)
    if source is None or not source.is_file():
        message = 'emoji-font : Noto Color Emoji introuvable (paquet google-noto-color-emoji-fonts, ou --source)'
        print(message + ('' if args.required else ' ; emojis du systeme gardes'), file=sys.stderr)
        return 1 if args.required else 0
    try:
        from fontTools.ttLib import TTFont
    except ImportError:
        print('emoji-font : fontTools manquant (paquet python3-fonttools)', file=sys.stderr)
        return 1 if args.required else 0

    probe = TTFont(source, lazy=True)
    if 'CBDT' not in probe and 'COLR' not in probe:
        print(f'emoji-font : {source} sans emojis en couleur (ni CBDT, ni COLR)', file=sys.stderr)
        return 1 if args.required else 0
    if 'CBDT' not in probe and rasterizer() is None and not args.check:
        print('emoji-font : rsvg-convert manquant pour les emojis COLRv1 (paquet librsvg2-tools)', file=sys.stderr)
        return 1 if args.required else 0
    mapped = set(probe.getBestCmap())
    codes = used_emojis(mapped)
    shown = ''.join(chr(code) for code in sorted(codes) if code not in (VS16, ZWJ))
    if args.check:
        print(f'{len(shown)} emojis : {shown}')
        return 0
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    size = build(source, codes, out / 'emoji.ttf')
    version = hashlib.sha256((out / 'emoji.ttf').read_bytes()).hexdigest()[:12]
    (out / 'emoji.css').write_text(CSS.format(count=len(shown), family=FAMILY, version=version,
                                              ranges=unicode_range(codes)), encoding='utf-8')
    print(f'emoji-font : {len(shown)} emojis, {size // 1024} Ko -> {out / "emoji.ttf"}')
    return 0

if __name__ == '__main__':
    sys.exit(main())
