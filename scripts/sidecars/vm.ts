import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { getSidecarsPath, loadSidecars } from "../../src/sidecars/config.js";
import { sidecarContainerName, sidecarNetworkName } from "../../src/sidecars/names.js";
import type { SidecarsFile } from "../../src/sidecars/schema.js";
import { errorMessage } from "../../src/errors.js";
import { shellQuote } from "../gceSync/shell.js";
import { runSsh, vmTargetFromEnv } from "../gceSync/vm.js";
import { parseContainers, parseNetworks } from "./gather.js";
import {
  HEALTH_POLL_MS,
  HEALTH_TIMEOUT_MS,
  RUNNING_POLLS_WITHOUT_HEALTHCHECK,
  STATUS_FORMAT,
} from "./local.js";
import { planSidecars, type ObservedState, type SidecarAction } from "./plan.js";
import { filesHash, listFilesRecursive, proxyImageHash, proxyImageTag } from "./proxyImage.js";
import { entryFileContent, renderAction } from "./render.js";

export interface VmRunnerDeps {
  /** Runs `command` on the VM; resolves with its stdout, rejects on a non-zero exit. */
  ssh: (command: string, input?: string) => Promise<string>;
  /** Rejects on a non-zero exit. */
  gcloud: (argv: string[]) => Promise<{ stdout: string }>;
  /** Paths of every file under `dir`, recursively, each prefixed with `dir`. */
  listFiles: (dir: string) => string[];
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
  /** Writes `content` to a new temporary file and returns its path. */
  writeTempFile: (content: string) => string;
  /** Removes a file returned by `writeTempFile`, with its folder. */
  removeTempFile: (path: string) => void;
  randomHex: (bytes: number) => string;
  log: (line: string) => void;
  env: NodeJS.ProcessEnv;
}

export interface ImageBuild {
  ref: string;
  context: string;
  target?: string;
}

export interface VmImages {
  images: Record<string, string>;
  builds: ImageBuild[];
}

export interface GatherPaths {
  secretsDir: string;
  secureDir: string;
  /** "<sidecar>/<credential>" keys. */
  credentials: string[];
  names: string[];
}

export interface ApplyScriptInput {
  /** Every image ref the listed sidecars run. */
  imageRefs: string[];
  secretsDir: string;
  secureDir: string;
  /** `uid:gid`. */
  runAs: string;
  memoryMb: number;
  actions: SidecarAction[];
  /** Sidecar name → token, covering every listed sidecar. */
  tokens: Record<string, string | undefined>;
  /** Names whose token is created by this script. */
  newTokens: string[];
  /** Every listed sidecar, sorted. */
  names: string[];
  unchanged: string[];
}

const USAGE = "usage: scripts/sidecars/vm.ts <networks|check|apply>";
const HEALTH_POLLS = HEALTH_TIMEOUT_MS / HEALTH_POLL_MS;
const MARKERS = ["__PS__", "__NET__", "__CRED__", "__TOKENS__"] as const;

function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export function resolveVmImages(
  sidecars: SidecarsFile,
  base: string,
  proxyHash: string,
  customHashes: Record<string, string>,
  buildDir: string,
): VmImages {
  const images: Record<string, string> = {};
  const builds = new Map<string, ImageBuild>();
  for (const [name, entry] of Object.entries(sidecars)) {
    if (entry.kind !== "custom") {
      const ref = `${base}/clack:${proxyImageTag(proxyHash)}`;
      images[name] = ref;
      builds.set(ref, { ref, context: buildDir, target: "sidecar-proxy" });
    } else if (entry.image !== undefined) {
      images[name] = entry.image;
    } else if (entry.build !== undefined) {
      const hash = customHashes[name];
      if (hash === undefined) throw new Error(`no build hash for sidecar ${name}`);
      const ref = `${base}/${sidecarContainerName(name)}:${hash.slice(0, 16)}`;
      images[name] = ref;
      builds.set(ref, { ref, context: `data/sidecars/${entry.build}` });
    }
  }
  return { images, builds: [...builds.values()] };
}

