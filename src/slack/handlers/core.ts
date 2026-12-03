import type { App } from "@slack/bolt";
import type {
  SessionContext,
  SessionMessage,
  SessionTrigger,
  SettableAttentionLevel,
} from "../../sessions.js";
import type { AccessGrant } from "../../accessGrants.js";
import type { ChannelReplyTurn } from "../../ephemeralRules.js";
import {
  findSessionByThread,
  createSession,
  getSession,
  updateSession,
  updateThreadContext,
  appendUserMessage,
  isReactionSession,
} from "../../sessions.js";
import { getConfig, type Config } from "../../config.js";
import { logger } from "../../logger.js";
import { errorMessage } from "../../errors.js";
import { isQuiescing } from "../../shutdown.js";
import { t } from "../../i18n/t.js";
import { activeSessions } from "../activeSessions.js";
import { fetchThreadContext } from "../messagesApi.js";
import { transformUserMentions, getUserInfo } from "../userCache.js";
import { getChannelInfo } from "../channelCache.js";
import { getUserRecord } from "../../userRegistry.js";
import { openDmChannel } from "../channelResolver.js";
import { isChannellessChannelId } from "../../channelless.js";
import { resolveChannelLabel, resolveUserLabel, slackLink } from "../logContext.js";
import { getClaudeOptions, type GetClaudeOptionsArgs } from "./changeWorkflowHelper.js";
import { mergeBuiltinTopics } from "../../claude/builtinTopics.js";
import { needsSlackFilesTopic, SLACK_FILES_TOPIC } from "../slackFilesTopic.js";
import { getReactionDelivery } from "../../userPreferences.js";
import {
  getForChannelMessage as getActiveRunForChannelMessage,
  getRunRequester,
  withThreadLock,
  trackQueuedAck,
  enqueueTurn,
  getRunRefs,
  type QueuedTurn,
} from "../activeRuns.js";
import { addDeliveryReactions } from "../messageReactions.js";
import { storeDmCoordinates } from "../dmResponse.js";
import { executeAndDeliver } from "./handlerResponse.js";
import { holdWorkingStatus, isWorkingStatusSurface } from "../agentSessionStatus.js";
import { isAddressedTrigger, type TriggerType } from "../../changes/types.js";
import type { SlackFileBase } from "../slackFileBase.js";
import {
  readerGatesOf,
  resolveRefsInto,
  resolveSlackRefs,
  type ReaderGates,
  type RefSource,
  type SlackRef,
} from "../slackRefs.js";
import { accessRequestFrom, type AccessRequest } from "../requesterAccess.js";
import { getRole } from "../../roles.js";
import {
  connectionRecord,
  NO_CONNECTION_ACCESS,
  resolveTurnConnections,
  turnPluginToolNames,
  type ScheduledOwner,
} from "../../tools/pluginConnectionGate.js";
import { getLoadedPlugins } from "../../plugins-core/state.js";
import type { ClaudeRunHandle } from "../../claude/runHandle.js";
import type { AskClaudeOptions, ClaudeResponse } from "../../claude/index.js";
import { formatReferencedTag, type RequesterIdentity } from "../../claude/promptBuilder.js";
import type { SessionInfo } from "../activeSessions.js";
import type { UserRole } from "../../roles.js";

/**
 * Default emoji applied to a user message when their follow-up is appended onto an
 * in-flight Claude run via `handle.sendUpdate`. Overridable via `config.reactions.queuedFollowup`
 * (set to `null` or empty to disable).
 */
const DEFAULT_QUEUED_FOLLOWUP_REACTION = "eyes";

function resolveQueuedFollowupReaction(config: Config): string | null {
  // `undefined` => not set in config => use default; `null`/empty => explicitly disabled.
  const configured = config.reactions?.queuedFollowup;
  if (configured === null) return null;
  if (configured === undefined) return DEFAULT_QUEUED_FOLLOWUP_REACTION;
  return configured || null;
}

/**
 * Persist a follow-up queued onto an in-flight run into its session's `messages[]` so
 * debug-session and find_session_transcript see it — the SDK JSONL records the turn, and without
 * this the assistant's combined response would appear to come from nowhere. Best-effort: the
 * message is already queued, so a failure only loses the attribution (a session miss is rare —
 * the run wouldn't be in the registry without an owning session).
 */
async function persistQueuedFollowup(
  deps: CoreDeps,
  channelId: string,
  threadTs: string,
  text: string,
  userId: string,
): Promise<void> {
  try {
    const session = await deps.findSessionByThread(channelId, threadTs);
    if (!session) {
      logger.warn(
        `processMessage: in-flight run for ${channelId}:${threadTs} has no session — follow-up text not persisted to messages[]`,
      );
      return;
    }
    await deps.appendUserMessage(session.sessionId, {
      role: "user",
      source: "reply",
      text,
      ts: Date.now(),
      userId,
    });
  } catch (err) {
    logger.warn(
      `processMessage: failed to persist queued follow-up for ${channelId}:${threadTs}: ${errorMessage(err)}`,
    );
  }
}

export interface CoreDeps {
  findSessionByThread: (channelId: string, threadTs: string) => Promise<SessionContext | null>;
  createSession: (params: Parameters<typeof createSession>[0]) => Promise<SessionContext>;
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  updateSession: (
    sessionId: string,
    updates: Partial<SessionContext>,
  ) => Promise<SessionContext | null>;
  updateThreadContext: typeof updateThreadContext;
  getConfig: () => Config;
  setSessionInfo: (sessionId: string, info: SessionInfo) => void;
  fetchThreadContext: typeof fetchThreadContext;
  transformUserMentions: (client: App["client"], text: string) => Promise<string>;
  getUserInfo: typeof getUserInfo;
  getUserRecord: typeof getUserRecord;
  getChannelInfo: typeof getChannelInfo;
  resolveChannelLabel: typeof resolveChannelLabel;
  resolveUserLabel: typeof resolveUserLabel;
  slackLink: typeof slackLink;
  getClaudeOptions: (
    userId: string,
    triggerType: TriggerType,
    options?: GetClaudeOptionsArgs,
  ) => Promise<AskClaudeOptions>;
  getReactionDelivery: (userId: string) => Promise<string>;
  storeDmCoordinates: typeof storeDmCoordinates;
  executeAndDeliver: typeof executeAndDeliver;
  appendUserMessage: typeof appendUserMessage;
  withThreadLock: typeof withThreadLock;
  holdWorkingStatus: typeof holdWorkingStatus;
  trackQueuedAck: typeof trackQueuedAck;
  enqueueTurn: typeof enqueueTurn;
  getRole: typeof getRole;
  resolveSlackRefs: typeof resolveSlackRefs;
  resolveTurnConnections: typeof resolveTurnConnections;
  turnPluginToolNames: typeof turnPluginToolNames;
  getLoadedPlugins: typeof getLoadedPlugins;
}

