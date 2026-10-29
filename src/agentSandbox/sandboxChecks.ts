/**
 * Boot checks of the agent sandbox: the credential guard must deny a `Read` of the
 * credentials `.env`, and every configured stdio MCP server must list its tools under the
 * environment Clack gives it. Failures are logged and queued as owner notices; they never
 * block startup.
 */

import { join } from "node:path";
import type { HookInput, HookJSONOutput, McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { getClaudeConfigDir, getDataDir } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger as defaultLogger } from "../logger.js";
import { ensureSystemDownloadsDir } from "../managedFiles/files.js";
import { loadMcpServers, resolveSessionPlaceholdersAll } from "../mcp.js";
import { listStdioServerTools } from "../mcpStdioTools.js";
import { scrub } from "../secretRedaction.js";
import { getAuthDirSync, getSecureDirSync } from "../secureDir.js";
import { defaultOwnerNoticeDeps, type OwnerNoticeDeps } from "../slack/ownerDm.js";
import { buildMcpServerEnv } from "./agentEnv.js";
import { createCredentialGuard, defaultDataAccess } from "./credentialGuard.js";

export interface SandboxCheckLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface SandboxCheckDeps extends OwnerNoticeDeps {
  createCredentialGuard: typeof createCredentialGuard;
  getSecureDirSync: () => string;
  getAuthDirSync: () => string;
  getClaudeConfigDir: () => string;
  getDataDir: () => string;
  loadMcpServers: () => Promise<Record<string, McpServerConfig> | undefined>;
  ensureSystemDownloadsDir: () => Promise<string>;
  buildMcpServerEnv: (declared?: Record<string, string | undefined>) => Record<string, string>;
  listStdioServerTools: (
    server: { command: string; args?: string[] },
    env: Record<string, string>,
  ) => Promise<string[]>;
  logger: SandboxCheckLogger;
}

export const defaultSandboxCheckDeps: SandboxCheckDeps = {
  createCredentialGuard,
  getSecureDirSync,
  getAuthDirSync,
  getClaudeConfigDir: () => getClaudeConfigDir(),
  getDataDir: () => getDataDir(),
  loadMcpServers: () => loadMcpServers(),
  ensureSystemDownloadsDir: () => ensureSystemDownloadsDir(),
  buildMcpServerEnv: (declared) => buildMcpServerEnv(declared),
  listStdioServerTools: (server, env) => listStdioServerTools(server, env),
  queueOwnerNotice: (keys, item, id) => defaultOwnerNoticeDeps.queueOwnerNotice(keys, item, id),
  flushOwnerNotices: () => defaultOwnerNoticeDeps.flushOwnerNotices(),
  logger: defaultLogger,
};

function isDeny(output: HookJSONOutput): boolean {
  return (
    "hookSpecificOutput" in output &&
    output.hookSpecificOutput?.hookEventName === "PreToolUse" &&
    output.hookSpecificOutput.permissionDecision === "deny"
  );
}

/**
 * Runs the credential guard a real session installs against a synthetic `Read` of
 * `<credentials dir>/auth/.env`. Returns null when the guard denies it, otherwise why not.
 */
export async function checkCredentialGuardDeniesEnv(
  deps: SandboxCheckDeps = defaultSandboxCheckDeps,
): Promise<string | null> {
  const filePath = join(deps.getAuthDirSync(), ".env");
  const guard = deps.createCredentialGuard({
    protectedRoots: [deps.getSecureDirSync(), deps.getClaudeConfigDir()],
    dataDir: deps.getDataDir(),
    access: defaultDataAccess,
  });
  const input: HookInput = {
    hook_event_name: "PreToolUse",
    tool_name: "Read",
    tool_input: { file_path: filePath },
    tool_use_id: "sandbox-check",
    session_id: "sandbox-check",
    transcript_path: "",
    cwd: process.cwd(),
  };
  if (guard.matcher && !guard.matcher.split("|").includes("Read")) {
    return `the guard's matcher "${guard.matcher}" does not cover Read`;
  }
  for (const hook of guard.hooks) {
    const output = await hook(input, "sandbox-check", { signal: new AbortController().signal });
    if (isDeny(output)) return null;
  }
  return `a Read of ${filePath} was allowed`;
}

export interface UnlistableMcpServer {
  name: string;
  error: string;
}

/**
 * Starts every configured stdio MCP server with the environment Clack gives a server it
 * spawns (the allowlist without the CLI credentials, plus the server's own `env`) and lists
 * its tools. Remote servers take no environment from Clack and are skipped. Returns the
 * servers that failed to list.
 */
export async function findUnlistableMcpServers(
  deps: SandboxCheckDeps = defaultSandboxCheckDeps,
): Promise<UnlistableMcpServer[]> {
  const loaded = await deps.loadMcpServers();
  if (!loaded) return [];
  const servers = resolveSessionPlaceholdersAll(loaded, await deps.ensureSystemDownloadsDir());
  const results = await Promise.all(
    Object.entries(servers).map(async ([name, server]): Promise<UnlistableMcpServer | null> => {
      if (!("command" in server) || (server.type !== undefined && server.type !== "stdio")) {
        return null;
      }
      try {
        const tools = await deps.listStdioServerTools(
          { command: server.command, args: server.args },
          deps.buildMcpServerEnv(server.env),
        );
        deps.logger.info(`sandbox.mcp.listed server=${name} tools=${tools.length}`);
        return null;
      } catch (error) {
        return { name, error: scrub(errorMessage(error)) };
      }
    }),
  );
  return results.filter((result): result is UnlistableMcpServer => result !== null);
}

/**
 * Boot checks of the agent sandbox, run in parallel. Logs each failure and queues an owner
 * notice about it, then flushes the queue (notices wait there until Slack is up). Never
 * throws and never blocks startup.
 */
export async function runSandboxChecks(
  deps: SandboxCheckDeps = defaultSandboxCheckDeps,
): Promise<void> {
  const [rawGuardFailure, unlistable] = await Promise.all([
    checkCredentialGuardDeniesEnv(deps).catch(
      (error: unknown) => `the guard threw: ${errorMessage(error)}`,
    ),
    findUnlistableMcpServers(deps).catch((error: unknown): UnlistableMcpServer[] => {
      deps.logger.warn(`sandbox.mcp.check_failed error=${scrub(errorMessage(error))}`);
      return [];
    }),
  ]);

  const guardFailure = rawGuardFailure === null ? null : scrub(rawGuardFailure);
  if (guardFailure) {
    deps.logger.error(`sandbox.credential_guard.failed: ${guardFailure}`);
    deps.queueOwnerNotice(
      {
        titleKey: "sandbox.credential_guard.dm_title",
        entryKey: "sandbox.credential_guard.dm_entry",
        footerKey: "sandbox.credential_guard.dm_footer",
      },
      { reason: guardFailure },
      "credential-guard",
    );
  }

  for (const { name, error } of unlistable) {
    deps.logger.warn(`sandbox.mcp.unlistable server=${name} error=${error}`);
    deps.queueOwnerNotice(
      {
        titleKey: "sandbox.mcp_unlistable.dm_title",
        entryKey: "sandbox.mcp_unlistable.dm_entry",
        footerKey: "sandbox.mcp_unlistable.dm_footer",
      },
      { server: name, error },
      name,
    );
  }

  if (guardFailure || unlistable.length > 0) {
    await deps.flushOwnerNotices().catch((error: unknown) => {
      deps.logger.warn(`sandbox.check: owner notice flush failed: ${errorMessage(error)}`);
    });
  }
}
