import type { App } from "@slack/bolt";
import type { Block, KnownBlock, TaskUpdateChunk } from "@slack/types";
import type { ChatStreamer } from "@slack/web-api";
import { logger as defaultLogger } from "../logger.js";
import {
  getToolLabel,
  getToolGroup,
  getToolDetails,
  hasConditionalHiddenRule,
  type ToolGroupInfo,
} from "./toolLabels.js";
import type { StreamEvent } from "./types.js";
import { unfurlOptions } from "../slack/unfurlOptions.js";
import { t } from "../i18n/t.js";
import type { TaskCardThresholds, TaskCardTransport } from "../config.js";
import { CardUpdater } from "./cardUpdater.js";
import { TASK_CARD_MIN_TOOL_CALLS, TASK_CARD_OPEN_AFTER_SECONDS } from "../configSchemas.js";

type ToolStartEvent = Extract<StreamEvent, { type: "tool_start" }>;
type ToolEndEvent = Extract<StreamEvent, { type: "tool_end" }>;

type OpenGroup = {
  slackId: string;
  key: string;
  title: string;
  count: number;
  pending: number;
  /** Cap on detail lines for this group; resolved when the group is opened. */
  maxDetails: number;
  /**
   * Detail line for the FIRST item, deferred while count === 1. Single-item groups
   * already convey the same info in their title, so we only flush this when count
   * grows to 2+ (where the first item's contribution is no longer redundant with the
   * group header).
   */
  pendingFirstDetail?: string;
};

export interface SlackStreamerLogger {
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface SlackStreamerOptions {
  client: App["client"];
  channel: string;
  threadTs: string;
  /** User ID of the recipient (required for channel streams). */
  userId?: string;
  /** Team ID (required for channel streams). Avoids an extra auth.test call if provided. */
  teamId?: string;
  /** Custom title for the thinking task once tools start (defaults to "Analyzing…"). */
  thinkingTitle?: string;
  /** When the card opens: on the `minToolCalls`-th qualifying tool call or `openAfterSeconds` after `start()`, whichever comes first. */
  taskCard?: TaskCardThresholds;
  /** Commit the task card as soon as the stream starts instead of waiting for the `taskCard` thresholds. */
  openOnStart?: boolean;
  /**
   * How the task card reaches Slack (default `"stream"`). `"stream"` streams it for the whole
   * run. `"streamThenUpdate"` streams it, then after `HANDOVER_AFTER_MS` (or when the stream
   * dies) seals the stream and keeps the same message current with `chat.update`.
   */
  taskCardTransport?: TaskCardTransport;
  /** Logger instance for dependency injection in tests. */
  logger?: SlackStreamerLogger;
}

/**
 * Manages a Slack chat stream with plan blocks for showing Claude's tool call progress.
 *
 * Nothing is posted until the stream commits: on the `taskCard.minToolCalls`-th qualifying tool
 * call (visible label, args that can no longer hide it) or `taskCard.openAfterSeconds` after
 * `start()`, whichever comes first. The commit replays every buffered tool event as one opening
 * append.
 *
 * Two transports: `"stream"` appends task chunks to the chat stream for the whole run, rolling
 * over to a new message when Slack expires the stream. `"streamThenUpdate"` also mirrors the
 * card into a `TaskCardProjection`; after `HANDOVER_AFTER_MS`, or when the stream dies, it seals
 * the stream and re-renders the projection onto the same message with `chat.update`.
 *
 * Usage:
 *   const streamer = new SlackStreamer(opts);
 *   await streamer.start();
 *   // Wire to askClaude/runClaude onEvent callback:
 *   streamer.handleEvent(event);
 *   // When done:
 *   await streamer.stop({ blocks });
 */
export class SlackStreamer {
  private client: App["client"];
  private channel: string;
  private threadTs: string;
  private userId: string | undefined;
  private teamId: string | undefined;
  private thinkingTitle: string;
  private logger: SlackStreamerLogger;

  private chatStreamer: ChatStreamer | null = null;
  private thinkingFinalized = false;
  private failed = false;
  private stopped = false;
  private committed = false;
  private readonly minToolCalls: number;
  private readonly openAfterMs: number;
  private readonly openOnStart: boolean;
  private commitTimer: ReturnType<typeof setTimeout> | null = null;
  /** Tool events received while uncommitted, replayed in order by `commit()`. */
  private pendingEvents: Array<{ event: ToolStartEvent | ToolEndEvent; at: number }> = [];
  /** SDK task ids of the qualifying tool calls seen while uncommitted. */
  private qualifyingTaskIds = new Set<string>();
  /** Set during `commit()`'s replay: appends collect their chunks here instead of sending. */
  private collecting: TaskUpdateChunk[] | null = null;
  /** Set by `commit()`: the next append is the one that creates the stream's opening message. */
  private openingPending = false;
  /** That opening append while in flight. Until it resolves the stream has no `ts`, and
   *  `ChatStreamer` answers any concurrent append or stop with a second `chat.startStream` — a
   *  second message — so every later append waits on it. */
  private opening: Promise<void> | null = null;
  private messageTs: string | undefined;
  /** Timestamps of every prior block opened by this streamer (oldest first). The
   *  current block's ts lives in `messageTs` until rollover, at which point it is
   *  pushed here and `messageTs` resets for the new block to capture. */
  private priorMessageTss: string[] = [];
  private reactiveRolloverCount = 0;
  /** Monotonic id of the current chat stream, bumped after each successful open. An append
   *  snapshots it before its API call; on a recoverable failure it only rolls over if the
   *  snapshot still matches, so a single expired stream yields exactly one rollover even when
   *  many fire-and-forget appends reject together. */
  private generation = 0;
  /** The single in-flight rollover, if one is running. Concurrent failing appends await this
   *  same promise rather than each starting a rollover, then replay onto the new stream. Covers
   *  the in-rollover window; the `generation` guard covers the post-rollover window. */
  private rolloverInFlight: Promise<boolean> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private lastEventAt = 0;
  private lastKeepaliveTickAt = 0;

