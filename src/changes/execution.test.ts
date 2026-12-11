import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  SDKMessage,
  SDKResultError,
  SDKResultSuccess,
  SDKSessionStateChangedMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { UUID } from "node:crypto";
import {
  executeChange,
  runClaude,
  runClaudeInWorktree,
  runWorktreeInstall,
  runWorktreeSetup,
  type RunClaudeDeps,
} from "./execution.js";
import {
  findRepoByName,
  getConfig,
  getConfigurationDir,
  getDataDir,
  getWorkerSettingsPath,
  type Config,
  type RepositoryConfig,
} from "../config.js";
import { setTokenFreeRemote } from "../repositories.js";
import { workerDataAccess, type DataAccess } from "../agentSandbox/credentialGuard.js";
import { clackSession, type ClackSessionRun, type ClackSessionParams } from "../claude/query.js";
import { resolveInstructionFile } from "../instructions.js";
import { createRunHandle } from "../claude/runHandle.js";
import { buildWorkerBashGuardHook } from "./workerBashGuard.js";
import { appendExecutionLog } from "./persistence.js";
import { buildClackTools } from "../tools/server.js";
import { loadSetupNotes } from "../memory/setupMemory.js";
import type { StagedIntent } from "../tools/types.js";
import type { WorktreeInfo } from "../worktrees.js";
import { buildWorkerContext } from "../tools/context.js";
import { isCodeChannel } from "../codeChannels/registry.js";
import { getActiveChange, type ActiveChangeState } from "./activeState.js";
import { stub } from "../testStubs.js";
import { prepareRepoServices } from "../repoServices/prepare.js";
import { MONITOR_WAITING_GUIDANCE } from "./monitorGuidance.js";

vi.mock("node:fs", async (importActual) => {
  const actual = await importActual<typeof import("node:fs")>();
  return { ...actual, existsSync: vi.fn(), readFileSync: vi.fn(actual.readFileSync) };
});
vi.mock("../secureDir.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../secureDir.js")>()),
  getSecureDirSync: () => "/secure",
}));
vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  return {
    ...actual,
    getConfig: vi.fn(actual.getConfig),
    findRepoByName: vi.fn(actual.findRepoByName),
  };
});
vi.mock("../repositories.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../repositories.js")>()),
  setTokenFreeRemote: vi.fn(async () => {}),
}));
vi.mock("../claude/query.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude/query.js")>()),
  clackSession: vi.fn(),
}));
vi.mock("../instructions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../instructions.js")>()),
  resolveInstructionFile: vi.fn(() => null),
}));
vi.mock("../skillPlugins.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../skillPlugins.js")>()),
  discoverEagerSkillPlugins: vi.fn(() => []),
}));
vi.mock("../agentSandbox/credentialGuard.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agentSandbox/credentialGuard.js")>();
  return { ...actual, workerDataAccess: vi.fn(actual.workerDataAccess) };
});
vi.mock("./workerBashGuard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./workerBashGuard.js")>()),
  buildWorkerBashGuardHook: vi.fn(),
}));
vi.mock("./persistence.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./persistence.js")>()),
  appendExecutionLog: vi.fn(),
}));
vi.mock("../sessions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessions.js")>()),
  addSessionUsage: vi.fn(async () => {}),
}));
vi.mock("../userRegistry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../userRegistry.js")>()),
  getUserRecord: vi.fn(async () => null),
}));
vi.mock("./workerSkillsCatalog.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./workerSkillsCatalog.js")>()),
  appendWorkerSkillsCatalog: vi.fn((prompt: string) => prompt),
}));
vi.mock("../memory/setupMemory.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../memory/setupMemory.js")>()),
  loadSetupNotes: vi.fn(async () => null),
}));
vi.mock("../tools/server.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tools/server.js")>();
  return { ...actual, buildClackTools: vi.fn(actual.buildClackTools) };
});
vi.mock("../tools/context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tools/context.js")>();
  return { ...actual, buildWorkerContext: vi.fn(actual.buildWorkerContext) };
});
vi.mock("./activeState.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./activeState.js")>();
  return { ...actual, getActiveChange: vi.fn(actual.getActiveChange) };
});
vi.mock("../codeChannels/registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../codeChannels/registry.js")>()),
  isCodeChannel: vi.fn(() => false),
}));
vi.mock("../repoServices/prepare.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../repoServices/prepare.js")>()),
  prepareRepoServices: vi.fn(async () => null),
}));
// Boundary mock: the worktree HEAD is the same before and after the run (no new commits)
// unless a test programs `mockRevparse` otherwise.
const { mockRevparse } = vi.hoisted(() => ({
  mockRevparse: vi.fn(async (_args: string[]) => "abc123\n"),
}));
vi.mock("simple-git", () => ({
  simpleGit: () => ({ revparse: mockRevparse }),
}));

