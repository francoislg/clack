/**
 * Auto-execute logic for actions flagged with `auto: true`.
 * Extracted from core.ts so it can be shared by processMessage and button handlers.
 */
import type { App } from "@slack/bolt";
import { errorMessage } from "../../errors.js";
import { t } from "../../i18n/t.js";
import { skillErrorText } from "./skillErrorText.js";
import type { ClaudeResponse } from "../../claude/index.js";
import type { Action, PostToAction } from "../../tools/types.js";
import type { UserRole } from "../../roles.js";
import type { TriggerType } from "../../changes/types.js";
import {
  canRequestChanges,
  canCreateUserSkill,
  canEditUserSkillContent,
  canManageUserSkill,
  canDeleteUserSkill,
} from "../../permissions.js";
import {
  writeUserSkill,
  updateUserSkill,
  disableUserSkill,
  restoreUserSkill,
  deleteUserSkill,
  readUserSkill,
  resolveMaxBodyChars,
} from "../../userSkills.js";
import { getConfig } from "../../config.js";
import { triggerChangeWorkflow } from "./changeAction.js";
import { triggerFollowUp } from "./changeThreadActions.js";
import { postAnswerToChannel, resolveOrigin } from "./dmActions.js";
import {
  writeInstructionFile,
  deleteInstructionFile,
  readInstructionFile,
} from "../../configurationFiles.js";
import {
  findSessionByThread,
  getSession,
  updateSession,
  registerThreadSession,
  type SessionContext,
  type EngageThreadOptions,
} from "../../sessions.js";
import { activeSessions, type SessionInfo } from "../activeSessions.js";
import { seedEphemeralRule } from "../../ephemeralRules.js";
import { logger } from "../../logger.js";
import { isChannellessChannelId } from "../../channelless.js";
import type { StagedChangeIntent } from "../../tools/types.js";
import type { SlackDeliveryContext } from "./changeAction.js";

export interface AutoExecuteDeps {
  canRequestChanges: (role: UserRole) => boolean;
  canCreateUserSkill: (role: UserRole) => boolean;
  canEditUserSkillContent: (
    role: UserRole,
    ownerId: string,
    callerId: string,
    editableByAnyone: boolean,
  ) => boolean;
  canManageUserSkill: (role: UserRole, ownerId: string, callerId: string) => boolean;
  canDeleteUserSkill: (role: UserRole) => boolean;
  writeUserSkill: typeof writeUserSkill;
  updateUserSkill: typeof updateUserSkill;
  disableUserSkill: typeof disableUserSkill;
  restoreUserSkill: typeof restoreUserSkill;
  deleteUserSkill: typeof deleteUserSkill;
  readUserSkill: typeof readUserSkill;
  triggerChangeWorkflow: (intent: StagedChangeIntent, slack: SlackDeliveryContext) => Promise<void>;
  triggerFollowUp: typeof triggerFollowUp;
  postAnswerToChannel: typeof postAnswerToChannel;
  resolveOrigin: (
    session: SessionContext,
    sessionInfo: SessionInfo,
  ) => { originChannel: string | undefined; originThreadTs: string | undefined };
  writeInstructionFile: (filename: string, content: string) => void;
  deleteInstructionFile: (filepath: string) => void;
  readInstructionFile: (filepath: string) => {
    default_content: string | null;
    custom_content: string | null;
  };
  findSessionByThread: (channelId: string, threadTs: string) => Promise<SessionContext | null>;
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  updateSession: (
    sessionId: string,
    updates: { responseTs: string },
  ) => Promise<SessionContext | null>;
  registerThreadSession: (
    channel: string,
    threadRoot: string,
    opts: EngageThreadOptions,
  ) => Promise<SessionContext | null>;
  seedEphemeralRule: typeof seedEphemeralRule;
  restoreSession: (sessionId: string) => Promise<SessionInfo | null>;
  getMaxBodyChars: () => number;
}

