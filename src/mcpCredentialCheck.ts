import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  getBackupsDir,
  getClaudeConfigDir,
  getDataDir,
  getRepositoriesDir,
  getSessionsDir,
  getStateDir,
  getWorktreeSessionsDir,
} from "./config.js";
import { errorMessage } from "./errors.js";
import { logger } from "./logger.js";
import { canonicalizeSync, isWithinOrEqual, looksLikePath } from "./pathContainment.js";
import { getSecureDirSync } from "./secureDir.js";
import {
  defaultOwnerNoticeDeps,
  flushOwnerNotices,
  type OwnerNoticeDeps,
} from "./slack/ownerDm.js";

/** The parts of a stdio MCP server that can name a path. */
export interface StdioServerSpec {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

/** The parts of a remote MCP server that can name a path. */
export interface RemoteServerSpec {
  url: string;
  headers?: Record<string, string>;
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

/**
 * The credentials, Claude config and repositories directories, and the runtime data
 * directories that hold sessions, state, backups and plugin data.
 */
export function getProtectedRoots(): ProtectedRoot[] {
  return [
    { label: "credentials directory", path: getSecureDirSync() },
    { label: "Claude config directory", path: getClaudeConfigDir() },
    { label: "repositories directory", path: getRepositoriesDir() },
    { label: "sessions directory", path: getSessionsDir() },
    { label: "worktree sessions directory", path: getWorktreeSessionsDir() },
    { label: "state directory", path: getStateDir() },
    { label: "backups directory", path: getBackupsDir() },
    { label: "plugin data directory", path: join(getDataDir(), "plugins") },
  ];
}

const ENV_REFERENCE = /\$\{(\w+)\}|\$(\w+)/g;

/**
 * `${VAR}` / `$VAR` from the environment (unset ones kept literally), then a leading `~`
 * (alone, or followed by `/` or `\`).
 */
function expand(raw: string, deps: CredentialCheckDeps): string {
  const substituted = raw.replace(
    ENV_REFERENCE,
    (match: string, braced: string | undefined, bare: string | undefined): string =>
      deps.env[braced ?? bare ?? ""] ?? match,
  );
  if (substituted === "~" || substituted.startsWith("~/") || substituted.startsWith("~\\")) {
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
  return looksLikePath(command) ? command : null;
}

function envPath(value: string): string | null {
  if (value === "" || isUrl(value)) return null;
  return looksLikePath(value) ? value : null;
}

const URL_PATTERN = /[a-z][a-z0-9+.-]*:\/\/\S*/gi;
const FRAGMENT_SEPARATORS = /[\s=,:;'"`()[\]{}<>|]+/;
/** Where a Windows path may start: a fragment boundary, or right after a short flag (`-vE:\x`). */
const WINDOWS_PATH_START = String.raw`(?:(?<=(?:^|\s)-[A-Za-z])|(?<![\w.~/\\-]))`;
const WINDOWS_PATH_REST = String.raw`[^\s=,:;'"\x60()[\]{}<>|]`;
const WINDOWS_DRIVE_PATH = new RegExp(
  String.raw`${WINDOWS_PATH_START}[A-Za-z]:[\\/]${WINDOWS_PATH_REST}*`,
  "g",
);
const UNC_PATH = new RegExp(String.raw`${WINDOWS_PATH_START}\\\\${WINDOWS_PATH_REST}+`, "g");

/**
 * The path-like pieces embedded in `value` (inline code, `-v src:dst`, `--mount src=...`),
 * never anything inside a URL: Windows drive paths (`E:\x`, `E:/x`) and UNC paths
 * (`\\host\share`) wherever they appear, then the pieces between separators that start
 * with `/`, `\`, `~` or `.`, never `.`/`..` alone.
 */
function pathFragments(value: string): string[] {
  const fragments: string[] = [];
  const collect = (match: string): string => {
    fragments.push(match);
    return " ";
  };
  const rest = value
    .replace(URL_PATTERN, " ")
    .replace(WINDOWS_DRIVE_PATH, collect)
    .replace(UNC_PATH, collect);
  for (const piece of rest.split(FRAGMENT_SEPARATORS)) {
    if (piece === "" || piece === "." || piece === "..") continue;
    if (
      piece.startsWith("/") ||
      piece.startsWith("\\") ||
      piece.startsWith("~") ||
      piece.startsWith(".")
    ) {
      fragments.push(piece);
    }
  }
  return fragments;
}

function canonicalRoots(
  protectedRoots: readonly ProtectedRoot[],
  deps: CredentialCheckDeps,
): ProtectedRoot[] {
  return protectedRoots.map((root) => ({
    label: root.label,
    path: canonicalizeAgainstCwd(expand(root.path, deps), deps),
  }));
}

/**
 * Refusal for the first fragment of `value` that is or lies inside a canonical root. The
 * "contains" relation is not checked: a relative fragment like `./x` resolves under the cwd,
 * which may itself contain a root.
 */
function fragmentRefusal(
  what: string,
  value: string,
  roots: readonly ProtectedRoot[],
  deps: CredentialCheckDeps,
  skip: string | null = null,
): CredentialCheckResult | null {
  for (const fragment of pathFragments(value)) {
    if (fragment === skip) continue;
    const canonical = canonicalizeAgainstCwd(expand(fragment, deps), deps);
    for (const root of roots) {
      if (!isWithinOrEqual(canonical, root.path)) continue;
      const relation = canonical === root.path ? "is" : "is inside";
      return {
        refused: true,
        reason: `${what} names ${canonical}, which ${relation} the ${root.label} (${root.path})`,
      };
    }
  }
  return null;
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
  const roots = canonicalRoots(protectedRoots, deps);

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
    if (path) {
      const found = refusal("arg", arg, canonicalizeAgainstCwd(expand(path, deps), deps));
      if (found) return found;
    }
    const embedded = fragmentRefusal(`arg "${arg}"`, arg, roots, deps, path);
    if (embedded) return embedded;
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
  return runSafely(checkStdioServer, server, getRoots, deps);
}

/** Refuse a remote MCP server whose header value names a path in or at a protected root. */
export function checkRemoteServer(
  server: RemoteServerSpec,
  protectedRoots: readonly ProtectedRoot[],
  deps: CredentialCheckDeps = defaultCredentialCheckDeps,
): CredentialCheckResult {
  const roots = canonicalRoots(protectedRoots, deps);
  for (const [name, value] of Object.entries(server.headers ?? {})) {
    const found = fragmentRefusal(`header ${name}`, value, roots, deps);
    if (found) return found;
  }
  return { refused: false };
}

/**
 * `checkRemoteServer` against the roots `getRoots` returns, where anything thrown refuses
 * the server with the error as the reason.
 */
export function checkRemoteServerSafely(
  server: RemoteServerSpec,
  getRoots: () => readonly ProtectedRoot[],
  deps: CredentialCheckDeps = defaultCredentialCheckDeps,
): CredentialCheckResult {
  return runSafely(checkRemoteServer, server, getRoots, deps);
}

/** Run `check` against the roots `getRoots` returns, refusing the server on anything thrown. */
function runSafely<S>(
  check: (
    server: S,
    protectedRoots: readonly ProtectedRoot[],
    deps: CredentialCheckDeps,
  ) => CredentialCheckResult,
  server: S,
  getRoots: () => readonly ProtectedRoot[],
  deps: CredentialCheckDeps,
): CredentialCheckResult {
  try {
    return check(server, getRoots(), deps);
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

/**
 * Log a refused MCP server as an error and queue an owner DM about it; the DM goes out once
 * Slack is up. Never throws.
 */
export function reportRefusedMcpServer(
  name: string,
  reason: string,
  deps: OwnerNoticeDeps = defaultOwnerNoticeDeps,
): void {
  logger.error(`MCP server '${name}' refused and left out of the registry: ${reason}`);
  deps.queueOwnerNotice(REFUSED_NOTICE_KEYS, { server: name, reason }, name);
  deps.flushOwnerNotices().catch((error: unknown) => {
    logger.warn(`Failed to notify the owner about refused MCP servers: ${errorMessage(error)}`);
  });
}

/** What the MCP registry loader uses to vet and report stdio and remote servers. */
export interface McpCredentialGuard {
  check: (server: StdioServerSpec) => CredentialCheckResult;
  checkRemote: (server: RemoteServerSpec) => CredentialCheckResult;
  report: (name: string, reason: string) => void;
  flushNotices: () => Promise<void>;
}

export const defaultMcpCredentialGuard: McpCredentialGuard = {
  check: (server) => checkStdioServerSafely(server, () => getProtectedRoots()),
  checkRemote: (server) => checkRemoteServerSafely(server, () => getProtectedRoots()),
  report: (name, reason) => reportRefusedMcpServer(name, reason),
  flushNotices: () => flushOwnerNotices(),
};
