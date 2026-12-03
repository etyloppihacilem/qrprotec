/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          print_counts_window.cpp
        -\-    _|__
         |\___/  . \        Created on 12 Nov. 2026 at 17:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "../../core/paths.hpp"
#include "../../core/plural.hpp"
#include "../../core/template_io.hpp"
#include "../unsaved.hpp"
#include "../widgets.hpp"
#include "imgui_stdlib.h"
#include "windows.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace qrprotec {

namespace {

const char *const kMonths[12] = { "Janvier", "Février", "Mars",      "Avril",   "Mai",      "Juin",
                                  "Juillet", "Août",    "Septembre", "Octobre", "Novembre", "Décembre" };

std::string mm(double value) {
  char text[32];
  std::snprintf(text, sizeof(text), "%g", std::round(value * 10.0) / 10.0);
  std::string result = text;
  for (char &c : result)
    if (c == '.')
      c = ',';
  return result;
}

// « 40 × 30 mm · direct » : en-tete de colonne (le libelle complet est dans l'infobulle)
std::string short_label(const Json &category) {
  return mm(category["width_mm"].num()) + " × " + mm(category["height_mm"].num()) + " mm · "
         + (category["support"].str() == "transfer" ? "transfert" : "direct");
}

std::string thousands(long long value) {
  std::string digits = std::to_string(value);
  for (int i = static_cast< int >(digits.size()) - 3; i > 0; i -= 3)
    digits.insert(static_cast< std::size_t >(i), " "); // espace fine insecable
  return digits;
}

void right_aligned(const std::string &text, bool disabled = false) {
  const float width = ImGui::CalcTextSize(text.c_str()).x;
  const float space = ImGui::GetContentRegionAvail().x - width;
  if (space > 0.0f)
    ImGui::SetCursorPosX(ImGui::GetCursorPosX() + space);
  if (disabled)
    ImGui::TextDisabled("%s", text.c_str());
  else
    ImGui::TextUnformatted(text.c_str());
}

// Impressions et consommables (Gestion, fronts seulement) :
// - Impressions : etiquettes envoyees a l'imprimante par tous les fronts, par mois calendaire et par categorie
//   d'etiquette (taille et support), total de l'annee ;
// - Consommables : stock estime des bobines et rubans (inventory/consumables.py), autonomie, couts, receptions et
//   inventaires, etiquettes perdues du rouleau (calibrage, ratees : pas des impressions, notees a la main) ;
// - References : bobines et rubans achetes (boites de X bobines de Y etiquettes, rouleaux de ruban de N metres).
// En haut, le rouleau en place sur cet ordinateur, choisi sans passer par l'avertissement de changement de rouleau.
class PrintCountsWindow final : public AppWindow {
  public:
    PrintCountsWindow() : AppWindow("print_counts", "Impressions et consommables", true, true) {}

    void on_open(App &app) override {
      scan_label_types();
      load(app, year_);
      load_consumables(app);
    }

    void reset_view(App &) override {
      year_ = 0;
      edit_ = Json();
      move_ = MoveForm{};
    }

    void draw(App &app) override {
      draw_loaded_roll(app);
      if (!ImGui::BeginTabBar("print_counts_tabs"))
        return;
      const bool to_stock = app.show_consumables;
      app.show_consumables = false;
      if (tab_item("Impressions")) {
        draw_counts(app);
        ImGui::EndTabItem();
      }
      if (tab_item("Consommables", to_stock ? ImGuiTabItemFlags_SetSelected : 0)) {
        draw_stock(app);
        ImGui::EndTabItem();
      }
      if (tab_item("Références")) {
        draw_refs(app);
        ImGui::EndTabItem();
      }
      ImGui::EndTabBar();
    }

  private:
    // Rouleau en place : choisi ici (gestion et admin) sans avertissement ; la file ne se met en pause que pour un
    // modele d'un autre type
    void draw_loaded_roll(App &app) {
      const std::string loaded = app.settings.print.loaded_label_type;
      ImGui::AlignTextToFramePadding();
      ImGui::TextUnformatted("Rouleau en place sur cet ordinateur :");
      ImGui::SameLine();
      ImGui::SetNextItemWidth(ImGui::GetFontSize() * 16.0f);
      if (ImGui::BeginCombo("##loaded_roll", loaded.empty() ? "aucun (format libre)" : loaded.c_str())) {
        for (const LabelType &type : label_types_) {
          if (ImGui::Selectable(type.name.c_str(), type.name == loaded))
            app.set_loaded_label_type(type.name);
          if (ImGui::IsItemHovered())
            ImGui::SetTooltip("%s", type.summary().c_str());
        }
        ImGui::EndCombo();
      }
      ImGui::SameLine();
      help_marker("Le rouleau réellement chargé dans l'imprimante. Changez-le ici quand vous remettez un rouleau "
                  "(par exemple les étiquettes consommables) : pas d'avertissement. Une impression d'un autre type "
                  "s'arrête et demande de changer de rouleau. Plus rapide : scannez à la douchette le QR du rouleau "
                  "(collé sur l'imprimante ou sur la boîte), à imprimer avec le bouton à côté.");
      if (kLocalPrinting) { // assistant de changement de rouleau : la ou l'on imprime (Linux)
        ImGui::SameLine();
        if (button("Changer de rouleau..."))
          app.open_roll_wizard();
      }
      ImGui::SameLine();
      if (button("Imprimer le QR d'un rouleau...")) {
        code_roll_  = loaded;
        code_on_    = loaded;
        ImGui::OpenPopup("Imprimer le QR d'un rouleau");
      }
      draw_roll_code_popup(app);
      ImGui::Separator();
    }

