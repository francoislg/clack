import { getConfig, findRepoByName } from "../config.js";
import { t } from "../i18n/t.js";
import type { WorktreeInfo } from "../worktrees.js";
import type { ToolRedaction } from "../tools/types.js";
import {
  isRecoveryCommand,
  type ChangeRequest,
  type ChangePlan,
  type ChangeResult,
  type ChangeStatus,
  type FollowUpCommand,
  type ExecutionResult,
} from "./types.js";
import type { ExecuteChangeOptions } from "./execution.js";
import type { WorkerToolContext, ClackWorkerToolsResult } from "../tools/types.js";
import type { SessionContext } from "../sessions.js";
import { getSession } from "../sessions.js";
import { firstUserMessage } from "../sessions/selectors.js";
import type { ActiveChangeState } from "./activeState.js";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import {
  lazyDefaultPool,
  reassignWorkerClaim,
  detachStaleClaimedWorker,
} from "../workers/index.js";
import { AlreadyInFlight, Cancelled } from "../workers/errors.js";
import { reclaimIdleWorker } from "./idleReclaim.js";
import { forceResetBranch } from "../workers/branchSwitch.js";
import { poolWorkerForChange } from "./poolWorker.js";
import { workerToWorktreeInfo, type Worker, type WorkerPool } from "../workers/types.js";
import {
  getActiveChange,
  setActiveChange,
  clearActiveChange,
  getActiveChangeForUser,
  countActiveChangesForUser,
  updateActiveChangeStatus,
  findActiveChangeByBranch,
  classifyChangeSession,
  adoptActiveChange,
  getActiveChangeRef,
  executionLogRunId,
  finishTesterRun,
} from "./activeState.js";
import { getRole } from "../roles.js";
import { meetsMinimumRole } from "../permissions.js";
import { appendExecutionLog, readSessionState } from "./persistence.js";
import { executeChange, runClaudeInWorktree, runWorktreeSetup } from "./execution.js";
import { buildWorkerContext } from "../tools/context.js";
import { checkSidecarReachable } from "../tester/sidecar.js";
import {
  acquireTesterSlot,
  releaseTesterSlot,
  getActiveTesterRuns,
} from "../tester/concurrency.js";
import {
  loadResolvedTesterServices,
  type ResolvedTesterServices,
} from "../tester/servicesConfig.js";
import {
  ensureSharedServices,
  sharedInstancesFor,
  uniqueSharedSpecs,
  type EnsuredSharedService,
} from "../tester/sharedServices.js";
import {
  baselineDatabaseName,
  resetMysqlSlot,
  resetRedisSlot,
  resetTypesenseSlot,
  typesenseApiKey,
} from "../tester/slotIsolation.js";
import type { TesterBaseline } from "../tester/servicesConfig.js";
import {
  defaultDataStepDeps,
  runDataStep,
  type DataStepInput,
} from "../tester/baseline/dataStep.js";
import {
  baselineTargetsFrom,
  isBaselineBuildInFlight,
  onTesterRunEnd,
  onTesterRunStart,
} from "../tester/baseline/runtime.js";
import { baselineRegistry, type BaselineRegistry } from "../tester/baseline/state.js";
import type { BaselineTargets, TesterDataSetup } from "../tester/baseline/types.js";
import {
  ensureServices,
  stopServices,
  TesterServiceError,
  type StartedService,
  type TesterServiceErrorKind,
} from "../tester/services.js";
import { getUserRecord } from "../userRegistry.js";
import {
  getOwnerUserId,
  notifyOwnerBestEffort,
  type OwnerNotifierDeps,
  sendOwnerDm,
} from "../slack/ownerDm.js";
import { buildClackTools } from "../tools/server.js";
import { workerDataAccess, type DataAccess } from "../agentSandbox/credentialGuard.js";
import { PR_FEEDBACK_REQUEST } from "./prFeedbackRequest.js";
import { defaultSpinoffGitOps } from "./spinoff.js";
import {
  changeResultOutcome,
  isPluginRequester,
  notifyChangeOutcome,
  type PluginChangeOutcome,
} from "../changeOutcomeListeners.js";
import { findOpenCodeChannel, isCodeChannel } from "../codeChannels/registry.js";
import {
  postQueuedNotice,
  settleCancelledQueuedNotice,
  settleQueuedNotice,
  wasDroppedByRestart,
  type QueueNoticeTarget,
} from "./queueNotice.js";
import type { StreamEvent } from "../streaming/types.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { isQuiescing } from "../shutdown.js";
import type { Config as AppConfig, RepositoryConfig } from "../config.js";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { prepareRepoServices, repoServicesMemoryMb } from "../repoServices/prepare.js";
import type { RepoServiceStatus } from "../repoServices/lifecycle.js";

// ============================================================================
// Dependency Injection
// ============================================================================

interface RunClaudeInWorktreeOptions {
  prompt: string;
  cwd: string;
  systemPrompt?: string;
  tools: string[];
  allowedTools: string[];
  disallowedTools: string[];
  branchName: string;
  mcpServers: { clack: McpServerConfig };
  onEvent?: (event: StreamEvent) => void | Promise<void>;
  abortController?: AbortController;
  /** Captures the live `ClaudeRunHandle` so the workflow can route stop/sendUpdate to it. */
  onHandle?: (handle: ClaudeRunHandle) => void;
  timeout?: number;
  resumeSessionId?: string;
  onSessionId?: (id: string) => void;
  toolRedactions: ReadonlyMap<string, ToolRedaction>;
  dataAccess: DataAccess;
}

export interface WorkflowDeps extends OwnerNotifierDeps {
  getConfig: () => AppConfig;
  findRepoByName: (name: string, config: AppConfig) => RepositoryConfig | undefined;
  pool: WorkerPool;
  getActiveChange: (sessionId: string) => ActiveChangeState | undefined;
  setActiveChange: (
    sessionId: string,
    change: ActiveChangeState,
    ref: { userId: string; channelId: string; threadTs: string; triggerType: string },
  ) => void;
  clearActiveChange: (sessionId: string) => void;
  getActiveChangeForUser: (
    userId: string,
  ) => { sessionId: string; change: ActiveChangeState } | undefined;
  countActiveChangesForUser: (userId: string) => number;
  updateActiveChangeStatus: (sessionId: string, status: ChangeStatus, lastMessage?: string) => void;
  appendExecutionLog: (branch: string, message: string, runId?: string) => void;
  executionLogRunId: typeof executionLogRunId;
  finishTesterRun: typeof finishTesterRun;
  readSessionState: (
    branch: string,
  ) => Promise<{ status: string; phase: string; lastMessage: string } | null>;
  executeChange: (opts: ExecuteChangeOptions) => Promise<ExecutionResult>;
  runClaudeInWorktree: (
    repoName: string,
    opts: RunClaudeInWorktreeOptions,
  ) => Promise<{ success: boolean; error?: string }>;
  runWorktreeSetup: (
    repoName: string,
    worktreePath: string,
    branch: string,
    onEvent?: (event: StreamEvent) => void | Promise<void>,
  ) => Promise<void>;
  buildWorkerContext: typeof buildWorkerContext;
  // Workflow only uses worker-mode build. Narrow the type so test mocks only need the worker shape.
  buildClackTools: (ctx: WorkerToolContext) => ClackWorkerToolsResult;
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  findActiveChangeByBranch: typeof findActiveChangeByBranch;
  classifyChangeSession: typeof classifyChangeSession;
  adoptActiveChange: typeof adoptActiveChange;
  getActiveChangeRef: typeof getActiveChangeRef;
  getUserRole: typeof getRole;
  reassignWorkerClaim: typeof reassignWorkerClaim;
  detachStaleClaimedWorker: typeof detachStaleClaimedWorker;
  reclaimIdleWorker: typeof reclaimIdleWorker;
  forceResetBranch: (worker: Worker, repo: RepositoryConfig, branch: string) => Promise<void>;
  applySlicePatch: (worktreePath: string, patchPath: string) => Promise<void>;
  getUserRecord: typeof getUserRecord;
  loadResolvedTesterServices: typeof loadResolvedTesterServices;
  ensureTesterServices: typeof ensureServices;
  prepareRepoServices: typeof prepareRepoServices;
  repoServicesMemoryMb: typeof repoServicesMemoryMb;
  ensureSharedTesterServices: typeof ensureSharedServices;
  resetMysqlSlot: typeof resetMysqlSlot;
  resetRedisSlot: typeof resetRedisSlot;
  resetTypesenseSlot: typeof resetTypesenseSlot;
  runTesterDataStep: (
    input: DataStepInput,
    notifyOwner: (text: string) => Promise<void>,
  ) => ReturnType<typeof runDataStep>;
  baselineRegistry: BaselineRegistry;
  onTesterRunStart: (repoName: string) => void;
  onTesterRunEnd: (repoName: string, baseline: TesterBaseline) => void;
  stopTesterServices: typeof stopServices;
  notifyChangeOutcome: typeof notifyChangeOutcome;
  findOpenCodeChannel: typeof findOpenCodeChannel;
  acquireTesterSlot: typeof acquireTesterSlot;
}

