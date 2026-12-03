import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { z } from "zod";
import {
  createCodeChannelsSurface,
  defaultCodeChannelsSurfaceDeps,
  type CodeChannelsSurfaceDeps,
} from "./codeChannels.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";
import { setCodeChannelPorts } from "../../codeChannels/ports.js";
import type { Config } from "../../config.js";
import type { CodeChannelView } from "../../codeChannels/view.js";
import { stub } from "../../testStubs.js";
import type { ClackSdkCodeChannels } from "../sdk.js";

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const BARE_ENTRY: CodeChannelEntry = {
  ...ENTRY,
  branch: "clack/fix/y",
  channelId: "C_BARE",
};

const ARCHIVED_ENTRY: CodeChannelEntry = {
  ...BARE_ENTRY,
  channelId: "C_ARCHIVED",
  archivedAt: "2026-01-05T00:00:00.000Z",
};

const FRESHNESS = { behindBy: 2, aheadBy: 3, hasConflicts: false };

const CONFIG = stub<Config>({ repositories: [] });

const CODE_VIEW: CodeChannelView = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  isPrivate: true,
  state: "running",
  owner: "U_OWNER",
  helpers: [],
};

const BARE_VIEW: CodeChannelView = { ...CODE_VIEW, branch: "clack/fix/y", channelId: "C_BARE" };

const dataSchema = z.object({ note: z.string() });

type MockedDeps = { [K in keyof CodeChannelsSurfaceDeps]: Mock<CodeChannelsSurfaceDeps[K]> };

