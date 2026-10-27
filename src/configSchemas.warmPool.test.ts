import { describe, expect, it } from "vitest";
import { warmPoolZod } from "./configSchemas.js";

const SIZE_ERROR = "Config 'claudeCode.warmPool.size' must be an integer in [1, 3]";

function firstIssue(value: unknown) {
  const result = warmPoolZod.safeParse(value);
  expect(result.success).toBe(false);
  return result.error?.issues[0];
}

describe("warmPoolZod", () => {
  it("enables a pool of 2 when absent", () => {
    expect(warmPoolZod.parse(undefined)).toEqual({ enabled: true, size: 2 });
  });

  it("defaults enabled to true and size to 2", () => {
    expect(warmPoolZod.parse({})).toEqual({ enabled: true, size: 2 });
  });

  it("accepts a disabled pool of the maximum size", () => {
    expect(warmPoolZod.parse({ enabled: false, size: 3 })).toEqual({ enabled: false, size: 3 });
  });

  it.each([0, 4])("rejects size %d", (size) => {
    expect(firstIssue({ size })?.message).toBe(SIZE_ERROR);
  });

  it("rejects a non-integer size", () => {
    expect(firstIssue({ size: 1.5 })?.message).toBe(SIZE_ERROR);
  });

  it("rejects a non-boolean enabled", () => {
    expect(firstIssue({ enabled: "yes" })?.message).toBe(
      "Config 'claudeCode.warmPool.enabled' must be a boolean",
    );
  });

  it("rejects an unknown key", () => {
    expect(firstIssue({ sise: 2 })?.code).toBe("unrecognized_keys");
  });

  it("rejects a non-object", () => {
    expect(firstIssue("on")?.message).toBe("Config 'claudeCode.warmPool' must be an object");
  });
});
