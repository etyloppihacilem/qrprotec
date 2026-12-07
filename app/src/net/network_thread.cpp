/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          network_thread.cpp
        -\-    _|__
         |\___/  . \        Created on 07 Dec. 2026 at 15:00
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#include "network_thread.hpp"

#include <atomic>
#include <utility>

#ifndef _WIN32
#include <csignal>
#include <pthread.h>
#endif

namespace qrprotec {

namespace {

std::atomic< int > running_threads{ 0 };

} // namespace

int network_threads_running() {
  return running_threads.load();
}

NetworkThread::~NetworkThread() {
  finish(std::chrono::milliseconds(0));
}

void NetworkThread::start(std::function< void() > body) {
  finish(std::chrono::milliseconds(0));
  exit_ = std::make_shared< Exit >();
  ++running_threads;
  thread_ = std::thread([exit = exit_, body = std::move(body)]() {
#ifndef _WIN32
    // ecriture TLS (SSL_write) sur une connexion que le serveur a coupee : SIGPIPE, qui tue le poste par defaut. Bloque
    // dans ce thread seulement, l'ecriture echoue (EPIPE) et la connexion est refaite ; le reste du programme et les
    // commandes qu'il lance gardent le comportement normal.
    sigset_t pipe_signal;
    sigemptyset(&pipe_signal);
    sigaddset(&pipe_signal, SIGPIPE);
    pthread_sigmask(SIG_BLOCK, &pipe_signal, nullptr);
#endif
    body();
    {
      std::lock_guard< std::mutex > lock(exit->mutex);
      exit->finished = true;
    }
    exit->done.notify_all();
    --running_threads;
  });
}

void NetworkThread::finish(std::chrono::milliseconds wait) {
  if (!thread_.joinable())
    return;
  bool finished;
  {
    std::unique_lock< std::mutex > lock(exit_->mutex);
    finished = exit_->done.wait_for(lock, wait, [this] { return exit_->finished; });
  }
  if (finished)
    thread_.join(); // deja sorti du corps : join immediat
  else
    thread_.detach();
  exit_.reset();
}

} // namespace qrprotec
