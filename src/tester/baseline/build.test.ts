import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { RepositoryConfig } from "../../config.js";
import { t } from "../../i18n/t.js";
import { type TesterBaseline, testerBaselineSchema } from "../servicesConfig.js";
import { type BuildBaselineDeps, buildBaseline } from "./build.js";
import { type BaselineRegistry, createBaselineRegistry } from "./state.js";
import type { BaselineTargets } from "./types.js";

const repo: RepositoryConfig = {
  name: "app",
  url: "https://example.test/app.git",
  description: "",
};
const targets: BaselineTargets = {
  mysql: { host: "mysql", port: 3306, rootPassword: "rootpw" },
  typesense: { host: "ts", port: 8108, apiKey: "tskey" },
};
const creds = { database: "tester_base_app", user: "tester_base_app", password: "userpw" };
const builtAt = new Date("2026-11-04T12:00:00Z");

let baseline: TesterBaseline;
let registry: BaselineRegistry;
let deps: {
  registry: BaselineRegistry;
  prepareBaselineWorkspace: Mock<BuildBaselineDeps["prepareBaselineWorkspace"]>;
  resetBaselineDatabase: Mock<BuildBaselineDeps["resetBaselineDatabase"]>;
  deleteTypesenseCollections: Mock<BuildBaselineDeps["deleteTypesenseCollections"]>;
  runCommand: Mock<BuildBaselineDeps["runCommand"]>;
  notifyOwner: Mock<BuildBaselineDeps["notifyOwner"]>;
  processEnv: Record<string, string | undefined>;
  now: Mock<BuildBaselineDeps["now"]>;
};

const ok = { outcome: "ok" as const, exitCode: 0, timedOut: false, durationMs: 10 };

beforeEach(() => {
  baseline = testerBaselineSchema.parse({
    prepare: ["pnpm install"],
    build: "pnpm seed",
    check: "pnpm check",
    prefixEnv: "APP_PREFIX",
  });
  registry = createBaselineRegistry();
  deps = {
    registry,
    prepareBaselineWorkspace: vi.fn<BuildBaselineDeps["prepareBaselineWorkspace"]>(),
    resetBaselineDatabase: vi.fn<BuildBaselineDeps["resetBaselineDatabase"]>(),
    deleteTypesenseCollections: vi.fn<BuildBaselineDeps["deleteTypesenseCollections"]>(),
    runCommand: vi.fn<BuildBaselineDeps["runCommand"]>(),
    notifyOwner: vi.fn<BuildBaselineDeps["notifyOwner"]>(),
    processEnv: { PATH: "/bin" },
    now: vi.fn<BuildBaselineDeps["now"]>(),
  };
  deps.prepareBaselineWorkspace.mockResolvedValue({ path: "/ws/app", sha: "abc123" });
  deps.resetBaselineDatabase.mockResolvedValue(creds);
  deps.deleteTypesenseCollections.mockResolvedValue([]);
  deps.runCommand.mockResolvedValue(ok);
  deps.notifyOwner.mockResolvedValue();
  deps.now.mockReturnValue(builtAt);
});

