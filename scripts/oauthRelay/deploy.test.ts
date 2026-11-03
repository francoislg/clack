import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  deployRelay,
  logExclusionFilter,
  parseArgs,
  type CommandResult,
  type DeployDeps,
  type DeployOptions,
} from "./deploy.js";
import type { RelaySettings } from "./settings.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const OLD_SHA = "fedcba9876543210fedcba9876543210fedcba98";
const DIGEST = `sha256:${"b".repeat(64)}`;
const TEMP = "/scratch/oauth-relay-1";

const settings: RelaySettings = {
  projectId: "example-project",
  arRegion: "region-one1",
  arRepo: "clack",
  relayRegion: "region-two2",
  service: "clack-oauth-relay",
  serviceAccountName: "clack-oauth-relay",
  serviceAccountEmail: "clack-oauth-relay@example-project.iam.gserviceaccount.com",
  network: "clack-oauth-relay",
  subnet: "clack-oauth-relay-subnet",
  subnetRange: "192.0.2.0/26",
  secretSha256: "c".repeat(64),
  slackTeamId: "T0123456789",
  slackAppId: "A0123456789",
  imageRepo: "region-one1-docker.pkg.dev/example-project/clack/clack-oauth-relay",
  logExclusionName: "clack-oauth-relay-requests",
};
const IMAGE = `${settings.imageRepo}@${DIGEST}`;

interface World {
  present: Set<string>;
  exclusions: string[];
  /** `_Default` sink describe output: readable JSON, a failed read, or non-JSON. */
  sink: "ok" | "unreadable" | "malformed";
  deployedSha: string | undefined;
  /** What `docker inspect` prints for the pushed tag. */
  inspected: string;
  /** Any command whose `cmd args` line contains one of these fails. */
  failing: Set<string>;
}

const ok = (stdout = ""): CommandResult => ({ status: 0, stdout, stderr: "" });
const missing: CommandResult = { status: 1, stdout: "", stderr: "NOT_FOUND" };
const failed: CommandResult = { status: 1, stdout: "", stderr: "boom" };

const fails = (world: World, cmd: string, args: readonly string[]): boolean => {
  const line = [cmd, ...args].join(" ");
  return [...world.failing].some((fragment) => line.includes(fragment));
};

function respond(world: World, cmd: string, args: readonly string[]): CommandResult {
  if (fails(world, cmd, args)) return failed;
  if (cmd === "git") return ok(`${SHA}\n`);
  if (cmd === "docker") return ok(args[0] === "inspect" ? `${world.inspected}\n` : "");
  if (cmd === "sh") return ok();
  const joined = args.join(" ");
  if (!joined.includes("describe")) return ok();
  if (joined.startsWith("iam service-accounts describe"))
    return world.present.has("sa") ? ok() : missing;
  if (joined.startsWith("compute networks subnets describe"))
    return world.present.has("subnet") ? ok() : missing;
  if (joined.startsWith("compute networks describe"))
    return world.present.has("network") ? ok() : missing;
  if (joined.startsWith("logging sinks describe")) {
    if (world.sink === "unreadable") return failed;
    if (world.sink === "malformed") return ok("not json");
    return ok(JSON.stringify({ exclusions: world.exclusions.map((name) => ({ name })) }));
  }
  if (joined.includes("--format=json")) {
    return world.deployedSha === undefined
      ? missing
      : ok(JSON.stringify({ metadata: { labels: { "clack-build-sha": world.deployedSha } } }));
  }
  if (joined.includes("--format=value(status.url)")) return ok("https://relay.example.com\n");
  return missing;
}

interface Harness {
  deps: DeployDeps;
  run: ReturnType<typeof vi.fn<DeployDeps["run"]>>;
  runInherit: ReturnType<typeof vi.fn<DeployDeps["runInherit"]>>;
  removeDir: ReturnType<typeof vi.fn<DeployDeps["removeDir"]>>;
  log: ReturnType<typeof vi.fn<DeployDeps["log"]>>;
  world: World;
}

