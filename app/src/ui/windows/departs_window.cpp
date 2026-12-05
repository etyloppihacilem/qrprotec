/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          departs_window.cpp
        -\-    _|__
         |\___/  . \        Created on 03 Dec. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "../unsaved.hpp"
#include "../widgets.hpp"
#include "../../core/plural.hpp"
#include "windows.hpp"

#include "imgui_stdlib.h"

#include <algorithm>
#include <functional>
#include <cstdio>
#include <ctime>
#include <utility>
#include <vector>

namespace qrprotec {

namespace {

constexpr double kPollSeconds = 5.0; // relecture de secours (le WebSocket /ws/restock annonce les changements)

const char *const kSteps[] = { "Matériel", "Vérifs", "Réassort", "Départ", "En poste", "Retour" };

ImVec4 stage_color(const std::string &stage) {
  return stage == "closed" ? colors::green : stage == "out" ? colors::red : stage == "planned" ? colors::blue : colors::orange;
}

// Date d'un depart prevu : AAAA-MM-JJ cote serveur, JJ/MM/AAAA au poste
std::string date_fr(const std::string &iso) {
  if (iso.size() != 10)
    return iso;
  return iso.substr(8, 2) + "/" + iso.substr(5, 2) + "/" + iso.substr(0, 4);
}

std::string date_iso(const std::string &text) {
  int day = 0, month = 0, year = 0;
  if (std::sscanf(text.c_str(), "%d/%d/%d", &day, &month, &year) != 3 || day < 1 || day > 31 || month < 1 || month > 12)
    return {};
  if (year < 100)
    year += 2000;
  char buffer[16];
  std::snprintf(buffer, sizeof buffer, "%04d-%02d-%02d", year, month, day);
  return buffer;
}

// noms d'une liste (objets avec `field`, ou chaines), separes par des virgules
std::string names_of(const Json &rows, const char *field = "name") {
  std::string out;
  for (const Json &row : rows.items())
    out += (out.empty() ? "" : ", ") + (row.is_string() ? row.str() : row[field].str());
  return out;
}

// Departs en poste (departs.py), meme parcours que la page « Départ » du web, a plusieurs en meme temps : on prend
// le materiel (scan ; un lot pris sans scanner comme le VPS s'ajoute a la main), on fait les vérifs des lots qui ne
// sont pas verts (le reassort est propose a la fin de chaque vérif), on part, on note le reassort en poste (fiche du
// lot), puis au retour on fait le reassort, on rescanne les consommables et on clot : les lots passent en vérif
// recommandee. Le mode scan dirige les scans (douchette, telephone) vers le depart ouvert.
class DepartsWindow final : public AppWindow {
  public:
    DepartsWindow() : AppWindow("departs", "Départs", false, true) {}

    void on_open(App &app) override {
      if (app.logged_in())
        load(app);
    }

    void reset_view(App &app) override {
      select(app, "");
      form_open_   = false;
      closed_open_ = false;
    }

    UnsavedChanges unsaved_changes(App &app) override { return unsaved_form(app); }

    void draw(App &app) override {
      if (!app.logged_in()) {
        stop_scan(app);
        ImGui::TextWrapped("Connectez-vous (badge) pour voir les départs en cours ou en créer un.");
        return;
      }
      if (seen_version_ != app.catalog.departs_version) { // un depart a change (WebSocket)
        seen_version_ = app.catalog.departs_version;
        load(app);
        if (!id_.empty())
          load_detail(app);
      }
      if (!busy_ && ImGui::GetTime() >= next_poll_) {
        next_poll_ = ImGui::GetTime() + kPollSeconds;
        if (id_.empty())
          load(app);
        else
          load_detail(app);
      }
      if (form_open_) {
        draw_form(app);
        return;
      }
      if (!id_.empty()) {
        draw_detail(app);
        return;
      }
      draw_index(app);
    }

  private:
    // -- liste ----------------------------------------------------------------------------------------------------

