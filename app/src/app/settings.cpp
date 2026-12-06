/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          settings.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 16:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "settings.hpp"
#include "../core/system.hpp"
#include "../printer/logging.hpp"
#include <cerrno>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>

namespace qrprotec {

namespace {

int to_int(const std::string &value, int fallback) {
  try {
    return std::stoi(value);
  } catch (const std::exception &) {
    return fallback;
  }
}

float to_float(const std::string &value, float fallback) {
  try {
    return std::stof(value);
  } catch (const std::exception &) {
    return fallback;
  }
}

} // namespace

AppSettings AppSettings::defaults() {
  AppSettings settings;
  // pile de scans en colonne a droite, fenetres de travail sur tout le reste de l'ecran (pas de fond
  // perdu autour, notamment sur le kiosk) ; les petites fenetres (paquet, telephone, reglages) flottent
  constexpr float kScanWidth = 0.28f;
  constexpr float kWorkWidth = 1.0f - kScanWidth;
  settings.layout["scan"]      = { true, kWorkWidth, 0.0f, kScanWidth, 1.0f };
  settings.layout["lots"]      = { true, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["verif"]     = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["stock"]     = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["inventory"] = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["pack"]      = { false, 0.30f, 0.15f, 0.40f, 0.55f };
  settings.layout["phone"]     = { false, 0.30f, 0.08f, 0.36f, 0.80f };
  settings.layout["items"]     = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["lot_types"] = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["reception"] = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["users"]     = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["journal"]   = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["reports"]   = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["departs"]   = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["settings"]  = { false, 0.20f, 0.05f, 0.45f, 0.85f };
  settings.layout["editor"]    = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["print_counts"] = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["purchases"] = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["dashboard"] = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  settings.layout["docs"]      = { false, 0.0f, 0.0f, kWorkWidth, 1.0f };
  // mode gestion : memes places, sauf l'Etat des lots en haut et le tableau de bord de la TECH en dessous ; la pile
  // de scans garde sa colonne a droite
  settings.gestion_layout              = settings.layout;
  settings.gestion_layout["lots"]      = { true, 0.0f, 0.0f, kWorkWidth, 0.5f };
  settings.gestion_layout["dashboard"] = { true, 0.0f, 0.5f, kWorkWidth, 0.5f };
  return settings;
}

std::filesystem::path AppSettings::file_path() {
  const std::filesystem::path directory = user_config_dir();
  return directory.empty() ? std::filesystem::path(".qrprotec-app.conf") : directory / "app.conf";
}

namespace {
std::string escape_line(const std::string &value) {
  std::string output;
  for (const char character : value)
    output += character == '\n' ? std::string("\\n") : character == '\\' ? std::string("\\\\") : std::string(1, character);
  return output;
}

std::string unescape_line(const std::string &value) {
  std::string output;
  for (std::size_t index = 0; index < value.size(); ++index) {
    if (value[index] == '\\' && index + 1 < value.size()) {
      output += value[index + 1] == 'n' ? '\n' : value[index + 1];
      ++index;
    } else {
      output += value[index];
    }
  }
  return output;
}
} // namespace

PhysicalLabel AppSettings::physical_label() const {
  PhysicalLabel label;
  label.width_mm                = label_width_mm;
  label.height_mm               = label_height_mm;
  label.rotate_counterclockwise = rotate_counterclockwise;
  label.flip                    = flip_labels;
  return label;
}

const char *AppSettings::api_env(const char *name) {
  const char *value = std::getenv(name);
  return value && *value ? value : nullptr;
}

ApiEndpoint AppSettings::api_endpoint() const {
  const auto pick = [](const char *name, const std::string &fallback) {
    const char *value = api_env(name);
    return value ? std::string(value) : fallback;
  };
  ApiEndpoint endpoint;
  endpoint.url     = pick("QRPROTEC_API_URL", api_url);
  endpoint.token   = pick("QRPROTEC_API_TOKEN", api_token);
  endpoint.key     = pick("QRPROTEC_API_KEY", api_key);
  endpoint.ca_file = pick("QRPROTEC_API_CA_FILE", api_ca_file);
  return endpoint;
}

void AppSettings::load() {
  errno = 0;
  std::ifstream input(file_path());
  if (!input && errno != ENOENT) // absent au premier lancement : normal
    error_log("Réglages illisibles (" + file_path().string() + ") : " + errno_text() + " ; valeurs par défaut", "réglages");
  std::string   line;
  int           layout_version = 0;
  std::map< std::string, WindowLayout > saved_layout;
  std::map< std::string, WindowLayout > saved_gestion_layout;
  while (std::getline(input, line)) {
    const std::size_t separator = line.find('=');
    if (separator == std::string::npos || line[0] == '#')
      continue;
    const std::string key   = line.substr(0, separator);
    const std::string value = line.substr(separator + 1);
    if (key == "api_url")
      api_url = value;
    else if (key == "api_token")
      api_token = value;
    else if (key == "api_key")
      api_key = value;
    else if (key == "api_ca_file")
      api_ca_file = value;
    else if (key == "auto_update")
      auto_update = to_int(value, 1) != 0;
    else if (key == "font_size")
      font_size = std::clamp(to_float(value, font_size), 10.0f, 40.0f);
    else if (key == "inactivity_minutes")
      inactivity_minutes = std::clamp(to_int(value, inactivity_minutes), 0, 24 * 60);
    else if (key == "expiring_soon_days")
      expiring_soon_days = std::clamp(to_int(value, expiring_soon_days), 0, 3650);
    else if (key == "order_lead_days")
      order_lead_days = std::clamp(to_int(value, order_lead_days), 0, 365);
    else if (key == "forecast_history_months")
      forecast_history_months = std::clamp(to_int(value, forecast_history_months), 1, 36);
    else if (key == "shared_machine")
      shared_machine = to_int(value, 1) != 0;
    else if (key == "dashboard_scale")
      dashboard_scale = std::clamp(to_int(value, 0), 0, 2);
    else if (key == "dashboard_expired_cost")
      dashboard_expired_cost = to_int(value, 0) != 0;
    else if (key == "scan_stack_display") {
      // -1 (ancien defaut « selon la machine », ecrit dans le fichier de chaque poste) : affichee des qu'elle contient
      // un scan, le nouveau defaut de tous les postes, kiosk partage compris
      const int display  = to_int(value, 1);
      scan_stack_display = display < 0 ? 1 : std::min(display, 2);
    }
    else if (key == "scan_stack_level")
      scan_stack_level = std::clamp(to_int(value, 3), 0, 3);
    else if (key == "scan_stack_auto_filter")
      scan_stack_auto_filter = to_int(value, 1) != 0;
    else if (key == "print_here")
      print_here = to_int(value, 0) != 0;
    else if (key == "debug_options")
      debug_options = to_int(value, 0) != 0;
    else if (key == "loaded_label_type")
      print.loaded_label_type = value;
    else if (key == "printer_kind")
      print.kind = printer_kind_from_id(value);
    else if (key == "printer_address")
      print.raw.address = value;
    else if (key == "printer_darkness")
      print.raw.darkness = std::clamp(to_int(value, print.raw.darkness), 0, 15);
    else if (key == "printer_ribbon")
      print.raw.ribbon = to_int(value, 1) != 0;
    else if (key == "printer_gap_mm")
      print.raw.gap_mm = std::clamp(to_float(value, static_cast< float >(print.raw.gap_mm)), 0.0f, 20.0f);
    else if (key == "printer_offset_x_mm")
      print.raw.offset_x_mm = std::clamp(to_float(value, static_cast< float >(print.raw.offset_x_mm)), -15.0f, 15.0f);
    else if (key == "printer_offset_y_mm")
      print.raw.offset_y_mm = std::clamp(to_float(value, static_cast< float >(print.raw.offset_y_mm)), -15.0f, 15.0f);
    else if (key == "printer_tear_off_mm")
      print.raw.tear_off_mm = std::clamp(to_float(value, static_cast< float >(print.raw.tear_off_mm)), -15.0f, 15.0f);
    else if (key == "printer_speed_ips")
      print.raw.speed_ips = std::clamp(to_int(value, print.raw.speed_ips), 2, 6);
    else if (key == "printer_device")
      print.serial.device = value;
    else if (key == "printer_baud")
      print.serial.baud_rate = to_int(value, print.serial.baud_rate);
    else if (key == "printer_density")
      print.density = std::clamp(to_int(value, print.density), 1, 5);
    else if (key == "printer_label_type")
      print.label_type = std::clamp(to_int(value, print.label_type), 1, 3);
    else if (key == "templates_dir")
      templates_dir = value;
    else if (key == "code_prefix")
      code_prefix = value;
    else if (key == "public_base_url")
      public_base_url = value;
    else if (key.rfind("template.", 0) == 0)
      label_templates[key.substr(9)] = value;
    else if (key == "remote_scanner_timeout_minutes")
      remote_scanner_timeout_minutes = std::clamp(to_int(value, 5), 1, 24 * 60);
    else if (key == "sound_enabled")
      sound_enabled = to_int(value, 1) != 0;
    else if (key == "beep_command")
      beep_command = value;
    else if (key == "flash_enabled")
      flash_enabled = to_int(value, 1) != 0;
    else if (key == "flash_in_sdk_mode")
      flash_in_sdk_mode = to_int(value, 1) != 0;
    else if (key == "scanner_beep_on")
      scanner_signal.beep_on = to_int(value, scanner_signal.beep_on);
    else if (key == "scanner_beep_off")
      scanner_signal.beep_off = to_int(value, scanner_signal.beep_off);
    else if (key == "scanner_beep_count")
      scanner_signal.beep_count = to_int(value, scanner_signal.beep_count);
    else if (key == "scanner_led_color")
      scanner_signal.led_color = to_int(value, scanner_signal.led_color);
    else if (key == "scanner_led_on")
      scanner_signal.led_on = to_int(value, scanner_signal.led_on);
    else if (key == "scanner_led_off")
      scanner_signal.led_off = to_int(value, scanner_signal.led_off);
    else if (key == "scanner_led_count")
      scanner_signal.led_count = to_int(value, scanner_signal.led_count);
    else if (key == "label_width_mm")
      label_width_mm = std::clamp(to_float(value, label_width_mm), 5.0f, 200.0f);
    else if (key == "label_height_mm")
      label_height_mm = std::clamp(to_float(value, label_height_mm), 5.0f, 500.0f);
    else if (key == "rotate_counterclockwise")
      rotate_counterclockwise = to_int(value, 0) != 0;
    else if (key == "flip_labels")
      flip_labels = to_int(value, 0) != 0;
    else if (key == "label_title")
      label_title = unescape_line(value);
    else if (key == "layout_version")
      layout_version = to_int(value, 0);
    else if (key.rfind("layout.", 0) == 0 || key.rfind("gestion_layout.", 0) == 0) {
      const bool         gestion = key[0] == 'g';
      WindowLayout       layout;
      int                open = 0;
      std::istringstream stream(value);
      char               comma = 0;
      if (stream >> open >> comma >> layout.x >> comma >> layout.y >> comma >> layout.w >> comma >> layout.h) {
        layout.open = open != 0;
        (gestion ? saved_gestion_layout : saved_layout)[key.substr(gestion ? 15 : 7)] = layout;
      }
    }
  }
  // une disposition enregistree par une version precedente (fenetres plein ecran) est ignoree
  if (layout_version >= kLayoutVersion)
    for (const auto &[id, window] : saved_layout)
      layout[id] = window;
  // disposition du mode gestion : enregistree a part depuis cette version (avant, la meme pour les deux modes)
  if (layout_version >= kLayoutVersion)
    for (const auto &[id, window] : saved_gestion_layout)
      gestion_layout[id] = window;
}

// Reglages ecrits dans le fichier, dans son ordre, sans la disposition des fenetres ni les modeles par usage
std::vector< std::pair< std::string, std::string > > AppSettings::values() const {
  std::vector< std::pair< std::string, std::string > > result;
  const auto add = [&result](const char *key, const auto &value) {
    std::ostringstream text;
    text << value;
    result.emplace_back(key, text.str());
  };
  add("api_url", api_url);
  add("api_token", api_token);
  add("api_key", api_key);
  add("api_ca_file", api_ca_file);
  add("font_size", font_size);
  add("inactivity_minutes", inactivity_minutes);
  add("shared_machine", (shared_machine ? 1 : 0));
  add("dashboard_scale", dashboard_scale);
  add("dashboard_expired_cost", (dashboard_expired_cost ? 1 : 0));
  add("scan_stack_display", scan_stack_display);
  add("scan_stack_level", scan_stack_level);
  add("scan_stack_auto_filter", (scan_stack_auto_filter ? 1 : 0));
  add("print_here", (print_here ? 1 : 0));
  add("debug_options", (debug_options ? 1 : 0));
  add("auto_update", (auto_update ? 1 : 0));
  add("expiring_soon_days", expiring_soon_days);
  add("order_lead_days", order_lead_days);
  add("forecast_history_months", forecast_history_months);
  add("printer_kind", printer_kind_id(print.kind));
  add("loaded_label_type", print.loaded_label_type);
  add("printer_address", print.raw.address);
  add("printer_darkness", print.raw.darkness);
  add("printer_ribbon", (print.raw.ribbon ? 1 : 0));
  add("printer_gap_mm", print.raw.gap_mm);
  add("printer_offset_x_mm", print.raw.offset_x_mm);
  add("printer_offset_y_mm", print.raw.offset_y_mm);
  add("printer_tear_off_mm", print.raw.tear_off_mm);
  add("printer_speed_ips", print.raw.speed_ips);
  add("printer_device", print.serial.device);
  add("printer_baud", print.serial.baud_rate);
  add("printer_density", print.density);
  add("printer_label_type", print.label_type);
  add("sound_enabled", (sound_enabled ? 1 : 0));
  add("remote_scanner_timeout_minutes", remote_scanner_timeout_minutes);
  add("beep_command", beep_command);
  add("flash_enabled", (flash_enabled ? 1 : 0));
  add("flash_in_sdk_mode", (flash_in_sdk_mode ? 1 : 0));
  add("scanner_beep_on", scanner_signal.beep_on);
  add("scanner_beep_off", scanner_signal.beep_off);
  add("scanner_beep_count", scanner_signal.beep_count);
  add("scanner_led_color", scanner_signal.led_color);
  add("scanner_led_on", scanner_signal.led_on);
  add("scanner_led_off", scanner_signal.led_off);
  add("scanner_led_count", scanner_signal.led_count);
  add("label_width_mm", label_width_mm);
  add("label_height_mm", label_height_mm);
  add("rotate_counterclockwise", (rotate_counterclockwise ? 1 : 0));
  add("flip_labels", (flip_labels ? 1 : 0));
  add("templates_dir", templates_dir);
  add("code_prefix", code_prefix);
  add("public_base_url", public_base_url);
  add("label_title", escape_line(label_title));
  return result;
}

bool AppSettings::save(std::string &error) const {
  const std::filesystem::path path = file_path();
  std::error_code             code;
  if (path.has_parent_path() && !std::filesystem::create_directories(path.parent_path(), code) && code) {
    error = "Impossible de créer le dossier " + path.parent_path().string() + " : " + system_error_text(code);
    return false;
  }
  errno = 0;
  std::ofstream output(path);
  if (!output) {
    error = "Impossible d'écrire " + path.string() + " : " + errno_text();
    return false;
  }
  // le fichier peut contenir la cle API du front
  std::filesystem::permissions(path, std::filesystem::perms::owner_read | std::filesystem::perms::owner_write,
                               std::filesystem::perm_options::replace, code);
  if (code)
    error_log("Droits de " + path.string() + " non restreints au propriétaire : " + system_error_text(code), "réglages");
  output << "# Réglages QRProtec (édités depuis la fenêtre Réglages)\n";
  for (const auto &[key, value] : values())
    output << key << '=' << value << '\n';
  output << "layout_version=" << kLayoutVersion << '\n';
  for (const auto &[category, template_path] : label_templates)
    output << "template." << category << '=' << template_path << '\n';
  for (const auto &[id, window] : layout)
    output << "layout." << id << '=' << (window.open ? 1 : 0) << ',' << window.x << ',' << window.y << ','
           << window.w << ',' << window.h << '\n';
  for (const auto &[id, window] : gestion_layout)
    output << "gestion_layout." << id << '=' << (window.open ? 1 : 0) << ',' << window.x << ',' << window.y << ','
           << window.w << ',' << window.h << '\n';
  output.close();
  if (!output) {
    error = "Erreur d'écriture des réglages (" + path.string() + ") : " + errno_text();
    return false;
  }
  return true;
}

std::filesystem::path StoredLogin::file_path() {
  return AppSettings::file_path().parent_path() / "session.conf";
}

StoredLogin StoredLogin::load() {
  StoredLogin   login;
  errno = 0;
  std::ifstream input(file_path());
  if (!input && errno != ENOENT)
    error_log("Session illisible (" + file_path().string() + ") : " + errno_text(), "session");
  std::string   line;
  while (std::getline(input, line)) {
    const std::size_t separator = line.find('=');
    if (separator == std::string::npos || line[0] == '#')
      continue;
    const std::string key   = line.substr(0, separator);
    const std::string value = line.substr(separator + 1);
    if (key == "matricule")
      login.matricule = value;
    else if (key == "key")
      login.key = value;
    else if (key == "nom")
      login.nom = unescape_line(value);
    else if (key == "prenom")
      login.prenom = unescape_line(value);
    else if (key == "passkey")
      login.passkey = value == "1";
  }
  return login;
}

bool StoredLogin::save(std::string &error) const {
  const std::filesystem::path path = file_path();
  std::error_code             code;
  if (path.has_parent_path() && !std::filesystem::create_directories(path.parent_path(), code) && code) {
    error = "Impossible de créer le dossier " + path.parent_path().string() + " : " + system_error_text(code);
    return false;
  }
  if (!std::filesystem::remove(path, code) && code)
    error_log("Ancienne session " + path.string() + " non supprimée : " + system_error_text(code), "session");
  // cree vide puis restreint au proprietaire avant d'y ecrire la cle du badge
  errno = 0;
  std::ofstream output(path);
  if (!output) {
    error = "Impossible d'écrire " + path.string() + " : " + errno_text();
    return false;
  }
  std::filesystem::permissions(path, std::filesystem::perms::owner_read | std::filesystem::perms::owner_write,
                               std::filesystem::perm_options::replace, code);
  if (code)
    error_log("Droits de " + path.string() + " non restreints au propriétaire : " + system_error_text(code), "session");
  output << "# Session QRProtec de cette machine (non partagée), effacée par « Se déconnecter »\n";
  if (badge())
    output << "matricule=" << matricule << '\n' << "key=" << key << '\n';
  else if (by_passkey())
    output << "matricule=" << matricule << '\n' << "passkey=1\n";
  else
    output << "nom=" << escape_line(nom) << '\n' << "prenom=" << escape_line(prenom) << '\n';
  output.close();
  if (!output) {
    error = "Erreur d'écriture de la session (" + path.string() + ") : " + errno_text();
    return false;
  }
  return true;
}

void StoredLogin::clear() {
  std::error_code code;
  if (!std::filesystem::remove(file_path(), code) && code)
    error_log("Session " + file_path().string() + " non effacée : " + system_error_text(code), "session");
}

} // namespace qrprotec