// ============================================================================
// Helpers
// ============================================================================

const ACCESS: DataAccess = {
  readable: ["/data/repositories", "/data/worktrees/r/w"],
  readableFiles: ["/data/cache/files"],
  writable: ["/data/worktrees/r/w", "/tmp"],
  confineWrites: true,
};

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    repositories: [],
    ...overrides,
  } as Config;
}

/**
 * Build a `ClackSessionRun` whose `messages` iterable hangs until the driver's internal
 * AbortController fires (via `run.stop()` or external bridge), then throws an AbortError —
 * simulating a real SDK abort. Returns the run plus its driver controller so callers can
 * inspect or assert.
 */
function makeHangingRun(): ClackSessionRun {
  const driver = createRunHandle({
    push: () => {},
    closeInput: () => {},
  });
  const messages: AsyncIterable<SDKMessage> = {
    [Symbol.asyncIterator](): AsyncIterator<SDKMessage> {
      return {
        next(): Promise<IteratorResult<SDKMessage>> {
          return new Promise((_resolve, reject) => {
            driver.abortController.signal.addEventListener("abort", () => {
              const err = new Error("aborted by user");
              err.name = "AbortError";
              reject(err);
            });
          });
        },
      };
    },
  };
  return Object.assign(driver, { messages });
}

/**
 * RunClaudeDeps that returns a hanging run whose iterator only resolves when the run's
 * internal AbortController fires. `runClaude` wires its own timeout and the external
 * `abortController` option to `run.stop()`, which aborts that internal controller.
 */
function makeHangingDeps(): RunClaudeDeps {
  return {
    getConfig: vi.fn(() => makeConfig()),
    clackSession: vi.fn((_params: ClackSessionParams): ClackSessionRun => makeHangingRun()),
  };
}

// ============================================================================
// runClaude — timeout abort path
// ============================================================================

describe("runClaude — timeout abort", () => {
  it("returns timeout error when execution exceeds the configured timeout", async () => {
    const deps = makeHangingDeps();

    const result = await runClaude({
      prompt: "do something",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      // 0 minutes → setTimeout fires with 0ms delay, run.stop("timeout") aborts the
      // driver's internal controller, which is what the hanging iterator listens on.
      timeout: 0,
      _deps: deps,
    });

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("timed out"), `expected timeout error, got: ${result.error}`);
  });

  it("returns cancellation error when aborted without timeout", async () => {
    const ac = new AbortController();
    const deps = makeHangingDeps();

    // Abort externally before the (long) timeout fires; runClaude's bridge converts
    // ac.abort() → run.stop("aborted") → driver controller fires → iterator throws.
    const claudePromise = runClaude({
      prompt: "do something",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      timeout: 60,
      abortController: ac,
      _deps: deps,
    });
    queueMicrotask(() => ac.abort());
    const result = await claudePromise;

    assert.equal(result.success, false);
    assert.equal(result.error, "Execution cancelled");
  });

  it("returns early with empty prompt error without calling clackSession", async () => {
    let sessionCallCount = 0;
    const deps: RunClaudeDeps = {
      getConfig: vi.fn(() => makeConfig()),
      clackSession: (_params: ClackSessionParams): ClackSessionRun => {
        sessionCallCount++;
        throw new Error("clackSession should not be called");
      },
    };

    const result = await runClaude({
      prompt: "",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(result.success, false);
    assert.ok(result.error?.includes("empty prompt"));
    assert.equal(sessionCallCount, 0);
  });
});

// ============================================================================
// runClaude — usage capture
// ============================================================================

function makeRunFromMessages(messages: SDKMessage[]): ClackSessionRun {
  const driver = createRunHandle({ push: () => {}, closeInput: () => {} });
  const iterable: AsyncIterable<SDKMessage> = {
    async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
      for (const m of messages) yield m;
    },
  };
  return Object.assign(driver, { messages: iterable });
}

