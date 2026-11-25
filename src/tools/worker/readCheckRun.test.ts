import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReadCheckRunTool,
  type CheckRunAnnotation,
  type CheckRunData,
  type ReadCheckRunDeps,
} from "./readCheckRun.js";
import { makeWorkerCtx } from "./testCtx.js";
import type { ActiveChangeState } from "../../changes/activeState.js";
import { parseToolResult, toolResultText } from "../testToolResult.js";
import { stub } from "../../testStubs.js";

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

const args = { checkRunId: 99 };

describe("read_check_run tool", () => {
  let deps: {
    getActiveChange: ReturnType<typeof vi.fn<ReadCheckRunDeps["getActiveChange"]>>;
    getCheckRun: ReturnType<typeof vi.fn<ReadCheckRunDeps["getCheckRun"]>>;
    listAnnotations: ReturnType<typeof vi.fn<ReadCheckRunDeps["listAnnotations"]>>;
  };

  beforeEach(() => {
    deps = {
      getActiveChange: vi.fn<ReadCheckRunDeps["getActiveChange"]>(),
      getCheckRun: vi.fn<ReadCheckRunDeps["getCheckRun"]>(),
      listAnnotations: vi.fn<ReadCheckRunDeps["listAnnotations"]>(),
    };
  });

  it("reads the check run and its annotations, truncating long output", async () => {
    const longText = "x".repeat(20005);
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.getCheckRun.mockResolvedValue({
      data: stub<CheckRunData>({
        name: "lint",
        conclusion: "failure",
        details_url: "https://ci/lint",
        html_url: "https://github.com/run/99",
        output: {
          title: "2 errors",
          summary: "Lint failed",
          text: longText,
          annotations_count: 1,
          annotations_url: "",
        },
      }),
    });
    deps.listAnnotations.mockResolvedValue({
      data: [
        stub<CheckRunAnnotation>({
          path: "src/a.ts",
          start_line: 3,
          end_line: 4,
          annotation_level: "failure",
          title: "no-unused-vars",
          message: "x is unused",
        }),
      ],
    });

    const result = await createReadCheckRunTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(deps.getActiveChange).toHaveBeenCalledWith("sess-1");
    expect(deps.getCheckRun).toHaveBeenCalledWith(
      { owner: "org", repo: "my-repo", check_run_id: 99 },
      "org/my-repo",
    );
    expect(deps.listAnnotations).toHaveBeenCalledWith(
      { owner: "org", repo: "my-repo", check_run_id: 99, per_page: 50 },
      "org/my-repo",
    );
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      name: "lint",
      conclusion: "failure",
      detailsUrl: "https://ci/lint",
      title: "2 errors",
      summary: "Lint failed",
      text: `${"x".repeat(20000)}\n…[truncated]`,
      annotations: [
        {
          path: "src/a.ts",
          startLine: 3,
          endLine: 4,
          level: "failure",
          title: "no-unused-vars",
          message: "x is unused",
        },
      ],
    });
  });

  it("returns an error without calling GitHub when the change has no PR", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(undefined));

    const result = await createReadCheckRunTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/ensure_pr/);
    expect(deps.getCheckRun).not.toHaveBeenCalled();
    expect(deps.listAnnotations).not.toHaveBeenCalled();
  });

  it("turns a GitHub failure into an error result", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.getCheckRun.mockRejectedValue(new Error("not found"));

    const result = await createReadCheckRunTool(makeWorkerCtx(), deps).handler(args, {
      sessionId: "t",
    });

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/Failed to read the check run: not found/);
  });
});
