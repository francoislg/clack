import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { AnyBlock, InputBlock, SectionBlock } from "@slack/types";
import type { RegisteredFeature, RegisteredProvider } from "../../connections/registry.js";
import type { RegisteredPermission } from "../../connections/permissions.js";
import type { getProvider, listFeatures } from "../../connections/registry.js";
import type { permissionsForFeature } from "../../connections/permissions.js";
import type {
  loadPermissionValues,
  savePermissionChanges,
} from "../../connections/permissionStore.js";
import type { isAdmin } from "../../roles.js";
import { t } from "../../i18n/t.js";
import { logger } from "../../logger.js";
import {
  createBlockActionArgs,
  createSlackAppMock,
  createViewSubmitArgs,
  type MockSlackApp,
} from "../testBoltApp.js";
import { ACTION_CONNECTIONS_PERMISSIONS } from "../homeTab.js";
import {
  CALLBACK_CONNECTION_PERMISSIONS,
  CUSTOM,
  USE_DEFAULT,
} from "../connectionPermissionsModal.js";
import {
  registerConnectionPermissionHandlers,
  type ConnectionPermissionsDeps,
} from "./connectionPermissions.js";

const provider: RegisteredProvider = {
  ownerPlugin: "google",
  spec: {
    key: "google",
    label: "Google",
    authorizeUrl: "https://accounts.example.com/auth",
    tokenUrl: "https://accounts.example.com/token",
    clientIdKey: "CLIENT_ID",
    clientSecretKey: "CLIENT_SECRET",
    baseScopes: ["openid"],
    account: { issuers: ["https://issuer.example.com"], emailClaim: "email", require: [] },
    apiHosts: ["api.example.com"],
  },
};

const features: RegisteredFeature[] = [
  {
    id: "google:calendar",
    provider: "google",
    ownerPlugin: "google",
    key: "calendar",
    label: "Calendar",
    scopes: ["c"],
    defaultWhere: ["dm", "group", "channel"],
    defaultMinRole: "member",
  },
  {
    id: "google:calendar-edit",
    provider: "google",
    ownerPlugin: "google",
    key: "calendar-edit",
    label: "Calendar edit",
    scopes: ["ce"],
    defaultWhere: ["dm"],
    defaultMinRole: "dev",
  },
];

function wherePermission(feature: RegisteredFeature): RegisteredPermission {
  return {
    id: `${feature.id}/where`,
    label: "Where it can be used",
    type: "conversation",
    defaultValue: feature.defaultWhere,
  };
}

function minRolePermission(feature: RegisteredFeature): RegisteredPermission {
  return {
    id: `${feature.id}/minRole`,
    label: "Minimum role",
    type: "role",
    defaultValue: feature.defaultMinRole,
  };
}

let app: MockSlackApp;
let deps: {
  isAdmin: Mock<typeof isAdmin>;
  getProvider: Mock<typeof getProvider>;
  listFeatures: Mock<typeof listFeatures>;
  permissionsForFeature: Mock<typeof permissionsForFeature>;
  loadPermissionValues: Mock<typeof loadPermissionValues>;
  savePermissionChanges: Mock<typeof savePermissionChanges>;
  publishHomeView: Mock<ConnectionPermissionsDeps["publishHomeView"]>;
};

function actionHandler(id: string = ACTION_CONNECTIONS_PERMISSIONS) {
  const handler = app.action.mock.calls.find(([constraint]) => constraint === id)?.[1];
  if (!handler) throw new Error(`no action handler registered for "${id}"`);
  return handler;
}

function viewHandler(id: string = CALLBACK_CONNECTION_PERMISSIONS) {
  const handler = app.view.mock.calls.find(([constraint]) => constraint === id)?.[1];
  if (!handler) throw new Error(`no view handler registered for "${id}"`);
  return handler;
}

const OPENED_EMPTY = JSON.stringify({ provider: "google", opened: {} });

