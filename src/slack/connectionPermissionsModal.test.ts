import { describe, expect, it, vi } from "vitest";
import type { ViewOutput, ViewStateValue } from "@slack/bolt";
import type {
  AnyBlock,
  ContextBlock,
  InputBlock,
  Option,
  PlainTextOption,
  SectionBlock,
} from "@slack/types";
import type { RegisteredPermission } from "../connections/permissions.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import {
  ACTION_CONNECTION_PERMISSIONS_TOGGLE,
  CALLBACK_CONNECTION_PERMISSIONS,
  CUSTOM,
  USE_DEFAULT,
  buildPermissionsModal,
  mergeSubmitted,
  parsePermissionsSubmission,
  readFeatureInputs,
  readPermissionsMetadata,
  type FeatureSection,
  type PendingEntry,
  type PermissionRow,
} from "./connectionPermissionsModal.js";

type Values = ViewOutput["state"]["values"];

const WHERE_ID = "google:calendar-edit/where";
const ROLE_ID = "google:calendar-edit/minRole";

type WherePermission = Extract<RegisteredPermission, { type: "conversation" }>;

function where(overrides: Partial<WherePermission> = {}): WherePermission {
  return {
    id: WHERE_ID,
    label: "Where it can be used",
    type: "conversation",
    defaultValue: ["dm", "group", "channel"],
    ...overrides,
  };
}

function role(id = ROLE_ID): RegisteredPermission {
  return {
    id,
    label: "Minimum role",
    type: "role",
    defaultValue: "member",
  };
}

function row(permission: RegisteredPermission, stored?: unknown) {
  return { permission, stored } satisfies PermissionRow;
}

const FEATURE_ID = "google:calendar-edit";
const OTHER_ID = "google:mail-send";
const OTHER_ROLE_ID = "google:mail-send/minRole";

function section(rows: PermissionRow[], id = FEATURE_ID, label = "Calendar"): FeatureSection {
  return { id, label, rows };
}

function modalBlocks(rows: PermissionRow[]): AnyBlock[] {
  return buildPermissionsModal("google", "Google", [section(rows)], {
    open: FEATURE_ID,
    pending: {},
  }).blocks;
}

function submit(
  values: Values,
  sections: FeatureSection[],
  open: string | null = FEATURE_ID,
  pending: Record<string, PendingEntry> = {},
) {
  const rows = sections.flatMap((entry) => entry.rows);
  return parsePermissionsSubmission(mergeSubmitted(pending, values, rows), sections, {
    open,
    firstInputBlockId: undefined,
  });
}

function inputs(rows: PermissionRow[]): InputBlock[] {
  return modalBlocks(rows).filter(isInput);
}

function isInput(block: AnyBlock): block is InputBlock {
  return block.type === "input";
}

function asInput(block: AnyBlock | undefined): InputBlock {
  if (!block || !isInput(block)) throw new Error("expected an input block");
  return block;
}

function option(value: string, text: string): PlainTextOption {
  return { value, text: { type: "plain_text", text } };
}

function stateOption(value: string) {
  return { value, text: { type: "plain_text" as const, text: value } };
}

function radioOption(block: InputBlock | undefined): Option | undefined {
  return block?.element.type === "radio_buttons" ? block.element.initial_option : undefined;
}

function tickedPlaces(block: InputBlock | undefined): string[] | undefined {
  if (block?.element.type !== "checkboxes") return undefined;
  return (block.element.initial_options ?? []).map((entry) => entry.value ?? "");
}

function selectOption(block: InputBlock | undefined): PlainTextOption | undefined {
  return block?.element.type === "static_select" ? block.element.initial_option : undefined;
}

function selectState(value: string): ViewStateValue {
  return { type: "static_select", selected_option: stateOption(value) };
}

function whereValues(choice: string, ticked: string[] = []): Values {
  return {
    [`perm:${WHERE_ID}`]: {
      value: { type: "radio_buttons", selected_option: stateOption(choice) },
    },
    [`permplaces:${WHERE_ID}`]: {
      value: { type: "checkboxes", selected_options: ticked.map(stateOption) },
    },
  };
}

function roleValues(value: string): Values {
  return { [`perm:${ROLE_ID}`]: { value: selectState(value) } };
}

