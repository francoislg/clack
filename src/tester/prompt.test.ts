import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  buildTesterCorrectivePrompt,
  buildTesterSystemPrompt,
  buildTesterUserPrompt,
  formatExportBlock,
} from "./prompt.js";
import type { TesterConfig } from "../config.js";
import { MONITOR_WAITING_GUIDANCE } from "../changes/monitorGuidance.js";

const tmpBase = resolve(tmpdir(), `tester-prompt-${process.pid}`);

const resolveInstructionFileMock = vi.hoisted(() => vi.fn());
vi.mock("../instructions.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../instructions.js")>();
  return {
    ...original,
    resolveInstructionFile: (filename: string) => resolveInstructionFileMock(filename),
  };
});

function makeTester(overrides?: Partial<TesterConfig>): TesterConfig {
  return {
    enabled: true,
    sidecarUrl: "http://sidecar/mcp",
    recordingsDir: "/recordings",
    ...overrides,
  };
}

function makeOpts(tester = makeTester()) {
  return {
    description: "exercise the login flow",
    branchName: "feature/login",
    repoName: "my-repo",
    requester: "Fiona",
    tester,
  };
}

describe("buildTesterSystemPrompt", () => {
  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpBase, { recursive: true });
    resolveInstructionFileMock.mockReturnValue(null);
  });

  it("substitutes the configured appHost into the drive URL", () => {
    const prompt = buildTesterSystemPrompt(
      makeOpts(makeTester({ appHost: "host.docker.internal" })),
    );
    assert.ok(prompt.includes("http://host.docker.internal:<port>"));
    assert.ok(!prompt.includes("{APP_HOST}"));
  });

  it("defaults appHost to 'clack'", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("http://clack:<port>"));
  });

  it("omits the DATA SETUP section when no per-repo file exists", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(!prompt.includes("DATA SETUP (run after the app boots"));
  });

  it("inlines per-repo data setup and test instructions when present", () => {
    const setupPath = join(tmpBase, "tester_data_setup_instructions.md");
    const testPath = join(tmpBase, "test_instructions.md");
    writeFileSync(setupPath, "Seed the demo tenant.");
    writeFileSync(testPath, "Always log in as demo@example.com first.");
    resolveInstructionFileMock.mockImplementation((filename: string) => {
      if (filename.endsWith("tester_data_setup_instructions.md")) return setupPath;
      if (filename.endsWith("test_instructions.md")) return testPath;
      return null;
    });

    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("Seed the demo tenant."));
    assert.ok(prompt.includes("Always log in as demo@example.com first."));
  });

  it("degrades gracefully when an instruction file cannot be read", () => {
    resolveInstructionFileMock.mockReturnValue(join(tmpBase, "does-not-exist.md"));
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(!prompt.includes("DATA SETUP (run after the app boots"));
    assert.ok(!prompt.includes("Repository-Specific Test Instructions"));
  });

  it("keeps the read-only and teardown contract in the prompt", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("NEVER run `git commit`"));
    assert.ok(prompt.includes(".clack-tester-app.json"));
    assert.ok(prompt.includes("0.0.0.0"));
  });

  it("starts the workflow with the discovery phase", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("DISCOVER what to run"));
    assert.ok(prompt.includes("The target app is decided per run from THIS diff"));
    assert.ok(prompt.includes("OVERRIDES any app named in the test focus or the setup notes"));
  });

  it("records one browser session per flow while verifying it", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("VERIFY — one browser session per flow"));
    assert.ok(prompt.includes("Open a fresh browser session"));
    assert.ok(prompt.includes("re-run ONLY this flow"));
    assert.ok(prompt.includes("Never re-record a flow whose take was clean"));
    assert.ok(prompt.includes("a scouting recording is never delivered"));
    assert.ok(prompt.includes("do NOT restart it between flows"));
    assert.ok(!prompt.includes("RECORD — the demo take"));
    assert.ok(!prompt.includes("throwaway browser session"));
  });

  it("delivers each flow with a title as soon as it is done", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("Deliver each flow as soon as it is done"));
    assert.ok(prompt.includes("a title naming the flow"));
    assert.ok(prompt.includes("it picks the newest recording"));
    assert.ok(prompt.includes("video_file"));
  });

  it("delivers a flow as a clip by default, or as screenshots", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("upload_screenshots"));
    assert.ok(prompt.includes("a clip is the default"));
    assert.ok(prompt.includes("WITHOUT a filename"));
  });

  it("delivers each flow's verdict in its clip description and keeps the wrap-up short", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("and a description of 1-3 short sentences"));
    assert.ok(prompt.includes("Do not repeat the per-flow verdicts"));
  });

  it("waits for conditions instead of fixed times", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes("Never wait a fixed time"));
    assert.ok(prompt.includes("page.waitForResponse"));
  });

  it("injects learned notes and the tester-keyed rewrite directive when provided", () => {
    const prompt = buildTesterSystemPrompt({
      ...makeOpts(),
      learnedNotes: "## Services\n- web: pnpm dev, port 3000",
    });
    assert.ok(prompt.includes("NOTES FROM PREVIOUS RUNS (advisory"));
    assert.ok(prompt.includes("## Services\n- web: pnpm dev, port 3000"));
    assert.ok(prompt.includes('"tester-setup:my-repo"'));
  });

  it("omits the notes section on a cold run but keeps the directive", () => {
    const prompt = buildTesterSystemPrompt({ ...makeOpts(), learnedNotes: null });
    assert.ok(!prompt.includes("NOTES FROM PREVIOUS RUNS (advisory"));
    assert.ok(prompt.includes("REPO SETUP MEMORY"));
    assert.ok(prompt.includes('"tester-setup:my-repo"'));
  });

  it("renders the TEST SERVICES section when services were provisioned", () => {
    const prompt = buildTesterSystemPrompt({
      ...makeOpts(),
      services: [
        {
          name: "mysql",
          host: "clack-svc-my-repo-mysql",
          port: 3306,
          image: "mysql:8",
          tmpfs: true,
          kind: "run",
        },
        {
          name: "redis",
          host: "clack-svc-my-repo-redis",
          port: 6379,
          image: "redis:7",
          tmpfs: false,
          kind: "run",
        },
      ],
    });
    assert.ok(prompt.includes("TEST SERVICES (already running, fresh and empty"));
    assert.ok(
      prompt.includes('- mysql → host "clack-svc-my-repo-mysql", port 3306 (mysql:8, tmpfs)'),
    );
    assert.ok(prompt.includes('- redis → host "clack-svc-my-repo-redis", port 6379 (redis:7)'));
    assert.ok(prompt.includes("Do not start your own service containers"));
  });

  it("describes shared services with their slot credentials beside run services", () => {
    const prompt = buildTesterSystemPrompt({
      ...makeOpts(),
      services: [
        {
          name: "cache",
          host: "clack-svc-my-repo-cache",
          port: 6379,
          image: "redis:7",
          tmpfs: true,
          kind: "run",
        },
        {
          name: "db",
          host: "clack-svc-shared-mysql",
          port: 3306,
          image: "mysql:8",
          tmpfs: false,
          kind: "shared",
          slotCredentials: { database: "tester_s2", user: "tester_s2", password: "slot-pw-2" },
        },
      ],
    });
    assert.ok(prompt.includes("TEST SERVICES (already running, reachable from this workspace)"));
    const runLine = prompt.split("\n").find((line) => line.startsWith("- cache "));
    assert.ok(runLine?.includes("torn down"));
    const sharedLine = prompt.split("\n").find((line) => line.startsWith("- db "));
    assert.ok(sharedLine?.includes("reset"));
    assert.ok(sharedLine?.includes('database "tester_s2"'));
    assert.ok(sharedLine?.includes('user "tester_s2"'));
    assert.ok(sharedLine?.includes('password "slot-pw-2"'));
    assert.ok(prompt.includes("other databases belong to concurrent runs"));
  });

  it("is byte-identical to the no-services prompt when services are absent or empty", () => {
    const withoutField = buildTesterSystemPrompt(makeOpts());
    const withEmpty = buildTesterSystemPrompt({ ...makeOpts(), services: [] });
    assert.equal(withEmpty, withoutField);
    assert.ok(!withoutField.includes("TEST SERVICES"));
  });
});