    // QR « rouleau en place » : scanne a la douchette, il declare ce rouleau charge (codes d'action du poste)
    void draw_roll_code_popup(App &app) {
      if (!ImGui::BeginPopupModal("Imprimer le QR d'un rouleau", nullptr, ImGuiWindowFlags_AlwaysAutoResize))
        return;
      const float width = ImGui::GetFontSize() * 26.0f;
      ImGui::PushTextWrapPos(ImGui::GetCursorPosX() + width);
      ImGui::TextUnformatted("Scanné à la douchette d'un poste, ce QR déclare le rouleau en place, sans "
                             "avertissement. Le téléphone l'ignore. Collez-le sur l'imprimante ou sur la boîte des "
                             "bobines.");
      ImGui::PopTextWrapPos();
      const auto type_combo = [this](const char *label, std::string &value) {
        ImGui::SetNextItemWidth(ImGui::GetFontSize() * 16.0f);
        if (ImGui::BeginCombo(label, value.empty() ? "choisir..." : value.c_str())) {
          for (const LabelType &type : label_types_) {
            if (ImGui::Selectable(type.name.c_str(), type.name == value))
              value = type.name;
            if (ImGui::IsItemHovered())
              ImGui::SetTooltip("%s", type.summary().c_str());
          }
          ImGui::EndCombo();
        }
      };
      type_combo("Rouleau du QR", code_roll_);
      type_combo("Imprimé sur le rouleau", code_on_);
      const LabelType *roll = find_type(code_roll_);
      const LabelType *on   = find_type(code_on_);
      if (on && on->name != app.settings.print.loaded_label_type)
        ImGui::TextColored(colors::orange, "Pas le rouleau en place : l'impression demandera de changer de rouleau.");
      if (!roll || !on)
        ImGui::BeginDisabled();
      if (primary_button("Imprimer") || enter_pressed()) {
        app.print_roll_code(*roll, *on);
        ImGui::CloseCurrentPopup();
      }
      if (!roll || !on)
        ImGui::EndDisabled();
      ImGui::SameLine();
      if (button("Annuler##roll_code") || escape_pressed())
        ImGui::CloseCurrentPopup();
      ImGui::EndPopup();
    }

    const LabelType *find_type(const std::string &name) const {
      for (const LabelType &type : label_types_)
        if (type.name == name)
          return &type;
      return nullptr;
    }

    void draw_counts(App &app) {
      const Json &years = data_["years"];
      const int   year  = data_["year"].integer();
      ImGui::SetNextItemWidth(ImGui::GetFontSize() * 6.0f);
      if (ImGui::BeginCombo("Année", year > 0 ? std::to_string(year).c_str() : "")) {
        for (const Json &entry : years.items()) {
          const int value = entry.integer();
          if (ImGui::Selectable(std::to_string(value).c_str(), value == year))
            load(app, value);
        }
        ImGui::EndCombo();
      }
      ImGui::SameLine();
      if (button(loading_ ? "Chargement..." : "Actualiser"))
        load(app, year_);
      ImGui::PushTextWrapPos(0.0f);
      ImGui::TextDisabled("Une étiquette compte quand elle est envoyée à l'imprimante (pas en cas d'erreur ni "
                          "d'annulation), depuis tous les ordinateurs. Survolez une colonne pour voir ses types "
                          "d'étiquettes.");
      ImGui::PopTextWrapPos();
      if (const int waiting = app.print_counter.pending(); waiting > 0)
        ImGui::TextColored(colors::orange, "%s sur cet ordinateur, pas encore envoyée%s au serveur.",
                           nb(waiting, "étiquette imprimée", "étiquettes imprimées").c_str(), waiting > 1 ? "s" : "");
      if (!error_.empty())
        ImGui::TextColored(colors::red, "%s", error_.c_str());
      ImGui::Spacing();

      const Json &categories = data_["categories"];
      const int   count      = static_cast< int >(categories.size());
      if (count == 0) {
        if (!loading_ && error_.empty())
          ImGui::TextDisabled("Aucune étiquette imprimée en %d.", year > 0 ? year : 0);
        return;
      }
      const bool  with_total    = count > 1;
      const int   current_month = data_["current_month"].integer(); // 0 : annee passee
      const Json &totals        = data_["months_total"];
      // moyenne par mois : mois finis depuis le premier mois compte (le compteur a demarre en cours d'annee) ; le
      // mois en cours seulement s'il est le seul
      int first_month = 0;
      while (first_month < 11 && totals[first_month].integer() == 0)
        ++first_month;
      int last_month = current_month > 0 ? current_month - 1 : 12; // dernier mois fini (1 a 12)
      if (last_month <= first_month)
        last_month = current_month > 0 ? current_month : 12;
      const int months_counted = std::max(1, last_month - first_month);

      if (!ImGui::BeginTable("print_counts", 1 + count + (with_total ? 1 : 0),
                             ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_BordersOuter
                               | ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingFixedFit))
        return;
      ImGui::TableSetupScrollFreeze(1, 1);
      ImGui::TableSetupColumn("Mois", ImGuiTableColumnFlags_WidthFixed, ImGui::GetFontSize() * 9.0f);
      for (const Json &category : categories.items())
        ImGui::TableSetupColumn(short_label(category).c_str(), ImGuiTableColumnFlags_WidthStretch);
      if (with_total)
        ImGui::TableSetupColumn("Total", ImGuiTableColumnFlags_WidthStretch);
      // en-tetes : libelle complet et types d'etiquettes des modeles au survol
      ImGui::TableNextRow(ImGuiTableRowFlags_Headers);
      for (int column = 0; column < ImGui::TableGetColumnCount(); ++column) {
        ImGui::TableSetColumnIndex(column);
        ImGui::TableHeader(ImGui::TableGetColumnName(column));
        if (column >= 1 && column <= count && ImGui::IsItemHovered()) {
          const Json &category = categories[column - 1];
          ImGui::BeginTooltip();
          ImGui::TextUnformatted(category["label"].str().c_str());
          const std::string names = type_names(category);
          if (!names.empty())
            ImGui::TextDisabled("Types d'étiquettes : %s", names.c_str());
          ImGui::EndTooltip();
        }
      }
      for (int month = 0; month < 12; ++month) {
        ImGui::TableNextRow();
        const bool future = current_month > 0 && month + 1 > current_month;
        if (month + 1 == current_month)
          row_color(colors::blue, 0.25f);
        ImGui::TableNextColumn();
        if (future)
          ImGui::TextDisabled("%s", kMonths[month]);
        else
          ImGui::TextUnformatted(month + 1 == current_month ? (std::string(kMonths[month]) + " (en cours)").c_str()
                                                             : kMonths[month]);
        for (int column = 0; column <= count; ++column) {
          if (column == count && !with_total)
            break;
          ImGui::TableNextColumn();
          if (future)
            continue;
          const int value = column < count ? categories[column]["months"][month].integer() : totals[month].integer();
          right_aligned(value > 0 ? thousands(value) : "–", value == 0);
        }
      }
      // total de l'annee
      ImGui::TableNextRow();
      row_color(colors::grey, 0.30f);
      ImGui::TableNextColumn();
      ImGui::TextUnformatted(("Total " + std::to_string(year)).c_str());
      for (const Json &category : categories.items()) {
        ImGui::TableNextColumn();
        right_aligned(thousands(category["total"].integer()));
      }
      if (with_total) {
        ImGui::TableNextColumn();
        right_aligned(thousands(data_["total"].integer()));
      }
      // etiquettes perdues (calibrage, ratees) : pas des impressions, mais sorties du rouleau
      if (data_["lost_total"].integer() > 0) {
        ImGui::TableNextRow();
        ImGui::TableNextColumn();
        ImGui::TextDisabled("Perdues en plus");
        if (ImGui::IsItemHovered())
          ImGui::SetTooltip("Étiquettes perdues notées à la main (calibrage, ratées, bourrage) : pas des "
                            "impressions, mais comptées dans le stock des consommables.");
        for (const Json &category : categories.items()) {
          ImGui::TableNextColumn();
          const int lost = category["lost"].integer();
          right_aligned(lost > 0 ? thousands(lost) : "–", true);
        }
        if (with_total) {
          ImGui::TableNextColumn();
          right_aligned(thousands(data_["lost_total"].integer()), true);
        }
      }
      ImGui::TableNextRow();
      ImGui::TableNextColumn();
      ImGui::TextDisabled("Moyenne par mois");
      if (ImGui::IsItemHovered())
      {
        if (months_counted > 1)
          ImGui::SetTooltip("Sur %d mois, de %s à %s (le mois en cours n'est pas fini).", months_counted,
                            kMonths[first_month], kMonths[last_month - 1]);
        else
          ImGui::SetTooltip("Sur 1 mois : %s.", kMonths[first_month]);
      }
      for (int column = 0; column <= count; ++column) {
        if (column == count && !with_total)
          break;
        ImGui::TableNextColumn();
        long long total = 0;
        for (int month = first_month; month < last_month; ++month)
          total += column < count ? categories[column]["months"][month].integer() : totals[month].integer();
        right_aligned(thousands(std::lround(static_cast< double >(total) / std::max(1, months_counted))), true);
      }
      ImGui::EndTable();
    }

