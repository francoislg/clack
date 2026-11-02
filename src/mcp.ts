import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { execSync } from "child_process";
import type {
  McpHttpServerConfig,
  McpSSEServerConfig,
  McpServerConfig,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { getInstallationToken } from "./github.js";
import { RESPONSE_RENDERING_TOPIC } from "./claude/builtinTopics.js";
import { CORE_TOOL_GROUPS, coreGroupPublicName } from "./tools/coreToolGroups.js";
import { logger } from "./logger.js";
import type { McpServerRegistry } from "./config.js";
import { meetsMinimumRole } from "./permissions.js";
import type { UserRole } from "./roles.js";
import { defaultMcpCredentialGuard, type McpCredentialGuard } from "./mcpCredentialCheck.js";
import { errorMessage } from "./errors.js";
import { resolveSidecarPlaceholder } from "./sidecars/urls.js";
import {
  buildGithubMcpEntry,
  DEFAULT_GITHUB_REGISTRY_ENTRY as GITHUB_DEFAULT_REGISTRY,
  isGitHubAutoInjectable,
  resetGithubCache,
} from "./mcpGithub.js";
import {
  getPinnedEntriesCache,
  parseStdioEntry,
  pinnedNames,
  recordPinnedEntries,
  resetPinnedState,
  type PinnedEntry,
  type StdioMcpEntry,
} from "./mcpPinned.js";

// ============================================================================
// Dependency Injection
// ============================================================================

interface ExecSyncOptions {
  stdio?: string | NodeJS.WriteStream[];
}

export interface McpDeps {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, options: BufferEncoding) => string;
  execSync: (cmd: string, opts: ExecSyncOptions) => Buffer;
  getInstallationToken: () => Promise<{
    token: string;
    permissions: Record<string, string>;
    expiresAt: Date;
  }>;
  /** Vets each stdio server against the protected directories. Defaults to the real check. */
  credentialGuard?: McpCredentialGuard;
}

export const defaultMcpDeps: McpDeps = {
  existsSync,
  readFileSync,
  execSync,
  getInstallationToken,
};

function getMcpConfigPath(): string {
  return join(process.cwd(), "data", "mcp.json");
}

export interface McpRemoteConfig {
  type: "sse" | "http";
  url: string;
  headers?: Record<string, string>;
  connection?: string;
  redactResults?: boolean;
}

const remoteEntrySchema = z.object({
  type: z.enum(["sse", "http"]),
  url: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  connection: z
    .string()
    .regex(/^[a-z0-9-]+:[a-z0-9-]+$/, "connection must be `<plugin>:<feature>`")
    .optional(),
  redactResults: z.boolean().optional(),
});

function parseRemoteEntry(name: string, entry: unknown): z.infer<typeof remoteEntrySchema> {
  const parsed = remoteEntrySchema.safeParse(entry);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`MCP '${name}' is invalid: ${issues}`);
  }
  return parsed.data;
}

/** A remote mcp.json server that acts with the requester's own connection token. */
export interface ConnectionMcpServer {
  /** Feature id `<plugin>:<feature>`. */
  feature: string;
  /** Headers keep `${CLACK_CONNECTION_TOKEN}` literal. */
  config: McpHttpServerConfig | McpSSEServerConfig;
  redactResults: boolean;
}

export type McpServerEntry = StdioMcpEntry | McpRemoteConfig;

export interface McpConfig {
  mcpServers?: Record<string, McpServerEntry>;
}

export function isRemoteEntry(entry: McpServerEntry): entry is McpRemoteConfig {
  return entry.type === "sse" || entry.type === "http";
}

// Re-export types/constants that other modules import from mcp.ts.
export type { PinnedEntry } from "./mcpPinned.js";
export const DEFAULT_GITHUB_REGISTRY_ENTRY = GITHUB_DEFAULT_REGISTRY;

// Cache the static MCP config from mcp.json (parsed once).
// Holds spawn configs for legacy-shape entries and, after install, the resolved
// node-binary spawn configs for pinned entries (set via setPinnedSpawnConfig).
let cachedStaticServers: Record<string, McpServerConfig> | undefined;
let staticConfigLoaded = false;
// Names of mcp.json servers the credential guard refused on the last load.
let refusedServers = new Set<string>();
// Connection-bound remote servers; never part of cachedStaticServers.
let cachedConnectionServers: Record<string, ConnectionMcpServer> = {};

