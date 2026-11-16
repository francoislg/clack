import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { findItemCommentRoot, listRefField, openListItem } from "../listTools.js";
import { defaultListApi, type ListApi } from "../../slack/lists.js";
import { defaultListCommentsApi, type ListCommentsApi } from "../../slack/listComments.js";

export const MAX_COMMENT_CHARS = 4000;

/** `comment_on_list_item` — posts one comment, as Clack, in a List item's comment thread. */
export function createCommentOnListItemTool(
  ctx: QueryToolContext,
  api: ListApi = defaultListApi,
  comments: ListCommentsApi = defaultListCommentsApi,
) {
  return tool(
    "comment_on_list_item",
    "Post one comment, as Clack, in the comment thread of a Slack List item or sub-task. Text is Slack mrkdwn: <@U…> tags a person and notifies them. Pass the List id or URL and the item id (Rec…); a List URL that carries record_id needs no item id. Max 4,000 characters. Never changes the List's items.",
    {
      list: listRefField,
      item_id: z
        .string()
        .optional()
        .describe("Item id (Rec…). Optional when the List URL carries record_id"),
      text: z.string().describe("Comment text (Slack mrkdwn)"),
    },
    async (args) => {
      if (args.text.trim() === "") return errorResult("Comment text is empty.");
      if (args.text.length > MAX_COMMENT_CHARS) {
        return errorResult(
          `Comment text is ${args.text.length} characters; the limit is ${MAX_COMMENT_CHARS}.`,
        );
      }

      const opened = await openListItem(ctx, args.list, args.item_id, "write");
      if (!opened.ok) return opened.error;
      const { client, listId, itemId } = opened;

      const root = await findItemCommentRoot(api, comments, client, listId, itemId);
      if (!root.ok) return root.error;

      const posted = await comments.postComment(client, listId, root.rootTs, args.text);
      if (!posted.ok) return errorResult(posted.error);

      return textResult({ list_id: listId, item_id: itemId, comment_ts: posted.value });
    },
  );
}
