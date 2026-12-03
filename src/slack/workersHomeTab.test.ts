import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";
import type { ContainerBlock, KnownBlock } from "@slack/types";
import type { ActiveWorker } from "../changes/activeState.js";
import type {
  ActiveTesterRun,
  getQueuedTesterRuns as GetQueuedTesterRuns,
} from "../tester/concurrency.js";
import type {
  WorkerPoolRepoSnapshot,
  WorkerPoolSnapshot,
  WorkerSnapshotEntry,
} from "../workers/index.js";
import { _setLanguageOverrideForTesting } from "../i18n/t.js";
import {
  buildRepoLines,
  buildWorkersSection,
  formatWorkerCounts,
  WORKERS_MODAL_MAX_BLOCKS,
  type WorkersSectionDeps,
} from "./workersHomeTab.js";

let getWorkerPoolSnapshot: Mock<() => WorkerPoolSnapshot>;
let getActiveWorkers: Mock<() => ActiveWorker[]>;
let getActiveTesterRuns: Mock<() => ActiveTesterRun[]>;
let getQueuedTesterRuns: Mock<typeof GetQueuedTesterRuns>;
let deps: WorkersSectionDeps;

beforeEach(() => {
  _setLanguageOverrideForTesting("en");
  getWorkerPoolSnapshot = vi.fn<() => WorkerPoolSnapshot>(() => ({ reusable: false, byRepo: [] }));
  getActiveWorkers = vi.fn<() => ActiveWorker[]>(() => []);
  getActiveTesterRuns = vi.fn<() => ActiveTesterRun[]>(() => []);
  getQueuedTesterRuns = vi.fn<typeof GetQueuedTesterRuns>(() => []);
  deps = { getWorkerPoolSnapshot, getActiveWorkers, getActiveTesterRuns, getQueuedTesterRuns };
});

afterEach(() => {
  _setLanguageOverrideForTesting(null);
});

function change(overrides: Partial<ActiveWorker> = {}): ActiveWorker {
  return {
    id: "w1",
    userId: "U001",
    status: "executing",
    description: "Fix the bug",
    branch: "fix/bug-123",
    repo: "my-repo",
    channel: "C123",
    threadTs: "1700000000.000001",
    startedAt: new Date(),
    waiting: false,
    lastActivityAt: new Date(),
    ...overrides,
  };
}

function worker(overrides: Partial<WorkerSnapshotEntry> = {}): WorkerSnapshotEntry {
  return {
    id: "worker-1",
    status: "idle",
    currentBranch: "feat/x",
    claimedBy: null,
    setupComplete: true,
    setupVersionHash: null,
    lastUsedAt: new Date("2026-04-01"),
    createdAt: new Date("2026-04-01"),
    ...overrides,
  };
}

function repoSnapshot(overrides: Partial<WorkerPoolRepoSnapshot> = {}): WorkerPoolRepoSnapshot {
  return {
    repo: "alpha",
    idle: 0,
    busy: 0,
    initializing: 0,
    quarantined: 0,
    failed: 0,
    queueDepth: 0,
    workers: [],
    queued: [],
    ...overrides,
  };
}

function reusable(...byRepo: WorkerPoolRepoSnapshot[]): void {
  getWorkerPoolSnapshot.mockReturnValue({ reusable: true, byRepo });
}

function containers(blocks: KnownBlock[]): ContainerBlock[] {
  return blocks.filter((b): b is ContainerBlock => b.type === "container");
}

function titleOf(c: ContainerBlock): string {
  const section = c.rich_text_title?.elements[0];
  if (section?.type !== "rich_text_section") return "";
  const el = section.elements[0];
  return el?.type === "text" ? el.text : "";
}

function childText(block: ContainerBlock["child_blocks"][number]): string {
  if (block.type === "section") return block.text?.text ?? "";
  if (block.type === "context") {
    return block.elements
      .map((e) => ("text" in e && typeof e.text === "string" ? e.text : ""))
      .join("");
  }
  return "";
}

function sectionTexts(blocks: KnownBlock[]): string[] {
  return blocks.flatMap((b) => (b.type === "section" && b.text ? [b.text.text] : []));
}

function contextTexts(blocks: KnownBlock[]): string[] {
  return blocks.flatMap((b) =>
    b.type === "context" ? b.elements.flatMap((e) => (e.type === "mrkdwn" ? [e.text] : [])) : [],
  );
}

