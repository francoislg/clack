import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  McpSdkServerConfigWithInstance,
  McpServerConfig,
  McpServerStatus,
  Query,
  SDKAssistantMessage,
  SDKMessage,
  SDKResultSuccess,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { getConfig, type Config } from "../config.js";
import { validateConfig } from "../configZod.js";
import {
  registerConnectionFeature,
  registerConnectionProvider,
  resetConnectionRegistryForTesting,
} from "../connections/registry.js";
import { getConnection, type ConnectionGrant } from "../connections/store.js";
import { getAccessToken } from "../connections/tokens.js";
import { resetMcpCache } from "../mcp.js";
import { setLoadedPlugins } from "../plugins-core/state.js";
import { initSecureDir } from "../secureDir.js";
import { createSession, getSession, updateSession } from "../sessions.js";
import { _resetForTesting as resetActiveRuns } from "../slack/activeRuns.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import type { McpServerStatusFn, SetMcpServersFn } from "../tools/types.js";
import { askClaude, type ClaudeResponse } from "./index.js";
import { clackSession, type ClackSessionParams } from "./query.js";
import { createRunHandle } from "./runHandle.js";

// A connection-bound remote MCP server across two requesters in one channel thread. Real: the
// mcp.json loader over a file on disk, the connection registry and gate, connections/mcpServers,
// askClaude's turn setup, the attach_integration tool served by the clack MCP server,
// McpServerManager, the turn-start re-attach, conversation selection and the sessions store.
// Faked at the boundaries only: the config cache, the grant store, the access-token layer,
// Slack, and the Agent SDK session (its Query control methods).
vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  return { ...actual, getConfig: vi.fn<typeof actual.getConfig>() };
});
vi.mock("../connections/store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../connections/store.js")>();
  return { ...actual, getConnection: vi.fn() };
});
// No importOriginal: the real module's import graph reaches connections/fetch.ts, which would
// then bind to the real getAccessToken while this factory is still running.
vi.mock("../connections/tokens.js", () => ({
  getAccessToken: vi.fn(),
  forgetAccessToken: vi.fn(),
  resetTokenCacheForTesting: vi.fn(),
}));
vi.mock("./query.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./query.js")>();
  return { ...actual, clackSession: vi.fn<typeof actual.clackSession>() };
});

const USER_A = "UA0000001";
const USER_B = "UB0000002";
const CHANNEL = "C0THREAD1";
const THREAD_TS = "1700000000.000100";
const SHARED_SDK_ID = "sdk-shared";
const PRIVATE_SDK_ID_A = "sdk-private-a";
const PLUGIN = "acme";
const FEATURE = `${PLUGIN}:workspace`;
const SERVER = "acme";
const SERVER_URL = "https://mcp.acme.example/mcp";
const CATALOG_LINE = `- ${SERVER} — Acme workspace tools`;

function grantFor(userId: string): ConnectionGrant {
  return {
    userId,
    provider: "acme",
    scopes: ["workspace.read"],
    features: [FEATURE],
    status: "active",
    connectedAt: "2026-01-01T00:00:00.000Z",
    secret: { iv: "", ciphertext: "", tag: "" },
  };
}

function testConfig(): Config {
  return validateConfig(
    {
      repositories: [],
      mcpServers: { [SERVER]: { alwaysLoad: false, description: "Acme workspace tools" } },
    },
    { botToken: "xoxb-test", appToken: "xapp-test", signingSecret: "test-signing-secret" },
  );
}

/** The Agent SDK Query's MCP control surface: a server sent by setMcpServers reads as connected. */
function createQueryControls() {
  let live = new Set<string>();
  const setMcpServers = vi.fn<SetMcpServersFn>(async (servers) => {
    const names = Object.keys(servers);
    live = new Set(names);
    return { added: names, removed: [], errors: {} };
  });
  const mcpServerStatus = vi.fn<McpServerStatusFn>(async () =>
    [...live].map((name): McpServerStatus => ({ name, status: "connected" })),
  );
  const reconnectMcpServer = vi.fn<(name: string) => Promise<void>>(async () => {});
  return { setMcpServers, mcpServerStatus, reconnectMcpServer };
}

type QueryControls = ReturnType<typeof createQueryControls>;

/** Every setMcpServers call that carried `acme`, with the config it was sent. */
function acmeSends(controls: QueryControls): McpServerConfig[] {
  return controls.setMcpServers.mock.calls.flatMap(([servers]) =>
    servers[SERVER] ? [servers[SERVER]] : [],
  );
}

/** Call `attach_integration` on the turn's clack MCP server, as Claude would. */
async function attachIntegration(
  server: McpSdkServerConfigWithInstance,
  name: string,
): Promise<CallToolResult> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(serverTransport);
  const client = new Client({ name: "connection-mcp-servers", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    return CallToolResultSchema.parse(
      await client.callTool({ name: "attach_integration", arguments: { name } }),
    );
  } finally {
    await client.close();
  }
}

