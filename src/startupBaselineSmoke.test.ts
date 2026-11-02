import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import type {
  Query,
  SDKControlGetContextUsageResponse,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  runBaselineSmoke,
  defaultBaselineSmokeDeps,
  type BaselineSmokeDeps,
} from "./startupBaselineSmoke.js";
import type { clackQuery } from "./claude/query.js";
import type { captureContextUsage, formatBaselineContextLine } from "./claude/contextUsage.js";
import { stub } from "./testStubs.js";
import type { Config } from "./config.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type MockClackQuery = ReturnType<typeof vi.fn<typeof clackQuery>>;

/** Build an async iterable from an array of fake SDK messages. Matches the pattern
 *  used in src/claude/testMcp.test.ts. */
function asyncIterableOf(items: object[]): AsyncIterable<SDKMessage> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) {
        yield item as SDKMessage;
      }
    },
  };
}

type ClackQueryParams = Parameters<typeof clackQuery>[0];

/** The fake `clackQuery` reply: hands `query` to `onQuery`, then streams `items`. */
function answer(
  params: ClackQueryParams,
  items: object[],
  query: Query = stub<Query>({}),
): AsyncIterable<SDKMessage> {
  params.onQuery?.(query);
  return asyncIterableOf(items);
}

const REPORT = stub<SDKControlGetContextUsageResponse>({ totalTokens: 1234 });

interface LogCall {
  level: "info" | "warn";
  message: string;
}

function makeLogger(calls: LogCall[]): BaselineSmokeDeps["logger"] {
  return {
    info: (message: string) => {
      calls.push({ level: "info", message });
    },
    warn: (message: string) => {
      calls.push({ level: "warn", message });
    },
  };
}

const stubBuildQueryContext: BaselineSmokeDeps["buildQueryContext"] = (params) => ({
  mode: "query",
  ...params,
  cronUserSchedules: params.cronUserSchedules ?? false,
});

const stubBuildClackTools: BaselineSmokeDeps["buildClackTools"] = () => ({
  mcpServers: {},
  toolNames: [],
  toolRedactions: new Map(),
  connectionNotes: [],
  connectionToolNames: new Set(),
  getResult: () => null,
  getRenderedBlocks: () => null,
  getStagedIntents: () => new Map(),
  getToolCallHistory: () => [],
  isSkipped: () => false,
  getAttentionLevel: () => null,
  getDeliveryMode: () => null,
  isPostedTopLevel: () => false,
  getEscalateToOwner: () => null,
});

function makeDeps(
  mockQuery: MockClackQuery,
  calls: LogCall[],
  loadMcp?: BaselineSmokeDeps["loadAlwaysOnMcpServers"],
): BaselineSmokeDeps {
  return {
    ...defaultBaselineSmokeDeps,
    clackQuery: mockQuery,
    getConfiguredMcpServerNames: () => [],
    loadAlwaysOnMcpServers: loadMcp ?? (() => Promise.resolve(undefined)),
    // Stub so tests don't need the global getConfig() state or the disk cascade.
    buildSystemPrompt: (options) => `SYSTEM_PROMPT_FOR_${options?.role ?? "unknown"}`,
    // Stubs so tests don't hit the real tool registry / plugin loader.
    buildPrompt: () => "USER_PROMPT",
    buildQueryContext: stubBuildQueryContext,
    buildClackTools: stubBuildClackTools,
    discoverEagerSkillPlugins: () => [],
    discoverSkillPluginInfo: () => [],
    prepareSkillsSession: defaultBaselineSmokeDeps.prepareSkillsSession,
    ensureSystemDownloadsDir: vi.fn(async () => "/downloads/_system"),
    runSandboxChecks: vi.fn<BaselineSmokeDeps["runSandboxChecks"]>(async () => undefined),
    captureContextUsage: vi.fn<typeof captureContextUsage>(async () => REPORT),
    formatBaselineContextLine: vi.fn<typeof formatBaselineContextLine>(
      (tier) => `baseline.context role=${tier}`,
    ),
    logger: makeLogger(calls),
  };
}

function makeConfig(): Config {
  return {
    slack: {
      botToken: "xoxb-test",
      appToken: "xapp-test",
      signingSecret: "s",
      fetchAndStoreUsername: false,
      sendErrorsAsDM: false,
    },
    reactions: { trigger: "robot_face" },
    directMessages: { enabled: false, dmType: "assistant" },
    mentions: { enabled: false },
    repositories: [
      { name: "repo", url: "https://github.com/x/y.git", description: "x", branch: "main" },
    ],
    git: { pullIntervalMinutes: 60, shallowClone: true, cloneDepth: 1 },
    sessions: { cleanupIntervalMinutes: 60 },
    claudeCode: { model: "sonnet" },
  };
}

