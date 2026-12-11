import { vi, type Mock } from "vitest";
import { EventEmitter } from "node:events";
import type { z } from "zod";
import type {
  ClackSdk,
  ClackSdkCodeChannelData,
  ClackSdkCodeChannels,
  ClackSdkConnections,
  ClackSdkMemoryData,
  ClackSdkUserData,
  ClackSdkUsers,
  ClackSdkMemory,
  ClackSdkFiles,
  ClackSdkPreferences,
  ClackSdkPullRequests,
  ClackSdkSecrets,
  ClackUser,
  PluginLogger,
  ToolGroupHandle,
} from "../../plugins-sdk/sdk.js";
import {
  textResult,
  errorResult,
  MAX_TOOL_OUTPUT_CHARS,
  zodErrorToResult,
  imageAndTextResult,
  sourceErrorResult,
  validateQuery,
  MAX_QUERY_LENGTH,
  BlockSchema,
  ALLOWED_BLOCK_TYPES,
  validateBlocks,
  deliveredBlockCount,
  TOTAL_BLOCKS_LIMIT,
  CONTAINER_MAX_CHILDREN,
  postStructuredMessage,
  notificationText,
  toRichTextWithEmoji,
} from "../../plugins-sdk/sdk.js";
import type { TriviaConfig } from "./core/configTypes.js";
import {
  _resetTriviaConfigBridge,
  _setTriviaConfigForTests,
  _setTriviaConfigSdkForTests,
} from "./core/configBridge.js";
import type { RevealSlackDeps } from "./tools/reveal/computeAnswers.js";
import type { LockSlackDeps } from "./tools/lock/lockQuestions.js";
import type { PostQuestionsSlackDeps } from "./tools/questions/postQuestions.js";

type AnyFn = (...args: Array<never>) => unknown;

/**
 * Every function-valued `ClackSdk` collaborator member — the complement of the
 * renderers (`t`, `actionId`, `viewCallbackId`, which have exactly one faithful
 * rendering and stay plain functions, as do `inlineToolName` and a group's `toolName`), the façade's pure helpers (`textResult`,
 * `validateBlocks`, …, assigned the real façade values) and the data members (`capabilities`).
 * `registerInlineTool`, `registerToolGroup` and `registerCronToolGroup` are collaborators too
 * but carry generic / widened-return signatures, so they get dedicated entries on {@link FakeSdk}.
 */
type MockedSdkKeys =
  | "error"
  | "addInlineInstruction"
  | "addPluginInstruction"
  | "readFile"
  | "readFileBuffer"
  | "writeFile"
  | "readFileOrSeed"
  | "watchFile"
  | "reconcileCronJobs"
  | "findOwnedCronJobs"
  | "onDelayedBoot"
  | "onBeforeCronFire"
  | "onChangeOutcome"
  | "findOpenCodeChannel"
  | "dmOwner"
  | "dmUser"
  | "sendMessage"
  | "engageThread"
  | "setThreadContext"
  | "getSlackClient"
  | "registerAction"
  | "registerView"
  | "askClaude"
  | "startThreadConversation"
  | "requestSoftRestart"
  | "registerDictionary"
  | "registerPreferences"
  | "registerConnectionProvider"
  | "registerConnectionFeature"
  | "registerConnectionToolMappings"
  | "registerRefKind";

type RegisterToolParams = Parameters<ToolGroupHandle["registerTool"]>;

/**
 * `registerTool`'s signature with the tool param widened to `{ name: string }`.
 * `Mock<T>` erases generics, and the generic's constraint-instantiated form is
 * NOT mutually assignable with the generic itself (the zod handler args are
 * contravariant) — the widened param is, in both directions. The `ClackSdk` side
 * of the intersection keeps serving the full generic signature to callers; the
 * mock side types `mock.calls` with enough shape to assert on `tool.name`.
 */
type RegisterToolFn = (
  minRole: RegisterToolParams[0],
  tool: { name: string },
  mapping: RegisterToolParams[2],
  options?: RegisterToolParams[3],
) => void;

type MockedLogger = { [K in keyof PluginLogger]: Mock<PluginLogger[K]> };

/** A tool-group handle whose bindings are observable (`toolName` stays a plain renderer). */
export type FakeToolGroup = ToolGroupHandle & {
  registerTool: Mock<RegisterToolFn>;
  addInstruction: Mock<ToolGroupHandle["addInstruction"]>;
};

