# Modèle de données et identifiants

Toutes les tables sont dans `database/inventory/models.py`. La base est SQLite (fichier unique,
facile à sauvegarder, largement suffisant pour quelques milliers d'items et une poignée de postes).

## Vue d'ensemble

```
ItemType ──< ItemsPacks ──< Items >── Lots >── LotType ──< LotRequirements >── ItemType
  (type)     (type+date)    (iid)   location   (lot)        (contenu attendu)
                              │                  │ parent (lot global)
                              │                  └──< Lots (sous-lots)
                              ├── sealed_pack ──> SealedPacks (paquet fermé)
                              └──< VerifItem >── Verifs ──> Lots (None = stock)

Secouristes ──< PushSubscription        NotificationSettings (1 ligne)   SmsRecipient (inutilisé)
PushKeys (1 ligne)   Sequence / LotSequence (compteurs)
```

## Les tables

### Items et types

| Modèle | Rôle | Points importants |
|---|---|---|
| `ItemType` | Type d'item (« Sérum phy 10 ml ») | Clé primaire `type` : **code de 6 caractères** alphanumériques (`serphy`), qui commence chaque iid. `min_quantity` : seuil d'alerte du stock. `perissable` : date de péremption obligatoire. `default_pack_size` : taille proposée à la réception. `low_notified` / `empty_notified` / `order_notified` : alerte déjà envoyée (voir [back.md](back.md#notifications)). `tear_off` : étiquette à déchirer avant utilisation (item non scanné = utilisé). `consumable` : faux pour du matériel réutilisable (non scanné à la vérif de son lot = « hors lot », jamais compté utilisé). `tasks` : tâches à cocher à la vérif (liste de libellés, étiquette de tâches `task?id=IID`). `revision_months` / `revision_tasks` / `revision_usable` : révision périodique du matériel non consommable (0 mois : aucune ; utilisable ou à remplacer en retard). `disinfection_months` / `disinfection_tasks` / `disinfection_usable` : désinfection périodique, même principe, suivie à part. `archived` : plus proposé (réception, contenu des lots, stock, prévisions). `lost_object` : objet qu'on peut perdre (ordinateur) : sa fiche (`GET /api/items/<iid>/`) porte `lost_message` (`ServerSettings.lost_object_message`, commun à tous, `GET`/`PATCH /api/lost-object-message/`, gestion) et pas de `last_location` ; le web n'affiche ni état vert, ni lot, ni vérifs. |
| `ItemsPacks` | Groupe d'items d'un même type et d'une même date | Clé `type + AAAAMMJJ`. Sert de **préfixe d'iid** et porte le compteur `last_sequence`. La date de péremption est stockée ici, pas sur l'item. Ce n'est **pas** un paquet physique (voir `SealedPacks`). |
| `Items` | Un objet physique étiqueté | Clé `iid` (22 caractères). `location` : le lot qui le contient, `NULL` = en stock. `status` : `active`, `missing` (disparu), `replaced` (remplacé, sorti d'un lot), `deleted` (supprimé à la main, avec raison), `out` (sorti du stock sans lot, voir les règles de gestion). `missed_verifs` : vérifs consécutives où il était attendu sans être scanné. `last_seen*` : dernier passage (qui, quand, pendant quoi). `revision_due` / `revised_at` / `revised_by` : prochaine et dernière révision (matériel à réviser). `disinfection_due` / `disinfected_at` / `disinfected_by` : idem pour la désinfection. |
| `ItemRevision` | Révision ou désinfection faite sur un item | `item`, `kind` (`revision` ou `disinfection`), `at`, `by`, `tasks` (cochées), `next_due` (prochaine échéance posée), `note`, `manual` (date saisie à la main par le TECH, pas d'entretien fait). |
| `SealedPacks` | Paquet fermé (boîte de 25 compresses) | Identifiant base 62 sur 8 caractères (`Sequence 'sealed_pack'`). Les items existent en base dès la réception, avec `sealed_pack` renseigné ; leurs étiquettes ne sont imprimées qu'à l'ouverture (`opened`). |

### Lots

| Modèle | Rôle | Points importants |
|---|---|---|
| `LotType` | Modèle de lot (« Sac PSE ») | Clé `type` (6 caractères). `storage=True` : **rangement du stock** (armoire, tiroir) : ses items comptent dans le stock ; c'est toujours un lot unique, sans contenu attendu, dont la clé n'expire pas (`Lots.verif_key_expires` vide). `version` est incrémentée à chaque changement du contenu attendu. `unique=True` : **lot unique**, son lot est créé avec le type et il n'y en a pas d'autre. `seal_required` : **scellé obligatoire**, un lot non scellé de ce type est rouge. `archived` : plus proposé à la création de lots. Un rangement se range dans le Stock ou dans un autre rangement (pièce > armoire > tiroir) ; son genre est `Lots.storage_kind` (texte libre, « rangement » par défaut, placeholder `{{rangement}}` de son étiquette), et `Lots.storage_location` dit où le trouver (texte libre, affiché à la loupe de l'écran de réassort du web, `POST /api/stock/where/`, `restock.py`) ; `Lots.storage_reserve` en fait une **réserve** : elle et les rangements qu'elle contient ne sont rendus par `stock/where/` pour un type que si aucun autre rangement n'en a. Le type `stock0` (`STOCK_LOT_TYPE`) est celui du **Stock**, lot global de tous les rangements (migration 0024, `Lots.stock()`). Noms des types et des lots actifs uniques (sans accents ni casse, `models.name_key`). |
| `LotRequirements` | Contenu attendu d'un type de lot | (type de lot, type d'item) unique, `quantity`, `location` libre (« pochette bleue ») affichée pendant la vérif. |
| `Lots` | Un lot physique | Identifiant `type + compteur base 62 sur 8` (`sacpse00000001`). `verif_key` (24 caractères, valable `LOT_KEY_VALIDITY_DAYS`, 1 an par défaut) : la clé de l'**étiquette clé**. `key_location` : où trouver l'étiquette clé dans le lot, affiché quand elle n'a pas été scannée. `parent` : lot global (sous-lots, voir [règles](regles-de-gestion.md#lots-et-sous-lots)). Champs du scellé (`is_sealed`, `seal_code`, `seal_number`…), du réassort (`verif_recommended`, `restocked*`), de la dernière vérif (`last_verif*`). `active=False` : lot archivé. `revision_months` / `revision_due` / `revised_at` / `revised_by` et `disinfection_months` / `disinfection_due` / `disinfected_at` / `disinfected_by` : révision et désinfection périodiques du lot lui-même (0 mois : aucune), jamais bloquantes. |
| `LotSequence` | Compteur d'identifiants par type de lot | Incrémenté sous verrou. |

### Vérifs

| Modèle | Rôle |
|---|---|
| `Verifs` | Une vérif d'un lot (ou du stock si `lot` est `NULL`) : qui, quand, complète ou non, compteurs. Une vérif groupée de plusieurs sous-lots crée **une ligne par lot vérifié**. |
| `VerifItem` | Une ligne par item concerné : `present`, `missing` ou `replaced`, et s'il était périmé. C'est l'historique complet de chaque item. |
| `CountMovement` | Journal des items comptés (`ItemType.counted` : sucres, gobelets) | `item_type`, `lot` (nul : le stock), `kind` (`count` compte du stock à la main, `used` consommation dans un lot, `refill` reassort : positif dans le lot, négatif sur le stock, `reception` livraison au stock), `delta`, `count` (compte ou stock estimé après), `at`, `by`, `verif`. Le compte du stock est aussi dans `ItemType.stock_count` / `stock_counted_at` / `stock_counted_by`, celui d'un lot dans `Lots.counts` ({type: nombre} à la dernière vérif). Voir `counted.py`. |
| `ItemMovement` | Journal des mouvements d'un item (prévisions de stock) : déplacement (`move`, lot de départ et d'arrivée, `NULL` = stock), première absence à une vérif (`used`, ou `discarded` s'il était périmé), `replaced`, `deleted`, `restored`, `out` (sortie du stock sans lot ; un `used` suit si l'item ne revient pas). Une absence reçoit `cancelled` quand l'item est revu ensuite (vérif, déplacement, restauration). `reconstructed` : ligne reconstituée depuis `VerifItem` par la migration 0011. |
| `Operation` | Journal des opérations (fenêtre **Journal des opérations**) : qui (`by`, identité stockée), quand, quoi (`kind` : `verif`, `stock_verif`, `restock`, `remove`, `seal`, `unseal`, `reception`, `item_delete`, `item_restore`, `pack_open`, `pack_close`, `lot`, `lot_key`, `catalog`, `user`, `settings`, `depart`), lot concerné et son nom au moment de l'opération, résumé lisible et `details` (JSON : compteurs, iids, raison...). Écrit par `journal.record` dans les services et les vues de gestion. `reconstructed` : ligne reconstituée par la migration 0016 depuis les vérifs, les mouvements, les items reçus, les paquets ouverts et le dernier scellage / la dernière ouverture de chaque lot (les précédents n'étaient pas conservés). |

### Départs en poste

| Modèle | Rôle |
|---|---|
| `Depart` | Un départ en poste (`departs.py`) : identifiant de 12 caractères, `name`, `note`, `stage` (`planned`, `prep`, `out`, `back`, `closed`), `date` (départ prévu), `members` (secouristes du départ), `urgent`, qui et quand pour chaque étape (`created`, `started`, `left`, `back`, `closed` et leurs `*_by`), `late_notified` (notification des 24 h envoyée). |
| `DepartPlan` | Matériel prévu (départ prévu par un chef) : `lot_type` ou `item_type`, `quantity`, `position`. |
| `DepartLot` | Un lot pris (ses sous-lots partent avec lui) : `added`, `added_by`, `manual` (pris sans scanner), `unverified` et `unverified_state` (parti sans vérif). |
| `DepartItem` | Matériel en plus : un consommable scanné (`item`, `returned`, `returned_by` au retour), ou un type non consommable compté à la main (`item` nul, `quantity`). |

« Au départ » : `depart_show` (`featured`, `normal`, `hidden`) sur `LotType`, `ItemType` et `Lots` (`''` : comme
son type) ; `LotType.depart_no_scan` : pris sans scanner au départ (VPS). `Lots.back_from_list` : nom du départ
avec lequel le lot est rentré (vérif recommandée ; nom historique de l'ancienne liste de matériel).

### Utilisateurs

`Secouristes` : matricule (clé primaire, 1 à 16 caractères), nom, prénom, `fonction` (rôle dans l'équipe, texte libre, `Secouriste` par défaut, sans effet sur les droits), `role` (`normal`,
`chef`, `gestion`, `admin`), empreinte SHA-256 de la clé du badge (`key_hash` : la clé de 24 caractères,
valable 365 jours, n'est connue qu'à sa création ; `renew_key()` en crée une nouvelle, la renvoie une
seule fois et invalide l'ancien badge), PIN haché avec les hacheurs de mots de passe de Django
(`pin_hash`), compteurs d'échecs, blocage temporaire (`pin_locked_until`), blocage jusqu'à
intervention d'un admin (`pin_blocked`, `pin_reset_required`) et admin à contacter (`pin_contact`, sinon l'admin coché `default_contact`, un seul ; voir `Secouristes.contact_admin`).
Cartes d'invités (`guest`, voir `inventory/guests.py`) : matricule tiré au hasard (`INV` + 5 caractères), nom et
prénom vides jusqu'à la première connexion (`POST /api/auth/` répond `guest_name_required`, le front renvoie
`guest_nom` et `guest_prenom`), puis valable `guest_hours` heures après `guest_activated` (`ServerSettings.guest_hours`,
48 par défaut). Une carte créée depuis l'outil de debug du web doit être activée avant `guest_activate_before` (24h).
`guest_created_by` : admin qui l'a créée ; `guest_antenna` : antenne donnée à la première connexion (rapport d'état) ;
`guest_comment` : commentaire des admins (120 caractères, `comment` à la création, au `PATCH` et action `comment` du
debug du web), jamais montré à l'invité.
`POST /api/users/guests/<n°>/` : `reuse` (numéro jamais activé repris, nouvelle clé) ou `reactivate` (`guest_hours`,
`new_card`). Activation et réactivation sont notées au journal avec `guest_activation` : les annuler annule les
opérations faites ensuite par l'invité (`undo._guest_dependents`). Rôle secouriste, PIN désactivé ; `badge_valid()` tient compte de la durée.
Routes : `GET/POST /api/users/guests/` (poste), `PATCH /api/users/<n°>/` (`active`, `guest_hours`, nom, `comment`),
`POST /api/debug/guest-cards/` (web, admins : `create`, `disable`, `enable`, `reuse`, `reactivate`, `comment`).

L'API ne renvoie la clé du badge (`key`, `badge_url`) que dans la réponse de création
(`POST /api/users/`) et de renouvellement (`renew-key/`), le temps d'imprimer le badge. Pour
réimprimer un badge, il faut donc le renouveler.

Il n'y a **pas** de compte Django (`auth.User`) pour les secouristes : un badge n'est pas un mot de
passe, et la plupart des opérations n'ont besoin que d'une identité. L'admin Django
(`/admin/`, API locale) reste disponible pour le dépannage avec un superutilisateur Django classique.

### Fronts distants

`FrontKey` : une clé d'API par front installé sur une autre machine (`name` unique). Seule
l'**empreinte SHA-256** est stockée (`key_hash`) : la clé (`qrpf_` + 43 caractères) n'est affichée
qu'à sa création (`manage.py frontkey add NOM`). `revoked` coupe l'accès ; `last_used` /
`last_address` (mis à jour au plus une fois par minute) servent à `frontkey list`. Une empreinte
simple suffit (pas de hachage lent comme pour le PIN) : la clé est aléatoire et longue, elle ne se
devine pas par dictionnaire.

`FrontConfigDownload` : fichier de configuration chiffré d'un front créé **au poste** par un admin
(`POST /api/front-configs/`, Utilisateurs > Ordinateurs connectés ; refusé depuis un front
distant). `content` est le fichier déjà chiffré (AES-256-GCM, mot de passe jamais stocké, voir
`inventory/front_config.py`), servi en pièce jointe par `GET /front-config/<token>` (lien du QR code,
sans connexion) jusqu'à `expires` (5 minutes), puis supprimé. Supprimer ou remplacer la clé du
front supprime ses liens. Avec `QRPROTEC_TLS=internal`, le back ne lit pas les fichiers de Caddy :
il met dans le fichier le certificat que Caddy sert lui-même à `/qrprotec-ca.crt`, lu sur
`127.0.0.1:443` (ou `QRPROTEC_FRONT_CA_FILE`). Le même onglet révoque, réactive ou supprime une clé
(`POST /api/front-configs/<nom>/`, `{"action": "revoke" | "restore" | "delete"}`, noté au journal) ;
révoquer coupe aussi un lien de téléchargement encore valable.

### Notifications

`NotificationSettings` (une seule ligne, `pk=1`, `get()` la crée ; seul `key_expiry_warning_days` sert
encore), `SmsRecipient` (destinataires de l'API SMS, plus maintenue : table gardée, plus lue), `PushKeys` (clés VAPID du serveur, une
ligne générée au premier usage), `PushSubscription` (abonnement d'un navigateur d'admin).

## Les identités dans la base

Les champs `*_by` (`last_seen_by`, `created_by`, `sealed_by`…) sont des chaînes, pas des clés
étrangères. Format défini dans `inventory/idendity.py` :

- `M:M0042` : utilisateur **vérifié** (badge scanné, ou utilisateur connecté sur le poste) ;
- `D:Jean` : nom **déclaré** sans vérification (`"name"` dans la requête), accepté seulement si le
  réglage du serveur `ServerSettings.declared_identity` est activé (désactivé par défaut). Les
  anciennes lignes peuvent contenir `D:poste local` ou `D:anonyme`, qui ne sont plus produits.

Raison : un historique ne doit jamais disparaître parce qu'un utilisateur est supprimé, et le serveur
peut, si l'administrateur l'autorise, accepter une opération sans badge (par exemple un réassort par
quelqu'un qui n'a pas encore de badge) tout en distinguant clairement ce qui est vérifié. `parse_identity()` renvoie le
nom à afficher.

## Contenu des QR codes

| Objet | Contenu | Exemple |
|---|---|---|
| Item | `<base>/item?id=IID` | `https://inventaire.example.org/item?id=serphy20271231000000A1` |
| Item, ancien format (toujours lu) | iid seul | `serphy20271231000000A1` |
| Item non périssable | date `00000000` dans l'iid | `garrot00000000000000A1` |
| Lot, étiquette publique | `<base>/verif?lot=ID` | `https://inventaire.example.org/verif?lot=sacpse00000001` |
| Lot, étiquette clé | `<base>/verif?lot=ID&key=CLÉ` | `…/verif?lot=sacpse00000001&key=a1B2…` |
| Badge | `<base>/badge?m=MATRICULE&key=CLÉ` | `…/badge?m=M0042&key=…` |
| Paquet fermé | `<base>/pack?id=ID` | `…/pack?id=0000002B` |
| Scellé | `<base>/seal?lot=ID&s=CODE` | `…/seal?lot=sacpse00000001&s=…` |
| Ancienne liste de matériel | `<base>/liste?id=ID` | n'existe plus : web et poste ouvrent les départs |
| Téléphone-douchette | `<base>/scanner?s=SESSION&k=CLÉ` | affiché à l'écran, jamais imprimé |

`<base>` est `QRPROTEC_PUBLIC_BASE_URL` (déduit de `QRPROTEC_DOMAIN` sur la borne). L'analyse côté
poste est dans `app/src/core/codes.cpp` (`parse_scan`), côté web dans `web/app/offline.js` (`parseCode`). Les deux
ignorent le domaine.

### Code de l'antenne

Deux antennes peuvent avoir les mêmes types, les mêmes dates et les mêmes compteurs : `serphy20261029N7`
existerait chez les deux. Chaque serveur a donc un **code d'antenne** de 2 lettres majuscules ou chiffres (`PC`,
`12`), écrit **devant** l'iid et l'id du lot ou du paquet fermé dans chaque code imprimé : item, tâches, lot et
rangement (étiquettes publique et clé), scellé, ouverture du scellé, paquet fermé. Exemples :
`PCserphy20261029N7`, `…/verif?lot=PCsacpse00000001&key=…`, `…/pack?id=PC0000002B`. Les badges (clé aléatoire) n'en
ont pas besoin.

- **La base garde les id sans code** (pas de migration, l'API et les fronts échangent les id locaux). Le code est
  ajouté à l'écriture (`models.item_code`, `lot_code`, `pack_code`) et retiré à la lecture (`read_iid`, `read_id`
  de `models.py`, `expand_iid` / `read_id` de `codes.cpp`, `readIid` / `readId` de `web/app/state.js`).
- À la lecture : notre code est retiré ; un code **sans** code d'antenne (étiquette imprimée avant) est à nous ;
  celui d'une **autre** antenne est refusé (« Étiquette d'une autre antenne (XX) »). Un iid complet a 22 ou
  24 caractères, un id de lot 14 ou 16, un id de paquet 8 ou 10 : pas d'ambiguïté. Pour la forme courte de l'iid,
  notre code est essayé en premier.
