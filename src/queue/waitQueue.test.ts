import { afterEach, describe, expect, it, vi } from "vitest";
import { WaitQueue } from "./waitQueue.js";
import { Cancelled } from "../workers/errors.js";

interface Meta {
  repo: string;
  branch: string;
  sessionId: string;
  resumeRemoteBranch?: boolean;
}

function makeQueue(): WaitQueue<Meta, string> {
  return new WaitQueue<Meta, string>((m) => m.repo);
}

/**
 * Enqueue an entry the test never settles itself. Its awaiter is observed so a later
 * cancel does not surface as an unhandled rejection; the settled outcome is returned.
 */
function park(q: WaitQueue<Meta, string>, meta: Meta): Promise<string | Error> {
  return q.enqueue(meta).then(
    (value) => value,
    (err: Error) => err,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WaitQueue depth and list", () => {
  it("starts empty", () => {
    const q = makeQueue();
    expect(q.depth()).toBe(0);
    expect(q.depth("repo-a")).toBe(0);
    expect(q.list()).toEqual([]);
    expect(q.list("repo-a")).toEqual([]);
  });

  it("filters depth and list by key, in enqueue order", () => {
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "a1", sessionId: "s1" });
    park(q, { repo: "repo-b", branch: "b1", sessionId: "s2" });
    park(q, { repo: "repo-a", branch: "a2", sessionId: "s3" });

    expect(q.depth()).toBe(3);
    expect(q.depth("repo-a")).toBe(2);
    expect(q.depth("repo-b")).toBe(1);
    expect(q.depth("repo-c")).toBe(0);
    expect(q.list().map((e) => e.branch)).toEqual(["a1", "b1", "a2"]);
    expect(q.list("repo-a").map((e) => e.branch)).toEqual(["a1", "a2"]);
  });

  it("keeps the request's own fields on the entry", () => {
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "feat/1", sessionId: "s1", resumeRemoteBranch: true });
    expect(q.list()[0]).toMatchObject({
      repo: "repo-a",
      branch: "feat/1",
      sessionId: "s1",
      resumeRemoteBranch: true,
    });
  });

  it("stamps enqueuedAt with the current time", () => {
    vi.useFakeTimers();
    const now = new Date("2026-01-02T03:04:05Z");
    vi.setSystemTime(now);
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "x", sessionId: "s1" });
    expect(q.list()[0]!.enqueuedAt).toEqual(now);
  });
});

describe("WaitQueue takeFirst", () => {
  it("returns null when nothing matches", () => {
    const q = makeQueue();
    expect(q.takeFirst("repo-a")).toBeNull();
    expect(q.takeFirst()).toBeNull();
  });

  it("takes entries FIFO within a key without touching other keys", () => {
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "first", sessionId: "s1" });
    park(q, { repo: "repo-b", branch: "other", sessionId: "s2" });
    park(q, { repo: "repo-a", branch: "second", sessionId: "s3" });

    expect(q.takeFirst("repo-a")?.branch).toBe("first");
    expect(q.takeFirst("repo-a")?.branch).toBe("second");
    expect(q.takeFirst("repo-a")).toBeNull();
    expect(q.depth("repo-b")).toBe(1);
  });

  it("takes the overall head when no key is given", () => {
    const q = makeQueue();
    park(q, { repo: "repo-b", branch: "b1", sessionId: "s1" });
    park(q, { repo: "repo-a", branch: "a1", sessionId: "s2" });
    expect(q.takeFirst()?.branch).toBe("b1");
  });

  it("skips entries the predicate rejects", () => {
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "skip", sessionId: "s1" });
    park(q, { repo: "repo-a", branch: "take", sessionId: "s2" });

    expect(q.takeFirst("repo-a", (e) => e.branch !== "skip")?.branch).toBe("take");
    expect(q.list("repo-a").map((e) => e.branch)).toEqual(["skip"]);
  });

  it("does not settle the taken entry; resolving it resolves the awaiter", async () => {
    const q = makeQueue();
    const pending = q.enqueue({ repo: "repo-a", branch: "x", sessionId: "s1" });
    q.takeFirst("repo-a")!.resolve("worker-1");
    await expect(pending).resolves.toBe("worker-1");
  });

  it("rejecting a taken entry rejects the awaiter", async () => {
    const q = makeQueue();
    const pending = q.enqueue({ repo: "repo-a", branch: "x", sessionId: "s1" });
    q.takeFirst("repo-a")!.reject(new Cancelled("user-stop"));
    await expect(pending).rejects.toThrow(Cancelled);
    await expect(pending).rejects.toThrow("user-stop");
  });
});

