import { describe, it, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import type { AnyChunk, TaskUpdateChunk } from "@slack/types";
import {
  SlackStreamer,
  finalizeStreamedWorkflow,
  fmtElapsed,
  type SlackStreamerLogger,
} from "./slackStreamer.js";
import type { StreamEvent } from "./types.js";
import { t } from "../i18n/t.js";
import type { MockSlackClient } from "../slack/testSlackClient.js";
import {
  makeClient,
  makeMockChatStreamer,
  makeSlackError,
  OPEN_ON_FIRST_TOOL,
  type MockChatStreamer,
} from "./slackStreamerTestHelpers.js";

// ---------------------------------------------------------------------------
// Shared mock logger — injected via SlackStreamerOptions.logger
// ---------------------------------------------------------------------------

type LoggerCall = readonly unknown[];

interface LoggerRecorder {
  warnCalls: LoggerCall[];
  errorCalls: LoggerCall[];
  logger: SlackStreamerLogger;
  reset(): void;
}

function makeLoggerRecorder(): LoggerRecorder {
  const recorder: LoggerRecorder = {
    warnCalls: [],
    errorCalls: [],
    logger: {
      warn: (...args) => {
        recorder.warnCalls.push(args);
      },
      error: (...args) => {
        recorder.errorCalls.push(args);
      },
    },
    reset() {
      recorder.warnCalls.length = 0;
      recorder.errorCalls.length = 0;
    },
  };
  return recorder;
}

const mockLogger = makeLoggerRecorder();

const OPEN_AFTER_MS = OPEN_ON_FIRST_TOOL.openAfterSeconds * 1000;

/** Starts the stream and opens its card before any tool call, through the commit timer. */
async function startOpen(streamer: SlackStreamer): Promise<boolean> {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const started = await streamer.start();
  await vi.advanceTimersByTimeAsync(OPEN_AFTER_MS);
  await setImmediate();
  return started;
}

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The task-update chunks of one append call — the only chunk kind the streamer emits. */
function taskUpdates(chunks: AnyChunk[] | undefined): TaskUpdateChunk[] {
  return (chunks ?? []).filter((c): c is TaskUpdateChunk => c.type === "task_update");
}

/** Extract all chunks sent via append calls. */
function getAppendedChunks(streamer: MockChatStreamer): TaskUpdateChunk[] {
  const chunks: TaskUpdateChunk[] = [];
  for (const call of streamer.append.mock.calls) chunks.push(...taskUpdates(call[0]?.chunks));
  return chunks;
}

/** Find a chunk by its id. */
function findChunk(chunks: TaskUpdateChunk[], id: string): TaskUpdateChunk | undefined {
  return chunks.find((c) => c.id === id);
}

/** Find all chunks matching an id. */
function findChunks(chunks: TaskUpdateChunk[], id: string): TaskUpdateChunk[] {
  return chunks.filter((c) => c.id === id);
}

// ---------------------------------------------------------------------------
// SlackStreamer.start()
// ---------------------------------------------------------------------------

describe("SlackStreamer.start", () => {
  it("opens the card with the Acknowledged thinking task when the commit timer fires", async () => {
    const mockStreamer = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamer });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    const result = await startOpen(streamer);

    assert.equal(result, true);
    assert.equal(streamer.hasFailed, false);

    // Should have appended the initial thinking task
    const chunks = getAppendedChunks(mockStreamer);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].title, "Acknowledged, working on it\u2026");
    assert.equal(chunks[0].status, "in_progress");
  });

  it("with openOnStart, opens the card on start() with no tool call and no timer advance", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const mockStreamer = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamer });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      openOnStart: true,
    });

    assert.equal(await streamer.start(), true);
    await setImmediate();

    const chunks = getAppendedChunks(mockStreamer);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].title, t("streamer.acknowledged"));
    assert.equal(streamer.isUncommitted, false);
  });

  it("without openOnStart, appends nothing after start()", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const mockStreamer = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamer });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
    });

    assert.equal(await streamer.start(), true);
    await setImmediate();

    assert.equal(mockStreamer.append.mock.calls.length, 0);
    assert.equal(streamer.isUncommitted, true);
  });

  it("returns false and marks failed when chatStream throws", async () => {
    const client = makeClient({ throwOnChatStream: true });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    const result = await startOpen(streamer);

    assert.equal(result, false);
    assert.equal(streamer.hasFailed, true);
  });

  it("fetches team ID from auth.test when not provided", async () => {
    const mockStreamer = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamer, teamId: "T_FETCHED" });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      // no teamId provided
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    const result = await startOpen(streamer);
    assert.equal(result, true);
  });

  it("captures message ts from first append response", async () => {
    const mockStreamer = makeMockChatStreamer();
    mockStreamer.append = vi.fn(async () => ({ ok: true, ts: "1111.2222" }));
    const client = makeClient({ chatStreamer: mockStreamer });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    assert.equal(streamer.getMessageTs(), undefined);
    await startOpen(streamer);
    assert.equal(streamer.getMessageTs(), "1111.2222");
  });

  it("returns undefined messageTs when start fails", async () => {
    const client = makeClient({ throwOnChatStream: true });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    assert.equal(streamer.getMessageTs(), undefined);
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer.handleEvent — tool_start
// ---------------------------------------------------------------------------

describe("SlackStreamer.handleEvent — tool_start", () => {
  let mockStreamerObj: MockChatStreamer;
  let streamer: InstanceType<typeof SlackStreamer>;

  beforeEach(async () => {
    mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    // Reset to ignore the initial thinking append
    mockStreamerObj.append.mockClear();
  });

  it("creates a task for a standalone tool", () => {
    const event: StreamEvent = {
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    };

    streamer.handleEvent(event);

    const chunks = getAppendedChunks(mockStreamerObj);
    // Should have the thinking update + the tool task
    const thinkingUpdate = findChunk(chunks, "__thinking__");
    assert.ok(thinkingUpdate);
    assert.equal(thinkingUpdate!.title, "Analyzing\u2026");

    const toolTask = findChunk(chunks, "task-1");
    assert.ok(toolTask);
    assert.equal(toolTask!.title, "Listing repositories");
    assert.equal(toolTask!.status, "in_progress");
  });

  it("skips tools that return null labels (e.g., submit_response)", () => {
    const event: StreamEvent = {
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__submit_response",
      toolArgs: {},
    };

    streamer.handleEvent(event);

    const chunks = getAppendedChunks(mockStreamerObj);
    assert.equal(chunks.length, 0);
  });

  it("groups consecutive Read/Glob/Grep into a single search task", () => {
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "Read",
      toolArgs: { file_path: "/src/index.ts" },
    });

    // Reset to see chunks from next event
    mockStreamerObj.append.mockClear();

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-2",
      toolName: "Grep",
      toolArgs: { pattern: "hello" },
    });

    const chunks = getAppendedChunks(mockStreamerObj);
    // Second tool should reuse the same Slack task ID (task-1)
    const groupTask = findChunk(chunks, "task-1");
    assert.ok(groupTask);
    assert.ok(groupTask!.title!.includes("Searching codebase"));
    assert.ok(groupTask!.title!.includes("(2)"));
  });

  it("creates a new task when tool group key changes", () => {
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "Read",
      toolArgs: { file_path: "/src/index.ts" },
    });

    mockStreamerObj.append.mockClear();

    // Different group: Edit
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-2",
      toolName: "Edit",
      toolArgs: { file_path: "/src/foo.ts" },
    });

    const chunks = getAppendedChunks(mockStreamerObj);
    const editTask = findChunk(chunks, "task-2");
    assert.ok(editTask);
    assert.ok(editTask!.title!.includes("Editing"));
  });

  it("does nothing when streamer is stopped", async () => {
    await streamer.stop();
    mockStreamerObj.append.mockClear();

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    assert.equal(mockStreamerObj.append.mock.calls.length, 0);
  });

  it("does nothing when streamer has failed", async () => {
    // Simulate failure
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("append failed");
    });
    streamer.handleEvent({
      type: "tool_start",
      taskId: "fail-trigger",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    // Allow the async append rejection to settle so `failed` flag gets set
    await setImmediate();

    // Now it should be failed
    assert.equal(streamer.hasFailed, true);
    mockStreamerObj.append.mockClear();
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-2",
      toolName: "Grep",
      toolArgs: { pattern: "test" },
    });

    assert.equal(mockStreamerObj.append.mock.calls.length, 0);
  });

  it("updates the thinking task only once on first tool_start", () => {
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    mockStreamerObj.append.mockClear();

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-2",
      toolName: "mcp__clack__git_log",
      toolArgs: {},
    });

    const chunks = getAppendedChunks(mockStreamerObj);
    const thinkingChunks = findChunks(chunks, "__thinking__");
    // Thinking should NOT be updated again
    assert.equal(thinkingChunks.length, 0);
  });

  it("updates a standalone tool label on re-emit with real args", () => {
    // First emit with empty args (placeholder)
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "Grep",
      toolArgs: {},
    });

    mockStreamerObj.append.mockClear();

    // Re-emit with real args (same taskId)
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "Grep",
      toolArgs: { pattern: "findMe" },
    });

    const chunks = getAppendedChunks(mockStreamerObj);
    const updated = findChunk(chunks, "task-1");
    assert.ok(updated);
    assert.ok(updated!.title!.includes("findMe"));
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer.handleEvent — tool_end
// ---------------------------------------------------------------------------

