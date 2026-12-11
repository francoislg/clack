/**
 * Wrappers around the Claude Agent SDK `query()` function.
 *
 * All call sites MUST use `clackQuery` or `clackSession` — never import
 * `query` directly from `@anthropic-ai/claude-agent-sdk`.
 * Warm spares are started only through `prewarmSpare`, which applies the same sandbox.
 *
 * - `clackQuery`   — fire-and-forget, no session persistence, string-prompt mode
 * - `clackSession` — persisted, resumable, streaming-input mode; returns a
 *                    `ClaudeRunDriver` so callers can `sendUpdate`/`stop` mid-run.
 *
 * Both force `verbatimPrompts: true`: prompts carry Slack text other people typed, and
 * without it the CLI expands `@path` mentions into file contents (any file the process can
 * read, credentials included) and dispatches leading `/commands`.
 *
 * Both also sandbox every run (`withAgentSandbox`): the credential guard is installed as the
 * first `PreToolUse` matcher, and the CLI environment is built from the agent allowlist, with
 * the caller's `options.env` treated as extras on top of it.
 *
 * Both also set a session title (`DEFAULT_SESSION_TITLE` unless the caller passes one), so the
 * CLI makes no model call to generate one.
 */
import {
  prewarm as _prewarm,
  query as _query,
  type ClaimOptions,
  type Options,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
  type SpareProcess,
} from "@anthropic-ai/claude-agent-sdk";
import { buildAgentEnv, createBashEnvStripHook } from "../agentSandbox/agentEnv.js";
import { isCommandTool } from "../agentSandbox/commandTools.js";
import {
  createCredentialGuard,
  FILE_FREE_TOOLS,
  defaultDataAccess,
  GUARDED_FILE_TOOLS,
  type DataAccess,
} from "../agentSandbox/credentialGuard.js";
import { isWorkerBashGuard } from "../changes/workerBashGuard.js";
import { logger } from "../logger.js";
import { createScrubbingLineLogger } from "../scrubbingLineLogger.js";
import { getSecureDirSync, getSidecarSecretsDir } from "../secureDir.js";
import { withTimeout } from "../errors.js";
import { getClaudeConfigDir, getDataDir } from "../config.js";
import { isResumeMissingError } from "./messageParser.js";
import { createPushableAsyncIterable, type PushableAsyncIterable } from "./pushableIterable.js";
import { createMonitorTracker } from "./monitorTracker.js";
import { createRunHandle, type ClaudeRunDriver } from "./runHandle.js";

/** Session title used when the caller gives none; any set title skips the CLI's title model call. */
const DEFAULT_SESSION_TITLE = "clack";

// ---------------------------------------------------------------------------
// Dependency injection
// ---------------------------------------------------------------------------

export interface QueryDeps {
  /**
   * The SDK's `query()` returns a `Query` (which extends `AsyncGenerator<SDKMessage>`).
   * We type the return as `Query` rather than `AsyncIterable<SDKMessage>` so wrappers
   * can access control methods like `setMcpServers()` — needed by `attach_integration`
   * for mid-session MCP attachment.
   */
  query: (...args: Parameters<typeof _query>) => Query;
}

export const defaultQueryDeps: QueryDeps = {
  query: _query,
};

/* -------------------------------------------------------------------------- */
/*  Agent sandbox                                                             */
/* -------------------------------------------------------------------------- */

/**
 * SDK options with an explicit built-in tool list. Runs use `bypassPermissions`, under which
 * `allowedTools` restricts nothing: `tools` is what decides which built-ins the run has.
 */
export type SandboxedOptions = Omit<Options, "tools"> & { tools: string[] };

/**
 * Throws when `tools` names a built-in the credential guard neither inspects nor lists as
 * file-free, or enables `Bash` or `Monitor` without the worker bash guard among the PreToolUse
 * hooks.
 */
