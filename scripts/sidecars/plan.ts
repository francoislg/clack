import { createHash } from "node:crypto";

import {
  SIDECAR_CONTAINER_PREFIX,
  sidecarContainerName,
  sidecarNetworkName,
} from "../../src/sidecars/names.js";
import type { SidecarEntry, SidecarsFile } from "../../src/sidecars/schema.js";

export interface ObservedContainer {
  name: string;
  hashLabel: string | undefined;
  running: boolean;
}

export interface ObservedState {
  /** Only containers named clack-sc-*. */
  containers: ObservedContainer[];
  /** Only networks named clack-sc-*. */
  networks: string[];
  /** "<sidecar>/<file>" → sha256 hex; undefined when the file is missing. */
  credentialHashes: Record<string, string | undefined>;
  /** Sidecar name → its token (hex); undefined when absent. */
  tokens: Record<string, string | undefined>;
}

export interface PlanInput {
  sidecars: SidecarsFile;
  /** Sidecar name → the image reference to run. */
  images: Record<string, string>;
  observed: ObservedState;
}

export type SidecarAction =
  | { kind: "createToken"; name: string }
  | { kind: "createNetwork"; name: string; network: string }
  | {
      kind: "recreate";
      name: string;
      container: string;
      image: string;
      hash: string;
      entry: SidecarEntry;
      reason: "missing" | "changed" | "stopped";
    }
  | { kind: "removeContainer"; container: string }
  | { kind: "removeNetwork"; network: string };

export type Plan =
  | { ok: true; actions: SidecarAction[]; unchanged: string[] }
  | { ok: false; missingCredentials: string[] };

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([key, inner]) => [key, sortKeys(inner)]));
  }
  return value;
}

export function sidecarHash(
  entry: SidecarEntry,
  image: string,
  credentialHash: string | undefined,
  token: string,
): string {
  const stable = JSON.stringify(sortKeys({ entry, image, credentialHash, token }));
  return createHash("sha256").update(stable).digest("hex");
}

function credentialKey(name: string, entry: SidecarEntry): string | undefined {
  return entry.credential === undefined ? undefined : `${name}/${entry.credential}`;
}

function recreateReason(
  current: ObservedContainer | undefined,
  hash: string,
): "missing" | "changed" | "stopped" | undefined {
  if (current === undefined) return "missing";
  if (current.hashLabel !== hash) return "changed";
  if (!current.running) return "stopped";
  return undefined;
}

export function planSidecars(input: PlanInput): Plan {
  const { sidecars, images, observed } = input;
  const names = Object.keys(sidecars).sort();

  const missingCredentials = names
    .map((name) => credentialKey(name, sidecars[name]))
    .filter(
      (key): key is string => key !== undefined && observed.credentialHashes[key] === undefined,
    );
  if (missingCredentials.length > 0) {
    return { ok: false, missingCredentials: missingCredentials.sort() };
  }

  const createTokens: SidecarAction[] = [];
  const createNetworks: SidecarAction[] = [];
  const recreates: SidecarAction[] = [];
  const unchanged: string[] = [];
  const observedNetworks = new Set(observed.networks);
  const containersByName = new Map(observed.containers.map((c) => [c.name, c]));

  for (const name of names) {
    const entry = sidecars[name];
    const network = sidecarNetworkName(name);
    const container = sidecarContainerName(name);
    const image = images[name];
    if (image === undefined) throw new Error(`no image resolved for sidecar ${name}`);

    if (observed.tokens[name] === undefined) createTokens.push({ kind: "createToken", name });
    if (!observedNetworks.has(network)) {
      createNetworks.push({ kind: "createNetwork", name, network });
    }

    const key = credentialKey(name, entry);
    const credentialHash = key === undefined ? undefined : observed.credentialHashes[key];
    const hash = sidecarHash(entry, image, credentialHash, observed.tokens[name] ?? "");
    const reason = recreateReason(containersByName.get(container), hash);
    if (reason === undefined) {
      unchanged.push(name);
    } else {
      recreates.push({ kind: "recreate", name, container, image, hash, entry, reason });
    }
  }

  const listedContainers = new Set(names.map(sidecarContainerName));
  const listedNetworks = new Set(names.map(sidecarNetworkName));
  const removeContainers: SidecarAction[] = observed.containers
    .map((c) => c.name)
    .filter((c) => c.startsWith(SIDECAR_CONTAINER_PREFIX) && !listedContainers.has(c))
    .sort()
    .map((container) => ({ kind: "removeContainer", container }));
  const removeNetworks: SidecarAction[] = observed.networks
    .filter((n) => n.startsWith(SIDECAR_CONTAINER_PREFIX) && !listedNetworks.has(n))
    .sort()
    .map((network) => ({ kind: "removeNetwork", network }));

  return {
    ok: true,
    actions: [
      ...createTokens,
      ...createNetworks,
      ...recreates,
      ...removeContainers,
      ...removeNetworks,
    ],
    unchanged,
  };
}
