/**
 * In-memory registry of the connection providers and features plugins declare.
 * A provider key belongs to the plugin that registered it first; features are
 * registered by the provider's owning plugin and stored as `<plugin>:<key>`.
 */

import { z } from "zod";
import { logger } from "../logger.js";
import { zodErrorToResult } from "../plugins-sdk/zodResult.js";
import { assignableRoleZod, whereValueZod, type AssignableRole, type WhereValue } from "./gate.js";
import type { TurnContext } from "../plugins-sdk/sdk.js";

const KEY_PATTERN = /^[a-z0-9-]+$/;
const HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

const httpsUrlZod = z.string().refine(isHttpsUrl, { message: "must be an https URL" });
export const keyZod = z.string().regex(KEY_PATTERN, { message: "must match ^[a-z0-9-]+$" });

/** Token request fields the flow sets itself; a provider's `tokenParams` can't name them. */
const RESERVED_TOKEN_PARAMS = new Set([
  "grant_type",
  "code",
  "code_verifier",
  "redirect_uri",
  "refresh_token",
  "client_id",
  "client_secret",
]);

/** Authorize request fields the flow sets itself; a provider's `authorizeParams` can't name them. */
const RESERVED_AUTHORIZE_PARAMS = new Set([
  "client_id",
  "redirect_uri",
  "response_type",
  "state",
  "code_challenge",
  "code_challenge_method",
  "scope",
]);

function reservedParamZod(reserved: ReadonlySet<string>) {
  return z.tuple([
    z
      .string()
      .min(1)
      .refine((name) => !reserved.has(name), {
        message: "is set by the OAuth flow and can't be overridden",
      }),
    z.string(),
  ]);
}

const authorizeParamZod = reservedParamZod(RESERVED_AUTHORIZE_PARAMS);

const tokenParamZod = reservedParamZod(RESERVED_TOKEN_PARAMS);

export const connectionProviderSpecZod = z.object({
  key: keyZod,
  label: z.string().min(1),
  authorizeUrl: httpsUrlZod,
  tokenUrl: httpsUrlZod,
  revokeUrl: httpsUrlZod.optional(),
  clientIdKey: z.string().min(1),
  /** Absent for a public client: requests carry `client_id` and no `client_secret`. */
  clientSecretKey: z.string().min(1).optional(),
  baseScopes: z.array(z.string().min(1)),
  authorizeParams: z.array(authorizeParamZod).optional(),
  /** Added to the code exchange and every refresh request. */
  tokenParams: z.array(tokenParamZod).optional(),
  /** Appended to the `http://127.0.0.1` loopback redirect. */
  redirectPath: z.string().startsWith("/", { message: "must start with /" }).optional(),
  /** Absent: no id_token is needed and the grant stores no account. */
  account: z
    .object({
      /** The id token's accepted `iss` values. */
      issuers: z.array(z.string().min(1)).min(1),
      emailClaim: z.string().min(1),
      require: z.array(
        z.object({
          claim: z.string().min(1),
          equals: z.union([z.string(), z.boolean()]),
        }),
      ),
    })
    .optional(),
  apiHosts: z
    .array(
      z
        .string()
        .regex(HOSTNAME_PATTERN, { message: "must be a bare hostname (no scheme or path)" }),
    )
    .min(1),
});

export type ConnectionProviderSpec = z.infer<typeof connectionProviderSpecZod>;

/**
 * Children of a feature, discovered from its bound MCP server's `tools/list` `_meta` keys;
 * `mcpQueryParam` is the URL query parameter selecting them.
 */
export const featureChildrenSpecZod = z.object({
  mcpMeta: z.object({
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().min(1),
  }),
  mcpQueryParam: z.string().min(1),
});

/** A feature's children spec: the `_meta` keys naming each child and the query parameter selecting them. */
export type FeatureChildrenSpec = z.infer<typeof featureChildrenSpecZod>;

export const connectionFeatureSpecZod = z.object({
  provider: z.string().min(1),
  key: keyZod,
  label: z.string().min(1),
  scopes: z.array(z.string().min(1)).min(1),
  /** Places of the feature's Where default; `dm` is added when missing. */
  defaultWhere: whereValueZod.optional(),
  defaultMinRole: assignableRoleZod.optional(),
  children: featureChildrenSpecZod.optional(),
});

export type ConnectionFeatureSpec = z.input<typeof connectionFeatureSpecZod>;

export interface RegisteredProvider {
  ownerPlugin: string;
  spec: ConnectionProviderSpec;
}

export interface RegisteredFeature {
  /** `<plugin>:<key>`, built by `featureId`. */
  id: string;
  provider: string;
  ownerPlugin: string;
  key: string;
  label: string;
  scopes: string[];
  /** Default of the feature's Where permission. */
  defaultWhere: WhereValue;
  /** Default of the feature's Minimum role permission. */
  defaultMinRole: AssignableRole;
  /** Children discovered from the feature's bound MCP server; absent when the feature has none. */
  children?: FeatureChildrenSpec;
}

export type RegistrationResult = { ok: true } | { ok: false; error: string };