export const defaultCoreDeps: CoreDeps = {
  findSessionByThread,
  createSession,
  getSession,
  updateSession,
  updateThreadContext,
  getConfig,
  setSessionInfo: (sessionId, info) => activeSessions.set(sessionId, info),
  fetchThreadContext,
  transformUserMentions,
  getUserInfo,
  getUserRecord,
  getChannelInfo,
  resolveChannelLabel,
  resolveUserLabel,
  slackLink,
  getClaudeOptions,
  getReactionDelivery,
  storeDmCoordinates,
  executeAndDeliver,
  appendUserMessage,
  withThreadLock,
  holdWorkingStatus,
  trackQueuedAck,
  enqueueTurn,
  getRole,
  resolveSlackRefs,
  resolveTurnConnections,
  turnPluginToolNames,
  getLoadedPlugins,
};

/**
 * The sources of a run's registry: the current message, the session's original trigger, and
 * every thread-context message. A scheduled trigger contributes its attachments, never its
 * prompt text. A message already resolved as a source (the current message, the original
 * trigger) contributes only the files of its thread-context copy, since Slack can attach an
 * unfurled canvas or List after the event; its text is not resolved twice.
 */
function runRefSources(params: ProcessMessageParams, session: SessionContext): RefSource[] {
  const sources: RefSource[] = [
    {
      ...(params.triggerType !== "scheduled" && { text: params.messageText }),
      files: params.files,
      fromCurrentMessage: true,
    },
  ];
  const trigger = session.trigger;
  const triggerTs = trigger.type === "scheduled" ? undefined : trigger.messageTs;
  if (trigger.type !== "scheduled" && trigger.messageTs !== params.messageTs) {
    sources.push({ text: trigger.messageText, files: trigger.files, fromCurrentMessage: false });
  }
  for (const msg of session.threadContext) {
    if (msg.ts === params.messageTs) {
      sources.push({ files: msg.files, fromCurrentMessage: true });
    } else if (msg.ts === triggerTs) {
      sources.push({ files: msg.files, fromCurrentMessage: false });
    } else {
      sources.push({ text: msg.text, files: msg.files, fromCurrentMessage: false });
    }
  }
  return sources;
}

/** Resolve every source concurrently and merge them, in source order, into one registry. */
async function buildRunRefs(
  req: AccessRequest,
  gates: ReaderGates,
  sources: readonly RefSource[],
  deps: CoreDeps,
  registeredTools: ReadonlySet<string>,
): Promise<Map<string, SlackRef>> {
  const registry = new Map<string, SlackRef>();
  await resolveRefsInto(req, gates, sources, registry, deps, registeredTools);
  return registry;
}

/** A plugin turn never has a requester, whatever `noRequester` says. */
function runHasNoRequester(
  params: Pick<ProcessMessageParams, "noRequester" | "pluginActor">,
): boolean {
  return params.noRequester === true || params.pluginActor !== undefined;
}

/**
 * Resolve a message queued onto a live run into that run's registry, as current-message refs,
 * and return the text to push: the message plus a `[referenced: …]` tag naming what it
 * references. A run with no attached registry gets the message unchanged.
 */
async function registerQueuedRefs(
  run: ClaudeRunHandle,
  params: ProcessMessageParams,
  config: Config,
  deps: CoreDeps,
): Promise<string> {
  const live = getRunRefs(run);
  if (!live) return params.messageText;
  const role = params.roleOverride ?? (await deps.getRole(params.userId));
  const registeredTools = deps.turnPluginToolNames(
    deps.getLoadedPlugins().results,
    {
      role,
      ...(params.pluginActor !== undefined && { pluginActor: params.pluginActor }),
      attachedIntegrations: live.session.attachedIntegrations ?? [],
      preAttachedTopics: live.preAttachedTopics ?? [],
    },
    live.connectionAccess ?? NO_CONNECTION_ACCESS,
  );
  const [refs = []] = await resolveRefsInto(
    accessRequestFrom({
      slackClient: params.client,
      userId: params.userId,
      role,
      noRequester: runHasNoRequester(params),
      session: live.session,
    }),
    readerGatesOf(config),
    [
      {
        ...(params.triggerType !== "scheduled" && { text: params.messageText }),
        files: params.files,
        fromCurrentMessage: true,
      },
    ],
    live.refs,
    deps,
    registeredTools,
  );
  const tag = formatReferencedTag(refs);
  return tag ? `${params.messageText}\n${tag}` : params.messageText;
}

/**
 * Optional per-round hook for split investigations: when a session follows threads, this
 * drains them and rebuilds its investigation delivery context before the turn. Registered by
 * the investigations engine at boot (a nullable seam so core carries no static dependency on
 * the feature). Null → no-op.
 */
type InvestigationSessionRefresher = (
  session: SessionContext,
  client: App["client"],
) => Promise<SessionContext>;

let investigationSessionRefresher: InvestigationSessionRefresher | null = null;

export function setInvestigationSessionRefresher(fn: InvestigationSessionRefresher | null): void {
  investigationSessionRefresher = fn;
}

