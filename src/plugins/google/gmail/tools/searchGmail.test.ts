import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as GmailApiModule from "../gmailApi.js";
import type * as GmailQueryModule from "../gmailQuery.js";
import { CONTENT_GUIDANCE, UNTRUSTED_CONTENT } from "../emailView.js";
import type { GmailMessage } from "../gmailSchema.js";
import { createSearchGmailTool } from "./searchGmail.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  listLabels: vi.fn<typeof GmailApiModule.listLabels>(),
  listMessages: vi.fn<typeof GmailApiModule.listMessages>(),
  getMessageMetadata: vi.fn<typeof GmailApiModule.getMessageMetadata>(),
  buildGmailSearch: vi.fn<typeof GmailQueryModule.buildGmailSearch>(),
  resolveLabel: vi.fn<typeof GmailQueryModule.resolveLabel>(),
}));

vi.mock("../gmailApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof GmailApiModule>()),
  listLabels: mocks.listLabels,
  listMessages: mocks.listMessages,
  getMessageMetadata: mocks.getMessageMetadata,
}));

vi.mock("../gmailQuery.js", async (importOriginal) => ({
  ...(await importOriginal<typeof GmailQueryModule>()),
  buildGmailSearch: mocks.buildGmailSearch,
  resolveLabel: mocks.resolveLabel,
}));

const CTX = { sentinel: "turn-context" };

type Tool = ReturnType<typeof createSearchGmailTool>;
type Args = Parameters<Tool["handler"]>[0];

function args(overrides: Partial<Args> = {}): Args {
  return {
    query: undefined,
    from: undefined,
    to: undefined,
    subject: undefined,
    after: undefined,
    before: undefined,
    label: undefined,
    unread: undefined,
    hasAttachment: undefined,
    inInbox: undefined,
    includeSpamTrash: undefined,
    limit: undefined,
    ...overrides,
  };
}

const LABELS = [
  { id: "INBOX", name: "INBOX", type: "system" },
  { id: "UNREAD", name: "UNREAD", type: "system" },
  { id: "Label_1", name: "Receipts", type: "user" },
];

function message(id: string, subject: string): GmailMessage {
  return {
    id,
    threadId: `t-${id}`,
    labelIds: ["INBOX", "UNREAD", "Label_1"],
    snippet: `snippet ${id}`,
    payload: { headers: [{ name: "Subject", value: subject }] },
  };
}

