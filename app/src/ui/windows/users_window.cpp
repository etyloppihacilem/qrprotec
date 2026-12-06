/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          users_window.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "../../app/labels.hpp"
#include "../unsaved.hpp"
#include "../widgets.hpp"
#include "imgui_stdlib.h"
#include "windows.hpp"
#include "../../core/codes.hpp"
#include "../../inateck/scanner_settings.hpp"

#include <algorithm>
#include <chrono>
#include <functional>

namespace qrprotec {

namespace {

const char *const kRoles[] = { "normal", "chef", "gestion", "admin" };

int role_index(const std::string &role) {
  return role == "admin" ? 3 : role == "gestion" ? 2 : role == "chef" ? 1 : 0;
}

const char *role_label(const std::string &role) {
  return role == "admin" ? "Administrateur" : role == "gestion" ? "Gestion" : role == "chef" ? "Chef" : "Secouriste";
}

// Onglet « Ordinateurs connectes » (poste principal : API locale, ou cle marquee poste sur un back sans kiosk) : un admin cree la cle d'un autre ordinateur et
// son fichier de configuration chiffre, telechargeable pendant 5 minutes par le lien du QR code
// (POST /api/front-configs/), puis revoque, reactive ou supprime les ordinateurs (POST /api/front-configs/NOM/).
void draw_new_computer(App &app, const std::function< void() > &on_created) {
  struct State {
      std::string name;
      std::string password;
      bool        busy    = false;
      bool        exists  = false; // nom deja pris : proposer de remplacer sa cle
      bool        poste   = false; // poste principal (borne avec l'imprimante, back sur une autre machine)
      std::string url;
      std::string shown_password; // genere par le serveur, ou celui saisi
      bool        ca      = false;
      std::string created_name;
      std::chrono::steady_clock::time_point expires;
  };
  static State state;
  if (!app.main_poste()) {
    ImGui::TextWrapped("Seulement depuis le poste principal : cet ordinateur est un simple front distant.");
    return;
  }
  ImGui::TextWrapped("Pour utiliser QRProtec sur un autre ordinateur (bureau, ordinateur portable) relié au même "
                     "serveur : donnez-lui un nom, puis récupérez le fichier de configuration sur cet ordinateur "
                     "grâce au QR code ou au lien affiché, valable 5 minutes.");
  ImGui::SetNextItemWidth(260.0f);
  if (ImGui::InputTextWithHint("Nom de l'ordinateur", "ex. accueil, portable-chef", &state.name))
    state.exists = false;
  help_marker("Lettres sans accents, chiffres, point, tiret ou souligné, sans espace. Il apparaît dans le journal "
              "et dans la liste des ordinateurs (sudo qrprotec-manage frontkey list).");
  ImGui::SetNextItemWidth(260.0f);
  ImGui::InputTextWithHint("Mot de passe du fichier", "vide = choisi automatiquement", &state.password,
                           ImGuiInputTextFlags_Password);
  help_marker("Demandé sur l'autre ordinateur à l'import du fichier. Laissé vide, un mot de passe facile à "
              "recopier est choisi et affiché à côté du QR code. 8 caractères au moins.");
  ImGui::Checkbox("Poste principal", &state.poste);
  help_marker("À cocher pour la borne (kiosk) quand le serveur tourne sur une autre machine : elle imprime les "
              "étiquettes demandées depuis le web ou les autres ordinateurs (« Impressions en attente ») et gère "
              "les ordinateurs connectés, comme le poste du serveur.");
  if (state.exists)
    ImGui::TextColored(ImVec4(0.85f, 0.45f, 0.0f, 1.0f),
                       "Ce nom existe déjà : « Remplacer » lui donne une nouvelle clé, l'ancien fichier ne marchera plus.");
  ImGui::BeginDisabled(state.busy || state.name.empty());
  const bool replace = state.exists && warning_button("Remplacer sa clé");
  if (state.exists)
    ImGui::SameLine();
  if (primary_button("Créer le fichier de configuration") || replace) {
    Json body;
    body["name"]     = state.name;
    body["password"] = state.password;
    body["replace"]  = replace;
    body["poste"]    = state.poste;
    state.busy       = true;
    const std::string typed_password = state.password;
    app.api.post("/api/front-configs/", body, [&app, typed_password, on_created](const ApiResult &result) {
      state.busy = false;
      if (!result.ok) {
        state.exists = result.status == 409;
        if (!state.exists)
          app.notify("Création impossible : " + result.error, true);
        return;
      }
      state.exists         = false;
      state.url            = result.data["url"].str();
      state.shown_password = result.data["password"].str().empty() ? typed_password : result.data["password"].str();
      state.ca             = result.data["ca"].boolean();
      state.created_name   = result.data["name"].str();
      state.expires        = std::chrono::steady_clock::now() + std::chrono::seconds(result.data["seconds"].integer(300));
      state.password.clear();
      state.name.clear();
      state.poste = false;
      app.notify("Ordinateur « " + state.created_name + " » ajouté : fichier téléchargeable pendant 5 minutes.");
      on_created();
    });
  }
  ImGui::EndDisabled();

  if (state.url.empty())
    return;
  const auto left = std::chrono::duration_cast< std::chrono::seconds >(state.expires - std::chrono::steady_clock::now());
  ImGui::Separator();
  if (left.count() <= 0) {
    ImGui::TextDisabled("Le lien du fichier de « %s » a expiré. L'ordinateur reste autorisé ; pour un nouveau fichier, "
                        "recréez-le avec le même nom (Remplacer sa clé).", state.created_name.c_str());
    if (button("Masquer"))
      state.url.clear();
    return;
  }
  const bool side_by_side = ImGui::GetContentRegionAvail().x > 560.0f;
  ImGui::BeginGroup();
  draw_qr(state.url, 220.0f);
  ImGui::EndGroup();
  if (side_by_side)
    ImGui::SameLine();
  ImGui::BeginGroup();
  ImGui::Text("Fichier de « %s » : encore %d:%02d", state.created_name.c_str(), static_cast< int >(left.count() / 60),
              static_cast< int >(left.count() % 60));
  ImGui::Text("Mot de passe :");
  ImGui::SetWindowFontScale(1.6f);
  ImGui::TextUnformatted(state.shown_password.c_str());
  ImGui::SetWindowFontScale(1.0f);
  ImGui::TextWrapped("Sur l'autre ordinateur :\n"
                     "1. Téléchargez le fichier : tapez l'adresse ci-dessous dans son navigateur (ou scannez le QR "
                     "code, s'il a une caméra).\n"
                     "2. Ouvrez QRProtec, cliquez sur « API hors ligne » en haut à droite, puis « Choisir le fichier… » "
                     "(il est dans Téléchargements).\n"
                     "3. Tapez le mot de passe ci-dessus, puis « Importer ».");
  std::string link = state.url;
  ImGui::SetNextItemWidth(-1.0f);
  ImGui::InputText("##front_config_url", &link, ImGuiInputTextFlags_ReadOnly);
  if (state.ca)
    ImGui::TextDisabled("Le certificat du serveur est inclus dans le fichier.");
  if (button("Masquer le QR code"))
    state.url.clear();
  ImGui::EndGroup();
}

// Gestion des secouristes : creation, droits, renouvellement des badges (valables un an), et onglet des ordinateurs
// connectes au serveur (fronts distants).
class UsersWindow final : public AppWindow {
  public:
    UsersWindow() : AppWindow("users", "Utilisateurs", true, true) {
      admin_only  = true;
      saved_form_ = form_body(); // formulaire vide de l'ouverture (Secouriste, droits normaux) : rien de modifie
    }

