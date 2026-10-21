/**
 * Calls a connection provider's token endpoint with the declaring plugin's client credentials.
 * Every token it obtains is registered for redaction.
 */

import { z } from "zod";
import { errorMessage } from "../errors.js";
import { readPluginSecret } from "../pluginSecrets.js";
import { registerSecret } from "../secretRedaction.js";
import { getProvider, type RegisteredProvider } from "./registry.js";

/** Every outbound HTTP call of the connection engine aborts after this long. */
export const CONNECTION_HTTP_TIMEOUT_MS = 10_000;

/** The HTTP client the connection engine uses; tests pass a mock. */
export interface ConnectionHttpDeps {
  fetch: typeof fetch;
}

export const defaultConnectionHttpDeps: ConnectionHttpDeps = {
  fetch: (input, init) => fetch(input, init),
};

const tokenResponseZod = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  id_token: z.string().optional(),
});

export type TokenResponse = z.infer<typeof tokenResponseZod>;

const errorResponseZod = z.object({
  error: z.string().min(1),
});

/** A token endpoint refusal. `code` is the OAuth `error` code (e.g. `invalid_grant`) when the body names one. */
export class TokenEndpointError extends Error {
  readonly code: string | null;
  readonly status: number;

  constructor(message: string, code: string | null, status: number) {
    super(message);
    this.name = "TokenEndpointError";
    this.code = code;
    this.status = status;
  }
}

function requireProvider(providerKey: string): RegisteredProvider {
  const provider = getProvider(providerKey);
  if (!provider) throw new Error(`Connection provider "${providerKey}" is not registered`);
  return provider;
}

/** The declaring plugin's client id and secret, read from that plugin's own secrets file. */
export function clientCredentials(providerKey: string): { clientId: string; clientSecret: string } {
  const { ownerPlugin, spec } = requireProvider(providerKey);
  const clientId = readPluginSecret(ownerPlugin, spec.clientIdKey);
  const clientSecret = readPluginSecret(ownerPlugin, spec.clientSecretKey);
  const missing = [
    ...(clientId ? [] : [spec.clientIdKey]),
    ...(clientSecret ? [] : [spec.clientSecretKey]),
  ];
  if (!clientId || !clientSecret) {
    throw new Error(
      `Connection provider "${providerKey}": ${missing.join(", ")} missing from plugin "${ownerPlugin}" secrets`,
    );
  }
  return { clientId, clientSecret };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * POST `params` form-encoded to the provider's token endpoint with its client credentials added.
 * Throws `TokenEndpointError` on a network failure or timeout (status 0), a non-2xx status, or an
 * unexpected body.
 */
export async function postTokenEndpoint(
  providerKey: string,
  params: URLSearchParams,
  deps: ConnectionHttpDeps = defaultConnectionHttpDeps,
): Promise<TokenResponse> {
  const { spec } = requireProvider(providerKey);
  const { clientId, clientSecret } = clientCredentials(providerKey);
  const body = new URLSearchParams(params);
  body.set("client_id", clientId);
  body.set("client_secret", clientSecret);

  let response: Response;
  let text: string;
  try {
    response = await deps.fetch(spec.tokenUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(CONNECTION_HTTP_TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    throw new TokenEndpointError(
      `Token endpoint for "${providerKey}" could not be reached: ${errorMessage(error)}`,
      null,
      0,
    );
  }
  const json = parseJson(text);

  if (!response.ok) {
    const parsedError = errorResponseZod.safeParse(json);
    const code = parsedError.success ? parsedError.data.error : null;
    throw new TokenEndpointError(
      `Token endpoint for "${providerKey}" returned ${response.status}${code ? ` (${code})` : ""}`,
      code,
      response.status,
    );
  }

  const parsed = tokenResponseZod.safeParse(json);
  if (!parsed.success) {
    throw new TokenEndpointError(
      `Token endpoint for "${providerKey}" returned an unexpected body`,
      null,
      response.status,
    );
  }
  registerSecret(parsed.data.access_token);
  if (parsed.data.refresh_token) registerSecret(parsed.data.refresh_token);
  return parsed.data;
}