describe("search_gmail", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: Tool;
  let params: URLSearchParams;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: createFakeConnections() };
    tool = createSearchGmailTool(sdk);
    params = new URLSearchParams({ q: "invoice", maxResults: "10" });
    mocks.buildGmailSearch.mockReturnValue({ ok: true, value: params });
    mocks.listLabels.mockResolvedValue({ ok: true, value: LABELS });
    mocks.resolveLabel.mockReturnValue({ ok: true, value: "Label_1" });
    mocks.listMessages.mockResolvedValue({
      ok: true,
      value: { messages: [{ id: "m1", threadId: "t-m1" }] },
    });
    mocks.getMessageMetadata.mockImplementation(async (_sdk, _ctx, id) => ({
      ok: true,
      value: message(id, `Subject ${id}`),
    }));
  });

  it("carries the content guidance in its description", () => {
    expect(tool.description).toContain(CONTENT_GUIDANCE);
  });

  it("returns the builder's error without calling Gmail", async () => {
    mocks.buildGmailSearch.mockReturnValue({ ok: false, error: "Invalid after: bad" });

    const result = await tool.handler(args({ after: "nope" }), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "Invalid after: bad" });
    expect(mocks.listLabels).not.toHaveBeenCalled();
    expect(mocks.listMessages).not.toHaveBeenCalled();
    expect(mocks.getMessageMetadata).not.toHaveBeenCalled();
  });

  it("builds the search without the label and lists messages with its params", async () => {
    const input = args({ query: "invoice", limit: 5 });

    await tool.handler(input, CTX);

    const { label: _label, ...search } = input;
    expect(mocks.buildGmailSearch).toHaveBeenCalledWith(search);
    expect(mocks.buildGmailSearch.mock.calls[0]?.[0]).not.toHaveProperty("label");
    expect(mocks.resolveLabel).not.toHaveBeenCalled();
    expect(mocks.listMessages).toHaveBeenCalledWith(sdk, CTX, params);
    expect(mocks.listMessages.mock.calls[0]?.[2]).toBe(params);
    expect(params.getAll("labelIds")).toEqual([]);
  });

  it("appends the resolved label id to the params", async () => {
    await tool.handler(args({ label: "receipts" }), CTX);

    expect(mocks.resolveLabel).toHaveBeenCalledWith("receipts", LABELS);
    expect(mocks.listMessages.mock.calls[0]?.[2]).toBe(params);
    expect(params.getAll("labelIds")).toEqual(["Label_1"]);
  });

  it("returns the labels error when a label is given and labels can't be listed", async () => {
    mocks.listLabels.mockResolvedValue({ ok: false, error: "labels down" });

    const result = await tool.handler(args({ label: "receipts" }), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "labels down" });
    expect(mocks.listMessages).not.toHaveBeenCalled();
  });

  it("returns the resolver's error for an unknown label", async () => {
    mocks.resolveLabel.mockReturnValue({ ok: false, error: 'No label "nope".' });

    const result = await tool.handler(args({ label: "nope" }), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: 'No label "nope".' });
    expect(mocks.listMessages).not.toHaveBeenCalled();
  });

  it("searches with raw label ids when labels can't be listed and no label is given", async () => {
    mocks.listLabels.mockResolvedValue({ ok: false, error: "labels down" });

    const result = await tool.handler(args(), CTX);

    expect(mocks.listMessages).toHaveBeenCalledWith(sdk, CTX, params);
    expect(parseToolResult(result)).toEqual({
      untrustedContent: UNTRUSTED_CONTENT,
      messages: [
        {
          id: "m1",
          threadId: "t-m1",
          subject: "Subject m1",
          snippet: "snippet m1",
          labels: ["INBOX", "UNREAD", "Label_1"],
          unread: true,
        },
      ],
      notes: ["Label names were unavailable; labels are shown by id."],
    });
  });

  it("lists messages without waiting for the labels when no label is given", async () => {
    let resolveLabels: (
      value: Awaited<ReturnType<typeof GmailApiModule.listLabels>>,
    ) => void = () => {};
    mocks.listLabels.mockReturnValue(
      new Promise((resolve) => {
        resolveLabels = resolve;
      }),
    );

    const pending = tool.handler(args(), CTX);
    expect(mocks.listMessages).toHaveBeenCalledWith(sdk, CTX, params);
    resolveLabels({ ok: true, value: LABELS });
    const result = await pending;

    expect(parseToolResult(result)).toMatchObject({
      messages: [{ id: "m1", labels: ["INBOX", "UNREAD", "Receipts"] }],
    });
  });

  it("maps hits with label names and no notes key when there are none", async () => {
    mocks.listMessages.mockResolvedValue({
      ok: true,
      value: { messages: [{ id: "m1" }, { id: "m2" }] },
    });

    const result = await tool.handler(args(), CTX);

    expect(mocks.getMessageMetadata).toHaveBeenCalledWith(sdk, CTX, "m1");
    expect(mocks.getMessageMetadata).toHaveBeenCalledWith(sdk, CTX, "m2");
    const parsed = parseToolResult(result);
    expect(parsed).toEqual({
      untrustedContent: UNTRUSTED_CONTENT,
      messages: [
        {
          id: "m1",
          threadId: "t-m1",
          subject: "Subject m1",
          snippet: "snippet m1",
          labels: ["INBOX", "UNREAD", "Receipts"],
          unread: true,
        },
        {
          id: "m2",
          threadId: "t-m2",
          subject: "Subject m2",
          snippet: "snippet m2",
          labels: ["INBOX", "UNREAD", "Receipts"],
          unread: true,
        },
      ],
    });
    expect(parsed).not.toHaveProperty("notes");
  });

  it("notes a failed metadata fetch and returns the other hits", async () => {
    mocks.listMessages.mockResolvedValue({
      ok: true,
      value: { messages: [{ id: "m1" }, { id: "m2" }] },
    });
    mocks.getMessageMetadata.mockImplementation(async (_sdk, _ctx, id) =>
      id === "m1" ? { ok: false, error: "gone" } : { ok: true, value: message(id, "Kept") },
    );

    const result = await tool.handler(args(), CTX);

    expect(parseToolResult(result)).toEqual({
      untrustedContent: UNTRUSTED_CONTENT,
      messages: [
        {
          id: "m2",
          threadId: "t-m2",
          subject: "Kept",
          snippet: "snippet m2",
          labels: ["INBOX", "UNREAD", "Receipts"],
          unread: true,
        },
      ],
      notes: ["Could not read message m1: gone"],
    });
  });

  it("notes when nothing matched", async () => {
    mocks.listMessages.mockResolvedValue({ ok: true, value: {} });

    const result = await tool.handler(args(), CTX);

    expect(mocks.getMessageMetadata).not.toHaveBeenCalled();
    expect(parseToolResult(result)).toEqual({
      untrustedContent: UNTRUSTED_CONTENT,
      messages: [],
      notes: ["Nothing matched this search."],
    });
  });

  it("notes when more messages match", async () => {
    mocks.listMessages.mockResolvedValue({
      ok: true,
      value: { messages: [{ id: "m1" }], nextPageToken: "next" },
    });

    const result = await tool.handler(args(), CTX);

    expect(parseToolResult(result)).toMatchObject({
      notes: ["More messages match this search; narrow it to see others."],
    });
  });

  it("returns the list error", async () => {
    mocks.listMessages.mockResolvedValue({ ok: false, error: "boom" });

    const result = await tool.handler(args(), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "boom" });
    expect(mocks.getMessageMetadata).not.toHaveBeenCalled();
  });
});
