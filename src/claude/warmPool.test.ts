import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import type { SpareProcess } from "@anthropic-ai/claude-agent-sdk";
import type { prewarmSpare, SandboxedOptions, WarmSpare } from "./query.js";
import { createWarmSpareMock } from "./testWarmSpare.js";
import { createWarmPool, REFILL_DELAY_MS, spareKey, type WarmPool } from "./warmPool.js";

type Settings = { enabled: boolean; size: number } | undefined;

const OPTIONS_A: SandboxedOptions = { tools: ["Read"], systemPrompt: "A" };
const OPTIONS_B: SandboxedOptions = { tools: ["Read"], systemPrompt: "B" };
const OPTIONS_C: SandboxedOptions = { tools: ["Read"], systemPrompt: "C" };

describe("spareKey", () => {
  it("ignores plugin order", () => {
    const one = spareKey({
      tools: [],
      systemPrompt: "S",
      plugins: [
        { type: "local", path: "/a" },
        { type: "local", path: "/b" },
      ],
    });
    const two = spareKey({
      tools: [],
      systemPrompt: "S",
      plugins: [
        { type: "local", path: "/b" },
        { type: "local", path: "/a" },
      ],
    });
    expect(one).toBe(two);
  });

  it("differs by system prompt", () => {
    expect(spareKey(OPTIONS_A)).not.toBe(spareKey(OPTIONS_B));
  });

  it.each<[string, SandboxedOptions, SandboxedOptions]>([
    ["tools", { tools: ["Read"] }, { tools: ["Read", "Grep"] }],
    [
      "permissionMode",
      { tools: [], permissionMode: "default" },
      { tools: [], permissionMode: "bypassPermissions" },
    ],
    ["executable", { tools: [], executable: "node" }, { tools: [], executable: "bun" }],
  ])("differs by %s", (_field, one, two) => {
    expect(spareKey(one)).not.toBe(spareKey(two));
  });

  it("ignores model, cwd, title and mcpServers", () => {
    const one = spareKey({
      tools: ["Read"],
      systemPrompt: "S",
      model: "opus",
      cwd: "/a",
      title: "one",
      mcpServers: { github: { type: "http", url: "https://one.test/mcp" } },
    });
    const two = spareKey({
      tools: ["Read"],
      systemPrompt: "S",
      model: "sonnet",
      cwd: "/b",
      title: "two",
      mcpServers: { other: { type: "http", url: "https://two.test/mcp" } },
    });
    expect(one).toBe(two);
  });
});