export const defaultWorkflowDeps: WorkflowDeps = {
  getConfig,
  findRepoByName,
  pool: lazyDefaultPool(),
  getActiveChange,
  setActiveChange,
  clearActiveChange,
  getActiveChangeForUser,
  countActiveChangesForUser,
  updateActiveChangeStatus,
  appendExecutionLog,
  executionLogRunId,
  finishTesterRun,
  readSessionState,
  executeChange,
  runClaudeInWorktree,
  runWorktreeSetup,
  buildWorkerContext,
  buildClackTools,
  getSession,
  findActiveChangeByBranch,
  classifyChangeSession,
  adoptActiveChange,
  getActiveChangeRef,
  getUserRole: getRole,
  reassignWorkerClaim,
  detachStaleClaimedWorker,
  reclaimIdleWorker: (repo) => reclaimIdleWorker(repo),
  forceResetBranch,
  applySlicePatch: defaultSpinoffGitOps.applySlicePatch,
  getUserRecord,
  loadResolvedTesterServices,
  ensureTesterServices: ensureServices,
  prepareRepoServices,
  repoServicesMemoryMb,
  ensureSharedTesterServices: ensureSharedServices,
  resetMysqlSlot,
  resetRedisSlot,
  resetTypesenseSlot,
  runTesterDataStep: (input, notifyOwner) =>
    runDataStep(input, { ...defaultDataStepDeps, notifyOwner }),
  baselineRegistry,
  onTesterRunStart: (repoName) => onTesterRunStart(repoName),
  onTesterRunEnd: (repoName, baseline) => onTesterRunEnd(repoName, baseline),
  stopTesterServices: stopServices,
  notifyChangeOutcome,
  findOpenCodeChannel,
  acquireTesterSlot,
  getOwnerUserId,
  sendOwnerDm,
};

// ============================================================================
// Helpers
// ============================================================================

function buildCancelledResult(
  activeChange: ActiveChangeState,
  deps: Pick<WorkflowDeps, "updateActiveChangeStatus">,
  sessionId: string,
  sourceError: string | undefined,
  fallback: string,
): ChangeResult | null {
  if (!activeChange.cancelledBy) return null;
  // If we were cancelled while running a follow-up on an existing PR (review,
  // update, merge, close), the PR itself is untouched — revert the in-memory
  // status so the user can retry via buttons. For planning/executing (no PR
  // yet), transition to terminal `cancelled`.
  const prFollowUpStatuses: ChangeStatus[] = ["reviewing", "merging"];
  const updateStatus = activeChange.prUrl || prFollowUpStatuses.includes(activeChange.status);
  deps.updateActiveChangeStatus(sessionId, updateStatus ? "pr_created" : "cancelled");
  return {
    success: false,
    cancelled: true,
    cancelledBy: activeChange.cancelledBy,
    error: sourceError ?? fallback,
  };
}

// The shutdown drain stops stragglers without setting `cancelledBy`, so a stopped
// handle while quiescing means a restart interrupted the run; a run that failed on
// its own keeps its error.
function isShutdownInterrupted(
  success: boolean,
  activeChange: ActiveChangeState,
  handle: ClaudeRunHandle | undefined,
): boolean {
  return !success && isQuiescing() && !activeChange.cancelledBy && handle?.status === "stopped";
}

function buildInterruptedResult(
  deps: Pick<WorkflowDeps, "updateActiveChangeStatus">,
  sessionId: string,
  error: string | undefined,
  status: ChangeStatus,
): ChangeResult {
  deps.updateActiveChangeStatus(sessionId, status);
  return { success: false, interrupted: true, error: error ?? "Interrupted by a restart" };
}

/**
 * Settle a recovery execution (continue / restart): mirror the start-workflow
 * outcome handling — PR created means success, anything else returns the change
 * to `failed` so the recovery actions are offered again.
 */
async function settleRecoveryResult(
  deps: WorkflowDeps,
  sessionId: string,
  activeChange: ActiveChangeState,
  result: ExecutionResult,
  interrupted: boolean,
): Promise<ChangeResult> {
  if (result.sdkSessionId) {
    activeChange.sdkSessionId = result.sdkSessionId;
  }
  if (interrupted) {
    return buildInterruptedResult(deps, sessionId, result.error, "failed");
  }
  if (!result.success) {
    const cancelled = buildCancelledResult(
      activeChange,
      deps,
      sessionId,
      result.error,
      "Recovery cancelled",
    );
    if (cancelled) return cancelled;
    deps.updateActiveChangeStatus(sessionId, "failed");
    return { success: false, error: result.error ?? "Recovery failed" };
  }

  const updatedSession = await deps.getSession(sessionId);
  if (updatedSession?.activeChange?.prUrl) {
    return {
      success: true,
      prUrl: updatedSession.activeChange.prUrl,
      summary: result.summary,
      ...(result.pushed && { pushed: true }),
    };
  }

  deps.updateActiveChangeStatus(sessionId, "failed");
  return {
    success: false,
    summary: result.summary,
    error: "Changes committed but PR was not created. Check the thread for details.",
  };
}

/**
 * Settle a tester run terminally. The workspace holds nothing to follow up on (no PR,
 * no commits), so the worker is released immediately — completed on success,
 * cancelled/failed otherwise. A borrowed worker (claimed under another session) is not
 * released: it stays claimed by the session it was borrowed from. The tester slot
 * itself is freed by the caller's finally.
 */
async function settleTestResult(
  deps: WorkflowDeps,
  sessionId: string,
  plan: ChangePlan,
  worker: Worker,
  activeChange: ActiveChangeState,
  execResult: ExecutionResult,
  flags: { interrupted: boolean; borrowed: boolean },
): Promise<ChangeResult> {
  if (!flags.borrowed) {
    try {
      await deps.pool.release(worker, "discarded");
    } catch (err) {
      deps.appendExecutionLog(
        plan.branchName,
        `Failed to release tester workspace: ${errorMessage(err)}`,
        deps.executionLogRunId(sessionId),
      );
    }
  }
  activeChange.worktree = undefined;
  if (execResult.sdkSessionId) activeChange.sdkSessionId = execResult.sdkSessionId;
  const result = testRunOutcome(deps, sessionId, activeChange, execResult, flags.interrupted);
  deps.finishTesterRun(sessionId, {
    success: result.success,
    ...(result.cancelled && { cancelled: true }),
    ...(result.interrupted && { interrupted: true }),
    ...(result.error !== undefined && { error: result.error }),
    ...(result.summary !== undefined && { summary: result.summary }),
  });
  return result;
}

function testRunOutcome(
  deps: WorkflowDeps,
  sessionId: string,
  activeChange: ActiveChangeState,
  execResult: ExecutionResult,
  interrupted: boolean,
): ChangeResult {
  if (interrupted) {
    return buildInterruptedResult(deps, sessionId, execResult.error, "failed");
  }
  if (!execResult.success) {
    const cancelledTest = buildCancelledResult(
      activeChange,
      deps,
      sessionId,
      execResult.error,
      "Test run cancelled",
    );
    if (cancelledTest) return cancelledTest;
    deps.updateActiveChangeStatus(sessionId, "failed");
    return { success: false, error: execResult.error ?? "Test run failed" };
  }
  deps.updateActiveChangeStatus(sessionId, "completed");
  return { success: true, summary: execResult.summary ?? "Test run complete" };
}

// ============================================================================
// Main Workflow Orchestration
// ============================================================================

export interface StartChangeOptions {
  /**
   * Skip the per-user active-change cap. Set for orchestrator-initiated spinoff siblings:
   * a sibling is a continuation of already-approved work, not a new user request, so it
   * should not be blocked by the cap (pool capacity still applies). See design D5.
   */
  bypassUserCap?: boolean;
  /** Session id the worker pool claim is made under, when it differs from the run's own session (a recording borrows its code channel change's worker). */
  claimAs?: string;
  /** Where a queued notice (with its Cancel button) posts; without it nothing posts while the run waits. */
  queueNotice?: QueueNoticeTarget;
}

function changeOutcomeOf(plan: ChangePlan, result: ChangeResult): PluginChangeOutcome {
  return { repo: plan.targetRepo, branch: plan.branchName, ...changeResultOutcome(result) };
}

/**
 * The open code channel of the change's branch, when code channels are on. A failed lookup
 * leaves it out, so it never blocks the outcome notification.
 */
async function codeChannelIdOf(
  deps: Pick<WorkflowDeps, "getConfig" | "findOpenCodeChannel">,
  plan: ChangePlan,
): Promise<string | undefined> {
  try {
    if (!deps.getConfig().codeChannels?.enabled) return undefined;
    return (await deps.findOpenCodeChannel(plan.targetRepo, plan.branchName))?.channelId;
  } catch (error) {
    logger.warn(`Code channel lookup for ${plan.branchName} failed:`, error);
    return undefined;
  }
}

