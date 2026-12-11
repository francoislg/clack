/**
 * Turn contexts core issues to plugin tool calls. A context is live only while its call runs,
 * so a plugin can't build a valid one or reuse one outside the call it was handed to.
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { TurnContext } from "../plugins-sdk/sdk.js";
import type { ConversationKind } from "./gate.js";

export interface CallContextEntry {
  requesterId: string | null;
  conversation: ConversationKind;
  pluginName: string;
  /** Registered feature id (`<plugin>:<key>`) of the calling tool, when it requires a connection. */
  feature?: string;
  /** Whose connection `connections.fetch` uses; defaults to `requesterId`. */
  grantUserId?: string;
  /** The conversation the turn runs in, where a staged action's confirmation prompt goes. */
  thread?: { channelId: string; threadTs?: string };
  /** A run of a cron job with a creator; `requesterId` is the creator. */
  scheduled?: boolean;
  /** The Clack session the call runs in; absent outside a session (a staged-action executor). */
  sessionId?: string;
  /** Set when the turn runs in this user's private conversation (see `selectConversation`). */
  privateConversationOwner?: string;
}

const turnContextZod = z.object({
  callId: z.string(),
  requesterId: z.string().nullable(),
  conversation: z.string(),
});

const live = new Map<string, CallContextEntry>();

export function issueCallContext(entry: CallContextEntry): TurnContext {
  const callId = randomUUID();
  live.set(callId, { ...entry });
  return { requesterId: entry.requesterId, conversation: entry.conversation, callId };
}

export function endCallContext(callId: string): void {
  live.delete(callId);
}

/** The stored entry for a live context whose fields match what core issued; otherwise undefined. */
export function lookupCallContext(ctx: unknown): CallContextEntry | undefined {
  const parsed = turnContextZod.safeParse(ctx);
  if (!parsed.success) return undefined;
  const { callId, requesterId, conversation } = parsed.data;
  const entry = live.get(callId);
  if (!entry) return undefined;
  if (requesterId !== entry.requesterId || conversation !== entry.conversation) return undefined;
  return entry;
}

/** Issue a context, run `run` with it, and end the context however `run` finishes. */
export async function withCallContext<T>(
  entry: CallContextEntry,
  run: (ctx: TurnContext) => Promise<T>,
): Promise<T> {
  const ctx = issueCallContext(entry);
  try {
    return await run(ctx);
  } finally {
    endCallContext(ctx.callId);
  }
}

export function resetCallContextsForTesting(): void {
  live.clear();
}
