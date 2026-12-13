# Vérifier un lot

Une vérif, c'est : **scanner l'étiquette du lot (publique ou clé), scanner tout son contenu, valider
avec son badge.** Le reste de cette page détaille les cas particuliers.

> **La règle d'or : tout scanner.** Ce qui n'est pas scanné est considéré comme absent. Scannez aussi
> les périmés que vous retirez **et** leurs remplaçants : le logiciel comprend tout seul que le neuf
> remplace le périmé.

## Au poste

1. **Scannez l'étiquette** du sac avec la douchette (l'étiquette clé lance la vérif directement). La fenêtre **Vérif** s'ouvre : en haut
   l'état du lot (et de son lot global s'il en a un), puis la liste **À scanner** : chaque produit
   attendu, avec « scannés / attendus ». Les produits en cours de scan
   (orange) sont en haut, le dernier scanné en premier ; puis ceux dont rien n'a été scanné (rouge) ;
   les produits complets (vert) descendent en bas de la liste.
   - Si le type de lot a des **emplacements** (pochette rouge, poche avant…), les produits sont
     regroupés sous un titre par emplacement : on vérifie une pochette après l'autre. Les
     emplacements suivent le même tri que les produits (celui où l'on vient de scanner en haut, puis
     ceux où rien n'est scanné, les complets en bas), l'ordre choisi par le TECH départageant les
     autres. Un emplacement complet se replie sur son titre (cliquez dessus pour le déplier). Même
     chose au téléphone et sur la fiche du lot (emplacements à traiter en haut).
   - Si vous scannez l'étiquette **publique**, la fiche du lot s'affiche avec **Lancer une vérif** :
     cette étiquette compte pour valider. Au poste, la scanner **deux fois de suite** lance
     directement la vérif. Une vérif lancée sans avoir scanné d'étiquette (depuis la
     liste des lots, ou par le premier objet scanné) demande d'en scanner une avant de valider.
2. **Scannez chaque objet.** Il apparaît dans la **pile de scans** (colonne de droite) et disparaît de
   la liste « À scanner ».
   - Un **périmé** fait biper la douchette (LED orange) et s'affiche en rouge « PÉRIMÉ ». Si le lot a
     déjà son compte de ce produit non périmé, le poste vous dit de le **retirer du lot et le jeter** :
     la vérif reste complète. Sinon il est à remplacer : jetez-le dès que son remplaçant (scanné lui
     aussi) est dans le lot.
   - Un **code inconnu** s'affiche en rouge.
   - Un objet scanné deux fois est ignoré (simple mention « déjà scanné »).
   - **Annuler le dernier scan** retire le dernier objet de la pile ; la croix ✕ retire une ligne.
3. **Valider la vérif.** Survoler le bouton vert rappelle ce qu'il fait ou ce qui manque pour valider.
   Si vous n'êtes pas connecté, le poste demande votre **badge** (et votre PIN
   si vous en avez un). Si le TECH l'a autorisé, vous pouvez aussi saisir votre nom et
   **Continuer sans badge** (il faut alors avoir scanné l'étiquette clé du lot). Sans badge, le bouton
   **Se connecter avec nom, prénom et PIN** de la pile de scans connecte aussi, si vous avez un code PIN.
   Le compte rendu s'affiche :
   - **✔ VÉRIF ENREGISTRÉE : LOT COMPLET** : tout va bien ;
   - **✘ INCOMPLET** : la liste de ce qui manque, des périmés restés dans le lot, des objets attendus
     mais non scannés. Complétez depuis le stock et refaites une vérif, ou signalez-le à la
     logistique (elle a peut-être déjà reçu une notification).

La fenêtre **Lots** (menu Fenêtres) liste tous les lots avec leur état ; un clic ouvre la fiche, avec
**Lancer une vérif**.

Le voyant **● N lots à traiter** de la barre de menu compte les lots incomplets, jamais vérifiés, avec
des périmés ou en vérif recommandée (rouge s'il y en a un incomplet ou périmé, orange s'il ne reste
que des vérifs recommandées). Un clic ouvre la fenêtre Lots sur ces lots seulement.

### Utiliser le poste au clavier

Tout se fait sans souris :

| Touche | Effet |
|---|---|
| `F1` à `F4` | Pile de scans, Lots, Départs, Téléphone-douchette |
| `F5` à `F12` | mode gestion (rôle gestion ou admin) : Gestion de la TECH, Stock, Objets, Types de lots, Réception, Éditeur d'étiquettes (admin), Signalements, Réglages (admin) |
| `Ctrl+G` | passer du mode normal au mode gestion, et inversement (rôle gestion ou admin) |
| `Ctrl+K` | « Aller à… » : un lot, un type, un objet, une fenêtre ou une action |
| `Ctrl+1`, `Ctrl+2`… | choisir l'onglet d'une fenêtre à onglets |
| `Alt` + lettre soulignée | actionner le bouton (ex. `Alt+V` pour **Valider la vérif** si le V est souligné) |
| `Ctrl+F11` | plein écran : une seule fenêtre visible, sur tout l'écran |
| `Ctrl+Tab` | passer à la fenêtre suivante |
| `Ctrl+W` | fermer la fenêtre active |
| `Ctrl+Espace` | remettre les fenêtres en place (disposition par défaut, sort du plein écran ; en mode gestion, état des lots en haut et tableau de bord en bas) |
| `Super+L` | se déconnecter (touche Windows + L) |
| flèches, `Entrée`, `Espace` | se déplacer dans la fenêtre et valider l'élément choisi |

La touche d'une fenêtre déjà au premier plan la ferme. Les raccourcis sont rappelés dans les menus
**Fenêtres** et **Gestion**. Sur un clavier français, seul le `Alt` de gauche sert aux boutons : `Alt Gr`
tape toujours `@`, `#` ou `{`.

## Au téléphone

1. Ouvrez l'appareil photo et **scannez l'étiquette clé** du sac : la **fiche du lot** s'ouvre
   (état de la vérif, contenu, emplacement de l'étiquette clé). Touchez **Faire la vérif** (tout en bas, avec
   « Une vérif est nécessaire » dessous si le lot est orange ou rouge) : le
   lecteur s'ouvre sur ce lot, étiquette clé déjà scannée (autorisez la caméra la première fois).
2. **Scannez votre badge** si ce n'est pas déjà fait (le téléphone s'en souvient). Saisissez votre PIN
   si demandé. Si le TECH l'a autorisé, vous pouvez à la place toucher **Non connecté** et
   indiquer votre nom.
   Une fois connecté, une fenêtre rappelle la vérif en 3 points (scanner tout le contenu en suivant
   la liste, monter le son pour entendre le bip, scanner le même lot à plusieurs, chacun avec son téléphone). Cochez **Ne plus afficher ce
   message** pour ne plus la voir : un admin peut la faire réapparaître depuis le poste
   (fenêtre **Utilisateurs** > **Réglages du web**), et vous dans les réglages ⚙.
