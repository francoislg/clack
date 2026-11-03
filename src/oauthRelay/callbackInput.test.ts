import { describe, it, expect } from "vitest";
import { claimBodyZod, parseCallback, statesBodyZod } from "./callbackInput.js";

const STATE = "s".repeat(43);
const HASH = "0".repeat(64);

function parse(params: Record<string, string>): ReturnType<typeof parseCallback> {
  return parseCallback(new URLSearchParams(params));
}

describe("parseCallback", () => {
  it("accepts a valid code", () => {
    expect(parse({ code: "abc.DEF_~/+=-1", state: STATE })).toEqual({
      kind: "code",
      state: STATE,
      code: "abc.DEF_~/+=-1",
    });
  });

  it("accepts a valid error, which wins over code", () => {
    expect(parse({ error: "access_denied", code: "abc", state: STATE })).toEqual({
      kind: "error",
      state: STATE,
      error: "access_denied",
    });
  });

  it("rejects a code with characters outside the charset", () => {
    expect(parse({ code: "a<b", state: STATE })).toEqual({ kind: "invalid" });
  });

  it("rejects a code over 2048 characters", () => {
    expect(parse({ code: "a".repeat(2048), state: STATE }).kind).toBe("code");
    expect(parse({ code: "a".repeat(2049), state: STATE })).toEqual({ kind: "invalid" });
  });

  it("rejects an unknown error value", () => {
    expect(parse({ error: "<script>", code: "abc", state: STATE })).toEqual({ kind: "invalid" });
  });

  it("rejects a missing state", () => {
    expect(parse({ code: "abc" })).toEqual({ kind: "invalid" });
  });

  it("rejects a 42-character state", () => {
    expect(parse({ code: "abc", state: "s".repeat(42) })).toEqual({ kind: "invalid" });
  });

  it("rejects a missing code without error", () => {
    expect(parse({ state: STATE })).toEqual({ kind: "invalid" });
  });

  it("ignores every other parameter", () => {
    expect(
      parse({
        code: "abc",
        state: STATE,
        error_description: "<b>x</b>",
        team: "T999",
        app: "A999",
        redirect: "https://evil.example",
      }),
    ).toEqual({ kind: "code", state: STATE, code: "abc" });
  });
});

describe("body schemas", () => {
  it("accepts well-formed bodies", () => {
    expect(statesBodyZod.safeParse({ hash: HASH }).success).toBe(true);
    expect(claimBodyZod.safeParse({ hashes: [HASH] }).success).toBe(true);
  });

  it("reject unknown fields", () => {
    expect(statesBodyZod.safeParse({ hash: HASH, extra: 1 }).success).toBe(false);
    expect(claimBodyZod.safeParse({ hashes: [HASH], extra: 1 }).success).toBe(false);
  });

  it("bound the claim batch to 1..50 hashes", () => {
    expect(claimBodyZod.safeParse({ hashes: [] }).success).toBe(false);
    expect(claimBodyZod.safeParse({ hashes: Array.from({ length: 51 }, () => HASH) }).success).toBe(
      false,
    );
  });
});
