/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          lots_window.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "../pile_link.hpp"
#include "../widgets.hpp"
#include "../../core/codes.hpp"
#include "../../core/plural.hpp"
#include "../../core/search.hpp"
#include "imgui_stdlib.h"
#include "windows.hpp"

#include <algorithm>
#include <cctype>
#include <functional>
#include <set>
#include <vector>

namespace qrprotec {

namespace {

// Couleur d'un etat calcule par le serveur (lot global) : "ok", "warn" ou "bad"
ImVec4 kind_color(const std::string &kind) {
  return kind == "ok" ? colors::green : kind == "warn" ? colors::orange : colors::red;
}

// Libelle court pour une cellule (sans le symbole ni le detail apres la virgule)
std::string short_label(const std::string &label) {
  std::string text = label.substr(0, label.find(','));
  for (const char *symbol : { "✔ ", "✘ ", "⚠ " })
    if (text.rfind(symbol, 0) == 0)
      text = text.substr(std::string(symbol).size());
  return text;
}

// Vue publique des lots : ce qui est perime, ce qui manque, et lancement d'une verif.
class LotsWindow final : public AppWindow {
  public:
    LotsWindow() : AppWindow("lots", "Lots", false, true) {}

    void on_open(App &app) override { app.refresh_lots(); }

    void reset_view(App &) override {
      selected_.clear();
      details_      = Json();
      confirm_used_ = false;
      confirm_stop_[0] = confirm_stop_[1] = false;
      seal_check_.clear();
      filter_.clear();
      only_problems_   = false;
      seen_privileged_ = -1; // rangements du stock : de nouveau selon le role, au prochain affichage
      mode_            = Mode::List;
      wide_            = false;
      panel_->reset();
      pile_.reset();
    }

    UnsavedChanges unsaved_changes(App &app) override { return unsaved(app); }

    void draw(App &app) override {
      pile_.sync(app, *this); // pile de scans : filtre « Pile », reperes, lot du dernier item
      // liste rechargee (Rafraichir, rafraichissement automatique, fin de verif...) : la fiche affichee est relue
      // aussi, sans etre videe (onglet actif et saisie gardes)
      if (seen_lots_version_ != app.catalog.lots_version) {
        seen_lots_version_ = app.catalog.lots_version;
        if (!selected_.empty())
          reload(app);
      }
      if (const std::string id = app.take_lot_to_show(); !id.empty()) { // etiquette publique ou scelle scanne
        const std::string seal = app.take_seal_to_show();
        leave_lot(app, [this, &app, id, seal] { select(app, id, seal); });
      }
      // rangements du stock : affiches par defaut en gestion et admin, masques sinon (a chaque changement de role)
      if (const int privileged = app.privileged() ? 1 : 0; privileged != seen_privileged_) {
        seen_privileged_ = privileged;
        show_storage_    = privileged == 1;
      }
      if (app.take_lots_to_treat()) { // voyant de la barre de menu
        only_problems_ = true; // la case des rangements du stock reste comme elle est
        filter_.clear();
      }
      if (button("Rafraîchir"))
        app.refresh_lots();
      ImGui::SameLine();
      ImGui::SetNextItemWidth(250.0f);
      ImGui::InputTextWithHint("##filter", "Filtrer", &filter_);
      ImGui::SameLine();
      ImGui::Checkbox("Seulement les lots à traiter", &only_problems_);
      ImGui::SameLine();
      ImGui::Checkbox("Afficher les rangements du stock", &show_storage_);
      // pastille « Pile » : seulement les lots ou sont ranges les items scannes (et les lots au-dessus) et le lot cible
      int pile_lots = static_cast< int >(app.pile().lots.size());
      if (!app.pile().target_lot.empty() && !app.pile().lots.count(app.pile().target_lot))
        ++pile_lots;
      pile_.chip(app, pile_lots, "les lots où sont rangés les items scannés");
      // dernier scan (niveau 3) : le lot de l'item choisi si aucune fiche n'est ouverte, sinon amene au milieu
      if (pile_.take_jump() && !app.pile().last_lot.empty()) {
        scroll_lot_ = app.pile().last_lot;
        if (selected_.empty() && mode_ == Mode::List)
          select(app, scroll_lot_);
      }
      if (app.catalog.loading_lots) {
        ImGui::SameLine();
        ImGui::TextDisabled("chargement...");
      }
      // gestion et admins : gestion des lots (ex-fenetre Gestion des lots) depuis la liste des lots
      if (app.privileged()) {
        panel_->sync(app);
        // mode demande depuis le hub (« Aller a... ») : nouveau lot, ordre, archives
        if (const std::string mode = std::exchange(app.lots_mode_to_open_, std::string()); !mode.empty()) {
          const Mode next = mode == "new" ? Mode::New : mode == "order" ? Mode::Order : Mode::Archived;
          leave_lot(app, [this, next] {
            if (next == Mode::New)
              panel_->start_new();
            mode_ = next;
          });
        }
        if (button("Nouveau lot..."))
          leave_lot(app, [this] {
            panel_->start_new();
            mode_ = Mode::New;
          });
        ImGui::SetItemTooltip("Créer un lot ou une série de lots d'un type (menu Lots › Types de lots pour les types).");
        ImGui::SameLine();
        if (button("Ordre des lots..."))
          mode_ = Mode::Order;
        ImGui::SetItemTooltip("Ordre des lots de même couleur, ici, sur le web et dans les vérifs.");
        ImGui::SameLine();
        if (button("Lots archivés..."))
          mode_ = Mode::Archived;
      } else
        mode_ = Mode::List;
      if (mode_ != Mode::List) {
        draw_mode(app);
        return;
      }

      // Echap (hors saisie du filtre) : remet la fiche agrandie a cote de la liste, sinon ferme la fiche de droite
      if (!selected_.empty() && escape_pressed() && !ImGui::GetIO().WantTextInput) {
        if (wide_)
          wide_ = false;
        else
          leave_lot(app, [this] { selected_.clear(); });
      }
      // fiche agrandie (onglets de gestion) : elle prend toute la fenetre, Echap ou ⤡ la remet a cote de la liste
      const bool  wide          = wide_ && !selected_.empty();
      const float details_width = selected_.empty() ? 0.0f
                                : ImGui::GetContentRegionAvail().x * (app.privileged() ? 0.55f : 0.45f);
      if (wide) {
        ImGui::BeginChild("details", ImVec2(0, 0), ImGuiChildFlags_Borders);
        draw_details(app);
        ImGui::EndChild();
        return;
      }
      ImGui::BeginChild("list", ImVec2(selected_.empty() ? 0.0f : -details_width, 0));
      // rangements du stock dans leur propre tableau, sous celui des lots, seulement si la case est cochee
      if (show_storage_) {
        draw_table(app, false, ImGui::GetContentRegionAvail().y * 0.6f);
        ImGui::SeparatorText("Rangements du stock");
        draw_table(app, true, 0.0f);
      }
      else
        draw_table(app, false, 0.0f);
      ImGui::EndChild();
      if (!selected_.empty()) {
        ImGui::SameLine();
        ImGui::BeginChild("details", ImVec2(0, 0), ImGuiChildFlags_Borders);
        draw_details(app);
        ImGui::EndChild();
      }
    }

