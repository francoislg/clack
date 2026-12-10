import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { pickExcerpt, summarizeFailure, type SummarizeFailureInput } from "./failureSummary.js";

function makeInput(overrides: Partial<SummarizeFailureInput> = {}): SummarizeFailureInput {
  return {
    resultsTsv: null,
    output: "",
    cwd: "/ws/app",
    readTextFile: vi.fn<SummarizeFailureInput["readTextFile"]>(() => null),
    ...overrides,
  };
}

const LOG = [
  "WARN  Unsupported engine",
  "Ingest: starting...",
  "Ingest: fatal error Error: Export: API request failed — GET /mock-export → 400",
  "    at Client.fetchPage (/ws/app/src/client.ts:122:13)",
  "ERR_RUN_FAIL ingest failed",
].join("\n");

describe("pickExcerpt", () => {
  it("picks the first error line that is not a stack frame", () => {
    expect(pickExcerpt(LOG)).toBe(
      "Ingest: fatal error Error: Export: API request failed — GET /mock-export → 400",
    );
  });

  it("falls back to the last non-empty line", () => {
    expect(pickExcerpt("one\ntwo\n\n")).toBe("two");
  });

  it("returns null for blank text", () => {
    expect(pickExcerpt("\n  \n")).toBeNull();
  });

  it("truncates a long line", () => {
    const excerpt = pickExcerpt(`error ${"x".repeat(400)}`);
    expect(excerpt).toHaveLength(300);
    expect(excerpt?.endsWith("…")).toBe(true);
  });
});

describe("summarizeFailure", () => {
  it("names the first FAIL row and reads the log its note names", () => {
    const readTextFile = vi.fn<SummarizeFailureInput["readTextFile"]>(() => LOG);
    const result = summarizeFailure(
      makeInput({
        resultsTsv:
          "migrate\tPASS\t\nexport\tFAIL\texit 1 — see /ws/app/.worktree/logs/export.log\nnext\tFAIL\t\n",
        output: "summary table",
        readTextFile,
      }),
    );
    expect(result).toEqual({
      step: "export",
      excerpt: "Ingest: fatal error Error: Export: API request failed — GET /mock-export → 400",
    });
    expect(readTextFile).toHaveBeenCalledWith(resolve("/ws/app/.worktree/logs/export.log"));
  });

  it("resolves a relative log path against the cwd", () => {
    const readTextFile = vi.fn<SummarizeFailureInput["readTextFile"]>(() => "error: boom");
    summarizeFailure(
      makeInput({ resultsTsv: "seed\tFAIL\tsee .worktree/logs/seed.log", readTextFile }),
    );
    expect(readTextFile).toHaveBeenCalledWith(resolve("/ws/app/.worktree/logs/seed.log"));
  });

  it("never reads a log outside the cwd", () => {
    const readTextFile = vi.fn<SummarizeFailureInput["readTextFile"]>(() => "secret");
    const result = summarizeFailure(
      makeInput({
        resultsTsv: "seed\tFAIL\tsee /etc/app.log",
        output: "seed failed",
        readTextFile,
      }),
    );
    expect(readTextFile).not.toHaveBeenCalled();
    expect(result).toEqual({ step: "seed", excerpt: "seed failed" });
  });

  it("uses the output when the log is unreadable", () => {
    const result = summarizeFailure(
      makeInput({ resultsTsv: "seed\tFAIL\tsee logs/seed.log", output: "Error: no db" }),
    );
    expect(result).toEqual({ step: "seed", excerpt: "Error: no db" });
  });

  it("reports no step without a FAIL row", () => {
    const result = summarizeFailure(
      makeInput({ resultsTsv: "seed\tPASS\t", output: "fatal: bad ref" }),
    );
    expect(result).toEqual({ step: null, excerpt: "fatal: bad ref" });
  });

  it("reports nothing when there is no output and no results", () => {
    expect(summarizeFailure(makeInput())).toEqual({ step: null, excerpt: null });
  });
});
