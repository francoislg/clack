import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { App } from "@slack/bolt";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { McpServerManager } from "../claude/mcpServerManager.js";
import type { Config } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { getLoadedPluginIntegrations, getLoadedPlugins } from "../plugins-core/state.js";
import type { SessionContext } from "../sessions.js";
import { notifyOwnerBatch } from "../slack/ownerDm.js";
import { buildQueryContext } from "./context.js";
import { CORE_TOOL_GROUPS, coreGroupPublicName } from "./coreToolGroups.js";
import { checkInlineBudget } from "./inlineBudgetCheck.js";
import { everyConnectionFeatureAccess } from "./pluginConnectionGate.js";
import { buildClackTools } from "./server.js";

export interface ToolServer {
  name: string;
  server: McpSdkServerConfigWithInstance;
}

export interface UnlistableToolServer {
  name: string;
  error: string;
}

function checkSession(): SessionContext {
  return {
    sessionId: "served-tools-check",
    channelId: "served-tools-check",
    messageTs: "0",
    threadTs: "0",
    userId: "served-tools-check",
    trigger: { type: "mentions", userId: "served-tools-check", messageTs: "0", messageText: "" },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: 0,
    createdAt: 0,
  };
}

/** Full names of every loaded plugin's cron tool groups. */
function cronGroupNames(): string[] {
  return getLoadedPlugins().results.flatMap((plugin) =>
    plugin.mcpServers.filter((spec) => spec.kind === "cron").map((spec) => spec.fullName),
  );
}

/**
 * Every tool server an owner query session can reach under `config`: the ones it starts with
 * (core `clack`, each plugin's inline server), every core `clack_<key>` group server and every
 * cron plugin group (both pre-attached), plus every on-demand plugin server, which only an
 * `attach_integration` call ever lists. Connection-gated tools are included, as in a DM where every connection
 * feature is usable.
 */
export function collectToolServers(
  config: Config,
  slackClient: App["client"] | undefined,
): ToolServer[] {
  const mcpManager = new McpServerManager({}, {});
  const built = buildClackTools(
    buildQueryContext({
      userId: "served-tools-check",
      role: "owner",
      session: checkSession(),
      config,
      changesWorkflowEnabled: config.changesWorkflow?.enabled ?? false,
      cronUserSchedules: config.cron?.userSchedules ?? false,
      slackClient,
      mcpManager,
      preAttachedTopics: [
        ...CORE_TOOL_GROUPS.map((group) => coreGroupPublicName(group.key)),
        ...cronGroupNames(),
      ],
      connectionAccess: everyConnectionFeatureAccess(
        "served-tools-check",
        getLoadedPlugins().results,
      ),
    }),
  );

  const servers = Object.entries(built.mcpServers).map(([name, server]) => ({ name, server }));
  for (const { name } of getLoadedPluginIntegrations()) {
    const server = mcpManager.getIntegrationServer(name);
    if (server?.type !== "sdk" || servers.some((s) => s.server === server)) continue;
    servers.push({ name, server });
  }
  return servers;
}

/** Lists a server's tools through the Agent SDK's own MCP server, as a session does. */
export async function listServedTools(server: McpSdkServerConfigWithInstance): Promise<Tool[]> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(serverTransport);
  const client = new Client({ name: "served-tools-check", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
  }
}

async function listTools(server: McpSdkServerConfigWithInstance): Promise<void> {
  await listServedTools(server);
}

/**
 * Lists each server through the Agent SDK's own MCP server, as a session does. A server whose
 * listing fails shows Claude none of its tools. A single tool whose input schema can't convert
 * to JSON Schema doesn't fail the listing: the SDK leaves it out with a process warning, which
 * `droppedToolWarnings.ts` reports.
 */
export async function findUnlistableToolServers(
  servers: ToolServer[],
  list: (server: McpSdkServerConfigWithInstance) => Promise<void> = listTools,
): Promise<UnlistableToolServer[]> {
  const failures: UnlistableToolServer[] = [];
  for (const { name, server } of servers) {
    try {
      await list(server);
    } catch (error) {
      failures.push({ name, error: errorMessage(error) });
    }
  }
  return failures;
}

/** Logs each failure and DMs the owner once about all of them. Best-effort — it never throws. */
export async function reportUnlistableToolServers(
  failures: UnlistableToolServer[],
  notify: typeof notifyOwnerBatch = notifyOwnerBatch,
): Promise<void> {
  if (failures.length === 0) return;
  for (const { name, error } of failures) {
    logger.error(
      `Tool server "${name}" cannot list its tools — Claude sees none of them: ${error}`,
    );
  }
  await notify(
    failures.map(({ name, error }) => ({ server: name, error })),
    {
      titleKey: "tools.unlistable.dm_title",
      entryKey: "tools.unlistable.dm_entry",
      footerKey: "tools.unlistable.dm_footer",
    },
  );
}

/**
 * Boot / soft-restart guard: lists every tool server under the live config and reports the
 * ones that can't list, then measures the inline tool schemas and baseline instructions
 * against their budgets and reports any overrun in one owner DM. Warns rather than blocks — one broken
 * plugin tool must not take the bot down. It never throws, and returns the failures for the caller's own summary.
 */
export async function checkServedToolServers(
  config: Config,
  slackClient: App["client"] | undefined,
): Promise<UnlistableToolServer[]> {
  try {
    const servers = collectToolServers(config, slackClient);
    const failures = await findUnlistableToolServers(servers);
    await reportUnlistableToolServers(failures);
    try {
      await checkInlineBudget(config, servers, listServedTools);
    } catch (error) {
      logger.warn(`served-tools-check: inline budget check failed: ${errorMessage(error)}`);
    }
    return failures;
  } catch (error) {
    logger.warn(`served-tools-check: failed: ${errorMessage(error)}`);
    return [];
  }
}