const SUBMITTED_BLOCKS = [
  "perm:google:calendar/where",
  "perm:google:calendar/minRole",
  "perm:google:calendar-edit/where",
].map((blockId) => ({
  type: "input",
  block_id: blockId,
  label: { type: "plain_text", text: blockId },
  element: { type: "static_select", action_id: "value" },
}));

function isInputBlock(block: AnyBlock): block is InputBlock {
  return block.type === "input";
}

function plainOption(value: string) {
  return { value, text: { type: "plain_text" as const, text: value } };
}

interface Submission {
  where?: string;
  ticked?: string[];
  role?: string;
  blocks?: typeof SUBMITTED_BLOCKS;
}

function submitArgs({ where, ticked = [], role, blocks = SUBMITTED_BLOCKS }: Submission) {
  return createViewSubmitArgs({
    callbackId: CALLBACK_CONNECTION_PERMISSIONS,
    privateMetadata: OPENED_EMPTY,
    userId: "U_ADMIN",
    blocks,
    values: {
      ...(where === undefined
        ? {}
        : {
            "perm:google:calendar-edit/where": {
              value: { type: "radio_buttons", selected_option: plainOption(where) },
            },
            "permplaces:google:calendar-edit/where": {
              value: { type: "checkboxes", selected_options: ticked.map(plainOption) },
            },
          }),
      ...(role === undefined
        ? {}
        : {
            "perm:google:calendar-edit/minRole": {
              value: { type: "static_select", selected_option: plainOption(role) },
            },
          }),
    },
  });
}

const CUSTOM_DM_ONLY: Submission = { where: CUSTOM };

beforeEach(() => {
  app = createSlackAppMock();
  deps = {
    isAdmin: vi.fn<typeof isAdmin>().mockResolvedValue(true),
    getProvider: vi.fn<typeof getProvider>().mockReturnValue(provider),
    listFeatures: vi.fn<typeof listFeatures>().mockReturnValue(features),
    permissionsForFeature: vi.fn<typeof permissionsForFeature>().mockImplementation((id) => {
      const feature = features.find((entry) => entry.id === id);
      return feature ? [wherePermission(feature), minRolePermission(feature)] : [];
    }),
    loadPermissionValues: vi.fn<typeof loadPermissionValues>().mockResolvedValue({}),
    savePermissionChanges: vi.fn<typeof savePermissionChanges>().mockResolvedValue(true),
    publishHomeView: vi.fn<ConnectionPermissionsDeps["publishHomeView"]>().mockResolvedValue(),
  };
  registerConnectionPermissionHandlers(app, deps);
});

