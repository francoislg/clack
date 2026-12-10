import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { TesterConfig } from "../config.js";
import { logger } from "../logger.js";
import { errorMessage } from "../errors.js";
import type { SharedTesterServiceSpec } from "./servicesConfig.js";
import {
  SHARED_CONTAINER_PREFIX,
  TesterServiceError,
  assertServiceGuards,
  buildDockerApi,
  createAndStart,
  defaultServiceLifecycleDeps,
  ensureImage,
  listContainerEntries,
  removeContainer,
  waitUntilReady,
  type DockerApi,
  type ServiceLifecycleDeps,
} from "./services.js";

/**
 * Shared tester service containers (`clack-svc-shared-<name>`, or `-s<slot>` for a
 * Redis-isolated service). Unlike run services they live for the whole process and are
 * reused across runs while their settings fingerprint matches. The boot sweep
 * (`removeOrphanedServices`) removes every shared container, so the root password kept in
 * memory here always matches the running container.
 */

export const SETTINGS_LABEL = "clack.settings";
const REUSE_PROBE_TIMEOUT_MS = 1_000;

export function sharedContainerName(name: string, slot?: number): string {
  return slot === undefined
    ? `${SHARED_CONTAINER_PREFIX}${name}`
    : `${SHARED_CONTAINER_PREFIX}${name}-s${slot}`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, val]) => [key, canonicalize(val)]),
    );
  }
  return value;
}

/** JSON with object keys sorted recursively (array order kept), so key order never changes it. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** sha256 of the spec's canonical JSON. */
export function settingsFingerprint(spec: SharedTesterServiceSpec): string {
  return createHash("sha256").update(canonicalJson(spec)).digest("hex");
}

export interface SharedInstance {
  spec: SharedTesterServiceSpec;
  slot?: number;
}

/** The distinct shared specs referenced by a repo's entries, first reference wins. */
export function uniqueSharedSpecs(
  entries: ReadonlyArray<{ spec: SharedTesterServiceSpec }>,
): SharedTesterServiceSpec[] {
  const byName = new Map<string, SharedTesterServiceSpec>();
  for (const { spec } of entries) {
    if (!byName.has(spec.name)) byName.set(spec.name, spec);
  }
  return [...byName.values()];
}

export function sharedInstancesFor(
  services: SharedTesterServiceSpec[],
  slots: number[],
): SharedInstance[] {
  return services.flatMap((spec) =>
    spec.slotIsolation === "redis" ? slots.map((slot) => ({ spec, slot })) : [{ spec }],
  );
}

export interface EnsuredSharedService {
  name: string;
  slot?: number;
  host: string;
  port: number;
  image: string;
  tmpfs: boolean;
  slotIsolation?: SharedTesterServiceSpec["slotIsolation"];
  rootPassword?: string;
}

const rootPasswords = new Map<string, string>();
const chains = new Map<string, Promise<void>>();
/** Containers this process has created; replacing one of them loses its data. */
const startedContainers = new Set<string>();

export interface SharedServiceRecreated {
  name: string;
  container: string;
  slotIsolation: SharedTesterServiceSpec["slotIsolation"];
}

type RecreatedListener = (event: SharedServiceRecreated) => void;
const recreatedListeners = new Set<RecreatedListener>();

/** Calls `listener` each time a shared container this process had started is replaced. */
export function onSharedServiceRecreated(listener: RecreatedListener): () => void {
  recreatedListeners.add(listener);
  return () => {
    recreatedListeners.delete(listener);
  };
}

function emitRecreated(container: string, spec: SharedTesterServiceSpec): void {
  if (!startedContainers.has(container)) return;
  startedContainers.delete(container);
  const event = { name: spec.name, container, slotIsolation: spec.slotIsolation };
  for (const listener of recreatedListeners) {
    try {
      listener(event);
    } catch (err) {
      logger.warn(
        `Tester shared services: recreated listener failed for ${container}: ${errorMessage(err)}`,
      );
    }
  }
}

const containerInspectSchema = z.object({
  State: z
    .object({
      Status: z.string().optional(),
      OOMKilled: z.boolean().optional(),
      ExitCode: z.number().optional(),
      FinishedAt: z.string().optional(),
    })
    .optional(),
});

/** Logs the state of a container about to be replaced, calling out an OOM kill. Never throws. */
async function logReplacedContainer(
  api: DockerApi,
  container: string,
  name: string,
): Promise<void> {
  try {
    const response = await api.request("GET", `/containers/${container}/json`);
    if (!response.ok) {
      logger.warn(
        `Tester shared service ${name} (${container}): inspect before replacing returned HTTP ${response.status}`,
      );
      return;
    }
    const parsed = containerInspectSchema.safeParse(await response.json());
    const state = parsed.success ? parsed.data.State : undefined;
    const detail = `status ${state?.Status ?? "unknown"}, exit code ${state?.ExitCode ?? "unknown"}, finished at ${state?.FinishedAt ?? "unknown"}`;
    if (state?.OOMKilled) {
      logger.warn(
        `Tester shared service ${name} (${container}) was OOM-killed (${detail}); replacing it`,
      );
    } else {
      logger.info(`Tester shared service ${name} (${container}): replacing it (${detail})`);
    }
  } catch (err) {
    logger.warn(
      `Tester shared service ${name} (${container}): inspect before replacing failed: ${errorMessage(err)}`,
    );
  }
}