export function gatherCommand(paths: GatherPaths): string {
  const lines = [
    `echo ${MARKERS[0]}`,
    "docker ps -a --filter name=^clack-sc- --format '{{json .}}'",
    `echo ${MARKERS[1]}`,
    "docker network ls --filter name=^clack-sc- --format '{{.Name}}'",
    `echo ${MARKERS[2]}`,
    ...paths.credentials.map(
      (key) =>
        `echo "${key} $(sudo sha256sum ${shellQuote(`${paths.secretsDir}/${key}`)} 2>/dev/null | cut -d' ' -f1)"`,
    ),
    `echo ${MARKERS[3]}`,
    ...paths.names.map(
      (name) =>
        `echo "${name} $(sudo cat ${shellQuote(`${paths.secureDir}/sidecar-tokens/${name}`)} 2>/dev/null)"`,
    ),
  ];
  return lines.join("; ");
}

function parseKeyValues(lines: string[]): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const space = trimmed.indexOf(" ");
    const key = space < 0 ? trimmed : trimmed.slice(0, space);
    const value = space < 0 ? "" : trimmed.slice(space + 1).trim();
    result[key] = value === "" ? undefined : value;
  }
  return result;
}

export function parseGatherOutput(output: string): ObservedState {
  const sections = new Map<string, string[]>(MARKERS.map((marker) => [marker, []]));
  let current: string[] | undefined;
  for (const line of output.split("\n")) {
    const section = sections.get(line.trim());
    if (section !== undefined) {
      current = section;
    } else if (current !== undefined) {
      current.push(line);
    }
  }
  const lines = (marker: (typeof MARKERS)[number]): string[] => sections.get(marker) ?? [];
  return {
    containers: parseContainers(lines("__PS__").join("\n")),
    networks: parseNetworks(lines("__NET__").join("\n")),
    credentialHashes: parseKeyValues(lines("__CRED__")),
    tokens: parseKeyValues(lines("__TOKENS__")),
  };
}

function healthFunction(): string[] {
  return [
    "wait_healthy() {",
    "  local polls=0 running=0 status",
    `  while [ "$polls" -lt ${HEALTH_POLLS} ]; do`,
    `    status=$(docker inspect -f ${shellQuote(STATUS_FORMAT)} "$1" 2>/dev/null || true)`,
    '    if [ "$status" = healthy ]; then return 0; fi',
    '    if [ "$status" = running ]; then running=$((running + 1)); else running=0; fi',
    `    if [ "$running" -ge ${RUNNING_POLLS_WITHOUT_HEALTHCHECK} ]; then return 0; fi`,
    "    polls=$((polls + 1))",
    `    sleep ${HEALTH_POLL_MS / 1000}`,
    "  done",
    "  return 1",
    "}",
  ];
}

export function applyScript(input: ApplyScriptInput): string {
  const { secretsDir, secureDir, runAs } = input;
  const [uid, gid] = runAs.split(":");
  const tokenDir = `${secureDir}/sidecar-tokens`;
  const entryDir = `${secretsDir}/.entries`;
  const tokenOf = (name: string): string => {
    const token = input.tokens[name];
    if (token === undefined) throw new Error(`no token for sidecar ${name}`);
    return token;
  };
  const ctx = {
    secretsDir,
    tokenDir,
    entryDir,
    mode: "vm" as const,
    memoryMb: input.memoryMb,
    runAs,
  };
  const recreates = input.actions.filter(
    (action): action is Extract<SidecarAction, { kind: "recreate" }> => action.kind === "recreate",
  );

  const lines = ["set -euo pipefail"];
  for (const ref of [...new Set(input.imageRefs)].sort()) {
    const quoted = shellQuote(ref);
    lines.push(`docker image inspect ${quoted} >/dev/null 2>&1 || docker pull ${quoted}`);
  }
  lines.push(
    `sudo install -d -m 0700 -o ${shellQuote(uid)} -g ${shellQuote(gid ?? uid)} ${shellQuote(tokenDir)}`,
    `sudo install -d -m 0755 ${shellQuote(entryDir)}`,
  );
  for (const name of input.newTokens) {
    const path = shellQuote(`${tokenDir}/${name}`);
    lines.push(
      `(umask 077; printf '%s\\n' ${shellQuote(tokenOf(name))} | sudo tee ${path} >/dev/null)`,
      `sudo chmod 0600 ${path}`,
      `sudo chown ${shellQuote(runAs)} ${path}`,
    );
  }
  for (const action of recreates) {
    const path = shellQuote(`${entryDir}/${action.name}.json`);
    const content = Buffer.from(entryFileContent(action.name, action.entry)).toString("base64");
    lines.push(
      `base64 -d <<'EOF' | sudo tee ${path} >/dev/null`,
      content,
      "EOF",
      `sudo chmod 0644 ${path}`,
    );
    if (action.entry.credential !== undefined) {
      const dir = shellQuote(`${secretsDir}/${action.name}`);
      lines.push(`sudo chown -R ${shellQuote(runAs)} ${dir}`, `sudo chmod 0700 ${dir}`);
    }
  }
  for (const action of input.actions) {
    for (const step of renderAction(action, ctx, tokenOf)) {
      lines.push(`docker ${step.argv.map(shellQuote).join(" ")}`);
    }
  }
  lines.push(...healthFunction());
  for (const name of input.names) {
    const container = sidecarContainerName(name);
    const failure = `Sidecar ${name} is not healthy after ${HEALTH_TIMEOUT_MS / 1000}s; see: docker logs ${container}`;
    lines.push(
      `wait_healthy ${shellQuote(container)} || { echo ${shellQuote(failure)} >&2; exit 3; }`,
    );
  }
  lines.push(`echo ${shellQuote(`✓ ${input.names.length} sidecar(s) running`)}`);
  if (input.unchanged.length > 0) {
    lines.push(
      `echo ${shellQuote(`sidecar unchanged — left running: ${input.unchanged.join(", ")}`)}`,
    );
  }
  if (recreates.length > 0) {
    lines.push(
      `echo ${shellQuote(`sidecar (re)created: ${recreates.map((a) => a.name).join(", ")}`)}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function requireEnv(env: NodeJS.ProcessEnv, names: string[]): Record<string, string> {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of names) {
    const value = env[name];
    if (value === undefined || value === "") missing.push(name);
    else values[name] = value;
  }
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(", ")}`);
  }
  return values;
}

