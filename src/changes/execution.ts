import { clackSession } from "../claude/query.js";
import { existsSync, readFileSync } from "node:fs";
import { simpleGit } from "simple-git";
import {
  getConfig,
  findRepoByName,
  getClaudeConfigDir,
  getConfigurationDir,
  getDataDir,
  getWorkerSettingsPath,
  type Config,
} from "../config.js";
import { t } from "../i18n/t.js";
import {
  buildTesterCorrectivePrompt,
  buildTesterSystemPrompt,
  buildTesterUserPrompt,
} from "../tester/prompt.js";
import { teardownAppProcess } from "../tester/processTeardown.js";
import { buildPlaywrightMcpServerConfig } from "../tester/sidecar.js";
import type { StartedService } from "../tester/services.js";
import type { TesterDataSetup } from "../tester/baseline/types.js";
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { errorMessage } from "../errors.js";
import { resolveInstructionFile } from "../instructions.js";
import { logger } from "../logger.js";
import { setTokenFreeRemote } from "../repositories.js";
import type { WorktreeInfo } from "../worktrees.js";
import type { ChangePlan, ChangeRequest, ExecutionResult } from "./types.js";
import type { SpinoffIntentData } from "./spinoff.js";
import { appendExecutionLog } from "./persistence.js";
import { appendWorkerSkillsCatalog } from "./workerSkillsCatalog.js";
import { MONITOR_WAITING_GUIDANCE } from "./monitorGuidance.js";
import {
  loadSetupNotes,
  buildSetupMemoryPromptSections,
  setupEntryWasRewritten,
  setupNotesLogLine,
} from "../memory/setupMemory.js";
import { buildWorkerBashGuardHook } from "./workerBashGuard.js";
import {
  bashAllowedDataPaths,
  testerDataAccess,
  workerDataAccess,
  type DataAccess,
} from "../agentSandbox/credentialGuard.js";
import { basename, join } from "node:path";
import { getSecureDirSync } from "../secureDir.js";
import { executionLogRunId, getActiveChange, noteTesterRunActivity } from "./activeState.js";
import {
  detectPlatformError,
  platformLimitMessage,
  type PlatformLimitInfo,
} from "../claude/messageParser.js";
import { ClaudeMessageParser } from "../claude/messageParser.js";
import type { SessionUsage } from "../claude/usage.js";
import type { ToolRedaction } from "../tools/types.js";
import { addSessionUsage } from "../sessions.js";
import { detectRuntime } from "../claude/utilities.js";
import { buildWorkerContext } from "../tools/context.js";
import { isCodeChannel } from "../codeChannels/registry.js";
import { getUserRecord } from "../userRegistry.js";
import { buildClackTools } from "../tools/server.js";
import { discoverEagerSkillPlugins } from "../skillPlugins.js";
import type { StreamEvent } from "../streaming/types.js";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import { truncate } from "../text.js";
import { prepareRepoServices } from "../repoServices/prepare.js";
import type { RepoServiceStatus } from "../repoServices/lifecycle.js";
import {
  buildRepoServicesPromptSection,
  renderRepoServicesEnv,
} from "../repoServices/runContext.js";

export interface RunClaudeDeps {
  clackSession: typeof clackSession;
  getConfig: typeof getConfig;
}

export const defaultRunClaudeDeps: RunClaudeDeps = {
  clackSession,
  getConfig,
};

/** Built-in tools of an implement-kind worker run, before `additionalAllowedTools`. */
export const WORKER_BUILT_IN_TOOLS: readonly string[] = [
  "Read",
  "Glob",
  "Grep",
  "Write",
  "Edit",
  "Bash",
  "Monitor",
  "ToolSearch",
];

export const TESTER_BUILT_IN_TOOLS: readonly string[] = [
  "Read",
  "Glob",
  "Grep",
  "Bash",
  "Monitor",
  "ToolSearch",
];

export const TESTER_DISALLOWED_TOOLS: readonly string[] = ["Task", "TaskOutput", "Write", "Edit"];

/**
 * Run Claude via the Agent SDK with the given prompt and options
 */