function assertSandboxedTools(options: Pick<SandboxedOptions, "tools" | "hooks">): void {
  const known = new Set<string>([...GUARDED_FILE_TOOLS, ...Object.keys(FILE_FREE_TOOLS)]);
  const unknown = options.tools.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `Built-in tools not covered by the agent sandbox: ${unknown.join(", ")}. Add them to GUARDED_FILE_TOOLS or FILE_FREE_TOOLS (src/agentSandbox/credentialGuard.ts).`,
    );
  }
  const commandTools = options.tools.filter(isCommandTool);
  if (
    commandTools.length > 0 &&
    !(options.hooks?.PreToolUse ?? []).some((matcher) => isWorkerBashGuard(matcher))
  ) {
    throw new Error(
      `${commandTools.join(" and ")} ${commandTools.length > 1 ? "are" : "is"} enabled without the worker bash guard (buildWorkerBashGuardHook) in the PreToolUse hooks.`,
    );
  }
}

/**
 * The `hooks` and `env` every SDK run gets: the credential guard runs before any
 * caller-supplied `PreToolUse` matcher (other hook events pass through unchanged), a run with
 * `Bash` or `Monitor` gets the env strip (`createBashEnvStripHook`) after the caller's matchers, and the
 * environment is the allowlisted agent env with the caller's `env` merged in as extras.
 * The guard limits the file tools inside Clack's data directory to `access()`.
 * Validates the run's `tools` first (`assertSandboxedTools`).
 */
function withAgentSandbox(
  options: Pick<SandboxedOptions, "tools" | "hooks" | "env">,
  access: () => DataAccess,
): Required<Pick<Options, "hooks" | "env">> {
  assertSandboxedTools(options);
  const guard = createCredentialGuard({
    protectedRoots: [getSecureDirSync(), getSidecarSecretsDir(), getClaudeConfigDir()],
    dataDir: getDataDir(),
    access,
  });
  return {
    hooks: {
      ...options.hooks,
      PreToolUse: [
        guard,
        ...(options.hooks?.PreToolUse ?? []),
        ...(options.tools.some(isCommandTool) ? [createBashEnvStripHook()] : []),
      ],
    },
    env: buildAgentEnv(options.env),
  };
}

/** A parked CLI process claimed for one run (see `src/claude/warmPool.ts`). */
export interface WarmSpare {
  /** The SDK spare process; claimed at most once. */
  readonly process: SpareProcess;
  /** The controller the spare was started with; the run's `stop()` aborts it. */
  readonly abortController: AbortController;
  /** Points the spare's stderr at the claiming run's `stderr` callback. */
  routeStderr(sink: (data: string) => void): void;
  /** Sets what the spare's file tools may open in Clack's data directory for the claiming run. */
  setDataAccess(access: DataAccess): void;
}

/**
 * Options to `prewarm()` a spare that can later serve a run started with `options`: the run's
 * options without the per-session ones (given at claim) and its MCP servers (attached after the
 * claim), sandboxed like every run.
 */
export function buildSpareOptions(
  options: SandboxedOptions,
  abortController: AbortController,
  stderr: (data: string) => void,
  access: () => DataAccess,
): Options {
  const {
    cwd: _cwd,
    model: _model,
    title: _title,
    mcpServers: _mcpServers,
    stderr: _stderr,
    resume: _resume,
    forkSession: _forkSession,
    continue: _continue,
    ...hostOptions
  } = options;
  return {
    ...hostOptions,
    ...withAgentSandbox(hostOptions, access),
    ...(options.permissionMode === "bypassPermissions" && {
      allowDangerouslySkipPermissions: true,
    }),
    verbatimPrompts: true,
    persistSession: true,
    abortController,
    stderr,
  };
}

/**
 * Start a parked CLI process that can later serve a run started with `options` (see
 * `buildSpareOptions`). Its stderr goes nowhere until a claiming run routes it.
 */
