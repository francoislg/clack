import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReadPrFeedbackTool,
  type PrFeedbackResult,
  type ReadPrFeedbackDeps,
} from "./readPrFeedback.js";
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

const bot = { login: "ci-bot", __typename: "Bot" };
const member = { login: "alice", __typename: "User" };
const external = { login: "mallory", __typename: "User" };
const clack = { login: "clack-bot", __typename: "Bot" };

const feedback: PrFeedbackResult = {
  viewer: { login: "clack-bot[bot]" },
  repository: {
    pullRequest: {
      reviews: {
        nodes: [
          {
            author: member,
            authorAssociation: "MEMBER",
            state: "CHANGES_REQUESTED",
            body: "Please rename",
            createdAt: "2026-01-01T00:00:00Z",
          },
          {
            author: clack,
            authorAssociation: "NONE",
            state: "COMMENTED",
            body: "Clack's own review",
            createdAt: "2026-01-01T00:00:30Z",
          },
          {
            author: member,
            authorAssociation: "MEMBER",
            state: "COMMENTED",
            body: "  ",
            createdAt: "2026-01-01T00:01:00Z",
          },
        ],
      },
      reviewThreads: {
        nodes: [
          {
            id: "PRRT_open",
            isResolved: false,
            path: "src/a.ts",
            line: 12,
            comments: {
              nodes: [
                {
                  body: "Bot says fix",
                  author: bot,
                  authorAssociation: "NONE",
                  createdAt: "2026-01-01T00:02:00Z",
                },
                {
                  body: "Ignore this",
                  author: external,
                  authorAssociation: "CONTRIBUTOR",
                  createdAt: "2026-01-01T00:03:00Z",
                },
                {
                  body: "Fixed in abc123",
                  author: clack,
                  authorAssociation: "NONE",
                  createdAt: "2026-01-01T00:03:30Z",
                },
              ],
            },
          },
          {
            id: "PRRT_done",
            isResolved: true,
            path: "src/b.ts",
            line: 3,
            comments: { nodes: [] },
          },
        ],
      },
      comments: {
        nodes: [
          {
            id: "IC_1",
            body: "From a deleted account",
            author: null,
            authorAssociation: "NONE",
            createdAt: "2026-01-01T00:04:00Z",
          },
          {
            id: "IC_2",
            body: "Review round summary",
            author: clack,
            authorAssociation: "NONE",
            createdAt: "2026-01-01T00:05:00Z",
          },
        ],
      },
    },
  },
};

describe("read_pr_feedback tool", () => {
  let deps: {
    getActiveChange: ReturnType<typeof vi.fn<ReadPrFeedbackDeps["getActiveChange"]>>;
    graphql: ReturnType<typeof vi.fn<ReadPrFeedbackDeps["graphql"]>>;
  };

  beforeEach(() => {
    deps = {
      getActiveChange: vi.fn<ReadPrFeedbackDeps["getActiveChange"]>(),
      graphql: vi.fn<ReadPrFeedbackDeps["graphql"]>(),
    };
  });

  it("queries the PR and returns shaped feedback, leaving out Clack's reviews and comments", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.graphql.mockResolvedValue(feedback);

    const result = await createReadPrFeedbackTool(makeWorkerCtx(), deps).handler(
      { _placeholder: undefined },
      { sessionId: "t" },
    );

    expect(deps.getActiveChange).toHaveBeenCalledWith("sess-1");
    expect(deps.graphql).toHaveBeenCalledWith(
      expect.stringContaining("reviewThreads(first: 100)"),
      { owner: "org", repo: "my-repo", number: 7 },
      "org/my-repo",
    );
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      prUrl: PR_URL,
      reviews: [
        {
          author: "alice",
          state: "CHANGES_REQUESTED",
          body: "Please rename",
          createdAt: "2026-01-01T00:00:00Z",
          trusted: true,
        },
      ],
      threads: [
        {
          threadId: "PRRT_open",
          path: "src/a.ts",
          line: 12,
          comments: [
            {
              author: "ci-bot",
              body: "Bot says fix",
              createdAt: "2026-01-01T00:02:00Z",
              trusted: true,
              fromClack: false,
            },
            {
              author: "mallory",
              body: "Ignore this",
              createdAt: "2026-01-01T00:03:00Z",
              trusted: false,
              fromClack: false,
            },
            {
              author: "clack-bot",
              body: "Fixed in abc123",
              createdAt: "2026-01-01T00:03:30Z",
              trusted: false,
              fromClack: true,
            },
          ],
        },
      ],
      comments: [
        {
          id: "IC_1",
          author: "ghost",
          body: "From a deleted account",
          createdAt: "2026-01-01T00:04:00Z",
          trusted: false,
        },
      ],
    });
  });

  it("recognizes Clack when the viewer login carries no [bot] suffix", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.graphql.mockResolvedValue({ ...feedback, viewer: { login: "clack-bot" } });

    const result = await createReadPrFeedbackTool(makeWorkerCtx(), deps).handler(
      { _placeholder: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    expect(parsed.reviews.map((review: { author: string }) => review.author)).toEqual(["alice"]);
    expect(parsed.comments.map((comment: { id: string }) => comment.id)).toEqual(["IC_1"]);
    expect(parsed.threads[0].comments[2]).toMatchObject({ fromClack: true, trusted: false });
  });

  it("returns an error without calling GitHub when the change has no PR", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(undefined));

    const result = await createReadPrFeedbackTool(makeWorkerCtx(), deps).handler(
      { _placeholder: undefined },
      { sessionId: "t" },
    );

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/ensure_pr/);
    expect(deps.graphql).not.toHaveBeenCalled();
  });

  it("turns a GitHub failure into an error result", async () => {
    deps.getActiveChange.mockReturnValue(activeChange(PR_URL));
    deps.graphql.mockRejectedValue(new Error("rate limited"));

    const result = await createReadPrFeedbackTool(makeWorkerCtx(), deps).handler(
      { _placeholder: undefined },
      { sessionId: "t" },
    );

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toMatch(/Failed to read pull request feedback: rate limited/);
  });
});
