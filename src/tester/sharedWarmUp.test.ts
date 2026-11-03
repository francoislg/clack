import { describe, it, expect, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { warmUpSharedServices, type WarmUpDeps } from "./sharedWarmUp.js";
import type { SharedTesterServiceSpec } from "./servicesConfig.js";
import type { TesterConfig } from "../config.js";
import { logger } from "../logger.js";

vi.mock("../logger.js", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const TESTER: TesterConfig = { enabled: true, dockerProxyUrl: "http://proxy:2375" };
const MYSQL: SharedTesterServiceSpec = {
  name: "mysql",
  image: "mysql:8",
  memoryMb: 384,
  port: 3306,
  slotIsolation: "mysql",
};
const REDIS: SharedTesterServiceSpec = {
  name: "redis",
  image: "redis:7",
  memoryMb: 64,
  port: 6379,
  slotIsolation: "redis",
};

let deps: {
  loadSharedTesterServices: ReturnType<typeof vi.fn<WarmUpDeps["loadSharedTesterServices"]>>;
  ensureSharedServices: ReturnType<typeof vi.fn<WarmUpDeps["ensureSharedServices"]>>;
  activeRunCount: ReturnType<typeof vi.fn<WarmUpDeps["activeRunCount"]>>;
  slotCap: ReturnType<typeof vi.fn<WarmUpDeps["slotCap"]>>;
};

beforeEach(() => {
  deps = {
    loadSharedTesterServices: vi.fn<WarmUpDeps["loadSharedTesterServices"]>(),
    ensureSharedServices: vi.fn<WarmUpDeps["ensureSharedServices"]>(),
    activeRunCount: vi.fn<WarmUpDeps["activeRunCount"]>(),
    slotCap: vi.fn<WarmUpDeps["slotCap"]>(),
  };
});

describe("warmUpSharedServices", () => {
  it.each<[string, TesterConfig | undefined]>([
    ["undefined", undefined],
    ["disabled", { ...TESTER, enabled: false }],
    ["missing dockerProxyUrl", { enabled: true }],
  ])("does nothing when the tester is %s", async (_label, tester) => {
    await warmUpSharedServices(tester, deps);
    expect(deps.loadSharedTesterServices).not.toHaveBeenCalled();
    expect(deps.ensureSharedServices).not.toHaveBeenCalled();
  });

  it("logs a load failure and ensures nothing", async () => {
    deps.loadSharedTesterServices.mockReturnValue({ ok: false, error: "bad json" });
    await warmUpSharedServices(TESTER, deps);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("bad json"));
    expect(deps.ensureSharedServices).not.toHaveBeenCalled();
  });

  it("ensures nothing when no shared services are declared", async () => {
    deps.loadSharedTesterServices.mockReturnValue({ ok: true, services: [] });
    await warmUpSharedServices(TESTER, deps);
    expect(deps.ensureSharedServices).not.toHaveBeenCalled();
  });

  it("ensures one instance per slot 1..cap with a canRecreate tied to active runs", async () => {
    deps.loadSharedTesterServices.mockReturnValue({ ok: true, services: [MYSQL, REDIS] });
    deps.slotCap.mockReturnValue(2);
    deps.ensureSharedServices.mockResolvedValue([
      { name: "mysql", host: "clack-svc-shared-mysql", port: 3306, image: "mysql:8", tmpfs: false },
    ]);
    await warmUpSharedServices(TESTER, deps);

    expect(deps.ensureSharedServices).toHaveBeenCalledWith({
      instances: [{ spec: MYSQL }, { spec: REDIS, slot: 1 }, { spec: REDIS, slot: 2 }],
      declared: [MYSQL, REDIS],
      tester: TESTER,
      canRecreate: expect.any(Function),
    });
    const { canRecreate } = deps.ensureSharedServices.mock.calls[0][0];
    deps.activeRunCount.mockReturnValue(0);
    assert.equal(canRecreate(), true);
    deps.activeRunCount.mockReturnValue(1);
    assert.equal(canRecreate(), false);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining("clack-svc-shared-mysql"));
  });

  it("logs an ensure failure without throwing", async () => {
    deps.loadSharedTesterServices.mockReturnValue({ ok: true, services: [MYSQL] });
    deps.slotCap.mockReturnValue(1);
    deps.ensureSharedServices.mockRejectedValue(new Error("launcher down"));
    await assert.doesNotReject(warmUpSharedServices(TESTER, deps));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("launcher down"));
  });
});
