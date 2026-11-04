import type { App, BlockAction, ViewStateValue, ViewSubmitAction } from "@slack/bolt";
import type { KnownBlock, ModalView, PlainTextOption } from "@slack/types";
import { z } from "zod";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { t } from "../../i18n/t.js";
import type { StringKey } from "../../i18n/strings/en.js";
import { getProvider, listFeatures } from "../../connections/registry.js";
import {
  getConnection,
  setConnectionFeatures,
  type ConnectionGrant,
} from "../../connections/store.js";
import { forgetAccessToken } from "../../connections/tokens.js";
import { purgePrivateConversations } from "../../connections/privateTranscripts.js";
import {
  completeConnect,
  parseRedirect,
  revokeConnection,
  setRelayCompletionListener,
  startConnect,
  type CompleteConnectResult,
  type RelayStatus,
} from "../../connections/oauth.js";
import {
  ACTION_CONNECTIONS_CONNECT,
  ACTION_CONNECTIONS_EDIT,
  ACTION_CONNECTIONS_RECONNECT,
} from "../homeTab.js";
import { plainText } from "../blocks.js";
import { createWriteChain, type Serialize } from "../../state/writeChain.js";
import { publishHomeView } from "./homeTab.js";

export const CALLBACK_CONNECTIONS_SUBMIT = "connections_connect_submit";
export const ACTION_CONNECTIONS_OPEN_CONSENT = "connections_open_consent";
export const BLOCK_CONNECTIONS_FEATURES = "connections_features";
export const ACTION_CONNECTIONS_FEATURES_INPUT = "connections_features_input";
export const BLOCK_CONNECTIONS_URL = "connections_url";
export const ACTION_CONNECTIONS_URL_INPUT = "connections_url_input";
export const ACTION_CONNECTIONS_MODAL_DISCONNECT = "connections_modal_disconnect";

type FailureReason = Extract<CompleteConnectResult, { ok: false }>["reason"];

const FAILURE_MESSAGE_KEYS = {
  not_redirect: "connections.errors.not_redirect",
  unknown_state: "connections.errors.unknown_state",
  expired_state: "connections.errors.expired_state",
  wrong_user: "connections.errors.wrong_user",
  exchange_failed: "connections.errors.exchange_failed",
  account_check_failed: "connections.errors.account_check_failed",
  account_changed: "connections.errors.account_changed",
  no_key: "connections.errors.no_key",
  provider_error: "connections.errors.provider_error",
} as const satisfies Record<FailureReason, StringKey>;

type ErrorMessageKey =
  | (typeof FAILURE_MESSAGE_KEYS)[FailureReason]
  | "connections.errors.failed"
  | "connections.errors.not_active";

type ViewValues = Record<string, Record<string, ViewStateValue>>;

const modalModeZod = z.enum(["consent", "save", "none"]);
type ModalMode = z.infer<typeof modalModeZod>;
const modalMetadataZod = z.object({
  provider: z.string(),
  mode: modalModeZod,
});
type ModalMetadata = z.infer<typeof modalMetadataZod>;

const SUBMIT_KEYS = {
  consent: "connections.modal.submit",
  save: "connections.modal.save",
  none: null,
} as const satisfies Record<ModalMode, StringKey | null>;

const CONSENT_HINT_KEYS = {
  registered: "connections.modal.relay_hint",
  unavailable: "connections.modal.relay_unavailable",
  none: "connections.modal.consent_hint",
} as const satisfies Record<RelayStatus, StringKey>;

type GrantStatus = "none" | "active" | "expired";

interface ConnectModalState {
  providerKey: string;
  selectedFeatureIds: string[];
  grantStatus: GrantStatus;
  grantedFeatureIds: string[];
  pastedUrl?: string;
  consentUrl?: string;
  linkFailed?: boolean;
  relayStatus?: RelayStatus;
  errorKey?: ErrorMessageKey;
}

/** The view id of each user's open connect modal, keyed by `${userId}:${providerKey}`. */
const openModalViews = new Map<string, string>();

function openModalKey(userId: string, providerKey: string): string {
  return `${userId}:${providerKey}`;
}

/** One chain per open connect modal while it has feature-box events in flight, so they update it in order. */
const featureInputChains = new Map<string, { serialize: Serialize; pending: number }>();

