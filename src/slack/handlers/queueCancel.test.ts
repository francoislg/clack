import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import type { ChatPostEphemeralArguments } from "@slack/web-api";
import { QUEUE_CANCEL_ACTION_ID } from "../../changes/queueNotice.js";
import { t } from "../../i18n/t.js";
import { registerQueueCancelAction, type QueueCancelDeps } from "./queueCancel.js";
import { createBlockActionArgs, createSlackAppMock } from "../testBoltApp.js";

type MockedDeps = { [K in keyof QueueCancelDeps]: Mock<QueueCancelDeps[K]> };

const SESSION_ID = "session-1";
const REQUESTER = "U_REQ";
const OTHER = "U_OTHER";
const THREAD_TS = "1700000000.000001";

function makeDeps(): MockedDeps {
  return {
    cancelQueuedSession: vi.fn<QueueCancelDeps["cancelQueuedSession"]>(() => true),
    queuedNoticeRequester: vi.fn<QueueCancelDeps["queuedNoticeRequester"]>(() => REQUESTER),
    settleQueuedNotice: vi.fn<QueueCancelDeps["settleQueuedNotice"]>(async () => {}),
    isAdmin: vi.fn<QueueCancelDeps["isAdmin"]>(async () => false),
  };
}

function ephemeralText(call: ChatPostEphemeralArguments): string | undefined {
  return "text" in call ? call.text : undefined;
}

describe("registerQueueCancelAction", () => {
  let deps: MockedDeps;

  beforeEach(() => {
    deps = makeDeps();
  });

  async function click(userId: string) {
    const app = createSlackAppMock();
    registerQueueCancelAction(app, deps);
    const [actionId, handler] = app.action.mock.calls[0];
    expect(actionId).toBe(QUEUE_CANCEL_ACTION_ID);
    const args = createBlockActionArgs({
      value: SESSION_ID,
      actionId: QUEUE_CANCEL_ACTION_ID,
      userId,
      channelId: "C001",
    });
    args.body.message = { type: "message", ts: "1700000000.000100", thread_ts: THREAD_TS };
    await handler(args);
    return args;
  }

  function ephemerals(args: Awaited<ReturnType<typeof click>>): ChatPostEphemeralArguments[] {
    return args.client.chat.postEphemeral.mock.calls.map((call) => call[0]);
  }

  it("lets the requester cancel their queued session", async () => {
    const args = await click(REQUESTER);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(deps.queuedNoticeRequester).toHaveBeenCalledWith(SESSION_ID);
    expect(deps.cancelQueuedSession).toHaveBeenCalledWith(
      SESSION_ID,
      `Cancelled from the queued notice by ${REQUESTER}`,
    );
    expect(deps.settleQueuedNotice).toHaveBeenCalledWith(SESSION_ID, "cancelled", REQUESTER);
    expect(ephemerals(args)).toEqual([]);
  });

  it("lets an admin cancel someone else's queued session", async () => {
    deps.isAdmin.mockResolvedValue(true);

    const args = await click(OTHER);

    expect(deps.isAdmin).toHaveBeenCalledWith(OTHER);
    expect(deps.cancelQueuedSession).toHaveBeenCalledWith(
      SESSION_ID,
      `Cancelled from the queued notice by ${OTHER}`,
    );
    expect(deps.settleQueuedNotice).toHaveBeenCalledWith(SESSION_ID, "cancelled", OTHER);
    expect(ephemerals(args)).toEqual([]);
  });

  it("refuses a non-admin who is not the requester", async () => {
    const args = await click(OTHER);

    expect(deps.cancelQueuedSession).not.toHaveBeenCalled();
    expect(deps.settleQueuedNotice).not.toHaveBeenCalled();
    const posted = ephemerals(args);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ channel: "C001", user: OTHER, thread_ts: THREAD_TS });
    expect(ephemeralText(posted[0])).toBe(t("queue.cancel_refused"));
  });

  it("reports not queued when no requester is remembered", async () => {
    deps.queuedNoticeRequester.mockReturnValue(undefined);

    const args = await click(REQUESTER);

    expect(deps.cancelQueuedSession).not.toHaveBeenCalled();
    expect(deps.settleQueuedNotice).not.toHaveBeenCalled();
    const posted = ephemerals(args);
    expect(posted).toHaveLength(1);
    expect(ephemeralText(posted[0])).toBe(t("queue.not_queued"));
  });

  it("reports not queued when the session already left the queue", async () => {
    deps.cancelQueuedSession.mockReturnValue(false);

    const args = await click(REQUESTER);

    expect(deps.cancelQueuedSession).toHaveBeenCalledWith(
      SESSION_ID,
      `Cancelled from the queued notice by ${REQUESTER}`,
    );
    expect(deps.settleQueuedNotice).not.toHaveBeenCalled();
    const posted = ephemerals(args);
    expect(posted).toHaveLength(1);
    expect(ephemeralText(posted[0])).toBe(t("queue.not_queued"));
  });
});
