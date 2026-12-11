import { realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { getDownloadsDir, type Config, type ManagedRootName } from "../config.js";
import { isContainedRelative } from "../pathContainment.js";

/** A folder whose files Clack tracks in the file ledger. */
export interface ManagedRoot {
  name: ManagedRootName;
  dir: string;
  /** When set, every file in this root belongs to this owner (no per-owner subfolders). */
  fixedOwner?: string;
}

export const SYSTEM_OWNER = "_system";
export const TESTER_OWNER = "tester";

export interface RootsDeps {
  realpath: (p: string) => Promise<string>;
}

export const defaultRootsDeps: RootsDeps = {
  realpath: (p) => realpath(p),
};

export function pluginOwner(pluginName: string): string {
  return `plugin:${pluginName}`;
}

const PRIVATE_OWNER_PREFIX = "private+";

/**
 * The downloads folder (and ledger owner) for files fetched with `userId`'s own connection in
 * session `sessionId`; it sits beside the shared session folders, never inside one.
 */
export function privateOwner(userId: string, sessionId: string): string {
  return `${PRIVATE_OWNER_PREFIX}${userId}+${sessionId}`;
}

/** The user and session of a private folder name, or undefined for any other owner. */
export function parsePrivateOwner(
  owner: string,
): { userId: string; sessionId: string } | undefined {
  if (!owner.startsWith(PRIVATE_OWNER_PREFIX)) return undefined;
  const rest = owner.slice(PRIVATE_OWNER_PREFIX.length);
  const separator = rest.indexOf("+");
  if (separator <= 0) return undefined;
  const sessionId = rest.slice(separator + 1);
  if (sessionId.length === 0) return undefined;
  return { userId: rest.slice(0, separator), sessionId };
}

/** Every private folder name of `userId` starts with this. */
export function privateOwnerPrefix(userId: string): string {
  return `${PRIVATE_OWNER_PREFIX}${userId}+`;
}

export function getManagedRoots(config: Pick<Config, "tester">): ManagedRoot[] {
  const roots: ManagedRoot[] = [{ name: "downloads", dir: getDownloadsDir() }];
  const recordingsDir = config.tester?.recordingsDir;
  if (typeof recordingsDir === "string" && recordingsDir.length > 0) {
    roots.push({ name: "recordings", dir: resolve(recordingsDir), fixedOwner: TESTER_OWNER });
  }
  return roots;
}

export function findRoot(roots: ManagedRoot[], name: ManagedRootName): ManagedRoot | undefined {
  return roots.find((root) => root.name === name);
}

export function isSafeSegment(s: string): boolean {
  if (s.length === 0) return false;
  if (s === "." || s === "..") return false;
  return !s.includes("/") && !s.includes("\\") && !s.includes("\0");
}

export function toPosixRel(rel: string): string {
  return rel.split(sep).join("/");
}

export async function resolveInRoot(
  root: ManagedRoot,
  path: string,
  deps: RootsDeps = defaultRootsDeps,
): Promise<
  | { ok: true; realPath: string; relPath: string }
  | { ok: false; reason: "missing" | "outside"; error: string }
> {
  const candidate = resolve(root.dir, path);
  let realCandidate: string;
  let realRoot: string;
  try {
    realCandidate = await deps.realpath(candidate);
    realRoot = await deps.realpath(root.dir);
  } catch {
    return { ok: false, reason: "missing", error: `File not found: ${path}` };
  }
  const rel = relative(realRoot, realCandidate);
  if (!isContainedRelative(rel)) {
    return {
      ok: false,
      reason: "outside",
      error: `Path is outside the managed ${root.name} folder`,
    };
  }
  return { ok: true, realPath: realCandidate, relPath: toPosixRel(rel) };
}

export function ownerOf(root: ManagedRoot, relPath: string): string {
  return root.fixedOwner ?? relPath.split("/")[0] ?? "";
}