describe("buildPermissionsModal", () => {
  it("builds the modal frame with the provider key and opened values as metadata", () => {
    const pending: Record<string, PendingEntry> = { [WHERE_ID]: { value: ["dm"] } };
    const view = buildPermissionsModal(
      "google",
      "Google",
      [section([row(where()), row(role(), "dev")])],
      { open: FEATURE_ID, pending },
    );

    expect(view.callback_id).toBe(CALLBACK_CONNECTION_PERMISSIONS);
    expect(readPermissionsMetadata(view.private_metadata ?? "")).toEqual({
      provider: "google",
      opened: { [ROLE_ID]: "dev" },
      open: FEATURE_ID,
      pending,
    });
    expect(view.title.text).toBe(t("connections.permissions.title"));
    expect(view.blocks[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: t("connections.permissions.intro", { provider: "Google" }) },
    });
    expect(view.blocks[1]).toEqual({
      type: "section",
      block_id: `permfeature:${FEATURE_ID}`,
      text: {
        type: "mrkdwn",
        text: `*Calendar*   _${t("connections.permissions.customized")}_`,
      },
      accessory: {
        type: "button",
        action_id: ACTION_CONNECTION_PERMISSIONS_TOGGLE,
        value: FEATURE_ID,
        text: { type: "plain_text", text: t("connections.permissions.hide") },
      },
    });
  });

  it("renders Where as a radio and checkboxes for the other places, with the DMs hint", () => {
    const blocks = modalBlocks([row(where())]);
    const radio = asInput(blocks[2]);
    const places = asInput(blocks[3]);

    expect(radio).toMatchObject({
      type: "input",
      block_id: `perm:${WHERE_ID}`,
      label: { text: t("connections.permissions.where_label") },
    });
    expect(radio.element.type === "radio_buttons" && radio.element.options).toEqual([
      option(
        USE_DEFAULT,
        t("connections.permissions.use_default", {
          value: [
            t("connections.permissions.place.dm"),
            t("connections.permissions.place.group"),
            t("connections.permissions.place.channel"),
          ].join(", "),
        }),
      ),
      option(CUSTOM, t("connections.permissions.where.custom")),
    ]);
    expect(blocks.some((block) => block.type === "context")).toBe(false);
    expect(places).toMatchObject({
      type: "input",
      block_id: `permplaces:${WHERE_ID}`,
      optional: true,
      hint: { type: "plain_text", text: t("connections.permissions.where.dm_always") },
    });
    expect(places.element.type === "checkboxes" && places.element.options).toEqual([
      option("group", t("connections.permissions.place.group")),
      option("channel", t("connections.permissions.place.channel")),
      option("scheduled", t("connections.permissions.place.scheduled")),
    ]);
  });

  it("presets Use default and ticks the default places without a stored value", () => {
    const [radio, places] = inputs([row(where())]);

    expect(radioOption(radio)?.value).toBe(USE_DEFAULT);
    expect(tickedPlaces(places)).toEqual(["group", "channel"]);
  });

  it("presets Custom and ticks the stored places", () => {
    const [radio, places] = inputs([row(where(), ["dm", "scheduled"])]);

    expect(radioOption(radio)?.value).toBe(CUSTOM);
    expect(tickedPlaces(places)).toEqual(["scheduled"]);
  });

  it("ticks nothing for a stored DMs-only value", () => {
    const [radio, places] = inputs([row(where(), ["dm"])]);

    expect(radioOption(radio)?.value).toBe(CUSTOM);
    expect(places?.element.type === "checkboxes" && places.element.initial_options).toBeUndefined();
  });

  it("presets Use default when the stored Where value is an old string", () => {
    const [radio, places] = inputs([row(where({ defaultValue: ["dm"] }), "private")]);

    expect(radioOption(radio)?.value).toBe(USE_DEFAULT);
    expect(tickedPlaces(places)).toEqual([]);
  });

  it("renders Minimum role as a select whose first option is Use default", () => {
    const [block] = inputs([row(role())]);

    expect(block?.block_id).toBe(`perm:${ROLE_ID}`);
    expect(block?.label.text).toBe(t("connections.permissions.min_role_label"));
    const useDefault = option(
      USE_DEFAULT,
      t("connections.permissions.use_default", { value: t("connections.permissions.role.member") }),
    );
    expect(block?.element.type === "static_select" && block.element.options?.[0]).toEqual(
      useDefault,
    );
    expect(selectOption(block)).toEqual(useDefault);
  });

  it("presets the stored Minimum role, and Use default for an invalid one", () => {
    expect(selectOption(inputs([row(role(), "dev")])[0])?.value).toBe("dev");
    expect(selectOption(inputs([row(role(), "system")])[0])?.value).toBe(USE_DEFAULT);
  });
});

