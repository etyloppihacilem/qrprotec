# Recettes de maintenance

Comment faire les modifications courantes sans rien oublier. Chaque recette liste **tous** les
endroits à toucher : c'est l'oubli d'un des fronts ou de la documentation qui coûte cher.

## Environnement de développement

```sh
git clone --recurse-submodules https://github.com/etyloppihacilem/qrprotec
cd qrprotec

# Back
poetry install --no-root          # ou : python3 -m venv .venv && pip install django djangorestframework cryptography
cd database
export QRPROTEC_DEBUG=1           # développement : sans lui, le back exige QRPROTEC_SECRET_KEY et refuse de démarrer
python manage.py migrate
python manage.py createadmin M001 Nom Prénom --pin 1234
python manage.py serve            # API publique :8000, API locale :8001
python manage.py test inventory

# Front poste (autre terminal)
cd app
cmake -S . -B build && cmake --build build -j && (cd build && ctest)
./build/QRProtecApp --verbose     # se connecte à http://127.0.0.1:8001 par défaut
```

Depuis la racine du dépôt, `make app` (ou `make app-test`, avec `ctest`) fait la même chose ;
`make app BUILD_DIR=~/tmp` construit dans `~/tmp/qrprotec-build/app` (ramfs, tmpfs).

Sans douchette : la fenêtre Pile de scans permet de saisir un code à la main ; on peut aussi taper un
code très vite (mode HID). Sans imprimante : l'aperçu montre l'étiquette et « Exporter PNG » dans
l'éditeur produit l'image. Avec un téléphone : `serve --https` (voir [front-web.md](front-web.md)).

Le DEBUG est coupé par défaut : sans `QRPROTEC_DEBUG=1`, le back exige une vraie `QRPROTEC_SECRET_KEY` et
refuse aussi la clé de développement du dépôt (le paquet génère la sienne dans `/etc/qrprotec/secret_key`).
`manage.py test` reste possible sans rien régler.

## Ajouter un champ à un modèle

1. `inventory/models.py` : le champ, avec une valeur par défaut (les bases existantes doivent migrer
   seules au démarrage de la borne).
2. `python manage.py makemigrations inventory` ; relire la migration, la commiter.
3. `inventory/serializers.py` : l'exposer dans le `dict` concerné. Attention aux données sensibles :
   `lot_dict(local=False)` est ce que voit un téléphone.
4. `inventory/views/` (`public.py` ou `local.py`) : l'accepter en écriture si besoin (valider le format, message d'erreur en
   français).
5. Fronts : `app/src/ui/windows/…` (lecture tolérante `json["champ"].str()`), `web/app/*.js`.
6. Si c'est une valeur d'étiquette : voir « Ajouter un placeholder ».
7. Test dans `inventory/tests/` (le fichier `test_*.py` du sujet, aides dans `base.py`), puis README racine si c'est visible de l'utilisateur.

## Ajouter une route d'API

1. La vue dans `views/public.py` (téléphone et poste) ou `views/local.py` (poste seul) avec `@api_view([...])` et `@handle_errors`. Lever `ApiError(message, code)`
   pour une erreur.
2. La déclarer dans `inventory/urls.py` :
   - `local_patterns` si c'est de la gestion (poste uniquement) ;
   - `desk_patterns` si c'est de la gestion que le web « bureau » doit aussi faire : garde `desk_user`, voir
     [web-bureau.md](web-bureau.md) ;
   - `public_patterns` si un téléphone en a besoin. Alors : **toute écriture exige une clé**
     (`require_lot_key`, `verif_targets`) ou un badge (`badge_user`), et rien de secret ne doit être
     renvoyé.
   - Une route locale qui partage un préfixe avec une route publique doit être déclarée **avant**
     dans la liste combinée (`local_patterns + public_patterns`).
3. Ajouter un test qui vérifie qu'une route locale répond 404 sur l'API publique
   (`PublicApiTests.test_management_routes_are_local_only` donne le modèle).
4. Mettre à jour la liste des routes du README racine.

## Modifier une règle de vérif ou de répartition

1. `services.py` (`perform_verif`, `assign_items`, `_complete_lots`, `requirements_status`).
2. **Les deux aperçus** : `plan_verif` dans `app/src/core/verif_plan.cpp` et `App::partial_verif_lots`
   dans `app/src/app/app_verifs.cpp`, `planVerif` / `partialLots` dans `database/inventory/web/app/verif-plan.js` et
   `actions.js`.
3. Un scénario dans `tests/verif-scenarios/` (voir son LISEZMOI) : joué par les trois, il montre tout
   de suite un aperçu qui diverge du serveur.
4. Si l'état d'un lot change : `serializers.lot_state` / `aggregate_tree` (les fronts affichent
   `state` et `effective` tels quels).
5. Tests (`VerifTests`, `SubLotTests`…), puis [regles-de-gestion.md](regles-de-gestion.md) et le
   guide utilisateur.

## Ajouter un placeholder d'étiquette

1. `app/src/core/placeholders.cpp` : l'ajouter à la catégorie (nom, description, valeur d'exemple) —
   il apparaît dans l'onglet Placeholders de l'éditeur et dans l'aperçu.
2. `app/src/app/labels.cpp` : le remplir depuis le JSON de l'API (`item_parameters`,
   `lot_parameters`…).
