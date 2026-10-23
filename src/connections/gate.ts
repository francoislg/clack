import type { ConnectionGrant } from "./store.js";

export type ConversationKind = "dm" | "group" | "channel" | "none";

/** Why a grant does or doesn't make a feature usable. */
export type ConnectionStatus =
  | "usable"
  | "not_connected"
  | "expired"
  | "feature_not_granted"
  | "missing_scope";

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
