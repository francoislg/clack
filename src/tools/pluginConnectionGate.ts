/**
 * Per-turn availability of connection-gated plugin tools. The async half resolves the turn's
 * requester, conversation kind and usable features once, with admin-set permissions narrowing
 * which features the turn may use; the sync half classifies each tool against that snapshot,
 * so tool assembly and reference resolution decide the same way.
 */

import type { App } from "@slack/bolt";
import { connectionGrantsFor, type AccessGrant } from "../accessGrants.js";
import { isChannellessChannelId } from "../channelless.js";
import {
  connectionStatus,
  type ConnectionStatus,
  type ConversationKind,
} from "../connections/gate.js";
import {
  getFeatureChildren,
  type ChildSelection,
  type FeatureChild,
} from "../connections/featureChildren.js";
import { connectionServerFeatureIds } from "../connections/mcpServers.js";
import {
  evaluateChild,
  evaluateFeature,
  toStoredPermissionValues,
  wherePermissionId,
  type PermissionFacts,
} from "../connections/permissions.js";
import { loadPermissionValues, type StoredPermission } from "../connections/permissionStore.js";
import { getFeature, getProvider, type RegisteredFeature } from "../connections/registry.js";
import { connectionsEnabled } from "../connections/secretsKey.js";
import { getConnection, type ConnectionGrant } from "../connections/store.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { meetsMinimumRole } from "../permissions.js";
import type { PluginLoadResult, PluginMcpServerSpec, RegisteredTool } from "../plugins-sdk/sdk.js";
import type { UserRole } from "../roles.js";
import { conversationKind, getChannelInfo } from "../slack/channelCache.js";
import { isSlackUserId } from "../slack/slackIds.js";

export interface TurnConnectionAccess {
  /** The turn's requester, or null when the run has none. */
  requesterId: string | null;
  /**
   * Whose grant the turn's connection features use: the job's creator in a scheduled run,
   * otherwise the requester.
   */
  connectionUserId: string | null;
  conversation: ConversationKind;
  /** Whether the turn was aimed at Clack by its requester (see `isAddressedTrigger`). */
  addressed: boolean;
  /** A run of a cron job with a creator, using that creator's grant (`scheduledOwner`). */
  scheduled: boolean;
  /**
   * Registered feature ids the connection user's own grants make usable. Filled only for
   * addressed turns and scheduled runs.
   */
  usableFeatures: ReadonlySet<string>;
  /**
   * Per feature, the resources read earlier in this session whose grantor's connection is still
   * usable; later turns re-read them through that grantor.
   */
  sharedResources: ReadonlyMap<string, readonly { id: string; grantedBy: string }[]>;
  /**
   * The connection user's status per required registered feature. Filled only for addressed
   * turns and scheduled runs.
   */
  featureStatus: ReadonlyMap<string, ConnectionStatus>;
  /** Per feature, the resources read earlier in this session whose grantor's connection isn't usable. */
  unusableSharedResources: ReadonlyMap<string, readonly UnusableSharedResource[]>;
  /**
   * Per required registered feature, the permission that denies this turn and why. Filled for
   * every turn with a requester.
   */
  deniedFeatures: ReadonlyMap<string, FeatureDenial>;
  /**
   * Per feature with stored children that its permissions allow, the children usable this turn
   * (`"all"` when every child is). A feature absent from the map has no children and attaches
   * without a selection.
   */
  usableChildren: ReadonlyMap<string, ChildSelection>;
}

export interface FeatureDenial {
  permissionId: string;
  reason: string;
}

export interface UnusableSharedResource {
  id: string;
  grantedBy: string;
  status: ConnectionStatus;
}

export const NO_CONNECTION_ACCESS: TurnConnectionAccess = {
  requesterId: null,
  connectionUserId: null,
  conversation: "none",
  addressed: false,
  scheduled: false,
  usableFeatures: new Set(),
  sharedResources: new Map(),
  featureStatus: new Map(),
  unusableSharedResources: new Map(),
  deniedFeatures: new Map(),
  usableChildren: new Map(),
};

/** A connection status in words, for messages to Claude ("their connection is <words>"). */
export function connectionStatusInWords(status: ConnectionStatus): string {
  switch (status) {
    case "usable":
      return "usable";
    case "not_connected":
      return "disconnected";
    case "expired":
      return "expired";
    case "feature_not_granted":
      return "without this feature";
    case "missing_scope":
      return "missing a permission";
    case "not_permitted":
      return "not permitted here";
  }
}

