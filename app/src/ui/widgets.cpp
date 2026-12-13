/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          widgets.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include <map>
#include "widgets.hpp"
#include "../core/plural.hpp"

#include "../core/codes.hpp"
#include "../core/search.hpp"
#include "imgui_internal.h"
#include "imgui_stdlib.h"
#include "qrcodegen.hpp"

#include <algorithm>
#include <chrono>
#include <cctype>
#include <cmath>
#include <limits>
#include <string>
#include <unordered_map>
#include <vector>

namespace qrprotec {

namespace {
// Raccourcis Alt+lettre des boutons : chaque bouton prend la premiere lettre libre de sa fenetre (initiales
// des mots d'abord, puis les autres lettres), soulignee dans son libelle. Les lettres sont attribuees dans
// l'ordre de dessin, a chaque frame : elles restent les memes tant que les boutons ne changent pas.
struct MnemonicFrame {
  int                                         frame = -1;
  std::unordered_map< ImGuiID, unsigned int > used; // lettres prises, par fenetre racine (bit 0 = a)
  // raccourci presse pendant une saisie : declenche a la frame suivante (voir mnemonic_button)
  int     deferred_frame  = -1;
  ImGuiID deferred_root   = 0;
  char    deferred_letter = 0;
};

MnemonicFrame &mnemonic_frame() {
  static MnemonicFrame state;
  if (state.frame != ImGui::GetFrameCount()) {
    state.frame = ImGui::GetFrameCount();
    state.used.clear();
  }
  return state;
}

bool ascii_letter(char character) {
  return (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z');
}

// Position de la lettre choisie dans le libelle affiche, -1 si aucune n'est libre
int pick_mnemonic(const char *text, const char *end, unsigned int &used) {
  const auto take = [&](const char *at) {
    const unsigned int bit = 1u << (std::tolower(static_cast< unsigned char >(*at)) - 'a');
    if (used & bit)
      return false;
    used |= bit;
    return true;
  };
  for (const char *at = text; at < end; ++at)
    if (ascii_letter(*at) && (at == text || at[-1] == ' ' || at[-1] == '(' || at[-1] == '\'') && take(at))
      return static_cast< int >(at - text);
  for (const char *at = text; at < end; ++at)
    if (ascii_letter(*at) && take(at))
      return static_cast< int >(at - text);
  return -1;
}

// Bouton ImGui avec raccourci Alt+lettre (Alt de gauche : Alt Gr sert a taper @, #, { sur un clavier francais).
// Les petits boutons et les boutons des tableaux (une ligne chacun) n'en ont pas : on y va au clavier avec
// les fleches.
bool mnemonic_button(const char *label, const ImVec2 &size, bool small, bool mnemonic = true) {
  const bool   pressed = small ? ImGui::SmallButton(label) : ImGui::Button(label, size);
  ImGuiWindow *window  = ImGui::GetCurrentWindow();
  if (small || !mnemonic || ImGui::GetCurrentTable() != nullptr || window->SkipItems)
    return pressed;
  const char *end = ImGui::FindRenderedTextEnd(label);
  if (end - label < 2)
    return pressed;
  const int index = pick_mnemonic(label, end, mnemonic_frame().used[window->RootWindow->ID]);
  if (index < 0)
    return pressed;

  // soulignement, place comme le texte du bouton (RenderTextClipped dans ButtonEx)
  const ImGuiStyle &style   = ImGui::GetStyle();
  const ImVec2      min     = ImGui::GetItemRectMin();
  const ImVec2      max     = ImGui::GetItemRectMax();
  const ImVec2      text    = ImGui::CalcTextSize(label, end);
  ImVec2            pos(min.x + style.FramePadding.x, min.y + style.FramePadding.y);
  pos.x                     = std::max(pos.x, pos.x + (max.x - min.x - style.FramePadding.x * 2 - text.x) * style.ButtonTextAlign.x);
  pos.y                     = std::max(pos.y, pos.y + (max.y - min.y - style.FramePadding.y * 2 - text.y) * style.ButtonTextAlign.y);
  const float left          = pos.x + ImGui::CalcTextSize(label, label + index).x;
  const float right         = left + ImGui::CalcTextSize(label + index, label + index + 1).x;
  const float line          = std::floor(pos.y + ImGui::GetFontSize() * 0.95f);
  if (right < max.x - style.FramePadding.x * 0.5f)
    window->DrawList->AddLine(ImVec2(left, line), ImVec2(right, line), ImGui::GetColorU32(ImGuiCol_Text),
                              std::max(1.0f, ImGui::GetFontSize() / 14.0f));

  const char     letter = static_cast< char >(std::tolower(static_cast< unsigned char >(label[index])));
  MnemonicFrame &state  = mnemonic_frame();
  if (state.deferred_frame == ImGui::GetFrameCount() && state.deferred_root == window->RootWindow->ID
      && state.deferred_letter == letter) {
    state.deferred_frame = -1;
    return !(GImGui->LastItemData.ItemFlags & ImGuiItemFlags_Disabled);
  }
  const ImGuiIO &io = ImGui::GetIO();
  if (pressed || !ImGui::IsKeyDown(ImGuiKey_LeftAlt) || io.KeyCtrl || io.KeySuper
      || (GImGui->LastItemData.ItemFlags & ImGuiItemFlags_Disabled)
      || !ImGui::IsWindowFocused(ImGuiFocusedFlags_RootAndChildWindows))
    return pressed;
  if (!ImGui::IsKeyPressed(static_cast< ImGuiKey >(ImGuiKey_A + letter - 'a'), false))
    return false;
  if (GImGui->ActiveId == 0)
    return true;
  // champ en cours de saisie : on le quitte d'abord, comme un clic, et le bouton agit a la frame suivante.
  // Sinon le champ reecrirait son texte a la frame suivante, apres que le bouton l'a vide.
  ImGui::ClearActiveID();
  state.deferred_frame  = ImGui::GetFrameCount() + 1;
  state.deferred_root   = window->RootWindow->ID;
  state.deferred_letter = letter;
  return false;
}

bool colored_button(const char *label, const ImVec4 &color, const ImVec2 &size, bool mnemonic = true) {
  ImGui::PushStyleColor(ImGuiCol_Button, color);
  ImGui::PushStyleColor(ImGuiCol_ButtonHovered, ImVec4(color.x * 1.1f, color.y * 1.1f, color.z * 1.1f, 1.0f));
  ImGui::PushStyleColor(ImGuiCol_ButtonActive, ImVec4(color.x * 0.85f, color.y * 0.85f, color.z * 0.85f, 1.0f));
  ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 1, 1, 1));
  const bool pressed = mnemonic_button(label, size, false, mnemonic);
  ImGui::PopStyleColor(4);
  return pressed;
}

std::string lower(std::string value) {
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char character) {
    return static_cast< char >(std::tolower(character));
  });
  return value;
}
} // namespace

bool button(const char *label, const ImVec2 &size) {
  return mnemonic_button(label, size, false);
}

bool small_button(const char *label) {
  return mnemonic_button(label, ImVec2(0, 0), true);
}

// Onglets : Ctrl+1 a Ctrl+9 choisissent le 1er au 9e onglet de la barre d'onglets de la fenetre qui a le focus.
bool tab_item(const char *label, ImGuiTabItemFlags flags) {
  static int                                 frame = -1;
  static std::unordered_map< ImGuiID, int > counts; // onglets deja dessines, par barre d'onglets
  if (frame != ImGui::GetFrameCount()) {
    frame = ImGui::GetFrameCount();
    counts.clear();
  }
  const ImGuiTabBar *bar   = GImGui->CurrentTabBar;
  const int          index = bar ? ++counts[bar->ID] : 0;
  if (index >= 1 && index <= 9 && ImGui::GetTopMostPopupModal() == nullptr
      && ImGui::IsWindowFocused(ImGuiFocusedFlags_RootAndChildWindows)
      && ImGui::IsKeyChordPressed(ImGuiMod_Ctrl | static_cast< ImGuiKey >(ImGuiKey_0 + index)))
    flags |= ImGuiTabItemFlags_SetSelected;
  const bool open = ImGui::BeginTabItem(label, nullptr, flags);
  if (index >= 1 && index <= 9)
    ImGui::SetItemTooltip("Ctrl+%d", index);
  return open;
}

