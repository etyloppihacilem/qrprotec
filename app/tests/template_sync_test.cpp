// Copie locale des modeles d'etiquettes du serveur (core/template_sync.hpp) : plan de mise a jour, noms de conflit,
// manifeste et empreintes d'un dossier, base64.
// assert garde ses effets (ecritures de fichiers) meme en Release : les verifications ne sont jamais compilees a vide
#undef NDEBUG
#include "core/template_sync.hpp"

#include "core/system.hpp"

#include <cassert>
#include <cstdio>
#include <filesystem>
#include <string>

using namespace qrprotec;

static void test_plan() {
  // serveur, ici, manifeste (ce qui a ete recu la derniere fois)
  const Digests server   = { { "a.qr", "1" }, { "b.qr", "2" }, { "c.qr", "3b" }, { "d.qr", "4b" }, { "f.qr", "6" } };
  const Digests local    = { { "a.qr", "1" }, { "b.qr", "2b" }, { "c.qr", "3" }, { "d.qr", "4c" }, { "e.qr", "5" },
                             { "g.qr", "7" }, { "h.qr", "8b" } };
  const Digests manifest = { { "a.qr", "1" }, { "b.qr", "2" }, { "c.qr", "3" }, { "d.qr", "4" }, { "g.qr", "7" },
                             { "h.qr", "8" } };
  const SyncPlan plan = plan_sync(server, local, manifest);
  assert(plan.download == (std::vector< std::string >{ "c.qr", "f.qr" })); // change au serveur, nouveau au serveur
  assert(plan.upload == (std::vector< std::string >{ "b.qr" }));           // change ici seulement
  assert(plan.conflict == (std::vector< std::string >{ "d.qr" }));         // change des deux cotes
  assert(plan.remove == (std::vector< std::string >{ "g.qr" }));           // supprime au serveur, intact ici
  // nouveau ici ; supprime au serveur apres une modification d'ici : renvoye plutot que perdu
  assert(plan.create == (std::vector< std::string >{ "e.qr", "h.qr" }));
  assert(!plan.empty());
  // premiere copie : tout vient du serveur
  const SyncPlan first = plan_sync(server, {}, {});
  assert(first.download.size() == server.size() && first.upload.empty() && first.create.empty());
  // deja la sans avoir ete recu, et different : conflit (la version d'ici n'est jamais perdue)
  assert(plan_sync({ { "x.qr", "1" } }, { { "x.qr", "2" } }, {}).conflict.size() == 1);
  assert(plan_sync(server, server, server).empty());
}

static void test_conflict_name() {
  assert(conflict_name("item.qr", {}) == "item-poste.qr");
  assert(conflict_name("item.qr", { { "item-poste.qr", "" } }) == "item-poste-2.qr");
  assert(conflict_name("logo.png", {}) == "logo-poste.png");
}

static void test_base64() {
  for (const std::string &data : { std::string(), std::string("a"), std::string("ab"), std::string("abc"),
                                   std::string("\x89PNG\r\n\x1a\n\0\xff", 10) }) {
    std::string decoded;
    assert(base64_decode(base64_encode(data), decoded));
    assert(decoded == data);
  }
  std::string ignored;
  assert(!base64_decode("abc", ignored));
}

static void test_folder() {
  const std::filesystem::path directory = std::filesystem::temp_directory_path() / "qrprotec-template-sync-test";
  std::filesystem::remove_all(directory);
  std::string error;
  assert(write_file_atomic(directory / "item.qr", "{}", "test", error));
  assert(write_file_atomic(directory / "notes.txt", "x", "test", error));
  assert(write_file_atomic(directory / ".cache.qr", "x", "test", error));
  const Digests digests = local_digests(directory, { ".qr" });
  assert(digests.size() == 1);
  assert(digests.at("item.qr") == sha256_hex("{}"));
  assert(sha256_hex("{}") == "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  SyncManifest manifest;
  manifest.templates["item.qr"] = digests.at("item.qr");
  manifest.images["logo.png"]   = "ab";
  assert(save_manifest(directory, manifest, error));
  const SyncManifest loaded = load_manifest(directory);
  assert(loaded.templates == manifest.templates && loaded.images == manifest.images);
  assert(local_digests(directory, { ".qr" }).size() == 1); // le manifeste (fichier cache) n'est pas un modele
  assert(load_manifest(directory / "absent").templates.empty());
  std::filesystem::remove_all(directory);
}

int main() {
  test_plan();
  test_conflict_name();
  test_base64();
  test_folder();
  std::puts("template_sync_test OK");
  return 0;
}
