import { describe, it, expect, vi } from "vitest";
import type { Action, ChangeAction, PostToAction, ResponseSnapshot } from "../../types.js";
import type { Config } from "../../../config.js";
import { stub } from "../../../testStubs.js";
import {
  persistPostToSnapshots,
  collectActionErrors,
  stampChangeAutoTestOffers,
  walkBatchActions,
} from "./actions.js";
import { createIntentStore } from "../../server.js";

function postTo(overrides: Partial<PostToAction>): PostToAction {
  return {
    type: "post_to",
    blocks: [{ type: "section", text: { type: "mrkdwn", text: "Body" } }],
    creation_context: "test",
    ...overrides,
  };
}

describe("persistPostToSnapshots", () => {
  it("persists a chart alongside blocks and table", async () => {
    const persistSnapshot = vi.fn<(id: string, snapshot: ResponseSnapshot) => Promise<void>>(
      async () => {},
    );
    const chart = { chart_type: "pie" as const, segments: [{ label: "A", value: 1 }] };
    const action = postTo({
      table: { type: "table", rows: [[{ type: "raw_text", text: "A" }]] },
      chart,
    });

    await persistPostToSnapshots([action], persistSnapshot);

    expect(persistSnapshot).toHaveBeenCalledTimes(1);
    const snapshot = persistSnapshot.mock.calls[0][1];
    expect(snapshot.chart).toEqual(chart);
    expect(snapshot.table).toBeDefined();
    expect(action._snapshotId).toBeDefined();
  });

  it("omits the chart from the snapshot when absent", async () => {
    const persistSnapshot = vi.fn<(id: string, snapshot: ResponseSnapshot) => Promise<void>>(
      async () => {},
    );
    await persistPostToSnapshots([postTo({})], persistSnapshot);
    const snapshot = persistSnapshot.mock.calls[0][1];
    expect("chart" in snapshot).toBe(false);
  });

  it("skips non-post_to actions", async () => {
    const persistSnapshot = vi.fn<(id: string, snapshot: ResponseSnapshot) => Promise<void>>(
      async () => {},
    );
    const followup: Action = { type: "followup", label: "Next", prompt: "..." };
    await persistPostToSnapshots([followup], persistSnapshot);
    expect(persistSnapshot).not.toHaveBeenCalled();
  });
});

describe("collectActionErrors - followed-thread blocking", () => {
  const blockedThreads = [
    { channel: "C001", threadTs: "1234567890.000001" },
    { channel: "C002", threadTs: "1234567890.000002" },
  ];

  it("rejects auto post_to targeting a blocked thread without user_requested", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      {
        actions: [
          postTo({
            auto: true,
            channel: "C001",
            thread_ts: "1234567890.000001",
          }),
        ],
      },
      intentStore,
      { blockedFollowedThreads: blockedThreads },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("FOLLOWED READ-ONLY SOURCE");
    expect(errors[0]).toContain("user_requested: true");
  });

  it("rejects staged button post_to targeting a blocked thread without user_requested", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      {
        actions: [
          postTo({
            channel: "C001",
            thread_ts: "1234567890.000001",
          }),
        ],
      },
      intentStore,
      { blockedFollowedThreads: blockedThreads },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("FOLLOWED READ-ONLY SOURCE");
  });

  it("allows post_to targeting a blocked thread with user_requested: true", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      {
        actions: [
          postTo({
            channel: "C001",
            thread_ts: "1234567890.000001",
            user_requested: true,
          }),
        ],
      },
      intentStore,
      { blockedFollowedThreads: blockedThreads },
    );
    expect(errors).toHaveLength(0);
  });

  it("allows post_to to blocked channel without thread_ts (top-level)", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      {
        actions: [
          postTo({
            channel: "C001",
          }),
        ],
      },
      intentStore,
      { blockedFollowedThreads: blockedThreads },
    );
    expect(errors).toHaveLength(0);
  });

  it("allows post_to to blocked channel with different thread_ts", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      {
        actions: [
          postTo({
            channel: "C001",
            thread_ts: "9999999999.999999",
          }),
        ],
      },
      intentStore,
      { blockedFollowedThreads: blockedThreads },
    );
    expect(errors).toHaveLength(0);
  });

  it("allows post_to when blockedFollowedThreads is undefined", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      {
        actions: [
          postTo({
            channel: "C001",
            thread_ts: "1234567890.000001",
          }),
        ],
      },
      intentStore,
      {},
    );
    expect(errors).toHaveLength(0);
  });
});