describe("SlackStreamer.handleEvent — tool_end", () => {
  let mockStreamerObj: MockChatStreamer;
  let streamer: InstanceType<typeof SlackStreamer>;

  beforeEach(async () => {
    mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    mockStreamerObj.append.mockClear();
  });

  it("completes a standalone tool task on tool_end", () => {
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    mockStreamerObj.append.mockClear();

    streamer.handleEvent({ type: "tool_end", taskId: "task-1" });

    const chunks = getAppendedChunks(mockStreamerObj);
    const completed = findChunk(chunks, "task-1");
    assert.ok(completed);
    assert.equal(completed!.status, "complete");
    assert.equal(completed!.title, "Listing repositories");
  });

  it("marks a standalone task as failed with error details", () => {
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    mockStreamerObj.append.mockClear();

    streamer.handleEvent({
      type: "tool_end",
      taskId: "task-1",
      error: true,
      errorMessage: "Something went wrong",
    });

    const chunks = getAppendedChunks(mockStreamerObj);
    const completed = findChunk(chunks, "task-1");
    assert.ok(completed);
    assert.ok(completed!.title!.includes("(failed)"));
    assert.equal(completed!.details, "Something went wrong");
  });

  it("does not complete a grouped task until all members finish", () => {
    // Start two grouped tasks
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "Read",
      toolArgs: { file_path: "/a.ts" },
    });
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-2",
      toolName: "Read",
      toolArgs: { file_path: "/b.ts" },
    });

    mockStreamerObj.append.mockClear();

    // End first — group should still be in_progress
    streamer.handleEvent({ type: "tool_end", taskId: "task-1" });

    let chunks = getAppendedChunks(mockStreamerObj);
    let groupTask = findChunk(chunks, "task-1");
    assert.ok(groupTask);
    assert.equal(groupTask!.status, "in_progress");

    mockStreamerObj.append.mockClear();

    // End second — group should complete
    streamer.handleEvent({ type: "tool_end", taskId: "task-2" });

    chunks = getAppendedChunks(mockStreamerObj);
    groupTask = findChunk(chunks, "task-1");
    assert.ok(groupTask);
    assert.equal(groupTask!.status, "complete");
  });

  it("keeps the per-tool label on a single-item group at completion", () => {
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "Read",
      toolArgs: { file_path: "/a.ts" },
    });

    mockStreamerObj.append.mockClear();
    streamer.handleEvent({ type: "tool_end", taskId: "task-1" });

    const chunks = getAppendedChunks(mockStreamerObj);
    const completed = findChunk(chunks, "task-1");
    assert.ok(completed);
    assert.equal(completed!.status, "complete");
    // Should NOT collapse to the group title "Searching codebase" when only one item ran.
    assert.ok(
      !completed!.title!.includes("Searching codebase"),
      `single-item group should keep per-tool label, got "${completed!.title}"`,
    );
    assert.ok(completed!.title!.includes("Reading"));
  });

  it("ignores tool_end for unknown taskId", () => {
    mockStreamerObj.append.mockClear();

    streamer.handleEvent({ type: "tool_end", taskId: "unknown-task" });

    assert.equal(mockStreamerObj.append.mock.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer.handleEvent — text
// ---------------------------------------------------------------------------

describe("SlackStreamer.handleEvent — text", () => {
  it("ignores text events (no append)", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    mockStreamerObj.append.mockClear();

    streamer.handleEvent({ type: "text", text: "Hello world" });

    assert.equal(mockStreamerObj.append.mock.calls.length, 0);
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer.stop
// ---------------------------------------------------------------------------

describe("SlackStreamer.stop", () => {
  it("finalizes the thinking task and calls chatStreamer.stop", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    mockStreamerObj.append.mockClear();

    await streamer.stop();

    const chunks = getAppendedChunks(mockStreamerObj);
    const thinking = findChunk(chunks, "__thinking__");
    assert.ok(thinking);
    assert.equal(thinking!.status, "complete");
    assert.equal(thinking!.title, "Acknowledged, working on it\u2026");

    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
  });

  it("uses 'Analyzing...' title when thinking was finalized by a tool", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    // Trigger a tool to finalize thinking
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    mockStreamerObj.append.mockClear();
    await streamer.stop();

    const chunks = getAppendedChunks(mockStreamerObj);
    const thinking = findChunk(chunks, "__thinking__");
    assert.ok(thinking);
    assert.equal(thinking!.title, "Analyzing\u2026");
  });

  it("passes markdownText to chatStreamer.stop", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await streamer.stop({ markdownText: "Done!" });

    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
    assert.equal(mockStreamerObj.stop.mock.calls[0][0]?.markdown_text, "Done!");
  });

  it("passes blocks to chatStreamer.stop", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    const blocks = [{ type: "section" as const, text: { type: "mrkdwn" as const, text: "hello" } }];
    await streamer.stop({ blocks });

    assert.deepEqual(mockStreamerObj.stop.mock.calls[0][0]?.blocks, blocks);
  });

  it("is idempotent (calling stop twice does not fail)", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await streamer.stop();
    await streamer.stop();

    // stop on the chatStreamer should only be called once
    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
  });

  it("does nothing when start was never called", async () => {
    const streamer = new SlackStreamer({
      client: makeClient(),
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await assert.doesNotReject(streamer.stop());
  });

  it("skips chatStreamer.stop when stream has failed", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    // Make append fail so stream is marked failed
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("broken");
    });

    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    // start's append should have failed, marking it as failed

    await streamer.stop();

    assert.equal(mockStreamerObj.stop.mock.calls.length, 0);
  });

  it("force-completes standalone tasks still tracked in taskSlack", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    // Start a standalone tool but don't end it
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-standalone",
      toolName: "mcp__clack_admin__propose_config_update",
      toolArgs: { config: "test" },
    });

    mockStreamerObj.append.mockClear();

    await streamer.stop();

    const chunks = getAppendedChunks(mockStreamerObj);
    const standaloneComplete = chunks.find(
      (c) => c.id === "task-standalone" && c.status === "complete",
    );
    assert.ok(standaloneComplete, "standalone task should be force-completed on stop");
  });

  it("force-completes the open group on stop", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    // Start a grouped tool but don't end it
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "Read",
      toolArgs: { file_path: "/a.ts" },
    });

    mockStreamerObj.append.mockClear();

    await streamer.stop();

    const chunks = getAppendedChunks(mockStreamerObj);
    // Should have a complete chunk for the open group
    const groupComplete = chunks.find((c) => c.id === "task-1" && c.status === "complete");
    assert.ok(groupComplete);
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer.hasFailed
// ---------------------------------------------------------------------------

describe("SlackStreamer.hasFailed", () => {
  it("returns false initially", () => {
    const streamer = new SlackStreamer({
      client: makeClient(),
      channel: "C_CHAN",
      threadTs: "1234.5678",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    assert.equal(streamer.hasFailed, false);
  });

  it("returns true after append failure", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("fail");
    });

    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer); // append will fail
    assert.equal(streamer.hasFailed, true);
  });
});

// ---------------------------------------------------------------------------
// finalizeStreamedWorkflow
// ---------------------------------------------------------------------------

describe("finalizeStreamedWorkflow", () => {
  it("stops the streamer on success", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    mockStreamerObj.append.mockClear();

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: true },
      "Change",
    );

    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
  });

  it("stops with the worker's reply as the final message on a reply", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: true, reply: "X already ships." },
      "Change",
    );

    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
    assert.ok(mockStreamerObj.stop.mock.calls[0][0]?.markdown_text?.includes("X already ships."));
    assert.equal(client.chat.postMessage.mock.calls.length, 0);
  });

  it("stops with error message on failure", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: false, error: "timeout" },
      "Change",
    );

    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
    assert.ok(
      mockStreamerObj.stop.mock.calls[0][0]?.markdown_text?.includes("Change failed: timeout"),
    );
  });

  it("stops with the restart notice when a restart interrupted the run", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: false, interrupted: true, error: "stopped" },
      "Change",
    );

    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
    assert.equal(
      mockStreamerObj.stop.mock.calls[0][0]?.markdown_text,
      t("shutdown.run_interrupted"),
    );
  });

  it("posts fallback message when streamer has failed", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    // Make the streamer fail during start
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("broken");
    });

    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer); // This will fail and mark hasFailed = true

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: false, error: "oops" },
      "Update",
    );

    // Should have fallen back to chat.postMessage
    const postMessage = vi.mocked(client.chat.postMessage);
    assert.equal(postMessage.mock.calls.length, 1);
    const pmArgs = postMessage.mock.calls[0][0];
    assert.equal(pmArgs.channel, "C_CHAN");
    assert.equal(pmArgs.thread_ts, "1234.5678");
    // `text` is optional across the ChatPostMessageArguments union; narrow before reading it.
    assert.ok("text" in pmArgs && pmArgs.text?.includes("Update failed: oops"));
  });

  it("posts a success fallback with PR URL when streamer has failed mid-run", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("broken");
    });
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: true, prUrl: "https://example.com/pull/42" },
      "Change request",
    );

    const pm = client.chat.postMessage;
    assert.equal(pm.mock.calls.length, 1);
    const args = pm.mock.calls[0]?.[0];
    const text = args && "text" in args ? (args.text ?? "") : "";
    assert.ok(text.includes("Change request complete"));
    assert.ok(text.includes("https://example.com/pull/42"));
  });

  it("does not post a success fallback when the streamer is healthy", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: true, prUrl: "https://example.com/pull/42" },
      "Change request",
    );

    const pm = client.chat.postMessage;
    assert.equal(pm.mock.calls.length, 0);
  });

  it("omits unfurl flags on the fallback post when suppressUnfurls is not set", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("broken");
    });
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: false, error: "oops" },
      "Update",
    );

    const pm = client.chat.postMessage;
    const args = pm.mock.calls[0]?.[0] ?? {};
    assert.equal("unfurl_links" in args, false);
    assert.equal("unfurl_media" in args, false);
  });

  it("sets unfurl_links and unfurl_media to false on the fallback post when suppressUnfurls is true", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("broken");
    });
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    await finalizeStreamedWorkflow(
      streamer,
      client,
      "C_CHAN",
      "1234.5678",
      { success: false, error: "oops" },
      "Update",
      { suppressUnfurls: true },
    );

    const pm = client.chat.postMessage;
    const args = pm.mock.calls[0]?.[0] ?? {};
    assert.equal(args.unfurl_links, false);
    assert.equal(args.unfurl_media, false);
  });
});