/**
 * The note naming a feature's resources shared earlier in the session whose grantor's
 * connection is no longer usable, with a leading space; empty when there are none.
 */
function unusableSharedSuffix(featureId: string, access: TurnConnectionAccess): string {
  const entries = access.unusableSharedResources.get(featureId) ?? [];
  if (entries.length === 0) return "";
  const listed = entries
    .map(
      (entry) =>
        `${entry.id} (shared by <@${entry.grantedBy}>, their connection is ${connectionStatusInWords(entry.status)})`,
    )
    .join(", ");
  return ` Shared earlier in this thread but no longer readable: ${listed}; it can be re-read once someone with access reads it again.`;
}

/**
 * The turn's connection decisions, persisted on the assistant message for debugging access
 * after the fact. Holds no token or resource content.
 */
export interface TurnConnectionRecord {
  addressed: boolean;
  /** Present on a scheduled run, whose features were evaluated for the job's creator. */
  scheduled?: true;
  features: { feature: string; status: ConnectionStatus; deniedBy?: string }[];
  shared: { feature: string; id: string; grantedBy: string; usable: boolean }[];
}

/**
 * The record of a turn's connection decisions: undefined when the turn has no requester, or no
 * feature status and no shared resource to record.
 */
export function connectionRecord(access: TurnConnectionAccess): TurnConnectionRecord | undefined {
  if (access.requesterId === null) return undefined;
  const features: TurnConnectionRecord["features"] = [...access.featureStatus].map(
    ([feature, status]) => {
      const deniedBy =
        status === "not_permitted" ? access.deniedFeatures.get(feature)?.permissionId : undefined;
      return deniedBy === undefined ? { feature, status } : { feature, status, deniedBy };
    },
  );
  const shared: TurnConnectionRecord["shared"] = [];
  for (const [feature, entries] of access.sharedResources) {
    for (const entry of entries) {
      shared.push({ feature, id: entry.id, grantedBy: entry.grantedBy, usable: true });
    }
  }
  for (const [feature, entries] of access.unusableSharedResources) {
    for (const entry of entries) {
      shared.push({ feature, id: entry.id, grantedBy: entry.grantedBy, usable: false });
    }
  }
  if (features.length === 0 && shared.length === 0) return undefined;
  return {
    addressed: access.addressed,
    ...(access.scheduled && { scheduled: true as const }),
    features,
    shared,
  };
}

/** The creator of the cron job a scheduled run belongs to, with their current role. */
export interface ScheduledOwner {
  userId: string;
  role: UserRole;
}

export interface TurnConnectionInput {
  userId: string;
  role: UserRole;
  noRequester?: boolean;
  pluginActor?: string;
  /** Set for a run of a cron job with a creator: its connection features use this user's grant. */
  scheduledOwner?: ScheduledOwner;
  channelId?: string;
  slackClient?: App["client"];
  addressed: boolean;
  accessGrants: readonly AccessGrant[];
}

export interface TurnConnectionDeps {
  getChannelInfo: typeof getChannelInfo;
  getConnection: typeof getConnection;
  getFeature: typeof getFeature;
  connectionsEnabled: () => boolean;
  connectionServerFeatureIds: () => Set<string>;
  evaluateFeature: typeof evaluateFeature;
  evaluateChild: typeof evaluateChild;
  getFeatureChildren: typeof getFeatureChildren;
  loadPermissionValues: () => Promise<Record<string, StoredPermission>>;
}

const defaultTurnConnectionDeps: TurnConnectionDeps = {
  getChannelInfo,
  getConnection,
  getFeature,
  connectionsEnabled: () => connectionsEnabled(),
  connectionServerFeatureIds: () => connectionServerFeatureIds(),
  evaluateFeature,
  evaluateChild,
  getFeatureChildren,
  loadPermissionValues,
};

function hasRequester(input: TurnConnectionInput): boolean {
  return (
    input.noRequester !== true &&
    input.pluginActor === undefined &&
    input.role !== "system" &&
    isSlackUserId(input.userId)
  );
}

async function resolveConversation(
  input: TurnConnectionInput,
  deps: TurnConnectionDeps,
): Promise<ConversationKind> {
  const { channelId, slackClient } = input;
  if (!channelId || isChannellessChannelId(channelId)) return "none";
  if (!slackClient) return "channel";
  const info = await deps.getChannelInfo(slackClient, channelId);
  return info ? conversationKind(info) : "channel";
}

