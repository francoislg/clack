/**
 * Requests a plugin makes against a provider API on the requester's behalf. Core checks the call
 * context, the grant and the target host, then attaches the access token; the token never leaves
 * this module.
 */

import { errorMessage } from "../errors.js";
import { lookupCallContext } from "./callContext.js";
import { isConnectionUsable } from "./gate.js";
import { getFeature, getProvider } from "./registry.js";
import { getConnection } from "./store.js";
import {
  CONNECTION_HTTP_TIMEOUT_MS,
  defaultConnectionHttpDeps,
  type ConnectionHttpDeps,
} from "./tokenEndpoint.js";
import { getAccessToken, type AccessTokenResult } from "./tokens.js";

export interface ConnectionsFetchInit {
  method?: string;
  headers?: [string, string][];
  body?: string;
}

export type ConnectionsFetchResult =
  | { ok: true; status: number; headers: [string, string][]; body: string }
  | { ok: false; error: string };

const STRIPPED_RESPONSE_HEADERS = new Set(["authorization", "set-cookie", "www-authenticate"]);

function refuse(error: string): ConnectionsFetchResult {
  return { ok: false, error };
}

function reconnectError(label: string): ConnectionsFetchResult {
  return refuse(
    `The user's ${label} account is not connected for this feature. They can connect or reconnect it from the Home Tab's Connected accounts section.`,
  );
}

function isAllowedUrl(url: string, apiHosts: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return apiHosts.some((allowed) => allowed.toLowerCase() === host);
}

export async function connectionsFetch(
  callerPlugin: string,
  ctx: unknown,
  providerKey: string,
  url: string,
  init: ConnectionsFetchInit = {},
  deps: ConnectionHttpDeps = defaultConnectionHttpDeps,
): Promise<ConnectionsFetchResult> {
  const entry = lookupCallContext(ctx);
  if (!entry || entry.pluginName !== callerPlugin) {
    return refuse(
      "This request was made outside an active tool call, so it was refused. Connection requests are only allowed while the tool call that received the context is running.",
    );
  }
  const { requesterId } = entry;
  if (requesterId === null) {
    return refuse(
      "This turn has no requesting user, so no connected account can be used. Connected accounts work only when a user asks directly.",
    );
  }

  const provider = getProvider(providerKey);
  if (!provider) return refuse(`Connection provider "${providerKey}" is not registered.`);
  const label = provider.spec.label;

  const feature = entry.feature === undefined ? undefined : getFeature(entry.feature);
  if (!feature || feature.provider !== providerKey) {
    return refuse(
      `This tool does not declare a connection feature for provider "${providerKey}", so it cannot make requests with it.`,
    );
  }

  const grantUserId = entry.grantUserId ?? requesterId;
  const grant = await getConnection(grantUserId, providerKey);
  if (!isConnectionUsable(grant, { id: entry.feature ?? "", scopes: feature.scopes })) {
    return reconnectError(label);
  }

  if (!isAllowedUrl(url, provider.spec.apiHosts)) {
    return refuse(
      `The URL must be https and its host one of: ${provider.spec.apiHosts.join(", ")}.`,
    );
  }

  const headers = init.headers ?? [];
  if (headers.some(([name]) => name.toLowerCase() === "authorization")) {
    return refuse(
      "The request must not set an authorization header; core attaches the credentials.",
    );
  }

  let token: AccessTokenResult;
  try {
    token = await getAccessToken(grantUserId, providerKey, deps);
  } catch (error) {
    return refuse(`Could not get a ${label} access token: ${errorMessage(error)}`);
  }
  if (!token.ok) return reconnectError(label);

  try {
    const response = await deps.fetch(url, {
      method: init.method ?? "GET",
      headers: [...headers, ["authorization", `Bearer ${token.token}`]],
      // A redirect would leave the apiHosts allowlist; the plugin gets the 3xx instead.
      redirect: "manual",
      signal: AbortSignal.timeout(CONNECTION_HTTP_TIMEOUT_MS),
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const responseHeaders: [string, string][] = [];
    response.headers.forEach((value, name) => {
      if (!STRIPPED_RESPONSE_HEADERS.has(name.toLowerCase())) responseHeaders.push([name, value]);
    });
    const body = await response.text();
    return { ok: true, status: response.status, headers: responseHeaders, body };
  } catch (error) {
    return refuse(`The request to ${providerKey} failed: ${errorMessage(error)}`);
  }
}