async function serializeFeatureInput(
  userId: string,
  providerKey: string,
  task: () => Promise<void>,
): Promise<void> {
  const key = openModalKey(userId, providerKey);
  const entry = featureInputChains.get(key) ?? { serialize: createWriteChain(), pending: 0 };
  featureInputChains.set(key, entry);
  entry.pending += 1;
  try {
    await entry.serialize(task);
  } finally {
    entry.pending -= 1;
    if (entry.pending === 0) featureInputChains.delete(key);
  }
}

export function registerConnectionHandlers(app: App): void {
  for (const actionId of [
    ACTION_CONNECTIONS_CONNECT,
    ACTION_CONNECTIONS_RECONNECT,
    ACTION_CONNECTIONS_EDIT,
  ]) {
    app.action<BlockAction>(actionId, async ({ ack, body, client }) => {
      await ack();
      const providerKey = actionValue(body);
      if (!providerKey || !getProvider(providerKey)) return;
      const userId = body.user.id;
      const state = await loadModalState(userId, providerKey);
      const view = buildConnectModal(await withConsentLink(userId, state));
      try {
        const response = await client.views.open({ trigger_id: body.trigger_id, view });
        const viewId = response.view?.id;
        if (viewId) openModalViews.set(openModalKey(userId, providerKey), viewId);
      } catch (err) {
        logger.warn(`Failed to open the connect modal for ${providerKey}: ${errorMessage(err)}`);
      }
    });
  }

  app.action<BlockAction>(ACTION_CONNECTIONS_FEATURES_INPUT, async ({ ack, body, client }) => {
    await ack();
    const view = body.view;
    const meta = view ? parseMetadata(view.private_metadata) : null;
    if (!view || !meta) return;
    await serializeFeatureInput(body.user.id, meta.provider, async () => {
      const values = view.state.values;
      const selected = selectedProviderFeatures(values, meta.provider);
      const state: ConnectModalState = {
        ...(await loadModalState(body.user.id, meta.provider, selected)),
        pastedUrl: readUrl(values) ?? undefined,
      };
      const updated = buildConnectModal(await withConsentLink(body.user.id, state));
      await updateModal(client, body.user.id, view.id, meta.provider, updated);
    });
  });

  // The consent button opens its URL in the browser; Slack still sends the click to acknowledge.
  app.action<BlockAction>(ACTION_CONNECTIONS_OPEN_CONSENT, async ({ ack }) => {
    await ack();
  });

  app.view<ViewSubmitAction>(CALLBACK_CONNECTIONS_SUBMIT, async ({ ack, body, client }) => {
    const userId = body.user.id;
    const meta = parseMetadata(body.view.private_metadata);
    if (!meta) {
      const view = buildMessageModal("", t("connections.errors.failed"));
      await ack({ response_action: "update", view });
      return;
    }
    const providerKey = meta.provider;
    const values = body.view.state.values;
    if (meta.mode === "none") {
      await ack();
      return;
    }

    if (meta.mode === "save") {
      const notActive = buildMessageModal(providerKey, t("connections.errors.not_active"));
      const grant = await getConnection(userId, providerKey);
      if (grant?.status !== "active") {
        await ack({ response_action: "update", view: notActive });
        return;
      }
      const granted = grantFacts(grant, providerKey).grantedFeatureIds;
      const selected = selectedProviderFeatures(values, providerKey);
      const keep = granted.filter((id) => selected.includes(id));
      const removed = granted.filter((id) => !keep.includes(id));
      let written: boolean;
      try {
        written = await setConnectionFeatures(userId, providerKey, keep);
      } catch (err) {
        logger.warn(`Failed to save ${providerKey} features for ${userId}: ${errorMessage(err)}`);
        written = false;
      }
      if (!written) {
        await ack({ response_action: "update", view: notActive });
        return;
      }
      forgetAccessToken(userId, providerKey);
      const text = t("connections.modal.saved", {
        features: featureLabels(providerKey, removed),
        provider: providerLabel(providerKey),
      });
      await ack({ response_action: "update", view: buildMessageModal(providerKey, text) });
      await refreshHomeView(client, userId);
      return;
    }

    const pastedUrl = readUrl(values) ?? "";
    const provider = providerLabel(providerKey);
    const connecting = t("connections.modal.connecting", { provider });
    if (!parseRedirect(pastedUrl)) {
      await ack({
        response_action: "errors",
        errors: { [BLOCK_CONNECTIONS_URL]: t(FAILURE_MESSAGE_KEYS.not_redirect) },
      });
      return;
    }
    // The code exchange can outlast Slack's 3-second ack window, so the modal switches to a
    // "Connecting…" state first and is updated with the outcome.
    await ack({ response_action: "update", view: buildMessageModal(providerKey, connecting) });

    const selected = selectedProviderFeatures(values, providerKey);
    let view: ModalView;
    let connected = false;
    try {
      const result = await completeConnect(userId, pastedUrl);
      view = await connectOutcomeModal(userId, providerKey, selected, result);
      connected = result.ok;
    } catch (err) {
      logger.warn(`Connect completion failed for ${userId}: ${errorMessage(err)}`);
      view = await retryModal(userId, providerKey, selected, "connections.errors.failed");
    }
    await updateModal(client, userId, body.view.id, providerKey, view);
    if (connected) await refreshHomeView(client, userId);
  });

  app.action<BlockAction>(ACTION_CONNECTIONS_MODAL_DISCONNECT, async ({ ack, body, client }) => {
    await ack();
    const providerKey = actionValue(body);
    if (!providerKey || !getProvider(providerKey)) return;
    const userId = body.user.id;
    try {
      await revokeConnection(userId, providerKey);
      await purgePrivateConversations(userId);
    } catch (err) {
      logger.warn(`Failed to disconnect ${providerKey} for ${userId}: ${errorMessage(err)}`);
    }
    if (body.view) {
      const text = t("connections.modal.disconnected", { provider: providerLabel(providerKey) });
      const view = buildMessageModal(providerKey, text);
      await updateModal(client, userId, body.view.id, providerKey, view);
    }
    await refreshHomeView(client, userId);
  });

  setRelayCompletionListener(async ({ userId, providerKey, featureIds, result }) => {
    const viewId = openModalViews.get(openModalKey(userId, providerKey));
    if (viewId) {
      const view = await connectOutcomeModal(userId, providerKey, featureIds, result);
      await updateModal(app.client, userId, viewId, providerKey, view);
    }
    await refreshHomeView(app.client, userId);
  });
}

