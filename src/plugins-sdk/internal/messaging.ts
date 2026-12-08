// Messaging surface of the plugin SDK (sibling of users/memory surfaces) — bridge file.

import type { ChatPostMessageArguments } from "@slack/web-api";
import { unfurlOptions } from "../../slack/unfurlOptions.js";
import { logger } from "../../logger.js";
import { completeText } from "../../claude/utilities.js";
import type { CollectedTurn } from "../../claude/resultOutcome.js";
import type {
  AskClaudeOptions,
  AskClaudeResult,
  ClackSdk,
  ClackSdkDeps,
  PluginLogger,
  SendMessageOptions,
  SendMessageResult,
  StartThreadConversationOptions,
} from "../sdk.js";
import type { AttentionLevel, ThreadEngagementOrigin } from "../../sessions.js";

function askClaudeStopReason(turn: CollectedTurn): string {
  if (turn.ok) return "end_turn";
  if (!turn.result) return "unknown";
  return turn.result.subtype === "success" ? "api_error" : turn.result.subtype;
}

export function createMessagingSurface(
  pluginName: string,
  pluginLogger: PluginLogger,
  deps: Pick<
    ClackSdkDeps,
    | "clackQuery"
    | "getSlackClient"
    | "loadRoles"
    | "openDmChannel"
    | "registerThreadSession"
    | "setThreadCreationContext"
    | "startThreadConversation"
  >,
): Pick<
  ClackSdk,
  | "askClaude"
  | "dmOwner"
  | "dmUser"
  | "sendMessage"
  | "startThreadConversation"
  | "engageThread"
  | "setThreadContext"
