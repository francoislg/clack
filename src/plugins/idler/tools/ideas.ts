import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { errorResult, textResult } from "../../../plugins-sdk/sdk.js";
import { computePriority, WORK_KINDS } from "../priority.js";
import { idlerSlotSchema, type IdlerSlot } from "../slice.js";
import { loadConfig } from "../config.js";
import { evaluateBreaker, loadBreakerState, recordLift } from "../breaker.js";
import {
  appendActivities,
  appendActivity,
  CHANGE_OUTCOME_KINDS,
  loadActivity,
  type IdlerActivityEntry,
} from "../activity.js";
import { DAY_MS, findExpired, stageFor, stageOf } from "../lifecycle.js";
import { isWorkable, loadLedger } from "../ledger.js";
import { canonicalUnitId, legacyUnitIds } from "../unitId.js";

const referenceArg = z.object({
  kind: z.string().describe("Surface kind, e.g. 'github-pr', 'asana', 'sentry-issue', 'slack'"),
  id: z.string().describe("Surface id (PR number, gid, Sentry short-id, channel/ts)"),
  howToRead: z.string().describe("Exact recipe to read this surface's status (tool + args)"),
  howToComment: z.string().describe("Exact recipe to comment back on this surface (tool + args)"),
});

const CHANGE_OUTCOME_KIND_SET: ReadonlySet<IdlerActivityEntry["kind"]> = new Set(
  CHANGE_OUTCOME_KINDS,
);
const RECENT_CHANGE_OUTCOMES_CAP = 10;

export function createListTopIdeasTool(sdk: ClackSdk) {
  return tool(
    "list_top_ideas",
    'List OPEN idler work units. Each call first closes the open units whose stage TTL has passed (reported as `expiredNow`). `sort_by: "priority"` (default) returns only WORKABLE units (stage `candidate` or `idler`, never `human`), highest priority first — use it in a WORK fire to pick the single unit to advance. `sort_by: "coldest"` returns open units of every stage, least-recently-attended first (oldest `updatedAt`) — use it in a SYNC fire to rotate through what needs a re-check (re-verifying a unit bumps its `updatedAt`, rotating it to the back). Returns at most `limit` units (default 5), each merging the entry\'s core knowledge with the idler work-state plus its `stage`, `progressAt` (start of its expiry clock), `updatedAt`, `staleAfter`, and a computed `overdue` flag. `workable` counts every open workable unit. `recentChangeOutcomes` (omitted when none) lists this window\'s latest change outcomes (kind change_succeeded / change_failed / change_refused / change_busy, newest last, at most 10), each `{ at, kind, detail }` naming the repo and branch.',
    {
      limit: z.number().int().min(1).max(50).optional().describe("Max units to return (default 5)"),
      sort_by: z
        .enum(["priority", "coldest"])
        .optional()
        .describe(
          'Ordering: "priority" (default — highest priority first, the work fire\'s selection order) or "coldest" (oldest `updatedAt` first — the sync rotation).',
        ),
    },
    async (args) => {
      const now = new Date();
      const nowIso = now.toISOString();
      const config = await loadConfig(sdk);
      const units = await loadLedger(sdk);
      const slot = sdk.memory.data(idlerSlotSchema);

      const expired = findExpired(
        units.filter((u) => u.slot.open).map((u) => u.view),
        now,
        config.ttlDays,
      );
      const unitsById = new Map(units.map((u) => [u.entry.id, u]));
      const expiredIds = new Set(expired.map((e) => e.id));
      const activities: IdlerActivityEntry[] = [];
      for (const { id, stage, reason } of expired) {
        const unit = unitsById.get(id);
        if (!unit) continue;
        if (unit.view.origin === "idler") {
          await sdk.memory.remember({
            id,
            staleAfter: {
              date: new Date(now.getTime() + 2 * DAY_MS).toISOString(),
              reason: `Expired by the idler: ${reason}`,
            },
          });
          await slot.merge(id, { open: false, closedReason: reason });
        } else {
          await slot.merge(
            id,
            { open: false, closedReason: reason, ignoredAt: unit.entry.updatedAt },
            { touch: false },
          );
        }
        activities.push({
          at: nowIso,
          kind: "expired",
          unitKey: id,
          detail: `${unit.entry.what ?? id} — ${stage}: ${reason}`,
        });
      }
      await appendActivities(sdk, activities);

      const open = units.filter((u) => u.slot.open && !expiredIds.has(u.entry.id));
      const workable = open.filter(isWorkable);
      const ordered =
        args.sort_by === "coldest"
          ? [...open].sort((a, b) =>
              a.entry.updatedAt < b.entry.updatedAt
                ? -1
                : a.entry.updatedAt > b.entry.updatedAt
                  ? 1
                  : 0,
            )
          : [...workable].sort((a, b) => b.slot.priority - a.slot.priority);
      const ideas = ordered.slice(0, args.limit ?? 5).map(({ entry, slot: s, view }) => ({
        id: entry.id,
        what: entry.what,
        whereWeAre: s.whereWeAre,
        nextSteps: entry.nextSteps ?? "",
        priority: s.priority,
        stage: view.stage,
        progressAt: view.progressAt,
        updatedAt: entry.updatedAt,
        ...(entry.staleAfter ? { staleAfter: entry.staleAfter } : {}),
        overdue: entry.staleAfter?.date != null && entry.staleAfter.date < nowIso,
        references: entry.references,
        cursorsByRefId: s.cursorsByRefId,
      }));
      const breakerState = await loadBreakerState(sdk);
      const nightBreaker = evaluateBreaker(config, breakerState, now);
      const recentChangeOutcomes = (await loadActivity(sdk)).entries
        .filter((e) => CHANGE_OUTCOME_KIND_SET.has(e.kind))
        .slice(-RECENT_CHANGE_OUTCOMES_CAP)
        .map(({ at, kind, detail }) => ({ at, kind, detail }));
      return textResult({
        count: ideas.length,
        workable: workable.length,
        ...(expired.length > 0 ? { expiredNow: expired.length } : {}),
        ideas,
        ...(nightBreaker ? { nightBreaker } : {}),
        ...(recentChangeOutcomes.length > 0 ? { recentChangeOutcomes } : {}),
      });
    },
  );
}

