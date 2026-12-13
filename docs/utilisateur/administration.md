# Administration

Cette page concerne le rôle **admin** (sauf « Lots » et « Scellés », accessibles au rôle gestion).

> **Modifications non enregistrées** : au poste, quitter un formulaire qui a un bouton **Enregistrer**
> (fermer la fenêtre, choisir un autre utilisateur, type, lot ou commande) sans avoir enregistré ouvre une
> question avec la liste courte des modifications : **Enregistrer** (puis on continue),
> **Ne pas enregistrer** (les modifications sont perdues) ou **Annuler** (on reste sur le formulaire).

## Utilisateurs et badges

Fenêtre **Utilisateurs** (menu **Administration › Utilisateurs**, en mode gestion).

- **Nouvel utilisateur** : matricule (1 à 16 lettres, chiffres, `-` ou `_`, définitif), prénom, nom,
  rôle, PIN éventuel. **Créer et voir le badge** affiche l'aperçu ; imprimez-le.
- **Rôle** : Secouriste, Chef, Gestion ou Administrateur (voir [les notions](notions.md#badge-pin-et-rôles)).
  Gardez au moins **deux administrateurs**.
- **Badge perdu, abîmé ou expiré** (validité un an) : **Renouveler (1 an)** puis imprimer le nouveau
  badge. L'ancien badge ne fonctionne plus immédiatement. Le serveur ne garde pas la clé du badge :
  elle n'est affichée qu'à la création et au renouvellement, donc réimprimer un badge veut dire le
  renouveler. Un secouriste qui a une **passkey** n'a plus besoin de badge : pas de rappel de
  renouvellement, la colonne Badge affiche « passkey », et sur une tablette en web partagé ou au poste
  il montre la **carte temporaire** de son téléphone (QR code à côté de son prénom).
- **Départ d'un bénévole** : décochez **Compte actif**. Son nom reste dans l'historique des vérifs.
- **PIN** : **Définir le PIN** / **Supprimer le PIN** (impossible pour un admin). Un admin sans PIN le
  choisit à sa prochaine connexion. Après 5 PIN faux, le compte est bloqué 5 minutes.
- **PIN obligatoire ou désactivé** : **Rendre le PIN obligatoire** (sans PIN, il le choisit à sa
  prochaine connexion), **Désactiver le PIN** (PIN supprimé et plus jamais demandé), **Selon le
  rôle** pour revenir au réglage **Réglages > Règles du serveur > Code PIN obligatoire pour** (une
  case par rôle, toutes décochées au départ). Les admins ont toujours un PIN.
- **Demander à chaque connexion** : cochée, le PIN est demandé après le badge ; décochée, le badge
  suffit et le PIN ne sert qu'à la connexion sans badge (nom, prénom et PIN). La même case est
  proposée à chacun quand il choisit son code (fenêtre du code à la connexion, ⚙ Réglages du
  téléphone), cochée par défaut quand le code est obligatoire pour lui. Toujours cochée pour un admin.
- **Réglages du web** : les réglages que l'utilisateur choisit dans le ⚙ du front web, modifiables ici
  (**Explication de la vérif masquée** : décochez-la pour lui
  réafficher le rappel en 3 points au début de sa prochaine vérif ; **Explication du réassort
  masquée**, de même pour « Faire le réassort »).
- **Connexion sans badge** : un utilisateur qui a un PIN peut se connecter avec son prénom, son nom
  et son PIN (téléphone : bouton « Nom + PIN » du petit lecteur ou puce « Non connecté » ; poste :
  lien « Sans badge » de la fenêtre de connexion). Après 5 essais faux, pause de 15 minutes ; après
  20, il doit se reconnecter une fois avec son badge.
- **Matricule seul** : un code qui ne contient que le matricule (carte d'un autre système, code tapé à
  la douchette) est lu comme un badge sans sa clé : le PIN est alors toujours demandé, avec les mêmes
  limites que la connexion par nom. Sans PIN défini, il faut le vrai badge.
- **Historique des connexions** (en bas de la fiche) : chaque connexion réussie, de la plus récente à
  la plus ancienne, avec la date, l'heure et le moyen utilisé (web : carte, nom + PIN, passkey, QR code
  de dépannage ; poste principal : carte ou carte + PIN ; poste distant : en plus le nom de sa clé
  API). 50 lignes, puis **Connexions plus anciennes**.
- **PIN bloqué** (50 PIN faux) : la fiche l'indique en rouge. **Réinitialiser le PIN** le débloque ;
  l'utilisateur en choisit un nouveau à sa prochaine connexion. L'utilisateur peut aussi envoyer le
  lien affiché sur son téléphone : l'admin le scanne avec le front web, se connecte et confirme.
  Si le badge a pu être volé, renouvelez plutôt le badge.
- **Code oublié** : le lien **Code oublié ?** sous la saisie du PIN (téléphone et poste) bloque le
  PIN ; le téléphone affiche le même écran de déblocage, et la fiche indique « Code PIN oublié ».
- **Notification** : les admins sont prévenus d'un PIN bloqué ou oublié par notification web (case
  de l'abonnement, menu ⋯ > Notifications). Une seule notification par blocage, quel que soit le nombre de
  demandes ; toucher la notification web ouvre directement le déblocage.
- **Admin à contacter** : l'administrateur dont le nom s'affiche sur le téléphone quand le PIN est
  bloqué. Sans choix, c'est l'**admin à contacter par défaut** : case à cocher dans la fiche d'un
  administrateur (un seul à la fois). Sans admin par défaut : « un administrateur ».

Plus aucun administrateur ne peut se connecter ? Sur le serveur :
`sudo qrprotec-manage createadmin M001 Nom Prénom --pin 4821` (crée le compte ou donne un nouveau
badge et le rôle admin à un compte existant).

### Cartes d'invités

Pour les secouristes d'une autre antenne qui n'ont pas de carte : **Administration > Utilisateurs**,
onglet **Cartes d'invités**. Choisissez le nombre de cartes et leur durée, puis **Créer et voir les
cartes** : elles s'impriment avec le modèle « Carte d'invité » (`carte_invite.qr`), **sans nom**.
Laissez-en 2 ou 3 aux équipes qui peuvent recevoir des secouristes non enregistrés.

- À la première connexion, l'invité scanne la carte et donne son **prénom, son nom et son antenne** :
  ses vérifs sont à son nom (« Léa Martin (invité) »), et son antenne apparaît dans les rapports d'état
  d'un lot à une date donnée. Il n'a pas de matricule, ni de code PIN, et a les droits d'un secouriste.
- La carte vaut **48h après cette première connexion** (Réglages > Règles du serveur, « Durée des
  cartes d'invités », et carte par carte avec **Durée…**). Avant, elle reste utilisable un an.
- Un **commentaire** se note à la création (le même pour toutes les cartes créées d'un coup, par exemple
  « rangées dans le VPS au cas où ») et se change carte par carte avec **Commentaire…**. Il n'est que
  pour les admins : l'invité ne le voit pas, et il n'est pas imprimé.
- **Désactiver** coupe une carte, même déjà activée : l'invité est déconnecté tout de suite.
- Une carte sert à un seul invité. Le numéro d'une carte **jamais activée** se reprend (**Reprendre le
  numéro**) : nouvelle carte à imprimer, l'ancienne ne marche plus.
- Un invité qui revient (une semaine plus tard…) se **réactive** pour une durée à choisir, sous le même
  numéro : son historique reste à son nom. Cochez « Imprimer une carte à son nom » pour lui imprimer une
  carte avec son nom, son prénom et la mention INVITÉ.
- Dans le Journal, annuler la ligne « carte d'invité activée » (ou réactivée) annule aussi tout ce que
  l'invité a fait ensuite, jusqu'à la réactivation suivante.
- La liste dit qui a créé chaque carte et quand. Depuis le web, un admin crée aussi une carte à
  montrer à l'écran (outil de debug des codes, onglet Cartes, « Créer une carte ») : à activer dans les 24h, puis
  valable 48h.

### Ordinateurs connectés

Onglet **Ordinateurs connectés** de la même fenêtre, au poste du serveur : les autres ordinateurs
qui utilisent QRProtec sur ce serveur (bureau, portable), avec leur état et leur dernière connexion.

- **Connecter un nouvel ordinateur** : donnez-lui un nom, puis **Créer le fichier de
  configuration**. Un QR code, une adresse et un mot de passe s'affichent pendant 5 minutes : sur
  l'autre ordinateur, téléchargez le fichier, puis dans QRProtec **API hors ligne > Choisir le
  fichier…** et le mot de passe (détail dans [front seul](../installation/front-seul.md)).
- **Révoquer** : l'ordinateur n'a plus accès au serveur, tout de suite (perdu, volé, plus utilisé).
- **Réactiver** un ordinateur révoqué, ou le **Supprimer** (il faudra lui refaire un fichier).

Chaque action est notée dans le journal.

## Lots

Fenêtre **Lots** (`F2`) pour les lots eux-mêmes (fiche complète, **Nouveau lot…**, **Ordre des lots…**, **Lots archivés…**), fenêtre **Types de lots** (`F8`) pour les types de lots (rôle gestion).

- **Types de lots** : contenu attendu (type d'item, quantité, emplacement proposé parmi ceux déjà
  donnés, ordre des emplacements pour la vérif), case **Rangement du
  stock** pour les armoires et tiroirs.
- **Nouveau lot** : type, nom, lot parent
  (« Aucun : lot indépendant » ou le lot global). Aperçu et impression des étiquettes publique et
  clé. **Nombre de lots** : plusieurs lots du type d'un coup, avec leurs sous-lots (proposés d'après les
  lots existants et les rangements du référentiel), noms numérotés et modifiables, étiquettes groupées.