function resultSuccessWithUsage(text: string, usage: SDKResultSuccess["usage"]): SDKResultSuccess {
  return {
    type: "result",
    subtype: "success",
    result: text,
    duration_ms: 0,
    duration_api_ms: 0,
    is_error: false,
    num_turns: 1,
    stop_reason: null,
    total_cost_usd: 0.75,
    usage,
    modelUsage: {},
    permission_denials: [],
    uuid: "00000000-0000-0000-0000-000000000000" as UUID,
    session_id: "test",
  };
}

describe("runClaude — usage capture", () => {
  it("surfaces usage from the result message", async () => {
    const resultMsg = resultSuccessWithUsage("done", {
      input_tokens: 50,
      output_tokens: 12,
      cache_read_input_tokens: 200,
      cache_creation_input_tokens: 8,
    } as SDKResultSuccess["usage"]);
    const deps: RunClaudeDeps = {
      getConfig: vi.fn(() => makeConfig()),
      clackSession: vi.fn(() => makeRunFromMessages([resultMsg])),
    };

    const result = await runClaude({
      prompt: "do something",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(result.success, true);
    assert.deepEqual(result.usage, {
      inputTokens: 50,
      outputTokens: 12,
      cacheReadTokens: 200,
      cacheCreationTokens: 8,
      costUsd: 0.75,
    });
  });
});

// ============================================================================
// runClaude — settling past a result
// ============================================================================

function sessionIdle(): SDKSessionStateChangedMessage {
  return {
    type: "system",
    subtype: "session_state_changed",
    state: "idle",
    uuid: "00000000-0000-0000-0000-000000000002" as UUID,
    session_id: "test",
  };
}

function resultError(error: string): SDKResultError {
  return stub<SDKResultError>({
    type: "result",
    subtype: "error_during_execution",
    is_error: true,
    errors: [error],
    usage: {} as SDKResultError["usage"],
    modelUsage: {},
    total_cost_usd: 0,
    session_id: "test",
  });
}

function isIdle(message: SDKMessage): boolean {
  return (
    message.type === "system" &&
    message.subtype === "session_state_changed" &&
    message.state === "idle"
  );
}

/**
 * A run that yields `messages`, then either throws `after` or hangs until the run is
 * stopped (rejecting with an AbortError, like the SDK). `shouldSettle` decides when
 * `runClaude` stops reading.
 */
function makeSettlingRun(
  messages: SDKMessage[],
  shouldSettle: (message: SDKMessage) => boolean,
  after?: Error,
): ClackSessionRun {
  const driver = createRunHandle({ push: () => {}, closeInput: () => {}, shouldSettle });
  const iterable: AsyncIterable<SDKMessage> = {
    async *[Symbol.asyncIterator](): AsyncGenerator<SDKMessage> {
      for (const m of messages) yield m;
      if (after) throw after;
      await new Promise<never>((_resolve, reject) => {
        const abort = () => {
          const err = new Error("aborted by user");
          err.name = "AbortError";
          reject(err);
        };
        if (driver.abortController.signal.aborted) abort();
        else driver.abortController.signal.addEventListener("abort", abort, { once: true });
      });
    },
  };
  return Object.assign(driver, { messages: iterable });
}

describe("runClaude — settling past a result", () => {
  const usage = {} as SDKResultSuccess["usage"];

  function runWith(run: ClackSessionRun, extra: { abortController?: AbortController } = {}) {
    return runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      timeout: 1,
      ...extra,
      _deps: { getConfig: vi.fn(() => makeConfig()), clackSession: vi.fn(() => run) },
    });
  }

  beforeEach(() => {
    vi.mocked(existsSync).mockReturnValue(false);
  });

  it("reads past a result until the run settles and keeps the last result's text", async () => {
    const shouldSettle = vi.fn(isIdle);
    const idle = sessionIdle();
    const run = makeSettlingRun(
      [resultSuccessWithUsage("first", usage), resultSuccessWithUsage("second", usage), idle],
      shouldSettle,
    );

    const result = await runWith(run);

    expect(result).toMatchObject({ success: true, text: "second" });
    expect(shouldSettle).toHaveBeenCalledTimes(3);
    expect(shouldSettle).toHaveLastReturnedWith(true);
    expect(shouldSettle).toHaveBeenLastCalledWith(idle);
  });

  it("fails when a later result fails after a success", async () => {
    const run = makeSettlingRun(
      [resultSuccessWithUsage("first", usage), resultError("boom"), sessionIdle()],
      isIdle,
    );

    const result = await runWith(run);

    expect(result.success).toBe(false);
    expect(result.error).toContain("boom");
  });

  describe("while waiting for the run to settle", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("stops the run and reports the timeout", async () => {
      const shouldSettle = vi.fn(() => false);
      const run = makeSettlingRun([resultSuccessWithUsage("first", usage)], shouldSettle);
      const stop = vi.spyOn(run, "stop");

      const pending = runWith(run);
      await vi.advanceTimersByTimeAsync(60_001);
      const result = await pending;

      expect(shouldSettle).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledWith("timeout");
      expect(result.success).toBe(false);
      expect(result.error).toBe("Execution timed out after 1 minutes");
    });

    it("reports a cancellation when stopped", async () => {
      const shouldSettle = vi.fn(() => false);
      const ac = new AbortController();
      const run = makeSettlingRun([resultSuccessWithUsage("first", usage)], shouldSettle);

      const pending = runWith(run, { abortController: ac });
      await vi.advanceTimersByTimeAsync(0);
      expect(shouldSettle).toHaveBeenCalledTimes(1);
      ac.abort();
      const result = await pending;

      expect(result.success).toBe(false);
      expect(result.error).toBe("Execution cancelled");
    });
  });

  it("reports an SDK error thrown after the first result", async () => {
    const run = makeSettlingRun(
      [resultSuccessWithUsage("first", usage)],
      () => false,
      new Error("stream broke"),
    );

    const result = await runWith(run);

    expect(result.success).toBe(false);
    expect(result.error).toBe("Agent SDK error: stream broke");
  });
});