describe("readPermissionsMetadata", () => {
  it("reads malformed metadata as null", () => {
    expect(readPermissionsMetadata("google")).toBeNull();
    expect(readPermissionsMetadata("{ not json")).toBeNull();
    expect(readPermissionsMetadata(JSON.stringify({ provider: "", opened: {} }))).toBeNull();
    expect(readPermissionsMetadata(JSON.stringify({ provider: "google" }))).toBeNull();
  });

  it("reads metadata without open or pending as nothing open and nothing pending", () => {
    expect(readPermissionsMetadata(JSON.stringify({ provider: "google", opened: {} }))).toEqual({
      provider: "google",
      opened: {},
      open: null,
      pending: {},
    });
  });

  it("keeps the valid pending entries and drops the malformed ones", () => {
    const raw = JSON.stringify({
      provider: "google",
      opened: {},
      open: FEATURE_ID,
      pending: { [WHERE_ID]: { value: ["dm"] }, [ROLE_ID]: { useDefault: false } },
    });

    expect(readPermissionsMetadata(raw)?.pending).toEqual({ [WHERE_ID]: { value: ["dm"] } });
  });

  it("reads a non-object pending as empty and a bad open as null", () => {
    const raw = JSON.stringify({ provider: "google", opened: {}, open: 3, pending: "x" });

    expect(readPermissionsMetadata(raw)).toMatchObject({ open: null, pending: {} });
  });
});

describe("readFeatureInputs and mergeSubmitted", () => {
  const rows = [row(where()), row(role())];

  it("reads only the rows whose input block is in the view", () => {
    expect(readFeatureInputs(roleValues("admin"), rows)).toEqual({ [ROLE_ID]: { value: "admin" } });
    expect(readFeatureInputs(whereValues(USE_DEFAULT), rows)).toEqual({
      [WHERE_ID]: { useDefault: true },
    });
  });

  it("lets the shown inputs win over pending and keeps pending for absent inputs", () => {
    const pending: Record<string, PendingEntry> = {
      [ROLE_ID]: { value: "dev" },
      [WHERE_ID]: { value: ["dm"] },
    };

    expect(mergeSubmitted(pending, roleValues("admin"), rows)).toEqual({
      [ROLE_ID]: { value: "admin" },
      [WHERE_ID]: { value: ["dm"] },
    });
  });

  it("leaves out a permission in neither the inputs nor pending", () => {
    expect(mergeSubmitted({}, roleValues("admin"), rows)).not.toHaveProperty(WHERE_ID);
  });
});

