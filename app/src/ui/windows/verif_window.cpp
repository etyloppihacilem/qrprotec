/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          verif_window.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "../widgets.hpp"
#include "../../core/plural.hpp"
#include "windows.hpp"

#include <algorithm>
#include <map>
#include <set>
#include <vector>

namespace qrprotec {

namespace {

std::string iid_label(const App &app, const std::string &iid) {
  const ParsedScan scan = parse_scan(iid);
  std::string      text = app.catalog.item_type_name(scan.item_type);
  if (scan.peremption)
    text += " - exp. " + scan.peremption->display();
  return text;
}

class VerifWindow final : public AppWindow {
  public:
    VerifWindow() : AppWindow("verif", "Vérif", false, true) {}

    bool can_close(const App &app) const override { return !app.verif.active; }

    void on_open(App &app) override { was_active_ = app.verif.active; }

    void draw(App &app) override {
      // vérif terminée (« Terminer la vérif », annulée...) sans compte rendu à lire : la fenêtre se ferme. Le texte
      // d'attente ne se voit qu'en l'ouvrant à la main.
      const bool ended = was_active_ && !app.verif.active;
      was_active_      = app.verif.active;
      if (ended && app.last_report.is_null()) {
        open = false;
        return;
      }
      if (app.verif.active) {
        draw_leave_prompt(app);
        draw_broken_prompt(app);
        draw_active(app);
      }
      else if (!app.last_report.is_null())
        draw_report(app);
      else
        ImGui::TextWrapped("Aucune vérif en cours. Scannez l'étiquette d'un lot ou choisissez un lot dans la "
                           "fenêtre Lots pour commencer.");
    }

  private:
    bool was_active_ = false; // vérif en cours à l'image précédente

    // vérif en cascade : on quitte un sous-lot incomplet (scan d'un autre lot). Le scan suivant vaut « Passer ».
    void draw_leave_prompt(App &app) {
      const LeavePrompt &prompt = app.verif.leave_prompt;
      const char        *title  = "Passer à un autre lot ?###leave-level";
      if (prompt.open && !ImGui::IsPopupOpen(title))
        ImGui::OpenPopup(title);
      if (!ImGui::BeginPopupModal(title, nullptr, ImGuiWindowFlags_AlwaysAutoResize | ImGuiWindowFlags_NoTitleBar))
        return;
      if (!prompt.open || !app.verif_lot(prompt.level) || !app.verif_lot(prompt.target)) {
        ImGui::CloseCurrentPopup();
        ImGui::EndPopup();
        return;
      }
      const std::string level  = (*app.verif_lot(prompt.level))["name"].str();
      const std::string target = (*app.verif_lot(prompt.target))["name"].str();
      ImGui::PushFont(nullptr, ImGui::GetStyle().FontSizeBase * 1.4f);
      ImGui::Text("Passer à %s ?", target.c_str());
      ImGui::PopFont();
      ImGui::Text("%s est incomplet : %s pas encore %s.", level.c_str(),
                  nb(prompt.missing, "item attendu", "items attendus").c_str(), pl(prompt.missing, "scanné").c_str());
      ImGui::Spacing();
      const ImVec2 size(ImGui::GetFontSize() * 30.0f, 0.0f);
      int          choice = -1;
      if (primary_button(("Valider " + level + " incomplet (les non scannés passent manquants)").c_str(), size)
          || enter_pressed())
        choice = 0;
      if (button(("Passer sans valider (" + level + " reste à faire, scans gardés)").c_str(), size))
        choice = 1;
      if (button(("Rester dans " + level).c_str(), size) || escape_pressed())
        choice = 2;
      ImGui::TextDisabled("Scanner autre chose vaut « Passer sans valider ».");
      if (choice >= 0) {
        ImGui::CloseCurrentPopup();
        app.answer_leave(choice);
      }
      ImGui::EndPopup();
    }

    // vérif en cascade : le lot a valider compte des items pris dans un autre lot de la verif, qui n'aura plus son
    // compte (compresse du sac O2 deja valide rescannee dans le sac de soin). Meme fenetre que confirmBroken du web.
    void draw_broken_prompt(App &app) {
      const BrokenPrompt &prompt = app.verif.broken_prompt;
      const char         *title  = "Lot plus complet###broken-lot";
      if (prompt.open && !ImGui::IsPopupOpen(title))
        ImGui::OpenPopup(title);
      if (!ImGui::BeginPopupModal(title, nullptr, ImGuiWindowFlags_AlwaysAutoResize | ImGuiWindowFlags_NoTitleBar))
        return;
      if (!prompt.open || !app.verif_lot(prompt.top)) {
        ImGui::CloseCurrentPopup();
        ImGui::EndPopup();
        return;
      }
      const std::string top = (*app.verif_lot(prompt.top))["name"].str();
      ImGui::PushFont(nullptr, ImGui::GetStyle().FontSizeBase * 1.4f);
      ImGui::TextColored(ImVec4(0.85f, 0.45f, 0.0f, 1), "%s", prompt.title.c_str());
      ImGui::PopFont();
      ImGui::PushTextWrapPos(ImGui::GetFontSize() * 30.0f);
      ImGui::TextUnformatted(prompt.text.c_str());
      ImGui::PopTextWrapPos();
      ImGui::Spacing();
      const ImVec2 size(ImGui::GetFontSize() * 30.0f, 0.0f);
      int          choice = -1;
      if (button("Annuler (corriger avant de valider)", size) || escape_pressed())
        choice = 0;
      if (danger_button(("Valider " + top + " quand même").c_str(), size))
        choice = 1;
      if (choice >= 0) {
        ImGui::CloseCurrentPopup();
        app.answer_broken(choice == 1);
      }
      ImGui::EndPopup();
    }