/** `ClackSdkUsers` with the registry queries observable (`data` stays a plain generic, like production). */
export type FakeSdkUsers = {
  get: Mock<ClackSdkUsers["get"]>;
  list: Mock<ClackSdkUsers["list"]>;
} & ClackSdkUsers;

/** `ClackSdkCodeChannels` with the queries observable (`data` stays a plain generic, like production). */
export type FakeSdkCodeChannels = {
  list: Mock<ClackSdkCodeChannels["list"]>;
  get: Mock<ClackSdkCodeChannels["get"]>;
  access: Mock<ClackSdkCodeChannels["access"]>;
} & ClackSdkCodeChannels;

/** `ClackSdkPullRequests` with `activity` observable; it reads every pull request as "unknown". */
export type FakeSdkPullRequests = {
  activity: Mock<ClackSdkPullRequests["activity"]>;
};

/** `ClackSdkMemory` with the query members observable (`data` stays a plain generic, like production). */
export type FakeSdkMemory = {
  get: Mock<ClackSdkMemory["get"]>;
  list: Mock<ClackSdkMemory["list"]>;
  recall: Mock<ClackSdkMemory["recall"]>;
  remember: Mock<ClackSdkMemory["remember"]>;
  onBeforeExpire: Mock<ClackSdkMemory["onBeforeExpire"]>;
} & ClackSdkMemory;

/**
 * `ClackSdkFiles` with every member observable; `create` and `reservePath` resolve a fake path and
 * write nothing, `open` returns an error result.
 */
export type FakeSdkFiles = {
  create: Mock<ClackSdkFiles["create"]>;
  reservePath: Mock<ClackSdkFiles["reservePath"]>;
  open: Mock<ClackSdkFiles["open"]>;
};

/**
 * `ClackSdkConnections` with every member observable; `fetch`, `fetchBytes` and `stageAction` refuse by
 * default, `registerAction` records nothing.
 */
export type FakeSdkConnections = {
  fetch: Mock<ClackSdkConnections["fetch"]>;
  fetchBytes: Mock<ClackSdkConnections["fetchBytes"]>;
  registerAction: Mock<ClackSdkConnections["registerAction"]>;
  stageAction: Mock<ClackSdkConnections["stageAction"]>;
};

/**
 * `ClackSdkPreferences` — preferences surface. The generic `get` method is not mocked
 * since vi.fn does not preserve generic type parameters; tests override get by calling
 * `sdk.preferences.get.mockResolvedValue(...)` if needed.
 */
export type FakeSdkPreferences = ClackSdkPreferences;

/**
 * `ClackSdk` with every collaborator member widened to a vitest mock. The mock
 * block comes FIRST in the intersection so call-signature resolution prefers the
 * widened forms (`registerToolGroup` returning {@link FakeToolGroup}); `ClackSdk`
 * membership keeps the fake assignable wherever production types are expected.
 *
 * The renderers (`t`, `actionId`, `viewCallbackId`) and the façade's pure helpers
 * (`textResult`, `validateBlocks`, …, assigned the real façade values) are
 * deliberately absent from the mock block: `sdk.t.mockReturnValue(...)` is a
 * compile error, which is how the "never override a renderer" rule is enforced.
 */
export type FakeSdk = {
  registerInlineTool: Mock<RegisterToolFn>;
  registerToolGroup: Mock<(name: string, options: { description: string }) => FakeToolGroup>;
  registerCronToolGroup: Mock<(name: string) => FakeToolGroup>;
  logger: MockedLogger;
  users: FakeSdkUsers;
  codeChannels: FakeSdkCodeChannels;
  pullRequests: FakeSdkPullRequests;
  memory: FakeSdkMemory;
  files: FakeSdkFiles;
  connections: FakeSdkConnections;
  preferences: FakeSdkPreferences;
} & { [K in MockedSdkKeys]: Mock<Extract<ClackSdk[K], AnyFn>> } & ClackSdk;

/**
 * Test-only affordances the `ClackSdk` interface cannot express. Everything here
 * models the OTHER side of the boundary (core acting on its own stores) — never a
 * back door into hidden fake state.
 */
export interface FakeSdkTestHelpers {
  /** The store behind `readFile`/`readFileBuffer`/`writeFile`/`readFileOrSeed` — path → content. */
  files: Map<string, string>;
  /** Models core populating the central user registry (`users.get`/`users.list` read it). */
  saveUser(user: ClackUser): void;
  /** Seed a user's preference slice for testing (writes to preferences store). */
  savePreference(userId: string, slice: object): void;
}