export async function prewarmSpare(
  options: SandboxedOptions,
  prewarm: typeof _prewarm = _prewarm,
): Promise<WarmSpare> {
  assertSandboxedTools(options);
  const abortController = new AbortController();
  let sink: (data: string) => void = () => {};
  let access = defaultDataAccess();
  const spareProcess = await prewarm({
    options: buildSpareOptions(
      options,
      abortController,
      (data) => sink(data),
      () => access,
    ),
  });
  return {
    process: spareProcess,
    abortController,
    routeStderr: (next) => {
      sink = next;
    },
    setDataAccess: (next) => {
      access = next;
    },
  };
}

/** How long a claim and the attach of the run's MCP servers may take before the run goes cold. */
export const CLAIM_TIMEOUT_MS = 15_000;

/** Closes a spare process, logging instead of throwing: closing one is best-effort cleanup. */
export function closeSpareQuietly(spare: SpareProcess): void {
  try {
    spare.close();
  } catch (error) {
    logger.warn(`Failed to close a warm spare: ${errorText(error)}`);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Resolves once the claim is settled: rejects with a "claim refused" error when the spare
 * refused it or died, and resolves on `option_not_applied`, since the session then already runs
 * without that option.
 */
async function awaitClaimSettled(spare: SpareProcess): Promise<void> {
  try {
    await spare.claimed;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("option_not_applied")) {
      logger.warn(`Warm spare claimed without an option: ${error.message}`);
      return;
    }
    throw new Error(`claim refused: ${errorText(error)}`);
  }
}

/** Attaches `servers` to a claimed spare's Query, rejecting with an "attach failure" error. */
async function attachMcpServers(
  query: Query,
  servers: NonNullable<Options["mcpServers"]>,
): Promise<void> {
  let errors: Record<string, string>;
  try {
    ({ errors } = await query.setMcpServers(servers));
  } catch (error) {
    throw new Error(`attach failure: ${errorText(error)}`);
  }
  const failed = Object.entries(errors);
  if (failed.length > 0) {
    throw new Error(
      `attach failure: ${failed.map(([name, error]) => `${name}: ${error}`).join(", ")}`,
    );
  }
}

/** Rejects with a "claim refused" error when `work` takes longer than `CLAIM_TIMEOUT_MS`. */
async function withinClaimTimeout<T>(work: Promise<T>): Promise<T> {
  return withTimeout(
    work,
    CLAIM_TIMEOUT_MS,
    `claim refused: not settled within ${CLAIM_TIMEOUT_MS} ms`,
  );
}

/** The per-session half of a run's options, given when a spare is claimed. */
function claimOptionsFrom(options: SandboxedOptions): ClaimOptions {
  const oauthToken = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  return {
    cwd: options.cwd ?? process.cwd(),
    ...(options.model !== undefined && { model: options.model }),
    ...(options.permissionMode !== undefined && { permissionMode: options.permissionMode }),
    title: options.title ?? DEFAULT_SESSION_TITLE,
    ...(typeof oauthToken === "string" &&
      oauthToken !== "" && { env: { CLAUDE_CODE_OAUTH_TOKEN: oauthToken } }),
  };
}

/* -------------------------------------------------------------------------- */
/*  clackQuery — ephemeral, no persistence                                    */
/* -------------------------------------------------------------------------- */

export function clackQuery(
  params: {
    prompt: string;
    options: Omit<SandboxedOptions, "persistSession" | "resume" | "continue">;
    /** What the run's file tools may open in Clack's data directory; `defaultDataAccess()` when absent. */
    dataAccess?: DataAccess;
    /** Called with the SDK `Query` right after it is created, before any message is yielded. */
    onQuery?: (query: Query) => void;
  },
  deps: QueryDeps = defaultQueryDeps,
): AsyncIterable<SDKMessage> {
  const dataAccess = params.dataAccess ?? defaultDataAccess();
  const stderrLog = createScrubbingLineLogger((line) => logger.warn(`[claude-stderr] ${line}`));
  const stream = deps.query({
    prompt: params.prompt,
    options: {
      ...params.options,
      ...withAgentSandbox(params.options, () => dataAccess),
      title: params.options.title ?? DEFAULT_SESSION_TITLE,
      verbatimPrompts: true,
      persistSession: false,
      stderr: (data) => stderrLog.write(data),
    },
  });
  params.onQuery?.(stream);
  return flushAfter(stream, stderrLog.flush);
}

/** Yields `stream` through, then runs `flush` however the iteration ends. */
async function* flushAfter(
  stream: AsyncIterable<SDKMessage>,
  flush: () => void,
): AsyncGenerator<SDKMessage> {
  try {
    yield* stream;
  } finally {
    flush();
  }
}

/* -------------------------------------------------------------------------- */
/*  clackSession — persisted & resumable, streaming-input mode                */
/* -------------------------------------------------------------------------- */

export interface ClackSessionParams {
  prompt: string;
  options: Omit<
    SandboxedOptions,
    "persistSession" | "resume" | "forkSession" | "continue" | "abortController"
  >;
  /** SDK session ID from a previous turn — passed as `resume` */
  resumeSessionId?: string;
  /** With `resumeSessionId`, branch a new SDK session from it instead of continuing it. */
  forkSession?: boolean;
  /** Called once the SDK emits the init message with the session ID */
  onSessionId?: (sessionId: string) => void;
  /**
   * Called with the SDK `Query` handle as soon as `deps.query(...)` returns, before any
   * message is yielded. Tools that need mid-session control (e.g. `attach_integration`
   * calling `setMcpServers`) read the Query via a holder populated by this callback.
   * Fires again on the resume-fallback path with the fresh Query.
   */
  onQuery?: (query: Query) => void | Promise<void>;
  /**
   * A cold start pushes no user message until `onQuery` settles. Ignored for a warm spare,
   * whose input is always held.
   */
  holdInputUntilQueryReady?: boolean;
  /**
   * Optional terminal hook — fires exactly once when the run settles or stops. The
   * active-runs registry uses this to deregister the handle.
   */
  onTerminal?: () => void;
  /**
   * Fires when a `resumeSessionId` run falls back to a fresh session (the backend has no
   * record of the session, or the resume attempt threw). The fresh session starts from
   * `fallbackPrompt` (or the prompt) WITHOUT the original conversation — callers whose
   * prompt only makes sense against that conversation use this to abort. Must be
   * synchronous — it is not awaited, and a rejected promise would go unobserved.
   */
  onResumeFallback?: () => void;
  /** The initial prompt to use when the resume fallback starts a fresh session; defaults to `prompt`. */
  fallbackPrompt?: string;
  /**
   * A claimed warm spare to run on instead of spawning a CLI process. Only for a fresh
   * conversation: combined with `resumeSessionId` or `forkSession`, the call throws.
   */
  spare?: WarmSpare;
  /** What the run's file tools may open in Clack's data directory; `defaultDataAccess()` when absent. */
  dataAccess?: DataAccess;
}

/**
 * What `clackSession` returns: a `ClaudeRunDriver` (control surface + settle/fail) plus
 * an SDK message stream the consumer iterates. Callers that only need the public handle
 * (Slack handlers) upcast to `ClaudeRunHandle`.
 */
export interface ClackSessionRun extends ClaudeRunDriver {
  /** SDK message stream — the consumer's for-await loop drives this. */
  readonly messages: AsyncIterable<SDKMessage>;
}

function makeUserMessage(text: string): SDKUserMessage {
  return {
    type: "user",
    session_id: "",
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [{ type: "text", text }],
    },
  };
}