describe("Manage permissions button", () => {
  it("opens nothing for a non-admin", async () => {
    deps.isAdmin.mockResolvedValue(false);
    const args = createBlockActionArgs({ value: "google", userId: "U_MEMBER" });

    await actionHandler()(args);

    expect(args.ack).toHaveBeenCalled();
    expect(deps.isAdmin).toHaveBeenCalledWith("U_MEMBER");
    expect(args.client.views.open).not.toHaveBeenCalled();
  });

  it("opens nothing for an unknown provider", async () => {
    deps.getProvider.mockReturnValue(undefined);
    const args = createBlockActionArgs({ value: "nope" });

    await actionHandler()(args);

    expect(args.client.views.open).not.toHaveBeenCalled();
  });

  it("opens the modal with a section per feature for an admin", async () => {
    const args = createBlockActionArgs({ value: "google", triggerId: "trig-7" });

    await actionHandler()(args);

    const call = args.client.views.open.mock.calls[0]?.[0];
    expect(call).toMatchObject({ trigger_id: "trig-7" });
    const view = call?.view;
    if (view?.type !== "modal") throw new Error("no modal opened");
    expect(view.private_metadata).toBe(OPENED_EMPTY);
    const blockIds = view.blocks.flatMap((block) =>
      block.type === "input" ? [block.block_id] : [],
    );
    expect(blockIds).toEqual([
      "perm:google:calendar/where",
      "permplaces:google:calendar/where",
      "perm:google:calendar/minRole",
      "perm:google:calendar-edit/where",
      "permplaces:google:calendar-edit/where",
      "perm:google:calendar-edit/minRole",
    ]);
    const sectionTexts = view.blocks
      .filter((block): block is SectionBlock => block.type === "section")
      .flatMap((block) => (block.text ? [block.text.text] : []));
    expect(sectionTexts).toContain("*Calendar*");
    expect(sectionTexts).toContain("*Calendar edit*");
  });

  it("presets each permission from its stored value, or Use default from its default", async () => {
    deps.loadPermissionValues.mockResolvedValue({
      "google:calendar/where": { value: ["dm", "scheduled"] },
      "google:calendar-edit/minRole": { value: "admin" },
    });
    const args = createBlockActionArgs({ value: "google" });

    await actionHandler()(args);

    const view = args.client.views.open.mock.calls[0]?.[0]?.view;
    if (view?.type !== "modal") throw new Error("no modal opened");
    const presets = Object.fromEntries(
      view.blocks.flatMap((block: AnyBlock): [string, string | string[] | undefined][] => {
        if (!isInputBlock(block)) return [];
        const { element } = block;
        const blockId = block.block_id ?? "";
        if (element.type === "radio_buttons" || element.type === "static_select") {
          return [[blockId, element.initial_option?.value]];
        }
        if (element.type === "checkboxes") {
          return [[blockId, (element.initial_options ?? []).map((entry) => entry.value ?? "")]];
        }
        return [];
      }),
    );
    expect(presets).toEqual({
      "perm:google:calendar/where": CUSTOM,
      "permplaces:google:calendar/where": ["scheduled"],
      "perm:google:calendar/minRole": USE_DEFAULT,
      "perm:google:calendar-edit/where": USE_DEFAULT,
      "permplaces:google:calendar-edit/where": [],
      "perm:google:calendar-edit/minRole": "admin",
    });
    expect(JSON.parse(view.private_metadata ?? "")).toEqual({
      provider: "google",
      opened: {
        "google:calendar/where": ["dm", "scheduled"],
        "google:calendar-edit/minRole": "admin",
      },
    });
  });
});

