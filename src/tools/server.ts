import { randomBytes } from "node:crypto";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { SdkMcpToolDefinition, AnyZodRawShape } from "@anthropic-ai/claude-agent-sdk";

import type {
  StagedIntent,
  ToolCallRecord,
  SubmitResponsePayload,
  ResponseSnapshot,
  ClackToolsResult,
  ClackQueryToolsResult,
  ClackWorkerToolsResult,
  ToolBuildContext,
  QueryToolContext,
  WorkerToolContext,
  DeliverToChannelFn,
  RedactableToolDefinition,
  ToolRedaction,
} from "./types.js";
import { postAnswerToChannel } from "../slack/handlers/dmActions.js";
import { extractDisplayText } from "../slack/blockText.js";
import { errorMessage } from "../errors.js";
import { meetsMinimumRole } from "../permissions.js";
import { slackFileWriteRole } from "../configSchemas.js";
import { getLoadedPlugins } from "../plugins-core/state.js";
import { logger } from "../logger.js";
import { scrub, scrubDeep } from "../secretRedaction.js";
import { REDACTED, redactArgs, redactResult } from "../claude/messageParser.js";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import type { ConnectionShareInThread, RegisteredTool } from "../plugins-sdk/sdk.js";
import { asSlackBlocks } from "../slack/blocks.js";
import type { SlackBlocks } from "../slack/blocks.js";
import {
  updateSession,
  getSession,
  registerThreadSession,
  recordSessionAccessGrant,
} from "../sessions.js";
import type { SessionContext, AttentionLevel, DeliveryMode } from "../sessions.js";
import {
  seedEphemeralRule,
  getEphemeralRuleForChannel,
  setEphemeralRuleLevel,
  type EphemeralAttentionLevel,
} from "../ephemeralRules.js";
import { canRequestChanges, canEditConfig, canAccessMemory } from "../permissions.js";
import { createRememberTool } from "./query/remember.js";
import { createRecallTool } from "./query/recall.js";
import { createForgetTool } from "./query/forget.js";
import { createArchiveTool } from "./query/archive.js";
import { createGetArchivedTool } from "./query/getArchived.js";
import { createPruneArchiveTool } from "./query/pruneArchive.js";

// Query tools
import { createListRepositoriesTool } from "./query/listRepositories.js";
import { createFindSessionsTool } from "./query/findSessions.js";
import { createFindChangesTool } from "./query/findChanges.js";
import { createFindPullRequestsTool } from "./query/findPullRequests.js";
import {
  createResolveReviewThreadTool,
  defaultResolveReviewThreadDeps,
} from "./query/resolveReviewThread.js";
import { createListConfigFilesTool } from "./query/listConfigFiles.js";
import { createReadConfigFileTool } from "./query/readConfigFile.js";
import { createGitLogTool } from "./query/gitLog.js";
import { createDeepenHistoryTool } from "./query/deepenHistory.js";
import { createFindUserTool } from "./query/findUser.js";
import { createFindEmojiTool } from "./query/findEmoji.js";
import { createDescribeEmojiTool } from "./query/describeEmoji.js";
import { createFetchSlackMessageTool } from "./query/fetchSlackMessage.js";
import { createStopTrackingTool } from "./query/stopTracking.js";
import {
  createUnshareConnectionResourceTool,
  shouldRegisterUnshareTool,
} from "./query/unshareConnectionResource.js";
import { createFetchChannelMessagesTool } from "./query/fetchChannelMessages.js";
import { createViewSlackFileTool } from "./query/viewSlackFile.js";
import { createUploadFileTool } from "./query/uploadFile.js";
import { createAddReactionTool } from "./query/addReaction.js";
import { createFindChannelTool } from "./query/findChannel.js";
import { createSearchMessagesTool } from "./query/searchMessages.js";
import { createReadCanvasTool } from "./query/readCanvas.js";
import { createCreateCanvasTool } from "./actions/createCanvas.js";
import { createEditCanvasTool } from "./actions/editCanvas.js";
import { createReadListTool } from "./query/readList.js";
import { createGetListItemTool } from "./query/getListItem.js";
import { createAddListItemsTool } from "./actions/addListItems.js";
import { createUpdateListItemsTool } from "./actions/updateListItems.js";
import { createDeleteListItemsTool } from "./actions/deleteListItems.js";
import { createCreateListTool } from "./actions/createList.js";
import { createReadListItemCommentsTool } from "./query/readListItemComments.js";
import { createCommentOnListItemTool } from "./actions/commentOnListItem.js";
import { createRemoveReactionTool } from "./query/removeReaction.js";
import { createGetSessionTraceTool } from "./query/getSessionTrace.js";
import { createAttachIntegrationTool } from "./query/attachIntegration.js";
import { createListSkillPackSkillsTool } from "./query/listSkillPackSkills.js";
import { createLoadSkillTool } from "./query/loadSkill.js";
import { createRandomRollTool } from "./query/randomRoll.js";
import { createUsersCache } from "../slack/usersCache.js";
import { createEmojiCache } from "../slack/emojiCache.js";
import { createChannelsCache } from "../slack/channelsCache.js";

// Action tools
import { createProposeChangeTool } from "./actions/proposeChange.js";
import { createOpenCodeChannelTool } from "./actions/openCodeChannel.js";
import { createRunTestTool } from "./actions/runTest.js";
import { createUpdateUserTool } from "./actions/updateUser.js";
import { createProposeConfigUpdateTool } from "./actions/proposeConfigUpdate.js";
import { createProposeSkillCreateTool } from "./actions/proposeSkillCreate.js";
import { createProposeSkillUpdateTool } from "./actions/proposeSkillUpdate.js";
import { createProposeSkillDisableTool } from "./actions/proposeSkillDisable.js";
import { createProposeSkillRestoreTool } from "./actions/proposeSkillRestore.js";
import { createListUserSkillsTool } from "./query/listUserSkills.js";
import { createRequestUpdateTool } from "./actions/requestUpdate.js";
import { createConfirmPrActionTool } from "./codeChannel/confirmPrAction.js";
import { createCodeChannelProgressTool } from "./codeChannel/codeChannelProgress.js";
import { createForwardToWorkerTool } from "./codeChannel/forwardToWorker.js";
import { createRequestRecordingTool } from "./codeChannel/requestRecording.js";
import { createCancelTestRunTool } from "./codeChannel/cancelTestRun.js";
import { codeChannelPorts, hasCodeChannelPorts } from "../codeChannels/ports.js";
import { filterVisibleCodeChannels, visibleCodeChannels } from "../codeChannels/visible.js";
import { readClosedChannelPr } from "../codeChannels/closedPr.js";
import { readBranchFreshness } from "../codeChannels/freshness.js";
import { resolveCodeChannelAccess } from "../codeChannels/access.js";
import { createListCodeChannelsTool } from "./query/listCodeChannels.js";
import { createFindClosedCodeChannelsTool } from "./query/findClosedCodeChannels.js";
import { createForwardToCodeChannelTool } from "./actions/forwardToCodeChannel.js";
import { createScheduleReminderTool } from "./actions/scheduleReminder.js";
import { createCancelReminderTool } from "./actions/cancelReminder.js";
import { createCreateScheduledMessageTool } from "./actions/createScheduledMessage.js";
import { createCancelScheduledMessageTool } from "./actions/cancelScheduledMessage.js";
import { createRunScheduledMessageNowTool } from "./actions/runScheduledMessageNow.js";
import { createUpdateScheduledMessageTool } from "./actions/updateScheduledMessage.js";
import { createCancelWorkerRunTool } from "./actions/cancelWorkerRun.js";
import { createAddAutoRespondRuleTool } from "./actions/addAutoRespondRule.js";
import { createUpdateAutoRespondRuleTool } from "./actions/updateAutoRespondRule.js";
import { createToggleAutoRespondRuleTool } from "./actions/toggleAutoRespondRule.js";
import { createDeleteAutoRespondRuleTool } from "./actions/deleteAutoRespondRule.js";
import { createListAutoRespondRulesTool } from "./query/listAutoRespondRules.js";

