// The plugin-facing half of the SDK: the `ClackSdk` contract, its supporting
// types, and the single import surface for plugin code. Import-time LIGHT by
// design — every import here is `import type` (erased) or a pure leaf/light
// module, so plugin code can value-import `sdk.js` without evaluating the
// bot-core module graph (the sdk → cronScheduler → handlers/core →
// tools/server → lifecycle → registry → plugin cycle). The implementation
// lives in `internal/factory.ts`.
import type { FSWatcher } from "node:fs";
import type {
  SdkMcpToolDefinition,
  AnyZodRawShape,
  McpSdkServerConfigWithInstance,
} from "@anthropic-ai/claude-agent-sdk";
import type { App } from "@slack/bolt";
import type { KnownBlock } from "@slack/types";
import type { z } from "zod";
import type { loadRoles, UserRole } from "../roles.js";
import type {
  MemoryEntry,
  MemorySearchResult,
  SearchMemoryArgs,
  RememberInput,
  BeforeExpireHook,
} from "../memoryRegistry.js";

export type {
  MemoryEntry,
  MemoryReference,
  StaleAfter,
  RememberInput,
  SearchMemoryArgs,
  MemorySearchResult,
  BeforeExpireResult,
  BeforeExpireHook,
} from "../memoryRegistry.js";
import type { RoleDir } from "../cascadingConfigResolver.js";
import type { CodeChannelsSurfaceDeps } from "./internal/codeChannels.js";
import type { PullRequestsSurfaceDeps } from "./internal/pullRequests.js";
import type {
  ConnectionToolMappingInput,
  ToolEntryObject,
  ToolMappingConfig,
} from "../streaming/toolMappingSchema.js";
import type { openDmChannel } from "../slack/channelResolver.js";
import type { PluginActionHandler, PluginViewHandler } from "../slack/pluginActionRegistry.js";
export type { PluginActionHandler, PluginViewHandler };
import type {
  findByPluginOwner,
  createJob,
  updateJob,
  deleteJob,
  PluginJobRole,
  SkipDate,
} from "../cronJobs.js";
import type { registerDelayedBootHandler } from "../cronCatchUp.js";
import type { registerCronFireGate, CronFireContext, CronFireDecision } from "../cronFireGates.js";
import type {
  registerChangeOutcomeListener,
  PluginChangeOutcome,
} from "../changeOutcomeListeners.js";
import type { registerThreadSession, setThreadCreationContext } from "../sessions.js";
import type {
  SettableAttentionLevel,
  AttentionLevel,
  ThreadEngagementOrigin,
} from "../sessions.js";
export type { SettableAttentionLevel, AttentionLevel, ThreadEngagementOrigin };
import type { clackQuery as defaultClackQuery } from "../claude/query.js";
import type { createFile, reservePath } from "../managedFiles/files.js";
import type { readPluginSecret } from "../pluginSecrets.js";
import type { ToolRedaction } from "../tools/types.js";
import type { AssignableRole, ConversationKind, WherePlace } from "../connections/gate.js";
export type { AssignableRole, WherePlace };
import type {
  ConnectionActionResult,
  ConnectionFeatureSpec,
  ConnectionProviderSpec,
  RegistrationResult,
} from "../connections/registry.js";
export type { ConnectionActionResult };
import type {
  ConnectionsFetchBytesResult,
  ConnectionsFetchInit,
  ConnectionsFetchResult,
} from "../connections/fetch.js";
import type { openFile } from "../managedFiles/openFile.js";
import type { PluginRefKindSpec, RegisterRefKindResult } from "../slack/pluginRefKinds.js";
import type { textResult, errorResult, MAX_TOOL_OUTPUT_CHARS } from "./toolResults.js";
import type { zodErrorToResult } from "./zodResult.js";
import type {
  imageAndTextResult,
  sourceErrorResult,
  validateQuery,
  MAX_QUERY_LENGTH,
} from "./imageSearchResult.js";
import type { BlockSchema, ALLOWED_BLOCK_TYPES } from "../slack/blockSchema.js";
import type {
  CONTAINER_MAX_CHILDREN,
  deliveredBlockCount,
  TOTAL_BLOCKS_LIMIT,
  validateBlocks,
} from "../slack/blockValidate.js";
import type { postStructuredMessage, notificationText } from "../slack/messagePoster.js";
import type { toRichTextWithEmoji } from "../slack/richText.js";

// ============================================================================
// Types
// ============================================================================

/** Tool mapping entry — same format as tool_mapping JSON config entries. */
export type ToolMapping = string | ToolEntryObject;
/** The tool-mapping file format for a connection-bound server, with `default` required. */
export type ConnectionToolMapping = ConnectionToolMappingInput;

/**
 * Translation table a plugin registers with the SDK. `en` is authoritative; other
 * supported languages MAY be partial — absent keys fall back to the EN value at
 * lookup time. Adding a new supported language to Clack's core widens this shape.
 */
export interface PluginDictionary {
  en: Record<string, string>;
  fr?: Record<string, string>;
}

/** Variable map for `sdk.t(key, vars)` — `{name}` placeholders are stringified. */
export type PluginVars = Record<string, string | number>;

/**
 * What core hands a plugin tool handler as its second argument: the turn's requester, the kind
 * of conversation the turn runs in, and a call id that core tracks only while the call runs.
 * `conversation` is for information only (a plugin may word its output differently in a
 * channel); it doesn't gate anything. Pass the context unchanged to `sdk.connections.fetch`; a
 * context kept past its call is refused.
 */
export interface TurnContext {
  requesterId: string | null;
  conversation: ConversationKind;
  callId: string;
}

/** A plugin tool definition, optionally declaring which call fields persisted records redact. */
export type PluginToolDefinition<T extends AnyZodRawShape> = SdkMcpToolDefinition<T> & {
  redact?: ToolRedaction;
};

/**
 * Declares a tool that reads one specific resource. After a successful read with the
 * requester's own connection, core records the resource on the session so later turns in the
 * thread can re-read that resource, and only that one, through the same person's connection.
 */
export interface ConnectionShareInThread {
  /** Name of the tool argument holding the resource reference. */
  resourceArg: string;
  /** Parses the argument into a stable resource id, or null when it names none. */
  resourceId: (value: string) => string | null;
}

/** Options for `registerInlineTool` and `ToolGroupHandle.registerTool`. */
export interface RegisterToolOptions {
  /**
   * The connection the tool needs: a provider key and one of this plugin's feature keys. The
   * tool is registered for a turn addressed to Clack (a DM, an @mention, a reaction, or a thread
   * reply Clack takes up) when the requester's grant makes the feature usable; otherwise a
   * connect stub or a prompt note stands in. Its result is redacted from persisted records
   * unless the definition sets `redact: { result: false }`.
   */
  requires?: {
    connection: { provider: string; feature: string; shareInThread?: ConnectionShareInThread };
  };
}

/**
 * Handle returned by `sdk.registerToolGroup` (on-demand) and `sdk.registerCronToolGroup`
 * (cron-only). Binds tools and topic instructions to the group's MCP server, and is what a
 * `CronJobSpec.toolGroups` entry names to load the group when the job fires.
 */
