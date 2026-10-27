import { z } from "zod";
import type { Migration, StaticFileResult } from "./types.js";
import { logger } from "../logger.js";

/**
 * Tool loading buckets: core and plugin tools move onto per-group MCP servers loaded through
 * `attach_integration("<owner>:<group>")`. This migration carries persisted state over:
 *
 * 1. `data/state/cron-jobs.json` — on user jobs (not `pluginManaged`), every `requiredTools`
 *    entry naming a grouped tool is rewritten to its group server's full name, and the group is
 *    added to `attachedTopics`. An `attachedTopics` entry `scheduling` becomes `clack:scheduling`.
 * 2. `data/config.json` — `mcpServers.scheduling` is removed (the built-in `clack:scheduling`
 *    group replaces it).
 * 3. Instruction overrides under `data/configuration/` move to their group's topic folder. The
 *    old file is replaced by `<old>.pre-tool-buckets.bak` (not `.md`, so the cascade ignores it).
 *    When the destination already exists, both files are left as they are.
 *
 * The tool → group tables are frozen copies: they record the grouping at this version.
 * Idempotent: rewritten names and moved files no longer match any source pattern.
 */

const CRON_JOBS_PATH = "data/state/cron-jobs.json";
const CONFIG_PATH = "data/config.json";
const BACKUP_SUFFIX = ".pre-tool-buckets.bak";

/** Frozen copy of the core tool groups (`src/tools/coreToolGroups.ts`) at this version. */
const CORE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  scheduling: [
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
  admin: [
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
  "auto-respond": [
    "list_auto_respond_rules",
    "add_auto_respond_rule",
    "update_auto_respond_rule",
    "toggle_auto_respond_rule",
    "delete_auto_respond_rule",
  ],
  investigations: [
    "start_investigation",
    "follow_thread",
    "unfollow_thread",
    "list_followed_threads",
    "close_investigation",
  ],
  "skills-authoring": [
    "list_user_skills",
    "propose_skill_create",
    "propose_skill_update",
    "propose_skill_disable",
    "propose_skill_restore",
  ],
  "slack-files": [
    "read_canvas",
    "create_canvas",
    "edit_canvas",
    "read_list",
    "get_list_item",
    "add_list_items",
    "update_list_items",
    "delete_list_items",
    "create_list",
  ],
  history: [
    "find_sessions",
    "find_session_transcript",
    "get_conversation_stats",
    "find_changes",
    "resolve_review_thread",
    "archive",
    "get_archived",
    "prune_archive",
  ],
};

/**
 * Frozen plugin tool groups: plugin → group key → tools. Unlisted tools stay on the plugin
 * server. A tool served on more than one group is listed once, under the group a cron job
 * loads (`trivia:rounds`).
 */
const PLUGIN_GROUPS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  trivia: {
    rounds: [
      "get_ideas",
      "save_question",
      "find_previous_subjects",
      "post_questions",
      "lock_questions",
      "compute_answers",
      "set_reveal_narrative",
      "refresh_question_cards",
      "remind_unplayed",
      "settle_question",
      "end_season",
    ],
    play: ["list_games", "retrieve_scores", "explain_cascade"],
    management: [
      "unlock_questions",
      "check_season_status",
      "override_answer",
      "override_question",
      "remove_cheat",
      "list_seasons",
      "get_question_history",
    ],
  },
  idler: {
    ledger: [
      "list_top_ideas",
      "upsert_idea",
      "reprioritize_idea",
      "record_activity",
      "record_fire_outcome",
      "read_activity",
      "clear_activity",
    ],
  },
  google: {
    calendar: [
      "list_calendars",
      "search_calendar",
      "get_event",
      "find_free_time",
      "create_event",
      "update_event",
      "delete_event",
    ],
    gmail: ["list_gmail_labels", "search_gmail", "get_email", "get_email_thread"],
  },
};

/** Frozen plugins whose every tool moves to one group: plugin → group key. */
const WHOLE_PLUGIN_GROUPS: Readonly<Record<string, string>> = {
  giphy: "gifs",
  "tenor-gif": "gifs",
  "gemini-image": "images",
  geolocation: "lookup",
  "brave-image-search": "search",
  "commons-image-search": "search",
  "coverart-image-search": "search",
  "tmdb-image-search": "search",
};

const TOPIC_RENAMES: Readonly<Record<string, string>> = {
  scheduling: "clack:scheduling",
};

interface ToolRewrite {
  name: string;
  group: string;
}

