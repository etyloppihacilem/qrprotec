// Voir request_api.hpp
#include "request_api.hpp"

#include "app/label_jobs.hpp"
#include "core/json.hpp"
#include "core/template_io.hpp"
#include "render/raster.hpp"

#include <algorithm>
#include <map>

namespace qrprotec::request_api {

namespace {

Json parse_object(const std::string &text, std::string &error) {
  if (text.empty())
    return Json::object();
  Json value = Json::parse(text, &error);
  if (error.empty() && !value.is_object())
    error = "objet attendu";
  return value;
}

} // namespace

std::string request_usages(const std::string &request_json) {
  std::string error;
  const Json  request = parse_object(request_json, error);
  Json        result  = Json::object();
  if (!error.empty()) {
    result["ok"]    = false;
    result["error"] = "Demande illisible : " + error;
    return result.dump();
  }
  std::vector< std::string > usages;
  for (const LabelGroup &group : request_label_groups(request))
    for (const Parameters &label : group.labels)
      for (const TemplateCategory category : label_category_chain(group.category, label))
        if (std::find(usages.begin(), usages.end(), category_id(category)) == usages.end())
          usages.push_back(category_id(category));
  Json list = Json::array();
  for (const std::string &usage : usages)
    list.push_back(usage);
  result["ok"]     = true;
  result["error"]  = "";
  result["usages"] = list;
  return result.dump();
}

Preview request_preview(const std::string &request_json, const std::string &models_json, const std::string &context_json) {
  Preview     preview;
  std::string error;
  const Json  request = parse_object(request_json, error);
  const Json  models  = error.empty() ? parse_object(models_json, error) : Json::object();
  const Json  given   = error.empty() ? parse_object(context_json, error) : Json::object();
  if (!error.empty()) {
    preview.error = "Aperçu illisible : " + error;
    return preview;
  }
  LabelJobContext context;
  // modele de l'usage donne par le bureau (modeles gardes par le serveur), lu comme le poste lit un fichier .qr
  context.load = [&models](TemplateCategory category, TemplateDocument &document, std::string &failure) {
    const Json &text = models[category_id(category)];
    if (text.str().empty())
      return ModelLookup::Missing;
    return parse_template(document, text.str(), failure) ? ModelLookup::Found : ModelLookup::Broken;
  };
  context.notice = [&preview](const std::string &message, bool) {
    if (std::find(preview.notices.begin(), preview.notices.end(), message) == preview.notices.end())
      preview.notices.push_back(message);
  };
  context.today           = given["today"].str();
  context.printed_by      = given["printed_by"].str();
  context.title           = given["title"].str();
  context.label_width_mm  = static_cast< float >(given["label_width_mm"].num(40.0));
  context.label_height_mm = static_cast< float >(given["label_height_mm"].num(30.0));
  const std::vector< LabelGroup > groups = request_label_groups(request);
  for (std::size_t index = 0; index < groups.size(); ++index) {
    std::vector< LabelJob > jobs;
    make_label_jobs(groups[index].category, groups[index].labels, groups[index].what, context, jobs);
    for (LabelJob &job : jobs) {
      PreviewJob shown;
      shown.description    = job.description;
      shown.usage          = category_id(job.document.category);
      shown.model          = job.document.name;
      shown.sources        = job.sources;
      shown.group          = static_cast< int >(index);
      shown.rendered.image = render_template(job.document);
      shown.rendered.ok    = shown.rendered.image.width > 0 && shown.rendered.image.height > 0;
      if (!shown.rendered.ok)
        shown.rendered.error = "Rendu vide.";
      preview.jobs.push_back(std::move(shown));
    }
  }
  preview.ok = true;
  return preview;
}

} // namespace qrprotec::request_api
