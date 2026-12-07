import type { App } from "@slack/bolt";
import type { AskClaudeOptions } from "../../claude/index.js";
import { getUserRecord } from "../../userRegistry.js";
import type { SessionInfo } from "../activeSessions.js";
import { getUserInfo } from "../userCache.js";
import { getHandlerClaudeOptions } from "./handlerResponse.js";
import { requesterGithubUsername } from "./requesterGithub.js";

export interface ClickerTurnDeps {
  getUserInfo: typeof getUserInfo;
  getUserRecord: typeof getUserRecord;
  getHandlerClaudeOptions: (info: SessionInfo) => Promise<AskClaudeOptions>;
}

export const defaultClickerTurnDeps: ClickerTurnDeps = {
  getUserInfo,
  getUserRecord,
  getHandlerClaudeOptions,
};

export interface ClickerTurn {
  sessionInfo: SessionInfo;
  claudeOptions: AskClaudeOptions;
}

/**
 * A button that continues a session runs its turn as the person who clicked it, the way a typed
 * thread reply runs as its author: their role, Claude options and requester identity. Delivery
 * keeps the session's channel, thread and DM coordinates.
 */
export async function prepareClickerTurn(
  client: App["client"],
  sessionInfo: SessionInfo,
  clickerId: string,
  deps: ClickerTurnDeps = defaultClickerTurnDeps,
): Promise<ClickerTurn> {
  const actingInfo: SessionInfo = { ...sessionInfo, userId: clickerId };
  const [claudeOptions, userInfo, githubUsername] = await Promise.all([
    deps.getHandlerClaudeOptions(actingInfo),
    deps.getUserInfo(client, clickerId),
    requesterGithubUsername(deps.getUserRecord, clickerId),
  ]);
  return {
    sessionInfo: actingInfo,
    claudeOptions: {
      ...claudeOptions,
      requester: {
        userId: clickerId,
        username: userInfo?.username,
        displayName: userInfo?.displayName,
        githubUsername,
      },
    },
  };
}
