import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { GMAIL_API_URL } from "../constants.js";
import { googleStatusError, NO_ACCESS_MESSAGE, UNEXPECTED_RESPONSE } from "../googleApi.js";
import {
  getAttachmentData,
  getMessage,
  getMessageMetadata,
  getThread,
  GMAIL_API_DISABLED_MESSAGE,
  isGmailId,
  listLabels,
  listMessages,
} from "./gmailApi.js";
import { createFakeConnections } from "../testHelpers.connections.js";

const CTX = { sentinel: "turn-context" };
const ODD_ID = "a/b c";
const ENC_ODD = encodeURIComponent(ODD_ID);
const DISABLED_BODY = JSON.stringify({ error: { details: [{ reason: "SERVICE_DISABLED" }] } });
const NOT_CONFIGURED_BODY = JSON.stringify({
  error: { errors: [{ reason: "accessNotConfigured" }] },
});
const FORBIDDEN_BODY = JSON.stringify({ error: { errors: [{ reason: "forbidden" }] } });
const MESSAGE = { id: "18c2f0a1b2c3d4e5", threadId: "t1", labelIds: ["INBOX"], snippet: "Hi" };
const METADATA_QUERY =
  "format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc" +
  "&metadataHeaders=Subject&metadataHeaders=Date";

function response(body: string, status: number) {
  return { ok: true as const, status, headers: [], body };
}

describe("gmailApi", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: Pick<ClackSdk, "connections">;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    sdk = { connections: createFakeConnections(fetch) };
  });

  describe("listLabels", () => {
    it("fetches the labels and returns them", async () => {
      const labels = [{ id: "INBOX", name: "INBOX", type: "system" }];
      fetch.mockResolvedValueOnce(response(JSON.stringify({ labels }), 200));
      const result = await listLabels(sdk, CTX);
      expect(fetch).toHaveBeenCalledWith(CTX, "google", `${GMAIL_API_URL}/labels`);
      expect(result).toEqual({ ok: true, value: labels });
    });

    it("returns an empty list when Google sends no labels", async () => {
      fetch.mockResolvedValueOnce(response("{}", 200));
      expect(await listLabels(sdk, CTX)).toEqual({ ok: true, value: [] });
    });
  });

  describe("listMessages", () => {
    it("passes the search parameters through unchanged", async () => {
      const params = new URLSearchParams({ q: 'from:"a@example.com" is:unread' });
      params.append("labelIds", "INBOX");
      params.append("labelIds", "Label_1");
      params.set("includeSpamTrash", "true");
      const list = { messages: [{ id: "m1", threadId: "t1" }], resultSizeEstimate: 1 };
      fetch.mockResolvedValueOnce(response(JSON.stringify(list), 200));
      const result = await listMessages(sdk, CTX, params);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${GMAIL_API_URL}/messages?q=from%3A%22a%40example.com%22+is%3Aunread&labelIds=INBOX&labelIds=Label_1&includeSpamTrash=true`,
      );
      expect(result).toEqual({ ok: true, value: list });
    });
  });

  describe("getMessageMetadata", () => {
    it("asks for metadata with the five headers", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify(MESSAGE), 200));
      const result = await getMessageMetadata(sdk, CTX, MESSAGE.id);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${GMAIL_API_URL}/messages/${MESSAGE.id}?${METADATA_QUERY}`,
      );
      expect(result).toEqual({ ok: true, value: MESSAGE });
    });

    it("encodes the message id", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify(MESSAGE), 200));
      await getMessageMetadata(sdk, CTX, ODD_ID);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${GMAIL_API_URL}/messages/${ENC_ODD}?${METADATA_QUERY}`,
      );
    });
  });

  describe("getMessage", () => {
    it("fetches the full message", async () => {
      const full = { ...MESSAGE, payload: { mimeType: "text/plain", body: { data: "SGk" } } };
      fetch.mockResolvedValueOnce(response(JSON.stringify(full), 200));
      const result = await getMessage(sdk, CTX, ODD_ID);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${GMAIL_API_URL}/messages/${ENC_ODD}?format=full`,
      );
      expect(result).toEqual({ ok: true, value: full });
    });
  });

  describe("getThread", () => {
    it("fetches the full thread", async () => {
      const thread = { id: "t1", messages: [MESSAGE] };
      fetch.mockResolvedValueOnce(response(JSON.stringify(thread), 200));
      const result = await getThread(sdk, CTX, ODD_ID);
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${GMAIL_API_URL}/threads/${ENC_ODD}?format=full`,
      );
      expect(result).toEqual({ ok: true, value: thread });
    });
  });

  describe("getAttachmentData", () => {
    it("fetches the attachment and returns its data", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify({ size: 3, data: "SGk_" }), 200));
      const result = await getAttachmentData(sdk, CTX, ODD_ID, "att/1");
      expect(fetch).toHaveBeenCalledWith(
        CTX,
        "google",
        `${GMAIL_API_URL}/messages/${ENC_ODD}/attachments/${encodeURIComponent("att/1")}`,
      );
      expect(result).toEqual({ ok: true, value: "SGk_" });
    });

    it("reports an unexpected response when the data is missing", async () => {
      fetch.mockResolvedValueOnce(response(JSON.stringify({ size: 0 }), 200));
      expect(await getAttachmentData(sdk, CTX, "m1", "a1")).toEqual({
        ok: false,
        error: UNEXPECTED_RESPONSE,
      });
    });
  });

  describe("errors", () => {
    it("reports a 404 as no access", async () => {
      fetch.mockResolvedValueOnce(response("{}", 404));
      expect(await getMessage(sdk, CTX, "m1")).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
    });

    it("reports a SERVICE_DISABLED 403 as a disabled API", async () => {
      fetch.mockResolvedValueOnce(response(DISABLED_BODY, 403));
      expect(await listLabels(sdk, CTX)).toEqual({
        ok: false,
        error: GMAIL_API_DISABLED_MESSAGE,
      });
    });

    it("reports an accessNotConfigured 403 as a disabled API", async () => {
      fetch.mockResolvedValueOnce(response(NOT_CONFIGURED_BODY, 403));
      expect(await getThread(sdk, CTX, "t1")).toEqual({
        ok: false,
        error: GMAIL_API_DISABLED_MESSAGE,
      });
    });

    it("reports a plain 403 as no access", async () => {
      fetch.mockResolvedValueOnce(response(FORBIDDEN_BODY, 403));
      expect(await getMessage(sdk, CTX, "m1")).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
    });

    it("reports any other status", async () => {
      fetch.mockResolvedValueOnce(response("oops", 500));
      expect(await listMessages(sdk, CTX, new URLSearchParams())).toEqual({
        ok: false,
        error: googleStatusError(500),
      });
    });

    it("passes a core refusal through", async () => {
      fetch.mockResolvedValueOnce({ ok: false, error: "refused" });
      expect(await getMessageMetadata(sdk, CTX, "m1")).toEqual({ ok: false, error: "refused" });
    });

    it("reports a malformed body as an unexpected response", async () => {
      fetch.mockResolvedValueOnce(response("not json", 200));
      expect(await getMessage(sdk, CTX, "m1")).toEqual({ ok: false, error: UNEXPECTED_RESPONSE });
    });
  });

  describe("isGmailId", () => {
    it.each(["18c2f0a1b2c3d4e5", "r-123_abc", "a".repeat(64)])("accepts %s", (id) => {
      expect(isGmailId(id)).toBe(true);
    });

    it.each(["", "a/b", "../x", "a".repeat(65)])("rejects %j", (id) => {
      expect(isGmailId(id)).toBe(false);
    });
  });
});