    // -----------------------------------------------------------------------------------------------------------
    // Consommables : stock estime par categorie, receptions et inventaires

    struct MoveForm {
        int  ref       = 0;
        bool inventory = false;
        int  boxes     = 0;
        int  rolls     = 0;
        int  loose     = 0;
    };

    static ImVec4 level_color(const std::string &level) {
      return level == "bad" ? colors::red : level == "warn" ? colors::orange : level == "ok" ? colors::green : colors::grey;
    }

    static std::string euros(const Json &value) {
      if (value.is_null())
        return "–";
      char text[32];
      std::snprintf(text, sizeof(text), "%.2f €", value.num());
      std::string result = text;
      for (char &c : result)
        if (c == '.')
          c = ',';
      return result;
    }

    const Json *find_ref(int id) const {
      for (const Json &ref : consumables_["refs"].items())
        if (ref["id"].integer() == id)
          return &ref;
      return nullptr;
    }

    void draw_stock(App &app) {
      if (button(consumables_loading_ ? "Chargement..." : "Actualiser##stock"))
        load_consumables(app);
      ImGui::SameLine();
      ImGui::AlignTextToFramePadding();
      ImGui::TextUnformatted("Alerte « Commander » sous");
      ImGui::SameLine();
      ImGui::SetNextItemWidth(ImGui::GetFontSize() * 6.0f);
      ImGui::InputInt("##alert_days", &alert_days_);
      alert_days_ = std::clamp(alert_days_, 1, 365);
      ImGui::SameLine();
      ImGui::TextUnformatted("jours de stock");
      if (alert_days_ != consumables_["alert_days"].integer() && consumables_.contains("alert_days")) {
        ImGui::SameLine();
        if (primary_button("Enregistrer##alert")) {
          Json body;
          body["alert_days"] = alert_days_;
          send(app, "PATCH", "/api/consumables/", body, "Seuil d'alerte enregistré.");
        }
      }
      draw_item_label_pool(app);
      ImGui::PushTextWrapPos(0.0f);
      ImGui::TextDisabled("Stock estimé : dernier inventaire (ou première réception) + réceptions − étiquettes "
                          "imprimées depuis le lendemain − étiquettes perdues notées depuis. Le ruban s'use de la hauteur de chaque étiquette de "
                          "transfert + %g mm. Consommation : moyenne des %d derniers jours, sans les 8 premières "
                          "semaines du compteur (mise en place : on étiquette tout le matériel d'un coup). Pour les "
                          "étiquettes d'items, au moins une étiquette par item utilisé ou jeté (consommation "
                          "d'items des 6 derniers mois) : le rythme retenu est le plus haut des deux. Pendant la "
                          "mise en place, alerte seulement sous 2 bobines. Les étiquettes perdues comptent dans la "
                          "consommation, sauf les accidents ponctuels.",
                          consumables_["ribbon_gap_mm"].num(3.0), consumables_["rate_days"].integer(90));
      ImGui::PopTextWrapPos();
      if (!consumables_error_.empty())
        ImGui::TextColored(colors::red, "%s", consumables_error_.c_str());

      const Json &pools = consumables_["pools"];
      if (pools.size() == 0) {
        ImGui::Spacing();
        ImGui::TextDisabled("Aucune référence : ajoutez vos bobines et rubans dans l'onglet Références.");
      } else if (ImGui::BeginTable("consumable_pools", 5,
                                   ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_BordersOuter)) {
        const std::string year = std::to_string(data_["year"].integer());
        ImGui::TableSetupColumn("Catégorie", ImGuiTableColumnFlags_WidthStretch, 2.0f);
        ImGui::TableSetupColumn("Stock estimé", ImGuiTableColumnFlags_WidthStretch, 2.0f);
        ImGui::TableSetupColumn("Par mois", ImGuiTableColumnFlags_WidthStretch, 1.2f);
        ImGui::TableSetupColumn("Coût / mois", ImGuiTableColumnFlags_WidthStretch, 1.0f);
        ImGui::TableSetupColumn("Depuis janvier", ImGuiTableColumnFlags_WidthStretch, 1.4f);
        ImGui::TableHeadersRow();
        for (const Json &pool : pools.items()) {
          ImGui::TableNextRow();
          const std::string level = pool["level"].str();
          if (level != "ok")
            row_color(level_color(level), 0.30f);
          ImGui::TableNextColumn();
          ImGui::TextWrapped("%s", pool["label"].str().c_str());
          ImGui::PushStyleColor(ImGuiCol_Text, level == "ok" ? colors::green : ImGui::GetStyleColorVec4(ImGuiCol_Text));
          ImGui::PushTextWrapPos(0.0f);
          ImGui::TextUnformatted(pool["state"].str().c_str());
          ImGui::PopTextWrapPos();
          ImGui::PopStyleColor();
          ImGui::TableNextColumn();
          ImGui::TextWrapped("%s", pool["stock_text"].str().empty() ? "?" : pool["stock_text"].str().c_str());
          ImGui::TableNextColumn();
          ImGui::TextWrapped("%s", pool["monthly_text"].str().empty() ? "–" : pool["monthly_text"].str().c_str());
          if (!pool["rate_source"].str().empty() && ImGui::IsItemHovered())
            ImGui::SetTooltip("%s", rate_tooltip(pool).c_str());
          if (pool["item_labels"].boolean())
            ImGui::TextDisabled("étiquettes d'items");
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(euros(pool["monthly_cost"]).c_str());
          ImGui::TableNextColumn();
          ImGui::TextWrapped("%s", pool["year_used_text"].str().c_str());
          if (!pool["year_lost_text"].str().empty())
            ImGui::TextDisabled("dont %s perdu%s", pool["year_lost_text"].str().c_str(),
                                pool["kind"].str() == "ribbon" ? "s" : pool["year_lost"].integer() > 1 ? "es" : "e");
          if (!pool["year_cost"].is_null())
            ImGui::TextDisabled("%s", euros(pool["year_cost"]).c_str());
        }
        ImGui::EndTable();
      }

      ImGui::Spacing();
      ImGui::SeparatorText("Réception ou inventaire");
      draw_move_form(app);

      ImGui::Spacing();
      ImGui::SeparatorText("Étiquettes perdues");
      draw_losses(app);

      ImGui::Spacing();
      ImGui::SeparatorText("Derniers mouvements");
      const Json &moves = consumables_["moves"];
      if (moves.size() == 0) {
        ImGui::TextDisabled("Aucune réception ni aucun inventaire.");
        return;
      }
      if (!ImGui::BeginTable("consumable_moves", 5, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH))
        return;
      ImGui::TableSetupColumn("Date", ImGuiTableColumnFlags_WidthFixed, ImGui::GetFontSize() * 9.0f);
      ImGui::TableSetupColumn("Mouvement", ImGuiTableColumnFlags_WidthStretch, 2.0f);
      ImGui::TableSetupColumn("Quantité", ImGuiTableColumnFlags_WidthStretch, 2.0f);
      ImGui::TableSetupColumn("Par", ImGuiTableColumnFlags_WidthStretch, 1.0f);
      ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, ImGui::GetFontSize() * 5.0f);
      ImGui::TableHeadersRow();
      for (const Json &move : moves.items()) {
        ImGui::TableNextRow();
        ImGui::PushID(move["id"].integer());
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(display_datetime(move["created"]).c_str());
        ImGui::TableNextColumn();
        ImGui::TextWrapped("%s : %s", move["kind_label"].str().c_str(), move["ref_name"].str().c_str());
        ImGui::TableNextColumn();
        ImGui::TextWrapped("%s (%s)", move["what"].str().c_str(), move["units_text"].str().c_str());
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(move["by"].str().c_str());
        ImGui::TableNextColumn();
        if (confirm_button("Annuler", "Annuler ce mouvement ? Le stock estimé sera recalculé sans lui.",
                           "cancel_move"))
          send(app, "POST", "/api/consumables/moves/" + std::to_string(move["id"].integer()) + "/delete/",
               Json::object(), "Mouvement annulé.");
        ImGui::PopID();
      }
      ImGui::EndTable();
    }

