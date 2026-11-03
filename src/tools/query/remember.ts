import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { errorResult, textResult } from "../helpers.js";
import { rememberCore, type RememberInput } from "../../memoryRegistry.js";
import {
  findTopLevelHeadingLines,
  stripLeadingSelfHeading,
  type SectionActionRecord,
} from "../../memory/markdownSections.js";

export interface RememberDeps {
  rememberCore: typeof rememberCore;
}

export const defaultDeps: RememberDeps = { rememberCore };

const referenceArg = z.object({
  kind: z.string().describe("Surface kind, e.g. 'github-pr', 'asana', 'sentry-issue', 'slack'"),
  id: z.string().describe("Surface id (PR number, gid, Sentry short-id, channel/ts)"),
  howToRead: z.string().describe("Recipe to read this surface's current status (tool + args)"),
  howToComment: z.string().describe("Recipe to comment back on this surface (tool + args)"),
});

const linkArg = z.object({
  id: z.string().describe("The id of the related memory entry this links to"),
  reason: z
    .string()
    .describe(
      "How the two relate — a semantic relationship search can't infer, e.g. 'supersedes', 'root cause of', 'blocks', 'duplicate of'",
    ),
});

const SHRINK_WARNING_MIN_PREVIOUS_CHARS = 500;
const SHRINK_WARNING_RATIO = 0.25;

export interface RememberToolResult {
  ok: true;
  id: string;
  updatedAt: string;
  replaced?: { previousWhatLength: number; newWhatLength: number };
  warning?: string;
  sections?: SectionActionRecord[];
}

export function createRememberTool(deps: RememberDeps = defaultDeps) {
  return tool(
    "remember",
    "Save or update something worth remembering in Clack's memory — a useful fact, a decision, a reminder, or context about an entity. Keyed by a stable, namespaced `id` (e.g. 'sentry:1234', 'asana:567', 'note:deploy-needs-node-22'). Re-using an `id` updates the existing entry. Set `staleAfter.date` (ISO) when you can estimate when this stops mattering, so the daily review can prune it; `staleAfter.reason` captures the condition in words. Use `linkedMemories` to relate this entry to another when the relationship is semantic (supersession, causation, blocking, duplication) — something keyword search would not connect — not a generic 'see also'. For a living document structured in `## <name>` sections, update just the changed sections with `sections` (each body complete) and drop obsolete ones with `removeSections` instead of re-sending the whole `what`.",
    {
      id: z.string().describe("Stable namespaced id — the dedup identity (e.g. 'sentry:1234')"),
      what: z
        .string()
        .optional()
        .describe(
          "What this is — usually a one-line statement; living-document entries (e.g. setup recipes) store their full markdown body here; to change only some sections of a living document, use `sections` / `removeSections` instead",
        ),
      sections: z
        .array(
          z.object({
            name: z
              .string()
              .min(1)
              .describe(
                "Section name: the text after `## ` in its heading, matched ignoring case and surrounding spaces",
              ),
            body: z
              .string()
              .describe(
                "The COMPLETE new content of the section, without its `## ` heading line; use `###` for subheadings",
              ),
          }),
        )
        .optional()
        .describe(
          "Replace these `## <name>` sections of the stored `what` (a name not there is appended at the end); every other part of `what` is kept as stored. For living documents, send only the sections that changed, each complete. Never combine with `what`.",
        ),
      removeSections: z
        .array(z.string().min(1))
        .optional()
        .describe(
          "Names of `## <name>` sections to drop from the stored `what`. Never combine with `what`.",
        ),
      why: z.string().optional().describe("Why it must be remembered"),
      staleAfter: z
        .object({
          date: z
            .string()
            .optional()
            .describe("ISO date when this stops mattering (machine-pruned)"),
          reason: z.string().optional().describe("Advisory condition for when it stops mattering"),
        })
        .optional()
        .describe("Best-guess relevance horizon"),
      nextSteps: z.string().optional().describe("Free-text next action, if any"),
      references: z
        .array(referenceArg)
        .optional()
        .describe("Surfaces this spans, each with its read/comment recipe"),
      linkedMemories: z
        .array(linkArg)
        .optional()
        .describe(
          "Edges to other memory entries, each `{ id, reason }` — for semantic relationships",
        ),
    },
    async (args) => {
      if (
        args.what !== undefined &&
        (args.sections !== undefined || args.removeSections !== undefined)
      ) {
        return errorResult(
          "Pass either `what` (the full body) or `sections` / `removeSections` (section updates), not both.",
        );
      }
      const names = [...(args.sections ?? []).map((s) => s.name), ...(args.removeSections ?? [])];
      const badName = names.find((name) => name.trim() === "" || /[\r\n]/.test(name));
      if (badName !== undefined) {
        return errorResult(
          `Section name ${JSON.stringify(badName)} is invalid: a name must be non-blank and fit on one line.`,
        );
      }
      for (const s of args.sections ?? []) {
        const headings = findTopLevelHeadingLines(stripLeadingSelfHeading(s.name, s.body));
        if (headings.length > 0) {
          return errorResult(
            `Section "${s.name.trim()}" body contains the top-level heading "${headings[0]}". Send that part as its own entry in \`sections\`, or use \`###\` for a subheading.`,
          );
        }
      }
      const input: RememberInput = {
        id: args.id,
        what: args.what,
        why: args.why,
        staleAfter: args.staleAfter,
        nextSteps: args.nextSteps,
        references: args.references,
        linkedMemories: args.linkedMemories,
        sections: args.sections,
        removeSections: args.removeSections,
      };
      const { entry, previous, sectionUpdate } = await deps.rememberCore(input);
      const payload: RememberToolResult = {
        ok: true,
        id: entry.id,
        updatedAt: entry.updatedAt,
      };
      if (sectionUpdate) {
        payload.sections = sectionUpdate.actions;
        if (sectionUpdate.missing.length > 0) {
          payload.warning = `No section named ${sectionUpdate.missing.map((n) => `"${n}"`).join(", ")} was found to remove; the entry is otherwise updated.`;
        }
      }
      if (previous && args.what !== undefined) {
        const previousWhatLength = previous.what.length;
        const newWhatLength = entry.what.length;
        payload.replaced = { previousWhatLength, newWhatLength };
        if (
          previousWhatLength > SHRINK_WARNING_MIN_PREVIOUS_CHARS &&
          newWhatLength < previousWhatLength * SHRINK_WARNING_RATIO
        ) {
          payload.warning =
            `The new \`what\` (${newWhatLength} chars) replaced a much larger one ` +
            `(${previousWhatLength} chars). If this entry is a living document (e.g. a setup ` +
            `recipe), you may have unintentionally replaced its full body with a summary — ` +
            `re-issue remember with the complete content if so.`;
        }
      }
      return textResult(payload);
    },
  );
}
