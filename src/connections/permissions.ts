/**
 * Admin-set permissions on connection features: a built-in Where permission per feature plus
 * plugin-declared permissions. Each is evaluated per turn against the turn's facts.
 */

import { z } from "zod";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { meetsMinimumRole } from "../permissions.js";
import { zodErrorToResult } from "../plugins-sdk/zodResult.js";
import type { UserRole } from "../roles.js";
import { whereValueZod, type ConversationKind } from "./gate.js";
import {
  featureId,
  getFeature,
  keyZod,
  refuse,
  type RegisteredFeature,
  type RegistrationResult,
} from "./registry.js";

export const ASSIGNABLE_ROLES = ["member", "dev", "admin", "owner"] as const;

/** What a turn looks like to a permission. */
export interface PermissionFacts {
  requesterId: string;
  role: UserRole;
  conversation: ConversationKind;
  channelId: string | null;
  addressed: boolean;
}

export type PermissionVerdict = { allowed: true } | { allowed: false; reason?: string };

/**
 * A plugin permission's evaluator. `tool` is reserved for per-tool permissions and is always
 * undefined today. Must be synchronous.
 */
export type PermissionEvaluator<V> = (
  value: V,
  facts: PermissionFacts,
  tool?: string,
) => PermissionVerdict;

/**
 * A permission value: a Where value, minimum role or select option value (string), a channel
 * id list, or a boolean. A stored value of the wrong shape for its permission is ignored.
 */
export type PermissionValue = string | boolean | string[];

/** Stored permission values keyed by permission id. */
export interface StoredPermissionValues {
  readonly [permissionId: string]: PermissionValue;
}

/** The shape any stored permission value must have, whatever its permission. */
export const permissionValueShapeZod: z.ZodType<PermissionValue> = z.union([
  z.string(),
  z.boolean(),
  z.array(z.string()),
]);