export interface ProcessMessageParams {
  client: App["client"];
  userId: string;
  /**
   * Slack channel ID. For channelless plugin-managed cron jobs, the dispatch layer
   * synthesizes a `channelless:<jobId>` sentinel via `makeChannellessChannelId(jobId)`
   * — detect it with `isChannellessChannelId(channelId)`. Slack-API call sites MUST
   * guard against the sentinel; sessions still store it for lookup symmetry but no
   * real channel exists.
   */
  channelId: string;
  messageTs: string;
  messageText: string;
  threadTs?: string;
  triggerType: TriggerType;
  /** When true, hints Claude to propose a change with auto-execute */
  workMode?: boolean;
  /** Channel the user is viewing in the assistant panel */
  assistantChannelId?: string;
  /**
   * Slack `action_token` from the triggering `message`/`app_mention` event. Enables
   * `search_messages` (bot-token `assistant.search.context`). Absent for reaction/cron
   * triggers. Threaded onto the Claude options, never persisted to the session.
   */
  actionToken?: string;
  /** Files of every kind attached to the triggering message */
  files?: SlackFileBase[];
  /** Extra context from the auto-respond rule */
  additionalSystemPrompt?: string;
  /** When true, skip streaming UX and post the final result directly */
  silentThinking?: boolean;
  /**
   * Fully-qualified MCP tool names (e.g., `mcp__trivia__submit_answers`) that must be called during
   * this run before `submit_response` will be accepted. Populated by callers like the cron scheduler.
   */
  requiredTools?: string[];
  /**
   * Free-form conditions to evaluate at the start of a scheduled run. When non-empty, the prompt
   * builder injects a pre-check section and the `submit_response` tool schema exposes
   * `skip_response` so Claude can decline delivery. Only meaningful for `triggerType: "scheduled"`.
   */
  skipConditions?: string;
  /**
   * Declarative override of `submit_response` schema/gating behavior. Threaded from the cron
   * scheduler when the originating job declares a mode. See `CronJob.submitResponseMode` for
   * the contract. Only meaningful for `triggerType: "scheduled"`.
   */
  submitResponseMode?: "always" | "optional" | "optional-post-to" | "skipped";
  /** Claude model id overriding `claudeCode.model`, from the originating cron job. */
  model?: string;
  /**
   * When true, suppress ALL Slack output for this run — the primary `submit_response` delivery,
   * the worker `report_status` posts, and change-lifecycle status posts. Change auto-execution
   * still runs against the real channel and GitHub-side effects are unaffected. Threaded from the
   * cron scheduler when the originating job declares `silent`. See the `silent-change-execution`
   * capability. Only meaningful for `triggerType: "scheduled"`.
   */
  silent?: boolean;
  /** Pre-analysis verdict from the autoRespond gate. Forwarded onto the session trigger at
   *  creation (autoRespond only) AND onto each assistant message appended during this run. */
  preAnalysis?: string;
  /** Initial attention level seeded onto a NEW session from the trigger source (auto-respond
   *  rule or cron job). Ignored when reusing an existing thread session. Defaults to `"medium"`. */
  attentionLevel?: SettableAttentionLevel;
  /** Cron job ID for scheduled triggers — recorded on the session's trigger. */
  jobId?: string;
  /** True when the firing cron job is plugin-managed (`pluginManaged: true`). Gates the
   *  skill catalogs out of the prompt for scheduled fires; absent → fail open (catalogs
   *  render). See the `lazy-skill-loading` capability. */
  pluginManagedJob?: boolean;
  /** Emoji name (no colons) for reactions triggers — recorded on the trigger. */
  reactionEmoji?: string;
  /** autoRespond rule name — propagated onto the trigger when a rule matched. */
  autoRespondRuleName?: string;
  /**
   * Explicit role override that bypasses `getRole(userId)`. Set by the cron scheduler
   * (a plugin-managed job runs at its spec's `role`, a core system job as `"system"`) and
   * by `startThreadConversation` (`"member"`), whose synthetic actor ids have no role.
   */
  roleOverride?: UserRole;
  /** True when the run has no requester (plugin and system turns): requester-access checks
   *  treat it as such whatever its role. */
  noRequester?: boolean;
  /** Name of the plugin the turn runs as. The plugin's own tools are assembled whatever the
   *  role, and the turn carries no requester identity. */
  pluginActor?: string;
  /**
   * The creator of the firing cron job and their current role, set by the cron scheduler for
   * every run of a job with a creator (run-now by another user included). The run's
   * connection features use this user's grant; its actor stays `userId`.
   */
  scheduledOwner?: ScheduledOwner;
  /**
   * Effective "now" for time-sensitive tools. Threaded onto the Claude session/tool context
   * so tools (e.g. `process_reveal_answers`) can read it instead of relying on the
   * system-prompt REPLAY CONTEXT block. Populated by the cron scheduler on replay runs.
   */
  asOf?: Date;
  /**
   * Topic names to pre-attach for this session — surfaces `topics/<topic>/*.md` instruction
   * files (including plugin virtual defaults registered via `sdk.addPluginInstruction`) in
   * the system prompt from the first turn. Populated by the cron scheduler when the
   * originating job's `attachedTopics` field is set. Only meaningful for scheduled triggers.
   * See the `plugin-topic-instructions` capability.
   */
  preAttachedTopics?: string[];
  /**
   * Access grants seeded onto a NEW session. Populated by the cron scheduler from the
   * originating job's `accessGrants`.
   */
  accessGrants?: AccessGrant[];
  /**
   * Explicit session to continue instead of resolving by thread. Set by the ephemeral
   * channel-conversation path (`triggerType: "channelReply"`): the incoming message is
   * top-level (no `thread_ts`), but the turn must resume the anchor session — its record,
   * its `sdkSessionId` — so Claude keeps the conversation's context.
   */
  resumeSessionId?: string;
  /**
   * channelReply turns only: the turn's channel and channel-conversation prompt. Turn-scoped —
   * never written to the session.
   */
  channelReply?: ChannelReplyTurn;
  /**
   * Whether the turn was aimed at Clack by its author. Absent → `isAddressedTrigger(triggerType)`.
   * Background investigation rounds pass `false`.
   */
  addressed?: boolean;
  /**
   * Reaction-delivery choice already resolved for this message (reaction triggers only). Set on a
   * queued turn's params when the message is enqueued, so the drained turn reaches the thread
   * lock with no await before it and keeps its place in arrival order. Absent → resolved from the
   * user's preference.
   */
  reactionDelivery?: string;
}

