// Etiquettes d'une demande d'impression (app/src/app/label_jobs.cpp), communes au poste et a l'apercu du bureau web
// (app/wasm/request_api.cpp) : choix du modele selon le style du type d'item, taches, a dechirer, planche, puis
// remplissage. Les modeles fournis (app/templates/*.qr) sont relus, jamais modifies.
#include "app/label_jobs.hpp"
#include "core/json.hpp"
#include "core/placeholders.hpp"
#include "core/template_io.hpp"

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <map>
#include <string>

using namespace qrprotec;

// verifie aussi en Release (assert ne fait rien avec NDEBUG)
#define CHECK(condition)                                                                                               \
  do {                                                                                                                 \
    if (!(condition)) {                                                                                                \
      std::fprintf(stderr, "%s:%d : %s\n", __FILE__, __LINE__, #condition);                                            \
      std::exit(1);                                                                                                    \
    }                                                                                                                  \
  } while (0)

namespace {

// modele de chaque usage parmi les fichiers fournis (premier du dossier fait pour lui, comme le poste sans reglage)
std::map< std::string, TemplateDocument > provided_models() {
  std::map< std::string, TemplateDocument > models;
  std::map< std::string, std::string >      files;
  for (const auto &entry : std::filesystem::directory_iterator(QRPROTEC_TEMPLATES_SOURCE))
    if (entry.path().extension() == ".qr")
      files[entry.path().filename().string()] = entry.path().string();
  for (const auto &[name, path] : files) {
    std::ifstream     input(path);
    const std::string text((std::istreambuf_iterator< char >(input)), std::istreambuf_iterator< char >());
    TemplateDocument  document;
    std::string       error;
    CHECK(parse_template(document, text, error));
    models.emplace(category_id(document.category), document);
  }
  return models;
}

LabelJobContext context_with(const std::map< std::string, TemplateDocument > &models, std::vector< std::string > &notices) {
  LabelJobContext context;
  context.load = [&models](TemplateCategory category, TemplateDocument &document, std::string &) {
    const auto found = models.find(category_id(category));
    if (found == models.end())
      return ModelLookup::Missing;
    document = found->second;
    return ModelLookup::Found;
  };
  context.notice     = [&notices](const std::string &message, bool) { notices.push_back(message); };
  context.today      = "31/12/2026";
  context.printed_by = "Hippolyte M.";
  context.title      = "PROTECTION CIVILE";
  return context;
}

Json item(const std::string &iid, const std::string &style, int tasks = 0, bool tear = false) {
  Json row;
  row["iid"]         = iid;
  row["type"]        = "compre";
  row["type_name"]   = "Compresses";
  row["label_style"] = style;
  row["tear_off"]    = tear;
  row["peremption"]  = "2027-12-31";
  row["tasks"]       = Json::array();
  for (int index = 0; index < tasks; ++index)
    row["tasks"].push_back("Vérifier " + std::to_string(index));
  return row;
}

std::vector< LabelJob > jobs_of(const Json &request, const LabelJobContext &context) {
  std::vector< LabelJob > jobs;
  for (const LabelGroup &group : request_label_groups(request))
    make_label_jobs(group.category, group.labels, group.what, context, jobs);
  return jobs;
}

void test_item_styles() {
  const auto                 models = provided_models();
  std::vector< std::string > notices;
  const LabelJobContext      context = context_with(models, notices);
  Json                       request;
  request["kind"]  = "reprint";
  request["items"] = Json::array();
  request["items"].push_back(item("a1", "qr"));
  request["items"].push_back(item("a2", "barcode"));
  request["items"].push_back(item("a3", "qr", 2));
  request["items"].push_back(item("a4", "small", 0, true));
  const std::vector< LabelJob > jobs = jobs_of(request, context);
  CHECK(jobs.size() == 4);
  CHECK(jobs[0].document.category == TemplateCategory::Item);
  CHECK(jobs[1].document.category == TemplateCategory::ItemBarcode);
  CHECK(jobs[2].document.category == TemplateCategory::TaskItem);
  CHECK(jobs[3].document.category == TemplateCategory::ItemSmallTear);
  CHECK(jobs[0].description == "Remplacement 1/4");
  CHECK(jobs[0].document.parameters.at("iid") == "a1");
  CHECK(jobs[0].document.parameters.at("printed_by") == "Hippolyte M.");
  CHECK(jobs[0].document.parameters.at("today") == "31/12/2026");
  CHECK(jobs[2].sources == std::vector< int >{ 2 });
  CHECK(notices.empty());
}

void test_sheet_and_missing_model() {
  auto                       models = provided_models();
  std::vector< std::string > notices;
  const LabelJobContext      context = context_with(models, notices);
  // planche : les items qui se suivent la remplissent, une etiquette porte plusieurs items
  Json request;
  request["kind"]  = "received";
  request["items"] = Json::array();
  for (int index = 0; index < 3; ++index)
    request["items"].push_back(item("s" + std::to_string(index), "sheet"));
  const std::vector< LabelJob > sheets = jobs_of(request, context);
  CHECK(!sheets.empty());
  CHECK(sheets[0].document.category == TemplateCategory::ItemSheet);
  std::size_t carried = 0;
  for (const LabelJob &job : sheets)
    carried += job.sources.size();
  CHECK(carried == 3);
  // sans modele pour l'usage : code seul, et le poste le dit
  models.erase(category_id(TemplateCategory::LotPublic));
  std::vector< std::string > missing;
  const LabelJobContext      without = context_with(models, missing);
  Json                       lot;
  lot["kind"]                 = "lot";
  lot["lot_data"]["id"]       = "sacpse00000001";
  lot["lot_data"]["name"]     = "Sac A";
  lot["options"]["public"]    = true;
  lot["options"]["key"]       = true;
  const std::vector< LabelJob > lot_jobs = jobs_of(lot, without);
  CHECK(lot_jobs.size() == 2);
  CHECK(lot_jobs[0].document.name == "QR seul");
  CHECK(lot_jobs[0].description == "Lot Sac A (publique)");
  CHECK(lot_jobs[1].document.category == TemplateCategory::LotPrivate);
  CHECK(missing.size() == 1);
}

void test_request_kinds() {
  Json card;
  card["kind"]                     = "card";
  card["user_data"]["prenom"]      = "Paul";
  card["user_data"]["nom"]         = "Martin";
  CHECK(request_label_groups(card).empty()); // cle du badge inconnue : rien
  card["user_data"]["badge_url"]   = "https://qrprotec.example.org/badge?m=S001&key=APERCU";
  const std::vector< LabelGroup > groups = request_label_groups(card);
  CHECK(groups.size() == 1 && groups[0].category == TemplateCategory::User && groups[0].what == "Badge de Paul Martin");
  Json labels;
  labels["kind"] = "labels"; // deja rendues par un autre ordinateur
  CHECK(request_label_groups(labels).empty());
  Json packs;
  packs["kind"]       = "packs";
  packs["packs_data"] = Json::array();
  packs["packs_data"].push_back(Json::object());
  packs["packs_data"].push_back(Json::object());
  const std::vector< LabelGroup > pack_groups = request_label_groups(packs);
  CHECK(pack_groups.size() == 1 && pack_groups[0].labels.size() == 2 && pack_groups[0].what == "Paquets");
}

} // namespace

int main() {
  test_item_styles();
  test_sheet_and_missing_model();
  test_request_kinds();
  std::puts("label_jobs_test ok");
  return 0;
}
