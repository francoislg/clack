import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { findItemCommentRoot, listRefField, openListItem } from "../listTools.js";
import { defaultListApi, type ListApi } from "../../slack/lists.js";
import { defaultListCommentsApi, type ListCommentsApi } from "../../slack/listComments.js";

/** `read_list_item_comments` — the comment thread of one List item, once the requester's access to the List is confirmed. */
export function createReadListItemCommentsTool(
  ctx: QueryToolContext,
  api: ListApi = defaultListApi,
  comments: ListCommentsApi = defaultListCommentsApi,
) {
  return tool(
    "read_list_item_comments",
    "Read the comment thread of one Slack List item or sub-task, oldest first: each comment's author (user id), text and ts. Pass the List id or URL and the item id (Rec…); a List URL that carries record_id needs no item id. Pass next_cursor back as cursor for the next page.",
    {
      list: listRefField,
      item_id: z
        .string()
        .optional()
        .describe("Item id (Rec…). Optional when the List URL carries record_id"),
      cursor: z.string().optional().describe("next_cursor from a previous call"),
    },
    async (args) => {
      const opened = await openListItem(ctx, args.list, args.item_id, "read");
      if (!opened.ok) return opened.error;
      const { client, listId, itemId } = opened;

      const root = await findItemCommentRoot(api, comments, client, listId, itemId);
      if (!root.ok) return root.error;

      const page = await comments.readComments(client, listId, root.rootTs, args.cursor);
      if (!page.ok) return errorResult(page.error);

      return textResult({
        list_id: listId,
        item_id: itemId,
        comments: page.value.comments,
        ...(page.value.nextCursor !== undefined && { next_cursor: page.value.nextCursor }),
      });
    },
  );
}
