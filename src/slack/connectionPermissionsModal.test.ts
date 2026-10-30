import { describe, expect, it } from "vitest";
import type { ViewOutput, ViewStateValue } from "@slack/bolt";
import type { AnyBlock, ContextBlock, InputBlock, Option, PlainTextOption } from "@slack/types";
import type { RegisteredPermission } from "../connections/permissions.js";
import { t } from "../i18n/t.js";
import {
  CALLBACK_CONNECTION_PERMISSIONS,
  CUSTOM,
  USE_DEFAULT,
  buildPermissionsModal,
  parsePermissionsSubmission,
  readPermissionsMetadata,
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

function role(): RegisteredPermission {
  return {
    id: ROLE_ID,
    label: "Minimum role",
    type: "role",
    defaultValue: "member",
  };
}

function row(permission: RegisteredPermission, stored?: unknown) {
  return { permission, stored } satisfies PermissionRow;
}

function modalBlocks(rows: PermissionRow[]): AnyBlock[] {
  return buildPermissionsModal("google", "Google", [{ label: "Calendar", rows }]).blocks;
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
    const view = buildPermissionsModal("google", "Google", [
      { label: "Calendar", rows: [row(where()), row(role(), "dev")] },
    ]);

    expect(view.callback_id).toBe(CALLBACK_CONNECTION_PERMISSIONS);
    expect(readPermissionsMetadata(view.private_metadata ?? "")).toEqual({
      provider: "google",
      opened: { [ROLE_ID]: "dev" },
    });
    expect(view.title.text).toBe(t("connections.permissions.title"));
    expect(view.blocks[0]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: t("connections.permissions.intro", { provider: "Google" }) },
    });
    expect(view.blocks[1]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: "*Calendar*" },
    });
  });

  it("renders Where as a radio, the DMs line, and checkboxes for the other places", () => {
    const blocks = modalBlocks([row(where())]);
    const radio = asInput(blocks[2]);
    const context = blocks[3];
    const places = asInput(blocks[4]);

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
    expect((context as ContextBlock).elements).toEqual([
      { type: "plain_text", text: t("connections.permissions.where.dm_always") },
    ]);
    expect(places).toMatchObject({
      type: "input",
      block_id: `permplaces:${WHERE_ID}`,
      optional: true,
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
});

describe("parsePermissionsSubmission", () => {
  it("stores the ticked places with DMs on Custom", () => {
    expect(
      parsePermissionsSubmission(whereValues(CUSTOM, ["scheduled", "channel"]), [row(where())]),
    ).toEqual({ ok: true, changes: [{ id: WHERE_ID, value: ["dm", "channel", "scheduled"] }] });
  });

  it("stores DMs only on Custom with no box ticked", () => {
    expect(parsePermissionsSubmission(whereValues(CUSTOM), [row(where())])).toEqual({
      ok: true,
      changes: [{ id: WHERE_ID, value: ["dm"] }],
    });
  });

  it("ignores the boxes on Use default and removes the stored value", () => {
    expect(
      parsePermissionsSubmission(whereValues(USE_DEFAULT, ["scheduled"]), [row(where(), ["dm"])]),
    ).toEqual({ ok: true, changes: [{ id: WHERE_ID, value: undefined }] });
  });

  it("changes nothing on Use default without a stored value", () => {
    expect(parsePermissionsSubmission(whereValues(USE_DEFAULT), [row(where())])).toEqual({
      ok: true,
      changes: [],
    });
  });

  it("changes nothing for unchanged places, in any stored order", () => {
    expect(
      parsePermissionsSubmission(whereValues(CUSTOM, ["channel"]), [
        row(where(), ["channel", "dm"]),
      ]),
    ).toEqual({ ok: true, changes: [] });
  });

  it("replaces an old string Where value", () => {
    expect(
      parsePermissionsSubmission(whereValues(CUSTOM, ["group"]), [row(where(), "private")]),
    ).toEqual({ ok: true, changes: [{ id: WHERE_ID, value: ["dm", "group"] }] });
  });

  it("refuses an unknown place on the checkboxes", () => {
    expect(parsePermissionsSubmission(whereValues(CUSTOM, ["everywhere"]), [row(where())])).toEqual(
      {
        ok: false,
        errors: { [`permplaces:${WHERE_ID}`]: t("connections.permissions.invalid_value") },
      },
    );
  });

  it("stores a chosen Minimum role", () => {
    expect(parsePermissionsSubmission(roleValues("admin"), [row(role())])).toEqual({
      ok: true,
      changes: [{ id: ROLE_ID, value: "admin" }],
    });
  });

  it("removes a stored Minimum role on Use default", () => {
    expect(parsePermissionsSubmission(roleValues(USE_DEFAULT), [row(role(), "dev")])).toEqual({
      ok: true,
      changes: [{ id: ROLE_ID, value: undefined }],
    });
  });

  it("refuses an invalid Minimum role and stores nothing from the submission", () => {
    const values = { ...whereValues(CUSTOM, ["group"]), ...roleValues("system") };

    expect(parsePermissionsSubmission(values, [row(where()), row(role())])).toEqual({
      ok: false,
      errors: { [`perm:${ROLE_ID}`]: t("connections.permissions.invalid_value") },
    });
  });
});
