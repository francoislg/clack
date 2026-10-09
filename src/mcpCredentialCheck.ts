import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getClaudeConfigDir, getRepositoriesDir } from "./config.js";
import { errorMessage } from "./errors.js";
import { logger } from "./logger.js";
import { canonicalizeSync, isWithinOrEqual } from "./pathContainment.js";
import { getSecureDirSync } from "./secureDir.js";
import { flushOwnerNotices, queueOwnerNotice } from "./slack/ownerDm.js";

/** The parts of a stdio MCP server that can name a path. */
export interface StdioServerSpec {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export type CredentialCheckResult = { refused: false } | { refused: true; reason: string };

/** A directory no MCP server may reach. `path` need not be canonical. */
export interface ProtectedRoot {
  label: string;
  path: string;
}

export interface CredentialCheckDeps {
  /** Symlink-resolved absolute path; throws `ENOENT`/`ENOTDIR` when the path does not exist. */
  realpath: (path: string) => string;
  /** True when `path` exists and is a directory. */
  isDirectory: (path: string) => boolean;
  homedir: () => string;
  cwd: () => string;
  env: NodeJS.ProcessEnv;
}

export const defaultCredentialCheckDeps: CredentialCheckDeps = {
  realpath: (p) => realpathSync(p),
  isDirectory: (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
  homedir: () => homedir(),
  cwd: () => process.cwd(),
  env: process.env,
};

/** The credentials directory, the Claude config directory and the repositories directory. */
export function getProtectedRoots(): ProtectedRoot[] {
  return [
    { label: "credentials directory", path: getSecureDirSync() },
    { label: "Claude config directory", path: getClaudeConfigDir() },
    { label: "repositories directory", path: getRepositoriesDir() },
  ];
}

const ENV_REFERENCE = /\$\{(\w+)\}|\$(\w+)/g;

/** `${VAR}` / `$VAR` from the environment (unset ones kept literally), then a leading `~`. */
function expand(raw: string, deps: CredentialCheckDeps): string {
  const substituted = raw.replace(
    ENV_REFERENCE,
    (match: string, braced: string | undefined, bare: string | undefined): string =>
      deps.env[braced ?? bare ?? ""] ?? match,
  );
  if (substituted === "~" || substituted.startsWith("~/")) {
    return join(deps.homedir(), substituted.slice(1));
  }
  return substituted;
}

/** Canonical form of `path`, a relative path resolved against the injected cwd. */
function canonicalizeAgainstCwd(path: string, deps: CredentialCheckDeps): string {
  return canonicalizeSync(resolve(deps.cwd(), path), { realpathSync: deps.realpath });
}

/** How `candidate` relates to `root`, or null when neither reaches the other. */
function overlap(candidate: string, root: string): string | null {
  if (candidate === root) return "is";
  if (isWithinOrEqual(candidate, root)) return "is inside";
  if (isWithinOrEqual(root, candidate)) return "contains";
  return null;
}

function isUrl(value: string): boolean {
  return value.includes("://");
}

/** The path an arg names: the value of a `--flag=value`, nothing for a bare flag. */
function argPath(arg: string): string | null {
  if (arg === "" || isUrl(arg)) return null;
  if (!arg.startsWith("-")) return arg;
  const eq = arg.indexOf("=");
  if (eq === -1) return null;
  const value = arg.slice(eq + 1);
  return value === "" || isUrl(value) ? null : value;
}

/** A bare command name is a PATH lookup, not a path. */
function commandPath(command: string): string | null {
  return command.includes("/") || command.startsWith("~") || command.startsWith(".")
    ? command
    : null;
}

function envPath(value: string): string | null {
  if (value === "" || isUrl(value)) return null;
  return value.startsWith("~") || value.startsWith(".") || value.includes("/") ? value : null;
}

/**
 * Refuse a stdio MCP server whose command or an arg names a path that is, contains, or lies
 * inside a protected root, or whose env value resolves to such a directory. An env value that
 * resolves to a file inside a root (a service-account key, say) is allowed.
 */
export function checkStdioServer(
  server: StdioServerSpec,
  protectedRoots: readonly ProtectedRoot[],
  deps: CredentialCheckDeps = defaultCredentialCheckDeps,
): CredentialCheckResult {
  const roots = protectedRoots.map((root) => ({
    label: root.label,
    path: canonicalizeAgainstCwd(expand(root.path, deps), deps),
  }));

  const refusal = (what: string, raw: string, canonical: string): CredentialCheckResult | null => {
    for (const root of roots) {
      const relation = overlap(canonical, root.path);
      if (relation) {
        return {
          refused: true,
          reason: `${what} "${raw}" (${canonical}) ${relation} the ${root.label} (${root.path})`,
        };
      }
    }
    return null;
  };

  const command = server.command ? commandPath(server.command) : null;
  if (command) {
    const found = refusal("command", command, canonicalizeAgainstCwd(expand(command, deps), deps));
    if (found) return found;
  }

  for (const arg of server.args ?? []) {
    const path = argPath(arg);
    if (!path) continue;
    const found = refusal("arg", arg, canonicalizeAgainstCwd(expand(path, deps), deps));
    if (found) return found;
  }

  for (const [key, value] of Object.entries(server.env ?? {})) {
    const path = envPath(value);
    if (!path) continue;
    const canonical = canonicalizeAgainstCwd(expand(path, deps), deps);
    if (!deps.isDirectory(canonical)) continue;
    const found = refusal(`env ${key}`, value, canonical);
    if (found) return found;
  }

  return { refused: false };
}

/**
 * `checkStdioServer` against the roots `getRoots` returns, where anything thrown (an
 * unreadable path, say) refuses the server with the error as the reason.
 */
export function checkStdioServerSafely(
  server: StdioServerSpec,
  getRoots: () => readonly ProtectedRoot[],
  deps: CredentialCheckDeps = defaultCredentialCheckDeps,
): CredentialCheckResult {
  try {
    return checkStdioServer(server, getRoots(), deps);
  } catch (error) {
    return {
      refused: true,
      reason: `its paths could not be checked: ${errorMessage(error)}`,
    };
  }
}

// ============================================================================
// Refusal reporting
// ============================================================================

const REFUSED_NOTICE_KEYS = {
  titleKey: "mcp.refused.dm_title",
  entryKey: "mcp.refused.dm_entry",
  footerKey: "mcp.refused.dm_footer",
} as const;

/** What reporting a refused server needs: the shared owner-notice queue. */
export interface RefusalNoticeDeps {
  queueOwnerNotice: typeof queueOwnerNotice;
  flushOwnerNotices: () => Promise<void>;
}

export const defaultRefusalNoticeDeps: RefusalNoticeDeps = {
  queueOwnerNotice: (keys, item, id) => queueOwnerNotice(keys, item, id),
  flushOwnerNotices: () => flushOwnerNotices(),
};

/**
 * Log a refused MCP server as an error and queue an owner DM about it; the DM goes out once
 * Slack is up. Never throws.
 */
export function reportRefusedMcpServer(
  name: string,
  reason: string,
  deps: RefusalNoticeDeps = defaultRefusalNoticeDeps,
): void {
  logger.error(`MCP server '${name}' refused and left out of the registry: ${reason}`);
  deps.queueOwnerNotice(REFUSED_NOTICE_KEYS, { server: name, reason }, name);
  deps.flushOwnerNotices().catch((error: unknown) => {
    logger.warn(`Failed to notify the owner about refused MCP servers: ${errorMessage(error)}`);
  });
}

/** What the MCP registry loader uses to vet and report stdio servers. */
export interface McpCredentialGuard {
  check: (server: StdioServerSpec) => CredentialCheckResult;
  report: (name: string, reason: string) => void;
  flushNotices: () => Promise<void>;
}

export const defaultMcpCredentialGuard: McpCredentialGuard = {
  check: (server) => checkStdioServerSafely(server, () => getProtectedRoots()),
  report: (name, reason) => reportRefusedMcpServer(name, reason),
  flushNotices: () => flushOwnerNotices(),
};