export const defaultAutoExecuteDeps: AutoExecuteDeps = {
  canRequestChanges,
  canCreateUserSkill,
  canEditUserSkillContent,
  canManageUserSkill,
  canDeleteUserSkill,
  writeUserSkill,
  updateUserSkill,
  disableUserSkill,
  restoreUserSkill,
  deleteUserSkill,
  readUserSkill,
  triggerChangeWorkflow,
  triggerFollowUp,
  postAnswerToChannel,
  resolveOrigin,
  writeInstructionFile,
  deleteInstructionFile,
  readInstructionFile,
  findSessionByThread,
  getSession,
  registerThreadSession,
  seedEphemeralRule,
  updateSession,
  restoreSession: (sessionId: string) =>
    activeSessions.restore(sessionId) as Promise<SessionInfo | null>,
  getMaxBodyChars: () => resolveMaxBodyChars(getConfig()),
};

export interface AutoExecuteParams {
  client: App["client"];
  channelId: string;
  threadTs: string;
  userId: string;
  response: ClaudeResponse;
  /** Unified session ID for looking up active change state */
  sessionId: string;
  role: UserRole;
  /** When set, stream progress to this DM thread instead of the channel thread. */
  dmChannel?: string;
  dmThreadTs?: string;
  /** Original trigger type, propagated to change workflow. */
  triggerType?: TriggerType;
  /** When true, auto-executed changes/follow-ups run silently (no Slack output). */
  silent?: boolean;
  /** Ts of the message the turn acts on; an auto-executed change's code channel origin. */
  originMessageTs?: string;
}

/**
 * Check for auto-flagged actions in the response and trigger them immediately.
 * Runs after the response is posted to Slack. Errors are caught and posted
 * to the thread without affecting the already-posted response.
 */
