import { dirname, join, resolve } from "node:path";
import { logger } from "./logger.js";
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

async function rewriteEnvFile(fs: SecureDirFs, cwd: string, authDir: string): Promise<void> {
  const path = join(authDir, ".env");
  const content = await readIfExists(fs, path);
  if (!content) return;
  const original = content.toString("utf8");
  const rewritten = await rewriteReferences(fs, original, cwd, authDir);
  if (rewritten === original) return;
  await fs.writeFile(path, rewritten, { mode: FILE_MODE });
  logger.info(`Rewrote data/auth references in ${path}`);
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
 * old-location references in `<secure>/auth/.env` and `github.json`. The rewrite runs on every
 * call, so a run interrupted after the moves is completed by the next one. Idempotent: writes
 * nothing when there is nothing to move or rewrite. Throws, naming the file, on any conflict.
 * Symlinks are left in place, each logged as a warning.
 */
export async function relocateLegacyCredentials(
  deps: SecureDirDeps = defaultSecureDirDeps(),
): Promise<void> {
  await moveLegacyFiles(deps);
  const authDir = join(await resolveSecureDir(deps), "auth");
  await rewriteEnvFile(deps.fs, deps.cwd, authDir);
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