async function notifyOutcomeWithChannel(
  deps: WorkflowDeps,
  userId: string,
  plan: ChangePlan,
  outcome: PluginChangeOutcome,
): Promise<void> {
  const codeChannelId = await codeChannelIdOf(deps, plan);
  await deps.notifyChangeOutcome(userId, { ...outcome, ...(codeChannelId && { codeChannelId }) });
}

/**
 * Start a new change request workflow.
 * Attaches an activeChange to the existing unified thread session. However it ends (a result
 * or a throw), the outcome reaches the change-outcome listeners of the plugin that requested it.
 *
 * `onAck` is an optional Slack-side hook used to post out-of-band acks (e.g.,
 * "you're queued at position N") that don't fit cleanly into the StreamEvent
 * pipeline. Provided by `changeAction.ts` with the Slack client + thread bound.
 */
export async function startChangeWorkflow(
  request: ChangeRequest,
  plan: ChangePlan,
  sessionId: string,
  onEvent?: (event: StreamEvent) => void | Promise<void>,
  deps: WorkflowDeps = defaultWorkflowDeps,
  onAck?: (text: string) => Promise<void>,
  options?: StartChangeOptions,
): Promise<ChangeResult> {
  let result: ChangeResult;
  try {
    result = await runChangeWorkflowStart(request, plan, sessionId, onEvent, deps, onAck, options);
  } catch (error) {
    await notifyOutcomeWithChannel(deps, request.userId, plan, {
      repo: plan.targetRepo,
      branch: plan.branchName,
      status: "errored",
      error: errorMessage(error),
    });
    throw error;
  }
  await notifyOutcomeWithChannel(deps, request.userId, plan, changeOutcomeOf(plan, result));
  return result;
}

async function runChangeWorkflowStart(
  request: ChangeRequest,
  plan: ChangePlan,
  sessionId: string,
  onEvent: ((event: StreamEvent) => void | Promise<void>) | undefined,
  deps: WorkflowDeps,
  onAck: ((text: string) => Promise<void>) | undefined,
  options: StartChangeOptions | undefined,
): Promise<ChangeResult> {
  if (isQuiescing()) {
    return { success: false, error: t("shutdown.restarting_notice") };
  }

  const config = deps.getConfig();

  // Per-user concurrent-change cap. Default 1 preserves legacy behavior;
  // 0 disables the cap and relies on the worker pool's queue for backpressure.
  const userCap = config.changesWorkflow?.maxActiveChangesPerUser ?? 1;
  if (userCap > 0 && !options?.bypassUserCap) {
    const activeCount = deps.countActiveChangesForUser(request.userId);
    if (activeCount >= userCap) {
      const error =
        userCap === 1
          ? `You already have an active change request. Check your existing thread or wait for it to complete.`
          : `You already have ${activeCount} active change request${activeCount === 1 ? "" : "s"} (limit ${userCap}). Wait for one to complete before starting another.`;
      return { success: false, error };
    }
  }

  // Find target repo
  const repo = deps.findRepoByName(plan.targetRepo, config);
  if (!repo) {
    return {
      success: false,
      error: `Repository ${plan.targetRepo} not found`,
    };
  }

  const isTest = plan.kind === "test";

  // Cross-conversation continuation: when the branch's change session is alive under
  // another conversation, re-home it here (adoption) instead of creating a parallel
  // session — the worker's SDK conversation, PR state, and recovery counters move with
  // it. Tester runs never adopt: they are terminal derived workers, not continuations.
  if (plan.resumeRemoteBranch && !isTest) {
    const adoption = await maybeAdoptChangeSession(request, plan, sessionId, deps, onAck);
    if (adoption.kind === "refused") {
      return { success: false, error: adoption.error, refused: true };
    }
    if (adoption.kind === "adopted") {
      return runAdoptedContinuation(plan, sessionId, request.userId, deps, onEvent);
    }
  }

  // Tester gates: sidecar reachability is checked BEFORE any workspace is acquired or app
  // booted (fail fast, nothing to tear down), and the tester slot bounds concurrent runs
  // (each adds a browser + the app dev server on top of the worker and Claude). The
  // service declaration is loaded BEFORE the slot claim because it decides whether the
  // repo is exclusive (a repo with run services gets at most one active run).
  let testerSlot: number | undefined;
  let resolvedServices: ResolvedTesterServices | undefined;
  if (isTest) {
    const tester = config.tester;
    if (!tester?.enabled || !tester.sidecarUrl) {
      return { success: false, error: t("tester.not_enabled") };
    }
    if (!(await checkSidecarReachable(tester.sidecarUrl))) {
      return { success: false, error: t("tester.sidecar_unreachable", { url: tester.sidecarUrl }) };
    }
    const loaded = deps.loadResolvedTesterServices(plan.targetRepo);
    if (!loaded.ok) {
      const error = t("tester.services_invalid", { detail: loaded.error });
      await notifyOwnerTesterServicesFailed(plan, request.userId, error, deps);
      return { success: false, error };
    }
    let notice: Promise<void> | undefined;
    let slot: number;
    try {
      slot = await deps.acquireTesterSlot(
        {
          sessionId,
          repo: plan.targetRepo,
          branch: plan.branchName,
          exclusiveRepo: loaded.services.run.length > 0,
          requesterId: request.userId,
        },
        {
          onQueued: (position) => {
            if (!options?.queueNotice) return;
            notice = postQueuedNotice(options.queueNotice, {
              sessionId,
              requesterId: request.userId,
              kind: "tester",
              position,
            });
          },
        },
      );
    } catch (err) {
      if (!(err instanceof Cancelled)) throw err;
      // Cancelled while queued: no slot was granted, so there is nothing to release.
      if (notice) await notice;
      await settleCancelledQueuedNotice(sessionId, err);
      return {
        success: false,
        cancelled: true,
        ...(err.by && { cancelledBy: { userId: err.by, reason: err.reason } }),
        error: t(wasDroppedByRestart(err) ? "queue.dropped" : "queue.cancelled"),
      };
    }
    if (notice) {
      await notice;
      await settleQueuedNotice(sessionId, "started");
    }
    testerSlot = slot;
    resolvedServices = loaded.services;
    deps.appendExecutionLog(plan.branchName, `Tester slot ${slot}`);
    if (loaded.services.baseline !== null) deps.onTesterRunStart(plan.targetRepo);
  }

  // The finally is the ONLY tester-slot/service release site — every exit path (early
  // return, acquire failure, execution throw) flows through it, so neither can leak.
  let testerServicesStarted = false;
  try {
    let testerServices: StartedService[] | undefined;
    let repoServices: RepoServiceStatus[] | undefined;
    let testerData: TesterDataContext | undefined;
    if (isTest) {
      if (resolvedServices === undefined || testerSlot === undefined) {
        throw new Error("Tester run reached provisioning without a slot or service declaration");
      }
      const provisioned = await provisionTesterServices(
        plan,
        config,
        resolvedServices,
        testerSlot,
        deps,
      );
      if (!provisioned.ok) {
        // The owner may not be the requester — DM them so an infra failure (e.g. a
        // service OOM-killed on boot) doesn't go unnoticed. Skipped when the owner IS
        // the requester (they already saw it in-thread). Best-effort, never throws.
        await notifyOwnerTesterServicesFailed(plan, request.userId, provisioned.error, deps);
        return { success: false, error: provisioned.error };
      }
      testerServices = provisioned.services;
      testerServicesStarted = provisioned.runServicesStarted;
      repoServices = (await deps.prepareRepoServices(plan.targetRepo, sessionId)) ?? undefined;
      const down = repoServices?.filter((s) => s.ready === false) ?? [];
      if (down.length > 0) {
        const detail = down.map((s) => (s.ready === false ? `${s.name}: ${s.reason}` : s.name));
        const error = t("tester.services_provision_failed", { detail: detail.join("; ") });
        deps.appendExecutionLog(plan.branchName, `Repo services unavailable: ${detail.join("; ")}`);
        await notifyOwnerTesterServicesFailed(plan, request.userId, error, deps);
        return { success: false, error };
      }
      if (resolvedServices.baseline !== null) {
        testerData = {
          baseline: resolvedServices.baseline,
          targets: provisioned.baselineTargets,
          slot: testerSlot,
          slotCredentials: provisioned.services.find((s) => s.slotCredentials)?.slotCredentials,
          isolatedOverride: plan.isolatedData === true,
        };
      }
    }
    return await runAcquiredChangeWorkflow(
      request,
      plan,
      sessionId,
      repo,
      isTest,
      deps,
      onEvent,
      onAck,
      {
        services: testerServices,
        repoServices,
        data: testerData,
        claimAs: options?.claimAs,
        queueNotice: options?.queueNotice,
      },
    );
  } finally {
    if (isTest) {
      // Teardown covers run services only: shared containers outlive runs. It still
      // precedes the slot release because a repo with run services is exclusive per
      // repo, so freeing the slot first would let a new run's ensureServices race this
      // run's stopServices on the same containers. The catch keeps a teardown/log
      // failure from masking the try's outcome; the nested finally makes the release
      // unconditional.
      try {
        if (testerServicesStarted) {
          await deps.stopTesterServices(plan.targetRepo, config.tester ?? { enabled: false });
          deps.appendExecutionLog(
            plan.branchName,
            "Tester services: stopped",
            deps.executionLogRunId(sessionId),
          );
        }
      } catch (err) {
        logger.warn(`Tester service teardown failed: ${errorMessage(err)}`);
      } finally {
        releaseTesterSlot(sessionId);
        if (resolvedServices?.baseline) {
          deps.onTesterRunEnd(plan.targetRepo, resolvedServices.baseline);
        }
      }
    }
  }
}

