/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          app_pile.cpp
        -\-    _|__
         |\___/  . \        Created on 03 Dec. 2026 at 16:10
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

// App (suite de app.cpp) : la pile de scans et les autres fenetres. Ce que contient la pile (PileSelection) est relu a
// chaque image pour les reperes, le filtre « Pile » et le saut au dernier scan des fenetres (ui/pile_link.hpp). La
// fenetre de la pile s'affiche toujours, des qu'elle contient un scan ou a la demande (reglage), et les fenetres
// collees a sa colonne s'elargissent quand elle se masque, se resserrent quand elle revient.

#include "app.hpp"

#include <algorithm>
#include <cmath>

namespace qrprotec {

int App::pile_display() const {
  if (settings.scan_stack_display >= 0)
    return settings.scan_stack_display;
  return settings.shared_machine ? 0 : 1; // poste personnel : affichee des qu'elle contient un scan
}

int App::pile_level() const {
  return pile_.empty() ? 0 : std::clamp(settings.scan_stack_level, 0, 3);
}

void App::pile_note_filtered(const std::string &id, const std::string &title) {
  pile_filtered_next_.emplace_back(id, title);
}

void App::show_pile() {
  if (AppWindow *scan = window("scan"))
    scan->open = true;
}

void App::update_pile() {
  // lots parents (catalogue) : un item d'un sous-lot compte aussi pour les lots au-dessus
  if (pile_lots_version_ != catalog.lots_version) {
    pile_lots_version_ = catalog.lots_version;
    lot_parents_.clear();
    for (const Json &lot : catalog.lots.items())
      if (!lot["parent"].str().empty())
        lot_parents_[lot["id"].str()] = lot["parent"].str();
  }
  PileSelection next;
  int           last_ok = 0;
  const auto    add_lot = [&](const std::string &lot) {
    std::string current = lot;
    for (int guard = 0; !current.empty() && guard < 16; ++guard) {
      ++next.lots[current];
      const auto parent = lot_parents_.find(current);
      current           = parent == lot_parents_.end() ? std::string() : parent->second;
    }
  };
  for (const ScanEntry &entry : stack.entries()) {
    if (entry.state != EntryState::Ok || entry.duplicate)
      continue;
    if (entry.scan.kind == ScanKind::Item) {
      const std::string iid = entry.scan.id;
      if (!next.iids.insert(iid).second)
        continue;
      const std::string type = entry.data["type"].str();
      const std::string lot  = entry.data["location"].str();
      if (!type.empty())
        ++next.types[type];
      if (!lot.empty())
        add_lot(lot);
      if (entry.id > last_ok) {
        last_ok        = entry.id;
        next.last_iid  = iid;
        next.last_type = type;
        next.last_lot  = lot;
        next.last_pack.clear();
      }
    } else if (entry.scan.kind == ScanKind::SealedPack) {
      next.packs.insert(entry.scan.id);
      const std::string type = entry.data["type"].str();
      for (const std::string &iid : entry.pack_items)
        if (next.iids.insert(iid).second && !type.empty())
          ++next.types[type];
      if (entry.id > last_ok) {
        last_ok        = entry.id;
        next.last_pack = entry.scan.id;
        next.last_type = type;
        next.last_iid.clear();
        next.last_lot.clear();
      }
    }
  }
  if (stack.target.valid())
    next.target_lot = stack.target.id;
  for (const std::string &iid : next.iids)
    next.key += iid + ",";
  next.key += "|";
  for (const std::string &pack : next.packs)
    next.key += pack + ",";
  next.key += "|" + next.target_lot;
  // nouveau scan reconnu : evenement pour le filtre automatique et le saut (un scan retire n'en est pas un)
  next.event = pile_.event + (last_ok > pile_last_ok_ ? 1 : 0);
  pile_last_ok_ = std::max(pile_last_ok_, last_ok);
  if (stack.entries().empty())
    pile_last_ok_ = 0; // pile videe : les numeros de scan repartent de plus bas que le dernier compte
  pile_ = std::move(next);
  pile_filtered_ = std::exchange(pile_filtered_next_, {});

  // fenetre de la pile : toujours, des qu'elle contient un scan, ou a la demande
  AppWindow *scan = window("scan");
  if (scan == nullptr)
    return;
  const bool has     = !stack.empty() || stack.target.valid();
  const int  display = pile_display();
  if (display == 0)
    scan->open = true;
  else if (has && !pile_had_ && display == 1)
    scan->open = true; // premier scan : elle apparait, sans prendre le focus
  else if (!has && pile_had_)
    scan->open = false; // videe (vérif terminee, Vider la pile...) : elle laisse la place
  pile_had_ = has;
  if (scan->open != pile_shown_) {
    reflow_for_pile(scan->open);
    pile_shown_ = scan->open;
  }
}

// Fenetres collees a la colonne de la pile (Lots, fenetres de travail) : pile masquee, elles prennent sa place ; pile
// affichee, celles qui passent dessous s'arretent a son bord. Les petites fenetres flottantes ne bougent pas.
void App::reflow_for_pile(bool shown) {
  AppWindow *scan = window("scan");
  if (scan == nullptr)
    return;
  ImVec2 origin, size;
  work_area(origin, size);
  if (size.x <= 0.0f || size.y <= 0.0f)
    return;
  float left, right, top, bottom;
  if (scan->last_size.x > 0.0f && !scan->place_pending) {
    left   = scan->last_pos.x;
    right  = scan->last_pos.x + scan->last_size.x;
    top    = scan->last_pos.y;
    bottom = scan->last_pos.y + scan->last_size.y;
  } else {
    const auto &mode  = mode_layout();
    const auto  found = mode.find("scan");
    if (found == mode.end())
      return;
    left   = origin.x + found->second.x * size.x;
    right  = left + found->second.w * size.x;
    top    = origin.y + found->second.y * size.y;
    bottom = top + found->second.h * size.y;
  }
  const float eps = 8.0f;
  for (auto &target : windows) {
    if (target.get() == scan || !target->open || target->last_size.x <= 0.0f || target->place_pending)
      continue;
    float x0 = target->last_pos.x, x1 = x0 + target->last_size.x;
    const float y0 = target->last_pos.y, y1 = y0 + target->last_size.y;
    if (std::min(y1, bottom) - std::max(y0, top) <= eps)
      continue; // pas en face de la colonne
    if (shown) {
      if (x0 < left - eps && x1 > left + eps)
        x1 = left; // passe sous la pile par la gauche
      else if (x1 > right + eps && x0 < right - eps && x0 > left - eps)
        x0 = right; // pile a gauche de l'ecran
      else
        continue;
    } else {
      if (std::fabs(x1 - left) <= eps && x0 < left)
        x1 = right;
      else if (std::fabs(x0 - right) <= eps && x1 > right)
        x0 = left;
      else
        continue;
    }
    target->last_pos       = ImVec2(x0, y0);
    target->last_size      = ImVec2(x1 - x0, y1 - y0);
    target->resize_pending = true;
  }
}

// Place par defaut d'une fenetre (fractions de la zone de travail) selon que la pile est affichee ou non : comme
// reflow_for_pile, pour les fenetres placees d'apres la disposition (ouverture, Ctrl+Espace).
WindowLayout App::pile_layout(const std::string &id, WindowLayout layout) const {
  if (id == "scan")
    return layout;
  const auto &mode  = mode_layout();
  const auto  found = mode.find("scan");
  if (found == mode.end())
    return layout;
  const WindowLayout &scan  = found->second;
  const float         left  = scan.x, right = scan.x + scan.w;
  const float         eps   = 0.01f;
  const bool          shown = pile_shown_;
  if (std::min(layout.y + layout.h, scan.y + scan.h) - std::max(layout.y, scan.y) <= eps)
    return layout;
  float x0 = layout.x, x1 = layout.x + layout.w;
  if (shown) {
    if (x0 < left - eps && x1 > left + eps)
      x1 = left;
    else if (x1 > right + eps && x0 < right - eps && x0 > left - eps)
      x0 = right;
  } else {
    if (std::fabs(x1 - left) <= eps && x0 < left)
      x1 = right;
    else if (std::fabs(x0 - right) <= eps && x1 > right)
      x0 = left;
  }
  layout.x = x0;
  layout.w = x1 - x0;
  return layout;
}

} // namespace qrprotec
