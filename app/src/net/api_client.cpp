/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          api_client.cpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 15:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "api_client.hpp"

#include "../printer/logging.hpp"
#include "http.hpp"

#include <cctype>
#include <cstdio>

namespace qrprotec {

std::string url_encode(const std::string &value) {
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

ApiClient::ApiClient() {
  thread_.start([state = state_]() { run(*state); });
}

ApiClient::~ApiClient() {
  {
    std::lock_guard< std::mutex > lock(state_->mutex);
    state_->stopping = true;
    state_->jobs.clear(); // jamais envoyees : leurs callbacks sont detruits ici, sur le thread de l'interface
  }
  state_->condition.notify_all();
  // une requete en cours a 2 s pour finir (ecriture envoyee juste avant de fermer) ; au-dela, le reseau ne repond
  // pas et la fermeture n'attend plus
  thread_.finish(std::chrono::seconds(2));
}

void ApiClient::configure(const ApiEndpoint &endpoint) {
  std::lock_guard< std::mutex > lock(state_->mutex);
  state_->endpoint = endpoint;
}

void ApiClient::set_session(const std::string &token) {
  std::lock_guard< std::mutex > lock(state_->mutex);
  state_->session = token;
}

void ApiClient::enqueue(const std::string &method, const std::string &path, const Json *body, Callback callback) {
  {
    std::lock_guard< std::mutex > lock(state_->mutex);
    state_->jobs.push_back({ method, path, body ? body->dump() : std::string(), std::move(callback) });
  }
  state_->condition.notify_one();
}

void ApiClient::get(const std::string &path, Callback callback) {
  enqueue("GET", path, nullptr, std::move(callback));
}

void ApiClient::post(const std::string &path, const Json &body, Callback callback) {
  enqueue("POST", path, &body, std::move(callback));
}

void ApiClient::patch(const std::string &path, const Json &body, Callback callback) {
  enqueue("PATCH", path, &body, std::move(callback));
}

void ApiClient::remove(const std::string &path, Callback callback) {
  enqueue("DELETE", path, nullptr, std::move(callback));
}

void ApiClient::put(const std::string &path, const Json &body, Callback callback) {
  enqueue("PUT", path, &body, std::move(callback));
}

void ApiClient::poll() {
  std::deque< Done > done;
  {
    std::lock_guard< std::mutex > lock(state_->mutex);
    done.swap(state_->done);
  }
  for (Done &entry : done) {
    if (entry.write && entry.result.ok)
      ++writes_;
    if (entry.result.status == 403 && entry.result.data["login_required"].boolean() && on_login_required)
      on_login_required();
    if (entry.callback)
      entry.callback(entry.result);
  }
}

bool ApiClient::online() const {
  std::lock_guard< std::mutex > lock(state_->mutex);
  return state_->online;
}

bool ApiClient::busy() const {
  std::lock_guard< std::mutex > lock(state_->mutex);
  return state_->working || !state_->jobs.empty();
}

std::string ApiClient::last_error() const {
  std::lock_guard< std::mutex > lock(state_->mutex);
  return state_->last_error;
}

void ApiClient::run(State &state) {
  for (;;) {
    Job         job;
    ApiEndpoint endpoint;
    {
      std::unique_lock< std::mutex > lock(state.mutex);
      state.condition.wait(lock, [&state] { return state.stopping || !state.jobs.empty(); });
      if (state.stopping)
        return;
      job = std::move(state.jobs.front());
      state.jobs.pop_front();
      endpoint         = state.endpoint;
      endpoint.session = state.session;
      state.working    = true;
    }
    ApiResult   result;
    HttpUrl     url;
    std::string error;
    if (!endpoint.parse(url, error)) {
      result.error = error;
    } else {
      const HttpHeaders headers = endpoint.headers();
      debug_log("API " + job.method + " " + job.path + " " + job.body);
      const HttpResponse response = http_request(url, job.method, job.path, job.body, headers, 8000);
      result.status               = response.status;
      if (response.status == 0) {
        result.error = response.error;
      } else {
        std::string parse_error;
        result.data = response.body.empty() ? Json() : Json::parse(response.body, &parse_error);
        result.ok   = response.status >= 200 && response.status < 300;
        if (!result.ok) {
          if (result.data["error"].is_string())
            result.error = result.data["error"].str();
          else if (result.data["detail"].is_string())
            result.error = result.data["detail"].str();
          else
            result.error = "Erreur HTTP " + std::to_string(response.status);
        } else if (!parse_error.empty()) {
          result.ok    = false;
          result.error = "Réponse illisible : " + parse_error;
        }
      }
    }
    if (!result.error.empty())
      error_log("API " + job.method + " " + job.path + " : " + result.error, result.status == 0 ? "serveur" : "");
    std::lock_guard< std::mutex > lock(state.mutex);
    state.working = false;
    if (state.stopping) // poste ferme pendant la requete : personne ne lira la reponse
      return;
    state.online = result.status != 0;
    if (result.status == 0)
      state.last_error = result.error;
    state.done.push_back({ std::move(result), std::move(job.callback), job.method != "GET" });
  }
}

} // namespace qrprotec
