import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TriggerType } from "../changes/types.js";
import type { DmType } from "../config.js";
import {
  ACTIVE_GRACE_MS,
  KEEPALIVE_MS,
  _resetForTesting,
  closeChannelStatus,
  holdChannelStatus,
  holdWorkingStatus,
  isWorkingStatusSurface,
  requestStop,
  setChannelReleaseStatus,
} from "./agentSessionStatus.js";
import { createSlackClientMock, type MockSlackClient } from "./testSlackClient.js";

type SetStatusResponse = Awaited<ReturnType<MockSlackClient["agents"]["sessions"]["setStatus"]>>;

const okResponse: SetStatusResponse = { ok: true };

function statusCalls(client: MockSlackClient, status: string, threadTs?: string) {
  return client.agents.sessions.setStatus.mock.calls.filter(
    ([args]) => args.status === status && (threadTs === undefined || args.thread_ts === threadTs),
  );
}

describe("agentSessionStatus", () => {
  let client: MockSlackClient;

  beforeEach(() => {
    vi.useFakeTimers();
    client = createSlackClientMock();
    client.agents.sessions.setStatus.mockResolvedValue(okResponse);
  });

  afterEach(() => {
    _resetForTesting();
    vi.useRealTimers();
  });

  it("sends one processing status on the first hold", async () => {
    holdWorkingStatus(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(0);

    expect(client.agents.sessions.setStatus).toHaveBeenCalledTimes(1);
    expect(client.agents.sessions.setStatus).toHaveBeenCalledWith({
      channel_id: "C1",
      thread_ts: "100.1",
      status: "processing",
    });
  });

  it("keeps the indicator on until the last overlapping hold is released", async () => {
    const a = holdWorkingStatus(client, "C1", "100.1");
    const b = holdWorkingStatus(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(0);
    expect(statusCalls(client, "processing")).toHaveLength(1);

    a.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
    expect(statusCalls(client, "active")).toHaveLength(0);

    b.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
    expect(statusCalls(client, "active")).toHaveLength(1);
  });

  it("sends neither active nor a second processing when a new hold arrives within the grace", async () => {
    const a = holdWorkingStatus(client, "C1", "100.1");
    a.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS / 2);
    holdWorkingStatus(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS * 2);

    expect(statusCalls(client, "active")).toHaveLength(0);
    expect(statusCalls(client, "processing")).toHaveLength(1);
  });

  it("re-sends processing on the keepalive while held and stops after the last release", async () => {
    const a = holdWorkingStatus(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
    expect(statusCalls(client, "processing")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
    expect(statusCalls(client, "processing")).toHaveLength(3);

    a.release();
    await vi.advanceTimersByTimeAsync(3 * KEEPALIVE_MS);
    expect(statusCalls(client, "processing")).toHaveLength(3);
  });

  it("treats a second release as a no-op", async () => {
    const a = holdWorkingStatus(client, "C1", "100.1");
    holdWorkingStatus(client, "C1", "100.1");
    a.release();
    a.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS * 2);

    expect(statusCalls(client, "active")).toHaveLength(0);
  });

  it("swallows a failed setStatus call", async () => {
    client.agents.sessions.setStatus.mockRejectedValue(new Error("boom"));

    const a = holdWorkingStatus(client, "C1", "100.1");
    expect(() => a.release()).not.toThrow();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);

    expect(client.agents.sessions.setStatus).toHaveBeenCalledTimes(2);
  });

  it("keeps holds on different threads independent", async () => {
    const a = holdWorkingStatus(client, "C1", "100.1");
    const b = holdWorkingStatus(client, "C1", "200.2");
    await vi.advanceTimersByTimeAsync(0);
    expect(statusCalls(client, "processing", "100.1")).toHaveLength(1);
    expect(statusCalls(client, "processing", "200.2")).toHaveLength(1);

    a.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
    expect(statusCalls(client, "active", "100.1")).toHaveLength(1);
    expect(statusCalls(client, "active", "200.2")).toHaveLength(0);

    b.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
    expect(statusCalls(client, "active", "200.2")).toHaveLength(1);
  });

  it("marks only the stopped thread's holds and defers active to their release", async () => {
    const stopped = holdWorkingStatus(client, "C1", "100.1");
    const other = holdWorkingStatus(client, "C1", "200.2");

    requestStop(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped.stopRequested).toBe(true);
    expect(other.stopRequested).toBe(false);
    expect(statusCalls(client, "active")).toHaveLength(0);

    stopped.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
    expect(statusCalls(client, "active", "100.1")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
    expect(statusCalls(client, "processing", "100.1")).toHaveLength(1);
  });

  it("a stop during the grace period sends active once", async () => {
    const a = holdWorkingStatus(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(0);
    a.release();
    requestStop(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS * 2);

    expect(statusCalls(client, "active", "100.1")).toHaveLength(1);
    const statuses = client.agents.sessions.setStatus.mock.calls
      .filter(([args]) => args.thread_ts === "100.1")
      .map(([args]) => args.status);
    expect(statuses.slice(statuses.indexOf("active") + 1)).not.toContain("processing");
  });

  it("sends active immediately when a stop is requested with no hold", async () => {
    requestStop(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(0);

    expect(client.agents.sessions.setStatus).toHaveBeenCalledWith({
      channel_id: "C1",
      thread_ts: "100.1",
      status: "active",
    });
  });

  it("sends a thread's calls in the order they were issued", async () => {
    let resolveFirst: (value: SetStatusResponse) => void = () => {};
    client.agents.sessions.setStatus.mockImplementationOnce(
      () =>
        new Promise<SetStatusResponse>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const a = holdWorkingStatus(client, "C1", "100.1");
    a.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
    expect(client.agents.sessions.setStatus).toHaveBeenCalledTimes(1);

    resolveFirst(okResponse);
    await vi.advanceTimersByTimeAsync(0);

    expect(client.agents.sessions.setStatus.mock.calls.map(([args]) => args.status)).toEqual([
      "processing",
      "active",
    ]);
  });

  it("keeps sending a thread's calls after a failed one", async () => {
    client.agents.sessions.setStatus.mockRejectedValueOnce(new Error("boom"));

    const a = holdWorkingStatus(client, "C1", "100.1");
    a.release();
    await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);

    expect(client.agents.sessions.setStatus.mock.calls.map(([args]) => args.status)).toEqual([
      "processing",
      "active",
    ]);
  });

  it("does not serialize calls across different threads", async () => {
    client.agents.sessions.setStatus.mockImplementationOnce(
      () => new Promise<SetStatusResponse>(() => {}),
    );

    holdWorkingStatus(client, "C1", "100.1");
    await vi.advanceTimersByTimeAsync(0);
    holdWorkingStatus(client, "C1", "200.2");
    await vi.advanceTimersByTimeAsync(0);

    expect(statusCalls(client, "processing", "100.1")).toHaveLength(1);
    expect(statusCalls(client, "processing", "200.2")).toHaveLength(1);
  });

  describe("channel-level status", () => {
    function channelCalls(status: string) {
      return client.agents.sessions.setStatus.mock.calls.filter(
        ([args]) => args.status === status && !("thread_ts" in args),
      );
    }

    it("sends processing without a thread_ts on a channel hold", async () => {
      holdChannelStatus(client, "C1");
      await vi.advanceTimersByTimeAsync(0);

      expect(client.agents.sessions.setStatus).toHaveBeenCalledTimes(1);
      expect(client.agents.sessions.setStatus).toHaveBeenCalledWith({
        channel_id: "C1",
        status: "processing",
      });
    });

    it("re-sends processing every KEEPALIVE_MS while held", async () => {
      holdChannelStatus(client, "C1");
      await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
      expect(channelCalls("processing")).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(KEEPALIVE_MS);
      expect(channelCalls("processing")).toHaveLength(3);
    });

    it("sends active ACTIVE_GRACE_MS after the release", async () => {
      const hold = holdChannelStatus(client, "C1");
      hold.release();
      await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS - 1);
      expect(channelCalls("active")).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(1);
      expect(client.agents.sessions.setStatus).toHaveBeenLastCalledWith({
        channel_id: "C1",
        status: "active",
      });
    });

    it("sends suspended on release once the release status is suspended", async () => {
      const hold = holdChannelStatus(client, "C1");
      setChannelReleaseStatus(client, "C1", "suspended");
      await vi.advanceTimersByTimeAsync(0);
      expect(channelCalls("suspended")).toHaveLength(0);

      hold.release();
      await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
      expect(channelCalls("suspended")).toHaveLength(1);
      expect(channelCalls("active")).toHaveLength(0);
    });

    it("sends the release status immediately when no hold is live", async () => {
      setChannelReleaseStatus(client, "C1", "suspended");
      await vi.advanceTimersByTimeAsync(0);

      expect(client.agents.sessions.setStatus).toHaveBeenCalledTimes(1);
      expect(client.agents.sessions.setStatus).toHaveBeenCalledWith({
        channel_id: "C1",
        status: "suspended",
      });
    });

    it("sends closed and stops the keepalive on close", async () => {
      holdChannelStatus(client, "C1");
      await vi.advanceTimersByTimeAsync(0);
      closeChannelStatus(client, "C1");
      await vi.advanceTimersByTimeAsync(3 * KEEPALIVE_MS);

      expect(client.agents.sessions.setStatus.mock.calls.map(([args]) => args.status)).toEqual([
        "processing",
        "closed",
      ]);
      expect(client.agents.sessions.setStatus).toHaveBeenLastCalledWith({
        channel_id: "C1",
        status: "closed",
      });
    });

    it("keeps a channel entry and a thread entry in the same channel independent", async () => {
      const channelHold = holdChannelStatus(client, "C1");
      const threadHold = holdWorkingStatus(client, "C1", "100.1");
      await vi.advanceTimersByTimeAsync(0);
      expect(channelCalls("processing")).toHaveLength(1);
      expect(statusCalls(client, "processing", "100.1")).toHaveLength(1);

      setChannelReleaseStatus(client, "C1", "suspended");
      channelHold.release();
      await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
      expect(channelCalls("suspended")).toHaveLength(1);
      expect(statusCalls(client, "active", "100.1")).toHaveLength(0);

      threadHold.release();
      await vi.advanceTimersByTimeAsync(ACTIVE_GRACE_MS);
      expect(statusCalls(client, "active", "100.1")).toHaveLength(1);
      expect(statusCalls(client, "suspended", "100.1")).toHaveLength(0);

      closeChannelStatus(client, "C1");
      await vi.advanceTimersByTimeAsync(0);
      expect(statusCalls(client, "closed", "100.1")).toHaveLength(0);
      expect(channelCalls("closed")).toHaveLength(1);
    });
  });

  const triggers: TriggerType[] = [
    "directMessages",
    "mentions",
    "reactions",
    "autoRespond",
    "scheduled",
    "threadReply",
    "channelReply",
  ];
  const dmTypes: DmType[] = ["assistant", "classic", "agent"];
  const surfaceCases = triggers.flatMap((trigger) =>
    dmTypes.map((dmType) => ({
      trigger,
      dmType,
      expected:
        trigger === "threadReply" ||
        trigger === "mentions" ||
        (trigger === "directMessages" && dmType === "agent"),
    })),
  );

  it.each(surfaceCases)(
    "isWorkingStatusSurface($trigger, $dmType) is $expected",
    ({ trigger, dmType, expected }) => {
      expect(isWorkingStatusSurface(trigger, dmType)).toBe(expected);
    },
  );

  it.each(dmTypes)(
    "is never a working-status surface for autoRespond or channelReply (%s)",
    (dmType) => {
      expect(isWorkingStatusSurface("autoRespond", dmType)).toBe(false);
      expect(isWorkingStatusSurface("channelReply", dmType)).toBe(false);
    },
  );
});
