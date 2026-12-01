import { describe, it, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { z } from "zod";
import { createUploadScreenshotsTool, type UploadScreenshotsDeps } from "./uploadScreenshots.js";
import { parseToolResult } from "../testToolResult.js";
import { makeWorkerCtx, makeWorkerConfig } from "./testCtx.js";
import type { WorkerToolContext } from "../types.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";

const RECORDINGS = "/data/recordings";
const DESCRIPTION = "Opened the title screen; the new logo shows. Works.";

function makeTesterCtx(overrides?: Partial<WorkerToolContext>): WorkerToolContext {
  const config = makeWorkerConfig();
  config.tester = {
    enabled: true,
    sidecarUrl: "http://sidecar/mcp",
    recordingsDir: RECORDINGS,
  };
  return makeWorkerCtx({ kind: "test", config, ...overrides });
}

function makeDeps(overrides?: Partial<UploadScreenshotsDeps>) {
  const client = createSlackClientMock();
  client.filesUploadV2.mockResolvedValue({
    ok: true,
    files: [
      {
        ok: true,
        files: [
          { id: "F1", permalink: "https://slack/F1" },
          { id: "F2", permalink: "https://slack/F2" },
        ],
      },
    ],
  });
  const deps: UploadScreenshotsDeps = {
    getSlackClient: () => client,
    resolveRecording: vi.fn<UploadScreenshotsDeps["resolveRecording"]>(async (_config, rel) => ({
      ok: true,
      realPath: `${RECORDINGS}/${rel}`,
      relPath: rel,
    })),
    readFile: vi.fn<UploadScreenshotsDeps["readFile"]>((absPath) => Buffer.from(absPath)),
    markUploaded: vi.fn<UploadScreenshotsDeps["markUploaded"]>(async () => {}),
    recordTesterRunClip: vi.fn<UploadScreenshotsDeps["recordTesterRunClip"]>(),
    ...overrides,
  };
  return { deps, client };
}

const args = (files: string[], title = "Title screen: new logo shown") => ({
  title,
  description: DESCRIPTION,
  files,
});

describe("upload_screenshots tool", () => {
  it("uploads every image in one message to the thread and records each upload", async () => {
    const { deps, client } = makeDeps();
    const ctx = makeTesterCtx();
    const toolDef = createUploadScreenshotsTool(ctx, deps);

    const result = await toolDef.handler(args(["shots/a.png", "shots/b.jpg"]), {
      sessionId: "t",
    });

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
    const upload = client.filesUploadV2.mock.calls[0][0];
    assert.equal(upload.channel_id, "C123");
    assert.equal(upload.thread_ts, "1.0");
    assert.equal(upload.initial_comment, DESCRIPTION);
    assert.ok("file_uploads" in upload);
    const fileUploads = upload.file_uploads;
    assert.equal(fileUploads.length, 2);
    assert.ok(fileUploads[0].filename?.endsWith(".png"));
    assert.ok(fileUploads[1].filename?.endsWith(".jpg"));
    assert.equal(fileUploads[0].title, "Title screen: new logo shown");
    expect(deps.readFile).toHaveBeenCalledWith(`${RECORDINGS}/shots/a.png`);
    expect(deps.markUploaded).toHaveBeenCalledWith(`${RECORDINGS}/shots/a.png`, {
      fileId: "F1",
      permalink: "https://slack/F1",
      channel: "C123",
      threadTs: "1.0",
    });
    expect(deps.markUploaded).toHaveBeenCalledWith(`${RECORDINGS}/shots/b.jpg`, {
      fileId: "F2",
      permalink: "https://slack/F2",
      channel: "C123",
      threadTs: "1.0",
    });
    expect(deps.recordTesterRunClip).toHaveBeenCalledExactlyOnceWith(ctx.sessionId, {
      kind: "screenshots",
      title: "Title screen: new logo shown",
      fileId: "F1",
      permalink: "https://slack/F1",
      files: [
        { fileId: "F1", permalink: "https://slack/F1" },
        { fileId: "F2", permalink: "https://slack/F2" },
      ],
      uploadedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });
    assert.deepEqual(
      parsed.files,
      fileUploads.map((f) => f.filename),
    );
    assert.deepEqual(parsed.screenshots, ["shots/a.png", "shots/b.jpg"]);
  });

  it("uploads top-level and records no thread when the context is top-level", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx({ topLevel: true }), deps);

    const result = await toolDef.handler(args(["a.png"]), { sessionId: "t" });

    assert.equal(parseToolResult(result).success, true);
    const upload = client.filesUploadV2.mock.calls[0][0];
    assert.equal(upload.channel_id, "C123");
    assert.equal("thread_ts" in upload, false);
    expect(deps.markUploaded).toHaveBeenCalledWith(`${RECORDINGS}/a.png`, {
      fileId: "F1",
      permalink: "https://slack/F1",
      channel: "C123",
    });
  });

  it("strips the sidecar mount from a path the screenshot tool reported", async () => {
    const { deps } = makeDeps();
    const ctx = makeTesterCtx();
    const toolDef = createUploadScreenshotsTool(ctx, deps);

    const result = await toolDef.handler(args(["/recordings/screenshots/x.png"]), {
      sessionId: "t",
    });

    assert.equal(parseToolResult(result).success, true);
    expect(deps.resolveRecording).toHaveBeenCalledWith(ctx.config, "screenshots/x.png");
  });

  it("requires a non-empty title", () => {
    const { deps } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);
    const schema = z.object(toolDef.inputSchema);

    assert.equal(schema.safeParse({ description: DESCRIPTION, files: ["a.png"] }).success, false);
    assert.equal(
      schema.safeParse({ title: "   ", description: DESCRIPTION, files: ["a.png"] }).success,
      false,
    );
  });

  it("requires a non-empty description", () => {
    const { deps } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);
    const schema = z.object(toolDef.inputSchema);

    assert.equal(schema.safeParse({ title: "Title", files: ["a.png"] }).success, false);
    assert.equal(
      schema.safeParse({ title: "Title", description: "   ", files: ["a.png"] }).success,
      false,
    );
  });

  it("rejects an empty files list", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(args([]), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.ok(parseToolResult(result).error.includes("1 to 10 screenshots"));
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("rejects more than 10 files", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);
    const files = Array.from({ length: 11 }, (_, i) => `shot-${i}.png`);

    const result = await toolDef.handler(args(files), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.ok(parseToolResult(result).error.includes("1 to 10 screenshots"));
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("rejects the same file named twice", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(args(["a.png", "/recordings/a.png"]), {
      sessionId: "t",
    });

    assert.equal(result.isError, true);
    assert.equal(
      parseToolResult(result).error,
      "Screenshot /recordings/a.png is named twice in this call.",
    );
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("rejects an absolute path outside the sidecar mount", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(args(["/etc/shot.png"]), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.equal(
      parseToolResult(result).error,
      "Screenshot /etc/shot.png is outside the recordings directory.",
    );
    expect(deps.resolveRecording).not.toHaveBeenCalled();
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("rejects a file that is not a PNG, JPEG or WebP image", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(args(["anim.gif"]), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.equal(
      parseToolResult(result).error,
      "Screenshot anim.gif is not a PNG, JPEG or WebP image.",
    );
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("rejects a file that resolves outside the recordings directory", async () => {
    const { deps, client } = makeDeps({
      resolveRecording: vi.fn<UploadScreenshotsDeps["resolveRecording"]>(async () => ({
        ok: false,
        reason: "outside",
        error: "Path is outside the managed recordings folder",
      })),
    });
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(args(["../escape.png"]), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.equal(
      parseToolResult(result).error,
      "Screenshot ../escape.png is outside the recordings directory.",
    );
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("rejects a file that does not exist", async () => {
    const { deps, client } = makeDeps({
      resolveRecording: vi.fn<UploadScreenshotsDeps["resolveRecording"]>(async () => ({
        ok: false,
        reason: "missing",
        error: "File not found: gone.png",
      })),
    });
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(args(["gone.png"]), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.equal(
      parseToolResult(result).error,
      "Screenshot gone.png was not found under the recordings directory.",
    );
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("refuses an image already delivered in this run", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    await toolDef.handler(args(["a.png"]), { sessionId: "t" });
    const result = await toolDef.handler(args(["b.png", "a.png"], "Second flow"), {
      sessionId: "t",
    });

    assert.equal(result.isError, true);
    assert.equal(
      parseToolResult(result).error,
      "Screenshot a.png was already delivered in this run.",
    );
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
  });

  it("marks nothing when the upload fails, and lets a retry deliver the same image", async () => {
    const { deps, client } = makeDeps();
    client.filesUploadV2.mockRejectedValueOnce(new Error("upload_error"));
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const failed = await toolDef.handler(args(["a.png"]), { sessionId: "t" });

    assert.equal(failed.isError, true);
    assert.ok(parseToolResult(failed).error.includes("NOT delivered"));
    expect(deps.markUploaded).not.toHaveBeenCalled();
    expect(deps.recordTesterRunClip).not.toHaveBeenCalled();

    const retried = await toolDef.handler(args(["a.png"]), { sessionId: "t" });

    assert.equal(parseToolResult(retried).success, true);
    expect(client.filesUploadV2).toHaveBeenCalledTimes(2);
    assert.deepEqual(parseToolResult(retried).files, [
      "test-clack-fix-my-branch-title-screen-new-logo-shown.png",
    ]);
  });

  it("errors when the recordings dir is not configured", async () => {
    const config = makeWorkerConfig();
    config.tester = { enabled: true };
    const ctx = makeWorkerCtx({ kind: "test", config });
    const { deps, client } = makeDeps();
    const toolDef = createUploadScreenshotsTool(ctx, deps);

    const result = await toolDef.handler(args(["a.png"]), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.ok(parseToolResult(result).error.includes("config.tester.recordingsDir"));
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("errors when no Slack client is available", async () => {
    const { deps, client } = makeDeps({ getSlackClient: () => null });
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(args(["a.png"]), { sessionId: "t" });

    assert.equal(result.isError, true);
    assert.ok(parseToolResult(result).error.includes("Slack client not available"));
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("reports a read failure without uploading", async () => {
    const { deps, client } = makeDeps();
    vi.mocked(deps.readFile).mockImplementationOnce(() => {
      throw new Error("EACCES");
    });
    const toolDef = createUploadScreenshotsTool(makeTesterCtx(), deps);

    const failed = await toolDef.handler(args(["a.png"]), { sessionId: "t" });

    assert.equal(failed.isError, true);
    assert.ok(parseToolResult(failed).error.includes("Could not read screenshot"));
    expect(client.filesUploadV2).not.toHaveBeenCalled();

    const retried = await toolDef.handler(args(["a.png"]), { sessionId: "t" });

    assert.equal(parseToolResult(retried).success, true);
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
  });
});
