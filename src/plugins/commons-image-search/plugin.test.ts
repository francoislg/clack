import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { commonsImageSearchPlugin } from "./index.js";

describe("commons-image-search plugin load", () => {
  it("registers the find_subject tool on the commons-image-search:search group", async () => {
    const { sdk, harvest } = createTestClackSdk(
      "commons-image-search",
      "/tmp/commons-image-search-plugin-test",
    );

    await commonsImageSearchPlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "commons-image-search");
    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "find_subject");
    assert.equal(result.tools[0].minRole, "member");
    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["commons-image-search:search", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "search"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);
    assert.equal(result.instructions.length, 0);

    const mapping = result.toolMappings.get("find_subject");
    assert.equal(mapping, "Searching Wikimedia — {wikipedia_title}");
  });
});
