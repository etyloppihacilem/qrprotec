#include "template_io.hpp"
#include "json.hpp"
#include "placeholders.hpp"
#include "system.hpp"
#include "../printer/logging.hpp"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <filesystem>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <map>
#include <sstream>

namespace qrprotec {

namespace {
std::string escape_json(const std::string& value)
{
    std::string result;
    for (const char character : value) {
        if (character == '\\') result += "\\\\";
        else if (character == '"') result += "\\\"";
        else if (character == '\n') result += "\\n";
        else if (character == '\r') result += "\\r";
        else if (character == '\t') result += "\\t";
        else result += character;
    }
    return result;
}

// Position des « : » qui suivent la cle "key", ou npos. Un "key" suivi d'autre chose que « : » est une valeur
// (« "kind": "text" », un texte « font »...) : on cherche plus loin.
std::size_t key_colon(const std::string& json, const std::string& key)
{
    const std::string marker = "\"" + key + "\"";
    for (std::size_t position = json.find(marker); position != std::string::npos;
         position = json.find(marker, position + 1)) {
        std::size_t after = position + marker.size();
        while (after < json.size() && std::isspace(static_cast<unsigned char>(json[after]))) ++after;
        if (after < json.size() && json[after] == ':') return after;
    }
    return std::string::npos;
}

bool find_value(const std::string& json, const std::string& key, std::string& value)
{
    const std::size_t colon = key_colon(json, key);
    if (colon == std::string::npos) return false;
    std::size_t start = colon + 1;
    while (start < json.size() && std::isspace(static_cast<unsigned char>(json[start]))) ++start;
    if (start >= json.size() || json[start] != '"') return false;
    ++start;
    value.clear();
    bool escaped = false;
    for (std::size_t position = start; position < json.size(); ++position) {
        const char character = json[position];
        if (escaped) {
            value += character == 'n' ? '\n' : character == 'r' ? '\r' : character == 't' ? '\t' : character;
            escaped = false;
        } else if (character == '\\') escaped = true;
        else if (character == '"') return true;
        else value += character;
    }
    return false;
}

bool find_number(const std::string& json, const std::string& key, double& value)
{
    const std::size_t colon = key_colon(json, key);
    if (colon == std::string::npos) return false;
    std::size_t start = colon + 1;
    while (start < json.size() && std::isspace(static_cast<unsigned char>(json[start]))) ++start;
    char* end = nullptr;
    value = std::strtod(json.c_str() + start, &end);
    return end != json.c_str() + start;
}

std::string object_for_key(const std::string& json, const std::string& key)
{
    const std::size_t key_position = json.find("\"" + key + "\"");
    if (key_position == std::string::npos) return {};
    const std::size_t start = json.find('{', key_position);
    if (start == std::string::npos) return {};
    int depth = 0;
    bool quoted = false;
    bool escaped = false;
    for (std::size_t position = start; position < json.size(); ++position) {
        const char character = json[position];
        if (escaped) { escaped = false; continue; }
        if (character == '\\' && quoted) { escaped = true; continue; }
        if (character == '"') { quoted = !quoted; continue; }
        if (quoted) continue;
        if (character == '{') ++depth;
        if (character == '}' && --depth == 0) return json.substr(start, position - start + 1);
    }
    return {};
}

// objets du tableau qui commence a array_start ; les crochets et accolades dans les
// chaines ("{[Exp. ]{peremption}}") ne comptent pas
std::vector<std::string> array_objects(const std::string& json, std::size_t array_start)
{
    std::vector<std::string> objects;
    if (array_start >= json.size() || json[array_start] != '[') return objects;
    std::size_t start = std::string::npos;
    int depth = 0;
    bool quoted = false;
    bool escaped = false;
    for (std::size_t position = array_start; position < json.size(); ++position) {
        const char character = json[position];
        if (escaped) { escaped = false; continue; }
        if (character == '\\' && quoted) { escaped = true; continue; }
        if (character == '"') { quoted = !quoted; continue; }
        if (quoted) continue;
        if (character == '{' || character == '[') { if (depth++ == 1 && character == '{') start = position; }
        else if (character == '}' || character == ']') {
            if (--depth == 0) break;
            if (depth == 1 && character == '}' && start != std::string::npos)
                objects.push_back(json.substr(start, position - start + 1));
        }
    }
    return objects;
}
}

LabelMargins read_label_margins(const Json& label_type)
{
    const auto side = [&](const char* key, double fallback) {
        return std::clamp(label_type[key].num(fallback), 0.0, 10.0);
    };
    const double all = side("margin_mm", LabelType::kDefaultMarginMm);
    return {side("margin_top_mm", all), side("margin_bottom_mm", all), side("margin_left_mm", all),
            side("margin_right_mm", all)};
}

void write_label_margins(Json& label_type, const LabelMargins& margins)
{
    label_type["margin_mm"] = margins.top;
    if (margins.uniform()) return;
    label_type["margin_top_mm"] = margins.top;
    label_type["margin_bottom_mm"] = margins.bottom;
    label_type["margin_left_mm"] = margins.left;
    label_type["margin_right_mm"] = margins.right;
}

std::string serialize_template(const TemplateDocument& document)
{
    std::ostringstream output;
    output << "{\n  \"version\": 2,\n  \"name\": \"" << escape_json(document.name) << "\",\n"
            << "  \"category\": \"" << category_id(document.category) << "\",\n"
            << "  \"media\": {\"width_mm\": " << document.media.width_mm
            << ", \"height_mm\": " << document.media.height_mm
            << ", \"pixels_per_mm\": " << document.media.pixels_per_mm
            << ", \"orientation\": \"" << (document.media.orientation == Orientation::Portrait ? "portrait" : "landscape")
            << "\"},\n";
    // type d'etiquette ecrit seulement s'il est choisi : les modeles en format libre restent identiques
    if (document.label_type) {
        const LabelType& type = *document.label_type;
        output << "  \"label_type\": {\"name\": \"" << escape_json(type.name) << "\", \"width_mm\": " << type.width_mm
               << ", \"height_mm\": " << type.height_mm << ", \"rotation\": " << normalize_rotation(type.rotation)
               << ", \"support\": \"" << label_support_id(type.support) << "\"";
        // marges ecrites seulement si elles different du defaut : les modeles fournis restent identiques ; une
        // seule valeur si les quatre sont egales, sinon une par cote
        const LabelMargins& margins = type.margins;
        if (margins.uniform()) {
            if (std::abs(margins.top - LabelType::kDefaultMarginMm) > 1e-6)
                output << ", \"margin_mm\": " << margins.top;
        } else {
            output << ", \"margin_top_mm\": " << margins.top << ", \"margin_bottom_mm\": " << margins.bottom
                   << ", \"margin_left_mm\": " << margins.left << ", \"margin_right_mm\": " << margins.right;
        }
        output << "},\n";
        // sens du modele sur son type : ecrit seulement s'il est tourne (modeles existants inchanges)
        if (normalize_rotation(document.design_rotation) != 0)
            output << "  \"design_rotation\": " << normalize_rotation(document.design_rotation) << ",\n";
    }
    output << "  \"parameters\": {";
    // ordre stable : deux documents egaux donnent le meme texte (detection des modifications)
    const std::map<std::string, std::string> parameters(document.parameters.begin(), document.parameters.end());
    bool first = true;
    for (const auto& [key, value] : parameters) {
        if (!first) output << ", ";
        first = false;
        output << "\"" << escape_json(key) << "\": \"" << escape_json(value) << "\"";
    }
    output << "},\n  \"elements\": [\n";
    for (std::size_t index = 0; index < document.elements.size(); ++index) {
        const TemplateElement& element = document.elements[index];
        const char* kind = element.kind == ElementKind::Text ? "text" : element.kind == ElementKind::QrCode ? "qr"
                         : element.kind == ElementKind::Barcode ? "barcode" : "image";
        output << "    {\"id\": \"" << escape_json(element.id) << "\", \"kind\": \"" << kind << "\", ";
        if (element.kind == ElementKind::Text) {
            const TextElement& text = std::get<TextElement>(element.content);
            output << "\"text\": \"" << escape_json(text.text) << "\", \"x_mm\": " << text.x_mm
                    << ", \"y_mm\": " << text.y_mm << ", \"width_mm\": " << text.width_mm
                    << ", \"height_mm\": " << text.height_mm << ", \"font_size_mm\": " << text.font_size_mm
                    << ", \"bold\": " << (text.bold ? 1 : 0) << ", \"align\": \""
                    << (text.align == TextAlign::Center ? "center" : text.align == TextAlign::Right ? "right" : "left") << "\"";
            // police ecrite seulement si elle change : modeles existants identiques
            if (text.font != TextFont::Sans) output << ", \"font\": \"" << text_font_id(text.font) << "\"";
        } else if (element.kind == ElementKind::QrCode) {
            const QrElement& qr = std::get<QrElement>(element.content);
            output << "\"payload\": \"" << escape_json(qr.payload) << "\", \"x_mm\": " << qr.x_mm
                    << ", \"y_mm\": " << qr.y_mm << ", \"size_mm\": " << qr.size_mm
                    << ", \"ecc\": " << qr.ecc << ", \"quiet_zone\": " << qr.quiet_zone;
        } else if (element.kind == ElementKind::Barcode) {
            const BarcodeElement& barcode = std::get<BarcodeElement>(element.content);
            output << "\"payload\": \"" << escape_json(barcode.payload) << "\", \"x_mm\": " << barcode.x_mm
                    << ", \"y_mm\": " << barcode.y_mm << ", \"width_mm\": " << barcode.width_mm
                    << ", \"height_mm\": " << barcode.height_mm << ", \"quiet_zone\": " << barcode.quiet_zone;
        } else {
            const ImageElement& image = std::get<ImageElement>(element.content);
            output << "\"path\": \"" << escape_json(image.path) << "\", \"x_mm\": " << image.x_mm
                    << ", \"y_mm\": " << image.y_mm << ", \"width_mm\": " << image.width_mm
                    << ", \"height_mm\": " << image.height_mm << ", \"dither\": " << (image.dither ? 1 : 0)
                    << ", \"threshold\": " << image.threshold;
        }
        // rotation ecrite seulement si l'element est tourne : les modeles existants restent identiques
        if (normalize_rotation(element.rotation) != 0)
            output << ", \"rotation\": " << normalize_rotation(element.rotation);
        output << "}" << (index + 1 == document.elements.size() ? "" : ",") << "\n";
    }
    output << "  ]\n}\n";
    return output.str();
}

bool save_template(const TemplateDocument& document, const std::string& path, std::string& error)
{
    // Sous Flatpak, un dossier non partage accepte l'ecriture sans erreur (bac a sable) : refuse avant
    const std::filesystem::path directory = std::filesystem::path(path).parent_path();
    if (const std::string problem = directory_access_problem(directory, true); !problem.empty()) {
        error = problem;
        error_log("Modèle " + path + " non enregistré : " + problem, "modèles");
        return false;
    }
    errno = 0;
    std::ofstream output(path, std::ios::trunc);
    if (!output) {
        error = "Impossible d'ouvrir " + path + " en écriture : " + errno_text() + ".";
        error_log(error, "modèles");
        return false;
    }
    output << serialize_template(document);
    output.flush();
    if (!output) {
        error = "Erreur d'écriture de " + path + " : " + errno_text() + ".";
        error_log(error, "modèles");
        return false;
    }
    output.close();
    if (output.fail()) {
        error = "Erreur à la fermeture de " + path + " : " + errno_text() + ".";
        error_log(error, "modèles");
        return false;
    }
    info_log("Modèle enregistré : " + path);
    return true;
}

bool load_template(TemplateDocument& document, const std::string& path, std::string& error)
{
    errno = 0;
    std::ifstream input(path);
    if (!input) {
        error = "Impossible d'ouvrir " + path + " : " + errno_text() + ".";
        error_log(error, "modèles");
        return false;
    }
    const std::string json((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
    return parse_template(document, json, error);
}

bool parse_template(TemplateDocument& document, const std::string& json, std::string& error)
{
    TemplateDocument loaded;
    if (!find_value(json, "name", loaded.name)) { error = "Template invalide : nom absent."; return false; }
    double number = 0.0;
    if (!find_number(json, "width_mm", number)) { error = "Template invalide : largeur absente."; return false; }
    loaded.media.width_mm = number;
    if (!find_number(json, "height_mm", number)) { error = "Template invalide : hauteur absente."; return false; }
    loaded.media.height_mm = number;
    if (!find_number(json, "pixels_per_mm", number)) { error = "Template invalide : résolution absente."; return false; }
    loaded.media.pixels_per_mm = number;
    std::string category;
    if (find_value(json, "category", category))
        loaded.category = category_from_id(category);
    std::string orientation;
    if (find_value(json, "orientation", orientation))
        loaded.media.orientation = orientation.rfind("portrait", 0) == 0 ? Orientation::Portrait : Orientation::Landscape;
    // type d'etiquette (apres "media" : les cles width_mm / height_mm lues plus haut sont celles du format)
    const Json label_type = Json::parse(object_for_key(json, "label_type"));
    if (label_type.is_object() && !label_type["name"].str().empty()) {
        LabelType type;
        type.name = label_type["name"].str();
        type.width_mm = std::clamp(label_type["width_mm"].num(type.width_mm), 1.0, 300.0);
        type.height_mm = std::clamp(label_type["height_mm"].num(type.height_mm), 1.0, 500.0);
        type.rotation = normalize_rotation(static_cast<int>(std::lround(label_type["rotation"].num(0.0))));
        type.support = label_support_from_id(label_type["support"].str());
        type.margins = read_label_margins(label_type);
        loaded.label_type = type;
        // sens du modele sur son type (absent : 0, comme le type)
        double design_rotation = 0.0;
        if (find_number(json, "design_rotation", design_rotation))
            loaded.design_rotation = normalize_rotation(static_cast<int>(std::lround(design_rotation)));
    }
    // valeurs d'apercu des placeholders : objet JSON {"nom": "valeur", ...}
    const Json parameters = Json::parse(object_for_key(json, "parameters"));
    for (const auto& [key, value] : parameters.members())
        loaded.parameters[key] = value.str();
    const std::size_t elements_start = json.find("\"elements\"");
    if (elements_start != std::string::npos) {
        const std::size_t array_start = json.find('[', elements_start);
        for (const std::string& object : array_objects(json, array_start)) {
            std::string id;
            std::string kind;
            if (!find_value(object, "id", id) || !find_value(object, "kind", kind)) continue;
            double rotation = 0.0;
            find_number(object, "rotation", rotation);
            const std::size_t loaded_count = loaded.elements.size();
            if (kind == "text") {
                TextElement text;
                double x = 0.0;
                find_value(object, "text", text.text);
                find_number(object, "x_mm", x); text.x_mm = static_cast<float>(x);
                find_number(object, "y_mm", x); text.y_mm = static_cast<float>(x);
                find_number(object, "width_mm", x); text.width_mm = static_cast<float>(x);
                find_number(object, "height_mm", x); text.height_mm = static_cast<float>(x);
                find_number(object, "font_size_mm", x); text.font_size_mm = static_cast<float>(x);
                if (find_number(object, "bold", x)) text.bold = x != 0.0;
                std::string align;
                if (find_value(object, "align", align))
                    text.align = align == "center" ? TextAlign::Center : align == "right" ? TextAlign::Right : TextAlign::Left;
                std::string font;
                if (find_value(object, "font", font)) text.font = text_font_from_id(font);
                loaded.elements.push_back({id, ElementKind::Text, text});
            } else if (kind == "qr") {
                QrElement qr;
                double x = 0.0;
                find_value(object, "payload", qr.payload);
                find_number(object, "x_mm", x); qr.x_mm = static_cast<float>(x);
                find_number(object, "y_mm", x); qr.y_mm = static_cast<float>(x);
                find_number(object, "size_mm", x); qr.size_mm = static_cast<float>(x);
                if (find_number(object, "ecc", x)) qr.ecc = std::clamp(static_cast<int>(x), 0, 3);
                if (find_number(object, "quiet_zone", x)) qr.quiet_zone = std::clamp(static_cast<int>(x), 0, 8);
                loaded.elements.push_back({id, ElementKind::QrCode, qr});
            } else if (kind == "barcode") {
                BarcodeElement barcode;
                double x = 0.0;
                find_value(object, "payload", barcode.payload);
                find_number(object, "x_mm", x); barcode.x_mm = static_cast<float>(x);
                find_number(object, "y_mm", x); barcode.y_mm = static_cast<float>(x);
                find_number(object, "width_mm", x); barcode.width_mm = static_cast<float>(x);
                find_number(object, "height_mm", x); barcode.height_mm = static_cast<float>(x);
                if (find_number(object, "quiet_zone", x)) barcode.quiet_zone = std::clamp(static_cast<int>(x), 0, 20);
                loaded.elements.push_back({id, ElementKind::Barcode, barcode});
            } else if (kind == "image") {
                ImageElement image;
                double x = 0.0;
                find_value(object, "path", image.path);
                find_number(object, "x_mm", x); image.x_mm = static_cast<float>(x);
                find_number(object, "y_mm", x); image.y_mm = static_cast<float>(x);
                find_number(object, "width_mm", x); image.width_mm = static_cast<float>(x);
                find_number(object, "height_mm", x); image.height_mm = static_cast<float>(x);
                if (find_number(object, "dither", x)) image.dither = x != 0.0;
                if (find_number(object, "threshold", x)) image.threshold = static_cast<int>(x);
                loaded.elements.push_back({id, ElementKind::Image, image});
            }
            if (loaded.elements.size() > loaded_count)
                loaded.elements.back().rotation = normalize_rotation(static_cast<int>(std::lround(rotation)));
        }
    }
    document = std::move(loaded);
    return true;
}

} // namespace qrprotec