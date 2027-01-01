# ###################################646f75627420796f7572206f776e206578697374656e6365###################################
#
#              """          urls.py
#       -\-    _|__
#        |\___/  . \        Created on 29 Sep. 2026 at 14:00
#        \     /(((/        by hmelica
#         \___/)))/         hmelica@student.42.fr
#
# ######################################################################################################################

from django.urls import path

from . import views, web_views

# Servies par l'API publique ET l'API locale. Les ecritures exigent une cle sur l'API publique.
public_patterns = [
    path('health/', views.health),
    path('auth/', views.auth),
    path('auth/name/', views.auth_name),
    path('auth/temp/', views.auth_temp),         # QR code de connexion temporaire (outil de debug des admins)
    path('auth/handoff/', views.auth_handoff),   # connexion passee depuis un autre navigateur du meme telephone
    # connexions du web liees a l'appareil (web_sessions.py) : jeton court, PIN ou passkey redemandes, deconnexion
    path('auth/refresh/', views.auth_refresh),
    path('auth/verify/', views.auth_verify),
    path('auth/logout/', views.auth_logout),
    path('auth/bind/', views.auth_bind),
    path('auth/passkey/options/', views.passkey_login_options),
    path('auth/passkey/', views.passkey_login),
    # poste non kiosk : connexion par la passkey du navigateur de l'ordinateur
    path('auth/poste-browser/', views.poste_browser_start),
    path('auth/poste-browser/info/', views.poste_browser_info),
    path('auth/poste-browser/approve/', views.poste_browser_approve),
    path('auth/poste-browser/poll/', views.poste_browser_poll),
    path('pin-reset/', views.pin_reset),
    path('pin-forgot/', views.pin_forgot),
    path('me/handoff/', views.my_handoff),       # lien de connexion pour un autre navigateur (installer l'appli)
    path('me/pin/', views.my_pin),               # PIN choisi, change ou supprime dans les reglages web
    path('me/sessions/', views.my_sessions),     # appareils connectes au web (liste, deconnexion)
    path('me/passkeys/', views.my_passkeys),     # passkeys de l'utilisateur (liste, creation, suppression)
    path('me/prefs/', views.my_prefs),           # reglages du front web (ligne d'info, explication de la vérif)
    path('me/desk/', views.my_desk),             # droit au web bureau (passkey, gestion/admin) et pourquoi pas
    path('items/out/', views.items_out),         # avant items/<iid>/
    path('items/<str:iid>/', views.item_detail),
    path('items/<str:iid>/history/', views.item_history),  # historique recent (fiche web, gestion et admin)
    path('items/<str:iid>/revision/', views.item_revision),
    path('items/<str:iid>/gauge/', views.item_gauge),
    path('items/<str:iid>/maintenance/date/', views.item_maintenance_date),
    path('lots/summary/', views.lots_summary),
    path('lots/batch/', views.lots_batch),   # avant lots/<id>/
    path('lots/order/', views.lots_order),   # ordre choisi des lots (gestion, admin)
    path('stock/summary/', views.stock_summary),
    path('stock/where/', views.stock_where),
    path('stock/forecast/summary/', views.stock_forecast_summary),
    path('tasks/summary/', views.tasks_summary),
    path('events/summary/', views.events_summary),
    path('orders/', views.orders_create),
    path('counts/stock/', views.counts_stock),  # items comptes : stock compte a la main (gestion, admin)
    path('orders/<int:order_id>/cancel/', views.orders_cancel),
    path('transfers/move/', views.transfers_move),  # tournee des echanges des previsions (gestion, admin)
    path('min-advice/', views.min_advice_action),  # minimum en stock : appliquer, ignorer (gestion, admin)
    path('todos/', views.todos_create),  # rappels du TECH (gestion, admin)
    path('todos/<int:todo_id>/<str:action>/', views.todos_action),
    path('debug/lot-sandbox/off/', views.lot_sandbox_off),  # desactive le bac a sable des lots (gestion, admin)
    path('debug/codes/', views.debug_codes_list),  # admins seulement
    path('debug/temp-login/', views.debug_temp_login),  # admins seulement
    path('debug/passkeys/', views.debug_passkeys),  # passkeys d'un secouriste, admins seulement
    path('debug/guest-cards/', views.debug_guest_cards),  # cartes d'invites, admins seulement
    path('debug/ux/', views.debug_ux),  # suivi de l'ergonomie du web : ecrans a revoir, reglages (admins)
    path('debug/server/', views.debug_server),  # vue Serveur : temps de reponse, cache, machine (admins)
    path('ux/events/', views.ux_events),  # signaux du front web, seulement quand le suivi est active
    path('stats/fun/', views.fun_stats_view),  # gestion et admin (stats de l'AG)
    path('dashboard/summary/', views.dashboard_summary),  # gestion et admin (tableau de bord du web)
    path('lots/<str:lot_id>/', views.lot_detail),
    path('lots/<str:lot_id>/sheet.pdf', views.lot_sheet_pdf),
    path('lots/<str:lot_id>/state-report/', views.lot_state_report),
    path('lots/<str:lot_id>/history/', views.lot_history),  # historique recent (fiche web, gestion et admin)
    path('lots/<str:lot_id>/verif/', views.lot_verif),
    path('verifs/', views.verifs),
    path('verifs/recent/', views.verifs_recent),
    path('verifs/cache/', views.verifs_cache),  # cache de vérif des fronts (vérif hors connexion)
    path('verifs/<int:verif_id>/report/', views.verif_report),
    path('lots/<str:lot_id>/add/', views.lot_add_items),
    path('lots/<str:lot_id>/unseal/', views.lot_unseal),
    path('lots/<str:lot_id>/seal-open/', views.lot_seal_open),
    path('lots/<str:lot_id>/seal-labels/', views.lot_seal_labels),  # nouveau scelle : etiquettes au poste (gestion)
    path('lots/<str:lot_id>/used/', views.lot_used),
    path('lots/<str:lot_id>/required/', views.lot_required),
    path('lots/<str:lot_id>/restock-notes/', views.lot_restock_notes),
    path('lots/<str:lot_id>/restock/', views.lot_restock),
    path('lots/<str:lot_id>/maintenance/', views.lot_maintenance),  # revision, desinfection du lot lui-meme (gestion)
    path('lots/<str:lot_id>/disinfection/', views.lot_disinfection),  # idem, desinfection (fronts d'avant)
    path('lots/<str:lot_id>/slots/<str:action>/', views.lot_slot_action),
    path('packs/<str:pack_id>/', views.sealed_pack_detail),
    path('packs/<str:pack_id>/send-labels/', views.sealed_pack_send_labels),  # web : ouvrir, etiquettes au poste
    path('packs/<str:pack_id>/prelabel/', views.sealed_pack_prelabel),  # contenu deja etiquete (gestion, admin)
    path('push/key/', views.push_key),
    path('push/subscription/', views.push_subscription),
    path('push/unsubscribe/', views.push_unsubscribe),
    path('push/test/', views.push_test),
    path('push/devices/', views.push_devices),
    path('push/devices/<int:device_id>/', views.push_device),
    path('departs/', views.departs_create),
    path('departs/list/', views.departs_list),
    path('departs/options/', views.departs_options),
    path('departs/users/', views.departs_users),
    path('departs/<str:depart_id>/', views.depart_action),
    path('departs/<str:depart_id>/<str:action>/', views.depart_action),
    path('reports/', views.reports_create),
    path('reports/list/', views.reports_list),
    path('reports/<int:report_id>/', views.report_update),
    # etiquettes d'items demandees depuis le web (admins), imprimees au poste
    path('label-prints/', views.label_prints_create),
    path('label-prints/list/', views.label_prints_list),
    path('label-prints/<int:print_id>/cancel/', views.label_print_cancel),
    # files d'impression du poste, gerees et lancees a distance par les admins (web ou autre ordinateur)
    path('label-prints/queues/', views.label_print_queues),
    path('label-prints/queues/<str:action>/', views.label_print_queue_action),
]

