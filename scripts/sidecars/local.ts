import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { errorMessage } from "../../src/errors.js";
import { isWithinOrEqual } from "../../src/pathContainment.js";
import { getSecureDirSync, getSidecarSecretsDir, initSecureDir } from "../../src/secureDir.js";
import { getSidecarsPath, loadSidecars } from "../../src/sidecars/config.js";
import { sidecarContainerName } from "../../src/sidecars/names.js";
import type { SidecarsFile } from "../../src/sidecars/schema.js";
import { parseContainers, parseNetworks } from "./gather.js";
import { planSidecars, type ObservedState, type SidecarAction } from "./plan.js";
import { filesHash, listFilesRecursive, proxyImageHash, proxyImageTag } from "./proxyImage.js";
import { entryFileContent, renderAction } from "./render.js";

export interface LocalRunnerDeps {
  /** Rejects on a non-zero exit. */
  docker: (argv: string[]) => Promise<{ stdout: string }>;
  /** Repo-relative paths of every file under `dir`, recursively. */
  listFiles: (dir: string) => string[];
  readFile: (path: string) => string;
  exists: (path: string) => boolean;
  /** Creates parent directories (mode 0o700). */
  writeFile: (path: string, content: string, mode: number) => void;
  /** undefined when the file is missing. */
  sha256File: (path: string) => string | undefined;
  randomHex: (bytes: number) => string;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
  env: NodeJS.ProcessEnv;
}

export const HEALTH_TIMEOUT_MS = 60_000;
export const HEALTH_POLL_MS = 1_000;
export const RUNNING_POLLS_WITHOUT_HEALTHCHECK = 5;
const DEFAULT_MEMORY_MB = 128;
export const STATUS_FORMAT =
  "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}";

function overlaps(a: string, b: string): boolean {
  return isWithinOrEqual(a, b) || isWithinOrEqual(b, a);
}

/** Why the secrets dir can't be used, or undefined when it is separate from data and credentials. */
function secretsDirConflict(secretsDir: string, secureDir: string): string | undefined {
  const secrets = resolve(secretsDir);
  const data = resolve(process.cwd(), "data");
  const secure = resolve(secureDir);
  const prefix = `CLACK_SIDECAR_SECRETS_DIR (${secrets}) must not equal, lie inside, or contain`;
  if (overlaps(secrets, data)) return `${prefix} the data directory (${data})`;
  if (overlaps(secrets, secure)) return `${prefix} the credentials directory (${secure})`;
  return undefined;
}

async function imageExists(deps: LocalRunnerDeps, image: string): Promise<boolean> {
  try {
    await deps.docker(["image", "inspect", image]);
    return true;
  } catch {
    return false;
  }
}

async function resolveImages(
  deps: LocalRunnerDeps,
  sidecars: SidecarsFile,
): Promise<Record<string, string>> {
  const images: Record<string, string> = {};
  let proxyImage: string | undefined;
  for (const [name, entry] of Object.entries(sidecars)) {
    if (entry.kind !== "custom") {
      if (proxyImage === undefined) {
        proxyImage = `clack:${proxyImageTag(proxyImageHash(deps))}`;
        if (!(await imageExists(deps, proxyImage))) {
          deps.log(`building ${proxyImage}`);
          await deps.docker(["build", "--target", "sidecar-proxy", "-t", proxyImage, "."]);
        }
      }
      images[name] = proxyImage;
    } else if (entry.image !== undefined) {
      images[name] = entry.image;
    } else if (entry.build !== undefined) {
      const folder = `data/sidecars/${entry.build}`;
      const hash = filesHash(deps.listFiles(folder), deps.readFile);
      const image = `${sidecarContainerName(name)}:${hash.slice(0, 16)}`;
      if (!(await imageExists(deps, image))) {
        deps.log(`building ${image}`);
        await deps.docker(["build", "-t", image, folder]);
      }
      images[name] = image;
    }
  }
  return images;
}

async function observe(
  deps: LocalRunnerDeps,
  sidecars: SidecarsFile,
  secretsDir: string,
  tokenDir: string,
): Promise<ObservedState> {
  const ps = await deps.docker([
    "ps",
    "-a",
    "--filter",
    "name=^clack-sc-",
    "--format",
    "{{json .}}",
  ]);
  const networks = await deps.docker([
    "network",
    "ls",
    "--filter",
    "name=^clack-sc-",
    "--format",
    "{{.Name}}",
  ]);
  const credentialHashes: Record<string, string | undefined> = {};
  const tokens: Record<string, string | undefined> = {};
  for (const [name, entry] of Object.entries(sidecars)) {
    if (entry.credential !== undefined) {
      credentialHashes[`${name}/${entry.credential}`] = deps.sha256File(
        join(secretsDir, name, entry.credential),
      );
    }
    const tokenPath = join(tokenDir, name);
    tokens[name] = deps.exists(tokenPath) ? deps.readFile(tokenPath).trim() : undefined;
  }
  return {
    containers: parseContainers(ps.stdout),
    networks: parseNetworks(networks.stdout),
    credentialHashes,
    tokens,
  };
}

