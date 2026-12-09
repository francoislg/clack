export const en = {
  // ─── Self-test (used by t.test.ts and parity.test.ts) ──────────────
  "_selftest.plain": "Localization helper is wired up.",
  "_selftest.one_var": "Hello, {name}!",
  "_selftest.two_vars": "Repo {repo} on branch {branch}.",
  "_selftest.numeric": "Count: {count}",
  "_selftest.missing_in_fr": "This key intentionally has no FR translation.",

  // ─── Common labels reused across the UI ────────────────────────────
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.back": "Back",
  "common.edit": "Edit",
  "common.delete": "Delete",
  "common.create": "Create",
  "common.submit": "Submit",
  "common.remove": "Remove",
  "common.none": "_None_",
  "common.none_paren": "_(none)_",

  // ─── Home Tab: migration banner ────────────────────────────────────
  "home.migration.title": ":warning: *Migration Error*",
  "home.migration.entry": "• *{name}* (v{version}): {error}",
  "home.migration.admin_hint":
    "_Check the logs for details and restart Clack after resolving the issue._",

  // ─── Home Tab: role badge ──────────────────────────────────────────
  "home.role.system": "System",
  "home.role.owner": "Owner",
  "home.role.admin": "Admin",
  "home.role.dev": "Dev",
  "home.role.member": "Member",
  "home.role.badge": "{emoji} *Your Role:* {label}",

  // ─── Home Tab: claim ownership ─────────────────────────────────────
  "home.ownership.disabled_owner":
    ":warning: The current owner is inactive. As an admin, you can claim ownership.",
  "home.ownership.no_owner":
    ":wave: *Welcome!* This bot has no owner yet. Claim ownership to manage it.",
  "home.ownership.claim_button": "Claim Ownership",

  // ─── Home Tab: role management ─────────────────────────────────────
  "home.roles.header": "Role Management",
  "home.roles.owner_line": ":crown: *Owner:* {mention}",
  "home.roles.transfer_button": "Transfer",
  "home.roles.admins_line": ":shield: *Admins:* {list}",
  "home.roles.devs_line": ":computer: *Devs:* {list}",
  "home.roles.add_admin": "+ Add Admin",
  "home.roles.remove_admin": "- Remove Admin",
  "home.roles.add_dev": "+ Add Dev",
  "home.roles.remove_dev": "- Remove Dev",
  "home.roles.modal_title": "Role Management",
  "home.roles.add_admin_modal_title": "Add Admin",
  "home.roles.add_admin_select_prompt": "Select user to add admin",
  "home.roles.add_admin_no_permission": "You don't have permission to add admins",
  "home.roles.remove_admin_modal_title": "Remove Admin",
  "home.roles.remove_admin_no_permission": "You don't have permission to remove admins",
  "home.roles.add_dev_modal_title": "Add Dev",
  "home.roles.add_dev_select_prompt": "Select user to add dev",
  "home.roles.add_dev_no_permission": "You don't have permission to add devs",
  "home.roles.remove_dev_modal_title": "Remove Dev",
  "home.roles.remove_dev_no_permission": "You don't have permission to remove devs",
  "home.roles.transfer_modal_title": "Transfer Ownership",
  "home.roles.transfer_select_prompt": "Select new owner",
  "home.roles.error_role_not_assignable": "That role can't be assigned.",
  "home.roles.error_owner_role_locked":
    "Can't change the owner's role. Use transfer ownership instead.",
  "home.roles.error_owner_still_active": "The current owner is still active.",
  "home.roles.error_not_admin": "Only admins can claim ownership from a disabled owner.",
  "home.roles.error_not_owner": "Only the owner can transfer ownership.",
  "home.roles.error_target_disabled": "Can't transfer ownership to a disabled user.",

  // ─── Home Tab: configuration section ───────────────────────────────
  "home.config.header": "Configuration",
  "home.truncated_notice": "_Some sections are hidden to fit Slack's 100-block display limit._",
  "home.config.edit_role_button": "{prefix}Edit {label}",
  "home.config.edit_pre_analysis_button": "{prefix}Edit Pre-Analysis Context",
  "home.config.edit_repo_button": ":file_folder: Edit {repo} Config",
  "home.config.personal_preferences_button": ":gear: Personal Preferences",
  "home.config.see_roles_button": ":busts_in_silhouette: Roles",
  "home.config.see_auto_responses_button": ":speech_balloon: Auto-Responses",
  "home.config.see_schedules_button": ":calendar: Schedules",
  "home.config.see_skills_button": ":jigsaw: Skills",
  "home.config.see_investigations_button": ":mag: Investigations",
  "home.config.see_plugins_button": ":electric_plug: Plugins",
  "home.config.see_mcp_button": ":satellite_antenna: MCP Servers",
  "home.config.see_status_button": ":information_source: Status",
  "home.config.group_instructions": "Instructions",
  "home.config.group_repositories": "Repositories",
  "home.config.group_features": "Clack Features",
  "home.config.group_personal": "Personal",
  "home.config.mcp_modal_title": "MCP Servers",
  "home.config.plugins_modal_title": "Plugins",
  "home.config.mcp_empty": "_No MCP servers configured._",
  "home.config.plugins_empty": "_No plugins loaded._",
  "home.config.chat_hint":
    "_Chat with me to edit core config files (config.json, mcp.json, .env, tool mappings) or restart the app._",
  "home.config.role_suffix": "Config",
  "home.config.too_large": "_Too large for modal editor_",
  "home.config.chat_to_edit": "Chat to Edit",
  "home.config.create_new_file": "+ Create New File",
  "home.config.instructions_title": "{dir}/ Instructions",
  "home.config.default_only": "_Default — no custom override_",
  "home.config.content_label": "Content",
  "home.config.reset_to_default": "Reset to Default",
  "home.config.delete_file": "Delete File",
  "home.config.create_override": "Create Override",
  "home.config.create_new_file_title": "Create New File",
  "home.config.filename_label": "Filename",
  "home.config.filename_placeholder": "my-instructions",
  "home.config.filename_hint": ".md extension is added automatically",
  "home.config.content_placeholder": "Enter instruction content...",
  "home.config.source_customized": "Customized",
  "home.config.source_custom": "Custom",
  "home.config.error_no_edit_permission": "You don't have permission to edit configuration",
  "home.config.error_save_failed": "Failed to save file",
  "home.config.error_no_create_permission": "You don't have permission to create files",
  "home.config.error_file_exists": 'File "{filename}" already exists in {dir}/',
  "home.config.error_create_failed": "Failed to create file",
  "home.config.deleted_title": "Deleted",
  "home.config.file_deleted_text": "`{filename}` has been deleted.",
  "home.config.chat_edit_intro":
    "Here's the current content of `{filepath}`. Reply with your changes or instructions for how to update this file.",
  "home.config.chat_edit_sent": "Sent `{filepath}` to your DMs. Check your messages.",

  // ─── Home Tab: status section ──────────────────────────────────────
  "home.status.header": "Status",
  "home.status.repositories_block": ":file_folder: *Repositories:*\n{list}",
  "home.status.repo_access_writable": "_read: {read} · write: {write}_",
  "home.status.repo_access_readonly": "_read: {read} · read-only_",
  "home.status.access_all": "all",
  "home.status.access_plus": "{role}+",
  "home.status.mcp_servers_block":
    ":electric_plug: *MCP Servers:*\n• *Always loaded:* {always}\n• *On demand:* {onDemand}",
  "home.status.skill_plugins_block": ":jigsaw: *Skill Plugins:*\n{sections}",
  "home.status.skill_eager_section": "_Eager (always loaded):_\n{list}",
  "home.status.skill_lazy_section": "_Lazy (on-demand via load_skill):_\n{list}",
  "home.status.skill_plugin_entry": "• *{name}*{suffix}",
  "home.status.skill_count_suffix": " ({count} skills)",
  "home.status.clack_plugins_block": ":package: *Plugins:*\n{list}",
  "home.status.clack_plugins_header": ":package: *Plugins:*",
  "home.status.clack_plugin_entry": "• *{name}* ({count} tools)",
  "home.status.clack_plugin_error": "{reasons}",
  "home.status.trigger_methods": ":zap: *Trigger Methods:* {methods}",
  "home.status.trigger_reaction": ":{emoji}: Reaction",
  "home.status.trigger_dm": ":speech_balloon: Direct Messages",
  "home.status.trigger_mention": ":mega: @Mentions",

  // ─── Home Tab: usage limits section (admin only) ───────────────────
  "home.usage.header": "Claude Usage Limits",
  "home.usage.intro": "_Snapshot from the last Claude run — refreshes each time the bot runs._",
  "home.usage.empty":
    "_No usage data yet. This appears after the next Claude run (subscription auth only)._",
  "home.usage.window_five_hour": "Hourly",
  "home.usage.window_seven_day": "Weekly",
  "home.usage.window_seven_day_opus": "Weekly (Opus)",
  "home.usage.window_seven_day_sonnet": "Weekly (Sonnet)",
  "home.usage.window_overage": "Overage",
  "home.usage.window_unknown": "{type}",
  "home.usage.percent": "{percent}% used",
  "home.usage.percent_unavailable": "usage n/a",
  "home.usage.resets": "resets {resetTime}",
  "home.usage.as_of": "as of {observedTime}",
  "home.usage.stale": "may be outdated",

  // ─── Home Tab: workers section ─────────────────────────────────────
  "home.workers.header": "Workers",
  "home.workers.no_active_changes": "_No active change requests._",
  "home.workers.no_workers_yet":
    "_No workers provisioned yet — first change request will create one._",
  "home.workers.no_workers_for_repo":
    "_No workers yet for this repo — will provision on first acquire._",
  "home.workers.status_line": "• Status: {label}",
  "home.workers.branch_line": "• Branch: `{branch}`",
  "home.workers.repo_line": "• Repo: {repo}",
  "home.workers.by_line": "• By: {by}",
  "home.workers.auto_respond_label": "Auto-Respond",
  "home.workers.thread_line": "• Thread: <{url}|View thread>",
  "home.workers.pr_line": "\n• PR: <{url}|View PR>",
  "home.workers.count_idle": "🟢 {count} idle",
  "home.workers.count_busy": "🛠️ {count} busy",
  "home.workers.count_initializing": "⏳ {count} initializing",
  "home.workers.count_quarantined": "⚠️ {count} quarantined",
  "home.workers.count_failed": "❌ {count} failed",
  "home.workers.count_queued": "📑 {count} queued",
  "home.workers.count_active": "🔨 {count} active",
  "home.workers.more_lines": "…and {count} more",
  "home.workers.view_all": "View all",
  "home.workers.modal_title": "Workers: {repo}",
  "home.workers.not_shown": "…and {count} more not shown",
  "home.workers.detached": "(detached)",
  "home.workers.session_suffix": " · session `{id}`",
  "home.workers.setup_incomplete_suffix": " · setup not complete",
  "home.workers.worker_line":
    "{emoji} `{id}` · {status} · branch `{branch}`{claimed}{setup} · last used {when}",
  "home.workers.discard_restore": "Discard & restore",
  "home.workers.discard_title": "Discard local changes?",
  "home.workers.discard_text":
    "This runs `git reset --hard HEAD` and `git clean -fd` on `{id}`. Uncommitted changes will be lost.",
  "home.workers.discard_confirm": "Discard",
  "home.workers.queued_entry":
    ":bookmark_tabs: queued: branch `{branch}` · session `{session}` · since {when}",

  // ─── Home Tab: help section ────────────────────────────────────────
  "home.help.header": "Help",
  "home.help.how_to_use": "*How to use this bot:*",
  "home.help.reaction": "• *Reaction:* React to any message with :{emoji}: to ask about it",
  "home.help.dm": "• *Direct Message:* Send me a DM with your question",
  "home.help.mention": "• *Mention:* @mention me in any channel with your question",
  "home.help.stop":
    "• *Stop:* React with :{emoji}: (or type it inline in a short message) to cancel current work and silence me in a thread",
  "home.help.context": "_I analyze your codebase and answer questions in plain language._",

  // ─── Home Tab: settings modal ──────────────────────────────────────
  "home.settings.title": "Settings",
  "home.settings.delivery_label":
    "*Reaction delivery*\nHow would you like to receive answers when you react with the trigger emoji?",
  "home.settings.delivery_dm_label": "Direct Message",
  "home.settings.delivery_dm_description": "Get a private DM thread to refine before sharing.",
  "home.settings.delivery_thread_label": "Thread",
  "home.settings.delivery_thread_description": "Answer posted directly in the channel thread.",
  "home.settings.notify_label":
    "*Response notification*\nIf the response takes longer than 60 seconds, post a follow-up message so you get a Slack notification?",
  "home.settings.notify_on_label": "On",
  "home.settings.notify_on_description":
    "If the response takes longer than 60 seconds, post a follow-up so you get a Slack notification.",
  "home.settings.notify_off_label": "Off",
  "home.settings.notify_off_description": "No extra message — just the streamed answer.",
  "home.settings.investigation_tag_label": "🔎 Investigation tagging",
  "home.settings.investigation_tag_on_label": "Tag me",
  "home.settings.investigation_tag_on_description":
    "Mention (ping) me in the investigation's opening message.",
  "home.settings.investigation_tag_off_label": "Don't tag me",
  "home.settings.investigation_tag_off_description": "Show my name as plain text, without a ping.",
  "home.settings.investigation_breadcrumb_label": "🔎 Investigation breadcrumb",
  "home.settings.investigation_breadcrumb_explicit_label": "Post a breadcrumb",
  "home.settings.investigation_breadcrumb_explicit_description":
    "Leave a note in the original thread linking the investigation.",
  "home.settings.investigation_breadcrumb_silent_label": "Stay silent",
  "home.settings.investigation_breadcrumb_silent_description":
    "Start the investigation without posting in the original thread.",

  // ─── Home Tab: user select / remove modals ─────────────────────────
  "home.user_select.label": "Select User",
  "home.user_select.error_none": "Please select a user",
  "home.user_remove.prompt": "Select a user to remove:",
  "home.user_remove.placeholder": "Select user to remove",
  "home.user_remove.label": "User",

  // ─── Home Tab: investigations ─────────────────────────────────────
  "investigations.parent": "🔎 {requester} requested an investigation of: {link}",
  "investigations.breadcrumb_channel": "🔎 Investigating this in {link}.",
  "investigations.breadcrumb_dm": "🔎 Continuing this conversation in a DM.",
  "investigations.reactor_duplicate": "This thread is already being investigated: {link}",
  "investigations.reactor_resolve_failed":
    "Could not resolve the message thread. Please try again.",
  "investigations.reactor_cycle":
    "You can't investigate a thread that is already in the investigations channel.",
  "investigations.reactor_not_in_channel":
    "I can't investigate this thread because I'm not a member of this channel. Invite me to the channel, then try again.",
  "investigations.reactor_unconfigured":
    "Investigate mode isn't set up yet — an admin needs to pick an investigations channel from the Home Tab. The owner has been notified.",
  "investigations.owner_unconfigured":
    "{user} tried to start an investigation, but no investigations channel is configured. Pick one in the Home Tab → Investigations.",
  "investigations.home_section_title": "🔎 Investigations",
  "investigations.home_channel_label": "Investigations channel",
  "investigations.home_channel_placeholder": "Select a channel",
  "investigations.home_unconfigured_warning":
    "⚠️ No investigations channel selected. Investigate reactions will notify the owner until you pick one.",
  "investigations.home_open_none": "No open investigations.",
  "investigations.home_open_item": "{link} · following {count} thread(s) · started by {user}",
  "investigations.home_close_button": "Close",

  // ─── Home Tab: auto-respond ────────────────────────────────────────
  "home.auto_respond.header": "Auto-Respond",
  "home.auto_respond.modal_title": "Auto-Respond Rules",
  "home.auto_respond.conversations_header": "*Conversations being followed*",
  "home.auto_respond.conversation_level": "attention: {level}",
  "home.auto_respond.attention_label": "Thread follow-up (optional)",
  "home.auto_respond.attention_hint":
    "How Clack treats replies in the threads this rule starts. A higher level does not make Clack answer the rule's first message more reliably.",
  "home.auto_respond.attention_option_default": "Default (medium)",
  "home.auto_respond.attention_option_always":
    "Always: reply to every thread message, with no relevance check",
  "home.auto_respond.attention_option_high":
    "High: reply to nearly everything except side-talk between others",
  "home.auto_respond.attention_option_medium": "Medium: reply when a message is plausibly relevant",
  "home.auto_respond.attention_option_low": "Low: reply only when addressed; may stop following",
  "home.auto_respond.attention_short_always": "always (unfiltered)",
  "home.auto_respond.attention_short_high": "high",
  "home.auto_respond.attention_short_medium": "medium",
  "home.auto_respond.attention_short_low": "low",
  "home.auto_respond.attention_suffix": " · Attention: {level}",
  "home.auto_respond.conversation_expires": "expires in {time}",
  "home.auto_respond.conversation_dormant": "dormant — will re-engage if the conversation resumes",
  "home.auto_respond.conversation_sessions": "{count} linked session(s)",
  "home.auto_respond.stop_following": "Stop following",
  "home.auto_respond.empty": "_No auto-respond rules configured._",
  "home.auto_respond.paused_suffix": " _(paused)_",
  "home.auto_respond.pre_analysis_suffix": " · Pre-analysis",
  "home.auto_respond.keywords_suffix": " · Keywords: {list}",
  "home.auto_respond.add_rule": "+ Add Rule",
  "home.auto_respond.modal_title_edit": "Edit Rule",
  "home.auto_respond.modal_title_add": "Add Rule",
  "home.auto_respond.channels_label": "Channels",
  "home.auto_respond.channels_placeholder": "Select channels to watch",
  "home.auto_respond.users_label": "Filter by users/bots (optional)",
  "home.auto_respond.users_placeholder": "Leave empty to match all messages",
  "home.auto_respond.keywords_label": "Keywords (optional)",
  "home.auto_respond.keywords_placeholder": "e.g., CRITICAL, timeout, OOM — comma-separated",
  "home.auto_respond.extra_context_label": "Extra context (optional)",
  "home.auto_respond.extra_context_placeholder":
    "e.g., This is a Sentry error alert. Focus on the stack trace and find the relevant code path.",
  "home.auto_respond.pre_analysis_label": "Pre-analysis context (optional)",
  "home.auto_respond.pre_analysis_placeholder":
    "e.g., Only respond if this is an actionable error — leave empty to skip pre-analysis",
  "home.auto_respond.pre_analysis_hint":
    "When set, a fast AI check determines if the message is worth responding to before launching a full response.",
  "home.auto_respond.context_hint":
    "The bot must be a member of selected channels to receive messages.",
  "home.auto_respond.disable_rule": "Disable Rule",
  "home.auto_respond.enable_rule": "Enable Rule",
  "home.auto_respond.delete_rule": "Delete Rule",
  "home.auto_respond.delete_confirm_title": "Delete rule?",
  "home.auto_respond.delete_confirm_text": "This will permanently remove this auto-respond rule.",
  "home.auto_respond.error_no_permission": "You don't have permission to manage auto-respond rules",
  "home.auto_respond.error_no_channels": "Select at least one channel",
  "home.auto_respond.error_unknown_attention": "Unknown attention level",
  "home.auto_respond.error_rule_gone": "Rule no longer exists (it may have been deleted)",
  "home.auto_respond.error_save_failed": "Couldn't save the rule. Try again.",
  "home.auto_respond.deleted_title": "Deleted",
  "home.auto_respond.deleted_text": "Rule deleted.",

  // ─── Home Tab: scheduled messages ──────────────────────────────────
  "home.scheduled.header": "Scheduled Messages",
  "home.scheduled.modal_title": "Scheduled Messages",
  "home.scheduled.modal_empty": "_No scheduled messages yet._",
  "home.scheduled.plugin_header": "Plugin Scheduled Messages",
  "home.scheduled.plugin_hint":
    "Read-only — these are reconciled from plugin config. Edit `data/config.json` to change schedule/prompt; pause/resume from here.",
  "home.scheduled.paused_suffix": " _(paused)_",
  "home.scheduled.skipped_suffix": " _(last run skipped)_",
  "home.scheduled.ran_without_responses_suffix": " _(ran without responses)_",
  "home.scheduled.one_time_suffix": " · _one-time_",
  "home.scheduled.plugin_suffix": " · _plugin: {plugin}_",
  "home.scheduled.jitter_suffix": " · jitter: {minutes}m",
  "home.scheduled.pause": "Pause",
  "home.scheduled.resume": "Resume",
  "home.scheduled.modal_title_edit": "Edit Schedule",
  "home.scheduled.modal_title_add": "Add Schedule",
  "home.scheduled.name_label": "Name",
  "home.scheduled.name_placeholder": "e.g. Morning PR roundup",
  "home.scheduled.name_hint": "Short label shown in the Home Tab and tool task cards (1-80 chars).",
  "home.scheduled.channel_label": "Channel",
  "home.scheduled.channel_placeholder": "Select a channel",
  "home.scheduled.cron_label": "Cron Expression",
  "home.scheduled.cron_placeholder": "e.g. 0 9 * * * (daily at 9am)",
  "home.scheduled.cron_hint": "5-field cron: minute hour day-of-month month day-of-week",
  "home.scheduled.jitter_label": "Jitter (minutes, optional)",
  "home.scheduled.jitter_placeholder": "e.g. 5",
  "home.scheduled.jitter_hint":
    "Spreads each fire by a random offset of up to this many minutes past the scheduled time, so a recurring post doesn't always land exactly on the clock tick. 0 or empty = fire precisely on schedule. Max 30.",
  "home.scheduled.jitter_modal_label": "Jitter",
  "home.scheduled.replay_window_label": "Replay window (minutes, optional)",
  "home.scheduled.replay_window_placeholder": "e.g. 90",
  "home.scheduled.replay_window_hint":
    "When a run is missed (e.g. while the bot was offline), it still runs on restart if the restart comes within this many minutes of the missed time. Empty or 0 = never replay a missed run.",
  "home.scheduled.replay_window_modal_label": "Replay window",
  "home.scheduled.missed_suffix": " _(missed: {time})_",
  "home.scheduled.prompt_label": "Prompt (dynamic content)",
  "home.scheduled.prompt_placeholder":
    "What should Claude do? e.g. Summarize merged PRs from today",
  "home.scheduled.skip_label": "Skip conditions (optional)",
  "home.scheduled.skip_placeholder": "e.g. Skip if no PRs were merged in the last 24 hours",
  "home.scheduled.skip_hint":
    "When set, Claude evaluates these before each run and may skip posting. Leave empty to always post.",
  "home.scheduled.context_hint":
    "Claude will generate content each time this runs. The bot must be a member of the selected channel.",
  "home.scheduled.send_now": "Send Now",
  "home.scheduled.send_confirm_title": "Send now?",
  "home.scheduled.send_confirm_text":
    "This will execute the scheduled message immediately. The regular schedule is not affected.",
  "home.scheduled.disable": "Disable",
  "home.scheduled.enable": "Enable",
  "home.scheduled.delete_confirm_title": "Delete scheduled message?",
  "home.scheduled.delete_confirm_text": "This will permanently remove this scheduled message.",
  "home.scheduled.plugin_modal_title": "Plugin Schedule",
  "home.scheduled.plugin_modal_intro":
    "Read-only — this scheduled message is reconciled from plugin config. To change the schedule or prompt, edit `data/config.json`.",
  "home.scheduled.plugin_pause_explanation":
    "Pausing stops this schedule from firing until you resume it. The plugin config is unchanged — the next reconcile will not bring it back.",
  "home.scheduled.sending_title": "Sending...",
  "home.scheduled.sending_text":
    "Running scheduled message in <#{channel}>. This may take a moment.",
  "home.scheduled.deleted_title": "Deleted",
  "home.scheduled.deleted_text": "Scheduled message deleted.",
  "home.scheduled.error_name_required": "Provide a short descriptive name",
  "home.scheduled.error_channel_required": "Select a channel",
  "home.scheduled.error_cron_required": "Provide a cron expression",
  "home.scheduled.error_prompt_required": "Provide a prompt",
  "home.scheduled.error_cron_invalid": "Invalid cron expression",
  "home.scheduled.error_jitter_range": "Enter a whole number of minutes between 0 and {max}",
  "home.scheduled.error_replay_window_range": "Enter a whole number of minutes between 0 and {max}",
  "home.scheduled.shared_header": "Shared",
  "home.scheduled.yours_header": "Yours",
  "home.scheduled.non_accessible_header": "Non-Accessible",
  "home.scheduled.other_users_header": "Other users' schedules",
  "home.scheduled.modal_share_option": "Share with everyone",
  "home.scheduled.modal_share_label": "Sharing",
  "home.scheduled.modal_share_hint":
    "Anyone can edit, disable, and run a shared schedule. Deleting it — and changing this setting — stays with you and admins.",
  "home.scheduled.modal_creator_only_option": "Only I can run it",
  "home.scheduled.modal_creator_only_label": "Run now",
  "home.scheduled.modal_creator_only_hint":
    "Nobody else, admins included, can run this schedule on demand. Scheduled runs and edits are unaffected.",
  "home.scheduled.refused_run_creator_only": "Only <@{owner}> can run this schedule.",
  "home.scheduled.unnamed": "(unnamed)",
  "home.scheduled.refused_view": "You can't open this schedule.",
  "home.scheduled.refused_edit": "You can't change this schedule.",
  "home.scheduled.refused_run": "You can't run this schedule.",
  "home.scheduled.refused_remove":
    "Only <@{owner}> or an admin can remove this schedule. You can disable it instead.",
  "home.scheduled.error_channel_denied":
    "You can't see this channel, so you can't change what this schedule does.",
  "home.scheduled.run_channel_denied":
    "You can't see <#{channel}>, so you can't run this schedule.",
  "home.scheduled.now_owned_text": "You now own this schedule: its runs act as you.",

  // ─── Action buttons (default labels for submit_response actions) ───
  "blocks.action_label_choice": "Select",
  "blocks.action_label_followup": "Continue",
  "blocks.action_label_post_to": "Post to thread",
  "blocks.action_label_change": "Start Change",
  "blocks.action_label_change_and_test": "Start Change and test",
  "blocks.action_label_config_update": "Apply Update",
  "blocks.action_label_config_revert": "Remove Override",
  "blocks.action_label_config_delete": "Delete File",
  "blocks.action_label_list_items_delete": "Delete Items",
  "blocks.action_label_update": "Update",
  "blocks.data_table_default_caption": "Table",

  // ─── Error blocks ──────────────────────────────────────────────────
  "blocks.crash_error": ":warning: Claude seems to have crashed, maybe try again?",
  "blocks.try_again_button": "🔄 Try Again",
  "blocks.usage_limit_error":
    "😴 Claude is out of usage for now — I'll be back around {resetTime}.",
  "blocks.usage_limit_error_no_reset":
    "😴 Claude is out of usage for now — please try again later.",

  // ─── Worker quarantine DM ──────────────────────────────────────────
  "changes.quarantine.trigger_release": "PR completion",
  "changes.quarantine.trigger_branch_switch": "branch switch",
  "changes.quarantine.trigger_idle_release": "idle-release sweep",
  "changes.quarantine.title": ":warning: Worker `{workerId}` quarantined",
  "changes.quarantine.repo": "*Repo:* {repo}",
  "changes.quarantine.branch": "*Branch:* {branch}",
  "changes.quarantine.trigger": "*Trigger:* {trigger}",
  "changes.quarantine.dirty_header": "*Dirty tracked files ({count}):*",
  "changes.quarantine.more_files": "\n…and {n} more",
  "changes.quarantine.footer":
    'The worker is excluded from acquire until cleared. Discard the changes via the Home Tab "Discard & restore" button (or remove `.clack-quarantine.json` from `{path}` manually) once you\'ve decided what to do.',
  "changes.quarantine.branch_detached": "(detached)",

  // ─── State quarantine / freeze owner DM ────────────────────────────
  "state.quarantine.dm_title": ":warning: {count} quarantined in {source}",
  "state.quarantine.dm_entry": "• `{key}` — field `{field}`: {error}",
  "state.quarantine.dm_footer":
    "These entries were preserved (never deleted) and will NOT be used. Review them in the Home Tab under *Quarantined state*.",
  "state.quarantine.freeze_title":
    ":rotating_light: {source} paused — its state file could not be loaded",
  "state.quarantine.freeze_snapshot": "A snapshot of the file was saved to `{path}`.",
  "state.quarantine.freeze_no_snapshot":
    "The file could not be snapshotted, but it has been left untouched on disk.",
  "state.quarantine.freeze_footer":
    "This store is paused until the file is repaired. The original file has NOT been overwritten.",

  // ─── Unlistable tool server owner DM ───────────────────────────────
  "tools.unlistable.dm_title":
    ":rotating_light: {count} tool server(s) cannot list their tools — Claude sees none of them",
  "tools.unlistable.dm_entry": "• `{server}`: {error}",
  "sandbox.credential_guard.dm_title":
    ":rotating_light: The credential guard did not block a test read of the credentials `.env` file",
  "sandbox.credential_guard.dm_entry": "• Cause: {reason}",
  "sandbox.credential_guard.dm_footer":
    "Claude's file tools may be able to read credentials — check the logs and fix it before relying on the bot.",
  "sandbox.mcp_unlistable.dm_title":
    ":warning: {count} MCP server(s) cannot list their tools under the agent environment allowlist",
  "sandbox.mcp_unlistable.dm_entry": "• `{server}`: {error}",
  "sandbox.mcp_unlistable.dm_footer":
    "Stdio MCP servers get only the allowlisted environment plus their own `env` from mcp.json. Add any variable a server needs to its `env` entry.",
  "tools.unlistable.dm_footer":
    "Listing failed on each server, which hides every tool on it from Claude. The cause is in code — it needs a fix and a deploy.",
  "tools.dropped.dm_title":
    ":rotating_light: {count} tool(s) left out of their server's tool list — Claude can't see them",
  "tools.dropped.dm_entry": "• `{tool}`: {detail}",
  "tools.dropped.dm_footer":
    "Each tool's input schema can't be converted to JSON Schema (for example a `z.bigint`, `z.date`, `z.map` or `z.custom` field). The server's other tools still load. The cause is in code — it needs a fix and a deploy.",
  "tools.inline_budget.dm_title":
    ":warning: {count} context budget(s) exceeded — every session loads this before its first message",
  "tools.inline_budget.dm_entry":
    "• {subject}: {measured} KB, budget {budget} KB. Largest: {largest}",
  "tools.inline_budget.subject_inline_total": "Inline tool schemas (total)",
  "tools.inline_budget.subject_inline_tool": "One inline tool",
  "tools.inline_budget.subject_baseline_total": "Baseline instructions (total)",
  "tools.inline_budget.dm_footer":
    "Move large tools into an on-demand tool group (`registerToolGroup`) and long text into a plugin or group instruction, so sessions load them only when needed.",

  // ─── Missing bot token scope owner DM ──────────────────────────────
  "scopes.missing.dm_title":
    ":rotating_light: The bot token is missing {count} scope(s) the current config requires",
  "scopes.missing.dm_entry": "• `{scope}`",
  "scopes.missing.dm_footer":
    "The features that need these scopes fail until the token gains them. Regenerate the manifest with `npm run manifest`, re-upload it to the Slack app, then reinstall the app to the workspace.",

  // ─── Refused MCP server owner DM ───────────────────────────────────
  "mcp.refused.dm_title":
    ":rotating_light: {count} MCP server(s) in `mcp.json` were refused because they reach a protected directory",
  "mcp.refused.dm_entry": "• `{server}`: {reason}",
  "mcp.refused.dm_footer":
    "A refused server is left out of the registry and cannot be attached. Point its command, args and env at paths outside the credentials, Claude config and repositories directories, then save `mcp.json` again.",
  "tool_mapping.unmapped.dm_title":
    ":label: {count} connection-bound MCP server(s) have no task-card labels",
  "tool_mapping.unmapped.dm_entry": "• `{server}` (connection `{connection}`)",
  "tool_mapping.unmapped.dm_footer":
    "Their tool calls show a generic label on task cards. The plugin that owns the connection can register labels with `registerConnectionToolMappings`, or add `data/configuration/tool_mapping/<server>.json`.",
  "plugins.refused.dm_title":
    ":rotating_light: {count} local plugin(s) were refused because their source breaks the plugin rules",
  "plugins.refused.dm_entry": "• `{plugin}`: `{file}` line {line} ({rule})",
  "plugins.refused.dm_footer":
    "A refused plugin is not loaded. Fix the flagged code (or remove the plugin from `plugins` in `config.json`), then restart.",
  "plugins.duplicate.dm_title":
    ":rotating_light: {count} plugin(s) were refused because another plugin already uses their name",
  "plugins.duplicate.dm_entry": "• `{plugin}`: already loaded from {existing}, refused {refused}",
  "plugins.duplicate.dm_footer":
    "A refused plugin is not loaded. Rename one of the plugins (or remove one from `plugins` in `config.json`), then restart.",
  "plugins.bad_name.dm_title":
    ":rotating_light: {count} local plugin(s) were refused because their folder name is not a plain name",
  "plugins.bad_name.dm_entry": "• `{plugin}`: refused {refused}",
  "plugins.bad_name.dm_footer":
    "A refused plugin is not loaded. Rename its folder to letters, digits, `_` and `-` only, then restart.",
  "connections.key_missing.dm_title":
    ":rotating_light: User connections are disabled because the secrets key is missing or invalid",
  "connections.key_missing.dm_entry":
    "• `{variable}` is unset, or does not give base64 of 32 bytes",
  "connections.key_missing.dm_footer":
    "Put 32 random bytes in base64 (for example `openssl rand -base64 32`) in `CLACK_SECRETS_KEY`, or in a file named by `CLACK_SECRETS_KEY_FILE`, then restart.",

  // ─── Pending connection actions ───────────────────────────────────
  "connections.action.prompt_footer":
    "Only the person who asked can confirm. Nothing changes until then; this expires in 24 hours.",
  "connections.action.confirm": "Confirm",
  "connections.action.cancel": "Cancel",
  "connections.action.expired":
    "This request expired or was already handled. Ask again if you still want the change.",
  "connections.action.not_requester": "Only the person who asked can confirm or cancel this.",
  "connections.action.cancelled": "Cancelled. Nothing was changed.",
  "connections.action.not_usable":
    "Your connected account can't be used for this anymore, so nothing was changed. Reconnect it from the Home Tab and ask again.",
  "connections.action.unavailable": "This action is no longer available, so nothing was changed.",
  "connections.action.failed": "The change failed. Nothing was confirmed as done.",

  // ─── Home Tab: connected accounts ──────────────────────────────────
  "connections.home.title": "Connected accounts",
  "connections.home.not_connected": "*{provider}*: not connected",
  "connections.home.active": "*{provider}*: connected as {account}",
  "connections.home.expired": "*{provider}*: the connection for {account} expired, reconnect it",
  "connections.home.active_no_account": "*{provider}*: connected",
  "connections.home.expired_no_account": "*{provider}*: the connection expired, reconnect it",
  "connections.home.features": "Features: {features}",
  "connections.home.no_features": "none",
  "connections.home.connect_button": "Connect",
  "connections.home.reconnect_button": "Reconnect",
  "connections.home.edit_button": "Edit",
  "connections.permissions.manage_button": "Manage permissions",
  "connections.permissions.title": "Feature permissions",
  "connections.permissions.intro":
    "Choose where and for whom each {provider} feature can be used. Changes apply from the next message.",
  "connections.permissions.submit": "Save",
  "connections.permissions.close": "Cancel",
  "connections.permissions.where_label": "Where it can be used",
  "connections.permissions.where.custom": "Custom",
  "connections.permissions.where.dm_always": "DMs are always allowed.",
  "connections.permissions.where.places_label": "Also allowed in (used with Custom)",
  "connections.permissions.place.dm": "DMs",
  "connections.permissions.place.group": "Group DMs",
  "connections.permissions.place.channel": "Channels",
  "connections.permissions.place.scheduled": "Scheduled jobs",
  "connections.permissions.min_role_label": "Minimum role",
  "connections.permissions.role.member": "Everyone",
  "connections.permissions.role.dev": "Devs and above",
  "connections.permissions.role.admin": "Admins and above",
  "connections.permissions.role.owner": "Owner only",
  "connections.permissions.use_default": "Use default ({value})",
  "connections.permissions.same_as_parent": "Same as {feature} ({value})",
  "connections.permissions.invalid_value": "This value is no longer valid. Pick another.",
  "connections.permissions.not_admin": "Only admins can change feature permissions.",
  "connections.permissions.save_failed": "Could not save the permissions. Try again.",
  "connections.permissions.show": "Show",
  "connections.permissions.hide": "Hide",
  "connections.permissions.customized": "Customized",
  "connections.permissions.summary_item": "{label}: {value}",
  "connections.permissions.summary_default": "{value} (default)",
  "connections.permissions.summary_same_as_parent": "{value} (same as {feature})",
  "connections.permissions.children_overflow": "Also under {feature}, not shown here: {children}",
  "connections.permissions.invalid_hidden_value":
    "A value in {feature} is no longer valid. Show {feature} to fix it.",
  "connections.modal.title": "Connect an account",
  "connections.modal.submit": "Finish",
  "connections.modal.intro": "Choose what {provider} access to grant, then open the consent page.",
  "connections.modal.features_label": "Features",
  "connections.modal.open_consent_button": "Open consent page",
  "connections.modal.consent_hint":
    "After you approve, your browser opens a page that does not load. Copy that page's full address and paste it below.",
  "connections.modal.relay_hint":
    "After you approve, go back to Slack: this window updates on its own.",
  "connections.modal.relay_unavailable":
    "Automatic return is unavailable right now. After you approve, copy the address of the page you land on and paste it below.",
  "connections.modal.link_failed":
    "Could not build the consent link. Close this window and try again.",
  "connections.modal.url_label": "Redirected URL",
  "connections.modal.connecting": "Connecting your {provider} account…",
  "connections.modal.connected": "Your {provider} account {account} is connected.",
  "connections.modal.connected_no_account": "Your {provider} account is connected.",
  "connections.modal.edit_title": "Edit connection",
  "connections.modal.save": "Save",
  "connections.modal.removal_note":
    ":information_source: Clack stops using {features} once this change is done. {provider} keeps that permission until you disconnect and reconnect, which we recommend when removing permissions.",
  "connections.modal.no_change": "Tick a feature to add it or untick one to remove it.",
  "connections.modal.empty_selection":
    "No feature is ticked. To remove your {provider} account, use Disconnect.",
  "connections.modal.disconnect_button": "Disconnect",
  "connections.modal.disconnect_confirm_title": "Disconnect {provider}?",
  "connections.modal.disconnect_confirm_text":
    "Clack will revoke its access to your {provider} account and stop using every feature.",
  "connections.modal.disconnect_confirm_confirm": "Disconnect",
  "connections.modal.saved":
    "Saved. Clack no longer uses {features}. {provider} keeps that permission until you disconnect and reconnect, which we recommend.",
  "connections.modal.disconnected": "Your {provider} account is disconnected.",
  "connections.errors.not_redirect": "This is not the redirected URL. Paste the full address.",
  "connections.errors.unknown_state":
    "This link is not recognized or was already used. Open the consent page again.",
  "connections.errors.expired_state": "This consent link expired. Open the consent page again.",
  "connections.errors.wrong_user": "This consent link was made for someone else.",
  "connections.errors.exchange_failed": "The provider refused the connection. Try again.",
  "connections.errors.account_check_failed": "This account is not allowed for this connection.",
  "connections.errors.account_changed":
    "This is a different account from the one already connected. Disconnect first, then connect the other account.",
  "connections.errors.no_key": "Connections are disabled on this Clack.",
  "connections.errors.provider_error":
    "The connection was cancelled or refused. Open the consent page to try again.",
  "connections.errors.failed": "The connection failed. Try again.",
  "connections.errors.not_active":
    "This connection is no longer active. Reconnect it to change its features.",

  // ─── Quarantined state Home Tab panel ──────────────────────────────
  "home.state_quarantine.header": "Quarantined state",
  "home.state_quarantine.hint":
    "These entries failed validation. They are preserved and never used. Retry re-validates; Delete removes permanently.",
  "home.state_quarantine.entry": "*{source}* · `{key}` — field `{field}`: {error}",
  "home.state_quarantine.retry": "Retry",
  "home.state_quarantine.delete": "Delete",
  "home.state_quarantine.freeze_banner":
    ":rotating_light: *State persistence paused* — {stores} could not be loaded and {count} store(s) are not being written. Repair the file(s) on disk to resume.",

  // ─── Owner escalation DM (submit_response.escalate_to_owner) ────────
  "owner_escalation.header": ":rotating_light: Clack hit a problem and notified you",
  "owner_escalation.context": "From *{user}* in {channel}",
  "owner_escalation.session": "Session: `{sessionId}`",

  // ─── Change-workflow queue / failure messages ──────────────────────
  "changes.queue.next_in_line":
    ":hourglass_flowing_sand: Waiting for a worker on `{repo}` — next in line.",
  "changes.queue.queued_at":
    ":hourglass_flowing_sand: Queued at position {position} for a worker on `{repo}`.",
  "queue.waiting_worker":
    ":hourglass_flowing_sand: Queued at position {position} for a worker on `{repo}`. It starts when one frees up.",
  "queue.waiting_tester":
    ":hourglass_flowing_sand: Queued at position {position} for the tester. It starts when the current test run finishes.",
  "queue.cancel_button": "Cancel",
  "queue.started": ":arrow_forward: Out of the queue: it has started.",
  "queue.cancelled_by": ":no_entry_sign: Removed from the queue by <@{user}>.",
  "queue.cancelled": ":no_entry_sign: Removed from the queue.",
  "queue.dropped": ":warning: Dropped from the queue by a restart. Ask again to run it.",
  "queue.cancel_refused": "Only the requester or an admin can cancel this.",
  "queue.not_queued": "This request is no longer queued.",
  "changes.create_workspace_failed": "Failed to create workspace: {error}",
  "changes.adopt.live_in_channel":
    ":no_entry: This change is actively being worked on in <#{channel}>. Continue it from that conversation, or wait for the current run to finish.",
  "changes.adopt.live":
    ":no_entry: This change is actively being worked on in another conversation. Wait for the current run to finish.",
  "changes.adopt.owner_gated":
    ":lock: This change belongs to <@{user}>. Ask them to continue it, or have an admin adopt it.",
  "changes.adopt.continuing_here":
    ":truck: Continuing the change from <#{channel}> here — its worker, PR state, and context moved with it. The previous thread now points here.",
  "changes.moved_to_channel": ":truck: This change moved to <#{channel}> — continue it there.",
  "changes.stale_claim_quarantined":
    ":biohazard_sign: The workspace previously holding this branch had unverified local work and was quarantined. An admin can discard or restore it from the Home Tab.",

  // ─── Tester ("test this PR" runs) ────────────────────────────────────
  "tester.not_enabled":
    "The tester feature is not enabled or not fully configured (see `config.tester`).",
  "tester.sidecar_unreachable":
    ":warning: The Playwright sidecar is unreachable at `{url}` — the test was not started. Is the `clack-playwright` container running?",
  "tester.gate_failed":
    "The test run ended without delivering a recording or a status report, and a corrective wrap-up attempt did not deliver either. Check the execution log for what the run was doing when it stopped.",
  "tester.services_invalid":
    ":warning: This repo's `tester_services.json` is invalid — the test was not started. {detail}",
  "tester.services_launcher_missing":
    ":warning: This repo declares tester services, but `tester.dockerProxyUrl` is not configured — the test was not started.",
  "tester.services_launcher_unreachable":
    ":warning: The service launcher for tester services is unreachable — the test was not started. {detail}",
  "tester.services_image_not_allowlisted":
    ":no_entry: A declared tester service uses an image outside `tester.serviceImageAllowlist` — the test was not started. {detail}",
  "tester.services_budget_exceeded":
    ":no_entry: The declared tester services exceed `tester.servicesBudgetMb` — the test was not started. {detail}",
  "tester.services_readiness_timeout":
    ":warning: A tester service started but never became ready — the test was not started. {detail}",
  "tester.services_provision_failed":
    ":warning: Provisioning this repo's tester services failed — the test was not started. {detail}",
  "tester.services_owner_alert":
    ":test_tube: Tester services couldn't be provisioned for `{repo}` — the test run was aborted.\n{detail}",
  "tester.data_step_failed":
    ":test_tube: Test data couldn't be prepared for `{repo}`, so the test run was aborted.\n{detail}",
  "tester.baseline_build_failed":
    ":test_tube: The tester baseline for `{repo}` couldn't be built: `{step}` failed.\n{detail}\nIsolated test runs execute the same step on their own branch, so they fail there too unless the branch fixes it.",
  "tester.baseline_setup_failed":
    ":test_tube: The tester baseline for `{repo}` couldn't be built. Test runs use isolated data until the next rebuild.\n{detail}",
  "tester.baseline_command_invalid":
    ":test_tube: The tester baseline's `{command}` command for `{repo}` rejected its invocation (exit 2). Check `baseline` in `tester_services.json`.",
  "homeTab.workers.testing_count": "{count} testing",
  "homeTab.workers.tester_queued": "{count} waiting — {details}",
  "homeTab.workers.tester_queued_entry": "{repo} `{branch}` (#{position})",
  "homeTab.workers.tester_slot": "slot {slot}",
  "homeTab.code_channels_header": "Open code channels",
  "homeTab.code_channels_pr": "PR",
  "homeTab.code_channels_more": "…and {count} more open",

  // ─── Spinoff (split a slice into a separate sibling PR) ─────────────
  "changes.spinoff.patch_apply_failed":
    "Couldn't apply the spun-off changes from `{path}`: {error}. The patch was kept there for recovery.",
  "changes.spinoff.sibling_thread_intro":
    ":scissors: Spinning off a separate change: *{description}* (`{branch}`)",
  "changes.spinoff.posted_in_parent":
    ":scissors: Spun off *{description}* into a separate change → {link}",
  "changes.spinoff.spun_off_from": "Spun off from {link}",

  // ─── Failed-change recovery ────────────────────────────────────────
  "changes.recovery.prompt":
    "You can resume this change where it left off, start it over from scratch (discards the current work), or discard it and free the workspace.",
  "changes.recovery.continue_button": "♻️ Continue",
  "changes.recovery.start_over_button": "🔄 Start over (discards work)",
  "changes.recovery.discard_button": "🗑️ Discard",

  // ─── Code channels ─────────────────────────────────────────────────
  "codeChannels.kickoff":
    "*Working on `{branch}`* in `{repo}`, requested by {who}.\n{description}\n<{originLink}|Original conversation>\nAsk me anything here; developers and this channel's helpers can ask for changes and I'll pass them to the worker.",
  "codeChannels.kickoff_no_link":
    "*Working on `{branch}`* in `{repo}`, requested by {who}.\n{description}\nAsk me anything here; developers and this channel's helpers can ask for changes and I'll pass them to the worker.",
  "codeChannels.forwarded_request": "{who} asked for: {request}",
  "codeChannels.run_succeeded": "✅ Done. {summary}",
  "codeChannels.run_succeeded_pr": "✅ Done. {summary}\nPR: {prUrl}",
  "codeChannels.run_failed": "❌ The run failed: {error}",
  "codeChannels.run_cancelled": "⏹️ The run was stopped.",
  "codeChannels.diff_truncated":
    "The diff is too large to show in full; it stops after {files} files.",
  "codeChannels.diff_too_large":
    "The diff is too large to show: its first file alone is over Slack's size limit.",
  "codeChannels.archived_merged": "🎉 The PR was merged. This channel is now archived.",
  "codeChannels.archived_closed":
    "The PR was closed without merging. This channel is now archived.",
  "codeChannels.archived_discarded": "The change was discarded. This channel is now archived.",
  "codeChannels.archived_done": "This work was marked done. This channel is now archived.",
  "codeChannels.origin_done": "`{branch}` was marked done. The work happened in <#{channel}>.",
  "codeChannels.done_started": "{who} marked this work done",
  "codeChannels.confirm_done_prompt":
    "Mark `{branch}` done and archive this channel? Its PR, if it has one, stays as it is on GitHub.",
  "codeChannels.confirm_done_button": "Mark done",
  "codeChannels.cmd_done_desc":
    "Mark the work done and archive this channel, leaving the PR as it is (asks for confirmation)",
  "codeChannels.origin_merged": "✅ `{branch}` was merged. The work happened in <#{channel}>.",
  "codeChannels.origin_closed":
    "`{branch}` was closed without merging. The work happened in <#{channel}>.",
  "codeChannels.origin_discarded": "`{branch}` was discarded. The work happened in <#{channel}>.",
  "codeChannels.no_repo_access":
    "You don't have access to this repository, so I can't help with this change.",
  "codeChannels.dev_only": "Only developers can do this.",
  "codeChannels.confirm_merge_prompt": "Merge the PR for `{branch}`?",
  "codeChannels.confirm_close_prompt": "Close the PR for `{branch}` without merging?",
  "codeChannels.confirm_merge_button": "Merge",
  "codeChannels.confirm_close_button": "Close PR",
  "codeChannels.action_unknown": "I don't know that action.",
  "codeChannels.bar_repo": "Repository",
  "codeChannels.bar_branch": "Branch",
  "codeChannels.bar_pr": "Pull request",
  "codeChannels.bar_rebase": "Rebase",
  "codeChannels.bar_reviews": "Read reviews",
  "codeChannels.bar_record": "Test",
  "codeChannels.step_next": "Do next",
  "codeChannels.step_skip": "Skip",
  "codeChannels.cmd_progress_desc": "Show the worker's state, its last milestones and the PR",
  "codeChannels.cmd_rebase_desc": "Rebase the branch on the latest base branch",
  "codeChannels.cmd_reviews_desc": "Address the review comments on the PR",
  "codeChannels.cmd_merge_desc": "Merge the PR (asks for confirmation)",
  "codeChannels.cmd_close_desc": "Close the PR without merging (asks for confirmation)",
  "codeChannels.cmd_record_desc":
    "Test the change in the app; the tester sends clips or screenshots (optionally say what to check)",
  "codeChannels.record_started": "{who} asked for a test run: {focus}",
  "codeChannels.test_focus_pr": "what {pr} changes",
  "codeChannels.run_started_command": "{who} started *{command}*",
  "codeChannels.record_queued":
    "<@{user}> set up a test run after each change that pushes. The next one starts when the current work finishes. `/untest` turns it off.",
  "codeChannels.record_already_set": "A test is already set up to run when the work finishes.",
  "codeChannels.record_already_set_focus":
    "A test is already set up to run when the work finishes. It will check: {focus}",
  "codeChannels.auto_test_started": "Automatic test run after {who}'s change: {focus}",
  "codeChannels.auto_test_off": "<@{user}> turned off the test run after each change.",
  "codeChannels.auto_test_not_set": "No test is set up in this channel.",
  "codeChannels.test_cancel_reason": "the test run was cancelled from the code channel",
  "codeChannels.cmd_untest_desc": "Stop testing the change after each run",
  "codeChannels.bar_queue_test": "Queue test",
  "codeChannels.bar_unqueue_test": "Unqueue test",
  "codeChannels.recording_running": "A test run is going. Try again when it finishes.",
  "codeChannels.worker_busy":
    "The worker is busy with another operation. Try again when it finishes.",
  "codeChannels.no_active_change": "This channel has no active change to send that to.",
  "codeChannels.record_disabled": "Testing isn't available: the tester is turned off.",
  "codeChannels.record_no_pr": "Testing needs a PR. Try again once the worker has opened one.",
  "codeChannels.merge_no_pr":
    "This channel has no PR to merge. Use /done to end it, or Discard on the failed run.",
  "codeChannels.close_no_pr":
    "This channel has no PR to close. Use /done to end it, or Discard on the failed run.",
  "codeChannels.progress_worker_running": "The worker is running.",
  "codeChannels.progress_worker_waiting": "The worker is waiting for capacity.",
  "codeChannels.progress_worker_failed": "The worker's last run failed.",
  "codeChannels.progress_worker_idle": "The worker is idle.",
  "codeChannels.progress_worker_none": "No work session is attached to this channel.",
  "codeChannels.progress_recording": "A test run is going ({minutes} min): {focus}",
  "codeChannels.progress_recording_steps": "Recent steps:",
  "codeChannels.progress_recording_starting": "A test run is starting.",
  "codeChannels.progress_milestones": "Last milestones:",
  "codeChannels.progress_no_milestones": "No milestones yet.",
  "codeChannels.progress_pr": "PR: {prUrl}",
  "codeChannels.progress_no_pr": "No PR yet.",
  "codeChannels.cmd_helpers_desc": "List this channel's helpers, or add or remove one (developers)",
  "codeChannels.helpers_hint": "[add|remove @user]",
  "codeChannels.helpers_usage":
    "Use `/helpers` to list helpers, or `/helpers add @someone` / `/helpers remove @someone`.",
  "codeChannels.helpers_list": "Helpers of this channel:\n{list}",
  "codeChannels.helpers_list_line": "• <@{user}> (added by <@{by}>)",
  "codeChannels.helpers_none": "This channel has no helpers.",
  "codeChannels.helpers_is_dev":
    "<@{user}> is already a developer, so they can do this without being a helper.",
  "codeChannels.helpers_no_read":
    "<@{user}> can't read this repository, so they can't be a helper.",
  "codeChannels.helpers_already": "<@{user}> is already a helper of this channel.",
  "codeChannels.helpers_not_helper": "<@{user}> is not a helper of this channel.",
  "codeChannels.helpers_added":
    "<@{dev}> made <@{user}> a helper of this channel: they can ask for changes, rebase, read reviews, test, run plan steps and ask for a merge or close.",
  "codeChannels.helpers_removed": "<@{dev}> removed <@{user}> as a helper of this channel.",
  "codeChannels.kickoff_open":
    "*Channel for `{branch}`* in `{repo}`, opened by {who}.\n{description}\n<{originLink}|Original conversation>\nNo work is running yet. Ask me anything here; developers and this channel's helpers can ask for work, test the PR once there is one, or click Start work.",
  "codeChannels.kickoff_open_no_link":
    "*Channel for `{branch}`* in `{repo}`, opened by {who}.\n{description}\nNo work is running yet. Ask me anything here; developers and this channel's helpers can ask for work, test the PR once there is one, or click Start work.",
  "codeChannels.bar_start": "Start work",
  "codeChannels.cmd_start_desc":
    "Start work on the branch (say what to do; the plan is used otherwise)",
  "codeChannels.cmd_release_desc":
    "End the work session and free its workspace; the channel stays open",
  "codeChannels.start_needs_task":
    "Say what to work on with `/start <task>`, or add a plan to this channel first.",
  "codeChannels.start_has_session":
    "This channel already has a work session. Post your request here and I'll pass it to the worker.",
  "codeChannels.start_plan_request": "Start the work described in the plan.",
  "codeChannels.release_done":
    "{who} ended the work session and freed its workspace. Ask for work to start a new one.",
  "codeChannels.release_no_session": "This channel has no work session to end.",
  "codeChannels.release_dirty":
    "The workspace has uncommitted changes ({files}). Commit and push them, or discard them, before ending the session.",
  "codeChannels.release_unpushed":
    "The branch has commits that aren't pushed yet. Push them before ending the session.",
  "codeChannels.release_failed": "I couldn't free the workspace: {error}",
  "codeChannels.open_failed": "I couldn't open a code channel for `{branch}`.",
  "codeChannels.open_disabled": "Code channels are turned off, so I can't open one.",
  "codeChannels.open_existing": "`{branch}` already has a code channel: <#{channel}>",

  // ─── Migration-failure admin DM ────────────────────────────────────
  "migrations.admin_dm":
    ":warning: *Migration failed: {name}* (v{version})\n\n{error}\n\nCheck the logs for details and restart Clack after resolving the issue.",

  // ─── Handler error toasts ──────────────────────────────────────────
  "errors.session_expired": "Sorry, the session has expired. Please start a new query.",
  "errors.resend_sent": "The message was sent again.",
  "errors.no_active_session": "Could not find an active session for this thread.",
  "errors.thread_busy":
    "This thread is busy with other people's questions. Post again once the current answer is in.",
  "errors.change_failed_unexpectedly": "Change request failed unexpectedly: {error}",
  "errors.follow_up_failed_unexpectedly": "Follow-up action failed unexpectedly: {error}",
  "errors.change_permission_denied":
    "You don't have permission to start changes. Requires dev role or higher.",
  "errors.change_expired": "Sorry, this change request has expired. Please try again.",
  "errors.mention_no_question":
    "Hi! Please include a question when mentioning me, or tag me in a thread and I'll read the conversation.",
  "errors.config_updated": "Configuration file `{file}` has been updated.",
  "errors.config_update_failed": "Failed to update `{file}`: {error}",
  "errors.config_override_removed":
    "Custom override on `{file}` has been removed; the file now uses the shipped default.",
  "errors.config_file_deleted": "`{file}` has been deleted.",
  "errors.config_delete_failed": "Failed to delete `{file}`: {error}",
  "errors.auto_execute_failed": "Auto-execute failed: {error}",
  "errors.auto_post_no_content": "Could not auto-post: response content was not found.",
  "errors.auto_post_failed": "Failed to post: {error}",

  // ─── User-created skills ───────────────────────────────────────────
  "userSkills.created": "Skill `{slug}` has been created.",
  "userSkills.create_failed": "Failed to create skill `{slug}`: {error}",
  "userSkills.updated": "Skill `{slug}` has been updated.",
  "userSkills.update_failed": "Failed to update skill `{slug}`: {error}",
  "userSkills.disabled": "Skill `{slug}` has been disabled.",
  "userSkills.disable_failed": "Failed to disable skill `{slug}`: {error}",
  "userSkills.restored": "Skill `{slug}` has been restored.",
  "userSkills.restore_failed": "Failed to restore skill `{slug}`: {error}",
  "userSkills.deleted": "Skill `{slug}` has been permanently removed.",
  "userSkills.delete_failed": "Failed to remove skill `{slug}`: {error}",
  "userSkills.permission_denied":
    "You don't have permission to edit skill `{slug}`. Only the owner or an admin can edit.",
  "userSkills.expired": "Sorry, this skill request has expired. Please try again.",
  "userSkills.section_header": "Skills",
  "userSkills.modal_list_title": "Skills",
  "userSkills.section_subheader": "Org-authored skills available to Claude in every session.",
  "userSkills.empty_state": "No user skills yet. Click *+ Create skill* to add the first one.",
  "userSkills.create_button": "+ Create skill",
  "userSkills.edit_button": "Edit",
  "userSkills.disable_button": "Disable",
  "userSkills.restore_button": "Restore",
  "userSkills.disable_confirm_text": "Disable `{slug}`?",
  "userSkills.delete_button": "Delete",
  "userSkills.delete_confirm_title": "Delete skill?",
  "userSkills.delete_confirm_text":
    "Permanently remove `{slug}`? This erases its files and cannot be undone.",
  "userSkills.disabled_badge": "(disabled)",
  "userSkills.shared_header": "Shared",
  "userSkills.yours_header": "Yours",
  "userSkills.non_accessible_header": "Non-Accessible",
  "userSkills.other_users_header": "Other users' skills",
  "userSkills.owner_label": "Owner",
  "userSkills.modal_create_title": "Create skill",
  "userSkills.modal_edit_title": "Edit skill",
  "userSkills.modal_created_by": "Created by {mention}",
  "userSkills.modal_name_label": "Name",
  "userSkills.modal_name_placeholder": "lowercase-with-hyphens",
  "userSkills.modal_name_hint":
    "1-64 chars, lowercase a-z/0-9/hyphens. Cannot start/end with a hyphen or contain `--`.",
  "userSkills.modal_description_label": "When to use",
  "userSkills.modal_description_hint":
    "Trigger description (max 1024 chars). Tells Claude when this skill is the right fit.",
  "userSkills.modal_body_label": "Body",
  "userSkills.modal_body_hint":
    "The full SKILL.md content (markdown). Loaded on demand when Claude reaches for this skill.",
  "userSkills.modal_body_too_long":
    ":warning: *Body is {length} chars — too long to edit in this modal (max {max}).* Ask Clack to edit it instead (e.g. DM Clack: _“update the `<slug>` skill body to…”_). Saving here will only update the description; the body will be preserved.",
  "userSkills.modal_editable_label": "Shared",
  "userSkills.modal_editable_option": "Allow anyone to edit this skill's content",
  "userSkills.modal_editable_hint":
    "When enabled, any member can edit the description and body. Disabling, restoring, and this setting stay owner/admin-only.",
  "userSkills.label.creating": "Creating skill `{slug}`",
  "userSkills.label.updating": "Updating skill `{slug}`",
  "userSkills.label.disabling": "Disabling skill `{slug}`",
  "userSkills.label.restoring": "Restoring skill `{slug}`",
  "userSkills.label.listing": "Listing user skills",
  "userSkills.label.loading": "Loading skill `{slug}`",
  "userSkills.body_too_long":
    "The body is {length} characters; the cap is {cap}. Shorten it before saving.",
  "userSkills.oversized.dm_title": ":warning: {count} user skill(s) have a body over the size cap",
  "userSkills.oversized.dm_entry": "• `{slug}`: {length} characters (cap {cap})",
  "userSkills.oversized.dm_footer":
    "These skills still load, but their body can't be edited until it is shortened below the cap (`userSkills.maxBodyChars`).",

  // ─── Slack Assistant ───────────────────────────────────────────────
  "assistant.greeting": "Hi! Ask me anything about the codebase.",
  "assistant.thinking_status": "Thinking...",
  "assistant.prompt_check_recent_title": "Check recent messages",
  "assistant.prompt_check_recent_message":
    "Check the recent messages in the channel and summarize what's being discussed",
  "assistant.prompt_capabilities_title": "What can you do...?",
  "assistant.prompt_capabilities_message":
    "What can you do? Look at the tools you have available and give me a short, big-picture summary of the main things you can help with.",
  "assistant.prompt_debug_title": "Help me debug an issue",
  "assistant.prompt_debug_message":
    "Help me debug an issue. Ask me general questions to understand what's going wrong before digging in.",
  "assistant.prompt_funny_title": "Write me a joke",
  "assistant.prompt_funny_message": "Write me a joke.",
  "assistant.fallback_image_only": "Answer based on the attached image(s).",

  // ─── Streaming task card ───────────────────────────────────────────
  "streamer.acknowledged": "Acknowledged, working on it…",
  "streamer.continuing": "Continuing previous stream…",

  // ─── DM-first reaction synthesis ───────────────────────────────────
  "dm.synthesis.accept": "Accept",
  "dm.synthesis.edit": "Edit",
  "dm.synthesis.reject": "Reject",
  "dm.synthesis.update_original": "Update original post",
  "dm.synthesis.post_new": "Post new reply",
  "dm.synthesis.cancel": "Cancel",

  // ─── DM action notices & confirmations ─────────────────────────────
  "dm.session_expired": "Sorry, this session has expired. Please try again.",
  "dm.stale_button":
    ":warning: This button is from an older response and can no longer be posted. Ask Clack again to get a fresh copy.",
  "dm.answer_shared": ":white_check_mark: Answer shared.",
  "dm.post_failed": ":warning: Failed to post. The bot may not have access to that channel.",
  "dm.answer_posted":
    ":white_check_mark: Answer posted to the channel. You can continue refining here if needed.",
  "dm.edit_expired": "Sorry, this session has expired or has no answer to edit.",
  "dm.edit_modal_title": "Edit before sharing",
  "dm.edit_modal_submit": "Share",
  "dm.edit_modal_answer_label": "Answer",
  "dm.edited_posted": ":white_check_mark: Edited answer posted to the original thread.",
  "dm.discarded": "Got it, discarded.",
  "dm.original_updated": ":white_check_mark: Original post updated.",
  "dm.new_reply_posted": ":white_check_mark: New reply posted to the original thread.",

  // ─── Change-action & config-update notices ─────────────────────────
  "errors.change_action_permission_denied":
    "You don't have permission to perform change actions. Requires dev role or higher.",
  "errors.change_action_expired": "Sorry, this action has expired. Please try again.",
  "errors.no_active_change_thread": "No active change found in this thread.",
  "errors.config_update_permission_denied":
    "You don't have permission to update configuration. Requires admin role or higher.",
  "errors.config_update_request_expired":
    "Sorry, this config update request has expired. Please try again.",
  "errors.list_delete_permission_denied":
    "You don't have permission to delete List items. Requires the {role} role or higher.",
  "errors.list_delete_access_denied":
    "You don't have access to that List, so you can't confirm this deletion.",
  "errors.list_delete_request_expired":
    "Sorry, this deletion request has expired. Please ask again.",
  "errors.list_delete_unavailable": "List editing is turned off, so nothing was deleted.",
  "errors.list_items_deleted": "Deleted {count} item(s) from the List: {items}",
  "errors.list_delete_failed": "Couldn't delete the items: {error}",
  "errors.message_read_failed":
    "Sorry, I couldn't read the message. Make sure I'm invited to this channel.",

  // ─── Error report (DM) ─────────────────────────────────────────────
  "errors.report_header": "⚠️ Error Report",
  "errors.report_body": "An error occurred while processing your request.",
  "errors.report_fallback": "Error Report - An error occurred while processing your request.",
  "errors.report_session_id_label": "Session ID:",
  "errors.report_error_label": "Error:",
  "errors.report_analysis_label": "Analysis:",

  // ─── Post-response follow-up nudge ─────────────────────────────────
  "response.ready_followup": "Response ready! Need anything else?",

  // ─── Streaming task-card titles ────────────────────────────────────
  "streamer.analyzing": "Analyzing…",
  "streamer.working_on": "Working on {branch}",
  "streamer.testing": "Testing {branch}",
  "streamer.plan_title": "Progress",
  "streamer.tool_label_checking": "Checking {name}",
  "streamer.tool_label_running": "Running {tool}",
  "streamer.workflow_complete": "{label} complete: {url}",
  "streamer.workflow_complete_no_url": "{label} complete.",
  "streamer.workflow_cancelled": "This work session was cancelled by <@{userId}>",
  "streamer.workflow_cancelled_with_reason":
    "This work session was cancelled by <@{userId}>: {reason}",
  "streamer.workflow_failed": "{label} failed: {error}",

  // ─── Scheduled reminder attribution ────────────────────────────────
  "reminder.attribution_prefix": "🔔 Reminder from {user}:",

  // ─── Graceful shutdown ────────────────────────────────────────────
  "shutdown.restarting_notice":
    "🔄 Clack is restarting for a quick update — please try again in a moment.",
  "shutdown.run_interrupted":
    "🔄 This run was interrupted by a Clack restart. Ask again to start it over.",
  "shutdown.run_interrupted_boot":
    "🔄 The run in this thread was interrupted by a Clack restart. Ask again to start it over.",
  "stop.nothing_running": "Nothing was running here to stop.",
} as const;

export type StringKey = keyof typeof en;
