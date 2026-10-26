import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { SectionBlock } from "@slack/types";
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
import { CALLBACK_CONNECTION_PERMISSIONS, USE_DEFAULT } from "../connectionPermissionsModal.js";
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
    defaultWhere: "anywhere",
  },
  {
    id: "google:calendar-edit",
    provider: "google",
    ownerPlugin: "google",
    key: "calendar-edit",
    label: "Calendar edit",
    scopes: ["ce"],
    defaultWhere: "private",
  },
];

function wherePermission(feature: RegisteredFeature): RegisteredPermission {
  return {
    id: `${feature.id}/where`,
    builtIn: true,
    ownerPlugin: "google",
    label: "Where it can be used",
    featureIds: [feature.id],
    type: "conversation",
    defaultValue: feature.defaultWhere,
  };
}

const sharedRole: RegisteredPermission = {
  id: "google:min-role",
  builtIn: false,
  ownerPlugin: "google",
  label: "Minimum role",
  featureIds: ["google:calendar", "google:calendar-edit"],
  type: "role",
  defaultValue: "member",
};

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
  "perm:google:min-role",
  "perm:google:calendar-edit/where",
].map((blockId) => ({
  type: "input",
  block_id: blockId,
  label: { type: "plain_text", text: blockId },
  element: { type: "static_select", action_id: "value" },
}));

function submitArgs(whereValue: string, blocks: typeof SUBMITTED_BLOCKS = SUBMITTED_BLOCKS) {
  return createViewSubmitArgs({
    callbackId: CALLBACK_CONNECTION_PERMISSIONS,
    privateMetadata: OPENED_EMPTY,
    userId: "U_ADMIN",
    blocks,
    values: {
      "perm:google:calendar-edit/where": {
        value: {
          type: "static_select",
          selected_option: { value: whereValue, text: { type: "plain_text", text: whereValue } },
        },
      },
    },
  });
}

beforeEach(() => {
  app = createSlackAppMock();
  deps = {
    isAdmin: vi.fn<typeof isAdmin>().mockResolvedValue(true),
    getProvider: vi.fn<typeof getProvider>().mockReturnValue(provider),
    listFeatures: vi.fn<typeof listFeatures>().mockReturnValue(features),
    permissionsForFeature: vi.fn<typeof permissionsForFeature>().mockImplementation((id) => {
      const feature = features.find((entry) => entry.id === id);
      return feature ? [wherePermission(feature), sharedRole] : [];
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
      "perm:google:min-role",
      "perm:google:calendar-edit/where",
    ]);
    const sectionTexts = view.blocks
      .filter((block): block is SectionBlock => block.type === "section")
      .flatMap((block) => (block.text ? [block.text.text] : []));
    expect(sectionTexts).toContain("*Calendar*");
    expect(sectionTexts).toContain("*Calendar edit*");
  });
});

describe("permissions modal submission", () => {
  it("refuses a non-admin and stores nothing", async () => {
    deps.isAdmin.mockResolvedValue(false);
    const args = submitArgs("dm");

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar/where": t("connections.permissions.not_admin") },
    });
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("reports an invalid value and stores nothing", async () => {
    const args = submitArgs("nowhere");

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar-edit/where": t("connections.permissions.invalid_value") },
    });
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("acks without saving when nothing changed", async () => {
    const args = submitArgs(USE_DEFAULT);

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith();
    expect(deps.savePermissionChanges).not.toHaveBeenCalled();
  });

  it("saves a changed value and refreshes the Home view", async () => {
    const args = submitArgs("dm");

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [{ id: "google:calendar-edit/where", value: "dm" }],
      "U_ADMIN",
    );
    expect(args.ack).toHaveBeenCalledWith();
    expect(deps.publishHomeView).toHaveBeenCalledWith(args.client, "U_ADMIN");
  });

  it("reports a failed save", async () => {
    deps.savePermissionChanges.mockResolvedValue(false);
    const args = submitArgs("dm");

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
    const args = submitArgs("dm");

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
    const args = submitArgs("dm");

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
    const args = submitArgs("dm");

    await viewHandler()(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { "perm:google:calendar/where": t("connections.permissions.not_admin") },
    });
  });

  it("acks plainly when the submitted view has no input to attach a failure to", async () => {
    deps.isAdmin.mockResolvedValue(false);
    const args = submitArgs("dm", []);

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
      defaultWhere: "private",
    };
    const withDocs = [docs, ...features];
    deps.listFeatures.mockReturnValue(withDocs);
    deps.permissionsForFeature.mockImplementation((id) => {
      const feature = withDocs.find((entry) => entry.id === id);
      return feature ? [wherePermission(feature)] : [];
    });
    // Another admin stored a Docs value after this modal opened with it unset.
    deps.loadPermissionValues.mockResolvedValue({ "google:docs/where": { value: "anywhere" } });
    const args = createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTION_PERMISSIONS,
      privateMetadata: OPENED_EMPTY,
      userId: "U_ADMIN",
      values: {
        "perm:google:docs/where": {
          value: {
            type: "static_select",
            selected_option: { value: USE_DEFAULT, text: { type: "plain_text", text: "Default" } },
          },
        },
        "perm:google:calendar/where": {
          value: {
            type: "static_select",
            selected_option: { value: "dm", text: { type: "plain_text", text: "dm" } },
          },
        },
      },
    });

    await viewHandler()(args);

    expect(deps.savePermissionChanges).toHaveBeenCalledWith(
      [{ id: "google:calendar/where", value: "dm" }],
      "U_ADMIN",
    );
    expect(args.ack).toHaveBeenCalledWith();
  });
});
