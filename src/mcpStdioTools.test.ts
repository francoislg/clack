import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stub } from "./testStubs.js";
import { ExactEnvStdioTransport, type SpawnStdioChild } from "./mcpStdioTools.js";

type StdioChild = ReturnType<SpawnStdioChild>;

const CLOSE_WAIT_MS = 2_000;

interface FakeChild {
  child: StdioChild;
  emitter: EventEmitter;
  kill: ReturnType<typeof vi.fn<StdioChild["kill"]>>;
}

function makeFakeChild(): FakeChild {
  const emitter = new EventEmitter();
  const kill = vi.fn<StdioChild["kill"]>(() => true);
  const child = stub<StdioChild>(
    Object.assign(emitter, {
      pid: 1234,
      kill,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }),
  );
  return { child, emitter, kill };
}

describe("ExactEnvStdioTransport.close", () => {
  let fake: FakeChild;
  let spawnChild: ReturnType<typeof vi.fn<SpawnStdioChild>>;

  beforeEach(() => {
    vi.useFakeTimers();
    fake = makeFakeChild();
    spawnChild = vi.fn<SpawnStdioChild>(() => fake.child);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function startTransport(): Promise<ExactEnvStdioTransport> {
    const transport = new ExactEnvStdioTransport(
      { command: "server" },
      { PATH: "/bin" },
      spawnChild,
    );
    const started = transport.start();
    fake.emitter.emit("spawn");
    await started;
    return transport;
  }

  it("sends SIGKILL when the child has not exited within the close wait, then settles", async () => {
    const transport = await startTransport();

    let settled = false;
    const closed = transport.close().then(() => {
      settled = true;
    });

    expect(fake.kill.mock.calls).toEqual([[]]);
    await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS - 1);
    expect(fake.kill).toHaveBeenCalledOnce();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await closed;
    expect(fake.kill.mock.calls).toEqual([[], ["SIGKILL"]]);
    expect(settled).toBe(true);
  });

  it("does not send SIGKILL when the child exits after the first kill", async () => {
    const transport = await startTransport();

    const closed = transport.close();
    fake.emitter.emit("exit", 0);
    await closed;
    await vi.advanceTimersByTimeAsync(CLOSE_WAIT_MS);

    expect(fake.kill.mock.calls).toEqual([[]]);
  });
});
