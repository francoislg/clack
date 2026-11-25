import { describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createReportStatusTool, type ReportStatusDeps } from "./reportStatus.js";
import type { WorkerToolContext } from "../types.js";
import { makeWorkerCtx } from "./testCtx.js";
import { parseToolResult } from "../testToolResult.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeCtx(overrides?: Partial<WorkerToolContext>): WorkerToolContext {
  return makeWorkerCtx(overrides);
}

function makeDeps() {
  const mockPostMessage = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({
    ok: true,
  }));
  const mockGetSlackClient = vi.fn<() => unknown>(() => ({
    chat: { postMessage: mockPostMessage },
  }));

  const mockIsCodeChannel = vi.fn<ReportStatusDeps["isCodeChannel"]>(() => false);

  const deps: ReportStatusDeps = {
    getSlackClient: mockGetSlackClient as ReportStatusDeps["getSlackClient"],
    isCodeChannel: mockIsCodeChannel,
  };

  return { deps, mockGetSlackClient, mockPostMessage, mockIsCodeChannel };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("reportStatus tool", () => {
  it("posts message to Slack thread and returns success", async () => {
    const { deps, mockPostMessage } = makeDeps();

    const ctx = makeCtx();
    const toolDef = createReportStatusTool(ctx, deps);
    const result = await toolDef.handler(
      { message: "Work is done!", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(result.isError, undefined);

    // Verify postMessage was called correctly
    assert.equal(mockPostMessage.mock.calls.length, 1);
    const callArgs = mockPostMessage.mock.calls[0]![0] as {
      channel: string;
      thread_ts: string;
      text: string;
    };
    assert.equal(callArgs.channel, "C123");
    assert.equal(callArgs.thread_ts, "1.0");
    assert.equal(callArgs.text, "Work is done!");
  });

  it("returns error when Slack client is not available", async () => {
    const { deps, mockGetSlackClient } = makeDeps();
    mockGetSlackClient.mockImplementation(() => null);

    const toolDef = createReportStatusTool(makeCtx(), deps);
    const result = await toolDef.handler(
      { message: "Status update", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.ok(parsed.error);
    assert.ok(parsed.error.includes("Slack client not available"));
    assert.equal(result.isError, true);
  });

  it("returns error when postMessage throws", async () => {
    const { deps, mockPostMessage } = makeDeps();
    mockPostMessage.mockImplementation(async () => {
      throw new Error("channel_not_found");
    });

    const toolDef = createReportStatusTool(makeCtx(), deps);
    const result = await toolDef.handler(
      { message: "Hello", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.ok(parsed.error);
    assert.ok(parsed.error.includes("slack error"));
    assert.ok(parsed.error.includes("channel_not_found"));
    assert.equal(result.isError, true);
  });

  it("uses channelId and threadTs from context", async () => {
    const { deps, mockPostMessage } = makeDeps();

    const ctx = makeCtx({ channelId: "C999", threadTs: "99.99" });
    const toolDef = createReportStatusTool(ctx, deps);
    await toolDef.handler({ message: "test", suppress_unfurls: undefined }, { sessionId: "test" });

    const callArgs = mockPostMessage.mock.calls[0]![0] as {
      channel: string;
      thread_ts: string;
    };
    assert.equal(callArgs.channel, "C999");
    assert.equal(callArgs.thread_ts, "99.99");
  });

  it("passes the message argument as text", async () => {
    const { deps, mockPostMessage } = makeDeps();

    const toolDef = createReportStatusTool(makeCtx(), deps);
    await toolDef.handler(
      { message: "Build completed successfully with 0 errors", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    const callArgs = mockPostMessage.mock.calls[0]![0] as { text: string };
    assert.equal(callArgs.text, "Build completed successfully with 0 errors");
  });

  it("omits unfurl flags when suppress_unfurls is not set", async () => {
    const { deps, mockPostMessage } = makeDeps();
    const toolDef = createReportStatusTool(makeCtx(), deps);
    await toolDef.handler(
      { message: "status", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    const callArgs = mockPostMessage.mock.calls[0]![0] as {
      unfurl_links?: false;
      unfurl_media?: false;
    };
    assert.equal("unfurl_links" in callArgs, false);
    assert.equal("unfurl_media" in callArgs, false);
  });

  it("sets unfurl_links and unfurl_media to false when suppress_unfurls is true", async () => {
    const { deps, mockPostMessage } = makeDeps();
    const toolDef = createReportStatusTool(makeCtx(), deps);
    await toolDef.handler({ message: "status", suppress_unfurls: true }, { sessionId: "test" });

    const callArgs = mockPostMessage.mock.calls[0]![0] as {
      unfurl_links?: false;
      unfurl_media?: false;
    };
    assert.equal(callArgs.unfurl_links, false);
    assert.equal(callArgs.unfurl_media, false);
  });

  it("no-ops without posting when the context is silent", async () => {
    const { deps, mockPostMessage, mockGetSlackClient } = makeDeps();

    const toolDef = createReportStatusTool(makeCtx({ silent: true }), deps);
    const result = await toolDef.handler(
      { message: "PR opened", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.posted, false);
    assert.equal(result.isError, undefined);
    // Suppressed entirely — no client lookup, no post.
    assert.equal(mockGetSlackClient.mock.calls.length, 0);
    assert.equal(mockPostMessage.mock.calls.length, 0);
  });

  it("posts in the thread when the channel is not a code channel", async () => {
    const { deps, mockPostMessage, mockIsCodeChannel } = makeDeps();

    const toolDef = createReportStatusTool(makeCtx({ channelId: "C999", threadTs: "9.9" }), deps);
    await toolDef.handler({ message: "test", suppress_unfurls: undefined }, { sessionId: "test" });

    expect(mockIsCodeChannel).toHaveBeenCalledWith("C999");
    expect(mockPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "C999", thread_ts: "9.9" }),
    );
  });

  it("posts top-level when the channel is a code channel", async () => {
    const { deps, mockPostMessage, mockIsCodeChannel } = makeDeps();
    mockIsCodeChannel.mockReturnValue(true);

    const toolDef = createReportStatusTool(makeCtx({ channelId: "CCODE", threadTs: "9.9" }), deps);
    await toolDef.handler({ message: "test", suppress_unfurls: undefined }, { sessionId: "test" });

    expect(mockIsCodeChannel).toHaveBeenCalledWith("CCODE");
    const callArgs = mockPostMessage.mock.calls[0]![0] as Record<string, unknown>;
    assert.equal(callArgs.channel, "CCODE");
    assert.equal("thread_ts" in callArgs, false);
  });
});