export interface ToolGroupHandle {
  /** Full public name, `<pluginName>:<key>` — `"trivia:rounds"`. */
  readonly fullName: string;
  /** Name of the plugin that registered the group. */
  readonly pluginName: string;
  /**
   * `"onDemand"`: listed in the AVAILABLE INTEGRATIONS catalog and attachable with
   * `attach_integration`. `"cron"`: loaded only through a cron spec's `toolGroups`.
   */
  readonly kind: "onDemand" | "cron";
  /** Fully-qualified MCP name of one of the group's tools — `mcp__<plugin>_<key>__<tool>`. */
  toolName(tool: string): string;
  /** Bind a tool to this group. Same signature as `sdk.registerInlineTool`. */
  registerTool<T extends AnyZodRawShape>(
    minRole: UserRole,
    tool: PluginToolDefinition<T>,
    mapping: ToolMapping,
    options?: RegisterToolOptions,
  ): void;
  /**
   * Add an instruction file loaded whenever the group is loaded. Stored as a virtual default at
   * `topics/<pluginName>+<key>/<pluginName>__<filename>.md`; admins override it with a file at
   * the same path under `data/configuration/<role>/`.
   */
  addInstruction(role: RoleDir, filename: string, content: string): void;
}

/**
 * What a plugin's group registration records on its load result. Consumed by the
 * effective-MCP-registry merge at boot (on-demand groups only) and by `buildClackTools` when
 * assembling the per-server SDK config.
 */
export type PluginMcpServerSpec =
  | {
      /** Suffix passed at registration — `"management"`. */
      key: string;
      /** Full public name, `<pluginName>:<key>` — `"trivia:management"`. */
      fullName: string;
      kind: "onDemand";
      /** Description shown in the AVAILABLE INTEGRATIONS catalog. */
      description: string;
    }
  | {
      /** Suffix passed at registration — `"rounds"`. */
      key: string;
      /** Full public name, `<pluginName>:<key>` — `"trivia:rounds"`. */
      fullName: string;
      kind: "cron";
    };

/**
 * Single-turn Claude call routed through `clackQuery` — inherits the
 * deployment's auth (OAuth or API key) the same way every other lightweight
 * Haiku call in Clack does.
 */
export interface AskClaudeOptions {
  model: string;
  system?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  /** No-op; the Agent SDK doesn't expose a per-call output cap. */
  max_tokens?: number;
  /** No-op; the Agent SDK doesn't expose temperature on `query`. */
  temperature?: number;
}

export interface AskClaudeResult {
  text: string;
  /** `"end_turn"` on success; otherwise the result subtype (e.g. `"error_max_turns"`). */
  stopReason: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
  };
}

/**
 * Options for {@link ClackSdk.sendMessage}. Supports exactly two delivery shapes:
 * a top-level channel message (omit `threadTs`) or a threaded reply (set `threadTs`).
 * At least one of `text` / `blocks` is required.
 */
export interface SendMessageOptions {
  /** Target Slack channel ID (e.g. `C123ABC`). */
  channel: string;
  /**
   * Message text. Required when `blocks` is omitted; also serves as the
   * notification/accessibility fallback when `blocks` is set.
   */
  text?: string;
  /** Optional Block Kit blocks. */
  blocks?: KnownBlock[];
  /** When set, the message is posted as a reply under this message `ts`. Omit for a top-level channel message. */
  threadTs?: string;
  /** Disable Slack link/media unfurling on the posted message. */
  suppressUnfurls?: boolean;
}

export type SendMessageResult =
  | { ok: true; ts: string; channel: string }
  | { ok: false; error: string };

/**
 * Options for {@link ClackSdk.startThreadConversation}. Starts a full Claude Q&A
 * turn (not the single-turn {@link ClackSdk.askClaude}) in a channel/thread,
 * creating a real session so the thread auto-follows subsequent replies.
 */
export interface StartThreadConversationOptions {
  /** Channel the conversation lives in. */
  channel: string;
  /** Message `ts` the conversation threads under (the conversation's anchor). */
  threadTs: string;
  /** User on whose behalf the turn runs — drives role resolution and session provenance. */
  userId: string;
  /** The user-turn text handed to Claude. */
  prompt: string;
  /** Extra system-prompt context (e.g. the trivia question + answer). */
  additionalSystemPrompt?: string;
  /**
   * Attention level seeded onto the conversation's session — how eagerly Clack auto-follows
   * subsequent replies. One of `always | high | medium | low`. Omit for the `"medium"` default.
   */
  attentionLevel?: SettableAttentionLevel;
}

/**
 * Declarative shape of a cron job a plugin wants to own. Passed to {@link ClackSdk.reconcileCronJobs}.
 * `specKey` is a stable identity within the plugin owner — reconcile updates existing jobs in place
 * when (plugin === ownerKey, specKey === spec.specKey) matches.
 */
export interface CronJobSpec {
  specKey: string;
  cronExpression: string;
  /**
   * Slack channel ID. Optional: omit to declare a channelless job whose delivery
   * destination is decided at fire time by Claude (via `post_to` actions). When the
   * cron job fires with no `channel`, the `submit_response` schema is mechanically
   * forced into the `"skipped"` shape — text delivery is unrepresentable; only
   * `post_to` can deliver. Requires the `channelless-cron-jobs` capability.
   */
  channel?: string;
  prompt: string;
  timezone: string;
  /**
   * Optional 1-80 character human-readable label for the schedule. Surfaced in the Home Tab
   * row and in tool-call task cards via `{name|id}` interpolation. Purely decorative — never
   * used as a lookup key. When present and valid, threaded through to the persisted
   * `CronJob.name` field on both new entries and in-place updates. When absent, the existing
   * persisted value is left untouched on updates and absent on new entries.
   */
  name?: string;
  /**
   * Fully-qualified MCP tool names the run MUST call before `submit_response` is accepted. The
   * gate force-calls every entry (its rejection tells Claude to call any missing one), so list
   * ONLY tools invoked on 100% of valid runs of this spec — the deliverable or an always-run
   * step. NEVER a conditional or mutating tool (one the prompt skips in some run shapes): forcing
   * it makes the model fabricate arguments or state on the runs where it doesn't apply.
   */
  requiredTools?: string[];
  skipConditions?: string;
  /**
   * Declarative override of the `submit_response` schema/gating behavior. See
   * `CronJob.submitResponseMode` for the full contract. Omit to leave the resulting
   * `CronJob.submitResponseMode` unset (today's auto-derivation rules apply).
   */
  submitResponseMode?: "always" | "optional" | "optional-post-to" | "skipped";
  /** Claude model id for this spec's fires. Omit to use `claudeCode.model`. */
  model?: string;
  /**
   * When true, the fire produces NO Slack output: the primary `submit_response` delivery, the
   * worker `report_status` posts, and change-lifecycle status posts are all suppressed. The job
   * still runs against its real `channel` (so change auto-execution is not treated as a
   * channelless dispatch) and GitHub-side effects (commits, PRs, PR/review comments) are
   * unaffected — "silent" means Slack-silent only. Propagated to the resulting `CronJob.silent`.
   */
  silent?: boolean;
  /**
   * Structured calendar-date skip list. Propagated as-is into the resulting `CronJob.skipDates`.
   * Omit (or pass an empty array) to leave the job's `skipDates` unset.
   */
  skipDates?: SkipDate[];
  /**
   * Topic names that SHALL be pre-attached to the Claude session when this job fires.
   * Pre-attached topics surface their `topics/<topic>/*.md` instruction files (including
   * plugin virtual defaults registered via `addPluginInstruction` or a tool group's
   * `addInstruction`) in the system prompt
   * from the first turn — Claude does not need to call `attach_integration`. Omit (or
   * pass an empty array) to leave the resulting `CronJob.attachedTopics` unset.
   * See the `plugin-topic-instructions` capability.
   */
  attachedTopics?: string[];
  /**
   * Tool groups of this plugin (on-demand or cron-only handles) loaded at session start when
   * the job fires. Each handle is persisted by its full name, after `attachedTopics`. A spec
   * holding another plugin's handle is skipped with a logged warning. Core groups, other
   * plugins' groups and external MCP servers go in `attachedTopics` instead.
   */
  toolGroups?: ToolGroupHandle[];
  /** Tool tier for core and other plugins' tools when the job fires; default "member". The plugin's own tools are always available and admin tools never are. */
  role?: PluginJobRole;
  /**
   * Attention level seeded onto the session this job's fire creates — governs how eagerly
   * Clack follows up on replies in the resulting thread. One of `always | high | medium | low`
   * (a job cannot seed a disengaged `off` thread). Omit to leave the resulting
   * `CronJob.attentionLevel` unset (the session defaults to `"medium"`).
   */
  attentionLevel?: SettableAttentionLevel;
  /**
   * Maximum minutes the effective fire may be delayed past the canonical cron slot. When set
   * (a positive integer, capped at 30), the scheduler shifts the 60-second match window forward
   * by a deterministic per-occurrence offset so the cadence reads as organic instead of always
   * landing on the exact slot. The `cronExpression` is never modified. Must stay below the
   * cron's inter-fire gap (an every-15-minute cron must use jitter < 15) or adjacent
   * occurrences can overlap. Declarative: omit to clear the resulting `CronJob.jitterMinutes`.
   */
  jitterMinutes?: number;
  /**
   * Minutes after a missed slot (e.g. one that passed while the process was down) within which
   * core replays it on boot; an integer in `[0, 20160]`. Absent means a missed slot is never
   * replayed. Declarative: omit to clear the resulting `CronJob.replayWindowMinutes`.
   */
  replayWindowMinutes?: number;
}

