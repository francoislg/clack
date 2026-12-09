import type { WebClient } from "@slack/web-api";
import type { QueryToolContext } from "../types.js";
import { errorResult, textResult } from "../helpers.js";
import { errorMessage } from "../../errors.js";
import { findCodeChannelByChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";

/** The turn's code channel entry and Slack client, or the error result a code-channel tool returns. */
export async function resolveCodeChannelToolEntry(
  ctx: QueryToolContext,
): Promise<
  { entry: CodeChannelEntry; client: WebClient } | { error: ReturnType<typeof errorResult> }
> {
  const channelId = ctx.session.codeChannel?.channelId;
  if (!channelId) return { error: errorResult("This turn is not in a code channel.") };
  if (!ctx.slackClient) {
    return { error: errorResult("No Slack client is available in this context.") };
  }
  const entry = await findCodeChannelByChannel(channelId);
  if (!entry) return { error: errorResult("This code channel is not registered.") };
  return { entry, client: ctx.slackClient };
}

/** Resolves the turn's code channel, runs `action`, and maps its outcome to the tool's message. */
export async function runCodeChannelOutcome<TOutcome extends string>(
  ctx: QueryToolContext,
  messages: Record<TOutcome, string>,
  errorPrefix: string,
  action: (entry: CodeChannelEntry, client: WebClient) => Promise<TOutcome>,
): Promise<ReturnType<typeof errorResult> | ReturnType<typeof textResult>> {
  const resolved = await resolveCodeChannelToolEntry(ctx);
  if ("error" in resolved) return resolved.error;
  const { entry, client } = resolved;
  try {
    const outcome = await action(entry, client);
    return textResult({ outcome, message: messages[outcome] });
  } catch (err) {
    return errorResult(`${errorPrefix}: ${errorMessage(err)}`);
  }
}