bool danger_button(const char *label, const ImVec2 &size, bool mnemonic) {
  return colored_button(label, colors::red, size, mnemonic);
}

bool primary_button(const char *label, const ImVec2 &size) {
  return colored_button(label, colors::green, size);
}

bool warning_button(const char *label, const ImVec2 &size) {
  return colored_button(label, colors::orange, size);
}

namespace {
ImFont *bold_font = nullptr;
ImFont *mono_font = nullptr;

// Signalement, reconnaissable sans faire croire a un probleme en cours (meme sur un lot tout vert) :
// - gros bouton (strip > 0) : noir plein, liseré hachure noir et jaune a gauche, texte blanc en gras
// - petit (!) rond (strip == 0) : contour noir sur fond blanc, texte noir
bool report_shape(const char *id, const char *text, const ImVec2 &size, float rounding, float strip) {
  const bool   clicked = ImGui::InvisibleButton(id, size);
  const ImVec2 min     = ImGui::GetItemRectMin();
  const ImVec2 max     = ImGui::GetItemRectMax();
  ImDrawList  *draw    = ImGui::GetWindowDrawList();
  const bool   held    = ImGui::IsItemActive();
  const bool   hovered = ImGui::IsItemHovered();
  ImU32        ink     = IM_COL32_WHITE;
  if (strip > 0.0f) {
    const float shade = held ? 0.30f : hovered ? 0.22f : 0.07f;
    draw->AddRectFilled(min, max, ImGui::GetColorU32(ImVec4(shade, shade, shade, 1.0f)), rounding);
    const float band   = strip * 0.45f;
    const float height = max.y - min.y;
    draw->PushClipRect(min, ImVec2(min.x + strip, max.y), true);
    for (float x = min.x - height; x < min.x + strip; x += band * 2.0f)
      draw->AddQuadFilled(ImVec2(x, max.y), ImVec2(x + band, max.y), ImVec2(x + band + height, min.y),
                          ImVec2(x + height, min.y), IM_COL32(255, 212, 0, 255));
    draw->PopClipRect();
  } else {
    const float shade = held ? 0.80f : hovered ? 0.90f : 1.0f;
    draw->AddRectFilled(min, max, ImGui::GetColorU32(ImVec4(shade, shade, shade, 1.0f)), rounding);
    draw->AddRect(min, max, IM_COL32(17, 17, 17, 255), rounding, 0, 1.5f);
    ink = IM_COL32(17, 17, 17, 255);
  }
  ImFont      *font      = bold_font ? bold_font : ImGui::GetFont();
  const float  font_size = ImGui::GetFontSize();
  const float  extra     = bold_font ? 0.0f : 1.0f; // gras synthetique : texte redessine decale d'un pixel
  const ImVec2 text_size = font->CalcTextSizeA(font_size, FLT_MAX, 0.0f, text);
  const ImVec2 at((min.x + strip + max.x - text_size.x - extra) * 0.5f, (min.y + max.y - text_size.y) * 0.5f);
  draw->AddText(font, font_size, at, ink, text);
  if (extra > 0.0f)
    draw->AddText(font, font_size, ImVec2(at.x + extra, at.y), ink, text);
  return clicked;
}
} // namespace

void set_bold_font(ImFont *font) {
  bold_font = font;
}

ImFont *get_bold_font() {
  return bold_font;
}

void set_mono_font(ImFont *font) {
  mono_font = font;
}

ImFont *get_mono_font() {
  return mono_font;
}

bool report_button(const char *label, const ImVec2 &size) {
  const char  *end  = ImGui::FindRenderedTextEnd(label);
  std::string  text(label, end);
  const ImVec2 text_size = ImGui::CalcTextSize(text.c_str());
  const ImVec2 padding   = ImGui::GetStyle().FramePadding;
  // plus haut qu'un bouton ordinaire : bien reperable
  ImVec2       actual(size.x, size.y > 0 ? size.y : text_size.y + padding.y * 2 + ImGui::GetFontSize() * 0.6f);
  if (actual.x < 0)
    actual.x = std::max(1.0f, ImGui::GetContentRegionAvail().x + actual.x + 1.0f);
  const float strip = std::max(10.0f, actual.y * 0.35f); // liseré hachure a gauche
  if (actual.x == 0)
    actual.x = text_size.x + padding.x * 4 + strip;
  return report_shape(label, text.c_str(), actual, ImGui::GetStyle().FrameRounding, strip);
}

bool report_mark(const char *id) {
  const float side = ImGui::GetFrameHeight() * 0.8f;
  const bool  clicked = report_shape(id, "!", ImVec2(side, side), side * 0.5f, 0.0f);
  ImGui::SetItemTooltip("Signaler un problème");
  return clicked;
}

void warning_sign(float height) {
  const float  width = height * 64.0f / 56.0f; // memes proportions que le panneau du front web
  ImGui::Dummy(ImVec2(width, height));
  const ImVec2 min  = ImGui::GetItemRectMin();
  ImDrawList  *draw = ImGui::GetWindowDrawList();
  const ImU32  ink  = IM_COL32(17, 17, 17, 255);
  const float  unit = height / 56.0f;
  const auto   at   = [&](float x, float y) { return ImVec2(min.x + x * unit, min.y + y * unit); };
  draw->AddTriangleFilled(at(32, 3), at(61, 53), at(3, 53), IM_COL32(255, 212, 0, 255));
  draw->AddTriangle(at(32, 3), at(61, 53), at(3, 53), ink, 5.0f * unit);
  draw->AddLine(at(32, 19), at(32, 37), ink, 7.0f * unit);
  draw->AddCircleFilled(at(32, 19), 3.5f * unit, ink);
  draw->AddCircleFilled(at(32, 37), 3.5f * unit, ink);
  draw->AddCircleFilled(at(32, 45.5f), 4.0f * unit, ink);
}

void stock_bar(int quantity, int minimum, const ImVec2 &size, int extra) {
  const bool   empty = quantity <= 0 && minimum > 0; // x/0 : rien d'attendu, vert
  const bool   none  = quantity <= 0 && minimum <= 0 && extra <= 0; // 0/0 : orange, a remarquer mais rien a faire
  const ImVec4 color = empty ? colors::red : (none || quantity < minimum) ? colors::orange : colors::green;
  float        fraction = minimum > 0 ? static_cast< float >(quantity) / static_cast< float >(minimum) : 1.0f;
  if (empty)
    fraction = 1.0f; // barre entierement rouge : bien visible
  fraction = std::clamp(fraction, 0.0f, 1.0f);
  std::string overlay = quantity > 0 || minimum > 0 || extra <= 0
                          ? std::to_string(quantity) + "/" + std::to_string(minimum) : std::string();
  if (extra > 0)
    overlay += (overlay.empty() ? "+ " : " + ") + std::to_string(extra);
  ImGui::PushStyleColor(ImGuiCol_PlotHistogram, color);
  ImGui::PushStyleColor(ImGuiCol_Text, empty ? ImVec4(1, 1, 1, 1) : ImGui::GetStyleColorVec4(ImGuiCol_Text));
  ImGui::ProgressBar(fraction, size, overlay.c_str());
  ImGui::PopStyleColor(2);
}