> {
  return {
    async askClaude(opts: AskClaudeOptions): Promise<AskClaudeResult> {
      const promptParts: string[] = [];
      if (opts.system !== undefined && opts.system.length > 0) {
        promptParts.push(opts.system);
      }
      for (const m of opts.messages) {
        promptParts.push(m.content);
      }
      const prompt = promptParts.join("\n\n");

      const turn = await completeText({ prompt, model: opts.model }, deps.clackQuery);
      if (!turn.ok) pluginLogger.warn(`askClaude turn failed: ${turn.error}`);
      return {
        text: turn.text.trim(),
        stopReason: askClaudeStopReason(turn),
        usage: {
          inputTokens: turn.result?.usage.input_tokens ?? 0,
          outputTokens: turn.result?.usage.output_tokens ?? 0,
        },
      };
    },

    async dmOwner(
      text: string,
      options: { suppressUnfurls?: boolean } = {},
    ): Promise<{ ok: true } | { ok: false; error: string }> {
      const client = deps.getSlackClient();
      if (!client) {
        const error = "Slack client is not connected";
        logger.warn(`[plugin:${pluginName}] dmOwner failed: ${error}`);
        return { ok: false, error };
      }

      const roles = await deps.loadRoles();
      if (!roles.owner) {
        const error = "No owner is configured (set one via the Home Tab)";
        logger.warn(`[plugin:${pluginName}] dmOwner failed: ${error}`);
        return { ok: false, error };
      }

      const dmChannelId = await deps.openDmChannel(client, roles.owner);
      if (!dmChannelId) {
        const error = `Could not open a DM with the owner (${roles.owner})`;
        logger.warn(`[plugin:${pluginName}] dmOwner failed: ${error}`);
        return { ok: false, error };
      }

      try {
        await client.chat.postMessage({
          channel: dmChannelId,
          text,
          ...unfurlOptions(options.suppressUnfurls),
        });
        return { ok: true };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        logger.error(`[plugin:${pluginName}] dmOwner postMessage failed: ${error}`);
        return { ok: false, error };
      }
    },

    async dmUser(
      userId: string,
      text: string,
      options: { suppressUnfurls?: boolean } = {},
    ): Promise<{ ok: true } | { ok: false; error: string }> {
      const client = deps.getSlackClient();
      if (!client) {
        const error = "Slack client is not connected";
        logger.warn(`[plugin:${pluginName}] dmUser failed: ${error}`);
        return { ok: false, error };
      }

      const dmChannelId = await deps.openDmChannel(client, userId);
      if (!dmChannelId) {
        const error = `Could not open a DM with ${userId}`;
        logger.warn(`[plugin:${pluginName}] dmUser failed: ${error}`);
        return { ok: false, error };
      }

      try {
        await client.chat.postMessage({
          channel: dmChannelId,
          text,
          ...unfurlOptions(options.suppressUnfurls),
        });
        return { ok: true };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        logger.error(`[plugin:${pluginName}] dmUser postMessage failed: ${error}`);
        return { ok: false, error };
      }
    },

    async engageThread(
      channel: string,
      threadTs: string,
      opts: {
        attentionLevel?: AttentionLevel;
        origin: ThreadEngagementOrigin;
        creationContext?: string;
      },
    ): Promise<void> {
      if (!opts.attentionLevel || opts.attentionLevel === "off" || !deps.registerThreadSession) {
        return;
      }
      await deps.registerThreadSession(channel, threadTs, {
        attentionLevel: opts.attentionLevel,
        origin: opts.origin,
        ...(opts.creationContext !== undefined && { creationContext: opts.creationContext }),
      });
    },

    async setThreadContext(
      channel: string,
      threadTs: string,
      creationContext: string,
    ): Promise<boolean> {
      if (!deps.setThreadCreationContext) return false;
      return deps.setThreadCreationContext(channel, threadTs, creationContext);
    },

    async sendMessage(opts: SendMessageOptions): Promise<SendMessageResult> {
      const hasText = opts.text !== undefined && opts.text.length > 0;
      const hasBlocks = opts.blocks !== undefined && opts.blocks.length > 0;
      if (!hasText && !hasBlocks) {
        const error = "sendMessage requires text or blocks";
        logger.warn(`[plugin:${pluginName}] sendMessage failed: ${error}`);
        return { ok: false, error };
      }

      const client = deps.getSlackClient();
      if (!client) {
        const error = "Slack client is not connected";
        logger.warn(`[plugin:${pluginName}] sendMessage failed: ${error}`);
        return { ok: false, error };
      }

      try {
        // Cast to the Slack union: it requires text OR blocks non-optional, which
        // we've guaranteed at runtime above but TS can't narrow through the spread.
        const args = {
          channel: opts.channel,
          ...(opts.text !== undefined ? { text: opts.text } : {}),
          ...(opts.blocks !== undefined ? { blocks: opts.blocks } : {}),
          ...(opts.threadTs !== undefined ? { thread_ts: opts.threadTs } : {}),
          ...unfurlOptions(opts.suppressUnfurls),
        } as ChatPostMessageArguments;
        const res = await client.chat.postMessage(args);
        if (!res.ok || typeof res.ts !== "string") {
          const error = `chat.postMessage returned ${res.ok ? "no ts" : "ok=false"}`;
          logger.warn(`[plugin:${pluginName}] sendMessage failed: ${error}`);
          return { ok: false, error };
        }
        return {
          ok: true,
          ts: res.ts,
          channel: typeof res.channel === "string" ? res.channel : opts.channel,
        };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        logger.error(`[plugin:${pluginName}] sendMessage failed: ${error}`);
        return { ok: false, error };
      }
    },

    async startThreadConversation(opts: StartThreadConversationOptions): Promise<void> {
      const run = deps.startThreadConversation;
      if (!run) {
        pluginLogger.warn(
          "startThreadConversation called but no handler was wired into ClackSdkDeps — ignoring",
        );
        return;
      }
      const client = deps.getSlackClient();
      if (!client) {
        pluginLogger.warn(
          "startThreadConversation called before the Slack client connected — ignoring",
        );
        return;
      }
      await run({
        client,
        channel: opts.channel,
        threadTs: opts.threadTs,
        userId: opts.userId,
        pluginName,
        prompt: opts.prompt,
        ...(opts.additionalSystemPrompt !== undefined
          ? { additionalSystemPrompt: opts.additionalSystemPrompt }
          : {}),
        ...(opts.attentionLevel !== undefined ? { attentionLevel: opts.attentionLevel } : {}),
      });
    },
  };
}
