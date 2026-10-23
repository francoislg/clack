import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { fileExists } from "../fs.js";
import { DIR_MODE, FILE_MODE, getSecureDirSync } from "../secureDir.js";
import { createRecordStore } from "../state/resilientStore.js";
import type { SealedSecret } from "./crypto.js";

const sealedSecretZod = z.object({
  iv: z.string(),
  ciphertext: z.string(),
  tag: z.string(),
});

const connectionGrantZod = z.object({
  userId: z.string(),
  provider: z.string(),
  /** Absent for a provider that declares no account check. */
  account: z.string().optional(),
  scopes: z.array(z.string()),
  features: z.array(z.string()),
  /** Not read by any gate; kept so a stored value round-trips unchanged. */
  contexts: z.array(z.string()).optional(),
  status: z.enum(["active", "expired"]),
  connectedAt: z.string(),
  lastUsedAt: z.string().optional(),
  secret: sealedSecretZod,
});

/** One user's grant to one provider. Holds the sealed refresh token only, never an access token. */
export type ConnectionGrant = z.infer<typeof connectionGrantZod>;

export interface ConnectionStoreDeps {
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, data: string, options: { mode: number }) => Promise<void>;
  mkdir: (
    path: string,
    options: { recursive: boolean; mode: number },
  ) => Promise<string | undefined>;
  fileExists: (path: string) => Promise<boolean>;
}

const defaultConnectionStoreDeps: ConnectionStoreDeps = {
  readFile: (path) => readFile(path, "utf-8"),
  writeFile: (path, data, options) => writeFile(path, data, options),
  mkdir: (path, options) => mkdir(path, options),
  fileExists: (path) => fileExists(path),
};

let deps = defaultConnectionStoreDeps;

export function setConnectionStoreDeps(d: ConnectionStoreDeps): void {
  deps = d;
  store.clearCache();
}

export function resetConnectionStoreDeps(): void {
  setConnectionStoreDeps(defaultConnectionStoreDeps);
}

export function connectionKey(userId: string, provider: string): string {
  return `${userId}|${provider}`;
}

const store = createRecordStore<ConnectionGrant>({
  storeId: "connections",
  label: "user connections",
  getPath: () => join(getSecureDirSync(), "secrets", "connections.json"),
  entrySchema: connectionGrantZod,
  snapshotWithDepsWriter: true,
  deps: {
    readFile: (path) => deps.readFile(path),
    writeFile: (path, data) => deps.writeFile(path, data, { mode: FILE_MODE }),
    fileExists: (path) => deps.fileExists(path),
    mkdir: (path, opts) => deps.mkdir(path, { recursive: opts.recursive, mode: DIR_MODE }),
  },
});

export async function getConnection(
  userId: string,
  provider: string,
): Promise<ConnectionGrant | null> {
  const entries = await store.load();
  return entries[connectionKey(userId, provider)] ?? null;
}

export async function listConnections(userId: string): Promise<ConnectionGrant[]> {
  return (await listAllConnections()).filter((grant) => grant.userId === userId);
}

export async function listAllConnections(): Promise<ConnectionGrant[]> {
  return Object.values(await store.load());
}

let mutationChain: Promise<void> = Promise.resolve();

/** Run each mutation after the previous one settles, so each starts from the latest state. */
function serialize(mutation: () => Promise<boolean>): Promise<boolean> {
  const result = mutationChain.then(mutation, mutation);
  mutationChain = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Insert or replace the grant at its `(userId, provider)` key, keeping only the schema's fields
 * so no extra field (an access token) is persisted. False when the store is frozen.
 */
export function upsertConnection(grant: ConnectionGrant): Promise<boolean> {
  const entry = connectionGrantZod.parse(grant);
  return serialize(async () => {
    const entries = await store.load();
    return store.save({ ...entries, [connectionKey(entry.userId, entry.provider)]: entry });
  });
}

/** Remove the grant. False when there was none or the store is frozen. */
export function deleteConnection(userId: string, provider: string): Promise<boolean> {
  return serialize(async () => {
    const entries = await store.load();
    const key = connectionKey(userId, provider);
    if (!(key in entries)) return false;
    const { [key]: _removed, ...rest } = entries;
    return store.save(rest);
  });
}

function updateGrant(
  userId: string,
  provider: string,
  patch: Partial<ConnectionGrant>,
): Promise<boolean> {
  return serialize(async () => {
    const entries = await store.load();
    const key = connectionKey(userId, provider);
    const grant = entries[key];
    if (!grant) return false;
    return store.save({ ...entries, [key]: { ...grant, ...patch } });
  });
}

/** Set the grant's status to `expired`. False when there was none or the store is frozen. */
export function markConnectionExpired(userId: string, provider: string): Promise<boolean> {
  return updateGrant(userId, provider, { status: "expired" });
}

/** Replace an active grant's features. False when there is no active grant or the store is frozen. */
export function setConnectionFeatures(
  userId: string,
  provider: string,
  features: string[],
): Promise<boolean> {
  return serialize(async () => {
    const entries = await store.load();
    const key = connectionKey(userId, provider);
    const grant = entries[key];
    if (grant?.status !== "active") return false;
    return store.save({ ...entries, [key]: { ...grant, features } });
  });
}

/** Replace the grant's sealed secret. False when there was none or the store is frozen. */
export function updateConnectionSecret(
  userId: string,
  provider: string,
  secret: SealedSecret,
): Promise<boolean> {
  return updateGrant(userId, provider, { secret: sealedSecretZod.parse(secret) });
}
