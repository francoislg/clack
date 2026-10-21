import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewStateValue } from "@slack/bolt";
import type { InputBlock, ModalView } from "@slack/types";
import { t } from "../../i18n/t.js";
import type { RegisteredFeature, RegisteredProvider } from "../../connections/registry.js";
import type { ConnectionGrant } from "../../connections/store.js";
import {
  createBlockActionArgs,
  createSlackAppMock,
  createViewSubmitArgs,
  type MockSlackApp,
} from "../testBoltApp.js";
import {
  ACTION_CONNECTIONS_ADD_FEATURES,
  ACTION_CONNECTIONS_DISCONNECT,
  ACTION_CONNECTIONS_RECONNECT,
} from "../homeTab.js";
import {
  ACTION_CONNECTIONS_FEATURES_INPUT,
  ACTION_CONNECTIONS_GET_LINK,
  ACTION_CONNECTIONS_URL_INPUT,
  BLOCK_CONNECTIONS_FEATURES,
  BLOCK_CONNECTIONS_URL,
  CALLBACK_CONNECTIONS_SUBMIT,
  registerConnectionHandlers,
} from "./connections.js";

const mocks = vi.hoisted(() => ({
  getProvider: vi.fn<typeof import("../../connections/registry.js").getProvider>(),
  listFeatures: vi.fn<typeof import("../../connections/registry.js").listFeatures>(),
  getConnection: vi.fn<typeof import("../../connections/store.js").getConnection>(),
  startConnect: vi.fn<typeof import("../../connections/oauth.js").startConnect>(),
  completeConnect: vi.fn<typeof import("../../connections/oauth.js").completeConnect>(),
  parseRedirect: vi.fn<typeof import("../../connections/oauth.js").parseRedirect>(),
  revokeConnection: vi.fn<typeof import("../../connections/oauth.js").revokeConnection>(),
  publishHomeView: vi.fn<typeof import("./homeTab.js").publishHomeView>(),
}));

vi.mock("../../connections/registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/registry.js")>()),
  getProvider: mocks.getProvider,
  listFeatures: mocks.listFeatures,
}));
vi.mock("../../connections/store.js", () => ({ getConnection: mocks.getConnection }));
vi.mock("../../connections/oauth.js", () => ({
  startConnect: mocks.startConnect,
  completeConnect: mocks.completeConnect,
  parseRedirect: mocks.parseRedirect,
  revokeConnection: mocks.revokeConnection,
}));
vi.mock("./homeTab.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./homeTab.js")>()),
  publishHomeView: mocks.publishHomeView,
}));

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
    account: { emailClaim: "email", require: [] },
    apiHosts: ["api.example.com"],
  },
};

const features: RegisteredFeature[] = [
  {
    id: "google:drive",
    provider: "google",
    ownerPlugin: "google",
    key: "drive",
    label: "Drive",
    scopes: ["d"],
  },
  {
    id: "google:mail",
    provider: "google",
    ownerPlugin: "google",
    key: "mail",
    label: "Mail",
    scopes: ["m"],
  },
];

function grant(userId: string, overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
  return {
    userId,
    provider: "google",
    account: `${userId}@example.com`,
    scopes: ["openid", "d"],
    features: ["google:drive"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-10-01T00:00:00.000Z",
    secret: { iv: "iv", ciphertext: "c", tag: "t" },
    ...overrides,
  };
}

let app: MockSlackApp;

function actionHandler(id: string) {
  const handler = app.action.mock.calls.find(([constraint]) => constraint === id)?.[1];
  if (!handler) throw new Error(`no action handler registered for "${id}"`);
  return handler;
}

function viewHandler(id: string) {
  const handler = app.view.mock.calls.find(([constraint]) => constraint === id)?.[1];
  if (!handler) throw new Error(`no view handler registered for "${id}"`);
  return handler;
}

function openedModal(args: ReturnType<typeof createBlockActionArgs>): ModalView {
  const view = args.client.views.open.mock.calls[0]?.[0]?.view;
  if (!view || view.type !== "modal") throw new Error("no modal opened");
  return view;
}

function isInputBlock(block: ModalView["blocks"][number]): block is InputBlock {
  return block.type === "input";
}

function checkboxInitialValues(view: ModalView): string[] {
  const block = view.blocks.find((b) => b.block_id === BLOCK_CONNECTIONS_FEATURES);
  if (!block || !isInputBlock(block) || block.element.type !== "checkboxes") return [];
  return (block.element.initial_options ?? []).flatMap((o) => (o.value ? [o.value] : []));
}

function checkboxValues(view: ModalView): string[] {
  const block = view.blocks.find((b) => b.block_id === BLOCK_CONNECTIONS_FEATURES);
  if (!block || !isInputBlock(block) || block.element.type !== "checkboxes") return [];
  return block.element.options.flatMap((o) => (o.value ? [o.value] : []));
}

function urlInput(value: string): ViewStateValue {
  return { type: "plain_text_input", value };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getProvider.mockImplementation((key) => (key === "google" ? provider : undefined));
  mocks.listFeatures.mockImplementation((key) => (key === "google" ? features : []));
  mocks.getConnection.mockResolvedValue(null);
  mocks.startConnect.mockResolvedValue({ url: "https://accounts.example.com/auth?state=s" });
  mocks.parseRedirect.mockReturnValue({ code: "c", state: "s" });
  mocks.revokeConnection.mockResolvedValue(undefined);
  mocks.publishHomeView.mockResolvedValue(undefined);
  app = createSlackAppMock();
  registerConnectionHandlers(app);
});

