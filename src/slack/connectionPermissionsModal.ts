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
  PlainTextOption,
  RadioButtons,
  StaticSelect,
} from "@slack/types";
import { ASSIGNABLE_ROLES, WHERE_VALUES, type WherePlace } from "../connections/gate.js";
import {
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
export const CUSTOM = "__custom__";

const VALUE_ACTION = "value";

export interface PermissionRow {
  permission: RegisteredPermission;
  stored: unknown;
}

export interface FeatureSection {
  label: string;
  rows: PermissionRow[];
}

const PLACE_KEYS = {
  dm: "connections.permissions.place.dm",
  group: "connections.permissions.place.group",
  channel: "connections.permissions.place.channel",
  scheduled: "connections.permissions.place.scheduled",
} as const satisfies Record<WherePlace, StringKey>;

/** The places an admin can tick; `dm` is always allowed, so it has no box. */
const TICKABLE_PLACES = WHERE_VALUES.filter((place) => place !== "dm");

const ROLE_KEYS = {
  member: "connections.permissions.role.member",
  dev: "connections.permissions.role.dev",
  admin: "connections.permissions.role.admin",
  owner: "connections.permissions.role.owner",
} as const satisfies Record<(typeof ASSIGNABLE_ROLES)[number], StringKey>;

export function permissionBlockId(permissionId: string): string {
  return `perm:${permissionId}`;
}

/** The block holding a Where permission's place checkboxes. */
export function placesBlockId(permissionId: string): string {
  return `permplaces:${permissionId}`;
}

function option(value: string, text: string): PlainTextOption {
  return { value, text: plainText(text) };
}

function validStored(permission: RegisteredPermission, stored: unknown): PermissionValue | null {
  if (stored === undefined) return null;
  const parsed = permissionValueZod(permission).safeParse(stored);
  return parsed.success ? parsed.data : null;
}

function asPlaces(value: PermissionValue): string[] {
  return Array.isArray(value) ? value : [value];
}

function placesText(value: PermissionValue): string {
  const places = new Set(asPlaces(value));
  return WHERE_VALUES.filter((place) => places.has(place))
    .map((place) => t(PLACE_KEYS[place]))
    .join(", ");
}

function whereBlocks(row: PermissionRow): KnownBlock[] {
  const { permission } = row;
  const stored = validStored(permission, row.stored);
  const useDefault = option(
    USE_DEFAULT,
    t("connections.permissions.use_default", { value: placesText(permission.defaultValue) }),
  );
  const custom = option(CUSTOM, t("connections.permissions.where.custom"));
  const radio: RadioButtons = {
    type: "radio_buttons",
    action_id: VALUE_ACTION,
    options: [useDefault, custom],
    initial_option: stored === null ? useDefault : custom,
  };
  const placeOptions = TICKABLE_PLACES.map((place) => option(place, t(PLACE_KEYS[place])));
  // Unset, the boxes show the default, so choosing Custom starts from it.
  const ticked = new Set(asPlaces(stored ?? permission.defaultValue));
  const initial = placeOptions.filter((entry) => entry.value && ticked.has(entry.value));
  const checkboxes: Checkboxes = {
    type: "checkboxes",
    action_id: VALUE_ACTION,
    options: placeOptions,
    ...(initial.length > 0 ? { initial_options: initial } : {}),
  };
  return [
    {
      type: "input",
      block_id: permissionBlockId(permission.id),
      label: plainText(t("connections.permissions.where_label")),
      element: radio,
    },
    {
      type: "context",
      elements: [plainText(t("connections.permissions.where.dm_always"))],
    },
    {
      type: "input",
      block_id: placesBlockId(permission.id),
      optional: true,
      label: plainText(t("connections.permissions.where.places_label")),
      element: checkboxes,
    },
  ];
}

function roleInput(
  row: PermissionRow,
  permission: Extract<RegisteredPermission, { type: "role" }>,
): InputBlock {
  const options = ASSIGNABLE_ROLES.map((value) => option(value, t(ROLE_KEYS[value])));
  const defaultLabel =
    options.find((entry) => entry.value === permission.defaultValue)?.text.text ??
    permission.defaultValue;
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
  return {
    type: "input",
    block_id: permissionBlockId(permission.id),
    label: plainText(t("connections.permissions.min_role_label")),
    element,
  };
}

const openedValueZod = z.json();
type OpenedValue = z.infer<typeof openedValueZod>;

const permissionsMetadataZod = z.object({
  provider: z.string().min(1),
  opened: z.record(z.string(), openedValueZod),
});

export interface PermissionsMetadata {
  provider: string;
  /** Permission id → the stored value the modal was opened with (absent when unset). */
  opened: { [permissionId: string]: OpenedValue };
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

function openedValues(sections: FeatureSection[]): PermissionsMetadata["opened"] {
  const opened: PermissionsMetadata["opened"] = {};
  for (const section of sections) {
    for (const row of section.rows) {
      const parsed = openedValueZod.safeParse(row.stored);
      if (row.stored !== undefined && parsed.success) opened[row.permission.id] = parsed.data;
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
      switch (row.permission.type) {
        case "conversation":
          blocks.push(...whereBlocks(row));
          break;
        case "role":
          blocks.push(roleInput(row, row.permission));
          break;
      }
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

type Submitted =
  | { useDefault: true }
  | { useDefault: false; raw: string | string[]; errorBlockId: string };

function readSubmitted(values: ViewValues, row: PermissionRow): Submitted {
  const { id, type } = row.permission;
  const selected = values[permissionBlockId(id)]?.[VALUE_ACTION]?.selected_option?.value;
  if (selected === undefined || selected === USE_DEFAULT) return { useDefault: true };
  switch (type) {
    case "conversation": {
      // The boxes are read only with Custom chosen; no box ticked means DMs only.
      const ticked = (values[placesBlockId(id)]?.[VALUE_ACTION]?.selected_options ?? []).map(
        (entry) => entry.value,
      );
      return { useDefault: false, raw: ["dm", ...ticked], errorBlockId: placesBlockId(id) };
    }
    case "role":
      return { useDefault: false, raw: selected, errorBlockId: permissionBlockId(id) };
  }
}

function sameValue(a: PermissionValue, b: PermissionValue | null): boolean {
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
      errors[submitted.errorBlockId] = t("connections.permissions.invalid_value");
      continue;
    }
    if (!sameValue(parsed.data, validStored(row.permission, row.stored))) {
      changes.push({ id, value: parsed.data });
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, changes };
}