    void draw_active(App &app) {
      VerifSession &verif = app.verif;
      const bool    cascade = app.verif_cascade();
      const std::string level = cascade ? app.verif_level() : verif.lot_id;
      ImGui::PushFont(nullptr, ImGui::GetStyle().FontSizeBase * 1.4f);
      if (cascade) {
        // fil du lot global au lot en cours
        std::string title = verif.lot["name"].str(verif.lot_id);
        for (const std::string &id : verif.path)
          if (const Json *lot = app.verif_lot(id))
            title += "  ›  " + (*lot)["name"].str();
        ImGui::Text("Vérif : %s", title.c_str());
      } else {
        ImGui::Text("Vérif : %s", app.verif_title().c_str());
      }
      ImGui::PopFont();
      // vérif hors connexion : depuis le cache de vérif, envois gardes sur le poste jusqu'au retour du reseau
      if (app.offline() || !app.outbox.empty())
        ImGui::TextColored(ImVec4(0.75f, 0.45f, 0.0f, 1),
                           app.offline() ? "Hors connexion : la vérif continue, elle sera envoyée au retour du réseau%s."
                                         : "Envoi des vérifs faites hors connexion%s…",
                           app.outbox.empty() ? ""
                                              : (" (" + nb(static_cast< long long >(app.outbox.size()), "en attente", "en attente") + ")").c_str());
      if (verif.loading) {
        ImGui::TextDisabled("Chargement du contenu du lot...");
        return;
      }
      const std::vector< VerifPlanLot > plan  = app.plan_verif();
      const bool                        multi = !cascade && plan.size() > 1;
      // lot scelle : sa verif est le scan de l'etiquette du scelle, rien d'autre a scanner
      const std::string seal_lot = cascade ? level : plan.size() == 1 ? verif.lot_id : std::string();
      if (!seal_lot.empty() && app.verif_seal_waiting(seal_lot)) {
        draw_seal_wait(app, seal_lot);
        return;
      }
      if (!verif.lot["global"].is_null()) {
        const Json &global = verif.lot["global"];
        ImGui::TextDisabled("Lot global %s : %s – vérif la plus ancienne : %s", global["name"].str().c_str(),
                            global["label"].str().c_str(), display_datetime(global["last_verif"]).c_str());
      }
      std::string                   sealed;
      const std::set< std::string > verified = cascade ? app.verif_scope(level) : std::set< std::string >();
      for (const VerifPlanLot &row : plan)
        if ((*row.lot)["is_sealed"].boolean() && (!cascade || verified.count((*row.lot)["id"].str())))
          sealed += (sealed.empty() ? "" : ", ") + (*row.lot)["name"].str();
      if (!sealed.empty())
        status_banner("Scellé (" + sealed + ") : valider cette vérif brisera le scellé", colors::orange, 1.0f);
      // etiquette du scelle scannee : lot scelle compte comme verifie sans etre ouvert (scelle garde)
      const std::set< std::string > intact = app.verif_intact();
      std::string                   kept;
      for (const VerifSealed &lot : verif.sealed)
        if (intact.count(lot.id) || !app.verif_covers(lot.id))
          kept += (kept.empty() ? "" : ", ") + lot.name;
      if (!kept.empty())
        status_banner("Scellé intact (" + kept + ") : compté comme vérifié, sans l'ouvrir", colors::green, 1.0f);
      if (!app.verif_key_ok()) {
        ImGui::PushStyleColor(ImGuiCol_Text, colors::orange);
        ImGui::TextWrapped("Scannez l'étiquette clé du lot pour pouvoir valider. %s", key_hint(verif.lot).c_str());
        ImGui::PopStyleColor();
      } else if (!app.verif_label_ok()) {
        ImGui::PushStyleColor(ImGuiCol_Text, colors::orange);
        ImGui::TextWrapped("Scannez l'étiquette %s pour pouvoir valider : elle montre "
                           "que la vérif est bien celle de ce lot.",
                           app.verif_label_missing().c_str());
        ImGui::PopStyleColor();
      } else if (!verif.key.empty())
        ImGui::TextColored(colors::green, "Étiquette clé scannée : la vérif peut être validée.");
      else
        ImGui::TextColored(colors::green, "Étiquette du lot scannée : la vérif peut être validée.");
      // vérif en cascade : ce qu'il reste a vérifier dans le contenu propre du lot en cours (attendus obligatoires,
      // facultatif commence) passe avant les sous-lots, le facultatif pas commence et les autres items du lot apres
      // eux, dans le meme tableau (split). Rien a y vérifier : sous-lots au-dessus du tableau. Comme le web.
      std::vector< CascadeRow > cascade_rows;
      bool                      split = false;
      if (cascade) {
        if (draw_cascade_back(app, level))
          return;
        cascade_rows = cascade_children(app, level);
        split        = !cascade_rows.empty() && own_to_check(app, level, plan);
        if (!split && draw_cascade_children(app, cascade_rows))
          return;
      } else {
        ImGui::TextWrapped("Scannez chaque item du lot : il passe dans la pile et disparaît de la liste ci-dessous. "
                           "Scannez aussi les items périmés que vous retirez, puis leurs remplaçants.%s",
                           multi ? "" : " L'étiquette clé d'un autre lot du même lot global l'ajoute à la vérif.");
        ImGui::TextDisabled("L'étiquette du scellé d'un lot scellé du même lot global le compte comme vérifié sans l'ouvrir.");
      }

      std::set< std::string >      scanned;
      std::map< std::string, int > last_scan; // rang du dernier scan de chaque type d'item
      int                          rank = 0;
      for (const std::string &iid : app.stack.iids()) {
        scanned.insert(iid);
        last_scan[parse_scan(iid).item_type] = rank++;
      }
      // nom des types scannes, pour les types ajoutes a un lot sans y etre attendus
      std::map< std::string, std::string > type_names;
      for (const ScanEntry &entry : app.stack.entries()) {
        if (entry.scan.kind == ScanKind::Item && !entry.data["type_name"].str().empty())
          type_names[entry.scan.item_type] = entry.data["type_name"].str();
        else if (entry.scan.kind == ScanKind::SealedPack && !entry.data["type"].str().empty())
          type_names[entry.data["type"].str()] = entry.data["type_name"].str();
      }
      // vérif en cascade : lots verifies a la validation du lot en cours, et scans faits dedans
      const std::set< std::string > scope = cascade ? app.verif_scope(level) : std::set< std::string >();
      std::set< std::string >       in_scope; // iids scannes dans ces lots
      for (const ScanEntry &entry : app.stack.entries())
        if (cascade && scope.count(entry.place.empty() ? verif.lot_id : entry.place)) {
          if (entry.scan.kind == ScanKind::Item)
            in_scope.insert(entry.scan.id);
          else
            in_scope.insert(entry.pack_items.begin(), entry.pack_items.end());
        }
      std::set< std::string > expected; // items connus des lots de la verif
      for (const VerifPlanLot &row : plan)
        if (!cascade || scope.count((*row.lot)["id"].str()))
          for (const Json &item : (*row.lot)["items"].items())
            expected.insert(item["iid"].str());
      int remaining = 0;

      ProblemTarget report; // bouton de signalement du lot en cours, en bas de la fenetre
      const auto item_row = [&](const Json &item) {
        ImGui::TableNextRow();
        if (item["expired"].boolean())
          row_color(colors::red, 0.45f);
        ImGui::TableNextColumn();
        ImGui::Indent();
        ImGui::TextUnformatted(item["type_name"].str().c_str());
        if (item["disabled"].boolean() && !item["outdated"].boolean()) {
          ImGui::SameLine();
          ImGui::TextColored(colors::red, "(désactivé : à remplacer)");
        } else if (item["unusable"].boolean() && !item["outdated"].boolean()) {
          ImGui::SameLine();
          ImGui::TextColored(colors::red, "(signalé inutilisable : à remplacer)");
        } else if ((item["revision_late"].boolean() || item["disinfection_late"].boolean()) && !item["outdated"].boolean()) {
          const bool        revision = item["revision_late"].boolean();
          const std::string text     = std::string(revision ? "(révision en retard" : "(désinfection en retard")
                                     + (item["expired"].boolean() ? " : inutilisable)" : ")");
          ImGui::SameLine();
          ImGui::TextColored(item["expired"].boolean() ? colors::red : colors::orange, "%s", text.c_str());
        } else if (item["expired"].boolean()) {
          ImGui::SameLine();
          ImGui::TextColored(colors::red, "(périmé : à remplacer)");
        } else if (item["reported"].boolean()) {
          ImGui::SameLine();
          ImGui::TextColored(colors::orange, "(problème signalé)");
        } else if (item["missed_verifs"].integer() > 0) {
          ImGui::SameLine();
          ImGui::TextDisabled("(non vu à la dernière vérif)");
        }
        ImGui::Unindent();
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(display_date(item["peremption"]).c_str());
        ImGui::TableNextColumn();
        ImGui::TextDisabled("%s", item["iid"].str().c_str());
      };

      int added = 0, known_scanned = 0;
      for (const std::string &iid : cascade ? in_scope : scanned)
        if (!expected.count(iid))
          ++added;
        else
          ++known_scanned;
      // seulement des items qui ne sont pas dans le lot : probablement un reassort, pas une verif
      const bool                  restock = added > 0 && known_scanned == 0;
      std::vector< const Json * > partial;
      if (!cascade) {
        partial = app.partial_verif_lots();
      } else if (!in_scope.empty()) {
        // vérif partielle du lot en cours : des lots sont complets avec les scans, pas tous
        bool all = true;
        for (const VerifPlanLot &row : plan)
          if (scope.count((*row.lot)["id"].str()))
            all = all && row.complete;
        if (!all)
          for (const VerifPlanLot &row : plan)
            if (scope.count((*row.lot)["id"].str()) && row.complete && row.touched > 0)
              partial.push_back(row.lot);
      }
      const bool                        orange  = restock || !partial.empty();

      // vérif en cascade : un lot qui ne fait que regrouper des sous-lots n'a rien a scanner lui-meme
      const Json &level_lot = cascade ? *app.verif_lot(level) : verif.lot;
      const bool  grouping  = cascade && level_lot["requirements"].size() == 0 && level_lot["items"].size() == 0
                           && !level_lot["storage"].boolean();
      if (!grouping)
        ImGui::SeparatorText("À scanner");
      const float footer = ImGui::GetFrameHeightWithSpacing() * (orange ? 5.9f : 4.7f);
      bool        moved  = false; // sous-lot clique dans le tableau : on y entre
      if (grouping)
        ImGui::Dummy(ImVec2(0, std::max(0.0f, ImGui::GetContentRegionAvail().y - footer)));
      else if (ImGui::BeginTable("expected", 3,
                            ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY,
                            ImVec2(0, -footer))) {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("Produit", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("Péremption", ImGuiTableColumnFlags_WidthFixed, 110.0f);
        ImGui::TableSetupColumn("Scannés / attendus", ImGuiTableColumnFlags_WidthFixed, 220.0f);
        ImGui::TableHeadersRow();
        // part : Top = ce qu'il faut vérifier (avant les sous-lots), Bottom = le facultatif pas commence et les
        // autres items du lot (apres eux), All = tout (pas de sous-lots, ou rien a vérifier dans le lot lui-meme)
        enum class Part { All, Top, Bottom };
        const auto own_rows = [&](Part part, const std::string &title) {
          bool titled = title.empty();
          const auto title_row = [&] { // titre de la partie, seulement si elle a des lignes
            if (titled)
              return;
            titled = true;
            ImGui::TableNextRow();
            ImGui::TableNextColumn();
            ImGui::TextDisabled("%s", title.c_str());
          };
          // attendu facultatif pas commence (rien de scanne, ou tout vu) : apres les sous-lots
          const auto shown = [&](bool idle) { return part == Part::All || (part == Part::Bottom) == idle; };
          for (const VerifPlanLot &plan_row : plan) {
            const Json &lot = *plan_row.lot;
            if (cascade && lot["id"].str() != level)
              continue; // vérif en cascade : le contenu du lot en cours, ses sous-lots sont a part
            // items du lot pas encore scannes, par type
            std::map< std::string, std::vector< const Json * > > known_by_type;
            for (const Json &item : lot["items"].items())
              if (!scanned.count(item["iid"].str())) // sous-type : sous son type a unites (200 mL de serum phy)
                known_by_type[display_row(lot["requirements"], item["type"].str())].push_back(&item);
            // verif groupee : titre de chaque lot (un lot qui ne contient rien et n'attend rien n'est qu'un regroupement)
            if (multi) {
              if (lot["requirements"].size() == 0 && lot["items"].size() == 0)
                continue;
              ImGui::TableNextRow();
              row_color(plan_row.complete ? colors::green : colors::grey, 0.55f);
              ImGui::TableNextColumn();
              ImGui::Indent(plan_row.depth * 16.0f + 1.0f);
              ImGui::Text("%s", lot["name"].str().c_str());
              ImGui::Unindent(plan_row.depth * 16.0f + 1.0f);
              ImGui::TableNextColumn();
              ImGui::TextUnformatted(plan_row.complete ? "complet" : "");
              ImGui::TableNextColumn();
            }
            // ordre des types : en cours (orange, dernier type scanne en haut), puis rien de scanne (rouge),
            // puis les autres items du lot, et les types complets (vert) en bas
            struct TypeRow {
                std::string type, type_name, location;
                int         required, done, missing, rank, last_scan;
                bool        storage;
                int         order = 0; // tri : rank, mais un facultatif commence (casques 1/4) monte avec ceux en cours
                int         extra; // items en trop : « + x »
                bool        optional = false; // facultatif (casques du VPS) : rien ne manque, required = nombre prevu
                bool        check    = false; // item sans etiquette (gobelets) : une case, comptee a la main
                const Json *row      = nullptr; // type a unites (unit_row) : required, done, missing en unites
                bool        counted  = false; // item compte (sucres) : un compteur, done = le compte
            };
            std::vector< TypeRow >  type_rows;
            std::set< std::string > required_types;
            // rangs : 0 en cours, 1 rien de scanne, 2 facultatif pas tout vu (ni a faire ni un probleme), 3 complet
            const auto add_type = [&](const std::string &type, const std::string &type_name,
                                      const std::string &location, int required, int done, bool storage, int extra,
                                      bool optional = false, bool check = false, const Json *unit = nullptr) {
              const int missing = optional ? 0 : std::max(0, required - done);
              int       last    = -1; // dernier scan du type, ou d'un de ses sous-types pour un type a unites
              for (const auto &[scan_type, rank] : last_scan)
                if (scan_type == type || (unit && (*unit)["fills"].contains(scan_type)))
                  last = std::max(last, rank);
              required_types.insert(type);
              // une case a cocher, pas `required` scans ; un type a unites : les items qui remplissent ce qui manque
              // (compte une seule fois : la partie Bottom relit les memes attendus)
              if (part != Part::Bottom)
                remaining += check ? (missing > 0 ? 1 : 0) : unit ? row_items(*unit, missing) : missing;
              const int rank = missing == 0 ? (optional && done < required ? 2 : 3) : done == 0 ? 1 : 0;
              type_rows.push_back({ type, type_name, location, required, done, missing, rank, last, storage,
                                    optional && !check && done > 0 && done < required ? 0 : rank, extra, optional, check,
                                    unit });
            };
            // types ajoutes au lot pendant la verif sans y etre attendus : une ligne « + x » chacun (ses items connus
            // non scannes sont listes sous cette ligne, sans etre attendus)
            const auto add_added = [&](bool storage) {
              for (const auto &[type, count] : plan_row.added) {
                if (required_types.count(type))
                  continue;
                const auto name = type_names.find(type);
                add_type(type, name == type_names.end() ? type : name->second, "", 0, 0, storage, count);
                if (storage && part != Part::Bottom) // rangement : chaque item range est attendu ; lot ordinaire : items en plus
                  remaining += static_cast< int >(known_by_type[type].size());
              }
            };
            const auto added_of = [&](const std::string &type) {
              const auto found = plan_row.added.find(type);
              return found == plan_row.added.end() ? 0 : found->second;
            };
            if (lot["storage"].boolean()) {
              // rangement du stock : pas de contenu attendu par type, chaque item range est attendu (on verifie
              // qu'il est toujours la), compte par type sur les items connus du rangement
              std::map< std::string, std::pair< std::string, std::pair< int, int > > > by_type; // nom, connus, scannes
              for (const Json &item : lot["items"].items()) {
                auto &entry = by_type[item["type"].str()];
                entry.first = item["type_name"].str();
                const bool seen = scanned.count(item["iid"].str()) > 0;
                // perime (a remplacer) non scanne : pas attendu, il passe disparu (jete) sans rendre le rangement
                // incomplet (services._complete_lots)
                if (seen || !item["expired"].boolean())
                  ++entry.second.first;
                if (seen)
                  ++entry.second.second;
              }
              for (const auto &[type, entry] : by_type)
                add_type(type, entry.first, "", entry.second.first, entry.second.second, true, added_of(type));
              add_added(true);
            } else {
              for (const Json &row : lot["requirements"].items()) {
                const std::string type     = row["type"].str();
                if (row["check"].boolean() && row["counted"].boolean()) {
                  // item compte : le compte de la verif, complet au minimum
                  const int need  = static_cast< int >(row["required"].integer());
                  const int count = app.verif_count(lot["id"].str(), type);
                  add_type(type, row["type_name"].str(), row["location"].str(), need, std::max(0, count), false, 0,
                           row["optional"].boolean(), true);
                  type_rows.back().counted = true;
                  continue;
                }
                if (row["check"].boolean()) {
                  // item sans etiquette : tout est la une fois coche
                  const int  expected = static_cast< int >(row["expected"].integer(row["required"].integer()));
                  const bool ticked   = app.verif_checked(lot["id"].str(), type);
                  add_type(type, row["type_name"].str(), row["location"].str(), expected, ticked ? expected : 0, false, 0,
                           row["optional"].boolean(), true);
                  continue;
                }
                const auto        found    = plan_row.fresh.find(type);
                const int         fresh    = found == plan_row.fresh.end() ? 0 : found->second;
                // facultatif : compte sur le nombre prevu, sans jamais manquer (le lot se valide sans)
                const bool        optional = row["optional"].boolean();
                const int required = optional ? static_cast< int >(row["expected"].integer()) : row["required"].integer();
                add_type(type, requirement_name(row), row["location"].str(), required, std::min(fresh, required), false,
                         std::max(0, fresh - required), optional, false, unit_row(row) ? &row : nullptr);
              }
              add_added(false);
            }
            // emplacements (pochettes) dans l'ordre du type de lot (celui des attendus), « sans emplacement » en dernier
            std::vector< std::string > places;
            for (const TypeRow &entry : type_rows)
              if (std::find(places.begin(), places.end(), entry.location) == places.end())
                places.push_back(entry.location);
            std::stable_partition(places.begin(), places.end(), [](const std::string &place) { return !place.empty(); });
            const bool placed = !places.empty() && !places.front().empty();
            std::stable_sort(type_rows.begin(), type_rows.end(), [](const TypeRow &a, const TypeRow &b) {
              return a.order != b.order ? a.order < b.order : a.order == 0 && a.last_scan > b.last_scan;
            });
            const auto idle     = [](const TypeRow &entry) { return entry.optional && entry.order != 0; };
            const auto type_row = [&](const TypeRow &entry) {
              title_row();
              const std::string &type = entry.type;
              // ligne du type : progression coloree (rouge = rien, orange = partiel, vert = complet)
              ImGui::TableNextRow();
              row_color(entry.rank == 2   ? colors::grey
                        : entry.missing == 0 ? colors::green
                        : entry.done == 0    ? colors::red
                                             : colors::orange,
                        entry.rank == 2 ? 0.10f : 0.25f);
              ImGui::TableNextColumn();
              // retrait avant la case a cocher : Indent apres SameLine ramenait le texte a gauche, par-dessus la case
              if (placed)
                ImGui::Indent(12.0f);
              ImGui::PushID((lot["id"].str() + ":" + type).c_str());
              if (entry.counted) {
                if (small_button("Compter"))
                  app.open_counter(lot["id"].str(), { type });
                ImGui::SetItemTooltip("Item compté : ouvre le compteur (ou scannez l'étiquette « Combien de … ? »).");
                ImGui::SameLine();
              } else if (entry.check) {
                bool ticked = entry.missing == 0 && entry.done > 0;
                if (ImGui::Checkbox("##check", &ticked))
                  app.toggle_verif_check(lot["id"].str(), type);
                ImGui::SetItemTooltip("Item sans étiquette : comptez-les à la main, puis cochez.");
                ImGui::SameLine();
              }
              ImGui::PopID();
              if (entry.counted)
                ImGui::Text("Combien de %s ?", entry.type_name.c_str());
              else if (entry.check)
                ImGui::Text("%d × %s", entry.required, entry.type_name.c_str());
              else
                ImGui::Text("%s", entry.type_name.c_str());
              if (placed)
                ImGui::Unindent(12.0f);
              if (!placed && !entry.location.empty()) {
                ImGui::SameLine();
                ImGui::TextColored(colors::grey, "– %s", entry.location.c_str());
              }
              ImGui::TableNextColumn();
              if (entry.rank == 2) {
                ImGui::TextColored(colors::grey, "facultatif");
                help_marker("Facultatif : le lot se valide sans, mais scannez ceux que vous voyez pour savoir où ils "
                            "sont. Non scannés, ils restent où ils étaient.");
              } else if (entry.counted) {
                const int count = app.verif_count(lot["id"].str(), type);
                if (count < 0)
                  ImGui::TextColored(colors::red, "à compter (minimum %d)", entry.required);
                else
                  ImGui::TextColored(entry.missing > 0 ? colors::orange : colors::green, "compté : %d (minimum %d)",
                                     count, entry.required);
              } else if (entry.check)
                ImGui::TextColored(entry.missing > 0 ? colors::red : colors::green,
                                   entry.missing > 0 ? "à compter, puis cocher" : "coché");
              else if (entry.missing > 0 && entry.row)
                ImGui::TextColored(entry.done == 0 ? colors::red : colors::orange, "encore %d%s", entry.missing,
                                   unit_suffix(*entry.row).c_str());
              else if (entry.missing > 0)
                ImGui::TextColored(entry.done == 0 ? colors::red : colors::orange, "encore %d", entry.missing);
              else if (entry.required > 0)
                ImGui::TextColored(colors::green, "complet");
              if (entry.extra > 0) {
                if (entry.missing > 0 || entry.required > 0)
                  ImGui::SameLine();
                if (entry.row)
                  ImGui::TextColored(colors::blue, "%d%s en plus", entry.extra, unit_suffix(*entry.row).c_str());
                else
                  ImGui::TextColored(colors::blue, "%d en plus", entry.extra);
              }
              ImGui::TableNextColumn();
              if (entry.optional)
                optional_bar(entry.done + entry.extra, entry.required, ImVec2(-1, 0));
              else
                stock_bar(entry.done, entry.required, ImVec2(-1, 0), entry.extra);
              // items connus du lot pour ce type, puis ce qu'il faut ajouter depuis le stock
              int known_fresh = 0; // en unites pour un type a unites
              for (const Json *item : known_by_type[type]) {
                item_row(*item);
                const std::string item_type = (*item)["type"].str();
                const int units = entry.row && item_type != type ? (*entry.row)["fills"][item_type].integer(1) : 1;
                known_fresh += (*item)["expired"].boolean() ? 0 : units;
              }
              if (!entry.storage && !entry.check && entry.missing > known_fresh) {
                ImGui::TableNextRow();
                ImGui::TableNextColumn();
                ImGui::Indent();
                if (entry.row) // type a unites : ce qui manque en mL, et le sous-type a prendre
                  ImGui::TextColored(colors::orange, "+ %s à prendre dans le stock",
                                     lacking_text(*entry.row, entry.missing - known_fresh).c_str());
                else
                  ImGui::TextColored(colors::orange, "+ %d à prendre dans le stock", entry.missing - known_fresh);
                ImGui::Unindent();
              }
            };
            // items du lot dont le type n'est pas (ou plus) dans la definition
            const auto other_rows = [&] {
              bool header = false;
              for (const auto &[type, items] : known_by_type) {
                if (required_types.count(type))
                  continue;
                if (!header) {
                  ImGui::TableNextRow();
                  ImGui::TableNextColumn();
                  ImGui::TextDisabled("Autres items du lot (hors définition du type de lot)");
                  header = true;
                }
                // items en plus (hors definition) : listes, jamais comptes « encore attendus » (non scannes, non vus)
                for (const Json *item : items)
                  item_row(*item);
              }
            };
            if (!placed) {
              for (const TypeRow &entry : type_rows)
                if (entry.order < 2 && shown(idle(entry)))
                  type_row(entry);
              if (part != Part::Top)
                other_rows();
              for (const TypeRow &entry : type_rows)
                if (entry.order >= 2 && shown(idle(entry)))
                  type_row(entry);
              continue;
            }
            // un titre par emplacement, pour faire une pochette a la fois. Emplacements tries comme les types : en cours
            // (le dernier scanne en haut), puis rien de scanne, puis complets en bas (le scan qui complete un
            // emplacement le fait descendre), l'ordre de la TECH a egalite ; un emplacement complet est replie sur son
            // titre (touche pour le deplier). Les autres items du lot a la fin.
            struct PlaceRow {
                std::string place;
                int         done = 0, required = 0, missing = 0, last_scan = -1, rank = 0, extra = 0, pending = 0;
                int         order = 0; // emplacement commence, meme seulement du facultatif : monte avec ceux en cours
                bool        only_optional = true; // que du facultatif : replie par defaut
            };
            std::vector< PlaceRow > place_rows;
            for (const std::string &place : places) {
              PlaceRow row{ place };
              for (const TypeRow &entry : type_rows)
                if (entry.location == place) {
                  // type a unites (200 mL) : compte pour une ligne, faite ou non
                  row.done += entry.row ? (entry.missing == 0 ? 1 : 0) : std::min(entry.done, entry.required);
                  row.required += entry.row ? 1 : entry.required;
                  row.missing += entry.row ? row_items(*entry.row, entry.missing) : entry.missing;
                  row.pending += entry.optional ? entry.required - entry.done : 0;
                  row.only_optional = row.only_optional && entry.optional;
                  row.extra += entry.row ? 0 : entry.extra;
                  row.last_scan = std::max(row.last_scan, entry.last_scan);
                }
              row.rank  = row.missing == 0 ? (row.pending > 0 ? 2 : 3) : row.done == 0 ? 1 : 0;
              row.order = row.done > 0 && (row.missing > 0 || row.pending > 0) ? 0 : row.rank;
              place_rows.push_back(row);
            }
            std::stable_sort(place_rows.begin(), place_rows.end(), [](const PlaceRow &a, const PlaceRow &b) {
              return a.order != b.order ? a.order < b.order : a.order == 0 && a.last_scan > b.last_scan;
            });
            for (const PlaceRow &row : place_rows) {
              if (!shown(row.only_optional && row.order != 0)) // emplacement de facultatif pas commence
                continue;
              title_row();
              const std::string key  = lot["id"].str() + "@" + row.place;
              const auto        fold = place_folds_.find(key);
              // que du facultatif : replie tant qu'on n'y scanne rien, deplie des qu'un de ses items est scanne. Plie
              // ou deplie a la main, il le reste jusqu'a ce qu'il change d'etat ou qu'un nouveau scan tombe dedans
              const bool open = fold != place_folds_.end() && fold->second.complete == (row.missing == 0)
                                        && fold->second.last_scan == row.last_scan
                                ? fold->second.open
                                : row.missing > 0 || (row.pending > 0 && (!row.only_optional || row.done > 0));
              ImGui::TableNextRow();
              row_color(row.rank == 3   ? colors::green
                        : row.rank == 2 ? colors::grey
                        : row.rank == 1 ? colors::red
                                        : colors::orange,
                        0.12f);
              ImGui::TableNextColumn();
              ImGui::SetNextItemOpen(open, ImGuiCond_Always);
              const bool now = ImGui::TreeNodeEx(key.c_str(), ImGuiTreeNodeFlags_SpanAllColumns
                                                                | ImGuiTreeNodeFlags_NoTreePushOnOpen,
                                                 "%s", row.place.empty() ? "Sans emplacement" : row.place.c_str());
              if (now != open)
                place_folds_[key] = { now, row.missing == 0, row.last_scan };
              ImGui::TableNextColumn();
              ImGui::TableNextColumn();
              ImGui::Text("%d / %d", row.done, row.required);
              if (row.extra > 0) {
                ImGui::SameLine(0.0f, 4.0f);
                ImGui::TextColored(colors::blue, "+ %d", row.extra);
              }
              if (!open)
                continue;
              for (const TypeRow &entry : type_rows)
                if (entry.location == row.place)
                  type_row(entry);
            }
            if (part != Part::Top)
              other_rows();
          }
        };
        if (split) {
          const std::string name = (*app.verif_lot(level))["name"].str();
          own_rows(Part::Top, "");
          moved = table_cascade_children(app, cascade_rows);
          if (!moved) // on vient d'entrer dans un sous-lot : rien de plus a dessiner pour celui-ci
            own_rows(Part::Bottom, "Contenu facultatif de " + name + " (validable sans)");
        } else
          own_rows(Part::All, "");
        ImGui::EndTable();
      }
      if (moved)
        return;
      if (grouping)
        status_banner(level == verif.lot_id ? "Les sous-lots validés sont enregistrés : terminez quand vous avez fini"
                                            : "Validez les sous-lots, puis revenez", colors::grey, 1.0f);
      else if (cascade && remaining == 0)
        status_banner("✔ Tout est scanné dans " + (*app.verif_lot(level))["name"].str(), colors::green, 1.0f);
      else if (remaining == 0)
        status_banner(multi ? "✔ Tout est scanné : les lots seront complets" : "✔ Tout est scanné : le lot sera complet",
                      colors::green, 1.0f);
      else
        status_banner(nb(remaining, "item encore attendu", "items encore attendus") + " – "
                        + nb(added, "nouvel item scanné", "nouveaux items scannés"),
                      colors::red, 1.0f);

      // « Faire le réassort » : ce qui a ete note en poste, et ce qui est deja scanne (items nouveaux, par type). Le
      // reassort est une vérif ou l'on ne scanne que ce qu'on ajoute (meme regle que le web, restock-notes.js) : un
      // item deja dans le lot scanne est vu present (pas compte dans le reassort, jamais retire comme utilise par le
      // serveur) ; tout le lot scanne (plus rien d'attendu), c'est une vérif complete, validee comme telle.
      int        restock_added   = 0;
      int        restock_present = 0;
      const bool restock_verif   = verif.restock_mode && remaining == 0 && !scanned.empty();
      if (verif.restock_mode) {
        std::set< std::string > known;
        const auto add_known = [&known](const Json &lot) {
          for (const Json &item : lot["items"].items())
            known.insert(item["iid"].str());
        };
        add_known(verif.lot);
        for (const Json &row : verif.lot["descendants"].items())
          add_known(row);
        std::map< std::string, int > fresh;
        for (const std::string &iid : scanned)
          if (!known.count(iid)) {
            ++fresh[parse_scan(iid).item_type];
            ++restock_added;
          } else {
            ++restock_present;
          }
        std::string lines;
        const auto  add_lines = [&](const Json &lot, bool named) {
          for (const Json &row : lot["restock_notes"].items()) {
            int &left = fresh[row["type"].str()];
            const int done = std::min< int >(left, static_cast< int >(row["quantity"].integer()));
            left -= done;
            lines += "\n  " + std::to_string(done) + "/" + std::to_string(row["quantity"].integer()) + "  "
                   + row["type_name"].str() + (named ? " (" + lot["name"].str() + ")" : "");
          }
        };
        add_lines(verif.lot, verif.lot["descendants"].size() > 0);
        for (const Json &row : verif.lot["descendants"].items())
          add_lines(row, true);
        std::string present;
        if (restock_present > 0)
          present = "\n" + nb(restock_present, "item scanné était", "items scannés étaient") + " déjà dans le lot ("
                  + (restock_present > 1 ? "pas comptés" : "pas compté") + " dans le réassort). Pour une vérif complète, "
                  + "scannez tout le lot : encore " + nb(remaining, "item") + ".";
        if (restock_verif)
          status_banner("LOT COMPLET : tout le lot est scanné, le réassort devient une vérif complète", colors::green,
                        1.0f);
        else
          status_banner("RÉASSORT : scannez chaque item que vous ajoutez au lot"
                          + (lines.empty() ? std::string("\n  Plus rien de noté.") : lines) + present,
                        colors::orange, 1.0f);
      }

      // rien fait au lot global : « Terminer la vérif » n'enregistre rien, aucune etiquette a demander
      ImGui::BeginDisabled(!(app.verif_ready() || (cascade && app.verif_root_untouched())) || verif.submitting);
      if (restock_verif) {
        // tout le lot scanne : seul « Valider la vérif (lot complet) » reste (plus bas)
      } else if (verif.restock_mode) {
        const std::string label = restock_added > 0 ? "Valider le réassort (" + nb(restock_added, "item") + ")"
                                                    : "Terminer le réassort (rien à ajouter)";
        if (warning_button(label.c_str(), ImVec2(-1, 0)))
          app.finish_restock();
        ImGui::SetItemTooltip("Les items scannés vont dans le lot (là où ils ont été notés), ceux notés comme utilisés\n"
                              "en sont retirés ; ce qui n'a pas pu être remis reste sur la liste du réassort.");
      } else if (!partial.empty()) {
        std::string names;
        for (const Json *lot : partial)
          names += (names.empty() ? "" : ", ") + (*lot)["name"].str();
        const std::string label = "Vérif partielle : " + names + " – réassort pour le reste";
        if (warning_button(label.c_str(), ImVec2(-1, 0)))
          app.submit_verif(true);
        ImGui::SetItemTooltip("Seuls les lots complets avec les scans sont vérifiés (%s).\n"
                              "Les autres items scannés sont ajoutés à leur lot, qui sera signalé « vérif "
                              "recommandée » ;\nle reste de leur contenu n'est pas touché.",
                              names.c_str());
      } else if (restock && level_lot["storage"].boolean()) {
        // rangement du stock : pas de contenu attendu, ranger les items termine la verif
        const std::string label = "Ajouter " + nb(added, "item") + " à " + level_lot["name"].str();
        if (warning_button(label.c_str(), ImVec2(-1, 0)))
          app.restock_verif();
        ImGui::SetItemTooltip("Range les items scannés dans ce rangement du stock et clôt la vérif\n"
                              "comme une vérif complète du rangement (le reste de son contenu n'est pas touché).");
      } else if (restock) {
        const std::string label = "Ajouter " + nb(added, "item") + " au lot – réassort, sans vérif";
        if (warning_button(label.c_str(), ImVec2(-1, 0)))
          app.restock_verif();
        ImGui::SetItemTooltip("Aucun item déjà présent n'a été scanné : les items sont simplement ajoutés au lot.\n"
                              "Le lot sera signalé « vérif recommandée » (orange) pour que la personne suivante\n"
                              "fasse une vérif complète.");
      }
      const float width = ImGui::GetContentRegionAvail().x;
      std::string validate = verif.submitting ? "Envoi..."
                             : restock_verif ? "Valider la vérif (lot complet)"
                             : orange        ? "Valider une vérif complète"
                                             : "Valider la vérif";
      if (cascade && !verif.submitting) {
        const Json &lot     = *app.verif_lot(level);
        const bool  at_root = level == verif.lot_id;
        // lot global ou l'on n'a rien fait : on n'a vérifié que des sous-lots, valider termine sans le verifier
        const bool  content = !(at_root && app.verif_root_untouched())
                           && (lot["requirements"].size() > 0 || lot["items"].size() > 0 || lot["storage"].boolean()
                               || !in_scope.empty() || scope.size() > 1 || !verif.sealed.empty());
        validate = !content ? (at_root ? "Terminer la vérif" : "Revenir (rien à valider)")
                   : (orange ? "Vérif complète de " : "Valider ") + lot["name"].str() + (at_root ? " et terminer" : "");
      }
      if (primary_button(validate.c_str(), ImVec2(width * 0.45f, 0)))
        app.submit_verif();
      if (!app.verif_key_ok())
        ImGui::SetItemTooltip("Scannez d'abord l'étiquette clé du lot : c'est le QR code rangé à l'intérieur du lot.");
      else if (!app.verif_label_ok())
        ImGui::SetItemTooltip("Scannez d'abord l'étiquette %s.", app.verif_label_missing().c_str());
      else if (cascade && app.verif_root_untouched())
        ImGui::SetItemTooltip("Termine la vérif : rien n'a été scanné dans %s lui-même, il n'est pas vérifié\n"
                              "(les sous-lots validés restent enregistrés).",
                              (*app.verif_lot(verif.lot_id))["name"].str().c_str());
      else
        ImGui::SetItemTooltip("Enregistre la vérif : les items scannés sont présents, ceux de la liste « À scanner »\n"
                              "sont signalés manquants. %s",
                              remaining == 0 ? "Tout est scanné : le lot sera complet."
                                             : (nb(remaining, "item encore attendu", "items encore attendus")
                                                + " : le lot sera incomplet.").c_str());
      ImGui::EndDisabled();
      ImGui::SameLine();
      ImGui::BeginDisabled(app.stack.empty() || verif.submitting);
      if (button("Annuler le dernier scan", ImVec2(width * 0.3f, 0)))
        app.stack.undo_last();
      ImGui::SetItemTooltip("Retire de la pile le dernier item scanné (erreur de scan).");
      ImGui::EndDisabled();
      ImGui::SameLine();
      if (danger_button(cascade && !verif.done.empty() ? "Quitter la vérif" : "Annuler la vérif", ImVec2(-1, 0)))
        app.cancel_verif();
      if (cascade && !verif.done.empty())
        ImGui::SetItemTooltip("Les lots déjà validés restent enregistrés ; les scans pas encore validés sont oubliés.");
      // plus de (!) dans la liste (pris pour des cases a cocher) : un seul bouton, pour le lot en cours
      const std::string report_label = "⚠ Signaler un problème sur " + level_lot["name"].str();
      if (report_button(report_label.c_str(), ImVec2(-1, 0)))
        report = { level_lot["id"].str(), level_lot["name"].str(), "", "", level_lot["name"].str() };
      ImGui::SetItemTooltip("Prévenir le TECH d'un problème sur le matériel. Ce n'est pas la validation de la vérif.");
      if (!report.label.empty())
        app.report_problem(report);
    }

    // Vérif en cascade : retour au lot qui contient le lot en cours. Renvoie true si l'on vient de changer de lot (la
    // suite de la fenêtre est dessinée a la prochaine image).
    bool draw_cascade_back(App &app, const std::string &level) {
      if (level == app.verif.lot_id)
        return false;
      const Json *parent = app.verif_lot(app.verif_parent(level));
      const std::string back = "← Revenir à " + (parent ? (*parent)["name"].str() : std::string("lot global"));
      if (button(back.c_str())) {
        app.leave_level_validated();
        return true;
      }
      ImGui::SetItemTooltip("Valide ce lot en le quittant, incomplet s'il manque des items (rien de scanné : on remonte "
                            "sans valider).");
      ImGui::SameLine();
      ImGui::TextDisabled("Validez ce lot pour revenir au lot qui le contient.");
      return false;
    }

    // Sous-lot du lot en cours, dans la liste de la vérif en cascade
    struct CascadeRow {
        std::string id;
        std::string text;
        ImVec4      color;
        int         rank = 2; // 0 rouge, 1 commencé, 2 à faire, 3 facultatif, 4 vert
        int         last = -1; // dernier scan dedans (id de la pile), -1 pour les verts
        StateKind   state = StateKind::None; // sous-lot a faire : bulle de son etat d'avant la verif, au bout de la ligne
    };

    // Dernier scan (id de la pile) range dans l'un de ces lots, -1 sinon
    static int last_scan_in(const App &app, const std::set< std::string > &ids) {
      int last = -1;
      for (const ScanEntry &entry : app.stack.entries())
        if (entry.state != EntryState::Error && ids.count(entry.place.empty() ? app.verif.lot_id : entry.place))
          last = std::max(last, entry.id);
      return last;
    }

    // Contenu propre du lot en cours a vérifier : un attendu obligatoire qui manque encore (items, case a cocher,
    // compte) ou un facultatif commence (casques 1/4). Il passe alors avant les sous-lots (ownToCheck du web).
    static bool own_to_check(const App &app, const std::string &level, const std::vector< VerifPlanLot > &plan) {
      for (const VerifPlanLot &row : plan) {
        if ((*row.lot)["id"].str() != level)
          continue;
        if ((*row.lot)["storage"].boolean()) // rangement : chaque item range est attendu
          return !row.complete;
        for (const Json &requirement : (*row.lot)["requirements"].items()) {
          const std::string type     = requirement["type"].str();
          const bool        optional = requirement["optional"].boolean();
          if (requirement["check"].boolean()) {
            if (optional)
              continue;
            if (requirement["counted"].boolean()) {
              const int need = static_cast< int >(requirement["required"].integer());
              if (need > 0 && std::max(0, app.verif_count(level, type)) < need)
                return true;
            } else if (requirement["expected"].integer(requirement["required"].integer()) > 0
                       && !app.verif_checked(level, type))
              return true;
            continue;
          }
          const auto found    = row.fresh.find(type);
          const int  fresh    = found == row.fresh.end() ? 0 : found->second;
          const int  required = static_cast< int >(optional ? requirement["expected"].integer()
                                                            : requirement["required"].integer());
          if (optional ? fresh > 0 && fresh < required : fresh < required)
            return true;
        }
      }
      return false;
    }

    // Sous-lots du lot en cours (faits en vert, commencés en orange, à faire), dans l'ordre general des listes
    // (attention d'abord) : rouge, commence, a faire, facultatif, vert en bas ; a egalite, le dernier scanne monte
    // (sauf les verts), puis l'ordre d'origine (tri stable). Comme le web.
    std::vector< CascadeRow > cascade_children(App &app, const std::string &level) {
      VerifSession &verif = app.verif;
      const std::vector< const Json * > children = app.verif_children(level);
      const std::set< std::string > intact = app.verif_intact();
      std::vector< CascadeRow > rows;
      for (const Json *child : children) {
        const std::string id   = (*child)["id"].str();
        const auto        done = verif.done.find(id);
        std::string       text = std::string((*child)["is_sealed"].boolean() ? "[scellé] " : "") + (*child)["name"].str();
        ImVec4            color;
        int               rank  = 2;
        StateKind         state = StateKind::None;
        if (done != verif.done.end()) {
          const bool ok = done->second.complete || done->second.sealed;
          color = ok ? colors::green : colors::red;
          rank  = ok ? 4 : 0;
          text += done->second.sealed ? "  –  scellé intact constaté à " + done->second.at
                                      : !done->second.taken.empty() ? "  –  validé à " + done->second.at + ", plus complet : " + done->second.taken
                                      : "  –  validé à " + done->second.at + (done->second.complete ? "" : ", incomplet");
        } else if (intact.count(id)) {
          color = colors::green;
          rank  = 4;
          text += "  –  scellé intact : enregistré à la validation";
        } else if (app.verif_touched(id)) {
          color = colors::orange;
          rank  = 1;
          text += "  –  commencé, pas encore validé";
        } else if (app.verif_seal_waiting(id)) {
          color = colors::grey;
          text += "  –  scellé : scannez l'étiquette du scellé";
        } else if ((*child)["label_only"].boolean()) {
          // facultatif a vérif periodique (boite de piles) : entre deux ouvertures, son etiquette suffit
          const bool labeled = verif.labels.count(id) > 0;
          color = labeled ? colors::green : colors::grey;
          rank  = labeled ? 4 : 3;
          text += labeled ? "  –  étiquette scannée : vérifié sans l'ouvrir"
                          : "  –  scannez son étiquette sans l'ouvrir"
                                + ((*child)["optional_due"].is_null() ? std::string()
                                   : " (à ouvrir le "
                                         + Date::parse((*child)["optional_due"].str()).value_or(Date{}).display() + ")");
        } else if ((*child)["optional_periodic"].boolean() && (*child)["periodic_due"].boolean()) {
          color = colors::grey;
          text += (*child)["content_checked"].is_null() ? "  –  à ouvrir cette fois : contenu jamais vérifié"
                                                         : "  –  à ouvrir cette fois (vérif périodique du contenu)";
        } else if ((*child)["optional"].boolean()) {
          // sous-lot facultatif : on peut valider sans lui, ou y entrer pour scanner ce qu'il contient
          color = colors::grey;
          rank  = 3;
          text += "  –  facultatif : validable sans, cliquez pour y scanner";
        } else {
          color = colors::grey;
          state = lot_state_kind(lot_status(*child));
          text += "  –  à faire · état actuel : " + state_text(lot_status_label(lot_status(*child)));
        }
        const std::size_t subs = app.verif_children(id).size();
        if (subs)
          text += " · " + nb(subs, "sous-lot");
        rows.push_back({ id, text, color, rank, rank == 4 ? -1 : last_scan_in(app, app.verif_subtree(id)), state });
      }
      std::stable_sort(rows.begin(), rows.end(), [](const CascadeRow &a, const CascadeRow &b) {
        return a.rank != b.rank ? a.rank < b.rank : a.last > b.last;
      });
      return rows;
    }

    // Liste des sous-lots : cliquer un sous-lot (ou scanner son étiquette) y fait entrer. Renvoie true si l'on vient
    // de changer de lot.
    bool draw_cascade_children(App &app, const std::vector< CascadeRow > &rows) {
      if (rows.empty())
        return false;
      ImGui::SeparatorText(rows.size() > 1 ? "Ce qu'il contient : scannez l'étiquette de l'un d'eux (ou cliquez-le) pour y entrer"
                                           : "Ce qu'il contient : scannez son étiquette (ou cliquez-le) pour y entrer");
      bool moved = false;
      for (const CascadeRow &row : rows)
        moved = cascade_child_row(app, row, ImGuiSelectableFlags_None) || moved;
      return moved;
    }

    // Meme liste, dans le tableau des attendus : entre ce qu'il reste a vérifier dans le lot en cours et son
    // facultatif pas commence. Renvoie true si l'on vient de changer de lot.
    bool table_cascade_children(App &app, const std::vector< CascadeRow > &rows) {
      ImGui::TableNextRow();
      ImGui::TableNextColumn();
      ImGui::TextDisabled("%s", rows.size() > 1 ? "Ce qu'il contient : scannez l'étiquette de l'un d'eux (ou cliquez-le) pour y entrer"
                                                : "Ce qu'il contient : scannez son étiquette (ou cliquez-le) pour y entrer");
      bool moved = false;
      for (const CascadeRow &row : rows) {
        ImGui::TableNextRow();
        ImGui::TableNextColumn();
        moved = cascade_child_row(app, row, ImGuiSelectableFlags_SpanAllColumns) || moved;
      }
      return moved;
    }

    // Une ligne de sous-lot (couleur de son etat, bulle d'etat d'avant la verif au bout) : cliquee, on y entre
    bool cascade_child_row(App &app, const CascadeRow &row, ImGuiSelectableFlags flags) {
      const ImVec4 &color = row.color;
      bool          moved = false;
      ImGui::PushID(row.id.c_str());
      ImGui::PushStyleColor(ImGuiCol_Header, ImVec4(color.x, color.y, color.z, 0.45f));
      ImGui::PushStyleColor(ImGuiCol_HeaderHovered, ImVec4(color.x, color.y, color.z, 0.65f));
      if (ImGui::Selectable(row.text.c_str(), true, flags)) {
        app.enter_level(row.id);
        moved = true;
      }
      if (row.state != StateKind::None) { // bulle d'etat au bout de la ligne (code commun web et poste)
        const ImVec2 max    = ImGui::GetItemRectMax();
        const float  radius = ImGui::GetTextLineHeight() * 0.5f;
        draw_state_badge(ImGui::GetWindowDrawList(), ImVec2(max.x - radius - 4.0f, (ImGui::GetItemRectMin().y + max.y) * 0.5f),
                         radius, row.state);
      }
      ImGui::PopStyleColor(2);
      ImGui::PopID();
      return moved;
    }

    // Lot scelle en verif : une seule chose a faire, scanner l'etiquette collee sur le scelle (meme ecran que le web,
    // sealRows). Scelle ouvert : l'etiquette d'ouverture rangee a l'interieur, puis le contenu.
    void draw_seal_wait(App &app, const std::string &id) {
      VerifSession &verif = app.verif;
      const Json   &lot   = *app.verif_lot(id);
      const std::string name = lot["name"].str(id);
      if (id != verif.lot_id) {
        const Json       *parent = app.verif_lot(app.verif_parent(id));
        const std::string back = "← Revenir à " + (parent ? (*parent)["name"].str() : std::string("lot global"));
        if (button(back.c_str()))
          app.leave_level();
        ImGui::SetItemTooltip("Sans constater le scellé : %s reste tel quel.", name.c_str());
      }
      ImGui::Spacing();
      status_banner("Étiquette du scellé de " + name + " : 0 / 1", colors::red, 1.5f);
      std::string seal = "Scellé";
      if (!lot["seal_number"].str().empty())
        seal += " n°" + lot["seal_number"].str();
      if (!lot["sealed"].is_null())
        seal += " du " + display_datetime(lot["sealed"]);
      ImGui::PushFont(nullptr, ImGui::GetStyle().FontSizeBase * 1.2f);
      ImGui::TextWrapped("%s : scannez l'étiquette collée sur le scellé, sans l'ouvrir. %s est alors compté comme "
                         "vérifié, avec tout ce qu'il contient.",
                         seal.c_str(), name.c_str());
      ImGui::PopFont();
      ImGui::Spacing();
      ImGui::Separator();
      ImGui::TextDisabled("Scellé ouvert ou abîmé ? Scannez l'étiquette d'ouverture rangée à l'intérieur, puis vérifiez "
                          "le contenu.");
      if (button("Vérifier le contenu"))
        verif.open_seals.insert(id);
      ImGui::SetItemTooltip("Affiche le contenu attendu de %s pour le vérifier item par item.", name.c_str());
      ImGui::Spacing();
      const bool cascade_done = app.verif_cascade() && !verif.done.empty();
      if (danger_button(cascade_done ? "Quitter la vérif" : "Annuler la vérif", ImVec2(-1, 0)))
        app.cancel_verif();
      if (cascade_done)
        ImGui::SetItemTooltip("Les lots déjà validés restent enregistrés ; les scans pas encore validés sont oubliés.");
    }

    void draw_list(const App &app, const char *title, const Json &iids, const ImVec4 &color) {
      if (iids.size() == 0)
        return;
      const std::string header = std::string(title) + " (" + std::to_string(iids.size()) + ")";
      ImGui::TextColored(color, "%s", header.c_str());
      ImGui::Indent();
      for (const Json &iid : iids.items())
        ImGui::BulletText("%s  [%s]", iid_label(app, iid.str()).c_str(), iid.str().c_str());
      ImGui::Unindent();
    }

    // Raccourci gestion / admin : sceller tout de suite un lot a scelle obligatoire que la verif vient de trouver
    // complet (rouge tant qu'il n'est pas scelle). Memes etiquettes que depuis la Gestion des lots.
    void draw_seal_shortcut(App &app, const Json &report) {
      if (!app.privileged())
        return;
      const std::string verif = report["verif_id"].str();
      if (verif != seal_report_) {
        seal_report_ = verif;
        sealed_.clear();
        seal_number_.clear();
      }
      // lots deja scelles (scelle intact constate, ou scelle depuis) : rien a resceller. Le scelle n'est propose que
      // pour les lots dont le type a le scelle obligatoire, donc jamais pour les rangements du stock.
      std::set< std::string > already, sealable;
      for (const Json &lot : app.catalog.lots.items()) {
        if (lot["is_sealed"].boolean())
          already.insert(lot["id"].str());
        if (lot["seal_required"].boolean() && !lot["storage"].boolean())
          sealable.insert(lot["id"].str());
      }
      std::vector< const Json * > lots;
      for (const Json &row : report["lots"].items())
        if (sealable.count(row["id"].str()) && row["verified"].boolean() && row["complete"].boolean()
            && !row["sealed"].boolean()
            && (!already.count(row["id"].str()) || sealed_.count(row["id"].str())))
          lots.push_back(&row);
      if (lots.empty())
        return;
      ImGui::SetNextItemWidth(160.0f);
      input_limited("Numéro du scellé", seal_number_, 32, "facultatif");
      for (const Json *row : lots) {
        const std::string id = (*row)["id"].str();
        ImGui::SameLine();
        if (sealed_.count(id)) {
          ImGui::TextColored(colors::green, "✔ %s scellé", (*row)["name"].str().c_str());
          continue;
        }
        ImGui::PushID(id.c_str());
        if (button(("Sceller " + (*row)["name"].str()).c_str()))
          seal(app, id);
        ImGui::PopID();
      }
    }

    void seal(App &app, const std::string &id) {
      Json body;
      body["user"]        = app.user_ref();
      body["seal_number"] = seal_number_;
      app.api.post("/api/lots/" + url_encode(id) + "/seal/", body, [this, &app, id](const ApiResult &result) {
        if (!result.ok) {
          app.notify(result.error, true);
          return;
        }
        const Json &lot = result.data;
        sealed_.insert(id);
        seal_number_.clear();
        app.preview_seal_labels(lot);
        app.notify("Lot " + lot["name"].str()
                   + " scellé : rangez l'étiquette d'ouverture dans le lot et collez celle du scellé sur le scellé.");
        app.refresh_lots();
      });
    }

    // emplacements (pochettes) deplies ou replies a la main, tant qu'ils ne changent pas d'etat et qu'aucun nouveau
    // scan n'y tombe
    struct PlaceFold {
        bool open      = false;
        bool complete  = false;
        int  last_scan = -1;
    };
    std::map< std::string, PlaceFold > place_folds_;
    std::string             seal_report_; // verif du compte rendu affiche (remise a zero du raccourci)
    std::string             seal_number_;
    std::set< std::string > sealed_;

    void draw_report(App &app) {
      const Json &report = app.last_report;
      ImGui::PushFont(nullptr, ImGui::GetStyle().FontSizeBase * 1.4f);
      ImGui::Text("Compte rendu : %s", app.last_report_lot.c_str());
      ImGui::PopFont();
      const bool several = report["lots"].size() > 1;
      if (report["offline"].boolean())
        status_banner("HORS CONNEXION : VÉRIF GARDÉE SUR CE POSTE, ENVOYÉE AU RETOUR DU RÉSEAU", colors::orange, 1.2f);
      else if (report["complete"].boolean())
        status_banner(several ? "✔ VÉRIF ENREGISTRÉE : LOTS COMPLETS" : "✔ VÉRIF ENREGISTRÉE : LOT COMPLET", colors::green,
                      1.4f);
      else if (report["partial"].boolean())
        status_banner("↷ VÉRIF PARTIELLE ENREGISTRÉE – voir ci-dessous", colors::orange, 1.4f);
      else
        status_banner("✘ VÉRIF ENREGISTRÉE : INCOMPLET – voir ci-dessous", colors::red, 1.4f);
      if (!report["offline"].boolean() && !report["complete"].boolean())
        draw_comment(app, report);
      if (report["unsealed"].boolean()) {
        std::string names;
        for (const Json &name : report["unsealed_lots"].items())
          names += (names.empty() ? "" : ", ") + name.str();
        ImGui::TextColored(colors::orange, "Scellé brisé (%s) : resceller depuis la fiche du lot, onglet Scellé.",
                           names.empty() ? "lot" : names.c_str());
      }
      if (report["present"].size() > 0 || report["sealed_lots"].size() == 0) // scelle seul : rien de scanne
        ImGui::Text("%s.", nb(report["present"].size(), "item présent", "items présents").c_str());
      if (report["sealed_lots"].size() > 0) {
        std::string names;
        for (const Json &name : report["sealed_lots"].items())
          names += (names.empty() ? "" : ", ") + name.str();
        ImGui::TextColored(colors::green, "✔ Scellé intact, compté comme vérifié : %s.", names.c_str());
      }
      draw_seal_shortcut(app, report);
      // verif groupee : resultat de chaque lot
      if (several)
        for (const Json &row : report["lots"].items()) {
          ImGui::Indent(row["depth"].integer() * 16.0f + 1.0f);
          if (row["sealed"].boolean())
            ImGui::TextColored(colors::green, "✔ %s : scellé intact", row["name"].str().c_str());
          else if (!row["verified"].boolean())
            ImGui::TextColored(colors::orange, "↷ %s : non vérifié%s", row["name"].str().c_str(),
                               row["restocked"].integer() > 0
                                 ? (", " + nb(row["restocked"].integer(), "item ajouté", "items ajoutés") + " en réassort").c_str()
                                 : "");
          else if (row["complete"].boolean())
            ImGui::TextColored(colors::green, "✔ %s : complet", row["name"].str().c_str());
          else
            ImGui::TextColored(colors::red, "✘ %s : incomplet", row["name"].str().c_str());
          ImGui::Unindent(row["depth"].integer() * 16.0f + 1.0f);
        }
      for (const Json &row : report["requirements"].items()) {
        const std::string label = row["lot_name"].str().empty() ? requirement_name(row)
                                                                : row["lot_name"].str() + " · " + requirement_name(row);
        ImGui::TextUnformatted(label.c_str());
        ImGui::SameLine(320.0f);
        requirement_bar(row, row["present"].integer(), ImVec2(200.0f, 0));
      }
      ImGui::Separator();
      ImGui::BeginChild("report", ImVec2(0, -ImGui::GetFrameHeightWithSpacing()));
      draw_list(app, "Périmés ou signalés inutilisables, toujours dans le lot : à remplacer", report["expired"],
                colors::red);
      draw_list(app, "Périmés retirés du lot : à jeter", report["replaced"], colors::green);
      // etiquette a dechirer absente : l'ensemble a ete entame, il compte comme utilise
      Json missing = Json::array();
      for (const Json &iid : report["missing"].items()) {
        bool torn = false;
        for (const Json &other : report["torn"].items())
          torn = torn || other.str() == iid.str();
        if (!torn)
          missing.push_back(iid);
      }
      draw_list(app, "Étiquette déchirée : utilisés", report["torn"], colors::orange);
      draw_list(app, "Attendus mais non scannés", missing, colors::orange);
      // non consommable absent du lot : retire du lot, hors lot (pas perdu) jusqu'a son retour en stock
      draw_list(app, "Non consommables absents : hors lot (à remettre en stock)", report["loose"], colors::orange);
      draw_list(app, "Retrouvés (étaient signalés disparus)", report["reactivated"], colors::green);
      draw_list(app, "Ajoutés à leur lot en réassort (lot non vérifié)", report["restocked"], colors::orange);
      draw_list(app, "Codes inconnus ignorés", report["unknown"], colors::red);
      ImGui::EndChild();
      if (button("Fermer le compte rendu", ImVec2(-1, 0))) {
        // raison tapee sans « Enregistrer » : enregistree en fermant
        if (!comment_ids_.empty() && comment_ != comment_saved_)
          save_comment(app);
        app.last_report = Json();
        open            = false;
      }
    }

    // Raison facultative d'une verif incomplete (QR code illisible, rupture de stock...) : envoyee au serveur
    // (/api/verifs/comment/) pour les lots verifies du compte rendu, montree dans le compte rendu du web et le
    // rapport d'etat date. Meme champ que le web, raisons courantes proposees sous le champ.
    std::string        comment_report_; // compte rendu du champ (remis a zero au suivant)
    std::string        comment_;
    std::string        comment_saved_;
    std::vector< int > comment_ids_;
    bool               comment_busy_ = false;

    void draw_comment(App &app, const Json &report) {
      std::string key;
      std::vector< int > ids;
      for (const Json &row : report["lots"].items())
        if (row["verif_id"].integer() > 0) {
          ids.push_back(row["verif_id"].integer());
          key += std::to_string(row["verif_id"].integer()) + ",";
        }
      if (ids.empty() && report["verif_id"].integer() > 0) {
        ids.push_back(report["verif_id"].integer());
        key = std::to_string(report["verif_id"].integer());
      }
      if (key != comment_report_) {
        comment_report_ = key;
        comment_.clear();
        comment_saved_.clear();
        comment_ids_ = ids;
      }
      if (ids.empty())
        return;
      static const std::vector< std::string > reasons = { "QR code illisible", "Rupture de stock", "Item introuvable",
                                                          "Pas eu le temps de finir" };
      ImGui::TextUnformatted("Pourquoi incomplète ? (facultatif, visible dans le rapport daté du lot)");
      const float save_width = ImGui::CalcTextSize("Enregistrer").x + ImGui::GetStyle().FramePadding.x * 2;
      input_suggest("##verif-comment", comment_, reasons, 300, "Ex. : QR code illisible, rupture de stock…",
                    -save_width - ImGui::GetStyle().ItemSpacing.x);
      ImGui::SameLine();
      ImGui::BeginDisabled(comment_busy_ || comment_ == comment_saved_);
      if (button("Enregistrer"))
        save_comment(app);
      ImGui::EndDisabled();
      if (!comment_saved_.empty() && comment_ == comment_saved_)
        ImGui::TextColored(colors::green, "✔ Raison enregistrée.");
    }

    void save_comment(App &app) {
      Json body;
      body["user"] = app.user_ref();
      Json ids     = Json::array();
      for (int id : comment_ids_)
        ids.push_back(id);
      body["ids"]          = ids;
      body["comment"]      = comment_;
      comment_busy_        = true;
      const std::string report = comment_report_;
      const std::string text   = comment_;
      app.api.post("/api/verifs/comment/", body, [this, &app, report, text](const ApiResult &result) {
        comment_busy_ = false;
        if (!result.ok) {
          app.notify("Raison non enregistrée : " + result.error, true);
          return;
        }
        if (report == comment_report_)
          comment_saved_ = text;
        app.notify(text.empty() ? "Raison effacée." : "Raison de la vérif incomplète enregistrée.");
      });
    }
};

} // namespace

std::unique_ptr< AppWindow > make_verif_window() {
  return std::make_unique< VerifWindow >();
}

} // namespace qrprotec
