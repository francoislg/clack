import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import type {
  McpSetServersResult,
  prewarm as sdkPrewarm,
  query as sdkQuery,
  Query,
  SDKMessage,
  SDKUserMessage,
  SpareProcess,
} from "@anthropic-ai/claude-agent-sdk";
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import { buildAgentEnv, createBashEnvStripHook } from "../agentSandbox/agentEnv.js";
import {
  createCredentialGuard,
  defaultDataAccess,
  type DataAccess,
} from "../agentSandbox/credentialGuard.js";
import { buildWorkerBashGuardHook } from "../changes/workerBashGuard.js";
import { getSecureDirSync, getSidecarSecretsDir } from "../secureDir.js";
import { getClaudeConfigDir, getDataDir } from "../config.js";
import {
  buildSpareOptions,
  CLAIM_TIMEOUT_MS,
  clackQuery,
  clackSession,
  prewarmSpare,
  type QueryDeps,
  defaultQueryDeps,
} from "./query.js";
import { createScrubbingLineLogger } from "../scrubbingLineLogger.js";
import { logger } from "../logger.js";
import { createWarmSpareMock } from "./testWarmSpare.js";
import { createMonitorTracker, type MonitorTracker } from "./monitorTracker.js";

vi.mock("../secureDir.js", () => ({ getSecureDirSync: vi.fn(), getSidecarSecretsDir: vi.fn() }));
vi.mock(import("../config.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  getClaudeConfigDir: vi.fn(),
  getDataDir: vi.fn(),
}));
vi.mock("../agentSandbox/credentialGuard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agentSandbox/credentialGuard.js")>()),
  createCredentialGuard: vi.fn(),
  defaultDataAccess: vi.fn(),
}));
vi.mock("../agentSandbox/agentEnv.js", () => ({
  buildAgentEnv: vi.fn(),
  createBashEnvStripHook: vi.fn(),
}));
vi.mock("../scrubbingLineLogger.js", () => ({ createScrubbingLineLogger: vi.fn() }));
vi.mock("./monitorTracker.js", () => ({ createMonitorTracker: vi.fn() }));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type MockQuery = ReturnType<typeof vi.fn<typeof sdkQuery>>;

let mockQuery: MockQuery;

function makeDeps(): QueryDeps {
  return {
    ...defaultQueryDeps,
    query: mockQuery,
  };
}

function makeInitMessage(sessionId: string) {
  return {
    type: "system" as const,
    subtype: "init" as const,
    session_id: sessionId,
    tools: [],
    mcp_servers: [],
    model: "test",
    cwd: "/test",
    apiKeySource: "env" as const,
    claude_code_version: "1.0.0",
    permissionMode: "bypassPermissions" as const,
    slash_commands: [],
    output_style: "text",
    skills: [],
    plugins: [],
    uuid: "test-uuid",
  };
}

function makeResultMessage(text: string) {
  return {
    type: "result" as const,
    subtype: "success" as const,
    result: text,
    session_id: "test-session",
    uuid: "result-uuid",
  };
}

function makeResultErrorMessage(errors: string[]) {
  return {
    type: "result" as const,
    subtype: "error_during_execution" as const,
    errors,
    session_id: "test-session",
    uuid: "err-uuid",
  };
}

