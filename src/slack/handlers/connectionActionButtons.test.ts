import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnContext } from "../../plugins-sdk/sdk.js";
import type { ConnectionActionExecutor } from "../../connections/registry.js";
import type { PendingAction } from "../../connections/pendingActions.js";
import { logger } from "../../logger.js";
import { createBlockActionArgs, createSlackAppMock } from "../testBoltApp.js";
import {
  registerConnectionActionButtonHandlers,
  type ConnectionActionButtonDeps,
} from "./connectionActionButtons.js";

vi.mock("../../connections/store.js", () => ({ getConnection: vi.fn() }));

const ACTION: PendingAction = {
  id: "pa-1",
  createdAt: 0,
  pluginName: "acme",
  feature: "acme:docs",
  key: "edit",
  payload: { doc: "D1" },
  summary: "Edit *D1*",
  requesterId: "U1",
  conversation: "channel",
  channelId: "C1",
  threadTs: "1.0",
};

const LIVE_CTX: TurnContext = { callId: "call-1", requesterId: "U1", conversation: "channel" };

describe("connection action buttons", () => {
  let deps: {
    [K in keyof ConnectionActionButtonDeps]: ReturnType<
      typeof vi.fn<ConnectionActionButtonDeps[K]>
    >;
  };
  let executor: ReturnType<typeof vi.fn<ConnectionActionExecutor>>;

  beforeEach(() => {
    executor = vi.fn<ConnectionActionExecutor>().mockResolvedValue({ ok: true, text: "Done." });
    deps = {
      getPendingAction: vi.fn<ConnectionActionButtonDeps["getPendingAction"]>(() => ACTION),
      claimPendingAction: vi.fn<ConnectionActionButtonDeps["claimPendingAction"]>(() => ACTION),
      removePendingAction: vi.fn<ConnectionActionButtonDeps["removePendingAction"]>(),
      getConnectionActionExecutor: vi.fn<ConnectionActionButtonDeps["getConnectionActionExecutor"]>(
        () => executor,
      ),
      isFeatureUsable: vi.fn<ConnectionActionButtonDeps["isFeatureUsable"]>(async () => true),
      withCallContext: vi.fn<ConnectionActionButtonDeps["withCallContext"]>(),
    };
    deps.withCallContext.mockImplementation((_entry, run) => run(LIVE_CTX));
  });

  async function click(
    actionId: string,
    userId = "U1",
    prepare?: (args: ReturnType<typeof createBlockActionArgs>) => void,
  ) {
    const app = createSlackAppMock();
    registerConnectionActionButtonHandlers(app, deps);
    const [, handler] = app.action.mock.calls[0];
    const args = createBlockActionArgs({ value: "pa-1", actionId, userId, channelId: "C1" });
    prepare?.(args);
    await handler(args);
    return args;
  }

  it("runs the executor once with the payload and a live context when the requester confirms", async () => {
    const args = await click("connection_action_confirm");

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(deps.isFeatureUsable).toHaveBeenCalledWith("acme:docs", "U1");
    expect(deps.claimPendingAction).toHaveBeenCalledWith("pa-1");
    expect(deps.withCallContext).toHaveBeenCalledWith(
      {
        requesterId: "U1",
        conversation: "channel",
        pluginName: "acme",
        feature: "acme:docs",
        thread: { channelId: "C1", threadTs: "1.0" },
      },
      expect.any(Function),
    );
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor).toHaveBeenCalledWith({ doc: "D1" }, LIVE_CTX, undefined);
    expect(args.respond).toHaveBeenCalledWith({
      replace_original: true,
      text: "Done.",
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: "Edit *D1*" } },
        { type: "section", text: { type: "mrkdwn", text: "Done." } },
      ],
    });
  });

  it("runs nothing and tells the clicker when someone else confirms", async () => {
    const args = await click("connection_action_confirm", "U2");

    expect(executor).not.toHaveBeenCalled();
    expect(deps.claimPendingAction).not.toHaveBeenCalled();
    expect(deps.removePendingAction).not.toHaveBeenCalled();
    expect(args.client.chat.postEphemeral).toHaveBeenCalledWith({
      channel: "C1",
      user: "U2",
      thread_ts: "1.0",
      text: "Only the person who asked can confirm or cancel this.",
    });
    expect(args.respond).not.toHaveBeenCalled();
  });

  describe("an action staged with choices", () => {
    const WITH_CHOICES: PendingAction = { ...ACTION, choiceIds: ["accepted", "declined"] };

    beforeEach(() => {
      deps.getPendingAction.mockReturnValue(WITH_CHOICES);
      deps.claimPendingAction.mockReturnValue(WITH_CHOICES);
    });

    it("listens for choice clicks", () => {
      const app = createSlackAppMock();
      registerConnectionActionButtonHandlers(app, deps);
      const [pattern] = app.action.mock.calls[0];
      expect(pattern).toBeInstanceOf(RegExp);
      expect(pattern instanceof RegExp && pattern.test("connection_action_choice:accepted")).toBe(
        true,
      );
    });

    it("runs the executor once with the clicked choice", async () => {
      const args = await click("connection_action_choice:declined");

      expect(deps.isFeatureUsable).toHaveBeenCalledWith("acme:docs", "U1");
      expect(deps.claimPendingAction).toHaveBeenCalledWith("pa-1");
      expect(executor).toHaveBeenCalledTimes(1);
      expect(executor).toHaveBeenCalledWith({ doc: "D1" }, LIVE_CTX, "declined");
      expect(args.respond).toHaveBeenCalledWith(
        expect.objectContaining({ replace_original: true, text: "Done." }),
      );
    });

    it("tells the clicker and leaves the action pending on a choice it did not offer", async () => {
      const args = await click("connection_action_choice:tentative");

      expect(args.ack).toHaveBeenCalledTimes(1);
      expect(executor).not.toHaveBeenCalled();
      expect(deps.claimPendingAction).not.toHaveBeenCalled();
      expect(deps.removePendingAction).not.toHaveBeenCalled();
      expect(args.respond).not.toHaveBeenCalled();
      expect(args.client.chat.postEphemeral).toHaveBeenCalledWith({
        channel: "C1",
        user: "U1",
        thread_ts: "1.0",
        text: "This action is no longer available, so nothing was changed.",
      });

      await click("connection_action_choice:accepted");
      expect(executor).toHaveBeenCalledTimes(1);
      expect(executor).toHaveBeenCalledWith({ doc: "D1" }, LIVE_CTX, "accepted");
    });

    it("runs nothing and tells the clicker when someone else clicks a choice", async () => {
      const args = await click("connection_action_choice:accepted", "U2");

      expect(executor).not.toHaveBeenCalled();
      expect(deps.claimPendingAction).not.toHaveBeenCalled();
      expect(deps.removePendingAction).not.toHaveBeenCalled();
      expect(args.client.chat.postEphemeral).toHaveBeenCalledWith({
        channel: "C1",
        user: "U2",
        thread_ts: "1.0",
        text: "Only the person who asked can confirm or cancel this.",
      });
      expect(args.respond).not.toHaveBeenCalled();
    });
  });

  describe("an action staged by a scheduled run", () => {
    const SCHEDULED: PendingAction = {
      ...ACTION,
      requesterId: "U_CREATOR",
      conversation: "dm",
      channelId: "D_CREATOR",
      threadTs: undefined,
    };

    beforeEach(() => {
      deps.getPendingAction.mockReturnValue(SCHEDULED);
      deps.claimPendingAction.mockReturnValue(SCHEDULED);
    });

    it("runs as the creator's DM turn when the creator confirms", async () => {
      await click("connection_action_confirm", "U_CREATOR");

      expect(deps.isFeatureUsable).toHaveBeenCalledWith("acme:docs", "U_CREATOR");
      expect(deps.withCallContext).toHaveBeenCalledWith(
        {
          requesterId: "U_CREATOR",
          conversation: "dm",
          pluginName: "acme",
          feature: "acme:docs",
          thread: { channelId: "D_CREATOR" },
        },
        expect.any(Function),
      );
      expect(executor).toHaveBeenCalledTimes(1);
    });

    it("stays pending when someone else clicks", async () => {
      await click("connection_action_confirm", "U2");

      expect(executor).not.toHaveBeenCalled();
      expect(deps.claimPendingAction).not.toHaveBeenCalled();
      expect(deps.removePendingAction).not.toHaveBeenCalled();
    });
  });

  it("runs nothing when the grant is no longer usable", async () => {
    deps.isFeatureUsable.mockResolvedValue(false);
    const args = await click("connection_action_confirm");

    expect(executor).not.toHaveBeenCalled();
    expect(deps.removePendingAction).toHaveBeenCalledWith("pa-1");
    expect(args.respond).toHaveBeenCalledWith({
      replace_original: true,
      text: "Your connected account can't be used for this anymore, so nothing was changed. Reconnect it from the Home Tab and ask again.",
    });
  });

  it("removes the action on Cancel and runs nothing", async () => {
    const args = await click("connection_action_cancel");

    expect(executor).not.toHaveBeenCalled();
    expect(deps.removePendingAction).toHaveBeenCalledWith("pa-1");
    expect(args.respond).toHaveBeenCalledWith({
      replace_original: true,
      text: "Cancelled. Nothing was changed.",
    });
  });

  it("runs the executor once on a double click", async () => {
    deps.claimPendingAction.mockReturnValueOnce(ACTION).mockReturnValueOnce(null);
    await click("connection_action_confirm");
    const second = await click("connection_action_confirm");

    expect(executor).toHaveBeenCalledTimes(1);
    expect(second.respond).toHaveBeenCalledWith({
      replace_original: true,
      text: "This request expired or was already handled. Ask again if you still want the change.",
    });
  });

  it("reports an expired or unknown action", async () => {
    deps.getPendingAction.mockReturnValue(undefined);
    const args = await click("connection_action_confirm");

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(executor).not.toHaveBeenCalled();
    expect(args.respond).toHaveBeenCalledWith({
      replace_original: true,
      text: "This request expired or was already handled. Ask again if you still want the change.",
    });
  });

  it("reports an action whose executor is gone", async () => {
    deps.getConnectionActionExecutor.mockReturnValue(undefined);
    const args = await click("connection_action_confirm");

    expect(args.respond).toHaveBeenCalledWith({
      replace_original: true,
      text: "This action is no longer available, so nothing was changed.",
    });
  });

  it("reports a failed executor", async () => {
    executor.mockRejectedValue(new Error("boom"));
    const args = await click("connection_action_confirm");

    expect(args.respond).toHaveBeenCalledWith(
      expect.objectContaining({
        replace_original: true,
        text: "The change failed. Nothing was confirmed as done.",
      }),
    );
  });

  it("logs and resolves when the prompt can't be updated after the executor ran", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const args = await click("connection_action_confirm", "U1", (a) => {
      a.respond.mockRejectedValue(new Error("response_url expired"));
    });

    expect(executor).toHaveBeenCalledTimes(1);
    expect(args.respond).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      "[connections] Could not update the pending-action prompt after it ran: response_url expired",
    );
  });
});
