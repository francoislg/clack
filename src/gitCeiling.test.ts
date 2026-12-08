import { delimiter, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GIT_CEILING_ENV, installGitCeiling } from "./gitCeiling.js";

describe("installGitCeiling", () => {
  it("sets the ceiling to the resolved folder", () => {
    const env: NodeJS.ProcessEnv = {};
    installGitCeiling("data", env);
    expect(env[GIT_CEILING_ENV]).toBe(resolve("data"));
  });

  it("keeps the ceilings already set and appends the folder", () => {
    const existing = resolve("other");
    const env: NodeJS.ProcessEnv = { [GIT_CEILING_ENV]: existing };
    installGitCeiling("data", env);
    expect(env[GIT_CEILING_ENV]).toBe([existing, resolve("data")].join(delimiter));
  });

  it("adds a folder once however often it is installed", () => {
    const env: NodeJS.ProcessEnv = {};
    installGitCeiling("data", env);
    installGitCeiling("data", env);
    expect(env[GIT_CEILING_ENV]).toBe(resolve("data"));
  });
});
