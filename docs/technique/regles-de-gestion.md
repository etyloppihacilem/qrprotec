# Règles de gestion

Ce document décrit ce que fait le logiciel, du point de vue des données, quand on vérifie, réassortit,
scelle ou reçoit du matériel. Le code de référence est `database/inventory/services.py` ; l'état
affiché d'un lot est calculé dans `database/inventory/serializers.py`.

> **Trois implémentations à garder synchrones.** La répartition des items scannés entre plusieurs
> lots et le calcul « quels lots seraient complets » existent :
> - côté serveur : `services.assign_items` et `services._complete_lots` (font foi) ;
> - côté poste : `plan_verif` (`app/src/core/verif_plan.cpp`, appelé par `App::plan_verif`) et
>   `App::partial_verif_lots` (`app/src/app/app_verifs.cpp`) ;
> - côté téléphone : `planVerif` (`database/inventory/web/app/verif-plan.js`, appelé par `planSession`) et
>   `partialLots` (`web/app/actions.js`).
>
> Les fronts ne s'en servent que pour l'aperçu et pour proposer les bons boutons, mais un écart
> donnerait un aperçu faux. Toute modification de ces règles se fait aux trois endroits.
>
> Les **scénarios de vérif communs** (`tests/verif-scenarios/*.json`) le vérifient : chacun décrit des
> lots, des items et des scans, avec le lot attendu de chaque item, les lots complets et les périmés à
> jeter. Le serveur, le front web et le poste jouent les mêmes fichiers (voir
> [leur LISEZMOI](../../tests/verif-scenarios/LISEZMOI.md)). Un cas de vérif nouveau ou corrigé
> s'ajoute d'abord là.
>
> De même, l'état d'un lot (`lot_state`, `aggregate_tree`) est calculé par le serveur et renvoyé dans
> `state` / `effective` ; les fronts l'affichent sans le recalculer.

## Stock et lots

Un item actif est **dans un lot** (`location` renseigné) ou **en stock** (`location` vide).
Exception : un lot dont le type est un **rangement** (`LotType.storage`, une armoire, un tiroir)
compte comme du stock. `services.in_stock_q()` est le seul filtre à utiliser pour « en stock ».

Tous les rangements sont dans **le Stock** (`Lots.stock()`, type `models.STOCK_LOT_TYPE`), lot global
créé par la migration 0024 : ni création ni archivage par les utilisateurs, toujours un rangement
unique. Un rangement a pour parent le Stock (par défaut) ou un autre rangement ; un lot ordinaire
n'est jamais rangé dans un rangement (`views.parse_parent`). Plusieurs rangements se vérifient donc
ensemble comme les sous-lots d'un lot global. Un rangement n'a pas de contenu attendu : pendant la
vérif, ses items connus sont ses attendus (par type dans les fronts), et en vérif partielle il n'est
complet que si tous ses items ont été scannés (`services._complete_lots`, `planSession`,
`App::plan_verif`).

L'état des stocks (`services.stock_status`) compte, par type : stock frais, stock périmé, en lots
(frais / périmés), périmant sous 30 jours, disparus. Le seuil d'alerte compare le **stock frais**
(hors lots, non périmé) à `ItemType.min_quantity`.

## La vérif

Une vérif répond à « qu'y a-t-il vraiment dans ce lot ? ». L'utilisateur scanne **tout** le contenu
puis valide. `services.perform_verif(lot, iids, identity, partial)` :

1. **Périmètre** : le lot demandé et tous ses sous-lots actifs (`verif_lots`). Plusieurs lots peuvent
   être demandés ensemble s'ils ont le même lot global (sinon erreur, contrôlé par
   `views.verif_targets`).
2. **Destination de chaque item scanné** (`assign_items`), voir plus bas.
3. **Remplacements** : pour chaque (lot, type), un périmé scanné (ou signalé inutilisable, ou
   désactivé) est marqué `replaced` et sort du lot, à jeter, dès que le lot a **son minimum d'items
   frais** de ce type parmi les scans, que ces frais viennent d'arriver ou y soient déjà
   (`services.discardable`). C'est le geste « je remplace le sérum périmé par un neuf », ou « il y a
   déjà un neuf, je jette le périmé » : les fronts le suggèrent au scan (« retirez-le du lot et
   jetez-le »). Sans assez de frais, le périmé **reste** dans le lot, à remplacer, et le lot est
   incomplet faute du minimum. Un périmé scanné qui **n'était pas dans ce lot** (stock, autre lot,
   hors lot) n'y entre jamais : il est `replaced`, à jeter, quel que soit le compte (« ne le mettez
   pas dans le lot : jetez-le »). Dans le suivi en direct, les vérifs récentes et le compte rendu, un
   périmé à jeter n'est pas en rouge (gris « à jeter »). Un item dont seule la révision est en retard n'est pas jeté : il n'est
   remplacé que par un frais nouvellement arrivé. Un lot est **complet** dès qu'il a le minimum
   d'items frais par type : un périmé en trop ne le rend pas incomplet (vérif et état du lot).
4. **Présents** : `status=active`, `missed_verifs=0`, `last_seen*` mis à jour, rangés dans leur lot.
   Un item `missing` scanné est réactivé.
