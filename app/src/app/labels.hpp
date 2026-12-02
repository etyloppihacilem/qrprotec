/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          labels.hpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

#include "../core/json.hpp"
#include "../core/placeholders.hpp"
#include "../core/template.hpp"

#include <string>
#include <vector>

namespace qrprotec {

// Conversion des objets de l'API en valeurs de placeholders (voir core/placeholders.cpp).
Parameters item_parameters(const Json &item, int index = 1, int count = 1);
Parameters sealed_pack_parameters(const Json &pack);
Parameters pack_open_parameters(const Json &pack); // etiquette de paquet ouvert (paquet pre-etiquete)
Parameters lot_parameters(const Json &lot);
// Emplacements du contenu d'un lot (lot["requirements"]), dans l'ordre de la verif, sans « sans emplacement ».
std::vector< std::string > lot_locations(const Json &lot);
// Etiquette d'un emplacement du lot : ceux du lot + {{emplacement}}, son rang et son contenu attendu.
Parameters location_parameters(const Json &lot, const std::string &location);
// Etiquette de comptage « Combien de … ? » : d'un lot (label : une entree de lot["count_labels"], items comptes d'un
// emplacement) ou du stock (item_type d'un item compte, lot nul).
Parameters count_parameters(const Json *lot, const Json &label);
Parameters stock_count_parameters(const Json &item_type);
Parameters user_parameters(const Json &user);
Parameters guest_card_parameters(const Json &card); // carte d'invite (POST /api/users/guests/)

// Charge le modele et remplit ses placeholders (valeurs par defaut du modele < valeurs fournies).
bool build_label(
  const std::string &template_path, const Parameters &values, TemplateDocument &out, std::string &error
);

} // namespace qrprotec