export async function handleAutoExecuteActions(
  params: AutoExecuteParams,
  deps: AutoExecuteDeps = defaultAutoExecuteDeps,
): Promise<void> {
  const {
    client,
    channelId,
    threadTs,
    userId,
    response,
    sessionId: _sessionId,
    role,
    dmChannel,
    dmThreadTs,
    triggerType,
    silent,
    originMessageTs,
  } = params;

  if (!response.response?.actions) return;

  // Handle post_to auto-execute first — available to all roles, not intent-based.
  // post_to targets a real channel, so it stays available even in a channelless dispatch
  // (which depends on it to deliver).
  await handlePostToAutoExecute(params, deps);

  if (!response.stagedIntents) return;

  // Invisible context: a channelless cron dispatch can't surface clickable actions, so
  // intent-based auto-execution (change/config/update/skill) is suppressed there.
  if (isChannellessChannelId(channelId)) {
    logger.debug("Auto-execute: skipping intent actions in channelless context");
    return;
  }

  // Filter to actions that have both `auto: true` and a `ref`
  type AutoAction = Action & { auto: true; ref: string };
  const isAutoRefAction = (a: Action): a is AutoAction => {
    if (!("auto" in a) || !("ref" in a)) return false;
    const withAuto = a as { auto?: unknown };
    return withAuto.auto === true;
  };
  const autoActions = response.response.actions.filter(isAutoRefAction);
  if (autoActions.length === 0) return;

  // Skill-* intents have their own permission model (skill_create is member+, the rest
  // are owner-or-admin checked at apply time). Only block at this layer if there's at
  // least one non-skill auto action that requires the legacy `canRequestChanges` gate.
  const hasNonSkillAuto = autoActions.some((a) => {
    const intent = response.stagedIntents?.[a.ref];
    return intent !== undefined && !intent.type.startsWith("skill_");
  });
  if (hasNonSkillAuto && !deps.canRequestChanges(role)) {
    logger.warn(`Auto-execute blocked for non-privileged role "${role}"`);
    return;
  }

  for (const action of autoActions) {
    const intent = response.stagedIntents[action.ref];
    if (!intent) {
      logger.warn(`Auto-execute: could not resolve intent for ref ${action.ref}`);
      continue;
    }

    try {
      switch (intent.type) {
        case "config_update": {
          if (intent.operation === "delete") {
            logger.info(`Auto-executing config delete: ${intent.file}`);
            const { default_content } = deps.readInstructionFile(intent.file);
            try {
              deps.deleteInstructionFile(intent.file);
              await client.chat.postMessage({
                channel: channelId,
                thread_ts: threadTs,
                text:
                  default_content !== null
                    ? t("errors.config_override_removed", { file: intent.file })
                    : t("errors.config_file_deleted", { file: intent.file }),
              });
            } catch (err) {
              logger.error("Auto-execute config delete error:", err);
              await client.chat
                .postMessage({
                  channel: channelId,
                  thread_ts: threadTs,
                  text: t("errors.config_delete_failed", {
                    file: intent.file,
                    error: errorMessage(err),
                  }),
                })
                .catch(() => {});
            }
            break;
          }

          logger.info(`Auto-executing config update: ${intent.file}`);
          try {
            deps.writeInstructionFile(intent.file, intent.content);
            await client.chat.postMessage({
              channel: channelId,
              thread_ts: threadTs,
              text: t("errors.config_updated", { file: intent.file }),
            });
          } catch (err) {
            logger.error("Auto-execute config update error:", err);
            await client.chat
              .postMessage({
                channel: channelId,
                thread_ts: threadTs,
                text: t("errors.config_update_failed", {
                  file: intent.file,
                  error: errorMessage(err),
                }),
              })
              .catch(() => {});
          }
          break;
        }

        case "change": {
          logger.info(`Auto-executing change action: ${intent.description}`);
          await deps.triggerChangeWorkflow(intent, {
            channelId,
            threadTs,
            userId,
            client,
            ...(dmChannel && dmThreadTs
              ? { streamChannel: dmChannel, streamThreadTs: dmThreadTs }
              : {}),
            triggerType,
            ...(silent && { silent: true }),
            ...(originMessageTs && { originMessageTs }),
          });
          break;
        }

        case "update": {
          const session = await deps.findSessionByThread(channelId, threadTs);
          if (!session?.activeChange) {
            logger.warn(`Auto-execute update: no active change found in thread`);
            continue;
          }

          logger.info(`Auto-executing update follow-up action`);
          await deps.triggerFollowUp(
            session,
            "update",
            intent.instructions,
            {
              channelId,
              threadTs,
              userId,
              client,
              ...(dmChannel && dmThreadTs
                ? { streamChannel: dmChannel, streamThreadTs: dmThreadTs }
                : {}),
            },
            undefined,
            intent.userFeedback,
          );
          break;
        }

        case "skill_create": {
          if (!deps.canCreateUserSkill(role)) {
            logger.warn(`Auto-execute skill_create blocked for role "${role}"`);
            break;
          }
          try {
            deps.writeUserSkill({
              slug: intent.slug,
              description: intent.description,
              body: intent.body,
              ownerUserId: intent.ownerUserId,
              maxBodyChars: deps.getMaxBodyChars(),
            });
            await client.chat.postMessage({
              channel: channelId,
              thread_ts: threadTs,
              text: t("userSkills.created", { slug: intent.slug }),
            });
          } catch (err) {
            logger.error("Auto-execute skill_create error:", err);
            await client.chat
              .postMessage({
                channel: channelId,
                thread_ts: threadTs,
                text: t("userSkills.create_failed", {
                  slug: intent.slug,
                  error: skillErrorText(err),
                }),
              })
              .catch(() => {});
          }
          break;
        }

        case "skill_update": {
          const existing = deps.readUserSkill(intent.slug);
          if (!existing) {
            logger.warn(`Auto-execute skill_update: skill '${intent.slug}' not found`);
            break;
          }
          {
            const editsContent = intent.description !== undefined || intent.body !== undefined;
            if (
              editsContent &&
              !deps.canEditUserSkillContent(
                role,
                existing.ownerUserId,
                userId,
                existing.editableByAnyone ?? false,
              )
            ) {
              logger.warn(
                `Auto-execute skill_update blocked for role "${role}" on '${intent.slug}'`,
              );
              break;
            }
            if (
              intent.editableByAnyone !== undefined &&
              !deps.canManageUserSkill(role, existing.ownerUserId, userId)
            ) {
              logger.warn(
                `Auto-execute skill_update flag-change blocked for role "${role}" on '${intent.slug}'`,
              );
              break;
            }
          }
          try {
            deps.updateUserSkill({
              slug: intent.slug,
              description: intent.description,
              body: intent.body,
              editableByAnyone: intent.editableByAnyone,
              maxBodyChars: deps.getMaxBodyChars(),
            });
            await client.chat.postMessage({
              channel: channelId,
              thread_ts: threadTs,
              text: t("userSkills.updated", { slug: intent.slug }),
            });
          } catch (err) {
            logger.error("Auto-execute skill_update error:", err);
            await client.chat
              .postMessage({
                channel: channelId,
                thread_ts: threadTs,
                text: t("userSkills.update_failed", {
                  slug: intent.slug,
                  error: skillErrorText(err),
                }),
              })
              .catch(() => {});
          }
          break;
        }

        case "skill_disable": {
          const existing = deps.readUserSkill(intent.slug);
          if (!existing) {
            logger.warn(`Auto-execute skill_disable: skill '${intent.slug}' not found`);
            break;
          }
          if (!deps.canManageUserSkill(role, existing.ownerUserId, userId)) {
            logger.warn(
              `Auto-execute skill_disable blocked for role "${role}" on '${intent.slug}'`,
            );
            break;
          }
          try {
            deps.disableUserSkill(intent.slug);
            await client.chat.postMessage({
              channel: channelId,
              thread_ts: threadTs,
              text: t("userSkills.disabled", { slug: intent.slug }),
            });
          } catch (err) {
            logger.error("Auto-execute skill_disable error:", err);
            await client.chat
              .postMessage({
                channel: channelId,
                thread_ts: threadTs,
                text: t("userSkills.disable_failed", {
                  slug: intent.slug,
                  error: errorMessage(err),
                }),
              })
              .catch(() => {});
          }
          break;
        }

        case "skill_restore": {
          const existing = deps.readUserSkill(intent.slug);
          if (!existing) {
            logger.warn(`Auto-execute skill_restore: skill '${intent.slug}' not found`);
            break;
          }
          if (!deps.canManageUserSkill(role, existing.ownerUserId, userId)) {
            logger.warn(
              `Auto-execute skill_restore blocked for role "${role}" on '${intent.slug}'`,
            );
            break;
          }
          try {
            deps.restoreUserSkill(intent.slug);
            await client.chat.postMessage({
              channel: channelId,
              thread_ts: threadTs,
              text: t("userSkills.restored", { slug: intent.slug }),
            });
          } catch (err) {
            logger.error("Auto-execute skill_restore error:", err);
            await client.chat
              .postMessage({
                channel: channelId,
                thread_ts: threadTs,
                text: t("userSkills.restore_failed", {
                  slug: intent.slug,
                  error: errorMessage(err),
                }),
              })
              .catch(() => {});
          }
          break;
        }

        case "skill_delete": {
          const existing = deps.readUserSkill(intent.slug);
          if (!existing) {
            logger.warn(`Auto-execute skill_delete: skill '${intent.slug}' not found`);
            break;
          }
          if (!deps.canDeleteUserSkill(role)) {
            logger.warn(`Auto-execute skill_delete blocked for role "${role}" on '${intent.slug}'`);
            break;
          }
          try {
            deps.deleteUserSkill(intent.slug);
            await client.chat.postMessage({
              channel: channelId,
              thread_ts: threadTs,
              text: t("userSkills.deleted", { slug: intent.slug }),
            });
          } catch (err) {
            logger.error("Auto-execute skill_delete error:", err);
            await client.chat
              .postMessage({
                channel: channelId,
                thread_ts: threadTs,
                text: t("userSkills.delete_failed", {
                  slug: intent.slug,
                  error: errorMessage(err),
                }),
              })
              .catch(() => {});
          }
          break;
        }

        case "review":
        case "merge":
        case "close":
        case "spinoff":
        case "worker_reply":
        case "list_items_delete": {
          logger.warn(
            `Auto-execute: intent type "${intent.type}" is not supported for auto-execution`,
          );
          break;
        }

        default: {
          const _exhaustive: never = intent;
          logger.warn(
            `Auto-execute: unsupported intent type ${(_exhaustive as { type: string }).type}`,
          );
        }
      }
    } catch (error) {
      logger.error(`Auto-execute error for action type ${action.type}:`, error);
      try {
        await client.chat.postMessage({
          channel: channelId,
          thread_ts: threadTs,
          text: t("errors.auto_execute_failed", { error: errorMessage(error) }),
        });
      } catch {
        // Best effort — don't let error reporting crash the flow
      }
    }
  }
}

