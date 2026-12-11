import type {
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import {
  canonicalize,
  defaultContainmentDeps,
  isWithinOrEqual,
  pathSegments,
  samePath,
  type ContainmentDeps,
} from "../pathContainment.js";
import {
  getConfigurationDir,
  getDataDir,
  getDefaultConfigurationDir,
  getDownloadsDir,
  getRepositoriesDir,
} from "../config.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import {
  PDF_RANGE_MAX_PAGES,
  PDF_WHOLE_READ_MAX_PAGES,
  pdfPageCountOf,
} from "../managedFiles/pdfPageCounts.js";
import { privateOwner } from "../managedFiles/roots.js";

/** Built-in tools the credential guard inspects. */
export const GUARDED_FILE_TOOLS = [
  "Read",
  "Glob",
  "Grep",
  "Write",
  "Edit",
  "NotebookEdit",
  "NotebookRead",
  "WebFetch",
] as const;

/** Built-in tools that take no filesystem path, so the credential guard has nothing to check. */
export const FILE_FREE_TOOLS: Readonly<Record<string, string>> = {
  Bash: "commands are checked by the worker bash guard (src/changes/workerBashGuard.ts)",
  Monitor:
    "runs a command checked by the worker bash guard (src/changes/workerBashGuard.ts), which denies its WebSocket mode",
  Skill: "loads skills from the installed skill plugins, not from a caller-chosen path",
  WebSearch: "takes a search query, not a path or URL",
  ToolSearch: "searches the deferred tool catalog",
  TodoWrite: "writes the in-memory todo list",
  Task: "spawns a sub-agent that runs under the same hooks",
  TaskOutput: "reads a sub-agent's output",
};

/** System locations that expose process memory, environment or open descriptors. */
const SYSTEM_PROTECTED_ROOTS = ["/proc", "/dev/fd"];

export const CREDENTIAL_DENY_REASON =
  "Access to credential locations is blocked: credentials are not readable by agents.";

export const DATA_DENY_REASON =
  "This path is in Clack's runtime data, which this run may not open. Work with the repositories, the worktree, or this session's own downloads folder.";

function pdfTooLongReason(count: number): string {
  return `This PDF has ${count} pages, too many to read whole. Read it in page ranges of at most ${PDF_RANGE_MAX_PAGES} pages by passing \`pages\` (e.g. "1-${PDF_RANGE_MAX_PAGES}").`;
}

const filePathInput = z.object({ file_path: z.string().min(1), pages: z.string().optional() });
const notebookPathInput = z.object({ notebook_path: z.string().min(1) });
const globInput = z.object({ pattern: z.string(), path: z.string().optional() });
const grepInput = z.object({ path: z.string().optional(), glob: z.string().optional() });
const webFetchInput = z.object({ url: z.string() });

export interface CredentialGuardOptions {
  /** Directories no agent file tool may touch (credentials dir, Claude config dir). */
  protectedRoots: string[];
  /** Clack's data directory; file tools inside it are limited to the run's `access`. */
  dataDir: string;
  /** What this run may open inside `dataDir` (read on every tool call). */
  access: () => DataAccess;
  deps?: ContainmentDeps;
}

type FileTarget = { kind: "file"; path: string };
type SearchTarget = { kind: "search"; root: string; globs: string[] };
type Target = FileTarget | SearchTarget | { kind: "deny" } | { kind: "allow" };

const GLOB_CHARS = /[*?[\]{}]/;
const SDK_SESSION_ID = /^[A-Za-z0-9-]+$/;
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["Read", "Glob", "Grep", "NotebookRead"]);
const WRITE_TOOLS: ReadonlySet<string> = new Set(["Write", "Edit", "NotebookEdit"]);

/**
 * The folder where the CLI spills this run's oversized tool results: beside the run's own
 * transcript (`<projects>/<cwd>/<sessionId>.jsonl` → `<projects>/<cwd>/<sessionId>/tool-results`).
 * Null when the hook input doesn't have that shape, so nothing is opened up.
 */
function ownToolResultsDir(input: HookInput): string | null {
  const { session_id: sessionId, transcript_path: transcript } = input;
  if (!SDK_SESSION_ID.test(sessionId) || !isAbsolute(transcript)) return null;
  if (basename(transcript) !== `${sessionId}.jsonl`) return null;
  return join(dirname(transcript), sessionId, "tool-results");
}

function hasGitSegment(path: string): boolean {
  return pathSegments(path).some((part) => part.toLowerCase() === ".git");
}

