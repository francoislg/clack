import { describe, expect, it } from "vitest";
import { isConnectionUsable } from "./gate.js";
import type { ConnectionGrant } from "./store.js";

const feature = { id: "google:docs", scopes: ["docs.read", "drive.file"] } as const;

function grant(overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
  const base: ConnectionGrant = {
    userId: "U1",
    provider: "google",
    account: "user@example.com",
    scopes: ["docs.read", "drive.file", "extra.scope"],
    features: ["google:docs"],
    contexts: ["dm"],
    status: "active",
    connectedAt: "2026-10-01T00:00:00.000Z",
    secret: { iv: "iv", ciphertext: "ct", tag: "tag" },
  };
  return { ...base, ...overrides };
}

describe("isConnectionUsable", () => {
  it("is true for an active grant listing the feature, its scopes and the conversation kind", () => {
    expect(isConnectionUsable(grant(), feature, "dm")).toBe(true);
  });

  it("is false without a grant", () => {
    expect(isConnectionUsable(null, feature, "dm")).toBe(false);
  });

  it("is false for an expired grant", () => {
    expect(isConnectionUsable(grant({ status: "expired" }), feature, "dm")).toBe(false);
  });

  it("is false when the grant lists only another feature", () => {
    expect(isConnectionUsable(grant({ features: ["google:sheets"] }), feature, "dm")).toBe(false);
  });

  it("is false outside any conversation", () => {
    expect(isConnectionUsable(grant(), feature, "none")).toBe(false);
  });

  it("is false in a channel the grant's contexts don't include", () => {
    expect(isConnectionUsable(grant(), feature, "channel")).toBe(false);
  });

  it("is false in a group DM the grant's contexts don't include", () => {
    expect(isConnectionUsable(grant(), feature, "group")).toBe(false);
  });

  it("is false when a feature scope is missing from the grant", () => {
    expect(isConnectionUsable(grant({ scopes: ["docs.read"] }), feature, "dm")).toBe(false);
  });
});
