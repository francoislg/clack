import type { App, BlockAction } from "@slack/bolt";
import { errorMessage } from "../../errors.js";
import { t } from "../../i18n/t.js";
import { logger } from "../../logger.js";
import {
  findSessionByThread,
  getSession,
  getStagedIntent,
  setAttentionLevel,
  isEngaged,
  type AttentionLevel,
  type SessionContext,
} from "../../sessions.js";
import type { StagedIntent } from "../../tools/types.js";
import { getRole } from "../../roles.js";
import { canRequestChanges } from "../../permissions.js";
import { decodeActionValue, getChangeRecoveryBlocks } from "../blocks.js";
import { stripClickedButton } from "../stripClickedButton.js";
import { activeSessions, type SessionInfo } from "../activeSessions.js";
import { handleFollowUp } from "../../changes/workflow.js";
import {
  getActiveChange,
  getAdoptedAwayRef,
  type ActiveChangeState,
  type SessionRef,
} from "../../changes/activeState.js";
import type { FollowUpCommand } from "../../changes/types.js";
import type { SlackDeliveryContext } from "./changeAction.js";
import { finalizeStreamedWorkflow } from "../../streaming/slackStreamer.js";
import { createConfiguredStreamer } from "../../streaming/createStreamer.js";
import type { StreamerLike } from "./delivery/types.js";
import type { UserRole } from "../../roles.js";
import { trackShutdownWork } from "../../shutdown.js";
import {
  claimChannelLaunch,
  releaseChannelLaunch,
  runCodeChannelFollowUp,
} from "../../codeChannels/run.js";
import { DONE_CONFIRM_ACTION_ID } from "../../codeChannels/confirm.js";
import { findCodeChannelByChannel } from "../../codeChannels/registry.js";
import { resolveChannelChange } from "../../codeChannels/channelChange.js";
import { resolveCodeChannelAccess } from "../../codeChannels/access.js";
import { findRepoByName, getConfig } from "../../config.js";
import { canWriteRepo } from "../../repoAccess.js";

export interface ChangeThreadActionsDeps {
  getRole: (userId: string) => Promise<UserRole>;
  canRequestChanges: (role: UserRole) => boolean;
  decodeActionValue: (value: string) => { sessionId: string; ref?: string };
  restoreSession: (sessionId: string) => Promise<SessionInfo | undefined>;
  getStagedIntent: (sessionId: string, ref: string) => Promise<StagedIntent | null>;
  findSessionByThread: (channelId: string, threadTs: string) => Promise<SessionContext | null>;
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  handleFollowUp: typeof handleFollowUp;
  errorMessage: (err: unknown) => string;
  setAttentionLevel: (sessionId: string, level: AttentionLevel) => Promise<void>;
  createStreamer: (opts: {
    client: App["client"];
    channel: string;
    threadTs: string;
    userId: string;
    thinkingTitle?: string;
  }) => Pick<StreamerLike, "start" | "stop" | "handleEvent" | "hasFailed" | "isUncommitted">;
  finalizeStreamedWorkflow: typeof finalizeStreamedWorkflow;
  getActiveChange: (sessionId: string) => ActiveChangeState | undefined;
  getAdoptedAwayRef: (sessionId: string) => SessionRef | undefined;
  runCodeChannelFollowUp: typeof runCodeChannelFollowUp;
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  resolveChannelChange: typeof resolveChannelChange;
  claimChannelLaunch: typeof claimChannelLaunch;
  releaseChannelLaunch: typeof releaseChannelLaunch;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  findRepoByName: typeof findRepoByName;
  getConfig: typeof getConfig;
  canWriteRepo: typeof canWriteRepo;
}

export const defaultChangeThreadActionsDeps: ChangeThreadActionsDeps = {
  getRole,
  canRequestChanges,
  decodeActionValue,
  restoreSession: (sessionId: string) => activeSessions.restore(sessionId),
  getStagedIntent,
  findSessionByThread,
  getSession,
  handleFollowUp,
  errorMessage,
  setAttentionLevel,
  getActiveChange,
  getAdoptedAwayRef,
  createStreamer: createConfiguredStreamer,
  finalizeStreamedWorkflow,
  runCodeChannelFollowUp,
  findCodeChannelByChannel,
  resolveChannelChange,
  claimChannelLaunch,
  releaseChannelLaunch,
  resolveCodeChannelAccess,
  findRepoByName,
  getConfig,
  canWriteRepo,
};

/**
 * The user-facing reply for a thread whose change is gone: a "moved to <channel>"
 * pointer when the change was adopted into another conversation, the plain
 * no-active-change error otherwise.
 */
