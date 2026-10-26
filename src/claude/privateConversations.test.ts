import { describe, expect, it } from "vitest";
import {
  selectConversation,
  withPrivateConversation,
  type ConversationState,
  type PrivateConversation,
} from "./privateConversations.js";

describe("selectConversation", () => {
  it("uses the shared conversation when there is no requester, even with private entries", () => {
    const state: ConversationState = {
      sdkSessionId: "shared-1",
      lastSeenThreadTs: "100.1",
      privateConversations: [{ userId: "U1", sdkSessionId: "priv-1", lastSeenThreadTs: "200.1" }],
    };
    expect(selectConversation(state, null, true, true)).toEqual({
      kind: "shared",
      resumeId: "shared-1",
      fork: false,
      lastSeenThreadTs: "100.1",
    });
  });

  it.each([true, false])(
    "continues the owner's private conversation (full feature: %s)",
    (full) => {
      const state: ConversationState = {
        sdkSessionId: "shared-1",
        lastSeenThreadTs: "100.1",
        privateConversations: [{ userId: "U1", sdkSessionId: "priv-1", lastSeenThreadTs: "200.1" }],
      };
      expect(selectConversation(state, "U1", full, true)).toEqual({
        kind: "private",
        ownerId: "U1",
        resumeId: "priv-1",
        fork: false,
        lastSeenThreadTs: "200.1",
      });
    },
  );

  it("continues an owner entry with no sdkSessionId without a resumeId", () => {
    const state: ConversationState = {
      sdkSessionId: "shared-1",
      privateConversations: [{ userId: "U1" }],
    };
    expect(selectConversation(state, "U1", true, true)).toEqual({
      kind: "private",
      ownerId: "U1",
      fork: false,
    });
  });

  it("forks a new private conversation from an existing shared one", () => {
    const state: ConversationState = { sdkSessionId: "shared-1", lastSeenThreadTs: "100.1" };
    expect(selectConversation(state, "U1", true, true)).toEqual({
      kind: "private",
      ownerId: "U1",
      resumeId: "shared-1",
      fork: true,
      lastSeenThreadTs: "100.1",
    });
  });

  it("starts a fresh private conversation when there is no shared one", () => {
    expect(selectConversation({}, "U1", true, true)).toEqual({
      kind: "private",
      ownerId: "U1",
      fork: false,
    });
  });

  it("uses the shared conversation for another user without the full feature", () => {
    const state: ConversationState = {
      sdkSessionId: "shared-1",
      lastSeenThreadTs: "100.1",
      privateConversations: [{ userId: "U1", sdkSessionId: "priv-1", lastSeenThreadTs: "200.1" }],
    };
    expect(selectConversation(state, "U2", false, true)).toEqual({
      kind: "shared",
      resumeId: "shared-1",
      fork: false,
      lastSeenThreadTs: "100.1",
    });
  });

  it("gives another user with the full feature their own new private conversation", () => {
    const state: ConversationState = {
      sdkSessionId: "shared-1",
      lastSeenThreadTs: "100.1",
      privateConversations: [{ userId: "U1", sdkSessionId: "priv-1", lastSeenThreadTs: "200.1" }],
    };
    expect(selectConversation(state, "U2", true, true)).toEqual({
      kind: "private",
      ownerId: "U2",
      resumeId: "shared-1",
      fork: true,
      lastSeenThreadTs: "100.1",
    });
  });

  it("uses the shared conversation for the owner's unaddressed turn", () => {
    const state: ConversationState = {
      sdkSessionId: "shared-1",
      lastSeenThreadTs: "100.1",
      privateConversations: [{ userId: "U1", sdkSessionId: "priv-1", lastSeenThreadTs: "200.1" }],
    };
    expect(selectConversation(state, "U1", true, false)).toEqual({
      kind: "shared",
      resumeId: "shared-1",
      fork: false,
      lastSeenThreadTs: "100.1",
    });
  });

  it("uses the shared conversation for an unaddressed turn with the full feature", () => {
    const state: ConversationState = { sdkSessionId: "shared-1", lastSeenThreadTs: "100.1" };
    expect(selectConversation(state, "U2", true, false)).toEqual({
      kind: "shared",
      resumeId: "shared-1",
      fork: false,
      lastSeenThreadTs: "100.1",
    });
  });

  it("uses the shared conversation for legacy state with no privateConversations", () => {
    const state: ConversationState = { sdkSessionId: "shared-1", lastSeenThreadTs: "100.1" };
    expect(selectConversation(state, "U1", false, true)).toEqual({
      kind: "shared",
      resumeId: "shared-1",
      fork: false,
      lastSeenThreadTs: "100.1",
    });
  });
});

describe("withPrivateConversation", () => {
  it("appends an entry for a new user", () => {
    expect(withPrivateConversation(undefined, { userId: "U1", sdkSessionId: "a" })).toEqual([
      { userId: "U1", sdkSessionId: "a" },
    ]);
  });

  it("replaces the user's entry and leaves other entries untouched", () => {
    const other: PrivateConversation = { userId: "U2", sdkSessionId: "b" };
    const list: PrivateConversation[] = [{ userId: "U1", sdkSessionId: "a" }, other];
    const result = withPrivateConversation(list, { userId: "U1", sdkSessionId: "c" });
    expect(result).toEqual([{ userId: "U1", sdkSessionId: "c" }, other]);
    expect(result[1]).toBe(other);
  });

  it("does not mutate the input list", () => {
    const list: PrivateConversation[] = [{ userId: "U1", sdkSessionId: "a" }];
    const snapshot = structuredClone(list);
    const result = withPrivateConversation(list, { userId: "U2", sdkSessionId: "b" });
    withPrivateConversation(list, { userId: "U1", sdkSessionId: "c" });
    expect(list).toEqual(snapshot);
    expect(result).not.toBe(list);
  });
});
