/**
 * Admin-set permissions on connection features: a fixed core catalog of a Where permission and
 * a Minimum role permission per feature. Each is evaluated per turn against the turn's facts.
 */

import { z } from "zod";
import { logger } from "../logger.js";
import { meetsMinimumRole } from "../permissions.js";
import { zodErrorToResult } from "../plugins-sdk/zodResult.js";
import type { UserRole } from "../roles.js";
import {
  assignableRoleZod,
  whereValueZod,
  type AssignableRole,
  type ConversationKind,
  type WherePlace,
} from "./gate.js";
import { getFeature, type RegisteredFeature } from "./registry.js";

/** What a turn looks like to a permission. */
export interface PermissionFacts {
  requesterId: string;
  role: UserRole;
  conversation: ConversationKind;
  channelId: string | null;
  addressed: boolean;
  /** A scheduled run: Where is checked against the `scheduled` place, not the conversation. */
  scheduled?: boolean;
}

export type PermissionVerdict = { allowed: true } | { allowed: false; reason?: string };

/** A permission value: a Where place list or a minimum role. */
export type PermissionValue = string | string[];

/** Stored permission values keyed by permission id. */
export interface StoredPermissionValues {
  readonly [permissionId: string]: PermissionValue;
}

/** Stored permission entries as the store returns them, keyed by permission id. */
export interface StoredPermissionEntries {
  readonly [permissionId: string]: { value?: unknown };
}

/** The shape any stored permission value must have, whatever its permission. */
export const permissionValueShapeZod: z.ZodType<PermissionValue> = z.union([
  z.string(),
  z.array(z.string()),
]);

/** The stored permission values whose `value` has a permission value's shape. */
export function toStoredPermissionValues(entries: StoredPermissionEntries): StoredPermissionValues {
  return Object.fromEntries(
    Object.entries(entries).flatMap(([id, entry]) => {
      const parsed = permissionValueShapeZod.safeParse(entry.value);
      if (parsed.success) return [[id, parsed.data]];
      if (entry.value === undefined) return [];
      warnOnce(
        `${id}|${JSON.stringify(entry.value)}`,
        `[connections] Ignoring stored value of permission "${id}": not a permission value; using its default`,
      );
      return [];
    }),
  );
}

interface PermissionBase {
  /** `<featureId>/where`, `<featureId>/minRole`, `<childId>/where`, or `<childId>/minRole`. */
  id: string;
  label: string;
}

export type RegisteredPermission =
  | (PermissionBase & { type: "conversation"; defaultValue: WherePlace[] })
  | (PermissionBase & { type: "role"; defaultValue: AssignableRole });

export type PermissionType = RegisteredPermission["type"];

const warnedStoredValues = new Set<string>();

export interface PermissionRegistryDeps {
  getFeature: typeof getFeature;
}

const defaultDeps: PermissionRegistryDeps = { getFeature };

export function resetConnectionPermissionsForTesting(): void {
  warnedStoredValues.clear();
}

/** The id of a feature's Where permission. */
export function wherePermissionId(featureIdValue: string): string {
  return `${featureIdValue}/where`;
}

/** The Where permission every feature has, defaulting to the feature's `defaultWhere`. */
export function builtInWherePermission(feature: RegisteredFeature): RegisteredPermission {
  return {
    id: wherePermissionId(feature.id),
    label: "Where it can be used",
    type: "conversation",
    defaultValue: feature.defaultWhere,
  };
}

/** The Minimum role permission every feature has, defaulting to the feature's `defaultMinRole`. */
export function builtInMinRolePermission(feature: RegisteredFeature): RegisteredPermission {
  return {
    id: `${feature.id}/minRole`,
    label: "Minimum role",
    type: "role",
    defaultValue: feature.defaultMinRole,
  };
}

/** A feature's permissions: Where, then Minimum role. */
export function permissionsForFeature(
  featureIdValue: string,
  deps: PermissionRegistryDeps = defaultDeps,
): RegisteredPermission[] {
  const feature = deps.getFeature(featureIdValue);
  if (!feature) return [];
  return [builtInWherePermission(feature), builtInMinRolePermission(feature)];
}

/** A feature child's id; `#` never appears in a feature key. */
export function childId(featureIdValue: string, childKey: string): string {
  return `${featureIdValue}#${childKey}`;
}

/** The child a permission belongs to. */
export interface ChildRef {
  key: string;
  label: string;
}

/**
 * A feature child's permissions: Where, then Minimum role, each defaulting to the parent
 * permission's effective value.
 */
export function permissionsForChild(
  featureIdValue: string,
  childKey: string,
  storedValues: StoredPermissionValues,
  deps: PermissionRegistryDeps = defaultDeps,
): RegisteredPermission[] {
  const feature = deps.getFeature(featureIdValue);
  if (!feature) return [];
  const id = childId(featureIdValue, childKey);
  return [
    childPermission(builtInWherePermission(feature), wherePermissionId(id), storedValues),
    childPermission(builtInMinRolePermission(feature), `${id}/minRole`, storedValues),
  ];
}