let h: Harness;

beforeEach(() => {
  const world: World = {
    present: new Set(["sa", "network", "subnet"]),
    exclusions: [settings.logExclusionName],
    sink: "ok",
    deployedSha: OLD_SHA,
    inspected: IMAGE,
    failing: new Set(),
  };
  const run = vi.fn<DeployDeps["run"]>((cmd, args) => respond(world, cmd, args));
  const runInherit = vi.fn<DeployDeps["runInherit"]>((cmd, args) =>
    fails(world, cmd, args) ? 1 : 0,
  );
  const removeDir = vi.fn<DeployDeps["removeDir"]>();
  const log = vi.fn<DeployDeps["log"]>();
  h = {
    deps: { run, runInherit, makeTempDir: vi.fn(() => TEMP), removeDir, log },
    run,
    runInherit,
    removeDir,
    log,
    world,
  };
});

const opts = (overrides: Partial<DeployOptions> = {}): DeployOptions => ({
  provision: false,
  redeploy: false,
  dryRun: false,
  ...overrides,
});

const runArgs = (): string[] => h.run.mock.calls.map(([cmd, args]) => [cmd, ...args].join(" "));
const allArgs = (): string[] => [
  ...runArgs(),
  ...h.runInherit.mock.calls.map(([cmd, args]) => [cmd, ...args].join(" ")),
];
const logs = (): string => h.log.mock.calls.map(([line]) => line).join("\n");
const isMutating = (line: string): boolean =>
  / (create|update|configure-docker|deploy) /.test(` ${line} `) ||
  line.startsWith("sh ") ||
  line.startsWith("docker build") ||
  line.startsWith("docker push");

describe("deployRelay provisioning", () => {
  it("creates nothing when every piece exists", async () => {
    expect(await deployRelay(settings, opts({ provision: true }), h.deps)).toBe(0);
    const provisionCalls = runArgs().filter(
      (line) =>
        line.startsWith("gcloud iam") ||
        line.startsWith("gcloud compute") ||
        line.startsWith("gcloud logging"),
    );
    expect(provisionCalls.every((line) => line.includes(" describe "))).toBe(true);
    expect(logs()).toContain("✓ service account present");
    expect(logs()).toContain("✓ log exclusion present");
    expect(logs()).not.toContain("+ creating");
  });

  it("creates the four pieces on a fresh project, and no router, NAT or IAM binding", async () => {
    h.world.present.clear();
    h.world.exclusions = [];
    expect(await deployRelay(settings, opts({ provision: true }), h.deps)).toBe(0);
    const p = "--project=example-project";
    expect(runArgs()).toEqual(
      expect.arrayContaining([
        `gcloud iam service-accounts create clack-oauth-relay --display-name=Clack OAuth relay (no roles) ${p} --quiet`,
        `gcloud compute networks create clack-oauth-relay --subnet-mode=custom ${p} --quiet`,
        `gcloud compute networks subnets create clack-oauth-relay-subnet --network=clack-oauth-relay --region=region-two2 --range=192.0.2.0/26 ${p} --quiet`,
        `gcloud logging sinks update _Default --add-exclusion=name=clack-oauth-relay-requests,filter=${logExclusionFilter("clack-oauth-relay")} ${p} --quiet`,
      ]),
    );
    expect(allArgs().filter((line) => / (routers|nat|add-iam-policy-binding)/.test(line))).toEqual(
      [],
    );
  });

  it("stops at the first piece it fails to create, before the log exclusion and the build", async () => {
    h.world.present.clear();
    h.world.failing.add("networks create");
    expect(await deployRelay(settings, opts({ provision: true }), h.deps)).toBe(1);
    expect(logs()).toContain("✗ creating the network failed: boom");
    expect(runArgs().some((line) => line.includes("subnets create"))).toBe(false);
    expect(runArgs().some((line) => line.includes("logging sinks"))).toBe(false);
    expect(runArgs().some((line) => line.startsWith("git"))).toBe(false);
    expect(h.runInherit).not.toHaveBeenCalled();
  });

  it("stops when the log sink can't be read", async () => {
    h.world.sink = "unreadable";
    expect(await deployRelay(settings, opts({ provision: true }), h.deps)).toBe(1);
    expect(logs()).toContain("✗ reading the _Default log sink failed: boom");
    expect(runArgs().some((line) => line.includes("sinks update"))).toBe(false);
    expect(h.runInherit).not.toHaveBeenCalled();
  });

  it("stops when the log sink description is not JSON", async () => {
    h.world.sink = "malformed";
    expect(await deployRelay(settings, opts({ provision: true }), h.deps)).toBe(1);
    expect(logs()).toContain("✗ the _Default log sink description is not the expected JSON");
    expect(h.runInherit).not.toHaveBeenCalled();
  });
});

