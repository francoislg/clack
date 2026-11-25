import { describe, it, vi, expect } from "vitest";
import {
  createReplyWithoutChangesTool,
  type ReplyWithoutChangesDeps,
} from "./replyWithoutChanges.js";
import type { IntentStore } from "../server.js";
import { parseToolResult } from "../testToolResult.js";
import { makeWorkerCtx } from "./testCtx.js";

function makeStore() {
  return {
    stage: vi.fn<IntentStore["stage"]>(() => "ref-1"),
    resolve: vi.fn<IntentStore["resolve"]>(),
    getAll: vi.fn<IntentStore["getAll"]>(() => new Map()),
  };
}

function makeDeps() {
  return { appendExecutionLog: vi.fn<ReplyWithoutChangesDeps["appendExecutionLog"]>() };
}

describe("reply_without_changes tool", () => {
  it("stages the reply as a worker_reply intent", async () => {
    const store = makeStore();
    const toolDef = createReplyWithoutChangesTool(makeWorkerCtx(), store, makeDeps());

    const result = await toolDef.handler({ message: "Already done." }, { sessionId: "test" });

    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toEqual({ recorded: true });
    expect(store.stage).toHaveBeenCalledWith({ type: "worker_reply", message: "Already done." });
  });

  it("stages each call, so the orchestrator can take the last reply", async () => {
    const store = makeStore();
    const toolDef = createReplyWithoutChangesTool(makeWorkerCtx(), store, makeDeps());

    await toolDef.handler({ message: "First" }, { sessionId: "test" });
    await toolDef.handler({ message: "Second" }, { sessionId: "test" });

    expect(store.stage.mock.calls).toEqual([
      [{ type: "worker_reply", message: "First" }],
      [{ type: "worker_reply", message: "Second" }],
    ]);
  });

  it("logs the reply to the execution log", async () => {
    const deps = makeDeps();
    const toolDef = createReplyWithoutChangesTool(
      makeWorkerCtx({ branchName: "clack/fix/x" }),
      makeStore(),
      deps,
    );

    await toolDef.handler({ message: "Answer" }, { sessionId: "test" });

    expect(deps.appendExecutionLog).toHaveBeenCalledWith(
      "clack/fix/x",
      "reply_without_changes: reply recorded",
    );
  });
});