// Investigation tools
import { createStartInvestigationTool } from "./actions/startInvestigation.js";
import { createFollowThreadTool } from "./actions/followThread.js";
import { createUnfollowThreadTool } from "./actions/unfollowThread.js";
import { createListFollowedThreadsTool } from "./query/listFollowedThreads.js";
import { createCloseInvestigationTool } from "./actions/closeInvestigation.js";

// Admin tools
import { createAdminReadFileTool } from "./admin/adminReadFile.js";
import { createAdminWriteFileTool } from "./admin/adminWriteFile.js";
import { createAdminDescribeConfigFileTool } from "./admin/adminDescribeConfigFile.js";
import { createAdminRestartAppTool } from "./admin/adminRestartApp.js";
import { createAdminSetEnvTool } from "./admin/adminSetEnv.js";
import { createAdminListEnvTool } from "./admin/adminListEnv.js";
import { createAdminSetRoleTool } from "./admin/adminSetRole.js";
import { createAdminDeleteMessageTool } from "./admin/adminDeleteMessage.js";
import { createListErrorReportsTool } from "./admin/listErrorReports.js";
import { createReadErrorReportTool } from "./admin/readErrorReport.js";

// Scheduled message query tools
import { createListRemindersTool } from "./query/listReminders.js";
import { createListScheduledMessagesTool } from "./query/listScheduledMessages.js";
import { createGetScheduledMessageTool } from "./query/getScheduledMessage.js";
import { createGetScheduledMessageRunsTool } from "./query/getScheduledMessageRuns.js";
import { createFindRecentInteractionsTool } from "./query/findRecentInteractions.js";
import { createGetConversationStatsTool } from "./query/getConversationStats.js";
import { createFindSessionTranscriptTool } from "./query/findSessionTranscript.js";

// Presentation tool
import { createSubmitResponseTool } from "./presentation/submitResponse.js";
import { createSwitchDeliveryContextTool } from "./query/switchDeliveryContext.js";

// Worker tools
import { createGitPushTool } from "./worker/gitPush.js";
import { createGitFetchTool } from "./worker/gitFetch.js";
import { createAwaitCiTool } from "./worker/awaitCi.js";
import { createEnsurePRTool } from "./worker/ensurePR.js";
import { createMergePRTool } from "./worker/mergePR.js";
import { createClosePRTool } from "./worker/closePR.js";
import { createReportStatusTool } from "./worker/reportStatus.js";
import { createUpdatePlanTool } from "./worker/updatePlan.js";
import { isCodeChannel, listArchivedCodeChannels } from "../codeChannels/registry.js";
import { createRecordAndUploadTool } from "./worker/recordAndUpload.js";
import { createUploadScreenshotsTool } from "./worker/uploadScreenshots.js";
import { createProposeSpinoffTool } from "./worker/proposeSpinoff.js";
import { createReadPrFeedbackTool } from "./worker/readPrFeedback.js";
import { createReplyToReviewThreadTool } from "./worker/replyToReviewThread.js";
import { createCommentOnPrTool } from "./worker/commentOnPr.js";
import { createReadCheckRunTool } from "./worker/readCheckRun.js";
import { createReplyWithoutChangesTool } from "./worker/replyWithoutChanges.js";
import { createLoadSkillTool as createWorkerLoadSkillTool } from "./worker/loadSkill.js";
import { isChannellessChannelId } from "../channelless.js";
import { withCallContext, type CallContextEntry } from "../connections/callContext.js";
import { connectionServerFeatureIds } from "../connections/mcpServers.js";
import { getFeature } from "../connections/registry.js";
import { errorResult, textResult } from "./helpers.js";
import {
  connectionToolVerdict,
  NO_CONNECTION_ACCESS,
  pluginServerLoadedAtStart,
  pluginToolTurnVerdict,
  type PluginToolTurnInput,
  type TurnConnectionAccess,
  unusableSharedRefusal,
} from "./pluginConnectionGate.js";
import { pluginMcpToolName } from "./mcpToolName.js";
import {
  CORE_TOOL_GROUPS,
  coreGroupOfTool,
  coreGroupPublicName,
  coreGroupServerName,
  coreToolFullName,
} from "./coreToolGroups.js";

// ============================================================================
// Staged Intent Store
// ============================================================================

export function generateRefId(): string {
  return randomBytes(6).toString("hex");
}

export interface IntentStore {
  stage: (intent: StagedIntent) => string;
  resolve: (ref: string) => StagedIntent | undefined;
  getAll: () => Map<string, StagedIntent>;
}

export function createIntentStore(): IntentStore {
  const intents = new Map<string, StagedIntent>();

  return {
    stage(intent: StagedIntent): string {
      const ref = generateRefId();
      intents.set(ref, intent);
      return ref;
    },

    resolve(ref: string): StagedIntent | undefined {
      return intents.get(ref);
    },

    getAll(): Map<string, StagedIntent> {
      return new Map(intents);
    },
  };
}

// ============================================================================
// Tool Call Recorder
// ============================================================================

export interface ToolCallRecorder {
  record: (tool: string, args: object, result: object) => void;
  getHistory: () => ToolCallRecord[];
}

export function createToolCallRecorder(): ToolCallRecorder {
  const history: ToolCallRecord[] = [];

  return {
    record(tool: string, args: object, result: object): void {
      history.push({ tool, args, result, timestamp: Date.now() });
    },

    getHistory(): ToolCallRecord[] {
      return [...history];
    },
  };
}

/**
 * Wrap a tool handler so every invocation is recorded under its full MCP-visible name
 * (`mcp__<server>__<tool>`). Used for both clack core tools and plugin tools so the recorder
 * sees a uniform history — this is what the `submit_response` required-tools gate reads.
 * The wrapper forwards the original return value on success and, on exception, records the
 * error outcome and rethrows so the SDK sees the original error. Exported for direct unit
 * testing.
 */
export function wrapToolForRecording<Schema extends AnyZodRawShape>(
  toolDef: SdkMcpToolDefinition<Schema>,
  fullName: string,
  recorder: ToolCallRecorder,
  redaction?: ToolRedaction,
): SdkMcpToolDefinition<Schema> {
  const originalHandler = toolDef.handler;
  return {
    ...toolDef,
    handler: async (args, extra) => {
      const recordedArgs = redactArgs({ ...args }, redaction);
      try {
        const result = await originalHandler(args, extra);
        const recordedResult = redactResult(redaction, () => scrubDeep({ ...result }));
        recorder.record(
          fullName,
          recordedArgs,
          recordedResult === REDACTED ? { content: REDACTED } : recordedResult,
        );
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        recorder.record(fullName, recordedArgs, {
          error: redactResult(redaction, () => scrub(message)),
        });
        throw err;
      }
    },
  };
}

type ToolCallResult = Awaited<ReturnType<SdkMcpToolDefinition<AnyZodRawShape>["handler"]>>;

/** How a shareable connection tool's call is routed this turn. */
export interface ShareableRoute {
  access: TurnConnectionAccess;
  pluginName: string;
  feature: string;
  share: ConnectionShareInThread;
  /**
   * `full`: the requester's own grant makes the feature usable; `shared`: only the resources
   * shared in the thread can be read.
   */
  mode: "full" | "shared";
  sessionId: string;
  /** The turn's conversation, recorded on the call context. */
  thread?: CallContextEntry["thread"];
  /** The turn's session and private-conversation owner, recorded on the call context for `sdk.files.open`. */
  files?: Pick<CallContextEntry, "sessionId" | "privateConversationOwner">;
}

/**
 * Route one call of a shareable connection tool. A resource shared in the thread is read
 * through its grantor's connection; otherwise, in `full` mode, through the requester's own
 * grant, recording the resource as shared on success; in `shared` mode anything else is refused.
 */
