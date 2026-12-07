/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          codes.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 15:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "codes.hpp"

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <ctime>
#include <vector>

namespace qrprotec {

namespace {

bool all_digits(const std::string &value) {
  for (const char character : value)
    if (!std::isdigit(static_cast< unsigned char >(character)))
      return false;
  return !value.empty();
}

bool is_leap(int year) {
  return (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
}

int days_in_month(int year, int month) {
  static const int days[] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
  if (month == 2 && is_leap(year))
    return 29;
  return days[month - 1];
}

std::string trim(const std::string &value) {
  std::size_t start = 0;
  std::size_t end   = value.size();
  while (start < end && std::isspace(static_cast< unsigned char >(value[start])))
    ++start;
  while (end > start && std::isspace(static_cast< unsigned char >(value[end - 1])))
    --end;
  return value.substr(start, end - start);
}

} // namespace

Date Date::today() {
  const std::time_t now = std::time(nullptr);
  std::tm           local{};
#ifdef _WIN32
  localtime_s(&local, &now);
#else
  localtime_r(&now, &local);
#endif
  return { local.tm_year + 1900, local.tm_mon + 1, local.tm_mday };
}

bool Date::valid() const {
  return year >= 1900 && year <= 9999 && month >= 1 && month <= 12 && day >= 1 && day <= days_in_month(year, month);
}

std::optional< Date > Date::parse(const std::string &input) {
  const std::string text = trim(input);
  Date              date;
  if (text.size() == 8 && all_digits(text)) {
    date = { std::stoi(text.substr(0, 4)), std::stoi(text.substr(4, 2)), std::stoi(text.substr(6, 2)) };
  } else if (text.size() == 10 && text[4] == '-' && text[7] == '-') {
    const std::string y = text.substr(0, 4), m = text.substr(5, 2), d = text.substr(8, 2);
    if (!all_digits(y) || !all_digits(m) || !all_digits(d))
      return std::nullopt;
    date = { std::stoi(y), std::stoi(m), std::stoi(d) };
  } else if (text.size() == 10 && text[2] == '/' && text[5] == '/') {
    const std::string d = text.substr(0, 2), m = text.substr(3, 2), y = text.substr(6, 4);
    if (!all_digits(y) || !all_digits(m) || !all_digits(d))
      return std::nullopt;
    date = { std::stoi(y), std::stoi(m), std::stoi(d) };
  } else if (text.size() >= 10 && text[4] == '-' && text[7] == '-') {
    // horodatage ISO complet : on ne garde que la date
    return parse(text.substr(0, 10));
  } else {
    return std::nullopt;
  }
  if (!date.valid())
    return std::nullopt;
  return date;
}

std::string Date::iso() const {
  char buffer[16];
  std::snprintf(buffer, sizeof(buffer), "%04d-%02d-%02d", year, month, day);
  return buffer;
}

std::string Date::display() const {
  char buffer[16];
  std::snprintf(buffer, sizeof(buffer), "%02d/%02d/%04d", day, month, year);
  return buffer;
}

std::string Date::weekday() const {
  // Sakamoto : 0 = dimanche
  static const int t[] = { 0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4 };
  static const char *const names[] = { "dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi" };
  const int y = month < 3 ? year - 1 : year;
  return names[(y + y / 4 - y / 100 + y / 400 + t[month - 1] + day) % 7];
}

std::string relative_datetime(const std::string &timestamp, const Date &today, bool long_form, bool on) {
  const auto date = Date::parse(timestamp);
  if (!date)
    return "-";
  // horodatage en heure locale (le serveur l'envoie deja converti)
  const std::string time = timestamp.size() >= 16 && timestamp[10] == 'T' ? " à " + timestamp.substr(11, 5) : "";
  if (*date == today)
    return "aujourd'hui" + time;
  if (*date == today.plus_days(-1))
    return "hier" + time;
  return (on ? "le " : "") + (long_form ? date->weekday() + " " : "") + date->display() + time;
}

Date Date::plus_days(int days) const {
  Date result = *this;
  while (days > 0) {
    ++result.day;
    if (result.day > days_in_month(result.year, result.month)) {
      result.day = 1;
      if (++result.month > 12) {
        result.month = 1;
        ++result.year;
      }
    }
    --days;
  }
  while (days < 0) {
    if (--result.day < 1) {
      if (--result.month < 1) {
        result.month = 12;
        --result.year;
      }
      result.day = days_in_month(result.year, result.month);
    }
    ++days;
  }
  return result;
}

bool Date::operator<(const Date &other) const {
  if (year != other.year)
    return year < other.year;
  if (month != other.month)
    return month < other.month;
  return day < other.day;
}

bool Date::operator==(const Date &other) const {
  return year == other.year && month == other.month && day == other.day;
}

namespace {

std::optional< Date > make_date(int year, int month, int day) {
  if (year < 100)
    year += 2000;
  const Date date{ year, month, day };
  if (!date.valid() || year < 2000 || year > 2199)
    return std::nullopt;
  return date;
}

std::optional< Date > end_of_month(int year, int month) {
  if (year < 100)
    year += 2000;
  if (month < 1 || month > 12 || year < 2000 || year > 2199)
    return std::nullopt;
  return Date{ year, month, days_in_month(year, month) };
}

} // namespace

std::optional< Date > parse_user_date(const std::string &input) {
  // decoupe en groupes de chiffres
  std::vector< std::string > groups;
  std::string                current;
  for (const char character : trim(input)) {
    if (std::isdigit(static_cast< unsigned char >(character))) {
      current += character;
    } else if (character == '/' || character == '-' || character == '.' || character == ' ') {
      if (!current.empty())
        groups.push_back(current);
      current.clear();
    } else {
      return std::nullopt;
    }
  }
  if (!current.empty())
    groups.push_back(current);
  const auto number = [](const std::string &text) { return std::stoi(text); };

  if (groups.size() == 3) {
    if (groups[0].size() == 4) // 2026-09-02
      return make_date(number(groups[0]), number(groups[1]), number(groups[2]));
    if (groups[0].size() <= 2 && groups[1].size() <= 2 && (groups[2].size() == 2 || groups[2].size() == 4))
      return make_date(number(groups[2]), number(groups[1]), number(groups[0]));
    return std::nullopt;
  }
  if (groups.size() == 2) {
    if (groups[0].size() <= 2 && (groups[1].size() == 2 || groups[1].size() == 4)) // 09/2026, 9/26
      return end_of_month(number(groups[1]), number(groups[0]));
    if (groups[0].size() == 4 && groups[1].size() <= 2) // 2026-09
      return end_of_month(number(groups[0]), number(groups[1]));
    return std::nullopt;
  }
  if (groups.size() != 1)
    return std::nullopt;
  const std::string &digits = groups[0];
  switch (digits.size()) {
    case 8: { // JJMMAAAA, sinon AAAAMMJJ
      if (auto date = make_date(number(digits.substr(4, 4)), number(digits.substr(2, 2)), number(digits.substr(0, 2))))
        return date;
      return make_date(number(digits.substr(0, 4)), number(digits.substr(4, 2)), number(digits.substr(6, 2)));
    }
    case 6: { // MMAAAA (09 2026), sinon JJMMAA (02 09 26)
      if (digits.compare(2, 2, "20") == 0 || digits.compare(2, 2, "21") == 0)
        if (auto date = end_of_month(number(digits.substr(2, 4)), number(digits.substr(0, 2))))
          return date;
      return make_date(number(digits.substr(4, 2)), number(digits.substr(2, 2)), number(digits.substr(0, 2)));
    }
    case 4: // MMAA
      return end_of_month(number(digits.substr(2, 2)), number(digits.substr(0, 2)));
    default: return std::nullopt;
  }
}

bool is_iid(const std::string &code) {
  if (code.size() != kIidLength)
    return false;
  for (const char character : code)
    if (!std::isalnum(static_cast< unsigned char >(character)))
      return false;
  return all_digits(code.substr(kTypeLength, kDateLength));
}

namespace {

// Longueur du caractere UTF-8 qui commence a text[i], mis en majuscule dans out : ASCII, latin-1 (U+00E0-U+00FE sauf
// ÷) et œ / æ. Les autres caracteres sont recopies tels quels.
std::size_t upper_char(const std::string &text, std::size_t i, std::string &out) {
  const auto byte = static_cast< unsigned char >(text[i]);
  if (byte < 0x80) {
    out += static_cast< char >(std::toupper(byte));
    return 1;
  }
  if (i + 1 < text.size()) {
    const auto next = static_cast< unsigned char >(text[i + 1]);
    if (byte == 0xC3 && next >= 0xA0 && next <= 0xBE && next != 0xB7) {
      out += static_cast< char >(byte);
      out += static_cast< char >(next - 0x20);
      return 2;
    }
    if (byte == 0xC5 && next == 0x93) { // œ → Œ
      out += "\xC5\x92";
      return 2;
    }
  }
  std::size_t length = byte >= 0xF0 ? 4 : byte >= 0xE0 ? 3 : byte >= 0xC0 ? 2 : 1;
  length = std::min(length, text.size() - i);
  out.append(text, i, length);
  return length;
}

} // namespace

std::string utf8_upper(const std::string &text) {
  std::string out;
  for (std::size_t i = 0; i < text.size();)
    i += upper_char(text, i, out);
  return out;
}

std::string utf8_capitalize(const std::string &text) {
  if (text.empty())
    return text;
  std::string out;
  const std::size_t first = upper_char(text, 0, out);
  return out + text.substr(first);
}

std::string compact_iid(const std::string &iid) {
  if (!is_iid(iid))
    return iid;
  const std::string date    = iid.substr(kTypeLength, kDateLength);
  const std::string counter = iid.substr(kTypeLength + kDateLength);
  const std::size_t zeros   = counter.find_first_not_of('0');
  std::string       compact = iid.substr(0, kTypeLength) + (date == "00000000" ? "D" : date);
  // N seulement s'il retire au moins deux zeros : « N » + 7 caracteres aurait la longueur d'un compteur complet
  if (zeros != std::string::npos && zeros >= 2)
    return compact + "N" + counter.substr(zeros);
  return compact + counter;
}

namespace {

// iid complet d'un iid sans code d'antenne, complet ou en forme courte ; vide sinon
std::string expand_plain_iid(const std::string &code) {
  if (is_iid(code))
    return code;
  if (code.size() < kTypeLength + 2)
    return {};
  for (const char character : code)
    if (!std::isalnum(static_cast< unsigned char >(character)))
      return {};
  std::size_t position = kTypeLength;
  std::string date;
  if (code[position] == 'D') {
    date = "00000000";
    ++position;
  } else if (code.size() >= position + kDateLength && all_digits(code.substr(position, kDateLength))) {
    date = code.substr(position, kDateLength);
    position += kDateLength;
  } else {
    return {};
  }
  std::string counter = code.substr(position);
  if (counter.size() >= 2 && counter.size() <= kCounterLength - 1 && counter[0] == 'N')
    counter = std::string(kCounterLength - (counter.size() - 1), '0') + counter.substr(1);
  else if (counter.size() != kCounterLength)
    return {};
  return code.substr(0, kTypeLength) + date + counter;
}

std::string &own_prefix() {
  static std::string prefix;
  return prefix;
}

bool is_prefix(const std::string &text) {
  if (text.size() != kCodePrefixLength)
    return false;
  for (const char character : text)
    if (!std::isdigit(static_cast< unsigned char >(character)) && !std::isupper(static_cast< unsigned char >(character)))
      return false;
  return true;
}

} // namespace

void set_code_prefix(const std::string &prefix) {
  own_prefix() = is_prefix(prefix) ? prefix : std::string();
}

const std::string &code_prefix() {
  return own_prefix();
}

std::string item_code(const std::string &iid) {
  return own_prefix() + compact_iid(iid);
}

std::string expand_iid(const std::string &code, std::string *foreign) {
  const std::string &own = own_prefix();
  if (!own.empty() && code.compare(0, own.size(), own) == 0)
    if (std::string iid = expand_plain_iid(code.substr(own.size())); !iid.empty())
      return iid;
  if (std::string iid = expand_plain_iid(code); !iid.empty())
    return iid;
  if (foreign && code.size() > kCodePrefixLength && is_prefix(code.substr(0, kCodePrefixLength))
      && !expand_plain_iid(code.substr(kCodePrefixLength)).empty())
    *foreign = code.substr(0, kCodePrefixLength);
  return {};
}

std::string read_id(const std::string &code, std::size_t length, std::string *foreign) {
  if (code.size() == length + kCodePrefixLength && is_prefix(code.substr(0, kCodePrefixLength))) {
    if (code.compare(0, kCodePrefixLength, own_prefix()) == 0)
      return code.substr(kCodePrefixLength);
    if (foreign)
      *foreign = code.substr(0, kCodePrefixLength);
    return {};
  }
  return code;
}

std::string url_decode(const std::string &value) {
  std::string output;
  for (std::size_t index = 0; index < value.size(); ++index) {
    const char character = value[index];
    if (character == '+') {
      output += ' ';
    } else if (character == '%' && index + 2 < value.size() && std::isxdigit(static_cast< unsigned char >(value[index + 1]))
               && std::isxdigit(static_cast< unsigned char >(value[index + 2]))) {
      output += static_cast< char >(std::stoi(value.substr(index + 1, 2), nullptr, 16));
      index += 2;
    } else {
      output += character;
    }
  }
  return output;
}

std::map< std::string, std::string > parse_query(const std::string &query) {
  std::map< std::string, std::string > params;
  std::size_t                          start = 0;
  while (start <= query.size()) {
    std::size_t end = query.find('&', start);
    if (end == std::string::npos)
      end = query.size();
    const std::string pair = query.substr(start, end - start);
    if (!pair.empty()) {
      const std::size_t equal = pair.find('=');
      if (equal == std::string::npos)
        params[url_decode(pair)] = "";
      else
        params[url_decode(pair.substr(0, equal))] = url_decode(pair.substr(equal + 1));
    }
    start = end + 1;
  }
  return params;
}

bool is_douchette(const std::string &code) {
  std::string lower(code);
  for (char &c : lower)
    c = static_cast< char >(std::tolower(static_cast< unsigned char >(c)));
  return lower.find("douchette") != std::string::npos;
}

const std::vector< std::string > &douchette_phrases() {
  static const std::vector< std::string > phrases = {
      "Pourquoi, au nom du Graal, vous avez scanné la douchette ?",
      "C'est pas faux. Enfin si : ça, c'est la douchette.",
      "Scanner la douchette avec la douchette ? On en a gros !",
      "Faut pas respirer la compote, ça fait tousser. Et faut pas scanner la douchette.",
      "Le gras, c'est la vie. La douchette, c'est pas un produit.",
      "Douchette ! Ça vaut combien au cul de chouette ? Zéro.",
      "Merlin, c'est encore vous qui avez scanné la douchette ?",
      "Sire, on a un problème : quelqu'un a scanné la douchette.",
      "Vous avez scanné la douchette. La douchette vous scanne en retour.",
      "Inventaire : 1 douchette, état : très perplexe.",
      "La douchette, c'est pour scanner. C'est pas elle qu'on scanne.",
      "Et après, on scanne le lecteur de badge ?",
  };
  return phrases;
}

namespace {

// Meme format que MATRICULE_RE (database/inventory/views/common.py) et MATRICULE_RE de web/app/state.js
bool is_matricule(const std::string &code) {
  if (code.empty() || code.size() > 16)
    return false;
  for (const char character : code)
    if (!std::isalnum(static_cast< unsigned char >(character)) && character != '_' && character != '-')
      return false;
  return true;
}

void set_item(ParsedScan &scan, const std::string &iid) {
  scan.kind      = ScanKind::Item;
  scan.id        = iid;
  scan.item_type = iid.substr(0, kTypeLength);
  const std::string date = iid.substr(kTypeLength, kDateLength);
  if (date != "00000000")
    scan.peremption = Date::parse(date);
}

} // namespace

namespace {
std::string encode_param(const std::string &value) {
  std::string output;
  for (const unsigned char character : value) {
    if (std::isalnum(character) || character == '-' || character == '_' || character == '.' || character == '~') {
      output += static_cast< char >(character);
    } else {
      char buffer[4];
      std::snprintf(buffer, sizeof(buffer), "%%%02X", character);
      output += buffer;
    }
  }
  return output;
}

bool starts_with_nocase(const std::string &text, const std::string &prefix) {
  if (text.size() < prefix.size())
    return false;
  for (std::size_t i = 0; i < prefix.size(); ++i)
    if (std::tolower(static_cast< unsigned char >(text[i])) != std::tolower(static_cast< unsigned char >(prefix[i])))
      return false;
  return true;
}
} // namespace

std::string poste_action_code(const std::string &action, const std::vector< std::pair< std::string, std::string > > &params) {
  std::string code = std::string(kPosteActionPrefix) + action;
  char        separator = '?';
  for (const auto &[key, value] : params) {
    code += separator + key + "=" + encode_param(value);
    separator = '&';
  }
  return code;
}

ParsedScan parse_scan(const std::string &input) {
  ParsedScan scan;
  scan.raw               = trim(input);
  const std::string code = scan.raw;
  // code d'action rapide des postes (pas une URL : ignore par le telephone)
  if (starts_with_nocase(code, kPosteActionPrefix)) {
    const std::string rest     = code.substr(std::string(kPosteActionPrefix).size());
    const std::size_t question = rest.find('?');
    std::string       action   = rest.substr(0, question);
    for (char &c : action)
      c = static_cast< char >(std::tolower(static_cast< unsigned char >(c)));
    if (!action.empty()) {
      scan.kind   = ScanKind::PosteAction;
      scan.id     = action;
      scan.params = question == std::string::npos ? std::map< std::string, std::string >()
                                                  : parse_query(rest.substr(question + 1));
    }
    return scan;
  }
  // etiquette d'item : l'iid seul (ancien format, code-barres et petit QR, eventuellement en forme courte) ou
  // l'URL <base>/item?id=IID
  if (const std::string iid = expand_iid(code, &scan.foreign); !iid.empty() || !scan.foreign.empty()) {
    if (!iid.empty())
      set_item(scan, iid); // sinon : item d'une autre antenne, refuse (Unknown, foreign)
    return scan;
  }
  const std::size_t question = code.find('?');
  if (code.find("://") == std::string::npos || question == std::string::npos) {
    // matricule seul (code d'une carte sans l'URL du badge) : badge sans cle, le serveur exige alors le PIN
    if (is_matricule(code)) {
      scan.kind = ScanKind::User;
      scan.id   = code;
    }
    return scan;
  }
  std::string path = code.substr(0, question);
  while (!path.empty() && path.back() == '/')
    path.pop_back();
  const std::string route  = path.substr(path.find_last_of('/') + 1);
  auto              params = parse_query(code.substr(question + 1));
  // id de l'etiquette sans le code de l'antenne ; etiquette d'une autre antenne : refusee (Unknown, foreign)
  if (route == "verif" || route == "seal" || route == "unseal" || (route == "count" && !params["lot"].empty()))
    params["lot"] = read_id(params["lot"], kLotIdLength, &scan.foreign);
  else if (route == "pack")
    params["id"] = read_id(params["id"], kPackIdLength, &scan.foreign);
  else if (route == "item" || route == "task")
    expand_iid(params["id"], &scan.foreign);
  if (!scan.foreign.empty())
    return scan;
  if (route == "item" && !expand_iid(params["id"]).empty()) {
    set_item(scan, expand_iid(params["id"]));
  } else if (route == "task" && !expand_iid(params["id"]).empty()) {
    set_item(scan, expand_iid(params["id"]));
    scan.task = true;
  } else if (route == "verif" && !params["lot"].empty()) {
    scan.kind = ScanKind::Lot;
    scan.id   = params["lot"];
    scan.key  = params["key"];
  } else if (route == "badge" && !params["m"].empty()) {
    scan.kind = ScanKind::User;
    scan.id   = params["m"];
    scan.key  = params["key"];
    scan.temp = params["t"];
    if (!params["o"].empty() && !params["c"].empty()) { // QR code du telephone (passkey) : cle OTP et code de 30 s
      scan.temp = params["o"];
      scan.otp  = params["c"];
    }
  } else if (route == "seal" && !params["lot"].empty() && !params["s"].empty()) {
    scan.kind = ScanKind::LotSeal;
    scan.id   = params["lot"];
    scan.key  = params["s"];
  } else if (route == "unseal" && !params["lot"].empty() && !params["c"].empty()) {
    scan.kind = ScanKind::LotSealOpen;
    scan.id   = params["lot"];
    scan.key  = params["c"];
  } else if (route == "pack" && !params["id"].empty()) {
    scan.kind = ScanKind::SealedPack;
    scan.id   = params["id"];
    scan.key  = params["o"]; // etiquette de paquet ouvert (paquet pre-etiquete) : sa cle
  } else if (route == "liste" && !params["id"].empty()) {
    scan.kind = ScanKind::Checklist;
    scan.id   = params["id"];
  } else if (route == "count" && !params["t"].empty()) {
    scan.kind      = ScanKind::Count;
    scan.id        = params["lot"];
    scan.params["t"] = params["t"];
  }
  // code affiche par l'outil de debug du web (debug_codes.debug_url) : la verif ou il est scanne est une verif de test
  scan.debug = scan.kind != ScanKind::Unknown && params["debug"] == "1";
  return scan;
}

const char *scan_kind_name(ScanKind kind) {
  switch (kind) {
    case ScanKind::Item: return "Item";
    case ScanKind::Lot: return "Lot";
    case ScanKind::User: return "Badge";
    case ScanKind::SealedPack: return "Paquet";
    case ScanKind::LotSeal: return "Scellé";
    case ScanKind::LotSealOpen: return "Ouverture de scellé";
    case ScanKind::Checklist: return "Liste de matériel";
    case ScanKind::Count: return "Étiquette de comptage";
    case ScanKind::PosteAction: return "Code d'action du poste";
    case ScanKind::Unknown: break;
  }
  return "Inconnu";
}

std::string describe_scan(const ParsedScan &scan) {
  switch (scan.kind) {
    case ScanKind::Item: return (scan.task ? "Tâches de l'item " : "Item ") + scan.id;
    case ScanKind::Lot: return "Lot " + scan.id + (scan.key.empty() ? "" : " · étiquette clé");
    case ScanKind::User: return "Badge " + scan.id;
    case ScanKind::SealedPack: return "Paquet " + scan.id;
    case ScanKind::LotSeal: return "Scellé du lot " + scan.id;
    case ScanKind::LotSealOpen: return "Ouverture du scellé du lot " + scan.id;
    case ScanKind::Checklist: return "Liste de matériel " + scan.id;
    case ScanKind::Count: {
      const auto types = scan.params.find("t");
      return (scan.id.empty() ? "Compte du stock : " : "Comptage du lot " + scan.id + " : ")
             + (types != scan.params.end() ? types->second : std::string());
    }
    case ScanKind::PosteAction: {
      if (scan.id == "rouleau") {
        const auto name = scan.params.find("t");
        return "Rouleau en place : « " + (name != scan.params.end() ? name->second : std::string("?")) + " »";
      }
      return "Code d'action du poste : " + scan.id;
    }
    case ScanKind::Unknown: break;
  }
  if (!scan.foreign.empty())
    return "Étiquette d'une autre antenne (" + scan.foreign + ")";
  const std::string &code   = scan.raw;
  const std::size_t  scheme = code.find("://");
  if (scheme == std::string::npos) {
    // texte libre : tronque, comme le front web
    if (code.size() <= 24)
      return code;
    std::size_t cut = 24;
    while (cut > 0 && (static_cast< unsigned char >(code[cut]) & 0xC0) == 0x80) // pas au milieu d'un caractere UTF-8
      --cut;
    return code.substr(0, cut) + "…";
  }
  // URL non reconnue : seulement l'hote (la requete peut porter une cle)
  const std::size_t host_start = scheme + 3;
  const std::size_t host_end   = code.find_first_of("/?#", host_start);
  std::string       path       = host_end == std::string::npos ? "" : code.substr(host_end, code.find_first_of("?#", host_end) - host_end);
  while (!path.empty() && path.back() == '/')
    path.pop_back();
  if (path.substr(path.find_last_of('/') + 1) == "scanner")
    return "QR de session douchette";
  std::string host = code.substr(host_start, host_end == std::string::npos ? std::string::npos : host_end - host_start);
  const std::size_t at = host.rfind('@'); // identifiants eventuels avant l'hote
  if (at != std::string::npos)
    host = host.substr(at + 1);
  return "Lien " + host;
}

bool is_expired(const ParsedScan &scan, const Date &today) {
  return scan.kind == ScanKind::Item && scan.peremption && *scan.peremption < today;
}

} // namespace qrprotec
