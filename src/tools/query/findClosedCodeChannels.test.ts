import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  createFindClosedCodeChannelsTool,
  resolveDayRange,
  type FindClosedCodeChannelsDeps,
} from "./findClosedCodeChannels.js";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import type { CodeChannelEntry } from "../../codeChannels/registry.js";
import type { ClosedChannelPr } from "../../codeChannels/closedPr.js";
import { DEFAULT_BACKUP_TIMEZONE, type RepositoryConfig } from "../../config.js";

const REPO: RepositoryConfig = {
  name: "my-repo",
  url: "https://github.com/acme/my-repo",
  description: "A repo",
  branch: "main",
};

const CLOSED: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-12-01T12:00:00.000Z",
  requesterId: "U_OWNER",
  archivedAt: "2026-12-03T15:00:00.000Z",
  archivedOutcome: "merged",
};

const PR: ClosedChannelPr = {
  url: "https://github.com/acme/my-repo/pull/7",
  number: 7,
  title: "Fix x",
  state: "merged",
  mergedAt: "2026-12-03T14:59:00Z",
  closedAt: "2026-12-03T14:59:00Z",
};

function entry(overrides: Partial<CodeChannelEntry>): CodeChannelEntry {
  return { ...CLOSED, ...overrides };
}

function makeCtx(overrides?: Partial<QueryToolContext>): QueryToolContext {
  return {
    mode: "query",
    userId: "U_DEV",
    role: "dev",
    session: {
      sessionId: "sess-1",
      channelId: "C_DM",
      messageTs: "100.0",
      threadTs: "100.0",
      userId: "U_DEV",
      trigger: { type: "mentions", userId: "U_DEV", messageTs: "100.0", messageText: "hi" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: 0,
      createdAt: 0,
    },
    config: stub<QueryToolContext["config"]>({
      repositories: [REPO],
      backup: { enabled: true, folders: ["state"], timezone: "America/Montreal" },
    }),
    changesWorkflowEnabled: true,
    cronUserSchedules: false,
    ...overrides,
  };
}

const extra = { sessionId: "sess-1" };

type Args = { on?: string; from?: string; to?: string; repo?: string; branch?: string };
type HandlerArgs = {
  on: string | undefined;
  from: string | undefined;
  to: string | undefined;
  repo: string | undefined;
  branch: string | undefined;
};

function args(overrides: Args): HandlerArgs {
  return {
    on: undefined,
    from: undefined,
    to: undefined,
    repo: undefined,
    branch: undefined,
    ...overrides,
  };
}

function errorText(result: { content: Array<{ type: string; text?: string }> }): string {
  const [first] = result.content;
  return first.text ?? "";
}

describe("find_closed_code_channels", () => {
  let client: MockSlackClient;
  let deps: {
    listArchivedCodeChannels: Mock<FindClosedCodeChannelsDeps["listArchivedCodeChannels"]>;
    filterVisibleCodeChannels: Mock<FindClosedCodeChannelsDeps["filterVisibleCodeChannels"]>;
    readClosedChannelPr: Mock<FindClosedCodeChannelsDeps["readClosedChannelPr"]>;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T15:00:00Z"));
    client = createSlackClientMock();
    deps = {
      listArchivedCodeChannels: vi.fn<FindClosedCodeChannelsDeps["listArchivedCodeChannels"]>(),
      filterVisibleCodeChannels: vi.fn<FindClosedCodeChannelsDeps["filterVisibleCodeChannels"]>(),
      readClosedChannelPr: vi.fn<FindClosedCodeChannelsDeps["readClosedChannelPr"]>(),
    };
    deps.listArchivedCodeChannels.mockResolvedValue([]);
    deps.filterVisibleCodeChannels.mockImplementation(async (_c, _cl, entries) => entries);
    deps.readClosedChannelPr.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function run(input: Args, ctx = makeCtx({ slackClient: client })) {
    return createFindClosedCodeChannelsTool(ctx, deps).handler(args(input), extra);
  }

  it.each([
    ["no requester", { noRequester: true }],
    ["a plugin requester", { userId: "plugin:x" }],
  ] as const)("refuses for %s", async (_label, overrides) => {
    const result = await run({ on: "2026-12-03" }, makeCtx({ slackClient: client, ...overrides }));

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain(
      "Closed code channels can only be searched for a Slack user.",
    );
    expect(deps.listArchivedCodeChannels).not.toHaveBeenCalled();
  });

  it("errors without a Slack client", async () => {
    const result = await run({ on: "2026-12-03" }, makeCtx());

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain("No Slack client is available in this context.");
    expect(deps.listArchivedCodeChannels).not.toHaveBeenCalled();
  });

  it.each([
    ["neither on nor from", {}, "Give a day (on) or a range (from, optional to)."],
    [
      "on with from",
      { on: "2026-12-03", from: "2026-12-01" },
      "Give either on, or from (with an optional to), not both.",
    ],
    ["from after to", { from: "2026-12-05", to: "2026-12-01" }, "from must not be after to."],
    ["a 32-day span", { from: "2026-11-01", to: "2026-12-02" }, "A range spans at most 31 days."],
    ["an invalid calendar date", { on: "2026-02-30" }, "2026-02-30 is not a valid date."],
  ] as const)("rejects %s", async (_label, input, message) => {
    const result = await run(input);

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain(message);
    expect(deps.listArchivedCodeChannels).not.toHaveBeenCalled();
  });

  it("accepts a 31-day span", async () => {
    const result = await run({ from: "2026-11-01", to: "2026-12-01" });

    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toMatchObject({ from: "2026-11-01", to: "2026-12-01" });
  });

  it("defaults to to the local today", async () => {
    const result = await run({ from: "2026-12-01" });

    expect(parseToolResult(result)).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-07",
      timezone: "America/Montreal",
    });
  });

  it("uses the default timezone without a backup config", async () => {
    const ctx = makeCtx({
      slackClient: client,
      config: stub<QueryToolContext["config"]>({ repositories: [REPO] }),
    });

    const result = parseToolResult(await run({ on: "2026-12-03" }, ctx));

    expect(result.timezone).toBe(DEFAULT_BACKUP_TIMEZONE);
  });

  it("matches on the local day in the configured timezone", async () => {
    const late = entry({ archivedAt: "2026-12-02T03:30:00Z" });
    deps.listArchivedCodeChannels.mockResolvedValue([late]);

    const onFirst = parseToolResult(await run({ on: "2026-12-01" }));
    const onSecond = parseToolResult(await run({ on: "2026-12-02" }));

    expect(onFirst.channels).toHaveLength(1);
    expect(onSecond.channels).toEqual([]);
  });

  it("never returns open entries", async () => {
    deps.listArchivedCodeChannels.mockResolvedValue([
      entry({ archivedAt: undefined, channelId: "C_OPEN" }),
    ]);

    const result = parseToolResult(await run({ from: "2026-11-10" }));

    expect(result.channels).toEqual([]);
  });

  it("filters by repo and branch", async () => {
    deps.listArchivedCodeChannels.mockResolvedValue([
      entry({ channelId: "C_A" }),
      entry({ channelId: "C_B", repo: "other-repo" }),
      entry({ channelId: "C_C", branch: "clack/feat/y" }),
    ]);

    const byRepo = parseToolResult(await run({ on: "2026-12-03", repo: "other-repo" }));
    const byBranch = parseToolResult(await run({ on: "2026-12-03", branch: "clack/feat/y" }));

    expect(byRepo.channels.map((c: { channelId: string }) => c.channelId)).toEqual(["C_B"]);
    expect(byBranch.channels.map((c: { channelId: string }) => c.channelId)).toEqual(["C_C"]);
  });

  it("lists newest first and passes the ordered matches to the visibility filter", async () => {
    const older = entry({ channelId: "C_OLD", archivedAt: "2026-12-03T12:00:00Z" });
    const newer = entry({ channelId: "C_NEW", archivedAt: "2026-12-04T12:00:00Z" });
    deps.listArchivedCodeChannels.mockResolvedValue([older, newer]);
    const ctx = makeCtx({ slackClient: client });

    const result = parseToolResult(await run({ from: "2026-12-01" }, ctx));

    expect(deps.filterVisibleCodeChannels).toHaveBeenCalledWith(ctx, client, [newer, older]);
    expect(result.channels.map((c: { channelId: string }) => c.channelId)).toEqual([
      "C_NEW",
      "C_OLD",
    ]);
  });

  it("shows only the channels the visibility filter keeps", async () => {
    const shown = entry({ channelId: "C_SHOWN" });
    const hidden = entry({ channelId: "C_HIDDEN" });
    deps.listArchivedCodeChannels.mockResolvedValue([shown, hidden]);
    deps.filterVisibleCodeChannels.mockResolvedValue([shown]);

    const result = parseToolResult(await run({ on: "2026-12-03" }));

    expect(result.channels.map((c: { channelId: string }) => c.channelId)).toEqual(["C_SHOWN"]);
    expect(deps.readClosedChannelPr).toHaveBeenCalledTimes(1);
  });

  function many(count: number): CodeChannelEntry[] {
    return Array.from({ length: count }, (_, i) =>
      entry({
        channelId: `C_${i}`,
        archivedAt: new Date(Date.parse("2026-12-03T12:00:00Z") + i * 60_000).toISOString(),
      }),
    );
  }

  it("returns at most 50 and flags truncation", async () => {
    deps.listArchivedCodeChannels.mockResolvedValue(many(60));

    const result = parseToolResult(await run({ on: "2026-12-03" }));

    expect(result.channels).toHaveLength(50);
    expect(result.channels[0].channelId).toBe("C_59");
    expect(result.truncated).toBe(true);
  });

  it("does not flag truncation at exactly 50", async () => {
    deps.listArchivedCodeChannels.mockResolvedValue(many(50));

    const result = parseToolResult(await run({ on: "2026-12-03" }));

    expect(result.channels).toHaveLength(50);
    expect(result.truncated).toBe(false);
  });

  it.each([
    ["merged", "merged"],
    [undefined, "unknown"],
    ["weird", "unknown"],
  ] as const)("maps outcome %s to %s", async (archivedOutcome, expected) => {
    deps.listArchivedCodeChannels.mockResolvedValue([entry({ archivedOutcome })]);

    const result = parseToolResult(await run({ on: "2026-12-03" }));

    expect(result.channels[0].outcome).toBe(expected);
  });

  it.each([
    ["null", null],
    ["unknown", "unknown"],
    ["a PR", PR],
  ] as const)("carries the PR lookup result (%s)", async (_label, pr) => {
    deps.listArchivedCodeChannels.mockResolvedValue([CLOSED]);
    deps.readClosedChannelPr.mockResolvedValue(pr);
    const ctx = makeCtx({ slackClient: client });

    const result = parseToolResult(await run({ on: "2026-12-03" }, ctx));

    expect(deps.readClosedChannelPr).toHaveBeenCalledWith(CLOSED, ctx.config);
    expect(result.channels[0].pr).toEqual(pr);
  });

  it("maps the entry's fields", async () => {
    deps.listArchivedCodeChannels.mockResolvedValue([CLOSED]);

    const result = parseToolResult(await run({ on: "2026-12-03" }));

    expect(result.channels).toEqual([
      {
        repo: "my-repo",
        branch: "clack/fix/x",
        channelId: "C_CODE",
        owner: "U_OWNER",
        sessionId: "sess-front",
        openedAt: "2026-12-01T12:00:00.000Z",
        closedAt: "2026-12-03T15:00:00.000Z",
        outcome: "merged",
        pr: null,
      },
    ]);
  });

  it("reports an unknown owner without a requesterId", async () => {
    deps.listArchivedCodeChannels.mockResolvedValue([entry({ requesterId: undefined })]);

    const result = parseToolResult(await run({ on: "2026-12-03" }));

    expect(result.channels[0].owner).toBe("unknown");
  });

  it("returns an empty list when nothing matches", async () => {
    const result = await run({ on: "2026-12-03" });

    expect(result.isError).toBeUndefined();
    expect(parseToolResult(result)).toEqual({
      from: "2026-12-03",
      to: "2026-12-03",
      timezone: "America/Montreal",
      channels: [],
      truncated: false,
    });
  });
});

describe("resolveDayRange", () => {
  it("defaults to to the given today", () => {
    expect(resolveDayRange({ from: "2026-12-01" }, "2026-12-07")).toEqual({
      from: "2026-12-01",
      to: "2026-12-07",
    });
  });
});