/** Every feature id a loaded plugin tool or a connection-bound MCP server requires. */
function requiredFeatureIds(
  plugins: readonly PluginLoadResult[],
  deps: Pick<TurnConnectionDeps, "connectionServerFeatureIds">,
): Set<string> {
  const ids = new Set(deps.connectionServerFeatureIds());
  for (const plugin of plugins) {
    for (const tool of plugin.tools) {
      if (tool.requiresConnection) ids.add(tool.requiresConnection.feature);
    }
  }
  return ids;
}

/**
 * An addressed turn whose requester can use every connection feature the plugins' tools and
 * the connection-bound MCP servers require, with no shared resources.
 */
export function everyConnectionFeatureAccess(
  requesterId: string,
  plugins: readonly PluginLoadResult[],
  deps: Pick<TurnConnectionDeps, "connectionServerFeatureIds"> = defaultTurnConnectionDeps,
): TurnConnectionAccess {
  return {
    requesterId,
    connectionUserId: requesterId,
    conversation: "dm",
    addressed: true,
    scheduled: false,
    usableFeatures: requiredFeatureIds(plugins, deps),
    sharedResources: new Map(),
    featureStatus: new Map(),
    unusableSharedResources: new Map(),
    deniedFeatures: new Map(),
    usableChildren: new Map(),
  };
}

type GrantReader = (userId: string, provider: string) => Promise<ConnectionGrant | null>;

/** A memoized grant reader: one store read per user and provider; a failed read logs and is null. */
function createGrantReader(getConnectionFn: TurnConnectionDeps["getConnection"]): GrantReader {
  const grantReads = new Map<string, Promise<ConnectionGrant | null>>();
  return (userId, provider) => {
    const key = `${userId}|${provider}`;
    let pending = grantReads.get(key);
    if (!pending) {
      pending = getConnectionFn(userId, provider).catch((error: unknown) => {
        logger.warn(
          `[connections] Could not read ${userId}'s ${provider} grant: ${errorMessage(error)}`,
        );
        return null;
      });
      grantReads.set(key, pending);
    }
    return pending;
  };
}

/**
 * The requester's connection status for each registered feature among `featureIds`. A failed
 * grant read counts as `not_connected`.
 */
async function resolveFeatureStatus(
  requesterId: string,
  featureIds: ReadonlySet<string>,
  getFeatureFn: TurnConnectionDeps["getFeature"],
  readGrant: GrantReader,
): Promise<Map<string, ConnectionStatus>> {
  const checks: Promise<{ id: string; status: ConnectionStatus }>[] = [];
  for (const id of featureIds) {
    const feature = getFeatureFn(id);
    if (!feature) continue;
    checks.push(
      readGrant(requesterId, feature.provider).then((grant) => ({
        id,
        status: connectionStatus(grant, { id, scopes: feature.scopes }),
      })),
    );
  }
  const statuses = new Map<string, ConnectionStatus>();
  for (const check of await Promise.all(checks)) statuses.set(check.id, check.status);
  return statuses;
}

interface SharedResolution {
  shared: Map<string, { id: string; grantedBy: string }[]>;
  unusable: Map<string, UnusableSharedResource[]>;
}

/**
 * Per feature among `featureIds`, the session's shared resources split by whether their
 * grantor's connection is still usable.
 */
async function resolveSharedResources(
  accessGrants: readonly AccessGrant[],
  featureIds: ReadonlySet<string>,
  getFeatureFn: TurnConnectionDeps["getFeature"],
  readGrant: GrantReader,
): Promise<SharedResolution> {
  const perFeature: Promise<{ id: string; checked: UnusableSharedResource[] }>[] = [];
  for (const id of featureIds) {
    const feature = getFeatureFn(id);
    if (!feature) continue;
    const required = { id, scopes: feature.scopes };
    const entryChecks = connectionGrantsFor(accessGrants, id).map((entry) =>
      readGrant(entry.grantedBy, feature.provider).then((grant) => ({
        id: entry.id,
        grantedBy: entry.grantedBy,
        status: connectionStatus(grant, required),
      })),
    );
    perFeature.push(Promise.all(entryChecks).then((checked) => ({ id, checked })));
  }
  const resolution: SharedResolution = { shared: new Map(), unusable: new Map() };
  for (const { id, checked } of await Promise.all(perFeature)) {
    const kept = checked
      .filter((entry) => entry.status === "usable")
      .map((entry) => ({ id: entry.id, grantedBy: entry.grantedBy }));
    const keptIds = new Set(kept.map((entry) => entry.id));
    const unusable = checked.filter((entry) => entry.status !== "usable" && !keptIds.has(entry.id));
    if (kept.length > 0) resolution.shared.set(id, kept);
    if (unusable.length > 0) resolution.unusable.set(id, unusable);
  }
  return resolution;
}

