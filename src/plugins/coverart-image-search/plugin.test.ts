import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { coverartImageSearchPlugin } from "./index.js";

describe("coverart-image-search plugin load", () => {
  it("registers the find_album tool on the coverart-image-search:search group with no configuration", async () => {
    const { sdk, harvest } = createTestClackSdk(
      "coverart-image-search",
      "/tmp/coverart-image-search-plugin-test",
    );

    await coverartImageSearchPlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "coverart-image-search");
    assert.deepEqual(result.errors, []);
    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "find_album");
    assert.equal(result.tools[0].minRole, "member");
    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["coverart-image-search:search", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "search"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);
    assert.equal(result.instructions.length, 0);

    const mapping = result.toolMappings.get("find_album");
    assert.equal(mapping, "Searching album covers — {album|vague_query}");
  });
});
