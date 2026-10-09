import type {
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { z } from "zod";
import {
  canonicalize,
  defaultContainmentDeps,
  isWithinOrEqual,
  type ContainmentDeps,
} from "../pathContainment.js";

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

const filePathInput = z.object({ file_path: z.string().min(1) });
const notebookPathInput = z.object({ notebook_path: z.string().min(1) });
const globInput = z.object({ pattern: z.string(), path: z.string().optional() });
const grepInput = z.object({ path: z.string().optional(), glob: z.string().optional() });
const webFetchInput = z.object({ url: z.string() });

export interface CredentialGuardOptions {
  /** Directories no agent file tool may touch (credentials dir, Claude config dir). */
  protectedRoots: string[];
  deps?: ContainmentDeps;
}

type FileTarget = { kind: "file"; path: string };
type SearchTarget = { kind: "search"; root: string; globs: string[] };
type Target = FileTarget | SearchTarget | { kind: "deny" } | { kind: "allow" };

const GLOB_CHARS = /[*?[\]{}]/;
const SDK_SESSION_ID = /^[A-Za-z0-9-]+$/;
const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["Read", "Glob", "Grep", "NotebookRead"]);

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

function segments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

function hasGitSegment(path: string): boolean {
  return segments(path).includes(".git");
}

function isGitConfig(path: string): boolean {
  const parts = segments(path);
  return parts.length >= 2 && parts.at(-2) === ".git" && parts.at(-1) === "config";
}

/** Leading glob-free segments of a pattern (`..` included). */
function globFreeSegments(pattern: string): string[] {
  const parts = segments(pattern);
  const end = parts.findIndex((part) => GLOB_CHARS.test(part));
  return end === -1 ? parts : parts.slice(0, end);
}

/** Leading glob-free segments of an absolute pattern, as a directory. */
function staticPrefix(pattern: string): string {
  return sep + globFreeSegments(pattern).join(sep);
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

function deny(): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: CREDENTIAL_DENY_REASON,
    },
  };
}

/**
 * PreToolUse hook matcher that keeps the built-in file tools away from credentials: the
 * protected roots, `/proc`, `/dev/fd` and any `.git/config`. Paths are resolved against the
 * run's cwd and symlink-resolved before comparison. Glob/Grep are also denied when their
 * search root contains a protected root, or when they target a `.git` directory. The read
 * tools may open the run's own spilled tool results (`ownToolResultsDir`), never another
 * session's.
 */
export function createCredentialGuard(opts: CredentialGuardOptions): HookCallbackMatcher {
  const deps = opts.deps ?? defaultContainmentDeps;
  const roots = [...opts.protectedRoots, ...SYSTEM_PROTECTED_ROOTS];

  async function canonicalRoots(): Promise<string[]> {
    const resolved = await Promise.all(
      roots.map(async (root) => [resolve(root), await canonicalize(root, deps)]),
    );
    return resolved.flat();
  }

  async function isOwnToolResult(canonical: string, ownDir: string): Promise<boolean> {
    return isWithinOrEqual(canonical, await canonicalize(ownDir, deps));
  }

  async function isDenied(
    target: FileTarget | SearchTarget,
    ownResultsDir: string | null,
  ): Promise<boolean> {
    const raw = target.kind === "file" ? target.path : target.root;
    const canonical = await canonicalize(raw, deps);
    if (ownResultsDir && (await isOwnToolResult(canonical, ownResultsDir))) return false;
    const protectedRoots = await canonicalRoots();
    const candidates = [raw, canonical];

    if (protectedRoots.some((root) => candidates.some((c) => isWithinOrEqual(c, root)))) {
      return true;
    }
    if (target.kind === "file") return candidates.some(isGitConfig);

    if (protectedRoots.some((root) => candidates.some((c) => isWithinOrEqual(root, c)))) {
      return true;
    }
    if (candidates.some(hasGitSegment)) return true;
    return target.globs.some(hasGitSegment);
  }

  return {
    matcher: GUARDED_FILE_TOOLS.join("|"),
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== "PreToolUse") return { continue: true };
        const target = extractTarget(input.tool_name, input.tool_input, input.cwd);
        if (target.kind === "allow") return { continue: true };
        if (target.kind === "deny") return deny();
        const ownResultsDir = READ_ONLY_TOOLS.has(input.tool_name)
          ? ownToolResultsDir(input)
          : null;
        try {
          return (await isDenied(target, ownResultsDir)) ? deny() : { continue: true };
        } catch {
          return deny();
        }
      },
    ],
  };
}
