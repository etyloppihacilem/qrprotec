# Web « bureau » : le poste depuis un ordinateur

Le web « bureau » (page `/bureau`, branche d'intégration `total_web`) doit permettre de faire depuis un
navigateur d'ordinateur tout ce que fait le mode gestion du poste. Il est réservé aux rôles **gestion** et
**admin** connectés avec leur **passkey**. Le web du téléphone ne change pas.

Côté serveur, cela tient en deux pièces :

- le garde `desk_user(request, roles)` (`inventory/views/common.py`) ;
- la liste `desk_patterns` (`inventory/urls.py`) : les routes du poste ouvertes au web.

## Le garde `desk_user`

```python
user = desk_user(request, GESTION)   # ou ADMIN
```

- **Poste** (API locale, ou API distante avec une clé de front) : exactement `require_front`. Le poste
  garde ses connexions (carte, carte + PIN, nom + PIN) ; rien ne change pour lui.
- **Web** : la requête passe si, et seulement si :
  1. elle porte un jeton de session valide (session pas finie, badge pas renouvelé, PIN pas bloqué) ;
  2. la personne a l'un des rôles demandés ;
  3. la session n'est pas un « Web partagé » (`WebSession.shared`, case des tablettes de l'antenne) ;
  4. la session a été ouverte avec une passkey (`sessions.passkey_session`) ;
  5. la passkey ou le PIN ont été vérifiés il y a moins de 12 h (`sessions.session_verified`).

Les refus sont vérifiés dans cet ordre, pour que le web propose la bonne suite.

### Où le web met le jeton

- Dans le corps, comme les autres routes du web : `{"user": {"matricule", "session"}}`. À utiliser pour
  toutes les écritures : c'est ce corps que lit le journal des opérations (« Web : passkey »).
- Pour une lecture en `GET` (pas de corps) : l'en-tête `X-QRProtec-Session`, avec le même jeton court de la
  session web. Sur l'API publique, cet en-tête n'a pas d'autre sens (le poste l'envoie, mais sur l'API locale
  ou distante).

La clé de la carte n'est jamais acceptée : elle ne vaut pas une passkey.

### Les refus

Toujours `403`, avec `error` (message à montrer tel quel) et `desk` (raison) :

| `desk` | Quand | Champs en plus | Le web propose |
| --- | --- | --- | --- |
| `login` | pas de jeton, jeton invalide, session finie | `login_required`, `passkey_required` | se connecter avec la passkey |
| `role` | rôle secouriste ou chef | — | rien (« Réservé aux rôles gestion et admin ») |
| `shared` | session d'un « Web partagé » | — | ouvrir sur son propre ordinateur |
| `passkey` | session ouverte par carte, carte + PIN, nom + PIN, QR… | `passkey_required` | « Connectez-vous avec votre passkey pour ouvrir cet écran » |
| `verify` | passkey ou PIN vérifiés il y a plus de 12 h | `verify_required`, `pin_required` | reconfirmer (`auth/verify/`) puis refaire l'appel |

`verify` a la même forme que le refus de `badge_user` pour l'outil de debug : `api()` du web sait déjà
redemander la confirmation et rejouer l'appel.