/**
 * Plugin-scoped structured logger. Each level prefixes log lines with the plugin name
 * (e.g. `[trivia]`) so cross-plugin logs are easy to filter. Plugins MUST use this
 * rather than importing the core logger module directly — the plugin SDK is the
 * one-and-only allowed import surface for plugin code.
 */
export interface PluginLogger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * Static-at-load-time facts about the host runtime that a plugin can use to decide
 * whether it can run. The initial set carries only `crons` (mirrors `config.cron.enabled`);
 * future capabilities live alongside as flat boolean fields.
 */
export interface ClackSdkCapabilities {
  /** True when the cron scheduler tick loop is enabled (`config.cron.enabled !== false`). */
  crons: boolean;
}

/** Plugin-facing user identity — core fields only; never carries `lastFetched` or namespaces. */
export interface ClackUser {
  userId: string;
  displayName: string;
}

/**
 * Read/merge access to the calling plugin's own per-user namespace, validated by the
 * plugin-supplied zod schema. Auto-scoped to the plugin (same convention as `readFile`).
 *
 * The namespace is persisted as JSON, so `T` MUST be JSON-serializable — use plain
 * primitives/arrays/objects in the schema, not `z.date()`, `z.map()`, `z.set()`, etc.
 */
export interface ClackSdkUserData<T> {
  get(userId: string): Promise<T | null>;
  merge(userId: string, partial: Partial<T>): Promise<void>;
}

/**
 * Centralized user registry surface. `get`/`list` expose core identity (population,
 * persistence, and freshness are handled invisibly by core); `data(schema)` reaches the
 * plugin's own namespace bag.
 */
export interface ClackSdkUsers {
  get(userId: string): Promise<ClackUser | null>;
  list(): Promise<ClackUser[]>;
  data<T>(schema: z.ZodType<T>): ClackSdkUserData<T>;
}

/** A code channel's worker state: recording, waiting for capacity, running, or idle. */
export type ClackCodeChannelState = "recording" | "waiting" | "running" | "idle";

/** A branch's freshness against its repository's default branch, or "unknown" when it can't be read. */
export type ClackCodeChannelFreshness =
  | { behindBy: number; aheadBy: number; hasConflicts?: boolean | "unknown" }
  | "unknown";

/** An open code channel as plugins see it. Never the registry record itself. */
export interface ClackCodeChannel {
  repo: string;
  branch: string;
  channelId: string;
  prUrl?: string;
  /** True unless Slack confirmed the channel is public. */
  isPrivate: boolean;
  state: ClackCodeChannelState;
  /** The Slack user id who requested the change, or "unknown". */
  owner: string;
  helpers: { userId: string; addedBy: string }[];
  /** Present only when `list({ freshness: true })` asked for it. */
  freshness?: ClackCodeChannelFreshness;
}

/** What a user can do in one code channel: steer it as a dev, as a helper, or neither. */
export type ClackCodeChannelAccess = "dev" | "helper" | "none";

/**
 * Read/merge access to the calling plugin's own data on one open code channel, validated by the
 * plugin's zod schema. `T` MUST be JSON-serializable. `merge` returns false, storing nothing,
 * when the channel is unknown, archived, or code channels are disabled.
 */
export interface ClackSdkCodeChannelData<T> {
  get(channelId: string): Promise<T | null>;
  merge(channelId: string, partial: Partial<T>): Promise<boolean>;
}

/**
 * The open code channels. `list`/`get` return views (none for an archived or unknown id, and
 * nothing while code channels are disabled); `access` resolves a user's dev/helper access with
 * the same rule code channels apply; `data(schema)` reaches the plugin's own per-channel data.
 */
export interface ClackSdkCodeChannels {
  list(options?: { freshness?: boolean }): Promise<ClackCodeChannel[]>;
  get(channelId: string): Promise<ClackCodeChannel | null>;
  access(userId: string, channelId: string): Promise<ClackCodeChannelAccess>;
  data<T>(schema: z.ZodType<T>): ClackSdkCodeChannelData<T>;
}

/**
 * A pull request's current state. `updatedAt` moves on commits, comments and reviews; `checks`
 * is the head commit's check-run verdict, "unknown" when the runs could not be read.
 */
export interface ClackPullRequestActivity {
  state: "open" | "closed" | "merged";
  headSha: string;
  updatedAt: string;
  checks: "success" | "failure" | "pending" | "none" | "unknown";
}

/** `activity` reads as "unknown" for an unknown repository or an unreadable pull request. */
export type ClackPullRequestActivityResult = ClackPullRequestActivity | "unknown";

/** Read-only pull request lookups. `repo` is a Clack repository name (`config.repositories[].name`). */
export interface ClackSdkPullRequests {
  activity(repo: string, number: number): Promise<ClackPullRequestActivityResult>;
}

/**
 * Declarative preference field shown in the Home Tab settings modal. The field name
 * must match a property on the zod schema passed to `registerPreferences`.
 */
export interface PreferenceFieldDescriptor {
  /** Field key; must be a property on the registered schema. */
  key: string;
  /** v1 supports only boolean on/off toggles. */
  type: "toggle";
  /** Translation key resolved via the plugin's own dictionary at render time. */
  label: string;
  /** Default value when the user has not set this field. */
  default: boolean;
}

/**
 * Input to `sdk.registerPreferences`: declarative preference schema and fields.
 */
