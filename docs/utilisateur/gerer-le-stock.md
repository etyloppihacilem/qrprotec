# Gérer le stock

Cette page concerne les rôles **gestion** et **admin**. Scannez votre badge au poste : il passe en **mode
gestion**, la barre des menus en haut de l'écran devient bleu foncé et affiche un menu par domaine.

## Se repérer au poste

Le poste a deux modes, selon pourquoi vous êtes devant. La bascule **Normal | Gestion** est tout à gauche de la
barre (ou `Ctrl+G`) :

- **Normal** : ce que fait un secouriste ou un chef (pile de scans, lots, vérif, départs,
  téléphone-douchette). Pratique pour faire une vérif ou préparer un départ sans le reste à l'écran.
- **Gestion** : tout le mode normal, plus un menu par domaine. Chaque domaine a sa fenêtre et sa touche, toujours
  la même ; chaque fenêtre peut être mise à côté d'une autre (les lots d'un côté, les types de lots de l'autre).

| Menu | Touche | Fenêtre | Ce qu'on y fait |
|---|---|---|---|
| **TECH** | `F5` | **Gestion de la TECH** | Savoir quoi faire : **À faire** et **À venir** ; aussi **Signalements** (`F11`, la gestion les lit, un admin les traite) et **Journal des opérations**. |
| **Lots** | `F2` | **Lots** | État des lots et fiche de chaque lot, avec pour la gestion les onglets Scellé, Étiquettes, Répartition et Modifier le lot ; **Nouveau lot…**, **Ordre des lots…**, **Lots archivés…**. |
| **Lots** | `F8` | **Types de lots** | Contenu, emplacements, scellé, référentiels. |
| **Items** | `F7` | **Items** | **Types d'items**, **Items** (recherche, fiche, réimpression), **Entretien** (révisions et désinfections du matériel et des lots), **Paquets fermés**. |
| **Stock** | `F6` | **Stock** | **État du stock** (aujourd'hui ou projection), **Commandes**, **Transferts**. |
| **Réception** | `F9` | **Réception** | **Nouvelle réception** d'une commande, **Réceptions passées**. |
| **Réception** | | **Commandes fournisseurs** | **Commandes** passées et leur état, **Nouvelle commande**, **Suggestions** groupées par fournisseur, **Statistiques** des achats. |
| **Étiquettes** | `F10` | **Éditeur d'étiquettes** (admin) | Modèles et types d'étiquettes ; étiquettes demandées depuis le web. |
| **Impression** | | | Imprimante, rouleau, files d'impression, consommables, réglages d'impression. |

Chaque entrée d'un menu ouvre la fenêtre sur le bon onglet. `Ctrl+K` (ou **Fenêtres › Aller à…**) cherche un lot,
un type, un item (son iid), une fenêtre ou une action : tapez quelques lettres (« récep » pour une nouvelle
réception, « rouleau » pour changer de rouleau), flèches pour choisir, `Entrée` pour ouvrir ; `Échap` ou un clic à
côté ferme. Les fenêtres communes (Lots, pile de scans…) gardent leur place dans chaque mode.

## La pile de scans et les fenêtres

La **pile de scans** (`F1`) garde ce que vous venez de scanner, et les fenêtres ouvertes s'en servent : scanner
quelques items puis ouvrir les Items, les Types d'items, le Stock ou les Lots montre tout de suite ce qui les
concerne. Trois niveaux, au choix en haut de la pile (**Après un scan**, changé à la volée et gardé pour ce poste)
ou dans les Réglages (**Lien avec les fenêtres**) :

- **Repères** : un point bleu ● marque dans chaque liste les lignes qui touchent la pile (l'item, son type, son lot
  et les lots au-dessus, ses signalements, ses commandes…), avec le nombre d'items de la pile quand il y en a
  plusieurs. Rien n'est caché.
- **Filtre** : un bouton bleu **● Pile (N)** dans la barre de la liste ne garde que les lignes de la pile. Au scan, il
  se coche tout seul dans la fenêtre où vous travailliez (la dernière utilisée), jamais pendant une vérif ; un clic le
  décoche, et il ne se recoche plus pour cette fenêtre tant que la pile n'est pas vidée. La pile rappelle en haut
  les fenêtres filtrées (**Voir** les ramène devant, **✕** retire le filtre). Le filtre automatique se coupe dans les
  Réglages (**Filtre « Pile » automatique**).
- **Saut** (par défaut, « dernier scan ouvert ») : en plus, la fenêtre de travail va à la ligne du dernier scan et
  la choisit (l'item dans Items, son type dans Types d'items, son lot dans Lots, son signalement…), et un paquet fermé
  scanné ouvre sa fiche (gestion), sauf pendant une vérif. Pour scanner une série de paquets à la suite sans que la
  fiche de chacun s'ouvre, passez sur **Repères et filtre**.

Le bouton **Options** à côté règle le filtre automatique et l'affichage de la pile.

Quelques actions partent de la pile : **Réviser les N items de la pile** (ou Désinfecter) dans Entretien les enchaîne
un par un (« Révision 2/5 »), **Commander les types de la pile** dans l'État du stock prépare une nouvelle commande,
**+ Types de la pile** ajoute les types manquants au contenu d'un type de lot ou à une commande. Le Journal des
opérations peut ne montrer que les opérations sur les items de la pile, et l'éditeur d'étiquettes montre l'aperçu
avec les valeurs du dernier item scanné.

**Afficher ou masquer la pile** (Réglages, **Affichage de la pile**) : **Toujours**, **Dès qu'elle contient un scan**
ou **Masquée**. Par défaut, sur tous les postes (kiosk partagé compris), elle est affichée dès qu'elle contient un
scan. Masquée, les fenêtres collées à sa colonne prennent sa place ; elle revient au premier scan (ou
avec `F1`) et les fenêtres se resserrent, puis elle se masque de nouveau quand elle est vidée. Tant qu'elle est
masquée, la barre de menus rappelle son contenu (**Pile 3 · filtre**, un clic l'affiche) et montre le bouton de
connexion par nom et PIN.

## Suivre les commandes fournisseurs

Fenêtre **Commandes fournisseurs** (menu **Réception › Commandes fournisseurs**), au poste seulement, rôles gestion et
admin. On y saisit chaque commande **au moment où elle est passée** : c'est ce qui donne ensuite les prix, les délais
de livraison et les statistiques.

**Nouvelle commande** :

1. **Fournisseur** : tapez le nom, les fournisseurs déjà enregistrés sont proposés (flèches, `Tab` pour compléter),
   comme les noms des modèles d'étiquettes. Un nom nouveau crée le fournisseur ; « medisafe » et « Médisafe » sont le
   même fournisseur.
2. **Numéro de commande** et **date de commande** (aujourd'hui par défaut) : une commande est identifiée par sa date,
   son fournisseur et son numéro (« 20/11/2026 · Medisafe · n° MS-2026-131 »). La même commande ne peut pas être
   saisie deux fois.
3. **Frais de livraison** (0 si offerts) et une **note** facultative.
4. Une ligne par article : **type d'item**, **quantité** (en items, comme à la réception ; la taille de paquet du type
   est proposée) et **prix unitaire**, ou le **total de la ligne** si la facture le donne (le prix unitaire est alors
   calculé). Le dernier prix connu et le meilleur prix de l'année s'affichent sous le type. Virgule ou point.
   Un **item compté** (autopiqueurs, sucres : sans étiquette, avec un stock estimé) se commande comme les autres ; un
   item sans étiquette non compté n'a pas de stock et ne se commande pas.
5. **Enregistrer la commande**.

Tant qu'une commande attend sa livraison, la commande recommandée de ces types ne revient plus dans les tâches du
TECH (comme la case « Commandé »).

Onglet **Commandes** : toutes les commandes, ce qui mérite l'attention en haut (**En retard**, **Reçue en partie**,
**En attente**), puis les commandes reçues. Cliquez une commande pour son détail : lignes, quantités reçues, prix,
livraison prévue. **Réceptionner** ouvre sa réception, **Modifier** corrige une erreur de saisie, **Clore la
commande** quand le reste ne viendra pas, **Annuler la commande** si rien n'a été reçu (saisie par erreur).

**Livraison prévue** : la date de commande plus le délai habituel du fournisseur, en **jours ouvrés** (sans les
week-ends ni les jours fériés français : Pâques, Ascension et Pentecôte compris). Le délai d'un fournisseur est le
délai médian de ses dernières commandes, de la date de commande à la première réception ; sans historique, celui de
tous les fournisseurs, puis 5 jours ouvrés. Une commande pas arrivée à cette date passe **En retard** (rouge) et
devient une tâche du TECH « Commande pas livrée » : relancer le fournisseur.

Onglet **Suggestions** : les commandes recommandées par les prévisions à passer dans les 30 jours, chacune chez le
fournisseur le moins cher de l'année (ou le dernier), **groupées par fournisseur**. Les commandes du même fournisseur
à passer dans les 90 jours sont ajoutées (« à grouper ») pour ne payer qu'une livraison : décochez ce qui peut
attendre. **Préparer cette commande** remplit le formulaire (fournisseur, lignes, prix, livraison habituelle) : il
reste à la passer chez le fournisseur et à l'enregistrer.

Onglet **Statistiques** (12 derniers mois) : dépenses et part de la livraison, dépenses par mois, délai médian ;
estimations (coût des commandes suggérées, coût annuel de la consommation au dernier prix, économies en achetant au
meilleur prix) ; valeur du stock (prix d'achat de chaque item reçu par une commande, sinon dernier prix de son type),
matériel utilisé et jeté périmé ; fournisseurs (dépenses, livraison moyenne, délai médian) ; prix par type (dernier,
meilleur, évolution, coût par an, économie possible), un clic sur un type trace l'évolution de son prix.

## Recevoir une commande

Une commande saisie dans **Commandes fournisseurs** et pas encore reçue est proposée en haut de la fenêtre
**Réception** (**Commandes à réceptionner**, les plus en retard d'abord). **Réceptionner** affiche toutes ses lignes
avec ce qui reste attendu :

- la **quantité** arrivée (0 pour ce qui n'est pas encore là : la commande reste attendue pour le reste) ;
- la **date de péremption**, demandée pour chaque type périssable ; **+ Autre date** si le colis mélange plusieurs
  dates (80 sérums au 03/2027, 40 au 06/2027) ;
- **Paquets fermés** et le nombre de paquets, pour des boîtes que l'on n'ouvre pas tout de suite. Le nombre proposé
  vient du nombre d'items par paquet enregistré pour le type (sinon un seul paquet) ; si les paquets ne sont pas tous
  pareils, une répartition est proposée en dizaines quand c'est possible (50 items en 3 paquets → 20, 20, 10) et se
  corrige case par case ;
- le **rangement du stock**, proposé comme pour une réception ordinaire ;
- pour un **item compté** (sans étiquette), seulement la quantité : elle s'ajoute au stock estimé, sans étiquette à
  imprimer.

**Créer N items et voir toutes les étiquettes** crée tout d'un coup et ouvre l'aperçu de **toutes** les étiquettes
(paquets fermés et items), à imprimer en une fois. Les items gardent leur ligne de commande, donc leur prix d'achat.
**Revoir les étiquettes** les réaffiche. Une réception sans commande se fait dessous, comme avant.

Exemple : la commande du mois arrive avec 200 compresses (8 boîtes de 25, péremption 03/2029),
40 sérums phy (péremption 31/12/2027) et 2 garrots.

Fenêtre **Réception** (`F9`, ou menu **Réception › Nouvelle réception**), une ligne de commande à la fois :

1. **Type d'item** : tapez une partie du nom ou du code (« ser ph » trouve « Sérum phy 10 ml »,
   sans se soucier des accents), validez avec Entrée ou Tab. La description du type compte aussi :
   y noter le nom commercial d'un médicament générique (« Doliprane » pour « Paracétamol ») permet
   de le trouver avec le nom écrit sur la boîte. Ces résultats viennent après ceux du nom, avec un
   extrait de la description.
2. **Péremption** : tapez la date comme elle est écrite sur l'emballage : `31/12/2027`, `311227`,
   ou seulement le mois `03/2029` / `0329` (= dernier jour du mois). La date comprise s'affiche à
   côté. Pas de date pour un produit non périssable.
3. **Quantité**.
4. **Rangement du stock** (facultatif) : choisissez l'armoire ou le tiroir où va toute la réception
   (« Armoire › Tiroir 2 »). Les 50 compresses y sont rangées d'un coup, sans les scanner. Le
   rangement proposé est le dernier où ce type a été rangé. Laissé sur **Stock (sans rangement)**,
   les items restent dans le stock en vrac.
5. Pour les compresses en boîtes fermées : cochez **Paquet fermé** et faites **une réception par
   boîte** (quantité 25). Voir ci-dessous.
6. **Créer N item(s) et voir les étiquettes** : l'aperçu montre les étiquettes, **Imprimer** les
   imprime en série.
7. Collez les étiquettes, rangez le matériel.

Les items reçus sont **en stock**. Pour ranger après coup toute une réception dans une armoire ou un
tiroir : onglet **Réceptions passées**, cliquez la réception, choisissez le rangement puis **Ranger
les N items dans …** (seuls les items encore dans le stock bougent, pas ceux déjà mis dans un lot).
Pour ranger quelques items : scannez-les, puis l'étiquette clé du rangement, puis **Ajouter au lot**
dans la pile (ou faites une vérif du rangement).

La section **Dernière réception** permet de réimprimer une étiquette ratée ou toute la série.

## Paquets fermés

Une boîte fermée reçoit **une seule étiquette** de paquet ; ses items existent déjà dans le stock.

- **Ouvrir une boîte** : scannez son étiquette (en mode gestion, la fiche du paquet s'ouvre si la pile est sur
  « dernier scan ouvert », sinon **Ouvrir...** sur sa ligne de la pile), bouton
  **Ouvrir le paquet et imprimer les N étiquettes**, aperçu, impression. Collez les étiquettes sur
  les objets.
- **Ouvrir plusieurs boîtes d'un coup** : scannez-les toutes, puis **Ouvrir les N paquets fermés scannés** en bas de
  la pile (ou, dans Items › Paquets filtré sur la pile, **Ouvrir les N paquets fermés affichés**). Un seul aperçu
  montre les étiquettes de tous leurs items.
- Une boîte **ouverte par erreur** : **Refermer le paquet** dans sa fiche. Les étiquettes déjà
  imprimées restent valables.
- Rouvrir une boîte déjà ouverte réimprime ses étiquettes sans changer sa date d'ouverture.
- On peut mettre une **boîte fermée entière dans un sac** : scanner l'étiquette de la boîte compte
  pour tous ses items. Une fois la boîte **ouverte**, son étiquette ne compte plus : ses items se
  scannent un par un.
- L'onglet **Paquets fermés** de l'inventaire liste les boîtes en réserve.
- **Depuis le téléphone** : scanner une boîte (hors vérif) ouvre sa **fiche** (réception,
  péremption, nombre d'unités, ouverture). Gestion et admins y ont **Ouvrir le paquet et envoyer
  les étiquettes au poste** : elles sortent dans « Impressions en attente », à coller sur chaque
  item. Les autres y lisent qu'il vaut mieux prendre des items déjà étiquetés.

### Paquets pré-étiquetés

Une boîte peut être **étiquetée à l'avance** (gestion et admins, au poste ou sur le téléphone) :
ouvrez-la, imprimez et collez les étiquettes de ses items, remettez-les dedans, puis rescannez la
boîte et choisissez **J'ai déjà étiqueté le contenu** (seulement une fois les étiquettes des items
imprimées). Une **étiquette de paquet ouvert** (`paquet_ouvert.qr`) s'imprime : posez-la de sorte
qu'elle se **déchire à l'ouverture**, comme un scellé.

- Tant qu'elle est valable, la scanner en vérif compte tout le contenu, sans rouvrir la boîte.
- Elle ne vaut plus rien dès qu'un item de la boîte est scanné seul dans une vérif, change de lot,
  est utilisé ou supprimé : on scanne alors les items un par un. Le TECH n'est pas prévenu : ouvrir
  une boîte pré-étiquetée est normal.
- La réimprimer en donne une nouvelle : l'ancienne ne vaut plus rien.

## Imprimer des étiquettes depuis le téléphone

Pour du matériel d'un type déjà connu qui arrive sans passer par le poste (réassort des pompiers, dons),
la gestion ou un administrateur peut demander les étiquettes depuis le téléphone : page **Gestion de
la TECH**, bouton **+ Étiquettes**. On choisit le type, le nombre d'étiquettes et, si le type est périssable, la
date de péremption, puis **Envoyer au poste**. Les demandes en attente sont listées dessous et peuvent
être annulées tant qu'elles ne sont pas imprimées.

Au poste, la fenêtre **Impressions en attente** s'ouvre d'elle-même, **même si personne n'est
connecté** : le secouriste qui rentre avec le matériel clique **Lancer l'impression** et colle lui-même
les étiquettes. Les items sont créés à ce moment-là, au stock, au nom de l'administrateur qui les a
demandés (réception dans le journal). **Plus tard** ferme la fenêtre : la demande reste en attente,
signalée en bleu dans la barre de menu, et dans **À faire** (De temps en temps). Les impressions des
dernières 24 heures restent dans la fenêtre avec un bouton **Réimprimer**. Une demande pas imprimée
en 24 heures disparaît.

Le poste vérifie les nouvelles demandes toutes les 20 secondes ; le bouton **Rafraîchir** de la fenêtre
le fait tout de suite. Après une demande, les suivantes arrivent **aussitôt** (« En direct ») pendant
15 minutes : pratique quand on envoie plusieurs séries d'étiquettes depuis un portable.

Sur un **autre ordinateur** relié au serveur avec une clé de front (sans imprimante), **Imprimer**
devient **Envoyer au poste** : les étiquettes partent dans la même fenêtre du poste, qui les imprime
telles quelles. Si une imprimante est branchée sur cet ordinateur, cochez **Imprimante branchée sur
cet ordinateur** (Réglages, partie Imprimante).

### Une file d'impression par personne

Quand plusieurs ordinateurs envoient des étiquettes en même temps, chacun doit savoir ce qu'il y a sur
son ruban. Les demandes sont donc rangées **par personne qui les a envoyées** (ou par ordinateur si
personne n'y était connecté) :

- **Une seule file** : la fenêtre l'affiche comme avant, avec le nom de la personne (« Impressions de
  Sophie Bernard »).
- **Plusieurs files** : choisissez la vôtre dans la liste, ou **scannez votre badge** (même si vous avez
  un code PIN) : la fenêtre affiche vos impressions sans vous connecter. Le bouton **Se connecter** lance
  la connexion si vous en avez besoin. **Lancer l'impression** n'imprime que la file affichée.
- La fenêtre se ferme d'elle-même **15 minutes** après la dernière impression en attente.

La **gestion** et les **administrateurs** gèrent les files de n'importe où : sur le téléphone (Gestion de la TECH,
**+ Étiquettes**, administrateurs) ou sur un autre ordinateur (menu **Impression**, **Files d'impression du
poste**). **Lancer l'impression** y fait imprimer la file par le poste dans la minute, sans que personne
n'y touche ; **Annuler la file** l'annule en entier.

## Compteur d'impressions et consommables

Menu **Impression > Impressions et consommables** au poste et sur les autres ordinateurs (gestion et admin) :
nombre d'étiquettes imprimées **par mois** et **par catégorie d'étiquette** (taille et support :
thermique direct ou transfert thermique), avec le **total de l'année** et la **moyenne par mois**
(mois finis), pour suivre la consommation de bobines et de ruban et prévoir les commandes. Le choix
de l'année permet de remonter les années précédentes ; survoler une colonne montre les types
d'étiquettes des modèles qui utilisent cette catégorie.

Une étiquette compte **quand elle est envoyée à l'imprimante** : une impression en erreur, mise en
pause (mauvais rouleau chargé) ou annulée ne compte pas ; une réimpression ou un test de l'éditeur
compte, puisqu'il consomme une étiquette. Tous les ordinateurs qui impriment sont additionnés. Hors
connexion, l'ordinateur garde ses compteurs et les envoie au retour du réseau. Le compteur part de
zéro à la mise à jour : les étiquettes imprimées avant ne sont pas comptées.

En haut de la fenêtre, **Rouleau en place sur cet ordinateur** dit quel rouleau est dans l'imprimante.
Changez-le ici quand vous remettez un rouleau (par exemple les étiquettes consommables après une série
d'étiquettes durables) : pas d'avertissement. Quand une impression demande un autre type d'étiquette
que le rouleau en place, elle s'arrête et la fenêtre **Changez de rouleau** s'ouvre (même sans personne
de connecté) : elle dit quel rouleau mettre, puis **C'est fait** reprend l'impression. **Plus tard**
laisse l'impression en pause (en rouge dans la barre de menu).

Plus rapide : **Imprimer le QR d'un rouleau...** (à côté du rouleau en place) imprime un QR pour chaque
rouleau, sur le rouleau de votre choix. Collez-le sur l'imprimante ou sur la boîte des bobines :
scanné à la douchette d'un poste, il déclare ce rouleau en place (et reprend une impression qui
l'attendait), sans connexion. Le téléphone l'ignore.

**Consommables** : on ne suit pas chaque bobine. Chaque catégorie d'étiquette a un **stock estimé** :
le dernier inventaire (ou la première réception), plus les réceptions, moins les étiquettes imprimées
depuis le lendemain. Les rubans de transfert sont suivis en mètres : chaque étiquette de transfert
imprimée use sa hauteur + 3 mm de ruban (un rouleau de ruban fait donc plusieurs bobines). Le tableau
donne la consommation par mois (moyenne des 90 derniers jours), l'autonomie, le coût par mois et
depuis janvier. Sous le seuil d'alerte (60 jours par défaut, réglable), une tâche **Commander** apparaît
dans la Gestion de la TECH du poste (pas sur le téléphone).

**Mise en place** : au début, on étiquette tout le matériel d'un coup, et ce pic ne doit pas faire
commander trop tôt. Les 8 premières semaines du compteur ne comptent donc pas dans le rythme, qui
n'est mesuré qu'avec 4 semaines d'impressions après. D'ici là, l'alerte **Commander** vient seulement
quand il reste moins de 2 bobines (ou rouleaux) : pas de commande trop tôt, mais pas de rupture.

**Étiquettes d'items** : la catégorie des étiquettes collées sur les items (choisie en haut de l'onglet,
sinon la plus imprimée) a aussi un rythme **prévu** d'après la consommation d'items des 6 derniers mois
(une étiquette par item utilisé ou jeté, donc à remplacer). C'est un plancher : il ne compte ni les
étiquettes de lots, de listes ou de paquets, ni les réimpressions. Le rythme retenu est le plus haut
des deux ; le détail s'affiche au survol de la colonne « Par mois ».

**Étiquettes perdues** : les étiquettes sorties du rouleau sans être imprimées (avancées par le
calibrage, ratées ou blanches, bourrage, rouleau abîmé) ne sont pas comptées par l'imprimante. Notez-les
dans **Impression > Noter des étiquettes perdues...** (gestion et admin), dans l'onglet **Consommables**,
ou depuis la fin de l'assistant **Changer de rouleau** (bouton **Étiquettes perdues...**, 3 proposées
après un calibrage) : rouleau (le rouleau en place par défaut), nombre et raison. Elles sont retirées
du stock estimé (et du ruban, de leur hauteur + 3 mm, pour le transfert thermique), comptées dans
« depuis janvier » et son coût, et montrées à part dans le tableau des impressions (ligne **Perdues en
plus**, ce ne sont pas des impressions). Dans le rythme de consommation, calibrages, étiquettes ratées et
« autre » comptent comme des impressions (cela revient à chaque rouleau) ; un **accident** ponctuel
(bourrage, rouleau abîmé) baisse le stock mais pas le rythme, pour ne pas faire commander trop tôt. Une
perte notée par erreur s'annule dans l'onglet **Consommables** ; un inventaire fait après une perte
l'inclut déjà.

- **Références** : ajoutez chaque produit acheté : bobines (taille, direct ou transfert, étiquettes
  par bobine, bobines par boîte) ou rubans (mètres par rouleau, rouleaux par boîte), avec le prix d'une
  boîte pour les coûts. Plusieurs fournisseurs d'une même taille remplissent le même stock.
- **Réception** : à l'arrivée d'une commande, la référence et le nombre de boîtes ou de bobines. Elle
  se saisit aussi dans la fenêtre **Réception** du poste, sous le formulaire des items (« Réception
  d'étiquettes ou de ruban »).
- **Inventaire** : de temps en temps, comptez ce qui reste de la catégorie (boîtes, bobines, et
  à peu près ce qui reste sur la bobine entamée) : le stock estimé repart de ce compte.
- Un mouvement saisi par erreur s'annule dans **Derniers mouvements**.

## Gestion de la TECH : la liste de tâches

Fenêtre **Gestion de la TECH** au poste (`F5`, ou menu **TECH**), tuile **Gestion de la TECH** de l'accueil sur le téléphone
(badge gestion ou admin). Le premier onglet, **À faire**, liste tout ce qu'il y a à faire pour tenir le
stock, du plus important au moins important :

1. **Signalements** à prendre en charge ou en cours ;
2. **Lots à sceller** (scellé obligatoire, ouverts ou vérifiés sans scellé) ;
3. **Lots invalides** : incomplets (avec ce qui manque), avec des périmés, ou jamais vérifiés ;
4. **Vérifs recommandées** : lots réassortis, ouverts, rentrés d'une liste ou marqués utilisés ;
5. **Révisions et désinfections** du matériel en retard ou dans les 30 jours ;
6. **Vérifs du stock** : le délai de vérif d'un rangement est passé (voir plus bas) ;
7. **Commandes** et **déplacements** recommandés par les prévisions dans les 30 jours ;
8. **De temps en temps** : étiquettes clés et badges qui expirent, périmés restés dans le stock, listes de
   matériel sorties et pas rentrées, matériel hors lot à ranger, lots valides pas vérifiés depuis 90 jours
   (`QRPROTEC_ROUTINE_VERIF_DAYS`).

Chaque tâche dit quoi faire ; la toucher (téléphone) ou son bouton (poste) ouvre la fiche du lot, les
signalements, les prévisions ou la fenêtre où la traiter. Une tâche disparaît d'elle-même quand elle est faite.

**Rythme des vérifs du stock.** Chaque rangement est à vérifier au bout d'un
délai qui dépend de ce qui en sort : le temps qu'il faut pour qu'environ **un quart de son contenu** sorte
(vers un lot, un autre rangement, une liste, ou utilisé), au rythme mesuré sur l'historique des prévisions.
Plus il en sort, plus il peut y avoir de manques et d'erreurs, plus on le vérifie souvent : **au plus une fois
par mois**, et **au moins tous les 6 mois** même s'il n'en sort rien. La tâche dit pourquoi (« tous les 2 mois :
40 items sortis par mois pour 160 dedans »). Une vérif du stock entier compte pour tous les rangements. Les
prochaines vérifs de rangement sont aussi dans **À venir** (« Vérif du stock »).

**Le Stock lui-même ne se vérifie pas.** Il n'a pas d'étiquette : ce n'est pas un lieu, c'est l'ensemble
des rangements. Un Stock sans aucun item posé directement dedans, mais avec ses rangements, est l'état
normal. Ce qui est posé dans le stock hors de tout rangement donne la tâche « Ranger N items posés dans le
stock hors rangement » : scannez l'étiquette du rangement où vous les posez, scannez-les, puis **Ajouter**
(web ou poste) ; ils seront ensuite contrôlés à la vérif de ce rangement. Seul un stock sans aucun
rangement (en vrac) garde sa propre vérif, tant qu'il contient des items.

**Commande passée.** Une commande suggérée a une case **Commandé** et sa quantité (modifiable) : cochez-la une
fois la commande passée. Elle quitte les tâches et attend sa livraison sous « Commandes passées, en attente de
livraison » (qui l'a cochée, quand, ce qui est déjà reçu). Elle se clôt toute seule quand cette quantité d'items
du type a été réceptionnée. Pas livrée au bout de 30 jours, elle redevient une tâche (relancer le fournisseur).
Décochez-la si elle ne viendra pas : la suggestion revient si elle tient toujours.

**Compléter une commande cochée (bureau ou poste).** Une case cochée ne dit ni le fournisseur, ni la quantité
vraiment commandée, ni le prix. Elle devient donc une tâche **Compléter la commande de …**, qui se fait sur un
ordinateur : au bureau (page `/bureau`, connecté par passkey) ou au poste. Sur le téléphone, la case se coche toujours,
mais il faut demander au TECH de la compléter. Au bureau, **Commandes > À compléter** liste les cases cochées :
**Compléter** ouvre une nouvelle commande avec la ligne déjà remplie. Au poste, le bouton **Compléter la commande** de
la tâche ouvre **Commandes fournisseurs > Nouvelle commande** de la même façon. Entrez le fournisseur, le numéro, la
quantité réelle et les prix, puis enregistrez. Le bouton **+ Commandes cochées à compléter** du formulaire ajoute d'un
coup les autres cases cochées (même fournisseur). La case cochée devient une ligne de la commande fournisseur (elle
garde sa date) et se réceptionne avec elle.

## Tableau de bord de la TECH

Sur le web, le gros bouton **Tableau de bord de la TECH** en haut de la Gestion de la TECH ; au poste, menu
**TECH > Tableau de bord** (ou le bouton « Tableau de bord » de la fenêtre Gestion de la TECH). Les deux montrent la
même chose, sur les 12 derniers mois :

- **Scores sur 100** de chaque activité (vert à partir de 75, orange de 50 à 75, rouge en dessous) et leur moyenne :
  - *Vérifs* : moyenne des lots valides aujourd'hui, des lots vérifiés (ou scellés) dans les 90 jours et des vérifs
    complètes ;
  - *Réassorts* : réassorts qui laissent le lot complet à la vérif suivante, moins les items réassortis introuvables
    à cette vérif ;
  - *Péremptions* : part de ce qui sort des lots qui est utilisé plutôt que jeté périmé ;
  - *Signalements* : signalements qui ont eu une réponse du TECH en moins de 48h ;
  - *Listes* : listes sorties rentrées (retour scanné) dans les 2 jours.
- **À surveiller** : ce qui mérite l'attention, toutes sections confondues.
- Une section par sujet : lots et vérifs (lots qui attendent leur vérif depuis le plus longtemps), réassorts (lots
  où ils suffisent le moins, items en plus qui s'accumulent), consommation et péremptions, dépenses et commandes
  (commandes saisies au poste), signalements, listes et départs, étiquettes et consommables, utilisation du
  logiciel, et les fun facts de l'année (la page complète reste sur le web, 5 appuis sur « Prévisions »).

**Échelle des graphes** (en tête du tableau de bord, gardée sur le téléphone ou le poste) : *12 mois* (les 12
derniers mois), *Par année* (total de chaque année civile) ou *Comparer les années* (une courbe par année de janvier
à décembre, l'année en cours en couleur, les précédentes en gris ; sur un graphe à plusieurs séries, choisissez
celle à comparer). Les graphes remontent jusqu'à 5 ans, la durée de conservation de l'historique. La case **Coût
des périmés jetés** ajoute aux péremptions le coût par mois de ce qui a été jeté périmé, au prix d'achat de l'item
(ou au dernier prix de son type) d'après les commandes fournisseurs saisies au poste.

## Évènements à venir

La Gestion de la TECH a une partie à part des tâches : **À venir** (vue du téléphone, onglet du poste). Elle
liste dans l'ordre des dates ce qui va arriver, une carte par évènement, avec un titre par mois et le retard en
tête :

- les **révisions** et les **désinfections** du matériel, en retard ou à venir, avec où en est le cycle
  (« mois 8 sur 12 ») et la dernière faite ;
- les **départs prévus** pour une date à venir ;
- les **étiquettes clés** des lots et les **badges** qui expirent ;
- les **commandes recommandées** par les prévisions, à la date limite pour commander (on les voit venir de
  loin), tant qu'elles ne sont pas cochées **Commandé**.

**Pourquoi cette commande ?** Une commande recommandée (dans À venir ou dans les tâches) explique ce qui l'a
provoquée (consommation, péremptions, stock déjà sous le minimum) et pourquoi la passer : la consommation
estimée et qui consomme le plus, la date où le stock passera sous le minimum, ce que les lots doivent contenir
et ce qu'ils ont, le délai de livraison et le calcul de la quantité. Deux graphes : le stock prévu semaine par
semaine (avec la ligne du minimum en stock, le stock si la commande est passée à temps, les items dans les lots
et la ligne du besoin des lots), et la consommation mois par mois avec la consommation estimée.

Les **péremptions**, trop nombreuses pour une carte chacune, sont regroupées par mois à la fin de la liste,
repliées : « Péremptions de décembre : 34 ». Le carré **[+]** déplie une liste compacte, triée par lot, puis
par type, puis par date (le stock après les lots) ; un mois dont des items périment dans les 2 jours est en
orange.

L'horizon se choisit : 30 jours, 3 mois (par défaut) ou 1 an, et un filtre n'affiche qu'un genre d'évènement.
Ce ne sont pas des tâches : les secouristes remplacent les périmés pendant la vérif du lot rouge, et ce que les
péremptions demandent au TECH (une commande, un déplacement) est déjà dans les tâches. Une carte de révision ou
de désinfection a ses boutons **Réviser** / **Désinfecter** et **Saisir la date** (voir plus bas).

## Consulter l'état des stocks

Fenêtre **Stock** (`F6`), onglet **État du stock**, vue **Aujourd'hui** : une barre par type d'item, verte au-dessus du minimum, orange en
dessous, rouge à zéro, avec « quantité / minimum » (ex : `32/100`). Colonnes : dans les lots,
périmés, bientôt périmés (30 jours), disparus. Options : **Sous le minimum uniquement**, **Compter
les lots** (inclure ce qui est dans les sacs).

Par défaut, le **stock** compte ce qui n'est dans aucun lot **et** ce qui est dans un rangement
(armoire, tiroir). Les items périmés ne comptent pas.

Sur le téléphone, la vue **État des stocks** de la page **Gestion de la TECH** (après avoir scanné son badge gestion ou admin) affiche le même
état en lecture seule, les types les plus critiques en premier. Pratique pour préparer une commande.

Pour les administrateurs, 5 appuis rapides sur **État des stocks** ouvrent l'**outil de debug des
codes**, en deux onglets :

- **Cartes** (ouvert par défaut) : d'abord la **connexion de dépannage**, la liste des secouristes par
  ordre alphabétique avec une recherche (prénom, fonction, matricule) ; toucher un nom montre son QR code
  de connexion et ses passkeys. Puis les cartes d'invités (« Créer une carte » avec un commentaire facultatif,
  commentaire, désactiver, reprendre, réactiver). Le chiffre sur l'onglet compte les cartes d'invités en cours.
- **Étiquettes** : le code de toutes les étiquettes (items, lots, scellés, paquets, listes ; jamais les
  badges), à afficher en grand et à scanner à la douchette, un par un ou à la suite (tout le contenu d'un
  lot ou d'un sous-lot). Le champ de recherche accepte un nom, un iid ou un code scanné.

## Anticiper les péremptions et les commandes

La fenêtre **Stock** a, en plus de l'état d'aujourd'hui (ci-dessus) :

- **Projection** (onglet **État du stock**, vue **Projection**) : le stock tel qu'il sera **aujourd'hui, à M+1, M+3 ou M+6**. Avec **Avec
  consommation**, chaque lieu utilise d'abord ses items les plus proches de leur date, au rythme mesuré
  sur les derniers mois ; sans, on ne voit que ce qui sera encore valide. Colonnes : péremptions d'ici
  là, **perdus** (items qui périmeront sans avoir été utilisés), consommation par mois, date de
  passage sous le minimum. Cliquez un type pour voir ses graphes (stock projeté face au minimum,
  péremptions par mois réparties entre stock, lots et scellés), ses dates de péremption et où sont les
  items, et la consommation de chaque lot.
- **Commandes** : les types qui passeront sous leur minimum, avec la quantité à commander (minimum +
  N mois de consommation, arrondi au conditionnement) et la date limite pour la recevoir à temps. N est
  le juste milieu entre peu de livraisons et peu de périmés : pour 1, 2, 3, 4, 6, 9 ou 12 mois, le coût
  sur un an des frais de port (frais habituels du fournisseur le moins cher), du stock qui dort (10 % de
  sa valeur par an) et des items qui périmeraient avant d'être utilisés (durée de vie des derniers
  arrivages, la réserve passant d'abord) ; on garde le moins cher. Sans prix ni frais de port connus :
  2 mois, ou moins si le type périme avant. « Pourquoi cette commande ? » dit pourquoi ce nombre de mois.
  **Copier la liste** pour la coller dans un bon de commande. Quand la date limite est atteinte, les
  utilisateurs gestion et admin reçoivent l'alerte **commande à passer** (notification web).
- **Minimums** : le minimum en stock **recommandé** pour chaque type, d'après la consommation, avec ses
  raisons (**Pourquoi ce minimum ?**). Il est fait pour ne jamais tomber en rade avant une livraison, avec
  une marge en cas de surcharge opérationnelle. Il additionne :
  1. le **retard de livraison** : si le fournisseur livre en plus de jours que l'avance de commande (15
     jours par défaut), ce qui part pendant les jours en trop ;
  2. les **aléas de consommation** : la consommation varie d'une semaine à l'autre ; de quoi tenir 95 fois
     sur 100 pendant la livraison (1,65 écart type des semaines × √(jours de livraison / 7)) ;
  3. une **marge de secours** de 3 mois de consommation moyenne (grand évènement, interventions
     lourdes à la suite) ;

  et jamais moins que de quoi **refaire en entier le lot qui en contient le plus**. Le délai de livraison
  est celui du fournisseur le moins cher (médiane de ses commandes reçues). Un minimum **trop bas** (risque
  de rupture) est en rouge et donne une tâche **Relever les minimums en stock** ; **trop haut** (stock
  immobilisé, qui peut périmer) en orange. **Mettre à …** l'applique ; le formulaire du type d'item
  montre aussi le minimum recommandé (**Utiliser**). Sur le téléphone, la gestion et les admins le voient
  dans **Prévisions** (section **Minimums recommandés**, ligne touchée = raisons), en lecture seule : le
  minimum se change au poste. Avec moins de 8 semaines d'historique, la recommandation est à revoir plus tard.
- **Transferts** : les items qui périmeront là où ils sont (typiquement dans un scellé qui ne s'ouvre
  pas) et le lot où ils seraient utilisés à temps. Chaque ligne est un **échange** : sortir les items
  indiqués, les mettre dans le lot d'arrivée, et reprendre en échange les plus récents de ce lot, pour
  que les deux restent complets. Les déplacements se font comme d'habitude (scan puis **Ajouter au
  lot**) ; un échange fait disparaît de la liste. Pour un scellé, la date affichée est celle avant
  laquelle il faut l'ouvrir.

La **consommation** d'un lot est le nombre d'items qui en ont disparu (absents à une vérif) sur la
période choisie dans les **Réglages** (6 mois par défaut). Un item noté absent puis **retrouvé**
(vérif mal faite, item rangé ailleurs) ne compte plus comme utilisé dès qu'il est rescanné. Les items
manqués à la dernière vérif ne comptent pas dans le stock projeté tant qu'ils ne sont pas retrouvés.
Le délai de livraison des commandes (15 jours par défaut) est aussi dans les Réglages.

Sur le téléphone, la page **Gestion de la TECH** de l'accueil, vue **Prévisions** : choix de l'horizon,
graphe des péremptions des six prochains mois, types à surveiller avec la commande suggérée, et
échanges à faire. Dans le graphe, chaque barre compte les items qui périment ce mois-là (stock, lots,
scellés) ; la barre rouge **périmés (à jeter)** en montre la part qui ne sera pas utilisée à temps au
rythme actuel. L'objectif est de ne plus voir de rouge. Survolez ou touchez un mois pour le détail.
Le graphe montre tout le stock par défaut ; choisissez un type dans la liste **Graphe** au-dessus, ou
touchez sa ligne plus bas, pour n'afficher que ce type, comme au poste : sa consommation, la commande à
passer, son **stock prévu** mois par mois (avec et sans consommation, face au minimum) et ses péremptions.
**← Tout le stock** (ou un nouvel appui sur la ligne) revient à tous les types.

### Faire les échanges

La tuile **Échanges** de la Gestion de la TECH liste les items qui périmeraient sans servir là où ils
sont, un échange par carte (« 2 Compresses, Sac de soin 1 ⇄ Sac PSE A, avant le … »), le **Pourquoi ?**
replié. **Faire les échanges** ouvre le scanner, avec la liste de la tournée dans un tiroir par-dessus la
caméra. On les fait tous d'un coup, dans l'ordre qui vous arrange (tout dans la salle TECH, puis le
VPS, puis retour en salle TECH) :

- le tiroir monté liste les **lieux** (VPS, salle TECH…) avec ce qu'on y **prend** et ce qu'on y
  **pose** ; à un tiers, le début de la liste ; descendu, il ne reste que vos mains et la **prochaine
  étape** (« Prenez encore 1 Compresses dans Sac de soin 1 », « Allez poser 2 Compresses dans Sac PSE A :
  scannez son étiquette »). Un item déjà en main rescanné dit s'il en reste à prendre ou où le poser. La caméra
  reste ouverte tout du long, et on scanne aussi tiroir monté (la douchette marche aussi) ;
- un item à prendre scanné passe **Dans vos mains** ; l'étiquette d'un lot (ou d'un rangement du
  stock) scannée y **pose** les items des mains qui vont là, et c'est enregistré tout de suite. Ce
  n'est pas un réassort : le lot ne passe pas en vérif recommandée ;
- la liste dit quelle **date** chercher (« ceux du 27/01/2027 ») : dans un sac qui en a plusieurs, n'importe
  lequel du même type à cette date convient. Un autre de ce type mais pas à la bonne date dit laquelle chercher ;
- deux modes, sans changer d'écran : **Scan** (seule l'étiquette visée dans le cadre compte) et **Recherche**
  (toute l'image est lue, ce qu'il faut prendre ou l'étiquette où poser est entouré). En Recherche, la première
  trouvée est prise (ou posée) et l'on repasse en Scan. Une fois un échange commencé, la prochaine étape
  dit ce qui vient **ensuite** (reprendre les plus récents à leur place) ;
- les mains sont gardées sur le téléphone : on peut fermer l'appli entre deux lieux (**Reprendre les
  échanges**). **Reposé** rend un item pris par erreur ; **Repartir des échanges à jour** recommence
  avec les échanges du moment ; **Terminer** referme le scanner une fois tout à sa place.

La fiche d'un lot concerné montre aussi l'**échange proposé**, pour le faire en passant. Les échanges
qui évitent de jeter moins de 2 € ne sont pas proposés (réglable au poste : **Règles du serveur**).
Au réassort, la ligne du stock dit aussi lequel prendre d'abord (« d'abord celui du … ») : le stock sert
les dates les plus proches en premier.

