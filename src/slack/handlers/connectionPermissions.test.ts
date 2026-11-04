import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ViewOutput } from "@slack/bolt";
import type { AnyBlock, ModalView, SectionBlock } from "@slack/types";
import type { RegisteredFeature, RegisteredProvider } from "../../connections/registry.js";
import type { RegisteredPermission } from "../../connections/permissions.js";
import type { getProvider, listFeatures } from "../../connections/registry.js";
import type { permissionsForChild, permissionsForFeature } from "../../connections/permissions.js";
import type { getFeatureChildren } from "../../connections/featureChildren.js";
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
import { slackError } from "../testCanvasApi.js";
import {
  ACTION_CONNECTION_PERMISSIONS_TOGGLE,
  CALLBACK_CONNECTION_PERMISSIONS,
  CUSTOM,
  USE_DEFAULT,
  buildPermissionsModal,
  type FeatureSection,
  type PendingEntry,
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

/** A feature declaring children discovered from its MCP server. */
const workspace: RegisteredFeature = {
  id: "acme:workspace",
  provider: "google",
  ownerPlugin: "acme",
  key: "workspace",
  label: "Workspace",
  scopes: ["w"],
  defaultWhere: ["dm"],
  defaultMinRole: "member",
  children: {
    mcpMeta: { key: "acme/key", label: "acme/label", description: "acme/description" },
    mcpQueryParam: "account",
  },
};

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
  getFeatureChildren: Mock<typeof getFeatureChildren>;
  permissionsForChild: Mock<typeof permissionsForChild>;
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

/** The sections the handler builds from `features`, with `stored` as each row's stored value. */
function sectionsWith(stored: Record<string, unknown> = {}): FeatureSection[] {
  return features.map((feature) => ({
    id: feature.id,
    label: feature.label,
    rows: [wherePermission(feature), minRolePermission(feature)].map((permission) => ({
      permission,
      stored: stored[permission.id],
    })),
  }));
}

interface ModalState {
  open: string | null;
  pending?: Record<string, PendingEntry>;
  stored?: Record<string, unknown>;
  values?: ViewOutput["state"]["values"];
}

/** A view as Slack returns it for the modal `buildPermissionsModal` renders for `state`. */
function modalView({ open, pending = {}, stored = {}, values = {} }: ModalState): ViewOutput {
  const modal = buildPermissionsModal("google", "Google", sectionsWith(stored), { open, pending });
  return createViewSubmitArgs({
    callbackId: CALLBACK_CONNECTION_PERMISSIONS,
    privateMetadata: modal.private_metadata,
    blocks: modal.blocks,
    values,
    userId: "U_ADMIN",
  }).view;
}

function inputBlockIds(view: ModalView | ViewOutput): (string | undefined)[] {
  return view.blocks.flatMap((block) => (block.type === "input" ? [block.block_id] : []));
}

function isSectionBlock(block: AnyBlock): block is SectionBlock {
  return block.type === "section";
}

/** Feature id → the text of its Show / Hide button. */
function toggleButtons(view: ModalView): Record<string, string> {
  return Object.fromEntries(
    view.blocks.flatMap((block): [string, string][] => {
      if (!isSectionBlock(block) || block.accessory?.type !== "button") return [];
      return [[block.accessory.value ?? "", block.accessory.text.text]];
    }),
  );
}

function rolePick(role: string) {
  return { value: { type: "static_select", selected_option: plainOption(role) } };
}

function wherePick(where: string, ticked: string[] = []) {
  return {
    radio: { value: { type: "radio_buttons", selected_option: plainOption(where) } },
    places: { value: { type: "checkboxes", selected_options: ticked.map(plainOption) } },
  };
}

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

function plainOption(value: string) {
  return { value, text: { type: "plain_text" as const, text: value } };
}

interface Submission {
  where?: string;
  ticked?: string[];
  role?: string;
  blocks?: typeof SUBMITTED_BLOCKS;
  privateMetadata?: string;
}

function submitArgs({
  where,
  ticked = [],
  role,
  blocks = SUBMITTED_BLOCKS,
  privateMetadata = OPENED_EMPTY,
}: Submission) {
  return createViewSubmitArgs({
    callbackId: CALLBACK_CONNECTION_PERMISSIONS,
    privateMetadata,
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
    getFeatureChildren: vi.fn<typeof getFeatureChildren>().mockResolvedValue([]),
    permissionsForChild: vi
      .fn<typeof permissionsForChild>()
      .mockImplementation((featureId, childKey) => {
        const feature = [...features, workspace].find((entry) => entry.id === featureId);
        if (!feature) return [];
        const id = `${featureId}#${childKey}`;
        return [
          { ...wherePermission(feature), id: `${id}/where` },
          { ...minRolePermission(feature), id: `${id}/minRole` },
        ];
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

  it("opens the modal with a collapsed section per feature when none is customized", async () => {
    const args = createBlockActionArgs({ value: "google", triggerId: "trig-7" });

    await actionHandler()(args);

    const call = args.client.views.open.mock.calls[0]?.[0];
    expect(call).toMatchObject({ trigger_id: "trig-7" });
    const view = call?.view;
    if (view?.type !== "modal") throw new Error("no modal opened");
    expect(JSON.parse(view.private_metadata ?? "")).toEqual({
      provider: "google",
      opened: {},
      open: null,
      pending: {},
    });
    expect(inputBlockIds(view)).toEqual([]);
    expect(toggleButtons(view)).toEqual({
      "google:calendar": t("connections.permissions.show"),
      "google:calendar-edit": t("connections.permissions.show"),
    });
    const sectionTexts = view.blocks
      .filter((block): block is SectionBlock => block.type === "section")
      .flatMap((block) => (block.text ? [block.text.text] : []));
    expect(sectionTexts).toContain("*Calendar*");
    expect(sectionTexts).toContain("*Calendar edit*");
  });

  it("opens with every feature hidden, a customized one included", async () => {
    deps.loadPermissionValues.mockResolvedValue({
      "google:calendar-edit/minRole": { value: "admin" },
    });
    const args = createBlockActionArgs({ value: "google" });

    await actionHandler()(args);

    const view = args.client.views.open.mock.calls[0]?.[0]?.view;
    if (view?.type !== "modal") throw new Error("no modal opened");
    expect(inputBlockIds(view)).toEqual([]);
    expect(toggleButtons(view)).toEqual({
      "google:calendar": t("connections.permissions.show"),
      "google:calendar-edit": t("connections.permissions.show"),
    });
  });

  it("records the stored values the modal opened with", async () => {
    deps.loadPermissionValues.mockResolvedValue({
      "google:calendar/where": { value: ["dm", "scheduled"] },
      "google:calendar-edit/minRole": { value: "admin" },
    });
    const args = createBlockActionArgs({ value: "google" });

    await actionHandler()(args);

    const view = args.client.views.open.mock.calls[0]?.[0]?.view;
    if (view?.type !== "modal") throw new Error("no modal opened");
    expect(JSON.parse(view.private_metadata ?? "")).toEqual({
      provider: "google",
      opened: {
        "google:calendar/where": ["dm", "scheduled"],
        "google:calendar-edit/minRole": "admin",
      },
      open: null,
      pending: {},
    });
  });
});

describe("Manage permissions button with feature children", () => {
  async function openedView(): Promise<ModalView> {
    const args = createBlockActionArgs({ value: "google" });
    await actionHandler()(args);
    const view = args.client.views.open.mock.calls[0]?.[0]?.view;
    if (view?.type !== "modal") throw new Error("no modal opened");
    return view;
  }

  it("lists each discovered child's section right after its feature", async () => {
    deps.listFeatures.mockReturnValue([workspace]);
    deps.getFeatureChildren.mockResolvedValue([
      { key: "accounts", label: "Accounts", description: "" },
      { key: "users", label: "Users", description: "" },
    ]);
    deps.loadPermissionValues.mockResolvedValue({ "acme:workspace/where": { value: ["dm"] } });

    const view = await openedView();

    expect(deps.getFeatureChildren).toHaveBeenCalledWith("acme:workspace");
    expect(Object.keys(toggleButtons(view))).toEqual([
      "acme:workspace",
      "acme:workspace#accounts",
      "acme:workspace#users",
    ]);
    expect(deps.permissionsForChild).toHaveBeenCalledWith("acme:workspace", "accounts", {
      "acme:workspace/where": ["dm"],
    });
  });

  it("does not list a child removed upstream and saves nothing on open", async () => {
    deps.listFeatures.mockReturnValue([workspace]);
    deps.getFeatureChildren.mockResolvedValue([
      { key: "accounts", label: "Accounts", description: "" },
    ]);
    deps.loadPermissionValues.mockResolvedValue({
      "acme:workspace#licences/where": { value: ["dm", "channel"] },
    });

    const view = await openedView();

    expect(Object.keys(toggleButtons(view))).toEqual(["acme:workspace", "acme:workspace#accounts"]);
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("does not read children of a feature without a children declaration", async () => {
    deps.loadPermissionValues.mockResolvedValue({
      "google:calendar#accounts/where": { value: ["dm"] },
    });

    const view = await openedView();

    expect(deps.getFeatureChildren).not.toHaveBeenCalled();
    expect(Object.keys(toggleButtons(view))).toEqual(["google:calendar", "google:calendar-edit"]);
  });
});

describe("Show / Hide toggle", () => {
  function toggleArgs(featureId: string, view: ViewOutput) {
    return createBlockActionArgs({
      value: featureId,
      actionId: ACTION_CONNECTION_PERMISSIONS_TOGGLE,
      userId: "U_ADMIN",
      view,
    });
  }

  function updatedView(args: ReturnType<typeof toggleArgs>): ModalView {
    const view = args.client.views.update.mock.calls[0]?.[0]?.view;
    if (view?.type !== "modal") throw new Error("no modal update");
    return view;
  }

  it("shows a hidden feature and carries the open feature's inputs as pending edits", async () => {
    const calendarWhere = wherePick(USE_DEFAULT);
    const view = modalView({
      open: "google:calendar",
      values: {
        "perm:google:calendar/where": calendarWhere.radio,
        "permplaces:google:calendar/where": calendarWhere.places,
        "perm:google:calendar/minRole": rolePick("admin"),
      },
    });
    const args = toggleArgs("google:calendar-edit", view);
    args.client.views.update.mockResolvedValue({ ok: true });

    await actionHandler(ACTION_CONNECTION_PERMISSIONS_TOGGLE)(args);

    expect(args.ack).toHaveBeenCalled();
    expect(args.client.views.update).toHaveBeenCalledWith(
      expect.objectContaining({ view_id: "V_TEST", hash: "test-hash" }),
    );
    const next = updatedView(args);
    expect(inputBlockIds(next)).toEqual([
      "perm:google:calendar-edit/where",
      "permplaces:google:calendar-edit/where",
      "perm:google:calendar-edit/minRole",
    ]);
    expect(JSON.parse(next.private_metadata ?? "")).toEqual({
      provider: "google",
      opened: {},
      open: "google:calendar-edit",
      pending: {
        "google:calendar/where": { useDefault: true },
        "google:calendar/minRole": { value: "admin" },
      },
    });
  });

  it("closes the open feature when its own button is clicked", async () => {
    const args = toggleArgs("google:calendar", modalView({ open: "google:calendar" }));
    args.client.views.update.mockResolvedValue({ ok: true });

    await actionHandler(ACTION_CONNECTION_PERMISSIONS_TOGGLE)(args);

    const next = updatedView(args);
    expect(inputBlockIds(next)).toEqual([]);
    expect(JSON.parse(next.private_metadata ?? "")).toMatchObject({ open: null });
  });

  it("logs a hash conflict at debug level, not as an error", async () => {
    const debug = vi.spyOn(logger, "debug").mockImplementation(() => {});
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const args = toggleArgs("google:calendar-edit", modalView({ open: null }));
    args.client.views.update.mockRejectedValue(slackError("hash_conflict"));

    await actionHandler(ACTION_CONNECTION_PERMISSIONS_TOGGLE)(args);

    expect(debug).toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("logs any other update failure as an error", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => {});
    const args = toggleArgs("google:calendar-edit", modalView({ open: null }));
    args.client.views.update.mockRejectedValue(new Error("boom"));

    await actionHandler(ACTION_CONNECTION_PERMISSIONS_TOGGLE)(args);

    expect(error).toHaveBeenCalledWith(
      "Error toggling a feature in the connection permissions modal: boom",
    );
  });

  it("updates nothing when the view's metadata is unreadable", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const view = createViewSubmitArgs({ privateMetadata: "not json" }).view;
    const args = toggleArgs("google:calendar", view);

    await actionHandler(ACTION_CONNECTION_PERMISSIONS_TOGGLE)(args);

    expect(args.ack).toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    expect(args.client.views.update).not.toHaveBeenCalled();
  });

  it("updates nothing when the provider is no longer registered", async () => {
    deps.getProvider.mockReturnValue(undefined);
    const args = toggleArgs("google:calendar", modalView({ open: null }));

    await actionHandler(ACTION_CONNECTION_PERMISSIONS_TOGGLE)(args);

    expect(args.ack).toHaveBeenCalled();
    expect(args.client.views.update).not.toHaveBeenCalled();
  });

  it("updates nothing when the click carries no view", async () => {
    const args = createBlockActionArgs({
      value: "google:calendar",
      actionId: ACTION_CONNECTION_PERMISSIONS_TOGGLE,
      userId: "U_ADMIN",
    });

    await actionHandler(ACTION_CONNECTION_PERMISSIONS_TOGGLE)(args);

    expect(args.ack).toHaveBeenCalled();
    expect(args.client.views.update).not.toHaveBeenCalled();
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
    const args = submitArgs({
      where: CUSTOM,
      ticked: ["channel"],
      role: "system",
      privateMetadata: JSON.stringify({
        provider: "google",
        opened: {},
        open: "google:calendar-edit",
      }),
    });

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

  it("saves pending edits of a hidden feature along with the open feature's inputs", async () => {
    const editWhere = wherePick(CUSTOM, ["channel"]);
    const view = modalView({
      open: "google:calendar-edit",
      pending: { "google:calendar/minRole": { value: "dev" } },
      values: {
        "perm:google:calendar-edit/where": editWhere.radio,
        "permplaces:google:calendar-edit/where": editWhere.places,
        "perm:google:calendar-edit/minRole": rolePick(USE_DEFAULT),
      },
    });
    const args = createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTION_PERMISSIONS,
      privateMetadata: view.private_metadata,
      blocks: view.blocks,
      values: view.state.values,
      userId: "U_ADMIN",
    });

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [
        { id: "google:calendar/minRole", value: "dev" },
        { id: "google:calendar-edit/where", value: ["dm", "channel"] },
      ],
      "U_ADMIN",
    );
  });

  it("leaves a never-shown feature's stored value unchanged", async () => {
    const stored = { "google:calendar-edit/minRole": "admin" };
    deps.loadPermissionValues.mockResolvedValue({
      "google:calendar-edit/minRole": { value: "admin" },
    });
    const calendarWhere = wherePick(USE_DEFAULT);
    const view = modalView({
      open: "google:calendar",
      stored,
      values: {
        "perm:google:calendar/where": calendarWhere.radio,
        "permplaces:google:calendar/where": calendarWhere.places,
        "perm:google:calendar/minRole": rolePick("dev"),
      },
    });
    const args = createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTION_PERMISSIONS,
      privateMetadata: view.private_metadata,
      blocks: view.blocks,
      values: view.state.values,
      userId: "U_ADMIN",
    });

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [{ id: "google:calendar/minRole", value: "dev" }],
      "U_ADMIN",
    );
  });

  it("acks and saves nothing when a hidden feature's pending value is invalid and no input is shown", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const view = modalView({
      open: null,
      pending: { "google:calendar/minRole": { value: "system" } },
    });
    expect(inputBlockIds(view)).toEqual([]);
    const args = createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTION_PERMISSIONS,
      privateMetadata: view.private_metadata,
      blocks: view.blocks,
      userId: "U_ADMIN",
    });

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(args.ack).toHaveBeenCalledWith();
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});