    void draw_index(App &app) {
      for (const Json &row : index_["departs"].items())
        if (row["member"].boolean() && row["stage"].str() == "planned") {
          ImGui::PushID(row["id"].str().c_str());
          ImGui::TextColored(colors::blue, "Vous faites partie du départ « %s » (%s)", row["name"].str().c_str(),
                             date_fr(row["date"].str()).c_str());
          ImGui::SameLine();
          if (small_button("Ouvrir"))
            select(app, row["id"].str());
          ImGui::PopID();
        }
      if (primary_button("Créer un départ"))
        start_form(app, false);
      if (index_["can_plan"].boolean()) {
        ImGui::SameLine();
        if (button("Prévoir un départ"))
          start_form(app, true);
      }
      ImGui::SameLine();
      if (button(loading_ ? "Chargement..." : "Actualiser"))
        load(app);
      ImGui::PushStyleColor(ImGuiCol_Text, ImGui::GetStyleColorVec4(ImGuiCol_TextDisabled));
      ImGui::TextWrapped("Un départ pour un poste de secours : prenez le matériel (scan), faites les vérifs des lots "
                         "qui ne sont pas verts, partez, notez le réassort pendant le poste, puis au retour faites le "
                         "réassort et clôturez. Il se fait à plusieurs, en direct avec le web.");
      ImGui::PopStyleColor();
      if (ImGui::BeginTable("departs", 4, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY)) {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("Départ", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("Étape", ImGuiTableColumnFlags_WidthFixed, 220.0f);
        ImGui::TableSetupColumn("Secouristes", ImGuiTableColumnFlags_WidthFixed, 240.0f);
        ImGui::TableSetupColumn("État", ImGuiTableColumnFlags_WidthFixed, 110.0f);
        ImGui::TableHeadersRow();
        for (const Json &row : index_["departs"].items()) {
          const std::string id = row["id"].str();
          ImGui::TableNextRow();
          if (row["late"].boolean())
            row_color(colors::red, 0.18f);
          ImGui::TableNextColumn();
          ImGui::PushID(id.c_str());
          const std::string label = (row["urgent"].boolean() ? "[URGENT] " : "") + row["name"].str()
                                  + (row["member"].boolean() ? "  (vous en faites partie)" : "");
          if (ImGui::Selectable(label.c_str(), false, ImGuiSelectableFlags_SpanAllColumns))
            select(app, id);
          ImGui::PopID();
          ImGui::TableNextColumn();
          if (row["stage"].str() == "planned")
            ImGui::Text("Prévu le %s", date_fr(row["date"].str()).c_str());
          else if (row["late"].boolean())
            ImGui::TextColored(colors::red, "Pas clos depuis plus de 24 h");
          else
            ImGui::TextUnformatted(row["step_label"].str().c_str());
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(names_of(row["members"]).c_str());
          ImGui::TableNextColumn();
          ImGui::TextColored(stage_color(row["stage"].str()), "%s", row["stage_label"].str().c_str());
        }
        const int closed = static_cast< int >(index_["closed"].size());
        if (closed > 0) {
          ImGui::TableNextRow();
          ImGui::TableNextColumn();
          const std::string label = std::string(closed_open_ ? "[−] " : "[+] ") + "Départs clos ("
                                  + std::to_string(closed) + ")##closed";
          ImGui::PushStyleColor(ImGuiCol_Text, ImGui::GetStyleColorVec4(ImGuiCol_TextDisabled));
          if (ImGui::Selectable(label.c_str(), false, ImGuiSelectableFlags_SpanAllColumns))
            closed_open_ = !closed_open_;
          ImGui::PopStyleColor();
          for (int column = 1; column < 4; ++column)
            ImGui::TableNextColumn();
          if (closed_open_)
            for (const Json &row : index_["closed"].items()) {
              ImGui::TableNextRow();
              ImGui::TableNextColumn();
              ImGui::PushID(row["id"].str().c_str());
              if (ImGui::Selectable(row["name"].str().c_str(), false, ImGuiSelectableFlags_SpanAllColumns))
                select(app, row["id"].str());
              ImGui::PopID();
              ImGui::TableNextColumn();
              ImGui::Text("clos %s", display_datetime(row["closed"]).c_str());
              ImGui::TableNextColumn();
              ImGui::TableNextColumn();
              ImGui::TextColored(colors::green, "Clos");
            }
        }
        ImGui::EndTable();
      }
      if (index_["departs"].size() == 0 && !loading_)
        ImGui::TextDisabled("Aucun départ en cours.");
    }

    // -- creation et modification --------------------------------------------------------------------------------

    void start_form(App &app, bool planned) {
      form_open_    = true;
      form_id_.clear();
      form_planned_ = planned;
      form_urgent_  = false;
      form_name_.clear();
      form_note_.clear();
      form_date_.clear();
      form_members_ = Json::array();
      form_before_  = Json::array();
      form_plans_   = Json::array();
      load_options(app);
      form_saved_   = form_json();
    }

    // Formulaire du depart, compare a celui de depart (vide, ou depart a modifier)
    Json form_json() const {
      Json body;
      body["name"]   = form_name_;
      body["note"]   = form_note_;
      body["date"]   = form_date_;
      body["urgent"] = form_urgent_;
      Json members   = Json::array();
      for (const Json &member : form_members_.items())
        members.push_back(member["name"].str());
      body["members"] = members;
      Json plans      = Json::array();
      for (const Json &plan : form_plans_.items())
        plans.push_back(std::to_string(plan["quantity"].integer()) + " " + plan["name"].str());
      body["plans"] = plans;
      return body;
    }

    // Depart en creation ou en modification pas encore enregistre
    UnsavedChanges unsaved_form(App &app) {
      UnsavedChanges unsaved;
      if (!form_open_ || form_json().dump() == form_saved_.dump())
        return unsaved;
      const Json now = form_json();
      ChangeList list;
      list.json(form_saved_, now, { { "name", "Nom" }, { "note", "Note" }, { "date", "Date du départ" },
                                    { "urgent", "Départ urgent" } });
      list.changed("Secouristes : " + std::to_string(now["members"].size()) + " au lieu de "
                     + std::to_string(form_saved_["members"].size()),
                   now["members"].dump() != form_saved_["members"].dump()
                     && now["members"].size() != form_saved_["members"].size());
      list.changed("Secouristes : modifications", now["members"].dump() != form_saved_["members"].dump()
                                                    && now["members"].size() == form_saved_["members"].size());
      list.changed("Matériel prévu : modifications", now["plans"].dump() != form_saved_["plans"].dump());
      unsaved.changes    = std::move(list.lines);
      unsaved.subject    = !form_id_.empty() ? "Le départ « " + form_saved_["name"].str() + " »"
                         : form_planned_     ? std::string("Le départ prévu")
                                             : std::string("Le nouveau départ");
      unsaved.save_label = !form_id_.empty() ? "Enregistrer" : form_planned_ ? "Prévoir le départ" : "Créer le départ";
      if (form_planned_ && date_iso(form_date_).empty())
        unsaved.problem = "date du départ attendue en JJ/MM/AAAA.";
      unsaved.save    = [this, &app](SaveDone done) { save_form(app, std::move(done)); };
      unsaved.discard = [this] { form_open_ = false; };
      return unsaved;
    }

    void edit_form(App &app) {
      start_form(app, depart_["stage"].str() == "planned");
      form_id_      = id_;
      form_urgent_  = depart_["urgent"].boolean();
      form_name_    = depart_["name"].str();
      form_note_    = depart_["note"].str();
      form_date_    = date_fr(depart_["date"].str());
      form_members_ = depart_["members"];
      form_before_  = depart_["members"];
      for (const Json &plan : depart_["plans"].items()) {
        Json row      = Json::object();
        row["kind"]   = plan["kind"].str();
        row["id"]     = plan["kind"].str() == "lot" ? plan["lot_type"].str() : plan["type"].str();
        row["name"]   = plan["name"].str();
        row["quantity"] = plan["quantity"].integer();
        form_plans_.push_back(row);
      }
      form_saved_ = form_json();
    }

    bool can_plan() const { return index_["can_plan"].boolean() || depart_["can_plan"].boolean(); }

    void draw_form(App &app) {
      ImGui::SeparatorText(!form_id_.empty() ? "Modifier le départ" : form_planned_ ? "Prévoir un départ" : "Créer un départ");
      ImGui::SetNextItemWidth(360.0f);
      ImGui::InputTextWithHint("Nom", "facultatif, ex : Poste du marathon", &form_name_);
      if (form_planned_) {
        ImGui::SetNextItemWidth(160.0f);
        ImGui::InputTextWithHint("Date du départ", "JJ/MM/AAAA", &form_date_);
      }
      ImGui::InputTextMultiline("Note", &form_note_, ImVec2(360.0f, ImGui::GetTextLineHeight() * 3.0f));
      if (can_plan()) {
        ImGui::PushStyleColor(ImGuiCol_CheckMark, colors::red);
        ImGui::Checkbox("Départ urgent", &form_urgent_);
        ImGui::PopStyleColor();
        ImGui::SameLine();
        ImGui::TextColored(colors::red, "seulement pour un déclenchement urgent");
        ImGui::PushStyleColor(ImGuiCol_Text, ImGui::GetStyleColorVec4(ImGuiCol_TextDisabled));
        ImGui::TextWrapped("Pas de vérif pour les lots orange ; les lots rouges (périmés, signalés, réassort pas fait) ont "
                           "leur liste de courses tout de suite et une vérif quand même.");
        ImGui::PopStyleColor();
      }
      if (form_planned_) {
        ImGui::SeparatorText("Secouristes");
        for (std::size_t index = 0; index < form_members_.size(); ++index) {
          const Json &member = form_members_.items()[index];
          ImGui::PushID(member["matricule"].str().c_str());
          ImGui::TextUnformatted(member["name"].str().c_str());
          ImGui::SameLine(0.0f, 4.0f);
          bool remove = small_button("x");
          ImGui::SetItemTooltip("Retirer du départ");
          ImGui::PopID();
          if (remove) {
            Json kept = Json::array();
            for (const Json &other : form_members_.items())
              if (other["matricule"].str() != member["matricule"].str())
                kept.push_back(other);
            form_members_ = kept;
            break;
          }
        }
        ImGui::SetNextItemWidth(260.0f);
        if (ImGui::InputTextWithHint("##member", "Ajouter un secouriste : prénom", &member_query_))
          member_search_at_ = ImGui::GetTime() + 0.25;
        if (member_search_at_ > 0.0 && ImGui::GetTime() >= member_search_at_) {
          member_search_at_ = 0.0;
          search_members(app);
        }
        if (!member_query_.empty())
          for (const Json &user : member_results_.items()) {
            bool taken = false;
            for (const Json &member : form_members_.items())
              taken = taken || member["matricule"].str() == user["matricule"].str();
            if (taken)
              continue;
            ImGui::PushID(user["matricule"].str().c_str());
            if (ImGui::Selectable(user["name"].str().c_str(), false, 0, ImVec2(260.0f, 0.0f))) {
              form_members_.push_back(user);
              member_query_.clear();
              member_results_ = Json::array();
            }
            ImGui::PopID();
          }
        ImGui::SeparatorText("Matériel prévu");
        int remove_at = -1;
        for (std::size_t index = 0; index < form_plans_.size(); ++index) {
          Json &plan = form_plans_.items()[index];
          ImGui::PushID(static_cast< int >(index));
          int quantity = plan["quantity"].integer();
          ImGui::SetNextItemWidth(110.0f);
          if (ImGui::InputInt("##qty", &quantity))
            plan["quantity"] = std::clamp(quantity, 1, 999);
          ImGui::SameLine();
          ImGui::Text("%s (%s)", plan["name"].str().c_str(), plan["kind"].str() == "lot" ? "type de lot" : "matériel");
          ImGui::SameLine();
          if (small_button("x"))
            remove_at = static_cast< int >(index);
          ImGui::PopID();
        }
        if (remove_at >= 0) {
          Json kept = Json::array();
          for (std::size_t index = 0; index < form_plans_.size(); ++index)
            if (static_cast< int >(index) != remove_at)
              kept.push_back(form_plans_.items()[index]);
          form_plans_ = kept;
        }
        if (search_select("plan", plan_choices_, "key", "label", plan_pick_, "Ajouter : type de lot ou matériel", nullptr,
                          420.0f, "kind_label")
            && !plan_pick_.empty()) {
          const std::string pick = std::exchange(plan_pick_, {});
          for (const Json &choice : plan_choices_.items())
            if (choice["key"].str() == pick) {
              bool found = false;
              for (Json &plan : form_plans_.items())
                if (plan["kind"].str() == choice["kind"].str() && plan["id"].str() == choice["id"].str()) {
                  plan["quantity"] = plan["quantity"].integer() + 1;
                  found            = true;
                }
              if (!found) {
                Json row        = Json::object();
                row["kind"]     = choice["kind"].str();
                row["id"]       = choice["id"].str();
                row["name"]     = choice["label"].str();
                row["quantity"] = 1;
                form_plans_.push_back(row);
              }
            }
        }
        ImGui::TextDisabled("Le plus souvent des types (« 2 Sac PSE ») : ceux qui partent prennent les lots disponibles.");
      }
      ImGui::Spacing();
      if (primary_button(busy_ ? "Enregistrement..." : !form_id_.empty() ? "Enregistrer" : form_planned_ ? "Prévoir le départ"
                                                                                                      : "Créer le départ"))
        save_form(app);
      ImGui::SameLine();
      if (button("Annuler"))
        form_open_ = false;
    }

    void save_form(App &app, SaveDone done = {}) {
      if (busy_) {
        if (done)
          done(false);
        return;
      }
      Json body;
      body["user"] = app.user_ref();
      body["name"] = form_name_;
      body["note"] = form_note_;
      if (can_plan())
        body["urgent"] = form_urgent_;
      if (form_planned_) {
        const std::string iso = date_iso(form_date_);
        if (iso.empty()) {
          app.notify("Date du départ : JJ/MM/AAAA", true);
          if (done)
            done(false);
          return;
        }
        body["date"] = iso;
        Json plans   = Json::array();
        for (const Json &plan : form_plans_.items()) {
          Json row                                            = Json::object();
          row[plan["kind"].str() == "lot" ? "lot_type" : "type"] = plan["id"].str();
          row["quantity"]                                     = plan["quantity"].integer();
          plans.push_back(row);
        }
        body["plans"] = plans;
        Json now      = Json::array();
        for (const Json &member : form_members_.items())
          now.push_back(member["matricule"].str());
        if (form_id_.empty()) {
          body["planned"] = true;
          body["members"] = now;
        } else {
          Json add = Json::array(), remove = Json::array();
          const auto contains = [](const Json &rows, const std::string &matricule) {
            for (const Json &row : rows.items())
              if ((row.is_string() ? row.str() : row["matricule"].str()) == matricule)
                return true;
            return false;
          };
          for (const Json &member : form_members_.items())
            if (!contains(form_before_, member["matricule"].str()))
              add.push_back(member["matricule"].str());
          for (const Json &member : form_before_.items())
            if (!contains(form_members_, member["matricule"].str()))
              remove.push_back(member["matricule"].str());
          body["add"]    = add;
          body["remove"] = remove;
        }
      }
      busy_                 = true;
      const bool        created = form_id_.empty();
      const bool        planned = form_planned_;
      const std::string path    = created ? "/api/departs/" : "/api/departs/" + url_encode(form_id_) + "/update/";
      app.api.post(path, body, [this, &app, created, planned, done](const ApiResult &result) {
        busy_ = false;
        if (!result.ok) {
          app.notify("Départ : " + result.error, true);
          if (done)
            done(false);
          return;
        }
        form_open_ = false;
        select(app, result.data["id"].str());
        depart_ = result.data;
        load(app);
        app.notify(!created ? "Départ modifié." : planned ? "Départ prévu." : "Départ créé : scannez ce que vous prenez.");
        if (created && !planned && !done) // depuis la popup (fenetre fermee...) : pas de mode scan
          start_scan(app);
        if (done)
          done(true);
      });
    }

    void search_members(App &app) {
      Json body;
      body["user"]      = app.user_ref();
      body["q"]         = member_query_;
      const int request = ++member_request_;
      app.api.post("/api/departs/users/", body, [this, &app, request](const ApiResult &result) {
        if (request != member_request_)
          return;
        if (!result.ok) {
          app.notify("Secouristes : " + result.error, true);
          return;
        }
        member_results_ = result.data["users"];
      });
    }

    // -- detail ---------------------------------------------------------------------------------------------------

    void select(App &app, const std::string &id) {
      if (id != id_) {
        stop_scan(app);
        depart_ = Json();
        message_.clear();
        options_ = Json();
      }
      id_        = id;
      next_poll_ = 0.0;
    }

    bool scannable() const {
      const std::string stage = depart_["stage"].str();
      return stage == "prep" || (stage == "back" && depart_["to_return"].integer() > 0);
    }

    void start_scan(App &app) {
      scanning_       = true;
      app.depart_scan = { id_, [this, &app](const ParsedScan &scan, ScanSource source) { scan_code(app, scan, source); } };
    }

    void stop_scan(App &app) {
      scanning_ = false;
      if (app.depart_scan.id == id_ || id_.empty())
        app.depart_scan = {};
    }

    void scan_code(App &app, const ParsedScan &scan, ScanSource source) {
      Json body;
      body[scan.kind == ScanKind::Lot ? "lot" : "item"] = scan.id;
      call(app, "scan", body, [this, &app, source](const ApiResult &result) {
        if (!result.ok) {
          app.feedback.error(source, app.settings);
          message_     = result.error;
          message_bad_ = true;
          return;
        }
        message_     = result.data["message"].str();
        message_bad_ = false;
      });
    }

    void draw_scan_toggle(App &app, const char *label) {
      if (scanning_) {
        if (warning_button("Arrêter le scan"))
          stop_scan(app);
        ImGui::SameLine();
        ImGui::TextColored(colors::green, "● Les scans vont dans ce départ");
      } else if (primary_button(label)) {
        start_scan(app);
      }
      if (!message_.empty())
        ImGui::TextColored(message_bad_ ? colors::red : colors::green, "%s", message_.c_str());
    }

    void draw_steps(const Json &depart) {
      const int step = static_cast< int >(depart["step"].integer());
      for (int index = 0; index < 6; ++index) {
        if (index)
          ImGui::SameLine(0.0f, 4.0f);
        const int n = index + 1;
        if (step > n)
          ImGui::TextColored(colors::green, "✓ %s", kSteps[index]);
        else if (step == n)
          ImGui::TextColored(colors::blue, "[%d %s]", n, kSteps[index]);
        else
          ImGui::TextDisabled("%d %s", n, kSteps[index]);
        if (index < 5) {
          ImGui::SameLine(0.0f, 4.0f);
          ImGui::TextDisabled("›");
        }
      }
    }

    void draw_detail(App &app) {
      if (button("< Tous les départs")) {
        select(app, "");
        load(app);
        return;
      }
      if (depart_.is_null()) {
        ImGui::TextDisabled("%s", error_.empty() ? "Chargement..." : error_.c_str());
        return;
      }
      if (scanning_ && !scannable())
        stop_scan(app);
      const Json        depart = depart_; // copie : relu pendant le dessin
      const std::string stage  = depart["stage"].str();
      ImGui::SameLine();
      ImGui::TextColored(stage_color(stage), "%s", depart["stage_label"].str().c_str());
      ImGui::SeparatorText(((depart["urgent"].boolean() ? "[URGENT] " : "") + depart["name"].str()).c_str());
      if (stage != "planned")
        draw_steps(depart);
      if (depart["urgent"].boolean() && stage == "prep")
        status_banner("Départ urgent : pas de vérif pour les lots orange, liste de courses pour les lots rouges", colors::red, 1.0f);
      if (depart["late"].boolean())
        status_banner("Parti depuis plus de 24 h : le TECH est prévenu, clôturez-le au retour", colors::red, 1.0f);
      if (depart["member"].boolean())
        ImGui::TextColored(colors::blue, "Vous faites partie de ce départ");
      ImGui::TextDisabled("%s%screé par %s%s%s", stage == "planned" ? ("prévu le " + date_fr(depart["date"].str())).c_str() : "",
                          stage == "planned" ? " · " : "", depart["created_by"].str().c_str(),
                          depart["members"].size() ? " · secouristes : " : "", names_of(depart["members"]).c_str());
      if (!depart["note"].str().empty())
        ImGui::TextWrapped("%s", depart["note"].str().c_str());

      if (stage == "planned") {
        draw_plans(app, depart, false);
        if (primary_button("Commencer le départ"))
          call(app, "start", Json::object(), [this, &app](const ApiResult &result) {
            if (!result.ok)
              app.notify("Départ : " + result.error, true);
            else
              start_scan(app);
          });
        if (depart["can_plan"].boolean()) {
          ImGui::SameLine();
          if (button("Modifier"))
            edit_form(app);
        }
      } else if (stage == "prep") {
        if (options_.is_null())
          load_options(app);
        draw_scan_toggle(app, "Scanner ce que vous prenez");
        draw_plans(app, depart, true);
        draw_lots(app, depart);
        draw_items(app, depart);
        draw_take(app);
        ImGui::Spacing();
        draw_leave(app, depart);
        if (depart["can_plan"].boolean()) {
          ImGui::SameLine();
          if (button("Modifier"))
            edit_form(app);
        }
      } else if (stage == "out") {
        status_banner("En poste depuis " + display_datetime(depart["left"]) + " : notez sur chaque lot le matériel utilisé",
                      colors::blue, 1.0f);
        draw_lots(app, depart);
        draw_items(app, depart);
        if (primary_button("On est rentrés"))
          call(app, "back", Json::object(), [this, &app](const ApiResult &result) {
            if (!result.ok)
              app.notify("Départ : " + result.error, true);
            else if (result.data["to_return"].integer() > 0)
              start_scan(app);
          });
      } else if (stage == "back") {
        status_banner("Retour : faites le réassort de chaque lot, rescannez les consommables, rangez, puis clôturez",
                      colors::blue, 1.0f);
        if (depart["to_return"].integer() > 0)
          draw_scan_toggle(app, ("Scanner ce qui rentre (" + std::to_string(depart["to_return"].integer()) + ")").c_str());
        draw_lots(app, depart);
        draw_items(app, depart);
        draw_close(app);
      } else {
        ImGui::TextColored(colors::green, "Clos %s par %s.", display_datetime(depart["closed"]).c_str(),
                           depart["closed_by"].str().c_str());
        draw_lots(app, depart);
        draw_items(app, depart);
      }
      if (depart["can_cancel"].boolean()) {
        ImGui::SameLine();
        if (danger_button("Annuler ce départ"))
          ImGui::OpenPopup("cancel_depart");
        if (ImGui::BeginPopup("cancel_depart")) {
          ImGui::TextUnformatted("Rien n'est encore parti : le départ disparaît pour tout le monde.");
          if (danger_button("Annuler le départ")) {
            ImGui::CloseCurrentPopup();
            call(app, "cancel", Json::object(), [this, &app](const ApiResult &result) {
              if (!result.ok) {
                app.notify("Départ : " + result.error, true);
                return;
              }
              app.notify("Départ annulé.");
              select(app, "");
              load(app);
            });
          }
          ImGui::SameLine();
          if (button("Garder"))
            ImGui::CloseCurrentPopup();
          ImGui::EndPopup();
        }
      }
    }

    void draw_plans(App &app, const Json &depart, bool taking) {
      if (depart["plans"].size() == 0)
        return;
      ImGui::SeparatorText("Matériel prévu");
      for (const Json &plan : depart["plans"].items()) {
        const bool done = plan["taken"].integer() >= plan["quantity"].integer();
        ImGui::PushID((plan["kind"].str() + plan["lot_type"].str() + plan["type"].str()).c_str());
        ImGui::TextColored(done ? colors::green : ImGui::GetStyleColorVec4(ImGuiCol_Text), "%d/%d  %s",
                           plan["taken"].integer(), plan["quantity"].integer(), plan["name"].str().c_str());
        if (taking && !done) {
          ImGui::SameLine();
          if (plan["kind"].str() == "item" && !plan["consumable"].boolean()) {
            if (small_button("+1"))
              count(app, plan["type"].str(), 1);
          } else {
            ImGui::TextDisabled(plan["kind"].str() == "lot" && plan["no_scan"].boolean()
                                  ? "(pris sans scanner : « Prendre » ci-dessous)" : "(scannez-le)");
          }
        } else if (!taking && !done && plan["kind"].str() == "lot" && plan["no_scan"].boolean()) {
          ImGui::SameLine();
          ImGui::TextDisabled("(pris d'office au début du départ)");
        }
        // lots pris pour cette ligne, et s'il leur faut une vérif avant de partir, dit en clair
        if (plan["lots"].size() > 0) {
          std::string names;
          std::string verifs;
          for (const Json &lot : plan["lots"].items()) {
            names += (names.empty() ? "" : ", ") + lot["name"].str() + (lot["manual"].boolean() ? " pris sans scanner" : " pris");
            for (const Json &verif : lot["verifs"].items())
              verifs += (verifs.empty() ? "" : ", ") + verif.str();
          }
          ImGui::Indent();
          ImGui::TextDisabled("%s", names.c_str());
          if (taking) {
            if (verifs.empty())
              ImGui::TextColored(colors::green, "Pas de vérif à faire");
            else
              ImGui::TextColored(colors::orange, "Vérif à faire avant de partir : %s", verifs.c_str());
          }
          ImGui::Unindent();
        }
        ImGui::PopID();
      }
    }

    void draw_lots(App &app, const Json &depart) {
      const std::string stage = depart["stage"].str();
      ImGui::SeparatorText(("Lots (" + std::to_string(depart["lots"].size()) + ")").c_str());
      if (depart["lots"].size() == 0) {
        ImGui::TextDisabled("Scannez l'étiquette de chaque lot pris. Un lot pris sans scanner (VPS) s'ajoute avec « Prendre ».");
        return;
      }
      if (!ImGui::BeginTable("depart_lots", 3, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH))
        return;
      ImGui::TableSetupColumn("Lot", ImGuiTableColumnFlags_WidthStretch);
      ImGui::TableSetupColumn("État", ImGuiTableColumnFlags_WidthFixed, 230.0f);
      ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, 280.0f);
      for (const Json &row : depart["lots"].items()) {
        const std::string id = row["id"].str();
        ImGui::PushID(id.c_str());
        ImGui::TableNextRow();
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(row["name"].str().c_str());
        std::string sub = row["hide_type"].boolean() ? "" : row["lot_type_name"].str();
        if (row["sub_lots"].size())
          sub += (sub.empty() ? "" : " · ") + names_of(row["sub_lots"]);
        if (row["manual"].boolean())
          sub += (sub.empty() ? "" : " · ") + std::string("pris sans scanner");
        if (!sub.empty())
          ImGui::TextDisabled("%s", sub.c_str());
        if (row["unverified"].boolean())
          ImGui::TextColored(colors::red, "Parti sans vérif (%s)", row["unverified_state"].str().c_str());
        for (const Json &need : row["shopping"].items())
          ImGui::TextColored(colors::red, "À prendre au stock : %d × %s (%s)", need["quantity"].integer(),
                             need["type_name"].str().c_str(), names_of(need["reasons"]).c_str());
        if (stage == "out" || stage == "back")
          for (const Json &note : row["notes"].items())
            ImGui::TextDisabled("réassort : %d × %s", note["quantity"].integer(), note["type_name"].str().c_str());
        ImGui::TableNextColumn();
        state_badge(state_kind(row["state"]["kind"].str()));
        ImGui::SameLine();
        ImGui::TextUnformatted(state_text(row["state"]["label"].str()).c_str());
        ImGui::TableNextColumn();
        if (stage == "prep") {
          if (row["verifs"].size() == 0 && row["shopping"].size() == 0)
            ImGui::TextColored(colors::green, row["is_sealed"].boolean() ? "Scellé : pas de vérif à faire"
                                                                        : "Pas de vérif à faire");
          for (const Json &verif : row["verifs"].items()) {
            ImGui::PushID(verif["id"].str().c_str());
            if (warning_button(("Faire la vérif de " + verif["name"].str()).c_str()))
              verif_from_depart(app, verif["id"].str(), row);
            ImGui::PopID();
          }
          if (small_button("Retirer"))
            remove_lot(app, id);
        } else if (stage == "out" || stage == "back") {
          if (button("Noter le réassort"))
            app.show_lot(id);
          ImGui::SetItemTooltip("Fiche du lot : « Noter le réassort » (matériel utilisé en poste)");
          if (stage == "back" && row["restock_todo"].integer() > 0) {
            ImGui::SameLine();
            if (warning_button(("Faire le réassort (" + nb(row["restock_todo"].integer(), "item") + ")").c_str()))
              app.start_restock(id);
          }
        }
        ImGui::PopID();
      }
      ImGui::EndTable();
    }

