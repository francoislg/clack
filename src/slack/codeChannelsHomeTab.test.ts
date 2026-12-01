import { describe, it, expect, vi, beforeEach } from "vitest";
import type { KnownBlock } from "@slack/types";
import type { Config } from "../config.js";
import type { CodeChannelEntry } from "../codeChannels/registry.js";
import { t } from "../i18n/t.js";
import { stub } from "../testStubs.js";
import { buildOpenCodeChannelsSection } from "./codeChannelsHomeTab.js";

function entry(overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
  return {
    repo: "my-repo",
    branch: "feat/thing",
    channelId: "C001",
    frontSessionId: "s1",
    kickoffTs: "1.1",
    createdAt: "2026-11-01T10:00:00.000Z",
    isPrivate: false,
    ...overrides,
  };
}

function sectionText(blocks: KnownBlock[]): string {
  const section = blocks[1];
  if (section?.type !== "section" || !section.text) throw new Error("expected a section block");
  return section.text.text;
}

let listOpenCodeChannels: ReturnType<typeof vi.fn<() => Promise<CodeChannelEntry[]>>>;
let getConfig: ReturnType<typeof vi.fn<() => Config>>;

function enabledConfig(enabled: boolean): Config {
  return stub<Config>({ codeChannels: { enabled } });
}

beforeEach(() => {
  listOpenCodeChannels = vi.fn<() => Promise<CodeChannelEntry[]>>();
  getConfig = vi.fn<() => Config>(() => enabledConfig(true));
});

describe("buildOpenCodeChannelsSection", () => {
  it("returns nothing when code channels are disabled", async () => {
    getConfig.mockReturnValue(enabledConfig(false));
    listOpenCodeChannels.mockResolvedValue([entry()]);

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
    expect(listOpenCodeChannels).not.toHaveBeenCalled();
  });

  it("returns nothing when getConfig throws", async () => {
    getConfig.mockImplementation(() => {
      throw new Error("not loaded");
    });

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
  });

  it("returns nothing when the open channels cannot be listed", async () => {
    listOpenCodeChannels.mockRejectedValue(new Error("disk gone"));

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
  });

  it("returns nothing when no channel is open", async () => {
    listOpenCodeChannels.mockResolvedValue([]);

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
    expect(listOpenCodeChannels).toHaveBeenCalledOnce();
  });

  it("lists public channels newest first, with a PR link when set", async () => {
    listOpenCodeChannels.mockResolvedValue([
      entry({ channelId: "C_OLD", branch: "old", createdAt: "2026-11-01T10:00:00.000Z" }),
      entry({
        channelId: "C_NEW",
        branch: "new",
        createdAt: "2026-11-02T10:00:00.000Z",
        prUrl: "https://github.com/o/r/pull/7",
      }),
    ]);

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks[0]).toEqual({ type: "divider" });
    expect(sectionText(blocks)).toBe(
      [
        `*${t("homeTab.code_channels_header")}*`,
        `<#C_NEW> · my-repo · \`new\` · <https://github.com/o/r/pull/7|${t("homeTab.code_channels_pr")}>`,
        "<#C_OLD> · my-repo · `old`",
      ].join("\n"),
    );
  });

  it("hides another user's private channel", async () => {
    listOpenCodeChannels.mockResolvedValue([
      entry({ channelId: "C_PRIV", isPrivate: true, requesterId: "U_OTHER" }),
    ]);

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
  });

  it("hides a channel with no recorded privacy from every viewer", async () => {
    listOpenCodeChannels.mockResolvedValue([entry({ isPrivate: undefined })]);

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
  });

  it("shows an admin a private channel a plugin opened", async () => {
    listOpenCodeChannels.mockResolvedValue([
      entry({ channelId: "C_IDLER", isPrivate: true, requesterId: "plugin:idler" }),
    ]);

    const blocks = await buildOpenCodeChannelsSection("U1", true, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(sectionText(blocks)).toContain("<#C_IDLER>");
  });

  it("shows an admin a private channel with no recorded requester", async () => {
    listOpenCodeChannels.mockResolvedValue([entry({ channelId: "C_OLD", isPrivate: true })]);

    const blocks = await buildOpenCodeChannelsSection("U1", true, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(sectionText(blocks)).toContain("<#C_OLD>");
  });

  it("hides from an admin a private channel another person opened", async () => {
    listOpenCodeChannels.mockResolvedValue([
      entry({ channelId: "C_PRIV", isPrivate: true, requesterId: "U_OTHER" }),
    ]);

    const blocks = await buildOpenCodeChannelsSection("U1", true, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
  });

  it("hides a plugin's private channel from a non-admin", async () => {
    listOpenCodeChannels.mockResolvedValue([
      entry({ isPrivate: true, requesterId: "plugin:idler" }),
    ]);

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(blocks).toEqual([]);
  });

  it("shows the viewer's own private channel", async () => {
    listOpenCodeChannels.mockResolvedValue([
      entry({ channelId: "C_MINE", isPrivate: true, requesterId: "U1" }),
    ]);

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    expect(sectionText(blocks)).toContain("<#C_MINE>");
  });

  it("caps the list at 15 and ends with a more line", async () => {
    listOpenCodeChannels.mockResolvedValue(
      Array.from({ length: 18 }, (_, i) =>
        entry({
          channelId: `C${String(i).padStart(2, "0")}`,
          createdAt: `2026-11-${String(i + 1).padStart(2, "0")}T10:00:00.000Z`,
        }),
      ),
    );

    const blocks = await buildOpenCodeChannelsSection("U1", false, {
      listOpenCodeChannels,
      getConfig,
    });

    const lines = sectionText(blocks).split("\n");
    expect(lines).toHaveLength(17);
    expect(lines[1]).toContain("<#C17>");
    expect(lines.at(-1)).toBe(t("homeTab.code_channels_more", { count: 3 }));
  });
});