/** What core's data step needs, gathered while the tester services are provisioned. */
interface TesterDataContext {
  baseline: TesterBaseline;
  targets: BaselineTargets | null;
  slot: number;
  slotCredentials: StartedService["slotCredentials"];
  isolatedOverride: boolean;
}

/**
 * Acquire a worker, recovering from a stale "already in flight" claim. When the
 * claiming session no longer exists (orphan), the worker is detached via the idle
 * sweep's clean-detach mechanics (unpushed commits quarantine — nothing can prove
 * them safe) and the acquire retried exactly once. Adoption handles every case where
 * the claiming session still exists BEFORE acquisition, so a non-orphan collision
 * here means a race — surfaced as the live refusal, never retried in a loop.
 */
async function acquireWithStaleClaimFallback(
  repo: RepositoryConfig,
  branch: string,
  sessionId: string,
  deps: WorkflowDeps,
  options?: Parameters<WorkerPool["acquire"]>[3],
  logRunId?: string,
): Promise<Worker> {
  // A queued acquire frees the longest-idle session-bound worker past the grace period, if any.
  const acquireOptions: Parameters<WorkerPool["acquire"]>[3] = {
    ...options,
    onQueued: (position) => {
      options?.onQueued?.(position);
      void deps
        .reclaimIdleWorker(repo.name)
        .catch((err) => logger.warn(`Reclaim for ${repo.name} failed: ${errorMessage(err)}`));
    },
  };
  try {
    return await deps.pool.acquire(repo, branch, sessionId, acquireOptions);
  } catch (err) {
    if (!(err instanceof AlreadyInFlight)) throw err;
    if (deps.classifyChangeSession(err.claimedBy) !== "orphan") {
      const ref = deps.getActiveChangeRef(err.claimedBy);
      throw new Error(
        ref
          ? t("changes.adopt.live_in_channel", { channel: ref.channelId })
          : t("changes.adopt.live"),
      );
    }
    const outcome = await deps.detachStaleClaimedWorker(repo.name, branch, err.claimedBy);
    if (outcome === "quarantined") {
      throw new Error(t("changes.stale_claim_quarantined"));
    }
    if (outcome === "unavailable") throw err;
    deps.appendExecutionLog(
      branch,
      `Detached stale claim (orphaned session ${err.claimedBy}) — retrying acquire`,
      logRunId,
    );
    return await deps.pool.acquire(repo, branch, sessionId, acquireOptions);
  }
}

type AdoptionOutcome = { kind: "none" } | { kind: "refused"; error: string } | { kind: "adopted" };

/**
 * Try to re-home an existing change session for this branch into the requesting
 * conversation. Returns "none" when there is nothing to adopt (no session, own
 * session, terminal status, or a mid-check orphan) — the caller then proceeds with
 * the normal fresh-continuation path.
 */
async function maybeAdoptChangeSession(
  request: ChangeRequest,
  plan: ChangePlan,
  sessionId: string,
  deps: WorkflowDeps,
  onAck?: (text: string) => Promise<void>,
): Promise<AdoptionOutcome> {
  const existing = deps.findActiveChangeByBranch(plan.targetRepo, plan.branchName);
  if (!existing || existing.sessionId === sessionId) return { kind: "none" };

  const liveness = deps.classifyChangeSession(existing.sessionId);
  if (liveness === "live") {
    const ref = deps.getActiveChangeRef(existing.sessionId);
    return {
      kind: "refused",
      error: ref
        ? t("changes.adopt.live_in_channel", { channel: ref.channelId })
        : t("changes.adopt.live"),
    };
  }
  if (liveness === "orphan") return { kind: "none" };

  // Terminal changes released their worker already; the fresh-continuation path
  // handles them with no claim to move.
  const terminalStatuses: ChangeStatus[] = ["completed", "cancelled"];
  if (terminalStatuses.includes(existing.change.status)) return { kind: "none" };

  const ownerRef = deps.getActiveChangeRef(existing.sessionId);
  // Plugin system actors already passed the dev-tier change-request gate and own no changes themselves.
  if (ownerRef && ownerRef.userId !== request.userId && !isPluginRequester(request.userId)) {
    const role = await deps.getUserRole(request.userId);
    if (!meetsMinimumRole(role, "admin")) {
      return {
        kind: "refused",
        error: t("changes.adopt.owner_gated", { user: ownerRef.userId }),
      };
    }
  }

  deps.adoptActiveChange(existing.sessionId, sessionId, {
    userId: request.userId,
    channelId: request.channel,
    threadTs: request.messageTs,
    triggerType: request.triggerType,
  });
  deps.reassignWorkerClaim(plan.targetRepo, plan.branchName, existing.sessionId, sessionId);
  if (onAck && ownerRef) {
    // Fire-and-forget: a Slack hiccup must not fail the adoption.
    onAck(t("changes.adopt.continuing_here", { channel: ownerRef.channelId })).catch((err) =>
      deps.appendExecutionLog(plan.branchName, `Adoption ack post failed: ${errorMessage(err)}`),
    );
  }
  return { kind: "adopted" };
}

/**
 * Execute an adopted continuation as a follow-up on the re-homed session, so the
 * worker resumes its prior SDK conversation instead of starting a fresh run. A
 * failed change routes through its recovery command; anything else is an update.
 */
async function runAdoptedContinuation(
  plan: ChangePlan,
  sessionId: string,
  actorId: string,
  deps: WorkflowDeps,
  onEvent?: (event: StreamEvent) => void | Promise<void>,
): Promise<ChangeResult> {
  const session = await deps.getSession(sessionId);
  if (!session?.activeChange) {
    return { success: false, error: "Adopted change session could not be loaded." };
  }
  const command: FollowUpCommand = session.activeChange.status === "failed" ? "continue" : "update";
  deps.appendExecutionLog(
    plan.branchName,
    `Adopted change (status ${session.activeChange.status}) — running ${command}`,
    deps.executionLogRunId(sessionId),
  );
  return handleFollowUp(session, command, actorId, plan.description, onEvent, deps);
}

const TESTER_SERVICE_ERROR_KEYS: Record<
  TesterServiceErrorKind,
  | "tester.services_launcher_missing"
  | "tester.services_launcher_unreachable"
  | "tester.services_image_not_allowlisted"
  | "tester.services_budget_exceeded"
  | "tester.services_readiness_timeout"
  | "tester.services_provision_failed"
> = {
  launcher_missing: "tester.services_launcher_missing",
  launcher_unreachable: "tester.services_launcher_unreachable",
  image_not_allowlisted: "tester.services_image_not_allowlisted",
  budget_exceeded: "tester.services_budget_exceeded",
  readiness_timeout: "tester.services_readiness_timeout",
  provision_failed: "tester.services_provision_failed",
};

/** Match each shared entry to its ensured instance and reset the slot's data. */
async function startSharedEntries(
  entries: ResolvedTesterServices["shared"],
  ensured: EnsuredSharedService[],
  slot: number,
  baselineDatabase: string | undefined,
  deps: Pick<WorkflowDeps, "resetMysqlSlot" | "resetRedisSlot" | "resetTypesenseSlot">,
): Promise<StartedService[]> {
  const startEntry = async ({
    entryName,
    spec,
  }: ResolvedTesterServices["shared"][number]): Promise<StartedService> => {
    const instance = ensured.find(
      (candidate) =>
        candidate.name === spec.name && (spec.slotIsolation !== "redis" || candidate.slot === slot),
    );
    if (!instance) {
      throw new TesterServiceError(
        "provision_failed",
        `Shared service ${spec.name} was not provisioned`,
        spec.name,
      );
    }
    const started: StartedService = {
      name: entryName,
      host: instance.host,
      port: instance.port,
      image: instance.image,
      tmpfs: instance.tmpfs,
      kind: "shared",
    };
    if (instance.slotIsolation === "mysql") {
      if (!instance.rootPassword) {
        throw new TesterServiceError(
          "provision_failed",
          `No root password known for shared service ${spec.name}`,
          spec.name,
        );
      }
      started.slotCredentials = await deps.resetMysqlSlot({
        host: instance.host,
        port: instance.port,
        rootPassword: instance.rootPassword,
        slot,
        ...(baselineDatabase !== undefined && { baselineDatabase }),
      });
    } else if (instance.slotIsolation === "redis") {
      await deps.resetRedisSlot({ host: instance.host, port: instance.port });
    } else if (instance.slotIsolation === "typesense") {
      const apiKey = typesenseApiKey(spec);
      if (!apiKey) {
        throw new TesterServiceError(
          "provision_failed",
          `No API key known for shared service ${spec.name}`,
          spec.name,
        );
      }
      await deps.resetTypesenseSlot({ host: instance.host, port: instance.port, apiKey, slot });
    }
    return started;
  };
  return Promise.all(entries.map(startEntry));
}