    void draw_items(App &app, const Json &depart) {
      if (depart["items"].size() == 0)
        return;
      const bool prep = depart["stage"].str() == "prep";
      ImGui::SeparatorText("Matériel en plus");
      for (const Json &row : depart["items"].items()) {
        ImGui::PushID(static_cast< int >(row["row"].integer()));
        if (!row["consumable"].boolean()) {
          ImGui::Text("%d × %s (sans scan)", row["quantity"].integer(), row["type_name"].str().c_str());
          if (prep) {
            ImGui::SameLine();
            if (small_button("-"))
              count(app, row["type"].str(), -1);
            ImGui::SameLine();
            if (small_button("+"))
              count(app, row["type"].str(), 1);
          }
        } else {
          const bool back = !row["returned"].is_null() && !row["returned"].str().empty();
          if (prep)
            ImGui::Text("%s (consommable scanné)", row["type_name"].str().c_str());
          else
            ImGui::TextColored(back ? colors::green : colors::orange, "%s : %s", row["type_name"].str().c_str(),
                               back ? "rentré" : "à rescanner au retour");
        }
        if (prep) {
          ImGui::SameLine();
          if (small_button("Retirer")) {
            Json body;
            body["row"] = row["row"].integer();
            call(app, "remove-item", body, [&app](const ApiResult &result) {
              if (!result.ok)
                app.notify("Départ : " + result.error, true);
            });
          }
        }
        ImGui::PopID();
      }
    }