describe("buildWorkersSection (disposable mode)", () => {
  it("starts with a 'Workers' header", () => {
    const blocks = buildWorkersSection(deps);
    expect(blocks[0]).toMatchObject({ type: "header", text: { text: "Workers" } });
  });

  it("shows empty state with no container when there are no active changes", () => {
    const blocks = buildWorkersSection(deps);
    expect(sectionTexts(blocks).some((t) => t.includes("No active change requests"))).toBe(true);
    expect(containers(blocks)).toHaveLength(0);
  });

  it("displays change details inside the repo container", () => {
    getActiveWorkers.mockReturnValue([change()]);
    const [c] = containers(buildWorkersSection(deps));
    const text = c.child_blocks.map(childText).find((t) => t.includes("Fix the bug"));
    expect(text).toBeDefined();
    expect(text).toContain("fix/bug-123");
    expect(text).toContain("my-repo");
    expect(text).toContain("Executing");
  });

  it("includes PR link when available", () => {
    getActiveWorkers.mockReturnValue([
      change({ status: "reviewing", prUrl: "https://github.com/org/repo/pull/42" }),
    ]);
    const [c] = containers(buildWorkersSection(deps));
    expect(c.child_blocks.map(childText).join("\n")).toContain("View PR");
  });

  it("groups changes by repo in first-seen order with active/failed subtitles", () => {
    getActiveWorkers.mockReturnValue([
      change({ id: "a", repo: "zeta", description: "Z1" }),
      change({ id: "b", repo: "alpha", description: "A1", status: "failed" }),
      change({ id: "c", repo: "zeta", description: "Z2" }),
    ]);
    const cs = containers(buildWorkersSection(deps));
    expect(cs.map(titleOf)).toEqual(["zeta", "alpha"]);
    expect(cs[0].child_blocks).toHaveLength(2);
    expect(cs[0].subtitle?.text).toBe("🔨 2 active");
    expect(cs[0].default_collapsed).toBe(true);
    expect(cs[1].subtitle?.text).toBe("❌ 1 failed");
  });

  it("expands a repo with a failed change", () => {
    getActiveWorkers.mockReturnValue([change({ status: "failed" })]);
    const [c] = containers(buildWorkersSection(deps));
    expect(c.is_collapsible).toBe(true);
    expect(c.default_collapsed).toBe(false);
  });

  it("ends with a divider", () => {
    const blocks = buildWorkersSection(deps);
    expect(blocks[blocks.length - 1].type).toBe("divider");
  });
});