/** Overridable members: the mocked collaborators plus the `capabilities` flags. */
export type FakeSdkOverrides = Partial<Pick<ClackSdk, MockedSdkKeys | "capabilities">> & {
  registerInlineTool?: RegisterToolFn;
};

/** Benign `FSWatcher` stand-in so booting a plugin against the fake never throws. */
class NoopWatcher extends EventEmitter {
  close(): void {}
  ref(): this {
    return this;
  }
  unref(): this {
    return this;
  }
}

function createFakeToolGroup(key: string, kind: ToolGroupHandle["kind"]): FakeToolGroup {
  return {
    fullName: `test:${key}`,
    pluginName: "test",
    kind,
    toolName: (tool) => `mcp__test_${key}__${tool}`,
    registerTool: vi.fn<RegisterToolFn>(() => {}),
    addInstruction: vi.fn<ToolGroupHandle["addInstruction"]>(() => {}),
  };
}

function createFakeSdkUsers(
  identities: Map<string, ClackUser>,
  store: Map<string, object>,
): FakeSdkUsers {
  return {
    get: vi.fn<ClackSdkUsers["get"]>(async (userId) => identities.get(userId) ?? null),
    list: vi.fn<ClackSdkUsers["list"]>(async () => [...identities.values()]),
    // Plain generic like production (`createUsersSurface`) — a vi.fn wrapper would
    // erase the generic and break assignability. Fresh accessor per call, mirroring
    // production; every accessor shares the one backing store, so state written
    // through any of them is readable through the production API.
    data: <T>(schema: z.ZodType<T>): ClackSdkUserData<T> => ({
      get: async (userId) => {
        const raw = store.get(userId);
        return raw === undefined ? null : schema.parse(raw);
      },
      merge: async (userId, partial) => {
        store.set(userId, { ...store.get(userId), ...partial });
      },
    }),
  };
}

function createFakeSdkCodeChannels(store: Map<string, object>): FakeSdkCodeChannels {
  return {
    list: vi.fn<ClackSdkCodeChannels["list"]>(async () => []),
    get: vi.fn<ClackSdkCodeChannels["get"]>(async () => null),
    access: vi.fn<ClackSdkCodeChannels["access"]>(async () => "none"),
    // Plain generic like production (`createCodeChannelsSurface`); every accessor shares the
    // one backing store, keyed by channel id.
    data: <T>(schema: z.ZodType<T>): ClackSdkCodeChannelData<T> => ({
      get: async (channelId) => {
        const raw = store.get(channelId);
        return raw === undefined ? null : schema.parse(raw);
      },
      merge: async (channelId, partial) => {
        store.set(channelId, { ...store.get(channelId), ...partial });
        return true;
      },
    }),
  };
}

function createFakeSdkMemory(store: Map<string, object>): FakeSdkMemory {
  return {
    get: vi.fn<ClackSdkMemory["get"]>(async () => null),
    list: vi.fn<ClackSdkMemory["list"]>(async () => []),
    recall: vi.fn<ClackSdkMemory["recall"]>(async (args) => ({
      total: 0,
      limit: args.limit ?? 20,
      offset: args.offset ?? 0,
      entries: [],
    })),
    remember: vi.fn<ClackSdkMemory["remember"]>(async (input) => {
      const ts = "1970-01-01T00:00:00.000Z";
      return {
        id: input.id,
        what: input.what ?? "",
        why: input.why ?? "",
        staleAfter: input.staleAfter,
        nextSteps: input.nextSteps,
        references: input.references ?? [],
        linkedMemories: input.linkedMemories ?? [],
        createdAt: ts,
        updatedAt: ts,
      };
    }),
    onBeforeExpire: vi.fn<ClackSdkMemory["onBeforeExpire"]>(() => {}),
    data: <T>(schema: z.ZodType<T>): ClackSdkMemoryData<T> => ({
      get: async (id) => {
        const raw = store.get(id);
        return raw === undefined ? null : schema.parse(raw);
      },
      merge: async (id, partial) => {
        store.set(id, { ...store.get(id), ...partial });
      },
    }),
  };
}

function createFakeSdkPreferences(store: Map<string, object>): FakeSdkPreferences {
  return {
    get: async (userId, schema) => {
      const raw = store.get(userId);
      return raw === undefined ? null : schema.parse(raw);
    },
  };
}

