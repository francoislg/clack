import type { App, BlockAction, ViewStateValue, ViewSubmitAction } from "@slack/bolt";
import type { KnownBlock, ModalView, PlainTextOption } from "@slack/types";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { t } from "../../i18n/t.js";
import type { StringKey } from "../../i18n/strings/en.js";
import { getProvider, listFeatures } from "../../connections/registry.js";
import { getConnection } from "../../connections/store.js";
import {
  completeConnect,
  parseRedirect,
  revokeConnection,
  startConnect,
  type CompleteConnectResult,
} from "../../connections/oauth.js";
import {
  ACTION_CONNECTIONS_ADD_FEATURES,
  ACTION_CONNECTIONS_CONNECT,
  ACTION_CONNECTIONS_DISCONNECT,
  ACTION_CONNECTIONS_RECONNECT,
} from "../homeTab.js";
import { publishHomeView } from "./homeTab.js";

export const CALLBACK_CONNECTIONS_SUBMIT = "connections_connect_submit";
export const ACTION_CONNECTIONS_GET_LINK = "connections_get_link";
export const BLOCK_CONNECTIONS_FEATURES = "connections_features";
export const ACTION_CONNECTIONS_FEATURES_INPUT = "connections_features_input";
export const BLOCK_CONNECTIONS_URL = "connections_url";
export const ACTION_CONNECTIONS_URL_INPUT = "connections_url_input";

type FailureReason = Extract<CompleteConnectResult, { ok: false }>["reason"];

const FAILURE_MESSAGE_KEYS = {
  not_redirect: "connections.errors.not_redirect",
  unknown_state: "connections.errors.unknown_state",
  expired_state: "connections.errors.expired_state",
  wrong_user: "connections.errors.wrong_user",
  exchange_failed: "connections.errors.exchange_failed",
  account_check_failed: "connections.errors.account_check_failed",
  no_key: "connections.errors.no_key",
} as const satisfies Record<FailureReason, StringKey>;

type ErrorMessageKey = (typeof FAILURE_MESSAGE_KEYS)[FailureReason] | "connections.errors.failed";

type ViewValues = Record<string, Record<string, ViewStateValue>>;

interface ConnectModalState {
  providerKey: string;
  selectedFeatureIds: string[];
  pastedUrl?: string;
  consentUrl?: string;
  linkFailed?: boolean;
  errorKey?: ErrorMessageKey;
}

export function registerConnectionHandlers(app: App): void {
  for (const actionId of [
    ACTION_CONNECTIONS_CONNECT,
    ACTION_CONNECTIONS_RECONNECT,
    ACTION_CONNECTIONS_ADD_FEATURES,
  ]) {
    app.action<BlockAction>(actionId, async ({ ack, body, client }) => {
      await ack();
      const providerKey = actionValue(body);
      if (!providerKey || !getProvider(providerKey)) return;
      const grant = await getConnection(body.user.id, providerKey);
      try {
        await client.views.open({
          trigger_id: body.trigger_id,
          view: buildConnectModal({
            providerKey,
            selectedFeatureIds: grant?.features ?? [],
          }),
        });
      } catch (err) {
        logger.warn(`Failed to open the connect modal for ${providerKey}: ${errorMessage(err)}`);
      }
    });
  }

  app.action<BlockAction>(ACTION_CONNECTIONS_GET_LINK, async ({ ack, body, client }) => {
    await ack();
    const view = body.view;
    if (!view) return;
    const providerKey = view.private_metadata;
    if (!getProvider(providerKey)) return;
    const values = view.state.values;
    const selectedFeatureIds = readSelectedFeatures(values).filter((id) =>
      providerFeatureIds(providerKey).includes(id),
    );
    const state: ConnectModalState = {
      providerKey,
      selectedFeatureIds,
      pastedUrl: readUrl(values) ?? undefined,
    };
    try {
      state.consentUrl = (await startConnect(body.user.id, providerKey, selectedFeatureIds)).url;
    } catch (err) {
      logger.warn(`Failed to build the consent link for ${providerKey}: ${errorMessage(err)}`);
      state.linkFailed = true;
    }
    try {
      await client.views.update({
        view_id: view.id,
        hash: view.hash,
        view: buildConnectModal(state),
      });
    } catch (err) {
      logger.warn(`Failed to update the connect modal for ${providerKey}: ${errorMessage(err)}`);
    }
  });

  app.view<ViewSubmitAction>(CALLBACK_CONNECTIONS_SUBMIT, async ({ ack, body, client }) => {
    const userId = body.user.id;
    const providerKey = body.view.private_metadata;
    const values = body.view.state.values;
    const pastedUrl = readUrl(values) ?? "";
    if (!parseRedirect(pastedUrl)) {
      await ack({
        response_action: "errors",
        errors: { [BLOCK_CONNECTIONS_URL]: t(FAILURE_MESSAGE_KEYS.not_redirect) },
      });
      return;
    }
    // The code exchange can outlast Slack's 3-second ack window, so the modal switches to a
    // "Connecting…" state first and is updated with the outcome.
    await ack({ response_action: "update", view: buildConnectingModal(providerKey) });

    let errorKey: ErrorMessageKey;
    try {
      const result = await completeConnect(userId, pastedUrl);
      if (result.ok) {
        await updateModal(
          client,
          body.view.id,
          providerKey,
          buildConnectedModal(providerKey, result.grant.account),
        );
        await refreshHomeView(client, userId);
        return;
      }
      errorKey = FAILURE_MESSAGE_KEYS[result.reason];
    } catch (err) {
      logger.warn(`Connect completion failed for ${userId}: ${errorMessage(err)}`);
      errorKey = "connections.errors.failed";
    }
    const selectedFeatureIds = readSelectedFeatures(values).filter((id) =>
      providerFeatureIds(providerKey).includes(id),
    );
    await updateModal(
      client,
      body.view.id,
      providerKey,
      buildConnectModal({ providerKey, selectedFeatureIds, pastedUrl, errorKey }),
    );
  });

  app.action<BlockAction>(ACTION_CONNECTIONS_DISCONNECT, async ({ ack, body, client }) => {
    await ack();
    const providerKey = actionValue(body);
    if (!providerKey) return;
    const userId = body.user.id;
    try {
      await revokeConnection(userId, providerKey);
    } catch (err) {
      logger.warn(`Failed to disconnect ${providerKey} for ${userId}: ${errorMessage(err)}`);
    }
    await refreshHomeView(client, userId);
  });
}

