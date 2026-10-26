import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { scanLocalPluginFolder } from "../../src/plugins-core/localPluginScan.js";
import { remoteInventoryCommand } from "../gceSync/inventory.js";
import {
  containerReadCheckCommand,
  NO_CONTAINER_MARKER,
  readRemoteFileCommand,
} from "../gceSync/remoteCommands.js";
import { pushArchive, runSsh, vmTargetFromEnv, type VmTarget } from "../gceSync/vm.js";
import { runDeploy, symlinkCheckCommand, type DeployOptions } from "./deploy.js";
import { parseDeployRecord, type DeployRecord } from "./record.js";

vi.mock("../gceSync/vm.js", () => ({
  pushArchive: vi.fn(),
  runSsh: vi.fn(),
  vmTargetFromEnv: vi.fn(),
}));
vi.mock("../../src/plugins-core/localPluginScan.js", () => ({
  scanLocalPluginFolder: vi.fn(),
}));

const TARGET: VmTarget = { instance: "acme-vm", zone: "zone-a", mount: "/mnt/disks/data" };
const ENTRY = "data/plugins/acme-plugin/index.js";
const RECORD = "data/plugins/acme-plugin/.deployed.json";
const ENTRY_CONTENT = "export default function register() {}\n";
const VM_ENTRY_HASH = "a".repeat(64);
const VM_RECORD_HASH = "b".repeat(64);
const CONFIGURED = JSON.stringify({ plugins: [ENTRY] });
const SAME_COMMIT_RECORD = JSON.stringify({
  commit: "abc123",
  entrySha256: "x",
  deployedAt: "2026-01-01T00:00:00.000Z",
});
const OLDER_COMMIT_RECORD = JSON.stringify({
  commit: "old999",
  entrySha256: VM_ENTRY_HASH,
  deployedAt: "2026-01-01T00:00:00.000Z",
});

interface VmState {
  inventory?: string;
  record?: string;
  config?: string;
  readCheck?: string;
  symlinks?: string;
}

let root: string;
let built: string;

function programVm(state: VmState): void {
  vi.mocked(runSsh).mockImplementation(async (_target, command) => {
    if (command === remoteInventoryCommand(TARGET.mount, ["data/plugins/acme-plugin"])) {
      return state.inventory ?? "";
    }
    if (command === readRemoteFileCommand(TARGET.mount, RECORD)) return state.record ?? "";
    if (command === readRemoteFileCommand(TARGET.mount, "data/config.json")) {
      return state.config ?? "";
    }
    if (command === symlinkCheckCommand(TARGET.mount, "data/plugins/acme-plugin")) {
      return state.symlinks ?? "";
    }
    if (command === containerReadCheckCommand([ENTRY, RECORD])) return state.readCheck ?? "";
    throw new Error(`unexpected command: ${command}`);
  });
}

function options(overrides: Partial<DeployOptions> = {}): DeployOptions {
  return {
    built,
    entry: "dist/index.js",
    commit: "abc123",
    redeploy: false,
    replace: false,
    dryRun: false,
    ...overrides,
  };
}

function pushedCommand(): string {
  const call = vi.mocked(pushArchive).mock.calls[0];
  if (!call) throw new Error("pushArchive was not called");
  return call[3];
}

beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(join(tmpdir(), "plugin-deploy-test-"));
  const project = join(root, "project");
  mkdirSync(join(project, "src/plugins/trivia"), { recursive: true });
  vi.stubEnv("GCE_PROJECT_DIR", project);
  built = join(root, "built");
  mkdirSync(join(built, "dist"), { recursive: true });
  writeFileSync(join(built, "package.json"), JSON.stringify({ name: "@acme/acme-plugin" }));
  writeFileSync(join(built, "dist/index.js"), ENTRY_CONTENT);
  vi.mocked(vmTargetFromEnv).mockReturnValue(TARGET);
  vi.mocked(scanLocalPluginFolder).mockReturnValue([]);
  vi.mocked(pushArchive).mockResolvedValue(undefined);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.exitCode = undefined;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  process.exitCode = undefined;
});

describe("symlinkCheckCommand", () => {
  it("checks every path on the way to the plugin's files as root", () => {
    const command = symlinkCheckCommand("/mnt/disks/data", "data/plugins/acme-plugin");
    expect(command.startsWith("sudo sh -c ")).toBe(true);
    for (const path of [
      "data",
      "data/plugins",
      "data/plugins/acme-plugin",
      "data/plugins/acme-plugin/index.js",
      "data/plugins/acme-plugin/.deployed.json",
    ]) {
      expect(command).toContain(`[ -L '\\''/mnt/disks/data/${path}'\\'' ]`);
    }
  });
});

