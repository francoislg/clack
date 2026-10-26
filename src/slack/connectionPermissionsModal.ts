/**
 * The admin modal that sets a provider's connection feature permissions: Block Kit build and
 * submission parsing. No Slack calls.
 */
import type { ViewOutput } from "@slack/bolt";
import { z } from "zod";
import type {
  Checkboxes,
  InputBlock,
  KnownBlock,
  ModalView,
  MultiConversationsSelect,
  PlainTextElement,
  PlainTextOption,
  StaticSelect,
} from "@slack/types";
import { WHERE_VALUES } from "../connections/gate.js";
import {
  ASSIGNABLE_ROLES,
  permissionValueZod,
  type PermissionValue,
  type RegisteredPermission,
} from "../connections/permissions.js";
import type { PermissionChange } from "../connections/permissionStore.js";
import { t } from "../i18n/t.js";
import { plainText } from "./blocks.js";
import type { StringKey } from "../i18n/strings/en.js";

export const CALLBACK_CONNECTION_PERMISSIONS = "connection_permissions_submit";
export const USE_DEFAULT = "__default__";

const VALUE_ACTION = "value";

export interface PermissionRow {
  permission: RegisteredPermission;
  stored: unknown;
  featureLabels: string[];
}

export interface FeatureSection {
  label: string;
  rows: PermissionRow[];
}

const WHERE_KEYS = {
  dm: "connections.permissions.where.dm",
  private: "connections.permissions.where.private",
  anywhere: "connections.permissions.where.anywhere",
} as const satisfies Record<(typeof WHERE_VALUES)[number], StringKey>;

const ROLE_KEYS = {
  member: "connections.permissions.role.member",
  dev: "connections.permissions.role.dev",
  admin: "connections.permissions.role.admin",
  owner: "connections.permissions.role.owner",
} as const satisfies Record<(typeof ASSIGNABLE_ROLES)[number], StringKey>;

export function permissionBlockId(permissionId: string): string {
  return `perm:${permissionId}`;
}

function defaultBlockId(permissionId: string): string {
  return `permdefault:${permissionId}`;
}

function option(value: string, text: string): PlainTextOption {
  return { value, text: plainText(text) };
}

/** The value options of a single-choice permission, without the Use default option. */
function valueOptions(permission: RegisteredPermission): PlainTextOption[] {
  switch (permission.type) {
    case "conversation":
      return WHERE_VALUES.map((value) => option(value, t(WHERE_KEYS[value])));
    case "role":
      return ASSIGNABLE_ROLES.map((value) => option(value, t(ROLE_KEYS[value])));
    case "select":
      return (permission.options ?? []).map((entry) => option(entry.value, entry.label));
    case "boolean":
      return [
        option("true", t("connections.permissions.boolean.on")),
        option("false", t("connections.permissions.boolean.off")),
      ];
    case "channels":
      return [];
  }
}

function validStored(permission: RegisteredPermission, stored: unknown): PermissionValue | null {
  if (stored === undefined) return null;
  const parsed = permissionValueZod(permission).safeParse(stored);
  return parsed.success ? parsed.data : null;
}

function rowHint(row: PermissionRow, extra?: string): PlainTextElement | undefined {
  const parts: string[] = [];
  if (row.permission.description) parts.push(row.permission.description);
  if (extra) parts.push(extra);
  if (row.featureLabels.length > 1) {
    parts.push(t("connections.permissions.applies_to", { features: row.featureLabels.join(", ") }));
  }
  return parts.length > 0 ? plainText(parts.join(" ")) : undefined;
}

function rowLabel(permission: RegisteredPermission): string {
  return permission.builtIn ? t("connections.permissions.where_label") : permission.label;
}

function selectInput(row: PermissionRow): InputBlock {
  const { permission } = row;
  const options = valueOptions(permission);
  const defaultLabel =
    options.find((entry) => entry.value === String(permission.defaultValue))?.text.text ??
    String(permission.defaultValue);
  const useDefault = option(
    USE_DEFAULT,
    t("connections.permissions.use_default", { value: defaultLabel }),
  );
  const stored = validStored(permission, row.stored);
  const initial =
    stored === null
      ? useDefault
      : (options.find((entry) => entry.value === String(stored)) ?? useDefault);
  const element: StaticSelect = {
    type: "static_select",
    action_id: VALUE_ACTION,
    options: [useDefault, ...options],
    initial_option: initial,
  };
  const hint = rowHint(row);
  return {
    type: "input",
    block_id: permissionBlockId(permission.id),
    label: plainText(rowLabel(permission)),
    element,
    ...(hint ? { hint } : {}),
  };
}