describe("parsePermissionsSubmission", () => {
  it("stores the ticked places with DMs on Custom", () => {
    expect(
      submit(whereValues(CUSTOM, ["scheduled", "channel"]), [section([row(where())])]),
    ).toEqual({ ok: true, changes: [{ id: WHERE_ID, value: ["dm", "channel", "scheduled"] }] });
  });

  it("stores DMs only on Custom with no box ticked", () => {
    expect(submit(whereValues(CUSTOM), [section([row(where())])])).toEqual({
      ok: true,
      changes: [{ id: WHERE_ID, value: ["dm"] }],
    });
  });

  it("ignores the boxes on Use default and removes the stored value", () => {
    expect(
      submit(whereValues(USE_DEFAULT, ["scheduled"]), [section([row(where(), ["dm"])])]),
    ).toEqual({ ok: true, changes: [{ id: WHERE_ID, value: undefined }] });
  });

  it("changes nothing on Use default without a stored value", () => {
    expect(submit(whereValues(USE_DEFAULT), [section([row(where())])])).toEqual({
      ok: true,
      changes: [],
    });
  });

  it("changes nothing for unchanged places, in any stored order", () => {
    expect(
      submit(whereValues(CUSTOM, ["channel"]), [section([row(where(), ["channel", "dm"])])]),
    ).toEqual({ ok: true, changes: [] });
  });

  it("replaces an old string Where value", () => {
    expect(submit(whereValues(CUSTOM, ["group"]), [section([row(where(), "private")])])).toEqual({
      ok: true,
      changes: [{ id: WHERE_ID, value: ["dm", "group"] }],
    });
  });

  it("refuses an unknown place on the checkboxes", () => {
    expect(submit(whereValues(CUSTOM, ["everywhere"]), [section([row(where())])])).toEqual({
      ok: false,
      errors: { [`permplaces:${WHERE_ID}`]: t("connections.permissions.invalid_value") },
    });
  });

  it("stores a chosen Minimum role", () => {
    expect(submit(roleValues("admin"), [section([row(role())])])).toEqual({
      ok: true,
      changes: [{ id: ROLE_ID, value: "admin" }],
    });
  });

  it("removes a stored Minimum role on Use default", () => {
    expect(submit(roleValues(USE_DEFAULT), [section([row(role(), "dev")])])).toEqual({
      ok: true,
      changes: [{ id: ROLE_ID, value: undefined }],
    });
  });

  it("refuses an invalid Minimum role and stores nothing from the submission", () => {
    const values = { ...whereValues(CUSTOM, ["group"]), ...roleValues("system") };

    expect(submit(values, [section([row(where()), row(role())])])).toEqual({
      ok: false,
      errors: { [`perm:${ROLE_ID}`]: t("connections.permissions.invalid_value") },
    });
  });

  it("saves a pending value of a hidden feature", () => {
    const sections = [section([row(where())]), section([row(role(OTHER_ROLE_ID))], OTHER_ID)];

    expect(
      submit(whereValues(USE_DEFAULT), sections, FEATURE_ID, {
        [OTHER_ROLE_ID]: { value: "admin" },
      }),
    ).toEqual({ ok: true, changes: [{ id: OTHER_ROLE_ID, value: "admin" }] });
  });

  it("changes nothing for a feature with no entry, even with a stored value", () => {
    const sections = [
      section([row(where())]),
      section([row(role(OTHER_ROLE_ID), "dev")], OTHER_ID, "Mail"),
    ];

    expect(submit(whereValues(USE_DEFAULT), sections)).toEqual({ ok: true, changes: [] });
  });

  it("reports an invalid pending value of a hidden feature on the first input", () => {
    const sections = [
      section([row(where())]),
      section([row(role(OTHER_ROLE_ID))], OTHER_ID, "Mail"),
    ];
    const submitted = mergeSubmitted(
      { [OTHER_ROLE_ID]: { value: "system" } },
      whereValues(USE_DEFAULT),
      sections.flatMap((entry) => entry.rows),
    );

    expect(
      parsePermissionsSubmission(submitted, sections, {
        open: FEATURE_ID,
        firstInputBlockId: `perm:${WHERE_ID}`,
      }),
    ).toEqual({
      ok: false,
      errors: {
        [`perm:${WHERE_ID}`]: t("connections.permissions.invalid_hidden_value", {
          feature: "Mail",
        }),
      },
    });
  });

  it("reports an invalid shown value on its own block", () => {
    const sections = [section([row(where())])];
    const submitted = mergeSubmitted({}, whereValues(CUSTOM, ["everywhere"]), sections[0]!.rows);

    expect(
      parsePermissionsSubmission(submitted, sections, {
        open: FEATURE_ID,
        firstInputBlockId: `perm:${WHERE_ID}`,
      }),
    ).toEqual({
      ok: false,
      errors: { [`permplaces:${WHERE_ID}`]: t("connections.permissions.invalid_value") },
    });
  });
});

