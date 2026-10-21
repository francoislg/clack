import type { ConnectionGrant } from "./store.js";

export type ConversationKind = "dm" | "group" | "channel" | "none";

/**
 * Whether a grant makes a feature usable in a conversation: the grant is active, lists the
 * feature, allows the conversation kind, and holds every scope the feature needs.
 */
export function isConnectionUsable(
  grant: ConnectionGrant | null,
  feature: { id: string; scopes: readonly string[] },
  conversation: ConversationKind,
): boolean {
  if (grant === null) return false;
  if (grant.status !== "active") return false;
  if (!grant.features.includes(feature.id)) return false;
  if (conversation === "none") return false;
  if (!grant.contexts.some((context) => context === conversation)) return false;
  return feature.scopes.every((scope) => grant.scopes.includes(scope));
}
