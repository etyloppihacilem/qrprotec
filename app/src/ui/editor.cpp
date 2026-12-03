#include "editor.hpp"
#include "../core/code128.hpp"
#include "../core/glob_utils.hpp"
#include "../core/template_io.hpp"
#include "../core/paths.hpp"
#include "../core/placeholders.hpp"
#include "../core/plural.hpp"
#include "../printer/logging.hpp"
#include "../render/label_types.hpp"
#include "../render/pixel_font.hpp"
#include "../render/raster.hpp"
#include "core/template.hpp"
#include "imgui.h"
#include "imgui_stdlib.h"
#include "unsaved.hpp"
#include "widgets.hpp"
#ifdef __APPLE__
#include <OpenGL/gl.h>
#elif defined(_WIN32)
#include <GLFW/glfw3.h> // GL/gl.h avec APIENTRY / WINGDIAPI, sans windows.h
#else
#include <GL/gl.h>
#endif
#ifndef GL_CLAMP_TO_EDGE
#define GL_CLAMP_TO_EDGE 0x812F // OpenGL 1.2 : absent du GL/gl.h de Windows (1.1)
#endif
#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <future>
#include <map>
#include <set>
#include <string>
#include <vector>

namespace qrprotec {

namespace {
constexpr std::size_t kHistoryLimit = 200;
constexpr float       kMinQrMm      = 5.0f;
constexpr float       kMinZoom      = 0.2f;
constexpr float       kMaxZoom      = 40.0f;
constexpr float       kHandleSize   = 4.0f; // demi-cote des poignees, en pixels ecran
constexpr float       kHandleGrab   = 7.0f; // distance de prise des poignees

// Dossier des modeles inaccessible (non partage avec le Flatpak...) : en rouge, la ou l'on cherche les modeles
void draw_templates_dir_problem() {
  const std::string problem = templates_dir_problem();
  if (problem.empty())
    return;
  ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(0.8f, 0.2f, 0.1f, 1.0f));
  ImGui::TextWrapped("%s", problem.c_str());
  ImGui::PopStyleColor();
}

std::string lowercase(std::string value) {
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char c) { return static_cast< char >(std::tolower(c)); });
  return value;
}

// Nom de fichier propose a partir du nom du modele : minuscules, chiffres et "_"
std::string slug(const std::string &name) {
  std::string result;
  for (const unsigned char c : name) {
    if (std::isalnum(c) && c < 128)
      result += static_cast< char >(std::tolower(c));
    else if (!result.empty() && result.back() != '_')
      result += '_';
  }
  while (!result.empty() && result.back() == '_')
    result.pop_back();
  return result.empty() ? "modele" : result;
}

// "item" -> "item.qr" ; vide si le nom est vide
std::string qr_file_name(std::string name) {
  name.erase(0, name.find_first_not_of(" \t"));
  name.erase(name.find_last_not_of(" \t") + 1);
  if (!name.empty() && std::filesystem::path(name).extension() != ".qr")
    name += ".qr";
  return name;
}

// Donne une valeur d'apercu aux placeholders qui n'en ont pas (exemple de l'usage du modele, sinon d'un
// autre usage), pour que l'apercu ne montre jamais "{{...}}". Renvoie true si une valeur a ete ajoutee.
bool fill_example_parameters(TemplateDocument &document, const std::vector< std::string > &names, const std::string &title) {
  Parameters examples = example_parameters(document.category);
  for (const CategoryInfo &info : template_categories())
    for (const PlaceholderInfo &placeholder : info.placeholders)
      examples.emplace(placeholder.name, live_example(placeholder.name, placeholder.example));
  bool added = false;
  for (const std::string &name : names) {
    if (name == "titre") {
      document.parameters[name] = title; // toujours le titre des Reglages
      continue;
    }
    if (document.parameters.find(name) != document.parameters.end())
      continue;
    const auto example        = examples.find(name);
    document.parameters[name] = example != examples.end() ? example->second : name;
    added                     = true;
  }
  return added;
}

// Envoie l'image d'une etiquette dans une texture (creee si besoin)
void upload_texture(const RasterImage &image, unsigned int &texture, bool smooth) {
  if (texture == 0)
    glGenTextures(1, &texture);
  glBindTexture(GL_TEXTURE_2D, texture);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, smooth ? GL_LINEAR : GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
  glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
  std::vector< unsigned char > rgba(image.pixels.size() * 4);
  for (std::size_t index = 0; index < image.pixels.size(); ++index) {
    rgba[index * 4] = rgba[index * 4 + 1] = rgba[index * 4 + 2] = image.pixels[index];
    rgba[index * 4 + 3]                                          = 255;
  }
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, image.width, image.height, 0, GL_RGBA, GL_UNSIGNED_BYTE, rgba.data());
  texture_changed();
}

// Texte sur une ligne, coupe avec "..." s'il depasse la largeur disponible (cartes du navigateur)
std::string fit_text(const std::string &text, float width) {
  if (ImGui::CalcTextSize(text.c_str()).x <= width)
    return text;
  std::string cut = text;
  while (!cut.empty() && ImGui::CalcTextSize((cut + "...").c_str()).x > width) {
    cut.pop_back();
    while (!cut.empty() && (static_cast< unsigned char >(cut.back()) & 0xC0) == 0x80)
      cut.pop_back(); // octets de suite UTF-8
    if (!cut.empty() && (static_cast< unsigned char >(cut.back()) & 0xC0) == 0xC0)
      cut.pop_back(); // debut du caractere coupe
  }
  return cut + "...";
}
// Champ de valeur d'un placeholder. {{tasks}} : plusieurs lignes, le carre "□ " est rajoute
// tout seul devant chaque ligne (meme format que les vraies etiquettes, App labels.cpp).
bool input_parameter(const std::string &name, std::string &value) {
  if (name != "tasks")
    return ImGui::InputText(name.c_str(), &value);
  std::string lines = task_lines(value);
  if (!ImGui::InputTextMultiline(name.c_str(), &lines, ImVec2(0.0f, ImGui::GetTextLineHeight() * 4.0f)))
    return false;
  value = tasks_value(lines);
  return true;
}

} // namespace

Editor::Editor() {
  reload_templates();
  new_template();
}

Editor::~Editor() {
  if (print_task_.valid())
    print_task_.wait();
  clear_thumbnails();
  if (texture_ != 0)
    glDeleteTextures(1, &texture_);
}

// Liste les placeholders du modele et donne une valeur d'apercu a ceux qui n'en ont pas
void Editor::refresh_placeholders() {
  placeholder_names_ = find_placeholders(document_);
  if (fill_example_parameters(document_, placeholder_names_, label_title_))
    preview_dirty_ = true;
}

void Editor::set_label_title(const std::string &title) {
  if (title == label_title_)
    return;
  label_title_                  = title;
  document_.parameters["titre"] = title;
  preview_dirty_                = true;
  thumbnails_dirty_             = true;
}

void Editor::set_default_media(double width_mm, double height_mm) {
  default_width_mm_  = width_mm;
  default_height_mm_ = height_mm;
}

void Editor::set_default_label(const PhysicalLabel &label, LabelSupport support) {
  default_label_   = label;
  default_support_ = support;
}

void Editor::new_template() {
  document_                          = TemplateDocument{};
  document_.media.width_mm           = default_width_mm_;
  document_.media.height_mm          = default_height_mm_;
  document_.parameters["code"]       = "QRProtec default";
  document_.parameters["titre"]      = label_title_;
  const float width                  = static_cast< float >(default_width_mm_);
  const float height                 = static_cast< float >(default_height_mm_);
  const float qr                     = std::max(5.0f, std::min(width, height) * 0.5f);
  document_.elements.push_back(
    { "title", ElementKind::Text, TextElement{ "{{code}}", 2.0f, 2.0f, width - 4.0f, 8.0f, 3.0f } }
  );
  document_.elements.push_back({ "qr", ElementKind::QrCode, QrElement{ "{{code}}", (width - qr) / 2.0f, height - qr - 2.0f, qr } });
  template_path_    = "";
  selected_element_ = -1;
  preview_dirty_    = true;
  fit_pending_      = true;
  refresh_placeholders();
  reset_history();
}

void Editor::show_error(const std::string &message, bool log) {
  message_       = message;
  error_message_ = message;
  if (log)
    error_log(message, "éditeur d'étiquettes");
}

void Editor::reload_templates() {
  image_files_ = label_images();
  loaded_templates_dir_ = templates_dir().string();
  // modeles sans type d'etiquette : type construit et fichier mis a jour
  std::vector< std::string > errors;
  if (const int updated = add_missing_label_types(default_label_, default_support_, nullptr, &errors); updated > 0)
    label_types_message_ = "Type d'étiquette ajouté à " + nb(updated, "modèle") + ".";
  if (!errors.empty()) {
    label_types_message_ = "Type d'étiquette non enregistré : " + errors.front();
    error_log(label_types_message_, "éditeur d'étiquettes");
  }
  qr_files_             = glob_templates("*.qr");
  document_list_.clear();
  for (auto path : qr_files_) {
    TemplateDocument new_template;
    std::string      error;
    if (load_template(new_template, path.string(), error)) {
      new_template.path = path.filename().string(); // relatif au dossier des modeles
      document_list_.push_back(new_template);
    } else {
      error_log(path.string() + " ignoré : " + error, "modèle " + path.filename().string());
    }
  }
  thumbnails_dirty_ = true;
  rebuild_label_types();
}

// ---------------------------------------------------------------------------------------------------------------------
// Types d'etiquettes

void Editor::rebuild_label_types() {
  const std::string selected = selected_label_type_ >= 0 && selected_label_type_ < static_cast< int >(label_types_.size())
                               ? label_types_[selected_label_type_].type.name
                               : std::string();
  std::vector< EditorLabelType > types;
  for (const TemplateDocument &document : document_list_) {
    if (!document.label_type || document.label_type->name.empty())
      continue;
    const LabelType &type  = *document.label_type;
    auto             found = std::find_if(types.begin(), types.end(), [&](const EditorLabelType &entry) {
      return entry.saved.name == type.name;
    });
    if (found == types.end()) {
      types.push_back(EditorLabelType{ type, type, true, 1, false });
    } else {
      ++found->uses;
      found->conflict = found->conflict || found->saved != type;
    }
  }
  // modifications pas encore enregistrees dans les modeles : gardees a la relecture
  for (const EditorLabelType &entry : label_types_) {
    if (!entry.in_files || entry.type == entry.saved)
      continue;
    for (EditorLabelType &fresh : types)
      if (fresh.saved == entry.saved)
        fresh.type = entry.type;
  }
  // types crees ou renommes en memoire : gardes jusqu'a ce qu'un modele enregistre les porte
  for (const EditorLabelType &entry : label_types_) {
    const bool known = std::any_of(types.begin(), types.end(), [&](const EditorLabelType &other) {
      return other.type.name == entry.type.name;
    });
    if (!entry.in_files && !known)
      types.push_back(EditorLabelType{ entry.type, entry.type, false, 0, false });
  }
  std::sort(types.begin(), types.end(), [](const EditorLabelType &a, const EditorLabelType &b) {
    return a.type.name < b.type.name;
  });
  label_types_         = std::move(types);
  selected_label_type_ = find_label_type(selected);
}

int Editor::find_label_type(const std::string &name) const {
  if (name.empty())
    return -1;
  for (std::size_t index = 0; index < label_types_.size(); ++index)
    if (label_types_[index].type.name == name)
      return static_cast< int >(index);
  return -1;
}

bool Editor::apply_label_type_to_models(int index) {
  if (index < 0 || index >= static_cast< int >(label_types_.size()))
    return false;
  const EditorLabelType entry = label_types_[index];
  int                   saved = 0;
  for (const TemplateDocument &listed : document_list_) {
    if (!listed.label_type || listed.label_type->name != entry.saved.name)
      continue;
    const std::filesystem::path path = resolve_template_path(listed.path);
    TemplateDocument            document;
    std::string                 error;
    if (!load_template(document, path.string(), error)) {
      label_types_message_ = listed.path + " : " + error;
      error_log(label_types_message_, "éditeur d'étiquettes");
      return false;
    }
    document.label_type = entry.type;
    apply_label_type(document); // sens du modele garde
    if (!save_template(document, path.string(), error)) {
      label_types_message_ = listed.path + " : " + error;
      error_log(label_types_message_, "éditeur d'étiquettes");
      return false;
    }
    ++saved;
  }
  // l'etiquette ouverte suit le type (a enregistrer avec le modele)
  if (document_.label_type && document_.label_type->name == entry.saved.name) {
    const bool was_clean = !dirty_;
    document_.label_type = entry.type;
    apply_label_type(document_);
    preview_dirty_ = fit_pending_ = true;
    if (was_clean && !template_path_.empty())
      saved_serial_ = serialize_template(document_); // deja enregistre ci-dessus avec les autres modeles
  }
  label_types_message_ = "Type « " + entry.type.name + " » enregistré dans " + nb(saved, "modèle") + ".";
  reload_templates();
  selected_label_type_ = find_label_type(entry.type.name);
  return true;
}

void Editor::draw_label_type_combo() {
  const std::string current = document_.label_type ? document_.label_type->name : std::string("(choisi à l'enregistrement)");
  if (ImGui::BeginCombo("Type d'étiquette", current.c_str())) {
    for (const EditorLabelType &entry : label_types_) {
      const std::string label = entry.type.name + "  (" + entry.type.summary() + ")";
      if (ImGui::Selectable(label.c_str(), document_.label_type && document_.label_type->name == entry.type.name)) {
        document_.label_type = entry.type;
        apply_label_type(document_);
        preview_dirty_ = fit_pending_ = true;
      }
    }
    ImGui::EndCombo();
  }
  ImGui::SetItemTooltip("Rouleau sur lequel ce modèle s'imprime : format, orientation d'impression et support. "
                        "Les types se créent dans l'onglet « Types d'étiquettes ».");
  if (document_.label_type) {
    ImGui::TextDisabled("%s", document_.label_type->summary().c_str());
    const int index = find_label_type(document_.label_type->name);
    if (index >= 0 && label_types_[index].type != *document_.label_type) {
      ImGui::TextColored(colors::orange, "Le type a changé depuis.");
      ImGui::SameLine();
      if (small_button("Mettre à jour")) {
        document_.label_type = label_types_[index].type;
        apply_label_type(document_);
        preview_dirty_ = fit_pending_ = true;
      }
    }
  } else {
    ImGui::TextDisabled("Sans choix, le type est construit à l'enregistrement d'après les étiquettes\n"
                        "réglées dans Administration > Réglages.");
  }
  if (small_button("Nouveau type d'étiquette...")) {
    LabelType type;
    type.name      = "Nouveau type";
    for (int suffix = 2; find_label_type(type.name) >= 0; ++suffix)
      type.name = "Nouveau type " + std::to_string(suffix);
    type.width_mm  = document_.media.oriented_width_mm();
    type.height_mm = document_.media.oriented_height_mm();
    label_types_.push_back(EditorLabelType{ type, type, false, 0, false });
    selected_label_type_ = static_cast< int >(label_types_.size()) - 1;
    show_types_tab_      = true;
  }
}