interface PermissionResolution {
  denied: Map<string, FeatureDenial>;
  usableChildren: Map<string, ChildSelection>;
}

/**
 * Per registered feature among `featureIds`, the permission that denies this turn and why, and
 * per feature with stored children, the children their own permissions allow. A feature with
 * stored children is decided by them alone (each child defaults to the feature's values), and is
 * denied when none of them is allowed; a feature without stored children by its own permissions.
 */
async function resolveDeniedFeatures(
  featureIds: ReadonlySet<string>,
  facts: PermissionFacts,
  deps: Pick<
    TurnConnectionDeps,
    | "getFeature"
    | "evaluateFeature"
    | "evaluateChild"
    | "getFeatureChildren"
    | "loadPermissionValues"
  >,
): Promise<PermissionResolution> {
  const storedValues = toStoredPermissionValues(await deps.loadPermissionValues());
  const resolution: PermissionResolution = { denied: new Map(), usableChildren: new Map() };
  const childReads: Promise<{ id: string; label: string; children: FeatureChild[] }>[] = [];
  const applyFeatureVerdict = (id: string): void => {
    const verdict = deps.evaluateFeature(id, facts, storedValues);
    if (!verdict.allowed) {
      resolution.denied.set(id, { permissionId: verdict.permissionId, reason: verdict.reason });
    }
  };
  for (const id of featureIds) {
    const feature = deps.getFeature(id);
    if (!feature) continue;
    if (!feature.children) {
      applyFeatureVerdict(id);
      continue;
    }
    childReads.push(
      deps.getFeatureChildren(id).then((children) => ({ id, label: feature.label, children })),
    );
  }
  for (const { id, label, children } of await Promise.all(childReads)) {
    if (children.length === 0) {
      applyFeatureVerdict(id);
      continue;
    }
    const allowedKeys: string[] = [];
    let firstDenial: string | undefined;
    for (const child of children) {
      const verdict = deps.evaluateChild(id, child, facts, storedValues);
      if (verdict.allowed) allowedKeys.push(child.key);
      else firstDenial ??= verdict.permissionId;
    }
    if (allowedKeys.length === 0) {
      resolution.denied.set(id, {
        permissionId: firstDenial ?? id,
        reason: `No part of ${label} is available to them here.`,
      });
    } else {
      resolution.usableChildren.set(
        id,
        allowedKeys.length === children.length ? "all" : new Set(allowedKeys),
      );
    }
  }
  return resolution;
}

/**
 * Resolve the turn's requester, conversation kind, the features the connection user's own
 * grants make usable (addressed turns and scheduled runs only), the features a permission
 * denies this turn (every turn), the stored children each feature's child permissions leave
 * usable (every turn; a feature with none of them usable is denied), and the session's shared
 * resources whose grantor's connection is still usable (every turn, denied features excluded). A scheduled run (`scheduledOwner`)
 * is evaluated for the job's creator, with their role and the `scheduled` place, as
 * conversation `none`.
 */
