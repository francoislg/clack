import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { defaultOwnerNoticeDeps, type OwnerNoticeDeps } from "../slack/ownerDm.js";

export const SECRETS_KEY_ENV = "CLACK_SECRETS_KEY";
const KEY_BYTES = 32;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const KEY_MISSING_NOTICE_KEYS = {
  titleKey: "connections.key_missing.dm_title",
  entryKey: "connections.key_missing.dm_entry",
  footerKey: "connections.key_missing.dm_footer",
} as const;

/** The connections key: `CLACK_SECRETS_KEY` as base64 of exactly 32 bytes, or null. */
export function readSecretsKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = env[SECRETS_KEY_ENV]?.trim();
  if (!raw || !BASE64.test(raw)) return null;
  const key = Buffer.from(raw, "base64");
  return key.length === KEY_BYTES ? key : null;
}

/** Whether a valid connections key is present. Reads the environment on every call. */
export function connectionsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return readSecretsKey(env) !== null;
}

export interface ReportMissingSecretsKeyDeps extends Partial<OwnerNoticeDeps> {
  /** True when at least one connection provider is registered. */
  hasProviders: () => boolean;
  env?: NodeJS.ProcessEnv;
}

let reported = false;

/**
 * When a provider is registered and the key is missing or invalid, log an error and queue an
 * owner notice naming the variable. Reports once per process. Returns whether it reported.
 */
export function reportMissingSecretsKey(deps: ReportMissingSecretsKeyDeps): boolean {
  if (reported || !deps.hasProviders() || connectionsEnabled(deps.env)) return false;
  reported = true;
  const notices = { ...defaultOwnerNoticeDeps, ...deps };
  logger.error(
    `${SECRETS_KEY_ENV} is unset or is not base64 of ${KEY_BYTES} bytes: user connections are disabled`,
  );
  notices.queueOwnerNotice(KEY_MISSING_NOTICE_KEYS, { variable: SECRETS_KEY_ENV }, SECRETS_KEY_ENV);
  notices.flushOwnerNotices().catch((error: unknown) => {
    logger.warn(`Failed to notify the owner about ${SECRETS_KEY_ENV}: ${errorMessage(error)}`);
  });
  return true;
}
