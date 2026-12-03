import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import type { ClackSdk } from "../../plugins-sdk/sdk.js";
import { recordChangeOutcome, workFireDecision } from "./changeOutcomes.js";
import { appendActivity } from "./activity.js";
import { evaluateBreaker, loadBreakerState, recordProductive } from "./breaker.js";
import { DEFAULT_CONFIG, loadConfig } from "./config.js";
import { groomBeforeWork } from "./autoPark.js";

vi.mock("./activity.js", () => ({ appendActivity: vi.fn() }));
vi.mock("./autoPark.js", () => ({ groomBeforeWork: vi.fn() }));
vi.mock("./breaker.js", () => ({
  evaluateBreaker: vi.fn(),
  loadBreakerState: vi.fn(),
  recordProductive: vi.fn(),
}));
vi.mock("./config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./config.js")>()),
  loadConfig: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const STATE = { windowKey: "2026-11-16", consecutiveEmpty: 3, pendingAsync: [] };

describe("workFireDecision", () => {
  let sdk: ClackSdk;
  beforeEach(() => {
    sdk = createTestClackSdk("idler", "/unused").sdk;
    vi.mocked(loadConfig).mockResolvedValue(DEFAULT_CONFIG);
    vi.mocked(loadBreakerState).mockResolvedValue(STATE);
    vi.mocked(groomBeforeWork).mockResolvedValue({ skip: false });
  });

  it("skips the fire when the breaker is tripped, naming the empty-fire count", async () => {
    vi.mocked(evaluateBreaker).mockReturnValue({
      tripped: true,
      consecutiveEmpty: 3,
      threshold: 2,
    });
    expect(await workFireDecision(sdk)).toEqual({
      skip: true,
      reason: "night breaker tripped (3 consecutive empty fires)",
    });
    expect(evaluateBreaker).toHaveBeenCalledWith(DEFAULT_CONFIG, STATE, expect.any(Date));
    expect(groomBeforeWork).not.toHaveBeenCalled();
  });

  it("lets the fire run when the breaker is not tripped", async () => {
    vi.mocked(evaluateBreaker).mockReturnValue({
      tripped: false,
      consecutiveEmpty: 1,
      threshold: 2,
    });
    expect(await workFireDecision(sdk)).toEqual({ skip: false });
  });

  it("returns the grooming decision when the breaker is not tripped", async () => {
    vi.mocked(evaluateBreaker).mockReturnValue(undefined);
    const decision = { skip: true, reason: "no workable unit with new activity" };
    vi.mocked(groomBeforeWork).mockResolvedValue(decision);
    expect(await workFireDecision(sdk)).toEqual(decision);
    expect(groomBeforeWork).toHaveBeenCalledWith(sdk, DEFAULT_CONFIG);
  });

  it("lets the fire run when the breaker is disabled", async () => {
    vi.mocked(evaluateBreaker).mockReturnValue(undefined);
    expect(await workFireDecision(sdk)).toEqual({ skip: false });
  });

  it("lets the fire run when the config fails to load", async () => {
    vi.mocked(loadConfig).mockRejectedValue(new Error("bad config"));
    expect(await workFireDecision(sdk)).toEqual({ skip: false });
    expect(evaluateBreaker).not.toHaveBeenCalled();
  });
});

describe("recordChangeOutcome", () => {
  let sdk: ClackSdk;
  beforeEach(() => {
    sdk = createTestClackSdk("idler", "/unused").sdk;
  });

  it("logs a succeeded change with its PR URL and counts it as productive", async () => {
    await recordChangeOutcome(sdk, {
      repo: "org/repo",
      branch: "idler/fix",
      status: "succeeded",
      prUrl: "https://github.com/org/repo/pull/7",
    });
    expect(appendActivity).toHaveBeenCalledWith(sdk, {
      at: expect.any(String),
      kind: "change_succeeded",
      detail: "org/repo idler/fix: https://github.com/org/repo/pull/7",
    });
    expect(recordProductive).toHaveBeenCalledWith(sdk);
  });

  it("records the change's code channel and links it in the detail", async () => {
    await recordChangeOutcome(sdk, {
      repo: "org/repo",
      branch: "idler/fix",
      status: "succeeded",
      prUrl: "https://github.com/org/repo/pull/7",
      codeChannelId: "CCODE1",
    });
    expect(appendActivity).toHaveBeenCalledWith(sdk, {
      at: expect.any(String),
      kind: "change_succeeded",
      detail: "org/repo idler/fix: https://github.com/org/repo/pull/7 (channel: <#CCODE1>)",
      codeChannelId: "CCODE1",
    });
  });

  it.each([
    ["failed", "change_failed"],
    ["errored", "change_failed"],
    ["refused", "change_refused"],
  ] as const)(
    "logs a %s change as %s with its error, without counting it",
    async (status, kind) => {
      await recordChangeOutcome(sdk, { repo: "org/repo", branch: "b", status, error: "boom" });
      expect(appendActivity).toHaveBeenCalledWith(sdk, {
        at: expect.any(String),
        kind,
        detail: "org/repo b: boom",
      });
      expect(recordProductive).not.toHaveBeenCalled();
    },
  );

  it("logs a started change with its code channel, without counting it", async () => {
    await recordChangeOutcome(sdk, {
      repo: "org/repo",
      branch: "idler/fix",
      status: "started",
      codeChannelId: "CCODE1",
    });
    expect(appendActivity).toHaveBeenCalledWith(sdk, {
      at: expect.any(String),
      kind: "change_started",
      detail: "org/repo idler/fix: started (channel: <#CCODE1>)",
      codeChannelId: "CCODE1",
    });
    expect(recordProductive).not.toHaveBeenCalled();
  });

  it("falls back to the status when the outcome has no PR URL or error", async () => {
    await recordChangeOutcome(sdk, { repo: "org/repo", branch: "b", status: "refused" });
    expect(appendActivity).toHaveBeenCalledWith(sdk, {
      at: expect.any(String),
      kind: "change_refused",
      detail: "org/repo b: refused",
    });
  });

  it("logs a busy change without counting it", async () => {
    await recordChangeOutcome(sdk, {
      repo: "org/repo",
      branch: "idler/fix",
      status: "busy",
      codeChannelId: "CCODE1",
    });
    expect(appendActivity).toHaveBeenCalledWith(sdk, {
      at: expect.any(String),
      kind: "change_busy",
      detail: "org/repo idler/fix: busy (channel: <#CCODE1>)",
      codeChannelId: "CCODE1",
    });
    expect(recordProductive).not.toHaveBeenCalled();
  });
});
