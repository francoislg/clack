import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import {
  buildTranscodeArgs,
  clipFilename,
  createRecordAndUploadTool,
  findLatestRecording,
  type RecordAndUploadDeps,
} from "./recordAndUpload.js";
import { parseToolResult } from "../testHelpers.js";
import { logger } from "../../logger.js";
import { makeWorkerCtx, makeWorkerConfig } from "./testCtx.js";
import type { WorkerToolContext } from "../types.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";

const tmpBase = resolve(tmpdir(), `record-upload-${process.pid}`);

function makeTesterCtx(overrides?: Partial<WorkerToolContext>): WorkerToolContext {
  const config = makeWorkerConfig();
  config.tester = {
    enabled: true,
    sidecarUrl: "http://sidecar/mcp",
    recordingsDir: tmpBase,
  };
  return makeWorkerCtx({ kind: "test", config, ...overrides });
}

function makeDeps(overrides?: Partial<RecordAndUploadDeps>) {
  const client = createSlackClientMock();
  client.filesUploadV2.mockResolvedValue({ ok: true, files: [] });
  const deps: RecordAndUploadDeps = {
    getSlackClient: () => client,
    findLatestRecording: vi.fn(() => join(tmpBase, "session.webm")),
    transcodeToMp4: vi.fn(async () => {}),
    reservePath: vi.fn(async (opts: { name: string }) => join(tmpBase, opts.name)),
    markUploaded: vi.fn(async () => {}),
    ...overrides,
  };
  return { deps, client };
}