describe("collectActionErrors - channel-conversation continuity", () => {
  it("rejects a threaded post_to into the continuation channel", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      { actions: [postTo({ channel: "C0EXAMPLE01", thread_ts: "1700000000.000100" })] },
      intentStore,
      { continuationChannel: "C0EXAMPLE01" },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("breaks the conversation's continuity");
  });

  it("allows a top-level post_to into the continuation channel", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      { actions: [postTo({ channel: "C0EXAMPLE01" })] },
      intentStore,
      { continuationChannel: "C0EXAMPLE01" },
    );
    expect(errors.some((e) => e.includes("breaks the conversation's continuity"))).toBe(false);
  });

  it("allows a threaded post_to into a different channel", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      { actions: [postTo({ channel: "C0EXAMPLE02", thread_ts: "1700000000.000100" })] },
      intentStore,
      { continuationChannel: "C0EXAMPLE01" },
    );
    expect(errors.some((e) => e.includes("breaks the conversation's continuity"))).toBe(false);
  });

  it("allows a same-channel threaded post_to when no continuation channel is set", () => {
    const intentStore = createIntentStore();
    const { errors } = collectActionErrors(
      { actions: [postTo({ channel: "C0EXAMPLE01", thread_ts: "1700000000.000100" })] },
      intentStore,
      {},
    );
    expect(errors.some((e) => e.includes("breaks the conversation's continuity"))).toBe(false);
  });
});

describe("collectActionErrors - list_items_delete", () => {
  function stageDeletion(intentStore: ReturnType<typeof createIntentStore>): string {
    return intentStore.stage({
      type: "list_items_delete",
      listId: "F0456ABC",
      items: [{ id: "Rec1", label: "Buy milk" }],
    });
  }

  it("accepts an action whose ref resolves to a staged deletion", () => {
    const intentStore = createIntentStore();
    const ref = stageDeletion(intentStore);

    const { errors } = collectActionErrors(
      { actions: [{ type: "list_items_delete", ref }] },
      intentStore,
      {},
    );

    expect(errors).toEqual([]);
  });

  it("rejects an action with an unknown ref", () => {
    const { errors } = collectActionErrors(
      { actions: [{ type: "list_items_delete", ref: "nope" }] },
      createIntentStore(),
      {},
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Action type "list_items_delete" references unknown ref "nope"');
  });

  it("rejects a ref staged as another intent type", () => {
    const intentStore = createIntentStore();
    const ref = intentStore.stage({ type: "update", sessionId: "s1", instructions: "go" });

    const { errors } = collectActionErrors(
      { actions: [{ type: "list_items_delete", ref }] },
      intentStore,
      {},
    );

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('is a "update" intent but action type is "list_items_delete"');
  });

  it("rejects a staged deletion that no action references", () => {
    const intentStore = createIntentStore();
    const ref = stageDeletion(intentStore);

    const { errors } = collectActionErrors({ actions: [] }, intentStore, {});

    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain(`You staged a "list_items_delete" intent (ref: ${ref})`);
  });
});

describe("stampChangeAutoTestOffers", () => {
  function autoTestConfig(overrides: {
    autoTest?: "off" | "ask" | "always";
    codeChannelsEnabled?: boolean;
    testerEnabled?: boolean;
  }): Config {
    return stub<Config>({
      codeChannels: {
        enabled: overrides.codeChannelsEnabled ?? true,
        ...(overrides.autoTest && { autoTest: overrides.autoTest }),
      },
      tester: { enabled: overrides.testerEnabled ?? true },
    });
  }

  function stampOne(config: Config, kind?: "test" | "implement"): ChangeAction {
    const intentStore = createIntentStore();
    const ref = intentStore.stage({
      type: "change",
      branch: "feat/x",
      description: "Do x",
      repo: "repo",
      ...(kind && { kind }),
    });
    const action: ChangeAction = { type: "change", ref };
    stampChangeAutoTestOffers(walkBatchActions({ actions: [action] }), intentStore, config);
    return action;
  }

  it("stamps an implement change in ask mode", () => {
    expect(stampOne(autoTestConfig({ autoTest: "ask" }))._offerAutoTest).toBe(true);
    expect(stampOne(autoTestConfig({ autoTest: "ask" }), "implement")._offerAutoTest).toBe(true);
  });

  it("does not stamp a test-kind change", () => {
    expect(stampOne(autoTestConfig({ autoTest: "ask" }), "test")._offerAutoTest).toBeUndefined();
  });

  it.each([
    ["off mode", { autoTest: "off" as const }],
    ["always mode", { autoTest: "always" as const }],
    ["unset mode", {}],
    ["code channels off", { autoTest: "ask" as const, codeChannelsEnabled: false }],
    ["tester off", { autoTest: "ask" as const, testerEnabled: false }],
  ])("stamps nothing with %s", (_name, overrides) => {
    expect(stampOne(autoTestConfig(overrides))._offerAutoTest).toBeUndefined();
  });
});
