import { readFileSync, realpathSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";
import { parse } from "dotenv";
import { logger } from "./logger.js";
import { isWithinOrEqual } from "./pathContainment.js";
import { registerSecret } from "./secretRedaction.js";
import { getSecureDirSync, isMissing, isPlainPluginName } from "./secureDir.js";

/** The filesystem calls `readPluginSecret` makes, injectable so unit tests never touch a real disk. */
export interface PluginSecretsFs {
  statSync(path: string): Pick<Stats, "mtimeMs" | "size">;
  realpathSync(path: string): string;
  readFileSync(path: string, encoding: "utf8"): string;
}

export interface PluginSecretsDeps {
  fs: PluginSecretsFs;
  getSecureDirSync: () => string;
  registerSecret: (value: string) => void;
  warn: (...args: unknown[]) => void;
}

const defaultFs: PluginSecretsFs = {
  statSync: (path) => statSync(path),
  realpathSync: (path) => realpathSync(path),
  readFileSync: (path, encoding) => readFileSync(path, encoding),
};

function defaultDeps(): PluginSecretsDeps {
  return {
    fs: defaultFs,
    getSecureDirSync,
    registerSecret,
    warn: (...args) => logger.warn(...args),
  };
}

interface CachedEnv {
  mtimeMs: number;
  size: number;
  values: Record<string, string>;
}

const cache = new Map<string, CachedEnv>();

/** Drops every parsed plugin `.env` (tests only). */
export function clearPluginSecretsCache(): void {
  cache.clear();
}

/**
 * False when `path` or `base` can no longer be resolved (removed after the stat): the caller treats
 * it as a missing file. Throws when `path` resolves outside `base`.
 */
function assertInside(base: string, path: string, deps: PluginSecretsDeps): boolean {
  let realBase: string;
  let realPath: string;
  try {
    realBase = deps.fs.realpathSync(base);
    realPath = deps.fs.realpathSync(path);
  } catch (error) {
    if (!isMissing(error)) deps.warn(`Could not resolve plugin secrets path ${path}:`, error);
    return false;
  }
  if (!isWithinOrEqual(realPath, realBase)) {
    throw new Error(`Plugin secrets path ${path} resolves outside ${base}`);
  }
  return true;
}

function loadValues(file: string, stat: Pick<Stats, "mtimeMs" | "size">, deps: PluginSecretsDeps) {
  const cached = cache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.values;
  let values: Record<string, string> = {};
  try {
    values = parse(deps.fs.readFileSync(file, "utf8"));
  } catch (error) {
    deps.warn(`Could not read plugin secrets file ${file}:`, error);
  }
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, values });
  return values;
}

/**
 * `key` from `<secure>/plugins/<pluginName>/.env`, re-parsed when the file's mtime or size changes.
 * Undefined when the file or key is missing (including a file removed mid-read) or the file is unreadable; throws on a non-plain plugin
 * name or a path that resolves outside `<secure>/plugins`. The returned value is registered for redaction.
 */
export function readPluginSecret(
  pluginName: string,
  key: string,
  deps: PluginSecretsDeps = defaultDeps(),
): string | undefined {
  if (!isPlainPluginName(pluginName)) {
    throw new Error(`Invalid plugin name for a secrets file: ${pluginName}`);
  }
  const base = join(deps.getSecureDirSync(), "plugins");
  const folder = join(base, pluginName);
  const file = join(folder, ".env");
  let stat: Pick<Stats, "mtimeMs" | "size">;
  try {
    stat = deps.fs.statSync(file);
  } catch (error) {
    if (!isMissing(error)) deps.warn(`Could not stat plugin secrets file ${file}:`, error);
    return undefined;
  }
  if (!assertInside(base, folder, deps) || !assertInside(base, file, deps)) return undefined;
  const value = loadValues(file, stat, deps)[key];
  if (value !== undefined) deps.registerSecret(value);
  return value;
}
