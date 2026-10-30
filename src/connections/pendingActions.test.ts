import type { ChatPostEphemeralArguments, ChatPostMessageArguments } from "@slack/web-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDmChannel } from "../slack/channelResolver.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { lookupCallContext, type CallContextEntry } from "./callContext.js";
import {
  CANCEL_ACTION_ID,
  CONFIRM_ACTION_ID,
  PENDING_ACTION_TTL_MS,
  claimPendingAction,
  getPendingAction,
  removePendingAction,
  resetPendingActionsForTesting,
  stageConnectionAction,
  stagePendingAction,
  type PendingActionInput,
} from "./pendingActions.js";
import {
  clearPluginConnectionActionExecutors,
  registerConnectionActionExecutor,
  type ConnectionActionExecutor,
} from "./registry.js";

vi.mock("./callContext.js", () => ({ lookupCallContext: vi.fn() }));
vi.mock("../slack/channelResolver.js", () => ({ openDmChannel: vi.fn() }));

/** The pending id carried by the Confirm button of a posted prompt. */
function promptedActionId(
  args: ChatPostEphemeralArguments | ChatPostMessageArguments | undefined,
): string | undefined {
  const blocks = args && "blocks" in args ? args.blocks : undefined;
  const actions = blocks?.at(-1);
  const button = actions && "elements" in actions ? actions.elements[0] : undefined;
  return button && "value" in button ? button.value : undefined;
}

const CTX = { callId: "call-1", requesterId: "U1", conversation: "channel" };

function entry(overrides: Partial<CallContextEntry> = {}): CallContextEntry {
  return {
    requesterId: "U1",
    conversation: "channel",
    pluginName: "acme",
    feature: "acme:docs",
    thread: { channelId: "C1", threadTs: "1.0" },
    ...overrides,
  };
}

function input(overrides: Partial<PendingActionInput> = {}): PendingActionInput {
  return {
    pluginName: "acme",
    feature: "acme:docs",
    key: "edit",
    payload: { id: 1 },
    summary: "Edit doc",
    requesterId: "U1",
    conversation: "channel",
    channelId: "C1",
    threadTs: "1.0",
    ...overrides,
  };
}

