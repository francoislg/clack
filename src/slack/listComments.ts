import type { App } from "@slack/bolt";
import { z } from "zod";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { slackErrorCode } from "../slackErrors.js";

/**
 * Comments on Slack List items. A List file `F…` has a hidden thread-only conversation
 * `C…` with the same suffix; each List item has a root message there (user `USLACKBOT`,
 * subtype `list_record_comment`, `slack_list.list_record_id` = item id) and the item's
 * comments are thread replies to it. This is undocumented Slack behavior; it lives only
 * in this module.
 */

type SlackClient = App["client"];

export type CommentResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ListComment {
  user: string;
  text: string;
  ts: string;
}

export interface ListCommentsPage {
  comments: ListComment[];
  nextCursor: string | undefined;
}

const UNREACHABLE = "This item's comments cannot be reached";
const PAGE_LIMIT = 200;
const COMMENTS_PAGE_SIZE = 100;
const MAX_SCAN_PAGES = 5;
const WINDOW_AFTER_SECONDS = 60;

const optionalString = z.string().optional().catch(undefined);

const messageSchema = z.object({
  ts: z.string(),
  user: optionalString,
  bot_id: optionalString,
  text: optionalString,
  slack_list: z.object({ list_record_id: optionalString }).optional().catch(undefined),
});

type SlackMessage = z.infer<typeof messageSchema>;

const responseMetadataSchema = z
  .object({ next_cursor: optionalString })
  .optional()
  .catch(undefined);

const messagesResponseSchema = z.object({
  messages: z.array(z.unknown()).optional().catch(undefined),
  response_metadata: responseMetadataSchema,
});

const postResponseSchema = z.object({ ts: optionalString });

export function commentConversationId(listId: string): string {
  return `C${listId.slice(1)}`;
}

interface MessagesPage {
  messages: SlackMessage[];
  nextCursor: string | undefined;
}

function parseMessagesPage(method: string, response: unknown): MessagesPage {
  const parsed = messagesResponseSchema.safeParse(response);
  if (!parsed.success) {
    logger.warn(`[listComments] unexpected ${method} response shape: ${parsed.error.message}`);
    return { messages: [], nextCursor: undefined };
  }
  const messages: SlackMessage[] = [];
  for (const entry of parsed.data.messages ?? []) {
    const message = messageSchema.safeParse(entry);
    if (message.success) messages.push(message.data);
  }
  const cursor = parsed.data.response_metadata?.next_cursor;
  return { messages, nextCursor: cursor ? cursor : undefined };
}

function failure<T>(context: string, error: unknown): CommentResult<T> {
  const code = slackErrorCode(error instanceof Error ? error : undefined);
  const message = code
    ? `${UNREACHABLE} (Slack error: ${code}).`
    : `${UNREACHABLE}: ${errorMessage(error)}`;
  logger.warn(`[listComments] ${context} failed:`, message);
  return { ok: false, error: message };
}

function findRecord(messages: SlackMessage[], itemId: string): string | undefined {
  return messages.find((message) => message.slack_list?.list_record_id === itemId)?.ts;
}

export async function findCommentRoot(
  client: SlackClient,
  listId: string,
  itemId: string,
  dateCreated: number | undefined,
): Promise<CommentResult<string>> {
  const channel = commentConversationId(listId);
  try {
    if (dateCreated !== undefined) {
      const response = await client.conversations.history({
        channel,
        oldest: String(dateCreated - 1),
        latest: String(dateCreated + WINDOW_AFTER_SECONDS),
        inclusive: true,
        limit: PAGE_LIMIT,
      });
      const ts = findRecord(parseMessagesPage("conversations.history", response).messages, itemId);
      if (ts) return { ok: true, value: ts };
    }

    let cursor: string | undefined;
    for (let page = 0; page < MAX_SCAN_PAGES; page++) {
      const response = await client.conversations.history({
        channel,
        limit: PAGE_LIMIT,
        ...(cursor ? { cursor } : {}),
      });
      const parsed = parseMessagesPage("conversations.history", response);
      const ts = findRecord(parsed.messages, itemId);
      if (ts) return { ok: true, value: ts };
      cursor = parsed.nextCursor;
      if (!cursor) break;
    }
  } catch (error) {
    return failure(`findCommentRoot(${listId}, ${itemId})`, error);
  }

  const error = `${UNREACHABLE}: no comment thread found for item ${itemId}.`;
  logger.warn(`[listComments] findCommentRoot(${listId}, ${itemId}) failed:`, error);
  return { ok: false, error };
}

export async function readComments(
  client: SlackClient,
  listId: string,
  rootTs: string,
  cursor?: string,
): Promise<CommentResult<ListCommentsPage>> {
  try {
    const response = await client.conversations.replies({
      channel: commentConversationId(listId),
      ts: rootTs,
      limit: COMMENTS_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    });
    const page = parseMessagesPage("conversations.replies", response);
    const comments = page.messages
      .filter((message) => message.ts !== rootTs)
      .map((message) => ({
        user: message.user ?? message.bot_id ?? "",
        text: message.text ?? "",
        ts: message.ts,
      }));
    return { ok: true, value: { comments, nextCursor: page.nextCursor } };
  } catch (error) {
    return failure(`readComments(${listId}, ${rootTs})`, error);
  }
}

export async function postComment(
  client: SlackClient,
  listId: string,
  rootTs: string,
  text: string,
): Promise<CommentResult<string>> {
  try {
    const response = await client.chat.postMessage({
      channel: commentConversationId(listId),
      thread_ts: rootTs,
      text,
    });
    const parsed = postResponseSchema.safeParse(response);
    const ts = parsed.success ? parsed.data.ts : undefined;
    if (!ts) {
      const error = `${UNREACHABLE}: Slack returned no timestamp for the posted comment.`;
      logger.warn(`[listComments] postComment(${listId}, ${rootTs}) failed:`, error);
      return { ok: false, error };
    }
    return { ok: true, value: ts };
  } catch (error) {
    return failure(`postComment(${listId}, ${rootTs})`, error);
  }
}

/** The comment-thread calls, injectable so the comment tools can stub them. */
export interface ListCommentsApi {
  findCommentRoot: typeof findCommentRoot;
  readComments: typeof readComments;
  postComment: typeof postComment;
}

export const defaultListCommentsApi: ListCommentsApi = {
  findCommentRoot,
  readComments,
  postComment,
};