- Réglage : `QRPROTEC_CODE_PREFIX` (`qrprotec-setup --antenne PC`), enregistré dans `ServerSettings.code_prefix`
  au premier démarrage (`qrprotec-manage code_prefix --sync`, avant le serveur), puis **figé** : en changer
  rendrait étrangères toutes les étiquettes déjà imprimées (`qrprotec-manage code_prefix XX --force` seulement).
  Vide : aucun code.
- Le poste le reçoit par `/api/health/` (`code_prefix`) et le garde dans ses réglages pour lire hors connexion ;
  le serveur l'écrit dans les pages web (`<meta name="qrprotec-code-prefix">`), gardées hors connexion.
- Taille : 2 caractères de plus. Code-barres : 22 modules de plus, 277 au pire (iid complet), qui tiennent encore à
  1 point par module sur la zone de 38 mm de `item_codebarre.qr` (vérifié par `codes_test.cpp`). Petit QR : même
  version (1 jusqu'à 14 caractères, 2 jusqu'à 26) pour presque tous les iid.

### Format de l'iid

```
serphy 20271231 000000A1
└type┘ └péremp.┘ └compteur┘
  6       8         8        = 22 caractères
```

- Le **type** permet de savoir de quoi il s'agit sans réseau.
- La **date** permet au poste de signaler un périmé **avant même la réponse du serveur** (bip et LED
  orange immédiats). `00000000` = non périssable.
