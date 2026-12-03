import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { z } from "zod";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestClackSdk, parseToolResult } from "../../../plugins-sdk/testHelpers.js";
import type {
  ClackSdk,
  ClackSdkDeps,
  ClackSdkMemory,
  MemoryEntry,
  TurnContext,
} from "../../../plugins-sdk/sdk.js";
import { createMemorySurface } from "../../../plugins-sdk/testHelpers.js";
import { en as idlerEn, fr as idlerFr } from "../i18n/strings.js";
import { createListTopIdeasTool, createReprioritizeTool, createUpsertIdeaTool } from "./ideas.js";
import { idlerSlotSchema } from "../slice.js";
import {
  createClearActivityTool,
  createReadActivityTool,
  createRecordActivityTool,
} from "./activity.js";
import { createRecordFireOutcomeTool } from "./fireOutcome.js";
import { createFindCodeChannelTool, createListFollowedCodeChannelsTool } from "./codeChannel.js";
import { createNightShiftTool } from "./nightShift.js";
import { loadBreakerState, saveBreakerState, windowKeyFor } from "../breaker.js";
import {
  createAddRepoTool,
  createClearIdeaTool,
  createSetConfigTool,
  createViewIdeasTool,
} from "./management.js";
import { DEFAULT_CONFIG, loadConfig, saveConfig } from "../config.js";
import {
  createReadFetchInstructionsTool,
  createUpdateFetchInstructionsTool,
} from "./instructionsAdmin.js";
import { DEFAULT_FETCH_INSTRUCTIONS } from "../fetchInstructions.js";
import { appendActivities, appendActivity, loadActivity } from "../activity.js";

interface ToolCallResult {
  content: { type: string; text: string }[];
  isError?: boolean;
}

function isToolCallResult(value: object): value is ToolCallResult {
  return "content" in value && Array.isArray((value as { content: unknown }).content);
}

interface IdeaLite {
  id: string;
  priority: number;
  updatedAt?: string;
  overdue?: boolean;
  staleAfter?: { date?: string };
  cursorsByRefId?: Record<string, string>;
}
interface ParsedTool {
  ok?: boolean;
  id?: string;
  priority?: number;
  error?: string;
  ideas?: IdeaLite[];
  entryCount?: number;
  windowStart?: number | null;
  content?: string;
}

function parseTool(text: string): ParsedTool {
  const obj: unknown = JSON.parse(text);
  if (typeof obj !== "object" || obj === null) return {};
  const c = obj as {
    ok?: unknown;
    id?: unknown;
    priority?: unknown;
    error?: unknown;
    ideas?: unknown;
    entries?: unknown;
    windowStart?: unknown;
    content?: unknown;
  };
  const out: ParsedTool = {};
  if (typeof c.ok === "boolean") out.ok = c.ok;
  if (typeof c.id === "string") out.id = c.id;
  if (typeof c.priority === "number") out.priority = c.priority;
  if (typeof c.error === "string") out.error = c.error;
  if (typeof c.content === "string") out.content = c.content;
  if (Array.isArray(c.ideas)) {
    out.ideas = c.ideas.map((i) => {
      const e = i as {
        id?: unknown;
        priority?: unknown;
        updatedAt?: unknown;
        overdue?: unknown;
        staleAfter?: unknown;
        cursorsByRefId?: unknown;
      };
      return {
        id: typeof e.id === "string" ? e.id : "",
        priority: typeof e.priority === "number" ? e.priority : 0,
        updatedAt: typeof e.updatedAt === "string" ? e.updatedAt : undefined,
        overdue: typeof e.overdue === "boolean" ? e.overdue : undefined,
        staleAfter:
          e.staleAfter && typeof e.staleAfter === "object"
            ? (e.staleAfter as { date?: string })
            : undefined,
        cursorsByRefId:
          e.cursorsByRefId && typeof e.cursorsByRefId === "object"
            ? (e.cursorsByRefId as Record<string, string>)
            : undefined,
      };
    });
  }
  if (Array.isArray(c.entries)) out.entryCount = c.entries.length;
  if (typeof c.windowStart === "number" || c.windowStart === null) out.windowStart = c.windowStart;
  return out;
}

/**
 * A stateful in-memory `sdk.memory`, built from the real surface over a Map so the idler tools are
 * exercised end-to-end (incl. the `data(schema)` namespace path) without the global registry.
 */
function statefulMemory(opts: { stampFromClock?: boolean } = {}): ClackSdkMemory {
  const store = new Map<string, MemoryEntry>();
  const createdAtBase = "2026-01-01T00:00:00.000Z";
  const clockBase = Date.parse(createdAtBase);
  let writes = 0;
  // Every write advances updatedAt monotonically (and touch:false preserves it), mirroring the
  // real registry so the coldest-rotation and overdue assertions have strictly-increasing stamps.
  // `stampFromClock` stamps updatedAt from the (faked) system clock instead, so a test controls it.
  const nextTs = (): string =>
    opts.stampFromClock
      ? new Date().toISOString()
      : new Date(clockBase + ++writes * 1000).toISOString();
  return createMemorySurface(
    {
      async getMemory(id) {
        return store.get(id) ?? null;
      },
      async listMemory() {
        return [...store.values()];
      },
      async searchMemory(args) {
        const all = [...store.values()];
        const limit = args.limit ?? 20;
        const offset = args.offset ?? 0;
        return { total: all.length, limit, offset, entries: all };
      },
      async rememberCore(input) {
        const ex = store.get(input.id);
        const entry: MemoryEntry = {
          id: input.id,
          what: input.what ?? ex?.what ?? "",
          why: input.why ?? ex?.why ?? "",
          staleAfter: input.staleAfter ?? ex?.staleAfter,
          nextSteps: input.nextSteps ?? ex?.nextSteps,
          references: input.references ?? ex?.references ?? [],
          linkedMemories: input.linkedMemories ?? ex?.linkedMemories ?? [],
          createdAt: ex?.createdAt ?? createdAtBase,
          updatedAt: nextTs(),
          ...(ex?.plugins ? { plugins: ex.plugins } : {}),
        };
        store.set(input.id, entry);
        return { entry, previous: ex };
      },
      async getMemoryNamespace(plugin, id) {
        return store.get(id)?.plugins?.[plugin] ?? null;
      },
      async mergeMemoryNamespace(plugin, id, partial, opts) {
        const base = store.get(id);
        if (!base) throw new Error(`no memory entry for id "${id}"`);
        const prev = base.plugins?.[plugin] ?? {};
        store.set(id, {
          ...base,
          updatedAt: opts?.touch === false ? base.updatedAt : nextTs(),
          plugins: { ...base.plugins, [plugin]: { ...prev, ...partial } },
        });
      },
      registerBeforeExpire() {},
    },
    "idler",
    () => {},
  );
}

function buildSdk(tempDir: string, memory?: ClackSdkMemory): ClackSdk {
  const { sdk } = createTestClackSdk("idler", tempDir);
  sdk.registerDictionary({ en: idlerEn, fr: idlerFr });
  if (memory) (sdk as { memory: ClackSdkMemory }).memory = memory;
  return sdk;
}

async function invoke<Args>(
  tool: { handler: (args: Args, extra?: never) => Promise<object> },
  args: Args,
): Promise<ParsedTool> {
  const result = await tool.handler(args);
  if (!isToolCallResult(result)) {
    throw new Error(`non-ToolCallResult: ${JSON.stringify(result)}`);
  }
  return parseTool(result.content[0]?.text ?? "{}");
}

/** Call a tool handler and return its raw result, throwing when it isn't a tool-call result. */
async function callTool<Args>(
  tool: { handler: (args: Args, extra?: never) => Promise<object> },
  args: Args,
): Promise<ToolCallResult> {
  const result = await tool.handler(args);
  if (!isToolCallResult(result)) {
    throw new Error(`non-ToolCallResult: ${JSON.stringify(result)}`);
  }
  return result;
}

