import type { App, BlockAction } from "@slack/bolt";
import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import { t } from "../../i18n/t.js";
import {
  findSessionByThread,
  getStagedIntent,
  setAttentionLevel,
  isEngaged,
  type AttentionLevel,
  type SessionContext,
} from "../../sessions.js";
import type { StagedIntent } from "../../tools/types.js";
import { getRole } from "../../roles.js";
import { canRequestChanges } from "../../permissions.js";
import { stripClickedButton } from "../stripClickedButton.js";
import { decodeActionValue } from "../blocks.js";
import { activeSessions, type SessionInfo } from "../activeSessions.js";
import type { StagedChangeIntent } from "../../tools/types.js";
import type { ChangeRequest, ChangePlan, ChangeResult, TriggerType } from "../../changes/types.js";
import {
  startChangeWorkflow,
  type StartChangeOptions,
  type WorkflowDeps,
} from "../../changes/workflow.js";
import { maybeOfferRecovery } from "./changeThreadActions.js";
import { provisionSpinoffSiblings } from "./spinoffSiblings.js";
import { finalizeStreamedWorkflow } from "../../streaming/slackStreamer.js";
import type { StreamerLike } from "./delivery/types.js";
import { createConfiguredStreamer } from "../../streaming/createStreamer.js";
import type { StreamEvent } from "../../streaming/types.js";
import type { UserRole } from "../../roles.js";
import { getUserInfo } from "../userCache.js";
import { trackShutdownWork } from "../../shutdown.js";
import { notifyChangeOutcome } from "../../changeOutcomeListeners.js";
import { findRepoByName, getConfig } from "../../config.js";
import { canWriteRepo } from "../../repoAccess.js";
import {
  openCodeChannelOnly,
  startInCodeChannel,
  type OpenOnlyOutcome,
} from "../../codeChannels/start.js";

export interface ChangeActionDeps {
  getRole: (userId: string) => Promise<UserRole>;
  canRequestChanges: (role: UserRole) => boolean;
  decodeActionValue: (value: string) => {
    sessionId: string;
    ref?: string;
    withAutoTest?: boolean;
  };
  restoreSession: (sessionId: string) => Promise<SessionInfo | undefined>;
  getStagedIntent: (sessionId: string, ref: string) => Promise<StagedIntent | null>;
  findSessionByThread: (channelId: string, threadTs: string) => Promise<SessionContext | null>;
  startChangeWorkflow: (
    request: ChangeRequest,
    plan: ChangePlan,
    sessionId: string,
    onEvent: (event: StreamEvent) => void,
    deps?: WorkflowDeps,
    onAck?: (text: string) => Promise<void>,
    options?: StartChangeOptions,
  ) => Promise<ChangeResult>;
  errorMessage: (err: unknown) => string;
  setAttentionLevel: (sessionId: string, level: AttentionLevel) => Promise<void>;
  createStreamer: (opts: {
    client: App["client"];
    channel: string;
    threadTs: string;
    userId: string;
    thinkingTitle: string;
    openOnStart?: boolean;
  }) => Pick<StreamerLike, "start" | "stop" | "handleEvent" | "hasFailed" | "isUncommitted">;
  finalizeStreamedWorkflow: (
    streamer: ReturnType<ChangeActionDeps["createStreamer"]>,
    client: App["client"],
    channel: string,
    threadTs: string,
    result: ChangeResult,
    context: string,
  ) => Promise<void>;
  provisionSpinoffSiblings: typeof provisionSpinoffSiblings;
  notifyChangeOutcome: typeof notifyChangeOutcome;
  getConfig: typeof getConfig;
  findRepoByName: typeof findRepoByName;
  canWriteRepo: typeof canWriteRepo;
  startInCodeChannel: typeof startInCodeChannel;
  openCodeChannelOnly: typeof openCodeChannelOnly;
}

export const defaultChangeActionDeps: ChangeActionDeps = {
  getRole,
  canRequestChanges,
  decodeActionValue,
  restoreSession: (sessionId: string) => activeSessions.restore(sessionId),
  getStagedIntent,
  findSessionByThread,
  startChangeWorkflow,
  errorMessage,
  setAttentionLevel,
  createStreamer: createConfiguredStreamer,
  finalizeStreamedWorkflow,
  provisionSpinoffSiblings,
  notifyChangeOutcome,
  getConfig,
  findRepoByName,
  canWriteRepo,
  startInCodeChannel,
  openCodeChannelOnly,
};

/** Slack delivery context shared by change workflow triggers. */
export interface SlackDeliveryContext {
  channelId: string;
  threadTs: string;
  userId: string;
  client: App["client"];
  streamChannel?: string;
  streamThreadTs?: string;
  triggerType?: TriggerType;
  /** Ts of the message that triggered the change (the clicked proposal); defaults to `threadTs`. */
  originMessageTs?: string;
  /**
   * When true, suppress all Slack output for the change run: the live progress streamer, queue
   * acks, the finalize message, the recovery offer, and the worker `report_status` posts. The
   * change still executes and opens a PR. See the `silent-change-execution` capability.
   */
  silent?: boolean;
  /** When true, the change was accepted with "Start Change and test": its code channel auto-tests. */
  withAutoTest?: boolean;
}