/** The id a plugin's connection feature is stored and granted under. */
export function featureId(pluginName: string, key: string): string {
  return `${pluginName}:${key}`;
}

const DEFAULT_WHERE: readonly WhereValue[number][] = ["dm", "group", "channel"];

const providers = new Map<string, RegisteredProvider>();
const features = new Map<string, RegisteredFeature>();

export function refuse(pluginName: string, what: string, error: string): RegistrationResult {
  logger.warn(`[connections] Refused ${what} from plugin "${pluginName}": ${error}`);
  return { ok: false, error };
}

export function registerConnectionProvider(
  pluginName: string,
  spec: z.input<typeof connectionProviderSpecZod>,
): RegistrationResult {
  const parsed = connectionProviderSpecZod.safeParse(spec);
  if (!parsed.success) {
    return refuse(
      pluginName,
      "connection provider",
      zodErrorToResult(parsed.error, "provider").error,
    );
  }
  const existing = providers.get(parsed.data.key);
  if (existing && existing.ownerPlugin !== pluginName) {
    return refuse(
      pluginName,
      `connection provider "${parsed.data.key}"`,
      `provider "${parsed.data.key}" is already registered by plugin "${existing.ownerPlugin}"`,
    );
  }
  providers.set(parsed.data.key, { ownerPlugin: pluginName, spec: parsed.data });
  return { ok: true };
}

export function registerConnectionFeature(
  pluginName: string,
  spec: ConnectionFeatureSpec,
): RegistrationResult {
  const parsed = connectionFeatureSpecZod.safeParse(spec);
  if (!parsed.success) {
    const what =
      typeof spec.key === "string" ? `connection feature "${spec.key}"` : "connection feature";
    const message = zodErrorToResult(parsed.error, "feature").error;
    refuse(pluginName, what, message);
    return { ok: false, error: `${what}: ${message}` };
  }
  const { provider, key, label, scopes, defaultWhere, defaultMinRole, children } = parsed.data;
  const owner = providers.get(provider);
  if (!owner) {
    return refuse(
      pluginName,
      `connection feature "${key}"`,
      `provider "${provider}" is not registered`,
    );
  }
  if (owner.ownerPlugin !== pluginName) {
    return refuse(
      pluginName,
      `connection feature "${key}"`,
      `provider "${provider}" is registered by plugin "${owner.ownerPlugin}"`,
    );
  }
  const id = featureId(pluginName, key);
  features.set(id, {
    id,
    provider,
    ownerPlugin: pluginName,
    key,
    label,
    scopes,
    defaultWhere: defaultWhere ?? [...DEFAULT_WHERE],
    defaultMinRole: defaultMinRole ?? "member",
    ...(children ? { children } : {}),
  });
  return { ok: true };
}

export function clearPluginConnections(pluginName: string): void {
  for (const [key, entry] of providers) {
    if (entry.ownerPlugin === pluginName) providers.delete(key);
  }
  for (const [id, entry] of features) {
    if (entry.ownerPlugin === pluginName) features.delete(id);
  }
  clearPluginConnectionActionExecutors(pluginName);
}

export function getProvider(key: string): RegisteredProvider | undefined {
  return providers.get(key);
}

export function listProviders(): RegisteredProvider[] {
  return [...providers.values()];
}

export function getFeature(featureId: string): RegisteredFeature | undefined {
  return features.get(featureId);
}

export function listFeatures(providerKey: string): RegisteredFeature[] {
  return [...features.values()].filter((feature) => feature.provider === providerKey);
}

export function hasProviders(): boolean {
  return providers.size > 0;
}

export function resetConnectionRegistryForTesting(): void {
  providers.clear();
  features.clear();
}

// --- Connection action executors ---
//
// Executors plugins register for the connection actions their tools stage, keyed by plugin and
// action key. Held in memory only.

/** What an executor reports; `text` replaces the prompt the requester sees. */
export type ConnectionActionResult = { ok: true; text: string } | { ok: false; text: string };

export type ConnectionActionExecutor = (
  payload: unknown,
  ctx: TurnContext,
  choice: string | undefined,
) => Promise<ConnectionActionResult>;

const executors = new Map<string, ConnectionActionExecutor>();

function executorKey(pluginName: string, key: string): string {
  return `${pluginName}\u0000${key}`;
}

export function registerConnectionActionExecutor(
  pluginName: string,
  key: string,
  executor: ConnectionActionExecutor,
): void {
  executors.set(executorKey(pluginName, key), executor);
}

export function getConnectionActionExecutor(
  pluginName: string,
  key: string,
): ConnectionActionExecutor | undefined {
  return executors.get(executorKey(pluginName, key));
}

/** Drop a plugin's executors (on reload). Its pending actions stay. */
export function clearPluginConnectionActionExecutors(pluginName: string): void {
  const prefix = `${pluginName}\u0000`;
  for (const key of executors.keys()) {
    if (key.startsWith(prefix)) executors.delete(key);
  }
}

export function resetConnectionActionExecutorsForTesting(): void {
  executors.clear();
}