describe("deployRelay without --provision", () => {
  it("stops before building when the network is missing", async () => {
    h.world.present.delete("network");
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("--provision");
    expect(logs()).toContain("network");
    expect(h.runInherit).not.toHaveBeenCalled();
    expect(runArgs().some((line) => line.startsWith("git"))).toBe(false);
  });

  it("stops before building when the log exclusion is missing", async () => {
    h.world.exclusions = [];
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain(
      "✗ Missing log exclusion. Run scripts/oauth-relay-deploy.sh --provision",
    );
    expect(runArgs().some((line) => line.includes("sinks update"))).toBe(false);
    expect(h.runInherit).not.toHaveBeenCalled();
  });

  it("stops before building when the log sink can't be read", async () => {
    h.world.sink = "unreadable";
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("✗ reading the _Default log sink failed");
    expect(runArgs().some((line) => line.startsWith("git"))).toBe(false);
    expect(h.runInherit).not.toHaveBeenCalled();
  });
});

describe("deployRelay build and deploy", () => {
  it("refuses to redeploy the running commit without --redeploy", async () => {
    h.world.deployedSha = SHA;
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("0123456");
    expect(logs()).toContain("--redeploy");
    expect(h.runInherit).not.toHaveBeenCalled();
    expect(h.deps.makeTempDir).not.toHaveBeenCalled();
  });

  it("deploys the running commit again with --redeploy", async () => {
    h.world.deployedSha = SHA;
    expect(await deployRelay(settings, opts({ redeploy: true }), h.deps)).toBe(0);
    expect(h.runInherit).toHaveBeenCalledWith("gcloud", expect.arrayContaining(["run", "deploy"]));
  });

  it("builds from an archive of HEAD and deploys by digest with the exact flags", async () => {
    expect(await deployRelay(settings, opts(), h.deps)).toBe(0);
    expect(h.run).toHaveBeenCalledWith("sh", [
      "-c",
      'git archive HEAD | tar -x -C "$1"',
      "sh",
      TEMP,
    ]);
    expect(h.runInherit).toHaveBeenCalledWith("docker", [
      "build",
      "--target",
      "oauth-relay",
      "--platform",
      "linux/amd64",
      "--build-arg",
      `BUILD_SHA=${SHA}`,
      "-t",
      `${settings.imageRepo}:${SHA}`,
      TEMP,
    ]);
    expect(h.runInherit).toHaveBeenCalledWith("docker", ["push", `${settings.imageRepo}:${SHA}`]);
    expect(h.runInherit).toHaveBeenLastCalledWith("gcloud", [
      "run",
      "deploy",
      "clack-oauth-relay",
      "--region=region-two2",
      `--image=${IMAGE}`,
      "--service-account=clack-oauth-relay@example-project.iam.gserviceaccount.com",
      "--no-invoker-iam-check",
      "--ingress=all",
      "--network=clack-oauth-relay",
      "--subnet=clack-oauth-relay-subnet",
      "--vpc-egress=all-traffic",
      "--execution-environment=gen2",
      "--cpu=1",
      "--memory=512Mi",
      "--max-instances=1",
      "--min-instances=0",
      "--concurrency=20",
      "--timeout=10",
      "--port=8080",
      `--labels=clack-build-sha=${SHA}`,
      `--set-env-vars=OAUTH_RELAY_SECRET_SHA256=${"c".repeat(64)},OAUTH_RELAY_SLACK_TEAM_ID=T0123456789,OAUTH_RELAY_SLACK_APP_ID=A0123456789`,
      "--project=example-project",
      "--quiet",
    ]);
    expect(h.removeDir).toHaveBeenCalledWith(TEMP);
    expect(logs()).toContain(
      "Register this redirect URI with each provider: https://relay.example.com/callback",
    );
  });

  it("removes the temp dir and returns 1 when the build fails", async () => {
    h.world.failing.add("docker build");
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(h.removeDir).toHaveBeenCalledWith(TEMP);
    expect(logs()).toContain("docker build failed");
    expect(h.runInherit).not.toHaveBeenCalledWith("gcloud", expect.anything());
  });

  it("stops before building when docker can't be configured for Artifact Registry", async () => {
    h.world.failing.add("configure-docker");
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("✗ configuring docker for Artifact Registry failed: boom");
    expect(h.runInherit).not.toHaveBeenCalled();
    expect(h.removeDir).toHaveBeenCalledWith(TEMP);
  });

  it("refuses to deploy an image whose pushed digest isn't from the relay repository", async () => {
    h.world.inspected = `elsewhere.example/clack-oauth-relay@${DIGEST}`;
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("✗ reading the pushed image digest failed");
    expect(h.runInherit).not.toHaveBeenCalledWith("gcloud", expect.anything());
    expect(h.removeDir).toHaveBeenCalledWith(TEMP);
  });

  it("refuses when docker inspect fails", async () => {
    h.world.failing.add("docker inspect");
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("✗ reading the pushed image digest failed");
    expect(h.runInherit).not.toHaveBeenCalledWith("gcloud", expect.anything());
  });

  it("returns 1 and prints no callback URL when gcloud run deploy fails", async () => {
    h.world.failing.add("run deploy");
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("✗ gcloud run deploy failed");
    expect(logs()).not.toContain("Register this redirect URI");
  });

  it("returns 1 when the service URL can't be read after the deploy", async () => {
    h.world.failing.add("status.url");
    expect(await deployRelay(settings, opts(), h.deps)).toBe(1);
    expect(logs()).toContain("✗ reading the service URL failed: boom");
    expect(logs()).not.toContain("Register this redirect URI");
  });

  it("runs no mutating command in a dry run", async () => {
    h.world.present.clear();
    h.world.exclusions = [];
    expect(await deployRelay(settings, opts({ provision: true, dryRun: true }), h.deps)).toBe(0);
    expect(h.runInherit).not.toHaveBeenCalled();
    expect(runArgs().filter(isMutating)).toEqual([]);
    expect(h.deps.makeTempDir).not.toHaveBeenCalled();
    expect(logs()).toContain("[dry-run] gcloud iam service-accounts create");
    expect(logs()).toContain("[dry-run] docker build");
    expect(logs()).toContain("[dry-run] gcloud run deploy");
  });
});

describe("parseArgs", () => {
  it("parses the flags", () => {
    expect(parseArgs(["--provision", "--redeploy", "--dry-run"])).toEqual({
      provision: true,
      redeploy: true,
      dryRun: true,
    });
    expect(parseArgs(["--help"])).toEqual({ help: true });
  });

  it("rejects an unknown flag", () => {
    expect(parseArgs(["--force"])).toEqual({ error: "unknown argument: --force" });
  });
});
