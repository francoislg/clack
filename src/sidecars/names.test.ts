import { describe, expect, it } from "vitest";
import {
  SIDECAR_CONTAINER_PREFIX,
  sidecarContainerName,
  sidecarNetworkName,
  sidecarPlaceholderName,
  sidecarTokenAlias,
} from "./names.js";

const TOKEN = "0123456789abcdef0123456789abcdef";

describe("sidecar names", () => {
  it("maps a name to its URL placeholder", () => {
    expect(sidecarPlaceholderName("metabase-iap")).toBe("CLACK_SIDECAR_URL_METABASE_IAP");
  });

  it("maps a name to its container and network names", () => {
    expect(SIDECAR_CONTAINER_PREFIX).toBe("clack-sc-");
    expect(sidecarContainerName("metabase-iap")).toBe("clack-sc-metabase-iap");
    expect(sidecarNetworkName("metabase-iap")).toBe("clack-sc-metabase-iap");
  });

  it("builds a token alias", () => {
    expect(sidecarTokenAlias("mb", TOKEN)).toBe(`sc-mb-${TOKEN}`);
  });

  it("keeps the alias for a 24-char name and a 32-hex token within 63 chars", () => {
    const alias = sidecarTokenAlias("a".repeat(24), TOKEN);
    expect(alias.length).toBeLessThanOrEqual(63);
  });

  it("throws on a non-hex token", () => {
    expect(() => sidecarTokenAlias("mb", "z".repeat(32))).toThrow(Error);
  });

  it("throws when the alias exceeds 63 chars", () => {
    expect(() => sidecarTokenAlias("a".repeat(24), TOKEN + "0000")).toThrow(Error);
  });
});