function makeAssistantMessage(text: string, stopReason: string) {
  return {
    type: "assistant" as const,
    message: {
      id: `msg-${stopReason}`,
      type: "message" as const,
      role: "assistant" as const,
      content: [{ type: "text" as const, text }],
      model: "test",
      stop_reason: stopReason,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
    parent_tool_use_id: null,
    session_id: "test-session",
    uuid: `assistant-${stopReason}`,
  };
}

/** Minimal-but-valid shape for fixtures in this test file. */
interface MessageFixture {
  type: string;
  subtype?: string;
  session_id?: string;
}

/**
 * Build a Query stub that yields the supplied fixtures. The SDK's `Query` interface
 * extends `AsyncGenerator<SDKMessage, void>` plus 11 control methods. The control
 * methods are no-op stubs — tests don't invoke them, but the type system requires
 * them. Fixtures are cast to `SDKMessage` at the yield boundary because the test
 * fixtures intentionally omit fields that clackSession doesn't read at runtime.
 */
function makeMockQuery(items: ReadonlyArray<MessageFixture>): Query {
  async function* gen(): AsyncGenerator<SDKMessage, void> {
    for (const item of items) {
      yield item as SDKMessage;
    }
  }
  const generator = gen();
  const errors: Record<string, string> = {};
  // `notImplemented` returns `Promise<never>`, which is assignable to any `Promise<X>`.
  // Used for Query control methods whose return shapes (SDKControlInitializeResponse,
  // AccountInfo, etc.) we don't have an easy way to construct in tests. Tests don't
  // invoke these — they exist only to satisfy the Query interface.
  const notImplemented = (name: string) => () =>
    Promise.reject(new Error(`mock Query.${name} not implemented in tests`));

  const control: Pick<
    Query,
    | "interrupt"
    | "setPermissionMode"
    | "setMcpPermissionModeOverride"
    | "setModel"
    | "setMaxThinkingTokens"
    | "applyFlagSettings"
    | "updateSettings"
    | "initializationResult"
    | "reinitialize"
    | "supportedCommands"
    | "supportedModels"
    | "supportedAgents"
    | "mcpServerStatus"
    | "getContextUsage"
    | "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET"
    | "readFile"
    | "readMcpResource"
    | "reloadPlugins"
    | "reloadSkills"
    | "reloadOutputStyles"
    | "accountInfo"
    | "rewindFiles"
    | "seedReadState"
    | "reconnectMcpServer"
    | "toggleMcpServer"
    | "setMcpServers"
    | "streamInput"
    | "stopTask"
    | "backgroundTasks"
    | "close"
  > = {
    interrupt: () => Promise.resolve(undefined),
    setPermissionMode: () => Promise.resolve(),
    setMcpPermissionModeOverride: () => Promise.resolve({}),
    setModel: () => Promise.resolve(),
    setMaxThinkingTokens: () => Promise.resolve(),
    applyFlagSettings: () => Promise.resolve(),
    updateSettings: () => Promise.resolve(),
    initializationResult: notImplemented("initializationResult"),
    reinitialize: notImplemented("reinitialize"),
    supportedCommands: () => Promise.resolve([]),
    supportedModels: () => Promise.resolve([]),
    supportedAgents: () => Promise.resolve([]),
    mcpServerStatus: () => Promise.resolve([]),
    getContextUsage: notImplemented("getContextUsage"),
    usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: notImplemented(
      "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET",
    ),
    readFile: () => Promise.resolve(null),
    readMcpResource: notImplemented("readMcpResource"),
    reloadPlugins: notImplemented("reloadPlugins"),
    reloadSkills: notImplemented("reloadSkills"),
    reloadOutputStyles: notImplemented("reloadOutputStyles"),
    accountInfo: notImplemented("accountInfo"),
    rewindFiles: () => Promise.resolve({ canRewind: false }),
    seedReadState: () => Promise.resolve(),
    reconnectMcpServer: () => Promise.resolve(),
    toggleMcpServer: () => Promise.resolve(),
    setMcpServers: () =>
      Promise.resolve({ added: [] as string[], removed: [] as string[], errors }),
    streamInput: () => Promise.resolve(),
    stopTask: () => Promise.resolve(),
    backgroundTasks: () => Promise.resolve(false),
    close: vi.fn<Query["close"]>(),
  };
  return Object.assign(generator, control);
}

interface QueryCallArg {
  prompt: string | AsyncIterable<SDKUserMessage>;
  options: {
    persistSession: boolean;
    resume?: string;
    forkSession?: boolean;
    model?: string;
    cwd?: string;
    permissionMode?: string;
  };
}

async function collectMessages(messages: AsyncIterable<SDKMessage>): Promise<SDKMessage[]> {
  const out: SDKMessage[] = [];
  for await (const msg of messages) out.push(msg);
  return out;
}

// ---------------------------------------------------------------------------
// clackQuery
// ---------------------------------------------------------------------------

const GUARD: HookCallbackMatcher = { matcher: "Read", hooks: [] };
const ENV_STRIP: HookCallbackMatcher = { matcher: "Bash", hooks: [] };
const BUILT_ENV = { PATH: "/bin", ENABLE_TOOL_SEARCH: "true" };
const DEFAULT_ACCESS: DataAccess = {
  readable: ["/data/repositories"],
  readableFiles: [],
  writable: [],
  confineWrites: false,
};
const RUN_ACCESS: DataAccess = {
  readable: ["/data/repositories", "/data/downloads/s"],
  readableFiles: ["/data/cache/files"],
  writable: ["/data/downloads/s"],
  confineWrites: false,
};

/** The `access` the credential guard of the `n`-th `createCredentialGuard` call reads. */
function guardAccess(n = 0): DataAccess | undefined {
  return vi.mocked(createCredentialGuard).mock.calls[n]?.[0].access();
}

let monitors: {
  observe: ReturnType<typeof vi.fn<MonitorTracker["observe"]>>;
  hasRunningMonitor: ReturnType<typeof vi.fn<MonitorTracker["hasRunningMonitor"]>>;
  shouldSettle: ReturnType<typeof vi.fn<MonitorTracker["shouldSettle"]>>;
};

beforeEach(() => {
  monitors = { observe: vi.fn(), hasRunningMonitor: vi.fn(), shouldSettle: vi.fn() };
  vi.mocked(createMonitorTracker).mockReturnValue(monitors);
  vi.mocked(getSecureDirSync).mockReturnValue("/secure");
  vi.mocked(getSidecarSecretsDir).mockReturnValue("/sidecar-secrets");
  vi.mocked(getClaudeConfigDir).mockReturnValue("/home/.claude");
  vi.mocked(getDataDir).mockReturnValue("/data");
  vi.mocked(defaultDataAccess).mockReturnValue(DEFAULT_ACCESS);
  vi.mocked(createCredentialGuard).mockClear().mockReturnValue(GUARD);
  vi.mocked(buildAgentEnv).mockReturnValue(BUILT_ENV);
  vi.mocked(createBashEnvStripHook).mockClear().mockReturnValue(ENV_STRIP);
  vi.mocked(createScrubbingLineLogger)
    .mockReset()
    .mockReturnValue({ write: vi.fn(), flush: vi.fn() });
});

describe("agent sandbox", () => {
  beforeEach(() => {
    mockQuery = vi.fn<typeof sdkQuery>();
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));
  });

  it("clackQuery installs the credential guard and the built env when the caller passes neither", () => {
    clackQuery({ options: { tools: [] }, prompt: "test" }, makeDeps());

    expect(createCredentialGuard).toHaveBeenCalledWith({
      protectedRoots: ["/secure", "/sidecar-secrets", "/home/.claude"],
      dataDir: "/data",
      access: expect.any(Function),
    });
    expect(guardAccess()).toBe(DEFAULT_ACCESS);
    expect(buildAgentEnv).toHaveBeenCalledWith(undefined);
    const options = mockQuery.mock.calls[0]?.[0].options;
    expect(options?.hooks).toEqual({ PreToolUse: [GUARD] });
    expect(options?.env).toBe(BUILT_ENV);
  });

  it("clackQuery gives the guard the run's data access", () => {
    clackQuery({ options: { tools: [] }, prompt: "test", dataAccess: RUN_ACCESS }, makeDeps());

    expect(guardAccess()).toBe(RUN_ACCESS);
  });

  it("clackSession gives the guard the run's data access, or the default", async () => {
    await collectMessages(
      clackSession({ options: { tools: [] }, prompt: "a", dataAccess: RUN_ACCESS }, makeDeps())
        .messages,
    );
    await collectMessages(
      clackSession({ options: { tools: [] }, prompt: "b" }, makeDeps()).messages,
    );

    expect(guardAccess(0)).toBe(RUN_ACCESS);
    expect(guardAccess(1)).toBe(DEFAULT_ACCESS);
  });

  it("clackSession installs the credential guard and the built env when the caller passes neither", async () => {
    const run = clackSession({ options: { tools: [] }, prompt: "test" }, makeDeps());
    await collectMessages(run.messages);

    const options = mockQuery.mock.calls[0]?.[0].options;
    expect(options?.hooks).toEqual({ PreToolUse: [GUARD] });
    expect(options?.env).toBe(BUILT_ENV);
  });

  it("keeps caller PreToolUse matchers after the guard and passes other hook events through", () => {
    const callerMatcher: HookCallbackMatcher = { matcher: "Bash", hooks: [] };
    const stopMatcher: HookCallbackMatcher = { hooks: [] };

    clackQuery(
      {
        prompt: "test",
        options: { tools: [], hooks: { PreToolUse: [callerMatcher], Stop: [stopMatcher] } },
      },
      makeDeps(),
    );

    expect(mockQuery.mock.calls[0]?.[0].options?.hooks).toEqual({
      PreToolUse: [GUARD, callerMatcher],
      Stop: [stopMatcher],
    });
  });

  it("rejects a built-in tool neither guarded nor listed as file-free", () => {
    expect(() =>
      clackQuery({ prompt: "test", options: { tools: ["Read", "Agent"] } }, makeDeps()),
    ).toThrow(/Agent/);
    expect(() =>
      clackSession({ prompt: "test", options: { tools: ["Agent"] } }, makeDeps()),
    ).toThrow(/Agent/);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects Bash without the worker bash guard", () => {
    const lookalike: HookCallbackMatcher = { matcher: "Bash", hooks: [] };

    expect(() =>
      clackQuery(
        { prompt: "test", options: { tools: ["Bash"], hooks: { PreToolUse: [lookalike] } } },
        makeDeps(),
      ),
    ).toThrow(/worker bash guard/);
    expect(() =>
      clackSession({ prompt: "test", options: { tools: ["Bash"] } }, makeDeps()),
    ).toThrow(/worker bash guard/);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("accepts Bash with the worker bash guard and appends the env strip after the caller's matchers", () => {
    const bashGuard = buildWorkerBashGuardHook({
      credentialsDir: "/secure",
      claudeConfigDir: "/home/.claude",
      dataDir: "/data",
      allowedDataPaths: ["/data/repositories"],
    });
    const callerMatcher: HookCallbackMatcher = { matcher: "Read", hooks: [] };

    clackQuery(
      {
        prompt: "test",
        options: { tools: ["Bash", "Read"], hooks: { PreToolUse: [bashGuard, callerMatcher] } },
      },
      makeDeps(),
    );

    expect(mockQuery.mock.calls[0]?.[0].options?.tools).toEqual(["Bash", "Read"]);
    const preToolUse = mockQuery.mock.calls[0]?.[0].options?.hooks?.PreToolUse;
    expect(preToolUse).toEqual([GUARD, bashGuard, callerMatcher, ENV_STRIP]);
    expect(preToolUse?.[3]).toBe(ENV_STRIP);
  });

  it("rejects Monitor without the worker bash guard", () => {
    expect(() =>
      clackQuery({ prompt: "test", options: { tools: ["Monitor"] } }, makeDeps()),
    ).toThrow("Monitor is enabled without the worker bash guard");
    expect(() =>
      clackSession({ prompt: "test", options: { tools: ["Bash", "Monitor"] } }, makeDeps()),
    ).toThrow("Bash and Monitor are enabled without the worker bash guard");
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("accepts Monitor with the worker bash guard and appends the env strip without Bash", () => {
    const bashGuard = buildWorkerBashGuardHook({
      credentialsDir: "/secure",
      claudeConfigDir: "/home/.claude",
      dataDir: "/data",
      allowedDataPaths: ["/data/repositories"],
    });

    clackQuery(
      { prompt: "test", options: { tools: ["Monitor"], hooks: { PreToolUse: [bashGuard] } } },
      makeDeps(),
    );

    expect(createBashEnvStripHook).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0]?.[0].options?.hooks?.PreToolUse).toEqual([
      GUARD,
      bashGuard,
      ENV_STRIP,
    ]);
  });

  it("does not add the env strip to a run without Bash", () => {
    clackQuery({ prompt: "test", options: { tools: ["Read"] } }, makeDeps());

    expect(createBashEnvStripHook).not.toHaveBeenCalled();
    expect(mockQuery.mock.calls[0]?.[0].options?.hooks?.PreToolUse).toEqual([GUARD]);
  });

  it("passes the caller env to buildAgentEnv as extras", async () => {
    const extras = { GIT_AUTHOR_NAME: "Clack" };
    vi.mocked(buildAgentEnv).mockReturnValue({ ...BUILT_ENV, ...extras });

    const run = clackSession({ prompt: "test", options: { tools: [], env: extras } }, makeDeps());
    await collectMessages(run.messages);

    expect(buildAgentEnv).toHaveBeenCalledWith(extras);
    expect(mockQuery.mock.calls[0]?.[0].options?.env).toEqual({ ...BUILT_ENV, ...extras });
  });
});

describe("clackQuery", () => {
  beforeEach(() => {
    mockQuery = vi.fn<typeof sdkQuery>();
  });

  it("sets persistSession to false", () => {
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));

    clackQuery(
      {
        prompt: "test",
        options: { tools: [], model: "sonnet" },
      },
      makeDeps(),
    );

    assert.equal(mockQuery.mock.calls.length, 1);
    const call = mockQuery.mock.calls[0]!;
    const args = call[0] as QueryCallArg;
    assert.equal(args.options.persistSession, false);
    assert.equal(args.prompt, "test");
    assert.equal(args.options.model, "sonnet");
  });

  it("forces verbatimPrompts on, even when the caller turns it off", () => {
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));

    clackQuery(
      { prompt: "@/app/data/example/file.txt", options: { tools: [], verbatimPrompts: false } },
      makeDeps(),
    );

    assert.equal(mockQuery.mock.calls[0]?.[0].options?.verbatimPrompts, true);
  });

  it("routes stderr through a scrubbing line logger and flushes it when the stream ends", async () => {
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));
    const lineLogger = { write: vi.fn(), flush: vi.fn() };
    vi.mocked(createScrubbingLineLogger).mockReturnValue(lineLogger);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    const stream = clackQuery({ options: { tools: [] }, prompt: "test" }, makeDeps());
    mockQuery.mock.calls[0]?.[0].options?.stderr?.("chunk");

    expect(lineLogger.write).toHaveBeenCalledWith("chunk");
    expect(lineLogger.flush).not.toHaveBeenCalled();
    await collectMessages(stream);
    expect(lineLogger.flush).toHaveBeenCalledTimes(1);
    const [log] = vi.mocked(createScrubbingLineLogger).mock.calls[0]!;
    log("a line");
    expect(warn).toHaveBeenCalledWith("[claude-stderr] a line");
  });

  it("flushes the stderr line logger exactly once when the SDK stream throws", async () => {
    async function* failingStream(): AsyncGenerator<SDKMessage, void> {
      yield* makeMockQuery([makeAssistantMessage("partial", "tool_use")]);
      throw new Error("sdk crashed");
    }
    mockQuery.mockImplementation(() => {
      const inner = makeMockQuery([]);
      const generator = failingStream();
      return Object.assign(inner, {
        next: generator.next.bind(generator),
        return: generator.return.bind(generator),
        throw: generator.throw.bind(generator),
        [Symbol.asyncIterator]: () => generator,
      });
    });
    const lineLogger = { write: vi.fn(), flush: vi.fn() };
    vi.mocked(createScrubbingLineLogger).mockReturnValue(lineLogger);

    const stream = clackQuery({ options: { tools: [] }, prompt: "test" }, makeDeps());

    await expect(collectMessages(stream)).rejects.toThrow("sdk crashed");
    expect(lineLogger.flush).toHaveBeenCalledTimes(1);
  });

  it("does not pass resume", () => {
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));

    clackQuery({ options: { tools: [] }, prompt: "test" }, makeDeps());

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal(args.options.resume, undefined);
  });

  it("sets the default session title when the caller gives none", () => {
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));

    clackQuery({ options: { tools: [] }, prompt: "test" }, makeDeps());

    assert.equal(mockQuery.mock.calls[0]?.[0].options?.title, "clack");
  });

  it("passes the caller's session title through unchanged", () => {
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));

    clackQuery({ options: { tools: [], title: "S123" }, prompt: "test" }, makeDeps());

    assert.equal(mockQuery.mock.calls[0]?.[0].options?.title, "S123");
  });

  it("hands onQuery the exact Query deps.query returned, before any message is yielded", async () => {
    const created = makeMockQuery([makeResultMessage("done")]);
    const next = vi.spyOn(created, "next");
    mockQuery.mockReturnValue(created);
    const onQuery = vi.fn<(query: Query) => void>();

    const stream = clackQuery({ options: { tools: [] }, prompt: "test", onQuery }, makeDeps());

    expect(onQuery).toHaveBeenCalledTimes(1);
    expect(onQuery).toHaveBeenCalledWith(created);
    expect(onQuery.mock.calls[0]?.[0]).toBe(created);
    expect(next).not.toHaveBeenCalled();
    const messages = await collectMessages(stream);
    expect(messages).toEqual([makeResultMessage("done")]);
  });

  it("yields the same messages when onQuery is omitted", async () => {
    mockQuery.mockImplementation(() => makeMockQuery([makeResultMessage("done")]));

    const messages = await collectMessages(
      clackQuery({ options: { tools: [] }, prompt: "test" }, makeDeps()),
    );

    expect(messages).toEqual([makeResultMessage("done")]);
  });
});

