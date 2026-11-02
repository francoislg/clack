import { describe, it, expect } from "vitest";
import { hasAccess } from "./access.js";

const TOKEN = "abc123";
const opts = { name: "metabase", token: TOKEN, allowLoopback: false };

describe("hasAccess", () => {
  it("accepts the alias host with and without a port", () => {
    expect(hasAccess({ host: "sc-metabase-abc123", tokenHeader: undefined }, opts)).toBe(true);
    expect(hasAccess({ host: "sc-metabase-abc123:8000", tokenHeader: undefined }, opts)).toBe(true);
  });

  it("compares the host case-insensitively", () => {
    expect(hasAccess({ host: "SC-Metabase-ABC123:8000", tokenHeader: undefined }, opts)).toBe(true);
  });

  it("refuses the container-name host", () => {
    expect(hasAccess({ host: "clack-sidecar-metabase:8000", tokenHeader: undefined }, opts)).toBe(
      false,
    );
  });

  it("refuses an IP host", () => {
    expect(hasAccess({ host: "172.18.0.4:8000", tokenHeader: undefined }, opts)).toBe(false);
  });

  it("accepts the token header", () => {
    expect(hasAccess({ host: "172.18.0.4:8000", tokenHeader: TOKEN }, opts)).toBe(true);
  });

  it("refuses a token of the wrong length", () => {
    expect(hasAccess({ host: undefined, tokenHeader: "abc12" }, opts)).toBe(false);
    expect(hasAccess({ host: undefined, tokenHeader: "abc1234" }, opts)).toBe(false);
  });

  it("accepts loopback only when allowed", () => {
    expect(hasAccess({ host: "127.0.0.1:8000", tokenHeader: undefined }, opts)).toBe(false);
    expect(hasAccess({ host: "localhost", tokenHeader: undefined }, opts)).toBe(false);
    const loopback = { ...opts, allowLoopback: true };
    expect(hasAccess({ host: "127.0.0.1:8000", tokenHeader: undefined }, loopback)).toBe(true);
    expect(hasAccess({ host: "localhost", tokenHeader: undefined }, loopback)).toBe(true);
  });
});
