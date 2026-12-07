import type { App, BlockAction } from "@slack/bolt";
import { logger } from "../../logger.js";
import { getSession, appendUserMessage, type SessionContext } from "../../sessions.js";
import { decodeActionValue } from "../blocks.js";
import { activeSessions, type SessionInfo } from "../activeSessions.js";
import { executeAndDeliver } from "./handlerResponse.js";
import { prepareClickerTurn } from "./clickerTurn.js";
import { canRequestChanges } from "../../permissions.js";
import type { UserRole } from "../../roles.js";

export interface ChoiceDeps {
  decodeActionValue: (value: string) => {
    sessionId: string;
    choiceValue?: string;
    workMode?: boolean;
  };
  restoreSession: (sessionId: string) => Promise<SessionInfo | undefined>;
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  appendUserMessage: typeof appendUserMessage;
  prepareClickerTurn: typeof prepareClickerTurn;
  canRequestChanges: (role: UserRole) => boolean;
  executeAndDeliver: typeof executeAndDeliver;
}

export const defaultChoiceDeps: ChoiceDeps = {
  decodeActionValue,
  restoreSession: (sessionId: string) => activeSessions.restore(sessionId),
  getSession,
  appendUserMessage,
  prepareClickerTurn,
  canRequestChanges,
  executeAndDeliver,
};

export function registerChoiceHandler(app: App, deps: ChoiceDeps = defaultChoiceDeps): void {
  app.action<BlockAction>(/^clack_choice_\d+$/, async ({ ack, body, client }) => {
    await ack();

    const rawValue = (body.actions[0] as { value: string }).value;
    const { sessionId, choiceValue, workMode } = deps.decodeActionValue(rawValue);

    if (!choiceValue) {
      logger.error("Choice handler: missing choice value");
      return;
    }

    const sessionInfo = await deps.restoreSession(sessionId);
    if (!sessionInfo) {
      logger.error(`Choice handler: could not restore session ${sessionId}`);
      return;
    }

    const session = await deps.getSession(sessionId);
    if (!session) {
      logger.error(`Choice handler: session ${sessionId} not found`);
      return;
    }

    // Record the user's choice as a structured message in the conversation log.
    await deps.appendUserMessage(session.sessionId, {
      role: "user",
      source: "choice",
      text: choiceValue,
      value: choiceValue,
      ts: Date.now(),
      userId: body.user.id,
    });
    const updatedSession = (await deps.getSession(session.sessionId))!;

    const turn = await deps.prepareClickerTurn(client, sessionInfo, body.user.id);
    const effectiveWorkMode =
      workMode &&
      turn.claudeOptions.changesWorkflowEnabled &&
      deps.canRequestChanges(turn.claudeOptions.role ?? "member");

    await deps.executeAndDeliver({
      client,
      session: updatedSession,
      sessionInfo: turn.sessionInfo,
      claudeOptions: { ...turn.claudeOptions, workMode: effectiveWorkMode || false },
    });
  });
}
