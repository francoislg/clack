import type { StringKey } from "./en.js";

export const fr: Partial<Record<StringKey, string>> = {
  // ─── Self-test ─────────────────────────────────────────────────────
  "_selftest.plain": "Le module de localisation est branché.",
  "_selftest.one_var": "Bonjour, {name} !",
  "_selftest.two_vars": "Dépôt {repo} sur la branche {branch}.",
  "_selftest.numeric": "Compte : {count}",

  // ─── Common labels ─────────────────────────────────────────────────
  "common.save": "Enregistrer",
  "common.cancel": "Annuler",
  "common.close": "Fermer",
  "common.back": "Retour",
  "common.edit": "Modifier",
  "common.delete": "Supprimer",
  "common.create": "Créer",
  "common.submit": "Envoyer",
  "common.remove": "Retirer",
  "common.none": "_Aucun_",
  "common.none_paren": "_(aucun)_",

  // ─── Migration banner ──────────────────────────────────────────────
  "home.migration.title": ":warning: *Erreur de migration*",
  "home.migration.entry": "• *{name}* (v{version}) : {error}",
  "home.migration.admin_hint":
    "_Consultez les logs pour les détails et redémarrez Clack après avoir résolu le problème._",

  // ─── Role badge ────────────────────────────────────────────────────
  "home.role.system": "Système",
  "home.role.owner": "Propriétaire",
  "home.role.admin": "Admin",
  "home.role.dev": "Dev",
  "home.role.member": "Membre",
  "home.role.badge": "{emoji} *Votre rôle :* {label}",

  // ─── Claim ownership ───────────────────────────────────────────────
  "home.ownership.disabled_owner":
    ":warning: Le propriétaire actuel est inactif. En tant qu'admin, vous pouvez en revendiquer la propriété.",
  "home.ownership.no_owner":
    ":wave: *Bienvenue !* Ce bot n'a pas encore de propriétaire. Revendiquez-le pour le gérer.",
  "home.ownership.claim_button": "Revendiquer la propriété",

  // ─── Role management ───────────────────────────────────────────────
  "home.roles.header": "Gestion des rôles",
  "home.roles.owner_line": ":crown: *Propriétaire :* {mention}",
  "home.roles.transfer_button": "Transférer",
  "home.roles.admins_line": ":shield: *Admins :* {list}",
  "home.roles.devs_line": ":computer: *Devs :* {list}",
  "home.roles.add_admin": "+ Ajouter un admin",
  "home.roles.remove_admin": "- Retirer un admin",
  "home.roles.add_dev": "+ Ajouter un dev",
  "home.roles.remove_dev": "- Retirer un dev",
  "home.roles.modal_title": "Gestion des rôles",
  "home.roles.add_admin_modal_title": "Ajouter un admin",
  "home.roles.add_admin_select_prompt": "Sélectionner l'utilisateur à promouvoir admin",
  "home.roles.add_admin_no_permission": "Vous n'avez pas la permission d'ajouter des admins",
  "home.roles.remove_admin_modal_title": "Retirer un admin",
  "home.roles.remove_admin_no_permission": "Vous n'avez pas la permission de retirer des admins",
  "home.roles.add_dev_modal_title": "Ajouter un dev",
  "home.roles.add_dev_select_prompt": "Sélectionner l'utilisateur à promouvoir dev",
  "home.roles.add_dev_no_permission": "Vous n'avez pas la permission d'ajouter des devs",
  "home.roles.remove_dev_modal_title": "Retirer un dev",
  "home.roles.remove_dev_no_permission": "Vous n'avez pas la permission de retirer des devs",
  "home.roles.transfer_modal_title": "Transférer la propriété",
  "home.roles.transfer_select_prompt": "Sélectionner le nouveau propriétaire",
  "home.roles.error_role_not_assignable": "Ce rôle ne peut pas être attribué.",
  "home.roles.error_owner_role_locked":
    "Impossible de changer le rôle du propriétaire. Utilisez le transfert de propriété à la place.",
  "home.roles.error_owner_still_active": "Le propriétaire actuel est toujours actif.",
  "home.roles.error_not_admin":
    "Seuls les admins peuvent revendiquer la propriété d'un propriétaire désactivé.",
  "home.roles.error_not_owner": "Seul le propriétaire peut transférer la propriété.",
  "home.roles.error_target_disabled":
    "Impossible de transférer la propriété à un utilisateur désactivé.",

  // ─── Configuration ─────────────────────────────────────────────────
  "home.config.header": "Configuration",
  "home.truncated_notice":
    "_Certaines sections sont masquées pour respecter la limite d'affichage de 100 blocs de Slack._",
  "home.config.edit_role_button": "{prefix}Modifier la config {label}",
  "home.config.edit_pre_analysis_button": "{prefix}Modifier le contexte de pré-analyse",
  "home.config.edit_repo_button": ":file_folder: Modifier la config de {repo}",
  "home.config.personal_preferences_button": ":gear: Préférences personnelles",
  "home.config.see_roles_button": ":busts_in_silhouette: Rôles",
  "home.config.see_auto_responses_button": ":speech_balloon: Réponses auto",
  "home.config.see_schedules_button": ":calendar: Messages programmés",
  "home.config.see_skills_button": ":jigsaw: Compétences",
  "home.config.see_investigations_button": ":mag: Enquêtes",
  "home.config.see_plugins_button": ":electric_plug: Extensions",
  "home.config.see_mcp_button": ":satellite_antenna: Serveurs MCP",
  "home.config.see_status_button": ":information_source: État",
  "home.config.group_instructions": "Instructions",
  "home.config.group_repositories": "Dépôts",
  "home.config.group_features": "Fonctionnalités Clack",
  "home.config.group_personal": "Personnel",
  "home.config.mcp_modal_title": "Serveurs MCP",
  "home.config.plugins_modal_title": "Extensions",
  "home.config.mcp_empty": "_Aucun serveur MCP configuré._",
  "home.config.plugins_empty": "_Aucune extension chargée._",
  "home.config.chat_hint":
    "_Discutez avec moi pour modifier les fichiers de config principaux (config.json, mcp.json, .env, tool mappings) ou redémarrer l'app._",
  "home.config.role_suffix": "Config",
  "home.config.too_large": "_Trop volumineux pour l'éditeur modal_",
  "home.config.chat_to_edit": "Modifier via le chat",
  "home.config.create_new_file": "+ Créer un nouveau fichier",
  "home.config.instructions_title": "{dir}/ Instructions",
  "home.config.default_only": "_Par défaut — aucune surcharge_",
  "home.config.content_label": "Contenu",
  "home.config.reset_to_default": "Réinitialiser",
  "home.config.delete_file": "Supprimer le fichier",
  "home.config.create_override": "Créer une surcharge",
  "home.config.create_new_file_title": "Créer un nouveau fichier",
  "home.config.filename_label": "Nom de fichier",
  "home.config.filename_placeholder": "mes-instructions",
  "home.config.filename_hint": "L'extension .md est ajoutée automatiquement",
  "home.config.content_placeholder": "Saisissez le contenu des instructions…",
  "home.config.source_customized": "Personnalisé",
  "home.config.source_custom": "Sur mesure",
  "home.config.error_no_edit_permission":
    "Vous n'avez pas la permission de modifier la configuration",
  "home.config.error_save_failed": "Échec de l'enregistrement du fichier",
  "home.config.error_no_create_permission": "Vous n'avez pas la permission de créer des fichiers",
  "home.config.error_file_exists": "Le fichier « {filename} » existe déjà dans {dir}/",
  "home.config.error_create_failed": "Échec de la création du fichier",
  "home.config.deleted_title": "Supprimé",
  "home.config.file_deleted_text": "`{filename}` a été supprimé.",
  "home.config.chat_edit_intro":
    "Voici le contenu actuel de `{filepath}`. Répondez avec vos modifications ou des instructions pour mettre à jour ce fichier.",
  "home.config.chat_edit_sent": "`{filepath}` a été envoyé dans vos DM. Consultez vos messages.",

  // ─── Status ────────────────────────────────────────────────────────
  "home.status.header": "Statut",
  "home.status.repositories_block": ":file_folder: *Dépôts :*\n{list}",
  "home.status.repo_access_writable": "_lecture : {read} · écriture : {write}_",
  "home.status.repo_access_readonly": "_lecture : {read} · lecture seule_",
  "home.status.access_all": "tous",
  "home.status.access_plus": "{role}+",
  "home.status.mcp_servers_block":
    ":electric_plug: *Serveurs MCP :*\n• *Toujours chargés :* {always}\n• *À la demande :* {onDemand}",
  "home.status.skill_plugins_block": ":jigsaw: *Skill Plugins :*\n{sections}",
  "home.status.skill_eager_section": "_Eager (toujours chargés) :_\n{list}",
  "home.status.skill_lazy_section": "_Lazy (à la demande via load_skill) :_\n{list}",
  "home.status.skill_plugin_entry": "• *{name}*{suffix}",
  "home.status.skill_count_suffix": " ({count} compétences)",
  "home.status.clack_plugins_block": ":package: *Plugins :*\n{list}",
  "home.status.clack_plugins_header": ":package: *Plugins :*",
  "home.status.clack_plugin_entry": "• *{name}* ({count} outils)",
  "home.status.clack_plugin_error": "{reasons}",
  "home.status.trigger_methods": ":zap: *Modes de déclenchement :* {methods}",
  "home.status.trigger_reaction": ":{emoji}: Réaction",
  "home.status.trigger_dm": ":speech_balloon: Messages directs",
  "home.status.trigger_mention": ":mega: @Mentions",

  // ─── Limites d'utilisation (admin) ─────────────────────────────────
  "home.usage.header": "Limites d'utilisation Claude",
  "home.usage.intro":
    "_Instantané de la dernière exécution de Claude — actualisé à chaque exécution du bot._",
  "home.usage.empty":
    "_Aucune donnée d'utilisation pour l'instant. S'affiche après la prochaine exécution de Claude (authentification par abonnement uniquement)._",
  "home.usage.window_five_hour": "Horaire",
  "home.usage.window_seven_day": "Hebdomadaire",
  "home.usage.window_seven_day_opus": "Hebdomadaire (Opus)",
  "home.usage.window_seven_day_sonnet": "Hebdomadaire (Sonnet)",
  "home.usage.window_overage": "Dépassement",
  "home.usage.window_unknown": "{type}",
  "home.usage.percent": "{percent} % utilisé",
  "home.usage.percent_unavailable": "utilisation n/d",
  "home.usage.resets": "réinitialisation {resetTime}",
  "home.usage.as_of": "au {observedTime}",
  "home.usage.stale": "peut être obsolète",

  // ─── Workers ───────────────────────────────────────────────────────
  "home.workers.header": "Workers",
  "home.workers.no_active_changes": "_Aucune demande de changement active._",
  "home.workers.no_workers_yet": "_Aucun worker provisionné — la première demande en créera un._",
  "home.workers.no_workers_for_repo":
    "_Aucun worker pour ce dépôt — sera provisionné à la première acquisition._",
  "home.workers.status_line": "• Statut : {label}",
  "home.workers.branch_line": "• Branche : `{branch}`",
  "home.workers.repo_line": "• Dépôt : {repo}",
  "home.workers.by_line": "• Par : {by}",
  "home.workers.auto_respond_label": "Réponse automatique",
  "home.workers.thread_line": "• Fil : <{url}|Voir le fil>",
  "home.workers.pr_line": "\n• PR : <{url}|Voir la PR>",
  "home.workers.count_idle": "🟢 {count} inactif(s)",
  "home.workers.count_busy": "🛠️ {count} occupé(s)",
  "home.workers.count_initializing": "⏳ {count} en initialisation",
  "home.workers.count_quarantined": "⚠️ {count} en quarantaine",
  "home.workers.count_failed": "❌ {count} en échec",
  "home.workers.count_queued": "📑 {count} en file",
  "home.workers.count_active": "🔨 {count} actif(s)",
  "home.workers.more_lines": "…et {count} de plus",
  "home.workers.view_all": "Tout voir",
  "home.workers.modal_title": "Workers : {repo}",
  "home.workers.not_shown": "…et {count} de plus non affichés",
  "home.workers.detached": "(détaché)",
  "home.workers.session_suffix": " · session `{id}`",
  "home.workers.setup_incomplete_suffix": " · setup incomplet",
  "home.workers.worker_line":
    "{emoji} `{id}` · {status} · branche `{branch}`{claimed}{setup} · dernière utilisation {when}",
  "home.workers.discard_restore": "Annuler & restaurer",
  "home.workers.discard_title": "Annuler les changements locaux ?",
  "home.workers.discard_text":
    "Ceci exécute `git reset --hard HEAD` et `git clean -fd` sur `{id}`. Les changements non commités seront perdus.",
  "home.workers.discard_confirm": "Annuler",
  "home.workers.queued_entry":
    ":bookmark_tabs: en file : branche `{branch}` · session `{session}` · depuis {when}",

  // ─── Help ──────────────────────────────────────────────────────────
  "home.help.header": "Aide",
  "home.help.how_to_use": "*Comment utiliser ce bot :*",
  "home.help.reaction":
    "• *Réaction :* Réagissez à n'importe quel message avec :{emoji}: pour me poser une question",
  "home.help.dm": "• *Message direct :* Envoyez-moi un DM avec votre question",
  "home.help.mention":
    "• *Mention :* @mentionnez-moi dans n'importe quel canal avec votre question",
  "home.help.stop":
    "• *Arrêt :* Réagissez avec :{emoji}: (ou tapez-le dans un court message) pour annuler le travail en cours et me faire taire dans un fil",
  "home.help.context": "_J'analyse votre code source et réponds à vos questions en langage clair._",

  // ─── Settings modal ────────────────────────────────────────────────
  "home.settings.title": "Paramètres",
  "home.settings.delivery_label":
    "*Livraison des réactions*\nComment souhaitez-vous recevoir les réponses lorsque vous réagissez avec l'emoji déclencheur ?",
  "home.settings.delivery_dm_label": "Message direct",
  "home.settings.delivery_dm_description":
    "Obtenez un fil DM privé pour affiner avant de partager.",
  "home.settings.delivery_thread_label": "Fil",
  "home.settings.delivery_thread_description":
    "La réponse est publiée directement dans le fil du canal.",
  "home.settings.notify_label":
    "*Notification de réponse*\nSi la réponse prend plus de 60 secondes, publier un message de suivi pour recevoir une notification Slack ?",
  "home.settings.notify_on_label": "Activé",
  "home.settings.notify_on_description":
    "Si la réponse prend plus de 60 secondes, publier un suivi pour vous notifier sur Slack.",
  "home.settings.notify_off_label": "Désactivé",
  "home.settings.notify_off_description": "Pas de message supplémentaire — juste la réponse.",
  "home.settings.investigation_tag_label": "🔎 Mention lors des enquêtes",
  "home.settings.investigation_tag_on_label": "Me mentionner",
  "home.settings.investigation_tag_on_description":
    "Me mentionner (notification) dans le message d'ouverture de l'enquête.",
  "home.settings.investigation_tag_off_label": "Ne pas me mentionner",
  "home.settings.investigation_tag_off_description":
    "Afficher mon nom en texte simple, sans notification.",
  "home.settings.investigation_breadcrumb_label": "🔎 Fil d'Ariane d'enquête",
  "home.settings.investigation_breadcrumb_explicit_label": "Publier un repère",
  "home.settings.investigation_breadcrumb_explicit_description":
    "Laisser une note dans le fil d'origine avec un lien vers l'enquête.",
  "home.settings.investigation_breadcrumb_silent_label": "Rester silencieux",
  "home.settings.investigation_breadcrumb_silent_description":
    "Démarrer l'enquête sans rien publier dans le fil d'origine.",

  // ─── User select / remove modals ───────────────────────────────────
  "home.user_select.label": "Sélectionner un utilisateur",
  "home.user_select.error_none": "Veuillez sélectionner un utilisateur",
  "home.user_remove.prompt": "Sélectionnez un utilisateur à retirer :",
  "home.user_remove.placeholder": "Sélectionner un utilisateur à retirer",
  "home.user_remove.label": "Utilisateur",

  // ─── Enquêtes ──────────────────────────────────────────────────────
  "investigations.parent": "🔎 {requester} a demandé une enquête sur : {link}",
  "investigations.breadcrumb_channel": "🔎 Enquête en cours dans {link}.",
  "investigations.breadcrumb_dm": "🔎 Continuation de cette conversation en DM.",
  "investigations.reactor_duplicate": "Ce fil est déjà en cours d'enquête : {link}",
  "investigations.reactor_resolve_failed":
    "Impossible de retrouver le fil du message. Veuillez réessayer.",
  "investigations.reactor_cycle":
    "Impossible d'enquêter sur un fil qui se trouve déjà dans le canal d'enquête.",
  "investigations.reactor_not_in_channel":
    "Je ne peux pas enquêter sur ce fil, car je ne suis pas membre de ce canal. Invitez-moi dans le canal, puis réessayez.",
  "investigations.reactor_unconfigured":
    "Le mode Enquête n'est pas configuré — un admin doit choisir un canal d'enquête depuis l'onglet Accueil. Le propriétaire a été notifié.",
  "investigations.owner_unconfigured":
    "{user} a tenté de lancer une enquête, mais aucun canal d'enquête n'est configuré. Choisissez-en un dans l'onglet Accueil → Enquêtes.",
  "investigations.home_section_title": "🔎 Enquêtes",
  "investigations.home_channel_label": "Canal d'enquête",
  "investigations.home_channel_placeholder": "Sélectionnez un canal",
  "investigations.home_unconfigured_warning":
    "⚠️ Aucun canal d'enquête sélectionné. Les réactions d'enquête notifieront le propriétaire jusqu'à ce que vous en choisissiez un.",
  "investigations.home_open_none": "Aucune enquête en cours.",
  "investigations.home_open_item": "{link} · suivi de {count} fil(s) · lancée par {user}",
  "investigations.home_close_button": "Fermer",

  // ─── Auto-respond ──────────────────────────────────────────────────
  "home.auto_respond.header": "Réponse automatique",
  "home.auto_respond.modal_title": "Règles de réponse auto",
  "home.auto_respond.conversations_header": "*Conversations suivies*",
  "home.auto_respond.conversation_level": "attention : {level}",
  "home.auto_respond.attention_label": "Suivi du fil (facultatif)",
  "home.auto_respond.attention_hint":
    "Comment Clack traite les réponses dans les fils que cette règle démarre. Un niveau plus élevé ne rend pas la réponse au premier message de la règle plus fiable.",
  "home.auto_respond.attention_option_default": "Par défaut (moyenne)",
  "home.auto_respond.attention_option_always":
    "Toujours : répondre à chaque message du fil, sans filtre",
  "home.auto_respond.attention_option_high":
    "Élevée : répondre à presque tout, sauf aux échanges entre d'autres",
  "home.auto_respond.attention_option_medium":
    "Moyenne : répondre quand un message semble pertinent",
  "home.auto_respond.attention_option_low":
    "Faible : répondre seulement si interpellé; peut cesser de suivre",
  "home.auto_respond.attention_short_always": "toujours (sans filtre)",
  "home.auto_respond.attention_short_high": "élevée",
  "home.auto_respond.attention_short_medium": "moyenne",
  "home.auto_respond.attention_short_low": "faible",
  "home.auto_respond.attention_suffix": " · Attention : {level}",
  "home.auto_respond.conversation_expires": "expire dans {time}",
  "home.auto_respond.conversation_dormant": "en veille — se réengagera si la conversation reprend",
  "home.auto_respond.conversation_sessions": "{count} session(s) liée(s)",
  "home.auto_respond.stop_following": "Ne plus suivre",
  "home.auto_respond.empty": "_Aucune règle auto-respond configurée._",
  "home.auto_respond.paused_suffix": " _(en pause)_",
  "home.auto_respond.pre_analysis_suffix": " · Pré-analyse",
  "home.auto_respond.keywords_suffix": " · Mots-clés : {list}",
  "home.auto_respond.add_rule": "+ Ajouter une règle",
  "home.auto_respond.modal_title_edit": "Modifier la règle",
  "home.auto_respond.modal_title_add": "Ajouter une règle",
  "home.auto_respond.channels_label": "Canaux",
  "home.auto_respond.channels_placeholder": "Sélectionnez les canaux à surveiller",
  "home.auto_respond.users_label": "Filtrer par utilisateurs/bots (optionnel)",
  "home.auto_respond.users_placeholder": "Laisser vide pour correspondre à tous les messages",
  "home.auto_respond.keywords_label": "Mots-clés (optionnel)",
  "home.auto_respond.keywords_placeholder": "ex. CRITICAL, timeout, OOM — séparés par des virgules",
  "home.auto_respond.extra_context_label": "Contexte supplémentaire (optionnel)",
  "home.auto_respond.extra_context_placeholder":
    "ex. Ceci est une alerte d'erreur Sentry. Concentrez-vous sur la stack trace et trouvez le code concerné.",
  "home.auto_respond.pre_analysis_label": "Contexte de pré-analyse (optionnel)",
  "home.auto_respond.pre_analysis_placeholder":
    "ex. Ne répondre que si c'est une erreur actionnable — laisser vide pour ignorer la pré-analyse",
  "home.auto_respond.pre_analysis_hint":
    "Quand défini, un check IA rapide détermine si le message vaut une réponse avant de lancer la réponse complète.",
  "home.auto_respond.context_hint":
    "Le bot doit être membre des canaux sélectionnés pour recevoir les messages.",
  "home.auto_respond.disable_rule": "Désactiver la règle",
  "home.auto_respond.enable_rule": "Activer la règle",
  "home.auto_respond.delete_rule": "Supprimer la règle",
  "home.auto_respond.delete_confirm_title": "Supprimer la règle ?",
  "home.auto_respond.delete_confirm_text":
    "Ceci supprimera définitivement cette règle auto-respond.",
  "home.auto_respond.error_no_permission":
    "Vous n'avez pas la permission de gérer les règles de réponse auto",
  "home.auto_respond.error_no_channels": "Sélectionnez au moins un canal",
  "home.auto_respond.error_unknown_attention": "Niveau d'attention inconnu",
  "home.auto_respond.error_rule_gone": "La règle n'existe plus (elle a peut-être été supprimée)",
  "home.auto_respond.error_save_failed": "Impossible d'enregistrer la règle. Réessayez.",
  "home.auto_respond.deleted_title": "Supprimée",
  "home.auto_respond.deleted_text": "Règle supprimée.",

  // ─── Scheduled messages ────────────────────────────────────────────
  "home.scheduled.header": "Messages programmés",
  "home.scheduled.modal_title": "Messages programmés (liste)",
  "home.scheduled.modal_empty": "_Aucun message programmé pour l'instant._",
  "home.scheduled.plugin_header": "Messages programmés des plugins",
  "home.scheduled.plugin_hint":
    "Lecture seule — réconciliés depuis la config plugin. Modifiez `data/config.json` pour changer la programmation/le prompt ; pause/reprise depuis ici.",
  "home.scheduled.paused_suffix": " _(en pause)_",
  "home.scheduled.skipped_suffix": " _(dernière exécution ignorée)_",
  "home.scheduled.ran_without_responses_suffix": " _(exécuté sans réponses)_",
  "home.scheduled.one_time_suffix": " · _ponctuel_",
  "home.scheduled.plugin_suffix": " · _plugin : {plugin}_",
  "home.scheduled.jitter_suffix": " · décalage : {minutes}m",
  "home.scheduled.pause": "Pause",
  "home.scheduled.resume": "Reprendre",
  "home.scheduled.modal_title_edit": "Modifier la programmation",
  "home.scheduled.modal_title_add": "Ajouter une programmation",
  "home.scheduled.name_label": "Nom",
  "home.scheduled.name_placeholder": "p.ex. Récap matinal des PR",
  "home.scheduled.name_hint":
    "Libellé court affiché dans la page d'accueil et les cartes d'outils (1-80 caractères).",
  "home.scheduled.channel_label": "Canal",
  "home.scheduled.channel_placeholder": "Sélectionnez un canal",
  "home.scheduled.cron_label": "Expression cron",
  "home.scheduled.cron_placeholder": "ex. 0 9 * * * (tous les jours à 9h)",
  "home.scheduled.cron_hint": "Cron 5 champs : minute heure jour-du-mois mois jour-de-semaine",
  "home.scheduled.jitter_label": "Décalage aléatoire (minutes, optionnel)",
  "home.scheduled.jitter_placeholder": "p.ex. 5",
  "home.scheduled.jitter_hint":
    "Étale chaque exécution d'un décalage aléatoire allant jusqu'à ce nombre de minutes après l'heure programmée, pour qu'un message récurrent ne tombe pas toujours pile à l'heure ronde. 0 ou vide = exécution exactement à l'heure. Max 30.",
  "home.scheduled.jitter_modal_label": "Décalage aléatoire",
  "home.scheduled.replay_window_label": "Fenêtre de rattrapage (minutes, optionnel)",
  "home.scheduled.replay_window_placeholder": "p.ex. 90",
  "home.scheduled.replay_window_hint":
    "Quand une exécution est manquée (p.ex. pendant que le bot était hors ligne), elle s'exécute quand même au redémarrage si celui-ci survient dans ce nombre de minutes après l'heure manquée. Vide ou 0 = ne jamais rattraper une exécution manquée.",
  "home.scheduled.replay_window_modal_label": "Fenêtre de rattrapage",
  "home.scheduled.missed_suffix": " _(manquée : {time})_",
  "home.scheduled.prompt_label": "Prompt (contenu dynamique)",
  "home.scheduled.prompt_placeholder":
    "Que doit faire Claude ? ex. Résumer les PR mergées aujourd'hui",
  "home.scheduled.skip_label": "Conditions d'ignorer (optionnel)",
  "home.scheduled.skip_placeholder":
    "ex. Ignorer si aucune PR n'a été mergée dans les dernières 24h",
  "home.scheduled.skip_hint":
    "Quand défini, Claude évalue avant chaque exécution et peut décider de ne pas publier. Laisser vide pour toujours publier.",
  "home.scheduled.context_hint":
    "Claude génère le contenu à chaque exécution. Le bot doit être membre du canal sélectionné.",
  "home.scheduled.send_now": "Envoyer maintenant",
  "home.scheduled.send_confirm_title": "Envoyer maintenant ?",
  "home.scheduled.send_confirm_text":
    "Ceci exécute le message programmé immédiatement. La programmation régulière n'est pas affectée.",
  "home.scheduled.disable": "Désactiver",
  "home.scheduled.enable": "Activer",
  "home.scheduled.delete_confirm_title": "Supprimer le message programmé ?",
  "home.scheduled.delete_confirm_text": "Ceci supprimera définitivement ce message programmé.",
  "home.scheduled.plugin_modal_title": "Programmation plugin",
  "home.scheduled.plugin_modal_intro":
    "Lecture seule — ce message programmé est réconcilié depuis la config plugin. Pour modifier la programmation ou le prompt, éditez `data/config.json`.",
  "home.scheduled.plugin_pause_explanation":
    "Mettre en pause empêche cette programmation de s'exécuter jusqu'à la reprise. La config plugin reste inchangée — la prochaine réconciliation ne la réactivera pas.",
  "home.scheduled.sending_title": "Envoi en cours...",
  "home.scheduled.sending_text":
    "Exécution du message programmé dans <#{channel}>. Cela peut prendre un instant.",
  "home.scheduled.deleted_title": "Supprimé",
  "home.scheduled.deleted_text": "Message programmé supprimé.",
  "home.scheduled.error_name_required": "Indiquez un nom court et descriptif",
  "home.scheduled.error_channel_required": "Sélectionnez un canal",
  "home.scheduled.error_cron_required": "Indiquez une expression cron",
  "home.scheduled.error_prompt_required": "Indiquez un prompt",
  "home.scheduled.error_cron_invalid": "Expression cron invalide",
  "home.scheduled.error_jitter_range": "Saisissez un nombre entier de minutes entre 0 et {max}",
  "home.scheduled.error_replay_window_range":
    "Saisissez un nombre entier de minutes entre 0 et {max}",
  "home.scheduled.shared_header": "Partagées",
  "home.scheduled.yours_header": "Vos programmations",
  "home.scheduled.non_accessible_header": "Non accessibles",
  "home.scheduled.other_users_header": "Programmations d'autres utilisateurs",
  "home.scheduled.modal_share_option": "Partager avec tout le monde",
  "home.scheduled.modal_share_label": "Partage",
  "home.scheduled.modal_share_hint":
    "Chacun peut éditer, désactiver et lancer une programmation partagée. La suppression et la modification de ce paramètre restent vôtres et aux admins.",
  "home.scheduled.modal_creator_only_option": "Moi seul peux la lancer",
  "home.scheduled.modal_creator_only_label": "Lancer maintenant",
  "home.scheduled.modal_creator_only_hint":
    "Personne d'autre, admins compris, ne peut lancer cette programmation à la demande. Les exécutions planifiées et les modifications ne changent pas.",
  "home.scheduled.refused_run_creator_only": "Seul <@{owner}> peut lancer cette programmation.",
  "home.scheduled.unnamed": "(sans nom)",
  "home.scheduled.refused_view": "Vous ne pouvez pas ouvrir cette programmation.",
  "home.scheduled.refused_edit": "Vous ne pouvez pas modifier cette programmation.",
  "home.scheduled.refused_run": "Vous ne pouvez pas exécuter cette programmation.",
  "home.scheduled.refused_remove":
    "Seul <@{owner}> ou un admin peut retirer cette programmation. Vous pouvez la désactiver à la place.",
  "home.scheduled.error_channel_denied":
    "Vous ne voyez pas ce canal, donc vous ne pouvez pas changer ce que fait cette programmation.",
  "home.scheduled.run_channel_denied":
    "Vous ne voyez pas <#{channel}>, donc vous ne pouvez pas exécuter cette programmation.",
  "home.scheduled.now_owned_text":
    "Cette programmation vous appartient maintenant : ses exécutions agissent en votre nom.",

  // ─── Action buttons ────────────────────────────────────────────────
  "blocks.action_label_choice": "Sélectionner",
  "blocks.action_label_followup": "Continuer",
  "blocks.action_label_post_to": "Publier dans le fil",
  "blocks.action_label_change": "Démarrer le changement",
  "blocks.action_label_change_and_test": "Démarrer et tester",
  "blocks.action_label_config_update": "Appliquer la modification",
  "blocks.action_label_config_revert": "Retirer la personnalisation",
  "blocks.action_label_config_delete": "Supprimer le fichier",
  "blocks.action_label_list_items_delete": "Supprimer les éléments",
  "blocks.action_label_update": "Mettre à jour",
  "blocks.data_table_default_caption": "Tableau",

  // ─── Error blocks ──────────────────────────────────────────────────
  "blocks.crash_error": ":warning: Claude semble avoir crashé, vous pouvez réessayer.",
  "blocks.try_again_button": "🔄 Réessayer",
  "blocks.usage_limit_error":
    "😴 Claude n'a plus d'utilisation disponible pour le moment — de retour vers {resetTime}.",
  "blocks.usage_limit_error_no_reset":
    "😴 Claude n'a plus d'utilisation disponible pour le moment — veuillez réessayer plus tard.",

  // ─── Worker quarantine DM ──────────────────────────────────────────
  "changes.quarantine.trigger_release": "fin de PR",
  "changes.quarantine.trigger_branch_switch": "changement de branche",
  "changes.quarantine.trigger_idle_release": "passage de libération à l'inactivité",
  "changes.quarantine.title": ":warning: Worker `{workerId}` en quarantaine",
  "changes.quarantine.repo": "*Dépôt :* {repo}",
  "changes.quarantine.branch": "*Branche :* {branch}",
  "changes.quarantine.trigger": "*Déclencheur :* {trigger}",
  "changes.quarantine.dirty_header": "*Fichiers suivis modifiés ({count}) :*",
  "changes.quarantine.more_files": "\n…et {n} de plus",
  "changes.quarantine.footer":
    "Le worker est exclu des acquisitions jusqu'à résolution. Annulez les changements via le bouton « Annuler & restaurer » de l'onglet Accueil (ou retirez `.clack-quarantine.json` de `{path}` manuellement) une fois votre décision prise.",
  "changes.quarantine.branch_detached": "(détaché)",

  // ─── State quarantine / freeze owner DM ────────────────────────────
  "state.quarantine.dm_title": ":warning: {count} en quarantaine dans {source}",
  "state.quarantine.dm_entry": "• `{key}` — champ `{field}` : {error}",
  "state.quarantine.dm_footer":
    "Ces entrées ont été préservées (jamais supprimées) et ne seront PAS utilisées. Consultez-les dans l'onglet Accueil, section *État en quarantaine*.",
  "state.quarantine.freeze_title":
    ":rotating_light: {source} suspendu — impossible de charger son fichier d'état",
  "state.quarantine.freeze_snapshot": "Une copie du fichier a été enregistrée dans `{path}`.",
  "state.quarantine.freeze_no_snapshot":
    "Le fichier n'a pas pu être copié, mais il a été laissé intact sur le disque.",
  "state.quarantine.freeze_footer":
    "Ce magasin est suspendu tant que le fichier n'est pas réparé. Le fichier d'origine n'a PAS été écrasé.",

  // ─── Serveur d'outils non listable — DM au propriétaire ────────────
  "tools.unlistable.dm_title":
    ":rotating_light: {count} serveur(s) d'outils ne peuvent pas lister leurs outils — Claude n'en voit aucun",
  "tools.unlistable.dm_entry": "• `{server}` : {error}",
  "sandbox.credential_guard.dm_title":
    ":rotating_light: La protection des identifiants n'a pas bloqué une lecture test du fichier `.env` des identifiants",
  "sandbox.credential_guard.dm_entry": "• Cause : {reason}",
  "sandbox.credential_guard.dm_footer":
    "Les outils de fichiers de Claude pourraient lire les identifiants — consultez les journaux et corrigez avant de vous fier au bot.",
  "sandbox.mcp_unlistable.dm_title":
    ":warning: {count} serveur(s) MCP ne peuvent pas lister leurs outils avec la liste d'autorisation de l'environnement de l'agent",
  "sandbox.mcp_unlistable.dm_entry": "• `{server}` : {error}",
  "sandbox.mcp_unlistable.dm_footer":
    "Les serveurs MCP stdio ne reçoivent que l'environnement autorisé, plus leur propre `env` de mcp.json. Ajoutez toute variable nécessaire à un serveur dans son entrée `env`.",
  "tools.unlistable.dm_footer":
    "La liste a échoué sur chaque serveur, ce qui cache à Claude tous ses outils. La cause est dans le code — il faut un correctif et un déploiement.",
  "tools.dropped.dm_title":
    ":rotating_light: {count} outil(s) exclu(s) de la liste d'outils de leur serveur — Claude ne peut pas les voir",
  "tools.dropped.dm_entry": "• `{tool}` : {detail}",
  "tools.dropped.dm_footer":
    "Le schéma d'entrée de chaque outil ne peut pas être converti en JSON Schema (par exemple un champ `z.bigint`, `z.date`, `z.map` ou `z.custom`). Les autres outils du serveur se chargent quand même. La cause est dans le code — il faut un correctif et un déploiement.",
  "tools.inline_budget.dm_title":
    ":warning: {count} budget(s) de contexte dépassé(s) — chaque session charge ceci avant son premier message",
  "tools.inline_budget.dm_entry":
    "• {subject} : {measured} Ko, budget {budget} Ko. Les plus gros : {largest}",
  "tools.inline_budget.subject_inline_total": "Schémas des outils intégrés (total)",
  "tools.inline_budget.subject_inline_tool": "Un outil intégré",
  "tools.inline_budget.subject_baseline_total": "Instructions de base (total)",
  "tools.inline_budget.dm_footer":
    "Déplacez les gros outils dans un groupe d'outils à la demande (`registerToolGroup`) et les longs textes dans une instruction de plugin ou de groupe, pour que les sessions ne les chargent qu'au besoin.",

  // ─── Portée manquante sur le jeton du bot — DM au propriétaire ─────
  "scopes.missing.dm_title":
    ":rotating_light: Il manque au jeton du bot {count} portée(s) requise(s) par la configuration actuelle",
  "scopes.missing.dm_entry": "• Portée `{scope}`",
  "scopes.missing.dm_footer":
    "Les fonctionnalités qui dépendent de ces portées échouent tant que le jeton ne les a pas. Régénérez le manifeste avec `npm run manifest`, téléversez-le de nouveau dans l'application Slack, puis réinstallez l'application dans l'espace de travail.",

  // ─── Serveur MCP refusé — DM au propriétaire ───────────────────────
  "mcp.refused.dm_title":
    ":rotating_light: {count} serveur(s) MCP de `mcp.json` ont été refusés parce qu'ils atteignent un répertoire protégé",
  "mcp.refused.dm_entry": "• Serveur `{server}` : {reason}",
  "mcp.refused.dm_footer":
    "Un serveur refusé est exclu du registre et ne peut pas être attaché. Faites pointer sa commande, ses arguments et son environnement vers des chemins hors des répertoires des identifiants, de configuration de Claude et des dépôts, puis enregistrez de nouveau `mcp.json`.",
  "tool_mapping.unmapped.dm_title":
    ":label: {count} serveur(s) MCP liés à une connexion n'ont pas de libellés pour les cartes de tâches",
  "tool_mapping.unmapped.dm_entry": "• `{server}` (connexion `{connection}`)",
  "tool_mapping.unmapped.dm_footer":
    "Leurs appels d'outils affichent un libellé générique sur les cartes de tâches. Le plugin propriétaire de la connexion peut enregistrer des libellés avec `registerConnectionToolMappings`, ou ajouter `data/configuration/tool_mapping/<server>.json`.",
  "plugins.refused.dm_title":
    ":rotating_light: {count} plugin(s) local(aux) ont été refusés parce que leur code enfreint les règles des plugins",
  "plugins.refused.dm_entry": "• Plugin `{plugin}` : `{file}` ligne {line} ({rule})",
  "plugins.refused.dm_footer":
    "Un plugin refusé n'est pas chargé. Corrigez le code signalé (ou retirez le plugin de `plugins` dans `config.json`), puis redémarrez.",
  "plugins.duplicate.dm_title":
    ":rotating_light: {count} plugin(s) ont été refusés parce qu'un autre plugin utilise déjà leur nom",
  "plugins.duplicate.dm_entry":
    "• Plugin `{plugin}` : déjà chargé depuis {existing}, {refused} refusé",
  "plugins.duplicate.dm_footer":
    "Un plugin refusé n'est pas chargé. Renommez l'un des plugins (ou retirez-en un de `plugins` dans `config.json`), puis redémarrez.",
  "plugins.bad_name.dm_title":
    ":rotating_light: {count} plugin(s) local(aux) ont été refusés parce que le nom de leur dossier n'est pas un nom simple",
  "plugins.bad_name.dm_entry": "• Plugin `{plugin}` : {refused} refusé",
  "plugins.bad_name.dm_footer":
    "Un plugin refusé n'est pas chargé. Renommez son dossier en n'utilisant que des lettres, des chiffres, `_` et `-`, puis redémarrez.",
  "connections.key_missing.dm_title":
    ":rotating_light: Les connexions utilisateur sont désactivées parce que la clé de chiffrement est absente ou invalide",
  "connections.key_missing.dm_entry":
    "• `{variable}` n'est pas défini, ou ne fournit pas une valeur base64 de 32 octets",
  "connections.key_missing.dm_footer":
    "Placez 32 octets aléatoires en base64 (par exemple `openssl rand -base64 32`) dans `CLACK_SECRETS_KEY`, ou dans un fichier désigné par `CLACK_SECRETS_KEY_FILE`, puis redémarrez.",

  // ─── Actions de connexion en attente ───────────────────────────────
  "connections.action.prompt_footer":
    "Seule la personne qui a fait la demande peut confirmer. Rien ne change d'ici là ; cette demande expire dans 24 heures.",
  "connections.action.confirm": "Confirmer",
  "connections.action.cancel": "Annuler",
  "connections.action.expired":
    "Cette demande a expiré ou a déjà été traitée. Redemandez si vous voulez toujours la modification.",
  "connections.action.not_requester":
    "Seule la personne qui a fait la demande peut la confirmer ou l'annuler.",
  "connections.action.cancelled": "Annulé. Rien n'a été modifié.",
  "connections.action.not_usable":
    "Votre compte connecté ne peut plus servir pour cette action, donc rien n'a été modifié. Reconnectez-le depuis l'onglet Accueil et redemandez.",
  "connections.action.unavailable":
    "Cette action n'est plus disponible, donc rien n'a été modifié.",
  "connections.action.failed": "La modification a échoué. Rien n'a été confirmé comme fait.",

  // ─── Onglet Accueil : comptes connectés ────────────────────────────
  "connections.home.title": "Comptes connectés",
  "connections.home.not_connected": "*{provider}* : non connecté",
  "connections.home.active": "*{provider}* : connecté en tant que {account}",
  "connections.home.expired": "*{provider}* : la connexion de {account} a expiré, reconnectez-la",
  "connections.home.active_no_account": "*{provider}* : connecté",
  "connections.home.expired_no_account": "*{provider}* : la connexion a expiré, reconnectez-la",
  "connections.home.features": "Fonctionnalités : {features}",
  "connections.home.no_features": "aucune",
  "connections.home.connect_button": "Connecter",
  "connections.home.reconnect_button": "Reconnecter",
  "connections.home.edit_button": "Modifier",
  "connections.permissions.manage_button": "Gérer les permissions",
  "connections.permissions.title": "Droits d'utilisation",
  "connections.permissions.intro":
    "Choisissez où et pour qui chaque fonctionnalité {provider} peut être utilisée. Les changements s'appliquent dès le prochain message.",
  "connections.permissions.submit": "Enregistrer",
  "connections.permissions.close": "Annuler",
  "connections.permissions.where_label": "Où l'utiliser",
  "connections.permissions.where.custom": "Personnalisé",
  "connections.permissions.where.dm_always": "Les MP sont toujours permis.",
  "connections.permissions.where.places_label": "Aussi permis dans (avec Personnalisé)",
  "connections.permissions.place.dm": "MP",
  "connections.permissions.place.group": "MP de groupe",
  "connections.permissions.place.channel": "Canaux",
  "connections.permissions.place.scheduled": "Tâches planifiées",
  "connections.permissions.min_role_label": "Rôle minimum",
  "connections.permissions.role.member": "Tout le monde",
  "connections.permissions.role.dev": "Devs et plus",
  "connections.permissions.role.admin": "Admins et plus",
  "connections.permissions.role.owner": "Propriétaire seulement",
  "connections.permissions.use_default": "Valeur par défaut ({value})",
  "connections.permissions.same_as_parent": "Comme {feature} ({value})",
  "connections.permissions.invalid_value":
    "Cette valeur n'est plus valide. Choisissez-en une autre.",
  "connections.permissions.not_admin":
    "Seuls les admins peuvent modifier les permissions des fonctionnalités.",
  "connections.permissions.save_failed": "Impossible d'enregistrer les permissions. Réessayez.",
  "connections.permissions.show": "Afficher",
  "connections.permissions.hide": "Masquer",
  "connections.permissions.customized": "Personnalisé",
  "connections.permissions.summary_item": "{label} : {value}",
  "connections.permissions.summary_default": "{value} (par défaut)",
  "connections.permissions.summary_same_as_parent": "{value} (comme {feature})",
  "connections.permissions.children_overflow":
    "Aussi sous {feature}, non affichés ici : {children}",
  "connections.permissions.invalid_hidden_value":
    "Une valeur de {feature} n'est plus valide. Affichez {feature} pour la corriger.",
  "connections.modal.title": "Connecter un compte",
  "connections.modal.submit": "Terminer",
  "connections.modal.intro":
    "Choisissez les accès {provider} à accorder, puis ouvrez la page de consentement.",
  "connections.modal.features_label": "Fonctionnalités",
  "connections.modal.open_consent_button": "Ouvrir la page de consentement",
  "connections.modal.consent_hint":
    "Après votre approbation, votre navigateur ouvre une page qui ne se charge pas. Copiez l'adresse complète de cette page et collez-la ci-dessous.",
  "connections.modal.relay_hint":
    "Après avoir accepté, revenez dans Slack : cette fenêtre se met à jour toute seule.",
  "connections.modal.relay_unavailable":
    "Le retour automatique est indisponible pour le moment. Après avoir accepté, copiez l'adresse de la page affichée et collez-la ci-dessous.",
  "connections.modal.link_failed":
    "Impossible de créer le lien de consentement. Fermez cette fenêtre et réessayez.",
  "connections.modal.url_label": "URL de redirection",
  "connections.modal.connecting": "Connexion de votre compte {provider} en cours…",
  "connections.modal.connected": "Votre compte {provider} {account} est connecté.",
  "connections.modal.connected_no_account": "Votre compte {provider} est connecté.",
  "connections.modal.edit_title": "Modifier la connexion",
  "connections.modal.save": "Enregistrer",
  "connections.modal.removal_note":
    ":information_source: Clack cesse d'utiliser {features} dès que ce changement est fait. {provider} conserve cette autorisation jusqu'à ce que vous vous déconnectiez puis reconnectiez, ce que nous recommandons quand vous retirez des autorisations.",
  "connections.modal.no_change":
    "Cochez une fonctionnalité pour l'ajouter ou décochez-en une pour la retirer.",
  "connections.modal.empty_selection":
    "Aucune fonctionnalité n'est cochée. Pour retirer votre compte {provider}, utilisez Déconnecter.",
  "connections.modal.disconnect_button": "Déconnecter",
  "connections.modal.disconnect_confirm_title": "Déconnecter {provider} ?",
  "connections.modal.disconnect_confirm_text":
    "Clack révoquera son accès à votre compte {provider} et cessera d'utiliser toutes les fonctionnalités.",
  "connections.modal.disconnect_confirm_confirm": "Déconnecter",
  "connections.modal.saved":
    "Enregistré. Clack n'utilise plus {features}. {provider} conserve cette autorisation jusqu'à ce que vous vous déconnectiez puis reconnectiez, ce que nous recommandons.",
  "connections.modal.disconnected": "Votre compte {provider} est déconnecté.",
  "connections.errors.not_redirect":
    "Ce n'est pas l'URL de redirection. Collez l'adresse complète.",
  "connections.errors.unknown_state":
    "Ce lien n'est pas reconnu ou a déjà été utilisé. Ouvrez à nouveau la page de consentement.",
  "connections.errors.expired_state":
    "Ce lien de consentement a expiré. Ouvrez à nouveau la page de consentement.",
  "connections.errors.wrong_user": "Ce lien de consentement a été créé pour quelqu'un d'autre.",
  "connections.errors.exchange_failed": "Le fournisseur a refusé la connexion. Réessayez.",
  "connections.errors.account_check_failed": "Ce compte n'est pas autorisé pour cette connexion.",
  "connections.errors.account_changed":
    "Ce compte est différent de celui déjà connecté. Déconnectez-vous d'abord, puis connectez l'autre compte.",
  "connections.errors.no_key": "Les connexions sont désactivées sur ce Clack.",
  "connections.errors.provider_error":
    "La connexion a été annulée ou refusée. Ouvrez la page de consentement pour réessayer.",
  "connections.errors.failed": "La connexion a échoué. Réessayez.",
  "connections.errors.not_active":
    "Cette connexion n'est plus active. Reconnectez-la pour modifier ses fonctionnalités.",

  // ─── État en quarantaine — panneau de l'onglet Accueil ─────────────
  "home.state_quarantine.header": "État en quarantaine",
  "home.state_quarantine.hint":
    "Ces entrées ont échoué à la validation. Elles sont préservées et jamais utilisées. Réessayer revalide ; Supprimer les retire définitivement.",
  "home.state_quarantine.entry": "*{source}* · `{key}` — champ `{field}` : {error}",
  "home.state_quarantine.retry": "Réessayer",
  "home.state_quarantine.delete": "Supprimer",
  "home.state_quarantine.freeze_banner":
    ":rotating_light: *Persistance d'état suspendue* — impossible de charger {stores} ; {count} magasin(s) ne sont plus écrits. Réparez le(s) fichier(s) sur le disque pour reprendre.",

  // ─── Owner escalation DM (submit_response.escalate_to_owner) ────────
  "owner_escalation.header": ":rotating_light: Clack a rencontré un problème et vous a prévenu",
  "owner_escalation.context": "De *{user}* dans {channel}",
  "owner_escalation.session": "Session : `{sessionId}`",

  // ─── Change-workflow queue / failure messages ──────────────────────
  "changes.queue.next_in_line":
    ":hourglass_flowing_sand: En attente d'un worker sur `{repo}` — prochain dans la file.",
  "changes.queue.queued_at":
    ":hourglass_flowing_sand: En file (position {position}) pour un worker sur `{repo}`.",
  "queue.waiting_worker":
    ":hourglass_flowing_sand: En file à la position {position} pour un worker sur `{repo}`. Démarre dès qu'un worker se libère.",
  "queue.waiting_tester":
    ":hourglass_flowing_sand: En file à la position {position} pour le testeur. Démarre quand le test en cours sera terminé.",
  "queue.cancel_button": "Annuler",
  "queue.started": ":arrow_forward: Sorti de la file : il a démarré.",
  "queue.cancelled_by": ":no_entry_sign: Retiré de la file par <@{user}>.",
  "queue.cancelled": ":no_entry_sign: Retiré de la file.",
  "queue.dropped": ":warning: Retiré de la file par un redémarrage. Redemandez-le pour le lancer.",
  "queue.cancel_refused": "Seul le demandeur ou un admin peut annuler ceci.",
  "queue.not_queued": "Cette demande n'est plus en file.",
  "changes.create_workspace_failed": "Échec de création du workspace : {error}",
  "changes.adopt.live_in_channel":
    ":no_entry: Ce changement est activement en cours dans <#{channel}>. Continuez-le depuis cette conversation, ou attendez la fin de l'exécution en cours.",
  "changes.adopt.live":
    ":no_entry: Ce changement est activement en cours dans une autre conversation. Attendez la fin de l'exécution en cours.",
  "changes.adopt.owner_gated":
    ":lock: Ce changement appartient à <@{user}>. Demandez-lui de le continuer, ou demandez à un admin de l'adopter.",
  "changes.adopt.continuing_here":
    ":truck: Le changement de <#{channel}> continue ici — son worker, l'état de la PR et le contexte ont suivi. L'ancien fil pointe maintenant ici.",
  "changes.moved_to_channel":
    ":truck: Ce changement a déménagé vers <#{channel}> — continuez-le là-bas.",
  "changes.stale_claim_quarantined":
    ":biohazard_sign: Le workspace qui détenait cette branche contenait du travail local non vérifié et a été mis en quarantaine. Un admin peut le rejeter ou le restaurer depuis l'onglet Accueil.",

  // ─── Tester ("test this PR" runs) ────────────────────────────────────
  "tester.not_enabled":
    "La fonctionnalité de test n'est pas activée ou est mal configurée (voir `config.tester`).",
  "tester.sidecar_unreachable":
    ":warning: Le sidecar Playwright est injoignable à `{url}` — le test n'a pas démarré. Le conteneur `clack-playwright` est-il en marche ?",
  "tester.gate_failed":
    "Le test s'est terminé sans livrer d'enregistrement ni de rapport d'état, et une tentative de reprise corrective n'a rien livré non plus. Consultez le journal d'exécution pour voir ce que le test faisait au moment de l'arrêt.",
  "tester.services_invalid":
    ":warning: Le fichier `tester_services.json` de ce dépôt est invalide — le test n'a pas démarré. {detail}",
  "tester.services_launcher_missing":
    ":warning: Ce dépôt déclare des services de test, mais `tester.dockerProxyUrl` n'est pas configuré — le test n'a pas démarré.",
  "tester.services_launcher_unreachable":
    ":warning: Le lanceur des services de test est injoignable — le test n'a pas démarré. {detail}",
  "tester.services_image_not_allowlisted":
    ":no_entry: Un service de test déclaré utilise une image hors de `tester.serviceImageAllowlist` — le test n'a pas démarré. {detail}",
  "tester.services_budget_exceeded":
    ":no_entry: Les services de test déclarés dépassent `tester.servicesBudgetMb` — le test n'a pas démarré. {detail}",
  "tester.services_readiness_timeout":
    ":warning: Un service de test a démarré mais n'est jamais devenu prêt — le test n'a pas démarré. {detail}",
  "tester.services_provision_failed":
    ":warning: La mise en place des services de test de ce dépôt a échoué — le test n'a pas démarré. {detail}",
  "tester.services_owner_alert":
    ":test_tube: Les services de test n'ont pas pu être mis en place pour `{repo}` — le test a été abandonné.\n{detail}",
  "tester.data_step_failed":
    ":test_tube: Les données de test n'ont pas pu être préparées pour `{repo}`, donc le test a été abandonné.\n{detail}",
  "tester.baseline_build_failed":
    ":test_tube: La base de test de référence de `{repo}` n'a pas pu être construite : l'étape `{step}` a échoué.\n{detail}\nLes tests isolés exécutent la même étape sur leur propre branche ; ils y échouent aussi, sauf si la branche corrige le problème.",
  "tester.baseline_setup_failed":
    ":test_tube: La base de test de référence de `{repo}` n'a pas pu être construite. Les tests utilisent des données isolées jusqu'à la prochaine reconstruction.\n{detail}",
  "tester.baseline_command_invalid":
    ":test_tube: La commande `{command}` de la base de test de référence de `{repo}` a refusé son invocation (code 2). Vérifiez `baseline` dans `tester_services.json`.",
  "homeTab.workers.testing_count": "{count} en test",
  "homeTab.workers.tester_queued": "{count} en attente — {details}",
  "homeTab.workers.tester_queued_entry": "{repo} `{branch}` (n°{position})",
  "homeTab.workers.tester_slot": "emplacement {slot}",
  "homeTab.code_channels_header": "Canaux de code ouverts",
  "homeTab.code_channels_pr": "PR",
  "homeTab.code_channels_more": "…et {count} autres ouverts",

  // ─── Spinoff (split a slice into a separate sibling PR) ─────────────
  "changes.spinoff.patch_apply_failed":
    "Impossible d'appliquer les modifications détachées depuis `{path}` : {error}. Le correctif y a été conservé pour récupération.",
  "changes.spinoff.sibling_thread_intro":
    ":scissors: Détachement d'un changement distinct : *{description}* (`{branch}`)",
  "changes.spinoff.posted_in_parent":
    ":scissors: *{description}* a été détaché vers un changement distinct → {link}",
  "changes.spinoff.spun_off_from": "Détaché depuis {link}",

  // ─── Failed-change recovery ────────────────────────────────────────
  "changes.recovery.prompt":
    "Vous pouvez reprendre ce changement là où il s'est arrêté, le recommencer à zéro (le travail en cours sera jeté), ou l'abandonner et libérer le workspace.",
  "changes.recovery.continue_button": "♻️ Reprendre",
  "changes.recovery.start_over_button": "🔄 Recommencer (jette le travail)",
  "changes.recovery.discard_button": "🗑️ Abandonner",

  // ─── Code channels ─────────────────────────────────────────────────
  "codeChannels.kickoff":
    "*Travail sur `{branch}`* dans `{repo}`, demandé par {who}.\n{description}\n<{originLink}|Conversation d'origine>\nPosez-moi vos questions ici; les développeurs et les aides de ce canal peuvent demander des modifications et je les transmettrai au worker.",
  "codeChannels.kickoff_no_link":
    "*Travail sur `{branch}`* dans `{repo}`, demandé par {who}.\n{description}\nPosez-moi vos questions ici; les développeurs et les aides de ce canal peuvent demander des modifications et je les transmettrai au worker.",
  "codeChannels.forwarded_request": "{who} a demandé : {request}",
  "codeChannels.run_succeeded": "✅ Terminé. {summary}",
  "codeChannels.run_succeeded_pr": "✅ Terminé. {summary}\nPR : {prUrl}",
  "codeChannels.run_failed": "❌ L'exécution a échoué : {error}",
  "codeChannels.run_cancelled": "⏹️ L'exécution a été arrêtée.",
  "codeChannels.diff_truncated":
    "Le diff est trop gros pour être affiché au complet; il s'arrête après {files} fichiers.",
  "codeChannels.diff_too_large":
    "Le diff est trop gros pour être affiché : son premier fichier dépasse à lui seul la limite de taille de Slack.",
  "codeChannels.archived_merged": "🎉 La PR a été fusionnée. Ce canal est maintenant archivé.",
  "codeChannels.archived_closed":
    "La PR a été fermée sans fusion. Ce canal est maintenant archivé.",
  "codeChannels.archived_discarded":
    "Le changement a été abandonné. Ce canal est maintenant archivé.",
  "codeChannels.archived_done": "Ce travail a été marqué terminé. Ce canal est maintenant archivé.",
  "codeChannels.origin_done":
    "`{branch}` a été marqué terminé. Le travail a eu lieu dans <#{channel}>.",
  "codeChannels.done_started": "{who} a marqué ce travail terminé",
  "codeChannels.confirm_done_prompt":
    "Marquer `{branch}` comme terminé et archiver ce canal? Sa PR, s'il y en a une, reste telle quelle sur GitHub.",
  "codeChannels.confirm_done_button": "Marquer terminé",
  "codeChannels.cmd_done_desc":
    "Marquer le travail terminé et archiver ce canal, sans toucher à la PR (demande une confirmation)",
  "codeChannels.origin_merged":
    "✅ `{branch}` a été fusionnée. Le travail s'est fait dans <#{channel}>.",
  "codeChannels.origin_closed":
    "`{branch}` a été fermée sans fusion. Le travail s'est fait dans <#{channel}>.",
  "codeChannels.origin_discarded":
    "`{branch}` a été abandonnée. Le travail s'est fait dans <#{channel}>.",
  "codeChannels.no_repo_access":
    "Vous n'avez pas accès à ce dépôt, je ne peux donc pas vous aider avec ce changement.",
  "codeChannels.dev_only": "Seuls les développeurs peuvent faire ceci.",
  "codeChannels.confirm_merge_prompt": "Fusionner la PR de `{branch}`?",
  "codeChannels.confirm_close_prompt": "Fermer la PR de `{branch}` sans la fusionner?",
  "codeChannels.confirm_merge_button": "Fusionner",
  "codeChannels.confirm_close_button": "Fermer la PR",
  "codeChannels.action_unknown": "Je ne connais pas cette action.",
  "codeChannels.bar_repo": "Dépôt",
  "codeChannels.bar_branch": "Branche",
  "codeChannels.bar_pr": "Demande de tirage",
  "codeChannels.bar_rebase": "Rebaser",
  "codeChannels.bar_reviews": "Lire les revues",
  "codeChannels.bar_record": "Tester",
  "codeChannels.step_next": "Faire ensuite",
  "codeChannels.step_skip": "Passer",
  "codeChannels.cmd_progress_desc": "Afficher l'état du worker, ses derniers jalons et la PR",
  "codeChannels.cmd_rebase_desc": "Rebaser la branche sur la dernière branche de base",
  "codeChannels.cmd_reviews_desc": "Traiter les commentaires de revue de la PR",
  "codeChannels.cmd_merge_desc": "Fusionner la PR (demande une confirmation)",
  "codeChannels.cmd_close_desc": "Fermer la PR sans la fusionner (demande une confirmation)",
  "codeChannels.cmd_record_desc":
    "Tester le changement dans l'application ; le testeur envoie des clips ou des captures d'écran (précisez au besoin quoi vérifier)",
  "codeChannels.record_started": "{who} a demandé un test : {focus}",
  "codeChannels.test_focus_pr": "ce que {pr} modifie",
  "codeChannels.run_started_command": "{who} a lancé *{command}*",
  "codeChannels.record_queued":
    "<@{user}> a prévu un test après chaque changement poussé. Le prochain commencera quand le travail en cours sera terminé. `/untest` le désactive.",
  "codeChannels.record_already_set": "Un test est déjà prévu à la fin du travail.",
  "codeChannels.record_already_set_focus":
    "Un test est déjà prévu à la fin du travail. Il vérifiera : {focus}",
  "codeChannels.auto_test_started": "Test automatique après le changement de {who} : {focus}",
  "codeChannels.auto_test_off": "<@{user}> a désactivé le test après chaque changement.",
  "codeChannels.auto_test_not_set": "Aucun test n'est prévu dans ce canal.",
  "codeChannels.test_cancel_reason": "le test a été annulé depuis le canal de code",
  "codeChannels.cmd_untest_desc": "Ne plus tester le changement après chaque exécution",
  "codeChannels.bar_queue_test": "Prévoir un test",
  "codeChannels.bar_unqueue_test": "Annuler le test prévu",
  "codeChannels.recording_running": "Un test est en cours. Réessayez quand il sera terminé.",
  "codeChannels.worker_busy":
    "Le worker est occupé par une autre opération. Réessayez quand elle sera terminée.",
  "codeChannels.no_active_change": "Ce canal n'a aucun changement actif auquel envoyer cela.",
  "codeChannels.record_disabled": "Les tests ne sont pas disponibles : le testeur est désactivé.",
  "codeChannels.record_no_pr":
    "Les tests nécessitent une PR. Réessayez quand le worker en aura ouvert une.",
  "codeChannels.merge_no_pr":
    "Ce canal n'a pas de PR à fusionner. Utilisez /done pour le terminer, ou Abandonner sur l'exécution échouée.",
  "codeChannels.close_no_pr":
    "Ce canal n'a pas de PR à fermer. Utilisez /done pour le terminer, ou Abandonner sur l'exécution échouée.",
  "codeChannels.progress_worker_running": "Le worker est en cours d'exécution.",
  "codeChannels.progress_worker_waiting": "Le worker attend de la capacité.",
  "codeChannels.progress_worker_failed": "La dernière exécution du worker a échoué.",
  "codeChannels.progress_worker_idle": "Le worker est inactif.",
  "codeChannels.progress_worker_none": "Aucune session de travail n'est rattachée à ce canal.",
  "codeChannels.progress_recording": "Un test est en cours ({minutes} min) : {focus}",
  "codeChannels.progress_recording_steps": "Étapes récentes :",
  "codeChannels.progress_recording_starting": "Un test démarre.",
  "codeChannels.progress_milestones": "Derniers jalons :",
  "codeChannels.progress_no_milestones": "Aucun jalon pour l'instant.",
  "codeChannels.progress_pr": "PR : {prUrl}",
  "codeChannels.progress_no_pr": "Pas encore de PR.",
  "codeChannels.cmd_helpers_desc":
    "Lister les aides de ce canal, ou en ajouter ou en retirer un (développeurs)",
  "codeChannels.helpers_hint": "[add|remove @utilisateur]",
  "codeChannels.helpers_usage":
    "Utilisez `/helpers` pour lister les aides, ou `/helpers add @quelqu'un` / `/helpers remove @quelqu'un`.",
  "codeChannels.helpers_list": "Aides de ce canal :\n{list}",
  "codeChannels.helpers_list_line": "• <@{user}> (ajouté par <@{by}>)",
  "codeChannels.helpers_none": "Ce canal n'a aucun aide.",
  "codeChannels.helpers_is_dev":
    "<@{user}> est déjà développeur et peut donc faire ceci sans être aide.",
  "codeChannels.helpers_no_read":
    "<@{user}> ne peut pas lire ce dépôt et ne peut donc pas être aide.",
  "codeChannels.helpers_already": "<@{user}> est déjà aide de ce canal.",
  "codeChannels.helpers_not_helper": "<@{user}> n'est pas aide de ce canal.",
  "codeChannels.helpers_added":
    "<@{dev}> a fait de <@{user}> un aide de ce canal : il peut demander des changements, faire un rebase, lire les revues, tester, exécuter les étapes du plan et demander une fusion ou une fermeture.",
  "codeChannels.helpers_removed": "<@{dev}> a retiré <@{user}> des aides de ce canal.",
  "codeChannels.kickoff_open":
    "*Canal pour `{branch}`* dans `{repo}`, ouvert par {who}.\n{description}\n<{originLink}|Conversation d'origine>\nAucun travail n'est en cours pour l'instant. Posez-moi vos questions ici; les développeurs et les aides de ce canal peuvent demander du travail, tester la PR une fois qu'elle existe, ou cliquer sur Lancer le travail.",
  "codeChannels.kickoff_open_no_link":
    "*Canal pour `{branch}`* dans `{repo}`, ouvert par {who}.\n{description}\nAucun travail n'est en cours pour l'instant. Posez-moi vos questions ici; les développeurs et les aides de ce canal peuvent demander du travail, tester la PR une fois qu'elle existe, ou cliquer sur Lancer le travail.",
  "codeChannels.bar_start": "Lancer le travail",
  "codeChannels.cmd_start_desc":
    "Lancer le travail sur la branche (précisez quoi faire; sinon, le plan est utilisé)",
  "codeChannels.cmd_release_desc":
    "Terminer la session de travail et libérer son espace de travail; le canal reste ouvert",
  "codeChannels.start_needs_task":
    "Précisez sur quoi travailler avec `/start <tâche>`, ou ajoutez d'abord un plan à ce canal.",
  "codeChannels.start_has_session":
    "Ce canal a déjà une session de travail. Publiez votre demande ici et je la transmettrai au worker.",
  "codeChannels.start_plan_request": "Lancez le travail décrit dans le plan.",
  "codeChannels.release_done":
    "{who} a terminé la session de travail et libéré son espace de travail. Demandez du travail pour en lancer une nouvelle.",
  "codeChannels.release_no_session": "Ce canal n'a aucune session de travail à terminer.",
  "codeChannels.release_dirty":
    "L'espace de travail contient des modifications non commitées ({files}). Commitez-les et poussez-les, ou abandonnez-les, avant de terminer la session.",
  "codeChannels.release_unpushed":
    "La branche contient des commits qui ne sont pas encore poussés. Poussez-les avant de terminer la session.",
  "codeChannels.release_failed": "Je n'ai pas pu libérer l'espace de travail : {error}",
  "codeChannels.open_failed": "Je n'ai pas pu ouvrir de canal de code pour `{branch}`.",
  "codeChannels.open_disabled":
    "Les canaux de code sont désactivés, je ne peux donc pas en ouvrir un.",
  "codeChannels.open_existing": "`{branch}` a déjà un canal de code : <#{channel}>",

  // ─── Migration-failure admin DM ────────────────────────────────────
  "migrations.admin_dm":
    ":warning: *Migration échouée : {name}* (v{version})\n\n{error}\n\nConsultez les logs pour les détails et redémarrez Clack après avoir résolu le problème.",

  // ─── Handler error toasts ──────────────────────────────────────────
  "errors.session_expired": "Désolé, la session a expiré. Veuillez relancer une nouvelle requête.",
  "errors.resend_sent": "Le message a été renvoyé.",
  "errors.no_active_session": "Aucune session active trouvée pour ce fil.",
  "errors.thread_busy":
    "Ce fil est occupé par les questions d'autres personnes. Republiez une fois la réponse en cours terminée.",
  "errors.change_failed_unexpectedly":
    "La demande de changement a échoué de façon inattendue : {error}",
  "errors.follow_up_failed_unexpectedly":
    "L'action de suivi a échoué de façon inattendue : {error}",
  "errors.change_permission_denied":
    "Vous n'avez pas la permission de démarrer des changements. Rôle dev requis ou supérieur.",
  "errors.change_expired": "Désolé, cette demande de changement a expiré. Veuillez réessayer.",
  "errors.mention_no_question":
    "Bonjour ! Veuillez inclure une question en me mentionnant, ou mentionnez-moi dans un fil pour que je lise la conversation.",
  "errors.config_updated": "Le fichier de configuration `{file}` a été mis à jour.",
  "errors.config_update_failed": "Échec de mise à jour de `{file}` : {error}",
  "errors.config_override_removed":
    "La personnalisation de `{file}` a été retirée ; le fichier utilise maintenant la valeur par défaut.",
  "errors.config_file_deleted": "`{file}` a été supprimé.",
  "errors.config_delete_failed": "Échec de suppression de `{file}` : {error}",
  "errors.auto_execute_failed": "Échec de l'exécution automatique : {error}",
  "errors.auto_post_no_content":
    "Publication automatique impossible : contenu de la réponse introuvable.",
  "errors.auto_post_failed": "Échec de publication : {error}",

  // ─── Compétences créées par l'utilisateur ──────────────────────────
  "userSkills.created": "La compétence `{slug}` a été créée.",
  "userSkills.create_failed": "Échec de création de la compétence `{slug}` : {error}",
  "userSkills.updated": "La compétence `{slug}` a été mise à jour.",
  "userSkills.update_failed": "Échec de mise à jour de la compétence `{slug}` : {error}",
  "userSkills.disabled": "La compétence `{slug}` a été désactivée.",
  "userSkills.disable_failed": "Échec de désactivation de la compétence `{slug}` : {error}",
  "userSkills.restored": "La compétence `{slug}` a été restaurée.",
  "userSkills.restore_failed": "Échec de restauration de la compétence `{slug}` : {error}",
  "userSkills.deleted": "La compétence `{slug}` a été supprimée définitivement.",
  "userSkills.delete_failed": "Échec de suppression de la compétence `{slug}` : {error}",
  "userSkills.permission_denied":
    "Vous n'avez pas la permission de modifier la compétence `{slug}`. Seul le propriétaire ou un administrateur peut la modifier.",
  "userSkills.expired": "Désolé, cette demande de compétence a expiré. Veuillez réessayer.",
  "userSkills.section_header": "Compétences",
  "userSkills.modal_list_title": "Compétences",
  "userSkills.section_subheader":
    "Compétences créées par l'organisation, disponibles à Claude dans chaque session.",
  "userSkills.empty_state":
    "Aucune compétence pour l'instant. Cliquez sur *+ Créer une compétence* pour en ajouter une.",
  "userSkills.create_button": "+ Créer une compétence",
  "userSkills.edit_button": "Modifier",
  "userSkills.disable_button": "Désactiver",
  "userSkills.restore_button": "Restaurer",
  "userSkills.disable_confirm_text": "Désactiver `{slug}` ?",
  "userSkills.delete_button": "Supprimer",
  "userSkills.delete_confirm_title": "Supprimer la compétence ?",
  "userSkills.delete_confirm_text":
    "Supprimer définitivement `{slug}` ? Ses fichiers seront effacés et l'action est irréversible.",
  "userSkills.disabled_badge": "(désactivée)",
  "userSkills.shared_header": "Partagées",
  "userSkills.yours_header": "Vos compétences",
  "userSkills.non_accessible_header": "Non accessibles",
  "userSkills.other_users_header": "Compétences d'autres utilisateurs",
  "userSkills.owner_label": "Propriétaire",
  "userSkills.modal_create_title": "Créer une compétence",
  "userSkills.modal_edit_title": "Modifier la compétence",
  "userSkills.modal_created_by": "Créée par {mention}",
  "userSkills.modal_name_label": "Nom",
  "userSkills.modal_name_placeholder": "minuscules-avec-tirets",
  "userSkills.modal_name_hint":
    "1-64 caractères, minuscules a-z/0-9/tirets. Ne peut commencer/terminer par un tiret ni contenir `--`.",
  "userSkills.modal_description_label": "Quand l'utiliser",
  "userSkills.modal_description_hint":
    "Description du déclencheur (max 1024 caractères). Indique à Claude quand cette compétence est appropriée.",
  "userSkills.modal_body_label": "Contenu",
  "userSkills.modal_body_hint":
    "Le contenu complet du SKILL.md (markdown). Chargé à la demande quand Claude utilise cette compétence.",
  "userSkills.modal_body_too_long":
    ":warning: *Le contenu fait {length} caractères — trop long pour être édité dans ce modal (max {max}).* Demandez plutôt à Clack de le modifier (ex. DM à Clack : _« mets à jour le contenu de la compétence `<slug>` pour… »_). Enregistrer ici ne mettra à jour que la description ; le contenu sera préservé.",
  "userSkills.modal_editable_label": "Partagée",
  "userSkills.modal_editable_option":
    "Autoriser tout le monde à modifier le contenu de cette compétence",
  "userSkills.modal_editable_hint":
    "Une fois activé, tout membre peut modifier la description et le contenu. La désactivation, la restauration et ce réglage restent réservés au propriétaire/admin.",
  "userSkills.label.creating": "Création de la compétence `{slug}`",
  "userSkills.label.updating": "Mise à jour de la compétence `{slug}`",
  "userSkills.label.disabling": "Désactivation de la compétence `{slug}`",
  "userSkills.label.restoring": "Restauration de la compétence `{slug}`",
  "userSkills.label.listing": "Liste des compétences utilisateur",
  "userSkills.label.loading": "Chargement de la compétence `{slug}`",
  "userSkills.body_too_long":
    "Le contenu fait {length} caractères ; la limite est de {cap}. Raccourcissez-le avant d'enregistrer.",
  "userSkills.oversized.dm_title":
    ":warning: {count} compétence(s) utilisateur dépassent la taille maximale du contenu",
  "userSkills.oversized.dm_entry": "• `{slug}` : {length} caractères (limite {cap})",
  "userSkills.oversized.dm_footer":
    "Ces compétences se chargent toujours, mais leur contenu ne peut pas être modifié tant qu'il n'est pas raccourci sous la limite (`userSkills.maxBodyChars`).",

  // ─── Slack Assistant ───────────────────────────────────────────────
  "assistant.greeting": "Bonjour ! Posez-moi n'importe quelle question sur le code.",
  "assistant.thinking_status": "Réflexion…",
  "assistant.prompt_check_recent_title": "Vérifier les messages récents",
  "assistant.prompt_check_recent_message":
    "Vérifie les messages récents du canal et résume ce qui se discute",
  "assistant.prompt_capabilities_title": "Que peux-tu faire...?",
  "assistant.prompt_capabilities_message":
    "Que peux-tu faire ? Regarde les outils dont tu disposes et donne-moi un résumé concis et global des principales choses pour lesquelles tu peux m'aider.",
  "assistant.prompt_debug_title": "Aide-moi à déboguer un problème",
  "assistant.prompt_debug_message":
    "Aide-moi à déboguer un problème. Pose-moi des questions générales pour comprendre ce qui ne va pas avant de creuser.",
  "assistant.prompt_funny_title": "Écris-moi une blague",
  "assistant.prompt_funny_message": "Écris-moi une blague.",
  "assistant.fallback_image_only": "Réponds à partir de l'image (ou des images) jointe(s).",

  // ─── Streaming task card ───────────────────────────────────────────
  "streamer.acknowledged": "Bien reçu, je m'en occupe…",
  "streamer.continuing": "Reprise du flux précédent…",

  // ─── DM-first reaction synthesis ───────────────────────────────────
  "dm.synthesis.accept": "Accepter",
  "dm.synthesis.edit": "Modifier",
  "dm.synthesis.reject": "Rejeter",
  "dm.synthesis.update_original": "Mettre à jour la publication d'origine",
  "dm.synthesis.post_new": "Publier une nouvelle réponse",
  "dm.synthesis.cancel": "Annuler",

  // ─── DM action notices & confirmations ─────────────────────────────
  "dm.session_expired": "Désolé, cette session a expiré. Veuillez réessayer.",
  "dm.stale_button":
    ":warning: Ce bouton provient d'une réponse plus ancienne et ne peut plus être publié. Redemandez à Clack pour obtenir une nouvelle copie.",
  "dm.answer_shared": ":white_check_mark: Réponse partagée.",
  "dm.post_failed": ":warning: Échec de la publication. Le bot n'a peut-être pas accès à ce canal.",
  "dm.answer_posted":
    ":white_check_mark: Réponse publiée dans le canal. Vous pouvez continuer à l'affiner ici au besoin.",
  "dm.edit_expired": "Désolé, cette session a expiré ou n'a aucune réponse à modifier.",
  "dm.edit_modal_title": "Modifier avant de partager",
  "dm.edit_modal_submit": "Partager",
  "dm.edit_modal_answer_label": "Réponse",
  "dm.edited_posted": ":white_check_mark: Réponse modifiée publiée dans le fil d'origine.",
  "dm.discarded": "Compris, abandonné.",
  "dm.original_updated": ":white_check_mark: Publication d'origine mise à jour.",
  "dm.new_reply_posted": ":white_check_mark: Nouvelle réponse publiée dans le fil d'origine.",

  // ─── Change-action & config-update notices ─────────────────────────
  "errors.change_action_permission_denied":
    "Vous n'avez pas la permission d'effectuer des actions de modification. Rôle dev ou supérieur requis.",
  "errors.change_action_expired": "Désolé, cette action a expiré. Veuillez réessayer.",
  "errors.no_active_change_thread": "Aucune modification active dans ce fil.",
  "errors.config_update_permission_denied":
    "Vous n'avez pas la permission de modifier la configuration. Rôle admin ou supérieur requis.",
  "errors.config_update_request_expired":
    "Désolé, cette demande de mise à jour de configuration a expiré. Veuillez réessayer.",
  "errors.list_delete_permission_denied":
    "Vous n'avez pas la permission de supprimer des éléments de liste. Rôle {role} ou supérieur requis.",
  "errors.list_delete_access_denied":
    "Vous n'avez pas accès à cette liste, vous ne pouvez donc pas confirmer cette suppression.",
  "errors.list_delete_request_expired":
    "Désolé, cette demande de suppression a expiré. Veuillez la refaire.",
  "errors.list_delete_unavailable":
    "La modification des listes est désactivée, rien n'a donc été supprimé.",
  "errors.list_items_deleted": "{count} élément(s) supprimé(s) de la liste : {items}",
  "errors.list_delete_failed": "Impossible de supprimer les éléments : {error}",
  "errors.message_read_failed":
    "Désolé, je n'ai pas pu lire le message. Assurez-vous que je suis invité dans ce canal.",

  // ─── Error report (DM) ─────────────────────────────────────────────
  "errors.report_header": "⚠️ Rapport d'erreur",
  "errors.report_body": "Une erreur est survenue lors du traitement de votre demande.",
  "errors.report_fallback":
    "Rapport d'erreur - Une erreur est survenue lors du traitement de votre demande.",
  "errors.report_session_id_label": "ID de session :",
  "errors.report_error_label": "Erreur :",
  "errors.report_analysis_label": "Analyse :",

  // ─── Post-response follow-up nudge ─────────────────────────────────
  "response.ready_followup": "Réponse prête ! Besoin d'autre chose ?",

  // ─── Streaming task-card titles ────────────────────────────────────
  "streamer.analyzing": "Analyse en cours…",
  "streamer.working_on": "Travail sur {branch}",
  "streamer.testing": "Test de {branch}",
  "streamer.plan_title": "Progression",
  "streamer.tool_label_checking": "Vérification de {name}",
  "streamer.tool_label_running": "Exécution de {tool}",
  "streamer.workflow_complete": "{label} terminé : {url}",
  "streamer.workflow_complete_no_url": "{label} terminé.",
  "streamer.workflow_cancelled": "Cette session de travail a été annulée par <@{userId}>",
  "streamer.workflow_cancelled_with_reason":
    "Cette session de travail a été annulée par <@{userId}> : {reason}",
  "streamer.workflow_failed": "{label} a échoué : {error}",

  // ─── Scheduled reminder attribution ────────────────────────────────
  "reminder.attribution_prefix": "🔔 Rappel de {user} :",

  // ─── Graceful shutdown ────────────────────────────────────────────
  "shutdown.restarting_notice":
    "🔄 Clack redémarre pour une petite mise à jour — réessayez dans un instant.",
  "shutdown.run_interrupted":
    "🔄 Cette exécution a été interrompue par un redémarrage de Clack. Redemandez-la pour la relancer.",
  "shutdown.run_interrupted_boot":
    "🔄 L'exécution de ce fil a été interrompue par un redémarrage de Clack. Redemandez-la pour la relancer.",
  "stop.nothing_running": "Rien n'était en cours ici à arrêter.",
};
