import { describe, expectTypeOf, it } from "vitest";
import assert from "node:assert/strict";
import type { z } from "zod";
import {
  connectionToolMappingZod,
  toolMappingConfigZod,
  type ToolMappingConfig,
} from "./toolMappingSchema.js";

describe("toolMappingConfigZod", () => {
  it("accepts a full config with localized maps", () => {
    const config = {
      tools: {
        plain: "Plain {x}",
        rich: {
          label: { en: "Doing {x}", fr: "Action {x}" },
          group: "g1",
          itemDetail: { en: "item {x}", fr: "élément {x}" },
          hidden: false,
        },
      },
      default: { en: "Running {tool}", fr: "Exécution de {tool}" },
      hidden: ["secret"],
      conditionalHidden: [{ tool: "Read", arg: "file_path", pattern: "^tool-results/" }],
      group: { en: "Checking", fr: "Vérification" },
      maxDetails: 3,
      groups: { g1: { title: { en: "Group", fr: "Groupe" }, maxDetails: 2 }, g2: "Plain group" },
      argOptions: { id: { from: "url", pattern: "/(\\d+)$", truncate: 20 } },
    };
    const parsed = toolMappingConfigZod.safeParse(config);
    assert.ok(parsed.success, parsed.success ? "" : parsed.error.message);
    assert.deepEqual(parsed.data, config);
  });

  it("strips an unknown top-level key", () => {
    const parsed = toolMappingConfigZod.safeParse({ default: "Checking", labels: { a: "b" } });
    assert.ok(parsed.success);
    assert.deepEqual(parsed.data, { default: "Checking" });
  });

  it("rejects a non-numeric maxDetails", () => {
    const parsed = toolMappingConfigZod.safeParse({ group: "Checking", maxDetails: "3" });
    assert.equal(parsed.success, false);
  });
});

describe("connectionToolMappingZod", () => {
  it("accepts a default and a group", () => {
    const parsed = connectionToolMappingZod.safeParse({
      default: "Checking Acme",
      group: "Checking Acme",
    });
    assert.ok(parsed.success, parsed.success ? "" : parsed.error.message);
  });

  it("rejects a missing default, naming the field", () => {
    const parsed = connectionToolMappingZod.safeParse({ group: "Checking Acme" });
    assert.equal(parsed.success, false);
    assert.ok(parsed.error?.issues.some((issue) => issue.path[0] === "default"));
  });

  it("rejects an empty default string", () => {
    assert.equal(connectionToolMappingZod.safeParse({ default: "" }).success, false);
  });

  it("rejects an empty default language map", () => {
    assert.equal(connectionToolMappingZod.safeParse({ default: {} }).success, false);
  });

  it("rejects an unknown top-level key", () => {
    const parsed = connectionToolMappingZod.safeParse({
      default: "Checking Acme",
      labels: { run: "Running" },
    });
    assert.equal(parsed.success, false);
  });

  it("rejects an unknown key inside a tool entry object", () => {
    const parsed = connectionToolMappingZod.safeParse({
      default: "Checking Acme",
      tools: { run: { label: "Running", icon: "rocket" } },
    });
    assert.equal(parsed.success, false);
  });

  it("accepts a localized default", () => {
    const parsed = connectionToolMappingZod.safeParse({
      default: { en: "Checking Acme", fr: "Vérification d'Acme" },
    });
    assert.ok(parsed.success, parsed.success ? "" : parsed.error.message);
  });

  it("rejects an empty tool string entry", () => {
    const parsed = connectionToolMappingZod.safeParse({
      default: "Checking Acme",
      tools: { org_health: "" },
    });
    assert.equal(parsed.success, false);
  });

  it("rejects an empty tool label", () => {
    const parsed = connectionToolMappingZod.safeParse({
      default: "Checking Acme",
      tools: { org_health: { label: "" } },
    });
    assert.equal(parsed.success, false);
  });

  it("rejects an empty group title map", () => {
    const parsed = connectionToolMappingZod.safeParse({
      default: "Checking Acme",
      groups: { g: { title: {} } },
    });
    assert.equal(parsed.success, false);
  });

  it("parses to a value assignable to ToolMappingConfig", () => {
    expectTypeOf<z.infer<typeof connectionToolMappingZod>>().toExtend<ToolMappingConfig>();
  });
});

describe("toolMappingConfigZod text fields", () => {
  it("still accepts an empty tool string entry", () => {
    assert.equal(toolMappingConfigZod.safeParse({ tools: { x: "" } }).success, true);
  });
});
