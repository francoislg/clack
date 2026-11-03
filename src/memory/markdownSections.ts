/** One section to write: `name` is the `## ` heading text, `body` the content under it. */
export interface SectionUpdate {
  name: string;
  body: string;
}

/** Sections to replace or append, and section names to remove. */
export interface SectionUpdates {
  sections?: SectionUpdate[];
  removeSections?: string[];
}

/** What happened to one named section. */
export type SectionAction = "replaced" | "appended" | "removed";

/** One applied change, in the order it was applied. */
export interface SectionActionRecord {
  name: string;
  action: SectionAction;
}

/** The updated markdown, the applied changes, and the removal names that matched no section. */
export interface SectionUpdateResult {
  what: string;
  actions: SectionActionRecord[];
  missing: string[];
}

interface Slice {
  key: string;
  heading: string;
  text: string;
}

interface ParsedSections {
  preamble: string;
  slices: Slice[];
}

const HEADING = /^## (.+)$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;

function sectionKey(name: string): string {
  return name.trim().toLowerCase();
}

/** Indexes of the lines that are `## ` headings outside fenced code blocks. */
function headingLineIndexes(lines: string[]): number[] {
  const indexes: number[] = [];
  let fence: { char: string; length: number } | null = null;
  lines.forEach((line, index) => {
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      return;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      return;
    }
    if (HEADING.test(line)) {
      indexes.push(index);
    }
  });
  return indexes;
}

function parseSections(markdown: string): ParsedSections {
  const lines = markdown.split("\n");
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  const headings = headingLineIndexes(lines);
  if (headings.length === 0) {
    return { preamble: markdown, slices: [] };
  }
  const preamble = markdown.slice(0, offsets[headings[0]]);
  const slices = headings.map((lineIndex, i) => {
    const start = offsets[lineIndex];
    const end = i + 1 < headings.length ? offsets[headings[i + 1]] : markdown.length;
    const heading = lines[lineIndex];
    const name = HEADING.exec(heading)?.[1] ?? "";
    return { key: sectionKey(name), heading, text: markdown.slice(start, end) };
  });
  return { preamble, slices };
}

function render(parsed: ParsedSections): string {
  return parsed.preamble + parsed.slices.map((slice) => slice.text).join("");
}

/** Returns every `## ` heading line (full line text) that sits outside a fenced code block. */
export function findTopLevelHeadingLines(markdown: string): string[] {
  const lines = markdown.split("\n");
  return headingLineIndexes(lines).map((index) => lines[index]);
}

/**
 * Removes a leading `## X` line from `body` when X names the same section as `name`
 * (trimmed, case-insensitive), skipping leading blank lines; otherwise returns `body` unchanged.
 */
export function stripLeadingSelfHeading(name: string, body: string): string {
  const lines = body.split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) {
    return body;
  }
  const match = HEADING.exec(lines[first]);
  if (!match || sectionKey(match[1]) !== sectionKey(name)) {
    return body;
  }
  return [...lines.slice(0, first), ...lines.slice(first + 1)].join("\n");
}

function replacedSliceText(slice: Slice, body: string): string {
  const trailing = /\n*$/.exec(slice.text)?.[0] ?? "";
  if (body) {
    return `${slice.heading}\n${body}${trailing || "\n"}`;
  }
  // The heading's own `\n` already supplies the first newline of the trailing run.
  return `${slice.heading}\n${trailing.slice(1)}`;
}

function appendSection(text: string, name: string, body: string): string {
  let padding = "";
  if (text !== "" && !text.endsWith("\n\n")) {
    padding = text.endsWith("\n") ? "\n" : "\n\n";
  }
  return `${text}${padding}## ${name}\n${body ? `${body}\n` : ""}`;
}

/**
 * Applies removals, then section writes, to the `## ` sections of `what`. A write replaces the
 * first section with the same name (keeping its heading line) or appends a new section at the end.
 * Untouched sections and the preamble are kept byte-for-byte.
 */
export function applySectionUpdates(what: string, updates: SectionUpdates): SectionUpdateResult {
  const { sections = [], removeSections = [] } = updates;
  const actions: SectionActionRecord[] = [];
  const missing: string[] = [];
  let parsed = parseSections(what);
  const seenKeys = new Set<string>();

  for (const name of removeSections) {
    const key = sectionKey(name);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    const index = parsed.slices.findIndex((slice) => slice.key === key);
    if (index === -1) {
      missing.push(name.trim());
      continue;
    }
    parsed = { ...parsed, slices: parsed.slices.filter((_, i) => i !== index) };
    actions.push({ name: name.trim(), action: "removed" });
  }

  for (const { name, body } of sections) {
    const key = sectionKey(name);
    const content = stripLeadingSelfHeading(name, body).trim();
    const index = parsed.slices.findIndex((slice) => slice.key === key);
    if (index === -1) {
      parsed = parseSections(appendSection(render(parsed), name.trim(), content));
      actions.push({ name: name.trim(), action: "appended" });
      continue;
    }
    const slices = parsed.slices.map((slice, i) =>
      i === index ? { ...slice, text: replacedSliceText(slice, content) } : slice,
    );
    parsed = { ...parsed, slices };
    actions.push({ name: name.trim(), action: "replaced" });
  }

  return { what: render(parsed), actions, missing };
}
