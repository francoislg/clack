import { describe, expect, it, vi } from "vitest";
import type { getGitInstance as GetGitInstance } from "../../repositories.js";
import { stub } from "../../testStubs.js";
import { listChangedFiles } from "./changedFiles.js";

vi.mock("../../repositories.js", () => ({ getGitInstance: vi.fn() }));

type SimpleGit = ReturnType<typeof GetGitInstance>;

function makeDeps(raw: () => Promise<string>) {
  const rawMock = vi.fn(raw);
  const getGitInstance = vi.fn((_baseDir?: string) => stub<SimpleGit>({ raw: rawMock }));
  return { rawMock, getGitInstance };
}

describe("listChangedFiles", () => {
  it("returns trimmed non-empty lines", async () => {
    const { rawMock, getGitInstance } = makeDeps(async () => "a.ts\n\n  b/c.ts \n");
    const files = await listChangedFiles("/wt", "main", { getGitInstance });
    expect(files).toEqual(["a.ts", "b/c.ts"]);
    expect(getGitInstance).toHaveBeenCalledWith("/wt");
    expect(rawMock).toHaveBeenCalledWith(["diff", "--name-only", "origin/main...HEAD"]);
  });

  it("returns null on error", async () => {
    const { getGitInstance } = makeDeps(async () => {
      throw new Error("no merge base");
    });
    expect(await listChangedFiles("/wt", "main", { getGitInstance })).toBeNull();
  });
});
