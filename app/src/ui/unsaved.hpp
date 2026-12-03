/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          unsaved.hpp
        -\-    _|__
         |\___/  . \        Created on 03 Dec. 2026 at 13:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

// Descriptif court des modifications d'un formulaire, pour la popup « Modifications non enregistrées »
// (App::leave_form) : une ligne par champ modifie, en comparant le formulaire a ce qui est enregistre.

#include "../core/json.hpp"

#include <functional>
#include <initializer_list>
#include <string>
#include <vector>

namespace qrprotec {

// Libelle d'un champ du corps envoye a l'API (cle JSON -> libelle affiche)
struct FieldLabel {
    const char *key;
    const char *label;
};

class ChangeList {
  public:
    // « Nom : « B+ 1 » → « B+ 2 » » ; texte long ou sur plusieurs lignes : « Description : texte modifié »
    void text(const std::string &label, const std::string &before, const std::string &after,
              const char *changed = "texte modifié");
    void number(const std::string &label, double before, double after, const std::string &unit = {});
    // case a cocher : « Périssable : cochée » / « décochée »
    void flag(const std::string &label, bool before, bool after);
    // ligne ajoutee seulement si `differs` (liste, choix dont la valeur ne se montre pas)
    void changed(const std::string &line, bool differs);
    void add(std::string line) { lines.push_back(std::move(line)); }
    // Champs de deux corps d'API : chaque cle de `labels` qui differe, selon le type de sa valeur (booleen, nombre,
    // texte, sinon « … : modifications ») ; les autres cles qui different, une ligne « Autres réglages modifiés ».
    void json(const Json &before, const Json &after, std::initializer_list< FieldLabel > labels);

    std::vector< std::string > lines;
};

// Plusieurs envois l'un apres l'autre (chacun appelle son done) : done(true) quand tous ont reussi, done(false) au
// premier refus (les suivants ne partent pas). Chaque etape prepare son corps avant le premier envoi.
using SaveStep = std::function< void(std::function< void(bool) >) >;
void save_in_order(std::vector< SaveStep > steps, std::function< void(bool) > done);

// Texte court pour un descriptif : « (vide) », coupe au-dela de `max` caracteres (UTF-8) avec « … »
std::string short_value(const std::string &value, std::size_t max = 32);

} // namespace qrprotec