  /** The card's `chat.update` side, kept only for the `"streamThenUpdate"` transport. */
  private updater: CardUpdater | null;
  private delivery: "stream" | "update" = "stream";
  private handoverTimer: ReturnType<typeof setTimeout> | null = null;
  private handoverInFlight: Promise<void> | null = null;

  private static readonly KEEPALIVE_INTERVAL_MS = 15_000;
  private static readonly HANDOVER_AFTER_MS = 270_000;
  private static readonly VISIBLE_PROGRESS_THRESHOLD_MS = 30_000;

  private static readonly THINKING_TASK_ID = "__thinking__";

  /** Currently open group: consecutive same-key tools share one Slack task. */
  private openGroup: OpenGroup | null = null;
  /** Maps each SDK taskId to the Slack task ID it belongs to. */
  private taskSlack = new Map<string, string>();
  /** Tracks individual task labels for non-grouped tools. */
  private taskLabels = new Map<string, string>();
  /**
   * Tracks every in-progress Slack task for per-task keepalive decoration.
   * Keyed by Slack task ID. `baseTitle` is snapshotted lazily on the first
   * decoration tick so re-emits with real args land before the snapshot.
   */
  private activeTasks = new Map<
    string,
    { startedAt: number; baseTitle: string | undefined; isGroup: boolean; tickCount: number }
  >();

  constructor(opts: SlackStreamerOptions) {
    this.client = opts.client;
    this.channel = opts.channel;
    this.threadTs = opts.threadTs;
    this.userId = opts.userId;
    this.teamId = opts.teamId;
    this.thinkingTitle = opts.thinkingTitle ?? t("streamer.analyzing");
    this.minToolCalls = opts.taskCard?.minToolCalls ?? TASK_CARD_MIN_TOOL_CALLS.default;
    this.openAfterMs =
      (opts.taskCard?.openAfterSeconds ?? TASK_CARD_OPEN_AFTER_SECONDS.default) * 1000;
    this.openOnStart = opts.openOnStart ?? false;
    this.logger = opts.logger ?? defaultLogger;
    this.updater =
      opts.taskCardTransport === "streamThenUpdate"
        ? new CardUpdater({
            client: this.client,
            channel: this.channel,
            logger: this.logger,
            diagnostics: () => this.streamDiagnostics(),
          })
        : null;
  }

  /**
   * Start the chat stream. Call this before handling any events.
   * Opens the stream handle but posts nothing (no thinking task, no keepalive) until the stream
   * commits — see `commit()` — and arms the `openAfterSeconds` commit timer, unless `openOnStart`
   * commits immediately.
   * Returns false if the stream failed to start (caller should use fallback).
   */
  async start(): Promise<boolean> {
    try {
      this.chatStreamer = await this.openChatStream();
      this.generation++;
      if (this.openOnStart) this.commit();
      else this.armCommitTimer();
      return true;
    } catch (error) {
      this.logger.error("Failed to start chat stream:", error);
      this.failed = true;
      return false;
    }
  }

  /** Build the chat stream handle. Used by both `start()` and `rollover()` so they stay in sync. */
  private async openChatStream(): Promise<ChatStreamer> {
    const teamId = this.teamId ?? (await this.client.auth.test()).team_id;
    return this.client.chatStream({
      channel: this.channel,
      thread_ts: this.threadTs,
      task_display_mode: "plan",
      ...(teamId && { recipient_team_id: teamId }),
      ...(this.userId && { recipient_user_id: this.userId }),
    });
  }

  /**
   * Rotate to a fresh chat stream. Triggered reactively on a recoverable append failure
   * (Slack TTL expiry, assistant API GC). Single-flight: concurrent callers share the one
   * in-flight rollover and all observe its result, so a burst of failing appends from one
   * dead stream produces exactly one new block. Resolves false if the new stream fails to open.
   */
  private rollover(): Promise<boolean> {
    return (this.rolloverInFlight ??= this.runRollover());
  }

  private async runRollover(): Promise<boolean> {
    try {
      // Snapshot + mark-complete must run BEFORE this.chatStreamer is reassigned below.
      const snapshot = this.snapshotInFlightTasks();
      await this.markPriorBlockInFlightComplete(snapshot);

      if (this.messageTs) this.priorMessageTss.push(this.messageTs);
      this.messageTs = undefined;
      this.openGroup = null;
      this.taskSlack.clear();
      this.taskLabels.clear();
      this.activeTasks.clear();
      this.thinkingFinalized = false;
      this.failed = false;
      this.reactiveRolloverCount++;

      this.chatStreamer = await this.openChatStream();
      this.generation++;

      const continuationTitle = t("streamer.continuing");

      // Direct chatStreamer.append rather than `this.append()` so that a failure here throws
      // synchronously and is caught by this method (rather than recursively re-entering
      // append's catch and triggering another rollover attempt).
      const continuation: TaskUpdateChunk[] = [
        {
          type: "task_update",
          id: SlackStreamer.THINKING_TASK_ID,
          title: continuationTitle,
          status: "in_progress",
        },
      ];
      this.updater?.apply(continuation);
      const result = await this.chatStreamer.append({ chunks: continuation });
      if (result?.ts) this.messageTs = result.ts;

      const now = Date.now();
      this.lastEventAt = now;
      this.lastKeepaliveTickAt = now;

      await this.reEmitInFlightTasksOnNewBlock(snapshot, now);
      return true;
    } catch (error) {
      this.logger.warn("Rollover failed:", error, this.streamDiagnostics());
      return false;
    } finally {
      this.rolloverInFlight = null;
    }
  }