/**
 * Shared logic for triggering a change workflow from a resolved intent.
 * Used by both the button click handler and auto-execute. The whole lifecycle, through the result
 * post, recovery offer and spinoffs, is tracked so a graceful shutdown waits for it.
 */
export function triggerChangeWorkflow(
  intent: StagedChangeIntent,
  slack: SlackDeliveryContext,
  deps: ChangeActionDeps = defaultChangeActionDeps,
): Promise<void> {
  return trackShutdownWork(`change:${intent.branch}`, runChangeWorkflow(intent, slack, deps));
}

async function runChangeWorkflow(
  intent: StagedChangeIntent,
  slack: SlackDeliveryContext,
  deps: ChangeActionDeps,
): Promise<void> {
  const { channelId, threadTs, userId, client } = slack;

  // Find the unified session for this thread. Without one, startChangeWorkflow never runs, so
  // the requesting plugin hears the outcome from here.
  const session = await deps.findSessionByThread(channelId, threadTs);
  if (!session) {
    await deps.notifyChangeOutcome(userId, {
      repo: intent.repo,
      branch: intent.branch,
      status: "failed",
      error: "No active session was found for the thread that staged this change.",
    });
    if (slack.silent) {
      logger.warn(`Silent change workflow did not run for ${intent.branch}: no active session`);
      return;
    }
    await client.chat.postMessage({
      channel: channelId,
      thread_ts: threadTs,
      text: t("errors.no_active_session"),
    });
    return;
  }

  // Re-engage the thread if a stop gesture had silenced it. Clicking Accept/
  // Edit/Reject on a change proposal signals the user is back in the loop.
  if (!isEngaged(session)) {
    logger.info(
      `Re-engaging session ${session.sessionId} via change-accept button click in ${channelId}`,
    );
    await deps.setAttentionLevel(session.sessionId, "medium");
  }

  const userInfo = await getUserInfo(client, userId);
  const userDisplayName = userInfo?.displayName || userInfo?.username;

  const silent = slack.silent ?? false;
  const streamChannel = slack.streamChannel ?? channelId;
  const streamThreadTs = slack.streamThreadTs ?? threadTs;
  const postInThread = async (text: string): Promise<void> => {
    if (silent) return;
    await client.chat.postMessage({ channel: streamChannel, thread_ts: streamThreadTs, text });
  };

  // An open-only intent opens its code channel with no work and never runs in this thread.
  if (intent.openOnly) {
    if (!deps.getConfig().codeChannels?.enabled) {
      await postInThread(t("codeChannels.open_disabled"));
      return;
    }
    let outcome: OpenOnlyOutcome = null;
    try {
      outcome = await deps.openCodeChannelOnly(intent, slack);
    } catch (error) {
      logger.error("Code channel open failed:", error);
    }
    if (!outcome) {
      await postInThread(t("codeChannels.open_failed", { branch: intent.branch }));
    } else if ("existing" in outcome) {
      await postInThread(
        t("codeChannels.open_existing", {
          branch: intent.branch,
          channel: outcome.existing.channelId,
        }),
      );
    }
    return;
  }

  // With code channels on, an implement change runs in its own channel instead of this thread.
  if (deps.getConfig().codeChannels?.enabled && intent.kind !== "test") {
    try {
      if (await deps.startInCodeChannel(intent, slack, userDisplayName)) return;
    } catch (error) {
      logger.error("Change workflow failed:", error);
      if (!silent) {
        await client.chat.postMessage({
          channel: streamChannel,
          thread_ts: streamThreadTs,
          text: t("errors.change_failed_unexpectedly", { error: deps.errorMessage(error) }),
        });
      }
      return;
    }
  }

  // Create streamer for live progress (target DM thread if provided). A silent run posts nothing,
  // so use a no-op streamer and skip the queue-ack / finalize / recovery posts below.
  const streamer = silent
    ? createNoopChangeStreamer()
    : deps.createStreamer({
        client,
        channel: streamChannel,
        threadTs: streamThreadTs,
        userId,
        thinkingTitle:
          intent.kind === "test"
            ? t("streamer.testing", { branch: intent.branch })
            : t("streamer.working_on", { branch: intent.branch }),
        openOnStart: intent.kind === "test",
      });
  await streamer.start();

  try {
    // Build change request and plan
    const request: ChangeRequest = {
      userId,
      ...(userDisplayName && { userDisplayName }),
      message: intent.description,
      triggerType: slack.triggerType ?? "reactions",
      channel: channelId,
      messageTs: threadTs,
      ...(silent && { silent: true }),
    };

    const plan: ChangePlan = {
      branchName: intent.branch,
      description: intent.description,
      targetRepo: intent.repo,
      ...(intent.kind === "test" && { kind: "test" as const }),
      ...(intent.plan && { plan: intent.plan }),
      ...(intent.resumeRemoteBranch && { resumeRemoteBranch: true }),
      ...(intent.isolatedData && { isolatedData: true }),
    };

    // Slack-side ack for queue-position events. The workflow fires this when
    // `pool.acquire` enqueues (reusable mode at maxConcurrent). Posted on the
    // same thread the streamer is using so the user sees it without scrolling.
    // A silent run posts nothing, so it gets no ack.
    const onAck = silent
      ? undefined
      : async (text: string): Promise<void> => {
          await client.chat.postMessage({
            channel: streamChannel,
            thread_ts: streamThreadTs,
            text,
          });
        };

    const result = await deps.startChangeWorkflow(
      request,
      plan,
      session.sessionId,
      streamer.handleEvent,
      undefined,
      onAck,
      silent
        ? undefined
        : { queueNotice: { client, channel: streamChannel, threadTs: streamThreadTs } },
    );

    if (silent && !result.success) {
      logger.warn(
        `Silent change workflow did not run for ${intent.branch}: ${result.error ?? "unknown error"}`,
      );
    }

    if (!silent) {
      await deps.finalizeStreamedWorkflow(
        streamer,
        client,
        streamChannel,
        streamThreadTs,
        result,
        "Change request",
      );

      if (!result.reply) {
        await maybeOfferRecovery(session.sessionId, client, streamChannel, streamThreadTs);
      }
    }

    // Spin off any slices the worker carved out into their own standalone sibling threads.
    if (result.success && result.spinoffs && result.spinoffs.length > 0) {
      await deps.provisionSpinoffSiblings({
        spinoffs: result.spinoffs,
        repo: intent.repo,
        channel: channelId,
        userId,
        ...(userDisplayName && { userDisplayName }),
        triggerType: slack.triggerType ?? "reactions",
        parentThreadTs: threadTs,
        client,
      });
    }
  } catch (error) {
    logger.error("Change workflow failed:", error);
    await streamer.stop();
    if (!silent) {
      await client.chat.postMessage({
        channel: streamChannel,
        thread_ts: streamThreadTs,
        text: t("errors.change_failed_unexpectedly", { error: deps.errorMessage(error) }),
      });
    }
  }
}

