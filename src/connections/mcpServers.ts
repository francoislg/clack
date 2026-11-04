/**
 * Connection-bound MCP servers: `data/mcp.json` remote servers that hold no credential and act
 * with the turn requester's own access token for one connection feature.
 */

import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import type { McpServerRegistry } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { scrub } from "../secretRedaction.js";
import { getConnectionMcpServers, withConnectionToken, type ConnectionMcpServer } from "../mcp.js";
import { isApiHostUrl } from "./apiHosts.js";
import type { ChildSelection } from "./featureChildren.js";
import { getFeature, getProvider } from "./registry.js";
import { getAccessToken } from "./tokens.js";

/** A connection-bound server whose feature is registered and whose URL its provider allows. */
export interface ConnectionServer {
  name: string;
  /** Feature id `<plugin>:<feature>`. */
  feature: string;
  provider: string;
  server: ConnectionMcpServer;
}

export type ConnectionServerConfig =
  | { ok: true; config: McpServerConfig; expiresAt: number }
  | { ok: false; error: string };

/** Entries already reported unavailable; a reload of `mcp.json` yields new entries, reported again. */
const reported = new WeakSet<ConnectionMcpServer>();

function reportUnavailable(name: string, server: ConnectionMcpServer, reason: string): void {
  if (reported.has(server)) return;
  reported.add(server);
  logger.warn(scrub(`[connections] MCP server "${name}" is unavailable: ${reason}`));
}

function checkTarget(name: string, server: ConnectionMcpServer): ConnectionServer | undefined {
  const feature = getFeature(server.feature);
  if (!feature) {
    reportUnavailable(name, server, `feature "${server.feature}" is not registered`);
    return undefined;
  }
  const apiHosts = getProvider(feature.provider)?.spec.apiHosts ?? [];
  if (!isApiHostUrl(server.config.url, apiHosts)) {
    reportUnavailable(
      name,
      server,
      `its URL must be https on the default port (no explicit port) and its host one of provider "${feature.provider}" apiHosts`,
    );
    return undefined;
  }
  return { name, feature: server.feature, provider: feature.provider, server };
}

/** Whether `mcp.json` declares `name` as connection-bound, whatever its target's validity. */
export function isConnectionServer(name: string): boolean {
  return name in getConnectionMcpServers();
}

/** The connection-bound server `name` when its target is valid; logs an invalid one once per load. */
export function resolveConnectionServer(name: string): ConnectionServer | undefined {
  const server = getConnectionMcpServers()[name];
  return server ? checkTarget(name, server) : undefined;
}

/** Every connection-bound server with a valid target. */
export function listConnectionServers(): ConnectionServer[] {
  return Object.entries(getConnectionMcpServers()).flatMap(([name, server]) => {
    const resolved = checkTarget(name, server);
    return resolved ? [resolved] : [];
  });
}

/** The feature ids the valid connection-bound servers act with. */
export function connectionServerFeatureIds(): Set<string> {
  return new Set(listConnectionServers().map((server) => server.feature));
}

/** The connection-bound servers a turn can attach: valid target and a feature usable this turn. */
export function attachableConnectionServers(
  usableFeatures: ReadonlySet<string>,
): ConnectionServer[] {
  return listConnectionServers().filter((server) => usableFeatures.has(server.feature));
}

/** `registry` without the connection-bound servers this turn can't attach. */
export function registryForTurn(
  registry: McpServerRegistry,
  usableFeatures: ReadonlySet<string>,
): McpServerRegistry {
  const declared = getConnectionMcpServers();
  const attachable = new Set(attachableConnectionServers(usableFeatures).map((s) => s.name));
  return Object.fromEntries(
    Object.entries(registry).filter(([name]) => !(name in declared) || attachable.has(name)),
  );
}

/**
 * The server's config carrying `userId`'s fresh access token, with that token's expiry. Unless
 * `children` is absent or `"all"`, the config's URL carries the feature's declared children query
 * parameter listing `children`.
 */
export async function connectionServerConfig(
  server: ConnectionServer,
  userId: string,
  children?: ChildSelection,
): Promise<ConnectionServerConfig> {
  let result: Awaited<ReturnType<typeof getAccessToken>>;
  try {
    result = await getAccessToken(userId, server.provider);
  } catch (error) {
    return { ok: false, error: `could not get an access token: ${errorMessage(error)}` };
  }
  if (!result.ok) {
    return {
      ok: false,
      error: `the ${server.provider} connection is ${result.reason === "expired" ? "expired" : "missing"}`,
    };
  }
  const config = withConnectionToken(server.server.config, result.token);
  if (children === undefined || children === "all") {
    return { ok: true, config, expiresAt: result.expiresAt };
  }
  const queryParam = getFeature(server.feature)?.children?.mcpQueryParam;
  if (queryParam === undefined || !("url" in config)) {
    return { ok: true, config, expiresAt: result.expiresAt };
  }
  if (children.size === 0) {
    return { ok: false, error: "no part of the feature is usable this turn" };
  }
  let url: string;
  try {
    url = withQueryParam(config.url, queryParam, [...children]);
  } catch (error) {
    return { ok: false, error: `invalid server URL: ${errorMessage(error)}` };
  }
  return { ok: true, config: { ...config, url }, expiresAt: result.expiresAt };
}

/** `url` with its `name` query parameter set to `values` joined by a literal comma. */
function withQueryParam(url: string, name: string, values: readonly string[]): string {
  const parsed = new URL(url);
  parsed.searchParams.delete(name);
  const existing = parsed.searchParams.toString();
  const param = `${encodeURIComponent(name)}=${values.map((value) => encodeURIComponent(value)).join(",")}`;
  parsed.search = existing ? `${existing}&${param}` : param;
  return parsed.toString();
}