function missingChangeText(
  sessionId: string,
  getRef: (sessionId: string) => SessionRef | undefined,
): string {
  const movedTo = getRef(sessionId);
  return movedTo
    ? t("changes.moved_to_channel", { channel: movedTo.channelId })
    : t("errors.no_active_change_thread");
}

/**
 * Offer the recovery actions (Continue / Start over / Discard) under the failure
 * message when the thread's change ended up `failed`. No-op for any other status.
 */
export async function maybeOfferRecovery(
  sessionId: string,
  client: App["client"],
  channel: string,
  threadTs: string,
  deps: Pick<ChangeThreadActionsDeps, "getActiveChange"> = defaultChangeThreadActionsDeps,
): Promise<void> {
  if (deps.getActiveChange(sessionId)?.status !== "failed") return;
  await client.chat.postMessage({
    channel,
    thread_ts: threadTs,
    text: t("changes.recovery.prompt"),
    blocks: getChangeRecoveryBlocks(sessionId),
  });
}

/**
 * Shared logic for triggering a follow-up action on an existing change.
 * Used by both button click handlers and auto-execute. The whole lifecycle, through the result
 * post and recovery offer, is tracked so a graceful shutdown waits for it.
 */
export function triggerFollowUp(
  session: SessionContext,
  command: FollowUpCommand,
  additionalInstructions: string | undefined,
  slack: SlackDeliveryContext,
  deps: ChangeThreadActionsDeps = defaultChangeThreadActionsDeps,
  userFeedback?: string,
): Promise<void> {
  return trackShutdownWork(
    `follow-up:${command}:${session.sessionId}`,
    runFollowUp(session, command, additionalInstructions, slack, deps, userFeedback),
  );
}

async function runFollowUp(
  session: SessionContext,
  command: FollowUpCommand,
  additionalInstructions: string | undefined,
  slack: SlackDeliveryContext,
  deps: ChangeThreadActionsDeps,
  userFeedback?: string,
): Promise<void> {
  const { channelId, threadTs, userId, client } = slack;

  // Re-engage the thread if it was silenced by a stop gesture. Mirrors the
  // @mention re-engagement: clicking a change-thread button signals the user
  // wants to keep working and expects Clack to respond in this thread again.
  if (!isEngaged(session)) {
    logger.info(
      `Re-engaging session ${session.sessionId} via change-thread button click in ${channelId}`,
    );
    await deps.setAttentionLevel(session.sessionId, "medium");
  }

  // A change that lives in a code channel runs and reports there, not in this thread.
  if (session.codeChannel) {
    await deps.runCodeChannelFollowUp(
      client,
      session,
      command,
      additionalInstructions,
      userFeedback,
      { requesterId: userId },
    );
    return;
  }

  // Create streamer for live progress (target DM thread if provided)
  const streamChannel = slack.streamChannel ?? channelId;
  const streamThreadTs = slack.streamThreadTs ?? threadTs;
  const branch = session.activeChange?.branch;
  const streamer = deps.createStreamer({
    client,
    channel: streamChannel,
    threadTs: streamThreadTs,
    userId,
    ...(branch && { thinkingTitle: t("streamer.working_on", { branch }) }),
  });
  await streamer.start();

  try {
    const result = await deps.handleFollowUp(
      session,
      command,
      userId,
      additionalInstructions,
      streamer.handleEvent,
      undefined,
      userFeedback,
    );

    await deps.finalizeStreamedWorkflow(
      streamer,
      client,
      streamChannel,
      streamThreadTs,
      result,
      command,
    );

    await maybeOfferRecovery(session.sessionId, client, streamChannel, streamThreadTs, deps);
  } catch (error) {
    logger.error("Follow-up action failed:", error);
    await streamer.stop();
    await client.chat.postMessage({
      channel: streamChannel,
      thread_ts: streamThreadTs,
      text: t("errors.follow_up_failed_unexpectedly", { error: deps.errorMessage(error) }),
    });
  }
}

/**
 * The session a follow-up button acts on: the thread's session when it holds the change, else
 * the clicked session itself when it is a code channel's front session, whose in-memory thread
 * is its last reply thread rather than the one the change lives under.
 */
async function findFollowUpSession(
  sessionId: string,
  sessionInfo: SessionInfo,
  deps: Pick<ChangeThreadActionsDeps, "findSessionByThread" | "getSession">,
): Promise<SessionContext | null> {
  const session = await deps.findSessionByThread(sessionInfo.channelId, sessionInfo.threadTs);
  if (session?.activeChange) return session;
  const byId = await deps.getSession(sessionId);
  return byId?.codeChannel ? byId : null;
}

