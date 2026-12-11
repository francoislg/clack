import type {
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { GIT_CEILING_ENV } from "../gitCeiling.js";
import { logger } from "../logger.js";
import { COMMAND_TOOL_MATCHER, isCommandTool } from "./commandTools.js";

/**
 * Environment variables passed to the Claude Code CLI. The CLI and its stdio
 * MCP children get only these; MCP servers receive credentials solely via
 * their declared `env`/`headers`.
 */
export const AGENT_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "LANG",
  "TZ",
  "TMPDIR",
  "NODE_OPTIONS",
  "CLAUDE_CONFIG_DIR",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  GIT_CEILING_ENV,
] as const;

/** The Claude Code CLI's own credentials; an MCP server started by Clack never gets them. */
export const CLI_CREDENTIAL_ENV_NAMES = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

const CLI_CREDENTIAL_KEYS: ReadonlySet<string> = new Set(CLI_CREDENTIAL_ENV_NAMES);

const SECURE_DIR_KEY = "CLACK_SECURE_DIR";
const MCP_ALLOWLIST_ENV_KEY = "CLAUDE_CODE_MCP_ALLOWLIST_ENV";
const PROTECTED_EXTRA_KEYS: ReadonlySet<string> = new Set([SECURE_DIR_KEY, MCP_ALLOWLIST_ENV_KEY]);

/**
 * Environment for a process Clack spawns itself (a stdio MCP server for diagnosis or the boot
 * listing, a git command): the agent allowlist minus the CLI credentials, plus `declared`.
 */
export function buildMcpServerEnv(
  declared: Record<string, string | undefined> = {},
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of AGENT_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined && !CLI_CREDENTIAL_KEYS.has(key)) env[key] = value;
  }
  for (const [key, value] of Object.entries(declared)) {
    if (value === undefined || PROTECTED_EXTRA_KEYS.has(key)) continue;
    env[key] = value;
  }
  return env;
}

export function buildAgentEnv(
  extra: Record<string, string | undefined> = {},
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of AGENT_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  env.ENABLE_TOOL_SEARCH = source.ENABLE_TOOL_SEARCH ?? "true";
  env[MCP_ALLOWLIST_ENV_KEY] = "1";
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined || PROTECTED_EXTRA_KEYS.has(key)) continue;
    env[key] = value;
  }
  return env;
}

const bashInputZod = z.object({ command: z.string() }).passthrough();

const UNSET_PREFIX = `unset ${CLI_CREDENTIAL_ENV_NAMES.join(" ")};\n`;

/**
 * The Bash and Monitor child processes inherit the CLI's environment, which holds the CLI
 * credential; this hook makes every command start without it by prefixing an `unset` of the
 * credential variables. It runs after the credential guard and the worker bash guard have judged
 * the original command, and sets no permission decision, so those hooks' decisions stand.
 */
export function createBashEnvStripHook(): HookCallbackMatcher {
  return {
    matcher: COMMAND_TOOL_MATCHER,
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== "PreToolUse" || !isCommandTool(input.tool_name)) {
          return { continue: true };
        }
        const parsed = bashInputZod.safeParse(input.tool_input);
        if (!parsed.success) {
          logger.warn(`${input.tool_name} env strip skipped: tool input has no command string`);
          return { continue: true };
        }
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            updatedInput: { ...parsed.data, command: `${UNSET_PREFIX}${parsed.data.command}` },
          },
        };
      },
    ],
  };
}