void lot_bar(int present, int required, const ImVec2 &size) {
  stock_bar(std::min(present, required), required, size, std::max(0, present - required));
}

void optional_bar(int present, int expected, const ImVec2 &size) {
  const int   shown    = std::min(present, expected);
  const float fraction = expected > 0 ? std::clamp(static_cast< float >(shown) / static_cast< float >(expected), 0.0f, 1.0f)
                                      : 1.0f;
  std::string overlay = std::to_string(shown) + "/" + std::to_string(expected) + " facultatif";
  if (present > expected)
    overlay += " + " + std::to_string(present - expected);
  ImGui::PushStyleColor(ImGuiCol_PlotHistogram, shown >= expected ? colors::green : colors::grey);
  ImGui::ProgressBar(fraction, size, overlay.c_str());
  ImGui::PopStyleColor();
}

void requirement_bar(const Json &row, int present, const ImVec2 &size) {
  if (row["optional"].boolean())
    optional_bar(present, row["expected"].integer(), size);
  else
    lot_bar(present, row["required"].integer(), size);
}

float stock_order(int quantity, int minimum, int soon) {
  if (minimum > 0 && quantity < minimum)
    return static_cast< float >(quantity) / static_cast< float >(minimum);
  const int left = quantity - soon;
  if (minimum > 0 ? left < minimum : quantity > 0 && left <= 0)
    return 1.0f + (minimum > 0 ? static_cast< float >(left) / static_cast< float >(minimum) : 0.0f);
  if (minimum <= 0)
    return quantity <= 0 ? 2.0f : std::numeric_limits< float >::infinity();
  return 2.0f + static_cast< float >(quantity) / static_cast< float >(minimum);
}

void row_color(const ImVec4 &color, float alpha) {
  ImGui::TableSetBgColor(ImGuiTableBgTarget_RowBg1, ImGui::GetColorU32(ImVec4(color.x, color.y, color.z, alpha)));
}

bool json_combo(
  const char *label, const Json &list, const char *key_field, const char *name_field, std::string &selected,
  const char *filter
) {
  std::string preview = selected.empty() ? "(choisir)" : selected;
  for (const Json &entry : list.items())
    if (entry[key_field].str() == selected)
      preview = entry[name_field].str() + " (" + selected + ")";
  bool changed = false;
  if (ImGui::BeginCombo(label, preview.c_str(), ImGuiComboFlags_HeightLarge)) {
    const std::string needle = filter ? lower(filter) : std::string();
    for (const Json &entry : list.items()) {
      const std::string key  = entry[key_field].str();
      const std::string name = entry[name_field].str();
      if (!needle.empty() && lower(key + " " + name).find(needle) == std::string::npos)
        continue;
      const std::string text = name + " (" + key + ")";
      if (ImGui::Selectable(text.c_str(), key == selected)) {
        selected = key;
        changed  = true;
      }
    }
    ImGui::EndCombo();
  }
  return changed;
}

bool search_matches(const std::string &query, const std::string &text) {
  return search_score(query, text) >= 0;
}

namespace {
struct LimitState {
    int  max_chars;
    bool code;
};

bool continuation_byte(char character) {
  return (static_cast< unsigned char >(character) & 0xC0) == 0x80;
}

int utf8_length(const char *text, int bytes) {
  int count = 0;
  for (int index = 0; index < bytes; ++index)
    count += continuation_byte(text[index]) ? 0 : 1;
  return count;
}

int limit_callback(ImGuiInputTextCallbackData *data) {
  const LimitState &limit = *static_cast< const LimitState * >(data->UserData);
  if (data->EventFlag == ImGuiInputTextFlags_CallbackCharFilter)
    return limit.code && !(data->EventChar < 128 && std::isalnum(static_cast< int >(data->EventChar)));
  if (data->EventFlag != ImGuiInputTextFlags_CallbackEdit)
    return 0;
  int excess = utf8_length(data->Buf, data->BufTextLen) - limit.max_chars;
  if (excess <= 0)
    return 0;
  // retire les caracteres en trop juste avant le curseur : ceux qui viennent d'etre tapes ou colles
  int start = data->CursorPos;
  while (excess > 0 && start > 0) {
    --start;
    while (start > 0 && continuation_byte(data->Buf[start]))
      --start;
    --excess;
  }
  data->DeleteChars(start, data->CursorPos - start);
  // texte deja trop long (ne devrait pas arriver) : coupe la fin
  int end = data->BufTextLen;
  while (excess > 0 && end > 0) {
    --end;
    while (end > 0 && continuation_byte(data->Buf[end]))
      --end;
    --excess;
  }
  if (end < data->BufTextLen)
    data->DeleteChars(end, data->BufTextLen - end);
  return 0;
}

} // namespace

bool input_limited(const char *label, std::string &value, int max_chars, const char *hint, ImGuiInputTextFlags flags,
                   bool code) {
  LimitState limit{ max_chars, code };
  flags |= ImGuiInputTextFlags_CallbackEdit;
  if (code)
    flags |= ImGuiInputTextFlags_CallbackCharFilter;
  const bool changed = hint ? ImGui::InputTextWithHint(label, hint, &value, flags, limit_callback, &limit)
                            : ImGui::InputText(label, &value, flags, limit_callback, &limit);
  if (ImGui::IsItemActive() && utf8_length(value.data(), static_cast< int >(value.size())) >= max_chars)
    ImGui::SetTooltip("%d caractères maximum", max_chars);
  return changed;
}

bool input_limited_multiline(const char *label, std::string &value, int max_chars, const ImVec2 &size) {
  LimitState limit{ max_chars, false };
  const bool changed = ImGui::InputTextMultiline(label, &value, size, ImGuiInputTextFlags_CallbackEdit, limit_callback, &limit);
  if (ImGui::IsItemActive() && utf8_length(value.data(), static_cast< int >(value.size())) >= max_chars)
    ImGui::SetTooltip("%d caractères maximum", max_chars);
  return changed;
}

std::string name_taken(const Json &list, const char *key_field, const std::string &name, const std::string &skip_key,
                       bool *archived) {
  const std::string key = name_key(name);
  if (key.empty())
    return "";
  for (const Json &entry : list.items()) {
    if (!skip_key.empty() && entry[key_field].str() == skip_key)
      continue;
    if (name_key(entry["name"].str()) == key) {
      if (archived)
        *archived = entry["archived"].boolean() || !entry["active"].boolean(true);
      return entry["name"].str();
    }
  }
  return "";
}

Json without_archived(const Json &list) {
  Json result = Json::array();
  for (const Json &entry : list.items())
    if (!entry["archived"].boolean())
      result.push_back(entry);
  return result;
}

bool name_taken_warning(const Json &list, const char *key_field, const std::string &name, const std::string &skip_key,
                        const char *what) {
  bool              archived = false;
  const std::string existing = name_taken(list, key_field, name, skip_key, &archived);
  if (existing.empty())
    return false;
  ImGui::TextColored(colors::red, "%s « %s » existe déjà%s : choisissez un autre nom.", what, existing.c_str(),
                     archived ? " (archivé)" : "");
  return true;
}

