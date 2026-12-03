import { describe, it, expect } from "vitest";
import { isFollowed, type IdlerChannelData } from "./codeChannels.js";
import { DEFAULT_CONFIG } from "./config.js";
import type { IdlerConfig } from "./types.js";

const CONFIG: IdlerConfig = { ...DEFAULT_CONFIG, repoAllowlist: ["web"] };
const PUBLIC = { repo: "web", isPrivate: false };
const PRIVATE = { repo: "web", isPrivate: true };

function setting(enabled: boolean): IdlerChannelData {
  return { nightShift: { enabled, by: "U1", at: "2026-01-01T00:00:00.000Z" } };
}

describe("isFollowed", () => {
  it("follows a public channel with no setting", () => {
    expect(isFollowed(PUBLIC, null, CONFIG)).toBe(true);
  });

  it("does not follow a channel whose setting is off", () => {
    expect(isFollowed(PUBLIC, setting(false), CONFIG)).toBe(false);
  });

  it("does not follow a private channel with no setting", () => {
    expect(isFollowed(PRIVATE, null, CONFIG)).toBe(false);
  });

  it("follows a private channel whose setting is on", () => {
    expect(isFollowed(PRIVATE, setting(true), CONFIG)).toBe(true);
  });

  it("does not follow a channel on a repo outside the allowlist, even with the setting on", () => {
    expect(isFollowed({ repo: "api", isPrivate: false }, setting(true), CONFIG)).toBe(false);
  });

  it("follows nothing when the codeChannels source is off", () => {
    const config = { ...CONFIG, sources: { ...CONFIG.sources, codeChannels: false } };
    expect(isFollowed(PUBLIC, setting(true), config)).toBe(false);
  });
});