Un jeton de session passkey de 12 h (navigateur sans clé d'appareil, d'avant les sessions liées à l'appareil)
passe aussi : il a été ouvert par une passkey et ne dure que 12 h. Le serveur ne sait pas s'il vient d'un web
partagé.

### `me/desk/`

`GET` (en-tête `X-QRProtec-Session`) ou `POST` (`{"user": {"matricule", "session"}}`), servie par toutes les
API. Répond toujours `200`, même en cas de refus, pour que le web décide quoi montrer avant d'ouvrir un écran :

```json
{"allowed": false, "reason": "passkey", "message": "Connectez-vous avec votre passkey pour ouvrir cet écran",
 "passkey_required": true, "verify_required": false, "has_passkey": false, "role": "gestion"}
```

`reason` vaut `null` quand l'accès est accordé, sinon l'une des raisons ci-dessus. `has_passkey` : le compte a
déjà une passkey (se connecter avec), sinon il faut d'abord en créer une (⚙ Réglages du web). Au poste,
`allowed` dit si une personne gestion ou admin est connectée.

## La liste `desk_patterns`

```python
desk_patterns = [
    path('item-types/', views.item_types),  # GET, POST (écran Types d'items)
    path('item-types/<str:type_code>/', views.item_type_detail),  # GET, PATCH
    path('lost-object-message/', views.lost_object_message),  # GET, PATCH (message objet perdu des types d'items)
    path('items/', views.items),            # GET
    # ecran Items du bureau (web/bureau/items.js) : avant items/<iid>/ des routes publiques
    path('items/disable/', views.items_disable),    # POST, admins (rappel produit)
    path('items/to-stock/', views.items_to_stock),  # POST
    path('items/<str:iid>/delete/', views.item_delete),
    path('items/<str:iid>/restore/', views.item_restore),
    path('items/<str:iid>/split/', views.item_split),  # GET (sous-types possibles), POST
    path('receptions/', views.receptions),  # GET : reception d'un item (« Toute sa réception » du rappel produit)
    # ecran Reception du bureau (web/bureau/reception.js) ; items/batch/ avant items/<iid>/ des routes publiques
    path('items/batch/', views.items_batch),  # POST : nouvelle reception (items, paquets fermes)
    path('receptions/store/', views.reception_store),  # POST : ranger toute une reception
    path('receptions/storage/', views.reception_storage),  # GET : rangement propose pour un type
    path('counts/reception/', views.counts_reception),  # POST : items comptes recus (sans etiquette)
    path('packs/', views.sealed_packs),  # GET : paquets fermes
    path('packs/<str:pack_id>/close/', views.sealed_pack_close),  # POST : refermer un paquet ouvert par erreur
    path('maintenance/', views.maintenance_overview),  # GET : onglet Entretien
    path('revisions/', views.revisions_due),  # GET
    path('lot-types/', views.lot_types),    # GET, POST (écran Types de lots)
    path('lot-types/<str:type_code>/', views.lot_type_detail),  # GET, PATCH
    path('lot-types/<str:type_code>/requirements/', views.lot_type_requirements),  # PUT (contenu attendu)
    path('lot-types/<str:type_code>/coverage/', views.lot_type_coverage),  # GET (couverture d'un référentiel)
    path('lot-types/<str:type_code>/slots/', views.lot_type_slots),  # PUT (lots exigés)
    path('operations/', views.operations),  # GET
    path('operations/<int:operation_id>/cancel/', views.operation_cancel),  # GET (aperçu), POST : admins
    path('remote-scanner/check/', views.remote_scanner_check),  # public (telephone), avant <session_id>/
    path('remote-scanner/', views.remote_scanner_sessions),     # POST : session du telephone-douchette
    path('remote-scanner/<str:session_id>/', views.remote_scanner_session),  # GET, DELETE (bureau : ?d=desk_key)
    path('label-prints/desk/', views.desk_label_prints),  # GET (mes envois), POST (nouvelle demande au poste)
    path('label-prints/desk/lots/<str:lot_id>/', views.desk_label_print_lot),  # GET
    path('label-prints/desk/<int:print_id>/cancel/', views.desk_label_print_cancel),  # POST
    # ecran Lots du bureau (web/bureau/lots.js)
    path('lots/', views.lots),  # GET (cles des lots au bureau), POST
    path('lots/<str:lot_id>/update/', views.lot_update),  # PATCH, archivage compris
    path('lots/<str:lot_id>/content/', views.lot_content),  # PUT : contenu propre, ordre des emplacements
    path('lots/<str:lot_id>/distribution/', views.lot_distribution),  # PUT : repartition du referentiel
    path('lots/<str:lot_id>/rotate-key/', views.lot_rotate_key),  # POST : nouvelle cle tout de suite
    path('lots/<str:lot_id>/verifs/', views.lot_verifs),  # GET
    path('users/', views.users),  # GET, POST (ecran Utilisateurs, admins)
    path('users/guests/', views.guest_cards),  # GET, POST (bureau : cartes creees a l'impression au poste)
    path('users/guests/<str:matricule>/', views.guest_card_actions),  # POST : reprise, reactivation
    path('users/<str:matricule>/', views.user_detail),  # GET, PATCH
    path('users/<str:matricule>/renew-key/', views.user_renew_key),  # POST (bureau : bloque l'ancienne carte)
    # ecrans Stock et TECH : versions completes du poste (le telephone garde ses resumes */summary/)
    path('stock/', views.stock),
    path('stock/forecast/', views.stock_forecast),  # poste : sans garde (lu sans personne de connecte)
    path('stock/verif/', views.stock_verif),  # POST : vérif de la reserve
    path('tasks/', views.tasks_list),
    path('events/', views.events_list),
    path('dashboard/', views.dashboard_view),
    # ecrans Administration et Impression (les reglages propres a une machine restent au poste)
    path('server-settings/', views.server_settings),  # GET, PATCH : regles du serveur (admins ; PATCH sensible)
    path('notifications/', views.notification_settings),  # GET, PATCH (admins)
    path('docs/', views.docs_index),  # GET : pages de docs/ (admins)
    path('docs/<path:path>', views.docs_page),  # GET : texte Markdown d'une page
    path('print-counts/', views.print_counts_view),  # GET au bureau ; POST : postes seulement
    path('consumables/', views.consumables_view),  # GET, PATCH
    path('consumables/refs/', views.consumable_refs),
    path('consumables/refs/<int:ref_id>/', views.consumable_ref_detail),
    path('consumables/moves/', views.consumable_moves),
    path('consumables/moves/<int:move_id>/delete/', views.consumable_move_delete),
    path('consumables/losses/', views.consumable_losses),
    path('consumables/losses/<int:loss_id>/delete/', views.consumable_loss_delete),
]
```

Écran Lots : `lots/` se lit au poste sans personne de connecté, comme avant (sans les clés) ; sur le web, le garde
s'applique et la liste porte les clés, comme au poste connecté en gestion. Des routes de la Gestion des lots étaient
déjà publiques mais réservées au poste par `require_front` : `lots/batch/`, `lots/order/` et
`lots/<id>/slots/<action>/` prennent simplement `desk_user`. Deux routes publiques que le téléphone appelle aussi
ne changent que si le bureau le demande (`desk_requested`, `views/common.py`) : `lots/<id>/?desk=1` (fiche avec les
champs de la gestion, lots archivés compris) et `lots/<id>/unseal/` avec `{"desk": true}` (« Briser le scellé » sans
la clé du lot) ; sans le drapeau, le téléphone garde ses règles. `lots/<id>/seal/` reste au poste : le bureau scelle
par `lots/<id>/seal-labels/` comme le téléphone (les deux étiquettes partent au poste, le lot est scellé à
l'impression), jamais un lot scellé sans étiquettes.

Le téléphone-douchette garde le poste inchangé (création sans personne de connecté) : la vue n'appelle
`desk_user` que pour le web. Le bureau reçoit en plus une clé `desk_key`, qui ouvre son WebSocket
`/ws/scanner/desk` sur l'API publique (un navigateur ne peut pas y joindre d'en-tête) et seule permet de lire ou
fermer sa session.

Elle est montée par les trois API, devant les autres listes (`desk_patterns + local_patterns +
public_patterns` pour le poste, `desk_patterns + public_patterns` pour l'API publique). Une route qui y entre
quitte `local_patterns`.

Les écritures des types d'items (`POST item-types/`, `PATCH item-types/<code>/`, `PATCH lost-object-message/`) sont
ouvertes avec l'écran Types d'items, celles des types de lots (`POST lot-types/`, `PATCH lot-types/<code>/`,
`PUT …/requirements/`, `PUT …/slots/`, et `GET …/coverage/`) avec l'écran Types de lots. `lot-types/` et
`lot-types/<code>/` se lisent au poste sans personne de connecté, comme avant. `items/batch/` (création d'items : la
réception) est ouverte avec l'écran Réception, comme `counts/reception/` (avant : route publique gardée par
`require_front`, refusée au web). Ouvrir un paquet fermé et le pré-étiqueter passent par les routes publiques de la
fiche du paquet du téléphone (`packs/<id>/send-labels/`, `packs/<id>/prelabel/`, gestion et admins connectés), qui
envoient les étiquettes au poste ; `packs/<id>/open/` et `packs/<id>/printed/` restent au poste (étiquettes rendues et
imprimées sur place). `revisions/` se lit au poste sans garde, comme avant : `desk_user` seulement pour le web.
L'annulation d'une opération du journal (`operations/<id>/cancel/`) est ouverte aux
admins seulement (`desk_user(request, ADMIN)`) : une personne gestion connectée au bureau reçoit un refus `role`,
que le bureau montre sans la renvoyer à l'écran de connexion (elle garde le droit au bureau).

Les noms restent raccourcis sur l'API publique (prénom et initiale, voir `idendity.anonymized`), y compris pour
le bureau. Exception décidée par Hippolyte (2026-12-13) : la gestion des utilisateurs (création, fiche) passe au
web avec les noms complets, route par route après `desk_user` : `users/*` (écran Utilisateurs, admins). Le journal,
l'historique des connexions compris, reste en noms courts.

## Actions sensibles : passkey redemandée après 15 min

`desk_sensitive(request, user)` (`views/common.py`), appelé après `desk_user` par une écriture sensible : rien au
poste ; sur le web, refus `verify` (`verify_required`, plus `sensitive: true`) si la passkey ou le PIN de la session
n'ont pas été vérifiés depuis `DESK_SENSITIVE_MINUTES` (15). `api()` du bureau redemande alors la passkey (la fenêtre
dit pourquoi) puis refait l'appel, comme pour les 12 h. L'heure de la vérification se déduit de
`WebSession.verified_until` (`web_sessions.verified_within`) ; ramenée à la fin de la session, elle n'est plus connue
et la passkey est redemandée.