function isGitConfig(path: string): boolean {
  const parts = pathSegments(path).map((part) => part.toLowerCase());
  return parts.length >= 2 && parts.at(-2) === ".git" && parts.at(-1) === "config";
}

/** Leading glob-free segments of a pattern (`..` included). */
function globFreeSegments(pattern: string): string[] {
  const parts = pathSegments(pattern);
  const end = parts.findIndex((part) => GLOB_CHARS.test(part));
  return end === -1 ? parts : parts.slice(0, end);
}

/** Leading glob-free segments of an absolute pattern, as a directory under the pattern's own root. */
function staticPrefix(pattern: string): string {
  const parts = pattern.split(/[\\/]/);
  const end = parts.findIndex((part) => GLOB_CHARS.test(part));
  const kept = (end === -1 ? parts : parts.slice(0, end)).join("/");
  if (kept === "") return resolve("/");
  if (/^[A-Za-z]:$/.test(kept)) return resolve(kept + "/");
  return resolve(kept);
}

function extractTarget(toolName: string, toolInput: unknown, cwd: string): Target {
  switch (toolName) {
    case "Read":
    case "Write":
    case "Edit": {
      const parsed = filePathInput.safeParse(toolInput);
      return parsed.success
        ? { kind: "file", path: resolve(cwd, parsed.data.file_path) }
        : { kind: "allow" };
    }
    case "NotebookEdit":
    case "NotebookRead": {
      const parsed = notebookPathInput.safeParse(toolInput);
      return parsed.success
        ? { kind: "file", path: resolve(cwd, parsed.data.notebook_path) }
        : { kind: "allow" };
    }
    case "Glob": {
      const parsed = globInput.safeParse(toolInput);
      if (!parsed.success) return { kind: "allow" };
      const root = resolve(cwd, parsed.data.path || cwd);
      const { pattern } = parsed.data;
      if (isAbsolute(pattern)) {
        return { kind: "search", root: staticPrefix(pattern), globs: [pattern] };
      }
      return {
        kind: "search",
        root: resolve(root, ...globFreeSegments(pattern)),
        globs: [pattern],
      };
    }
    case "Grep": {
      const parsed = grepInput.safeParse(toolInput);
      if (!parsed.success) return { kind: "allow" };
      const root = resolve(cwd, parsed.data.path || cwd);
      return { kind: "search", root, globs: parsed.data.glob ? [parsed.data.glob] : [] };
    }
    case "WebFetch": {
      const parsed = webFetchInput.safeParse(toolInput);
      if (!parsed.success) return { kind: "allow" };
      return parsed.data.url.trim().toLowerCase().startsWith("file:")
        ? { kind: "deny" }
        : { kind: "allow" };
    }
    default:
      return { kind: "allow" };
  }
}