interface ProcessingContext {
  readonly client: App["client"];
  readonly config: Config;
  readonly userId: string;
  readonly channelId: string;
  readonly messageTs: string;
  readonly messageText: string;
  readonly threadTs?: string;
  readonly effectiveThreadTs: string;
  readonly triggerType: TriggerType;
  /** When true, hints Claude to propose a change with auto-execute */
  readonly workMode: boolean;
  readonly additionalSystemPrompt?: string;
  /** Slack `action_token` from the triggering event — see `ProcessMessageParams.actionToken`. */
  readonly actionToken?: string;
  readonly requiredTools?: string[];
  readonly skipConditions?: string;
  /** Declarative submit_response mode override from the originating cron job. */
  readonly submitResponseMode?: "always" | "optional" | "optional-post-to" | "skipped";
  /** Claude model id override from the originating cron job. */
  readonly model?: string;
  /** When true, suppress all Slack output for this run. See `ProcessMessageParams.silent`. */
  readonly silent?: boolean;
  /** Effective "now" for time-sensitive tools (replay support). Threaded into Claude options. */
  readonly asOf?: Date;
  /** Files of every kind from the triggering Slack message (stored on the trigger). */
  readonly files?: SlackFileBase[];
  /** Pre-analysis verdict from the autoRespond gate. Stamped onto the session's trigger
   *  at creation (autoRespond only) AND onto each assistant message appended during this run. */
  readonly preAnalysis?: string;
  /** Initial attention level seeded onto a NEW session (auto-respond rule / cron). */
  readonly attentionLevel?: SettableAttentionLevel;
  /** Cron job ID for scheduled triggers — carried onto the trigger for provenance. */
  readonly jobId?: string;
  /** Plugin-managed firing job — see ProcessMessageParams.pluginManagedJob. */
  readonly pluginManagedJob?: boolean;
  /** Reactions trigger — the emoji that was reacted with. */
  readonly reactionEmoji?: string;
  /** autoRespond rule name — propagated onto the trigger when a rule matched. */
  readonly autoRespondRuleName?: string;
  /** Explicit role override (system jobs run as "system"; see ProcessMessageParams). */
  readonly roleOverride?: UserRole;
  /** No-requester run — see ProcessMessageParams.noRequester. */
  readonly noRequester?: boolean;
  /** Plugin the turn runs as — see ProcessMessageParams.pluginActor. */
  readonly pluginActor?: string;
  /** Firing job's creator — see ProcessMessageParams.scheduledOwner. */
  readonly scheduledOwner?: ScheduledOwner;
  /** Topic names pre-attached for the session — see ProcessMessageParams.preAttachedTopics. */
  readonly preAttachedTopics?: string[];
  /** Access grants seeded onto a NEW session — see ProcessMessageParams.accessGrants. */
  readonly accessGrants?: AccessGrant[];
  /** Explicit session to continue — see ProcessMessageParams.resumeSessionId. */
  readonly resumeSessionId?: string;
  /** Channel-conversation turn data — see ProcessMessageParams.channelReply. */
  readonly channelReply?: ChannelReplyTurn;
  /** Whether the turn was aimed at Clack by its author — see ProcessMessageParams.addressed. */
  readonly addressed: boolean;
}

/** Construct a `SessionTrigger` from the inputs we have at handler time. The switch on
 *  `triggerType` picks the right discriminated-union variant and omits fields that don't
 *  apply to that variant. */
function buildTriggerFromParams(params: {
  triggerType: TriggerType;
  userId: string;
  messageTs: string;
  messageText: string;
  files?: SlackFileBase[];
  preAnalysis?: string;
  jobId?: string;
  reactionEmoji?: string;
  autoRespondRuleName?: string;
}): SessionTrigger {
  switch (params.triggerType) {
    case "scheduled":
      return {
        type: "scheduled",
        prompt: params.messageText,
        ...(params.jobId !== undefined ? { jobId: params.jobId } : {}),
        ...(params.preAnalysis !== undefined ? { preAnalysis: params.preAnalysis } : {}),
      };
    case "reactions":
      return {
        type: "reactions",
        userId: params.userId,
        emoji: params.reactionEmoji ?? "",
        messageTs: params.messageTs,
        messageText: params.messageText,
        ...(params.files !== undefined ? { files: params.files } : {}),
      };
    case "autoRespond":
    case "threadReply":
    case "channelReply":
      // A threadReply/channelReply event here only happens when there was NO existing session
      // found (for channelReply: the anchor session vanished and the turn falls back to a
      // fresh session). Model as autoRespond for the trigger union — neither is a
      // session-creating type in its own right.
      return {
        type: "autoRespond",
        userId: params.userId,
        messageTs: params.messageTs,
        messageText: params.messageText,
        ...(params.autoRespondRuleName !== undefined
          ? { ruleName: params.autoRespondRuleName }
          : {}),
        ...(params.files !== undefined ? { files: params.files } : {}),
        ...(params.preAnalysis !== undefined ? { preAnalysis: params.preAnalysis } : {}),
      };
    case "directMessages":
      return {
        type: "directMessages",
        userId: params.userId,
        messageTs: params.messageTs,
        messageText: params.messageText,
        ...(params.files !== undefined ? { files: params.files } : {}),
      };
    case "mentions":
    default:
      return {
        type: "mentions",
        userId: params.userId,
        messageTs: params.messageTs,
        messageText: params.messageText,
        ...(params.files !== undefined ? { files: params.files } : {}),
      };
  }
}

interface DmCoordinates {
  dmChannel: string;
  dmThreadTs?: string;
}

// ============================================================
// SESSION SETUP
// ============================================================