/** The stored permission values whose `value` has a permission value's shape. */
export function toStoredPermissionValues(
  entries: Readonly<Record<string, { value?: unknown }>>,
): StoredPermissionValues {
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

const channelIdZod = z.string().regex(/^[CG][A-Z0-9]+$/);
const assignableRoleZod = z.enum(ASSIGNABLE_ROLES);

const booleanEvaluatorZod = z.custom<PermissionEvaluator<boolean>>(
  (value) => typeof value === "function",
  { message: "must be a function" },
);
const selectEvaluatorZod = z.custom<PermissionEvaluator<string>>(
  (value) => typeof value === "function",
  { message: "must be a function" },
);

const permissionBase = {
  key: keyZod,
  label: z.string().min(1),
  description: z.string().min(1).optional(),
  features: z.array(keyZod).min(1),
};

const selectOptionZod = z.object({ value: z.string().min(1), label: z.string().min(1) });

export const connectionPermissionSpecZod = z
  .discriminatedUnion("type", [
    z.object({ ...permissionBase, type: z.literal("conversation"), default: whereValueZod }),
    z.object({ ...permissionBase, type: z.literal("role"), default: assignableRoleZod }),
    z.object({ ...permissionBase, type: z.literal("channels"), default: z.array(channelIdZod) }),
    z.object({
      ...permissionBase,
      type: z.literal("boolean"),
      default: z.boolean(),
      evaluate: booleanEvaluatorZod,
    }),
    z.object({
      ...permissionBase,
      type: z.literal("select"),
      options: z
        .array(selectOptionZod)
        .min(1)
        .refine(
          (options) => new Set(options.map((option) => option.value)).size === options.length,
          { message: "option values must be unique" },
        ),
      default: z.string(),
      evaluate: selectEvaluatorZod,
    }),
  ])
  .superRefine((spec, ctx) => {
    if (spec.type === "select" && !spec.options.some((option) => option.value === spec.default)) {
      ctx.addIssue({
        code: "custom",
        path: ["default"],
        message: "default must be one of the options",
      });
    }
  });

export type ConnectionPermissionSpec = z.input<typeof connectionPermissionSpecZod>;

export type PermissionType = "conversation" | "role" | "channels" | "boolean" | "select";

type StoredEvaluator = (value: unknown, facts: PermissionFacts, tool?: string) => unknown;

export interface RegisteredPermission {
  /** `<plugin>:<key>`, or `<featureId>/where` for the built-in Where permission. */
  id: string;
  builtIn: boolean;
  ownerPlugin: string;
  label: string;
  description?: string;
  featureIds: string[];
  type: PermissionType;
  defaultValue: PermissionValue;
  options?: { value: string; label: string }[];
  /** A plugin permission's evaluator; its result is validated before use. */
  evaluate?: StoredEvaluator;
}

const permissions = new Map<string, RegisteredPermission>();
const warnedStoredValues = new Set<string>();

export interface PermissionRegistryDeps {
  getFeature: typeof getFeature;
}

const defaultDeps: PermissionRegistryDeps = { getFeature };

function keyOf(spec: unknown): string {
  const parsed = z.object({ key: z.string() }).safeParse(spec);
  return parsed.success ? parsed.data.key : "";
}

export function registerConnectionPermission(
  pluginName: string,
  spec: ConnectionPermissionSpec,
  deps: PermissionRegistryDeps = defaultDeps,
): RegistrationResult {
  const parsed = connectionPermissionSpecZod.safeParse(spec);
  if (!parsed.success) {
    const key = keyOf(spec);
    return refuse(
      pluginName,
      `connection permission "${key}"`,
      zodErrorToResult(parsed.error, "permission").error,
    );
  }
  const data = parsed.data;
  const missing = data.features.find((key) => !deps.getFeature(featureId(pluginName, key)));
  if (missing !== undefined) {
    return refuse(
      pluginName,
      `connection permission "${data.key}"`,
      `feature "${missing}" is not registered by plugin "${pluginName}"`,
    );
  }
  const id = `${pluginName}:${data.key}`;
  if (permissions.has(id)) {
    return refuse(
      pluginName,
      `connection permission "${data.key}"`,
      `permission "${data.key}" is already registered`,
    );
  }
  const base = {
    id,
    builtIn: false,
    ownerPlugin: pluginName,
    label: data.label,
    description: data.description,
    featureIds: data.features.map((key) => featureId(pluginName, key)),
    type: data.type,
    defaultValue: data.default,
  };
  if (data.type === "boolean") {
    const evaluate = data.evaluate;
    permissions.set(id, {
      ...base,
      evaluate: (value, facts, tool) => evaluate(z.boolean().parse(value), facts, tool),
    });
  } else if (data.type === "select") {
    const evaluate = data.evaluate;
    permissions.set(id, {
      ...base,
      options: data.options,
      evaluate: (value, facts, tool) => evaluate(z.string().parse(value), facts, tool),
    });
  } else {
    permissions.set(id, base);
  }
  return { ok: true };
}

export function clearPluginPermissions(pluginName: string): void {
  for (const [id, entry] of permissions) {
    if (entry.ownerPlugin === pluginName) permissions.delete(id);
  }
}

export function resetConnectionPermissionsForTesting(): void {
  permissions.clear();
  warnedStoredValues.clear();
}

/** The Where permission every feature has, defaulting to the feature's `defaultWhere`. */
export function builtInWherePermission(feature: RegisteredFeature): RegisteredPermission {
  return {
    id: `${feature.id}/where`,
    builtIn: true,
    ownerPlugin: feature.ownerPlugin,
    label: "Where it can be used",
    featureIds: [feature.id],
    type: "conversation",
    defaultValue: feature.defaultWhere,
  };
}

/** A feature's permissions: its built-in Where first, then plugin permissions in registration order. */
export function permissionsForFeature(
  featureIdValue: string,
  deps: PermissionRegistryDeps = defaultDeps,
): RegisteredPermission[] {
  const feature = deps.getFeature(featureIdValue);
  if (!feature) return [];
  const declared = [...permissions.values()].filter((permission) =>
    permission.featureIds.includes(featureIdValue),
  );
  return [builtInWherePermission(feature), ...declared];
}

/** The schema a permission's stored value must satisfy. */
export function permissionValueZod(permission: RegisteredPermission): z.ZodType<PermissionValue> {
  switch (permission.type) {
    case "conversation":
      return whereValueZod;
    case "role":
      return assignableRoleZod;
    case "channels":
      return z.array(channelIdZod);
    case "boolean":
      return z.boolean();
    case "select": {
      const values = (permission.options ?? []).map((option) => option.value);
      return z
        .string()
        .refine((value) => values.includes(value), { message: "must be one of the options" });
    }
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
  for (const permission of permissionsForFeature(featureIdValue, deps)) {
    const value = effectiveValue(permission, storedValues[permission.id]);
    const verdict = evaluatePermission(permission, value, facts, feature.label);
    if (!verdict.allowed) {
      return {
        allowed: false,
        permissionId: permission.id,
        reason: verdict.reason ?? `${feature.label} is not available here (${permission.label}).`,
      };
    }
  }
  return { allowed: true };
}

const permissionVerdictZod = z.union([
  z.object({ allowed: z.literal(true) }),
  z.object({ allowed: z.literal(false), reason: z.string().optional() }),
]);

function deny(reason?: string): PermissionVerdict {
  return reason === undefined ? { allowed: false } : { allowed: false, reason };
}

function invalidValue(permission: RegisteredPermission, error: z.ZodError): PermissionVerdict {
  logger.warn(
    `[connections] Permission "${permission.id}" has an invalid value: ${zodErrorToResult(error, "value").error}`,
  );
  return deny();
}

function noneReason(featureLabel: string): string {
  return `${featureLabel} is not available in this kind of run.`;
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
      if (facts.conversation === "none") return deny(noneReason(featureLabel));
      if (parsed.data === "dm") {
        return facts.conversation === "dm"
          ? { allowed: true }
          : deny(`${featureLabel} only works in a DM with Clack.`);
      }
      if (parsed.data === "private") {
        return facts.conversation === "dm" || facts.conversation === "group"
          ? { allowed: true }
          : deny(`${featureLabel} only works in DMs and group DMs with Clack.`);
      }
      return { allowed: true };
    }
    case "role": {
      const parsed = assignableRoleZod.safeParse(value);
      if (!parsed.success) return invalidValue(permission, parsed.error);
      return meetsMinimumRole(facts.role, parsed.data)
        ? { allowed: true }
        : deny(`${featureLabel} is limited to ${parsed.data} and above.`);
    }
    case "channels": {
      const parsed = z.array(channelIdZod).safeParse(value);
      if (!parsed.success) return invalidValue(permission, parsed.error);
      if (facts.conversation === "dm" || facts.conversation === "group") return { allowed: true };
      if (facts.conversation === "none") return deny(noneReason(featureLabel));
      return facts.channelId !== null && parsed.data.includes(facts.channelId)
        ? { allowed: true }
        : deny(`${featureLabel} is not enabled in this channel.`);
    }
    case "boolean":
    case "select":
      return runPluginEvaluator(permission, value, facts);
  }
}

function runPluginEvaluator(
  permission: RegisteredPermission,
  value: unknown,
  facts: PermissionFacts,
): PermissionVerdict {
  if (!permission.evaluate) {
    logger.warn(`[connections] Permission "${permission.id}" evaluator failed: no evaluator`);
    return deny();
  }
  let result: unknown;
  try {
    result = permission.evaluate(value, facts);
  } catch (err) {
    logger.warn(
      `[connections] Permission "${permission.id}" evaluator failed: ${errorMessage(err)}`,
    );
    return deny();
  }
  if (result instanceof Promise) {
    result.catch(() => undefined);
    logger.warn(
      `[connections] Permission "${permission.id}" evaluator failed: returned a promise; it must be synchronous`,
    );
    return deny();
  }
  const parsed = permissionVerdictZod.safeParse(result);
  if (!parsed.success) {
    logger.warn(
      `[connections] Permission "${permission.id}" evaluator failed: returned ${zodErrorToResult(parsed.error, "verdict").error}`,
    );
    return deny();
  }
  return parsed.data;
}