function actionTarget(action: SidecarAction): string {
  switch (action.kind) {
    case "createToken":
    case "createNetwork":
    case "recreate":
      return action.name;
    case "removeContainer":
      return action.container;
    case "removeNetwork":
      return action.network;
  }
}

async function containerStatus(deps: LocalRunnerDeps, container: string): Promise<string> {
  try {
    const { stdout } = await deps.docker(["inspect", "-f", STATUS_FORMAT, container]);
    return stdout.trim();
  } catch {
    return "";
  }
}

async function waitHealthy(deps: LocalRunnerDeps, name: string): Promise<boolean> {
  const container = sidecarContainerName(name);
  const deadline = deps.now() + HEALTH_TIMEOUT_MS;
  let runningPolls = 0;
  for (;;) {
    const status = await containerStatus(deps, container);
    if (status === "healthy") return true;
    runningPolls = status === "running" ? runningPolls + 1 : 0;
    if (runningPolls >= RUNNING_POLLS_WITHOUT_HEALTHCHECK) return true;
    if (deps.now() >= deadline) return false;
    await deps.sleep(HEALTH_POLL_MS);
  }
}

export async function runLocalSidecars(deps: LocalRunnerDeps): Promise<number> {
  let sidecars: SidecarsFile;
  try {
    sidecars = loadSidecars(getSidecarsPath());
  } catch (error) {
    deps.log(errorMessage(error));
    return 1;
  }

  const memoryMb = Number(deps.env.SIDECAR_PROXY_MEM_MB ?? DEFAULT_MEMORY_MB);
  if (!Number.isInteger(memoryMb) || memoryMb <= 0) {
    deps.log("SIDECAR_PROXY_MEM_MB must be a positive integer");
    return 1;
  }

  try {
    const secretsDir = getSidecarSecretsDir({ env: deps.env, cwd: process.cwd() });
    const secureDir = getSecureDirSync();
    const conflict = secretsDirConflict(secretsDir, secureDir);
    if (conflict !== undefined) {
      deps.log(conflict);
      return 1;
    }
    const tokenDir = join(secureDir, "sidecar-tokens");
    const entryDir = join(secretsDir, ".entries");

    const images = await resolveImages(deps, sidecars);
    const observed = await observe(deps, sidecars, secretsDir, tokenDir);
    const plan = planSidecars({ sidecars, images, observed });
    if (!plan.ok) {
      deps.log(
        `Missing credential files under ${secretsDir}: ${plan.missingCredentials.join(", ")}`,
      );
      return 1;
    }

    const tokens = { ...observed.tokens };
    const tokenOf = (name: string): string => {
      const token = tokens[name];
      if (token === undefined) throw new Error(`no token for sidecar ${name}`);
      return token;
    };
    const ctx = { secretsDir, tokenDir, entryDir, mode: "local" as const, memoryMb };

    for (const action of plan.actions) {
      deps.log(`${action.kind} ${actionTarget(action)}`);
      if (action.kind === "createToken") {
        const token = deps.randomHex(16);
        deps.writeFile(join(tokenDir, action.name), `${token}\n`, 0o600);
        tokens[action.name] = token;
      }
      if (action.kind === "recreate") {
        deps.writeFile(
          join(entryDir, `${action.name}.json`),
          entryFileContent(action.name, action.entry),
          0o644,
        );
      }
      for (const step of renderAction(action, ctx, tokenOf)) {
        await deps.docker(step.argv);
      }
    }

    const names = Object.keys(sidecars).sort();
    for (const name of names) {
      if (!(await waitHealthy(deps, name))) {
        deps.log(
          `Sidecar ${name} is not healthy after ${HEALTH_TIMEOUT_MS / 1000}s; see: docker logs ${sidecarContainerName(name)}`,
        );
        return 1;
      }
    }

    const unchanged = plan.unchanged.length > 0 ? ` (unchanged: ${plan.unchanged.join(", ")})` : "";
    deps.log(`✓ ${names.length} sidecar(s) running${unchanged}`);
    return 0;
  } catch (error) {
    deps.log(errorMessage(error));
    return 1;
  }
}

const execFileAsync = promisify(execFile);

function realDeps(): LocalRunnerDeps {
  return {
    docker: async (argv) => {
      const { stdout } = await execFileAsync("docker", argv, { maxBuffer: 64 * 1024 * 1024 });
      return { stdout };
    },
    listFiles: listFilesRecursive,
    readFile: (path) => readFileSync(path, "utf8"),
    exists: existsSync,
    writeFile: (path, content, mode) => {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, content, { mode });
      chmodSync(path, mode);
    },
    sha256File: (path) =>
      existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : undefined,
    randomHex: (bytes) => randomBytes(bytes).toString("hex"),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    now: () => Date.now(),
    log: (line) => console.log(line),
    env: process.env,
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await initSecureDir();
  process.exit(await runLocalSidecars(realDeps()));
}