/**
 * The canonical `ClackSdk` fake. Every collaborator member is a `vi.fn` carrying
 * a coherent default (file I/O over an in-memory store, users/memory over working
 * namespace stores, memoized tool-group handles), so existing tests keep
 * their behavior while gaining call recording and per-member stubbing.
 *
 * `overrides` seeds a member's default implementation — the member is still a
 * mock wrapping the override, so its calls stay observable. Prefer stubbing via
 * the mock API (`sdk.readFile.mockResolvedValue(...)`) in new tests.
 *
 * Construct in `beforeEach` (never at module scope) so `restoreMocks: true`
 * cannot strip the defaults between tests.
 */
export function createFakeSdk(overrides: FakeSdkOverrides = {}): {
  sdk: FakeSdk;
  testHelpers: FakeSdkTestHelpers;
} {
  const files = new Map<string, string>();
  const identities = new Map<string, ClackUser>();
  const userStore = new Map<string, object>();
  const memoryStore = new Map<string, object>();
  const codeChannelStore = new Map<string, object>();
  const preferencesStore = new Map<string, object>();
  const groups = new Map<string, FakeToolGroup>();
  const toolGroup = (name: string, kind: ToolGroupHandle["kind"]): FakeToolGroup => {
    let group = groups.get(name);
    if (group === undefined) {
      group = createFakeToolGroup(name, kind);
      groups.set(name, group);
    }
    return group;
  };
  const readFile = vi.fn<ClackSdk["readFile"]>(
    overrides.readFile ?? (async (path) => files.get(path) ?? null),
  );
  const writeFile = vi.fn<ClackSdk["writeFile"]>(
    overrides.writeFile ??
      (async (path, content) => {
        files.set(path, content);
      }),
  );

  const sdk: FakeSdk = {
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    capabilities: overrides.capabilities ?? { crons: true },
    error: vi.fn<ClackSdk["error"]>(overrides.error ?? (() => {})),
    addInlineInstruction: vi.fn<ClackSdk["addInlineInstruction"]>(
      overrides.addInlineInstruction ?? (() => {}),
    ),
    addPluginInstruction: vi.fn<ClackSdk["addPluginInstruction"]>(
      overrides.addPluginInstruction ?? (() => {}),
    ),
    registerInlineTool: vi.fn<RegisterToolFn>(overrides.registerInlineTool ?? (() => {})),
    inlineToolName: (tool: string) => `mcp__test__${tool}`,
    registerToolGroup: vi.fn<(name: string, options: { description: string }) => FakeToolGroup>(
      (name) => toolGroup(name, "onDemand"),
    ),
    registerCronToolGroup: vi.fn<(name: string) => FakeToolGroup>((name) =>
      toolGroup(name, "cron"),
    ),
    readFile,
    readFileBuffer: vi.fn<ClackSdk["readFileBuffer"]>(
      overrides.readFileBuffer ??
        (async (path) => {
          const content = files.get(path);
          return content === undefined ? null : Buffer.from(content);
        }),
    ),
    writeFile,
    readFileOrSeed: vi.fn<ClackSdk["readFileOrSeed"]>(
      overrides.readFileOrSeed ??
        (async (path, defaultContent) => {
          const existing = await readFile(path);
          if (existing !== null) return existing;
          await writeFile(path, defaultContent);
          return defaultContent;
        }),
    ),
    watchFile: vi.fn<ClackSdk["watchFile"]>(overrides.watchFile ?? (() => new NoopWatcher())),
    reconcileCronJobs: vi.fn<ClackSdk["reconcileCronJobs"]>(
      overrides.reconcileCronJobs ?? (async () => {}),
    ),
    findOwnedCronJobs: vi.fn<ClackSdk["findOwnedCronJobs"]>(
      overrides.findOwnedCronJobs ?? (async () => []),
    ),
    onDelayedBoot: vi.fn<ClackSdk["onDelayedBoot"]>(overrides.onDelayedBoot ?? (() => {})),
    onBeforeCronFire: vi.fn<ClackSdk["onBeforeCronFire"]>(overrides.onBeforeCronFire ?? (() => {})),
    onChangeOutcome: vi.fn<ClackSdk["onChangeOutcome"]>(overrides.onChangeOutcome ?? (() => {})),
    findOpenCodeChannel: vi.fn<ClackSdk["findOpenCodeChannel"]>(
      overrides.findOpenCodeChannel ?? (async () => null),
    ),
    dmOwner: vi.fn<ClackSdk["dmOwner"]>(overrides.dmOwner ?? (async () => ({ ok: true }))),
    dmUser: vi.fn<ClackSdk["dmUser"]>(overrides.dmUser ?? (async () => ({ ok: true }))),
    sendMessage: vi.fn<ClackSdk["sendMessage"]>(
      overrides.sendMessage ?? (async () => ({ ok: true, ts: "1", channel: "C" })),
    ),
    engageThread: vi.fn<ClackSdk["engageThread"]>(overrides.engageThread ?? (async () => {})),
    setThreadContext: vi.fn<ClackSdk["setThreadContext"]>(
      overrides.setThreadContext ?? (async () => true),
    ),
    getSlackClient: vi.fn<ClackSdk["getSlackClient"]>(overrides.getSlackClient ?? (() => null)),
    registerAction: vi.fn<ClackSdk["registerAction"]>(overrides.registerAction ?? (() => {})),
    registerView: vi.fn<ClackSdk["registerView"]>(overrides.registerView ?? (() => {})),
    askClaude: vi.fn<ClackSdk["askClaude"]>(
      overrides.askClaude ??
        (async () => ({
          text: "",
          stopReason: "end_turn",
          usage: { inputTokens: 0, outputTokens: 0 },
        })),
    ),
    startThreadConversation: vi.fn<ClackSdk["startThreadConversation"]>(
      overrides.startThreadConversation ?? (async () => {}),
    ),
    requestSoftRestart: vi.fn<ClackSdk["requestSoftRestart"]>(
      overrides.requestSoftRestart ?? (() => {}),
    ),
    registerDictionary: vi.fn<ClackSdk["registerDictionary"]>(
      overrides.registerDictionary ?? (() => {}),
    ),
    actionId: (key: string) => `plugin:test:${key}`,
    viewCallbackId: (key: string) => `plugin:test:${key}`,
    // Mirrors the real `t`'s two observable behaviors — a key resolves to a string,
    // and interpolated vars land in it — without coupling tests to dictionary text.
    // Renders as `key` bare, or `key:value[:value…]` when vars are supplied, so a
    // test can assert that a value actually reached the string.
    t: (key: string, vars?: Record<string, string | number>) =>
      vars === undefined ? key : `${key}:${Object.values(vars).join(":")}`,
    textResult,
    errorResult,
    MAX_TOOL_OUTPUT_CHARS,
    zodErrorToResult,
    imageAndTextResult,
    sourceErrorResult,
    validateQuery,
    MAX_QUERY_LENGTH,
    BlockSchema,
    ALLOWED_BLOCK_TYPES,
    validateBlocks,
    deliveredBlockCount,
    TOTAL_BLOCKS_LIMIT,
    CONTAINER_MAX_CHILDREN,
    postStructuredMessage,
    notificationText,
    toRichTextWithEmoji,
    users: createFakeSdkUsers(identities, userStore),
    codeChannels: createFakeSdkCodeChannels(codeChannelStore),
    pullRequests: {
      activity: vi.fn<ClackSdkPullRequests["activity"]>(async () => "unknown"),
    },
    memory: createFakeSdkMemory(memoryStore),
    files: {
      create: vi.fn<ClackSdkFiles["create"]>(async (name) => `/test-downloads/plugin:test/${name}`),
      reservePath: vi.fn<ClackSdkFiles["reservePath"]>(
        async (name) => `/test-downloads/plugin:test/${name}`,
      ),
      open: vi.fn<ClackSdkFiles["open"]>(async () => ({
        content: [{ type: "text", text: "files are not available in the fake SDK" }],
        isError: true,
      })),
    },
    secrets: { get: vi.fn<ClackSdkSecrets["get"]>(() => undefined) },
    preferences: createFakeSdkPreferences(preferencesStore),
    registerPreferences: vi.fn<ClackSdk["registerPreferences"]>(
      overrides.registerPreferences ?? (() => {}),
    ),
    registerConnectionProvider: vi.fn<ClackSdk["registerConnectionProvider"]>(
      overrides.registerConnectionProvider ?? (() => ({ ok: true })),
    ),
    registerConnectionFeature: vi.fn<ClackSdk["registerConnectionFeature"]>(
      overrides.registerConnectionFeature ?? (() => ({ ok: true })),
    ),
    registerConnectionToolMappings: vi.fn<ClackSdk["registerConnectionToolMappings"]>(
      overrides.registerConnectionToolMappings ?? (() => ({ ok: true })),
    ),
    connections: {
      fetch: vi.fn<ClackSdkConnections["fetch"]>(async () => ({
        ok: false,
        error: "connections are not available in the fake SDK",
      })),
      fetchBytes: vi.fn<ClackSdkConnections["fetchBytes"]>(async () => ({
        ok: false,
        error: "connections are not available in the fake SDK",
      })),
      registerAction: vi.fn<ClackSdkConnections["registerAction"]>(),
      stageAction: vi.fn<ClackSdkConnections["stageAction"]>(async () => ({
        ok: false,
        error: "connections are not available in the fake SDK",
      })),
    },
    registerRefKind: vi.fn<ClackSdk["registerRefKind"]>(
      overrides.registerRefKind ?? (() => ({ ok: true })),
    ),
  };

  return {
    sdk,
    testHelpers: {
      files,
      saveUser: (user) => {
        identities.set(user.userId, user);
      },
      savePreference: (userId, slice) => {
        preferencesStore.set(userId, slice);
      },
    },
  };
}