type UpsertArgs = Parameters<ReturnType<typeof createUpsertIdeaTool>["handler"]>[0];
type CfgArgs = Parameters<ReturnType<typeof createSetConfigTool>["handler"]>[0];
type ListTopArgs = Parameters<ReturnType<typeof createListTopIdeasTool>["handler"]>[0];

/** Fill the zod-optional list_top_ideas keys with undefined to satisfy the exact arg type. */
function topArgs(o: Partial<ListTopArgs> = {}): ListTopArgs {
  return { limit: o.limit, sort_by: o.sort_by };
}

/** Fill the zod-optional keys with undefined so the handler's exact arg type is satisfied. */
function ideaArgs(o: Partial<UpsertArgs> & { id: string; kind: UpsertArgs["kind"] }): UpsertArgs {
  return {
    id: o.id,
    kind: o.kind,
    ignore: o.ignore,
    what: o.what,
    why: o.why,
    whereWeAre: o.whereWeAre,
    nextSteps: o.nextSteps,
    staleAfter: o.staleAfter,
    open: o.open,
    freshInput: o.freshInput,
    blocked: o.blocked,
    repo: o.repo,
    references: o.references,
    cursors: o.cursors,
  };
}

function cfgArgs(o: Partial<CfgArgs>): CfgArgs {
  return {
    enabled: o.enabled,
    reportingChannel: o.reportingChannel,
    tickUpdates: o.tickUpdates,
    summary: o.summary,
    summaryHour: o.summaryHour,
    maxActionsPerFire: o.maxActionsPerFire,
    maxActionsPerNight: o.maxActionsPerNight,
    stopAfterEmptyRounds: o.stopAfterEmptyRounds,
    syncEveryHours: o.syncEveryHours,
    workEveryMinutes: o.workEveryMinutes,
    trackerSource: o.trackerSource,
    ownPrsSource: o.ownPrsSource,
    codeChannelsSource: o.codeChannelsSource,
    ttlDays: o.ttlDays,
    models: o.models,
  };
}

describe("idler memory tools", () => {
  let tempDir: string;
  let sdk: ClackSdk;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-tools-"));
    sdk = buildSdk(tempDir, statefulMemory());
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("upsert_idea creates a unit and computes priority from kind", async () => {
    const payload = await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "sentry:PROJ-1", kind: "continue", what: "Fix NPE" }),
    );
    assert.equal(payload.ok, true);
    assert.equal(payload.id, "sentry:PROJ-1");
    assert.equal(typeof payload.priority, "number");
  });

  it("upsert_idea dedups by id and list_top_ideas returns it once, sorted", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "A", kind: "review" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "A", kind: "continue" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "B", kind: "triage" }));

    const payload = await invoke(createListTopIdeasTool(sdk), topArgs({ limit: 5 }));
    assert.equal(payload.ideas?.length, 2, "A deduped");
    assert.equal(payload.ideas?.[0].id, "A", "continue (highest) sorts first");
  });

  it("upsert_idea open:false closes; list_top_ideas excludes it", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "A", kind: "implement" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "A", kind: "none", open: false }));
    const payload = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.equal(payload.ideas?.length, 0);
  });

  it("upsert_idea merges cursor pairs by reference id, keeping untouched ones", async () => {
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({
        id: "A",
        kind: "review",
        cursors: [
          { refId: "github-pr:12", cursor: "c1" },
          { refId: "asana:7", cursor: "a1" },
        ],
      }),
    );
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "A", kind: "review", cursors: [{ refId: "github-pr:12", cursor: "c2" }] }),
    );

    const payload = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.deepEqual(payload.ideas?.[0].cursorsByRefId, { "github-pr:12": "c2", "asana:7": "a1" });
  });

  it("reprioritize_idea overrides the computed score", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "A", kind: "review" }));
    await invoke(createReprioritizeTool(sdk), { id: "A", priority: 9999 });
    const payload = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.equal(payload.ideas?.[0].priority, 9999);
  });

  it("reprioritize_idea errors on unknown id", async () => {
    const payload = await invoke(createReprioritizeTool(sdk), { id: "nope", priority: 1 });
    assert.ok(payload.error);
  });

  it("upsert_idea ignore snapshots ignoredAt and excludes the entry from list_top_ideas", async () => {
    await sdk.memory.remember({ id: "note:x", what: "a user preference" });
    const before = await sdk.memory.get("note:x");

    const payload = await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "note:x", kind: undefined, ignore: true }),
    );
    assert.equal(payload.ok, true);

    const slot = await sdk.memory.data(idlerSlotSchema).get("note:x");
    assert.equal(slot?.ignoredAt, before?.updatedAt, "ignoredAt snapshots updatedAt");
    assert.equal(slot?.open, false);

    const top = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.equal(top.ideas?.length, 0, "ignored entry is not an open unit");
  });

  it("upsert_idea ignore errors when no memory entry exists", async () => {
    const payload = await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "ghost", kind: undefined, ignore: true }),
    );
    assert.ok(payload.error);
  });

  it("upsert_idea requires kind unless ignoring", async () => {
    await sdk.memory.remember({ id: "note:y", what: "note" });
    const payload = await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "note:y", kind: undefined }),
    );
    assert.ok(payload.error);
  });

  it("adopting a previously-ignored entry clears ignoredAt and opens the unit", async () => {
    await sdk.memory.remember({ id: "note:z", what: "actionable after all" });
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "note:z", kind: undefined, ignore: true }),
    );
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "note:z", kind: "triage" }));

    const slot = await sdk.memory.data(idlerSlotSchema).get("note:z");
    assert.equal(slot?.ignoredAt, undefined, "adopt clears the ignore marker");

    const top = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.equal(top.ideas?.length, 1);
    assert.equal(top.ideas?.[0].id, "note:z");
  });

  it("upsert_idea stores any spelling of a PR id under pr:<number>", async () => {
    const payload = await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "own-pr-5888", kind: "continue", what: "Finish the PR" }),
    );
    assert.equal(payload.id, "pr:5888");
    assert.equal((await sdk.memory.get("pr:5888"))?.what, "Finish the PR");
    assert.equal(await sdk.memory.get("own-pr-5888"), null);
  });

  it("upsert_idea stores the repo, keeps it on rewrites, and clears a code park", async () => {
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "pr:5888", kind: "continue", repo: "web" }),
    );
    await sdk.memory.data(idlerSlotSchema).merge("pr:5888", { autoParked: true });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "pr:5888", kind: "review" }));

    const slot = await sdk.memory.data(idlerSlotSchema).get("pr:5888");
    assert.equal(slot?.repo, "web");
    assert.equal(slot?.autoParked, undefined);
  });

  it("upsert_idea adopts another session's pr:<number> entry instead of duplicating it", async () => {
    await sdk.memory.remember({ id: "pr:5888", what: "Reviewer asked for a test" });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "own-pr-5888", kind: "continue" }));

    const slot = await sdk.memory.data(idlerSlotSchema).get("pr:5888");
    assert.equal(slot?.origin, "adopted");
    assert.equal(slot?.open, true);
    assert.equal((await sdk.memory.get("pr:5888"))?.what, "Reviewer asked for a test");
  });

  it("upsert_idea folds a unit stored under a legacy PR id into pr:<number>", async () => {
    await sdk.memory.remember({ id: "own-pr-5888", what: "Legacy unit", why: "Our PR" });
    await sdk.memory.data(idlerSlotSchema).merge("own-pr-5888", {
      priority: 50,
      open: true,
      whereWeAre: "CI fixed",
      cursorsByRefId: { "github-pr:5888": "c1" },
      kind: "continue",
      origin: "idler",
    });

    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "pr-5888", kind: "continue" }));

    const unit = await sdk.memory.data(idlerSlotSchema).get("pr:5888");
    assert.equal(unit?.whereWeAre, "CI fixed");
    assert.deepEqual(unit?.cursorsByRefId, { "github-pr:5888": "c1" });
    assert.equal(unit?.origin, "idler");
    assert.equal((await sdk.memory.get("pr:5888"))?.why, "Our PR");

    const legacy = await sdk.memory.data(idlerSlotSchema).get("own-pr-5888");
    assert.equal(legacy?.open, false);
    assert.equal(legacy?.closedReason, "merged into pr:5888");

    const top = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.deepEqual(
      top.ideas?.map((i) => i.id),
      ["pr:5888"],
    );
  });

  it("upsert_idea ignore refuses an open work unit", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "pr:5888", kind: "continue" }));
    const payload = await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "pr:5888", kind: undefined, ignore: true }),
    );
    assert.ok(payload.error);
    assert.equal((await sdk.memory.data(idlerSlotSchema).get("pr:5888"))?.open, true);
  });

  it("record_activity restarts the expiry clock of the canonical PR unit", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-01T00:00:00.000Z") });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "pr:5888", kind: "continue" }));
    vi.setSystemTime(new Date("2026-03-02T00:00:00.000Z"));

    await invoke(createRecordActivityTool(sdk), {
      kind: "pr_opened",
      detail: "PR #5888",
      unitKey: "own-pr-5888",
    });

    const unit = await sdk.memory.data(idlerSlotSchema).get("pr:5888");
    assert.equal(unit?.progressAt, "2026-03-02T00:00:00.000Z");
    vi.useRealTimers();
  });

  it("clear_idler_idea closes the unit and errors on unknown id", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "A", kind: "review" }));
    const cleared = await invoke(createClearIdeaTool(sdk), { key: "A" });
    assert.equal(cleared.ok, true);
    const top = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.equal(top.ideas?.length, 0, "cleared unit is closed");

    const missing = await invoke(createClearIdeaTool(sdk), { key: "missing" });
    assert.ok(missing.error);
  });

  it("list_top_ideas sort_by coldest returns oldest-updatedAt first", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "first", kind: "review" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "second", kind: "review" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "third", kind: "review" }));

    const payload = await invoke(createListTopIdeasTool(sdk), topArgs({ sort_by: "coldest" }));
    assert.deepEqual(
      payload.ideas?.map((i) => i.id),
      ["first", "second", "third"],
    );
  });

  it("list_top_ideas surfaces updatedAt, staleAfter, and a computed overdue flag", async () => {
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "past", kind: "review", staleAfter: { date: "2000-01-01T00:00:00.000Z" } }),
    );
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "future", kind: "review", staleAfter: { date: "2999-01-01T00:00:00.000Z" } }),
    );
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "none", kind: "review" }));

    const payload = await invoke(createListTopIdeasTool(sdk), topArgs());
    const byId = new Map((payload.ideas ?? []).map((i) => [i.id, i]));
    assert.equal(byId.get("past")?.overdue, true, "past staleAfter is overdue");
    assert.equal(typeof byId.get("past")?.updatedAt, "string", "updatedAt is surfaced");
    assert.equal(byId.get("past")?.staleAfter?.date, "2000-01-01T00:00:00.000Z");
    assert.equal(byId.get("future")?.overdue, false, "future staleAfter is not overdue");
    assert.equal(byId.get("none")?.overdue, false, "no staleAfter is not overdue");
    assert.equal(byId.get("none")?.staleAfter, undefined, "absent staleAfter is omitted");
  });

  it("list_top_ideas defaults to priority-descending order", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "lo", kind: "review" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "hi", kind: "continue" }));

    const payload = await invoke(createListTopIdeasTool(sdk), topArgs());
    assert.equal(payload.ideas?.[0].id, "hi", "continue outranks review under the default order");
  });

  it("re-verifying a unit rotates it to the back of the coldest order", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "a", kind: "review" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "b", kind: "review" }));

    const before = await invoke(createListTopIdeasTool(sdk), topArgs({ sort_by: "coldest" }));
    assert.equal(before.ideas?.[0].id, "a", "a is coldest initially");

    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "a", kind: "review" }));
    const after = await invoke(createListTopIdeasTool(sdk), topArgs({ sort_by: "coldest" }));
    assert.equal(after.ideas?.[0].id, "b", "a rotated to the back after re-verification");
  });

  it("a parked (blocked) unit sorts below a workable one", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "workable", kind: "continue" }));
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "parked", kind: "continue", blocked: true }),
    );

    const payload = await invoke(createListTopIdeasTool(sdk), topArgs({ limit: 1 }));
    assert.equal(payload.ideas?.length, 1);
    assert.equal(payload.ideas?.[0].id, "workable", "parked unit falls outside the top-1 window");
  });
});

