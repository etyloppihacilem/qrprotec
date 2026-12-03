/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          unsaved.cpp
        -\-    _|__
         |\___/  . \        Created on 03 Dec. 2026 at 13:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "unsaved.hpp"

#include <cmath>
#include <cstdio>
#include <memory>
#include <set>

namespace qrprotec {

std::string short_value(const std::string &value, std::size_t max) {
  if (value.empty())
    return "(vide)";
  std::size_t characters = 0;
  for (std::size_t index = 0; index < value.size(); ++index) {
    if ((static_cast< unsigned char >(value[index]) & 0xC0) == 0x80)
      continue; // suite d'un caractere UTF-8
    if (characters++ == max)
      return value.substr(0, index) + "…";
  }
  return value;
}

namespace {

std::string number_text(double value) {
  char text[32];
  std::snprintf(text, sizeof(text), "%g", value);
  std::string result = text;
  for (char &c : result)
    if (c == '.')
      c = ',';
  return result;
}

} // namespace

void ChangeList::text(const std::string &label, const std::string &before, const std::string &after,
                      const char *changed) {
  if (before == after)
    return;
  if (before.find('\n') != std::string::npos || after.find('\n') != std::string::npos || before.size() > 48
      || after.size() > 48) {
    lines.push_back(label + " : " + changed);
    return;
  }
  const auto quoted = [](const std::string &value) {
    return value.empty() ? std::string("(vide)") : "« " + short_value(value) + " »";
  };
  lines.push_back(label + " : " + quoted(before) + " → " + quoted(after));
}

void ChangeList::number(const std::string &label, double before, double after, const std::string &unit) {
  if (std::fabs(before - after) < 1e-9)
    return;
  const std::string suffix = unit.empty() ? std::string() : " " + unit;
  lines.push_back(label + " : " + number_text(before) + suffix + " → " + number_text(after) + suffix);
}

void ChangeList::flag(const std::string &label, bool before, bool after) {
  if (before != after)
    lines.push_back(label + (after ? " : cochée" : " : décochée"));
}

void ChangeList::changed(const std::string &line, bool differs) {
  if (differs)
    lines.push_back(line);
}

void ChangeList::json(const Json &before, const Json &after, std::initializer_list< FieldLabel > labels) {
  std::set< std::string > known;
  for (const FieldLabel &field : labels) {
    known.insert(field.key);
    const Json &old_value = before[field.key];
    const Json &new_value = after[field.key];
    if (old_value.dump() == new_value.dump())
      continue;
    if (new_value.is_bool() || old_value.is_bool())
      flag(field.label, old_value.boolean(), new_value.boolean());
    else if (new_value.is_number() || old_value.is_number())
      number(field.label, old_value.num(), new_value.num());
    else if ((new_value.is_string() || new_value.is_null()) && (old_value.is_string() || old_value.is_null()))
      text(field.label, old_value.str(), new_value.str());
    else
      lines.push_back(std::string(field.label) + " : modifications");
  }
  bool others = false;
  for (const auto &[key, value] : after.members())
    others = others || (!known.count(key) && before[key].dump() != value.dump());
  for (const auto &[key, value] : before.members())
    others = others || (!known.count(key) && after[key].dump() != value.dump());
  if (others)
    lines.push_back("Autres réglages modifiés");
}

void save_in_order(std::vector< SaveStep > steps, std::function< void(bool) > done) {
  auto remaining = std::make_shared< std::vector< SaveStep > >(std::move(steps));
  auto next      = std::make_shared< std::function< void(std::size_t) > >();
  // pas de cycle de shared_ptr : chaque etape recoit une copie faible de `next`
  std::weak_ptr< std::function< void(std::size_t) > > weak = next;
  *next = [remaining, done, weak](std::size_t index) {
    if (index >= remaining->size()) {
      if (done)
        done(true);
      return;
    }
    auto self = weak.lock();
    (*remaining)[index]([remaining, done, self, index](bool ok) {
      if (!ok) {
        if (done)
          done(false);
        return;
      }
      (*self)(index + 1);
    });
  };
  (*next)(0);
}

} // namespace qrprotec