export async function resolveTurnConnections(
  input: TurnConnectionInput,
  plugins: readonly PluginLoadResult[],
  deps: TurnConnectionDeps = defaultTurnConnectionDeps,
): Promise<TurnConnectionAccess> {
  if (!hasRequester(input)) return NO_CONNECTION_ACCESS;
  const requesterId = input.userId;
  const owner = input.scheduledOwner;
  const scheduled = owner !== undefined;
  const connectionUserId = owner?.userId ?? requesterId;
  const conversation = scheduled ? "none" : await resolveConversation(input, deps);
  const addressed = input.addressed;
  const featureIds = requiredFeatureIds(plugins, deps);
  if (featureIds.size === 0 || !deps.connectionsEnabled()) {
    return {
      requesterId,
      connectionUserId,
      conversation,
      addressed,
      scheduled,
      usableFeatures: new Set(),
      sharedResources: new Map(),
      featureStatus: new Map(),
      unusableSharedResources: new Map(),
      deniedFeatures: new Map(),
      usableChildren: new Map(),
    };
  }

  const facts: PermissionFacts = {
    requesterId: connectionUserId,
    role: owner?.role ?? input.role,
    conversation,
    channelId: input.channelId ?? null,
    addressed,
    ...(scheduled && { scheduled: true }),
  };
  const { denied: deniedFeatures, usableChildren } = await resolveDeniedFeatures(
    featureIds,
    facts,
    deps,
  );

  const readGrant = createGrantReader(deps.getConnection);
  const featureStatus =
    addressed || scheduled
      ? await resolveFeatureStatus(connectionUserId, featureIds, deps.getFeature, readGrant)
      : new Map<string, ConnectionStatus>();
  for (const id of deniedFeatures.keys()) {
    if (featureStatus.has(id)) featureStatus.set(id, "not_permitted");
  }
  const usableFeatures = new Set(
    [...featureStatus].filter(([, status]) => status === "usable").map(([id]) => id),
  );
  const permittedFeatureIds = new Set([...featureIds].filter((id) => !deniedFeatures.has(id)));
  const { shared, unusable } = await resolveSharedResources(
    input.accessGrants,
    permittedFeatureIds,
    deps.getFeature,
    readGrant,
  );
  return {
    requesterId,
    connectionUserId,
    conversation,
    addressed,
    scheduled,
    usableFeatures,
    sharedResources: shared,
    featureStatus,
    unusableSharedResources: unusable,
    deniedFeatures,
    usableChildren,
  };
}

/**
 * What tool assembly does with a connection-gated tool this turn. `sharedIds`, present only
 * when non-empty, also registers the tool in shared mode for those resource ids.
 */
export type ConnectionToolVerdict =
  | { kind: "register" }
  | { kind: "stub"; stubName: string; message: string; sharedIds?: readonly string[] }
  | { kind: "absent"; note?: string; sharedIds?: readonly string[] };

export interface ConnectionVerdictDeps {
  getFeature: typeof getFeature;
  getProvider: typeof getProvider;
  connectionsEnabled: () => boolean;
}

const defaultConnectionVerdictDeps: ConnectionVerdictDeps = {
  getFeature,
  getProvider,
  connectionsEnabled: () => connectionsEnabled(),
};

/** The display label of a feature's provider, falling back to the provider key. */
function providerLabelFor(
  feature: RegisteredFeature,
  deps: Pick<ConnectionVerdictDeps, "getProvider">,
): string {
  return deps.getProvider(feature.provider)?.spec.label ?? feature.provider;
}

/**
 * The prompt note for a turn where a feature's tools are registered only for the resources
 * shared in the thread. Undefined for an unregistered feature.
 */
export function sharedResourceNote(
  featureId: string,
  deps: ConnectionVerdictDeps = defaultConnectionVerdictDeps,
): string | undefined {
  const feature = deps.getFeature(featureId);
  if (!feature) return undefined;
  return `${feature.label} (${providerLabelFor(feature, deps)}): only the listed resources can be re-read here; anything else needs the person to ask Clack directly.`;
}

/**
 * The refusal for a resource shared in the thread whose grantor's connection is no longer
 * usable, naming the resource and the grantor.
 */
export function unusableSharedRefusal(
  featureId: string,
  entry: UnusableSharedResource,
  deps: Pick<ConnectionVerdictDeps, "getFeature" | "getProvider"> = defaultConnectionVerdictDeps,
): string {
  const feature = deps.getFeature(featureId);
  const label = feature ? providerLabelFor(feature, deps) : featureId;
  return `${entry.id} was shared in this thread by <@${entry.grantedBy}>, but their ${label} connection is no longer usable (${connectionStatusInWords(entry.status)}), so it can't be re-read until someone with access reads it again.`;
}

/**
 * What tool assembly does with a tool requiring `featureId` this turn: register it when the
 * requester's own grant makes the feature usable. Otherwise, for a registered feature with
 * connections enabled and a requester: when a permission denies the feature this turn, a stub
 * naming the denial (addressed) or a prompt note with the denial reason (not addressed);
 * otherwise a connect stub when the turn is addressed, or a prompt note saying the feature
 * works when the person asks Clack directly. Otherwise nothing.
 */
