import { describe, expect, it } from "vitest";
import type { ActiveChangeState } from "../changes/activeState.js";
import type { ClaudeRunHandle } from "../claude/runHandle.js";
import { t } from "../i18n/t.js";
import { stub } from "../testStubs.js";
import { codeChannelWorkerState, progressText } from "./progressText.js";
import type { CodeChannelEntry } from "./registry.js";

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function change(overrides: Partial<ActiveChangeState> = {}): ActiveChangeState {
  return {
    branch: "clack/fix/x",
    repo: "my-repo",
    description: "Fix x",
    status: "pr_created",
    startedAt: new Date(0),
    lastActivityAt: new Date(0),
    ...overrides,
  };
}

describe("codeChannelWorkerState", () => {
  it("is running with a live handle", () => {
    expect(
      codeChannelWorkerState(change({ status: "executing", handle: stub<ClaudeRunHandle>({}) })),
    ).toBe("running");
  });

  it("is waiting while queued for capacity", () => {
    expect(
      codeChannelWorkerState(change({ status: "executing", waiting: { since: new Date(0) } })),
    ).toBe("waiting");
  });

  it("is failed after a failed run", () => {
    expect(codeChannelWorkerState(change({ status: "failed" }))).toBe("failed");
  });

  it("is idle otherwise", () => {
    expect(codeChannelWorkerState(change())).toBe("idle");
  });
});

describe("progressText", () => {
  it("shows the worker state, the milestones and the change's PR", () => {
    const text = progressText({
      entry: { ...ENTRY, prUrl: "https://github.com/o/r/pull/9" },
      active: change({ status: "executing", prUrl: "https://github.com/o/r/pull/1" }),
      milestones: ["Tests pass", "Pushed"],
    });
    expect(text).toBe(
      [
        t("codeChannels.progress_worker_idle"),
        t("codeChannels.progress_milestones"),
        "• Tests pass",
        "• Pushed",
        t("codeChannels.progress_pr", { prUrl: "https://github.com/o/r/pull/1" }),
      ].join("\n"),
    );
  });

  it("falls back to the registry's PR and says when there are no milestones", () => {
    const text = progressText({
      entry: { ...ENTRY, prUrl: "https://github.com/o/r/pull/9" },
      active: undefined,
      milestones: [],
    });
    expect(text).toBe(
      [
        t("codeChannels.progress_worker_none"),
        t("codeChannels.progress_no_milestones"),
        t("codeChannels.progress_pr", { prUrl: "https://github.com/o/r/pull/9" }),
      ].join("\n"),
    );
  });

  it("says when there is no PR yet", () => {
    const text = progressText({
      entry: ENTRY,
      active: change({ status: "failed" }),
      milestones: [],
    });
    expect(text).toContain(t("codeChannels.progress_worker_failed"));
    expect(text).toContain(t("codeChannels.progress_no_pr"));
  });
});
