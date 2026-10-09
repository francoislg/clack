import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { logger } from "./logger.js";
import { errorMessage } from "./errors.js";
import { isWithinOrEqual } from "./pathContainment.js";
import {
  DIR_MODE,
  FILE_MODE,
  defaultSecureDirDeps,
  getAuthDir,
  githubCredentialsZod,
  isMissing,
  resolveSecureDir,
  type SecureDirDeps,
  type SecureDirFs,
} from "./secureDir.js";

const POINTER_MODE = 0o644;
const POINTER_FILE = "MOVED.txt";

async function readIfExists(fs: SecureDirFs, path: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function fileExists(fs: SecureDirFs, path: string): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isFile();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function conflictError(name: string, legacyDir: string, authDir: string, reason: string): Error {
  return new Error(
    `Credential relocation conflict for "${name}": ${reason}. ${join(legacyDir, name)} was kept; resolve it against ${join(authDir, name)} and restart.`,
  );
}

type MoveOutcome = "moved" | "alreadyMoved";

/** Moves `<legacyDir>/<name>` to `<authDir>/<name>`; `name` is a path relative to both. */
async function moveOne(
  fs: SecureDirFs,
  name: string,
  legacyDir: string,
  authDir: string,
): Promise<MoveOutcome> {
  const source = join(legacyDir, name);
  const target = join(authDir, name);
  const content = await fs.readFile(source);
  const existing = await readIfExists(fs, target);
  if (existing) {
    if (!existing.equals(content)) {
      throw conflictError(name, legacyDir, authDir, "both locations hold different content");
    }
    await fs.unlink(source);
    return "alreadyMoved";
  }
  const parent = dirname(target);
  if (parent !== authDir) await fs.mkdir(parent, { recursive: true, mode: DIR_MODE });
  await fs.writeFile(target, content, { mode: FILE_MODE, flag: "wx" });
  const written = await fs.readFile(target);
  if (!written.equals(content)) {
    await fs.unlink(target);
    throw conflictError(name, legacyDir, authDir, "the written copy failed verification");
  }
  await fs.unlink(source);
  return "moved";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches `data/auth/<path>` (nested segments allowed), `./data/auth/<path>` or `<cwd>/data/auth/<name>`, not inside a longer path. */
function legacyReferencePattern(cwd: string): RegExp {
  return new RegExp(
    `(?<![\\w./-])(?:${escapeRegExp(cwd)}/)?(?:\\./)?data/auth/([\\w.-]+(?:/[\\w.-]+)*)`,
    "g",
  );
}

/** Rewrites old-location references whose target file now exists under `authDir`. */
async function rewriteReferences(
  fs: SecureDirFs,
  text: string,
  cwd: string,
  authDir: string,
): Promise<string> {
  const pattern = legacyReferencePattern(cwd);
  const names = new Set(Array.from(text.matchAll(pattern), (match) => match[1]));
  const existing = new Set<string>();
  for (const name of names) {
    if (await fileExists(fs, join(authDir, name))) existing.add(name);
  }
  return text.replace(pattern, (whole, name: string) =>
    existing.has(name) ? join(authDir, name) : whole,
  );
}

/** One `KEY=VALUE` line of a `.env` file, split so the value can be replaced byte-exactly. */
interface EnvEntry {
  prefix: string;
  key: string;
  quote: string;
  value: string;
  suffix: string;
}

const ENV_LINE = /^(\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=\s*)(.*)$/s;
const QUOTED_VALUE = /^(["'])(.*?)\1(.*)$/s;
const BARE_VALUE = /^([^\s#]*)(.*)$/s;

function parseEnvLine(line: string): EnvEntry | null {
  const match = ENV_LINE.exec(line);
  if (!match) return null;
  const [, prefix, key, rest] = match;
  const quoted = QUOTED_VALUE.exec(rest);
  if (quoted) return { prefix, key, quote: quoted[1], value: quoted[2], suffix: quoted[3] };
  const bare = BARE_VALUE.exec(rest);
  if (!bare) return null;
  return { prefix, key, quote: "", value: bare[1], suffix: bare[2] };
}

function formatEnvLine(entry: EnvEntry, value: string): string {
  return `${entry.prefix}${entry.quote}${value}${entry.quote}${entry.suffix}`;
}

/**
 * Directories a relative credential path resolves against, in order: the MCP child's cwd
 * (`<cwd>/data/repositories`, where query runs start) and the app cwd.
 */
function credentialPathBases(cwd: string): string[] {
  return [resolve(cwd, "data", "repositories"), cwd];
}

function isRelativePathValue(value: string): boolean {
  return (
    value !== "" &&
    !isAbsolute(value) &&
    !value.includes("://") &&
    (value.includes("/") || value.startsWith("."))
  );
}

/**
 * The secure path for a relative `value` that resolves, against one of the credential path
 * bases, to a file under the legacy folder that now exists under `authDir`; `null` otherwise.
 */
async function relocatedRelativePath(
  fs: SecureDirFs,
  value: string,
  cwd: string,
  authDir: string,
): Promise<string | null> {
  if (!isRelativePathValue(value)) return null;
  const legacyDir = resolve(cwd, "data", "auth");
  for (const base of credentialPathBases(cwd)) {
    const resolved = resolve(base, value);
    if (!isWithinOrEqual(resolved, legacyDir)) continue;
    const rel = relative(legacyDir, resolved);
    if (rel === "") continue;
    const target = join(authDir, rel);
    if (await fileExists(fs, target)) return target;
  }
  return null;
}

async function rewriteRelativeLine(
  fs: SecureDirFs,
  line: string,
  cwd: string,
  authDir: string,
): Promise<string> {
  const entry = parseEnvLine(line);
  if (!entry) return line;
  const target = await relocatedRelativePath(fs, entry.value, cwd, authDir);
  return target === null ? line : formatEnvLine(entry, target);
}

interface EnvChange {
  key: string;
  from: string;
  to: string;
}

/** Keys whose value differs between two line-aligned versions of a `.env` text. */
function changedEntries(before: string[], after: string[]): EnvChange[] {
  const changes: EnvChange[] = [];
  before.forEach((line, index) => {
    const old = parseEnvLine(line);
    const next = parseEnvLine(after[index] ?? "");
    if (old && next && old.key === next.key && old.value !== next.value) {
      changes.push({ key: old.key, from: old.value, to: next.value });
    }
  });
  return changes;
}

/**
 * Points variables already set to an old `.env` value (docker `--env-file` sets them before the
 * app starts, and dotenv does not override them) at the rewritten value.
 */
function syncProcessEnv(env: NodeJS.ProcessEnv, changes: EnvChange[]): void {
  const updated = changes.filter(({ key, from }) => env[key] === from);
  for (const { key, to } of updated) env[key] = to;
  if (updated.length > 0) {
    const keys = updated.map(({ key }) => key).join(", ");
    logger.info(`Updated rewritten credential paths in the process environment: ${keys}`);
  }
}

async function rewriteEnvFile(deps: SecureDirDeps, authDir: string): Promise<void> {
  const { fs, cwd } = deps;
  const path = join(authDir, ".env");
  const content = await readIfExists(fs, path);
  if (!content) return;
  const original = content.toString("utf8");
  const literal = await rewriteReferences(fs, original, cwd, authDir);
  const lines: string[] = [];
  for (const line of literal.split("\n")) {
    lines.push(await rewriteRelativeLine(fs, line, cwd, authDir));
  }
  const rewritten = lines.join("\n");
  if (rewritten === original) return;
  await fs.writeFile(path, rewritten, { mode: FILE_MODE });
  const changes = changedEntries(original.split("\n"), lines);
  const keys = changes.map(({ key }) => key).join(", ");
  logger.info(`Rewrote legacy credential references in ${path}: ${keys}`);
  syncProcessEnv(deps.env, changes);
}

async function rewriteGithubJson(fs: SecureDirFs, cwd: string, authDir: string): Promise<void> {
  const path = join(authDir, "github.json");
  const content = await readIfExists(fs, path);
  if (!content) return;
  let raw: unknown;
  try {
    raw = JSON.parse(content.toString("utf8"));
  } catch {
    logger.warn(`${path} is not valid JSON; privateKeyPath was not rewritten`);
    return;
  }
  const parsed = githubCredentialsZod.safeParse(raw);
  if (!parsed.success) {
    logger.warn(`${path} has an unexpected shape; privateKeyPath was not rewritten`);
    return;
  }
  const { privateKeyPath } = parsed.data;
  if (privateKeyPath === undefined) return;
  const rewritten = await rewriteReferences(fs, privateKeyPath, cwd, authDir);
  if (rewritten === privateKeyPath) return;
  const updated = { ...parsed.data, privateKeyPath: rewritten };
  await fs.writeFile(path, `${JSON.stringify(updated, null, 2)}\n`, { mode: FILE_MODE });
  logger.info(`Rewrote privateKeyPath in ${path}`);
}

const POINTER_TEXT =
  "Credentials no longer live here. They are in the credentials directory set by CLACK_SECURE_DIR (default ./secure), under auth/.\n";

/**
 * Moves every regular file under `data/auth` (subdirectories included, recreated `0700`) into
 * `<secure>/auth`, file by file, then rewrites
 * old-location references in `<secure>/auth/.env` and `github.json`: `data/auth/...` spellings,
 * and `.env` values holding a relative path that resolves into `data/auth` from the MCP cwd
 * (`data/repositories`) or the app cwd. A rewritten `.env` variable that `deps.env` holds at its
 * old value is updated to the new one. The rewrite runs on every
 * call, so a run interrupted after the moves is completed by the next one. Idempotent: writes
 * nothing when there is nothing to move or rewrite. Throws, naming the file, on any conflict.
 * Symlinks are left in place, each logged as a warning.
 */
export async function relocateLegacyCredentials(
  deps: SecureDirDeps = defaultSecureDirDeps(),
): Promise<void> {
  await moveLegacyFiles(deps);
  const authDir = join(await resolveSecureDir(deps), "auth");
  await rewriteEnvFile(deps, authDir);
  await rewriteGithubJson(deps.fs, deps.cwd, authDir);
}

/** The pointer file and the tracked templates (`.gitkeep`, `*.example*`) stay in `data/auth`. */
function isNotACredential(name: string): boolean {
  return name === POINTER_FILE || name === ".gitkeep" || /(^|\.)example(\.|$)/.test(name);
}

/**
 * Relative paths of the regular files under `legacyDir/<relDir>`, walking subdirectories.
 * Symlinks are skipped with a warning; `entries` are the names already read from that directory.
 */
async function collectCandidates(
  fs: SecureDirFs,
  legacyDir: string,
  relDir: string,
  entries: string[],
): Promise<string[]> {
  const candidates: string[] = [];
  for (const name of [...entries].sort()) {
    const rel = relDir ? join(relDir, name) : name;
    const stat = await fs.lstat(join(legacyDir, rel));
    if (stat.isSymbolicLink()) {
      logger.warn(
        `Skipped symlink data/auth/${rel} during credential relocation: it was left in place and is not loaded from there`,
      );
      continue;
    }
    if (stat.isDirectory()) {
      const children = await fs.readdir(join(legacyDir, rel));
      candidates.push(...(await collectCandidates(fs, legacyDir, rel, children)));
    } else if (stat.isFile() && !isNotACredential(name)) {
      candidates.push(rel);
    }
  }
  return candidates;
}

async function moveLegacyFiles(deps: SecureDirDeps): Promise<void> {
  const { fs, cwd } = deps;
  const legacyDir = resolve(cwd, "data", "auth");
  let entries: string[];
  try {
    entries = await fs.readdir(legacyDir);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  const candidates = await collectCandidates(fs, legacyDir, "", entries);
  if (candidates.length === 0) return;

  const authDir = await getAuthDir(deps);
  const moved: string[] = [];
  const alreadyMoved: string[] = [];
  for (const name of candidates) {
    const outcome = await moveOne(fs, name, legacyDir, authDir);
    (outcome === "moved" ? moved : alreadyMoved).push(name);
  }
  if (moved.length > 0) logger.info(`Moved credentials to ${authDir}: ${moved.join(", ")}`);
  if (alreadyMoved.length > 0) {
    logger.info(`Removed already-moved credentials from ${legacyDir}: ${alreadyMoved.join(", ")}`);
  }

  if (!entries.includes(POINTER_FILE)) {
    await fs.writeFile(join(legacyDir, POINTER_FILE), POINTER_TEXT, {
      mode: POINTER_MODE,
      flag: "wx",
    });
  }
}

const CREDENTIAL_KEY_SUFFIXES = ["_CREDENTIALS", "_FILE", "_PATH", "_KEY_FILE", "_DIR"];
const CREDENTIAL_EXTENSIONS = [".json", ".pem", ".key"];

function isCredentialPathEntry(key: string, value: string): boolean {
  if (value.includes("://")) return false;
  if (!isAbsolute(value) && !isRelativePathValue(value)) return false;
  return (
    CREDENTIAL_KEY_SUFFIXES.some((suffix) => key.endsWith(suffix)) ||
    CREDENTIAL_EXTENSIONS.some((extension) => value.endsWith(extension))
  );
}

async function pathExists(fs: SecureDirFs, path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOTDIR"
    ) {
      return false;
    }
    throw error;
  }
}

async function anyPathExists(fs: SecureDirFs, paths: string[]): Promise<boolean> {
  for (const path of paths) {
    if (await pathExists(fs, path)) return true;
  }
  return false;
}

/**
 * Warns, by key name and resolved path, about each `<secure>/auth/.env` variable naming a
 * credential path (key ending in `_CREDENTIALS`, `_FILE`, `_PATH`, `_KEY_FILE` or `_DIR`, or a
 * `.json`/`.pem`/`.key` value) when nothing exists there. A relative path is tried against the
 * MCP cwd (`data/repositories`) and the app cwd.
 */
export async function warnMissingCredentialPaths(
  deps: SecureDirDeps = defaultSecureDirDeps(),
): Promise<void> {
  try {
    const authDir = join(await resolveSecureDir(deps), "auth");
    const content = await readIfExists(deps.fs, join(authDir, ".env"));
    if (!content) return;
    for (const line of content.toString("utf8").split("\n")) {
      const entry = parseEnvLine(line);
      if (!entry || !isCredentialPathEntry(entry.key, entry.value)) continue;
      const candidates = isAbsolute(entry.value)
        ? [entry.value]
        : credentialPathBases(deps.cwd).map((base) => resolve(base, entry.value));
      if (await anyPathExists(deps.fs, candidates)) continue;
      logger.warn(
        `Credential path ${entry.key} points at a missing file: ${candidates.join(" or ")}`,
      );
    }
  } catch (error) {
    logger.warn(`Could not check credential paths in the credentials .env: ${errorMessage(error)}`);
  }
}
