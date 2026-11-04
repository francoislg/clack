/**
 * Writes a connection-gated plugin tool stages for the requester's confirmation. The plugin
 * registers an executor per action key; a tool call stages an action, core posts a Confirm/Cancel
 * prompt to the requester, and the executor runs only on their Confirm. Held in memory only.
 */

import { randomUUID } from "node:crypto";
import type { App } from "@slack/bolt";
import type { Button, KnownBlock } from "@slack/types";
import { z } from "zod";
import { getSlackClient } from "../slack/slackClient.js";
import { t } from "../i18n/t.js";
import { scrub } from "../secretRedaction.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { openDmChannel } from "../slack/channelResolver.js";
import type { ConnectionActionChoice } from "../plugins-sdk/sdk.js";
import { zodErrorToResult } from "../plugins-sdk/zodResult.js";
import { lookupCallContext, type CallContextEntry } from "./callContext.js";
import type { ConversationKind } from "./gate.js";
import {
  getConnectionActionExecutor,
  resetConnectionActionExecutorsForTesting,
} from "./registry.js";

export const PENDING_ACTION_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_ACTION_SUMMARY_CHARS = 2_900;
export const CONFIRM_ACTION_ID = "connection_action_confirm";
export const CANCEL_ACTION_ID = "connection_action_cancel";
export const CHOICE_ACTION_ID_PREFIX = "connection_action_choice:";
export const MAX_CHOICE_LABEL_CHARS = 75;

const choicesZod = z
  .array(
    z.object({
      id: z
        .string()
        .regex(
          /^[a-z0-9_-]{1,32}$/,
          "must be 1-32 characters of lowercase letters, digits, _ or -",
        ),
      label: z
        .string()
        .max(MAX_CHOICE_LABEL_CHARS)
        .refine((label) => label.trim() !== "", "must not be empty"),
      highlighted: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(3)
  .superRefine((choices, refinement) => {
    const ids = choices.map((choice) => choice.id);
    if (new Set(ids).size !== ids.length) {
      refinement.addIssue({ code: "custom", message: "must have unique ids" });
    }
    if (choices.filter((choice) => choice.highlighted === true).length > 1) {
      refinement.addIssue({ code: "custom", message: "must highlight at most one choice" });
    }
  });

export interface PendingActionInput {
  pluginName: string;
  /** Registered feature id (`<plugin>:<key>`) whose grant the executor uses. */
  feature: string;
  key: string;
  payload: unknown;
  summary: string;
  requesterId: string;
  conversation: ConversationKind;
  channelId: string;
  threadTs?: string;
  /** Ids of the choices the prompt offered; absent when it offered Confirm. */
  choiceIds?: string[];
}

export interface PendingAction extends PendingActionInput {
  id: string;
  createdAt: number;
}

const pending = new Map<string, PendingAction>();

function isExpired(action: PendingAction): boolean {
  return Date.now() - action.createdAt >= PENDING_ACTION_TTL_MS;
}

function pruneExpired(): void {
  for (const [id, action] of pending) {
    if (isExpired(action)) pending.delete(id);
  }
}

export function stagePendingAction(entry: PendingActionInput): string {
  pruneExpired();
  const id = randomUUID();
  pending.set(id, { ...entry, id, createdAt: Date.now() });
  return id;
}

/** The pending action, or undefined when unknown or expired. */
export function getPendingAction(id: string): PendingAction | undefined {
  const action = pending.get(id);
  if (!action) return undefined;
  if (isExpired(action)) {
    pending.delete(id);
    return undefined;
  }
  return action;
}

/** Remove and return the pending action; only the first claim of an id gets it. */
export function claimPendingAction(id: string): PendingAction | null {
  const action = getPendingAction(id);
  if (!action) return null;
  pending.delete(id);
  return action;
}

export function removePendingAction(id: string): void {
  pending.delete(id);
}

export function resetPendingActionsForTesting(): void {
  pending.clear();
  resetConnectionActionExecutorsForTesting();
}

type SlackClient = App["client"];

export interface StageConnectionActionDeps {
  getClient: () => SlackClient | null;
}

const defaultStageDeps: StageConnectionActionDeps = { getClient: getSlackClient };

export type StageConnectionActionResult = { ok: true } | { ok: false; error: string };

function choiceButtons(choices: ConnectionActionChoice[] | undefined, id: string): Button[] {
  if (choices === undefined) {
    return [
      {
        type: "button",
        action_id: CONFIRM_ACTION_ID,
        style: "primary",
        text: { type: "plain_text", text: t("connections.action.confirm") },
        value: id,
      },
    ];
  }
  return choices.map((choice) => ({
    type: "button",
    action_id: `${CHOICE_ACTION_ID_PREFIX}${choice.id}`,
    ...(choice.highlighted === true && { style: "primary" as const }),
    text: { type: "plain_text", text: choice.label },
    value: id,
  }));
}

function promptBlocks(
  summary: string,
  id: string,
  choices: ConnectionActionChoice[] | undefined,
): KnownBlock[] {
  return [
    { type: "section", text: { type: "mrkdwn", text: summary } },
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: t("connections.action.prompt_footer") }],
    },
    {
      type: "actions",
      elements: [
        ...choiceButtons(choices, id),
        {
          type: "button",
          action_id: CANCEL_ACTION_ID,
          text: { type: "plain_text", text: t("connections.action.cancel") },
          value: id,
        },
      ],
    },
  ];
}

