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
import { logger } from "../logger.js";
import { plainText } from "./blocks.js";
import type { StringKey } from "../i18n/strings/en.js";

export const CALLBACK_CONNECTION_PERMISSIONS = "connection_permissions_submit";
export const ACTION_CONNECTION_PERMISSIONS_TOGGLE = "connection_permissions_toggle";
export const USE_DEFAULT = "__default__";
export const CUSTOM = "__custom__";

const VALUE_ACTION = "value";

/** Slack's limit on a view's private_metadata length. */
const METADATA_MAX_LENGTH = 3000;

/** Slack's limit on a modal's block count. */
const MAX_MODAL_BLOCKS = 100;

export interface PermissionRow {
  permission: RegisteredPermission;
  stored: unknown;
}

export interface FeatureSection {
  id: string;
  label: string;
  rows: PermissionRow[];
  /** Set on a feature child's section; its "use default" option and summary name the parent feature. */
  parent?: { label: string };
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

function featureBlockId(featureId: string): string {
  return `permfeature:${featureId}`;
}

/** `text` with the characters Slack mrkdwn treats as control characters escaped. */
function escapeMrkdwn(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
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

function roleText(value: PermissionValue): string {
  const role = ASSIGNABLE_ROLES.find((entry) => entry === value);
  return role === undefined ? String(value) : t(ROLE_KEYS[role]);
}

const pendingEntryZod = z.union([
  z.object({ useDefault: z.literal(true) }),
  z.object({ value: z.json() }),
]);
export type PendingEntry = z.infer<typeof pendingEntryZod>;

/** A row's value as the modal shows it: the pending edit when there is one, else the stored value. */
function effectiveValue(
  row: PermissionRow,
  pending: Record<string, PendingEntry>,
): PermissionValue | null {
  const { permission } = row;
  const entry = pending[permission.id];
  if (entry !== undefined) {
    if ("useDefault" in entry) return null;
    return validStored(permission, entry.value) ?? validStored(permission, row.stored);
  }
  return validStored(permission, row.stored);
}

/** The "use default" option's text: the parent feature's value for a child row. */
function useDefaultText(value: string, parent: FeatureSection["parent"]): string {
  return parent === undefined
    ? t("connections.permissions.use_default", { value })
    : t("connections.permissions.same_as_parent", { feature: parent.label, value });
}

function whereBlocks(
  permission: Extract<RegisteredPermission, { type: "conversation" }>,
  value: PermissionValue | null,
  parent: FeatureSection["parent"],
): KnownBlock[] {
  const useDefault = option(
    USE_DEFAULT,
    useDefaultText(placesText(permission.defaultValue), parent),
  );
  const custom = option(CUSTOM, t("connections.permissions.where.custom"));
  const radio: RadioButtons = {
    type: "radio_buttons",
    action_id: VALUE_ACTION,
    options: [useDefault, custom],
    initial_option: value === null ? useDefault : custom,
  };
  const placeOptions = TICKABLE_PLACES.map((place) => option(place, t(PLACE_KEYS[place])));
  // Unset, the boxes show the default, so choosing Custom starts from it.
  const ticked = new Set(asPlaces(value ?? permission.defaultValue));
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
      type: "input",
      block_id: placesBlockId(permission.id),
      optional: true,
      label: plainText(t("connections.permissions.where.places_label")),
      hint: plainText(t("connections.permissions.where.dm_always")),
      element: checkboxes,
    },
  ];
}