- **Lots exigés** (type de lot) : sous-lots fixes ou à l'assemblage, types acceptés, quantité,
  facultatif. Sur la fiche du lot : places vides, **Assembler** / **Libérer**, **Remplacer…** un lot fixe
  puis **Remettre l'original**.
- **Fiche d'un lot** : modifier le nom, le parent ou l'**emplacement de l'étiquette clé** (ex : « poche intérieure du couvercle », affiché à qui essaie de valider une vérif sans l'avoir scannée), réimprimer les étiquettes (**publique**,
  **clé**, **les deux**) et imprimer les **étiquettes d'emplacement** (nom des pochettes cochées, sans QR code), **Archiver le lot** quand il est réformé (il disparaît des listes ; il
  se réactive).
- **Régénérer la clé** : si l'étiquette clé est perdue ou a pu être copiée. L'ancienne étiquette
  clé ne fonctionne plus ; imprimez la nouvelle. Une clé est valable 1 an par défaut ; la date
  d'expiration est affichée dans la fiche.

### Rapport d'état d'un lot à une date donnée

Sur le **front web**, réservé aux **admins** (pas depuis le poste) : dans la fiche d'un lot, le petit
bouton **📋 Rapport daté** (sous **📄 Fiche PDF**) ouvre une fenêtre où l'on choisit la date et l'heure
(par défaut maintenant, jamais dans le futur) et le nom de l'antenne. **Éditer le rapport** produit un
PDF A4 à ouvrir ou télécharger :