function findGroup(
  groups: Readonly<Record<string, readonly string[]>>,
  tool: string,
): string | undefined {
  for (const [key, tools] of Object.entries(groups)) {
    if (tools.includes(tool)) return key;
  }
  return undefined;
}

/** The new full name and group of a tool name, or undefined when it stays as it is. */
export function rewriteToolName(fullName: string): ToolRewrite | undefined {
  const match = /^mcp__(.+?)__(.+)$/.exec(fullName);
  if (!match) return undefined;
  const [, server, tool] = match;

  if (server === "clack") {
    const key = findGroup(CORE_GROUPS, tool);
    return key === undefined
      ? undefined
      : { name: `mcp__clack_${key}__${tool}`, group: `clack:${key}` };
  }

  const pluginGroups = PLUGIN_GROUPS[server];
  if (pluginGroups) {
    const key = findGroup(pluginGroups, tool);
    return key === undefined
      ? undefined
      : { name: `mcp__${server}_${key}__${tool}`, group: `${server}:${key}` };
  }

  const wholeKey = WHOLE_PLUGIN_GROUPS[server];
  if (wholeKey !== undefined) {
    return { name: `mcp__${server}_${wholeKey}__${tool}`, group: `${server}:${wholeKey}` };
  }

  return undefined;
}

/** Permissive: only the fields this migration reads; every other key is kept as is. */
const cronJobZod = z.looseObject({
  id: z.unknown().optional(),
  pluginManaged: z.unknown().optional(),
  requiredTools: z.unknown().optional(),
  attachedTopics: z.unknown().optional(),
});
type CronJobFields = z.infer<typeof cronJobZod>;

const cronJobsFileZod = z.looseObject({ jobs: z.array(z.unknown()).optional() });
type CronJobsFile = z.infer<typeof cronJobsFileZod>;

const configZod = z.looseObject({ mcpServers: z.looseObject({}).optional() });

const stringArrayZod = z.array(z.string());

function dedupe(values: string[]): string[] {
  return [...new Set(values)];
}

/** The job with its tool names and topics migrated, or undefined when nothing changes. */
function migrateJob(job: CronJobFields): CronJobFields | undefined {
  const tools = stringArrayZod.safeParse(job.requiredTools);
  const topics = stringArrayZod.safeParse(job.attachedTopics);
  const addedGroups: string[] = [];

  const requiredTools = tools.success
    ? dedupe(
        tools.data.map((name) => {
          const rewrite = rewriteToolName(name);
          if (!rewrite) return name;
          addedGroups.push(rewrite.group);
          return rewrite.name;
        }),
      )
    : job.requiredTools;
  const attachedTopics =
    topics.success || addedGroups.length > 0
      ? dedupe([
          ...(topics.success ? topics.data.map((topic) => TOPIC_RENAMES[topic] ?? topic) : []),
          ...addedGroups,
        ])
      : job.attachedTopics;

  const unchanged =
    JSON.stringify([requiredTools, attachedTopics]) ===
    JSON.stringify([job.requiredTools, job.attachedTopics]);
  if (unchanged) return undefined;
  return {
    ...job,
    ...(requiredTools === undefined ? {} : { requiredTools }),
    ...(attachedTopics === undefined ? {} : { attachedTopics }),
  };
}

/** The file with every user job migrated, plus the ids of the jobs that changed. */
export function migrateCronJobs(root: CronJobsFile): { root: CronJobsFile; changedJobs: string[] } {
  const changedJobs: string[] = [];
  const jobs = root.jobs?.map((raw) => {
    const parsed = cronJobZod.safeParse(raw);
    if (!parsed.success || parsed.data.pluginManaged === true) return raw;
    const migrated = migrateJob(parsed.data);
    if (!migrated) return raw;
    changedJobs.push(typeof migrated.id === "string" ? migrated.id : "(no id)");
    return migrated;
  });
  return { root: jobs === undefined ? root : { ...root, jobs }, changedJobs };
}

