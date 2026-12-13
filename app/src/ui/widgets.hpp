/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          widgets.hpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

#include "../core/json.hpp"
#include "imgui.h"

#include <string>
#include <vector>

namespace qrprotec {

namespace colors {
const ImVec4 green(0.18f, 0.62f, 0.25f, 1.0f);
const ImVec4 orange(0.93f, 0.55f, 0.10f, 1.0f);
const ImVec4 red(0.82f, 0.12f, 0.12f, 1.0f);
const ImVec4 grey(0.5f, 0.5f, 0.5f, 1.0f);
const ImVec4 yellow(0.95f, 0.80f, 0.20f, 1.0f);
const ImVec4 blue(0.14f, 0.39f, 0.70f, 1.0f); // items en trop (« + x »), comme le front web
} // namespace colors

// Boutons a utiliser a la place d'ImGui::Button : raccourci Alt+lettre, lettre soulignee (voir widgets.cpp)
bool button(const char *label, const ImVec2 &size = ImVec2(0, 0));
bool small_button(const char *label);
// A utiliser a la place d'ImGui::BeginTabItem : Ctrl+chiffre choisit l'onglet (fermer avec ImGui::EndTabItem)
bool tab_item(const char *label, ImGuiTabItemFlags flags = 0);
// mnemonic a false : pas de lettre Alt (ex : Se deconnecter, qui a son propre raccourci Super+L)
bool danger_button(const char *label, const ImVec2 &size = ImVec2(0, 0), bool mnemonic = true);
bool primary_button(const char *label, const ImVec2 &size = ImVec2(0, 0));
bool warning_button(const char *label, const ImVec2 &size = ImVec2(0, 0)); // orange
// Signalement d'un probleme : gros bouton noir plein a liseré hachure et texte blanc, petit (!) rond a
// contour noir sur fond blanc (meme style que le front web)
bool report_button(const char *label, const ImVec2 &size = ImVec2(0, 0));
bool report_mark(const char *id); // id unique dans la fenetre (ex : "##report")
// Panneau attention jaune (triangle a bord noir, « ! » noir) de hauteur `height`, a la position du curseur
void warning_sign(float height);
// Police grasse chargee au demarrage (texte des boutons de signalement), nullptr : gras synthetique
void set_bold_font(ImFont *font);
ImFont *get_bold_font(); // nullptr si la police grasse n'a pas pu etre chargee
// Police a chasse fixe (code de la documentation), nullptr : police normale
void    set_mono_font(ImFont *font);
ImFont *get_mono_font();

// QR code dessine module par module (net a toute taille, sans texture), a la position du curseur.
void draw_qr(const std::string &payload, float size);

// Barre de stock : verte si quantite >= minimum, orange si en dessous, rouge si vide.
// 0/0 en orange (a remarquer, rien a faire), x/0 en vert.
// Le texte "quantite/minimum" est affiche dans la barre, suivi de "+ extra" pour des items en trop (ajoutes sans
// etre attendus ; "+ extra" seul si rien n'etait attendu, barre verte).
void stock_bar(int quantity, int minimum, const ImVec2 &size = ImVec2(-1.0f, 0.0f), int extra = 0);
// Barre d'un type attendu dans un lot : les items au-dela du minimum en "+ x" (5 pour 3 attendus : 3/3 + 2)
void lot_bar(int present, int required, const ImVec2 &size = ImVec2(-1.0f, 0.0f));
// Attendu facultatif (casques du VPS) : jauge grise sur le nombre prevu, verte quand tout est vu, jamais rouge ni
// orange (le lot se valide sans)
void optional_bar(int present, int expected, const ImVec2 &size);
// Jauge d'une ligne d'attendus du serveur (requirements) : lot_bar, ou optional_bar si elle est facultative
void requirement_bar(const Json &row, int present, const ImVec2 &size);

// Cle de tri des barres de stock, attention d'abord : sous le minimum (par ratio), puis bientot sous le minimum ou
// vide (soon : combien periment bientot), puis 0/0, puis complets, puis x/0.
float stock_order(int quantity, int minimum, int soon = 0);

// Colore la ligne courante d'une table
void row_color(const ImVec4 &color, float alpha = 0.35f);

// Combo de selection d'un element d'une liste JSON (ex: types d'items). Retourne true si change.
bool json_combo(
  const char *label, const Json &list, const char *key_field, const char *name_field, std::string &selected,
  const char *filter = nullptr
);

// Champ de recherche avec completion : resultats en direct sous le champ (sans accents ni casse,
// par debut de mots ou code), fleches pour choisir, Tab ou Entree pour valider, Echap pour annuler.
// `list` : objets JSON ; `key_field` est la valeur retournee dans `selected`. `empty_label` (optionnel)
// ajoute un premier choix qui vide la selection (ex: "Tous les types"). `code_field` (optionnel) : texte
// entre parentheses apres le nom au lieu de la cle (ex : genre du resultat quand la liste melange lots et
// materiel). Retourne true si change.
bool search_select(const char *id, const Json &list, const char *key_field, const char *name_field,
                   std::string &selected, const char *hint = "Rechercher…", const char *empty_label = nullptr,
                   float width = -FLT_MIN, const char *code_field = nullptr);

// Champ texte libre avec suggestions (ex : emplacements deja donnes dans le lot) : la liste sous le champ filtre
// les suggestions comme search_select, fleches pour en choisir une, Tab pour completer (puis champ suivant ; Tab
// passe directement au champ suivant quand il n'y a rien a completer), Entree pour garder le
// texte tape (ou la suggestion choisie). Limite a `max_chars` caracteres. Retourne true si modifie.
bool input_suggest(const char *id, std::string &value, const std::vector< std::string > &suggestions, int max_chars,
                   const char *hint = nullptr, float width = -FLT_MIN);

// Filtre de liste : meme correspondance que search_select (accents, debut de mots)
bool search_matches(const std::string &query, const std::string &text);

// Champ texte limite a `max_chars` caracteres (UTF-8), comme le serveur : ce qui depasse a la frappe ou au
// collage est ignore. `code` : lettres et chiffres seulement (codes des types). Retourne true si modifie.
bool input_limited(const char *label, std::string &value, int max_chars, const char *hint = nullptr,
                   ImGuiInputTextFlags flags = 0, bool code = false);
// Meme limite sur plusieurs lignes (Entree va a la ligne)
bool input_limited_multiline(const char *label, std::string &value, int max_chars, const ImVec2 &size);

// Nom deja pris dans une liste JSON (meme regle que le serveur : sans accents ni casse, espaces reduits).
// Retourne le nom existant (vide si libre) ; `skip_key` exclut l'element modifie. `archived` : l'element
// trouve est archive (champ archived, ou active a false).
std::string name_taken(const Json &list, const char *key_field, const std::string &name, const std::string &skip_key,
                       bool *archived = nullptr);
// Elements non archives d'une liste JSON (types d'items ou de lots) : seuls proposes a la saisie
Json without_archived(const Json &list);

// Message d'erreur rouge si le nom est pris (ex: "Un lot"), retourne true si pris
bool name_taken_warning(const Json &list, const char *key_field, const std::string &name, const std::string &skip_key,
                        const char *what);

// Champ texte avec bouton de confirmation en deux temps (pour les actions sensibles)
bool confirm_button(const char *label, const char *question, const char *popup_id, const ImVec2 &size = ImVec2(0, 0));

// Remplace ImGui::NewFrame() : note si Echap vient de fermer un popup (ImGui ferme seul les popups non modaux)
void new_frame();
// Contenu d'une texture OpenGL remplace (apercu d'etiquette) : la boucle principale ne redessine pas une image dont
// les sommets n'ont pas change, il faut donc la prevenir. take_texture_changed() remet l'indicateur a faux.
void texture_changed();
bool take_texture_changed();
// Echap pour annuler le dialogue en cours (fenetre ou popup modal qui a le focus). Faux si la touche vient de
// fermer un popup ouvert par-dessus : un seul Echap ne ferme qu'un niveau.
bool escape_pressed();
// Entree (ou Entree du pave numerique) pour valider le dialogue en cours : a placer juste apres son bouton principal,
// `button("Imprimer") || enter_pressed()`, comme escape_pressed() a cote d'Annuler. Le bouton est entoure d'un
// liseré qui le signale. Faux :
// - si le bouton est desactive (BeginDisabled) ou si le dialogue n'a pas le focus (popup ouvert par-dessus) ;
// - pendant la saisie d'un texte sur plusieurs lignes (Entree = nouvelle ligne ; Ctrl+Entree valide) ;
// - si la navigation clavier est sur un autre element (Tab, fleches) : Entree active cet element ;
// - si un champ a deja utilise cette Entree (choix d'une suggestion, voir consume_enter()) ;
// - a l'ouverture du dialogue, et pour l'Entree qui termine un scan de douchette en mode clavier (caracteres
//   arrives en rafale juste avant) : un scan ne valide jamais un dialogue.
// `outline` faux quand l'appel ne suit pas le bouton de l'action (Entree sans bouton dedie).
bool enter_pressed(bool outline = true);
// Un champ qui se sert d'Entree (choix d'une suggestion) : enter_pressed() reste faux pour cette frame.
void consume_enter();
// Caractere tape (appele par les callbacks GLFW de main.cpp) et appui sur Entree : reperent l'Entree d'un scan.
void note_typed_character();
void note_enter_key();

void help_marker(const char *text);

// Code d'etat d'un lot, le meme que le front web : petite bulle a fond blanc, contour et icone de la couleur de
// l'etat. Ok : coche verte (valide) ; Warn : fleche en cercle avec une horloge, orange (vérif recommandee) ; Bad :
// croix rouge (perimes, incomplet, signale...). None : pas de bulle (sous-lot facultatif, gris).
enum class StateKind { None, Ok, Warn, Bad };
StateKind state_kind(const std::string &kind); // "ok", "warn", "bad" de l'API
StateKind state_kind_of(const ImVec4 &color);   // couleur d'un etat (colors::green / orange / red)
// Bulle dessinee centree en `center` (rayon en pixels), sans toucher au curseur. on_color : posee sur un fond de la
// couleur d'un etat (bandeau, cellule coloree) : cercle blanc, icone de la couleur ; sinon (fond blanc ou neutre)
// cercle plein de la couleur, icone blanche
void draw_state_badge(ImDrawList *draw, const ImVec2 &center, float radius, StateKind kind, bool on_color = false);
// Bulle a la place d'un element, a la hauteur d'une ligne de texte (SameLine() ensuite pour ecrire a cote)
void state_badge(StateKind kind, const char *tooltip = nullptr, bool on_color = false);
// Texte d'un etat sans son symbole de tete (✔ ✘ ⚠ ! ○) : la bulle le remplace
std::string state_text(const std::string &label);

// Bandeau pleine largeur de couleur vive, texte blanc agrandi (etat d'un lot, resultat d'une verif). badge : bulle
// d'etat en tete du bandeau (le symbole de tete du texte est alors retire)
void status_banner(const std::string &text, const ImVec4 &color, float scale = 1.25f, StateKind badge = StateKind::None);

// Etat d'un lot (objet JSON de l'API) : jamais verifie, incomplet (ou perimes), verifie et complet
// Scelle : valide sans verif ; SealedExpired : scelle mais contient des perimes (a ouvrir)
// Recommended : complet mais reassort ou scelle ouvert depuis la derniere verif (orange, verif complete recommandee)
// SealOpened / MustSeal : type a scelle obligatoire, lot ouvert (rouge) avant ou apres sa verif complete
// Optional : sous-lot facultatif jamais verifie (son lot parent se valide sans lui), gris
enum class LotStatus { Never, Incomplete, Verified, Sealed, SealedExpired, Recommended, SealOpened, MustSeal, Optional, Unusable, Unplaced,
                       Required, RestockTodo };
bool        lot_warn(LotStatus status); // orange : vérif recommandee ou reassort a faire
bool        lot_ok(LotStatus status); // vert
LotStatus   lot_status(const Json &lot);
ImVec4      lot_status_color(LotStatus status);
const char *lot_status_label(LotStatus status);
StateKind   lot_state_kind(LotStatus status); // bulle d'etat du lot (aucune pour un sous-lot facultatif)
std::string lot_status_banner(const Json &lot); // texte du bandeau de la fiche d'un lot
// Lot qui ne fait que regrouper des sous-lots (rien d'attendu, rien dedans, ex : un B+) : son etat est celui
// de ses sous-lots. group_banner : bandeau d'etat de l'ensemble de ses sous-lots (couleur dans color, all_ok :
// tous valides).
bool        lot_is_group(const Json &lot);
// Lignes de lots sans les lots caches dans la hierarchie (Lots.hidden_in_verif, ex : le B+ du VPS) : leurs sous-lots
// remontent dans le lot qui les contient (parent, depth). Seule la gestion des lots montre la vraie hierarchie.
Json        without_hidden(const Json &rows);
std::string group_banner(const Json &lot, ImVec4 &color, bool *all_ok = nullptr);

// « Au départ » d'un type de lot, d'un type d'item ou d'un lot (departs.py) : "featured" (mis en avant sur l'ecran du
// depart), "normal" (dans la recherche) ou "hidden" (pas propose, un scan le prend quand meme). with_default (un lot) :
// "" = comme son type. Retourne true si change.
bool depart_show_combo(const char *label, std::string &value, bool with_default = false);

} // namespace qrprotec
