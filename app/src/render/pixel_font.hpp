#pragma once

#include <array>
#include <cstdint>

namespace qrprotec {

// Police pixel des etiquettes (« Pixel, tres petite ») : chaque glyphe est une grille de points dessines en
// carres entiers de pixels, lisible jusqu'a 1 pixel par point (ligne de 8 px, soit 1 mm a 203 dpi).
// Lignes du glyphe : 0 = accents des capitales et des minuscules, 1 a 5 = capitales et chiffres (minuscules
// de 2 a 5), 6 = jambages (g, p, q, y, cedille). La ligne 7 reste blanche : interligne.
constexpr int kPixelFontRows = 7;
constexpr int kPixelFontLinePitch = 8; // points par ligne de texte, interligne compris
constexpr int kPixelFontCapHeight = 5;

// Accent d'une lettre (ligne 0). A 1 pixel par point il tient sur une ligne (.## aigu, ##. grave, .#. circonflexe,
// #.# trema) ; a partir de 2 pixels par point, chaque point de l'accent est dessine en demi-hauteur, en haut ou
// en bas de la ligne, pour former la pente de l'accent (voir accent_half).
enum class PixelAccent { None, Acute, Grave, Circumflex, Diaeresis };

struct PixelGlyph {
    int width = 3; // points ; un point d'espace est ajoute apres chaque glyphe
    PixelAccent accent = PixelAccent::None;
    // une ligne par rang, bit de poids fort = point le plus a gauche (bit width-1)
    std::array<std::uint8_t, kPixelFontRows> rows{};

    bool dot(int x, int y) const { return (rows[static_cast<std::size_t>(y)] >> (width - 1 - x)) & 1u; }
};

// Glyphe d'un caractere : ASCII, lettres accentuees du francais, quelques signes (°, €, «», □...). Un caractere
// inconnu donne « ? ».
const PixelGlyph& pixel_glyph(char32_t character);
// Point x de la ligne d'accent a 2 pixels par point ou plus : 0 = ligne entiere, 1 = moitie haute, 2 = moitie
// basse, -1 = rien
int accent_half(const PixelGlyph& glyph, int x);
bool pixel_font_has(char32_t character);

} // namespace qrprotec