// ============================================================================
// runClaude — worker settings forwarding
// ============================================================================

describe("runClaude — worker settings forwarding", () => {
  beforeEach(() => {
    vi.mocked(existsSync).mockReset();
  });

  function captureOptions(): {
    deps: RunClaudeDeps;
    getOptions: () => ClackSessionParams["options"];
  } {
    const clackSession = vi.fn((_params: ClackSessionParams) =>
      makeRunFromMessages([resultSuccessWithUsage("ok", {} as SDKResultSuccess["usage"])]),
    );
    return {
      deps: { getConfig: vi.fn(() => makeConfig()), clackSession },
      getOptions: () => clackSession.mock.calls[0]![0].options,
    };
  }

  it("forwards the absolute settings path when the file exists", async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    const { deps, getOptions } = captureOptions();

    await runClaude({
      prompt: "go",
      cwd: "/some/worktree/path",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(getOptions()?.settings, getWorkerSettingsPath());
    // Absolute + independent of the per-run worktree cwd.
    assert.ok(!String(getOptions()?.settings).startsWith("/some/worktree/path/"));
  });

  it("omits settings when the file is absent (isolation mode)", async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    const { deps, getOptions } = captureOptions();

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(getOptions()?.settings, undefined);
  });

  it("runs only its own MCP servers, ignoring the worktree's project config", async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    const { deps, getOptions } = captureOptions();

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(getOptions()?.strictMcpConfig, true);
  });

  it("keeps the bash guard hook registered regardless of settings presence", async () => {
    for (const present of [true, false]) {
      vi.mocked(existsSync).mockReturnValue(present);
      const { deps, getOptions } = captureOptions();

      await runClaude({
        prompt: "go",
        cwd: "/tmp",
        tools: [],
        toolRedactions: new Map(),
        dataAccess: ACCESS,
        _deps: deps,
      });

      assert.equal(getOptions()?.hooks?.PreToolUse?.length, 1);
    }
  });

  it("points the bash guard at the credentials directory", async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    const { deps } = captureOptions();

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(vi.mocked(buildWorkerBashGuardHook).mock.calls[0]?.[0].credentialsDir, "/secure");
  });

  it("gives the run its data access and the bash guard its allowed data paths", async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    const clackSession = vi.fn((_params: ClackSessionParams) =>
      makeRunFromMessages([resultSuccessWithUsage("ok", {} as SDKResultSuccess["usage"])]),
    );

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: { getConfig: vi.fn(() => makeConfig()), clackSession },
    });

    assert.equal(clackSession.mock.calls[0]![0].dataAccess, ACCESS);
    const paths = vi.mocked(buildWorkerBashGuardHook).mock.lastCall?.[0];
    assert.equal(paths?.dataDir, getDataDir());
    assert.deepEqual(paths?.allowedDataPaths, [
      "/data/repositories",
      "/data/worktrees/r/w",
      "/data/cache/files",
      "/tmp",
    ]);
  });

  it("asks the CLI to emit session state events", async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    const { deps, getOptions } = captureOptions();

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(getOptions()?.env?.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, "1");
  });

  it("passes only the git identity and session-state flag as env extras, never the process environment", async () => {
    vi.mocked(existsSync).mockReturnValue(false);
    const { deps, getOptions } = captureOptions();

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.deepEqual(Object.keys(getOptions()?.env ?? {}).sort(), [
      "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
      "GIT_AUTHOR_EMAIL",
      "GIT_AUTHOR_NAME",
      "GIT_COMMITTER_EMAIL",
      "GIT_COMMITTER_NAME",
    ]);
  });
});