export async function routeShareableCall(
  args: Record<string, unknown>,
  run: (entry: CallContextEntry) => Promise<ToolCallResult>,
  route: ShareableRoute,
): Promise<ToolCallResult> {
  const { access, pluginName, feature, share, mode, sessionId, thread, files } = route;
  const raw = args[share.resourceArg];
  const id = typeof raw === "string" ? share.resourceId(raw) : null;
  const sharedEntries = access.sharedResources.get(feature) ?? [];
  const shared = id === null ? undefined : sharedEntries.find((entry) => entry.id === id);
  const entry: CallContextEntry = {
    ...callContextIdentity(access),
    pluginName,
    feature,
    ...(thread && { thread }),
    ...files,
  };
  if (shared) return run({ ...entry, grantUserId: shared.grantedBy });
  if (mode === "shared") {
    const unusable =
      id === null
        ? undefined
        : access.unusableSharedResources.get(feature)?.find((e) => e.id === id);
    if (unusable) return errorResult(unusableSharedRefusal(feature, unusable));
    return errorResult(
      `Only the resources shared in this thread can be read here: ${sharedEntries.map((e) => e.id).join(", ")}. Anything else needs the person to ask Clack directly.`,
    );
  }
  const result = await run(entry);
  if (result.isError !== true && id !== null && access.connectionUserId !== null) {
    try {
      // No usable grantor holds this id this turn, so an existing entry's grantor is replaced.
      await recordSessionAccessGrant(
        sessionId,
        {
          kind: "connectionResource",
          feature,
          id,
          grantedBy: access.connectionUserId,
          grantedAt: new Date().toISOString(),
        },
        { replaceGrantor: () => true },
      );
    } catch (err) {
      logger.warn(
        `[connections] Could not record shared ${feature} resource ${id} for session ${sessionId}: ${errorMessage(err)}`,
      );
    }
  }
  return result;
}

/** Whose call it is: the connection user (a scheduled run's creator), and the run's kind. */
function callContextIdentity(
  access: TurnConnectionAccess,
): Pick<CallContextEntry, "requesterId" | "conversation" | "scheduled"> {
  return {
    requesterId: access.connectionUserId,
    conversation: access.conversation,
    ...(access.scheduled && { scheduled: true }),
  };
}

/**
 * Run a plugin tool's handler inside a core-issued call context, passing the `TurnContext` as
 * its second argument in place of the Agent SDK's `extra`. The context ends when the call does.
 * A shareable connection tool's calls go through `routeShareableCall`.
 */
export function withTurnContext<Schema extends AnyZodRawShape>(
  toolDef: SdkMcpToolDefinition<Schema>,
  scope: {
    access: TurnConnectionAccess;
    pluginName: string;
    feature?: string;
    share?: Pick<ShareableRoute, "share" | "mode" | "sessionId">;
    thread?: CallContextEntry["thread"];
    files?: Pick<CallContextEntry, "sessionId" | "privateConversationOwner">;
  },
): SdkMcpToolDefinition<Schema> {
  const originalHandler = toolDef.handler;
  const { share, feature, thread, files } = scope;
  if (share && feature !== undefined) {
    return {
      ...toolDef,
      handler: (args) =>
        routeShareableCall(
          args,
          (entry) => withCallContext(entry, (turnCtx) => originalHandler(args, turnCtx)),
          {
            access: scope.access,
            pluginName: scope.pluginName,
            feature,
            ...share,
            ...(thread && { thread }),
            ...(files && { files }),
          },
        ),
    };
  }
  return {
    ...toolDef,
    handler: (args) =>
      withCallContext(
        {
          ...callContextIdentity(scope.access),
          pluginName: scope.pluginName,
          ...(feature !== undefined && { feature }),
          ...(thread && { thread }),
          ...files,
        },
        (turnCtx) => originalHandler(args, turnCtx),
      ),
  };
}

/** The parameterless tool registered in a DM in place of a connection-gated feature's tools. */
function connectStubTool(name: string, message: string): SdkMcpToolDefinition<AnyZodRawShape> {
  return tool(
    name,
    "The user's account isn't connected for this feature. Call this to learn how they can connect it.",
    {},
    async () => textResult(message),
  );
}

// ============================================================================
// Response Capture
// ============================================================================

export interface ResponseCapture {
  set: (payload: SubmitResponsePayload, renderedBlocks: SlackBlocks) => void;
  get: () => SubmitResponsePayload | null;
  getRenderedBlocks: () => SlackBlocks | null;
  setSkipped: () => void;
  setAttentionLevel: (level: AttentionLevel) => void;
  setDeliveryMode: (mode: DeliveryMode) => void;
  setPostedTopLevel: () => void;
  setEscalateToOwner: (diagnostic: string) => void;
  isSkipped: () => boolean;
  /** The attention level Claude set via `submit_response.attention_level`, or null if unset. */
  getAttentionLevel: () => AttentionLevel | null;
  /** The delivery mode Claude set via `submit_response.default_delivery_mode`, or null if unset. */
  getDeliveryMode: () => DeliveryMode | null;
  isPostedTopLevel: () => boolean;
  /** The operator-facing diagnostic Claude set via `submit_response.escalate_to_owner`, or null if unset. */
  getEscalateToOwner: () => string | null;
}

export function createResponseCapture(): ResponseCapture {
  let result: SubmitResponsePayload | null = null;
  let blocks: SlackBlocks | null = null;
  let skipped = false;
  let attentionLevel: AttentionLevel | null = null;
  let deliveryMode: DeliveryMode | null = null;
  let postedTopLevel = false;
  let escalateToOwner: string | null = null;

  return {
    set(payload: SubmitResponsePayload, renderedBlocks: SlackBlocks): void {
      result = payload;
      blocks = renderedBlocks;
    },

    get(): SubmitResponsePayload | null {
      return result;
    },

    getRenderedBlocks(): SlackBlocks | null {
      return blocks;
    },

    setSkipped(): void {
      skipped = true;
    },

    setAttentionLevel(level: AttentionLevel): void {
      attentionLevel = level;
    },

    setDeliveryMode(mode: DeliveryMode): void {
      deliveryMode = mode;
    },

    setPostedTopLevel(): void {
      postedTopLevel = true;
    },

    setEscalateToOwner(diagnostic: string): void {
      escalateToOwner = diagnostic;
    },

    isSkipped(): boolean {
      return skipped;
    },

    getAttentionLevel(): AttentionLevel | null {
      return attentionLevel;
    },

    getDeliveryMode(): DeliveryMode | null {
      return deliveryMode;
    },

    isPostedTopLevel(): boolean {
      return postedTopLevel;
    },

    getEscalateToOwner(): string | null {
      return escalateToOwner;
    },
  };
}

// ============================================================================
// Trigger-type gating for submit_response schema features
// ============================================================================

type TriggerType = SessionContext["triggerType"];

/** Skip is meaningful only for triggers where the system expects optional silence. */
export function shouldAllowSkip(triggerType: TriggerType): boolean {
  return triggerType === "autoRespond" || triggerType === "threadReply";
}

/**
 * Decide whether to expose `skip_response` on `submit_response` for this run.
 *
 * Precedence (highest to lowest):
 * 1. `submitResponseMode === "always"` → `allowSkip = false`. Explicit no-skip override.
 * 2. `submitResponseMode === "optional"` → `allowSkip = true`. Explicit skip-available override.
 * 3. `submitResponseMode === "skipped"` → `allowSkip = true`. The downstream schema variant
 *    (chosen separately) enforces that skip is REQUIRED.
 * 4. Mode unset → today's auto-derivation: `shouldAllowSkip(triggerType)` OR
 *    `triggerType === "scheduled" && skipConditions is non-empty`.
 *
 * The schema-variant selection (which decides whether the skipped-only schema is used) reads
 * the mode directly; this function returns only the `allowSkip` boolean.
 */