describe("permissions modal submission", () => {
  it("refuses a non-admin and stores nothing", async () => {
    deps.isAdmin.mockResolvedValue(false);
    const args = submitArgs(CUSTOM_DM_ONLY);

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar/where": t("connections.permissions.not_admin") },
    });
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("refuses an invalid Minimum role and stores nothing from the submission", async () => {
    const args = submitArgs({ where: CUSTOM, ticked: ["channel"], role: "system" });

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar-edit/minRole": t("connections.permissions.invalid_value") },
    });
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("stores DMs only for Custom with no box ticked", async () => {
    const args = submitArgs(CUSTOM_DM_ONLY);

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [{ id: "google:calendar-edit/where", value: ["dm"] }],
      "U_ADMIN",
    );
  });

  it("removes the stored entry when set back to Use default", async () => {
    const args = createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTION_PERMISSIONS,
      privateMetadata: JSON.stringify({
        provider: "google",
        opened: { "google:calendar-edit/where": ["dm", "group"] },
      }),
      userId: "U_ADMIN",
      blocks: SUBMITTED_BLOCKS,
      values: {
        "perm:google:calendar-edit/where": {
          value: { type: "radio_buttons", selected_option: plainOption(USE_DEFAULT) },
        },
        "permplaces:google:calendar-edit/where": {
          value: { type: "checkboxes", selected_options: [plainOption("group")] },
        },
      },
    });

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [{ id: "google:calendar-edit/where", value: undefined }],
      "U_ADMIN",
    );
  });

  it("acks without saving when nothing changed", async () => {
    const args = submitArgs({ where: USE_DEFAULT, role: USE_DEFAULT });

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith();
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("saves a changed value and refreshes the Home view", async () => {
    const args = submitArgs({ where: CUSTOM, ticked: ["scheduled", "group"], role: "admin" });

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [
        { id: "google:calendar-edit/where", value: ["dm", "group", "scheduled"] },
        { id: "google:calendar-edit/minRole", value: "admin" },
      ],
      "U_ADMIN",
    );
    expect(args.ack).toHaveBeenCalledWith();
    expect(deps.publishHomeView).toHaveBeenCalledWith(args.client, "U_ADMIN");
  });

  it("reports a failed save", async () => {
    deps.savePermissionChanges.mockResolvedValue(false);
    const args = submitArgs(CUSTOM_DM_ONLY);

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar/where": t("connections.permissions.save_failed") },
    });
    expect(deps.publishHomeView).not.toHaveBeenCalled();
  });

  it("reports a save that throws and logs the error", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    deps.savePermissionChanges.mockRejectedValue(new Error("disk gone"));
    const args = submitArgs(CUSTOM_DM_ONLY);

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar/where": t("connections.permissions.save_failed") },
    });
    expect(error).toHaveBeenCalledWith("Error saving connection permissions: disk gone");
    expect(deps.publishHomeView).not.toHaveBeenCalled();
  });

  it("reports a failed read of the stored values and saves nothing", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    deps.loadPermissionValues.mockRejectedValue(new Error("unreadable"));
    const args = submitArgs(CUSTOM_DM_ONLY);

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar/where": t("connections.permissions.save_failed") },
    });
    expect(error).toHaveBeenCalledWith("Error saving connection permissions: unreadable");
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("attaches a failure to the submitted view's first input, whatever the registry now holds", async () => {
    deps.listFeatures.mockReturnValue([]);
    deps.isAdmin.mockResolvedValue(false);
    const args = submitArgs(CUSTOM_DM_ONLY);

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar/where": t("connections.permissions.not_admin") },
    });
  });

  it("acks plainly when the submitted view has no input to attach a failure to", async () => {
    deps.isAdmin.mockResolvedValue(false);
    const args = submitArgs({ ...CUSTOM_DM_ONLY, blocks: [] });

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(args.ack).toHaveBeenCalledWith();
  });

  it("diffs against the values the modal opened with, not a concurrent edit", async () => {
    const docs: RegisteredFeature = {
      id: "google:docs",
      provider: "google",
      ownerPlugin: "google",
      key: "docs",
      label: "Docs",
      scopes: ["d"],
      defaultWhere: ["dm"],
      defaultMinRole: "member",
    };
    const withDocs = [docs, ...features];
    deps.listFeatures.mockReturnValue(withDocs);
    deps.permissionsForFeature.mockImplementation((id) => {
      const feature = withDocs.find((entry) => entry.id === id);
      return feature ? [wherePermission(feature)] : [];
    });
    // Another admin stored a Docs value after this modal opened with it unset.
    deps.loadPermissionValues.mockResolvedValue({
      "google:docs/where": { value: ["dm", "group", "channel"] },
    });
    const args = createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTION_PERMISSIONS,
      privateMetadata: OPENED_EMPTY,
      userId: "U_ADMIN",
      values: {
        "perm:google:docs/where": {
          value: { type: "radio_buttons", selected_option: plainOption(USE_DEFAULT) },
        },
        "perm:google:calendar/where": {
          value: { type: "radio_buttons", selected_option: plainOption(CUSTOM) },
        },
        "permplaces:google:calendar/where": {
          value: { type: "checkboxes", selected_options: [] },
        },
      },
    });

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [{ id: "google:calendar/where", value: ["dm"] }],
      "U_ADMIN",
    );
    expect(args.ack).toHaveBeenCalledWith();
  });
});
