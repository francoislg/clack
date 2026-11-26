import { describe, it, expect, vi } from "vitest";
import type { Octokit } from "@octokit/rest";
import { stub } from "../../testStubs.js";
import { fetchClackLogin, isClackLogin } from "./clackIdentity.js";

describe("fetchClackLogin", () => {
  it("returns the viewer login from the GraphQL viewer query", async () => {
    const graphql = vi.fn(async () => ({ viewer: { login: "clack-app[bot]" } }));
    const octokit = stub<Octokit>({ graphql });

    await expect(fetchClackLogin(octokit)).resolves.toBe("clack-app[bot]");
    expect(graphql).toHaveBeenCalledWith("{ viewer { login } }");
  });
});

describe("isClackLogin", () => {
  it("matches the viewer login exactly", () => {
    expect(isClackLogin("clack-user", "clack-user")).toBe(true);
  });

  it("matches an app login without the viewer's [bot] suffix", () => {
    expect(isClackLogin("clack-app", "clack-app[bot]")).toBe(true);
  });

  it("matches an app login carrying [bot] like the viewer", () => {
    expect(isClackLogin("clack-app[bot]", "clack-app[bot]")).toBe(true);
  });

  it("rejects another login", () => {
    expect(isClackLogin("alice", "clack-app[bot]")).toBe(false);
    expect(isClackLogin("alice[bot]", "clack-app[bot]")).toBe(false);
  });

  it("rejects a missing login", () => {
    expect(isClackLogin(undefined, "clack-app[bot]")).toBe(false);
  });
});
