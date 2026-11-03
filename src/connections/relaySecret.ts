/** The env var holding the shared secret Clack presents to the OAuth relay. */
export const OAUTH_RELAY_SECRET_ENV = "CLACK_OAUTH_RELAY_SECRET";

/** The trimmed relay secret, or null when it is unset or blank. */
export function readRelaySecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env[OAUTH_RELAY_SECRET_ENV]?.trim();
  return value ? value : null;
}
