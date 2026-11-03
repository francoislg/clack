import { createHash } from "node:crypto";
import { z } from "zod";
import type { OAuthRelayConfig } from "../config.js";
import { OAUTH_RELAY_SECRET_ENV, readRelaySecret } from "./relaySecret.js";
import { defaultConnectionHttpDeps, type ConnectionHttpDeps } from "./tokenEndpoint.js";

export type RelayResult = { hash: string; code: string } | { hash: string; error: string };

export interface RelayClientDeps extends ConnectionHttpDeps {
  env: NodeJS.ProcessEnv;
}

export const defaultRelayClientDeps: RelayClientDeps = {
  ...defaultConnectionHttpDeps,
  env: process.env,
};

const RELAY_TIMEOUT_MS = 5000;

const hashZod = z.string().regex(/^[0-9a-f]{64}$/);

const claimResponseZod = z.strictObject({
  results: z.array(
    z.union([
      z.object({ hash: hashZod, code: z.string() }),
      z.object({ hash: hashZod, error: z.string() }),
    ]),
  ),
});

/** The lowercase hex SHA-256 of an OAuth state, the only form of it the relay sees. */
export function stateHash(state: string): string {
  return createHash("sha256").update(state).digest("hex");
}

async function postToRelay(
  relay: OAuthRelayConfig,
  path: "/states" | "/claim",
  body: object,
  deps: RelayClientDeps,
): Promise<Response> {
  const secret = readRelaySecret(deps.env);
  if (secret === null) throw new Error(`OAuth relay secret ${OAUTH_RELAY_SECRET_ENV} is not set`);
  const response = await deps.fetch(`${relay.url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`OAuth relay ${path} failed with status ${response.status}`);
  return response;
}

/** Tells the relay to accept a redirect carrying the state with this hash. */
export async function registerRelayState(
  relay: OAuthRelayConfig,
  hash: string,
  deps: RelayClientDeps = defaultRelayClientDeps,
): Promise<void> {
  await postToRelay(relay, "/states", { hash }, deps);
}

/** Collects the redirect results the relay holds for these state hashes. */
export async function claimRelayResults(
  relay: OAuthRelayConfig,
  hashes: readonly string[],
  deps: RelayClientDeps = defaultRelayClientDeps,
): Promise<RelayResult[]> {
  const response = await postToRelay(relay, "/claim", { hashes }, deps);
  const parsed = claimResponseZod.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error("OAuth relay /claim returned a malformed response");
  return parsed.data.results;
}
