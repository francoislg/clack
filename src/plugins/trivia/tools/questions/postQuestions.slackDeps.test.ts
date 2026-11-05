import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebClient } from "@slack/web-api";
import { defaultPostQuestionsSlackDeps } from "./postQuestions.js";
import { MAX_HOSTED_IMAGE_BYTES } from "./hostImages.js";
import { createFakeSdk } from "../../testHelpers.fakeSdk.js";

const URL = "https://example.test/pic.png";

function imageResponse(
  body: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string>,
  status = 200,
): Response {
  return new Response(body, { status, headers });
}

describe("defaultPostQuestionsSlackDeps.fetchImage", () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function deps() {
    const { sdk } = createFakeSdk();
    return defaultPostQuestionsSlackDeps(sdk);
  }

  it("follows a redirect itself and returns the bytes of a png", async () => {
    const target = "https://cdn.example.test/pic.png";
    fetchMock
      .mockResolvedValueOnce(imageResponse("", { location: target }, 307))
      .mockResolvedValueOnce(imageResponse("png-data", { "content-type": "image/png" }));

    const result = await deps().fetchImage(URL);

    expect(fetchMock.mock.calls).toEqual([
      [URL, expect.objectContaining({ redirect: "manual" })],
      [target, expect.objectContaining({ redirect: "manual" })],
    ]);
    expect(result.mimeType).toBe("image/png");
    expect(result.data.toString()).toBe("png-data");
  });

  it("rejects a redirect to a blocked host", async () => {
    fetchMock.mockResolvedValueOnce(
      imageResponse("", { location: "http://169.254.169.254/" }, 302),
    );

    await expect(deps().fetchImage(URL)).rejects.toThrow("blocked host");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects more than 5 redirects", async () => {
    fetchMock.mockImplementation(async () =>
      imageResponse("", { location: "https://example.test/next.png" }, 302),
    );

    await expect(deps().fetchImage(URL)).rejects.toThrow("too many redirects");
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("rejects an http URL without fetching it", async () => {
    await expect(deps().fetchImage("http://example.test/pic.png")).rejects.toThrow(
      "unsupported scheme http:",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("normalises the content type before matching it", async () => {
    fetchMock.mockResolvedValue(
      imageResponse("jpg-data", { "content-type": "Image/JPEG; charset=binary" }),
    );

    await expect(deps().fetchImage(URL)).resolves.toMatchObject({ mimeType: "image/jpeg" });
  });

  it("rejects webp", async () => {
    fetchMock.mockResolvedValue(imageResponse("x", { "content-type": "image/webp" }));

    await expect(deps().fetchImage(URL)).rejects.toThrow("unsupported type image/webp");
  });

  it("rejects an HTML page", async () => {
    fetchMock.mockResolvedValue(imageResponse("<html>", { "content-type": "text/html" }));

    await expect(deps().fetchImage(URL)).rejects.toThrow("unsupported type text/html");
  });

  it("rejects a declared content-length over the limit without reading the body", async () => {
    const response = imageResponse("x", {
      "content-type": "image/png",
      "content-length": String(MAX_HOSTED_IMAGE_BYTES + 1),
    });
    fetchMock.mockResolvedValue(response);

    await expect(deps().fetchImage(URL)).rejects.toThrow(
      `too large (${MAX_HOSTED_IMAGE_BYTES + 1} bytes)`,
    );
    expect(response.bodyUsed).toBe(false);
  });

  it("accepts a gif", async () => {
    fetchMock.mockResolvedValue(imageResponse("gif-data", { "content-type": "image/gif" }));

    await expect(deps().fetchImage(URL)).resolves.toMatchObject({ mimeType: "image/gif" });
  });

  it("stops reading a streamed body with no content-length once it passes the limit", async () => {
    const chunk = new Uint8Array(MAX_HOSTED_IMAGE_BYTES);
    const pull = vi.fn<(c: ReadableStreamDefaultController<Uint8Array>) => void>((c) => {
      c.enqueue(chunk);
    });
    fetchMock.mockResolvedValue(
      new Response(new ReadableStream<Uint8Array>({ pull }), {
        headers: { "content-type": "image/png" },
      }),
    );

    await expect(deps().fetchImage(URL)).rejects.toThrow(
      `too large (${MAX_HOSTED_IMAGE_BYTES * 2} bytes)`,
    );
    expect(pull.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("rejects a body over the limit", async () => {
    fetchMock.mockResolvedValue(
      imageResponse(new Uint8Array(MAX_HOSTED_IMAGE_BYTES + 1), { "content-type": "image/png" }),
    );

    await expect(deps().fetchImage(URL)).rejects.toThrow(
      `too large (${MAX_HOSTED_IMAGE_BYTES + 1} bytes)`,
    );
  });

  it("rejects a non-ok status", async () => {
    fetchMock.mockResolvedValue(imageResponse("down", { "content-type": "image/png" }, 503));

    await expect(deps().fetchImage(URL)).rejects.toThrow("HTTP 503");
  });

  it("rejects after 10s when the download hangs", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    const pending = deps()
      .fetchImage(URL)
      .catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await pending).toEqual(new Error("timed out after 10s"));
  });
});

describe("defaultPostQuestionsSlackDeps.uploadImage", () => {
  let client: ReturnType<typeof vi.mockObject<WebClient>>;

  beforeEach(() => {
    client = vi.mockObject(new WebClient());
  });

  function deps() {
    const { sdk } = createFakeSdk({ getSlackClient: () => client });
    return defaultPostQuestionsSlackDeps(sdk);
  }

  it("uploads unshared and returns the file id", async () => {
    client.filesUploadV2.mockResolvedValue({
      ok: true,
      files: [{ ok: true, files: [{ id: "F123" }] }],
    });
    const data = Buffer.from("png-data");

    const id = await deps().uploadImage({
      filename: "trivia-Q1.png",
      data,
    });

    expect(id).toBe("F123");
    expect(client.filesUploadV2).toHaveBeenCalledWith({ file: data, filename: "trivia-Q1.png" });
    expect(client.filesUploadV2.mock.calls[0][0]).not.toHaveProperty("channel_id");
  });

  it("returns null when Slack reports no file", async () => {
    client.filesUploadV2.mockResolvedValue({ ok: true, files: [] });

    const id = await deps().uploadImage({
      filename: "trivia-Q1.png",
      data: Buffer.from("x"),
    });

    expect(id).toBeNull();
  });
});