/** Run `task` after every earlier task on the same container has settled. */
function inContainerChain<T>(container: string, task: () => Promise<T>): Promise<T> {
  const previous = chains.get(container) ?? Promise.resolve();
  const result = previous.then(task);
  const settled: Promise<void> = result
    .then(
      () => {},
      () => {},
    )
    .then(() => {
      if (chains.get(container) === settled) chains.delete(container);
    });
  chains.set(container, settled);
  return result;
}

export interface EnsureSharedServicesOptions {
  instances: SharedInstance[];
  declared: SharedTesterServiceSpec[];
  tester: TesterConfig;
  canRecreate: () => boolean;
  deps?: ServiceLifecycleDeps;
  randomPassword?: () => string;
}

interface InstanceContext {
  api: DockerApi;
  deps: ServiceLifecycleDeps;
  canRecreate: () => boolean;
  randomPassword: () => string;
}

async function createInstance(
  ctx: InstanceContext,
  container: string,
  spec: SharedTesterServiceSpec,
  fingerprint: string,
): Promise<void> {
  await ensureImage(ctx.api, spec);
  const password = spec.slotIsolation === "mysql" ? ctx.randomPassword() : undefined;
  try {
    await createAndStart(ctx.api, container, spec, {
      ...(password !== undefined && { env: { MYSQL_ROOT_PASSWORD: password } }),
      labels: { [SETTINGS_LABEL]: fingerprint },
    });
    if (password !== undefined) rootPasswords.set(container, password);
    await waitUntilReady(container, spec, ctx.deps);
    startedContainers.add(container);
  } catch (err) {
    try {
      await removeContainer(ctx.api, container);
    } catch (removeErr) {
      logger.warn(
        `Tester shared services: failed to remove ${container} after a failed create: ${errorMessage(removeErr)}`,
      );
    }
    rootPasswords.delete(container);
    throw err;
  }
}

async function ensureInstance(ctx: InstanceContext, instance: SharedInstance): Promise<void> {
  const { spec } = instance;
  const container = sharedContainerName(spec.name, instance.slot);
  const fingerprint = settingsFingerprint(spec);
  const entry = (await listContainerEntries(ctx.api, container)).find(
    (candidate) => candidate.name === container,
  );
  if (!entry) {
    if (startedContainers.has(container)) {
      logger.warn(`Tester shared service ${spec.name} (${container}) disappeared; recreating it`);
    }
    emitRecreated(container, spec);
    await createInstance(ctx, container, spec, fingerprint);
    return;
  }

  const running = entry.state === "running";
  const passwordKnown = spec.slotIsolation !== "mysql" || rootPasswords.has(container);
  const reachable =
    running &&
    passwordKnown &&
    (await ctx.deps.probeTcp(container, spec.port, REUSE_PROBE_TIMEOUT_MS));
  const fingerprintMatches = entry.labels[SETTINGS_LABEL] === fingerprint;
  if (reachable && fingerprintMatches) return;

  if (ctx.canRecreate()) {
    await logReplacedContainer(ctx.api, container, spec.name);
    await removeContainer(ctx.api, container);
    rootPasswords.delete(container);
    emitRecreated(container, spec);
    await createInstance(ctx, container, spec, fingerprint);
    return;
  }
  if (reachable) {
    logger.warn(
      `Tester shared service ${spec.name} (${container}): settings changed; reusing the current container until no other tester run is active`,
    );
    return;
  }
  throw new TesterServiceError(
    "provision_failed",
    `Shared service ${spec.name} (${container}) is stopped or unreachable while other tester runs use it`,
    spec.name,
  );
}

/**
 * Make every requested shared instance available: reuse a running container whose settings
 * fingerprint matches, otherwise create (or, when no other run is active, recreate) it. A
 * failure removes only the container whose creation failed; containers already ensured in
 * the same call stay (they are valid shared containers), then it rethrows.
 */
export async function ensureSharedServices(
  opts: EnsureSharedServicesOptions,
): Promise<EnsuredSharedService[]> {
  const { instances, tester } = opts;
  assertServiceGuards([], opts.declared, tester);
  if (instances.length === 0) return [];
  // assertServiceGuards has already thrown launcher_missing when the URL is absent.
  const launcherUrl = tester.dockerProxyUrl;
  if (!launcherUrl) return [];

  const deps = opts.deps ?? defaultServiceLifecycleDeps;
  const ctx: InstanceContext = {
    api: buildDockerApi(launcherUrl, deps),
    deps,
    canRecreate: opts.canRecreate,
    randomPassword: opts.randomPassword ?? (() => randomBytes(24).toString("base64url")),
  };

  for (const instance of instances) {
    const container = sharedContainerName(instance.spec.name, instance.slot);
    await inContainerChain(container, () => ensureInstance(ctx, instance));
  }

  return instances.map(({ spec, slot }) => {
    const host = sharedContainerName(spec.name, slot);
    const rootPassword = spec.slotIsolation === "mysql" ? rootPasswords.get(host) : undefined;
    return {
      name: spec.name,
      ...(slot !== undefined && { slot }),
      host,
      port: spec.port,
      image: spec.image,
      tmpfs: (spec.tmpfs?.length ?? 0) > 0,
      ...(spec.slotIsolation && { slotIsolation: spec.slotIsolation }),
      ...(rootPassword !== undefined && { rootPassword }),
    };
  });
}
