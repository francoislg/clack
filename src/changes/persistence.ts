import { existsSync, writeFileSync, mkdirSync, appendFileSync, rmSync } from "node:fs";
import { readFile, readdir, stat, rm } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { getWorktreeSessionsDir } from "../config.js";
import { logger } from "../logger.js";
import type {
  ChangeSession,
  ChangeStatus,
  PersistedSessionState,
  WriteableSessionState,
} from "./types.js";

// ============================================================================
// Dependency Injection
// ============================================================================

export interface PersistenceDeps {
  existsSync: typeof existsSync;
  writeFileSync: typeof writeFileSync;
  mkdirSync: typeof mkdirSync;
  appendFileSync: typeof appendFileSync;
  rmSync: typeof rmSync;
  readFile: typeof readFile;
  readdir: typeof readdir;
  stat: typeof stat;
  rm: typeof rm;
  getWorktreeSessionsDir: typeof getWorktreeSessionsDir;
}

export const defaultPersistenceDeps: PersistenceDeps = {
  existsSync,
  writeFileSync,
  mkdirSync,
  appendFileSync,
  rmSync,
  readFile,
  readdir,
  stat,
  rm,
  getWorktreeSessionsDir,
};

/** Module-level deps, overridable for testing */
let deps: PersistenceDeps = defaultPersistenceDeps;

export function setPersistenceDeps(d: PersistenceDeps): void {
  deps = d;
}

export function resetPersistenceDeps(): void {
  deps = defaultPersistenceDeps;
}

// ============================================================================
// Session Folder Management
// ============================================================================

