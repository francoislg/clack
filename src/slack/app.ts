import { App, type BlockAction, type ViewSubmitAction } from "@slack/bolt";
import { getConfig } from "../config.js";
import { logger } from "../logger.js";
import { setSlackClient } from "./slackClient.js";
import {
  dispatchAction as dispatchPluginAction,
  dispatchView as dispatchPluginView,
  logOrphanAction,
  logOrphanView,
} from "./pluginActionRegistry.js";
import { registerNewQueryHandler } from "./handlers/newQuery.js";
import { registerRetryHandler } from "./handlers/retry.js";
import { registerResendHandler } from "./handlers/resend.js";
import { registerHomeTabHandler } from "./handlers/homeTab.js";
import { registerAssistant } from "./handlers/assistant.js";
import { registerClassicDmHandlers } from "./handlers/classicDm.js";
import { registerAgent } from "./handlers/agent.js";
import { registerMentionHandler } from "./handlers/mention.js";
import { registerChoiceHandler } from "./handlers/choice.js";
import { registerFollowupHandler } from "./handlers/followup.js";
import { registerChangeActionHandler } from "./handlers/changeAction.js";
import { registerConfigUpdateActionHandler } from "./handlers/configUpdateAction.js";
import { registerListItemsDeleteActionHandler } from "./handlers/listItemsDeleteAction.js";
import { registerConnectionActionButtonHandlers } from "./handlers/connectionActionButtons.js";
import { registerSkillActionHandler } from "./handlers/skillAction.js";
import { registerUserSkillsHomeActions } from "./handlers/userSkillsHomeActions.js";
import { registerWorkersHomeActions } from "./handlers/workersHomeActions.js";
import { registerChangeThreadActionHandlers } from "./handlers/changeThreadActions.js";
import { registerDmActionHandlers } from "./handlers/dmActions.js";
import { registerMessageChangedHandler } from "./handlers/messageChanged.js";
import { registerAutoRespondHandler } from "./handlers/autoRespond.js";
import { registerStopReactionHandler } from "./handlers/stopReaction.js";
import { registerAgentSessionStoppedHandler } from "./handlers/agentSessionStopped.js";
import { registerInvestigateReactionHandler } from "./handlers/investigateReaction.js";
import { registerInvestigationFollowHandler } from "./handlers/investigationFollow.js";
import { registerInvestigationsHomeActions } from "./handlers/investigationsHomeActions.js";
import { registerCodeChannelRoute } from "../codeChannels/frontRoute.js";
import { registerCodeChannelActionListener } from "../codeChannels/actionListener.js";
import { registerCodeChannelStepsListener } from "../codeChannels/stepsListener.js";
import { registerCodeChannelCommandListener } from "../codeChannels/commands.js";
import { registerConnectionHandlers } from "./handlers/connections.js";
import { registerConnectionPermissionHandlers } from "./handlers/connectionPermissions.js";
import { registerStateQuarantineNotifier } from "../state/stateQuarantineNotifier.js";
import { registerCronQuarantineStore } from "../state/cronQuarantineAdapter.js";

export interface AppDeps {
  App: new (config: ConstructorParameters<typeof App>[0]) => App;
  getConfig: typeof getConfig;
  logger: typeof logger;
  registerNewQueryHandler: typeof registerNewQueryHandler;
  registerRetryHandler: typeof registerRetryHandler;
  registerResendHandler: typeof registerResendHandler;
  registerHomeTabHandler: typeof registerHomeTabHandler;
  registerAssistant: typeof registerAssistant;
  registerClassicDmHandlers: typeof registerClassicDmHandlers;
  registerAgent: typeof registerAgent;
  registerMentionHandler: typeof registerMentionHandler;
  registerChoiceHandler: typeof registerChoiceHandler;
  registerFollowupHandler: typeof registerFollowupHandler;
  registerChangeActionHandler: typeof registerChangeActionHandler;
  registerConfigUpdateActionHandler: typeof registerConfigUpdateActionHandler;
  registerListItemsDeleteActionHandler: typeof registerListItemsDeleteActionHandler;
  registerConnectionActionButtonHandlers: typeof registerConnectionActionButtonHandlers;
  registerSkillActionHandler: typeof registerSkillActionHandler;
  registerUserSkillsHomeActions: typeof registerUserSkillsHomeActions;
  registerWorkersHomeActions: typeof registerWorkersHomeActions;
  registerChangeThreadActionHandlers: typeof registerChangeThreadActionHandlers;
  registerDmActionHandlers: typeof registerDmActionHandlers;
  registerMessageChangedHandler: typeof registerMessageChangedHandler;
  registerAutoRespondHandler: typeof registerAutoRespondHandler;
  registerStopReactionHandler: typeof registerStopReactionHandler;
  registerAgentSessionStoppedHandler: typeof registerAgentSessionStoppedHandler;
  registerCodeChannelRoute: typeof registerCodeChannelRoute;
  registerCodeChannelActionListener: typeof registerCodeChannelActionListener;
  registerCodeChannelStepsListener: typeof registerCodeChannelStepsListener;
  registerCodeChannelCommandListener: typeof registerCodeChannelCommandListener;
  registerStateQuarantineNotifier: typeof registerStateQuarantineNotifier;
  registerCronQuarantineStore: typeof registerCronQuarantineStore;
}