/** No-op streamer for silent change runs — satisfies the streamer interface, posts nothing. */
function createNoopChangeStreamer(): ReturnType<ChangeActionDeps["createStreamer"]> {
  return {
    start: async () => true,
    stop: async () => {},
    handleEvent: () => {},
    hasFailed: false,
    isUncommitted: false,
  };
}

export function registerChangeActionHandler(
  app: App,
  deps: ChangeActionDeps = defaultChangeActionDeps,
): void {
  app.action<BlockAction>(/^clack_change_\d+(_test)?$/, async ({ ack, body, client, respond }) => {
    await ack();

    const rawValue = (body.actions[0] as { value: string }).value;
    const { sessionId, ref, withAutoTest } = deps.decodeActionValue(rawValue);
    const userId = body.user.id;

    // Defense-in-depth: verify the user has dev+ role
    const role = await deps.getRole(userId);
    if (!deps.canRequestChanges(role)) {
      await client.chat.postEphemeral({
        channel: body.channel?.id ?? "",
        user: userId,
        text: t("errors.change_permission_denied"),
      });
      return;
    }

    if (!ref) {
      logger.error("Change action handler: missing ref");
      return;
    }

    const sessionInfo = await deps.restoreSession(sessionId);
    if (!sessionInfo) {
      logger.error(`Change action handler: could not restore session ${sessionId}`);
      return;
    }

    // Resolve the staged intent
    const intent = await deps.getStagedIntent(sessionId, ref);
    if (!intent || intent.type !== "change") {
      logger.error(`Change action handler: could not resolve change intent ref ${ref}`);
      await client.chat.postEphemeral({
        channel: sessionInfo.channelId,
        user: userId,
        thread_ts: sessionInfo.threadTs,
        text: t("errors.change_expired"),
      });
      return;
    }

    const repo = deps.findRepoByName(intent.repo, deps.getConfig());
    if (!repo || !deps.canWriteRepo(role, repo)) {
      await client.chat.postEphemeral({
        channel: sessionInfo.channelId,
        user: userId,
        thread_ts: sessionInfo.threadTs,
        text: t("errors.change_permission_denied"),
      });
      return;
    }

    // Stripped only once the click is allowed, so a refused click leaves the button for someone who may.
    // A change offering auto-test renders as a pair of buttons; either click removes both.
    const clickedId = body.actions[0]?.action_id;
    const baseId = clickedId?.replace(/_test$/, "");
    const stripped = stripClickedButton(body.message, baseId && [baseId, `${baseId}_test`]);
    if (stripped) {
      await respond({ replace_original: true, ...stripped });
    }

    await triggerChangeWorkflow(
      intent,
      {
        channelId: sessionInfo.channelId,
        threadTs: sessionInfo.threadTs,
        userId,
        client,
        triggerType: sessionInfo.triggerType,
        ...(body.message?.ts && { originMessageTs: body.message.ts }),
        ...(withAutoTest && { withAutoTest: true }),
      },
      deps,
    );
  });
}