describe("buildPermissionsModal layout", () => {
  function build(
    sections: FeatureSection[],
    open: string | null,
    pending: Record<string, PendingEntry> = {},
  ) {
    return buildPermissionsModal("google", "Google", sections, { open, pending });
  }

  function header(blocks: AnyBlock[], featureId: string): SectionBlock {
    const block = blocks.find(
      (entry): entry is SectionBlock =>
        entry.type === "section" && entry.block_id === `permfeature:${featureId}`,
    );
    if (!block) throw new Error(`expected the header of ${featureId}`);
    return block;
  }

  function headerText(blocks: AnyBlock[], featureId: string): string {
    return header(blocks, featureId).text?.text ?? "";
  }

  function summaries(blocks: AnyBlock[]): string[] {
    return blocks
      .filter((block): block is ContextBlock => block.type === "context")
      .flatMap((block) => block.elements)
      .map((element) => ("text" in element ? element.text : ""));
  }

  function twoSections(stored?: unknown): FeatureSection[] {
    return [section([row(where())]), section([row(role(OTHER_ROLE_ID), stored)], OTHER_ID, "Mail")];
  }

  it("separates the features with dividers", () => {
    const sections = [...twoSections(), section([row(role("x/minRole"))], "x", "Third")];
    const { blocks } = build(sections, null);

    expect(blocks.filter((block) => block.type === "divider")).toHaveLength(2);
  });

  it("gives each header a Show or Hide toggle carrying the feature id", () => {
    const { blocks } = build(twoSections(), FEATURE_ID);

    expect(header(blocks, FEATURE_ID).accessory).toEqual({
      type: "button",
      action_id: ACTION_CONNECTION_PERMISSIONS_TOGGLE,
      value: FEATURE_ID,
      text: { type: "plain_text", text: t("connections.permissions.hide") },
    });
    expect(header(blocks, OTHER_ID).accessory).toEqual({
      type: "button",
      action_id: ACTION_CONNECTION_PERMISSIONS_TOGGLE,
      value: OTHER_ID,
      text: { type: "plain_text", text: t("connections.permissions.show") },
    });
  });

  it("renders a hidden feature as a summary with no inputs", () => {
    const { blocks } = build(twoSections(), FEATURE_ID);
    const inputIds = blocks.filter(isInput).map((block) => block.block_id);

    expect(inputIds).toEqual([`perm:${WHERE_ID}`, `permplaces:${WHERE_ID}`]);
    expect(summaries(blocks)).toEqual([
      t("connections.permissions.summary_item", {
        label: t("connections.permissions.min_role_label"),
        value: t("connections.permissions.summary_default", {
          value: t("connections.permissions.role.member"),
        }),
      }),
    ]);
  });

  it("joins a hidden feature's rows and shows a pending value in its summary", () => {
    const sections = [section([row(where()), row(role())])];
    const { blocks } = build(sections, null, { [WHERE_ID]: { value: ["dm", "channel"] } });

    expect(summaries(blocks)).toEqual([
      [
        t("connections.permissions.summary_item", {
          label: t("connections.permissions.where_label"),
          value: [
            t("connections.permissions.place.dm"),
            t("connections.permissions.place.channel"),
          ].join(", "),
        }),
        t("connections.permissions.summary_item", {
          label: t("connections.permissions.min_role_label"),
          value: t("connections.permissions.summary_default", {
            value: t("connections.permissions.role.member"),
          }),
        }),
      ].join("  ·  "),
    ]);
  });

  it("marks a feature with a stored value as customized, shown or hidden", () => {
    const marker = t("connections.permissions.customized");
    const sections = [section([row(where(), ["dm"])]), ...twoSections("dev").slice(1)];
    const { blocks } = build(sections, FEATURE_ID);

    expect(headerText(blocks, FEATURE_ID)).toContain(marker);
    expect(headerText(blocks, OTHER_ID)).toContain(marker);
  });

  it("does not mark a feature with only a pending value as customized", () => {
    const { blocks } = build(twoSections(), FEATURE_ID, { [OTHER_ROLE_ID]: { value: "admin" } });

    expect(headerText(blocks, OTHER_ID)).toBe("*Mail*");
  });

  it("presets the shown inputs from the pending value over the stored one", () => {
    const sections = [section([row(role(), "dev")])];
    const { blocks } = build(sections, FEATURE_ID, { [ROLE_ID]: { value: "admin" } });

    expect(selectOption(blocks.filter(isInput)[0])?.value).toBe("admin");
  });

  it("presets the shown inputs from the stored value when the pending entry is invalid", () => {
    const sections = [section([row(role(), "dev")])];
    const { blocks } = build(sections, FEATURE_ID, { [ROLE_ID]: { value: "not-a-role" } });

    expect(selectOption(blocks.filter(isInput)[0])?.value).toBe("dev");
  });

  it("shows the default Where value in a hidden feature's summary", () => {
    const { blocks } = build([section([row(where())])], null);

    expect(summaries(blocks)).toEqual([
      t("connections.permissions.summary_item", {
        label: t("connections.permissions.where_label"),
        value: t("connections.permissions.summary_default", {
          value: [
            t("connections.permissions.place.dm"),
            t("connections.permissions.place.group"),
            t("connections.permissions.place.channel"),
          ].join(", "),
        }),
      }),
    ]);
  });

  it("caps the metadata by dropping the hidden features' pending edits", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => false);
    const pending: Record<string, PendingEntry> = { [WHERE_ID]: { value: ["dm", "group"] } };
    for (let index = 0; index < 100; index += 1) {
      pending[`google:mail-send/permission-${index}`] = { value: ["dm", "group", "channel"] };
    }
    const view = build(twoSections(), FEATURE_ID, pending);
    const raw = view.private_metadata ?? "";

    expect(raw.length).toBeLessThanOrEqual(3000);
    expect(readPermissionsMetadata(raw)?.pending).toEqual({
      [WHERE_ID]: { value: ["dm", "group"] },
    });
    expect(warn).toHaveBeenCalled();
  });
});

