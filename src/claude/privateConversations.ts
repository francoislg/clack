/**
 * Picks which Claude conversation a turn in a thread resumes: the thread's
 * shared conversation, or a requester's own private one kept apart from it.
 */

/** A requester's own Claude conversation in a thread, kept apart from the shared one. */
export interface PrivateConversation {
  userId: string;
  sdkSessionId?: string;
  lastSeenThreadTs?: string;
  /** Names of connection-bound MCP servers the owner attached in this thread. */
  attachedServers?: string[];
}

/** The conversation fields of a session the selector reads. */
export interface ConversationState {
  sdkSessionId?: string;
  lastSeenThreadTs?: string;
  privateConversations?: readonly PrivateConversation[];
}

export type ConversationChoice =
  | { kind: "shared"; resumeId?: string; fork: false; lastSeenThreadTs?: string }
  | {
      kind: "private";
      ownerId: string;
      resumeId?: string;
      fork: boolean;
      lastSeenThreadTs?: string;
    };

function sharedChoice(state: ConversationState): ConversationChoice {
  return {
    kind: "shared",
    fork: false,
    ...(state.sdkSessionId !== undefined && { resumeId: state.sdkSessionId }),
    ...(state.lastSeenThreadTs !== undefined && { lastSeenThreadTs: state.lastSeenThreadTs }),
  };
}

/**
 * Selects the conversation a requester's turn runs in. `requesterId` is the turn's connection
 * user (a scheduled run's job creator), and `addressed` is also true for a scheduled run:
 * - no requester → the shared conversation;
 * - an unaddressed turn → always the shared conversation, even for a requester
 *   who has a private one;
 * - the requester has a private conversation → it, resumed without forking
 *   (whether or not the full feature is on);
 * - full feature on → a new private conversation, forked from the shared one
 *   when it exists (with its `lastSeenThreadTs`), otherwise fresh;
 * - otherwise → the shared conversation.
 */
export function selectConversation(
  state: ConversationState,
  requesterId: string | null,
  hasFullFeature: boolean,
  addressed: boolean,
): ConversationChoice {
  if (requesterId === null) return sharedChoice(state);
  if (!addressed) return sharedChoice(state);

  const entry = state.privateConversations?.find((c) => c.userId === requesterId);
  if (entry) {
    return {
      kind: "private",
      ownerId: requesterId,
      fork: false,
      ...(entry.sdkSessionId !== undefined && { resumeId: entry.sdkSessionId }),
      ...(entry.lastSeenThreadTs !== undefined && { lastSeenThreadTs: entry.lastSeenThreadTs }),
    };
  }

  if (hasFullFeature) {
    if (state.sdkSessionId !== undefined) {
      return {
        kind: "private",
        ownerId: requesterId,
        resumeId: state.sdkSessionId,
        fork: true,
        ...(state.lastSeenThreadTs !== undefined && { lastSeenThreadTs: state.lastSeenThreadTs }),
      };
    }
    return { kind: "private", ownerId: requesterId, fork: false };
  }

  return sharedChoice(state);
}

/** Returns a new list with `entry` replacing its user's entry, or appended when absent. */
export function withPrivateConversation(
  list: readonly PrivateConversation[] | undefined,
  entry: PrivateConversation,
): PrivateConversation[] {
  const current = list ?? [];
  if (!current.some((c) => c.userId === entry.userId)) return [...current, entry];
  return current.map((c) => (c.userId === entry.userId ? entry : c));
}
