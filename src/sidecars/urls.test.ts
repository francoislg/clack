import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { SidecarsFile } from "./schema.js";
import { resolveSidecarPlaceholder, type SidecarUrlDeps } from "./urls.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

const SIDECARS: SidecarsFile = {
  metabase: {
    kind: "header",
    port: 8101,
    upstream: "https://metabase.example.com",
    allow: ["GET *"],
    credential: "metabase.key",
    header: "x-api-key",
    format: "{secret}",
  },
  "metabase-iap": {
    kind: "custom",
    port: 8102,
    image: "example/sidecar:1.0",
  },
};

describe("resolveSidecarPlaceholder", () => {
  let deps: {
    loadSidecars: Mock<SidecarUrlDeps["loadSidecars"]>;
    readToken: Mock<SidecarUrlDeps["readToken"]>;
    env: NodeJS.ProcessEnv;
    registerSecret: Mock<SidecarUrlDeps["registerSecret"]>;
  };

  beforeEach(() => {
    deps = {
      loadSidecars: vi.fn<SidecarUrlDeps["loadSidecars"]>().mockReturnValue(SIDECARS),
      readToken: vi.fn<SidecarUrlDeps["readToken"]>().mockReturnValue(TOKEN),
      env: {},
      registerSecret: vi.fn<SidecarUrlDeps["registerSecret"]>(),
    };
  });

  it("returns undefined for a placeholder without the sidecar prefix", () => {
    expect(resolveSidecarPlaceholder("SOME_ENV", deps)).toBeUndefined();
    expect(deps.loadSidecars).not.toHaveBeenCalled();
  });

  it("resolves to the loopback port on the host network", () => {
    expect(resolveSidecarPlaceholder("CLACK_SIDECAR_URL_METABASE", deps)).toBe(
      "http://127.0.0.1:8101",
    );
    expect(deps.readToken).not.toHaveBeenCalled();
  });

  it("resolves to the token alias on the container network and registers the token", () => {
    deps.env = { CLACK_SIDECAR_NETWORK: "container" };
    expect(resolveSidecarPlaceholder("CLACK_SIDECAR_URL_METABASE", deps)).toBe(
      `http://sc-metabase-${TOKEN}:8101`,
    );
    expect(deps.readToken).toHaveBeenCalledWith("metabase");
    expect(deps.registerSecret).toHaveBeenCalledWith(TOKEN);
  });

  it("throws naming the placeholder when no sidecar matches", () => {
    expect(() => resolveSidecarPlaceholder("CLACK_SIDECAR_URL_NOPE", deps)).toThrow(
      "CLACK_SIDECAR_URL_NOPE names no sidecar in data/sidecars.json",
    );
  });

  it("throws on the container network when the sidecar has no token", () => {
    deps.env = { CLACK_SIDECAR_NETWORK: "container" };
    deps.readToken.mockReturnValue(undefined);
    expect(() => resolveSidecarPlaceholder("CLACK_SIDECAR_URL_METABASE", deps)).toThrow(
      "CLACK_SIDECAR_URL_METABASE: sidecar metabase has no access token yet; deploy to create it",
    );
    expect(deps.registerSecret).not.toHaveBeenCalled();
  });

  it("maps a hyphenated sidecar name to its placeholder", () => {
    expect(resolveSidecarPlaceholder("CLACK_SIDECAR_URL_METABASE_IAP", deps)).toBe(
      "http://127.0.0.1:8102",
    );
  });
});
