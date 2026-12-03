/* ##################################646f75627420796f7572206f776e206578697374656e6365###################################

               """          pile_link.hpp
        -\-    _|__
         |\___/  . \        Created on 03 Dec. 2026 at 16:40
         \     /(((/        by hmelica
          \___/)))/         hmelica@student.42.fr

##################################################################################################################### */

#pragma once

// Lien d'une fenetre du poste avec la pile de scans, en trois niveaux (Reglages › Session et affichage) :
// 1. reperes : ce qui touche la pile est marque « ● » (avec son nombre) dans toutes les fenetres ouvertes ;
// 2. filtre : pastille « ● Pile (N) » dans la barre de filtres d'une liste, qui ne garde que ce qui touche la pile. Elle
//    se coche toute seule dans la fenetre de travail (la derniere cliquee) au premier scan, sauf si le reglage est
//    decoche ou si on l'a decochee dans cette fenetre (jusqu'a ce que la pile soit videe) ;
// 3. saut : le dernier item ou paquet scanne est choisi dans la fenetre de travail, sauf pendant une saisie.
// Rien pendant une vérif (la pile y est le contenu de la vérif), sauf les reperes.

#include <string>

namespace qrprotec {

class App;
class AppWindow;

class PileLink {
  public:
    // Au debut du draw de la fenetre. Vrai si la liste filtree est a refaire (filtre coche ou decoche, pile changee
    // pendant que le filtre est coche).
    bool sync(App &app, const AppWindow &window);
    bool filtering() const { return on_; }
    // Pastille du filtre (rien si la pile est vide ou si le niveau ne va pas jusqu'au filtre) : count = ce que la
    // fenetre garderait, what = « les items », « les types »... Vrai si le filtre change.
    bool chip(App &app, int count, const char *what, bool same_line = true);
    // Dernier scan a choisir dans cette fenetre (niveau 3) : vrai une seule fois par scan
    bool take_jump();
    bool jump_pending() const { return jump_; }
    void set_filter(bool on); // a la main (ex : bouton d'une autre fenetre)
    void reset();             // reset_view de la fenetre (inactivite, deconnexion)

  private:
    bool        on_        = false;
    bool        dismissed_ = false; // decoche a la main : plus coche tout seul jusqu'a ce que la pile soit videe
    bool        jump_      = false;
    int         event_     = -1;
    std::string key_;
};

// Repere « ● » (ou « ● 3 ») bleu devant le texte d'une ligne qui touche la pile, suivi de SameLine. Rien si count est
// nul ou si les reperes sont desactives. tooltip : texte de l'infobulle (nullptr : « Dans la pile de scans »).
void pile_mark(const App &app, int count, const char *tooltip = nullptr);
// Vrai si les reperes sont affiches (pile non vide, niveau 1 ou plus)
bool pile_marks(const App &app);

} // namespace qrprotec
