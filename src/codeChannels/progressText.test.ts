import { afterEach, describe, expect, it, vi } from "vitest";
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

  describe("while a recording runs", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("replaces the worker line with the recording, its minutes and its last five steps", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:12:40.000Z"));
      const text = progressText({
        entry: { ...ENTRY, prUrl: "https://github.com/o/r/pull/9" },
        active: change({ status: "executing" }),
        milestones: ["Pushed"],
        recording: {
          focus: "the login flow",
          startedAt: new Date("2026-01-01T00:00:00.000Z"),
          steps: ["s1", "s2", "s3", "s4", "s5", "s6"],
        },
      });
      expect(text).toBe(
        [
          t("codeChannels.progress_recording", { focus: "the login flow", minutes: 12 }),
          t("codeChannels.progress_recording_steps"),
          "• s2",
          "• s3",
          "• s4",
          "• s5",
          "• s6",
          t("codeChannels.progress_milestones"),
          "• Pushed",
          t("codeChannels.progress_pr", { prUrl: "https://github.com/o/r/pull/9" }),
        ].join("\n"),
      );
      expect(text).not.toContain(t("codeChannels.progress_worker_idle"));
    });

    it("omits the steps heading without steps and never counts negative minutes", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      const text = progressText({
        entry: ENTRY,
        active: undefined,
        milestones: [],
        recording: { focus: "x", startedAt: new Date("2026-01-01T00:05:00.000Z"), steps: [] },
      });
      expect(text.split("\n")[0]).toBe(
        t("codeChannels.progress_recording", { focus: "x", minutes: 0 }),
      );
      expect(text).not.toContain(t("codeChannels.progress_recording_steps"));
      expect(text).not.toContain(t("codeChannels.progress_worker_none"));
    });

    it("says a recording is starting before its run is tracked", () => {
      const text = progressText({
        entry: ENTRY,
        active: change(),
        milestones: [],
        recording: "starting",
      });
      expect(text).toBe(
        [
          t("codeChannels.progress_recording_starting"),
          t("codeChannels.progress_no_milestones"),
          t("codeChannels.progress_no_pr"),
        ].join("\n"),
      );
    });
  });
});
