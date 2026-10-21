import * as nodeFs from "node:fs/promises";
import { join } from "node:path";
import { parse } from "dotenv";
import { logger } from "./logger.js";
import { errorMessage } from "./errors.js";
import { FILE_MODE, getAuthDir, getPluginSecretsDir, readIfExists } from "./secureDir.js";

/** Credential keys in `<secure>/auth/.env` that belong to one plugin's own `.env`. */
export const PLUGIN_SECRET_KEYS: Readonly<Record<string, string>> = {
  BRAVE_API_KEY: "brave-image-search",
  TMDB_READ_TOKEN: "tmdb-image-search",
  GEMINI_API_KEY: "gemini-image",
  GIPHY_API_KEY: "giphy",
  GIF_TENOR_API_KEY: "tenor-gif",
};

/** The filesystem calls this module makes, injectable so unit tests never touch a real disk. */
export interface PluginSecretsRelocationFs {
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
}

export interface PluginSecretsRelocationDeps {
  fs: PluginSecretsRelocationFs;
  getAuthDir: () => Promise<string>;
  getPluginSecretsDir: (plugin: string) => Promise<string>;
  logger: Pick<typeof logger, "info" | "warn">;
}

const defaultFs: PluginSecretsRelocationFs = {
  readFile: (path) => nodeFs.readFile(path),
  writeFile: (path, data, options) => nodeFs.writeFile(path, data, options),
  chmod: (path, mode) => nodeFs.chmod(path, mode),
};

function defaultDeps(): PluginSecretsRelocationDeps {
  return {
    fs: defaultFs,
    getAuthDir: () => getAuthDir(),
    getPluginSecretsDir: (plugin) => getPluginSecretsDir(plugin),
    logger,
  };
}

/**
 * A `KEY=value` line that `dotenv.parse` reads back as exactly `value`. dotenv takes single- and
 * backtick-quoted values literally and only unescapes `\n` / `\r` inside double quotes, so the
 * first quoting that round-trips wins; `null` when none does.
 */
function formatEnvLine(key: string, value: string): string | null {
  const candidates = [
    `'${value}'`,
    `\`${value}\``,
    `"${value.replace(/\r/g, "\\r").replace(/\n/g, "\\n")}"`,
  ];
  for (const quoted of candidates) {
    const line = `${key}=${quoted}`;
    if (parse(line)[key] === value) return line;
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keyDefinition(key: string): RegExp {
  return new RegExp(`^\\s*(?:export\\s+)?${escapeRegExp(key)}\\s*=([\\s\\S]*)$`);
}

/** True when a definition of `key` opens a quote that does not close on the same line. */
function spansLines(text: string, key: string): boolean {
  const definition = keyDefinition(key);
  return text.split(/\r?\n/).some((line) => {
    const rest = definition.exec(line)?.[1].trimStart();
    if (!rest) return false;
    const quote = rest[0];
    if (quote !== "'" && quote !== '"' && quote !== "`") return false;
    return !new RegExp(`^${quote}(?:\\\\${quote}|[^${quote}])*${quote}`).test(rest);
  });
}

/** `text` without the lines that define `key` (`KEY=...` or `export KEY=...`). */
function removeKeyLines(text: string, key: string): string {
  const definition = keyDefinition(key);
  return text
    .split("\n")
    .filter((line) => !definition.test(line))
    .join("\n");
}

function appendLine(text: string, line: string): string {
  if (text === "" || text.endsWith("\n")) return `${text}${line}\n`;
  return `${text}\n${line}\n`;
}

/** Writes `key` into the plugin's `.env` unless it already defines it, then verifies the read-back. */
async function copyToPlugin(
  deps: PluginSecretsRelocationDeps,
  key: string,
  value: string,
  plugin: string,
): Promise<void> {
  const { fs } = deps;
  const target = join(await deps.getPluginSecretsDir(plugin), ".env");
  const existing = (await readIfExists(fs, target))?.toString("utf8") ?? null;
  if (existing !== null && key in parse(existing)) return;
  const line = formatEnvLine(key, value);
  if (line === null) throw new Error("the value has no quoting dotenv reads back exactly");
  await fs.writeFile(target, appendLine(existing ?? "", line), { mode: FILE_MODE });
  if (existing !== null) await fs.chmod(target, FILE_MODE);
  const written = parse(await fs.readFile(target));
  if (written[key] !== value) throw new Error("the written value failed verification");
}

/**
 * Moves each plugin-owned key (`PLUGIN_SECRET_KEYS`) from `<secure>/auth/.env` into
 * `<secure>/plugins/<plugin>/.env`. A key the plugin's `.env` already defines keeps the plugin's
 * value. The source lines defining a key are removed only once the plugin's `.env` reads it back
 * with the source value. Idempotent: writes nothing when no plugin key is left in the source.
 * A key whose definition spans more than one line, or whose copy or read-back fails, is left in
 * place with a warning naming the key, and the next key is moved.
 */
export async function relocatePluginSecrets(
  deps: PluginSecretsRelocationDeps = defaultDeps(),
): Promise<void> {
  const source = join(await deps.getAuthDir(), ".env");
  let text = (await readIfExists(deps.fs, source))?.toString("utf8") ?? null;
  if (text === null) return;
  const values = parse(text);
  const moved: string[] = [];
  for (const [key, plugin] of Object.entries(PLUGIN_SECRET_KEYS)) {
    const value = values[key];
    if (value === undefined) continue;
    if (spansLines(text, key)) {
      deps.logger.warn(
        `${key} in ${source} spans more than one line and was not moved: move it to the ${plugin} plugin's .env by hand`,
      );
      continue;
    }
    try {
      await copyToPlugin(deps, key, value, plugin);
    } catch (error) {
      deps.logger.warn(
        `Could not move ${key} to the ${plugin} plugin (${errorMessage(error)}): it stays in ${source}`,
      );
      continue;
    }
    text = removeKeyLines(text, key);
    await deps.fs.writeFile(source, text, { mode: FILE_MODE });
    moved.push(key);
  }
  if (moved.length > 0) {
    deps.logger.info(`Moved plugin credentials out of ${source}: ${moved.join(", ")}`);
  }
}