Aujourd'hui : toutes les écritures de `users/*` (créer un compte, droits, PIN, passkeys, déconnexion du web, cartes
d'invités) et la carte de connexion (`label-prints/desk/`, `kind` card). Proposé par le prompt 12, **à confirmer par
Hippolyte** : `DESK_SENSITIVE_MINUTES = None` coupe ce rappel sans rien changer d'autre.

## Utilisateurs (`web/bureau/users.js`, admins)

Comme Administration › Utilisateurs du poste : onglets Secouristes, Cartes d'invités, Ordinateurs connectés (ce
dernier reste au poste principal, le fichier d'un ordinateur porte sa clé d'accès). Une carte ne se rend qu'au poste
et le web ne connaît jamais sa clé :

- un compte créé au bureau répond sans `key` ni `badge_url` ; sa carte part au poste (`kind` card, badge renouvelé à
  l'impression), case cochée par défaut ;
- `renew-key/` depuis le web est « Bloquer la carte » (perdue, volée) : l'ancienne ne marche plus tout de suite, la
  nouvelle s'envoie au poste ;
- cartes d'invités : `POST users/guests/` et `users/guests/<n°>/` (reprise, réactivation avec une carte à son nom, ou
  carte de plus d'un an) répondent `{"print": demande}` ; la demande (`LabelPrint` `kind` card, `options.guest` :
  `new`, `reuse` ou `reactivate`, pas de migration) est faite au lancement de l'impression, au nom de l'admin qui l'a
  demandée, avec les mêmes lignes du journal qu'au poste. Le poste reçoit `guest_cards` (cartes et leur clé) et les
  rend comme « Créer et voir les cartes ». Une réactivation sans nouvelle carte se fait tout de suite.