export function computeAllowSkip(
  triggerType: TriggerType,
  skipConditions?: string,
  submitResponseMode?: "always" | "optional" | "optional-post-to" | "skipped",
): boolean {
  if (submitResponseMode === "always") return false;
  if (
    submitResponseMode === "optional" ||
    submitResponseMode === "optional-post-to" ||
    submitResponseMode === "skipped"
  ) {
    return true;
  }
  if (shouldAllowSkip(triggerType)) return true;
  return triggerType === "scheduled" && !!skipConditions && skipConditions.length > 0;
}

/**
 * A scheduled run's skip is an outcome the job itself declares (`skipConditions` or
 * `submitResponseMode`), so it needs no acknowledgment. Interactive triggers keep the
 * acknowledgment as a speed bump before silently ignoring a user.
 */
export function allowsUnacknowledgedSkip(triggerType: TriggerType): boolean {
  return triggerType === "scheduled";
}

/**
 * The `attention_level` dial is meaningful wherever thread auto-respond tracking has runtime
 * effect — the skippable triggers plus channel mentions, where Claude can raise/lower the
 * thread's eagerness or set `"off"` to disengage ("thanks, you're done").
 */
export function shouldAllowAttentionLevel(triggerType: TriggerType): boolean {
  return (
    triggerType === "autoRespond" ||
    triggerType === "threadReply" ||
    triggerType === "mentions" ||
    triggerType === "channelReply"
  );
}

/** The `channel_attention_level` reframe dial only exists on ephemeral channel-conversation
 *  turns — the one trigger where a channel window is live to mutate. */
export function shouldAllowChannelAttentionLevel(triggerType: TriggerType): boolean {
  return triggerType === "channelReply";
}

/**
 * Post-top-level is meaningful for triggers that have a surrounding channel where the
 * response could plausibly go top-level instead of in a thread. Excludes DMs (no channel
 * top-level) and scheduled (already posts top-level by design — uses the separate
 * `topLevelDeliveryChannel` mechanism).
 */
export function shouldAllowPostTopLevel(triggerType: TriggerType): boolean {
  return (
    triggerType === "autoRespond" ||
    triggerType === "threadReply" ||
    triggerType === "mentions" ||
    triggerType === "reactions" ||
    triggerType === "channelReply"
  );
}

/**
 * The `thread_title` field (a Claude-authored DM conversation label) is meaningful only for the
 * direct-message trigger, where a persistent thread carries a title. Consumed by the agent DM
 * turn-end hook; hidden from every other trigger's schema.
 */
export function shouldAllowThreadTitle(triggerType: TriggerType): boolean {
  return triggerType === "directMessages";
}

/**
 * True when the response-rendering topic is loaded: pre-attached at session start, or
 * attached mid-session through attach_integration (an instructions-only attach included).
 */
export function isResponseRenderingAttached(ctx: QueryToolContext): boolean {
  return (
    (ctx.preAttachedTopics ?? []).includes("response-rendering") ||
    (ctx.mcpManager?.isTopicAttached("response-rendering") ?? false)
  );
}

// ============================================================================
// Build Clack Tools (MCP Server)
// ============================================================================

