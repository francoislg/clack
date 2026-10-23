import { describe, expect, it } from "vitest";
import { isSlackUserId } from "./slackIds.js";

describe("isSlackUserId", () => {
  it.each(["U012ABC", "W012ABC"])("is true for %s", (value) => {
    expect(isSlackUserId(value)).toBe(true);
  });

  it.each(["thread-reply", "auto-respond", "", "u012abc", "C012ABC", "plugin:trivia"])(
    "is false for %j",
    (value) => {
      expect(isSlackUserId(value)).toBe(false);
    },
  );
});