export interface RegisterPreferencesInput<T> {
  schema: z.ZodType<T>;
  fields: PreferenceFieldDescriptor[];
  /**
   * Optional dictionary key for the section header shown above this plugin's fields in the
   * settings modal (resolved via the plugin's own `sdk.t` in the viewer's language). When
   * absent, the section falls back to the plugin's name.
   */
  title?: string;
}

/**
 * Per-plugin preferences declaration captured in the plugin's `PluginLoadResult`.
 * Provides field rendering hints and a translate function for label keys.
 */
export interface RegisteredPreferences {
  fields: PreferenceFieldDescriptor[];
  schema: z.ZodType<object>;
  /** Optional dictionary key for the modal section header (falls back to the plugin name). */
  title?: string;
  /**
   * Resolve a label key via the plugin's dictionary, in the viewer's active language. A key with
   * no translation (e.g. a per-item literal like a game name) surfaces via the caller's fallback.
   */
  translate: (key: string) => string;
}

/**
 * Per-user preferences surface — read the calling plugin's preference slice
 * validated against its schema.
 *
 * Distinct from {@link ClackSdkUserData} (`sdk.users.data`): `users.data` is a
 * bot-managed per-user namespace the plugin reads AND writes freely (extension
 * state). `preferences` is a USER-owned choice store — the user sets it from the
 * Home Tab settings modal (via {@link ClackSdk.registerPreferences}) and the
 * plugin only reads it here; there is no plugin-side write path.
 */
export interface ClackSdkPreferences {
  /** Read this plugin's preference slice for a user, validated against `schema`; null if unset or invalid. */
  get<T>(userId: string, schema: z.ZodType<T>): Promise<T | null>;
}

/**
 * Read/merge access to the calling plugin's own namespace slice on a memory entry, validated by
 * the plugin-supplied zod schema. Auto-scoped to the plugin. `merge` rejects when no core entry
 * exists for `id` (memory is core-first — remember the entry before attaching a slice). The
 * namespace is persisted as JSON, so `T` MUST be JSON-serializable.
 */
export interface ClackSdkMemoryData<T> {
  get(id: string): Promise<T | null>;
  /**
   * Merge `partial` into the slice. Defaults to bumping the entry's `updatedAt`; pass
   * `{ touch: false }` for a bookkeeping write that preserves it (so the plugin can snapshot
   * `updatedAt` in the slice and detect later content changes against the snapshot).
   */
  merge(id: string, partial: Partial<T>, opts?: { touch?: boolean }): Promise<void>;
}

/**
 * Core memory faculty surface — Clack's plugin-agnostic notebook. `get`/`list`/`recall` expose
 * whole entries (incl. every plugin's namespace data); `data(schema)` reaches the plugin's own
 * slice; `onBeforeExpire` registers a pre-expire hook so the daily review won't prune an entry
 * whose slice the plugin still has live work on.
 */
export interface ClackSdkMemory {
  get(id: string): Promise<MemoryEntry | null>;
  list(): Promise<MemoryEntry[]>;
  recall(args: SearchMemoryArgs): Promise<MemorySearchResult>;
  /**
   * Create or update a core entry. Preserves existing plugin namespaces and `createdAt`. This is
   * also how a plugin signals "this can go soon" — set a short `staleAfter.date` (a grace window)
   * rather than deleting, so the entry survives long enough to be resurrected if work resumes.
   * Plugins intentionally CANNOT delete; only the core daily review prunes (after the grace
   * passes, honoring the pre-expire hook).
   */
  remember(input: RememberInput): Promise<MemoryEntry>;
  data<T>(schema: z.ZodType<T>): ClackSdkMemoryData<T>;
  onBeforeExpire(fn: BeforeExpireHook): void;
}

/**
 * One labelled choice on a staged connection action's prompt. `id` matches `^[a-z0-9_-]{1,32}$`
 * and is unique within the action; `label` is 1–75 characters of the plugin's localized text
 * (`sdk.t`); `highlighted` renders the choice as the primary button (at most one per action).
 */
export interface ConnectionActionChoice {
  id: string;
  label: string;
  highlighted?: boolean;
}

export interface ClackSdkConnections {
  /**
   * Send a request to one of the provider's API hosts with the requester's access token, from
   * inside a connection-gated tool call. `ctx` is the `TurnContext` the handler received. The
   * token never reaches the plugin; refused requests return `{ ok: false, error }`.
   */
  fetch(
    ctx: unknown,
    provider: string,
    url: string,
    init?: ConnectionsFetchInit,
  ): Promise<ConnectionsFetchResult>;
  /**
   * Like {@link fetch}, but the body comes back as undecoded bytes (`Buffer`) and the request
   * may take up to 60 seconds: for file downloads. Same checks and 25 MB limit.
   */
  fetchBytes(
    ctx: unknown,
    provider: string,
    url: string,
    init?: ConnectionsFetchInit,
  ): Promise<ConnectionsFetchBytesResult>;
  /**
   * Register the executor for staged actions under `key`. It runs when the requester confirms an
   * action staged with {@link stageAction}. `ctx` is live while the executor runs, so
   * `connections.fetch` works with it. The returned `text` is shown to the requester in place of
   * the prompt; localize it with `sdk.t`. `choice` is the id of the choice the requester clicked,
   * or undefined when the action was staged without choices (they clicked Confirm).
   */
  registerAction(
    key: string,
    executor: (
      payload: unknown,
      ctx: TurnContext,
      choice: string | undefined,
    ) => Promise<ConnectionActionResult>,
  ): void;
  /**
   * Stage a write instead of performing it, from inside a connection-gated tool's handler (`ctx`
   * is the `TurnContext` it received). Core shows the requester a prompt with `summary` (Slack
   * mrkdwn, localized with `sdk.t`) and runs the executor registered for `key` with `payload`
   * only when they confirm. The tool should then return a result telling Claude the change is
   * pending the requester's confirmation.
   *
   * Without `choices` the prompt shows Confirm/Cancel. With `choices` (1–3, ids matching
   * `^[a-z0-9_-]{1,32}$` and unique, labels 1–75 characters, at most one `highlighted`, rendered
   * as the primary button) it shows one button per choice plus Cancel; clicking a choice is the
   * confirmation, and the executor receives that choice's id.
   */
  stageAction(
    ctx: unknown,
    action: {
      key: string;
      payload: unknown;
      summary: string;
      choices?: ConnectionActionChoice[];
    },
  ): Promise<{ ok: true } | { ok: false; error: string }>;
}

export interface ClackSdkSecrets {
  /** The value of `key` in this plugin's own secrets file (`<secure>/plugins/<name>/.env`), or undefined. */
  get(key: string): string | undefined;
}

/** A file fetched from an external source, handed to Claude with {@link ClackSdkFiles.open}. */
export interface ClackSdkOpenFile {
  /** The file's name at its source, shown to Claude (never used as a private file's name). */
  name: string;
  mimeType: string;
  /** The file's id at its source. */
  sourceId: string;
  /** The source's version marker (e.g. a checksum or modification time); omit when the id alone identifies the content. */
  version?: string;
  /** Size in bytes when known, shown for files that cannot be opened. */
  size?: number;
  /** Fetch the bytes; called only when no reusable copy exists and the type can be opened. */
  load: () => Promise<{ ok: true; bytes: Buffer } | { ok: false; error: string }>;
}