export function connectionToolVerdict(
  featureId: string,
  access: TurnConnectionAccess,
  deps: ConnectionVerdictDeps = defaultConnectionVerdictDeps,
): ConnectionToolVerdict {
  if (access.usableFeatures.has(featureId)) return { kind: "register" };
  const feature = deps.getFeature(featureId);
  if (!feature || !deps.connectionsEnabled()) return { kind: "absent" };
  const providerLabel = providerLabelFor(feature, deps);
  if (access.requesterId === null) return { kind: "absent" };
  if (access.scheduled) return scheduledVerdict(featureId, feature, providerLabel, access);
  const stubName = `connect_${feature.provider}_${feature.key}`;
  const denial = access.deniedFeatures.get(featureId);
  if (denial) {
    if (access.addressed) {
      return {
        kind: "stub",
        stubName,
        message: `${denial.reason} Tell the user; connecting or reconnecting won't change this, but an admin can change ${feature.label}'s permissions from the Connected accounts section of Clack's Home Tab.`,
      };
    }
    return { kind: "absent", note: denial.reason };
  }
  const sharedSuffix = unusableSharedSuffix(featureId, access);
  if (access.addressed) {
    const reason = stubReason(
      access.featureStatus.get(featureId) ?? "not_connected",
      providerLabel,
      feature.label,
    );
    return {
      kind: "stub",
      stubName,
      message: `${reason} Tell them they can connect, reconnect or add ${feature.label} from the Connected accounts section of Clack's Home Tab, then ask again.${sharedSuffix}`,
    };
  }
  return { kind: "absent", note: `${asksDirectlyNote(feature, providerLabel)}${sharedSuffix}` };
}

function asksDirectlyNote(feature: RegisteredFeature, providerLabel: string): string {
  return `${feature.label} (${providerLabel}) works when the person asks Clack directly (a DM, an @mention, a reaction or a thread reply to Clack).`;
}

/**
 * A scheduled run's verdict for a feature its creator's grant doesn't make usable. Never a
 * stub: when the feature's Where value leaves out scheduled jobs, the note says it works when
 * the person asks Clack directly; another denial gives its reason; otherwise the note names the
 * creator's connection status.
 */
function scheduledVerdict(
  featureId: string,
  feature: RegisteredFeature,
  providerLabel: string,
  access: TurnConnectionAccess,
): ConnectionToolVerdict {
  const denial = access.deniedFeatures.get(featureId);
  if (denial?.permissionId === wherePermissionId(featureId)) {
    return { kind: "absent", note: asksDirectlyNote(feature, providerLabel) };
  }
  if (denial) return { kind: "absent", note: denial.reason };
  const status = access.featureStatus.get(featureId) ?? "not_connected";
  return {
    kind: "absent",
    note: `${feature.label} (${providerLabel}) can't be used in this scheduled run: ${ownerReason(status, access.connectionUserId, providerLabel, feature.label)} The job's creator can connect, reconnect or add ${feature.label} from the Connected accounts section of Clack's Home Tab.${unusableSharedSuffix(featureId, access)}`,
  };
}

/** Why the job's creator can't use a feature, naming them. */
function ownerReason(
  status: ConnectionStatus,
  ownerId: string | null,
  providerLabel: string,
  featureLabel: string,
): string {
  const owner = ownerId === null ? "the job's creator" : `<@${ownerId}>`;
  return connectionReason(status, owner, providerLabel, featureLabel);
}

/** Why the requester can't use a feature, as the connect stub's opening sentence. */
function stubReason(status: ConnectionStatus, providerLabel: string, featureLabel: string): string {
  return connectionReason(status, "The user", providerLabel, featureLabel);
}

/** Why `subject` can't use a feature, by their connection status. */
function connectionReason(
  status: ConnectionStatus,
  subject: string,
  providerLabel: string,
  featureLabel: string,
): string {
  switch (status) {
    case "expired":
      return `${subject}'s ${providerLabel} connection has expired.`;
    case "feature_not_granted":
      return `${subject}'s ${providerLabel} connection doesn't include ${featureLabel}.`;
    case "missing_scope":
      return `${subject}'s ${providerLabel} connection is missing a permission ${featureLabel} needs.`;
    case "not_permitted":
      return `${featureLabel} is not permitted here.`;
    case "not_connected":
    case "usable":
      return `${subject} hasn't connected ${providerLabel} for ${featureLabel}.`;
  }
}