/** Whether a tool call is a Read of a file with no `pages` range. */
function isWholeRead(toolName: string, toolInput: unknown): boolean {
  if (toolName !== "Read") return false;
  const parsed = filePathInput.safeParse(toolInput);
  return parsed.success && parsed.data.pages === undefined;
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

/** Whether every candidate form of a path lies within one of `roots`. */
function allWithin(candidates: string[], roots: string[]): boolean {
  return candidates.every((c) => roots.some((root) => isWithinOrEqual(c, root)));
}

/** Whether any candidate form of a path lies within one of `roots`. */
function anyWithin(candidates: string[], roots: string[]): boolean {
  return candidates.some((c) => roots.some((root) => isWithinOrEqual(c, root)));
}

/**
 * What an agent run may open inside Clack's data directory, consumed by the credential guard
 * (`createCredentialGuard`) and, as one flat list, by the worker bash guard.
 */
export interface DataAccess {
  /** Paths Read/Glob/Grep/NotebookRead may open and search. */
  readable: string[];
  /** Folders whose files Read may open by path, but that no Glob/Grep may search. */
  readableFiles: string[];
  /** Paths Write/Edit/NotebookEdit may change. */
  writable: string[];
  /** When true, writes outside `writable` are denied everywhere, not only inside the data dir. */
  confineWrites: boolean;
}

/** A session's own downloads folder (`data/downloads/<sessionId>/`). */
function sessionDownloadsDir(sessionId: string): string {
  return join(getDownloadsDir(), sessionId);
}

/** What every run may read: the repositories, the shipped instructions, the skill plugins. */
export function baseReadable(): string[] {
  return [getRepositoriesDir(), getDefaultConfigurationDir(), join(getDataDir(), "skill-plugins")];
}

export function defaultDataAccess(): DataAccess {
  return { readable: baseReadable(), readableFiles: [], writable: [], confineWrites: false };
}

/**
 * A query-mode run: its session's shared downloads folder; a private-conversation run reads it
 * but reads and writes only its own private folder (`private+<user>+<session>`).
 */
export function queryDataAccess(opts: { sessionId: string; privateUserId?: string }): DataAccess {
  const downloads = sessionDownloadsDir(opts.sessionId);
  const writable =
    opts.privateUserId === undefined
      ? downloads
      : join(getDownloadsDir(), privateOwner(opts.privateUserId, opts.sessionId));
  return {
    readable: [...baseReadable(), downloads],
    readableFiles: [],
    writable: [writable],
    confineWrites: false,
  };
}

export interface WorkerDataAccessOptions {
  worktreePath: string;
  sessionId?: string;
  extraReadable?: string[];
}

/** A worker-mode run: writes confined to its worktree, its downloads folder and the temp dir. */
export function workerDataAccess(opts: WorkerDataAccessOptions): DataAccess {
  const downloads = opts.sessionId === undefined ? [] : [sessionDownloadsDir(opts.sessionId)];
  return {
    readable: [...baseReadable(), opts.worktreePath, ...downloads, ...(opts.extraReadable ?? [])],
    readableFiles: [],
    writable: [opts.worktreePath, ...downloads, tmpdir()],
    confineWrites: true,
  };
}

export interface TesterDataAccessOptions {
  worktreePath: string;
  sessionId?: string;
  recordingsDir?: string;
}

/** A tester run: a worker run that may also read the recordings folder. */
export function testerDataAccess(opts: TesterDataAccessOptions): DataAccess {
  const access = workerDataAccess({ worktreePath: opts.worktreePath, sessionId: opts.sessionId });
  if (!opts.recordingsDir) return access;
  return { ...access, readable: [...access.readable, resolve(opts.recordingsDir)] };
}

/** A migration run: reads and writes the instruction overrides and the migration's own files. */
export function migrationDataAccess(files: string[]): DataAccess {
  const absolute = files.map((file) => resolve(process.cwd(), file));
  const configurationDir = getConfigurationDir();
  return {
    readable: [...baseReadable(), configurationDir, ...absolute],
    readableFiles: [],
    writable: [configurationDir, ...absolute],
    confineWrites: true,
  };
}

/** Every path a run's Bash commands may reference inside the data directory. */
export function bashAllowedDataPaths(access: DataAccess): string[] {
  return [...new Set([...access.readable, ...access.readableFiles, ...access.writable])];
}

/**
 * PreToolUse hook matcher that keeps the built-in file tools away from credentials: the
 * protected roots, `/proc`, `/dev/fd` and any `.git/config`. Paths are resolved against the
 * run's cwd and symlink-resolved before comparison. Glob/Grep are also denied when their
 * search root contains a protected root, or when they target a `.git` directory. The read
 * tools may open the run's own spilled tool results (`ownToolResultsDir`), never another
 * session's.
 *
 * Inside Clack's data directory, every path is checked in both its resolved and canonical
 * forms against the run's `access` (`DataAccess`):
 * - Write/Edit/NotebookEdit never change `<data>/plugins` or `<data>/config.json` (the latter
 *   unless `writable` names it exactly). Inside the data directory, and everywhere when
 *   `confineWrites` is set, they change only paths within a `writable` entry.
 * - Read/NotebookRead open a data path only within a `readable` or `writable` entry or a
 *   `readableFiles` folder.
 * - Glob/Grep search a root inside the data directory only within a `readable` or `writable`
 *   entry, and never a root that contains the data directory.
 */
export function createCredentialGuard(opts: CredentialGuardOptions): HookCallbackMatcher {
  const deps = opts.deps ?? defaultContainmentDeps;
  const roots = [...opts.protectedRoots, ...SYSTEM_PROTECTED_ROOTS];

  async function forms(path: string): Promise<string[]> {
    return [resolve(path), await canonicalize(path, deps)];
  }

  async function formsOf(paths: string[]): Promise<string[]> {
    return (await Promise.all(paths.map(forms))).flat();
  }

  async function isOwnToolResult(canonical: string, ownDir: string): Promise<boolean> {
    return isWithinOrEqual(canonical, await canonicalize(ownDir, deps));
  }

  async function isCredentialDenied(
    target: FileTarget | SearchTarget,
    candidates: string[],
  ): Promise<boolean> {
    const protectedRoots = await formsOf(roots);
    if (anyWithin(candidates, protectedRoots)) return true;
    if (target.kind === "file") return candidates.some(isGitConfig);

    if (protectedRoots.some((root) => candidates.some((c) => isWithinOrEqual(root, c)))) {
      return true;
    }
    if (candidates.some(hasGitSegment)) return true;
    return target.globs.some(hasGitSegment);
  }

  async function isWriteDenied(
    candidates: string[],
    dataRoots: string[],
    access: DataAccess,
    inData: boolean,
  ): Promise<boolean> {
    const pluginRoots = dataRoots.map((root) => join(root, "plugins"));
    if (anyWithin(candidates, pluginRoots)) return true;
    const writableEntries = await Promise.all(access.writable.map(forms));
    const configForms = dataRoots.map((root) => join(root, "config.json"));
    if (candidates.some((c) => configForms.some((form) => samePath(c, form)))) {
      const listed = writableEntries.some((entry) =>
        entry.some((f) => configForms.some((form) => samePath(f, form))),
      );
      if (!listed) return true;
    }
    if (!access.confineWrites && !inData) return false;
    return !allWithin(candidates, writableEntries.flat());
  }

  async function isReadOrSearchDenied(
    target: FileTarget | SearchTarget,
    candidates: string[],
    dataRoots: string[],
    access: DataAccess,
    inData: boolean,
  ): Promise<boolean> {
    const searchable = await formsOf([...access.readable, ...access.writable]);
    if (target.kind === "file") {
      if (!inData) return false;
      return !allWithin(candidates, [...searchable, ...(await formsOf(access.readableFiles))]);
    }
    if (dataRoots.some((root) => candidates.some((c) => isWithinOrEqual(root, c)))) return true;
    if (!inData) return false;
    return !allWithin(candidates, searchable);
  }

  async function isDataDenied(
    toolName: string,
    target: FileTarget | SearchTarget,
    candidates: string[],
  ): Promise<boolean> {
    const access = opts.access();
    const dataRoots = await forms(opts.dataDir);
    const inData = anyWithin(candidates, dataRoots);
    return WRITE_TOOLS.has(toolName)
      ? isWriteDenied(candidates, dataRoots, access, inData)
      : isReadOrSearchDenied(target, candidates, dataRoots, access, inData);
  }

  /** The deny reason for `target`, or null when the tool call may run. */
  async function denyReason(
    toolName: string,
    target: FileTarget | SearchTarget,
    ownResultsDir: string | null,
    wholeRead: boolean,
  ): Promise<string | null> {
    const raw = target.kind === "file" ? target.path : target.root;
    const canonical = await canonicalize(raw, deps);
    if (ownResultsDir && (await isOwnToolResult(canonical, ownResultsDir))) return null;
    const candidates = [raw, canonical];
    if (await isCredentialDenied(target, candidates)) return CREDENTIAL_DENY_REASON;
    if (await isDataDenied(toolName, target, candidates)) return DATA_DENY_REASON;
    if (wholeRead) return wholePdfReadDenyReason(candidates);
    return null;
  }

  /** The deny reason for a whole read of a PDF too long to read whole, or null. */
  function wholePdfReadDenyReason(candidates: string[]): string | null {
    for (const form of candidates) {
      const count = pdfPageCountOf(form);
      if (count !== undefined && count > PDF_WHOLE_READ_MAX_PAGES) return pdfTooLongReason(count);
    }
    return null;
  }

  return {
    matcher: GUARDED_FILE_TOOLS.join("|"),
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== "PreToolUse") return { continue: true };
        const target = extractTarget(input.tool_name, input.tool_input, input.cwd);
        if (target.kind === "allow") return { continue: true };
        if (target.kind === "deny") return deny(CREDENTIAL_DENY_REASON);
        const ownResultsDir = READ_ONLY_TOOLS.has(input.tool_name)
          ? ownToolResultsDir(input)
          : null;
        try {
          const wholeRead = isWholeRead(input.tool_name, input.tool_input);
          const reason = await denyReason(input.tool_name, target, ownResultsDir, wholeRead);
          return reason === null ? { continue: true } : deny(reason);
        } catch (error) {
          logger.warn(
            `Credential guard denied ${input.tool_name}: the target could not be checked: ${errorMessage(error)}`,
          );
          return deny(CREDENTIAL_DENY_REASON);
        }
      },
    ],
  };
}
