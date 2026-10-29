import { Buffer } from "node:buffer";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../plugins-sdk/testHelpers.js";
import { GMAIL_API_URL } from "../constants.js";
import { GMAIL_API_DISABLED_MESSAGE } from "./gmailApi.js";
import type { GmailMessagePart } from "./gmailSchema.js";
import { createGetEmailTool } from "./tools/getEmail.js";
import { createGetEmailThreadTool } from "./tools/getEmailThread.js";
import { createSearchGmailTool } from "./tools/searchGmail.js";
import { createFakeConnections } from "../testHelpers.connections.js";

const CTX = { sentinel: "turn-context" };
const LABELS_URL = `${GMAIL_API_URL}/labels`;
const MESSAGES_URL = `${GMAIL_API_URL}/messages`;
const THREADS_URL = `${GMAIL_API_URL}/threads`;

const LABELS = [
  { id: "INBOX", name: "INBOX", type: "system" },
  { id: "UNREAD", name: "UNREAD", type: "system" },
  { id: "Label_7", name: "Clients", type: "user" },
];

function response(body: string, status = 200) {
  return { ok: true as const, status, headers: [], body };
}

function json(value: unknown, status = 200) {
  return response(JSON.stringify(value), status);
}

function encode(text: string): string {
  return Buffer.from(text, "utf-8").toString("base64url");
}

function headers(entries: { [name: string]: string }) {
  return Object.entries(entries).map(([name, value]) => ({ name, value }));
}

type Route = (url: string) => ReturnType<typeof response> | undefined;

type SearchArgs = Parameters<ReturnType<typeof createSearchGmailTool>["handler"]>[0];
type GetEmailArgs = Parameters<ReturnType<typeof createGetEmailTool>["handler"]>[0];
type ThreadArgs = Parameters<ReturnType<typeof createGetEmailThreadTool>["handler"]>[0];

