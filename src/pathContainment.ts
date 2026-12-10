import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/** `relative` result is inside its base: non-empty, not climbing out, not on another drive. */
export function isContainedRelative(rel: string): boolean {
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * `child` is `parent` or lies below it. Both must already be canonical absolute paths.
 * Segment-aware: `/x/secure-backup` is not within `/x/secure`.
 */
export function isWithinOrEqual(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || isContainedRelative(rel);
}

/** Both forms name the same location, compared the way the platform does (case-insensitive on Windows). */
export function samePath(a: string, b: string): boolean {
  return relative(a, b) === "";
}

const PATH_SEPARATOR = /[\\/]/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

/** Whether `value` holds a `/` or `\` separator, whatever the host platform. */
export function hasPathSeparator(value: string): boolean {
  return PATH_SEPARATOR.test(value);
}

/** The non-empty segments of a POSIX or Windows path. */
export function pathSegments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

/** Whether a config or command value names a path rather than a bare name: `~`, `.`, a separator or a drive. */
export function looksLikePath(value: string): boolean {
  return (
    value.startsWith("~") ||
    value.startsWith(".") ||
    hasPathSeparator(value) ||
    DRIVE_PREFIX.test(value)
  );
}

export interface ContainmentDeps {
  realpath: (p: string) => Promise<string>;
}

export const defaultContainmentDeps: ContainmentDeps = {
  realpath: (p) => realpath(p),
};

function isMissingPathError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

export interface SyncContainmentDeps {
  realpathSync: (p: string) => string;
}

export const defaultSyncContainmentDeps: SyncContainmentDeps = {
  realpathSync: (p) => realpathSync(p),
};

/**
 * One step up the nearest-existing-ancestor walk after `realpath(current)` failed with `error`:
 * records `current`'s basename on `tail` and returns its parent. Rethrows anything other than a
 * missing-path error, and a missing filesystem root.
 */
function stepToParent(current: string, tail: string[], error: unknown): string {
  if (!isMissingPathError(error)) throw error;
  const parent = dirname(current);
  if (parent === current) throw error;
  tail.unshift(basename(current));
  return parent;
}

function withTail(real: string, tail: string[]): string {
  return tail.length === 0 ? real : join(real, ...tail);
}

/**
 * Absolute, symlink-resolved form of `path`. A path that does not exist is resolved through its
 * nearest existing ancestor, with the missing tail segments re-appended.
 */
export async function canonicalize(
  path: string,
  deps: ContainmentDeps = defaultContainmentDeps,
): Promise<string> {
  const tail: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return withTail(await deps.realpath(current), tail);
    } catch (error) {
      current = stepToParent(current, tail, error);
    }
  }
}

/** Synchronous `canonicalize`. */
export function canonicalizeSync(
  path: string,
  deps: SyncContainmentDeps = defaultSyncContainmentDeps,
): string {
  const tail: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      return withTail(deps.realpathSync(current), tail);
    } catch (error) {
      current = stepToParent(current, tail, error);
    }
  }
}

/** `candidate` is `root` or lies below it, after both are canonicalized. */
export async function isPathInside(
  candidate: string,
  root: string,
  deps: ContainmentDeps = defaultContainmentDeps,
): Promise<boolean> {
  const [c, r] = await Promise.all([canonicalize(candidate, deps), canonicalize(root, deps)]);
  return isWithinOrEqual(c, r);
}

/** Synchronous `isPathInside`. */
export function isPathInsideSync(
  candidate: string,
  root: string,
  deps: SyncContainmentDeps = defaultSyncContainmentDeps,
): boolean {
  return isWithinOrEqual(canonicalizeSync(candidate, deps), canonicalizeSync(root, deps));
}

/** Either path is the other or lies below it. */
export async function pathsOverlap(
  a: string,
  b: string,
  deps: ContainmentDeps = defaultContainmentDeps,
): Promise<boolean> {
  const [ca, cb] = await Promise.all([canonicalize(a, deps), canonicalize(b, deps)]);
  return isWithinOrEqual(ca, cb) || isWithinOrEqual(cb, ca);
}
