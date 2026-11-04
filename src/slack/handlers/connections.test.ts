import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewStateValue } from "@slack/bolt";
import type { ActionsBlock, Button, InputBlock, ModalView } from "@slack/types";
import { t } from "../../i18n/t.js";
import type * as registryModule from "../../connections/registry.js";
import type * as storeModule from "../../connections/store.js";
import type * as tokensModule from "../../connections/tokens.js";
import type * as oauthModule from "../../connections/oauth.js";
import type * as privateTranscriptsModule from "../../connections/privateTranscripts.js";
import type * as homeTabHandlersModule from "./homeTab.js";
import {
  createBlockActionArgs,
  createSlackAppMock,
  createViewSubmitArgs,
  type MockSlackApp,
} from "../testBoltApp.js";
import { createSlackClientMock, type MockSlackClient } from "../testSlackClient.js";
import { deferred } from "../../testDeferred.js";
import {
  ACTION_CONNECTIONS_CONNECT,
  ACTION_CONNECTIONS_EDIT,
  ACTION_CONNECTIONS_RECONNECT,
} from "../homeTab.js";
import {
  ACTION_CONNECTIONS_FEATURES_INPUT,
  ACTION_CONNECTIONS_MODAL_DISCONNECT,
  ACTION_CONNECTIONS_OPEN_CONSENT,
  ACTION_CONNECTIONS_URL_INPUT,
  BLOCK_CONNECTIONS_FEATURES,
  BLOCK_CONNECTIONS_URL,
  CALLBACK_CONNECTIONS_SUBMIT,
  registerConnectionHandlers,
} from "./connections.js";

const mocks = vi.hoisted(() => ({
  getProvider: vi.fn<typeof registryModule.getProvider>(),
  listFeatures: vi.fn<typeof registryModule.listFeatures>(),
  getConnection: vi.fn<typeof storeModule.getConnection>(),
  setConnectionFeatures: vi.fn<typeof storeModule.setConnectionFeatures>(),
  forgetAccessToken: vi.fn<typeof tokensModule.forgetAccessToken>(),
  startConnect: vi.fn<typeof oauthModule.startConnect>(),
  completeConnect: vi.fn<typeof oauthModule.completeConnect>(),
  parseRedirect: vi.fn<typeof oauthModule.parseRedirect>(),
  revokeConnection: vi.fn<typeof oauthModule.revokeConnection>(),
  setRelayCompletionListener: vi.fn<typeof oauthModule.setRelayCompletionListener>(),
  publishHomeView: vi.fn<typeof homeTabHandlersModule.publishHomeView>(),
  purgePrivateConversations: vi.fn<typeof privateTranscriptsModule.purgePrivateConversations>(),
}));

vi.mock("../../connections/registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof registryModule>()),
  getProvider: mocks.getProvider,
  listFeatures: mocks.listFeatures,
}));
vi.mock("../../connections/store.js", () => ({
  getConnection: mocks.getConnection,
  setConnectionFeatures: mocks.setConnectionFeatures,
}));
vi.mock("../../connections/tokens.js", () => ({ forgetAccessToken: mocks.forgetAccessToken }));
vi.mock("../../connections/oauth.js", () => ({
  startConnect: mocks.startConnect,
  completeConnect: mocks.completeConnect,
  parseRedirect: mocks.parseRedirect,
  revokeConnection: mocks.revokeConnection,
  setRelayCompletionListener: mocks.setRelayCompletionListener,
}));
vi.mock("../../connections/privateTranscripts.js", () => ({
  purgePrivateConversations: mocks.purgePrivateConversations,
}));
vi.mock("./homeTab.js", async (importOriginal) => ({
  ...(await importOriginal<typeof homeTabHandlersModule>()),
  publishHomeView: mocks.publishHomeView,
}));