function roleInput(
  permission: Extract<RegisteredPermission, { type: "role" }>,
  value: PermissionValue | null,
  parent: FeatureSection["parent"],
): InputBlock {
  const options = ASSIGNABLE_ROLES.map((entry) => option(entry, t(ROLE_KEYS[entry])));
  const defaultLabel =
    options.find((entry) => entry.value === permission.defaultValue)?.text.text ??
    permission.defaultValue;
  const useDefault = option(USE_DEFAULT, useDefaultText(defaultLabel, parent));
  const initial =
    value === null
      ? useDefault
      : (options.find((entry) => entry.value === String(value)) ?? useDefault);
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

function rowInputs(
  row: PermissionRow,
  value: PermissionValue | null,
  parent: FeatureSection["parent"],
): KnownBlock[] {
  const { permission } = row;
  switch (permission.type) {
    case "conversation":
      return whereBlocks(permission, value, parent);
    case "role":
      return [roleInput(permission, value, parent)];
  }
}

function summaryParts(
  permission: RegisteredPermission,
): [label: string, text: (value: PermissionValue) => string] {
  switch (permission.type) {
    case "conversation":
      return [t("connections.permissions.where_label"), placesText];
    case "role":
      return [t("connections.permissions.min_role_label"), roleText];
  }
}

function defaultSummary(value: string, parent: FeatureSection["parent"]): string {
  return parent === undefined
    ? t("connections.permissions.summary_default", { value })
    : t("connections.permissions.summary_same_as_parent", {
        feature: escapeMrkdwn(parent.label),
        value,
      });
}

function rowSummary(
  row: PermissionRow,
  value: PermissionValue | null,
  parent: FeatureSection["parent"],
): string {
  const { permission } = row;
  const [label, text] = summaryParts(permission);
  const shown =
    value === null ? defaultSummary(text(permission.defaultValue), parent) : text(value);
  return t("connections.permissions.summary_item", { label, value: shown });
}

function isCustomized(section: FeatureSection): boolean {
  return section.rows.some((row) => validStored(row.permission, row.stored) !== null);
}

const openedValueZod = z.json();
type OpenedValue = z.infer<typeof openedValueZod>;

const pendingZod = z
  .record(z.string(), z.unknown())
  .transform((entries) => {
    const kept: Record<string, PendingEntry> = {};
    for (const [id, entry] of Object.entries(entries)) {
      const parsed = pendingEntryZod.safeParse(entry);
      if (parsed.success) kept[id] = parsed.data;
    }
    return kept;
  })
  .optional()
  .catch({});

const permissionsMetadataZod = z.object({
  provider: z.string().min(1),
  opened: z.record(z.string(), openedValueZod),
  open: z.string().min(1).nullable().optional().catch(null),
  pending: pendingZod,
});

export interface PermissionsMetadata {
  provider: string;
  /** Permission id → the stored value the modal was opened with (absent when unset). */
  opened: { [permissionId: string]: OpenedValue };
  /** The feature whose inputs are shown; null when every feature is collapsed. */
  open: string | null;
  /** Permission id → the edit read from a feature's inputs when it was hidden. */
  pending: Record<string, PendingEntry>;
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
  if (!parsed.success) return null;
  const { provider, opened, open, pending } = parsed.data;
  return { provider, opened, open: open ?? null, pending: pending ?? {} };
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

function buildMetadata(
  providerKey: string,
  sections: FeatureSection[],
  state: { open: string | null; pending: Record<string, PendingEntry> },
): string {
  const opened = openedValues(sections);
  const full = JSON.stringify({
    provider: providerKey,
    opened,
    open: state.open,
    pending: state.pending,
  });
  if (full.length <= METADATA_MAX_LENGTH) return full;
  const openIds = new Set(
    sections.find((section) => section.id === state.open)?.rows.map((row) => row.permission.id) ??
      [],
  );
  const kept: Record<string, PendingEntry> = {};
  let dropped = 0;
  for (const [id, entry] of Object.entries(state.pending)) {
    if (openIds.has(id)) kept[id] = entry;
    else dropped += 1;
  }
  logger.warn(
    `[connections] Permissions modal metadata for "${providerKey}" is too long; dropped ${dropped} pending edit(s) of hidden features`,
  );
  return JSON.stringify({ provider: providerKey, opened, open: state.open, pending: kept });
}

function overflowBlock(feature: string, children: string[]): KnownBlock {
  return {
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: t("connections.permissions.children_overflow", {
          feature: escapeMrkdwn(feature),
          children: children.map(escapeMrkdwn).join(", "),
        }),
      },
    ],
  };
}

/** A section's blocks: its divider (a child follows its feature directly), header, then inputs or summary. */
function buildSectionBlocks(
  section: FeatureSection,
  afterAnother: boolean,
  state: { open: string | null; pending: Record<string, PendingEntry> },
): KnownBlock[] {
  const { parent } = section;
  const blocks: KnownBlock[] = [];
  if (afterAnother && parent === undefined) blocks.push({ type: "divider" });
  const open = section.id === state.open;
  const marker = isCustomized(section) ? `   _${t("connections.permissions.customized")}_` : "";
  const label = escapeMrkdwn(section.label);
  const title = parent === undefined ? `*${label}*` : `↳ *${label}*`;
  blocks.push({
    type: "section",
    block_id: featureBlockId(section.id),
    text: { type: "mrkdwn", text: `${title}${marker}` },
    accessory: {
      type: "button",
      action_id: ACTION_CONNECTION_PERMISSIONS_TOGGLE,
      value: section.id,
      text: plainText(t(open ? "connections.permissions.hide" : "connections.permissions.show")),
    },
  });
  if (open) {
    for (const row of section.rows) {
      blocks.push(...rowInputs(row, effectiveValue(row, state.pending), parent));
    }
  } else {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: section.rows
            .map((row) => rowSummary(row, effectiveValue(row, state.pending), parent))
            .join("  ·  "),
        },
      ],
    });
  }
  return blocks;
}