function runNetworks(deps: VmRunnerDeps, sidecars: SidecarsFile): number {
  for (const name of Object.keys(sidecars).sort()) deps.log(sidecarNetworkName(name));
  return 0;
}

async function runCheck(deps: VmRunnerDeps): Promise<number> {
  const localPath = getSidecarsPath();
  const local = deps.exists(localPath) ? sha256(deps.readFile(localPath)) : "absent";
  const remotePath = `${vmTargetFromEnv(deps.env).mount}/data/sidecars.json`;
  const output = await deps.ssh(
    `sudo sha256sum ${shellQuote(remotePath)} 2>/dev/null | cut -d' ' -f1 || true`,
  );
  const remote = output.trim() === "" ? "absent" : output.trim();
  if (local === remote) return 0;
  deps.log(
    "data/sidecars.json differs from the VM copy; run scripts/gce-push.sh (local change) or scripts/gce-pull.sh (VM change) first",
  );
  return 2;
}

function proxyHashFrom(deps: VmRunnerDeps, buildDir: string): string {
  return proxyImageHash({
    listFiles: (dir) => deps.listFiles(join(buildDir, dir)).map((path) => relative(buildDir, path)),
    readFile: (path) => deps.readFile(join(buildDir, path)),
  });
}

async function imageInRegistry(deps: VmRunnerDeps, ref: string, project: string): Promise<boolean> {
  try {
    await deps.gcloud(["artifacts", "docker", "images", "describe", ref, `--project=${project}`]);
    return true;
  } catch {
    return false;
  }
}

async function ensureBuilt(deps: VmRunnerDeps, build: ImageBuild, project: string): Promise<void> {
  if (await imageInRegistry(deps, build.ref, project)) return;
  deps.log(`building ${build.ref}`);
  const config = {
    steps: [
      {
        name: "gcr.io/cloud-builders/docker",
        args: [
          "build",
          ...(build.target === undefined ? [] : ["--target", build.target]),
          "-t",
          build.ref,
          ".",
        ],
      },
    ],
    images: [build.ref],
  };
  const configPath = deps.writeTempFile(JSON.stringify(config, null, 2));
  try {
    await deps.gcloud([
      "builds",
      "submit",
      build.context,
      `--config=${configPath}`,
      `--project=${project}`,
      "--quiet",
    ]);
  } finally {
    deps.removeTempFile(configPath);
  }
}