describe("connect modal", () => {
  it("opens with the granted features pre-checked for Add features", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A"));
    const args = createBlockActionArgs({
      actionId: ACTION_CONNECTIONS_ADD_FEATURES,
      value: "google",
      userId: "U_A",
      triggerId: "trig-9",
    });

    await actionHandler(ACTION_CONNECTIONS_ADD_FEATURES)(args);

    expect(mocks.getConnection).toHaveBeenCalledWith("U_A", "google");
    expect(args.client.views.open).toHaveBeenCalledWith(
      expect.objectContaining({ trigger_id: "trig-9" }),
    );
    const view = openedModal(args);
    expect(view.callback_id).toBe(CALLBACK_CONNECTIONS_SUBMIT);
    expect(view.private_metadata).toBe("google");
    expect(checkboxValues(view)).toEqual(["google:drive", "google:mail"]);
    expect(checkboxInitialValues(view)).toEqual(["google:drive"]);
    expect(view.blocks.some((b) => b.block_id === BLOCK_CONNECTIONS_URL)).toBe(true);
  });

  it("opens with the feature checkboxes and URL input for Reconnect", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A", { status: "expired" }));
    const args = createBlockActionArgs({
      actionId: ACTION_CONNECTIONS_RECONNECT,
      value: "google",
      userId: "U_A",
    });

    await actionHandler(ACTION_CONNECTIONS_RECONNECT)(args);

    const view = openedModal(args);
    expect(checkboxValues(view)).toEqual(["google:drive", "google:mail"]);
    expect(view.blocks.some((b) => b.block_id === BLOCK_CONNECTIONS_URL)).toBe(true);
  });

  it("builds the consent link for the clicking user with the selected features", async () => {
    const args = createBlockActionArgs({
      actionId: ACTION_CONNECTIONS_GET_LINK,
      value: "google",
      userId: "U_B",
    });
    args.body.view = createViewSubmitArgs({
      privateMetadata: "google",
      values: {
        [BLOCK_CONNECTIONS_FEATURES]: {
          [ACTION_CONNECTIONS_FEATURES_INPUT]: {
            type: "checkboxes",
            selected_options: [
              { text: { type: "plain_text", text: "Mail" }, value: "google:mail" },
              { text: { type: "plain_text", text: "Evil" }, value: "other:evil" },
            ],
          },
        },
      },
    }).view;

    await actionHandler(ACTION_CONNECTIONS_GET_LINK)(args);

    expect(mocks.startConnect).toHaveBeenCalledWith("U_B", "google", ["google:mail"]);
    expect(args.client.views.update).toHaveBeenCalledWith(
      expect.objectContaining({ view_id: "V_TEST" }),
    );
    const update = args.client.views.update.mock.calls[0]?.[0];
    const view = update?.view;
    if (!view || view.type !== "modal") throw new Error("no modal update");
    expect(view.private_metadata).toBe("google");
    expect(checkboxInitialValues(view)).toEqual(["google:mail"]);
    expect(JSON.stringify(view.blocks)).toContain("https://accounts.example.com/auth?state=s");
  });
  it("shows the link-failed notice when building the consent link fails", async () => {
    mocks.startConnect.mockRejectedValue(new Error("missing client id"));
    const args = createBlockActionArgs({
      actionId: ACTION_CONNECTIONS_GET_LINK,
      value: "google",
      userId: "U_B",
    });
    args.body.view = createViewSubmitArgs({ privateMetadata: "google" }).view;

    await actionHandler(ACTION_CONNECTIONS_GET_LINK)(args);

    const view = args.client.views.update.mock.calls[0]?.[0]?.view;
    if (!view || view.type !== "modal") throw new Error("no modal update");
    expect(JSON.stringify(view.blocks)).toContain(t("connections.modal.link_failed"));
    expect(JSON.stringify(view.blocks)).not.toContain("accounts.example.com");
  });
});