export async function runClaude(options: {
  prompt: string;
  cwd: string;
  systemPrompt?: string;
  /** Built-in tools the run has (the SDK `tools` option); MCP tools go in `allowedTools`. */
  tools: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  mcpServers?: Record<string, McpServerConfig>;
  /** Declared redactions of the run's clack tools, applied to streamed tool events. */
  toolRedactions: ReadonlyMap<string, ToolRedaction>;
  /** What the run's file tools and Bash commands may reach in Clack's data directory. */
  dataAccess: DataAccess;
  timeout?: number;
  branchName?: string;
  /** Tester run id: the run's log lines go to that run's own log instead of the change's. */
  logRunId?: string;
  /** Fires on every SDK message the run receives. */
  onActivity?: () => void;
  onProgress?: (message: string) => void;
  onEvent?: (event: StreamEvent) => void | Promise<void>;
  resumeSessionId?: string;
  onSessionId?: (sessionId: string) => void;
  /** Forwarded to `clackSession` — fires when a resume falls back to a fresh session. */
  onResumeFallback?: () => void;
  /** External AbortController for cancellation support. If omitted, one is created internally. */
  abortController?: AbortController;
  /**
   * Receives the live `ClaudeRunHandle` once the run starts, before the first SDK message.
   * Workflow callers use this to expose `sendUpdate` / `stop` to Slack handlers via the
   * active-runs registry. Fires synchronously after `clackSession` returns.
   */
  onHandle?: (handle: ClaudeRunHandle) => void;
  /** Extra non-credential env for the run, e.g. repo service endpoints. */
  env?: Record<string, string>;
  /** Dependencies for testing — leave unset in production. */
  _deps?: RunClaudeDeps;
}): Promise<{
  success: boolean;
  text: string;
  error?: string;
  /** Set when the failure is a Claude platform usage limit rather than a crash. */
  platformLimit?: PlatformLimitInfo;
  lastMessage?: string;
  usage?: SessionUsage;
}> {
  // Validate prompt early - catch empty prompts with a clear error
  if (!options.prompt || options.prompt.trim().length === 0) {
    return {
      success: false,
      text: "",
      error: "Cannot run Claude with empty prompt",
    };
  }

  const deps = options._deps ?? defaultRunClaudeDeps;
  const config = deps.getConfig();
  const timeoutMs = (options.timeout ?? config.changesWorkflow?.timeoutMinutes ?? 10) * 60 * 1000;

  // Set git author to the bot name so commits are attributed to Clack, not the host user
  const botName = config.slackApp?.name ?? "Clack";
  const botEmail = `${botName.toLowerCase().replace(/\s+/g, "-")}[bot]@users.noreply.github.com`;

  // Conditional execution logger — no-op when there's no branch context
  const log = options.branchName
    ? (msg: string) => appendExecutionLog(options.branchName!, msg, options.logRunId)
    : undefined;

  logger.debug(
    `Running Claude in ${options.cwd}${options.branchName ? ` (worktree: ${options.branchName})` : ""}`,
  );
  log?.(`Running Claude via Agent SDK`);
  log?.(`Working directory: ${options.cwd}`);
  log?.(`Prompt length: ${options.prompt.length} chars`);
  log?.(`Timeout: ${timeoutMs / 60000} minutes`);

  // Heartbeat logging
  let lastOutputTime = Date.now();
  let outputReceived = false;
  const heartbeatInterval = setInterval(() => {
    const elapsed = Math.round((Date.now() - lastOutputTime) / 1000);
    log?.(
      !outputReceived
        ? `Still waiting for first output... (${elapsed}s since start)`
        : `Query still running... (${elapsed}s since last event)`,
    );
  }, 30000);

  let finalText = "";
  let lastProgressMessage = "";
  let resultSuccess = false;
  let resultError: string | undefined;
  const parser = new ClaudeMessageParser(options.onEvent, options.toolRedactions);

  // Optional operator-provided native settings.json — forwarded to the SDK to attach
  // external guardrails (PreToolUse command hooks, permissions.deny) without any
  // tool-specific code. Absolute path (worker cwd is a per-run worktree). Absent → omitted.
  const workerSettingsPath = getWorkerSettingsPath();
  const workerSettings = existsSync(workerSettingsPath) ? workerSettingsPath : undefined;
  if (workerSettings) log?.(`Loading worker settings from ${workerSettings}`);

  const run = deps.clackSession({
    prompt: options.prompt,
    resumeSessionId: options.resumeSessionId,
    onSessionId: options.onSessionId,
    onResumeFallback: options.onResumeFallback,
    dataAccess: options.dataAccess,
    options: {
      cwd: options.cwd,
      executable: detectRuntime(),
      model: config.claudeCode?.workerModel ?? config.claudeCode?.model,
      systemPrompt: options.systemPrompt,
      tools: options.tools,
      allowedTools: options.allowedTools,
      disallowedTools: options.disallowedTools,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      hooks: {
        PreToolUse: [
          buildWorkerBashGuardHook({
            credentialsDir: getSecureDirSync(),
            claudeConfigDir: getClaudeConfigDir(),
            dataDir: getDataDir(),
            allowedDataPaths: bashAllowedDataPaths(options.dataAccess),
          }),
        ],
      },
      plugins: discoverEagerSkillPlugins(),
      ...(workerSettings && { settings: workerSettings }),
      ...(options.mcpServers && {
        mcpServers: options.mcpServers as Record<string, McpServerConfig>,
      }),
      // Only the servers above: a worktree's own `.mcp.json` would otherwise start too, and an
      // unreachable one holds the run's start for the CLI's MCP timeout.
      strictMcpConfig: true,
      env: {
        ...options.env,
        GIT_AUTHOR_NAME: botName,
        GIT_AUTHOR_EMAIL: botEmail,
        GIT_COMMITTER_NAME: botName,
        GIT_COMMITTER_EMAIL: botEmail,
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
      },
    },
  });

  options.onHandle?.(run);

  // Timeout: stop the run when elapsed
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    void run.stop("timeout");
  }, timeoutMs);

  // Bridge: external AbortController triggers run.stop. Removed once all callers migrate.
  if (options.abortController) {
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

  try {
    for await (const message of run.messages) {
      lastOutputTime = Date.now();
      outputReceived = true;
      options.onActivity?.();

      const parsed = await parser.process(message);

      // Worker-specific: progress callbacks and execution log for tool uses
      for (const tool of parsed.toolUses) {
        lastProgressMessage = `Using ${tool.name}`;
        options.onProgress?.(lastProgressMessage);
        log?.(`Event: tool_use (${tool.name})`);
      }

      // Worker-specific: accumulate assistant text and log it
      if (parsed.assistantText) {
        finalText += parsed.assistantText + "\n";
        log?.(`Event: assistant text: ${truncate(parsed.assistantText.replace(/\n/g, " "), 200)}`);
      }

      // Record each result; the loop stops when the run says it should settle (a run that
      // called Monitor keeps reading past a result until the CLI reports it idle).
      if (message.type === "result" && parser.result) {
        resultSuccess = parser.result.success;
        resultError = parser.result.success ? undefined : parser.result.error;
        if (parser.result.success && parser.result.text) {
          finalText = parser.result.text;
        }
        log?.(
          `Event: result (subtype: ${"subtype" in message ? String(message.subtype) : "unknown"})`,
        );
      } else if (message.type === "system" && "subtype" in message && message.subtype === "init") {
        const sessionId =
          "session_id" in message ? String(message.session_id).substring(0, 8) : "unknown";
        log?.(`Event: init (session: ${sessionId}...)`);
      } else if (
        message.type !== "tool_progress" &&
        message.type !== "assistant" &&
        message.type !== "user" &&
        !(
          message.type === "system" &&
          "subtype" in message &&
          message.subtype === "thinking_tokens"
        )
      ) {
        const subtype = "subtype" in message ? message.subtype : undefined;
        log?.(`Event: ${message.type}${subtype ? ":" + subtype : ""}`);
      }

      if (run.shouldSettle(message)) break;
    }
  } catch (error) {
    clearTimeout(timeoutId);
    clearInterval(heartbeatInterval);

    const isAbortError = error instanceof Error && error.name === "AbortError";
    const isSignalAbort =
      run.abortController.signal.aborted &&
      error instanceof Error &&
      /aborted/i.test(error.message);

    // Settle the handle so its futureResponse resolves and any registry slot is freed.
    run.fail(error instanceof Error ? error : String(error));

    if (isAbortError || isSignalAbort) {
      if (timedOut) {
        log?.(`Timeout: Execution timed out after ${timeoutMs / 60000} minutes`);
        return {
          success: false,
          text: finalText.trim(),
          error: `Execution timed out after ${timeoutMs / 60000} minutes`,
          lastMessage: lastProgressMessage,
        };
      }
      log?.("Cancelled: Execution was cancelled by user");
      return {
        success: false,
        text: finalText.trim(),
        error: "Execution cancelled",
        lastMessage: lastProgressMessage,
      };
    }

    log?.(`SDK error: ${errorMessage(error)}`);
    return {
      success: false,
      text: finalText.trim(),
      error: `Agent SDK error: ${errorMessage(error)}`,
      lastMessage: lastProgressMessage,
    };
  }

  clearTimeout(timeoutId);
  clearInterval(heartbeatInterval);

  // Check for platform errors masquerading as successful responses. The structured
  // rate_limit_event (exact resetsAt) wins over text-based detection. Resolved before
  // settling so the run doesn't settle as a success when the turn actually hit a limit.
  const platformLimit =
    parser.platformLimit ??
    detectPlatformError(finalText) ??
    detectPlatformError(parser.lastAssistantText);
  const limitError = platformLimit ? platformLimitMessage(platformLimit) : undefined;

  // Settle the run so the input stream closes cleanly and any registry slot is freed.
  run.settle({
    success: resultSuccess && !platformLimit,
    answer: finalText.trim(),
    ...(limitError ? { error: limitError } : resultError && { error: resultError }),
  });

  if (platformLimit && limitError) {
    logger.warn(`Platform error detected in worker: ${limitError}`);
    log?.(`Platform error: ${limitError}`);
    return {
      success: false,
      text: finalText.trim(),
      error: limitError,
      platformLimit,
      lastMessage: lastProgressMessage,
      usage: parser.result?.usage,
    };
  }

  log?.(`Query completed (success: ${resultSuccess}, text: ${finalText.trim().length} chars)`);

  return {
    success: resultSuccess,
    text: finalText.trim(),
    error: resultError,
    lastMessage: lastProgressMessage,
    usage: parser.result?.usage,
  };
}

