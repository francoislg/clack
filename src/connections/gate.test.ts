import { describe, expect, it } from "vitest";
import { connectionStatus, isConnectionUsable } from "./gate.js";
import type { ConnectionGrant } from "./store.js";

const feature = { id: "google:docs", scopes: ["docs.read", "drive.file"] } as const;

function grant(overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
  const base: ConnectionGrant = {
    userId: "U1",
    provider: "google",
    account: "user@example.com",
    scopes: ["docs.read", "drive.file", "extra.scope"],
    features: ["google:docs"],
    status: "active",
    connectedAt: "2026-10-01T00:00:00.000Z",
    secret: { iv: "iv", ciphertext: "ct", tag: "tag" },
  };
  return { ...base, ...overrides };
}

describe("isConnectionUsable", () => {
  it("is true for an active grant listing the feature and its scopes", () => {
    expect(isConnectionUsable(grant(), feature)).toBe(true);
  });

  it("is true for a grant that still carries contexts", () => {
    expect(isConnectionUsable(grant({ contexts: ["dm"] }), feature)).toBe(true);
  });

  it("is false without a grant", () => {
    expect(isConnectionUsable(null, feature)).toBe(false);
  });

  it("is false for an expired grant", () => {
    expect(isConnectionUsable(grant({ status: "expired" }), feature)).toBe(false);
  });

  it("is false when the grant lists only another feature", () => {
    expect(isConnectionUsable(grant({ features: ["google:sheets"] }), feature)).toBe(false);
  });

  it("is false when a feature scope is missing from the grant", () => {
    expect(isConnectionUsable(grant({ scopes: ["docs.read"] }), feature)).toBe(false);
  });
});

describe("connectionStatus", () => {
  it("is usable for an active grant listing the feature and its scopes", () => {
    expect(connectionStatus(grant(), feature)).toBe("usable");
  });

  it("is not_connected without a grant", () => {
    expect(connectionStatus(null, feature)).toBe("not_connected");
  });

  it("is expired for a grant that isn't active", () => {
    expect(connectionStatus(grant({ status: "expired" }), feature)).toBe("expired");
  });

  it("is feature_not_granted when the grant doesn't list the feature", () => {
    expect(connectionStatus(grant({ features: ["google:sheets"] }), feature)).toBe(
      "feature_not_granted",
    );
  });

  it("is missing_scope when a feature scope is missing from the grant", () => {
    expect(connectionStatus(grant({ scopes: ["docs.read"] }), feature)).toBe("missing_scope");
  });
});
