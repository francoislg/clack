import type { RespondFn } from "@slack/bolt";
import type { WebClient } from "@slack/web-api";
import { findRepoByName, getConfig } from "../config.js";
import { t } from "../i18n/t.js";
import { canRequestChanges } from "../permissions.js";
import { canReadRepo, canWriteRepo } from "../repoAccess.js";
import { getRole } from "../roles.js";
import { resolveCodeChannelAccess } from "./access.js";
import {
  addCodeChannelHelper,
  type CodeChannelEntry,
  removeCodeChannelHelper,
} from "./registry.js";

export interface HelpersCommandDeps {
  getRole: typeof getRole;
  getConfig: typeof getConfig;
  findRepoByName: typeof findRepoByName;
  canReadRepo: typeof canReadRepo;
  canWriteRepo: typeof canWriteRepo;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
  addCodeChannelHelper: typeof addCodeChannelHelper;
  removeCodeChannelHelper: typeof removeCodeChannelHelper;
}

export const defaultHelpersCommandDeps: HelpersCommandDeps = {
  getRole,
  getConfig,
  findRepoByName,
  canReadRepo,
  canWriteRepo,
  resolveCodeChannelAccess,
  addCodeChannelHelper,
  removeCodeChannelHelper,
};

const MENTION_RE = /^<@([UW][A-Z0-9]+)(?:\|[^>]*)?>$/;
const BARE_ID_RE = /^[UW][A-Z0-9]+$/;

/** Parses a `/helpers` target: `<@U…|name>`, `<@U…>` or a bare `U…`/`W…` id; null otherwise. */
export function parseHelperTarget(text: string): string | null {
  const trimmed = text.trim();
  const mention = MENTION_RE.exec(trimmed);
  if (mention) return mention[1] ?? null;
  return BARE_ID_RE.test(trimmed) ? trimmed : null;
}

/** Answers `/helpers`: lists the channel's helpers, or adds or removes one (devs only). */
export async function handleHelpersCommand(
  args: {
    client: WebClient;
    entry: CodeChannelEntry;
    userId: string;
    text: string;
    respond: RespondFn;
  },
  deps: HelpersCommandDeps = defaultHelpersCommandDeps,
): Promise<void> {
  const { client, entry, userId, respond } = args;
  const reply = async (text: string): Promise<void> => {
    await respond({ response_type: "ephemeral", text });
  };
  const text = args.text.trim();

  if (text === "") {
    const helpers = entry.helpers ?? [];
    if (helpers.length === 0) {
      await reply(t("codeChannels.helpers_none"));
      return;
    }
    const list = helpers
      .map((h) => t("codeChannels.helpers_list_line", { user: h.userId, by: h.grantedBy }))
      .join("\n");
    await reply(t("codeChannels.helpers_list", { list }));
    return;
  }

  const match = /^(\S+)\s*([\s\S]*)$/.exec(text);
  const verb = match?.[1]?.toLowerCase();
  if (verb !== "add" && verb !== "remove") {
    await reply(t("codeChannels.helpers_usage"));
    return;
  }

  const access = await deps.resolveCodeChannelAccess(
    { userId, role: await deps.getRole(userId) },
    entry,
  );
  if (access !== "dev") {
    await reply(t("codeChannels.dev_only"));
    return;
  }

  const target = parseHelperTarget(match?.[2] ?? "");
  if (!target) {
    await reply(t("codeChannels.helpers_usage"));
    return;
  }

  if (verb === "add") {
    const targetRole = await deps.getRole(target);
    const repo = deps.findRepoByName(entry.repo, deps.getConfig());
    if (repo && canRequestChanges(targetRole) && deps.canWriteRepo(targetRole, repo)) {
      await reply(t("codeChannels.helpers_is_dev", { user: target }));
      return;
    }
    if (!repo || !deps.canReadRepo(targetRole, repo)) {
      await reply(t("codeChannels.helpers_no_read", { user: target }));
      return;
    }
    const added = await deps.addCodeChannelHelper(entry.channelId, {
      userId: target,
      grantedBy: userId,
      grantedAt: new Date().toISOString(),
    });
    if (!added) {
      await reply(t("codeChannels.helpers_already", { user: target }));
      return;
    }
    await client.chat.postMessage({
      channel: entry.channelId,
      text: t("codeChannels.helpers_added", { dev: userId, user: target }),
    });
    return;
  }

  const removed = await deps.removeCodeChannelHelper(entry.channelId, target);
  if (!removed) {
    await reply(t("codeChannels.helpers_not_helper", { user: target }));
    return;
  }
  await client.chat.postMessage({
    channel: entry.channelId,
    text: t("codeChannels.helpers_removed", { dev: userId, user: target }),
  });
}
