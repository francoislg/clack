import { z } from "zod";

import type { RelaySettings } from "./settings.js";

export interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface DeployDeps {
  /** Runs a command and captures its output. */
  run: (cmd: string, args: readonly string[], opts?: { cwd?: string }) => CommandResult;
  /** Runs a command with its output streamed to the terminal; returns its exit status. */
  runInherit: (cmd: string, args: readonly string[], opts?: { cwd?: string }) => number;
  makeTempDir: () => string;
  removeDir: (path: string) => void;
  log: (line: string) => void;
}

export interface DeployOptions {
  provision: boolean;
  redeploy: boolean;
  dryRun: boolean;
}

export const USAGE = [
  "Usage: scripts/oauth-relay-deploy.sh [--provision] [--redeploy] [--dry-run]",
  "  --provision  create the missing service account, network, subnet and log exclusion first",
  "  --redeploy   deploy even when the relay already runs the committed HEAD",
  "  --dry-run    print what would run and change nothing",
].join("\n");

const BUILD_SHA_LABEL = "clack-build-sha";

export function parseArgs(
  argv: readonly string[],
): DeployOptions | { help: true } | { error: string } {
  const options: DeployOptions = { provision: false, redeploy: false, dryRun: false };
  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--provision") options.provision = true;
    else if (arg === "--redeploy") options.redeploy = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else return { error: `unknown argument: ${arg}` };
  }
  return options;
}

const sinkSchema = z.object({
  exclusions: z.array(z.object({ name: z.string() })).optional(),
});

const serviceSchema = z.object({
  metadata: z.object({ labels: z.record(z.string(), z.string()).optional() }).optional(),
});

interface Ctx {
  settings: RelaySettings;
  options: DeployOptions;
  deps: DeployDeps;
}

function gcloudArgs(ctx: Ctx, args: readonly string[]): string[] {
  return [...args, `--project=${ctx.settings.projectId}`];
}

/** Runs a read-only gcloud command, also in a dry run. */
function gcloudRead(ctx: Ctx, args: readonly string[]): CommandResult {
  return ctx.deps.run("gcloud", gcloudArgs(ctx, args));
}

/**
 * Runs a mutating command (logged instead in a dry run). Returns false, after naming
 * the step, when it fails.
 */
function mutate(
  ctx: Ctx,
  step: string,
  cmd: string,
  args: readonly string[],
  mode: "capture" | "inherit" = "capture",
): boolean {
  if (ctx.options.dryRun) {
    ctx.deps.log(`[dry-run] ${[cmd, ...args].join(" ")}`);
    return true;
  }
  if (mode === "inherit") {
    if (ctx.deps.runInherit(cmd, args) === 0) return true;
    ctx.deps.log(`✗ ${step} failed`);
    return false;
  }
  const result = ctx.deps.run(cmd, args);
  if (result.status === 0) return true;
  ctx.deps.log(`✗ ${step} failed${result.stderr.trim() === "" ? "" : `: ${result.stderr.trim()}`}`);
  return false;
}

function mutateGcloud(ctx: Ctx, step: string, args: readonly string[]): boolean {
  return mutate(ctx, step, "gcloud", [...gcloudArgs(ctx, args), "--quiet"]);
}

interface Piece {
  label: string;
  describe: string[];
  create: string[];
}

function infraPieces(settings: RelaySettings): Piece[] {
  return [
    {
      label: "service account",
      describe: ["iam", "service-accounts", "describe", settings.serviceAccountEmail],
      create: [
        "iam",
        "service-accounts",
        "create",
        settings.serviceAccountName,
        "--display-name=Clack OAuth relay (no roles)",
      ],
    },
    {
      label: "network",
      describe: ["compute", "networks", "describe", settings.network],
      create: ["compute", "networks", "create", settings.network, "--subnet-mode=custom"],
    },
    {
      label: "subnet",
      describe: [
        "compute",
        "networks",
        "subnets",
        "describe",
        settings.subnet,
        `--region=${settings.relayRegion}`,
      ],
      create: [
        "compute",
        "networks",
        "subnets",
        "create",
        settings.subnet,
        `--network=${settings.network}`,
        `--region=${settings.relayRegion}`,
        `--range=${settings.subnetRange}`,
      ],
    },
  ];
}

