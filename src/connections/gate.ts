import { z } from "zod";
import type { ConnectionGrant } from "./store.js";

export type ConversationKind = "dm" | "group" | "channel" | "none";

/**
 * The places a connection feature can be used: `dm` = DMs with Clack, `group` = group DMs,
 * `channel` = channels and their threads, `scheduled` = scheduled jobs.
 */
export const WHERE_VALUES = ["dm", "group", "channel", "scheduled"] as const;
export type WherePlace = (typeof WHERE_VALUES)[number];

/**
 * A Where value: a list of places. `dm` is always in it; the parsed list is deduped and in
 * `WHERE_VALUES` order.
 */
export const whereValueZod = z
  .array(z.enum(WHERE_VALUES))
  .transform((places): WherePlace[] =>
    WHERE_VALUES.filter((place) => place === "dm" || places.includes(place)),
  );
export type WhereValue = z.output<typeof whereValueZod>;

/** The Clack roles a Minimum role permission can name. */
export const ASSIGNABLE_ROLES = ["member", "dev", "admin", "owner"] as const;
export const assignableRoleZod = z.enum(ASSIGNABLE_ROLES);
export type AssignableRole = z.infer<typeof assignableRoleZod>;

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