Le premier administrateur (aucun admin valable) se crée au poste seulement : sur le web, `POST users/` passe toujours
par `desk_user`.

## Ouvrir une route du poste au web

1. Déplacer la route de `local_patterns` vers `desk_patterns` (un commentaire dit quelles méthodes sont
   ouvertes). Une route qui partage un préfixe avec une route publique reste avant elle, comme dans
   `local_patterns` (`items/batch/` avant `items/<iid>/`).
2. Dans la vue, remplacer `require_front(request, roles)` par `desk_user(request, roles)` pour les méthodes
   ouvertes. Si une méthode reste au poste, garder `require_front` pour elle. Si le poste lisait la route sans
   personne de connecté (`item-types/`, `lot-types/`), ne mettre le garde que pour le web :
   `elif not is_front(request): desk_user(request, GESTION)`.
3. Vérifier ce que la vue renvoie : rien qui ne doive sortir du poste (clés, secrets de front, chemins de la
   machine). Les routes du poste principal (`label-prints/pending/`, `setup/`, `server-problem/`,
   `front-configs/`) restent fermées au web.
4. Une écriture lit l'identité avec `front_identity` ? Elle ne vaut que pour le poste : utiliser l'utilisateur
   rendu par `desk_user` (`f'{SOURCE_VERIFIED}:{user.matricule}'`, ou `desk_identity(request)` qui rend celle du
   poste ou du bureau), et le web envoie `{"user": ...}` dans le corps pour que le journal note « Web : passkey ».