function captureSessionId(message: SDKMessage, onSessionId?: (sessionId: string) => void): void {
  if (
    message.type === "system" &&
    "subtype" in message &&
    message.subtype === "init" &&
    "session_id" in message &&
    typeof message.session_id === "string"
  ) {
    onSessionId?.(message.session_id);
  }
}

/**
 * Start or resume a persisted SDK session in streaming-input mode.
 *
 * Returns a `ClackSessionRun` synchronously. Callers iterate `run.messages` to drive the
 * SDK stream, and call `run.settle(response)` / `run.fail(error)` when their consumer
 * loop concludes. Slack handlers that only need to push follow-up messages or stop the
 * run upcast to `ClaudeRunHandle` and use `sendUpdate` / `stop`.
 *
 * Resume-fallback: if `resumeSessionId` refers to a missing session, the wrapper closes
 * the current SDK query, creates a fresh input stream, replays the initial prompt and any
 * `sendUpdate`-pushed messages, and restarts on a fresh session. Errors thrown after
 * streaming has progressed past the failure window are NOT caught here — they surface
 * through the consumer's iteration of `messages` and are handled by `fail()`.
 */
export function clackSession(
  params: ClackSessionParams,
  deps: QueryDeps = defaultQueryDeps,
): ClackSessionRun {
  const {
    prompt,
    options,
    resumeSessionId,
    forkSession,
    onSessionId,
    onQuery,
    holdInputUntilQueryReady,
    onTerminal,
    onResumeFallback,
    fallbackPrompt,
    spare,
  } = params;
  const dataAccess = params.dataAccess ?? defaultDataAccess();
  // Fail at the call, not on the first iteration of `messages`.
  assertSandboxedTools(options);
  if (spare && (resumeSessionId || forkSession))
    throw new Error("clackSession: a warm spare cannot resume or fork a conversation");

  // Replay buffer — every SDKUserMessage pushed via the driver is appended here so the
  // resume-fallback path can replay them onto a fresh input stream.
  const replayBuffer: SDKUserMessage[] = [];
  let currentInputStream: PushableAsyncIterable<SDKUserMessage> = createPushableAsyncIterable();

  let inputOpen = !spare && !holdInputUntilQueryReady;
  // A run stopped before `messages` is iterated never claims its spare, so its terminal closes it.
  let spareTaken = false;
  const fireTerminal = (): void => {
    if (spare && !spareTaken) closeSpareQuietly(spare.process);
    onTerminal?.();
  };

  function pushUserMessage(msg: SDKUserMessage): void {
    replayBuffer.push(msg);
    if (inputOpen && !currentInputStream.ended) {
      currentInputStream.push(msg);
    }
  }

  // Seed the input with the initial prompt before the SDK is even started.
  const initialMessage = makeUserMessage(prompt);
  pushUserMessage(initialMessage);

  // Texts of every `sendUpdate`-pushed user message Claude has not yet observed. Each push
  // appends; messages get consumed either when the SDK delivers them as a new turn (turn-
  // boundary shift below) OR when `submit_response`'s gate surfaces them in its error
  // result. While non-empty, `submit_response` is gated so Claude is forced to address
  // queued input before finalizing.
  //
  // Turn-boundary detection: an assistant message with `stop_reason: end_turn` (or any
  // non-`tool_use` terminal reason) marks the END of the current turn — the SDK will
  // pull the next queued user message next. We flip `awaitingNextTurnStart = true`. The
  // FIRST assistant message after that flag is set is the START of a new turn (Claude
  // is now responding to the dequeued user message). At that point we shift the front.
  //
  // Why both consumption paths exist: turn-boundary delivery only happens when the
  // assistant emits a non-`tool_use` stop_reason, but `submit_response` is itself a tool
  // call, so a gated `submit_response` cycle never produces a turn boundary. Without the
  // gate-side consumption, Claude could never see mid-turn user input and would loop on
  // the gate forever. See `src/tools/presentation/submitResponse.ts` for the gate.
  const pendingPushedTexts: string[] = [];
  let awaitingNextTurnStart = false;
  const monitors = createMonitorTracker();

  const driver = createRunHandle({
    push: (text) => {
      pendingPushedTexts.push(text);
      pushUserMessage(makeUserMessage(text));
    },
    closeInput: () => {
      if (!currentInputStream.ended) currentInputStream.end();
    },
    isInputPending: () => pendingPushedTexts.length > 0,
    consumePendingPushedTexts: () => pendingPushedTexts.splice(0, pendingPushedTexts.length),
    shouldSettle: (message) => monitors.shouldSettle(message),
    ...((onTerminal || spare) && { onTerminal: fireTerminal }),
    ...(spare && { abortController: spare.abortController }),
  });

  /** Returns the assistant message's `stop_reason`, or null if not present/parseable. */
  function getAssistantStopReason(message: SDKMessage): string | null {
    if (message.type !== "assistant") return null;
    const inner = message.message as { stop_reason?: string | null } | undefined;
    return inner?.stop_reason ?? null;
  }

  /**
   * Observe a yielded SDK message and update turn-boundary tracking. Called once per
   * yielded message in both the resume-attempt and fallback message loops.
   */
  function observeTurnBoundary(message: SDKMessage): void {
    if (message.type !== "assistant") return;

    // First assistant message after an end-of-turn signal = start of a new turn = the
    // SDK has dequeued the next user message and Claude is responding to it. Shift the
    // queue front (no-op if empty, e.g. the initial-prompt turn ending without any
    // outstanding push).
    if (awaitingNextTurnStart) {
      awaitingNextTurnStart = false;
      if (pendingPushedTexts.length > 0) pendingPushedTexts.shift();
    }

    // `tool_use` means the assistant turn continues (Claude wants the tool result before
    // finishing). Anything else (`end_turn`, `stop_sequence`, `max_tokens`, etc.) ends
    // the turn — the SDK will pull the next queued user message before any further
    // assistant output.
    const stopReason = getAssistantStopReason(message);
    if (stopReason && stopReason !== "tool_use") {
      awaitingNextTurnStart = true;
    }
  }

  /** Feeds a yielded SDK message to the turn-boundary and monitor tracking. */
  function observeMessage(message: SDKMessage): void {
    observeTurnBoundary(message);
    monitors.observe(message);
  }

  function startSdkQuery(useResume: boolean): Query {
    return deps.query({
      prompt: currentInputStream,
      options: {
        ...options,
        ...withAgentSandbox(options, () => dataAccess),
        title: options.title ?? DEFAULT_SESSION_TITLE,
        verbatimPrompts: true,
        persistSession: true,
        ...(useResume && resumeSessionId
          ? { resume: resumeSessionId, ...(forkSession ? { forkSession: true } : {}) }
          : {}),
        abortController: driver.abortController,
      },
    });
  }

  /** Runs `onQuery`; a rejection closes the process just started, which would otherwise outlive the run. */
  async function prepareQuery(query: Query): Promise<void> {
    try {
      await onQuery?.(query);
    } catch (error) {
      try {
        query.close();
      } catch (closeError) {
        logger.warn(`Failed to close a query: ${errorText(closeError)}`);
      }
      throw error;
    }
  }

  /**
   * Claim `warm` with the held input stream, attach the run's MCP servers, then release the held
   * messages. Returns the claimed Query, or undefined after closing the spare when the claim is
   * refused, times out or the attach fails; the input then waits on a fresh stream for a cold run.
   */
  async function claimSpare(warm: WarmSpare): Promise<Query | undefined> {
    spareTaken = true;
    warm.routeStderr(options.stderr ?? (() => {}));
    warm.setDataAccess(dataAccess);
    try {
      let query: Query;
      try {
        query = warm.process.claim({
          prompt: currentInputStream,
          options: claimOptionsFrom(options),
        });
      } catch (error) {
        throw new Error(`claim refused: ${errorText(error)}`);
      }
      await withinClaimTimeout(
        Promise.all([
          awaitClaimSettled(warm.process),
          attachMcpServers(query, options.mcpServers ?? {}),
        ]),
      );
      // After the attach, so a server set the caller sends through `query` can't race it.
      await onQuery?.(query);
      releaseHeldInput();
      return query;
    } catch (error) {
      logger.warn(
        `Cold start for session ${options.title ?? DEFAULT_SESSION_TITLE}: ${errorText(error)}`,
      );
      closeSpareQuietly(warm.process);
      if (!currentInputStream.ended) currentInputStream.end();
      currentInputStream = createPushableAsyncIterable();
      releaseHeldInput();
      return undefined;
    }
  }

  /** Opens the input and pushes every message held so far onto the current stream. */
  function releaseHeldInput(): void {
    inputOpen = true;
    if (currentInputStream.ended) return;
    for (const msg of replayBuffer) currentInputStream.push(msg);
  }

  async function* messagesGenerator(): AsyncGenerator<SDKMessage, void> {
    if (spare) {
      const claimed = await claimSpare(spare);
      if (claimed) {
        for await (const message of claimed) {
          observeMessage(message);
          captureSessionId(message, onSessionId);
          yield message;
        }
        return;
      }
      // A run stopped during the claim ends here rather than starting a cold CLI process.
      if (driver.abortController.signal.aborted) return;
    }

    let stream: Query;
    let resumeMissing = false;

    try {
      stream = startSdkQuery(true);
      await prepareQuery(stream);
      // Only a cold start holding its input (holdInputUntilQueryReady) still has something to release.
      if (!inputOpen) releaseHeldInput();

      for await (const message of stream) {
        // Detect resume-missing error reported as a yielded result message
        // (the CLI's "No conversation found with session ID" surface).
        if (
          resumeSessionId &&
          message.type === "result" &&
          message.subtype !== "success" &&
          Array.isArray(message.errors) &&
          message.errors.some(isResumeMissingError)
        ) {
          logger.warn(
            `SDK session resume failed for ${resumeSessionId}: backend has no record. Falling back to fresh session.`,
          );
          resumeMissing = true;
          break;
        }
        observeMessage(message);
        captureSessionId(message, onSessionId);
        yield message;
      }

      if (!resumeMissing) {
        return;
      }
    } catch (error) {
      if (!resumeSessionId) throw error;

      logger.warn(
        `SDK session resume failed for ${resumeSessionId}: ${
          error instanceof Error ? error.message : String(error)
        }. Falling back to fresh session.`,
      );
    }

    // Fallback: tear down the resume input stream, build a fresh one, and replay
    // every buffered message (initial prompt + any sendUpdate calls so far). The initial
    // prompt is replaced by `fallbackPrompt` when one was given.
    // A throwing consumer callback must not break the recovery itself.
    try {
      onResumeFallback?.();
    } catch (callbackError) {
      logger.warn(`onResumeFallback callback threw: ${callbackError}`);
    }
    if (!currentInputStream.ended) currentInputStream.end();
    currentInputStream = createPushableAsyncIterable();
    // `onQuery` may have thrown while input was held; later pushes must reach this stream.
    inputOpen = true;
    for (const [index, msg] of replayBuffer.entries()) {
      currentInputStream.push(
        index === 0 && fallbackPrompt !== undefined ? makeUserMessage(fallbackPrompt) : msg,
      );
    }

    stream = startSdkQuery(false);
    await prepareQuery(stream);

    for await (const message of stream) {
      observeMessage(message);
      captureSessionId(message, onSessionId);
      yield message;
    }
  }

  const messages = messagesGenerator();

  // Object.assign preserves the driver's `status` getter (no `status` on the source side
  // means it isn't overwritten with a snapshot value). Spread would capture `status` once.
  return Object.assign(driver, { messages });
}