const provider: registryModule.RegisteredProvider = {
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

const base = {
  provider: "google",
  ownerPlugin: "google",
  defaultWhere: ["dm", "group", "channel"],
  defaultMinRole: "member",
} satisfies Partial<registryModule.RegisteredFeature>;
const features: registryModule.RegisteredFeature[] = [
  { ...base, id: "google:drive", key: "drive", label: "Drive", scopes: ["d"] },
  { ...base, id: "google:mail", key: "mail", label: "Mail", scopes: ["m"] },
];
const BOTH = { features: ["google:drive", "google:mail"] };
const CONSENT_URL = "https://accounts.example.com/auth?state=s";
const HINT_KEYS = [
  "connections.modal.relay_hint",
  "connections.modal.relay_unavailable",
  "connections.modal.consent_hint",
] as const;

type Mode = "consent" | "save" | "none";
type Grant = storeModule.ConnectionGrant;

function grant(userId: string, overrides: Partial<Grant> = {}): Grant {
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
let client: MockSlackClient;

type ViewsOpenResponse = Awaited<ReturnType<MockSlackClient["views"]["open"]>>;
type ViewsUpdateResponse = Awaited<ReturnType<MockSlackClient["views"]["update"]>>;
const OPENED_VIEW_ID = "V_OPENED";
const UPDATED_VIEW_ID = "V_UPDATED";

function programViews(target: MockSlackClient): void {
  const opened: ViewsOpenResponse = { ok: true, view: { id: OPENED_VIEW_ID } };
  const updated: ViewsUpdateResponse = { ok: true, view: { id: UPDATED_VIEW_ID } };
  target.views.open.mockResolvedValue(opened);
  target.views.update.mockResolvedValue(updated);
}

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

function meta(mode: Mode): string {
  return JSON.stringify({ provider: "google", mode });
}

function metaOf(view: ModalView): unknown {
  return JSON.parse(view.private_metadata ?? "");
}

function openedModal(args: ReturnType<typeof createBlockActionArgs>): ModalView {
  const view = args.client.views.open.mock.calls[0]?.[0]?.view;
  if (!view || view.type !== "modal") throw new Error("no modal opened");
  return view;
}

function updatedModal(args: { client: ReturnType<typeof createBlockActionArgs>["client"] }) {
  const view = args.client.views.update.mock.calls.at(-1)?.[0]?.view;
  if (!view || view.type !== "modal") throw new Error("no modal update");
  return view;
}

function isInputBlock(block: ModalView["blocks"][number]): block is InputBlock {
  return block.type === "input";
}

function checkboxes(view: ModalView) {
  const block = view.blocks.find((b) => b.block_id === BLOCK_CONNECTIONS_FEATURES);
  if (!block || !isInputBlock(block) || block.element.type !== "checkboxes") {
    return { all: [], initial: [] };
  }
  const values = (options: { value?: string }[]) => options.flatMap((o) => o.value ?? []);
  return {
    all: values(block.element.options),
    initial: values(block.element.initial_options ?? []),
  };
}

function hasUrlInput(view: ModalView): boolean {
  return view.blocks.some((b) => b.block_id === BLOCK_CONNECTIONS_URL);
}

function isActionsBlock(block: ModalView["blocks"][number]): block is ActionsBlock {
  return block.type === "actions";
}

function blocksText(view: ModalView): string {
  return JSON.stringify(view.blocks);
}

function button(view: ModalView, actionId: string): Button | undefined {
  return view.blocks
    .flatMap((block) => (isActionsBlock(block) ? block.elements : []))
    .find(
      (element): element is Button => element.type === "button" && element.action_id === actionId,
    );
}

function disconnectButton(view: ModalView): Button | undefined {
  return button(view, ACTION_CONNECTIONS_MODAL_DISCONNECT);
}

function consentButton(view: ModalView): Button | undefined {
  return button(view, ACTION_CONNECTIONS_OPEN_CONSENT);
}

function removalNote(name: string): string {
  return t("connections.modal.removal_note", { features: name, provider: "Google" });
}

function urlInput(value: string): ViewStateValue {
  return { type: "plain_text_input", value };
}

function featureValues(selected: string[]) {
  const selected_options = selected.map((value) => ({
    text: { type: "plain_text" as const, text: value },
    value,
  }));
  return {
    [BLOCK_CONNECTIONS_FEATURES]: {
      [ACTION_CONNECTIONS_FEATURES_INPUT]: { type: "checkboxes", selected_options },
    },
  };
}

/** Block-action args from inside a connect modal with the given mode and ticked features. */
function modalActionArgs(actionId: string, userId: string, mode: Mode, selected: string[] = []) {
  const args = createBlockActionArgs({ actionId, value: "google", userId, client });
  const values = featureValues(selected);
  args.body.view = createViewSubmitArgs({ privateMetadata: meta(mode), values, client }).view;
  return args;
}

async function openWith(actionId: string, userId = "U_A") {
  const args = createBlockActionArgs({
    actionId,
    value: "google",
    userId,
    triggerId: "trig-9",
    client,
  });
  await actionHandler(actionId)(args);
  return { args, view: openedModal(args) };
}

/** Ticks `selected` in an open connect modal. */
async function selectFeatures(selected: string[], userId = "U_A") {
  const args = modalActionArgs(ACTION_CONNECTIONS_FEATURES_INPUT, userId, "none", selected);
  await actionHandler(ACTION_CONNECTIONS_FEATURES_INPUT)(args);
  return { args, view: updatedModal(args) };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getProvider.mockImplementation((key) => (key === "google" ? provider : undefined));
  mocks.listFeatures.mockImplementation((key) => (key === "google" ? features : []));
  mocks.getConnection.mockResolvedValue(null);
  mocks.setConnectionFeatures.mockResolvedValue(true);
  mocks.startConnect.mockResolvedValue({ url: CONSENT_URL, relay: "none" });
  mocks.parseRedirect.mockReturnValue({ code: "c", state: "s" });
  mocks.revokeConnection.mockResolvedValue(undefined);
  mocks.publishHomeView.mockResolvedValue(undefined);
  mocks.purgePrivateConversations.mockResolvedValue(0);
  client = createSlackClientMock();
  programViews(client);
  app = createSlackAppMock();
  programViews(app.client);
  registerConnectionHandlers(app);
});

describe("connect modal", () => {
  it("opens Edit on an active grant with no change pending", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A"));
    const { args, view } = await openWith(ACTION_CONNECTIONS_EDIT);
    expect(mocks.getConnection).toHaveBeenCalledWith("U_A", "google");
    expect(args.client.views.open.mock.calls[0]?.[0]).toMatchObject({ trigger_id: "trig-9" });
    expect(view.callback_id).toBe(CALLBACK_CONNECTIONS_SUBMIT);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "none" });
    expect(view.title.text).toBe(t("connections.modal.edit_title"));
    expect(view.submit).toBeUndefined();
    expect(checkboxes(view)).toEqual({ all: BOTH.features, initial: ["google:drive"] });
    expect(blocksText(view)).toContain(t("connections.modal.no_change"));
    expect(hasUrlInput(view)).toBe(false);
    expect(consentButton(view)).toBeUndefined();
    expect(mocks.startConnect).not.toHaveBeenCalled();
    const disconnect = disconnectButton(view);
    expect(disconnect?.style).toBe("danger");
    expect(disconnect?.confirm).toBeDefined();
  });

  it("opens Reconnect on an expired grant in consent mode with Disconnect", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A", { status: "expired" }));
    const { view } = await openWith(ACTION_CONNECTIONS_RECONNECT);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "consent" });
    expect(view.title.text).toBe(t("connections.modal.edit_title"));
    expect(checkboxes(view).initial).toEqual(["google:drive"]);
    expect(mocks.startConnect).toHaveBeenCalledWith("U_A", "google", ["google:drive"]);
    expect(consentButton(view)?.url).toBe(CONSENT_URL);
    expect(hasUrlInput(view)).toBe(true);
    expect(disconnectButton(view)).toBeDefined();
  });

  it("opens Edit with no declared features in no-change mode with Disconnect only", async () => {
    mocks.listFeatures.mockReturnValue([]);
    mocks.getConnection.mockResolvedValue(grant("U_A", { features: [] }));
    const { view } = await openWith(ACTION_CONNECTIONS_EDIT);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "none" });
    expect(view.submit).toBeUndefined();
    expect(view.blocks.some((b) => b.block_id === BLOCK_CONNECTIONS_FEATURES)).toBe(false);
    expect(hasUrlInput(view)).toBe(false);
    expect(disconnectButton(view)).toBeDefined();
  });

  it("opens Connect with no grant with a consent button and without Disconnect", async () => {
    const { view } = await openWith(ACTION_CONNECTIONS_CONNECT);
    expect(view.title.text).toBe(t("connections.modal.title"));
    expect(metaOf(view)).toEqual({ provider: "google", mode: "consent" });
    expect(mocks.startConnect).toHaveBeenCalledWith("U_A", "google", []);
    expect(consentButton(view)?.url).toBe(CONSENT_URL);
    expect(blocksText(view)).toContain(t("connections.modal.consent_hint"));
    expect(disconnectButton(view)).toBeUndefined();
  });

  it("offers one checkbox per feature, including a feature declaring children", async () => {
    const acme: registryModule.RegisteredFeature = {
      ...base,
      id: "google:acme",
      key: "acme",
      label: "Acme",
      scopes: ["a"],
      children: {
        mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
        mcpQueryParam: "tools",
      },
    };
    mocks.listFeatures.mockReturnValue([acme]);
    const { view } = await openWith(ACTION_CONNECTIONS_CONNECT);
    expect(checkboxes(view).all).toEqual(["google:acme"]);
    expect(blocksText(view)).not.toContain("orgs");
    expect(blocksText(view)).not.toContain("licences");
  });

  it("switches to consent with a fresh consent button when a feature is added", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A"));
    const { args, view } = await selectFeatures(BOTH.features);
    expect(args.client.views.update).toHaveBeenCalledWith(
      expect.objectContaining({ view_id: "V_TEST" }),
    );
    expect(args.client.views.update.mock.calls[0]?.[0]).not.toHaveProperty("hash");
    expect(metaOf(view)).toEqual({ provider: "google", mode: "consent" });
    expect(mocks.startConnect).toHaveBeenCalledWith("U_A", "google", BOTH.features);
    expect(consentButton(view)?.url).toBe(CONSENT_URL);
    expect(hasUrlInput(view)).toBe(true);
    expect(blocksText(view)).not.toContain(removalNote("Drive"));
    expect(blocksText(view)).not.toContain(removalNote("Mail"));
  });

  it("switches to save with a removal note when a feature is unticked", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A", BOTH));
    const { view } = await selectFeatures(["google:drive"]);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "save" });
    expect(view.submit?.text).toBe(t("connections.modal.save"));
    expect(blocksText(view)).toContain(removalNote("Mail"));
    expect(hasUrlInput(view)).toBe(false);
    expect(consentButton(view)).toBeUndefined();
    expect(mocks.startConnect).not.toHaveBeenCalled();
  });

  it("stays in consent with a removal note when a feature is swapped", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A"));
    const { view } = await selectFeatures(["google:mail"]);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "consent" });
    expect(blocksText(view)).toContain(removalNote("Drive"));
    expect(hasUrlInput(view)).toBe(true);
  });

  it("explains an empty selection on an active grant", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A"));
    const { view } = await selectFeatures([]);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "none" });
    expect(view.submit).toBeUndefined();
    const emptyText = t("connections.modal.empty_selection", { provider: "Google" });
    expect(blocksText(view)).toContain(emptyText);
  });

  it("writes nothing when Edit is opened and changed but never submitted", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A"));
    await openWith(ACTION_CONNECTIONS_EDIT);
    await selectFeatures(["google:mail"]);
    expect(mocks.setConnectionFeatures).not.toHaveBeenCalled();
    expect(mocks.completeConnect).not.toHaveBeenCalled();
    expect(mocks.revokeConnection).not.toHaveBeenCalled();
  });

  it("builds the consent link for the clicking user with the provider's ticked features", async () => {
    const { view } = await selectFeatures(["google:mail", "other:evil"], "U_B");
    expect(mocks.startConnect).toHaveBeenCalledWith("U_B", "google", ["google:mail"]);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "consent" });
    expect(checkboxes(view).initial).toEqual(["google:mail"]);
    expect(consentButton(view)?.url).toBe(CONSENT_URL);
  });

  it("shows the link-failed notice instead of a button when building the link fails", async () => {
    mocks.startConnect.mockRejectedValue(new Error("missing client id"));
    const { view } = await openWith(ACTION_CONNECTIONS_CONNECT);
    expect(blocksText(view)).toContain(t("connections.modal.link_failed"));
    expect(consentButton(view)).toBeUndefined();
    expect(blocksText(view)).not.toContain("accounts.example.com");
    expect(hasUrlInput(view)).toBe(true);
  });

  it("shows the link-failed notice when rebuilding the link on a feature tick fails", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A"));
    mocks.startConnect.mockRejectedValue(new Error("missing client id"));
    const { view } = await selectFeatures(BOTH.features);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "consent" });
    expect(consentButton(view)).toBeUndefined();
    expect(blocksText(view)).toContain(t("connections.modal.link_failed"));
    expect(hasUrlInput(view)).toBe(true);
  });

  it.each([
    ["unavailable", "connections.modal.relay_unavailable"],
    ["none", "connections.modal.consent_hint"],
  ] as const)("with relay %s shows %s, a required paste input and Finish", async (relay, key) => {
    mocks.startConnect.mockResolvedValue({ url: CONSENT_URL, relay });
    const { view } = await openWith(ACTION_CONNECTIONS_CONNECT);
    const text = blocksText(view);
    const shown = HINT_KEYS.filter((hint) => text.includes(t(hint)));
    expect(shown).toEqual([key]);
    const input = view.blocks.find((b) => b.block_id === BLOCK_CONNECTIONS_URL);
    if (!input || !isInputBlock(input)) throw new Error("no URL input");
    expect(input.optional).not.toBe(true);
    expect(view.submit?.text).toBe(t("connections.modal.submit"));
  });

  it("with a registered relay shows the relay hint, no paste input and no Finish", async () => {
    mocks.startConnect.mockResolvedValue({ url: CONSENT_URL, relay: "registered" });
    const { view } = await openWith(ACTION_CONNECTIONS_CONNECT);
    const text = blocksText(view);
    expect(HINT_KEYS.filter((hint) => text.includes(t(hint)))).toEqual([
      "connections.modal.relay_hint",
    ]);
    expect(consentButton(view)).toBeDefined();
    expect(hasUrlInput(view)).toBe(false);
    expect(view.submit).toBeUndefined();
    expect(view.close?.text).toBe(t("common.close"));
  });

  it("only acknowledges a click on the consent button", async () => {
    const args = modalActionArgs(ACTION_CONNECTIONS_OPEN_CONSENT, "U_A", "consent");
    await actionHandler(ACTION_CONNECTIONS_OPEN_CONSENT)(args);
    expect(args.ack).toHaveBeenCalledWith();
    expect(mocks.startConnect).not.toHaveBeenCalled();
    expect(args.client.views.update).not.toHaveBeenCalled();
  });
});