/**
 * Provision the run's tester services. Runs AFTER the tester slot is claimed and BEFORE
 * any workspace is acquired. Shared services are ensured and their slot data reset
 * first, then run services are provisioned (`ensureServices` is all-or-nothing). A
 * failure leaves shared containers in place.
 */
async function provisionTesterServices(
  plan: ChangePlan,
  config: AppConfig,
  resolved: ResolvedTesterServices,
  slot: number,
  deps: Pick<
    WorkflowDeps,
    | "ensureTesterServices"
    | "repoServicesMemoryMb"
    | "ensureSharedTesterServices"
    | "resetMysqlSlot"
    | "resetRedisSlot"
    | "resetTypesenseSlot"
    | "appendExecutionLog"
  >,
): Promise<
  | {
      ok: true;
      services: StartedService[];
      runServicesStarted: boolean;
      baselineTargets: BaselineTargets | null;
    }
  | { ok: false; error: string }
> {
  if (resolved.run.length === 0 && resolved.shared.length === 0) {
    return { ok: true, services: [], runServicesStarted: false, baselineTargets: null };
  }
  const names = [
    ...resolved.run.map((s) => s.name),
    ...resolved.shared.map((entry) => entry.entryName),
  ];
  deps.appendExecutionLog(plan.branchName, `Tester services: provisioning ${names.join(", ")}`);
  const tester = config.tester ?? { enabled: false };
  try {
    const uniqueSpecs = uniqueSharedSpecs(resolved.shared);
    const ensured =
      uniqueSpecs.length > 0
        ? await deps.ensureSharedTesterServices({
            instances: sharedInstancesFor(uniqueSpecs, [slot]),
            declared: resolved.sharedDeclared,
            tester,
            canRecreate: () => getActiveTesterRuns().length <= 1 && !isBaselineBuildInFlight(),
          })
        : [];

    const sharedStarted = await startSharedEntries(
      resolved.shared,
      ensured,
      slot,
      resolved.baseline !== null ? baselineDatabaseName(plan.targetRepo) : undefined,
      deps,
    );

    const runStarted = await deps.ensureTesterServices({
      repoName: plan.targetRepo,
      services: resolved.run,
      sharedServices: resolved.sharedDeclared,
      tester,
      repoServicesMb: deps.repoServicesMemoryMb(plan.targetRepo),
    });
    const services = [...runStarted, ...sharedStarted];
    deps.appendExecutionLog(
      plan.branchName,
      `Tester services: ready (${services.map((s) => `${s.host}:${s.port}`).join(", ")})`,
    );
    return {
      ok: true,
      services,
      runServicesStarted: runStarted.length > 0,
      baselineTargets:
        resolved.baseline !== null ? baselineTargetsFrom(resolved.shared, ensured, slot) : null,
    };
  } catch (err) {
    if (err instanceof TesterServiceError) {
      return {
        ok: false,
        error: t(TESTER_SERVICE_ERROR_KEYS[err.kind], { detail: err.message }),
      };
    }
    return {
      ok: false,
      error: t("tester.services_provision_failed", { detail: errorMessage(err) }),
    };
  }
}

/** Best-effort owner DM when tester-service provisioning fails. Never throws. */
function notifyOwnerTesterServicesFailed(
  plan: ChangePlan,
  requesterUserId: string,
  detail: string,
  deps: OwnerNotifierDeps,
): Promise<void> {
  return notifyOwnerBestEffort(
    t("tester.services_owner_alert", { repo: plan.targetRepo, detail }),
    deps,
    { exceptUserId: requesterUserId },
  );
}

/**
 * Core's data step for a tester run with a baseline: picks the data mode and prepares the
 * slot's data. A failure aborts the run and DMs the owner. A shared run dirties the baseline.
 */
async function prepareTesterData(
  request: ChangeRequest,
  plan: ChangePlan,
  repo: RepositoryConfig,
  worktree: WorktreeInfo,
  data: TesterDataContext,
  deps: WorkflowDeps,
): Promise<{ ok: true; setup: TesterDataSetup } | { ok: false; error: string }> {
  const fail = async (detail: string): Promise<{ ok: false; error: string }> => {
    const error = t("tester.data_step_failed", { repo: plan.targetRepo, detail });
    await notifyOwnerTesterServicesFailed(plan, request.userId, error, deps);
    return { ok: false, error };
  };
  if (data.targets === null || data.slotCredentials === undefined) {
    return fail("No MySQL slot credentials for the baseline's shared service");
  }
  const notifyOwner = (text: string): Promise<void> => notifyOwnerBestEffort(text, deps);
  const result = await deps.runTesterDataStep(
    {
      repo,
      baseline: data.baseline,
      state: deps.baselineRegistry.get(plan.targetRepo),
      isolatedOverride: data.isolatedOverride,
      worktreePath: worktree.worktreePath,
      logBranch: plan.branchName,
      slot: data.slot,
      slotCredentials: data.slotCredentials,
      targets: data.targets,
    },
    notifyOwner,
  );
  if (!result.ok) return fail(result.error);
  if (result.setup.mode === "shared") deps.baselineRegistry.markDirty(plan.targetRepo);
  return { ok: true, setup: result.setup };
}