    void on_open(App &app) override {
      app.refresh_users();
      load_computers(app);
      load_guests(app);
    }

    void reset_view(App &) override { select(Json()); }

    UnsavedChanges unsaved_changes(App &app) override { return unsaved_user(app); }

    void draw(App &app) override {
      if (ImGui::BeginTabBar("users_tabs")) {
        if (tab_item("Secouristes")) {
          draw_users(app);
          ImGui::EndTabItem();
        }
        if (tab_item("Cartes d'invités")) {
          draw_guests(app);
          ImGui::EndTabItem();
        }
        if (tab_item("Ordinateurs connectés")) {
          draw_computers(app);
          ImGui::EndTabItem();
        }
        ImGui::EndTabBar();
      }
    }

  private:
    Json computers_;
    bool computers_loading_ = false;
    // Cartes d'invites (GET/POST /api/users/guests/) : imprimees a l'avance, sans nom
    Json guests_;
    bool guests_loading_  = false;
    bool guests_creating_ = false;
    int  guest_count_     = 3;
    int  guest_hours_     = 48; // duree de la prochaine carte : celle des Regles du serveur, au chargement
    std::string guest_edit_;    // carte dont on change la duree, ou qu'on reactive
    int  guest_edit_hours_ = 48;
    bool guest_new_card_   = true; // reactivation : carte a son nom a imprimer
    std::string guest_comment_;      // commentaire des prochaines cartes (« rangées dans le VPS au cas où »)
    std::string guest_edit_comment_; // commentaire de la carte guest_edit_ en cours de modification

    // Reprise du numero d'une carte jamais activee, ou nouvelle periode pour un invite qui revient : la carte a
    // imprimer (nouvelle cle) s'affiche en apercu
    void guest_action(App &app, const std::string &matricule, const Json &body, const std::string &done) {
      app.api.post("/api/users/guests/" + url_encode(matricule) + "/", body, [this, &app, done](const ApiResult &result) {
        app.notify(result.ok ? done : result.error, !result.ok);
        if (result.ok && !result.data["badge_url"].str().empty())
          app.preview_labels(TemplateCategory::GuestCard, { guest_card_parameters(result.data) },
                             "Carte d'invité " + result.data["matricule"].str());
        load_guests(app);
      });
    }

    void load_guests(App &app) {
      guests_loading_ = true;
      app.api.get("/api/users/guests/", [this, &app](const ApiResult &result) {
        guests_loading_ = false;
        if (!result.ok) {
          app.notify("Cartes d'invités : " + result.error, true);
          return;
        }
        guests_      = result.data["cards"];
        guest_hours_ = static_cast< int >(result.data["hours"].integer(guest_hours_));
      });
    }

    void patch_guest(App &app, const std::string &matricule, const Json &body, const std::string &done) {
      app.api.patch("/api/users/" + url_encode(matricule) + "/", body, [this, &app, done](const ApiResult &result) {
        app.notify(result.ok ? done : result.error, !result.ok);
        load_guests(app);
      });
    }

    static std::string guest_when(const Json &card, const Date &today) {
      const std::string state = card["state"].str();
      if (state == "active")
        return "jusqu'au " + relative_datetime(card["expires"].str(), today);
      if (state == "unused")
        return card["activate_before"].is_null()
                 ? "à utiliser avant le " + display_date(card["key_expires"])
                 : "à activer avant " + relative_datetime(card["activate_before"].str(), today);
      if (state == "expired")
        return "le " + relative_datetime(card["expires"].str(), today);
      return "";
    }

