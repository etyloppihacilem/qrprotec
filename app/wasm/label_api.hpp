// Moteur de rendu des etiquettes vu du web « bureau » (WebAssembly, bindings.cpp) et de son test (native_render.cpp).
// Rien de neuf : les fonctions du poste (core/, render/) derriere une interface en texte (.qr, JSON), pour que le
// bureau montre au pixel pres ce que le poste imprime. Voir docs/technique/web-bureau-editeur.md.
#pragma once

#include "render/raster.hpp"

#include <string>

namespace qrprotec::label_api {

// URL publique du serveur et code de l'antenne : codes d'apercu de la forme des vrais (apply_live_examples)
void configure(const std::string &public_base_url, const std::string &code_prefix);

// Lecture puis ecriture d'un .qr comme le poste l'enregistre : {"ok", "error", "text"}
std::string normalize(const std::string &text);

// Avertissements « Modele valide » de l'editeur du poste : {"ok", "error", "issues": [{"message", "element"}]}
std::string validate(const std::string &text);

// Usages et leurs placeholders : [{"id", "label", "description", "placeholders": [{"name", "description",
// "example"}]}], plus les placeholders communs en {"common": [...]} ; voir categories_json
std::string categories();

// Ce que l'editeur du bureau dessine autour de l'apercu : {"ok", "error", "name", "category", "width_mm",
// "height_mm" (canevas du modele, sens du modele applique), "pixels_per_mm", "label_type" (nom, resume) ou null,
// "margins" ({top, bottom, left, right} vues sur le modele) ou null, "boxes" ([{id, kind, x, y, w, h}] en mm, zone
// occupee sur l'etiquette comme Editor::element_box), "issues" (validate), "placeholders", "qr_modules" ({id: pixels
// par module} des QR et codes-barres, 0 : ne tient pas), "parameters" ({nom: valeur d'exemple de l'apercu})}
std::string info(const std::string &text, const std::string &title);

// Operations de l'editeur du bureau qui suivent les regles du poste : chacune renvoie {"ok", "error", "text": modele
// reecrit (serialize_template)}.
// Type d'etiquette (objet JSON du .qr, ou "" : format libre) applique comme Editor::draw_label_type_combo : format
// du modele donne par le type, sens du modele garde.
std::string apply_label_type(const std::string &text, const std::string &type_json);
// Sens du modele sur son type (quarts de tour horaires, 0 a 3), comme Editor::draw_design_rotation.
std::string set_design_rotation(const std::string &text, int quarters);
// Usage du modele, avec ses valeurs d'exemple sans ecraser celles deja saisies (Editor::draw_document_properties).
std::string set_category(const std::string &text, const std::string &category);
// Nouveau modele, comme Editor::new_template (format donne en mm).
std::string new_template(double width_mm, double height_mm, const std::string &title);
// Type d'etiquette lu (objet JSON du .qr) : {"ok", "error", "summary", "design_width_mm", "design_height_mm",
// "type": objet normalise}.
std::string label_type_info(const std::string &type_json);

// Placeholders utilises par le modele : {"ok", "error", "placeholders": [nom...]}
std::string placeholders(const std::string &text);

struct Rendered {
    bool        ok = false;
    std::string error;
    RasterImage image; // niveaux de gris 0-255 (0 = noir), comme l'apercu du poste
};

// Apercu de l'editeur du poste : modele lu, codes d'exemple a jour (apply_live_examples), exemples des placeholders
// sans valeur (fill_example_parameters, {{titre}} = `title`), puis `values` (objet JSON nom -> texte, ex : les
// valeurs d'un item scanne) par-dessus, sauf {{titre}}.
Rendered render(const std::string &text, const std::string &values_json, const std::string &title);

} // namespace qrprotec::label_api
