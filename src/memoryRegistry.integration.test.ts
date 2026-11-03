import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  setMemoryRegistryDeps,
  resetMemoryRegistryDeps,
  clearMemoryCache,
  getMemory,
  rememberCore,
} from "./memoryRegistry.js";
import { inMemoryDeps } from "./memoryRegistry.testHelpers.js";

const fixedNow = new Date("2026-06-16T12:00:00.000Z");
const id = "tester-setup:acme";
const seed = "## Services\nold services\n\n## Quirks\nold quirks\n";

beforeEach(() => {
  clearMemoryCache();
  const { deps } = inMemoryDeps(() => fixedNow);
  setMemoryRegistryDeps(deps);
});

afterEach(() => {
  resetMemoryRegistryDeps();
  clearMemoryCache();
});

describe("memoryRegistry concurrent section updates", () => {
  it("keeps both updates when concurrent calls replace different sections", async () => {
    await rememberCore({ id, what: seed });
    await Promise.all([
      rememberCore({ id, sections: [{ name: "Services", body: "new services" }] }),
      rememberCore({ id, sections: [{ name: "Quirks", body: "new quirks" }] }),
    ]);
    expect((await getMemory(id))?.what).toBe(
      "## Services\nnew services\n\n## Quirks\nnew quirks\n",
    );
  });

  it("lets the later call win when concurrent calls replace the same section", async () => {
    await rememberCore({ id, what: seed });
    await Promise.all([
      rememberCore({ id, sections: [{ name: "Quirks", body: "first" }] }),
      rememberCore({ id, sections: [{ name: "Quirks", body: "second" }] }),
    ]);
    expect((await getMemory(id))?.what).toBe("## Services\nold services\n\n## Quirks\nsecond\n");
  });
});