- en tête, le nom du lot et son état à cette date (complet ou non, en vert ou en rouge), qui a édité le
  rapport et quand ;
- la liste des **secouristes cités**, une seule fois avec leur matricule (« Jeanne Dupont (M001), Karim
  Benali (M014) et Léa Moreau (M027) ») ; la suite du rapport ne donne que leur nom ;
- un court texte qui explique le scan, pour les contrôles du siège : un item n'est compté présent que si
  son étiquette a été scannée, il est donc passé entre les mains d'un secouriste ;
- pour le lot puis chacun de ses **sous-lots en cascade** : la dernière vérif avant cette date (début,
  fin et durée quand le front les a envoyés, qui, complète ou non, et la **raison d'une vérif incomplète**
  donnée à sa validation), le scellé s'il était posé, la date de
  la dernière modification du contenu attendu et qui l'a faite, puis le **contenu détaillé** item par item
  (type, iid, péremption, **dernier scan** à la seconde avant cette date, état : présent, **en plus** des
  attendus, périmé, désactivé, révision ou désinfection en retard, ou une ligne « manquant ») ; sous un item à
  tâches, les **tâches cochées** ; sous le matériel révisé ou désinfecté, la **dernière révision / désinfection**
  à cette date (avec ses tâches) et la **prochaine échéance**, en rouge si elle était dépassée ; de même pour la
  révision et désinfection d'un lot (cellule du VPS) ;
- en bas, la case **« Certifié par le TECH <antenne> »** avec nom, date et un espace pour la signature.

Les couleurs sont celles du front web, toujours doublées d'un mot : le rapport reste lisible imprimé en
noir et blanc. Le contenu est reconstitué depuis le journal des mouvements d'items ; le contenu attendu et
l'arborescence des sous-lots sont ceux d'aujourd'hui (le rapport prévient s'ils ont été modifiés après la
date choisie). Contrairement au reste du front web, le rapport donne les **noms complets** des secouristes
(document certifié). Le nom de l'antenne est retenu pour les rapports suivants, et chaque rapport édité est
noté dans le **Journal des opérations**.

## Scellés

Dans la fiche d'un lot (rôle gestion) :

1. Faites d'abord une **vérif complète** : un lot (et ses sous-lots) incomplet ou contenant des
   périmés ne peut pas être scellé, sauf **Sceller quand même**.