describe("runDeploy", () => {
  it("exits 1 on a scan violation before any VM call", async () => {
    vi.mocked(scanLocalPluginFolder).mockReturnValue([
      { file: "/stage/index.js", line: 3, rule: "relative-escape", detail: "../x" },
    ]);
    await runDeploy(options());
    expect(process.exitCode).toBe(1);
    expect(runSsh).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith("  /stage/index.js:3 relative-escape ../x");
  });

  it("writes nothing on --dry-run", async () => {
    programVm({ config: CONFIGURED });
    await runDeploy(options({ dryRun: true }));
    expect(pushArchive).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith("(dry run — nothing written)");
  });

  it("refuses a commit the VM already runs without --redeploy", async () => {
    programVm({ record: SAME_COMMIT_RECORD, config: CONFIGURED });
    await runDeploy(options());
    expect(process.exitCode).toBe(1);
    expect(pushArchive).not.toHaveBeenCalled();
  });

  it("deploys the same commit again with --redeploy", async () => {
    programVm({ record: SAME_COMMIT_RECORD, config: CONFIGURED });
    await runDeploy(options({ redeploy: true }));
    expect(process.exitCode).toBeUndefined();
    expect(pushArchive).toHaveBeenCalledOnce();
  });

  it("replaces the files the VM has, checked against their VM hashes", async () => {
    programVm({
      inventory: `${VM_ENTRY_HASH}  ${ENTRY}\n${VM_RECORD_HASH}  ${RECORD}\n`,
      record: OLDER_COMMIT_RECORD,
      config: CONFIGURED,
    });
    await runDeploy(options());
    const [target, , files] = vi.mocked(pushArchive).mock.calls[0] ?? [];
    expect(target).toEqual(TARGET);
    expect(files).toEqual([ENTRY, RECORD]);
    const command = pushedCommand();
    expect(command).toContain("sha256sum -c");
    expect(command).toContain(`${VM_ENTRY_HASH}  ${ENTRY}`);
    expect(command).toContain(`${VM_RECORD_HASH}  ${RECORD}`);
    expect(command).not.toContain("appeared on the VM");
  });

  it("creates both files on a fresh VM", async () => {
    programVm({ config: CONFIGURED });
    await runDeploy(options());
    const command = pushedCommand();
    expect(command).not.toContain("sha256sum -c");
    expect(command).toContain("appeared on the VM");
    expect(command).toContain(ENTRY);
    expect(command).toContain(RECORD);
    expect(console.log).toHaveBeenCalledWith("✓ Container read-access verified");
  });

  it("stages the entry and a record holding its hash", async () => {
    programVm({ config: CONFIGURED });
    const staged = vi.fn<(entry: string, record: DeployRecord | null) => void>();
    vi.mocked(pushArchive).mockImplementation(async (_target, stage) => {
      staged(
        readFileSync(join(stage, ENTRY), "utf8"),
        parseDeployRecord(readFileSync(join(stage, RECORD), "utf8")),
      );
    });
    await runDeploy(options());
    expect(staged).toHaveBeenCalledWith(
      ENTRY_CONTENT,
      expect.objectContaining({
        commit: "abc123",
        entrySha256: createHash("sha256").update(ENTRY_CONTENT).digest("hex"),
      }),
    );
  });

  it("exits 1 when the container cannot read a pushed file", async () => {
    programVm({ config: CONFIGURED, readCheck: `${ENTRY}\n` });
    await runDeploy(options());
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(`  • ${ENTRY}`);
  });

  it("exits 1 without the read check when the push fails", async () => {
    programVm({ config: CONFIGURED });
    vi.mocked(pushArchive).mockRejectedValue(new Error("VM entry changed since the plan"));
    await runDeploy(options());
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith("✗ VM entry changed since the plan");
    expect(runSsh).not.toHaveBeenCalledWith(TARGET, containerReadCheckCommand([ENTRY, RECORD]));
  });

  it("skips the read check when the container is not running", async () => {
    programVm({ config: CONFIGURED, readCheck: `${NO_CONTAINER_MARKER}\n` });
    await runDeploy(options());
    expect(process.exitCode).toBeUndefined();
    expect(console.log).toHaveBeenCalledWith(
      "  (clack container not running — read-access check skipped)",
    );
  });

  it("warns last when the VM config does not list the entry", async () => {
    programVm({ config: JSON.stringify({ plugins: [] }) });
    await runDeploy(options());
    const logs = vi.mocked(console.log).mock.calls.map((call) => String(call[0]));
    expect(logs.at(-1)).toBe(
      `Warning: the plugin loads only once ${ENTRY} is added to plugins in data/config.json`,
    );
  });

  it("refuses an entry outside the build before any VM call", async () => {
    writeFileSync(join(root, "outside.js"), ENTRY_CONTENT);
    await runDeploy(options({ entry: "../outside.js" }));
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      "✗ The entry file must be inside the plugin build: ../outside.js",
    );
    expect(runSsh).not.toHaveBeenCalled();
    expect(scanLocalPluginFolder).not.toHaveBeenCalled();
  });

  it("reports a missing entry file before any VM call", async () => {
    await runDeploy(options({ entry: "dist/missing.js" }));
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      "✗ The build produced no entry file: dist/missing.js",
    );
    expect(runSsh).not.toHaveBeenCalled();
  });

  it("refuses to push when a VM path is a symlink", async () => {
    programVm({ config: CONFIGURED, symlinks: `data/plugins\n${ENTRY}\n` });
    await runDeploy(options());
    expect(process.exitCode).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      `✗ Refusing to write through a symlink on the VM: data/plugins, ${ENTRY}`,
    );
    expect(pushArchive).not.toHaveBeenCalled();
  });

  it("refuses a VM folder without a deploy record unless replace", async () => {
    programVm({ inventory: `${VM_ENTRY_HASH}  ${ENTRY}\n`, config: CONFIGURED });
    await runDeploy(options());
    expect(process.exitCode).toBe(1);
    expect(pushArchive).not.toHaveBeenCalled();
  });

  it("overwrites a VM folder without a deploy record with replace", async () => {
    programVm({ inventory: `${VM_ENTRY_HASH}  ${ENTRY}\n`, config: CONFIGURED });
    await runDeploy(options({ replace: true }));
    expect(process.exitCode).toBeUndefined();
    expect(pushArchive).toHaveBeenCalledOnce();
  });

  it("exits 1 when the name collides with a bundled plugin", async () => {
    await runDeploy(options({ name: "trivia" }));
    expect(process.exitCode).toBe(1);
    expect(runSsh).not.toHaveBeenCalled();
  });
});