    // Ce qu'on peut prendre : les mis en avant en boutons, le reste par la recherche (un scan prend aussi le masque)
    void draw_take(App &app) {
      if (options_.is_null())
        return;
      ImGui::SeparatorText("Prendre");
      bool first = true;
      const auto place = [&first]() {
        if (!first)
          ImGui::SameLine();
        first = false;
      };
      for (const Json &lot : options_["lots"].items())
        if (lot["featured"].boolean() && lot["taken"].str().empty() && !taken_lot(lot["id"].str())) {
          place();
          ImGui::PushID(lot["id"].str().c_str());
          if (button(lot["name"].str().c_str()))
            take_lot(app, lot);
          ImGui::SetItemTooltip("%s", lot["no_scan"].boolean() ? "Pris sans scanner" : "Scannez son étiquette");
          ImGui::PopID();
        }
      for (const Json &type : options_["types"].items())
        if (type["featured"].boolean()) {
          place();
          ImGui::PushID(type["type"].str().c_str());
          if (button(type["name"].str().c_str()))
            take_type(app, type);
          ImGui::SetItemTooltip("%s", type["consumable"].boolean() ? "Scannez chaque item pris" : "+1 sans scan");
          ImGui::PopID();
        }
      if (search_select("take", take_choices_, "key", "label", take_pick_, "Rechercher un lot ou du matériel", nullptr,
                        420.0f, "kind_label")
          && !take_pick_.empty()) {
        const std::string pick = std::exchange(take_pick_, {});
        for (const Json &lot : options_["lots"].items())
          if ("lot:" + lot["id"].str() == pick)
            take_lot(app, lot);
        for (const Json &type : options_["types"].items())
          if ("type:" + type["type"].str() == pick)
            take_type(app, type);
      }
    }