// ============================================================================
// runClaude — model selection
// ============================================================================

describe("runClaude — model selection", () => {
  function captureOptionsWithConfig(overrides: Partial<Config>): {
    deps: RunClaudeDeps;
    getOptions: () => ClackSessionParams["options"];
  } {
    const clackSession = vi.fn((_params: ClackSessionParams) =>
      makeRunFromMessages([resultSuccessWithUsage("ok", {} as SDKResultSuccess["usage"])]),
    );
    return {
      deps: { getConfig: vi.fn(() => makeConfig(overrides)), clackSession },
      getOptions: () => clackSession.mock.calls[0]![0].options,
    };
  }

  it("uses claudeCode.workerModel when set", async () => {
    const { deps, getOptions } = captureOptionsWithConfig({
      claudeCode: { model: "sonnet", workerModel: "opus" },
    });

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(getOptions()?.model, "opus");
  });

  it("falls back to claudeCode.model when workerModel is unset", async () => {
    const { deps, getOptions } = captureOptionsWithConfig({
      claudeCode: { model: "sonnet" },
    });

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(getOptions()?.model, "sonnet");
  });

  it("passes undefined when neither model is configured", async () => {
    const { deps, getOptions } = captureOptionsWithConfig({ claudeCode: {} });

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.equal(getOptions()?.model, undefined);
  });

  it("never receives built-in topics — worker sessions bypass the instruction cascade", async () => {
    const { deps, getOptions } = captureOptionsWithConfig({ claudeCode: {} });

    await runClaude({
      prompt: "go",
      cwd: "/tmp",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: deps,
    });

    assert.ok(!("preAttachedTopics" in (getOptions() ?? {})));
  });
});

// ============================================================================
// runClaudeInWorktree — scoped remote
// ============================================================================

describe("runClaudeInWorktree — scoped remote", () => {
  const REPO: RepositoryConfig = {
    name: "my-repo",
    url: "https://github.com/acme/my-repo.git",
    description: "",
  };

  let config: Config;

  beforeEach(() => {
    config = makeConfig({ repositories: [REPO] });
    vi.mocked(getConfig).mockReturnValue(config);
    vi.mocked(setTokenFreeRemote).mockReset().mockResolvedValue(undefined);
  });

  function runInWorktree(): ReturnType<typeof runClaudeInWorktree> {
    return runClaudeInWorktree("my-repo", {
      // An empty prompt makes runClaude return before it starts a session.
      prompt: "",
      cwd: "/data/worktrees/my-repo/w",
      tools: [],
      toolRedactions: new Map(),
      dataAccess: ACCESS,
      _deps: makeHangingDeps(),
    });
  }

  it("points the worktree remote at the token-free URL when the repo is found", async () => {
    vi.mocked(findRepoByName).mockReturnValue(REPO);

    await runInWorktree();

    expect(findRepoByName).toHaveBeenCalledWith("my-repo", config);
    expect(setTokenFreeRemote).toHaveBeenCalledExactlyOnceWith(
      "/data/worktrees/my-repo/w",
      REPO.url,
    );
  });

  it("does not touch the remote when the repo is not found", async () => {
    vi.mocked(findRepoByName).mockReturnValue(undefined);

    await runInWorktree();

    expect(setTokenFreeRemote).not.toHaveBeenCalled();
  });
});

// ============================================================================
// runWorktreeSetup / runWorktreeInstall — data access
// ============================================================================