describe("overlapping feature-box events", () => {
  const FIRST_URL = "https://accounts.example.com/auth?state=first";
  const SECOND_URL = "https://accounts.example.com/auth?state=second";

  /** Fires two feature-box events for `userId` without awaiting; the first update is held. */
  async function fireTwo(userId: string) {
    const firstUpdate = deferred<ViewsUpdateResponse>();
    const firstUpdateCalled = deferred<void>();
    mocks.startConnect
      .mockResolvedValueOnce({ url: FIRST_URL, relay: "none" })
      .mockResolvedValueOnce({ url: SECOND_URL, relay: "none" });
    client.views.update.mockImplementationOnce(() => {
      firstUpdateCalled.resolve();
      return firstUpdate.promise;
    });
    const handler = actionHandler(ACTION_CONNECTIONS_FEATURES_INPUT);
    const first = handler(
      modalActionArgs(ACTION_CONNECTIONS_FEATURES_INPUT, userId, "consent", ["google:drive"]),
    );
    const second = handler(
      modalActionArgs(ACTION_CONNECTIONS_FEATURES_INPUT, userId, "consent", BOTH.features),
    );
    await firstUpdateCalled.promise;
    return { first, second, firstUpdate };
  }

  it("builds the second consent link only after the first update resolves", async () => {
    const { first, second, firstUpdate } = await fireTwo("U_OV1");
    expect(mocks.startConnect).toHaveBeenCalledTimes(1);
    expect(client.views.update).toHaveBeenCalledTimes(1);
    firstUpdate.resolve({ ok: true, view: { id: UPDATED_VIEW_ID } });
    await Promise.all([first, second]);
    expect(mocks.startConnect).toHaveBeenCalledTimes(2);
    expect(mocks.startConnect).toHaveBeenLastCalledWith("U_OV1", "google", BOTH.features);
    expect(client.views.update).toHaveBeenCalledTimes(2);
  });

  it("sends no hash with either update", async () => {
    const { first, second, firstUpdate } = await fireTwo("U_OV2");
    firstUpdate.resolve({ ok: true, view: { id: UPDATED_VIEW_ID } });
    await Promise.all([first, second]);
    const calls = client.views.update.mock.calls.map(([call]) => call);
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).not.toHaveProperty("hash");
  });

  it("leaves the modal on the second event's consent link", async () => {
    const { first, second, firstUpdate } = await fireTwo("U_OV3");
    firstUpdate.resolve({ ok: true, view: { id: UPDATED_VIEW_ID } });
    await Promise.all([first, second]);
    const view = updatedModal({ client });
    expect(consentButton(view)?.url).toBe(SECOND_URL);
    expect(blocksText(view)).not.toContain(FIRST_URL);
  });

  it("still runs the second event when the first update rejects", async () => {
    const { first, second, firstUpdate } = await fireTwo("U_OV4");
    firstUpdate.reject(new Error("view_not_found"));
    await Promise.all([first, second]);
    expect(mocks.startConnect).toHaveBeenCalledTimes(2);
    expect(client.views.update).toHaveBeenCalledTimes(2);
    expect(consentButton(updatedModal({ client }))?.url).toBe(SECOND_URL);
  });
});

