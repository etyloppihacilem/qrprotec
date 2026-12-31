#pragma once

#include "../core/placeholders.hpp"
#include "../core/template.hpp"
#include "../render/raster.hpp"
#include "../printer/printer.hpp"

#include <map>
#include <unordered_map>
#include <vector>
#include <filesystem>
#include <string>
#include <future>
#include <functional>
#include <optional>

#include "imgui.h"

namespace qrprotec {

// Editeur d'etiquettes, organise comme un logiciel de dessin : barre d'outils (nouveau, ouvrir,
// enregistrer, annuler...), calques a gauche, etiquette au centre (selection, deplacement et
// redimensionnement a la souris, zoom), proprietes a droite.
class Editor {
public:
    Editor();
    ~Editor();

    void draw();          // fenetre autonome
    void draw_contents(); // contenu seul (la fenetre est geree par l'application)

    // Reglages de l'application : titre ({{titre}}), taille d'etiquette par defaut, impression via la
    // file de l'application (adaptation au sens de l'etiquette physique)
    void set_label_title(const std::string &title);
    void set_default_media(double width_mm, double height_mm);
    // Etiquettes reglees dans les Reglages et support (ruban ou non) : type construit pour les modeles qui n'en
    // ont pas
    void set_default_label(const PhysicalLabel &label, LabelSupport support);
    void set_print_callback(std::function< void(const TemplateDocument &) > callback) { print_callback_ = std::move(callback); }
    // Modeles choisis dans les Reglages pour chaque usage (id de categorie -> fichier .qr), signales dans le
    // navigateur d'etiquettes
    void set_selected_templates(const std::map< std::string, std::string > &selected) { selected_templates_ = selected; }
    // Apercu d'un modele d'item avec les vraies valeurs d'un item scanne (pile de scans), sans toucher aux valeurs
    // d'apercu du modele (ni a son etat « modifie ») ; values vides : retour aux valeurs d'exemple
    void show_scanned_item(const Parameters &values, const std::string &label);

    // Modifications non enregistrees du modele ouvert (fenetre fermee : popup de l'application)
    bool                       modified() const { return dirty_; }
    std::vector< std::string > changes() const; // descriptif court, une ligne par modification
    const std::string         &document_name() const { return document_.name; }
    bool                       has_file() const { return !template_path_.empty(); }
    bool                       save_current() { return !template_path_.empty() && save_to(template_path_); }
    void                       discard_changes(); // modele remis tel qu'enregistre (ou neuf)
    // Modeles du serveur (app_templates.cpp) : enregistrements faits ici (envoyes au serveur), relecture du dossier
    // apres une mise a jour de la copie locale
    int                        saves() const { return saves_; }
    void                       reload() { reload_templates(); }

private:
    int         saves_ = 0;
    Parameters  scanned_values_; // item scanne montre dans l'apercu (modeles d'item seulement)
    std::string scanned_label_;

    struct PrintResult {
        bool success = false;
        std::string error;
    };

    // Zone d'un element sur l'etiquette en mm (QR : carre)
    struct Box {
        float x = 0.0f, y = 0.0f, w = 0.0f, h = 0.0f;
    };

    enum class DragMode { None, Move, Resize, Pan };
    enum class PendingAction { None, New, Open, Print };

    // Vignette d'une etiquette du navigateur (texture de son apercu)
    struct Thumbnail {
        unsigned int texture = 0;
        int width = 0;
        int height = 0;
    };

    void rebuild_preview();
    void draw_toolbar();
    void draw_layers_panel();
    void draw_canvas_panel();
    void draw_canvas();
    void draw_canvas_menu();
    void draw_side_panel();
    void draw_document_properties();
    void draw_properties(TemplateElement &element);
    void draw_placeholders_panel();
    void insert_placeholder(const std::string &name);
    void refresh_placeholders();
    void draw_print_test_popup();
    void open_print_test();
    void poll_print_task();

    // Types d'etiquettes : reconstruits a la lecture des modeles, un type cree reste en memoire jusqu'a ce qu'un
    // modele qui l'utilise soit enregistre
    struct EditorLabelType {
        LabelType type;
        LabelType saved;       // valeurs lues dans les modeles (pour savoir s'il est modifie)
        bool in_files = false; // utilise par au moins un modele enregistre
        int uses = 0;          // nombre de modeles enregistres qui l'utilisent
        bool conflict = false; // meme nom, valeurs differentes selon les modeles
    };
    void rebuild_label_types();
    void draw_label_types();
    void draw_label_type_combo();
    void draw_design_rotation();
    int find_label_type(const std::string &name) const;
    bool apply_label_type_to_models(int index); // enregistre le type modifie dans les modeles qui l'utilisent

    // Navigateur d'etiquettes : grille de toutes les etiquettes du dossier avec leur apercu
    void draw_browser();
    void build_thumbnails();
    void clear_thumbnails();
    std::vector< std::string > usages_of(const std::string &file) const; // usages pour lesquels le fichier est choisi

    // Modeles : ouverture, enregistrement, modifications non enregistrees
    void draw_open_popup();
    void draw_save_as_popup();
    void draw_unsaved_popup();
    void draw_export_popup();
    void request(PendingAction action, int index = -1);
    void run_pending();
    bool save();
    bool save_to(const std::string &file);
    void load_document(const TemplateDocument &document);
    // « Baser sur... » : remplace le design (elements) par celui d'un autre modele, sans toucher au nom, a
    // l'usage, au format, au type d'etiquette ni au fichier du modele en cours. Annulable (Ctrl+Z).
    void base_on(const TemplateDocument &source);