  private snapshotInFlightTasks(): Array<{
    sdkTaskId: string;
    slackId: string;
    label: string;
  }> {
    const out: Array<{ sdkTaskId: string; slackId: string; label: string }> = [];
    for (const [sdkTaskId, slackId] of this.taskSlack) {
      const label =
        this.taskLabels.get(sdkTaskId) ?? this.taskLabels.get(slackId) ?? this.openGroup?.title;
      if (!label) continue;
      out.push({ sdkTaskId, slackId, label });
    }
    return out;
  }

  /** Best-effort: the block is about to be abandoned, so an append failure here is
   *  swallowed rather than failing the rollover. */
  private async markPriorBlockInFlightComplete(
    snapshot: Array<{ slackId: string; label: string }>,
  ): Promise<void> {
    if (!this.chatStreamer || snapshot.length === 0) return;
    const chunks: TaskUpdateChunk[] = snapshot.map((s) => ({
      type: "task_update",
      id: s.slackId,
      title: s.label,
      status: "complete",
    }));
    try {
      await this.chatStreamer.append({ chunks });
    } catch {
      // Prior stream may already be dead; that's the whole reason we're rolling over.
    }
  }

  /** Re-emits each in-flight task on the new block as a fresh standalone card (group folding
   *  does NOT cross the rollover boundary) and fires an immediate elapsed-time decoration
   *  so the new block isn't blank until the next keepalive tick. */
  private async reEmitInFlightTasksOnNewBlock(
    snapshot: Array<{ sdkTaskId: string; slackId: string; label: string }>,
    startedAt: number,
  ): Promise<void> {
    if (!this.chatStreamer || snapshot.length === 0) return;
    const chunks: TaskUpdateChunk[] = [];
    for (const s of snapshot) {
      // Reuse SDK taskId so the eventual tool_end still maps; reuse slackId so the
      // re-emitted card has the same identity as the prior block's complete'd card.
      this.taskSlack.set(s.sdkTaskId, s.slackId);
      this.taskLabels.set(s.sdkTaskId, s.label);
      this.activeTasks.set(s.slackId, {
        startedAt,
        baseTitle: s.label,
        isGroup: false,
        tickCount: 0,
      });
      chunks.push({
        type: "task_update",
        id: s.slackId,
        title: s.label,
        status: "in_progress",
      });
      chunks.push({
        type: "task_update",
        id: s.slackId,
        title: `${s.label} ⏱ ${fmtElapsed(0)}`,
        status: "in_progress",
        details: "\n .",
      });
    }
    this.updater?.apply(chunks);
    try {
      await this.chatStreamer.append({ chunks });
    } catch {
      // Rollover itself succeeded (continuation cue landed); the regular append path will
      // retry on the next handleEvent or keepalive tick.
    }
  }

  /**
   * Handle a StreamEvent from askClaude/runClaude.
   * This is the callback to wire into `onEvent`.
   */
  handleEvent = (event: StreamEvent): void => {
    if (this.failed || this.stopped || !this.chatStreamer) return;

    this.lastEventAt = Date.now();

    if (!this.committed) {
      if (event.type === "text") return;
      this.pendingEvents.push({ event, at: this.lastEventAt });
      if (event.type === "tool_start" && this.qualifies(event)) {
        this.qualifyingTaskIds.add(event.taskId);
        if (this.qualifyingTaskIds.size >= this.minToolCalls) this.commit();
      }
      return;
    }

    switch (event.type) {
      case "tool_start":
        this.onToolStart(event);
        break;
      case "tool_end":
        this.onToolEnd(event);
        break;
      case "text":
        break;
    }
  };

  private onToolStart(event: ToolStartEvent): void {
    const label = getToolLabel(event.toolName, event.toolArgs);
    const hasArgs = Object.keys(event.toolArgs).length > 0;

    // A follow-up tool_start for a task already on the card — acted on only once real args arrive.
    const existingSlackId = this.taskSlack.get(event.taskId);
    if (existingSlackId) {
      if (!hasArgs) return;
      if (label === null) this.dropHiddenTask(event.taskId, existingSlackId);
      else this.relabelTask(event, existingSlackId, label);
      return;
    }
    if (label === null) return;
    this.openTask(event, label, hasArgs);
  }

  /** A tool call counts toward the commit when its label is visible and its args can no longer hide it. */
  private qualifies(event: ToolStartEvent): boolean {
    if (getToolLabel(event.toolName, event.toolArgs) === null) return false;
    return Object.keys(event.toolArgs).length > 0 || !hasConditionalHiddenRule(event.toolName);
  }

  /** A re-emit whose real args hide the tool (a conditionalHidden rule) — take it back off the card. */
  private dropHiddenTask(taskId: string, existingSlackId: string): void {
    this.taskSlack.delete(taskId);
    this.taskLabels.delete(taskId);
    // Standalone dropped via conditionalHidden — clean up active-task tracking
    if (this.openGroup?.slackId !== existingSlackId) {
      this.activeTasks.delete(existingSlackId);
    }
    if (this.openGroup?.slackId === existingSlackId) {
      this.openGroup.pending--;
      this.openGroup.count--;
      if (this.openGroup.count === 0) {
        this.openGroup = null;
        this.activeTasks.delete(existingSlackId);
      } else {
        const title = this.groupTitle(this.taskLabels.get(existingSlackId) ?? this.openGroup.title);
        this.append([
          {
            type: "task_update",
            id: existingSlackId,
            title,
            status: this.openGroup.pending === 0 ? "complete" : "in_progress",
          },
        ]);
      }
    }
  }