  private:
    // storage : tableau des rangements du stock, sinon celui des lots ; height 0 = toute la place restante
    void draw_table(App &app, bool storage, float height) {
      const ImGuiTableFlags flags = ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY
                                  | ImGuiTableFlags_Resizable;
      // fiche ouverte ou fenetre etroite (a cote des Signalements) : on masque les colonnes secondaires
      const bool compact = !selected_.empty() || ImGui::GetContentRegionAvail().x < 700.0f;
      const std::string table_id = std::string(storage ? "storage" : "lots") + (compact ? "_compact" : "");
      if (!ImGui::BeginTable(table_id.c_str(), compact ? 3 : 5, flags, ImVec2(0.0f, height)))
        return;
      ImGui::TableSetupScrollFreeze(0, 1);
      ImGui::TableSetupColumn(storage ? "Rangement" : "Lot", ImGuiTableColumnFlags_WidthStretch);
      if (!compact)
        ImGui::TableSetupColumn("Items", ImGuiTableColumnFlags_WidthFixed, 60.0f);
      ImGui::TableSetupColumn("Périmés", ImGuiTableColumnFlags_WidthFixed, compact ? 70.0f : 80.0f);
      ImGui::TableSetupColumn("État", ImGuiTableColumnFlags_WidthFixed, compact ? 150.0f : 160.0f);
      if (!compact)
        ImGui::TableSetupColumn("Vérif / validité", ImGuiTableColumnFlags_WidthFixed, 200.0f);
      ImGui::TableHeadersRow();
      // lots a traiter en haut (rouges, orange, puis peremption ou revision proche), chacun suivi de ses sous-lots :
      // ordre calcule par le serveur (serializers.attention_order)
      std::vector< const Json * > lots;
      const Json                  shown = without_hidden(app.catalog.lots); // lot cache (B+ du VPS) : hors de l'arbre
      for (const Json &lot : shown.items())
        lots.push_back(&lot);
      std::stable_sort(lots.begin(), lots.end(), [](const Json *a, const Json *b) {
        return (*a)["attention_order"].integer() < (*b)["attention_order"].integer();
      });
      for (const Json *lot_row : lots) {
        const Json       &lot  = *lot_row;
        const std::string id   = lot["id"].str();
        const std::string name = lot["name"].str();
        const int         expired = lot["expired_count"].integer();
        const int         soon    = lot["expiring_soon_count"].integer();
        const auto        own_soon = [&lot](const char *key) { // revision, desinfection du lot lui-meme
          const auto due = Date::parse(lot[key]["due"].str());
          return due && *due <= Date::today().plus_days(30) ? 1 : 0;
        };
        const int         revisions = lot["revision_late_count"].integer() + lot["revision_soon_count"].integer()
                                    + own_soon("lot_revision");
        const int         disinfections = lot["disinfection_late_count"].integer() + lot["disinfection_soon_count"].integer()
                                        + own_soon("lot_disinfection");
        const LotStatus   status   = lot_status(lot);
        const int         depth    = lot["depth"].integer();
        // lot global : son etat est celui de l'ensemble de ses lots (tous valides, verif la plus ancienne)
        const bool        top      = depth == 0 && !lot["global"].is_null();
        const ImVec4      color    = top ? kind_color(lot["global"]["kind"].str()) : lot_status_color(status);
        const bool        ok       = top ? lot["global"]["kind"].str() == "ok" : lot_ok(status);
        if (!search_matches(filter_, name + " " + id + " " + lot["lot_type_name"].str()))
          continue;
        // rangements dans leur tableau ; case decochee : le rangement ouvert (ex : etiquette scannee) reste ici
        if (storage ? !lot["storage"].boolean()
                    : lot["storage"].boolean() && (show_storage_ || id != selected_))
          continue;
        if (only_problems_ && ok && soon == 0 && revisions == 0 && disinfections == 0)
          continue;
        const int  in_pile = app.pile().lot_count(id);
        const bool target  = app.pile().target_lot == id;
        if (pile_.filtering() && in_pile == 0 && !target)
          continue;
        ImGui::TableNextRow();
        // vert = verifie et complet, rouge sinon (incomplet, perimes, jamais verifie)
        row_color(color, ok ? 0.22f : 0.30f);
        ImGui::TableNextColumn();
        ImGui::Indent(depth * 18.0f + 1.0f);
        if (scroll_lot_ == id) { // lot du dernier item scanne : amene au milieu
          ImGui::SetScrollHereY(0.5f);
          scroll_lot_.clear();
        }
        if (target && in_pile == 0)
          pile_mark(app, 1, "Lot cible : étiquette clé scannée (pile de scans)");
        else
          pile_mark(app, in_pile, target ? "Lot cible (étiquette clé) et items de la pile de scans rangés dedans"
                                         : "Items de la pile de scans rangés dans ce lot (ou ses sous-lots)");
        const std::string label = (depth > 0 ? "└ " : "") + name + "##" + id;
        if (ImGui::Selectable(label.c_str(), selected_ == id, ImGuiSelectableFlags_SpanAllColumns)) {
          if (selected_ == id)
            leave_lot(app, [this] { selected_.clear(); }); // re-clic sur le lot ouvert : la fiche se ferme
          else
            leave_lot(app, [this, &app, id] { select(app, id); });
        }
        ImGui::Unindent(depth * 18.0f + 1.0f);
        if (!compact) {
          ImGui::SameLine();
          // rangement du stock : son genre (« Pièce », « Armoire »...) a la place du type
          const std::string kind = lot["storage_kind"].str();
          if (!kind.empty())
            ImGui::TextDisabled("%s", utf8_capitalize(kind).c_str());
          else
            ImGui::TextDisabled("%s%s", lot["lot_type_name"].str().c_str(),
                                top ? " · lot global" : lot["storage"].boolean() ? " · rangement" : "");
        }
        if (!lot["out_with"].str().empty()) {
          // parti avec une liste sortie, pas encore rentre (comme sur l'Etat des lots du web)
          ImGui::SameLine();
          ImGui::TextColored(ImVec4(0.14f, 0.39f, 0.70f, 1.0f), "· En poste");
          ImGui::SetItemTooltip("En poste avec le départ « %s » : clos au retour dans la fenêtre Départs", lot["out_with"].str().c_str());
        }
        if (revisions > 0) {
          ImGui::SameLine();
          ImGui::TextColored(colors::orange, "· %d à réviser", revisions);
          ImGui::SetItemTooltip("Matériel dont la révision est en retard ou dans les 30 jours");
        }
        if (disinfections > 0) {
          ImGui::SameLine();
          ImGui::TextColored(colors::orange, "· %d à désinfecter", disinfections);
          ImGui::SetItemTooltip("Matériel dont la désinfection est en retard ou dans les 30 jours");
        }
        if (!compact) {
          ImGui::TableNextColumn();
          ImGui::Text("%d", lot["item_count"].integer());
        }
        ImGui::TableNextColumn();
        if (expired > 0)
          ImGui::TextColored(colors::red, "%d", expired);
        else if (soon > 0)
          ImGui::TextColored(colors::orange, "%d bientôt", soon);
        else
          ImGui::TextUnformatted("0");

        ImGui::TableNextColumn();
        // cellule d'etat en couleur pleine
        ImGui::TableSetBgColor(ImGuiTableBgTarget_CellBg, ImGui::GetColorU32(color));
        ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 1, 1, 1));
        // bulle d'etat (code commun web et poste) puis l'etat en clair
        state_badge(top ? state_kind(lot["global"]["kind"].str()) : lot_state_kind(status), nullptr, true); // cellule coloree
        ImGui::SameLine(0.0f, ImGui::GetStyle().ItemInnerSpacing.x);
        if (top)
          ImGui::TextUnformatted(short_label(lot["global"]["label"].str()).c_str());
        else
          ImGui::TextUnformatted(state_text(lot_status_label(status)).c_str());
        ImGui::PopStyleColor();
        if (top)
          ImGui::SetItemTooltip("Lot global : valide si tous ses lots le sont.\nPropre état : %s",
                                lot_status_label(status));
        if (!compact) {
          ImGui::TableNextColumn();
          if (lot["is_sealed"].boolean()) {
            // lot scelle : sa date limite de validite (premiere peremption sous le scelle) a la place de la verif
            ImGui::TextUnformatted(lot["valid_until"].is_null()
                                       ? "Scellé, sans date limite"
                                       : ("Scellé, jusqu'au " + display_date(lot["valid_until"])).c_str());
            ImGui::SetItemTooltip("Lot scellé : valide jusqu'à la première péremption de son contenu.\n"
                                  "Dernière vérif : %s", display_datetime(lot["last_verif"], true).c_str());
          } else {
            // lot global : la plus ancienne des dernieres verifs de ses lots
            ImGui::TextUnformatted(display_datetime(top ? lot["global"]["last_verif"] : lot["last_verif"]).c_str());
          }
        }
      }
      ImGui::EndTable();
    }

