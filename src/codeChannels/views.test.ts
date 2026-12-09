import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n/t.js";
import { getGitInstance } from "../repositories.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import { updateCodeChannel, type CodeChannelEntry } from "./registry.js";
import { setAgentResource, setCodeChannelView, setContextBar } from "./slackApi.js";
import {
  archivedContextBar,
  CONTEXT_BAR_ACTION_KEYS,
  idleBar,
  MAX_CONTEXT_BAR_LABEL,
  planView,
  refreshDiffView,
  runningBar,
  setPrStage,
} from "./views.js";

vi.mock("../repositories.js", () => ({ getGitInstance: vi.fn() }));
vi.mock("./slackApi.js", () => ({
  setContextBar: vi.fn(),
  setCodeChannelView: vi.fn(),
  setAgentResource: vi.fn(),
}));
vi.mock("./registry.js", () => ({ updateCodeChannel: vi.fn() }));

type GitInstance = ReturnType<typeof getGitInstance>;

const PR_URL = "https://github.com/org/app/pull/7";

let client: MockSlackClient;
let raw: ReturnType<typeof vi.fn<GitInstance["raw"]>>;
let entry: CodeChannelEntry;

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

beforeEach(() => {
  vi.clearAllMocks();
  client = createSlackClientMock();
  raw = vi.fn<GitInstance["raw"]>();
  vi.mocked(getGitInstance).mockReturnValue(stub<GitInstance>({ raw }));
  vi.mocked(setCodeChannelView).mockResolvedValue({ ok: true });
  vi.mocked(setContextBar).mockResolvedValue({ ok: true });
  vi.mocked(setAgentResource).mockResolvedValue({ ok: true });
  vi.mocked(updateCodeChannel).mockResolvedValue();
  entry = {
    repo: "app",
    branch: "fix-login",
    channelId: "C_CODE",
    frontSessionId: "s1",
    kickoffTs: "1.1",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
});

const changeItem = { key: "change", label: "app · fix-login", icon: "branch" };
const prItem = { key: "pr", label: t("codeChannels.bar_pr"), icon: "link", url: PR_URL };

describe("context bars", () => {
  it("merges the repo and branch into one change item", () => {
    expect(idleBar("app", "fix-login")[0]).toEqual({
      key: "change",
      label: "app · fix-login",
      icon: "branch",
    });
  });

  it("caps the change label at 128 characters ending in an ellipsis", () => {
    const [item] = runningBar("app", "b".repeat(200));
    expect(MAX_CONTEXT_BAR_LABEL).toBe(128);
    expect(item?.label).toHaveLength(128);
    expect(item?.label.endsWith("…")).toBe(true);
    expect(item?.label.startsWith("app · bbb")).toBe(true);
  });

  it("keeps a label of exactly 128 characters whole", () => {
    const branch = "b".repeat(128 - "app · ".length);
    expect(runningBar("app", branch)[0]?.label).toBe(`app · ${branch}`);
  });

  it("idleBar without a PR shows only the change", () => {
    expect(idleBar("app", "fix-login")).toEqual([changeItem]);
  });

  it("idleBar with a PR adds the PR link and the rebase, reviews and record actions", () => {
    const bar = idleBar("app", "fix-login", PR_URL);
    expect(bar.map((item) => item.key)).toEqual(["change", "pr", "rebase", "reviews", "test"]);
    expect(bar).toEqual([
      changeItem,
      prItem,
      {
        key: CONTEXT_BAR_ACTION_KEYS.rebase,
        label: t("codeChannels.bar_rebase"),
        icon: "hierarchy",
        item_type: "action",
      },
      {
        key: CONTEXT_BAR_ACTION_KEYS.reviews,
        label: t("codeChannels.bar_reviews"),
        icon: "search",
        item_type: "action",
      },
      {
        key: CONTEXT_BAR_ACTION_KEYS.test,
        label: t("codeChannels.bar_record"),
        icon: "globe",
        item_type: "action",
      },
    ]);
  });

  it("idleBar with startWork and no PR adds the Start work action", () => {
    expect(idleBar("app", "fix-login", undefined, { startWork: true })).toEqual([
      changeItem,
      {
        key: CONTEXT_BAR_ACTION_KEYS.start,
        label: t("codeChannels.bar_start"),
        icon: "terminal",
        item_type: "action",
      },
    ]);
  });

  it("idleBar with startWork and a PR shows the usual PR bar", () => {
    expect(idleBar("app", "fix-login", PR_URL, { startWork: true })).toEqual(
      idleBar("app", "fix-login", PR_URL),
    );
    expect(
      idleBar("app", "fix-login", PR_URL, { startWork: true }).map((item) => item.key),
    ).toEqual(["change", "pr", "rebase", "reviews", "test"]);
  });

  it("runningBar without a PR shows only the change", () => {
    expect(runningBar("app", "fix-login")).toEqual([changeItem]);
  });

  it("runningBar with a PR shows the change and the PR link, no actions", () => {
    const bar = runningBar("app", "fix-login", PR_URL);
    expect(bar).toEqual([changeItem, prItem]);
    expect(bar.some((item) => item.item_type === "action")).toBe(false);
  });

  it("runningBar without a test toggle has no test action", () => {
    expect(runningBar("app", "fix-login", PR_URL, undefined)).toEqual([changeItem, prItem]);
  });

  it("runningBar with the queue toggle appends the queue-test action", () => {
    expect(runningBar("app", "fix-login", PR_URL, "queue")).toEqual([
      changeItem,
      prItem,
      {
        key: CONTEXT_BAR_ACTION_KEYS.test,
        label: t("codeChannels.bar_queue_test"),
        icon: "globe",
        item_type: "action",
      },
    ]);
  });

  it("runningBar with the unqueue toggle appends the unqueue-test action", () => {
    expect(runningBar("app", "fix-login", undefined, "unqueue")).toEqual([
      changeItem,
      {
        key: CONTEXT_BAR_ACTION_KEYS.untest,
        label: t("codeChannels.bar_unqueue_test"),
        icon: "globe",
        item_type: "action",
      },
    ]);
  });

  it("archivedContextBar keeps the PR link and drops the actions", () => {
    expect(archivedContextBar("app", "fix-login", PR_URL)).toEqual([changeItem, prItem]);
  });

  it("archivedContextBar without a PR shows only the change", () => {
    expect(archivedContextBar("app", "fix-login")).toEqual([changeItem]);
  });
});

describe("planView", () => {
  it("renders a block_kit view with a header and the plan", () => {
    expect(planView("1. Do it")).toEqual({
      type: "block_kit",
      view_key: "plan",
      name: "Plan",
      blocks: [
        { type: "header", text: { type: "plain_text", text: "Plan" } },
        { type: "section", text: { type: "mrkdwn", text: "1. Do it" } },
      ],
    });
  });

  it("cuts the plan to 3000 characters", () => {
    const view = planView("x".repeat(5000));
    expect(view.blocks?.[1]).toEqual({
      type: "section",
      text: { type: "mrkdwn", text: "x".repeat(3000) },
    });
  });
});

describe("refreshDiffView", () => {
  const opts = { worktreePath: "/wt", baseBranch: "main" };
  const diff = "diff --git a/a.ts b/a.ts\n+hello\n";

  it("sets the diff view and saves its hash", async () => {
    raw.mockResolvedValue(diff);

    await refreshDiffView(client, entry, opts);

    expect(getGitInstance).toHaveBeenCalledWith("/wt");
    expect(raw).toHaveBeenCalledWith(["diff", "origin/main...HEAD"]);
    expect(setCodeChannelView).toHaveBeenCalledWith(client, "C_CODE", {
      type: "diff",
      content: diff,
      base_branch: "main",
      head_branch: "fix-login",
    });
    expect(updateCodeChannel).toHaveBeenCalledWith("C_CODE", { diffHash: sha256(diff) });
  });

  it("skips when the hash matches the saved one", async () => {
    raw.mockResolvedValue(diff);

    await refreshDiffView(client, { ...entry, diffHash: sha256(diff) }, opts);

    expect(setCodeChannelView).not.toHaveBeenCalled();
    expect(updateCodeChannel).not.toHaveBeenCalled();
  });

  it("skips an empty diff", async () => {
    raw.mockResolvedValue("");

    await refreshDiffView(client, entry, opts);

    expect(setCodeChannelView).not.toHaveBeenCalled();
    expect(updateCodeChannel).not.toHaveBeenCalled();
  });

  it("does not save the hash when setting the view fails", async () => {
    raw.mockResolvedValue(diff);
    vi.mocked(setCodeChannelView).mockResolvedValue({ ok: false, error: "boom" });

    await refreshDiffView(client, entry, opts);

    expect(updateCodeChannel).not.toHaveBeenCalled();
  });

  it("truncates a large diff at a file boundary and appends the note", async () => {
    const section = (name: string): string =>
      `diff --git a/${name} b/${name}\n+${"y".repeat(400_000)}\n`;
    raw.mockResolvedValue(section("a.ts") + section("b.ts") + section("c.ts"));

    await refreshDiffView(client, entry, opts);

    const expected =
      section("a.ts") + section("b.ts") + `\n${t("codeChannels.diff_truncated", { files: "2" })}\n`;
    expect(Buffer.byteLength(expected, "utf8")).toBeLessThanOrEqual(1_000_000);
    expect(setCodeChannelView).toHaveBeenCalledWith(client, "C_CODE", {
      type: "diff",
      content: expected,
      base_branch: "main",
      head_branch: "fix-login",
    });
    expect(updateCodeChannel).toHaveBeenCalledWith("C_CODE", { diffHash: sha256(expected) });
  });

  it("posts the too-large note when the first file alone exceeds the budget", async () => {
    raw.mockResolvedValue(`diff --git a/big.ts b/big.ts\n+${"y".repeat(1_100_000)}\n`);

    await refreshDiffView(client, entry, opts);

    const expected = `${t("codeChannels.diff_too_large")}\n`;
    expect(setCodeChannelView).toHaveBeenCalledWith(client, "C_CODE", {
      type: "diff",
      content: expected,
      base_branch: "main",
      head_branch: "fix-login",
    });
    expect(updateCodeChannel).toHaveBeenCalledWith("C_CODE", { diffHash: sha256(expected) });
  });

  it("logs a git error without throwing or setting anything", async () => {
    raw.mockRejectedValue(new Error("not a git repository"));

    await expect(refreshDiffView(client, entry, opts)).resolves.toBeUndefined();

    expect(setCodeChannelView).not.toHaveBeenCalled();
    expect(updateCodeChannel).not.toHaveBeenCalled();
  });
});

describe("setPrStage", () => {
  it("sets the agent resource and saves the PR url without touching the bar", async () => {
    await setPrStage(client, entry, PR_URL);

    expect(setContextBar).not.toHaveBeenCalled();
    expect(setCodeChannelView).not.toHaveBeenCalled();
    expect(setAgentResource).toHaveBeenCalledWith(client, "C_CODE", {
      url: PR_URL,
      title: "Pull request",
    });
    expect(updateCodeChannel).toHaveBeenCalledWith("C_CODE", { prUrl: PR_URL });
  });

  it("titles the agent resource with the PR title when given", async () => {
    await setPrStage(client, entry, PR_URL, "Fix login");

    expect(setAgentResource).toHaveBeenCalledWith(client, "C_CODE", {
      url: PR_URL,
      title: "Fix login",
    });
  });

  it("skips when the PR url is unchanged", async () => {
    await setPrStage(client, { ...entry, prUrl: PR_URL }, PR_URL);

    expect(setAgentResource).not.toHaveBeenCalled();
    expect(setContextBar).not.toHaveBeenCalled();
    expect(setCodeChannelView).not.toHaveBeenCalled();
    expect(updateCodeChannel).not.toHaveBeenCalled();
  });
});
