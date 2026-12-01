import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config, RepositoryConfig } from "../config.js";
import { stub } from "../testStubs.js";
import {
  type CodeChannelAccessDeps,
  type TurnCodeChannelAccessDeps,
  resolveCodeChannelAccess,
  resolveTurnCodeChannelAccess,
} from "./access.js";
import type { CodeChannelEntry } from "./registry.js";

const repo: RepositoryConfig = {
  name: "app",
  url: "https://example.com/app.git",
  description: "The app",
};

function entry(overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
  return {
    repo: "app",
    branch: "feature",
    channelId: "C_A",
    frontSessionId: "session-1",
    kickoffTs: "1.000",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const helperEntry = (): CodeChannelEntry =>
  entry({ helpers: [{ userId: "U_HELPER", grantedBy: "U_DEV", grantedAt: "2026-01-02" }] });

describe("resolveCodeChannelAccess", () => {
  let config: Config;
  let deps: { [K in keyof CodeChannelAccessDeps]: Mock<CodeChannelAccessDeps[K]> };

  beforeEach(() => {
    config = stub<Config>({});
    deps = {
      getRole: vi.fn<CodeChannelAccessDeps["getRole"]>(),
      getConfig: vi.fn<CodeChannelAccessDeps["getConfig"]>().mockReturnValue(config),
      findRepoByName: vi.fn<CodeChannelAccessDeps["findRepoByName"]>().mockReturnValue(repo),
      canReadRepo: vi.fn<CodeChannelAccessDeps["canReadRepo"]>().mockReturnValue(true),
      canWriteRepo: vi.fn<CodeChannelAccessDeps["canWriteRepo"]>().mockReturnValue(true),
    };
  });

  it("gives a dev with write access dev access", async () => {
    const result = await resolveCodeChannelAccess({ userId: "U_DEV", role: "dev" }, entry(), deps);
    expect(result).toBe("dev");
    expect(deps.findRepoByName).toHaveBeenCalledWith("app", config);
    expect(deps.canReadRepo).toHaveBeenCalledWith("dev", repo);
    expect(deps.canWriteRepo).toHaveBeenCalledWith("dev", repo);
  });

  it("gives a dev below the write threshold no access", async () => {
    deps.canWriteRepo.mockReturnValue(false);
    const result = await resolveCodeChannelAccess({ userId: "U_DEV", role: "dev" }, entry(), deps);
    expect(result).toBe("none");
    expect(deps.canWriteRepo).toHaveBeenCalledWith("dev", repo);
  });

  it("gives the system role with write access dev access", async () => {
    const result = await resolveCodeChannelAccess(
      { userId: "SYSTEM", role: "system" },
      entry(),
      deps,
    );
    expect(result).toBe("dev");
    expect(deps.canWriteRepo).toHaveBeenCalledWith("system", repo);
  });

  it("gives a member helper helper access while the granter is a dev with write access", async () => {
    deps.getRole.mockResolvedValue("dev");
    const result = await resolveCodeChannelAccess(
      { userId: "U_HELPER", role: "member" },
      helperEntry(),
      deps,
    );
    expect(result).toBe("helper");
    expect(deps.getRole).toHaveBeenCalledWith("U_DEV");
    expect(deps.canWriteRepo).toHaveBeenCalledWith("dev", repo);
  });

  it("gives a helper no access once the granter's role dropped to member", async () => {
    deps.getRole.mockResolvedValue("member");
    const result = await resolveCodeChannelAccess(
      { userId: "U_HELPER", role: "member" },
      helperEntry(),
      deps,
    );
    expect(result).toBe("none");
    expect(deps.getRole).toHaveBeenCalledWith("U_DEV");
  });

  it("gives a helper no access when the granter lost write access", async () => {
    deps.getRole.mockResolvedValue("dev");
    deps.canWriteRepo.mockImplementation((role) => role !== "dev");
    const result = await resolveCodeChannelAccess(
      { userId: "U_HELPER", role: "member" },
      helperEntry(),
      deps,
    );
    expect(result).toBe("none");
    expect(deps.canWriteRepo).toHaveBeenCalledWith("dev", repo);
  });

  it("gives a helper below the read threshold no access", async () => {
    deps.canReadRepo.mockReturnValue(false);
    deps.getRole.mockResolvedValue("dev");
    const result = await resolveCodeChannelAccess(
      { userId: "U_HELPER", role: "member" },
      helperEntry(),
      deps,
    );
    expect(result).toBe("none");
    expect(deps.canReadRepo).toHaveBeenCalledWith("member", repo);
    expect(deps.getRole).not.toHaveBeenCalled();
  });

  it("gives a helper of another channel no access", async () => {
    deps.getRole.mockResolvedValue("dev");
    const channelB = entry({
      channelId: "C_B",
      helpers: [{ userId: "U_OTHER", grantedBy: "U_DEV", grantedAt: "2026-01-02" }],
    });
    const result = await resolveCodeChannelAccess(
      { userId: "U_HELPER", role: "member" },
      channelB,
      deps,
    );
    expect(result).toBe("none");
    expect(deps.getRole).not.toHaveBeenCalled();
  });

  it("gives a stored helper who is now a dev with write access dev access", async () => {
    const result = await resolveCodeChannelAccess(
      { userId: "U_HELPER", role: "dev" },
      helperEntry(),
      deps,
    );
    expect(result).toBe("dev");
    expect(deps.getRole).not.toHaveBeenCalled();
  });

  it("gives no access to an archived channel", async () => {
    const result = await resolveCodeChannelAccess(
      { userId: "U_DEV", role: "dev" },
      entry({ archivedAt: "2026-01-03T00:00:00.000Z" }),
      deps,
    );
    expect(result).toBe("none");
    expect(deps.findRepoByName).not.toHaveBeenCalled();
  });

  it("gives no access when the repository is unknown", async () => {
    deps.findRepoByName.mockReturnValue(undefined);
    const result = await resolveCodeChannelAccess({ userId: "U_DEV", role: "dev" }, entry(), deps);
    expect(result).toBe("none");
    expect(deps.findRepoByName).toHaveBeenCalledWith("app", config);
    expect(deps.canReadRepo).not.toHaveBeenCalled();
  });
});

describe("resolveTurnCodeChannelAccess", () => {
  let deps: { [K in keyof TurnCodeChannelAccessDeps]: Mock<TurnCodeChannelAccessDeps[K]> };

  beforeEach(() => {
    deps = {
      findCodeChannelByChannel: vi.fn<TurnCodeChannelAccessDeps["findCodeChannelByChannel"]>(),
      resolveCodeChannelAccess: vi.fn<TurnCodeChannelAccessDeps["resolveCodeChannelAccess"]>(),
    };
  });

  it("gives no access in a channel the registry doesn't know", async () => {
    deps.findCodeChannelByChannel.mockResolvedValue(null);
    const result = await resolveTurnCodeChannelAccess(
      { userId: "U_DEV", role: "dev" },
      "C_UNKNOWN",
      deps,
    );
    expect(result).toBe("none");
    expect(deps.findCodeChannelByChannel).toHaveBeenCalledWith("C_UNKNOWN");
    expect(deps.resolveCodeChannelAccess).not.toHaveBeenCalled();
  });

  it("resolves access from the channel's registry entry", async () => {
    const channel = helperEntry();
    deps.findCodeChannelByChannel.mockResolvedValue(channel);
    deps.resolveCodeChannelAccess.mockResolvedValue("helper");
    const user = { userId: "U_HELPER", role: "member" as const };
    const result = await resolveTurnCodeChannelAccess(user, "C_A", deps);
    expect(result).toBe("helper");
    expect(deps.findCodeChannelByChannel).toHaveBeenCalledWith("C_A");
    expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(user, channel);
  });
});