describe("idler breaker signal", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-breaker-tool-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("record_fire_outcome empty increments consecutiveEmpty", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    await invoke(createRecordFireOutcomeTool(sdk), { outcome: "empty", asyncKey: undefined });
    const state = await loadBreakerState(sdk);
    assert.equal(state.consecutiveEmpty, 1);
  });

  it("record_fire_outcome async-triggered adds a pending key without incrementing, and dedups", async () => {
    const sdk = buildSdk(tempDir);
    await invoke(createRecordFireOutcomeTool(sdk), {
      outcome: "async-triggered",
      asyncKey: "org/repo#1",
    });
    let state = await loadBreakerState(sdk);
    assert.deepEqual(state.pendingAsync, ["org/repo#1"]);
    assert.equal(state.consecutiveEmpty, 0);

    await invoke(createRecordFireOutcomeTool(sdk), {
      outcome: "async-triggered",
      asyncKey: "org/repo#1",
    });
    state = await loadBreakerState(sdk);
    assert.deepEqual(state.pendingAsync, ["org/repo#1"], "duplicate key not accumulated");
  });

  it("record_fire_outcome rejects async-triggered with no asyncKey and empty with an asyncKey", async () => {
    const sdk = buildSdk(tempDir);
    const missing = await invoke(createRecordFireOutcomeTool(sdk), {
      outcome: "async-triggered",
      asyncKey: undefined,
    });
    assert.match(missing.error ?? "", /asyncKey is required/);
    const extra = await invoke(createRecordFireOutcomeTool(sdk), {
      outcome: "empty",
      asyncKey: "org/repo#1",
    });
    assert.match(extra.error ?? "", /asyncKey must not be supplied/);
  });

  it("record_activity pr_opened resets the counter", async () => {
    const sdk = buildSdk(tempDir);
    await saveBreakerState(sdk, { windowKey: "2026-08-24", consecutiveEmpty: 3, pendingAsync: [] });
    await invoke(createRecordActivityTool(sdk), {
      kind: "pr_opened",
      detail: "PR #1",
      unitKey: undefined,
    });
    const state = await loadBreakerState(sdk);
    assert.equal(state.consecutiveEmpty, 0);
  });

  it("record_activity failure resets the counter", async () => {
    const sdk = buildSdk(tempDir);
    await saveBreakerState(sdk, { windowKey: "2026-08-24", consecutiveEmpty: 3, pendingAsync: [] });
    await invoke(createRecordActivityTool(sdk), {
      kind: "failure",
      detail: "boom",
      unitKey: undefined,
    });
    const state = await loadBreakerState(sdk);
    assert.equal(state.consecutiveEmpty, 0);
  });

  it("record_activity parked does NOT reset the counter", async () => {
    const sdk = buildSdk(tempDir);
    await saveBreakerState(sdk, { windowKey: "2026-08-24", consecutiveEmpty: 3, pendingAsync: [] });
    await invoke(createRecordActivityTool(sdk), {
      kind: "parked",
      detail: "waiting",
      unitKey: undefined,
    });
    const state = await loadBreakerState(sdk);
    assert.equal(state.consecutiveEmpty, 3);
  });
});