// ---------------------------------------------------------------------------
// clackSession
// ---------------------------------------------------------------------------

describe("clackSession", () => {
  beforeEach(() => {
    mockQuery = vi.fn<typeof sdkQuery>();
  });

  it("sets persistSession to true and returns a streaming-input run", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("abc-123"), makeResultMessage("done")]),
    );

    const run = clackSession({ options: { tools: [] }, prompt: "test" }, makeDeps());
    const messages = await collectMessages(run.messages);

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal(args.options.persistSession, true);
    // Streaming-input mode: prompt is now an async iterable of SDKUserMessage
    assert.notEqual(typeof args.prompt, "string");
    assert.equal(messages.length, 2);
  });

  it("forces verbatimPrompts on, even when the caller turns it off", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("abc-123"), makeResultMessage("done")]),
    );

    const run = clackSession(
      { prompt: "@/app/data/example/file.txt", options: { tools: [], verbatimPrompts: false } },
      makeDeps(),
    );
    await collectMessages(run.messages);

    assert.equal(mockQuery.mock.calls[0]?.[0].options?.verbatimPrompts, true);
  });

  it("captures session_id from init message via onSessionId callback", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("captured-id"), makeResultMessage("done")]),
    );

    let capturedId: string | undefined;
    const run = clackSession(
      {
        options: { tools: [] },
        prompt: "test",
        onSessionId: (id) => {
          capturedId = id;
        },
      },
      makeDeps(),
    );
    await collectMessages(run.messages);

    assert.equal(capturedId, "captured-id");
  });

  it("passes resumeSessionId as resume option", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("resumed-id"), makeResultMessage("done")]),
    );

    const run = clackSession(
      { options: { tools: [] }, prompt: "test", resumeSessionId: "previous-session-id" },
      makeDeps(),
    );
    await collectMessages(run.messages);

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal(args.options.resume, "previous-session-id");
  });

  it("passes forkSession alongside resume when forkSession is true", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("forked-id"), makeResultMessage("done")]),
    );

    const run = clackSession(
      {
        options: { tools: [] },
        prompt: "test",
        resumeSessionId: "previous-session-id",
        forkSession: true,
      },
      makeDeps(),
    );
    await collectMessages(run.messages);

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal(args.options.resume, "previous-session-id");
    assert.equal(args.options.forkSession, true);
  });

  it("does not pass forkSession when the param is absent", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("resumed-id"), makeResultMessage("done")]),
    );

    const run = clackSession(
      { options: { tools: [] }, prompt: "test", resumeSessionId: "previous-session-id" },
      makeDeps(),
    );
    await collectMessages(run.messages);

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal("forkSession" in args.options, false);
  });

  it("falls back to a fresh session with neither resume nor forkSession when a fork's resume is missing", async () => {
    let callCount = 0;
    mockQuery.mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return makeMockQuery([
          makeResultErrorMessage(["No conversation found with session ID: broken-session"]),
        ]);
      }
      return makeMockQuery([makeInitMessage("new-session-id"), makeResultMessage("done")]);
    });

    const run = clackSession(
      {
        options: { tools: [] },
        prompt: "test",
        resumeSessionId: "broken-session",
        forkSession: true,
      },
      makeDeps(),
    );
    await collectMessages(run.messages);

    assert.equal(mockQuery.mock.calls.length, 2);
    const firstArgs = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal(firstArgs.options.forkSession, true);
    const secondArgs = mockQuery.mock.calls[1]![0] as QueryCallArg;
    assert.equal(secondArgs.options.resume, undefined);
    assert.equal("forkSession" in secondArgs.options, false);
  });

  it("does not pass resume when resumeSessionId is undefined", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("fresh-id"), makeResultMessage("done")]),
    );

    const run = clackSession({ options: { tools: [] }, prompt: "test" }, makeDeps());
    await collectMessages(run.messages);

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal(args.options.resume, undefined);
  });

  it("falls back to fresh session on resume failure", async () => {
    let callCount = 0;
    mockQuery.mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        // First call (resume attempt) throws
        throw new Error("Session file not found");
      }
      // Second call (fresh session) succeeds
      return makeMockQuery([makeInitMessage("new-session-id"), makeResultMessage("done")]);
    });

    let capturedId: string | undefined;
    const onResumeFallback = vi.fn();
    const run = clackSession(
      {
        options: { tools: [] },
        prompt: "test",
        resumeSessionId: "broken-session",
        onSessionId: (id) => {
          capturedId = id;
        },
        onResumeFallback,
      },
      makeDeps(),
    );
    const messages = await collectMessages(run.messages);

    // Should have been called twice: failed resume + fresh start
    assert.equal(mockQuery.mock.calls.length, 2);
    // Fresh session should not have resume
    const secondArgs = mockQuery.mock.calls[1]![0] as QueryCallArg;
    assert.equal(secondArgs.options.resume, undefined);
    // Should have captured the new session ID
    assert.equal(capturedId, "new-session-id");
    assert.equal(messages.length, 2);
    assert.equal(onResumeFallback.mock.calls.length, 1);
  });

  it("falls back to fresh session when SDK yields a resume-missing result", async () => {
    let callCount = 0;
    mockQuery.mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return makeMockQuery([
          makeResultErrorMessage(["No conversation found with session ID: broken-session"]),
        ]);
      }
      return makeMockQuery([makeInitMessage("new-session-id"), makeResultMessage("done")]);
    });

    let capturedId: string | undefined;
    const onResumeFallback = vi.fn();
    const run = clackSession(
      {
        options: { tools: [] },
        prompt: "test",
        resumeSessionId: "broken-session",
        onSessionId: (id) => {
          capturedId = id;
        },
        onResumeFallback,
      },
      makeDeps(),
    );
    const messages = await collectMessages(run.messages);

    assert.equal(mockQuery.mock.calls.length, 2);
    const secondArgs = mockQuery.mock.calls[1]![0] as QueryCallArg;
    assert.equal(secondArgs.options.resume, undefined);
    assert.equal(capturedId, "new-session-id");
    assert.equal(messages.length, 2);
    assert.deepEqual(messages, [makeInitMessage("new-session-id"), makeResultMessage("done")]);
    assert.equal(onResumeFallback.mock.calls.length, 1);
  });

  describe("fallback prompt replay", () => {
    async function readInputTexts(callIndex: number, count: number): Promise<string[]> {
      const args = mockQuery.mock.calls[callIndex]![0] as QueryCallArg;
      if (typeof args.prompt === "string") {
        assert.fail("Expected AsyncIterable prompt");
      }
      const iter = args.prompt[Symbol.asyncIterator]();
      const texts: string[] = [];
      for (let i = 0; i < count; i++) {
        const msg = (await iter.next()).value as SDKUserMessage;
        assert.equal(msg.type, "user");
        const content = msg.message.content;
        if (Array.isArray(content) && content[0] && "text" in content[0]) {
          texts.push(content[0].text);
        } else {
          assert.fail("Expected text content block");
        }
      }
      return texts;
    }

    function failResumeThenSucceed(): void {
      let callCount = 0;
      mockQuery.mockImplementation(() => {
        callCount++;
        if (callCount === 1) throw new Error("Session file not found");
        return makeMockQuery([makeInitMessage("new-session-id"), makeResultMessage("done")]);
      });
    }

    it("replays fallbackPrompt as the fresh session's first message, then later buffered updates", async () => {
      failResumeThenSucceed();

      const run = clackSession(
        {
          options: { tools: [] },
          prompt: "delta prompt",
          fallbackPrompt: "full prompt",
          resumeSessionId: "broken-session",
        },
        makeDeps(),
      );
      await run.sendUpdate("later update");
      await collectMessages(run.messages);

      assert.equal(mockQuery.mock.calls.length, 2);
      assert.deepEqual(await readInputTexts(1, 2), ["full prompt", "later update"]);
    });

    it("replays the original prompt when no fallbackPrompt is given", async () => {
      failResumeThenSucceed();

      const run = clackSession(
        { options: { tools: [] }, prompt: "delta prompt", resumeSessionId: "broken-session" },
        makeDeps(),
      );
      await run.sendUpdate("later update");
      await collectMessages(run.messages);

      assert.equal(mockQuery.mock.calls.length, 2);
      assert.deepEqual(await readInputTexts(1, 2), ["delta prompt", "later update"]);
    });
  });

  it("surfaces non-resume-missing error results without retrying", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([
        makeInitMessage("sess-id"),
        makeResultErrorMessage(["Something else went wrong"]),
      ]),
    );

    const run = clackSession(
      { options: { tools: [] }, prompt: "test", resumeSessionId: "some-session" },
      makeDeps(),
    );
    const messages = await collectMessages(run.messages);

    assert.equal(mockQuery.mock.calls.length, 1);
    assert.equal(messages.length, 2);
  });

  it("throws on non-resume errors (no resumeSessionId)", async () => {
    mockQuery.mockImplementation(() => {
      throw new Error("API rate limit");
    });

    const run = clackSession({ options: { tools: [] }, prompt: "test" }, makeDeps());
    await assert.rejects(async () => collectMessages(run.messages), { message: "API rate limit" });
  });

  it("forwards all other options unchanged", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("id"), makeResultMessage("done")]),
    );

    const run = clackSession(
      {
        prompt: "test",
        options: { tools: [], model: "opus", cwd: "/repos", permissionMode: "bypassPermissions" },
      },
      makeDeps(),
    );
    await collectMessages(run.messages);

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.equal(args.options.model, "opus");
    assert.equal(args.options.cwd, "/repos");
    assert.equal(args.options.permissionMode, "bypassPermissions");
  });

  it("the initial SDKUserMessage carries the prompt text", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("id"), makeResultMessage("done")]),
    );

    const run = clackSession({ options: { tools: [] }, prompt: "hello world" }, makeDeps());
    await collectMessages(run.messages);

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    assert.notEqual(typeof args.prompt, "string");
    if (typeof args.prompt === "string") {
      assert.fail("Expected AsyncIterable prompt");
    }
    const inputStream = args.prompt;
    const collected: SDKUserMessage[] = [];
    for await (const msg of inputStream) {
      collected.push(msg);
      // Collect just the first message; the stream stays open for more pushes
      break;
    }
    assert.equal(collected.length, 1);
    assert.equal(collected[0]!.type, "user");
    const content = collected[0]!.message.content;
    if (Array.isArray(content) && content[0] && "text" in content[0]) {
      assert.equal(content[0].text, "hello world");
    } else {
      assert.fail("Expected text content block");
    }
  });

  it("sendUpdate pushes a follow-up SDKUserMessage onto the input stream", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("id"), makeResultMessage("done")]),
    );

    const run = clackSession({ options: { tools: [] }, prompt: "first" }, makeDeps());
    // Start consuming `run.messages` so the SDK query is constructed and the input
    // stream becomes the prompt source — only then does `sendUpdate` land somewhere
    // observable.
    async function drainMessages(): Promise<void> {
      for await (const _msg of run.messages) {
        // ignored — we only care that the generator runs and triggers deps.query
      }
    }
    const drain = drainMessages();
    // Yield so the generator's first `for await` tick reaches `deps.query(...)`.
    await new Promise((resolve) => setImmediate(resolve));
    await run.sendUpdate("second");
    await drain;

    const args = mockQuery.mock.calls[0]![0] as QueryCallArg;
    if (typeof args.prompt === "string") {
      assert.fail("Expected AsyncIterable prompt");
    }
    const inputStream = args.prompt;
    const iter = inputStream[Symbol.asyncIterator]();
    const first = (await iter.next()).value;
    const second = (await iter.next()).value;
    assert.ok(first);
    assert.ok(second);
    const content = second.message.content;
    if (Array.isArray(content) && content[0] && "text" in content[0]) {
      assert.equal(content[0].text, "second");
    } else {
      assert.fail("Expected text content block");
    }
  });

  it("hasPendingInput becomes true after sendUpdate and clears on next assistant turn start", async () => {
    // The decrement signal is "first assistant message after an `end_turn`" — that's
    // when the SDK has pulled the queued user message and Claude is responding to it.
    // The SDK doesn't echo user messages back through the output stream, so we can't
    // observe the queued message itself; we rely on assistant turn boundaries instead.
    let releaseTurnBoundary: (() => void) | undefined;
    const turnBoundaryReleased = new Promise<void>((resolve) => {
      releaseTurnBoundary = resolve;
    });
    async function* genStream(): AsyncGenerator<SDKMessage, void> {
      // Turn 0: initial prompt. Ends with `end_turn`.
      yield* makeMockQuery([makeInitMessage("id"), makeAssistantMessage("turn0 done", "end_turn")]);
      // Pause until the test pushes a sendUpdate and verifies the flag is set.
      await turnBoundaryReleased;
      // Turn 1: starts because the SDK pulled our pushed user message. The first
      // assistant message of this turn is the decrement signal.
      yield* makeMockQuery([
        makeAssistantMessage("turn1 begins", "end_turn"),
        makeResultMessage("done"),
      ]);
    }
    mockQuery.mockImplementation(() => {
      const inner = makeMockQuery([]);
      const generator = genStream();
      return Object.assign(inner, {
        next: generator.next.bind(generator),
        return: generator.return.bind(generator),
        throw: generator.throw.bind(generator),
        [Symbol.asyncIterator]: () => generator,
      });
    });

    const run = clackSession({ options: { tools: [] }, prompt: "first" }, makeDeps());
    async function drainMessages(): Promise<void> {
      for await (const _msg of run.messages) {
        // drain
      }
    }
    const drain = drainMessages();
    // Let the consumer drain through turn 0's end_turn so `awaitingNextTurnStart` is set.
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(run.hasPendingInput(), false, "no pending before sendUpdate");
    await run.sendUpdate("second");
    assert.equal(run.hasPendingInput(), true, "pending after sendUpdate, before turn 1 starts");

    releaseTurnBoundary?.();
    await drain;
    assert.equal(run.hasPendingInput(), false, "cleared after turn 1's first assistant message");
  });

  it("turn-boundary shift and gate consume coexist without underflow", async () => {
    // Two drain paths share `pendingPushedTexts`: the SDK-turn-boundary path (front-shifts
    // one element when a new turn starts) and the gate-consume path (splice-clears all).
    // This walks both in one run to verify they don't double-pop or underflow.
    let releaseBeforeTurnOne: (() => void) | undefined;
    const beforeTurnOne = new Promise<void>((resolve) => {
      releaseBeforeTurnOne = resolve;
    });
    let releaseAfterTurnOne: (() => void) | undefined;
    const afterTurnOne = new Promise<void>((resolve) => {
      releaseAfterTurnOne = resolve;
    });
    let releaseFinal: (() => void) | undefined;
    const finalReleased = new Promise<void>((resolve) => {
      releaseFinal = resolve;
    });
    async function* genStream(): AsyncGenerator<SDKMessage, void> {
      // Turn 0: initial prompt, ends with end_turn so awaitingNextTurnStart flips on.
      yield* makeMockQuery([makeInitMessage("id"), makeAssistantMessage("turn0 done", "end_turn")]);
      // Pause so the test can push "A" BEFORE turn 1's first assistant message lands.
      await beforeTurnOne;
      // Turn 1's first assistant message — this is the shift point for "A".
      yield* makeMockQuery([makeAssistantMessage("turn1 start", "tool_use")]);
      // Pause so the test can verify post-shift state, push "B", and consume via the gate.
      await afterTurnOne;
      // Hold in tool_use so no further turn boundary fires.
      await finalReleased;
      yield* makeMockQuery([makeResultMessage("done")]);
    }
    mockQuery.mockImplementation(() => {
      const inner = makeMockQuery([]);
      const generator = genStream();
      return Object.assign(inner, {
        next: generator.next.bind(generator),
        return: generator.return.bind(generator),
        throw: generator.throw.bind(generator),
        [Symbol.asyncIterator]: () => generator,
      });
    });

    const run = clackSession({ options: { tools: [] }, prompt: "first" }, makeDeps());
    async function drainMessages(): Promise<void> {
      for await (const _msg of run.messages) {
        // drain
      }
    }
    const drain = drainMessages();

    // Let turn 0 stream through; generator parks on beforeTurnOne.
    await new Promise((resolve) => setImmediate(resolve));

    // Push "A" — should ride the SDK turn-boundary path when turn 1's first message arrives.
    await run.sendUpdate("A");
    assert.equal(run.hasPendingInput(), true, "A queued");

    // Unblock the generator so turn 1's first assistant message lands; observeTurnBoundary
    // shifts "A" off the queue.
    releaseBeforeTurnOne?.();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(run.hasPendingInput(), false, "A shifted at turn boundary");

    // Push "B" mid-tool_use — goes through the gate-consume path instead.
    await run.sendUpdate("B");
    assert.equal(run.hasPendingInput(), true, "B queued mid-turn");
    assert.deepEqual(run.consumePendingPushedTexts(), ["B"], "gate consumes B");
    assert.equal(run.hasPendingInput(), false, "queue empty after consume");

    // No underflow on repeat consume or if another turn boundary fires.
    assert.deepEqual(run.consumePendingPushedTexts(), [], "no underflow on repeat consume");

    releaseAfterTurnOne?.();
    releaseFinal?.();
    await drain;
  });

  it("consumePendingPushedTexts returns and clears every queued text", async () => {
    // Without a turn boundary or a gate-side consume, multiple sendUpdates accumulate.
    // `consumePendingPushedTexts` is how submit_response's pending-input gate drains them.
    // Hold the SDK in `tool_use` so no turn boundary fires and the queue stays unconsumed.
    let release: (() => void) | undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* genStream(): AsyncGenerator<SDKMessage, void> {
      yield* makeMockQuery([makeInitMessage("id"), makeAssistantMessage("thinking", "tool_use")]);
      await released;
      yield* makeMockQuery([makeResultMessage("done")]);
    }
    mockQuery.mockImplementation(() => {
      const inner = makeMockQuery([]);
      const generator = genStream();
      return Object.assign(inner, {
        next: generator.next.bind(generator),
        return: generator.return.bind(generator),
        throw: generator.throw.bind(generator),
        [Symbol.asyncIterator]: () => generator,
      });
    });

    const run = clackSession({ options: { tools: [] }, prompt: "first" }, makeDeps());
    async function drainMessages(): Promise<void> {
      for await (const _msg of run.messages) {
        // drain
      }
    }
    const drain = drainMessages();
    await new Promise((resolve) => setImmediate(resolve));

    await run.sendUpdate("ok ty works");
    await run.sendUpdate("what are you doing");
    assert.equal(run.hasPendingInput(), true, "two pending pushes");

    const drained = run.consumePendingPushedTexts();
    assert.deepEqual(drained, ["ok ty works", "what are you doing"]);
    assert.equal(run.hasPendingInput(), false, "queue cleared after consume");
    assert.deepEqual(run.consumePendingPushedTexts(), [], "subsequent consume returns empty");

    release?.();
    await drain;
  });

  it("hasPendingInput stays clear when initial-prompt turn ends without any sendUpdate", async () => {
    // The initial prompt also produces an `end_turn` assistant message. Without a
    // sendUpdate, the counter must not underflow when the next turn never starts (or
    // when the `awaitingNextTurnStart` flag never observes a decrement target).
    mockQuery.mockImplementation(() =>
      makeMockQuery([
        makeInitMessage("id"),
        makeAssistantMessage("done", "end_turn"),
        makeResultMessage("ok"),
      ]),
    );

    const run = clackSession({ options: { tools: [] }, prompt: "first" }, makeDeps());
    for await (const _msg of run.messages) {
      // drain
    }
    assert.equal(run.hasPendingInput(), false, "never goes negative without a push");
  });

  it("settle resolves futureResponse and the run's status flips to settled", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("id"), makeResultMessage("done")]),
    );

    const run = clackSession({ options: { tools: [] }, prompt: "test" }, makeDeps());
    assert.equal(run.status, "running");
    run.settle({ success: true, answer: "ok" });
    const response = await run.futureResponse;
    assert.equal(response.success, true);
    assert.equal(run.status, "settled");
  });

  it("sets the default session title when the caller gives none", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("id"), makeResultMessage("done")]),
    );

    const run = clackSession({ options: { tools: [] }, prompt: "test" }, makeDeps());
    await collectMessages(run.messages);

    assert.equal(mockQuery.mock.calls[0]?.[0].options?.title, "clack");
  });

  it("passes the caller's session title through unchanged", async () => {
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("id"), makeResultMessage("done")]),
    );

    const run = clackSession({ options: { tools: [], title: "S123" }, prompt: "test" }, makeDeps());
    await collectMessages(run.messages);

    assert.equal(mockQuery.mock.calls[0]?.[0].options?.title, "S123");
  });

  describe("holdInputUntilQueryReady", () => {
    const flushAsync = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

    async function isPending(read: Promise<IteratorResult<SDKUserMessage>>): Promise<boolean> {
      const pending = Symbol("pending");
      const winner = await Promise.race([read, flushAsync().then(() => pending)]);
      return winner === pending;
    }

    function inputIterator(callIndex: number): AsyncIterator<SDKUserMessage> {
      const prompt = mockQuery.mock.calls[callIndex]![0].prompt;
      if (typeof prompt === "string") return assert.fail("Expected AsyncIterable prompt");
      return prompt[Symbol.asyncIterator]();
    }

    async function readText(read: Promise<IteratorResult<SDKUserMessage>>): Promise<string> {
      const next = await read;
      return firstText(next.done ? undefined : next.value);
    }

    function closeOf(callIndex: number): Query["close"] {
      const result = mockQuery.mock.results[callIndex];
      if (result?.type !== "return") return assert.fail("Expected a started query");
      return result.value.close;
    }

    function deferredOnQuery() {
      let release: () => void = () => {};
      const onQuery = vi.fn<(query: Query) => Promise<void>>(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      return { onQuery, release: () => release() };
    }

    beforeEach(() => {
      mockQuery.mockImplementation(() =>
        makeMockQuery([makeInitMessage("id"), makeResultMessage("done")]),
      );
    });

    it("pushes nothing until onQuery resolves, then the initial message once", async () => {
      const { onQuery, release } = deferredOnQuery();
      const run = clackSession(
        { options: { tools: [] }, prompt: "first", onQuery, holdInputUntilQueryReady: true },
        makeDeps(),
      );

      const drain = collectMessages(run.messages);
      await flushAsync();
      expect(onQuery).toHaveBeenCalledTimes(1);
      const iterator = inputIterator(0);
      const firstRead = iterator.next();
      expect(await isPending(firstRead)).toBe(true);

      release();
      await drain;

      expect(await readText(firstRead)).toBe("first");
      expect(await isPending(iterator.next())).toBe(true);
    });

    it("delivers a message pushed while held after release, in order, once each", async () => {
      const { onQuery, release } = deferredOnQuery();
      const run = clackSession(
        { options: { tools: [] }, prompt: "first", onQuery, holdInputUntilQueryReady: true },
        makeDeps(),
      );

      const drain = collectMessages(run.messages);
      await flushAsync();
      await run.sendUpdate("second");
      const iterator = inputIterator(0);
      const firstRead = iterator.next();
      expect(await isPending(firstRead)).toBe(true);

      release();
      await drain;

      expect(await readText(firstRead)).toBe("first");
      expect(await readText(iterator.next())).toBe("second");
      expect(await isPending(iterator.next())).toBe(true);
    });

    it("replays the input once on the fresh stream when a resume's onQuery throws", async () => {
      const onQuery = vi
        .fn<(query: Query) => Promise<void>>()
        .mockRejectedValueOnce(new Error("attach failed"))
        .mockResolvedValue(undefined);
      const run = clackSession(
        {
          options: { tools: [] },
          prompt: "first",
          resumeSessionId: "broken-session",
          onQuery,
          holdInputUntilQueryReady: true,
        },
        makeDeps(),
      );

      await collectMessages(run.messages);

      expect(mockQuery).toHaveBeenCalledTimes(2);
      expect((await inputIterator(0).next()).done).toBe(true);
      const iterator = inputIterator(1);
      expect(await readText(iterator.next())).toBe("first");
      const afterReplay = iterator.next();
      expect(await isPending(afterReplay)).toBe(true);

      await run.sendUpdate("later");
      expect(await readText(afterReplay)).toBe("later");
    });

    it("keeps the message off a resumed query whose onQuery rejects, sending it once to a query without resume", async () => {
      const onQuery = vi
        .fn<(query: Query) => Promise<void>>()
        .mockRejectedValueOnce(new Error("drop failed"))
        .mockResolvedValue(undefined);
      const run = clackSession(
        {
          options: { tools: [] },
          prompt: "first",
          resumeSessionId: "resumed-session",
          onQuery,
          holdInputUntilQueryReady: true,
        },
        makeDeps(),
      );

      await collectMessages(run.messages);

      expect(mockQuery).toHaveBeenCalledTimes(2);
      expect(mockQuery.mock.calls[0]![0].options?.resume).toBe("resumed-session");
      expect((await inputIterator(0).next()).done).toBe(true);
      expect(mockQuery.mock.calls[1]![0].options?.resume).toBeUndefined();
      const iterator = inputIterator(1);
      expect(await readText(iterator.next())).toBe("first");
      expect(await isPending(iterator.next())).toBe(true);
      expect(closeOf(0)).toHaveBeenCalledTimes(1);
      expect(closeOf(1)).not.toHaveBeenCalled();
    });

    it("closes a cold start's query and pushes nothing when its onQuery rejects", async () => {
      const onQuery = vi
        .fn<(query: Query) => Promise<void>>()
        .mockRejectedValue(new Error("drop failed"));
      const run = clackSession(
        { options: { tools: [] }, prompt: "first", onQuery, holdInputUntilQueryReady: true },
        makeDeps(),
      );

      await expect(collectMessages(run.messages)).rejects.toThrow("drop failed");

      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(await isPending(inputIterator(0).next())).toBe(true);
      expect(closeOf(0)).toHaveBeenCalledTimes(1);
    });

    it("rejects iterating messages when onQuery rejects on the fallback query too", async () => {
      const onQuery = vi
        .fn<(query: Query) => Promise<void>>()
        .mockRejectedValue(new Error("drop failed"));
      const run = clackSession(
        {
          options: { tools: [] },
          prompt: "first",
          resumeSessionId: "resumed-session",
          onQuery,
          holdInputUntilQueryReady: true,
        },
        makeDeps(),
      );

      await expect(collectMessages(run.messages)).rejects.toThrow("drop failed");
      expect(onQuery).toHaveBeenCalledTimes(2);
      expect(closeOf(0)).toHaveBeenCalledTimes(1);
      expect(closeOf(1)).toHaveBeenCalledTimes(1);
    });

    it("makes the initial message available before onQuery settles without the param", async () => {
      const { onQuery, release } = deferredOnQuery();
      const run = clackSession({ options: { tools: [] }, prompt: "first", onQuery }, makeDeps());

      const drain = collectMessages(run.messages);
      await flushAsync();
      const iterator = inputIterator(0);
      expect(await readText(iterator.next())).toBe("first");

      release();
      await drain;

      expect(await isPending(iterator.next())).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// Warm spares
// ---------------------------------------------------------------------------

const ATTACHED: McpSetServersResult = { added: [], removed: [], errors: {} };
const MCP_SERVERS = { github: { type: "http" as const, url: "https://example.test/mcp" } };

/** A Query for a spare's `claim` to return, with its `setMcpServers` mock. */
function makeClaimedQuery(
  items: ReadonlyArray<MessageFixture> = [makeInitMessage("warm-id"), makeResultMessage("done")],
) {
  const setMcpServers = vi.fn<Query["setMcpServers"]>().mockResolvedValue(ATTACHED);
  const claimedQuery = Object.assign(makeMockQuery(items), { setMcpServers });
  const claim = vi.fn<SpareProcess["claim"]>().mockReturnValue(claimedQuery);
  return { claim, setMcpServers, claimedQuery };
}

function firstText(msg: SDKUserMessage | undefined): string {
  const content = msg?.message.content;
  if (Array.isArray(content) && content[0] && "text" in content[0]) return content[0].text;
  return assert.fail("Expected text content block");
}

async function readFirst(prompt: string | AsyncIterable<SDKUserMessage>): Promise<string> {
  if (typeof prompt === "string") return assert.fail("Expected AsyncIterable prompt");
  const next = await prompt[Symbol.asyncIterator]().next();
  return firstText(next.done ? undefined : next.value);
}

describe("clackSession on a warm spare", () => {
  beforeEach(() => {
    mockQuery = vi.fn<typeof sdkQuery>();
    mockQuery.mockImplementation(() =>
      makeMockQuery([makeInitMessage("cold-id"), makeResultMessage("done")]),
    );
    vi.spyOn(logger, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("throws at the call when combined with resumeSessionId", () => {
    const spare = createWarmSpareMock();

    expect(() =>
      clackSession(
        { prompt: "test", options: { tools: [] }, resumeSessionId: "prev", spare },
        makeDeps(),
      ),
    ).toThrow(/cannot resume/);
  });

  it("throws at the call when combined with forkSession", () => {
    const spare = createWarmSpareMock();

    expect(() =>
      clackSession(
        { prompt: "test", options: { tools: [] }, forkSession: true, spare },
        makeDeps(),
      ),
    ).toThrow(/cannot resume or fork/);
  });

  it("falls back to a cold run with the same prompt when the claim never settles", async () => {
    vi.useFakeTimers();
    const spare = createWarmSpareMock({
      claim: makeClaimedQuery().claim,
      claimed: new Promise<never>(() => {}),
    });

    const run = clackSession({ prompt: "hello", options: { tools: [] }, spare }, makeDeps());
    const drain = collectMessages(run.messages);
    await vi.advanceTimersByTimeAsync(CLAIM_TIMEOUT_MS);
    const messages = await drain;

    expect(spare.process.close).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(await readFirst(mockQuery.mock.calls[0]![0].prompt)).toBe("hello");
    expect(messages).toEqual([makeInitMessage("cold-id"), makeResultMessage("done")]);
  });

  it("still runs cold when closing the refused spare throws", async () => {
    const spare = createWarmSpareMock({
      claim: makeClaimedQuery().claim,
      claimed: Promise.reject(new Error("settings_not_applied: x")),
      close: vi.fn<SpareProcess["close"]>(() => {
        throw new Error("close failed");
      }),
    });

    const run = clackSession({ prompt: "hello", options: { tools: [] }, spare }, makeDeps());
    await collectMessages(run.messages);

    expect(spare.process.close).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it("does not start a cold run when stopped while the claim is pending", async () => {
    let rejectClaim: (error: Error) => void = () => {};
    const spare = createWarmSpareMock({
      claim: makeClaimedQuery().claim,
      claimed: new Promise<never>((_, reject) => {
        rejectClaim = reject;
      }),
    });

    const run = clackSession({ prompt: "hello", options: { tools: [] }, spare }, makeDeps());
    const drain = collectMessages(run.messages);
    await new Promise((resolve) => setImmediate(resolve));
    const stopped = run.stop("x");
    rejectClaim(new Error("aborted"));
    await drain;
    await stopped;

    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("closes an unclaimed spare when the run stops before messages are iterated", async () => {
    const spare = createWarmSpareMock({ claim: makeClaimedQuery().claim });
    const onTerminal = vi.fn<() => void>();

    const run = clackSession(
      { prompt: "hello", options: { tools: [] }, spare, onTerminal },
      makeDeps(),
    );
    await run.stop("x");

    expect(spare.process.close).toHaveBeenCalledTimes(1);
    expect(spare.process.claim).not.toHaveBeenCalled();
    expect(onTerminal).toHaveBeenCalledTimes(1);
  });

  it("binds onQuery only after the claim settles and the servers attach", async () => {
    const { claim, setMcpServers, claimedQuery } = makeClaimedQuery();
    const spare = createWarmSpareMock({ claim });
    const onQuery = vi.fn<(query: Query) => void>();

    const run = clackSession(
      { prompt: "hello", options: { tools: [], mcpServers: MCP_SERVERS }, spare, onQuery },
      makeDeps(),
    );
    await collectMessages(run.messages);

    expect(setMcpServers).toHaveBeenCalledBefore(onQuery);
    expect(onQuery).toHaveBeenCalledTimes(1);
    expect(onQuery).toHaveBeenCalledWith(claimedQuery);
  });

  it("binds onQuery only to the cold query when the servers fail to attach", async () => {
    const { claim, setMcpServers, claimedQuery } = makeClaimedQuery();
    setMcpServers.mockRejectedValue(new Error("connect failed"));
    const spare = createWarmSpareMock({ claim });
    const onQuery = vi.fn<(query: Query) => void>();

    const run = clackSession(
      { prompt: "hello", options: { tools: [], mcpServers: MCP_SERVERS }, spare, onQuery },
      makeDeps(),
    );
    await collectMessages(run.messages);

    const coldQuery = mockQuery.mock.results[0]?.value;
    assert.ok(coldQuery, "Expected a cold query");
    expect(onQuery).toHaveBeenCalledTimes(1);
    expect(onQuery).toHaveBeenCalledWith(coldQuery);
    expect(onQuery).not.toHaveBeenCalledWith(claimedQuery);
  });

  it("logs a claim refusal as the fallback reason", async () => {
    const spare = createWarmSpareMock({
      claim: makeClaimedQuery().claim,
      claimed: Promise.reject(new Error("settings_not_applied: x")),
    });

    const run = clackSession({ prompt: "hello", options: { tools: [] }, spare }, makeDeps());
    await collectMessages(run.messages);

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("claim refused"));
  });

  it("logs an MCP attach failure as the fallback reason", async () => {
    const { claim, setMcpServers } = makeClaimedQuery();
    setMcpServers.mockResolvedValue({ ...ATTACHED, errors: { github: "connect failed" } });
    const spare = createWarmSpareMock({ claim });

    const run = clackSession(
      { prompt: "hello", options: { tools: [], mcpServers: MCP_SERVERS }, spare },
      makeDeps(),
    );
    await collectMessages(run.messages);

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("attach failure"));
  });

  it("claims with the held input stream and the per-session options", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "oauth-token");
    const { claim } = makeClaimedQuery();
    const spare = createWarmSpareMock({ claim });

    const run = clackSession(
      {
        prompt: "hello",
        options: {
          tools: [],
          cwd: "/repos",
          model: "opus",
          permissionMode: "bypassPermissions",
          title: "S1",
        },
        spare,
      },
      makeDeps(),
    );
    await collectMessages(run.messages);

    const params = claim.mock.calls[0]![0];
    expect(params.options).toEqual({
      cwd: "/repos",
      model: "opus",
      permissionMode: "bypassPermissions",
      title: "S1",
      env: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-token" },
    });
    expect(await readFirst(params.prompt)).toBe("hello");
  });

  it("claims without env when no OAuth token is set", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
    const { claim } = makeClaimedQuery();
    const spare = createWarmSpareMock({ claim });

    const run = clackSession(
      { prompt: "hello", options: { tools: [], cwd: "/repos" }, spare },
      makeDeps(),
    );
    await collectMessages(run.messages);

    expect(claim.mock.calls[0]![0].options).toEqual({ cwd: "/repos", title: "clack" });
  });

  it("attaches the run's MCP servers before releasing the initial prompt", async () => {
    const { claim, setMcpServers } = makeClaimedQuery();
    const spare = createWarmSpareMock({ claim });
    let resolveAttach: ((result: McpSetServersResult) => void) | undefined;
    setMcpServers.mockReturnValue(
      new Promise((resolve) => {
        resolveAttach = resolve;
      }),
    );

    const run = clackSession(
      { prompt: "hello", options: { tools: [], mcpServers: MCP_SERVERS }, spare },
      makeDeps(),
    );
    const drain = collectMessages(run.messages);
    await new Promise((resolve) => setImmediate(resolve));

    expect(setMcpServers).toHaveBeenCalledWith(MCP_SERVERS);
    const prompt = claim.mock.calls[0]![0].prompt;
    if (typeof prompt === "string") assert.fail("Expected AsyncIterable prompt");
    let released = false;
    const next = prompt[Symbol.asyncIterator]()
      .next()
      .then((result) => {
        released = true;
        return result;
      });
    await new Promise((resolve) => setImmediate(resolve));
    expect(released).toBe(false);

    resolveAttach?.(ATTACHED);
    const result = await next;
    expect(firstText(result.done ? undefined : result.value)).toBe("hello");
    await drain;
  });

  it("hands the claimed Query to onQuery and yields its messages", async () => {
    const { claim, claimedQuery } = makeClaimedQuery();
    const spare = createWarmSpareMock({ claim });
    const onQuery = vi.fn<(query: Query) => void>();
    const onSessionId = vi.fn<(sessionId: string) => void>();

    const run = clackSession(
      { prompt: "hello", options: { tools: [] }, spare, onQuery, onSessionId },
      makeDeps(),
    );
    const messages = await collectMessages(run.messages);

    expect(onQuery).toHaveBeenCalledWith(claimedQuery);
    expect(messages).toEqual([makeInitMessage("warm-id"), makeResultMessage("done")]);
    expect(onSessionId).toHaveBeenCalledWith("warm-id");
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("falls back to a cold run when the claim is refused", async () => {
    const spare = createWarmSpareMock({
      claim: makeClaimedQuery().claim,
      claimed: Promise.reject(new Error("settings_not_applied: x")),
    });
    const close = spare.process.close;

    const run = clackSession(
      { prompt: "hello", options: { tools: [], mcpServers: MCP_SERVERS }, spare },
      makeDeps(),
    );
    const messages = await collectMessages(run.messages);

    expect(close).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    const args = mockQuery.mock.calls[0]![0];
    expect(args.options?.mcpServers).toBe(MCP_SERVERS);
    expect(await readFirst(args.prompt)).toBe("hello");
    expect(messages).toEqual([makeInitMessage("cold-id"), makeResultMessage("done")]);
  });

  it("falls back to a cold run when an MCP server fails to attach", async () => {
    const { claim, setMcpServers } = makeClaimedQuery();
    const spare = createWarmSpareMock({ claim });
    const close = spare.process.close;
    setMcpServers.mockResolvedValue({ ...ATTACHED, errors: { github: "connect failed" } });

    const run = clackSession(
      { prompt: "hello", options: { tools: [], mcpServers: MCP_SERVERS }, spare },
      makeDeps(),
    );
    await collectMessages(run.messages);

    expect(close).toHaveBeenCalledTimes(1);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    const args = mockQuery.mock.calls[0]![0];
    expect(args.options?.mcpServers).toBe(MCP_SERVERS);
    expect(await readFirst(args.prompt)).toBe("hello");
  });

  it("keeps the warm run when only an option was not applied", async () => {
    const spare = createWarmSpareMock({
      claim: makeClaimedQuery().claim,
      claimed: Promise.reject(new Error("option_not_applied: model")),
    });
    const close = spare.process.close;

    const run = clackSession({ prompt: "hello", options: { tools: [] }, spare }, makeDeps());
    const messages = await collectMessages(run.messages);

    expect(close).not.toHaveBeenCalled();
    expect(mockQuery).not.toHaveBeenCalled();
    expect(messages).toEqual([makeInitMessage("warm-id"), makeResultMessage("done")]);
  });

  it("uses the spare's abort controller, which stop() aborts", async () => {
    const spare = createWarmSpareMock({ claim: makeClaimedQuery().claim });

    const run = clackSession({ prompt: "hello", options: { tools: [] }, spare }, makeDeps());

    expect(run.abortController).toBe(spare.abortController);
    await run.stop();
    expect(spare.abortController.signal.aborted).toBe(true);
  });

  it("routes the spare's stderr to the run's stderr callback", async () => {
    const spare = createWarmSpareMock({ claim: makeClaimedQuery().claim });
    const routeStderr = spare.routeStderr;
    const stderr = vi.fn<(data: string) => void>();

    const run = clackSession(
      { prompt: "hello", options: { tools: [], stderr }, spare },
      makeDeps(),
    );
    await collectMessages(run.messages);

    expect(routeStderr).toHaveBeenCalledWith(stderr);
  });

  it("sets the run's data access on the spare before claiming it, or the default", async () => {
    const { claim } = makeClaimedQuery();
    const spare = createWarmSpareMock({ claim });
    spare.setDataAccess.mockImplementation(() => {
      expect(claim).not.toHaveBeenCalled();
    });

    await collectMessages(
      clackSession(
        { prompt: "hello", options: { tools: [] }, spare, dataAccess: RUN_ACCESS },
        makeDeps(),
      ).messages,
    );
    expect(spare.setDataAccess).toHaveBeenCalledWith(RUN_ACCESS);

    const other = createWarmSpareMock({ claim: makeClaimedQuery().claim });
    await collectMessages(
      clackSession({ prompt: "hello", options: { tools: [] }, spare: other }, makeDeps()).messages,
    );
    expect(other.setDataAccess).toHaveBeenCalledWith(DEFAULT_ACCESS);
  });
});

describe("buildSpareOptions", () => {
  it("drops the per-session options and sandboxes the rest", () => {
    const abortController = new AbortController();
    const stderr = vi.fn<(data: string) => void>();

    const result = buildSpareOptions(
      {
        tools: ["Read"],
        cwd: "/repos",
        model: "opus",
        title: "S1",
        mcpServers: MCP_SERVERS,
        stderr: vi.fn<(data: string) => void>(),
        maxTurns: 3,
      },
      abortController,
      stderr,
      () => RUN_ACCESS,
    );

    for (const key of ["cwd", "model", "title", "mcpServers"] as const) {
      expect(result).not.toHaveProperty(key);
    }
    expect(result.stderr).toBe(stderr);
    expect(result.abortController).toBe(abortController);
    expect(result.tools).toEqual(["Read"]);
    expect(result.maxTurns).toBe(3);
    expect(result.hooks).toEqual({ PreToolUse: [GUARD] });
    expect(guardAccess()).toBe(RUN_ACCESS);
    expect(result.env).toBe(BUILT_ENV);
    expect(result.verbatimPrompts).toBe(true);
    expect(result.persistSession).toBe(true);
    expect(result).not.toHaveProperty("allowDangerouslySkipPermissions");
  });

  it("drops resume, forkSession and continue", () => {
    const result = buildSpareOptions(
      { tools: [], resume: "prev", forkSession: true, continue: true },
      new AbortController(),
      () => {},
      () => DEFAULT_ACCESS,
    );

    for (const key of ["resume", "forkSession", "continue"] as const) {
      expect(result).not.toHaveProperty(key);
    }
  });

  it("allows skipping permissions only for bypassPermissions", () => {
    const build = (permissionMode: "bypassPermissions" | "default") =>
      buildSpareOptions(
        { tools: [], permissionMode },
        new AbortController(),
        () => {},
        () => DEFAULT_ACCESS,
      );

    expect(build("bypassPermissions").allowDangerouslySkipPermissions).toBe(true);
    expect(build("default")).not.toHaveProperty("allowDangerouslySkipPermissions");
  });
});

describe("prewarmSpare", () => {
  let prewarm: ReturnType<typeof vi.fn<typeof sdkPrewarm>>;
  let spareProcess: SpareProcess;

  beforeEach(() => {
    spareProcess = createWarmSpareMock().process;
    prewarm = vi.fn<typeof sdkPrewarm>().mockResolvedValue(spareProcess);
  });

  function prewarmOptions() {
    const options = prewarm.mock.calls[0]?.[0]?.options;
    assert.ok(options, "Expected prewarm to be called with options");
    return options;
  }

  it("prewarms with the spare options and returns the process and its controller", async () => {
    const spare = await prewarmSpare(
      { tools: ["Read"], cwd: "/repos", mcpServers: MCP_SERVERS },
      prewarm,
    );

    expect(prewarm).toHaveBeenCalledTimes(1);
    const options = prewarmOptions();
    expect(options).not.toHaveProperty("cwd");
    expect(options).not.toHaveProperty("mcpServers");
    expect(options.hooks?.PreToolUse?.[0]).toBe(GUARD);
    expect(options.abortController).toBe(spare.abortController);
    expect(spare.process).toBe(spareProcess);
  });

  it("drops stderr until a sink is routed, then forwards it", async () => {
    const spare = await prewarmSpare({ tools: [] }, prewarm);
    const stderr = prewarmOptions().stderr;
    assert.ok(stderr, "Expected a stderr callback");
    const sink = vi.fn<(data: string) => void>();

    stderr("before");
    spare.routeStderr(sink);
    stderr("after");

    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledWith("after");
  });

  it("guards with the default data access until a claiming run sets its own", async () => {
    const spare = await prewarmSpare({ tools: [] }, prewarm);

    expect(guardAccess()).toBe(DEFAULT_ACCESS);
    spare.setDataAccess(RUN_ACCESS);
    expect(guardAccess()).toBe(RUN_ACCESS);
  });

  it("rejects options the sandbox does not cover before prewarming", async () => {
    await expect(prewarmSpare({ tools: ["Bash"] }, prewarm)).rejects.toThrow(/worker bash guard/);
    expect(prewarm).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Monitor tracking
// ---------------------------------------------------------------------------

describe("clackSession monitor tracking", () => {
  const COLD = [makeInitMessage("cold-id"), makeResultMessage("done")];

  beforeEach(() => {
    mockQuery = vi.fn<typeof sdkQuery>();
    vi.spyOn(logger, "warn").mockImplementation(() => {});
  });

  it("observes every message of a cold run", async () => {
    mockQuery.mockImplementation(() => makeMockQuery(COLD));

    const run = clackSession({ prompt: "hello", options: { tools: [] } }, makeDeps());
    const messages = await collectMessages(run.messages);

    expect(monitors.observe.mock.calls.map(([m]) => m)).toEqual(messages);
    expect(messages).toEqual(COLD);
  });

  it("observes every message of a run on a warm spare", async () => {
    const items = [makeInitMessage("warm-id"), makeResultMessage("done")];
    const spare = createWarmSpareMock({ claim: makeClaimedQuery(items).claim });

    const run = clackSession({ prompt: "hello", options: { tools: [] }, spare }, makeDeps());
    const messages = await collectMessages(run.messages);

    expect(mockQuery).not.toHaveBeenCalled();
    expect(monitors.observe.mock.calls.map(([m]) => m)).toEqual(messages);
    expect(messages).toEqual(items);
  });

  it("observes every message of the fresh run after a resume fallback", async () => {
    mockQuery
      .mockReturnValueOnce(
        makeMockQuery([
          makeResultErrorMessage(["No conversation found with session ID: broken-session"]),
        ]),
      )
      .mockReturnValueOnce(makeMockQuery(COLD));

    const run = clackSession(
      { prompt: "hello", options: { tools: [] }, resumeSessionId: "broken-session" },
      makeDeps(),
    );
    const messages = await collectMessages(run.messages);

    expect(mockQuery).toHaveBeenCalledTimes(2);
    expect(monitors.observe.mock.calls.map(([m]) => m)).toEqual(messages);
    expect(messages).toEqual(COLD);
  });

  it("settles when the tracker says so", () => {
    mockQuery.mockImplementation(() => makeMockQuery(COLD));
    const message = makeResultMessage("done") as SDKMessage;

    const run = clackSession({ prompt: "hello", options: { tools: [] } }, makeDeps());
    monitors.shouldSettle.mockReturnValueOnce(false).mockReturnValueOnce(true);

    expect(run.shouldSettle(message)).toBe(false);
    expect(run.shouldSettle(message)).toBe(true);
    expect(monitors.shouldSettle).toHaveBeenCalledWith(message);
  });
});
