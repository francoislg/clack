import { z } from "zod";
import type { ConnectionGrant } from "./store.js";

export type ConversationKind = "dm" | "group" | "channel" | "none";

/**
 * Where a connection feature can be used: `dm` = DMs with Clack only, `private` = DMs and
 * group DMs, `anywhere` = DMs, group DMs and channels.
 */
export const WHERE_VALUES = ["dm", "private", "anywhere"] as const;
export const whereValueZod = z.enum(WHERE_VALUES);
export type WhereValue = z.infer<typeof whereValueZod>;

/**
 * Why a feature is or isn't usable for a turn. `not_permitted` when a permission on the feature
 * denies the turn (set by the turn gate, never by `connectionStatus`).
 */
export type ConnectionStatus =
  | "usable"
  | "not_connected"
  | "expired"
  | "feature_not_granted"
  | "missing_scope"
  | "not_permitted";

/**
 * A grant's status for a feature: `not_connected` without a grant, `expired` when it isn't
 * active, `feature_not_granted` when it doesn't list the feature, `missing_scope` when it lacks
 * a scope the feature needs, otherwise `usable`.
 */
export function connectionStatus(
  grant: ConnectionGrant | null,
  feature: { id: string; scopes: readonly string[] },
): ConnectionStatus {
  if (grant === null) return "not_connected";
  if (grant.status !== "active") return "expired";
  if (!grant.features.includes(feature.id)) return "feature_not_granted";
  if (!feature.scopes.every((scope) => grant.scopes.includes(scope))) return "missing_scope";
  return "usable";
}

/**
 * Whether a grant makes a feature usable: the grant is active, lists the feature, and holds
 * every scope the feature needs.
 */
export function isConnectionUsable(
  grant: ConnectionGrant | null,
  feature: { id: string; scopes: readonly string[] },
): boolean {
  return connectionStatus(grant, feature) === "usable";
}
