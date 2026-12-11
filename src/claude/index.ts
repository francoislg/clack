import { type McpServerConfig, type Query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { clackSession, type SandboxedOptions, type WarmSpare } from "./query.js";
import { captureContextUsage, projectContextUsage, type TurnContextUsage } from "./contextUsage.js";
import { queryDataAccess } from "../agentSandbox/credentialGuard.js";
import { spareKey, warmPool } from "./warmPool.js";
import { isInteractiveTrigger } from "./builtinTopics.js";
import type { ClaudeRunDriver, ClaudeRunHandle } from "./runHandle.js";
import {
  register as registerActiveRun,
  unregister as unregisterActiveRun,
  attachRunRefs,
} from "../slack/activeRuns.js";
import { getConfig, getRepositoriesDir } from "../config.js";
import { getConnectionMcpServers } from "../mcp.js";
import {
  ClaudeMessageParser,
  detectPlatformError,
  isResumeMissingError,
  platformLimitMessage,
  redactArgs,
  type PlatformLimitInfo,
} from "./messageParser.js";
import { scrub } from "../secretRedaction.js";
import {
  buildSystemPrompt,
  buildPrompt,
  shouldOmitSkillCatalogs,
  type RequesterIdentity,
} from "./promptBuilder.js";
import { trackedMemoryKindsForRole } from "../memory/trackedKinds.js";
import { detectRuntime } from "./utilities.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import type { UserRole } from "../roles.js";
import type { SessionContext, AttentionLevel, DeliveryMode } from "../sessions.js";
import { updateSession, addSessionUsage, updatePrivateConversation } from "../sessions.js";
import { selectConversation, type ConversationChoice } from "./privateConversations.js";
import { reattachConnectionServers } from "./connectionServerTurn.js";
import { dropHiddenServers, hiddenPersistedServers, visibleTopics } from "./hiddenServers.js";
import { registryForTurn } from "../connections/mcpServers.js";
import { recordUsageLimit } from "../usageLimits.js";
import type {
  SubmitResponsePayload,
  ToolCallRecord,
  StagedIntent,
  DeliverFn,
  DeliveryControl,
  ClackQueryToolsResult,
  ClackToolsResult,
  ToolRedaction,
} from "../tools/types.js";
import { McpServerManager, prepareMcpSession, completeSessionStart } from "./mcpServerManager.js";
import type { StreamEvent } from "../streaming/types.js";
import type { SlackRef } from "../slack/slackRefs.js";
import type { ChannelReplyTurn } from "../ephemeralRules.js";
import type { SlackBlocks } from "../slack/blocks.js";
import { extractDisplayText } from "../slack/blockText.js";
import { buildQueryContext } from "../tools/context.js";
import { resolveTurnCodeChannelAccess } from "../codeChannels/access.js";
import { buildClackTools } from "../tools/server.js";
import {
  resolveTurnConnections,
  type TurnConnectionAccess,
} from "../tools/pluginConnectionGate.js";
import { getLoadedPlugins } from "../plugins-core/state.js";
import { withPluginTopics } from "./pluginTopics.js";
import { discoverEagerSkillPlugins, discoverSkillPluginInfo } from "../skillPlugins.js";
import { prepareSkillsSession } from "./skillsManager.js";
import { discoverUserSkills } from "../userSkills.js";

export interface ConversationMessage {
  type: string;
  subtype?: string;
  content: string;
  timestamp: number;
  /** Typed tool call record (for clack tool calls) */
  toolCall?: { tool: string; args: Record<string, unknown>; result: Record<string, unknown> };
}

export interface ErrorRecord {
  timestamp: number;
  errorMessage: string;
  conversationTrace: ConversationMessage[];
}

export interface ClaudeResponse {
  success: boolean;
  answer: string;
  error?: string;
  /** Set when the failure is a Claude platform usage limit rather than a crash. */
  platformLimit?: PlatformLimitInfo;
  /** True when the request was aborted via AbortController (not a real error) */
  cancelled?: boolean;
  /** True when Claude chose to skip the response via submit_response skip_response flag */
  skipped?: boolean;
  /** Attention level Claude set via submit_response.attention_level this turn, if any.
   *  `"off"` means disengage. Absent when Claude left the level unchanged. */
  attentionLevel?: AttentionLevel;
  /** Delivery mode Claude set via submit_response.default_delivery_mode this turn, if any.
   *  Absent when Claude left the mode unchanged. Takes effect on the thread's next turn. */
  deliveryMode?: DeliveryMode;
  /** True when submit_response was invoked with post_top_level: true */
  postedTopLevel?: boolean;
  /** Operator-facing diagnostic Claude set via submit_response.escalate_to_owner this turn, if any.
   *  When present, the delivery layer DMs the owner and writes an error report. Absent when unset. */
  escalateToOwner?: string;
  conversationTrace?: ConversationMessage[];
  /** Captured stderr output from the Claude Code process */
  stderrOutput?: string;
  /** Structured response from submit_response tool */
  response?: SubmitResponsePayload;
  /** Pre-rendered and validated Slack blocks from submit_response */
  renderedBlocks?: SlackBlocks;
  /** Staged intents from action tools (serializable for session persistence) */
  stagedIntents?: Record<string, StagedIntent>;
  /** Tool call history from this query */
  toolCallHistory?: ToolCallRecord[];
  /** The CLI's context usage report captured at the turn's successful result. */
  contextUsage?: TurnContextUsage;
}

export interface AskClaudeOptions {
  role?: UserRole;
  /** True when the run has no requester (plugin and system turns), whatever its role. */
  noRequester?: boolean;
  /** Plugin the run acts as. Its own tools are assembled whatever the role. */
  pluginActor?: string;
  changesWorkflowEnabled?: boolean;
  /** When true, hints Claude to propose a change with auto-execute */
  workMode?: boolean;
  /** Slack WebClient for tools that need Slack API access (e.g., find_user) */
  slackClient?: import("@slack/bolt").App["client"];
  /**
   * Slack `action_token` from the triggering `message`/`app_mention` event, forwarded to the
   * tool context so `search_messages` can call `assistant.search.context`. Absent for reaction
   * and cron triggers. Never persisted.
   */
  actionToken?: string;
  /** AbortController for cancelling in-flight queries */
  abortController?: AbortController;
  /** Callback for real-time streaming events (tool calls, text) */
  onEvent?: (event: StreamEvent) => void | Promise<void>;
  /** Delivery callback — when provided, submit_response delivers to Slack directly */
  deliver?: DeliverFn;
  /** Mid-run delivery-mode switch handle — when provided, the `switch_delivery_context` tool
   *  becomes available (interactive turns only). Absent in channelless cron / worker contexts. */
  deliveryControl?: DeliveryControl;
  /** The run's registry of resolved Slack references, keyed by ref id */
  availableRefs?: Map<string, SlackRef>;
  /** User's IANA timezone (e.g., "America/New_York") for time-aware prompts */
  userTimezone?: string;
  /**
   * Current turn's speaker identity, rendered as an attribution on the `QUESTION:` line.
   * Resolved per-turn in the handler and passed through to the prompt builder; never persisted.
   * Omitted for `scheduled` runs. See `PromptOptions.requester`.
   */
  requester?: RequesterIdentity;
  /**
   * Fully-qualified MCP tool names that must be called during this run before `submit_response`
   * will be accepted (e.g., `mcp__trivia__submit_answers`). Threaded into the query context.
   */
  requiredTools?: string[];
  /**
   * Free-form skip conditions for scheduled runs. When non-empty, the prompt builder injects
   * a pre-check section and `submit_response` exposes `skip_response`. Ignored for non-scheduled
   * triggers.
   */
  skipConditions?: string;
  /**
   * Declarative override of `submit_response` schema/gating behavior. Threaded from the cron
   * job through `processMessage` to the tool-server build context. See `CronJob.submitResponseMode`.
   */
  submitResponseMode?: "always" | "optional" | "optional-post-to" | "skipped";
  /** Claude model id overriding `claudeCode.model`, threaded from the cron job. */
  model?: string;
  /** Present on `channelReply` turns; reaches the prompt builder and the tool server. */
  channelReply?: ChannelReplyTurn;
  /**
   * Effective "now" for time-sensitive tools. Threaded from the cron scheduler when a job is
   * replayed with an explicit `asOf` parameter; absent for normal scheduler-tick fires.
   * Tools that don't care ignore it; the trivia reveal processor reads it to define
   * "what counts as unprocessed at this effective time."
   */
  asOf?: Date;
  /**
   * True when the session was fired by a plugin-managed cron job (`pluginManaged: true`).
   * Gates the AVAILABLE SKILL PACKS / USER SKILLS catalogs out of the scheduled-fire prompt;
   * absent → fail open (catalogs render). See the `lazy-skill-loading` capability.
   */
  pluginManagedJob?: boolean;
  /**
   * Fires once per completed tool call (when its `tool_result` arrives from the SDK stream).
   * Populated for ALL tools the SDK dispatches — built-ins, clack MCP, plugin MCP, external MCP.
   * Use this to persist tool calls to the session incrementally for live debugging.
   */
  onToolCall?: (record: ToolCallRecord) => void | Promise<void>;
  /**
   * Topic names to pre-attach for this session. The system prompt resolver loads each topic's
   * `topics/<topic>/*.md` files (including plugin virtual defaults registered via
   * `sdk.addPluginInstruction` or a tool group's `addInstruction`) into the system prompt from
   * the first turn — Claude does not need to call `attach_integration`. Threaded from the cron
   * scheduler when the job's `attachedTopics` field is set. See the `plugin-topic-instructions`
   * capability.
   */
  preAttachedTopics?: string[];
  /** The turn's connection access, when the caller already resolved it. Resolved here otherwise. */
  connectionAccess?: TurnConnectionAccess;
  /**
   * Whether the turn was aimed at Clack by its requester; decides which connection tools it
   * gets. Absent reads as not addressed.
   */
  addressed?: boolean;
  /**
   * Fired exactly once the moment the run has attempted to claim its active-runs slot —
   * whether the claim succeeded or the slot was already occupied. Used by `processMessage`'s
   * per-thread lock (`withThreadLock`) to release as soon as the slot is settled, so the lock
   * is held only across setup, not for the run's full duration. Always invoked before the run
   * begins streaming (and on the early-abort path when the slot is occupied).
   */
  onRegistered?: () => void;
}

function summarizeContentBlocks(content: unknown[]): string {
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && "text" in block && typeof block.text === "string") {
      parts.push(scrub(block.text).substring(0, 500));
    }
    if (block && typeof block === "object" && "type" in block) {
      parts.push(`[${block.type}]`);
    }
  }
  return parts.join(" ").substring(0, 1000);
}