    bool taken_lot(const std::string &id) const {
      for (const Json &row : depart_["lots"].items()) {
        if (row["id"].str() == id)
          return true;
        for (const Json &sub : row["sub_ids"].items())
          if (sub.str() == id)
            return true;
      }
      return false;
    }

    void take_lot(App &app, const Json &lot) {
      if (!lot["taken"].str().empty()) {
        app.notify(lot["name"].str() + " : pris par le départ « " + lot["taken"].str() + " »", true);
        return;
      }
      if (lot["no_scan"].boolean()) {
        Json body;
        body["lot"] = lot["id"].str();
        call(app, "add-lot", body, [this, &app](const ApiResult &result) {
          if (!result.ok)
            app.notify("Départ : " + result.error, true);
          else
            message_ = result.data["message"].str(), message_bad_ = false;
        });
        return;
      }
      if (!scanning_)
        start_scan(app);
      message_     = "Scannez l'étiquette de " + lot["name"].str();
      message_bad_ = false;
    }

    void take_type(App &app, const Json &type) {
      if (!type["consumable"].boolean()) {
        count(app, type["type"].str(), 1);
        return;
      }
      if (!scanning_)
        start_scan(app);
      message_     = "Scannez chaque « " + type["name"].str() + " » pris dans le stock";
      message_bad_ = false;
    }