function channelsInputs(row: PermissionRow): InputBlock[] {
  const { permission } = row;
  const stored = validStored(permission, row.stored);
  const defaultList = Array.isArray(permission.defaultValue) ? permission.defaultValue : [];
  const initial = Array.isArray(stored) ? stored : defaultList;
  const element: MultiConversationsSelect = {
    type: "multi_conversations_select",
    action_id: VALUE_ACTION,
    filter: { include: ["public", "private"], exclude_bot_users: true },
    ...(initial.length > 0 ? { initial_conversations: initial } : {}),
  };
  const useDefault = option(USE_DEFAULT, t("connections.permissions.channels_use_default"));
  const checkbox: Checkboxes = {
    type: "checkboxes",
    action_id: VALUE_ACTION,
    options: [useDefault],
    ...(stored === null ? { initial_options: [useDefault] } : {}),
  };
  const hint = rowHint(row, t("connections.permissions.channels_hint"));
  return [
    {
      type: "input",
      block_id: permissionBlockId(permission.id),
      optional: true,
      label: plainText(rowLabel(permission)),
      element,
      ...(hint ? { hint } : {}),
    },
    {
      type: "input",
      block_id: defaultBlockId(permission.id),
      optional: true,
      label: plainText(t("connections.permissions.channels_use_default")),
      element: checkbox,
    },
  ];
}

const permissionsMetadataZod = z.object({
  provider: z.string().min(1),
  opened: z.record(z.string(), z.unknown()),
});

export interface PermissionsMetadata {
  provider: string;
  /** Permission id → the stored value the modal was opened with (absent when unset). */
  opened: Record<string, unknown>;
}

/** Parses the modal's private_metadata; anything malformed is null. */
export function readPermissionsMetadata(raw: string): PermissionsMetadata | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = permissionsMetadataZod.safeParse(json);
  return parsed.success ? parsed.data : null;
}

function openedValues(sections: FeatureSection[]): Record<string, unknown> {
  const opened: Record<string, unknown> = {};
  for (const section of sections) {
    for (const row of section.rows) {
      if (row.stored !== undefined) opened[row.permission.id] = row.stored;
    }
  }
  return opened;
}

export function buildPermissionsModal(
  providerKey: string,
  providerLabel: string,
  sections: FeatureSection[],
): ModalView {
  const blocks: KnownBlock[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: t("connections.permissions.intro", { provider: providerLabel }),
      },
    },
  ];
  for (const section of sections) {
    blocks.push({ type: "section", text: { type: "mrkdwn", text: `*${section.label}*` } });
    for (const row of section.rows) {
      if (row.permission.type === "channels") blocks.push(...channelsInputs(row));
      else blocks.push(selectInput(row));
    }
  }
  return {
    type: "modal",
    callback_id: CALLBACK_CONNECTION_PERMISSIONS,
    private_metadata: JSON.stringify({ provider: providerKey, opened: openedValues(sections) }),
    title: plainText(t("connections.permissions.title")),
    submit: plainText(t("connections.permissions.submit")),
    close: plainText(t("connections.permissions.close")),
    blocks,
  };
}

type ViewValues = ViewOutput["state"]["values"];

type Submitted = { useDefault: true } | { useDefault: false; raw: unknown };

function readSubmitted(values: ViewValues, row: PermissionRow): Submitted {
  const { permission } = row;
  const state = values[permissionBlockId(permission.id)]?.[VALUE_ACTION];
  if (permission.type === "channels") {
    const checked = (values[defaultBlockId(permission.id)]?.[VALUE_ACTION]?.selected_options ?? [])
      .map((entry) => entry.value)
      .includes(USE_DEFAULT);
    if (checked) return { useDefault: true };
    return { useDefault: false, raw: state?.selected_conversations ?? [] };
  }
  const selected = state?.selected_option?.value;
  if (selected === undefined || selected === USE_DEFAULT) return { useDefault: true };
  if (permission.type === "boolean") {
    if (selected === "true") return { useDefault: false, raw: true };
    if (selected === "false") return { useDefault: false, raw: false };
  }
  return { useDefault: false, raw: selected };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((entry, index) => entry === b[index]);
  }
  return a === b;
}

export function parsePermissionsSubmission(
  values: ViewValues,
  rows: PermissionRow[],
): { ok: true; changes: PermissionChange[] } | { ok: false; errors: Record<string, string> } {
  const changes: PermissionChange[] = [];
  const errors: Record<string, string> = {};
  for (const row of rows) {
    const { id } = row.permission;
    const submitted = readSubmitted(values, row);
    if (submitted.useDefault) {
      if (row.stored !== undefined) changes.push({ id, value: undefined });
      continue;
    }
    const parsed = permissionValueZod(row.permission).safeParse(submitted.raw);
    if (!parsed.success) {
      errors[permissionBlockId(id)] = t("connections.permissions.invalid_value");
      continue;
    }
    if (!sameValue(parsed.data, row.stored)) changes.push({ id, value: parsed.data });
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, changes };
}
