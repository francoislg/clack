import { afterEach, describe, expect, it } from "vitest";
import {
  clearPendingFocus,
  clearRecording,
  isRecording,
  markRecording,
  recordingSessionId,
  setPendingFocus,
  takePendingFocus,
} from "./recordingState.js";

afterEach(() => {
  clearRecording("C1");
  clearRecording("C2");
  clearPendingFocus("C1");
  clearPendingFocus("C2");
});

describe("recordingSessionId", () => {
  it("suffixes the front session id", () => {
    expect(recordingSessionId("s1")).toBe("s1:record");
  });
});

describe("recording mark", () => {
  it("is off by default", () => {
    expect(isRecording("C1")).toBe(false);
  });

  it("is on after markRecording, for that channel only", () => {
    markRecording("C1");

    expect(isRecording("C1")).toBe(true);
    expect(isRecording("C2")).toBe(false);
  });

  it("is off after clearRecording", () => {
    markRecording("C1");
    clearRecording("C1");

    expect(isRecording("C1")).toBe(false);
  });
});

describe("pending focus", () => {
  it("has none by default", () => {
    expect(takePendingFocus("C1")).toBeUndefined();
  });

  it("stores a focus for that channel only", () => {
    setPendingFocus("C1", "the login");

    expect(takePendingFocus("C2")).toBeUndefined();
    expect(takePendingFocus("C1")).toBe("the login");
  });

  it("replaces an earlier focus", () => {
    setPendingFocus("C1", "first");
    setPendingFocus("C1", "second");

    expect(takePendingFocus("C1")).toBe("second");
  });

  it("returns and removes the focus on take", () => {
    setPendingFocus("C1", "the login");

    expect(takePendingFocus("C1")).toBe("the login");
    expect(takePendingFocus("C1")).toBeUndefined();
  });

  it("removes the focus on clear", () => {
    setPendingFocus("C1", "the login");
    clearPendingFocus("C1");

    expect(takePendingFocus("C1")).toBeUndefined();
  });
});
