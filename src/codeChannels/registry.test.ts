import { describe, it, expect } from "vitest";
import { codeChannelEntryZod } from "./registry.js";

const base = {
  repo: "acme/web",
  branch: "fix/typo",
  channelId: "C1",
  frontSessionId: "s1",
  kickoffTs: "1.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("codeChannelEntryZod", () => {
  it("parses an entry without requesterId or isPrivate", () => {
    const parsed = codeChannelEntryZod.safeParse(base);

    expect(parsed.success).toBe(true);
    expect(parsed.data?.requesterId).toBeUndefined();
    expect(parsed.data?.isPrivate).toBeUndefined();
  });

  it("keeps requesterId and isPrivate when present", () => {
    const parsed = codeChannelEntryZod.safeParse({
      ...base,
      requesterId: "U1",
      isPrivate: true,
    });

    expect(parsed.data).toMatchObject({ requesterId: "U1", isPrivate: true });
  });
});