/**
 * Run Claude in a worktree context with a token-free `origin` remote.
 * All Claude invocations targeting a worktree MUST use this instead of runClaude() directly.
 */
export async function runClaudeInWorktree(
  repoName: string,
  options: Parameters<typeof runClaude>[0],
): Promise<Awaited<ReturnType<typeof runClaude>>> {
  const config = getConfig();
  const repo = findRepoByName(repoName, config);
  if (repo) {
    await setTokenFreeRemote(options.cwd, repo.url);
  }
  return runClaude(options);
}

// ============================================================================
// Execution Phase
// ============================================================================

/** Built-in Claude Code tools are PascalCase; MCP and Clack tools are snake_case or `mcp__…`. */
function isBuiltInToolName(name: string): boolean {
  return /^[A-Z][A-Za-z]*$/.test(name);
}

const EXECUTION_SYSTEM_PROMPT = `You are an autonomous code change agent. Your job is to implement the requested changes.

Instructions:
1. Analyze the codebase to understand the context
2. Implement the requested changes
3. Before committing, run quality checks:
   - Look for test/lint/format commands in package.json scripts, Makefile, or CI config
   - Run any available test suite (e.g. npm test, yarn test, make test)
   - Run any available linter (e.g. npm run lint, yarn lint)
   - Run any available formatter (e.g. npm run format, yarn format)
   - If tests fail, fix the failures before proceeding — do not commit broken code
4. Commit your changes with a descriptive commit message
5. Push the branch using the git_push tool (after a rebase that diverged from the remote, call git_push with force=true to force-push with lease)
6. Create or update the pull request using the ensure_pr tool
7. Verify CI using the await_ci tool. Only sign off as successful when it returns "passed". On "failed", surface the failing checks and fix them (then push and await_ci again) or report the failure via report_status. On "timed_out" or "pending", report via report_status that CI did not conclusively pass — do NOT claim success
8. Report your final status using the report_status tool

${MONITOR_WAITING_GUIDANCE}

On starting this task, call the remember tool to tag your work in Clack's memory: id "worker:<branch>" (re-key to "pr:<number>" once a PR exists), what = a one-line description of the change, why = the requesting context, and staleAfter.date roughly 30 days out. This makes in-flight work visible in memory; do it once at the start.

Important:
- Make minimal, focused changes
- Follow existing code patterns and conventions
- Do not make changes outside the scope of the request
- If a self-contained slice of your work clearly belongs in its OWN pull request — e.g. an unrelated refactor surfaced while you worked, or a reviewer asked you to split it out — use the propose_spinoff tool to carve just that slice into a separate sibling change. Never spin off the whole change (that is just this PR), and keep the remaining work in this PR as normal.
- If you encounter issues, report them via report_status
- When the request needs no code change (a question, or work that is already done or needs a person's decision), call reply_without_changes with your answer instead of ending without a commit.
- Never run \`git push\` directly via Bash — it is blocked in worker mode. Always push with the git_push tool, which enforces the protected-branch and force-with-lease rules
- To update remote refs (before a rebase, or to compare with the base branch), call the git_fetch tool — raw \`git fetch\` in the shell has no credentials
- If git_push fails, report the error via report_status — do not retry unless you can fix the issue
- For the PR title, use a concise description (max 72 chars) — do NOT put "Requested by" or the requester's name in the title. The title should capture what the PR FULLY does as a whole, not just the latest edit. When ensure_pr updates an EXISTING PR, keep its current title unless the PR's overall purpose actually changed — a follow-up commit that refines or extends the same work should reuse the existing title; only rewrite it when the scope has genuinely shifted (pass the existing title through unchanged in that case)
- For the PR summary, describe what was changed and why. If the prompt provides a "Requested by:" line, include it verbatim at the top of the PR body (never in the title)`;

