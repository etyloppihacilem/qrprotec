#include "raster.hpp"

#include <cstring>
#include "image_loader.hpp"
#include "../core/fonts.hpp"
#include "pixel_font.hpp"
#include "../core/paths.hpp"
#include "../core/system.hpp"
#include "../printer/logging.hpp"
#include <cerrno>
#include <filesystem>

#include "qrcodegen.hpp"
#include "../core/code128.hpp"

#include <png.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_SYNTHESIS_H

#include <algorithm>
#include <cstdio>
#include <array>
#include <optional>
#include <cmath>
#include <string>
#include <type_traits>
#include <variant>

namespace qrprotec {

namespace {
void fill_rect(RasterImage& image, int left, int top, int right, int bottom, std::uint8_t value)
{
    left = std::max(0, left);
    top = std::max(0, top);
    right = std::min(image.width, right);
    bottom = std::min(image.height, bottom);
    for (int y = top; y < bottom; ++y)
        for (int x = left; x < right; ++x)
            image.at(x, y) = value;
}

std::vector<char32_t> decode_utf8(const std::string& value)
{
    std::vector<char32_t> output;
    for (std::size_t index = 0; index < value.size();) {
        const unsigned char lead = static_cast<unsigned char>(value[index]);
        int length = 1;
        char32_t code = lead;
        if (lead >= 0xf0) { length = 4; code = lead & 0x07; }
        else if (lead >= 0xe0) { length = 3; code = lead & 0x0f; }
        else if (lead >= 0xc0) { length = 2; code = lead & 0x1f; }
        if (index + static_cast<std::size_t>(length) > value.size()) break;
        for (int extra = 1; extra < length; ++extra)
            code = (code << 6) | (static_cast<unsigned char>(value[index + static_cast<std::size_t>(extra)]) & 0x3f);
        output.push_back(code);
        index += static_cast<std::size_t>(length);
    }
    return output;
}

// Mise en page commune aux polices : coupure aux espaces (au milieu d'un mot seulement s'il est trop long)
struct TextLine { std::vector<char32_t> characters; int width = 0; };

template <typename Advance>
std::vector<TextLine> layout_text(const std::vector<char32_t>& characters, int max_width, Advance advance)
{
    std::vector<TextLine> lines(1);
    const int space = advance(U' ');
    std::size_t index = 0;
    while (index < characters.size()) {
        if (characters[index] == '\n') { lines.emplace_back(); ++index; continue; }
        if (characters[index] == ' ') { ++index; continue; }
        std::vector<char32_t> word;
        int word_width = 0;
        while (index < characters.size() && characters[index] != ' ' && characters[index] != '\n') {
            word.push_back(characters[index]);
            word_width += advance(characters[index]);
            ++index;
        }
        TextLine* line = &lines.back();
        if (!line->characters.empty() && line->width + space + word_width > max_width) {
            lines.emplace_back();
            line = &lines.back();
        }
        if (!line->characters.empty()) { line->characters.push_back(' '); line->width += space; }
        for (const char32_t character : word) {
            const int width = advance(character);
            if (!line->characters.empty() && line->width + width > max_width && word_width > max_width) {
                lines.emplace_back();
                line = &lines.back();
            }
            line->characters.push_back(character);
            line->width += width;
        }
    }
    return lines;
}

int aligned_x(const TextElement& text, int left, int max_width, int line_width)
{
    if (text.align == TextAlign::Center) return left + std::max(0, (max_width - line_width) / 2);
    if (text.align == TextAlign::Right) return left + std::max(0, max_width - line_width);
    return left;
}

// Police pixel : points en carres entiers de pixels, sans lissage, a partir de 1 pixel par point
void draw_pixel_text(RasterImage& image, const TextElement& text, const std::string& value, double scale)
{
    const int left = static_cast<int>(text.x_mm * scale);
    const int top = static_cast<int>(text.y_mm * scale);
    const int max_width = std::max(1, static_cast<int>(text.width_mm * scale));
    const int bottom = top + static_cast<int>(text.height_mm * scale);
    const int dot = pixel_font_dot(text.font_size_mm, scale);
    const int bold = text.bold ? std::max(1, dot / 2) : 0; // gras : chaque point elargi vers la droite
    const auto advance = [&](char32_t character) { return (pixel_glyph(character).width + 1) * dot + bold; };
    const std::vector<TextLine> lines = layout_text(decode_utf8(value), max_width, advance);
    for (std::size_t row = 0; row < lines.size(); ++row) {
        const int line_top = top + static_cast<int>(row) * kPixelFontLinePitch * dot;
        if (line_top >= bottom) break;
        int pen_x = aligned_x(text, left, max_width, lines[row].width);
        for (const char32_t character : lines[row].characters) {
            const PixelGlyph& glyph = pixel_glyph(character);
            // accent a 2 px par point ou plus : demi-points en pente (aigu, grave, chapeau) au lieu d'une barre
            if (glyph.accent != PixelAccent::None && dot >= 2) {
                const int half = dot / 2;
                // minuscule (ligne 1 vide) : accent descendu d'un demi-point, plus pres de la lettre
                const int shift = glyph.rows[1] == 0 ? half : 0;
                for (int x = 0; x < glyph.width; ++x) {
                    const int part = accent_half(glyph, x);
                    if (part < 0) continue;
                    const int px = pen_x + x * dot;
                    const int py = line_top + shift + (part == 2 ? dot - half : 0);
                    fill_rect(image, px, py, px + dot + bold, py + (part == 0 ? dot : half), 0);
                }
            }
            for (int y = 0; y < kPixelFontRows; ++y)
                for (int x = 0; x < glyph.width; ++x)
                    if (glyph.dot(x, y) && !(y == 0 && glyph.accent != PixelAccent::None && dot >= 2)) {
                        const int px = pen_x + x * dot;
                        const int py = line_top + y * dot;
                        fill_rect(image, px, py, px + dot + bold, std::min(bottom, py + dot), 0);
                    }
            pen_x += advance(character);
        }
    }
}

void draw_text(RasterImage& image, const TextElement& text, const std::string& value, double scale)
{
    if (text.font == TextFont::Pixel) {
        draw_pixel_text(image, text, value, scale);
        return;
    }
    const int left = static_cast<int>(text.x_mm * scale);
    const int top = static_cast<int>(text.y_mm * scale);
    const int max_width = std::max(1, static_cast<int>(text.width_mm * scale));
    const int bottom = top + static_cast<int>(text.height_mm * scale);
    FT_Library library = nullptr;
    FT_Face face = nullptr;
    if (FT_Init_FreeType(&library) != 0) return;
    // chasse fixe : DejaVu Sans Mono (gras synthetique), sinon la police normale
    const bool mono = text.font == TextFont::Mono && !mono_font_path().empty();
    // gras : police grasse si disponible, sinon gras synthetique sur la police normale
    const std::string& bold_path = text.bold && !mono ? bold_font_path() : std::string();
    const bool synthetic_bold = text.bold && bold_path.empty();
    const std::string& font_path = mono ? mono_font_path() : bold_path.empty() ? ui_font_path() : bold_path;
    if (font_path.empty() || FT_New_Face(library, font_path.c_str(), 0, &face) != 0) face = nullptr;
    if (face == nullptr) {
        if (library) FT_Done_FreeType(library);
        return;
    }
    const int pixel_size = std::max(1, static_cast<int>(text.font_size_mm * scale));
    FT_Set_Pixel_Sizes(face, 0, static_cast<FT_UInt>(pixel_size));
    const int line_height = pixel_size + 2;
    const auto load = [&](char32_t character) {
        if (FT_Load_Char(face, character, FT_LOAD_DEFAULT) != 0) return false;
        if (synthetic_bold) FT_GlyphSlot_Embolden(face->glyph);
        return true;
    };
    const auto advance = [&](char32_t character) {
        return load(character) ? static_cast<int>(face->glyph->advance.x >> 6) : 0;
    };

    // 1. mise en page
    const std::vector<TextLine> lines = layout_text(decode_utf8(value), max_width, advance);

    // 2. dessin ligne par ligne selon l'alignement
    for (std::size_t row = 0; row < lines.size(); ++row) {
        const TextLine& line = lines[row];
        const int pen_y = top + pixel_size + static_cast<int>(row) * line_height;
        if (pen_y - pixel_size >= bottom) break;
        int pen_x = aligned_x(text, left, max_width, line.width);
        for (const char32_t character : line.characters) {
            if (!load(character) || FT_Render_Glyph(face->glyph, FT_RENDER_MODE_NORMAL) != 0) continue;
            const FT_GlyphSlot glyph = face->glyph;
            for (unsigned int y = 0; y < glyph->bitmap.rows; ++y)
                for (unsigned int x = 0; x < glyph->bitmap.width; ++x)
                    if (glyph->bitmap.buffer[y * glyph->bitmap.pitch + x] >= 128) {
                        const int px = pen_x + glyph->bitmap_left + static_cast<int>(x);
                        const int py = pen_y - glyph->bitmap_top + static_cast<int>(y);
                        if (py < bottom) fill_rect(image, px, py, px + 1, py + 1, 0);
                    }
            pen_x += glyph->advance.x >> 6;
        }
    }
    FT_Done_Face(face);
    FT_Done_FreeType(library);
}

std::optional<qrcodegen::QrCode> encode_qr(const QrElement& qr, const std::string& payload)
{
    static const qrcodegen::QrCode::Ecc levels[] = {qrcodegen::QrCode::Ecc::LOW, qrcodegen::QrCode::Ecc::MEDIUM,
                                                    qrcodegen::QrCode::Ecc::QUARTILE, qrcodegen::QrCode::Ecc::HIGH};
    try {
        return qrcodegen::QrCode::encodeText(payload.c_str(), levels[std::clamp(qr.ecc, 0, 3)]);
    } catch (const std::exception&) {
        return std::nullopt;
    }
}

void draw_qr(RasterImage& image, const QrElement& qr, const std::string& payload, double scale)
{
    if (payload.empty()) return;
    const int left = static_cast<int>(qr.x_mm * scale);
    const int top = static_cast<int>(qr.y_mm * scale);
    const int size = std::max(1, static_cast<int>(qr.size_mm * scale));
    // le masque est choisi automatiquement par qrcodegen parmi les 8 de la norme (penalite minimale)
    const std::optional<qrcodegen::QrCode> encoded = encode_qr(qr, payload);
    if (!encoded) return; // payload trop long pour un QR code
    const qrcodegen::QrCode& code = *encoded;
    const int modules = code.getSize();
    // marge blanche (zone de silence) comprise dans la zone reservee : modules entiers de pixels
    const int quiet = std::max(0, qr.quiet_zone);
    const int module_size = std::max(1, size / (modules + 2 * quiet));
    const int offset = std::max(0, (size - module_size * modules) / 2);
    fill_rect(image, left, top, left + size, top + size, 255); // efface ce qui chevaucherait le QR
    for (int y = 0; y < modules; ++y)
        for (int x = 0; x < modules; ++x)
            if (code.getModule(x, y))
                fill_rect(image, left + offset + x * module_size, top + offset + y * module_size,
                          left + offset + (x + 1) * module_size, top + offset + (y + 1) * module_size, 0);
}

void draw_barcode(RasterImage& image, const BarcodeElement& barcode, const std::string& payload, double scale)
{
    const std::vector<bool> modules = code128_modules(payload);
    if (modules.empty()) return; // vide ou caractere non encodable
    const int left = static_cast<int>(barcode.x_mm * scale);
    const int top = static_cast<int>(barcode.y_mm * scale);
    const int width = std::max(1, static_cast<int>(barcode.width_mm * scale));
    const int height = std::max(1, static_cast<int>(barcode.height_mm * scale));
    // modules entiers de pixels (barres irregulieres sinon) ; trop etroit : 1 px, le code deborde (signale a la
    // validation)
    const int module_size = std::max(1, barcode_module_pixels(barcode, payload, scale));
    const int bars = module_size * static_cast<int>(modules.size());
    const int offset = (width - bars) / 2;
    fill_rect(image, left, top, left + width, top + height, 255); // efface ce qui chevaucherait le code
    for (std::size_t index = 0; index < modules.size(); ++index)
        if (modules[index]) {
            const int x = left + offset + static_cast<int>(index) * module_size;
            fill_rect(image, x, top, x + module_size, top + height, 0);
        }
}

void draw_image(RasterImage& image, const ImageElement& element, double scale)
{
    std::string error;
    // chemin relatif : cherche d'abord dans le dossier des modeles (logo commite avec les modeles)
    std::error_code exists_error;
    // (images/nom.png), puis le meme nom a la racine ou dans images/ si l'image a ete posee ailleurs
    std::string image_path = element.path;
    const std::filesystem::path name = std::filesystem::path(element.path).filename();
    for (const std::filesystem::path& candidate : { resolve_template_path(element.path), templates_dir() / name,
                                                    templates_dir() / LABEL_IMAGES_DIR / name })
        if (!element.path.empty() && std::filesystem::exists(candidate, exists_error)) {
            image_path = candidate.string();
            break;
        }
    const std::shared_ptr<const GrayImage> source = load_gray_image(image_path, error);
    if (!source || source->width <= 0 || source->height <= 0) {
        if (!element.path.empty())
            error_log((error.empty() ? "Image vide : " + image_path : error) + " (non dessinée sur l'étiquette)",
                      "image " + element.path);
        return;
    }
    const int box_left = static_cast<int>(element.x_mm * scale);
    const int box_top = static_cast<int>(element.y_mm * scale);
    const int box_width = std::max(1, static_cast<int>(element.width_mm * scale));
    const int box_height = std::max(1, static_cast<int>(element.height_mm * scale));
    // conserve les proportions et centre dans la zone
    const double ratio = std::min(static_cast<double>(box_width) / source->width,
                                  static_cast<double>(box_height) / source->height);
    const int width = std::max(1, static_cast<int>(source->width * ratio));
    const int height = std::max(1, static_cast<int>(source->height * ratio));
    const int left = box_left + (box_width - width) / 2;
    const int top = box_top + (box_height - height) / 2;
    // reechantillonnage par moyenne de zone
    std::vector<float> scaled(static_cast<std::size_t>(width * height), 255.0f);
    for (int y = 0; y < height; ++y) {
        const int source_top = y * source->height / height;
        const int source_bottom = std::max(source_top + 1, (y + 1) * source->height / height);
        for (int x = 0; x < width; ++x) {
            const int source_left = x * source->width / width;
            const int source_right = std::max(source_left + 1, (x + 1) * source->width / width);
            float sum = 0.0f;
            int count = 0;
            for (int sy = source_top; sy < source_bottom && sy < source->height; ++sy)
                for (int sx = source_left; sx < source_right && sx < source->width; ++sx) {
                    sum += source->pixels[static_cast<std::size_t>(sy * source->width + sx)];
                    ++count;
                }
            scaled[static_cast<std::size_t>(y * width + x)] = count ? sum / static_cast<float>(count) : 255.0f;
        }
    }
    const float threshold = static_cast<float>(std::clamp(element.threshold, 0, 255));
    for (int y = 0; y < height; ++y)
        for (int x = 0; x < width; ++x) {
            const float value = scaled[static_cast<std::size_t>(y * width + x)];
            const float output = value < threshold ? 0.0f : 255.0f;
            if (element.dither) {
                const float error_value = value - output;
                auto spread = [&](int dx, int dy, float weight) {
                    const int nx = x + dx;
                    const int ny = y + dy;
                    if (nx >= 0 && nx < width && ny < height)
                        scaled[static_cast<std::size_t>(ny * width + nx)] += error_value * weight;
                };
                spread(1, 0, 7.0f / 16.0f);
                spread(-1, 1, 3.0f / 16.0f);
                spread(0, 1, 5.0f / 16.0f);
                spread(1, 1, 1.0f / 16.0f);
            }
            if (output == 0.0f)
                fill_rect(image, left + x, top + y, left + x + 1, top + y + 1, 0);
        }
}
}

int qr_module_pixels(const QrElement& qr, const std::string& payload, double pixels_per_mm)
{
    const std::optional<qrcodegen::QrCode> code = encode_qr(qr, payload);
    if (!code) return 0;
    const int size = std::max(1, static_cast<int>(qr.size_mm * pixels_per_mm));
    return size / (code->getSize() + 2 * std::max(0, qr.quiet_zone));
}

namespace {
void draw_element(RasterImage& image, const TemplateElement& element, const TemplateDocument& document, double scale)
{
    if (element.kind == ElementKind::Text) {
        const TextElement& text = std::get<TextElement>(element.content);
        draw_text(image, text, resolve_parameters(text.text, document.parameters), scale);
    } else if (element.kind == ElementKind::QrCode) {
        const QrElement& qr = std::get<QrElement>(element.content);
        draw_qr(image, qr, resolve_parameters(qr.payload, document.parameters), scale);
    } else if (element.kind == ElementKind::Barcode) {
        const BarcodeElement& barcode = std::get<BarcodeElement>(element.content);
        draw_barcode(image, barcode, resolve_parameters(barcode.payload, document.parameters), scale);
    } else {
        draw_image(image, std::get<ImageElement>(element.content), scale);
    }
}

// Valeur des pixels que l'element n'a pas dessines (ni noir ni blanc) : ils laissent voir ce qui est dessous
constexpr std::uint8_t kUntouched = 1;

// Element tourne : dessine a plat a l'origine d'un calque transparent, puis tourne et pose sur l'etiquette au
// coin haut-gauche de sa zone (x_mm, y_mm)
void draw_rotated_element(RasterImage& image, const TemplateElement& element, const TemplateDocument& document,
                          double scale, int rotation)
{
    TemplateElement flat = element;
    float left_mm = 0.0f;
    float top_mm = 0.0f;
    float width_mm = 0.0f;
    float height_mm = 0.0f;
    std::visit([&](auto& content) {
        left_mm = content.x_mm;
        top_mm = content.y_mm;
        content.x_mm = 0.0f;
        content.y_mm = 0.0f;
        if constexpr (std::is_same_v<std::decay_t<decltype(content)>, QrElement>)
            width_mm = height_mm = content.size_mm;
        else {
            width_mm = content.width_mm;
            height_mm = content.height_mm;
        }
    }, flat.content);
    // ce qui deborderait de la zone (mot trop long) est coupe : il tomberait sinon a cote apres rotation
    const int content_width = std::max(1, static_cast<int>(width_mm * scale));
    const int content_height = std::max(1, static_cast<int>(height_mm * scale));
    RasterImage layer{content_width, content_height,
                      std::vector<std::uint8_t>(static_cast<std::size_t>(content_width * content_height), kUntouched)};
    draw_element(layer, flat, document, scale);
    const int left = static_cast<int>(left_mm * scale);
    const int top = static_cast<int>(top_mm * scale);
    for (int y = 0; y < content_height; ++y)
        for (int x = 0; x < content_width; ++x) {
            const std::uint8_t value = layer.at(x, y);
            if (value == kUntouched) continue;
            // sens horaire : 90 (x, y) -> (H-1-y, x) ; 180 -> (W-1-x, H-1-y) ; 270 -> (y, W-1-x)
            int tx = x;
            int ty = y;
            if (rotation == 90) { tx = content_height - 1 - y; ty = x; }
            else if (rotation == 180) { tx = content_width - 1 - x; ty = content_height - 1 - y; }
            else if (rotation == 270) { tx = y; ty = content_width - 1 - x; }
            tx += left;
            ty += top;
            if (tx >= 0 && ty >= 0 && tx < image.width && ty < image.height)
                image.at(tx, ty) = value;
        }
}
}

RasterImage render_template(const TemplateDocument& document)
{
    RasterImage image{document.media.width_pixels(), document.media.height_pixels(), {}};
    image.pixels.assign(static_cast<std::size_t>(image.width * image.height), 255);
    const double scale = document.media.pixels_per_mm;
    for (const TemplateElement& element : document.elements) {
        const int rotation = normalize_rotation(element.rotation);
        if (rotation == 0) draw_element(image, element, document, scale);
        else draw_rotated_element(image, element, document, scale, rotation);
    }
    return image;
}

int pixel_font_dot(float font_size_mm, double scale)
{
    // taille de police = hauteur d'une ligne, comme a peu pres les autres polices : 7 points pour les accents,
    // les capitales et les jambages. Toujours un nombre entier de pixels par point, au moins 1.
    const double pixels = static_cast<double>(font_size_mm) * scale;
    return std::max(1, static_cast<int>(std::lround(pixels / kPixelFontRows)));
}

PhysicalLabel physical_label_for(const LabelType& type, double pixels_per_mm)
{
    PhysicalLabel label;
    label.width_mm = type.width_mm;
    label.height_mm = type.height_mm;
    label.pixels_per_mm = pixels_per_mm > 0.0 ? pixels_per_mm : 8.0;
    label.rotation = normalize_rotation(type.rotation);
    label.margins = type.effective_margins();
    return label;
}

bool fit_to_label(const RasterImage& image, const PhysicalLabel& label, RasterImage& out, MediaSettings& media,
                  std::string& error)
{
    // l'etiquette physique est exprimee dans le sens de la tete d'impression (largeur) et du defilement
    const double ppmm = label.pixels_per_mm > 0.0 ? label.pixels_per_mm : 8.0;
    const int width = std::max(1, static_cast<int>(std::lround(label.width_mm * ppmm)));
    const int height = std::max(1, static_cast<int>(std::lround(label.height_mm * ppmm)));
    const int tolerance = static_cast<int>(ppmm); // 1 mm
    const auto fits = [&](int w, int h) { return w <= width + tolerance && h <= height + tolerance; };
    const auto fill_ratio = [&](int w, int h) {
        return static_cast<double>(std::min(w, width) * std::min(h, height)) / (static_cast<double>(width) * height);
    };
    if (label.rotation >= 0) {
        // type d'etiquette : orientation imposee
        const int quarter = normalize_rotation(label.rotation);
        RasterImage source = image;
        for (int turns = quarter / 90; turns > 0; --turns) {
            RasterImage turned{source.height, source.width, std::vector<std::uint8_t>(source.pixels.size(), 255)};
            for (int y = 0; y < source.height; ++y)
                for (int x = 0; x < source.width; ++x)
                    turned.at(source.height - 1 - y, x) = source.at(x, y); // quart de tour horaire
            source = std::move(turned);
        }
        if (source.width > width + tolerance || source.height > height + tolerance) {
            error = "Le modèle (" + std::to_string(source.width) + "x" + std::to_string(source.height)
                  + " px une fois tourné) est plus grand que son type d'étiquette (" + std::to_string(width) + "x"
                  + std::to_string(height) + " px).";
            return false;
        }
        out = RasterImage{width, height, std::vector<std::uint8_t>(static_cast<std::size_t>(width * height), 255)};
        const int offset_x = (width - source.width) / 2;
        const int offset_y = (height - source.height) / 2;
        for (int y = 0; y < source.height; ++y)
            for (int x = 0; x < source.width; ++x) {
                const int tx = x + offset_x;
                const int ty = y + offset_y;
                if (tx >= 0 && ty >= 0 && tx < width && ty < height)
                    out.at(tx, ty) = source.at(x, y);
            }
        // cadre des marges : blanc en dehors (une marge par cote, chacune au plus le tiers de l'etiquette)
        const auto dots = [&](double mm, int side) {
            return std::clamp(static_cast<int>(std::lround(std::max(0.0, mm) * ppmm)), 0, side / 3);
        };
        const int top = dots(label.margins.top, height);
        const int bottom = dots(label.margins.bottom, height);
        const int left = dots(label.margins.left, width);
        const int right = dots(label.margins.right, width);
        if (top > 0 || bottom > 0 || left > 0 || right > 0)
            for (int y = 0; y < height; ++y)
                for (int x = 0; x < width; ++x)
                    if (x < left || y < top || x >= width - right || y >= height - bottom)
                        out.at(x, y) = 255;
        media = MediaSettings{};
        media.width_mm = static_cast<double>(width) / ppmm;
        media.height_mm = static_cast<double>(height) / ppmm;
        media.pixels_per_mm = ppmm;
        media.orientation = Orientation::Landscape;
        return true;
    }
    // on garde le sens du modele s'il remplit l'etiquette, sinon on le tourne d'un quart de tour
    const bool straight_ok = fits(image.width, image.height);
    const bool rotated_ok = fits(image.height, image.width);
    if (!straight_ok && !rotated_ok) {
        error = "Le modèle (" + std::to_string(image.width) + "x" + std::to_string(image.height)
              + " px) est plus grand que l'étiquette réglée (" + std::to_string(width) + "x" + std::to_string(height) + " px).";
        return false;
    }
    const bool rotate = !straight_ok || (rotated_ok && fill_ratio(image.height, image.width) > fill_ratio(image.width, image.height) + 1e-6);
    RasterImage source = image;
    if (rotate) {
        RasterImage turned{image.height, image.width, std::vector<std::uint8_t>(image.pixels.size(), 255)};
        for (int y = 0; y < image.height; ++y)
            for (int x = 0; x < image.width; ++x) {
                // quart de tour horaire : (x, y) -> (H-1-y, x) ; anti-horaire : (x, y) -> (y, W-1-x)
                if (label.rotate_counterclockwise) turned.at(y, image.width - 1 - x) = image.at(x, y);
                else turned.at(image.height - 1 - y, x) = image.at(x, y);
            }
        source = std::move(turned);
    }
    if (label.flip) {
        RasterImage flipped = source;
        for (int y = 0; y < source.height; ++y)
            for (int x = 0; x < source.width; ++x)
                flipped.at(source.width - 1 - x, source.height - 1 - y) = source.at(x, y);
        source = std::move(flipped);
    }
    // centre sur l'etiquette (marges blanches si le modele est plus petit)
    out = RasterImage{width, height, std::vector<std::uint8_t>(static_cast<std::size_t>(width * height), 255)};
    const int offset_x = (width - source.width) / 2;
    const int offset_y = (height - source.height) / 2;
    for (int y = 0; y < source.height; ++y)
        for (int x = 0; x < source.width; ++x) {
            const int tx = x + offset_x;
            const int ty = y + offset_y;
            if (tx >= 0 && ty >= 0 && tx < width && ty < height)
                out.at(tx, ty) = source.at(x, y);
        }
    media = MediaSettings{};
    media.width_mm = static_cast<double>(width) / ppmm;
    media.height_mm = static_cast<double>(height) / ppmm;
    media.pixels_per_mm = ppmm;
    media.orientation = Orientation::Landscape;
    return true;
}

bool write_png(const RasterImage& image, const std::string& path, std::string& error)
{
    errno = 0;
    FILE* file = std::fopen(path.c_str(), "wb");
    if (!file) {
        error = "Impossible d'ouvrir " + path + " : " + errno_text() + ".";
        error_log(error, "export PNG");
        return false;
    }
    png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
    png_infop info = png_create_info_struct(png);
    if (!png || !info) {
        error = "Initialisation libpng impossible.";
        std::fclose(file);
        return false;
    }
    if (setjmp(png_jmpbuf(png))) {
        error = "Erreur d'écriture PNG (" + path + ") : " + errno_text() + ".";
        error_log(error, "export PNG");
        png_destroy_write_struct(&png, &info);
        std::fclose(file);
        return false;
    }
    png_init_io(png, file);
    png_set_IHDR(png, info, image.width, image.height, 8, PNG_COLOR_TYPE_GRAY, PNG_INTERLACE_NONE,
                 PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
    png_write_info(png, info);
    std::vector<png_bytep> rows(static_cast<std::size_t>(image.height));
    for (int y = 0; y < image.height; ++y)
        rows[static_cast<std::size_t>(y)] = const_cast<png_bytep>(&image.pixels[static_cast<std::size_t>(y * image.width)]);
    png_write_image(png, rows.data());
    png_write_end(png, nullptr);
    png_destroy_write_struct(&png, &info);
    if (std::fclose(file) != 0) {
        error = "Erreur d'écriture PNG (" + path + ") : " + errno_text() + ".";
        error_log(error, "export PNG");
        return false;
    }
    return true;
}

namespace {
const char kBase64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
}

std::string encode_raster_bits(const RasterImage& image) {
    std::vector<unsigned char> data((image.pixels.size() + 7) / 8, 0);
    for (std::size_t index = 0; index < image.pixels.size(); ++index)
        if (image.pixels[index] < 128)
            data[index / 8] |= static_cast<unsigned char>(0x80 >> (index % 8));
    std::string out;
    out.reserve((data.size() + 2) / 3 * 4);
    for (std::size_t index = 0; index < data.size(); index += 3) {
        const unsigned value = (static_cast<unsigned>(data[index]) << 16)
                             | (index + 1 < data.size() ? static_cast<unsigned>(data[index + 1]) << 8 : 0u)
                             | (index + 2 < data.size() ? static_cast<unsigned>(data[index + 2]) : 0u);
        out += kBase64[(value >> 18) & 63];
        out += kBase64[(value >> 12) & 63];
        out += index + 1 < data.size() ? kBase64[(value >> 6) & 63] : '=';
        out += index + 2 < data.size() ? kBase64[value & 63] : '=';
    }
    return out;
}

bool decode_raster_bits(const std::string& bits, int width, int height, RasterImage& out) {
    if (width <= 0 || height <= 0)
        return false;
    std::vector<unsigned char> data;
    unsigned value = 0;
    int pending = 0;
    for (const char c : bits) {
        const char* found = c ? std::strchr(kBase64, c) : nullptr;
        if (!found)
            continue; // '=' de fin
        value = (value << 6) | static_cast<unsigned>(found - kBase64);
        pending += 6;
        if (pending >= 8) {
            pending -= 8;
            data.push_back(static_cast<unsigned char>((value >> pending) & 0xFF));
        }
    }
    const std::size_t count = static_cast<std::size_t>(width) * static_cast<std::size_t>(height);
    if (data.size() < (count + 7) / 8)
        return false;
    out = RasterImage{width, height, std::vector<std::uint8_t>(count, 255)};
    for (std::size_t index = 0; index < count; ++index)
        if (data[index / 8] & (0x80 >> (index % 8)))
            out.pixels[index] = 0;
    return true;
}

} // namespace qrprotec
