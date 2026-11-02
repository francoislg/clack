import * as nodeFs from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";
import { pathsOverlap } from "./pathContainment.js";

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

/** The filesystem calls this module makes, injectable so unit tests never touch a real disk. */
export interface SecureDirFs {
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<string | undefined>;
  realpath(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
  lstat(path: string): Promise<{
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }>;
  readFile(path: string): Promise<Buffer>;
  writeFile(
    path: string,
    data: Buffer | string,
    options: { mode: number; flag?: string },
  ): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface SecureDirDeps {
  env: NodeJS.ProcessEnv;
  cwd: string;
  fs: SecureDirFs;
}

const defaultFs: SecureDirFs = {
  mkdir: (path, options) => nodeFs.mkdir(path, options),
  realpath: (path) => nodeFs.realpath(path),
  readdir: (path) => nodeFs.readdir(path),
  lstat: (path) => nodeFs.lstat(path),
  readFile: (path) => nodeFs.readFile(path),
  writeFile: (path, data, options) => nodeFs.writeFile(path, data, options),
  unlink: (path) => nodeFs.unlink(path),
};

export function defaultSecureDirDeps(): SecureDirDeps {
  return { env: process.env, cwd: process.cwd(), fs: defaultFs };
}

export function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** The file's bytes, or `null` when it does not exist; any other read error is thrown. */
export async function readIfExists(
  fs: { readFile(path: string): Promise<Buffer> },
  path: string,
): Promise<Buffer | null> {
  try {
    return await fs.readFile(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/**
 * Resolves `CLACK_SECURE_DIR` (default `<cwd>/secure`), creates it `0700` when missing and returns
 * its canonical path. Throws when it equals, lies inside, or contains the data directory.
 */
export async function resolveSecureDir(
  deps: SecureDirDeps = defaultSecureDirDeps(),
): Promise<string> {
  const configured = resolve(deps.cwd, deps.env.CLACK_SECURE_DIR || "secure");
  const dataDir = resolve(deps.cwd, "data");
  await deps.fs.mkdir(configured, { recursive: true, mode: DIR_MODE });
  const secureDir = await deps.fs.realpath(configured);
  if (await pathsOverlap(secureDir, dataDir, { realpath: deps.fs.realpath })) {
    throw new Error(
      `CLACK_SECURE_DIR (${configured}, canonical ${secureDir}) must not equal, lie inside, or contain the data directory (${dataDir}). Point CLACK_SECURE_DIR at a directory outside data/.`,
    );
  }
  return secureDir;
}

let cachedSecureDir: Promise<string> | undefined;

/** Cached `resolveSecureDir()` with the process environment and cwd. A failed call is not cached. */
export function getSecureDir(): Promise<string> {
  if (!cachedSecureDir) {
    const pending = resolveSecureDir();
    cachedSecureDir = pending;
    pending.catch(() => {
      if (cachedSecureDir === pending) cachedSecureDir = undefined;
    });
  }
  return cachedSecureDir;
}

async function ensureSubdir(name: string, deps?: SecureDirDeps): Promise<string> {
  const secureDir = deps ? await resolveSecureDir(deps) : await getSecureDir();
  const dir = join(secureDir, name);
  await (deps?.fs ?? defaultFs).mkdir(dir, { recursive: true, mode: DIR_MODE });
  return dir;
}

/** `<secure>/auth`, created `0700`. */
export function getAuthDir(deps?: SecureDirDeps): Promise<string> {
  return ensureSubdir("auth", deps);
}

/** `<secure>/secrets`, created `0700`. */
export function getSecretsDir(deps?: SecureDirDeps): Promise<string> {
  return ensureSubdir("secrets", deps);
}

/** A plugin name usable as one path segment: letters, digits, `_` and `-`, not starting with `_`/`-`. */
export function isPlainPluginName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]*$/i.test(name);
}

/** `<secure>/plugins/<name>`, created `0700`. Throws on a name that is not a plain path segment. */
export function getPluginSecretsDir(name: string, deps?: SecureDirDeps): Promise<string> {
  if (!isPlainPluginName(name)) {
    return Promise.reject(new Error(`Invalid plugin name for a secrets directory: ${name}`));
  }
  return ensureSubdir(join("plugins", name), deps);
}

let initializedSecureDir: string | undefined;

/**
 * Resolves the credentials directory and its `auth/` and `secrets/` subdirectories once at boot,
 * so synchronous readers can use `getSecureDirSync` / `getAuthDirSync`.
 */
export async function initSecureDir(): Promise<string> {
  await getAuthDir();
  await getSecretsDir();
  initializedSecureDir = await getSecureDir();
  return initializedSecureDir;
}

/** The credentials directory resolved by `initSecureDir`. Throws when it has not run. */
export function getSecureDirSync(): string {
  if (initializedSecureDir === undefined) {
    throw new Error("initSecureDir() must run before the credentials directory is read");
  }
  return initializedSecureDir;
}

/** `<secure>/auth`, after `initSecureDir`. */
export function getAuthDirSync(): string {
  return join(getSecureDirSync(), "auth");
}

/**
 * The sidecar secrets directory: `CLACK_SIDECAR_SECRETS_DIR` (default `<cwd>/secure-sidecars`).
 * Only sidecars mount it; on the host, agent file tools must not open it.
 */
export function getSidecarSecretsDir(
  deps: Pick<SecureDirDeps, "env" | "cwd"> = defaultSecureDirDeps(),
): string {
  return resolve(deps.cwd, deps.env.CLACK_SIDECAR_SECRETS_DIR || "secure-sidecars");
}

/** github.json fields read by the GitHub loader and the credential relocation; unknown keys are kept. */
export const githubCredentialsZod = z.looseObject({ privateKeyPath: z.string().optional() });