const REVIEWER_RESOLUTION_GUIDANCE = `

PR REVIEWERS (enabled for this workspace):
When you call ensure_pr, pass a \`reviewers\` array of GitHub logins chosen by your judgement, using only logins you were given (in this prompt, the request, or the conversation). Never guess a login from a person's name. A person whose login you don't know is left out.
The PR author is excluded automatically; don't add them.
If no reviewer can be resolved, still create the PR — ensure_pr surfaces a non-fatal warning and the PR is created regardless.`;

/**
 * Execute the change in the worktree
 */
export interface ExecuteChangeOptions {
  plan: ChangePlan;
  worktree: WorktreeInfo;
  request: ChangeRequest;
  sessionId: string;
  resumeContext?: string;
  onEvent?: (event: StreamEvent) => void | Promise<void>;
  sdkSessionId?: string;
  /** External AbortController for cancellation support */
  abortController?: AbortController;
  /**
   * Fires synchronously when the underlying Claude run is constructed. The workflow uses
   * this to record `activeChange.handle` so `cancel_worker_run` and Slack-side stop paths
   * can call `handle.stop(reason)` instead of touching the AbortController.
   */
  onHandle?: (handle: ClaudeRunHandle) => void;
  /** Tester runs only: services the workflow gate provisioned, advertised in the prompt. */
  testerServices?: StartedService[];
  /** Tester runs only: the data mode and app env core's data step prepared. */
  testerDataSetup?: TesterDataSetup;
  /** Tester runs only: repo services the workflow ensured before acquisition. */
  repoServices?: RepoServiceStatus[];
}

/** Env and prompt section for the run's repo services; empty when the repository declares none. */
function repoServicesForRun(
  statuses: RepoServiceStatus[] | null | undefined,
  worktreePath: string,
): { env: Record<string, string>; promptSection: string } {
  if (!statuses || statuses.length === 0) return { env: {}, promptSection: "" };
  const slot = basename(worktreePath);
  return {
    env: renderRepoServicesEnv(statuses, slot),
    promptSection: buildRepoServicesPromptSection(statuses, slot),
  };
}

