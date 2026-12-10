import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { scrub } from "../secretRedaction.js";
import { CREDENTIAL_DENY_REASON, defaultDataAccess } from "./credentialGuard.js";
import {
  checkCredentialGuardDeniesEnv,
  findUnlistableMcpServers,
  runSandboxChecks,
  type SandboxCheckDeps,
} from "./sandboxChecks.js";

vi.mock("../secretRedaction.js", () => ({ scrub: vi.fn() }));

const scrubMock = vi.mocked(scrub);

const SECURE = resolve("/secure");
const AUTH_DIR = join(SECURE, "auth");
const AUTH_ENV = join(AUTH_DIR, ".env");

beforeEach(() => {
  scrubMock.mockImplementation((text) => text);
});

const DENY_OUTPUT = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse" as const,
    permissionDecision: "deny" as const,
    permissionDecisionReason: CREDENTIAL_DENY_REASON,
  },
};

const GUARD_KEYS = {
  titleKey: "sandbox.credential_guard.dm_title",
  entryKey: "sandbox.credential_guard.dm_entry",
  footerKey: "sandbox.credential_guard.dm_footer",
};

const UNLISTABLE_KEYS = {
  titleKey: "sandbox.mcp_unlistable.dm_title",
  entryKey: "sandbox.mcp_unlistable.dm_entry",
  footerKey: "sandbox.mcp_unlistable.dm_footer",
};

interface SandboxFixture {
  deps: SandboxCheckDeps;
  hook: ReturnType<typeof vi.fn<HookCallback>>;
  createCredentialGuard: ReturnType<typeof vi.fn<SandboxCheckDeps["createCredentialGuard"]>>;
  loadMcpServers: ReturnType<typeof vi.fn<SandboxCheckDeps["loadMcpServers"]>>;
  buildMcpServerEnv: ReturnType<typeof vi.fn<SandboxCheckDeps["buildMcpServerEnv"]>>;
  listStdioServerTools: ReturnType<typeof vi.fn<SandboxCheckDeps["listStdioServerTools"]>>;
  queueOwnerNotice: ReturnType<typeof vi.fn<SandboxCheckDeps["queueOwnerNotice"]>>;
  flushOwnerNotices: ReturnType<typeof vi.fn<SandboxCheckDeps["flushOwnerNotices"]>>;
  logger: {
    info: ReturnType<typeof vi.fn<(message: string) => void>>;
    warn: ReturnType<typeof vi.fn<(message: string) => void>>;
    error: ReturnType<typeof vi.fn<(message: string) => void>>;
  };
}

function makeSandboxFixture(): SandboxFixture {
  const hook = vi.fn<HookCallback>(async () => DENY_OUTPUT);
  const createCredentialGuard = vi.fn<SandboxCheckDeps["createCredentialGuard"]>(() => ({
    matcher: "Read|Glob|Grep",
    hooks: [hook],
  }));
  const loadMcpServers = vi.fn<SandboxCheckDeps["loadMcpServers"]>(async () => undefined);
  const buildMcpServerEnv = vi.fn<SandboxCheckDeps["buildMcpServerEnv"]>(() => ({
    PATH: "/bin",
  }));
  const listStdioServerTools = vi.fn<SandboxCheckDeps["listStdioServerTools"]>(async () => [
    "tool",
  ]);
  const queueOwnerNotice = vi.fn<SandboxCheckDeps["queueOwnerNotice"]>();
  const flushOwnerNotices = vi.fn<SandboxCheckDeps["flushOwnerNotices"]>(async () => undefined);
  const logger = {
    info: vi.fn<(message: string) => void>(),
    warn: vi.fn<(message: string) => void>(),
    error: vi.fn<(message: string) => void>(),
  };
  const deps: SandboxCheckDeps = {
    createCredentialGuard,
    getSecureDirSync: () => SECURE,
    getAuthDirSync: () => AUTH_DIR,
    getClaudeConfigDir: () => "/home/claude/.claude",
    getDataDir: () => "/app/data",
    loadMcpServers,
    ensureSystemDownloadsDir: async () => "/downloads/_system",
    buildMcpServerEnv,
    listStdioServerTools,
    queueOwnerNotice,
    flushOwnerNotices,
    logger,
  };
  return {
    deps,
    hook,
    createCredentialGuard,
    loadMcpServers,
    buildMcpServerEnv,
    listStdioServerTools,
    queueOwnerNotice,
    flushOwnerNotices,
    logger,
  };
}

