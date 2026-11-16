import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { listRefField, openListItem } from "../listTools.js";
import { defaultListApi, listErrorMessage, type ListApi } from "../../slack/lists.js";
import { fromFields } from "../../slack/listCells.js";

/** `get_list_item` — one item of a List, once the requester's access to the List is confirmed. */
export function createGetListItemTool(ctx: QueryToolContext, api: ListApi = defaultListApi) {
  return tool(
    "get_list_item",
    "Read one item of a Slack List, each cell keyed by column name. Pass the List id or URL and the item id (Rec…); a List URL that carries record_id needs no item id. Returns the item's sub-tasks (subtasks) and, for a sub-task, its parent_item_id.",
    {
      list: listRefField,
      item_id: z
        .string()
        .optional()
        .describe("Item id (Rec…). Optional when the List URL carries record_id"),
    },
    async (args) => {
      const opened = await openListItem(ctx, args.list, args.item_id, "read");
      if (!opened.ok) return opened.error;
      const { client, listId, itemId } = opened;

      try {
        const [info, item] = await Promise.all([
          api.getListInfo(client, listId),
          api.getItem(client, listId, itemId),
        ]);
        return textResult({
          list_id: listId,
          item_id: itemId,
          ...(item.parentId !== undefined && { parent_item_id: item.parentId }),
          fields: fromFields(info.columns, item.fields),
          subtasks: item.subtasks.map((s) => ({
            item_id: s.id,
            fields: fromFields(info.columns, s.fields),
          })),
        });
      } catch (error) {
        return errorResult(listErrorMessage("read item", error));
      }
    },
  );
}
