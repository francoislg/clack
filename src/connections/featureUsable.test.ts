import { beforeEach, describe, expect, it, vi } from "vitest";
import { isFeatureUsable } from "./featureUsable.js";
import { getFeature, type RegisteredFeature } from "./registry.js";
import { isConnectionUsable } from "./gate.js";
import { getConnection, type ConnectionGrant } from "./store.js";

vi.mock("./registry.js", () => ({ getFeature: vi.fn() }));
vi.mock("./gate.js", () => ({ isConnectionUsable: vi.fn() }));
vi.mock("./store.js", () => ({ getConnection: vi.fn() }));

const FEATURE_ID = "acme-plugin:workspace";

function makeFeature(): RegisteredFeature {
  return {
    id: FEATURE_ID,
    provider: "acme",
    ownerPlugin: "acme-plugin",
    key: "workspace",
    label: "Acme workspace",
    scopes: ["read"],
    defaultWhere: ["dm", "group", "channel"],
    defaultMinRole: "member",
  };
}

describe("isFeatureUsable", () => {
  beforeEach(() => {
    vi.mocked(getFeature).mockReset();
    vi.mocked(getConnection).mockReset();
    vi.mocked(isConnectionUsable).mockReset();
  });

  it("checks the user's grant for the feature's provider against the feature's scopes", async () => {
    const grant: ConnectionGrant = {
      userId: "U1",
      provider: "acme",
      scopes: ["read"],
      features: [FEATURE_ID],
      status: "active",
      connectedAt: "2026-10-01T00:00:00.000Z",
      secret: { iv: "aXY=", ciphertext: "Y3Q=", tag: "dGFn" },
    };
    vi.mocked(getFeature).mockReturnValue(makeFeature());
    vi.mocked(getConnection).mockResolvedValue(grant);
    vi.mocked(isConnectionUsable).mockReturnValue(true);

    await expect(isFeatureUsable(FEATURE_ID, "U1")).resolves.toBe(true);
    expect(getFeature).toHaveBeenCalledWith(FEATURE_ID);
    expect(getConnection).toHaveBeenCalledWith("U1", "acme");
    expect(isConnectionUsable).toHaveBeenCalledWith(grant, { id: FEATURE_ID, scopes: ["read"] });
  });

  it("returns the gate's false verdict", async () => {
    vi.mocked(getFeature).mockReturnValue(makeFeature());
    vi.mocked(getConnection).mockResolvedValue(null);
    vi.mocked(isConnectionUsable).mockReturnValue(false);

    await expect(isFeatureUsable(FEATURE_ID, "U1")).resolves.toBe(false);
    expect(isConnectionUsable).toHaveBeenCalledWith(null, { id: FEATURE_ID, scopes: ["read"] });
  });

  it("is false for an unregistered feature", async () => {
    vi.mocked(getFeature).mockReturnValue(undefined);

    await expect(isFeatureUsable(FEATURE_ID, "U1")).resolves.toBe(false);
    expect(getConnection).not.toHaveBeenCalled();
    expect(isConnectionUsable).not.toHaveBeenCalled();
  });
});