export interface PluginToolTurnInput {
  role: UserRole;
  pluginActor?: string;
  /** Integrations attached to the session. */
  attachedIntegrations: readonly string[];
  /** Topics pre-attached for this turn. */
  preAttachedTopics: readonly string[];
}

/**
 * Whether a plugin group's server is loaded at session start for this turn: an on-demand group
 * when attached to the session or pre-attached, a cron group only when pre-attached.
 */
export function pluginServerLoadedAtStart(
  spec: PluginMcpServerSpec,
  input: Pick<PluginToolTurnInput, "attachedIntegrations" | "preAttachedTopics">,
): boolean {
  if (input.preAttachedTopics.includes(spec.fullName)) return true;
  return spec.kind === "onDemand" && input.attachedIntegrations.includes(spec.fullName);
}

/**
 * What a turn does with one plugin tool. `skip` when the role gate fails (the acting plugin's
 * own tools always pass) or when the tool's on-demand server is not loaded at session start:
 * the tool is then not in the turn's initial tool set. Otherwise the connection verdict for a
 * connection-gated tool, or `register`.
 */
export function pluginToolTurnVerdict(
  plugin: PluginLoadResult,
  tool: RegisteredTool,
  input: PluginToolTurnInput,
  access: TurnConnectionAccess,
  deps: ConnectionVerdictDeps = defaultConnectionVerdictDeps,
): { kind: "skip" } | ConnectionToolVerdict {
  if (plugin.name !== input.pluginActor && !meetsMinimumRole(input.role, tool.minRole)) {
    return { kind: "skip" };
  }
  if (tool.serverKey !== undefined) {
    const spec = plugin.mcpServers.find((server) => server.key === tool.serverKey);
    if (!spec || !pluginServerLoadedAtStart(spec, input)) return { kind: "skip" };
  }
  if (tool.requiresConnection) {
    const { provider, feature } = tool.requiresConnection;
    const verdict: ConnectionToolVerdict =
      deps.getFeature(feature)?.provider !== provider
        ? { kind: "absent" }
        : connectionToolVerdict(feature, access, deps);
    return withSharedMode(plugin, tool, verdict, access, deps);
  }
  return { kind: "register" };
}

/**
 * Layer the session's shared resources over a connection-gated tool's verdict when the
 * requester's own grant doesn't apply: when any of the plugin's tools on the feature reads
 * shared resources, the feature's note becomes the shared-resource note, and a shareable tool
 * is also registered in shared mode for those resources.
 */
function withSharedMode(
  plugin: PluginLoadResult,
  tool: RegisteredTool,
  verdict: ConnectionToolVerdict,
  access: TurnConnectionAccess,
  deps: ConnectionVerdictDeps,
): ConnectionToolVerdict {
  const requires = tool.requiresConnection;
  if (!requires || verdict.kind === "register" || access.requesterId === null) return verdict;
  const sharedIds = (access.sharedResources.get(requires.feature) ?? []).map((entry) => entry.id);
  if (sharedIds.length === 0) return verdict;
  const featureShared = plugin.tools.some(
    (other) =>
      other.requiresConnection?.feature === requires.feature &&
      other.requiresConnection.shareInThread !== undefined,
  );
  if (!featureShared) return verdict;
  let result: ConnectionToolVerdict = verdict;
  if (result.kind === "absent" && result.note !== undefined) {
    const sharedNote = sharedResourceNote(requires.feature, deps);
    const note =
      sharedNote === undefined
        ? result.note
        : `${sharedNote}${unusableSharedSuffix(requires.feature, access)}`;
    result = { ...result, note };
  }
  if (requires.shareInThread !== undefined) result = { ...result, sharedIds };
  return result;
}

/**
 * Short names of the plugin tools registered for a turn: every tool whose verdict is
 * `register` or that is registered in shared mode.
 */
export function turnPluginToolNames(
  plugins: readonly PluginLoadResult[],
  input: PluginToolTurnInput,
  access: TurnConnectionAccess,
  deps: ConnectionVerdictDeps = defaultConnectionVerdictDeps,
): Set<string> {
  const names = new Set<string>();
  for (const plugin of plugins) {
    for (const tool of plugin.tools) {
      const verdict = pluginToolTurnVerdict(plugin, tool, input, access, deps);
      if (verdict.kind === "register" || (verdict.kind !== "skip" && verdict.sharedIds)) {
        names.add(tool.name);
      }
    }
  }
  return names;
}