2. Saisissez le **numéro du scellé** physique, **Sceller le lot et imprimer les étiquettes** : deux
   étiquettes sortent, celle du scellé et l'**étiquette d'ouverture** (« Scanner après l'ouverture »).
3. Rangez l'étiquette d'ouverture **à l'intérieur** du lot, bien visible à l'ouverture, puis posez le
   scellé et collez l'étiquette du scellé à côté.

**Depuis le téléphone** (gestion et admins) : menu **⋯** de la fiche du lot, **Sceller le lot**. Les
deux étiquettes partent au poste (« Impressions en attente ») et le lot est scellé quand on lance leur
impression. Après la vérif complète d'un lot à scellé obligatoire (kit accouchement), le compte rendu
propose le même envoi. Un nouvel envoi remplace celui qui attend encore.

Une vérif lancée sur un lot à scellé obligatoire rangé dans un lot global (kit accouchement du VPS) s'arrête
une fois ce lot validé, complet ou non : elle n'enchaîne pas sur la vérif du VPS.

Celui qui ouvre le lot scanne l'étiquette d'ouverture : le scellé est marqué ouvert, même s'il n'est
pas connecté. Un écran en grand (téléphone ou poste) confirme que l'ouverture est enregistrée et que le
TECH en est informé, indique si le scellé était valide et jusqu'à quand, et montre le contenu du scellé ;
il ne propose pas de vérif et ne demande pas de signer l'ouverture. Si personne n'est connecté, elle est
enregistrée comme anonyme.

**Briser le scellé** depuis la fiche quand on ouvre le lot pour autre chose qu'une vérif. Le lot
devra être vérifié avant utilisation.

**Scellé obligatoire** : cochez cette case dans le type de lot (onglet des types de lot) pour les lots
qui doivent toujours être scellés, comme les kits accouchement. Un lot de ce type ouvert est rouge ;
après sa vérif complète il reste rouge (« doit être scellé ») jusqu'à ce qu'il soit scellé à nouveau.
À la création d'un lot de ce type, seule l'étiquette clé est proposée : l'étiquette du scellé, imprimée
au scellage avec l'étiquette d'ouverture, tient lieu d'étiquette publique (sans nom déclaré autorisé,
aucun aperçu n'est proposé).

Raccourci : après une vérif complète dans l'application, le compte rendu propose aux rôles gestion et
admin un bouton **Sceller** pour chaque lot trouvé complet et pas déjà scellé (numéro du scellé facultatif). Il scelle le
lot et ouvre l'aperçu des mêmes étiquettes que depuis la fiche du lot.

## Signalements de problèmes

Chaque signalement envoie une notification aux admins (notification web, événement « Problème
signalé »). Ils se gèrent dans la page **Signalements**, au poste (compteur rouge dans la barre de
menu) comme sur le téléphone (tuile de l'accueil). Au poste, quand un admin se connecte et qu'il reste
des signalements non traités, la fenêtre s'ouvre d'elle-même à côté de la fenêtre Lots (sauf pendant
une vérif) :

- **Nouveau** (rouge) : personne ne s'en occupe encore ;
- **En cours · utilisable** (vert) / **En cours · inutilisable** (orange) : pris en charge ; l'admin
  confirme ou corrige si l'objet reste disponible. Inutilisable, l'item doit être remplacé ;
- **Résolu** (vert) : pour un item ou un paquet, l'admin choisit ce qu'il devient : **remis en service**
  (redevient normal), **désactivé** (non conforme : à remplacer comme un périmé) ou **retiré** (déjà
  jeté : marqué supprimé). Un signalement résolu peut être rouvert.

Un signalement a trois messages au plus, visibles de tous : celui de la personne qui l'a fait, la réponse du
TECH quand il le passe en cours, et celle de la résolution. La zone de texte au-dessus des boutons est
enregistrée par le bouton choisi : « En cours · utilisable » ou « En cours · inutilisable » remplacent la réponse
en cours (déjà dans la zone, à modifier), un bouton « Résolu » enregistre la réponse de résolution. Rouvrir un
signalement efface sa réponse de résolution.

### Désactiver des items (rappel produit, non-conformité)

Réservé aux admins, au poste. Un item désactivé est invalide comme s'il était périmé : il ne compte plus
dans son lot ni dans le stock, s'affiche **DÉSACTIVÉ** et le remplaçant le sort du lot à la vérif. Une
raison est obligatoire ; tout se réactive de la même façon.

- **Un item** : fenêtre **Stock** (`F6`), onglet Items (ou **Fiche de l'item** dans la pile de scans), sélectionnez l'item, **Actions avancées** ;
- **Toute une réception** : onglet **Réception**, vue **Réceptions passées** (filtrable par type, ou « Voir les réceptions
  de ce type » depuis un item). Une réception regroupe les items reçus ensemble : utile pour un paquet
  ouvert dès la réception, ou un rappel de lot du fabricant ;
- **Un paquet fermé** : scannez son étiquette, fenêtre **Paquet fermé**, **Désactiver le paquet**.

## Journal des opérations

Fenêtre **Journal des opérations** (menu **TECH › Journal des opérations**, rôles gestion et admin) : toutes les opérations, de la plus
récente à la plus ancienne, avec qui, quand, quoi et sur quel lot. Vérifs (complètes en vert,
incomplètes en rouge), réassorts, retraits vers le stock, scellages et ouvertures de scellé, réceptions,
paquets ouverts, suppressions d'items, modifications des lots, des types, des utilisateurs et des
réglages, et connexions (type **Connexion**, qu'on ne peut pas annuler ; filtre **Quoi** pour les
masquer ou ne voir qu'elles).

- Filtres : **Qui**, **Quoi**, **Lot** (avec ses sous-lots, case à décocher), **Quand** (dates libres
  comme pour la péremption, ou **Aujourd'hui**, **7 jours**, **30 jours**) et un **texte** cherché dans
  le résumé (numéro de scellé, iid, nom de type...), le nom du lot et le nom de la personne.
- Cliquez une ligne pour son détail : items concernés, ce qui manquait à une vérif, raison d'une
  ouverture ou d'une suppression, et **Connexion** : comment la personne s'était connectée (sur le web :
  carte, nom + PIN, passkey, QR code de dépannage ; au poste principal : carte ou carte + PIN ; sur un
  poste distant, en plus le nom de sa clé API).
- Un nom en orange n'a pas été vérifié par un badge : nom déclaré, ou ouverture anonyme par l'étiquette
  intérieure jamais signée.
- Bouton **Journal du lot** dans la fiche d'un lot (fenêtre Lots, gestion et admin) : le journal filtré sur ce lot.

### Annuler une opération (admins)

Une vérif bâclée ou validée par erreur, un signalement en double, un lot marqué utilisé par erreur... :
un admin l'annule depuis le journal. Cliquez la ligne, puis **Annuler cette opération…** sous son
détail. La fenêtre de confirmation montre ce qui sera annulé, et un **motif** est obligatoire.

- L'annulation défait **tous les effets** de l'opération : une vérif annulée disparaît des vérifs du
  lot, le lot reprend son état d'avant (date de dernière vérif, vérif recommandée...), les items
  retrouvent leur place et leur compteur d'absences, les réassorts faits pendant la vérif rendent leurs
  items au stock.
- Les opérations enregistrées **en même temps** (une vérif en cascade, ses réassorts et ses retraits)
  sont annulées ensemble.
- Ses **conséquences** aussi : les opérations faites depuis qui en dépendent sont annulées avec elle,
  et listées avant de confirmer (un signalement annulé emporte les réponses du TECH à ce signalement).
- Ce qui a été changé depuis par une autre opération reste : annuler une vérif ne défait pas la vérif
  faite après elle.
- La ligne annulée reste dans le journal, en gris, marquée **ANNULÉE** (motif, qui et quand dans son
  détail et au survol), et l'annulation a sa propre ligne **Annulation**.
- Une annulation s'annule à son tour (**Annuler cette annulation…**, avec un motif) : l'opération est
  rétablie.

Seules les opérations enregistrées depuis cette mise à jour peuvent être annulées (bouton grisé sinon).

Les opérations faites avant la mise à jour sont reconstituées depuis l'historique (en gris) : vérifs,
réassorts, réceptions, paquets ouverts, et seulement le **dernier** scellage et la **dernière**
ouverture de chaque lot.

## Étiquettes

Fenêtre **Éditeur d'étiquettes** (`F10`, admin). Chaque modèle a un **usage** (item, paquet, lot
public, lot clé, scellé, ouverture du scellé, badge, étiquette de tâches) qui détermine les informations disponibles,
listées dans l'onglet **Placeholders** (`{{type_name}}`, `{{peremption}}`, `{{lot_name}}`…).
Un texte entre crochets autour du nom ne s'imprime que si la valeur n'est pas vide, devant
(`{[Exp. ]{peremption}}` donne « Exp. 31/12/2027 », ou rien pour un item non périssable), derrière
(`{{peremption}[ inclus]}`) ou des deux côtés (`{[(]{lot_name}[)]}`).
Un `![texte]` après le suffixe s'imprime seul à la place d'une valeur vide :
`{{peremption}![Non périssable]}`, `{[Exp. ]{peremption}[ inclus]![Non périssable]}`. Le suffixe et le
remplacement peuvent aussi s'écrire dans les accolades du nom : `{{peremption[ inclus]![Non périssable]}}`.

L'onglet **Toutes les étiquettes** montre en grille chaque étiquette du dossier des modèles avec son
aperçu. Celles qui servent de modèle (choisies dans **Réglages > Étiquettes et impression**) portent une
pastille verte **Modèle** et l'usage pour lequel elles sont choisies. Les autres, d'usage « Générique »,
ne servent qu'à être imprimées à la main (**Imprimer...**) : indications, autocollants, consignes… Un
clic sur l'aperçu ou **Modifier** l'ouvre dans l'onglet **Édition** ; **Nouvelle étiquette** en crée une.

- **Ajouter texte / QR / image (logo)**, positions et tailles en millimètres, texte en gras et
  aligné. **Ajouter le titre** insère `{{titre}}` (le nom de votre structure, défini dans les
  Réglages).
- Le QR code d'une étiquette **doit** contenir le placeholder prévu (`{{item_url}}`, `{{lot_url}}`…),
  sinon l'étiquette ne sera pas reconnue. L'étiquette de tâches contient `{{task_url}}` et peut
  afficher la liste `{{tasks}}` : elle remplace l'étiquette d'item pour les types qui ont des tâches. Un QR d'item qui ne contient que `{{iid}}` (ancien
  format) reste lu par les fronts, mais n'ouvre pas le front web avec l'appareil photo du téléphone. L'éditeur signale un QR trop petit pour être lu.
- Les images (logo PNG ou JPEG) se placent dans le dossier `images/` des modèles et se choisissent
  avec « Choisir une image du dossier ».
- **Enregistrer**, puis choisissez ce modèle pour son usage dans **Réglages > Étiquettes et
  impression**.

Le format du rouleau (largeur, hauteur) se règle dans les Réglages ; un modèle dessiné dans l'autre
sens est tourné automatiquement (**Retourner les étiquettes (180°)** si elles sortent à l'envers).

## Réglages du poste

Fenêtre **Réglages** (`F12`, admin). À l'ouverture, seules **Règles du serveur** et **Session et affichage**
sont dépliées ; cliquez sur le titre d'une autre section pour la déplier.

| Section | Contenu |
|---|---|
| Serveur | **Importer un fichier de configuration** (`.qrprotec` créé sur le serveur par `qrprotec-setup --front-key NOM --front-config FICHIER`, mot de passe demandé), adresse de l'API (`http://127.0.0.1:8001` sur la borne), **Tester la connexion** |
| Règles du serveur (tous les fronts) | **Autoriser les vérifs et les ajouts sans badge (nom déclaré)**, désactivé par défaut : voir ci-dessous ; **Code PIN obligatoire pour** : une case par rôle (Secouriste, Chef, Gestion ; toujours pour les administrateurs), toutes décochées par défaut ; **durée des connexions au web** en jours (voir [Durée des connexions au web](#durée-des-connexions-au-web)) |
| Session et affichage | **Machine partagée** (cochée par défaut ; décochée sur un poste personnel, l'utilisateur reste connecté jusqu'à « Se déconnecter », même après un redémarrage, et seul son PIN est redemandé à l'ouverture), taille du texte, réinitialisation après inactivité (15 min, machine partagée seulement), alerte péremption proche (30 jours), **Exiger l'étiquette clé pour valider une vérif** , **Affichage de la pile**, **Lien avec les fenêtres** et **Filtre « Pile » automatique** (voir [La pile de scans et les fenêtres](gerer-le-stock.md#la-pile-de-scans-et-les-fenêtres)) |
| Débug | **Activer les options de débug** (décoché par défaut, à laisser décoché en service) : un administrateur peut alors ajouter à un lot des items périmés, désactivés, supprimés, remplacés ou pris dans un autre lot, pour construire des lots de test. Le serveur refuse ces options à tout autre qu'un administrateur |
| Disposition par défaut | **Utiliser la disposition actuelle** : la position des fenêtres à laquelle le poste revient après inactivité |
| Étiquettes et impression | Rouleau, titre, imprimante, modèle par usage |
| Signal de mauvais scan | Bip, clignotement, LED et son de la douchette ; **Tester le signal d'erreur** |
| Notifications | **Alerte d'expiration** des étiquettes clés de lot et des badges (jours avant), voir ci-dessous |

La douchette se règle dans le menu **Douchette > Ouvrir les paramètres**. Tout le monde peut
appairer et connecter une douchette, même sans être connecté. Un utilisateur connecté règle le volume ;
le reste, mode inventaire compris, est réservé aux administrateurs. Pour un administrateur, la section
**Paramétrage** (mode clavier, modèle, réglages de la douchette, entretien) lit les réglages de la douchette et les affiche
par thème : volume, vibration, éclairage, mode de lecture, clavier de l'ordinateur, Entrée après chaque
code, types de codes lus, extinction automatique, mémoire… Chaque changement part tout de suite à la
douchette. Le **Modèle** est reconnu d'après le nom de la douchette (ex. BCST-75S) ; pour une version
AI ou un nom modifié, choisissez-le à la main, sinon les réglages ne peuvent pas être lus. Le volume (et
pour un administrateur le **mode inventaire**) se change aussi directement dans le menu **Douchette**.

En mode inventaire, la douchette garde les codes lus en mémoire (elle clignote en bleu au lieu de vert).
À l'activation du mode inventaire, la fenêtre **Mémoire de la douchette** s'ouvre avec le QR code à
scanner une fois les codes lus : la douchette envoie alors ses codes en Bluetooth (le « Data Upload » de
son manuel ; les commandes du SDK ne les envoient que sur le câble USB). **Lire la mémoire** rouvre ce QR
code, **Compter** affiche celui qui lui fait renvoyer son nombre de codes (« Total Counters = … »). Les
codes reçus s'affichent dans la fenêtre : **Traiter ces codes** les envoie dans la pile de scans,
**Traiter et supprimer les codes** vide en plus la mémoire de la douchette. Lire la mémoire ne la vide
pas ; **Vider la mémoire** l'efface, après confirmation.

Le volume de la douchette est propre à chaque utilisateur : chacun retrouve le dernier volume qu'il a
choisi dès qu'il se connecte, sur n'importe quel poste. Ceux qui n'ont rien choisi, et le poste sans
utilisateur connecté, ont le **Volume de la douchette par défaut** des règles du serveur
(**Réglages**, administrateurs).

### Sans badge : nom déclaré

Par défaut, valider une vérif, ajouter des items à un lot ou briser un scellé depuis la fiche exige un badge, sur le
poste comme au téléphone. Si vous cochez **Autoriser les vérifs et les ajouts sans badge**, la
personne qui n'a pas de badge peut saisir son nom à la place : **Continuer sans badge** dans la
fenêtre de connexion du poste, ou un appui sur **Non connecté** au téléphone (le nom y est gardé).
Ce nom n'est pas vérifié : l'historique l'affiche tel quel, distinct des personnes identifiées par
leur badge. L'étiquette clé du lot reste exigée. Le réglage est enregistré sur le serveur et
s'applique à tous les postes et à tous les téléphones.

## Notifications

Les alertes sont envoyées en notifications web (ci-dessous). Les notifications SMS (Free Mobile) ne
sont plus maintenues et ont été retirées des Réglages.

**Réglages > Notifications** du poste garde le champ **Alerte d'expiration** : nombre de jours
(30 par défaut) avant l'expiration d'une étiquette clé de lot (sauf les rangements du stock, qui
n'expirent pas) ou d'un badge pour l'alerte « expire bientôt », contrôlée chaque matin à 7h45 ; une
seconde alerte part à l'expiration. Renouveler l'étiquette ou le badge remet l'alerte à zéro.
Tant que le nom déclaré sans badge n'est pas autorisé (Réglages > Règles du serveur), les étiquettes
clés de lot n'expirent pas : le badge suffit, elles ne donnent aucune alerte ni tâche.

### Notifications web (tous opérateurs)

Sur le téléphone d'un utilisateur gestion ou admin : scanner son badge, menu **⋯ > Notifications**
(ou le lien de la page État des stocks de l'accueil), choisir les alertes, **Activer les notifications** puis **Envoyer un
test**. Le même écran liste tous ses appareils abonnés : on y change les alertes de chacun, ou on le
retire (un téléphone perdu, par exemple).

- Gestion : stock vide, commande à passer, ouverture d'un lot scellé (le clic ouvre la fiche du lot),
  un seul résumé quotidien du matériel à traiter (7h45 : lots contenant des périmés, révisions et
  désinfections à faire), départ en poste pas clos 24 h après, lot resté rouge après une vérif (« Sac de soin
  reste rouge après la vérif de Camille : manque … », activée par défaut, le clic ouvre la fiche du lot). Plus de « stock bas » (la commande à passer
  le couvre) ni d'alerte d'étiquette clé (pas en place).
- Admin : en plus, PIN bloqué, signalements, renouvellement et expiration des badges, et
  **Problème de serveur** (désactivée par défaut, à cocher) : une sauvegarde ou son envoi sur la
  machine distante a échoué, ou le serveur a rencontré une erreur. La notification dit quel journal
  lire (`journalctl -u qrprotec-backup` ou `journalctl -u qrprotec`) : il faut qu'un admin aille y voir.
  Un problème qui dure n'est rappelé qu'au bout de 12 heures ; une sauvegarde réussie remet à zéro.
- Sur le poste, **Utilisateurs > Notifications web** : décochez un type pour le couper à cet
  utilisateur sur tous ses appareils. La fiche indique aussi combien d'appareils sont abonnés. Les alertes arrivent même page fermée.

- La demande d'autorisation du navigateur s'affiche au clic sur **Activer les notifications**. Si
  le navigateur refuse sans rien afficher, les notifications sont bloquées pour ce site (réglages du
  site, icône à gauche de l'adresse) ou, sur Android, pour l'application du navigateur elle-même
  (réglages du téléphone).
- Sur iPhone (iOS 16.4 ou plus), installer d'abord l'appli sur l'écran d'accueil (Réglages ⚙ > Installer l'appli).
- La borne doit avoir un certificat HTTPS reconnu par le téléphone, et un accès Internet sortant.

### Tablettes de l'antenne : Web partagé

Sur une tablette laissée à l'antenne, connectez-vous en gestion ou en admin et cochez **Web partagé**
tout en bas des réglages ⚙ (décoché par défaut). Le réglage vaut pour cet appareil seulement et reste
enregistré dans les données du site. Sur cet appareil, une connexion n'est plus gardée comme sur un
téléphone personnel : elle s'arrête à la fermeture de l'appli et après **1h sans activité**. Les
secouristes voient la case grisée ; seuls la gestion et les admins peuvent la décocher.

### Durée des connexions au web

Le téléphone ne garde ni la clé de la carte ni de mot de passe : la connexion est liée à une clé que le
navigateur crée et ne laisse jamais sortir (impossible à copier sur un autre appareil). Elle dure :

| Connexion | Durée |
|---|---|
| Passkey, ou carte + code PIN | 30 jours sans utiliser l'appli, 90 jours au plus |
| Nom + code PIN | 7 jours sans utiliser l'appli, 30 jours au plus |
| Carte seule (code pas demandé après la carte) | tant que la carte est valable |
| QR code de dépannage du TECH | 24 h |
| Web partagé | en plus, 1 h sans activité et fermeture de l'appli |

Les durées se règlent au poste (**Réglages > Règles du serveur**, « Web, … jours »). Seuls l'outil de
debug du web (QR codes, cartes d'invités, passkeys) et le déblocage du PIN d'un autre redemandent le code
PIN (ou la passkey) **toutes les 12 h** : une petite fenêtre s'ouvre, puis l'action reprend toute seule.
Le reste de la gestion et de l'administration ne redemande rien. Renouveler la carte, bloquer le PIN ou désactiver le compte
déconnecte tous ses appareils. Téléphone perdu : **Utilisateurs > Connexions au web > Déconnecter du web**
(sans renouveler la carte), ou la personne elle-même dans ⚙ Réglages > **Où vous êtes connecté**.

## Bac à sable des lots (tests de vérif)

Pour préparer des vérifs de test sans manipuler de vrais sacs : outil de debug des codes du web (5 appuis
rapides sur « État des stocks »), onglet **Étiquettes**, **Bac à sable des lots**. Réservé aux admins, et fait
pour l'écran d'un ordinateur : le téléphone sert à scanner.

- Les lots existants sont dessinés comme des sacs ouverts, sous-lots compris, avec leur contenu attendu par
  emplacement : les items en place, une case vide pour ce qui manque.
- **Glissez** un item d'un sac à l'autre, **sur la table**, à la **poubelle** ou au stock (Ctrl+clic pour en
  prendre plusieurs ; Suppr : poubelle, T : table, Ctrl+Z : annuler). **Compléter** remet ce qui manque, pris
  sur la table puis au stock ; **Vider** sort le contenu du sac sur la table.
- **▶ Scanner** (ou **▶ Avec les sous-lots**, vérif en cascade) affiche en grand l'étiquette du sac puis ce qui
  est **physiquement** dedans : scannez-les au téléphone dans une vraie vérif.
- Le bac à sable garde le physique (dans ce navigateur), la base garde ce que l'app croit. La base est relue à
  la fin de chaque vérif : chaque item dit l'écart (« absent », « manqué ×1 », « app : dans Sac O2 »…) et
  **Depuis le début** liste ce que les vérifs ont enregistré (manqués, disparus, changés de lot).
- Les vérifs vont dans la **vraie base** : à faire sur une base de test. **Repartir de la base** remet chaque
  item là où l'app le croit.
- **Désactivé par défaut.** Il s'active au poste seulement : **Réglages > Règles du serveur**, case « Debug des
  étiquettes du web (QR codes des lots, bac à sable) ». Décochée, le serveur n'envoie aucun code de lot, d'item ni
  de paquet : l'onglet **Étiquettes** du debug le dit et reste vide (l'onglet Cartes ne change pas).
  Activation et désactivation sont notées au journal.
- Tant qu'il est activé, la Gestion de la TECH affiche en tête une tâche rouge **Désactiver le debug des
  étiquettes** (« à ne pas mettre en production »). Sur le web, son bouton **Désactiver le debug** le coupe tout
  de suite (gestion et admin) ; il ne se réactive qu'au poste.
- Chaque vérif faite pendant qu'il est activé est marquée : le **rapport d'état daté** affiche en tête un encadré
  rouge et, sous la vérif du lot, « Vérif faite avec le bac à sable des lots (outil de debug) activé : peut-être
  une vérif de test ».
- Les QR codes affichés par l'outil de debug (lots, items, scellés, paquets, comptages) portent la marque
  `debug=1` dans leur adresse ; ils se lisent comme les étiquettes imprimées, au web comme au poste. Une vérif
  où l'un d'eux est scanné est une **vérif de test** : le rapport d'état daté la donne **invalide** (encadré
  rouge en tête, « Vérif invalide » sur le lot). Rien ne le montre ailleurs. Le code-barres et le QR réduit
  d'un item ne contiennent que son iid : ils ne peuvent pas porter la marque.

## Serveur : temps de réponse et cache

Sur le web, **Gestion de la TECH > Serveur** (🖥️, admins seulement) montre comment se porte le serveur.
Les chiffres sont gardés en mémoire depuis son dernier démarrage (une semaine au plus) : ils repartent de zéro
à chaque redémarrage.

- **Temps de réponse** de l'API sur 1 h, 24 h ou 7 jours : la **médiane** (la moitié des requêtes répondent
  plus vite), la moyenne, le **p95** (« 95 % des requêtes en moins de… », seules 5 % sont plus lentes), le
  p99 et la requête la plus lente, à part pour le web (téléphones) et
  les postes. Le p95 n'est donné qu'à partir de 20 requêtes et le p99 de 100 (avant, ils ne seraient que la
  plus lente). Le préchargement des vérifs hors connexion, fait en arrière-plan sans personne qui attend, est
  compté à part, hors de ces chiffres. En vert sous 300 ms, en orange jusqu'à 1 s, en rouge au-delà. Les **erreurs serveur** (code
  500) sont des bugs ou des pannes : le détail est dans le journal (`journalctl`).
- **Les plus lents** : les points d'entrée de l'API classés du plus lent au plus rapide, avec leur nombre
  d'appels, les requêtes SQL qu'ils font et leur usage du cache des calculs (« pas de cache » : tout est
  recalculé à chaque appel). Touchez une ligne pour le détail par lot ou par item : nom du lot, nombre de
  sous-lots et d'items, temps, SQL. Dépliez **Requêtes les plus lentes** pour l'heure exacte de chacune.
- **Machine** : version, depuis quand le serveur tourne, mémoire, processeur, taille de la base, disque libre
  (avertissement sous 10 %).
- **Cache** : part des demandes de calculs lourds (tâches, À venir, état des lots, fiches des lots, prévisions,
  minimums, tableau de bord, préchargement des vérifs hors connexion) servies toutes prêtes, et pour chaque
  calcul le temps qu'il prend quand il faut le refaire. Le préchauffage les refait pendant les temps morts,
  30 s après la dernière écriture : les fiches des lots qui ont des sous-lots (VPS, armoires, B+) sont
  toujours prêtes, celle d'un sac reprend l'état de son lot global déjà calculé. En tête, le temps de calcul
  passé en arrière-plan (sans personne qui attend) et la part **inutile** : des calculs du préchauffage refaits
  (une écriture est arrivée) avant qu'une seule page s'en soit servie. Chaque calcul n'est refait qu'après une
  écriture dans une des tables qu'il lit, listées sous lui (une ligne du journal refait le tableau de bord, pas
  l'état des lots) ; une connexion ne refait que le tableau de bord (connexions en 30 jours). Sans écriture, un
  calcul sert jusqu'à minuit, sauf ce qui change à une heure précise : un départ pas clos 24 h après être parti,
  un crédit de confiance du réassort qui se termine, une demande d'impression qui expire, « depuis 3h » d'un
  signalement ; le calcul est alors refait à cette heure-là (« Refait aussi … » sous lui). Les chiffres « en 30
  jours » du tableau de bord comptent depuis minuit, 30 jours aujourd'hui compris. Le préchauffage tourne dans des processus à part
  (`QRPROTEC_CACHE_WORKERS`, 2 par défaut sur une machine à plus de 2 processeurs logiques) : il ne ralentit pas
  les pages, et une page qui a besoin d'un calcul en cours attend son résultat au lieu de le refaire.
- **Ergonomie** : les écrans du web à revoir, ci-dessous.

## Écrans du web à revoir (suivi de l'ergonomie)

Pour repérer les écrans du web qui ne sont pas clairs : **Gestion de la TECH > Serveur**, onglet
**Ergonomie**, réservé aux admins (avant dans l'outil de debug des codes).

- **Désactivé par défaut** : rien n'est chargé ni enregistré sur les téléphones. Cochez **Suivi activé** pour
  commencer ; décochez pour arrêter (les pages ouvertes s'arrêtent d'elles-mêmes).
- Le suivi est **nominatif** (prénom de la personne connectée) et n'est visible que des admins. Les
  évènements sont effacés au bout de la **conservation** choisie (30 jours par défaut, de 7 jours à un an),
  ou tout de suite avec **Tout effacer**.
- **Écrans à revoir** : les écrans classés par friction, avec pour chacun ce qui pose problème : clics sans
  effet (on touche ce qu'on croit cliquable), clics répétés (rien ne semble se passer), allers-retours (écran
  quitté aussitôt), tâches abandonnées, recherches sans résultat (le texte cherché), erreurs affichées et
  visites anormalement longues. Touchez un écran pour voir les éléments en cause et qui les a rencontrés.
- **Tâches** : vérifs, réassorts, listes et signalements terminés ou abandonnés, et l'écran où l'on abandonne.
- Filtrez sur 24 h, 7 ou 30 jours, et sur une personne.

## Documentation au poste

**Administration > Documentation** (admins, en mode gestion) ouvre cette documentation sur le poste,
sans Internet : l'arborescence des guides à gauche (sous la page ouverte, ses sections), la page à
droite. Les liens s'ouvrent dans la fenêtre ; **← Précédent** et **Suivant →** (ou `Alt+←` et `Alt+→`)
reviennent en arrière comme dans un navigateur. Un lien vers un site Internet copie son adresse dans le
presse-papiers. C'est toujours la documentation de la version installée.

## Sauvegardes

La borne fait une sauvegarde automatique chaque jour (base, configuration, réglages et modèles
d'étiquettes) et garde les 14 dernières. Elle peut les recopier après chacune sur une autre machine
(`sudo qrprotec-setup --backup-sync utilisateur@machine:/dossier`). Activez la notification
**Problème de serveur** pour être prévenu d'un échec. **Une fois par an au moins, vérifiez qu'elles
existent**, ici et sur l'autre machine. Commandes et restauration : voir le
[guide d'installation](../installation/README.md).