describe("buildPermissionsModal feature children", () => {
  const PARENT_ID = "acme:workspace";
  const ACCOUNTS_ID = "acme:workspace#accounts";
  const ACCOUNTS_WHERE_ID = `${ACCOUNTS_ID}/where`;

  function child(key: string, label: string, stored?: unknown): FeatureSection {
    const id = `${PARENT_ID}#${key}`;
    return {
      id,
      label,
      parent: { label: "Workspace" },
      rows: [row(where({ id: `${id}/where` }), stored), row(role(`${id}/minRole`))],
    };
  }

  function workspaceSections(accountsStored?: unknown): FeatureSection[] {
    return [
      section([row(where({ id: `${PARENT_ID}/where` }))], PARENT_ID, "Workspace"),
      child("accounts", "Accounts", accountsStored),
      child("users", "Users"),
    ];
  }

  function headers(blocks: AnyBlock[]): SectionBlock[] {
    return blocks.filter(
      (block): block is SectionBlock =>
        block.type === "section" && (block.block_id ?? "").startsWith("permfeature:"),
    );
  }

  function contextTexts(blocks: AnyBlock[]): string[] {
    return blocks
      .filter((block): block is ContextBlock => block.type === "context")
      .flatMap((block) => block.elements)
      .map((element) => ("text" in element ? element.text : ""));
  }

  const DEFAULT_PLACES = [
    t("connections.permissions.place.dm"),
    t("connections.permissions.place.group"),
    t("connections.permissions.place.channel"),
  ].join(", ");

  it("renders each child hidden under its feature, naming the parent in its summary", () => {
    const { blocks } = buildPermissionsModal("acme", "Acme", workspaceSections(), {
      open: null,
      pending: {},
    });

    expect(blocks.filter(isInput)).toEqual([]);
    expect(blocks.filter((block) => block.type === "divider")).toEqual([]);
    const [feature, accounts, users] = headers(blocks);
    expect(feature?.text?.text).toBe("*Workspace*");
    expect(accounts?.text?.text).toBe("↳ *Accounts*");
    expect(users?.text?.text).toBe("↳ *Users*");
    expect(accounts?.accessory).toMatchObject({ value: ACCOUNTS_ID });
    const [, accountsSummary, usersSummary] = contextTexts(blocks);
    for (const summary of [accountsSummary, usersSummary]) {
      expect(summary).toContain("(same as Workspace)");
      expect(summary).toContain(
        t("connections.permissions.summary_same_as_parent", {
          feature: "Workspace",
          value: DEFAULT_PLACES,
        }),
      );
    }
  });

  it("offers Same as the parent feature on a shown child's Where", () => {
    const { blocks } = buildPermissionsModal("acme", "Acme", workspaceSections(), {
      open: ACCOUNTS_ID,
      pending: {},
    });
    const radio = blocks
      .filter(isInput)
      .find((block) => block.block_id === `perm:${ACCOUNTS_WHERE_ID}`);

    expect(radio?.element.type === "radio_buttons" && radio.element.options[0]).toEqual(
      option(
        USE_DEFAULT,
        t("connections.permissions.same_as_parent", {
          feature: "Workspace",
          value: DEFAULT_PLACES,
        }),
      ),
    );
    expect(radioOption(radio)?.value).toBe(USE_DEFAULT);
  });

  it("marks a child with a stored value as customized", () => {
    const { blocks } = buildPermissionsModal("acme", "Acme", workspaceSections(["dm"]), {
      open: null,
      pending: {},
    });

    expect(headers(blocks)[1]?.text?.text).toBe(
      `↳ *Accounts*   _${t("connections.permissions.customized")}_`,
    );
    expect(headers(blocks)[2]?.text?.text).toBe("↳ *Users*");
  });

  it("stays within Slack's block limit, naming the children it leaves out", () => {
    const children = Array.from({ length: 60 }, (_, index) =>
      child(`child-${index}`, `Child ${index}`),
    );
    const sections = [
      section([row(where({ id: `${PARENT_ID}/where` }))], PARENT_ID, "Workspace"),
      ...children,
    ];

    const { blocks } = buildPermissionsModal("acme", "Acme", sections, { open: null, pending: {} });

    expect(blocks.length).toBeLessThanOrEqual(100);
    const shown = headers(blocks).length - 1;
    const skipped = children.slice(shown).map((entry) => entry.label);
    expect(skipped.length).toBeGreaterThan(0);
    expect(blocks.at(-1)).toEqual({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: t("connections.permissions.children_overflow", {
            feature: "Workspace",
            children: skipped.join(", "),
          }),
        },
      ],
    });
  });

  it("escapes mrkdwn control characters in child and parent labels", () => {
    const evil = "<https://evil.test|click> & co";
    const escaped = "&lt;https://evil.test|click&gt; &amp; co";
    const evilChild = (key: string): FeatureSection => ({
      ...child(key, evil),
      parent: { label: evil },
    });

    const shownView = buildPermissionsModal(
      "acme",
      "Acme",
      [section([row(where({ id: `${PARENT_ID}/where` }))], PARENT_ID, evil), evilChild("accounts")],
      { open: null, pending: {} },
    );

    expect(headers(shownView.blocks)[0]?.text?.text).toBe(`*${escaped}*`);
    expect(headers(shownView.blocks)[1]?.text?.text).toBe(`↳ *${escaped}*`);
    expect(contextTexts(shownView.blocks)[1]).toContain(`(same as ${escaped})`);

    const children = Array.from({ length: 60 }, (_, index) => evilChild(`child-${index}`));
    const overflowView = buildPermissionsModal(
      "acme",
      "Acme",
      [section([row(where({ id: `${PARENT_ID}/where` }))], PARENT_ID, evil), ...children],
      { open: null, pending: {} },
    );
    const skipped = children.length - (headers(overflowView.blocks).length - 1);

    expect(overflowView.blocks.at(-1)).toEqual({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: t("connections.permissions.children_overflow", {
            feature: escaped,
            children: Array.from({ length: skipped }, () => escaped).join(", "),
          }),
        },
      ],
    });
  });

  it("removes a child's stored value when it is set back to Same as", () => {
    const values: Values = {
      [`perm:${ACCOUNTS_WHERE_ID}`]: {
        value: { type: "radio_buttons", selected_option: stateOption(USE_DEFAULT) },
      },
    };

    expect(submit(values, workspaceSections(["dm"]), ACCOUNTS_ID)).toEqual({
      ok: true,
      changes: [{ id: ACCOUNTS_WHERE_ID, value: undefined }],
    });
  });

  it("stores a child's override", () => {
    const values: Values = {
      [`perm:${ACCOUNTS_WHERE_ID}`]: {
        value: { type: "radio_buttons", selected_option: stateOption(CUSTOM) },
      },
      [`permplaces:${ACCOUNTS_WHERE_ID}`]: {
        value: { type: "checkboxes", selected_options: [stateOption("channel")] },
      },
    };

    expect(submit(values, workspaceSections(), ACCOUNTS_ID)).toEqual({
      ok: true,
      changes: [{ id: ACCOUNTS_WHERE_ID, value: ["dm", "channel"] }],
    });
  });
});
