import { afterEach, describe, expect, it } from "vitest";
import {
  clearRecording,
  hasPendingRecording,
  isRecording,
  markRecording,
  recordingSessionId,
  setPendingRecording,
  takePendingRecording,
} from "./recordingState.js";

afterEach(() => {
  clearRecording("C1");
  clearRecording("C2");
  takePendingRecording("C1");
  takePendingRecording("C2");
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

describe("pending recording", () => {
  it("has none by default", () => {
    expect(hasPendingRecording("C1")).toBe(false);
    expect(takePendingRecording("C1")).toBeUndefined();
  });

  it("stores a pending recording for that channel only", () => {
    setPendingRecording("C1", { text: "the login", requesterId: "U1" });

    expect(hasPendingRecording("C1")).toBe(true);
    expect(hasPendingRecording("C2")).toBe(false);
  });

  it("replaces an earlier pending recording", () => {
    setPendingRecording("C1", { text: "first", requesterId: "U1" });
    setPendingRecording("C1", { requesterId: "U2" });

    expect(takePendingRecording("C1")).toEqual({ requesterId: "U2" });
  });

  it("returns and removes the pending recording on take", () => {
    setPendingRecording("C1", { text: "the login", requesterId: "U1" });

    expect(takePendingRecording("C1")).toEqual({ text: "the login", requesterId: "U1" });
    expect(hasPendingRecording("C1")).toBe(false);
    expect(takePendingRecording("C1")).toBeUndefined();
  });
});