describe("pending actions", () => {
  let client: MockSlackClient;
  let executor: ReturnType<typeof vi.fn<ConnectionActionExecutor>>;
  const action = { key: "edit", payload: { id: 1 }, summary: "Edit *doc*" };

  beforeEach(() => {
    vi.useFakeTimers();
    client = createSlackClientMock();
    executor = vi.fn<ConnectionActionExecutor>();
    registerConnectionActionExecutor("acme", "edit", executor);
    vi.mocked(lookupCallContext).mockReturnValue(entry());
  });

  afterEach(() => {
    resetPendingActionsForTesting();
    vi.useRealTimers();
  });

  const stage = (a = action) => stageConnectionAction("acme", CTX, a, { getClient: () => client });

  describe("stageConnectionAction refusals", () => {
    it.each([
      ["no live context", undefined],
      ["another plugin's context", entry({ pluginName: "other" })],
      ["no feature", entry({ feature: undefined })],
      ["no requester", entry({ requesterId: null })],
      ["no thread", entry({ thread: undefined })],
    ])("refuses %s", async (_label, value) => {
      vi.mocked(lookupCallContext).mockReturnValue(value);
      const result = await stage();
      expect(result.ok).toBe(false);
      expect(client.chat.postEphemeral).not.toHaveBeenCalled();
      expect(client.chat.postMessage).not.toHaveBeenCalled();
    });

    it("refuses an unregistered key", async () => {
      expect(await stage({ ...action, key: "missing" })).toEqual({
        ok: false,
        error: 'No action is registered under the key "missing".',
      });
    });

    it.each([
      ["empty", "  "],
      ["too long", "x".repeat(2_901)],
    ])("refuses a %s summary", async (_label, summary) => {
      const result = await stage({ ...action, summary });
      expect(result.ok).toBe(false);
      expect(client.chat.postEphemeral).not.toHaveBeenCalled();
    });

    it("passes the context it got to lookupCallContext", async () => {
      await stage();
      expect(lookupCallContext).toHaveBeenCalledWith(CTX);
    });
  });

  describe("stageConnectionAction prompt", () => {
    it("posts an ephemeral prompt to the requester outside a DM", async () => {
      expect(await stage()).toEqual({ ok: true });
      const args = client.chat.postEphemeral.mock.calls[0]?.[0];
      expect(args).toMatchObject({
        channel: "C1",
        thread_ts: "1.0",
        user: "U1",
        text: "Edit *doc*",
      });
      const blocks = args && "blocks" in args ? args.blocks : undefined;
      expect(blocks?.at(-1)).toMatchObject({
        type: "actions",
        elements: [
          { action_id: CONFIRM_ACTION_ID, style: "primary" },
          { action_id: CANCEL_ACTION_ID },
        ],
      });
      const id = promptedActionId(args);
      expect(id).toBeDefined();
      expect(id && getPendingAction(id)).toMatchObject({
        pluginName: "acme",
        feature: "acme:docs",
        key: "edit",
        payload: { id: 1 },
        requesterId: "U1",
        channelId: "C1",
        threadTs: "1.0",
      });
    });

    it("posts a regular message in a DM", async () => {
      vi.mocked(lookupCallContext).mockReturnValue(entry({ conversation: "dm" }));
      await stage();
      expect(client.chat.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ channel: "C1", text: "Edit *doc*" }),
      );
      expect(client.chat.postEphemeral).not.toHaveBeenCalled();
    });

    it("removes the action when the prompt can't be posted", async () => {
      client.chat.postEphemeral.mockRejectedValue(new Error("channel_not_found"));
      expect(await stage()).toEqual({
        ok: false,
        error: "The confirmation prompt could not be posted: channel_not_found",
      });
      const id = promptedActionId(client.chat.postEphemeral.mock.calls[0]?.[0]);
      expect(id).toBeDefined();
      expect(id && getPendingAction(id)).toBeUndefined();
    });

    it("refuses when Slack isn't connected", async () => {
      const result = await stageConnectionAction("acme", CTX, action, { getClient: () => null });
      expect(result.ok).toBe(false);
    });
  });

  describe("stageConnectionAction in a scheduled run", () => {
    beforeEach(() => {
      vi.mocked(openDmChannel).mockResolvedValue("D_CREATOR");
    });

    it.each([
      ["a channel job", { channelId: "C1", threadTs: "1.0" }],
      ["a channelless job", { channelId: "channelless:job-1" }],
      ["a run with no thread", undefined],
    ])("posts the prompt to the creator's DM for %s", async (_label, thread) => {
      vi.mocked(lookupCallContext).mockReturnValue(
        entry({ requesterId: "U_CREATOR", conversation: "none", scheduled: true, thread }),
      );

      expect(await stage()).toEqual({ ok: true });

      expect(openDmChannel).toHaveBeenCalledWith(client, "U_CREATOR");
      expect(client.chat.postEphemeral).not.toHaveBeenCalled();
      const args = client.chat.postMessage.mock.calls[0]?.[0];
      expect(args).toMatchObject({ channel: "D_CREATOR", text: "Edit *doc*" });
      expect(args).not.toHaveProperty("thread_ts");
      const id = promptedActionId(args);
      const staged = id === undefined ? undefined : getPendingAction(id);
      expect(staged).toMatchObject({
        requesterId: "U_CREATOR",
        conversation: "dm",
        channelId: "D_CREATOR",
      });
      expect(staged).not.toHaveProperty("threadTs");
    });

    it("refuses, posting nothing, when the creator's DM can't be opened", async () => {
      vi.mocked(lookupCallContext).mockReturnValue(
        entry({ requesterId: "U_CREATOR", conversation: "none", scheduled: true }),
      );
      vi.mocked(openDmChannel).mockResolvedValue(null);

      expect(await stage()).toEqual({
        ok: false,
        error: "The confirmation prompt could not be posted: could not open a DM with <@U_CREATOR>",
      });
      expect(client.chat.postMessage).not.toHaveBeenCalled();
      expect(client.chat.postEphemeral).not.toHaveBeenCalled();
    });

    it("keeps no pending action when the DM prompt can't be posted", async () => {
      vi.mocked(lookupCallContext).mockReturnValue(
        entry({ requesterId: "U_CREATOR", conversation: "none", scheduled: true }),
      );
      client.chat.postMessage.mockRejectedValue(new Error("not_allowed"));

      expect(await stage()).toEqual({
        ok: false,
        error: "The confirmation prompt could not be posted: not_allowed",
      });
      const id = promptedActionId(client.chat.postMessage.mock.calls[0]?.[0]);
      expect(id).toBeDefined();
      expect(id && getPendingAction(id)).toBeUndefined();
    });
  });

  describe("store", () => {
    it("expires an entry 24 hours after staging", () => {
      const id = stagePendingAction(input());
      vi.advanceTimersByTime(PENDING_ACTION_TTL_MS - 1);
      expect(getPendingAction(id)).toBeDefined();
      vi.advanceTimersByTime(1);
      expect(getPendingAction(id)).toBeUndefined();
      expect(claimPendingAction(id)).toBeNull();
    });

    it("lets only one claim win", () => {
      const id = stagePendingAction(input());
      expect(claimPendingAction(id)).toMatchObject({ id, key: "edit" });
      expect(claimPendingAction(id)).toBeNull();
    });

    it("removes an entry", () => {
      const id = stagePendingAction(input());
      removePendingAction(id);
      expect(getPendingAction(id)).toBeUndefined();
    });

    it("keeps a plugin's pending actions when its executors are dropped", () => {
      const id = stagePendingAction(input());
      clearPluginConnectionActionExecutors("acme");
      expect(getPendingAction(id)).toBeDefined();
    });
  });
});