namespace {
struct SearchState {
    std::string query;
    int         highlighted   = 0;
    bool        popup_hovered = false;
    bool        accept        = false; // Tab presse (callback de completion)
    int         move          = 0;     // fleches haut / bas (callback d'historique)
    bool        keep          = false; // rien tape ni choisi aux fleches depuis l'entree dans le champ : Tab /
                                       // Entree gardent la selection courante
};
std::unordered_map< ImGuiID, SearchState > search_states;

// Premiere ligne de la description, coupee a ~40 caracteres (sans couper un caractere UTF-8)
std::string description_excerpt(const std::string &description) {
  std::string line = description.substr(0, description.find('\n'));
  std::size_t end = 0;
  for (int count = 0; end < line.size() && count < 40; ++count) {
    ++end;
    while (end < line.size() && (static_cast< unsigned char >(line[end]) & 0xC0) == 0x80)
      ++end;
  }
  return end < line.size() ? line.substr(0, end) + "…" : line;
}

// Fleches haut / bas : sans le drapeau d'historique, la navigation clavier d'ImGui les prend et sort du champ
void search_history(SearchState &state, const ImGuiInputTextCallbackData *data) {
  state.move += data->EventKey == ImGuiKey_DownArrow ? 1 : -1;
}

int search_callback(ImGuiInputTextCallbackData *data) {
  SearchState &state = *static_cast< SearchState * >(data->UserData);
  if (data->EventFlag == ImGuiInputTextFlags_CallbackCompletion)
    state.accept = true;
  if (data->EventFlag == ImGuiInputTextFlags_CallbackHistory)
    search_history(state, data);
  return 0;
}
} // namespace

bool search_select(const char *id, const Json &list, const char *key_field, const char *name_field,
                   std::string &selected, const char *hint, const char *empty_label, float width,
                   const char *code_field) {
  ImGui::PushID(id);
  const auto entry_label = [&](const Json &entry) {
    const std::string code = code_field ? entry[code_field].str() : entry[key_field].str();
    return code.empty() ? entry[name_field].str() : entry[name_field].str() + " (" + code + ")";
  };
  SearchState &state = search_states[ImGui::GetID("state")];
  // libelle de la selection courante
  std::string selected_label = empty_label && selected.empty() ? empty_label : std::string();
  for (const Json &entry : list.items())
    if (entry[key_field].str() == selected && !selected.empty())
      selected_label = entry_label(entry);

  const ImGuiID input_id = ImGui::GetID("##input");
  const bool    active   = ImGui::GetActiveID() == input_id;
  // hors saisie : le champ montre la selection. Pas pendant un clic dans la liste des resultats : le clic fait
  // perdre la saisie au champ, et la liste doit rester celle de la recherche jusqu'au relachement du bouton.
  if (!active && !state.popup_hovered)
    state.query = selected_label;
  ImGui::SetNextItemWidth(width);
  const bool entered = ImGui::InputTextWithHint(
    "##input", hint, &state.query,
    ImGuiInputTextFlags_AutoSelectAll | ImGuiInputTextFlags_EnterReturnsTrue | ImGuiInputTextFlags_CallbackCompletion
      | ImGuiInputTextFlags_CallbackHistory,
    search_callback, &state
  );
  const bool   now_active = ImGui::IsItemActive();
  const ImVec2 min        = ImGui::GetItemRectMin();
  const ImVec2 max        = ImGui::GetItemRectMax();
  if (ImGui::IsItemActivated()) {
    state.highlighted = 0;
    state.keep        = true;
  }

  // resultats : texte tape (ou tout si le champ montre encore la selection), tries par pertinence
  const std::string query = state.query == selected_label ? std::string() : state.query;
  struct Match {
      int         score;
      std::string key;
      std::string label;
      std::string note; // extrait de la description quand c'est elle qui correspond
  };
  std::vector< Match > matches;
  if (empty_label && query.empty())
    matches.push_back({ 1000, "", empty_label, "" });
  for (const Json &entry : list.items()) {
    const std::string key   = entry[key_field].str();
    const std::string label = entry_label(entry);
    const int         score = search_score(query, label);
    if (score >= 0) {
      matches.push_back({ score, key, label, "" });
      continue;
    }
    // la description compte aussi (ex: nom commercial d'un medicament generique), apres les noms
    const std::string description = entry["description"].str();
    if (!description.empty() && search_score(query, description) >= 0)
      matches.push_back({ -1, key, label, description_excerpt(description) });
  }
  std::stable_sort(matches.begin(), matches.end(), [](const Match &a, const Match &b) { return a.score > b.score; });
  if (matches.size() > 15)
    matches.resize(15);
  state.highlighted = matches.empty() ? 0 : std::clamp(state.highlighted, 0, static_cast< int >(matches.size()) - 1);

  // en entrant dans un champ deja rempli (Tab), la selection courante reste choisie : Tab ou Entree sans rien taper
  // la garde au lieu de prendre le premier resultat. Les fleches partent d'elle, taper repart du meilleur resultat.
  int selected_index = -1;
  if (query.empty())
    for (std::size_t index = 0; index < matches.size(); ++index)
      if (matches[index].key == selected) {
        selected_index = static_cast< int >(index);
        break;
      }
  if (now_active && state.keep && !query.empty()) {
    state.keep        = false;
    state.highlighted = 0;
  }
  // selection hors des resultats montres (au-dela des 15 premiers) : aucun resultat surligne, elle est gardee
  const bool keep_current = state.keep && selected_index < 0 && !selected_label.empty();
  if (now_active && state.keep)
    state.highlighted = selected_index >= 0 ? selected_index : (keep_current ? -1 : state.highlighted);
  if (state.move != 0)
    state.keep = false;

  bool changed = false;
  const auto accept = [&](const Match &match) {
    changed     = match.key != selected;
    selected    = match.key;
    state.query = match.label;
    ImGui::ClearActiveID(); // referme la saisie : le champ affiche la selection
  };
  if (now_active) {
    state.highlighted += state.move;
    state.highlighted = matches.empty() ? 0 : std::clamp(state.highlighted, 0, static_cast< int >(matches.size()) - 1);
  }
  if (entered)
    consume_enter(); // Entree choisit le resultat, elle ne valide pas le dialogue
  if ((entered || state.accept) && keep_current && state.keep) {
    state.query = selected_label;
    ImGui::ClearActiveID();
  } else if ((entered || state.accept) && !matches.empty())
    accept(matches[static_cast< std::size_t >(std::max(state.highlighted, 0))]);
  state.accept = false;
  state.move   = 0;

  // liste deroulante des resultats, au premier plan sous le champ
  if (!changed && (now_active || state.popup_hovered)) {
    // sous le champ, ou au-dessus quand le bas de l'ecran manque de place (champ en bas d'une fenetre : sinon les
    // resultats sortent de l'ecran)
    const float          line     = ImGui::GetTextLineHeightWithSpacing();
    const float          max_h    = line * 12.0f;
    const float          wanted   = std::min(max_h, line * static_cast< float >(std::max< std::size_t >(matches.size(), 1) + 1)
                                                      + ImGui::GetStyle().WindowPadding.y * 2.0f);
    const ImGuiViewport *viewport = ImGui::GetWindowViewport();
    const float          below    = viewport->WorkPos.y + viewport->WorkSize.y - (max.y + 2.0f);
    const float          above    = min.y - 2.0f - viewport->WorkPos.y;
    const bool           up       = below < wanted && above > below;
    ImGui::SetNextWindowPos(ImVec2(min.x, up ? min.y - 2.0f : max.y + 2.0f), ImGuiCond_Always,
                            ImVec2(0.0f, up ? 1.0f : 0.0f));
    ImGui::SetNextWindowSizeConstraints(ImVec2(std::max(max.x - min.x, 240.0f), 0.0f),
                                        ImVec2(std::max(max.x - min.x, 420.0f),
                                               std::min(max_h, std::max(line * 3.0f, up ? above : below))));
    const std::string popup = std::string("##search_results_") + std::to_string(input_id);
    ImGui::Begin(popup.c_str(), nullptr,
                 ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoMove
                   | ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoFocusOnAppearing | ImGuiWindowFlags_NoNav
                   | ImGuiWindowFlags_AlwaysAutoResize);
    ImGui::BringWindowToDisplayFront(ImGui::GetCurrentWindow());
    if (matches.empty())
      ImGui::TextDisabled("Aucun résultat");
    for (std::size_t index = 0; index < matches.size(); ++index) {
      const bool highlighted = static_cast< int >(index) == state.highlighted;
      // choix des l'appui du bouton : la liste ne peut plus changer sous la souris avant le relachement
      const std::string text = matches[index].note.empty() ? matches[index].label
                                                           : matches[index].label + " · " + matches[index].note;
      if (ImGui::Selectable(text.c_str(), highlighted, ImGuiSelectableFlags_SelectOnClick))
        accept(matches[index]);
      if (highlighted && now_active)
        ImGui::SetScrollHereY();
    }
    ImGui::TextDisabled("↑↓ choisir · Tab/Entrée valider · Échap annuler");
    state.popup_hovered = ImGui::IsWindowHovered() && !changed;
    ImGui::End();
  } else {
    state.popup_hovered = false;
  }
  ImGui::PopID();
  return changed;
}

