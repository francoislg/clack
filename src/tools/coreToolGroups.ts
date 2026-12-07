/**
 * Core tool groups: the core query tools served on their own `clack_<key>` MCP server and
 * loaded through `attach_integration("clack:<key>")` (or at session start when already
 * attached or pre-attached). Every core query tool not listed here is inline, on the `clack`
 * server. Data only: tool factories stay in `server.ts`.
 */

import { pluginMcpToolName } from "./mcpToolName.js";

export interface CoreToolGroup {
  /** Group key: public name `clack:<key>`, MCP server `clack_<key>`. */
  key: string;
  /** Catalog description: what the user asks for, then the tools it brings. */
  description: string;
  tools: readonly string[];
}

export const CORE_TOOL_GROUPS: readonly CoreToolGroup[] = [
  {
    key: "scheduling",
    description:
      "Reminders, scheduled messages and recurring cron jobs (create, list, inspect, edit, cancel, run now): schedule_reminder, list_reminders, cancel_reminder, create_scheduled_message, list_scheduled_messages, get_scheduled_message, get_scheduled_message_runs, cancel_scheduled_message, update_scheduled_message, run_scheduled_message_now.",
    tools: [
      "schedule_reminder",
      "list_reminders",
      "cancel_reminder",
      "create_scheduled_message",
      "list_scheduled_messages",
      "get_scheduled_message",
      "get_scheduled_message_runs",
      "cancel_scheduled_message",
      "update_scheduled_message",
      "run_scheduled_message_now",
    ],
  },
  {
    key: "admin",
    description:
      "Administer Clack: read and edit config files, restart the app, set environment variables, set user roles, remove a bot message, read error reports and session traces, propose config updates: admin_read_file, admin_write_file, admin_describe_config_file, admin_restart_app, admin_set_env, admin_list_env, admin_set_role, admin_delete_message, admin_list_error_reports, admin_read_error_report, list_config_files, read_config_file, get_session_trace, propose_config_update.",
    tools: [
      "admin_read_file",
      "admin_write_file",
      "admin_describe_config_file",
      "admin_restart_app",
      "admin_set_env",
      "admin_list_env",
      "admin_set_role",
      "admin_delete_message",
      "admin_list_error_reports",
      "admin_read_error_report",
      "list_config_files",
      "read_config_file",
      "get_session_trace",
      "propose_config_update",
    ],
  },
  {
    key: "auto-respond",
    description:
      "Channel auto-respond rules (list, add, edit, enable or disable, remove): list_auto_respond_rules, add_auto_respond_rule, update_auto_respond_rule, toggle_auto_respond_rule, delete_auto_respond_rule.",
    tools: [
      "list_auto_respond_rules",
      "add_auto_respond_rule",
      "update_auto_respond_rule",
      "toggle_auto_respond_rule",
      "delete_auto_respond_rule",
    ],
  },
  {
    key: "investigations",
    description:
      "Split investigations: take a discussion elsewhere, follow or unfollow other threads, list followed threads, close an investigation: start_investigation, follow_thread, unfollow_thread, list_followed_threads, close_investigation.",
    tools: [
      "start_investigation",
      "follow_thread",
      "unfollow_thread",
      "list_followed_threads",
      "close_investigation",
    ],
  },
  {
    key: "skills-authoring",
    description:
      "User-created skills (list, create, update, disable, restore): list_user_skills, propose_skill_create, propose_skill_update, propose_skill_disable, propose_skill_restore.",
    tools: [
      "list_user_skills",
      "propose_skill_create",
      "propose_skill_update",
      "propose_skill_disable",
      "propose_skill_restore",
    ],
  },
  {
    key: "slack-files",
    description:
      "Slack canvases and Lists (read, create, edit, add, update or remove List items and sub-tasks, read and post item comments): read_canvas, create_canvas, edit_canvas, read_list, get_list_item, read_list_item_comments, add_list_items, update_list_items, delete_list_items, create_list, comment_on_list_item.",
    tools: [
      "read_canvas",
      "create_canvas",
      "edit_canvas",
      "read_list",
      "get_list_item",
      "read_list_item_comments",
      "add_list_items",
      "update_list_items",
      "delete_list_items",
      "create_list",
      "comment_on_list_item",
    ],
  },
  {
    key: "history",
    description:
      "Past Clack sessions and changes, open and closed code channels, conversation stats, PR review threads, and the memory archive (find, read transcripts, list and forward to code channels, resolve threads, archive, prune): find_sessions, find_session_transcript, get_conversation_stats, find_changes, list_code_channels, find_closed_code_channels, forward_to_code_channel, resolve_review_thread, archive, get_archived, prune_archive.",
    tools: [
      "find_sessions",
      "find_session_transcript",
      "get_conversation_stats",
      "find_changes",
      "list_code_channels",
      "find_closed_code_channels",
      "forward_to_code_channel",
      "resolve_review_thread",
      "archive",
      "get_archived",
      "prune_archive",
    ],
  },
];

const GROUP_BY_TOOL = new Map<string, string>(
  CORE_TOOL_GROUPS.flatMap((group) => group.tools.map((tool) => [tool, group.key] as const)),
);

/** The key of the core group serving `toolName`, or undefined for an inline tool. */
export function coreGroupOfTool(toolName: string): string | undefined {
  return GROUP_BY_TOOL.get(toolName);
}

/** Public (catalog / attach) name of a core group: `clack:<key>`. */
export function coreGroupPublicName(key: string): string {
  return `clack:${key}`;
}

/** MCP server name of a core group: `clack_<key>`. */
export function coreGroupServerName(key: string): string {
  return `clack_${key}`;
}

/** Full MCP name of a core tool: `mcp__clack_<key>__<tool>` when grouped, else `mcp__clack__<tool>`. */
export function coreToolFullName(toolName: string): string {
  return pluginMcpToolName("clack", coreGroupOfTool(toolName), toolName);
}