async function runAcquiredChangeWorkflow(
  request: ChangeRequest,
  plan: ChangePlan,
  sessionId: string,
  repo: RepositoryConfig,
  isTest: boolean,
  deps: WorkflowDeps,
  onEvent?: (event: StreamEvent) => void | Promise<void>,
  onAck?: (text: string) => Promise<void>,
  tester: {
    services?: StartedService[];
    repoServices?: RepoServiceStatus[];
    data?: TesterDataContext;
    claimAs?: string;
    queueNotice?: QueueNoticeTarget;
  } = {},
): Promise<ChangeResult> {
  const { services: testerServices, repoServices, data: testerData, claimAs, queueNotice } = tester;
  const borrowed = claimAs !== undefined;
  // Reserve the active change slot early to prevent concurrent triggers
  // (e.g., auto-execute + button click racing). The worktree field is set
  // after creation, but the slot blocks duplicate startChangeWorkflow calls.
  const activeChange: ActiveChangeState = {
    branch: plan.branchName,
    repo: plan.targetRepo,
    description: plan.description,
    ...(isTest && { kind: "test" as const }),
    ...(plan.existingPrUrl && { prUrl: plan.existingPrUrl }),
    worktree: undefined, // set below after worktree creation
    status: "executing",
    startedAt: new Date(),
    lastActivityAt: new Date(),
    verificationAttempts: 0,
  };
  deps.setActiveChange(sessionId, activeChange, {
    userId: request.userId,
    channelId: request.channel,
    threadTs: request.messageTs,
    triggerType: request.triggerType,
  });

  // Acquire a worker via the pool. This handles fresh-create vs. existing-resume
  // (disposable mode) and slot-allocation (reusable mode) transparently.
  let worker: Worker | undefined;
  let worktree: WorktreeInfo;
  let resumeContext: string | undefined;

  const preExisting = deps.pool.findByBranch(repo.name, plan.branchName);
  if (preExisting) {
    const existingState = await deps.readSessionState(plan.branchName);
    if (existingState) {
      const stateObj = existingState as { status: string; phase: string; lastMessage: string };
      deps.appendExecutionLog(
        plan.branchName,
        `Resuming from existing worktree (previous status: ${stateObj.status})`,
        deps.executionLogRunId(sessionId),
      );
      resumeContext = `Previous session was in "${stateObj.phase}" phase. Last message: "${stateObj.lastMessage}"`;
    } else {
      deps.appendExecutionLog(
        plan.branchName,
        "Reusing existing worktree (no previous state)",
        deps.executionLogRunId(sessionId),
      );
      resumeContext =
        "A previous session started but left no state. The workspace may have partial changes.";
    }
  }

  let queuedNotice: Promise<void> | undefined;
  try {
    const acquireStartedAt = Date.now();
    worker = await acquireWithStaleClaimFallback(
      repo,
      plan.branchName,
      claimAs ?? sessionId,
      deps,
      {
        resumeRemoteBranch: plan.resumeRemoteBranch,
        requesterId: request.userId,
        onQueued: (position) => {
          activeChange.waiting = { since: new Date() };
          deps.appendExecutionLog(
            plan.branchName,
            `Queued for worker (position ${position}) — waiting for a slot to free up`,
            deps.executionLogRunId(sessionId),
          );
          // Surface to the user too — they'd otherwise see no feedback while parked.
          if (queueNotice) {
            queuedNotice = postQueuedNotice(queueNotice, {
              sessionId,
              requesterId: request.userId,
              kind: "worker",
              position,
              repo: plan.targetRepo,
            });
          } else if (onAck) {
            const text =
              position === 1
                ? t("changes.queue.next_in_line", { repo: plan.targetRepo })
                : t("changes.queue.queued_at", { position, repo: plan.targetRepo });
            // Fire-and-forget: a Slack hiccup must not cause the queued acquire to fail.
            onAck(text).catch((err) =>
              deps.appendExecutionLog(
                plan.branchName,
                `Queue ack post failed: ${errorMessage(err)}`,
                deps.executionLogRunId(sessionId),
              ),
            );
          }
        },
      },
      deps.executionLogRunId(sessionId),
    );
    activeChange.waiting = undefined;
    if (queuedNotice) {
      await queuedNotice;
      await settleQueuedNotice(sessionId, "started");
    }
    deps.appendExecutionLog(
      plan.branchName,
      `Workspace acquired in ${((Date.now() - acquireStartedAt) / 1000).toFixed(1)}s`,
      deps.executionLogRunId(sessionId),
    );
    worktree = workerToWorktreeInfo(worker);
    // For fresh worker without setup yet, run worktree setup. The pool's reusable
    // implementation runs setup internally (via injected setup runner); the disposable
    // implementation defers to the workflow.
    if (!worker.setupComplete) {
      const setupStartedAt = Date.now();
      await deps.runWorktreeSetup(repo.name, worktree.worktreePath, plan.branchName, onEvent);
      worker.setupComplete = true;
      deps.appendExecutionLog(
        plan.branchName,
        `Worktree setup finished in ${((Date.now() - setupStartedAt) / 1000).toFixed(1)}s`,
        deps.executionLogRunId(sessionId),
      );
    }
  } catch (err) {
    if (err instanceof Cancelled) {
      if (queuedNotice) await queuedNotice;
      await settleCancelledQueuedNotice(sessionId, err);
      if (err.by) activeChange.cancelledBy ??= { userId: err.by, reason: err.reason };
      const error = t(wasDroppedByRestart(err) ? "queue.dropped" : "queue.cancelled");
      const cancelled = buildCancelledResult(activeChange, deps, sessionId, undefined, error);
      if (!cancelled) deps.updateActiveChangeStatus(sessionId, "cancelled");
      deps.clearActiveChange(sessionId);
      return cancelled ?? { success: false, cancelled: true, error };
    }
    if (queuedNotice) {
      // The entry left the queue before the acquire failed.
      await queuedNotice;
      await settleQueuedNotice(sessionId, "started");
    }
    try {
      deps.appendExecutionLog(
        plan.branchName,
        `Workspace acquire failed: ${errorMessage(err)}`,
        deps.executionLogRunId(sessionId),
      );
    } catch (logErr) {
      logger.warn(
        `Logging the acquire failure for ${plan.branchName} failed: ${errorMessage(logErr)}`,
      );
    }
    // The acquire succeeded and setup threw: hand the worker back unless it was
    // borrowed through claimAs (its owner releases it).
    if (worker !== undefined && !borrowed) {
      try {
        await deps.pool.release(worker, "discarded");
      } catch (releaseErr) {
        logger.warn(
          `Worker release after failed setup failed for ${plan.branchName}: ${errorMessage(releaseErr)}`,
        );
      }
    }
    try {
      deps.updateActiveChangeStatus(
        sessionId,
        "failed",
        `Workspace acquire failed: ${errorMessage(err)}`,
      );
    } catch (statusErr) {
      logger.warn(
        `Marking the change failed after the acquire failure for ${plan.branchName} failed: ${errorMessage(statusErr)}`,
      );
    }
    deps.clearActiveChange(sessionId);
    return {
      success: false,
      error: t("changes.create_workspace_failed", { error: errorMessage(err) }),
    };
  }

  // Now that the worktree exists, attach it to the active change
  activeChange.worktree = worktree;

  // Spinoff sibling: apply the captured slice patch onto the fresh worktree before the worker
  // runs, so it works from the slice's exact code rather than regenerating it. A failure here
  // fails the sibling but retains the patch on disk for recovery; the parent already shed the slice.
  if (plan.applySpinoffPatch) {
    try {
      await deps.applySlicePatch(worktree.worktreePath, plan.applySpinoffPatch);
      deps.appendExecutionLog(
        plan.branchName,
        `Applied spinoff patch ${plan.applySpinoffPatch}`,
        deps.executionLogRunId(sessionId),
      );
    } catch (err) {
      deps.updateActiveChangeStatus(sessionId, "failed");
      return {
        success: false,
        error: t("changes.spinoff.patch_apply_failed", {
          path: plan.applySpinoffPatch,
          error: errorMessage(err),
        }),
      };
    }
  }

  let testerDataSetup: TesterDataSetup | undefined;
  if (testerData) {
    const prepared = await prepareTesterData(request, plan, repo, worktree, testerData, deps);
    if (!prepared.ok) {
      return settleTestResult(
        deps,
        sessionId,
        plan,
        worker,
        activeChange,
        { success: false, error: prepared.error },
        { interrupted: false, borrowed },
      );
    }
    testerDataSetup = prepared.setup;
  }

  // Phase 2: Execution
  const abortController = new AbortController();

  let execResult;
  let runHandle: ClaudeRunHandle | undefined;
  try {
    execResult = await deps.executeChange({
      plan,
      worktree,
      request,
      sessionId,
      resumeContext,
      onEvent,
      abortController,
      ...(testerServices && testerServices.length > 0 && { testerServices }),
      ...(repoServices && repoServices.length > 0 && { repoServices }),
      ...(testerDataSetup && { testerDataSetup }),
      onHandle: (handle) => {
        activeChange.handle = handle;
        runHandle = handle;
      },
    });
  } catch (error) {
    deps.appendExecutionLog(
      plan.branchName,
      `Execution error: ${errorMessage(error)}`,
      deps.executionLogRunId(sessionId),
    );
    execResult = {
      success: false,
      error: `Execution threw exception: ${errorMessage(error)}`,
    };
  } finally {
    activeChange.handle = undefined;
    activeChange.lastActivityAt = new Date();
  }

  // Store SDK session ID for resuming follow-ups
  if (execResult.sdkSessionId) {
    const ac = deps.getActiveChange(sessionId);
    if (ac) ac.sdkSessionId = execResult.sdkSessionId;
  }

  const interrupted = isShutdownInterrupted(execResult.success, activeChange, runHandle);

  if (isTest) {
    return settleTestResult(deps, sessionId, plan, worker, activeChange, execResult, {
      interrupted,
      borrowed,
    });
  }

  if (!execResult.success) {
    if (interrupted) {
      return buildInterruptedResult(deps, sessionId, execResult.error, "failed");
    }
    const cancelledResult = buildCancelledResult(
      activeChange,
      deps,
      sessionId,
      execResult.error,
      "Execution cancelled",
    );
    if (cancelledResult) return cancelledResult;
    deps.updateActiveChangeStatus(sessionId, "failed");
    return {
      success: false,
      error: execResult.error ?? "Execution failed",
    };
  }

  // Read the session to check if PR was created (ensure_pr updates activeChange state).
  // The status is settled here: a run on an existing PR may never call ensure_pr.
  const updatedSession = await deps.getSession(sessionId);
  if (updatedSession?.activeChange?.prUrl) {
    deps.updateActiveChangeStatus(sessionId, "pr_created");
    return {
      success: true,
      prUrl: updatedSession.activeChange.prUrl,
      summary: execResult.summary,
      ...(execResult.stagedSpinoffs &&
        execResult.stagedSpinoffs.length > 0 && { spinoffs: execResult.stagedSpinoffs }),
      ...(execResult.pushed && { pushed: true }),
    };
  }

  // The worker answered instead of changing anything. The change stays `failed` so a thread
  // reply resumes the work through the `continue` command.
  if (execResult.reply) {
    deps.updateActiveChangeStatus(sessionId, "failed");
    return {
      success: true,
      reply: execResult.reply,
      summary: execResult.reply,
      ...(execResult.stagedSpinoffs &&
        execResult.stagedSpinoffs.length > 0 && { spinoffs: execResult.stagedSpinoffs }),
      ...(execResult.pushed && { pushed: true }),
    };
  }

  // PR wasn't created — execution ran but the workflow didn't fully complete. The change is
  // left `failed` so the recovery actions (Continue / Start over / Discard) and done apply.
  deps.updateActiveChangeStatus(sessionId, "failed");
  return {
    success: false,
    summary: execResult.summary,
    error: "Changes committed but PR was not created. Check the thread for details.",
  };
}

const DONE_SUMMARY = "Marked done. The PR, if any, was left as it is.";

/**
 * Ends a change without touching its PR: releases its workspace and marks it completed. A
 * change that is already completed or cancelled only loses its workspace. Refused while the
 * worker is busy.
 */