describe("connect submission", () => {
  const PASTED = "http://127.0.0.1/?code=c&state=s";

  function submitArgs(userId: string, pasted = PASTED) {
    return createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTIONS_SUBMIT,
      privateMetadata: "google",
      userId,
      values: {
        [BLOCK_CONNECTIONS_URL]: {
          [ACTION_CONNECTIONS_URL_INPUT]: urlInput(pasted),
        },
      },
    });
  }

  function updatedModal(args: ReturnType<typeof submitArgs>): ModalView {
    expect(args.client.views.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ view_id: "V_TEST" }),
    );
    const view = args.client.views.update.mock.calls.at(-1)?.[0]?.view;
    if (!view || view.type !== "modal") throw new Error("no modal update");
    return view;
  }

  function ackedModal(args: ReturnType<typeof submitArgs>): ModalView {
    const response = args.ack.mock.calls[0]?.[0];
    if (!response || response.response_action !== "update") throw new Error("no update ack");
    const view = response.view;
    if (view.type !== "modal") throw new Error("ack view is not a modal");
    return view;
  }

  it("acks with a Connecting modal before completing the connect", async () => {
    const args = submitArgs("U_A");
    let acksBeforeConnect = 0;
    mocks.completeConnect.mockImplementation(async () => {
      acksBeforeConnect = args.ack.mock.calls.length;
      return { ok: true, grant: grant("U_A") };
    });

    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);

    expect(acksBeforeConnect).toBe(1);
    expect(mocks.parseRedirect).toHaveBeenCalledWith(PASTED);
    const view = ackedModal(args);
    expect(view.submit).toBeUndefined();
    expect(view.private_metadata).toBe("google");
    expect(JSON.stringify(view.blocks)).toContain(
      t("connections.modal.connecting", { provider: "Google" }),
    );
    expect(view.blocks.some((b) => b.block_id === BLOCK_CONNECTIONS_URL)).toBe(false);
  });

  it("shows the connected state and refreshes the submitter's Home Tab", async () => {
    mocks.completeConnect.mockResolvedValue({ ok: true, grant: grant("U_A") });
    const args = submitArgs("U_A");

    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);

    expect(mocks.completeConnect).toHaveBeenCalledWith("U_A", PASTED);
    const view = updatedModal(args);
    expect(view.submit).toBeUndefined();
    expect(view.close).toEqual({ type: "plain_text", text: t("common.close") });
    expect(JSON.stringify(view.blocks)).toContain(
      t("connections.modal.connected", { provider: "Google", account: "U_A@example.com" }),
    );
    expect(mocks.publishHomeView).toHaveBeenCalledWith(args.client, "U_A");
  });

  it("returns the input error synchronously for text that is not a redirect", async () => {
    mocks.parseRedirect.mockReturnValue(null);
    const args = submitArgs("U_A", "not a url");

    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);

    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { [BLOCK_CONNECTIONS_URL]: t("connections.errors.not_redirect") },
    });
    expect(mocks.completeConnect).not.toHaveBeenCalled();
    expect(args.client.views.update).not.toHaveBeenCalled();
  });

  it("puts the input modal back with the localized error when the connect fails", async () => {
    mocks.completeConnect.mockResolvedValue({ ok: false, reason: "expired_state" });
    const args = submitArgs("U_A");

    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);

    const view = updatedModal(args);
    expect(view.private_metadata).toBe("google");
    expect(JSON.stringify(view.blocks)).toContain(t("connections.errors.expired_state"));
    const input = view.blocks.find((b) => b.block_id === BLOCK_CONNECTIONS_URL);
    if (!input || !isInputBlock(input) || input.element.type !== "plain_text_input") {
      throw new Error("no URL input");
    }
    expect(input.element.initial_value).toBe(PASTED);
    expect(mocks.publishHomeView).not.toHaveBeenCalled();
  });

  it("puts the input modal back with the generic error when the connect throws", async () => {
    mocks.completeConnect.mockRejectedValue(new Error("store frozen"));
    const args = submitArgs("U_A");

    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);

    const view = updatedModal(args);
    expect(JSON.stringify(view.blocks)).toContain(t("connections.errors.failed"));
    expect(view.blocks.some((b) => b.block_id === BLOCK_CONNECTIONS_URL)).toBe(true);
    expect(mocks.publishHomeView).not.toHaveBeenCalled();
  });
});

describe("disconnect", () => {
  it("revokes only the clicking user's connection", async () => {
    const args = createBlockActionArgs({
      actionId: ACTION_CONNECTIONS_DISCONNECT,
      value: "google",
      userId: "U_B",
    });

    await actionHandler(ACTION_CONNECTIONS_DISCONNECT)(args);

    expect(mocks.revokeConnection).toHaveBeenCalledTimes(1);
    expect(mocks.revokeConnection).toHaveBeenCalledWith("U_B", "google");
    expect(mocks.revokeConnection).not.toHaveBeenCalledWith("U_A", expect.anything());
    expect(mocks.publishHomeView).toHaveBeenCalledWith(args.client, "U_B");
  });
});
