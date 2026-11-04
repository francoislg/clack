/**
 * Discovery of a connection feature's children from its bound MCP server's `tools/list` `_meta`.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { withConnectionToken } from "../mcp.js";
import { scrub } from "../secretRedaction.js";
import { saveFeatureChildren, type FeatureChild } from "./featureChildren.js";
import { listConnectionServers, type ConnectionServer } from "./mcpServers.js";
import { keyZod, listFeatures, type RegisteredFeature } from "./registry.js";
import type { ConnectionGrant } from "./store.js";

const DISCOVERY_TIMEOUT_MS = 15_000;

/** The string value `meta[name]`, or undefined when `meta` is not an object or the value is no string. */
function metaString(meta: unknown, name: string): string | undefined {
  if (typeof meta !== "object" || meta === null) return undefined;
  const value: unknown = Object.getOwnPropertyDescriptor(meta, name)?.value;
  return typeof value === "string" ? value : undefined;
}

async function listAllTools(server: ConnectionServer, accessToken: string): Promise<Tool[]> {
  const resolved = withConnectionToken(server.server.config, accessToken);
  if (resolved.type !== "http") return [];
  const transport = new StreamableHTTPClientTransport(new URL(resolved.url), {
    requestInit: { headers: resolved.headers ?? {} },
  });
  const client = new Client({ name: "clack-feature-children", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: DISCOVERY_TIMEOUT_MS });
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor === undefined ? {} : { cursor }, {
        timeout: DISCOVERY_TIMEOUT_MS,
      });
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return tools;
  } finally {
    await client.close().catch(() => undefined);
  }
}

function childrenOf(feature: RegisteredFeature, tools: readonly Tool[]): FeatureChild[] {
  const spec = feature.children;
  if (!spec) return [];
  const metaKey = spec.mcpMeta.key;
  const children = new Map<string, FeatureChild>();
  for (const tool of tools) {
    const parsed = keyZod.safeParse(metaString(tool._meta, metaKey));
    if (!parsed.success) {
      logger.warn(
        `[connections] Tool "${tool.name}" of feature "${feature.id}" has no valid "${metaKey}" in its _meta; it adds no child`,
      );
      continue;
    }
    const key = parsed.data;
    if (children.has(key)) continue;
    const label = metaString(tool._meta, spec.mcpMeta.label);
    children.set(key, {
      key,
      label: label !== undefined && label.length > 0 ? label : key,
      description: metaString(tool._meta, spec.mcpMeta.description) ?? "",
    });
  }
  return [...children.values()];
}

async function discoverOne(
  feature: RegisteredFeature,
  server: ConnectionServer,
  accessToken: string,
): Promise<void> {
  const spec = feature.children;
  if (!spec) return;
  if (server.server.config.type !== "http") {
    logger.warn(
      `[connections] Discovery for feature "${feature.id}" supports only http servers; skipping`,
    );
    return;
  }
  try {
    const children = childrenOf(feature, await listAllTools(server, accessToken));
    if (children.length === 0) {
      logger.warn(
        `[connections] Discovery for feature "${feature.id}" found no tool with a valid "${spec.mcpMeta.key}"; keeping its earlier children`,
      );
      return;
    }
    if (!(await saveFeatureChildren(feature.id, children))) return;
    logger.info(`[connections] Discovered ${children.length} children for feature "${feature.id}"`);
  } catch (error) {
    logger.warn(
      scrub(
        `[connections] Discovery for feature "${feature.id}" failed: ${errorMessage(error)}; keeping its earlier children`,
      ),
    );
  }
}

/**
 * After a successful Connect, lists each granted children-declaring feature's bound server's
 * tools with the new token and stores the feature's children. Never throws.
 */
export async function discoverFeatureChildren(
  providerKey: string,
  grant: ConnectionGrant,
  accessToken: string,
): Promise<void> {
  try {
    const servers = listConnectionServers();
    const work = listFeatures(providerKey).flatMap((feature) => {
      if (!feature.children || !grant.features.includes(feature.id)) return [];
      const server = servers.find((candidate) => candidate.feature === feature.id);
      return server ? [discoverOne(feature, server, accessToken)] : [];
    });
    await Promise.allSettled(work);
  } catch (error) {
    logger.warn(scrub(`[connections] Feature children discovery failed: ${errorMessage(error)}`));
  }
}