namespace {
// Saisie avec suggestions : limite de longueur (input_limited) et Tab pour completer
struct SuggestInput {
    LimitState   limit;
    SearchState *state;
};

int suggest_callback(ImGuiInputTextCallbackData *data) {
  SuggestInput &input = *static_cast< SuggestInput * >(data->UserData);
  if (data->EventFlag == ImGuiInputTextFlags_CallbackCompletion) {
    input.state->accept = true;
    return 0;
  }
  if (data->EventFlag == ImGuiInputTextFlags_CallbackHistory) {
    search_history(*input.state, data);
    return 0;
  }
  data->UserData   = &input.limit;
  const int result = limit_callback(data);
  data->UserData   = &input;
  return result;
}
} // namespace

bool input_suggest(const char *id, std::string &value, const std::vector< std::string > &suggestions, int max_chars,
                   const char *hint, float width) {
  ImGui::PushID(id);
  SearchState &state = search_states[ImGui::GetID("state")];
  SuggestInput input{ { max_chars, false }, &state };
  // suggestions qui correspondent au texte tape (toutes si le champ est vide), sauf celle deja tapee
  const auto matching = [&]() {
    const std::string          key = name_key(value);
    std::vector< std::string > found;
    for (const std::string &suggestion : suggestions)
      if (name_key(suggestion) != key && (key.empty() || search_matches(value, suggestion)))
        found.push_back(suggestion);
    return found;
  };
  // Tab ne complete que s'il y a quelque chose a completer (texte tape ou suggestion choisie aux fleches) : sinon il
  // passe au champ suivant comme ailleurs
  ImGuiInputTextFlags flags = ImGuiInputTextFlags_EnterReturnsTrue | ImGuiInputTextFlags_CallbackEdit
                            | ImGuiInputTextFlags_CallbackHistory;
  if ((!name_key(value).empty() || state.highlighted >= 0) && !matching().empty())
    flags |= ImGuiInputTextFlags_CallbackCompletion;
  ImGui::SetNextItemWidth(width);
  const bool entered = ImGui::InputTextWithHint("##input", hint ? hint : "", &value, flags, suggest_callback, &input);
  bool         changed = ImGui::IsItemEdited();
  const bool   active  = ImGui::IsItemActive();
  const ImVec2 min     = ImGui::GetItemRectMin();
  const ImVec2 max     = ImGui::GetItemRectMax();
  if (ImGui::IsItemActivated())
    state.highlighted = -1; // rien de choisi : Entree garde le texte tape

  const std::string                key     = name_key(value);
  const std::vector< std::string > matches = matching();
  if (active)
    state.highlighted += state.move;
  state.move        = 0;
  state.highlighted = std::clamp(state.highlighted, -1, static_cast< int >(matches.size()) - 1);

  bool       accepted = false;
  const auto accept   = [&](const std::string &suggestion) {
    value    = suggestion;
    changed  = true;
    accepted = true;
    ImGui::ClearActiveID();
  };
  // Tab : la suggestion choisie, sinon la premiere, puis le champ suivant ; Entree : la suggestion choisie s'il y en a
  // une
  if (state.accept && !matches.empty()) {
    accept(matches[static_cast< std::size_t >(std::max(0, state.highlighted))]);
    ImGui::SetKeyboardFocusHere();
  } else if (entered && state.highlighted >= 0) {
    accept(matches[static_cast< std::size_t >(state.highlighted)]);
    consume_enter(); // Entree choisit la suggestion, elle ne valide pas le dialogue
  }
  state.accept = false;

  if (!accepted && !matches.empty() && (active || state.popup_hovered)) {
    ImGui::SetNextWindowPos(ImVec2(min.x, max.y + 2.0f));
    ImGui::SetNextWindowSizeConstraints(ImVec2(std::max(max.x - min.x, 200.0f), 0.0f),
                                        ImVec2(std::max(max.x - min.x, 360.0f), ImGui::GetTextLineHeightWithSpacing() * 12.0f));
    const std::string popup = std::string("##suggestions_") + std::to_string(ImGui::GetID("##input"));
    ImGui::Begin(popup.c_str(), nullptr,
                 ImGuiWindowFlags_NoTitleBar | ImGuiWindowFlags_NoResize | ImGuiWindowFlags_NoMove
                   | ImGuiWindowFlags_NoSavedSettings | ImGuiWindowFlags_NoFocusOnAppearing | ImGuiWindowFlags_NoNav
                   | ImGuiWindowFlags_AlwaysAutoResize);
    ImGui::BringWindowToDisplayFront(ImGui::GetCurrentWindow());
    for (std::size_t index = 0; index < matches.size(); ++index) {
      const bool highlighted = static_cast< int >(index) == state.highlighted;
      if (ImGui::Selectable(matches[index].c_str(), highlighted, ImGuiSelectableFlags_SelectOnClick))
        accept(matches[index]);
      if (highlighted && active)
        ImGui::SetScrollHereY();
    }
    ImGui::TextDisabled(key.empty() ? "↑↓ choisir · Tab compléter" : "↑↓ choisir · Tab compléter · Entrée : garder le texte tapé");
    state.popup_hovered = ImGui::IsWindowHovered() && !accepted;
    ImGui::End();
  } else {
    state.popup_hovered = false;
  }
  if (active && utf8_length(value.data(), static_cast< int >(value.size())) >= max_chars)
    ImGui::SetTooltip("%d caractères maximum", max_chars);
  ImGui::PopID();
  return changed;
}

namespace {
using EnterClock = std::chrono::steady_clock;

bool escape_closed_popup = false;
bool texture_was_changed = false;
// Entree de la frame : a qui elle revient
bool enter_from_scan     = false; // fin d'une rafale de caracteres (douchette en mode clavier)
bool enter_in_multiline  = false; // saisie sur plusieurs lignes en cours (Ctrl+Entree valide quand meme)
bool enter_for_nav       = false; // la navigation clavier est sur un element : Entree l'active
bool enter_consumed      = false; // consume_enter()
bool enter_burst_pending = false; // note_enter_key() : Entree arrivee juste apres des caracteres
EnterClock::time_point last_character{};
EnterClock::time_point last_frame{};
EnterClock::duration   frame_slack{};
// Une douchette tape ses caracteres a quelques millisecondes d'intervalle puis Entree ; a la main, il faut bien plus
// entre la derniere lettre et Entree. Les evenements sont lus une fois par frame : la duree de la frame precedente
// s'ajoute au delai.
constexpr auto kScanEnterDelay = std::chrono::milliseconds(40);
} // namespace

void note_typed_character() {
  last_character = EnterClock::now();
}

void note_enter_key() {
  const auto now = EnterClock::now();
  enter_burst_pending = last_character != EnterClock::time_point{} && now - last_character < kScanEnterDelay + frame_slack;
}

void consume_enter() {
  enter_consumed = true;
}

void texture_changed() {
  texture_was_changed = true;
}

