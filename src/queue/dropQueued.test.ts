import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { dropQueuedRequests, type DropQueuedDeps } from "./dropQueued.js";

vi.mock("../logger.js", () => ({ logger: { startup: vi.fn() } }));

describe("dropQueuedRequests", () => {
  let deps: {
    listQueuedWorkerRequests: Mock<DropQueuedDeps["listQueuedWorkerRequests"]>;
    cancelAllQueuedTesterRuns: Mock<DropQueuedDeps["cancelAllQueuedTesterRuns"]>;
    settleQueuedNotice: Mock<DropQueuedDeps["settleQueuedNotice"]>;
  };

  beforeEach(() => {
    deps = {
      listQueuedWorkerRequests: vi.fn<DropQueuedDeps["listQueuedWorkerRequests"]>(() => []),
      cancelAllQueuedTesterRuns: vi.fn<DropQueuedDeps["cancelAllQueuedTesterRuns"]>(() => []),
      settleQueuedNotice: vi.fn<DropQueuedDeps["settleQueuedNotice"]>(async () => {}),
    };
  });

  it("cancels queued worker requests and tester runs and marks each notice dropped", async () => {
    const cancel = vi.fn<(reason?: string, by?: string) => void>();
    deps.listQueuedWorkerRequests.mockReturnValue([{ sessionId: "w1", cancel }]);
    deps.cancelAllQueuedTesterRuns.mockReturnValue([{ sessionId: "t1" }]);

    await dropQueuedRequests(deps);

    expect(cancel).toHaveBeenCalledWith("dropped by restart");
    expect(deps.cancelAllQueuedTesterRuns).toHaveBeenCalledWith("dropped by restart");
    expect(deps.settleQueuedNotice.mock.calls).toEqual([
      ["w1", "dropped"],
      ["t1", "dropped"],
    ]);
  });

  it("does nothing when nothing is queued", async () => {
    await dropQueuedRequests(deps);
    expect(deps.settleQueuedNotice).not.toHaveBeenCalled();
  });
});