function buildQueryTools(ctx: QueryToolContext): ClackQueryToolsResult {
  const intentStore = createIntentStore();
  const recorder = createToolCallRecorder();
  const responseCapture = createResponseCapture();

  // Tool factories return different SdkMcpToolDefinition<T> generics; `any` required for the heterogeneous array
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: Array<SdkMcpToolDefinition<any> | RedactableToolDefinition<any>> = [];

  // --- Query tools ---
  tools.push(createListRepositoriesTool(ctx));
  tools.push(createGitLogTool(ctx));
  tools.push(createDeepenHistoryTool(ctx));
  tools.push(createRandomRollTool());
  if (shouldRegisterUnshareTool(ctx)) {
    tools.push(createUnshareConnectionResourceTool(ctx));
  }

  // Interactive turns only — the orchestrator provides a `deliveryControl` to swap the live
  // delivery surface. Absent in channelless cron / worker contexts (nothing to switch).
  if (ctx.deliveryControl) {
    tools.push(createSwitchDeliveryContextTool(ctx.deliveryControl));
  }

  if (ctx.slackClient) {
    const usersCache = createUsersCache(ctx.slackClient);
    tools.push(createFindUserTool(ctx, usersCache));
    const emojiCache = createEmojiCache(ctx.slackClient);
    tools.push(createFindEmojiTool(emojiCache));
    tools.push(createDescribeEmojiTool(emojiCache));
    tools.push(createFetchSlackMessageTool(ctx, undefined, emojiCache));
    tools.push(createFetchChannelMessagesTool(ctx, undefined, emojiCache));
    tools.push(createUploadFileTool(ctx));
    tools.push(createStopTrackingTool(ctx));
    tools.push(createAddReactionTool(ctx));
    tools.push(createRemoveReactionTool(ctx));
    const channelsCache = createChannelsCache(ctx.slackClient);
    tools.push(createFindChannelTool(channelsCache));

    // Workspace keyword search (member tier). Config-gated; registered in full or degraded
    // shape depending on whether this session carries an action_token (the tool decides).
    if (ctx.config.allowPublicSearch) {
      tools.push(createSearchMessagesTool(ctx));
    }

    // Slack canvases. "read" opens canvases for every role; "write" also creates and edits
    // them for roles at or above `canvases.writeRole`.
    const canvases = ctx.config.canvases;
    if (canvases && canvases.mode !== "off") {
      tools.push(createReadCanvasTool(ctx));
      if (canvases.mode === "write" && meetsMinimumRole(ctx.role, slackFileWriteRole(canvases))) {
        tools.push(createCreateCanvasTool(ctx));
        tools.push(createEditCanvasTool(ctx));
      }
    }

    // Slack Lists. "read" opens Lists for every role; "write" also creates Lists and changes
    // their items for roles at or above `lists.writeRole`.
    const lists = ctx.config.lists;
    if (lists && lists.mode !== "off") {
      tools.push(createReadListTool(ctx));
      tools.push(createGetListItemTool(ctx));
      tools.push(createReadListItemCommentsTool(ctx));
      if (lists.mode === "write" && meetsMinimumRole(ctx.role, slackFileWriteRole(lists))) {
        tools.push(createAddListItemsTool(ctx));
        tools.push(createUpdateListItemsTool(ctx));
        tools.push(createDeleteListItemsTool(ctx, intentStore));
        tools.push(createCreateListTool(ctx));
        tools.push(createCommentOnListItemTool(ctx));
      }
    }
  }

  // Split-investigations tools (all roles, query mode only). Config-gated.
  if (ctx.config.investigations?.enabled) {
    tools.push(createStartInvestigationTool(ctx));
    tools.push(createFollowThreadTool(ctx));
    tools.push(createUnfollowThreadTool(ctx));
    tools.push(createListFollowedThreadsTool(ctx));
    tools.push(createCloseInvestigationTool(ctx));
  }

  // Lazy MCP loading — attach_integration is available whenever the mcpManager is
  // populated (i.e., lazy-loading is wired for this session). Gated so the tool is
  // hidden in contexts that can't support mid-session attachment.
  if (ctx.mcpManager) {
    tools.push(createAttachIntegrationTool(ctx));
  }

  // Lazy skill loading — list_skill_pack_skills and load_skill are available
  // whenever the skillsManager is populated (query mode with lazy-pack registry).
  if (ctx.skillsManager) {
    tools.push(createListSkillPackSkillsTool(ctx));
    tools.push(createLoadSkillTool(ctx));
  }

  // Read-only query tools — available to all roles
  tools.push(createFindRecentInteractionsTool(ctx));
  tools.push(createGetConversationStatsTool(ctx));
  tools.push(createFindSessionTranscriptTool(ctx));
  tools.push(createFindSessionsTool(ctx));
  tools.push(createFindChangesTool(ctx));
  tools.push(createFindPullRequestsTool(ctx));
  tools.push(createResolveReviewThreadTool(ctx));
  // Code-channel overview: any role; each tool checks the requester's access per channel.
  if (ctx.config.codeChannels?.enabled && ctx.slackClient && hasCodeChannelPorts()) {
    const ports = codeChannelPorts();
    tools.push(
      createListCodeChannelsTool(ctx, {
        visibleCodeChannels,
        codeChannelWorkerState: ports.codeChannelWorkerState,
        readBranchFreshness,
      }),
    );
    tools.push(
      createFindClosedCodeChannelsTool(ctx, {
        listArchivedCodeChannels,
        filterVisibleCodeChannels,
        readClosedChannelPr,
      }),
    );
    tools.push(
      createForwardToCodeChannelTool(ctx, {
        visibleCodeChannels,
        resolveCodeChannelAccess,
        forward: ports.forwardToCodeChannelWorker,
      }),
    );
  }

  // update_user — available to all roles; per-field permission gating is enforced inside the
  // tool (display_name self/admin-only; github.username open to anyone).
  tools.push(createUpdateUserTool(ctx));

  if (canEditConfig(ctx.role)) {
    tools.push(createListConfigFilesTool(ctx));
    tools.push(createReadConfigFileTool(ctx));
    tools.push(createGetSessionTraceTool(ctx));
  }

  // Memory faculty — available to everyone (the "system" cron role passes meetsMinimumRole,
  // so the daily review and plugin crons reach these without a special case).
  if (canAccessMemory(ctx.role)) {
    tools.push(createRememberTool());
    tools.push(createRecallTool());
    tools.push(createForgetTool());
    tools.push(createArchiveTool());
    tools.push(createGetArchivedTool());
    tools.push(createPruneArchiveTool());
  }

  // Register file viewer when refs are registered OR Slack client is available (fetch tools can discover them mid-query)
  if (ctx.availableRefs?.size || ctx.slackClient) {
    tools.push(createViewSlackFileTool(ctx));
  }

  const inCodeChannel = Boolean(ctx.config.codeChannels?.enabled && ctx.session.codeChannel);

  // --- Action tools (role-only gating, no session state checks) ---
  if (canRequestChanges(ctx.role) && ctx.changesWorkflowEnabled) {
    // A code channel's change runs through forward_to_worker and confirm_pr_action instead.
    if (!inCodeChannel) {
      tools.push(createProposeChangeTool(ctx, intentStore));
      tools.push(createRequestUpdateTool(ctx, intentStore));
      if (ctx.config.codeChannels?.enabled) {
        tools.push(createOpenCodeChannelTool(ctx, intentStore));
      }
    }
    tools.push(createCancelWorkerRunTool(ctx));
    if (ctx.config.tester?.enabled) {
      tools.push(createRunTestTool(ctx, intentStore));
    }
  }

  // Code-channel front turns: the progress read for everyone, worker hand-off and PR confirm for devs and the channel's helpers.
  if (inCodeChannel && ctx.slackClient) {
    tools.push(createCodeChannelProgressTool(ctx));
    if (ctx.codeChannelAccess === "dev" || ctx.codeChannelAccess === "helper") {
      tools.push(createConfirmPrActionTool(ctx, intentStore));
      if (hasCodeChannelPorts()) {
        tools.push(createForwardToWorkerTool(ctx, codeChannelPorts().forwardToCodeChannelWorker));
        if (ctx.config.tester?.enabled) {
          tools.push(createRequestRecordingTool(ctx, codeChannelPorts().requestRecording));
          tools.push(createCancelTestRunTool(ctx, codeChannelPorts().cancelAutoTest));
        }
      }
    }
  }

  if (canEditConfig(ctx.role)) {
    tools.push(createProposeConfigUpdateTool(ctx, intentStore));
    tools.push(createAdminReadFileTool());
    tools.push(createAdminWriteFileTool());
    tools.push(createAdminDescribeConfigFileTool());
    tools.push(createAdminRestartAppTool());
    tools.push(createAdminSetEnvTool());
    tools.push(createAdminListEnvTool());
    tools.push(createAdminSetRoleTool());
    tools.push(createListErrorReportsTool(ctx));
    tools.push(createReadErrorReportTool(ctx));
    if (ctx.slackClient) {
      tools.push(createAdminDeleteMessageTool(ctx));
      tools.push(createListAutoRespondRulesTool(ctx));
      tools.push(createAddAutoRespondRuleTool(ctx));
      tools.push(createUpdateAutoRespondRuleTool(ctx));
      tools.push(createToggleAutoRespondRuleTool(ctx));
      tools.push(createDeleteAutoRespondRuleTool(ctx));
    }
  }

  // --- User-created skills (config-gated; permissions enforced at tool layer) ---
  if (ctx.config.userSkills?.enabled) {
    tools.push(createListUserSkillsTool(ctx));
    tools.push(createProposeSkillCreateTool(ctx, intentStore));
    tools.push(createProposeSkillUpdateTool(ctx, intentStore));
    tools.push(createProposeSkillDisableTool(ctx, intentStore));
    tools.push(createProposeSkillRestoreTool(ctx, intentStore));
  }

  // --- Scheduled message tools (no role gating, config-gated) ---
  if (ctx.cronUserSchedules && ctx.slackClient) {
    tools.push(createScheduleReminderTool(ctx));
    tools.push(createListRemindersTool(ctx));
    tools.push(createCancelReminderTool(ctx));
    tools.push(createCreateScheduledMessageTool(ctx));
    tools.push(createListScheduledMessagesTool(ctx));
    tools.push(createGetScheduledMessageTool(ctx));
    tools.push(createGetScheduledMessageRunsTool(ctx));
    tools.push(createCancelScheduledMessageTool(ctx));
    tools.push(createUpdateScheduledMessageTool(ctx));
    tools.push(createRunScheduledMessageNowTool(ctx));
  }

  // --- Plugin tools: per plugin, one always-on SDK server (`mcp__<plugin>__*`) built
  // from tools with no serverKey, plus one SDK server per on-demand handle declared via
  // `sdk.registerToolGroup(key, ...)` (`mcp__<plugin>_<key>__*`) built from tools whose
  // serverKey matches. On-demand servers are registered with McpServerManager so
  // `attach_integration(<plugin>:<key>)` can attach them mid-session; they're also
  // included in the baseline at session start when the integration is already in
  // `session.attachedIntegrations` (resume case — the SDK's restored state expects the
  // server to match `options.mcpServers`) or is one of the session's pre-attached topics.
  const pluginMcpServers: Record<string, McpSdkServerConfigWithInstance> = {};
  const pluginToolFullNames: string[] = [];
  const pluginToolRedactions = new Map<string, ToolRedaction>();
  const connectionToolNames = new Set<string>();
  const connectionNotes = new Set<string>();
  const access = ctx.connectionAccess ?? NO_CONNECTION_ACCESS;
  const pluginResults = getLoadedPlugins().results;
  const serverFeatureIds = connectionServerFeatureIds();
  const turnInput: PluginToolTurnInput = {
    role: ctx.role,
    ...(ctx.pluginActor !== undefined && { pluginActor: ctx.pluginActor }),
    attachedIntegrations: ctx.session.attachedIntegrations ?? [],
    preAttachedTopics: ctx.preAttachedTopics ?? [],
  };
  for (const plugin of pluginResults) {
    // Every on-demand server is built (and registered for mid-session attach), so each tool is
    // judged as if its server were loaded; the baseline below loads only the servers the turn
    // starts with.
    const buildInput: PluginToolTurnInput = {
      ...turnInput,
      attachedIntegrations: [
        ...turnInput.attachedIntegrations,
        ...plugin.mcpServers.map((spec) => spec.fullName),
      ],
    };
    const byServerKey = new Map<string | undefined, SdkMcpToolDefinition<AnyZodRawShape>[]>();
    const fullNamesByServerKey = new Map<string | undefined, string[]>();
    const bucketsFor = (serverKey: string | undefined) => {
      let toolBucket = byServerKey.get(serverKey);
      if (!toolBucket) {
        toolBucket = [];
        byServerKey.set(serverKey, toolBucket);
      }
      let nameBucket = fullNamesByServerKey.get(serverKey);
      if (!nameBucket) {
        nameBucket = [];
        fullNamesByServerKey.set(serverKey, nameBucket);
      }
      return { toolBucket, nameBucket };
    };
    const stubbedFeatures = new Set<string>();
    const turnThread: CallContextEntry["thread"] = ctx.session.channelId
      ? {
          channelId: ctx.session.channelId,
          ...(ctx.session.threadTs && { threadTs: ctx.session.threadTs }),
        }
      : undefined;
    /**
     * Push a registered tool's definitions onto its server bucket. `sharedIds` lists the resource
     * ids a shareable tool may read this turn when the requester's own grant doesn't apply.
     */
    const pushRegisteredTool = (registered: RegisteredTool, sharedIds?: readonly string[]) => {
      const requires = registered.requiresConnection;
      const serverKey = registered.serverKey;
      const redaction: ToolRedaction | undefined = requires
        ? { ...registered.redact, result: registered.redact?.result ?? true }
        : registered.redact;
      const shareRoute = requires?.shareInThread && {
        share: requires.shareInThread,
        mode: sharedIds ? ("shared" as const) : ("full" as const),
        sessionId: ctx.session.sessionId,
      };
      const collected: SdkMcpToolDefinition<AnyZodRawShape>[] = [];
      registered.pushTo(collected);
      const { toolBucket, nameBucket } = bucketsFor(serverKey);
      for (const toolDef of collected) {
        const fullName = pluginMcpToolName(plugin.name, serverKey, toolDef.name);
        nameBucket.push(fullName);
        if (redaction) pluginToolRedactions.set(fullName, redaction);
        if (requires) connectionToolNames.add(fullName);
        const described = sharedIds
          ? {
              ...toolDef,
              description: `${toolDef.description} In this turn only these resources can be read: ${sharedIds.join(", ")}.`,
            }
          : toolDef;
        const withContext = withTurnContext(described, {
          access,
          pluginName: plugin.name,
          ...(requires && { feature: requires.feature }),
          ...(shareRoute && { share: shareRoute }),
          ...(turnThread && { thread: turnThread }),
          files: {
            sessionId: ctx.session.sessionId,
            ...(ctx.privateConversationOwner !== undefined && {
              privateConversationOwner: ctx.privateConversationOwner,
            }),
          },
        });
        toolBucket.push(wrapToolForRecording(withContext, fullName, recorder, redaction));
      }
    };
    /** Push a feature's connect stub onto the default server, once per feature (one stub name per feature). */
    const pushConnectStub = (stubName: string, message: string) => {
      if (stubbedFeatures.has(stubName)) return;
      stubbedFeatures.add(stubName);
      const fullName = pluginMcpToolName(plugin.name, undefined, stubName);
      const { toolBucket, nameBucket } = bucketsFor(undefined);
      nameBucket.push(fullName);
      toolBucket.push(wrapToolForRecording(connectStubTool(stubName, message), fullName, recorder));
    };
    for (const registered of plugin.tools) {
      const verdict = pluginToolTurnVerdict(plugin, registered, buildInput, access);
      if (verdict.kind === "skip") continue;
      if (verdict.kind === "register") {
        pushRegisteredTool(registered);
        continue;
      }
      if (verdict.kind === "stub") {
        pushConnectStub(verdict.stubName, verdict.message);
      } else if (verdict.note) {
        connectionNotes.add(verdict.note);
      }
      if (verdict.sharedIds) pushRegisteredTool(registered, verdict.sharedIds);
    }
    // Connection-bound MCP servers acting with this plugin's features: the server itself is
    // attached separately, so only the connect stub or prompt note lands here.
    for (const featureId of serverFeatureIds) {
      if (getFeature(featureId)?.ownerPlugin !== plugin.name) continue;
      const verdict = connectionToolVerdict(featureId, access);
      if (verdict.kind === "stub") {
        pushConnectStub(verdict.stubName, verdict.message);
      } else if (verdict.kind === "absent" && verdict.note) {
        connectionNotes.add(verdict.note);
      }
    }

    const defaultTools = byServerKey.get(undefined) ?? [];
    if (defaultTools.length > 0) {
      pluginMcpServers[plugin.name] = createSdkMcpServer({
        name: plugin.name,
        version: "1.0.0",
        tools: defaultTools,
      });
      pluginToolFullNames.push(...(fullNamesByServerKey.get(undefined) ?? []));
    }

    for (const spec of plugin.mcpServers) {
      // A cron group is never attachable: it is built only for a turn that pre-attaches it.
      if (spec.kind === "cron" && !turnInput.preAttachedTopics.includes(spec.fullName)) continue;
      const toolBucket = byServerKey.get(spec.key) ?? [];
      if (toolBucket.length === 0) {
        // A group registering tools that this turn's gates all exclude is unavailable; an
        // instructions-only group (no tools at all) stays attachable for its instructions.
        const registersTools = plugin.tools.some((tool) => tool.serverKey === spec.key);
        if (spec.kind === "onDemand" && registersTools) {
          ctx.mcpManager?.markGroupUnavailable(spec.fullName);
        }
        continue;
      }
      const serverMcpName = `${plugin.name}_${spec.key}`;
      const server = createSdkMcpServer({
        name: serverMcpName,
        version: "1.0.0",
        tools: toolBucket,
      });
      if (spec.kind === "onDemand") {
        ctx.mcpManager?.registerIntegrationServer(spec.fullName, serverMcpName, server);
      }
      if (pluginServerLoadedAtStart(spec, turnInput)) {
        pluginMcpServers[serverMcpName] = server;
        pluginToolFullNames.push(...(fullNamesByServerKey.get(spec.key) ?? []));
      }
    }
  }

  // --- Presentation tool ---
  const persistSnapshot = async (id: string, snapshot: ResponseSnapshot): Promise<void> => {
    const session = await getSession(ctx.session.sessionId);
    if (!session) return;
    const snapshots = { ...session.snapshots, [id]: snapshot };
    await updateSession(ctx.session.sessionId, { snapshots });
  };

  // Deliver one `deliver_to` entry to an explicit channel via the SHARED per-channel routine
  // (`postAnswerToChannel`) — the same code path `post_to` auto-execute uses, not a parallel
  // one. Only wired when a Slack client is present (absent in test/verify contexts).
  const slackClient = ctx.slackClient;
  const deliverToChannel: DeliverToChannelFn | undefined = slackClient
    ? async ({
        channel,
        threadTs,
        payload,
        attentionLevel,
        creationContext,
        deliveryMode,
        channelAttentionLevel,
      }) => {
        try {
          const snapshot: ResponseSnapshot = {
            text: extractDisplayText(payload.blocks),
            blocks: payload.blocks,
            ...(payload.table && { table: payload.table }),
            ...(payload.actions && payload.actions.length > 0 && { actions: payload.actions }),
            ...(payload.reactions &&
              payload.reactions.length > 0 && { reactions: payload.reactions }),
            ...(payload.suppress_unfurls === true && { suppressUnfurls: true }),
            ...(payload.thread_replies &&
              payload.thread_replies.length > 0 && { thread_replies: payload.thread_replies }),
          };
          const res = await postAnswerToChannel(
            slackClient,
            snapshot,
            channel,
            threadTs,
            undefined,
            {
              sessionId: ctx.session.sessionId,
            },
          );
          // Best-effort, non-fatal: seed an engaged session on the destination thread so human
          // replies there are picked up. Root is the entry's thread_ts, else the posted ts. A
          // seeding failure (or missing root ts) is logged, never surfaced as a delivery error.
          if (attentionLevel && attentionLevel !== "off") {
            const root = threadTs ?? res.ts;
            if (root) {
              try {
                await registerThreadSession(channel, root, {
                  attentionLevel,
                  origin: threadTs ? "joined" : "opened",
                  creationContext,
                  ...(deliveryMode && { deliveryMode }),
                });
              } catch (err) {
                logger.warn(
                  `deliver_to: failed to seed engaged thread (delivery succeeded): ${err}`,
                );
              }
            } else {
              logger.warn(
                `deliver_to: no root ts to seed engagement on (post succeeded with no ts and no thread_ts) in ${channel}`,
              );
            }
          }
          let warning: string | undefined;
          if (channelAttentionLevel) {
            if (threadTs) {
              warning =
                "channel_attention_level was ignored: it only applies to a top-level post (this entry has a thread_ts).";
            } else {
              // Best-effort like the thread seed above — a seeding failure never fails delivery.
              try {
                await seedEphemeralRule({
                  channel,
                  attentionLevel: channelAttentionLevel,
                  sessionId: ctx.session.sessionId,
                  anchorText: extractDisplayText(payload.blocks),
                  ...(creationContext && { creationContext }),
                });
              } catch (err) {
                logger.warn(
                  `deliver_to: failed to seed channel conversation (delivery succeeded): ${err}`,
                );
              }
            }
          }
          return { ok: true as const, ts: res.ts, ...(warning && { warning }) };
        } catch (error) {
          return { ok: false as const, error: errorMessage(error) };
        }
      }
    : undefined;

  const recordResponseTs = async (ts: string): Promise<void> => {
    await updateSession(ctx.session.sessionId, { responseTs: ts });
  };

  const triggerType = ctx.session.triggerType;
  const deliveryChannelId = ctx.channelReply?.channelId ?? ctx.session.channelId;
  tools.push(
    createSubmitResponseTool({
      config: ctx.config,
      intentStore,
      responseCapture,
      recorder,
      sessionId: ctx.session.sessionId,
      deliver: ctx.deliver,
      ...(deliverToChannel && { deliverToChannel }),
      recordResponseTs,
      persistSnapshot,
      // In scheduled mode, submit_response delivers top-level to the channel.
      // Pass the channel so post_to validation can reject duplicates.
      topLevelDeliveryChannel: triggerType === "scheduled" ? ctx.session.channelId : undefined,
      sessionChannelId: deliveryChannelId,
      refuseSameChannelThreadedPostTo: triggerType === "channelReply",
      allowSkip: computeAllowSkip(triggerType, ctx.skipConditions, ctx.submitResponseMode),
      skipWithoutAcknowledgment: allowsUnacknowledgedSkip(triggerType),
      allowAttentionLevel: shouldAllowAttentionLevel(triggerType),
      allowChannelAttentionLevel: shouldAllowChannelAttentionLevel(triggerType),
      ...(shouldAllowChannelAttentionLevel(triggerType) && {
        setChannelAttentionLevel: async (level: EphemeralAttentionLevel | "off") => {
          const rule = await getEphemeralRuleForChannel(deliveryChannelId);
          if (rule) await setEphemeralRuleLevel(rule.id, level);
        },
      }),
      allowPostTopLevel: shouldAllowPostTopLevel(triggerType),
      allowThreadTitle: shouldAllowThreadTitle(triggerType),
      // Formatting-hint gate: true when the response-rendering topic is loaded.
      isResponseRenderingAttached: () => isResponseRenderingAttached(ctx),
      // Top-level multi-message fields gated to scheduled (cron) context only. In DM,
      // @mention, reaction, etc. the trigger channel is the user's space and multi-message
      // there is almost never what they want — they'd ask via post_to with an explicit
      // channel. post_to's own multi-message fields are NOT gated by this flag.
      allowMultiMessage: ctx.allowMultiMessage ?? false,
      // Cap on additional_messages.length at every layer (top-level and inside post_to).
      // Sourced from config.submitResponse.maxAdditionalMessages. Falls back to the schema's
      // built-in default when absent (e.g., tests that build deps directly).
      ...(ctx.maxAdditionalMessages !== undefined && {
        maxAdditionalMessages: ctx.maxAdditionalMessages,
      }),
      // Thread context for thread_replies delivery when the primary is not posted top-level
      // (replies go in the existing thread). Not used by additional_messages, which are
      // always top-level channel posts.
      ...(ctx.session.threadTs && { sessionThreadTs: ctx.session.threadTs }),
      // Followed-thread write guard: a live reader so threads followed mid-session are
      // covered (follow_thread persists via updateSession without mutating ctx.session).
      // A read failure falls back to the boot snapshot so the guard never crashes
      // submit_response — and never silently disables itself.
      getBlockedFollowedThreads: async () => {
        let live: Awaited<ReturnType<typeof getSession>> = null;
        try {
          live = await getSession(ctx.session.sessionId);
        } catch (err) {
          logger.warn(
            `submit_response: live session read failed for followed-thread guard (${ctx.session.sessionId}), using snapshot: ${String(err)}`,
          );
        }
        return (live?.followedThreads ?? ctx.session.followedThreads ?? []).map((t) => ({
          channel: t.channel,
          threadTs: t.threadTs,
        }));
      },
      // Channelless dispatch (synthetic `channelless:<jobId>` channel id) selects the
      // "optional-post-to"-shape submit_response schema regardless of the persisted
      // submitResponseMode — there's no bound channel for a primary response, but `post_to`
      // (which carries its own explicit channel) is the legitimate delivery path. Backs the
      // `submit-response-mode` capability's channelless rule. A channelReply turn delivers
      // to its own channel, so it keeps the regular schema even on a channelless session.
      submitResponseMode:
        !ctx.channelReply && isChannellessChannelId(ctx.session.channelId)
          ? "optional-post-to"
          : ctx.submitResponseMode,
      requiredTools: ctx.requiredTools,
      ...(ctx.hasPendingInput && { hasPendingInput: ctx.hasPendingInput }),
      ...(ctx.consumePendingPushedTexts && {
        consumePendingPushedTexts: ctx.consumePendingPushedTexts,
      }),
    }),
  );

  const coreToolNames = tools.map((t) => t.name);
  const toolNames = [...coreToolNames, ...pluginToolFullNames];
  const toolRedactions = collectClackToolRedactions(tools, coreToolFullName);
  for (const [fullName, redaction] of pluginToolRedactions) {
    toolRedactions.set(fullName, redaction);
  }

  const { inlineTools, toolsByGroup } = splitCoreToolsByGroup(tools, recorder, toolRedactions);

  // Diagnostic warning: surface requiredTools entries that don't match any available tool.
  // The gate will still block delivery for these names, but a warning helps the operator
  // catch typos and misconfiguration early.
  if (ctx.requiredTools && ctx.requiredTools.length > 0) {
    const availableFullNames = new Set<string>([
      ...coreToolNames.map(coreToolFullName),
      ...pluginToolFullNames,
    ]);
    const unknown = ctx.requiredTools.filter((n) => !availableFullNames.has(n));
    if (unknown.length > 0) {
      logger.warn(
        `Session requiredTools reference unknown tool name(s): ${unknown.join(", ")}. ` +
          `The submit_response gate will block delivery until these are called — verify spelling and plugin activation.`,
      );
    }
  }

  const clackMcpServer = createSdkMcpServer({
    name: "clack",
    version: "1.0.0",
    tools: inlineTools,
  });

  const coreGroupServers = buildCoreGroupServers(toolsByGroup, ctx);

  const mcpServers: Record<string, McpSdkServerConfigWithInstance> = {
    clack: clackMcpServer,
    ...coreGroupServers,
    ...pluginMcpServers,
  };

  return {
    mcpServers,
    toolNames,
    toolRedactions,
    connectionToolNames,
    connectionNotes: [...connectionNotes],
    getResult: () => responseCapture.get(),
    getRenderedBlocks: () => {
      const blocks = responseCapture.getRenderedBlocks();
      return blocks ? asSlackBlocks(blocks) : null;
    },
    getStagedIntents: () => intentStore.getAll(),
    getToolCallHistory: () => recorder.getHistory(),
    isSkipped: () => responseCapture.isSkipped(),
    getAttentionLevel: () => responseCapture.getAttentionLevel(),
    getDeliveryMode: () => responseCapture.getDeliveryMode(),
    isPostedTopLevel: () => responseCapture.isPostedTopLevel(),
    getEscalateToOwner: () => responseCapture.getEscalateToOwner(),
  };
}

