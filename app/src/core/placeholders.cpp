/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          placeholders.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 15:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "placeholders.hpp"

#include "codes.hpp"

#include <algorithm>
#include <cctype>

namespace qrprotec {

namespace {

std::vector< PlaceholderInfo > item_type_placeholders() {
  return {
    { "type", "Code du type d'item (6 caractères)", "compre" },
    { "type_name", "Nom du type d'item", "Compresses stériles" },
    { "peremption", "Date de péremption JJ/MM/AAAA (vide si non périssable)", "31/12/2027" },
    { "peremption_iso", "Date de péremption AAAA-MM-JJ", "2027-12-31" },
    { "peremption_short", "Date de péremption MM/AAAA", "12/2027" },
    { "tear_notice", "« Déchirer avant utilisation » pour un type à étiquette à déchirer (vide sinon)",
      "Déchirer avant utilisation" },
  };
}

std::vector< PlaceholderInfo > lot_placeholders() {
  return {
    { "lot_id", "Identifiant du lot", "sacpse00000001" },
    { "lot_name", "Nom du lot", "Sac PSE1 n°1" },
    { "lot_type", "Code du type de lot", "sacpse" },
    { "lot_type_name", "Nom du type de lot", "Sac PSE1" },
    { "lot_parent_name", "Lot qui contient ce lot (vide si aucun)", "B+ n°1" },
    { "lot_global_name", "Lot global (le lot lui-même s'il n'est dans aucun lot)", "VPS 1" },
    { "lot_path", "Chemin du lot, du lot global au lot", "VPS 1 › B+ n°1 › Sac O2" },
    { "lot_url", "URL publique de vérif (QR de l'étiquette publique)", "https://example.com/verif?lot=sacpse00000001" },
  };
}

// Placeholders de chaque item d'une planche, sans leur numero
std::vector< PlaceholderInfo > sheet_item_placeholders() {
  return {
    { "code", "Contenu du QR code (iid court)", "serphy20271231NA1" },
    { "type_name", "Nom du type d'item", "Sérum phy" },
    { "exp", "Date de péremption JJ/MM/AAAA (vide si non périssable)", "31/12/2027" },
    { "peremption_short", "Date de péremption MM/AAAA", "12/2027" },
    { "iid", "Identifiant unique de l'item", "serphy20271231000000A1" },
    { "iid_short", "Identifiant en forme courte", "serphy20271231NA1" },
    { "type", "Code du type d'item", "serphy" },
  };
}

std::vector< CategoryInfo > build_categories() {
  std::vector< CategoryInfo > categories;
  categories.push_back({ TemplateCategory::Generic, "generic", "Générique", "Modèle libre, sans données de la base.", {} });

  // Etiquettes d'items : 3 styles (choisis par type d'item : QR de l'URL, petit QR ou code-barres de l'iid seul),
  // chacun en version normale, liste de taches (types a taches) ou a dechirer (types a etiquette a dechirer)
  struct ItemStyle {
    const char *id, *label, *code;
  };
  const ItemStyle styles[] = {
    { "", "", "Le QR code doit contenir {{item_url}} ({{iid}} seul reste lu, mais n'ouvre pas le front web)." },
    { "_small", " - QR réduit",
      "Petit QR code de {{iid}} seul, moins déformé sur un objet rond (il n'ouvre pas le front web)." },
    { "_barcode", " - code-barres",
      "Code-barres de {{iid}} seul (une URL serait trop longue), lisible sur un objet rond." },
  };
  const TemplateCategory plain[]  = { TemplateCategory::Item, TemplateCategory::ItemSmall, TemplateCategory::ItemBarcode };
  const TemplateCategory tasks[]  = { TemplateCategory::TaskItem, TemplateCategory::TaskItemSmall,
                                      TemplateCategory::TaskItemBarcode };
  const TemplateCategory torn[]   = { TemplateCategory::ItemTear, TemplateCategory::ItemSmallTear,
                                      TemplateCategory::ItemBarcodeTear };
  const auto item_common = [](CategoryInfo &info, const char *iid_example) {
    info.placeholders.push_back({ "iid", "Identifiant unique de l'item", iid_example });
    info.placeholders.push_back({ "iid_short",
                                  "Identifiant en forme courte (D : sans date, N : zéros du compteur), lu comme l'iid",
                                  compact_iid(iid_example) });
    for (const PlaceholderInfo &placeholder : item_type_placeholders())
      info.placeholders.push_back(placeholder);
    info.placeholders.push_back({ "index", "Numéro de l'étiquette dans la série imprimée", "3" });
    info.placeholders.push_back({ "count", "Nombre d'étiquettes de la série", "10" });
    info.placeholders.push_back({ "pack_id", "Paquet scellé d'origine (vide sinon)", "0000002B" });
  };
  for (int style = 0; style < 3; ++style) {
    const ItemStyle &item_style = styles[style];
    CategoryInfo item{ plain[style], std::string("item") + item_style.id, std::string("Item") + item_style.label,
                       std::string("Étiquette collée sur chaque item. ") + item_style.code, {} };
    if (style == 0)
      item.placeholders.push_back({ "item_url", "URL de l'item (contenu du QR code) : ouvre le front web comme un scan",
                                    "https://example.com/item?id=compre20271231NA1" });
    item_common(item, "compre20271231000000A1");
    categories.push_back(item);

    // etiquette de taches : remplace l'etiquette d'item des types qui ont des taches
    CategoryInfo task_item{ tasks[style], std::string("task_item") + item_style.id,
                            std::string("Item") + item_style.label + " - liste de tâches",
                            std::string("Étiquette des items dont le type a des tâches à faire à la vérif (ex : DAE), "
                                        "imprimée à la place de l'étiquette d'item, avec la liste des tâches. La "
                                        "scanner ouvre la liste à cocher. ")
                              + (style == 0 ? "Le QR code doit contenir {{task_url}}." : item_style.code),
                            {} };
    if (style == 0)
      task_item.placeholders.push_back({ "task_url", "URL des tâches de l'item (contenu du QR code)",
                                         "https://example.com/task?id=defibrDNA1" });
    task_item.placeholders.push_back({ "tasks", "Liste des tâches, une par ligne",
                                       "□ Voyant vert allumé\n□ Électrodes dans leur date" });
    task_item.placeholders.push_back({ "task_count", "Nombre de tâches", "2" });
    item_common(task_item, "defibr00000000000000A1");
    categories.push_back(task_item);

    // etiquette a dechirer : remplace l'etiquette d'item des types a etiquette a dechirer
    CategoryInfo tear_item{ torn[style], std::string("item") + item_style.id + "_tear",
                            std::string("Item") + item_style.label + " - à déchirer",
                            std::string("Étiquette des items dont le type a une étiquette à déchirer avant utilisation "
                                        "(ex : sachet de sérums phy), imprimée à la place de l'étiquette d'item. ")
                              + item_style.code,
                            {} };
    if (style == 0)
      tear_item.placeholders.push_back({ "item_url", "URL de l'item (contenu du QR code)",
                                         "https://example.com/item?id=serphy20271231NA1" });
    item_common(tear_item, "serphy20271231000000A1");
    categories.push_back(tear_item);
  }

  // planche : une etiquette qui se decoupe en plusieurs petites etiquettes d'items (ex : 5 dosettes de serum phy).
  // Chaque placeholder d'item prend le numero de l'item sur la planche ({{code1}}, {{type_name2}}...) ; le plus
  // grand numero utilise donne le nombre d'items par planche, la derniere est completee par des champs vides.
  CategoryInfo sheet{ TemplateCategory::ItemSheet, "item_sheet", "Item - planche (plusieurs items)",
                      "Étiquette qui se découpe en plusieurs petites étiquettes d'items (ex : 5 dosettes de sérum "
                      "phy), pour les types d'items au style « Planche ». Numérotez les placeholders de chaque item "
                      ": {{code1}}, {{type_name1}}, {{exp1}} pour le 1er, {{code2}} pour le 2e... Le plus grand "
                      "numéro donne le nombre d'items par planche ; sur la dernière, les items manquants restent "
                      "vides. Le QR code de chaque item doit contenir {{codeN}} (son iid court).",
                      {} };
  for (const PlaceholderInfo &placeholder : sheet_item_placeholders())
    sheet.placeholders.push_back({ placeholder.name + "1",
                                   placeholder.description + ", 1er item ({{" + placeholder.name + "2}} pour le 2e...)",
                                   placeholder.example });
  categories.push_back(sheet);

  CategoryInfo pack{ TemplateCategory::ItemPack, "itempack", "Paquet fermé (ItemPack)",
                     "Étiquette d'un paquet fermé : les étiquettes individuelles seront imprimées à l'ouverture. "
                     "Le QR code doit contenir {{pack_url}}.",
                     {} };
  pack.placeholders.push_back({ "pack_id", "Identifiant du paquet", "0000002B" });
  pack.placeholders.push_back({ "pack_url", "URL du paquet (contenu du QR code)", "https://example.com/pack?id=0000002B" });
  pack.placeholders.push_back({ "count", "Nombre d'items dans le paquet", "25" });
  for (const PlaceholderInfo &info : item_type_placeholders())
    pack.placeholders.push_back(info);
  categories.push_back(pack);

  // paquet pre-etiquete : ouvert, items etiquetes et remis dedans, referme par cette etiquette posee de sorte qu'elle
  // se dechire a l'ouverture (comme un scelle). Elle compte en verif les items qu'elle couvre tant qu'elle est valable.
  CategoryInfo pack_open{ TemplateCategory::PackOpen, "pack_open", "Paquet ouvert (contenu déjà étiqueté)",
                          "Étiquette qui referme un paquet dont chaque item est déjà étiqueté, à poser de sorte "
                          "qu'elle se déchire à l'ouverture. Le QR code doit contenir {{pack_open_url}}.",
                          {} };
  pack_open.placeholders.push_back({ "pack_id", "Identifiant du paquet", "0000002B" });
  pack_open.placeholders.push_back(
    { "pack_open_url", "URL de l'étiquette de paquet ouvert, avec sa clé (contenu du QR code)",
      "https://example.com/pack?id=0000002B&o=Ab12Cd34Ef56Gh78" });
  pack_open.placeholders.push_back({ "count", "Nombre d'items étiquetés dans le paquet", "25" });
  pack_open.placeholders.push_back({ "labeled_date", "Date du pré-étiquetage JJ/MM/AAAA", "24/11/2026" });
  for (const PlaceholderInfo &info : item_type_placeholders())
    pack_open.placeholders.push_back(info);
  categories.push_back(pack_open);

  CategoryInfo lot_public{ TemplateCategory::LotPublic, "lot_public", "Lot - étiquette publique",
                           "Étiquette visible du lot. Le QR code doit contenir {{lot_url}}.", lot_placeholders() };
  categories.push_back(lot_public);

  CategoryInfo lot_private{ TemplateCategory::LotPrivate, "lot_private", "Lot - étiquette clé",
                            "Étiquette contenant la clé du lot (à garder à l'abri). Le QR code doit contenir "
                            "{{lot_private_url}}.",
                            lot_placeholders() };
  lot_private.placeholders.push_back({ "lot_key", "Clé de vérification du lot", "a1B2c3D4e5F6g7H8i9J0k1L2" });
  lot_private.placeholders.push_back(
    { "lot_private_url", "URL de vérif avec la clé (QR de l'étiquette clé)",
      "https://example.com/verif?lot=sacpse00000001&key=a1B2c3D4e5F6g7H8i9J0k1L2" }
  );
  lot_private.placeholders.push_back({ "key_expires", "Date d'expiration de la clé JJ/MM/AAAA", "29/09/2036" });
  categories.push_back(lot_private);

  CategoryInfo lot_seal{ TemplateCategory::LotSeal, "lot_seal", "Lot - scellé",
                         "Étiquette posée sur le scellé d'un lot : le lot est valide sans vérif tant que le scellé "
                         "est intact. Le QR code doit contenir {{seal_url}}.",
                         lot_placeholders() };
  lot_seal.placeholders.push_back(
    { "seal_url", "URL du scellé (contenu du QR code)", "https://example.com/seal?lot=sacpse00000001&s=Xy12Ab34Cd56Ef78" }
  );
  lot_seal.placeholders.push_back({ "seal_number", "Numéro du scellé physique (peut être vide)", "004512" });
  lot_seal.placeholders.push_back({ "sealed_date", "Date du scellage JJ/MM/AAAA", "30/09/2026" });
  lot_seal.placeholders.push_back(
    { "valid_until", "Première péremption du contenu JJ/MM/AAAA (vide si rien de périssable)", "31/03/2027" }
  );
  categories.push_back(lot_seal);

  CategoryInfo lot_seal_open{ TemplateCategory::LotSealOpen, "lot_seal_open", "Lot - ouverture du scellé",
                              "Étiquette rangée à l'intérieur du lot scellé : la scanner ouvre le scellé, même sans "
                              "être connecté. Le QR code doit contenir {{seal_open_url}}.",
                              lot_placeholders() };
  lot_seal_open.placeholders.push_back({ "seal_open_url", "URL d'ouverture du scellé (contenu du QR code)",
                                         "https://example.com/unseal?lot=sacpse00000001&c=Gh34Ij56Kl78Mn90" });
  lot_seal_open.placeholders.push_back({ "seal_number", "Numéro du scellé physique (peut être vide)", "004512" });
  lot_seal_open.placeholders.push_back({ "sealed_date", "Date du scellage JJ/MM/AAAA", "30/09/2026" });
  categories.push_back(lot_seal_open);

  // rangement du stock : une seule etiquette, privee, collee a l'interieur (cle sans expiration)
  CategoryInfo lot_storage{ TemplateCategory::LotStorage, "lot_storage", "Rangement du stock",
                            "Seule étiquette d'un rangement du stock (armoire, tiroir), collée à l'intérieur dans "
                            "une salle fermée : elle contient la clé du rangement, qui n'expire pas. Le QR code doit "
                            "contenir {{lot_private_url}}.",
                            lot_placeholders() };
  lot_storage.placeholders.push_back({ "lot_key", "Clé de vérification du rangement", "a1B2c3D4e5F6g7H8i9J0k1L2" });
  lot_storage.placeholders.push_back(
    { "lot_private_url", "URL de vérif avec la clé (contenu du QR code)",
      "https://example.com/verif?lot=tiroi300000001&key=a1B2c3D4e5F6g7H8i9J0k1L2" }
  );
  // genre du rangement (Lots.storage_kind), ex : « {{rangement}} du stock » → « armoire du stock »
  lot_storage.placeholders.push_back(
    { "rangement", "Genre du rangement (pièce, armoire, tiroir... « rangement » par défaut)", "armoire" });
  lot_storage.placeholders.push_back({ "Rangement", "Genre du rangement, avec une majuscule", "Armoire" });
  lot_storage.placeholders.push_back({ "RANGEMENT", "Genre du rangement, en majuscules", "ARMOIRE" });
  categories.push_back(lot_storage);

  // emplacement d'un lot (pochette d'un sac...) : etiquette de texte seul, sans code, collee sur l'emplacement
  CategoryInfo lot_location{ TemplateCategory::LotLocation, "lot_location", "Lot - emplacement",
                             "Étiquette d'un emplacement du lot (pochette d'un sac, compartiment...) : son nom, sans "
                             "QR code. Une étiquette par emplacement coché dans l'onglet Étiquettes de la fiche du lot.",
                             lot_placeholders() };
  lot_location.placeholders.push_back({ "emplacement", "Nom de l'emplacement, tel que saisi dans le contenu",
                                        "Pochette rouge" });
  lot_location.placeholders.push_back({ "Emplacement", "Nom de l'emplacement, avec une majuscule", "Pochette rouge" });
  lot_location.placeholders.push_back({ "EMPLACEMENT", "Nom de l'emplacement, en majuscules", "POCHETTE ROUGE" });
  lot_location.placeholders.push_back({ "emplacement_numero", "Rang de l'emplacement dans l'ordre de la vérif", "2" });
  lot_location.placeholders.push_back(
    { "contenu", "Contenu attendu dans l'emplacement, une ligne par type d'item", "4 × Compresses stériles\n2 × Bande extensible" });
  categories.push_back(lot_location);

  // items comptes (sucres, gobelets : sans etiquette par item) : etiquette « Combien de … ? » d'un emplacement du lot
  // (plusieurs items comptes sur une seule), ou du stock. Son code ouvre le compteur a la vérif.
  CategoryInfo count_label{ TemplateCategory::CountLabel, "count_label", "Comptage (items comptés)",
                            "Étiquette « Combien de … ? » des items comptés (sucres, gobelets, piles) : une par "
                            "emplacement du lot, qui peut en regrouper plusieurs, ou une par type pour le stock. À la "
                            "vérif, son code ouvre le compteur. Le QR code doit contenir {{count_url}}.",
                            lot_placeholders() };
  count_label.placeholders.push_back({ "count_url", "URL de comptage (contenu du QR code)",
                                       "https://example.com/count?lot=sacpse00000001&t=sucres,gobele" });
  count_label.placeholders.push_back({ "question", "Question du compteur", "Combien de Sucres et de Gobelets ?" });
  count_label.placeholders.push_back({ "items", "Items comptés, un par ligne", "Sucres\nGobelets" });
  count_label.placeholders.push_back({ "minimums", "Minimum attendu de chaque item, un par ligne (vide pour le stock)",
                                       "15 × Sucres\n5 × Gobelets" });
  count_label.placeholders.push_back({ "emplacement", "Emplacement dans le lot (vide pour le stock)", "Pochette sucre" });
  categories.push_back(count_label);

  CategoryInfo user{ TemplateCategory::User, "user", "Badge utilisateur",
                     "Badge de connexion d'un secouriste. Le QR code doit contenir {{badge_url}}.", {} };
  user.placeholders = {
    { "matricule", "Matricule", "M0042" },
    { "nom", "Nom", "Dupont" },
    { "prenom", "Prénom", "Jeanne" },
    { "full_name", "Prénom et nom", "Jeanne Dupont" },
    { "role", "Droits (Secouriste / Chef / Gestion / Administrateur)", "Secouriste" },
    { "fonction", "Rôle dans l'équipe (l'OPÉ, le TECH...)", "Secouriste" },
    { "badge_url", "URL du badge (contenu du QR code)", "https://example.com/badge?m=M0042&key=a1B2c3D4e5F6g7H8i9J0k1L2" },
    { "key_expires", "Date d'expiration du badge JJ/MM/AAAA", "29/09/2027" },
  };
  categories.push_back(user);

  // carte d'invite : imprimee a l'avance, sans nom (demande a la premiere connexion), valable guest_hours heures
  // apres sa premiere connexion
  CategoryInfo guest{ TemplateCategory::GuestCard, "guest_card", "Carte d'invité",
                      "Carte de connexion d'un secouriste d'une autre antenne, sans compte : imprimée à l'avance, "
                      "sans nom (il le donne à la première connexion). Le QR code doit contenir {{badge_url}}.",
                      {} };
  guest.placeholders = {
    { "matricule", "Numéro de la carte (pas un matricule)", "INV7K2QX" },
    { "badge_url", "URL de la carte (contenu du QR code)", "https://example.com/badge?m=INV7K2QX&key=a1B2c3D4e5F6g7H8i9J0k1L2" },
    { "guest_hours", "Durée de validité après la première connexion, en heures", "48" },
    { "key_expires", "Date limite de première connexion JJ/MM/AAAA", "29/09/2027" },
    { "date_limite", "Date limite de première connexion, vide sur une carte réimprimée à un nom : "
                     "{[À activer avant le ]{date_limite}}", "" },
    { "full_name", "Prénom et nom de l'invité (vide sur une carte neuve, rempli quand on réimprime sa carte)",
      "Léa Martin" },
    { "prenom", "Prénom de l'invité (vide sur une carte neuve)", "Léa" },
    { "nom", "Nom de l'invité (vide sur une carte neuve)", "Martin" },
    { "antenne", "Antenne de l'invité (vide sur une carte neuve)", "Lyon 3" },
    { "validite", "« Valable 48h après la 1re connexion » sur une carte neuve, l'antenne et la fin de validité sur une "
                  "carte réimprimée", "Antenne Lyon 3 · fin le 21/11 à 10:45" },
  };
  categories.push_back(guest);
  return categories;
}

} // namespace

const std::vector< CategoryInfo > &template_categories() {
  static const std::vector< CategoryInfo > categories = build_categories();
  return categories;
}

const CategoryInfo &category_info(TemplateCategory category) {
  for (const CategoryInfo &info : template_categories())
    if (info.category == category)
      return info;
  return template_categories().front();
}

const char *category_id(TemplateCategory category) {
  return category_info(category).id.c_str();
}

TemplateCategory category_from_id(const std::string &id) {
  for (const CategoryInfo &info : template_categories())
    if (info.id == id)
      return info.category;
  return TemplateCategory::Generic;
}

const std::vector< PlaceholderInfo > &common_placeholders() {
  static const std::vector< PlaceholderInfo > placeholders = {
    { "titre", "Nom de l'antenne, défini dans les Réglages (bouton « Nom de l'antenne » de l'éditeur)", "PROTECTION CIVILE\nPARIS CENTRE" },
    { "today", "Date d'impression JJ/MM/AAAA", "29/09/2026" },
    { "printed_by", "Utilisateur connecté au moment de l'impression", "Jeanne Dupont" },
  };
  return placeholders;
}

Parameters example_parameters(TemplateCategory category) {
  Parameters parameters;
  for (const PlaceholderInfo &info : common_placeholders())
    parameters[info.name] = info.example;
  for (const PlaceholderInfo &info : category_info(category).placeholders)
    parameters[info.name] = live_example(info.name, info.example);
  if (category == TemplateCategory::ItemSheet) // exemples pour les items suivants de la planche
    for (int slot = 2; slot <= 6; ++slot)
      for (const PlaceholderInfo &info : sheet_item_placeholders()) {
        const std::string name = info.name + std::to_string(slot);
        parameters[name]       = live_example(name, info.example);
      }
  return parameters;
}

namespace {
// Numero d'item d'un placeholder de planche (« code3 » → 3, base « code »), 0 s'il n'en a pas
int sheet_slot(const std::string &name, std::string &base) {
  std::size_t digits = name.size();
  while (digits > 0 && std::isdigit(static_cast< unsigned char >(name[digits - 1])))
    --digits;
  if (digits == 0 || digits == name.size() || name.size() - digits > 2 || name[digits] == '0')
    return 0;
  base = name.substr(0, digits);
  return std::stoi(name.substr(digits));
}
} // namespace

namespace {
const std::string kExampleBase = "https://example.com/";

std::string &public_base() {
  static std::string url;
  return url;
}

// Exemple brut d'un placeholder : celui de l'usage, sinon d'un autre usage (un modele peut en emprunter)
const PlaceholderInfo *find_example(const std::string &name, TemplateCategory category) {
  for (const PlaceholderInfo &info : category_info(category).placeholders)
    if (info.name == name)
      return &info;
  for (const CategoryInfo &info : template_categories())
    for (const PlaceholderInfo &placeholder : info.placeholders)
      if (placeholder.name == name)
        return &placeholder;
  return nullptr;
}

// Placeholder dont la valeur est un code imprime : URL d'un QR, iid court (aussi {{code2}}, {{iid_short3}}... des
// planches)
bool is_code(const std::string &name, const std::string &example) {
  if (example.rfind(kExampleBase, 0) == 0)
    return true;
  std::string base;
  return name == "iid_short" || (sheet_slot(name, base) > 0 && (base == "code" || base == "iid_short"));
}
} // namespace

void set_public_base_url(const std::string &url) {
  public_base() = url.empty() || url.back() == '/' ? url : url + "/";
}

const std::string &public_base_url() {
  return public_base().empty() ? kExampleBase : public_base();
}

std::string live_example(const std::string &name, const std::string &example) {
  if (!is_code(name, example))
    return example;
  if (example.rfind(kExampleBase, 0) != 0)
    return code_prefix() + example; // iid court
  std::string url = public_base_url() + example.substr(kExampleBase.size());
  // 1er parametre id= (item, taches, paquet) ou lot= (verif, scelle, ouverture) : precede du code de l'antenne
  if (const std::size_t query = url.find('?'); query != std::string::npos)
    for (const std::string key : { "id=", "lot=" })
      if (url.compare(query + 1, key.size(), key) == 0) {
        url.insert(query + 1 + key.size(), code_prefix());
        break;
      }
  return url;
}

void apply_live_examples(Parameters &parameters, TemplateCategory category) {
  for (auto &[name, value] : parameters) {
    std::string base;
    const int   slot = sheet_slot(name, base);
    // planche : {{code4}} a l'exemple de {{code1}} ({{code1}} lui-meme est un placeholder de l'usage)
    const PlaceholderInfo *info = find_example(name, category);
    if (!info && slot > 0)
      info = find_example(base + "1", TemplateCategory::ItemSheet);
    if (info && is_code(name, info->example))
      value = live_example(name, info->example);
  }
}

int sheet_slots(const TemplateDocument &document, const Parameters &item) {
  int slots = 0;
  for (const std::string &name : find_placeholders(document)) {
    std::string base;
    const int   slot = sheet_slot(name, base);
    if (slot > 0 && item.count(base))
      slots = std::max(slots, slot);
  }
  return std::max(slots, 1);
}

Parameters sheet_parameters(const TemplateDocument &document, const std::vector< Parameters > &items, int slots) {
  Parameters parameters;
  if (items.empty())
    return parameters;
  parameters = items.front(); // sans numero : le 1er item (ex : un titre commun {{type_name}})
  for (int slot = 1; slot <= slots; ++slot) {
    const std::string suffix = std::to_string(slot);
    const bool  filled = slot <= static_cast< int >(items.size());
    for (const auto &[name, value] : filled ? items[slot - 1] : items.front())
      parameters[name + suffix] = filled ? value : std::string();
  }
  // placeholder numerote inconnu (ou au-dela du nombre d'items) : vide, jamais la valeur d'exemple du modele
  for (const std::string &name : find_placeholders(document)) {
    std::string base;
    if (sheet_slot(name, base) > 0 && !parameters.count(name))
      parameters[name] = "";
  }
  parameters["sheet_count"] = std::to_string(items.size());
  return parameters;
}

namespace {
const std::string task_box = "\xE2\x96\xA1"; // □

template < typename Function > std::string map_lines(const std::string &text, Function line_function) {
  std::string result;
  std::size_t start = 0;
  while (true) {
    const std::size_t end = text.find('\n', start);
    result += line_function(text.substr(start, end == std::string::npos ? std::string::npos : end - start));
    if (end == std::string::npos)
      return result;
    result += '\n';
    start = end + 1;
  }
}
} // namespace

std::string task_lines(const std::string &tasks) {
  return map_lines(tasks, [](const std::string &line) {
    if (line.rfind(task_box, 0) != 0)
      return line;
    return line.substr(line.compare(task_box.size(), 1, " ") == 0 ? task_box.size() + 1 : task_box.size());
  });
}

std::string tasks_value(const std::string &lines) {
  // les lignes vides restent vides : Entree en fin de saisie ne doit pas afficher un carre seul
  return map_lines(lines, [](const std::string &line) {
    if (line.find_first_not_of(" \t\r") == std::string::npos || line.rfind(task_box, 0) == 0)
      return line;
    return task_box + " " + line;
  });
}

// Valeurs d'apercu des placeholders `names` qui n'en ont pas (editeur du poste, vignettes, rendu WASM du bureau)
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

} // namespace qrprotec
