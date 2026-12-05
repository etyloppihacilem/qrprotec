/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          scan_window.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "../../app/labels.hpp"
#include "../../core/plural.hpp"
#include "../widgets.hpp"
#include "imgui_stdlib.h"
#include "windows.hpp"
#include <algorithm>
#include <tuple>

namespace qrprotec {

namespace {

class ScanWindow final : public AppWindow {
  public:
    ScanWindow() : AppWindow("scan", "Pile de scans", false, false) {}

    // toujours affichee (machine partagee) : pas de croix ; sinon elle se ferme et F1 la rouvre
    bool can_close(const App &app) const override { return app.pile_display() != 0; }

    void draw(App &app) override {
      draw_user(app);
      ImGui::Separator();
      draw_link_setting(app);
      draw_context(app);
      draw_manual_input(app);
      draw_entries(app);
      ImGui::Separator();
      draw_actions(app);
    }

  private:
    void draw_user(App &app) {
      if (app.logged_in()) {
        ImGui::TextColored(colors::green, "Connecté : %s%s",
                           app.user_name().c_str(), app.user ? app.user->role_suffix().c_str() : "");
        if (app.user && !app.user->fonction.empty())
          ImGui::TextDisabled("%s", app.user->fonction.c_str());
        const bool logout = danger_button("Se déconnecter", ImVec2(-1, ImGui::GetFrameHeight() * 1.3f), false);
        ImGui::SetItemTooltip("Super+L");
        if (logout)
          app.manual_logout();
      } else {
        ImGui::TextColored(colors::orange, "Non connecté : scannez votre badge.");
        // sans badge : nom, prenom et code PIN
        if (button("Se connecter avec nom, prénom et PIN", ImVec2(-1, ImGui::GetFrameHeight() * 1.3f)))
          app.open_login();
      }
    }

    // Lien de la pile avec les fenetres, reglable ici a la volee (meme reglage que Reglages › Pile de scans, enregistre
    // tout de suite) : par exemple « Repères et filtre » pour scanner une serie de paquets fermes sans que la fiche
    // de chacun s'ouvre.
    void draw_link_setting(App &app) {
      AppSettings &settings = app.settings;
      const char *const levels[] = { "Rien d'autre (la pile seule)", "Repères ● dans les fenêtres",
                                     "Repères et filtre « Pile »", "Repères, filtre et dernier scan ouvert" };
      ImGui::AlignTextToFramePadding();
      ImGui::TextDisabled("Après un scan :");
      ImGui::SameLine();
      const float options = ImGui::CalcTextSize("Options").x + ImGui::GetStyle().FramePadding.x * 2.0f;
      ImGui::SetNextItemWidth(std::max(120.0f, ImGui::GetContentRegionAvail().x - options - ImGui::GetStyle().ItemSpacing.x));
      int        level   = std::clamp(settings.scan_stack_level, 0, 3);
      bool       changed = ImGui::Combo("##pile_level", &level, levels, IM_ARRAYSIZE(levels));
      if (changed)
        settings.scan_stack_level = level;
      ImGui::SetItemTooltip("Ce que fait un scan en plus de remplir la pile :\n"
                            "- repères : ce qui est dans la pile est marqué ● dans les fenêtres ;\n"
                            "- filtre : pastille « Pile » des listes, cochée au premier scan dans la fenêtre de travail ;\n"
                            "- dernier scan ouvert : sa ligne est choisie dans la fenêtre de travail et la fiche d'un\n"
                            "  paquet fermé s'ouvre (gestion), sauf pendant une vérif.\n"
                            "Pour scanner plusieurs paquets fermés à la suite, choisir « Repères et filtre ».");
      ImGui::SameLine();
      if (button("Options"))
        ImGui::OpenPopup("pile_options");
      ImGui::SetItemTooltip("Filtre automatique et affichage de la pile");
      if (ImGui::BeginPopup("pile_options")) {
        ImGui::BeginDisabled(settings.scan_stack_level < 2);
        changed |= ImGui::Checkbox("Filtre « Pile » automatique au premier scan", &settings.scan_stack_auto_filter);
        ImGui::EndDisabled();
        const std::string automatic = std::string("Selon la machine (")
                                    + (settings.shared_machine ? "toujours affichée" : "dès qu'elle contient un scan") + ")";
        const char *const displays[] = { automatic.c_str(), "Toujours affichée", "Affichée dès qu'elle contient un scan",
                                         "Masquée (F1 ou la pastille de la barre l'ouvre)" };
        int display = settings.scan_stack_display + 1;
        ImGui::SetNextItemWidth(340.0f);
        if (ImGui::Combo("Affichage de la pile", &display, displays, IM_ARRAYSIZE(displays))) {
          settings.scan_stack_display = display - 1;
          changed                     = true;
        }
        ImGui::TextDisabled("Enregistré pour ce poste (aussi dans Réglages › Pile de scans).");
        ImGui::EndPopup();
      }
      if (changed)
        app.save_settings();
    }