/** Instruction override moves: old path → new path. */
const OVERRIDE_MOVES: ReadonlyArray<readonly [string, string]> = [
  [
    "data/configuration/user/topics/scheduling/scheduling.md",
    "data/configuration/user/topics/clack:scheduling/scheduling.md",
  ],
  [
    "data/configuration/user/topics/scheduling/scheduled-messages.md",
    "data/configuration/user/topics/clack:scheduling/scheduled-messages.md",
  ],
  [
    "data/configuration/admin/config-updates.md",
    "data/configuration/admin/topics/clack:admin/config-updates.md",
  ],
  [
    "data/configuration/admin/casual-talk-admin.md",
    "data/configuration/admin/topics/casual-talk:management/casual-talk-admin.md",
  ],
  [
    "data/configuration/admin/trivia__trivia-games.md",
    "data/configuration/admin/topics/trivia:management/trivia__trivia-games.md",
  ],
  [
    "data/configuration/user/giphy__usage.md",
    "data/configuration/user/topics/giphy:gifs/giphy__usage.md",
  ],
  [
    "data/configuration/user/tenor-gif__usage.md",
    "data/configuration/user/topics/tenor-gif:gifs/tenor-gif__usage.md",
  ],
  [
    "data/configuration/user/gemini-image__usage.md",
    "data/configuration/user/topics/gemini-image:images/gemini-image__usage.md",
  ],
  [
    "data/configuration/user/geolocation__usage.md",
    "data/configuration/user/topics/geolocation:lookup/geolocation__usage.md",
  ],
];

/** The entry of `files` whose key ends with `suffix` (keys may carry a root prefix). */
function entryFor(
  files: Record<string, string | null>,
  suffix: string,
): { key: string; raw: string | null } | undefined {
  for (const [key, raw] of Object.entries(files)) {
    if (key.endsWith(suffix)) return { key, raw };
  }
  return undefined;
}

function moveOverrides(
  files: Record<string, string | null>,
  result: Record<string, StaticFileResult>,
): void {
  for (const [oldSuffix, newSuffix] of OVERRIDE_MOVES) {
    const source = entryFor(files, oldSuffix);
    if (!source || source.raw === null) continue;
    const destKey = source.key.slice(0, source.key.length - oldSuffix.length) + newSuffix;
    const existing = files[destKey];
    if (existing !== null && existing !== undefined) {
      logger.warn(
        `[migration 027] ${source.key} not moved: ${destKey} already exists. Both files are left in place.`,
      );
      continue;
    }
    result[destKey] = source.raw;
    result[source.key + BACKUP_SUFFIX] = source.raw;
    result[source.key] = { delete: true };
    logger.info(`[migration 027] Moved ${source.key} to ${destKey} (backup kept)`);
  }
}

function parseJson(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    logger.warn(
      `[migration 027] Skipping: malformed ${label} (${err instanceof Error ? err.message : String(err)}).`,
    );
    return undefined;
  }
}

function migrateCronFile(
  files: Record<string, string | null>,
  result: Record<string, StaticFileResult>,
): void {
  const entry = entryFor(files, CRON_JOBS_PATH);
  if (!entry || entry.raw === null) return;
  const parsed = cronJobsFileZod.safeParse(parseJson(entry.raw, "cron-jobs.json"));
  if (!parsed.success) {
    logger.warn("[migration 027] Skipping: cron-jobs.json is not in the expected shape.");
    return;
  }
  const { root, changedJobs } = migrateCronJobs(parsed.data);
  if (changedJobs.length === 0) return;
  logger.info(
    `[migration 027] Rewrote tool names / topics on ${changedJobs.length} job(s): ${changedJobs.join(", ")}`,
  );
  result[entry.key] = JSON.stringify(root, null, 2) + "\n";
}

function migrateConfigFile(
  files: Record<string, string | null>,
  result: Record<string, StaticFileResult>,
): void {
  const entry = entryFor(files, CONFIG_PATH);
  if (!entry || entry.raw === null) return;
  const parsed = configZod.safeParse(parseJson(entry.raw, "config.json"));
  if (!parsed.success) {
    logger.warn("[migration 027] Skipping: config.json is not in the expected shape.");
    return;
  }
  const servers = parsed.data.mcpServers;
  if (!servers || !("scheduling" in servers)) return;
  const { scheduling: _removed, ...remainingServers } = servers;
  logger.info("[migration 027] Removed mcpServers.scheduling from config.json");
  result[entry.key] =
    JSON.stringify({ ...parsed.data, mcpServers: remainingServers }, null, 2) + "\n";
}

export const migration: Migration = {
  version: 27,
  name: "Tool loading buckets: grouped tool names, topics and instruction overrides",
  priority: "blocking",
  files: [CRON_JOBS_PATH, CONFIG_PATH, ...OVERRIDE_MOVES.flat()],
  static: (files) => {
    const result: Record<string, StaticFileResult> = {};
    migrateCronFile(files, result);
    migrateConfigFile(files, result);
    moveOverrides(files, result);
    return result;
  },
};