3. **Scannez chaque objet.** Onglets en bas : **À scanner** (ce qui reste, par produit : en cours en
   haut, rien de scanné ensuite, complets en bas ; connecté en administrateur, touchez un produit
   pour déplier les codes de ses objets, les périmés en rouge),
   **Scannés** (rôles gestion et admin seulement, avec « Annuler le dernier » et « Vider la liste » ;
   tout le monde a le bouton ↶ pour annuler le dernier scan, ou Ctrl+Z sur un ordinateur). Ce qui
   reste à scanner est en gris, pas en rouge, et **Valider** ne passe au vert que quand tout est
   scanné. Un objet pris dans un autre lot le dit : « Pris dans X : il est compté ici, X en aura un de
   moins ». Un périmé ou un code inconnu fait clignoter l'écran en rouge, biper et vibrer.
   La ligne d'information sous la caméra dit ce qui vient d'être scanné (badge, objet…). Au début de la
   vérif, elle donne le nom du lot et « L'étiquette est scannée » (ou l'étiquette à scanner), pas
   l'état passé du lot : on est en train de le vérifier.
4. **Valider la vérif.** Si l'étiquette du lot n'a pas été scannée, une fenêtre demande de la
   scanner (« Scannez l'étiquette de Sac PSE A ») et se ferme d'elle-même dès qu'elle l'est. Le
   compte rendu s'affiche, et le lot est désélectionné : il n'apparaît plus « en cours » dans l'état
   des lots.

**Quitter cette vérif** (menu **⋯**) abandonne la vérif sans rien enregistrer et revient à l'accueil.
Les réglages ⚙ et la déconnexion sont sur l'accueil (ou touchez votre prénom en haut).

La caméra occupe tout l'écran. En haut, une **île** noire : petite tant qu'aucun lot n'est scanné (elle
montre aussi en passant ce que vous venez de scanner), elle grandit jusqu'à la fiche du lot quand vous
scannez son étiquette. **Faire la vérif** range la fiche dans l'île, qui reste en haut avec le lot en
cours et sa progression ; touchez-la pour l'ouvrir : progression de chaque pochette, ou, dans un lot qui
en contient d'autres (VPS), la progression du lot qui le contient et les lots où passer (**Revenir à…**
valide le lot en cours en partant, comme en scannant l'étiquette d'un autre lot).

En bas, un **tiroir** monte avec la liste de ce qu'il faut scanner. Faites-le glisser par sa poignée (ou
par le scan actuel) : tout en bas, il ne montre que le scan actuel (le type, combien sur combien, sa
pochette et la progression du lot) ; au milieu, il prend un tiers de l'écran et laisse la place à la
caméra ; en haut, deux tiers. Touchez la poignée pour le replier ou le déplier. La hauteur choisie est
gardée sur le téléphone. La flèche **‹** en haut à gauche revient en arrière (la fiche d'où la vérif est
partie, ou l'accueil).

Avec **Réduire la caméra pendant le scan** cochée dans les réglages ⚙ (décochée par défaut), le bouton
**↘** réduit la caméra en vignette dans un coin, comme pendant un appel vidéo : la liste prend tout l'écran
et le scan continue. Touchez la vignette pour la remettre en haut.

La liste en cours est conservée si la page se recharge ou si le téléphone se met en veille. Après
**20 minutes sans scan**, une vérif en cours est oubliée au rechargement de la page ou à l'ouverture
d'une étiquette avec l'appareil photo : on ne retombe pas sur une vérif commencée une heure plus tôt.
Le menu **⋯** permet de saisir un code à la main, de changer de lot ou de se déconnecter.

### Fiches des lots et des objets

Une étiquette scannée avec l'appareil photo du téléphone (hors du lecteur QRProtec) ouvre une fiche,
sans caméra :

- **étiquette publique d'un sac** : fiche du lot, avec son état et la date de la dernière vérif
  dans la case de couleur (« ✔ Vérifié (hier à 19:42) »), la prochaine péremption, son contenu
  (sous-lot par sous-lot) et l'emplacement de son étiquette clé. Pour les secouristes et les chefs,
  le contenu est replié sous **Contenu** quand tout est valide (touchez-le pour le déplier) ; les
  rôles gestion et admin voient en plus le détail (qui a vérifié, prochaine révision, lot global,
  raison d'une vérif recommandée). Le petit bouton **📄 Fiche PDF** en haut imprime la fiche
  d'inventaire. **Faire la vérif**, en bas de l'écran, ouvre le lecteur ; juste dessous, **Partir avec
  ce lot** et **J'ai utilisé du matériel de ce lot**.
- **étiquette clé** : la même fiche, étiquette clé déjà scannée.
- **étiquette d'un objet** : produit, péremption, état et **dernier emplacement connu** (le lot où il
  est, ou celui qu'il a quitté s'il a été utilisé, sorti ou signalé disparu). **Faire la vérif**
  lance la vérif de ce lot. Pendant une vérif, un bouton ajoute l'objet aux scans en cours.

Dans une fiche, les lots et les objets sont cliquables : touchez un sous-lot, le lot global ou un objet
du contenu pour ouvrir sa fiche. Le bouton retour du téléphone revient à la fiche précédente.

### Page d'accueil

L'adresse du site (ou le scan de votre carte avec l'appareil photo) ouvre la **page d'accueil** :

