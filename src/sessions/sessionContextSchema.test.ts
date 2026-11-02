import { describe, expect, it, vi } from "vitest";
import { logger } from "../logger.js";
import { parseSessionContextFile } from "../sessions.js";

const required = {
  sessionId: "C1-1-1-U1-1000",
  channelId: "C1",
  userId: "U1",
  createdAt: 1000,
};

describe("parseSessionContextFile", () => {
  it("accepts a current file and keeps unknown keys", () => {
    const parsed = parseSessionContextFile({
      ...required,
      trigger: { type: "mentions", messageText: "hi" },
      messages: [{ role: "assistant", ts: 0, text: "yo" }],
      somethingUnknown: "kept",
    });

    expect(parsed).toMatchObject({ ...required, somethingUnknown: "kept" });
  });

  it("accepts a pre-unified file with originalQuestion and no messages or trigger", () => {
    const parsed = parseSessionContextFile({ ...required, originalQuestion: "legacy q" });

    expect(parsed?.originalQuestion).toBe("legacy q");
  });

  it("accepts a first-wave file with an initial message and no trigger", () => {
    const parsed = parseSessionContextFile({
      ...required,
      messages: [{ role: "user", source: "initial", text: "hi" }],
    });

    expect(parsed?.messages).toHaveLength(1);
  });

  it("moves accessGranted to accessGrants", () => {
    const parsed = parseSessionContextFile({
      ...required,
      messages: [],
      accessGranted: ["C1"],
    });

    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("accessGranted");
    expect(parsed).toHaveProperty("accessGrants");
  });

  it("returns null for a non-object", () => {
    expect(parseSessionContextFile("not a session")).toBeNull();
  });

  it.each([
    ["sessionId", { channelId: "C1", userId: "U1", createdAt: 1000, messages: [] }],
    ["channelId", { sessionId: "s", userId: "U1", createdAt: 1000, messages: [] }],
    ["userId", { sessionId: "s", channelId: "C1", createdAt: 1000, messages: [] }],
    ["createdAt", { sessionId: "s", channelId: "C1", userId: "U1", messages: [] }],
  ])("returns null when %s is missing", (_field, file) => {
    expect(parseSessionContextFile(file)).toBeNull();
  });

  it("returns null for a file with neither messages nor originalQuestion", () => {
    expect(parseSessionContextFile({ ...required })).toBeNull();
  });

  it("returns null when trigger has no type", () => {
    expect(parseSessionContextFile({ ...required, trigger: {}, messages: [] })).toBeNull();
  });

  it("returns null when a message has no role", () => {
    expect(parseSessionContextFile({ ...required, messages: [{}] })).toBeNull();
  });

  it("logs the failing path and reason on a rejection", () => {
    const warn = vi.spyOn(logger, "warn");

    parseSessionContextFile({ ...required, createdAt: "soon", messages: [] });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("createdAt: "));
  });
});
