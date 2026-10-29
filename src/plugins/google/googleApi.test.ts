import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import type { ClackSdk } from "../../plugins-sdk/sdk.js";
import {
  googleStatusError,
  fetchGoogle,
  isApiDisabled,
  NO_ACCESS_MESSAGE,
  parseGoogleJson,
  readGoogleJson,
  UNEXPECTED_RESPONSE,
} from "./googleApi.js";
import { createFakeConnections } from "./testHelpers.connections.js";

const CTX = { sentinel: "turn-context" };
const FILE_URL = "https://www.googleapis.com/drive/v3/files/abc";

function response(body: string, status: number) {
  return { ok: true as const, status, headers: [], body };
}

describe("fetchGoogle", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: Pick<ClackSdk, "connections">;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    sdk = { connections: createFakeConnections(fetch) };
  });

  it("passes a refused fetch through", async () => {
    fetch.mockResolvedValueOnce({ ok: false, error: "not connected" });
    const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: "not connected" });
    expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_URL);
  });

  it.each([403, 404])("maps %i to no access when hiding missing files", async (status) => {
    fetch.mockResolvedValueOnce(response("", status));
    const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("maps a 403 with another reason to no access when hiding missing files", async () => {
    fetch.mockResolvedValueOnce(response('{"error":{"errors":[{"reason":"forbidden"}]}}', 403));
    const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("maps a 403 with a non-JSON body to no access when hiding missing files", async () => {
    fetch.mockResolvedValueOnce(response("<html>Forbidden</html>", 403));
    const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("reports 404 as a status error when not hiding missing files", async () => {
    fetch.mockResolvedValueOnce(response("", 404));
    const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: false });
    expect(result).toEqual({ ok: false, error: googleStatusError(404) });
  });

  it("reports a 500 as a status error", async () => {
    fetch.mockResolvedValueOnce(response("oops", 500));
    const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: googleStatusError(500) });
  });

  it("returns the body of a 200", async () => {
    fetch.mockResolvedValueOnce(response("hello", 200));
    const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: true, value: "hello" });
    expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_URL);
  });

  it("passes init through to the connection fetch", async () => {
    fetch.mockResolvedValueOnce(response("{}", 200));
    const init = {
      method: "POST",
      headers: [["content-type", "application/json"]] satisfies [string, string][],
      body: '{"a":1}',
    };
    await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: false, init });
    expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_URL, init);
  });

  describe("forbidden", () => {
    const forbidden = (body: string): string | undefined =>
      body === "disabled" ? "API disabled" : undefined;

    it("reports the message it names for a 403 body it recognizes", async () => {
      fetch.mockResolvedValueOnce(response("disabled", 403));
      const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true, forbidden });
      expect(result).toEqual({ ok: false, error: "API disabled" });
    });

    it("maps a 403 it doesn't recognize to no access when hiding missing files", async () => {
      fetch.mockResolvedValueOnce(response("other", 403));
      const result = await fetchGoogle(sdk, CTX, FILE_URL, { hideMissing: true, forbidden });
      expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
    });
  });
});

describe("parseGoogleJson", () => {
  const schema = z.object({ name: z.string() });

  it("returns the parsed value", () => {
    expect(parseGoogleJson('{"name":"Roadmap"}', schema)).toEqual({
      ok: true,
      value: { name: "Roadmap" },
    });
  });

  it("reports invalid JSON", () => {
    expect(parseGoogleJson("not json", schema)).toEqual({ ok: false, error: UNEXPECTED_RESPONSE });
  });

  it("reports a body of the wrong shape", () => {
    expect(parseGoogleJson('{"name":1}', schema)).toEqual({
      ok: false,
      error: UNEXPECTED_RESPONSE,
    });
  });
});

describe("readGoogleJson", () => {
  const schema = z.object({ name: z.string() });
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: Pick<ClackSdk, "connections">;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    sdk = { connections: createFakeConnections(fetch) };
  });

  it("parses the body of a 200", async () => {
    fetch.mockResolvedValueOnce(response('{"name":"Roadmap"}', 200));
    const result = await readGoogleJson(sdk, CTX, FILE_URL, schema, { hideMissing: true });
    expect(result).toEqual({ ok: true, value: { name: "Roadmap" } });
    expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_URL);
  });

  it("returns a fetch error as is", async () => {
    fetch.mockResolvedValueOnce({ ok: false, error: "not connected" });
    const result = await readGoogleJson(sdk, CTX, FILE_URL, schema, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: "not connected" });
  });

  it("reports a body of the wrong shape as an unexpected response", async () => {
    fetch.mockResolvedValueOnce(response('{"name":1}', 200));
    const result = await readGoogleJson(sdk, CTX, FILE_URL, schema, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: UNEXPECTED_RESPONSE });
  });

  it("forwards hideMissing to the fetch", async () => {
    fetch.mockResolvedValueOnce(response("", 404));
    const hidden = await readGoogleJson(sdk, CTX, FILE_URL, schema, { hideMissing: true });
    expect(hidden).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
    fetch.mockResolvedValueOnce(response("", 404));
    const shown = await readGoogleJson(sdk, CTX, FILE_URL, schema, { hideMissing: false });
    expect(shown).toEqual({ ok: false, error: googleStatusError(404) });
  });

  it("forwards forbidden to the fetch", async () => {
    fetch.mockResolvedValueOnce(response("disabled", 403));
    const result = await readGoogleJson(sdk, CTX, FILE_URL, schema, {
      hideMissing: true,
      forbidden: (body) => (body === "disabled" ? "API disabled" : undefined),
    });
    expect(result).toEqual({ ok: false, error: "API disabled" });
  });

  it("forwards init to the connection fetch", async () => {
    fetch.mockResolvedValueOnce(response('{"name":"Roadmap"}', 200));
    const init = { method: "POST" };
    await readGoogleJson(sdk, CTX, FILE_URL, schema, { hideMissing: false, init });
    expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_URL, init);
  });
});

describe("isApiDisabled", () => {
  it("detects SERVICE_DISABLED in error.details", () => {
    const body = JSON.stringify({ error: { details: [{ reason: "SERVICE_DISABLED" }] } });
    expect(isApiDisabled(body)).toBe(true);
  });

  it("detects accessNotConfigured in error.errors", () => {
    const body = JSON.stringify({ error: { errors: [{ reason: "accessNotConfigured" }] } });
    expect(isApiDisabled(body)).toBe(true);
  });

  it("is false for another reason", () => {
    const body = JSON.stringify({
      error: { errors: [{ reason: "forbidden" }], details: [{ reason: "PERMISSION_DENIED" }] },
    });
    expect(isApiDisabled(body)).toBe(false);
  });

  it("is false for a non-JSON body", () => {
    expect(isApiDisabled("not json")).toBe(false);
  });
});