    // Fiche de gestion du lot modifiee (gestion, admins) pas encore enregistree
    UnsavedChanges unsaved(App &app) { return app.privileged() ? panel_->unsaved_lot(app) : UnsavedChanges{}; }

    // Quitter la fiche du lot (autre lot, fiche fermee, nouveau lot) : demande d'abord si elle est modifiee
    void leave_lot(App &app, std::function< void() > next) { app.leave_form(unsaved(app), std::move(next)); }

    void select(App &app, const std::string &id, const std::string &seal = {}) {
      selected_   = id;
      details_    = Json();
      confirm_used_ = false;
      confirm_stop_[0] = confirm_stop_[1] = false;
      seal_check_.clear();
      const std::string query = seal.empty() ? "" : "?seal=" + url_encode(seal);
      app.api.get("/api/lots/" + url_encode(id) + "/" + query, [this, &app, id](const ApiResult &result) {
        if (selected_ != id)
          return;
        if (result.ok) {
          details_    = result.data;
          seal_check_ = result.data["seal_check"].str();
        }
        else
          app.notify(result.error, true);
      });
    }

    // Meme lot relu (liste rechargee) : la fiche reste affichee pendant la requete. Videe, elle disparaissait avec ses
    // onglets de gestion et revenait sur « État et contenu » ; le resultat du scelle scanne et la confirmation de « lot
    // utilise » restent aussi.
    void reload(App &app) {
      if (details_.is_null()) { // premier chargement encore en cours : on le relance
        select(app, selected_);
        return;
      }
      const std::string id = selected_;
      app.api.get("/api/lots/" + url_encode(id) + "/", [this, &app, id](const ApiResult &result) {
        if (selected_ != id || details_.is_null())
          return;
        if (result.ok)
          details_ = result.data;
        else
          app.notify(result.error, true);
      });
    }

    // Reassort note du lot et de ses sous-lots : (lot, lignes)
    std::vector< std::pair< const Json *, const Json * > > restock_groups() const {
      std::vector< std::pair< const Json *, const Json * > > groups;
      if (details_["restock_notes"].size() > 0)
        groups.emplace_back(&details_, &details_["restock_notes"]);
      for (const Json &row : details_["descendants"].items())
        if (row["restock_notes"].size() > 0)
          groups.emplace_back(&row, &row["restock_notes"]);
      return groups;
    }

    long long restock_total() const {
      long long total = 0;
      for (const auto &[lot, rows] : restock_groups())
        for (const Json &row : rows->items())
          total += row["quantity"].integer();
      return total;
    }

    // − / + : la fiche change tout de suite (connecte), le changement part au serveur ; la liste des lots est relue
    // une fois tous les changements arrives (App::change_restock_note)
    void bump_note(App &app, const std::string &lot_id, const std::string &type, const std::string &name, int add) {
      if (app.logged_in()) {
        Json *lot = details_["id"].str() == lot_id ? &details_ : nullptr;
        for (Json &row : details_["descendants"].items())
          if (!lot && row["id"].str() == lot_id)
            lot = &row;
        if (lot) {
          Json &rows = (*lot)["restock_notes"];
          if (!rows.is_array())
            rows = Json::array();
          auto &items = rows.items();
          auto  found = std::find_if(items.begin(), items.end(), [&](const Json &row) { return row["type"].str() == type; });
          const int before = found == items.end() ? 0 : (*found)["quantity"].integer();
          const int after  = std::clamp(before + add, 0, 999);
          if (after == before)
            return;
          if (after == 0)
            items.erase(found);
          else if (found != items.end())
            (*found)["quantity"] = after;
          else {
            Json row          = Json::object();
            row["type"]       = type;
            row["type_name"]  = name;
            row["quantity"]   = after;
            row["from_verif"] = false;
            row["by"]         = app.user ? app.user->prenom : std::string("moi");
            items.push_back(row);
          }
        }
      }
      app.change_restock_note(lot_id, type, add);
    }

    // « Noté par Anne-Sophie à 20:38 » (aujourd'hui), « ... hier à 20:38 » : derniere action sur la ligne
    static std::string noted_by(App &app, const Json &row) {
      std::string when = row["at"].is_null() ? std::string() : relative_datetime(row["at"].str(), app.today(), false, true);
      const std::string today_prefix = "aujourd'hui ";
      if (when.rfind(today_prefix, 0) == 0)
        when.erase(0, today_prefix.size());
      return "Noté par " + row["by"].str() + (when.empty() ? "" : " " + when);
    }

    int noted_quantity(const std::string &type) const {
      for (const Json &row : details_["restock_notes"].items())
        if (row["type"].str() == type)
          return row["quantity"].integer();
      return 0;
    }

