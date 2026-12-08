/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          scan_stack.hpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

#include "../core/codes.hpp"
#include "../core/json.hpp"
#include "../inateck/inateck_worker.hpp"

#include <map>
#include <set>
#include <string>
#include <vector>

namespace qrprotec {

enum class EntryState { Pending, Ok, Error };

struct ScanEntry {
    int                        id = 0;
    ParsedScan                 scan;
    ScanSource                 source = ScanSource::Manual;
    EntryState                 state  = EntryState::Pending;
    std::string                title;  // ex: "Compresses steriles"
    std::string                detail; // ex: "Lot Sac A" / "Inconnu en base"
    bool                       expired   = false;
    bool                       duplicate = false;
    bool                       warning   = false; // item signale disparu/supprime...
    std::vector< std::string > pack_items;       // iids contenus dans un paquet scelle
    std::string                place;            // verif : lot de la derniere etiquette scannee avant (assign_items)
    double                     highlight_until = 0.0; // rescanne : ligne surlignee brievement
    // item a taches (etiquette de taches) : hors des iids tant que ses taches ne sont pas toutes cochees
    bool                       tasks_pending = false;
    bool                       tasks_done    = false;
    // bouteille (ItemType.gauge) : pression relevee sur la jauge (bar), -1 : pas encore ; tant qu'elle ne l'est pas
    // pendant une vérif, l'item reste hors des iids (tasks_pending)
    int                        gauge         = -1;
    std::string                at;               // heure du scan (UTC ISO) : envoyee avec la verif (scanned_at)
    Json                       data;             // reponse de l'API
};

// Lot cible, defini en scannant l'etiquette privee d'un lot.
struct TargetLot {
    std::string id;
    std::string key;
    std::string name;
    bool        valid() const { return !id.empty(); }
};

// Ce que la pile contient, vu par les autres fenetres du poste (reperes, filtre « Pile », saut au dernier scan) :
// recalcule a chaque image par App::update_pile, a partir des scans reconnus (ni erreurs, ni doublons).
struct PileSelection {
    std::set< std::string >         iids;  // items scannes et contenu des paquets scannes
    std::map< std::string, int >    types; // type d'item -> nombre d'items de la pile
    std::map< std::string, int >    lots;  // lot -> items de la pile ranges dedans ou dans un de ses sous-lots
    std::set< std::string >         packs; // paquets fermes scannes
    std::string                     target_lot; // lot de l'etiquette cle scannee
    // dernier scan reconnu (item ou paquet) : la fenetre de travail le choisit (niveau 3)
    std::string                     last_iid;
    std::string                     last_type;
    std::string                     last_lot;
    std::string                     last_pack;
    int                             event = 0; // augmente a chaque nouveau scan reconnu
    std::string                     key;       // contenu : change des que la pile change (listes filtrees a refaire)

    bool empty() const { return iids.empty() && packs.empty() && target_lot.empty(); }
    int  type_count(const std::string &type) const;
    int  lot_count(const std::string &lot) const;
};

class ScanStack {
  public:
    ScanEntry &add(const ParsedScan &scan, ScanSource source);
    ScanEntry *find(int id);
    ScanEntry *find_code(const std::string &raw); // entree deja scannee avec ce code (hors erreurs)
    ScanEntry *find_item(const std::string &iid); // item deja scanne, par son etiquette d'item ou de taches
    void       remove(int id);
    void       remove_duplicates();
    void       remove_errors();
    void       undo_last();
    void       clear();

    const std::vector< ScanEntry > &entries() const { return entries_; }
    std::vector< ScanEntry >       &entries() { return entries_; }
    bool                            empty() const { return entries_.empty(); }

    // iids a envoyer a l'API : items scannes + contenu des paquets, sans doublons ni erreurs ni items dont les
    // taches restent a faire.
    std::vector< std::string > iids() const;
    bool                       contains_iid(const std::string &iid) const;
    std::size_t                expired_count() const;

    TargetLot target;

  private:
    void refresh_duplicates();

    std::vector< ScanEntry > entries_;
    int                      next_id_ = 1;
};

} // namespace qrprotec