- **Se connecter** (en haut à droite) ouvre une grande fenêtre « Scannez votre carte » : montrez le QR
  code de votre carte à la caméra, ou touchez « Pas de carte ? Connexion avec nom et prénom ». La même
  fenêtre s'ouvre quand vous validez une vérif sans être connecté : il faut une carte de connexion (ou
  son nom et son code), on ne participe plus sans compte.
- **Vérifier un sac**, pour tout le monde : la caméra s'ouvre, « Scannez l'étiquette du sac à vérifier »,
  et la fiche du sac s'ouvre : son état dit s'il faut le vérifier (« Une vérif est nécessaire »). **Faire
  la vérif** la lance, avec la connexion et l'explication. Un lot scellé intact n'a pas de bouton de
  vérif : on ne le vérifie jamais tant que son scellé n'a pas été ouvert.
- **Scanner** (gestion et admin seulement) : l'écran de scan universel, caméra prête (fiche d'un objet ou
  d'un lot, vérif, réassort…). La flèche ‹ en haut à gauche y ramène.
- **Suivi des vérifs** : les vérifs **en cours, en direct** (lot, qui vérifie, objets scannés,
  reste à scanner) et les **dernières vérifs** enregistrées. Touchez une vérif terminée pour son
  compte rendu (chaque sous-lot vérifié sous son lot, avec son état), d'où les noms de lots ouvrent
  leur fiche. Pratique pour le chef de poste qui veut
  confirmer que ses équipiers ont fait leur vérif. Badge demandé. Une vérif faite sans réseau est
  datée à l'heure de ses scans ; l'heure où le serveur l'a reçue est donnée à côté (« 📶 Faite hors
  connexion · reçue par le serveur le … »).
- **Départ en poste**, en grand sur la deuxième ligne (pour un poste de secours) : les départs en cours, en
  direct, et **Créer un départ**. Un départ suit six étapes (matériel, vérifs, réassort, départ, réassort
  noté en poste, retour) et se fait à plusieurs : voir [Départs en poste](gerer-le-stock.md#départs-en-poste).
- En larges boutons de même taille **État des lots** (tous les lots et leur état ; toucher un lot l'ouvre) et **Signalements**, puis tout en bas **Gestion de la TECH** (tâches, état des stocks, prévisions) : rôles gestion et admin seulement, cachée pour les autres (et sans connexion). Les mots « lot global », « sous-lot », « sans rangement » ne s'affichent qu'à la gestion et aux admins.
- **?** (en haut, à côté de ⚙) : la page **Aide**, l'aide du secouriste en une page : vérifier
  un sac, les couleurs, départ en poste, signaler un problème, se connecter, le son.
- ⚙ : vos réglages, une fois connecté : **code PIN** (le choisir, le changer avec l'ancien, ou le
  supprimer s'il n'est pas obligatoire : jamais pour un admin, ni quand le TECH l'a imposé ; case
  **Demander aussi le code après la carte** : décochée, la carte suffit et le code sert seulement à se connecter sans carte, avec son nom), puis
  les notifications pour ceux qui peuvent en recevoir.

Une vérif commencée au téléphone apparaît dans le **Suivi des vérifs** dès le premier scan, et y
reste affichée quelques minutes une fois validée.

## Vérif d'un lot qui a des sous-lots : où va un objet ?

La vérif d'un lot qui a des sous-lots se fait **en cascade**, un lot à la fois (voir « Vérif en
cascade » plus bas). Dans le lot où vous êtes :

- Un objet **déjà rangé dans un des lots de la vérif** y reste : on l'a trouvé là.
- Un objet **venu du stock** va dans le dernier lot dont vous avez scanné l'étiquette (publique ou
  clé), ou dans un de ses sous-lots qui en attend encore. Scannez donc l'étiquette du sous-lot devant
  lequel vous êtes avant d'y ranger des objets du stock. Le sous-lot en cours est rappelé par 📍.
- Un objet **d'un autre sous-lot** (ex : un objet de l'armoire 2 pendant la vérif de l'armoire 1) est
  déplacé dans le lot vérifié. Si vous l'avez trouvé dans l'armoire 2, scannez l'étiquette
  (publique ou clé) de l'armoire 2 : elle s'ajoute à la vérif, et l'objet y reste.
- Pour valider, il faut avoir scanné **l'étiquette (publique ou clé) d'au moins un lot de la vérif**,
  d'un de ses sous-lots ou du lot qui le contient : c'est ce qui montre que la vérif est bien celle
  de ce lot et pas d'un autre. L'étiquette du scellé d'un sous-lot compte aussi. L'étiquette clé
  n'est plus exigée quand on est identifié (badge, ou nom et PIN) ; elle ne l'est que sans badge,
  sous un nom déclaré, si le serveur le permet (une seule suffit alors, celle de n'importe quel lot
  de la vérif).
