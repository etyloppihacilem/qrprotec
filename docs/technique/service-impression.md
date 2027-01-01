# Service d'impression : imprimer sans le poste

But : utiliser QRProtec seulement depuis le web. Aujourd'hui toutes les étiquettes demandées au web et au bureau
sortent par le poste principal, qui doit rester allumé. Un service sans écran, `qrprotec-printd`, le remplace pour
imprimer. Choix d'Hippolyte (2027-01-01) : il tourne sur une petite machine Linux près de l'imprimante (x86_64 ou
ARM), **ou sur la machine du serveur**, l'imprimante (Zebra, USB seulement) étant alors branchée au serveur.

Note de conception complète (faisabilité, ce qui quitte le poste, découpage) : Claude Doc « Imprimer sans le poste :
service d'impression ».

## Découpage

1. **Serveur : imprimantes gardées par le serveur** (cette étape, `database/inventory/printers.py`).
2. Moteur d'impression commun au poste et au service : le déroulé de `app/src/app/label_prints.cpp` sorti de
   l'interface ImGui.
3. Service `qrprotec-printd` (C++, sans écran, systemd), `qrprotec-setup --print-service`, sous-paquet RPM x86_64 et
   aarch64.
4. Bureau : Impression › Imprimante (état en direct, changer de rouleau, maintenance, réglages), QR du rouleau
   scanné au téléphone.
5. Ordinateurs connectés au bureau, premier admin par `qrprotec-manage`.

## Imprimantes gardées par le serveur (étape 1)

`models.Printer` : une par machine qui pilote une imprimante. `front` = nom de la clé de front de la machine, vide
pour l'API locale (service sur la machine du serveur). Le serveur garde ce que le poste gardait dans son `app.conf` :

- `kind` (b1, tspl, zpl) et `settings` (`printers.SETTINGS` : adresse, noirceur, ruban, interstice, décalages,
  arrêt, vitesse, port série et densité de la B1), mêmes bornes que `AppSettings::load` ;
- le rouleau en place (`loaded_label_type`, son format `loaded_label`, qui et quand) ;
- `settings_version`, augmenté à chaque changement des deux.

La machine envoie aussi sa présence (`last_seen`, version) et son état (`state`, comme `PrintQueueStatus` du poste :
file, pause, rouleau attendu, état lu auprès de l'imprimante). Ces colonnes, écrites chaque minute, sont ignorées
par le cache des calculs (`datacache.IGNORED`) ; seul `paused_since` (début d'une pause) refait les tâches.

### Routes de la machine (local_patterns, la machine suffit)

| Route | Rôle |
|---|---|
| `POST printers/me/` `{headless, kind?, version?}` | Annonce au démarrage, au moins toutes les minutes et à chaque signal de `/ws/label-prints`. La première crée l'imprimante. Répond réglages, rouleau en place, opérations à faire ; une machine sans écran (`headless`) lance ici d'office les demandes en attente (`launched`). |
| `POST printers/me/state/` | État de la file et de l'imprimante, à chaque changement. |
| `POST printers/me/commands/<id>/done/` `{ok, reply?, error?}` | Résultat d'une opération de maintenance. |

La machine imprime ensuite comme le poste : `label-prints/pending/`, `label-prints/<id>/print/` (le serveur crée
les items, renouvelle clés et badges), `print-counts/`.

**Lancement d'office.** Sans écran, personne ne clique « Lancer l'impression » : toute demande en attente est lancée
quand une machine sans écran lit la file (`launch_requested_by` = `imprimante:<nom>`). On relit avec l'aperçu du
bureau avant d'envoyer ; une demande s'annule tant qu'elle n'est pas imprimée. `print_now` refuse une demande déjà
imprimée : un poste et un service qui la prennent en même temps ne l'impriment qu'une fois.

### Routes du bureau (desk_patterns, gestion et admins en passkey)

| Route | Rôle |
|---|---|
| `GET printers/` | Imprimantes (en ligne d'abord), état, 10 dernières opérations, modèles, réglages par défaut. |
| `GET/PATCH printers/<id>/` | Une imprimante ; `{name?, kind?, settings?}` (réglages partiels, vérifiés un par un). |
| `DELETE printers/<id>/` | Oublier une imprimante (admins). Elle revient si sa machine s'annonce encore. |
| `POST printers/<id>/roll/` `{label_type, label?}` | Rouleau mis en place. |
| `POST printers/<id>/commands/` `{action}` | Maintenance : calibrate, feed, config, factory, diagnostic, calibration, status, read_config, resume, cancel. Faite au prochain passage de la machine ; abandonnée après 30 min. |

Chaque changement est signalé en direct par `/ws/label-prints` (`print_live.hub.changed`) : la machine s'annonce
à nouveau et reçoit ce qui a changé. Réglages et rouleau sont notés au Journal (`OperationKind.PRINTER`).

**Tâche de la TECH.** Une imprimante arrêtée depuis plus de 5 minutes (mauvais rouleau, plus d'étiquettes, tête
ouverte) donne la tâche « Remettre en route l'imprimante « X » », avec la raison.