    void count(App &app, const std::string &type, int delta) {
      Json body;
      body["type"]  = type;
      body["delta"] = delta;
      call(app, "count", body, [&app](const ApiResult &result) {
        if (!result.ok)
          app.notify("Départ : " + result.error, true);
      });
    }

    void remove_lot(App &app, const std::string &id) {
      Json body;
      body["lot"] = id;
      call(app, "remove-lot", body, [&app](const ApiResult &result) {
        if (!result.ok)
          app.notify("Départ : " + result.error, true);
      });
    }

    // la vérif s'ouvre sur le lot (reassort propose a la fin) ; le depart reste ouvert pour la suite
    void verif_from_depart(App &app, const std::string &lot_id, const Json &row) {
      // lot pris en scannant son etiquette : elle n'est pas redemandee a la vérif s'il n'y a pas d'ambiguite
      const std::string taken = row["manual"].boolean() ? std::string() : row["id"].str();
      stop_scan(app);
      app.start_verif(lot_id, "", app.lot_label_scanned(lot_id));
      if (!taken.empty())
        app.verif.depart_labels.insert(taken);
    }

    // « Partir » : des vérifs pas faites → fortement deconseille (les vérifs en premier), « Partir quand même »
    // garde la trace sur le depart et dans le journal
    void draw_leave(App &app, const Json &depart) {
      const int  pending = static_cast< int >(depart["verif_count"].integer());
      const bool empty   = depart["lots"].size() == 0 && depart["items"].size() == 0;
      // materiel prevu pas encore pris (une trousse prevue pas scannee) : signale avant de partir
      int         missing = 0;
      std::string missing_names;
      for (const Json &plan : depart["missing"].items()) {
        missing += static_cast< int >(plan["quantity"].integer() - plan["taken"].integer());
        missing_names += (missing_names.empty() ? "" : ", ") + plan["name"].str() + " "
                       + std::to_string(plan["taken"].integer()) + "/" + std::to_string(plan["quantity"].integer());
      }
      std::string left;
      if (missing)
        left = nb(missing, "prévu pas pris", "prévus pas pris");
      if (pending)
        left += (left.empty() ? "" : ", ") + nb(pending, "vérif à faire", "vérifs à faire");
      ImGui::BeginDisabled(empty || busy_);
      if (!left.empty() ? warning_button(("Partir (" + left + ")").c_str()) : primary_button("Partir"))
        ImGui::OpenPopup("leave");
      ImGui::EndDisabled();
      if (!ImGui::BeginPopup("leave"))
        return;
      ImGui::PushTextWrapPos(ImGui::GetCursorPosX() + 460.0f);
      if (missing) {
        ImGui::TextColored(colors::orange, "Du matériel prévu n'est pas pris");
        ImGui::TextWrapped("%s. Prenez-le, ou partez sans s'il ne vient pas.", missing_names.c_str());
      }
      if (pending) {
        ImGui::TextColored(colors::orange, "Des lots ne sont pas vérifiés");
        ImGui::TextUnformatted("Partir avec un lot pas vérifié, c'est risquer de manquer de matériel en intervention. "
                               "Faites leur vérif avant de partir.");
      } else if (!missing) {
        ImGui::TextUnformatted("Partir ? Les lots passent « En poste » et le matériel scanné sort du stock.");
      }
      ImGui::PopTextWrapPos();
      bool closed = false;
      for (const Json &row : depart["lots"].items())
        for (const Json &verif : row["verifs"].items()) {
          ImGui::PushID(verif["id"].str().c_str());
          if (!closed && primary_button(("Faire la vérif de " + verif["name"].str()).c_str())) {
            ImGui::CloseCurrentPopup();
            closed = true;
            verif_from_depart(app, verif["id"].str(), row);
          }
          ImGui::PopID();
        }
      if (!closed) {
        if (pending   ? danger_button("Partir quand même (sera noté)")
            : missing ? danger_button("Partir sans")
                      : (primary_button("Partir") || enter_pressed())) {
          ImGui::CloseCurrentPopup();
          leave(app, pending > 0 || missing > 0);
        }
        ImGui::SameLine();
        if (button("Annuler"))
          ImGui::CloseCurrentPopup();
      }
      ImGui::EndPopup();
    }