export async function executeChange(opts: ExecuteChangeOptions): Promise<ExecutionResult> {
  const {
    plan,
    worktree,
    request,
    sessionId,
    resumeContext,
    onEvent,
    sdkSessionId,
    abortController,
    onHandle,
  } = opts;
  const config = getConfig();

  if (plan.kind === "test") {
    return executeTest(opts, config);
  }

  // Build the allowed tools list
  const additionalTools = config.changesWorkflow?.additionalAllowedTools ?? [];
  const allowedTools = [...WORKER_BUILT_IN_TOOLS, ...additionalTools];
  const tools = [...WORKER_BUILT_IN_TOOLS, ...additionalTools.filter(isBuiltInToolName)];

  // Always disallow Task/TaskOutput to prevent sub-agents
  const disallowedTools = ["Task", "TaskOutput"];

  let systemPrompt = EXECUTION_SYSTEM_PROMPT;

  // Append repo-specific changes instructions if available
  const changesInstructionsFile = resolveInstructionFile(
    `${worktree.repoName}/changes_instructions.md`,
  );
  if (changesInstructionsFile) {
    try {
      const changesInstructions = readFileSync(changesInstructionsFile, "utf-8");
      if (changesInstructions.trim()) {
        systemPrompt += `\n\nRepository-Specific Instructions:\n${changesInstructions}`;
      }
    } catch {
      logger.warn(`Failed to read changes instructions at ${changesInstructionsFile}`);
    }
  }

  // Append the WORKER SKILLS catalog when any worker skill resolves for this repo. Absent
  // skills leave the prompt unchanged.
  systemPrompt = appendWorkerSkillsCatalog(systemPrompt, worktree.repoName);

  // Learned setup notes (advisory, from previous runs) + the directive to maintain them.
  // A missing entry is the normal cold-run path — only the directive is injected then.
  const setupNotes = await loadSetupNotes("worker", worktree.repoName);
  appendExecutionLog(plan.branchName, setupNotesLogLine(setupNotes));
  systemPrompt += buildSetupMemoryPromptSections(
    "worker",
    worktree.repoName,
    setupNotes?.notes ?? null,
  );

  if (config.changesWorkflow?.requirePRReviewers) {
    systemPrompt += REVIEWER_RESOLUTION_GUIDANCE;
  }

  const repoServices = await prepareRepoServices(worktree.repoName, sessionId);
  if (repoServices) {
    appendExecutionLog(
      plan.branchName,
      `Repo services: ${repoServices
        .map((s) =>
          s.ready
            ? `${s.name} ready at ${s.host}:${s.port}`
            : `${s.name} unavailable (${s.reason})`,
        )
        .join(", ")}`,
    );
  }
  const repoServicesSection = repoServicesForRun(repoServices, worktree.worktreePath);
  systemPrompt += repoServicesSection.promptSection;

  const requester = request.userDisplayName?.trim() || `Slack user ${request.userId}`;

  let prompt = `Implement this change:

Description: ${plan.description}

Original request: "${request.message}"

Requested by: ${requester}

Work in this branch: ${plan.branchName}`;

  if (plan.plan) {
    prompt += `

Detailed plan from the originating conversation (you do not have access to that conversation directly — treat this plan as authoritative for the user's intent, including any file lists, strategies, or trade-offs already agreed upon):
${plan.plan}`;
  }

  if (resumeContext) {
    prompt += `

${resumeContext}`;
  }

  prompt += `

Follow the workflow steps in the system prompt. Report your final status using the report_status tool.`;

  // Build worker tools for this execution
  const repo = findRepoByName(plan.targetRepo, config);
  const requesterRecord = await getUserRecord(request.userId);
  const workerCtx = buildWorkerContext({
    worktreePath: worktree.worktreePath,
    branchName: plan.branchName,
    repoName: worktree.repoName,
    repoUrl: repo?.url ?? "",
    channelId: request.channel,
    threadTs: request.threadTs ?? request.messageTs,
    sessionId,
    ...(request.silent && { silent: true }),
    ...((request.topLevelDelivery ?? isCodeChannel(request.channel)) && { topLevel: true }),
    config,
    requirePRReviewers: config.changesWorkflow?.requirePRReviewers ?? false,
    requestingUserGithubUsername: requesterRecord?.github?.username ?? null,
  });
  const workerTools = buildClackTools(workerCtx);

  // Snapshot HEAD and prUrl before the worker runs so we can detect "success but
  // no observable outcome" (the worker reports success but didn't commit AND
  // didn't create a PR). A resumed run that only pushes existing commits and
  // creates the PR is a real success even though HEAD doesn't move.
  const headBefore = await readBranchHead(worktree.worktreePath);
  const prUrlBefore = getActiveChange(sessionId)?.prUrl;

  let capturedSdkSessionId: string | undefined;
  const result = await runClaudeInWorktree(worktree.repoName, {
    prompt,
    cwd: worktree.worktreePath,
    systemPrompt,
    tools,
    allowedTools,
    disallowedTools,
    branchName: plan.branchName,
    mcpServers: { clack: workerTools.mcpServer },
    toolRedactions: workerTools.toolRedactions,
    dataAccess: workerDataAccess({ worktreePath: worktree.worktreePath, sessionId }),
    onEvent,
    abortController,
    ...(onHandle && { onHandle }),
    resumeSessionId: sdkSessionId,
    onSessionId: (id) => {
      capturedSdkSessionId = id;
    },
    ...(Object.keys(repoServicesSection.env).length > 0 && { env: repoServicesSection.env }),
  });

  // Fold this worker run's usage back onto the originating session so the durable session
  // record holds the session's TOTAL spend even after this worktree's PR closes and its
  // resumable record is cleaned up. Runs for success, failure, and no-op alike.
  if (result.usage) {
    await addSessionUsage(sessionId, result.usage);
  }

  if (!result.success) {
    return {
      success: false,
      error: result.error ?? "Execution failed",
      sdkSessionId: capturedSdkSessionId,
    };
  }

  const headAfter = await readBranchHead(worktree.worktreePath);
  const prUrlAfter = getActiveChange(sessionId)?.prUrl;
  const noNewCommits = !!headBefore && !!headAfter && headBefore === headAfter;
  const noNewPr = prUrlBefore === prUrlAfter;
  const stagedSpinoffs = drainStagedSpinoffs(workerTools);
  const reply = drainWorkerReply(workerTools);

  if (noNewCommits && noNewPr) {
    if (reply !== undefined) {
      appendExecutionLog(plan.branchName, "Worker replied without changes");
      return {
        success: true,
        reply,
        summary: reply,
        sdkSessionId: capturedSdkSessionId,
        ...(stagedSpinoffs.length > 0 && { stagedSpinoffs }),
        ...(workerCtx.pushState.pushed && { pushed: true }),
      };
    }
    // With the branch's PR already open, a run can rightly end without commits: it was asked
    // to check something, or it finished an earlier run that pushed and then stopped.
    if (!prUrlAfter) {
      appendExecutionLog(
        plan.branchName,
        "Worker reported success but no new commits or PR were made — treating as no-op",
      );
      return {
        success: false,
        error:
          "Worker completed without making any commits or creating a PR. See its status messages above for what it decided. Reply in the thread to ask it to actually implement the change.",
        sdkSessionId: capturedSdkSessionId,
      };
    }
    appendExecutionLog(plan.branchName, `Worker finished without changes; PR open: ${prUrlAfter}`);
  }

  return {
    success: true,
    summary: reply ?? "Changes implemented",
    ...(reply !== undefined && { reply }),
    sdkSessionId: capturedSdkSessionId,
    ...(stagedSpinoffs.length > 0 && { stagedSpinoffs }),
    ...(workerCtx.pushState.pushed && { pushed: true }),
  };
}

