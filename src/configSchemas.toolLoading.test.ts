import { describe, expect, it } from "vitest";
import { toolLoadingZod } from "./configSchemas.js";

describe("toolLoadingZod", () => {
  it("returns undefined when absent", () => {
    expect(toolLoadingZod.parse(undefined)).toBeUndefined();
  });

  it("leaves budgets absent when not set", () => {
    expect(toolLoadingZod.parse({})).toEqual({});
  });

  it("leaves an unset budget field absent", () => {
    expect(toolLoadingZod.parse({ budgets: { inlineTotalKiB: 60 } })).toEqual({
      budgets: { inlineTotalKiB: 60 },
    });
  });

  it.each([
    { inlineTotalKiB: 1, inlinePerToolKiB: 1, baselineInstructionsKiB: 1 },
    { inlineTotalKiB: 1024, inlinePerToolKiB: 1024, baselineInstructionsKiB: 1024 },
  ])("accepts the bounds %o", (budgets) => {
    expect(toolLoadingZod.parse({ budgets })).toEqual({ budgets });
  });

  it.each(["inlineTotalKiB", "inlinePerToolKiB", "baselineInstructionsKiB"])(
    "rejects %s out of range or non-integer",
    (field) => {
      for (const value of [0, 1025, 2.5, "35"]) {
        const result = toolLoadingZod.safeParse({ budgets: { [field]: value } });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0]?.message).toBe(
          `Config 'toolLoading.budgets.${field}' must be an integer in [1, 1024]`,
        );
      }
    },
  );

  it("rejects an unknown key in budgets", () => {
    const result = toolLoadingZod.safeParse({ budgets: { inlineTotalKb: 60 } });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe("unrecognized_keys");
  });

  it("rejects an unknown top-level key", () => {
    const result = toolLoadingZod.safeParse({ budget: {} });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe("unrecognized_keys");
  });

  it("rejects a non-object", () => {
    const result = toolLoadingZod.safeParse("small");
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Config 'toolLoading' must be an object");
  });

  it("rejects non-object budgets", () => {
    const result = toolLoadingZod.safeParse({ budgets: 80 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Config 'toolLoading.budgets' must be an object");
  });
});