bool take_texture_changed() {
  const bool changed  = texture_was_changed;
  texture_was_changed = false;
  return changed;
}

void new_frame() {
  const ImGuiContext &context = *ImGui::GetCurrentContext();
  const int           popups  = context.OpenPopupStack.Size;
  // champ en cours de saisie a la fin de la frame precedente, quand Entree a ete tapee
  const bool text_active = context.ActiveId != 0 && context.InputTextState.ID == context.ActiveId;
  const bool multiline   = text_active && (context.InputTextState.Flags & ImGuiInputTextFlags_Multiline) != 0;
  ImGui::NewFrame();
  escape_closed_popup = ImGui::IsKeyPressed(ImGuiKey_Escape, false) && context.OpenPopupStack.Size < popups;
  const bool enter = ImGui::IsKeyPressed(ImGuiKey_Enter, false) || ImGui::IsKeyPressed(ImGuiKey_KeypadEnter, false);
  enter_in_multiline = enter && multiline;
  // dans un champ d'une ligne, Entree valide le dialogue (comme un formulaire) ; ailleurs, si la navigation clavier
  // montre un element (bouton choisi au Tab ou aux fleches), c'est lui qu'Entree active
  enter_for_nav   = enter && !text_active && context.NavActivatePressedId != 0;
  enter_from_scan = enter && enter_burst_pending;
  if (enter)
    enter_burst_pending = false;
  enter_consumed = false;
  const auto now = EnterClock::now();
  frame_slack    = last_frame == EnterClock::time_point{} ? EnterClock::duration::zero() : now - last_frame;
  last_frame     = now;
}

bool escape_pressed() {
  return !escape_closed_popup
      && ImGui::IsWindowFocused(ImGuiFocusedFlags_RootAndChildWindows | ImGuiFocusedFlags_NoPopupHierarchy)
      && ImGui::IsKeyPressed(ImGuiKey_Escape, false);
}

bool enter_pressed(bool outline) {
  if (enter_from_scan || enter_for_nav || enter_consumed)
    return false;
  if ((GImGui->CurrentItemFlags & ImGuiItemFlags_Disabled) != 0)
    return false;
  if (!ImGui::IsWindowFocused(ImGuiFocusedFlags_RootAndChildWindows | ImGuiFocusedFlags_NoPopupHierarchy))
    return false;
  // bouton principal du dialogue (dernier element dessine) : liseré discret, Entree le declenche
  if (outline && GImGui->LastItemData.ID != 0) {
    const float pad = 2.0f;
    ImGui::GetWindowDrawList()->AddRect(
      ImVec2(GImGui->LastItemData.Rect.Min.x - pad, GImGui->LastItemData.Rect.Min.y - pad),
      ImVec2(GImGui->LastItemData.Rect.Max.x + pad, GImGui->LastItemData.Rect.Max.y + pad),
      ImGui::GetColorU32(ImGuiCol_Text, 0.45f), ImGui::GetStyle().FrameRounding + pad, 0, 1.5f);
  }
  if (ImGui::IsWindowAppearing()) // l'Entree qui a ouvert le dialogue (scan, champ) ne le valide pas
    return false;
  const bool enter = ImGui::IsKeyPressed(ImGuiKey_Enter, false) || ImGui::IsKeyPressed(ImGuiKey_KeypadEnter, false);
  if (!enter)
    return false;
  const ImGuiKeyChord mods = ImGui::GetIO().KeyMods;
  if (enter_in_multiline)
    return mods == ImGuiMod_Ctrl;
  return mods == ImGuiMod_None;
}

bool confirm_button(const char *label, const char *question, const char *popup_id, const ImVec2 &size) {
  if (danger_button(label, size))
    ImGui::OpenPopup(popup_id);
  bool confirmed = false;
  if (ImGui::BeginPopup(popup_id)) {
    ImGui::TextUnformatted(question);
    if (danger_button("Confirmer") || enter_pressed()) {
      confirmed = true;
      ImGui::CloseCurrentPopup();
    }
    ImGui::SameLine();
    if (button("Annuler"))
      ImGui::CloseCurrentPopup();
    ImGui::EndPopup();
  }
  return confirmed;
}

StateKind state_kind(const std::string &kind) {
  return kind == "ok" ? StateKind::Ok : kind == "warn" ? StateKind::Warn : kind == "bad" ? StateKind::Bad : StateKind::None;
}

StateKind state_kind_of(const ImVec4 &color) {
  const auto same = [&color](const ImVec4 &other) {
    return color.x == other.x && color.y == other.y && color.z == other.z;
  };
  return same(colors::green) ? StateKind::Ok : same(colors::orange) ? StateKind::Warn : same(colors::red) ? StateKind::Bad
                                                                                                          : StateKind::None;
}

void draw_state_badge(ImDrawList *draw, const ImVec2 &center, float radius, StateKind kind, bool on_color) {
  if (kind == StateKind::None)
    return;
  const ImVec4 &color = kind == StateKind::Ok ? colors::green : kind == StateKind::Warn ? colors::orange : colors::red;
  const ImU32   state = ImGui::GetColorU32(color);
  const ImU32   white = IM_COL32(255, 255, 255, 255);
  const ImU32   ink   = on_color ? state : white;
  const float   line  = std::max(1.5f, radius * 0.16f);
  draw->AddCircleFilled(center, radius, on_color ? white : state, 24);
  if (on_color)
    draw->AddCircle(center, radius - line * 0.5f, state, 24, line);
  const auto at = [&center, radius](float x, float y) { return ImVec2(center.x + x * radius, center.y + y * radius); };
  const float stroke = std::max(1.6f, radius * 0.2f);
  if (kind == StateKind::Ok) {
    const ImVec2 points[] = { at(-0.42f, 0.02f), at(-0.12f, 0.32f), at(0.42f, -0.28f) };
    draw->AddPolyline(points, 3, ink, ImDrawFlags_None, stroke);
  } else if (kind == StateKind::Bad) {
    draw->AddLine(at(-0.32f, -0.32f), at(0.32f, 0.32f), ink, stroke);
    draw->AddLine(at(0.32f, -0.32f), at(-0.32f, 0.32f), ink, stroke);
  } else {
    // fleche en cercle (partie de 3h, tour dans le sens des aiguilles, pointe vers 1h) et horloge au centre
    const float thin = std::max(1.3f, radius * 0.13f);
    const float r    = radius * 0.56f;
    const float a0 = 0.0f, a1 = 5.35f;
    draw->PathArcTo(center, r, a0, a1, 24);
    draw->PathStroke(ink, ImDrawFlags_None, thin);
    const ImVec2 end(center.x + std::cos(a1) * r, center.y + std::sin(a1) * r);
    const ImVec2 tangent(-std::sin(a1), std::cos(a1)); // sens de la fleche
    const ImVec2 normal(std::cos(a1), std::sin(a1));
    const float  head = radius * 0.24f;
    draw->AddTriangleFilled(ImVec2(end.x + tangent.x * head * 1.3f, end.y + tangent.y * head * 1.3f),
                            ImVec2(end.x + normal.x * head, end.y + normal.y * head),
                            ImVec2(end.x - normal.x * head, end.y - normal.y * head), ink);
    draw->AddLine(center, at(0.0f, -0.3f), ink, thin);
    draw->AddLine(center, at(0.22f, 0.1f), ink, thin);
  }
}

void state_badge(StateKind kind, const char *tooltip, bool on_color) {
  const float  size   = ImGui::GetTextLineHeight();
  const ImVec2 origin = ImGui::GetCursorScreenPos();
  ImGui::Dummy(ImVec2(size, size));
  draw_state_badge(ImGui::GetWindowDrawList(), ImVec2(origin.x + size * 0.5f, origin.y + size * 0.5f), size * 0.5f, kind, on_color);
  if (tooltip && *tooltip)
    ImGui::SetItemTooltip("%s", tooltip);
}

