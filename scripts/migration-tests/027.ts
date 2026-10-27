import type { MigrationTest } from "./types.js";

/**
 * Tests for migration 027: tool loading buckets — grouped tool names and topics on user cron
 * jobs, `mcpServers.scheduling` removal, and instruction override moves with backups.
 */

const CRON_JOBS = "data/state/cron-jobs.json";
const CONFIG = "data/config.json";
const CONF = "data/configuration";
const BAK = ".pre-tool-buckets.bak";

interface JobShape {
  id: string;
  prompt?: string;
  pluginManaged?: boolean;
  plugin?: string;
  requiredTools?: string[];
  attachedTopics?: string[];
}

function job(id: string, extra: Partial<JobShape> = {}): JobShape {
  return { id, prompt: "do something", ...extra };
}

function jobsById(output: Record<string, string>): Map<string, JobShape> | string {
  const raw = output[CRON_JOBS];
  if (!raw) return `${CRON_JOBS} missing from output`;
  const parsed: { jobs?: JobShape[] } = JSON.parse(raw);
  return new Map((parsed.jobs ?? []).map((j) => [j.id, j]));
}

function sameList(actual: string[] | undefined, expected: string[]): boolean {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

interface MoveCase {
  old: string;
  next: string;
}

const MOVES: MoveCase[] = [
  {
    old: `${CONF}/user/topics/scheduling/scheduling.md`,
    next: `${CONF}/user/topics/clack:scheduling/scheduling.md`,
  },
  {
    old: `${CONF}/user/topics/scheduling/scheduled-messages.md`,
    next: `${CONF}/user/topics/clack:scheduling/scheduled-messages.md`,
  },
  {
    old: `${CONF}/admin/config-updates.md`,
    next: `${CONF}/admin/topics/clack:admin/config-updates.md`,
  },
  {
    old: `${CONF}/admin/casual-talk-admin.md`,
    next: `${CONF}/admin/topics/casual-talk:management/casual-talk-admin.md`,
  },
  {
    old: `${CONF}/admin/trivia__trivia-games.md`,
    next: `${CONF}/admin/topics/trivia:management/trivia__trivia-games.md`,
  },
  {
    old: `${CONF}/user/giphy__usage.md`,
    next: `${CONF}/user/topics/giphy:gifs/giphy__usage.md`,
  },
  {
    old: `${CONF}/user/tenor-gif__usage.md`,
    next: `${CONF}/user/topics/tenor-gif:gifs/tenor-gif__usage.md`,
  },
  {
    old: `${CONF}/user/gemini-image__usage.md`,
    next: `${CONF}/user/topics/gemini-image:images/gemini-image__usage.md`,
  },
  {
    old: `${CONF}/user/geolocation__usage.md`,
    next: `${CONF}/user/topics/geolocation:lookup/geolocation__usage.md`,
  },
];

function contentFor(move: MoveCase): string {
  return `# Override for ${move.old}\n`;
}

export const test: MigrationTest = {
  version: 27,
  cases: [
    {
      name: "removes mcpServers.scheduling from config.json, keeps other servers",
      input: {
        mcpServers: {
          scheduling: { alwaysLoad: false, description: "Scheduling" },
          sentry: { alwaysLoad: false, description: "Sentry" },
        },
      },
      validate: (output) => {
        const servers = output.mcpServers;
        if (typeof servers !== "object" || servers === null) return "mcpServers missing";
        if ("scheduling" in servers) return "mcpServers.scheduling should be removed";
        if (!("sentry" in servers)) return "mcpServers.sentry should be kept";
        return null;
      },
    },
    {
      name: "config without mcpServers.scheduling is a no-op",
      input: { mcpServers: { sentry: { alwaysLoad: false, description: "Sentry" } } },
      validate: (output) => {
        const servers = output.mcpServers;
        if (typeof servers !== "object" || servers === null) return "mcpServers missing";
        if (!("sentry" in servers)) return "mcpServers.sentry should be kept";
        return null;
      },
    },
  ],
  fileCases: [
    {
      name: "user job: grouped core tool rewritten, scheduling topic renamed, group attached",
      inputFiles: {
        [CRON_JOBS]: JSON.stringify({
          jobs: [
            job("core", {
              requiredTools: [
                "mcp__clack__create_scheduled_message",
                "mcp__clack__find_sessions",
                "mcp__clack__list_repositories",
                "mcp__clack__submit_response",
              ],
              attachedTopics: ["scheduling", "response-rendering"],
            }),
          ],
        }),
      },
      validateFiles: (output) => {
        const jobs = jobsById(output);
        if (typeof jobs === "string") return jobs;
        const core = jobs.get("core");
        const tools = [
          "mcp__clack_scheduling__create_scheduled_message",
          "mcp__clack_history__find_sessions",
          "mcp__clack__list_repositories",
          "mcp__clack__submit_response",
        ];
        if (!sameList(core?.requiredTools, tools))
          return `unexpected requiredTools: ${JSON.stringify(core?.requiredTools)}`;
        const topics = ["clack:scheduling", "response-rendering", "clack:history"];
        if (!sameList(core?.attachedTopics, topics))
          return `unexpected attachedTopics: ${JSON.stringify(core?.attachedTopics)}`;
        if (core?.prompt !== "do something") return "other job fields must be kept";
        return null;
      },
    },
    {
      name: "user job: trivia, idler, google and media tools rewritten, topics created",
      inputFiles: {
        [CRON_JOBS]: JSON.stringify({
          jobs: [
            job("plugins", {
              requiredTools: [
                "mcp__trivia__get_ideas",
                "mcp__trivia__list_games",
                "mcp__trivia__override_answer",
                "mcp__trivia__find_previous_questions",
                "mcp__trivia__save_cheating",
                "mcp__idler__list_top_ideas",
                "mcp__idler__record_fire_outcome",
                "mcp__google__search_calendar",
                "mcp__google__search_gmail",
                "mcp__google__search_drive",
                "mcp__giphy__search_gifs",
                "mcp__tenor-gif__search",
                "mcp__gemini-image__generate_image",
                "mcp__geolocation__locate",
                "mcp__brave-image-search__search_images",
                "mcp__commons-image-search__search_images",
                "mcp__coverart-image-search__search_images",
                "mcp__tmdb-image-search__search_images",
              ],
            }),
          ],
        }),
      },
      validateFiles: (output) => {
        const jobs = jobsById(output);
        if (typeof jobs === "string") return jobs;
        const plugins = jobs.get("plugins");
        const tools = [
          "mcp__trivia_rounds__get_ideas",
          "mcp__trivia_play__list_games",
          "mcp__trivia_management__override_answer",
          "mcp__trivia__find_previous_questions",
          "mcp__trivia__save_cheating",
          "mcp__idler_ledger__list_top_ideas",
          "mcp__idler_ledger__record_fire_outcome",
          "mcp__google_calendar__search_calendar",
          "mcp__google_gmail__search_gmail",
          "mcp__google__search_drive",
          "mcp__giphy_gifs__search_gifs",
          "mcp__tenor-gif_gifs__search",
          "mcp__gemini-image_images__generate_image",
          "mcp__geolocation_lookup__locate",
          "mcp__brave-image-search_search__search_images",
          "mcp__commons-image-search_search__search_images",
          "mcp__coverart-image-search_search__search_images",
          "mcp__tmdb-image-search_search__search_images",
        ];
        if (!sameList(plugins?.requiredTools, tools))
          return `unexpected requiredTools: ${JSON.stringify(plugins?.requiredTools)}`;
        const topics = [
          "trivia:rounds",
          "trivia:play",
          "trivia:management",
          "idler:ledger",
          "google:calendar",
          "google:gmail",
          "giphy:gifs",
          "tenor-gif:gifs",
          "gemini-image:images",
          "geolocation:lookup",
          "brave-image-search:search",
          "commons-image-search:search",
          "coverart-image-search:search",
          "tmdb-image-search:search",
        ];
        if (!sameList(plugins?.attachedTopics, topics))
          return `unexpected attachedTopics: ${JSON.stringify(plugins?.attachedTopics)}`;
        return null;
      },
    },
    {
      name: "user job: trivia tools rewritten to rounds (shared) and management (management-only)",
      inputFiles: {
        [CRON_JOBS]: JSON.stringify({
          jobs: [
            job("shared", {
              requiredTools: [
                "mcp__trivia__settle_question",
                "mcp__trivia__check_season_status",
                "mcp__trivia__end_season",
                "mcp__trivia__override_question",
              ],
            }),
          ],
        }),
      },
      validateFiles: (output) => {
        const jobs = jobsById(output);
        if (typeof jobs === "string") return jobs;
        const shared = jobs.get("shared");
        const tools = [
          "mcp__trivia_rounds__settle_question",
          "mcp__trivia_management__check_season_status",
          "mcp__trivia_rounds__end_season",
          "mcp__trivia_management__override_question",
        ];
        if (!sameList(shared?.requiredTools, tools))
          return `unexpected requiredTools: ${JSON.stringify(shared?.requiredTools)}`;
        if (!sameList(shared?.attachedTopics, ["trivia:rounds", "trivia:management"]))
          return `unexpected attachedTopics: ${JSON.stringify(shared?.attachedTopics)}`;
        return null;
      },
    },
    {
      name: "plugin-managed job is left untouched",
      inputFiles: {
        [CRON_JOBS]: JSON.stringify({
          jobs: [
            job("plugin-job", {
              pluginManaged: true,
              plugin: "trivia",
              requiredTools: ["mcp__trivia__get_ideas", "mcp__clack__create_scheduled_message"],
              attachedTopics: ["scheduling"],
            }),
          ],
        }),
      },
      validateFiles: (output) => {
        const jobs = jobsById(output);
        if (typeof jobs === "string") return jobs;
        const pluginJob = jobs.get("plugin-job");
        if (
          !sameList(pluginJob?.requiredTools, [
            "mcp__trivia__get_ideas",
            "mcp__clack__create_scheduled_message",
          ])
        )
          return "plugin-managed job requiredTools must be unchanged";
        if (!sameList(pluginJob?.attachedTopics, ["scheduling"]))
          return "plugin-managed job attachedTopics must be unchanged";
        return null;
      },
    },
    {
      name: "already migrated cron jobs are a no-op",
      inputFiles: {
        [CRON_JOBS]: JSON.stringify({
          jobs: [
            job("done", {
              requiredTools: [
                "mcp__clack_scheduling__create_scheduled_message",
                "mcp__trivia_rounds__get_ideas",
                "mcp__giphy_gifs__search_gifs",
              ],
              attachedTopics: ["clack:scheduling", "trivia:rounds", "giphy:gifs"],
            }),
            job("bare"),
          ],
        }),
      },
      validateFiles: (output) => {
        const jobs = jobsById(output);
        if (typeof jobs === "string") return jobs;
        const done = jobs.get("done");
        if (
          !sameList(done?.requiredTools, [
            "mcp__clack_scheduling__create_scheduled_message",
            "mcp__trivia_rounds__get_ideas",
            "mcp__giphy_gifs__search_gifs",
          ])
        )
          return `requiredTools changed: ${JSON.stringify(done?.requiredTools)}`;
        if (!sameList(done?.attachedTopics, ["clack:scheduling", "trivia:rounds", "giphy:gifs"]))
          return `attachedTopics changed: ${JSON.stringify(done?.attachedTopics)}`;
        if (jobs.get("bare")?.attachedTopics !== undefined)
          return "job without grouped tools must not gain attachedTopics";
        return null;
      },
    },
    {
      name: "config.json in a full data tree: mcpServers.scheduling removed",
      inputFiles: {
        [CONFIG]: JSON.stringify({
          mcpServers: { scheduling: { alwaysLoad: false, description: "Scheduling" } },
        }),
      },
      validateFiles: (output) => {
        const raw = output[CONFIG];
        if (!raw) return `${CONFIG} missing from output`;
        const parsed: { mcpServers?: { scheduling?: object } } = JSON.parse(raw);
        if (!parsed.mcpServers) return "mcpServers should be kept";
        if (parsed.mcpServers.scheduling) return "mcpServers.scheduling should be removed";
        return null;
      },
    },
    {
      name: "every instruction override moves to its group topic, with a backup",
      inputFiles: Object.fromEntries(MOVES.map((move) => [move.old, contentFor(move)])),
      additionalOutputPaths: MOVES.flatMap((move) => [move.next, move.old + BAK]),
      validateFiles: (output) => {
        for (const move of MOVES) {
          if (move.old in output) return `${move.old} should be deleted`;
          if (output[move.next] !== contentFor(move)) return `${move.next} missing or wrong`;
          if (output[move.old + BAK] !== contentFor(move)) return `${move.old}${BAK} missing`;
        }
        return null;
      },
    },
    {
      name: "destination already exists: both files are left in place, no backup",
      inputFiles: {
        [MOVES[2].old]: "old admin override\n",
        [MOVES[2].next]: "new admin override\n",
      },
      additionalOutputPaths: [MOVES[2].old + BAK],
      validateFiles: (output) => {
        if (output[MOVES[2].old] !== "old admin override\n") return "old file must be kept";
        if (output[MOVES[2].next] !== "new admin override\n") return "destination must be kept";
        if (MOVES[2].old + BAK in output) return "no backup should be written";
        return null;
      },
    },
    {
      name: "already moved overrides are a no-op",
      inputFiles: {
        [MOVES[0].next]: "moved\n",
        [MOVES[0].old + BAK]: "moved\n",
      },
      validateFiles: (output) => {
        if (output[MOVES[0].next] !== "moved\n") return "moved file must be kept";
        if (output[MOVES[0].old + BAK] !== "moved\n") return "backup must be kept";
        if (MOVES[0].old in output) return "old file must not reappear";
        return null;
      },
    },
  ],
};
