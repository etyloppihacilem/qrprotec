# Éditeur d'étiquettes au bureau : note de conception

Prompt 15 de `total_web` (« plus tard, seulement si voulu »). Cette note vient **avant le code** : elle dit comment
faire l'éditeur d'étiquettes du poste (`app/src/ui/editor.cpp`, 2 500 lignes) dans la page `/bureau`, ce qu'il faut
décider, et en quelles étapes. Rien n'est codé tant qu'Hippolyte n'a pas validé.

## Ce qui rend la chose difficile

1. **Le rendu est en C++.** Une étiquette est un modèle `.qr` (JSON) rendu en image 1 bit par `render_template`
   (`app/src/render/raster.cpp`) : FreeType pour les textes (DejaVu Sans, gras, Mono), police pixel maison
   (`pixel_font.cpp`), QR par `qrcodegen`, Code 128 maison (`core/code128.cpp`), images par `stb_image` avec seuil ou
   tramage, placeholders conditionnels `{[préfixe]{nom}[suffixe]}` (`core/placeholders.cpp`), types d'étiquettes,
   marges par côté et quarts de tour (`render/label_types.cpp`). L'aperçu doit être **au pixel près** celui de
   l'impression : c'est exactement le bug corrigé par la PR #345 (QR de l'aperçu d'une autre version que le QR
   imprimé). Deux rendus, un en C++ et un en JavaScript, divergeraient à chaque évolution.