type PromptTarget = Pick<PendingActionInput, "conversation" | "channelId" | "threadTs">;

/** Where the prompt goes: the turn's thread, or the job creator's DM for a scheduled run. */
async function promptTarget(
  client: SlackClient,
  entry: CallContextEntry,
  requesterId: string,
): Promise<PromptTarget> {
  if (entry.scheduled === true) {
    const dmChannel = await openDmChannel(client, requesterId);
    if (dmChannel === null) throw new Error(`could not open a DM with <@${requesterId}>`);
    return { conversation: "dm", channelId: dmChannel };
  }
  if (!entry.thread) throw new Error("this turn has no conversation");
  const { channelId, threadTs } = entry.thread;
  return {
    conversation: entry.conversation,
    channelId,
    ...(threadTs !== undefined && { threadTs }),
  };
}

/**
 * Stage a write from inside a connection-gated tool call and post the requester a Confirm/Cancel
 * prompt in the turn's thread, or in the job creator's DM for a scheduled run. Errors are worded
 * for Claude.
 */
export async function stageConnectionAction(
  callerPlugin: string,
  ctx: unknown,
  action: { key: string; payload: unknown; summary: string; choices?: ConnectionActionChoice[] },
  deps: StageConnectionActionDeps = defaultStageDeps,
): Promise<StageConnectionActionResult> {
  const entry = lookupCallContext(ctx);
  if (!entry || entry.pluginName !== callerPlugin) {
    return {
      ok: false,
      error: "stageAction needs the TurnContext of the tool call that is running.",
    };
  }
  if (entry.feature === undefined) {
    return {
      ok: false,
      error: "stageAction is available only from a tool that requires a connection.",
    };
  }
  if (entry.requesterId === null) {
    return { ok: false, error: "This turn has no requester to confirm the change." };
  }
  if (!entry.thread && entry.scheduled !== true) {
    return { ok: false, error: "This turn has no conversation to ask for confirmation in." };
  }
  if (!getConnectionActionExecutor(callerPlugin, action.key)) {
    return { ok: false, error: `No action is registered under the key "${action.key}".` };
  }
  if (action.summary.trim() === "") {
    return { ok: false, error: "The action summary is empty." };
  }
  if (action.summary.length > MAX_ACTION_SUMMARY_CHARS) {
    return {
      ok: false,
      error: `The action summary is longer than ${MAX_ACTION_SUMMARY_CHARS} characters.`,
    };
  }
  if (action.choices !== undefined) {
    const parsed = choicesZod.safeParse(action.choices);
    if (!parsed.success) return zodErrorToResult(parsed.error, "choices");
  }
  const requesterId = entry.requesterId;
  let id: string | undefined;
  try {
    const client = deps.getClient();
    if (!client) throw new Error("Slack is not connected");
    const target = await promptTarget(client, entry, requesterId);
    id = stagePendingAction({
      pluginName: callerPlugin,
      feature: entry.feature,
      key: action.key,
      payload: action.payload,
      summary: action.summary,
      requesterId,
      ...target,
      ...(action.choices !== undefined && {
        choiceIds: action.choices.map((choice) => choice.id),
      }),
    });
    const message = {
      channel: target.channelId,
      ...(target.threadTs !== undefined && { thread_ts: target.threadTs }),
      text: action.summary,
      blocks: promptBlocks(action.summary, id, action.choices),
    };
    if (target.conversation === "dm") {
      await client.chat.postMessage(message);
    } else {
      await client.chat.postEphemeral({ ...message, user: requesterId });
    }
  } catch (err) {
    if (id !== undefined) removePendingAction(id);
    const reason = scrub(errorMessage(err));
    logger.warn(
      `[connections] Could not post the confirmation prompt for ${callerPlugin}:${action.key}: ${reason}`,
    );
    return { ok: false, error: `The confirmation prompt could not be posted: ${reason}` };
  }
  logger.info(
    `[connections] Staged action ${callerPlugin}:${action.key} (${id}) for ${entry.requesterId}`,
  );
  return { ok: true };
}