3. Si la valeur vient du serveur : l'exposer dans `serializers.py` (et sur l'API locale seulement si
   elle est sensible, comme `lot_key`).

## Ajouter une fenêtre au poste

1. `app/src/ui/windows/ma_fenetre.cpp` : une classe dérivée d'`AppWindow` (`draw`, éventuellement
   `on_open`), et `make_ma_fenetre_window()`.
2. La déclarer dans `windows.hpp`, l'ajouter dans `CMakeLists.txt` et dans le constructeur d'`App`
   (`windows.push_back(...)`).
3. `privileged=true` pour une fenêtre de gestion, `admin_only=true` en plus si elle est réservée aux admins ; ajouter son id
   au menu de son domaine (`draw_gestion_menus` dans `app/app.cpp`), à `assign_shortcuts` si elle mérite une touche F,
   et ses mots de recherche à « Aller à… » (`kWords` dans `app/hub.cpp`).
4. Disposition par défaut : dans `AppSettings::defaults()` (`settings.cpp`).
5. Requêtes : toujours `app.api.get/post(..., callback)`, jamais de réseau bloquant dans `draw`.

## Ajouter un réglage au poste

`app/src/app/settings.hpp` (champ et valeur par défaut), `settings.cpp` (`load`/`save`, format
`clé=valeur`), `ui/windows/settings_window.cpp` (champ), puis l'utiliser via `app.settings`. Un
fichier `app.conf` ancien sans la clé doit continuer à fonctionner (valeur par défaut).

## Ajouter une option du back

`qrprotecDB/settings.py` (dans `QRPROTEC`, lue depuis `QRPROTEC_*`), `packaging/files/qrprotec.conf`
(commentée, avec explication), tableau des variables du README racine. Lire avec
`models.qrprotec_setting('NOM')`.

## Ajouter un fichier au front web

Le placer dans `database/inventory/web/` **et** l'ajouter à `web_views.ASSETS` (liste blanche), sinon
il répond 404. Pas de CDN : fournir la bibliothèque dans `web/vendor/` avec sa licence.

## Changer de modèle d'imprimante

Les imprimantes TSPL (TSC, IDPRT, Munbyn…) et ZPL (Zebra) se choisissent déjà dans Réglages, la
Niimbot B1 reste en secours. Pour un autre langage : implémenter `Printer` (`app/src/printer/printer.hpp`),
ajouter une valeur à `PrinterKind` (identifiant du fichier de réglages dans `printer_kind_id`) et la
brancher dans `AnyPrinter::select`, utilisé par `PrintQueue` et l'éditeur. Le rendu (`render/raster.cpp`) produit une image 1 bit au pas de 8 px/mm (203 dpi) ;
adapter `pixels_per_mm` des modèles si l'imprimante a une autre résolution.

## Mettre à jour les dépendances

- Python : `poetry update` à la racine, lancer les tests, commiter `poetry.lock`. Le spec n'est pas
  à retoucher : ses `Provides: bundled(...)` sont générés depuis les paquets embarqués.
- ImGui : `cd app/imgui && git checkout <tag>` puis commiter le sous-module ; mettre à jour
  `Provides: bundled(imgui)` dans le spec.
- SDK Inateck : sous-module `app/scanner_lib`.

## Publier une version

```sh
git tag v1.3.0 && git push origin v1.3.0
```

La CI construit, teste, publie la release et le dépôt dnf ; les bornes la reçoivent au prochain
`dnf upgrade`. Voir [packaging.md](packaging.md#publication-ci).

## Diagnostiquer sur une borne

```sh
journalctl -u qrprotec -f            # back (requêtes, migrations, erreurs 500 avec leur pile)
journalctl -u qrprotec-kiosk -b      # Cage et front ; ajouter QRPROTEC_FRONT_ARGS=--verbose dans kiosk.conf
journalctl -t qrprotec-front -p err -b   # erreurs affichées par le front (API, douchette, imprimante…), via syslog
journalctl -t qrprotec-front -b          # idem, avec les échanges de la lecture de la mémoire de la douchette
journalctl -u caddy -f               # certificats, proxy
sudo qrprotec-manage shell           # shell Django sur la base de production (prudence)
sudo qrprotec-manage dbshell         # SQL brut (sqlite3 doit être installé)
```

Une console est disponible sur la borne avec `Ctrl+Alt+F2`.

## Purge de l'historique

`manage.py purge_history` (lancée chaque lundi par `qrprotec-alerts`) supprime ce qui a plus de
`QRPROTEC_HISTORY_YEARS` ans (5 par défaut, la durée de vie d'un matériel périmé) : vérifs, mouvements
d'items, journal des opérations, signalements résolus, départs en poste clos, items sortis
de la circulation (disparus, remplacés, supprimés) que plus rien ne référence, et paquets fermés vides. Puis un
`VACUUM` rend la place au disque. Elle garde toujours la dernière vérif de chaque lot, le dernier mouvement de
chaque item restant, l'ouverture du scellé actuel, et les `ItemsPacks` (leur compteur évite de redonner un iid
déjà imprimé). `--dry-run` compte sans supprimer ; `QRPROTEC_HISTORY_YEARS=0` désactive la purge.