std::string state_text(const std::string &label) {
  for (const char *symbol : { "✔ ", "✘ ", "⚠ ", "! ", "○ ", "↷ " })
    if (label.rfind(symbol, 0) == 0)
      return label.substr(std::char_traits< char >::length(symbol));
  return label;
}

void status_banner(const std::string &raw, const ImVec4 &color, float scale, StateKind badge) {
  ImGui::PushFont(nullptr, ImGui::GetStyle().FontSizeBase * scale);
  const std::string text = badge == StateKind::None ? raw : state_text(raw);
  const ImVec2 padding(ImGui::GetStyle().FramePadding.x * 2.0f, ImGui::GetStyle().FramePadding.y * 2.0f);
  const float  width  = ImGui::GetContentRegionAvail().x;
  const float  line   = ImGui::GetTextLineHeight();
  const float  lead   = badge == StateKind::None ? 0.0f : line * 1.15f + padding.x * 0.6f; // place de la bulle
  const ImVec2 size   = ImGui::CalcTextSize(text.c_str(), nullptr, false, width - padding.x * 2.0f - lead);
  const ImVec2 origin = ImGui::GetCursorScreenPos();
  const ImVec2 end(origin.x + width, origin.y + size.y + padding.y * 2.0f);
  ImDrawList  *draw = ImGui::GetWindowDrawList();
  draw->AddRectFilled(origin, end, ImGui::GetColorU32(color), 6.0f);
  if (badge != StateKind::None)
    draw_state_badge(draw, ImVec2(origin.x + padding.x + line * 0.575f, origin.y + padding.y + line * 0.5f), line * 0.575f, badge, true);
  ImGui::SetCursorScreenPos(ImVec2(origin.x + padding.x + lead, origin.y + padding.y));
  ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(1, 1, 1, 1));
  ImGui::PushTextWrapPos(origin.x + width - padding.x - ImGui::GetWindowPos().x);
  ImGui::TextUnformatted(text.c_str());
  ImGui::PopTextWrapPos();
  ImGui::PopStyleColor();
  ImGui::SetCursorScreenPos(ImVec2(origin.x, end.y + ImGui::GetStyle().ItemSpacing.y));
  ImGui::Dummy(ImVec2(0, 0));
  ImGui::PopFont();
}

LotStatus lot_status(const Json &lot) {
  // signalement ouvert « inutilisable » sur le lot : rouge, meme scelle ou verifie, jusqu'a sa resolution
  if (lot["unusable"].boolean())
    return LotStatus::Unusable;
  // lot d'un referentiel (B+) : des lignes de la liste ne sont dans aucun de ses sacs (serializers.lot_state)
  if (lot["unplaced"].size() > 0)
    return LotStatus::Unplaced;
  // « Vérif nécessaire » demandee par la gestion ou un admin : rouge, meme scelle, jusqu'a la prochaine verif
  if (lot["verif_required"].boolean())
    return LotStatus::Required;
  if (lot["is_sealed"].boolean())
    return lot["expired_count"].integer() > 0 ? LotStatus::SealedExpired : LotStatus::Sealed;
  if (lot["last_verif"].is_null()) // sous-lot facultatif : son lot parent se valide sans lui
    return lot["optional"].boolean() ? LotStatus::Optional : LotStatus::Never;
  if (!lot["complete"].boolean())
    return LotStatus::Incomplete;
  // type a scelle obligatoire : rouge tant qu'un nouveau scelle n'est pas pose
  if (lot["seal_required"].boolean())
    return lot["verif_recommended"].boolean() ? LotStatus::SealOpened : LotStatus::MustSeal;
  // scelle ouvert depuis la derniere vérif : rouge, un scelle ouvert ne peut pas etre utilise (serializers.seal_opened)
  if (lot["seal_opened"].boolean())
    return LotStatus::SealOpened;
  // materiel consomme en poste, note : orange, le rouge l'emporte (il exige une vérif complete)
  if (lot["restock_todo"].integer() > 0)
    return LotStatus::RestockTodo;
  return lot["verif_recommended"].boolean() ? LotStatus::Recommended : LotStatus::Verified;
}

bool lot_warn(LotStatus status) {
  return status == LotStatus::Recommended || status == LotStatus::RestockTodo;
}

bool lot_ok(LotStatus status) {
  return status == LotStatus::Verified || status == LotStatus::Sealed || status == LotStatus::Optional;
}

StateKind lot_state_kind(LotStatus status) {
  if (lot_warn(status))
    return StateKind::Warn;
  if (status == LotStatus::Optional)
    return StateKind::None;
  return lot_ok(status) ? StateKind::Ok : StateKind::Bad;
}

ImVec4 lot_status_color(LotStatus status) {
  if (lot_warn(status))
    return colors::orange;
  if (status == LotStatus::Optional)
    return colors::grey; // facultatif : ni a faire ni un probleme
  return lot_ok(status) ? colors::green : colors::red;
}

const char *lot_status_label(LotStatus status) {
  switch (status) {
    case LotStatus::Verified: return "✔ Complet";
    case LotStatus::Incomplete: return "✘ Incomplet";
    case LotStatus::Never: return "✘ Jamais vérifié";
    case LotStatus::Sealed: return "✔ Scellé";
    case LotStatus::SealedExpired: return "✘ Scellé, périmés";
    case LotStatus::Recommended: return "! Vérif recommandée";
    case LotStatus::SealOpened: return "✘ Scellé ouvert";
    case LotStatus::MustSeal: return "✘ Doit être scellé";
    case LotStatus::Optional: return "○ Facultatif";
    case LotStatus::Unusable: return "✘ Non utilisable (signalé)";
    case LotStatus::Unplaced: return "✘ Liste pas toute dans les sacs";
    case LotStatus::Required: return "✘ Vérif nécessaire";
    case LotStatus::RestockTodo: return "! Réassort à faire";
  }
  return "";
}