function hasProperty<K extends string>(obj: unknown, key: K): obj is Record<K, unknown> {
  return typeof obj === "object" && obj !== null && key in obj;
}

function summarizeMessageContent(message: unknown): string {
  if (hasProperty(message, "message") && hasProperty(message.message, "content")) {
    if (Array.isArray(message.message.content)) {
      return summarizeContentBlocks(message.message.content);
    }
  }

  if (hasProperty(message, "result") && typeof message.result === "string") {
    return scrub(message.result).substring(0, 1000);
  }

  if (hasProperty(message, "errors") && Array.isArray(message.errors)) {
    return scrub(`Errors: ${message.errors.join(", ")}`);
  }

  return scrub(JSON.stringify(message)).substring(0, 500);
}

export interface QuerySetup {
  reposDir: string;
  systemPrompt: string;
  userPrompt: string;
  model: string | undefined;
  clackTools: ClackQueryToolsResult;
  mcpServers: Record<string, McpServerConfig>;
  mcpManager: McpServerManager;
  connectionAccess: TurnConnectionAccess;
  /** Result redaction for each connection-bound MCP server, by server name. */
  connectionServerRedaction: ReadonlyMap<string, { redactResults: boolean }>;
  /** The Claude conversation this turn runs in (see `selectConversation`). */
  conversation: ConversationChoice;
  /** Servers persisted on this turn's conversation that its role may not use; they leave the run in `onQuery`. */
  hiddenPersisted: string[];
  /** The prompt with full thread context, for a resume that falls back to a fresh session. Set only when resuming. */
  fallbackPrompt?: string;
}

