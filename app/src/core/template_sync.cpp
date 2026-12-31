// Voir template_sync.hpp
#include "template_sync.hpp"

#include "json.hpp"
#include "system.hpp"
#include "update_check.hpp"
#include "../net/websocket.hpp"

#include <openssl/evp.h>

#include <algorithm>
#include <set>

namespace qrprotec {

namespace fs = std::filesystem;

namespace {

constexpr const char *kManifest = ".serveur.json";

bool ends_with(const std::string &value, const std::string &suffix) {
  return value.size() >= suffix.size() && value.compare(value.size() - suffix.size(), suffix.size(), suffix) == 0;
}

Json digests_json(const Digests &digests) {
  Json object = Json::object();
  for (const auto &[name, sha] : digests)
    object[name] = sha;
  return object;
}

Digests json_digests(const Json &object) {
  Digests digests;
  for (const auto &[name, sha] : object.members())
    if (!sha.str().empty())
      digests[name] = sha.str();
  return digests;
}

} // namespace

bool base64_decode(const std::string &text, std::string &data) {
  if (text.size() % 4 != 0)
    return false;
  data.assign(3 * (text.size() / 4), '\0');
  const int length = EVP_DecodeBlock(reinterpret_cast< unsigned char * >(data.data()),
                                     reinterpret_cast< const unsigned char * >(text.data()), static_cast< int >(text.size()));
  if (length < 0)
    return false;
  // EVP_DecodeBlock compte les octets de bourrage (« = ») comme des zeros
  std::size_t size = static_cast< std::size_t >(length);
  for (std::size_t index = text.size(); index > 0 && text[index - 1] == '=' && size > 0; --index)
    --size;
  data.resize(size);
  return true;
}

fs::path templates_cache_dir() {
  const fs::path config = user_config_dir();
  return config.empty() ? fs::path() : config / "modeles-serveur";
}

Digests local_digests(const fs::path &directory, const std::vector< std::string > &suffixes) {
  Digests         digests;
  std::error_code code;
  if (!fs::is_directory(directory, code))
    return digests;
  for (const auto &entry : fs::directory_iterator(directory, code)) {
    const std::string name = entry.path().filename().string();
    if (name.empty() || name[0] == '.' || !entry.is_regular_file(code))
      continue;
    if (std::none_of(suffixes.begin(), suffixes.end(), [&name](const std::string &suffix) { return ends_with(name, suffix); }))
      continue;
    std::string content;
    if (read_file(entry.path(), content, "modèles du serveur"))
      digests[name] = sha256_hex(content);
  }
  return digests;
}

SyncManifest load_manifest(const fs::path &directory) {
  SyncManifest manifest;
  std::string  text;
  if (!read_file(directory / kManifest, text, "modèles du serveur"))
    return manifest;
  const Json data    = Json::parse(text);
  manifest.templates = json_digests(data["templates"]);
  manifest.images    = json_digests(data["images"]);
  return manifest;
}

bool save_manifest(const fs::path &directory, const SyncManifest &manifest, std::string &error) {
  Json data         = Json::object();
  data["templates"] = digests_json(manifest.templates);
  data["images"]    = digests_json(manifest.images);
  return write_file_atomic(directory / kManifest, data.dump(), "modèles du serveur", error);
}

bool SyncPlan::empty() const {
  return download.empty() && upload.empty() && create.empty() && remove.empty() && conflict.empty();
}

SyncPlan plan_sync(const Digests &server, const Digests &local, const Digests &manifest) {
  SyncPlan              plan;
  std::set< std::string > names;
  for (const Digests *digests : { &server, &local })
    for (const auto &entry : *digests)
      names.insert(entry.first);
  const auto find = [](const Digests &digests, const std::string &name) {
    const auto found = digests.find(name);
    return found == digests.end() ? std::string() : found->second;
  };
  for (const std::string &name : names) {
    const std::string remote = find(server, name);
    const std::string here   = find(local, name);
    const std::string known  = find(manifest, name);
    if (!remote.empty() && here.empty())
      plan.download.push_back(name); // nouveau au serveur (ou retire d'ici : la copie revient)
    else if (!remote.empty() && remote == here)
      continue;
    else if (!remote.empty()) {
      if (here == known)
        plan.download.push_back(name); // change au serveur seulement
      else if (remote == known)
        plan.upload.push_back(name); // change ici seulement
      else
        plan.conflict.push_back(name); // change des deux cotes (ou deja la sans avoir ete recu)
    }
    else if (!known.empty() && here == known)
      plan.remove.push_back(name); // supprime au serveur, intact ici
    else
      plan.create.push_back(name); // nouveau ici, ou supprime au serveur apres une modification d'ici
  }
  return plan;
}

std::string conflict_name(const std::string &name, const Digests &taken) {
  const std::size_t dot       = name.rfind('.');
  const std::string stem      = dot == std::string::npos ? name : name.substr(0, dot);
  const std::string extension = dot == std::string::npos ? std::string() : name.substr(dot);
  for (int index = 1;; ++index) {
    const std::string candidate = stem + "-poste" + (index > 1 ? "-" + std::to_string(index) : std::string()) + extension;
    if (!taken.count(candidate))
      return candidate;
  }
}

} // namespace qrprotec
