#!/usr/bin/env python3
"""Police des emojis du front web : ceux d'Android (Noto Color Emoji) sur iPhone, iPad et Mac.

Les emojis de l'appli (boutons, titres, fiches) ont l'allure d'Android partout. La police complete pese ~10 Mo : elle
est reduite a la construction aux seuls emojis ecrits dans le code du front et du back (database/inventory : .js,
.html, .css, .py), relus a chaque construction. Un nouvel emoji dans le code est donc pris d'office au paquet suivant,
sans liste a tenir a jour.

Safari ne lit pas le format de Noto (images PNG en tables CBDT/CBLC de Google) : les memes images sont reecrites en
table sbix (format d'Apple, lu par Safari, iOS et macOS). Le front ne charge la police que sur les appareils Apple
(viewport.js), Android ayant deja ces emojis.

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
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Iterable

    from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
SCANNED = ROOT / 'database' / 'inventory'
SKIPPED_DIRS = {'vendor', 'tests', 'migrations', '__pycache__'}
SUFFIXES = {'.js', '.html', '.css', '.py'}
WEB_DIR = SCANNED / 'web'
FAMILY = 'QRProtec Emoji'

# Ou les distributions installent Noto Color Emoji (format CBDT, celui d'Android)
SOURCES = (
    '/usr/share/fonts/google-noto-color-emoji-fonts/NotoColorEmoji.ttf',  # Fedora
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
    # autre emplacement d'une distribution : le premier NotoColorEmoji*.ttf des polices du systeme
    return found or next(iter(sorted(Path('/usr/share/fonts').rglob('NotoColorEmoji*.ttf'))), None)


def cbdt_to_sbix(font: TTFont) -> None:
    """Images PNG de CBDT/CBLC (Google) recopiees en sbix (Apple), meme taille et meme position ; glyphes vides en
    glyf (Safari veut des contours, meme vides, a cote des images)."""
    from fontTools.ttLib import newTable
    from fontTools.ttLib.tables._g_l_y_f import Glyph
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
  font-display: block;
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
    cbdt_to_sbix(font)
    rename(font)
    font.save(out)
    return out.stat().st_size


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--source', help='police Noto Color Emoji (CBDT) a reduire')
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
    if 'CBDT' not in probe:  # version vectorielle (COLRv1) : Safari ne la lit pas, et pas d'images a recopier
        print(f'emoji-font : {source} sans images CBDT (version COLRv1 ?) : il faut NotoColorEmoji.ttf', file=sys.stderr)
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
