import { describe, it, expect } from "vitest";
import { createQuestionReplayGate } from "./questionReplayGate.js";
import { createFakeSdk, type FakeSdkOverrides } from "./testHelpers.fakeSdk.js";
import type { TriviaGame } from "./core/configTypes.js";

function makeGame(overrides: Partial<TriviaGame> = {}): TriviaGame {
  return {
    name: "daily",
    channel: "C123",
    questionCron: "0 10 * * *",
    revealCron: "0 16 * * *",
    lockCron: "0 15 * * *",
    timezone: "UTC",
    ...overrides,
  };
}

function makeGate(game: TriviaGame | undefined, now: Date, overrides: FakeSdkOverrides = {}) {
  const { sdk } = createFakeSdk(overrides);
  const gate = createQuestionReplayGate(
    sdk,
    () => game,
    () => now,
  );
  return { sdk, gate };
}

const TODAY_SLOT = new Date("2026-06-10T10:00:00.000Z");

describe("trivia question replay gate", () => {
  it("allows a regular fire without evaluating the guards", async () => {
    // Too close to the deadline AND an unparseable cron: either would decline a replay.
    const { sdk, gate } = makeGate(
      makeGame({ lockCron: "not a cron" }),
      new Date("2026-06-10T14:33:00.000Z"),
    );

    await expect(gate({})).resolves.toEqual({ skip: false });
    expect(sdk.dmOwner).not.toHaveBeenCalled();
    expect(sdk.logger.error).not.toHaveBeenCalled();
  });

  it("allows a short-outage replay inside the recovery window, without a DM", async () => {
    // 10:33, lock at 15:00: next question fire is tomorrow (after the deadline)
    // and 10:33 + 2h = 12:33 ≤ 15:00.
    const { sdk, gate } = makeGate(makeGame(), new Date("2026-06-10T10:33:00.000Z"));

    await expect(gate({ replayOf: TODAY_SLOT })).resolves.toEqual({ skip: false });
    expect(sdk.dmOwner).not.toHaveBeenCalled();
  });

  it("declines and DMs the owner when less than 2h remain before the deadline", async () => {
    const { sdk, gate } = makeGate(makeGame(), new Date("2026-06-10T14:33:00.000Z"));

    await expect(gate({ replayOf: TODAY_SLOT })).resolves.toEqual({
      skip: true,
      reason: "too close to deadline",
    });
    expect(sdk.dmOwner.mock.calls).toEqual([["catchup.quiz_lost:daily:2026-06-10"]]);
  });

  it("declines and DMs the owner when the next regular fire covers the round", async () => {
    // 08:00: today's 10:00 question fire precedes the 15:00 lock.
    const { sdk, gate } = makeGate(makeGame(), new Date("2026-06-10T08:00:00.000Z"));

    await expect(gate({ replayOf: new Date("2026-06-09T10:00:00.000Z") })).resolves.toEqual({
      skip: true,
      reason: "next regular fire covers the round",
    });
    expect(sdk.dmOwner.mock.calls).toEqual([["catchup.quiz_lost:daily:2026-06-09"]]);
  });

  it("names the replayed slot's date in the game's timezone", async () => {
    // 02:00 UTC on the 10th is still the 9th in Montreal.
    const { sdk, gate } = makeGate(
      makeGame({ timezone: "America/Montreal" }),
      new Date("2026-06-10T12:00:00.000Z"),
    );

    await gate({ replayOf: new Date("2026-06-10T02:00:00.000Z") });

    expect(sdk.dmOwner.mock.calls).toEqual([["catchup.quiz_lost:daily:2026-06-09"]]);
  });

  it("uses revealCron as the deadline when lockCron is absent", async () => {
    // 13:33 + 2h = 15:33: past a 15:00 lock, but before the 16:00 reveal.
    const { sdk, gate } = makeGate(
      makeGame({ lockCron: undefined }),
      new Date("2026-06-10T13:33:00.000Z"),
    );

    await expect(gate({ replayOf: TODAY_SLOT })).resolves.toEqual({ skip: false });
    expect(sdk.dmOwner).not.toHaveBeenCalled();
  });

  it("declines with a logged error on an unparseable deadline cron", async () => {
    const { sdk, gate } = makeGate(
      makeGame({ lockCron: "not a cron" }),
      new Date("2026-06-10T10:33:00.000Z"),
    );

    await expect(gate({ replayOf: TODAY_SLOT })).resolves.toEqual({
      skip: true,
      reason: "unparseable cron",
    });
    expect(sdk.logger.error).toHaveBeenCalledWith(
      expect.stringContaining('game "daily" has an unparseable cron'),
      expect.any(Error),
    );
    expect(sdk.dmOwner).not.toHaveBeenCalled();
  });

  it("declines a replay for a game that is no longer configured", async () => {
    const { sdk, gate } = makeGate(undefined, new Date("2026-06-10T10:33:00.000Z"));

    await expect(gate({ replayOf: TODAY_SLOT })).resolves.toEqual({
      skip: true,
      reason: "game is no longer configured",
    });
    expect(sdk.dmOwner).not.toHaveBeenCalled();
  });

  it("logs and still declines when the owner DM fails", async () => {
    const { sdk, gate } = makeGate(makeGame(), new Date("2026-06-10T14:33:00.000Z"), {
      dmOwner: async () => ({ ok: false, error: "owner not configured" }),
    });

    await expect(gate({ replayOf: TODAY_SLOT })).resolves.toEqual({
      skip: true,
      reason: "too close to deadline",
    });
    expect(sdk.logger.error.mock.calls.flat().join(" ")).toContain("owner not configured");
  });
});