# Routes du poste ouvertes au web « bureau » (ordinateur, gestion et admin connectes par passkey) : servies par les
# trois API. Chaque vue passe par views.desk_user (poste : comme require_front ; web : passkey, 12 h, pas de web
# partage). Une route n'y entre qu'avec son test d'acces (tests/test_desk_access.py) : voir docs/technique/web-bureau.md.
# Paquets fermes : ouverture et pre-etiquetage du web par packs/<id>/send-labels/ et prelabel/ (publiques, comme la
# fiche du telephone) ; packs/<id>/open/ et printed/ restent au poste (etiquettes rendues et imprimees sur place).
desk_patterns = [
    path('item-types/', views.item_types),  # GET, POST (ecran Types d'items du bureau)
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
    path('packs/', views.sealed_packs),  # GET : paquets fermes (avant packs/<id>/ des routes publiques)
    path('packs/<str:pack_id>/close/', views.sealed_pack_close),  # POST : refermer un paquet ouvert par erreur
    # ecran Commandes du bureau (web/bureau/purchases.js) : commandes fournisseurs, reception d'une commande
    path('purchases/suppliers/', views.purchase_suppliers),  # GET
    path('purchases/orders/', views.purchase_orders),  # GET, POST (nouvelle commande, cases « Commandé » completees)
    path('purchases/orders/<int:order_id>/', views.purchase_order_detail),  # GET, POST (correction)
    path('purchases/orders/<int:order_id>/cancel/', views.purchase_order_cancel),  # POST
    path('purchases/orders/<int:order_id>/close/', views.purchase_order_close),  # POST (reopen : rouvrir)
    path('purchases/orders/<int:order_id>/receive/', views.purchase_order_receive),  # POST
    path('purchases/suggestions/', views.purchase_suggestions),  # GET
    path('purchases/stats/', views.purchase_stats),  # GET
    path('maintenance/', views.maintenance_overview),  # GET : onglet Entretien
    path('revisions/', views.revisions_due),  # GET
    # ecran Types de lots du bureau (web/bureau/lot-types.js)
    path('lot-types/', views.lot_types),    # GET, POST
    path('lot-types/<str:type_code>/', views.lot_type_detail),  # GET, PATCH
    path('lot-types/<str:type_code>/requirements/', views.lot_type_requirements),  # PUT (contenu attendu)
    path('lot-types/<str:type_code>/coverage/', views.lot_type_coverage),  # GET (couverture d'un referentiel)
    path('lot-types/<str:type_code>/slots/', views.lot_type_slots),  # PUT (lots exiges)
    path('operations/', views.operations),  # GET
    path('operations/<int:operation_id>/cancel/', views.operation_cancel),  # GET (apercu), POST : admins
    # telephone-douchette : sessions creees par le poste ou par le bureau (qui recoit ses scans par /ws/scanner/desk).
    # check/ est publique (page du telephone) : avant <session_id>/, qui la prendrait sinon sur l'API publique
    path('remote-scanner/check/', views.remote_scanner_check),
    path('remote-scanner/', views.remote_scanner_sessions),
    path('remote-scanner/<str:session_id>/', views.remote_scanner_session),
    # etiquettes rendues par le poste : reimpression d'items, etiquettes d'un lot, carte de connexion (admins)
    path('label-prints/desk/', views.desk_label_prints),  # GET (mes envois), POST (nouvelle demande)
    path('label-prints/desk/lots/<str:lot_id>/', views.desk_label_print_lot),  # GET
    path('label-prints/desk/<int:print_id>/cancel/', views.desk_label_print_cancel),  # POST
    # apercu avant impression : la demande comme le poste la lira, rien d'enregistre, cles remplacees
    path('label-prints/desk/preview/', views.desk_label_print_preview),  # POST
    # ecran Lots du bureau (web/bureau/lots.js). Aussi, sur l'API publique avec le garde desk_user : lots/batch/,
    # lots/order/, lots/<id>/slots/<action>/ ; lots/<id>/?desk=1 (champs de la gestion) et lots/<id>/unseal/ avec
    # {"desk": true} (sans la cle du lot)
    path('lots/', views.lots),  # GET (cles des lots au bureau), POST
    path('lots/<str:lot_id>/update/', views.lot_update),  # PATCH, archivage compris
    path('lots/<str:lot_id>/content/', views.lot_content),  # PUT : contenu propre, ordre des emplacements
    path('lots/<str:lot_id>/distribution/', views.lot_distribution),  # PUT : repartition du referentiel
    path('lots/<str:lot_id>/rotate-key/', views.lot_rotate_key),  # POST : nouvelle cle tout de suite
    path('lots/<str:lot_id>/verifs/', views.lot_verifs),  # GET
    # ecran Utilisateurs du bureau (web/bureau/users.js), admins ; ecritures = actions sensibles (desk_sensitive).
    # Noms complets aussi sur l'API publique (exception d'Hippolyte, 2026-12-13). Une carte (badge ou invite) s'imprime
    # au poste : la cle n'est jamais renvoyee au web. Le premier administrateur se cree au poste seulement.
    path('users/', views.users),  # GET, POST
    path('users/guests/', views.guest_cards),  # GET, POST (bureau : cartes creees a l'impression au poste)
    path('users/guests/<str:matricule>/', views.guest_card_actions),  # POST : reprise, reactivation
    path('users/<str:matricule>/', views.user_detail),  # GET, PATCH
    path('users/<str:matricule>/renew-key/', views.user_renew_key),  # POST (bureau : bloque l'ancienne carte)
    # ecrans Stock et TECH du bureau : versions completes du poste (le web du telephone garde ses resumes */summary/)
    path('stock/', views.stock),
    path('stock/forecast/', views.stock_forecast),  # poste : sans garde (lu sans personne de connecte)
    path('stock/verif/', views.stock_verif),  # POST : vérif de la reserve
    path('tasks/', views.tasks_list),
    path('events/', views.events_list),
    path('dashboard/', views.dashboard_view),  # tableau de bord de la TECH
    # modeles d'etiquettes gardes par le serveur (label_templates.py) : lus par tous les postes (sans personne de
    # connecte) et par le bureau, modifies par la gestion et les admins au poste comme au bureau
    path('label-templates/', views.label_templates_state),  # GET
    path('label-templates/import/', views.label_templates_import),  # POST : postes, serveur sans modele
    path('label-templates/usages/', views.label_templates_usages),  # GET, PUT
    path('label-templates/images/', views.label_template_images),  # POST
    path('label-templates/images/<str:name>', views.label_template_image),  # GET (contenu)
    path('label-templates/<str:name>/', views.label_template_detail),  # GET, PUT, DELETE
    path('label-templates/<str:name>/rename/', views.label_template_rename),  # POST
    path('label-templates/<str:name>/versions/', views.label_template_versions),  # GET
    path('label-templates/<str:name>/versions/<int:version>/restore/', views.label_template_restore),  # POST
    # imprimantes gardees par le serveur (printers.py) : reglages, rouleau en place, maintenance depuis le bureau
    path('printers/', views.printers_list),  # GET
    path('printers/<int:printer_id>/', views.printer_detail),  # GET, PATCH ; DELETE admins
    path('printers/<int:printer_id>/roll/', views.printer_roll),  # POST
    path('printers/<int:printer_id>/commands/', views.printer_commands),  # POST
]