/**
 * Wrap the caller's `DeliverFn` so a successful delivery latches `markDelivered()` on the
 * run handle. Once latched, `sendUpdate` rejects and a follow-up spawns a fresh run instead
 * of being absorbed into a run whose delivery context is already spent. Returns `undefined`
 * untouched (test/cron contexts without a deliver callback).
 */
function wrapDeliverWithDeliveredMark(
  deliver: DeliverFn | undefined,
  markDelivered: () => void,
): DeliverFn | undefined {
  if (!deliver) return undefined;
  return async (opts) => {
    const result = await deliver(opts);
    if (result.ok) markDelivered();
    return result;
  };
}

export async function buildQuerySetup(
  session: SessionContext,
  options: AskClaudeOptions | undefined,
  hasPendingInput: () => boolean,
  consumePendingPushedTexts: () => string[],
  markDelivered: () => void,
): Promise<QuerySetup> {
  const config = getConfig();
  const reposDir = getRepositoriesDir();

  // All MCP-server setup (registry resolution, always-on loading, resume
  // attachment pre-loading, stale cleanup, manager construction) lives in the
  // `prepareMcpSession` factory. We get back a manager and the pieces needed
  // to finalize the session-start mcpServers map after building the clack/
  // plugin servers below.
  // Per-turn requester userId, or session creator when turn has no requester (e.g. scheduled).
  const userId = options?.requester?.userId ?? session.userId;
  const role = options?.role ?? "member";
  const [mcpSetup, connectionAccess, trackedMemoryKinds] = await Promise.all([
    prepareMcpSession(session, config, role, options?.preAttachedTopics),
    options?.connectionAccess ??
      resolveTurnConnections(
        {
          userId,
          role,
          noRequester: options?.noRequester,
          pluginActor: options?.pluginActor,
          channelId: session.channelId,
          slackClient: options?.slackClient,
          addressed: options?.addressed ?? false,
          accessGrants: session.accessGrants ?? [],
        },
        getLoadedPlugins().results,
      ),
    trackedMemoryKindsForRole(options?.role),
  ]);
  const preAttachedTopics = visibleTopics(options?.preAttachedTopics, mcpSetup.hiddenNames);
  const conversation = selectConversation(
    session,
    connectionAccess.connectionUserId,
    connectionAccess.usableFeatures.size > 0,
    connectionAccess.addressed || connectionAccess.scheduled,
  );
  const hiddenPersisted = hiddenPersistedServers(session, conversation, mcpSetup.hiddenNames);

  const skillsManager = prepareSkillsSession(
    session,
    discoverSkillPluginInfo(),
    config.skillPlugins,
  );

  // Top-level multi-message fields (additional_messages = top-level channel posts;
  // thread_replies = threaded replies) are gated to the scheduled (cron) trigger only.
  // In DM, @mention, reaction, auto-respond, thread-reply, and worker contexts the schema
  // hides these fields — the trigger channel is the user's conversation space and multi-
  // message there is almost never what they want (they'd use post_to with an explicit
  // channel). post_to's own multi-message fields are always available regardless.
  const allowMultiMessage = session.triggerType === "scheduled";
  const maxAdditionalMessages = config.submitResponse?.maxAdditionalMessages;

  const codeChannelAccess =
    session.codeChannel && config.codeChannels?.enabled
      ? await resolveTurnCodeChannelAccess({ userId, role }, session.codeChannel.channelId)
      : undefined;

  const toolCtx = buildQueryContext({
    userId,
    role,
    noRequester: options?.noRequester,
    pluginActor: options?.pluginActor,
    session,
    config,
    changesWorkflowEnabled: options?.changesWorkflowEnabled ?? false,
    cronUserSchedules: config.cron?.userSchedules ?? false,
    slackClient: options?.slackClient,
    actionToken: options?.actionToken,
    deliver: wrapDeliverWithDeliveredMark(options?.deliver, markDelivered),
    deliveryControl: options?.deliveryControl,
    availableRefs: options?.availableRefs,
    requiredTools: options?.requiredTools,
    skipConditions: options?.skipConditions,
    submitResponseMode: options?.submitResponseMode,
    channelReply: options?.channelReply,
    preAttachedTopics,
    allowMultiMessage,
    ...(maxAdditionalMessages !== undefined && { maxAdditionalMessages }),
    asOf: options?.asOf,
    mcpManager: mcpSetup.manager,
    skillsManager,
    hasPendingInput,
    consumePendingPushedTexts,
    connectionAccess,
    ...(codeChannelAccess !== undefined && { codeChannelAccess }),
    ...(conversation.kind === "private" && { privateConversationOwner: conversation.ownerId }),
  });
  const clackTools = buildClackTools(toolCtx);
  // Tool groups this turn's gates left empty are not offered in the catalog.
  const turnRegistry = Object.fromEntries(
    Object.entries(registryForTurn(mcpSetup.registry, connectionAccess.usableFeatures)).filter(
      ([name]) => !mcpSetup.manager.isGroupUnavailable(name),
    ),
  );

  const systemPrompt = buildSystemPrompt({
    ...options,
    trackedMemoryKinds,
    preAttachedTopics: withPluginTopics(
      preAttachedTopics ?? [],
      new Set(getLoadedPlugins().results.map((p) => p.name)),
      options?.pluginActor,
    ),
  });
  const omitSkillCatalogs = shouldOmitSkillCatalogs(session.triggerType, options?.pluginManagedJob);
  const buildUserPrompt = (conversationResume: { resumeId?: string; lastSeenThreadTs?: string }) =>
    buildPrompt(session, {
      ...options,
      mcpRegistry: turnRegistry,
      connectionNotes: clackTools.connectionNotes,
      conversationResume,
      ...(omitSkillCatalogs
        ? {}
        : {
            skillPluginsRegistry: config.skillPlugins,
            userSkills: config.userSkills?.enabled
              ? discoverUserSkills()
                  .filter((s) => !s.disabledAt)
                  .map((s) => ({ slug: s.slug, description: s.description }))
              : undefined,
          }),
    });
  const userPrompt = buildUserPrompt({
    resumeId: conversation.resumeId,
    lastSeenThreadTs: conversation.lastSeenThreadTs,
  });
  // A resume that falls back to a fresh session needs the whole thread, not the delta.
  const fallbackPrompt = conversation.resumeId ? buildUserPrompt({}) : undefined;

  // Hand the clack + plugin servers back to the factory. It hydrates the
  // manager's baseline and returns the merged `options.mcpServers` (baseline +
  // resumed attachments) so the CLI's restored state matches exactly.
  const mcpServers = completeSessionStart(
    mcpSetup,
    clackTools.mcpServers as Record<string, McpServerConfig>,
  );

  const connectionServerRedaction = new Map(
    Object.entries(getConnectionMcpServers()).map(([name, s]) => [
      name,
      { redactResults: s.redactResults },
    ]),
  );

  return {
    reposDir,
    systemPrompt,
    userPrompt,
    model: options?.model ?? config.claudeCode.model,
    clackTools,
    mcpServers,
    mcpManager: mcpSetup.manager,
    connectionAccess,
    connectionServerRedaction,
    conversation,
    hiddenPersisted,
    ...(fallbackPrompt !== undefined && { fallbackPrompt }),
  };
}