export function logExclusionFilter(service: string): string {
  return `resource.type="cloud_run_revision" AND resource.labels.service_name="${service}" AND log_id("run.googleapis.com/requests")`;
}

const LOG_EXCLUSION = "log exclusion";

/** Whether the `_Default` sink holds the relay's exclusion; undefined (logged) when it can't be read. */
function hasLogExclusion(ctx: Ctx): boolean | undefined {
  const { settings, deps } = ctx;
  const sink = gcloudRead(ctx, ["logging", "sinks", "describe", "_Default", "--format=json"]);
  if (sink.status !== 0) {
    deps.log(`✗ reading the _Default log sink failed: ${sink.stderr.trim()}`);
    return undefined;
  }
  try {
    const parsed = sinkSchema.parse(JSON.parse(sink.stdout));
    return (parsed.exclusions ?? []).some(
      (exclusion) => exclusion.name === settings.logExclusionName,
    );
  } catch {
    deps.log("✗ the _Default log sink description is not the expected JSON");
    return undefined;
  }
}

function ensureLogExclusion(ctx: Ctx): boolean {
  const { settings, deps } = ctx;
  const present = hasLogExclusion(ctx);
  if (present === undefined) return false;
  if (present) {
    deps.log(`✓ ${LOG_EXCLUSION} present`);
    return true;
  }
  deps.log(`+ creating ${LOG_EXCLUSION}`);
  return mutateGcloud(ctx, `creating the ${LOG_EXCLUSION}`, [
    "logging",
    "sinks",
    "update",
    "_Default",
    `--add-exclusion=name=${settings.logExclusionName},filter=${logExclusionFilter(settings.service)}`,
  ]);
}

function provision(ctx: Ctx): boolean {
  for (const piece of infraPieces(ctx.settings)) {
    if (gcloudRead(ctx, piece.describe).status === 0) {
      ctx.deps.log(`✓ ${piece.label} present`);
      continue;
    }
    ctx.deps.log(`+ creating ${piece.label}`);
    if (!mutateGcloud(ctx, `creating the ${piece.label}`, piece.create)) return false;
  }
  return ensureLogExclusion(ctx);
}

/** The provisioned pieces that are missing; undefined (logged) when the log sink can't be read. */
function missingInfra(ctx: Ctx): string[] | undefined {
  const missing = infraPieces(ctx.settings)
    .filter((piece) => gcloudRead(ctx, piece.describe).status !== 0)
    .map((piece) => piece.label);
  const exclusion = hasLogExclusion(ctx);
  if (exclusion === undefined) return undefined;
  return exclusion ? missing : [...missing, LOG_EXCLUSION];
}

function deployedSha(ctx: Ctx): string | undefined {
  const { settings } = ctx;
  const result = gcloudRead(ctx, [
    "run",
    "services",
    "describe",
    settings.service,
    `--region=${settings.relayRegion}`,
    "--format=json",
  ]);
  if (result.status !== 0) return undefined;
  try {
    return serviceSchema.parse(JSON.parse(result.stdout)).metadata?.labels?.[BUILD_SHA_LABEL];
  } catch {
    return undefined;
  }
}

export function deployArgs(settings: RelaySettings, image: string, sha: string): string[] {
  return [
    "run",
    "deploy",
    settings.service,
    `--region=${settings.relayRegion}`,
    `--image=${image}`,
    `--service-account=${settings.serviceAccountEmail}`,
    "--no-invoker-iam-check",
    "--ingress=all",
    `--network=${settings.network}`,
    `--subnet=${settings.subnet}`,
    "--vpc-egress=all-traffic",
    "--execution-environment=gen2",
    "--cpu=1",
    "--memory=512Mi",
    "--max-instances=1",
    "--min-instances=0",
    "--concurrency=20",
    "--timeout=10",
    "--port=8080",
    `--labels=${BUILD_SHA_LABEL}=${sha}`,
    `--set-env-vars=OAUTH_RELAY_SECRET_SHA256=${settings.secretSha256},OAUTH_RELAY_SLACK_TEAM_ID=${settings.slackTeamId},OAUTH_RELAY_SLACK_APP_ID=${settings.slackAppId}`,
    `--project=${settings.projectId}`,
    "--quiet",
  ];
}