/** The buttons a code-channel helper may click; merge and close confirms, recovery and done stay dev-only. */
const HELPER_COMMANDS: ReadonlySet<FollowUpCommand> = new Set(["review", "update"]);

/**
 * Why the clicker may not run `command` on the session's change, as the ephemeral text to show,
 * or `null` when they may. A code-channel change follows the channel's access rule (a helper may
 * click only {@link HELPER_COMMANDS}); a thread change needs a dev+ role with write access to
 * its repository. A thread session without a change passes, so the missing-change path answers.
 */
async function clickRefusal(
  session: SessionContext,
  command: FollowUpCommand,
  user: { userId: string; role: UserRole },
  deps: Pick<
    ChangeThreadActionsDeps,
    | "canRequestChanges"
    | "findCodeChannelByChannel"
    | "resolveCodeChannelAccess"
    | "findRepoByName"
    | "getConfig"
    | "canWriteRepo"
  >,
): Promise<string | null> {
  if (session.codeChannel) {
    const entry = await deps.findCodeChannelByChannel(session.codeChannel.channelId);
    const access = entry ? await deps.resolveCodeChannelAccess(user, entry) : "none";
    if (access === "none" || (!HELPER_COMMANDS.has(command) && access !== "dev")) {
      return t("codeChannels.dev_only");
    }
    return null;
  }
  if (!deps.canRequestChanges(user.role)) return t("errors.change_action_permission_denied");
  const repoName = session.activeChange?.repo;
  if (repoName === undefined) return null;
  const repo = deps.findRepoByName(repoName, deps.getConfig());
  if (!repo || !deps.canWriteRepo(user.role, repo)) {
    return t("errors.change_action_permission_denied");
  }
  return null;
}

function registerFollowUpActionHandler(
  app: App,
  actionId: string,
  intentType: string,
  command: FollowUpCommand,
  deps: ChangeThreadActionsDeps,
) {
  app.action<BlockAction>(
    new RegExp(`^${actionId}_\\d+$`),
    async ({ ack, body, client, respond }) => {
      await ack();

      const rawValue = (body.actions[0] as { value: string }).value;
      const { sessionId, ref } = deps.decodeActionValue(rawValue);
      const userId = body.user.id;
      const role = await deps.getRole(userId);

      if (!ref) {
        logger.error(`${actionId} handler: missing ref`);
        return;
      }

      const sessionInfo = await deps.restoreSession(sessionId);
      if (!sessionInfo) {
        logger.error(`${actionId} handler: could not restore session ${sessionId}`);
        return;
      }

      const session = await findFollowUpSession(sessionId, sessionInfo, deps);

      // Defense-in-depth: the clicker needs access to the change, checked before anything changes.
      const refusal = session ? await clickRefusal(session, command, { userId, role }, deps) : null;
      if (refusal !== null) {
        await client.chat.postEphemeral({
          channel: sessionInfo.channelId,
          user: userId,
          thread_ts: sessionInfo.threadTs,
          text: refusal,
        });
        return;
      }

      const intent = await deps.getStagedIntent(sessionId, ref);
      if (!intent || intent.type !== intentType) {
        logger.error(`${actionId} handler: could not resolve ${intentType} intent ref ${ref}`);
        await client.chat.postEphemeral({
          channel: sessionInfo.channelId,
          user: userId,
          thread_ts: sessionInfo.threadTs,
          text: t("errors.change_action_expired"),
        });
        return;
      }

      if (!session) {
        await client.chat.postEphemeral({
          channel: sessionInfo.channelId,
          user: userId,
          thread_ts: sessionInfo.threadTs,
          text: missingChangeText(sessionId, deps.getAdoptedAwayRef),
        });
        return;
      }

      const stripped = stripClickedButton(body.message, body.actions[0]?.action_id);
      if (stripped) {
        await respond({ replace_original: true, ...stripped });
      }

      // Extract additional instructions and user feedback for update commands
      const additionalInstructions = intent.type === "update" ? intent.instructions : undefined;
      const userFeedback = intent.type === "update" ? intent.userFeedback : undefined;

      await triggerFollowUp(
        session,
        command,
        additionalInstructions,
        {
          channelId: sessionInfo.channelId,
          threadTs: sessionInfo.threadTs,
          userId,
          client,
        },
        deps,
        userFeedback,
      );
    },
  );
}

/**
 * For a code-channel session without an active change, restores the channel's
 * change from its registry entry. Returns `"held_elsewhere"` when another
 * session holds that change.
 */
