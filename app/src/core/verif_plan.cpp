/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################
               """          verif_plan.cpp
        -\-    _|__
         |\___/  . \        Created on 16 Nov. 2026 at 19:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr
##################################################################################################################### */

#include "verif_plan.hpp"

#include <algorithm>
#include <cmath>

namespace qrprotec {

std::vector< std::pair< std::string, int > > row_weights(const Json &requirements, const std::string &type, long gas) {
  std::vector< std::pair< std::string, int > > result;
  for (const Json &row : requirements.items()) {
    if (row["check"].boolean())
      continue;
    if (row["type"].str() == type)
      result.emplace_back(type, 1);
    else if (row["fills"].contains(type))
      result.emplace_back(row["type"].str(), !row["unit"].str().empty() && gas >= 0
                                               ? static_cast< int >(gas)
                                               : std::max(1, row["fills"][type].integer(1)));
  }
  return result;
}

std::pair< std::string, int > main_row(const std::vector< std::pair< std::string, int > > &weights,
                                       const std::string                                &type) {
  for (const auto &weight : weights)
    if (weight.first != type)
      return weight;
  return { type, 1 };
}

std::vector< VerifPlanLot > plan_verif(const std::vector< const Json * > &lots, const std::vector< VerifPlanScan > &scanned,
                                       const std::map< std::string, std::set< std::string > > &checked, bool cascade,
                                       const std::map< std::string, std::map< std::string, int > > &counts) {
  std::vector< VerifPlanLot >       plan;
  std::map< std::string, std::size_t > index;          // id du lot -> position dans plan
  std::map< std::string, std::string > location_of;    // iid connu -> lot
  std::map< std::string, std::map< std::string, int > > required, deficit;
  std::set< std::string >              holding;        // lots dont des items connus n'ont pas ete scannes
  std::set< std::string >              unticked;       // lots dont un item sans etiquette ne l'est pas
  std::set< std::string >              done;
  for (const VerifPlanScan &scan : scanned)
    done.insert(scan.iid);
  std::map< std::string, const Json * > rows_of; // attendus de chaque lot (types a unites : row_weights)
  for (const Json *lot : lots) {
    const std::string id = (*lot)["id"].str();
    rows_of[id]          = &(*lot)["requirements"];
    index[id]            = plan.size();
    plan.push_back({ lot, (*lot)["depth"].integer() });
    for (const char *list : { "items", "missing_items" })
      for (const Json &item : (*lot)[list].items()) {
        location_of[item["iid"].str()] = id;
        // un item a etiquette a dechirer non scanne a ete utilise, un item non consommable non scanne d'un lot
        // ordinaire passe hors lot (services.leaves_lot), un item facultatif reste ou il etait : ils ne retiennent
        // pas le lot. Rangement du stock : un perime (a remplacer) non scanne passe disparu (jete) sans le retenir
        const bool storage = (*lot)["storage"].boolean();
        if (!done.count(item["iid"].str()) && !item["tear_off"].boolean() && !item["optional"].boolean()
            && (item["consumable"].boolean(true) || storage) && !(storage && item["expired"].boolean()))
          holding.insert(id);
      }
    for (const Json &row : (*lot)["requirements"].items()) {
      if (row["check"].boolean()) { // item sans etiquette : jamais scanne, coche a la main
        const std::string type = row["type"].str();
        const int         need = static_cast< int >(row["required"].integer());
        if (row["counted"].boolean()) { // item compte : compte au moins au minimum
          const auto lot_counts = counts.find(id);
          int        count      = -1; // pas compte
          if (lot_counts != counts.end() && lot_counts->second.count(type))
            count = lot_counts->second.at(type);
          if (need > 0 && count < need)
            unticked.insert(id);
        } else if (need > 0 && !(checked.count(id) && checked.at(id).count(type)))
          unticked.insert(id);
        continue;
      }
      required[id][row["type"].str()] = row["required"].integer();
    }
    deficit[id] = required[id];
  }
  if (plan.empty())
    return plan;
  // attendus du lot que remplit un item de ce type, en unites pour un type a unites (200 mL de serum phy)
  const auto weights_in = [&](const std::string &id, const std::string &type, long gas = -1) {
    std::vector< std::pair< std::string, int > > result;
    for (const auto &weight : row_weights(*rows_of[id], type, gas))
      if (required[id].count(weight.first))
        result.push_back(weight);
    return result;
  };
  // l'item remplit un manque du lot : il y est compte
  const auto take = [&](const std::string &id, const std::string &type, long gas) {
    const auto weights = weights_in(id, type, gas);
    bool       useful  = false;
    for (const auto &weight : weights)
      useful = useful || deficit[id][weight.first] > 0;
    if (!useful)
      return false;
    for (const auto &weight : weights)
      deficit[id][weight.first] -= weight.second;
    return true;
  };
  // lot parent de chaque lot de la verif
  std::map< std::string, std::string > parent_of;
  for (const Json *lot : lots) {
    const Json &path = (*lot)["path"];
    parent_of[(*lot)["id"].str()] =
      !(*lot)["parent"].str().empty() ? (*lot)["parent"].str()
                                      : (path.size() > 0 ? path[path.size() - 1]["id"].str() : std::string());
  }
  const auto under = [&](std::string id, const std::string &place) {
    for (int guard = 0; !id.empty() && guard < 64; ++guard) {
      if (id == place)
        return true;
      const auto found = parent_of.find(id);
      id               = found == parent_of.end() ? std::string() : found->second;
    }
    return false;
  };
  // items des lots signales inutilisables (signalement ouvert) ou desactives : a remplacer comme des perimes
  std::set< std::string > unusable;
  for (const Json *lot : lots)
    for (const Json &item : (*lot)["items"].items())
      if (item["unusable"].boolean() || item["disabled"].boolean())
        unusable.insert(item["iid"].str());
  std::vector< VerifPlanScan > newcomers;
  std::map< std::string, std::string > target;
  std::vector< VerifPlanScan > all;
  // vérif en cascade : un item scanne hors de son lot (dans un lot qui ne le contient pas) y a ete trouve, il y va
  for (VerifPlanScan item : scanned) {
    item.expired = item.expired || unusable.count(item.iid) > 0;
    all.push_back(item);
    if (const auto found = location_of.find(item.iid);
        found != location_of.end() && (!cascade || item.place.empty() || under(found->second, item.place))) {
      target[item.iid] = found->second;
      if (!item.expired)
        take(found->second, item.type, item.gas);
    } else {
      newcomers.push_back(item);
    }
  }
  std::sort(newcomers.begin(), newcomers.end(), [](const VerifPlanScan &a, const VerifPlanScan &b) {
    return a.expired != b.expired ? !a.expired : a.iid < b.iid;
  });
  for (const VerifPlanScan &item : newcomers) {
    const bool                 placed = index.count(item.place) > 0;
    std::vector< std::string > scope, candidates;
    for (const VerifPlanLot &row : plan) {
      const std::string id = (*row.lot)["id"].str();
      if (placed && !under(id, item.place))
        continue;
      scope.push_back(id);
      if (!weights_in(id, item.type).empty())
        candidates.push_back(id);
    }
    std::string choice;
    if (!item.expired)
      for (const std::string &id : candidates)
        if (take(id, item.type, item.gas)) {
          choice = id;
          break;
        }
    if (choice.empty())
      choice = candidates.empty() ? scope.front() : candidates.front();
    target[item.iid] = choice;
  }
  for (const VerifPlanScan &item : all) {
    const std::string id  = target[item.iid];
    VerifPlanLot     &row = plan[index[id]];
    ++row.touched;
    row.iids.insert(item.iid);
    const auto found  = location_of.find(item.iid);
    const bool inside = found != location_of.end() && found->second == id;
    if (item.expired) {
      if (!inside)
        row.outsiders.insert(item.iid);
      continue;
    }
    // par attendu, en unites pour un type a unites (le sous-type compte aussi pour lui-meme)
    auto weights = weights_in(id, item.type, item.gas);
    if (weights.empty())
      weights.emplace_back(item.type, 1);
    for (const auto &weight : weights)
      row.fresh[weight.first] += weight.second;
    if (!inside) {
      const auto main = main_row(weights, item.type);
      row.added[main.first] += main.second;
    }
  }
  for (VerifPlanLot &row : plan) {
    const std::string id = (*row.lot)["id"].str();
    row.required         = required[id];
    // seul compte le minimum d'items frais : un perime en trop ne retient pas le lot (il est retire, a jeter)
    bool filled = !unticked.count(id);
    for (const auto &[type, quantity] : required[id])
      filled = filled && row.fresh[type] >= quantity;
    // rangement du stock : ses items sont ses attendus, complet seulement si tous sont scannes
    const bool storage = (*row.lot)["storage"].boolean();
    row.complete = filled && (storage ? !holding.count(id) : (row.touched > 0 || !holding.count(id)));
  }
  return plan;
}

DiscardCheck discard_check(const std::vector< VerifPlanLot > &plan, const std::string &iid, const std::string &type) {
  DiscardCheck check;
  for (const VerifPlanLot &row : plan)
    if (row.iids.count(iid)) {
      if (row.outsiders.count(iid)) {
        check.outsider = true;
        return check;
      }
      // type a unites : besoin et frais en unites de son attendu (200 mL de serum phy)
      const std::string main     = main_row(row_weights((*row.lot)["requirements"], type), type).first;
      const auto        required = row.required.find(main);
      const auto        fresh    = row.fresh.find(main);
      check.need                 = required == row.required.end() ? 0 : required->second;
      check.have                 = fresh == row.fresh.end() ? 0 : fresh->second;
    }
  return check;
}

std::vector< BrokenLot > broken_by_moves(const std::vector< const Json * >        &lots,
                                         const std::map< std::string, std::string > &moved, bool full) {
  std::vector< BrokenLot > result;
  for (const Json *lot : lots) {
    const std::string id = (*lot)["id"].str();
    if ((*lot)["storage"].boolean())
      continue;
    std::set< std::string > taken;
    for (const auto &[iid, from] : moved)
      if (from == id)
        taken.insert(iid);
    if (taken.empty())
      continue;
    BrokenLot broken{ lot, {} };
    for (const Json &row : (*lot)["requirements"].items()) {
      if (row["check"].boolean())
        continue;
      const int need = static_cast< int >(row["optional"].boolean() ? (full ? row["expected"].integer() : 0)
                                                                    : row["required"].integer());
      if (need <= 0)
        continue;
      const std::string type   = row["type"].str();
      int               before = 0, after = 0;
      for (const Json &item : (*lot)["items"].items()) {
        if (item["expired"].boolean() || (item["optional"].boolean() && !full))
          continue;
        const std::string iid       = item["iid"].str();
        const std::string item_type = item["type"].str().empty() ? iid.substr(0, 6) : item["type"].str();
        // bouteille d'O2 relevee : son gaz restant (gauge_liters) dans un type parent a unites
        const long gas   = item["gauge_liters"].is_number() ? std::lround(item["gauge_liters"].num()) : -1;
        const int  units = item_type == type ? 1
                           : row["fills"].contains(item_type)
                             ? (!row["unit"].str().empty() && gas >= 0
                                  ? static_cast< int >(gas)
                                  : std::max(1, static_cast< int >(row["fills"][item_type].integer(1))))
                             : 0;
        before += units;
        if (!taken.count(iid))
          after += units;
      }
      if (after < need && after < before)
        broken.rows.push_back({ &row, need - after });
    }
    if (!broken.rows.empty())
      result.push_back(std::move(broken));
  }
  return result;
}

} // namespace qrprotec