describe("createWarmPool", () => {
  let settings: ReturnType<typeof vi.fn<() => Settings>>;
  let prewarm: ReturnType<typeof vi.fn<typeof prewarmSpare>>;
  let pool: WarmPool;

  beforeEach(() => {
    vi.useFakeTimers();
    settings = vi.fn<() => Settings>().mockReturnValue({ enabled: true, size: 1 });
    prewarm = vi.fn<typeof prewarmSpare>();
    pool = createWarmPool({ settings, prewarmSpare: prewarm });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Notes a cold start for `key` and lets its delayed start and prewarm resolve. */
  async function warm(key: string, options: SandboxedOptions, spare: WarmSpare): Promise<void> {
    prewarm.mockResolvedValueOnce(spare);
    pool.noteColdStart(key, options);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);
  }

  it.each([undefined, { enabled: false, size: 1 }])("is inert when disabled (%o)", async (s) => {
    settings.mockReturnValue(s);

    pool.noteColdStart("a", OPTIONS_A);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);

    expect(pool.claim("a")).toEqual({ miss: "disabled" });
    expect(prewarm).not.toHaveBeenCalled();
  });

  it("starts a spare only after the delay, once for repeated cold starts", async () => {
    const spare = createWarmSpareMock();
    prewarm.mockResolvedValue(spare);

    pool.noteColdStart("a", OPTIONS_A);
    pool.noteColdStart("a", OPTIONS_A);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS - 1);
    expect(prewarm).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(prewarm).toHaveBeenCalledTimes(1);
    expect(prewarm).toHaveBeenCalledWith(OPTIONS_A);
  });

  it("hands the spare to a claim with its key", async () => {
    const spare = createWarmSpareMock();
    await warm("a", OPTIONS_A, spare);

    expect(pool.claim("a")).toEqual({ spare });
  });

  it("does not start another spare for a key that has one", async () => {
    await warm("a", OPTIONS_A, createWarmSpareMock());

    pool.noteColdStart("a", OPTIONS_A);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);

    expect(prewarm).toHaveBeenCalledTimes(1);
  });

  it("reports why a claim misses", async () => {
    expect(pool.claim("a")).toEqual({ miss: "no spare" });

    prewarm.mockReturnValueOnce(new Promise<never>(() => {}));
    pool.noteColdStart("a", OPTIONS_A);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);

    expect(pool.claim("a")).toEqual({ miss: "no spare" });
    expect(pool.claim("b")).toEqual({ miss: "key mismatch" });
  });

  it("refills a claimed spare after the delay", async () => {
    await warm("a", OPTIONS_A, createWarmSpareMock());
    pool.claim("a");
    prewarm.mockResolvedValueOnce(createWarmSpareMock());

    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS - 1);
    expect(prewarm).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(prewarm).toHaveBeenCalledTimes(2);
    expect(prewarm).toHaveBeenLastCalledWith(OPTIONS_A);
  });

  it("with size 1, a new key evicts the existing spare", async () => {
    const first = createWarmSpareMock();
    const second = createWarmSpareMock();
    await warm("a", OPTIONS_A, first);
    await warm("b", OPTIONS_B, second);

    expect(first.process.close).toHaveBeenCalledTimes(1);
    expect(prewarm).toHaveBeenLastCalledWith(OPTIONS_B);
    expect(pool.claim("b")).toEqual({ spare: second });
  });

  it("with size 2, keeps two keys and evicts the least recently used", async () => {
    settings.mockReturnValue({ enabled: true, size: 2 });
    const a = createWarmSpareMock();
    const b = createWarmSpareMock();
    const c = createWarmSpareMock();
    await warm("a", OPTIONS_A, a);
    await warm("b", OPTIONS_B, b);
    expect(a.process.close).not.toHaveBeenCalled();

    pool.noteColdStart("a", OPTIONS_A);
    await warm("c", OPTIONS_C, c);

    expect(b.process.close).toHaveBeenCalledTimes(1);
    expect(a.process.close).not.toHaveBeenCalled();
    expect(pool.claim("a")).toEqual({ spare: a });
    expect(pool.claim("c")).toEqual({ spare: c });
  });

  it("closes a spare that resolves after its entry was evicted", async () => {
    const late = createWarmSpareMock();
    let resolveLate: (spare: WarmSpare) => void = () => {};
    prewarm.mockReturnValueOnce(
      new Promise<WarmSpare>((resolve) => {
        resolveLate = resolve;
      }),
    );
    pool.noteColdStart("a", OPTIONS_A);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);
    await warm("b", OPTIONS_B, createWarmSpareMock());

    resolveLate(late);
    await vi.advanceTimersByTimeAsync(0);

    expect(late.process.close).toHaveBeenCalledTimes(1);
  });

  it("closes a spare that resolves after discardAll", async () => {
    const late = createWarmSpareMock();
    let resolveLate: (spare: WarmSpare) => void = () => {};
    prewarm.mockReturnValueOnce(
      new Promise<WarmSpare>((resolve) => {
        resolveLate = resolve;
      }),
    );
    pool.noteColdStart("a", OPTIONS_A);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);

    pool.discardAll();
    resolveLate(late);
    await vi.advanceTimersByTimeAsync(0);

    expect(late.process.close).toHaveBeenCalledTimes(1);
    expect(pool.claim("a")).toEqual({ miss: "no spare" });
  });

  it("drops an entry whose prewarm rejects, so a later cold start retries", async () => {
    prewarm.mockRejectedValueOnce(new Error("spawn failed"));
    pool.noteColdStart("a", OPTIONS_A);
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);
    expect(pool.claim("a")).toEqual({ miss: "no spare" });

    await warm("a", OPTIONS_A, createWarmSpareMock());

    expect(prewarm).toHaveBeenCalledTimes(2);
  });

  it("discardAll closes ready spares and cancels pending starts", async () => {
    settings.mockReturnValue({ enabled: true, size: 2 });
    await warm("a", OPTIONS_A, createWarmSpareMock());
    const other = createWarmSpareMock();
    await warm("b", OPTIONS_B, other);
    pool.claim("a");
    pool.noteColdStart("c", OPTIONS_C);

    pool.discardAll();
    await vi.advanceTimersByTimeAsync(REFILL_DELAY_MS);

    expect(other.process.close).toHaveBeenCalledTimes(1);
    expect(prewarm).toHaveBeenCalledTimes(2);
  });

  it("discardAll empties the pool even when a spare's close throws", async () => {
    const broken = createWarmSpareMock({
      close: vi.fn<SpareProcess["close"]>(() => {
        throw new Error("close failed");
      }),
    });
    const other = createWarmSpareMock();
    settings.mockReturnValue({ enabled: true, size: 2 });
    await warm("a", OPTIONS_A, broken);
    await warm("b", OPTIONS_B, other);

    expect(() => pool.discardAll()).not.toThrow();

    expect(broken.process.close).toHaveBeenCalledTimes(1);
    expect(other.process.close).toHaveBeenCalledTimes(1);
    expect(pool.claim("a")).toEqual({ miss: "no spare" });
    expect(pool.claim("b")).toEqual({ miss: "no spare" });
  });
});