function searchArgs(overrides: Partial<SearchArgs>): SearchArgs {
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

function getEmailArgs(overrides: Partial<GetEmailArgs>): GetEmailArgs {
  return { messageId: "msg1", offset: undefined, ...overrides };
}

function threadArgs(overrides: Partial<ThreadArgs>): ThreadArgs {
  return { threadId: "thread1", offset: undefined, ...overrides };
}

describe("google gmail tools (integration)", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: Pick<ClackSdk, "connections">;
  let route: Route;

  beforeEach(() => {
    route = () => undefined;
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>(async (_ctx, _provider, url) => {
      if (url === LABELS_URL) return json({ labels: LABELS });
      return route(url) ?? response(`unexpected URL ${url}`, 500);
    });
    sdk = { connections: createFakeConnections(fetch) };
  });

  const urlsCalled = (): string[] => fetch.mock.calls.map((call) => call[2]);

  it("search_gmail builds the Gmail query, resolves the label and names labels", async () => {
    route = (url) => {
      if (url.startsWith(`${MESSAGES_URL}?`)) {
        return json({
          messages: [
            { id: "m1", threadId: "t1" },
            { id: "m2", threadId: "t2" },
          ],
          nextPageToken: "next",
        });
      }
      for (const id of ["m1", "m2"]) {
        if (url.startsWith(`${MESSAGES_URL}/${id}?`)) {
          return json({
            id,
            threadId: id === "m1" ? "t1" : "t2",
            labelIds: ["INBOX", "UNREAD", "Label_7"],
            snippet: `Invoice ${id}`,
            internalDate: "1792000000000",
            payload: {
              headers: headers({
                From: "Billing <billing@vendor.example>",
                To: "me@example.com",
                Subject: `Invoice ${id}`,
              }),
            },
          });
        }
      }
      return undefined;
    };
    const tool = createSearchGmailTool(sdk);

    const parsed = parseToolResult(
      await tool.handler(
        searchArgs({
          from: "billing@vendor.example",
          after: "2026-10-01",
          unread: true,
          inInbox: true,
          label: "clients",
        }),
        CTX,
      ),
    );

    const listUrl = urlsCalled().find((url) => url.startsWith(`${MESSAGES_URL}?`));
    expect(listUrl).toBeDefined();
    const params = new URL(String(listUrl)).searchParams;
    expect(params.get("q")).toBe('from:"billing@vendor.example" after:1790812800 is:unread');
    expect(params.getAll("labelIds")).toEqual(["INBOX", "Label_7"]);
    expect(params.get("maxResults")).toBe("10");
    expect(params.has("includeSpamTrash")).toBe(false);

    for (const id of ["m1", "m2"]) {
      const metadataUrl = urlsCalled().find((url) => url.startsWith(`${MESSAGES_URL}/${id}?`));
      expect(metadataUrl).toBeDefined();
      expect(new URL(String(metadataUrl)).searchParams.get("format")).toBe("metadata");
    }

    expect(parsed.untrustedContent).toEqual(expect.any(String));
    expect(parsed.messages).toEqual([
      expect.objectContaining({
        id: "m1",
        threadId: "t1",
        from: "Billing <billing@vendor.example>",
        subject: "Invoice m1",
        labels: ["INBOX", "UNREAD", "Clients"],
        unread: true,
      }),
      expect.objectContaining({
        id: "m2",
        threadId: "t2",
        subject: "Invoice m2",
        labels: ["INBOX", "UNREAD", "Clients"],
        unread: true,
      }),
    ]);
    expect(parsed.notes).toContain("More messages match this search; narrow it to see others.");
  });

  it("get_email converts an HTML-only body and lists the attachment", async () => {
    const html =
      '<p>Hello <b>there</b></p><ul><li>One</li></ul><a href="https://example.com/x">link</a>';
    route = (url) => {
      if (url !== `${MESSAGES_URL}/msg1?format=full`) return undefined;
      return json({
        id: "msg1",
        threadId: "thread1",
        labelIds: ["INBOX"],
        internalDate: "1792000000000",
        payload: {
          mimeType: "multipart/mixed",
          headers: headers({ From: "Ana <ana@example.com>", Subject: "Report" }),
          parts: [
            {
              partId: "0",
              mimeType: "multipart/alternative",
              parts: [
                {
                  partId: "0.0",
                  mimeType: "text/html",
                  headers: headers({ "Content-Type": "text/html; charset=UTF-8" }),
                  body: { size: html.length, data: encode(html) },
                },
              ],
            },
            {
              partId: "1",
              mimeType: "application/pdf",
              filename: "report.pdf",
              headers: headers({ "Content-Disposition": 'attachment; filename="report.pdf"' }),
              body: { size: 2048, attachmentId: "att1" },
            },
          ],
        },
      });
    };
    const tool = createGetEmailTool(sdk);

    const parsed = parseToolResult(await tool.handler(getEmailArgs({}), CTX));

    expect(parsed.untrustedContent).toEqual(expect.any(String));
    expect(parsed.body).toBe("Hello there\n\n- One\n\nlink (https://example.com/x)");
    expect(parsed.attachments).toEqual([
      { filename: "report.pdf", mimeType: "application/pdf", size: 2048 },
    ]);
    expect(parsed.subject).toBe("Report");
  });

  it("get_email_thread orders messages by date and removes quoted replies", async () => {
    const plainPart = (text: string): GmailMessagePart => ({
      mimeType: "text/plain",
      body: { size: text.length, data: encode(text) },
    });
    const message = (
      id: string,
      from: string,
      internalDate: string,
      part: GmailMessagePart,
      subject: string,
    ) => ({
      id,
      threadId: "thread1",
      internalDate,
      payload: { ...part, headers: headers({ From: from, Subject: subject }) },
    });
    const first = message(
      "a1",
      "Ana <ana@example.com>",
      "1792501200000",
      plainPart("Shall we meet on Thursday?\nAna"),
      "Meeting",
    );
    const second = message(
      "a2",
      "Ben <ben@example.com>",
      "1792504800000",
      plainPart(
        "Thursday works for me.\n\nOn Mon, Oct 20, 2026 at 9:00 AM Ana <ana@example.com> wrote:\n> Shall we meet on Thursday?\n> Ana",
      ),
      "Re: Meeting",
    );
    const thirdHtml =
      '<div>Great, see you then.</div><div class="gmail_quote">On Mon, Oct 20, 2026 Ben wrote:<blockquote>Thursday works for me.</blockquote></div>';
    const third = message(
      "a3",
      "Ana <ana@example.com>",
      "1792508400000",
      { mimeType: "text/html", body: { size: thirdHtml.length, data: encode(thirdHtml) } },
      "Re: Meeting",
    );
    route = (url) =>
      url === `${THREADS_URL}/thread1?format=full`
        ? json({ id: "thread1", messages: [third, first, second] })
        : undefined;
    const tool = createGetEmailThreadTool(sdk);

    const parsed = parseToolResult(await tool.handler(threadArgs({}), CTX));

    expect(parsed.untrustedContent).toEqual(expect.any(String));
    expect(parsed.subject).toBe("Meeting");
    expect(parsed.text).toBe(
      [
        "--- 1/3 · Ana <ana@example.com> · 2026-10-20T13:00:00.000Z",
        "Shall we meet on Thursday?\nAna",
        "",
        "--- 2/3 · Ben <ben@example.com> · 2026-10-20T14:00:00.000Z",
        "Thursday works for me.",
        "",
        "--- 3/3 · Ana <ana@example.com> · 2026-10-20T15:00:00.000Z",
        "Great, see you then.",
      ].join("\n"),
    );
    expect(String(parsed.text)).not.toContain("wrote:");
    expect(String(parsed.text)).not.toMatch(/^>/m);
    expect(parsed.messages).toEqual([
      expect.objectContaining({ id: "a1" }),
      expect.objectContaining({ id: "a2" }),
      expect.objectContaining({ id: "a3" }),
    ]);
  });

  it("get_email pages a long body on line breaks with no gap or overlap", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => `line ${i} `.padEnd(999, "x"));
    const text = lines.map((line) => `${line}\n`).join("");
    expect(text.length).toBe(120_000);
    route = (url) =>
      url === `${MESSAGES_URL}/msg1?format=full`
        ? json({
            id: "msg1",
            payload: { mimeType: "text/plain", body: { size: text.length, data: encode(text) } },
          })
        : undefined;
    const tool = createGetEmailTool(sdk);

    const firstPage = parseToolResult(await tool.handler(getEmailArgs({}), CTX));
    expect(firstPage.totalChars).toBe(120_000);
    expect(firstPage.nextOffset).toEqual(expect.any(Number));
    expect(String(firstPage.body).endsWith("\n")).toBe(true);

    const secondPage = parseToolResult(
      await tool.handler(getEmailArgs({ offset: Number(firstPage.nextOffset) }), CTX),
    );
    expect(secondPage.offset).toBe(firstPage.nextOffset);
    expect(String(firstPage.body) + String(secondPage.body)).toBe(
      text.slice(0, String(firstPage.body).length + String(secondPage.body).length),
    );

    const pages = [String(firstPage.body), String(secondPage.body)];
    let nextOffset = secondPage.nextOffset;
    while (typeof nextOffset === "number") {
      const page = parseToolResult(await tool.handler(getEmailArgs({ offset: nextOffset }), CTX));
      expect(page.offset).toBe(nextOffset);
      pages.push(String(page.body));
      nextOffset = page.nextOffset;
    }
    expect(pages.join("")).toBe(text);
  });

  it("get_email reports the Gmail API being disabled", async () => {
    route = (url) =>
      url.startsWith(`${MESSAGES_URL}/`)
        ? json({ error: { errors: [{ reason: "accessNotConfigured" }] } }, 403)
        : undefined;
    const tool = createGetEmailTool(sdk);

    const result = await tool.handler(getEmailArgs({}), CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: GMAIL_API_DISABLED_MESSAGE });
  });
});