/**
 * Prime the trivia config bridge for a test: reset the module-global cache, point
 * `saveTriviaConfig` at the fake sdk, and inject `config` as the loaded snapshot.
 * The `{ games: [] }` default keeps the omission inert — season bootstrap and
 * cascade resolution simply see an empty workspace. Call in `beforeEach`, never at
 * module scope.
 */
export function primeTriviaConfig(
  sdk: ClackSdk,
  config: TriviaConfig | null = { games: [] },
): void {
  _resetTriviaConfigBridge();
  _setTriviaConfigSdkForTests(sdk);
  _setTriviaConfigForTests(config);
}

/** Canonical fake for `RevealSlackDeps` — Slack available, no reactions, no edits. */
export function createFakeRevealSlackDeps(overrides: Partial<RevealSlackDeps> = {}): {
  [K in keyof RevealSlackDeps]: Mock<RevealSlackDeps[K]>;
} {
  return {
    isAvailable: vi.fn<RevealSlackDeps["isAvailable"]>(overrides.isAvailable ?? (() => null)),
    fetchBotUserId: vi.fn<RevealSlackDeps["fetchBotUserId"]>(
      overrides.fetchBotUserId ?? (async () => "BBOT"),
    ),
    fetchMessageReactions: vi.fn<RevealSlackDeps["fetchMessageReactions"]>(
      overrides.fetchMessageReactions ?? (async () => []),
    ),
    fetchUserDisplayName: vi.fn<RevealSlackDeps["fetchUserDisplayName"]>(
      overrides.fetchUserDisplayName ?? (async () => null),
    ),
    updateMessage: vi.fn<RevealSlackDeps["updateMessage"]>(
      overrides.updateMessage ?? (async () => {}),
    ),
  };
}

