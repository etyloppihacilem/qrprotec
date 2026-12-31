/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          label_jobs.cpp
        -\-    _|__
         |\___/  . \        Created on 31 Dec. 2026 at 10:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "label_jobs.hpp"

#include "labels.hpp"

#include <algorithm>
#include <map>
#include <set>

namespace qrprotec {

namespace {

// Payload du QR code principal de chaque usage (utilise quand aucun modele n'est configure)
std::string main_qr_payload(TemplateCategory category) {
  switch (category) {
    case TemplateCategory::Item: return "{{item_url}}";
    case TemplateCategory::ItemPack: return "{{pack_url}}";
    case TemplateCategory::PackOpen: return "{{pack_open_url}}";
    case TemplateCategory::LotPublic: return "{{lot_url}}";
    case TemplateCategory::LotPrivate: return "{{lot_private_url}}";
    case TemplateCategory::LotSeal: return "{{seal_url}}";
    case TemplateCategory::LotSealOpen: return "{{seal_open_url}}";
    case TemplateCategory::LotStorage: return "{{lot_private_url}}";
    case TemplateCategory::LotLocation: return "{{emplacement}}"; // texte seul (qr_only_template)
    case TemplateCategory::CountLabel: return "{{count_url}}";
    case TemplateCategory::User:
    case TemplateCategory::GuestCard: return "{{badge_url}}";
    case TemplateCategory::TaskItem: return "{{task_url}}";
    case TemplateCategory::ItemTear: return "{{item_url}}";
    case TemplateCategory::ItemSmall:
    case TemplateCategory::ItemSmallTear:
    case TemplateCategory::TaskItemSmall:
    case TemplateCategory::ItemBarcode:
    case TemplateCategory::ItemBarcodeTear:
    case TemplateCategory::TaskItemBarcode:
    case TemplateCategory::ItemSheet: return "{{iid}}";
    case TemplateCategory::Generic: break;
  }
  return "{{iid}}";
}

void add_group(std::vector< LabelGroup > &groups, TemplateCategory category, std::vector< Parameters > labels,
               const std::string &what) {
  if (!labels.empty())
    groups.push_back({ category, std::move(labels), what });
}

} // namespace

TemplateDocument qr_only_template(TemplateCategory category, float label_width_mm, float label_height_mm) {
  TemplateDocument document;
  document.name             = "QR seul";
  document.category         = category;
  document.media.width_mm   = label_width_mm;
  document.media.height_mm  = label_height_mm;
  document.media.orientation = Orientation::Landscape;
  const float margin = 1.5f;
  if (category == TemplateCategory::LotLocation) { // emplacement : son nom en grand, jamais de code
    document.name = "Nom seul";
    TextElement text{ main_qr_payload(category), margin, margin, label_width_mm - 2.0f * margin,
                      label_height_mm - 2.0f * margin, 4.0f, true, TextAlign::Center };
    document.elements.push_back({ "emplacement", ElementKind::Text, text });
    return document;
  }
  if (category == TemplateCategory::ItemBarcode || category == TemplateCategory::ItemBarcodeTear
      || category == TemplateCategory::TaskItemBarcode) { // code-barres sur toute la largeur
    document.name = "Code-barres seul";
    document.elements.push_back({ "code-barres", ElementKind::Barcode,
                                  BarcodeElement{ main_qr_payload(category), margin, margin,
                                                  label_width_mm - 2.0f * margin, label_height_mm - 2.0f * margin } });
    return document;
  }
  const float size = std::max(5.0f, std::min(label_width_mm, label_height_mm) - 2.0f * margin);
  QrElement   qr{ main_qr_payload(category), (label_width_mm - size) / 2.0f, (label_height_mm - size) / 2.0f, size };
  document.elements.push_back({ "qr", ElementKind::QrCode, qr });
  return document;
}

// etiquette d'item remplacee selon le type d'item : son style (QR de l'URL, QR reduit ou code-barres de l'iid
// seul), en version liste de taches (son code ouvre la liste a cocher) ou a dechirer. Sans modele pour cette
// version : celui du style (version normale), puis l'etiquette d'item de base.
std::vector< TemplateCategory > label_category_chain(TemplateCategory category, const Parameters &label) {
  std::vector< TemplateCategory > chain;
  if (category != TemplateCategory::Item)
    return std::vector< TemplateCategory >{ category };
  const auto value = [&label](const char *name) {
    const auto found = label.find(name);
    return found == label.end() ? std::string() : found->second;
  };
  const std::string style = value("label_style");
  // planche : plusieurs petits QR de l'iid par etiquette ; un item a taches ou a dechirer garde une etiquette a
  // lui, au style QR reduit (comme sans modele de planche)
  const int         index = style == "small" || style == "sheet" ? 1 : style == "barcode" ? 2 : 0;
  static const TemplateCategory plain[] = { TemplateCategory::Item, TemplateCategory::ItemSmall,
                                            TemplateCategory::ItemBarcode };
  static const TemplateCategory tasks[] = { TemplateCategory::TaskItem, TemplateCategory::TaskItemSmall,
                                            TemplateCategory::TaskItemBarcode };
  static const TemplateCategory torn[]  = { TemplateCategory::ItemTear, TemplateCategory::ItemSmallTear,
                                            TemplateCategory::ItemBarcodeTear };
  const std::string task_count = value("task_count");
  if (!task_count.empty() && task_count != "0")
    chain.push_back(tasks[index]);
  else if (!value("tear_notice").empty())
    chain.push_back(torn[index]);
  else if (style == "sheet")
    chain.push_back(TemplateCategory::ItemSheet);
  chain.push_back(plain[index]);
  if (index != 0)
    chain.push_back(TemplateCategory::Item);
  return chain;
}

bool make_label_jobs(TemplateCategory category, const std::vector< Parameters > &labels, const std::string &what,
                     const LabelJobContext &context, std::vector< LabelJob > &jobs) {
  if (labels.empty())
    return false;
  // modele retenu pour chaque usage demande (premier de sa chaine qui existe), et usages sans modele
  std::map< TemplateCategory, TemplateDocument > models;
  std::map< TemplateCategory, TemplateDocument > loaded;
  std::set< TemplateCategory >                   absent;
  const auto model_for = [&](const Parameters &label) -> TemplateDocument * {
    const std::vector< TemplateCategory > chain = label_category_chain(category, label);
    // deja choisi pour cet usage. Avant le 2026-12-31, un modele de recours deja charge passait avant le modele
    // propre a l'etiquette : apres un item au style QR, un item au style code-barres de la meme impression
    // prenait le modele d'item normal
    if (models.count(chain.front()))
      return &models[chain.front()];
    for (const TemplateCategory wanted : chain) {
      if (absent.count(wanted))
        continue;
      if (loaded.count(wanted))
        return &(models[chain.front()] = loaded[wanted]);
      std::string       error;
      const ModelLookup found = context.load(wanted, loaded[wanted], error);
      if (found == ModelLookup::Missing) {
        loaded.erase(wanted);
        absent.insert(wanted);
        continue;
      }
      if (found == ModelLookup::Broken) {
        loaded.erase(wanted);
        context.notice("Modèle d'étiquette « " + category_info(wanted).label + " » : " + error
                         + " (Administration > Réglages).",
                       true);
        return nullptr;
      }
      return &(models[chain.front()] = loaded[wanted]);
    }
    // pas de modele : on imprime simplement le code principal centre sur l'etiquette
    const CategoryInfo &info = category_info(chain.front());
    context.notice("Aucun modèle « " + info.label + " » : "
                     + (chain.front() == TemplateCategory::LotLocation ? "nom seul" : "code seul")
                     + " (Administration > Réglages pour en choisir un).",
                   false);
    return &(models[chain.front()] = qr_only_template(chain.front(), context.label_width_mm, context.label_height_mm));
  };
  std::vector< const TemplateDocument * > chosen;
  for (const Parameters &label : labels) {
    const TemplateDocument *model = model_for(label);
    if (!model)
      return false;
    chosen.push_back(model);
  }
  // une etiquette par item, sauf sur une planche : les items qui se suivent avec le meme modele de planche la
  // remplissent dans l'ordre ({{code1}}, {{code2}}...), la derniere garde des places vides
  struct Printed {
      const TemplateDocument *model;
      Parameters              parameters;
      std::vector< int >      sources;
  };
  std::vector< Printed > printed;
  for (std::size_t index = 0; index < labels.size();) {
    const TemplateDocument *model = chosen[index];
    if (model->category != TemplateCategory::ItemSheet) {
      printed.push_back({ model, labels[index], { static_cast< int >(index) } });
      ++index;
      continue;
    }
    const std::size_t         slots = static_cast< std::size_t >(sheet_slots(*model, labels[index]));
    std::vector< Parameters > items;
    std::vector< int >        sources;
    while (index < labels.size() && chosen[index] == model && items.size() < slots) {
      sources.push_back(static_cast< int >(index));
      items.push_back(labels[index++]);
    }
    printed.push_back({ model, sheet_parameters(*model, items, static_cast< int >(slots)), std::move(sources) });
  }
  for (std::size_t index = 0; index < printed.size(); ++index) {
    LabelJob job;
    job.description = what + (printed.size() > 1 ? " " + std::to_string(index + 1) + "/" + std::to_string(printed.size()) : "");
    job.document    = *printed[index].model;
    job.document.parameters["today"]      = context.today;
    job.document.parameters["printed_by"] = context.printed_by;
    job.document.parameters["titre"]      = context.title;
    for (const auto &[name, value] : printed[index].parameters)
      job.document.parameters[name] = value;
    job.sources = std::move(printed[index].sources);
    jobs.push_back(std::move(job));
  }
  return true;
}

std::vector< LabelGroup > seal_label_groups(const Json &lot) {
  const Parameters          parameters = lot_parameters(lot);
  std::vector< LabelGroup > groups;
  add_group(groups, TemplateCategory::LotSeal, { parameters }, "Scellé " + lot["name"].str());
  // scelle pose avant l'etiquette d'ouverture : il n'en a pas
  if (!lot["seal_open_url"].str().empty())
    add_group(groups, TemplateCategory::LotSealOpen, { parameters }, "Ouverture " + lot["name"].str());
  return groups;
}

// Comme l'onglet Etiquettes de la fiche d'un lot (lot_admin_window.cpp : print_lot, draw_location_labels,
// draw_count_labels). options : {public, key, rotate, locations, copies, count} (label_prints.LOT_OPTIONS)
std::vector< LabelGroup > desk_lot_label_groups(const Json &lot, const Json &options) {
  const Parameters          parameters = lot_parameters(lot);
  const std::string         name       = lot["name"].str();
  const int                 copies     = std::clamp(static_cast< int >(options["copies"].integer()), 1, 20);
  std::vector< LabelGroup > groups;
  if (lot["storage"].boolean()) {
    if (options["key"].boolean())
      add_group(groups, TemplateCategory::LotStorage, { parameters }, "Rangement " + name);
  } else {
    if (options["public"].boolean())
      add_group(groups, TemplateCategory::LotPublic, { parameters }, "Lot " + name + " (publique)");
    if (options["key"].boolean())
      add_group(groups, TemplateCategory::LotPrivate, { parameters }, "Lot " + name + " (clé)");
    std::vector< Parameters >        locations;
    const std::vector< std::string > known = lot_locations(lot);
    for (const Json &location : options["locations"].items())
      if (std::find(known.begin(), known.end(), location.str()) != known.end())
        for (int copy = 0; copy < copies; ++copy)
          locations.push_back(location_parameters(lot, location.str()));
    add_group(groups, TemplateCategory::LotLocation, std::move(locations), "Emplacements " + name);
  }
  if (options["count"].boolean()) {
    std::vector< Parameters > counts;
    for (const Json &label : lot["count_labels"].items())
      for (int copy = 0; copy < copies; ++copy)
        counts.push_back(count_parameters(&lot, label));
    add_group(groups, TemplateCategory::CountLabel, std::move(counts), "Comptage " + name);
  }
  return groups;
}

std::vector< LabelGroup > request_label_groups(const Json &request) {
  const std::string         kind = request["kind"].str();
  std::vector< LabelGroup > groups;
  if (kind == "labels" || kind == "template")
    return groups;
  // etiquette de paquet ouvert demandee depuis la fiche du paquet du web (paquet pre-etiquete)
  if (kind == "pack" && request["open_label"].boolean()) {
    if (!request["pack_data"].is_null())
      add_group(groups, TemplateCategory::PackOpen, { pack_open_parameters(request["pack_data"]) }, "Paquet ouvert");
    return groups;
  }
  // nouveau scelle d'un lot demande depuis le compte rendu web d'une verif : etiquette du scelle et d'ouverture
  if (kind == "seal")
    return request["lot_data"].is_null() ? groups : seal_label_groups(request["lot_data"]);
  // bureau : etiquettes d'un lot (onglet Etiquettes de la fiche d'un lot)
  if (kind == "lot")
    return request["lot_data"].is_null() ? groups : desk_lot_label_groups(request["lot_data"], request["options"]);
  // bureau (admins) : cartes d'invites et carte de connexion ; leur cle n'est connue qu'au lancement de l'impression
  if (kind == "card" && !request["options"]["guest"].str().empty()) {
    std::vector< Parameters > labels;
    for (const Json &card : request["guest_cards"].items())
      if (!card["badge_url"].str().empty())
        labels.push_back(guest_card_parameters(card));
    const std::string what = labels.size() > 1 ? "Cartes d'invités" : "Carte d'invité";
    add_group(groups, TemplateCategory::GuestCard, std::move(labels), what);
    return groups;
  }
  if (kind == "card") {
    const Json &card = request["user_data"];
    if (!card.is_null() && !card["badge_url"].str().empty())
      add_group(groups, TemplateCategory::User, { user_parameters(card) },
                "Badge de " + card["prenom"].str() + " " + card["nom"].str());
    return groups;
  }
  // bureau : etiquettes d'items existants a remplacer, comme « Réimprimer » de la fenetre Items
  if (kind == "reprint") {
    std::vector< Parameters > labels;
    for (const Json &item : request["items"].items())
      labels.push_back(item_parameters(item));
    add_group(groups, TemplateCategory::Item, std::move(labels), "Remplacement");
    return groups;
  }
  // bureau, reception : etiquettes de paquets fermes, comme « Étiquette(s) du paquet » de la Reception
  if (kind == "packs") {
    std::vector< Parameters > packs;
    for (const Json &pack : request["packs_data"].items())
      packs.push_back(sealed_pack_parameters(pack));
    const std::string what = packs.size() > 1 ? "Paquets" : "Paquet";
    add_group(groups, TemplateCategory::ItemPack, std::move(packs), what);
    return groups;
  }
  // etiquettes d'items demandees du web (items crees a l'impression) et, kind « received », celles des items d'une
  // reception faite au bureau (deja crees) : numerotees 1/N comme a la reception du poste
  const Json               &items = request["items"];
  std::vector< Parameters > labels;
  const int                 count = static_cast< int >(items.size());
  for (int index = 0; index < count; ++index) {
    Parameters parameters = item_parameters(items[index], index + 1, count);
    parameters["printed_by"] = request["by"].str(); // l'admin qui les a demandees (personne n'est forcement connecte)
    labels.push_back(std::move(parameters));
  }
  add_group(groups, TemplateCategory::Item, std::move(labels), request["type_name"].str());
  return groups;
}

} // namespace qrprotec