/** MCP tool result {@link ClackSdkFiles.open} returns for the tool to hand back to Claude. */
export type ClackSdkOpenFileResult = {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: true;
};

/**
 * Files in Clack's managed downloads folder. A plugin's own output files (charts, exports, media)
 * are tagged when created and deleted by the retention sweep — never keep state here. `open` hands
 * a file fetched from an external source to Claude.
 */
export interface ClackSdkFiles {
  /** Write `data` to a new file named `name` (basename only; a numeric suffix avoids collisions). Returns its absolute path. */
  create(name: string, data: string | Buffer): Promise<string>;
  /** Reserve a new, tagged path for an external process (e.g. ffmpeg) to write. Nothing is written. */
  reservePath(name: string): Promise<string>;
  /**
   * Hand a file fetched from an external source to Claude, from inside a tool call (`ctx` is the
   * `TurnContext` the handler received). Core picks the result by type: an image block, inline
   * text, a PDF saved for the Read tool, or metadata only. The file is saved in the downloads
   * folder of the access that fetched it: the requester's private folder when the call used
   * their own connection in their private conversation, else the session's shared folder. A
   * copy with the same `sourceId` and `version` in that folder is reused and `load` is not called.
   */
  open(ctx: unknown, file: ClackSdkOpenFile): Promise<ClackSdkOpenFileResult>;
}

