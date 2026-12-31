/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          app_data.cpp
        -\-    _|__
         |\___/  . \        Created on 16 Nov. 2026 at 19:40
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

// App (suite de app.cpp) : Donnees du serveur (types, lots, stock, taches, previsions) et impressions d'etiquettes.

#include "app.hpp"
#include "../net/front_config.hpp"
#include "../core/french.hpp"
#include "../core/plural.hpp"
#include "../printer/logging.hpp"
#include "../render/label_types.hpp"

#include "../ui/inateck.hpp"
#include "../ui/label_preview.hpp"
#include "../ui/widgets.hpp"
#include "../ui/windows/windows.hpp"
#include "label_jobs.hpp"
#include "labels.hpp"
#include "../core/paths.hpp"
#include "../core/template_io.hpp"

#include "imgui_internal.h"
#include "imgui_stdlib.h"

#include <algorithm>
#include <cmath>
#include <cctype>
#include <cstdlib>
#include <ctime>
#include <iterator>
#include <map>
#include <random>
#include <set>
#include <utility>

namespace qrprotec {

// Donnees

void App::refresh_item_types() {
  api.get("/api/item-types/", [this](const ApiResult &result) {
    if (result.ok) {
      catalog.item_types = result.data;
      ++catalog.item_types_version;
    }
  });
}

void App::refresh_lot_types() {
  api.get("/api/lot-types/", [this](const ApiResult &result) {
    if (result.ok) {
      catalog.lot_types = result.data;
      ++catalog.lot_types_version;
    }
    else
      notify("Types de lots : " + result.error, true);
  });
}

void App::refresh_lots(bool quiet) {
  next_lots_poll_      = ImGui::GetTime() + 120.0;
  catalog.loading_lots = true;
  api.get("/api/lots/", [this, quiet](const ApiResult &result) {
    catalog.loading_lots = false;
    if (result.ok) {
      catalog.lots = result.data;
      ++catalog.lots_version;
    }
    else if (!quiet)
      notify("Lots : " + result.error, true);
  });
}

void App::refresh_users() {
  api.get("/api/users/", [this](const ApiResult &result) {
    if (result.ok) {
      catalog.users = result.data;
      ++catalog.users_version;
    }
    else
      notify("Utilisateurs : " + result.error, true);
  });
}

void App::refresh_stock() {
  catalog.loading_stock = true;
  api.get("/api/stock/?soon_days=" + std::to_string(settings.expiring_soon_days), [this](const ApiResult &result) {
    catalog.loading_stock = false;
    if (result.ok)
      catalog.stock = result.data;
    else
      notify("Stocks : " + result.error, true);
  });
}

void App::refresh_tasks() {
  catalog.loading_tasks = true;
  api.get("/api/tasks/", [this](const ApiResult &result) {
    catalog.loading_tasks = false;
    if (result.ok)
      catalog.tasks = result.data;
    else
      notify("Tâches : " + result.error, true);
  });
}

void App::refresh_events() {
  catalog.loading_events = true;
  api.get("/api/events/?days=" + std::to_string(catalog.events_days), [this](const ApiResult &result) {
    catalog.loading_events = false;
    if (result.ok)
      catalog.events = result.data;
    else
      notify("À venir : " + result.error, true);
  });
}

void App::min_advice_action(const std::string &type, const std::string &name, const std::string &action) {
  Json body = Json::object();
  add_identity(body);
  body["type"]   = Json(type);
  body["action"] = Json(action);
  api.post("/api/min-advice/", body, [this, name, action](const ApiResult &result) {
    if (identity_refused(result))
      return;
    if (!result.ok) {
      notify("Minimum : " + result.error, true);
      return;
    }
    catalog.forecast["min_advice"] = result.data;
    refresh_item_types();
    refresh_tasks();
    notify(name + (action == "ignore"     ? " : recommandation ignorée."
                   : action == "unignore" ? " : recommandation de nouveau proposée."
                                          : " : minimum en stock mis à jour."));
  });
}

void App::todo_done(long long id, const std::string &title) {
  Json body = Json::object();
  add_identity(body);
  api.post("/api/todos/" + std::to_string(id) + "/done/", body, [this, title](const ApiResult &result) {
    if (identity_refused(result))
      return;
    if (!result.ok) {
      notify("Rappel : " + result.error, true);
      return;
    }
    catalog.tasks = result.data["tasks"];
    refresh_events();
    notify("« " + title + " » fait.");
  });
}

void App::place_order(const std::string &type, const std::string &name, int quantity) {
  Json body = Json::object();
  add_identity(body);
  body["type"]     = Json(type);
  body["quantity"] = Json(quantity);
  api.post("/api/orders/", body, [this, name, quantity](const ApiResult &result) {
    if (identity_refused(result))
      return;
    if (!result.ok) {
      notify("Commande : " + result.error, true);
      return;
    }
    catalog.tasks = result.data;
    refresh_events(); // la commande recommandee quitte « À venir »
    notify("Commande de " + std::to_string(quantity) + " × " + name
           + " enregistrée. Complétez-la : fournisseur, quantité et prix (tâche « Compléter la commande »).");
  });
}

void App::cancel_order(long long id, const std::string &name) {
  Json body = Json::object();
  add_identity(body);
  api.post("/api/orders/" + std::to_string(id) + "/cancel/", body, [this, name](const ApiResult &result) {
    if (identity_refused(result))
      return;
    if (!result.ok) {
      notify("Commande : " + result.error, true);
      return;
    }
    catalog.tasks = result.data;
    notify("Commande de " + name + " décochée.");
  });
}

void App::mark_lot_used(const std::string &lot_id, const std::string &name) {
  require_login("marquer ce lot comme utilisé", [this, lot_id, name]() {
    Json body = Json::object();
    add_identity(body);
    api.post("/api/lots/" + lot_id + "/used/", body, [this, name](const ApiResult &result) {
      if (identity_refused(result))
        return;
      if (!result.ok) {
        notify("Marquer comme utilisé : " + result.error, true);
        return;
      }
      notify(name + " marqué utilisé : vérif recommandée pour les suivants.");
      refresh_lots();
    });
  });
}

void App::refresh_forecast() {
  catalog.loading_forecast = true;
  api.get("/api/stock/forecast/?months=6&lead_days=" + std::to_string(settings.order_lead_days)
            + "&history_months=" + std::to_string(settings.forecast_history_months),
          [this](const ApiResult &result) {
            catalog.loading_forecast = false;
            if (result.ok)
              catalog.forecast = result.data;
            else
              notify("Prévisions : " + result.error, true);
          });
}

TemplateDocument App::qr_only_template(TemplateCategory category) const {
  return qrprotec::qr_only_template(category, settings.label_width_mm, settings.label_height_mm);
}

bool App::build_label_jobs(TemplateCategory category, const std::vector< Parameters > &labels, const std::string &what,
                           std::vector< PrintJob > &jobs) {
  // modele configure pour cet usage, sinon premier modele du dossier fait pour lui (ex : scelle.qr) ; vide sinon
  const auto model_path = [this](TemplateCategory wanted) {
    const CategoryInfo &info = category_info(wanted);
    std::string         path;
    if (const auto configured = settings.label_templates.find(info.id); configured != settings.label_templates.end())
      path = configured->second;
    for (const auto &candidate : path.empty() ? glob_templates("*.qr") : std::vector< std::filesystem::path >{}) {
      TemplateDocument document;
      std::string      ignored;
      if (load_template(document, candidate.string(), ignored) && document.category == wanted) {
        path = candidate.filename().string();
        break;
      }
    }
    return path;
  };
  // choix du modele de chaque etiquette et remplissage : label_jobs.cpp, commun avec l'apercu du bureau web
  LabelJobContext context;
  context.load = [&model_path](TemplateCategory wanted, TemplateDocument &document, std::string &error) {
    const std::string path = model_path(wanted);
    if (path.empty())
      return ModelLookup::Missing;
    return build_label(path, {}, document, error) ? ModelLookup::Found : ModelLookup::Broken;
  };
  context.notice          = [this](const std::string &message, bool error) { notify(message, error); };
  context.today           = today().display();
  context.printed_by      = user_name();
  context.title           = settings.label_title;
  context.label_width_mm  = settings.label_width_mm;
  context.label_height_mm = settings.label_height_mm;
  std::vector< LabelJob > built;
  if (!make_label_jobs(category, labels, what, context, built))
    return false;
  for (LabelJob &job : built) {
    PrintJob print;
    print.description = std::move(job.description);
    print.document    = std::move(job.document);
    jobs.push_back(std::move(print));
  }
  return true;
}

bool App::build_group_jobs(const std::vector< LabelGroup > &groups, std::vector< PrintJob > &jobs) {
  const std::size_t before = jobs.size();
  for (const LabelGroup &group : groups)
    build_label_jobs(group.category, group.labels, group.what, jobs);
  return jobs.size() > before;
}

bool App::print_labels(TemplateCategory category, const std::vector< Parameters > &labels, const std::string &what) {
  std::vector< PrintJob > jobs;
  if (!build_label_jobs(category, labels, what, jobs))
    return false;
  print_documents(std::move(jobs));
  return true;
}

bool App::preview_labels(TemplateCategory category, const std::vector< Parameters > &labels, const std::string &what) {
  std::vector< PrintJob > jobs;
  if (!build_label_jobs(category, labels, what, jobs))
    return false;
  preview_jobs(std::move(jobs), what);
  return true;
}

// Etiquettes d'un scellage : celle collee sur le scelle (elle tient lieu d'etiquette publique) et l'etiquette
// d'ouverture rangee dans le lot (son scan ouvre le scelle). Meme apercu partout ou l'on scelle un lot.
void App::preview_seal_labels(const Json &lot) {
  std::vector< PrintJob > jobs;
  build_group_jobs(seal_label_groups(lot), jobs);
  preview_jobs(std::move(jobs), "Scellé " + lot["name"].str());
}

// Memes etiquettes, envoyees du compte rendu web d'une vérif (gestion, admins) : le serveur a scelle le lot au
// lancement de l'impression, elles partent directement a l'imprimante comme les autres impressions en attente
void App::print_seal_labels(const Json &lot) {
  std::vector< PrintJob > jobs;
  build_group_jobs(seal_label_groups(lot), jobs);
  if (jobs.empty())
    return;
  print_documents(std::move(jobs));
  notify("Lot " + lot["name"].str()
         + " scellé : rangez l'étiquette d'ouverture dans le lot et collez celle du scellé sur le scellé.");
  refresh_lots();
}

void App::preview_jobs(std::vector< PrintJob > jobs, const std::string &title) {
  if (jobs.empty())
    return;
  preview.jobs    = std::move(jobs);
  preview.title   = title;
  preview.index   = 0;
  preview.open    = true;
  preview.dirty   = true;
  preview.focus   = true;
  preview.on_print = nullptr;
}

void App::print_documents(std::vector< PrintJob > jobs) {
  if (prints_to_poste()) {
    send_to_poste(std::move(jobs));
    return;
  }
  const std::size_t count = jobs.size();
  // premiere etiquette a code-barres : des codes-barres circulent, le front web charge desormais leur decodeur
  const bool barcode = std::any_of(jobs.begin(), jobs.end(), [](const PrintJob &job) {
    return std::any_of(job.document.elements.begin(), job.document.elements.end(),
                       [](const TemplateElement &element) { return element.kind == ElementKind::Barcode; });
  });
  if (barcode && !web_barcodes)
    api.post("/api/barcodes-printed/", Json::object(), [this](const ApiResult &result) {
      if (result.ok)
        web_barcodes = true;
    });
  printer.enqueue(std::move(jobs), settings.print, settings.physical_label());
  notify(nb(count, "étiquette envoyée", "étiquettes envoyées") + " à l'imprimante.");
}

} // namespace qrprotec

namespace qrprotec {

} // namespace qrprotec
