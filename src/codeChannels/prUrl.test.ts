import { describe, expect, it } from "vitest";
import { codeChannelPrUrl } from "./prUrl.js";

const ACTIVE_PR = "https://github.example/acme/web/pull/8";
const ENTRY_PR = "https://github.example/acme/web/pull/7";

describe("codeChannelPrUrl", () => {
  it("prefers the active change's PR", () => {
    expect(codeChannelPrUrl({ prUrl: ENTRY_PR }, { prUrl: ACTIVE_PR })).toBe(ACTIVE_PR);
  });

  it("falls back to the registry entry's PR", () => {
    expect(codeChannelPrUrl({ prUrl: ENTRY_PR }, {})).toBe(ENTRY_PR);
    expect(codeChannelPrUrl({ prUrl: ENTRY_PR }, undefined)).toBe(ENTRY_PR);
  });

  it("is undefined when neither has a PR", () => {
    expect(codeChannelPrUrl({}, {})).toBeUndefined();
    expect(codeChannelPrUrl(null, undefined)).toBeUndefined();
  });
});
