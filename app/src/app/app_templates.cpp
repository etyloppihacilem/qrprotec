// Modeles d'etiquettes gardes par le serveur (database/inventory/label_templates.py, choix d'Hippolyte du
// 2026-12-31) : le poste en garde une copie locale (templates_cache_dir) d'ou il imprime, meme sans reseau, relue
// toutes les 60 s. Ce qui est enregistre ici (editeur, types d'etiquettes ajoutes) part au serveur ; ce qui a change
// des deux cotes est garde sous un autre nom (item-poste.qr). Serveur encore vide : le poste lui envoie son dossier de
// modeles et ses usages. Voir core/template_sync.hpp et docs/technique/web-bureau-editeur.md.
#include "app.hpp"

#include "../core/paths.hpp"
#include "../core/plural.hpp"
#include "../core/system.hpp"
#include "../printer/logging.hpp"

#include <filesystem>

namespace qrprotec {

namespace fs = std::filesystem;

namespace {

constexpr double kTemplatesPoll = 60.0;
const std::vector< std::string > kImageSuffixes = { ".png", ".jpg", ".jpeg", ".PNG", ".JPG", ".JPEG" };

std::string template_path(const std::string &name) { return "/api/label-templates/" + url_encode(name) + "/"; }

Digests server_digests(const Json &rows) {
  Digests digests;
  for (const Json &row : rows.items())
    if (!row["name"].str().empty())
      digests[row["name"].str()] = row["sha256"].str();
  return digests;
}

} // namespace

// Copie locale deja recue (manifeste present) : le poste imprime depuis elle des le demarrage, meme sans reseau
void App::activate_server_templates() {
  const fs::path cache = templates_cache_dir();
  if (cache.empty())
    return;
  std::error_code code;
  fs::create_directories(cache / "images", code);
  if (!template_sync_.active) {
    template_sync_.active   = true;
    template_sync_.manifest = load_manifest(cache);
    info_log("Modèles d'étiquettes du serveur : copie locale " + cache.string());
  }
  if (templates_dir() != cache)
    set_templates_dir(cache.string());
}

void App::sync_label_templates() {
  if (template_sync_.busy || template_sync_.unsupported)
    return;
  template_sync_.busy = true;
  template_sync_.next = ImGui::GetTime() + kTemplatesPoll;
  api.get("/api/label-templates/", [this](const ApiResult &result) {
    if (!result.ok) {
      template_sync_.busy = false;
      if (result.status == 404) // serveur d'avant les modeles au serveur : dossier local comme avant
        template_sync_.unsupported = true;
      return;
    }
    if (result.data["empty"].boolean() && !template_sync_.active) {
      import_local_templates();
      return;
    }
    apply_template_state(result.data);
  });
}

// Serveur sans modele : le dossier de ce poste (modeles, images) et ses usages lui sont envoyes
void App::import_local_templates() {
  Json templates = Json::array();
  for (const fs::path &path : glob_templates("*.qr")) {
    std::string content;
    if (!read_file(path, content, "modèles"))
      continue;
    Json row       = Json::object();
    row["name"]    = path.filename().string();
    row["content"] = content;
    templates.push_back(row);
  }
  Json images = Json::array();
  for (const auto &[name, sha] : local_digests(templates_dir() / "images", kImageSuffixes)) {
    std::string data;
    if (!read_file(templates_dir() / "images" / name, data, "modèles"))
      continue;
    Json row    = Json::object();
    row["name"] = name;
    row["data"] = base64_encode(data);
    images.push_back(row);
  }
  Json usages = Json::object();
  for (const auto &[usage, file] : settings.label_templates)
    usages[usage] = file;
  Json body         = Json::object();
  body["templates"] = templates;
  body["images"]    = images;
  body["usages"]    = usages;
  const std::size_t count = templates.size();
  api.post("/api/label-templates/import/", body, [this, count](const ApiResult &result) {
    if (!result.ok) {
      template_sync_.busy = false;
      if (result.status != 409) // 409 : un autre poste l'a fait juste avant, relu au prochain passage
        error_log("Modèles d'étiquettes non envoyés au serveur : " + result.error, "modèles");
      template_sync_.next = ImGui::GetTime() + (result.status == 409 ? 1.0 : kTemplatesPoll);
      return;
    }
    notify(nb(static_cast< long long >(count), "modèle d'étiquette envoyé", "modèles d'étiquettes envoyés")
           + " au serveur : tous les postes et le bureau les partagent désormais.");
    apply_template_state(result.data);
  });
}

void App::apply_template_state(const Json &state) {
  activate_server_templates();
  const fs::path cache = templates_cache_dir();
  if (cache.empty()) {
    template_sync_.busy = false;
    return;
  }
  // usages du serveur, sauf si les Reglages ont des changements pas encore enregistres
  std::map< std::string, std::string > usages;
  for (const auto &[usage, file] : state["usages"].members())
    usages[usage] = file.str();
  template_sync_.usages       = usages;
  template_sync_.usages_known = true;
  if (settings.label_templates == saved_settings_.label_templates && settings.label_templates != usages)
    settings.label_templates = saved_settings_.label_templates = usages;

  const Digests remote        = server_digests(state["templates"]);
  const Digests remote_images = server_digests(state["images"]);
  const Digests local         = local_digests(cache, { ".qr" });
  const Digests local_images  = local_digests(cache / "images", kImageSuffixes);
  SyncPlan      plan          = plan_sync(remote, local, template_sync_.manifest.templates);
  SyncPlan      images        = plan_sync(remote_images, local_images, template_sync_.manifest.images);
  // deja d'accord : manifeste a jour
  for (const auto &[name, sha] : remote)
    if (const auto found = local.find(name); found != local.end() && found->second == sha)
      template_sync_.manifest.templates[name] = sha;
  for (const auto &[name, sha] : remote_images)
    if (const auto found = local_images.find(name); found != local_images.end() && found->second == sha)
      template_sync_.manifest.images[name] = sha;

  // change des deux cotes : la version d'ici garde un autre nom (envoyee comme nouveau modele au prochain passage)
  Digests taken = remote;
  taken.insert(local.begin(), local.end());
  for (const std::string &name : plan.conflict) {
    const std::string kept = conflict_name(name, taken);
    taken[kept]            = "";
    std::error_code code;
    fs::rename(cache / name, cache / kept, code);
    notify(name + " a été modifié au poste et ailleurs : la version du poste est gardée sous " + kept + ".", true);
    plan.download.push_back(name);
  }
  for (const std::string &name : images.conflict) {
    std::error_code code;
    fs::remove(cache / "images" / name, code); // image : celle du serveur l'emporte
    images.download.push_back(name);
  }
  for (const std::string &name : plan.remove) {
    std::error_code code;
    fs::remove(cache / name, code);
    template_sync_.manifest.templates.erase(name);
    template_sync_.changed = true;
  }
  for (const std::string &name : images.remove) {
    std::error_code code;
    fs::remove(cache / "images" / name, code);
    template_sync_.manifest.images.erase(name);
    template_sync_.changed = true;
  }

  template_sync_.pending = 1; // tenu jusqu'a la fin de cette fonction
  for (const std::string &name : plan.download) {
    ++template_sync_.pending;
    api.get(template_path(name), [this, cache, name](const ApiResult &result) {
      std::string error;
      if (result.ok && write_file_atomic(cache / name, result.data["content"].str(), "modèles du serveur", error)) {
        template_sync_.manifest.templates[name] = result.data["sha256"].str();
        template_sync_.changed                  = true;
      }
      template_step_done();
    });
  }
  for (const std::string &name : images.download) {
    ++template_sync_.pending;
    api.get("/api/label-templates/images/" + url_encode(name) + "?base64=1", [this, cache, name](const ApiResult &result) {
      std::string data;
      std::string error;
      if (result.ok && base64_decode(result.data["data"].str(), data)
          && write_file_atomic(cache / "images" / name, data, "modèles du serveur", error)) {
        template_sync_.manifest.images[name] = result.data["sha256"].str();
        template_sync_.changed               = true;
      }
      template_step_done();
    });
  }
  // modifie ici : envoye avec l'empreinte recue (refus 409 si le serveur a change entre-temps : conflit au passage
  // suivant). Personne de gestion connecte : reessaye plus tard, sans le redire a chaque minute.
  const auto refused = [this](const std::string &name, const ApiResult &result) {
    if (template_sync_.warned.insert(name).second)
      notify(name + " pas encore envoyé au serveur : " + result.error
               + (result.status == 403 ? " (connectez-vous en gestion ou admin)" : ""),
             true);
  };
  for (const bool created : { false, true })
    for (const std::string &name : created ? plan.create : plan.upload) {
      std::string content;
      if (!read_file(cache / name, content, "modèles du serveur"))
        continue;
      Json body       = Json::object();
      body["content"] = content;
      body["base"]    = created ? std::string() : template_sync_.manifest.templates[name];
      ++template_sync_.pending;
      api.put(template_path(name), body, [this, name, refused](const ApiResult &result) {
        if (result.ok) {
          template_sync_.manifest.templates[name] = result.data["sha256"].str();
          template_sync_.warned.erase(name);
        }
        else if (result.status != 409 && result.status != 0)
          refused(name, result);
        template_step_done();
      });
    }
  for (const bool created : { false, true })
    for (const std::string &name : created ? images.create : images.upload) { // image ajoutee ou remplacee ici
      std::string data;
      if (!read_file(cache / "images" / name, data, "modèles du serveur"))
        continue;
      Json body    = Json::object();
      body["name"] = name;
      body["data"] = base64_encode(data);
      ++template_sync_.pending;
      api.post("/api/label-templates/images/", body, [this, name, refused](const ApiResult &result) {
        if (result.ok)
          template_sync_.manifest.images[name] = result.data["sha256"].str();
        else if (result.status != 0)
          refused(name, result);
        template_step_done();
      });
    }
  template_step_done();
}

void App::template_step_done() {
  if (--template_sync_.pending > 0)
    return;
  template_sync_.busy = false;
  std::string error;
  if (!save_manifest(templates_cache_dir(), template_sync_.manifest, error))
    notify("Copie des modèles d'étiquettes : " + error, true);
  if (template_sync_.changed) {
    template_sync_.changed = false;
    ++template_sync_.generation; // editeur et Reglages relisent le dossier
  }
}

// Reglages enregistres : modele de chaque usage envoye au serveur (partage par tous les postes et le bureau)
void App::push_label_usages() {
  if (!template_sync_.active || !template_sync_.usages_known || settings.label_templates == template_sync_.usages)
    return;
  Json usages = Json::object();
  for (const auto &[usage, file] : settings.label_templates)
    if (!template_sync_.usages.count(usage) || template_sync_.usages.at(usage) != file)
      usages[usage] = file;
  Json body      = Json::object();
  body["usages"] = usages;
  api.put("/api/label-templates/usages/", body, [this](const ApiResult &result) {
    if (!result.ok) {
      notify("Modèles par usage non enregistrés au serveur : " + result.error, true);
      return;
    }
    std::map< std::string, std::string > saved;
    for (const auto &[usage, file] : result.data["usages"].members())
      saved[usage] = file.str();
    template_sync_.usages = saved;
  });
}

} // namespace qrprotec