describe("findLatestRecording", () => {
  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(join(tmpBase, "nested"), { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("returns null for a missing directory", () => {
    assert.equal(findLatestRecording(join(tmpBase, "nope")), null);
  });

  it("returns null when no webm exists", () => {
    writeFileSync(join(tmpBase, "notes.txt"), "hi");
    assert.equal(findLatestRecording(tmpBase), null);
  });

  it("finds the newest webm recursively", () => {
    const older = join(tmpBase, "old.webm");
    const newer = join(tmpBase, "nested", "new.webm");
    writeFileSync(older, "a");
    writeFileSync(newer, "b");
    const past = new Date(Date.now() - 60_000);
    utimesSync(older, past, past);
    assert.equal(findLatestRecording(tmpBase), newer);
  });
});

describe("buildTranscodeArgs", () => {
  it("condenses idle frames with a pace-floored mpdecimate/setpts chain", () => {
    const args = buildTranscodeArgs("/rec/in.webm", "/rec/in.mp4");
    assert.ok(args.includes("-y"));
    assert.equal(args[args.indexOf("-i") + 1], "/rec/in.webm");
    assert.equal(args[args.indexOf("-vf") + 1], "mpdecimate=max=12,setpts=N/FRAME_RATE/TB");
    assert.equal(args[args.length - 1], "/rec/in.mp4");
  });
});

describe("record_and_upload tool", () => {
  beforeEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    mkdirSync(tmpBase, { recursive: true });
    writeFileSync(join(tmpBase, "session.webm"), "video-bytes");
    writeFileSync(join(tmpBase, "session.mp4"), "mp4-bytes");
  });

  afterEach(() => {
    rmSync(tmpBase, { recursive: true, force: true });
  });

  it("transcodes then uploads the mp4 to the originating thread", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(parsed.uploaded, "slack");
    assert.equal(vi.mocked(deps.transcodeToMp4).mock.calls[0][0], join(tmpBase, "session.webm"));
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
    const upload = client.filesUploadV2.mock.calls[0][0];
    assert.equal(upload.channel_id, "C123");
    assert.equal(upload.thread_ts, "1.0");
    assert.equal(upload.title, "Login flow");
    assert.ok(upload.filename?.endsWith(".mp4"));
    assert.equal(parsed.recording, "session.webm");
  });

  it("declines a GitHub target with an explanation while still uploading to Slack", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: "github" },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.ok(String(parsed.note).includes("GitHub delivery is not available"));
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
  });

  it("rejects a video_file that escapes the recordings directory", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: "../record-upload-sibling/evil.webm", target: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(result.isError, true);
    assert.ok(parsed.error.includes("inside the recordings directory"));
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("rejects '.' (the recordings directory itself) as a video_file", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: ".", target: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, true);
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("accepts an explicit video_file nested inside the recordings directory", async () => {
    mkdirSync(join(tmpBase, "session-1"), { recursive: true });
    writeFileSync(join(tmpBase, "session-1", "run.webm"), "video-bytes");
    writeFileSync(join(tmpBase, "run.mp4"), "mp4-bytes");
    const { deps } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: "session-1/run.webm", target: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(parsed.success, true);
    assert.equal(
      vi.mocked(deps.transcodeToMp4).mock.calls[0][0],
      join(tmpBase, "session-1", "run.webm"),
    );
    assert.equal(parsed.recording, join("session-1", "run.webm"));
  });

  it("errors as a configuration problem when no recording exists on the volume", async () => {
    const { deps, client } = makeDeps({ findLatestRecording: vi.fn(() => null) });
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(result.isError, true);
    assert.ok(parsed.error.includes("Configuration error"));
    assert.ok(parsed.error.includes(tmpBase));
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("uploads nothing when the transcode fails", async () => {
    const { deps, client } = makeDeps({
      transcodeToMp4: vi.fn(async () => {
        throw new Error("ffmpeg exploded");
      }),
    });
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(result.isError, true);
    assert.ok(parsed.error.includes("transcode failed"));
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("narrates a Slack upload failure without claiming delivery", async () => {
    const { deps, client } = makeDeps();
    client.filesUploadV2.mockRejectedValue(new Error("upload_error"));
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(result.isError, true);
    assert.ok(parsed.error.includes("NOT delivered"));
  });

  it("reserves a tester-owned mp4 path and transcodes + uploads to it", async () => {
    const reserved = join(tmpBase, "session.mp4");
    const { deps, client } = makeDeps({ reservePath: vi.fn(async () => reserved) });
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    assert.equal(parseToolResult(result).success, true);
    expect(deps.reservePath).toHaveBeenCalledWith({
      root: "recordings",
      owner: "tester",
      name: "session.mp4",
    });
    expect(deps.transcodeToMp4).toHaveBeenCalledWith(join(tmpBase, "session.webm"), reserved);
    expect(deps.markUploaded).toHaveBeenCalledWith(reserved, expect.anything());
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
  });

  it("errors without transcoding when the output path cannot be reserved", async () => {
    const { deps, client } = makeDeps({
      reservePath: vi.fn(async () => {
        throw new Error("ledger locked");
      }),
    });
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    const parsed = parseToolResult(result);
    assert.equal(result.isError, true);
    assert.ok(parsed.error.includes("Could not reserve the recording output path: ledger locked"));
    expect(deps.transcodeToMp4).not.toHaveBeenCalled();
    expect(client.filesUploadV2).not.toHaveBeenCalled();
  });

  it("marks the recording uploaded with the Slack file id, permalink, channel and thread", async () => {
    const { deps, client } = makeDeps();
    client.filesUploadV2.mockResolvedValue({
      ok: true,
      files: [{ ok: true, files: [{ id: "F42", permalink: "https://slack/F42" }] }],
    });
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    assert.equal(parseToolResult(result).success, true);
    expect(deps.markUploaded).toHaveBeenCalledWith(join(tmpBase, "session.mp4"), {
      fileId: "F42",
      permalink: "https://slack/F42",
      channel: "C123",
      threadTs: "1.0",
    });
  });

  it("does not mark the recording uploaded when the Slack upload fails", async () => {
    const { deps, client } = makeDeps();
    client.filesUploadV2.mockRejectedValue(new Error("upload_error"));
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, true);
    expect(deps.markUploaded).not.toHaveBeenCalled();
  });

  it("still reports success, with a warning, when marking the upload fails", async () => {
    const error = new Error("ledger write failed");
    const { deps } = makeDeps({
      markUploaded: vi.fn(async () => {
        throw error;
      }),
    });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    assert.notEqual(result.isError, true);
    assert.equal(parseToolResult(result).success, true);
    expect(deps.markUploaded).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Failed to record uploaded recording in the managed-files ledger:",
      error,
    );
  });

  it("errors when the recordings dir is not configured", async () => {
    const config = makeWorkerConfig();
    config.tester = { enabled: true };
    const ctx = makeWorkerCtx({ kind: "test", config });
    const { deps } = makeDeps();
    const toolDef = createRecordAndUploadTool(ctx, deps);

    const result = await toolDef.handler(
      { title: "Login flow", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    assert.equal(result.isError, true);
  });

  it("requires a non-empty title", () => {
    const { deps } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);
    const schema = z.object(toolDef.inputSchema);

    assert.equal(schema.safeParse({}).success, false);
    assert.equal(schema.safeParse({ title: "" }).success, false);
    assert.equal(schema.safeParse({ title: "   " }).success, false);
  });

  it("names the uploaded clip after the branch and the title", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const result = await toolDef.handler(
      { title: "Login flow!", video_file: undefined, target: undefined },
      { sessionId: "t" },
    );

    assert.equal(parseToolResult(result).file, "test-clack-fix-my-branch-login-flow.mp4");
    assert.equal(
      client.filesUploadV2.mock.calls[0][0].filename,
      "test-clack-fix-my-branch-login-flow.mp4",
    );
  });

  it("refuses a recording already delivered in this run", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);
    const args = { title: "Login flow", video_file: undefined, target: undefined };

    await toolDef.handler(args, { sessionId: "t" });
    const second = await toolDef.handler(args, { sessionId: "t" });

    assert.equal(second.isError, true);
    assert.ok(parseToolResult(second).error.includes("already delivered"));
    expect(deps.transcodeToMp4).toHaveBeenCalledTimes(1);
    expect(deps.reservePath).toHaveBeenCalledTimes(1);
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
  });

  it("refuses an overlapping call for a recording that is still being delivered", async () => {
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);
    const args = { title: "Login flow", video_file: undefined, target: undefined };

    const [first, second] = await Promise.all([
      toolDef.handler(args, { sessionId: "t" }),
      toolDef.handler(args, { sessionId: "t" }),
    ]);

    assert.equal(parseToolResult(first).success, true);
    assert.equal(second.isError, true);
    expect(client.filesUploadV2).toHaveBeenCalledTimes(1);
  });

  it("allows retrying a recording whose transcode failed", async () => {
    const transcodeToMp4 = vi.fn<RecordAndUploadDeps["transcodeToMp4"]>(async () => {});
    transcodeToMp4.mockRejectedValueOnce(new Error("ffmpeg exited 1"));
    const { deps, client } = makeDeps({ transcodeToMp4 });
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);
    const args = { title: "Login flow", video_file: undefined, target: undefined };

    const first = await toolDef.handler(args, { sessionId: "t" });
    const second = await toolDef.handler(args, { sessionId: "t" });

    assert.equal(first.isError, true);
    assert.equal(parseToolResult(second).success, true);
    assert.equal(
      client.filesUploadV2.mock.calls[0][0].filename,
      "test-clack-fix-my-branch-login-flow.mp4",
    );
  });

  it("gives clips with the same title on different recordings distinct filenames", async () => {
    writeFileSync(join(tmpBase, "other.webm"), "video-bytes");
    writeFileSync(join(tmpBase, "other.mp4"), "mp4-bytes");
    const { deps, client } = makeDeps();
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);

    const first = await toolDef.handler(
      { title: "Login flow", video_file: "session.webm", target: undefined },
      { sessionId: "t" },
    );
    const second = await toolDef.handler(
      { title: "Login flow", video_file: "other.webm", target: undefined },
      { sessionId: "t" },
    );

    assert.equal(parseToolResult(first).success, true);
    assert.equal(parseToolResult(second).success, true);
    const firstName = client.filesUploadV2.mock.calls[0][0].filename;
    const secondName = client.filesUploadV2.mock.calls[1][0].filename;
    assert.notEqual(firstName, secondName);
    assert.ok(secondName?.endsWith("-2.mp4"));
  });

  it("allows retrying a recording whose upload failed", async () => {
    const { deps, client } = makeDeps();
    client.filesUploadV2.mockRejectedValueOnce(new Error("upload_error"));
    const toolDef = createRecordAndUploadTool(makeTesterCtx(), deps);
    const args = { title: "Login flow", video_file: undefined, target: undefined };

    const first = await toolDef.handler(args, { sessionId: "t" });
    const second = await toolDef.handler(args, { sessionId: "t" });

    assert.equal(first.isError, true);
    assert.equal(parseToolResult(second).success, true);
    assert.equal(
      client.filesUploadV2.mock.calls[1][0].filename,
      "test-clack-fix-my-branch-login-flow.mp4",
    );
  });
});

