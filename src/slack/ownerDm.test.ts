import { describe, it, expect, vi, beforeEach } from "vitest";
import { WebClient } from "@slack/web-api";

vi.mock("../roles.js", () => ({ loadRoles: vi.fn() }));
vi.mock("./slackClient.js", () => ({ getSlackClient: vi.fn() }));
vi.mock("./channelResolver.js", () => ({ openDmChannel: vi.fn() }));
vi.mock("../secretRedaction.js", () => ({ scrub: vi.fn() }));

import {
  flushOwnerNotices,
  getOwnerUserId,
  notifyOwnerBatch,
  notifyOwnerBestEffort,
  queueOwnerNotice,
  resetOwnerNoticesForTesting,
  sendOwnerDm,
  type OwnerNoticeQueueDeps,
} from "./ownerDm.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { loadRoles } from "../roles.js";
import { getSlackClient } from "./slackClient.js";
import { openDmChannel } from "./channelResolver.js";
import { scrub } from "../secretRedaction.js";

const loadRolesMock = vi.mocked(loadRoles);
const getSlackClientMock = vi.mocked(getSlackClient);
const openDmChannelMock = vi.mocked(openDmChannel);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(scrub).mockImplementation((text) => text);
});

describe("getOwnerUserId", () => {
  it("returns the configured owner", async () => {
    loadRolesMock.mockResolvedValue({ owner: "U_OWNER", admins: [], devs: [] });
    expect(await getOwnerUserId()).toBe("U_OWNER");
  });

  it("returns null when no owner is configured", async () => {
    loadRolesMock.mockResolvedValue({ owner: null, admins: [], devs: [] });
    expect(await getOwnerUserId()).toBeNull();
  });

  it("returns null (never throws) when roles fail to load", async () => {
    loadRolesMock.mockRejectedValue(new Error("disk gone"));
    expect(await getOwnerUserId()).toBeNull();
  });
});

describe("sendOwnerDm", () => {
  it("returns false when no Slack client is available", async () => {
    getSlackClientMock.mockReturnValue(null);
    expect(await sendOwnerDm("U_OWNER", "hi")).toBe(false);
    expect(openDmChannelMock).not.toHaveBeenCalled();
  });

  it("returns false when the DM channel can't be opened", async () => {
    getSlackClientMock.mockReturnValue(new WebClient());
    openDmChannelMock.mockResolvedValue(null);
    expect(await sendOwnerDm("U_OWNER", "hi")).toBe(false);
  });

  it("returns false (never throws) when postMessage fails", async () => {
    const client = new WebClient();
    vi.spyOn(client.chat, "postMessage").mockRejectedValue(new Error("rate limited"));
    getSlackClientMock.mockReturnValue(client);
    openDmChannelMock.mockResolvedValue("D_OWNER");
    expect(await sendOwnerDm("U_OWNER", "hi")).toBe(false);
  });

  it("posts to the opened DM channel and returns true on success", async () => {
    const client = new WebClient();
    const postSpy = vi.spyOn(client.chat, "postMessage").mockResolvedValue({ ok: true });
    getSlackClientMock.mockReturnValue(client);
    openDmChannelMock.mockResolvedValue("D_OWNER");
    expect(await sendOwnerDm("U_OWNER", "diagnostic", { suppressUnfurls: true })).toBe(true);
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "D_OWNER", text: "diagnostic" }),
    );
  });

  it("posts the scrubbed text", async () => {
    const client = new WebClient();
    const postSpy = vi.spyOn(client.chat, "postMessage").mockResolvedValue({ ok: true });
    getSlackClientMock.mockReturnValue(client);
    openDmChannelMock.mockResolvedValue("D_OWNER");
    vi.mocked(scrub).mockReturnValue("failed with [redacted]");

    await sendOwnerDm("U_OWNER", "failed with tok_secret");

    expect(scrub).toHaveBeenCalledWith("failed with tok_secret");
    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({ text: "failed with [redacted]" }),
    );
  });
});