/** Builds and pushes the image from `dir`; returns `<imageRepo>@sha256:<digest>`, or undefined on failure. */
function buildAndPush(ctx: Ctx, dir: string, sha: string): string | undefined {
  const { settings, deps, options } = ctx;
  const tag = `${settings.imageRepo}:${sha}`;
  if (
    !mutate(ctx, "extracting the committed tree", "sh", [
      "-c",
      'git archive HEAD | tar -x -C "$1"',
      "sh",
      dir,
    ])
  ) {
    return undefined;
  }
  if (
    !mutateGcloud(ctx, "configuring docker for Artifact Registry", [
      "auth",
      "configure-docker",
      `${settings.arRegion}-docker.pkg.dev`,
    ])
  ) {
    return undefined;
  }
  const build = [
    "build",
    "--target",
    "oauth-relay",
    "--platform",
    "linux/amd64",
    "--build-arg",
    `BUILD_SHA=${sha}`,
    "-t",
    tag,
    dir,
  ];
  if (!mutate(ctx, "docker build", "docker", build, "inherit")) return undefined;
  if (!mutate(ctx, "docker push", "docker", ["push", tag], "inherit")) return undefined;
  if (options.dryRun) return `${settings.imageRepo}@sha256:<digest>`;
  const inspect = deps.run("docker", ["inspect", "--format={{index .RepoDigests 0}}", tag]);
  const digestRef = inspect.stdout.trim();
  const expected = new RegExp(`^${escapeRegExp(settings.imageRepo)}@sha256:[0-9a-f]{64}$`);
  if (inspect.status !== 0 || !expected.test(digestRef)) {
    deps.log(`✗ reading the pushed image digest failed (got "${digestRef}")`);
    return undefined;
  }
  return digestRef;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function deployRelay(
  settings: RelaySettings,
  options: DeployOptions,
  deps: DeployDeps,
): Promise<number> {
  const ctx: Ctx = { settings, options, deps };

  if (options.provision) {
    if (!provision(ctx)) return 1;
  } else {
    const missing = missingInfra(ctx);
    if (missing === undefined) return 1;
    if (missing.length > 0) {
      deps.log(
        `✗ Missing ${missing.join(", ")}. Run scripts/oauth-relay-deploy.sh --provision to create them.`,
      );
      return 1;
    }
  }

  const head = deps.run("git", ["rev-parse", "HEAD"]);
  const sha = head.stdout.trim();
  if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(sha)) {
    deps.log(`✗ reading the committed HEAD failed: ${head.stderr.trim()}`);
    return 1;
  }
  if (deployedSha(ctx) === sha && !options.redeploy) {
    deps.log(`The relay already runs ${sha.slice(0, 7)}; pass --redeploy to deploy it again.`);
    return 1;
  }

  const dir = options.dryRun ? "<temp dir>" : deps.makeTempDir();
  let image: string | undefined;
  try {
    image = buildAndPush(ctx, dir, sha);
  } finally {
    if (!options.dryRun) deps.removeDir(dir);
  }
  if (image === undefined) return 1;

  if (!mutate(ctx, "gcloud run deploy", "gcloud", deployArgs(settings, image, sha), "inherit")) {
    return 1;
  }

  if (options.dryRun) {
    deps.log("Register this redirect URI with each provider: <service url>/callback");
    return 0;
  }
  const url = gcloudRead(ctx, [
    "run",
    "services",
    "describe",
    settings.service,
    `--region=${settings.relayRegion}`,
    "--format=value(status.url)",
  ]);
  if (url.status !== 0 || url.stdout.trim() === "") {
    deps.log(`✗ reading the service URL failed: ${url.stderr.trim()}`);
    return 1;
  }
  deps.log(`Register this redirect URI with each provider: ${url.stdout.trim()}/callback`);
  return 0;
}
