import { z } from "zod";
import type { QueryToolContext } from "./types.js";
import { errorResult } from "./helpers.js";
import { listErrorMessage, type ListApi, type ListInfo } from "../slack/lists.js";
import type { ListCommentsApi } from "../slack/listComments.js";
import type { ListItemDetail } from "../slack/listTypes.js";
import { FILE_ACCESS_DENIED_MESSAGE } from "../slack/requesterAccess.js";
import { resolveRefForReader } from "./resolveRefForReader.js";
import { parseSlackRef } from "../slack/slackRefs.js";

type SlackClient = NonNullable<QueryToolContext["slackClient"]>;
type ToolError = ReturnType<typeof errorResult>;

export const LIST_READ_ONLY_MESSAGE =
  "Clack can only read that List. It must be shared with edit access to a channel Clack is in.";

export const NO_ITEM_ID_MESSAGE = "No item id. Pass item_id, or a List URL that carries record_id.";

export const listRefField = z.string().describe("List id (F…) or Slack List URL");

/** `{ column, value }` pairs; an array because a served tool schema cannot carry a record. */
export const listFieldsField = z
  .array(
    z.object({
      column: z.string().min(1).describe("Column name, exactly as read_list reports it"),
      value: z
        .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
        .describe(
          "Cell value: text, number, true/false, a date as YYYY-MM-DD, a select option label, a user or channel id, or a list of those for multi-value columns",
        ),
    }),
  )
  .min(1);

export type OpenedList =
  | { ok: true; client: SlackClient; listId: string; itemId: string | undefined }
  | { ok: false; error: ToolError };

/**
 * The gate every List tool passes before any List call: a Slack client, a valid List reference,
 * the requester's access to the List, and, for a write, the bot's own edit access.
 */
export async function openList(
  ctx: QueryToolContext,
  ref: string,
  access: "read" | "write",
): Promise<OpenedList> {
  if (!ctx.slackClient) {
    return { ok: false, error: errorResult("Slack client is not available in this context") };
  }
  const client = ctx.slackClient;

  const resolved = await resolveRefForReader(ctx, ref, ["list"], { alwaysCheckAccess: true });
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const verdict = resolved.access;
  if (verdict === undefined) {
    return { ok: false, error: errorResult(FILE_ACCESS_DENIED_MESSAGE) };
  }
  if (access === "write" && verdict.botAccess === "read") {
    return { ok: false, error: errorResult(LIST_READ_ONLY_MESSAGE) };
  }
  return { ok: true, client, listId: resolved.ref.id, itemId: resolved.itemId };
}

export type OpenedListItem =
  | { ok: true; client: SlackClient; listId: string; itemId: string }
  | { ok: false; error: ToolError };

/** openList plus the item id: the explicit `item_id`, else the URL's record_id; none is an error before any Slack call. */
export async function openListItem(
  ctx: QueryToolContext,
  ref: string,
  itemIdArg: string | undefined,
  access: "read" | "write",
): Promise<OpenedListItem> {
  const explicitItemId = itemIdArg?.trim();
  const parsed = parseSlackRef(ref);
  if (!explicitItemId && parsed?.type === "file" && parsed.itemId === undefined) {
    return { ok: false, error: errorResult(NO_ITEM_ID_MESSAGE) };
  }

  const opened = await openList(ctx, ref, access);
  if (!opened.ok) return opened;
  const itemId = explicitItemId || opened.itemId;
  if (!itemId) return { ok: false, error: errorResult(NO_ITEM_ID_MESSAGE) };
  return { ok: true, client: opened.client, listId: opened.listId, itemId };
}

export type FoundCommentRoot = { ok: true; rootTs: string } | { ok: false; error: ToolError };

/** The ts of an item's comment-thread root, found from the item's `date_created`. */
export async function findItemCommentRoot(
  api: ListApi,
  comments: ListCommentsApi,
  client: SlackClient,
  listId: string,
  itemId: string,
): Promise<FoundCommentRoot> {
  let item: ListItemDetail;
  try {
    item = await api.getItem(client, listId, itemId);
  } catch (error) {
    return { ok: false, error: errorResult(listErrorMessage("read item", error)) };
  }
  const root = await comments.findCommentRoot(client, listId, itemId, item.dateCreated);
  if (!root.ok) return { ok: false, error: errorResult(root.error) };
  return { ok: true, rootTs: root.value };
}

export type LoadedListInfo = { ok: true; info: ListInfo } | { ok: false; error: ToolError };

/** The List's schema, or the Claude-facing read error. */
export async function loadListInfo(
  api: ListApi,
  client: SlackClient,
  listId: string,
): Promise<LoadedListInfo> {
  try {
    return { ok: true, info: await api.getListInfo(client, listId) };
  } catch (error) {
    return { ok: false, error: errorResult(listErrorMessage("read", error)) };
  }
}
