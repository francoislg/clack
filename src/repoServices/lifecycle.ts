import { createHash } from "node:crypto";
import { z } from "zod";
import type { TesterConfig } from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import {
  REPO_NAME_LABEL,
  REPO_SERVICE_CONTAINER_PREFIX,
  REPO_SERVICE_LABEL,
  SERVICE_NETWORK,
} from "../serviceLauncher/namespace.js";
import {
  buildDockerApi,
  defaultServiceLifecycleDeps,
  ensureImage,
  listContainerEntries,
  type DockerApi,
  type ServiceLifecycleDeps,
} from "../tester/services.js";
import { SETTINGS_LABEL, canonicalJson } from "../tester/sharedServices.js";
import type { ServiceAccess } from "./access.js";
import type { RepoServiceSpec } from "./config.js";

/**
 * Long-lived per-repository service containers (`clack-svc-repo-<repo>-<name>`), shared by
 * the repository's worker and tester runs. A run reaches them by name on the service network
 * or, in loopback mode, on a port published on 127.0.0.1. They are reused while their settings
 * fingerprint matches and are never removed at boot.
 */

const READINESS_ATTEMPTS = 60;
const READINESS_POLL_INTERVAL_MS = 1_000;

export function repoServiceContainerName(repoName: string, serviceName: string): string {
  return `${REPO_SERVICE_CONTAINER_PREFIX}${repoName}-${serviceName}`;
}

export type RepoServiceStatus =
  | {
      name: string;
      image: string;
      ready: true;
      host: string;
      port: number;
      runEnv: Record<string, string>;
    }
  | { name: string; image: string; ready: false; reason: string };

export interface EnsureRepoServicesOptions {
  repoName: string;
  services: RepoServiceSpec[];
  tester: TesterConfig | undefined;
  access: ServiceAccess;
  /** Whether no other worker or tester run of the repository is live. */
  isRepoIdle: () => boolean;
  deps?: ServiceLifecycleDeps;
}

type ContainerEntry = Awaited<ReturnType<typeof listContainerEntries>>[number];

const repoChains = new Map<string, Promise<void>>();

/** Run `task` after every earlier task on the same repository has settled. */
function inRepoChain<T>(repoName: string, task: () => Promise<T>): Promise<T> {
  const previous = repoChains.get(repoName) ?? Promise.resolve();
  const result = previous.then(task);
  const settled: Promise<void> = result
    .then(
      () => {},
      () => {},
    )
    .then(() => {
      if (repoChains.get(repoName) === settled) repoChains.delete(repoName);
    });
  repoChains.set(repoName, settled);
  return result;
}

const containerPortsSchema = z.looseObject({
  NetworkSettings: z
    .looseObject({
      Ports: z
        .record(z.string(), z.array(z.looseObject({ HostPort: z.string() })).nullable())
        .nullable()
        .optional(),
    })
    .optional(),
});

function unavailable(spec: RepoServiceSpec, reason: string): RepoServiceStatus {
  return { name: spec.name, image: spec.image, ready: false, reason };
}

async function responseText(response: Response): Promise<string> {
  return response.text().catch(() => "");
}

async function removeRepoContainer(api: DockerApi, name: string): Promise<void> {
  const response = await api.request("DELETE", `/containers/${name}?force=1&v=1`);
  if (!response.ok && response.status !== 404) {
    throw new Error(
      `Failed to remove ${name}: HTTP ${response.status} — ${(await responseText(response)).slice(0, 300)}`,
    );
  }
}

async function startExisting(api: DockerApi, name: string): Promise<void> {
  const response = await api.request("POST", `/containers/${name}/start`);
  if (!response.ok && response.status !== 304) {
    throw new Error(`Failed to start ${name}: HTTP ${response.status}`);
  }
}

