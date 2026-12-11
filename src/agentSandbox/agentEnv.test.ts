import { describe, expect, it, vi } from "vitest";
import type { HookInput, HookJSONOutput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { logger } from "../logger.js";
import {
  AGENT_ENV_ALLOWLIST,
  CLI_CREDENTIAL_ENV_NAMES,
  buildAgentEnv,
  buildMcpServerEnv,
  createBashEnvStripHook,
} from "./agentEnv.js";

describe("buildAgentEnv", () => {
  it("copies only allowlisted keys defined in source", () => {
    const env = buildAgentEnv(
      {},
      { PATH: "/bin", HOME: "/home/x", ANTHROPIC_API_KEY: "k", RANDOM_VAR: "r" },
    );
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/home/x",
      ANTHROPIC_API_KEY: "k",
      ENABLE_TOOL_SEARCH: "true",
      CLAUDE_CODE_MCP_ALLOWLIST_ENV: "1",
    });
  });

  it("copies every allowlisted key", () => {
    const source = Object.fromEntries(AGENT_ENV_ALLOWLIST.map((k) => [k, `v-${k}`]));
    const env = buildAgentEnv({}, source);
    for (const key of AGENT_ENV_ALLOWLIST) expect(env[key]).toBe(`v-${key}`);
  });

  it("drops arbitrary credential keys", () => {
    const env = buildAgentEnv({}, { PATH: "/bin", SENTRY_ACCESS_TOKEN: "secret" });
    expect(env).not.toHaveProperty("SENTRY_ACCESS_TOKEN");
  });

  it("never includes CLACK_SECURE_DIR from source or extra", () => {
    const env = buildAgentEnv({ CLACK_SECURE_DIR: "/x" }, { CLACK_SECURE_DIR: "/secure" });
    expect(env).not.toHaveProperty("CLACK_SECURE_DIR");
  });

  it("defaults ENABLE_TOOL_SEARCH to true", () => {
    expect(buildAgentEnv({}, {}).ENABLE_TOOL_SEARCH).toBe("true");
  });

  it("passes ENABLE_TOOL_SEARCH through from source", () => {
    expect(buildAgentEnv({}, { ENABLE_TOOL_SEARCH: "false" }).ENABLE_TOOL_SEARCH).toBe("false");
  });

  it("always sets the MCP allowlist flag to 1, even when extra tries to override it", () => {
    const env = buildAgentEnv(
      { CLAUDE_CODE_MCP_ALLOWLIST_ENV: "0" },
      { CLAUDE_CODE_MCP_ALLOWLIST_ENV: "0" },
    );
    expect(env.CLAUDE_CODE_MCP_ALLOWLIST_ENV).toBe("1");
  });

  it("merges extra entries", () => {
    const env = buildAgentEnv({ FOO: "bar", PATH: "/override" }, { PATH: "/bin" });
    expect(env.FOO).toBe("bar");
    expect(env.PATH).toBe("/override");
  });

  it("drops undefined values from source and extra", () => {
    const env = buildAgentEnv({ FOO: undefined }, { PATH: undefined, HOME: "/h" });
    expect(env).not.toHaveProperty("FOO");
    expect(env).not.toHaveProperty("PATH");
    expect(Object.values(env).every((v) => v !== undefined)).toBe(true);
  });

  it("returns a fresh object", () => {
    const extra = { FOO: "bar" };
    const source = { PATH: "/bin" };
    const env = buildAgentEnv(extra, source);
    expect(env).not.toBe(extra);
    expect(env).not.toBe(source);
  });
});

