import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createTestClackSdk } from "../../plugins-sdk/testHelpers.js";
import { geolocationPlugin } from "./index.js";

function makeSdk() {
  return createTestClackSdk("geolocation", "/tmp/geolocation-plugin-test");
}

describe("geolocation plugin load", () => {
  it("registers one member-tier tool and its usage instruction on the geolocation:lookup group, no cron or Slack surface", async () => {
    const { sdk, harvest } = makeSdk();

    // No .mmdb exists at the temp data dir → the plugin still loads (degraded reader).
    await geolocationPlugin(sdk);
    const result = harvest();

    assert.equal(result.name, "geolocation");

    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "geolocate_ip");
    assert.equal(result.tools[0].minRole, "member");

    assert.equal(result.instructions.length, 1);
    assert.equal(result.instructions[0].role, "user");
    assert.equal(
      result.instructions[0].filename,
      "topics/geolocation+lookup/geolocation__usage.md",
    );

    assert.equal(result.toolMappings.get("geolocate_ip"), "Geolocating IPs — {ips}");

    assert.deepEqual(
      result.mcpServers.map((server) => [server.fullName, server.kind]),
      [["geolocation:lookup", "onDemand"]],
    );
    assert.ok(result.tools.every((registered) => registered.serverKey === "lookup"));
    assert.equal(result.tools.filter((registered) => registered.serverKey === undefined).length, 0);
    assert.equal(result.watchers?.length ?? 0, 0);
    assert.equal(result.actionHandlers.length, 0);
    assert.equal(result.viewHandlers.length, 0);
  });

  it("loads in degraded mode and reports an error when the database is corrupted", async () => {
    const { sdk, harvest } = makeSdk();
    // A present-but-unparseable .mmdb: readFileBuffer returns bytes, but the Reader rejects them.
    vi.spyOn(sdk, "readFileBuffer").mockResolvedValue(Buffer.from("NOT-AN-MMDB"));

    await geolocationPlugin(sdk);
    const result = harvest();

    // The corrupt file is surfaced to admins via the plugin error banner...
    assert.equal(result.errors?.length, 1);
    assert.match(result.errors?.[0] ?? "", /dbip-country-lite\.mmdb/);
    // ...but the plugin still registers its tool (which will report the DB is not installed).
    assert.equal(result.tools.length, 1);
    assert.equal(result.tools[0].name, "geolocate_ip");
  });
});
