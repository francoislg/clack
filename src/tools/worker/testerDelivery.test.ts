import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  deliveryFilename,
  resolveInRecordings,
  testerUploadDestination,
} from "./testerDelivery.js";
import { makeWorkerConfig } from "./testCtx.js";

describe("deliveryFilename", () => {
  it("replaces slashes in the branch name with dashes", () => {
    assert.equal(
      deliveryFilename("feature/x", "Login", "mp4", new Set()),
      "test-feature-x-login.mp4",
    );
  });

  it("collapses runs of punctuation into one dash and trims the ends", () => {
    assert.equal(
      deliveryFilename("b", "  Case B: unknown country, button disabled!! ", "mp4", new Set()),
      "test-b-case-b-unknown-country-button-disabled.mp4",
    );
  });

  it("falls back to 'clip' for an empty or symbol-only title", () => {
    assert.equal(deliveryFilename("b", "", "mp4", new Set()), "test-b-clip.mp4");
    assert.equal(deliveryFilename("b", "!!! ???", "mp4", new Set()), "test-b-clip.mp4");
  });

  it("caps the slug at 60 characters without a trailing dash", () => {
    const title = `${"a".repeat(59)} bcdef`;
    assert.equal(deliveryFilename("b", title, "mp4", new Set()), `test-b-${"a".repeat(59)}.mp4`);
    assert.equal(
      deliveryFilename("b", "x".repeat(80), "mp4", new Set()),
      `test-b-${"x".repeat(60)}.mp4`,
    );
  });

  it("suffixes -2 then -3 when the name is taken, without mutating used", () => {
    const used = new Set(["test-b-login.mp4"]);
    assert.equal(deliveryFilename("b", "Login", "mp4", used), "test-b-login-2.mp4");
    used.add("test-b-login-2.mp4");
    assert.equal(deliveryFilename("b", "Login", "mp4", used), "test-b-login-3.mp4");
    assert.deepEqual([...used], ["test-b-login.mp4", "test-b-login-2.mp4"]);
  });

  it("uses the given extension in the name and in the suffixed name", () => {
    assert.equal(deliveryFilename("b", "Login", "png", new Set()), "test-b-login.png");
    assert.equal(
      deliveryFilename("b", "Login", "png", new Set(["test-b-login.png"])),
      "test-b-login-2.png",
    );
  });
});

describe("testerUploadDestination", () => {
  it("posts top-level in the channel, with no thread_ts, when topLevel is set", () => {
    assert.deepEqual(
      testerUploadDestination({ channelId: "C1", threadTs: "111.222", topLevel: true }),
      { channel_id: "C1" },
    );
  });

  it("posts in the run's thread otherwise", () => {
    assert.deepEqual(
      testerUploadDestination({ channelId: "C1", threadTs: "111.222", topLevel: false }),
      { channel_id: "C1", thread_ts: "111.222" },
    );
  });
});

describe("resolveInRecordings", () => {
  it("reports missing when no recordings folder is configured", async () => {
    const config = makeWorkerConfig();
    config.tester = { enabled: true };

    const result = await resolveInRecordings(config, "a.png");

    assert.deepEqual(result, {
      ok: false,
      reason: "missing",
      error: "No recordings folder is configured",
    });
  });
});