/**
 * Persist a change to the conversation a turn ran in: the session's shared conversation fields,
 * or the owner's private conversation entry.
 */
function saveConversationState(
  sessionId: string,
  conversation: ConversationChoice,
  update: { sdkSessionId?: string | null; lastSeenThreadTs?: string },
): Promise<unknown> {
  if (conversation.kind === "private") {
    return updatePrivateConversation(sessionId, conversation.ownerId, update);
  }
  const { sdkSessionId, ...rest } = update;
  return updateSession(sessionId, {
    ...rest,
    ...(sdkSessionId !== undefined && { sdkSessionId: sdkSessionId ?? undefined }),
  });
}

export function recordTraceEntry(
  message: SDKMessage,
  parsed: { toolUses: Array<{ name: string; args: Record<string, unknown> }> },
  toolRedactions: ReadonlyMap<string, ToolRedaction>,
): ConversationMessage {
  const entry: ConversationMessage = {
    type: message.type,
    subtype: "subtype" in message ? String(message.subtype) : undefined,
    content: summarizeMessageContent(message),
    timestamp: Date.now(),
  };

  if (parsed.toolUses.length > 0) {
    const first = parsed.toolUses[0];
    entry.toolCall = {
      tool: first.name,
      args: redactArgs(first.args, toolRedactions.get(first.name)),
      result: {},
    };
  }

  return entry;
}