- Sans vérif en cours et sans rien dans la liste des scans, scanner l'étiquette d'un objet ou d'un lot
  dans le scanner ouvre sa **fiche** en grand, comme le lien ouvert avec l'appareil photo du
  téléphone. **Faire la vérif** y commence la vérif du lot (pour un objet, celle du lot où il est
  rangé, avec l'objet déjà compté comme scanné).

## Vérifier à plusieurs

Plusieurs personnes peuvent faire la même vérif en même temps, chacune avec son téléphone (badge
demandé pour rejoindre) :

- depuis le **Suivi des vérifs**, **👥 Rejoindre cette vérif** sur une vérif en cours ;
- ou automatiquement depuis le scanner : si quelqu'un vérifie déjà le même lot, ou un autre
  sous-lot du même lot parent, votre vérif rejoint la sienne (« 👥 Vérif commune avec … »). La vérif
  commune couvre les sous-lots que chacun vérifie, pas tout le lot parent.

Si vous rejoignez une vérif de plusieurs sous-lots sans avoir rien scanné, le bandeau demande où vous
êtes : choisissez le sous-lot, ou scannez son étiquette.

Les scans de chacun s'ajoutent à la vérif commune : tout le monde voit les mêmes objets « À scanner »,
et l'onglet **Scannés** indique qui a scanné quoi. Un petit bandeau 👥 sous les informations liste
les participants (✔ : a validé sa partie). Pas besoin de rescanner l'étiquette du lot :
celle scannée par un autre participant suffit.

Tant que d'autres participants sont connectés, **Valider** ne valide que **votre partie** (« Valider
ma partie de la vérif » sous le bouton). Le dernier qui valide envoie la vérif : le compte rendu
s'affiche chez tout le monde et tous les participants sont enregistrés sur la vérif. Si les autres
ont fermé leur page, le compte rendu part dès que ceux qui restent ont tous validé. Scanner un objet
après avoir validé sa partie la « dé-valide ». **Quitter** dans le bandeau reprend la vérif seul, sans être rejoint automatiquement ensuite.

**Sans compte.** Plus personne ne se déclare invité soi-même : pour valider, il faut être connecté
(carte de connexion, ou nom et code). Un téléphone qui a rejoint une vérif sans rien scanner et qui
s'est fermé disparaît des participants ; il ne reste pas en « Non connecté » pendant 15 minutes.

La vérif est sur le serveur, partagée, dès qu'elle commence : premier objet scanné, étiquette clé du
lot, ou **Lancer une vérif** depuis la fiche du lot. Une vérif dont tous les téléphones sont fermés
depuis 15 minutes est **abandonnée**, sauf si tout ce qui était attendu a été scanné ou si au moins
une personne a validé sa partie : elle est alors enregistrée telle quelle, au nom de ceux qui y ont
participé.

## Utiliser son téléphone comme douchette du poste

Pratique quand la douchette est déchargée, ou pour scanner dans le véhicule pendant que le poste
reste au local :

1. Au poste : menu **Douchette > Téléphone comme douchette…**, **Créer une session** : un QR code
   s'affiche.
2. Scannez-le avec l'appareil photo du téléphone : la page de scan s'ouvre.
3. Tout ce que le téléphone scanne arrive dans la pile du poste, comme avec la douchette. Les erreurs
   (périmé, code inconnu) font aussi clignoter et vibrer le téléphone.

Si le téléphone reste déconnecté plus de 5 minutes (réglable), la session se ferme : créez un nouveau
QR code.

Pour quitter la page de scan du téléphone, touchez **← Accueil** en haut ou **Quitter** dans la barre
de connexion, même quand la connexion est perdue. Si le serveur est injoignable (Wi-Fi coupé), la page
le dit : **Réessayer** une fois le réseau revenu, ou fermez la page.

## Objets à tâches (étiquette de tâches)

Certains objets ont des tâches à faire à chaque vérif (ex : DAE : voyant vert allumé, électrodes dans
leur date). Leur étiquette de tâches porte la liste. Quand vous la scannez (ou l'étiquette d'objet du
même objet), la douchette clignote en **bleu** avec un bip différent, l'écran clignote en bleu et une
fenêtre s'ouvre avec le nom de l'objet et ses tâches à cocher :

- cochez **toutes** les tâches puis **Valider** : l'objet est compté comme vu ;
- **Annuler** (ou scanner autre chose) : l'objet n'est **pas** compté. Rescannez-le pour reprendre
  ses tâches.

Au poste, un objet à tâches scanné **avant** de lancer la vérif en fait partie : s'il est validé, il
compte dans son lot ; sinon sa fenêtre de tâches se rouvre au lancement de la vérif.

Au poste, le **TECH** peut scanner deux fois de suite l'étiquette de tâches pour valider toutes
les tâches d'un coup. Sur le téléphone, les tâches se cochent toujours une à une.

Objet à tâches **périmé ou désactivé** (à remplacer) : sur le téléphone, sa fiche (péremption, ou
motif, date et auteur de la désactivation) s'affiche d'abord, puis **Voir les tâches** ouvre ses
tâches. Au poste, l'écran clignote en rouge, sans fenêtre de tâches : l'objet compte comme un
périmé, à remplacer.

## Objets comptés : « Combien de … ? »

Les sucres, gobelets ou piles n'ont pas d'étiquette chacun : le lot a une **étiquette de comptage**
« Combien de … ? » par emplacement (la pochette sucre peut demander les sucres et les gobelets à la fois).

1. Scannez l'étiquette de comptage (ou touchez la ligne « Combien de … ? » dans la liste, ou **Compter** au
   poste) : le compteur s'ouvre.
2. Comptez, puis réglez le nombre avec − et + ou tapez-le. La valeur proposée est le compte de la vérif
   d'avant (0 s'il n'a jamais été compté, par exemple à la mise en place du lot). Le **minimum attendu** est écrit dessous, en rouge tant qu'il n'est pas atteint.
3. **Valider** : la ligne passe au vert si le minimum est atteint, à l'orange sinon (le lot sera incomplet).
   Recompter remplace le compte.

Un objet compté qui n'a pas été compté manque, comme une case non cochée.

**Boîte à ouvrir de temps en temps** (boîte de piles de rechange) : dans la vérif en cascade, elle
s'affiche « Scannez son étiquette sans l'ouvrir ». Scannez son étiquette de l'extérieur : elle est vérifiée
sans y entrer, comme un scellé. Quand elle est à ouvrir (échéance passée ou jamais ouverte), la ligne dit
« À ouvrir cette fois » : entrez-y et vérifiez son contenu.

## Il manque du matériel : l'écran de réassort (téléphone)

Sur le téléphone, **Valider la vérif** quand il manque des objets n'enregistre pas tout de suite un
lot incomplet : un écran de réassort s'ouvre.

