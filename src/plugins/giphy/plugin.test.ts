import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { giphyPlugin } from "./index.js";

describe("giphy plugin load", () => {
  it("registers the find_gif tool and its usage instruction on the giphy:gifs group", async () => {
    const { sdk, harvest } = createTestClackSdk("giphy", "/tmp/giphy-plugin-test");

    await giphyPlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "giphy");
    assert.equal(result.instructions.length, 1);
    assert.equal(result.instructions[0].role, "user");
    assert.equal(result.instructions[0].filename, "topics/giphy:gifs/giphy__usage.md");

    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "find_gif");
    assert.equal(result.tools[0].minRole, "member");
    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["giphy:gifs", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "gifs"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);

    const mapping = result.toolMappings.get("find_gif");
    assert.equal(mapping, "Finding a GIF — {query}");
  });
});