/** The modal after a connect completes: the confirmation, or the consent modal with the error. */
async function connectOutcomeModal(
  userId: string,
  providerKey: string,
  featureIds: string[],
  result: CompleteConnectResult,
): Promise<ModalView> {
  if (!result.ok) {
    return retryModal(userId, providerKey, featureIds, FAILURE_MESSAGE_KEYS[result.reason]);
  }
  const provider = providerLabel(providerKey);
  const { account } = result.grant;
  const text =
    account === undefined
      ? t("connections.modal.connected_no_account", { provider })
      : t("connections.modal.connected", { provider, account });
  return buildMessageModal(providerKey, text);
}

/** The consent modal for `featureIds` with `errorKey` and a fresh consent link. */
async function retryModal(
  userId: string,
  providerKey: string,
  featureIds: string[],
  errorKey: ErrorMessageKey,
): Promise<ModalView> {
  const state = await loadModalState(userId, providerKey, featureIds);
  return buildConnectModal(await withConsentLink(userId, { ...state, errorKey }));
}

function providerFeatureIds(providerKey: string): string[] {
  return listFeatures(providerKey).map((feature) => feature.id);
}

function selectedProviderFeatures(values: ViewValues, providerKey: string): string[] {
  const featureIds = providerFeatureIds(providerKey);
  return readSelectedFeatures(values).filter((id) => featureIds.includes(id));
}

/** The labels of the given feature ids, joined for display. */
function featureLabels(providerKey: string, ids: string[]): string {
  return listFeatures(providerKey)
    .filter((feature) => ids.includes(feature.id))
    .map((feature) => feature.label)
    .join(", ");
}

function encodeMetadata(provider: string, mode: ModalMode): string {
  const metadata: ModalMetadata = { provider, mode };
  return JSON.stringify(metadata);
}

/** The modal's metadata, or null when it is unreadable or names no provider. */
function parseMetadata(raw: string): ModalMetadata | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = modalMetadataZod.safeParse(parsed);
  if (!result.success || !getProvider(result.data.provider)) return null;
  return result.data;
}

