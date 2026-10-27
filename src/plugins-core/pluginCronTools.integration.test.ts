import { describe, it, beforeAll, afterAll, vi } from "vitest";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config.js";
import { validateConfig } from "../configZod.js";
import type { CreateCronJobParams } from "../cronJobs.js";
import type { ClackSdkDeps } from "../plugins-sdk/sdk.js";
import type { SessionContext } from "../sessions.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { buildQueryContext } from "../tools/context.js";
import { coreToolFullName } from "../tools/coreToolGroups.js";
import { buildClackTools } from "../tools/server.js";
import { BUILTIN_PLUGINS, loadPlugins, type LoadedPlugins } from "./registry.js";
import { setLoadedPlugins } from "./state.js";
import { DEFAULT_CONFIG as IDLER_DEFAULT_CONFIG } from "../plugins/idler/config.js";
import { DEFAULT_CONFIG as CASUAL_TALK_DEFAULT_CONFIG } from "../plugins/casual-talk/config.js";
import { FIXTURE_GAMES } from "../plugins/trivia/testHelpers.js";

// Every bundled plugin's cron specs, reconciled for real from a representative config, must
// fire with every tool they require and none of the admin-only tools. The tool list is
// assembled the way a fired plugin cron turn assembles it: the spec's tier (member by
// default), the plugin as acting owner, no requester.

const CRON_PLUGINS = ["trivia", "idler", "casual-talk"];
const FORBIDDEN_TOOLS = ["admin_set_env", "admin_write_file", "propose_config_update"];

function cronConfig(): Config {
  return validateConfig(
    { repositories: [], changesWorkflow: { enabled: true } },
    { botToken: "xoxb-test", appToken: "xapp-test", signingSecret: "test-signing-secret" },
  );
}

function scheduledSession(channelId: string): SessionContext {
  return {
    sessionId: "plugin-cron-tools",
    channelId,
    messageTs: "1111.2222",
    threadTs: "1111.2222",
    userId: "U_TEST",
    triggerType: "scheduled",
    trigger: { type: "scheduled", prompt: "cron" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: 0,
    createdAt: 0,
  };
}

async function writePluginConfig(dir: string, plugin: string, config: unknown): Promise<void> {
  await mkdir(join(dir, plugin), { recursive: true });
  await writeFile(join(dir, plugin, "config.json"), JSON.stringify(config));
}

describe("bundled plugin cron specs — tool assembly at their tier", () => {
  let pluginsDir: string;
  let plugins: LoadedPlugins;
  const createJob = vi.fn<NonNullable<ClackSdkDeps["createJob"]>>();

  function specsOf(plugin: string): CreateCronJobParams[] {
    return createJob.mock.calls.map(([params]) => params).filter((p) => p.plugin === plugin);
  }

  beforeAll(async () => {
    pluginsDir = await mkdtemp(join(tmpdir(), "plugin-cron-tools-"));
    await writePluginConfig(pluginsDir, "trivia", {
      seasons: { enabled: true, prompt: "A season of trivia." },
      games: [{ ...FIXTURE_GAMES[0], prepCron: "30 8 * * 1-5", lockCron: "0 14 * * 1-5" }],
    });
    await writePluginConfig(pluginsDir, "idler", {
      ...IDLER_DEFAULT_CONFIG,
      enabled: true,
      repoAllowlist: ["my-repo"],
      reporting: { channel: "C123", tickUpdates: "none", summary: true },
    });
    await writePluginConfig(pluginsDir, "casual-talk", {
      ...CASUAL_TALK_DEFAULT_CONFIG,
      enabled: true,
      channels: ["C456"],
    });

    createJob.mockImplementation(async (params) => ({
      id: `job-${createJob.mock.calls.length}`,
      cronExpression: params.cronExpression,
      prompt: params.prompt,
      createdBy: params.createdBy,
      createdAt: new Date(0).toISOString(),
      enabled: true,
      timezone: params.timezone,
    }));
    plugins = await loadPlugins(
      Object.keys(BUILTIN_PLUGINS),
      {
        getSlackClient: () => null,
        findByPluginOwner: vi
          .fn<NonNullable<ClackSdkDeps["findByPluginOwner"]>>()
          .mockResolvedValue([]),
        createJob,
        updateJob: vi.fn<NonNullable<ClackSdkDeps["updateJob"]>>(),
        deleteJob: vi.fn<NonNullable<ClackSdkDeps["deleteJob"]>>(),
        registerDelayedBootHandler:
          vi.fn<NonNullable<ClackSdkDeps["registerDelayedBootHandler"]>>(),
        computeMissedRuns: vi
          .fn<NonNullable<ClackSdkDeps["computeMissedRuns"]>>()
          .mockReturnValue([]),
      },
      pluginsDir,
    );
    setLoadedPlugins(plugins);
  });

  afterAll(async () => {
    for (const result of plugins?.results ?? []) {
      for (const watcher of result.watchers ?? []) watcher.close();
    }
    setLoadedPlugins({ results: [] });
    await rm(pluginsDir, { recursive: true, force: true });
  });

  it("loads the cron plugins without errors", () => {
    for (const name of CRON_PLUGINS) {
      const result = plugins.results.find((r) => r.name === name);
      assert.ok(result, `plugin ${name} loaded`);
      assert.deepEqual(result.errors, [], `plugin ${name} reported errors`);
    }
  });

  it.each(CRON_PLUGINS)("reconciles at least one spec for %s", (plugin) => {
    assert.ok(specsOf(plugin).length > 0, `${plugin} reconciled no cron specs`);
  });

  it.each(CRON_PLUGINS)("assembles every required tool and no admin tool for %s", (plugin) => {
    const slackClient = createSlackClientMock();
    const config = cronConfig();
    const problems: string[] = [];
    for (const spec of specsOf(plugin)) {
      const { toolNames } = buildClackTools(
        buildQueryContext({
          userId: "U_TEST",
          role: spec.role ?? "member",
          pluginActor: plugin,
          noRequester: true,
          session: scheduledSession(spec.channel ?? "C_TEST"),
          config,
          changesWorkflowEnabled: true,
          slackClient,
          requiredTools: spec.requiredTools,
          submitResponseMode: spec.submitResponseMode,
          preAttachedTopics: spec.attachedTopics ?? [],
        }),
      );
      const fullNames = new Set(
        toolNames.map((name) => (name.startsWith("mcp__") ? name : coreToolFullName(name))),
      );
      for (const required of spec.requiredTools ?? []) {
        if (!fullNames.has(required)) problems.push(`${spec.specKey}: missing ${required}`);
      }
      for (const forbidden of FORBIDDEN_TOOLS) {
        if (toolNames.includes(forbidden)) problems.push(`${spec.specKey}: exposes ${forbidden}`);
      }

      const systemTools = buildClackTools(
        buildQueryContext({
          userId: "U_TEST",
          role: "system",
          noRequester: true,
          session: scheduledSession(spec.channel ?? "C_TEST"),
          config,
          changesWorkflowEnabled: true,
          slackClient,
          submitResponseMode: spec.submitResponseMode,
          preAttachedTopics: spec.attachedTopics ?? [],
        }),
      ).toolNames.filter((name) => !name.startsWith("mcp__"));
      for (const core of systemTools) {
        const named = new RegExp(`\\b${core}\\b`).test(spec.prompt);
        if (named && !fullNames.has(coreToolFullName(core))) {
          problems.push(`${spec.specKey}: prompt names ${core}, absent at its tier`);
        }
      }
    }
    assert.deepEqual(problems, []);
  });
});
