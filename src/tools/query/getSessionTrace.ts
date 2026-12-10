import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { QueryToolContext } from "../types.js";
import { textResult } from "../helpers.js";
import { scrub, scrubDeep } from "../../secretRedaction.js";
import { getSession } from "../../sessions.js";
import type { SessionContext } from "../../sessions.js";
import { getActiveChange } from "../../changes/activeState.js";
import type { ActiveChangeState } from "../../changes/activeState.js";
import { getClaudeConfigDir, getRepositoriesDir } from "../../config.js";

export interface GetSessionTraceDeps {
  getSession: (sessionId: string) => Promise<SessionContext | null>;
  getActiveChange: (sessionId: string) => ActiveChangeState | undefined;
  getRepositoriesDir: () => string;
  readFile: (path: string, encoding: BufferEncoding) => Promise<string>;
  getClaudeConfigDir: () => string;
}

export const defaultDeps: GetSessionTraceDeps = {
  getSession,
  getActiveChange,
  getRepositoriesDir,
  readFile: readFile as (path: string, encoding: BufferEncoding) => Promise<string>,
  getClaudeConfigDir: () => getClaudeConfigDir(),
};

/**
 * Derive the SDK's cwd-slug from a directory path.
 * The SDK stores sessions in <claude config dir>/projects/{slug}/ where slug is
 * the absolute path with '/' replaced by '-'.
 */
function cwdToSlug(cwd: string): string {
  return cwd.replace(/[\\/:]/g, "-");
}

interface TraceEntry {
  type: string;
  subtype?: string;
  timestamp?: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  content?: string;
}

/** One transcript line: only the fields the trace reads; anything else passes through. */
const traceLineZod = z.looseObject({
  type: z.string().optional(),
  subtype: z.string().optional(),
  timestamp: z.string().optional(),
  result: z.unknown().optional(),
  message: z.unknown().optional(),
});

const contentBlockZod = z.looseObject({
  type: z.string().optional(),
  name: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  text: z.string().optional(),
});

const assistantMessageZod = z.looseObject({ content: z.array(z.unknown()) });

type ContentBlock = z.infer<typeof contentBlockZod>;

/** The content blocks of an assistant message that match the block shape. */
function assistantBlocks(message: unknown): ContentBlock[] {
  const parsed = assistantMessageZod.safeParse(message);
  if (!parsed.success) return [];
  return parsed.data.content.flatMap((block) => {
    const result = contentBlockZod.safeParse(block);
    return result.success ? [result.data] : [];
  });
}

function parseJsonlLine(line: string, verbose: boolean): TraceEntry | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  const parsed = traceLineZod.safeParse(raw);
  if (!parsed.success) return null;
  const obj = parsed.data;
  const entry: TraceEntry = {
    type: obj.type ?? "unknown",
    subtype: obj.subtype,
    timestamp: obj.timestamp,
  };

  const blocks = obj.type === "assistant" ? assistantBlocks(obj.message) : [];

  // Extract tool call info from assistant messages
  for (const block of blocks) {
    if (block.type === "tool_use") {
      entry.toolName = block.name;
      if (verbose && block.input) {
        entry.toolArgs = scrubDeep(block.input);
      }
    }
  }

  // Extract text content (truncated)
  for (const block of blocks) {
    if (block.type === "text" && block.text) {
      entry.content = scrub(block.text).substring(0, verbose ? 500 : 100);
    }
  }

  if (obj.type === "result" && verbose && obj.result) {
    entry.content = scrub(String(obj.result)).substring(0, 500);
  }

  return entry;
}

export function createGetSessionTraceTool(
  _ctx: QueryToolContext,
  deps: GetSessionTraceDeps = defaultDeps,
) {
  return tool(
    "get_session_trace",
    "Retrieve the SDK conversation trace for a Clack session. Shows the full message flow including tool calls and results. Admin only.",
    {
      sessionId: z.string().describe("The Clack session ID to retrieve the trace for"),
      verbose: z
        .boolean()
        .optional()
        .describe("Include tool call args and truncated results (default: false)"),
      source: z
        .enum(["qa", "change"])
        .optional()
        .describe("Which trace to retrieve: 'qa' (default) or 'change' execution trace"),
    },
    async ({ sessionId, verbose = false, source = "qa" }) => {
      const session = await deps.getSession(sessionId);
      if (!session) {
        return textResult({ error: `Session ${sessionId} not found` });
      }

      // Determine which SDK session ID to use
      let sdkSessionId: string | undefined;
      if (source === "change") {
        const activeChange = deps.getActiveChange(sessionId);
        sdkSessionId = activeChange?.sdkSessionId;
        if (!sdkSessionId) {
          return textResult({ error: "No change execution SDK session found for this session" });
        }
      } else {
        sdkSessionId = session.sdkSessionId;
        if (!sdkSessionId) {
          // Also report if a change session exists
          const activeChange = deps.getActiveChange(sessionId);
          const hint = activeChange?.sdkSessionId
            ? ` (a change execution trace IS available — use source: "change")`
            : "";
          return textResult({ error: `No SDK session ID stored for this session${hint}` });
        }
      }

      // Determine the SDK session file path.
      // Q&A sessions use cwd=repos dir. Change sessions use cwd=worktree path.
      let cwd: string;
      if (source === "change") {
        const ac = deps.getActiveChange(sessionId);
        cwd = ac?.worktree?.worktreePath ?? deps.getRepositoriesDir();
      } else {
        cwd = deps.getRepositoriesDir();
      }
      const slug = cwdToSlug(cwd);
      const sessionFile = resolve(
        deps.getClaudeConfigDir(),
        "projects",
        slug,
        `${sdkSessionId}.jsonl`,
      );

      let content: string;
      try {
        content = await deps.readFile(sessionFile, "utf-8");
      } catch {
        return textResult({
          error: `SDK session file not found at ${sessionFile}. The session trace may have been cleaned up.`,
        });
      }

      const lines = content.split("\n").filter((l) => l.trim());
      const entries: TraceEntry[] = [];

      for (const line of lines) {
        const entry = parseJsonlLine(line, verbose);
        if (entry) entries.push(entry);
      }

      return textResult({
        sessionId,
        sdkSessionId,
        source,
        totalMessages: entries.length,
        trace: entries,
      });
    },
  );
}
