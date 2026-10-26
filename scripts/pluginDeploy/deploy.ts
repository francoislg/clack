import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { errorMessage } from "../../src/errors.js";
import { scanLocalPluginFolder } from "../../src/plugins-core/localPluginScan.js";
import { parseSha256sum, remoteInventoryCommand } from "../gceSync/inventory.js";
import {
  containerReadCheckCommand,
  NO_CONTAINER_MARKER,
  pushApplyCommand,
  readRemoteFileCommand,
  type ReplacedFile,
} from "../gceSync/remoteCommands.js";
import { localStamp } from "../gceSync/report.js";
import { shellQuote } from "../gceSync/shell.js";
import { pushArchive, runSsh, vmTargetFromEnv, type VmTarget } from "../gceSync/vm.js";
import { resolvePluginName } from "./name.js";
import { formatDeployPlan, planDeploy, type DeployPlanInput } from "./plan.js";
import { buildDeployRecord, parseDeployRecord } from "./record.js";

export interface DeployOptions {
  /** Root of the clean build of the plugin repo. */
  built: string;
  /** The built entry file, relative to `built`. */
  entry: string;
  commit: string;
  name?: string;
  redeploy: boolean;
  /** Overwrite a VM plugin folder that has no deploy record. */
  replace: boolean;
  dryRun: boolean;
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

/** Parsed `package.json`, or undefined when it is missing or not JSON. */
function readPackageJson(built: string): unknown {
  let text: string;
  try {
    text = readFileSync(join(built, "package.json"), "utf8");
  } catch {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function bundledPluginNames(projectDir: string): string[] {
  return readdirSync(join(projectDir, "src/plugins"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

/** The remote file's content, or undefined when it is missing or empty. */
function nonEmpty(text: string): string | undefined {
  return text === "" ? undefined : text;
}

/**
 * Copies the built entry into the stage dir and scans it. Returns the entry's
 * sha256, or undefined after reporting the scan violations.
 */
function stagePluginBuild(
  opts: DeployOptions,
  stage: string,
  pluginDir: string,
  entryPath: string,
): string | undefined {
  let realEntry: string;
  let realBuilt: string;
  try {
    realEntry = realpathSync(join(opts.built, opts.entry));
    realBuilt = realpathSync(opts.built);
  } catch {
    fail(`✗ The build produced no entry file: ${opts.entry}`);
    return undefined;
  }
  const fromBuilt = relative(realBuilt, realEntry);
  if (fromBuilt.startsWith("..") || isAbsolute(fromBuilt)) {
    fail(`✗ The entry file must be inside the plugin build: ${opts.entry}`);
    return undefined;
  }

  mkdirSync(join(stage, pluginDir), { recursive: true });
  copyFileSync(realEntry, join(stage, entryPath));

  const violations = scanLocalPluginFolder(join(stage, pluginDir));
  if (violations.length > 0) {
    console.error("✗ The built plugin fails the local-plugin scan:");
    for (const v of violations) console.error(`  ${v.file}:${v.line} ${v.rule} ${v.detail}`);
    process.exitCode = 1;
    return undefined;
  }

  return createHash("sha256")
    .update(readFileSync(join(stage, entryPath)))
    .digest("hex");
}

interface RemoteDeployState {
  inventory: ReadonlyMap<string, string>;
  recordText: string;
  configText: string;
}

async function fetchRemoteDeployState(
  target: VmTarget,
  pluginDir: string,
  recordPath: string,
): Promise<RemoteDeployState> {
  const [inventoryText, recordText, configText] = await Promise.all([
    runSsh(target, remoteInventoryCommand(target.mount, [pluginDir])),
    runSsh(target, readRemoteFileCommand(target.mount, recordPath)),
    runSsh(target, readRemoteFileCommand(target.mount, "data/config.json")),
  ]);
  const { inventory } = parseSha256sum(inventoryText);
  return { inventory, recordText, configText };
}

/**
 * Prints each path on the way to the plugin's files that is a symlink on the VM, one per
 * line. Runs as root so owner-only folders are checked too.
 */
export function symlinkCheckCommand(mount: string, pluginDir: string): string {
  const paths = [
    "data",
    "data/plugins",
    pluginDir,
    `${pluginDir}/index.js`,
    `${pluginDir}/.deployed.json`,
  ];
  const checks = paths.map(
    (path) => `[ -L ${shellQuote(`${mount}/${path}`)} ] && echo ${shellQuote(path)}`,
  );
  return `sudo sh -c ${shellQuote(`${checks.join("; ")}; true`)}`;
}

/** The VM paths `symlinkCheckCommand` reported as symlinks. */
async function findVmSymlinks(target: VmTarget, pluginDir: string): Promise<string[]> {
  const output = await runSsh(target, symlinkCheckCommand(target.mount, pluginDir));
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function pushPluginFiles(
  target: VmTarget,
  stage: string,
  written: string[],
  inventory: ReadonlyMap<string, string>,
  commit: string,
): Promise<void> {
  const replaced: ReplacedFile[] = [];
  const created: string[] = [];
  for (const path of written) {
    const expectedVmHash = inventory.get(path);
    if (expectedVmHash === undefined) created.push(path);
    else replaced.push({ path, expectedVmHash });
  }
  const stamp = localStamp(new Date());
  await pushArchive(
    target,
    stage,
    written,
    pushApplyCommand(target.mount, stamp, replaced, created),
  );
  console.log(`✓ Deployed ${written[0]} at commit ${commit}`);
  if (replaced.length > 0) {
    console.log(`  VM copies backed up to ${target.mount}/.gce-sync-backups/push-${stamp}/`);
  }
}

/** Checks the container user can read the pushed files; returns whether it passed. */
async function verifyContainerReadAccess(target: VmTarget, written: string[]): Promise<boolean> {
  const output = await runSsh(target, containerReadCheckCommand(written));
  if (output.includes(NO_CONTAINER_MARKER)) {
    console.log("  (clack container not running — read-access check skipped)");
    return true;
  }
  const unreadable = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (unreadable.length > 0) {
    console.error("✗ The container user cannot read:");
    for (const line of unreadable) console.error(`  • ${line}`);
    process.exitCode = 1;
    return false;
  }
  console.log("✓ Container read-access verified");
  return true;
}

export async function runDeploy(opts: DeployOptions): Promise<void> {
  const projectDir = process.env.GCE_PROJECT_DIR ?? process.cwd();
  const resolved = resolvePluginName({
    nameFlag: opts.name,
    packageJson: readPackageJson(opts.built),
    bundledNames: bundledPluginNames(projectDir),
  });
  if (!resolved.ok) {
    fail(`✗ ${resolved.error}`);
    return;
  }
  const name = resolved.name;
  const pluginDir = `data/plugins/${name}`;
  const entryPath = `${pluginDir}/index.js`;
  const recordPath = `${pluginDir}/.deployed.json`;

  const stage = mkdtempSync(join(tmpdir(), "gce-plugin-deploy-"));
  try {
    const entrySha256 = stagePluginBuild(opts, stage, pluginDir, entryPath);
    if (entrySha256 === undefined) return;

    const target = vmTargetFromEnv();
    const { inventory, recordText, configText } = await fetchRemoteDeployState(
      target,
      pluginDir,
      recordPath,
    );
    const symlinks = await findVmSymlinks(target, pluginDir);
    if (symlinks.length > 0) {
      fail(`✗ Refusing to write through a symlink on the VM: ${symlinks.join(", ")}`);
      return;
    }

    const input: DeployPlanInput = {
      name,
      commit: opts.commit,
      entrySha256,
      vmEntrySha256: inventory.get(entryPath) ?? null,
      vmRecord: parseDeployRecord(nonEmpty(recordText)),
      vmConfigText: nonEmpty(configText),
      redeploy: opts.redeploy,
      replace: opts.replace,
      vmFolderHasFiles: inventory.size > 0,
    };
    const plan = planDeploy(input);
    if (!plan.ok) {
      fail(`✗ ${plan.error}`);
      return;
    }

    console.log(`=== gce-plugin-deploy — ${name} ⇄ ${target.instance}:${target.mount} ===`);
    console.log(formatDeployPlan(plan, input));
    if (opts.dryRun) {
      console.log("(dry run — nothing written)");
      return;
    }

    writeFileSync(
      join(stage, recordPath),
      `${JSON.stringify(buildDeployRecord(opts.commit, entrySha256, new Date()), null, 2)}\n`,
    );

    const written = [entryPath, recordPath];
    try {
      await pushPluginFiles(target, stage, written, inventory, opts.commit);
      if (!(await verifyContainerReadAccess(target, written))) return;
    } catch (error) {
      fail(`✗ ${errorMessage(error)}`);
      return;
    }

    if (plan.configured === false) {
      console.log(
        `Warning: the plugin loads only once ${plan.targetPath} is added to plugins in data/config.json`,
      );
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    strict: true,
    options: {
      built: { type: "string" },
      entry: { type: "string" },
      commit: { type: "string" },
      name: { type: "string" },
      redeploy: { type: "boolean" },
      replace: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
  });
  if (!values.built || !values.entry || !values.commit) {
    fail(
      "Usage: npx tsx scripts/pluginDeploy/deploy.ts --built <dir> --entry <path> --commit <sha> [--name <name>] [--redeploy] [--replace] [--dry-run]",
    );
    return;
  }
  await runDeploy({
    built: values.built,
    entry: values.entry,
    commit: values.commit,
    name: values.name,
    redeploy: Boolean(values.redeploy),
    replace: Boolean(values.replace),
    dryRun: Boolean(values["dry-run"]),
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`✗ ${errorMessage(error)}`);
    process.exitCode = 1;
  });
}