describe("clipFilename", () => {
  it("replaces slashes in the branch name with dashes", () => {
    assert.equal(clipFilename("feature/x", "Login", new Set()), "test-feature-x-login.mp4");
  });

  it("collapses runs of punctuation into one dash and trims the ends", () => {
    assert.equal(
      clipFilename("b", "  Case B: unknown country, button disabled!! ", new Set()),
      "test-b-case-b-unknown-country-button-disabled.mp4",
    );
  });

  it("falls back to 'clip' for an empty or symbol-only title", () => {
    assert.equal(clipFilename("b", "", new Set()), "test-b-clip.mp4");
    assert.equal(clipFilename("b", "!!! ???", new Set()), "test-b-clip.mp4");
  });

  it("caps the slug at 60 characters without a trailing dash", () => {
    const title = `${"a".repeat(59)} bcdef`;
    assert.equal(clipFilename("b", title, new Set()), `test-b-${"a".repeat(59)}.mp4`);
    assert.equal(clipFilename("b", "x".repeat(80), new Set()), `test-b-${"x".repeat(60)}.mp4`);
  });

  it("suffixes -2 then -3 when the name is taken, without mutating used", () => {
    const used = new Set(["test-b-login.mp4"]);
    assert.equal(clipFilename("b", "Login", used), "test-b-login-2.mp4");
    used.add("test-b-login-2.mp4");
    assert.equal(clipFilename("b", "Login", used), "test-b-login-3.mp4");
    assert.deepEqual([...used], ["test-b-login.mp4", "test-b-login-2.mp4"]);
  });
});
