import { describe, expect, it } from "vitest";
import { codeChannelName, codeChannelSessionId } from "./naming.js";

describe("codeChannelSessionId", () => {
  it("stays under Slack's 64-character limit for a long repo and branch", () => {
    const id = codeChannelSessionId(
      "a-very-long-monorepo-name",
      "clack/fix/a-very-long-branch-name-that-goes-on-and-on",
      12,
    );
    expect(id).toMatch(/^cc_[0-9a-f]{40}$/);
    expect(id.length).toBeLessThan(65);
  });

  it("is stable per repo, branch and channel count, and differs across them", () => {
    expect(codeChannelSessionId("app", "fix", 0)).toBe(codeChannelSessionId("app", "fix", 0));
    expect(codeChannelSessionId("app", "fix", 0)).not.toBe(codeChannelSessionId("app", "fix", 1));
    expect(codeChannelSessionId("app", "fix", 0)).not.toBe(codeChannelSessionId("app", "fox", 0));
  });
});

describe("codeChannelName", () => {
  it("strips the clack/ prefix and lowercases", () => {
    expect(codeChannelName("clack/Fix-Login", 0)).toBe("fix-login");
  });

  it("keeps a clack/ segment that is not the prefix", () => {
    expect(codeChannelName("feature/clack/x", 0)).toBe("feature-clack-x");
  });

  it("replaces characters outside [a-z0-9_-] with dashes", () => {
    expect(codeChannelName("fix/login.redirect_v2", 0)).toBe("fix-login-redirect_v2");
  });

  it("collapses repeated dashes and trims the ends", () => {
    expect(codeChannelName("--fix//login--!!", 0)).toBe("fix-login");
  });

  it("appends n + 1 when n > 0", () => {
    expect(codeChannelName("clack/fix/login", 1)).toBe("fix-login-2");
    expect(codeChannelName("clack/fix/login", 4)).toBe("fix-login-5");
  });

  it("caps the name at 80 characters and keeps the suffix", () => {
    const name = codeChannelName("a".repeat(200), 2);
    expect(name).toHaveLength(80);
    expect(name).toBe(`${"a".repeat(78)}-3`);
  });

  it("caps a name without a suffix at 80 characters", () => {
    expect(codeChannelName("b".repeat(100), 0)).toBe("b".repeat(80));
  });

  it("falls back to change when nothing is left", () => {
    expect(codeChannelName("clack/", 0)).toBe("change");
    expect(codeChannelName("!!!", 1)).toBe("change-2");
  });
});
