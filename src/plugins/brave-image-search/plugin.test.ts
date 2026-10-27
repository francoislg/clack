import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { braveImageSearchPlugin } from "./index.js";

describe("brave-image-search plugin load", () => {
  it("registers the find_image tool on the brave-image-search:search group", async () => {
    const { sdk, harvest } = createTestClackSdk(
      "brave-image-search",
      "/tmp/brave-image-search-plugin-test",
    );

    await braveImageSearchPlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "brave-image-search");
    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "find_image");
    assert.equal(result.tools[0].minRole, "member");
    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["brave-image-search:search", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "search"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);
    assert.equal(result.instructions.length, 0);

    const mapping = result.toolMappings.get("find_image");
    assert.equal(mapping, "Searching Brave Images — {query}");
  });
});