describe("createCodeChannelsSurface", () => {
  let deps: MockedDeps;
  let warn: Mock<(message: string) => void>;
  let surface: ClackSdkCodeChannels;

  beforeEach(() => {
    deps = {
      enabled: vi.fn<CodeChannelsSurfaceDeps["enabled"]>(() => true),
      getConfig: vi.fn<CodeChannelsSurfaceDeps["getConfig"]>(() => CONFIG),
      listOpenCodeChannels: vi.fn<CodeChannelsSurfaceDeps["listOpenCodeChannels"]>(async () => [
        ENTRY,
        BARE_ENTRY,
      ]),
      findCodeChannelByChannel: vi.fn<CodeChannelsSurfaceDeps["findCodeChannelByChannel"]>(
        async () => null,
      ),
      mergeCodeChannelPluginData: vi.fn<CodeChannelsSurfaceDeps["mergeCodeChannelPluginData"]>(
        async () => true,
      ),
      resolveCodeChannelAccess: vi.fn<CodeChannelsSurfaceDeps["resolveCodeChannelAccess"]>(
        async () => "none",
      ),
      getRole: vi.fn<CodeChannelsSurfaceDeps["getRole"]>(async () => "dev"),
      readBranchFreshness: vi.fn<CodeChannelsSurfaceDeps["readBranchFreshness"]>(
        async () => FRESHNESS,
      ),
      codeChannelView: vi.fn<CodeChannelsSurfaceDeps["codeChannelView"]>((entry) =>
        entry.channelId === "C_CODE" ? CODE_VIEW : BARE_VIEW,
      ),
      readEntryFreshness: vi.fn<CodeChannelsSurfaceDeps["readEntryFreshness"]>(
        async () => FRESHNESS,
      ),
      workerState: vi.fn<CodeChannelsSurfaceDeps["workerState"]>((entry) =>
        entry.channelId === "C_CODE" ? "running" : "idle",
      ),
    };
    warn = vi.fn<(message: string) => void>();
    surface = createCodeChannelsSurface(deps, "myplugin", warn);
  });

  describe("list", () => {
    it("returns each open channel's view, built without freshness", async () => {
      const channels = await surface.list();

      expect(channels).toEqual([CODE_VIEW, BARE_VIEW]);
      expect(deps.codeChannelView).toHaveBeenCalledWith(ENTRY, "running", undefined);
      expect(deps.codeChannelView).toHaveBeenCalledWith(BARE_ENTRY, "idle", undefined);
      expect(deps.workerState).toHaveBeenCalledWith(ENTRY);
      expect(deps.readEntryFreshness).not.toHaveBeenCalled();
    });

    it("builds each view with its freshness when asked", async () => {
      const channels = await surface.list({ freshness: true });

      expect(channels).toEqual([CODE_VIEW, BARE_VIEW]);
      expect(deps.readEntryFreshness).toHaveBeenCalledWith(ENTRY, CONFIG, deps.readBranchFreshness);
      expect(deps.readEntryFreshness).toHaveBeenCalledWith(
        BARE_ENTRY,
        CONFIG,
        deps.readBranchFreshness,
      );
      expect(deps.codeChannelView).toHaveBeenCalledWith(ENTRY, "running", FRESHNESS);
      expect(deps.codeChannelView).toHaveBeenCalledWith(BARE_ENTRY, "idle", FRESHNESS);
    });

    it("gives an unknown freshness only to the channel whose read rejects", async () => {
      deps.readEntryFreshness.mockImplementation(async (entry) => {
        if (entry.channelId === "C_CODE") throw new Error("boom");
        return FRESHNESS;
      });

      const channels = await surface.list({ freshness: true });

      expect(channels).toEqual([CODE_VIEW, BARE_VIEW]);
      expect(deps.codeChannelView).toHaveBeenCalledWith(ENTRY, "running", "unknown");
      expect(deps.codeChannelView).toHaveBeenCalledWith(BARE_ENTRY, "idle", FRESHNESS);
    });
  });

  describe("while code channels are disabled", () => {
    beforeEach(() => {
      deps.enabled.mockReturnValue(false);
      deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
    });

    it("lists nothing", async () => {
      expect(await surface.list()).toEqual([]);
      expect(deps.listOpenCodeChannels).not.toHaveBeenCalled();
    });

    it("gets nothing", async () => {
      expect(await surface.get("C_CODE")).toBeNull();
    });

    it("grants no access", async () => {
      expect(await surface.access("U_DEV", "C_CODE")).toBe("none");
      expect(deps.resolveCodeChannelAccess).not.toHaveBeenCalled();
    });

    it("stores and reads no plugin data", async () => {
      const data = surface.data(dataSchema);

      expect(await data.merge("C_CODE", { note: "x" })).toBe(false);
      expect(deps.mergeCodeChannelPluginData).not.toHaveBeenCalled();
      expect(await data.get("C_CODE")).toBeNull();
    });
  });

  describe("get", () => {
    it("returns the open channel's view, built without freshness", async () => {
      deps.findCodeChannelByChannel.mockResolvedValue(BARE_ENTRY);

      expect(await surface.get("C_BARE")).toBe(BARE_VIEW);
      expect(deps.findCodeChannelByChannel).toHaveBeenCalledWith("C_BARE");
      expect(deps.codeChannelView).toHaveBeenCalledWith(BARE_ENTRY, "idle");
    });

    it("returns null for an archived channel", async () => {
      deps.findCodeChannelByChannel.mockResolvedValue(ARCHIVED_ENTRY);

      expect(await surface.get("C_ARCHIVED")).toBeNull();
    });

    it("returns null for an unknown channel", async () => {
      expect(await surface.get("C_NOPE")).toBeNull();
    });
  });

  describe("access", () => {
    it.each(["dev", "helper", "none"] as const)(
      "returns %s as resolved for the user's role",
      async (access) => {
        deps.findCodeChannelByChannel.mockResolvedValue(ENTRY);
        deps.getRole.mockResolvedValue("member");
        deps.resolveCodeChannelAccess.mockResolvedValue(access);

        expect(await surface.access("U_USER", "C_CODE")).toBe(access);
        expect(deps.getRole).toHaveBeenCalledWith("U_USER");
        expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
          { userId: "U_USER", role: "member" },
          ENTRY,
        );
      },
    );

    it("returns none for an archived channel without resolving", async () => {
      deps.findCodeChannelByChannel.mockResolvedValue(ARCHIVED_ENTRY);

      expect(await surface.access("U_USER", "C_ARCHIVED")).toBe("none");
      expect(deps.resolveCodeChannelAccess).not.toHaveBeenCalled();
    });

    it("returns none for an unknown channel without resolving", async () => {
      expect(await surface.access("U_USER", "C_NOPE")).toBe("none");
      expect(deps.resolveCodeChannelAccess).not.toHaveBeenCalled();
    });
  });

  describe("data", () => {
    it("reads the plugin's own slice through its schema", async () => {
      deps.findCodeChannelByChannel.mockResolvedValue({
        ...ENTRY,
        pluginData: { myplugin: { note: "hello" }, other: { note: "theirs" } },
      });

      expect(await surface.data(dataSchema).get("C_CODE")).toEqual({ note: "hello" });
    });

    it("does not see another plugin's slice", async () => {
      deps.findCodeChannelByChannel.mockResolvedValue({
        ...ENTRY,
        pluginData: { other: { note: "theirs" } },
      });

      expect(await surface.data(dataSchema).get("C_CODE")).toBeNull();
    });

    it("returns null and warns when the slice fails the schema", async () => {
      deps.findCodeChannelByChannel.mockResolvedValue({
        ...ENTRY,
        pluginData: { myplugin: { note: 42 } },
      });

      expect(await surface.data(dataSchema).get("C_CODE")).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        "[plugin:myplugin] codeChannels.data for C_CODE failed schema; ignoring",
      );
    });

    it.each([true, false])("merges into the plugin's slice and returns %s", async (stored) => {
      deps.mergeCodeChannelPluginData.mockResolvedValue(stored);

      expect(await surface.data(dataSchema).merge("C_CODE", { note: "x" })).toBe(stored);
      expect(deps.mergeCodeChannelPluginData).toHaveBeenCalledWith("C_CODE", "myplugin", {
        note: "x",
      });
    });
  });
});

describe("defaultCodeChannelsSurfaceDeps.workerState", () => {
  afterEach(() => {
    setCodeChannelPorts(undefined);
  });

  it("is idle when no code-channel ports are set", () => {
    setCodeChannelPorts(undefined);

    expect(defaultCodeChannelsSurfaceDeps.workerState(ENTRY)).toBe("idle");
  });
});
