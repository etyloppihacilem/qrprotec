// Descriptif des modifications non enregistrees (ui/unsaved.cpp) : lignes produites, envois l'un apres l'autre
#include "../src/ui/unsaved.hpp"

#include <cassert>
#include <cstdio>
#include <functional>
#include <string>
#include <vector>

using namespace qrprotec;

namespace {

void test_json_changes() {
  Json before = Json::object(), after = Json::object();
  before["name"] = "Sac PSE";
  after["name"]  = "Sac PSE 2";
  before["perissable"] = true;
  after["perissable"]  = false;
  before["min_quantity"] = 3;
  after["min_quantity"]  = 5;
  before["tasks"] = Json::array();
  after["tasks"]  = Json::array();
  after["tasks"].push_back("Voyant vert");
  before["hidden"] = 1;
  after["hidden"]  = 2;
  before["same"] = "x";
  after["same"]  = "x";
  ChangeList list;
  list.json(before, after,
            { { "name", "Nom" }, { "perissable", "Périssable" }, { "min_quantity", "Minimum" }, { "tasks", "Tâches" },
              { "same", "Pareil" } });
  const std::vector< std::string > expected = { "Nom : « Sac PSE » → « Sac PSE 2 »", "Périssable : décochée",
                                                "Minimum : 3 → 5", "Tâches : modifications",
                                                "Autres réglages modifiés" };
  for (std::size_t i = 0; i < list.lines.size(); ++i)
    std::printf("%s\n", list.lines[i].c_str());
  assert(list.lines == expected);
}

void test_text() {
  ChangeList list;
  list.text("Description", "a", "a\nb");
  list.text("Nom", "", "B+");
  list.text("Nom", "pareil", "pareil");
  list.number("Prix", 1.5, 2.0, "€");
  assert(list.lines.size() == 3);
  assert(list.lines[0] == "Description : texte modifié");
  assert(list.lines[1] == "Nom : (vide) → « B+ »");
  assert(list.lines[2] == "Prix : 1,5 € → 2 €");
  assert(short_value("éééé", 2) == "éé…");
  assert(short_value("") == "(vide)");
}

void test_save_in_order() {
  std::vector< std::function< void(bool) > > pending; // envois « en cours » : reponse donnee plus tard
  std::vector< int >                         sent;
  int                                        result = -1;
  const auto step = [&](int id) {
    return SaveStep([&, id](std::function< void(bool) > done) {
      sent.push_back(id);
      pending.push_back(std::move(done));
    });
  };
  save_in_order({ step(1), step(2), step(3) }, [&](bool ok) { result = ok ? 1 : 0; });
  assert(sent == std::vector< int >{ 1 }); // le suivant attend la reponse
  pending.back()(true);
  assert((sent == std::vector< int >{ 1, 2 }));
  pending.back()(false); // refus : on s'arrete
  assert((sent == std::vector< int >{ 1, 2 }) && result == 0);

  result = -1;
  sent.clear();
  pending.clear();
  save_in_order({ step(4) }, [&](bool ok) { result = ok ? 1 : 0; });
  pending.back()(true);
  assert(result == 1);
  save_in_order({}, [&](bool ok) { result = ok ? 2 : 0; });
  assert(result == 2);
}

} // namespace

int main() {
  test_json_changes();
  test_text();
  test_save_in_order();
  std::printf("unsaved_test : OK\n");
  return 0;
}
