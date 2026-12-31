/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          label_jobs.hpp
        -\-    _|__
         |\___/  . \        Created on 31 Dec. 2026 at 10:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

// Etiquettes a imprimer, sans ImGui ni reseau : choix du modele de chaque etiquette (style du type d'item, taches,
// a dechirer, planche), remplissage des placeholders, et etiquettes de chaque demande d'impression du bureau. Le poste
// s'en sert pour imprimer (App::build_label_jobs, App::print_label_request) et le moteur de rendu en WebAssembly du
// bureau web pour l'apercu avant impression (app/wasm) : les deux font exactement les memes etiquettes.

#include "../core/json.hpp"
#include "../core/placeholders.hpp"
#include "../core/template.hpp"

#include <functional>
#include <string>
#include <vector>

namespace qrprotec {

// Modele d'un usage : trouve (document rempli), aucun modele pour lui, ou modele illisible (error rempli)
enum class ModelLookup { Found, Missing, Broken };
using ModelLoader = std::function< ModelLookup(TemplateCategory category, TemplateDocument &document, std::string &error) >;
// Message pour la personne : modele illisible (error) ou absent
using LabelNotice = std::function< void(const std::string &message, bool error) >;

struct LabelJobContext {
    ModelLoader load;
    LabelNotice notice;
    std::string today;      // {{today}}
    std::string printed_by; // {{printed_by}} : personne connectee au poste
    std::string title;      // {{titre}} : titre des Reglages du poste
    float       label_width_mm  = 40.0f; // etiquette chargee : modele « code seul » d'un usage sans modele
    float       label_height_mm = 30.0f;
};

struct LabelJob {
    std::string        description; // « Réception 2/5 »
    TemplateDocument   document;    // parametres renseignes
    std::vector< int > sources;     // rang des etiquettes demandees qu'elle porte (plusieurs sur une planche)
};

// Usages essayes pour une etiquette, du premier choix au dernier recours : une etiquette d'item prend le modele de son
// style (QR, QR reduit, code-barres), en version taches, a dechirer ou planche, puis la version normale, puis l'item
std::vector< TemplateCategory > label_category_chain(TemplateCategory category, const Parameters &label);

// QR seul (code-barres seul, nom seul pour un emplacement) sur toute l'etiquette : usage sans modele
TemplateDocument qr_only_template(TemplateCategory category, float label_width_mm, float label_height_mm);

// Etiquettes de `labels` pour l'usage `category`, ajoutees a `jobs` ; false (rien ajoute) si un modele est illisible
bool make_label_jobs(TemplateCategory category, const std::vector< Parameters > &labels, const std::string &what,
                     const LabelJobContext &context, std::vector< LabelJob > &jobs);

// Etiquettes d'un meme usage dans une demande
struct LabelGroup {
    TemplateCategory          category = TemplateCategory::Generic;
    std::vector< Parameters > labels;
    std::string               what;
};

// Scelle d'un lot : etiquette du scelle, puis celle d'ouverture si le scelle en a une
std::vector< LabelGroup > seal_label_groups(const Json &lot);
// Etiquettes d'un lot demandees du bureau (label_prints.LOT_OPTIONS) : publique, cle (rangement du stock : son
// etiquette de rangement), emplacements et comptage, comme l'onglet Etiquettes de la fiche d'un lot
std::vector< LabelGroup > desk_lot_label_groups(const Json &lot, const Json &options);
// Etiquettes d'une demande d'impression (GET /api/label-prints/<id>/ du poste, ou son apercu au bureau), sauf celles
// deja rendues (kind labels) et les tests de modele (kind template) : vide si rien a imprimer (cle d'une carte
// inconnue, donnees absentes)
std::vector< LabelGroup > request_label_groups(const Json &request);

} // namespace qrprotec