describe("connect submission", () => {
  const PASTED = "http://127.0.0.1/?code=c&state=s";

  function submitArgs(userId: string, opts: { pasted?: string; metadata?: string } = {}) {
    return createViewSubmitArgs({
      callbackId: CALLBACK_CONNECTIONS_SUBMIT,
      privateMetadata: opts.metadata ?? meta("consent"),
      userId,
      client,
      values: {
        ...featureValues(["google:drive"]),
        [BLOCK_CONNECTIONS_URL]: {
          [ACTION_CONNECTIONS_URL_INPUT]: urlInput(opts.pasted ?? PASTED),
        },
      },
    });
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
    expect(metaOf(view)).toEqual({ provider: "google", mode: "none" });
    expect(blocksText(view)).toContain(t("connections.modal.connecting", { provider: "Google" }));
    expect(hasUrlInput(view)).toBe(false);
  });

  it("shows the connected state and refreshes the submitter's Home Tab", async () => {
    mocks.completeConnect.mockResolvedValue({ ok: true, grant: grant("U_A") });
    const args = submitArgs("U_A");
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    expect(mocks.completeConnect).toHaveBeenCalledWith("U_A", PASTED);
    expect(args.client.views.update.mock.calls.at(-1)?.[0]).toMatchObject({ view_id: "V_TEST" });
    const view = updatedModal(args);
    expect(view.submit).toBeUndefined();
    expect(view.close).toEqual({ type: "plain_text", text: t("common.close") });
    const connected = { provider: "Google", account: "U_A@example.com" };
    expect(blocksText(view)).toContain(t("connections.modal.connected", connected));
    expect(mocks.publishHomeView).toHaveBeenCalledWith(args.client, "U_A");
  });

  it("shows the connected state without an account for a grant that has none", async () => {
    mocks.completeConnect.mockResolvedValue({
      ok: true,
      grant: grant("U_A", { account: undefined }),
    });
    const args = submitArgs("U_A");
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    const text = blocksText(updatedModal(args));
    expect(text).toContain(t("connections.modal.connected_no_account", { provider: "Google" }));
    expect(text).not.toContain("example.com");
  });

  it("returns the input error synchronously for text that is not a redirect", async () => {
    mocks.parseRedirect.mockReturnValue(null);
    const args = submitArgs("U_A", { pasted: "not a url" });
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    expect(args.ack).toHaveBeenCalledWith({
      response_action: "errors",
      errors: { [BLOCK_CONNECTIONS_URL]: t("connections.errors.not_redirect") },
    });
    expect(mocks.completeConnect).not.toHaveBeenCalled();
    expect(args.client.views.update).not.toHaveBeenCalled();
  });

  it("puts the input modal back with the localized error and no pasted URL when the connect fails", async () => {
    mocks.completeConnect.mockResolvedValue({ ok: false, reason: "expired_state" });
    const args = submitArgs("U_A");
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    const view = updatedModal(args);
    expect(metaOf(view)).toEqual({ provider: "google", mode: "consent" });
    expect(blocksText(view)).toContain(t("connections.errors.expired_state"));
    const input = view.blocks.find((b) => b.block_id === BLOCK_CONNECTIONS_URL);
    if (!input || !isInputBlock(input) || input.element.type !== "plain_text_input") {
      throw new Error("no URL input");
    }
    expect(input.element.initial_value).toBeUndefined();
    expect(mocks.startConnect).toHaveBeenCalledWith("U_A", "google", ["google:drive"]);
    expect(consentButton(view)?.url).toBe(CONSENT_URL);
    expect(mocks.publishHomeView).not.toHaveBeenCalled();
  });

  it("shows the account-changed error when the connect returns another account", async () => {
    mocks.completeConnect.mockResolvedValue({ ok: false, reason: "account_changed" });
    const args = submitArgs("U_A");
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    expect(blocksText(updatedModal(args))).toContain(t("connections.errors.account_changed"));
  });

  it("shows the connect error and the link-failed notice when the rebuilt link also fails", async () => {
    mocks.completeConnect.mockResolvedValue({ ok: false, reason: "expired_state" });
    mocks.startConnect.mockRejectedValue(new Error("missing client id"));
    const args = submitArgs("U_A");
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    const view = updatedModal(args);
    expect(blocksText(view)).toContain(t("connections.errors.expired_state"));
    expect(blocksText(view)).toContain(t("connections.modal.link_failed"));
    expect(consentButton(view)).toBeUndefined();
    expect(hasUrlInput(view)).toBe(true);
  });

  it("puts the input modal back with the generic error when the connect throws", async () => {
    mocks.completeConnect.mockRejectedValue(new Error("store frozen"));
    const args = submitArgs("U_A");
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    const view = updatedModal(args);
    expect(blocksText(view)).toContain(t("connections.errors.failed"));
    expect(hasUrlInput(view)).toBe(true);
    expect(mocks.publishHomeView).not.toHaveBeenCalled();
  });

  it("saves the kept features, drops the cached token and refreshes the Home Tab", async () => {
    mocks.getConnection.mockResolvedValue(grant("U_A", BOTH));
    const args = submitArgs("U_A", { metadata: meta("save") });
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    expect(mocks.setConnectionFeatures).toHaveBeenCalledWith("U_A", "google", ["google:drive"]);
    expect(mocks.forgetAccessToken).toHaveBeenCalledWith("U_A", "google");
    expect(blocksText(ackedModal(args))).toContain("Mail");
    expect(mocks.publishHomeView).toHaveBeenCalledWith(args.client, "U_A");
  });

  it.each([
    ["the grant expired", "expired"],
    ["the store does not write", "false"],
    ["the store throws", "throws"],
  ] as const)("refuses a save when %s", async (_case, failure) => {
    const status = failure === "expired" ? "expired" : "active";
    mocks.getConnection.mockResolvedValue(grant("U_A", { ...BOTH, status }));
    if (failure === "false") mocks.setConnectionFeatures.mockResolvedValue(false);
    if (failure === "throws") mocks.setConnectionFeatures.mockRejectedValue(new Error("disk full"));
    const args = submitArgs("U_A", { metadata: meta("save") });
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    expect(mocks.setConnectionFeatures).toHaveBeenCalledTimes(failure === "expired" ? 0 : 1);
    expect(blocksText(ackedModal(args))).toContain(t("connections.errors.not_active"));
    expect(mocks.forgetAccessToken).not.toHaveBeenCalled();
  });

  it("acks a no-change submission without touching the store", async () => {
    const args = submitArgs("U_A", { metadata: meta("none") });
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    expect(args.ack).toHaveBeenCalledWith();
    expect(mocks.getConnection).not.toHaveBeenCalled();
    expect(mocks.setConnectionFeatures).not.toHaveBeenCalled();
    expect(mocks.completeConnect).not.toHaveBeenCalled();
  });

  it("answers invalid metadata with the generic failure", async () => {
    const args = submitArgs("U_A", { metadata: "google" });
    await viewHandler(CALLBACK_CONNECTIONS_SUBMIT)(args);
    expect(blocksText(ackedModal(args))).toContain(t("connections.errors.failed"));
    expect(mocks.setConnectionFeatures).not.toHaveBeenCalled();
    expect(mocks.completeConnect).not.toHaveBeenCalled();
    expect(mocks.parseRedirect).not.toHaveBeenCalled();
  });

  it("revokes only the clicking user's connection from the modal and confirms it", async () => {
    const args = modalActionArgs(ACTION_CONNECTIONS_MODAL_DISCONNECT, "U_B", "none");
    await actionHandler(ACTION_CONNECTIONS_MODAL_DISCONNECT)(args);
    expect(mocks.revokeConnection.mock.calls).toEqual([["U_B", "google"]]);
    expect(mocks.purgePrivateConversations.mock.calls).toEqual([["U_B"]]);
    expect(mocks.revokeConnection.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.purgePrivateConversations.mock.invocationCallOrder[0] ?? 0,
    );
    const disconnected = t("connections.modal.disconnected", { provider: "Google" });
    expect(blocksText(updatedModal(args))).toContain(disconnected);
    expect(mocks.publishHomeView).toHaveBeenCalledWith(args.client, "U_B");
  });
});

