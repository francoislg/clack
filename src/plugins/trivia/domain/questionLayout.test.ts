import { describe, it, expect } from "vitest";
import { resolveQuestionLayout } from "./questionLayout.js";

describe("resolveQuestionLayout", () => {
  it("defaults to card when there is no workspace config", () => {
    expect(resolveQuestionLayout(null)).toBe("card");
  });

  it("defaults to card when the workspace does not set it", () => {
    expect(resolveQuestionLayout({})).toBe("card");
  });

  it("returns the workspace value when set", () => {
    expect(resolveQuestionLayout({ questionLayout: "container" })).toBe("container");
  });
});
