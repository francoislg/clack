import { describe, it, expect } from "vitest";
import { buildDeployRecord, parseDeployRecord } from "./record.js";

describe("buildDeployRecord", () => {
  it("stamps the deploy time as ISO", () => {
    expect(buildDeployRecord("abc123", "f00d", new Date("2026-01-02T03:04:05.000Z"))).toEqual({
      commit: "abc123",
      entrySha256: "f00d",
      deployedAt: "2026-01-02T03:04:05.000Z",
    });
  });
});

describe("parseDeployRecord", () => {
  it("reads a valid record", () => {
    const record = buildDeployRecord("abc123", "f00d", new Date("2026-01-02T03:04:05.000Z"));
    expect(parseDeployRecord(JSON.stringify(record))).toEqual(record);
  });

  it("accepts extra keys", () => {
    const text = JSON.stringify({ commit: "c", entrySha256: "s", deployedAt: "d", by: "acme" });
    expect(parseDeployRecord(text)).toMatchObject({
      commit: "c",
      entrySha256: "s",
      deployedAt: "d",
    });
  });

  it.each([
    ["undefined", undefined],
    ["empty", ""],
    ["invalid JSON", "{nope"],
    ["schema mismatch", JSON.stringify({ commit: 1, entrySha256: "s", deployedAt: "d" })],
    ["missing field", JSON.stringify({ commit: "c" })],
  ])("returns null for %s", (_label, text) => {
    expect(parseDeployRecord(text)).toBeNull();
  });
});