export function buildPermissionsModal(
  providerKey: string,
  providerLabel: string,
  sections: FeatureSection[],
  state: { open: string | null; pending: Record<string, PendingEntry> },
): ModalView {
  const blocks: KnownBlock[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: t("connections.permissions.intro", { provider: escapeMrkdwn(providerLabel) }),
      },
    },
  ];
  // A child's skipped siblings, collected until its feature's rendered children end.
  let overflow: { feature: string; children: string[] } | null = null;
  const flushOverflow = (): void => {
    if (overflow === null) return;
    blocks.push(overflowBlock(overflow.feature, overflow.children));
    overflow = null;
  };
  sections.forEach((section, index) => {
    const { parent } = section;
    if (parent === undefined) flushOverflow();
    const sectionBlocks = buildSectionBlocks(section, index > 0, state);
    if (parent !== undefined) {
      // Keep one block free for the overflow line.
      if (overflow !== null || blocks.length + sectionBlocks.length > MAX_MODAL_BLOCKS - 1) {
        overflow ??= { feature: parent.label, children: [] };
        overflow.children.push(section.label);
        return;
      }
    }
    blocks.push(...sectionBlocks);
  });
  flushOverflow();
  return {
    type: "modal",
    callback_id: CALLBACK_CONNECTION_PERMISSIONS,
    private_metadata: buildMetadata(providerKey, sections, state),
    title: plainText(t("connections.permissions.title")),
    submit: plainText(t("connections.permissions.submit")),
    close: plainText(t("connections.permissions.close")),
    blocks,
  };
}

type ViewValues = ViewOutput["state"]["values"];

type Submitted = { useDefault: true } | { useDefault: false; raw: string | string[] };

/** The row's submitted input; null when its input block isn't in the view (feature hidden). */
function readSubmitted(values: ViewValues, row: PermissionRow): Submitted | null {
  const { id, type } = row.permission;
  const blockId = permissionBlockId(id);
  if (!Object.hasOwn(values, blockId)) return null;
  const selected = values[blockId]?.[VALUE_ACTION]?.selected_option?.value;
  if (selected === undefined || selected === USE_DEFAULT) return { useDefault: true };
  switch (type) {
    case "conversation": {
      // The boxes are read only with Custom chosen; no box ticked means DMs only.
      const ticked = (values[placesBlockId(id)]?.[VALUE_ACTION]?.selected_options ?? []).map(
        (entry) => entry.value,
      );
      return { useDefault: false, raw: ["dm", ...ticked] };
    }
    case "role":
      return { useDefault: false, raw: selected };
  }
}

/** The entries read from the inputs present in `values`, keyed by permission id. */
export function readFeatureInputs(
  values: ViewValues,
  rows: PermissionRow[],
): Record<string, PendingEntry> {
  const entries: Record<string, PendingEntry> = {};
  for (const row of rows) {
    const submitted = readSubmitted(values, row);
    if (submitted === null) continue;
    entries[row.permission.id] = submitted.useDefault
      ? { useDefault: true }
      : { value: submitted.raw };
  }
  return entries;
}

/** Pending edits with the shown inputs on top; a permission in neither is absent (unchanged). */
export function mergeSubmitted(
  pending: Record<string, PendingEntry>,
  values: ViewValues,
  rows: PermissionRow[],
): Record<string, PendingEntry> {
  return { ...pending, ...readFeatureInputs(values, rows) };
}

function sameValue(a: PermissionValue, b: PermissionValue | null): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((entry, index) => entry === b[index]);
  }
  return a === b;
}

function rowErrorBlockId(permission: RegisteredPermission): string {
  switch (permission.type) {
    case "conversation":
      return placesBlockId(permission.id);
    case "role":
      return permissionBlockId(permission.id);
  }
}

export function parsePermissionsSubmission(
  submitted: Record<string, PendingEntry>,
  sections: FeatureSection[],
  view: { open: string | null; firstInputBlockId: string | undefined },
): { ok: true; changes: PermissionChange[] } | { ok: false; errors: Record<string, string> } {
  const changes: PermissionChange[] = [];
  const errors: Record<string, string> = {};
  for (const section of sections) {
    for (const row of section.rows) {
      const { id } = row.permission;
      const entry = submitted[id];
      if (entry === undefined) continue;
      if ("useDefault" in entry) {
        if (row.stored !== undefined) changes.push({ id, value: undefined });
        continue;
      }
      const parsed = permissionValueZod(row.permission).safeParse(entry.value);
      if (!parsed.success) {
        if (section.id === view.open) {
          errors[rowErrorBlockId(row.permission)] = t("connections.permissions.invalid_value");
        } else {
          const key = view.firstInputBlockId ?? permissionBlockId(id);
          errors[key] ??= t("connections.permissions.invalid_hidden_value", {
            feature: section.label,
          });
        }
        continue;
      }
      if (!sameValue(parsed.data, validStored(row.permission, row.stored))) {
        changes.push({ id, value: parsed.data });
      }
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, changes };
}