describe("idler night-breaker surfacing in list_top_ideas", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-breaker-list-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function rawList(sdk: ClackSdk): Promise<{
    nightBreaker?: { tripped: boolean; consecutiveEmpty: number; threshold: number };
  }> {
    const listTool = createListTopIdeasTool(sdk) as {
      handler: (args: ReturnType<typeof topArgs>, extra?: never) => Promise<object>;
    };
    const res = await listTool.handler(topArgs({}));
    if (!isToolCallResult(res)) throw new Error("non-ToolCallResult");
    return JSON.parse(res.content[0]?.text ?? "{}");
  }

  it("surfaces nightBreaker (not tripped) by default", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    const raw = await rawList(sdk);
    assert.equal(raw.nightBreaker?.tripped, false);
    assert.equal(raw.nightBreaker?.threshold, 2);
    assert.equal(raw.nightBreaker?.consecutiveEmpty, 0);
  });

  it("reports tripped once consecutiveEmpty reaches the threshold for the current window", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    const key = windowKeyFor(DEFAULT_CONFIG.workHours, new Date());
    await saveBreakerState(sdk, { windowKey: key, consecutiveEmpty: 2, pendingAsync: [] });
    const raw = await rawList(sdk);
    assert.equal(raw.nightBreaker?.tripped, true);
  });

  it("omits nightBreaker when the breaker is disabled (stopAfterEmptyRounds 0)", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    await invoke(createSetConfigTool(sdk), cfgArgs({ stopAfterEmptyRounds: 0 }));
    const raw = await rawList(sdk);
    assert.equal(raw.nightBreaker, undefined);
  });
});

describe("idler change outcomes in list_top_ideas", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-change-outcomes-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function rawList(sdk: ClackSdk): Promise<{
    recentChangeOutcomes?: { at: string; kind: string; detail: string }[];
  }> {
    const res = await callTool(createListTopIdeasTool(sdk), topArgs({}));
    return JSON.parse(res.content[0]?.text ?? "{}");
  }

  it("omits recentChangeOutcomes when the window has no change_* entries", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    await appendActivity(sdk, { at: "2026-11-17T01:00:00.000Z", kind: "review", detail: "r" });
    assert.equal((await rawList(sdk)).recentChangeOutcomes, undefined);
  });

  it("lists only change_* entries, newest last, without their unitKey", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    await appendActivities(sdk, [
      { at: "2026-11-17T01:00:00.000Z", kind: "change_failed", detail: "org/r b1: boom" },
      { at: "2026-11-17T02:00:00.000Z", kind: "review", detail: "r" },
      {
        at: "2026-11-17T03:00:00.000Z",
        kind: "change_succeeded",
        unitKey: "u",
        detail: "org/r b2: https://github.com/org/r/pull/1",
      },
      { at: "2026-11-17T04:00:00.000Z", kind: "change_refused", detail: "org/r b3: no" },
      { at: "2026-11-17T05:00:00.000Z", kind: "change_busy", detail: "org/r b4: busy" },
    ]);
    assert.deepEqual((await rawList(sdk)).recentChangeOutcomes, [
      { at: "2026-11-17T01:00:00.000Z", kind: "change_failed", detail: "org/r b1: boom" },
      {
        at: "2026-11-17T03:00:00.000Z",
        kind: "change_succeeded",
        detail: "org/r b2: https://github.com/org/r/pull/1",
      },
      { at: "2026-11-17T04:00:00.000Z", kind: "change_refused", detail: "org/r b3: no" },
      { at: "2026-11-17T05:00:00.000Z", kind: "change_busy", detail: "org/r b4: busy" },
    ]);
  });

  it("caps recentChangeOutcomes at the 10 newest entries", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    await appendActivities(
      sdk,
      Array.from({ length: 12 }, (_, i) => ({
        at: `2026-11-17T${String(i).padStart(2, "0")}:00:00.000Z`,
        kind: "change_failed" as const,
        detail: `org/r b${i}: boom`,
      })),
    );
    const outcomes = (await rawList(sdk)).recentChangeOutcomes ?? [];
    assert.equal(outcomes.length, 10);
    assert.equal(outcomes[0]?.detail, "org/r b2: boom");
    assert.equal(outcomes[9]?.detail, "org/r b11: boom");
  });
});

describe("idler night-breaker lift via upsert_idea", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-breaker-lift-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("a new open unit lifts the empty counter but preserves pendingAsync", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    await saveBreakerState(sdk, { windowKey: "k", consecutiveEmpty: 3, pendingAsync: ["p"] });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "new-1", kind: "continue" }));
    const state = await loadBreakerState(sdk);
    assert.equal(state.consecutiveEmpty, 0);
    assert.deepEqual(state.pendingAsync, ["p"]);
  });

  it("freshInput on an existing unit lifts the counter", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "triage" }));
    await saveBreakerState(sdk, { windowKey: "k", consecutiveEmpty: 3, pendingAsync: [] });
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "u", kind: "continue", freshInput: true }),
    );
    assert.equal((await loadBreakerState(sdk)).consecutiveEmpty, 0);
  });

  it("parking, closing, and ignoring do NOT lift the counter", async () => {
    const sdk = buildSdk(tempDir, statefulMemory());

    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "p", kind: "triage" }));
    await saveBreakerState(sdk, { windowKey: "k", consecutiveEmpty: 3, pendingAsync: [] });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "p", kind: "review", blocked: true }));
    assert.equal((await loadBreakerState(sdk)).consecutiveEmpty, 3, "parked did not lift");

    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "c", kind: "triage" }));
    await saveBreakerState(sdk, { windowKey: "k", consecutiveEmpty: 3, pendingAsync: [] });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "c", kind: "triage", open: false }));
    assert.equal((await loadBreakerState(sdk)).consecutiveEmpty, 3, "close did not lift");

    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "g", kind: "triage" }));
    await saveBreakerState(sdk, { windowKey: "k", consecutiveEmpty: 3, pendingAsync: [] });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "g", kind: "triage", ignore: true }));
    assert.equal((await loadBreakerState(sdk)).consecutiveEmpty, 3, "ignore did not lift");
  });
});

describe("idler stopAfterEmptyRounds patch", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-knob-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("set_idler_config patches stopAfterEmptyRounds and it round-trips", async () => {
    const sdk = buildSdk(tempDir);
    const res = await invoke(createSetConfigTool(sdk), cfgArgs({ stopAfterEmptyRounds: 4 }));
    assert.equal(res.ok, true);
    assert.equal((await loadConfig(sdk)).stopAfterEmptyRounds, 4);
  });

  it("set_idler_config sets a fire's model, keeps the others, and clears one with an empty id", async () => {
    const sdk = buildSdk(tempDir);
    const set = createSetConfigTool(sdk);
    await invoke(set, cfgArgs({ models: { lightSync: "model-a", work: "model-b" } }));
    await invoke(set, cfgArgs({ models: { work: "" } }));
    assert.deepEqual((await loadConfig(sdk)).models, { lightSync: "model-a" });
  });
});

