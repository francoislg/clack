import { describe, expect, it, vi } from "vitest";
import type { PluginLogger } from "../../../../plugins-sdk/sdk.js";
import {
  assertFetchableImageUrl,
  collectImageUrls,
  hostImages,
  rewriteImageBlocks,
  type AuthoredBlock,
} from "./hostImages.js";
import { createFakePostQuestionsSlackDeps } from "../../testHelpers.fakeSdk.js";

const URL_A = "https://example.test/a.png";
const URL_B = "https://example.test/b.jpg";

function makeLogger() {
  return { warn: vi.fn<PluginLogger["warn"]>() };
}

describe("assertFetchableImageUrl", () => {
  it.each(["https://example.test/a.png", "https://8.8.8.8/a.png"])("accepts %s", (url) => {
    expect(() => assertFetchableImageUrl(new URL(url))).not.toThrow();
  });

  it("rejects a non-https scheme", () => {
    expect(() => assertFetchableImageUrl(new URL("http://example.test/a.png"))).toThrow(
      "unsupported scheme http:",
    );
  });

  it.each([
    "https://localhost/a.png",
    "https://app.localhost/a.png",
    "https://metadata.google.internal/a.png",
    "https://127.0.0.1/a.png",
    "https://10.1.2.3/a.png",
    "https://172.16.0.1/a.png",
    "https://192.168.1.1/a.png",
    "https://169.254.169.254/a.png",
    "https://100.64.0.1/a.png",
    "https://0.0.0.0/a.png",
    "https://[::]/a.png",
    "https://[::1]/a.png",
    "https://[fe80::1]/a.png",
    "https://[fd00::1]/a.png",
    "https://[::ffff:127.0.0.1]/a.png",
  ])("rejects %s as a blocked host", (url) => {
    expect(() => assertFetchableImageUrl(new URL(url))).toThrow("blocked host");
  });
});

describe("collectImageUrls", () => {
  it("returns the URL of each top-level image block only", () => {
    const blocks: AuthoredBlock[] = [
      { type: "section", text: { type: "mrkdwn", text: "Q?" } },
      { type: "image", image_url: URL_A, alt_text: "a" },
      { type: "image", slack_file: { id: "F_EXISTING" }, alt_text: "hosted" },
      {
        type: "context",
        elements: [{ type: "image", image_url: URL_B, alt_text: "nested" }],
      },
    ];

    expect(collectImageUrls(blocks)).toEqual([URL_A]);
  });
});

describe("rewriteImageBlocks", () => {
  it("points a hosted image at its Slack file, keeping alt_text, title and block_id", () => {
    const blocks: AuthoredBlock[] = [
      {
        type: "image",
        image_url: URL_A,
        alt_text: "a photo",
        title: { type: "plain_text", text: "Look" },
        block_id: "img1",
      },
    ];

    expect(rewriteImageBlocks(blocks, new Map([[URL_A, "F1"]]))).toEqual([
      {
        type: "image",
        slack_file: { id: "F1" },
        alt_text: "a photo",
        title: { type: "plain_text", text: "Look" },
        block_id: "img1",
      },
    ]);
  });

  it("returns non-image, unhosted and slack_file blocks as the same objects", () => {
    const section: AuthoredBlock = { type: "section", text: { type: "mrkdwn", text: "Q?" } };
    const unhosted: AuthoredBlock = { type: "image", image_url: URL_B, alt_text: "b" };
    const onSlack: AuthoredBlock = { type: "image", slack_file: { id: "F0" }, alt_text: "c" };

    const out = rewriteImageBlocks([section, unhosted, onSlack], new Map([[URL_A, "F1"]]));

    expect(out[0]).toBe(section);
    expect(out[1]).toBe(unhosted);
    expect(out[2]).toBe(onSlack);
  });
});

describe("hostImages", () => {
  it("fetches and uploads a URL shared by two questions once, named after the first", async () => {
    const deps = createFakePostQuestionsSlackDeps();
    const logger = makeLogger();

    const hosted = await hostImages(
      [
        { url: URL_A, questionId: "Q1" },
        { url: URL_A, questionId: "Q2" },
      ],
      deps,
      logger,
    );

    expect(deps.fetchImage).toHaveBeenCalledTimes(1);
    expect(deps.fetchImage).toHaveBeenCalledWith(URL_A);
    expect(deps.uploadImage).toHaveBeenCalledTimes(1);
    expect(deps.uploadImage).toHaveBeenCalledWith({
      filename: "trivia-Q1.png",
      data: Buffer.from("png-bytes"),
    });
    expect([...hosted]).toEqual([[URL_A, "F-trivia-Q1.png"]]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("names a jpeg upload with a .jpg extension", async () => {
    const deps = createFakePostQuestionsSlackDeps({
      fetchImage: async () => ({ data: Buffer.from("jpg"), mimeType: "image/jpeg" }),
    });

    const hosted = await hostImages([{ url: URL_B, questionId: "Q3" }], deps, makeLogger());

    expect(deps.uploadImage).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "trivia-Q3.jpg" }),
    );
    expect(hosted.get(URL_B)).toBe("F-trivia-Q3.jpg");
  });

  it("names a gif upload with a .gif extension", async () => {
    const deps = createFakePostQuestionsSlackDeps({
      fetchImage: async () => ({ data: Buffer.from("gif"), mimeType: "image/gif" }),
    });

    const hosted = await hostImages([{ url: URL_B, questionId: "Q4" }], deps, makeLogger());

    expect(deps.uploadImage).toHaveBeenCalledWith(
      expect.objectContaining({ filename: "trivia-Q4.gif" }),
    );
    expect(hosted.get(URL_B)).toBe("F-trivia-Q4.gif");
  });

  it("keeps a URL whose download fails out of the map and warns", async () => {
    const deps = createFakePostQuestionsSlackDeps({
      fetchImage: async () => {
        throw new Error("HTTP 404");
      },
    });
    const logger = makeLogger();

    const hosted = await hostImages([{ url: URL_A, questionId: "Q1" }], deps, logger);

    expect(hosted.size).toBe(0);
    expect(deps.uploadImage).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "[post_questions] image for question Q1 not hosted, keeping its URL: HTTP 404",
    );
  });

  it("keeps a URL whose upload fails out of the map and warns", async () => {
    const deps = createFakePostQuestionsSlackDeps({
      uploadImage: async () => {
        throw new Error("not_allowed");
      },
    });
    const logger = makeLogger();

    const hosted = await hostImages([{ url: URL_A, questionId: "Q1" }], deps, logger);

    expect(hosted.size).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      "[post_questions] image for question Q1 not hosted, keeping its URL: not_allowed",
    );
  });

  it("keeps a URL whose upload returns no file id out of the map and warns", async () => {
    const deps = createFakePostQuestionsSlackDeps({ uploadImage: async () => null });
    const logger = makeLogger();

    const hosted = await hostImages([{ url: URL_A, questionId: "Q1" }], deps, logger);

    expect(hosted.size).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      "[post_questions] image for question Q1 not hosted, keeping its URL: upload returned no file id",
    );
  });
});