    void draw_guests(App &app) {
      ImGui::TextWrapped("Pour les secouristes d'une autre antenne sans compte : imprimez quelques cartes à l'avance "
                         "et laissez-les aux équipes. L'invité scanne la carte, donne son nom et son prénom à la première "
                         "connexion, avec son antenne ; elle vaut ensuite la durée choisie. Rôle secouriste, sans code "
                         "PIN. Une carte se désactive à tout moment, même déjà activée (l'invité est déconnecté). Le "
                         "numéro d'une carte jamais activée se reprend ; un invité qui revient se réactive, avec une "
                         "carte à son nom si besoin.");
      ImGui::SeparatorText("Nouvelles cartes");
      ImGui::SetNextItemWidth(120.0f);
      ImGui::InputInt("Nombre de cartes", &guest_count_);
      guest_count_ = std::clamp(guest_count_, 1, 20);
      ImGui::SetNextItemWidth(120.0f);
      ImGui::InputInt("Durée (heures)", &guest_hours_, 12, 24);
      guest_hours_ = std::clamp(guest_hours_, 1, 720);
      help_marker("Durée de validité après la première connexion. Par défaut, celle de Réglages > Règles du serveur "
                  "(48h) ; elle se change aussi carte par carte ci-dessous.");
      ImGui::SetNextItemWidth(360.0f);
      input_limited("Commentaire", guest_comment_, 120, "facultatif, ex. rangées dans le VPS au cas où");
      help_marker("Note pour les admins, la même pour toutes les cartes créées ici : où elles sont rangées, pour qui... "
                  "L'invité ne la voit pas. Elle se change aussi carte par carte ci-dessous.");
      ImGui::BeginDisabled(guests_creating_);
      if (primary_button("Créer et voir les cartes")) {
        Json body;
        body["count"]       = guest_count_;
        body["guest_hours"] = guest_hours_;
        body["comment"]     = guest_comment_;
        guests_creating_    = true;
        app.api.post("/api/users/guests/", body, [this, &app](const ApiResult &result) {
          guests_creating_ = false;
          if (!result.ok) {
            app.notify(result.error, true);
            return;
          }
          std::vector< Parameters > labels;
          for (const Json &card : result.data["cards"].items())
            labels.push_back(guest_card_parameters(card));
          app.notify(labels.size() > 1 ? std::to_string(labels.size()) + " cartes d'invités créées."
                                       : "Carte d'invité créée.");
          app.preview_labels(TemplateCategory::GuestCard, labels, "Cartes d'invités");
          guest_comment_.clear();
          load_guests(app);
        });
      }
      ImGui::EndDisabled();
      ImGui::SameLine();
      ImGui::TextDisabled("Leur clé n'est affichée qu'à la création : imprimez-les tout de suite.");

      ImGui::SeparatorText("Cartes");
      ImGui::BeginDisabled(guests_loading_);
      if (button("Rafraîchir##guests"))
        load_guests(app);
      ImGui::EndDisabled();
      if (guests_.size() == 0) {
        ImGui::TextDisabled("Aucune carte d'invité.");
        return;
      }
      const Date today = app.today();
      if (!ImGui::BeginTable("guests", 5, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY))
        return;
      ImGui::TableSetupScrollFreeze(0, 1);
      ImGui::TableSetupColumn("Carte", ImGuiTableColumnFlags_WidthStretch, 1.2f);
      ImGui::TableSetupColumn("Invité", ImGuiTableColumnFlags_WidthStretch, 1.2f);
      ImGui::TableSetupColumn("État", ImGuiTableColumnFlags_WidthStretch, 1.4f);
      ImGui::TableSetupColumn("Créée par", ImGuiTableColumnFlags_WidthStretch, 1.2f);
      ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, 230.0f);
      ImGui::TableHeadersRow();
      for (const Json &card : guests_.items()) {
        const std::string matricule = card["matricule"].str();
        const std::string state     = card["state"].str();
        ImGui::PushID(matricule.c_str());
        ImGui::TableNextRow();
        if (state == "active")
          row_color(colors::green, 0.25f);
        else if (state != "unused")
          row_color(colors::grey, 0.35f);
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(matricule.c_str());
        if (const std::string comment = card["comment"].str(); !comment.empty()) {
          ImGui::PushTextWrapPos(0.0f);
          ImGui::TextDisabled("%s", comment.c_str());
          ImGui::PopTextWrapPos();
        }
        ImGui::TableNextColumn();
        if (card["name"].str().empty())
          ImGui::TextDisabled("(nom à la 1re connexion)");
        else
          ImGui::TextUnformatted(card["name"].str().c_str());
        if (!card["antenna"].str().empty())
          ImGui::TextDisabled("Antenne %s", card["antenna"].str().c_str());
        ImGui::TableNextColumn();
        const std::string when = guest_when(card, today);
        ImGui::Text("%s%s%s", card["state_label"].str().c_str(), when.empty() ? "" : ", ", when.c_str());
        ImGui::TextDisabled("%dh après la 1re connexion", static_cast< int >(card["hours"].integer(48)));
        ImGui::TableNextColumn();
        ImGui::TextUnformatted(card["created_by"].str("-").c_str());
        ImGui::TextDisabled("%s", relative_datetime(card["created"].str(), today, false, true).c_str());
        ImGui::TableNextColumn();
        const bool activated = !card["activated"].is_null();
        if (!activated && state != "unused") { // jamais activee : son numero se reprend pour une nouvelle carte
          if (small_button("Reprendre le numéro")) {
            Json body;
            body["action"] = "reuse";
            guest_action(app, matricule, body, "Numéro repris : imprimez la nouvelle carte, l'ancienne ne marche plus.");
          }
          if (ImGui::IsItemHovered())
            ImGui::SetTooltip("Carte jamais activée : nouvelle carte sous ce numéro (rien dans l'historique ne le porte).");
        } else if (activated && state != "active") { // invite qui revient : nouvelle periode, historique garde
          if (small_button("Réactiver…")) {
            guest_edit_       = matricule;
            guest_edit_hours_ = static_cast< int >(card["hours"].integer(48));
            guest_new_card_   = true;
            ImGui::OpenPopup("guest_reactivate");
          }
        }
        if (ImGui::BeginPopup("guest_reactivate")) {
          ImGui::TextUnformatted("Nouvelle période à partir de maintenant");
          ImGui::SetNextItemWidth(120.0f);
          ImGui::InputInt("heures", &guest_edit_hours_, 12, 24);
          guest_edit_hours_ = std::clamp(guest_edit_hours_, 1, 720);
          ImGui::Checkbox("Imprimer une carte à son nom", &guest_new_card_);
          help_marker("Nouvelle carte avec son nom, son prénom et la mention invité ; l'ancienne ne marchera plus. "
                      "Décochée, il garde sa carte.");
          if (primary_button("Réactiver")) {
            Json body;
            body["action"]      = "reactivate";
            body["guest_hours"] = guest_edit_hours_;
            body["new_card"]    = guest_new_card_;
            guest_action(app, guest_edit_, body, "Carte réactivée pour " + std::to_string(guest_edit_hours_) + "h.");
            ImGui::CloseCurrentPopup();
          }
          ImGui::SameLine();
          if (button("Annuler"))
            ImGui::CloseCurrentPopup();
          ImGui::EndPopup();
        }
        if (state == "active" || state == "unused") {
          if (confirm_button("Désactiver",
                             state == "active" ? "Désactiver cette carte ? L'invité est déconnecté tout de suite."
                                               : "Désactiver cette carte ? Elle ne marchera plus.",
                             "disable_guest")) {
            Json body;
            body["active"] = false;
            patch_guest(app, matricule, body, "Carte désactivée.");
          }
        }
        if (state == "active" || state == "unused") {
          ImGui::SameLine();
          if (small_button("Durée…")) {
            guest_edit_       = matricule;
            guest_edit_hours_ = static_cast< int >(card["hours"].integer(48));
            ImGui::OpenPopup("guest_hours");
          }
        }
        if (small_button(card["comment"].str().empty() ? "Commentaire…" : "Modifier le commentaire…")) {
          guest_edit_         = matricule;
          guest_edit_comment_ = card["comment"].str();
          ImGui::OpenPopup("guest_comment");
        }
        if (ImGui::BeginPopup("guest_comment")) {
          ImGui::TextUnformatted("Commentaire de la carte (vide : effacé)");
          ImGui::SetNextItemWidth(360.0f);
          if (ImGui::IsWindowAppearing())
            ImGui::SetKeyboardFocusHere();
          input_limited("##guest_comment", guest_edit_comment_, 120, "ex. rangée dans le VPS au cas où");
          if (primary_button("Enregistrer")) {
            Json body;
            body["comment"] = guest_edit_comment_;
            patch_guest(app, guest_edit_, body,
                        guest_edit_comment_.empty() ? "Commentaire effacé." : "Commentaire enregistré.");
            ImGui::CloseCurrentPopup();
          }
          ImGui::SameLine();
          if (button("Annuler"))
            ImGui::CloseCurrentPopup();
          ImGui::EndPopup();
        }
        if (ImGui::BeginPopup("guest_hours")) {
          ImGui::SetNextItemWidth(120.0f);
          ImGui::InputInt("heures après la 1re connexion", &guest_edit_hours_, 12, 24);
          guest_edit_hours_ = std::clamp(guest_edit_hours_, 1, 720);
          if (primary_button("Enregistrer")) {
            Json body;
            body["guest_hours"] = guest_edit_hours_;
            patch_guest(app, guest_edit_, body, "Durée de la carte enregistrée.");
            ImGui::CloseCurrentPopup();
          }
          ImGui::SameLine();
          if (button("Annuler"))
            ImGui::CloseCurrentPopup();
          ImGui::EndPopup();
        }
        ImGui::PopID();
      }
      ImGui::EndTable();
    }

    void load_computers(App &app) {
      if (!app.main_poste())
        return; // simple front distant : l'API refuse, rien a lister
      computers_loading_ = true;
      app.api.get("/api/front-configs/", [this, &app](const ApiResult &result) {
        computers_loading_ = false;
        if (!result.ok) {
          app.notify("Ordinateurs connectés : " + result.error, true);
          return;
        }
        computers_ = result.data["fronts"];
      });
    }

