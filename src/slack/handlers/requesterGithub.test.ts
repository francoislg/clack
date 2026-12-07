import { beforeEach, describe, expect, it, vi } from "vitest";
import type { getUserRecord } from "../../userRegistry.js";
import { requesterGithubUsername } from "./requesterGithub.js";

describe("requesterGithubUsername", () => {
  let lookup: ReturnType<typeof vi.fn<typeof getUserRecord>>;

  beforeEach(() => {
    lookup = vi.fn<typeof getUserRecord>();
  });

  it("returns the registry's github username for the user", async () => {
    lookup.mockResolvedValue({
      userId: "U1",
      displayName: "Ada",
      lastFetched: 0,
      github: { username: "ada-gh" },
    });

    await expect(requesterGithubUsername(lookup, "U1")).resolves.toBe("ada-gh");
    expect(lookup).toHaveBeenCalledWith("U1");
  });

  it("returns null when the user has no registry record", async () => {
    lookup.mockResolvedValue(null);

    await expect(requesterGithubUsername(lookup, "U1")).resolves.toBeNull();
  });

  it("returns null when the record has no github handle", async () => {
    lookup.mockResolvedValue({ userId: "U1", displayName: "Ada", lastFetched: 0 });

    await expect(requesterGithubUsername(lookup, "U1")).resolves.toBeNull();
  });

  it("returns null instead of throwing when the lookup fails", async () => {
    lookup.mockRejectedValue(new Error("registry unreadable"));

    await expect(requesterGithubUsername(lookup, "U1")).resolves.toBeNull();
  });
});
