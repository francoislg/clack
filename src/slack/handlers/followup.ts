import type { App, BlockAction } from "@slack/bolt";
import { logger } from "../../logger.js";
import { getSession, appendUserMessage } from "../../sessions.js";
import { decodeActionValue } from "../blocks.js";
import { activeSessions } from "../activeSessions.js";
import { executeAndDeliver } from "./handlerResponse.js";
import { prepareClickerTurn } from "./clickerTurn.js";

export interface FollowupDeps {
  getSession: typeof getSession;
  appendUserMessage: typeof appendUserMessage;
  decodeActionValue: typeof decodeActionValue;
  restoreSession: typeof activeSessions.restore;
  executeAndDeliver: typeof executeAndDeliver;
  prepareClickerTurn: typeof prepareClickerTurn;
}

export const defaultFollowupDeps: FollowupDeps = {
  getSession,
  appendUserMessage,
  decodeActionValue,
  restoreSession: activeSessions.restore.bind(activeSessions),
  executeAndDeliver,
  prepareClickerTurn,
};

export function registerFollowupHandler(app: App, deps: FollowupDeps = defaultFollowupDeps): void {
  app.action<BlockAction>(/^clack_followup_\d+$/, async ({ ack, body, client }) => {
    await ack();

    const rawValue = (body.actions[0] as { value: string }).value;
    const { sessionId, prompt } = deps.decodeActionValue(rawValue);

    if (!prompt) {
      logger.error("Followup handler: missing prompt");
      return;
    }

    const sessionInfo = await deps.restoreSession(sessionId);
    if (!sessionInfo) {
      logger.error(`Followup handler: could not restore session ${sessionId}`);
      return;
    }

    const session = await deps.getSession(sessionId);
    if (!session) {
      logger.error(`Followup handler: session ${sessionId} not found`);
      return;
    }

    // Record the followup press as a structured user message in the conversation log.
    await deps.appendUserMessage(session.sessionId, {
      role: "user",
      source: "followup",
      text: prompt,
      ts: Date.now(),
      userId: body.user.id,
    });
    const updatedSession = (await deps.getSession(session.sessionId))!;

    const turn = await deps.prepareClickerTurn(client, sessionInfo, body.user.id);
    await deps.executeAndDeliver({
      client,
      session: updatedSession,
      sessionInfo: turn.sessionInfo,
      claudeOptions: turn.claudeOptions,
    });
  });
}