async function markChangeDone(
  sessionId: string,
  activeChange: ActiveChangeState,
  deps: WorkflowDeps,
): Promise<ChangeResult> {
  const busyStatuses: ChangeStatus[] = ["executing", "reviewing", "merging"];
  if (activeChange.handle || busyStatuses.includes(activeChange.status)) {
    return {
      success: false,
      error: `This change is currently ${activeChange.status}. Please wait for it to finish before marking it done.`,
    };
  }
  const worker = poolWorkerForChange(activeChange, deps.pool);
  if (worker) {
    try {
      await deps.pool.release(worker, "discarded");
    } catch (err) {
      return { success: false, error: `Failed to release the workspace: ${errorMessage(err)}` };
    }
  }
  activeChange.worktree = undefined;
  if (activeChange.status !== "completed" && activeChange.status !== "cancelled") {
    deps.updateActiveChangeStatus(sessionId, "completed", "Marked done by user");
  }
  return { success: true, summary: DONE_SUMMARY };
}

/** The ChangeRequest a follow-up run carries: the acting user on the session's thread. */
function followUpRequest(
  session: SessionContext,
  actorId: string,
  requesterRecord: Awaited<ReturnType<typeof getUserRecord>>,
  message: string,
): ChangeRequest {
  return {
    userId: actorId,
    ...(requesterRecord?.displayName && { userDisplayName: requesterRecord.displayName }),
    message,
    triggerType: session.triggerType ?? "reactions",
    channel: session.channelId,
    messageTs: session.threadTs,
  };
}

/**
 * Handle a follow-up command in a change thread.
 * Operates on the unified session's activeChange.
 */
