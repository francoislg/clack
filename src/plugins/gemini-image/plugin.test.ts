import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { geminiImagePlugin } from "./index.js";

describe("gemini-image plugin load", () => {
  it("registers the member-gated generate_image tool and its usage instruction on the gemini-image:images group", async () => {
    const { sdk, harvest } = createTestClackSdk("gemini-image", "/tmp/gemini-image-plugin-test");

    await geminiImagePlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "gemini-image");
    assert.equal(result.instructions.length, 1);
    assert.equal(result.instructions[0].role, "user");
    assert.equal(
      result.instructions[0].filename,
      "topics/gemini-image:images/gemini-image__usage.md",
    );

    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "generate_image");
    assert.equal(result.tools[0].minRole, "member");
    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["gemini-image:images", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "images"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);

    const mapping = result.toolMappings.get("generate_image");
    assert.equal(mapping, "Generating an image — {prompt}");
  });
});
