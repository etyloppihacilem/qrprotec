/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          restock_notes.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Nov. 2026 at 19:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

// Reassort note en poste (voir database/inventory/restock_notes.py) : chacun note ce qu'il a utilise dans un lot
// (liste partagee, un type d'item par ligne), le lot passe en orange « Réassort à faire ». La liste est suivie en
// direct par le WebSocket /ws/restock : a chaque changement, la liste des lots est relue (la fiche ouverte aussi).
// « Faire le réassort » ouvre la fenetre Vérif en mode reassort : on scanne chaque item remis, le bouton du reassort
// envoie les scans. Pendant une vérif en cours (web) du lot, pas de reassort : la vérif s'en charge.

#include "../core/json.hpp"
#include "../core/plural.hpp"
#include "app.hpp"
#include "app_internal.hpp"

#include <algorithm>
#include <set>

namespace qrprotec {

void App::update_restock_live() {
  if (restock_link_.session_gone()) { // 404 : serveur d'avant ce WebSocket, la liste se relit toutes les 2 min
    restock_link_.stop();
    restock_unsupported_ = true;
  }
  if (restock_unsupported_)
    return;
  if (!restock_link_.running()) {
    restock_link_.start(settings.api_endpoint(), "/ws/restock", "réassort en direct");
    return;
  }
  bool changed = false;
  for (const std::string &text : restock_link_.take_messages()) {
    std::string error;
    const Json  message = Json::parse(text, &error);
    if (!error.empty() || !message.is_object())
      continue;
    const std::string type = message["type"].str();
    if (type == "changed")
      changed = true;
    else if (type == "verifs")
      live_verifs_ = message["verifs"];
    else if (type == "departs")
      ++catalog.departs_version; // fenetre Départs relue (depart modifie ailleurs : web, autre poste)
  }
  if (!restock_link_.connected())
    live_verifs_ = Json(); // plus a jour : la fiche se fie au serveur (verif_live)
  if (changed && restock_pending_ > 0)
    restock_deferred_ = true; // nos changements sont en route : relu quand ils sont tous arrives
  else if (changed && !catalog.loading_lots)
    refresh_lots(true);
}

std::string App::verif_elsewhere(const Json &lot) const {
  if (!live_verifs_.is_array())
    return lot["verif_live"].str();
  std::set< std::string > ids{ lot["id"].str() };
  for (const Json &parent : lot["path"].items())
    ids.insert(parent["id"].str());
  for (const Json &row : live_verifs_.items())
    for (const Json &id : row["lots"].items())
      if (ids.count(id.str()))
        return row["who"].str().empty() ? "un secouriste" : row["who"].str();
  return "";
}

void App::change_restock_note(const std::string &lot_id, const std::string &type, int add, bool confirm) {
  require_login("noter le réassort", [this, lot_id, type, add, confirm]() {
    Json body = Json::object();
    add_identity(body);
    body["type"] = type;
    body["add"]  = add;
    if (confirm)
      body["confirm"] = true;
    ++restock_pending_;
    api.post("/api/lots/" + url_encode(lot_id) + "/restock-notes/", body, [this, lot_id, type](const ApiResult &result) {
      restock_pending_ = std::max(0, restock_pending_ - 1);
      if (!result.ok && result.data["confirm_undo"].boolean()) { // gestion, admin : confirmer sur la fiche
        restock_confirm            = Json::object();
        restock_confirm["lot"]     = lot_id;
        restock_confirm["type"]    = type;
        restock_confirm["message"] = result.error;
      } else if (!identity_refused(result) && !result.ok)
        notify("Réassort : " + result.error, true);
      if (restock_pending_ == 0) { // tout est arrive : on relit (la fiche reprend la liste du serveur)
        restock_deferred_ = false;
        refresh_lots(true);
      }
    });
  });
}

void App::load_restock_types(const std::string &lot_id, std::function< void(const Json &types) > done) {
  Json body = Json::object();
  add_identity(body);
  api.post("/api/lots/" + url_encode(lot_id) + "/restock-notes/", body, [done](const ApiResult &result) {
    if (result.ok)
      done(result.data["types"]);
  });
}

void App::mark_lot_required(const std::string &lot_id, const std::string &name, bool on) {
  require_login("demander une vérif", [this, lot_id, name, on]() {
    Json body = Json::object();
    add_identity(body);
    body["on"] = on;
    api.post("/api/lots/" + url_encode(lot_id) + "/required/", body, [this, name, on](const ApiResult &result) {
      if (identity_refused(result))
        return;
      if (!result.ok) {
        notify("Vérif nécessaire : " + result.error, true);
        return;
      }
      // sous-lots scelles laisses de cote : leur demande se fait sur leur propre fiche
      std::string sealed;
      for (const Json &row : result.data["sealed"].items())
        sealed += (sealed.empty() ? "" : ", ") + row.str();
      notify(on ? name + " : vérif nécessaire (rouge jusqu'à une vérif complète)."
                      + (sealed.empty() ? "" : " Scellés laissés de côté : " + sealed + ".")
                : name + " : demande de vérif retirée.");
      refresh_lots();
    });
  });
}

void App::start_restock(const std::string &lot_id) {
  start_verif(lot_id, "", lot_label_scanned(lot_id));
  verif.restock_mode = true;
}

void App::finish_restock() {
  require_login("faire le réassort", [this]() {
    if (!verif.active || verif.submitting || !verif.restock_mode)
      return;
    if (!verif_key_ok()) {
      notify("Scannez l'étiquette clé du lot pour faire le réassort. " + key_hint(verif.lot), true);
      return;
    }
    if (!verif_label_ok()) {
      notify("Scannez l'étiquette " + verif_label_missing() + " pour faire le réassort.", true);
      return;
    }
    Json body = Json::object();
    body["items"] = Json::array();
    for (const std::string &iid : stack.iids())
      body["items"].push_back(iid);
    add_identity(body);
    body["key"]    = verif.key;
    body["labels"] = verif_labels();
    if (debug_options())
      body["debug"] = true;
    const std::string lot = verif.lot_id;
    verif.submitting      = true;
    api.post("/api/lots/" + url_encode(lot) + "/restock/", body, [this, lot](const ApiResult &result) {
      if (verif.lot_id == lot)
        verif.submitting = false;
      if (!result.ok) {
        identity_refused(result);
        notify("Réassort refusé : " + result.error, true);
        return;
      }
      std::string lines;
      for (const Json &row : result.data["lots"].items()) {
        lines += (lines.empty() ? "" : " · ") + row["name"].str() + " : "
               + nb(row["added"].integer(), "item ajouté", "items ajoutés");
        if (row["left"].integer() > 0)
          lines += ", " + std::to_string(row["left"].integer()) + " encore à remettre";
      }
      notify("Réassort fait." + (lines.empty() ? std::string() : " " + lines + "."));
      notify_refused(result.data["refused"], "Non ajouté");
      stack.clear();
      if (verif.active && verif.lot_id == lot) {
        cancel_verif();
        if (AppWindow *verif_window = window("verif"))
          verif_window->open = false;
      }
      refresh_lots();
    });
  });
}

} // namespace qrprotec