  /** A re-emit with real args for a visible task — update its label and details. */
  private relabelTask(event: ToolStartEvent, existingSlackId: string, label: string): void {
    if (existingSlackId === event.taskId) this.relabelStandaloneTask(event, existingSlackId, label);
    else this.relabelGroupedTask(event, existingSlackId, label);
  }

  /** Standalone task, or the first item of a group (count = 1): update its label and details. */
  private relabelStandaloneTask(
    event: ToolStartEvent,
    existingSlackId: string,
    label: string,
  ): void {
    // For the group case we ALSO defer the now-resolvable itemDetail into
    // pendingFirstDetail so it can flush if a second item folds in later.
    this.taskLabels.set(event.taskId, label);
    const chunk: TaskUpdateChunk = {
      type: "task_update",
      id: existingSlackId,
      title: label,
      status: "in_progress",
    };
    const details = getToolDetails(event.toolName, event.toolArgs);
    if (details) chunk.details = details;
    if (
      this.openGroup &&
      this.openGroup.slackId === existingSlackId &&
      this.openGroup.count === 1 &&
      this.openGroup.pendingFirstDetail === undefined
    ) {
      const group = getToolGroup(event.toolName, event.toolArgs);
      if (group?.itemDetail) {
        const formatted = this.formatGroupDetail(group.itemDetail, false);
        if (formatted !== null) this.openGroup.pendingFirstDetail = formatted;
      }
    }
    this.append([chunk]);
  }

  /** A task already folded into the open group: refresh the group row with this item's real args. */
  private relabelGroupedTask(event: ToolStartEvent, existingSlackId: string, label: string): void {
    const group = getToolGroup(event.toolName, event.toolArgs);
    if (group && this.openGroup && existingSlackId === this.openGroup.slackId) {
      const chunk: TaskUpdateChunk = {
        type: "task_update",
        id: existingSlackId,
        title: this.groupTitle(label),
        status: "in_progress",
      };
      // Once the group's cap is reached, emit one final "…" overflow marker, then
      // stay silent. The header count keeps climbing via groupTitle().
      if (group.itemDetail) {
        const formatted = this.formatGroupDetail(group.itemDetail, this.openGroup.count > 1);
        if (formatted !== null) chunk.details = formatted;
      }
      const details = getToolDetails(event.toolName, event.toolArgs);
      if (details) chunk.details = (chunk.details ? chunk.details + "\n" : "") + details;
      this.append([chunk]);
    }
  }

  /** A new task: fold it into the open group of the same key, or open a new card row. */
  private openTask(event: ToolStartEvent, label: string, hasArgs: boolean): void {
    const group = getToolGroup(event.toolName, event.toolArgs);
    const groupKey = group?.key ?? event.toolName;
    const chunks: TaskUpdateChunk[] = [];

    if (!this.thinkingFinalized) {
      this.thinkingFinalized = true;
      chunks.push({
        type: "task_update",
        id: SlackStreamer.THINKING_TASK_ID,
        title: this.thinkingTitle,
        status: "in_progress",
      });
    }

    chunks.push(
      group && this.openGroup?.key === groupKey
        ? this.foldIntoOpenGroup(event, group, this.openGroup, hasArgs)
        : this.openNewTask(event, label, group, groupKey, hasArgs),
    );
    this.append(chunks);
  }

  /** Fold a task into the open group of the same key: bump its count and add this item's detail. */
  private foldIntoOpenGroup(
    event: ToolStartEvent,
    group: ToolGroupInfo,
    open: OpenGroup,
    hasArgs: boolean,
  ): TaskUpdateChunk {
    open.count++;
    open.pending++;
    this.taskSlack.set(event.taskId, open.slackId);
    // activeTasks entry for this group already exists; do not reset startedAt

    const chunk: TaskUpdateChunk = {
      type: "task_update",
      id: open.slackId,
      title: this.groupTitle(open.title),
      status: "in_progress",
    };
    // Flush the deferred first-item detail when count grows past 1. From count=3
    // onward, pendingFirstDetail is already cleared and we fall back to normal
    // per-item appending.
    const pending = open.pendingFirstDetail;
    open.pendingFirstDetail = undefined;
    // Only append itemDetail when we have real args (skip generic placeholders).
    // Within the cap → real detail; at cap+1 → "…" overflow marker; beyond → silent.
    let thisDetail: string | null = null;
    if (group.itemDetail && hasArgs) {
      thisDetail = this.formatGroupDetail(group.itemDetail, true);
    }
    // Combine the pending first-item detail (stored without a leading newline)
    // with this item's detail (which starts with "\n" because prefixNewline=true).
    // Result: "pending\nthisDetail" — no leading newline because the task had no
    // prior details.
    if (pending !== undefined && thisDetail !== null) chunk.details = pending + thisDetail;
    else if (pending !== undefined) chunk.details = pending;
    else if (thisDetail !== null) chunk.details = thisDetail;
    return chunk;
  }

