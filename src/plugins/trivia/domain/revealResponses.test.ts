import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { resolveRevealResponses } from "./revealResponses.js";

describe("resolveRevealResponses", () => {
  it("returns the stamped mode", () => {
    assert.equal(resolveRevealResponses({ revealResponses: "no" }), "no");
  });

  it("defaults an unstamped question to yes", () => {
    assert.equal(resolveRevealResponses({}), "yes");
  });
});
