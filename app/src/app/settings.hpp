/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          settings.hpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

#include "../inateck/inateck_worker.hpp"
#include "../net/http.hpp"
#include "../printer/printer.hpp"
#include "../render/raster.hpp"

#include <filesystem>
#include <map>
#include <string>
#include <utility>
#include <vector>

namespace qrprotec {

// Position d'une fenetre en fraction de la zone de travail (independant de la resolution).
struct WindowLayout {
    bool  open = false;
    float x    = 0.0f;
    float y    = 0.0f;
    float w    = 0.3f;
    float h    = 0.5f;
};

struct AppSettings {
    // Connexion au back : API locale (meme machine, port non expose) par defaut, ou back distant en
    // HTTPS avec une cle de front (`qrprotec-manage frontkey add NOM` sur le serveur). Les variables
    // d'environnement QRPROTEC_API_URL, QRPROTEC_API_TOKEN, QRPROTEC_API_KEY et QRPROTEC_API_CA_FILE
    // (kiosk : /etc/qrprotec/front-api.conf) priment sur ces valeurs.
    std::string api_url = "http://127.0.0.1:8001";
    std::string api_token;   // jeton optionnel de l'API locale (QRPROTEC_LOCAL_API_TOKEN du back)
    std::string api_key;     // cle de front distant (en-tete X-QRProtec-Key)
    std::string api_ca_file; // HTTPS : certificat de l'autorite du serveur (ex. autorite interne de Caddy)

    // Interface
    float font_size             = 18.0f;
    int   inactivity_minutes    = 15;   // 0 = jamais
    // Machine partagee (kiosk, poste commun) : reinitialisation apres inactivite et session perdue au redemarrage.
    // Decochee (poste personnel) : l'utilisateur reste connecte jusqu'a « Se deconnecter » (voir StoredLogin).
    bool  shared_machine        = true;
    // Pile de scans : affichage de sa fenetre (0 toujours ; 1 des qu'elle contient un scan, par defaut sur tous les
    // postes, kiosk partage compris ; 2 masquee, F1 l'ouvre ; l'ancien -1 « selon la machine » est lu 1), et lien avec les
    // autres fenetres (0 aucun ; 1 reperes ; 2 reperes et filtre « Pile » ; 3 en plus, le dernier scan choisi). Le
    // filtre se coche tout seul dans la fenetre de travail au premier scan, sauf si scan_stack_auto_filter est decoche.
    int   scan_stack_display     = 1;
    int   scan_stack_level       = 3;
    bool  scan_stack_auto_filter = true;
    // Options de debug (admins seulement, verifie aussi par le serveur) : lots inacceptables en vrai autorises
    // (items perimes, supprimes, remplaces, desactives... ranges dans un lot), pour tester l'affichage.
    bool  debug_options         = false;
    bool  auto_update           = true; // macOS : mises a jour automatiques depuis les releases GitHub
    int   expiring_soon_days    = 30;
    int   order_lead_days       = 15; // previsions : delai de livraison d'une commande
    int   forecast_history_months = 6; // previsions : mois d'historique pour mesurer la consommation
    // Tableau de bord de la TECH : echelle des graphes (0 : 12 derniers mois, 1 : par annee, 2 : annees comparees mois
    // par mois) et graphe en option du cout des perimes jetes
    int   dashboard_scale        = 0;
    bool  dashboard_expired_cost = false;

    // Impression
    PrintSettings                        print;
    // Front d'un autre ordinateur (cle de front) : « Imprimer » envoie les etiquettes au poste, sauf si une
    // imprimante est branchee ici
    bool                                 print_here = false;
    // Etiquettes chargees dans l'imprimante : largeur dans le sens de la tete, hauteur dans le sens du
    // defilement. Un modele dans l'autre sens est tourne d'un quart de tour a l'impression.
    float                                label_width_mm      = 40.0f;
    float                                label_height_mm     = 30.0f;
    bool                                 rotate_counterclockwise = false;
    bool                                 flip_labels             = false;
    std::string                          label_title = "PROTECTION CIVILE\nPARIS CENTRE"; // {{titre}}
    std::map< std::string, std::string > label_templates; // id de categorie -> fichier .qr
    std::string                          templates_dir; // vide = app/templates du depot (voir core/paths.hpp)
    // code de l'antenne du serveur (/api/health/ code_prefix), garde pour lire les etiquettes hors connexion
    std::string                          code_prefix;
    // URL publique du serveur (/api/health/ public_base_url) : devant les URLs d'exemple de l'editeur d'etiquettes,
    // pour un apercu de la taille du vrai QR
    std::string                          public_base_url;

    // Signal de mauvais scan
    bool               sound_enabled = true;
    int                remote_scanner_timeout_minutes = 5; // telephone-douchette : fermeture apres deconnexion
    std::string        beep_command; // vide = bip integre (aplay/paplay). %f = fichier wav genere
    bool               flash_enabled     = true;
    bool               flash_in_sdk_mode = true;
    ScannerErrorSignal scanner_signal;

    // Disposition par defaut (restauree a la reinitialisation) : layout en mode normal (et sans connexion),
    // gestion_layout en mode gestion (Etat des lots en haut, tableau de bord de la TECH en bas)
    std::map< std::string, WindowLayout > layout;
    std::map< std::string, WindowLayout > gestion_layout;
    static constexpr int                  kLayoutVersion = 3; // les dispositions plus anciennes sont ignorees

    static AppSettings           defaults();
    static std::filesystem::path file_path();
    void                         load();
    bool                         save(std::string &error) const;
    // reglages du fichier (cle, valeur ecrite), sans la disposition des fenetres ni les modeles par usage
    std::vector< std::pair< std::string, std::string > > values() const;
    PhysicalLabel                physical_label() const;
    ApiEndpoint                  api_endpoint() const; // reglages + variables d'environnement
    // Valeur imposee par l'environnement (QRPROTEC_API_URL...) ou nullptr
    static const char           *api_env(const char *name);
};

// Derniere connexion d'une machine non partagee, relue au demarrage pour reconnecter l'utilisateur (le serveur
// redemande le PIN s'il en a un). Fichier a part (session.conf, lisible par son seul proprietaire) : il contient
// la cle du badge, et il est efface par « Se deconnecter » ou en recochant « Machine partagee ».
struct StoredLogin {
    std::string matricule; // connexion par badge : matricule et cle
    std::string key;
    std::string nom;       // connexion sans badge : nom et prenom, le PIN est redemande
    std::string prenom;

    // connexion par la passkey du navigateur (poste non kiosk) : matricule seul, rien de secret ; au redemarrage la
    // fenetre de connexion propose la passkey en premier
    bool        passkey = false;

    bool badge() const { return !matricule.empty() && !key.empty(); }
    bool by_name() const { return !nom.empty() && !prenom.empty(); }
    bool by_passkey() const { return passkey && !matricule.empty(); }
    bool empty() const { return !badge() && !by_name() && !by_passkey(); }

    static std::filesystem::path file_path();
    static StoredLogin           load();
    bool                         save(std::string &error) const;
    static void                  clear();
};

} // namespace qrprotec
