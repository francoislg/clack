import { describe, expect, it, vi } from "vitest";
import type { ClackSdk } from "../../plugins-sdk/sdk.js";
import {
  DEFAULT_CONFIG,
  loadConfig,
  parseConfig,
  sameConfig,
  type GoogleConfig,
} from "./config.js";

const base: GoogleConfig = {
  enabled: true,
  workspaceDomain: "example.com",
  features: { docs: true, calendar: false, calendarEdit: false, gmail: false },
};

describe("parseConfig", () => {
  it("parses a valid full config", () => {
    const raw = JSON.stringify({
      enabled: true,
      workspaceDomain: "example.com",
      features: { docs: false },
    });
    expect(parseConfig(raw)).toEqual({
      ok: true,
      config: {
        enabled: true,
        workspaceDomain: "example.com",
        features: { docs: false, calendar: false, calendarEdit: false, gmail: false },
      },
    });
  });

  it("defaults features.docs to true when features is missing", () => {
    const result = parseConfig(JSON.stringify({ enabled: false }));
    expect(result).toEqual({
      ok: true,
      config: {
        enabled: false,
        workspaceDomain: "",
        features: { docs: true, calendar: false, calendarEdit: false, gmail: false },
      },
    });
  });

  it("defaults both calendar flags to false when a features object omits them", () => {
    const result = parseConfig(JSON.stringify({ enabled: true, features: { docs: true } }));
    expect(result.ok && result.config.features).toEqual({
      docs: true,
      calendar: false,
      calendarEdit: false,
      gmail: false,
    });
  });

  it("defaults features.gmail to false and keeps the other flags when omitted", () => {
    const result = parseConfig(
      JSON.stringify({ enabled: true, features: { docs: false, calendar: true } }),
    );
    expect(result.ok && result.config.features).toEqual({
      docs: false,
      calendar: true,
      calendarEdit: false,
      gmail: false,
    });
  });

  it("parses features.gmail true", () => {
    const result = parseConfig(JSON.stringify({ enabled: true, features: { gmail: true } }));
    expect(result.ok && result.config.features.gmail).toBe(true);
  });

  it("parses features.calendar true", () => {
    const result = parseConfig(JSON.stringify({ enabled: true, features: { calendar: true } }));
    expect(result.ok && result.config.features.calendar).toBe(true);
  });

  it("parses features.calendarEdit true", () => {
    const result = parseConfig(JSON.stringify({ enabled: true, features: { calendarEdit: true } }));
    expect(result.ok && result.config.features.calendarEdit).toBe(true);
  });

  it("trims and lowercases workspaceDomain", () => {
    const result = parseConfig(
      JSON.stringify({ enabled: true, workspaceDomain: "  Example.COM " }),
    );
    expect(result.ok && result.config.workspaceDomain).toBe("example.com");
  });

  it("rejects invalid JSON", () => {
    const result = parseConfig("{ not json");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("not valid JSON");
  });

  it("rejects a non-boolean enabled", () => {
    const result = parseConfig(JSON.stringify({ enabled: "yes" }));
    expect(result.ok).toBe(false);
  });
});

describe("loadConfig", () => {
  it("reads config.json seeded with the default and parses it", async () => {
    const readFileOrSeed = vi
      .fn<ClackSdk["readFileOrSeed"]>()
      .mockResolvedValue(JSON.stringify({ enabled: true, workspaceDomain: "Acme.io" }));
    const result = await loadConfig({ readFileOrSeed });
    expect(readFileOrSeed).toHaveBeenCalledWith(
      "config.json",
      JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n",
    );
    expect(result).toEqual({
      ok: true,
      config: {
        enabled: true,
        workspaceDomain: "acme.io",
        features: { docs: true, calendar: false, calendarEdit: false, gmail: false },
      },
    });
  });
});

describe("sameConfig", () => {
  it("returns true for equal configs", () => {
    expect(sameConfig(base, { ...base, features: { ...base.features } })).toBe(true);
  });

  it("returns false when enabled differs", () => {
    expect(sameConfig(base, { ...base, enabled: false })).toBe(false);
  });

  it("returns false when workspaceDomain differs", () => {
    expect(sameConfig(base, { ...base, workspaceDomain: "other.com" })).toBe(false);
  });

  it("returns false when features.docs differs", () => {
    expect(sameConfig(base, { ...base, features: { ...base.features, docs: false } })).toBe(false);
  });

  it("returns false when features.calendar differs", () => {
    expect(sameConfig(base, { ...base, features: { ...base.features, calendar: true } })).toBe(
      false,
    );
  });

  it("returns false when features.calendarEdit differs", () => {
    expect(sameConfig(base, { ...base, features: { ...base.features, calendarEdit: true } })).toBe(
      false,
    );
  });

  it("returns false when features.gmail differs", () => {
    expect(sameConfig(base, { ...base, features: { ...base.features, gmail: true } })).toBe(false);
  });
});
