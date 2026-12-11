import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Config } from "../config.js";
import { validateConfig } from "../configZod.js";
import { savePermissionChanges } from "../connections/permissionStore.js";
import { resetConnectionRegistryForTesting } from "../connections/registry.js";
import { getConnection, type ConnectionGrant } from "../connections/store.js";
import { getAccessToken } from "../connections/tokens.js";
import { loadPlugins, type LoadedPlugins } from "../plugins-core/registry.js";
import { getLoadedPlugins, setLoadedPlugins } from "../plugins-core/state.js";
import type { ClackSdkDeps } from "../plugins-sdk/sdk.js";
import {
  createSession,
  getSession,
  updatePrivateConversation,
  updateSession,
  type SessionContext,
} from "../sessions.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { buildQueryContext } from "../tools/context.js";
import {
  resolveTurnConnections,
  type TurnConnectionAccess,
} from "../tools/pluginConnectionGate.js";
import { buildClackTools } from "../tools/server.js";
import { selectConversation } from "./privateConversations.js";

// Two requesters in one channel thread. Real: the google plugin loaded through the real SDK
// factory, the connection registry and gate, resolveTurnConnections, selectConversation, tool
// assembly with its share-in-thread routing, connections.fetch, and the sessions store on disk.
// Faked at the boundaries only: the grant store, the access-token layer, HTTP and Slack.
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

const USER_A = "UA0000001";
const USER_B = "UB0000002";
const CHANNEL = "C0THREAD1";
const THREAD_TS = "1700000000.000100";
const SHARED_SDK_ID = "sdk-shared";
const PRIVATE_SDK_ID_A = "sdk-private-a";
const DOC_1 = "doc1AAAAAAAAAAAA";
const DOC_2 = "doc2BBBBBBBBBBBB";
const DOC_1_URL = `https://docs.google.com/document/d/${DOC_1}/edit`;
const DOC_2_URL = `https://docs.google.com/document/d/${DOC_2}/edit`;
const DOC_1_BODY = {
  tabs: [
    {
      tabProperties: { tabId: "t.0", title: "Tab 1" },
      documentTab: {
        body: {
          content: [
            {
              paragraph: {
                paragraphStyle: { namedStyleType: "HEADING_1" },
                elements: [{ textRun: { content: "Doc one\n" } }],
              },
            },
            { paragraph: { elements: [{ textRun: { content: "Private notes of user A.\n" } }] } },
          ],
        },
      },
    },
  ],
};

