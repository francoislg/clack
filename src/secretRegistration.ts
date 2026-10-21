import { existsSync, readdirSync, readFileSync, realpathSync, type Dirent } from "node:fs";
import { join, relative } from "node:path";
import { parse as parseDotenv } from "dotenv";
import { logger } from "./logger.js";
import { isContainedRelative } from "./pathContainment.js";
import { getAuthDirSync, getSecureDirSync } from "./secureDir.js";
import { registerPemOrJsonFile, registerSecret } from "./secretRedaction.js";

export interface CredentialSecretsDeps {
  getAuthDirSync: () => string;
  getSecureDirSync: () => string;
  realpathSync: (path: string) => string;
}

const defaultDeps: CredentialSecretsDeps = {
  getAuthDirSync,
  getSecureDirSync,
  realpathSync: (path) => realpathSync(path),
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function registerEnvFile(envPath: string): void {
  if (!existsSync(envPath)) return;
  let content: string;
  try {
    content = readFileSync(envPath, "utf-8");
  } catch (error) {
    logger.warn(`Could not read ${envPath} for redaction; skipped: ${errorMessage(error)}`);
    return;
  }
  for (const value of Object.values(parseDotenv(content))) registerSecret(value);
}

function listDir(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    logger.warn(`Could not list ${dir} for redaction; skipped: ${errorMessage(error)}`);
    return [];
  }
}

function registerFilesUnder(dir: string, envPath: string): void {
  for (const entry of listDir(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      registerFilesUnder(path, envPath);
    } else if (entry.isFile() && path !== envPath) {
      try {
        registerPemOrJsonFile(readFileSync(path, "utf-8"));
      } catch (error) {
        logger.warn(
          `Could not read credential file ${entry.name} for redaction: ${errorMessage(error)}`,
        );
      }
    }
  }
}

function registerAuthDir(deps: CredentialSecretsDeps): void {
  const authDir = deps.getAuthDirSync();
  if (!existsSync(authDir)) return;
  const envPath = join(authDir, ".env");
  registerEnvFile(envPath);
  registerFilesUnder(authDir, envPath);
}

/**
 * Registers each value of the `.env` in every direct subfolder of
 * `<secure>/plugins`, skipping a subfolder that resolves outside it.
 */
function registerPluginEnvFiles(deps: CredentialSecretsDeps): void {
  const pluginsDir = join(deps.getSecureDirSync(), "plugins");
  if (!existsSync(pluginsDir)) return;
  const realPluginsDir = deps.realpathSync(pluginsDir);
  for (const entry of listDir(pluginsDir)) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const pluginDir = join(pluginsDir, entry.name);
    let realPluginDir: string;
    try {
      realPluginDir = deps.realpathSync(pluginDir);
    } catch (error) {
      logger.warn(`Could not resolve ${pluginDir} for redaction; skipped: ${errorMessage(error)}`);
      continue;
    }
    if (!isContainedRelative(relative(realPluginsDir, realPluginDir))) {
      logger.warn(`Plugin folder ${pluginDir} resolves outside ${pluginsDir}; skipped`);
      continue;
    }
    registerEnvFile(join(realPluginDir, ".env"));
  }
}

/**
 * Registers every credential value under the secure directory with the
 * redaction registry: each value of the auth `.env`, the full content of every
 * other auth file, and each value of every `<secure>/plugins/<name>/.env`.
 * Registering is additive — values removed from disk stay registered.
 * Never throws: anything unreadable is logged as a warning and skipped.
 */
export function registerCredentialSecrets(deps: CredentialSecretsDeps = defaultDeps): void {
  try {
    registerAuthDir(deps);
  } catch (error) {
    logger.warn(`Could not register credential secrets for redaction: ${errorMessage(error)}`);
  }
  try {
    registerPluginEnvFiles(deps);
  } catch (error) {
    logger.warn(`Could not register plugin secrets for redaction: ${errorMessage(error)}`);
  }
}
