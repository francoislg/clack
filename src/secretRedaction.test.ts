import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as SecretRedaction from "./secretRedaction.js";

let mod: typeof SecretRedaction;

// The registry is module state with no reset export: each test loads a fresh module instance.
beforeEach(async () => {
  vi.resetModules();
  mod = await vi.importActual<typeof SecretRedaction>("./secretRedaction.js");
});

describe("scrub", () => {
  it("returns text unchanged when nothing is registered", () => {
    expect(mod.scrub("nothing to hide here")).toBe("nothing to hide here");
  });

  it("replaces an exact registered value", () => {
    mod.registerSecret("sk-abcdef123456");
    expect(mod.scrub("token=sk-abcdef123456;")).toBe("token=[redacted];");
  });

  it("ignores values shorter than 8 characters", () => {
    mod.registerSecret("short12");
    expect(mod.scrub("value short12 here")).toBe("value short12 here");
  });

  it("does not replace a partial value", () => {
    mod.registerSecret("ghp_0123456789abcdef");
    expect(mod.scrub("prefix ghp_01234 only")).toBe("prefix ghp_01234 only");
  });

  it("replaces several values in one text", () => {
    mod.registerSecret("first-secret-value");
    mod.registerSecret("second-secret-value");
    expect(mod.scrub("a first-secret-value b second-secret-value c first-secret-value")).toBe(
      "a [redacted] b [redacted] c [redacted]",
    );
  });

  it("replaces overlapping values longest first", () => {
    mod.registerSecret("abcdefgh");
    mod.registerSecret("abcdefgh-ijklmnop");
    expect(mod.scrub("x abcdefgh-ijklmnop y abcdefgh")).toBe("x [redacted] y [redacted]");
  });

  it("matches a multi-line value in raw and JSON-escaped form", () => {
    const value = 'line-one\nline-two "quoted"';
    mod.registerSecret(value);
    expect(mod.scrub(`raw: ${value}`)).toBe("raw: [redacted]");
    expect(mod.scrub(JSON.stringify({ v: value }))).toBe('{"v":"[redacted]"}');
  });
});

describe("registerPemOrJsonFile", () => {
  const pemBodyLines = ["MIIEvQIBADANBgkqhkiG9w0BAQEFAASC", "BKcwggSjAgEAAoIBAQC7VJTUt9Us8cKj"];
  const pem = `-----BEGIN PRIVATE KEY-----\n${pemBodyLines.join("\n")}\n-----END PRIVATE KEY-----\n`;

  it("registers the whole content and the PEM body in both joined forms", () => {
    mod.registerPemOrJsonFile(pem);
    expect(mod.scrub(pem)).toBe("[redacted]");
    expect(mod.scrub(`k=${pemBodyLines.join("")}`)).toBe("k=[redacted]");
    expect(mod.scrub(`k=${pemBodyLines.join("\n")}`)).toBe("k=[redacted]");
  });

  it("registers a JSON private_key field", () => {
    const content = JSON.stringify({ type: "service_account", private_key: pem });
    mod.registerPemOrJsonFile(content);
    expect(mod.scrub(`leaked: ${pem}`)).toBe("leaked: [redacted]");
    expect(mod.scrub(`body: ${pemBodyLines.join("")}`)).toBe("body: [redacted]");
  });

  it("registers a one-value file without its trailing newline", () => {
    mod.registerPemOrJsonFile("c2VjcmV0LWtleS1ieXRlcy0wMTIzNDU2Nzg5YWJj\n");
    expect(mod.scrub("key=c2VjcmV0LWtleS1ieXRlcy0wMTIzNDU2Nzg5YWJj;")).toBe("key=[redacted];");
  });
});

describe("scrubDeep", () => {
  it("scrubs strings in nested objects and arrays without mutating the input", () => {
    mod.registerSecret("deep-secret-123");
    const date = new Date(0);
    const input = {
      a: "deep-secret-123",
      list: ["ok", { inner: "x deep-secret-123 y" }],
      n: 4,
      when: date,
    };
    const out = mod.scrubDeep(input);
    expect(out).toEqual({
      a: "[redacted]",
      list: ["ok", { inner: "x [redacted] y" }],
      n: 4,
      when: date,
    });
    expect(out.when).toBe(date);
    expect(input.a).toBe("deep-secret-123");
    expect(input.list[1]).toEqual({ inner: "x deep-secret-123 y" });
  });
});