1. **La liste de courses** : ce qui manque, par type (« 2 × Sérum physiologique »), avec en dessous
   le rangement du stock où en prendre (celui dont le matériel périme le plus tôt d'abord, puis les
   autres). La **loupe** 🔍 dit où se trouve ce rangement (la pièce, l'armoire…). Cochez les cases
   au fur et à mesure en prenant le matériel : ce n'est qu'un aide-mémoire, rien n'est enregistré
   au stock. À plusieurs sur la même vérif, tout le monde voit les mêmes cases cochées.
2. **J'ai tout le réassort** (même si tout n'est pas coché) : retour au lecteur. Scannez chaque
   objet en le mettant dans le lot. Les objets sans étiquette (gobelets…) se cochent dans la liste en les
   sortant du stock, puis à nouveau dans le lot en les y rangeant. Les objets comptés (sucres…) se
   recomptent avec leur étiquette « Combien de … ? » une fois rangés.
3. **Valider la vérif** : s'il ne manque plus rien, le lot est **complet**. Sinon la liste se rouvre
   avec ce qui reste.

Le petit bouton rouge **Valider la vérif incomplète** enregistre la vérif telle quelle, à tout
moment : ce qui n'est pas scanné passe manquant.

**Vérif en cascade** (B+, VPS…) : pour un sous-lot incomplet, **Faire le réassort à la fin de la
vérif de B+** le laisse de côté (« réassort à la fin », ses scans sont gardés). En validant le lot
global, une seule liste regroupe tout ce qui manque dans ces lots : un seul passage au stock. Au
scan, chaque objet venu du stock va d'office dans le lot qui en manque, et l'écran dit lequel
(« À mettre dans Sac de soin ») ; vous pouvez aussi scanner l'étiquette d'un lot pour choisir.
Pour repartir avec seulement votre sous-lot pendant que les autres continuent, touchez-le, faites
son réassort tout de suite, puis **Quitter la vérif**. En quittant une vérif avec des lots « réassort
à la fin », le téléphone propose de les valider incomplets.

Au poste, le TECH renseigne **Où trouver ce rangement** dans la fiche de chaque rangement (Gestion
des lots). Il peut aussi cocher **Réserve** : ce rangement, et tout ce qu'il contient, n'est pas
proposé tant qu'un autre rangement a l'objet, pour que les secouristes prennent d'abord ailleurs.
S'il n'en reste plus que dans la réserve, elle est proposée (« · réserve » après son nom).

## Noter le réassort en poste

Pendant le poste, chacun note ce qu'il prend dans un lot, au lieu d'essayer de s'en souvenir à la fin.
La liste est **partagée** : tous les secouristes connectés voient la même, mise à jour en direct sur
les téléphones et au poste.

- **Noter le réassort** (fiche du lot, au téléphone ou au poste, fenêtre **Lots** ; au téléphone, toucher
  aussi la liste orange « Réassort à faire » de la fiche) : un écran en plein écran liste le matériel le
  plus utilisé dans ce lot en haut (calculé par le serveur au démarrage puis chaque jour, d'après
  l'année passée), puis le reste du matériel prévu ; + et − sur chaque ligne, qui changent tout de suite.
  Ce qui est déjà noté est en tête à l'ouverture ; ce qu'on note pendant l'écran reste à sa place, pour enchaîner les +, et remonte à la prochaine ouverture. Un autre objet se trouve par la recherche. Il faut être connecté. Le **−** ne sert qu'à corriger une erreur de saisie : il n'annule que vos propres ajouts des 5 dernières minutes. Pour retirer du matériel remis dans le lot, faites le réassort (scan). La gestion et les admins peuvent toujours retirer, après confirmation quand le − serait grisé pour un secouriste.
- Le lot passe en **orange « Réassort à faire »** tant que la liste n'est pas vide. Un état rouge
  (incomplet, vérif nécessaire…) l'emporte toujours : il demande une vérif complète.
- À la fin du poste, **Faire le réassort** (à côté de **Lancer une vérif**) ouvre la **liste de courses**
  du matériel noté (où le trouver dans le stock, cases à cocher), comme après une vérif incomplète ;
  **J'ai tout le réassort**, puis scannez chaque objet remis dans le lot et **Valider le réassort**. Au
  poste, l'écran de scan s'ouvre directement avec la liste notée. Les objets notés sont retirés de
  l'inventaire, les nouveaux comptés dans le lot. Un objet scanné qui n'était pas noté est ajouté
  normalement. Ce qui n'a pas pu être remis reste sur la liste (le lot passe rouge s'il lui manque
  quelque chose).