/** Build a fake assistant-message-shaped plain object. The production extractor sums
 *  `input_tokens + cache_creation_input_tokens + cache_read_input_tokens` from
 *  `message.message.usage`; we split the requested total across the three fields so
 *  the test exercises the sum path rather than any single field. */
function fakeAssistantMessage(tokens: number | undefined): object {
  return {
    type: "assistant",
    message:
      tokens !== undefined
        ? {
            usage: {
              input_tokens: Math.floor(tokens / 3),
              cache_creation_input_tokens: Math.floor(tokens / 3),
              cache_read_input_tokens: tokens - 2 * Math.floor(tokens / 3),
            },
          }
        : {},
    parent_tool_use_id: null,
    uuid: "u",
    session_id: "s",
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("runBaselineSmoke", () => {
  let mockQuery: MockClackQuery;

  beforeEach(() => {
    mockQuery = vi.fn<typeof clackQuery>();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("logs a single summary line with all roles when queries succeed", async () => {
    const tokensPerCall = [12000, 24000, 36000, 48000];
    let callIdx = 0;
    mockQuery.mockImplementation((params) => {
      const t = tokensPerCall[callIdx++];
      return answer(params, [fakeAssistantMessage(t)]);
    });

    const calls: LogCall[] = [];
    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, makeDeps(mockQuery, calls));

    assert.equal(mockQuery.mock.calls.length, 4);
    const summaries = calls.filter((c) => c.message.startsWith("Current tokens usage per role"));
    assert.equal(summaries.length, 1);
    assert.equal(
      summaries[0].message,
      "Current tokens usage per role: user: 12000, dev: 24000, admin: 36000, owner: 48000",
    );
    assert.equal(calls.filter((c) => c.level === "warn").length, 0);
  });

  it("marks a role as error in the summary and warns when its stream yields nothing", async () => {
    let callIdx = 0;
    mockQuery.mockImplementation((params) => {
      callIdx++;
      if (callIdx === 2) {
        return answer(params, []);
      }
      return answer(params, [fakeAssistantMessage(10000 * callIdx)]);
    });

    const calls: LogCall[] = [];
    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, makeDeps(mockQuery, calls));

    assert.equal(mockQuery.mock.calls.length, 4);
    const summaries = calls.filter((c) => c.message.startsWith("Current tokens usage per role"));
    const warns = calls.filter((c) => c.level === "warn");
    assert.equal(summaries.length, 1);
    assert.equal(
      summaries[0].message,
      "Current tokens usage per role: user: 10000, dev: error, admin: 30000, owner: 40000",
    );
    assert.equal(warns.length, 1);
    assert.match(warns[0].message, /baseline\.tokens\.failed role=dev/);
    assert.match(warns[0].message, /stream ended before any assistant turn/);
  });

  it("marks each role as error when loadAlwaysOnMcpServers rejects", async () => {
    const calls: LogCall[] = [];
    await assert.doesNotReject(() =>
      runBaselineSmoke(
        makeConfig(),
        {},
        makeDeps(mockQuery, calls, () => Promise.reject(new Error("mcp boom"))),
      ),
    );
    assert.equal(mockQuery.mock.calls.length, 0);
    expect(calls.filter((c) => c.level === "warn").map((c) => c.message)).toEqual([
      "baseline.tokens.failed role=user error=mcp boom",
      "baseline.tokens.failed role=dev error=mcp boom",
      "baseline.tokens.failed role=admin error=mcp boom",
      "baseline.tokens.failed role=owner error=mcp boom",
    ]);
    expect(calls).toContainEqual({
      level: "info",
      message: "Current tokens usage per role: user: error, dev: error, admin: error, owner: error",
    });
  });

  it("logs stage=load-mcp and measures nothing when the registry can't be resolved", async () => {
    const calls: LogCall[] = [];
    const deps: BaselineSmokeDeps = {
      ...makeDeps(mockQuery, calls),
      getConfiguredMcpServerNames: () => {
        throw new Error("registry boom");
      },
    };

    await assert.doesNotReject(() => runBaselineSmoke(makeConfig(), {}, deps));

    assert.equal(mockQuery.mock.calls.length, 0);
    expect(calls).toEqual([
      { level: "warn", message: "baseline.tokens.failed stage=load-mcp error=registry boom" },
    ]);
  });

  it("loads and measures only the servers each role can see", async () => {
    mockQuery.mockImplementation((params) => answer(params, [fakeAssistantMessage(1000)]));
    const loadMcp = vi.fn<BaselineSmokeDeps["loadAlwaysOnMcpServers"]>(async (registry) =>
      "prod-db" in registry ? { "prod-db": { type: "stdio", command: "db", args: [] } } : undefined,
    );
    const buildPrompt = vi.fn<BaselineSmokeDeps["buildPrompt"]>(() => "USER_PROMPT");
    const deps: BaselineSmokeDeps = {
      ...makeDeps(mockQuery, [], loadMcp),
      getConfiguredMcpServerNames: () => ["prod-db"],
      buildPrompt,
    };
    const config: Config = {
      ...makeConfig(),
      mcpServers: {
        "prod-db": { alwaysLoad: true, description: "Prod database", minRole: "admin" },
      },
    };

    await runBaselineSmoke(config, { timeoutMs: 5000 }, deps);

    const devIndex = 1;
    const adminIndex = 2;
    expect(loadMcp.mock.calls[devIndex]![0]).not.toHaveProperty(["prod-db"]);
    expect(buildPrompt.mock.calls[devIndex]![1]?.mcpRegistry).not.toHaveProperty(["prod-db"]);
    expect(mockQuery.mock.calls[devIndex]![0].options.mcpServers).not.toHaveProperty(["prod-db"]);

    expect(loadMcp.mock.calls[adminIndex]![0]).toHaveProperty(["prod-db"]);
    expect(buildPrompt.mock.calls[adminIndex]![1]?.mcpRegistry).toHaveProperty(["prod-db"]);
    expect(mockQuery.mock.calls[adminIndex]![0].options.mcpServers).toHaveProperty(["prod-db"]);
  });

  it("resolves the session-less downloads placeholder before handing servers onward", async () => {
    mockQuery.mockImplementation((params) => answer(params, [fakeAssistantMessage(1000)]));
    const ensureSystemDownloadsDir = vi.fn<BaselineSmokeDeps["ensureSystemDownloadsDir"]>(
      async () => "/downloads/_system",
    );

    const calls: LogCall[] = [];
    const deps: BaselineSmokeDeps = {
      ...makeDeps(mockQuery, calls, async () => ({
        github: {
          type: "stdio",
          command: "github-mcp-server",
          args: [],
          env: { OUT: "${CLACK_SESSION_DOWNLOADS_DIR}" },
        },
      })),
      ensureSystemDownloadsDir,
    };
    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, deps);

    assert.equal(ensureSystemDownloadsDir.mock.calls.length, 4);
    assert.equal(mockQuery.mock.calls.length, 4);
    const github = mockQuery.mock.calls[0]![0].options?.mcpServers?.github;
    assert.ok(github && "command" in github);
    assert.equal(github.env?.OUT, "/downloads/_system");
  });

  it("passes a different systemPrompt for each role", async () => {
    const prompts: string[] = [];
    mockQuery.mockImplementation((params) => {
      const sp = params.options?.systemPrompt;
      prompts.push(typeof sp === "string" ? sp : "");
      return answer(params, [fakeAssistantMessage(1000)]);
    });

    const calls: LogCall[] = [];
    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, makeDeps(mockQuery, calls));

    assert.equal(prompts.length, 4);
    // Four role chains → four different cascade outputs.
    assert.equal(new Set(prompts).size, 4);
  });

  it("aborts and logs when a role's stream hangs past the timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mockQuery.mockImplementation((params) => {
      const hanging: AsyncIterable<SDKMessage> = {
        // Simulates a hung SDK stream: exits only when the abort signal fires,
        // and never yields an assistant turn. Uses a manual iterator instead of
        // a generator to avoid the require-yield lint rule.
        [Symbol.asyncIterator]() {
          return {
            async next(): Promise<IteratorResult<SDKMessage>> {
              await new Promise<void>((resolve) => {
                params.options?.abortController?.signal.addEventListener("abort", () => resolve());
              });
              return { value: undefined, done: true };
            },
          };
        },
      };
      return hanging;
    });

    const calls: LogCall[] = [];
    const smoke = runBaselineSmoke(makeConfig(), { timeoutMs: 30 }, makeDeps(mockQuery, calls));
    // One timeout per role; the roles run one after another.
    await vi.advanceTimersByTimeAsync(30);
    await vi.advanceTimersByTimeAsync(30);
    await vi.advanceTimersByTimeAsync(30);
    await vi.advanceTimersByTimeAsync(30);
    await smoke;

    assert.equal(mockQuery.mock.calls.length, 4);
    const warns = calls.filter((c) => c.level === "warn");
    assert.equal(warns.length, 4);
    for (const w of warns) {
      assert.match(w.message, /baseline\.tokens\.failed/);
    }
    const infos = calls.filter((c) => c.level === "info");
    assert.equal(infos.length, 1);
    assert.match(
      infos[0].message,
      /Current tokens usage per role: user: error, dev: error, admin: error, owner: error/,
    );
  });

  it("runs the sandbox checks before measuring", async () => {
    mockQuery.mockImplementation((params) => answer(params, [fakeAssistantMessage(1000)]));
    const calls: LogCall[] = [];
    const deps = makeDeps(mockQuery, calls);
    const runChecks = vi.mocked(deps.runSandboxChecks);

    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, deps);

    expect(runChecks).toHaveBeenCalledOnce();
    expect(runChecks.mock.invocationCallOrder[0]).toBeLessThan(
      mockQuery.mock.invocationCallOrder[0],
    );
  });

  it("still measures when the sandbox checks reject", async () => {
    mockQuery.mockImplementation((params) => answer(params, [fakeAssistantMessage(1000)]));
    const calls: LogCall[] = [];
    const deps = makeDeps(mockQuery, calls);
    vi.mocked(deps.runSandboxChecks).mockRejectedValue(new Error("boom"));

    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, deps);

    expect(mockQuery).toHaveBeenCalledTimes(4);
    expect(calls).toContainEqual({
      level: "warn",
      message: "sandbox.check.failed stage=unexpected error=boom",
    });
  });

  it("requests each role's context report with the Query handed to onQuery, before the abort", async () => {
    const queries = [stub<Query>({}), stub<Query>({}), stub<Query>({}), stub<Query>({})];
    const abortedAtCapture: boolean[] = [];
    let callIdx = 0;
    mockQuery.mockImplementation((params) =>
      answer(params, [fakeAssistantMessage(1000)], queries[callIdx++]),
    );
    const calls: LogCall[] = [];
    const deps = makeDeps(mockQuery, calls);
    const capture = vi.mocked(deps.captureContextUsage);
    capture.mockImplementation(async () => {
      const signal = mockQuery.mock.lastCall?.[0].options.abortController?.signal;
      abortedAtCapture.push(signal?.aborted ?? true);
      return REPORT;
    });

    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, deps);

    expect(capture.mock.calls.map(([query]) => query)).toEqual(queries);
    capture.mock.calls.forEach(([query], i) => expect(query).toBe(queries[i]));
    expect(capture.mock.calls.map(([, label]) => label)).toEqual([
      "role=user",
      "role=dev",
      "role=admin",
      "role=owner",
    ]);
    expect(abortedAtCapture).toEqual([false, false, false, false]);
  });

  it("logs formatBaselineContextLine's line for each role", async () => {
    mockQuery.mockImplementation((params) => answer(params, [fakeAssistantMessage(1000)]));
    const calls: LogCall[] = [];
    const deps = makeDeps(mockQuery, calls);

    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, deps);

    expect(vi.mocked(deps.formatBaselineContextLine).mock.calls).toEqual([
      ["user", REPORT],
      ["dev", REPORT],
      ["admin", REPORT],
      ["owner", REPORT],
    ]);
    expect(calls.filter((c) => c.level === "info").map((c) => c.message)).toEqual([
      "baseline.context role=user",
      "baseline.context role=dev",
      "baseline.context role=admin",
      "baseline.context role=owner",
      "Current tokens usage per role: user: 1000, dev: 1000, admin: 1000, owner: 1000",
    ]);
    expect(calls.filter((c) => c.level === "warn")).toEqual([]);
  });

  it("logs nothing more when a role's report is unavailable and keeps the token summary", async () => {
    mockQuery.mockImplementation((params) => answer(params, [fakeAssistantMessage(1000)]));
    const calls: LogCall[] = [];
    const deps = makeDeps(mockQuery, calls);
    vi.mocked(deps.captureContextUsage).mockResolvedValueOnce(undefined);

    await runBaselineSmoke(makeConfig(), { timeoutMs: 5000 }, deps);

    expect(calls.filter((c) => c.message.startsWith("baseline.context.failed"))).toEqual([]);
    expect(calls.filter((c) => c.level === "warn")).toEqual([]);
    expect(calls).toContainEqual({
      level: "info",
      message: "Current tokens usage per role: user: 1000, dev: 1000, admin: 1000, owner: 1000",
    });
    expect(deps.formatBaselineContextLine).toHaveBeenCalledTimes(3);
  });
});