/**
 * Auto-execute post_to actions. Runs before intent-based auto-execute
 * because post_to is snapshot-based (not intent-based) and available to all roles.
 */
async function handlePostToAutoExecute(
  params: AutoExecuteParams,
  deps: AutoExecuteDeps,
): Promise<void> {
  const { client, channelId, threadTs, response, sessionId } = params;

  if (!response.response?.actions) return;

  const postToActions = response.response.actions.filter(
    (a: Action): a is PostToAction => a.type === "post_to" && a.auto === true,
  );
  if (postToActions.length === 0) return;

  const session = await deps.getSession(sessionId);
  if (!session) {
    logger.warn(`post_to auto-execute: session ${sessionId} not found`);
    return;
  }

  const sessionInfo = await deps.restoreSession(sessionId);

  for (const action of postToActions) {
    const snapshot = action._snapshotId ? session.snapshots?.[action._snapshotId] : undefined;

    if (!snapshot) {
      logger.warn(
        `post_to auto-execute: missing snapshot for session ${sessionId} (snapshotId: ${action._snapshotId ?? "none"})`,
      );
      await client.chat
        .postMessage({
          channel: channelId,
          thread_ts: threadTs,
          text: t("errors.auto_post_no_content"),
        })
        .catch(() => {});
      continue;
    }

    // Resolve target via fallback chain: explicit → origin → assistant → session channel
    const origin = sessionInfo
      ? deps.resolveOrigin(session, sessionInfo)
      : { originChannel: undefined, originThreadTs: undefined };

    const targetChannel =
      action.channel || origin.originChannel || session.assistantCurrentChannelId || channelId;
    const targetThreadTs = action.thread_ts || origin.originThreadTs || undefined;

    if (!targetChannel) {
      logger.warn(`post_to auto-execute: no target channel for session ${sessionId}`);
      continue;
    }

    try {
      logger.info(
        `Auto-executing post_to: channel=${targetChannel}, thread=${targetThreadTs ?? "(top-level)"}`,
      );
      const postResult = await deps.postAnswerToChannel(
        client,
        snapshot,
        targetChannel,
        targetThreadTs,
        undefined,
        {
          sessionId,
          ...(action.actions && action.actions.length > 0 && { actions: action.actions }),
          ...(action.reactions && action.reactions.length > 0 && { reactions: action.reactions }),
          ...(action.suppress_unfurls === true && { suppressUnfurls: true }),
        },
      );
      // Track top-level posts so thread replies can find this session
      if (!targetThreadTs && postResult.ts) {
        await deps.updateSession(sessionId, { responseTs: postResult.ts });
      }
      // Best-effort, non-fatal: seed an engaged session on the cross-posted thread when the
      // action opted in. Root is the action's thread_ts, else the posted ts.
      if (action.attention_level && action.attention_level !== "off") {
        const root = targetThreadTs ?? postResult.ts;
        if (root) {
          try {
            await deps.registerThreadSession(targetChannel, root, {
              attentionLevel: action.attention_level,
              origin: targetThreadTs ? "joined" : "opened",
              ...(action.creation_context && { creationContext: action.creation_context }),
              ...(action.default_delivery_mode && {
                deliveryMode: action.default_delivery_mode,
              }),
            });
          } catch (err) {
            logger.warn(`post_to: failed to seed engaged thread (cross-post succeeded): ${err}`);
          }
        }
      }
      // Best-effort, non-fatal: a top-level cross-post can open an ephemeral channel
      // conversation window. Ignored (logged) when the action targeted a thread.
      if (action.channel_attention_level) {
        if (targetThreadTs) {
          logger.warn(
            `post_to: channel_attention_level ignored — the action targeted a thread in ${targetChannel}`,
          );
        } else {
          try {
            await deps.seedEphemeralRule({
              channel: targetChannel,
              attentionLevel: action.channel_attention_level,
              sessionId,
              anchorText: snapshot.text,
              ...(action.creation_context && { creationContext: action.creation_context }),
            });
          } catch (err) {
            logger.warn(
              `post_to: failed to seed channel conversation (cross-post succeeded): ${err}`,
            );
          }
        }
      }
    } catch (error) {
      logger.error("post_to auto-execute failed:", error);
      try {
        await client.chat.postMessage({
          channel: channelId,
          thread_ts: threadTs,
          text: t("errors.auto_post_failed", { error: errorMessage(error) }),
        });
      } catch {
        // Best effort
      }
    }
  }
}