# Servies uniquement par l'API locale (poste de gestion). Elles doivent preceder les routes publiques
# quand un meme prefixe est utilise (ex: items/batch/ avant items/<iid>/).
local_patterns = [
    path('label-prints/pending/', views.label_prints_poste),  # meme sans personne de connecte
    path('label-prints/<int:print_id>/print/', views.label_print_print),
    path('label-prints/send/', views.label_prints_send),  # front d'un autre ordinateur -> poste
    path('label-prints/<int:print_id>/detail/', views.label_print_detail),
    # machine qui pilote une imprimante (service d'impression sans ecran, ou poste), sans personne de connecte
    path('printers/me/', views.printer_me),  # POST : annonce, reglages, operations a faire
    path('printers/me/state/', views.printer_me_state),  # POST
    path('printers/me/commands/<int:command_id>/done/', views.printer_me_command_done),  # POST
    path('server-problem/', views.server_problem_report),  # kiosk distant : sauvegarde ou envoi en echec
    path('front-configs/', views.front_configs),
    path('front-configs/<str:name>/', views.front_config_detail),
    path('packs/<str:pack_id>/open/', views.sealed_pack_open),
    path('packs/<str:pack_id>/printed/', views.sealed_pack_printed),
    path('lots/<str:lot_id>/seal/', views.lot_seal),  # au bureau : seal-labels/ (scelle a l'impression)
    path('setup/', views.setup),
    path('server-settings/', views.server_settings),
    path('barcodes-printed/', views.barcodes_printed),
    path('print-counts/', views.print_counts_view),  # compteur d'impressions (consommables)
    path('consumables/', views.consumables_view),
    path('consumables/refs/', views.consumable_refs),
    path('consumables/refs/<int:ref_id>/', views.consumable_ref_detail),
    path('consumables/moves/', views.consumable_moves),
    path('consumables/moves/<int:move_id>/delete/', views.consumable_move_delete),
    path('consumables/losses/', views.consumable_losses),  # etiquettes perdues du rouleau
    path('consumables/losses/<int:loss_id>/delete/', views.consumable_loss_delete),
    path('me/scanner-volume/', views.my_scanner_volume),
    path('notifications/', views.notification_settings),
    # API SMS plus maintenue (voir notifications.py)
    # path('notifications/recipients/', views.sms_recipients),
    # path('notifications/recipients/<int:recipient_id>/', views.sms_recipient_detail),
    # path('notifications/test/', views.sms_test),
]

# Front web mobile : repond aux URLs des QR codes (a la racine du domaine public)
web_patterns = [path(name, web_views.page) for name in web_views.PAGES] + [
    path('scanner', web_views.scanner_page),
    path('bureau', web_views.bureau_page),  # page du bureau, sur ordinateur (gestion et admin en passkey)
    path('app-sw.js', web_views.app_service_worker),  # appli ouverte sans reseau (a la racine : portee = tout le site)
    path('favicon.ico', web_views.favicon),
    path('robots.txt', web_views.robots_txt),
    path('front-config/<str:token>', views.front_config_download),
    path('web/<path:name>', web_views.asset),
]