/**
 * Tester run: boot the app from the (already checked-out) PR branch, drive it via the
 * Playwright MCP sidecar, record, upload, and narrate. Differences from an implement run:
 * reduced-privilege toolbelt (kind: "test"), no authenticated-push-remote refresh (git
 * stays read-only — `runClaude` directly, not `runClaudeInWorktree`), the Playwright MCP
 * attached alongside the clack server, success judged by the run itself (no HEAD/PR
 * no-op check), and guaranteed app-process teardown on every exit path.
 */
async function executeTest(opts: ExecuteChangeOptions, config: Config): Promise<ExecutionResult> {
  const { plan, worktree, request, sessionId, onEvent, abortController, onHandle } = opts;

  const tester = config.tester;
  if (!tester?.enabled || !tester.sidecarUrl) {
    return { success: false, error: t("tester.not_enabled") };
  }

  const requester = request.userDisplayName?.trim() || `Slack user ${request.userId}`;
  const testerSetupNotes = await loadSetupNotes("tester", worktree.repoName);
  appendExecutionLog(
    plan.branchName,
    setupNotesLogLine(testerSetupNotes),
    executionLogRunId(sessionId),
  );
  const promptOpts = {
    description: plan.description,
    branchName: plan.branchName,
    repoName: worktree.repoName,
    requester,
    tester,
    learnedNotes: testerSetupNotes?.notes ?? null,
    services: opts.testerServices ?? [],
    ...(opts.testerDataSetup && { dataSetup: opts.testerDataSetup }),
  };

  const workerCtx = buildWorkerContext({
    worktreePath: worktree.worktreePath,
    branchName: plan.branchName,
    repoName: worktree.repoName,
    repoUrl: "",
    channelId: request.channel,
    threadTs: request.threadTs ?? request.messageTs,
    sessionId,
    kind: "test",
    ...((request.topLevelDelivery ?? false) && { topLevel: true }),
    config,
  });
  const testerTools = buildClackTools(workerCtx);

  // Deliverable tracking: a tester run must end having called record_and_upload,
  // upload_screenshots and/or report_status. Tool names arrive on the event stream as full
  // MCP names (mcp__clack__record_and_upload), so match on the trailing segment.
  let deliveredRecording = false;
  let deliveredScreenshots = false;
  let deliveredReport = false;
  const spyOnEvent = async (event: StreamEvent): Promise<void> => {
    if (event.type === "tool_start") {
      if (event.toolName.endsWith("record_and_upload")) deliveredRecording = true;
      if (event.toolName.endsWith("upload_screenshots")) deliveredScreenshots = true;
      if (event.toolName.endsWith("report_status")) deliveredReport = true;
    }
    await onEvent?.(event);
  };
  const delivered = () => deliveredRecording || deliveredScreenshots || deliveredReport;

  const repoServicesSection = repoServicesForRun(opts.repoServices, worktree.worktreePath);
  const hasRepoServicesEnv = Object.keys(repoServicesSection.env).length > 0;
  const systemPrompt = buildTesterSystemPrompt(promptOpts) + repoServicesSection.promptSection;
  const mcpServers = {
    clack: testerTools.mcpServer,
    playwright: buildPlaywrightMcpServerConfig(tester.sidecarUrl),
  };
  const allowedTools = [...TESTER_BUILT_IN_TOOLS];
  const disallowedTools = [...TESTER_DISALLOWED_TOOLS];

  let capturedSdkSessionId: string | undefined;
  try {
    const result = await runClaude({
      prompt: buildTesterUserPrompt(promptOpts),
      cwd: worktree.worktreePath,
      systemPrompt,
      tools: allowedTools,
      allowedTools,
      disallowedTools,
      branchName: plan.branchName,
      logRunId: executionLogRunId(sessionId),
      onActivity: () => noteTesterRunActivity(sessionId),
      mcpServers,
      toolRedactions: testerTools.toolRedactions,
      dataAccess: testerDataAccess({
        worktreePath: worktree.worktreePath,
        sessionId,
        recordingsDir: config.tester?.recordingsDir,
      }),
      onEvent: spyOnEvent,
      abortController,
      ...(onHandle && { onHandle }),
      onSessionId: (id) => {
        capturedSdkSessionId = id;
      },
      ...(hasRepoServicesEnv && { env: repoServicesSection.env }),
    });

    if (result.usage) {
      await addSessionUsage(sessionId, result.usage);
    }

    if (!result.success) {
      return {
        success: false,
        error: result.error ?? "Test run failed",
        sdkSessionId: capturedSdkSessionId,
      };
    }

    if (delivered()) {
      appendExecutionLog(plan.branchName, "Deliverable gate: passed", executionLogRunId(sessionId));
      return {
        success: true,
        summary: "Test run complete",
        sdkSessionId: capturedSdkSessionId,
      };
    }

    appendExecutionLog(
      plan.branchName,
      "Deliverable gate: tripped (run ended without record_and_upload, upload_screenshots or report_status)",
      executionLogRunId(sessionId),
    );

    if (capturedSdkSessionId) {
      const correctiveDelivered = await runCorrectiveResume({
        resumeSessionId: capturedSdkSessionId,
        plan,
        worktree,
        sessionId,
        config,
        systemPrompt,
        mcpServers,
        toolRedactions: testerTools.toolRedactions,
        allowedTools,
        disallowedTools,
        baselineSetupUpdatedAt: testerSetupNotes?.updatedAt ?? null,
        spyOnEvent,
        delivered,
        env: repoServicesSection.env,
      });
      if (correctiveDelivered) {
        appendExecutionLog(
          plan.branchName,
          "Corrective resume: delivered",
          executionLogRunId(sessionId),
        );
        return {
          success: true,
          summary: "Test run complete (after corrective resume)",
          sdkSessionId: capturedSdkSessionId,
        };
      }
      appendExecutionLog(
        plan.branchName,
        "Corrective resume: failed to deliver",
        executionLogRunId(sessionId),
      );
    } else {
      appendExecutionLog(
        plan.branchName,
        "Corrective resume: skipped (no SDK session id)",
        executionLogRunId(sessionId),
      );
    }

    return {
      success: false,
      error: t("tester.gate_failed"),
      sdkSessionId: capturedSdkSessionId,
    };
  } finally {
    try {
      await teardownAppProcess(worktree.worktreePath);
    } catch (teardownError) {
      logger.warn(`Tester app teardown failed: ${errorMessage(teardownError)}`);
    }
  }
}

