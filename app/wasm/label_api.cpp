// Voir label_api.hpp
#include "label_api.hpp"

#include "core/codes.hpp"
#include "core/json.hpp"
#include "core/placeholders.hpp"
#include "core/template_io.hpp"
#include "render/label_types.hpp"

#include <algorithm>
#include <optional>
#include <utility>

namespace qrprotec::label_api {

namespace {

Json failure(const std::string &error) {
  Json result      = Json::object();
  result["ok"]    = false;
  result["error"] = error;
  return result;
}

Json placeholder_list(const std::vector< PlaceholderInfo > &list) {
  Json items = Json::array();
  for (const PlaceholderInfo &placeholder : list) {
    Json item           = Json::object();
    item["name"]        = placeholder.name;
    item["description"] = placeholder.description;
    item["example"]     = placeholder.example;
    items.push_back(item);
  }
  return items;
}

Json text_result(const TemplateDocument &document) {
  Json result      = Json::object();
  result["ok"]    = true;
  result["error"] = "";
  result["text"]  = serialize_template(document);
  return result;
}

// type d'etiquette lu par le meme code que les .qr : dans un modele vide
bool parse_label_type(const std::string &type_json, std::optional< LabelType > &type, std::string &error) {
  type.reset();
  if (type_json.empty() || type_json == "null")
    return true;
  std::string parse_error;
  if (!Json::parse(type_json, &parse_error).is_object() || !parse_error.empty()) {
    error = "Type d'étiquette : objet JSON attendu";
    return false;
  }
  TemplateDocument document;
  const std::string wrapper = "{\"version\": 2, \"name\": \"type\", \"media\": {\"width_mm\": 40, \"height_mm\": 30, "
                              "\"pixels_per_mm\": 8}, \"label_type\": " + type_json + ", \"elements\": []}";
  if (!parse_template(document, wrapper, error))
    return false;
  if (!document.label_type) {
    error = "Type d'étiquette invalide (nom manquant ?)";
    return false;
  }
  type = document.label_type;
  return true;
}

} // namespace

std::string apply_label_type(const std::string &text, const std::string &type_json) {
  TemplateDocument document;
  std::string      error;
  std::optional< LabelType > type;
  if (!parse_template(document, text, error) || !parse_label_type(type_json, type, error))
    return failure(error).dump();
  if (type) {
    document.label_type = type;
    apply_label_type(document); // sens du modele garde
  } else {
    // format libre : le format reste celui du canevas, sans sens de modele
    const double width       = document.media.oriented_width_mm();
    const double height      = document.media.oriented_height_mm();
    document.label_type.reset();
    document.design_rotation = 0;
    document.media.width_mm  = width;
    document.media.height_mm = height;
    document.media.orientation = Orientation::Landscape;
  }
  return text_result(document).dump();
}

std::string set_design_rotation(const std::string &text, int quarters) {
  TemplateDocument document;
  std::string      error;
  if (!parse_template(document, text, error))
    return failure(error).dump();
  if (!document.label_type)
    return failure("Sens du modèle : choisissez d'abord un type d'étiquette").dump();
  document.design_rotation = normalize_rotation(quarters * 90);
  apply_label_type(document);
  return text_result(document).dump();
}

std::string set_category(const std::string &text, const std::string &category) {
  TemplateDocument document;
  std::string      error;
  if (!parse_template(document, text, error))
    return failure(error).dump();
  document.category = category_from_id(category);
  for (const auto &[name, value] : example_parameters(document.category))
    document.parameters.emplace(name, value);
  apply_live_examples(document.parameters, document.category);
  return text_result(document).dump();
}

std::string new_template(double width_mm, double height_mm, const std::string &title) {
  TemplateDocument document;
  const float      width     = static_cast< float >(std::clamp(width_mm, 1.0, 300.0));
  const float      height    = static_cast< float >(std::clamp(height_mm, 1.0, 300.0));
  document.media.width_mm    = width;
  document.media.height_mm   = height;
  document.parameters["code"]  = "QRProtec default";
  document.parameters["titre"] = title;
  const float qr = std::max(5.0f, std::min(width, height) * 0.5f);
  document.elements.push_back({ "title", ElementKind::Text, TextElement{ "{{code}}", 2.0f, 2.0f, width - 4.0f, 8.0f, 3.0f } });
  document.elements.push_back({ "qr", ElementKind::QrCode, QrElement{ "{{code}}", (width - qr) / 2.0f, height - qr - 2.0f, qr } });
  return text_result(document).dump();
}

std::string label_type_info(const std::string &type_json) {
  std::optional< LabelType > type;
  std::string                error;
  if (!parse_label_type(type_json, type, error) || !type)
    return failure(error.empty() ? std::string("Type d'étiquette attendu") : error).dump();
  TemplateDocument document;
  document.label_type = type;
  apply_label_type(document);
  const std::string serialized = serialize_template(document);
  Json result                = Json::object();
  result["ok"]               = true;
  result["error"]            = "";
  result["summary"]          = type->summary();
  result["design_width_mm"]  = type->design_width_mm();
  result["design_height_mm"] = type->design_height_mm();
  result["type"]             = Json::parse(serialized)["label_type"];
  return result.dump();
}

void configure(const std::string &public_base_url, const std::string &code_prefix) {
  set_public_base_url(public_base_url);
  set_code_prefix(code_prefix);
}

std::string normalize(const std::string &text) {
  TemplateDocument document;
  std::string      error;
  if (!parse_template(document, text, error))
    return failure(error).dump();
  Json result      = Json::object();
  result["ok"]    = true;
  result["error"] = "";
  result["text"]  = serialize_template(document);
  return result.dump();
}

std::string validate(const std::string &text) {
  TemplateDocument document;
  std::string      error;
  if (!parse_template(document, text, error))
    return failure(error).dump();
  Json issues = Json::array();
  for (const ValidationIssue &issue : qrprotec::validate(document)) {
    Json item       = Json::object();
    item["message"] = issue.message;
    item["element"] = issue.element_id;
    issues.push_back(item);
  }
  Json result       = Json::object();
  result["ok"]     = true;
  result["error"]  = "";
  result["issues"] = issues;
  return result.dump();
}

std::string categories() {
  Json list = Json::array();
  for (const CategoryInfo &info : template_categories()) {
    Json item            = Json::object();
    item["id"]           = info.id;
    item["label"]        = info.label;
    item["description"]  = info.description;
    item["placeholders"] = placeholder_list(info.placeholders);
    list.push_back(item);
  }
  Json result          = Json::object();
  result["categories"] = list;
  result["common"]     = placeholder_list(common_placeholders());
  return result.dump();
}

std::string info(const std::string &text, const std::string &title) {
  TemplateDocument document;
  std::string      error;
  if (!parse_template(document, text, error))
    return failure(error).dump();
  apply_live_examples(document.parameters, document.category); // valeurs de l'apercu, comme render
  fill_example_parameters(document, find_placeholders(document), title);
  Json result              = Json::object();
  result["ok"]            = true;
  result["error"]         = "";
  result["name"]          = document.name;
  result["category"]      = category_id(document.category);
  result["width_mm"]      = document.media.oriented_width_mm();
  result["height_mm"]     = document.media.oriented_height_mm();
  result["pixels_per_mm"] = document.media.pixels_per_mm;
  result["label_type"]    = nullptr;
  result["margins"]       = nullptr;
  if (const std::optional< LabelType > type = printed_label_type(document)) {
    Json label           = Json::object();
    label["name"]        = type->name;
    label["summary"]     = type->summary();
    result["label_type"] = label;
    const LabelMargins margins = type->design_margins();
    Json frame                 = Json::object();
    frame["top"]               = margins.top;
    frame["bottom"]            = margins.bottom;
    frame["left"]              = margins.left;
    frame["right"]             = margins.right;
    result["margins"]          = frame;
  }
  Json boxes   = Json::array();
  Json modules = Json::object();
  for (const TemplateElement &element : document.elements) {
    float       x = 0, y = 0, w = 0, h = 0;
    std::string kind;
    if (element.kind == ElementKind::Text) {
      const TextElement &content = std::get< TextElement >(element.content);
      x = content.x_mm, y = content.y_mm, w = content.width_mm, h = content.height_mm, kind = "text";
    } else if (element.kind == ElementKind::QrCode) {
      const QrElement &content = std::get< QrElement >(element.content);
      x = content.x_mm, y = content.y_mm, w = content.size_mm, h = content.size_mm, kind = "qr";
      modules[element.id] = qr_module_pixels(content, resolve_parameters(content.payload, document.parameters),
                                             document.media.pixels_per_mm);
    } else if (element.kind == ElementKind::Barcode) {
      const BarcodeElement &content = std::get< BarcodeElement >(element.content);
      x = content.x_mm, y = content.y_mm, w = content.width_mm, h = content.height_mm, kind = "barcode";
      modules[element.id] = barcode_module_pixels(content, resolve_parameters(content.payload, document.parameters),
                                                  document.media.pixels_per_mm);
    } else {
      const ImageElement &content = std::get< ImageElement >(element.content);
      x = content.x_mm, y = content.y_mm, w = content.width_mm, h = content.height_mm, kind = "image";
    }
    if (quarter_turned(element))
      std::swap(w, h);
    Json box     = Json::object();
    box["id"]    = element.id;
    box["kind"]  = kind;
    box["x"]     = x;
    box["y"]     = y;
    box["w"]     = w;
    box["h"]     = h;
    box["rotation"] = element.rotation;
    boxes.push_back(box);
  }
  result["boxes"]      = boxes;
  result["qr_modules"] = modules;
  Json issues = Json::array();
  for (const ValidationIssue &issue : qrprotec::validate(document)) {
    Json item       = Json::object();
    item["message"] = issue.message;
    item["element"] = issue.element_id;
    issues.push_back(item);
  }
  result["issues"] = issues;
  Json names       = Json::array();
  for (const std::string &name : find_placeholders(document))
    names.push_back(name);
  result["placeholders"] = names;
  Json parameters        = Json::object(); // valeurs de l'apercu (exemples), pour pre-remplir un test
  for (const std::string &name : find_placeholders(document))
    if (const auto found = document.parameters.find(name); found != document.parameters.end())
      parameters[name] = found->second;
  result["parameters"] = parameters;
  return result.dump();
}

std::string placeholders(const std::string &text) {
  TemplateDocument document;
  std::string      error;
  if (!parse_template(document, text, error))
    return failure(error).dump();
  Json names = Json::array();
  for (const std::string &name : find_placeholders(document))
    names.push_back(name);
  Json result             = Json::object();
  result["ok"]           = true;
  result["error"]        = "";
  result["placeholders"] = names;
  return result.dump();
}

Rendered render(const std::string &text, const std::string &values_json, const std::string &title) {
  Rendered         rendered;
  TemplateDocument document;
  if (!parse_template(document, text, rendered.error))
    return rendered;
  // comme l'editeur du poste : load_document (codes a jour) puis refresh_placeholders (exemples manquants)
  apply_live_examples(document.parameters, document.category);
  fill_example_parameters(document, find_placeholders(document), title);
  if (!values_json.empty()) {
    std::string parse_error;
    const Json  values = Json::parse(values_json, &parse_error);
    if (!parse_error.empty() || !(values.is_object() || values.is_null())) {
      rendered.error = "Valeurs invalides : " + (parse_error.empty() ? std::string("objet attendu") : parse_error);
      return rendered;
    }
    for (const auto &[name, value] : values.members())
      if (name != "titre") // comme un item scanne dans l'editeur du poste
        document.parameters[name] = value.str();
  }
  rendered.image = render_template(document);
  rendered.ok    = rendered.image.width > 0 && rendered.image.height > 0;
  if (!rendered.ok)
    rendered.error = "Rendu vide.";
  return rendered;
}

} // namespace qrprotec::label_api
