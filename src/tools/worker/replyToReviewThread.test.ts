import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReplyToReviewThreadTool,
  type ReplyToReviewThreadDeps,
} from "./replyToReviewThread.js";
import { makeWorkerCtx } from "./testCtx.js";
import type { ActiveChangeState } from "../../changes/activeState.js";
import { parseToolResult, toolResultText } from "../testToolResult.js";

const PR_URL = "https://github.com/org/my-repo/pull/7";

function activeChange(prUrl?: string): ActiveChangeState {
  return {
    branch: "clack/fix/x",
    repo: "my-repo",
    description: "d",
    status: "pr_created",
    prUrl,
    startedAt: new Date(0),
    lastActivityAt: new Date(0),
  };
}

const args = { threadId: "PRRT_1", body: "Renamed as asked." };

describe("reply_to_review_thread tool", () => {
  let deps: {
    getActiveChange: ReturnType<typeof vi.fn<ReplyToReviewThreadDeps["getActiveChange"]>>;
    graphql: ReturnType<typeof vi.fn<ReplyToReviewThreadDeps["graphql"]>>;
  };

  beforeEach(() => {
    deps = {
      getActiveChange: vi.fn<ReplyToReviewThreadDeps["getActiveChange"]>(),
      graphql: vi.fn<ReplyToReviewThreadDeps["graphql"]>(),
    };
  });

  it("posts the reply through the PR's repo and returns its url", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.graphql.mockResolvedValue({
      addPullRequestReviewThreadReply: { comment: { url: "https://github.com/c/1" } },
    });

    const result = await createReplyToReviewThreadTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(deps.getActiveChange).toHaveBeenCalledWith("sess-1");
    expect(deps.graphql).toHaveBeenCalledWith(
      expect.stringContaining("addPullRequestReviewThreadReply"),
      { threadId: "PRRT_1", body: "Renamed as asked." },
      "org/my-repo",
    );
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({ replied: true, url: "https://github.com/c/1" });
  });

  it("returns an error without calling GitHub when the change has no PR", async () => {
    deps.getActiveChange.mockReturnValue(undefined);

    const result = await createReplyToReviewThreadTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/ensure_pr/);
    expect(deps.graphql).not.toHaveBeenCalled();
  });

  it("turns a GitHub failure into an error result", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.graphql.mockRejectedValue(new Error("not found"));

    const result = await createReplyToReviewThreadTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/Failed to reply to review thread: not found/);
  });
});