describe("relay completion", () => {
  function listener() {
    const registered = mocks.setRelayCompletionListener.mock.calls[0]?.[0];
    if (!registered) throw new Error("no relay completion listener registered");
    return registered;
  }

  /** Opens the connect modal for `userId` and records `viewId` as its view. */
  async function openModal(userId: string, viewId: string) {
    const args = createBlockActionArgs({
      actionId: ACTION_CONNECTIONS_CONNECT,
      value: "google",
      userId,
      client,
    });
    client.views.open.mockResolvedValue({ ok: true, view: { id: viewId } });
    await actionHandler(ACTION_CONNECTIONS_CONNECT)(args);
  }

  function relayUpdate() {
    const call = app.client.views.update.mock.calls.at(-1)?.[0];
    const view = call?.view;
    if (!call || !view || view.type !== "modal") throw new Error("no relay modal update");
    return { call, view };
  }

  it("updates the view id returned by views.open", async () => {
    await openWith(ACTION_CONNECTIONS_CONNECT, "U_R4");
    await listener()({
      userId: "U_R4",
      providerKey: "google",
      featureIds: ["google:drive"],
      result: { ok: true, grant: grant("U_R4") },
    });
    expect(relayUpdate().call).toMatchObject({ view_id: OPENED_VIEW_ID });
  });

  it("updates the view id returned by the last views.update after a features change", async () => {
    await openWith(ACTION_CONNECTIONS_CONNECT, "U_R5");
    await selectFeatures(["google:mail"], "U_R5");
    await listener()({
      userId: "U_R5",
      providerKey: "google",
      featureIds: ["google:mail"],
      result: { ok: true, grant: grant("U_R5") },
    });
    expect(relayUpdate().call).toMatchObject({ view_id: UPDATED_VIEW_ID });
  });

  it("shows the confirmation in the open modal without a hash, then refreshes the Home Tab", async () => {
    await openModal("U_R1", "V_R1");
    await listener()({
      userId: "U_R1",
      providerKey: "google",
      featureIds: ["google:drive"],
      result: { ok: true, grant: grant("U_R1") },
    });
    const { call, view } = relayUpdate();
    expect(call).toMatchObject({ view_id: "V_R1" });
    expect(call).not.toHaveProperty("hash");
    const connected = { provider: "Google", account: "U_R1@example.com" };
    expect(blocksText(view)).toContain(t("connections.modal.connected", connected));
    expect(mocks.publishHomeView).toHaveBeenCalledWith(app.client, "U_R1");
    expect(app.client.views.update.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.publishHomeView.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("puts the consent modal back with the provider error and a fresh link", async () => {
    await openModal("U_R2", "V_R2");
    mocks.startConnect.mockClear();
    await listener()({
      userId: "U_R2",
      providerKey: "google",
      featureIds: ["google:mail"],
      result: { ok: false, reason: "provider_error" },
    });
    const { call, view } = relayUpdate();
    expect(call).toMatchObject({ view_id: "V_R2" });
    expect(blocksText(view)).toContain(t("connections.errors.provider_error"));
    expect(mocks.startConnect).toHaveBeenCalledWith("U_R2", "google", ["google:mail"]);
    expect(consentButton(view)?.url).toBe(CONSENT_URL);
    expect(mocks.publishHomeView).toHaveBeenCalledWith(app.client, "U_R2");
  });

  it("only refreshes the Home Tab when no modal is recorded for the user", async () => {
    await listener()({
      userId: "U_NO_MODAL",
      providerKey: "google",
      featureIds: ["google:drive"],
      result: { ok: true, grant: grant("U_NO_MODAL") },
    });
    expect(app.client.views.update).not.toHaveBeenCalled();
    expect(mocks.publishHomeView).toHaveBeenCalledWith(app.client, "U_NO_MODAL");
  });

  it("still refreshes the Home Tab when updating the modal fails", async () => {
    await openModal("U_R3", "V_R3");
    app.client.views.update.mockRejectedValue(new Error("view_not_found"));
    await listener()({
      userId: "U_R3",
      providerKey: "google",
      featureIds: ["google:drive"],
      result: { ok: true, grant: grant("U_R3") },
    });
    expect(app.client.views.update).toHaveBeenCalledWith(
      expect.objectContaining({ view_id: "V_R3" }),
    );
    expect(mocks.publishHomeView).toHaveBeenCalledWith(app.client, "U_R3");
  });
});