const SCOPE_KEYS = {
  titleKey: "scopes.missing.dm_title",
  entryKey: "scopes.missing.dm_entry",
  footerKey: "scopes.missing.dm_footer",
} as const;

const TOOL_KEYS = {
  titleKey: "tools.unlistable.dm_title",
  entryKey: "tools.unlistable.dm_entry",
  footerKey: "tools.unlistable.dm_footer",
} as const;

function scopeNotice(scopes: string[]): string {
  return [
    t("scopes.missing.dm_title", { count: scopes.length }),
    ...scopes.map((scope) => t("scopes.missing.dm_entry", { scope })),
    "",
    t("scopes.missing.dm_footer"),
  ].join("\n");
}

interface NoticeFixture {
  getOwnerUserId: ReturnType<typeof vi.fn<OwnerNoticeQueueDeps["getOwnerUserId"]>>;
  sendOwnerDm: ReturnType<typeof vi.fn<OwnerNoticeQueueDeps["sendOwnerDm"]>>;
  isSlackReady: ReturnType<typeof vi.fn<OwnerNoticeQueueDeps["isSlackReady"]>>;
}

function makeNoticeDeps(): NoticeFixture {
  return {
    getOwnerUserId: vi.fn<OwnerNoticeQueueDeps["getOwnerUserId"]>(async () => "U_OWNER"),
    sendOwnerDm: vi.fn<OwnerNoticeQueueDeps["sendOwnerDm"]>(async () => true),
    isSlackReady: vi.fn<OwnerNoticeQueueDeps["isSlackReady"]>(() => true),
  };
}

describe("notifyOwnerBatch", () => {
  let deps: NoticeFixture;
  beforeEach(() => {
    deps = makeNoticeDeps();
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  });

  it("DMs the owner the title, one line per item and the footer, without unfurls", async () => {
    expect(
      await notifyOwnerBatch([{ scope: "a:read" }, { scope: "b:write" }], SCOPE_KEYS, deps),
    ).toBe(true);

    expect(deps.sendOwnerDm).toHaveBeenCalledWith("U_OWNER", scopeNotice(["a:read", "b:write"]), {
      suppressUnfurls: true,
    });
  });

  it("sends nothing for no items", async () => {
    expect(await notifyOwnerBatch([], SCOPE_KEYS, deps)).toBe(true);
    expect(deps.getOwnerUserId).not.toHaveBeenCalled();
  });

  it("sends nothing when no owner is configured", async () => {
    deps.getOwnerUserId.mockResolvedValue(null);
    expect(await notifyOwnerBatch([{ scope: "a:read" }], SCOPE_KEYS, deps)).toBe(true);
    expect(deps.sendOwnerDm).not.toHaveBeenCalled();
  });

  it("resolves false and warns when the DM is not delivered", async () => {
    deps.sendOwnerDm.mockResolvedValue(false);
    expect(await notifyOwnerBatch([{ scope: "a:read" }], SCOPE_KEYS, deps)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("not delivered"));
  });

  it("resolves false and warns, never throwing, when the send throws", async () => {
    deps.sendOwnerDm.mockRejectedValue(new Error("channel_not_found"));
    expect(await notifyOwnerBatch([{ scope: "a:read" }], SCOPE_KEYS, deps)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("channel_not_found"));
  });
});

describe("notifyOwnerBestEffort", () => {
  let deps: NoticeFixture;
  beforeEach(() => {
    deps = makeNoticeDeps();
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  });

  it("DMs the owner the text without unfurls", async () => {
    await notifyOwnerBestEffort("broke", deps);
    expect(deps.sendOwnerDm).toHaveBeenCalledWith("U_OWNER", "broke", { suppressUnfurls: true });
  });

  it("sends nothing when no owner is configured", async () => {
    deps.getOwnerUserId.mockResolvedValue(null);
    await notifyOwnerBestEffort("broke", deps);
    expect(deps.sendOwnerDm).not.toHaveBeenCalled();
  });

  it("sends nothing when the owner is the excepted user", async () => {
    await notifyOwnerBestEffort("broke", deps, { exceptUserId: "U_OWNER" });
    expect(deps.sendOwnerDm).not.toHaveBeenCalled();
  });

  it("warns, never throwing, when the send throws", async () => {
    deps.sendOwnerDm.mockRejectedValue(new Error("channel_not_found"));
    await expect(notifyOwnerBestEffort("broke", deps)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("channel_not_found"));
  });
});