describe("idler activity tools", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-activity-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("record_activity appends, read_activity returns entries, clear_activity empties", async () => {
    const sdk = buildSdk(tempDir);
    await invoke(createRecordActivityTool(sdk), {
      kind: "pr_opened",
      detail: "PR #1",
      unitKey: undefined,
    });
    await invoke(createRecordActivityTool(sdk), {
      kind: "review",
      detail: "reviewed",
      unitKey: undefined,
    });

    const read = await invoke(createReadActivityTool(sdk), {});
    assert.equal(read.entryCount, 2);

    await invoke(createClearActivityTool(sdk), {});
    const after = await invoke(createReadActivityTool(sdk), {});
    assert.equal(after.entryCount, 0);
  });

  it("record_activity refuses the change_* kinds core records", () => {
    const sdk = buildSdk(tempDir);
    const kind = createRecordActivityTool(sdk).inputSchema.kind;
    for (const k of ["change_succeeded", "change_failed", "change_refused", "change_busy"]) {
      assert.equal(kind.safeParse(k).success, false, k);
    }
    assert.equal(kind.safeParse("pr_opened").success, true);
  });

  it("read_activity returns null windowStart before the log was ever cleared", async () => {
    const sdk = buildSdk(tempDir);
    const read = await invoke(createReadActivityTool(sdk), {});
    assert.equal(read.windowStart, null);
  });

  it("read_activity returns the windowStart stamped by clear_activity", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse("2026-06-15T09:00:00.000Z"));
      const sdk = buildSdk(tempDir);
      await invoke(createClearActivityTool(sdk), {});
      const read = await invoke(createReadActivityTool(sdk), {});
      assert.equal(read.windowStart, Date.parse("2026-06-15T09:00:00.000Z"));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("idler find_code_channel tool", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-code-channel-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns the open code channel of the repo and branch", async () => {
    const findOpenCodeChannel = vi.fn<ClackSdk["findOpenCodeChannel"]>(async () => ({
      channelId: "C123",
    }));
    const { sdk } = createTestClackSdk("idler", tempDir, { findOpenCodeChannel });

    const res = await callTool(createFindCodeChannelTool(sdk), { repo: "web", branch: "feat/x" });

    assert.deepEqual(parseToolResult(res), { channelId: "C123" });
    expect(findOpenCodeChannel).toHaveBeenCalledWith("web", "feat/x");
  });

  it("returns a null channelId when the branch has no open code channel", async () => {
    const findOpenCodeChannel = vi.fn<ClackSdk["findOpenCodeChannel"]>(async () => null);
    const { sdk } = createTestClackSdk("idler", tempDir, { findOpenCodeChannel });

    const res = await callTool(createFindCodeChannelTool(sdk), { repo: "web", branch: "feat/x" });

    assert.deepEqual(parseToolResult(res), { channelId: null });
  });
});

/** Every registry dep mocked; the pure view builder stays real. */
type CodeChannelDeps = Omit<Required<NonNullable<ClackSdkDeps["codeChannels"]>>, "codeChannelView">;
type CodeChannelEntry = NonNullable<
  Awaited<ReturnType<CodeChannelDeps["findCodeChannelByChannel"]>>
>;

const PUBLIC_ENTRY: CodeChannelEntry = {
  repo: "web",
  branch: "feat/x",
  channelId: "C_PUB",
  frontSessionId: "sess-1",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
  requesterId: "U_OWNER",
  isPrivate: false,
};

const PRIVATE_ENTRY: CodeChannelEntry = {
  ...PUBLIC_ENTRY,
  branch: "feat/y",
  channelId: "C_PRIV",
  isPrivate: true,
};

const NOW = new Date("2026-03-01T12:00:00.000Z");

function codeChannelDeps(): CodeChannelDeps {
  return {
    enabled: vi.fn<CodeChannelDeps["enabled"]>(() => true),
    getConfig: vi.fn<CodeChannelDeps["getConfig"]>(),
    listOpenCodeChannels: vi.fn<CodeChannelDeps["listOpenCodeChannels"]>(async () => []),
    findCodeChannelByChannel: vi.fn<CodeChannelDeps["findCodeChannelByChannel"]>(
      async (channelId) =>
        [PUBLIC_ENTRY, PRIVATE_ENTRY].find((e) => e.channelId === channelId) ?? null,
    ),
    mergeCodeChannelPluginData: vi.fn<CodeChannelDeps["mergeCodeChannelPluginData"]>(
      async () => true,
    ),
    resolveCodeChannelAccess: vi.fn<CodeChannelDeps["resolveCodeChannelAccess"]>(
      async () => "none",
    ),
    getRole: vi.fn<CodeChannelDeps["getRole"]>(async () => "member"),
    readBranchFreshness: vi.fn<CodeChannelDeps["readBranchFreshness"]>(),
    readEntryFreshness: vi.fn<CodeChannelDeps["readEntryFreshness"]>(),
    workerState: vi.fn<CodeChannelDeps["workerState"]>(() => "idle"),
  };
}

async function callWithCtx<Args>(
  tool: { handler: (args: Args, extra: unknown) => Promise<object> },
  args: Args,
  ctx: TurnContext | undefined,
): Promise<ToolCallResult> {
  const result = await tool.handler(args, ctx);
  if (!isToolCallResult(result)) {
    throw new Error(`non-ToolCallResult: ${JSON.stringify(result)}`);
  }
  return result;
}

function turn(requesterId: string | null): TurnContext {
  return { requesterId, conversation: "channel", callId: "c1" };
}

describe("idler night_shift tool", () => {
  let tempDir: string;
  let deps: CodeChannelDeps;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-night-shift-"));
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    deps = codeChannelDeps();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(tempDir, { recursive: true, force: true });
  });

  function nightShift() {
    const { sdk } = createTestClackSdk("idler", tempDir, { codeChannels: deps });
    return createNightShiftTool(sdk);
  }

  it("lets a dev turn Night Shift off", async () => {
    vi.mocked(deps.getRole).mockResolvedValue("dev");
    vi.mocked(deps.resolveCodeChannelAccess).mockResolvedValue("dev");

    const res = await callWithCtx(
      nightShift(),
      { channelId: "C_PUB", enabled: false },
      turn("U_DEV"),
    );

    const stored = { enabled: false, by: "U_DEV", at: NOW.toISOString() };
    expect(res.isError).toBeUndefined();
    expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U_DEV", role: "dev" },
      PUBLIC_ENTRY,
    );
    expect(deps.mergeCodeChannelPluginData).toHaveBeenCalledWith("C_PUB", "idler", {
      nightShift: stored,
    });
    expect(parseToolResult(res)).toEqual({
      channelId: "C_PUB",
      branch: "feat/x",
      nightShift: stored,
      followed: false,
    });
  });

  it("lets a helper turn Night Shift on", async () => {
    vi.mocked(deps.resolveCodeChannelAccess).mockResolvedValue("helper");

    const res = await callWithCtx(
      nightShift(),
      { channelId: "C_PRIV", enabled: true },
      turn("U_HELPER"),
    );

    expect(res.isError).toBeUndefined();
    expect(deps.mergeCodeChannelPluginData).toHaveBeenCalledWith("C_PRIV", "idler", {
      nightShift: { enabled: true, by: "U_HELPER", at: NOW.toISOString() },
    });
    expect(parseToolResult(res)).toMatchObject({ nightShift: { enabled: true, by: "U_HELPER" } });
  });

  it("refuses a member with no access to the channel", async () => {
    const res = await callWithCtx(
      nightShift(),
      { channelId: "C_PUB", enabled: false },
      turn("U_MEMBER"),
    );

    expect(res.isError).toBe(true);
    expect(parseToolResult(res)).toEqual({
      error: "Only this channel's developers and helpers can turn Night Shift on or off.",
    });
    expect(deps.mergeCodeChannelPluginData).not.toHaveBeenCalled();
  });

  it("refuses a plugin requester and a missing context", async () => {
    const tool = nightShift();
    const fromPlugin = await callWithCtx(
      tool,
      { channelId: "C_PUB", enabled: true },
      turn("plugin:idler"),
    );
    const noCtx = await callWithCtx(tool, { channelId: "C_PUB", enabled: true }, undefined);

    for (const res of [fromPlugin, noCtx]) {
      expect(res.isError).toBe(true);
      expect(parseToolResult(res)).toEqual({
        error: "Only a Slack user can change Night Shift for a code channel.",
      });
    }
    expect(deps.resolveCodeChannelAccess).not.toHaveBeenCalled();
    expect(deps.mergeCodeChannelPluginData).not.toHaveBeenCalled();
  });

  it("reads a public channel's setting for someone with no access", async () => {
    const setting = { enabled: true, by: "U_DEV", at: "2026-02-01T00:00:00.000Z" };
    vi.mocked(deps.findCodeChannelByChannel).mockResolvedValue({
      ...PUBLIC_ENTRY,
      pluginData: { idler: { nightShift: setting } },
    });

    const res = await callWithCtx(
      nightShift(),
      { channelId: "C_PUB", enabled: undefined },
      turn("U_MEMBER"),
    );

    expect(parseToolResult(res)).toEqual({
      channelId: "C_PUB",
      branch: "feat/x",
      followed: false,
      setting,
      default: "on (public channel)",
    });
  });

  it("lets a helper read a private channel's setting", async () => {
    vi.mocked(deps.resolveCodeChannelAccess).mockResolvedValue("helper");

    const res = await callWithCtx(
      nightShift(),
      { channelId: "C_PRIV", enabled: undefined },
      turn("U_HELPER"),
    );

    expect(res.isError).toBeUndefined();
    expect(parseToolResult(res)).toMatchObject({
      channelId: "C_PRIV",
      followed: false,
      setting: null,
      default: "off (private channel)",
    });
  });

  it("refuses to read a private channel's setting for someone with no access", async () => {
    const res = await callWithCtx(
      nightShift(),
      { channelId: "C_PRIV", enabled: undefined },
      turn("U_MEMBER"),
    );

    expect(res.isError).toBe(true);
    expect(parseToolResult(res)).toEqual({
      error: "Only this channel's developers and helpers can see its Night Shift setting.",
    });
  });

  it("returns an error for an unknown channel", async () => {
    const res = await callWithCtx(
      nightShift(),
      { channelId: "C_NOPE", enabled: true },
      turn("U_DEV"),
    );

    expect(res.isError).toBe(true);
    expect(parseToolResult(res)).toEqual({ error: "Not an open code channel." });
    expect(deps.mergeCodeChannelPluginData).not.toHaveBeenCalled();
  });
});

