// Copie locale des modeles d'etiquettes gardes par le serveur (database/inventory/label_templates.py) : chaque poste
// imprime depuis un dossier a lui (templates_cache_dir), tenu a jour en comparant les empreintes SHA-256. Les
// modifications faites au poste (editeur, types d'etiquettes ajoutes) partent au serveur ; ce qui a change des deux
// cotes est garde sous un autre nom. Voir docs/technique/web-bureau-editeur.md.
#pragma once

#include "update_check.hpp"
#include "../net/websocket.hpp"

#include <filesystem>
#include <map>
#include <string>
#include <vector>

namespace qrprotec {

using Digests = std::map< std::string, std::string >; // nom de fichier -> empreinte SHA-256 (hexadecimal)

// (sha256_hex : core/update_check.hpp ; base64_encode : net/websocket.hpp)
bool base64_decode(const std::string &text, std::string &data);

// Dossier de la copie locale : ~/.config/qrprotec/modeles-serveur (vide si le dossier de l'utilisateur est inconnu)
std::filesystem::path templates_cache_dir();

// Empreintes des fichiers d'un dossier dont le nom finit par `suffixes` (ex : {".qr"}), fichiers caches exclus
Digests local_digests(const std::filesystem::path &directory, const std::vector< std::string > &suffixes);

// Ce qui a ete recu du serveur la derniere fois (empreintes), dans <dossier>/.serveur.json
struct SyncManifest {
    Digests templates;
    Digests images;
};
SyncManifest load_manifest(const std::filesystem::path &directory);
bool         save_manifest(const std::filesystem::path &directory, const SyncManifest &manifest, std::string &error);

// Actions pour accorder la copie locale et le serveur, pour une sorte de fichiers (modeles ou images)
struct SyncPlan {
    std::vector< std::string > download;  // nouveau ou change au serveur, intact ici : copie du serveur
    std::vector< std::string > upload;    // change ici, intact au serveur : envoi (empreinte de depart = manifeste)
    std::vector< std::string > create;    // nouveau ici (ou supprime au serveur mais change ici) : envoi d'un nouveau
    std::vector< std::string > remove;    // supprime au serveur, intact ici : retire de la copie
    std::vector< std::string > conflict;  // change des deux cotes : copie d'ici gardee sous un autre nom, puis download
    bool empty() const;
};
SyncPlan plan_sync(const Digests &server, const Digests &local, const Digests &manifest);

// Nom libre pour garder la version du poste d'un fichier en conflit : item.qr -> item-poste.qr, item-poste-2.qr...
std::string conflict_name(const std::string &name, const Digests &taken);

} // namespace qrprotec