async function runApply(deps: VmRunnerDeps, sidecars: SidecarsFile): Promise<number> {
  const names = Object.keys(sidecars).sort();
  const env = requireEnv(deps.env, [
    "GCE_PROJECT",
    "SIDECAR_IMAGE_BASE",
    "BUILD_DIR",
    "GCE_SECURE_HOST_DIR",
    "CONTAINER_UID_GID",
    "SIDECAR_PROXY_MEM_MB",
    ...(names.length > 0 ? ["GCE_SIDECAR_SECRETS_HOST_DIR"] : []),
  ]);
  const memoryMb = Number(env.SIDECAR_PROXY_MEM_MB);
  if (!Number.isInteger(memoryMb) || memoryMb <= 0) {
    throw new Error("SIDECAR_PROXY_MEM_MB must be a positive integer");
  }
  const buildDir = env.BUILD_DIR;
  const secretsDir = env.GCE_SIDECAR_SECRETS_HOST_DIR ?? "";
  const secureDir = env.GCE_SECURE_HOST_DIR;

  let images: Record<string, string> = {};
  if (names.length > 0) {
    const needsProxy = names.some((name) => sidecars[name].kind !== "custom");
    const customHashes: Record<string, string> = {};
    for (const name of names) {
      const entry = sidecars[name];
      if (entry.kind === "custom" && entry.build !== undefined) {
        customHashes[name] = filesHash(
          deps.listFiles(`data/sidecars/${entry.build}`),
          deps.readFile,
        );
      }
    }
    const proxyHash = needsProxy ? proxyHashFrom(deps, buildDir) : "";
    const resolved = resolveVmImages(
      sidecars,
      env.SIDECAR_IMAGE_BASE,
      proxyHash,
      customHashes,
      buildDir,
    );
    for (const build of resolved.builds) {
      await ensureBuilt(deps, build, env.GCE_PROJECT);
    }
    images = resolved.images;
  }

  const credentials = names.flatMap((name) => {
    const credential = sidecars[name].credential;
    return credential === undefined ? [] : [`${name}/${credential}`];
  });
  const observed = parseGatherOutput(
    await deps.ssh(gatherCommand({ secretsDir, secureDir, credentials, names })),
  );
  const plan = planSidecars({ sidecars, images, observed });
  if (!plan.ok) {
    deps.log(`Missing credential files under ${secretsDir}: ${plan.missingCredentials.join(", ")}`);
    return 1;
  }

  const tokens = { ...observed.tokens };
  const newTokens: string[] = [];
  for (const action of plan.actions) {
    if (action.kind === "createToken") {
      tokens[action.name] = deps.randomHex(16);
      newTokens.push(action.name);
    }
  }

  const script = applyScript({
    imageRefs: Object.values(images),
    secretsDir,
    secureDir,
    runAs: env.CONTAINER_UID_GID,
    memoryMb,
    actions: plan.actions,
    tokens,
    newTokens,
    names,
    unchanged: plan.unchanged,
  });
  let output: string;
  try {
    // As the SSH user: its docker config holds the Artifact Registry credential helper.
    output = await deps.ssh("bash -s", script);
  } catch (error) {
    deps.log(errorMessage(error));
    return 1;
  }
  for (const line of output.split("\n")) {
    if (line !== "") deps.log(line);
  }
  return 0;
}

export async function runVmSidecars(subcommand: string, deps: VmRunnerDeps): Promise<number> {
  if (subcommand !== "networks" && subcommand !== "check" && subcommand !== "apply") {
    deps.log(USAGE);
    return 64;
  }
  try {
    if (subcommand === "check") return await runCheck(deps);
    const sidecars = loadSidecars(getSidecarsPath());
    if (subcommand === "networks") return runNetworks(deps, sidecars);
    return await runApply(deps, sidecars);
  } catch (error) {
    deps.log(errorMessage(error));
    return 1;
  }
}

const execFileAsync = promisify(execFile);

function realDeps(): VmRunnerDeps {
  const env = process.env;
  return {
    ssh: (command, input) => runSsh(vmTargetFromEnv(env), command, input),
    gcloud: async (argv) => {
      const { stdout } = await execFileAsync("gcloud", argv, { maxBuffer: 64 * 1024 * 1024 });
      return { stdout };
    },
    listFiles: listFilesRecursive,
    readFile: (path) => readFileSync(path, "utf8"),
    exists: existsSync,
    writeTempFile: (content) => {
      const path = join(mkdtempSync(join(tmpdir(), "clack-sidecar-build-")), "cloudbuild.json");
      writeFileSync(path, content);
      return path;
    },
    removeTempFile: (path) => rmSync(dirname(path), { recursive: true, force: true }),
    randomHex: (bytes) => randomBytes(bytes).toString("hex"),
    log: (line) => console.log(line),
    env,
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runVmSidecars(process.argv[2] ?? "", realDeps()));
}