5. Ajouter le test dans `inventory/tests/test_desk_access.py` (ou un test du domaine qui reprend ses aides) :
   - refus sans session (`login`) et en carte + PIN (`passkey`) ;
   - refus en rôle secouriste et chef (`role`) ;
   - refus sur un web partagé (`shared`) ;
   - accord en gestion (ou admin) avec une passkey ;
   - le poste marche toujours (API locale, et distante avec une clé de front).
6. Mettre à jour la liste des routes du README racine.

## La page `/bureau`

Servie par `web_views.bureau_page` (`bureau.html`), fichiers dans `web_views.BUREAU_ASSETS` : `web/bureau.css`,
`web/bureau.webmanifest` (installable à part de l'appli du téléphone : id et portée `/bureau`) et
`web/bureau/*.js`. Ils ne sont pas gardés hors connexion : le téléphone ne les télécharge jamais.

Scripts de base du web chargés tels quels : `state.js`, `codes.js` (lecture des codes, extraite d'`offline.js`
sans changement), `device.js`, `utils.js`, `dialogs.js`, `feedback.js`, `gauge-dial.js` (dessin du cadran des
jauges d'O2, extrait de `gauge.js` sans changement), `stock-charts.js` (graphes du stock, extraits de `gestion.js`
sans changement) et `dashboard-charts.js` (dessin du tableau de bord, extrait de `dashboard.js` sans changement ;
le bureau a son propre `renderDashboard`, dans `tech.js`). `offline.js` et `passkey.js`
branchent des boutons d'`index.html` dès leur chargement : `web/bureau/api.js` reprend le strict nécessaire
(`api`, connexion par passkey). La connexion est celle du navigateur (même `localStorage` que la version
téléphone).

| Script | Contenu |
|---|---|
| `api.js` | `api`, `deskApi` (routes du bureau : GET avec `X-QRProtec-Session`, POST avec `user`), `deskPatch` (PATCH avec `user`), passkey |
| `auth.js` | `me/desk/` (repli sur le rôle sans la route), écran de connexion et ses raisons, déconnexion |
| `table.js` | `deskTable` : tableau triable, filtre texte et par colonne, sélection Ctrl/Maj-clic, clavier |
| `layout.js` | `deskSplit` : volets liste / fiche, séparation réglable gardée par écran |
| `nav.js` | Écrans (`deskScreen`), adresses `#écran/suite`, barre latérale, Ctrl+K, touches F, Échap |
| `scan-input.js` | `deskScanInput` : entrée de tous les codes, passés à l'écran ouvert ou aux derniers scans |
| `scans.js` | Pile des « Derniers scans » (panneau et écran F1), fiche web existante dans un autre onglet |
| `phone.js` | Téléphone-douchette : session, QR code, WebSocket `/ws/scanner/desk` |
| `print.js` | `deskPrint` : demandes d'impression au poste et leur état (voir ci-dessous) |
| `labels.js` | Écran Étiquettes (F10) : items à remplacer, étiquettes d'un lot, carte de connexion |
| `items.js` | Écran Items (F7) : liste et fiche des items, actions du poste (seul ou en groupe), onglet Entretien |
| `item-types.js` | Écran Types d'items : arbre des types et sous-types, fiche (tous les champs du poste), création, archivage, message objet perdu |
| `lot-types.js` | Écran Types de lots : liste par groupes (rangements d'un référentiel dessous), fiche (champs du poste, règle des jauges, référentiel), lots exigés, contenu attendu et ordre des emplacements, couverture |
| `journal.js` | Journal des opérations (filtres, détail) et annulation d'une opération (admins), `#journal/<id>/annuler` ; `deskJournalForLot` (journal filtré sur un lot) |
| `lots.js` | Écran Lots (F8) : lots (à traiter en haut), fiche en onglets (état et contenu, modifier, contenu propre, lots exigés, répartition, scellé, étiquettes et clé, vérifs), nouveau lot (un ou plusieurs, sous-lots), ordre des lots, lots archivés |
| `reception.js` | Écran Réception (F9) : nouvelle réception (items, paquets fermés, items comptés), paquets fermés et leur fiche, réceptions passées |
| `purchases.js` | Écran Commandes : commandes fournisseurs (liste, fiche, saisie, correction), cases « Commandé » à compléter, réception d'une commande, suggestions par fournisseur, statistiques |
| `users.js` | Utilisateurs (admins) : comptes et fiche (PIN, passkeys, connexions, notifications, carte), cartes d'invités, `#users/secouristes/<matricule>`, `#users/invites/<numéro>` |
| `tech.js` | Écran TECH (F5) : À faire (`tasks/`, tâche en grand, rappels, case « Commandé », commandes passées), À venir (`events/`), Tableau de bord (`dashboard/`) |
| `stock.js` | Écran Stock (F6) : état du stock, projection (graphes du téléphone), commandes, échanges, minimums, vérif de la réserve (`stock/verif/`) |
| `boot.js` | Démarrage |

Un domaine (`web/bureau/items.js`…) se branche par `deskScreen('items', { render, update, scan, escape })` :
il remplace l'écran « bientôt » du même nom (voir l'en-tête de `nav.js`). `deskGotoSources` ajoute ses
résultats à Ctrl+K. Un script de domaine s'ajoute à `bureau.html` avant `boot.js`.

## Impression : le poste rend ce que le web demande

Le web ne sait pas rendre les étiquettes (modèles `.qr` du poste, rendu C++). Le bureau dit au serveur **quoi**
imprimer ; le poste principal le rend avec le **même code que ses boutons** et l'imprime depuis sa fenêtre
« Impressions en attente », dans la file de la personne qui a demandé (une file par personne, comme les autres
demandes du web). Rien n'est imprimé tant que personne ne lance la file (bouton « Lancer l'impression » du bureau,
ou au poste).