/** A core tool as the inline and group servers receive it. */
type CoreTool = SdkMcpToolDefinition<AnyZodRawShape>;

/**
 * Wraps every clack core tool so its invocation lands in the recorder under its full MCP name
 * (`mcp__clack__<tool>` inline, `mcp__clack_<group>__<tool>` grouped), and splits the wrapped
 * tools into the inline `clack` server's tools and each core group's tools. This gives
 * `submit_response`'s required-tools gate a uniform view of all tools — built-ins, action
 * tools, plugin tools — without relying on each handler to self-record. `submit_response` is
 * not wrapped because its handler already records itself and the gate needs to observe prior
 * calls when it runs.
 */
function splitCoreToolsByGroup(
  tools: ReadonlyArray<CoreTool>,
  recorder: ToolCallRecorder,
  toolRedactions: ReadonlyMap<string, ToolRedaction>,
): { inlineTools: CoreTool[]; toolsByGroup: Map<string, CoreTool[]> } {
  const inlineTools: CoreTool[] = [];
  const toolsByGroup = new Map<string, CoreTool[]>();
  for (const tool of tools) {
    const fullName = coreToolFullName(tool.name);
    const wrapped =
      tool.name === "submit_response"
        ? tool
        : wrapToolForRecording(tool, fullName, recorder, toolRedactions.get(fullName));
    const groupKey = coreGroupOfTool(tool.name);
    if (groupKey === undefined) {
      inlineTools.push(wrapped);
      continue;
    }
    const groupTools = toolsByGroup.get(groupKey) ?? [];
    groupTools.push(wrapped);
    toolsByGroup.set(groupKey, groupTools);
  }
  return { inlineTools, toolsByGroup };
}