describe("idler list_followed_code_channels tool", () => {
  let tempDir: string;
  let deps: CodeChannelDeps;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-followed-"));
    deps = codeChannelDeps();
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("lists only the followed channels, with their freshness", async () => {
    const turnedOff: CodeChannelEntry = {
      ...PUBLIC_ENTRY,
      branch: "feat/off",
      channelId: "C_OFF",
      pluginData: {
        idler: {
          nightShift: { enabled: false, by: "U_DEV", at: "2026-02-01T00:00:00.000Z" },
        },
      },
    };
    const followed: CodeChannelEntry = { ...PUBLIC_ENTRY, prUrl: "https://example.test/pr/1" };
    vi.mocked(deps.listOpenCodeChannels).mockResolvedValue([followed, turnedOff]);
    vi.mocked(deps.findCodeChannelByChannel).mockImplementation(
      async (channelId) => [followed, turnedOff].find((e) => e.channelId === channelId) ?? null,
    );
    const freshness = { behindBy: 3, aheadBy: 1, hasConflicts: false };
    vi.mocked(deps.readEntryFreshness).mockResolvedValue(freshness);
    const { sdk } = createTestClackSdk("idler", tempDir, { codeChannels: deps });
    await saveConfig(sdk, { ...DEFAULT_CONFIG, repoAllowlist: ["web"] });

    const res = await callTool(createListFollowedCodeChannelsTool(sdk), {});

    expect(parseToolResult(res)).toEqual({
      channels: [
        {
          repo: "web",
          branch: "feat/x",
          channelId: "C_PUB",
          prUrl: "https://example.test/pr/1",
          state: "idle",
          owner: "U_OWNER",
          freshness,
        },
      ],
    });
  });

  it("returns no channels without listing when the codeChannels source is off", async () => {
    const { sdk } = createTestClackSdk("idler", tempDir, { codeChannels: deps });
    await saveConfig(sdk, {
      ...DEFAULT_CONFIG,
      repoAllowlist: ["web"],
      sources: { ...DEFAULT_CONFIG.sources, codeChannels: false },
    });

    const res = await callTool(createListFollowedCodeChannelsTool(sdk), {});

    expect(parseToolResult(res)).toEqual({ channels: [] });
    expect(deps.listOpenCodeChannels).not.toHaveBeenCalled();
  });
});

describe("idler management tools", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-mgmt-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("set_idler_config enables and add_idler_repo allowlists a repo", async () => {
    const sdk = buildSdk(tempDir);
    const enabled = await invoke(createSetConfigTool(sdk), cfgArgs({ enabled: true }));
    assert.equal(enabled.ok, true);
    const repo = await invoke(createAddRepoTool(sdk), { repo: "my-repo" });
    assert.equal(repo.ok, true);
  });

  it("set_idler_config patches the reporting block with omit-to-keep semantics", async () => {
    const sdk = buildSdk(tempDir);

    const first = await invoke(
      createSetConfigTool(sdk),
      cfgArgs({ reportingChannel: "C777", tickUpdates: "optional", summary: false }),
    );
    assert.equal(first.ok, true);

    let config = await loadConfig(sdk);
    assert.equal(config.reporting.channel, "C777");
    assert.equal(config.reporting.tickUpdates, "optional");
    assert.equal(config.reporting.summary, false);

    await invoke(createSetConfigTool(sdk), cfgArgs({ summaryHour: 6 }));
    config = await loadConfig(sdk);
    assert.equal(config.reporting.summaryHour, 6);
    assert.equal(config.reporting.channel, "C777");
    assert.equal(config.reporting.tickUpdates, "optional");
    assert.equal(config.reporting.summary, false);
  });

  it("set_idler_config persists a valid workEveryMinutes", async () => {
    const sdk = buildSdk(tempDir);
    const result = await invoke(createSetConfigTool(sdk), cfgArgs({ workEveryMinutes: 15 }));
    assert.equal(result.ok, true);
    const config = await loadConfig(sdk);
    assert.equal(config.workEveryMinutes, 15);
  });

  it("set_idler_config codeChannelsSource:false disables codeChannels and keeps other sources", async () => {
    const sdk = buildSdk(tempDir);
    const before = await loadConfig(sdk);
    const result = await invoke(createSetConfigTool(sdk), cfgArgs({ codeChannelsSource: false }));
    assert.equal(result.ok, true);
    const config = await loadConfig(sdk);
    assert.deepEqual(config.sources, { ...before.sources, codeChannels: false });
  });

  it("set_idler_config rejects a non-divisor workEveryMinutes and does not save", async () => {
    const sdk = buildSdk(tempDir);
    const result = await invoke(createSetConfigTool(sdk), cfgArgs({ workEveryMinutes: 25 }));
    assert.equal(result.ok, undefined, "invalid value must not report success");
    assert.ok(result.error, "a validation error is surfaced to the caller");
    const config = await loadConfig(sdk);
    assert.equal(
      config.workEveryMinutes,
      30,
      "config retains the default; the bad value is not persisted",
    );
  });
});

const listResultSchema = z.object({
  count: z.number(),
  workable: z.number(),
  expiredNow: z.number().optional(),
  ideas: z.array(z.object({ id: z.string(), stage: z.string(), progressAt: z.string() })),
});

const viewResultSchema = z.object({
  total: z.number(),
  offset: z.number(),
  count: z.number(),
  ideas: z.array(
    z.object({
      id: z.string(),
      open: z.boolean(),
      stage: z.string().nullable(),
      priority: z.number(),
    }),
  ),
});

type ViewArgs = Parameters<ReturnType<typeof createViewIdeasTool>["handler"]>[0];