    void computer_action(App &app, const std::string &name, const char *action) {
      Json body;
      body["action"] = action;
      app.api.post("/api/front-configs/" + name + "/", body, [this, &app](const ApiResult &result) {
        if (!result.ok)
          app.notify("Impossible : " + result.error, true);
        load_computers(app);
      });
    }

    void draw_computers(App &app) {
      if (!app.main_poste()) {
        ImGui::TextWrapped("Les ordinateurs se gèrent depuis le poste principal : cet ordinateur est un simple "
                           "front distant.");
        return;
      }
      // liste en haut, creation en dessous : toute la largeur pour le QR code et ses explications
      ImGui::BeginChild("computers_list", ImVec2(0, std::max(160.0f, ImGui::GetContentRegionAvail().y * 0.35f)),
                        ImGuiChildFlags_Borders);
      ImGui::BeginDisabled(computers_loading_);
      if (button("Rafraîchir"))
        load_computers(app);
      ImGui::EndDisabled();
      const Date today = app.today();
      if (computers_.size() == 0)
        ImGui::TextDisabled("Aucun autre ordinateur connecté au serveur.");
      else if (ImGui::BeginTable("computers", 4,
                                 ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY)) {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("Ordinateur", ImGuiTableColumnFlags_WidthStretch, 1.0f);
        ImGui::TableSetupColumn("État", ImGuiTableColumnFlags_WidthStretch, 1.0f);
        ImGui::TableSetupColumn("Dernière connexion", ImGuiTableColumnFlags_WidthStretch, 1.0f);
        ImGui::TableSetupColumn("", ImGuiTableColumnFlags_WidthFixed, 230.0f);
        ImGui::TableHeadersRow();
        for (const Json &front : computers_.items()) {
          const std::string name    = front["name"].str();
          const bool        revoked = front["revoked"].boolean();
          ImGui::PushID(name.c_str());
          ImGui::TableNextRow();
          if (revoked)
            row_color(colors::grey, 0.35f);
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(name.c_str());
          ImGui::TableNextColumn();
          const bool poste     = front["poste"].boolean();
          const bool this_one  = front["self"].boolean(); // cet ordinateur : ne se coupe pas lui-meme l'acces
          if (revoked)
            ImGui::TextDisabled("Révoqué");
          else if (front["download_pending"].boolean())
            ImGui::TextUnformatted("Fichier à télécharger");
          else
            ImGui::TextUnformatted(poste ? "Poste principal" : "Autorisé");
          if (this_one) {
            ImGui::SameLine();
            ImGui::TextDisabled("(cet ordinateur)");
          }
          ImGui::TableNextColumn();
          if (front["last_used"].is_null()) {
            ImGui::TextDisabled("jamais");
          } else {
            ImGui::TextUnformatted(relative_datetime(front["last_used"].str(), today).c_str());
            if (!front["last_address"].str().empty() && ImGui::IsItemHovered())
              ImGui::SetTooltip("Depuis %s", front["last_address"].str().c_str());
          }
          ImGui::TableNextColumn();
          if (revoked) {
            if (small_button("Réactiver"))
              computer_action(app, name, "restore");
            ImGui::SameLine();
            if (confirm_button("Supprimer", ("Supprimer « " + name + " » ? Il faudra lui refaire un fichier.").c_str(),
                               "delete_computer"))
              computer_action(app, name, "delete");
          } else if (this_one) {
            ImGui::TextDisabled("—");
          } else {
            if (small_button(poste ? "Simple front" : "Poste principal"))
              computer_action(app, name, poste ? "unposte" : "poste");
            if (ImGui::IsItemHovered())
              ImGui::SetTooltip(poste ? "Retirer les droits de poste principal (impressions en attente, ordinateurs)"
                                      : "Borne avec l'imprimante quand le serveur est sur une autre machine : "
                                        "impressions en attente et gestion des ordinateurs");
            ImGui::SameLine();
            if (confirm_button("Révoquer",
                               ("Révoquer « " + name + " » ? Il n'aura plus accès au serveur, tout de suite.").c_str(),
                               "revoke_computer"))
              computer_action(app, name, "revoke");
          }
          ImGui::PopID();
        }
        ImGui::EndTable();
      }
      ImGui::EndChild();
      ImGui::BeginChild("computer_new", ImVec2(0, 0), ImGuiChildFlags_Borders);
      ImGui::SeparatorText("Connecter un nouvel ordinateur");
      draw_new_computer(app, [this, &app]() { load_computers(app); });
      ImGui::EndChild();
    }