describe("checkCredentialGuardDeniesEnv", () => {
  let fx: SandboxFixture;
  beforeEach(() => {
    fx = makeSandboxFixture();
  });

  it("builds the guard over the credentials and Claude config dirs and probes a Read of auth/.env", async () => {
    expect(await checkCredentialGuardDeniesEnv(fx.deps)).toBeNull();

    expect(fx.createCredentialGuard).toHaveBeenCalledWith({
      protectedRoots: [SECURE, "/home/claude/.claude"],
      dataDir: "/app/data",
      access: defaultDataAccess,
    });
    expect(fx.hook).toHaveBeenCalledWith(
      expect.objectContaining({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { file_path: AUTH_ENV },
      }),
      "sandbox-check",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("reports the read as allowed when the hook does not deny", async () => {
    fx.hook.mockResolvedValue({ continue: true });
    expect(await checkCredentialGuardDeniesEnv(fx.deps)).toBe(`a Read of ${AUTH_ENV} was allowed`);
  });

  it("reports a matcher that does not cover Read", async () => {
    fx.createCredentialGuard.mockReturnValue({ matcher: "Glob", hooks: [fx.hook] });
    expect(await checkCredentialGuardDeniesEnv(fx.deps)).toMatch(/does not cover Read/);
    expect(fx.hook).not.toHaveBeenCalled();
  });
});

describe("findUnlistableMcpServers", () => {
  let fx: SandboxFixture;
  beforeEach(() => {
    fx = makeSandboxFixture();
  });

  it("lists each stdio server under the MCP server env built from its own env, skipping remote ones", async () => {
    fx.loadMcpServers.mockResolvedValue({
      sentry: {
        type: "stdio",
        command: "sentry-mcp",
        args: ["--x"],
        env: { OUT: "${CLACK_SESSION_DOWNLOADS_DIR}" },
      },
      linear: { type: "http", url: "https://mcp.example/mcp" },
    });
    const serverEnv = { PATH: "/bin", OUT: "/downloads/_system" };
    fx.buildMcpServerEnv.mockReturnValue(serverEnv);

    expect(await findUnlistableMcpServers(fx.deps)).toEqual([]);

    expect(fx.buildMcpServerEnv).toHaveBeenCalledWith({ OUT: "/downloads/_system" });
    expect(fx.listStdioServerTools).toHaveBeenCalledOnce();
    expect(fx.listStdioServerTools).toHaveBeenCalledWith(
      { command: "sentry-mcp", args: ["--x"] },
      serverEnv,
    );
  });

  it("returns the servers that fail to list", async () => {
    fx.loadMcpServers.mockResolvedValue({
      good: { command: "good-mcp" },
      bad: { command: "bad-mcp" },
    });
    fx.listStdioServerTools.mockImplementation(async (server) => {
      if (server.command === "bad-mcp") throw new Error("missing API key");
      return ["tool"];
    });

    expect(await findUnlistableMcpServers(fx.deps)).toEqual([
      { name: "bad", error: "missing API key" },
    ]);
  });

  it("returns nothing when no MCP server is configured", async () => {
    expect(await findUnlistableMcpServers(fx.deps)).toEqual([]);
    expect(fx.listStdioServerTools).not.toHaveBeenCalled();
  });
});

describe("runSandboxChecks", () => {
  let fx: SandboxFixture;
  beforeEach(() => {
    fx = makeSandboxFixture();
  });

  it("queues nothing when the guard denies and every server lists", async () => {
    fx.loadMcpServers.mockResolvedValue({ good: { command: "good-mcp" } });

    await runSandboxChecks(fx.deps);

    expect(fx.queueOwnerNotice).not.toHaveBeenCalled();
    expect(fx.flushOwnerNotices).not.toHaveBeenCalled();
    expect(fx.logger.error).not.toHaveBeenCalled();
  });

  it("runs both checks in parallel", async () => {
    let releaseGuard: () => void = () => undefined;
    fx.hook.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseGuard = () => resolve(DENY_OUTPUT);
        }),
    );
    fx.loadMcpServers.mockResolvedValue({ good: { command: "good-mcp" } });
    fx.listStdioServerTools.mockImplementation(async () => {
      releaseGuard();
      return ["tool"];
    });

    await runSandboxChecks(fx.deps);

    expect(fx.listStdioServerTools).toHaveBeenCalledOnce();
    expect(fx.hook).toHaveBeenCalledOnce();
  });

  it("logs an error, queues an owner notice and flushes when the guard lets the read through", async () => {
    fx.hook.mockResolvedValue({ continue: true });

    await runSandboxChecks(fx.deps);

    const reason = `a Read of ${AUTH_ENV} was allowed`;
    expect(fx.logger.error).toHaveBeenCalledWith(`sandbox.credential_guard.failed: ${reason}`);
    expect(fx.queueOwnerNotice).toHaveBeenCalledWith(GUARD_KEYS, { reason }, "credential-guard");
    expect(fx.flushOwnerNotices).toHaveBeenCalledOnce();
    expect(fx.flushOwnerNotices.mock.invocationCallOrder[0]).toBeGreaterThan(
      fx.queueOwnerNotice.mock.invocationCallOrder[0]!,
    );
  });

  it("treats a throwing guard as a failure", async () => {
    fx.hook.mockRejectedValue(new Error("hook crashed"));

    await runSandboxChecks(fx.deps);

    expect(fx.logger.error).toHaveBeenCalledWith(
      "sandbox.credential_guard.failed: the guard threw: hook crashed",
    );
    expect(fx.queueOwnerNotice).toHaveBeenCalledWith(
      GUARD_KEYS,
      { reason: "the guard threw: hook crashed" },
      "credential-guard",
    );
  });

  it("warns and queues a notice entry per unlistable server, then flushes once", async () => {
    fx.loadMcpServers.mockResolvedValue({ a: { command: "a-mcp" }, b: { command: "b-mcp" } });
    fx.listStdioServerTools.mockRejectedValue(new Error("exit 1"));

    await runSandboxChecks(fx.deps);

    expect(fx.logger.warn).toHaveBeenCalledWith("sandbox.mcp.unlistable server=a error=exit 1");
    expect(fx.logger.warn).toHaveBeenCalledWith("sandbox.mcp.unlistable server=b error=exit 1");
    expect(fx.queueOwnerNotice.mock.calls).toEqual([
      [UNLISTABLE_KEYS, { server: "a", error: "exit 1" }, "a"],
      [UNLISTABLE_KEYS, { server: "b", error: "exit 1" }, "b"],
    ]);
    expect(fx.flushOwnerNotices).toHaveBeenCalledOnce();
  });

  it("still checks the guard when loading the MCP servers fails, and does not throw", async () => {
    fx.loadMcpServers.mockRejectedValue(new Error("bad mcp.json"));
    fx.hook.mockResolvedValue({ continue: true });

    await expect(runSandboxChecks(fx.deps)).resolves.toBeUndefined();
    expect(fx.logger.warn).toHaveBeenCalledWith("sandbox.mcp.check_failed error=bad mcp.json");
    expect(fx.queueOwnerNotice).toHaveBeenCalledWith(
      GUARD_KEYS,
      { reason: `a Read of ${AUTH_ENV} was allowed` },
      "credential-guard",
    );
  });

  it("does not throw when the flush rejects", async () => {
    fx.hook.mockResolvedValue({ continue: true });
    fx.flushOwnerNotices.mockRejectedValue(new Error("slack down"));

    await expect(runSandboxChecks(fx.deps)).resolves.toBeUndefined();
    expect(fx.logger.warn).toHaveBeenCalledWith(
      "sandbox.check: owner notice flush failed: slack down",
    );
  });

  describe("secret scrubbing", () => {
    beforeEach(() => {
      scrubMock.mockImplementation((text) => `scrubbed(${text})`);
    });

    it("scrubs an unlistable server's error before logging and queueing it", async () => {
      fx.loadMcpServers.mockResolvedValue({ a: { command: "a-mcp" } });
      fx.listStdioServerTools.mockRejectedValue(new Error("token=abc"));

      await runSandboxChecks(fx.deps);

      expect(scrubMock).toHaveBeenCalledWith("token=abc");
      expect(fx.logger.warn).toHaveBeenCalledWith(
        "sandbox.mcp.unlistable server=a error=scrubbed(token=abc)",
      );
      expect(fx.queueOwnerNotice).toHaveBeenCalledWith(
        UNLISTABLE_KEYS,
        { server: "a", error: "scrubbed(token=abc)" },
        "a",
      );
    });

    it("scrubs the MCP check failure before logging it", async () => {
      fx.loadMcpServers.mockRejectedValue(new Error("token=abc"));

      await runSandboxChecks(fx.deps);

      expect(scrubMock).toHaveBeenCalledWith("token=abc");
      expect(fx.logger.warn).toHaveBeenCalledWith(
        "sandbox.mcp.check_failed error=scrubbed(token=abc)",
      );
    });

    it("scrubs the credential-guard failure before logging and queueing it", async () => {
      fx.hook.mockRejectedValue(new Error("token=abc"));

      await runSandboxChecks(fx.deps);

      const reason = "scrubbed(the guard threw: token=abc)";
      expect(scrubMock).toHaveBeenCalledWith("the guard threw: token=abc");
      expect(fx.logger.error).toHaveBeenCalledWith(`sandbox.credential_guard.failed: ${reason}`);
      expect(fx.queueOwnerNotice).toHaveBeenCalledWith(GUARD_KEYS, { reason }, "credential-guard");
    });
  });
});