std::string lot_status_banner(const Json &lot) {
  const LotStatus status = lot_status(lot);
  std::string     banner;
  switch (status) {
    case LotStatus::Sealed: {
      banner = "✔ LOT SCELLÉ";
      if (!lot["seal_number"].str().empty())
        banner += " n°" + lot["seal_number"].str();
      if (const auto until = Date::parse(lot["valid_until"].str()))
        banner += " – valide jusqu'au " + until->display();
      return banner;
    }
    case LotStatus::SealedExpired: return "✘ LOT SCELLÉ MAIS CONTIENT DES PÉRIMÉS – à ouvrir";
    case LotStatus::Verified: return "✔ LOT VÉRIFIÉ ET COMPLET";
    case LotStatus::Recommended: {
      // sans reassort depuis la derniere verif : recommandee par l'ouverture du scelle (etiquette d'ouverture)
      if (lot["restocked_count"].integer() == 0 && !lot["back_from_list"].str().empty()) {
        banner = "! VÉRIF COMPLÈTE RECOMMANDÉE – rentré du départ « " + lot["back_from_list"].str() + " »";
        if (const auto when = Date::parse(lot["restocked"].str()))
          banner += " le " + when->display();
        if (!lot["restocked_by"].str().empty())
          banner += " par " + lot["restocked_by"].str();
        return banner;
      }
      if (lot["restocked_count"].integer() == 0 && !lot["marked_used"].is_null()) {
        banner = "! VÉRIF COMPLÈTE RECOMMANDÉE – lot marqué utilisé";
        if (const auto when = Date::parse(lot["marked_used"].str()))
          banner += " le " + when->display();
        if (!lot["marked_used_by"].str().empty())
          banner += " par " + lot["marked_used_by"].str();
        return banner;
      }
      if (lot["restocked_count"].integer() == 0)
        return "! VÉRIF COMPLÈTE RECOMMANDÉE";
      banner = "! VÉRIF COMPLÈTE RECOMMANDÉE – réassort";
      if (lot["restocked_count"].integer() > 0)
        banner += " de " + nb(lot["restocked_count"].integer(), "item");
      if (const auto when = Date::parse(lot["restocked"].str()))
        banner += " le " + when->display();
      if (!lot["restocked_by"].str().empty())
        banner += " par " + lot["restocked_by"].str();
      return banner;
    }
    case LotStatus::SealOpened: {
      // type a scelle obligatoire : vérif complete puis nouveau scelle ; autre type : vérif complete (un scelle
      // ouvert ne peut pas etre utilise, Hippolyte 2026-12-03)
      banner = lot["seal_required"].boolean() ? "✘ SCELLÉ OUVERT – vérif complète puis nouveau scellé requis"
                                              : "✘ SCELLÉ OUVERT – vérif complète requise avant de s'en servir";
      if (const auto when = Date::parse(lot["unsealed"].str()))
        banner += " (ouvert le " + when->display()
                  + (lot["unsealed_by"].str().empty() ? "" : " par " + lot["unsealed_by"].str()) + ")";
      return banner;
    }
    case LotStatus::MustSeal: return "✘ LOT VÉRIFIÉ, DOIT ÊTRE SCELLÉ – posez un nouveau scellé";
    case LotStatus::Required: {
      banner = "✘ VÉRIF NÉCESSAIRE";
      if (!lot["verif_required_by"].str().empty())
        banner += " – demandée par " + lot["verif_required_by"].str();
      if (const auto when = Date::parse(lot["verif_required_at"].str()))
        banner += " le " + when->display();
      return banner;
    }
    case LotStatus::RestockTodo: {
      long long total = 0;
      for (const Json &note : lot["restock_notes"].items())
        total += note["quantity"].integer();
      return "! RÉASSORT À FAIRE – " + nb(total, "item noté", "items notés") + " en poste, à remettre dans le lot";
    }
    case LotStatus::Unusable: return "✘ LOT NON UTILISABLE – signalé, voir les signalements";
    case LotStatus::Unplaced:
      return "✘ " + nb(static_cast< long long >(lot["unplaced"].size()), "LIGNE", "LIGNES") + " DE LA LISTE DANS AUCUN SAC – onglet Répartition";
    case LotStatus::Never: banner = "✘ LOT JAMAIS VÉRIFIÉ"; break;
    case LotStatus::Optional: banner = "○ SOUS-LOT FACULTATIF – jamais vérifié, son lot se valide sans lui"; break;
    case LotStatus::Incomplete:
      banner = "✘ LOT INCOMPLET";
      if (lot["verif_recommended"].boolean())
        banner += " – réassort depuis la dernière vérif";
      break;
  }
  if (lot["expired_count"].integer() > 0)
    banner += " – contient des périmés";
  return banner;
}

void help_marker(const char *text) {
  ImGui::SameLine();
  ImGui::TextDisabled("(?)");
  if (ImGui::BeginItemTooltip()) {
    ImGui::PushTextWrapPos(ImGui::GetFontSize() * 30.0f);
    ImGui::TextUnformatted(text);
    ImGui::PopTextWrapPos();
    ImGui::EndTooltip();
  }
}

Json without_hidden(const Json &rows) {
  std::map< std::string, const Json * > by_id;
  bool                                  any = false;
  for (const Json &row : rows.items()) {
    by_id[row["id"].str()] = &row;
    any                   = any || row["hidden"].boolean();
  }
  if (!any)
    return rows;
  const auto find = [&](const std::string &id) -> const Json * {
    const auto found = by_id.find(id);
    return found == by_id.end() ? nullptr : found->second;
  };
  Json result = Json::array();
  for (const Json &row : rows.items()) {
    if (row["hidden"].boolean())
      continue;
    const Json *parent = find(row["parent"].str());
    if (!parent) {
      result.push_back(row);
      continue;
    }
    Json copy  = row;
    int  depth = 0;
    std::string shown;
    for (int guard = 0; parent && guard < 64; ++guard, parent = find((*parent)["parent"].str())) {
      if ((*parent)["hidden"].boolean())
        continue;
      if (shown.empty())
        shown = (*parent)["id"].str();
      ++depth;
    }
    if (!shown.empty())
      copy["parent"] = shown;
    copy["depth"] = depth;
    result.push_back(copy);
  }
  return result;
}

bool lot_is_group(const Json &lot) {
  for (const Json &row : lot["global"]["lots"].items())
    if (row["id"].str() == lot["id"].str())
      return !row["counted"].boolean();
  return false;
}

std::string group_banner(const Json &lot, ImVec4 &color, bool *all_ok) {
  // sous-lots : lignes qui suivent le lot avec une profondeur plus grande (ordre de l'arborescence)
  int  depth = -1, problems = 0, counted = 0;
  bool warn = false;
  for (const Json &row : lot["global"]["lots"].items()) {
    if (depth < 0) {
      if (row["id"].str() == lot["id"].str())
        depth = row["depth"].integer();
      continue;
    }
    if (row["depth"].integer() <= depth)
      break;
    if (!row["counted"].boolean())
      continue;
    ++counted;
    const std::string kind = row["effective"]["kind"].str();
    if (kind != "ok")
      ++problems;
    warn = warn || kind == "warn";
  }
  if (all_ok)
    *all_ok = problems == 0;
  if (problems == 0) {
    color = colors::green;
    return "✔ SOUS-LOTS TOUS VALIDES (" + std::to_string(counted) + ")";
  }
  color = warn && problems == 1 ? colors::orange : colors::red;
  return "✘ " + std::to_string(problems) + (problems > 1 ? " SOUS-LOTS" : " SOUS-LOT") + " À TRAITER SUR "
       + std::to_string(counted);
}

void draw_qr(const std::string &payload, float size) {
  const qrcodegen::QrCode code  = qrcodegen::QrCode::encodeText(payload.c_str(), qrcodegen::QrCode::Ecc::MEDIUM);
  const int               count = code.getSize() + 8; // marge blanche de 4 modules
  const float             cell  = std::floor(size / static_cast< float >(count));
  const float             side  = cell * static_cast< float >(count);
  const ImVec2            origin = ImGui::GetCursorScreenPos();
  ImDrawList             *draw   = ImGui::GetWindowDrawList();
  draw->AddRectFilled(origin, ImVec2(origin.x + side, origin.y + side), IM_COL32(255, 255, 255, 255));
  for (int y = 0; y < code.getSize(); ++y)
    for (int x = 0; x < code.getSize(); ++x)
      if (code.getModule(x, y)) {
        const ImVec2 corner(origin.x + (x + 4) * cell, origin.y + (y + 4) * cell);
        draw->AddRectFilled(corner, ImVec2(corner.x + cell, corner.y + cell), IM_COL32(0, 0, 0, 255));
      }
  ImGui::Dummy(ImVec2(side, side));
}

bool depart_show_combo(const char *label, std::string &value, bool with_default) {
  static const char *const kValues[] = { "", "featured", "normal", "hidden" };
  static const char *const kLabels[] = { "Comme son type", "Mis en avant", "Normal", "Masqué" };
  const int first   = with_default ? 0 : 1;
  int       current = first == 0 ? 0 : 2;
  for (int index = first; index < 4; ++index)
    if (value == kValues[index])
      current = index;
  bool changed = false;
  if (ImGui::BeginCombo(label, kLabels[current])) {
    for (int index = first; index < 4; ++index)
      if (ImGui::Selectable(kLabels[index], index == current)) {
        value   = kValues[index];
        changed = true;
      }
    ImGui::EndCombo();
  }
  return changed;
}

} // namespace qrprotec