    void draw_users(App &app) {
      if (seen_users_version_ != app.catalog.users_version) {
        seen_users_version_ = app.catalog.users_version;
        for (const Json &user : app.catalog.users.items())
          if (!selected_.empty() && user["matricule"].str() == selected_) {
            if (unsaved_user(app).empty())
              select(user); // fiche mise a jour avec la liste
            else
              user_ = user; // saisie en cours gardee, le reste de la fiche (PIN, reglages) a jour
          }
      }
      ImGui::BeginChild("users_list", ImVec2(ImGui::GetContentRegionAvail().x * 0.55f, 0), ImGuiChildFlags_Borders);
      if (button("Rafraîchir"))
        app.refresh_users();
      ImGui::SameLine();
      if (button("Nouvel utilisateur"))
        app.leave_form(unsaved_user(app), [this] { select(Json()); });
      const Date today = app.today();
      if (ImGui::BeginTable("users", 5, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY)) {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("Matricule", ImGuiTableColumnFlags_WidthFixed, 80.0f);
        ImGui::TableSetupColumn("Nom", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableSetupColumn("Rôle", ImGuiTableColumnFlags_WidthFixed, 110.0f);
        ImGui::TableSetupColumn("Droits", ImGuiTableColumnFlags_WidthFixed, 100.0f);
        ImGui::TableSetupColumn("Badge", ImGuiTableColumnFlags_WidthFixed, 95.0f);
        ImGui::TableHeadersRow();
        for (const Json &user : app.catalog.users.items()) {
          const std::string matricule = user["matricule"].str();
          const auto        expires   = Date::parse(user["key_expires"].str());
          // passkey : elle remplace la carte, plus de renouvellement annuel (ni rouge ni orange a l'expiration)
          const bool passkey = user["passkeys"].integer() > 0;
          ImGui::TableNextRow();
          if (!user["active"].boolean(true))
            row_color(colors::grey, 0.35f);
          else if (!passkey && (!expires || *expires < today))
            row_color(colors::red, 0.35f);
          else if (!passkey && *expires < today.plus_days(30))
            row_color(colors::orange, 0.3f);
          ImGui::TableNextColumn();
          if (ImGui::Selectable(matricule.c_str(), selected_ == matricule, ImGuiSelectableFlags_SpanAllColumns)
              && selected_ != matricule)
            app.leave_form(unsaved_user(app), [this, user] { select(user); });
          ImGui::TableNextColumn();
          ImGui::Text("%s %s", user["prenom"].str().c_str(), user["nom"].str().c_str());
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(user["fonction"].str().c_str());
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(role_label(user["role"].str(user["privileged"].boolean() ? "admin" : "normal")));
          ImGui::TableNextColumn();
          if (passkey)
            ImGui::TextUnformatted("passkey");
          else
            ImGui::TextUnformatted(expires ? expires->display().c_str() : "-");
        }
        ImGui::EndTable();
      }
      ImGui::EndChild();
      ImGui::SameLine();
      ImGui::BeginChild("user_form", ImVec2(0, 0), ImGuiChildFlags_Borders);
      draw_form(app);
      ImGui::EndChild();
    }

  private:
    void select(const Json &user) {
      pin_.clear();
      if (user["matricule"].str() != selected_) { // autre utilisateur : son historique des connexions sera recharge
        logins_         = Json::array();
        logins_for_.clear();
        logins_loading_ = false;
        logins_more_    = false;
      }
      selected_   = user["matricule"].str();
      user_       = user;
      matricule_  = selected_;
      nom_        = user["nom"].str();
      prenom_     = user["prenom"].str();
      fonction_   = user["fonction"].str(selected_.empty() ? "Secouriste" : "");
      role_       = role_index(user["role"].str(user["privileged"].boolean() ? "admin" : "normal"));
      active_     = user["active"].boolean(true);
      contact_    = user["pin_contact"].str();
      default_contact_ = user["default_contact"].boolean();
      saved_form_      = form_body();
    }

    // Champs de la fiche tels qu'envoyes (sans le PIN) : compares a ceux de l'utilisateur choisi
    Json form_body() const {
      Json body;
      if (selected_.empty())
        body["matricule"] = matricule_;
      body["nom"]             = nom_;
      body["prenom"]          = prenom_;
      body["fonction"]        = fonction_;
      body["role"]            = kRoles[role_];
      body["pin_contact"]     = contact_;
      body["default_contact"] = default_contact_ && kRoles[role_] == std::string("admin");
      if (!selected_.empty())
        body["active"] = active_;
      return body;
    }

    // Fiche modifiee (ou nouvel utilisateur commence) pas encore enregistree
    UnsavedChanges unsaved_user(App &app) {
      UnsavedChanges unsaved;
      ChangeList     list;
      const Json     body = form_body();
      list.json(saved_form_, body,
                { { "matricule", "Matricule" }, { "nom", "Nom" }, { "prenom", "Prénom" }, { "fonction", "Rôle" },
                  { "role", "Droits" }, { "pin_contact", "Admin à contacter" },
                  { "default_contact", "Admin à contacter par défaut" }, { "active", "Compte actif" } });
      if (!pin_.empty() && selected_.empty()) // utilisateur existant : PIN a part (« Définir le PIN »)
        list.add("Code PIN saisi");
      unsaved.changes = std::move(list.lines);
      if (unsaved.empty())
        return unsaved;
      const bool creating = selected_.empty();
      unsaved.subject     = creating ? std::string("Le nouvel utilisateur")
                                     : "L'utilisateur " + user_["prenom"].str() + " " + user_["nom"].str();
      unsaved.save_label  = creating ? "Créer l'utilisateur" : "Enregistrer";
      if (creating && !pin_.empty() && !new_pin_valid(pin_))
        unsaved.problem = "le PIN doit comporter au moins 6 chiffres.";
      else if (creating && (matricule_.empty() || nom_.empty() || prenom_.empty()))
        unsaved.problem = "matricule, prénom et nom obligatoires.";
      unsaved.save    = [this, &app](SaveDone done) { save_user(app, std::move(done)); };
      unsaved.discard = [this] { select(user_); };
      return unsaved;
    }

    // Creation (badge affiche ensuite) ou enregistrement de la fiche ; done(ok) a la reponse
    void save_user(App &app, SaveDone done = {}) {
      Json body = form_body();
      if (selected_.empty()) {
        if (!pin_.empty())
          body["pin"] = pin_;
        pin_.clear();
        app.api.post("/api/users/", body, [this, &app, done](const ApiResult &result) {
          if (!result.ok) {
            app.notify(result.error, true);
            if (done)
              done(false);
            return;
          }
          app.notify("Utilisateur créé.");
          app.preview_labels(TemplateCategory::User, { user_parameters(result.data) },
                             "Badge de " + result.data["prenom"].str() + " " + result.data["nom"].str());
          select(result.data);
          app.refresh_users();
          if (done)
            done(true);
        });
        return;
      }
      app.api.patch("/api/users/" + url_encode(selected_) + "/", body, [this, &app, done](const ApiResult &result) {
        app.notify(result.ok ? "Utilisateur enregistré." : result.error, !result.ok);
        if (result.ok)
          select(result.data);
        app.refresh_users();
        if (done)
          done(result.ok);
      });
    }

    // Admin a prevenir si le PIN de cet utilisateur se bloque (affiche sur le telephone avec le lien de deblocage)
    // Types de notifications web que l'utilisateur peut recevoir (selon son role) : decocher en coupe un pour lui,
    // sur tous ses appareils. Il choisit ensuite les siens dans le front web (menu > Notifications).
    void draw_notifications(App &app) {
      ImGui::SeparatorText("Notifications web");
      const Json &types = user_["push_types"];
      if (types.size() == 0) {
        ImGui::TextDisabled("Réservées aux rôles gestion et admin.");
        return;
      }
      const int devices = user_["push_devices"].integer();
      if (devices == 0)
        ImGui::TextDisabled("Aucun appareil abonné.");
      else
        ImGui::Text("%d appareil%s abonné%s.", devices, devices > 1 ? "s" : "", devices > 1 ? "s" : "");
      help_marker("Types de notifications permis à cet utilisateur. Il choisit ensuite les siens, appareil par "
                  "appareil, dans le front web (menu > Notifications).");
      for (std::size_t i = 0; i < types.size(); ++i) {
        bool enabled = types[i]["enabled"].boolean();
        if (!ImGui::Checkbox(types[i]["label"].str().c_str(), &enabled))
          continue;
        Json disabled = Json::array();
        for (std::size_t j = 0; j < types.size(); ++j) {
          const bool on = j == i ? enabled : types[j]["enabled"].boolean();
          if (!on)
            disabled.push_back(Json(types[j]["type"].str()));
        }
        Json body;
        body["push_disabled"] = disabled;
        app.api.patch("/api/users/" + url_encode(selected_) + "/", body, [this, &app](const ApiResult &result) {
          if (!result.ok) {
            app.notify(result.error, true);
            return;
          }
          select(result.data);
          app.refresh_users();
        });
      }
    }

    // Passkeys du front web (connexion sans carte ni PIN depuis son telephone) : tant qu'il en a une, la connexion par
    // nom et PIN lui est refusee, la carte reste valable. Les supprimer (telephone perdu ou change) retablit le nom et
    // le PIN.
    void draw_passkeys(App &app) {
      const int count = static_cast< int >(user_["passkeys"].integer());
      if (count == 0)
        return;
      ImGui::SeparatorText("Passkeys");
      ImGui::Text("%d passkey%s : connexion par nom et PIN désactivée sur le web (au poste et avec la carte, ça marche).", count, count > 1 ? "s" : "");
      if (confirm_button(count > 1 ? "Supprimer les passkeys" : "Supprimer la passkey",
                         "Il se connectera de nouveau au web avec sa carte, ou son nom et son PIN. Continuer ?",
                         "passkeys_delete")) {
        Json body;
        body["delete_passkeys"] = Json(true);
        patch_user(app, body, "Passkeys supprimées : connexion par nom et PIN rétablie.");
      }
      help_marker("Créées par l'utilisateur sur son téléphone, dans le front web. Elles remplacent le nom et le PIN ; "
                  "les supprimer si le téléphone est perdu ou changé.");
    }

    // Appareils connectes au front web (sessions liees a l'appareil) : un telephone perdu se deconnecte d'ici, sans
    // renouveler la carte.
    void draw_web_sessions(App &app) {
      const int count = static_cast< int >(user_["web_sessions"].integer());
      if (count == 0)
        return;
      ImGui::SeparatorText("Connexions au web");
      ImGui::Text("Connecté au web sur %d appareil%s.", count, count > 1 ? "s" : "");
      if (confirm_button("Déconnecter du web", "Il devra se reconnecter au web sur tous ses appareils. Continuer ?",
                         "web_sessions_logout")) {
        Json body;
        body["logout_web"] = Json(true);
        patch_user(app, body, "Déconnecté du web sur tous ses appareils.");
      }
      help_marker("Téléphone perdu ou prêté : le déconnecter du web sans renouveler sa carte. Le poste n'est pas "
                  "concerné. Il peut aussi le faire lui-même dans les réglages du web (Appareils connectés).");
    }

    // Reglages personnels de l'utilisateur (ceux qu'il regle lui-meme au poste ou dans le ⚙ du web) : un admin les
    // modifie ici pour lui, par exemple pour remettre un message qu'il a choisi de ne plus afficher.
    void draw_user_settings(App &app) {
      ImGui::SeparatorText("Réglages de l'utilisateur");
      const Json &volume_value = user_["scanner_volume"];
      const ScannerSettingInfo volume_info = scanner_setting_info(1001, "volume");
      const char *default_label = "Volume par défaut du serveur";
      std::string preview = default_label;
      if (volume_value.is_number()) {
        preview = "Valeur " + std::to_string(volume_value.integer());
        for (const ScannerSettingOption &option : volume_info.options)
          if (option.value == volume_value.integer())
            preview = option.label;
      }
      ImGui::SetNextItemWidth(260.0f);
      if (ImGui::BeginCombo("Volume de la douchette", preview.c_str())) {
        if (ImGui::Selectable(default_label, !volume_value.is_number()) && volume_value.is_number()) {
          Json body;
          body["scanner_volume"] = Json();
          patch_user(app, body, "Volume de la douchette : celui du serveur.");
        }
        for (const ScannerSettingOption &option : volume_info.options) {
          const bool current = volume_value.is_number() && option.value == volume_value.integer();
          if (!ImGui::Selectable(option.label, current) || current)
            continue;
          Json body;
          body["scanner_volume"] = option.value;
          patch_user(app, body, "Volume de la douchette enregistré.");
        }
        ImGui::EndCombo();
      }
      help_marker("Repris à chacune de ses connexions sur un poste. Il le change aussi lui-même avec la douchette "
                  "connectée ; par défaut, le volume choisi dans Réglages > Règles du serveur.");
      // reglages du front web (⚙ Reglages), qu'il change aussi lui-meme : une case chacun, d'apres le serveur
      const Json &prefs = user_["web_prefs_list"];
      if (prefs.size() > 0) {
        ImGui::TextDisabled("Front web");
        help_marker("Réglages que l'utilisateur choisit aussi lui-même dans le front web (⚙ Réglages). Décocher "
                    "« Explication de la vérif masquée » lui réaffiche l'explication au début de sa prochaine vérif.");
      }
      for (std::size_t i = 0; i < prefs.size(); ++i) {
        bool value = prefs[i]["value"].boolean();
        if (!ImGui::Checkbox(prefs[i]["label"].str().c_str(), &value))
          continue;
        Json changed = Json::object();
        changed[prefs[i]["name"].str()] = Json(value);
        Json body;
        body["web_prefs"] = changed;
        patch_user(app, body, "Réglage enregistré.");
      }
    }

    // Modification immediate d'un reglage de l'utilisateur affiche (fiche mise a jour avec la reponse)
    void patch_user(App &app, const Json &body, const std::string &done) {
      app.api.patch("/api/users/" + url_encode(selected_) + "/", body, [this, &app, done](const ApiResult &result) {
        app.notify(result.ok ? done : result.error, !result.ok);
        if (result.ok)
          select(result.data);
        app.refresh_users();
      });
    }

    void draw_contact(App &app) {
      // sans admin choisi : l'admin a contacter par defaut (case cochee dans la fiche d'un administrateur)
      std::string fallback = "(aucun : un administrateur)";
      for (const Json &user : app.catalog.users.items())
        if (user["default_contact"].boolean() && user["active"].boolean(true) && user["matricule"].str() != selected_)
          fallback = "(par défaut : " + user["prenom"].str() + " " + user["nom"].str() + ")";
      std::string preview = fallback;
      for (const Json &user : app.catalog.users.items())
        if (user["matricule"].str() == contact_)
          preview = user["prenom"].str() + " " + user["nom"].str();
      ImGui::SetNextItemWidth(260.0f);
      if (ImGui::BeginCombo("Admin à contacter", preview.c_str())) {
        if (ImGui::Selectable(fallback.c_str(), contact_.empty()))
          contact_.clear();
        for (const Json &user : app.catalog.users.items()) {
          const std::string matricule = user["matricule"].str();
          if (user["role"].str() != "admin" || !user["active"].boolean(true) || matricule == selected_)
            continue;
          const std::string label = user["prenom"].str() + " " + user["nom"].str() + " (" + matricule + ")";
          if (ImGui::Selectable(label.c_str(), contact_ == matricule))
            contact_ = matricule;
        }
        ImGui::EndCombo();
      }
      help_marker("Si le PIN est bloqué après trop d'essais, le téléphone affiche un lien de déblocage (et son QR "
                  "code) à envoyer à cet administrateur. Sans choix, c'est l'admin à contacter par défaut.");
      if (kRoles[role_] != std::string("admin"))
        return;
      ImGui::Checkbox("Admin à contacter par défaut", &default_contact_);
      help_marker("Proposé à tous les utilisateurs qui n'ont pas d'admin à contacter choisi, à la place de « un "
                  "administrateur ». Un seul admin par défaut : cocher cette case la décoche chez l'ancien.");
    }

    void draw_form(App &app) {
      const bool creating = selected_.empty();
      ImGui::SeparatorText(creating ? "Nouvel utilisateur" : "Utilisateur");
      ImGui::BeginDisabled(!creating);
      input_limited("Matricule", matricule_, 16, nullptr, ImGuiInputTextFlags_CharsNoBlank);
      ImGui::EndDisabled();
      input_limited("Prénom", prenom_, 32);
      input_limited("Nom", nom_, 32);
      input_limited("Rôle", fonction_, 32, "Secouriste");
      help_marker("Rôle dans l'équipe, par exemple l'autorité, l'OPÉ, le TECH. Purement indicatif : les droits "
                  "se choisissent juste en dessous. Laissé vide, c'est « Secouriste ».");
      ImGui::SetNextItemWidth(220.0f);
      ImGui::Combo("Droits", &role_, "Secouriste\0Chef\0Gestion\0Administrateur\0");
      help_marker("Secouriste : vérifs et scans, départs en poste. Chef : prévoit des départs (date, secouristes, "
                  "matériel) et crée des départs urgents, sans rien gérer dans la TECH. Gestion : mode privilégié (stocks, inventaire, lots, étiquettes) et "
                  "état des stocks sur le téléphone, sans les Réglages ni les Utilisateurs. Administrateur : tout.");
      if (!creating)
        ImGui::Checkbox("Compte actif", &active_);
      const ImGuiInputTextFlags pin_flags = ImGuiInputTextFlags_Password | ImGuiInputTextFlags_CharsDecimal;
      ImGui::SetNextItemWidth(160.0f);
      input_limited(creating ? "Code PIN" : "Nouveau PIN", pin_, static_cast< int >(kPinMaxLength), "6 chiffres ou plus",
                    pin_flags);
      help_marker("Demandé après le badge si « Demander à chaque connexion » est cochée, et sert à la connexion sans "
                  "badge. Obligatoire pour un administrateur (s'il n'en a pas, il le choisit à sa prochaine "
                  "connexion) ; pour les autres rôles, selon le réglage du rôle (Règles du serveur) ou le choix fait "
                  "plus bas (obligatoire ou désactivé).");
      const bool pin_valid = pin_.empty() || new_pin_valid(pin_);
      if (!pin_valid)
        ImGui::TextColored(colors::orange, "Le PIN doit comporter au moins 6 chiffres.");
      draw_contact(app);

      if (creating) {
        ImGui::BeginDisabled(matricule_.empty() || nom_.empty() || prenom_.empty() || !pin_valid);
        if (primary_button("Créer et voir le badge"))
          save_user(app);
        ImGui::EndDisabled();
        return;
      }
      if (primary_button("Enregistrer"))
        save_user(app);
      ImGui::SeparatorText("Code PIN");
      const std::string pin_mode = user_["pin_mode"].str();
      const bool        admin    = user_["role"].str() == "admin";
      if (user_["pin_blocked"].boolean()) {
        if (user_["pin_forgotten"].boolean())
          ImGui::TextColored(colors::red, "Code PIN oublié, signalé %s.", display_on(user_["pin_blocked_since"], true).c_str());
        else
          ImGui::TextColored(colors::red, "PIN bloqué %s (%d essais faux).", display_on(user_["pin_blocked_since"], true).c_str(),
                             user_["pin_failures"].integer());
        if (confirm_button("Réinitialiser le PIN", "L'utilisateur choisira un nouveau PIN à sa prochaine connexion. "
                                                   "Si son badge a pu être volé, renouvelez plutôt le badge. Continuer ?",
                           "pin_reset")) {
          Json reset;
          reset["pin_reset"] = true;
          app.api.patch("/api/users/" + url_encode(selected_) + "/", reset, [this, &app](const ApiResult &result) {
            app.notify(result.ok ? "PIN réinitialisé : nouveau PIN à la prochaine connexion." : result.error, !result.ok);
            if (result.ok)
              select(result.data);
            app.refresh_users();
          });
        }
      } else if (user_["pin_reset_required"].boolean())
        ImGui::TextColored(colors::orange, "PIN réinitialisé : il sera choisi à la prochaine connexion.");
      else if (pin_mode == "disabled")
        ImGui::TextDisabled("PIN désactivé : jamais demandé.");
      else if (user_["has_pin"].boolean())
        ImGui::TextColored(colors::green, "PIN défini%s%s.",
                           user_["pin_at_login_locked"].boolean() ? " (obligatoire à chaque connexion)"
                           : user_["pin_mandatory"].boolean()     ? " (obligatoire)"
                                                                  : "",
                           user_["pin_at_login"].boolean() ? "" : ", seulement pour la connexion sans badge");
      else if (user_["pin_required"].boolean())
        ImGui::TextColored(colors::orange, "Aucun PIN : il sera choisi à la prochaine connexion (obligatoire).");
      else
        ImGui::TextDisabled("Aucun PIN (facultatif).");
      // « Demander a chaque connexion » : decochee, le PIN ne sert qu'a la connexion sans badge (impose pour un admin)
      if (pin_mode != "disabled" && !user_["pin_reset_required"].boolean()) {
        bool at_login = user_["pin_at_login"].boolean(true);
        ImGui::BeginDisabled(user_["pin_at_login_locked"].boolean());
        if (ImGui::Checkbox("Demander à chaque connexion##pin_at_login", &at_login)) {
          Json body;
          body["pin_at_login"] = at_login;
          app.api.patch("/api/users/" + url_encode(selected_) + "/", body, [this, &app, at_login](const ApiResult &result) {
            app.notify(!result.ok ? result.error
                       : at_login ? "PIN demandé après le badge à chaque connexion."
                                  : "PIN demandé seulement pour la connexion sans badge.",
                       !result.ok);
            if (result.ok)
              select(result.data);
            app.refresh_users();
          });
        }
        ImGui::EndDisabled();
        ImGui::SameLine();
        help_marker("Cochée : le PIN est demandé après le badge. Décochée : le badge suffit, le PIN ne sert qu'à la "
                    "connexion sans badge (nom, prénom et PIN). Toujours cochée pour un administrateur et quand le code à la "
                    "connexion est obligatoire (pour lui, ou pour son rôle dans Réglages > Règles du serveur).");
      }
      ImGui::BeginDisabled(pin_.empty() || !pin_valid);
      if (button("Définir le PIN"))
        update_pin(app, pin_);
      ImGui::EndDisabled();
      ImGui::SameLine();
      ImGui::BeginDisabled(!user_["has_pin"].boolean() || admin);
      if (button("Supprimer le PIN"))
        update_pin(app, "");
      ImGui::EndDisabled();
      // PIN obligatoire ou desactive pour ce secouriste, sinon le reglage par defaut (Reglages > Regles du serveur)
      if (!admin) {
        bool first = true;
        auto next  = [&first]() {
          if (!first)
            ImGui::SameLine();
          first = false;
        };
        if (pin_mode != "required") {
          next();
          if (button("Rendre le PIN obligatoire"))
            update_pin_mode(app, "required");
        }
        if (pin_mode != "login") {
          next();
          if (button("Obligatoire à chaque connexion"))
            update_pin_mode(app, "login");
        }
        if (pin_mode != "disabled")
          next();
        if (pin_mode != "disabled"
            && confirm_button("Désactiver le PIN", "Le PIN de cet utilisateur sera supprimé et ne lui sera plus "
                                                   "demandé, même s'il est obligatoire pour son rôle. Continuer ?",
                              "pin_disable"))
          update_pin_mode(app, "disabled");
        if (!pin_mode.empty()) {
          ImGui::SameLine();
          if (button("Selon le rôle"))
            update_pin_mode(app, "");
        }
        help_marker("Obligatoire : sans PIN, il le choisit à sa prochaine connexion. Obligatoire à chaque connexion : "
                    "en plus, il est toujours demandé après le badge. Désactivé : jamais de PIN, même "
                    "si le PIN est obligatoire pour son rôle (Réglages > Règles du serveur). Un utilisateur qui a un PIN "
                    "peut aussi se connecter sans badge, avec son nom, son prénom et son PIN.");
      }

      draw_passkeys(app);
      draw_web_sessions(app);
      draw_user_settings(app);
      draw_notifications(app);

      ImGui::SeparatorText("Badge");
      ImGui::Text("Valable jusqu'au : %s", display_date(user_["key_expires"]).c_str());
      if (user_["passkeys"].integer() > 0)
        ImGui::TextDisabled("A une passkey : elle remplace le badge, pas besoin de le renouveler.");
      // la cle du badge n'est connue qu'a sa creation ou son renouvellement (le serveur n'en garde que l'empreinte)
      if (!user_["badge_url"].str().empty()) {
        if (button("Aperçu et impression du badge"))
          app.preview_labels(TemplateCategory::User, { user_parameters(user_) },
                             "Badge de " + user_["prenom"].str() + " " + user_["nom"].str());
        ImGui::SameLine();
      }
      if (confirm_button("Renouveler (1 an)", "L'ancien badge ne fonctionnera plus. Continuer ?", "renew_key")) {
        app.api.post("/api/users/" + url_encode(selected_) + "/renew-key/", Json::object(),
                     [this, &app](const ApiResult &result) {
                       if (!result.ok) {
                         app.notify(result.error, true);
                         return;
                       }
                       select(result.data);
                       app.notify("Badge renouvelé.");
                       app.preview_labels(TemplateCategory::User, { user_parameters(result.data) }, "Nouveau badge");
                       app.refresh_users();
                     });
      }
      if (user_["badge_url"].str().empty())
        ImGui::TextDisabled("Pour réimprimer un badge, renouvelez-le : sa clé n'est affichée qu'à sa création.");

      draw_logins(app);
    }

    // Historique des connexions de l'utilisateur affiche (web, poste principal, postes distants) : lignes « Connexion »
    // du journal des operations, avec le moyen d'authentification (details.auth), 50 par page.
    void draw_logins(App &app) {
      ImGui::SeparatorText("Historique des connexions");
      if (logins_for_ != selected_ && !logins_loading_)
        load_logins(app, false);
      if (logins_.size() == 0) {
        ImGui::TextDisabled(logins_loading_ ? "Chargement…" : "Aucune connexion enregistrée.");
        return;
      }
      const float row    = ImGui::GetTextLineHeightWithSpacing();
      const float height = std::min(static_cast< float >(logins_.size()) + 1.5f, 12.0f) * row;
      if (ImGui::BeginTable("logins", 2,
                            ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH | ImGuiTableFlags_ScrollY,
                            ImVec2(0, height))) {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("Date et heure", ImGuiTableColumnFlags_WidthFixed, 260.0f);
        ImGui::TableSetupColumn("Moyen d'authentification", ImGuiTableColumnFlags_WidthStretch);
        ImGui::TableHeadersRow();
        for (const Json &login : logins_.items()) {
          ImGui::TableNextRow();
          ImGui::TableNextColumn();
          ImGui::TextUnformatted(display_datetime(login["at"], true).c_str());
          ImGui::TableNextColumn();
          const std::string auth = login["details"]["auth"].str();
          if (auth.empty())
            ImGui::TextDisabled("(non noté)");
          else
            ImGui::TextUnformatted(auth.c_str());
        }
        ImGui::EndTable();
      }
      ImGui::BeginDisabled(logins_loading_);
      if (logins_more_) {
        if (button("Connexions plus anciennes"))
          load_logins(app, true);
        ImGui::SameLine();
      }
      if (button("Actualiser##logins"))
        load_logins(app, false);
      ImGui::EndDisabled();
      help_marker("Chaque connexion réussie, notée aussi au journal des opérations (type « Connexion », jamais "
                  "annulable). Web : passkey, carte, nom + PIN, QR code de dépannage… Poste principal : carte ou PIN. "
                  "Poste distant : en plus le nom de sa clé API.");
    }

    void load_logins(App &app, bool older) {
      logins_for_     = selected_;
      logins_loading_ = true;
      if (!older) {
        logins_      = Json::array();
        logins_more_ = false;
      }
      std::string path = "/api/operations/?kind=login&limit=50&by=" + url_encode("M:" + selected_);
      if (older && logins_.size() > 0)
        path += "&before=" + std::to_string(logins_[logins_.size() - 1]["id"].integer());
      app.api.get(path, [this, &app, matricule = selected_](const ApiResult &result) {
        if (matricule != logins_for_)
          return; // autre utilisateur choisi entre-temps
        logins_loading_ = false;
        if (!result.ok) {
          app.notify(result.error, true);
          return;
        }
        for (const Json &login : result.data["operations"].items())
          logins_.push_back(login);
        logins_more_ = result.data["more"].boolean();
      });
    }

    void update_pin_mode(App &app, const std::string &mode) {
      Json body;
      body["pin_mode"] = mode;
      app.api.patch("/api/users/" + url_encode(selected_) + "/", body, [this, &app, mode](const ApiResult &result) {
        app.notify(!result.ok            ? result.error
                   : mode == "required" ? "PIN obligatoire : choisi à la prochaine connexion s'il n'existe pas."
                   : mode == "login"    ? "PIN obligatoire et demandé à chaque connexion."
                   : mode == "disabled" ? "PIN désactivé."
                                        : "PIN selon le réglage de son rôle (Règles du serveur).",
                   !result.ok);
        if (result.ok)
          select(result.data);
        app.refresh_users();
      });
    }

    void update_pin(App &app, const std::string &pin) {
      Json body;
      body["pin"] = pin;
      app.api.patch("/api/users/" + url_encode(selected_) + "/", body, [this, &app, pin](const ApiResult &result) {
        app.notify(result.ok ? (pin.empty() ? "PIN supprimé." : "PIN enregistré.") : result.error, !result.ok);
        if (result.ok)
          select(result.data);
        app.refresh_users();
      });
      pin_.clear();
    }

    // historique des connexions de l'utilisateur affiche (logins_for_ : son matricule)
    Json        logins_ = Json::array();
    std::string logins_for_;
    bool        logins_loading_ = false;
    bool        logins_more_    = false;
    std::string pin_;
    std::string contact_;
    bool        default_contact_ = false;
    std::string selected_;
    int         seen_users_version_ = -1;
    Json        user_;
    Json        saved_form_; // form_body() de l'utilisateur choisi, pour reperer les modifications
    std::string matricule_;
    std::string nom_;
    std::string prenom_;
    std::string fonction_ = "Secouriste";
    int         role_       = 0; // index dans kRoles
    bool        active_     = true;
};

} // namespace

std::unique_ptr< AppWindow > make_users_window() {
  return std::make_unique< UsersWindow >();
}

} // namespace qrprotec
