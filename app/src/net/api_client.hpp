/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          api_client.hpp
        -\-    _|__
         |\___/  . \        Created on 29 Sep. 2026 at 15:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

#include "../core/json.hpp"
#include "http.hpp"
#include "network_thread.hpp"

#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>

namespace qrprotec {

struct ApiResult {
    bool        ok     = false;
    int         status = 0; // 0 = serveur injoignable
    Json        data;
    std::string error; // message lisible (reseau ou champ "error"/"detail" de l'API)
};

// Client asynchrone de l'API locale (ou du back distant, en HTTPS avec une cle de front) : les requetes sont executees dans un thread dedie et les
// callbacks sont appeles depuis le thread de l'interface lors de poll().
// A la destruction (fermeture du poste), la requete en cours a un court delai pour finir ; sans reseau, le thread est
// laisse a son appel bloque (DNS...) au lieu de geler la fermeture, et sa reponse est ignoree.
class ApiClient {
  public:
    using Callback = std::function< void(const ApiResult &) >;

    ApiClient();
    ~ApiClient();
    ApiClient(const ApiClient &)            = delete;
    ApiClient &operator=(const ApiClient &) = delete;

    void configure(const ApiEndpoint &endpoint);
    // Jeton de session de l'utilisateur connecte (badge + PIN), envoye avec chaque requete : le serveur
    // en deduit l'utilisateur et son role pour les routes de gestion. Vide a la deconnexion.
    void set_session(const std::string &token);
    // Appele (thread UI) quand le serveur ne reconnait plus la session : badge renouvele, PIN bloque, 12h...
    std::function< void() > on_login_required;

    void get(const std::string &path, Callback callback);
    void post(const std::string &path, const Json &body, Callback callback);
    void patch(const std::string &path, const Json &body, Callback callback);
    void put(const std::string &path, const Json &body, Callback callback);
    void remove(const std::string &path, Callback callback); // DELETE

    // A appeler a chaque frame depuis le thread UI.
    void poll();

    bool        online() const;
    bool        busy() const;
    std::string last_error() const;
    // Nombre d'ecritures (POST/PATCH/PUT/DELETE) reussies depuis le lancement : une vue calculee
    // ailleurs (couverture d'un referentiel...) se recharge quand il change.
    unsigned long writes() const { return writes_; }

  private:
    struct Job {
        std::string method;
        std::string path;
        std::string body;
        Callback    callback;
    };
    struct Done {
        ApiResult result;
        Callback  callback;
        bool      write = false;
    };

    // tout ce que le thread touche : il en garde une copie, l'objet peut disparaitre avant lui
    struct State {
        mutable std::mutex      mutex;
        std::condition_variable condition;
        std::deque< Job >       jobs;
        std::deque< Done >      done;
        ApiEndpoint             endpoint;
        std::string             session;
        bool                    online  = false;
        bool                    working = false;
        std::string             last_error;
        bool                    stopping = false;
    };

    void        enqueue(const std::string &method, const std::string &path, const Json *body, Callback callback);
    static void run(State &state);

    std::shared_ptr< State > state_ = std::make_shared< State >();
    NetworkThread            thread_;
    unsigned long            writes_ = 0; // thread UI seulement
};

std::string url_encode(const std::string &value);

} // namespace qrprotec
