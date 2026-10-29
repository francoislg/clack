import { readFileSync } from "node:fs";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { defaultOwnerNoticeDeps, type OwnerNoticeDeps } from "../slack/ownerDm.js";

export const SECRETS_KEY_ENV = "CLACK_SECRETS_KEY";
export const SECRETS_KEY_FILE_ENV = "CLACK_SECRETS_KEY_FILE";
const KEY_BYTES = 32;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const KEY_MISSING_NOTICE_KEYS = {
  titleKey: "connections.key_missing.dm_title",
  entryKey: "connections.key_missing.dm_entry",
  footerKey: "connections.key_missing.dm_footer",
} as const;

type ReadKeyFile = (path: string) => string;

const defaultReadFile: ReadKeyFile = (path) => readFileSync(path, "utf8");

/** Decodes base64 of exactly 32 bytes, or null. */
function decodeKey(raw: string | undefined): Buffer | null {
  if (!raw || !BASE64.test(raw)) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === KEY_BYTES ? key : null;
}

/**
 * The connections key, base64 of exactly 32 bytes, or null. When `CLACK_SECRETS_KEY_FILE` is set,
 * the key is that file's contents and `CLACK_SECRETS_KEY` is ignored; otherwise it is
 * `CLACK_SECRETS_KEY`.
 */
export function readSecretsKey(
  env: NodeJS.ProcessEnv = process.env,
  readFile: ReadKeyFile = defaultReadFile,
): Buffer | null {
  const keyFile = env[SECRETS_KEY_FILE_ENV]?.trim();
  if (keyFile) {
    try {
      return decodeKey(readFile(keyFile).trim());
    } catch {
      return null;
    }
  }
  return decodeKey(env[SECRETS_KEY_ENV]?.trim());
}

/** Whether a valid connections key is present. Reads the environment (and key file) on every call. */
export function connectionsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return readSecretsKey(env) !== null;
}

export interface ReportMissingSecretsKeyDeps extends Partial<OwnerNoticeDeps> {
  /** True when at least one connection provider is registered. */
  hasProviders: () => boolean;
  env?: NodeJS.ProcessEnv;
  /** Reads the file named by `CLACK_SECRETS_KEY_FILE`. */
  readFile?: ReadKeyFile;
}

let reported = false;

/**
 * When a provider is registered and the key is missing or invalid, log an error and queue an
 * owner notice naming the variable in use: `CLACK_SECRETS_KEY_FILE` when it is set, otherwise
 * `CLACK_SECRETS_KEY`. Reports once per process. Returns whether it reported.
 */
export function reportMissingSecretsKey(deps: ReportMissingSecretsKeyDeps): boolean {
  const env = deps.env ?? process.env;
  if (reported || !deps.hasProviders() || readSecretsKey(env, deps.readFile) !== null) return false;
  reported = true;
  const notices = { ...defaultOwnerNoticeDeps, ...deps };
  const usesFile = Boolean(env[SECRETS_KEY_FILE_ENV]?.trim());
  const variable = usesFile ? SECRETS_KEY_FILE_ENV : SECRETS_KEY_ENV;
  logger.error(
    usesFile
      ? `${SECRETS_KEY_FILE_ENV} names a file that is missing or does not hold base64 of ${KEY_BYTES} bytes: user connections are disabled`
      : `${SECRETS_KEY_ENV} is unset or is not base64 of ${KEY_BYTES} bytes: user connections are disabled`,
  );
  notices.queueOwnerNotice(KEY_MISSING_NOTICE_KEYS, { variable }, SECRETS_KEY_ENV);
  notices.flushOwnerNotices().catch((error: unknown) => {
    logger.warn(`Failed to notify the owner about ${variable}: ${errorMessage(error)}`);
  });
  return true;
}
