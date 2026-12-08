# Mise en place et transition

Ce chapitre suit une antenne de secourisme qui gère aujourd'hui son matériel avec des fiches papier
et un tableur, et qui passe à QRProtec. Adaptez les noms et les quantités à votre structure ; l'ordre
des étapes, lui, compte.

**L'antenne de l'exemple** possède :

- un VPS avec une armoire de cellule, un B+ (sac de soin + sac O2) et un lot DSA ;
- deux sacs PSE indépendants ;
- une réserve avec deux armoires, dont une à tiroirs ;
- une malle catastrophe qu'on n'ouvre presque jamais.

**Matériel nécessaire** : le poste installé (voir le [guide d'installation](../installation/README.md)),
la douchette, l'imprimante d'étiquettes (TSPL ou ZPL, ou la Niimbot B1 en secours) avec un rouleau d'étiquettes (40 × 30 mm conseillé), et des
scellés numérotés pour la malle.

> **Conseil général** : ne pas tout faire le même jour. Compter une première session pour la
> configuration (étapes 1 à 5), puis un lot par séance pour l'étiquetage (étape 6), et garder les
> fiches papier en parallèle jusqu'à la fin de l'étape 7.

---

## Étape 1 — Premier administrateur

Au premier lancement, le poste constate qu'il n'y a aucun administrateur et propose de le créer :
matricule (ex : `M001`), nom, prénom, code PIN. Le compte est connecté directement, en mode
privilégié (écran orange). Cliquez sur **Imprimer mon badge** : c'est votre clé d'accès, gardez-la
sur vous.

Si cet écran n'apparaît pas (base déjà utilisée, badge perdu), l'informaticien peut créer un
administrateur sur le serveur : `sudo qrprotec-manage createadmin M001 Nom Prénom --pin 4821`.

## Étape 2 — Régler l'impression

Menu **Impression > Réglages d'impression…** (admin), qui ouvre la section **Étiquettes et impression** des Réglages :

1. **Imprimante** : le **Modèle** (TSPL pour TSC, IDPRT, Munbyn… ; ZPL pour Zebra ; Niimbot B1 en
   secours), puis l'**Adresse** (`/dev/usb/lp0` en USB, ou l'adresse IP de l'imprimante réseau) ou le
   port de la Niimbot (`/dev/ttyACM0`). Cochez **Transfert thermique** si un ruban est chargé.
   Pour une imprimante TSPL ou ZPL, suivez ensuite la [procédure de changement de
   rouleau](imprimante.md#changer-de-rouleau) : **Calibrer sur les étiquettes chargées**,
   **Lire l'état**, puis **Étiquette d'étalonnage** pour régler les **décalages** (−15 à +15 mm :
   positif vers la droite / le bas). Imprimante d'occasion : **Réglages d'usine** d'abord. Détails
   dans [L'imprimante d'étiquettes](imprimante.md).
2. **Étiquettes chargées dans l'imprimante** : largeur et hauteur du rouleau (40 × 30 mm).
   Si vous utilisez plusieurs rouleaux (par exemple thermique direct pour les consommables et polyester
   avec ruban pour les lots), créez un **type d'étiquette** par rouleau dans l'Éditeur d'étiquettes (onglet
   « Types d'étiquettes »), choisissez-le pour chaque modèle, puis indiquez le **Type chargé** ici : le
   poste attend le bon rouleau avant d'imprimer un modèle d'un autre type.
3. **Titre des étiquettes** : le nom de votre structure, imprimé sur les étiquettes de lot et les
   badges (par défaut « PROTECTION CIVILE / PARIS CENTRE »).
4. **Étiquettes** : le modèle utilisé pour chaque usage (item, paquet, lot public, lot clé, scellé,
   ouverture du scellé, rangement du stock, badge). Les modèles fournis conviennent pour commencer ; votre logo se change dans l'éditeur
   d'étiquettes (voir [Administration](administration.md#étiquettes)).

Imprimez votre badge une seconde fois si le premier était raté : c'est le même QR code.

## Étape 3 — Les utilisateurs

Fenêtre **Utilisateurs** (menu **Administration › Utilisateurs**) : créez d'abord l'équipe logistique (rôle **gestion**), puis un ou deux
autres **admins** pour ne jamais dépendre d'une seule personne. Les secouristes peuvent être créés
plus tard, au fil des besoins. À chaque création, un aperçu du badge s'affiche : imprimez-le et
remettez-le à la personne.

## Étape 4 — Les types d'items

Fenêtre **Items** (`F7`, ou menu **Items › Types d'items**), onglet **Types d'items**, bouton **Nouveau type**. Partez de votre
tableur : une ligne par produit différent.

| Code | Nom | Périssable | Stock minimum | Taille de paquet |
|---|---|---|---|---|
| `compre` | Compresses stériles 10×10 | oui | 100 | 25 |
| `serphy` | Sérum phy 10 ml | oui | 40 | 20 |
| `garrot` | Garrot tourniquet | non | 4 | 1 |
| `couvsu` | Couverture de survie | non | 20 | 1 |
| `gantsm` | Gants nitrile M (boîte) | oui | 5 | 1 |
| `maso2a` | Masque O2 haute concentration adulte | oui | 6 | 1 |

Conseils :

- Le **code** fait exactement 6 caractères (lettres et chiffres) et ne pourra plus changer : il est
  imprimé dans chaque étiquette. Choisissez des codes parlants et réguliers.
- Créez un type différent dès que le produit n'est pas interchangeable (taille de gants, masque
  adulte / enfant).
- Le **stock minimum** fait passer le type en « stock bas » dans l'état des stocks ; mettez 0 si vous n'en voulez pas.
- La **taille de paquet** n'est qu'une valeur proposée à la réception.
- **Étiquette à déchirer avant utilisation** : pour un ensemble étiqueté une seule fois (ex : un
  sachet de plusieurs sérums phy). Son étiquette porte « Déchirer avant utilisation » : on l'arrache
  dès qu'on entame l'ensemble. À la vérif suivante, l'étiquette manquante compte l'ensemble comme
  **utilisé** tout de suite (sans attendre plusieurs vérifs) : il faut remettre un ensemble complet,
  les restes de l'ancien sont considérés comme perdus.
- **Non consommable** : pour du matériel réutilisable (ex : lecteur de glycémie, oxymètre). S'il
  manque à la vérif d'un lot, il a été retiré du lot : il est indiqué **hors lot** (ni dans un lot,
  ni en stock) au lieu d'être compté comme utilisé ou perdu. Il rejoint le stock quand il est scanné
  à une vérif du stock, ou avec « Remettre en stock » dans la fenêtre Stock (onglet Items). Sorti du stock sans lot, il
  reste « sorti » jusqu'à son retour.
- **Message objet perdu sur sa fiche** (ex : ordinateur, tablette) : scanner l'étiquette d'un objet
  de ce type avec l'appareil photo d'un téléphone ouvre une fiche avec le **message objet perdu**,
  pour la personne qui l'a trouvé : pas d'état vert, pas de lot, pas d'informations sur les vérifs.
  Le message est **le même pour tous les objets** : il se modifie sous la case cochée (**Enregistrer
  le message**, rôles gestion et admin). Mettez-y de quoi vous joindre.
- **Masqué des recherches du web** (ex : sérum phy (mL), qu'on ne choisit jamais à la main) : le
  type n'est plus proposé par les barres de recherche du web (matériel d'un départ, réassort
  noté, étiquettes demandées). Il reste partout ailleurs : état des stocks, contenu des lots, vérifs,
  scan, et au poste.
- **Révision tous les (mois)** (matériel non consommable, ex : aspirateur de mucosités tous les
  3 mois) : 0 pour pas de révision. Chaque item a une date de prochaine révision : à la réception,
  puis à chaque révision, elle vaut la date du jour + ce nombre de mois (modifiable au moment de la
  révision). Ajoutez les **tâches de la révision** (une par ligne) et choisissez si l'item reste
  **utilisable même si la révision est en retard** : sinon, en retard, il compte comme à remplacer,
  comme un périmé, jusqu'à sa révision. Activer la révision sur un type existant date ses items à
  aujourd'hui + la périodicité (le TECH peut ensuite saisir à la main la date de chaque item).
- **Désinfection tous les (mois)** (ex : BAVU ou attelles désinfectés tous les mois) : même principe que la
  révision, suivie à part, avec ses propres tâches et sa case « utilisable même si la désinfection est en
  retard ». Un item peut avoir les deux.
- **Tâches à la vérif** (une par ligne, ex : DAE « Voyant vert allumé », « Électrodes dans leur
  date ») : les items de ce type reçoivent une **étiquette de tâches** à la place de l'étiquette
  d'item (modèle `tache.qr`, avec la liste des tâches). À la vérif, la scanner ouvre la liste à
  cocher : l'item n'est compté qu'une fois toutes ses tâches cochées et validées. Laissez vide pour
  un item ordinaire.
- **Jauge de pression (bouteille d'O2)** : à la vérif, scanner une bouteille ouvre une jauge
  rouge / jaune / vert (cadran sur le web, barre au poste) où le secouriste place l'aiguille comme
  sur le manomètre de la bouteille, puis valide avec OK. Le cadran se règle comme celui de la
  bouteille : **zones de couleur** dans l'ordre depuis 0 (ex : rouge jusqu'à 50 bar, jaune 100, vert
  200, blanc 315 ; la dernière finit au maximum du cadran, le blanc compte comme le vert et l'orange
  comme le jaune), **graduations** écrites sur le cadran (ex : 0 50 100 200 315), angle du 0 et du
  maximum, et volume de la bouteille (O2 restant et autonomie sur la fiche de l'item, avec un bouton
  ↺ pour revenir au dernier relevé). Une bouteille dans le rouge est à remplacer
  (comme un périmé, sans être jetée : elle part au remplissage). Dans le jaune, elle l'est aussi,
  sauf si le type de lot a une **règle des jauges** : « au moins N dans le vert » (ex : VPS, 1 :
  2 bouteilles dans le jaune sont acceptées si une 3e est dans le vert). La règle vaut pour le lot
  et ses sous-lots ; si elle n'est plus tenue, la bouteille la plus vide est à remplacer, et le
  message le dit au scan.
  **O2 en quantité** (« 1 m³ d'O2 » des recommandations) : créez un type parent « O2 » avec l'unité
  **L**, et rattachez-y chaque marque de bouteille comme sous-type (« Remplit » : sa contenance pleine
  en L, ex : 1000 pour 1 m³). Dans le contenu attendu, mettez 1000 L (affiché « 1000 L (1 m³) »). Une
  bouteille relevée compte pour l'O2 qui lui reste (pression × volume), une bouteille jamais relevée
  pour sa contenance.
- **Étiquette** : le style des étiquettes des items de ce type.
  - **QR code** (par défaut) : le QR contient l'adresse de l'item, l'appareil photo d'un téléphone
    ouvre sa fiche web.
  - **QR code réduit** : petit QR de l'identifiant seul, moins déformé sur un objet rond.
  - **Code-barres** : code-barres Code 128 de l'identifiant seul, pour les objets ronds (flacon, tube,
    bouteille) où un QR code déformé par la courbure se lit mal. Collez l'étiquette avec les barres qui
    font le tour de l'objet (le code se lit dans la longueur). Au téléphone, tenez-le à plat ou debout
    dans le viseur, assez près.
  - **Planche (plusieurs par étiquette)** : pour les petits items étiquetés un par un (ex : dosettes de
    sérum phy), une seule étiquette qui se découpe en plusieurs, chaque morceau avec le petit QR de son
    item (modèle « Item - planche », `item_planche.qr` : 5 items). Une impression de 7 dosettes sort 2
    planches, la deuxième avec 3 items et des places vides. Un item à tâches ou à déchirer garde une
    étiquette à lui (style QR code réduit).

  Un item d'un sous-type (sachet de 5 dosettes d'un type à unités) se **découpe** en items d'un
  sous-type plus petit du même type (5 dosettes) : **Stock > Items**, choisir l'item puis
  **Découper**. Les nouveaux items gardent sa péremption et sa place (lot ou rangement), leurs étiquettes
  s'ouvrent en aperçu à imprimer ; l'étiquette du sachet est à jeter. Le découpage est proposé quand le
  sous-type plus petit remplit une part entière du gros (25 mL = 5 × 5 mL).

  Chaque style existe en trois versions, chacune avec son modèle dans les Réglages : normale, **liste
  de tâches** (types qui ont des tâches à la vérif, la liste reste imprimée en clair) et **à déchirer**.
  Un type ne peut pas être à la fois à déchirer et à tâches.

  Le front web ne lit les codes-barres qu'à partir de la première étiquette à code-barres imprimée
  (réglage « Lire les codes-barres sur le web » des Réglages, activé d'office) : tant qu'aucun ne circule,
  la page ne charge pas ce lecteur. Décochez-le quand plus aucune étiquette à code-barres n'est en service.
- Le nom d'un type doit être unique (sans tenir compte des accents ni des majuscules) : le formulaire
  le signale pendant la saisie.
- Un type qui ne sert plus s'**archive** (bouton **Archiver le type…**) : il n'est plus proposé à la
  réception ni dans le contenu des lots. Pour le retrouver : case **Afficher les types archivés**,
  puis **Désarchiver le type**.

## Étape 5 — Les types de lots et leur contenu

Fenêtre **Types de lots** (`F8`, ou menu **Lots › Types de lots**). Pour chaque modèle de sac, créez le type
et son **contenu attendu**, avec si vous le souhaitez l'emplacement :

**Sac de soin** (`sacsoi`)

| Type d'item | Quantité | Emplacement |
|---|---|---|
| Compresses stériles | 20 | pochette rouge |
| Sérum phy 10 ml | 6 | pochette rouge |
| Garrot tourniquet | 2 | poche avant |
| Couverture de survie | 4 | fond |

L'emplacement se tape librement ; ceux déjà donnés dans ce type de lot sont proposés à la saisie
(flèches puis Tab), pour écrire toujours le même. Dès qu'il y en a deux, **Ordre des emplacements**
permet de les ranger (flèches ↑ ↓) dans l'ordre où les secouristes vérifient le sac : c'est l'ordre par
défaut de la vérif et de la fiche du lot (ce qui demande l'attention passe devant), et celui de la
fiche PDF.

**Étiquettes d'emplacement** : pour coller le nom de chaque pochette sur le sac, ouvrez la fiche du lot
(fenêtre **Lots**, `F2`, fiche du lot), onglet **Étiquettes**, partie **Étiquettes d'emplacement**. Les
emplacements du contenu y sont listés dans l'ordre de la vérif, tous cochés : décochez ceux à ne pas
imprimer, choisissez le nombre d'**exemplaires de chaque** (un par sac du même type), puis **Aperçu**
ou **Imprimer directement**. Ces étiquettes n'ont pas de QR code (modèle `emplacement.qr`, usage
« Lot - emplacement »).

Deux sacs du même type ne sont pas forcément identiques (le sac de soin du VPS et celui du lot A, par
exemple). Le contenu du type est ce que tous ses lots doivent avoir ; chaque lot peut avoir en plus le
sien : dans **Lots** (`F2`), sélectionnez le lot puis, onglet **Modifier le lot**, ouvrez **Personnaliser le contenu de
ce lot**. On y ajoute des items en plus de ceux du type (une quantité en plus d'un attendu du type, ou
un item que seul ce lot contient), on change l'emplacement d'un attendu dans ce lot, et on range ses
emplacements dans son propre ordre. Un lot ne peut pas retirer ce que son type exige. Ce contenu vaut
partout : vérif (web et poste), fiche du lot, fiche PDF, liste des tâches. Un emplacement laissé
comme celui du type le suit si le type change.

**Matériel facultatif** (ex : les casques du VPS) : cochez **Facultatif** sur la ligne d'un attendu.
Le lot se valide sans lui, mais on peut le scanner pour savoir où il est. Pendant la vérif, il est
affiché en gris avec un bord en tirets (ni orange ni rouge : rien ne manque), et passe au vert une fois
tout scanné. Non scanné, il reste là où il était : ni manquant, ni hors lot. Sur une ligne, seul le
matériel **non consommable sans tâches** peut être facultatif. Un **sous-lot** entier peut l'être aussi,
quel que soit son contenu (case **Sous-lot facultatif à la vérif** de l'onglet **Modifier le lot** de la fiche,
ex : les casques du VPS, qui ne bougent pas) : le lot qui le contient se valide sans lui, et on peut y entrer
pendant la vérif pour scanner ce qu'il contient. Il n'est facultatif **qu'à la vérif** : son état compte dans
celui du lot global, sur tout son contenu (s'il y manque un casque, le VPS est à traiter). Sa date de vérif, elle,
ne fait pas vieillir le lot global, puisqu'on ne le sort pas à chaque fois.

Pendant une vérif sur le front web, la gestion ou un admin peut toucher **Rendre la vérif complète** : pour cette
vérif, tous les items et sous-lots facultatifs deviennent obligatoires (manquants s'ils ne sont pas
scannés). **Revenir au facultatif** annule. Dans une vérif à plusieurs, le réglage vaut pour tous les
participants ; la gestion ou un admin peut aussi l'activer depuis **Suivi des vérifs**, sur la carte de la vérif en cours.

**Sac O2** (`saco2x`) : masques O2 adulte et enfant, lunettes, etc.

**Référentiels et rangements** : la liste obligatoire d'un lot (d'après les recommandations du
ministère, ex : le B+) se saisit sur un type à part, case **Référentiel (liste obligatoire, sans
emplacements)** cochée. Elle n'a pas d'emplacements : ce sont ses **rangements** qui rangent la liste
par pochettes. Sur le type « Sac de soin » et le type « Sac O2 », choisissez **Rangement de : B+** :
chaque sac range sa part de la liste, avec ce qu'il a en plus. Un lot B+ n'attend alors rien lui-même,
ses sacs portent son contenu. Deux sacs du même rangement sont interchangeables ; un sac rangé
autrement (le sac de soin du VPS) est un autre rangement du même référentiel. Un référentiel sans
rangement (un kit d'un seul sac) est attendu tel quel dans son lot.

Sous la liste d'un référentiel, la section **Couverture** montre pour chaque lot ce que ses sacs
placent de la liste : vert couvert, rouge à placer dans un rangement, bleu en plus. Elle ne change pas
l'état des lots : c'est un repère pour la TECH. Pour partir de l'existant, **Reprendre ce contenu comme
liste** recopie tout ce que contient un lot (ses sacs compris) dans la liste, à corriger d'après le
document du ministère avant **Enregistrer le contenu**. Quand tous les lots d'un type sont des
sous-lots de lots d'un même type, le formulaire le propose comme rangement (**Suggestion**).

**Items sans étiquette** : ce qui ne porte pas d'étiquette (gobelets, sucres) ou ce qui est une
vérification à faire (« Vérifier les piles ») se crée comme un type d'item, case **Item sans étiquette
(gobelets, sucres…)** cochée. Il n'a ni stock, ni étiquette, ni péremption, et
s'ajoute au contenu d'un type de lot comme les autres (« 10 Gobelets »). En vérif, il s'affiche
avec une case : le secouriste compte à la main puis coche. Tant qu'il n'est pas coché, le lot n'est
pas complet ; un item laissé décoché à la fin d'une vérif reste manquant jusqu'à la vérif suivante.
Dans une vérif à plusieurs, la case cochée par l'un est cochée pour tous. Un type d'item qui a déjà
des items étiquetés ne peut pas devenir « sans étiquette ».

**Items comptés** (sucres, gobelets, piles AA) : un item sans étiquette dont on veut connaître le nombre. Cochez en
plus **Item compté (« Combien de … ? »)** sous la case **Item sans étiquette**. Il n'a pas d'étiquette par item, mais
des **étiquettes de comptage** « Combien de … ? » :

- **dans les lots**, une par emplacement : elle regroupe tous les items comptés de cet emplacement (la pochette
  sucre : sucres + gobelets ; la boîte de piles : AA + AAA). Elles s'impriment depuis la fiche du lot, onglet
  **Étiquettes**, section **Étiquettes de comptage** (modèle `comptage.qr`, usage « Comptage » des Réglages) ;
- **au stock**, une par type, à coller où il est rangé : choisissez son rangement dans le type d'item
  (**Rangé au stock dans**), puis imprimez-la depuis le type d'item (**Étiquette de comptage du stock**) ou
  depuis la fiche du rangement, onglet **Étiquettes**. Le compte reste celui de tout le stock.

À la vérif, scanner l'étiquette d'un lot (ou toucher la ligne « Combien de … ? ») ouvre un **compteur** :
boutons − et +, ou le nombre au clavier. La valeur proposée est le compte de la vérif d'avant (jamais compté : 0),
et le **minimum attendu** est affiché en gros, en rouge tant qu'il n'est pas atteint. Le lot est
complet avec au moins le minimum. Moins qu'à la vérif d'avant, c'est de la **consommation** ; plus, c'est pris
dans le stock (le stock estimé baisse d'autant). Non compté, l'item manque comme un item sans étiquette non coché.
Un lot dont les items comptés n'ont **jamais été comptés** en a 0 : les 5 gobelets mis dans une trousse ne
comptent qu'à sa première vérif (ils sont alors pris dans le stock estimé).

Le stock d'un item compté est **compté à la main** de temps en temps (voir « Compter le stock des items comptés »
dans [Gérer le stock](gerer-le-stock.md)). Entre deux comptes, il est **estimé** : dernier compte + réceptions −
ce que les lots y ont pris.

**Sous-lot à ouvrir de temps en temps** (ex : la boîte de piles de rechange) : un sous-lot facultatif dont on
n'a pas besoin de vérifier le contenu à chaque fois, mais qu'il faut ouvrir de temps en temps. Cochez **À ouvrir
de temps en temps** sous **Sous-lot facultatif à la vérif** (fiche du lot, onglet **Modifier le lot**).

- Entre deux ouvertures, il se comporte comme un scellé : **scanner son étiquette de l'extérieur** suffit à le
  vérifier, sans l'ouvrir. Sans son étiquette, il reste tel quel (rien ne manque).
- À l'**échéance**, ou tant qu'il n'a **jamais été ouvert**, il n'est plus facultatif : la vérif demande de
  l'ouvrir et de vérifier son contenu (« À ouvrir cette fois »).
- L'échéance suivante est calculée à chaque ouverture : le temps qu'environ un quart de son contenu soit
  consommé, ou deux utilisations du lot, avec au plus 6 mois et au moins 1 mois.

**Lots exigés** : sur un type de lot, la section **Lots exigés** dit quels sous-lots il lui faut
(« 1 B+ » pour le VPS, « Lot V ou B+ ou VPS » pour le CAI : plusieurs types acceptés). Chaque ligne
est :

- **Fixe** : le sous-lot y reste (le B+ du VPS, les sacs d'un B+). Une place fixe vide rend le lot
  incomplet (rouge), sauf si elle est **facultative**. Un lot fixe n'est jamais proposé ailleurs : on ne
  part pas avec le sac du VPS pour un lot A.
- **À l'assemblage** : n'importe quel lot libre (rangé dans aucun lot) d'un type accepté, choisi au
  moment d'assembler (le B+ d'un lot C). Une place vide n'est pas un manque : la fiche du lot dit combien
  de lots sont disponibles et valides, et **Assembler** en range un. **Libérer** le rend indépendant.

Sur la fiche d'un lot (fenêtre **Lots**, onglet **Modifier le lot**), **Remplacer…** met un autre lot à la place d'un lot fixe qui a
un problème : un lot d'un type accepté qui ne tient pas lui-même une place fixe (un sac de soin de
réserve, ou celui d'un B+ libre). L'original sort du lot, et le remplaçant est affiché « remplace … »
(sur le web aussi). **Remettre l'original** remet l'original à sa place et renvoie le remplaçant dans
le lot d'où il venait.

Créez aussi :

- des types **sans contenu** pour les regroupements : « VPS » (`vpsxxx`), « B+ » (`bplusx`) ;
- un type **rangement** par armoire et par tiroir de la réserve : « Réserve armoire 1 » (`resar1`),
  « Tiroir 1 » (`tiroi1`)…, case **Rangement du stock** cochée. Un rangement est toujours un **lot
  unique** : son lot est créé avec le type (lot parent dans le même formulaire). Il n'a jamais de
  contenu attendu (on y range ce qu'on veut) et n'a qu'**une étiquette**, l'étiquette de rangement
  (modèle `rangement.qr`) : elle contient sa clé, qui **n'expire pas**, reste à l'intérieur, dans une
  salle fermée, et se renouvelle seulement en cas de problème.
  Les rangements se rangent les uns dans les autres (**Rangé dans**) : une pièce (la TECH, la
  réserve, le vestiaire), ses armoires et ses cartons, les tiroirs d'une armoire. Vérifier une pièce
  vérifie à la suite tout ce qu'elle contient, chaque rangement validé à part. Le **genre du
  rangement** (pièce, armoire, tiroir, carton… « rangement » par défaut) s'affiche sous son nom et
  s'imprime sur son étiquette avec `{{rangement}}` (`{{Rangement}}` avec une majuscule,
  `{{RANGEMENT}}` en majuscules) : « {{rangement}} du stock » donne « armoire du stock ».

Un lot qui n'existe qu'en un exemplaire (le VPS, une armoire du VPS) n'a pas besoin d'un type puis
d'un lot : cochez **Lot unique** à la création du type. Le lot, du même nom, est créé avec le type (avec son lot parent), et aucun autre lot de ce type
ne peut être créé. Renommer le
type renomme son lot ; l'archiver archive son lot.

Les types de lots s'archivent comme les types d'items (case **Afficher les types archivés** pour les
désarchiver) ; un type dont des lots sont actifs ne peut pas être archivé.

Le contenu attendu peut évoluer plus tard : les lots existants suivent immédiatement la nouvelle
définition (un sac complet peut donc repasser rouge si on ajoute une ligne).

## Étape 6 — Les lots et leurs étiquettes

Dans la fenêtre **Lots** (`F2`), bouton **Nouveau lot…** au-dessus de la liste. Créez les lots **du plus grand au plus
petit**, pour pouvoir choisir le lot parent :

1. `VPS 1` (type VPS, aucun parent) ;
2. `Armoire cellule VPS 1` (rangement, créé avec son type, parent VPS 1) ;
3. `B+ 1` (type B+, parent VPS 1) ;
4. `Sac de soin B+ 1` et `Sac O2 B+ 1` (parent B+ 1) ;
5. `Lot DSA VPS 1` (parent VPS 1) ;
6. `Sac PSE A`, `Sac PSE B` (aucun parent) ;
7. `Réserve armoire 1`, `Réserve armoire 2`, puis `Tiroir 1` à `Tiroir 6` (parent : armoire 2) :
   des rangements, créés chacun avec son type ;
8. `Malle catastrophe`.

**Plusieurs lots d'un coup** : choisissez le type puis le **Nombre de lots**. Les **sous-lots de chaque
lot** sont proposés d'après les lots déjà créés de ce type (au nombre le plus courant) et d'après les
rangements du référentiel : pour le B+, un sac de soin et un sac O2 par lot. Mettez 0 pour un
rangement qui n'en fait pas partie (le sac de soin du VPS, rangé dans le VPS, est proposé à 0). Le
formulaire montre alors les **Lots prévus** : `B+ 2`, `Sac de soin B+ 2`, `Sac O2 B+ 2`, `B+ 3`…, numérotés
après le plus grand numéro déjà pris, avec l'emplacement de l'étiquette clé le plus courant du type.
Tous les noms se corrigent à la main avant **Créer**. Les lots sont tous créés, ou aucun si un nom est
pris. L'aperçu propose ensuite toutes les étiquettes ensemble : les publiques puis les clés.

Le nom d'un lot doit être unique parmi les lots actifs : le formulaire le signale pendant la saisie.
Un lot archivé se retrouve avec la case **Afficher les lots archivés** (bouton **Désarchiver le lot**).
Les rangements du stock sont masqués des listes de lots (fenêtre **Lots**,
accueil du front web) : cochez **Afficher les rangements du stock** pour les voir. Dans la fenêtre
**Lots** et sur la page **État des lots** du front web, la case est cochée par défaut pour les rôles
gestion et admin.

À chaque création, l'aperçu propose les étiquettes **publique** et **clé** : imprimez les deux.
Collez la publique à l'extérieur, rangez l'étiquette clé à l'intérieur (ou dans le classeur des
responsables pour les lots sensibles). Tant que le nom déclaré sans badge n'est pas autorisé
(Réglages > Règles du serveur), l'étiquette clé ne sert à rien de plus que la publique : l'aperçu ne
propose alors que la publique (le bouton d'impression directe « clé » reste disponible).Un
rangement du stock n'a que son **étiquette de rangement**, à coller à l'intérieur.

## Étape 7 — Étiqueter le matériel existant (la transition)

C'est l'étape la plus longue. On la fait **lot par lot**, en commençant par les lots opérationnels
(le VPS), puis les sacs, et la réserve en dernier. Pour un sac :

1. **Vider le sac** sur une table et regrouper le matériel par produit **et par date de péremption**.
2. Pour chaque groupe, fenêtre **Stock** (`F6`), onglet **Réception** : type, date de péremption
   (on peut taper `09/2027` ou `0927` pour « fin septembre 2027 »), quantité. Bouton **Créer N
   item(s) et voir les étiquettes**, puis **Imprimer**.
3. **Coller** chaque étiquette sur son objet. Les objets trop petits (un comprimé, un pansement) se
   gèrent par leur contenant : étiquetez la boîte ou le sachet comme un seul item, ou utilisez un
   paquet fermé.
4. Les items créés sont pour l'instant **en stock**. Scannez l'**étiquette clé** du sac : la
   fenêtre Vérif s'ouvre et affiche ce qui est attendu.
5. **Scannez tout** en remettant les objets dans le sac. Chaque item scanné disparaît de la liste
   « À scanner ».
6. Scannez votre badge si besoin et **Valider la vérif**. Le compte rendu indique si le sac est
   complet. Les items sont maintenant **dans le sac**.

Pour un **B+**, faites le sac de soin et le sac O2 séparément, ou ensemble : pendant la vérif du sac de
soin, scannez l'étiquette clé du sac O2, elle s'ajoute à la vérif et chaque item va dans le sac
où il manque.

Pour la **réserve**, même méthode, armoire par armoire ou tiroir par tiroir : réception, étiquettes,
puis vérif du rangement (étiquette clé du tiroir et contenu). Ce qui n'a pas de rangement reste
simplement en stock.

Les **boîtes encore fermées** de la réserve : à la réception, cochez **Paquet fermé** ; une seule
étiquette est imprimée pour la boîte. Les étiquettes individuelles seront imprimées à l'ouverture
(voir [Gérer le stock](gerer-le-stock.md#paquets-fermés)).

**Pendant la transition**, continuez à tenir les fiches papier des lots pas encore passés. Un lot
qui n'a jamais été vérifié apparaît en rouge « jamais vérifié » : c'est la liste de ce qui reste à
faire.

## Étape 8 — Sceller les lots de réserve

Pour la malle catastrophe, une fois sa vérif complète : fenêtre **Lots**, fiche du lot, onglet **Scellé**, numéro du
scellé physique, **Sceller le lot et imprimer les étiquettes**. Rangez l'étiquette d'ouverture dans la
malle, posez le scellé et collez l'étiquette du scellé à côté. La malle reste verte sans vérif jusqu'à la première péremption de son contenu.

## Étape 9 — Les alertes

Activez les notifications web sur le téléphone de chaque utilisateur gestion ou admin (menu **⋯ > Notifications**).
Voir [Administration](administration.md#notifications). Choisissez au moins « stock vide » et « ouverture
d'un lot scellé ».

## Étape 10 — Former les secouristes

Une démonstration de dix minutes suffit, avec la page [Vérifier un lot](verifier-un-lot.md) :

- scanner un sac au poste ou avec son téléphone ;
- **tout scanner**, y compris les périmés qu'on retire et leurs remplaçants ;
- valider avec son badge ;
- au retour d'intervention, faire un **réassort** si on n'a pas le temps d'une vérif complète.

Distribuez les badges, affichez la procédure près du poste. La transition est terminée quand tous les
lots sont verts ou orange et que la réserve a été vérifiée : rangez les fiches papier.

---

## Et ensuite : le rythme de croisière

| Quand | Quoi | Qui |
|---|---|---|
| Avant chaque départ en poste | Vérifier l'état du VPS (vert ?) sur le poste ou le téléphone | chef d'équipe |
| Au retour d'intervention | Réassort ou vérif des sacs utilisés | équipe |
| Chaque mois | Vérif complète des lots opérationnels ; vérifier les lots « bientôt périmés » | logistique |
| À chaque livraison | Réception de la commande, étiquettes, rangement | logistique |
| Chaque trimestre | Vérif de la réserve, tiroir par tiroir | logistique |
| Chaque année | Renouveler les badges qui expirent ; contrôler que les sauvegardes existent | admin |
