// Voir label_api.hpp
#include "label_api.hpp"

#include "core/codes.hpp"
#include "core/json.hpp"
#include "core/placeholders.hpp"
#include "core/template_io.hpp"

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

} // namespace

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
