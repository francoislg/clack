import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { tenorGifPlugin } from "./index.js";

describe("tenor-gif plugin load", () => {
  it("registers the find_gif tool and its usage instruction on the tenor-gif:gifs group", async () => {
    const { sdk, harvest } = createTestClackSdk("tenor-gif", "/tmp/tenor-gif-plugin-test");

    await tenorGifPlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "tenor-gif");
    assert.equal(result.instructions.length, 1);
    assert.equal(result.instructions[0].role, "user");
    assert.equal(result.instructions[0].filename, "topics/tenor-gif+gifs/tenor-gif__usage.md");

    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "find_gif");
    assert.equal(result.tools[0].minRole, "member");
    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["tenor-gif:gifs", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "gifs"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);

    const mapping = result.toolMappings.get("find_gif");
    assert.equal(mapping, "Finding a GIF — {query}");
  });
});
