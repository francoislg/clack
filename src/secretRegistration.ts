import { existsSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { parse as parseDotenv } from "dotenv";
import { logger } from "./logger.js";
import { getAuthDirSync } from "./secureDir.js";
import { registerPemOrJsonFile, registerSecret } from "./secretRedaction.js";

export interface CredentialSecretsDeps {
  getAuthDirSync: () => string;
}

const defaultDeps: CredentialSecretsDeps = { getAuthDirSync };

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

/**
 * Registers every credential value in the auth directory with the redaction
 * registry: each value of the `.env`, and the full content of every other
 * file. Registering is additive — values removed from disk stay registered.
 * Never throws: anything unreadable is logged as a warning and skipped.
 */
export function registerCredentialSecrets(deps: CredentialSecretsDeps = defaultDeps): void {
  try {
    const authDir = deps.getAuthDirSync();
    if (!existsSync(authDir)) return;
    const envPath = join(authDir, ".env");
    registerEnvFile(envPath);
    registerFilesUnder(authDir, envPath);
  } catch (error) {
    logger.warn(`Could not register credential secrets for redaction: ${errorMessage(error)}`);
  }
}