async function createAndStartRepoService(
  api: DockerApi,
  name: string,
  repoName: string,
  spec: RepoServiceSpec,
  access: ServiceAccess,
  fingerprint: string,
): Promise<void> {
  await ensureImage(api, spec);
  const portKey = `${spec.port}/tcp`;
  const loopback = access === "loopback";
  const create = await api.request("POST", `/containers/create?name=${encodeURIComponent(name)}`, {
    Image: spec.image,
    ...(spec.env && { Env: Object.entries(spec.env).map(([key, val]) => `${key}=${val}`) }),
    ...(spec.args && { Cmd: spec.args }),
    Labels: {
      [REPO_SERVICE_LABEL]: "true",
      [REPO_NAME_LABEL]: repoName,
      [SETTINGS_LABEL]: fingerprint,
    },
    ...(loopback && { ExposedPorts: { [portKey]: {} } }),
    HostConfig: {
      Memory: spec.memoryMb * 1024 * 1024,
      MemorySwap: spec.memoryMb * 1024 * 1024,
      NetworkMode: SERVICE_NETWORK,
      SecurityOpt: ["no-new-privileges"],
      RestartPolicy: { Name: "unless-stopped" },
      ...(spec.tmpfs && { Tmpfs: Object.fromEntries(spec.tmpfs.map((path) => [path, ""])) }),
      ...(loopback && {
        PortBindings: {
          [portKey]: [
            { HostIp: "127.0.0.1", HostPort: spec.hostPort ? String(spec.hostPort) : "" },
          ],
        },
      }),
    },
  });
  if (!create.ok) {
    throw new Error(
      `Failed to create ${name}: HTTP ${create.status} — ${(await responseText(create)).slice(0, 300)}`,
    );
  }
  const start = await api.request("POST", `/containers/${name}/start`);
  if (!start.ok) {
    const hint = spec.hostPort ? ` (host port ${spec.hostPort} may be in use)` : "";
    throw new Error(
      `Failed to start ${name}: HTTP ${start.status} — ${await responseText(start)}${hint}`,
    );
  }
}

async function resolveEndpoint(
  api: DockerApi,
  name: string,
  spec: RepoServiceSpec,
  access: ServiceAccess,
): Promise<{ host: string; port: number }> {
  if (access === "network") return { host: name, port: spec.port };
  const portKey = `${spec.port}/tcp`;
  const response = await api.request("GET", `/containers/${name}/json`);
  const parsed = response.ok
    ? containerPortsSchema.safeParse(await response.json().catch(() => null))
    : undefined;
  const hostPort = parsed?.success
    ? parsed.data.NetworkSettings?.Ports?.[portKey]?.[0]?.HostPort
    : undefined;
  if (!hostPort) throw new Error(`${name} has no published port for ${portKey}`);
  return { host: "127.0.0.1", port: Number(hostPort) };
}

async function waitForTcp(
  name: string,
  host: string,
  port: number,
  deps: ServiceLifecycleDeps,
): Promise<void> {
  for (let attempt = 0; attempt < READINESS_ATTEMPTS; attempt++) {
    if (await deps.probeTcp(host, port, READINESS_POLL_INTERVAL_MS)) return;
    await deps.sleep(READINESS_POLL_INTERVAL_MS);
  }
  throw new Error(
    `Service ${name} (${host}:${port}) did not accept TCP connections within ${(READINESS_ATTEMPTS * READINESS_POLL_INTERVAL_MS) / 1000}s`,
  );
}

async function ensureOne(
  api: DockerApi,
  opts: EnsureRepoServicesOptions,
  spec: RepoServiceSpec,
  entry: ContainerEntry | undefined,
  deps: ServiceLifecycleDeps,
): Promise<RepoServiceStatus> {
  const name = repoServiceContainerName(opts.repoName, spec.name);
  const fingerprint = createHash("sha256")
    .update(
      canonicalJson({
        image: spec.image,
        memoryMb: spec.memoryMb,
        port: spec.port,
        hostPort: spec.hostPort,
        env: spec.env,
        args: spec.args,
        tmpfs: spec.tmpfs,
        access: opts.access,
      }),
    )
    .digest("hex");

  if (!entry) {
    await createAndStartRepoService(api, name, opts.repoName, spec, opts.access, fingerprint);
  } else if (entry.labels[SETTINGS_LABEL] === fingerprint) {
    if (entry.state !== "running") await startExisting(api, name);
  } else if (opts.isRepoIdle()) {
    await removeRepoContainer(api, name);
    await createAndStartRepoService(api, name, opts.repoName, spec, opts.access, fingerprint);
  } else {
    logger.warn(
      `Repo service ${name}: settings changed but a run of ${opts.repoName} is live; keeping the current container`,
    );
    if (entry.state !== "running") await startExisting(api, name);
  }

  const { host, port } = await resolveEndpoint(api, name, spec, opts.access);
  await waitForTcp(name, host, port, deps);
  return { name: spec.name, image: spec.image, ready: true, host, port, runEnv: spec.runEnv ?? {} };
}

