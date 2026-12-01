import { findRepoByName, getConfig } from "../config.js";
import { canRequestChanges } from "../permissions.js";
import { canReadRepo, canWriteRepo } from "../repoAccess.js";
import { getRole, type UserRole } from "../roles.js";
import { type CodeChannelEntry, findCodeChannelByChannel } from "./registry.js";

/** What a user can do in one code channel: steer it as a dev, as a helper, or neither. */
export type CodeChannelAccess = "dev" | "helper" | "none";

export interface CodeChannelAccessDeps {
  getRole: typeof getRole;
  getConfig: typeof getConfig;
  findRepoByName: typeof findRepoByName;
  canReadRepo: typeof canReadRepo;
  canWriteRepo: typeof canWriteRepo;
}

export const defaultCodeChannelAccessDeps: CodeChannelAccessDeps = {
  getRole,
  getConfig,
  findRepoByName,
  canReadRepo,
  canWriteRepo,
};

/**
 * Resolves a user's access to one code channel. The caller passes the user's role: a listener
 * passes `getRole(user)`, a turn its resolved role. A helper counts only while whoever added
 * them is still dev+ with write access to the channel's repository.
 */
export async function resolveCodeChannelAccess(
  user: { userId: string; role: UserRole },
  entry: CodeChannelEntry,
  deps: CodeChannelAccessDeps = defaultCodeChannelAccessDeps,
): Promise<CodeChannelAccess> {
  if (entry.archivedAt !== undefined) return "none";
  const repo = deps.findRepoByName(entry.repo, deps.getConfig());
  if (!repo || !deps.canReadRepo(user.role, repo)) return "none";
  if (canRequestChanges(user.role) && deps.canWriteRepo(user.role, repo)) return "dev";
  const helper = entry.helpers?.find((h) => h.userId === user.userId);
  if (helper) {
    const granter = await deps.getRole(helper.grantedBy);
    if (canRequestChanges(granter) && deps.canWriteRepo(granter, repo)) return "helper";
  }
  return "none";
}

export interface TurnCodeChannelAccessDeps {
  findCodeChannelByChannel: typeof findCodeChannelByChannel;
  resolveCodeChannelAccess: typeof resolveCodeChannelAccess;
}

export const defaultTurnCodeChannelAccessDeps: TurnCodeChannelAccessDeps = {
  findCodeChannelByChannel,
  resolveCodeChannelAccess,
};

/** A code-channel turn's access: resolved from the channel's registry entry, `none` when the channel is unknown. */
export async function resolveTurnCodeChannelAccess(
  user: { userId: string; role: UserRole },
  channelId: string,
  deps: TurnCodeChannelAccessDeps = defaultTurnCodeChannelAccessDeps,
): Promise<CodeChannelAccess> {
  const entry = await deps.findCodeChannelByChannel(channelId);
  if (!entry) return "none";
  return deps.resolveCodeChannelAccess(user, entry);
}
