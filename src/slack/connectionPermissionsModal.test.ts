import { describe, expect, it } from "vitest";
import type { ViewOutput, ViewStateValue } from "@slack/bolt";
import type { AnyBlock, InputBlock, PlainTextOption } from "@slack/types";
import type { RegisteredPermission } from "../connections/permissions.js";
import { t } from "../i18n/t.js";
import {
  CALLBACK_CONNECTION_PERMISSIONS,
  USE_DEFAULT,
  buildPermissionsModal,
  parsePermissionsSubmission,
  readPermissionsMetadata,
  type PermissionRow,
} from "./connectionPermissionsModal.js";

type Values = ViewOutput["state"]["values"];

function where(overrides: Partial<RegisteredPermission> = {}): RegisteredPermission {
  return {
    id: "google:calendar-edit/where",
    builtIn: true,
    ownerPlugin: "google",
    label: "Where it can be used",
    featureIds: ["google:calendar-edit"],
    type: "conversation",
    defaultValue: "private",
    ...overrides,
  };
}

function role(): RegisteredPermission {
  return {
    id: "google:min-role",
    builtIn: false,
    ownerPlugin: "google",
    label: "Minimum role",
    description: "Who may use it.",
    featureIds: ["google:calendar", "google:calendar-edit"],
    type: "role",
    defaultValue: "member",
  };
}

function select(): RegisteredPermission {
  return {
    id: "google:mode",
    builtIn: false,
    ownerPlugin: "google",
    label: "Mode",
    featureIds: ["google:calendar"],
    type: "select",
    defaultValue: "a",
    options: [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ],
  };
}

function bool(): RegisteredPermission {
  return {
    id: "google:notify",
    builtIn: false,
    ownerPlugin: "google",
    label: "Notify",
    featureIds: ["google:calendar"],
    type: "boolean",
    defaultValue: false,
  };
}

function channels(): RegisteredPermission {
  return {
    id: "google:channels",
    builtIn: false,
    ownerPlugin: "google",
    label: "Channels",
    featureIds: ["google:calendar"],
    type: "channels",
    defaultValue: ["C111"],
  };
}

function row(permission: RegisteredPermission, stored?: unknown, featureLabels = ["Calendar"]) {
  return { permission, stored, featureLabels } satisfies PermissionRow;
}

function inputs(rows: PermissionRow[]): InputBlock[] {
  const view = buildPermissionsModal("google", "Google", [{ label: "Calendar", rows }]);
  return view.blocks.filter((block: AnyBlock): block is InputBlock => block.type === "input");
}

function selectState(value: string): ViewStateValue {
  return {
    type: "static_select",
    selected_option: { value, text: { type: "plain_text", text: value } },
  };
}

function selectValues(permissionId: string, value: string): Values {
  return { [`perm:${permissionId}`]: { value: selectState(value) } };
}

function initialOption(block: InputBlock): PlainTextOption | undefined {
  return block.element.type === "static_select" ? block.element.initial_option : undefined;
}