5. **Non vus** : les items actifs ou disparus du périmètre qui n'ont pas été scannés voient
   `missed_verifs` augmenter. Ils passent `missing` (**disparu**) s'ils sont périmés, ou après
   `QRPROTEC_MISSING_AFTER_VERIFS` vérifs manquées (3 par défaut). Ils restent rattachés au lot :
   un item oublié une fois dans le fond du sac n'est pas perdu. Exception : un item à **étiquette à
   déchirer** (`ItemType.tear_off`, ex : sachet de sérums phy) non scanné passe `missing` tout de
   suite : l'étiquette est arrachée à l'ouverture, l'ensemble est utilisé (rapport `torn`). En vérif
   partielle, un tel item non scanné ne retient pas son lot (même règle dans `services._complete_lots`,
   `planSession` du front web et `App::plan_verif` du poste).
   Un item **hors définition** du lot (type ni attendu ni sous-type d'un attendu à unités, dans un lot
   ordinaire qui attend quelque chose) non scanné passe aussi `missing` tout de suite, puis est **oublié** :
   il quitte le lot (`location` vide, ligne « oublié du lot » au journal) et n'est plus listé dans sa fiche
   ni dans ses vérifs. Rien ne l'attendait ; scanné plus tard, il revient comme tout item disparu
   (`services._forget_extra`).
   Un item **non consommable** (`ItemType.consumable` faux, ex : lecteur de glycémie) non scanné
   dans un lot ordinaire vérifié en a été retiré : il passe **hors lot** (`status=loose`, sans lot,
   `missed_verifs=0`, mouvement `move` vers le stock, opération `remove`, rapport `loose`), sans
   compter comme utilisé ni manquant (`services.leaves_lot`). Hors lot, il n'est ni dans les lots ni
   dans le stock (`stock_status` le compte dans `loose`) et une vérif du stock qui ne le voit pas ne
   le signale pas. Il entre en stock quand il est scanné (vérif du stock ou d'un rangement) ou remis
   en stock à la main (`items/to-stock`, fenêtre Stock du poste). Il ne retient pas non plus son
   lot en vérif partielle. Dans un rangement du stock il manque comme les autres. Sorti du stock
   sans lot, il reste `out` jusqu'à son retour (`out_deadline` vaut `None`).
   Un item **facultatif** (attendu `LotRequirements.optional`, seulement du non consommable sans tâches :
   `ItemType.can_be_optional` ; ou tout item d'un sous-lot `Lots.optional`, `services.optional_types`)
   non scanné reste où il était : ni manquant, ni hors lot, et il ne retient pas son lot. Scanné, il
   est compté et placé comme les autres. Un attendu facultatif a `required` 0 (`expected` donne le
   nombre prévu, `optional` vrai) : toutes les règles de complétude restent les mêmes. Un sous-lot
   facultatif l'est **à la vérif seulement** : son état compte dans celui du lot global, jugé sur tout
   son contenu (`expected`, pas le `required` 0 de la vérif), mais sa date de vérif ne vieillit pas le
   lot global ; jamais vérifié il est `optional` (vert) et pas `never`. « Vérif complète » (`full` dans POST verifs, bouton de la gestion et
   des admins du front web) : `perform_verif(strict=True)`, rien n'est facultatif pour cette vérif.
   Sous-lot facultatif **à ouvrir de temps en temps** (`Lots.optional_periodic`, boîte de piles) : entre
   deux échéances (`periodic_label_only`), il n'est vérifié que si son étiquette est scannée (`labels` de la
   vérif, sans toucher à son contenu ni à `content_checked`) ou un de ses items ; sinon il reste tel quel. À
   l'échéance (`Lots.optional_due` passée) ou jamais ouvert (`periodic_due`), `optional_lot` est faux : il faut
   l'ouvrir. Une vérif de son contenu pose `content_checked` et `optional_due` = aujourd'hui +
   `storage_checks.optional_interval` (temps qu'un quart du contenu soit consommé, ou deux utilisations du lot,
   borné de 1 à 6 mois). La fiche porte `optional_set` (case de la gestion) à côté d'`optional` (l'effet).
   **Révision** (`ItemType.revision_months` > 0, non consommable seulement : `has_revision`) : chaque
   item a `revision_due`, posée à la réception (`add_items`) et à l'activation sur le type, à
   aujourd'hui + la périodicité (`add_months`, dernier jour du mois s'il n'existe pas). Une révision
   (`POST items/<iid>/revision/`, gestion et admin, `services.revise_item`) exige toutes les
   `revision_tasks` cochées, enregistre un `ItemRevision` et l'opération `revision`, et pose la
   prochaine date (saisie, après aujourd'hui, ou par défaut aujourd'hui + la périodicité). En retard
   (`revision_due` < aujourd'hui, `Items.revision_late`) : avertissement si `revision_usable`, sinon
   l'item est à remplacer comme un périmé (`needs_replacement`, et `revision_blocked_q` dans les
   filtres du scellage, du stock et du stock bas). `_lot_core` donne `next_revision`,
   `revision_late_count` et `revision_soon_count` (30 jours) ; `check_alerts` les met dans
   le résumé quotidien `expired_daily` (en retard ou dans les 7 jours, `services.maintenance_due`).
   **Désinfection** (`ItemType.disinfection_months` / `disinfection_tasks` / `disinfection_usable`,
   `Items.disinfection_due` / `disinfected_at` / `disinfected_by`) : mêmes règles que la révision, suivie à
   part (`models.MAINTENANCE` décrit les deux). `POST items/<iid>/revision/` prend `kind` (`revision` par
   défaut, `disinfection`), `services.maintain_item` ; `ItemRevision.kind`. `needs_replacement` et
   `revision_blocked_q` couvrent les deux retards bloquants ; `_lot_core` donne aussi `next_disinfection`,
   `disinfection_late_count`, `disinfection_soon_count`. **Date saisie à la main** (`POST
   items/<iid>/maintenance/date/`, gestion/admin, `services.schedule_maintenance`) : `last_done` (passée, pose
   `*_at`/`*_by` et un `ItemRevision` `manual`) et/ou `next_due` (par défaut `last_done` + la périodicité,
   peut être passée), opération `revision`/`disinfection` au journal. `item_dict.maintenance` : les deux sous
   une même forme, avec `cycle_start` et `cycle_month` (mois en cours du cycle).
   **Évènements à venir** (`tasks.events`, `GET events/?days=` poste, `POST events/summary/` web, gestion/admin,
   90 jours par défaut) : révisions et désinfections (retard compris), péremptions (`upcoming_expiries`),
   départs prévus, étiquettes clés et badges qui expirent ; triés par date puis gravité.
   Plus de `upcoming` dans `todo()`.
   **Révision et désinfection d'un lot** (`Lots.revision_months` / `revision_due` / `revised_at` / `revised_by`
   et `disinfection_*`, mêmes noms que pour les items dans `MAINTENANCE`, cellule du VPS) : jamais bloquantes.
   `POST lots/<id>/maintenance/` (gestion/admin, `services.maintain_lot`) avec `kind` (`revision` ou
   `disinfection`) : `months` (périodicité, 0 retire), `done` (faite maintenant, `next_due` facultatif) ou
   `last_done` / `next_due` à la main ; une désinfection faite (ou `last_done`) vaut aussi pour les sous-lots suivis (`_disinfect_sub_lots`, sans faire reculer une date plus récente), pas la révision ; `POST lots/<id>/disinfection/` reste (`kind` imposé). `_lot_core`
   `lot_revision` / `lot_disinfection` (`serializers.lot_maintenance`, même forme que `item_dict.maintenance`,
   avec `lot` et `lot_name`) ; évènements `revision` / `disinfection` avec `lot_maintenance`, tâches « Révision du
   lot » / « Désinfection du lot » à 30 jours, phrases dans `check_alerts`. Réglage au poste : fiche du lot,
   onglet Entretien. `GET maintenance/` (poste,
   gestion) : Items > Entretien, `items` (non consommables ou suivis) et `lots` suivis.
   **Items à tâches** (`ItemType.tasks`, étiquette de tâches `<base>/task?id=IID`) : les fronts
   n'envoient l'item dans les scans de la vérif qu'une fois toutes ses tâches cochées et validées
   (web `openTasks`/`addItem`, poste `ScanEntry.tasks_pending`, hors de `ScanStack::iids`). Le
   serveur n'a donc pas de règle à part : un item dont les tâches ne sont pas faites est non vu.
   Item à tâches à remplacer (`expired` : périmé, désactivé, inutilisable) : le web montre sa fiche
   (`#replace-item`) avant les tâches ; le poste clignote en rouge sans fenêtre de tâches et
   l'envoie dans les scans comme un périmé.
6. **Exigences** (`requirements_status`) : seuls les items vus à la dernière vérif (ou ajoutés depuis,
   `missed_verifs == 0`) et non périmés comptent comme présents. Le lot est **complet** si chaque
   ligne du contenu attendu est atteinte et qu'il ne contient aucun périmé.
7. **Écriture** : une ligne `Verifs` par lot vérifié, une `VerifItem` par item, `last_verif*` du lot,
   effacement de « vérif recommandée ».
8. **Effets de bord** : scellés brisés (voir plus bas), notification web « vérif incomplète »
   (désactivée par défaut), contrôle des seuils de stock pour les types touchés.

