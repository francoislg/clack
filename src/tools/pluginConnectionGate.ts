/**
 * Per-turn availability of connection-gated plugin tools. The async half resolves the turn's
 * requester, conversation kind and usable features once; the sync half classifies each tool
 * against that snapshot, so tool assembly and reference resolution decide the same way.
 */

import type { App } from "@slack/bolt";
import { isChannellessChannelId } from "../channelless.js";
import { isConnectionUsable, type ConversationKind } from "../connections/gate.js";
import { getFeature, getProvider } from "../connections/registry.js";
import { connectionsEnabled } from "../connections/secretsKey.js";
import { getConnection } from "../connections/store.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { meetsMinimumRole } from "../permissions.js";
import type { PluginLoadResult, PluginMcpServerSpec, RegisteredTool } from "../plugins-sdk/sdk.js";
import type { UserRole } from "../roles.js";
import { conversationKind, getChannelInfo } from "../slack/channelCache.js";

export interface TurnConnectionAccess {
  /** The turn's requester, or null when the run has none. */
  requesterId: string | null;
  conversation: ConversationKind;
  /** Registered feature ids the requester's grants make usable in this conversation. */
  usableFeatures: ReadonlySet<string>;
}

export const NO_CONNECTION_ACCESS: TurnConnectionAccess = {
  requesterId: null,
  conversation: "none",
  usableFeatures: new Set(),
};

export interface TurnConnectionInput {
  userId: string;
  role: UserRole;
  noRequester?: boolean;
  pluginActor?: string;
  channelId?: string;
  slackClient?: App["client"];
}

export interface TurnConnectionDeps {
  getChannelInfo: typeof getChannelInfo;
  getConnection: typeof getConnection;
  getFeature: typeof getFeature;
  connectionsEnabled: () => boolean;
}

const defaultTurnConnectionDeps: TurnConnectionDeps = {
  getChannelInfo,
  getConnection,
  getFeature,
  connectionsEnabled: () => connectionsEnabled(),
};

function hasRequester(input: TurnConnectionInput): boolean {
  return input.noRequester !== true && input.pluginActor === undefined && input.role !== "system";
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

/** Every feature id a loaded plugin tool requires. */
function requiredFeatureIds(plugins: readonly PluginLoadResult[]): Set<string> {
  const ids = new Set<string>();
  for (const plugin of plugins) {
    for (const tool of plugin.tools) {
      if (tool.requiresConnection) ids.add(tool.requiresConnection.feature);
    }
  }
  return ids;
}

/** A DM turn whose requester can use every connection feature the plugins' tools require. */
export function everyConnectionFeatureAccess(
  requesterId: string,
  plugins: readonly PluginLoadResult[],
): TurnConnectionAccess {
  return { requesterId, conversation: "dm", usableFeatures: requiredFeatureIds(plugins) };
}

/** Resolve the turn's requester, conversation kind and usable connection features. */
export async function resolveTurnConnections(
  input: TurnConnectionInput,
  plugins: readonly PluginLoadResult[],
  deps: TurnConnectionDeps = defaultTurnConnectionDeps,
): Promise<TurnConnectionAccess> {
  if (!hasRequester(input)) return NO_CONNECTION_ACCESS;
  const requesterId = input.userId;
  const conversation = await resolveConversation(input, deps);
  const usableFeatures = new Set<string>();
  const featureIds = requiredFeatureIds(plugins);
  if (featureIds.size === 0 || conversation === "none" || !deps.connectionsEnabled()) {
    return { requesterId, conversation, usableFeatures };
  }
  for (const id of featureIds) {
    const feature = deps.getFeature(id);
    if (!feature) continue;
    try {
      const grant = await deps.getConnection(requesterId, feature.provider);
      if (isConnectionUsable(grant, { id, scopes: feature.scopes }, conversation)) {
        usableFeatures.add(id);
      }
    } catch (error) {
      logger.warn(
        `[connections] Could not read ${requesterId}'s ${feature.provider} grant: ${errorMessage(error)}`,
      );
    }
  }
  return { requesterId, conversation, usableFeatures };
}

export type ConnectionToolVerdict =
  | { kind: "register" }
  | { kind: "stub"; stubName: string; message: string }
  | { kind: "absent"; note?: string };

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

/**
 * What tool assembly does with a tool requiring `featureId` this turn: register it when the
 * feature is usable; otherwise, for a registered feature with connections enabled, a connect
 * stub in a DM or a prompt note elsewhere; otherwise nothing.
 */
export function connectionToolVerdict(
  featureId: string,
  access: TurnConnectionAccess,
  deps: ConnectionVerdictDeps = defaultConnectionVerdictDeps,
): ConnectionToolVerdict {
  if (access.usableFeatures.has(featureId)) return { kind: "register" };
  const feature = deps.getFeature(featureId);
  if (!feature || !deps.connectionsEnabled()) return { kind: "absent" };
  const providerLabel = deps.getProvider(feature.provider)?.spec.label ?? feature.provider;
  if (access.conversation === "dm") {
    return {
      kind: "stub",
      stubName: `connect_${feature.provider}_${feature.key}`,
      message: `The user has no usable ${providerLabel} connection for ${feature.label}: it is not connected, has expired, or doesn't include this feature. Tell them they can connect, reconnect or add ${feature.label} from the Connected accounts section of Clack's Home Tab, then ask again.`,
    };
  }
  if (access.requesterId === null) return { kind: "absent" };
  return {
    kind: "absent",
    note: `${feature.label} (${providerLabel}) is available only in a direct message with Clack.`,
  };
}

export interface PluginToolTurnInput {
  role: UserRole;
  pluginActor?: string;
  /** Integrations attached to the session. */
  attachedIntegrations: readonly string[];
  /** Topics pre-attached for this turn. */
  preAttachedTopics: readonly string[];
}

/** Whether an on-demand plugin server is loaded at session start for this turn. */
export function pluginServerLoadedAtStart(
  spec: PluginMcpServerSpec,
  input: Pick<PluginToolTurnInput, "attachedIntegrations" | "preAttachedTopics">,
): boolean {
  return (
    spec.autoload ||
    input.attachedIntegrations.includes(spec.fullName) ||
    input.preAttachedTopics.includes(spec.fullName)
  );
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
    if (deps.getFeature(feature)?.provider !== provider) return { kind: "absent" };
    return connectionToolVerdict(feature, access, deps);
  }
  return { kind: "register" };
}

/** Short names of the plugin tools registered for a turn: every tool whose verdict is `register`. */
export function turnPluginToolNames(
  plugins: readonly PluginLoadResult[],
  input: PluginToolTurnInput,
  access: TurnConnectionAccess,
  deps: ConnectionVerdictDeps = defaultConnectionVerdictDeps,
): Set<string> {
  const names = new Set<string>();
  for (const plugin of plugins) {
    for (const tool of plugin.tools) {
      if (pluginToolTurnVerdict(plugin, tool, input, access, deps).kind === "register") {
        names.add(tool.name);
      }
    }
  }
  return names;
}