void Editor::draw_label_types() {
  ImGui::TextWrapped("Un type d'étiquette décrit un rouleau : sa taille (largeur dans le sens de la tête d'impression), "
                     "l'orientation d'impression du modèle et le support. Chaque modèle garde son type dans son "
                     "fichier ; la liste est reconstruite à la lecture des modèles. Un type créé ici reste en mémoire "
                     "jusqu'à ce qu'il soit enregistré dans un modèle (onglet Édition > Étiquette).");
  if (button("Nouveau type")) {
    LabelType type;
    type.name = "Nouveau type";
    for (int suffix = 2; find_label_type(type.name) >= 0; ++suffix)
      type.name = "Nouveau type " + std::to_string(suffix);
    label_types_.push_back(EditorLabelType{ type, type, false, 0, false });
    selected_label_type_ = static_cast< int >(label_types_.size()) - 1;
  }
  if (!label_types_message_.empty()) {
    ImGui::SameLine();
    ImGui::TextUnformatted(label_types_message_.c_str());
  }
  if (!ImGui::BeginTable("label_types_columns", 2, ImGuiTableFlags_Resizable | ImGuiTableFlags_BordersInnerV))
    return;
  ImGui::TableSetupColumn("Types", ImGuiTableColumnFlags_WidthStretch, 1.0f);
  ImGui::TableSetupColumn("Propriétés", ImGuiTableColumnFlags_WidthStretch, 1.2f);
  ImGui::TableNextColumn();
  if (label_types_.empty())
    ImGui::TextDisabled("Aucun type pour l'instant.");
  for (std::size_t index = 0; index < label_types_.size(); ++index) {
    const EditorLabelType &entry = label_types_[index];
    std::string            state = !entry.in_files ? "en mémoire" : nb(entry.uses, "modèle");
    if (entry.in_files && entry.type != entry.saved)
      state += ", modifié";
    if (entry.conflict)
      state += ", valeurs différentes";
    ImGui::PushID(static_cast< int >(index));
    if (ImGui::Selectable(entry.type.name.c_str(), selected_label_type_ == static_cast< int >(index)))
      selected_label_type_ = static_cast< int >(index);
    ImGui::TextDisabled("   %s - %s", entry.type.summary().c_str(), state.c_str());
    ImGui::PopID();
  }
  ImGui::TableNextColumn();
  if (selected_label_type_ < 0 || selected_label_type_ >= static_cast< int >(label_types_.size())) {
    ImGui::TextDisabled("Choisissez un type à gauche, ou créez-en un.");
    ImGui::EndTable();
    return;
  }
  EditorLabelType &entry = label_types_[selected_label_type_];
  LabelType       &type  = entry.type;
  ImGui::PushID("label_type");
  std::string name = type.name;
  if (ImGui::InputText("Nom", &name) && !name.empty()) {
    const int other = find_label_type(name);
    if (other < 0 || other == selected_label_type_)
      type.name = name;
  }
  ImGui::SetItemTooltip("Nom unique, choisi pour l'étiquette chargée dans Administration > Réglages.");
  float width  = static_cast< float >(type.width_mm);
  float height = static_cast< float >(type.height_mm);
  if (ImGui::InputFloat("Largeur (mm)", &width, 1.0f, 5.0f, "%.1f"))
    type.width_mm = std::clamp(width, 1.0f, 300.0f);
  ImGui::SetItemTooltip("Dans le sens de la tête d'impression (largeur du rouleau, sans le support).");
  if (ImGui::InputFloat("Hauteur (mm)", &height, 1.0f, 5.0f, "%.1f"))
    type.height_mm = std::clamp(height, 1.0f, 500.0f);
  ImGui::SetItemTooltip("Dans le sens du défilement, sans l'espace entre deux étiquettes.");
  int rotation = normalize_rotation(type.rotation) / 90;
  if (ImGui::Combo("Orientation d'impression", &rotation,
                   "Droite\0Quart de tour horaire\0Retournée\0Quart de tour anti-horaire\0"))
    type.rotation = rotation * 90;
  ImGui::SetItemTooltip("Comment le modèle est posé sur l'étiquette qui sort de l'imprimante.");
  int support = type.support == LabelSupport::Transfer ? 1 : 0;
  if (ImGui::Combo("Support", &support, "Thermique direct (sans ruban)\0Transfert thermique (ruban)\0"))
    type.support = support == 1 ? LabelSupport::Transfer : LabelSupport::Direct;
  ImGui::SetItemTooltip("Imprimantes TSPL / ZPL : ruban ou non. La Niimbot B1 imprime toujours en thermique direct.");
  const auto margin_field = [](const char *label, double &value) {
    float margin = static_cast< float >(value);
    const bool changed = ImGui::InputFloat(label, &margin, 0.1f, 0.5f, "%.1f");
    if (changed)
      value = std::clamp(std::round(margin * 10.0f) / 10.0f, 0.0f, 10.0f);
    return changed;
  };
  const char *margin_help = "Cadre pointillé orange dans l'éditeur : rien n'est imprimé en dehors, et l'étiquette "
                            "d'étalonnage trace son cadre plein dessus. 1 mm par défaut : l'imprimante peut se "
                            "décaler de quelques dixièmes sans rien couper.";
  bool same_margins = type.margins.uniform() && margins_per_side_type_ != selected_label_type_;
  if (ImGui::Checkbox("Même marge des quatre côtés", &same_margins)) {
    if (same_margins) {
      type.margins           = LabelMargins::all(type.margins.top);
      margins_per_side_type_ = -1;
    } else {
      margins_per_side_type_ = selected_label_type_;
    }
  }
  ImGui::SetItemTooltip("Décochée : une marge pour chaque côté (haut, bas, gauche, droite), par exemple pour garder "
                        "plus de blanc du côté où l'imprimante déborde.");
  if (same_margins) {
    double all = type.margins.top;
    if (margin_field("Marge de chaque côté (mm)", all))
      type.margins = LabelMargins::all(all);
    ImGui::SetItemTooltip("%s", margin_help);
  } else {
    // cotes de l'etiquette qui sort de l'imprimante, comme les decalages des Reglages
    margin_field("Marge en haut (mm)", type.margins.top);
    ImGui::SetItemTooltip("Bord de l'étiquette qui sort en premier de l'imprimante. %s", margin_help);
    margin_field("Marge en bas (mm)", type.margins.bottom);
    ImGui::SetItemTooltip("Bord de l'étiquette qui sort en dernier de l'imprimante. %s", margin_help);
    margin_field("Marge à gauche (mm)", type.margins.left);
    ImGui::SetItemTooltip("À gauche de l'étiquette qui sort de l'imprimante, vue de face. %s", margin_help);
    margin_field("Marge à droite (mm)", type.margins.right);
    ImGui::SetItemTooltip("À droite de l'étiquette qui sort de l'imprimante, vue de face. %s", margin_help);
    if (normalize_rotation(type.rotation) != 0)
      ImGui::TextDisabled("Côtés de l'étiquette imprimée : le cadre orange les montre sur le modèle tourné.");
  }
  ImGui::TextDisabled("Format des modèles de ce type : %.1f x %.1f mm", type.design_width_mm(), type.design_height_mm());
  ImGui::Separator();
  if (entry.in_files) {
    ImGui::Text("Utilisé par %s.", nb(entry.uses, "modèle").c_str());
    if (entry.conflict)
      ImGui::TextColored(colors::orange, "Ces modèles n'ont pas tous les mêmes valeurs pour ce type.");
    ImGui::BeginDisabled(entry.type == entry.saved && !entry.conflict);
    if (primary_button(entry.uses == 1 ? "Enregistrer dans le modèle"
                                       : ("Enregistrer dans les " + nb(entry.uses, "modèle")).c_str()))
      apply_label_type_to_models(selected_label_type_);
    ImGui::SameLine();
    if (button("Annuler les changements")) {
      entry.type = entry.saved;
    }
    ImGui::EndDisabled();
    ImGui::TextDisabled("Le format des modèles suit le type : vérifiez ensuite qu'aucun élément ne dépasse.");
  } else {
    ImGui::TextWrapped("En mémoire : choisissez ce type pour un modèle, puis enregistrez le modèle.");
    if (button("Utiliser pour l'étiquette ouverte")) {
      document_.label_type = type;
      apply_label_type(document_);
      preview_dirty_ = fit_pending_ = true;
      show_editor_tab_ = true;
    }
    ImGui::SameLine();
    if (danger_button("Supprimer")) {
      label_types_.erase(label_types_.begin() + selected_label_type_);
      selected_label_type_ = -1;
    }
  }
  ImGui::PopID();
  ImGui::EndTable();
}

void Editor::show_scanned_item(const Parameters &values, const std::string &label) {
  if (values == scanned_values_)
    return;
  scanned_values_ = values;
  scanned_label_  = label;
  preview_dirty_  = true;
}

void Editor::rebuild_preview() {
  if (!scanned_values_.empty() && document_.category == TemplateCategory::Item) {
    // item scanne : ses valeurs par-dessus celles d'apercu, sur une copie (le modele ne change pas)
    TemplateDocument shown = document_;
    for (const auto &[name, value] : scanned_values_)
      if (name != "titre")
        shown.parameters[name] = value;
    preview_ = render_template(shown);
  } else {
    preview_ = render_template(document_);
  }
  upload_texture(preview_, texture_, false);
  texture_width_  = preview_.width;
  texture_height_ = preview_.height;
  preview_dirty_  = false;
}

// ---------------------------------------------------------------------------------------------------------------------
// Historique et etat "modifie"

void Editor::reset_history() {
  undo_.clear();
  redo_.clear();
  committed_        = document_;
  committed_serial_ = serialize_template(document_);
  saved_serial_     = committed_serial_;
  saved_document_   = document_;
  dirty_            = false;
}

namespace {

// Nom court d'un element pour le descriptif : debut de son texte, ou son genre
std::string element_label(const TemplateElement &element) {
  switch (element.kind) {
    case ElementKind::Text: {
      std::string text = std::get< TextElement >(element.content).text;
      std::replace(text.begin(), text.end(), '\n', ' ');
      return "texte « " + short_value(text, 24) + " »";
    }
    case ElementKind::QrCode: return "QR code";
    case ElementKind::Image: return "image";
    case ElementKind::Barcode: return "code-barres";
  }
  return "élément";
}

std::string element_serial(const TemplateElement &element) {
  TemplateDocument alone;
  alone.elements = { element };
  return serialize_template(alone);
}

} // namespace

std::vector< std::string > Editor::changes() const {
  ChangeList list;
  if (!dirty_)
    return list.lines;
  list.text("Nom du modèle", saved_document_.name, document_.name);
  list.changed("Usage du modèle modifié", saved_document_.category != document_.category);
  // format, type d'etiquette, sens : tout sauf le nom, l'usage et les elements
  TemplateDocument before = saved_document_, after = document_;
  before.elements.clear();
  after.elements.clear();
  after.name     = before.name;
  after.category = before.category;
  list.changed("Format ou type d'étiquette modifié", serialize_template(before) != serialize_template(after));
  std::map< std::string, const TemplateElement * > old_elements;
  for (const TemplateElement &element : saved_document_.elements)
    old_elements[element.id] = &element;
  std::set< std::string > kept;
  for (const TemplateElement &element : document_.elements) {
    const auto found = old_elements.find(element.id);
    if (found == old_elements.end()) {
      list.add("Ajout : " + element_label(element));
      continue;
    }
    kept.insert(element.id);
    if (element_serial(element) != element_serial(*found->second))
      list.add("Modifié : " + element_label(element));
  }
  for (const TemplateElement &element : saved_document_.elements)
    if (!kept.count(element.id))
      list.add("Supprimé : " + element_label(element));
  // seulement l'ordre des elements (premier plan) a change
  if (list.lines.empty())
    list.add("Ordre des éléments modifié");
  return list.lines;
}

void Editor::discard_changes() {
  document_         = saved_document_;
  selected_element_ = -1;
  preview_dirty_    = true;
  refresh_placeholders();
  reset_history();
}

// Appele a chaque image : une modification terminee (champ quitte, souris relachee) devient une etape
// d'annulation. La comparaison passe par le JSON du modele, qui sert aussi a savoir s'il est enregistre.
void Editor::track_history() {
  const std::string serial = serialize_template(document_);
  dirty_                   = serial != saved_serial_;
  if (serial == committed_serial_ || drag_ != DragMode::None || ImGui::IsAnyItemActive())
    return;
  undo_.push_back(committed_);
  if (undo_.size() > kHistoryLimit)
    undo_.erase(undo_.begin());
  redo_.clear();
  committed_        = document_;
  committed_serial_ = serial;
}

void Editor::undo() {
  track_history();
  if (undo_.empty() || drag_ != DragMode::None)
    return;
  redo_.push_back(committed_);
  document_ = undo_.back();
  undo_.pop_back();
  committed_        = document_;
  committed_serial_ = serialize_template(document_);
  placeholder_names_ = find_placeholders(document_);
  if (selected_element_ >= static_cast< int >(document_.elements.size()))
    selected_element_ = -1;
  preview_dirty_ = true;
}