Trois sortes de demandes (`LabelPrint.kind`, `inventory/label_prints.py`, vues `views/bureau_prints.py`) :

| `kind` | Corps de `POST label-prints/desk/` | Rendu au poste | Au lancement de l'impression |
| --- | --- | --- | --- |
| `reprint` | `{"items": [iid…]}` (200 au plus) | comme « Réimprimer » de la fenêtre Items (style de chaque type) | rien ne change dans la base |
| `lot` | `{"lot", "options": {public, key, rotate, locations, copies, count}}` | comme l'onglet Étiquettes de la fiche d'un lot (`print_desk_lot_labels`) | `rotate` : nouvelle clé du lot, journal « Étiquette clé renouvelée » |
| `card` | `{"matricule"}` (admins) | carte de connexion (modèle Badge) | badge renouvelé (la clé n'est connue qu'à ce moment), journal, sessions web de la personne fermées |
| `received` | `{"items": [iid…]}` (200 au plus) | items d'une réception faite au bureau, numérotés 1/N comme la réception du poste | rien ne change dans la base |
| `packs` | `{"packs": [id…]}` | étiquettes de paquets fermés, comme « Étiquette(s) du paquet » du poste | rien ne change dans la base |

La clé d'un lot et le badge ne sont renouvelés **qu'à l'impression** (comme le scellé envoyé du web) : une demande
jamais imprimée ne laisse pas une étiquette clé ou une carte qui ne marche plus. Une nouvelle demande pour le même
lot ou la même personne remplace celle en attente. La clé (lot ou badge) ne part que vers le poste
(`label-prints/<id>/print/`, API locale) ; une carte réimprimée depuis « Imprimées dans les dernières 24h » du poste
n'a plus sa clé : le poste dit de la redemander.

Côté bureau, `web/bureau/print.js` sert à tous les domaines :

```js
await deskPrint.send({ kind: 'lot', lot: 'sacpse00000001', options: { key: true, rotate: true } });
root.append(deskPrint.panel()); // « Envoyés au poste » : état de chaque demande, Lancer l'impression, Annuler
```

`deskPrint.panel()` relit `GET label-prints/desk/` toutes les 10 s tant qu'une demande attend. « Lancer
l'impression » appelle `label-prints/queues/launch/` (la même route que la file d'impression du téléphone).