async function setupSession(
  ctx: ProcessingContext,
  deps: CoreDeps,
): Promise<{ session: SessionContext; requester?: RequesterIdentity }> {
  const { client, config, userId, channelId, messageTs, messageText, threadTs, effectiveThreadTs } =
    ctx;

  const authResult = await client.auth.test();
  const botUserId = authResult.user_id || "";

  const threadContext = threadTs
    ? await deps.fetchThreadContext(client, channelId, threadTs, botUserId, {
        fetchUserNames: config.slack.fetchAndStoreUsername,
      })
    : [];

  // Skip mention resolution for scheduled triggers — their "message text" is a prompt,
  // not a real Slack message, and may contain example mention syntax like <@U123>.
  const processedMessageText =
    config.slack.fetchAndStoreUsername && ctx.triggerType !== "scheduled"
      ? await deps.transformUserMentions(client, messageText)
      : messageText;

  let session = ctx.resumeSessionId
    ? await deps.getSession(ctx.resumeSessionId)
    : threadTs
      ? await deps.findSessionByThread(channelId, threadTs)
      : null;

  // A reaction session belongs to its reactor: another user's turn in its thread gets a
  // fresh session kept out of the thread index, so the reaction session keeps the index.
  let threadIndexed: false | undefined;
  if (!ctx.resumeSessionId && session && isReactionSession(session) && session.userId !== userId) {
    logger.debug(
      `Reaction session ${session.sessionId} belongs to ${session.userId}; creating a separate session for ${userId}`,
    );
    session = null;
    threadIndexed = false;
  }

  // Resolve user and channel info for session attribution. For channelless cron
  // dispatch (synthetic `channelless:<jobId>` sentinel), skip the Slack lookup —
  // the channel doesn't exist as a real Slack resource. See `src/channelless.ts`.
  // The GitHub mapping feeds the per-turn QUESTION attribution (skipped for scheduled,
  // which has no human speaker); a registry read failure must never block the turn, so
  // it degrades to no handle.
  const isScheduled = ctx.triggerType === "scheduled";
  const [userInfo, channelInfo, githubUsername] = await Promise.all([
    deps.getUserInfo(client, userId),
    isChannellessChannelId(channelId) ? null : deps.getChannelInfo(client, channelId),
    isScheduled
      ? null
      : deps.getUserRecord(userId).then(
          (r) => r?.github?.username ?? null,
          (err) => {
            logger.debug(`Requester GitHub lookup failed for ${userId}: ${errorMessage(err)}`);
            return null;
          },
        ),
  ]);

  if (!session) {
    const trigger = buildTriggerFromParams({
      triggerType: ctx.triggerType,
      userId,
      messageTs,
      messageText: processedMessageText,
      files: ctx.files,
      preAnalysis: ctx.preAnalysis,
    });
    session = await deps.createSession({
      channelId,
      messageTs,
      threadTs: effectiveThreadTs,
      userId,
      trigger,
      threadContext,
      username: userInfo?.username,
      displayName: userInfo?.displayName,
      additionalSystemPrompt: ctx.additionalSystemPrompt,
      channelName: channelInfo?.name,
      attentionLevel: ctx.attentionLevel,
      accessGrants: ctx.accessGrants,
      ...(threadIndexed === false ? { threadIndexed } : {}),
    });
    logger.debug(`Created session ${session.sessionId}`);
  } else {
    await deps.updateThreadContext(session.sessionId, threadContext);
    // Append every reuse as a user continuation. messages[0] is always an assistant turn;
    // follow-up user messages (thread replies, edits, etc.) append with source: "reply".
    // The trigger on the session is immutable after creation.
    const updatedMessages: SessionMessage[] = [
      ...session.messages,
      {
        role: "user",
        source: "reply",
        text: processedMessageText,
        ts: Date.now(),
        userId,
        ...(userInfo?.username ? { username: userInfo.username } : {}),
        ...(userInfo?.displayName ? { displayName: userInfo.displayName } : {}),
      },
    ];
    const updates: Partial<SessionContext> = {
      messages: updatedMessages,
      triggerType: ctx.triggerType,
    };
    if (userId === session.userId && !session.username && userInfo?.username)
      updates.username = userInfo.username;
    if (userId === session.userId && !session.displayName && userInfo?.displayName)
      updates.displayName = userInfo.displayName;
    if (!session.channelName && channelInfo?.name) updates.channelName = channelInfo.name;
    await deps.updateSession(session.sessionId, updates);
    session = (await deps.getSession(session.sessionId))!;
  }

  // Split investigations: drain followed threads + refresh delivery context before the turn.
  if (session.followedThreads?.length && investigationSessionRefresher) {
    session = await investigationSessionRefresher(session, ctx.client);
  }

  deps.setSessionInfo(session.sessionId, {
    channelId,
    threadTs: effectiveThreadTs,
    userId,
    triggerType: ctx.triggerType,
  });

  const requester: RequesterIdentity | undefined =
    isScheduled || ctx.pluginActor
      ? undefined
      : {
          userId,
          username: userInfo?.username,
          displayName: userInfo?.displayName,
          githubUsername,
        };

  return { session, requester };
}

// ============================================================
// DM SETUP (reaction DM-first mode)
// ============================================================

/**
 * Set up DM delivery for reaction triggers: open DM, post parent message, store coordinates.
 * Returns DM coordinates if setup succeeded, null to fall back to thread mode.
 */
async function setupDmDelivery(
  ctx: ProcessingContext,
  session: SessionContext,
  deps: CoreDeps,
): Promise<DmCoordinates | null> {
  const dmChannel = await openDmChannel(ctx.client, ctx.userId);
  if (!dmChannel) {
    logger.warn("DM delivery failed, falling back to thread mode");
    return null;
  }

  // Get permalink for the original message
  let permalink: string | undefined;
  try {
    const result = await ctx.client.chat.getPermalink({
      channel: ctx.channelId,
      message_ts: ctx.messageTs,
    });
    permalink = result.permalink;
  } catch {
    // Non-critical — fall back to channel mention only
  }

  // Post a thread parent in the DM so subsequent replies are threaded
  const linkText = permalink
    ? `<${permalink}|this message> in <#${ctx.channelId}>`
    : `a message in <#${ctx.channelId}>`;
  const parent = await ctx.client.chat.postMessage({
    channel: dmChannel,
    text: `_Looking into ${linkText}..._`,
  });
  const dmThreadTs = parent.ts ?? undefined;

  // Store DM coordinates in the session
  await deps.storeDmCoordinates(
    session.sessionId,
    dmChannel,
    dmThreadTs || ctx.effectiveThreadTs,
    ctx.channelId,
    ctx.effectiveThreadTs,
  );

  return { dmChannel, dmThreadTs };
}