  /** Open a new card row — a group's first item or a standalone task — and start tracking it. */
  private openNewTask(
    event: ToolStartEvent,
    label: string,
    group: ToolGroupInfo | null,
    groupKey: string,
    hasArgs: boolean,
  ): TaskUpdateChunk {
    this.openGroup = group
      ? {
          slackId: event.taskId,
          key: groupKey,
          title: group.title,
          count: 1,
          pending: 1,
          maxDetails: group.maxDetails,
        }
      : null;
    this.taskSlack.set(event.taskId, event.taskId);
    this.taskLabels.set(event.taskId, label);
    this.activeTasks.set(event.taskId, {
      startedAt: this.lastEventAt,
      baseTitle: undefined,
      isGroup: group !== null,
      tickCount: 0,
    });

    const chunk: TaskUpdateChunk = {
      type: "task_update",
      id: event.taskId,
      title: label,
      status: "in_progress",
    };

    // Attach details: for grouped, defer the first item's detail until count > 1
    // (a single-item group's title already conveys the same info as the detail line).
    // For standalone, emit rich details immediately.
    if (group) {
      if (group.itemDetail && hasArgs && this.openGroup) {
        const formatted = this.formatGroupDetail(group.itemDetail, false);
        if (formatted !== null) this.openGroup.pendingFirstDetail = formatted;
      }
    } else {
      const details = getToolDetails(event.toolName, event.toolArgs);
      if (details) chunk.details = details;
    }
    return chunk;
  }

  private onToolEnd(event: ToolEndEvent): void {
    const slackId = this.taskSlack.get(event.taskId);
    if (!slackId) return;
    this.taskSlack.delete(event.taskId);

    // Grouped task — decrement pending, only complete when all done
    if (this.openGroup?.slackId === slackId) {
      this.openGroup.pending--;
      const done = this.openGroup.pending === 0;
      const title = this.groupTitle(this.taskLabels.get(slackId) ?? this.openGroup.title);
      this.append([
        { type: "task_update", id: slackId, title, status: done ? "complete" : "in_progress" },
      ]);
      if (done) this.activeTasks.delete(slackId);
      return;
    }

    // Standalone task
    const label = this.taskLabels.get(event.taskId) ?? "Task";
    this.taskLabels.delete(event.taskId);
    this.activeTasks.delete(slackId);
    const task: TaskUpdateChunk = {
      type: "task_update",
      id: slackId,
      title: event.error ? `${label} (failed)` : label,
      status: "complete",
    };
    if (event.error && event.errorMessage) task.details = event.errorMessage;
    this.append([task]);
  }

  /**
   * Stop the stream and finalize the message.
   */
  async stop(opts?: { markdownText?: string; blocks?: (KnownBlock | Block)[] }): Promise<void> {
    this.clearCommitTimer();
    this.stopKeepalive();
    this.clearHandoverTimer();

    if (!this.chatStreamer || this.stopped) return;

    this.stopped = true;

    // An uncommitted stream never posted anything, and ChatStreamer.stop() would start the
    // stream, so stopping it must make no Slack call.
    if (!this.committed) return;

    if (this.handoverInFlight) await this.handoverInFlight;

    // Force-complete standalone tasks still in-flight (tool_end hasn't arrived yet)
    const openGroupSlackId = this.openGroup?.slackId;
    for (const [taskId, slackId] of this.taskSlack) {
      if (slackId === openGroupSlackId) continue; // handled by the open-group block below
      const label = this.taskLabels.get(taskId) ?? "Task";
      await this.append([{ type: "task_update", id: slackId, title: label, status: "complete" }]);
    }

    // Force-complete the open group if it still has pending items (e.g. cancellation)
    if (this.openGroup && this.openGroup.pending > 0) {
      const g = this.openGroup;
      const title = g.count > 1 ? `${g.title} (${g.count})` : g.title;
      await this.append([{ type: "task_update", id: g.slackId, title, status: "complete" }]);
    }

    if (!this.failed) {
      await this.append([
        {
          type: "task_update",
          id: SlackStreamer.THINKING_TASK_ID,
          title: this.thinkingFinalized ? this.thinkingTitle : t("streamer.acknowledged"),
          status: "complete",
        },
      ]);
    }

    // If the final append failed (e.g. stream expired due to inactivity),
    // skip the stop call — the stream is already gone.
    if (this.failed) {
      this.chatStreamer = null;
      return;
    }

    if (this.delivery === "update") {
      if (this.updater && !(await this.updater.finalize(opts))) this.failUpdate();
      return;
    }

    try {
      await this.chatStreamer.stop({
        ...(opts?.markdownText && { markdown_text: opts.markdownText }),
        ...(opts?.blocks && { blocks: opts.blocks }),
      });
    } catch (error) {
      if (getSlackErrorCode(error) === "message_not_in_streaming_state") {
        this.logger.warn(
          "Chat stream expired (message_not_in_streaming_state) before stop, falling back to post",
          this.streamDiagnostics(),
        );
      } else {
        this.logger.error("Failed to stop chat stream:", error, this.streamDiagnostics());
      }
      this.failed = true;
    }
  }

  /** Whether the stream has failed and the caller should use a fallback. */
  get hasFailed(): boolean {
    return this.failed;
  }

  /** Whether the stream is still uncommitted — opened but nothing posted yet. */
  get isUncommitted(): boolean {
    return !this.committed;
  }

  /** The Slack message timestamp of the streamed message (available after start()).
   *  After rollover, this returns the LATEST block's ts (where the final answer is rendered). */
  getMessageTs(): string | undefined {
    return this.messageTs;
  }

  /** All Slack message timestamps this streamer has opened, oldest first. The current
   *  block's ts (if any) is always last. Returns one ts in the no-rollover case, N+1 tss
   *  after N successful rollovers. Callers that need to delete the streamer's full footprint
   *  (skip, cancel, top-level repost) iterate this list. */
  getAllMessageTss(): string[] {
    return this.messageTs ? [...this.priorMessageTss, this.messageTs] : [...this.priorMessageTss];
  }