function grantFor(userId: string): ConnectionGrant {
  return {
    userId,
    provider: "google",
    account: `${userId.toLowerCase()}@example.com`,
    scopes: ["openid", "email", "https://www.googleapis.com/auth/drive.readonly"],
    features: ["google:docs"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-01-01T00:00:00.000Z",
    secret: { iv: "", ciphertext: "", tag: "" },
  };
}

function testConfig(): Config {
  return validateConfig(
    { repositories: [] },
    { botToken: "xoxb-test", appToken: "xapp-test", signingSecret: "test-signing-secret" },
  );
}

/** Google's answer for a Drive metadata or Docs API document request. */
function driveResponse(url: string): Response {
  if (url.startsWith("https://docs.googleapis.com/")) {
    return new Response(JSON.stringify(DOC_1_BODY), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  return new Response(
    JSON.stringify({
      id: DOC_1,
      name: "Doc one",
      mimeType: "application/vnd.google-apps.document",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function authorizationOf(init: RequestInit | undefined): string | undefined {
  const headers = init?.headers;
  if (!Array.isArray(headers)) return undefined;
  return headers.find(([name]) => name === "authorization")?.[1];
}

interface Turn {
  access: TurnConnectionAccess;
  session: SessionContext;
  toolNames: string[];
  googleServer: McpSdkServerConfigWithInstance | undefined;
}

async function connect(config: McpSdkServerConfigWithInstance): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await config.instance.connect(serverTransport);
  const client = new Client({ name: "private-conversations", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

async function readDoc(
  server: McpSdkServerConfigWithInstance,
  doc: string,
): Promise<CallToolResult> {
  const client = await connect(server);
  try {
    return CallToolResultSchema.parse(
      await client.callTool({ name: "read_drive_file", arguments: { file: doc } }),
    );
  } finally {
    await client.close();
  }
}

function textOf(result: CallToolResult): string {
  return result.content.map((c) => (c.type === "text" ? c.text : "")).join(" ");
}

describe("private conversations — two requesters in one channel thread", () => {
  const originalCwd = process.cwd();
  let workDir: string;
  let plugins: LoadedPlugins;
  let sessionId: string;
  const slackClient = createSlackClientMock();
  const fetchMock = vi.fn<typeof fetch>();

  async function takeTurn(userId: string): Promise<Turn> {
    const session = await getSession(sessionId);
    if (!session) throw new Error("session missing");
    const access = await resolveTurnConnections(
      {
        userId,
        role: "member",
        channelId: CHANNEL,
        slackClient,
        addressed: true,
        accessGrants: session.accessGrants ?? [],
      },
      getLoadedPlugins().results,
    );
    const built = buildClackTools(
      buildQueryContext({
        userId,
        role: "member",
        session,
        config: testConfig(),
        changesWorkflowEnabled: false,
        slackClient,
        connectionAccess: access,
      }),
    );
    return {
      access,
      session,
      toolNames: built.toolNames,
      googleServer: built.mcpServers.google,
    };
  }

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "private-conversations-"));
    const pluginsDir = join(workDir, "plugins");
    await mkdir(join(pluginsDir, "google"), { recursive: true });
    await writeFile(
      join(pluginsDir, "google", "config.json"),
      JSON.stringify({ enabled: true, workspaceDomain: "example.com", features: { docs: true } }),
    );
    process.chdir(workDir);
    resetConnectionRegistryForTesting();
    plugins = await loadPlugins(
      ["google"],
      {
        getSlackClient: () => null,
        registerDelayedBootHandler:
          vi.fn<NonNullable<ClackSdkDeps["registerDelayedBootHandler"]>>(),
      },
      pluginsDir,
    );
    setLoadedPlugins(plugins);
    // Google features default to DM-only; an admin widens Docs so the channel thread can use it.
    await savePermissionChanges(
      [{ id: "google:docs/where", value: ["dm", "group", "channel"] }],
      "UADMIN001",
    );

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
    vi.stubEnv("CLACK_SECRETS_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset().mockImplementation(async (input) => driveResponse(String(input)));
    slackClient.conversations.info.mockResolvedValue({
      ok: true,
      channel: { id: CHANNEL, name: "general", is_channel: true },
    });
    vi.mocked(getConnection).mockImplementation(async (userId) =>
      userId === USER_A ? grantFor(USER_A) : null,
    );
    vi.mocked(getAccessToken).mockImplementation(async (userId) => ({
      ok: true,
      token: `token-${userId}`,
      expiresAt: 1_800_000_000_000,
    }));
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    for (const result of plugins?.results ?? []) {
      for (const watcher of result.watchers ?? []) watcher.close();
    }
    setLoadedPlugins({ results: [] });
    resetConnectionRegistryForTesting();
    process.chdir(originalCwd);
    await rm(workDir, { recursive: true, force: true });
  });

  it("user A's addressed turn forks a private conversation and records Doc 1 as shared by A", async () => {
    const turn = await takeTurn(USER_A);

    expect(turn.access.usableFeatures.has("google:docs")).toBe(true);
    expect(
      selectConversation(turn.session, turn.access.requesterId, true, turn.access.addressed),
    ).toEqual({
      kind: "private",
      ownerId: USER_A,
      resumeId: SHARED_SDK_ID,
      fork: true,
    });
    expect(turn.toolNames).toContain("mcp__google__read_drive_file");
    expect(turn.toolNames).toContain("mcp__google__search_drive");

    const server = turn.googleServer;
    if (!server) throw new Error("google server missing");
    const result = await readDoc(server, DOC_1_URL);

    expect(result.isError).not.toBe(true);
    expect(textOf(result)).toContain("Doc one");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toContain(`/${DOC_1}`);
      expect(authorizationOf(init)).toBe(`Bearer token-${USER_A}`);
    }
    const stored = await getSession(sessionId);
    expect(stored?.accessGrants).toEqual([
      expect.objectContaining({
        kind: "connectionResource",
        feature: "google:docs",
        id: DOC_1,
        grantedBy: USER_A,
      }),
    ]);

    // What askClaude persists once the forked turn reports its new SDK session id.
    await updatePrivateConversation(sessionId, USER_A, { sdkSessionId: PRIVATE_SDK_ID_A });
  });

  it("user B's addressed turn stays in the shared conversation and reads only Doc 1, through A", async () => {
    const turn = await takeTurn(USER_B);

    expect(turn.access.usableFeatures.size).toBe(0);
    expect(turn.access.sharedResources.get("google:docs")).toEqual([
      { id: DOC_1, grantedBy: USER_A },
    ]);
    expect(
      selectConversation(turn.session, turn.access.requesterId, false, turn.access.addressed),
    ).toEqual({
      kind: "shared",
      resumeId: SHARED_SDK_ID,
      fork: false,
    });

    expect(turn.toolNames).toContain("mcp__google__connect_google_docs");
    expect(turn.toolNames).toContain("mcp__google__read_drive_file");
    expect(turn.toolNames).not.toContain("mcp__google__search_drive");

    const server = turn.googleServer;
    if (!server) throw new Error("google server missing");
    const client = await connect(server);
    try {
      const listed = await client.listTools();
      const listedReadDoc = listed.tools.find((t) => t.name === "read_drive_file");
      expect(listedReadDoc?.description).toContain(
        `In this turn only these resources can be read: ${DOC_1}.`,
      );
      expect(listedReadDoc?.description).not.toContain(DOC_2);
      expect(listed.tools.map((t) => t.name)).not.toContain("search_drive");
    } finally {
      await client.close();
    }

    const shared = await readDoc(server, DOC_1_URL);
    expect(shared.isError).not.toBe(true);
    expect(textOf(shared)).toContain("Doc one");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      expect(authorizationOf(init)).toBe(`Bearer token-${USER_A}`);
    }
    expect(getAccessToken).not.toHaveBeenCalledWith(USER_B, expect.anything());

    fetchMock.mockClear();
    const refused = await readDoc(server, DOC_2_URL);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Only the resources shared in this thread can be read here");
    expect(fetchMock).not.toHaveBeenCalled();

    // A shared-mode read records nothing new for B.
    const stored = await getSession(sessionId);
    expect(stored?.accessGrants).toHaveLength(1);
    expect(stored?.accessGrants?.[0]).toMatchObject({ id: DOC_1, grantedBy: USER_A });
  });

  it("user B's turn resumes the shared SDK session, never A's private one", async () => {
    const turn = await takeTurn(USER_B);

    expect(turn.session.privateConversations).toEqual([
      { userId: USER_A, sdkSessionId: PRIVATE_SDK_ID_A },
    ]);
    expect(turn.session.sdkSessionId).toBe(SHARED_SDK_ID);
    const choice = selectConversation(
      turn.session,
      turn.access.requesterId,
      turn.access.usableFeatures.size > 0,
      turn.access.addressed,
    );
    expect(choice.kind).toBe("shared");
    expect(choice.resumeId).toBe(SHARED_SDK_ID);
    expect(choice.resumeId).not.toBe(PRIVATE_SDK_ID_A);

    // A's own next turn goes back to A's private conversation, without forking again.
    const turnA = await takeTurn(USER_A);
    expect(
      selectConversation(
        turnA.session,
        turnA.access.requesterId,
        turnA.access.usableFeatures.size > 0,
        turnA.access.addressed,
      ),
    ).toEqual({ kind: "private", ownerId: USER_A, resumeId: PRIVATE_SDK_ID_A, fork: false });
  });
});