    // Etiquettes perdues du rouleau (calibrage, ratees...) : saisie (fenetre commune avec le menu Impression) et
    // dernieres pertes notees, annulables
    void draw_losses(App &app) {
      if (button("Noter des étiquettes perdues..."))
        app.open_label_loss();
      ImGui::SameLine();
      help_marker("Étiquettes sorties du rouleau sans être imprimées (calibrage, étiquettes ratées, bourrage) : "
                  "l'imprimante ne les compte pas. Aussi dans le menu Impression.");
      const Json &losses = consumables_["losses"];
      if (losses.size() == 0) {
        ImGui::TextDisabled("Aucune étiquette perdue notée.");
        return;
      }
      if (!ImGui::BeginTable("label_losses", 5, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH))
        return;
      ImGui::TableSetupColumn("Date", ImGuiTableColumnFlags_WidthFixed, ImGui::GetFontSize() * 9.0f);
      ImGui::TableSetupColumn("Étiquettes", ImGuiTableColumnFlags_WidthStretch, 2.0f);
      ImGui::TableSetupColumn("Pourquoi", ImGuiTableColumnFlags_WidthStretch, 2.0f);
      ImGui::TableSetupColumn("Par", ImGuiTableColumnFlags_WidthStretch, 1.0f);
      ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, ImGui::GetFontSize() * 5.0f);
      ImGui::TableHeadersRow();
      for (const Json &loss : losses.items()) {
        ImGui::TableNextRow();
        ImGui::PushID(("loss" + std::to_string(loss["id"].integer())).c_str());
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(display_datetime(loss["created"]).c_str());
        ImGui::TableNextColumn();
        ImGui::TextWrapped("%s (%s)", loss["count_text"].str().c_str(), loss["pool_label"].str().c_str());
        ImGui::TableNextColumn();
        ImGui::TextWrapped("%s", loss["reason_label"].str().c_str());
        if (!loss["paced"].boolean() && ImGui::IsItemHovered())
          ImGui::SetTooltip("Ponctuel : baisse le stock, pas le rythme de consommation.");
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(loss["by"].str().c_str());
        ImGui::TableNextColumn();
        if (confirm_button("Annuler", "Annuler cette perte ? Le stock estimé sera recalculé sans elle.",
                           "cancel_loss"))
          send(app, "POST", "/api/consumables/losses/" + std::to_string(loss["id"].integer()) + "/delete/",
               Json::object(), "Perte annulée.");
        ImGui::PopID();
      }
      ImGui::EndTable();
    }

    // Categorie des etiquettes collees sur les items : son rythme ne descend jamais sous la consommation d'items
    // (une etiquette par item a remplacer). Vide : la categorie la plus imprimee.
    void draw_item_label_pool(App &app) {
      const std::string current = consumables_["item_label_pool"].str();
      std::string       shown   = "automatique (la plus imprimée)";
      for (const Json &pool : consumables_["pools"].items())
        if (pool["kind"].str() != "ribbon" && pool["key"].str() == current)
          shown = pool["label"].str();
      ImGui::AlignTextToFramePadding();
      ImGui::TextUnformatted("Étiquettes collées sur les items :");
      ImGui::SameLine();
      ImGui::SetNextItemWidth(ImGui::GetFontSize() * 18.0f);
      if (ImGui::BeginCombo("##item_label_pool", shown.c_str())) {
        std::string chosen = current;
        if (ImGui::Selectable("automatique (la plus imprimée)", current.empty()))
          chosen = "";
        for (const Json &pool : consumables_["pools"].items()) {
          if (pool["kind"].str() == "ribbon")
            continue;
          if (ImGui::Selectable(pool["label"].str().c_str(), pool["key"].str() == current))
            chosen = pool["key"].str();
        }
        ImGui::EndCombo();
        if (chosen != current) {
          Json body;
          body["item_label_pool"] = chosen;
          send(app, "PATCH", "/api/consumables/", body, "Catégorie des étiquettes d'items enregistrée.");
        }
      }
      if (ImGui::IsItemHovered())
        ImGui::SetTooltip("Le rythme de cette catégorie ne descend jamais sous la consommation d'items "
                          "(une étiquette par item à remplacer).");
    }

    static std::string rate_tooltip(const Json &pool) {
      std::string text = pool["rate_source"].str();
      if (!pool["measured_monthly"].is_null())
        text += "\nMesuré : " + std::to_string(pool["measured_monthly"].integer()) + " par mois";
      if (!pool["planned_monthly"].is_null())
        text += "\nD'après les items : " + std::to_string(pool["planned_monthly"].integer()) + " par mois";
      return text;
    }

    void draw_move_form(App &app) {
      const Json *ref = find_ref(move_.ref);
      ImGui::SetNextItemWidth(ImGui::GetFontSize() * 18.0f);
      if (ImGui::BeginCombo("Référence", ref ? (*ref)["name"].str().c_str() : "choisir...")) {
        for (const Json &row : consumables_["refs"].items()) {
          if (row["archived"].boolean())
            continue;
          if (ImGui::Selectable((row["name"].str() + "##" + std::to_string(row["id"].integer())).c_str(),
                                row["id"].integer() == move_.ref))
            move_.ref = row["id"].integer();
          if (ImGui::IsItemHovered())
            ImGui::SetTooltip("%s\n%s", row["pool_label"].str().c_str(), row["summary"].str().c_str());
        }
        ImGui::EndCombo();
      }
      ImGui::SameLine();
      if (ImGui::RadioButton("Réception", !move_.inventory))
        move_.inventory = false;
      ImGui::SameLine();
      if (ImGui::RadioButton("Inventaire", move_.inventory))
        move_.inventory = true;
      if (!ref)
        return;
      const bool  ribbon = (*ref)["kind"].str() == "ribbon";
      const float width  = ImGui::GetFontSize() * 7.0f;
      ImGui::SetNextItemWidth(width);
      ImGui::InputInt("boîtes", &move_.boxes);
      ImGui::SameLine();
      ImGui::SetNextItemWidth(width);
      ImGui::InputInt(ribbon ? "rouleaux" : "bobines", &move_.rolls);
      if (move_.inventory) {
        ImGui::SameLine();
        ImGui::SetNextItemWidth(width);
        ImGui::InputInt(ribbon ? "mètres en plus (rouleau entamé)" : "étiquettes en plus (bobine entamée)",
                        &move_.loose);
      }
      move_.boxes = std::max(0, move_.boxes);
      move_.rolls = std::max(0, move_.rolls);
      move_.loose = std::max(0, move_.loose);
      ImGui::PushTextWrapPos(0.0f);
      ImGui::TextDisabled("%s", (*ref)["summary"].str().c_str());
      if (move_.inventory)
        ImGui::TextDisabled("Inventaire : comptez tout ce qui reste de « %s » (toutes références de cette catégorie) "
                            "; le stock estimé repart de ce compte. Une bobine entamée : estimez à peu près.",
                            (*ref)["pool_label"].str().c_str());
      ImGui::PopTextWrapPos();
      const bool empty = move_.boxes == 0 && move_.rolls == 0 && move_.loose == 0;
      if (!move_.inventory && empty)
        ImGui::BeginDisabled();
      if (primary_button(move_.inventory ? "Enregistrer l'inventaire" : "Enregistrer la réception")) {
        Json body;
        body["ref"]   = move_.ref;
        body["kind"]  = move_.inventory ? "inventory" : "reception";
        body["boxes"] = move_.boxes;
        body["rolls"] = move_.rolls;
        body["loose"] = move_.inventory ? move_.loose : 0;
        send(app, "POST", "/api/consumables/moves/", body,
             move_.inventory ? "Inventaire enregistré." : "Réception enregistrée.");
        move_.boxes = move_.rolls = move_.loose = 0;
      }
      if (!move_.inventory && empty)
        ImGui::EndDisabled();
    }

    // -----------------------------------------------------------------------------------------------------------
    // References : bobines et rubans achetes

    void draw_refs(App &app) {
      ImGui::Checkbox("Voir les références archivées", &show_archived_);
      ImGui::SameLine();
      if (button("+ Nouvelle référence"))
        app.leave_form(unsaved_parts(app, false), [this] {
          edit_                 = Json::object();
          edit_["kind"]         = "labels";
          edit_["support"]      = "direct";
          edit_["per_box"]      = 1;
          ref_snapshot_pending_ = true;
          price_.clear();
        });
      const Json &refs = consumables_["refs"];
      if (ImGui::BeginTable("consumable_refs", 4, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH,
                            ImVec2(0, edit_.is_null() ? 0.0f : ImGui::GetContentRegionAvail().y * 0.4f))) {
        ImGui::TableSetupColumn("Référence", ImGuiTableColumnFlags_WidthStretch, 2.0f);
        ImGui::TableSetupColumn("Catégorie", ImGuiTableColumnFlags_WidthStretch, 2.0f);
        ImGui::TableSetupColumn("Conditionnement", ImGuiTableColumnFlags_WidthStretch, 3.0f);
        ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, ImGui::GetFontSize() * 5.0f);
        ImGui::TableHeadersRow();
        for (const Json &ref : refs.items()) {
          const bool archived = ref["archived"].boolean();
          if (archived && !show_archived_)
            continue;
          ImGui::TableNextRow();
          ImGui::PushID(ref["id"].integer());
          if (archived)
            ImGui::PushStyleColor(ImGuiCol_Text, ImGui::GetStyleColorVec4(ImGuiCol_TextDisabled));
          ImGui::TableNextColumn();
          ImGui::TextWrapped("%s%s", ref["name"].str().c_str(), archived ? " (archivée)" : "");
          if (!ref["supplier"].str().empty())
            ImGui::TextDisabled("%s", ref["supplier"].str().c_str());
          ImGui::TableNextColumn();
          ImGui::TextWrapped("%s", ref["pool_label"].str().c_str());
          ImGui::TableNextColumn();
          ImGui::TextWrapped("%s", ref["summary"].str().c_str());
          if (archived)
            ImGui::PopStyleColor();
          ImGui::TableNextColumn();
          if (small_button("Modifier"))
            app.leave_form(unsaved_parts(app, false), [this, ref] {
              edit_                 = ref;
              ref_snapshot_pending_ = true;
              price_ = ref["box_price"].is_null() ? std::string() : euros(ref["box_price"]);
              if (!price_.empty())
                price_ = price_.substr(0, price_.find(' '));
            });
          ImGui::PopID();
        }
        ImGui::EndTable();
      }
      if (refs.size() == 0)
        ImGui::TextDisabled("Aucune référence pour l'instant.");
      if (!edit_.is_null())
        draw_ref_form(app);
    }

    void draw_ref_form(App &app) {
      const bool creating = !edit_.contains("id");
      ImGui::SeparatorText(creating ? "Nouvelle référence" : "Modifier la référence");
      if (creating) {
        if (ImGui::RadioButton("Bobines d'étiquettes", edit_["kind"].str() == "labels"))
          edit_["kind"] = "labels";
        ImGui::SameLine();
        if (ImGui::RadioButton("Rubans de transfert", edit_["kind"].str() == "ribbon"))
          edit_["kind"] = "ribbon";
      }
      const bool  ribbon = edit_["kind"].str() == "ribbon";
      const float width  = ImGui::GetFontSize() * 7.0f;
      std::string name     = edit_["name"].str();
      std::string supplier = edit_["supplier"].str();
      ImGui::SetNextItemWidth(ImGui::GetFontSize() * 18.0f);
      if (input_limited("Nom", name, 80, ribbon ? "ex. Cire-résine 57 mm x 74 m" : "ex. Vélin 40 x 30"))
        edit_["name"] = name;
      ImGui::SetNextItemWidth(ImGui::GetFontSize() * 18.0f);
      if (input_limited("Fournisseur", supplier, 80))
        edit_["supplier"] = supplier;
      if (!ribbon) {
        // categorie : comme les types d'etiquettes des modeles (largeur = sens de la tete)
        if (!label_types_.empty()) {
          ImGui::SetNextItemWidth(ImGui::GetFontSize() * 18.0f);
          if (ImGui::BeginCombo("##from_type", "Reprendre un type d'étiquette...")) {
            for (const LabelType &type : label_types_)
              if (ImGui::Selectable(type.summary().c_str())) {
                edit_["width_mm"]  = type.width_mm;
                edit_["height_mm"] = type.height_mm;
                edit_["support"]   = label_support_id(type.support);
              }
            ImGui::EndCombo();
          }
        }
        float label_w = static_cast< float >(form_number(edit_, "width_mm", 40.0));
        float label_h = static_cast< float >(form_number(edit_, "height_mm", 30.0));
        ImGui::SetNextItemWidth(width);
        if (ImGui::InputFloat("largeur (mm)", &label_w, 0.0f, 0.0f, "%g"))
          edit_["width_mm"] = static_cast< double >(label_w);
        ImGui::SameLine();
        ImGui::SetNextItemWidth(width);
        if (ImGui::InputFloat("hauteur (mm)", &label_h, 0.0f, 0.0f, "%g"))
          edit_["height_mm"] = static_cast< double >(label_h);
        ImGui::SameLine();
        if (ImGui::RadioButton("thermique direct", edit_["support"].str() != "transfer"))
          edit_["support"] = "direct";
        ImGui::SameLine();
        if (ImGui::RadioButton("transfert thermique", edit_["support"].str() == "transfer"))
          edit_["support"] = "transfer";
        int per_roll = static_cast< int >(form_number(edit_, "per_roll", 1000.0));
        ImGui::SetNextItemWidth(width);
        if (ImGui::InputInt("étiquettes par bobine", &per_roll, 100))
          edit_["per_roll"] = std::max(1, per_roll);
      } else {
        // 74 m par defaut, envoye meme si on ne touche pas au champ (taper 74 par-dessus ne le modifie pas)
        float length = static_cast< float >(form_number(edit_, "length_m", 74.0));
        ImGui::SetNextItemWidth(width);
        if (ImGui::InputFloat("mètres par rouleau", &length, 0.0f, 0.0f, "%g"))
          edit_["length_m"] = static_cast< double >(length);
      }
      int per_box = static_cast< int >(form_number(edit_, "per_box", 1.0));
      ImGui::SetNextItemWidth(width);
      if (ImGui::InputInt(ribbon ? "rouleaux par boîte" : "bobines par boîte", &per_box))
        edit_["per_box"] = std::max(1, per_box);
      ImGui::SameLine();
      ImGui::SetNextItemWidth(width);
      input_limited("prix d'une boîte (€, facultatif)", price_, 12, "ex. 57,00");

      const Json body = ref_body();
      if (std::exchange(ref_snapshot_pending_, false))
        ref_saved_ = body; // reference telle qu'ouverte (valeurs par defaut des champs comprises)
      if (primary_button(creating ? "Ajouter la référence" : "Enregistrer")) {
        if (creating)
          send(app, "POST", "/api/consumables/refs/", body, "Référence ajoutée.", true);
        else
          send(app, "PATCH", "/api/consumables/refs/" + std::to_string(edit_["id"].integer()) + "/", body,
               "Référence enregistrée.", true);
      }
      ImGui::SameLine();
      if (!creating) {
        const bool archived = edit_["archived"].boolean();
        Json       change;
        change["archived"] = !archived;
        if (button(archived ? "Désarchiver" : "Archiver"))
          send(app, "PATCH", "/api/consumables/refs/" + std::to_string(edit_["id"].integer()) + "/", change,
               archived ? "Référence désarchivée." : "Référence archivée (plus proposée aux réceptions).", true);
        ImGui::SameLine();
      }
      if (button("Annuler##ref"))
        edit_ = Json();
    }

    // Reference du formulaire telle qu'envoyee (prix avec un point)
    Json ref_body() const {
      Json        body  = edit_;
      std::string price = price_;
      for (char &c : price)
        if (c == ',')
          c = '.';
      body["box_price"] = price;
      return body;
    }

    // Seuil d'alerte, saisie de stock (reception, inventaire), reference : ce qui n'est pas encore enregistre
    UnsavedChanges unsaved_changes(App &app) override { return unsaved_parts(app, true); }

    // stock : seuil d'alerte et saisie de stock aussi (sinon la reference seule, quand on en ouvre une autre)
    UnsavedChanges unsaved_parts(App &app, bool stock) {
      ChangeList              list;
      std::vector< SaveStep > steps;
      if (stock && consumables_.contains("alert_days") && alert_days_ != consumables_["alert_days"].integer()) {
        list.number("Alerte « Commander » sous (jours de stock)", consumables_["alert_days"].integer(), alert_days_);
        Json body;
        body["alert_days"] = alert_days_;
        steps.push_back([this, &app, body](SaveDone done) {
          send(app, "PATCH", "/api/consumables/", body, "Seuil d'alerte enregistré.", false, std::move(done));
        });
      }
      const Json *ref = find_ref(move_.ref);
      if (stock && ref && (move_.boxes > 0 || move_.rolls > 0 || (move_.inventory && move_.loose > 0))) {
        const bool  ribbon = (*ref)["kind"].str() == "ribbon";
        std::string line   = (move_.inventory ? "Inventaire de " : "Réception de ") + (*ref)["name"].str() + " : "
                         + nb(move_.boxes, "boîte") + ", "
                         + nb(move_.rolls, ribbon ? "rouleau" : "bobine", ribbon ? "rouleaux" : "bobines");
        if (move_.inventory && move_.loose > 0)
          line += ribbon ? ", " + std::to_string(move_.loose) + " m en plus" : ", " + nb(move_.loose, "étiquette") + " en plus";
        list.add(line);
        Json body;
        body["ref"]   = move_.ref;
        body["kind"]  = move_.inventory ? "inventory" : "reception";
        body["boxes"] = move_.boxes;
        body["rolls"] = move_.rolls;
        body["loose"] = move_.inventory ? move_.loose : 0;
        const bool inventory = move_.inventory;
        steps.push_back([this, &app, body, inventory](SaveDone done) {
          send(app, "POST", "/api/consumables/moves/", body, inventory ? "Inventaire enregistré." : "Réception enregistrée.",
               false, [this, done](bool ok) {
                 if (ok)
                   move_.boxes = move_.rolls = move_.loose = 0;
                 done(ok);
               });
        });
      }
      if (!edit_.is_null() && !ref_snapshot_pending_) {
        const Json body = ref_body();
        if (body.dump() != ref_saved_.dump()) {
          const bool creating = !edit_.contains("id");
          ChangeList fields;
          fields.json(ref_saved_, body,
                      { { "name", "Nom" }, { "supplier", "Fournisseur" }, { "kind", "Bobines ou rubans" },
                        { "width_mm", "Largeur (mm)" }, { "height_mm", "Hauteur (mm)" }, { "support", "Support" },
                        { "per_roll", "Étiquettes par bobine" }, { "length_m", "Mètres par rouleau" },
                        { "per_box", "Par boîte" }, { "box_price", "Prix d'une boîte" } });
          const std::string what = creating ? "Nouvelle référence" : "Référence « " + ref_saved_["name"].str() + " »";
          for (std::string &line : fields.lines)
            list.add(what + ", " + line);
          const std::string path = creating ? "/api/consumables/refs/"
                                            : "/api/consumables/refs/" + std::to_string(edit_["id"].integer()) + "/";
          steps.push_back([this, &app, body, creating, path](SaveDone done) {
            send(app, creating ? "POST" : "PATCH", path, body, creating ? "Référence ajoutée." : "Référence enregistrée.",
                 true, std::move(done));
          });
        }
      }
      UnsavedChanges unsaved;
      unsaved.changes = std::move(list.lines);
      if (unsaved.empty())
        return unsaved;
      unsaved.subject = "Les consommables de l'imprimante";
      unsaved.save    = [steps](SaveDone done) { save_in_order(steps, std::move(done)); };
      unsaved.discard = [this, stock] {
        if (stock) {
          alert_days_ = consumables_["alert_days"].integer(60);
          move_.boxes = move_.rolls = move_.loose = 0;
        }
        edit_ = Json();
      };
      return unsaved;
    }

    void load_consumables(App &app) {
      consumables_loading_ = true;
      const int request    = ++consumables_request_;
      app.api.get("/api/consumables/", [this, request](const ApiResult &result) {
        if (request != consumables_request_)
          return;
        consumables_loading_ = false;
        if (!result.ok) {
          consumables_error_ = "Consommables : " + result.error;
          return;
        }
        apply_consumables(result.data);
      });
    }

    void apply_consumables(const Json &data) {
      consumables_error_.clear();
      consumables_ = data;
      alert_days_  = data["alert_days"].integer(60);
    }

    // POST / PATCH qui renvoie le resume des consommables
    void send(App &app, const std::string &method, const std::string &path, const Json &body,
              const std::string &done, bool close_form = false, SaveDone finished = {}) {
      const int request = ++consumables_request_;
      auto callback = [this, &app, request, done, close_form, finished](const ApiResult &result) {
        if (!result.ok) {
          app.notify(result.error, true);
          if (finished)
            finished(false);
          return;
        }
        if (close_form)
          edit_ = Json();
        app.notify(done);
        if (request == consumables_request_)
          apply_consumables(result.data);
        if (finished)
          finished(true);
      };
      if (method == "PATCH")
        app.api.patch(path, body, callback);
      else
        app.api.post(path, body, callback);
    }

    void load(App &app, int year) {
      loading_          = true;
      const int request = ++request_;
      app.api.get("/api/print-counts/" + (year > 0 ? "?year=" + std::to_string(year) : std::string()),
                  [this, request, year](const ApiResult &result) {
                    if (request != request_)
                      return;
                    loading_ = false;
                    if (!result.ok) {
                      error_ = "Compteur d'impressions : " + result.error;
                      return;
                    }
                    error_.clear();
                    data_ = result.data;
                    year_ = year;
                  });
    }

    // types d'etiquettes des modeles (Editeur d'etiquettes), pour nommer les categories
    void scan_label_types() {
      std::vector< TemplateDocument > documents;
      for (const auto &path : glob_templates("*.qr")) {
        TemplateDocument document;
        std::string      error;
        if (load_template(document, path.string(), error))
          documents.push_back(std::move(document));
      }
      label_types_ = collect_label_types(documents);
    }

    std::string type_names(const Json &category) const {
      const auto        same = [](double a, double b) { return std::fabs(a - b) < 0.05; };
      const std::string support = category["support"].str();
      std::string       names;
      for (const LabelType &type : label_types_) {
        if (!same(type.width_mm, category["width_mm"].num()) || !same(type.height_mm, category["height_mm"].num())
            || support != label_support_id(type.support))
          continue;
        names += (names.empty() ? "" : ", ") + type.name;
      }
      return names;
    }

    Json                     data_ = Json::object();
    Json                     consumables_ = Json::object();
    std::string              consumables_error_;
    bool                     consumables_loading_ = false;
    int                      consumables_request_ = 0;
    int                      alert_days_          = 60;
    MoveForm                 move_;
    Json                     edit_; // reference en cours de creation ou de modification (null : aucune)
    Json                     ref_saved_; // ref_body() a l'ouverture du formulaire : modifications reperees
    bool                     ref_snapshot_pending_ = false; // ref_saved_ pris au prochain affichage du formulaire
    std::string              price_;
    bool                     show_archived_ = false;
    std::string              code_roll_; // QR d'un rouleau : rouleau du code et rouleau sur lequel il est imprime
    std::string              code_on_;
    std::vector< LabelType > label_types_;
    std::string              error_;
    int                      year_    = 0; // 0 : annee en cours
    bool                     loading_ = false;
    int                      request_ = 0;
};

} // namespace

std::unique_ptr< AppWindow > make_print_counts_window() {
  return std::make_unique< PrintCountsWindow >();
}

} // namespace qrprotec