describe("TEST DATA section", () => {
  const MODE_LINES = {
    shared: "This run reads and writes the shared baseline database and search index.",
    clone: "This run has its own copy of the baseline database",
    isolated: "This run has its own database and search index, built from this branch.",
  } as const;

  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpBase, { recursive: true });
    resolveInstructionFileMock.mockReturnValue(null);
  });

  for (const mode of ["shared", "clone", "isolated"] as const) {
    it(`states the ${mode} mode line and none of the others`, () => {
      const prompt = buildTesterSystemPrompt({ ...makeOpts(), dataSetup: { mode, env: {} } });
      assert.ok(prompt.includes("TEST DATA (prepared by Clack before this run)"));
      assert.ok(prompt.includes(`Data mode: ${mode}. ${MODE_LINES[mode]}`));
      for (const other of ["shared", "clone", "isolated"] as const) {
        if (other !== mode) assert.ok(!prompt.includes(MODE_LINES[other]));
      }
      assert.ok(prompt.includes("Do NOT run migrations, seeds, fixture loaders"));
    });
  }

  it("exports the environment sorted by key with single-quoted values", () => {
    const prompt = buildTesterSystemPrompt({
      ...makeOpts(),
      dataSetup: {
        mode: "clone",
        env: { ZED: "last", DB_NAME: "tester_s1", ALPHA: "it's here" },
      },
    });
    assert.ok(
      prompt.includes(
        "export ALPHA='it'\\''s here'\nexport DB_NAME='tester_s1'\nexport ZED='last'",
      ),
    );
  });

  it("formatExportBlock quotes an embedded single quote", () => {
    assert.equal(formatExportBlock({ B: "x", A: "a'b" }), "export A='a'\\''b'\nexport B='x'");
  });

  it("omits the DATA SETUP file content when dataSetup is set and keeps it otherwise", () => {
    const setupPath = join(tmpBase, "tester_data_setup_instructions.md");
    writeFileSync(setupPath, "Seed the demo tenant.");
    resolveInstructionFileMock.mockImplementation((filename: string) =>
      filename.endsWith("tester_data_setup_instructions.md") ? setupPath : null,
    );

    const withData = buildTesterSystemPrompt({
      ...makeOpts(),
      dataSetup: { mode: "shared", env: {} },
    });
    assert.ok(!withData.includes("Seed the demo tenant."));
    assert.ok(!withData.includes("DATA SETUP (run after the app boots"));

    const withoutData = buildTesterSystemPrompt(makeOpts());
    assert.ok(withoutData.includes("Seed the demo tenant."));
  });

  it("appears even when no services were provisioned", () => {
    const prompt = buildTesterSystemPrompt({
      ...makeOpts(),
      services: [],
      dataSetup: { mode: "isolated", env: { PORT: "3000" } },
    });
    assert.ok(!prompt.includes("TEST SERVICES"));
    assert.ok(prompt.includes("TEST DATA (prepared by Clack before this run)"));
    assert.ok(prompt.includes("export PORT='3000'"));
  });

  it("comes right after the TEST SERVICES section", () => {
    const prompt = buildTesterSystemPrompt({
      ...makeOpts(),
      services: [
        { name: "db", host: "h", port: 3306, image: "mysql:8", tmpfs: false, kind: "run" },
      ],
      dataSetup: { mode: "shared", env: {} },
    });
    const servicesAt = prompt.indexOf("TEST SERVICES");
    const dataAt = prompt.indexOf("TEST DATA");
    assert.ok(servicesAt >= 0 && dataAt > servicesAt);
  });

  it("is absent without dataSetup", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(!prompt.includes("TEST DATA"));
  });
});