  // --- Private ---

  /**
   * Compute the details string for the currently open group at its current count.
   * Returns null to suppress emission entirely.
   *
   *   count <= maxDetails  → the real `itemDetail` (this is a normal in-cap line)
   *   count == maxDetails+1 → `…` (one final overflow marker)
   *   count >  maxDetails+1 → null (silent; header `(N)` already conveys the size)
   *   maxDetails == 0      → null (caller chose header-only mode)
   *
   * `prefixNewline` controls whether the result starts with `\n`. The fold and re-emit
   * sites prepend a newline so Slack treats each detail as a new line; the first-item
   * path on a fresh task does not.
   */
  private formatGroupDetail(itemDetail: string, prefixNewline: boolean): string | null {
    if (!this.openGroup) return null;
    const { count, maxDetails } = this.openGroup;
    if (maxDetails === 0) return null;
    const prefix = prefixNewline ? "\n" : "";
    if (count <= maxDetails) return `${prefix}${itemDetail}`;
    if (count === maxDetails + 1) return `${prefix}…`;
    return null;
  }

  private groupTitle(fallback: string): string {
    if (!this.openGroup) return fallback;
    return this.openGroup.count > 1
      ? `${this.openGroup.title} (${this.openGroup.count})`
      : fallback;
  }

  /**
   * Commit the stream: replay every buffered tool event (each at its original time, so replayed
   * tasks keep their start time) into one opening append, then start the keepalive and the
   * handover timer. With no visible task yet, the opening carries the "Acknowledged" thinking row.
   */
  private commit(): void {
    this.committed = true;
    this.openingPending = true;
    this.clearCommitTimer();

    const opening = this.replayPendingEvents();
    this.ensureThinkingRow(opening);
    this.append(opening);

    this.lastKeepaliveTickAt = Date.now();
    this.startKeepalive();
    this.startHandoverTimer();
  }

  /** Run every buffered tool event through the live handlers, each at its original time, and
   *  return the chunks they produced instead of sending them. */
  private replayPendingEvents(): TaskUpdateChunk[] {
    const latestEventAt = this.lastEventAt;
    const collected: TaskUpdateChunk[] = [];
    this.collecting = collected;
    try {
      for (const { event, at } of this.pendingEvents) {
        this.lastEventAt = at;
        if (event.type === "tool_start") this.onToolStart(event);
        else this.onToolEnd(event);
      }
    } finally {
      // A throwing handler must not leave later appends captured here instead of sent.
      this.lastEventAt = this.pendingEvents.length > 0 ? latestEventAt : Date.now();
      this.collecting = null;
      this.pendingEvents = [];
    }
    return collected;
  }

  /** An opening with no visible task yet leads with the "Acknowledged" thinking row. */
  private ensureThinkingRow(chunks: TaskUpdateChunk[]): void {
    if (this.thinkingFinalized) return;
    if (chunks.some((chunk) => chunk.id === SlackStreamer.THINKING_TASK_ID)) return;
    chunks.unshift({
      type: "task_update",
      id: SlackStreamer.THINKING_TASK_ID,
      title: t("streamer.acknowledged"),
      status: "in_progress",
    });
  }

  private armCommitTimer(): void {
    this.commitTimer = setTimeout(() => {
      this.commitTimer = null;
      if (this.committed || this.stopped || this.failed || !this.chatStreamer) return;
      // A throw here would escape the timer as an uncaught exception, so it fails the stream instead.
      try {
        this.commit();
      } catch (error) {
        this.logger.error("Task card commit failed:", error, this.streamDiagnostics());
        this.failUpdate();
      }
    }, this.openAfterMs);
    this.commitTimer.unref();
  }

  private clearCommitTimer(): void {
    if (this.commitTimer) {
      clearTimeout(this.commitTimer);
      this.commitTimer = null;
    }
  }

  private startKeepalive(): void {
    this.keepaliveTimer = setInterval(() => {
      if (this.failed || this.stopped) {
        this.stopKeepalive();
        this.clearHandoverTimer();
        return;
      }
      this.lastKeepaliveTickAt = Date.now();

      // No active tasks → fall back to pinging the thinking task so
      // pre-first-tool dead zones (worktree setup, SDK init) stay alive.
      if (this.activeTasks.size === 0) {
        // A message edited with chat.update has no stream to keep alive.
        if (this.delivery === "update") return;
        this.append([
          {
            type: "task_update",
            id: SlackStreamer.THINKING_TASK_ID,
            title: this.thinkingFinalized ? this.thinkingTitle : t("streamer.acknowledged"),
            status: "in_progress",
          },
        ]);
        return;
      }

      // Decorate every in-progress task that has been running long enough.
      const now = this.lastKeepaliveTickAt;
      const chunks: TaskUpdateChunk[] = [];
      for (const [slackId, entry] of this.activeTasks) {
        const elapsed = now - entry.startedAt;
        if (elapsed < SlackStreamer.VISIBLE_PROGRESS_THRESHOLD_MS) continue;

        const base = this.currentBaseTitle(slackId, entry);
        if (!base) continue;
        entry.baseTitle = base;

        chunks.push({
          type: "task_update",
          id: slackId,
          title: `${base} ⏱ ${fmtElapsed(elapsed)}`,
          status: "in_progress",
          details: entry.tickCount === 0 ? "\n ." : " .",
        });
        entry.tickCount++;
      }

      if (chunks.length > 0) this.append(chunks);
    }, SlackStreamer.KEEPALIVE_INTERVAL_MS);
    this.keepaliveTimer.unref();
  }