Les tâches TECH « Renouveler l'étiquette clé de … » et « Renouveler la carte de connexion de … » disent de le faire
au bureau et portent `desk` : l'adresse de l'écran qui les traite (`etiquettes/lot/<id>/cle`, `etiquettes/carte`).

Cartes d'invités (écran Utilisateurs) : `kind` card avec `options.guest`, voir « Utilisateurs » plus haut.

Pas encore au bureau (restent au poste) : aperçu avant impression, étiquettes de rangement des items comptés du stock (fenêtre Stock).

## Écran Réception

`web/bureau/reception.js`, comme les onglets Nouvelle réception et Réceptions passées de la fenêtre Inventaire du poste
(`draw_reception`, `draw_receptions`), son onglet Paquets fermés (`draw_packs`) et la fiche d'un paquet
(`pack_window.cpp`). Adresses : `#reception`, `#reception/type/<code>` (type choisi, depuis la fiche d'un type compté),
`#reception/paquets[/<id>]`, `#reception/passees[/<iid>]` (premier item de la réception, lien « Voir la réception »
de la fiche d'un item).

- Nouvelle réception : la création (`items/batch/`) envoie aussitôt au poste les étiquettes des items (`received`,
  case cochée par défaut) ou celles des paquets fermés (`packs`), par demandes de 200 au plus. Là où le poste ouvre
  l'aperçu, le bureau envoie à la file d'impression. Un item compté se reçoit par sa quantité (`counts/reception/`).
- Scans : étiquette d'un item → son type (et sa péremption si rien n'est tapé), étiquette de comptage d'un type → ce
  type, étiquette d'un rangement du stock → rangement de la réception, étiquette d'un paquet → sa fiche (avec la clé
  d'une étiquette de paquet ouvert, la fiche dit si elle vaut encore), item dans Réceptions passées → sa réception.

## Écran Commandes

`web/bureau/purchases.js`, comme la fenêtre « Commandes fournisseurs » du poste (`purchases_window.cpp`) et sa
réception d'une commande (`OrderReceptionPanel`). Routes `purchases/*` ouvertes par `desk_user(request, GESTION)`.
Adresses : `#commandes[/<id>]`, `#commandes/nouvelle`, `#commandes/modifier/<id>`, `#commandes/completer[/<case>]`,
`#commandes/recevoir/<id>`, `#commandes/suggestions`, `#commandes/stats[/<type>]`.

- Cases « Commandé » cochées sans fournisseur (souvent sur le téléphone) : onglet « À compléter », lu dans
  `orders_placed` de `tasks/summary/` (`incomplete`). La tâche du TECH « Compléter la commande de … » porte
  `desk: "commandes/completer/<id>"` : la nouvelle commande s'ouvre avec la ligne de cette case (`checked`). Le
  téléphone ne la fait toujours pas (`poste_only`, textes du téléphone inchangés).
- Réception d'une commande (`purchases/orders/<id>/receive/`) : là où le poste ouvre l'aperçu, le bureau envoie les
  étiquettes au poste, une demande par réception (`packs` pour des paquets fermés, `received` sinon, numérotées 1/N).
  L'écran Réception montre en haut les commandes à réceptionner.
- La commande en cours de saisie reste en mémoire d'un écran à l'autre (au poste : fenêtre « Modifications non
  enregistrées ») ; fermer l'onglet du navigateur avec une saisie modifiée demande confirmation.

## Écrans Administration et Impression

`web/bureau/admin.js` (admins, F12) reprend la partie du poste qui ne dépend pas de la machine : les sections « Règles
du serveur (tous les fronts) » et « Notifications » de la fenêtre Réglages (`settings_window.cpp`), et
Administration > Documentation (`doc_window.cpp`). Adresses : `#admin` (règles), `#admin/notifications`,
`#admin/doc[/<page>[:<ancre>]]`. Chaque règle s'enregistre dès qu'on la change, comme au poste ; une modification
des règles depuis le bureau est une action sensible (`desk_sensitive` : passkey redemandée après 15 min). Restent
au poste, propres à la machine : serveur et clé du front, imprimante, douchette, disposition des fenêtres, mises à
jour, session et affichage.

Documentation : `views/bureau_docs.py` lit les `.md` de `docs/` (sans `docs/pdf/`) dans le dossier du dépôt, celui
du paquet (`%{appdir}/docs`, installé par `qrprotec.spec`) ou `QRPROTEC_DOCS_DIR` ; rien en dehors de ces pages.
`web/bureau/docs.js` fait le rendu Markdown sans interpréter de HTML (titres avec les ancres de GitHub et du poste,
listes, citations, code, tableaux, liens). Les liens relatifs entre pages restent dans le bureau ; un lien hors de
`docs/` reste du texte.

`web/bureau/impression.js` (gestion et admin), la fenêtre « Impressions et consommables » du poste
(`print_counts_window.cpp`) : `#impression` (compteur par mois et par catégorie), `#impression/consommables`
(stock estimé, seuil de l'alerte, catégorie des étiquettes d'items, réception ou inventaire, étiquettes perdues,
derniers mouvements), `#impression/references[/<id>|nouvelle]`, `#impression/files` (files d'impression du poste,
`label-prints/queues/`). Le compteur lui-même n'est envoyé que par les postes (`POST print-counts/`). Une perte notée
au bureau porte l'ordinateur « bureau (web) » ; sa catégorie se choisit parmi les références et les catégories déjà
imprimées (le poste la prend dans les types d'étiquettes de ses modèles `.qr`). Restent au poste : le rouleau en
place et son QR, « Reprendre un type d'étiquette ».

## Règles `total_web`

Rappel des règles du chantier (bloc commun des prompts) :

- Base et cible des PR : la branche `total_web`, jamais `main`. Si `total_web` a bougé, rebaser dessus, jamais
  de merge. Une seule PR `total_web` → `main` à la fin.
- Le web du téléphone ne change ni de comportement ni de rendu (`index.html`, `web/app/*.js`, `web/app.css`).
  Le code ordinateur vit à part : `bureau.html`, `web/bureau/*.js`, `web/bureau.css`. Un utilitaire de
  `web/app/` peut être réutilisé tel quel ; s'il faut le modifier, extraire une fonction sans changer ce
  qu'elle fait pour le téléphone, et le dire dans la PR.
- Un fichier par domaine (`web/bureau/items.js`, `web/bureau/lots.js`…). Côté serveur, les nouvelles vues
  vont au bon fichier de `views/` ou dans un nouveau `views/bureau_<domaine>.py`.
- Accès : écrans réservés à gestion et admin connectés par passkey (`desk_user`). Les fonctions de gestion
  déjà sur le web du téléphone restent comme elles sont.
- Toute route du poste ouverte au web passe par `desk_user` et a son test d'accès (voir ci-dessus).
- Python entièrement typé, `QRPROTEC_DEBUG=1 mypy` sans erreur (CLAUDE.md). Tests :
  `cd database && QRPROTEC_DEBUG=1 python manage.py test --parallel 8`.
- Ne jamais réécrire une migration déjà poussée : en ajouter une.
- Écrans : pas de popup sauf confirmation courte (sinon un écran avec retour), ce qui demande de l'attention
  en haut des listes, contours fins plutôt que liserés, flèche de retour = retour du navigateur.
- Même dessin sur tous les écrans (`web/bureau.css`) : onglets du haut d'écran `desk-tabs desk-screen-tabs`,
  onglets d'une fiche `desk-tabs small`, barre d'outils d'une liste `desk-list-bar` (« + Nouveau… » en premier,
  puis « Actualiser » avec l'icône `refresh`, puis les cases), en-tête de fiche `deskFicheHead`, formulaires en
  lignes alignées libellé | champ (libellé au-dessus quand la fiche est étroite). Les classes propres à un écran
  (`dl-`, `lt-`, `dt-`…) ne servent qu'à ce que les autres n'ont pas. Après une modification de `bureau.css`,
  vérifier que les accolades s'équilibrent : une accolade oubliée fait sauter tous les styles qui suivent.
- Garder toutes les fonctions du poste : comparer bouton par bouton avec la fenêtre ImGui avant d'ouvrir la
  PR, et lister dans la PR ce qui manque encore.
- La PR dit quoi tester à la main sur l'ordinateur, puis sur le téléphone (rien ne doit avoir changé).
- Pas de captures ni de vidéos sauf nécessité.