La **vérif du stock** (`lot=None`, `POST /api/stock/verif/`, poste en mode privilégié) suit la même
logique sur les items hors lots : un item scanné revient en stock, sauf s'il est dans un rangement
(il y reste). Les items rangés dans un rangement ne sont pas signalés manquants : on vérifie un
tiroir comme un lot.

### Items sans étiquette et items comptés

Un type `physical=False` (**item sans étiquette**) n'a pas d'étiquette. **Coché** (non compté) : la vérif envoie `checked` ({lot: [types]}) ;
un type attendu non coché est gardé dans `Lots.unchecked` et manque jusqu'à la vérif suivante.
**Compté** (`counted=True`, sucres, gobelets) : la vérif envoie `counts` ({lot: {type: nombre}}, scans
`check` avec `info.counted` et `info.count` côté web et WebSocket). `counted.apply_verif_counts` garde le
compte dans `Lots.counts` et journalise l'écart avec la vérif d'avant dans `CountMovement` : `used` si moins
(consommation), `refill` si plus, avec un `refill` négatif sur le stock (`lot` nul). Le lot est complet
avec au moins le minimum (`_complete_lots`, `planVerif`, `plan_verif`, scénarios 18 à 20) ; non compté, le
type est dans `unchecked`. Jamais compté : `present` = 0, et le premier compte est un `refill` depuis 0 (mise en
place du lot, pris dans le stock).

Étiquettes de comptage : `<base>/count?lot=<lot>&t=a,b` (une par emplacement du lot, `count_labels` du lot
au poste) et `<base>/count?t=a[&r=<rangement>]` pour le stock (`count_url` du type ; `ItemType.count_storage` :
rangement où elle est collée, ses étiquettes dans les `count_labels` du rangement, `stock` vrai). Stock : `POST /api/counts/stock/`
(`counts` : compte à la main, gestion et admin, poste ou web ; sans `counts` : lecture), `POST
/api/counts/reception/` (poste). Tâche `Compter les …` : `counted.count_schedule`, tous les mois pour les
`FIRST_COUNTS` (2) premiers comptes, puis `storage_checks.interval_days` sur ce qui sort du stock.

### Répartition des items entre les lots

Quand une vérif couvre plusieurs lots (un lot et ses sous-lots, ou plusieurs sous-lots scannés
ensemble), chaque item scanné doit aller quelque part (`assign_items`) :

1. un item **déjà rangé** dans un des lots de la vérif y reste ;
2. un item **venu d'ailleurs** (stock, autre lot), en traitant les frais avant les périmés : dans le
   premier lot (ordre de l'arborescence) qui en attend encore (déficit > 0) ;
3. sinon dans le premier lot dont le contenu attendu contient ce type ;
4. sinon dans le premier lot de la vérif (le lot scanné).

Le « déficit » part du contenu attendu, diminué des items frais déjà rangés et rescannés.

### Vérif partielle

Si une vérif groupée est validée alors que certains lots sont incomplets, le bouton « Vérif
partielle » (`partial=true`) ne vérifie que les lots **que les items scannés rendent complets**
(`_complete_lots`). Un lot dont aucun item n'a été scanné n'est retenu que s'il est vide (sinon tout
son contenu serait déclaré manquant). Les items scannés destinés aux autres lots y sont **ajoutés en
réassort** (voir ci-dessous) sans toucher au reste de leur contenu.

Cas d'usage : on a refait le sac O2 du B+ mais pas le sac de soin ; on scanne les deux étiquettes
clés et le contenu du sac O2, la vérif partielle valide le sac O2 seul.

## Le réassort

Ajouter des items à un lot **sans** vérifier tout le lot (`services.move_items`,
`POST /api/lots/<id>/add/`). Les autres items du lot ne sont pas touchés. Le lot passe **« vérif
recommandée »** (`verif_recommended`, orange) avec le nombre d'items, la date et l'auteur, jusqu'à la
prochaine vérif : la personne suivante sait qu'il faut tout recompter. Un lot incomplet reste rouge.
C'est le cas pour **tout** réassort (« Ajouter au lot », vérif partielle, web comme poste) tant que le
réglage **Réassort : vérif recommandée pour les suivants** (`ServerSettings.restock_verif_recommended`,
coché par défaut, poste > Réglages > Règles du serveur) est coché (`services.apply_restock`).

Décoché, c'est le **crédit de confiance** (`services.restock_credit`) : un réassort remet le lot au
vert (« réassorti »), même rentré d'une liste ou marqué utilisé, tant que le lot n'a pas eu plus de
`restock_credit_outings` sorties (3 par défaut) ni plus de `restock_credit_days` jours (15 par
défaut) depuis sa dernière vérif complète. Au-delà, le réassort le passe en vérif recommandée. Une
sortie (`Lots.outings`, remis à 0 par une vérif complète) = une liste de départ validée avec le lot
(et ses sous-lots ; « Rouvrir le départ » la retire) ou le lot marqué utilisé. Un scellé ouvert reste
orange. La fiche web indique le crédit restant (`restock_credit` du lot).
Le crédit a aussi un plafond d'items, la **fiabilité du réassort** : `Lots.restocked_items` compte les
items réassortis depuis la dernière vérif complète (remis à 0 par elle) ; au-delà de
`restock_credit_items` (20 par défaut), vérif recommandée (`restock_credit` renvoie `items_left`).
Ranger des items dans un **rangement** n'est pas un réassort (pas d'orange) : c'est l'usage normal
d'une armoire.

### Réassort noté en poste

