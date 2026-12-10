import { Socket } from "node:net";
import { z } from "zod";
import { DEFAULT_TESTER_MAX_CONCURRENT, type TesterConfig } from "../config.js";
import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import type { SharedTesterServiceSpec, TesterServiceSpec } from "./servicesConfig.js";
import {
  LAUNCHER_CONTAINER_NAME,
  REPO_NAME_LABEL,
  REPO_SERVICE_LABEL,
  SERVICE_CONTAINER_PREFIX,
  SERVICE_NETWORK,
} from "../serviceLauncher/namespace.js";

/**
 * Run-scoped lifecycle for per-repo tester service containers, driven through the
 * service launcher (`clack-svc-launcher`, which validates every request before it
 * reaches the docker socket; Docker Engine HTTP API over fetch — no docker CLI, no SDK
 * dependency). Only containers under the derived `clack-svc-<repo>-<name>`
 * namespace are ever created, stopped, or removed.
 */

const READINESS_TIMEOUT_MS = 60_000;
const READINESS_POLL_INTERVAL_MS = 1_000;

/** Namespace of the process-lifetime shared service containers (`clack-svc-shared-*`). */
export const SHARED_CONTAINER_PREFIX = `${SERVICE_CONTAINER_PREFIX}shared-`;

export function serviceContainerName(repoName: string, serviceName: string): string {
  return `${SERVICE_CONTAINER_PREFIX}${repoName}-${serviceName}`;
}

export type TesterServiceErrorKind =
  | "launcher_missing"
  | "launcher_unreachable"
  | "image_not_allowlisted"
  | "budget_exceeded"
  | "provision_failed"
  | "readiness_timeout";

export class TesterServiceError extends Error {
  constructor(
    readonly kind: TesterServiceErrorKind,
    message: string,
    readonly service?: string,
  ) {
    super(message);
    this.name = "TesterServiceError";
  }
}

/** Resolved view of a running service, threaded to the tester prompt. */
export interface StartedService {
  name: string;
  host: string;
  port: number;
  image: string;
  tmpfs: boolean;
  kind: "run" | "shared";
  slotCredentials?: { database: string; user: string; password: string };
}

/** The narrow slice of fetch the lifecycle uses — keeps test fakes cast-free. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ServiceLifecycleDeps {
  fetch: FetchLike;
  probeTcp: (host: string, port: number, timeoutMs: number) => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
}

export const defaultServiceLifecycleDeps: ServiceLifecycleDeps = {
  fetch: (input, init) => globalThis.fetch(input, init),
  probeTcp,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function probeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const finish = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

// Only the fields the lifecycle reads — the docker API returns far more.
const containerListSchema = z.array(
  z.object({
    Names: z.array(z.string()).optional(),
    Labels: z.record(z.string(), z.string()).nullable().optional(),
    State: z.string().optional(),
  }),
);

export interface DockerApi {
  request(method: string, path: string, body?: unknown): Promise<Response>;
}

export function buildDockerApi(
  launcherUrl: string,
  deps: ServiceLifecycleDeps,
  signal?: AbortSignal,
): DockerApi {
  const base = launcherUrl.replace(/\/$/, "");
  return {
    async request(method, path, body) {
      try {
        return await deps.fetch(`${base}${path}`, {
          method,
          ...(signal && { signal }),
          ...(body !== undefined && {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        });
      } catch (err) {
        throw new TesterServiceError(
          "launcher_unreachable",
          `Service launcher unreachable at ${launcherUrl}: ${errorMessage(err)}`,
        );
      }
    },
  };
}

async function failureDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  return `HTTP ${response.status}${text ? ` — ${text.slice(0, 300)}` : ""}`;
}

function isRepoServiceContainer(labels: Record<string, string>): boolean {
  return labels[REPO_SERVICE_LABEL] === "true";
}

/** Whether a container is labelled as another repository's (an unlabelled one is not). */
function belongsToOtherRepo(labels: Record<string, string>, repoName: string): boolean {
  const owner = labels[REPO_NAME_LABEL];
  return owner !== undefined && owner !== repoName;
}

/**
 * Run-namespace containers, minus repo-service containers (never removed by this file) and
 * containers labelled as another repository's (whose name the prefix also matches).
 */
async function listRunContainers(api: DockerApi, repoName: string): Promise<string[]> {
  return (await listContainerEntries(api, `${SERVICE_CONTAINER_PREFIX}${repoName}-`))
    .filter(
      (entry) =>
        !isRepoServiceContainer(entry.labels) && !belongsToOtherRepo(entry.labels, repoName),
    )
    .map((entry) => entry.name);
}

