import { describe, it, expect } from "vitest";
import { resolveSubjectSpacingWindow } from "./subjectSpacing.js";
import type { TriviaConfig, TriviaGame } from "../core/configTypes.js";

function game(window?: number): TriviaGame {
  return {
    name: "g",
    channel: "C1",
    questionCron: "0 9 * * *",
    revealCron: "0 17 * * *",
    timezone: "UTC",
    enabled: true,
    ...(window !== undefined ? { subjectSpacing: { window } } : {}),
  };
}

function workspace(window?: number): TriviaConfig {
  return window !== undefined ? { subjectSpacing: { window } } : {};
}

describe("resolveSubjectSpacingWindow", () => {
  it("game tier wins over workspace", () => {
    expect(resolveSubjectSpacingWindow(game(5), workspace(12))).toBe(5);
    expect(resolveSubjectSpacingWindow(game(0), workspace(12))).toBe(0);
  });

  it("falls back to workspace when game is unset", () => {
    expect(resolveSubjectSpacingWindow(game(), workspace(12))).toBe(12);
  });

  it("defaults to 30 when neither tier sets it", () => {
    expect(resolveSubjectSpacingWindow(game(), workspace())).toBe(30);
    expect(resolveSubjectSpacingWindow(null, null)).toBe(30);
  });
});
