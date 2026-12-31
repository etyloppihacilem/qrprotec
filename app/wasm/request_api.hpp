/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          request_api.hpp
        -\-    _|__
         |\___/  . \        Created on 31 Dec. 2026 at 10:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

// Apercu avant impression du bureau web : les etiquettes d'une demande d'impression (label_prints.print_dict avec
// full, comme le poste la lit, cles remplacees par le serveur), faites par le code du poste (app/src/app/label_jobs.cpp
// : choix du modele, planches, placeholders) puis rendues comme a l'impression (render_template). Voir
// docs/technique/web-bureau.md, « Aperçu avant impression ».

#include "label_api.hpp"

#include <string>
#include <vector>

namespace qrprotec::request_api {

// Usages que les etiquettes de la demande peuvent prendre (premier choix puis recours, sans doublon) :
// {"ok", "error", "usages": [id...]}. Le bureau charge le modele de chacun avant request_preview.
std::string request_usages(const std::string &request_json);

struct PreviewJob {
    std::string        description; // « Réception 2/5 », comme la fenetre Aperçu d'étiquette du poste
    std::string        usage;       // usage du modele pris (ou de l'etiquette « code seul »)
    std::string        model;       // nom du modele
    std::vector< int > sources;     // rang des etiquettes du groupe qu'elle porte (plusieurs sur une planche)
    int                group = 0;   // groupe de la demande (publique, cle, emplacements...)
    label_api::Rendered rendered;
};

struct Preview {
    bool                      ok = false;
    std::string               error;
    std::vector< std::string > notices; // modele absent (code seul) ou illisible, comme les messages du poste
    std::vector< PreviewJob > jobs;
};

// models_json : {usage: texte .qr} (modele de chaque usage, absent = aucun) ; context_json : {today, printed_by,
// title, label_width_mm, label_height_mm} ({{today}}, {{printed_by}}, {{titre}} et taille du « code seul »)
Preview request_preview(const std::string &request_json, const std::string &models_json, const std::string &context_json);

} // namespace qrprotec::request_api