/** The grant's status and, when active, its features that the provider still declares. */
function grantFacts(
  grant: ConnectionGrant | null,
  providerKey: string,
): { grantStatus: GrantStatus; grantedFeatureIds: string[] } {
  if (!grant) return { grantStatus: "none", grantedFeatureIds: [] };
  if (grant.status !== "active") return { grantStatus: grant.status, grantedFeatureIds: [] };
  const featureIds = providerFeatureIds(providerKey);
  const grantedFeatureIds = grant.features.filter((id) => featureIds.includes(id));
  return { grantStatus: "active", grantedFeatureIds };
}

/** Modal state from the stored grant; without a selection, the grant's features are ticked. */
async function loadModalState(
  userId: string,
  providerKey: string,
  selectedFeatureIds?: string[],
): Promise<ConnectModalState> {
  const grant = await getConnection(userId, providerKey);
  const featureIds = providerFeatureIds(providerKey);
  const granted = (grant?.features ?? []).filter((id) => featureIds.includes(id));
  return {
    providerKey,
    selectedFeatureIds: selectedFeatureIds ?? granted,
    ...grantFacts(grant, providerKey),
  };
}

/** In consent mode, the state with a fresh consent URL for the user's ticked features. */
async function withConsentLink(
  userId: string,
  state: ConnectModalState,
): Promise<ConnectModalState> {
  if (modalMode(state) !== "consent") return state;
  try {
    const { url, relay } = await startConnect(userId, state.providerKey, state.selectedFeatureIds);
    return { ...state, consentUrl: url, relayStatus: relay };
  } catch (err) {
    logger.warn(`Failed to build the consent link for ${state.providerKey}: ${errorMessage(err)}`);
    return { ...state, linkFailed: true };
  }
}

function modalMode(state: ConnectModalState): ModalMode {
  if (providerFeatureIds(state.providerKey).length === 0) return "none";
  if (state.grantStatus !== "active") return "consent";
  const selected = state.selectedFeatureIds;
  const granted = state.grantedFeatureIds;
  if (selected.some((id) => !granted.includes(id))) return "consent";
  if (selected.length === granted.length) return "none";
  if (selected.length === 0) return "none";
  return "save";
}

function removedFeatureIds(state: ConnectModalState): string[] {
  if (state.grantStatus !== "active") return [];
  return state.grantedFeatureIds.filter((id) => !state.selectedFeatureIds.includes(id));
}

function textSection(text: string): KnownBlock {
  return { type: "section", text: { type: "mrkdwn", text } };
}

function disconnectBlock(providerKey: string, provider: string): KnownBlock {
  return {
    type: "actions",
    elements: [
      {
        type: "button",
        style: "danger",
        text: plainText(t("connections.modal.disconnect_button")),
        action_id: ACTION_CONNECTIONS_MODAL_DISCONNECT,
        value: providerKey,
        confirm: {
          title: plainText(t("connections.modal.disconnect_confirm_title", { provider })),
          text: plainText(t("connections.modal.disconnect_confirm_text", { provider })),
          confirm: plainText(t("connections.modal.disconnect_confirm_confirm")),
          deny: plainText(t("common.cancel")),
          style: "danger",
        },
      },
    ],
  };
}

