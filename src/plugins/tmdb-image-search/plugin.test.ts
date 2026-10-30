import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { tmdbImageSearchPlugin } from "./index.js";
import { createFindMovieTool, defaultFindMovieDeps } from "./findMovie.js";
import { createFindTvTool, defaultFindTvDeps } from "./findTv.js";
import { createFindPersonTool, defaultFindPersonDeps } from "./findPerson.js";
import type { ClackSdkSecrets } from "../../plugins-sdk/sdk.js";

describe("tmdb-image-search plugin load", () => {
  // The plugin never reads TMDB_READ_TOKEN at load time — tools resolve it per call — so
  // registration succeeding here is also the "loads without a token" guarantee.
  it("registers the three tools on the tmdb-image-search:search group", async () => {
    const { sdk, harvest } = createTestClackSdk(
      "tmdb-image-search",
      "/tmp/tmdb-image-search-plugin-test",
    );

    await tmdbImageSearchPlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "tmdb-image-search");
    assert.deepEqual(
      result.tools.map((t) => t.name),
      ["find_movie", "find_tv", "find_person"],
    );
    for (const registered of result.tools) {
      assert.equal(registered.minRole, "member");
    }
    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["tmdb-image-search:search", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "search"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);
    assert.equal(result.instructions.length, 0);

    assert.equal(result.toolMappings.get("find_movie"), "Searching TMDB movies — {title}");
    assert.equal(result.toolMappings.get("find_tv"), "Searching TMDB TV series — {title}");
    assert.equal(result.toolMappings.get("find_person"), "Searching TMDB people — {query}");
  });

  // Trivia routes by DESCRIPTION, not tool name — the category fit must be stated there.
  it("tool descriptions state their category fit", () => {
    const getSecret = vi.fn<ClackSdkSecrets["get"]>();
    assert.match(
      createFindMovieTool(defaultFindMovieDeps(getSecret)).description,
      /Movies category/,
    );
    assert.match(createFindTvTool(defaultFindTvDeps(getSecret)).description, /TV Series category/);
    assert.match(
      createFindPersonTool(defaultFindPersonDeps(getSecret)).description,
      /Actors category/,
    );
  });
});
