# Éditeur d'étiquettes au bureau : note de conception

Prompt 15 de `total_web` (« plus tard, seulement si voulu »). Cette note vient **avant le code** : elle dit comment
faire l'éditeur d'étiquettes du poste (`app/src/ui/editor.cpp`, 2 500 lignes) dans la page `/bureau`, ce qu'il faut
décider, et en quelles étapes. Les décisions d'Hippolyte sont en fin de note.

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
   parce que c'est le **poste principal** qui rend, avec ses propres modèles. Choisi : le serveur les garde (§ 2).

## Choix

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

Ce que le module expose (`app/wasm/label_api.cpp`, vu de JavaScript par `app/wasm/bindings.cpp`, embind). Ce
sont les fonctions du poste derrière une interface en texte ; deux extractions sans changement de comportement :
`parse_template` (lecture d'un `.qr` depuis son texte, `load_template` l'appelle) et `fill_example_parameters`
(sortie de `editor.cpp` vers `core/placeholders`).

- `normalize(texte .qr)` → `{ok, error, text}` : le texte **exactement comme l'écrit le poste**
  (`serialize_template`) ; le bureau ne fabrique jamais lui-même le fichier enregistré ;
- `render(texte .qr, valeurs JSON, titre)` → `{ok, error, width, height, pixels}` (niveaux de gris) : comme l'aperçu
  de l'éditeur du poste (codes d'exemple à jour, exemples des placeholders sans valeur, puis les valeurs données,
  par ex. celles d'un item scanné) ; export PNG fait par le navigateur depuis un `<canvas>` ;
- `validate(texte .qr)` → les mêmes avertissements que « Modèle valide » du poste ;
- `categories()` (usages et leurs placeholders), `placeholders(texte .qr)`, `configure(url publique, code
  d'antenne)`, `setTemplatesDir` ;
- `info(texte .qr, titre)` → ce que l'éditeur dessine autour de l'aperçu : format, type et marges vues sur le
  modèle, zone de chaque élément, problèmes, placeholders et leurs valeurs d'exemple, pixels par module des QR et
  codes-barres (lisibilité) ;
