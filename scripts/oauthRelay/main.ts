import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deployRelay, parseArgs, USAGE, type DeployDeps } from "./deploy.js";
import { parseRelaySettings } from "./settings.js";

const realDeps: DeployDeps = {
  run: (cmd, args, opts) => {
    const result = spawnSync(cmd, args, { cwd: opts?.cwd, encoding: "utf8" });
    return {
      status: result.status ?? 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? result.error?.message ?? "",
    };
  },
  runInherit: (cmd, args, opts) =>
    spawnSync(cmd, args, { cwd: opts?.cwd, stdio: "inherit" }).status ?? 1,
  makeTempDir: () => mkdtempSync(join(tmpdir(), "oauth-relay-")),
  removeDir: (path) => rmSync(path, { recursive: true, force: true }),
  log: (line) => console.log(line),
};

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if ("help" in parsed) {
    console.log(USAGE);
    return 0;
  }
  if ("error" in parsed) {
    console.error(parsed.error);
    console.error(USAGE);
    return 64;
  }
  const settings = parseRelaySettings(process.env);
  if (!settings.ok) {
    for (const problem of settings.problems) console.error(`✗ ${problem}`);
    return 1;
  }
  return deployRelay(settings.settings, parsed, realDeps);
}

process.exitCode = await main();