async function restoreCodeChannelChange(
  session: SessionContext,
  deps: Pick<ChangeThreadActionsDeps, "findCodeChannelByChannel" | "resolveChannelChange">,
): Promise<"held_elsewhere" | undefined> {
  if (!session.codeChannel || session.activeChange) return undefined;
  const entry = await deps.findCodeChannelByChannel(session.codeChannel.channelId);
  if (!entry) return undefined;
  const resolved = await deps.resolveChannelChange(entry);
  if (!resolved) return undefined;
  if ("change" in resolved) {
    session.activeChange = resolved.change;
    return undefined;
  }
  return "held_elsewhere";
}

/**
 * Recovery buttons (Continue / Start over / Discard) are not backed by a staged
 * intent — the command is implied by the action_id and the value carries only the
 * session ID, so this handler skips the intent-resolution step of the follow-up
 * handler above.
 */
function registerRecoveryActionHandler(
  app: App,
  actionId: string,
  command: FollowUpCommand,
  deps: ChangeThreadActionsDeps,
) {
  app.action<BlockAction>(
    new RegExp(`^${actionId}_\\d+$`),
    async ({ ack, body, client, respond }) => {
      await ack();

      const rawValue = (body.actions[0] as { value: string }).value;
      const { sessionId } = deps.decodeActionValue(rawValue);
      const userId = body.user.id;
      const role = await deps.getRole(userId);

      const sessionInfo = await deps.restoreSession(sessionId);
      if (!sessionInfo) {
        logger.error(`${actionId} handler: could not restore session ${sessionId}`);
        return;
      }

      const session = await findFollowUpSession(sessionId, sessionInfo, deps);
      const proceed = async () => {
        const postMissingChange = async () => {
          await client.chat.postEphemeral({
            channel: sessionInfo.channelId,
            user: userId,
            thread_ts: sessionInfo.threadTs,
            text: missingChangeText(sessionId, deps.getAdoptedAwayRef),
          });
        };
        if (session && (await restoreCodeChannelChange(session, deps)) === "held_elsewhere") {
          await postMissingChange();
          return;
        }
        if (!session) {
          await postMissingChange();
          return;
        }
        // Defense-in-depth: the clicker needs access to the change, checked before anything changes.
        const refusal = await clickRefusal(session, command, { userId, role }, deps);
        if (refusal !== null) {
          await client.chat.postEphemeral({
            channel: sessionInfo.channelId,
            user: userId,
            thread_ts: sessionInfo.threadTs,
            text: refusal,
          });
          return;
        }
        const doneOnCodeChannel = command === "done" && Boolean(session.codeChannel);
        if (!session.activeChange && !doneOnCodeChannel) {
          await postMissingChange();
          return;
        }

        const stripped = stripClickedButton(body.message, body.actions[0]?.action_id);
        if (stripped) {
          await respond({ replace_original: true, ...stripped });
        }

        await triggerFollowUp(
          session,
          command,
          undefined,
          {
            channelId: sessionInfo.channelId,
            threadTs: sessionInfo.threadTs,
            userId,
            client,
          },
          deps,
        );
      };
      const codeChannelId = session?.codeChannel?.channelId;
      if (codeChannelId === undefined) {
        await proceed();
        return;
      }
      if (!deps.claimChannelLaunch(codeChannelId)) {
        await client.chat.postEphemeral({
          channel: sessionInfo.channelId,
          user: userId,
          thread_ts: sessionInfo.threadTs,
          text: t("codeChannels.worker_busy"),
        });
        return;
      }
      try {
        await proceed();
      } finally {
        deps.releaseChannelLaunch(codeChannelId);
      }
    },
  );
}

export function registerChangeThreadActionHandlers(
  app: App,
  deps: ChangeThreadActionsDeps = defaultChangeThreadActionsDeps,
): void {
  registerFollowUpActionHandler(app, "clack_review", "review", "review", deps);
  registerFollowUpActionHandler(app, "clack_merge", "merge", "merge", deps);
  registerFollowUpActionHandler(app, "clack_update_change", "update", "update", deps);
  registerFollowUpActionHandler(app, "clack_close", "close", "close", deps);
  registerRecoveryActionHandler(app, "clack_continue_change", "continue", deps);
  registerRecoveryActionHandler(app, "clack_restart_change", "restart", deps);
  registerRecoveryActionHandler(app, "clack_discard_change", "discard", deps);
  registerRecoveryActionHandler(app, DONE_CONFIRM_ACTION_ID, "done", deps);
}