// ============================================================
// ASSISTANT CONTEXT
// ============================================================

/**
 * Store the assistant panel's current channel on the session.
 * Sets originChannelId on first use so follow-ups know where the conversation started.
 */
async function storeAssistantContext(
  session: SessionContext,
  assistantChannelId: string,
  deps: CoreDeps,
): Promise<SessionContext> {
  const currentSession = await deps.getSession(session.sessionId);
  const updates: Partial<SessionContext> = {
    assistantCurrentChannelId: assistantChannelId,
  };
  if (!currentSession?.assistantOriginChannelId) {
    updates.assistantOriginChannelId = assistantChannelId;
  }
  const updated = await deps.updateSession(session.sessionId, updates);
  return updated ?? session;
}

// ============================================================
// QUEUED MESSAGES
// ============================================================

/**
 * Visible ack on a message pushed into, or queued behind, a live run. Configurable via
 * `reactions.queuedFollowup` (null/empty disables). A pushed message's ack is retracted if `run`
 * ends without a response (skip or a cancel before anything was delivered), so it is recorded
 * before any await: a run that settles in the meantime must still find it. A message queued as
 * another user's turn passes no run: its turn still runs whatever the live run does.
 */
function addQueuedAck(
  run: ClaudeRunHandle | undefined,
  params: ProcessMessageParams,
  config: Config,
  deps: CoreDeps,
): void {
  const ackEmoji = resolveQueuedFollowupReaction(config);
  if (!ackEmoji) return;
  const added = addDeliveryReactions(params.client, params.channelId, params.messageTs, [
    ackEmoji,
  ]).catch((err: unknown) => {
    logger.warn(`addDeliveryReactions threw: ${errorMessage(err)}`);
  });
  if (!run) return;
  deps.trackQueuedAck(run, {
    channel: params.channelId,
    ts: params.messageTs,
    emoji: ackEmoji,
    added,
  });
}

/**
 * The params of a drained turn: the author's latest message's params, carrying every queued
 * message's text and files, so the messages start together as one turn by their author.
 */
function queuedTurnParams(params: ProcessMessageParams, turn: QueuedTurn): ProcessMessageParams {
  const latest = turn.messages[turn.messages.length - 1];
  const files = turn.messages.flatMap((message) => message.files ?? []);
  return {
    ...params,
    userId: turn.userId,
    messageText: turn.messages.map((message) => message.text).join("\n\n"),
    messageTs: latest?.ts ?? params.messageTs,
    files: files.length > 0 ? files : undefined,
  };
}

/** Start a drained turn as a normal new turn by its author. */
function startQueuedTurn(params: ProcessMessageParams, turn: QueuedTurn, deps: CoreDeps): void {
  processMessage(queuedTurnParams(params, turn), deps).catch((err: unknown) => {
    logger.warn(
      `processMessage: queued turn for ${turn.userId} in ${params.channelId} failed: ${errorMessage(err)}`,
    );
  });
}

function skippedResponse(): ClaudeResponse {
  return { success: true, skipped: true, answer: "" };
}

/** Post an ephemeral notice to a user; a failure only logs a warning naming `label`. */
async function postEphemeralNotice(
  client: App["client"],
  notice: { channel: string; user: string; thread_ts?: string; text: string },
  label: string,
): Promise<void> {
  try {
    await client.chat.postEphemeral(notice);
  } catch (err) {
    logger.warn(`${label} ephemeral notice failed: ${errorMessage(err)}`);
  }
}

/**
 * Queue another user's message behind the live run as its author's own turn, carrying the
 * reaction-delivery choice already resolved for it. A full queue gets a thread-busy notice.
 */
async function queueOtherUsersTurn(
  params: ProcessMessageParams,
  effectiveThreadTs: string,
  reactionDelivery: string | undefined,
  config: Config,
  deps: CoreDeps,
  release: () => void,
): Promise<ClaudeResponse> {
  const { client, userId, channelId, messageTs, messageText } = params;
  const turnParams: ProcessMessageParams =
    reactionDelivery === undefined ? params : { ...params, reactionDelivery };
  const queuedResult = deps.enqueueTurn(
    channelId,
    effectiveThreadTs,
    userId,
    { text: messageText, ts: messageTs, ...(params.files && { files: params.files }) },
    (turn) => startQueuedTurn(turnParams, turn, deps),
  );
  release();
  if (queuedResult.status === "rejected") {
    await postEphemeralNotice(
      client,
      {
        channel: channelId,
        user: userId,
        thread_ts: effectiveThreadTs,
        text: t("errors.thread_busy"),
      },
      "Thread-busy",
    );
    return skippedResponse();
  }
  logger.debug(
    `processMessage: queued ${userId}'s turn behind the active run for ${channelId}:${effectiveThreadTs}`,
  );
  addQueuedAck(undefined, params, config, deps);
  return skippedResponse();
}

/**
 * Push the requester's message into their live run via `handle.sendUpdate`. Returns the response
 * to return, or null when the run rejected the push (it settled meanwhile) and the caller should
 * spawn a fresh run.
 */
async function pushIntoLiveRun(
  existingRun: ClaudeRunHandle,
  params: ProcessMessageParams,
  effectiveThreadTs: string,
  config: Config,
  deps: CoreDeps,
  release: () => void,
): Promise<ClaudeResponse | null> {
  const { userId, channelId, messageText } = params;
  const pushedText = await registerQueuedRefs(existingRun, params, config, deps);
  try {
    await existingRun.sendUpdate(pushedText);
  } catch (err) {
    logger.debug(
      `processMessage: existing run rejected sendUpdate (${errorMessage(err)}); spawning a fresh run`,
    );
    return null;
  }
  logger.debug(
    `processMessage: appended follow-up to active run for ${channelId}:${effectiveThreadTs}`,
  );
  addQueuedAck(existingRun, params, config, deps);
  await persistQueuedFollowup(deps, channelId, effectiveThreadTs, messageText, userId);
  // Queued onto the existing run — nothing to register, so release the lock now.
  release();
  return skippedResponse();
}

// ============================================================
// MAIN ENTRY POINT
// ============================================================