    void leave(App &app, bool force) {
      Json body;
      body["force"] = force;
      call(app, "leave", body, [this, &app](const ApiResult &result) {
        if (!result.ok) {
          app.notify("Départ : " + result.error, true);
          return;
        }
        stop_scan(app);
        std::string refused = names_of(result.data["refused"]);
        app.notify("Bon poste ! Notez le réassort sur les lots pendant le poste."
                   + (refused.empty() ? "" : " Plus en stock, pas pris : " + refused + "."));
      });
    }

    void draw_close(App &app) {
      if (primary_button("Clore le départ")) {
        close_preview_ = Json();
        call(app, "close-preview", Json::object(), [this](const ApiResult &result) {
          if (result.ok)
            close_preview_ = result.data;
        });
        ImGui::OpenPopup("close");
      }
      if (!ImGui::BeginPopup("close"))
        return;
      ImGui::PushTextWrapPos(ImGui::GetCursorPosX() + 460.0f);
      ImGui::TextUnformatted("Le réassort est fait et le matériel est rangé ?");
      if (close_preview_.is_null()) {
        ImGui::TextDisabled("Chargement...");
      } else {
        if (close_preview_["lots"].size())
          ImGui::Text("%s en vérif recommandée : %s.", nb(static_cast< int >(close_preview_["lots"].size()), "lot passe", "lots passent").c_str(),
                      names_of(close_preview_["lots"]).c_str());
        if (close_preview_["restock"].size())
          ImGui::TextColored(colors::orange, "Réassort encore à faire : %s (reste orange).",
                             names_of(close_preview_["restock"]).c_str());
        if (close_preview_["used"].size())
          ImGui::TextColored(colors::orange, "%s, comptés utilisés : %s.",
                             nb(static_cast< int >(close_preview_["used"].size()), "consommable pas rescanné", "consommables pas rescannés").c_str(),
                             names_of(close_preview_["used"]).c_str());
      }
      ImGui::PopTextWrapPos();
      ImGui::BeginDisabled(close_preview_.is_null());
      if (primary_button("Clore le départ##confirm")) {
        ImGui::CloseCurrentPopup();
        stop_scan(app);
        call(app, "close", Json::object(), [&app](const ApiResult &result) {
          if (!result.ok)
            app.notify("Départ : " + result.error, true);
          else
            app.notify("Départ clos. Merci !");
        });
      }
      ImGui::EndDisabled();
      ImGui::SameLine();
      if (button("Annuler"))
        ImGui::CloseCurrentPopup();
      ImGui::EndPopup();
    }