    void draw_context(App &app) {
      if (app.verif.active) {
        ImGui::TextColored(colors::orange, "Vérif en cours : %s", app.verif_title().c_str());
        ImGui::SameLine();
        if (small_button("Voir"))
          app.open_window("verif");
      }
      if (app.stack.target.valid()) {
        ImGui::TextColored(colors::green, "Lot cible (étiquette clé) : %s", app.stack.target.name.c_str());
        ImGui::SameLine();
        if (small_button("Oublier"))
          app.stack.target = {};
      }
      // fenetres filtrees sur la pile : on sait pourquoi une liste est courte, ✕ retire le filtre
      for (const auto &[id, title] : app.pile_filtered()) {
        ImGui::PushID(id.c_str());
        ImGui::TextColored(colors::blue, "Filtre « Pile » : %s", title.c_str());
        ImGui::SameLine();
        if (small_button("Voir"))
          app.open_window(id);
        ImGui::SameLine();
        if (small_button("✕"))
          app.pile_unfilter_ = id;
        ImGui::SetItemTooltip("Retirer le filtre de cette fenêtre");
        ImGui::PopID();
      }
    }

    void draw_manual_input(App &app) {
      ImGui::SetNextItemWidth(-80.0f);
      const bool submit = ImGui::InputTextWithHint("##manual", "Saisie manuelle d'un code", &manual_,
                                                   ImGuiInputTextFlags_EnterReturnsTrue);
      ImGui::SameLine();
      if ((button("Ajouter") || submit) && !manual_.empty()) {
        app.handle_scan(manual_, ScanSource::Manual);
        manual_.clear();
      }
    }