describe("worktree setup and install runs — data access", () => {
  const WORKTREE = "/data/worktrees/my-repo/w";

  beforeEach(() => {
    vi.mocked(getConfig).mockReturnValue(makeConfig());
    vi.mocked(findRepoByName).mockReturnValue(undefined);
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(resolveInstructionFile).mockReturnValue("/instructions/steps.md");
    vi.mocked(readFileSync).mockReturnValue("run the steps");
    vi.mocked(workerDataAccess).mockReturnValue(ACCESS);
    vi.mocked(clackSession).mockImplementation(() =>
      makeRunFromMessages([resultSuccessWithUsage("ok", {} as SDKResultSuccess["usage"])]),
    );
  });

  it("runs the setup with the worker data access, the repo's configuration folder readable", async () => {
    await runWorktreeSetup("my-repo", WORKTREE);

    expect(workerDataAccess).toHaveBeenCalledWith({
      worktreePath: WORKTREE,
      extraReadable: [join(getConfigurationDir(), "my-repo")],
    });
    expect(clackSession).toHaveBeenCalledWith(expect.objectContaining({ dataAccess: ACCESS }));
  });

  it("runs the install with the worker data access for the worktree", async () => {
    await runWorktreeInstall("my-repo", WORKTREE);

    expect(workerDataAccess).toHaveBeenCalledWith({ worktreePath: WORKTREE });
    expect(clackSession).toHaveBeenCalledWith(expect.objectContaining({ dataAccess: ACCESS }));
  });
});

// ============================================================================
// executeChange — reply without changes
// ============================================================================

describe("executeChange — reply without changes", () => {
  const worktree: WorktreeInfo = {
    repoName: "my-repo",
    branchName: "clack/fix/question",
    worktreePath: "/tmp/worktrees/my-repo/w1",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  function stageIntents(intents: StagedIntent[]): void {
    vi.mocked(buildClackTools).mockImplementation((ctx) => ({
      ...actualBuildClackTools(ctx),
      getStagedIntents: () => new Map(intents.map((intent, i) => [`ref-${i}`, intent])),
    }));
  }

  let actualBuildClackTools: typeof buildClackTools;

  beforeEach(async () => {
    actualBuildClackTools = (
      await vi.importActual<typeof import("../tools/server.js")>("../tools/server.js")
    ).buildClackTools;
    vi.mocked(getConfig).mockReturnValue(makeConfig());
    vi.mocked(findRepoByName).mockReturnValue(undefined);
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(resolveInstructionFile).mockReturnValue(null);
    vi.mocked(loadSetupNotes).mockResolvedValue(null);
    vi.mocked(clackSession).mockImplementation(() =>
      makeRunFromMessages([resultSuccessWithUsage("done", {} as SDKResultSuccess["usage"])]),
    );
  });

  function run() {
    return executeChange({
      plan: { branchName: worktree.branchName, description: "Is X done?", targetRepo: "my-repo" },
      worktree,
      request: {
        userId: "U001",
        userDisplayName: "Fiona",
        message: "is X done?",
        triggerType: "mentions",
        channel: "C001",
        messageTs: "1.0",
      },
      sessionId: "s1",
    });
  }

  it("succeeds with the reply when the worker replied and made no commits", async () => {
    stageIntents([{ type: "worker_reply", message: "Yes, X already ships." }]);

    const result = await run();

    expect(result).toMatchObject({
      success: true,
      reply: "Yes, X already ships.",
      summary: "Yes, X already ships.",
    });
    expect(appendExecutionLog).toHaveBeenCalledWith(
      worktree.branchName,
      "Worker replied without changes",
    );
  });

  it("uses the last staged reply", async () => {
    stageIntents([
      { type: "worker_reply", message: "First" },
      { type: "worker_reply", message: "Second" },
    ]);

    const result = await run();

    expect(result.reply).toBe("Second");
  });

  it("fails as a no-op when the worker made no commits and gave no reply", async () => {
    stageIntents([]);

    const result = await run();

    expect(result.success).toBe(false);
    expect(result.reply).toBeUndefined();
    expect(result.error).toContain("Worker completed without making any commits");
  });

  it("succeeds when the worker made no commits and the branch's PR is already open", async () => {
    stageIntents([]);
    const prUrl = "https://github.com/org/my-repo/pull/7";
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ prUrl }));

    const result = await run();

    expect(getActiveChange).toHaveBeenCalledWith("s1");
    expect(result).toMatchObject({ success: true, summary: "Changes implemented" });
    expect(appendExecutionLog).toHaveBeenCalledWith(
      worktree.branchName,
      `Worker finished without changes; PR open: ${prUrl}`,
    );
  });

  it("tells the worker about reply_without_changes in its system prompt", async () => {
    stageIntents([]);

    await run();

    const params = vi.mocked(clackSession).mock.lastCall![0];
    expect(String(params.options.systemPrompt)).toContain("call reply_without_changes");
  });

  it("gives the worker the Monitor tool and its waiting guidance", async () => {
    stageIntents([]);

    await run();

    const params = vi.mocked(clackSession).mock.lastCall![0];
    expect(params.options.tools).toContain("Monitor");
    expect(String(params.options.systemPrompt)).toContain(MONITOR_WAITING_GUIDANCE);
  });
});

