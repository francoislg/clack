import type { App } from "@slack/bolt";

/**
 * Process-wide cache for the bot's Slack identity. The token never changes during a
 * process's lifetime, so a single `auth.test` per process is enough.
 */

interface BotIdentity {
  botUserId: string;
  botId: string | undefined;
  /** The workspace (team) the bot token belongs to. */
  teamId: string | undefined;
}

let cached: BotIdentity | undefined;

export async function getBotIdentity(client: App["client"]): Promise<BotIdentity> {
  if (cached) return cached;
  const result = await client.auth.test();
  cached = {
    botUserId: result.user_id ?? "",
    botId: typeof result.bot_id === "string" ? result.bot_id : undefined,
    teamId: typeof result.team_id === "string" && result.team_id ? result.team_id : undefined,
  };
  return cached;
}

export async function getBotUserId(client: App["client"]): Promise<string> {
  return (await getBotIdentity(client)).botUserId;
}

/** Removes every `<@botUserId>` mention (and the whitespace after it) from `text`, then trims. */
export function stripBotMention(text: string, botUserId: string): string {
  return text.replace(new RegExp(`<@${botUserId}>\\s*`, "g"), "").trim();
}

/** Test-only: clear the cache. */
export function _resetForTesting(): void {
  cached = undefined;
}
