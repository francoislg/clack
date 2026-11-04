import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { getGitInstance } from "../../repositories.js";

export async function listChangedFiles(
  worktreePath: string,
  defaultBranch: string,
  deps = { getGitInstance },
): Promise<string[] | null> {
  try {
    const out = await deps
      .getGitInstance(worktreePath)
      .raw(["diff", "--name-only", `origin/${defaultBranch}...HEAD`]);
    return out
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch (err) {
    logger.warn(`listChangedFiles: git diff failed in ${worktreePath}: ${errorMessage(err)}`);
    return null;
  }
}