function textOf(result: CallToolResult): string {
  return result.content.map((c) => (c.type === "text" ? c.text : "")).join(" ");
}

interface TurnRun {
  params: ClackSessionParams;
  controls: QueryControls;
  clackServer: McpSdkServerConfigWithInstance;
}

/** Claude calling `mcp__acme__<tool>` and the server answering, as the SDK streams them. */
function acmeToolCall(tool: string, resultText: string): SDKMessage[] {
  const toolUseId = `tu-${tool}`;
  return [
    stub<SDKAssistantMessage>({
      type: "assistant",
      message: stub<SDKAssistantMessage["message"]>({
        content: [
          { type: "tool_use", id: toolUseId, name: `mcp__${SERVER}__${tool}`, input: { q: "x" } },
        ],
      }),
      parent_tool_use_id: null,
    }),
    stub<SDKUserMessage>({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: toolUseId, content: resultText }],
      },
      parent_tool_use_id: null,
    }),
  ];
}

describe("connection-bound MCP servers — two requesters in one channel thread", () => {
  const originalCwd = process.cwd();
  let workDir: string;
  let sessionId: string;
  const slackClient = createSlackClientMock();

  /**
   * Run one addressed turn by `userId` through askClaude. `during` acts as Claude while the
   * SDK session is open; the session then streams `streamed` and ends with a result message.
   */
  async function takeTurn(
    userId: string,
    during: (run: TurnRun) => Promise<void>,
    streamed: SDKMessage[] = [],
  ): Promise<TurnRun & { response: ClaudeResponse }> {
    const session = await getSession(sessionId);
    if (!session) throw new Error("session missing");
    let openStream = (): void => {};
    const streamGate = new Promise<void>((resolve) => {
      openStream = resolve;
    });
    const result = stub<SDKResultSuccess>({ type: "result", subtype: "success", result: "done" });
    async function* stream(): AsyncGenerator<SDKMessage> {
      await streamGate;
      yield* streamed;
      yield result;
    }
    vi.mocked(clackSession).mockImplementation(() =>
      Object.assign(createRunHandle({ push: () => {}, closeInput: () => {} }), {
        messages: stream(),
      }),
    );

    const handle = await askClaude(session, {
      role: "member",
      requester: { userId },
      addressed: true,
      slackClient,
    });

    const params = vi.mocked(clackSession).mock.calls.at(-1)?.[0];
    if (!params) throw new Error("clackSession not called");
    const clackServer = params.options.mcpServers?.clack;
    if (!clackServer || clackServer.type !== "sdk" || !("instance" in clackServer)) {
      throw new Error("clack server missing");
    }
    const controls = createQueryControls();
    await params.onQuery?.(stub<Query>(controls));
    const run: TurnRun = { params, controls, clackServer };
    await during(run);

    openStream();
    const response = await handle.futureResponse;
    params.onTerminal?.();
    return { ...run, response };
  }

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "connection-mcp-servers-"));
    await mkdir(join(workDir, "data"), { recursive: true });
    await writeFile(
      join(workDir, "data", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          [SERVER]: {
            type: "http",
            url: SERVER_URL,
            connection: FEATURE,
            headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
          },
        },
      }),
    );
    process.chdir(workDir);
    // The credentials directory resolves under the temp cwd, so no GitHub server is injected.
    await initSecureDir();
    resetMcpCache();
    resetConnectionRegistryForTesting();
    registerConnectionProvider(PLUGIN, {
      key: "acme",
      label: "Acme",
      authorizeUrl: "https://auth.acme.example/authorize",
      tokenUrl: "https://auth.acme.example/token",
      clientIdKey: "ACME_CLIENT_ID",
      baseScopes: [],
      apiHosts: ["mcp.acme.example"],
    });
    registerConnectionFeature(PLUGIN, {
      provider: "acme",
      key: "workspace",
      label: "Acme workspace",
      scopes: ["workspace.read"],
    });
    setLoadedPlugins({ results: [] });

    const created = await createSession({
      channelId: CHANNEL,
      messageTs: THREAD_TS,
      threadTs: THREAD_TS,
      userId: USER_A,
      trigger: { type: "mentions", userId: USER_A, messageTs: THREAD_TS, messageText: "hi" },
    });
    sessionId = created.sessionId;
    // An earlier shared turn in this thread already ran.
    await updateSession(sessionId, { sdkSessionId: SHARED_SDK_ID });
  });

  beforeEach(() => {
    resetActiveRuns();
    vi.stubEnv("CLACK_SECRETS_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.mocked(getConfig).mockReturnValue(testConfig());
    slackClient.conversations.info.mockResolvedValue({
      ok: true,
      channel: { id: CHANNEL, name: "general", is_channel: true },
    });
    vi.mocked(getConnection).mockImplementation(async (userId) =>
      userId === USER_A ? grantFor(USER_A) : null,
    );
    vi.mocked(getAccessToken).mockResolvedValue({
      ok: true,
      token: "token-a-1",
      expiresAt: Date.now() + 3_600_000,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    setLoadedPlugins({ results: [] });
    resetConnectionRegistryForTesting();
    resetMcpCache();
    process.chdir(originalCwd);
    await rm(workDir, { recursive: true, force: true });
  });

  it("user A's attach sends acme with A's token and records it on A's private conversation only", async () => {
    // Only the timer functions are faked, advancing with real time, so the attach's own waits
    // and the in-memory MCP transport run as usual while the refresh timer stays controllable.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    const run = await takeTurn(
      USER_A,
      async ({ params, controls, clackServer }) => {
        params.onSessionId?.(PRIVATE_SDK_ID_A);
        const result = await attachIntegration(clackServer, SERVER);

        expect(result.isError).not.toBe(true);
        expect(textOf(result)).toContain(`Attached integration: ${SERVER}.`);
        expect(acmeSends(controls)).toEqual([
          { type: "http", url: SERVER_URL, headers: { Authorization: "Bearer token-a-1" } },
        ]);
      },
      acmeToolCall("search", "secret workspace content"),
    );

    expect(run.response.toolCallHistory).toEqual([
      expect.objectContaining({
        tool: `mcp__${SERVER}__search`,
        result: { content: "[redacted]" },
        connection: true,
      }),
    ]);
    // The run ended, so dispose cleared the refresh timer: no token fetch past the refresh point.
    const fetchesAtEnd = vi.mocked(getAccessToken).mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * 3_600_000);
    expect(getAccessToken).toHaveBeenCalledTimes(fetchesAtEnd);

    expect(run.params).toEqual(
      expect.objectContaining({ resumeSessionId: SHARED_SDK_ID, forkSession: true }),
    );
    expect(run.params.prompt).toContain(CATALOG_LINE);
    expect(Object.keys(run.params.options.mcpServers ?? {})).not.toContain(SERVER);
    expect(getAccessToken).toHaveBeenCalledWith(USER_A, "acme");

    const stored = await getSession(sessionId);
    expect(stored?.attachedIntegrations ?? []).not.toContain(SERVER);
    expect(stored?.privateConversations).toEqual([
      { userId: USER_A, sdkSessionId: PRIVATE_SDK_ID_A, attachedServers: [SERVER] },
    ]);
  });

  it("user B's addressed turn never gets acme and its catalog doesn't list it", async () => {
    const run = await takeTurn(USER_B, async ({ clackServer }) => {
      const refused = await attachIntegration(clackServer, SERVER);
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain("it is available only when the person who connected Acme");
    });

    expect(run.params.resumeSessionId).toBe(SHARED_SDK_ID);
    expect(run.params).not.toHaveProperty("forkSession");
    expect(run.params.prompt).not.toContain(CATALOG_LINE);
    expect(Object.keys(run.params.options.mcpServers ?? {})).not.toContain(SERVER);
    expect(acmeSends(run.controls)).toEqual([]);
    expect(getAccessToken).not.toHaveBeenCalledWith(USER_B, expect.anything());

    const stored = await getSession(sessionId);
    expect(stored?.attachedIntegrations ?? []).not.toContain(SERVER);
    expect(stored?.privateConversations).toEqual([
      { userId: USER_A, sdkSessionId: PRIVATE_SDK_ID_A, attachedServers: [SERVER] },
    ]);
  });

  it("user A's next turn re-attaches acme with A's new token without attach_integration", async () => {
    vi.mocked(getAccessToken).mockResolvedValue({
      ok: true,
      token: "token-a-2",
      expiresAt: Date.now() + 3_600_000,
    });

    const run = await takeTurn(USER_A, async ({ controls }) => {
      await vi.waitFor(() => expect(acmeSends(controls)).toHaveLength(1));
    });

    expect(run.params.resumeSessionId).toBe(PRIVATE_SDK_ID_A);
    expect(run.params).not.toHaveProperty("forkSession");
    expect(Object.keys(run.params.options.mcpServers ?? {})).not.toContain(SERVER);
    expect(acmeSends(run.controls)).toEqual([
      { type: "http", url: SERVER_URL, headers: { Authorization: "Bearer token-a-2" } },
    ]);
    const stored = await getSession(sessionId);
    expect(stored?.attachedIntegrations ?? []).not.toContain(SERVER);
  });
});