function childPermission(
  parent: RegisteredPermission,
  id: string,
  storedValues: StoredPermissionValues,
): RegisteredPermission {
  const parentValue = effectiveValue(parent, storedValues[parent.id]);
  switch (parent.type) {
    case "conversation": {
      const parsed = whereValueZod.safeParse(parentValue);
      return { ...parent, id, defaultValue: parsed.success ? parsed.data : parent.defaultValue };
    }
    case "role": {
      const parsed = assignableRoleZod.safeParse(parentValue);
      return { ...parent, id, defaultValue: parsed.success ? parsed.data : parent.defaultValue };
    }
  }
}

/** The schema a permission's stored value must satisfy. */
export function permissionValueZod(permission: RegisteredPermission): z.ZodType<PermissionValue> {
  switch (permission.type) {
    case "conversation":
      return whereValueZod;
    case "role":
      return assignableRoleZod;
  }
}

/** The value a permission evaluates with: the stored one when valid, otherwise its default. */
export function effectiveValue(permission: RegisteredPermission, stored: unknown): PermissionValue {
  if (stored === undefined) return permission.defaultValue;
  const parsed = permissionValueZod(permission).safeParse(stored);
  if (parsed.success) return parsed.data;
  warnOnce(
    `${permission.id}|${JSON.stringify(stored)}`,
    `[connections] Ignoring stored value of permission "${permission.id}": ${zodErrorToResult(parsed.error, "value").error}; using its default`,
  );
  return permission.defaultValue;
}

function warnOnce(key: string, message: string): void {
  if (warnedStoredValues.has(key)) return;
  warnedStoredValues.add(key);
  logger.warn(message);
}

export type FeatureVerdict =
  | { allowed: true }
  | { allowed: false; permissionId: string; reason: string };

/** Evaluates a feature's permissions in order; the first denial decides. */
export function evaluateFeature(
  featureIdValue: string,
  facts: PermissionFacts,
  storedValues: StoredPermissionValues,
  deps: PermissionRegistryDeps = defaultDeps,
): FeatureVerdict {
  const feature = deps.getFeature(featureIdValue);
  if (!feature) return { allowed: true };
  return evaluatePermissions(
    permissionsForFeature(featureIdValue, deps),
    facts,
    storedValues,
    feature.label,
  );
}

/** Evaluates a feature child's permissions in order; the first denial decides. */
export function evaluateChild(
  featureIdValue: string,
  child: ChildRef,
  facts: PermissionFacts,
  storedValues: StoredPermissionValues,
  deps: PermissionRegistryDeps = defaultDeps,
): FeatureVerdict {
  if (!deps.getFeature(featureIdValue)) return { allowed: true };
  return evaluatePermissions(
    permissionsForChild(featureIdValue, child.key, storedValues, deps),
    facts,
    storedValues,
    child.label,
  );
}

function evaluatePermissions(
  permissions: RegisteredPermission[],
  facts: PermissionFacts,
  storedValues: StoredPermissionValues,
  label: string,
): FeatureVerdict {
  for (const permission of permissions) {
    const value = effectiveValue(permission, storedValues[permission.id]);
    const verdict = evaluatePermission(permission, value, facts, label);
    if (!verdict.allowed) {
      return {
        allowed: false,
        permissionId: permission.id,
        reason: verdict.reason ?? `${label} is not available here (${permission.label}).`,
      };
    }
  }
  return { allowed: true };
}

function deny(reason?: string): PermissionVerdict {
  return reason === undefined ? { allowed: false } : { allowed: false, reason };
}

function invalidValue(permission: RegisteredPermission, error: z.ZodError): PermissionVerdict {
  logger.warn(
    `[connections] Permission "${permission.id}" has an invalid value: ${zodErrorToResult(error, "value").error}`,
  );
  return deny();
}

const GROUP_AND_CHANNEL_NAMES = { group: "group DMs", channel: "channels" } as const;

function whereDenial(featureLabel: string, facts: PermissionFacts, places: WherePlace[]): string {
  if (facts.scheduled === true) return `${featureLabel} is not available in scheduled jobs.`;
  if (facts.conversation === "none") return `${featureLabel} is not available in this kind of run.`;
  if (facts.conversation === "dm" || places.length === 1) {
    return `${featureLabel} only works in a DM with Clack.`;
  }
  return `${featureLabel} is not available in ${GROUP_AND_CHANNEL_NAMES[facts.conversation]}.`;
}

/** One permission's verdict for a value against a turn's facts. */
export function evaluatePermission(
  permission: RegisteredPermission,
  value: unknown,
  facts: PermissionFacts,
  featureLabel: string,
): PermissionVerdict {
  switch (permission.type) {
    case "conversation": {
      const parsed = whereValueZod.safeParse(value);
      if (!parsed.success) return invalidValue(permission, parsed.error);
      const places = new Set<string>(parsed.data);
      const allowed =
        facts.scheduled === true ? places.has("scheduled") : places.has(facts.conversation);
      return allowed ? { allowed: true } : deny(whereDenial(featureLabel, facts, parsed.data));
    }
    case "role": {
      const parsed = assignableRoleZod.safeParse(value);
      if (!parsed.success) return invalidValue(permission, parsed.error);
      return meetsMinimumRole(facts.role, parsed.data)
        ? { allowed: true }
        : deny(`${featureLabel} is limited to ${parsed.data} and above.`);
    }
  }
}