function optionalHistory(history: ToolCallRecord[]): ToolCallRecord[] | undefined {
  return history.length > 0 ? history : undefined;
}

function buildToolResults(clackTools: ClackToolsResult): {
  structuredResponse: SubmitResponsePayload | undefined;
  renderedBlocks: SlackBlocks | undefined;
  stagedIntents: Record<string, StagedIntent>;
} {
  const structuredResponse = clackTools.getResult() ?? undefined;
  const renderedBlocks = clackTools.getRenderedBlocks() ?? undefined;

  // Convert Map to plain object for serialization
  const stagedIntents: Record<string, StagedIntent> = {};
  for (const [ref, intent] of clackTools.getStagedIntents()) {
    stagedIntents[ref] = intent;
  }

  return { structuredResponse, renderedBlocks, stagedIntents };
}

export function buildSuccessResponse(
  answer: string,
  conversationTrace: ConversationMessage[],
  clackTools: ClackToolsResult,
  streamToolHistory: ToolCallRecord[],
): ClaudeResponse {
  // Skip check must come before structuredResponse — when skipped,
  // responseCapture.get() returns null so structuredResponse is absent.
  if (clackTools.isSkipped()) {
    return {
      success: true,
      skipped: true,
      attentionLevel: clackTools.getAttentionLevel() ?? undefined,
      deliveryMode: clackTools.getDeliveryMode() ?? undefined,
      escalateToOwner: clackTools.getEscalateToOwner() ?? undefined,
      answer: "",
      conversationTrace,
      toolCallHistory: optionalHistory(streamToolHistory),
    };
  }

  const { structuredResponse, renderedBlocks, stagedIntents } = buildToolResults(clackTools);
  const optionalToolHistory = optionalHistory(streamToolHistory);
  const optionalIntents = Object.keys(stagedIntents).length > 0 ? stagedIntents : undefined;

  // If submit_response was called, use the structured response
  if (structuredResponse) {
    const answerText = extractDisplayText(structuredResponse.blocks);

    return {
      success: true,
      answer: answerText,
      conversationTrace,
      response: structuredResponse,
      renderedBlocks,
      stagedIntents: optionalIntents,
      toolCallHistory: optionalToolHistory,
      postedTopLevel: clackTools.isPostedTopLevel() || undefined,
      attentionLevel: clackTools.getAttentionLevel() ?? undefined,
      deliveryMode: clackTools.getDeliveryMode() ?? undefined,
      escalateToOwner: clackTools.getEscalateToOwner() ?? undefined,
    };
  }

  // No submit_response called — return raw text. An escalation may still have been captured
  // by a submit_response call that was rejected before it could deliver, and these two
  // outcomes are exactly when the operator most needs to hear about it, so carry it through
  // here as the skip and structured-response branches above already do.
  if (answer.trim()) {
    return {
      success: true,
      answer: answer.trim(),
      conversationTrace,
      toolCallHistory: optionalToolHistory,
      escalateToOwner: clackTools.getEscalateToOwner() ?? undefined,
    };
  }

  return {
    success: false,
    answer: "",
    error: "No response received from Claude",
    conversationTrace,
    toolCallHistory: optionalToolHistory,
    escalateToOwner: clackTools.getEscalateToOwner() ?? undefined,
  };
}