describe("buildBaseline", () => {
  it("returns null and does nothing when the lock is held", async () => {
    registry.tryLock("app");
    const result = await buildBaseline({ repo, baseline, targets, configFingerprint: "fp" }, deps);
    expect(result).toBeNull();
    expect(deps.prepareBaselineWorkspace).not.toHaveBeenCalled();
    expect(deps.resetBaselineDatabase).not.toHaveBeenCalled();
    expect(deps.runCommand).not.toHaveBeenCalled();
    expect(registry.get("app")).toBeUndefined();
  });

  it("builds the baseline and records a ready state", async () => {
    registry.markDirty("app");
    const result = await buildBaseline({ repo, baseline, targets, configFingerprint: "fp" }, deps);

    expect(result).toEqual({ status: "ready", sha: "abc123", builtAt, configFingerprint: "fp" });
    expect(registry.get("app")).toEqual(result);
    expect(registry.isDirty("app")).toBe(false);
    expect(registry.tryLock("app")).toBe(true);

    expect(deps.prepareBaselineWorkspace).toHaveBeenCalledWith(repo);
    expect(deps.resetBaselineDatabase).toHaveBeenCalledWith({ ...targets.mysql, repo: "app" });
    expect(deps.deleteTypesenseCollections).toHaveBeenCalledWith({
      host: "ts",
      port: 8108,
      apiKey: "tskey",
      prefix: "base_",
    });

    expect(deps.runCommand).toHaveBeenCalledTimes(2);
    const common = {
      cwd: "/ws/app",
      logBranch: "tester-baseline-app",
      secrets: ["userpw", "rootpw", "tskey"],
    };
    expect(deps.runCommand).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        ...common,
        label: "prepare",
        command: "pnpm install",
        timeoutSeconds: 300,
      }),
    );
    expect(deps.runCommand).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        ...common,
        label: "build",
        command: "pnpm seed",
        timeoutSeconds: 900,
      }),
    );
    const env = deps.runCommand.mock.calls[1][0].env;
    expect(env.MYSQL_DATABASE).toBe("tester_base_app");
    expect(env.MYSQL_PASSWORD).toBe("userpw");
    expect(env.APP_PREFIX).toBe("base");
    expect(env.PATH).toBe("/bin");
    expect(deps.notifyOwner).not.toHaveBeenCalled();
  });

  it("skips the collection reset when there is no typesense target", async () => {
    const result = await buildBaseline(
      { repo, baseline, targets: { mysql: targets.mysql }, configFingerprint: "fp" },
      deps,
    );
    expect(result).toEqual({ status: "ready", sha: "abc123", builtAt, configFingerprint: "fp" });
    expect(deps.deleteTypesenseCollections).not.toHaveBeenCalled();
    expect(deps.runCommand.mock.calls[0][0].secrets).toEqual(["userpw", "rootpw"]);
  });

  it("records a failed state and DMs the owner when the build fails", async () => {
    deps.runCommand
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ outcome: "failed", exitCode: 1, timedOut: true, durationMs: 5 });
    const result = await buildBaseline({ repo, baseline, targets, configFingerprint: "fp" }, deps);

    const expected = { status: "failed", error: "build exited 1 (timed out)" };
    expect(result).toEqual(expected);
    expect(registry.get("app")).toEqual(expected);
    expect(deps.notifyOwner).toHaveBeenCalledTimes(1);
    expect(deps.notifyOwner).toHaveBeenCalledWith(
      t("tester.baseline_build_failed", {
        repo: "app",
        step: "build",
        detail: "build exited 1 (timed out)",
      }),
    );
    expect(registry.tryLock("app")).toBe(true);
  });

  it("names the failing step and quotes the excerpt", async () => {
    deps.runCommand.mockResolvedValueOnce(ok).mockResolvedValueOnce({
      outcome: "failed",
      exitCode: 1,
      timedOut: false,
      durationMs: 5,
      failure: { step: "export", excerpt: "Error: GET /export → 400" },
    });
    const result = await buildBaseline({ repo, baseline, targets, configFingerprint: "fp" }, deps);

    expect(result).toEqual({
      status: "failed",
      error: "build → export exited 1: Error: GET /export → 400",
    });
    expect(deps.notifyOwner).toHaveBeenCalledWith(
      t("tester.baseline_build_failed", {
        repo: "app",
        step: "build → export",
        detail: "```Error: GET /export → 400```",
      }),
    );
  });

  it("also DMs about an invalid command exit", async () => {
    deps.runCommand.mockResolvedValueOnce({
      outcome: "invalid",
      exitCode: 2,
      timedOut: false,
      durationMs: 5,
    });
    const result = await buildBaseline({ repo, baseline, targets, configFingerprint: "fp" }, deps);

    expect(result).toEqual({ status: "failed", error: "prepare exited 2" });
    expect(deps.runCommand).toHaveBeenCalledTimes(1);
    expect(deps.notifyOwner).toHaveBeenNthCalledWith(
      1,
      t("tester.baseline_command_invalid", { repo: "app", command: "prepare" }),
    );
    expect(deps.notifyOwner).toHaveBeenNthCalledWith(
      2,
      t("tester.baseline_build_failed", {
        repo: "app",
        step: "prepare",
        detail: "prepare exited 2",
      }),
    );
  });

  it("does not throw when notifying the owner fails", async () => {
    deps.prepareBaselineWorkspace.mockRejectedValue(new Error("fetch failed"));
    deps.notifyOwner.mockRejectedValue(new Error("slack down"));
    const result = await buildBaseline({ repo, baseline, targets, configFingerprint: "fp" }, deps);

    expect(result).toEqual({ status: "failed", error: "fetch failed" });
    expect(deps.notifyOwner).toHaveBeenCalledWith(
      t("tester.baseline_setup_failed", { repo: "app", detail: "fetch failed" }),
    );
    expect(registry.tryLock("app")).toBe(true);
  });
});
