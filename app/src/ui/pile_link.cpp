/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          pile_link.cpp
        -\-    _|__
         |\___/  . \        Created on 03 Dec. 2026 at 16:40
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "pile_link.hpp"

#include "../app/app.hpp"
#include "widgets.hpp"

namespace qrprotec {

bool PileLink::sync(App &app, const AppWindow &window) {
  bool                 changed = false;
  const PileSelection &pile    = app.pile();
  if (app.pile_unfilter_ == window.id) { // ✕ de la ligne « Filtre » de la pile
    app.pile_unfilter_.clear();
    if (on_) {
      on_        = false;
      dismissed_ = true;
      changed    = true;
    }
  }
  if (pile.empty()) {
    changed    = changed || on_;
    on_        = false;
    dismissed_ = false;
    jump_      = false;
    event_     = pile.event;
    key_       = pile.key;
    return changed;
  }
  const int level = app.pile_level();
  if (level < 2 && on_) {
    on_     = false;
    changed = true;
  }
  if (pile.event != event_) {
    const bool first = event_ < 0; // fenetre ouverte apres les scans : rien ne bouge
    event_           = pile.event;
    const bool work  = !first && app.pile_work_window() == window.id && !app.verif.active;
    if (work && level >= 2 && app.settings.scan_stack_auto_filter && !dismissed_ && !on_) {
      on_     = true;
      changed = true;
    }
    if (work && level >= 3)
      jump_ = true;
  }
  if (pile.key != key_) {
    key_    = pile.key;
    changed = changed || on_;
  }
  if (on_)
    app.pile_note_filtered(window.id, window.title);
  return changed;
}

bool PileLink::chip(App &app, int count, const char *what, bool same_line) {
  if (app.pile_level() < 2)
    return false;
  if (same_line)
    ImGui::SameLine();
  const std::string label = "● Pile (" + std::to_string(count) + ")###pile_chip";
  if (on_) {
    ImGui::PushStyleColor(ImGuiCol_Button, colors::blue);
    ImGui::PushStyleColor(ImGuiCol_ButtonHovered, ImVec4(0.20f, 0.47f, 0.80f, 1.0f));
    ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 1, 1, 1));
  }
  const bool clicked = button(label.c_str());
  if (on_)
    ImGui::PopStyleColor(3);
  if (on_)
    ImGui::SetItemTooltip("Seulement %s de la pile de scans.\nCliquer pour tout revoir.", what);
  else
    ImGui::SetItemTooltip("Ne garder que %s de la pile de scans.", what);
  if (clicked) {
    on_        = !on_;
    dismissed_ = !on_;
  }
  return clicked;
}

bool PileLink::take_jump() {
  const bool jump = jump_;
  jump_           = false;
  return jump;
}

void PileLink::set_filter(bool on) {
  on_        = on;
  dismissed_ = !on;
}

void PileLink::reset() {
  on_        = false;
  dismissed_ = false;
  jump_      = false;
}

bool pile_marks(const App &app) {
  return app.pile_level() >= 1;
}

void pile_mark(const App &app, int count, const char *tooltip) {
  if (count <= 0 || !pile_marks(app))
    return;
  if (count > 1)
    ImGui::TextColored(colors::blue, "● %d", count);
  else
    ImGui::TextColored(colors::blue, "●");
  ImGui::SetItemTooltip("%s", tooltip ? tooltip : "Dans la pile de scans");
  ImGui::SameLine();
}

} // namespace qrprotec