describe("waiting on slow work", () => {
  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpBase, { recursive: true });
    resolveInstructionFileMock.mockReturnValue(null);
  });

  it("carries the Monitor waiting guidance", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes(MONITOR_WAITING_GUIDANCE));
  });

  it("no longer tells Claude to keep its turn open and poll with Bash", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(!prompt.includes("TERMINATES the instant you stop calling tools"));
    assert.ok(!prompt.includes("poll it with Bash inside the open turn"));
  });

  it("health-checks the app with a Monitor", () => {
    const prompt = buildTesterSystemPrompt(makeOpts());
    const step4 = prompt.split("\n").find((line) => line.startsWith("4. Health-check:"));
    assert.ok(step4?.includes("Monitor"));
  });

  it("keeps the guidance alongside repo-specific instruction overrides", () => {
    const instructionsPath = join(tmpBase, "test_instructions.md");
    writeFileSync(instructionsPath, "Always test on staging.");
    resolveInstructionFileMock.mockImplementation((filename: string) =>
      filename.endsWith("test_instructions.md") ? instructionsPath : null,
    );
    const prompt = buildTesterSystemPrompt(makeOpts());
    assert.ok(prompt.includes(MONITOR_WAITING_GUIDANCE));
    assert.ok(prompt.includes("Always test on staging."));
  });
});

describe("buildTesterCorrectivePrompt", () => {
  it("instructs finish-now delivery of both deliverable tools", () => {
    const prompt = buildTesterCorrectivePrompt({ repoName: "my-repo", includeSetupRewrite: false });
    assert.ok(prompt.includes("record_and_upload"));
    assert.ok(prompt.includes("report_status"));
    assert.ok(prompt.includes("Close the browser session"));
    assert.ok(prompt.includes("Nothing will wake you"));
    assert.ok(prompt.includes("Deliver each finished flow that was not delivered yet"));
    assert.ok(prompt.includes("one record_and_upload call per clip"));
    assert.ok(prompt.includes("upload_screenshots"));
    assert.ok(prompt.includes("and a short description of what it shows and the verdict"));
    assert.ok(prompt.includes("Finish with a short wrap-up via report_status"));
  });

  it("includes the setup rewrite step when the entry was not rewritten", () => {
    const prompt = buildTesterCorrectivePrompt({ repoName: "my-repo", includeSetupRewrite: true });
    assert.ok(prompt.includes('"tester-setup:my-repo"'));
    assert.ok(prompt.includes("REPO SETUP MEMORY"));
    assert.ok(prompt.includes("remember tool"));
  });

  it("omits the setup rewrite step when the entry was rewritten mid-run", () => {
    const prompt = buildTesterCorrectivePrompt({ repoName: "my-repo", includeSetupRewrite: false });
    assert.ok(!prompt.includes("tester-setup:my-repo"));
    assert.ok(!prompt.includes("REPO SETUP MEMORY"));
  });
});

describe("buildTesterUserPrompt", () => {
  it("carries the test focus, requester, and branch", () => {
    const prompt = buildTesterUserPrompt(makeOpts());
    assert.ok(prompt.includes("exercise the login flow"));
    assert.ok(prompt.includes("Fiona"));
    assert.ok(prompt.includes("feature/login"));
    assert.ok(prompt.includes("Deliver each flow's clip (record_and_upload)"));
    assert.ok(prompt.includes("upload_screenshots"));
  });
});