/** One `processMessage` turn once the quiesce gate and the working-indicator hold are in place. */
async function runTurn(
  params: ProcessMessageParams,
  deps: CoreDeps,
  config: Config,
): Promise<ClaudeResponse> {
  const {
    client,
    userId,
    channelId,
    messageTs,
    messageText,
    threadTs,
    triggerType,
    workMode = false,
    silentThinking = false,
  } = params;

  // Resolve DM delivery for reaction triggers: a drained queued turn carries the choice resolved
  // when it was first processed, so it takes the thread lock with no await before it.
  const reactionDelivery =
    triggerType === "reactions"
      ? (params.reactionDelivery ?? (await deps.getReactionDelivery(userId)))
      : undefined;
  let isDm = reactionDelivery === "dm";

  const effectiveThreadTs = threadTs || messageTs;

  // Serialize the consult-then-{sendUpdate|spawn} decision per thread. Without this, the
  // synchronous registry consult below and the slot claim inside `askClaude` (which happens
  // only after session + delivery setup) are separated by a multi-await gap, so two messages
  // on one thread could both observe an empty slot and each spawn a run + streamer. The lock
  // is released (`release`) the instant the spawned run claims its slot — via `onRegistered`,
  // wired into claudeOptions below — so it is held only across setup, not the run's duration;
  // mid-run follow-ups still take the fast `sendUpdate` path.
  return deps.withThreadLock(channelId, effectiveThreadTs, async (release) => {
    // Active-runs queueing per the original spec: if a Claude run is already in flight for
    // this conversation, push the new message into it via `handle.sendUpdate(text)`. The
    // handle's first-result-wins semantics deliver the queued text to the model only if it
    // arrives before the live run produces its first `result`. On rejection (run settled
    // between the lookup and the push), fall through to the normal fresh-spawn path.
    // Skip empty/whitespace text — pushing "" into the live SDK stream is not useful.
    const existingRun = getActiveRunForChannelMessage(channelId, effectiveThreadTs, userId);
    if (existingRun && messageText.trim().length > 0) {
      // Another user's message never enters the live run: it waits as its author's own turn.
      if (getRunRequester(existingRun) !== userId) {
        return queueOtherUsersTurn(
          params,
          effectiveThreadTs,
          reactionDelivery,
          config,
          deps,
          release,
        );
      }
      const pushed = await pushIntoLiveRun(
        existingRun,
        params,
        effectiveThreadTs,
        config,
        deps,
        release,
      );
      if (pushed) return pushed;
    }

    const ctx: ProcessingContext = {
      client,
      config,
      userId,
      channelId,
      messageTs,
      messageText,
      threadTs,
      effectiveThreadTs,
      triggerType,
      workMode,
      additionalSystemPrompt: params.additionalSystemPrompt,
      actionToken: params.actionToken,
      requiredTools: params.requiredTools,
      skipConditions: params.skipConditions,
      submitResponseMode: params.submitResponseMode,
      model: params.model,
      silent: params.silent,
      asOf: params.asOf,
      files: params.files,
      preAnalysis: params.preAnalysis,
      attentionLevel: params.attentionLevel,
      jobId: params.jobId,
      pluginManagedJob: params.pluginManagedJob,
      reactionEmoji: params.reactionEmoji,
      autoRespondRuleName: params.autoRespondRuleName,
      roleOverride: params.roleOverride,
      // A plugin actor never has a requester.
      noRequester: runHasNoRequester(params),
      pluginActor: params.pluginActor,
      scheduledOwner: params.scheduledOwner,
      preAttachedTopics: params.preAttachedTopics,
      accessGrants: params.accessGrants,
      resumeSessionId: params.resumeSessionId,
      channelReply: params.channelReply,
      addressed: params.addressed ?? isAddressedTrigger(triggerType),
    };

    const userLabel = await deps.resolveUserLabel(client, userId);
    const channelLabel = await deps.resolveChannelLabel(client, channelId);
    logger.debug(
      `Processing message from ${userLabel} in ${channelLabel} (trigger: ${triggerType}${isDm ? ", dm" : ""})${await deps.slackLink(client, channelId, effectiveThreadTs)}`,
    );

    // 1. Set up or retrieve session
    let { session, requester } = await setupSession(ctx, deps);

    // 2. DM setup for reaction triggers (before executeAndDeliver sees sessionInfo)
    let dmCoords: DmCoordinates | null = null;
    if (isDm) {
      dmCoords = await setupDmDelivery(ctx, session, deps);
      if (!dmCoords) {
        isDm = false;
      }
    }

    // 3. Store assistant channel context on session before Claude runs
    if (params.assistantChannelId) {
      session = await storeAssistantContext(session, params.assistantChannelId, deps);
    }

    // 4. Update sessionInfo with DM coordinates (if set)
    const sessionInfo = {
      channelId,
      threadTs: effectiveThreadTs,
      userId,
      triggerType,
      ...(dmCoords?.dmChannel && { dmChannel: dmCoords.dmChannel }),
      ...(dmCoords?.dmThreadTs && { dmThreadTs: dmCoords.dmThreadTs }),
      ...(ctx.channelReply?.creationContext && {
        channelReplyCreationContext: ctx.channelReply.creationContext,
      }),
    };
    deps.setSessionInfo(session.sessionId, sessionInfo);

    // 5. Build Claude options and execute. The active-runs registry replaces the previous
    // in-flight tracking wrapper — `askClaude` registers itself under (channelId, threadTs)
    // when the run is constructed and deregisters via the handle's `onTerminal` hook.
    const claudeOptions = await deps.getClaudeOptions(userId, triggerType, {
      channelId,
      roleOverride: ctx.roleOverride,
    });

    // 6. Resolve the Slack references of the current message, the original trigger and the
    // thread context into the run's one registry. A plugin ref is kept only when its reader
    // tool is registered for this turn.
    const baseTopics = mergeBuiltinTopics(triggerType, ctx.preAttachedTopics);
    const role = claudeOptions.role ?? "member";
    const plugins = deps.getLoadedPlugins().results;
    const connectionAccess = await deps.resolveTurnConnections(
      {
        userId,
        role,
        noRequester: runHasNoRequester(ctx),
        ...(ctx.pluginActor !== undefined && { pluginActor: ctx.pluginActor }),
        ...(ctx.scheduledOwner !== undefined && { scheduledOwner: ctx.scheduledOwner }),
        channelId: ctx.channelReply?.channelId ?? session.channelId,
        slackClient: client,
        addressed: ctx.addressed,
        accessGrants: session.accessGrants ?? [],
      },
      plugins,
    );
    const turnRequesterId = connectionAccess.connectionUserId ?? undefined;
    const turnConnections = connectionRecord(connectionAccess);
    const registeredTools = deps.turnPluginToolNames(
      plugins,
      {
        role,
        ...(ctx.pluginActor !== undefined && { pluginActor: ctx.pluginActor }),
        attachedIntegrations: session.attachedIntegrations ?? [],
        preAttachedTopics: baseTopics ?? [],
      },
      connectionAccess,
    );
    const readerGates = readerGatesOf(config);
    const availableRefs = await buildRunRefs(
      accessRequestFrom({
        slackClient: client,
        userId,
        role,
        noRequester: ctx.noRequester,
        session,
      }),
      readerGates,
      runRefSources(params, session),
      deps,
      registeredTools,
    );
    // A List or canvas reference pre-attaches the Slack-files tool group.
    const preAttachedTopics = needsSlackFilesTopic(availableRefs.values(), readerGates)
      ? [...new Set([...(baseTopics ?? []), SLACK_FILES_TOPIC])]
      : baseTopics;
    const abortController = new AbortController();

    return deps.executeAndDeliver({
      client,
      session,
      sessionInfo,
      ...(triggerType !== "scheduled" && { turnMessageTs: ctx.messageTs }),
      claudeOptions: {
        ...claudeOptions,
        workMode,
        availableRefs,
        actionToken: ctx.actionToken,
        requiredTools: ctx.requiredTools,
        ...(requester && { requester }),
        skipConditions: ctx.skipConditions,
        submitResponseMode: ctx.submitResponseMode,
        model: ctx.model,
        ...(ctx.channelReply && { channelReply: ctx.channelReply }),
        asOf: ctx.asOf,
        pluginManagedJob: ctx.pluginManagedJob,
        ...(ctx.noRequester && { noRequester: true }),
        ...(ctx.pluginActor && { pluginActor: ctx.pluginActor }),
        preAttachedTopics,
        connectionAccess,
        addressed: ctx.addressed,
        // Releases the per-thread lock the instant this run claims its active-runs slot.
        onRegistered: release,
      },
      abortController,
      // An engaged thread marked `deliveryMode: "invisible"` runs silently; an explicit
      // `silentThinking` (cron) stays silent regardless. This is the single place the
      // per-thread mode reaches delivery, so every engaged-session reuse honors it.
      silentThinking: silentThinking || session.deliveryMode === "invisible",
      silent: ctx.silent,
      preAnalysis: ctx.preAnalysis,
      ...(turnRequesterId !== undefined && { requesterId: turnRequesterId }),
      ...(turnConnections !== undefined && { connections: turnConnections }),
    });
  });
}