    // « Réassort à faire » : la liste notee en poste, modifiable (−/+), et « Noter le réassort » pour ajouter un item
    void draw_restock_notes(App &app, bool editable) {
      const auto groups = restock_groups();
      editable = editable && details_["active"].boolean(true) && !details_["storage"].boolean()
                 && !details_["is_sealed"].boolean();
      if (groups.empty() && !editable)
        return;
      if (!groups.empty())
        ImGui::SeparatorText("Réassort à faire");
      // « − » de la gestion ou d'un admin la ou il serait grise pour un secouriste : confirmation
      if (app.restock_confirm.is_object()) {
        const std::string lot_id = app.restock_confirm["lot"].str();
        bool              here   = lot_id == details_["id"].str();
        for (const Json &row : details_["descendants"].items())
          here = here || row["id"].str() == lot_id;
        if (here) {
          ImGui::TextColored(colors::orange, "%s", app.restock_confirm["message"].str().c_str());
          if (warning_button("Retirer quand même##undo")) {
            app.change_restock_note(lot_id, app.restock_confirm["type"].str(), -1, true);
            app.restock_confirm = Json();
          }
          ImGui::SameLine();
          if (button("Annuler##undo"))
            app.restock_confirm = Json();
        }
      }
      const bool many = groups.size() > 1 || (!groups.empty() && groups[0].first != &details_);
      for (const auto &[lot, rows] : groups) {
        for (const Json &row : rows->items()) {
          ImGui::PushID((*lot)["id"].str().c_str());
          ImGui::PushID(row["type"].str().c_str());
          if (editable) {
            const std::string lot_id = (*lot)["id"].str(), type = row["type"].str(), name = row["type_name"].str();
            if (small_button("−")) {
              bump_note(app, lot_id, type, name, -1);
              ImGui::PopID();
              ImGui::PopID();
              return; // la liste a change sous nos pieds : on la redessine a l'image suivante
            }
            ImGui::SameLine();
            if (small_button("+")) {
              bump_note(app, lot_id, type, name, 1);
              ImGui::PopID();
              ImGui::PopID();
              return;
            }
            ImGui::SameLine();
          }
          ImGui::TextColored(colors::orange, "%lld × %s%s", row["quantity"].integer(), row["type_name"].str().c_str(),
                             many ? (" (" + (*lot)["name"].str() + ")").c_str() : "");
          ImGui::SameLine();
          ImGui::TextDisabled("%s", row["from_verif"].boolean() ? "manquant à la vérif"
                                                                : noted_by(app, row).c_str());
          ImGui::PopID();
          ImGui::PopID();
        }
      }
      if (!editable)
        return;
      if (!noting_) {
        if (button("Noter le réassort (matériel utilisé en poste)", ImVec2(-1, 0))) {
          noting_ = true;
          note_filter_.clear();
          note_types_ = Json();
          note_pinned_.clear(); // deja notes a l'ouverture : en tete jusqu'a « Terminé »
          for (const Json &row : details_["restock_notes"].items())
            note_pinned_.push_back({ row["type"].str(), row["type_name"].str() });
          if (app.catalog.item_types.size() == 0)
            app.refresh_item_types();
          const std::string id = details_["id"].str();
          app.load_restock_types(id, [this, id](const Json &types) {
            if (noting_ && details_["id"].str() == id)
              note_types_ = types;
          });
        }
        return;
      }
      ImGui::SetNextItemWidth(-1);
      ImGui::InputTextWithHint("##note_filter", "Chercher un autre item (compresses, gants...)", &note_filter_);
      const std::string query = note_filter_;
      // le plus utilise du lot en tete puis le prevu (ordre du serveur, recalcule chaque jour) ; une ligne ne bouge
      // pas quand on la touche. Sans reponse du serveur : les types du lot, puis la recherche dans le catalogue.
      std::set< std::string > expected;
      for (const Json &row : details_["requirements"].items())
        expected.insert(row["type"].str());
      struct Candidate {
        std::string type, name;
        bool        expected;
        int         planned = 0; // contenu prevu du lot (sous-lots compris)
      };
      std::vector< Candidate > candidates;
      if (note_types_.is_array()) {
        for (const Json &type : note_types_.items()) {
          const bool shown = query.empty() ? (type["used"].integer() > 0 || type["expected"].boolean())
                                           : search_score(query, type["name"].str()) >= 0;
          if (shown)
            candidates.push_back({ type["type"].str(), type["name"].str(), type["expected"].boolean(),
                                   type["planned"].integer() });
        }
      } else {
        for (const Json &type : app.catalog.item_types.items()) {
          if (type["archived"].boolean() || !type["physical"].boolean(true))
            continue;
          const bool in_lot = expected.count(type["type"].str()) > 0;
          if (query.empty() ? in_lot : search_score(query, type["name"].str()) >= 0)
            candidates.push_back({ type["type"].str(), type["name"].str(), in_lot });
        }
      }
      if (!query.empty() && candidates.size() > 30)
        candidates.resize(30);
      if (query.empty() && !note_pinned_.empty()) {
        // deja notes a l'ouverture en tete ; ce qu'on note ensuite reste a sa place (on peut toucher + vite) et
        // remontera a la prochaine ouverture
        std::vector< Candidate > ordered;
        std::set< std::string >  pinned;
        for (const auto &[code, name] : note_pinned_) {
          pinned.insert(code);
          auto found = std::find_if(candidates.begin(), candidates.end(), [&](const Candidate &c) { return c.type == code; });
          ordered.push_back(found != candidates.end() ? *found : Candidate{ code, name, expected.count(code) > 0 });
        }
        for (const Candidate &candidate : candidates)
          if (!pinned.count(candidate.type))
            ordered.push_back(candidate);
        candidates = std::move(ordered);
      }
      if (ImGui::BeginChild("##note_types", ImVec2(0, std::min(320.0f, ImGui::GetFrameHeightWithSpacing() * (candidates.size() + 0.5f))),
                            ImGuiChildFlags_Borders)) {
        for (const Candidate &type : candidates) {
          ImGui::PushID(type.type.c_str());
          const int quantity = noted_quantity(type.type);
          ImGui::BeginDisabled(quantity == 0);
          const bool minus = small_button("−");
          ImGui::EndDisabled();
          ImGui::SameLine();
          ImGui::Text("%3d", quantity);
          ImGui::SameLine();
          const bool plus = small_button("+");
          ImGui::SameLine();
          if (quantity > 0)
            ImGui::TextColored(colors::orange, "%s", type.name.c_str());
          else
            ImGui::TextUnformatted(type.name.c_str());
          if (!type.expected) {
            ImGui::SameLine();
            ImGui::TextDisabled("(pas prévu dans ce lot)");
          } else if (type.planned > 0 && quantity > type.planned) { // plus que le contenu prevu du lot
            ImGui::SameLine();
            ImGui::TextColored(colors::blue, "%d en plus", quantity - type.planned);
          }
          ImGui::PopID();
          if (minus || plus) {
            bump_note(app, details_["id"].str(), type.type, type.name, plus ? 1 : -1);
            break;
          }
        }
      }
      ImGui::EndChild();
      if (button("Terminé##noting", ImVec2(-1, 0)))
        noting_ = false;
    }