export async function listContainerEntries(
  api: DockerApi,
  prefix: string,
): Promise<Array<{ name: string; labels: Record<string, string>; state: string | undefined }>> {
  const filters = encodeURIComponent(JSON.stringify({ name: [prefix] }));
  const response = await api.request("GET", `/containers/json?all=1&filters=${filters}`);
  if (!response.ok) {
    throw new TesterServiceError(
      "provision_failed",
      `Failed to list service containers: ${await failureDetail(response)}`,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (err) {
    throw new TesterServiceError(
      "provision_failed",
      `Non-JSON container-list response from the service launcher: ${errorMessage(err)}`,
    );
  }
  const parsed = containerListSchema.safeParse(payload);
  if (!parsed.success) {
    throw new TesterServiceError(
      "provision_failed",
      `Unexpected container-list payload from the service launcher: ${parsed.error.message}`,
    );
  }
  // The name filter is a substring match on the docker side — re-check the prefix so
  // nothing outside the run's namespace is ever acted on.
  return parsed.data.flatMap((entry) =>
    (entry.Names ?? [])
      .map((name) => name.replace(/^\//, ""))
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({ name, labels: entry.Labels ?? {}, state: entry.State })),
  );
}

export async function removeContainer(api: DockerApi, name: string): Promise<void> {
  if (!name.startsWith(SERVICE_CONTAINER_PREFIX)) {
    throw new TesterServiceError(
      "provision_failed",
      `Refusing to remove container '${name}' outside the ${SERVICE_CONTAINER_PREFIX} namespace`,
    );
  }
  if (name === LAUNCHER_CONTAINER_NAME) {
    throw new TesterServiceError(
      "provision_failed",
      `Refusing to remove the service launcher's own container '${name}'`,
    );
  }
  const response = await api.request("DELETE", `/containers/${name}?force=1`);
  if (!response.ok && response.status !== 404) {
    throw new TesterServiceError(
      "provision_failed",
      `Failed to remove container ${name}: ${await failureDetail(response)}`,
    );
  }
}

export async function ensureImage(api: DockerApi, service: TesterServiceSpec): Promise<void> {
  const inspect = await api.request("GET", `/images/${encodeURIComponent(service.image)}/json`);
  if (inspect.ok) return;
  if (inspect.status !== 404) {
    throw new TesterServiceError(
      "provision_failed",
      `Failed to inspect image ${service.image}: ${await failureDetail(inspect)}`,
      service.name,
    );
  }
  const colonIndex = service.image.lastIndexOf(":");
  const fromImage = colonIndex > 0 ? service.image.slice(0, colonIndex) : service.image;
  const tag = colonIndex > 0 ? service.image.slice(colonIndex + 1) : "latest";
  const pull = await api.request(
    "POST",
    `/images/create?fromImage=${encodeURIComponent(fromImage)}&tag=${encodeURIComponent(tag)}`,
  );
  if (!pull.ok) {
    throw new TesterServiceError(
      "provision_failed",
      `Failed to pull image ${service.image}: ${await failureDetail(pull)}`,
      service.name,
    );
  }
  // The pull endpoint streams progress; the operation completes when the body ends. A
  // mid-stream failure is logged, not thrown — a truncated pull surfaces immediately
  // after as a create failure ("No such image"), which is the actionable signal.
  await pull.text().catch((err) => {
    logger.warn(`Image pull stream for ${service.image} ended abnormally: ${errorMessage(err)}`);
    return "";
  });
}

export async function createAndStart(
  api: DockerApi,
  containerName: string,
  service: TesterServiceSpec,
  extra?: { env?: Record<string, string>; labels?: Record<string, string> },
): Promise<void> {
  const env = service.env || extra?.env ? { ...service.env, ...extra?.env } : undefined;
  const create = await api.request(
    "POST",
    `/containers/create?name=${encodeURIComponent(containerName)}`,
    {
      Image: service.image,
      ...(env && { Env: Object.entries(env).map(([key, val]) => `${key}=${val}`) }),
      ...(service.args && { Cmd: service.args }),
      ...(extra?.labels && { Labels: extra.labels }),
      HostConfig: {
        Memory: service.memoryMb * 1024 * 1024,
        MemorySwap: service.memoryMb * 1024 * 1024,
        NetworkMode: SERVICE_NETWORK,
        SecurityOpt: ["no-new-privileges"],
        ...(service.tmpfs && {
          Tmpfs: Object.fromEntries(service.tmpfs.map((path) => [path, ""])),
        }),
      },
    },
  );
  if (!create.ok) {
    throw new TesterServiceError(
      "provision_failed",
      `Failed to create container for service ${service.name}: ${await failureDetail(create)}`,
      service.name,
    );
  }
  const start = await api.request("POST", `/containers/${containerName}/start`);
  if (!start.ok) {
    throw new TesterServiceError(
      "provision_failed",
      `Failed to start service ${service.name}: ${await failureDetail(start)}`,
      service.name,
    );
  }
}

export async function waitUntilReady(
  host: string,
  service: TesterServiceSpec,
  deps: ServiceLifecycleDeps,
): Promise<void> {
  const deadlineAttempts = Math.ceil(READINESS_TIMEOUT_MS / READINESS_POLL_INTERVAL_MS);
  for (let attempt = 0; attempt < deadlineAttempts; attempt++) {
    if (await deps.probeTcp(host, service.port, READINESS_POLL_INTERVAL_MS)) return;
    await deps.sleep(READINESS_POLL_INTERVAL_MS);
  }
  throw new TesterServiceError(
    "readiness_timeout",
    `Service ${service.name} (${host}:${service.port}) did not accept TCP connections within ${READINESS_TIMEOUT_MS / 1000}s`,
    service.name,
  );
}

/**
 * Pre-flight checks for run and shared services: the launcher is configured, every image
 * (run and shared) is allowlisted, and the declared memory of run, shared and repo services
 * (`repoServicesMb`, the repository's repo services) fits the budget. A Redis-isolated
 * shared service runs one container per slot, so it counts once per slot.
 */
export function assertServiceGuards(
  run: TesterServiceSpec[],
  shared: SharedTesterServiceSpec[],
  tester: TesterConfig,
  repoServicesMb = 0,
): void {
  if (!tester.dockerProxyUrl) {
    throw new TesterServiceError(
      "launcher_missing",
      "Repo declares tester services but 'tester.dockerProxyUrl' is not configured",
    );
  }
  const allowlist = tester.serviceImageAllowlist ?? [];
  for (const service of [...run, ...shared]) {
    if (!allowlist.includes(service.image)) {
      throw new TesterServiceError(
        "image_not_allowlisted",
        `Image '${service.image}' (service '${service.name}') is not in tester.serviceImageAllowlist`,
        service.name,
      );
    }
  }
  const budget = tester.servicesBudgetMb ?? 0;
  const slots = tester.maxConcurrent ?? DEFAULT_TESTER_MAX_CONCURRENT;
  const runTotal = run.reduce((sum, service) => sum + service.memoryMb, 0);
  const sharedTotal = shared.reduce(
    (sum, service) =>
      sum + (service.slotIsolation === "redis" ? service.memoryMb * slots : service.memoryMb),
    0,
  );
  const declaredTotal = runTotal + sharedTotal + repoServicesMb;
  if (declaredTotal > budget) {
    throw new TesterServiceError(
      "budget_exceeded",
      `Declared services need ${declaredTotal} MB (run + shared + repo services) but tester.servicesBudgetMb is ${budget}`,
    );
  }
}

export interface EnsureServicesOptions {
  repoName: string;
  services: TesterServiceSpec[];
  sharedServices?: SharedTesterServiceSpec[];
  /** Declared memory of the repository's repo services, counted in the budget. */
  repoServicesMb?: number;
  tester: TesterConfig;
  deps?: ServiceLifecycleDeps;
}

/**
 * Guard, then provision the repo's declared services: remove stale containers from the
 * run's namespace, pull missing images, create with hard memory caps on the shared
 * docker network, start, and TCP-probe until ready. All-or-nothing — a failure at
 * whatever step tears down everything provisioned so far and rethrows, so a partial
 * set never reaches the run.
 */
export async function ensureServices(opts: EnsureServicesOptions): Promise<StartedService[]> {
  const { repoName, services, tester } = opts;
  const deps = opts.deps ?? defaultServiceLifecycleDeps;

  if (services.length === 0) return [];

  assertServiceGuards(services, opts.sharedServices ?? [], tester, opts.repoServicesMb ?? 0);
  // assertServiceGuards has already thrown launcher_missing when the URL is absent.
  const launcherUrl = tester.dockerProxyUrl;
  if (!launcherUrl) return [];

  const api = buildDockerApi(launcherUrl, deps);

  for (const stale of await listRunContainers(api, repoName)) {
    await removeContainer(api, stale);
  }

  const started: StartedService[] = [];
  try {
    for (const service of services) {
      const host = serviceContainerName(repoName, service.name);
      await ensureImage(api, service);
      await createAndStart(api, host, service, { labels: { [REPO_NAME_LABEL]: repoName } });
      started.push({
        name: service.name,
        host,
        port: service.port,
        image: service.image,
        tmpfs: (service.tmpfs?.length ?? 0) > 0,
        kind: "run",
      });
    }
    await Promise.all(
      services.map((service) =>
        waitUntilReady(serviceContainerName(repoName, service.name), service, deps),
      ),
    );
  } catch (err) {
    await stopServices(repoName, tester, deps);
    throw err;
  }
  return started;
}

/**
 * Best-effort teardown of every container in the run's namespace, except repo-service
 * containers (labelled `clack.repo-service`), which are left alone. Errors are logged and
 * never thrown — slot release must not be blocked, and remnants are recovered by the
 * next run's stale-container cleanup.
 */
export async function stopServices(
  repoName: string,
  tester: TesterConfig,
  deps: ServiceLifecycleDeps = defaultServiceLifecycleDeps,
): Promise<void> {
  if (!tester.dockerProxyUrl) return;
  const api = buildDockerApi(tester.dockerProxyUrl, deps);
  let names: string[];
  try {
    names = await listRunContainers(api, repoName);
  } catch (err) {
    logger.warn(`Tester service teardown: could not list containers: ${errorMessage(err)}`);
    return;
  }
  for (const name of names) {
    try {
      await removeContainer(api, name);
    } catch (err) {
      logger.warn(`Tester service teardown: failed to remove ${name}: ${errorMessage(err)}`);
    }
  }
}

const ORPHAN_SWEEP_TIMEOUT_MS = 10_000;

/**
 * Boot-time removal of the shared service containers (`clack-svc-shared-*`), then of every
 * configured repo's service containers (`clack-svc-<repo>-*`, the same namespace the
 * run-start cleanup uses; neither namespace holds the launcher's own container): no tester
 * run is live at boot, so any such container is an orphan, and a shared container left by an
 * earlier process holds a root password this process does not know. Best effort and never
 * throws — remnants are also recovered by the next run's stale-container cleanup. Repo-service
 * containers (labelled `clack.repo-service`) are left alone. On timeout the sweep is abandoned
 * and its in-flight docker requests are aborted.
 */
export async function removeOrphanedServices(
  tester: TesterConfig | undefined,
  repoNames: readonly string[],
  deps: ServiceLifecycleDeps = defaultServiceLifecycleDeps,
): Promise<void> {
  if (!tester?.enabled || !tester.dockerProxyUrl) return;
  const controller = new AbortController();
  const api = buildDockerApi(tester.dockerProxyUrl, deps, controller.signal);
  // Set on timeout: a sweep still running after boot moves on must not remove a container a
  // tester run has just created.
  let abandoned = false;

  // `repoName` is the swept repository, or undefined for the shared sweep.
  const sweepPrefix = async (
    prefix: string,
    label: string,
    repoName: string | undefined,
  ): Promise<void> => {
    let names: string[];
    try {
      names = (await listContainerEntries(api, prefix))
        .filter(
          (entry) =>
            !isRepoServiceContainer(entry.labels) &&
            (repoName === undefined || !belongsToOtherRepo(entry.labels, repoName)),
        )
        .map((entry) => entry.name);
    } catch (err) {
      if (abandoned) return;
      logger.warn(
        `Tester services: could not list orphaned containers for ${label}: ${errorMessage(err)}`,
      );
      return;
    }
    for (const name of names) {
      if (abandoned) return;
      try {
        await removeContainer(api, name);
        logger.info(`Tester services: removed orphaned container ${name}`);
      } catch (err) {
        if (abandoned) return;
        logger.warn(
          `Tester services: failed to remove orphaned container ${name}: ${errorMessage(err)}`,
        );
      }
    }
  };

  const sweep = async (): Promise<"done"> => {
    await sweepPrefix(SHARED_CONTAINER_PREFIX, "shared services", undefined);
    for (const repoName of repoNames) {
      if (abandoned) break;
      await sweepPrefix(`${SERVICE_CONTAINER_PREFIX}${repoName}-`, repoName, repoName);
    }
    return "done";
  };

  const timeout = deps.sleep(ORPHAN_SWEEP_TIMEOUT_MS).then(() => "timeout" as const);
  try {
    const outcome = await Promise.race([sweep(), timeout]);
    if (outcome === "timeout") {
      abandoned = true;
      controller.abort();
      logger.warn(
        `Tester services: orphaned-container sweep did not finish within ${ORPHAN_SWEEP_TIMEOUT_MS / 1000}s`,
      );
    }
  } catch (err) {
    logger.warn(`Tester services: orphaned-container sweep failed: ${errorMessage(err)}`);
  }
}