describe("idler unit lifecycle", () => {
  const T0 = Date.parse("2026-03-01T00:00:00.000Z");
  const DAY = 86_400_000;
  let tempDir: string;
  let sdk: ClackSdk;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    tempDir = await mkdtemp(join(tmpdir(), "idler-lifecycle-"));
    sdk = buildSdk(tempDir, statefulMemory());
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(tempDir, { recursive: true, force: true });
  });

  async function list(args: Partial<ListTopArgs> = {}) {
    const res = await callTool(createListTopIdeasTool(sdk), topArgs(args));
    return listResultSchema.parse(JSON.parse(res.content[0]?.text ?? "{}"));
  }

  const slotOf = (id: string) => sdk.memory.data(idlerSlotSchema).get(id);

  it("a new unit is idler-origin, staged from its kind, with progressAt now", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement" }));
    const slot = await slotOf("u");
    assert.equal(slot?.origin, "idler");
    assert.equal(slot?.stage, "idler");
    assert.equal(slot?.kind, "implement");
    assert.equal(slot?.progressAt, new Date(T0).toISOString());
  });

  it("a unit over an existing core entry is adopted", async () => {
    await sdk.memory.remember({ id: "note", what: "existing" });
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "note", kind: "implement" }));
    assert.equal((await slotOf("note"))?.origin, "adopted");
  });

  it("a same-stage re-upsert keeps progressAt; a stage change or fresh input restarts it", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement" }));
    vi.setSystemTime(T0 + DAY);
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement" }));
    assert.equal((await slotOf("u"))?.progressAt, new Date(T0).toISOString());

    vi.setSystemTime(T0 + 2 * DAY);
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "u", kind: "implement", blocked: true }),
    );
    let slot = await slotOf("u");
    assert.equal(slot?.stage, "human");
    assert.equal(slot?.progressAt, new Date(T0 + 2 * DAY).toISOString());

    vi.setSystemTime(T0 + 3 * DAY);
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "u", kind: "implement", blocked: true, freshInput: true }),
    );
    slot = await slotOf("u");
    assert.equal(slot?.progressAt, new Date(T0 + 3 * DAY).toISOString());
  });

  it("reopening a closed unit with the same stage restarts progressAt", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement", open: false }));
    vi.setSystemTime(T0 + 5 * DAY);
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement", open: true }));
    const slot = await slotOf("u");
    assert.equal(slot?.stage, "idler");
    assert.equal(slot?.progressAt, new Date(T0 + 5 * DAY).toISOString());
  });

  it("closing an open unit appends a closed activity entry", async () => {
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "u", kind: "implement", what: "Ship it" }),
    );
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "none", open: false }));
    const closed = (await loadActivity(sdk)).entries.filter((e) => e.kind === "closed");
    assert.equal(closed.length, 1);
    assert.equal(closed[0].unitKey, "u");
    assert.equal(closed[0].detail, "Ship it");
  });

  it("record_activity pr_opened restarts progressAt without touching updatedAt", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement" }));
    const before = await sdk.memory.get("u");
    vi.setSystemTime(T0 + DAY);
    await invoke(createRecordActivityTool(sdk), {
      kind: "pr_opened",
      detail: "PR #1",
      unitKey: "u",
    });
    assert.equal((await slotOf("u"))?.progressAt, new Date(T0 + DAY).toISOString());
    assert.equal((await sdk.memory.get("u"))?.updatedAt, before?.updatedAt);
  });

  it("record_activity parked and failure leave progressAt unchanged", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "u", kind: "implement" }));
    vi.setSystemTime(T0 + DAY);
    for (const kind of ["parked", "failure"] as const) {
      await invoke(createRecordActivityTool(sdk), { kind, detail: kind, unitKey: "u" });
    }
    assert.equal((await slotOf("u"))?.progressAt, new Date(T0).toISOString());
  });

  it("priority order returns only workable units", async () => {
    for (let i = 0; i < 40; i++) {
      await invoke(
        createUpsertIdeaTool(sdk),
        ideaArgs({ id: `h${i}`, kind: "continue", blocked: true }),
      );
    }
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "work", kind: "implement" }));
    const result = await list();
    assert.deepEqual(
      result.ideas.map((i) => i.id),
      ["work"],
    );
    assert.equal(result.workable, 1);
    assert.equal(result.ideas[0].stage, "idler");
  });

  it("coldest order still returns human units", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h", kind: "continue", blocked: true }));
    const result = await list({ sort_by: "coldest" });
    assert.deepEqual(
      result.ideas.map((i) => [i.id, i.stage]),
      [["h", "human"]],
    );
  });

  it("closes a human unit past its TTL and logs an expired entry", async () => {
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "h", kind: "review", blocked: true, what: "Waiting" }),
    );
    vi.setSystemTime(T0 + 15 * DAY);

    const first = await list();
    assert.equal(first.expiredNow, 1);
    const slot = await slotOf("h");
    assert.equal(slot?.open, false);
    assert.equal(slot?.closedReason, "no human activity");
    assert.equal(first.ideas.length, 0);
    assert.equal((await list({ sort_by: "coldest" })).ideas.length, 0);

    const expired = (await loadActivity(sdk)).entries.filter((e) => e.kind === "expired");
    assert.equal(expired.length, 1);
    assert.equal(expired[0].unitKey, "h");

    assert.equal((await list()).expiredNow, undefined);
  });

  it("an idler-origin unit's expiry sets a staleAfter grace window", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h", kind: "review", blocked: true }));
    vi.setSystemTime(T0 + 15 * DAY);
    await list();
    const entry = await sdk.memory.get("h");
    assert.match(entry?.staleAfter?.reason ?? "", /Expired by the idler/);
    assert.equal(entry?.staleAfter?.date, new Date(T0 + 17 * DAY).toISOString());
  });

  it("an adopted unit's expiry snapshots ignoredAt and sets no staleAfter", async () => {
    await sdk.memory.remember({ id: "note", what: "existing" });
    await invoke(
      createUpsertIdeaTool(sdk),
      ideaArgs({ id: "note", kind: "review", blocked: true }),
    );
    vi.setSystemTime(T0 + 15 * DAY);
    await list();
    const entry = await sdk.memory.get("note");
    const slot = await slotOf("note");
    assert.equal(slot?.open, false);
    assert.equal(slot?.ignoredAt, entry?.updatedAt);
    assert.equal(entry?.staleAfter, undefined);
  });

  async function view(o: Partial<ViewArgs> = {}) {
    const res = await callTool(createViewIdeasTool(sdk), {
      stage: o.stage,
      open: o.open,
      idPrefix: o.idPrefix,
      limit: o.limit,
      offset: o.offset,
    });
    return viewResultSchema.parse(JSON.parse(res.content[0]?.text ?? "{}"));
  }

  it("record_fire_outcome refuses empty while an idler-stage unit is open", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "w", kind: "implement" }));
    const res = await callTool(createRecordFireOutcomeTool(sdk), {
      outcome: "empty",
      asyncKey: undefined,
    });
    assert.equal(res.isError, true);
    assert.match(res.content[0]?.text ?? "", /1 workable unit\(s\) are open/);
    assert.equal((await loadBreakerState(sdk)).consecutiveEmpty, 0);
  });

  it("record_fire_outcome empty increments consecutiveEmpty when only human units are open", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h", kind: "review", blocked: true }));
    const res = await invoke(createRecordFireOutcomeTool(sdk), {
      outcome: "empty",
      asyncKey: undefined,
    });
    assert.equal(res.ok, true);
    assert.equal((await loadBreakerState(sdk)).consecutiveEmpty, 1);
  });

  it("record_fire_outcome groomed leaves the breaker unchanged", async () => {
    const key = windowKeyFor(DEFAULT_CONFIG.workHours, new Date());
    await saveBreakerState(sdk, { windowKey: key, consecutiveEmpty: 1, pendingAsync: ["p"] });
    const res = await invoke(createRecordFireOutcomeTool(sdk), {
      outcome: "groomed",
      asyncKey: undefined,
    });
    assert.equal(res.ok, true);
    const state = await loadBreakerState(sdk);
    assert.equal(state.consecutiveEmpty, 1);
    assert.deepEqual(state.pendingAsync, ["p"]);
  });

  it("record_fire_outcome groomed with an asyncKey is an error", async () => {
    const res = await invoke(createRecordFireOutcomeTool(sdk), {
      outcome: "groomed",
      asyncKey: "org/repo#1",
    });
    assert.match(res.error ?? "", /asyncKey must not be supplied when outcome is 'groomed'/);
  });

  it("view_idler_ideas pages 60 units 50 at a time", async () => {
    for (let i = 0; i < 60; i++) {
      await invoke(
        createUpsertIdeaTool(sdk),
        ideaArgs({ id: `u${String(i).padStart(2, "0")}`, kind: "implement" }),
      );
    }
    const first = await view();
    assert.equal(first.total, 60);
    assert.equal(first.ideas.length, 50);
    const second = await view({ offset: 50 });
    assert.equal(second.total, 60);
    assert.equal(second.ideas.length, 10);
  });

  it("view_idler_ideas narrows by idPrefix and open", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "gh:1", kind: "implement" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "gh:2", kind: "implement" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "gh:2", kind: "none", open: false }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "sentry:1", kind: "implement" }));
    const result = await view({ idPrefix: "gh:", open: true });
    assert.equal(result.total, 1);
    assert.deepEqual(
      result.ideas.map((i) => i.id),
      ["gh:1"],
    );
  });

  it("view_idler_ideas stage human returns only open blocked units", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h1", kind: "review", blocked: true }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h2", kind: "review", blocked: true }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h2", kind: "none", open: false }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "w", kind: "implement" }));
    const result = await view({ stage: "human" });
    assert.equal(result.total, 1);
    assert.deepEqual(
      result.ideas.map((i) => [i.id, i.stage]),
      [["h1", "human"]],
    );
  });

  it("view_idler_ideas orders open units by priority descending", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "r", kind: "review" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "c", kind: "continue" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "i", kind: "implement" }));
    const result = await view();
    assert.deepEqual(
      result.ideas.map((i) => i.id),
      ["c", "i", "r"],
    );
    const priorities = result.ideas.map((i) => i.priority);
    assert.deepEqual(
      priorities,
      [...priorities].sort((a, b) => b - a),
    );
  });

  it("view_idler_ideas renders a closed unit with stage null and its closedReason", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h", kind: "review", blocked: true }));
    vi.setSystemTime(T0 + 15 * DAY);
    await list();
    const res = await callTool(createViewIdeasTool(sdk), {
      stage: undefined,
      open: false,
      idPrefix: undefined,
      limit: undefined,
      offset: undefined,
    });
    const body = z
      .object({
        ideas: z.array(
          z.object({ id: z.string(), stage: z.string().nullable(), closedReason: z.string() }),
        ),
      })
      .parse(JSON.parse(res.content[0]?.text ?? "{}"));
    assert.deepEqual(body.ideas, [{ id: "h", stage: null, closedReason: "no human activity" }]);
  });

  it("set_idler_config ttlDays patches only the given stages", async () => {
    const res = await invoke(createSetConfigTool(sdk), cfgArgs({ ttlDays: { human: 30 } }));
    assert.equal(res.ok, true);
    assert.deepEqual((await loadConfig(sdk)).ttlDays, { candidate: 7, idler: 7, human: 30 });
  });

  it("read_activity reports open units by stage and the window's closed / expired counts", async () => {
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "h", kind: "review", blocked: true }));
    vi.setSystemTime(T0 + 15 * DAY);
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "c", kind: "triage" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "i", kind: "implement" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "i2", kind: "implement" }));
    await invoke(createUpsertIdeaTool(sdk), ideaArgs({ id: "i2", kind: "none", open: false }));
    await list();

    const res = await callTool(createReadActivityTool(sdk), {});
    const body = z
      .object({
        ledger: z.object({
          candidate: z.number(),
          idler: z.number(),
          human: z.number(),
          closed: z.number(),
          expired: z.number(),
        }),
      })
      .parse(JSON.parse(res.content[0]?.text ?? "{}"));
    assert.deepEqual(body.ledger, { candidate: 1, idler: 1, human: 0, closed: 1, expired: 1 });
  });
});

