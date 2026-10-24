import { tool } from "@anthropic-ai/claude-agent-sdk";
import { textResult, errorResult, type ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { listLabels } from "../gmailApi.js";
import { CONTENT_GUIDANCE } from "../emailView.js";

/** The `list_gmail_labels` tool: the requester's Gmail labels. */
export function createListGmailLabelsTool(sdk: Pick<ClackSdk, "connections">) {
  return tool(
    "list_gmail_labels",
    "List the requester's Gmail labels, each with its id, name and whether it is a system label (INBOX, UNREAD, …) or one the user made. Pass a name or id as search_gmail's label. " +
      CONTENT_GUIDANCE,
    {},
    async (_args, ctx) => {
      const labels = await listLabels(sdk, ctx);
      if (!labels.ok) return errorResult(labels.error);
      return textResult({
        labels: labels.value.map(({ id, name, type }) => ({
          id,
          name,
          type: type === "system" ? "system" : "user",
        })),
      });
    },
  );
}