    // -- serveur --------------------------------------------------------------------------------------------------

    void call(App &app, const std::string &action, Json body, std::function< void(const ApiResult &) > done) {
      body["user"]         = app.user_ref();
      busy_                = true;
      const std::string id = id_;
      app.api.post("/api/departs/" + url_encode(id) + "/" + action + "/", body,
                   [this, id, done](const ApiResult &result) {
                     busy_ = false;
                     if (result.ok && id == id_ && result.data["id"].str() == id)
                       depart_ = result.data;
                     next_poll_ = ImGui::GetTime() + kPollSeconds;
                     done(result);
                   });
    }

    void load(App &app) {
      Json body;
      body["user"]      = app.user_ref();
      loading_          = true;
      const int request = ++request_;
      app.api.post("/api/departs/list/", body, [this, &app, request](const ApiResult &result) {
        if (request != request_)
          return;
        loading_ = false;
        if (!result.ok) {
          app.notify("Départs : " + result.error, true);
          return;
        }
        index_ = result.data;
      });
    }

    void load_detail(App &app) {
      Json body;
      body["user"]          = app.user_ref();
      const std::string id  = id_;
      const int request     = ++detail_request_;
      app.api.post("/api/departs/" + url_encode(id) + "/", body, [this, id, request](const ApiResult &result) {
        if (request != detail_request_ || id != id_)
          return;
        if (result.ok) {
          depart_ = result.data;
          error_.clear();
        } else if (result.status == 404) {
          depart_ = Json();
          error_  = "Départ introuvable (annulé ?)";
        } else if (depart_.is_null()) {
          error_ = result.error;
        }
      });
    }

    void load_options(App &app) {
      Json body;
      body["user"]   = app.user_ref();
      body["depart"] = id_;
      options_       = Json::object(); // pas de nouvelle demande pendant la lecture
      app.api.post("/api/departs/options/", body, [this](const ApiResult &result) {
        if (!result.ok)
          return;
        options_      = result.data;
        take_choices_ = Json::array();
        plan_choices_ = Json::array();
        for (const Json &lot : options_["lots"].items()) {
          Json row          = Json::object();
          row["key"]        = "lot:" + lot["id"].str();
          row["label"]      = lot["name"].str();
          row["kind_label"] = lot["taken"].str().empty() ? "lot" : "pris : " + lot["taken"].str();
          take_choices_.push_back(row);
        }
        for (const Json &type : options_["types"].items()) {
          Json row          = Json::object();
          row["key"]        = "type:" + type["type"].str();
          row["label"]      = type["name"].str();
          row["kind_label"] = "matériel";
          take_choices_.push_back(row);
          Json plan          = row;
          plan["kind"]       = "item";
          plan["id"]         = type["type"].str();
          plan_choices_.push_back(plan);
        }
        for (const Json &lot_type : options_["lot_types"].items()) {
          Json plan          = Json::object();
          plan["key"]        = "lots:" + lot_type["type"].str();
          plan["label"]      = lot_type["name"].str();
          plan["kind_label"] = "type de lot";
          plan["kind"]       = "lot";
          plan["id"]         = lot_type["type"].str();
          plan_choices_.push_back(plan);
        }
      });
    }

    Json        index_ = Json::object();
    std::string id_;
    Json        depart_;
    Json        options_;
    Json        take_choices_ = Json::array();
    Json        plan_choices_ = Json::array();
    std::string take_pick_;
    std::string plan_pick_;
    Json        close_preview_;
    std::string error_;
    std::string message_;
    bool        message_bad_  = false;
    bool        scanning_     = false;
    bool        loading_      = false;
    bool        busy_         = false;
    bool        closed_open_  = false;
    int         request_        = 0;
    int         detail_request_ = 0;
    int         seen_version_   = -1;
    double      next_poll_      = 0.0;
    // creation et modification
    bool        form_open_    = false;
    std::string form_id_;
    bool        form_planned_ = false;
    bool        form_urgent_  = false;
    std::string form_name_;
    std::string form_note_;
    std::string form_date_; // JJ/MM/AAAA
    Json        form_saved_; // form_json() a l'ouverture du formulaire : modifications reperees
    Json        form_members_ = Json::array();
    Json        form_before_  = Json::array();
    Json        form_plans_   = Json::array();
    std::string member_query_;
    Json        member_results_   = Json::array();
    double      member_search_at_ = 0.0;
    int         member_request_   = 0;
};

} // namespace

std::unique_ptr< AppWindow > make_departs_window() {
  return std::make_unique< DepartsWindow >();
}

} // namespace qrprotec