    void draw_details(App &app) {
      // croix en haut a droite (comme re-cliquer sur le lot ou Echap) : ferme la fiche
      const float pad         = ImGui::GetStyle().FramePadding.x * 2.0f;
      const float close_width = ImGui::CalcTextSize("✕").x + pad;
      const float wide_width  = app.privileged() ? ImGui::CalcTextSize("Agrandir").x + pad + ImGui::GetStyle().ItemSpacing.x : 0.0f;
      const float line_y      = ImGui::GetCursorPosY();
      ImGui::SetCursorPosX(ImGui::GetCursorPosX() + ImGui::GetContentRegionAvail().x - close_width - wide_width);
      if (app.privileged()) { // gestion : fiche complete sur toute la fenetre, pour les onglets de gestion
        if (small_button(wide_ ? "Réduire##wide" : "Agrandir##wide"))
          wide_ = !wide_;
        ImGui::SetItemTooltip(wide_ ? "Remettre la fiche à côté de la liste (Échap)" : "Fiche sur toute la fenêtre");
        ImGui::SameLine();
      }
      if (small_button("✕##close")) {
        leave_lot(app, [this] {
          selected_.clear();
          wide_ = false;
        });
        return;
      }
      ImGui::SetItemTooltip("Fermer la fiche (ou re-cliquer sur le lot, Échap)");
      ImGui::SetCursorPosY(line_y);
      if (details_.is_null()) {
        ImGui::TextDisabled("Chargement...");
        return;
      }
      ImGui::PushFont(nullptr, ImGui::GetStyle().FontSizeBase * 1.3f);
      ImGui::TextUnformatted(details_["name"].str().c_str());
      ImGui::PopFont();
      if (!details_["storage_kind"].str().empty()) // rangement : « Armoire du stock »
        ImGui::TextDisabled("%s du stock - %s", utf8_capitalize(details_["storage_kind"].str()).c_str(),
                            details_["id"].str().c_str());
      else
        ImGui::TextDisabled("%s - %s%s", details_["lot_type_name"].str().c_str(), details_["id"].str().c_str(),
                            details_["storage"].boolean() ? " - rangement du stock" : "");
      if (details_["path"].size() > 0) {
        std::string path;
        for (const Json &parent : details_["path"].items())
          path += (path.empty() ? "" : " › ") + parent["name"].str();
        ImGui::Text("Dans : %s", path.c_str());
      }
      ImGui::Text("Dernière vérif : %s par %s", display_datetime(details_["last_verif"], true).c_str(),
                  details_["last_verif_by"].str("-").c_str());
      // prochaine revision et prochaine desinfection du materiel du lot
      for (const auto &[kind, noun] : { std::pair< const char *, const char * >{ "revision", "révision" },
                                        std::pair< const char *, const char * >{ "disinfection", "désinfection" } }) {
        const std::string key = kind;
        if (details_["next_" + key].is_null())
          continue;
        const int  late = details_[key + "_late_count"].integer();
        const bool warn = late > 0 || details_[key + "_soon_count"].integer() > 0;
        const std::string text = "Prochaine " + std::string(noun) + " : " + display_date(details_["next_" + key])
                               + (late > 0 ? " · " + nb(late, noun) + " en retard" : "");
        if (warn)
          ImGui::TextColored(colors::orange, "⚠ %s", text.c_str());
        else
          ImGui::TextUnformatted(text.c_str());
      }
      // revision et desinfection du lot lui-meme (cellule du VPS...) : reglees dans l'onglet Entretien
      for (const char *key : { "lot_revision", "lot_disinfection" }) {
        const Json &own = details_[key];
        if (!own.is_object())
          continue;
        const auto        due  = Date::parse(own["due"].str());
        const bool        late = own["late"].boolean();
        const bool        warn = late || (due && *due <= Date::today().plus_days(30));
        const std::string text = own["label"].str() + " du lot : "
                               + (due ? display_date(own["due"]) : std::string("pas prévue")) + (late ? " (en retard)" : "");
        ImGui::PushStyleColor(ImGuiCol_Text, warn ? (late ? colors::red : colors::orange)
                                                  : ImGui::GetStyleColorVec4(ImGuiCol_Text));
        ImGui::TextWrapped("%s%s", warn ? "⚠ " : "", text.c_str());
        ImGui::PopStyleColor();
      }
      const LotStatus status = lot_status(details_);
      // QR code de scelle scanne : resultat du controle
      if (!seal_check_.empty()) {
        if (seal_check_ == "valid")
          status_banner("✔ SCELLÉ INTACT : pas de vérif nécessaire", colors::green, 1.25f, StateKind::Ok);
        else if (seal_check_ == "wrong")
          status_banner("✘ ÉTIQUETTE D'UN ANCIEN SCELLÉ", colors::red);
        else
          status_banner("✘ SCELLÉ BRISÉ : vérif nécessaire", colors::red);
      }
      if (lot_is_group(details_)) {
        ImVec4            color;
        const std::string banner = group_banner(details_, color);
        status_banner(banner, color, 1.25f, state_kind_of(color));
      } else {
        status_banner(lot_status_banner(details_), lot_status_color(status), 1.25f, lot_state_kind(status));
      }
      draw_reports();
      if (details_["is_sealed"].boolean()) {
        ImGui::TextWrapped("Scellé %s par %s. Tant que le scellé est intact, le lot n'a pas besoin de vérif.",
                           display_on(details_["sealed"], true).c_str(), details_["sealed_by"].str("-").c_str());
      } else if (!details_["unsealed"].is_null()) {
        ImGui::TextDisabled("Dernier scellé brisé %s par %s", display_on(details_["unsealed"], true).c_str(),
                            details_["unsealed_by"].str("-").c_str());
      }
      // vérif en cours ailleurs (web) : plus de reassort, la vérif s'en charge
      const std::string who = app.verif_elsewhere(details_);
      if (!who.empty())
        ImGui::TextColored(colors::blue, "▶ Vérif en cours (%s)%s", who.c_str(),
                           restock_total() > 0 ? " : le matériel noté sera remis pendant cette vérif." : ".");
      draw_restock_notes(app, who.empty());
      const std::size_t sub_lots = details_["descendants"].size();
      const std::string with     = sub_lots == 1 ? " avec son sous-lot"
                                 : sub_lots > 1 ? " avec ses " + nb(sub_lots, "sous-lot") : "";
      if (!details_["active"].boolean(true)) {
        ImGui::TextColored(colors::orange, "Lot archivé : il n'apparaît plus dans les listes et ne se vérifie plus "
                                           "(onglet Modifier le lot pour le désarchiver).");
      } else if (details_["is_sealed"].boolean()) {
        // scelle intact : on ne le verifie jamais (Hippolyte, 2026-12-04)
        ImGui::TextWrapped("Scellé : on ne le vérifie pas tant que le scellé est intact. Pour l'utiliser, ouvrez-le et "
                           "scannez l'étiquette d'ouverture rangée à l'intérieur.");
      } else if (restock_total() > 0 && who.empty() && !details_["storage"].boolean()) {
        // reassort note en poste : « Lancer une vérif » coupe en deux, « Faire le réassort » a cote
        const float half = (ImGui::GetContentRegionAvail().x - ImGui::GetStyle().ItemSpacing.x) * 0.5f;
        if (primary_button(("Lancer une vérif" + with).c_str(), ImVec2(half, 0)))
          app.start_verif(details_["id"].str(), "", app.lot_label_scanned(details_["id"].str()));
        ImGui::SameLine();
        if (warning_button("Faire le réassort", ImVec2(-1, 0)))
          app.start_restock(details_["id"].str());
        ImGui::SetItemTooltip("Scannez chaque item que vous remettez dans le lot : ceux notés comme utilisés en sont "
                              "retirés.");
      } else if (primary_button(("Lancer une vérif" + with).c_str(), ImVec2(-1, 0)))
        app.start_verif(details_["id"].str(), "", app.lot_label_scanned(details_["id"].str()));
      if (report_button("⚠ Signaler un problème sur ce lot", ImVec2(-1, 0)))
        app.report_problem({ details_["id"].str(), details_["name"].str(), "", "", details_["name"].str() });
      // gestion et admins : « Vérif nécessaire » (rouge jusqu'a une vérif complete, seule a pouvoir la retirer, meme
      // pour un admin)
      // pour un admin). Un lot scelle n'est demande que depuis sa propre fiche (jamais par un lot parent) : remarque.
      if (app.privileged() && details_["active"].boolean(true) && !details_["storage"].boolean()
          && !details_["verif_required"].boolean()) {
        const bool sealed = details_["is_sealed"].boolean();
        if (button(sealed ? "Vérif nécessaire (lot scellé, il passe en rouge)" : "Vérif nécessaire (le lot passe en rouge)",
                   ImVec2(-1, 0)))
          app.mark_lot_required(details_["id"].str(), details_["name"].str(), true);
        if (sealed)
          ImGui::SetItemTooltip("Ce lot est scellé%s : il passe en rouge, avec son contenu, jusqu'à sa prochaine vérif "
                                "complète. La demande sur un lot parent laisse les scellés de côté.",
                                details_["seal_number"].str().empty()
                                    ? ""
                                    : (" (n°" + details_["seal_number"].str() + ")").c_str());
        else
          ImGui::SetItemTooltip("Les sous-lots scellés ne sont pas concernés : leur demande se fait sur leur fiche.");
      }
      // vérif recommandee pour les suivants (pas pour un lot scelle : etiquette d'ouverture) : plus pour les
      // secouristes, qui notent le reassort ; gestion et admins si le reglage du serveur est coche
      if (app.privileged() && app.used_button_managers && !details_["is_sealed"].boolean()
          && !details_["storage"].boolean()) {
        if (!confirm_used_) {
          if (button("Marquer ce lot comme utilisé (demander une vérif)", ImVec2(-1, 0)))
            confirm_used_ = true;
        } else {
          ImGui::TextWrapped("Les suivants verront « vérif recommandée » jusqu'à la prochaine vérif complète.");
          if (warning_button("Confirmer : lot utilisé", ImVec2(ImGui::GetContentRegionAvail().x * 0.5f, 0))) {
            app.mark_lot_used(details_["id"].str(), details_["name"].str());
            confirm_used_ = false;
          }
          ImGui::SameLine();
          if (button("Annuler", ImVec2(-1, 0)))
            confirm_used_ = false;
        }
      }
      // gestion et admins : fiche complete, l'etat et le contenu dans le premier onglet, puis les onglets de gestion
      // (scelle, etiquettes, repartition, modifier). Les autres gardent la fiche simple d'avant.
      const bool sheet = app.privileged();
      if (sheet) {
        if (button("Journal du lot", ImVec2(-1, 0)))
          app.show_journal(details_["id"].str());
        if (!ImGui::BeginTabBar("lot_sheet_tabs"))
          return;
        // etat et contenu de la gestion : attendu par emplacement, items ranges (ex-fiche de la Gestion des lots)
        if (tab_item("État et contenu")) {
          ImGui::BeginChild("lot_content_tab");
          draw_global(app);
          panel_->draw_state(app, details_["id"].str());
          ImGui::EndChild();
          ImGui::EndTabItem();
        }
        panel_->draw_sheet_tabs(app, details_["id"].str());
        if (tab_item("Entretien")) {
          ImGui::BeginChild("lot_maintenance_tab");
          draw_maintenance(app);
          ImGui::EndChild();
          ImGui::EndTabItem();
        }
        ImGui::EndTabBar();
        return;
      }
      if (button("Fermer", ImVec2(-1, 0)))
        leave_lot(app, [this] { selected_.clear(); });
      draw_global(app);

      ImGui::SeparatorText("Contenu attendu");
      if (ImGui::BeginTable("req", 3, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH)) {
        ImGui::TableSetupColumn("Type", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("Quantité", ImGuiTableColumnFlags_WidthFixed, 110.0f);
        ImGui::TableSetupColumn("Périmés", ImGuiTableColumnFlags_WidthFixed, 70.0f);
        ImGui::TableHeadersRow();
        // types incomplets en haut, puis ceux qui ont des perimes, puis 0/0, puis les complets (ordre de la definition a
        // egalite)
        std::vector< const Json * > requirements;
        for (const Json &row : details_["requirements"].items())
          requirements.push_back(&row);
        const auto requirement_rank = [](const Json &row) {
          const int present = row["present"].integer(), required = row["required"].integer();
          if (row["optional"].boolean()) // facultatif : jamais a traiter, au-dessus des complets s'il n'est pas tout vu
            return row["expired"].integer() > 0 ? 1 : present < row["expected"].integer() ? 2 : 3;
          return present < required ? 0 : row["expired"].integer() > 0 ? 1 : (present <= 0 && required <= 0) ? 2 : 3;
        };
        // emplacements (pochettes) dans l'ordre du type de lot, « sans emplacement » en dernier : un titre chacun
        std::vector< std::string > places;
        for (const Json *requirement : requirements)
          if (std::find(places.begin(), places.end(), (*requirement)["location"].str()) == places.end())
            places.push_back((*requirement)["location"].str());
        std::stable_partition(places.begin(), places.end(), [](const std::string &place) { return !place.empty(); });
        const bool grouped = !places.empty() && !places.front().empty();
        if (!grouped)
          places = { "" };
        std::stable_sort(requirements.begin(), requirements.end(), [&](const Json *a, const Json *b) {
          return requirement_rank(*a) < requirement_rank(*b);
        });
        // emplacements a traiter en haut (rang de leur type le plus a traiter), l'ordre de la TECH a egalite
        const auto place_rank = [&](const std::string &place) {
          for (const Json *requirement : requirements) // deja tries : le premier de l'emplacement donne son rang
            if ((*requirement)["location"].str() == place)
              return requirement_rank(*requirement);
          return 3;
        };
        std::stable_sort(places.begin(), places.end(),
                         [&](const std::string &a, const std::string &b) { return place_rank(a) < place_rank(b); });
        for (const std::string &place : places) {
          if (grouped) {
            int present = 0, required = 0;
            for (const Json *requirement : requirements)
              if ((*requirement)["location"].str() == place) {
                // type a unites (200 mL) : compte pour une ligne, faite ou non ; sans unite (4 bandes) : en items
                const bool units = unit_row(*requirement) && !(*requirement)["unit"].str().empty();
                const int  need  = units ? 1 : (*requirement)["required"].integer();
                const int  have  = units ? ((*requirement)["present"].integer() >= (*requirement)["required"].integer())
                                         : (*requirement)["present"].integer();
                present += std::min(have, need);
                required += need;
              }
            ImGui::TableNextRow();
            row_color(present < required ? colors::orange : colors::green, 0.15f);
            ImGui::TableNextColumn();
            ImGui::TextUnformatted(place.empty() ? "Sans emplacement" : place.c_str());
            ImGui::TableNextColumn();
            ImGui::Text("%d / %d", present, required);
            ImGui::TableNextColumn();
          }
          for (const Json *requirement : requirements) {
            const Json &row = *requirement;
            if (grouped && row["location"].str() != place)
              continue;
            ImGui::TableNextRow();
            ImGui::TableNextColumn();
            if (grouped)
              ImGui::Indent(12.0f);
            ImGui::TextUnformatted(requirement_name(row).c_str());
            if (grouped)
              ImGui::Unindent(12.0f);
            ImGui::TableNextColumn();
            requirement_bar(row, row["present"].integer(), ImVec2(-1, 0));
            ImGui::TableNextColumn();
            const int expired = row["expired"].integer();
            if (expired > 0)
              ImGui::TextColored(colors::red, "%d", expired);
            else
              ImGui::TextUnformatted("-");
          }
        }
        ImGui::EndTable();
      }

      ImGui::SeparatorText("Items");
      const Date soon = app.today().plus_days(app.settings.expiring_soon_days);
      if (ImGui::BeginTable("items", 3, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY)) {
        ImGui::TableSetupColumn("Produit", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("Péremption", ImGuiTableColumnFlags_WidthFixed, 110.0f);
        ImGui::TableSetupColumn("iid", ImGuiTableColumnFlags_WidthFixed, 220.0f);
        ImGui::TableHeadersRow();
        ProblemTarget report;
        // items a traiter en haut : a remplacer (perime, desactive, inutilisable), disparus, signales ou revision en
        // retard, bientot perimes, puis le reste
        struct ItemRow {
            const Json *item;
            bool        missing;
            int         rank;
        };
        std::vector< ItemRow > rows;
        for (const Json &item : details_["items"].items()) {
          const auto date = Date::parse(item["peremption"].str());
          const int  rank = item["expired"].boolean()                                     ? 0
                          : item["reported"].boolean() || item["revision_late"].boolean() ? 2
                          : date && *date <= soon                                         ? 3
                                                                                          : 4;
          rows.push_back({ &item, false, rank });
        }
        for (const Json &item : details_["missing_items"].items())
          rows.push_back({ &item, true, 1 });
        std::stable_sort(rows.begin(), rows.end(), [](const ItemRow &a, const ItemRow &b) { return a.rank < b.rank; });
        for (const ItemRow &entry : rows) {
          const Json &item = *entry.item;
          if (entry.missing) {
            ImGui::TableNextRow();
            row_color(colors::grey, 0.3f);
            ImGui::TableNextColumn();
            ImGui::Text("%s (disparu)", item["type_name"].str().c_str());
            ImGui::TableNextColumn();
            ImGui::TextUnformatted(display_date(item["peremption"]).c_str());
            ImGui::TableNextColumn();
            ImGui::TextDisabled("%s", item["iid"].str().c_str());
            continue;
          }
          const auto date = Date::parse(item["peremption"].str());
          ImGui::TableNextRow();
          if (item["expired"].boolean())
            row_color(colors::red, 0.4f);
          else if (date && *date <= soon)
            row_color(colors::orange, 0.3f);
          ImGui::TableNextColumn();
          ImGui::PushID(item["iid"].str().c_str());
          if (report_mark("##report"))
            report = { details_["id"].str(), details_["name"].str(), item["iid"].str(), "",
                       item["type_name"].str() + " (" + item["iid"].str() + ")" };
          ImGui::PopID();
          ImGui::SameLine();
          pile_mark(app, app.pile().iids.count(item["iid"].str()) ? 1 : 0);
          ImGui::TextUnformatted(item["type_name"].str().c_str());
          if (item["disabled"].boolean()) {
            ImGui::SameLine();
            ImGui::TextColored(colors::red, "(désactivé)");
          } else if (item["unusable"].boolean()) {
            ImGui::SameLine();
            ImGui::TextColored(colors::red, "(signalé inutilisable)");
          } else if (item["revision_late"].boolean() || item["disinfection_late"].boolean()) {
            ImGui::SameLine();
            ImGui::TextColored(item["expired"].boolean() ? colors::red : colors::orange,
                               item["revision_late"].boolean() ? "(révision en retard)" : "(désinfection en retard)");
          } else if (item["reported"].boolean()) {
            ImGui::SameLine();
            ImGui::TextColored(colors::orange, "(problème signalé)");
          }
          if (item["missed_verifs"].integer() > 0) {
            ImGui::SameLine();
            ImGui::TextDisabled("(non vu à la dernière vérif)");
          }
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(date ? date->display().c_str() : "-");
          ImGui::TableNextColumn();
          ImGui::TextDisabled("%s", item["iid"].str().c_str());
        }
        ImGui::EndTable();
        if (!report.label.empty())
          app.report_problem(report);
      }
    }

    // Onglet Entretien (gestion, admins) : revision et desinfection periodiques du lot lui-meme (cellule du VPS,
    // caisson...), chacune avec sa periodicite, faite maintenant ou date saisie a la main. Le materiel du lot garde
    // l'entretien de son type d'item (Items › Types d'items).
    void draw_maintenance(App &app) {
      const std::string id = details_["id"].str();
      ImGui::TextWrapped("Entretien du lot lui-même (cellule du VPS, caisson...), pas de son matériel : celui-ci suit "
                         "la révision et la désinfection de son type d'item. Les échéances arrivent dans « À venir » et "
                         "les tâches de la Gestion de la TECH ; en retard, le lot reste utilisable.");
      const Date today = app.today();
      for (const char *kind : { "revision", "disinfection" }) {
        const bool        revision = std::string(kind) == "revision";
        const std::string label    = revision ? "Révision" : "Désinfection";
        const std::string noun     = revision ? "révision" : "désinfection";
        const Json       &own      = details_[revision ? "lot_revision" : "lot_disinfection"];
        ImGui::PushID(kind);
        ImGui::Spacing();
        ImGui::SeparatorText((label + " du lot").c_str());
        if (!revision && details_["children"].size() > 0)
          ImGui::TextDisabled("La désinfection de ce lot vaut aussi pour ses sous-lots qui en ont une.");
        if (own.is_object()) {
          const auto due  = Date::parse(own["due"].str());
          const bool late = own["late"].boolean();
          ImGui::TextUnformatted("Prochaine :");
          ImGui::SameLine();
          if (!due)
            ImGui::TextDisabled("pas prévue");
          else if (late)
            ImGui::TextColored(colors::red, "%s (en retard)", display_date(own["due"]).c_str());
          else if (*due <= today.plus_days(30))
            ImGui::TextColored(colors::orange, "%s", display_date(own["due"]).c_str());
          else
            ImGui::TextUnformatted(display_date(own["due"]).c_str());
          if (own["cycle_month"].integer() > 0 && own["months"].integer() > 1 && !late) {
            ImGui::SameLine();
            ImGui::TextDisabled("· mois %d sur %d du cycle", static_cast< int >(own["cycle_month"].integer()),
                                static_cast< int >(own["months"].integer()));
          }
          if (own["done_at"].is_null())
            ImGui::TextDisabled("Aucune %s enregistrée.", noun.c_str());
          else
            ImGui::Text("Dernière : %s%s", display_date(Json(own["done_at"].str().substr(0, 10))).c_str(),
                        own["done_by"].str().empty() ? "" : (" par " + own["done_by"].str()).c_str());
          ImGui::AlignTextToFramePadding();
          ImGui::TextUnformatted("Tous les");
          ImGui::SameLine();
          int months = static_cast< int >(own["months"].integer(1));
          ImGui::SetNextItemWidth(ImGui::GetFontSize() * 4.0f);
          ImGui::InputInt("mois##months", &months, 0);
          if (ImGui::IsItemDeactivatedAfterEdit() && months >= 1 && months <= 120 && months != own["months"].integer())
            app.set_lot_maintenance_months(id, kind, months);
          if (primary_button(own["verb"].str(revision ? "Réviser" : "Désinfecter").c_str()))
            app.open_lot_maintenance(own);
          ImGui::SameLine();
          if (button(("Saisir la date de " + noun + "...").c_str()))
            app.open_lot_maintenance_date(own);
          ImGui::SameLine();
          bool &confirm = confirm_stop_[revision ? 0 : 1];
          if (!confirm) {
            if (button(("Plus de " + noun).c_str()))
              confirm = true;
          } else {
            if (warning_button(("Confirmer : plus de " + noun).c_str())) {
              app.set_lot_maintenance_months(id, kind, 0);
              confirm = false;
            }
            ImGui::SameLine();
            if (button("Annuler"))
              confirm = false;
          }
        } else {
          ImGui::TextDisabled("Pas de %s pour ce lot.", noun.c_str());
          int &months = new_months_[revision ? 0 : 1];
          ImGui::AlignTextToFramePadding();
          ImGui::TextUnformatted("Tous les");
          ImGui::SameLine();
          ImGui::SetNextItemWidth(ImGui::GetFontSize() * 4.0f);
          ImGui::InputInt("mois##new_months", &months, 0);
          months = std::clamp(months, 1, 120);
          ImGui::SameLine();
          if (button(("Activer la " + noun).c_str()))
            app.set_lot_maintenance_months(id, kind, months);
          ImGui::TextDisabled("Première échéance : dans %d mois (date modifiable ensuite).", months);
        }
        ImGui::PopID();
      }
    }

    // Nouveau lot, ordre des lots, lots archives (gestion, admins) : a la place de la liste, retour par Echap
    void draw_mode(App &app) {
      if (button("← Retour aux lots") || (escape_pressed() && !ImGui::GetIO().WantTextInput)) {
        mode_ = Mode::List;
        return;
      }
      ImGui::BeginChild("lot_mode", ImVec2(0, 0), ImGuiChildFlags_Borders);
      if (mode_ == Mode::New) {
        if (const std::string created = panel_->draw_new_lot(app); !created.empty()) {
          mode_ = Mode::List;
          select(app, created);
        }
      } else if (mode_ == Mode::Order) {
        panel_->draw_lot_order(app);
      } else if (mode_ == Mode::Archived) {
        ImGui::TextWrapped("Lots archivés : ils n'apparaissent plus dans les listes. Choisissez-en un pour voir sa "
                           "fiche (onglet Modifier le lot pour le désarchiver).");
        if (const std::string chosen = panel_->draw_archived(app); !chosen.empty())
          leave_lot(app, [this, &app, chosen] {
            mode_ = Mode::List;
            wide_ = true;
            select(app, chosen);
          });
      }
      ImGui::EndChild();
    }

    // Lot global (depuis n'importe lequel de ses lots) : etat de l'ensemble et de chaque lot
    // Signalements en cours du lot et de ses sous-lots (sur le lot, un type d'item ou un item qu'il contient) :
    // toujours visibles sur la fiche, les inutilisables en haut
    void draw_reports() {
      struct Entry {
        const Json *report;
        std::string where;
      };
      std::vector< Entry > entries;
      std::vector< int > seen;
      const auto add = [&](const Json &report, const std::string &where) {
        const int id = report["id"].integer();
        if (std::find(seen.begin(), seen.end(), id) != seen.end())
          return;
        seen.push_back(id);
        entries.push_back({ &report, where });
      };
      std::vector< const Json * > lots = { &details_ };
      for (const Json &sub : details_["descendants"].items())
        lots.push_back(&sub);
      for (const Json *sub : lots) {
        const bool        self = sub == &details_;
        const std::string name = (*sub)["name"].str();
        for (const Json &report : (*sub)["reports"].items()) {
          const std::string type = report["type_name"].str();
          add(report, !type.empty() ? type + " (" + name + ")" : self ? "" : name);
        }
        for (const Json &item : (*sub)["items"].items())
          for (const Json &report : item["reports"].items())
            add(report, item["type_name"].str() + " " + item["iid"].str() + (self ? "" : " (" + name + ")"));
      }
      if (entries.empty())
        return;
      std::stable_sort(entries.begin(), entries.end(), [](const Entry &a, const Entry &b) {
        return !(*a.report)["usable"].boolean() && (*b.report)["usable"].boolean();
      });
      ImGui::SeparatorText(entries.size() > 1 ? "Signalements en cours" : "Signalement en cours");
      for (const Entry &entry : entries) {
        const Json &report = *entry.report;
        const bool  usable = report["usable"].boolean();
        ImGui::TextColored(usable ? colors::green : colors::red, "%s",
                           usable ? "✔ Problème connu, utilisable" : "✘ Non utilisable : signalé");
        if (!entry.where.empty())
          ImGui::TextWrapped("Concerne : %s", entry.where.c_str());
        ImGui::TextDisabled("%s - signalé par %s %s", report["status_label"].str().c_str(), report["by"].str().c_str(),
                            display_on(report["created"], true).c_str());
        if (report["comment"].str().empty())
          ImGui::TextDisabled("Sans commentaire.");
        else
          ImGui::TextWrapped("« %s »", report["comment"].str().c_str());
        draw_report_replies(report);
        ImGui::Spacing();
      }
      ImGui::Separator();
    }

    void draw_global(App &app) {
      const Json &global = details_["global"];
      if (global.is_null())
        return;
      ImGui::SeparatorText(("Lot global : " + global["name"].str()).c_str());
      status_banner(global["label"].str(), kind_color(global["kind"].str()), 1.0f, state_kind(global["kind"].str()));
      ImGui::TextWrapped("Vérif la plus ancienne : %s", global["never_verified"].boolean()
                                                          ? "jamais (un lot n'a jamais été vérifié)"
                                                          : display_datetime(global["last_verif"], true).c_str());
      std::string open_id;
      if (ImGui::BeginTable("global", 2, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH)) {
        ImGui::TableSetupColumn("Lot", ImGuiTableColumnFlags_WidthStretch, 1.2f);
        ImGui::TableSetupColumn("État", ImGuiTableColumnFlags_WidthStretch, 1.0f);
        const Json shown = without_hidden(global["lots"]); // lot cache dans la hierarchie : hors de l'arbre
        for (const Json &row : shown.items()) {
          const std::string id      = row["id"].str();
          const bool        counted = row["counted"].boolean();
          const Json       &state   = row["effective"];
          ImGui::TableNextRow();
          if (id == details_["id"].str())
            row_color(colors::grey, 0.25f);
          ImGui::TableNextColumn();
          ImGui::Indent(row["depth"].integer() * 16.0f + 1.0f);
          const std::string label = (row["depth"].integer() > 0 ? "└ " : "") + row["name"].str() + "##g" + id;
          if (ImGui::Selectable(label.c_str(), false, ImGuiSelectableFlags_SpanAllColumns))
            open_id = id;
          ImGui::Unindent(row["depth"].integer() * 16.0f + 1.0f);
          ImGui::TableNextColumn();
          if (counted) {
            state_badge(state_kind(state["kind"].str()));
            ImGui::SameLine(0.0f, ImGui::GetStyle().ItemInnerSpacing.x);
            ImGui::TextColored(kind_color(state["kind"].str()), "%s", state_text(state["label"].str()).c_str());
            ImGui::TextDisabled("vérif : %s", display_datetime(row["last_verif"]).c_str());
          } else {
            ImGui::TextDisabled("regroupement");
          }
        }
        ImGui::EndTable();
      }
      if (!open_id.empty() && open_id != details_["id"].str())
        select(app, open_id);
    }

    std::string filter_;
    bool        only_problems_ = false;
    bool        show_storage_  = false;
    int         seen_privileged_ = -1;
    std::string selected_;
    PileLink    pile_;       // pile de scans : filtre « Pile », reperes, lot du dernier item
    std::string scroll_lot_; // lot a amener au milieu de la liste (dernier scan)
    int         seen_lots_version_ = -1;
    bool        confirm_used_      = false; // « Marquer ce lot comme utilisé » : confirmation affichee
    bool        confirm_stop_[2]   = { false, false }; // onglet Entretien : « Plus de révision / désinfection »
    int         new_months_[2]     = { 12, 3 };        // onglet Entretien : periodicite proposee a l'activation
    bool        noting_            = false; // « Noter le réassort » : recherche d'un item ouverte
    std::string note_filter_;
    std::vector< std::pair< std::string, std::string > > note_pinned_; // notes a l'ouverture (type, nom)
    Json        note_types_; // types proposes a « Noter le réassort » (ordre du serveur), null tant que pas recus
    Json        details_;
    std::string seal_check_; // resultat du QR de scelle scanne ("valid", "wrong", "unsealed")
    enum class Mode { List, New, Order, Archived };
    Mode                        mode_   = Mode::List; // gestion : nouveau lot, ordre ou archives a la place de la liste
    bool                        wide_   = false;      // fiche sur toute la fenetre
    std::unique_ptr< LotPanel > panel_  = make_lot_panel(); // onglets de gestion de la fiche (ex-Gestion des lots)
};

} // namespace

std::unique_ptr< AppWindow > make_lots_window() {
  return std::make_unique< LotsWindow >();
}

} // namespace qrprotec