- **Le réassort n'est pas une vérif : on ne scanne que ce qu'on ajoute.** Sur le téléphone, la liste
  en bas de l'écran ne montre que ce qu'il reste à ranger, rangé par pochette (rouge : rien de rangé,
  orange : en partie), avec un lien vers la liste de courses. À chaque scan, le téléphone dit en grand
  **Ajouté au lot** (« Réassort : 1 / 2 Compresses ») ou **Déjà dans le lot** : l'objet y était (scanné
  par erreur ou en passant), on reste en réassort, il est seulement noté vu et ne compte pas ; le
  serveur ne le retire jamais comme utilisé (c'est forcément un autre qui a servi).
- **Même en scannant tout le lot, le réassort reste un réassort** sur le téléphone : pour une vérif
  complète, lancez **Faire la vérif**. Au poste, le bandeau du réassort compte encore les items déjà
  dans le lot et propose **Valider la vérif (lot complet)** quand plus rien n'est attendu.
- Le réassort n'est jamais une vérif en cascade : celui d'un sac du VPS ou d'un B+ s'ouvre sur ce lot
  seul, sans passer par le lot global, et chaque objet scanné va de lui-même dans le sac où il
  manque. Une fois le réassort validé (ou **← Quitter le réassort**), le téléphone quitte la vérif et
  revient à la fiche du lot (ou au départ d'où il a été lancé), jamais au lot parent.
- Au début du réassort, une explication en 3 pages (son, liste de courses, scan) remplace celle de la
  vérif. **Ne plus afficher ces explications** la masque sans toucher à celle de la vérif ; les deux
  se réaffichent dans ⚙ Réglages (**Explication de la vérif**, **Explication du réassort**).
- Un réassort ne demande jamais de vérif complète : en urgence, le lot repart. Qu'il redevienne vert
  ou passe en vérif recommandée dépend du réglage **Réassort : vérif recommandée pour les suivants**
  et du crédit de confiance (plus on a réassorti d'objets depuis la dernière vérif complète, moins le
  compte est fiable).
- **Vérif en cours** : la fiche du lot l'indique (« Vérif en cours (Jeanne) »). Pendant ce temps, pas
  de réassort ni de note : la vérif s'en charge. Une vérif incomplète remplace la liste par ce qui
  manque vraiment ; une vérif complète la vide.
- **Retour de poste** : l'étape **Retour** du départ reprend la liste de réassort de chaque lot pris,
  avec **Faire le réassort** pour chacun.
- Les réassorts apparaissent dans **Vérifs récentes**, avec leur résumé.

La gestion et les admins ont aussi **Vérif nécessaire** sur la fiche : le lot passe rouge jusqu'à une
vérif complète, la seule à pouvoir la retirer (même pour un admin). La fiche dit qui l'a demandée et quand. Les sous-lots scellés ne passent pas en rouge avec leur parent : ils
sont scellés. Leur demande se fait seulement depuis leur propre fiche, où le bouton rappelle que le lot est scellé.
Le bouton **Vérif recommandée** (lot utilisé) ne leur est montré que si le réglage
**Bouton « Vérif recommandée » sur les fiches (gestion et admin)** est coché (Règles du serveur).

## Réassort : ajouter du matériel sans tout vérifier

Au retour d'intervention, quand on remet dans le sac ce qui a été utilisé :

- **Au poste** : scannez les objets ajoutés, puis l'**étiquette clé** du sac, puis **Ajouter au
  lot … (réassort)** dans la pile de scans. Pendant une vérif où vous n'avez scanné que des objets
  nouveaux, un bouton orange **Ajouter N objet(s) au lot – réassort, sans vérif** fait la même chose.
- **Au téléphone** : scannez l'étiquette clé, les objets ajoutés, puis **Ajouter au lot
  (réassort)**.

Le reste du contenu du sac n'est pas touché. Le sac passe **orange** « vérif recommandée », avec le
nombre d'objets ajoutés, la date et votre nom, jusqu'à la prochaine vérif complète.

## Vérif en cascade : un lot qui contient des lots (VPS, armoires)

**Quels lots ?** Ceux dont le type a la case **Se vérifie en entier** (poste, Gestion des lots > type de
lot), cochée par exemple pour le VPS, qui part et rentre en bloc : scanner une de ses armoires ou un de
ses sacs lance la vérif de tout le VPS. Décochée (le B+, simple raccourci pour un sac de soin et un sac
O2) : scanner un sac lance la vérif de ce sac seul, sans jamais parler du B+ ; l'état du B+ reste celui de
ses sacs dans l'État des lots. La case est cochée d'office pour les types « Pris sans scanner au départ ».

On ne vérifie jamais tout un VPS d'un coup : on fait un lot, puis une armoire, puis le suivant. La
vérif suit donc l'arborescence des lots.

1. Lancez la vérif du **VPS** (étiquette clé, ou **Lancer une vérif** sur sa fiche). L'écran liste ses
   sous-lots : Armoire 1, Armoire 2, Lot accouchement… avec leur état actuel, et en dessous ce que le
   VPS contient directement.
2. Scannez l'étiquette (publique ou clé) de l'**Armoire 1**, ou touchez sa ligne : vous **entrez**
   dedans. Le chemin (VPS 1 › Armoire 1) est rappelé en haut. Scanner directement un objet de l'armoire
   y entre aussi.
3. Dans l'armoire, scannez un **sac de soin** : vous entrez dans le sac, vous faites sa vérif, puis
   **Valider Sac de soin** : il est enregistré tout de suite et vous revenez dans l'Armoire 1, où il
   est en **vert** (rouge s'il manque quelque chose).
4. **Valider Armoire 1** : retour au VPS, l'armoire est verte. Passez à l'armoire 2, etc.
5. Les **lots scellés** : scannez l'étiquette de leur scellé, ils sont comptés vérifiés sans les ouvrir.
6. À la fin, au niveau du VPS : **Valider VPS 1 et terminer** (ou **Terminer la vérif** si le VPS ne
   contient que des lots). La fenêtre Vérif se ferme d'elle-même quand il n'y a pas de compte rendu à lire.

Chaque lot validé est une vérif à part, enregistrée dès sa validation : si vous vous arrêtez au milieu,
les armoires faites restent faites. Un lot où vous n'êtes pas entré n'est pas touché (pas de
« manquants » pour une armoire que vous n'avez pas ouverte). Un objet d'un lot déjà validé pendant
cette vérif est refusé (« Déjà vérifié ») : rentrez dans le lot (touchez sa ligne) pour le refaire.
**← Retour** (« ← Stock », « ← Armoire 1 »…) remonte d'un niveau en validant le lot où vous êtes : vert
s'il est complet, rouge (incomplet, les non scannés passent manquants) sinon. Si rien n'y a été scanné,
il remonte sans rien enregistrer (un lot vert rouvert pour le refaire redevient vert). Dans la liste, un lot pas encore validé reste gris ; son état d'avant
la vérif est affiché en pastille de couleur après « état actuel ».

**Changer de lot** : on passe à un autre lot en scannant son **étiquette** (ou son scellé). Un objet
scanné compte toujours dans le lot où vous êtes, là où vous l'avez trouvé, même si la base le croyait
rangé ailleurs dans le VPS : il y sera déplacé à la validation (« rangé dans Armoire 2, compté dans
Armoire 1 »). C'est ainsi qu'on corrige un objet rangé dans la mauvaise armoire, ou qu'on remet dans un
sac une compresse prise dans la réserve. Seule exception : un objet d'un lot contenu dans celui où vous
êtes (un sac de l'armoire, un sac quand vous êtes au niveau du VPS) vous fait entrer dans ce lot.

**Objet pris dans un autre lot** : un objet rangé dans un autre lot du VPS (pas un rangement du stock),
déjà validé ou non, est signalé en orange au scan (« ⚠ Pris dans Sac O2 : la compresse était rangée dans
Sac O2, validé à 14:32. Elle est comptée ici et sera retirée de Sac O2 »), avec ce qui manquera dans ce
lot s'il n'a plus son compte sans elle. Avant de valider le lot où vous êtes, une fenêtre « Sac O2 ne
sera plus complet » le redit : remettez l'objet à sa place et annulez son scan, ou validez quand même.
Un lot déjà validé de la vérif passe alors en rouge (« plus complet : 1 × Compresse pris pour Sac de
soin ») dans la liste et dans le compte rendu de fin de vérif.

**Validation automatique** : quand le lot où vous êtes est complet (plus rien d'attendu à scanner) et
que vous scannez l'étiquette ou le scellé d'un autre lot (ex : l'étiquette de l'armoire 2 alors que
l'armoire 1 est complète), le lot complet est validé tout seul (« ✔ Armoire 1 complet : validé
automatiquement ») et vous entrez dans l'autre. Un lot incomplet n'est jamais validé tout seul.

**Quitter un lot incomplet** : si vous avez déjà scanné des objets dans le lot où vous êtes et que vous
scannez l'étiquette d'un autre lot, une fenêtre « Passer à Armoire 2 ? » donne trois choix :

- **Valider Armoire 1 incomplet** : les objets pas encore scannés passent manquants, puis vous entrez
  dans l'armoire 2 ;
- **Passer sans valider** : l'armoire 1 reste à faire, ses scans sont gardés pour quand vous y
  reviendrez ;
- **Rester dans Armoire 1** : vous continuez l'armoire 1.

Si vous ne voyez pas la fenêtre et scannez autre chose, cela vaut « Passer sans valider ». Sans scan
dans le lot où vous êtes (ou si un autre secouriste y travaille, au téléphone), on passe à l'autre lot
sans question.

Lancer la vérif d'un sous-lot (l'armoire 1, ou un sac via son étiquette clé) ouvre la même vue,
directement dans ce sous-lot : on voit où il est dans le VPS.

**Kit à scellé obligatoire** (ex : kit accouchement) dont vous lancez la vérif : une fois validé
complet, la vérif s'arrête là, sur le compte rendu, sans revenir au VPS. Au poste, un compte gestion
ou admin y trouve le bouton **Sceller** pour poser le nouveau scellé tout de suite.

**Une seule étiquette clé** suffit pour tout le VPS : celle de n'importe quel lot de la cascade
(celle d'une armoire permet de valider le sac qu'elle contient, et inversement).

### À plusieurs dans le même VPS

Si Julien vérifie l'armoire 1 et Camille l'armoire 2, ils font **la même vérif du VPS** (vérif
commune, voir « Vérifier à plusieurs ») :

- chacun voit où est l'autre (📍 Armoire 1, 📍 Armoire 2) et l'armoire de l'autre apparaît « En cours
  · Julien » ;
- quand Julien valide l'armoire 1, elle passe « Validé par Julien » chez Camille aussi ;
- Camille n'a pas besoin de scanner une clé si Julien en a déjà scanné une ;
- une même personne n'apparaît qu'une fois, même si elle a la vérif ouverte sur deux téléphones ou deux
  onglets (ex : étiquette clé ouverte avec l'appareil photo, qui ouvre un nouvel onglet) ;
- **Terminer** (ou valider le VPS) fait sortir de la vérif commune ; les autres continuent. Quand le dernier
  participant encore connecté termine, la vérif passe « Terminée » dans le **Suivi des vérifs**, avec le
  nombre de lots validés.

### Vérif partielle

Si un lot est incomplet (il manque des masques O2), **Vérif partielle** dans ce lot ajoute les objets
scannés en réassort (il passe orange), sans déclarer manquant le reste de son contenu.

## Fiche papier du lot (PDF)

Pour vérifier un lot sur papier, ouvrez sa fiche au téléphone (scan d'une de ses étiquettes ou liste
**État des lots** de la page d'accueil) et touchez **📄 Fiche PDF** (gestion et admin). La fiche, au
format A4, liste les types d'objets attendus **par emplacement** (dans l'ordre choisi par le TECH), avec la quantité attendue et
des cases à remplir (quantité trouvée, péremption la plus proche, OK), puis « Vérifié le / Par /
Signature » et une zone de remarques. Les objets non périssables ont la case péremption grisée.

Un lot global (un B+) donne **une page par sous-lot** : la première page liste les sous-lots et le
numéro de leur page. Depuis un sous-lot, **Fiche du lot global en PDF** imprime tout le lot global.
Un lot trop long continue sur une page « suite ». La fiche ne contient aucune clé : elle peut être
imprimée et laissée dans le lot.

## Marquer un lot comme utilisé

Vous avez pris du matériel dans un lot sans faire de vérif ? Sur la fiche du lot au téléphone, **J'ai
utilisé du matériel de ce lot** (sous **Faire la vérif**) ; au poste, fenêtre **Lots**, **Marquer ce lot comme
utilisé (demander une vérif)**. Le lot (et ses sous-lots) passe
en orange « Vérif recommandée, lot utilisé » pour les suivants, jusqu'à la prochaine vérif complète. Il faut
être connecté (badge, ou nom si le serveur l'accepte). Un lot scellé s'ouvre avec son étiquette d'ouverture,
pas avec ce bouton.

## Lot scellé

Scanner l'étiquette du **scellé** (avec l'appareil photo ou le scanner, hors vérif) affiche la fiche
du lot, sans bouton « Faire la vérif » : un lot scellé ne se vérifie pas.

- **Scellé intact** (vert) : rien à faire, le lot est bon jusqu'à la date indiquée ;
- **Ancien scellé** (orange) : l'étiquette ne correspond plus au scellé en cours ; un nouveau scellé a
  été posé depuis ;
- **Scellé brisé** (rouge) : le lot a été ouvert, il doit être vérifié ; le bouton « Lancer une vérif »
  est alors proposé.

Pendant une vérif, l'étiquette du scellé d'un lot du même lot global le compte comme vérifié sans
l'ouvrir (voir « Lot scellé dans le lot vérifié »).

En ouvrant un lot scellé, **scannez l'étiquette d'ouverture** rangée à l'intérieur (« Scanner après
l'ouverture ») : le scellé est marqué ouvert, que vous soyez connecté ou non. Il n'y a pas de bouton
« ouvrir » : le scan suffit, rien à signer. Le lot passe en **orange** « Vérif recommandée, scellé ouvert » jusqu'à la
prochaine vérif complète.

Vérifier un lot scellé, y ajouter ou en retirer quelque chose, ou ouvrir un de ses sous-lots **brise
le scellé** (le poste prévient avant). Après la vérif, un responsable pourra le resceller.

## Signaler un problème

Un objet abîmé, un sac déchiré, un appareil qui ne marche plus : n'importe quel utilisateur connecté
peut le **signaler** au TECH, pendant une vérif ou en dehors.

- **Pendant une vérif** : le bouton noir **⚠ Signaler un problème** du lot en cours (sur le téléphone,
  dans la fiche du lot ; au poste, en bas de la fenêtre Vérif). Il n'y a plus de petit (!) dans la
  liste des objets : on le prenait pour une case à cocher ;
- **Hors vérif** : scannez l'étiquette de l'objet ou du lot, puis **Signaler un problème** sur sa fiche.
  Au poste, le bouton est dans la fenêtre du lot et le (!) dans la pile de scans ;
- **Paquet fermé** : le (!) à côté du paquet dans la pile de scans du poste, ou **Signaler un
  problème sur ce paquet** dans la fenêtre Paquet fermé du poste. Le signalement vaut pour tous ses objets.

Le signalement s'ouvre **en plein écran**, avec un panneau attention jaune dans le titre : ce n'est
**pas** la validation de la vérif. Si tout va bien, on annule.

La connexion est demandée **avant** de rédiger. Il faut ensuite répondre à **« L'objet est-il toujours
utilisable ? »** et, si on veut, ajouter un commentaire :

- **Oui** : l'objet reste compté normalement, la vérif n'est pas bloquée ;
- **Non** : l'objet est marqué **INUTILISABLE** et doit être **remplacé**, comme un périmé, tant que le
  signalement est ouvert.

Le signalement part tout de suite, indépendamment de la vérif. Un objet signalé est compté comme vu
pendant la vérif en cours et n'est **jamais marqué disparu** tant que son signalement est ouvert.

Scanner un objet (ou un paquet) qui a un signalement en cours, quel qu'il soit, fait **biper** le
téléphone ou le poste (la douchette elle-même si elle est en mode SDK) et ouvre une **fenêtre** avec
les signalements et leurs commentaires.

Les signalements en cours se suivent en lecture seule sur le téléphone, tuile **Signalements** de la
page d'accueil (rouge : nouveau ; orange : pris en charge, objet inutilisable ; vert : pris en charge
et toujours utilisable, ou résolu).

## Comprendre le compte rendu

| Rubrique | Signification | Que faire |
|---|---|---|
| Présents | Scannés et rangés dans le lot | — |
| Périmés toujours dans le lot | Scannés, périmés, sans remplaçant | Les remplacer, refaire une vérif |
| Périmés considérés comme remplacés | Un neuf du même type a été scanné : le périmé est sorti du lot | Le jeter |
| Attendus mais non scannés | Le logiciel les croyait dans le lot | Les chercher ; sinon ils deviendront « disparus » |
| Retrouvés | Étaient signalés disparus, ils sont revenus | — |
| Codes inconnus ignorés | Étiquette illisible ou d'un autre système | Réimprimer l'étiquette (rôle gestion) |

### Expliquer une vérif incomplète

Au moment de valider une vérif incomplète, on peut en donner la raison (facultatif) : sur le web, dans
la fenêtre « Valider quand même ? », « Valider la vérif incomplète ? » ou « Passer à … ? » ; au poste,
dans le champ **Si la vérif est incomplète, pourquoi ?** sous la liste tant qu'il manque des items (et
dans la fenêtre « Passer à … ? »). Des raisons courantes s'ajoutent d'un appui : QR code illisible,
rupture de stock, item introuvable, pas eu le temps de finir, chacune sur sa ligne ; le texte reste libre,
sur plusieurs lignes (Entrée va à la ligne, 300 caractères).
La raison est gardée sur les lots incomplets de la vérif, affichée dans le compte rendu et sous
« Dernière vérif » dans le **rapport d'état daté**. Elle n'est plus modifiable ensuite.

## Lot scellé dans le lot vérifié

Pendant la vérif d'un lot global (un VPS), dans le lot qui le contient, scannez l'**étiquette du
scellé** d'un lot scellé qu'il contient (un kit accouchement) : le lot est compté comme vérifié, avec
ses sous-lots, sans l'ouvrir ni scanner son contenu, et son scellé est gardé. Un scellé brisé, l'étiquette
d'un ancien scellé ou un lot scellé contenant des périmés sont refusés : ouvrez le lot et scannez son
contenu.

En touchant un lot scellé dans la liste (ou en lançant la vérif d'un lot scellé, sur le web comme au
poste), la liste « À scanner » ne montre qu'une ligne : **Étiquette du scellé 0 / 1**. Scannez
l'étiquette collée sur le scellé : le lot est compté comme vérifié et l'on revient au lot qui le
contient ; une vérif lancée sur le lot scellé lui-même est enregistrée aussitôt. Le scellé est ouvert
ou abîmé : scannez l'étiquette d'ouverture rangée à l'intérieur, puis vérifiez le contenu (bouton
**Vérifier le contenu**).
