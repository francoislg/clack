/**
 * Access grants: the record of targets a session or schedule may read on its requester's
 * behalf. Slack grants name a conversation or file; connection grants name a resource of a
 * plugin connection feature and always carry who granted it and when.
 */
import { z } from "zod";
import { logger } from "./logger.js";

/** The Slack target kinds a grant can name. */
export type SlackGrantKind = "slackConversation" | "slackFile";

/** One grant: a Slack conversation or file, or a resource of a connection feature. */
export type AccessGrant =
  | { kind: SlackGrantKind; id: string; grantedBy?: string; grantedAt?: string }
  | {
      kind: "connectionResource";
      feature: string;
      id: string;
      grantedBy: string;
      grantedAt: string;
    };

const slackGrantZod = z.object({
  kind: z.enum(["slackConversation", "slackFile"]),
  id: z.string(),
  grantedBy: z.string().optional(),
  grantedAt: z.string().optional(),
});

const connectionGrantZod = z.object({
  kind: z.literal("connectionResource"),
  feature: z.string(),
  id: z.string(),
  grantedBy: z.string(),
  grantedAt: z.string(),
});

/** Permissive schema for one persisted grant entry. */
export const accessGrantZod: z.ZodType<AccessGrant> = z.discriminatedUnion("kind", [
  slackGrantZod,
  connectionGrantZod,
]);

const legacyIdListZod = z.array(z.string());
const grantListZod = z.array(accessGrantZod);

/**
 * Read a persisted grant list. `undefined`/`null` reads as no grants; a list of ids reads as
 * Slack grants (an id starting with `F` is a file, any other a conversation); a list of grant
 * entries reads as itself. Any other value is logged and reads as no grants.
 */
export function readAccessGrants(value: unknown): AccessGrant[] {
  if (value === undefined || value === null) return [];
  const legacy = legacyIdListZod.safeParse(value);
  if (legacy.success) {
    return legacy.data.map((id) => ({
      kind: id.startsWith("F") ? "slackFile" : "slackConversation",
      id,
    }));
  }
  const parsed = grantListZod.safeParse(value);
  if (parsed.success) return parsed.data;
  logger.warn(`Ignoring malformed access grants: ${parsed.error.message}`);
  return [];
}

/** A Slack grant of this kind and id, recorded now for `grantedBy`. */
export function slackGrant(kind: SlackGrantKind, id: string, grantedBy: string): AccessGrant {
  return { kind, id, grantedBy, grantedAt: new Date().toISOString() };
}

/**
 * Move a record's legacy `accessGranted` id list onto `accessGrants` (when that key is absent)
 * and drop the legacy key. Non-objects pass through unchanged.
 */
export function moveLegacyAccessGranted<T>(raw: T): T {
  if (typeof raw !== "object" || raw === null || !("accessGranted" in raw)) return raw;
  const { accessGranted, ...rest } = raw;
  const moved: object = "accessGrants" in rest ? rest : { ...rest, accessGrants: accessGranted };
  return moved as T;
}

function sameIdentity(a: AccessGrant, b: AccessGrant): boolean {
  if (a.kind === "connectionResource" || b.kind === "connectionResource") {
    return (
      a.kind === "connectionResource" &&
      b.kind === "connectionResource" &&
      a.feature === b.feature &&
      a.id === b.id
    );
  }
  return a.kind === b.kind && a.id === b.id;
}

/**
 * Return a new list holding `grant`, at most one entry per identity (Slack: kind + id;
 * connection: feature + id). An existing entry is kept unless `replaceGrantor` returns true
 * for it, in which case `grant` takes its place.
 */
export function addAccessGrant(
  grants: readonly AccessGrant[],
  grant: AccessGrant,
  options?: { replaceGrantor?: (existing: AccessGrant) => boolean },
): AccessGrant[] {
  const index = grants.findIndex((existing) => sameIdentity(existing, grant));
  if (index === -1) return [...grants, grant];
  const existing = grants[index];
  if (!options?.replaceGrantor?.(existing)) return [...grants];
  return grants.map((entry, i) => (i === index ? grant : entry));
}

/** Whether the list grants the Slack target of this kind and id. */
export function hasSlackGrant(
  grants: readonly AccessGrant[],
  kind: SlackGrantKind,
  id: string,
): boolean {
  return grants.some((grant) => grant.kind === kind && grant.id === id);
}

/** The connection-resource grants for one feature. */
export function connectionGrantsFor(
  grants: readonly AccessGrant[],
  feature: string,
): Extract<AccessGrant, { kind: "connectionResource" }>[] {
  return grants.filter(
    (grant): grant is Extract<AccessGrant, { kind: "connectionResource" }> =>
      grant.kind === "connectionResource" && grant.feature === feature,
  );
}