describe("buildWorkersSection (reusable mode)", () => {
  it("renders 'no workers yet' with no container when pool is reusable but empty", () => {
    reusable();
    const blocks = buildWorkersSection(deps);
    expect(sectionTexts(blocks).some((t) => /No workers provisioned yet/.test(t))).toBe(true);
    expect(containers(blocks)).toHaveLength(0);
  });

  it("shows an active tester run as a testing line", () => {
    reusable();
    getActiveTesterRuns.mockReturnValue([
      {
        sessionId: "s1",
        repo: "my-repo",
        branch: "feature/login",
        slot: 2,
        exclusiveRepo: false,
        startedAt: new Date(),
      },
    ]);
    const rendered = JSON.stringify(buildWorkersSection(deps));
    expect(rendered).toContain("1 testing");
    expect(rendered).toContain("feature/login");
    expect(rendered).toContain("slot 2");
  });

  it("shows active and queued tester runs on one line", () => {
    reusable();
    getActiveTesterRuns.mockReturnValue([
      {
        sessionId: "s1",
        repo: "my-repo",
        branch: "feature/login",
        slot: 1,
        exclusiveRepo: false,
        startedAt: new Date(),
      },
    ]);
    getQueuedTesterRuns.mockReturnValue([
      {
        sessionId: "s2",
        repo: "my-repo",
        branch: "feature/a",
        position: 1,
        enqueuedAt: new Date(),
      },
      { sessionId: "s3", repo: "other", branch: "feature/b", position: 2, enqueuedAt: new Date() },
    ]);
    const lines = contextTexts(buildWorkersSection(deps)).filter((text) => text.startsWith("🎬"));
    expect(lines).toEqual([
      "🎬 1 testing — my-repo `feature/login` · slot 1; 2 waiting — my-repo `feature/a` (#1), other `feature/b` (#2)",
    ]);
  });

  it("shows the queued part alone when no tester run is active", () => {
    reusable();
    getQueuedTesterRuns.mockReturnValue([
      {
        sessionId: "s2",
        repo: "my-repo",
        branch: "feature/a",
        position: 1,
        enqueuedAt: new Date(),
      },
    ]);
    const lines = contextTexts(buildWorkersSection(deps)).filter((text) => text.startsWith("🎬"));
    expect(lines).toEqual(["🎬 1 waiting — my-repo `feature/a` (#1)"]);
  });

  it("shows no tester line when no tester run is active or queued", () => {
    reusable();
    const rendered = JSON.stringify(buildWorkersSection(deps));
    expect(rendered).not.toContain("testing");
    expect(rendered).not.toContain("🎬");
  });

  it("renders one container per repo with titles and children", () => {
    reusable(
      repoSnapshot({ repo: "alpha", idle: 1, workers: [worker({ id: "worker-1" })] }),
      repoSnapshot({
        repo: "beta",
        busy: 2,
        workers: [
          worker({ id: "worker-2", status: "busy", claimedBy: "sess-9" }),
          worker({ id: "worker-3", status: "busy" }),
        ],
      }),
    );
    const cs = containers(buildWorkersSection(deps));
    expect(cs.map(titleOf)).toEqual(["alpha", "beta"]);
    expect(cs[0].rich_text_title?.elements[0]).toMatchObject({
      type: "rich_text_section",
      elements: [{ type: "text", text: "alpha", style: { bold: true } }],
    });
    expect(cs[0].child_blocks).toHaveLength(1);
    expect(childText(cs[0].child_blocks[0])).toContain("`worker-1`");
    expect(cs[1].child_blocks).toHaveLength(2);
    expect(childText(cs[1].child_blocks[0])).toContain("session `sess-9`");
  });

  it("omits zero counts from the subtitle", () => {
    reusable(repoSnapshot({ idle: 1, busy: 2 }));
    const [c] = containers(buildWorkersSection(deps));
    expect(c.subtitle).toEqual({ type: "mrkdwn", text: "🟢 1 idle · 🛠️ 2 busy" });
  });

  it("omits the subtitle when every count is zero", () => {
    reusable(repoSnapshot());
    const [c] = containers(buildWorkersSection(deps));
    expect(c.subtitle).toBeUndefined();
    expect(childText(c.child_blocks[0])).toContain("No workers");
  });

  it("collapses a busy-only repo by default", () => {
    reusable(repoSnapshot({ busy: 1, workers: [worker({ status: "busy" })] }));
    const [c] = containers(buildWorkersSection(deps));
    expect(c.is_collapsible).toBe(true);
    expect(c.default_collapsed).toBe(true);
    expect(c.width).toBe("full");
  });

  it("expands a quarantined repo with the Discard button inside its children", () => {
    reusable(
      repoSnapshot({
        quarantined: 2,
        workers: [
          worker({ id: "worker-1", status: "quarantined" }),
          worker({ id: "worker-2", status: "quarantined", currentBranch: null }),
        ],
      }),
    );
    const [c] = containers(buildWorkersSection(deps));
    expect(c.default_collapsed).toBe(false);
    const values = c.child_blocks.flatMap((b) =>
      b.type === "section" &&
      b.accessory?.type === "button" &&
      b.accessory.action_id === "clack_clear_quarantine"
        ? [b.accessory.value]
        : [],
    );
    expect(values.sort()).toEqual(["alpha/worker-1", "alpha/worker-2"]);
  });

  it("expands a failed-only repo without a Discard button", () => {
    reusable(repoSnapshot({ failed: 1, workers: [worker({ status: "failed" })] }));
    const [c] = containers(buildWorkersSection(deps));
    expect(c.default_collapsed).toBe(false);
    expect(c.child_blocks.some((b) => b.type === "section" && b.accessory)).toBe(false);
  });

  it("renders queued requests as context children", () => {
    reusable(
      repoSnapshot({
        busy: 3,
        queueDepth: 2,
        queued: [
          {
            sessionId: "sess-1",
            branch: "feat/queued-1",
            enqueuedAt: new Date("2026-04-01T12:00:00Z"),
          },
          {
            sessionId: "sess-2",
            branch: "feat/queued-2",
            enqueuedAt: new Date("2026-04-01T12:01:00Z"),
          },
        ],
      }),
    );
    const [c] = containers(buildWorkersSection(deps));
    const queued = c.child_blocks.filter(
      (b) => b.type === "context" && childText(b).includes("queued:"),
    );
    expect(queued).toHaveLength(2);
    expect(childText(queued[0])).toContain(
      `<!date^${Math.floor(Date.parse("2026-04-01T12:00:00Z") / 1000)}^{time}|`,
    );
    expect(c.subtitle?.text).toBe("🛠️ 3 busy · 📑 2 queued");
  });

  it("caps 14 lines at 10 children, urgent lines first, with a 'View all' overflow", () => {
    const workers = Array.from({ length: 13 }, (_, i) =>
      worker({ id: `worker-${i + 1}`, status: "busy" }),
    );
    workers.push(worker({ id: "worker-q", status: "quarantined" }));
    reusable(repoSnapshot({ busy: 13, quarantined: 1, workers }));
    const [c] = containers(buildWorkersSection(deps));
    expect(c.child_blocks).toHaveLength(10);
    expect(childText(c.child_blocks[0])).toContain("`worker-q`");
    const more = c.child_blocks[9];
    expect(childText(more)).toBe("…and 5 more");
    expect(more).toMatchObject({
      type: "section",
      accessory: {
        type: "button",
        text: { type: "plain_text", text: "View all" },
        action_id: "clack_workers_view_all",
        value: "alpha",
      },
    });
  });

  it("caps 11 quarantined workers at 9 lines plus a '2 more' child", () => {
    const workers = Array.from({ length: 11 }, (_, i) =>
      worker({ id: `worker-${i + 1}`, status: "quarantined" }),
    );
    reusable(repoSnapshot({ quarantined: 11, workers }));
    const [c] = containers(buildWorkersSection(deps));
    expect(c.child_blocks).toHaveLength(10);
    expect(c.child_blocks.slice(0, 9).every((b) => childText(b).includes("worker-"))).toBe(true);
    expect(childText(c.child_blocks[9])).toBe("…and 2 more");
  });

  it("ends with a divider", () => {
    reusable(repoSnapshot());
    const blocks = buildWorkersSection(deps);
    expect(blocks[blocks.length - 1].type).toBe("divider");
  });
});

