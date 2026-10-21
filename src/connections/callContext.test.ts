import { beforeEach, describe, expect, it } from "vitest";
import {
  endCallContext,
  issueCallContext,
  lookupCallContext,
  resetCallContextsForTesting,
  withCallContext,
} from "./callContext.js";
import type { TurnContext } from "../plugins-sdk/sdk.js";

const ENTRY = {
  requesterId: "U1",
  conversation: "dm" as const,
  pluginName: "google",
  feature: "google:drive",
};

describe("callContext", () => {
  beforeEach(() => {
    resetCallContextsForTesting();
  });

  it("issues a context carrying the requester and conversation", () => {
    const ctx = issueCallContext(ENTRY);
    expect(ctx).toEqual({ requesterId: "U1", conversation: "dm", callId: expect.any(String) });
    expect(lookupCallContext(ctx)).toEqual(ENTRY);
  });

  it("issues a distinct call id per call", () => {
    expect(issueCallContext(ENTRY).callId).not.toBe(issueCallContext(ENTRY).callId);
  });

  it("forgets an ended context", () => {
    const ctx = issueCallContext(ENTRY);
    endCallContext(ctx.callId);
    expect(lookupCallContext(ctx)).toBeUndefined();
  });

  it("refuses a context whose fields differ from the issued ones", () => {
    const ctx = issueCallContext(ENTRY);
    expect(lookupCallContext({ ...ctx, requesterId: "U2" })).toBeUndefined();
    expect(lookupCallContext({ ...ctx, conversation: "channel" })).toBeUndefined();
  });

  it("refuses values that are not a context", () => {
    expect(lookupCallContext(undefined)).toBeUndefined();
    expect(lookupCallContext("id")).toBeUndefined();
    expect(
      lookupCallContext({ callId: 42, requesterId: "U1", conversation: "dm" }),
    ).toBeUndefined();
    expect(
      lookupCallContext({ callId: "made-up", requesterId: "U1", conversation: "dm" }),
    ).toBeUndefined();
  });

  it("keeps the context live while run runs and ends it after", async () => {
    let seen: TurnContext | undefined;
    const result = await withCallContext(ENTRY, async (ctx) => {
      seen = ctx;
      expect(lookupCallContext(ctx)).toEqual(ENTRY);
      return "done";
    });
    expect(result).toBe("done");
    expect(lookupCallContext(seen)).toBeUndefined();
  });

  it("ends the context when run throws", async () => {
    let seen: TurnContext | undefined;
    await expect(
      withCallContext(ENTRY, async (ctx) => {
        seen = ctx;
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(lookupCallContext(seen)).toBeUndefined();
  });
});