describe("queueOwnerNotice / flushOwnerNotices", () => {
  let deps: NoticeFixture;
  beforeEach(() => {
    resetOwnerNoticesForTesting();
    deps = makeNoticeDeps();
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  });

  it("sends each notice kind as one DM and empties the queue", async () => {
    queueOwnerNotice(SCOPE_KEYS, { scope: "a:read" });
    queueOwnerNotice(SCOPE_KEYS, { scope: "b:write" });
    queueOwnerNotice(TOOL_KEYS, { server: "idler", error: "boom" });

    await flushOwnerNotices(deps);
    await flushOwnerNotices(deps);

    expect(deps.sendOwnerDm).toHaveBeenCalledTimes(2);
    expect(deps.sendOwnerDm).toHaveBeenCalledWith("U_OWNER", scopeNotice(["a:read", "b:write"]), {
      suppressUnfurls: true,
    });
  });

  it("replaces a queued item that has the same id", async () => {
    queueOwnerNotice(SCOPE_KEYS, { scope: "old" }, "one");
    queueOwnerNotice(SCOPE_KEYS, { scope: "new" }, "one");

    await flushOwnerNotices(deps);

    expect(deps.sendOwnerDm).toHaveBeenCalledWith("U_OWNER", scopeNotice(["new"]), {
      suppressUnfurls: true,
    });
  });

  it("holds notices until Slack is ready", async () => {
    deps.isSlackReady.mockReturnValue(false);
    queueOwnerNotice(SCOPE_KEYS, { scope: "a:read" });

    await flushOwnerNotices(deps);
    expect(deps.sendOwnerDm).not.toHaveBeenCalled();

    deps.isSlackReady.mockReturnValue(true);
    await flushOwnerNotices(deps);
    expect(deps.sendOwnerDm).toHaveBeenCalledOnce();
  });

  it("re-queues a notice whose send fails and delivers it on the next flush", async () => {
    deps.sendOwnerDm.mockResolvedValueOnce(false);
    queueOwnerNotice(SCOPE_KEYS, { scope: "a:read" }, "a");

    await flushOwnerNotices(deps);
    queueOwnerNotice(SCOPE_KEYS, { scope: "b:write" }, "b");
    await flushOwnerNotices(deps);

    expect(deps.sendOwnerDm).toHaveBeenCalledTimes(2);
    expect(deps.sendOwnerDm).toHaveBeenLastCalledWith(
      "U_OWNER",
      scopeNotice(["a:read", "b:write"]),
      { suppressUnfurls: true },
    );
  });

  it("re-queues on a thrown send without letting a newer item with the same id be overwritten", async () => {
    deps.sendOwnerDm.mockImplementationOnce(async () => {
      queueOwnerNotice(SCOPE_KEYS, { scope: "newer" }, "a");
      throw new Error("rate limited");
    });
    queueOwnerNotice(SCOPE_KEYS, { scope: "older" }, "a");

    await expect(flushOwnerNotices(deps)).resolves.toBeUndefined();
    await flushOwnerNotices(deps);

    expect(deps.sendOwnerDm).toHaveBeenLastCalledWith("U_OWNER", scopeNotice(["newer"]), {
      suppressUnfurls: true,
    });
  });

  it("drops the queue when no owner is configured", async () => {
    deps.getOwnerUserId.mockResolvedValue(null);
    queueOwnerNotice(SCOPE_KEYS, { scope: "a:read" });

    await flushOwnerNotices(deps);
    deps.getOwnerUserId.mockResolvedValue("U_OWNER");
    await flushOwnerNotices(deps);

    expect(deps.sendOwnerDm).not.toHaveBeenCalled();
  });
});