/**
 * Load and cache the static MCP server config from data/mcp.json.
 * This is parsed once and reused.
 */
function loadStaticMcpConfig(
  deps: McpDeps = defaultMcpDeps,
): Record<string, McpServerConfig> | undefined {
  if (staticConfigLoaded) {
    return cachedStaticServers;
  }

  // A validation error leaves the cache unloaded, so every later call re-reads the file and
  // throws again until it is fixed.
  try {
    const servers = readStaticMcpConfig(deps);
    staticConfigLoaded = true;
    return servers;
  } catch (error) {
    cachedStaticServers = undefined;
    cachedConnectionServers = {};
    staticConfigLoaded = false;
    throw error;
  }
}

/** Validate a remote mcp.json entry into a direct server config or a connection-bound server. */
function resolveRemoteMcpEntry(
  name: string,
  server: McpRemoteConfig,
):
  | { kind: "direct"; config: ConnectionMcpServer["config"] }
  | { kind: "connection"; server: ConnectionMcpServer } {
  const remote = parseRemoteEntry(name, server);
  const usesToken = Object.values(remote.headers ?? {}).some((v) => v.includes(CONNECTION_TOKEN));
  if (remote.connection !== undefined) {
    assertOnlyConnectionToken(name, [remote.url, ...Object.values(remote.headers ?? {})]);
  }
  const fields = {
    url: remote.connection === undefined ? substituteSidecarUrls(name, remote.url) : remote.url,
    headers:
      remote.connection === undefined ? substituteEnvVars(name, remote.headers) : remote.headers,
  };
  const remoteConfig: ConnectionMcpServer["config"] =
    remote.type === "http" ? { type: "http", ...fields } : { type: "sse", ...fields };
  if (remote.connection === undefined) {
    if (usesToken) {
      throw new Error(
        `MCP '${name}' references \${${CONNECTION_TOKEN_PLACEHOLDER}} without a \`connection\``,
      );
    }
    return { kind: "direct", config: remoteConfig };
  }
  return {
    kind: "connection",
    server: {
      feature: remote.connection,
      config: remoteConfig,
      redactResults: remote.redactResults ?? true,
    },
  };
}

function readStaticMcpConfig(deps: McpDeps): Record<string, McpServerConfig> | undefined {
  if (!deps.existsSync(getMcpConfigPath())) {
    logger.debug("No MCP configuration found at data/mcp.json");
    return undefined;
  }

  let config: McpConfig;
  try {
    const raw = deps.readFileSync(getMcpConfigPath(), "utf-8");
    config = JSON.parse(raw);
  } catch (error) {
    logger.error("Failed to load MCP configuration:", error);
    return undefined;
  }

  if (!config.mcpServers || Object.keys(config.mcpServers).length === 0) {
    logger.debug("MCP config file exists but has no servers configured");
    return undefined;
  }

  // Validation errors (partial pin, missing command) propagate to the caller —
  // boot must fail fast on a misconfigured mcp.json, unlike a parse/IO error
  // (handled above) which keeps the bot running without external MCPs.
  const guard = deps.credentialGuard ?? defaultMcpCredentialGuard;
  const result: Record<string, McpServerConfig> = {};
  const pinned: Record<string, PinnedEntry> = {};
  const connectionServers: Record<string, ConnectionMcpServer> = {};
  for (const [name, server] of Object.entries(config.mcpServers)) {
    if (isRemoteEntry(server)) {
      const resolved = resolveRemoteMcpEntry(name, server);
      const remoteConfig = resolved.kind === "direct" ? resolved.config : resolved.server.config;
      const remoteVerdict = guard.checkRemote({
        url: remoteConfig.url,
        headers: remoteConfig.headers,
      });
      if (remoteVerdict.refused) {
        refusedServers.add(name);
        guard.report(name, remoteVerdict.reason);
        continue;
      }
      if (resolved.kind === "direct") result[name] = resolved.config;
      else connectionServers[name] = resolved.server;
      continue;
    }

    if ("connection" in server) {
      throw new Error(`MCP '${name}' declares \`connection\` on a stdio server`);
    }

    const parsed = parseStdioEntry(name, server, (env) => substituteEnvVars(name, env));
    const spawnSpec =
      parsed.kind === "pinned" ? parsed.entry : "command" in parsed.config ? parsed.config : {};
    const verdict = guard.check(spawnSpec);
    if (verdict.refused) {
      refusedServers.add(name);
      guard.report(name, verdict.reason);
      continue;
    }
    if (parsed.kind === "pinned") {
      pinned[name] = parsed.entry;
    } else {
      result[name] = parsed.config;
    }
  }

  cachedStaticServers = result;
  cachedConnectionServers = connectionServers;
  recordPinnedEntries(pinned);
  logger.debug(
    `Loaded MCP config: ${[...Object.keys(result), ...Object.keys(pinned), ...Object.keys(connectionServers)].join(", ")}`,
  );
  return result;
}

