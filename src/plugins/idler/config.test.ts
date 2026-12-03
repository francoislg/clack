import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  DEFAULT_CONFIG,
  idlerConfigSchema,
  isOperational,
  WORK_EVERY_MINUTES_VALUES,
} from "./config.js";
import type { IdlerConfig } from "./types.js";

function base(overrides: Partial<IdlerConfig> = {}): IdlerConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

describe("idlerConfigSchema", () => {
  it("accepts the default config", () => {
    assert.ok(idlerConfigSchema.safeParse(DEFAULT_CONFIG).success);
  });

  it("defaults optional fields (caps, sources, allowlist)", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
    });
    assert.equal(parsed.maxActionsPerFire, 1);
    assert.equal(parsed.maxActionsPerNight, 5);
    assert.equal(parsed.syncEveryHours, 2);
    assert.deepEqual(parsed.repoAllowlist, []);
    assert.equal(parsed.sources.ownPrs, true);
    assert.equal(parsed.sources.scanMemory, true);
  });

  it("reads scanMemory as true for a legacy sources object lacking it", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
      sources: { channels: [], tracker: false, ownPrs: true },
    });
    assert.equal(parsed.sources.scanMemory, true);
  });

  it("reads codeChannels as true for a persisted sources object lacking it", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
      sources: { channels: [], tracker: false, ownPrs: true, scanMemory: true },
    });
    assert.equal(parsed.sources.codeChannels, true);
  });

  it("keeps an explicit codeChannels: false", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
      sources: { channels: [], tracker: false, ownPrs: true, codeChannels: false },
    });
    assert.equal(parsed.sources.codeChannels, false);
  });

  it("accepts an overnight (wrapping) work window", () => {
    const ok = idlerConfigSchema.safeParse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
    });
    assert.equal(ok.success, true);
  });

  it("accepts an explicit syncHours window", () => {
    const ok = idlerConfigSchema.safeParse({
      enabled: true,
      workHours: { start: 19, end: 20, tz: "UTC", days: [1, 2, 3, 4, 5] },
      syncHours: { start: 9, end: 18, tz: "UTC", days: [1, 2, 3, 4, 5] },
    });
    assert.equal(ok.success, true);
  });

  it("rejects a window whose start equals its end", () => {
    const bad = idlerConfigSchema.safeParse({
      enabled: true,
      workHours: { start: 9, end: 9, tz: "UTC", days: [1] },
    });
    assert.equal(bad.success, false);
  });

  it("rejects an invalid timezone", () => {
    const bad = idlerConfigSchema.safeParse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "Not/AZone", days: [1] },
    });
    assert.equal(bad.success, false);
  });

  it("rejects an out-of-range summaryHour", () => {
    const bad = idlerConfigSchema.safeParse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
      summaryHour: 24,
    });
    assert.equal(bad.success, false);
  });

  it("accepts an explicit syncEveryHours and rejects out-of-range values", () => {
    const minimal = { enabled: true, workHours: { start: 18, end: 9, tz: "UTC", days: [1] } };
    assert.equal(idlerConfigSchema.parse({ ...minimal, syncEveryHours: 4 }).syncEveryHours, 4);
    assert.equal(idlerConfigSchema.safeParse({ ...minimal, syncEveryHours: 0 }).success, false);
    assert.equal(idlerConfigSchema.safeParse({ ...minimal, syncEveryHours: 13 }).success, false);
  });

  it("defaults workEveryMinutes to 30 when absent", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
    });
    assert.equal(parsed.workEveryMinutes, 30);
  });

  it("accepts valid divisor-of-60 workEveryMinutes values", () => {
    const minimal = { enabled: true, workHours: { start: 18, end: 9, tz: "UTC", days: [1] } };
    for (const value of WORK_EVERY_MINUTES_VALUES) {
      assert.equal(
        idlerConfigSchema.parse({ ...minimal, workEveryMinutes: value }).workEveryMinutes,
        value,
      );
    }
  });

  it("rejects a non-divisor workEveryMinutes with a message naming the accepted set", () => {
    const bad = idlerConfigSchema.safeParse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
      workEveryMinutes: 25,
    });
    assert.equal(bad.success, false);
    assert.ok(
      !bad.success &&
        bad.error.issues.some((i) => i.message.includes("5, 6, 10, 12, 15, 20, 30, 60")),
    );
  });

  it("rejects out-of-range workEveryMinutes values", () => {
    const minimal = { enabled: true, workHours: { start: 18, end: 9, tz: "UTC", days: [1] } };
    assert.equal(idlerConfigSchema.safeParse({ ...minimal, workEveryMinutes: 4 }).success, false);
    assert.equal(idlerConfigSchema.safeParse({ ...minimal, workEveryMinutes: 61 }).success, false);
  });

  it("rejects a malformed channel id", () => {
    const bad = idlerConfigSchema.safeParse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
      reportingChannel: "not-a-channel",
    });
    assert.equal(bad.success, false);
  });

  it("defaults stopAfterEmptyRounds to 2", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
    });
    assert.equal(parsed.stopAfterEmptyRounds, 2);
  });

  it("accepts stopAfterEmptyRounds at the bounds (0 and 10) and rejects out-of-range", () => {
    const minimal = { enabled: true, workHours: { start: 18, end: 9, tz: "UTC", days: [1] } };
    assert.equal(
      idlerConfigSchema.parse({ ...minimal, stopAfterEmptyRounds: 0 }).stopAfterEmptyRounds,
      0,
    );
    assert.equal(
      idlerConfigSchema.parse({ ...minimal, stopAfterEmptyRounds: 10 }).stopAfterEmptyRounds,
      10,
    );
    assert.equal(
      idlerConfigSchema.safeParse({ ...minimal, stopAfterEmptyRounds: -1 }).success,
      false,
    );
    assert.equal(
      idlerConfigSchema.safeParse({ ...minimal, stopAfterEmptyRounds: 11 }).success,
      false,
    );
  });

  it("defaults ttlDays to { candidate: 7, idler: 7, human: 14 } when absent", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
    });
    assert.deepEqual(parsed.ttlDays, { candidate: 7, idler: 7, human: 14 });
  });

  it("fills the missing stages of a partial ttlDays with their defaults", () => {
    const parsed = idlerConfigSchema.parse({
      enabled: true,
      workHours: { start: 18, end: 9, tz: "UTC", days: [1] },
      ttlDays: { human: 30 },
    });
    assert.deepEqual(parsed.ttlDays, { candidate: 7, idler: 7, human: 30 });
  });

  it("rejects out-of-range ttlDays values", () => {
    const minimal = { enabled: true, workHours: { start: 18, end: 9, tz: "UTC", days: [1] } };
    assert.equal(idlerConfigSchema.safeParse({ ...minimal, ttlDays: { idler: 0 } }).success, false);
    assert.equal(
      idlerConfigSchema.safeParse({ ...minimal, ttlDays: { human: 91 } }).success,
      false,
    );
  });
});