describe("formatWorkerCounts", () => {
  beforeEach(() => {
    _setLanguageOverrideForTesting("en");
  });

  it("joins non-zero counts in key order", () => {
    expect(formatWorkerCounts({ queued: 1, idle: 2, failed: 0 })).toBe("🟢 2 idle · 📑 1 queued");
  });

  it("returns an empty string when every count is zero", () => {
    expect(formatWorkerCounts({ idle: 0 })).toBe("");
  });

  it("keeps all six reusable counts at 999 within 150 characters", () => {
    const text = formatWorkerCounts({
      idle: 999,
      busy: 999,
      initializing: 999,
      quarantined: 999,
      failed: 999,
      queued: 999,
    });
    expect(text.length).toBeLessThanOrEqual(150);
    expect(text).toContain("999 idle");
  });

  it("keeps all six reusable counts at 999 within 150 characters in French", () => {
    _setLanguageOverrideForTesting("fr");
    const text = formatWorkerCounts({
      idle: 999,
      busy: 999,
      initializing: 999,
      quarantined: 999,
      failed: 999,
      queued: 999,
    });
    expect(text.length).toBeLessThanOrEqual(150);
    expect(text).toContain("999 inactif(s)");
  });
});

describe("buildRepoLines", () => {
  it("returns every reusable line for the repo, Discard buttons and queued lines included", () => {
    const workers = Array.from({ length: 11 }, (_, i) =>
      worker({ id: `worker-${i + 1}`, status: i === 0 ? "quarantined" : "busy" }),
    );
    reusable(
      repoSnapshot({
        repo: "alpha",
        workers,
        queued: [{ sessionId: "sess-1", branch: "feat/q", enqueuedAt: new Date("2026-04-01") }],
      }),
      repoSnapshot({ repo: "beta", workers: [worker({ id: "worker-b" })] }),
    );
    const lines = buildRepoLines(deps, "alpha");
    expect(lines).toHaveLength(12);
    expect(lines[0]).toMatchObject({
      type: "section",
      accessory: { action_id: "clack_clear_quarantine", value: "alpha/worker-1" },
    });
    expect(JSON.stringify(lines)).toContain("feat/q");
    expect(JSON.stringify(lines)).not.toContain("worker-b");
  });

  it("returns only that repo's changes in disposable mode", () => {
    getActiveWorkers.mockReturnValue([
      change({ id: "a", repo: "zeta", description: "Z1" }),
      change({ id: "b", repo: "alpha", description: "A1" }),
      change({ id: "c", repo: "zeta", description: "Z2" }),
    ]);
    const lines = buildRepoLines(deps, "zeta");
    expect(lines).toHaveLength(2);
    expect(sectionTexts(lines).join("\n")).toContain("Z1");
    expect(sectionTexts(lines).join("\n")).toContain("Z2");
    expect(sectionTexts(lines).join("\n")).not.toContain("A1");
  });

  it("returns [] for an unknown repo", () => {
    reusable(repoSnapshot({ repo: "alpha", workers: [worker()] }));
    expect(buildRepoLines(deps, "nope")).toEqual([]);
  });

  it("caps 120 lines at the modal limit, ending with a 'not shown' line", () => {
    const workers = Array.from({ length: 120 }, (_, i) =>
      worker({ id: `worker-${i + 1}`, status: "busy" }),
    );
    reusable(repoSnapshot({ repo: "alpha", workers }));
    const lines = buildRepoLines(deps, "alpha");
    expect(lines).toHaveLength(WORKERS_MODAL_MAX_BLOCKS);
    expect(WORKERS_MODAL_MAX_BLOCKS).toBe(100);
    const last = lines[lines.length - 1];
    expect(last).toMatchObject({
      type: "context",
      elements: [{ type: "mrkdwn", text: "…and 21 more not shown" }],
    });
  });
});