/**
 * Loads MCP server configurations from data/mcp.json and optionally
 * auto-injects a GitHub MCP server from GitHub App credentials.
 *
 * Static config from mcp.json is cached. The GitHub MCP entry is rebuilt
 * per call to ensure a fresh token.
 */
export async function loadMcpServers(
  deps: McpDeps = defaultMcpDeps,
): Promise<Record<string, McpServerConfig> | undefined> {
  const staticServers = loadStaticMcpConfig(deps);
  flushCredentialNotices(deps);

  // Skip auto-inject if the operator explicitly configured github in mcp.json.
  const hasManualGitHub = staticServers && "github" in staticServers;
  if (hasManualGitHub) return staticServers;

  const githubEntry = await buildGithubMcpEntry(deps);
  if (!githubEntry) return staticServers;

  return { ...staticServers, github: githubEntry };
}

/** Send any queued refused-server owner DMs; they wait until the Slack client exists. */
function flushCredentialNotices(deps: McpDeps): void {
  const guard = deps.credentialGuard ?? defaultMcpCredentialGuard;
  guard.flushNotices().catch((error: unknown) => {
    logger.warn("Failed to flush refused MCP server notices:", error);
  });
}

/**
 * Load a single MCP server's config by name. Used by `attach_integration` to
 * materialize one server on demand without pulling in every other server.
 *
 * For `github`: honors an explicit `mcp.json` entry if present, otherwise falls
 * back to the auto-inject path (minting a fresh GitHub App token).
 * For all other names: returns the entry from `mcp.json` or undefined if absent.
 */
export async function loadMcpServer(
  name: string,
  deps: McpDeps = defaultMcpDeps,
): Promise<McpServerConfig | undefined> {
  flushCredentialNotices(deps);
  if (name === "github") {
    const staticServers = loadStaticMcpConfig(deps);
    if (staticServers && "github" in staticServers) return staticServers.github;
    return buildGithubMcpEntry(deps);
  }

  const staticServers = loadStaticMcpConfig(deps);
  return staticServers?.[name];
}

/**
 * Load the subset of MCP servers that should be attached at session start —
 * every server whose registry entry has `alwaysLoad: true`. Servers tagged
 * `alwaysLoad: false` (or absent from the registry) are not included; callers
 * must attach them dynamically via `attach_integration`.
 *
 * Returns undefined when no servers qualify (e.g., empty registry, all lazy).
 */