export async function processMessage(
  params: ProcessMessageParams,
  deps: CoreDeps = defaultCoreDeps,
): Promise<ClaudeResponse> {
  const { client, userId, channelId, messageTs, threadTs, triggerType } = params;

  // Graceful-shutdown quiesce gate: once a shutdown drain has begun, refuse to start new
  // runs so the in-flight set only shrinks. User-initiated triggers get an ephemeral
  // "restarting" notice; proactive triggers (autoRespond) and cron fires skip silently.
  if (isQuiescing()) {
    const interactive =
      triggerType === "directMessages" ||
      triggerType === "mentions" ||
      triggerType === "reactions" ||
      triggerType === "threadReply" ||
      triggerType === "channelReply";
    if (interactive) {
      await postEphemeralNotice(
        client,
        { channel: channelId, user: userId, text: t("shutdown.restarting_notice") },
        "Quiesce",
      );
    }
    return skippedResponse();
  }

  const config = deps.getConfig();

  // The thread's agent session working indicator stays on for the whole turn.
  const workingHold = isWorkingStatusSurface(triggerType, config.directMessages.dmType)
    ? deps.holdWorkingStatus(client, channelId, threadTs || messageTs)
    : undefined;

  try {
    return await runTurn(params, deps, config);
  } finally {
    workingHold?.release();
  }
}

/**
 * Backs `sdk.startThreadConversation`. Starts a streamed, session-creating Claude
 * turn in a thread through the normal `processMessage` pipeline, common chat streamer
 * (no `silentThinking`), and an engaged `attentionLevel` so the thread auto-follows.
 * `messageTs` is the thread anchor since there is no distinct triggering message.
 *
 * The turn runs as the calling plugin (`plugin:<name>`): member tool tier plus the
 * plugin's own tools, and no requester. `params.userId` is the audience, named in the
 * system prompt so Claude addresses them; their own later replies in the thread run
 * as their own turns. Bound into `ClackSdkDeps.startThreadConversation` at the
 * `loadAndInstallPlugins` call sites.
 */
export async function startThreadConversation(
  params: {
    client: App["client"];
    channel: string;
    threadTs: string;
    userId: string;
    pluginName: string;
    prompt: string;
    additionalSystemPrompt?: string;
    attentionLevel?: SettableAttentionLevel;
  },
  deps: CoreDeps = defaultCoreDeps,
): Promise<void> {
  const audienceLine = `This conversation is with <@${params.userId}>; address them directly.`;
  await processMessage(
    {
      client: params.client,
      userId: `plugin:${params.pluginName}`,
      roleOverride: "member",
      pluginActor: params.pluginName,
      channelId: params.channel,
      messageTs: params.threadTs,
      messageText: params.prompt,
      threadTs: params.threadTs,
      triggerType: "autoRespond",
      additionalSystemPrompt:
        params.additionalSystemPrompt !== undefined
          ? `${audienceLine}\n\n${params.additionalSystemPrompt}`
          : audienceLine,
      ...(params.attentionLevel !== undefined ? { attentionLevel: params.attentionLevel } : {}),
    },
    deps,
  );
}