interface CorrectiveResumeOptions {
  resumeSessionId: string;
  plan: ChangePlan;
  worktree: WorktreeInfo;
  sessionId: string;
  config: Config;
  systemPrompt: string;
  mcpServers: Record<string, McpServerConfig>;
  toolRedactions: ReadonlyMap<string, ToolRedaction>;
  allowedTools: string[];
  disallowedTools: string[];
  baselineSetupUpdatedAt: string | null;
  spyOnEvent: (event: StreamEvent) => Promise<void>;
  delivered: () => boolean;
  env: Record<string, string>;
}

/**
 * One corrective wrap-up turn on the same SDK session after a tripped deliverable gate.
 * The resumed session keeps the run's full context, so the prompt can also salvage the
 * setup-memory rewrite when the run never wrote one. A resume that falls back to a fresh
 * session is aborted immediately — the corrective prompt is meaningless without context.
 * Returns whether a deliverable tool was called during the resumed turn.
 */
async function runCorrectiveResume(opts: CorrectiveResumeOptions): Promise<boolean> {
  const includeSetupRewrite = !(await setupEntryWasRewritten(
    "tester",
    opts.worktree.repoName,
    opts.baselineSetupUpdatedAt,
  ));

  const correctiveAbort = new AbortController();
  let fellBack = false;
  const result = await runClaude({
    prompt: buildTesterCorrectivePrompt({
      repoName: opts.worktree.repoName,
      includeSetupRewrite,
    }),
    cwd: opts.worktree.worktreePath,
    systemPrompt: opts.systemPrompt,
    tools: opts.allowedTools,
    allowedTools: opts.allowedTools,
    disallowedTools: opts.disallowedTools,
    branchName: opts.plan.branchName,
    logRunId: executionLogRunId(opts.sessionId),
    mcpServers: opts.mcpServers,
    toolRedactions: opts.toolRedactions,
    dataAccess: testerDataAccess({
      worktreePath: opts.worktree.worktreePath,
      sessionId: opts.sessionId,
      recordingsDir: opts.config.tester?.recordingsDir,
    }),
    timeout: Math.min(
      CORRECTIVE_RESUME_TIMEOUT_MINUTES,
      opts.config.changesWorkflow?.timeoutMinutes ?? CORRECTIVE_RESUME_TIMEOUT_MINUTES,
    ),
    resumeSessionId: opts.resumeSessionId,
    onEvent: opts.spyOnEvent,
    abortController: correctiveAbort,
    ...(Object.keys(opts.env).length > 0 && { env: opts.env }),
    onResumeFallback: () => {
      fellBack = true;
      correctiveAbort.abort();
      appendExecutionLog(
        opts.plan.branchName,
        "Corrective resume: fell back to a fresh session — aborting the attempt",
        executionLogRunId(opts.sessionId),
      );
    },
  });

  if (result.usage) {
    await addSessionUsage(opts.sessionId, result.usage);
  }

  return !fellBack && opts.delivered();
}

const CORRECTIVE_RESUME_TIMEOUT_MINUTES = 15;

/**
 * Pull the spinoff slices a worker staged via `propose_spinoff` out of the worker tool
 * result, dropping the staging `type` tag so the orchestrator gets plain slice data.
 */
function drainStagedSpinoffs(workerTools: ReturnType<typeof buildClackTools>): SpinoffIntentData[] {
  const spinoffs: SpinoffIntentData[] = [];
  for (const intent of workerTools.getStagedIntents().values()) {
    if (intent.type === "spinoff") {
      const { type: _type, ...data } = intent;
      spinoffs.push(data);
    }
  }
  return spinoffs;
}