async function ensureAll(opts: EnsureRepoServicesOptions): Promise<RepoServiceStatus[]> {
  const { repoName, services, tester } = opts;
  const deps = opts.deps ?? defaultServiceLifecycleDeps;
  const launcherUrl = tester?.dockerProxyUrl;
  if (!launcherUrl) {
    return services.map((spec) => unavailable(spec, "tester.dockerProxyUrl is not configured"));
  }
  const budget = tester.servicesBudgetMb ?? 0;
  const total = services.reduce((sum, spec) => sum + spec.memoryMb, 0);
  if (total > budget) {
    return services.map((spec) =>
      unavailable(spec, `Repo services need ${total} MB but tester.servicesBudgetMb is ${budget}`),
    );
  }

  const allowlist = tester.serviceImageAllowlist ?? [];
  const results = new Map<string, RepoServiceStatus>();
  const allowed: RepoServiceSpec[] = [];
  for (const spec of services) {
    if (allowlist.includes(spec.image)) {
      allowed.push(spec);
    } else {
      results.set(
        spec.name,
        unavailable(spec, `Image '${spec.image}' is not in tester.serviceImageAllowlist`),
      );
    }
  }

  if (allowed.length > 0) {
    const api = buildDockerApi(launcherUrl, deps);
    let entries: ContainerEntry[] | undefined;
    try {
      entries = (
        await listContainerEntries(api, `${REPO_SERVICE_CONTAINER_PREFIX}${repoName}-`)
      ).filter(
        (entry) =>
          entry.labels[REPO_SERVICE_LABEL] === "true" && entry.labels[REPO_NAME_LABEL] === repoName,
      );
    } catch (err) {
      for (const spec of allowed) results.set(spec.name, unavailable(spec, errorMessage(err)));
    }

    if (entries) {
      const declared = new Set(
        services.map((spec) => repoServiceContainerName(repoName, spec.name)),
      );
      for (const entry of entries) {
        if (declared.has(entry.name)) continue;
        try {
          await removeRepoContainer(api, entry.name);
          logger.info(`Repo services: removed undeclared container ${entry.name}`);
        } catch (err) {
          logger.warn(
            `Repo services: failed to remove undeclared container ${entry.name}: ${errorMessage(err)}`,
          );
        }
      }

      for (const spec of allowed) {
        const name = repoServiceContainerName(repoName, spec.name);
        const entry = entries.find((candidate) => candidate.name === name);
        try {
          results.set(spec.name, await ensureOne(api, opts, spec, entry, deps));
        } catch (err) {
          results.set(spec.name, unavailable(spec, errorMessage(err)));
        }
      }
    }
  }

  return services.map(
    (spec) => results.get(spec.name) ?? unavailable(spec, "Repo service was not ensured"),
  );
}

/**
 * Make every declared repo service available, one call per repository at a time. Never
 * throws: a service that cannot be made ready is reported with `ready: false` and a reason.
 * Statuses follow declaration order.
 */
export async function ensureRepoServices(
  opts: EnsureRepoServicesOptions,
): Promise<RepoServiceStatus[]> {
  try {
    return await inRepoChain(opts.repoName, () => ensureAll(opts));
  } catch (err) {
    return opts.services.map((spec) => unavailable(spec, errorMessage(err)));
  }
}