// ============================================================================
// executeChange — push reporting
// ============================================================================

describe("executeChange — push reporting", () => {
  const worktree: WorktreeInfo = {
    repoName: "my-repo",
    branchName: "clack/fix/pushed",
    worktreePath: "/tmp/worktrees/my-repo/w3",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  let actualBuildClackTools: typeof buildClackTools;

  /** The worker's tools stage `intents` and, when `pushed`, record a push on the run's context. */
  function workerRun(opts: { intents: StagedIntent[]; pushed: boolean }): void {
    vi.mocked(buildClackTools).mockImplementation((ctx) => {
      if (opts.pushed && ctx.mode === "worker") ctx.pushState.pushed = true;
      return {
        ...actualBuildClackTools(ctx),
        getStagedIntents: () => new Map(opts.intents.map((intent, i) => [`ref-${i}`, intent])),
      };
    });
  }

  beforeEach(async () => {
    actualBuildClackTools = (
      await vi.importActual<typeof import("../tools/server.js")>("../tools/server.js")
    ).buildClackTools;
    vi.mocked(getConfig).mockReturnValue(makeConfig());
    vi.mocked(findRepoByName).mockReturnValue(undefined);
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(resolveInstructionFile).mockReturnValue(null);
    vi.mocked(loadSetupNotes).mockResolvedValue(null);
    vi.mocked(clackSession).mockImplementation(() =>
      makeRunFromMessages([resultSuccessWithUsage("done", {} as SDKResultSuccess["usage"])]),
    );
  });

  function run() {
    return executeChange({
      plan: { branchName: worktree.branchName, description: "Fix it", targetRepo: "my-repo" },
      worktree,
      request: {
        userId: "U001",
        message: "fix it",
        triggerType: "mentions",
        channel: "C001",
        messageTs: "1.0",
      },
      sessionId: "s1",
    });
  }

  function commitDuringRun(): void {
    mockRevparse.mockResolvedValueOnce("abc123\n").mockResolvedValueOnce("def456\n");
  }

  it("reports a push on a run that committed and pushed", async () => {
    commitDuringRun();
    workerRun({ intents: [], pushed: true });

    const result = await run();

    expect(result).toMatchObject({ success: true, pushed: true });
  });

  it("reports no push on a run that committed without pushing", async () => {
    commitDuringRun();
    workerRun({ intents: [], pushed: false });

    const result = await run();

    expect(result.success).toBe(true);
    expect(result).not.toHaveProperty("pushed");
  });

  it("reports a push on a reply-only run that pushed", async () => {
    workerRun({ intents: [{ type: "worker_reply", message: "Done." }], pushed: true });

    const result = await run();

    expect(result).toMatchObject({ success: true, reply: "Done.", pushed: true });
  });

  it("reports no push on a reply-only run that did not push", async () => {
    workerRun({ intents: [{ type: "worker_reply", message: "Done." }], pushed: false });

    const result = await run();

    expect(result).toMatchObject({ success: true, reply: "Done." });
    expect(result).not.toHaveProperty("pushed");
  });
});

// ============================================================================
// executeChange — Slack delivery
// ============================================================================

describe("executeChange — Slack delivery", () => {
  const worktree: WorktreeInfo = {
    repoName: "my-repo",
    branchName: "clack/fix/delivery",
    worktreePath: "/tmp/worktrees/my-repo/w2",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  beforeEach(() => {
    vi.mocked(getConfig).mockReturnValue(makeConfig());
    vi.mocked(findRepoByName).mockReturnValue(undefined);
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(resolveInstructionFile).mockReturnValue(null);
    vi.mocked(loadSetupNotes).mockResolvedValue(null);
    vi.mocked(clackSession).mockImplementation(() =>
      makeRunFromMessages([resultSuccessWithUsage("done", {} as SDKResultSuccess["usage"])]),
    );
  });

  function run() {
    return executeChange({
      plan: { branchName: worktree.branchName, description: "Fix it", targetRepo: "my-repo" },
      worktree,
      request: {
        userId: "U001",
        message: "fix it",
        triggerType: "mentions",
        channel: "C001",
        messageTs: "1.0",
      },
      sessionId: "s1",
    });
  }

  it("posts top-level for an implement run in a code channel", async () => {
    vi.mocked(isCodeChannel).mockReturnValue(true);

    await run();

    expect(isCodeChannel).toHaveBeenCalledWith("C001");
    expect(buildWorkerContext).toHaveBeenCalledWith(expect.objectContaining({ topLevel: true }));
  });

  it("posts in the thread outside a code channel", async () => {
    vi.mocked(isCodeChannel).mockReturnValue(false);

    await run();

    expect(vi.mocked(buildWorkerContext).mock.lastCall?.[0]).not.toHaveProperty("topLevel");
  });
});

// ============================================================================
// executeChange — repo services
// ============================================================================

describe("executeChange — repo services", () => {
  const worktree: WorktreeInfo = {
    repoName: "my-repo",
    branchName: "clack/fix/services",
    worktreePath: "/tmp/worktrees/my-repo/worker-3",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  beforeEach(() => {
    vi.mocked(getConfig).mockReturnValue(makeConfig());
    vi.mocked(findRepoByName).mockReturnValue(undefined);
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(resolveInstructionFile).mockReturnValue(null);
    vi.mocked(loadSetupNotes).mockResolvedValue(null);
    vi.mocked(clackSession).mockImplementation(() =>
      makeRunFromMessages([resultSuccessWithUsage("done", {} as SDKResultSuccess["usage"])]),
    );
  });

  function run() {
    return executeChange({
      plan: { branchName: worktree.branchName, description: "Fix it", targetRepo: "my-repo" },
      worktree,
      request: {
        userId: "U001",
        message: "fix it",
        triggerType: "mentions",
        channel: "C001",
        messageTs: "1.0",
      },
      sessionId: "s1",
    });
  }

  function sessionOptions() {
    return vi.mocked(clackSession).mock.lastCall![0].options;
  }

  it("runs with only the git identity and session-state env when the repository declares no services", async () => {
    vi.mocked(prepareRepoServices).mockResolvedValue(null);

    await run();

    expect(prepareRepoServices).toHaveBeenCalledWith("my-repo", "s1");
    expect(Object.keys(sessionOptions().env ?? {}).sort()).toEqual([
      "CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS",
      "GIT_AUTHOR_EMAIL",
      "GIT_AUTHOR_NAME",
      "GIT_COMMITTER_EMAIL",
      "GIT_COMMITTER_NAME",
    ]);
    expect(String(sessionOptions().systemPrompt)).not.toContain("SERVICES");
  });

  it("passes a ready service's env and prompt section to the run", async () => {
    vi.mocked(prepareRepoServices).mockResolvedValue([
      {
        name: "db",
        image: "mongo:7",
        ready: true,
        host: "127.0.0.1",
        port: 41873,
        runEnv: { ACME_DB_URL: "mongodb://{host}:{port}" },
      },
    ]);

    await run();

    expect(sessionOptions().env).toMatchObject({
      ACME_DB_URL: "mongodb://127.0.0.1:41873",
      CLACK_SERVICE_SLOT: "worker-3",
    });
    expect(String(sessionOptions().systemPrompt)).toContain("SERVICES");
    expect(appendExecutionLog).toHaveBeenCalledWith(
      worktree.branchName,
      "Repo services: db ready at 127.0.0.1:41873",
    );
  });

  it("marks an unavailable service in the prompt and sets none of its env", async () => {
    vi.mocked(prepareRepoServices).mockResolvedValue([
      { name: "db", image: "mongo:7", ready: false, reason: "image pull failed" },
    ]);

    await run();

    expect(String(sessionOptions().systemPrompt)).toContain("UNAVAILABLE");
    expect(sessionOptions().env).not.toHaveProperty("ACME_DB_URL");
    expect(appendExecutionLog).toHaveBeenCalledWith(
      worktree.branchName,
      "Repo services: db unavailable (image pull failed)",
    );
  });
});