describe("idler ledger replay", () => {
  const NOW = Date.parse("2026-03-01T00:00:00.000Z");
  const DAY = 86_400_000;
  let tempDir: string;
  let sdk: ClackSdk;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    tempDir = await mkdtemp(join(tmpdir(), "idler-replay-"));
    sdk = buildSdk(tempDir, statefulMemory({ stampFromClock: true }));
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(tempDir, { recursive: true, force: true });
  });

  async function seedLegacy(prefix: string, count: number, priority: number, daysAgo: number) {
    vi.setSystemTime(NOW - daysAgo * DAY);
    for (let i = 0; i < count; i++) {
      const id = `${prefix}${i}`;
      await sdk.memory.remember({ id, what: id });
      await sdk.memory
        .data(idlerSlotSchema)
        .merge(id, { priority, open: true, whereWeAre: "", cursorsByRefId: {} });
    }
  }

  const bodyOf = (res: ToolCallResult): unknown => JSON.parse(res.content[0]?.text ?? "{}");

  const listedSchema = listResultSchema.extend({
    ideas: z.array(z.object({ id: z.string(), stage: z.string(), priority: z.number() })),
  });

  const activitySchema = z.object({
    entries: z.array(z.object({ kind: z.string() })),
    ledger: z.object({
      candidate: z.number(),
      idler: z.number(),
      human: z.number(),
      closed: z.number(),
      expired: z.number(),
    }),
  });

  it("a stalled night of legacy units expires the stale ones and leaves fresh work workable", async () => {
    await seedLegacy("continue:", 1, 400, 20);
    await seedLegacy("triage-old:", 37, 350, 20);
    await seedLegacy("blocked:", 170, -650, 20);
    await seedLegacy("triage-10d:", 100, 300, 10);
    await seedLegacy("triage-2d:", 15, 300, 2);
    await seedLegacy("implement:", 3, 200, 1);
    vi.setSystemTime(NOW);

    const listTool = createListTopIdeasTool(sdk);
    const listed = listedSchema.parse(bodyOf(await callTool(listTool, topArgs())));
    assert.equal(listed.expiredNow, 1 + 37 + 170 + 100);
    assert.ok(listed.ideas.length > 0);
    for (const idea of listed.ideas) {
      assert.ok(["candidate", "idler"].includes(idea.stage), `unexpected stage ${idea.stage}`);
    }
    assert.equal(listed.workable, 15 + 3);
    assert.equal(listed.ideas[0].priority, 300);
    assert.match(listed.ideas[0].id, /^triage-2d:/);

    const activity = activitySchema.parse(bodyOf(await callTool(createReadActivityTool(sdk), {})));
    assert.equal(activity.entries.filter((e) => e.kind === "expired").length, 308);
    assert.deepEqual(activity.ledger, {
      candidate: 15,
      idler: 3,
      human: 0,
      closed: 0,
      expired: 308,
    });

    const outcome = await callTool(createRecordFireOutcomeTool(sdk), {
      outcome: "empty",
      asyncKey: undefined,
    });
    assert.equal(outcome.isError, true);

    const second = listResultSchema.parse(bodyOf(await callTool(listTool, topArgs())));
    assert.equal(second.expiredNow, undefined);
  });
});

describe("idler fetch-instructions tools", () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "idler-fetch-"));
  });
  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("read returns the shipped default when never edited", async () => {
    const sdk = buildSdk(tempDir);
    const payload = await invoke(createReadFetchInstructionsTool(sdk), {});
    assert.equal(payload.content, DEFAULT_FETCH_INSTRUCTIONS);
  });

  it("update overwrites the file; read returns the new content", async () => {
    const sdk = buildSdk(tempDir);
    const updated = await invoke(createUpdateFetchInstructionsTool(sdk), {
      content: "# Custom sourcing\nLook at #bugs only.",
    });
    assert.equal(updated.ok, true);

    const payload = await invoke(createReadFetchInstructionsTool(sdk), {});
    assert.equal(payload.content, "# Custom sourcing\nLook at #bugs only.");
  });
});