    // Historique (annuler / retablir) et etat "modifie"
    void reset_history();
    void track_history();
    void undo();
    void redo();
    bool dirty() const { return dirty_; }

    // Elements
    bool has_selection() const;
    TemplateElement *selected();
    void select(int index);
    void add_element(TemplateElement element);
    void delete_selected();
    void duplicate_selected();
    void copy_selected();
    void paste();
    void move_selected(int delta); // +1 : vers l'avant (au-dessus), -1 : vers l'arriere
    void move_element(int from, int to);
    void align_selected(int horizontal, int vertical); // -1 / 0 / 1, 2 = inchange
    void rotate_selected(int quarters); // +1 : quart de tour horaire, -1 : anti-horaire
    void nudge_selected(float dx, float dy);
    void handle_shortcuts();

    static Box element_box(const TemplateElement &element);
    static void set_element_box(TemplateElement &element, Box box);
    std::string unique_id(const std::string &base) const;

    // Vue de l'etiquette : zoom (pixels ecran par pixel d'etiquette) et decalage dans le canevas
    void fit_view();
    void zoom_at(float factor, ImVec2 anchor);

    void reload_templates();
    void new_template();

    TemplateDocument document_;
    RasterImage preview_;
    int selected_element_ = -1;
    bool preview_dirty_ = true;
    std::string message_;
    std::string error_message_; // message_ affiche en rouge tant qu'il vaut celui-ci
    void        show_error(const std::string &message, bool log = true); // message_ en rouge (+ journal systeme)
    std::string export_path_ = "label.png";
    std::string template_path_ = "";
    unsigned int texture_ = 0;
    int texture_width_ = 0;
    int texture_height_ = 0;
    bool print_test_open_ = false;
    bool print_test_popup_pending_ = false;
    std::vector<std::string> placeholder_names_;
    std::unordered_map<std::string, std::string> print_values_;
    PrintSettings print_settings_;
    AnyPrinter printer_;
    std::future<PrintResult> print_task_;

    std::string label_title_ = "PROTECTION CIVILE\nPARIS CENTRE";
    double default_width_mm_ = 40.0;
    double default_height_mm_ = 30.0;
    PhysicalLabel default_label_;
    LabelSupport default_support_ = LabelSupport::Direct;
    std::function< void(const TemplateDocument &) > print_callback_;

    std::string loaded_templates_dir_;
    std::vector<std::filesystem::path> qr_files_;
    std::vector<std::string> image_files_; // relatifs au dossier des modeles (images/...)
    std::vector<TemplateDocument> document_list_;
    std::vector<Thumbnail> thumbnails_; // une par modele de document_list_, creees a l'affichage
    bool thumbnails_dirty_ = true;
    std::map< std::string, std::string > selected_templates_;
    std::string browser_filter_;
    int browser_show_ = 0;     // 0 : toutes, 1 : utilisees comme modele, 2 : a la main seulement
    bool show_editor_tab_ = false; // bascule sur l'onglet Edition (etiquette ouverte depuis le navigateur)
    bool show_types_tab_ = false;  // bascule sur l'onglet Types d'etiquettes
    std::vector<EditorLabelType> label_types_;
    int selected_label_type_ = -1;
    // type dont les marges sont affichees cote par cote alors qu'elles sont encore egales (case decochee)
    int margins_per_side_type_ = -1;
    std::string label_types_message_;

    // Historique
    std::vector<TemplateDocument> undo_;
    std::vector<TemplateDocument> redo_;
    TemplateDocument committed_;
    std::string committed_serial_;
    std::string saved_serial_;
    TemplateDocument saved_document_; // modele tel qu'enregistre (ou neuf) : descriptif des modifications
    bool dirty_ = false;

    // Dialogues
    bool open_requested_ = false;
    bool base_requested_ = false; // meme liste que « Ouvrir », pour « Baser sur... »
    bool open_for_base_ = false;  // la liste ouverte est celle de « Baser sur... »
    bool save_as_requested_ = false;
    bool unsaved_requested_ = false;
    bool export_requested_ = false;
    PendingAction pending_ = PendingAction::None;
    int pending_index_ = -1;
    std::string save_as_name_;
    std::string open_filter_;

    // Canevas
    float zoom_ = 1.0f;
    ImVec2 offset_ = ImVec2(0.0f, 0.0f);
    bool fit_pending_ = true;
    ImVec2 canvas_size_ = ImVec2(0.0f, 0.0f);
    bool show_grid_ = true;
    bool snap_ = true;
    bool show_frames_ = true;
    float grid_mm_ = 0.5f;
    DragMode drag_ = DragMode::None;
    int drag_handle_ = -1;
    ImVec2 drag_mouse_ = ImVec2(0.0f, 0.0f);
    ImVec2 drag_offset_ = ImVec2(0.0f, 0.0f);
    Box drag_box_;
    bool guide_x_ = false; // repere de centrage affiche pendant un deplacement
    bool guide_y_ = false;
    bool canvas_focused_ = false;
    bool cursor_valid_ = false;
    ImVec2 cursor_mm_ = ImVec2(0.0f, 0.0f);
    bool focus_element_tab_ = false;
    std::optional<TemplateElement> clipboard_;
};

} // namespace qrprotec
