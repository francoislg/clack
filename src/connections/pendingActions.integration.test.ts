import type { ChatPostEphemeralArguments } from "@slack/web-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnContext } from "../plugins-sdk/sdk.js";
import { createBlockActionArgs, createSlackAppMock } from "../slack/testBoltApp.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { registerConnectionActionButtonHandlers } from "../slack/handlers/connectionActionButtons.js";
import { lookupCallContext, resetCallContextsForTesting, withCallContext } from "./callContext.js";
import { resetPendingActionsForTesting, stageConnectionAction } from "./pendingActions.js";
import {
  registerConnectionActionExecutor,
  registerConnectionFeature,
  registerConnectionProvider,
  resetConnectionRegistryForTesting,
  type ConnectionActionExecutor,
} from "./registry.js";
import {
  resetConnectionStoreDeps,
  setConnectionStoreDeps,
  upsertConnection,
  type ConnectionGrant,
} from "./store.js";

// The real call contexts, pending actions, registry, grant store (over in-memory files) and click
// handler; only the credentials directory and Slack are stubbed.

vi.mock("../secureDir.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../secureDir.js")>()),
  getSecureDirSync: vi.fn(() => "/secure"),
}));

/** The pending id carried by the Confirm button of a posted prompt. */
function promptedActionId(args: ChatPostEphemeralArguments | undefined): string | undefined {
  const blocks = args && "blocks" in args ? args.blocks : undefined;
  const actions = blocks?.at(-1);
  const button = actions && "elements" in actions ? actions.elements[0] : undefined;
  return button && "value" in button ? button.value : undefined;
}

const GRANT: ConnectionGrant = {
  userId: "U1",
  provider: "acme",
  scopes: ["docs.write"],
  features: ["acme:docs"],
  status: "active",
  connectedAt: "2026-01-01T00:00:00.000Z",
  secret: { iv: "", ciphertext: "", tag: "" },
};

describe("pending connection actions (integration)", () => {
  let client: MockSlackClient;

  beforeEach(async () => {
    const files = new Map<string, string>();
    setConnectionStoreDeps({
      readFile: async (path) => {
        const data = files.get(path);
        if (data === undefined) throw new Error(`ENOENT: ${path}`);
        return data;
      },
      writeFile: async (path, data) => {
        files.set(path, data);
      },
      mkdir: async () => undefined,
      fileExists: async (path) => files.has(path),
    });
    registerConnectionProvider("acme", {
      key: "acme",
      label: "Acme",
      authorizeUrl: "https://acme.example/authorize",
      tokenUrl: "https://acme.example/token",
      clientIdKey: "ACME_CLIENT_ID",
      baseScopes: [],
      apiHosts: ["api.acme.example"],
    });
    registerConnectionFeature("acme", {
      provider: "acme",
      key: "docs",
      label: "Docs",
      scopes: ["docs.write"],
    });
    await upsertConnection(GRANT);
    client = createSlackClientMock();
  });

  afterEach(() => {
    resetPendingActionsForTesting();
    resetCallContextsForTesting();
    resetConnectionRegistryForTesting();
    resetConnectionStoreDeps();
  });

  it("runs the executor with a context that is live only during the call", async () => {
    let seenCtx: TurnContext | undefined;
    let liveDuring = false;
    const executor = vi.fn<ConnectionActionExecutor>(async (_payload, ctx) => {
      seenCtx = ctx;
      liveDuring = lookupCallContext(ctx) !== undefined;
      return { ok: true, text: "Edited." };
    });
    registerConnectionActionExecutor("acme", "edit", executor);

    const staged = await withCallContext(
      {
        requesterId: "U1",
        conversation: "channel",
        pluginName: "acme",
        feature: "acme:docs",
        thread: { channelId: "C1", threadTs: "1.0" },
      },
      (ctx) =>
        stageConnectionAction(
          "acme",
          ctx,
          { key: "edit", payload: { doc: "D1" }, summary: "Edit *D1*" },
          { getClient: () => client },
        ),
    );
    expect(staged).toEqual({ ok: true });

    const id = promptedActionId(client.chat.postEphemeral.mock.calls[0]?.[0]);
    expect(id).toBeDefined();

    const app = createSlackAppMock();
    registerConnectionActionButtonHandlers(app);
    const [, handler] = app.action.mock.calls[0];
    const args = createBlockActionArgs({
      value: id,
      actionId: "connection_action_confirm",
      userId: "U1",
      channelId: "C1",
    });
    await handler(args);

    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor).toHaveBeenCalledWith({ doc: "D1" }, expect.anything(), undefined);
    expect(liveDuring).toBe(true);
    expect(lookupCallContext(seenCtx)).toBeUndefined();
    expect(args.respond).toHaveBeenCalledWith(
      expect.objectContaining({ replace_original: true, text: "Edited." }),
    );

    const again = createBlockActionArgs({
      value: id,
      actionId: "connection_action_confirm",
      userId: "U1",
      channelId: "C1",
    });
    await handler(again);
    expect(executor).toHaveBeenCalledTimes(1);
  });
});