export function handleQueryError(
  error: unknown,
  sessionId: string,
  conversationTrace: ConversationMessage[],
  rawStderrOutput: string,
  streamToolHistory: ToolCallRecord[],
  abortController?: AbortController,
): ClaudeResponse {
  const toolHistory = optionalHistory(streamToolHistory);
  const stderrOutput = scrub(rawStderrOutput);
  // Detect cancellation via AbortController
  const isAbortError = error instanceof Error && error.name === "AbortError";
  const isSignalAbort =
    abortController?.signal.aborted && error instanceof Error && /aborted/i.test(error.message);

  if (isAbortError || isSignalAbort) {
    logger.info(`Claude query cancelled for session ${sessionId}`);
    return {
      success: false,
      cancelled: true,
      answer: "",
      conversationTrace,
      toolCallHistory: toolHistory,
    };
  }

  logger.error("Claude Agent SDK error:", error);
  if (stderrOutput) {
    logger.warn(`Claude stderr output:\n${stderrOutput}`);
  }
  return {
    success: false,
    answer: "",
    error: `Claude Agent SDK error: ${errorMessage(error)}`,
    conversationTrace,
    stderrOutput: stderrOutput || undefined,
    toolCallHistory: toolHistory,
  };
}

/**
 * Claim a warm spare for an interactive run that starts a fresh conversation, logging the outcome.
 * A run that gets none seeds the pool for its key. Resumed and forked runs, scheduled runs and
 * runs with no requester (plugin turns, system jobs) never claim or seed: nobody waits on them.
 */
function claimWarmSpare(
  session: SessionContext,
  conversation: ConversationChoice,
  options: SandboxedOptions,
  noRequester: boolean | undefined,
): WarmSpare | undefined {
  if (conversation.resumeId || conversation.fork) return undefined;
  if (noRequester || !isInteractiveTrigger(session.triggerType ?? session.trigger.type)) {
    return undefined;
  }
  const { sessionId } = session;
  const key = spareKey(options);
  const result = warmPool.claim(key);
  if ("spare" in result) {
    logger.info(`Warm spare claimed for session ${sessionId}`);
    return result.spare;
  }
  if (result.miss !== "disabled") {
    logger.info(`Cold start for session ${sessionId}: ${result.miss}`);
    warmPool.noteColdStart(key, options);
  }
  return undefined;
}

/**
 * Start a Claude run for the given session. Returns a `ClaudeRunHandle` whose
 * `futureResponse` resolves with the final `ClaudeResponse` once the run terminates.
 *
 * Callers may invoke `handle.sendUpdate(text)` while the run is in flight to push
 * follow-up user messages onto the live SDK Query, or `handle.stop(reason)` to abort.
 * Both reject cleanly once the run has settled (first-result-wins semantics).
 */