  /**
   * Resolve the "base" title to decorate at tick time.
   * Groups re-derive on every tick so the `(N)` count stays current.
   * Standalones read from `taskLabels` (snapshotted lazily via `entry.baseTitle`).
   */
  private currentBaseTitle(
    slackId: string,
    entry: { isGroup: boolean; baseTitle: string | undefined },
  ): string | undefined {
    if (entry.isGroup && this.openGroup?.slackId === slackId) {
      return this.openGroup.count > 1
        ? `${this.openGroup.title} (${this.openGroup.count})`
        : (this.taskLabels.get(slackId) ?? this.openGroup.title);
    }
    if (entry.baseTitle) return entry.baseTitle;
    return this.taskLabels.get(slackId);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private async append(chunks: TaskUpdateChunk[]): Promise<void> {
    if (this.collecting) {
      this.collecting.push(...chunks);
      return;
    }
    this.updater?.apply(chunks);
    if (this.openingPending) {
      this.openingPending = false;
      this.opening = this.send(chunks).finally(() => {
        this.opening = null;
      });
      return this.opening;
    }
    if (this.opening) await this.opening;
    return this.send(chunks);
  }

  private async send(chunks: TaskUpdateChunk[]): Promise<void> {
    if (!this.chatStreamer || this.failed) return;
    if (this.delivery === "update") return this.deliverByUpdate();
    // Snapshot the stream generation before the call. If a recoverable failure later finds the
    // generation has advanced, a sibling append already rolled this stream over and we must not
    // roll over again — we replay onto the new stream instead.
    const gen = this.generation;
    try {
      const result = await this.chatStreamer.append({ chunks });
      if (!this.messageTs && result?.ts) {
        this.messageTs = result.ts;
      }
    } catch (error) {
      await this.handleAppendFailure(error, gen, chunks);
    }
  }

  /** An append in update delivery: the projection already holds its chunks. A handover in
   *  flight gets one more update so chunks applied after its flush started still land. After
   *  stop(), the final update renders the projection instead. */
  private deliverByUpdate(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.handoverInFlight) {
      this.updater?.markDirty();
      return this.handoverInFlight;
    }
    return this.flushUpdate();
  }

  private async handleAppendFailure(
    error: unknown,
    gen: number,
    chunks: TaskUpdateChunk[],
  ): Promise<void> {
    // If stop() was already called, this is a benign race — an in-flight
    // append from handleEvent resolved after the stream was finalized.
    if (this.stopped) return;

    const code = getSlackErrorCode(error);

    // The user clicked the stop control in the streaming UI. Deliberate halt;
    // no rollover, no further activity. Log as warn (not error) since it's
    // an expected outcome of a user-driven feature.
    if (code === "stopped_by_user") {
      this.logger.warn("Chat stream stopped by user", this.streamDiagnostics());
      this.failed = true;
      this.stopKeepalive();
      this.clearHandoverTimer();
      return;
    }

    // Slack expires streams after inactivity OR GCs the assistant API placeholder when a
    // new userMessage arrives. Both are recoverable by rotating to a fresh stream.
    const recoverable = code === "message_not_in_streaming_state" || code === "message_not_found";
    if (recoverable) {
      // If the generation already advanced, a sibling append rolled this stream over while
      // our call was in flight (or just before our catch ran). `this.chatStreamer` now points
      // at the live stream — replay onto it rather than opening a second one.
      if (this.generation !== gen) {
        return this.replayOnCurrentStream(chunks);
      }
      // The chunks are already in the projection, so handing over carries them onto the
      // same message instead of rolling over to a new one. A timed handover can switch to update
      // delivery while this append was in flight; then the handover exists and a flush suffices.
      if (this.updater && this.messageTs) {
        return this.delivery === "update" ? this.flushUpdate() : this.handover({ sealed: true });
      }
      // We're the first to discover this stream died: roll over exactly once, then replay.
      const ok = await this.rollover();
      if (ok && this.chatStreamer) {
        return this.replayOnCurrentStream(chunks);
      }
      // Rollover itself failed to open a new stream — fall through to the failure path.
      this.logger.warn(
        `Chat stream no longer writable (${code}), falling back to post`,
        this.streamDiagnostics(),
      );
    } else {
      this.logger.error("Failed to append to chat stream:", error, this.streamDiagnostics());
    }

    this.failed = true;
    this.stopKeepalive();
    this.clearHandoverTimer();
  }

  private startHandoverTimer(): void {
    if (!this.updater) return;
    this.handoverTimer = setTimeout(() => {
      this.handoverTimer = null;
      this.handover({ sealed: false }).catch((error: unknown) => {
        this.logger.error("Task card handover failed:", error, this.streamDiagnostics());
      });
    }, SlackStreamer.HANDOVER_AFTER_MS);
    this.handoverTimer.unref();
  }

  private clearHandoverTimer(): void {
    if (this.handoverTimer) {
      clearTimeout(this.handoverTimer);
      this.handoverTimer = null;
    }
  }

  /** Switch from streaming to `chat.update` delivery on the same message. Single-flight.
   *  `sealed` means Slack already closed the stream, so there is nothing to stop. */
  private handover(opts: { sealed: boolean }): Promise<void> {
    if (this.handoverInFlight) return this.handoverInFlight;
    if (this.delivery === "update" || this.stopped || this.failed) return Promise.resolve();
    this.clearHandoverTimer();
    this.handoverInFlight = this.runHandover(opts).finally(() => {
      this.handoverInFlight = null;
    });
    return this.handoverInFlight;
  }