describe("WaitQueue cancel", () => {
  it("removes a queued entry and rejects its awaiter with Cancelled", async () => {
    const q = makeQueue();
    const pending = q.enqueue({ repo: "repo-a", branch: "x", sessionId: "s1" });
    q.list("repo-a")[0]!.cancel("user-stop");

    expect(q.depth("repo-a")).toBe(0);
    await expect(pending).rejects.toBeInstanceOf(Cancelled);
    await expect(pending).rejects.toThrow("user-stop");
  });

  it("carries the reason and the canceller on the Cancelled error", async () => {
    const q = makeQueue();
    const outcome = park(q, { repo: "repo-a", branch: "x", sessionId: "s1" });
    q.list("repo-a")[0]!.cancel("reason", "U9");

    const err = await outcome;
    expect(err).toBeInstanceOf(Cancelled);
    expect(err).toMatchObject({ reason: "reason", by: "U9" });
  });

  it("is a no-op once the entry was taken", async () => {
    const q = makeQueue();
    const pending = q.enqueue({ repo: "repo-a", branch: "x", sessionId: "s1" });
    park(q, { repo: "repo-a", branch: "y", sessionId: "s2" });
    const entry = q.takeFirst("repo-a")!;

    expect(() => entry.cancel()).not.toThrow();
    expect(q.depth("repo-a")).toBe(1);
    entry.resolve("worker-1");
    await expect(pending).resolves.toBe("worker-1");
  });

  it("preserves the order of the remaining entries", async () => {
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "a", sessionId: "s1" });
    const middle = q.enqueue({ repo: "repo-a", branch: "b", sessionId: "s2" });
    park(q, { repo: "repo-a", branch: "c", sessionId: "s3" });

    q.list("repo-a")[1]!.cancel();

    await expect(middle).rejects.toBeInstanceOf(Cancelled);
    expect(q.takeFirst("repo-a")?.branch).toBe("a");
    expect(q.takeFirst("repo-a")?.branch).toBe("c");
  });
});

describe("WaitQueue findBySession and position", () => {
  it("returns null for a session that is not queued", () => {
    const q = makeQueue();
    expect(q.findBySession("missing")).toBeNull();
    expect(q.position("missing")).toBeNull();
  });

  it("finds an entry across keys", () => {
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "x", sessionId: "s-target" });
    park(q, { repo: "repo-b", branch: "y", sessionId: "s-other" });
    expect(q.findBySession("s-target")?.repo).toBe("repo-a");
  });

  it("reports the 1-based position among entries with the same key", () => {
    const q = makeQueue();
    park(q, { repo: "repo-a", branch: "a1", sessionId: "s1" });
    park(q, { repo: "repo-b", branch: "b1", sessionId: "s2" });
    park(q, { repo: "repo-a", branch: "a2", sessionId: "s3" });
    park(q, { repo: "repo-b", branch: "b2", sessionId: "s4" });

    expect(q.position("s1")).toBe(1);
    expect(q.position("s3")).toBe(2);
    expect(q.position("s2")).toBe(1);
    expect(q.position("s4")).toBe(2);
  });
});

describe("WaitQueue cancelAll", () => {
  it("rejects every awaiter with Cancelled, returns the entries and empties the queue", async () => {
    const q = makeQueue();
    const p1 = q.enqueue({ repo: "repo-a", branch: "a", sessionId: "s1" });
    const p2 = q.enqueue({ repo: "repo-b", branch: "b", sessionId: "s2" });

    const removed = q.cancelAll("shutdown");

    expect(removed.map((e) => e.sessionId)).toEqual(["s1", "s2"]);
    expect(q.depth()).toBe(0);
    await expect(p1).rejects.toBeInstanceOf(Cancelled);
    await expect(p2).rejects.toThrow("shutdown");
  });

  it("makes a later cancel on a removed entry a no-op", async () => {
    const q = makeQueue();
    const outcome = park(q, { repo: "repo-a", branch: "a", sessionId: "s1" });
    const [entry] = q.cancelAll();
    expect(() => entry!.cancel()).not.toThrow();
    await expect(outcome).resolves.toBeInstanceOf(Cancelled);
  });
});