export async function askClaude(
  session: SessionContext,
  options?: AskClaudeOptions,
): Promise<ClaudeRunHandle> {
  // Forward-reference the run so the tool context can ask "is there pending input?"
  // before the run is constructed below. submit_response gates on this to refuse
  // finalizing while a sendUpdate push is unread.
  let runRef: ClaudeRunDriver | undefined;
  const {
    reposDir,
    systemPrompt,
    userPrompt,
    model,
    clackTools,
    mcpServers,
    mcpManager,
    connectionAccess,
    connectionServerRedaction,
    conversation,
    hiddenPersisted,
    fallbackPrompt,
  } = await buildQuerySetup(
    session,
    options,
    () => runRef?.hasPendingInput() ?? false,
    () => runRef?.consumePendingPushedTexts() ?? [],
    () => runRef?.markDelivered(),
  );

  logger.debug(`Querying Claude via Agent SDK for session ${session.sessionId}...`);

  const conversationTrace: ConversationMessage[] = [];
  const stderrLines: string[] = [];
  const streamToolHistory: ToolCallRecord[] = [];

  // Compute lastSeenThreadTs before the query starts
  const lastSeenTs = session.threadContext?.length
    ? session.threadContext[session.threadContext.length - 1].ts
    : undefined;

  // Forward declare so the run can reference itself in onTerminal (registry slot guard).
  let registeredHandle: ClaudeRunHandle | undefined;

  // The save never blocks the stream, but a private conversation's id must be persisted before
  // the turn ends: the next turn's conversation selection reads it.
  let pendingSessionIdSave: Promise<void> = Promise.resolve();
  async function awaitPrivateSessionIdSave(): Promise<void> {
    if (conversation.kind === "private") {
      await pendingSessionIdSave;
    }
  }

  const runOptions: SandboxedOptions = {
    cwd: reposDir,
    executable: detectRuntime(),
    systemPrompt,
    model,
    permissionMode: "bypassPermissions",
    tools: ["Read", "Glob", "Grep", "Skill", "WebSearch", "ToolSearch"],
    plugins: discoverEagerSkillPlugins(),
    mcpServers,
    title: session.sessionId,
    stderr: (data) => stderrLines.push(data),
  };
  const spare = claimWarmSpare(session, conversation, runOptions, options?.noRequester);

  let liveQuery: Query | undefined;
  const run = clackSession({
    prompt: userPrompt,
    ...(fallbackPrompt !== undefined && { fallbackPrompt }),
    resumeSessionId: conversation.resumeId,
    ...(conversation.fork && { forkSession: true }),
    ...(spare && { spare }),
    ...(hiddenPersisted.length > 0 && { holdInputUntilQueryReady: true }),
    dataAccess: queryDataAccess({
      sessionId: session.sessionId,
      ...(conversation.kind === "private" && { privateUserId: conversation.ownerId }),
    }),
    onSessionId: (id) => {
      pendingSessionIdSave = saveConversationState(session.sessionId, conversation, {
        sdkSessionId: id,
      }).then(
        () => undefined,
        (err) => {
          logger.warn(`Failed to save sdkSessionId: ${errorMessage(err)}`);
        },
      );
    },
    onTerminal: () => {
      mcpManager.dispose();
      if (registeredHandle) {
        unregisterActiveRun(registeredHandle);
      }
    },
    onQuery: async (query) => {
      liveQuery = query;
      // Bind the Query's setMcpServers so the manager (and by extension
      // `attach_integration`) can call it mid-session for NEW attachments.
      // Resume-time re-attach is handled at session-start — persisted
      // integrations are pre-loaded into `options.mcpServers` in buildQuerySetup
      // so the CLI's restored state matches --mcp-config exactly (otherwise we
      // get duplicate tool registrations and a 400 "tools must be unique" error).
      mcpManager.bind(
        query.setMcpServers.bind(query),
        query.mcpServerStatus.bind(query),
        query.reconnectMcpServer.bind(query),
      );
      await dropHiddenServers(mcpManager, hiddenPersisted);
      reattachConnectionServers({
        session,
        conversation,
        access: connectionAccess,
        manager: mcpManager,
      }).catch((err) => {
        logger.warn(`Failed to re-attach connection MCP servers: ${errorMessage(err)}`);
      });
    },
    options: runOptions,
  });
  runRef = run;

  // Register in the active-runs registry so concurrent messages on the same thread can
  // route through `sendUpdate` instead of spawning a parallel session. Slot is freed by
  // the `onTerminal` hook above when the run settles or stops.
  // The requester is the user whose turn this run serves, so only their follow-ups are pushed in.
  const runRequester = options?.requester?.userId ?? session.userId;
  if (
    registerActiveRun(
      { channelId: session.channelId, threadTs: session.threadTs, requester: runRequester },
      run,
    )
  ) {
    registeredHandle = run;
    // Messages queued onto this run register their refs into the run's own registry.
    if (options?.availableRefs) {
      attachRunRefs(run, {
        refs: options.availableRefs,
        session,
        connectionAccess,
        ...(options.preAttachedTopics && { preAttachedTopics: options.preAttachedTopics }),
      });
    }
  } else {
    // A registration collision means another run already owns this thread. Proceeding would
    // run a second SDK query that resumes the SAME `sdkSessionId` concurrently — corrupting
    // it — and would leave a run the stop pipeline can't reach (no registry entry). So abort
    // the duplicate instead of running it untracked. Release the per-thread lock first so the
    // owning run's waiter can proceed, then stop this run; `futureResponse` resolves cancelled
    // and the caller tears down its streamer via the cancellation path.
    logger.warn(
      `askClaude: active-runs slot already occupied for ${session.channelId}:${session.threadTs} (session ${session.sessionId}); aborting duplicate run`,
    );
    options?.onRegistered?.();
    await run.stop("duplicate run for thread");
    return run;
  }
  options?.onRegistered?.();

  // Bridge: until all callers migrate to `handle.stop(...)`, an external AbortController
  // passed via options aborts the run by triggering `run.stop`. Removed in the Slack
  // handler routing pass.
  if (options?.abortController) {
    if (options.abortController.signal.aborted) {
      void run.stop("aborted");
    } else {
      options.abortController.signal.addEventListener(
        "abort",
        () => {
          void run.stop("aborted");
        },
        { once: true },
      );
    }
  }

  async function driveRunToCompletion(): Promise<void> {
    const parser = new ClaudeMessageParser(
      options?.onEvent,
      clackTools.toolRedactions,
      clackTools.connectionToolNames,
      connectionServerRedaction,
    );
    try {
      let answer = "";
      let contextUsage: TurnContextUsage | undefined;

      for await (const message of run.messages) {
        const parsed = await parser.process(message);

        conversationTrace.push(recordTraceEntry(message, parsed, clackTools.toolRedactions));

        for (const completed of parsed.completedToolCalls) {
          streamToolHistory.push(completed);
          // Fire-and-forget: we don't want a slow `updateSession` (disk contention, etc.) to
          // stall the SDK stream. Errors are logged, not surfaced to callers.
          if (options?.onToolCall) {
            void Promise.resolve(options.onToolCall(completed)).catch((err) => {
              logger.warn(`onToolCall handler threw: ${errorMessage(err)}`);
            });
          }
        }

        if (parser.result && run.shouldSettle(message)) {
          if (parser.result.success) {
            answer = parser.result.text || parser.lastAssistantText;
            if (parser.result.usage) {
              // Fire-and-forget — don't block SDK stream teardown. addSessionUsage takes its own
              // per-session lock, so it serializes safely against the turn's finalization write.
              addSessionUsage(session.sessionId, parser.result.usage).catch((err) =>
                logger.warn(`Failed to persist session usage: ${errorMessage(err)}`),
              );
            }
            // Read the report before the break, which closes the Query.
            const report = liveQuery
              ? await captureContextUsage(liveQuery, `session ${session.sessionId}`)
              : undefined;
            if (report) contextUsage = projectContextUsage(report);
            break;
          }
          // Defensive: if a "No conversation found" error ever reaches here, the
          // clackSession wrapper should already have retried on a fresh session.
          // Clear sdkSessionId anyway so the user's next turn starts clean.
          await awaitPrivateSessionIdSave();
          if (isResumeMissingError(parser.result.error ?? "")) {
            await saveConversationState(session.sessionId, conversation, {
              sdkSessionId: null,
            }).catch((err) =>
              logger.warn(
                `Failed to clear sdkSessionId after resume-missing error: ${errorMessage(err)}`,
              ),
            );
          }
          run.settle({
            success: false,
            answer: "",
            error: `Claude query failed: ${parser.result.error}`,
            ...(parser.platformLimit && { platformLimit: parser.platformLimit }),
            conversationTrace,
            toolCallHistory: optionalHistory(streamToolHistory),
          });
          return;
        }
      }

      // Check for platform errors masquerading as successful responses. The structured
      // rate_limit_event (exact resetsAt) wins over text-based detection.
      const platformLimit =
        parser.platformLimit ??
        detectPlatformError(answer) ??
        detectPlatformError(parser.lastAssistantText);
      if (platformLimit) {
        const limitError = platformLimitMessage(platformLimit);
        logger.warn(`Platform error detected: ${limitError}`);
        await awaitPrivateSessionIdSave();
        run.settle({
          success: false,
          answer: "",
          error: limitError,
          platformLimit,
          conversationTrace,
          ...(contextUsage && { contextUsage }),
          toolCallHistory: optionalHistory(streamToolHistory),
        });
        return;
      }

      // Persist lastSeenThreadTs so the next resumed query only injects delta context
      if (lastSeenTs) {
        saveConversationState(session.sessionId, conversation, {
          lastSeenThreadTs: lastSeenTs,
        }).catch((err) => logger.warn(`Failed to save lastSeenThreadTs: ${errorMessage(err)}`));
      }

      const successResponse = buildSuccessResponse(
        answer,
        conversationTrace,
        clackTools,
        streamToolHistory,
      );
      await awaitPrivateSessionIdSave();
      run.settle({ ...successResponse, ...(contextUsage && { contextUsage }) });
    } catch (error) {
      const stderrOutput = stderrLines.join("");
      const response = handleQueryError(
        error,
        session.sessionId,
        conversationTrace,
        stderrOutput,
        streamToolHistory,
        run.abortController,
      );
      // handleQueryError already builds a complete ClaudeResponse; settle with it directly
      // rather than re-converting via run.fail (which would lose the conversationTrace etc.).
      await awaitPrivateSessionIdSave();
      run.settle(response);
    } finally {
      // Persist the final rate-limit snapshot once per run (all exit paths), for the Home Tab
      // usage panel. Fire-and-forget — a slow/failed write must never affect the run's outcome.
      const snapshot = parser.rateLimitSnapshot;
      if (snapshot) {
        recordUsageLimit(snapshot).catch((err) =>
          logger.warn(`Failed to persist usage-limit snapshot: ${errorMessage(err)}`),
        );
      }
    }
  }
  driveRunToCompletion().catch((err) => {
    logger.error(`Unexpected error in askClaude completion driver: ${errorMessage(err)}`);
  });

  return run;
}