/**
 * Builds one server per core group with a tool this turn, registered for
 * `attach_integration("clack:<key>")`. Returns the servers loaded at session start: those the
 * session already attached or the turn pre-attaches. A group the turn's gates leave empty is
 * marked unavailable, so the catalog drops it and an attach is refused.
 */
function buildCoreGroupServers(
  toolsByGroup: ReadonlyMap<string, CoreTool[]>,
  ctx: QueryToolContext,
): Record<string, McpSdkServerConfigWithInstance> {
  const coreGroupServers: Record<string, McpSdkServerConfigWithInstance> = {};
  const startNames = new Set([
    ...(ctx.session.attachedIntegrations ?? []),
    ...(ctx.preAttachedTopics ?? []),
  ]);
  for (const group of CORE_TOOL_GROUPS) {
    const publicName = coreGroupPublicName(group.key);
    const groupTools = toolsByGroup.get(group.key) ?? [];
    if (groupTools.length === 0) {
      ctx.mcpManager?.markGroupUnavailable(publicName);
      continue;
    }
    const serverName = coreGroupServerName(group.key);
    const server = createSdkMcpServer({ name: serverName, version: "1.0.0", tools: groupTools });
    ctx.mcpManager?.registerIntegrationServer(publicName, serverName, server);
    if (startNames.has(publicName)) coreGroupServers[serverName] = server;
  }
  return coreGroupServers;
}