    void draw_entries(App &app) {
      const float footer = ImGui::GetFrameHeightWithSpacing()
                         * (app.privileged() ? (closed_packs(app).empty() ? 6.6f : 7.6f) : 3.5f);
      const auto &entries = app.stack.entries();
      ImGui::Text("%s, %s", nb(entries.size(), "scan").c_str(), nb(app.stack.iids().size(), "item").c_str());
      if (ImGui::GetTime() - app.last_duplicate_time_ < 3.0) {
        ImGui::SameLine();
        ImGui::TextDisabled("· déjà scanné : %s", app.last_duplicate_.c_str());
      }
      if (app.stack.expired_count() > 0) {
        ImGui::SameLine();
        ImGui::TextColored(colors::red, "- %s !", nb(app.stack.expired_count(), "périmé").c_str());
      }
      int           remove_id = 0;
      ProblemTarget report_target;
      const ImGuiTableFlags flags = ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY;
      if (ImGui::BeginTable("stack", 3, flags, ImVec2(0, -footer))) {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("Produit", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("État", ImGuiTableColumnFlags_WidthFixed, ImGui::CalcTextSize("À DÉSINFECTER").x + 4.0f);
        ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, ImGui::GetFrameHeight() * 2.2f);
        ImGui::TableHeadersRow();
        // le dernier scan en haut
        for (auto entry = entries.rbegin(); entry != entries.rend(); ++entry) {
          ImGui::TableNextRow();
          const bool highlighted = ImGui::GetTime() < entry->highlight_until;
          if (highlighted) {
            row_color(ImVec4(0.25f, 0.55f, 0.95f, 1.0f), 0.45f); // rescanne : bref surlignage
            ImGui::SetScrollHereY(0.5f);
          } else if (entry->expired || entry->state == EntryState::Error)
            row_color(colors::red, 0.55f);
          else if (entry->duplicate || entry->warning)
            row_color(colors::yellow, 0.45f);
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(entry->title.c_str());
          ImGui::TextDisabled("%s", describe_scan(entry->scan).c_str());
          if (!entry->detail.empty())
            ImGui::TextWrapped("%s", entry->detail.c_str());
          // materiel a reviser ou a desinfecter : prochaine date, « Réviser » / « Désinfecter » (taches puis prochaine
          // date), et « Saisir la date » pour la gestion et les admins (cycle recale a la main)
          if (entry->scan.kind == ScanKind::Item && entry->state == EntryState::Ok) {
            for (const auto &[kind, label, verb] :
                 { std::tuple< const char *, const char *, const char * >{ "revision", "Révision", "Réviser" },
                   std::tuple< const char *, const char *, const char * >{ "disinfection", "Désinfection", "Désinfecter" } }) {
              const std::string key = kind;
              if (!entry->data[key].boolean())
                continue;
              const bool late = entry->data[key + "_late"].boolean();
              if (app.privileged()) { // gestion et admins seulement, les autres voient la date
                ImGui::PushID(entry->id);
                ImGui::PushID(kind);
                if (small_button(verb))
                  app.open_revision(entry->data, key);
                ImGui::SameLine();
                if (small_button("Saisir la date"))
                  app.open_maintenance_date(entry->data, key);
                ImGui::PopID();
                ImGui::PopID();
              }
              const std::string due = std::string(label) + (late ? " en retard, prévue le " : " le ")
                                    + display_date(entry->data[key + "_due"]);
              ImGui::PushStyleColor(ImGuiCol_Text, late ? (entry->expired ? colors::red : colors::orange)
                                                        : ImGui::GetStyleColorVec4(ImGuiCol_TextDisabled));
              ImGui::TextWrapped("%s", due.c_str());
              ImGui::PopStyleColor();
            }
          }
          ImGui::TableNextColumn();
          if (entry->expired)
            ImGui::TextColored(colors::red, entry->data["outdated"].boolean()   ? "PÉRIMÉ"
                                            : entry->data["disabled"].boolean() ? "DÉSACTIVÉ"
                                            : entry->data["unusable"].boolean() ? "INUTILISABLE"
                                            : entry->data["revision_late"].boolean() ? "À RÉVISER"
                                            : entry->data["disinfection_late"].boolean() ? "À DÉSINFECTER"
                                                                                : "PÉRIMÉ");
          else if (entry->state == EntryState::Error)
            ImGui::TextColored(colors::red, "Erreur");
          else if (entry->duplicate)
            ImGui::TextUnformatted("Doublon");
          else if (entry->state == EntryState::Pending)
            ImGui::TextDisabled("...");
          else if (entry->tasks_pending)
            ImGui::TextColored(colors::orange, "Tâches");
          else
            ImGui::TextColored(colors::green, "OK");
          // gestion et admins : fiche de l'item (Stock > Items : remettre en stock, decouper, desactiver...) ou du
          // paquet (ouverture), qui ne s'ouvre plus seule au scan selon le reglage « Après un scan »
          if (entry->scan.kind == ScanKind::Item && entry->state == EntryState::Ok && app.privileged()) {
            ImGui::PushID(entry->id);
            if (small_button("Fiche de l'item"))
              app.show_item(entry->scan.id);
            ImGui::PopID();
          } else if (entry->scan.kind == ScanKind::SealedPack && entry->state == EntryState::Ok && app.privileged()) {
            ImGui::PushID(entry->id);
            if (small_button(entry->data["opened"].is_null() ? "Ouvrir..." : "Fiche"))
              app.show_pack(entry->scan.id, entry->scan.key);
            ImGui::SetItemTooltip("Fiche du paquet : ouverture et impression des étiquettes de ses items");
            ImGui::PopID();
          }
          ImGui::TableNextColumn();
          ImGui::PushID(entry->id);
          if (small_button("X"))
            remove_id = entry->id;
          ImGui::SetItemTooltip("Retirer ce scan de la pile");
          // item ou paquet scanne : signaler un probleme (connexion demandee d'abord)
          if (entry->scan.kind == ScanKind::Item && entry->state == EntryState::Ok) {
            ImGui::SameLine();
            if (report_mark("##report"))
              report_target = { entry->data["location"].str(), entry->data["location_name"].str(), entry->scan.id, "",
                                entry->title + " (" + entry->scan.id + ")" };
          } else if (entry->scan.kind == ScanKind::SealedPack && entry->state == EntryState::Ok) {
            ImGui::SameLine();
            if (report_mark("##report"))
              report_target = { "", "", "", entry->data["type"].str(),
                                "Paquet de " + entry->data["type_name"].str() + " (" + entry->scan.id + ")",
                                entry->scan.id };
          }
          ImGui::PopID();
        }
        ImGui::EndTable();
      }
      if (remove_id)
        app.stack.remove(remove_id);
      if (!report_target.iid.empty())
        app.report_problem(report_target);
    }