export async function loadAlwaysOnMcpServers(
  registry: McpServerRegistry,
  deps: McpDeps = defaultMcpDeps,
): Promise<Record<string, McpServerConfig> | undefined> {
  const allServers = await loadMcpServers(deps);
  if (!allServers) return undefined;

  const result: Record<string, McpServerConfig> = {};
  for (const [name, cfg] of Object.entries(allServers)) {
    if (registry[name]?.alwaysLoad) {
      result[name] = cfg;
    }
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Returns the names of configured MCP servers (without loading/connecting).
 * Uses only the cached static config (synchronous). Includes pinned entries
 * even before their install has resolved — the registry needs to know about
 * them for catalog/Home-tab purposes.
 */
export function getConfiguredMcpServerNames(deps: McpDeps = defaultMcpDeps): string[] {
  const servers = loadStaticMcpConfig(deps);
  const names = new Set<string>(servers ? Object.keys(servers) : []);
  for (const name of pinnedNames()) names.add(name);
  for (const name of Object.keys(cachedConnectionServers)) names.add(name);
  if (!names.has("github") && isGitHubAutoInjectable(deps)) names.add("github");
  return [...names];
}

/**
 * Reset all internal caches. Intended for testing only.
 */
export function resetMcpCache(): void {
  cachedStaticServers = undefined;
  staticConfigLoaded = false;
  refusedServers = new Set<string>();
  cachedConnectionServers = {};
  resetGithubCache();
  resetPinnedState();
}

/** The connection-bound remote servers declared in `data/mcp.json`. */
export function getConnectionMcpServers(
  deps: McpDeps = defaultMcpDeps,
): Readonly<Record<string, ConnectionMcpServer>> {
  loadStaticMcpConfig(deps);
  return cachedConnectionServers;
}

/** A copy of `config` with `${CLACK_CONNECTION_TOKEN}` in header values replaced by `token`. */
export function withConnectionToken(
  config: ConnectionMcpServer["config"],
  token: string,
): McpServerConfig {
  if (!config.headers) return { ...config };
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(config.headers)) {
    headers[key] = value.split(CONNECTION_TOKEN).join(token);
  }
  return { ...config, headers };
}

/**
 * Returns the pinned entries declared in `data/mcp.json` — those with both
 * `package` and `version` set. Result is populated after `loadStaticMcpConfig`
 * has run (typically the first MCP load call).
 */
export function getPinnedEntries(deps: McpDeps = defaultMcpDeps): Record<string, PinnedEntry> {
  loadStaticMcpConfig(deps);
  return getPinnedEntriesCache();
}

/**
 * Record a resolved spawn config for a pinned entry. Called by the boot-time
 * installer after `ensureInstalled` returns a bin path. Subsequent
 * `loadMcpServer(name)` calls will return this config.
 */
export function setPinnedSpawnConfig(name: string, config: McpServerConfig): void {
  if (refusedServers.has(name)) return;
  if (!cachedStaticServers) cachedStaticServers = {};
  cachedStaticServers[name] = config;
}

// ============================================================================
// Effective MCP registry (lazy loading)
// ============================================================================

/**
 * Placeholder description used for unmapped `mcp.json` servers. Shown in the catalog
 * (if we ever surface it) and intended to prompt the operator to fill in a real one.
 */
export const UNMAPPED_REGISTRY_DESCRIPTION =
  "(unmapped — add a description in config.json to enable lazy loading)";

/**
 * Built-in instructions-only catalog entry for the `response-rendering` topic. No MCP
 * server exists behind this name — attaching it injects the topic's instruction files
 * (Block Kit formatting, delivery-context actions, post_to composition) via
 * `attach_integration`'s instructions-only path. Interactive triggers pre-attach it
 * automatically; this entry lets scheduled fires self-attach when composing rich output.
 */
export const DEFAULT_RESPONSE_RENDERING_REGISTRY_ENTRY: {
  alwaysLoad: false;
  description: string;
} = {
  alwaysLoad: false,
  description:
    "Slack rendering guidance (guidance only, no tools) — Block Kit formatting rules, delivery-context action guidance, and post_to composition. Attach BEFORE composing a rich visible message (tables, cards, multi-block layouts) when it is not already loaded.",
};

export interface ResolveEffectiveRegistryInput {
  /** `config.mcpServers` as parsed from `data/config.json` — may be undefined or empty. */
  configRegistry?: McpServerRegistry;
  /** Names of servers declared in `data/mcp.json` (keys only). */
  mcpServerNames: string[];
  /** True when Clack auto-injects the GitHub MCP server (no explicit `mcp.json` entry). */
  githubAutoInjected: boolean;
  /** Plugin-declared catalog integrations (from `sdk.registerIntegration`). */
  pluginIntegrations?: ReadonlyArray<{
    name: string;
    description: string;
    alwaysLoad: boolean;
    pluginName: string;
  }>;
}

export interface ResolveEffectiveRegistryResult {
  /** Merged registry: config entries, plus synthetic entries for unmapped/auto-injected. */
  registry: McpServerRegistry;
  /** Names of MCP servers that had no explicit registry entry and got a synthetic fallback. */
  unmapped: string[];
}

/**
 * Merge the operator-supplied `config.mcpServers` with the actual MCP servers in play:
 *  - Every name in `mcpServerNames` that lacks a registry entry gets a synthetic
 *    `{ alwaysLoad: true, description: UNMAPPED_REGISTRY_DESCRIPTION }` entry added
 *    and is surfaced in `unmapped` so the caller can log a warning.
 *  - If GitHub is auto-injected and absent from the config registry, a default
 *    `DEFAULT_GITHUB_REGISTRY_ENTRY` is inserted (NOT reported as unmapped — it's
 *    a first-class feature, not a misconfig).
 *  - Each core tool group gets a built-in `clack:<key>` entry (`alwaysLoad: false`) unless the
 *    config maps that name.
 *  - A server the credential guard refused on the last `mcp.json` load is removed, even when
 *    `config.mcpServers` maps it, so `attach_integration` reports it as unknown.
 *  - Startup never fails from a missing registry entry; functionality is preserved
 *    because synthetic entries are `alwaysLoad: true` (legacy behavior parity).
 *
 * The internal `clack` MCP is NOT included in the returned registry — it's handled
 * as an always-on implicit server everywhere it's needed.
 */
export function resolveEffectiveRegistry(
  input: ResolveEffectiveRegistryInput,
): ResolveEffectiveRegistryResult {
  const { configRegistry, mcpServerNames, githubAutoInjected, pluginIntegrations } = input;
  const registry: McpServerRegistry = { ...configRegistry };
  const unmapped: string[] = [];

  // A server the credential guard refused is unknown everywhere, even when config.json maps it.
  for (const name of refusedServers) delete registry[name];

  for (const name of mcpServerNames) {
    if (!(name in registry)) {
      registry[name] = { alwaysLoad: true, description: UNMAPPED_REGISTRY_DESCRIPTION };
      unmapped.push(name);
    }
  }

  if (githubAutoInjected && !("github" in registry)) {
    registry.github = { ...GITHUB_DEFAULT_REGISTRY };
    // GitHub auto-inject is a first-class path — don't report as unmapped.
  }

  if (!(RESPONSE_RENDERING_TOPIC in registry)) {
    registry[RESPONSE_RENDERING_TOPIC] = { ...DEFAULT_RESPONSE_RENDERING_REGISTRY_ENTRY };
    // Built-in instructions-only topic — never reported as unmapped.
  }

  // Built-in core tool groups, attachable as `clack:<key>`; a config entry with the same name wins.
  for (const group of CORE_TOOL_GROUPS) {
    const name = coreGroupPublicName(group.key);
    if (!(name in registry)) {
      registry[name] = { alwaysLoad: false, description: group.description };
    }
  }

  for (const entry of pluginIntegrations ?? []) {
    if (entry.name in registry) {
      logger.warn(
        `Plugin "${entry.pluginName}" registered integration "${entry.name}" but an entry with that name already exists; last write wins.`,
      );
    }
    registry[entry.name] = {
      alwaysLoad: entry.alwaysLoad,
      description: entry.description,
    };
  }

  return { registry, unmapped };
}

/** Names of the registry entries whose `minRole` the given role does not meet. */
export function hiddenMcpServers(registry: McpServerRegistry, role: UserRole): string[] {
  return Object.entries(registry)
    .filter(([, entry]) => entry.minRole !== undefined && !meetsMinimumRole(role, entry.minRole))
    .map(([name]) => name);
}

/** The registry without the entries whose `minRole` the given role does not meet. */
export function visibleMcpRegistry(registry: McpServerRegistry, role: UserRole): McpServerRegistry {
  const hidden = new Set(hiddenMcpServers(registry, role));
  return Object.fromEntries(Object.entries(registry).filter(([name]) => !hidden.has(name)));
}

/**
 * Placeholder name for the per-session downloads folder. `${CLACK_SESSION_DOWNLOADS_DIR}`
 * in an mcp.json `env` / `headers` value survives parsing literally and is resolved per
 * session (or to the `_system` folder outside a session) by `resolveSessionPlaceholders`.
 */
export const SESSION_DOWNLOADS_PLACEHOLDER = "CLACK_SESSION_DOWNLOADS_DIR";

const SESSION_DOWNLOADS_TOKEN = `\${${SESSION_DOWNLOADS_PLACEHOLDER}}`;

/**
 * Placeholder name for the requester's access token. `${CLACK_CONNECTION_TOKEN}` in a
 * connection-bound server's `headers` survives parsing literally and is resolved per turn
 * by `withConnectionToken`.
 */
export const CONNECTION_TOKEN_PLACEHOLDER = "CLACK_CONNECTION_TOKEN";

const CONNECTION_TOKEN = `\${${CONNECTION_TOKEN_PLACEHOLDER}}`;

function replaceSessionPlaceholders(
  values: Record<string, string> | undefined,
  downloadsDir: string,
): Record<string, string> | undefined {
  if (!values || !Object.values(values).some((v) => v.includes(SESSION_DOWNLOADS_TOKEN))) {
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    result[key] = value.split(SESSION_DOWNLOADS_TOKEN).join(downloadsDir);
  }
  return result;
}

/**
 * Returns a copy of `config` with every `${CLACK_SESSION_DOWNLOADS_DIR}` in stdio `env`
 * values or sse/http `headers` values replaced by `downloadsDir`. Returns `config`
 * itself when there is nothing to replace.
 */
export function resolveSessionPlaceholders(
  config: McpServerConfig,
  downloadsDir: string,
): McpServerConfig {
  if (config.type === undefined || config.type === "stdio") {
    const env = replaceSessionPlaceholders(config.env, downloadsDir);
    return env ? { ...config, env } : config;
  }
  if (config.type === "sse" || config.type === "http") {
    const headers = replaceSessionPlaceholders(config.headers, downloadsDir);
    return headers ? { ...config, headers } : config;
  }
  return config;
}

export function resolveSessionPlaceholdersAll(
  configs: Record<string, McpServerConfig>,
  downloadsDir: string,
): Record<string, McpServerConfig> {
  const result: Record<string, McpServerConfig> = {};
  for (const [name, config] of Object.entries(configs)) {
    result[name] = resolveSessionPlaceholders(config, downloadsDir);
  }
  return result;
}

/**
 * Throws when a connection-bound entry's `values` reference any `${NAME}` placeholder other than
 * `${CLACK_CONNECTION_TOKEN}`: such an entry never receives environment values.
 */
function assertOnlyConnectionToken(name: string, values: readonly string[]): void {
  for (const value of values) {
    for (const match of value.matchAll(/\$\{(\w+)\}/g)) {
      const placeholder = match[1];
      if (placeholder !== CONNECTION_TOKEN_PLACEHOLDER) {
        throw new Error(
          `MCP '${name}' is connection-bound and may only reference \${${CONNECTION_TOKEN_PLACEHOLDER}}; found \${${placeholder}}`,
        );
      }
    }
  }
}

/**
 * Substitutes environment variables in config values
 * Supports ${VAR_NAME} syntax
 */
function substituteEnvVars(
  serverName: string,
  env?: Record<string, string>,
): Record<string, string> | undefined {
  if (!env) return undefined;

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    result[key] = value.replace(/\$\{(\w+)\}/g, (match, varName) => {
      // Session-scoped placeholder: resolved per session by resolveSessionPlaceholders.
      if (varName === SESSION_DOWNLOADS_PLACEHOLDER) return match;
      // Per-turn placeholder: resolved by withConnectionToken.
      if (varName === CONNECTION_TOKEN_PLACEHOLDER) return match;
      const sidecarUrl = resolveSidecarFor(serverName, varName);
      if (sidecarUrl !== undefined) return sidecarUrl;
      const envValue = process.env[varName];
      if (!envValue) {
        logger.warn(`Environment variable ${varName} is not set (used in MCP config)`);
      }
      return envValue ?? "";
    });
  }
  return result;
}

/** Resolves `${CLACK_SIDECAR_URL_<NAME>}` in a remote server's URL; other placeholders stay literal. */
function substituteSidecarUrls(serverName: string, url: string): string {
  return url.replace(
    /\$\{(\w+)\}/g,
    (match, varName: string) => resolveSidecarFor(serverName, varName) ?? match,
  );
}

/** `resolveSidecarPlaceholder`, with a failure naming the mcp.json server that used the placeholder. */
function resolveSidecarFor(serverName: string, varName: string): string | undefined {
  try {
    return resolveSidecarPlaceholder(varName);
  } catch (error) {
    throw new Error(`MCP '${serverName}': ${errorMessage(error)}`, { cause: error });
  }
}
