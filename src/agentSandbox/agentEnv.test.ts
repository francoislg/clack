import { describe, expect, it } from "vitest";
import { AGENT_ENV_ALLOWLIST, buildAgentEnv, buildMcpServerEnv } from "./agentEnv.js";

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
