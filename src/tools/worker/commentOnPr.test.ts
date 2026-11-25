import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCommentOnPrTool, type CommentOnPrDeps } from "./commentOnPr.js";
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

const args = { body: "Review round summary" };

describe("comment_on_pr tool", () => {
  let deps: {
    getActiveChange: ReturnType<typeof vi.fn<CommentOnPrDeps["getActiveChange"]>>;
    createComment: ReturnType<typeof vi.fn<CommentOnPrDeps["createComment"]>>;
  };

  beforeEach(() => {
    deps = {
      getActiveChange: vi.fn<CommentOnPrDeps["getActiveChange"]>(),
      createComment: vi.fn<CommentOnPrDeps["createComment"]>(),
    };
  });

  it("posts the comment on the PR and returns its url", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.createComment.mockResolvedValue({ data: { html_url: "https://github.com/c/2" } });

    const result = await createCommentOnPrTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(deps.getActiveChange).toHaveBeenCalledWith("sess-1");
    expect(deps.createComment).toHaveBeenCalledWith(
      { owner: "org", repo: "my-repo", issue_number: 7, body: "Review round summary" },
      "org/my-repo",
    );
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({ commented: true, url: "https://github.com/c/2" });
  });

  it("returns an error without calling GitHub when the change has no PR", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(undefined));

    const result = await createCommentOnPrTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/ensure_pr/);
    expect(deps.createComment).not.toHaveBeenCalled();
  });

  it("turns a GitHub failure into an error result", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.createComment.mockRejectedValue(new Error("forbidden"));

    const result = await createCommentOnPrTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/Failed to comment on pull request: forbidden/);
  });
});
