/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          network_thread.hpp
        -\-    _|__
         |\___/  . \        Created on 07 Dec. 2026 at 15:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

#include <chrono>
#include <condition_variable>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>

namespace qrprotec {

// Thread qui parle au serveur, qu'on n'attend jamais plus d'un instant. Sans reseau, un appel peut rester bloque
// longtemps sans qu'on puisse l'interrompre (getaddrinfo quand le DNS ne repond plus, connect...) : attendre la fin du
// thread a la fermeture gelait le poste (KDE/GNOME proposaient alors de le tuer). finish() attend au plus `wait`, puis
// laisse le thread finir seul. Le corps du thread ne doit donc toucher qu'a un etat partage (shared_ptr) qu'il garde
// en vie, jamais a l'objet qui l'a lance.
class NetworkThread {
  public:
    NetworkThread() = default;
    ~NetworkThread();
    NetworkThread(const NetworkThread &)            = delete;
    NetworkThread &operator=(const NetworkThread &) = delete;

    void start(std::function< void() > body);
    // l'arret a deja ete demande au corps du thread (drapeau, condition) : attend au plus `wait` qu'il se termine,
    // sinon le detache. Le thread est ensuite oublie (joinable() faux).
    void finish(std::chrono::milliseconds wait);
    bool joinable() const { return thread_.joinable(); }

  private:
    struct Exit {
        std::mutex              mutex;
        std::condition_variable done;
        bool                    finished = false;
    };
    std::shared_ptr< Exit > exit_;
    std::thread             thread_;
};

// Threads reseau encore en cours (detaches par finish() et pas encore termines). En fin de programme, s'il en reste,
// main() sort par std::_Exit : les destructeurs des objets statiques (OpenSSL, journal...) ne doivent pas tourner
// sous un thread qui s'en sert peut-etre encore.
int network_threads_running();

} // namespace qrprotec
