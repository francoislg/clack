import { execFileSync } from "node:child_process";
import { findNonPortablePaths } from "./portablePaths.js";

// The index holds every tracked path plus what is staged, so the same run serves CI and the
// pre-commit hook. `-z` keeps paths verbatim (no quoting of unusual characters).
const output = execFileSync("git", ["-c", "core.protectNTFS=false", "ls-files", "-z"], {
  encoding: "utf8",
});
const paths = output.split("\0").filter((path) => path.length > 0);
const problems = findNonPortablePaths(paths);

if (problems.length > 0) {
  console.error(
    `${problems.length} path(s) can't be checked out on every platform (Windows, macOS, Linux):`,
  );
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(`All ${paths.length} tracked paths are portable.`);
