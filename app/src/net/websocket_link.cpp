/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          websocket_link.cpp
        -\-    _|__
         |\___/  . \        Created on 30 Sep. 2026 at 14:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "websocket_link.hpp"
#include "../printer/logging.hpp"

#include <cctype>
#include <chrono>

namespace qrprotec {

namespace {

std::string url_component(const std::string &value) {
  static const char hex[] = "0123456789ABCDEF";
  std::string       output;
  for (const unsigned char character : value) {
    if (std::isalnum(character) || character == '-' || character == '_' || character == '.' || character == '~') {
      output += static_cast< char >(character);
    } else {
      output += '%';
      output += hex[character >> 4];
      output += hex[character & 15];
    }
  }
  return output;
}

} // namespace

std::string remote_scanner_path(const std::string &session_id) {
  return "/ws/scanner/front?s=" + url_component(session_id);
}

WebSocketLink::~WebSocketLink() {
  stop();
}

void WebSocketLink::start(const ApiEndpoint &endpoint, const std::string &path, const std::string &context) {
  stop();
  state_          = std::make_shared< State >(); // l'ancien thread, s'il tourne encore, garde le sien
  state_->running = true;
  thread_.start([state = state_, endpoint, path, context]() { run(state, endpoint, path, context); });
}

void WebSocketLink::stop() {
  state_->stop = true;
  state_->wake.notify_all();
  // un thread qui ne repond pas dans ce delai est bloque sur le reseau : il finira seul
  thread_.finish(std::chrono::milliseconds(200));
  state_->running   = false;
  state_->connected = false;
}

void WebSocketLink::send(const std::string &text) {
  {
    std::lock_guard< std::mutex > lock(state_->mutex);
    state_->outbox.push_back(text);
  }
  state_->wake.notify_all();
}

std::vector< std::string > WebSocketLink::take_messages() {
  std::lock_guard< std::mutex > lock(state_->mutex);
  std::vector< std::string >    messages(state_->inbox.begin(), state_->inbox.end());
  state_->inbox.clear();
  return messages;
}

std::string WebSocketLink::last_error() const {
  std::lock_guard< std::mutex > lock(state_->mutex);
  return state_->error;
}

void WebSocketLink::run(const std::shared_ptr< State > &state, ApiEndpoint endpoint, std::string path,
                        std::string context) {
  using clock = std::chrono::steady_clock;
  State      &link = *state;
  HttpUrl     url;
  std::string error;
  if (!endpoint.parse(url, error)) {
    std::lock_guard< std::mutex > lock(link.mutex);
    link.error   = error;
    link.running = false;
    return;
  }
  const HttpHeaders headers  = endpoint.headers();
  int               delay_ms = 1000;
  while (!link.stop) {
    WebSocketClient socket;
    int             status = 0;
    if (!socket.connect(url, path, headers, 5000, error, status)) {
      if (link.stop) // arret demande pendant la tentative : rien a signaler
        break;
      {
        std::lock_guard< std::mutex > lock(link.mutex);
        link.error = error;
      }
      error_log(error, context);
      if (status == 404) { // session fermee (expiree) cote serveur, ou ancien serveur : inutile d'insister
        link.session_gone = true;
        break;
      }
      std::unique_lock< std::mutex > lock(link.mutex);
      link.wake.wait_for(lock, std::chrono::milliseconds(delay_ms), [&link] { return link.stop.load(); });
      delay_ms = std::min(delay_ms * 2, 10000);
      continue;
    }
    link.connected = true;
    delay_ms       = 1000;
    {
      std::lock_guard< std::mutex > lock(link.mutex);
      link.error.clear();
    }
    auto last_ping = clock::now();
    while (!link.stop && socket.is_open()) {
      std::deque< std::string > pending;
      {
        std::lock_guard< std::mutex > lock(link.mutex);
        pending.swap(link.outbox);
      }
      for (const std::string &text : pending)
        socket.send_text(text);
      if (clock::now() - last_ping > std::chrono::seconds(15)) {
        // ping applicatif (le serveur ferme un client muet) et ping du protocole, dont le pong prouve que le
        // serveur repond encore
        socket.send_text("{\"type\":\"ping\"}");
        socket.send_ping();
        last_ping = clock::now();
      }
      std::string message;
      const int   result = socket.receive(message, 100);
      if (result == 1) {
        std::lock_guard< std::mutex > lock(link.mutex);
        link.inbox.push_back(std::move(message));
      }
      // rien recu depuis 45 s malgre les pings : connexion morte sans fermeture (veille, reseau coupe, proxy).
      // Sans ce delai, le lien se croirait connecte indefiniment et n'apporterait plus rien.
      if (clock::now() - socket.last_frame() > std::chrono::seconds(45)) {
        socket.close();
        break;
      }
    }
    link.connected = false;
    if (link.stop) {
      socket.close();
      break;
    }
    std::lock_guard< std::mutex > lock(link.mutex);
    link.error = "Connexion au serveur perdue";
    error_log(link.error, context);
  }
  link.connected = false;
  link.running   = false;
}

} // namespace qrprotec