## Vérifier la réserve

- **Un rangement** (tiroir, armoire) : comme un sac. Scannez son étiquette clé, tout son contenu,
  validez. Les items déjà rangés sont listés comme attendus, par type.
- **Plusieurs rangements à la suite** : ils font tous partie du Stock. Scannez l'étiquette du premier
  rangement et son contenu, puis l'étiquette du suivant et son contenu, etc., et validez une seule
  fois. Les items venus d'ailleurs vont dans le dernier rangement scanné. En vérif partielle, un
  rangement n'est vérifié que si tous ses items ont été scannés.
- **Le stock non rangé** (stock en vrac, sans aucun rangement) : scannez tout ce qui est en réserve, puis **Vérif du stock**
  dans la pile de scans. Les items scannés sont déclarés en stock (ceux d'un rangement y restent) ;
  les items en stock non scannés sont signalés manquants.

## Sortir du matériel sans lot

Du matériel pris dans la réserve pour une intervention, sans le ranger dans un sac : scannez les
items **sans** scanner d'étiquette de lot. Le bouton de vérif devient **Sortir N item(s) du stock**
(au téléphone comme au poste, dans la pile de scans). Les items sortis ne comptent plus dans le stock :

- s'ils reviennent, il suffit de les scanner à une vérif (ou de les remettre en stock) ;
- sinon, ils sont comptés comme **utilisés** au bout d'un mois, ou à leur date de péremption si elle
  arrive avant.

La colonne **Sortis** de l'état des stocks compte les items en attente de retour.

## Départs en poste

Un **départ** rassemble ce qu'une équipe emporte pour un poste de secours : des lots (un sac, le VPS) et
du matériel en plus (des compresses, des talkies). Il remplace les anciennes listes de matériel. Accueil du
téléphone > **Départ** (grande tuile de la deuxième ligne) ; poste, **Départs** (`F3`). La page montre
les départs en cours, en direct : **tout le parcours se fait à plusieurs en même temps**, chacun voit tout
de suite ce que les autres prennent, vérifient ou notent.

- **Créer un départ** : tout le monde, secouristes compris. Pas de formulaire : le départ est créé tout de
  suite sous le nom « Départ du <date> » (à changer par « Modifier » si besoin), avec vous dedans, et commence
  à l'étape du matériel. Il s'affiche avec la mention « maintenant » et la liste des secouristes ; le départ
  dont vous faites partie est mis en avant, tout en haut de la liste. Chefs, gestion et admins ont aussi
  **🚨 Départ urgent**, seulement en déclenchement urgent.
- **Prévoir un départ** (chef, gestion, admin) : une **date**, les **secouristes** qui en font partie (ils
  voient « Vous faites partie de ce départ ») et le **matériel prévu**, le plus souvent par type (« 1 B+,
  1 lot C, 2 talkies ») plutôt que des lots précis. Les départs prévus apparaissent aussi dans « À venir »
  de la Gestion de la TECH.

Le départ suit six étapes, affichées en haut :

1. **Le matériel** : **Scanner** l'étiquette de chaque lot pris (il vient avec ses sous-lots) et les
   consommables pris dans le stock. Le matériel mis en avant est proposé en boutons, le reste se cherche.
   Un lot qui ne se scanne pas (le VPS, réglé « Pris sans scanner au départ ») s'ajoute à la main ; le
   matériel non consommable (T7, tablettes) se compte sans scanner.
2. **Les vérifs** des lots pris qui ne sont pas verts. Le réassort est proposé à la fin de chaque vérif,
   comme d'habitude, puis on revient au départ. L'étiquette scannée pour prendre le lot compte : la vérif ne
   la redemande pas si la plupart des items scannés sont bien rangés dans ce lot.
3. **Le réassort**, comme une liste de courses, avant de partir.
4. **Partir**. Partir avec des vérifs pas faites reste possible mais fortement déconseillé : il faut le
   confirmer deux fois et c'est noté sur le départ et dans le journal. Les consommables pris sortent du
   stock.
5. **En poste** : notez le réassort à faire sur chaque lot, au fil de ce qui est utilisé (**Noter le réassort**
   depuis le départ y revient une fois fini).
6. **Le retour** : rescannez les consommables pas utilisés (ils reviennent dans le rangement d'où ils
   sont sortis), faites le réassort noté, rangez les lots, puis **Clore le départ**. Un récapitulatif dit
   avant ce qui va se passer : les lots passent en **vérif recommandée** (orange, « rentré d'un départ en
   poste ») sauf un lot scellé, les consommables pas rentrés sont comptés utilisés, le réassort pas fait
   reste noté sur les lots.

**Départ urgent** (chef, gestion, admin, case à cocher avec un avertissement) : pas de vérif pour les
lots orange ; un lot rouge a tout de suite sa liste de courses (ce qui manque, périmés et signalés compris)
et doit quand même être vérifié.

Un départ **ne se clôt jamais tout seul** : 24 h après être parti, le TECH (gestion, admins) reçoit une
notification et la Gestion de la TECH montre « Départ pas clos ». Avant de partir, un départ s'annule
(rien n'est sorti).

**Au départ** : chaque type de lot, type d'item et lot est réglé **mis en avant**, **normal** ou **masqué**
(poste : Gestion des lots, Types d'items ; un lot suit son type par défaut). Les mis en avant sont proposés
en premier (les plus pris en tête), les masqués ne sont plus proposés mais se prennent quand même en les
scannant.

Le réglage **Vérif complète à chaque départ** (poste, Réglages > Règles du serveur) demande une vérif
complète de chaque lot pris, jamais pour un lot scellé.

## Réviser et désinfecter le matériel

Le matériel non consommable peut avoir une **révision** et une **désinfection** périodiques, réglées sur son
type (voir les types d'items dans la mise en place). Ce sont deux suivis distincts : chacun a sa périodicité,
ses tâches, sa date de prochaine échéance et son bouton. Pour réviser (ou désinfecter) un item :

- **téléphone** : scannez l'étiquette de l'item, puis **🔧 Réviser** (ou **Désinfecter**) sur sa fiche ;
- **poste** : scannez l'item, puis **Réviser** (ou **Désinfecter**) sous sa ligne dans la pile de scans ; pour plusieurs
  items, scannez-les puis **Réviser les N items de la pile** dans Items › Entretien, qui les enchaîne ;
- depuis sa carte dans **À venir**.

Réservé aux rôles gestion et admin (les secouristes voient seulement la date sur la fiche). Connectez-vous si besoin, cochez toutes les tâches de la révision, vérifiez la date de prochaine
révision (par défaut dans la périodicité du type, modifiable) et enregistrez. La fiche de l'item
garde la dernière révision et qui l'a faite.

Les révisions s'anticipent comme les péremptions : la fiche d'un lot affiche sa **prochaine
révision** (en orange à moins de 30 jours ou en retard), la liste des lots du poste indique
« N à réviser », et les comptes gestion et admin reçoivent chaque matin le résumé des révisions en
retard ou de la semaine (notification « Résumé quotidien des révisions de matériel à faire »). En
retard, l'item porte « révision en retard » : il reste utilisable avec un avertissement, ou compte
comme à remplacer si son type ne permet pas de l'utiliser en retard. La désinfection suit les mêmes règles
(« désinfection en retard », « N à désinfecter »).

**Saisir la date à la main** (gestion et admin). Pour du matériel révisé ailleurs, ou un cycle à recaler, le
lien **Saisir la date** (fiche de l'item, carte d'À venir, pile de scans du poste) enregistre la date de la
**dernière** révision faite (la prochaine se calcule avec la périodicité) ou directement la **prochaine**, même
passée si le retard est constaté. Aucune révision n'est comptée comme faite aujourd'hui ; le journal garde qui a
saisi quoi.

**Entretien** (poste, gestion et admin). Fenêtre **Items**, onglet **Entretien** (menu **Items › Entretien**, ou le lien
**Tout le matériel suivi** de la Gestion de la TECH › À venir) regroupe tout le
matériel non consommable : type, iid, emplacement, prochaine révision et prochaine désinfection (rouge en
retard, orange dans les 30 jours ; survolez une date pour la périodicité, le mois du cycle et la dernière faite).
La plus proche est en haut ; la case « En retard ou dans les 30 jours » et la recherche filtrent la liste.
Choisissez une ligne pour **Réviser**, **Désinfecter** ou saisir une date.

**Révision et désinfection d'un lot** (cellule du VPS, caisson...). Dans la fenêtre **Lots**, ouvrez la fiche
du lot puis l'onglet **Entretien** : une partie **Révision du lot** et une partie **Désinfection du lot**. Pour en
activer une, saisissez sa périodicité en mois puis **Activer la révision** (ou **la désinfection**) : la première
échéance tombe dans ce nombre de mois. Une fois activée, chaque partie montre la prochaine date (rouge en retard,
orange dans les 30 jours), la dernière faite et par qui, la périodicité (modifiable), et les boutons **Réviser** /
**Désinfecter** (faite aujourd'hui), **Saisir la date...** (dernière ou prochaine saisie à la main) et **Plus de
révision** / **Plus de désinfection** (avec confirmation). Désinfecter un lot (ou saisir la date de sa dernière désinfection) désinfecte aussi ses sous-lots qui ont leur propre désinfection : chacun repart de cette date avec sa périodicité. La révision, elle, se fait sous-lot par sous-lot. L'entretien du lot apparaît dans l'en-tête de sa fiche
(web et poste ; sur le web, avec les mêmes boutons pour la gestion et les admins), dans **À venir** et dans les
tâches de la Gestion de la TECH quand il est en retard ou proche. Il ne rend jamais le lot inutilisable. En bas de
l'onglet **Entretien** des Items, **Entretien des lots** liste les lots suivis avec leurs deux échéances et un
bouton **Fiche**.

## Remettre du matériel en stock

Un objet sorti d'un sac et remis en réserve (sac réformé, surplus) : scannez-le, puis **En stock**
dans la pile de scans.

## Les périmés

- Le poste signale un périmé **dès qu'il est scanné**.
- La fiche de chaque lot indique les items périmés et ceux qui périment dans les 30 jours ;
  l'état des stocks a une colonne « Bientôt périmés ».
- Chaque matin à 7h45, les utilisateurs gestion et admin abonnés reçoivent la liste des lots
  contenant des périmés (notification web « résumé quotidien des périmés »).
- Dans un sac, on remplace un périmé **pendant une vérif** : scanner le périmé et le neuf, le
  logiciel sort le périmé du sac. Si le sac a déjà assez de non périmés, le périmé scanné est sorti
  du sac lui aussi (à jeter) et la vérif reste complète. Un périmé scanné qui n'était pas dans le
  sac n'y est jamais rangé : il est à jeter. Ces périmés à jeter ne sont pas affichés en rouge dans
  le suivi des vérifs ni dans le compte rendu.

## Rechercher un item, réimprimer une étiquette

Fenêtre **Items** (`F7`), onglet **Items** : recherche par iid, par type, par lot (**Filtrer par lot…**),
filtre **En stock**, et **● Pile** pour ne garder que les items de la pile de scans (voir [La pile de scans et les fenêtres](#la-pile-de-scans-et-les-fenêtres)). Un clic choisit
toute la ligne ; **Ctrl+clic** ajoute ou retire une ligne, **Maj+clic** choisit toutes les lignes
depuis la dernière cliquée, **Tout sélectionner** prend toute la liste. Sous la liste, l'item choisi
indique son type et son dernier passage (qui, quand) ; plusieurs items choisis se réimpriment d'un
coup (**Réimprimer les N étiquettes**, dans l'ordre de la liste).
**Aperçu** montre une étiquette sans l'imprimer, **Réimprimer** la refait (étiquette abîmée). Depuis la pile de scans, **Réimprimer**
refait l'étiquette de chaque item scanné.

Sur la fiche d'un lot (fenêtre **Lots**, onglet **État et contenu**, gestion et admins), chaque item
rangé a son bouton **Réimprimer** ; cliquer sur son iid ouvre la fenêtre Items sur tout le lot, la
ligne de l'item choisie et amenée à l'écran.

## Supprimer un item (exceptionnel)

Les items ne se suppriment pas : un objet perdu devient « disparu » par les vérifs. Pour une casse
ou une erreur de saisie (mauvaise date à la réception) : onglet **Items**, sélectionner l'item,
**Actions avancées**, raison obligatoire, **Marquer comme supprimé**. **Restaurer l'item** annule.

Une **erreur de date** à la réception se corrige ainsi : supprimer les items concernés (raison
« erreur de date »), refaire la réception avec la bonne date, réimprimer les étiquettes.

## Compter le stock des items comptés

Les items comptés (sucres, gobelets, piles : voir [Mise en place](mise-en-place.md)) n'ont pas d'étiquette par
item, donc le stock ne les connaît pas un par un. Il est **compté à la main** de temps en temps, et **estimé**
entre deux comptes : dernier compte + réceptions − ce que les lots y ont pris à leurs vérifs.

- **Compter** : scannez l'étiquette de comptage du stock (« Combien de … en stock ? ») au téléphone ou au poste,
  ou **Compter le stock** dans le type d'item (poste) ou sur la tâche. Le compteur propose le stock estimé ;
  comptez ce qui est au stock (pas dans les lots) et enregistrez. L'écart avec l'estimation est noté dans le
  journal. Réservé à la gestion et aux admins.
- **Recevoir** : dans le type d'item (poste), le nombre reçu puis **Reçus au stock** : le stock estimé augmente
  d'autant, sans étiquette.
- **Tâche « Compter les … »** dans la Gestion de la TECH : tous les mois pour les deux premiers comptes (le temps
  de connaître la consommation), puis selon ce qui sort du stock, comme les vérifs des rangements (de 1 à
  6 mois : plus ça sort, plus souvent). L'échéance apparaît aussi dans les **Évènements à venir**.

Le stock estimé sert à l'état des stocks, aux minimums recommandés et aux commandes conseillées, comme pour les
items étiquetés.

## Les types d'items

Onglet **Types d'items** : nom, description, stock minimum, périssable, taille de paquet par défaut.
Le **code** ne change jamais (il est dans les étiquettes). Modifier le minimum met à jour les alertes
immédiatement.