// ---------------------------------------------------------------------------
// Stream Keepalive
// ---------------------------------------------------------------------------

describe("SlackStreamer keepalive", () => {
  it("starts a keepalive timer once the card opens", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    const appendCountAfterStart = mockStreamerObj.append.mock.calls.length;

    // Advance past the keepalive interval (15s)
    vi.advanceTimersByTime(15_000);

    // Keepalive should have fired one additional append
    assert.equal(mockStreamerObj.append.mock.calls.length, appendCountAfterStart + 1);

    // The keepalive append should be a thinking task update
    const lastCall = mockStreamerObj.append.mock.calls.at(-1);
    const chunks = taskUpdates(lastCall![0].chunks);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].status, "in_progress");

    await streamer.stop();
  });

  it("sends keepalive at each interval tick", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    const appendCountAfterStart = mockStreamerObj.append.mock.calls.length;

    // Advance 3 intervals
    vi.advanceTimersByTime(45_000);

    assert.equal(mockStreamerObj.append.mock.calls.length, appendCountAfterStart + 3);

    await streamer.stop();
  });

  it("clears keepalive on stop()", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    await streamer.stop();

    const appendCountAfterStop = mockStreamerObj.append.mock.calls.length;

    // Advance past several intervals — no more appends should happen
    vi.advanceTimersByTime(60_000);

    assert.equal(mockStreamerObj.append.mock.calls.length, appendCountAfterStop);
  });

  it("clears keepalive when stream fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);

    // Make append fail on next call (simulating stream expiry)
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("stream expired");
    });

    // Trigger a handleEvent to cause the failure
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-fail",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    // Let the async append rejection settle
    await setImmediate();
    assert.equal(streamer.hasFailed, true);

    const appendCountAfterFail = mockStreamerObj.append.mock.calls.length;

    // Advance past several intervals — keepalive should not fire
    vi.advanceTimersByTime(60_000);

    assert.equal(mockStreamerObj.append.mock.calls.length, appendCountAfterFail);
  });

  it("does not start keepalive when start() fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout"] });

    const client = makeClient({ throwOnChatStream: true });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    assert.equal(streamer.hasFailed, true);

    // Advance past several intervals — no keepalive should fire
    // (can't easily count appends since chatStream threw, but no errors should occur)
    vi.advanceTimersByTime(60_000);
  });

  it("does not decorate tasks that finish before the 30s threshold", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-fast",
      toolName: "Read",
      toolArgs: { file_path: "foo.ts" },
    });

    mockStreamerObj.append.mockClear();

    // Tick at 15s — task is under threshold, so no decoration emitted
    vi.advanceTimersByTime(15_000);

    // Complete the task before 30s
    streamer.handleEvent({ type: "tool_end", taskId: "task-fast" });

    // No keepalive decoration should have appended for this task
    const chunks = getAppendedChunks(mockStreamerObj);
    const decorated = chunks.filter((c) => c.title?.includes("⏱"));
    assert.equal(decorated.length, 0);

    await streamer.stop();
  });

  it("decorates a long-running standalone task with timer and appending dots", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-slow",
      toolName: "Read",
      toolArgs: { file_path: "foo.ts" },
    });

    mockStreamerObj.append.mockClear();

    // Tick 1: 15s — under threshold, no decoration
    vi.advanceTimersByTime(15_000);
    let chunks = getAppendedChunks(mockStreamerObj);
    assert.equal(chunks.filter((c) => c.title?.includes("⏱")).length, 0);

    // Tick 2: 30s — at threshold, first decoration
    vi.advanceTimersByTime(15_000);
    chunks = getAppendedChunks(mockStreamerObj);
    const firstDecoration = chunks.filter((c) => c.title?.includes("⏱"));
    assert.equal(firstDecoration.length, 1);
    assert.equal(firstDecoration[0].id, "task-slow");
    assert.match(firstDecoration[0].title!, /⏱ 30s$/);
    assert.equal(firstDecoration[0].details, "\n .");

    // Tick 3: 45s — second decoration, appends single dot
    vi.advanceTimersByTime(15_000);
    chunks = getAppendedChunks(mockStreamerObj);
    const allDecorations = chunks.filter((c) => c.title?.includes("⏱"));
    assert.equal(allDecorations.length, 2);
    assert.match(allDecorations[1].title!, /⏱ 45s$/);
    assert.equal(allDecorations[1].details, " .");

    await streamer.stop();
  });

  it("decorates parallel tasks independently based on each startedAt", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);

    // Task A starts at t=0
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-A",
      toolName: "Read",
      toolArgs: { file_path: "a.ts" },
    });

    // Task B starts later so it's under threshold when A crosses it
    vi.advanceTimersByTime(20_000);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-B",
      toolName: "Grep",
      toolArgs: { pattern: "foo" },
    });

    mockStreamerObj.append.mockClear();

    // Tick: now at 30s. A has been running 30s (past threshold); B has been running 10s (under).
    vi.advanceTimersByTime(10_000);

    const chunks = getAppendedChunks(mockStreamerObj);
    const decorated = chunks.filter((c) => c.title?.includes("⏱"));
    assert.equal(decorated.length, 1);
    assert.equal(decorated[0].id, "task-A");

    await streamer.stop();
  });

  it("decorates a grouped task with the current group title including count suffix", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);

    // Start a grouped tool (Read group)
    streamer.handleEvent({
      type: "tool_start",
      taskId: "group-1",
      toolName: "Read",
      toolArgs: { file_path: "a.ts" },
    });
    // Second item joins the group
    streamer.handleEvent({
      type: "tool_start",
      taskId: "group-2",
      toolName: "Read",
      toolArgs: { file_path: "b.ts" },
    });

    mockStreamerObj.append.mockClear();

    // Advance through two ticks — first is under threshold, second decorates
    vi.advanceTimersByTime(15_000);
    vi.advanceTimersByTime(15_000);

    let chunks = getAppendedChunks(mockStreamerObj);
    let decorated = chunks.filter((c) => c.title?.includes("⏱"));
    assert.equal(decorated.length, 1);
    // Group title "Searching codebase" with count (2)
    assert.match(decorated[0].title!, /\(2\) ⏱/);

    // Add a third item and tick again — count should update to (3)
    streamer.handleEvent({
      type: "tool_start",
      taskId: "group-3",
      toolName: "Read",
      toolArgs: { file_path: "c.ts" },
    });
    mockStreamerObj.append.mockClear();

    vi.advanceTimersByTime(15_000);
    chunks = getAppendedChunks(mockStreamerObj);
    decorated = chunks.filter((c) => c.title?.includes("⏱"));
    assert.equal(decorated.length, 1);
    assert.match(decorated[0].title!, /\(3\) ⏱/);

    await streamer.stop();
  });

  it("does not reset startedAt when a tool joins an existing group", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);

    streamer.handleEvent({
      type: "tool_start",
      taskId: "group-1",
      toolName: "Read",
      toolArgs: { file_path: "a.ts" },
    });

    // Advance 25s, then add a second item to the group
    vi.advanceTimersByTime(25_000);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "group-2",
      toolName: "Read",
      toolArgs: { file_path: "b.ts" },
    });

    mockStreamerObj.append.mockClear();

    // Advance 5 more seconds to reach 30s total — should still decorate
    vi.advanceTimersByTime(5_000);

    const chunks = getAppendedChunks(mockStreamerObj);
    const decorated = chunks.filter((c) => c.title?.includes("⏱"));
    assert.equal(decorated.length, 1, "group should decorate at 30s total, not restart timer");
    assert.match(decorated[0].title!, /⏱ 30s$/);

    await streamer.stop();
  });

  it("still pings the thinking task when no tasks are active", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    mockStreamerObj.append.mockClear();

    // Tick with no active tasks
    vi.advanceTimersByTime(15_000);

    const chunks = getAppendedChunks(mockStreamerObj);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].status, "in_progress");

    await streamer.stop();
  });
});