/** Units stored under a non-canonical id of `rawId`, which `upsert_idea` folds into its canonical one. */
async function loadLegacyUnits(sdk: ClackSdk, rawId: string) {
  const units = await Promise.all(
    legacyUnitIds(rawId).map(async (id) => ({
      id,
      entry: await sdk.memory.get(id),
      slot: await sdk.memory.data(idlerSlotSchema).get(id),
    })),
  );
  const found = units.filter((u) => u.entry || u.slot);
  return {
    open: found.filter((u) => u.slot?.open),
    /** The open legacy unit, else any legacy unit with work-state. */
    slot: (found.find((u) => u.slot?.open) ?? found.find((u) => u.slot))?.slot ?? null,
    entry: found.find((u) => u.entry)?.entry ?? null,
  };
}

export function createUpsertIdeaTool(sdk: ClackSdk) {
  return tool(
    "upsert_idea",
    "Create or update an idler work unit, keyed by its stable source-entity `id` (e.g. 'sentry:1234', 'asana:567'). Writes durable knowledge (`what`/`why`/`references`/`staleAfter`) to core memory and the idler work-state (priority from `kind`/`freshInput`/`blocked`, `open`, `whereWeAre`, cursors) to its namespace. Set `open:false` to close (done/merged); `open:true` re-opens. The unit's stage is derived from `kind`/`blocked`: blocked → human; triage or none → candidate; otherwise idler. Rewriting a unit without a stage change or `freshInput` does not restart its expiry clock.",
    {
      id: z
        .string()
        .describe(
          "Stable source-entity id — the dedup identity. A pull request is always `pr:<number>`; any other spelling is stored under that id.",
        ),
      what: z.string().optional().describe("One-line statement of the work"),
      why: z.string().optional().describe("Why this matters / why it is tracked"),
      nextSteps: z.string().optional().describe("Free-text next action"),
      whereWeAre: z.string().optional().describe("Free-text current execution state"),
      staleAfter: z
        .object({
          date: z.string().optional().describe("ISO date when this stops mattering"),
          reason: z.string().optional().describe("Advisory condition for when it stops mattering"),
        })
        .optional()
        .describe("Best-guess relevance horizon (lets the daily review prune it)"),
      open: z
        .boolean()
        .optional()
        .describe(
          "true = open/eligible, false = done. Defaults to keeping existing (true for new).",
        ),
      ignore: z
        .boolean()
        .optional()
        .describe(
          "Mark a memory entry as not-idler-work: snapshots ignoredAt so the memory scan skips it until its content changes. Skips work-unit creation; kind is not required.",
        ),
      kind: z
        .enum(WORK_KINDS)
        .optional()
        .describe("Pending-work kind, drives priority weight. Required unless `ignore` is set."),
      freshInput: z
        .boolean()
        .optional()
        .describe("New human reply / comment past cursor — raises priority"),
      blocked: z
        .boolean()
        .optional()
        .describe("Waiting on a human with no new activity — sinks priority"),
      repo: z
        .string()
        .optional()
        .describe(
          "Allowlisted repository a `pr:<number>` unit's pull request belongs to; lets the work gate skip it while its PR is unchanged",
        ),
      references: z
        .array(referenceArg)
        .optional()
        .describe("Surfaces to attach to the core entry (with their read/comment recipes)"),
      // Pairs, not a keyed object: the MCP layer's zod-3 schema converter fails on
      // `z.record` and drops the whole server's tool list.
      cursors: z
        .array(
          z.object({
            refId: z.string().describe("Reference id the cursor belongs to"),
            cursor: z.string().describe("Cursor value to store for that reference"),
          }),
        )
        .optional()
        .describe("Per-reference cursor advances to merge"),
    },
    async (args) => {
      const nowIso = new Date().toISOString();
      const slot = sdk.memory.data(idlerSlotSchema);

      if (args.ignore) {
        const entry = await sdk.memory.get(args.id);
        if (!entry) {
          return errorResult(`No memory entry with id "${args.id}" to ignore`);
        }
        const unit = await slot.get(args.id);
        if (unit?.open && unit.kind) {
          return errorResult(
            `"${args.id}" is an open work unit, not a stray memory entry; close it with open:false instead`,
          );
        }
        await slot.merge(
          args.id,
          { ignoredAt: entry.updatedAt, open: false, priority: 0 },
          { touch: false },
        );
        return textResult({ ok: true, id: args.id, ignored: true });
      }

      if (!args.kind) {
        return errorResult("kind is required unless `ignore` is set");
      }

      const id = canonicalUnitId(args.id);
      const legacy = await loadLegacyUnits(sdk, args.id);
      const prior = await sdk.memory.get(id);
      const current = await slot.get(id);
      const existing = current ?? legacy.slot;
      // A new canonical entry inherits the legacy entry's durable knowledge the call leaves out.
      const inherited = prior ? undefined : legacy.entry;

      await sdk.memory.remember({
        id,
        what: args.what ?? inherited?.what,
        why: args.why ?? inherited?.why,
        nextSteps: args.nextSteps ?? inherited?.nextSteps,
        staleAfter: args.staleAfter,
        references: args.references ?? inherited?.references,
      });

      const wasIgnored = existing?.ignoredAt != null;
      const priority = computePriority({
        kind: args.kind,
        freshInput: args.freshInput,
        blocked: args.blocked,
      });
      const open = args.open ?? (wasIgnored ? true : (existing?.open ?? true));
      const stage = stageFor(args.kind, args.blocked);
      const previousStage = existing ? stageOf(existing) : undefined;
      const reopening = existing != null && (existing.open === false || wasIgnored) && open;
      const progressAt =
        !existing || stage !== previousStage || args.freshInput === true || reopening
          ? nowIso
          : (existing.progressAt ?? prior?.updatedAt ?? nowIso);
      const origin = current ? current.origin : prior ? "adopted" : (existing?.origin ?? "idler");
      const next: IdlerSlot = {
        priority,
        open,
        whereWeAre: args.whereWeAre ?? existing?.whereWeAre ?? "",
        cursorsByRefId: {
          ...existing?.cursorsByRefId,
          ...Object.fromEntries((args.cursors ?? []).map((c) => [c.refId, c.cursor])),
        },
        ignoredAt: undefined,
        stage,
        kind: args.kind,
        progressAt,
        origin,
        closedReason: open ? undefined : existing?.closedReason,
        repo: args.repo ?? existing?.repo,
        autoParked: undefined,
      };
      await slot.merge(id, next);
      for (const unit of legacy.open) {
        await slot.merge(unit.id, { open: false, closedReason: `merged into ${id}` });
      }
      if (existing?.open === true && !next.open) {
        await appendActivity(sdk, {
          at: nowIso,
          kind: "closed",
          unitKey: id,
          detail: args.what ?? prior?.what ?? args.id,
        });
      }
      // A newly-tracked open unit, or fresh input on an existing one, is real work surfacing —
      // lift the night breaker's empty counter (pending async triggers are left intact).
      if ((!existing && next.open) || args.freshInput === true) {
        await recordLift(sdk);
      }
      return textResult({ ok: true, id, priority, stage });
    },
  );
}

export function createReprioritizeTool(sdk: ClackSdk) {
  return tool(
    "reprioritize_idea",
    "Override an idler work unit's computed priority by its `id`. Use to manually bump or bury a unit against the automatic score.",
    {
      id: z.string().describe("Unit id to reprioritize"),
      priority: z.number().describe("New absolute priority (higher = picked sooner)"),
    },
    async (args) => {
      const slot = sdk.memory.data(idlerSlotSchema);
      const existing = await slot.get(args.id);
      if (!existing) return errorResult(`No idler work unit with id "${args.id}"`);
      await slot.merge(args.id, { priority: args.priority });
      return textResult({ ok: true, id: args.id, priority: args.priority });
    },
  );
}