describe("buildMcpServerEnv", () => {
  const source = Object.fromEntries(AGENT_ENV_ALLOWLIST.map((k) => [k, `v-${k}`]));

  it("leaves out the Claude CLI credentials", () => {
    const env = buildMcpServerEnv({}, source);
    expect(env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
  });

  it("copies the rest of the allowlist and nothing else", () => {
    expect(buildMcpServerEnv({}, { ...source, SENTRY_ACCESS_TOKEN: "secret" })).toEqual({
      PATH: "v-PATH",
      HOME: "v-HOME",
      LANG: "v-LANG",
      TZ: "v-TZ",
      TMPDIR: "v-TMPDIR",
      NODE_OPTIONS: "v-NODE_OPTIONS",
      CLAUDE_CONFIG_DIR: "v-CLAUDE_CONFIG_DIR",
      GIT_CEILING_DIRECTORIES: "v-GIT_CEILING_DIRECTORIES",
    });
  });

  it("sets no MCP allowlist flag, from source or declared", () => {
    const env = buildMcpServerEnv(
      { CLAUDE_CODE_MCP_ALLOWLIST_ENV: "1" },
      { CLAUDE_CODE_MCP_ALLOWLIST_ENV: "1" },
    );
    expect(env).not.toHaveProperty("CLAUDE_CODE_MCP_ALLOWLIST_ENV");
  });

  it("merges the declared env, dropping CLACK_SECURE_DIR and undefined values", () => {
    const env = buildMcpServerEnv(
      { SERVER_KEY: "declared", PATH: "/override", CLACK_SECURE_DIR: "/x", GONE: undefined },
      { PATH: "/bin" },
    );
    expect(env).toEqual({ SERVER_KEY: "declared", PATH: "/override" });
  });
});

const signal = new AbortController().signal;
const PREFIX = `unset ${CLI_CREDENTIAL_ENV_NAMES.join(" ")};\n`;

function syncOut(out: HookJSONOutput): SyncHookJSONOutput {
  if ("async" in out) throw new Error("expected a synchronous hook output");
  return out;
}

function preToolUse(toolName: string, toolInput: unknown): HookInput {
  return {
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "x",
    session_id: "s",
    transcript_path: "/tmp/t",
    cwd: "/repo",
  } satisfies HookInput;
}

async function run(input: HookInput): Promise<SyncHookJSONOutput> {
  const matcher = createBashEnvStripHook();
  const hook = matcher.hooks[0];
  if (!hook) throw new Error("expected one hook");
  return syncOut(await hook(input, "id", { signal }));
}

describe("createBashEnvStripHook", () => {
  it("matches Bash and Monitor", () => {
    expect(createBashEnvStripHook().matcher).toBe("Bash|Monitor");
  });

  it("prefixes a Monitor command and keeps its other input fields", async () => {
    const out = await run(
      preToolUse("Monitor", { command: "echo hi", description: "d", timeout_ms: 1000 }),
    );

    expect(out.hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      updatedInput: { command: `${PREFIX}echo hi`, description: "d", timeout_ms: 1000 },
    });
  });

  it("skips and warns on a Monitor input without a command", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    expect(await run(preToolUse("Monitor", { ws: "ws://localhost:1234" }))).toEqual({
      continue: true,
    });
    expect(warn).toHaveBeenCalledWith(
      "Monitor env strip skipped: tool input has no command string",
    );
  });

  it("prefixes the command with an unset of the CLI credential variables", async () => {
    const out = await run(preToolUse("Bash", { command: "echo hi" }));

    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { command: `${PREFIX}echo hi` },
      },
    });
  });

  it("names every CLI credential variable in the unset", async () => {
    const out = await run(preToolUse("Bash", { command: "true" }));
    const hso = out.hookSpecificOutput;
    if (hso?.hookEventName !== "PreToolUse") throw new Error("expected a PreToolUse output");

    expect(hso.updatedInput?.command).toBe(
      "unset CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY;\ntrue",
    );
  });

  it("keeps the other input fields", async () => {
    const out = await run(
      preToolUse("Bash", { command: "ls", description: "List files", timeout: 5000 }),
    );

    expect(out.hookSpecificOutput).toEqual({
      hookEventName: "PreToolUse",
      updatedInput: { command: `${PREFIX}ls`, description: "List files", timeout: 5000 },
    });
  });

  it("sets no permission decision", async () => {
    const out = await run(preToolUse("Bash", { command: "ls" }));

    expect(out.hookSpecificOutput).not.toHaveProperty("permissionDecision");
  });

  it("ignores non-Bash tools", async () => {
    expect(await run(preToolUse("Read", { command: "ls" }))).toEqual({ continue: true });
  });

  it("ignores malformed Bash input", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(await run(preToolUse("Bash", { command: 42 }))).toEqual({ continue: true });
    expect(await run(preToolUse("Bash", null))).toEqual({ continue: true });
    expect(await run(preToolUse("Bash", {}))).toEqual({ continue: true });
  });

  it("warns when it skips Bash input without a command string", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await run(preToolUse("Bash", { command: 42 }));

    expect(warn).toHaveBeenCalledWith("Bash env strip skipped: tool input has no command string");
  });

  it("ignores other hook events", async () => {
    const input = {
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "ls" },
      tool_use_id: "x",
      tool_response: {},
      session_id: "s",
      transcript_path: "/tmp/t",
      cwd: "/repo",
    } satisfies HookInput;

    expect(await run(input)).toEqual({ continue: true });
  });
});