export function getSessionFolderPath(branchName: string): string {
  // Sanitize branch name for filesystem (replace / with -)
  const safeName = branchName.replace(/\//g, "-");
  return join(deps.getWorktreeSessionsDir(), safeName);
}

function ensureSessionsDir(): void {
  const dir = deps.getWorktreeSessionsDir();
  if (!deps.existsSync(dir)) {
    deps.mkdirSync(dir, { recursive: true });
  }
}

export function createSessionFolder(session: ChangeSession): void {
  ensureSessionsDir();
  const folderPath = getSessionFolderPath(session.plan.branchName);

  if (!deps.existsSync(folderPath)) {
    deps.mkdirSync(folderPath, { recursive: true });
  }

  // Write initial state
  writeSessionState(session, "Starting change workflow");
}

export function writeSessionState(session: WriteableSessionState, lastMessage: string): void {
  const folderPath = getSessionFolderPath(session.plan.branchName);

  if (!deps.existsSync(folderPath)) {
    deps.mkdirSync(folderPath, { recursive: true });
  }

  const state: PersistedSessionState = {
    sessionId: session.id,
    status: session.status,
    phase: statusToPhase(session.status),
    branch: session.plan.branchName,
    repo: session.plan.targetRepo,
    userId: session.userId,
    description: session.plan.description,
    prUrl: session.prUrl ?? null,
    startedAt: session.createdAt.toISOString(),
    lastActivityAt: new Date().toISOString(),
    lastMessage: lastMessage.substring(0, 500), // Limit message length
    channel: session.channel,
    threadTs: session.threadTs,
    ...(session.cancelledBy && { cancelledBy: session.cancelledBy }),
    ...(session.verificationAttempts !== undefined && {
      verificationAttempts: session.verificationAttempts,
    }),
  };

  const statePath = join(folderPath, "state.json");
  deps.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

/**
 * Append a line to a change's execution log. With `runId`, the line goes to that tester
 * run's own log (`tester-runs/<runId>.log`) instead of the branch's `execution.log`.
 */
export function appendExecutionLog(branchName: string, message: string, runId?: string): void {
  const folderPath = getSessionFolderPath(branchName);
  const logDir = runId ? join(folderPath, TESTER_RUNS_DIR) : folderPath;

  if (!deps.existsSync(logDir)) {
    deps.mkdirSync(logDir, { recursive: true });
  }

  const logPath = runId ? join(logDir, `${runId}.log`) : join(logDir, "execution.log");
  const timestamp = new Date().toISOString();
  const entry = `[${timestamp}] ${message}\n`;

  deps.appendFileSync(logPath, entry);
}

// Intentionally loose: gate only on the three fields restore depends on, leaving the
// rest untouched so older or hand-edited state files are not rejected.
const sessionStateGateZod = z.object({
  sessionId: z.string(),
  branch: z.string(),
  status: z.string(),
});

function parseSessionState(content: string): PersistedSessionState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  return sessionStateGateZod.safeParse(parsed).success ? (parsed as PersistedSessionState) : null;
}

export async function readSessionState(branchName: string): Promise<PersistedSessionState | null> {
  const folderPath = getSessionFolderPath(branchName);
  const statePath = join(folderPath, "state.json");

  try {
    const content = await deps.readFile(statePath, "utf-8");
    const state = parseSessionState(content);
    if (!state) {
      logger.warn(`Corrupt session state file ${statePath}: missing required fields`);
    }
    return state;
  } catch (err) {
    logger.debug(`Could not read session state for branch "${branchName}": ${err}`);
    return null;
  }
}

// ============================================================================
// Tester Run Records
// ============================================================================

const TESTER_RUNS_DIR = "tester-runs";

interface TesterRunClipBase {
  title: string;
  fileId?: string;
  permalink?: string;
  /** ISO timestamp of the upload. */
  uploadedAt: string;
}

/** One clip or screenshot set a tester run uploaded to Slack; a clip without `kind` is a video. */
export type TesterRunClip =
  | (TesterRunClipBase & { kind?: "video" })
  | (TesterRunClipBase & {
      kind: "screenshots";
      /** One entry per uploaded image, in upload order. */
      files: Array<{ fileId?: string; permalink?: string }>;
    });

/** The saved record of one tester run (`tester-runs/<runId>.json` in the branch folder). */
export interface TesterRunRecord {
  runId: string;
  sessionId: string;
  sdkSessionId?: string;
  userId: string;
  channel: string;
  startMessageTs: string;
  repo: string;
  branch: string;
  focus: string;
  status: string;
  /** ISO timestamp. */
  startedAt: string;
  /** ISO timestamp. */
  lastActivityAt: string;
  /** ISO timestamp, set once the run settles. */
  endedAt?: string;
  clips: TesterRunClip[];
  result?: {
    success: boolean;
    cancelled?: boolean;
    interrupted?: boolean;
    error?: string;
    summary?: string;
  };
}

/** Run id of a tester run: start time in ms plus a short hash of the session id. */
export function testerRunId(sessionId: string, startedAt: Date): string {
  const hash = createHash("sha1").update(sessionId).digest("hex").slice(0, 8);
  return `${startedAt.getTime()}-${hash}`;
}

export function writeTesterRunRecord(branchName: string, record: TesterRunRecord): void {
  const dir = join(getSessionFolderPath(branchName), TESTER_RUNS_DIR);
  deps.mkdirSync(dir, { recursive: true });
  deps.writeFileSync(join(dir, `${record.runId}.json`), JSON.stringify(record, null, 2));
}

// Intentionally loose: gate only on the identifying fields, leaving the rest untouched so
// older or hand-edited records are not rejected.
const testerRunRecordGateZod = z.looseObject({
  runId: z.string(),
  sessionId: z.string(),
  branch: z.string(),
});

export async function readTesterRunRecord(
  branchName: string,
  runId: string,
): Promise<TesterRunRecord | null> {
  const recordPath = join(getSessionFolderPath(branchName), TESTER_RUNS_DIR, `${runId}.json`);

  let content: string;
  try {
    content = await deps.readFile(recordPath, "utf-8");
  } catch (err) {
    logger.debug(`Could not read tester run record ${recordPath}: ${err}`);
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    logger.warn(`Corrupt tester run record ${recordPath}: invalid JSON`);
    return null;
  }
  if (!testerRunRecordGateZod.safeParse(parsed).success) {
    logger.warn(`Corrupt tester run record ${recordPath}: missing required fields`);
    return null;
  }
  return parsed as TesterRunRecord;
}

export function removeSessionFolder(branchName: string): void {
  const folderPath = getSessionFolderPath(branchName);

  if (deps.existsSync(folderPath)) {
    try {
      deps.rmSync(folderPath, { recursive: true });
      logger.debug(`Removed session folder: ${folderPath}`);
    } catch (err) {
      logger.warn(`Failed to remove session folder ${folderPath}: ${err}`);
    }
  }
}

export function statusToPhase(status: ChangeStatus): string {
  switch (status) {
    case "planning":
      return "Planning";
    case "executing":
      return "Implementing";
    case "pr_created":
      return "PR Created";
    case "reviewing":
      return "Reviewing PR";
    case "merging":
      return "Merging";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

// ============================================================================
// Session Scanner
// ============================================================================

/**
 * Get all persisted session states from disk (no status filtering).
 * Returns every parseable state.json found in worktree-sessions/.
 */
export async function getAllPersistedSessions(): Promise<PersistedSessionState[]> {
  const sessionsDir = deps.getWorktreeSessionsDir();

  if (!deps.existsSync(sessionsDir)) {
    return [];
  }

  const sessions: PersistedSessionState[] = [];

  try {
    const folders = await deps.readdir(sessionsDir);

    for (const folder of folders) {
      const folderPath = join(sessionsDir, folder);
      const statePath = join(folderPath, "state.json");

      try {
        if (!(await deps.stat(folderPath)).isDirectory()) continue;
      } catch (err) {
        logger.debug(`Could not stat session folder "${folder}": ${err}`);
        continue;
      }

      try {
        const content = await deps.readFile(statePath, "utf-8");
        const state = parseSessionState(content);
        if (state) sessions.push(state);
      } catch (err) {
        logger.debug(`Could not read session state in "${folder}": ${err}`);
        continue;
      }
    }
  } catch (err) {
    logger.debug(`Could not read worktree sessions directory: ${err}`);
  }

  return sessions;
}

// ============================================================================
// Resumable Session Discovery
// ============================================================================

export interface ResumableSession {
  branchName: string;
  repo: string;
  description: string;
  phase: string;
  lastMessage: string;
  startedAt: string;
}

/**
 * Get all sessions that can be resumed (have existing worktrees and state)
 */
export async function getResumableSessions(): Promise<ResumableSession[]> {
  const sessionsDir = deps.getWorktreeSessionsDir();

  if (!deps.existsSync(sessionsDir)) {
    return [];
  }

  const resumable: ResumableSession[] = [];

  try {
    const folders = await deps.readdir(sessionsDir);

    for (const folder of folders) {
      const folderPath = join(sessionsDir, folder);
      const statePath = join(folderPath, "state.json");

      // Skip if not a directory
      try {
        if (!(await deps.stat(folderPath)).isDirectory()) continue;
      } catch (err) {
        logger.debug(`Could not stat session folder "${folder}": ${err}`);
        continue;
      }

      try {
        const content = await deps.readFile(statePath, "utf-8");
        const state = parseSessionState(content);
        if (!state) continue;

        // Only include sessions that are resumable (failed or in-progress, not completed)
        // pr_created sessions already have a PR and are managed differently
        const resumableStatuses: ChangeStatus[] = ["planning", "executing", "failed"];
        if (!resumableStatuses.includes(state.status)) continue;

        resumable.push({
          branchName: state.branch,
          repo: state.repo,
          description: state.description,
          phase: state.phase,
          lastMessage: state.lastMessage,
          startedAt: state.startedAt,
        });
      } catch (err) {
        logger.debug(`Could not parse session state in "${folder}": ${err}`);
        continue;
      }
    }
  } catch (err) {
    logger.debug(`Could not read worktree sessions directory: ${err}`);
  }

  return resumable;
}

// ============================================================================
// Cleanup Functions
// ============================================================================

/** Outcome of evaluating whether a session folder should be cleaned up. */
type CleanupDecision =
  | { action: "skip"; reason: string }
  | { action: "cleanup"; label: string }
  | { action: "check_age"; label: string };

/**
 * Determine whether a session folder should be cleaned up based on its state
 * and whether it has an active in-memory branch.
 */
function shouldCleanupSession(
  state: PersistedSessionState | null,
  folder: string,
  activeBranches?: Set<string>,
): CleanupDecision {
  // Check if there's an active in-memory change for this branch
  if (activeBranches) {
    const possibleBranch = folder.replace(/-/g, "/");
    if (activeBranches.has(possibleBranch) || activeBranches.has(folder)) {
      return { action: "skip", reason: `active branch: ${folder}` };
    }
  }

  // No state file (or unparseable) — treat as orphan, subject to age check
  if (!state) {
    return { action: "check_age", label: "stale orphaned" };
  }

  switch (state.status) {
    // In-progress work — never clean up
    case "planning":
    case "executing":
    case "reviewing":
    case "merging":
      return { action: "skip", reason: `in-progress session: ${folder}` };

    // Failed/cancelled sessions kept for debugging — never auto-cleaned
    case "failed":
      return { action: "skip", reason: `failed session (kept for debugging): ${folder}` };
    case "cancelled":
      return { action: "skip", reason: `cancelled session (kept for resumption): ${folder}` };

    // PR waiting for user action — keep
    case "pr_created":
      return { action: "skip", reason: `active PR: ${folder}` };

    // Completed sessions should have been removed by removeSession() already
    case "completed":
      return { action: "cleanup", label: "orphaned completed" };

    // Unknown status — treat as orphan, subject to age check
    default:
      return { action: "check_age", label: "unknown-status orphaned" };
  }
}

async function tryRemoveFolder(
  folderPath: string,
  folder: string,
  label: string,
): Promise<boolean> {
  try {
    await deps.rm(folderPath, { recursive: true });
    logger.debug(`Cleaned up ${label} session folder: ${folder}`);
    return true;
  } catch (err) {
    logger.warn(`Failed to clean up session folder ${folder}: ${err}`);
    return false;
  }
}

async function tryReadState(statePath: string): Promise<PersistedSessionState | null> {
  try {
    const content = await deps.readFile(statePath, "utf-8");
    return parseSessionState(content);
  } catch (err) {
    logger.debug(`Could not read state file "${statePath}": ${err}`);
    return null;
  }
}

async function isFolderOlderThan(
  folderPath: string,
  retentionMs: number,
  now: number,
): Promise<boolean> {
  try {
    const folderStat = await deps.stat(folderPath);
    return now - folderStat.mtimeMs >= retentionMs;
  } catch (err) {
    logger.debug(`Could not stat folder "${folderPath}", assuming old enough to clean: ${err}`);
    return true;
  }
}

/**
 * Clean up stale session folders.
 * - Completed sessions are cleaned up when removeSession() is called
 * - Failed sessions are NEVER automatically cleaned up (kept for debugging until manual deletion)
 * - Active sessions (in-progress) are never cleaned up
 * - Orphaned folders (no state.json, no active session) are cleaned up after retention period
 *
 * Note: activeBranches is passed as a parameter to avoid circular dependency
 */
export async function cleanupStaleSessionFolders(
  retentionHours: number = 24,
  activeBranches?: Set<string>,
): Promise<void> {
  const sessionsDir = deps.getWorktreeSessionsDir();

  if (!deps.existsSync(sessionsDir)) {
    return;
  }

  const now = Date.now();
  const retentionMs = retentionHours * 60 * 60 * 1000;
  let cleaned = 0;

  try {
    const folders = await deps.readdir(sessionsDir);

    for (const folder of folders) {
      const folderPath = join(sessionsDir, folder);

      // Skip if not a directory
      try {
        if (!(await deps.stat(folderPath)).isDirectory()) continue;
      } catch (err) {
        logger.debug(`Could not stat folder "${folder}" during cleanup: ${err}`);
        continue;
      }

      const state = await tryReadState(join(folderPath, "state.json"));
      const decision = shouldCleanupSession(state, folder, activeBranches);

      switch (decision.action) {
        case "skip":
          logger.debug(`Skipping cleanup: ${decision.reason}`);
          break;

        case "cleanup":
          if (await tryRemoveFolder(folderPath, folder, decision.label)) {
            cleaned++;
          }
          break;

        case "check_age":
          if (await isFolderOlderThan(folderPath, retentionMs, now)) {
            if (await tryRemoveFolder(folderPath, folder, decision.label)) {
              cleaned++;
            }
          }
          break;
      }
    }

    if (cleaned > 0) {
      logger.info(`Cleaned up ${cleaned} stale session folders`);
    }
  } catch (err) {
    logger.warn(`Failed to clean up session folders: ${err}`);
  }
}