`restock_notes.py`, modèle `RestockNote` (un par lot et type d'item : `quantity` à remettre, `consumed`
anciens items à retirer, `from_verif`). `POST /api/lots/<id>/restock-notes/` (secouriste connecté,
`{type, add|quantity}` ; sans type : liste et types proposés, le plus utilisé du lot en tête :
`Lots.restock_usage`, absences `used` non annulées sur un an, recalculé par `update_usage` au démarrage de
`manage.py serve` puis chaque jour) ; refusé pour un lot inactif, un
rangement, un lot scellé ou une vérif en cours (`edit_refusal`). Baisser une quantité n'est permis à un secouriste que sur ses propres ajouts des `UNDO_MINUTES` (5) dernières minutes (`RestockNote.recent`, `undoable`) ; gestion et admin au-delà après confirmation (`confirm`, erreur `confirm_undo`). Une liste non vide met le lot en
`restock` (orange). `POST /api/lots/<id>/restock/` (« Faire le réassort », même authentification que
`/add/`) : chaque item scanné va au lot qui a noté son type, sinon à un lot où ce type manque, sinon
au lot scanné (`move_items`, journal `noted_restock`) ; les items scannés déjà dans le lot sont vus
présents (`present` de la réponse) : ils ne bougent pas ; les `consumed` plus anciens items du type
(péremption la plus proche d'abord), hors items scannés, passent `missing` ; les quantités baissent, les lignes vides
disparaissent. Une vérif incomplète remplace la liste par ce qui manque (`after_verif`), une
complète la vide. Le web et le poste envoient un réassort où tout le lot a été scanné (plus rien
d'attendu) comme une vérif complète (`POST /api/lots/<id>/verif/`) au lieu de `/restock/`. `POST /api/lots/<id>/required/` (gestion/admin) : `verif_required`, état
`required` rouge jusqu'à une vérif complète, sous-lots compris. Les changements partent sur
`/ws/restock` (voir websockets.md).

Remettre des items en stock (`POST /api/items/to-stock/`) utilise la même fonction avec `lot=None`.

Certains items sont **refusés** (`services.move_refusal`) : ils restent où ils sont et reviennent dans
`refused` (iid et raison), affichés par le poste et le web. Si aucun item ne bouge à cause d'eux, toute
l'opération est refusée.

- un item **supprimé** ou **remplacé** (jeté) ne revient jamais par un réassort ni un retour en stock :
  la gestion le restaure d'abord (`items/<iid>/restore/`) ;
- un item **périmé**, signalé inutilisable ou désactivé n'entre pas dans un lot ordinaire (il est à
  jeter). Le stock et ses rangements l'acceptent : il y attend d'être jeté ;
- sous un **nom déclaré** (clé du lot, sans badge), seuls les items en stock ou déjà dans le lot (ou
  ses sous-lots) peuvent y être rangés : la clé d'un lot ne permet pas de vider un autre lot, ni d'en
  briser le scellé.

Les **options de débug** du poste (réglage « Activer les options de débug », section Débug) lèvent ces
refus pour construire des lots inacceptables en vrai et tester l'affichage. Le poste envoie
`"debug": true` ; le serveur ne l'accepte que d'un administrateur connecté sur un poste
(`views.debug_options`) et répond 403 à tout autre, sans ignorer la demande.

## Sortie du stock sans lot

Du matériel pris dans la réserve sans passer par un lot (intervention, prêt) : on scanne les items
**sans** étiquette de lot, et le bouton de vérif devient **« Sortir N item(s) du stock »** (web et
pile de scans du poste). `services.mark_out`, `POST /api/items/out/` (même identité qu'une vérif) :

- seuls les items en stock (hors lot ou dans un rangement) sortent ; un item d'un lot est refusé
  (il faut scanner le lot), un item déjà sorti repart pour un nouveau délai ;
- l'item passe `out` (« sorti »), quitte le stock (`location=NULL`, plus compté dans le stock ni
  attendu par la vérif du stock), avec un mouvement `out` et une opération « Sortie du stock » ;
- s'il est scanné ensuite (vérif, réassort, retour en stock), il redevient `active` comme un disparu
  retrouvé ;
- sinon, `services.expire_out_items` (lancé par `check_alerts` chaque matin) le compte comme
  **utilisé** : `missing` avec un mouvement `used` (consommation des prévisions), opération « Sortie
  non revenue ». Délai : `QRPROTEC_OUT_DAYS` jours (30) après la sortie, ou sa péremption si elle tombe
  avant. Retrouvé plus tard, l'utilisation est annulée comme pour toute absence.

## Départs en poste

`departs.py`, `POST /api/departs/…` (public, utilisateur connecté : badge ou session). Un `Depart`
(identifiant de 12 caractères) tient ses lots (`DepartLot`), son matériel en plus (`DepartItem` :
un consommable scanné, ou un type non consommable avec une quantité) et, s'il est prévu, son
matériel prévu par type (`DepartPlan`) et ses secouristes (`members`). Les listes de matériel
(`Checklist`) sont supprimées (migration `0101` : listes sorties closes, lots en vérif recommandée).

- **Étapes** (`stage`) : `planned` (prévu), `prep` (on prend le matériel), `out` (en poste), `back`
  (retour), `closed`. L'étape affichée (`step_of`, 1 à 6) précise `prep` : 1 rien de pris, 2 des
  vérifs à faire, 3 liste de courses d'un départ urgent, 4 prêt à partir.
- **Droits** : tout connecté crée un départ (`prep` tout de suite, il en fait partie) et agit sur
  tous les départs en cours (qui agit en devient un des secouristes). Les rôles `chef`, `gestion` et
  `admin` (`LEAD_ROLES`) prévoient un départ (date, secouristes, matériel par type de lot ou d'item)
  et cochent **Départ urgent**. Annuler (`cancel`, avant de partir, rien n'est sorti) : le créateur,
  ses secouristes, `LEAD_ROLES`.
- **Prendre** (`scan`, `add-lot`) : l'étiquette d'un lot le prend avec ses sous-lots ; un sous-lot
  pris rejoint son lot ; un sac d'un B+ de référentiel se prend seul, le B+ est pris quand tous ses
  sacs le sont. Refusés : rangement du stock, lot archivé, sous-lot à place fixe (on prend son lot),
  lot tenu par un autre départ. `add-lot` (à la main) seulement pour un type **Pris sans scanner au
  départ** (`LotType.depart_no_scan`, ex : le VPS). Un consommable scanné doit être en stock ; un
  item non consommable (talkie, tablette) ne se scanne pas : `count {type, delta | quantity}`.
- **Au départ** (`depart_show` : `featured`, `normal`, `hidden`) sur `LotType`, `ItemType` et `Lots`
  (`''` : comme son type). `GET options` propose les mis en avant d'abord (les plus pris des 90
  derniers jours en tête), sans les masqués ; sont masqués d'office les lots archivés, rangements,
  sous-lots à place fixe, sacs d'un lot, et les types archivés, sans étiquette, comptés ou masqués des
  recherches du web. Un scan prend quand même un lot ou un item masqué.
- **Vérifs avant de partir** : pour chaque lot pris, ses lots (lui ou ses sous-lots) dont l'état
  demande une vérif (`VERIF_STATES`, plus `never` / `incomplete` pour un lot sans sous-lot). Le
  réassort est proposé à la fin de chaque vérif, comme d'habitude ; un lot pris en scannant son étiquette
  (pas à la main) ne la redemande pas à sa vérif tant que le départ est en préparation et que la plupart des
  items scannés sont déjà rangés dans le lot (`views.depart_label`, `departLabelOk` du web, poste
  `verif_depart_label`). Réglage
  `departure_full_verif` : vérif complète de chaque lot pris. **Départ urgent** : seulement les lots
  rouges, avec une liste de courses tout de suite (`_shopping` : ce qui manque au minimum, périmés,
  signalés et désactivés comptés manquants, réassort noté pas fait).
- **Partir** (`leave`) : avec des vérifs à faire, 409 `confirm` et la liste des lots, sauf `force`
  (trace `unverified` sur le lot du départ et dans le journal). Les consommables passent `out`
  (`services.mark_out`), les sorties sont comptées (`count_outing`) ; opération `depart` au journal.
- **En poste** : on note le réassort sur chaque lot (`restock_notes.py`).
- **Retour** (`back`) : un consommable rescanné revient tout de suite à sa place d'origine : le
  rangement du stock d'où il est sorti (`from_lot` de son dernier mouvement `out`, s'il est toujours
  actif), sinon le stock sans rangement (`services.return_to_origin`, `last_seen_while=depart`) ; on
  fait confiance aux secouristes pour le ranger au bon endroit. Le rangement ne passe pas orange : la
  Gestion de la TECH propose sa vérif (« Vérifs du stock ») quand son délai de vérif est passé
  (`storage_checks.py` : temps pour qu'un quart du contenu sorte, au rythme des mouvements `move`,
  `out`, `used`, `discarded` partant du lieu sur `FORECAST_HISTORY_MONTHS`, borné entre 30 et 182
  jours ; compté depuis la dernière vérif du lieu ou du stock entier, sinon depuis la création du
  rangement ; évènement `storage_verif` dans « À venir »). Minimums recommandés : `min_advice.py`
  (ajouté à `/api/stock/forecast/` et à son résumé web sous `min_advice`, lecture seule au web, tâche
  `orders` « Relever les minimums en stock »). Les items du stock sans rangement sont « Sans
  rangement » et leur rangement est la dernière tâche du TECH (catégorie `unsorted`, seulement s'il
  existe des rangements). Le Stock n'a pas d'étiquette : dès qu'il existe un rangement, le stock sans
  rangement n'a plus de vérif périodique (`storage_checks.schedule` ne le planifie que sans aucun
  rangement et s'il contient des items) ; ce qui y est posé est à ranger, pas à vérifier.
- **Clore** (`close`, depuis `out` ou `back`, `close-preview` dit ce qui va se passer) : les lots non
  scellés passent `verif_recommended` avec `back_from_list` (nom du départ), effacé à leur prochaine
  vérif ou à l'ouverture de leur scellé ; les consommables pas rentrés encore `out` passent `missing`
  avec un mouvement `used` ; le réassort noté pas fait reste sur les lots (orange).
- **Jamais de clôture automatique** : 24 h après le départ (`LATE_HOURS`), une notification
  `depart_late` (gestion, admins) une seule fois (`late_notified`), et la tâche « Départ pas clos »
  dans la Gestion de la TECH. Départs clos montrés 3 jours, purgés avec l'historique.
- **En direct** : chaque changement est annoncé sur `/ws/restock` (`{"type": "departs", "ids"}`),
  web et poste relisent les départs ; tout le parcours se fait à plusieurs en même temps.

## Lots et sous-lots

Un lot peut avoir un **lot parent** (`Lots.parent`). Exemples réels :

```
VPS 1 (regroupement, rien d'attendu)
├── Armoire cellule
├── B+ 1 (regroupement)
│   ├── Sac de soin
│   └── Sac O2
└── Lot DSA
```

Décisions (prises avec le responsable du projet, voir [decisions.md](decisions.md#sous-lots-comme-vrais-lots)) :

- Un sous-lot est un **vrai lot** : son propre type, ses propres étiquettes publique et clé, ses
  propres vérifs. On peut vérifier le sac O2 seul.
- La **clé d'un lot couvre ses sous-lots** : scanner l'étiquette clé du B+ autorise la vérif
  du sac de soin et du sac O2. Dans l'autre sens, **une seule étiquette clé d'un sous-lot
  suffit** pour valider la vérif de tout le lot global (le sac O2 pour le B+, un rangement pour
  le Stock) : le sous-lot est envoyé dans `lots` avec sa clé, et `verif_targets` accepte la
  vérif dès qu'une des clés est valide. Même règle dans les fronts (`keyMissing`,
  `App::verif_key_ok`). Cette clé n'est exigée que sous un nom déclaré (option du serveur) : avec
  un badge, `views.require_label` demande seulement l'étiquette (publique, clé ou du scellé) d'un
  des lots vérifiés, d'un de leurs sous-lots ou d'un lot qui les contient, scannée pendant la vérif
  (`labels`, ou celles des autres participants de la vérif à plusieurs). Même règle dans les fronts
  (`labelMissing`, `App::verif_label_missing`). Le réassort (`/add/`) suit la même règle.
- **Vérif groupée** (API) : `lots` peut contenir plusieurs lots du **même lot global** (`POST /api/verifs/` avec `lots: [{id, key}, …]`). Les attendus
  s'additionnent.
- **Vérif en cascade** : toute vérif d'un lot qui a un lot global charge la **racine** et se
  déplace dans l'arbre (`state.path`, `App::VerifSession::path`). Chaque lot est validé à part,
  aussitôt (`POST /api/verifs/` avec `lots: [{id}]`, `keys: [{id, key}]`, `exclude: [ids]`,
  `step: true`) :
  - `keys` : n'importe quelle clé valide d'un lot du **même lot global** autorise
    (`views.key_holders`, `verif_lots(holders=…)`), plus les clés des participants de la vérif
    commune ;
  - `exclude` : sous-lots **stricts** du lot validé laissés de côté (déjà validés dans cette cascade,
    pas ouverts, ou en cours chez un autre participant) ; `perform_verif(exclude=…)` les retire avec
    leurs descendants, rien n'y est déclaré manquant. Un id hors de l'arbre ou le lot validé lui-même
    : 400 ;
  - un scan appartient au niveau où il a été fait : un item rangé dans un lot hors du niveau y a été
    trouvé, il y compte et y est déplacé (`assign_items(cascade=True)` le traite en nouvel arrivant
    quand son lot n'est pas sous `places[iid]`, même règle dans `planSession` / `App::plan_verif`) ;
    on ne change de lot qu'en scannant son étiquette. Seul un item d'un sous-lot du niveau y fait
    entrer ; un item d'un sous-lot déjà validé dans la cascade est refusé ; l'étiquette d'un scellé est
    envoyée tout de suite. Étiquette ou scellé d'un lot hors du niveau alors que le niveau est complet
    (rien d'attendu ne manque, clé connue, pas de lot scellé) : le niveau est validé automatiquement
    (`leaveCompleteLevels` / `App::leave_complete_level`), en remontant tant que le lot scanné n'est
    pas dedans, puis on y entre. Niveau incomplet où des scans ont été faits (et où personne d'autre
    n'est, au web) : popup « Passer à … ? » (`leaveLevelPopup` / `App::ask_leave`) : valider incomplet
    (`validateStep(false, true)` / `submit_step`), passer sans valider (le niveau reste à faire, ses
    scans gardés) ou rester. Popup ignorée : le scan suivant vaut
    « passer ». Niveau incomplet sans scan : on passe au lot scanné sans question.
    Bouton « ← parent » (`leaveUp` / `App::leave_level_validated`) : le niveau est validé en le
    quittant, complet ou incomplet sans question (`validateStep(false, true)` / `submit_step`) ; sans
    scan dans le niveau, on remonte sans rien enregistrer ; étiquette du lot ou clé manquante (ou, au
    web, niveau incomplet où un autre participant est encore), on remonte sans valider, scans gardés.
    Le fil (noms des lots au-dessus) remonte toujours sans valider.
    Remonter sans scan dans un niveau (`goUp` / `App::leave_level`) : il n'est plus « commencé », et
    un lot validé rouvert par « Le refaire » (`state.reopened` / `verif.reopened`) redevient validé.
    Vérif à plusieurs : un lot validé par un autre participant (`team.done`) est noté validé sauf si
    l'on y est encore ou qu'on y a des scans pas encore validés (`working`).
  - Vérif lancée sur un sous-lot à scellé obligatoire (`started_in` / `state.startedIn`) : validé
    complet, la cascade se termine sur son compte rendu (raccourci « Sceller » au poste) au lieu de
    remonter au lot parent.
  - Suivi : les participants de même identité (même personne sur deux pages) sont regroupés
    (`LiveSession.people`) ; la validation de l'un vaut pour les autres.
  - Vérif commune : `step` garde la session live (`LiveHub.step`) : les lignes validées vont dans
    `team.done`, les entrées envoyées sont retirées, les autres reçoivent `{type: 'step'}`. Chaque
    participant publie son niveau (`level`). `leave` sort de la session sans la terminer ; une
    session en cascade n'est jamais enregistrée seule à l'abandon (tout est déjà envoyé).
    `LiveHub.leave_cascade` : quand le dernier participant **connecté** termine (`leave`, ou `finish: true` avec la
    validation du lot global), la session est close (`done` avec `lots` et `incomplete`, affichée « Terminée »),
    même si des participants déconnectés y restent ; sans lot validé elle est retirée. Abandonnée (`LOST_KEEP`)
    avec des lots validés, elle est close de la même façon.
- **État global** (`serializers.aggregate_tree`) : le lot global prend le **pire état** de ses lots
  (vert < orange < rouge) ; sa dernière vérif est la **plus ancienne** des dernières vérifs de ses
  lots (aucune si l'un n'a jamais été vérifié).
- Un lot qui n'attend rien, ne contient rien et a des sous-lots est un **simple regroupement** : il
  ne compte pas dans l'état global.
- Un sous-lot d'un lot **scellé intact** est considéré valide (« Dans un lot scellé ») tant qu'il ne
  contient pas de périmés.
- Un cycle de parents est refusé (`views.parse_parent`) ; les parcours (`ancestors`,
  `descendants`) se protègent quand même contre les boucles.

Non fait (piste d'évolution) : déclarer au niveau du **type** de lot les sous-lots attendus (« un B+
contient un sac de soin et un sac O2 »). Aujourd'hui l'arborescence se construit lot par lot.

## Les scellés

Un lot complet peut être **scellé** (`services.seal_lot`) : un scellé physique numéroté est posé et
une étiquette de scellé est imprimée (`seal?lot=…&s=CODE`) ; scannée hors vérif, elle ouvre la fiche du lot sans bouton de vérif tant que le lot est scellé. Tant que le scellé est intact, le lot est
**valide sans vérif** (vert « Scellé »), jusqu'à la première péremption de son contenu
(`valid_until`). Un lot scellé contenant des périmés est rouge.

- Sceller exige que le lot **et tous ses sous-lots** soient complets, sauf « Sceller quand même »
  (`force`).
- Le scellé est **brisé** (`break_seal`) par : une vérif du lot, un ajout ou un retrait d'items,
  l'ouverture d'un **sous-lot** (on ne peut pas ouvrir le sac O2 sans ouvrir le B+), ou
  explicitement « Briser le scellé ». Le code change : l'ancienne étiquette de scellé est reconnue
  comme `wrong`.
- Chaque ouverture envoie une notification web « scellé ouvert » avec la raison (une par opération).
- **Étiquette d'ouverture** (`unseal?lot=…&c=CODE`), imprimée avec celle du scellé et rangée dans le
  lot : son scan (`POST lots/<id>/seal-open/`, `services.open_seal_with_label`) brise le scellé (et
  ceux des lots parents), **sans clé ni utilisateur connecté**. Sans identité, l'ouverture est
  enregistrée `D:Anonyme (étiquette intérieure)` ; un nouvel appel identifié dans l'heure la signe
  (le front web rappelle la route après la connexion). Le code d'ouverture est gardé après
  l'ouverture et change au prochain scellage. Le lot, ses sous-lots et les lots parents ouverts avec
  lui passent en **rouge** « Scellé ouvert, vérif complète requise » (état `opened`,
  `serializers.seal_opened` : scellé ouvert après la dernière vérif, `verif_recommended`) : un scellé
  ouvert ne peut pas être utilisé (Hippolyte, 2026-12-03). Même règle au web (`lotStatus`) et au poste
  (`lot_status`). Un réassort ne suffit pas : la prochaine vérif complète, ou un nouveau scellé, le
  remet en état.
- **Scellé obligatoire** (`LotType.seal_required`, ex : kit accouchement) : un lot de ce type qui
  n'est pas scellé est toujours **rouge** (`serializers.lot_state`, `lotStatus` du front web,
  `lot_status` de l'application) : état `seal_opened` tant que `verif_recommended` est levé (scellé
  ouvert, réassort), puis `must_seal` (« doit être scellé ») après une vérif complète, jusqu'au
  prochain scellage. Jamais vérifié et incomplet gardent leurs états habituels.
- **Lot scellé pendant une vérif** : scanner l'étiquette du scellé d'un lot du même lot global pendant
  une vérif (front web, application, vérif à plusieurs) le compte comme vérifié avec ses sous-lots, sans
  l'ouvrir : `sealed` [{id, code}] de `POST /api/verifs/` (`views.sealed_targets` contrôle le code du
  scellé, qui tient lieu de clé). Son contenu n'est ni attendu ni signalé manquant, il ne reçoit pas
  d'items et son scellé est gardé (`services.perform_verif`, `intactLots` du front web,
  `App::verif_intact`). Si un de ses items est scanné, le lot a été ouvert : il est vérifié normalement.

## Paquets fermés

À la réception, on peut indiquer que les items arrivent dans un **paquet fermé** (une boîte de 25
compresses) : les 25 items sont créés tout de suite (le stock est juste), mais une seule étiquette
de paquet est imprimée. À l'ouverture (`POST /api/packs/<id>/open/`), les 25 étiquettes d'item sont
imprimées. Scanner l'étiquette du paquet dans une vérif ou un réassort compte pour tous ses items
(`ScanStack::iids()` développe le paquet). Un paquet ouvert par erreur se referme. Une fois le
paquet ouvert, son étiquette ne compte plus en vérif (web et poste) : ses items se scannent un par un.

Depuis la fiche du paquet du web, gestion et admins l'ouvrent (`POST /api/packs/<id>/send-labels/`) :
les étiquettes de ses items partent au poste (`LabelPrint` de type `pack`). `SealedPacks.labels_printed`
est rempli quand elles sont imprimées (poste : `POST /api/packs/<id>/printed/` après l'aperçu).

**Paquet pré-étiqueté** (`inventory/packs.py`) : un paquet ouvert dont les étiquettes sont imprimées
peut être refermé par une **étiquette de paquet ouvert** (`pack?id=ID&o=CLE`,
`POST /api/packs/<id>/prelabel/`, nouvelle clé à chaque fois). Elle couvre les items du paquet pas
revus depuis l'ouverture (`open_label_items`) et les compte en vérif tant qu'elle est valable : elle
casse quand une vérif scanne une partie seulement de ces items (`services.perform_verif` →
`packs.break_open_labels`), et ne vaut plus rien dès qu'un d'eux n'est plus actif ou n'est plus dans
le même lot que les autres (`packs.open_label_problem`).

## Suppression

Les utilisateurs ne suppriment pas d'items : un item perdu devient « disparu » par les vérifs. Un
responsable peut exceptionnellement marquer un item **supprimé** (raison obligatoire) et le
restaurer. Rien n'est jamais effacé de la base.

## Prévisions de stock

Calculées par `inventory/forecast.py` à chaque appel (`GET /api/stock/forecast/`, et
`POST /api/stock/forecast/summary/` avec un badge gestion ou admin pour le web) :

- **Consommation** : premières absences (`ItemMovement` `used`) non annulées sur
  `QRPROTEC_FORECAST_HISTORY_MONTHS` mois (6), par lot ; le stock (hors lot et rangements) consomme ce
  que ses lots consomment plus ses propres sorties. Une absence est annulée si l'item est revu : une
  vérif mal faite ne fausse pas la consommation.
- **Simulation** par lieu, « premier périmé, premier utilisé » : à chaque utilisation prévue, l'item
  valide le plus ancien est pris ; un item qui atteint sa date sans être pris est **perdu**. Un item
  perdu dans un lot est remplacé depuis le stock. Les items non confirmés (manqués à la dernière vérif)
  sont exclus.
- **Commande** : quand le stock projeté passe sous le minimum, quantité = minimum + N mois de
  consommation − stock restant, arrondie à `default_pack_size`, à recevoir avant cette date
  (`QRPROTEC_ORDER_LEAD_DAYS`, 15 jours, ou le réglage du poste). N vient de `order_size.py` : pour chaque
  N de `CANDIDATE_MONTHS` (1 à 12), coût sur un an = frais de port (12 / N commandes × médiane des frais du
  fournisseur le moins cher) + stock qui dort ((N mois / 2 + minimum) × prix × `HOLDING_RATE` 10 %) +
  périmés (ce qu'une commande ne consommera pas avant sa durée de vie à la réception, la réserve passant
  d'abord) ; le moins cher, le plus court à égalité. Sans prix ni frais connus : 2 mois, moins si ça périme
  avant. Les raisons (`size_why`) et les options (`size_options`) sont dans la commande conseillée.
- **Items comptés** (`counted.py`, `ItemType.counted`) : une ligne par type, stock = stock estimé
  (dernier compte + réceptions − réassorts des lots), consommation = mouvements `CountMovement` `used`
  des lots et `refill` du stock.
- **Échanges** : pour chaque item perdu, le lieu (lot non scellé ou stock) où il serait utilisé à temps,
  contre son item le plus récent, si l'échange réduit les pertes des deux lieux. Date limite : dernier
  jour où l'item peut arriver et être utilisé au moins deux semaines avant sa date. Chaque échange dit
  où est chaque item aujourd'hui (`where`, le rangement pour le stock), où ranger ce qui part au stock
  (`storage`, le dernier rangement de ce type) et ce qu'il évite de jeter (`value` = items sauvés × prix
  unitaire). Un type dont les échanges évitent de jeter moins que `ServerSettings.transfer_min_value`
  (2 € par défaut, 0 : tous ; Règles du serveur au poste) n'en propose pas (`transfers_hidden`) ; sans
  prix connu, il les garde. Faits depuis la tournée du web (`POST transfers/move/`, gestion et admin) :
  poser dans un lot demande d'avoir scanné son étiquette, un item qui n'est plus là où l'échange
  l'attendait est refusé, et ce n'est pas un réassort (pas de vérif recommandée, journal « Échange : »).

## État d'un lot (couleurs)

`serializers.lot_state`, dans cet ordre :

| Code | Couleur | Condition |
|---|---|---|
| `sealed_expired` | rouge | scellé mais contient des périmés |
| `sealed` | vert | scellé intact |
| `never` | rouge | jamais vérifié |
| `incomplete` | rouge | contenu attendu non atteint, ou périmés |
| `required` | rouge | « Vérif nécessaire » demandé par la gestion ou un admin |
| `restock` | orange | réassort noté en poste, pas encore fait |
| `recommended` | orange | complet mais réassorti depuis la dernière vérif |
| `opened` | rouge | scellé ouvert depuis la dernière vérif (`seal_opened`) : un scellé ouvert ne peut pas être utilisé, vérif complète requise |
| `list_back` | orange | complet, rentré d'un départ en poste depuis la dernière vérif |
| `verified` | vert | vérifié et complet |

## Utilisateurs, rôles et PIN

| Rôle | Poste | Téléphone |
|---|---|---|
| `normal` (Secouriste) | vérifs, pile de scans, réassort, départs | vérifs, liste des lots, départs |
| `chef` | + départs prévus (date, secouristes, matériel), départ urgent | idem |
| `gestion` | + mode privilégié : stocks, inventaire, paquets, gestion des lots | + Gestion de la TECH (lecture), demandes d'étiquettes au poste, « Rendre la vérif complète », notifications web (stock, étiquettes de lot) |
| `admin` | + Réglages, Utilisateurs, éditeur d'étiquettes | + notifications web (aussi PIN bloqué, badges) |

- Le **rôle dans l'équipe** (`fonction` : l'autorité, l'OPÉ, le TECH...) est un texte libre de
  32 caractères, `Secouriste` par défaut (aussi quand on le vide). Purement indicatif, il ne donne
  aucun droit : il s'affiche dans la liste des utilisateurs, sous « Connecté » sur le poste et sur le
  badge avec `{{fonction}}`.
- Le **badge** (QR avec matricule et clé) identifie. Il expire au bout d'un an ; le renouveler
  invalide l'ancien. **Passkey = plus de carte à renouveler** (Hippolyte, 2026-12-05) : pour qui a une
  passkey, ni tâche du TECH, ni « À venir », ni notification « badge qui expire », et le compte reste
  utilisable après l'expiration de la carte (`Secouristes.access_valid` : passkey, sessions, QR codes de
  connexion, nom + PIN au poste). La carte expirée elle-même reste refusée, avec un message qui renvoie
  à la passkey et à la carte temporaire du téléphone.
- Le **PIN** (6 chiffres ou plus pour un nouveau code, sans vraie limite haute ; les anciens codes de 4 ou 5 chiffres restent valables) authentifie : obligatoire pour les admins. Pour les autres, selon
  `pin_mode` du secouriste : `required` (obligatoire), `login` (obligatoire à chaque connexion, voir
  plus bas), `disabled` (jamais de PIN, le PIN existant est
  supprimé ; refusé pour un admin) ou vide, le réglage du serveur `pin_required_roles`
  (`/api/server-settings/`, liste des rôles parmi `normal`, `chef`, `gestion` pour qui le code est
  obligatoire ; tous les rôles par défaut sur une nouvelle installation, décochables ;
  `pin_role_choices` donne les libellés ; l'ancien booléen
  `pin_required_default` est encore accepté : vrai = tous les rôles) : `pin_mandatory` dans
  `user_dict`. Sans PIN alors qu'il est obligatoire, il est choisi à la connexion suivante
  (`pin_setup_required`, avec `pin_at_login_default` = code obligatoire et `pin_at_login_locked` pour un
  admin). 5 erreurs : blocage 5 minutes.
- **Demander à chaque connexion** (`pin_at_login`, vrai par défaut et pour les comptes existants) : un
  PIN existant est demandé après le badge seulement si la case est cochée ; décochée, il ne sert qu'à
  la connexion sans badge (nom + prénom + PIN, ou matricule + PIN). Toujours cochée quand le **code
  à la connexion est obligatoire** (`pin_at_login_locked`) : pour un admin, pour un secouriste en
  `pin_mode` `login`, ou pour son rôle dans le réglage du serveur `pin_login_roles` (même format que
  `pin_required_roles`, vide par défaut : admins seulement), sauf PIN désactivé. Le code est alors
  aussi obligatoire (choisi à la première connexion) et redemandé après le badge à chaque connexion,
  même s'il avait été choisi avec la case décochée. La case accompagne le choix du code (`pin_at_login` avec `new_pin` à
  `/api/auth/`, ou avec `pin` à `/api/me/pin/`, absente : cochée), se change seule par
  `POST /api/me/pin/` (`{"user", "pin_at_login"}`, sans PIN actuel) ou par un admin
  (`PATCH /api/users/<m>/`). Côté fronts, elle est cochée par défaut quand le code est obligatoire.
- **Volume de la douchette** : propre à chaque secouriste (`scanner_volume`, 0, 2, 4 ou 8), renvoyé à
  la connexion (`scanner_volume` dans la réponse de `/api/auth/`, toujours rempli) et enregistré par
  `PATCH /api/me/scanner-volume/` (`{"volume": 4}`, vide : revient au défaut). Sans choix, et sans
  utilisateur connecté, le front applique `scanner_volume_default` (`/api/health/`, réglé par un admin
  dans `/api/server-settings/`, 4 par défaut). Les autres réglages de la douchette, mode
  inventaire compris, sont réservés aux admins ; appairage et connexion restent ouverts à tous.
- **Connexion sans badge** : `POST /api/auth/name/` (`nom`, `prenom`, `pin`, sans casse ni accents),
  pour un secouriste qui a un PIN non désactivé et un badge valide. Même réponse que `/api/auth/` ; le
  jeton `session` remplace alors la clé du badge dans les identifiants (`{"matricule", "session"}`,
  accepté partout où `{"matricule", "key"}` l'est). Un refus ne dit jamais si le nom existe
  (« Nom, prénom ou code PIN incorrect », même temps de réponse). Les échecs sont comptés à part du
  PIN du badge (`name_login_failures`), pour qu'un inconnu ne puisse pas bloquer le PIN de quelqu'un :
  pause de 15 min tous les 5 échecs, connexion par nom coupée après 20 jusqu'à une connexion avec le
  badge, et au plus 10 échecs par adresse et par quart d'heure (429).
- **50 erreurs** depuis le dernier PIN correct (`QRPROTEC_PIN_BLOCK_AFTER_FAILURES`) : le PIN est
  bloqué jusqu'à ce qu'un admin le réinitialise, et les sessions ouvertes ne valent plus rien.
  `POST /api/auth/` répond alors `pin_blocked` avec `pin_reset` : URL `<base>/pinreset?m=…&t=…`
  (le jeton signe le matricule et l'heure du blocage, il ne sert qu'une fois) et nom de l'admin à
  contacter (`pin_contact`, choisi dans la fiche de l'utilisateur). Le téléphone affiche ce lien et son
  QR code ; l'admin le scanne, se connecte (badge + PIN) et confirme : `POST /api/pin-reset/`
  (`confirm: true`). Sur le poste : **Utilisateurs > Réinitialiser le PIN**. Après réinitialisation,
  l'utilisateur choisit un nouveau PIN à sa connexion suivante (`pin_reset_required`).
- **Code oublié** (lien discret sous la saisie du PIN, front web et poste) : `POST /api/pin-forgot/`
  (`matricule`, `key` du badge) bloque le PIN de la même façon (`pin_forgotten`) et renvoie la même
  réponse `pin_blocked`, pour le même parcours de déblocage. Refusé si l'utilisateur n'a pas de PIN.
- **PIN choisi par l'utilisateur** (réglages ⚙ du front web, tous les rôles) : `POST /api/me/pin/`
  (`user` : badge ou jeton de session, `current_pin` s'il a déjà un PIN, essais faux comptés comme
  à la connexion) : `pin` le choisit ou le change, `disable: true` le supprime. La suppression est
  refusée pour un admin et quand le TECH a rendu le PIN obligatoire (`pin_mode` `required`, ou rôle
  coché dans `pin_required_roles` sans exemption) : `pin_can_disable` dans la réponse de `api/auth/`. Le mode
  du PIN n'est pas modifié (le PIN redevient facultatif) ; la session reste ouverte.
- **Notification des admins** au blocage (50 erreurs ou code oublié) : notifications web (option
  `pin_blocked` de l'abonnement), avec le lien de déblocage. **Une seule par
  blocage** : `pin_reset_notified` est pris avant l'envoi et ne revient à `False` qu'à la
  réinitialisation du PIN, donc répéter les demandes ou les essais n'envoie rien de plus. S'il n'y
  avait aucun destinataire, la tentative suivante réessaie.
- Au poste, `POST /api/auth/` renvoie un **jeton de session** signé (12h), lié à la fin de
  l'empreinte de la clé du badge : renouveler le badge invalide les sessions. Il remplace le PIN pour
  les lectures réservées (état des stocks).
- Sur le front web, la connexion est **liée à l'appareil** (`web_sessions.py`, modèle `WebSession`) :
  le navigateur envoie la clé publique d'une paire ECDSA P-256 non exportable (`device_key`), garde la
  clé privée dans IndexedDB et ne garde ni la clé du badge ni de jeton durable. Toutes les 10 min, il
  signe `qrprotec-session:<id>:<heure ms>` (`POST api/auth/refresh/`) et reçoit un jeton court (15 min,
  sel `qrprotec.web-access`, champ `s` = la session). Une preuve ne sert qu'une fois (`last_proof`
  croissant), à moins de 5 min de l'heure du serveur. Durées : passkey ou carte + PIN 30 jours sans
  utilisation / 90 jours au plus, nom (ou matricule) + PIN 7 / 30 jours (Règles du serveur,
  `web_session_*`), carte seule tant que le badge vaut, QR de dépannage 24 h, web partagé 1 h sans
  utilisation en plus. Badge renouvelé, PIN bloqué, compte désactivé : sessions coupées.
- **PIN redemandé toutes les 12 h** (`verified_until`) seulement pour ce qui peut fabriquer un accès :
  l'outil de debug du web (`api/debug/*` : codes des étiquettes, QR de dépannage, cartes d'invités,
  passkeys, UX) et le déblocage du PIN d'un autre (`api/pin-reset/`), appels `sensitive` de
  `views.common.badge_user` (Hippolyte, 2026-12-02 : le reste de la gestion et de l'admin ne
  redemande rien). Le refus porte `verify_required` : le front ouvre une petite fenêtre (PIN ou
  passkey, `POST api/auth/verify/`, essais faux comptés) et refait l'appel. Sans session liée (clé du
  badge, jeton de 12 h) : comme avant, jeton de 12 h exigé si le PIN est demandé à chaque connexion.
- Déconnexion : `api/auth/logout/` (cet appareil), `api/me/sessions/` (liste, « Déconnecter »,
  « Déconnecter tous les autres appareils »), poste `PATCH api/users/<m>/` `logout_web`. Un appareil
  connecté avant ces sessions passe une fois par `api/auth/bind/` (clé du badge ou jeton de 12 h),
  PIN redemandé ensuite pour la gestion.
- Passage à un autre navigateur du même téléphone (« Ouvrir dans Chrome / Safari » pour installer
  l'appli) : `POST api/me/handoff/` donne un jeton (5 min, une seule fois, lié au badge et à la session
  d'origine, jamais un web partagé) ; l'autre navigateur ouvre `badge?m=…&h=…` et `POST api/auth/handoff/`
  y ouvre une session liée à sa propre clé, par le même moyen, sans finir plus tard que l'originale ni
  rallonger `verified_until`. Noté au journal.
- Première installation : tant qu'aucun admin n'a de badge valide (`GET /api/setup/`), le poste
  propose de créer le premier administrateur. Sur le serveur : `manage.py createadmin`.
