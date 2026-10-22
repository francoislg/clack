import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import {
  driveStatusError,
  EXPORT_TOO_LARGE,
  fetchDrive,
  NO_ACCESS_MESSAGE,
  parseDriveJson,
  UNEXPECTED_RESPONSE,
} from "./drive.js";

const CTX = { sentinel: "turn-context" };
const FILE_URL = "https://www.googleapis.com/drive/v3/files/abc";

function response(body: string, status: number) {
  return { ok: true as const, status, headers: [], body };
}

describe("fetchDrive", () => {
  let fetch: ReturnType<typeof vi.fn<ClackSdk["connections"]["fetch"]>>;
  let sdk: Pick<ClackSdk, "connections">;

  beforeEach(() => {
    fetch = vi.fn<ClackSdk["connections"]["fetch"]>();
    sdk = { connections: { fetch } };
  });

  it("passes a refused fetch through", async () => {
    fetch.mockResolvedValueOnce({ ok: false, error: "not connected" });
    const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: "not connected" });
    expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_URL);
  });

  it.each([403, 404])("maps %i to no access when hiding missing files", async (status) => {
    fetch.mockResolvedValueOnce(response("", status));
    const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it.each([true, false])(
    "reports a 403 exportSizeLimitExceeded as too large (hideMissing %s)",
    async (hideMissing) => {
      fetch.mockResolvedValueOnce(
        response('{"error":{"errors":[{"reason":"exportSizeLimitExceeded"}]}}', 403),
      );
      const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing });
      expect(result).toEqual({ ok: false, error: EXPORT_TOO_LARGE });
    },
  );

  it("maps a 403 with another reason to no access when hiding missing files", async () => {
    fetch.mockResolvedValueOnce(response('{"error":{"errors":[{"reason":"forbidden"}]}}', 403));
    const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("maps a 403 with a non-JSON body to no access when hiding missing files", async () => {
    fetch.mockResolvedValueOnce(response("<html>Forbidden</html>", 403));
    const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: NO_ACCESS_MESSAGE });
  });

  it("reports 404 as a status error when not hiding missing files", async () => {
    fetch.mockResolvedValueOnce(response("", 404));
    const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing: false });
    expect(result).toEqual({ ok: false, error: driveStatusError(404) });
  });

  it("reports a 500 as a status error", async () => {
    fetch.mockResolvedValueOnce(response("oops", 500));
    const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: false, error: driveStatusError(500) });
  });

  it("returns the body of a 200", async () => {
    fetch.mockResolvedValueOnce(response("hello", 200));
    const result = await fetchDrive(sdk, CTX, FILE_URL, { hideMissing: true });
    expect(result).toEqual({ ok: true, value: "hello" });
    expect(fetch).toHaveBeenCalledWith(CTX, "google", FILE_URL);
  });
});

describe("parseDriveJson", () => {
  const schema = z.object({ name: z.string() });

  it("returns the parsed value", () => {
    expect(parseDriveJson('{"name":"Roadmap"}', schema)).toEqual({
      ok: true,
      value: { name: "Roadmap" },
    });
  });

  it("reports invalid JSON", () => {
    expect(parseDriveJson("not json", schema)).toEqual({ ok: false, error: UNEXPECTED_RESPONSE });
  });

  it("reports a body of the wrong shape", () => {
    expect(parseDriveJson('{"name":1}', schema)).toEqual({ ok: false, error: UNEXPECTED_RESPONSE });
  });
});