function buildConnectModal(state: ConnectModalState): ModalView {
  const provider = providerLabel(state.providerKey);
  const mode = modalMode(state);
  const options: PlainTextOption[] = listFeatures(state.providerKey).map((feature) => ({
    text: plainText(feature.label),
    value: feature.id,
  }));
  const initialOptions = options.filter(
    (option) => option.value !== undefined && state.selectedFeatureIds.includes(option.value),
  );

  const blocks: KnownBlock[] = [];
  if (mode === "consent") blocks.push(textSection(t("connections.modal.intro", { provider })));
  if (options.length > 0) {
    blocks.push({
      type: "input",
      block_id: BLOCK_CONNECTIONS_FEATURES,
      optional: true,
      dispatch_action: true,
      label: plainText(t("connections.modal.features_label")),
      element: {
        type: "checkboxes",
        action_id: ACTION_CONNECTIONS_FEATURES_INPUT,
        options,
        ...(initialOptions.length > 0 ? { initial_options: initialOptions } : {}),
      },
    });
  }
  if (mode === "none" && state.grantStatus === "active" && options.length > 0) {
    const emptied = state.selectedFeatureIds.length === 0 && state.grantedFeatureIds.length > 0;
    blocks.push(
      textSection(
        emptied
          ? t("connections.modal.empty_selection", { provider })
          : t("connections.modal.no_change"),
      ),
    );
  }
  const relayRegistered = state.relayStatus === "registered";
  const removed = removedFeatureIds(state);
  if (removed.length > 0) {
    const features = featureLabels(state.providerKey, removed);
    blocks.push(textSection(t("connections.modal.removal_note", { features, provider })));
  }
  if (mode === "consent" && state.consentUrl) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          style: "primary",
          text: plainText(t("connections.modal.open_consent_button")),
          action_id: ACTION_CONNECTIONS_OPEN_CONSENT,
          url: state.consentUrl,
          value: state.providerKey,
        },
      ],
    });
    blocks.push(textSection(t(CONSENT_HINT_KEYS[state.relayStatus ?? "none"])));
  } else if (mode === "consent" && state.linkFailed) {
    blocks.push(textSection(t("connections.modal.link_failed")));
  }
  if (state.errorKey) blocks.push(textSection(`:warning: ${t(state.errorKey)}`));
  // A registered relay completes the connect itself and updates this modal, so there is no paste.
  if (mode === "consent" && !relayRegistered) {
    blocks.push({
      type: "input",
      block_id: BLOCK_CONNECTIONS_URL,
      label: plainText(t("connections.modal.url_label")),
      element: {
        type: "plain_text_input",
        action_id: ACTION_CONNECTIONS_URL_INPUT,
        ...(state.pastedUrl ? { initial_value: state.pastedUrl } : {}),
      },
    });
  }
  if (state.grantStatus !== "none") blocks.push(disconnectBlock(state.providerKey, provider));

  const submitKey = mode === "consent" && relayRegistered ? null : SUBMIT_KEYS[mode];
  const titleKey =
    state.grantStatus === "none" ? "connections.modal.title" : "connections.modal.edit_title";
  return {
    type: "modal",
    callback_id: CALLBACK_CONNECTIONS_SUBMIT,
    private_metadata: encodeMetadata(state.providerKey, mode),
    title: plainText(t(titleKey)),
    ...(submitKey ? { submit: plainText(t(submitKey)) } : {}),
    close: plainText(t(submitKey ? "common.cancel" : "common.close")),
    blocks,
  };
}

function providerLabel(providerKey: string): string {
  return getProvider(providerKey)?.spec.label ?? providerKey;
}

/** The modal reduced to one message and a close button: no input, no submit button. */
function buildMessageModal(providerKey: string, text: string): ModalView {
  return {
    type: "modal",
    callback_id: CALLBACK_CONNECTIONS_SUBMIT,
    private_metadata: encodeMetadata(providerKey, "none"),
    title: plainText(t("connections.modal.title")),
    close: plainText(t("common.close")),
    blocks: [textSection(text)],
  };
}

async function updateModal(
  client: App["client"],
  userId: string,
  viewId: string,
  providerKey: string,
  view: ModalView,
): Promise<void> {
  try {
    const response = await client.views.update({ view_id: viewId, view });
    openModalViews.set(openModalKey(userId, providerKey), response.view?.id ?? viewId);
  } catch (err) {
    logger.warn(`Failed to update the connect modal for ${providerKey}: ${errorMessage(err)}`);
  }
}

function actionValue(body: BlockAction): string | null {
  const action = body.actions[0];
  return action && "value" in action && typeof action.value === "string" && action.value
    ? action.value
    : null;
}

function readSelectedFeatures(values: ViewValues): string[] {
  const selected =
    values[BLOCK_CONNECTIONS_FEATURES]?.[ACTION_CONNECTIONS_FEATURES_INPUT]?.selected_options;
  return (selected ?? []).flatMap((option) => (option.value ? [option.value] : []));
}

function readUrl(values: ViewValues): string | null {
  const value = values[BLOCK_CONNECTIONS_URL]?.[ACTION_CONNECTIONS_URL_INPUT]?.value;
  return typeof value === "string" ? value : null;
}

async function refreshHomeView(client: App["client"], userId: string): Promise<void> {
  try {
    await publishHomeView(client, userId);
  } catch (err) {
    logger.warn(`Failed to refresh the Home view after a connection action: ${errorMessage(err)}`);
  }
}