/** Canonical fake for `LockSlackDeps` — no Slack client unless overridden. */
export function createFakeLockSlackDeps(overrides: Partial<LockSlackDeps> = {}): {
  [K in keyof LockSlackDeps]: Mock<LockSlackDeps[K]>;
} {
  return {
    getSlackClient: vi.fn<LockSlackDeps["getSlackClient"]>(
      overrides.getSlackClient ?? (() => null),
    ),
  };
}

/** Canonical fake for `PostQuestionsSlackDeps` — Slack available; sequential fake posts. */
export function createFakePostQuestionsSlackDeps(overrides: Partial<PostQuestionsSlackDeps> = {}): {
  [K in keyof PostQuestionsSlackDeps]: Mock<PostQuestionsSlackDeps[K]>;
} {
  let posted = 0;
  return {
    isAvailable: vi.fn<PostQuestionsSlackDeps["isAvailable"]>(
      overrides.isAvailable ?? (() => null),
    ),
    postBlocks: vi.fn<PostQuestionsSlackDeps["postBlocks"]>(
      overrides.postBlocks ??
        (async ({ channel }) => {
          posted++;
          const suffix = String(posted).padStart(3, "0");
          return {
            ts: `1700000${suffix}.000000`,
            permalink: `https://test.slack.com/archives/${channel}/p1700000${suffix}000000`,
          };
        }),
    ),
  };
}