/** The answer a worker staged via `reply_without_changes`; the last call wins. */
function drainWorkerReply(workerTools: ReturnType<typeof buildClackTools>): string | undefined {
  let reply: string | undefined;
  for (const intent of workerTools.getStagedIntents().values()) {
    if (intent.type === "worker_reply") reply = intent.message;
  }
  return reply;
}

async function readBranchHead(worktreePath: string): Promise<string | undefined> {
  try {
    const git = simpleGit(worktreePath);
    return (await git.revparse(["HEAD"])).trim();
  } catch (err) {
    logger.warn(`Could not read HEAD of ${worktreePath}: ${errorMessage(err)}`);
    return undefined;
  }
}

/**
 * Run worktree setup instructions after creating a fresh worktree.
 * Resolves `{repoName}/worktree_setup_instructions.md` via the two-tier chain
 * and runs a short Claude invocation to execute the setup steps.
 * Non-fatal: logs a warning on failure and continues.
 */
export async function runWorktreeSetup(
  repoName: string,
  worktreePath: string,
  branchName?: string,
  onEvent?: (event: StreamEvent) => void | Promise<void>,
): Promise<void> {
  const setupPath = resolveInstructionFile(`${repoName}/worktree_setup_instructions.md`);
  if (!setupPath) {
    return;
  }

  let setupInstructions: string;
  try {
    setupInstructions = readFileSync(setupPath, "utf-8");
  } catch {
    logger.warn(`Failed to read worktree setup instructions at ${setupPath}`);
    return;
  }

  if (!setupInstructions.trim()) {
    return;
  }

  logger.info(`Running worktree setup for ${repoName}${branchName ? ` (${branchName})` : ""}...`);
  if (branchName) {
    appendExecutionLog(branchName, `Running worktree setup instructions from ${setupPath}`);
  }

  const result = await runClaudeInWorktree(repoName, {
    toolRedactions: new Map(),
    dataAccess: workerDataAccess({
      worktreePath,
      extraReadable: [join(getConfigurationDir(), repoName)],
    }),
    prompt: setupInstructions,
    cwd: worktreePath,
    systemPrompt: [
      "You are setting up a development workspace.",
      "Follow the instructions EXACTLY and LITERALLY. Do not skip, reorder, or improvise any steps.",
      "When the instructions say to read a file, use the Read tool to read it, then follow its content.",
      "Do not guess what setup commands to run — only run what the instructions explicitly tell you to.",
      "Do not ask questions — just execute the steps.",
    ].join(" "),
    tools: ["Bash", "Write", "Edit", "Read", "ToolSearch"],
    allowedTools: ["Bash", "Write", "Edit", "Read", "ToolSearch"],
    disallowedTools: ["Task", "TaskOutput", "Glob", "Grep"],
    branchName,
    onEvent,
  });

  if (!result.success) {
    logger.warn(
      `Worktree setup failed for ${repoName}${branchName ? ` (${branchName})` : ""}: ${result.error}`,
    );
    if (branchName) {
      appendExecutionLog(branchName, `Worktree setup failed: ${result.error}`);
    }
  } else {
    logger.info(`Worktree setup completed for ${repoName}${branchName ? ` (${branchName})` : ""}`);
    if (branchName) {
      appendExecutionLog(branchName, "Worktree setup completed successfully");
    }
  }
}

/**
 * Run the per-repo install step (e.g., `pnpm install --frozen-lockfile`) in an
 * existing worker just before work starts on a new branch. Reads
 * `{repoName}/worktree_install_instructions.md` via the two-tier instructions
 * chain. Idempotent and skipped silently when no file is configured.
 *
 * Distinct from `runWorktreeSetup` (heavy initial provisioning — runs once per
 * worker). This install hook is light and runs on every branch switch.
 */
export async function runWorktreeInstall(
  repoName: string,
  worktreePath: string,
  branchName?: string,
  onEvent?: (event: StreamEvent) => void | Promise<void>,
): Promise<void> {
  const installPath = resolveInstructionFile(`${repoName}/worktree_install_instructions.md`);
  if (!installPath) return;

  let instructions: string;
  try {
    instructions = readFileSync(installPath, "utf-8");
  } catch {
    logger.warn(`Failed to read worktree install instructions at ${installPath}`);
    return;
  }
  if (!instructions.trim()) return;

  logger.info(`Running worktree install for ${repoName}${branchName ? ` (${branchName})` : ""}...`);
  if (branchName) {
    appendExecutionLog(branchName, `Running install step from ${installPath}`);
  }

  const result = await runClaudeInWorktree(repoName, {
    toolRedactions: new Map(),
    dataAccess: workerDataAccess({ worktreePath }),
    prompt: instructions,
    cwd: worktreePath,
    systemPrompt: [
      "You are running dependency install for a workspace that just switched branches.",
      "Follow the instructions EXACTLY. Do not modify ports, .env, or other configuration.",
      "Do not run heavy setup steps that were already done — only the install step.",
      "Do not ask questions — just execute.",
    ].join(" "),
    tools: ["Bash", "Read"],
    allowedTools: ["Bash", "Read"],
    disallowedTools: ["Task", "TaskOutput", "Write", "Edit", "Glob", "Grep"],
    branchName,
    onEvent,
  });

  if (!result.success) {
    logger.warn(
      `Worktree install failed for ${repoName}${branchName ? ` (${branchName})` : ""}: ${result.error}`,
    );
    if (branchName) {
      appendExecutionLog(branchName, `Install step failed: ${result.error}`);
    }
    return;
  }
  if (branchName) {
    appendExecutionLog(branchName, "Install step completed");
  }
}