export const defaultAppDeps: AppDeps = {
  App,
  getConfig,
  logger,
  registerNewQueryHandler,
  registerRetryHandler,
  registerResendHandler,
  registerHomeTabHandler,
  registerAssistant,
  registerClassicDmHandlers,
  registerAgent,
  registerMentionHandler,
  registerChoiceHandler,
  registerFollowupHandler,
  registerChangeActionHandler,
  registerConfigUpdateActionHandler,
  registerListItemsDeleteActionHandler,
  registerConnectionActionButtonHandlers,
  registerSkillActionHandler,
  registerUserSkillsHomeActions,
  registerWorkersHomeActions,
  registerChangeThreadActionHandlers,
  registerDmActionHandlers,
  registerMessageChangedHandler,
  registerAutoRespondHandler,
  registerStopReactionHandler,
  registerAgentSessionStoppedHandler,
  registerCodeChannelRoute,
  registerCodeChannelActionListener,
  registerCodeChannelStepsListener,
  registerCodeChannelCommandListener,
  registerStateQuarantineNotifier,
  registerCronQuarantineStore,
};

let app: App | null = null;

export function createSlackApp(deps: AppDeps = defaultAppDeps): App {
  const config = deps.getConfig();

  app = new deps.App({
    token: config.slack.botToken,
    appToken: config.slack.appToken,
    signingSecret: config.slack.signingSecret,
    socketMode: true,
  });
  setSlackClient(app.client);

  // Home tab handler (always enabled for role management)
  deps.registerHomeTabHandler(app);

  // Wire owner DMs for state-quarantine / persistence-freeze events, and register the resilient
  // stores (cron + the migrated collection loaders self-register at module load) into the panel.
  deps.registerStateQuarantineNotifier();
  deps.registerCronQuarantineStore();

  // Reaction mode handlers (always enabled)
  deps.registerNewQueryHandler(app);
  deps.registerStopReactionHandler(app);
  deps.registerRetryHandler(app);
  deps.registerResendHandler(app);

  // Slack's agent session Stop button (core bot event, always enabled)
  deps.registerAgentSessionStoppedHandler(app);

  // Clack tool action handlers
  deps.registerChoiceHandler(app);
  deps.registerFollowupHandler(app);
  deps.registerChangeActionHandler(app);
  deps.registerConfigUpdateActionHandler(app);
  deps.registerListItemsDeleteActionHandler(app);
  deps.registerConnectionActionButtonHandlers(app);
  deps.registerSkillActionHandler(app);
  deps.registerUserSkillsHomeActions(app);
  deps.registerWorkersHomeActions(app);
  registerConnectionHandlers(app);
  registerConnectionPermissionHandlers(app);
  deps.registerChangeThreadActionHandlers(app);

  // DM reaction handlers (always enabled — DM delivery is a per-user preference)
  deps.registerDmActionHandlers(app);

  // DM handler registration branches on dmType at boot. The two registrations
  // are mutually exclusive — both listening to message.im would double-process
  // every DM. Switching dmType requires a restart AND a manifest re-upload
  // (the subscribed bot events differ between the two modes).
  const dmType = config.directMessages.dmType;
  if (dmType === "classic") {
    deps.registerClassicDmHandlers(app);
    deps.logger.info("DM mode: classic (message.im listener)");
  } else if (dmType === "agent") {
    deps.registerAgent(app);
    deps.logger.info("DM mode: agent (agent_view — message.im + app_home_opened)");
  } else {
    deps.registerAssistant(app);
    deps.logger.info("DM mode: assistant (Slack Agents & Assistants API)");
  }

  // Always register the remaining handlers — enablement is checked at
  // invocation time so soft restarts can toggle features without reconnecting.
  deps.registerMentionHandler(app);
  deps.registerMessageChangedHandler(app);
  deps.registerAutoRespondHandler(app);

  // Code channels: a `message` listener that routes each open code channel to its front session,
  // the `code_channel_action` listener for the channel's context-bar actions, the plan-steps
  // buttons and the channel's slash commands.
  if (config.codeChannels?.enabled) {
    deps.registerCodeChannelRoute(app);
    deps.registerCodeChannelActionListener(app);
    deps.registerCodeChannelStepsListener(app);
    deps.registerCodeChannelCommandListener(app);
  }

  // Split investigations: reaction entry point, followed-thread event tee (a second
  // `message` listener alongside auto-respond), and Home Tab actions. Registered only when
  // the feature is enabled — its scopes/events require a manifest re-upload + reinstall.
  if (config.investigations?.enabled) {
    registerInvestigateReactionHandler(app);
    registerInvestigationFollowHandler(app);
    registerInvestigationsHomeActions(app);
    deps.logger.info("Split investigations handlers registered");
  }

  // Plugin-owned interactivity: one wildcard listener routes every
  // `plugin:`-prefixed action_id / callback_id through the central registry.
  // Plugins call `sdk.registerAction` / `sdk.registerView` to populate it.
  app.action<BlockAction>(/^plugin:/, async (args) => {
    await args.ack();
    const fullId = args.action.action_id;
    const result = await dispatchPluginAction(fullId, args);
    if (!result.handled) logOrphanAction(fullId);
  });

  app.view<ViewSubmitAction>(/^plugin:/, async (args) => {
    const fullId = args.view.callback_id;
    const result = await dispatchPluginView(fullId, args);
    if (!result.handled) {
      await args.ack();
      logOrphanView(fullId);
    }
  });

  return app;
}

export async function startSlackApp(deps: AppDeps = defaultAppDeps): Promise<void> {
  if (!app) {
    throw new Error("Slack app not created. Call createSlackApp() first.");
  }

  await app.start();
  deps.logger.info("Slack app is running!");
}

export async function stopSlackApp(deps: AppDeps = defaultAppDeps): Promise<void> {
  if (app) {
    await app.stop();
    deps.logger.debug("Slack app stopped");
  }
}
