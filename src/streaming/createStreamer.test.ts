import { beforeEach, describe, expect, it, vi } from "vitest";
import { getConfig, type Config } from "../config.js";
import { createSlackClientMock } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import { createConfiguredStreamer } from "./createStreamer.js";
import { SlackStreamer, type SlackStreamerOptions } from "./slackStreamer.js";

vi.mock("../config.js");
vi.mock("./slackStreamer.js");

describe("createConfiguredStreamer", () => {
  let opts: SlackStreamerOptions;

  beforeEach(() => {
    opts = {
      client: createSlackClientMock(),
      channel: "C1",
      threadTs: "1.1",
      thinkingTitle: "Working",
    };
  });

  it("passes the configured task-card transport alongside the given options", () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ streaming: { taskCardTransport: "streamThenUpdate" } }),
    );

    const streamer = createConfiguredStreamer(opts);

    expect(SlackStreamer).toHaveBeenCalledWith({
      ...opts,
      taskCardTransport: "streamThenUpdate",
    });
    expect(streamer).toBe(vi.mocked(SlackStreamer).mock.instances[0]);
  });

  it("passes the configured task-card opening thresholds", () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({
        streaming: {
          taskCardTransport: "stream",
          taskCard: { minToolCalls: 3, openAfterSeconds: 45 },
        },
      }),
    );

    createConfiguredStreamer(opts);

    expect(SlackStreamer).toHaveBeenCalledWith({
      ...opts,
      taskCardTransport: "stream",
      taskCard: { minToolCalls: 3, openAfterSeconds: 45 },
    });
  });

  it("uses the override transport over the configured one", () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({ streaming: { taskCardTransport: "stream" } }),
    );

    createConfiguredStreamer(opts, { taskCardTransport: "streamThenUpdate" });

    expect(SlackStreamer).toHaveBeenCalledWith({ ...opts, taskCardTransport: "streamThenUpdate" });
  });

  it("defaults to the stream transport and passes no taskCard when streaming config is absent", () => {
    vi.mocked(getConfig).mockReturnValue(stub<Config>({}));

    createConfiguredStreamer(opts);

    expect(SlackStreamer).toHaveBeenCalledWith({ ...opts, taskCardTransport: "stream" });
    expect(vi.mocked(SlackStreamer).mock.calls[0]?.[0]).not.toHaveProperty("taskCard");
  });
});
