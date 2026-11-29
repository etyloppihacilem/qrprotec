#include "pixel_font.hpp"

#include <string_view>
#include <unordered_map>

namespace qrprotec {

namespace {

// Dessin des glyphes, rangs separes par « | », « # » = point. 5 rangs : lignes 1 a 5 (capitales, chiffres) ;
// 6 rangs : lignes 1 a 6 (minuscules, jambage en 6) ; 7 rangs : lignes 0 a 6 (point du i). La largeur est celle
// du premier rang. Police dessinee pour ce projet.
struct GlyphSource {
    char32_t character;
    const char* rows;
};

constexpr GlyphSource kGlyphs[] = {
    // espace et ponctuation
    {U' ', "..|..|..|..|.."},
    {U'!', "#|#|#|.|#"},
    {U'"', "#.#|#.#|...|...|..."},
    {U'#', "#.#|###|#.#|###|#.#"},
    {U'$', ".##|##.|###|.##|##."},
    {U'%', "#.#|..#|.#.|#..|#.#"},
    {U'&', ".#.|#.#|.#.|#.#|.##"},
    {U'\'', "#|#|.|.|."},
    {U'(', ".#|#.|#.|#.|.#"},
    {U')', "#.|.#|.#|.#|#."},
    {U'*', "...|#.#|.#.|#.#|..."},
    {U'+', "...|.#.|###|.#.|..."},
    {U',', "..|..|..|..|.#|#."},
    {U'-', "...|...|###|...|..."},
    {U'.', ".|.|.|.|#"},
    {U'/', "..#|..#|.#.|#..|#.."},
    {U':', ".|#|.|#|."},
    {U';', "..|.#|..|.#|.#|#."},
    {U'<', "..#|.#.|#..|.#.|..#"},
    {U'=', "...|###|...|###|..."},
    {U'>', "#..|.#.|..#|.#.|#.."},
    {U'?', "##.|..#|.#.|...|.#."},
    {U'@', ".#.|#.#|###|#..|.##"},
    {U'[', "##|#.|#.|#.|##"},
    {U'\\', "#..|#..|.#.|..#|..#"},
    {U']', "##|.#|.#|.#|##"},
    {U'^', ".#.|#.#|...|...|..."},
    {U'_', "...|...|...|...|###"},
    {U'`', "#.|.#|..|..|.."},
    {U'{', ".##|.#.|##.|.#.|.##"},
    {U'|', "#|#|#|#|#"},
    {U'}', "##.|.#.|.##|.#.|##."},
    {U'~', "...|.##|##.|...|..."},
    // chiffres : 0 carre, O rond
    {U'0', "###|#.#|#.#|#.#|###"},
    {U'1', ".#.|##.|.#.|.#.|###"},
    {U'2', "##.|..#|.#.|#..|###"},
    {U'3', "##.|..#|.#.|..#|##."},
    {U'4', "#.#|#.#|###|..#|..#"},
    {U'5', "###|#..|##.|..#|##."},
    {U'6', ".##|#..|##.|#.#|.#."},
    {U'7', "###|..#|..#|.#.|.#."},
    {U'8', ".#.|#.#|.#.|#.#|.#."},
    {U'9', ".#.|#.#|.##|..#|##."},
    // capitales
    {U'A', ".#.|#.#|###|#.#|#.#"},
    {U'B', "##.|#.#|##.|#.#|##."},
    {U'C', ".##|#..|#..|#..|.##"},
    {U'D', "##.|#.#|#.#|#.#|##."},
    {U'E', "###|#..|##.|#..|###"},
    {U'F', "###|#..|##.|#..|#.."},
    {U'G', ".##|#..|#.#|#.#|.##"},
    {U'H', "#.#|#.#|###|#.#|#.#"},
    {U'I', "###|.#.|.#.|.#.|###"},
    {U'J', "..#|..#|..#|#.#|.#."},
    {U'K', "#.#|#.#|##.|#.#|#.#"},
    {U'L', "#..|#..|#..|#..|###"},
    {U'M', "#...#|##.##|#.#.#|#...#|#...#"},
    {U'N', "#..#|##.#|#.##|#..#|#..#"},
    {U'O', ".#.|#.#|#.#|#.#|.#."},
    {U'P', "##.|#.#|##.|#..|#.."},
    {U'Q', ".#.|#.#|#.#|#.#|.##"},
    {U'R', "##.|#.#|##.|#.#|#.#"},
    {U'S', ".##|#..|.#.|..#|##."},
    {U'T', "###|.#.|.#.|.#.|.#."},
    {U'U', "#.#|#.#|#.#|#.#|###"},
    {U'V', "#.#|#.#|#.#|#.#|.#."},
    {U'W', "#...#|#...#|#.#.#|##.##|#...#"},
    {U'X', "#.#|#.#|.#.|#.#|#.#"},
    {U'Y', "#.#|#.#|.#.|.#.|.#."},
    {U'Z', "###|..#|.#.|#..|###"},
    // minuscules : hauteur d'x de 4 points (lignes 2 a 5)
    {U'a', "...|.##|#.#|#.#|.##|..."},
    {U'b', "#..|##.|#.#|#.#|##.|..."},
    {U'c', "...|.##|#..|#..|.##|..."},
    {U'd', "..#|.##|#.#|#.#|.##|..."},
    {U'e', "...|.#.|###|#..|.##|..."},
    {U'f', ".##|.#.|###|.#.|.#.|..."},
    {U'g', "...|.##|#.#|#.#|.##|##."},
    {U'h', "#..|##.|#.#|#.#|#.#|..."},
    {U'i', "#|.|#|#|#|#|."},
    {U'j', ".#|..|.#|.#|.#|.#|#."},
    {U'k', "#..|#..|#.#|##.|#.#|..."},
    {U'l', "#.|#.|#.|#.|.#|.."},
    {U'm', ".....|####.|#.#.#|#.#.#|#.#.#|....."},
    {U'n', "...|##.|#.#|#.#|#.#|..."},
    {U'o', "...|.#.|#.#|#.#|.#.|..."},
    {U'p', "...|##.|#.#|#.#|##.|#.."},
    {U'q', "...|.##|#.#|#.#|.##|..#"},
    {U'r', "...|#.#|##.|#..|#..|..."},
    {U's', "...|.##|#..|..#|##.|..."},
    {U't', ".#.|###|.#.|.#.|..#|..."},
    {U'u', "...|#.#|#.#|#.#|.##|..."},
    {U'v', "...|#.#|#.#|#.#|.#.|..."},
    {U'w', ".....|#...#|#...#|#.#.#|.#.#.|....."},
    {U'x', "...|#.#|.#.|.#.|#.#|..."},
    {U'y', "...|#.#|#.#|#.#|.##|##."},
    {U'z', "...|###|.#.|#..|###|..."},
    // ligatures et signes courants sur les etiquettes
    {U'œ', ".....|.#.##|#.###|#.#..|.#.##|....."},
    {U'Œ', ".####|#.#..|#.##.|#.#..|.####"},
    {U'°', ".#.|#.#|.#.|...|..."},
    {U'€', ".##|#..|###|#..|.##"},
    {U'×', "...|#.#|.#.|#.#|..."},
    {U'·', ".|.|#|.|."},
    {U'«', "....|.#.#|#.#.|.#.#|...."},
    {U'»', "....|#.#.|.#.#|#.#.|...."},
    {U'’', "#|#|.|.|."},
    {U'‘', "#|#|.|.|."},
    {U'–', "...|...|###|...|..."},
    {U'—', ".....|.....|#####|.....|....."},
    {U'…', ".....|.....|.....|.....|#.#.#"},
    {U'□', "....|####|#..#|#..#|####"},
    {U'☐', "....|####|#..#|#..#|####"},
};

// Lettres accentuees : lettre de base + accent sur la ligne 0 (capitales comme minuscules, une ligne de blanc
// avant la minuscule)
enum class Accent { Acute, Grave, Circumflex, Diaeresis, Cedilla };

struct AccentSource {
    char32_t character;
    char32_t base;
    Accent accent;
};

constexpr AccentSource kAccented[] = {
    {U'à', U'a', Accent::Grave},      {U'â', U'a', Accent::Circumflex}, {U'ä', U'a', Accent::Diaeresis},
    {U'é', U'e', Accent::Acute},      {U'è', U'e', Accent::Grave},      {U'ê', U'e', Accent::Circumflex},
    {U'ë', U'e', Accent::Diaeresis},  {U'î', U'i', Accent::Circumflex}, {U'ï', U'i', Accent::Diaeresis},
    {U'ô', U'o', Accent::Circumflex}, {U'ö', U'o', Accent::Diaeresis},  {U'ù', U'u', Accent::Grave},
    {U'û', U'u', Accent::Circumflex}, {U'ü', U'u', Accent::Diaeresis},  {U'ÿ', U'y', Accent::Diaeresis},
    {U'ç', U'c', Accent::Cedilla},    {U'À', U'A', Accent::Grave},      {U'Â', U'A', Accent::Circumflex},
    {U'Ä', U'A', Accent::Diaeresis},  {U'É', U'E', Accent::Acute},      {U'È', U'E', Accent::Grave},
    {U'Ê', U'E', Accent::Circumflex}, {U'Ë', U'E', Accent::Diaeresis},  {U'Î', U'I', Accent::Circumflex},
    {U'Ï', U'I', Accent::Diaeresis},  {U'Ô', U'O', Accent::Circumflex}, {U'Ö', U'O', Accent::Diaeresis},
    {U'Ù', U'U', Accent::Grave},      {U'Û', U'U', Accent::Circumflex}, {U'Ü', U'U', Accent::Diaeresis},
    {U'Ÿ', U'Y', Accent::Diaeresis},  {U'Ç', U'C', Accent::Cedilla},
};

PixelGlyph parse(std::string_view rows)
{
    std::array<std::string_view, kPixelFontRows> parts{};
    std::size_t count = 0;
    while (count < parts.size()) {
        const std::size_t bar = rows.find('|');
        parts[count++] = rows.substr(0, bar);
        if (bar == std::string_view::npos) break;
        rows.remove_prefix(bar + 1);
    }
    PixelGlyph glyph;
    glyph.width = static_cast<int>(parts[0].size());
    const std::size_t first = count == kPixelFontRows ? 0 : 1; // 5 ou 6 rangs : a partir de la ligne 1
    for (std::size_t index = 0; index < count && first + index < glyph.rows.size(); ++index) {
        std::uint8_t bits = 0;
        for (const char point : parts[index])
            bits = static_cast<std::uint8_t>((bits << 1) | (point == '#' ? 1 : 0));
        glyph.rows[first + index] = bits;
    }
    return glyph;
}

std::unordered_map<char32_t, PixelGlyph> build()
{
    std::unordered_map<char32_t, PixelGlyph> glyphs;
    for (const GlyphSource& source : kGlyphs)
        glyphs[source.character] = parse(source.rows);
    for (const AccentSource& source : kAccented) {
        PixelGlyph glyph = glyphs.at(source.base);
        if (source.base == U'i') { // i sans point, centre sous l'accent (3 points de large)
            glyph.width = 3;
            for (std::size_t row = 0; row < glyph.rows.size(); ++row)
                glyph.rows[row] = row >= 2 && row <= 5 ? 0b010 : 0;
        }
        const int w = glyph.width;
        const std::uint8_t left = static_cast<std::uint8_t>(1u << (w - 1));
        const std::uint8_t right = 1u;
        const std::uint8_t middle = static_cast<std::uint8_t>(1u << (w / 2));
        switch (source.accent) {
        case Accent::Acute:
            glyph.rows[0] = static_cast<std::uint8_t>(right | (right << 1)); // .##
            glyph.accent = PixelAccent::Acute;
            break;
        case Accent::Grave:
            glyph.rows[0] = static_cast<std::uint8_t>(left | (left >> 1)); // ##.
            glyph.accent = PixelAccent::Grave;
            break;
        case Accent::Circumflex:
            glyph.rows[0] = middle; // .#.
            glyph.accent = PixelAccent::Circumflex;
            break;
        case Accent::Diaeresis:
            glyph.rows[0] = static_cast<std::uint8_t>(left | right); // #.#
            glyph.accent = PixelAccent::Diaeresis;
            break;
        case Accent::Cedilla: glyph.rows[6] = middle; break;
        }
        glyphs[source.character] = glyph;
    }
    return glyphs;
}

const std::unordered_map<char32_t, PixelGlyph>& glyphs()
{
    static const std::unordered_map<char32_t, PixelGlyph> table = build();
    return table;
}

} // namespace

int accent_half(const PixelGlyph& glyph, int x)
{
    const int last = glyph.width - 1;
    const int middle = glyph.width / 2;
    switch (glyph.accent) {
    case PixelAccent::Acute: return x == last ? 1 : x == middle ? 2 : -1;  // pente montante vers la droite
    case PixelAccent::Grave: return x == 0 ? 1 : x == middle ? 2 : -1;     // pente montante vers la gauche
    case PixelAccent::Circumflex: return x == middle ? 1 : x == 0 || x == last ? 2 : -1; // chapeau ^
    case PixelAccent::Diaeresis: return x == 0 || x == last ? 0 : -1;
    case PixelAccent::None: break;
    }
    return glyph.dot(x, 0) ? 0 : -1;
}

bool pixel_font_has(char32_t character)
{
    return glyphs().count(character) != 0;
}

const PixelGlyph& pixel_glyph(char32_t character)
{
    const auto& table = glyphs();
    const auto found = table.find(character);
    return found != table.end() ? found->second : table.at(U'?');
}

} // namespace qrprotec