- opérations de l'édition qui suivent les règles du poste et renvoient le texte réécrit : `applyLabelType`,
  `setDesignRotation`, `setCategory`, `newTemplate`, et `labelTypeInfo` (résumé et format d'un type).

Le module tourne dans un Web Worker (`web/bureau/workers/label-render.js`), chargé à la première demande par
`web/bureau/label-render.js` (`labelRender.call(op, …)`, `paint`, `thumbnail`, `setImages`).

Fichiers : polices DejaVu (`app/third_party/fonts`, 1,8 Mo) et images du dossier de modèles posées dans le système
de fichiers en mémoire d'Emscripten (`/fonts`, `/templates/images`) : `fonts.cpp` et `image_loader.cpp` lisent des
chemins, ils marchent tels quels. Les polices ne sont **pas** réduites (une police réduite changerait le rendu de
caractères rares). Le module (≈ 1 Mo de WASM avec FreeType, plus les polices) n'est chargé qu'à l'ouverture de
l'écran Éditeur d'étiquettes, jamais par le téléphone.

Construction : Emscripten (`app/wasm/CMakeLists.txt`, ports `USE_FREETYPE` et `USE_LIBPNG` pour compiler
`raster.cpp` sans le modifier). `make label-wasm` (`emcmake` dans le `PATH`) produit `label-render.js`, `.wasm`
(≈ 1 Mo) et `.data` (polices, 1,8 Mo) dans `database/inventory/web/bureau/wasm/`, ignoré par git. La CI les construit
(`.github/workflows/label-wasm.yml`, Emscripten 7.0.5) ; `rpm.yml` l'appelle et les pose avant `rpmbuild`
(`packaging/make-sources.sh` les prend dans l'archive des sources s'ils sont là). Le serveur les sert
(`web_views.LABEL_WASM_FILES`) seulement s'ils existent ; sans eux, l'écran Éditeur dira qu'il n'est pas installé ; le
reste du bureau ne change pas.

Sécurité : le rendu tourne dans un **Web Worker** (fichier servi sans CSP, comme le décodeur zxing du téléphone,
`decoder.js`) : la CSP de `/bureau` ne change pas, et le dessin ne bloque jamais la page.

Garantie au pixel près : `make label-wasm-test` construit aussi le moteur natif (`app/wasm`, même liste de fichiers,
`qrprotec-label-render`) et lance `app/wasm/test/render_test.mjs` : chaque `.qr` fourni est rendu en natif et en WASM
avec les mêmes valeurs d'aperçu, sans puis avec URL publique et code d'antenne, et les pixels sont comparés. Il
**relit** les `.qr` par défaut et ne les modifie jamais. Résultat au 2026-12-31 : **42 rendus identiques** (21 modèles
× 2). Les polices du test sont celles de `app/third_party/fonts`, comme le module ; un poste qui trouve d'abord
une autre version de DejaVu dans le système (`fonts.cpp`) peut différer de quelques pixels, comme aujourd'hui
d'un poste à l'autre.

### 2. Où vivent les modèles : au serveur (choix d'Hippolyte, 2026-12-31)

Les modèles, leurs images et le **modèle de chaque usage** sont gardés par le **serveur** : demain il peut ne plus y
avoir de poste principal. Les postes (kiosk, autres ordinateurs) en gardent une **copie locale** pour imprimer, même
sans réseau.

Serveur (nouvelle migration, `inventory/label_templates.py`, vues `views/label_templates.py`) :

- `LabelTemplate` : nom de fichier (`item.qr`), texte du `.qr`, empreinte SHA-256, version (entier), date et
  auteur de la dernière modification, archivé. `LabelTemplateVersion` : les 20 versions précédentes de chacun
  (« Revenir à cette version »). `LabelTemplateImage` : nom (`images/logo.png`), contenu (PNG ou JPEG, 2 Mo au
  plus), empreinte. `ServerSettings.label_templates` (JSON) : usage → nom de fichier, comme `label_templates`
  d'`app.conf` aujourd'hui.
- `GET label-templates/` : liste (nom, empreinte, version, usage, date) + usages + images (empreintes), assez pour
  qu'un poste sache ce qui a changé ; `GET label-templates/<nom>/` le texte ; `GET label-templates/images/<nom>`
  l'image. Lecture : tout poste (`is_front`) et le bureau (`desk_user`).
- `PUT label-templates/<nom>/` (`content` + `base`, l'empreinte du modèle ouvert ; vide pour un nouveau),
  `POST label-templates/<nom>/rename/`, `DELETE` (archivé, refusé s'il sert à un usage), `GET
  label-templates/<nom>/versions/` et `POST …/versions/<n>/restore/`, `PUT label-templates/usages/`, `POST
  label-templates/images/` : gestion et admin, au poste (`require_front`) comme au bureau (`desk_user`). Refus 409 si
  l'empreinte de départ n'est plus la dernière : on n'écrase jamais la modification d'un autre, l'éditeur propose de
  recharger. L'empreinte plutôt qu'un numéro de version : une annulation du Journal peut ramener un ancien numéro.
  Chaque écriture va au journal (`OperationKind.LABEL_TEMPLATE`, « Modèle d'étiquette modifié : item.qr ») et
  s'annule comme les autres ; les images ne sont pas annulables (`undo.IGNORED_MODELS`).
- Le texte enregistré est relu par le serveur (objet JSON avec `name` et le format sous `media`, ≤ 256 Ko) ; le rendu et la
  validation fine restent au C++ (poste et WASM).
- Le WebSocket des impressions (`print_live`) signale un changement aux postes connectés ; sinon ils relisent la
  liste toutes les 5 min et à chaque ouverture de l'éditeur.

Première fois (serveur sans modèles) : le premier poste connecté **en gestion ou admin** qui voit la liste vide
envoie son dossier de modèles et ses usages (`POST label-templates/import/`, refusé dès qu'il y a un modèle). Le
poste principal d'aujourd'hui garde ainsi les modèles d'Hippolyte. Sans import, le serveur part des modèles livrés
(`/usr/share/qrprotec/templates/` du RPM, `app/templates/` en dev), lus une fois par `manage.py
import_label_templates` (lancé par le setup). Les `.qr` du dépôt ne sont jamais modifiés.

Poste (`app/src/app/app_templates.cpp`, plan de mise à jour dans `app/src/core/template_sync.cpp`, testé par
`app/tests/template_sync_test.cpp`) :

- Copie locale dans `~/.config/qrprotec/modeles-serveur/` (`%APPDATA%\QRProtec\modeles-serveur` sous Windows) : même
  forme qu'un dossier de modèles (`*.qr`, `images/`), plus `.serveur.json`, les empreintes reçues la dernière fois.
  Le poste imprime depuis cette copie (`set_templates_dir`) dès que le serveur a des modèles, et dès le démarrage
  s'il l'a déjà reçue (sans réseau aussi) : le code de rendu et d'impression ne change pas.
- Relue toutes les 60 s (`GET label-templates/`, quelques Ko) et tout de suite après un enregistrement de l'éditeur.
  Pour chaque fichier, serveur / copie / dernière empreinte reçue disent quoi faire (`plan_sync`) : changé au
  serveur → copié ; changé ici (éditeur du poste, type d'étiquette ajouté) → envoyé avec l'empreinte reçue ; changé
  des deux côtés → la version du poste est gardée sous `item-poste.qr` (envoyée ensuite comme nouveau modèle) et
  celle du serveur copiée ; supprimé au serveur et intact ici → retiré. Un envoi refusé faute de personne de
  gestion connectée est réessayé à chaque passage, signalé une fois.
- L'éditeur du poste n'a pas changé : il écrit dans la copie, l'envoi suit. Sans réseau, le modèle reste enregistré
  au poste et part au retour du réseau.
- Usages : ceux du serveur remplacent `label_templates` des Réglages (sauf modifications pas encore enregistrées) ;
  « Enregistrer les réglages » envoie au serveur les usages changés (`PUT label-templates/usages/`).
- Réglages > Étiquettes : le champ « Dossier des modèles » n'est plus montré quand le serveur garde les modèles ; il
  ne sert plus qu'avec un serveur d'avant (404 sur `label-templates/`), où rien ne change.
- Serveur vide : le poste lui envoie son dossier de modèles, ses images et ses usages (`import_local_templates`).

Limite connue : un nouveau modèle livré par une mise à jour du RPM (`/usr/share/qrprotec/templates/`) n'arrive plus
de lui-même chez les postes ; il faut l'ajouter au serveur (éditeur, ou bientôt l'import au bureau).

**Type d'étiquette chargé** (le rouleau dans l'imprimante) : reste un réglage du poste, c'est une machine.

Impression de test au bureau : nouveau `LabelPrint.kind` `template` (8 caractères, la limite du champ) qui porte le
texte du modèle (même pas enregistré) et les valeurs saisies ; le poste qui imprime le rend comme son bouton
« Imprimer un test ». « Imprimer » d'une étiquette libre de la grille prend la même voie.

### 3. Choix du modèle de chaque usage au bureau

Au serveur aussi (choix d'Hippolyte) : onglet **Usages** de l'éditeur du bureau, une ligne par usage (Item, Item -
liste de tâches, Lot public…), liste des modèles de cet usage, « (aucun) » possible comme au poste. Le poste lit
le même choix.

## L'écran au bureau

Écran **Éditeur d'étiquettes** du bureau, à part de l'écran Étiquettes (F10, impressions) : `web/bureau/label-editor.js`
(grille, usages, test) et `web/bureau/label-editor-edit.js` (édition, types d'étiquettes, versions).

| Poste (`editor.cpp`) | Bureau |
| --- | --- |
| **Toutes les étiquettes** : grille de vignettes, usages, imprimer | `#editeur` : vignettes rendues par le WASM, problèmes de validation en premier, usages, brouillon pas enregistré signalé ; « Tester » (`#editeur/test/<fichier>`) : aperçu, valeurs, exemplaires, envoi au poste (kind `template`) |
| Réglages > Étiquettes : modèle de chaque usage | `#editeur/usages` (gardé au serveur, § 3) |
| **Édition**, barre : Nouveau, Ouvrir, Enregistrer, Enregistrer sous, Baser sur…, Annuler / Rétablir, Imprimer un test, Exporter PNG, état « Modèle valide » | `#editeur/modele/<fichier>`, `#editeur/nouveau` : même barre, plus Versions, Renommer, Supprimer ; Ouvrir = retour à la grille ; Enregistrer sous et Baser sur en champ sous la barre (pas de popup) ; conflit (modifié ailleurs) dit sous la barre : relire, enregistrer sous un autre nom ou écraser |
| Calques : ajouter (texte, QR, code-barres, image, nom de l'antenne), liste, glisser, Avancer / Reculer / Dupliquer / Supprimer | colonne de gauche, mêmes boutons, glisser pour l'ordre |
| Étiquette : zoom, glisser, poignées, magnétisme et repère du centre, Maj = un axe, Alt = sans magnétisme, grille, cadres, menu clic droit, cadre des marges, position du curseur | `<canvas>` du rendu WASM + SVG des cadres et poignées par-dessus, mêmes gestes ; Ctrl + molette = zoom, molette = défilement, Espace ou clic molette + glisser = déplacer la vue |
| Propriétés : Élément / Étiquette / Placeholders, sens du modèle, lisibilité des codes | colonne de droite, onglets `desk-tabs small`, mêmes champs ; lisibilité lue par `info` |
| **Types d'étiquettes** : créer, modifier, « Enregistrer dans les N modèles » | `#editeur/types`, mêmes champs ; chaque modèle reçoit une nouvelle version |
| Images du dossier `images/` | liste des images du serveur, « Envoyer une image… » (PNG / JPEG, 2 Mo) |
| Raccourcis Ctrl+N/O/S/Maj+S/Z/Y, Ctrl+C/X/V/D, Ctrl+R (quart de tour), Suppr, Échap, Ctrl+0/+/−, Pg préc./suiv., flèches | mêmes raccourcis, sauf Ctrl+N pris par le navigateur : **Ctrl+Alt+N** |
| Popup « Modifications non enregistrées » | pas de popup : un modèle modifié reste ouvert en brouillon (on peut changer d'écran et revenir), signalé dans la grille, et le navigateur demande avant de fermer la page |

L'état de l'édition (modèle, annulation) est en JS ; à chaque changement, le JS refait `render` et `info` dans le
worker : pas de deuxième dessin en JS. Les zones des éléments (poignées) se calculent depuis le JSON du modèle
(coin, taille, quart de tour), sans rendu, pour suivre la souris. À l'enregistrement, le texte passe par `normalize`
: le fichier est écrit exactement comme le poste l'écrirait.

### Ce qui manque encore par rapport au poste

- **Item scanné dans l'aperçu** : le poste montre l'étiquette avec les vraies valeurs du dernier item scanné ; ces
  valeurs sont calculées par le poste, le serveur ne les donne pas encore. Au bureau, on saisit les valeurs à la main
  (onglet Étiquette, ou Tester).
- **Type construit d'après les Réglages** : un modèle sans type reçoit au poste, à l'enregistrement, le type des
  étiquettes chargées dans ses Réglages ; le bureau ne connaît pas l'imprimante et le garde en format libre.
- **Types d'étiquettes** : la modification d'un type est enregistrée modèle par modèle (une version de chacun) ; si
  l'un échoue (modifié ailleurs), les précédents restent enregistrés et le message le dit.
- **{{titre}}** : l'aperçu du bureau prend le titre par défaut ; l'impression prend celui des Réglages du poste.

## Étapes (une PR vers `total_web`, un commit par étape)

1. **Moteur en WASM** (fait) : `app/wasm/`, `make label-wasm`, CI, test natif = WASM sur tous les `.qr` fournis. Le
   poste ne change pas.
2. **Modèles au serveur** (fait, `inventory/label_templates.py`, `views/label_templates.py`, migration 0116, tests
   `tests/test_label_templates.py`) : modèles, versions, images, usages, routes `label-templates/*` (poste et `desk_user`, avec
   les tests de refus du bloc total_web), import du premier poste et des modèles livrés, journal.
3. **Poste branché sur le serveur** (fait) : copie locale, usages du serveur, éditeur et Réglages qui enregistrent au
   serveur, kind `template`. Test C++ de la copie locale (dossier temporaire).
4. **Grille Toutes les étiquettes** au bureau (fait) : vignettes, aperçu, impression de test, onglet Usages.
5. **Édition** au bureau (fait) : canvas, calques, propriétés, placeholders, annulation, raccourcis, Enregistrer /
   Enregistrer sous / Baser sur, **Types d'étiquettes**, images, versions ; comparaison bouton par bouton avec
   `editor.cpp` ci-dessus (ce qui manque encore y est listé).

L'étape 1 dit si la voie tient (taille du module, rendu identique) avant d'écrire le reste : si le test au pixel
près échoue sur un point qu'on ne sait pas régler (crénage FreeType, arrondis), on s'arrête et on en reparle.

## Décisions d'Hippolyte (2026-12-31)

1. L'éditeur au bureau : oui.
2. Les modèles sont gardés par le serveur (plus de dépendance à un poste principal).
3. Le modèle de chaque usage se choisit aussi au bureau, gardé par le serveur.
4. Les fichiers WASM sont construits par la CI, pas commités.