  private async runHandover({ sealed }: { sealed: boolean }): Promise<void> {
    if (this.opening) await this.opening;
    if (this.rolloverInFlight) await this.rolloverInFlight;
    if (this.failed) return;
    this.delivery = "update";
    if (!sealed) {
      try {
        await this.chatStreamer?.stop();
      } catch (error) {
        this.logger.warn(
          "Chat stream stop before handover failed (likely already sealed):",
          error,
          this.streamDiagnostics(),
        );
      }
    }
    if (!this.messageTs) {
      this.logger.warn("Task card handover has no message ts", this.streamDiagnostics());
      this.failUpdate();
      return;
    }
    this.updater?.attach(this.messageTs);
    await this.flushUpdate();
  }

  private async flushUpdate(): Promise<void> {
    if (!this.updater || this.failed) return;
    if (!(await this.updater.flush())) this.failUpdate();
  }

  private failUpdate(): void {
    this.failed = true;
    this.stopKeepalive();
    this.clearHandoverTimer();
  }

  /** Replay an append's chunks onto the current (post-rollover) stream. The rollover already
   *  posted its own continuation chunk for THINKING_TASK_ID, so a stale "Acknowledged"/idle
   *  ping for that id is filtered out to avoid clobbering the continuation title. A best-effort
   *  retry: if it fails, the next handleEvent or keepalive tick will append again. */
  private async replayOnCurrentStream(chunks: TaskUpdateChunk[]): Promise<void> {
    if (!this.chatStreamer) return;
    const replayChunks = chunks.filter((c) => c.id !== SlackStreamer.THINKING_TASK_ID);
    if (replayChunks.length === 0) return;
    try {
      const result = await this.chatStreamer.append({ chunks: replayChunks });
      if (!this.messageTs && result?.ts) {
        this.messageTs = result.ts;
      }
    } catch {
      // Stream may have expired again; leave recovery to the next append.
    }
  }

  private streamDiagnostics(): {
    msSinceLastTick: number;
    msSinceLastEvent: number;
    activeTaskCount: number;
    reactiveRolloverCount: number;
    delivery: "stream" | "update";
  } {
    const now = Date.now();
    return {
      msSinceLastTick: this.lastKeepaliveTickAt === 0 ? -1 : now - this.lastKeepaliveTickAt,
      msSinceLastEvent: this.lastEventAt === 0 ? -1 : now - this.lastEventAt,
      activeTaskCount: this.activeTasks.size,
      reactiveRolloverCount: this.reactiveRolloverCount,
      delivery: this.delivery,
    };
  }
}

function getSlackErrorCode<E>(error: E): string | undefined {
  if (typeof error !== "object" || error === null || !("data" in error)) return undefined;
  return (error as { data?: { error?: string } }).data?.error;
}

/**
 * Format a duration for keepalive decoration.
 * - `< 60s`: `"45s"`
 * - `60s`–`599s`: `"1m 5s"`
 * - `>= 600s`: `"15m"` (seconds dropped once minutes ≥ 10)
 */
export function fmtElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 10) return `${minutes}m`;
  return `${minutes}m ${seconds}s`;
}

function cancelledMessage(by: { userId: string; reason?: string }): string {
  return by.reason
    ? t("streamer.workflow_cancelled_with_reason", { userId: by.userId, reason: by.reason })
    : t("streamer.workflow_cancelled", { userId: by.userId });
}

/** The streamer surface `finalizeStreamedWorkflow` touches — `SlackStreamer` satisfies it. */
export interface FinalizableStreamer {
  stop: (opts?: { markdownText?: string }) => Promise<void>;
  readonly hasFailed: boolean;
  readonly isUncommitted: boolean;
}

/**
 * Finalize a streamed workflow by stopping the streamer and posting a result message.
 * Handles success, failure (with streamer-failed fallback), and unexpected errors.
 */
export async function finalizeStreamedWorkflow(
  streamer: FinalizableStreamer,
  client: App["client"],
  channel: string,
  threadTs: string,
  result: {
    success: boolean;
    error?: string;
    cancelled?: boolean;
    cancelledBy?: { userId: string; reason?: string };
    interrupted?: boolean;
    prUrl?: string;
    /** The worker's answer; on success it is the final message instead of the completion notice. */
    reply?: string;
  },
  label: string,
  options: { suppressUnfurls?: boolean } = {},
): Promise<void> {
  const unfurl = unfurlOptions(options.suppressUnfurls);
  // A failed stream leaves a frozen card and an uncommitted one posted nothing: either way the
  // card can't carry the final state, so it goes out as a plain thread reply.
  const noCard = (): boolean => streamer.hasFailed || streamer.isUncommitted;
  if (result.success && result.reply) {
    if (noCard()) {
      await streamer.stop();
      await client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text: result.reply,
        ...unfurl,
      });
    } else {
      await streamer.stop({ markdownText: result.reply });
    }
    return;
  }
  if (result.success) {
    await streamer.stop();
    if (noCard()) {
      const message = result.prUrl
        ? t("streamer.workflow_complete", { label, url: result.prUrl })
        : t("streamer.workflow_complete_no_url", { label });
      await client.chat.postMessage({ channel, thread_ts: threadTs, text: message, ...unfurl });
    }
    return;
  }
  const message = result.interrupted
    ? t("shutdown.run_interrupted")
    : result.cancelled && result.cancelledBy
      ? cancelledMessage(result.cancelledBy)
      : t("streamer.workflow_failed", { label, error: String(result.error) });
  if (noCard()) {
    await streamer.stop();
    await client.chat.postMessage({ channel, thread_ts: threadTs, text: message, ...unfurl });
  } else {
    await streamer.stop({ markdownText: message });
  }
}
