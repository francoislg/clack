import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Octokit } from "@octokit/rest";
import { createEnsurePRTool, type EnsurePRDeps } from "./ensurePR.js";
import { makeWorkerCtx } from "./testCtx.js";
import { parseToolResult } from "../testToolResult.js";
import { stub, type StubShape } from "../../testStubs.js";
import { scrub } from "../../secretRedaction.js";

vi.mock("../../secretRedaction.js", () => ({
  scrub: vi.fn(),
}));

type PullsStub = NonNullable<StubShape<Octokit>["pulls"]>;

function makeDeps(pulls: PullsStub): EnsurePRDeps {
  return {
    getOctokit: vi.fn(async () => stub<Octokit>({ pulls })),
    parseRepoUrl: vi.fn(() => ({ owner: "org", repo: "my-repo" })),
    findRepoByName: vi.fn(() => ({
      name: "my-repo",
      url: "https://github.com/org/my-repo.git",
      description: "",
      branch: "main",
    })),
    updateActiveChangePrUrl: vi.fn(),
    updateActiveChangeStatus: vi.fn(),
    appendExecutionLog: vi.fn(),
    fetchClackLogin: vi.fn(async () => "clack-app[bot]"),
  };
}

describe("ensurePR tool redaction", () => {
  beforeEach(() => {
    vi.mocked(scrub).mockImplementation((text) => `scrubbed(${text})`);
  });

  it("creates the PR with a scrubbed title and body", async () => {
    const mockCreate = vi.fn(async () => ({
      data: { number: 1, html_url: "https://github.com/org/my-repo/pull/1" },
    }));
    const deps = makeDeps({ list: vi.fn(async () => ({ data: [] })), create: mockCreate });
    const toolDef = createEnsurePRTool(makeWorkerCtx(), deps);

    await toolDef.handler(
      { title: "Title secret", summary: "Body secret", reviewers: undefined },
      { sessionId: "test" },
    );

    expect(scrub).toHaveBeenCalledWith("Title secret");
    expect(scrub).toHaveBeenCalledWith("Body secret");
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "scrubbed(Title secret)",
        body: "scrubbed(Body secret)",
      }),
    );
  });

  it("updates an existing PR with a scrubbed title and body", async () => {
    const mockUpdate = vi.fn(async () => ({ data: {} }));
    const deps = makeDeps({
      list: vi.fn(async () => ({
        data: [
          {
            number: 10,
            html_url: "https://github.com/org/my-repo/pull/10",
            user: { login: "clack-app" },
          },
        ],
      })),
      update: mockUpdate,
    });
    const toolDef = createEnsurePRTool(makeWorkerCtx(), deps);

    await toolDef.handler(
      { title: "Title secret", summary: "Body secret", reviewers: undefined },
      { sessionId: "test" },
    );

    expect(scrub).toHaveBeenCalledWith("Title secret");
    expect(scrub).toHaveBeenCalledWith("Body secret");
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        pull_number: 10,
        title: "scrubbed(Title secret)",
        body: "scrubbed(Body secret)",
      }),
    );
  });

  it("scrubs the error text when the PR call fails", async () => {
    const deps = makeDeps({ list: vi.fn().mockRejectedValue(new Error("boom")) });
    const toolDef = createEnsurePRTool(makeWorkerCtx(), deps);

    const result = await toolDef.handler(
      { title: "T", summary: "S", reviewers: undefined },
      { sessionId: "test" },
    );

    expect(scrub).toHaveBeenCalledWith("Failed to ensure PR: boom");
    expect(parseToolResult(result).error).toBe("scrubbed(Failed to ensure PR: boom)");
  });
});
