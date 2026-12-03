import type { App } from "@slack/bolt";
import { getVisibleRepos } from "../repoAccess.js";
import { accessRequestFrom, checkConversationAccess } from "../slack/requesterAccess.js";
import type { QueryToolContext } from "../tools/types.js";
import { listOpenCodeChannels, type CodeChannelEntry } from "./registry.js";

export interface VisibleCodeChannelsDeps {
  listOpenCodeChannels: typeof listOpenCodeChannels;
  getVisibleRepos: typeof getVisibleRepos;
  checkConversationAccess: typeof checkConversationAccess;
}

export const defaultVisibleCodeChannelsDeps: VisibleCodeChannelsDeps = {
  listOpenCodeChannels,
  getVisibleRepos,
  checkConversationAccess,
};

/**
 * The open code channels the turn's requester can see: on a repository they can read, and,
 * unless the channel is recorded as public, one they are a member of.
 */
export async function visibleCodeChannels(
  ctx: QueryToolContext,
  client: App["client"],
  deps: VisibleCodeChannelsDeps = defaultVisibleCodeChannelsDeps,
): Promise<CodeChannelEntry[]> {
  const readable = new Set(
    deps.getVisibleRepos(ctx.role, ctx.config.repositories).map((repo) => repo.name),
  );
  const entries = (await deps.listOpenCodeChannels()).filter((entry) => readable.has(entry.repo));
  const request = accessRequestFrom({
    slackClient: client,
    userId: ctx.userId,
    role: ctx.role,
    noRequester: ctx.noRequester,
    session: ctx.session,
  });
  const visible: CodeChannelEntry[] = [];
  for (const entry of entries) {
    if (entry.isPrivate === false) {
      visible.push(entry);
      continue;
    }
    const access = await deps.checkConversationAccess(request, entry.channelId);
    if (access.allowed) visible.push(entry);
  }
  return visible;
}
