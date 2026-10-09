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
] as const;

/** The Claude Code CLI's own credentials; an MCP server started by Clack never gets them. */
const CLI_CREDENTIAL_KEYS: ReadonlySet<string> = new Set([
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
]);

const SECURE_DIR_KEY = "CLACK_SECURE_DIR";
const MCP_ALLOWLIST_ENV_KEY = "CLAUDE_CODE_MCP_ALLOWLIST_ENV";
const PROTECTED_EXTRA_KEYS: ReadonlySet<string> = new Set([SECURE_DIR_KEY, MCP_ALLOWLIST_ENV_KEY]);

/**
 * Environment for a stdio MCP server Clack spawns itself (diagnosis, boot listing): the
 * agent allowlist minus the CLI credentials, plus the server's declared `env`.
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