describe("buildPermissionsModal", () => {
  it("builds the modal frame with the provider key and opened values as metadata", () => {
    const view = buildPermissionsModal("google", "Google", [
      { label: "Calendar", rows: [row(where()), row(role(), "dev")] },
    ]);

    expect(view.callback_id).toBe(CALLBACK_CONNECTION_PERMISSIONS);
    expect(readPermissionsMetadata(view.private_metadata ?? "")).toEqual({
      provider: "google",
      opened: { "google:min-role": "dev" },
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

  it("labels the built-in Where permission and selects Use default without a stored value", () => {
    const [block] = inputs([row(where())]);

    expect(block?.block_id).toBe("perm:google:calendar-edit/where");
    expect(block?.label.text).toBe(t("connections.permissions.where_label"));
    expect(initialOption(block!)).toEqual({
      value: USE_DEFAULT,
      text: {
        type: "plain_text",
        text: t("connections.permissions.use_default", {
          value: t("connections.permissions.where.private"),
        }),
      },
    });
  });

  it("selects the stored value when it is valid", () => {
    const [block] = inputs([row(where(), "dm")]);

    expect(initialOption(block!)?.value).toBe("dm");
  });

  it("selects Use default when the stored value is invalid", () => {
    const [block] = inputs([row(where(), "nowhere")]);

    expect(initialOption(block!)?.value).toBe(USE_DEFAULT);
  });

  it("names every feature a shared permission applies to in its hint", () => {
    const [block] = inputs([row(role(), undefined, ["Calendar", "Calendar edit"])]);

    expect(block?.label.text).toBe("Minimum role");
    expect(block?.hint?.text).toBe(
      `Who may use it. ${t("connections.permissions.applies_to", { features: "Calendar, Calendar edit" })}`,
    );
  });

  it("renders channels as a conversation picker plus a Use default checkbox", () => {
    const [picker, checkbox] = inputs([row(channels())]);

    expect(picker?.element).toEqual({
      type: "multi_conversations_select",
      action_id: "value",
      filter: { include: ["public", "private"], exclude_bot_users: true },
      initial_conversations: ["C111"],
    });
    expect(picker?.optional).toBe(true);
    expect(checkbox?.block_id).toBe("permdefault:google:channels");
    expect(
      checkbox?.element.type === "checkboxes" && checkbox.element.initial_options,
    ).toHaveLength(1);
  });

  it("leaves the channels default unchecked with a valid stored list", () => {
    const [picker, checkbox] = inputs([row(channels(), ["C222"])]);

    expect(
      picker?.element.type === "multi_conversations_select" && picker.element.initial_conversations,
    ).toEqual(["C222"]);
    expect(
      checkbox?.element.type === "checkboxes" && checkbox.element.initial_options,
    ).toBeUndefined();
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
  it("round-trips a conversation value", () => {
    const rows = [row(where())];

    expect(parsePermissionsSubmission(selectValues(rows[0]!.permission.id, "dm"), rows)).toEqual({
      ok: true,
      changes: [{ id: "google:calendar-edit/where", value: "dm" }],
    });
  });

  it("round-trips a role value", () => {
    const rows = [row(role())];

    expect(parsePermissionsSubmission(selectValues("google:min-role", "admin"), rows)).toEqual({
      ok: true,
      changes: [{ id: "google:min-role", value: "admin" }],
    });
  });

  it("round-trips a select value", () => {
    const rows = [row(select())];

    expect(parsePermissionsSubmission(selectValues("google:mode", "b"), rows)).toEqual({
      ok: true,
      changes: [{ id: "google:mode", value: "b" }],
    });
  });

  it("converts a boolean value", () => {
    const rows = [row(bool())];

    expect(parsePermissionsSubmission(selectValues("google:notify", "true"), rows)).toEqual({
      ok: true,
      changes: [{ id: "google:notify", value: true }],
    });
  });

  it("removes a stored value on Use default", () => {
    const rows = [row(where(), "dm")];

    expect(
      parsePermissionsSubmission(selectValues(rows[0]!.permission.id, USE_DEFAULT), rows),
    ).toEqual({
      ok: true,
      changes: [{ id: "google:calendar-edit/where", value: undefined }],
    });
  });

  it("changes nothing on Use default without a stored value", () => {
    const rows = [row(where())];

    expect(
      parsePermissionsSubmission(selectValues(rows[0]!.permission.id, USE_DEFAULT), rows),
    ).toEqual({
      ok: true,
      changes: [],
    });
  });

  it("changes nothing for an unchanged value", () => {
    const rows = [row(where(), "dm")];

    expect(parsePermissionsSubmission(selectValues(rows[0]!.permission.id, "dm"), rows)).toEqual({
      ok: true,
      changes: [],
    });
  });

  it("rejects an invalid select value with no changes", () => {
    const rows = [row(where()), row(select())];
    const values = {
      ...selectValues(rows[0]!.permission.id, "dm"),
      ...selectValues("google:mode", "zzz"),
    };

    expect(parsePermissionsSubmission(values, rows)).toEqual({
      ok: false,
      errors: { "perm:google:mode": t("connections.permissions.invalid_value") },
    });
  });

  it("stores a chosen channel list", () => {
    const rows = [row(channels())];
    const values: Values = {
      "perm:google:channels": {
        value: { type: "multi_conversations_select", selected_conversations: ["C222", "G333"] },
      },
      "permdefault:google:channels": { value: { type: "checkboxes", selected_options: [] } },
    };

    expect(parsePermissionsSubmission(values, rows)).toEqual({
      ok: true,
      changes: [{ id: "google:channels", value: ["C222", "G333"] }],
    });
  });

  it("treats an unchanged channel list as no change", () => {
    const rows = [row(channels(), ["C222"])];
    const values: Values = {
      "perm:google:channels": {
        value: { type: "multi_conversations_select", selected_conversations: ["C222"] },
      },
    };

    expect(parsePermissionsSubmission(values, rows)).toEqual({ ok: true, changes: [] });
  });

  it("removes a stored channel list when the default checkbox is checked", () => {
    const rows = [row(channels(), ["C222"])];
    const values: Values = {
      "perm:google:channels": {
        value: { type: "multi_conversations_select", selected_conversations: ["C999"] },
      },
      "permdefault:google:channels": {
        value: {
          type: "checkboxes",
          selected_options: [{ value: USE_DEFAULT, text: { type: "plain_text", text: "d" } }],
        },
      },
    };

    expect(parsePermissionsSubmission(values, rows)).toEqual({
      ok: true,
      changes: [{ id: "google:channels", value: undefined }],
    });
  });
});