void Editor::redo() {
  track_history();
  if (redo_.empty() || drag_ != DragMode::None)
    return;
  undo_.push_back(committed_);
  document_ = redo_.back();
  redo_.pop_back();
  committed_        = document_;
  committed_serial_ = serialize_template(document_);
  placeholder_names_ = find_placeholders(document_);
  if (selected_element_ >= static_cast< int >(document_.elements.size()))
    selected_element_ = -1;
  preview_dirty_ = true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Ouverture et enregistrement des modeles

void Editor::load_document(const TemplateDocument &document) {
  document_         = document;
  // codes d'apercu a jour (code de l'antenne, URL du serveur) : ceux du fichier donneraient un QR plus petit que
  // l'imprime, avant reset_history pour ne pas marquer le modele comme modifie
  apply_live_examples(document_.parameters, document_.category);
  template_path_    = document.path;
  selected_element_ = -1;
  preview_dirty_    = true;
  fit_pending_      = true;
  refresh_placeholders();
  reset_history();
  message_         = "Modèle « " + document_.name + " » ouvert.";
  show_editor_tab_ = true;
}

void Editor::request(PendingAction action, int index) {
  pending_       = action;
  pending_index_ = index;
  if (dirty_)
    unsaved_requested_ = true; // demande d'abord quoi faire des modifications
  else
    run_pending();
}

void Editor::run_pending() {
  const PendingAction action = pending_;
  pending_                   = PendingAction::None;
  if (action == PendingAction::New) {
    new_template();
    message_         = "Nouveau modèle.";
    show_editor_tab_ = true;
  } else if ((action == PendingAction::Open || action == PendingAction::Print) && pending_index_ >= 0
             && pending_index_ < static_cast< int >(document_list_.size())) {
    load_document(document_list_[static_cast< std::size_t >(pending_index_)]);
    if (action == PendingAction::Print) {
      show_editor_tab_ = false; // impression a la main depuis le navigateur : on y reste
      open_print_test();
    }
  }
}

bool Editor::save() {
  if (template_path_.empty()) {
    save_as_requested_ = true; // jamais enregistre : demande un nom de fichier
    return false;
  }
  return save_to(template_path_);
}

bool Editor::save_to(const std::string &name) {
  const std::string file = qr_file_name(name);
  if (file.empty()) {
    message_ = "Entrez un nom de fichier (ex : item.qr).";
    return false;
  }
  std::string                 error;
  const std::filesystem::path path = resolve_template_path(file);
  if (!document_.label_type) { // chaque modele enregistre a son type d'etiquette
    document_.label_type = default_label_type(document_.media, default_label_, default_support_);
    apply_label_type(document_.media, *document_.label_type);
  }
  if (!save_template(document_, path.string(), error)) {
    show_error("Modèle non enregistré : " + error, false); // deja journalise par save_template
    return false;
  }
  template_path_ = file;
  document_.path = file;
  saved_serial_  = serialize_template(document_);
  saved_document_ = document_;
  dirty_         = false;
  message_       = "Modèle enregistré dans " + path.string();
  reload_templates();
  return true;
}

void Editor::base_on(const TemplateDocument &source) {
  document_.elements = source.elements;
  // valeurs d'exemple des placeholders du design importe (apercu), sans ecraser celles deja saisies
  for (const auto &[name, value] : source.parameters)
    document_.parameters.emplace(name, value);
  apply_live_examples(document_.parameters, document_.category);
  selected_element_ = -1;
  preview_dirty_    = true;
  refresh_placeholders();
  message_ = "Design de « " + source.name + " » importé (" + nb(static_cast< long long >(source.elements.size()), "élément")
             + "), réglages du modèle inchangés. Ctrl+Z pour revenir en arrière.";
  show_editor_tab_ = true;
}

void Editor::draw_open_popup() {
  // une seule liste pour « Ouvrir » et « Baser sur... » (jamais ouvertes en meme temps)
  if (open_requested_ || base_requested_) {
    open_for_base_ = base_requested_;
    reload_templates();
    open_filter_.clear();
    ImGui::OpenPopup(open_for_base_ ? "Baser sur un autre modèle" : "Ouvrir un modèle");
    open_requested_ = false;
    base_requested_ = false;
  }
  const bool  base  = open_for_base_;
  const char *title = base ? "Baser sur un autre modèle" : "Ouvrir un modèle";
  const float font  = ImGui::GetFontSize();
  ImGui::SetNextWindowSize(ImVec2(font * 38.0f, font * 24.0f), ImGuiCond_Appearing);
  if (!ImGui::BeginPopupModal(title, nullptr))
    return;
  if (base) {
    ImGui::TextWrapped("Les éléments du modèle choisi remplacent ceux de « %s ». Le nom, l'usage, le format, le type "
                       "d'étiquette et le fichier restent ceux du modèle en cours. Ctrl+Z pour revenir en arrière.",
                       document_.name.c_str());
  }
  ImGui::TextDisabled("Dossier des modèles : %s", templates_dir().string().c_str());
  draw_templates_dir_problem();
  ImGui::SetNextItemWidth(-FLT_MIN);
  if (ImGui::IsWindowAppearing())
    ImGui::SetKeyboardFocusHere();
  ImGui::InputTextWithHint("##filtre", "Rechercher un modèle (nom ou fichier)", &open_filter_);
  int first_match = -1; // Entree ouvre le premier modele de la liste filtree
  ImGui::BeginChild("modeles", ImVec2(0, -ImGui::GetFrameHeightWithSpacing()), ImGuiChildFlags_Borders);
  if (ImGui::BeginTable("liste", 3, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH)) {
    ImGui::TableSetupColumn("Nom", ImGuiTableColumnFlags_WidthStretch, 1.4f);
    ImGui::TableSetupColumn("Fichier", ImGuiTableColumnFlags_WidthStretch, 1.0f);
    ImGui::TableSetupColumn("Usage", ImGuiTableColumnFlags_WidthStretch, 1.0f);
    ImGui::TableHeadersRow();
    const std::string filter = lowercase(open_filter_);
    first_match = -1;
    for (int index = 0; index < static_cast< int >(document_list_.size()); ++index) {
      const TemplateDocument &candidate = document_list_[static_cast< std::size_t >(index)];
      if (!filter.empty() && lowercase(candidate.name).find(filter) == std::string::npos
          && lowercase(candidate.path).find(filter) == std::string::npos)
        continue;
      if (base && !template_path_.empty() && candidate.path == template_path_)
        continue; // pas sur lui-meme
      if (first_match < 0)
        first_match = index;
      ImGui::PushID(index);
      ImGui::TableNextRow();
      ImGui::TableNextColumn();
      if (ImGui::Selectable(candidate.name.c_str(), !base && candidate.path == template_path_, ImGuiSelectableFlags_SpanAllColumns)) {
        ImGui::CloseCurrentPopup();
        if (base)
          base_on(candidate);
        else
          request(PendingAction::Open, index);
      }
      ImGui::TableNextColumn();
      ImGui::TextUnformatted(candidate.path.c_str());
      ImGui::TableNextColumn();
      ImGui::TextUnformatted(category_info(candidate.category).label.c_str());
      ImGui::PopID();
    }
    ImGui::EndTable();
  }
  if (document_list_.empty())
    ImGui::TextDisabled("Aucun modèle (*.qr) dans ce dossier.");
  ImGui::EndChild();
  if (first_match >= 0 && enter_pressed(false)) {
    ImGui::CloseCurrentPopup();
    if (base)
      base_on(document_list_[static_cast< std::size_t >(first_match)]);
    else
      request(PendingAction::Open, first_match);
  }
  if (button("Annuler") || escape_pressed())
    ImGui::CloseCurrentPopup();
  ImGui::SameLine();
  if (button("Actualiser la liste"))
    reload_templates();
  ImGui::EndPopup();
}

void Editor::draw_save_as_popup() {
  const char *title = "Enregistrer le modèle sous";
  if (save_as_requested_) {
    save_as_name_ = template_path_.empty() ? slug(document_.name) + ".qr" : template_path_;
    ImGui::OpenPopup(title);
    save_as_requested_ = false;
  }
  if (!ImGui::BeginPopupModal(title, nullptr, ImGuiWindowFlags_AlwaysAutoResize))
    return;
  ImGui::TextUnformatted("Nom du fichier, dans le dossier des modèles :");
  ImGui::TextDisabled("%s", templates_dir().string().c_str());
  draw_templates_dir_problem();
  if (ImGui::IsWindowAppearing())
    ImGui::SetKeyboardFocusHere();
  ImGui::SetNextItemWidth(ImGui::GetFontSize() * 24.0f);
  const bool        enter  = ImGui::InputText("##fichier", &save_as_name_, ImGuiInputTextFlags_EnterReturnsTrue);
  const std::string file   = qr_file_name(save_as_name_);
  std::error_code   error;
  const bool        exists = !file.empty() && file != template_path_
                     && std::filesystem::exists(resolve_template_path(file), error);
  if (exists)
    ImGui::TextColored(ImVec4(0.85f, 0.45f, 0.0f, 1.0f), "%s existe déjà : il sera remplacé.", file.c_str());
  ImGui::BeginDisabled(file.empty());
  if ((button(exists ? "Remplacer" : "Enregistrer") || enter_pressed() || enter) && !file.empty() && save_to(file)) {
    ImGui::CloseCurrentPopup();
    if (pending_ != PendingAction::None)
      run_pending(); // "Enregistrer" depuis le dialogue des modifications non enregistrees
  }
  ImGui::EndDisabled();
  ImGui::SameLine();
  if (button("Annuler") || escape_pressed()) {
    pending_ = PendingAction::None;
    ImGui::CloseCurrentPopup();
  }
  ImGui::EndPopup();
}

void Editor::draw_unsaved_popup() {
  const char *title = "Modifications non enregistrées";
  if (unsaved_requested_) {
    ImGui::OpenPopup(title);
    unsaved_requested_ = false;
  }
  if (!ImGui::BeginPopupModal(title, nullptr, ImGuiWindowFlags_AlwaysAutoResize))
    return;
  ImGui::Text("Le modèle « %s » a été modifié :", document_.name.c_str());
  const std::vector< std::string > lines = changes();
  for (std::size_t index = 0; index < lines.size() && index < 8; ++index)
    ImGui::BulletText("%s", lines[index].c_str());
  if (lines.size() > 8)
    ImGui::TextDisabled("… et %zu autres modifications.", lines.size() - 8);
  ImGui::TextUnformatted("Enregistrer les modifications avant de continuer ?");
  ImGui::Spacing();
  if (button(template_path_.empty() ? "Enregistrer sous..." : "Enregistrer") || enter_pressed()) {
    ImGui::CloseCurrentPopup();
    if (template_path_.empty())
      save_as_requested_ = true; // l'action en attente suivra l'enregistrement
    else if (save_to(template_path_))
      run_pending();
    else
      pending_ = PendingAction::None;
  }
  ImGui::SameLine();
  if (button("Ne pas enregistrer")) {
    ImGui::CloseCurrentPopup();
    run_pending();
  }
  ImGui::SameLine();
  if (button("Annuler") || escape_pressed()) {
    pending_ = PendingAction::None;
    ImGui::CloseCurrentPopup();
  }
  ImGui::EndPopup();
}

void Editor::draw_export_popup() {
  const char *title = "Exporter en PNG";
  if (export_requested_) {
    ImGui::OpenPopup(title);
    export_requested_ = false;
  }
  if (!ImGui::BeginPopupModal(title, nullptr, ImGuiWindowFlags_AlwaysAutoResize))
    return;
  ImGui::TextUnformatted("Image de l'étiquette, telle qu'imprimée :");
  if (ImGui::IsWindowAppearing())
    ImGui::SetKeyboardFocusHere();
  ImGui::SetNextItemWidth(ImGui::GetFontSize() * 24.0f);
  const bool enter = ImGui::InputText("##png", &export_path_, ImGuiInputTextFlags_EnterReturnsTrue);
  if (button("Exporter") || enter_pressed() || enter) {
    std::string error;
    if (write_png(preview_, export_path_, error))
      message_ = "PNG exporté : " + export_path_;
    else
      show_error("PNG non exporté : " + error, false); // deja journalise par write_png
    ImGui::CloseCurrentPopup();
  }
  ImGui::SameLine();
  if (button("Annuler") || escape_pressed())
    ImGui::CloseCurrentPopup();
  ImGui::EndPopup();
}

// ---------------------------------------------------------------------------------------------------------------------
// Elements

// Zone occupee sur l'etiquette : largeur et hauteur echangees quand l'element est couche
Editor::Box Editor::element_box(const TemplateElement &element) {
  Box box;
  if (element.kind == ElementKind::Text) {
    const TextElement &text = std::get< TextElement >(element.content);
    box                     = { text.x_mm, text.y_mm, text.width_mm, text.height_mm };
  } else if (element.kind == ElementKind::QrCode) {
    const QrElement &qr = std::get< QrElement >(element.content);
    box                 = { qr.x_mm, qr.y_mm, qr.size_mm, qr.size_mm };
  } else if (element.kind == ElementKind::Barcode) {
    const BarcodeElement &barcode = std::get< BarcodeElement >(element.content);
    box                           = { barcode.x_mm, barcode.y_mm, barcode.width_mm, barcode.height_mm };
  } else {
    const ImageElement &image = std::get< ImageElement >(element.content);
    box                       = { image.x_mm, image.y_mm, image.width_mm, image.height_mm };
  }
  if (quarter_turned(element))
    std::swap(box.w, box.h);
  return box;
}

void Editor::set_element_box(TemplateElement &element, Box box) {
  if (quarter_turned(element))
    std::swap(box.w, box.h);
  if (element.kind == ElementKind::Text) {
    TextElement &text = std::get< TextElement >(element.content);
    text.x_mm         = box.x;
    text.y_mm         = box.y;
    text.width_mm     = std::max(0.1f, box.w);
    text.height_mm    = std::max(0.1f, box.h);
  } else if (element.kind == ElementKind::QrCode) {
    QrElement &qr = std::get< QrElement >(element.content);
    qr.x_mm       = box.x;
    qr.y_mm       = box.y;
    qr.size_mm    = std::max(kMinQrMm, std::max(box.w, box.h));
  } else if (element.kind == ElementKind::Barcode) {
    BarcodeElement &barcode = std::get< BarcodeElement >(element.content);
    barcode.x_mm            = box.x;
    barcode.y_mm            = box.y;
    barcode.width_mm        = std::max(0.1f, box.w);
    barcode.height_mm       = std::max(0.1f, box.h);
  } else {
    ImageElement &image = std::get< ImageElement >(element.content);
    image.x_mm          = box.x;
    image.y_mm          = box.y;
    image.width_mm      = std::max(0.1f, box.w);
    image.height_mm     = std::max(0.1f, box.h);
  }
}

bool Editor::has_selection() const {
  return selected_element_ >= 0 && selected_element_ < static_cast< int >(document_.elements.size());
}

TemplateElement *Editor::selected() {
  return has_selection() ? &document_.elements[static_cast< std::size_t >(selected_element_)] : nullptr;
}

void Editor::select(int index) {
  if (index >= 0 && index != selected_element_)
    focus_element_tab_ = true; // affiche les proprietes de l'element choisi
  selected_element_ = index;
}

std::string Editor::unique_id(const std::string &base) const {
  const auto taken = [this](const std::string &id) {
    return std::any_of(document_.elements.begin(), document_.elements.end(), [&](const TemplateElement &element) {
      return element.id == id;
    });
  };
  if (!taken(base))
    return base;
  for (int suffix = 2;; ++suffix)
    if (!taken(base + "-" + std::to_string(suffix)))
      return base + "-" + std::to_string(suffix);
}

void Editor::add_element(TemplateElement element) {
  element.id = unique_id(element.id);
  document_.elements.push_back(std::move(element));
  select(static_cast< int >(document_.elements.size()) - 1);
  refresh_placeholders();
  preview_dirty_ = true;
}

void Editor::delete_selected() {
  if (!has_selection())
    return;
  document_.elements.erase(document_.elements.begin() + selected_element_);
  selected_element_  = -1;
  placeholder_names_ = find_placeholders(document_);
  preview_dirty_     = true;
}

void Editor::duplicate_selected() {
  if (!has_selection())
    return;
  TemplateElement copy = *selected();
  Box             box  = element_box(copy);
  box.x += 1.0f;
  box.y += 1.0f;
  set_element_box(copy, box);
  add_element(copy);
}

void Editor::copy_selected() {
  if (has_selection())
    clipboard_ = *selected();
}

void Editor::paste() {
  if (!clipboard_)
    return;
  Box box = element_box(*clipboard_);
  box.x += 1.0f; // decale chaque collage pour qu'il ne masque pas le precedent
  box.y += 1.0f;
  set_element_box(*clipboard_, box);
  add_element(*clipboard_);
}

void Editor::move_element(int from, int to) {
  const int count = static_cast< int >(document_.elements.size());
  if (from < 0 || from >= count || to < 0 || to >= count || from == to)
    return;
  TemplateElement element = document_.elements[static_cast< std::size_t >(from)];
  document_.elements.erase(document_.elements.begin() + from);
  document_.elements.insert(document_.elements.begin() + to, std::move(element));
  if (selected_element_ == from)
    selected_element_ = to;
  else if (from < selected_element_ && to >= selected_element_)
    --selected_element_;
  else if (from > selected_element_ && to <= selected_element_)
    ++selected_element_;
  preview_dirty_ = true;
}

void Editor::move_selected(int delta) {
  if (has_selection())
    move_element(selected_element_, selected_element_ + delta);
}

void Editor::align_selected(int horizontal, int vertical) {
  TemplateElement *element = selected();
  if (!element)
    return;
  const float width  = static_cast< float >(document_.media.oriented_width_mm());
  const float height = static_cast< float >(document_.media.oriented_height_mm());
  Box         box    = element_box(*element);
  if (horizontal != 2)
    box.x = horizontal < 0 ? 0.0f : horizontal == 0 ? (width - box.w) / 2.0f : width - box.w;
  if (vertical != 2)
    box.y = vertical < 0 ? 0.0f : vertical == 0 ? (height - box.h) / 2.0f : height - box.h;
  set_element_box(*element, box);
  preview_dirty_ = true;
}

void Editor::rotate_selected(int quarters) {
  TemplateElement *element = selected();
  if (!element)
    return;
  // tourne autour du centre de sa zone
  const Box before  = element_box(*element);
  element->rotation = normalize_rotation(element->rotation + quarters * 90);
  Box after         = element_box(*element);
  after.x           = std::round((before.x + (before.w - after.w) / 2.0f) * 100.0f) / 100.0f;
  after.y           = std::round((before.y + (before.h - after.h) / 2.0f) * 100.0f) / 100.0f;
  set_element_box(*element, after);
  preview_dirty_ = true;
}

void Editor::nudge_selected(float dx, float dy) {
  TemplateElement *element = selected();
  if (!element)
    return;
  Box box = element_box(*element);
  box.x   = std::round((box.x + dx) * 100.0f) / 100.0f;
  box.y   = std::round((box.y + dy) * 100.0f) / 100.0f;
  set_element_box(*element, box);
  preview_dirty_ = true;
}

void Editor::handle_shortcuts() {
  // seulement quand l'editeur a le focus et qu'aucun dialogue n'est ouvert
  if (!ImGui::IsWindowFocused(ImGuiFocusedFlags_RootAndChildWindows)
      || ImGui::IsPopupOpen("", ImGuiPopupFlags_AnyPopupId | ImGuiPopupFlags_AnyPopupLevel))
    return;
  const ImGuiIO &io = ImGui::GetIO();
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_S))
    save();
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiMod_Shift | ImGuiKey_S))
    save_as_requested_ = true;
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_N))
    request(PendingAction::New);
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_O))
    open_requested_ = true;
  if (io.WantTextInput || drag_ != DragMode::None)
    return; // un champ de saisie garde ses propres raccourcis (Ctrl+Z, Suppr, fleches...)
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_Z))
    undo();
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_Y) || ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiMod_Shift | ImGuiKey_Z))
    redo();
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_D))
    duplicate_selected();
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_R))
    rotate_selected(1);
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiMod_Shift | ImGuiKey_R))
    rotate_selected(-1);
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_C))
    copy_selected();
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_X)) {
    copy_selected();
    delete_selected();
  }
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_V))
    paste();
  if (ImGui::IsKeyPressed(ImGuiKey_Delete, false) || ImGui::IsKeyPressed(ImGuiKey_Backspace, false))
    delete_selected();
  if (ImGui::IsKeyPressed(ImGuiKey_Escape, false))
    selected_element_ = -1;
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_0) || ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_Keypad0))
    fit_pending_ = true;
  const ImVec2 center(canvas_size_.x / 2.0f, canvas_size_.y / 2.0f);
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_Equal) || ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_KeypadAdd))
    zoom_at(1.25f, center);
  if (ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_Minus) || ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | ImGuiKey_KeypadSubtract))
    zoom_at(0.8f, center);
  if (ImGui::IsKeyPressed(ImGuiKey_PageUp))
    move_selected(1);
  if (ImGui::IsKeyPressed(ImGuiKey_PageDown))
    move_selected(-1);
  // fleches : deplacement fin de l'element (Maj : 1 mm), quand l'etiquette a le focus
  if (canvas_focused_ && has_selection() && !io.KeyCtrl) {
    const float step = io.KeyShift ? 1.0f : 0.1f;
    if (ImGui::IsKeyPressed(ImGuiKey_LeftArrow))
      nudge_selected(-step, 0.0f);
    if (ImGui::IsKeyPressed(ImGuiKey_RightArrow))
      nudge_selected(step, 0.0f);
    if (ImGui::IsKeyPressed(ImGuiKey_UpArrow))
      nudge_selected(0.0f, -step);
    if (ImGui::IsKeyPressed(ImGuiKey_DownArrow))
      nudge_selected(0.0f, step);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Barre d'outils

void Editor::draw_toolbar() {
  if (button("Nouveau"))
    request(PendingAction::New);
  ImGui::SetItemTooltip("Nouveau modèle (Ctrl+N)");
  ImGui::SameLine();
  if (button("Ouvrir..."))
    open_requested_ = true;
  ImGui::SetItemTooltip("Ouvrir un modèle du dossier des modèles (Ctrl+O)");
  ImGui::SameLine();
  if (button("Enregistrer"))
    save();
  ImGui::SetItemTooltip("Enregistrer le modèle (Ctrl+S)");
  ImGui::SameLine();
  if (button("Enregistrer sous..."))
    save_as_requested_ = true;
  ImGui::SetItemTooltip("Enregistrer sous un autre nom de fichier, par ex. pour partir d'un modèle existant (Ctrl+Maj+S)");
  ImGui::SameLine();
  if (button("Baser sur..."))
    base_requested_ = true;
  ImGui::SetItemTooltip("Reprendre tout le design (les éléments) d'un autre modèle, sans toucher au nom, à l'usage, "
                        "au format ni au type d'étiquette de celui-ci.\nPar ex. faire « item à déchirer » à partir "
                        "de item.qr. Ctrl+Z pour revenir en arrière.");
  ImGui::SameLine();
  ImGui::TextDisabled("|");
  ImGui::SameLine();
  ImGui::BeginDisabled(undo_.empty());
  if (button("Annuler"))
    undo();
  ImGui::EndDisabled();
  ImGui::SetItemTooltip("Annuler la dernière modification (Ctrl+Z)");
  ImGui::SameLine();
  ImGui::BeginDisabled(redo_.empty());
  if (button("Rétablir"))
    redo();
  ImGui::EndDisabled();
  ImGui::SetItemTooltip("Rétablir (Ctrl+Y)");
  ImGui::SameLine();
  ImGui::TextDisabled("|");
  ImGui::SameLine();
  if (kLocalPrinting) { // test direct sur l'imprimante branchee ici (Linux seulement)
    if (button("Imprimer un test")) {
      open_print_test();
      message_.clear();
    }
    ImGui::SameLine();
  }
  if (button("Exporter PNG..."))
    export_requested_ = true;

  // modele en cours : nom, fichier, etat
  ImGui::AlignTextToFramePadding();
  ImGui::Text("%s", document_.name.c_str());
  ImGui::SameLine();
  if (template_path_.empty())
    ImGui::TextDisabled("(pas encore enregistré)");
  else
    ImGui::TextDisabled("(%s)", template_path_.c_str());
  if (dirty_) {
    ImGui::SameLine();
    ImGui::TextColored(ImVec4(0.85f, 0.45f, 0.0f, 1.0f), "modifié");
  }
  const std::vector< ValidationIssue > issues = validate(document_);
  ImGui::SameLine();
  ImGui::TextDisabled("|");
  ImGui::SameLine();
  if (!issues.empty())
    ImGui::TextColored(ImVec4(0.8f, 0.2f, 0.1f, 1.0f), "%s", issues.front().message.c_str());
  else
    ImGui::TextDisabled("Modèle valide");
  if (!message_.empty()) {
    ImGui::SameLine();
    ImGui::TextDisabled("|");
    ImGui::SameLine();
    if (!error_message_.empty() && message_ == error_message_)
      ImGui::TextColored(ImVec4(0.8f, 0.2f, 0.1f, 1.0f), "%s", message_.c_str());
    else
      ImGui::TextUnformatted(message_.c_str());
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Calques

void Editor::draw_layers_panel() {
  ImGui::BeginChild("Layers", ImVec2(0, 0), ImGuiChildFlags_Borders);
  ImGui::SeparatorText("Ajouter");
  const float width  = static_cast< float >(document_.media.oriented_width_mm());
  const float height = static_cast< float >(document_.media.oriented_height_mm());
  const float half   = (ImGui::GetContentRegionAvail().x - ImGui::GetStyle().ItemSpacing.x) / 2.0f;
  if (button("Texte", ImVec2(half, 0))) {
    const float box_height = std::min(8.0f, height);
    add_element({ "texte", ElementKind::Text,
                  TextElement{ "Texte", 2.0f, (height - box_height) / 2.0f, std::max(1.0f, width - 4.0f), box_height, 3.0f } });
  }
  ImGui::SetItemTooltip("Zone de texte libre. Les {{placeholders}} sont remplacés à l'impression.\n"
                        "{[Exp. ]{peremption}} : « Exp. » imprimé seulement si la valeur n'est pas vide "
                        "(aussi derrière : {{peremption}[ inclus]}).\n"
                        "{{peremption}![Non périssable]} : « Non périssable » imprimé à la place d'une valeur vide.");
  ImGui::SameLine();
  if (button("QR code", ImVec2(half, 0))) {
    const float size = std::max(kMinQrMm, std::min(16.0f, std::min(width, height) - 4.0f));
    add_element({ "qr", ElementKind::QrCode, QrElement{ "{{code}}", (width - size) / 2.0f, (height - size) / 2.0f, size } });
  }
  if (button("Code-barres", ImVec2(half, 0))) {
    const float bar_width  = std::max(1.0f, width - 4.0f);
    const float bar_height = std::max(1.0f, std::min(12.0f, height - 4.0f));
    add_element({ "code-barres", ElementKind::Barcode,
                  BarcodeElement{ "{{iid}}", (width - bar_width) / 2.0f, (height - bar_height) / 2.0f, bar_width, bar_height } });
  }
  ImGui::SetItemTooltip("Code-barres Code 128 (lettres et chiffres), lisible sur un objet rond.\n"
                        "Pour un item : {{iid}} seul, une URL serait trop longue.");
  ImGui::SameLine();
  if (button("Image", ImVec2(half, 0))) {
    const std::string path = image_files_.empty() ? std::string(LABEL_IMAGES_DIR) + "/protection-civile.png" : image_files_.front();
    add_element({ "image", ElementKind::Image, ImageElement{ path, (width - 10.0f) / 2.0f, (height - 10.0f) / 2.0f, 10.0f, 10.0f, false, 128 } });
  }
  ImGui::SetItemTooltip("Logo ou image PNG / JPEG du dossier images/ des modèles.");
  if (button("Nom de l'antenne", ImVec2(-FLT_MIN, 0))) {
    // {{titre}} : nom de l'antenne des Reglages, centre et en gras sur toute la largeur
    TextElement title{ "{{titre}}", 1.0f, 1.0f, std::max(1.0f, width - 2.0f), 8.0f, 3.0f };
    title.bold                    = true;
    title.align                   = TextAlign::Center;
    document_.parameters["titre"] = label_title_;
    add_element({ "nom-antenne", ElementKind::Text, title });
  }
  ImGui::SetItemTooltip("Ajoute le nom de l'antenne, centré et en gras :\n\n%s\n\n"
                        "Ce texte se change dans Administration > Réglages et s'applique à toutes les étiquettes.",
                        label_title_.c_str());

  ImGui::SeparatorText("Calques");
  ImGui::TextDisabled("En haut de la liste = au premier plan.\nGlissez un calque pour le déplacer.");
  const float buttons_height = ImGui::GetFrameHeightWithSpacing() * 2.0f + ImGui::GetStyle().ItemSpacing.y;
  ImGui::BeginChild("LayerList", ImVec2(0, -buttons_height));
  for (int index = static_cast< int >(document_.elements.size()) - 1; index >= 0; --index) {
    const TemplateElement &element = document_.elements[static_cast< std::size_t >(index)];
    const char            *kind    = element.kind == ElementKind::Text     ? "T"
                                   : element.kind == ElementKind::QrCode  ? "QR"
                                   : element.kind == ElementKind::Barcode ? "|||"
                                                                          : "IMG";
    const std::string      label   = std::string(kind) + "\t" + element.id;
    ImGui::PushID(index); // deux elements peuvent avoir le meme identifiant
    if (ImGui::Selectable(label.c_str(), selected_element_ == index))
      select(index);
    if (ImGui::BeginDragDropSource()) {
      ImGui::SetDragDropPayload("QRPROTEC_LAYER", &index, sizeof(int));
      ImGui::TextUnformatted(label.c_str());
      ImGui::EndDragDropSource();
    }
    if (ImGui::BeginDragDropTarget()) {
      if (const ImGuiPayload *payload = ImGui::AcceptDragDropPayload("QRPROTEC_LAYER"))
        move_element(*static_cast< const int * >(payload->Data), index);
      ImGui::EndDragDropTarget();
    }
    ImGui::PopID();
  }
  if (document_.elements.empty())
    ImGui::TextDisabled("Étiquette vide.");
  ImGui::EndChild();
  const bool selection = has_selection();
  const float third    = (ImGui::GetContentRegionAvail().x - ImGui::GetStyle().ItemSpacing.x * 2.0f) / 3.0f;
  ImGui::BeginDisabled(!selection || selected_element_ + 1 >= static_cast< int >(document_.elements.size()));
  if (button("Avancer", ImVec2(third, 0)))
    move_selected(1);
  ImGui::EndDisabled();
  ImGui::SetItemTooltip("Passer devant l'élément du dessus (Page préc.)");
  ImGui::SameLine();
  ImGui::BeginDisabled(!selection || selected_element_ <= 0);
  if (button("Reculer", ImVec2(third, 0)))
    move_selected(-1);
  ImGui::EndDisabled();
  ImGui::SetItemTooltip("Passer derrière l'élément du dessous (Page suiv.)");
  ImGui::SameLine();
  ImGui::BeginDisabled(!selection);
  if (button("Dupliquer", ImVec2(third, 0)))
    duplicate_selected();
  ImGui::SetItemTooltip("Ctrl+D");
  if (button("Supprimer", ImVec2(-FLT_MIN, 0)))
    delete_selected();
  ImGui::SetItemTooltip("Suppr");
  ImGui::EndDisabled();
  ImGui::EndChild();
}

// ---------------------------------------------------------------------------------------------------------------------
// Etiquette (canevas)

void Editor::fit_view() {
  if (canvas_size_.x <= 1.0f || canvas_size_.y <= 1.0f)
    return;
  const float margin = 24.0f;
  const float width  = static_cast< float >(std::max(1, preview_.width));
  const float height = static_cast< float >(std::max(1, preview_.height));
  zoom_              = std::clamp(std::min((canvas_size_.x - 2.0f * margin) / width, (canvas_size_.y - 2.0f * margin) / height),
                                  kMinZoom, kMaxZoom);
  offset_            = ImVec2((canvas_size_.x - width * zoom_) / 2.0f, (canvas_size_.y - height * zoom_) / 2.0f);
  fit_pending_       = false;
}

// zoom en gardant fixe le point "anchor" (coordonnees dans le canevas)
void Editor::zoom_at(float factor, ImVec2 anchor) {
  const float zoom = std::clamp(zoom_ * factor, kMinZoom, kMaxZoom);
  const float ratio = zoom / zoom_;
  offset_           = ImVec2(anchor.x - (anchor.x - offset_.x) * ratio, anchor.y - (anchor.y - offset_.y) * ratio);
  zoom_             = zoom;
}

void Editor::draw_canvas_panel() {
  ImGui::BeginChild("CanvasPanel", ImVec2(0, 0), ImGuiChildFlags_Borders);
  const ImVec2 center(canvas_size_.x / 2.0f, canvas_size_.y / 2.0f);
  if (button("-"))
    zoom_at(0.8f, center);
  ImGui::SetItemTooltip("Dézoomer (Ctrl+-, ou Ctrl+molette)");
  ImGui::SameLine();
  ImGui::Text("%d %%", static_cast< int >(std::round(zoom_ * 100.0f)));
  ImGui::SameLine();
  if (button("+"))
    zoom_at(1.25f, center);
  ImGui::SetItemTooltip("Zoomer (Ctrl++, ou Ctrl+molette)");
  ImGui::SameLine();
  if (button("Ajuster"))
    fit_pending_ = true;
  ImGui::SetItemTooltip("Afficher toute l'étiquette (Ctrl+0)");
  ImGui::SameLine();
  ImGui::TextDisabled("|");
  ImGui::SameLine();
  ImGui::Checkbox("Grille", &show_grid_);
  ImGui::SetItemTooltip("Grille de 1 mm (traits plus marqués tous les 5 mm), visible quand le zoom le permet.");
  ImGui::SameLine();
  ImGui::Checkbox("Magnétisme", &snap_);
  ImGui::SetItemTooltip("Aligne les éléments déplacés sur une grille de 0,5 mm et sur le centre de l'étiquette.\n"
                        "Maintenez Alt pendant le déplacement pour le désactiver.");
  ImGui::SameLine();
  ImGui::Checkbox("Cadres", &show_frames_);
  ImGui::SetItemTooltip("Affiche le cadre de chaque élément (utile pour les zones de texte).");
  draw_canvas();
  // barre d'etat : position du curseur et aide
  if (cursor_valid_)
    ImGui::Text("x %.1f mm   y %.1f mm", cursor_mm_.x, cursor_mm_.y);
  else
    ImGui::TextDisabled("%.0f x %.0f mm", document_.media.oriented_width_mm(), document_.media.oriented_height_mm());
  ImGui::SameLine();
  ImGui::TextDisabled("|  Aide (?)");
  ImGui::SetItemTooltip(
    "Clic : sélectionner   Glisser : déplacer   Poignées : redimensionner\n"
    "Maj pendant le déplacement : un seul axe   Alt : sans magnétisme\n"
    "Flèches : déplacer de 0,1 mm (Maj : 1 mm)   Suppr : supprimer\n"
    "Ctrl+C / Ctrl+V / Ctrl+D : copier, coller, dupliquer\n"
    "Ctrl+Z / Ctrl+Y : annuler, rétablir   Ctrl+S : enregistrer\n"
    "Molette : défiler (Maj : horizontal)   Ctrl+molette : zoom   Ctrl+0 : ajuster\n"
    "Espace + glisser ou clic molette + glisser : déplacer la vue\n"
    "Clic droit : menu (premier plan, centrer...)"
  );
  ImGui::EndChild();
}

void Editor::draw_canvas() {
  const ImGuiWindowFlags flags = ImGuiWindowFlags_NoScrollbar | ImGuiWindowFlags_NoScrollWithMouse
                               | ImGuiWindowFlags_NoNavInputs | ImGuiWindowFlags_NoMove;
  ImGui::PushStyleColor(ImGuiCol_ChildBg, ImVec4(0.17f, 0.18f, 0.20f, 1.0f));
  ImGui::BeginChild("Canvas", ImVec2(0, -ImGui::GetFrameHeightWithSpacing()), ImGuiChildFlags_Borders, flags);
  ImGui::PopStyleColor();
  canvas_focused_ = ImGui::IsWindowFocused();
  if (preview_dirty_)
    rebuild_preview();
  const ImVec2 origin = ImGui::GetCursorScreenPos();
  const ImVec2 size(std::max(50.0f, ImGui::GetContentRegionAvail().x), std::max(50.0f, ImGui::GetContentRegionAvail().y));
  canvas_size_ = size;
  if (fit_pending_)
    fit_view();
  ImGui::InvisibleButton(
    "##etiquette", size, ImGuiButtonFlags_MouseButtonLeft | ImGuiButtonFlags_MouseButtonRight | ImGuiButtonFlags_MouseButtonMiddle
  );
  ImGui::SetItemKeyOwner(ImGuiKey_MouseWheelY); // la molette sert au canevas, pas au defilement de la fenetre
  ImGui::SetItemKeyOwner(ImGuiKey_MouseWheelX);
  const bool     hovered = ImGui::IsItemHovered();
  const ImGuiIO &io      = ImGui::GetIO();
  const ImVec2   mouse   = io.MousePos;

  // molette : defilement (Maj : horizontal), Ctrl : zoom autour du curseur
  if (hovered && drag_ == DragMode::None) {
    if (io.KeyCtrl && io.MouseWheel != 0.0f)
      zoom_at(std::pow(1.15f, io.MouseWheel), ImVec2(mouse.x - origin.x, mouse.y - origin.y));
    else if (!io.KeyCtrl) {
      float wheel_x = io.MouseWheelH;
      float wheel_y = io.MouseWheel;
      if (io.KeyShift) {
        wheel_x += wheel_y;
        wheel_y = 0.0f;
      }
      offset_.x += wheel_x * 40.0f;
      offset_.y += wheel_y * 40.0f;
    }
  }

  const float  ppmm   = static_cast< float >(document_.media.pixels_per_mm);
  const float  scale  = std::max(0.001f, ppmm * zoom_); // pixels ecran par mm
  const ImVec2 label(origin.x + offset_.x, origin.y + offset_.y);
  const float  width  = static_cast< float >(document_.media.oriented_width_mm());
  const float  height = static_cast< float >(document_.media.oriented_height_mm());
  const auto   screen = [&](float x, float y) { return ImVec2(label.x + x * scale, label.y + y * scale); };
  const ImVec2 mouse_mm((mouse.x - label.x) / scale, (mouse.y - label.y) / scale);
  cursor_valid_ = hovered && mouse_mm.x >= 0.0f && mouse_mm.y >= 0.0f && mouse_mm.x <= width && mouse_mm.y <= height;
  cursor_mm_    = mouse_mm;

  const auto element_at = [&](ImVec2 point) {
    for (int index = static_cast< int >(document_.elements.size()) - 1; index >= 0; --index) {
      const Box box = element_box(document_.elements[static_cast< std::size_t >(index)]);
      if (point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h)
        return index;
    }
    return -1;
  };
  // poignees : 0 haut-gauche, puis sens horaire (1 haut, 2 haut-droite, 3 droite...) ; QR : coins seulement
  const auto handle_point = [&](const Box &box, int handle) {
    const float xs[] = { box.x, box.x + box.w / 2.0f, box.x + box.w, box.x + box.w, box.x + box.w, box.x + box.w / 2.0f, box.x, box.x };
    const float ys[] = { box.y, box.y, box.y, box.y + box.h / 2.0f, box.y + box.h, box.y + box.h, box.y + box.h, box.y + box.h / 2.0f };
    return screen(xs[handle], ys[handle]);
  };
  const auto handle_enabled = [&](int handle) {
    return !(has_selection() && selected()->kind == ElementKind::QrCode && handle % 2 == 1);
  };
  const auto handle_at = [&](ImVec2 point) {
    if (!has_selection())
      return -1;
    const Box box = element_box(*selected());
    for (int handle = 0; handle < 8; ++handle) {
      const ImVec2 at = handle_point(box, handle);
      if (handle_enabled(handle) && std::fabs(point.x - at.x) <= kHandleGrab && std::fabs(point.y - at.y) <= kHandleGrab)
        return handle;
    }
    return -1;
  };

  // debut d'un geste
  const bool space = ImGui::IsKeyDown(ImGuiKey_Space) && !io.WantTextInput;
  if (hovered && drag_ == DragMode::None) {
    if (ImGui::IsMouseClicked(ImGuiMouseButton_Middle) || (space && ImGui::IsMouseClicked(ImGuiMouseButton_Left))) {
      drag_        = DragMode::Pan;
      drag_mouse_  = mouse;
      drag_offset_ = offset_;
    } else if (ImGui::IsMouseClicked(ImGuiMouseButton_Left)) {
      const int handle = handle_at(mouse);
      if (handle >= 0) {
        drag_        = DragMode::Resize;
        drag_handle_ = handle;
      } else {
        select(element_at(mouse_mm));
        drag_ = has_selection() ? DragMode::Move : DragMode::None;
      }
      if (has_selection())
        drag_box_ = element_box(*selected());
      drag_mouse_ = mouse;
    } else if (ImGui::IsMouseClicked(ImGuiMouseButton_Right)) {
      const int hit = element_at(mouse_mm);
      if (hit >= 0)
        select(hit);
      ImGui::OpenPopup("canvas_menu");
    }
  }

  // geste en cours
  guide_x_ = guide_y_ = false;
  if (drag_ != DragMode::None) {
    const bool down = drag_ == DragMode::Pan ? ImGui::IsMouseDown(ImGuiMouseButton_Middle) || ImGui::IsMouseDown(ImGuiMouseButton_Left)
                                             : ImGui::IsMouseDown(ImGuiMouseButton_Left);
    const ImVec2 delta(mouse.x - drag_mouse_.x, mouse.y - drag_mouse_.y);
    if (!down)
      drag_ = DragMode::None;
    else if (drag_ == DragMode::Pan)
      offset_ = ImVec2(drag_offset_.x + delta.x, drag_offset_.y + delta.y);
    else if (has_selection() && ImGui::IsMouseDragging(ImGuiMouseButton_Left)) { // un simple clic ne deplace rien
      const bool  snapping = snap_ && !io.KeyAlt;
      const auto  snapped  = [&](float value) { return snapping ? std::round(value / grid_mm_) * grid_mm_ : value; };
      float       dx       = delta.x / scale;
      float       dy       = delta.y / scale;
      Box         box      = drag_box_;
      if (drag_ == DragMode::Move) {
        if (io.KeyShift) // deplacement sur un seul axe
          (std::fabs(dx) > std::fabs(dy) ? dy : dx) = 0.0f;
        box.x = snapped(box.x + dx);
        box.y = snapped(box.y + dy);
        if (snapping) { // centre de l'etiquette, avec un repere
          const float tolerance = 6.0f / scale;
          if (std::fabs(box.x + box.w / 2.0f - width / 2.0f) < tolerance) {
            box.x    = (width - box.w) / 2.0f;
            guide_x_ = true;
          }
          if (std::fabs(box.y + box.h / 2.0f - height / 2.0f) < tolerance) {
            box.y    = (height - box.h) / 2.0f;
            guide_y_ = true;
          }
        }
      } else {
        const int   handle  = drag_handle_;
        const bool  left    = handle == 0 || handle == 6 || handle == 7;
        const bool  right   = handle >= 2 && handle <= 4;
        const bool  top     = handle <= 2;
        const bool  bottom  = handle >= 4 && handle <= 6;
        const float minimum = selected()->kind == ElementKind::QrCode ? kMinQrMm : 1.0f;
        float       x0 = box.x, y0 = box.y, x1 = box.x + box.w, y1 = box.y + box.h;
        if (left)
          x0 = std::min(snapped(x0 + dx), x1 - minimum);
        if (right)
          x1 = std::max(snapped(x1 + dx), x0 + minimum);
        if (top)
          y0 = std::min(snapped(y0 + dy), y1 - minimum);
        if (bottom)
          y1 = std::max(snapped(y1 + dy), y0 + minimum);
        if (selected()->kind == ElementKind::QrCode) { // reste carre, ancre au coin oppose
          const float side = std::max(x1 - x0, y1 - y0);
          (left ? x0 : x1) = left ? x1 - side : x0 + side;
          (top ? y0 : y1)  = top ? y1 - side : y0 + side;
        }
        box = { x0, y0, x1 - x0, y1 - y0 };
      }
      set_element_box(*selected(), box);
      preview_dirty_ = true;
    }
  }
  if (preview_dirty_)
    rebuild_preview(); // l'element suit la souris dans la meme image

  // curseur
  const int hover_handle = drag_ == DragMode::None && hovered ? handle_at(mouse) : -1;
  const int hover_element = drag_ == DragMode::None && hovered && hover_handle < 0 ? element_at(mouse_mm) : -1;
  if (drag_ == DragMode::Pan || (hovered && space))
    ImGui::SetMouseCursor(ImGuiMouseCursor_Hand);
  else if (drag_ == DragMode::Resize || hover_handle >= 0) {
    const int handle = drag_ == DragMode::Resize ? drag_handle_ : hover_handle;
    ImGui::SetMouseCursor(handle == 0 || handle == 4   ? ImGuiMouseCursor_ResizeNWSE
                          : handle == 2 || handle == 6 ? ImGuiMouseCursor_ResizeNESW
                          : handle == 1 || handle == 5 ? ImGuiMouseCursor_ResizeNS
                                                       : ImGuiMouseCursor_ResizeEW);
  } else if (drag_ == DragMode::Move || hover_element >= 0)
    ImGui::SetMouseCursor(ImGuiMouseCursor_ResizeAll);

  // dessin
  ImDrawList  *draw = ImGui::GetWindowDrawList();
  const ImVec2 label_end(label.x + preview_.width * zoom_, label.y + preview_.height * zoom_);
  draw->PushClipRect(origin, ImVec2(origin.x + size.x, origin.y + size.y), true);
  draw->AddRectFilled(ImVec2(label.x + 4.0f, label.y + 4.0f), ImVec2(label_end.x + 4.0f, label_end.y + 4.0f), IM_COL32(0, 0, 0, 90));
  draw->AddImage(static_cast< ImTextureID >(texture_), label, label_end);
  if (show_grid_) {
    const int step = scale >= 6.0f ? 1 : scale * 5.0f >= 6.0f ? 5 : 0; // pas de grille trop serree
    for (int mm = step; step > 0 && mm < static_cast< int >(std::ceil(width)); mm += step) {
      const ImU32 color = mm % 5 == 0 ? IM_COL32(0, 76, 152, 60) : IM_COL32(0, 76, 152, 25);
      draw->AddLine(screen(static_cast< float >(mm), 0.0f), screen(static_cast< float >(mm), height), color);
    }
    for (int mm = step; step > 0 && mm < static_cast< int >(std::ceil(height)); mm += step) {
      const ImU32 color = mm % 5 == 0 ? IM_COL32(0, 76, 152, 60) : IM_COL32(0, 76, 152, 25);
      draw->AddLine(screen(0.0f, static_cast< float >(mm)), screen(width, static_cast< float >(mm)), color);
    }
  }
  draw->AddRect(label, label_end, IM_COL32(120, 120, 120, 255));
  // cadre des marges du type d'etiquette : rien n'est imprime en dehors (bande grisee), le modele est centre dessus
  if (document_.label_type) {
    const LabelMargins margins = printed_label_type(document_)->design_margins(); // cotes du modele (orientation appliquee)
    if (margins.top > 0.0 || margins.bottom > 0.0 || margins.left > 0.0 || margins.right > 0.0) {
      const ImU32  shade = IM_COL32(120, 120, 120, 70);
      const ImVec2 in_min = screen(static_cast< float >(margins.left), static_cast< float >(margins.top));
      const ImVec2 in_max = screen(width - static_cast< float >(margins.right), height - static_cast< float >(margins.bottom));
      draw->AddRectFilled(label, ImVec2(label_end.x, in_min.y), shade);
      draw->AddRectFilled(ImVec2(label.x, in_max.y), label_end, shade);
      draw->AddRectFilled(ImVec2(label.x, in_min.y), ImVec2(in_min.x, in_max.y), shade);
      draw->AddRectFilled(ImVec2(in_max.x, in_min.y), ImVec2(label_end.x, in_max.y), shade);
      const ImU32 dash_color = IM_COL32(232, 110, 20, 230);
      const float dash       = 6.0f;
      const auto  dashed     = [&](ImVec2 a, ImVec2 b) {
        const float length = std::hypot(b.x - a.x, b.y - a.y);
        for (float t = 0.0f; t < length; t += 2.0f * dash) {
          const float u = t / length, v = std::min(t + dash, length) / length;
          draw->AddLine(ImVec2(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u),
                        ImVec2(a.x + (b.x - a.x) * v, a.y + (b.y - a.y) * v), dash_color, 1.5f);
        }
      };
      dashed(in_min, ImVec2(in_max.x, in_min.y));
      dashed(ImVec2(in_max.x, in_min.y), in_max);
      dashed(in_max, ImVec2(in_min.x, in_max.y));
      dashed(ImVec2(in_min.x, in_max.y), in_min);
    }
  }
  const ImU32 accent = IM_COL32(0, 76, 152, 255);
  for (int index = 0; index < static_cast< int >(document_.elements.size()); ++index) {
    if (index == selected_element_)
      continue;
    const Box box = element_box(document_.elements[static_cast< std::size_t >(index)]);
    if (index == hover_element)
      draw->AddRect(screen(box.x, box.y), screen(box.x + box.w, box.y + box.h), IM_COL32(0, 76, 152, 200), 0.0f, 0, 2.0f);
    else if (show_frames_)
      draw->AddRect(screen(box.x, box.y), screen(box.x + box.w, box.y + box.h), IM_COL32(0, 76, 152, 70));
  }
  if (has_selection()) {
    const Box box = element_box(*selected());
    draw->AddRect(screen(box.x, box.y), screen(box.x + box.w, box.y + box.h), accent, 0.0f, 0, 2.0f);
    for (int handle = 0; handle < 8; ++handle) {
      if (!handle_enabled(handle))
        continue;
      const ImVec2 at = handle_point(box, handle);
      const float  r  = kHandleSize;
      draw->AddRectFilled(ImVec2(at.x - r, at.y - r), ImVec2(at.x + r, at.y + r), IM_COL32(255, 255, 255, 255));
      draw->AddRect(ImVec2(at.x - r, at.y - r), ImVec2(at.x + r, at.y + r), accent, 0.0f, 0, 1.5f);
    }
    if (drag_ != DragMode::None && drag_ != DragMode::Pan) {
      char info[64];
      std::snprintf(info, sizeof(info), "%.1f ; %.1f  -  %.1f x %.1f mm", box.x, box.y, box.w, box.h);
      const ImVec2 at = screen(box.x, box.y + box.h);
      const ImVec2 text_at(at.x, at.y + 6.0f);
      const ImVec2 text_size = ImGui::CalcTextSize(info);
      draw->AddRectFilled(ImVec2(text_at.x - 4.0f, text_at.y - 2.0f),
                          ImVec2(text_at.x + text_size.x + 4.0f, text_at.y + text_size.y + 2.0f), IM_COL32(20, 20, 20, 210), 3.0f);
      draw->AddText(text_at, IM_COL32(255, 255, 255, 240), info);
    }
  }
  const ImU32 guide = IM_COL32(220, 0, 160, 220);
  if (guide_x_)
    draw->AddLine(screen(width / 2.0f, 0.0f), screen(width / 2.0f, height), guide, 1.5f);
  if (guide_y_)
    draw->AddLine(screen(0.0f, height / 2.0f), screen(width, height / 2.0f), guide, 1.5f);
  draw->PopClipRect();
  draw_canvas_menu();
  ImGui::EndChild();
}

void Editor::draw_canvas_menu() {
  if (!ImGui::BeginPopup("canvas_menu"))
    return;
  const bool selection = has_selection();
  if (ImGui::MenuItem("Dupliquer", "Ctrl+D", false, selection))
    duplicate_selected();
  if (ImGui::MenuItem("Copier", "Ctrl+C", false, selection))
    copy_selected();
  if (ImGui::MenuItem("Coller", "Ctrl+V", false, clipboard_.has_value()))
    paste();
  if (ImGui::MenuItem("Supprimer", "Suppr", false, selection))
    delete_selected();
  ImGui::Separator();
  const int last = static_cast< int >(document_.elements.size()) - 1;
  if (ImGui::MenuItem("Premier plan", nullptr, false, selection && selected_element_ < last))
    move_element(selected_element_, last);
  if (ImGui::MenuItem("Avancer", "Page préc.", false, selection && selected_element_ < last))
    move_selected(1);
  if (ImGui::MenuItem("Reculer", "Page suiv.", false, selection && selected_element_ > 0))
    move_selected(-1);
  if (ImGui::MenuItem("Arrière-plan", nullptr, false, selection && selected_element_ > 0))
    move_element(selected_element_, 0);
  ImGui::Separator();
  if (ImGui::MenuItem("Tourner à droite (90°)", "Ctrl+R", false, selection))
    rotate_selected(1);
  if (ImGui::MenuItem("Tourner à gauche (90°)", "Ctrl+Maj+R", false, selection))
    rotate_selected(-1);
  ImGui::Separator();
  if (ImGui::MenuItem("Centrer horizontalement", nullptr, false, selection))
    align_selected(0, 2);
  if (ImGui::MenuItem("Centrer verticalement", nullptr, false, selection))
    align_selected(2, 0);
  ImGui::Separator();
  if (ImGui::MenuItem("Ajuster la vue", "Ctrl+0"))
    fit_pending_ = true;
  ImGui::EndPopup();
}

// ---------------------------------------------------------------------------------------------------------------------
// Proprietes

void Editor::draw_side_panel() {
  ImGui::BeginChild("SidePanel", ImVec2(0, 0), ImGuiChildFlags_Borders);
  ImGui::PushItemWidth(-ImGui::GetFontSize() * 8.0f);
  if (ImGui::BeginTabBar("side_tabs")) {
    if (tab_item("Élément", focus_element_tab_ ? ImGuiTabItemFlags_SetSelected : 0)) {
      if (TemplateElement *element = selected()) {
        // Un ID par element : sinon un champ encore actif quand on clique sur un autre element
        // recopie son texte dans le nouvel element au moment ou il se desactive.
        ImGui::PushID(selected_element_);
        draw_properties(*element);
        ImGui::PopID();
      }
      else
        ImGui::TextWrapped("Cliquez sur un élément de l'étiquette (ou dans les calques) pour le modifier.");
      ImGui::EndTabItem();
    }
    focus_element_tab_ = false;
    if (tab_item("Étiquette")) {
      draw_document_properties();
      ImGui::EndTabItem();
    }
    if (tab_item("Placeholders")) {
      draw_placeholders_panel();
      ImGui::EndTabItem();
    }
    ImGui::EndTabBar();
  }
  ImGui::PopItemWidth();
  ImGui::EndChild();
}

void Editor::draw_document_properties() {
  if (ImGui::InputText("Nom", &document_.name))
    preview_dirty_ = true;
  ImGui::SetItemTooltip("Nom affiché dans la liste des modèles.");
  const CategoryInfo &current = category_info(document_.category);
  if (ImGui::BeginCombo("Usage", current.label.c_str())) {
    for (const CategoryInfo &info : template_categories())
      if (ImGui::Selectable(info.label.c_str(), info.category == document_.category)) {
        document_.category = info.category;
        // valeurs d'exemple pour l'apercu, sans ecraser celles deja saisies
        for (const auto &[name, value] : example_parameters(info.category))
          document_.parameters.emplace(name, value);
        apply_live_examples(document_.parameters, document_.category);
        preview_dirty_ = true;
      }
    ImGui::EndCombo();
  }
  ImGui::SetItemTooltip("%s", current.description.c_str());
  ImGui::TextDisabled("Fichier : %s", template_path_.empty() ? "pas encore enregistré" : template_path_.c_str());

  ImGui::SeparatorText("Format");
  draw_label_type_combo();
  ImGui::BeginDisabled(document_.label_type.has_value()); // format donne par le type
  float width  = static_cast< float >(document_.media.width_mm);
  float height = static_cast< float >(document_.media.height_mm);
  float ppmm   = static_cast< float >(document_.media.pixels_per_mm);
  if (ImGui::InputFloat("Largeur (mm)", &width, 1.0f, 5.0f, "%.1f")) {
    document_.media.width_mm = std::clamp(width, 1.0f, 300.0f);
    preview_dirty_ = fit_pending_ = true;
  }
  if (ImGui::InputFloat("Hauteur (mm)", &height, 1.0f, 5.0f, "%.1f")) {
    document_.media.height_mm = std::clamp(height, 1.0f, 300.0f);
    preview_dirty_ = fit_pending_ = true;
  }
  if (!document_.label_type) {
    int orientation = document_.media.orientation == Orientation::Portrait ? 0 : 1;
    if (ImGui::Combo("Orientation", &orientation, "Portrait\0Paysage\0")) {
      document_.media.orientation = orientation == 0 ? Orientation::Portrait : Orientation::Landscape;
      preview_dirty_ = fit_pending_ = true;
    }
  }
  ImGui::EndDisabled();
  if (document_.label_type)
    draw_design_rotation();
  if (ImGui::InputFloat("Pixels / mm", &ppmm, 1.0f, 1.0f, "%.1f")) {
    document_.media.pixels_per_mm = std::clamp(ppmm, 1.0f, 20.0f);
    preview_dirty_ = fit_pending_ = true;
  }
  ImGui::SetItemTooltip("Résolution de l'imprimante (8 px/mm = 203 dpi : Niimbot B1, imprimantes TSPL / ZPL en 203 dpi).");
  ImGui::TextDisabled("Résolution : %d x %d px", document_.media.width_pixels(), document_.media.height_pixels());

  ImGui::SeparatorText("Valeurs d'aperçu");
  ImGui::TextDisabled("Remplacent les placeholders dans l'aperçu ;\nà l'impression, ce sont les vraies valeurs.\n"
                      "Les URLs et iid courts suivent ceux du serveur\n(code de l'antenne compris) : le QR a la taille du vrai.");
  if (!scanned_values_.empty() && document_.category == TemplateCategory::Item) {
    ImGui::TextColored(ImVec4(0.14f, 0.39f, 0.70f, 1.0f), "● Aperçu avec %s", scanned_label_.c_str());
    ImGui::SetItemTooltip("Dernier item scanné (pile de scans) : ses vraies valeurs remplacent celles ci-dessous "
                          "dans l'aperçu seulement.");
    if (small_button("Revenir aux valeurs d'exemple"))
      show_scanned_item({}, "");
  }
  ImGui::PushID("parameters"); // un parametre peut porter le meme nom qu'un element
  for (const std::string &placeholder : placeholder_names_) {
    ImGui::BeginDisabled(placeholder == "titre");
    if (input_parameter(placeholder, document_.parameters[placeholder]))
      preview_dirty_ = true;
    ImGui::EndDisabled();
    if (placeholder == "titre")
      ImGui::SetItemTooltip("Nom de l'antenne, défini dans Administration > Réglages.");
  }
  if (placeholder_names_.empty())
    ImGui::TextDisabled("Aucun placeholder dans ce modèle.");
  ImGui::PopID();
}

// Sens du modele sur son type d'etiquette : propre au modele, le type (rouleau) ne change pas
void Editor::draw_design_rotation() {
  const LabelType &type    = *document_.label_type;
  const auto       format  = [&](int quarter, const char *name) {
    const bool  turned = quarter % 2 == 1;
    const double w     = turned ? type.design_height_mm() : type.design_width_mm();
    const double h     = turned ? type.design_width_mm() : type.design_height_mm();
    char         text[96];
    std::snprintf(text, sizeof(text), "%s (%s %g x %g mm)", name, w < h ? "portrait" : w > h ? "paysage" : "carré",
                  std::round(w * 10.0) / 10.0, std::round(h * 10.0) / 10.0);
    return std::string(text);
  };
  const std::string labels[] = { format(0, "Comme le type"), format(1, "Quart de tour horaire"),
                                 format(2, "Retourné"), format(3, "Quart de tour anti-horaire") };
  int quarter = normalize_rotation(document_.design_rotation) / 90;
  if (ImGui::BeginCombo("Sens du modèle", labels[quarter].c_str())) {
    for (int option = 0; option < 4; ++option)
      if (ImGui::Selectable(labels[option].c_str(), option == quarter) && option != quarter) {
        document_.design_rotation = option * 90;
        apply_label_type(document_);
        preview_dirty_ = fit_pending_ = true;
      }
    ImGui::EndCombo();
  }
  ImGui::SetItemTooltip("Pour ce modèle seulement : le modèle se dessine dans ce sens et il est tourné à l'impression "
                        "pour tenir sur le même rouleau, dans le même sens de défilement. Le type d'étiquette ne "
                        "change pas (même rouleau chargé, mêmes autres modèles). Quart de tour horaire : le haut "
                        "du modèle se retrouve à droite de l'étiquette telle que le type la dessine.");
  if (quarter % 2 == 1 && !validate(document_).empty())
    ImGui::TextColored(colors::orange, "Vérifiez qu'aucun élément ne dépasse du nouveau format.");
}

void Editor::draw_properties(TemplateElement &element) {
  ImGui::InputText("Identifiant", &element.id);
  ImGui::SetItemTooltip("Nom du calque (pour s'y retrouver).");
  if (element.kind == ElementKind::Text) {
    TextElement &text = std::get< TextElement >(element.content);
    ImGui::TextUnformatted("Texte (Entrée = nouvelle ligne)");
    if (ImGui::InputTextMultiline("##texte", &text.text, ImVec2(-FLT_MIN, ImGui::GetTextLineHeight() * 5.0f))) {
      preview_dirty_ = true;
      refresh_placeholders();
    }
  } else if (element.kind == ElementKind::QrCode) {
    QrElement &qr = std::get< QrElement >(element.content);
    ImGui::TextUnformatted("Contenu du QR code");
    if (ImGui::InputTextMultiline("##payload", &qr.payload, ImVec2(-FLT_MIN, ImGui::GetTextLineHeight() * 3.0f))) {
      preview_dirty_ = true;
      refresh_placeholders();
    }
  } else if (element.kind == ElementKind::Barcode) {
    BarcodeElement &barcode = std::get< BarcodeElement >(element.content);
    ImGui::TextUnformatted("Contenu du code-barres");
    if (ImGui::InputText("##payload", &barcode.payload)) {
      preview_dirty_ = true;
      refresh_placeholders();
    }
  } else {
    ImageElement &image = std::get< ImageElement >(element.content);
    if (!image_files_.empty() && ImGui::BeginCombo("Image", image.path.c_str())) {
      for (const auto &path : image_files_)
        if (ImGui::Selectable(path.c_str(), path == image.path)) {
          image.path     = path;
          preview_dirty_ = true;
        }
      ImGui::EndCombo();
    }
    if (ImGui::InputText("Fichier image", &image.path))
      preview_dirty_ = true;
    ImGui::TextDisabled("PNG ou JPEG, relatif au dossier des modèles :\ndéposez les images dans images/.");
  }

  ImGui::SeparatorText("Position et taille (mm)");
  Box        box     = element_box(element);
  bool       changed = false;
  const bool qr      = element.kind == ElementKind::QrCode;
  changed |= ImGui::InputFloat("X", &box.x, 0.1f, 1.0f, "%.2f");
  changed |= ImGui::InputFloat("Y", &box.y, 0.1f, 1.0f, "%.2f");
  if (qr) {
    if (ImGui::InputFloat("Taille", &box.w, 0.5f, 2.0f, "%.2f")) {
      box.h   = box.w = std::clamp(box.w, kMinQrMm, 100.0f);
      changed = true;
    }
  } else {
    changed |= ImGui::InputFloat("Largeur", &box.w, 0.1f, 1.0f, "%.2f");
    changed |= ImGui::InputFloat("Hauteur", &box.h, 0.1f, 1.0f, "%.2f");
  }
  if (changed) {
    set_element_box(element, box);
    preview_dirty_ = true;
  }
  ImGui::AlignTextToFramePadding();
  ImGui::Text("Rotation : %d°", normalize_rotation(element.rotation));
  ImGui::SameLine();
  if (button("Gauche##rotation"))
    rotate_selected(-1);
  ImGui::SetItemTooltip("Tourner d'un quart de tour vers la gauche (Ctrl+Maj+R)");
  ImGui::SameLine();
  if (button("Droite##rotation"))
    rotate_selected(1);
  ImGui::SetItemTooltip("Tourner d'un quart de tour vers la droite (Ctrl+R)");
  ImGui::TextUnformatted("Aligner sur l'étiquette");
  ImGui::PushID("aligner"); // memes libelles que l'alignement du texte (Gauche, Droite)
  const float third = (ImGui::GetContentRegionAvail().x - ImGui::GetStyle().ItemSpacing.x * 2.0f) / 3.0f;
  if (button("Gauche", ImVec2(third, 0)))
    align_selected(-1, 2);
  ImGui::SameLine();
  if (button("Centre", ImVec2(third, 0)))
    align_selected(0, 2);
  ImGui::SameLine();
  if (button("Droite", ImVec2(third, 0)))
    align_selected(1, 2);
  if (button("Haut", ImVec2(third, 0)))
    align_selected(2, -1);
  ImGui::SameLine();
  if (button("Milieu", ImVec2(third, 0)))
    align_selected(2, 0);
  ImGui::SameLine();
  if (button("Bas", ImVec2(third, 0)))
    align_selected(2, 1);
  ImGui::PopID();

  if (element.kind == ElementKind::Text) {
    TextElement &text = std::get< TextElement >(element.content);
    ImGui::SeparatorText("Texte");
    int font = static_cast< int >(text.font);
    if (ImGui::Combo("Police", &font, "Normale (DejaVu Sans)\0Chasse fixe (DejaVu Sans Mono)\0Pixel, très petite\0")) {
      text.font      = static_cast< TextFont >(font);
      preview_dirty_ = true;
    }
    ImGui::SetItemTooltip("Chasse fixe : tous les caractères ont la même largeur (codes, numéros alignés).\n"
                          "Pixel : police dessinée point par point, sans lissage, lisible jusqu'à 1 pixel par point "
                          "(ligne de 8 px, 1 mm à 203 dpi). La taille est arrondie à un nombre entier de pixels "
                          "par point.");
    if (ImGui::InputFloat("Taille police (mm)", &text.font_size_mm, 0.1f, 0.5f, "%.2f")) {
      text.font_size_mm = std::clamp(text.font_size_mm, 0.5f, 30.0f);
      preview_dirty_    = true;
    }
    if (text.font == TextFont::Pixel) {
      const double ppmm = document_.media.pixels_per_mm > 0.0 ? document_.media.pixels_per_mm : 8.0;
      const int    dot  = pixel_font_dot(text.font_size_mm, ppmm);
      ImGui::TextDisabled("%d px par point : capitales de %d px, ligne de %d px (%.2f mm)", dot,
                          kPixelFontCapHeight * dot, kPixelFontLinePitch * dot, kPixelFontLinePitch * dot / ppmm);
      ImGui::SameLine();
      if (small_button("Plus petite possible")) {
        text.font_size_mm = std::max(0.5f, static_cast< float >(kPixelFontRows / ppmm)); // 1 px par point
        preview_dirty_    = true;
      }
    }
    if (ImGui::Checkbox("Gras", &text.bold))
      preview_dirty_ = true;
    int        align = static_cast< int >(text.align);
    const char *names[] = { "Gauche", "Centré", "Droite" };
    ImGui::TextUnformatted("Alignement du texte");
    ImGui::PushID("alignement_texte");
    for (int option = 0; option < 3; ++option) {
      if (option > 0)
        ImGui::SameLine();
      if (ImGui::RadioButton(names[option], &align, option)) {
        text.align     = static_cast< TextAlign >(align);
        preview_dirty_ = true;
      }
    }
    ImGui::PopID();
  } else if (qr) {
    QrElement &code = std::get< QrElement >(element.content);
    ImGui::SeparatorText("QR code");
    if (ImGui::Combo("Correction", &code.ecc, "L (7 %)\0M (15 %)\0Q (25 %)\0H (30 %)\0"))
      preview_dirty_ = true;
    ImGui::SetItemTooltip("Plus la correction est élevée, plus le QR résiste aux salissures, mais plus il "
                          "contient de modules (donc de petits carrés) pour la même taille.");
    if (ImGui::SliderInt("Marge (modules)", &code.quiet_zone, 0, 4))
      preview_dirty_ = true;
    ImGui::SetItemTooltip("Zone blanche autour du QR, comprise dans sa taille. La norme recommande 4 modules ; "
                          "2 suffisent en général pour une douchette.");
    const int module = qr_module_pixels(code, resolve_parameters(code.payload, document_.parameters),
                                        document_.media.pixels_per_mm);
    if (module >= 3)
      ImGui::TextColored(ImVec4(0.1f, 0.55f, 0.1f, 1.0f), "%d px par module : bonne lisibilité", module);
    else if (module == 2)
      ImGui::TextColored(ImVec4(0.8f, 0.45f, 0.0f, 1.0f), "2 px par module : lisible, sans marge d'erreur");
    else
      ImGui::TextColored(ImVec4(0.8f, 0.1f, 0.1f, 1.0f), "QR trop petit pour son contenu");
    ImGui::TextWrapped("Le masque est choisi automatiquement (le meilleur des 8 de la norme).");
  } else if (element.kind == ElementKind::Barcode) {
    BarcodeElement   &barcode = std::get< BarcodeElement >(element.content);
    const std::string payload = resolve_parameters(barcode.payload, document_.parameters);
    ImGui::SeparatorText("Code-barres (Code 128)");
    if (ImGui::SliderInt("Marge (modules)", &barcode.quiet_zone, 0, 20))
      preview_dirty_ = true;
    ImGui::SetItemTooltip("Zone blanche de chaque côté, comprise dans la largeur. La norme en demande 10 ; "
                          "une douchette se contente souvent de 5.");
    const int module = barcode_module_pixels(barcode, payload, document_.media.pixels_per_mm);
    if (code128_modules(payload).empty())
      ImGui::TextColored(ImVec4(0.8f, 0.1f, 0.1f, 1.0f), "Contenu vide ou non encodable (accents ?)");
    else if (module >= 2)
      ImGui::TextColored(ImVec4(0.1f, 0.55f, 0.1f, 1.0f), "%d px par barre fine : bonne lisibilité", module);
    else if (module == 1)
      ImGui::TextColored(ImVec4(0.8f, 0.45f, 0.0f, 1.0f), "1 px par barre fine : lisible à la douchette, "
                                                         "téléphone à tenir près");
    else
      ImGui::TextColored(ImVec4(0.8f, 0.1f, 0.1f, 1.0f), "Code-barres trop étroit pour son contenu");
    ImGui::TextWrapped("%zu modules pour ce contenu. Sur un objet rond, faites courir le code dans la longueur : "
                       "les barres font le tour de l'objet.", code128_modules(payload).size());
  } else {
    ImageElement &image = std::get< ImageElement >(element.content);
    ImGui::SeparatorText("Rendu noir et blanc");
    if (ImGui::Checkbox("Tramage (niveaux de gris)", &image.dither))
      preview_dirty_ = true;
    if (ImGui::SliderInt("Seuil noir/blanc", &image.threshold, 0, 255))
      preview_dirty_ = true;
  }
  ImGui::Separator();
  if (button("Dupliquer"))
    duplicate_selected();
  ImGui::SetItemTooltip("Ctrl+D");
  ImGui::SameLine();
  if (button("Supprimer"))
    delete_selected();
  ImGui::SetItemTooltip("Suppr");
}

void Editor::insert_placeholder(const std::string &name) {
  const std::string token = "{{" + name + "}}";
  if (selected_element_ < 0 || selected_element_ >= static_cast< int >(document_.elements.size())) {
    ImGui::SetClipboardText(token.c_str());
    message_ = token + " copie dans le presse-papier.";
    return;
  }
  TemplateElement &element = document_.elements[static_cast< std::size_t >(selected_element_)];
  if (element.kind == ElementKind::Text)
    std::get< TextElement >(element.content).text += token;
  else if (element.kind == ElementKind::QrCode)
    std::get< QrElement >(element.content).payload = token;
  else if (element.kind == ElementKind::Barcode)
    std::get< BarcodeElement >(element.content).payload = token;
  else {
    ImGui::SetClipboardText(token.c_str());
    message_ = token + " copie dans le presse-papier.";
    return;
  }
  if (document_.parameters.find(name) == document_.parameters.end()) {
    const Parameters examples = example_parameters(document_.category);
    const auto       example  = examples.find(name);
    document_.parameters[name] = example != examples.end() ? example->second : name;
  }
  refresh_placeholders();
  preview_dirty_     = true;
}

void Editor::draw_placeholders_panel() {
  const CategoryInfo &info = category_info(document_.category);
  ImGui::TextWrapped("Usage du modèle : %s. %s", info.label.c_str(), info.description.c_str());
  ImGui::TextDisabled("Cliquez sur un nom pour l'insérer dans l'élément sélectionné (texte : ajouté à la fin, QR : remplacé).");
  const auto table = [this](const char *id, const std::vector< PlaceholderInfo > &placeholders) {
    if (!ImGui::BeginTable(id, 2, ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerH))
      return;
    ImGui::TableSetupColumn("Placeholder", ImGuiTableColumnFlags_WidthFixed, 160.0f);
    ImGui::TableSetupColumn("Description", ImGuiTableColumnFlags_WidthStretch);
    for (const PlaceholderInfo &placeholder : placeholders) {
      ImGui::TableNextRow();
      ImGui::TableNextColumn();
      const std::string label = "{{" + placeholder.name + "}}";
      if (ImGui::Selectable(label.c_str()))
        insert_placeholder(placeholder.name);
      ImGui::TableNextColumn();
      ImGui::TextWrapped("%s", placeholder.description.c_str());
      ImGui::TextDisabled("ex: %s", live_example(placeholder.name, placeholder.example).c_str());
    }
    ImGui::EndTable();
  };
  if (!info.placeholders.empty()) {
    ImGui::SeparatorText("Spécifiques");
    table("specific", info.placeholders);
  }
  ImGui::SeparatorText("Communs à toutes les étiquettes");
  table("common", common_placeholders());
  if (ImGui::CollapsingHeader("Autres usages")) {
    for (const CategoryInfo &other : template_categories()) {
      if (other.category == document_.category || other.placeholders.empty())
        continue;
      if (ImGui::TreeNode(other.label.c_str())) {
        table(other.id.c_str(), other.placeholders);
        ImGui::TreePop();
      }
    }
  }
}

void Editor::open_print_test() {
  refresh_placeholders();
  print_values_.clear();
  for (const std::string &name : placeholder_names_)
    print_values_[name] = document_.parameters[name];
  print_test_open_          = true;
  print_test_popup_pending_ = true;
}

void Editor::poll_print_task() {
  if (!print_task_.valid() || print_task_.wait_for(std::chrono::milliseconds(0)) != std::future_status::ready)
    return;

  const PrintResult result = print_task_.get();
  if (result.success)
    message_ = "Test imprimé.";
  else
    show_error("Impression : " + result.error);
  if (result.success)
    print_test_open_ = false;
}

void Editor::draw_print_test_popup() {
  if (!print_test_open_)
    return;
  if (print_test_popup_pending_) {
    ImGui::OpenPopup("Valeurs d'impression");
    print_test_popup_pending_ = false;
  }
  poll_print_task();
  bool open = true;
  if (ImGui::BeginPopupModal("Valeurs d'impression", &open, ImGuiWindowFlags_AlwaysAutoResize)) {
    ImGui::TextUnformatted("Renseignez les valeurs du test avant impression.");
    for (const std::string &name : placeholder_names_) {
      input_parameter(name, print_values_[name]);
    }
    if (print_callback_) {
      // impression par la file de l'application (reglages d'imprimante et d'etiquette communs)
      ImGui::TextDisabled("Imprimante et taille d'étiquette : Administration > Réglages.");
      if (button("Imprimer") || enter_pressed()) {
        TemplateDocument test_document = document_;
        test_document.parameters       = print_values_;
        print_callback_(test_document);
        print_test_open_ = false;
      }
    } else {
      ImGui::InputText("Port série", &print_settings_.serial.device);
      int baud = print_settings_.serial.baud_rate;
      if (ImGui::InputInt("Débit", &baud))
        print_settings_.serial.baud_rate = baud;
      int density = print_settings_.density;
      if (ImGui::SliderInt("Densité", &density, 1, 5))
        print_settings_.density = density;
      if (print_task_.valid()) {
        ImGui::TextUnformatted("Impression en cours...");
      } else if (button("Imprimer") || enter_pressed()) {
        TemplateDocument test_document = document_;
        test_document.parameters       = print_values_;
        const RasterImage   test_image = render_template(test_document);
        const PrintSettings settings   = print_settings_;
        print_task_ = std::async(std::launch::async, [this, image = test_image, media = test_document.media, settings]() {
          std::string error;
          if (!printer_.connect(settings, error))
            return PrintResult{ false, "Connexion imprimante: " + error };

          const PrintRequest request{ image, media, settings };
          const bool         printed = printer_.print(request, {}, error);
          printer_.disconnect();
          return PrintResult{ printed, error };
        });
        message_    = "Impression en cours...";
      }
    }
    // ImGui::SameLine();
    // if (!print_task_.valid() && button("Envoyer #20012")) {
    //   const PrintSettings settings = print_settings_;
    //   print_task_ = std::async(std::launch::async, [this, settings]() {
    //     std::string error;
    //     const bool sent = printer_.send_command(settings, "#20012", error);
    //     return PrintResult{ sent, sent ? "Commande #20012 envoyee." : "Envoi de #20012: " + error };
    //   });
    //   message_ = "Envoi de #20012 en cours...";
    // }
    if (!message_.empty())
      ImGui::TextWrapped("%s", message_.c_str());
    ImGui::SameLine();
    if (!print_task_.valid() && (button("Annuler") || escape_pressed())) {
      print_test_open_ = false;
      ImGui::CloseCurrentPopup();
    }
    if (!print_test_open_ && !print_task_.valid())
      ImGui::CloseCurrentPopup();
    ImGui::EndPopup();
  }
  if (!open)
    print_test_open_ = false;
}

// ---------------------------------------------------------------------------------------------------------------------
// Navigateur d'etiquettes : toutes les etiquettes du dossier en grille, celles choisies comme modele
// (Reglages) marquees. Les autres s'impriment a la main (indications, autocollants...).

void Editor::clear_thumbnails() {
  for (Thumbnail &thumbnail : thumbnails_)
    if (thumbnail.texture != 0)
      glDeleteTextures(1, &thumbnail.texture);
  thumbnails_.clear();
}

void Editor::build_thumbnails() {
  clear_thumbnails();
  for (const TemplateDocument &candidate : document_list_) {
    TemplateDocument document = candidate;
    apply_live_examples(document.parameters, document.category);
    fill_example_parameters(document, find_placeholders(document), label_title_);
    const RasterImage image = render_template(document);
    Thumbnail         thumbnail;
    if (image.width > 0 && image.height > 0) {
      upload_texture(image, thumbnail.texture, true);
      thumbnail.width  = image.width;
      thumbnail.height = image.height;
    }
    thumbnails_.push_back(thumbnail);
  }
  thumbnails_dirty_ = false;
}

// Usages imprimes avec ce fichier : celui choisi dans les Reglages, sinon (aucun choix) le premier modele
// du dossier fait pour cet usage, comme a l'impression.
std::vector< std::string > Editor::usages_of(const std::string &file) const {
  std::vector< std::string > usages;
  for (const CategoryInfo &info : template_categories()) {
    if (info.category == TemplateCategory::Generic)
      continue;
    std::string used;
    if (const auto configured = selected_templates_.find(info.id); configured != selected_templates_.end())
      used = configured->second;
    for (const TemplateDocument &candidate : used.empty() ? document_list_ : std::vector< TemplateDocument >{})
      if (candidate.category == info.category) {
        used = candidate.path;
        break;
      }
    if (used == file)
      usages.push_back(info.label);
  }
  return usages;
}

void Editor::draw_browser() {
  if (thumbnails_dirty_ || thumbnails_.size() != document_list_.size())
    build_thumbnails();
  const float font = ImGui::GetFontSize();
  if (button("Nouvelle étiquette"))
    request(PendingAction::New);
  ImGui::SetItemTooltip("Étiquette vierge : indication, autocollant... (usage « Générique », imprimée à la main)");
  ImGui::SameLine();
  if (button("Actualiser"))
    reload_templates();
  ImGui::SetItemTooltip("Relire les modèles du dossier");
  ImGui::SameLine();
  ImGui::SetNextItemWidth(font * 16.0f);
  ImGui::InputTextWithHint("##browser_filter", "Rechercher (nom ou fichier)", &browser_filter_);
  ImGui::SameLine();
  ImGui::SetNextItemWidth(font * 13.0f);
  ImGui::Combo("##browser_show", &browser_show_, "Toutes les étiquettes\0Modèles utilisés\0Imprimées à la main\0");
  ImGui::SameLine();
  ImGui::TextDisabled("(?)");
  ImGui::SetItemTooltip("Marquées « Modèle » : choisies dans Administration > Réglages pour imprimer les étiquettes\n"
                        "de la base (item, lot, scellé...). Les autres ne servent qu'à être imprimées à la main\n"
                        "(bouton « Imprimer... ») : indications, autocollants, consignes...");
  if (!message_.empty()) {
    ImGui::SameLine();
    ImGui::TextDisabled("|");
    ImGui::SameLine();
    ImGui::TextUnformatted(message_.c_str());
  }

  ImGui::BeginChild("browser_grid", ImVec2(0, 0), ImGuiChildFlags_Borders);
  const ImGuiStyle &style   = ImGui::GetStyle();
  const float       card_w  = font * 12.0f;
  const float       thumb_h = font * 8.5f;
  const float       card_h  = thumb_h + ImGui::GetTextLineHeightWithSpacing() * 3.0f + ImGui::GetFrameHeight()
                       + style.WindowPadding.y * 2.0f + style.ItemSpacing.y * 2.0f;
  const int columns = std::max(1, static_cast< int >((ImGui::GetContentRegionAvail().x + style.ItemSpacing.x)
                                                     / (card_w + style.ItemSpacing.x)));
  const std::string filter = lowercase(browser_filter_);
  const ImU32       green  = IM_COL32(40, 150, 70, 255);
  int               shown  = 0;
  for (int index = 0; index < static_cast< int >(document_list_.size()); ++index) {
    const TemplateDocument &candidate = document_list_[static_cast< std::size_t >(index)];
    if (!filter.empty() && lowercase(candidate.name).find(filter) == std::string::npos
        && lowercase(candidate.path).find(filter) == std::string::npos)
      continue;
    const std::vector< std::string > usages = usages_of(candidate.path);
    if ((browser_show_ == 1 && usages.empty()) || (browser_show_ == 2 && !usages.empty()))
      continue;
    if (shown % columns != 0)
      ImGui::SameLine();
    ++shown;
    ImGui::PushID(index);
    const bool current = !template_path_.empty() && candidate.path == template_path_;
    if (current)
      ImGui::PushStyleColor(ImGuiCol_Border, ImGui::GetStyleColorVec4(ImGuiCol_ButtonActive));
    ImGui::BeginChild("card", ImVec2(card_w, card_h), ImGuiChildFlags_Borders, ImGuiWindowFlags_NoScrollbar);
    if (current)
      ImGui::PopStyleColor();

    // apercu, centre sur fond gris clair ; clic : ouvrir dans l'editeur
    const float  inner_w = ImGui::GetContentRegionAvail().x;
    const ImVec2 origin  = ImGui::GetCursorScreenPos();
    if (ImGui::InvisibleButton("thumb", ImVec2(inner_w, thumb_h)))
      request(PendingAction::Open, index);
    const bool  hovered = ImGui::IsItemHovered();
    ImDrawList *draw    = ImGui::GetWindowDrawList();
    draw->AddRectFilled(origin, ImVec2(origin.x + inner_w, origin.y + thumb_h),
                        hovered ? IM_COL32(205, 215, 230, 255) : IM_COL32(225, 225, 225, 255), 4.0f);
    const Thumbnail &thumbnail = thumbnails_[static_cast< std::size_t >(index)];
    if (thumbnail.texture != 0) {
      const float  margin = font * 0.5f;
      const float  scale  = std::min((inner_w - margin * 2.0f) / static_cast< float >(thumbnail.width),
                                     (thumb_h - margin * 2.0f) / static_cast< float >(thumbnail.height));
      const ImVec2 size(static_cast< float >(thumbnail.width) * scale, static_cast< float >(thumbnail.height) * scale);
      const ImVec2 min(origin.x + (inner_w - size.x) / 2.0f, origin.y + (thumb_h - size.y) / 2.0f);
      const ImVec2 max(min.x + size.x, min.y + size.y);
      draw->AddImage(static_cast< ImTextureID >(thumbnail.texture), min, max);
      draw->AddRect(min, max, IM_COL32(150, 150, 150, 255));
    }
    // indicateur : coche verte « Modele » quand l'etiquette sert de modele
    if (!usages.empty()) {
      const char  *text  = "Modèle";
      const ImVec2 text_size = ImGui::CalcTextSize(text);
      const float  pad   = font * 0.25f;
      const float  check = text_size.y;
      const ImVec2 min(origin.x + pad, origin.y + pad);
      const ImVec2 max(min.x + check + text_size.x + pad * 3.0f, min.y + text_size.y + pad * 2.0f);
      draw->AddRectFilled(min, max, green, text_size.y);
      const ImVec2 c(min.x + pad * 1.5f, min.y + pad);
      const ImVec2 points[3] = { ImVec2(c.x + check * 0.15f, c.y + check * 0.55f), ImVec2(c.x + check * 0.4f, c.y + check * 0.8f),
                                 ImVec2(c.x + check * 0.85f, c.y + check * 0.25f) };
      draw->AddPolyline(points, 3, IM_COL32_WHITE, ImDrawFlags_None, std::max(1.5f, font * 0.12f));
      draw->AddText(ImVec2(c.x + check + pad * 0.5f, min.y + pad), IM_COL32_WHITE, text);
    }
    if (hovered) {
      std::string tip = "Cliquer pour modifier « " + candidate.name + " »";
      if (!usages.empty()) {
        tip += "\nModèle choisi pour : ";
        for (std::size_t u = 0; u < usages.size(); ++u)
          tip += (u ? ", " : "") + usages[u];
      }
      ImGui::SetTooltip("%s", tip.c_str());
    }

    ImGui::TextUnformatted(fit_text(candidate.name, inner_w).c_str());
    ImGui::TextDisabled("%s", fit_text(candidate.path, inner_w).c_str());
    if (!usages.empty()) {
      std::string line = "Modèle : ";
      for (std::size_t u = 0; u < usages.size(); ++u)
        line += (u ? ", " : "") + usages[u];
      ImGui::TextColored(ImVec4(0.16f, 0.59f, 0.27f, 1.0f), "%s", fit_text(line, inner_w).c_str());
    } else if (candidate.category == TemplateCategory::Generic)
      ImGui::TextDisabled("Imprimée à la main");
    else
      ImGui::TextDisabled("%s", fit_text(category_info(candidate.category).label + ", pas en modèle", inner_w).c_str());
    if (button("Modifier"))
      request(PendingAction::Open, index);
    ImGui::SameLine();
    ImGui::BeginDisabled(!print_callback_);
    if (button("Imprimer..."))
      request(PendingAction::Print, index);
    ImGui::EndDisabled();
    ImGui::SetItemTooltip("Imprimer cette étiquette à la main (valeurs des champs à saisir)");
    ImGui::EndChild();
    ImGui::PopID();
  }
  draw_templates_dir_problem();
  if (document_list_.empty())
    ImGui::TextDisabled("Aucune étiquette (*.qr) dans %s.", templates_dir().string().c_str());
  else if (shown == 0)
    ImGui::TextDisabled("Aucune étiquette ne correspond.");
  ImGui::EndChild();
}

void Editor::draw() {
  ImGui::Begin("QRProtec - Éditeur d'étiquettes");
  draw_contents();
  ImGui::End();
}

void Editor::draw_contents() {
  if (loaded_templates_dir_ != templates_dir().string())
    reload_templates(); // dossier des modeles change dans les Reglages
  if (ImGui::BeginTabBar("editor_mode")) {
    if (tab_item("Toutes les étiquettes")) {
      draw_browser();
      ImGui::EndTabItem();
    }
    if (tab_item("Édition", show_editor_tab_ ? ImGuiTabItemFlags_SetSelected : 0)) {
      draw_toolbar();
      if (
        ImGui::BeginTable(
          "EditorColumns",
          3,
          ImGuiTableFlags_Resizable | ImGuiTableFlags_BordersInnerV | ImGuiTableFlags_SizingStretchProp
        )
      ) {
        ImGui::TableSetupColumn("Calques", ImGuiTableColumnFlags_WidthStretch, 0.85f);
        ImGui::TableSetupColumn("Étiquette", ImGuiTableColumnFlags_WidthStretch, 2.4f);
        ImGui::TableSetupColumn("Propriétés", ImGuiTableColumnFlags_WidthStretch, 1.35f);
        ImGui::TableNextColumn();
        draw_layers_panel();
        ImGui::TableNextColumn();
        draw_canvas_panel();
        ImGui::TableNextColumn();
        draw_side_panel();
        ImGui::EndTable();
      }
      handle_shortcuts();
      ImGui::EndTabItem();
    }
    show_editor_tab_ = false;
    if (tab_item("Types d'étiquettes", show_types_tab_ ? ImGuiTabItemFlags_SetSelected : 0)) {
      draw_label_types();
      ImGui::EndTabItem();
    }
    show_types_tab_ = false;
    ImGui::EndTabBar();
  }
  draw_open_popup();
  draw_save_as_popup();
  draw_unsaved_popup();
  draw_export_popup();
  draw_print_test_popup();
  track_history();
}

} // namespace qrprotec