export async function handleFollowUp(
  session: SessionContext,
  command: FollowUpCommand,
  /** Who asked for this follow-up; the worker runs on their behalf. */
  actorId: string,
  additionalInstructions?: string,
  onEvent?: (event: StreamEvent) => void | Promise<void>,
  deps: WorkflowDeps = defaultWorkflowDeps,
  userFeedback?: string,
): Promise<ChangeResult> {
  if (isQuiescing()) {
    return { success: false, error: t("shutdown.restarting_notice") };
  }

  const activeChange = session.activeChange;
  if (!activeChange) {
    return command === "done"
      ? { success: true, summary: DONE_SUMMARY }
      : { success: false, error: "No active change in this thread." };
  }
  if (command === "done") return markChangeDone(session.sessionId, activeChange, deps);

  // A tester run is terminal by design: there is no PR to review/merge/update, and the
  // recovery commands would re-run the branch through the full-privilege implement
  // toolbelt. Request a fresh test instead.
  if (activeChange.kind === "test") {
    return {
      success: false,
      error: "Test runs have no follow-up actions. Ask for a new test instead.",
    };
  }

  const config = deps.getConfig();
  const repo = deps.findRepoByName(activeChange.repo, config);

  // Reusable mode: a detached session has no `worktree` until we re-acquire it.
  // Disposable mode: a missing worktree is a real failure — surface the error.
  // Discard skips re-acquire: claiming a worker only to release it is pointless.
  if (!activeChange.worktree && command !== "discard") {
    const reusableMode = config.changesWorkflow?.reusableFolders?.enabled === true;
    if (!reusableMode || !repo) {
      return { success: false, error: "No worktree exists for this change." };
    }
    try {
      // A PR-backed change must re-acquire from its own remote head — rebuilding from
      // origin/<default> would clobber the PR's commits in the worktree.
      const resumeRemoteBranch =
        activeChange.prUrl !== undefined || activeChange.status === "pr_created";
      const worker = await acquireWithStaleClaimFallback(
        repo,
        activeChange.branch,
        session.sessionId,
        deps,
        {
          resumeRemoteBranch,
          requesterId: actorId,
          onQueued: (position) => {
            activeChange.waiting = { since: new Date() };
            deps.appendExecutionLog(
              activeChange.branch,
              `Queued for worker (position ${position}) — waiting for a slot to free up`,
              deps.executionLogRunId(session.sessionId),
            );
          },
        },
      );
      activeChange.worktree = workerToWorktreeInfo(worker);
    } catch (err) {
      return {
        success: false,
        error: `Failed to re-acquire worker for branch ${activeChange.branch}: ${errorMessage(err)}`,
      };
    } finally {
      activeChange.waiting = undefined;
    }
  }

  // Guard: PR follow-ups need an idle change (PR exists, no work in progress);
  // recovery commands need a failed change. completed/cancelled are terminal for all.
  const terminalStatuses: ChangeStatus[] = ["completed", "cancelled"];
  const busyStatuses: ChangeStatus[] = ["executing", "reviewing", "merging"];
  if (terminalStatuses.includes(activeChange.status)) {
    return {
      success: false,
      error: `This change is already ${activeChange.status}. No further actions are possible.`,
    };
  }
  if (busyStatuses.includes(activeChange.status)) {
    return {
      success: false,
      error: `This change is currently ${activeChange.status}. Please wait for it to finish before requesting another action.`,
    };
  }
  if (activeChange.status === "failed" && !isRecoveryCommand(command)) {
    return {
      success: false,
      error: [
        "This change failed. Use the recovery actions to resume it (Continue),",
        "redo it from scratch (Start over), or abandon it (Discard).",
      ].join(" "),
    };
  }
  if (isRecoveryCommand(command) && activeChange.status !== "failed") {
    return {
      success: false,
      error: "Recovery actions only apply to a failed change.",
    };
  }
  if ((command === "merge" || command === "close") && !activeChange.prUrl) {
    return {
      success: false,
      error: `This change has no pull request to ${command}. Mark it done, or discard it.`,
    };
  }

  activeChange.lastActivityAt = new Date();

  // Discard needs no worker context or Claude run — release the workspace and stop.
  if (command === "discard") {
    const worker = poolWorkerForChange(activeChange, deps.pool);
    if (worker) {
      try {
        await deps.pool.release(worker, "discarded");
      } catch (err) {
        return {
          success: false,
          error: `Failed to release the workspace: ${errorMessage(err)}`,
        };
      }
    }
    activeChange.worktree = undefined;
    deps.updateActiveChangeStatus(session.sessionId, "cancelled", "Discarded by user");
    return { success: true, summary: "Change discarded. The workspace was released." };
  }
  if (!activeChange.worktree) {
    return { success: false, error: "No worktree exists for this change." };
  }
  const worktree = activeChange.worktree;

  // Create an AbortController for cancellation support. The live `ClaudeRunHandle` is
  // captured into `activeChange.handle` via the `onHandle` callback on each inner call so
  // `cancel_worker_run` and Slack-side stop paths can call `handle.stop(reason)`.
  const abortController = new AbortController();
  let lastHandle: ClaudeRunHandle | undefined;
  const captureHandle = (handle: ClaudeRunHandle): void => {
    activeChange.handle = handle;
    lastHandle = handle;
  };

  // Build worker context for this command
  const requesterRecord = await deps.getUserRecord(actorId);
  const workerCtx = deps.buildWorkerContext({
    worktreePath: worktree.worktreePath,
    branchName: activeChange.branch,
    repoName: activeChange.repo,
    repoUrl: repo?.url ?? "",
    channelId: session.channelId,
    threadTs: session.threadTs,
    sessionId: session.sessionId,
    ...(isCodeChannel(session.channelId) && { topLevel: true }),
    ...((command === "merge" || command === "close") && { prOutcome: command }),
    config,
    requirePRReviewers: config.changesWorkflow?.requirePRReviewers ?? false,
    requestingUserGithubUsername: requesterRecord?.github?.username ?? null,
  });
  const workerTools = deps.buildClackTools(workerCtx);

  const workerAccess = workerDataAccess({
    worktreePath: worktree.worktreePath,
    sessionId: session.sessionId,
  });

  try {
    switch (command) {
      case "review": {
        deps.updateActiveChangeStatus(session.sessionId, "reviewing");

        const reviewMessage = additionalInstructions
          ? `${PR_FEEDBACK_REQUEST}\n\nAlso: ${additionalInstructions}`
          : PR_FEEDBACK_REQUEST;
        const result = await deps.executeChange({
          plan: {
            branchName: activeChange.branch,
            description: reviewMessage,
            targetRepo: activeChange.repo,
          },
          worktree,
          request: followUpRequest(session, actorId, requesterRecord, reviewMessage),
          sessionId: session.sessionId,
          onEvent,
          sdkSessionId: activeChange.sdkSessionId,
          abortController,
          onHandle: captureHandle,
        });
        if (result.sdkSessionId) {
          activeChange.sdkSessionId = result.sdkSessionId;
        }

        if (result.success) {
          deps.updateActiveChangeStatus(session.sessionId, "pr_created");
          return {
            success: true,
            prUrl: activeChange.prUrl,
            summary: result.summary ?? "Review feedback addressed",
            ...(result.reply && { reply: result.reply }),
            ...(result.pushed && { pushed: true }),
          };
        }
        if (isShutdownInterrupted(result.success, activeChange, lastHandle)) {
          return buildInterruptedResult(deps, session.sessionId, result.error, "pr_created");
        }
        const cancelledReview = buildCancelledResult(
          activeChange,
          deps,
          session.sessionId,
          result.error,
          "Review cancelled",
        );
        if (cancelledReview) return cancelledReview;
        // Revert to pr_created — the PR still exists and user can retry
        deps.updateActiveChangeStatus(session.sessionId, "pr_created");
        return { success: false, error: result.error ?? "Review failed" };
      }

      case "update": {
        deps.updateActiveChangeStatus(session.sessionId, "executing");

        const plan: ChangePlan = {
          branchName: activeChange.branch,
          description: additionalInstructions ?? activeChange.description,
          targetRepo: activeChange.repo,
        };
        const updateRequest = followUpRequest(
          session,
          actorId,
          requesterRecord,
          additionalInstructions ?? firstUserMessage(session).text,
        );

        // The worker resumes its prior SDK session and remembers its previous decisions.
        // Without seeing why the user is asking again, it tends to defend those decisions.
        // The verbatim user feedback flips the framing from "new task" to "user is correcting me".
        const resumeContext = userFeedback
          ? `IMPORTANT — User feedback that triggered this update:
"${userFeedback}"

The instructions above were generated from the user's full Slack thread context (which you cannot see) and reflect this feedback. They may correct conclusions you reached in your previous turn — defer to them rather than your prior reasoning. If the prior turn concluded a file shouldn't change and the user is now asking you to change it, the user wins.`
          : undefined;

        const updateResult = await deps.executeChange({
          plan,
          worktree,
          request: updateRequest,
          sessionId: session.sessionId,
          onEvent,
          sdkSessionId: activeChange.sdkSessionId,
          abortController,
          onHandle: captureHandle,
          ...(resumeContext && { resumeContext }),
        });

        // Store SDK session ID for future follow-ups
        if (updateResult.sdkSessionId) {
          activeChange.sdkSessionId = updateResult.sdkSessionId;
        }

        if (!updateResult.success) {
          if (isShutdownInterrupted(updateResult.success, activeChange, lastHandle)) {
            return buildInterruptedResult(
              deps,
              session.sessionId,
              updateResult.error,
              "pr_created",
            );
          }
          const cancelledUpdate = buildCancelledResult(
            activeChange,
            deps,
            session.sessionId,
            updateResult.error,
            "Update cancelled",
          );
          if (cancelledUpdate) return cancelledUpdate;
          // Revert to pr_created — the PR still exists and user can retry
          deps.updateActiveChangeStatus(session.sessionId, "pr_created");
          return { success: false, error: updateResult.error };
        }

        // executeChange() already handles push via its MCP tools (git_push + ensure_pr + report_status)
        deps.updateActiveChangeStatus(session.sessionId, "pr_created");
        return {
          success: true,
          prUrl: activeChange.prUrl,
          summary: updateResult.summary ?? "Additional changes pushed",
          ...(updateResult.reply && { reply: updateResult.reply }),
          ...(updateResult.stagedSpinoffs &&
            updateResult.stagedSpinoffs.length > 0 && { spinoffs: updateResult.stagedSpinoffs }),
          ...(updateResult.pushed && { pushed: true }),
        };
      }

      case "merge": {
        deps.updateActiveChangeStatus(session.sessionId, "merging");

        const result = await deps.runClaudeInWorktree(activeChange.repo, {
          prompt: `Merge the pull request at ${activeChange.prUrl} using the merge_pr tool. Report the result using report_status.`,
          cwd: worktree.worktreePath,
          tools: ["ToolSearch"],
          toolRedactions: workerTools.toolRedactions,
          dataAccess: workerAccess,
          allowedTools: [],
          disallowedTools: ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "Task"],
          timeout: 2,
          branchName: activeChange.branch,
          mcpServers: { clack: workerTools.mcpServer },
          onEvent,
          abortController,
          onHandle: captureHandle,
        });

        // Check if merge succeeded by reading session state
        const updatedSession = await deps.getSession(session.sessionId);
        if (!updatedSession?.activeChange || updatedSession.activeChange.status === "completed") {
          return {
            success: true,
            prUrl: activeChange.prUrl,
            summary: "PR merged successfully",
          };
        }

        if (isShutdownInterrupted(result.success, activeChange, lastHandle)) {
          return buildInterruptedResult(deps, session.sessionId, result.error, "pr_created");
        }
        const cancelledMerge = buildCancelledResult(
          activeChange,
          deps,
          session.sessionId,
          result.error,
          "Merge cancelled",
        );
        if (cancelledMerge) return cancelledMerge;
        return {
          success: false,
          error: result.error ?? "Merge failed",
        };
      }

      case "close": {
        const deleteBranchRequested = additionalInstructions
          ? /delete\s*(the\s*)?(remote\s*)?branch/i.test(additionalInstructions)
          : false;

        const result = await deps.runClaudeInWorktree(activeChange.repo, {
          prompt: `Close the pull request at ${activeChange.prUrl} using the close_pr tool${deleteBranchRequested ? " with delete_branch: true" : ""}. Report the result using report_status.`,
          cwd: worktree.worktreePath,
          tools: ["ToolSearch"],
          toolRedactions: workerTools.toolRedactions,
          dataAccess: workerAccess,
          allowedTools: [],
          disallowedTools: ["Read", "Write", "Edit", "Bash", "Glob", "Grep", "Task"],
          timeout: 2,
          branchName: activeChange.branch,
          mcpServers: { clack: workerTools.mcpServer },
          onEvent,
          abortController,
          onHandle: captureHandle,
        });

        // Check if close succeeded by reading session state
        const updatedSession = await deps.getSession(session.sessionId);
        if (!updatedSession?.activeChange || updatedSession.activeChange.status === "completed") {
          return {
            success: true,
            summary: "PR closed",
          };
        }

        if (isShutdownInterrupted(result.success, activeChange, lastHandle)) {
          return buildInterruptedResult(deps, session.sessionId, result.error, "pr_created");
        }
        const cancelledClose = buildCancelledResult(
          activeChange,
          deps,
          session.sessionId,
          result.error,
          "Close cancelled",
        );
        if (cancelledClose) return cancelledClose;
        return {
          success: false,
          error: result.error ?? "Close failed",
        };
      }

      case "continue": {
        if (!repo) {
          return { success: false, error: `Repository ${activeChange.repo} not found` };
        }

        // Read the persisted state BEFORE the status transition — flipping to
        // `executing` overwrites the phase/lastMessage the resume context needs.
        const prevState = await deps.readSessionState(activeChange.branch);
        const resumeContext = prevState
          ? [
              `A previous session on this change failed in "${prevState.phase}" phase.`,
              `Last message: "${prevState.lastMessage}".`,
              "Continue the work from where it left off.",
            ].join(" ")
          : [
              "A previous session on this change failed and left no state.",
              "The workspace may have partial changes. Continue the work.",
            ].join(" ");

        deps.updateActiveChangeStatus(session.sessionId, "executing", "Continuing after failure");

        const worker = poolWorkerForChange(activeChange, deps.pool);
        if (worker && deps.pool.refreshSetup) {
          try {
            await deps.pool.refreshSetup(worker, repo);
          } catch (err) {
            deps.updateActiveChangeStatus(session.sessionId, "failed");
            return { success: false, error: `Workspace setup failed: ${errorMessage(err)}` };
          }
        }

        const result = await deps.executeChange({
          plan: {
            branchName: activeChange.branch,
            description: activeChange.description,
            targetRepo: activeChange.repo,
          },
          worktree,
          request: followUpRequest(
            session,
            actorId,
            requesterRecord,
            firstUserMessage(session).text,
          ),
          sessionId: session.sessionId,
          onEvent,
          sdkSessionId: activeChange.sdkSessionId,
          abortController,
          onHandle: captureHandle,
          resumeContext,
        });
        return settleRecoveryResult(
          deps,
          session.sessionId,
          activeChange,
          result,
          isShutdownInterrupted(result.success, activeChange, lastHandle),
        );
      }

      case "restart": {
        if (!repo) {
          return { success: false, error: `Repository ${activeChange.repo} not found` };
        }
        const worker = poolWorkerForChange(activeChange, deps.pool);
        if (!worker) {
          return { success: false, error: "No workspace is bound to this change to reset." };
        }

        deps.updateActiveChangeStatus(session.sessionId, "executing", "Starting over from scratch");

        try {
          await deps.forceResetBranch(worker, repo, activeChange.branch);
          if (deps.pool.refreshSetup) {
            await deps.pool.refreshSetup(worker, repo);
          }
        } catch (err) {
          deps.updateActiveChangeStatus(session.sessionId, "failed");
          return { success: false, error: `Failed to reset workspace: ${errorMessage(err)}` };
        }

        // Fresh run: the prior SDK session's context describes the scrapped attempt.
        activeChange.sdkSessionId = undefined;

        const result = await deps.executeChange({
          plan: {
            branchName: activeChange.branch,
            description: activeChange.description,
            targetRepo: activeChange.repo,
          },
          worktree,
          request: followUpRequest(
            session,
            actorId,
            requesterRecord,
            firstUserMessage(session).text,
          ),
          sessionId: session.sessionId,
          onEvent,
          abortController,
          onHandle: captureHandle,
        });
        return settleRecoveryResult(
          deps,
          session.sessionId,
          activeChange,
          result,
          isShutdownInterrupted(result.success, activeChange, lastHandle),
        );
      }
    }
  } finally {
    activeChange.handle = undefined;
    activeChange.lastActivityAt = new Date();
  }
}