- Le **compteur** est en base 62 (`0-9A-Za-z`, `inventory/base62.py`), propre à chaque couple
  (type, date) : 62⁸ ≈ 2·10¹⁴ valeurs, inépuisable.

Conséquence assumée : la date d'un item est **gravée dans son identifiant**. On ne corrige pas une
date de péremption ; on supprime l'item (avec raison) et on en reçoit un nouveau.

### Clés

- Clés de lot et de badge : 24 caractères tirés de `[0-9A-Za-z]` avec `secrets` (≈ 143 bits).
  Comparées en temps constant (`hmac.compare_digest`). Elles ont une date d'expiration.
- Code de scellé et code d'ouverture (`seal_open_code`, étiquette rangée dans le lot) : 16 caractères,
  changés à chaque scellage ; les étiquettes d'un ancien scellé deviennent invalides.
- Les clés ne sont jamais renvoyées par l'API publique (`lot_dict(local=False)`).

## Migrations

Dans `inventory/migrations/`. Elles sont appliquées automatiquement au démarrage du service
(`ExecStartPre=qrprotec-manage migrate`). Deux branches développées en parallèle ont produit deux
`0006` réunies par `0007_merge_sub_lots_web_push` : c'est normal avec Django, ne pas les renuméroter.
`0003_roles` transforme l'ancien booléen « responsable » en rôle `admin`. `0008_front_keys` ajoute
`FrontKey`.