describe("isOperational", () => {
  it("is false by default (disabled)", () => {
    assert.equal(isOperational(DEFAULT_CONFIG), false);
  });

  it("requires enabled + an allowlisted repo + a reporting channel", () => {
    assert.equal(isOperational(base({ enabled: true })), false);
    assert.equal(isOperational(base({ enabled: true, repoAllowlist: ["r"] })), false);
    assert.equal(
      isOperational(
        base({
          enabled: true,
          repoAllowlist: ["r"],
          reporting: { tickUpdates: "none", summary: true, channel: "C123" },
        }),
      ),
      true,
    );
  });
});

describe("idlerConfigSchema — reporting block", () => {
  const minimal = { enabled: true, workHours: { start: 18, end: 9, tz: "UTC", days: [1] } };

  it("defaults reporting to { tickUpdates: 'none', summary: true }", () => {
    const parsed = idlerConfigSchema.parse(minimal);
    assert.equal(parsed.reporting.tickUpdates, "none");
    assert.equal(parsed.reporting.summary, true);
    assert.equal(parsed.reporting.channel, undefined);
  });

  it("accepts an explicit reporting block", () => {
    const parsed = idlerConfigSchema.parse({
      ...minimal,
      reporting: { channel: "C123", tickUpdates: "optional", summary: false, summaryHour: 7 },
    });
    assert.equal(parsed.reporting.channel, "C123");
    assert.equal(parsed.reporting.tickUpdates, "optional");
    assert.equal(parsed.reporting.summary, false);
    assert.equal(parsed.reporting.summaryHour, 7);
  });

  it("lifts legacy top-level reportingChannel/summaryHour into reporting", () => {
    const parsed = idlerConfigSchema.parse({
      ...minimal,
      reportingChannel: "C999",
      summaryHour: 8,
    });
    assert.equal(parsed.reporting.channel, "C999");
    assert.equal(parsed.reporting.summaryHour, 8);
    assert.equal(parsed.reporting.tickUpdates, "none");
    assert.equal(parsed.reporting.summary, true);
  });

  it("ignores legacy top-level fields when a reporting block is present", () => {
    const parsed = idlerConfigSchema.parse({
      ...minimal,
      reportingChannel: "C111",
      summaryHour: 5,
      reporting: { channel: "C222", tickUpdates: "optional", summary: true },
    });
    assert.equal(parsed.reporting.channel, "C222");
    assert.equal(parsed.reporting.summaryHour, undefined);
  });

  it("rejects an invalid tickUpdates value", () => {
    const bad = idlerConfigSchema.safeParse({
      ...minimal,
      reporting: { tickUpdates: "loud", summary: true },
    });
    assert.equal(bad.success, false);
  });
});