export interface ClackSdk {
  /**
   * Plugin-scoped logger. Prefixes every line with `[<pluginName>]` for filterability.
   * Use this instead of importing the core `logger` module from `src/logger.ts` —
   * direct imports from outside the SDK are not allowed in plugin code.
   */
  logger: PluginLogger;
  /**
   * Static-at-load-time capability flags. Plugins read these to decide whether they can
   * run. When a required capability is false, the plugin SHOULD call {@link error} with
   * a human-readable reason and `return` from its init.
   */
  capabilities: ClackSdkCapabilities;
  /**
   * Record a load-time problem on the plugin's `PluginLoadResult.errors`. Non-fatal:
   * the call returns and the plugin decides whether to also `return` (e.g. when the
   * problem makes the plugin non-functional) or continue (for partial degradation).
   * MAY be called multiple times to record independent problems. Errors accumulate in
   * call order and surface on the Home Tab's `Status > Plugins` section.
   */
  error(reason: string): void;
  /**
   * Register baseline instruction content, loaded on every turn. Stored as a virtual default at
   * `<pluginName>__<filename>.md`; admins override it with a file at the same path under
   * `data/configuration/<role>/`.
   */
  addInlineInstruction(role: RoleDir, filename: string, content: string): void;
  /**
   * Register instruction content for the plugin's own topic (topic name = plugin name), loaded
   * whenever one of the plugin's groups is loaded. Stored as a virtual default at
   * `topics/<pluginName>/<pluginName>__<filename>.md`; admins override it with a file at the
   * same path under `data/configuration/<role>/`.
   */
  addPluginInstruction(role: RoleDir, filename: string, content: string): void;
  /**
   * Register a tool available on every turn the role gate admits, on the plugin's inline server
   * (`mcp__<plugin>__<tool>`).
   * @param mapping — Display label for Slack task cards. Either a template string with `{argName}` interpolation,
   *   or an object with `label`, optional `group`, and optional `itemDetail`.
   */
  registerInlineTool<T extends AnyZodRawShape>(
    minRole: UserRole,
    tool: PluginToolDefinition<T>,
    mapping: ToolMapping,
    options?: RegisterToolOptions,
  ): void;
  /** Fully-qualified MCP name of one of the plugin's inline tools — `mcp__<plugin>__<tool>`. */
  inlineToolName(tool: string): string;
  /**
   * Declare an on-demand tool group. Its tools load when Claude calls
   * `attach_integration("<plugin>:<name>")` (or the session resumes with it attached) or when a
   * cron spec names the handle in `toolGroups`. `name` SHALL be non-empty, SHALL NOT contain `:`
   * and SHALL be unique among this plugin's groups of both kinds; `description` (shown in the
   * AVAILABLE INTEGRATIONS catalog) SHALL be non-blank. Violations throw.
   */
  registerToolGroup(name: string, options: { description: string }): ToolGroupHandle;
  /**
   * Declare a cron-only tool group. Its tools load only when a cron spec names the handle in
   * `toolGroups`; it never appears in the catalog and is never attachable. Same name rules as
   * `registerToolGroup`. A cron group none of the plugin's reconciled specs names is a load error.
   */
  registerCronToolGroup(name: string): ToolGroupHandle;
  /**
   * Declare a connection provider (OAuth endpoints, client secret key names, account checks,
   * API hosts). The key belongs to this plugin; a key another plugin registered is refused.
   */
  registerConnectionProvider(spec: ConnectionProviderSpec): RegistrationResult;
  /**
   * Declare a feature of a provider this plugin registered: a label and the scopes it needs.
   * An optional `defaultWhere`, a list of places (`dm`, `group`, `channel`, `scheduled`; `dm` is
   * added when missing), sets the default of the feature's Where permission, and an optional
   * `defaultMinRole` (`member`, `dev`, `admin`, `owner`) the default of its Minimum role
   * permission. Admins set both from the Home Tab. An invalid value refuses the registration.
   */
  registerConnectionFeature(spec: ConnectionFeatureSpec): RegistrationResult;
  /**
   * Task-card labels for every `data/mcp.json` server whose `connection` is `<plugin>:<featureKey>`,
   * keyed under that server's name. Uses the tool-mapping file format with a required `default`;
   * unknown keys and a second mapping for the same feature are refused. A tool-mapping file for the
   * server's name replaces it whole.
   */
  registerConnectionToolMappings(
    featureKey: string,
    mapping: ConnectionToolMapping,
  ): RegistrationResult;
  /** Requests against a provider API made by core with the requester's connection. */
  connections: ClackSdkConnections;
  /**
   * Add a reference kind: URLs in messages matching `pattern` (exactly one capture group, the
   * id) are listed for Claude with `reader`, one of this plugin's registered tools.
   */
  registerRefKind(spec: PluginRefKindSpec): RegisterRefKindResult;
  readFile(path: string): Promise<string | null>;
  /**
   * Raw-bytes counterpart to `readFile`, scoped to this plugin's data directory with the
   * same path-traversal / absolute-path protection. Returns the file's bytes as a `Buffer`,
   * or `null` if it does not exist. Use this to load binary plugin-data assets (e.g. a
   * `.mmdb` geolocation database) through the SDK boundary instead of reaching past it with
   * raw `node:fs`.
   */
  readFileBuffer(path: string): Promise<Buffer | null>;
  writeFile(path: string, content: string): Promise<void>;
  /**
   * Read `path`; if it does not exist, seed it with `defaultContent` and return that. The seed
   * write is best-effort: if it fails (e.g. `EACCES` on a data dir not owned by the bot user),
   * the failure is logged as a warning and `defaultContent` is returned anyway, so the plugin
   * runs read-only on its defaults instead of dying during init. Use this for the
   * "materialize a default so admins can edit it" pattern — never let seeding be fatal.
   */
  readFileOrSeed(path: string, defaultContent: string): Promise<string>;
  /**
   * Watch a file under this plugin's data directory. The callback fires (debounced 500ms)
   * whenever the file changes. The returned watcher is tracked on the plugin's load result
   * and closed automatically when the plugin is reloaded by `restartAll`.
   */
  watchFile(relativePath: string, callback: () => void): FSWatcher;
  /**
   * Declaratively reconcile this plugin's owned cron jobs against `specs`. Diffs against
   * existing jobs matching `(plugin === ownerKey, pluginManaged === true)`: upserts entries
   * matched by `specKey` (preserving `id`/`runs[]`/`enabled`/`lastRunAt`/`lastRunStatus`),
   * creates new specs, and deletes owner-jobs whose `specKey` is not in `specs`.
   * Invalid specs (unparseable cron, malformed channel) are skipped with a logged warning;
   * valid neighbors still apply.
   */
  reconcileCronJobs(ownerKey: string, specs: CronJobSpec[]): Promise<void>;
  /**
   * List the cron jobs owned by this plugin — entries where `plugin === <this plugin's name>`
   * and `pluginManaged === true`. Returns a narrow `{id, specKey}` projection sufficient for
   * surfacing job UUIDs in plugin tools (e.g. trivia's `list_games` exposing `prepJobId` so
   * admins can call `run_scheduled_message_now({id})` without a separate `list_scheduled_messages`
   * lookup). The SDK enforces the boundary — plugins MUST NOT import `src/cronJobs.ts` directly.
   */
  findOwnedCronJobs(): Promise<Array<{ id: string; specKey: string }>>;
  /**
   * Register a handler invoked once per boot, `cron.catchUp.delayMinutes` after the cron
   * scheduler starts (default 3 min) — on EVERY boot, whether or not any fires were missed.
   * Handlers across plugins run sequentially in registration order; a throwing handler is
   * logged and does not block later handlers. Registrations are cleared and re-collected
   * on soft restart.
   */
  onDelayedBoot(handler: () => void | Promise<void>): void;
  /**
   * Register the fire gate for one of this plugin's own jobs. The scheduler calls it on
   * every fire of that job, after the `skipDates` gate and before the slot is marked
   * started: `{ skip: true, reason }` records the run as skipped without opening a Claude
   * session (a one-shot job is deleted, as on a `skipDates` skip); `{ skip: false }` fires
   * normally. A throwing gate is logged and the job fires. The handler receives
   * `{ replayOf?: Date }`: `replayOf` is set when the fire replays a missed slot, to that
   * slot. One gate per specKey: registering again replaces it. Registrations are cleared
   * and re-collected on soft restart.
   */
  onBeforeCronFire(
    specKey: string,
    handler: (context: CronFireContext) => Promise<CronFireDecision> | CronFireDecision,
  ): void;
  /**
   * Register a listener called when a change workflow this plugin requested (requester
   * `plugin:<name>`) opens its code channel (`started`, with `codeChannelId`) and when it ends:
   * `succeeded` (with `prUrl` when a PR exists), `failed` or `refused` (with `error`), or
   * `errored` when the workflow threw. `busy` means the request reached a code channel whose
   * worker was running, busy or recording, and nothing started. Listeners run in registration
   * order; a throwing listener is logged and does not affect the workflow or later
   * listeners. Registrations are cleared and re-collected on soft restart.
   */
  onChangeOutcome(handler: (outcome: PluginChangeOutcome) => void | Promise<void>): void;
  /** The open code channel of a repo and branch, or null when there is none or code channels are disabled. */
  findOpenCodeChannel(repo: string, branch: string): Promise<{ channelId: string } | null>;
  /**
   * Send a DM to the deployment owner (the user with the `owner` role).
   *
   * Resolved server-side: the owner ID is read from roles, the DM channel is opened
   * via `conversations.open`, and the message is posted via `chat.postMessage`. The
   * recipient is decided here (not by Claude) — this is the safe path for plugins
   * that need to notify the owner without exposing user-targeted DMing as a tool
   * surface to Claude.
   *
   * Pass `{ suppressUnfurls: true }` to disable Slack's link/media unfurling on
   * the resulting message (sets both `unfurl_links: false` and `unfurl_media: false`).
   */
  dmOwner(
    text: string,
    options?: { suppressUnfurls?: boolean },
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * DM an arbitrary user by opening (or reusing) their DM channel. Plugin-trusted plumbing —
   * distinct from the query-tool guard that blocks user-directed third-party DMs. Fail-soft.
   */
  dmUser(
    userId: string,
    text: string,
    options?: { suppressUnfurls?: boolean },
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * Post a single Slack message — top-level in `channel`, or a threaded reply when
   * `threadTs` is given. The narrow, fail-soft alternative to reaching for the raw
   * client via {@link getSlackClient}: returns a `Result` (never throws) and applies
   * unfurl options. Use this for plain text/block posts; `getSlackClient` remains for
   * richer needs (`chat.update`, `views.open`, `files.uploadV2`).
   */
  sendMessage(opts: SendMessageOptions): Promise<SendMessageResult>;
  /**
   * Make the thread a message was posted into "engaged": seed a discoverable session for
   * `(channel, threadTs)` so human replies there are picked up by the thread auto-respond path,
   * with `creationContext` surfaced to both the auto-respond judge and the reply turn.
   * `attentionLevel: "off"` (or omitted) is a no-op. This is the ONLY engagement path for
   * plugins — never import core session modules.
   *
   * `origin` says whether the thread is one the plugin opened (its own posted message is the
   * root) or a pre-existing conversation it joined; a joined thread is clamped to `"low"`.
   */
  engageThread(
    channel: string,
    threadTs: string,
    opts: {
      attentionLevel?: AttentionLevel;
      origin: ThreadEngagementOrigin;
      creationContext?: string;
    },
  ): Promise<void>;
  /**
   * Replace the hidden `creationContext` of a thread engaged with {@link engageThread}, so later
   * replies there follow the new background (e.g. once the plugin's posted message changes
   * state). Resolves `false` when no session tracks the thread; nothing is created.
   */
  setThreadContext(channel: string, threadTs: string, creationContext: string): Promise<boolean>;
  /**
   * Lazily resolves the Slack WebClient at call time. Returns `null` when Slack
   * hasn't connected yet (e.g. plugin tools created at plugin-load time, before
   * the bot's socket session is up). Plugin authors needing direct Slack API access
   * (e.g. `conversations.history` to read message reactions) should call this from
   * inside their tool handler — never close over the result at module top-level.
   */
  getSlackClient(): App["client"] | null;
  /**
   * Centralized user registry. `get`/`list` return core identity sourced from the shared
   * registry (the plugin never fetches or caches display names itself); `data(schema)` reads
   * and merges the plugin's own per-user namespace. See {@link ClackSdkUsers}.
   */
  users: ClackSdkUsers;
  /** The open code channels, user access to them, and this plugin's own per-channel data. See {@link ClackSdkCodeChannels}. */
  codeChannels: ClackSdkCodeChannels;
  /**
   * A pull request's current state (open/closed/merged, head commit, last update, checks), so a
   * plugin can tell whether anything changed since it last looked. See {@link ClackSdkPullRequests}.
   */
  pullRequests: ClackSdkPullRequests;
  /**
   * Core memory faculty — Clack's notebook for any worth-remembering information. `get`/`list`/
   * `recall` read whole entries; `data(schema)` reaches the plugin's own namespace slice;
   * `onBeforeExpire` registers a pre-expire veto hook. See {@link ClackSdkMemory}.
   */
  memory: ClackSdkMemory;
  /** Transient output files (charts, exports, media) in the managed downloads folder. See {@link ClackSdkFiles}. */
  files: ClackSdkFiles;
  /** This plugin's own secrets. See {@link ClackSdkSecrets}. */
  secrets: ClackSdkSecrets;
  /**
   * Per-user preferences surfaced in the Home Tab settings modal. Read this plugin's slice.
   */
  preferences: ClackSdkPreferences;
  /**
   * Declare per-user preference fields rendered into the Home Tab settings modal.
   */
  registerPreferences<T>(input: RegisterPreferencesInput<T>): void;
  /**
   * Register a Slack action handler scoped to this plugin. The `key` is the
   * suffix the plugin owns; the SDK prefixes it as `plugin:<pluginName>:<key>`
   * before recording the handler. Pass a string for an exact-match suffix or a
   * RegExp for a pattern (whose `^` is stripped before splicing the prefix).
   *
   * @example
   * sdk.registerAction("answer", async ({ ack, body, client }) => {
   *   await ack();
   *   // open a modal etc.
   * });
   * // → Slack action_id `plugin:trivia:answer` is now routed to this handler
   */
  registerAction(key: string | RegExp, handler: PluginActionHandler): void;
  /**
   * Register a Slack view-submission handler scoped to this plugin. The `key`
   * is the suffix; the SDK prefixes it as `plugin:<pluginName>:<key>` to form
   * the modal's `callback_id`.
   *
   * @example
   * sdk.registerView("freeform-modal", async ({ ack, view, body }) => {
   *   await ack();
   *   // process modal submission
   * });
   */
  registerView(key: string | RegExp, handler: PluginViewHandler): void;
  /**
   * Returns the full prefixed Slack action_id for a plugin-owned key, e.g.
   * `plugin:trivia:answer`. Use this when building Block Kit payloads so the
   * `action_id` matches the matcher the wildcard dispatcher routes on.
   */
  actionId(key: string): string;
  /**
   * Returns the full prefixed Slack modal `callback_id` for a plugin-owned key,
   * e.g. `plugin:trivia:freeform-modal`. Use this when calling `views.open`.
   */
  viewCallbackId(key: string): string;
  /** Single-turn Claude call routed through the Agent SDK's `query`. */
  askClaude(opts: AskClaudeOptions): Promise<AskClaudeResult>;
  /**
   * Start a full Claude Q&A turn in a channel/thread via the bot's normal message
   * pipeline (`processMessage`) — unlike {@link askClaude}, this creates a real
   * session, runs with the full query toolset, uses the common chat streamer
   * (thinking-card UX), and leaves the thread auto-following. Fire-and-forget:
   * resolves once the turn is dispatched. A no-op (logged) when the capability
   * was not wired into the SDK.
   */
  startThreadConversation(opts: StartThreadConversationOptions): Promise<void>;
  /**
   * Request a soft application restart. Fire-and-forget — the call returns
   * immediately and the restart runs asynchronously, guarded by a shared
   * in-flight flag so simultaneous requests collapse into one. Use this when
   * a plugin observes a state change (e.g. its own config file mutating) that
   * cannot be applied without re-running plugin init / re-reconciling cron
   * jobs / re-registering tools. `reason` is logged for traceability.
   */
  requestSoftRestart(reason: string): void;
  /**
   * Register this plugin's translation table. `en` is required and authoritative.
   * Calling twice replaces the prior registration (last-write-wins; useful for
   * hot-reload). The dictionary is scoped implicitly to this plugin — plugin A
   * cannot read plugin B's strings.
   */
  registerDictionary(dictionaries: PluginDictionary): void;
  /**
   * Look up `key` in this plugin's registered dictionary using the workspace's
   * configured language (`config.json` `language`, defaulting to `"en"`). When
   * `vars` is supplied, every `{name}` placeholder in the resolved template is
   * replaced with `String(vars.name)`.
   *
   * Throws when `registerDictionary` has not been called or when `key` is missing
   * from the EN table. Missing in a non-EN table falls back to EN with a one-time
   * warn through `sdk.logger`.
   */
  t(key: string, vars?: PluginVars): string;
  /**
   * The façade's pure helpers, also on the injected SDK so a plugin outside
   * the repo needs no runtime import of Clack.
   */
  textResult: typeof textResult;
  errorResult: typeof errorResult;
  MAX_TOOL_OUTPUT_CHARS: typeof MAX_TOOL_OUTPUT_CHARS;
  zodErrorToResult: typeof zodErrorToResult;
  imageAndTextResult: typeof imageAndTextResult;
  sourceErrorResult: typeof sourceErrorResult;
  validateQuery: typeof validateQuery;
  MAX_QUERY_LENGTH: typeof MAX_QUERY_LENGTH;
  BlockSchema: typeof BlockSchema;
  ALLOWED_BLOCK_TYPES: typeof ALLOWED_BLOCK_TYPES;
  validateBlocks: typeof validateBlocks;
  deliveredBlockCount: typeof deliveredBlockCount;
  TOTAL_BLOCKS_LIMIT: typeof TOTAL_BLOCKS_LIMIT;
  CONTAINER_MAX_CHILDREN: typeof CONTAINER_MAX_CHILDREN;
  postStructuredMessage: typeof postStructuredMessage;
  notificationText: typeof notificationText;
  toRichTextWithEmoji: typeof toRichTextWithEmoji;
}

export type ClackPlugin = (sdk: ClackSdk) => Promise<void>;

export interface RegisteredInstruction {
  role: RoleDir;
  filename: string;
  content: string;
}

/**
 * A registered tool with its minimum role requirement.
 * The `name` field is extracted for duplicate detection.
 * `pushTo` appends the tool to a heterogeneous array (handles the generic cast internally).
 */
export interface RegisteredTool {
  name: string;
  minRole: UserRole;
  /**
   * Which SDK server hosts this tool. `undefined` = the plugin's inline server
   * (`mcp__<plugin>__*`, `sdk.registerInlineTool`). Otherwise the key of a tool group registered
   * via `sdk.registerToolGroup(serverKey, ...)` or `sdk.registerCronToolGroup(serverKey)` — tool
   * ends up at `mcp__<plugin>_<serverKey>__*`.
   */
  serverKey?: string;
  /** The connection the tool needs; `feature` is the full feature id `<plugin>:<key>`. */
  requiresConnection?: {
    provider: string;
    feature: string;
    shareInThread?: ConnectionShareInThread;
  };
  /** The redaction the tool definition declares. */
  redact?: ToolRedaction;
  pushTo: (target: SdkMcpToolDefinition<AnyZodRawShape>[]) => void;
}

/**
 * Captured Slack interactivity registrations. Persisted on the load result so the
 * lifecycle layer can clear them from the central registry on plugin reload before
 * the new init re-registers fresh entries.
 */
export interface RegisteredActionEntry {
  key: string | RegExp;
  handler: PluginActionHandler;
}

export interface RegisteredViewEntry {
  key: string | RegExp;
  handler: PluginViewHandler;
}

export interface PluginLoadResult {
  name: string;
  instructions: RegisteredInstruction[];
  tools: RegisteredTool[];
  /**
   * Tool groups declared via `sdk.registerToolGroup(...)` (on-demand) and
   * `sdk.registerCronToolGroup(...)` (cron-only). Each becomes (via `buildClackTools`) a separate
   * SDK server; on-demand groups are also entries in the effective MCP registry that
   * `attach_integration` can load. The plugin's inline server (`mcp__<plugin>__*`) is implicit
   * and NOT listed here — it's assembled from tools with `serverKey === undefined`.
   */
  mcpServers: PluginMcpServerSpec[];
  /** Tool name → mapping entry for Slack task cards. */
  toolMappings: Map<string, ToolMapping>;
  /** Connection feature key → tool mapping for the servers bound to it. */
  connectionToolMappings: Map<string, ToolMappingConfig>;
  /** Dedicated MCP server hosting this plugin's inline tools, namespaced under the plugin's name. */
  mcpServer: McpSdkServerConfigWithInstance;
  /**
   * Load-time errors recorded by `sdk.error(reason)` calls during plugin init, in call
   * order. When init throws an unhandled exception, the loader synthesizes a result with
   * `errors: [<thrown message>]` and otherwise-empty registrations. An empty array means
   * the plugin loaded cleanly.
   */
  errors: string[];
  /**
   * Filesystem watchers registered via `sdk.watchFile`. Closed by the plugin reload
   * pipeline (in `lifecycle.ts`) before the plugin's init is re-run, to prevent
   * cross-generation double-fires. Optional — absent in fixture-style load results that
   * do not exercise the watch API.
   */
  watchers?: FSWatcher[];
  /**
   * Slack action handlers registered via `sdk.registerAction`. The lifecycle layer
   * passes each entry into the plugin action registry on load, and clears every
   * entry owned by this plugin on reload before re-running its init.
   */
  actionHandlers: RegisteredActionEntry[];
  /** Slack view-submission handlers registered via `sdk.registerView`. */
  viewHandlers: RegisteredViewEntry[];
  /** Personal-preferences fields declared via sdk.registerPreferences. Absent when none registered. */
  preferences?: RegisteredPreferences;
}

// ============================================================================
// SDK dependency contract
// ============================================================================

export interface ClackSdkDeps {
  /** Lazy getter — plugins load before the Slack client is connected, so this is called at tool-invocation time. */
  getSlackClient: () => App["client"] | null;
  loadRoles: typeof loadRoles;
  openDmChannel: typeof openDmChannel;
  /** Backs `sdk.engageThread`. Optional so tests that don't exercise engagement can omit it. */
  registerThreadSession?: typeof registerThreadSession;
  /** Backs `sdk.setThreadContext`. Optional so tests that don't exercise it can omit it. */
  setThreadCreationContext?: typeof setThreadCreationContext;
  /** Cron job persistence — optional in tests that don't exercise reconcile. */
  findByPluginOwner?: typeof findByPluginOwner;
  createJob?: typeof createJob;
  updateJob?: typeof updateJob;
  deleteJob?: typeof deleteJob;
  /** Backs `sdk.onDelayedBoot` — optional in tests that don't exercise catch-up. */
  registerDelayedBootHandler?: typeof registerDelayedBootHandler;
  /** Backs `sdk.onBeforeCronFire` — optional; defaults to the real `registerCronFireGate`. */
  registerCronFireGate?: typeof registerCronFireGate;
  /** Backs `sdk.onChangeOutcome` — optional; defaults to the real `registerChangeOutcomeListener`. */
  registerChangeOutcomeListener?: typeof registerChangeOutcomeListener;
  /**
   * Backs `sdk.findOpenCodeChannel` — optional; defaults to the code channels registry, returning
   * null while code channels are disabled.
   */
  findOpenCodeChannel?: (repo: string, branch: string) => Promise<{ channelId: string } | null>;
  /** Backs `sdk.codeChannels` — optional; each member defaults to the real code-channel modules. */
  codeChannels?: Partial<CodeChannelsSurfaceDeps>;
  /** Backs `sdk.pullRequests` — optional; each member defaults to the real modules. */
  pullRequests?: Partial<PullRequestsSurfaceDeps>;
  clackQuery: typeof defaultClackQuery;
  /** Backs `sdk.files.create`. */
  createFile: typeof createFile;
  /** Backs `sdk.files.reservePath`. */
  reservePath: typeof reservePath;
  /** Backs `sdk.files.open`. Optional; defaults to the real `openFile`. */
  openFile?: typeof openFile;
  /** Backs `sdk.secrets.get`. Optional; defaults to the real `readPluginSecret`. */
  readPluginSecret?: typeof readPluginSecret;
  /**
   * Backs `sdk.startThreadConversation`. Bound at the `loadAndInstallPlugins` call
   * sites to a closure over core's `processMessage` (which isn't reachable at SDK
   * module-eval time without an import cycle). Absent → `startThreadConversation`
   * is a logged no-op, mirroring `requestSoftRestart`. `userId` is the user the turn
   * runs as (their role, requester access and connections); `pluginName` is the
   * calling plugin.
   */
  startThreadConversation?: (params: {
    client: App["client"];
    channel: string;
    threadTs: string;
    userId: string;
    pluginName: string;
    prompt: string;
    additionalSystemPrompt?: string;
    attentionLevel?: SettableAttentionLevel;
  }) => Promise<void>;
  /**
   * Soft-restart trigger surfaced as `sdk.requestSoftRestart`. Defaults to a
   * logged no-op so the SDK can be constructed before the lifecycle layer has
   * wired the real implementation (and for tests that don't exercise restart).
   * Production callers MUST pass the real `requestSoftRestart` from `lifecycle.ts`.
   */
  requestSoftRestart?: (reason: string) => void;
  /**
   * Capability flags exposed to the plugin via `sdk.capabilities`. Optional in tests
   * that don't exercise capability gating; defaults to `{ crons: true }` (the same
   * default behavior as the boot-time scheduler gate).
   */
  capabilities?: ClackSdkCapabilities;
}
// ============================================================================
// Façade surface — everything plugin code may import (src/plugins/CLAUDE.md).
// Pure values and erased types only, so this module stays import-time light.
// ============================================================================

export { textResult, errorResult, MAX_TOOL_OUTPUT_CHARS } from "./toolResults.js";
export { zodErrorToResult } from "./zodResult.js";
export type { Result } from "./zodResult.js";
export {
  imageAndTextResult,
  sourceErrorResult,
  validateQuery,
  MAX_QUERY_LENGTH,
} from "./imageSearchResult.js";
export type { ImageSourceError } from "./imageSearchResult.js";
export { BlockSchema, ALLOWED_BLOCK_TYPES } from "../slack/blockSchema.js";
export type { Block } from "../slack/blockSchema.js";
export {
  CONTAINER_MAX_CHILDREN,
  deliveredBlockCount,
  TOTAL_BLOCKS_LIMIT,
  validateBlocks,
} from "../slack/blockValidate.js";
export type { BlockValidationError } from "../slack/blockValidate.js";
export { postStructuredMessage, notificationText } from "../slack/messagePoster.js";
export { toRichTextWithEmoji } from "../slack/richText.js";
export type {
  MessagePostingClient,
  PostStructuredMessageOpts,
  PostStructuredMessageResult,
} from "../slack/messagePoster.js";
export type { SlackBlocks } from "../slack/blocks.js";
export type { CronJob, SkipDate, CreateCronJobParams, UpdateCronJobParams } from "../cronJobs.js";
export type { CronFireContext, CronFireDecision } from "../cronFireGates.js";
export type { PluginChangeOutcome } from "../changeOutcomeListeners.js";
