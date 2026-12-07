import { errorResult } from "./helpers.js";
import { isPluginRequester } from "../changeOutcomeListeners.js";
import type { QueryToolContext } from "./types.js";

/**
 * The Slack client a code-channel overview tool acts with for a Slack-user requester, or the
 * error result to return: `refusal` for a plugin or system turn, or a missing Slack client.
 */
export function slackRequesterClient(
  ctx: QueryToolContext,
  refusal: string,
):
  | { client: NonNullable<QueryToolContext["slackClient"]> }
  | { refused: ReturnType<typeof errorResult> } {
  if (ctx.noRequester === true || isPluginRequester(ctx.userId)) {
    return { refused: errorResult(refusal) };
  }
  if (!ctx.slackClient) {
    return { refused: errorResult("No Slack client is available in this context.") };
  }
  return { client: ctx.slackClient };
}
