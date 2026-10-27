import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { StreamingDelivery } from "./streamingDelivery.js";
import { SlackStreamer } from "../../../streaming/slackStreamer.js";
import {
  makeClient,
  makeMockChatStreamer,
  type MockChatStreamer,
} from "../../../streaming/slackStreamerTestHelpers.js";
import type { MockSlackClient } from "../../testSlackClient.js";

describe("StreamingDelivery + SlackStreamer (uncommitted card)", () => {
  let chatStreamer: MockChatStreamer;
  let client: MockSlackClient;
  let delivery: StreamingDelivery;

  beforeEach(() => {
    vi.useFakeTimers();
    chatStreamer = makeMockChatStreamer();
    client = makeClient({ chatStreamer });
    client.chat.postMessage.mockResolvedValue({ ok: true, ts: "999.000" });
    client.chat.delete.mockResolvedValue({ ok: true });
    delivery = new StreamingDelivery({
      client,
      targetChannel: "C1",
      targetThread: "1.0",
      makeStreamer: async () =>
        new SlackStreamer({
          client,
          channel: "C1",
          threadTs: "1.0",
          userId: "U1",
          taskCard: { minToolCalls: 5, openAfterSeconds: 30 },
        }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("an answer delivered before the card commits opens no card after the turn ends", async () => {
    await delivery.windUp();
    const res = await delivery.deliver({ markdownText: "hi" });
    await delivery.windDown();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(res).toMatchObject({ ok: true, notified: true });
    expect(chatStreamer.append).not.toHaveBeenCalled();
    expect(client.chat.postMessage).toHaveBeenCalledTimes(1);
  });

  it("a discarded turn that never committed opens no card and deletes nothing", async () => {
    await delivery.windUp();
    await delivery.windDown({ discard: true });

    await vi.advanceTimersByTimeAsync(60_000);

    expect(chatStreamer.append).not.toHaveBeenCalled();
    expect(client.chat.delete).not.toHaveBeenCalled();
  });

  it("the commit timer opens the card while the turn is still running", async () => {
    await delivery.windUp();

    await vi.advanceTimersByTimeAsync(31_000);

    expect(chatStreamer.append).toHaveBeenCalledTimes(1);
  });
});
