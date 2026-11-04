import { isAbsolute, relative, resolve } from "node:path";

/** Why a baseline command failed: the first failing step it reported, and one telling line. */
export interface CommandFailure {
  step: string | null;
  excerpt: string | null;
}

export interface SummarizeFailureInput {
  /** The command's `.worktree/results.tsv` (`step<TAB>verdict<TAB>note` rows), when it wrote one. */
  resultsTsv: string | null;
  /** The command's captured output. */
  output: string;
  /** The command's working directory; a log file a FAIL row names must be inside it. */
  cwd: string;
  readTextFile: (path: string) => string | null;
}

const MAX_EXCERPT_CHARS = 300;
const ERROR_LINE = /\b(error|fatal|failed|failure|exception)\b|→\s*\d{3}\b/i;
const STACK_FRAME = /^\s*at\s/;
const LOG_PATH = /(\S+\.log)\b/;

function firstFailedRow(resultsTsv: string | null): { step: string; note: string } | null {
  if (resultsTsv === null) return null;
  for (const line of resultsTsv.split("\n")) {
    const [step, verdict, note] = line.split("\t");
    if (step && verdict?.trim().toUpperCase() === "FAIL") {
      return { step: step.trim(), note: note?.trim() ?? "" };
    }
  }
  return null;
}

function readLogNamedIn(note: string, input: SummarizeFailureInput): string | null {
  const match = LOG_PATH.exec(note);
  if (!match?.[1]) return null;
  const path = resolve(input.cwd, match[1]);
  const fromCwd = relative(input.cwd, path);
  if (fromCwd.startsWith("..") || isAbsolute(fromCwd)) return null;
  return input.readTextFile(path);
}

/** The first error-looking line that isn't a stack frame, else the last non-empty line. */
export function pickExcerpt(text: string): string | null {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const line =
    lines.find((candidate) => ERROR_LINE.test(candidate) && !STACK_FRAME.test(candidate)) ??
    lines.at(-1);
  if (line === undefined) return null;
  return line.length > MAX_EXCERPT_CHARS ? `${line.slice(0, MAX_EXCERPT_CHARS - 1)}…` : line;
}

/**
 * Summarize a failed baseline command: the first step its results.tsv marks FAIL, and an
 * excerpt from the log file that row's note names (inside the command's cwd), else from
 * the command's output.
 */
export function summarizeFailure(input: SummarizeFailureInput): CommandFailure {
  const row = firstFailedRow(input.resultsTsv);
  const log = row ? readLogNamedIn(row.note, input) : null;
  const excerpt = (log !== null ? pickExcerpt(log) : null) ?? pickExcerpt(input.output);
  return { step: row?.step ?? null, excerpt };
}
