import type { App } from "@slack/bolt";
import { getVisibleRepos } from "../repoAccess.js";
import { accessRequestFrom, checkConversationAccess } from "../slack/requesterAccess.js";
import type { QueryToolContext } from "../tools/types.js";
import { listOpenCodeChannels, type CodeChannelEntry } from "./registry.js";

export interface FilterVisibleCodeChannelsDeps {
  getVisibleRepos: typeof getVisibleRepos;
  checkConversationAccess: typeof checkConversationAccess;
}

export const defaultFilterVisibleCodeChannelsDeps: FilterVisibleCodeChannelsDeps = {
  getVisibleRepos,
  checkConversationAccess,
};

export interface VisibleCodeChannelsDeps extends FilterVisibleCodeChannelsDeps {
  listOpenCodeChannels: typeof listOpenCodeChannels;
}

export const defaultVisibleCodeChannelsDeps: VisibleCodeChannelsDeps = {
  listOpenCodeChannels,
  getVisibleRepos,
  checkConversationAccess,
};

/**
 * The given code channels the turn's requester can see: on a repository they can read, and,
 * unless the channel is recorded as public, one they are a member of. A failed access check
 * hides the channel.
 */
export async function filterVisibleCodeChannels(
  ctx: QueryToolContext,
  client: App["client"],
  entries: CodeChannelEntry[],
  deps: FilterVisibleCodeChannelsDeps = defaultFilterVisibleCodeChannelsDeps,
): Promise<CodeChannelEntry[]> {
  const readable = new Set(
    deps.getVisibleRepos(ctx.role, ctx.config.repositories).map((repo) => repo.name),
  );
  const candidates = entries.filter((entry) => readable.has(entry.repo));
  const request = accessRequestFrom({
    slackClient: client,
    userId: ctx.userId,
    role: ctx.role,
    noRequester: ctx.noRequester,
    session: ctx.session,
  });
  const checked = await Promise.all(
    candidates.map(async (entry) =>
      entry.isPrivate === false ||
      (await deps.checkConversationAccess(request, entry.channelId)).allowed
        ? entry
        : null,
    ),
  );
  return checked.filter((entry): entry is CodeChannelEntry => entry !== null);
}

/**
 * The open code channels the turn's requester can see: on a repository they can read, and,
 * unless the channel is recorded as public, one they are a member of.
 */
export async function visibleCodeChannels(
  ctx: QueryToolContext,
  client: App["client"],
  deps: VisibleCodeChannelsDeps = defaultVisibleCodeChannelsDeps,
): Promise<CodeChannelEntry[]> {
  return filterVisibleCodeChannels(ctx, client, await deps.listOpenCodeChannels(), deps);
}
