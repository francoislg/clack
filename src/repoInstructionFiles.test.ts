import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { REPO_FILE_ENUM } from "./repoInstructionFiles.js";

describe("REPO_FILE_ENUM", () => {
  it("accepts the five editable per-repo markdown files", () => {
    for (const file of [
      "changes_instructions.md",
      "worktree_setup_instructions.md",
      "worktree_install_instructions.md",
      "test_instructions.md",
      "tester_data_setup_instructions.md",
    ]) {
      assert.equal(REPO_FILE_ENUM.safeParse(file).success, true, `should accept ${file}`);
    }
  });

  it("rejects the non-markdown dirty-ignore file and arbitrary names", () => {
    assert.equal(REPO_FILE_ENUM.safeParse("worktree_dirty_ignore.txt").success, false);
    assert.equal(REPO_FILE_ENUM.safeParse("README.md").success, false);
  });
});