2. **Les modèles sont des fichiers du poste**, pas des données du serveur. Chaque poste lit son dossier de modèles
   (`templates_dir`, par défaut `app/templates/` ou `/usr/share/qrprotec/templates/` du RPM, réglable dans
   Administration > Réglages), et le modèle utilisé pour chaque usage est un réglage local du poste
   (`label_templates` d'`app.conf`). Le serveur n'en connaît aucun. Les impressions du bureau (PR #448) marchent
   parce que c'est le **poste principal** qui rend, avec ses propres modèles.

## Choix proposés

### 1. Rendu : le C++ du poste compilé en WebAssembly

On compile **le moteur de rendu seulement** (pas ImGui) avec Emscripten : `core/` (modèle, lecture/écriture des
`.qr`, placeholders, codes, Code 128, JSON) et `render/` (raster, police pixel, images, types d'étiquettes).
L'interface de l'éditeur est écrite en HTML/JS dans `web/bureau/editor*.js`, au dessin du bureau (PR #458).

Pourquoi pas les autres voies :

| Voie | Pour | Contre |
| --- | --- | --- |
| **Moteur C++ en WASM + interface web** (proposé) | aperçu identique à l'impression ; une seule source pour le rendu, les règles de validation et la lecture/écriture des `.qr` ; interface au dessin du bureau (clavier français, Ctrl+Z du navigateur évité, lecteurs d'écran, zoom) | l'interface (calques, propriétés, poignées) est à réécrire en JS |
| ImGui entier en WASM (canvas WebGL) | presque rien à réécrire | fenêtre ImGui dans une page web : ni le dessin du bureau, ni la sélection de texte, ni le copier-coller du navigateur ; 3 à 4 Mo de plus ; clavier et IME fragiles |
| Rendu réécrit en JavaScript | pas d'Emscripten | deux rendus à garder identiques (FreeType, crénage, police pixel, version des QR) : refusé, c'est la cause du bug de la PR #345 |
| Aperçu rendu par le poste à la demande | aucun rendu au web | un aller-retour réseau par glissement de souris ; rien sans le poste allumé |

Ce que le module WASM expose (`app/wasm/label_render.cpp`, embind), sans rien changer au code du poste :

- `parse(texte .qr)` → modèle normalisé (JSON), avec les erreurs de lecture ;
- `serialize(modèle)` → texte `.qr` **exactement comme l'écrit le poste** (`serialize_template`) : le bureau ne
  fabrique jamais lui-même le fichier enregistré ;
- `render(modèle, valeurs)` → largeur, hauteur, pixels (aperçu et vignettes, export PNG fait par le navigateur
  depuis un `<canvas>`, libpng inutile) ;
- `validate(modèle)` → les mêmes avertissements que « Modèle valide » du poste ;
- `categories()`, `placeholders(usage)`, `exampleParameters(usage, urlPublique)` (`apply_live_examples`, codes de
  la forme des vrais avec le code d'antenne) ;
- `labelTypes(modèles)`, `designSize(type)`, `designMargins(type)` ; `qrModulePixels`, `barcodeModulePixels`
  (indications « 3 pixels par module » des propriétés).

Fichiers : polices DejaVu (`app/third_party/fonts`, 1,8 Mo) et images du dossier de modèles posées dans le système
de fichiers en mémoire d'Emscripten (`/fonts`, `/templates/images`) : `fonts.cpp` et `image_loader.cpp` lisent des
chemins, ils marchent tels quels. Les polices ne sont **pas** réduites (une police réduite changerait le rendu de
caractères rares). Le module (≈ 1 Mo de WASM avec FreeType, plus les polices) n'est chargé qu'à l'ouverture de
l'écran Étiquettes > Éditeur, jamais par le téléphone.

Construction : Emscripten (`emcmake cmake -S app/wasm`, ports `USE_FREETYPE` et `USE_LIBPNG` pour compiler
`raster.cpp` sans le modifier). Cible `make label-wasm` ; fichiers produits dans `web/bureau/wasm/` (ignorés par
git), construits par la CI du RPM avant `rpmbuild` (action emsdk) et pour le serveur de dev par `make label-wasm`.
Sans ces fichiers, l'écran Éditeur dit qu'il n'est pas installé ; le reste du bureau ne change pas.

Sécurité : la page `/bureau` doit autoriser `'wasm-unsafe-eval'` dans `script-src` (`web_views._csp`, pour
`bureau.html` seulement ; l'appli du téléphone et les autres pages gardent leur CSP).

Garantie au pixel près : un test (Node, lancé par la CI du RPM et par `make app-test` si Emscripten est là) rend
chaque `.qr` fourni avec ses valeurs d'aperçu, en natif et en WASM, et compare les pixels. Il **relit** les `.qr`
par défaut et ne les modifie jamais (règle des tests pilotés par les modèles).

### 2. Où vivent les modèles : le poste principal reste maître

Proposé : les fichiers restent au poste principal ; le serveur en garde une **copie** et passe les modifications,
comme il passe déjà les impressions.

- **Copie des modèles** : le poste principal envoie au serveur, au démarrage, à chaque enregistrement dans son
  éditeur et à chaque relecture du dossier, l'état de son dossier de modèles : chaque `.qr` (texte, empreinte
  SHA-256), les images de `images/` (empreinte, contenu à la demande), le modèle choisi pour chaque usage, le type
  d'étiquette chargé, l'URL publique. Nouvelle route poste `label-templates/sync/` ; nouveau modèle
  `LabelTemplateFile` (nom, texte, empreinte, date, poste), **nouvelle migration**.
- **Lecture au bureau** : `GET label-templates/` (garde `desk_user`) donne la copie ; le bureau l'affiche avec la
  date (« Modèles du poste principal, lus il y a 3 min »).
- **Enregistrer au bureau** : `POST label-templates/changes/` avec le texte produit par `serialize`, le nom du
  fichier et l'empreinte de départ. Le serveur garde la modification en attente (`LabelTemplateChange`), le poste la
  reçoit par le WebSocket déjà ouvert pour les impressions (`print_live`, sinon au passage suivant, 20 s), l'écrit
  dans son dossier, refait la copie et répond. Si le fichier a changé au poste depuis (empreinte différente), le
  poste refuse et le bureau propose de recharger : on n'écrase jamais une modification du poste.
- **Ancienne version gardée** : avant d'écrire, le poste copie l'ancien fichier dans `templates/.historique/`
  (10 dernières versions par modèle) ; « Revenir à cette version » au bureau comme au poste.
- **Images** : une image ajoutée au bureau part avec la modification (PNG ou JPEG, 2 Mo au plus) et va dans
  `images/`.
- **Imprimer un test** : nouveau `LabelPrint.kind` `template` (8 caractères, la limite du champ) qui porte le texte
  du modèle (même pas enregistré) et les valeurs saisies ; le poste le rend comme son bouton « Imprimer un test ».
  « Imprimer » de l'onglet Toutes les étiquettes (étiquettes libres) prend la même voie.

Ce que cela ne règle pas : les **autres ordinateurs** (fronts distants) gardent leurs propres modèles, comme
aujourd'hui. C'est le cas actuel, pas une régression : ce sont eux qui rendent leurs étiquettes.

Autre voie, écartée pour l'instant : le **serveur maître des modèles** (tous les postes les téléchargent). Elle
règle les autres ordinateurs, mais change le poste en profondeur (dossier de modèles suivi par git, `.qr` livrés par
le RPM, réglage `templates_dir`, éditeur du poste hors connexion) : à faire à part, si les autres ordinateurs
impriment vraiment avec des modèles à eux.

Sans poste principal joignable : le bureau ouvre et modifie la copie, mais « Enregistrer » reste en attente (« sera
écrit au poste dès qu'il se reconnecte ») et l'impression de test aussi, comme les autres impressions du bureau.

### 3. Réglages qui restent au poste

Le **modèle utilisé pour chaque usage** et le **type d'étiquette chargé** sont des réglages de la machine
(prompt 13 : ils restent au poste). Le bureau les montre (pastille « Modèle » des vignettes, « utilisé pour Item,
Item - liste de tâches ») sans les changer.

## L'écran au bureau

Écran **Étiquettes** (F10) existant, nouvel onglet **Éditeur** à côté des impressions (`#etiquettes/editeur`,
`#etiquettes/editeur/<fichier>`), mêmes trois onglets que le poste :

| Poste (`editor.cpp`) | Bureau |
| --- | --- |
| **Toutes les étiquettes** : grille de vignettes, pastille Modèle, usages, imprimer une étiquette libre | grille de vignettes rendues par le WASM, mêmes pastilles et usages, « Imprimer » via le kind `template` |
| **Édition**, barre : Nouveau, Ouvrir, Enregistrer, Enregistrer sous, Baser sur…, Annuler / Rétablir, Imprimer un test, Exporter PNG, état « Modèle valide » | même barre (`desk-list-bar`) ; Ouvrir = retour à la grille ; Exporter PNG fait par le navigateur |
| Calques : liste, ordre, choix | colonne de gauche, glisser pour l'ordre |
| Étiquette : zoom, glisser, poignées, menu clic droit, cadre des marges | `<canvas>` du rendu WASM + calque HTML des poignées par-dessus, molette = zoom, flèches = déplacer (Maj = 1 mm) |
| Propriétés : Élément / Étiquette / Placeholders, sens du modèle | colonne de droite, onglets `desk-tabs small`, formulaires libellé \| champ |
| Valeurs d'un item scanné dans l'aperçu | scan à la douchette-téléphone du bureau (`deskScanInput`) : l'aperçu prend les valeurs de l'item |
| **Types d'étiquettes** : créer, modifier, « Enregistrer dans les N modèles » | même onglet ; la modification touche N fichiers, envoyés en une seule modification |
| Raccourcis Ctrl+N/O/S/Maj+S/Z/Y, Ctrl+C/X/V/D, Ctrl+R (quart de tour), Suppr, Échap, Ctrl+0/+/− (zoom), Pg préc./suiv. (ordre des calques), flèches | mêmes raccourcis, captés seulement quand l'éditeur a le focus |
| Popup « Modifications non enregistrées » | écran « Modifications non enregistrées » (règle : pas de popup), et `beforeunload` |
| Popups Ouvrir, Enregistrer sous, Valeurs d'impression | écrans avec retour du navigateur ; « Enregistrer sous » en champ dans la barre |

L'état de l'édition (modèle, annulation) est en JS ; à chaque changement, le JS refait `render` (une étiquette de
40 × 30 mm à 8 points/mm fait 320 × 240 pixels, quelques millisecondes) : pas de deuxième dessin en JS. Les zones des
éléments (poignées) se calculent depuis le JSON du modèle (coin, taille, quart de tour), sans rendu.

## Étapes (une PR vers `total_web`, un commit par étape)

1. **Moteur en WASM** : `app/wasm/`, `make label-wasm`, CI, test natif = WASM sur tous les `.qr` fournis. Le poste
   ne change pas.
2. **Copie des modèles et modifications** (serveur + poste) : `LabelTemplateFile`, `LabelTemplateChange`, migration,
   routes `label-templates/*` (poste et `desk_user`, avec les tests de refus du bloc total_web), écriture au poste avec
   historique, kind `template`. Tests Django + test C++ de l'application d'une modification (dossier temporaire).
3. **Grille Toutes les étiquettes** au bureau, en lecture : vignettes, aperçu, impression de test.
4. **Édition** : canvas, calques, propriétés, placeholders, annulation, raccourcis, Enregistrer / Enregistrer sous /
   Baser sur, item scanné.
5. **Types d'étiquettes**, images, historique des versions, puis comparaison bouton par bouton avec `editor.cpp`.

L'étape 1 dit si la voie tient (taille du module, rendu identique) avant d'écrire le reste : si le test au pixel
près échoue sur un point qu'on ne sait pas régler (crénage FreeType, arrondis), on s'arrête et on en reparle.

## Questions pour Hippolyte

1. Veut-on l'éditeur au bureau ? (Le prompt est « seulement si voulu ».)
2. Poste principal maître des modèles (proposé), ou serveur maître pour tous les ordinateurs ?
3. Faut-il pouvoir **choisir au bureau** le modèle de chaque usage, ou le laisser au poste (proposé) ?
4. Les fichiers WASM construits par la CI (proposé) ou commités dans le dépôt (plus simple, mais un binaire suivi par
   git) ?