function providerFeatureIds(providerKey: string): string[] {
  return listFeatures(providerKey).map((feature) => feature.id);
}

function buildConnectModal(state: ConnectModalState): ModalView {
  const provider = providerLabel(state.providerKey);
  const options: PlainTextOption[] = listFeatures(state.providerKey).map((feature) => ({
    text: { type: "plain_text", text: feature.label },
    value: feature.id,
  }));
  const initialOptions = options.filter(
    (option) => option.value !== undefined && state.selectedFeatureIds.includes(option.value),
  );

  const blocks: KnownBlock[] = [
    { type: "section", text: { type: "mrkdwn", text: t("connections.modal.intro", { provider }) } },
  ];
  if (options.length > 0) {
    blocks.push({
      type: "input",
      block_id: BLOCK_CONNECTIONS_FEATURES,
      optional: true,
      label: { type: "plain_text", text: t("connections.modal.features_label") },
      element: {
        type: "checkboxes",
        action_id: ACTION_CONNECTIONS_FEATURES_INPUT,
        options,
        ...(initialOptions.length > 0 ? { initial_options: initialOptions } : {}),
      },
    });
  }
  blocks.push({
    type: "actions",
    elements: [
      {
        type: "button",
        text: { type: "plain_text", text: t("connections.modal.get_link_button") },
        action_id: ACTION_CONNECTIONS_GET_LINK,
        value: state.providerKey,
      },
    ],
  });
  if (state.consentUrl) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `${t("connections.modal.consent_link", { url: state.consentUrl })}\n${t("connections.modal.consent_hint")}`,
      },
    });
  } else if (state.linkFailed) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: t("connections.modal.link_failed") },
    });
  }
  if (state.errorKey) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `:warning: ${t(state.errorKey)}` },
    });
  }
  blocks.push({
    type: "input",
    block_id: BLOCK_CONNECTIONS_URL,
    label: { type: "plain_text", text: t("connections.modal.url_label") },
    element: {
      type: "plain_text_input",
      action_id: ACTION_CONNECTIONS_URL_INPUT,
      ...(state.pastedUrl ? { initial_value: state.pastedUrl } : {}),
    },
  });

  return {
    type: "modal",
    callback_id: CALLBACK_CONNECTIONS_SUBMIT,
    private_metadata: state.providerKey,
    title: { type: "plain_text", text: t("connections.modal.title") },
    submit: { type: "plain_text", text: t("connections.modal.submit") },
    close: { type: "plain_text", text: t("common.cancel") },
    blocks,
  };
}

function providerLabel(providerKey: string): string {
  return getProvider(providerKey)?.spec.label ?? providerKey;
}

/** The connect modal while the pasted URL is being exchanged: no input, no submit button. */
function buildConnectingModal(providerKey: string): ModalView {
  return {
    type: "modal",
    callback_id: CALLBACK_CONNECTIONS_SUBMIT,
    private_metadata: providerKey,
    title: { type: "plain_text", text: t("connections.modal.title") },
    close: { type: "plain_text", text: t("common.close") },
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: t("connections.modal.connecting", { provider: providerLabel(providerKey) }),
        },
      },
    ],
  };
}

/** The connect modal after a successful connect: the confirmation and a close button only. */
function buildConnectedModal(providerKey: string, account: string): ModalView {
  return {
    type: "modal",
    callback_id: CALLBACK_CONNECTIONS_SUBMIT,
    private_metadata: providerKey,
    title: { type: "plain_text", text: t("connections.modal.title") },
    close: { type: "plain_text", text: t("common.close") },
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: t("connections.modal.connected", { provider: providerLabel(providerKey), account }),
        },
      },
    ],
  };
}

async function updateModal(
  client: App["client"],
  viewId: string,
  providerKey: string,
  view: ModalView,
): Promise<void> {
  try {
    await client.views.update({ view_id: viewId, view });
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
