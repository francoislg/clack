import { closesFence, fenceCloser, fenceOpener, type FenceMarker } from "../markdownFences.js";

export const PLAN_WRITING_GUIDE = [
  "How to write the plan: people who were not in the original conversation read it on the plan canvas, and the worker follows it, so write it for both, in this order.",
  "1. Summary: start with what will change and why, in plain language, for someone who does not know the code.",
  "2. Requester: who asked, as a <@USER_ID> mention. When a plugin staged the change, name the plugin in plain text, never as a mention.",
  "3. Conversation: a link to the original conversation. When the change came from no conversation, leave the link out; never invent one.",
  '4. "What will change": a heading, then a list of the changes people will see.',
  '5. "Technical details": a heading, then everything the worker needs: the files as GitHub links, the approach, edge cases and anything decided in the conversation. Keep it complete; the worker reads only this plan.',
  "Use markdown headings, bold, links and lists. Never put a fenced code block inside a list item; put it after the list.",
].join("\n");

const LIST_ITEM = /^ *(?:[-*+]|\d+[.)])\s/;
const HEADING = /^#{1,6}\s/;

function isBlank(line: string): boolean {
  return line.trim() === "";
}

/** Index of the line closing the fence opened at `start`, or the last line when it never closes. */
function fenceEnd(lines: string[], start: number, open: FenceMarker): number {
  for (let j = start + 1; j < lines.length; j++) {
    const closer = fenceCloser(lines[j]);
    if (closer && closesFence(open, closer)) {
      return j;
    }
  }
  return lines.length - 1;
}

function stripIndent(line: string, indent: number): string {
  let removed = 0;
  while (removed < indent && line[removed] === " ") {
    removed++;
  }
  return line.slice(removed);
}

/**
 * Moves fenced code blocks nested in list items out to the top level, since canvases break such
 * lists. Fences outside lists, and their content, pass through unchanged.
 */
export function canvasSafePlanMarkdown(markdown: string): string {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inList = false;
  let extracted = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const open = fenceOpener(line);
    if (open) {
      const end = fenceEnd(lines, i, open);
      if (!(inList && open.indent > 0)) {
        out.push(...lines.slice(i, end + 1));
        i = end + 1;
        continue;
      }
      if (out.length > 0 && !isBlank(out[out.length - 1])) {
        out.push("");
      }
      out.push(...lines.slice(i, end + 1).map((fenceLine) => stripIndent(fenceLine, open.indent)));
      if (end + 1 < lines.length && !isBlank(lines[end + 1])) {
        out.push("");
      }
      inList = false;
      extracted = true;
      i = end + 1;
      continue;
    }
    if (LIST_ITEM.test(line)) {
      inList = true;
    } else if (HEADING.test(line)) {
      inList = false;
    } else if (!isBlank(line) && !line.startsWith(" ") && i > 0 && isBlank(lines[i - 1])) {
      inList = false;
    }
    out.push(line);
    i++;
  }
  return extracted ? out.join("\n") : markdown;
}