    void draw_actions(App &app) {
      ScanStack &stack = app.stack;
      const bool empty = stack.iids().empty();
      const float width = ImGui::GetContentRegionAvail().x;
      const float third = (width - 2.0f * ImGui::GetStyle().ItemSpacing.x) / 3.0f;
      ImGui::BeginDisabled(stack.empty());
      if (button("Annuler", ImVec2(third, 0)))
        stack.undo_last();
      ImGui::SetItemTooltip("Retire le dernier scan de la pile.");
      ImGui::SameLine();
      if (button("Nettoyer", ImVec2(third, 0))) {
        stack.remove_duplicates();
        stack.remove_errors();
      }
      ImGui::SetItemTooltip("Retire les codes en erreur (inconnus).");
      ImGui::SameLine();
      if (danger_button("Vider la pile", ImVec2(third, 0)))
        stack.clear();
      ImGui::EndDisabled();

      // etiquette privee d'un lot de la verif en cours : on termine la verif (pas de reassort a part)
      const bool in_verif = app.verif.active && stack.target.valid() && app.verif_covers(stack.target.id);
      if (stack.target.valid() && !in_verif) {
        ImGui::BeginDisabled(empty);
        const std::string add = "Ajouter au lot " + stack.target.name + " (réassort)";
        if (warning_button(add.c_str(), ImVec2(-1, 0)))
          app.add_stack_to_lot();
        ImGui::SetItemTooltip("Range les items scannés dans ce lot, sans toucher au reste de son contenu.\n"
                              "Le lot sera signalé « vérif recommandée » pour la personne suivante.");
        ImGui::EndDisabled();
        if (primary_button("Valider comme vérif", ImVec2(-1, 0)))
          app.verif_target_lot();
        ImGui::SetItemTooltip("Le contenu du lot devient exactement la pile : les items absents sont signalés.");
      } else if (app.verif.active) {
        ImGui::BeginDisabled(!app.verif_ready() || app.verif.submitting);
        if (primary_button("Terminer la vérif", ImVec2(-1, 0)))
          app.submit_verif();
        ImGui::EndDisabled();
        ImGui::SetItemTooltip("Les options (vérif partielle, réassort) sont dans la fenêtre Vérif.");
      } else if (!empty) {
        // pas de lot scanne : la pile est du materiel sorti du stock (pris pour une intervention, prete...)
        const std::string out = "Sortir " + nb(stack.iids().size(), "item") + " du stock";
        if (warning_button(out.c_str(), ImVec2(-1, 0)))
          app.stack_out();
        ImGui::SetItemTooltip("Pour une vérif ou un réassort, scannez d'abord l'étiquette d'un lot.\n"
                              "Les items sortis redeviennent normaux s'ils sont scannés à une vérif ;\n"
                              "sinon ils sont comptés comme utilisés au bout d'un mois (ou à leur péremption).");
      } else {
        ImGui::PushStyleColor(ImGuiCol_Text, ImGui::GetStyleColorVec4(ImGuiCol_TextDisabled));
        ImGui::TextWrapped("Scannez l'étiquette clé d'un lot (QR code rangé à l'intérieur du lot) pour y ajouter "
                           "la pile.");
        ImGui::PopStyleColor();
      }

      if (app.privileged()) {
        // actions de gestion sur les items scannes, a part des boutons de la pile
        ImGui::SeparatorText("Items scannés");
        ImGui::BeginDisabled(empty);
        if (button("Vérif du stock", ImVec2(third, 0)))
          app.stock_verif();
        ImGui::SetItemTooltip("Stock non rangé : les items scannés sont déclarés en stock (ceux d'un rangement y restent) ;\n"
                              "les items en stock hors rangement non scannés sont signalés.\n"
                              "Pour un tiroir ou une armoire : scannez son étiquette, comme pour un lot.");
        ImGui::SameLine();
        if (button("En stock", ImVec2(third, 0)))
          app.stack_to_stock();
        ImGui::SetItemTooltip("Remet les items scannés en stock (sortis de leur lot).");
        ImGui::SameLine();
        if (button("Réimprimer", ImVec2(third, 0)))
          reprint(app);
        ImGui::SetItemTooltip("Réimprime l'étiquette de chaque item scanné (étiquette abîmée).");
        ImGui::EndDisabled();
        // paquets fermes scannes : la meme action pour tous, au lieu de « Ouvrir... » sur chaque ligne
        const std::vector< std::string > packs = closed_packs(app);
        if (!packs.empty()) {
          int items = 0;
          for (const ScanEntry &entry : app.stack.entries())
            if (entry.scan.kind == ScanKind::SealedPack && std::find(packs.begin(), packs.end(), entry.scan.id) != packs.end())
              items += static_cast< int >(entry.pack_items.size());
          const std::string label = packs.size() == 1 ? std::string("Ouvrir le paquet fermé scanné")
                                                      : "Ouvrir les " + std::to_string(packs.size()) + " paquets fermés scannés";
          const std::string question = "Ouvrir " + nb(packs.size(), "paquet") + " ? Les étiquettes de leurs "
                                     + nb(items, "item") + " s'affichent en aperçu avant l'impression.";
          ImGui::BeginDisabled(app.opening_packs());
          if (confirm_button(label.c_str(), question.c_str(), "open_packs", ImVec2(-1, 0)))
            app.open_packs(packs);
          ImGui::EndDisabled();
        }
      }
    }

    // paquets fermes de la pile (etiquette du paquet, pas celle de paquet ouvert), dans l'ordre des scans
    static std::vector< std::string > closed_packs(const App &app) {
      std::vector< std::string > packs;
      for (const ScanEntry &entry : app.stack.entries())
        if (entry.scan.kind == ScanKind::SealedPack && entry.state == EntryState::Ok && !entry.duplicate
            && entry.scan.key.empty() && entry.data.is_object() && entry.data["opened"].is_null()
            && std::find(packs.begin(), packs.end(), entry.scan.id) == packs.end())
          packs.push_back(entry.scan.id);
      return packs;
    }

    void reprint(App &app) {
      std::vector< Parameters > labels;
      for (const ScanEntry &entry : app.stack.entries())
        if (entry.scan.kind == ScanKind::Item && entry.state == EntryState::Ok && !entry.duplicate)
          labels.push_back(item_parameters(entry.data));
      if (labels.empty())
        app.notify("Aucun item reconnu à réimprimer.", true);
      else
        app.print_labels(TemplateCategory::Item, labels, "Réimpression");
    }

    std::string manual_;
};

} // namespace

std::unique_ptr< AppWindow > make_scan_window() {
  return std::make_unique< ScanWindow >();
}

} // namespace qrprotec