/** The tool-definition fields the redaction map reads. */
type NamedTool = { name: string; redact?: ToolRedaction };

/** Declared redactions of core tools, keyed by full MCP name (`mcp__clack__<tool>` by default). */
function collectClackToolRedactions(
  tools: ReadonlyArray<NamedTool>,
  fullName: (toolName: string) => string = (toolName) => `mcp__clack__${toolName}`,
): Map<string, ToolRedaction> {
  const toolRedactions = new Map<string, ToolRedaction>();
  for (const tool of tools) {
    if (tool.redact) {
      toolRedactions.set(fullName(tool.name), tool.redact);
    }
  }
  return toolRedactions;
}

/** Shared worker-mode result wrapper — only the intent store varies between toolbelts. */
function workerToolsResult(
  mcpServer: ClackWorkerToolsResult["mcpServer"],
  tools: ReadonlyArray<NamedTool>,
  getStagedIntents: ClackWorkerToolsResult["getStagedIntents"],
): ClackWorkerToolsResult {
  return {
    mcpServer,
    toolNames: tools.map((t) => t.name),
    toolRedactions: collectClackToolRedactions(tools),
    getResult: () => null,
    getRenderedBlocks: () => null,
    getStagedIntents,
    getToolCallHistory: () => [],
    isSkipped: () => false,
    getAttentionLevel: () => null,
    getDeliveryMode: () => null,
    isPostedTopLevel: () => false,
    getEscalateToOwner: () => null,
  };
}

/**
 * Tester toolbelt — strictly less privileged than the worker set. No PR/push tools
 * (`git_push`/`ensure_pr`/`merge_pr`/`close_pr` are omitted, git stays read-only);
 * gains `record_and_upload` and `upload_screenshots` for delivering clips and screenshots.
 */
function buildTesterTools(ctx: WorkerToolContext): ClackWorkerToolsResult {
  const tools = [
    createReportStatusTool(ctx),
    createRecordAndUploadTool(ctx),
    createUploadScreenshotsTool(ctx),
    createRememberTool(),
    createRecallTool(),
  ];

  const mcpServer = createSdkMcpServer({
    name: "clack",
    version: "1.0.0",
    tools,
  });

  return workerToolsResult(mcpServer, tools, () => new Map());
}

function buildWorkerTools(ctx: WorkerToolContext): ClackWorkerToolsResult {
  if (ctx.kind === "test") {
    return buildTesterTools(ctx);
  }

  // Worker-side intent store — mirrors query mode (a fresh store per build, drained via
  // getStagedIntents after the run). Today only propose_spinoff stages into it.
  const intentStore = createIntentStore();

  // Tool factories return different SdkMcpToolDefinition<T> generics; `any` required for the heterogeneous array
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tools: SdkMcpToolDefinition<any>[] = [];

  // report_status is available in all worker modes
  tools.push(createReportStatusTool(ctx));

  tools.push(createGitPushTool(ctx));
  tools.push(createGitFetchTool(ctx));
  tools.push(createAwaitCiTool(ctx));
  tools.push(createEnsurePRTool(ctx));
  if (ctx.prOutcome === "merge") tools.push(createMergePRTool(ctx));
  if (ctx.prOutcome === "close") tools.push(createClosePRTool(ctx));
  tools.push(createResolveReviewThreadTool(ctx, defaultResolveReviewThreadDeps, ctx.repoUrl));
  tools.push(createReadPrFeedbackTool(ctx));
  tools.push(createReplyToReviewThreadTool(ctx));
  tools.push(createCommentOnPrTool(ctx));
  tools.push(createReadCheckRunTool(ctx));
  tools.push(createReplyWithoutChangesTool(ctx, intentStore));
  tools.push(createProposeSpinoffTool(ctx, intentStore));
  tools.push(createWorkerLoadSkillTool(ctx));
  if (ctx.config.codeChannels?.enabled && isCodeChannel(ctx.channelId)) {
    tools.push(createUpdatePlanTool(ctx));
  }

  // Memory faculty — workers tag their task so in-flight work is visible in memory,
  // and read back learned repo context (e.g. setup notes) via recall.
  tools.push(createRememberTool());
  tools.push(createRecallTool());

  const mcpServer = createSdkMcpServer({
    name: "clack",
    version: "1.0.0",
    tools,
  });

  return workerToolsResult(mcpServer, tools, () => intentStore.getAll());
}

/**
 * Build a fresh clack MCP tool server.
 * Dispatches to query or worker tool set based on the context mode.
 */
export function buildClackTools(ctx: QueryToolContext): ClackQueryToolsResult;
export function buildClackTools(ctx: WorkerToolContext): ClackWorkerToolsResult;
export function buildClackTools(ctx: ToolBuildContext): ClackToolsResult;
export function buildClackTools(ctx: ToolBuildContext): ClackToolsResult {
  if (ctx.mode === "query") {
    return buildQueryTools(ctx);
  }
  return buildWorkerTools(ctx);
}
