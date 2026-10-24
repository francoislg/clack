const QUOTE_LINE = /^\s*>/;
const ATTRIBUTIONS = [/^On\b.*\bwrote:\s*$/i, /^Le\b.*\ba écrit\s*:\s*$/i];

/** Whether a line (or two joined lines) reads as a reply attribution. */
function isAttribution(line: string): boolean {
  const trimmed = line.trim();
  return ATTRIBUTIONS.some((pattern) => pattern.test(trimmed));
}

/** Whether a line holds only whitespace. */
function isBlank(line: string | undefined): boolean {
  return (line ?? "").trim() === "";
}

/** Drops the blank lines at the start of a list of lines. */
function dropLeadingBlank(lines: string[]): string[] {
  const first = lines.findIndex((line) => !isBlank(line));
  return first === -1 ? [] : lines.slice(first);
}

/** Drops the blank lines at the end of a list of lines. */
function dropTrailingBlank(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && isBlank(lines[end - 1])) {
    end--;
  }
  return lines.slice(0, end);
}

/** The index of the line that starts the attribution above `start`, or `start` when there is none. */
function attributionStart(lines: string[], start: number): number {
  let above = start - 1;
  while (above >= 0 && isBlank(lines[above])) {
    above--;
  }
  if (above < 0) {
    return start;
  }
  const line = lines[above] ?? "";
  if (isAttribution(line)) {
    return above;
  }
  const previous = lines[above - 1];
  if (
    above > 0 &&
    !isBlank(previous) &&
    isAttribution(`${(previous ?? "").trim()} ${line.trim()}`)
  ) {
    return above - 1;
  }
  return start;
}

/**
 * Removes the last block of `>`-quoted lines from a plain-text reply, with the
 * attribution line ("On … wrote:", "Le … a écrit :") right above it.
 */
export function trimQuotedReply(text: string): string {
  const lines = text.split("\n");
  let end = lines.length - 1;
  while (end >= 0 && !QUOTE_LINE.test(lines[end] ?? "")) {
    end--;
  }
  if (end === -1) {
    return text;
  }
  let start = end;
  for (let i = end - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (QUOTE_LINE.test(line)) {
      start = i;
    } else if (!isBlank(line)) {
      break;
    }
  }
  const before = dropTrailingBlank(lines.slice(0, attributionStart(lines, start)));
  const after = dropTrailingBlank(dropLeadingBlank(lines.slice(end + 1)));
  if (before.length > 0 && after.length > 0) {
    return [...before, "", ...after].join("\n");
  }
  return [...before, ...after].join("\n");
}