describe("fmtElapsed", () => {
  it("formats sub-minute durations as seconds", () => {
    assert.equal(fmtElapsed(0), "0s");
    assert.equal(fmtElapsed(1_000), "1s");
    assert.equal(fmtElapsed(45_000), "45s");
    assert.equal(fmtElapsed(59_999), "59s");
  });

  it("formats sub-10-minute durations with minutes and seconds", () => {
    assert.equal(fmtElapsed(60_000), "1m 0s");
    assert.equal(fmtElapsed(65_000), "1m 5s");
    assert.equal(fmtElapsed(125_000), "2m 5s");
    assert.equal(fmtElapsed(599_000), "9m 59s");
  });

  it("drops seconds once minutes >= 10", () => {
    assert.equal(fmtElapsed(600_000), "10m");
    assert.equal(fmtElapsed(900_000), "15m");
    assert.equal(fmtElapsed(930_000), "15m"); // 15m 30s → "15m"
    assert.equal(fmtElapsed(3_600_000), "60m");
  });

  it("clamps negative input to 0s", () => {
    assert.equal(fmtElapsed(-1_000), "0s");
  });
});

// ---------------------------------------------------------------------------
// Error Classification
// ---------------------------------------------------------------------------

describe("SlackStreamer error classification", () => {
  it("logs message_not_in_streaming_state as warning, not error", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    mockLogger.reset();

    // Make append throw the specific Slack error
    const slackError = Object.assign(new Error("message_not_in_streaming_state"), {
      code: "slack_webapi_platform_error",
      data: { ok: false, error: "message_not_in_streaming_state" },
    });
    mockStreamerObj.append.mockImplementation(async () => {
      throw slackError;
    });

    // Trigger an event that will try to append
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    // Let async settle
    await setImmediate();

    assert.equal(streamer.hasFailed, true);

    // Should have logged as warn, not error
    const expiredWarn = mockLogger.warnCalls.find(
      (c) => typeof c[0] === "string" && c[0].includes("message_not_in_streaming_state"),
    );
    assert.ok(expiredWarn, "Expected a warn log about message_not_in_streaming_state");

    // Warn log should carry diagnostic fields as the second argument
    const diag = expiredWarn[1];
    assert.ok(diag && typeof diag === "object", "Expected diagnostic object on warn call");
    assert.ok("msSinceLastTick" in diag && typeof diag.msSinceLastTick === "number");
    assert.ok("msSinceLastEvent" in diag && typeof diag.msSinceLastEvent === "number");
    assert.ok("activeTaskCount" in diag && typeof diag.activeTaskCount === "number");

    // error logger should NOT have been called for 'Failed to append' for this specific error
    const failedAppendError = mockLogger.errorCalls.find(
      (c) => typeof c[0] === "string" && c[0].includes("Failed to append"),
    );
    assert.equal(
      failedAppendError,
      undefined,
      "Should not log 'Failed to append' at error level for stream expiry",
    );
  });

  it("logs message_not_found as warning, not error", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    mockLogger.reset();

    const slackError = Object.assign(new Error("message_not_found"), {
      code: "slack_webapi_platform_error",
      data: { ok: false, error: "message_not_found" },
    });
    mockStreamerObj.append.mockImplementation(async () => {
      throw slackError;
    });

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    await setImmediate();

    assert.equal(streamer.hasFailed, true);

    const notFoundWarn = mockLogger.warnCalls.find(
      (c) => typeof c[0] === "string" && c[0].includes("message_not_found"),
    );
    assert.ok(notFoundWarn, "Expected a warn log about message_not_found");

    const failedAppendError = mockLogger.errorCalls.find(
      (c) => typeof c[0] === "string" && c[0].includes("Failed to append"),
    );
    assert.equal(
      failedAppendError,
      undefined,
      "Should not log 'Failed to append' at error level when the placeholder message is gone",
    );
  });

  it("still logs other append errors at error level", async () => {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    mockLogger.reset();

    // Make append throw a generic error (not stream expiry)
    mockStreamerObj.append.mockImplementation(async () => {
      throw new Error("some other error");
    });

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    await setImmediate();

    assert.equal(streamer.hasFailed, true);

    const failedAppendError = mockLogger.errorCalls.find(
      (c) => typeof c[0] === "string" && c[0].includes("Failed to append"),
    );
    assert.ok(failedAppendError, "Generic errors should still be logged at error level");
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer.handleEvent — grouped detail cap
// ---------------------------------------------------------------------------

import { writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { resetToolMappingCache } from "./toolMappingLoader.js";

const USER_TOOL_MAPPING_DIR_FOR_CAP_TESTS = resolvePath(
  process.cwd(),
  "data/configuration/tool_mapping",
);

/** Count chunks for `slackId` that set a non-empty `details` field. */
function countDetailChunks(chunks: TaskUpdateChunk[], slackId: string): number {
  return chunks.filter(
    (c) => c.id === slackId && typeof c.details === "string" && c.details.length > 0,
  ).length;
}

describe("SlackStreamer.handleEvent — grouped detail cap", () => {
  let mockStreamerObj: MockChatStreamer;
  let streamer: InstanceType<typeof SlackStreamer>;

  beforeEach(async () => {
    mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    mockStreamerObj.append.mockClear();
  });

  it("renders one detail line per call up to the default cap of 5", () => {
    for (let i = 1; i <= 5; i++) {
      streamer.handleEvent({
        type: "tool_start",
        taskId: `task-${i}`,
        toolName: "Read",
        toolArgs: { file_path: `/file${i}.ts` },
      });
    }

    const chunks = getAppendedChunks(mockStreamerObj);
    // Call 1 defers its detail line (single-item groups suppress redundant detail).
    // Call 2 flushes both call-1 and call-2 details in one chunk; calls 3-5 add one each.
    // Visible lines: 5. Detail-bearing chunks: 4.
    assert.equal(
      countDetailChunks(chunks, "task-1"),
      4,
      "first call defers detail; calls 2-5 each emit a chunk (call 2 carries 2 lines)",
    );
    const firstDetailChunk = chunks.find(
      (c) => c.id === "task-1" && typeof c.details === "string" && c.details.length > 0,
    );
    assert.ok(firstDetailChunk);
    assert.equal(
      (firstDetailChunk!.details!.match(/\n/g) ?? []).length,
      1,
      "flush chunk should contain pending + this-item details separated by one newline",
    );

    // Header reflects 5 calls
    const lastTaskChunk = [...chunks].reverse().find((c) => c.id === "task-1");
    assert.ok(lastTaskChunk);
    assert.ok(
      lastTaskChunk!.title!.includes("(5)"),
      `expected "(5)" in title, got "${lastTaskChunk!.title}"`,
    );
  });

  it("does not emit a detail line for a single-item group", () => {
    streamer.handleEvent({
      type: "tool_start",
      taskId: "solo",
      toolName: "Read",
      toolArgs: { file_path: "/only.ts" },
    });
    streamer.handleEvent({ type: "tool_end", taskId: "solo" });

    const chunks = getAppendedChunks(mockStreamerObj);
    assert.equal(
      countDetailChunks(chunks, "solo"),
      0,
      "single-item group must not emit a detail line beneath its title",
    );
  });

  it("emits one '…' overflow marker at cap+1, then stays silent while header keeps climbing", () => {
    // 10 calls into a default-cap-of-5 group. The overflow marker must fire at call #6
    // and NEVER fire again for calls #7-10 — exactly one marker total.
    for (let i = 1; i <= 10; i++) {
      streamer.handleEvent({
        type: "tool_start",
        taskId: `task-${i}`,
        toolName: "Read",
        toolArgs: { file_path: `/file${i}.ts` },
      });
    }

    const chunks = getAppendedChunks(mockStreamerObj);
    const detailChunks = chunks.filter(
      (c) => c.id === "task-1" && typeof c.details === "string" && c.details.length > 0,
    );

    // Call 1 defers, calls 2-5 emit one chunk each (call 2 carries 2 lines), call 6 emits
    // the overflow marker, calls 7-10 stay silent. 5 detail-bearing chunks total.
    assert.equal(
      detailChunks.length,
      5,
      "first call deferred + 4 fold-in chunks + 1 overflow marker (silent for calls 7–10)",
    );

    // Exactly one "…" line — not one per overflow call.
    const markerChunks = detailChunks.filter((c) => c.details!.includes("…"));
    assert.equal(
      markerChunks.length,
      1,
      `overflow marker must fire exactly once, got ${markerChunks.length}`,
    );

    // The marker is the 6th (and last) detail-bearing chunk.
    assert.ok(detailChunks[detailChunks.length - 1].details!.includes("…"));

    // Header reflects all 10 calls.
    const lastTaskChunk = [...chunks].reverse().find((c) => c.id === "task-1");
    assert.ok(lastTaskChunk);
    assert.ok(
      lastTaskChunk!.title!.includes("(10)"),
      `header count should keep climbing past cap; got "${lastTaskChunk!.title}"`,
    );
  });
});

describe("SlackStreamer.handleEvent — grouped detail cap with custom mapping", () => {
  const overrideFile = resolvePath(USER_TOOL_MAPPING_DIR_FOR_CAP_TESTS, "testcap.json");

  beforeEach(() => {
    mkdirSync(USER_TOOL_MAPPING_DIR_FOR_CAP_TESTS, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(overrideFile)) rmSync(overrideFile);
    resetToolMappingCache();
  });

  it("renders header-only when maxDetails is 0", async () => {
    writeFileSync(
      overrideFile,
      JSON.stringify({
        tools: {
          do_thing: { label: "Doing thing {id}", group: "noisy", itemDetail: "{id}" },
        },
        groups: {
          noisy: { title: "Doing noisy work", maxDetails: 0 },
        },
      }),
    );
    resetToolMappingCache();

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    mockStreamerObj.append.mockClear();

    for (let i = 1; i <= 3; i++) {
      streamer.handleEvent({
        type: "tool_start",
        taskId: `task-${i}`,
        toolName: "mcp__testcap__do_thing",
        toolArgs: { id: `item-${i}` },
      });
    }

    const chunks = getAppendedChunks(mockStreamerObj);
    assert.equal(
      countDetailChunks(chunks, "task-1"),
      0,
      "maxDetails: 0 must produce zero detail lines",
    );

    const lastTaskChunk = [...chunks].reverse().find((c) => c.id === "task-1");
    assert.ok(lastTaskChunk);
    assert.ok(
      lastTaskChunk!.title!.includes("(3)"),
      "header count must still climb when detail lines are suppressed",
    );
  });

  it("two groups in the same stream cap independently", async () => {
    writeFileSync(
      overrideFile,
      JSON.stringify({
        tools: {
          tight: { label: "Tight {id}", group: "small", itemDetail: "{id}" },
          loose: { label: "Loose {id}", group: "big", itemDetail: "{id}" },
        },
        groups: {
          small: { title: "Tight group", maxDetails: 3 },
          big: { title: "Loose group", maxDetails: 10 },
        },
      }),
    );
    resetToolMappingCache();

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);
    mockStreamerObj.append.mockClear();

    // 5 "tight" calls (cap 3) — should produce only 3 detail lines under one task
    for (let i = 1; i <= 5; i++) {
      streamer.handleEvent({
        type: "tool_start",
        taskId: `tight-${i}`,
        toolName: "mcp__testcap__tight",
        toolArgs: { id: `s-${i}` },
      });
    }
    // Switching to "loose" opens a new group task
    for (let i = 1; i <= 5; i++) {
      streamer.handleEvent({
        type: "tool_start",
        taskId: `loose-${i}`,
        toolName: "mcp__testcap__loose",
        toolArgs: { id: `b-${i}` },
      });
    }

    const chunks = getAppendedChunks(mockStreamerObj);
    // Tight: first deferred, calls 2-3 emit (2 chunks), call 4 overflow marker → 3 chunks.
    // Loose: first deferred, calls 2-5 each emit (4 chunks). Visible lines stay 4 and 5
    // respectively because the count=2 chunk carries both pending and call-2 detail lines.
    assert.equal(
      countDetailChunks(chunks, "tight-1"),
      3,
      "tight group: deferred first + 2 fold-in chunks + 1 overflow marker",
    );
    assert.equal(
      countDetailChunks(chunks, "loose-1"),
      4,
      "loose group: deferred first + 4 fold-in chunks (cap 10)",
    );

    const tightHeader = [...chunks].reverse().find((c) => c.id === "tight-1");
    const looseHeader = [...chunks].reverse().find((c) => c.id === "loose-1");
    assert.ok(tightHeader);
    assert.ok(looseHeader);
    assert.ok(tightHeader!.title!.includes("(5)"));
    assert.ok(looseHeader!.title!.includes("(5)"));
  });

  it("re-emission of grouped details respects the cap when count exceeds it", async () => {
    writeFileSync(
      overrideFile,
      JSON.stringify({
        tools: {
          do_thing: { label: "Doing {id}", group: "capped", itemDetail: "{id}" },
        },
        groups: {
          capped: { title: "Capped group", maxDetails: 2 },
        },
      }),
    );
    resetToolMappingCache();

    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    // Three calls with real args — first 2 should emit detail lines, 3rd should be suppressed.
    for (let i = 1; i <= 3; i++) {
      streamer.handleEvent({
        type: "tool_start",
        taskId: `task-${i}`,
        toolName: "mcp__testcap__do_thing",
        toolArgs: { id: `item-${i}` },
      });
    }
    // 4th: tool_progress (empty args) then re-emit with real args — should NOT add a detail line
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-4",
      toolName: "mcp__testcap__do_thing",
      toolArgs: {},
    });
    mockStreamerObj.append.mockClear();
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-4",
      toolName: "mcp__testcap__do_thing",
      toolArgs: { id: "item-4" },
    });

    const reemissionChunks = getAppendedChunks(mockStreamerObj);
    const reemittedDetail = reemissionChunks.find(
      (c) => c.id === "task-1" && typeof c.details === "string" && c.details.length > 0,
    );
    assert.equal(reemittedDetail, undefined, "re-emission past cap must not append a detail line");
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer rollover (recoverable append failure → continue in a new block)
// ---------------------------------------------------------------------------

/** Build a client whose `chatStream()` returns the next streamer from an ordered list,
 *  one per call. Throws if the streamers are exhausted (catches over-rollover bugs).
 *  Built atop `makeClient` to inherit `auth.test` + `chat.*` mocks. */
function makeClientWithStreamers(
  streamers: MockChatStreamer[],
  teamId = "T_TEAM",
): MockSlackClient {
  const base = makeClient({ chatStreamer: streamers[0], teamId });
  let i = 0;
  return Object.assign(base, {
    chatStream: () => {
      if (i >= streamers.length) {
        throw new Error(`chatStream called ${i + 1} times but only ${streamers.length} configured`);
      }
      return streamers[i++];
    },
  });
}

/** Make a mock streamer whose append succeeds N times then throws `errorCode` once,
 *  then succeeds for all subsequent calls. Captures TS on every successful append. */
function makeStreamerFailingAfter(
  succeedFirst: number,
  errorCode: string,
  ts = "1111.0000",
): MockChatStreamer {
  const streamer = makeMockChatStreamer();
  let callCount = 0;
  streamer.append = vi.fn(async () => {
    callCount++;
    if (callCount === succeedFirst + 1) throw makeSlackError(errorCode);
    return { ok: true, ts };
  });
  return streamer;
}

/** Read the task-update chunks of one append call on a mock streamer. */
function chunksOfCall(streamer: MockChatStreamer, callIndex: number): TaskUpdateChunk[] {
  const call = streamer.append.mock.calls[callIndex];
  if (!call) return [];
  return taskUpdates(call[0].chunks);
}

describe("SlackStreamer rollover", () => {
  beforeEach(() => mockLogger.reset());

  it("rolls over on message_not_in_streaming_state and replays the failing chunks", async () => {
    // Block 1: initial start append succeeds (ts 1.1), then next append throws.
    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    // Block 2: continuation append succeeds (ts 2.2), retry of failing chunks succeeds.
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    assert.equal(await startOpen(streamer), true);
    // Drive a tool_start, which will trigger the second append on block1 → fail → rollover
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    // The append happens inline (no await) inside handleEvent, but its body is async.
    // Yield to let the rejection + rollover + retry resolve.
    await setImmediate();

    assert.equal(streamer.hasFailed, false, "rollover should keep the streamer alive");
    assert.deepEqual(streamer.getAllMessageTss(), ["1.1", "2.2"]);
    assert.equal(streamer.getMessageTs(), "2.2", "getMessageTs returns the latest block");

    // Block 2's first append must be the continuation thinking task.
    const block2FirstChunks = chunksOfCall(block2, 0);
    assert.equal(block2FirstChunks[0].id, "__thinking__");
    assert.equal(block2FirstChunks[0].title, "Continuing previous stream…");
    assert.equal(block2FirstChunks[0].status, "in_progress");

    // Block 2 must have received the replayed failing chunks (the tool_start payload).
    const block2AllChunks = getAppendedChunks(block2);
    assert.ok(
      block2AllChunks.some((c) => c.id === "task-1"),
      "failing chunks should be replayed on the new stream",
    );
  });

  it("rolls over on message_not_found just like message_not_in_streaming_state", async () => {
    const block1 = makeStreamerFailingAfter(1, "message_not_found", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    assert.equal(streamer.hasFailed, false);
    assert.deepEqual(streamer.getAllMessageTss(), ["1.1", "2.2"]);
  });

  it("stopped_by_user does not roll over and logs as warn (not error)", async () => {
    const block1 = makeStreamerFailingAfter(1, "stopped_by_user", "1.1");
    // Only one streamer configured — if rollover is attempted, makeClientWithStreamers throws.
    const client = makeClientWithStreamers([block1]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    assert.equal(streamer.hasFailed, true);
    assert.deepEqual(streamer.getAllMessageTss(), ["1.1"]);
    assert.equal(mockLogger.errorCalls.length, 0, "stopped_by_user should not produce error logs");
    assert.ok(
      mockLogger.warnCalls.some((args) =>
        args.some((a) => typeof a === "string" && a.includes("stopped by user")),
      ),
      "warn log should mention stopped by user",
    );
  });

  it("tool_end for a Block-1 taskId after rollover is a no-op", async () => {
    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    // Trigger rollover via a tool_start whose taskId is registered, then cleared by rollover.
    // The replayed chunks re-register it on Block 2, so the truly stale taskId is a separate one.
    streamer.handleEvent({
      type: "tool_start",
      taskId: "block1-task",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    const appendsBeforeStaleEnd = block2.append.mock.calls.length;

    // A tool_end for a taskId that NEVER existed on block 2 (a stale id from before rollover).
    streamer.handleEvent({ type: "tool_end", taskId: "never-seen-on-block-2" });
    await setImmediate();

    assert.equal(
      block2.append.mock.calls.length,
      appendsBeforeStaleEnd,
      "stale tool_end must not produce any Block-2 append",
    );
  });

  it("tool_start in the new block creates a fresh task card", async () => {
    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-original",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    const appendsAfterRollover = block2.append.mock.calls.length;

    // A brand-new tool_start in Block 2 should produce a fresh task card.
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-fresh",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    const newChunks = chunksOfCall(block2, appendsAfterRollover);
    assert.ok(
      newChunks.some((c) => c.id === "task-fresh"),
      "fresh tool_start must land as a Block-2 task card",
    );
  });

  it("rollover open failure enters failed state without infinite recursion", async () => {
    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    // Only one streamer configured. When rollover tries to open block 2, the client throws.
    const client = makeClientWithStreamers([block1]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    assert.equal(streamer.hasFailed, true, "rollover open failed → final failed state");
    assert.deepEqual(streamer.getAllMessageTss(), ["1.1"]);
  });

  it("getAllMessageTss returns single-element array equal to [getMessageTs()] with zero rollovers", async () => {
    const mockStreamer = makeMockChatStreamer();
    mockStreamer.append = vi.fn(async () => ({ ok: true, ts: "1.1" }));
    const client = makeClient({ chatStreamer: mockStreamer });
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });
    await startOpen(streamer);

    assert.deepEqual(streamer.getAllMessageTss(), ["1.1"]);
    assert.equal(streamer.getAllMessageTss().at(-1), streamer.getMessageTs());
  });

  it("keepalive after rollover targets Block 2 (no Block-1 activeTasks leak)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    const block2AppendsBeforeTick = block2.append.mock.calls.length;

    // Advance past the visible-progress threshold (30s) so the re-emitted in-flight task
    // qualifies for decoration. With the carryover behavior, task-1's `startedAt` was reset
    // to rollover time on the new block, so the keepalive treats it as a fresh task and
    // needs the full 30s grace period before decorating.
    vi.advanceTimersByTime(45_000);

    // Block 1 received: start's initial append, then the failing append, then the
    // best-effort "mark prior in-flight complete" append (which throws but is caught).
    // No further activity after rollover.
    assert.equal(block1.append.mock.calls.length, 3);
    // Block 2 received the keepalive append targeting the re-emitted task.
    assert.ok(block2.append.mock.calls.length > block2AppendsBeforeTick);

    await streamer.stop();
  });
});

// ---------------------------------------------------------------------------
// THINKING_TASK_ID replay filter — replayed chunks must not clobber continuation cue
// ---------------------------------------------------------------------------

describe("SlackStreamer THINKING_TASK_ID replay filter", () => {
  beforeEach(() => mockLogger.reset());

  it("failing opening Acknowledged append → block 2 shows continuation, not Acknowledged", async () => {
    const block1 = makeStreamerFailingAfter(0, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    await setImmediate();

    const block2Chunks = getAppendedChunks(block2);
    const thinkingChunks = block2Chunks.filter((c) => c.id === "__thinking__");
    assert.ok(thinkingChunks.length >= 1, "block 2 should have a THINKING_TASK_ID chunk");
    // The first (and only) THINKING_TASK_ID write on block 2 is the continuation cue.
    // Without the filter, the replay would clobber it back to "Acknowledged".
    assert.equal(thinkingChunks[0].title, "Continuing previous stream…");
    assert.ok(
      !thinkingChunks.some((c) => c.title === "Acknowledged, working on it…"),
      "block 2 must not have an 'Acknowledged' write — the replay would clobber the continuation",
    );

    await streamer.stop();
  });

  it("keepalive idle ping fails → rollover → block 2 shows continuation, not Acknowledged", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout", "clearTimeout", "Date"] });

    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    vi.advanceTimersByTime(15_000);
    await setImmediate();

    const block2Chunks = getAppendedChunks(block2);
    const thinkingChunks = block2Chunks.filter((c) => c.id === "__thinking__");
    assert.ok(thinkingChunks.length >= 1);
    assert.equal(thinkingChunks[0].title, "Continuing previous stream…");
    assert.ok(
      !thinkingChunks.some((c) => c.title === "Acknowledged, working on it…"),
      "block 2's continuation cue must survive — the filter prevents the failing idle-ping replay",
    );

    await streamer.stop();
    vi.useRealTimers();
  });

  it("filtered replay with no remaining chunks → skips retry entirely", async () => {
    const block1 = makeStreamerFailingAfter(0, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    await setImmediate();

    // The opening's only failing chunk WAS the THINKING_TASK_ID Acknowledged chunk; after the
    // filter drops it, no retry should happen. Block 2 receives ONLY the continuation cue.
    assert.equal(block2.append.mock.calls.length, 1);
  });
});

// ---------------------------------------------------------------------------
// In-flight task snapshot, mark-complete, and re-emit on rollover
// ---------------------------------------------------------------------------

describe("SlackStreamer in-flight task carryover", () => {
  beforeEach(() => mockLogger.reset());

  it("rollover with in-flight tool → prior block sees complete, new block sees in_progress", async () => {
    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    const block1Chunks = getAppendedChunks(block1);
    const completeChunk = block1Chunks.find((c) => c.id === "task-1" && c.status === "complete");
    assert.ok(completeChunk, "prior block should have a complete chunk for the in-flight task");

    const block2Chunks = getAppendedChunks(block2);
    const inProgressChunk = block2Chunks.find(
      (c) => c.id === "task-1" && c.status === "in_progress",
    );
    assert.ok(inProgressChunk, "new block should have an in_progress chunk for the same task id");
    assert.ok(inProgressChunk!.title?.startsWith("Listing repositories"));
  });

  it("rollover then tool_end → tool_end completes the re-emitted task on the new block", async () => {
    const block1 = makeStreamerFailingAfter(1, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();

    streamer.handleEvent({ type: "tool_end", taskId: "task-1" });
    await setImmediate();

    const block2Chunks = getAppendedChunks(block2);
    const completeOnNewBlock = block2Chunks.find(
      (c) => c.id === "task-1" && c.status === "complete",
    );
    assert.ok(
      completeOnNewBlock,
      "tool_end must land on the NEW block (not silently dropped as a stale lookup)",
    );
  });

  it("grouped tools across rollover → re-emerge as standalone cards (no group fold)", async () => {
    const block1 = makeStreamerFailingAfter(3, "message_not_in_streaming_state", "1.1");
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    // Three Read calls fold into the "Reading files" group on block 1.
    streamer.handleEvent({
      type: "tool_start",
      taskId: "r-1",
      toolName: "Read",
      toolArgs: { file_path: "/a" },
    });
    streamer.handleEvent({
      type: "tool_start",
      taskId: "r-2",
      toolName: "Read",
      toolArgs: { file_path: "/b" },
    });
    streamer.handleEvent({
      type: "tool_start",
      taskId: "r-3",
      toolName: "Read",
      toolArgs: { file_path: "/c" },
    });
    await setImmediate();

    // Trigger rollover via a 4th tool whose append fails.
    streamer.handleEvent({
      type: "tool_start",
      taskId: "r-4",
      toolName: "Read",
      toolArgs: { file_path: "/d" },
    });
    await setImmediate();

    const block2Chunks = getAppendedChunks(block2);
    // Re-emitted tasks should appear as individual standalone cards (one per snapshotted tool),
    // NOT as a group with a `(N)` counter.
    const reEmittedCards = block2Chunks.filter(
      (c) => c.status === "in_progress" && c.id !== "__thinking__" && c.id !== "r-4",
    );
    const groupHeader = block2Chunks.find(
      (c) => typeof c.title === "string" && /^Reading files \(\d+\)/.test(c.title),
    );
    assert.ok(!groupHeader, "no '(N)' group title should appear on the new block");
    assert.ok(reEmittedCards.length >= 3, "all snapshotted tools should re-emerge");
  });
});

// ---------------------------------------------------------------------------
// Unbounded reactive rollover + stream-generation guard
// ---------------------------------------------------------------------------

describe("SlackStreamer unbounded reactive rollover", () => {
  beforeEach(() => mockLogger.reset());

  it("rolls over more than the old cap of 2 — N expiries → N+1 blocks, never fails", async () => {
    // Four sequential expiries. Each intermediate block must survive 3 appends (continuation +
    // re-emit + retry replay) before the next handleEvent's append trips its expiry.
    const code = "message_not_in_streaming_state";
    const block1 = makeStreamerFailingAfter(1, code, "1.1");
    const block2 = makeStreamerFailingAfter(3, code, "2.2");
    const block3 = makeStreamerFailingAfter(3, code, "3.3");
    const block4 = makeStreamerFailingAfter(3, code, "4.4");
    const block5 = makeMockChatStreamer();
    block5.append = vi.fn(async () => ({ ok: true, ts: "5.5" }));

    const client = makeClientWithStreamers([block1, block2, block3, block4, block5]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    for (const taskId of ["task-1", "task-2", "task-3", "task-4"]) {
      streamer.handleEvent({
        type: "tool_start",
        taskId,
        toolName: "mcp__clack__list_repositories",
        toolArgs: {},
      });
      await setImmediate();
    }

    // Four rollovers, well past the old MAX_REACTIVE_ROLLOVERS=2, with no failed state.
    assert.equal(streamer.hasFailed, false, "unbounded rollover must not give up on a 4th expiry");
    assert.deepEqual(streamer.getAllMessageTss(), ["1.1", "2.2", "3.3", "4.4", "5.5"]);
  });

  it("generation guard: concurrent appends from one dead stream produce exactly one rollover", async () => {
    // block1 succeeds the initial thinking append, then fails the next TWO appends (the two
    // concurrent tool_start appends dispatched before any await). Only ONE rollover may open.
    const block1 = makeMockChatStreamer();
    let c = 0;
    block1.append = vi.fn(async () => {
      c++;
      if (c === 2 || c === 3) throw makeSlackError("message_not_in_streaming_state");
      return { ok: true, ts: "1.1" };
    });
    const block2 = makeMockChatStreamer();
    block2.append = vi.fn(async () => ({ ok: true, ts: "2.2" }));

    // Exactly two streamers configured: a SECOND rollover would request a 3rd chatStream and
    // makeClientWithStreamers would throw, failing this test. That is the guard's assertion.
    const client = makeClientWithStreamers([block1, block2]);
    const streamer = new SlackStreamer({
      client,
      channel: "C",
      threadTs: "T",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      taskCard: OPEN_ON_FIRST_TOOL,
    });

    await startOpen(streamer);
    // Fire two events with NO await between them, so both appends are in flight on block1.
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-a",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-b",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    await setImmediate();
    await setImmediate();
    await setImmediate();

    assert.equal(
      streamer.hasFailed,
      false,
      "the burst must not push the streamer into failed state",
    );
    // One rollover only → exactly two blocks. The replays from both appends land on block 2.
    assert.deepEqual(streamer.getAllMessageTss(), ["1.1", "2.2"]);
    assert.ok(
      block2.append.mock.calls.length > 0,
      "stale appends replay onto the new (live) stream",
    );
  });
});

// ---------------------------------------------------------------------------
// SlackStreamer commit — nothing posts until the card opens on a call count or the timer
// ---------------------------------------------------------------------------

describe("SlackStreamer commit", () => {
  function makeStreamer(
    taskCard?: { minToolCalls: number; openAfterSeconds: number },
    clientOpts?: { throwOnChatStream?: boolean },
  ): {
    streamer: InstanceType<typeof SlackStreamer>;
    mockStreamerObj: MockChatStreamer;
    client: MockSlackClient;
  } {
    const mockStreamerObj = makeMockChatStreamer();
    const client = makeClient({ chatStreamer: mockStreamerObj, ...clientOpts });
    const streamer = new SlackStreamer({
      client,
      channel: "C_CHAN",
      threadTs: "1234.5678",
      teamId: "T_TEAM",
      logger: mockLogger.logger,
      ...(taskCard && { taskCard }),
    });
    return { streamer, mockStreamerObj, client };
  }

  function toolStart(taskId: string, toolName: string, toolArgs = {}): StreamEvent {
    return { type: "tool_start", taskId, toolName, toolArgs };
  }

  /** The last chunk sent for `id` — its current state on the card. */
  function lastChunk(chunks: TaskUpdateChunk[], id: string): TaskUpdateChunk | undefined {
    return [...chunks].reverse().find((c) => c.id === id);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "Date"] });
  });

  /** No Slack call: no append, no stop, no chat.postMessage. */
  function assertNoSlackCall(mockStreamerObj: MockChatStreamer, client: MockSlackClient): void {
    assert.equal(mockStreamerObj.append.mock.calls.length, 0, "expected no append");
    assert.equal(mockStreamerObj.stop.mock.calls.length, 0, "expected no stop");
    const pm = client.chat.postMessage;
    assert.equal(pm.mock.calls.length, 0, "expected no postMessage");
  }

  it("start() opens the stream but posts nothing while uncommitted", async () => {
    const { streamer, mockStreamerObj, client } = makeStreamer();

    const result = await streamer.start();

    assert.equal(result, true);
    assert.equal(streamer.isUncommitted, true);
    assertNoSlackCall(mockStreamerObj, client);
    assert.equal(streamer.getMessageTs(), undefined);
    assert.deepEqual(streamer.getAllMessageTss(), []);
  });

  it("hidden, conditionalHidden-matched and empty-args conditionalHidden tool calls don't count", async () => {
    const { streamer, mockStreamerObj, client } = makeStreamer(OPEN_ON_FIRST_TOOL);
    await streamer.start();

    for (const toolName of [
      "mcp__clack__submit_response",
      "ToolSearch",
      "mcp__clack__switch_delivery_context",
    ]) {
      streamer.handleEvent(toolStart(`hidden-${toolName}`, toolName));
    }
    streamer.handleEvent(toolStart("read-hidden", "Read", { file_path: "/x/tool-results/y.txt" }));
    streamer.handleEvent(toolStart("read-empty", "Read"));

    assert.equal(streamer.isUncommitted, true);
    assertNoSlackCall(mockStreamerObj, client);
  });

  it("an empty-args Read (conditionalHidden) counts once its real args arrive", async () => {
    const { streamer, mockStreamerObj } = makeStreamer(OPEN_ON_FIRST_TOOL);
    await streamer.start();

    streamer.handleEvent(toolStart("read-1", "Read"));
    assert.equal(streamer.isUncommitted, true);
    assert.equal(mockStreamerObj.append.mock.calls.length, 0);

    streamer.handleEvent(toolStart("read-1", "Read", { file_path: "/app/src/index.ts" }));
    assert.equal(streamer.isUncommitted, false);
    assert.equal(mockStreamerObj.append.mock.calls.length, 1);

    await streamer.stop();
  });

  it("an empty-args call with no conditionalHidden rule counts, and its real-args re-emit counts once", async () => {
    const { streamer, mockStreamerObj } = makeStreamer({ minToolCalls: 2, openAfterSeconds: 600 });
    await streamer.start();

    streamer.handleEvent(toolStart("g-1", "Glob"));
    streamer.handleEvent(toolStart("g-1", "Glob", { pattern: "**/*.ts" }));
    assert.equal(streamer.isUncommitted, true, "one task re-emitted is still one call");
    assert.equal(mockStreamerObj.append.mock.calls.length, 0);

    streamer.handleEvent(toolStart("g-2", "Glob"));
    assert.equal(streamer.isUncommitted, false);

    await streamer.stop();
  });

  it("with minToolCalls 5, the 5th qualifying call commits and the 4th does not", async () => {
    const { streamer, mockStreamerObj } = makeStreamer({ minToolCalls: 5, openAfterSeconds: 600 });
    await streamer.start();

    for (let i = 1; i <= 4; i++) {
      streamer.handleEvent(toolStart(`task-${i}`, "mcp__clack__list_repositories"));
      streamer.handleEvent({ type: "tool_end", taskId: `task-${i}` });
    }
    assert.equal(streamer.isUncommitted, true);
    assert.equal(mockStreamerObj.append.mock.calls.length, 0, "nothing appended before the 5th");

    streamer.handleEvent(toolStart("task-5", "mcp__clack__list_repositories"));
    assert.equal(streamer.isUncommitted, false);
    assert.equal(mockStreamerObj.append.mock.calls.length, 1);

    await streamer.stop();
  });

  it("the opening is one append: thinking row, earlier calls complete, grouped Reads folded, hidden calls off, current call in_progress", async () => {
    const { streamer, mockStreamerObj } = makeStreamer({ minToolCalls: 5, openAfterSeconds: 600 });
    await streamer.start();

    streamer.handleEvent(toolStart("log-1", "mcp__clack__git_log"));
    streamer.handleEvent({ type: "tool_end", taskId: "log-1" });
    streamer.handleEvent(toolStart("hidden-1", "mcp__clack__submit_response"));
    for (const [taskId, file] of [
      ["read-1", "/a.ts"],
      ["read-2", "/b.ts"],
      ["read-3", "/c.ts"],
    ]) {
      streamer.handleEvent(toolStart(taskId, "Read", { file_path: file }));
      streamer.handleEvent({ type: "tool_end", taskId });
    }
    streamer.handleEvent(toolStart("current", "mcp__clack__list_repositories"));

    assert.equal(mockStreamerObj.append.mock.calls.length, 1, "exactly one opening append");
    const chunks = chunksOfCall(mockStreamerObj, 0);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].title, "Analyzing…");
    assert.equal(chunks[0].status, "in_progress");
    assert.equal(lastChunk(chunks, "log-1")?.status, "complete");
    const readRow = lastChunk(chunks, "read-1");
    assert.equal(readRow?.status, "complete");
    assert.ok(readRow?.title?.includes("(3)"), `expected "(3)" in "${readRow?.title}"`);
    assert.equal(lastChunk(chunks, "read-2"), undefined, "folded Reads share one row");
    assert.equal(lastChunk(chunks, "hidden-1"), undefined, "hidden calls stay off the card");
    assert.equal(lastChunk(chunks, "current")?.status, "in_progress");

    await streamer.stop();
  });

  it("a replayed task keeps its original start time", async () => {
    const { streamer, mockStreamerObj } = makeStreamer({ minToolCalls: 2, openAfterSeconds: 600 });
    await streamer.start();

    streamer.handleEvent(toolStart("early", "mcp__clack__list_repositories"));
    await vi.advanceTimersByTimeAsync(40_000);
    streamer.handleEvent(toolStart("late", "mcp__clack__git_log"));
    assert.equal(streamer.isUncommitted, false);

    await vi.advanceTimersByTimeAsync(15_000);

    const decorated = getAppendedChunks(mockStreamerObj).filter((c) => c.title?.includes("⏱"));
    const early = decorated.find((c) => c.id === "early");
    assert.ok(early, "the replayed task is past the decoration threshold");
    const seconds = Number(/⏱ (\d+)s$/.exec(early.title ?? "")?.[1]);
    assert.ok(seconds >= 40, `expected ≥40s elapsed, got "${early.title}"`);
    assert.equal(
      decorated.find((c) => c.id === "late"),
      undefined,
      "the committing call is fresh",
    );

    await streamer.stop();
  });

  it("the timer commits with zero calls: one append with the Acknowledged thinking row", async () => {
    const { streamer, mockStreamerObj } = makeStreamer({ minToolCalls: 5, openAfterSeconds: 30 });
    await streamer.start();

    await vi.advanceTimersByTimeAsync(29_999);
    assert.equal(streamer.isUncommitted, true);
    assert.equal(mockStreamerObj.append.mock.calls.length, 0);

    await vi.advanceTimersByTimeAsync(1);
    assert.equal(streamer.isUncommitted, false);
    assert.equal(mockStreamerObj.append.mock.calls.length, 1);
    const chunks = chunksOfCall(mockStreamerObj, 0);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].title, t("streamer.acknowledged"));
    assert.equal(chunks[0].status, "in_progress");

    await streamer.stop();
  });

  it("the timer commits with one finished and one running call", async () => {
    const { streamer, mockStreamerObj } = makeStreamer({ minToolCalls: 5, openAfterSeconds: 30 });
    await streamer.start();

    streamer.handleEvent(toolStart("done", "mcp__clack__git_log"));
    streamer.handleEvent({ type: "tool_end", taskId: "done" });
    streamer.handleEvent(toolStart("running", "mcp__clack__list_repositories"));
    await vi.advanceTimersByTimeAsync(30_000);

    assert.equal(mockStreamerObj.append.mock.calls.length, 1);
    const chunks = chunksOfCall(mockStreamerObj, 0);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].title, "Analyzing…");
    assert.ok(!chunks.some((c) => c.title === t("streamer.acknowledged")));
    assert.equal(lastChunk(chunks, "done")?.status, "complete");
    assert.equal(lastChunk(chunks, "running")?.status, "in_progress");

    await streamer.stop();
  });

  it("the timer does not commit after stop()", async () => {
    const { streamer, mockStreamerObj, client } = makeStreamer({
      minToolCalls: 5,
      openAfterSeconds: 30,
    });
    await streamer.start();
    await streamer.stop();

    await vi.advanceTimersByTimeAsync(60_000);

    assert.equal(streamer.isUncommitted, true);
    assertNoSlackCall(mockStreamerObj, client);
  });

  it("the timer does not commit when start() failed", async () => {
    const { streamer, mockStreamerObj } = makeStreamer(
      { minToolCalls: 5, openAfterSeconds: 30 },
      { throwOnChatStream: true },
    );
    assert.equal(await streamer.start(), false);

    await vi.advanceTimersByTimeAsync(60_000);

    assert.equal(streamer.isUncommitted, true);
    assert.equal(mockStreamerObj.append.mock.calls.length, 0);
  });

  it("with minToolCalls 1, the first qualifying call commits with itself as the only task", async () => {
    const { streamer, mockStreamerObj } = makeStreamer(OPEN_ON_FIRST_TOOL);
    await streamer.start();

    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });

    assert.equal(mockStreamerObj.append.mock.calls.length, 1, "exactly one append on commit");
    const chunks = chunksOfCall(mockStreamerObj, 0);
    assert.equal(chunks.length, 2);
    assert.equal(chunks[0].id, "__thinking__");
    assert.equal(chunks[0].title, "Analyzing…");
    assert.equal(chunks[0].status, "in_progress");
    assert.equal(chunks[1].id, "task-1");
    assert.ok(
      !chunks.some((c) => c.title === "Acknowledged, working on it…"),
      "no Acknowledged chunk should precede the first task",
    );

    await streamer.stop();
  });

  it("holds every later append and the stop until the committing append has opened the stream", async () => {
    const { streamer, mockStreamerObj } = makeStreamer(OPEN_ON_FIRST_TOOL);
    await streamer.start();
    let openStream!: () => void;
    mockStreamerObj.append.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          openStream = () => resolve({ ok: true, ts: "1700000000.000500" });
        }),
    );

    streamer.handleEvent({
      type: "tool_start",
      taskId: "fast",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    streamer.handleEvent({ type: "tool_end", taskId: "fast" });
    const stopped = streamer.stop();
    await setImmediate();

    assert.equal(mockStreamerObj.append.mock.calls.length, 1, "only the opening append in flight");
    assert.equal(mockStreamerObj.stop.mock.calls.length, 0);

    openStream();
    await stopped;

    assert.ok(mockStreamerObj.append.mock.calls.length > 1, "the held appends follow the opening");
    assert.equal(mockStreamerObj.stop.mock.calls.length, 1);
    assert.equal(streamer.getMessageTs(), "1700000000.000500");
  });

  it("stop() on an uncommitted stream makes no Slack call; a later tool_start stays silent", async () => {
    const { streamer, mockStreamerObj, client } = makeStreamer(OPEN_ON_FIRST_TOOL);
    await streamer.start();

    await streamer.stop();
    assert.equal(streamer.isUncommitted, true);
    assertNoSlackCall(mockStreamerObj, client);

    streamer.handleEvent({
      type: "tool_start",
      taskId: "late",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    assertNoSlackCall(mockStreamerObj, client);
  });

  it("runs no keepalive while uncommitted, then resumes after commit", async () => {
    const { streamer, mockStreamerObj } = makeStreamer(OPEN_ON_FIRST_TOOL);

    await streamer.start();

    // No keepalive timer while uncommitted — advancing well past several intervals is silent.
    vi.advanceTimersByTime(60_000);
    assert.equal(mockStreamerObj.append.mock.calls.length, 0);

    // Commit on a visible tool, then let the standalone task cross the decoration threshold.
    streamer.handleEvent({
      type: "tool_start",
      taskId: "task-1",
      toolName: "mcp__clack__list_repositories",
      toolArgs: {},
    });
    mockStreamerObj.append.mockClear();

    // Async advance: each keepalive append first waits on the committing append that opens the stream.
    await vi.advanceTimersByTimeAsync(45_000);
    assert.ok(mockStreamerObj.append.mock.calls.length > 0, "keepalive should fire after commit");

    await streamer.stop();
  });

  describe("finalizeStreamedWorkflow on an uncommitted streamer", () => {
    const outcomes = [
      {
        name: "complete",
        result: { success: true, prUrl: "https://example.com/pull/42" },
        text: t("streamer.workflow_complete", {
          label: "Change",
          url: "https://example.com/pull/42",
        }),
      },
      {
        name: "reply",
        result: { success: true, reply: "X already ships." },
        text: "X already ships.",
      },
      {
        name: "cancelled",
        result: { success: false, cancelled: true, cancelledBy: { userId: "U1", reason: "stale" } },
        text: t("streamer.workflow_cancelled_with_reason", { userId: "U1", reason: "stale" }),
      },
      {
        name: "cancelled without a reason",
        result: { success: false, cancelled: true, cancelledBy: { userId: "U1" } },
        text: t("streamer.workflow_cancelled", { userId: "U1" }),
      },
      {
        name: "failed",
        result: { success: false, error: "timeout" },
        text: t("streamer.workflow_failed", { label: "Change", error: "timeout" }),
      },
      {
        name: "interrupted",
        result: { success: false, interrupted: true, error: "stopped" },
        text: t("shutdown.run_interrupted"),
      },
    ];

    for (const { name, result, text } of outcomes) {
      it(`posts the ${name} message as a thread reply`, async () => {
        const { streamer, mockStreamerObj, client } = makeStreamer();
        await streamer.start();

        await finalizeStreamedWorkflow(streamer, client, "C_CHAN", "1234.5678", result, "Change");

        assert.equal(mockStreamerObj.append.mock.calls.length, 0);
        assert.equal(mockStreamerObj.stop.mock.calls.length, 0);
        assert.equal(client.chat.postMessage.mock.calls.length, 1);
        const args = client.chat.postMessage.mock.calls[0]?.[0];
        assert.equal(args?.channel, "C_CHAN");
        assert.equal(args?.thread_ts, "1234.5678");
        assert.equal(args && "text" in args ? args.text : undefined, text);
      });
    }
  });
});
