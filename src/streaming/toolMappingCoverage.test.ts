import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { getConnectionMcpServers, type ConnectionMcpServer } from "../mcp.js";
import type { OwnerNoticeDeps } from "../slack/ownerDm.js";
import { stub } from "../testStubs.js";
import {
  loadServerOverrides,
  loadToolMappings,
  type ResolvedToolMapping,
} from "./toolMappingLoader.js";
import {
  checkConnectionToolMappings,
  resetToolMappingCoverageForTesting,
} from "./toolMappingCoverage.js";

vi.mock("../mcp.js");
vi.mock("./toolMappingLoader.js");
vi.mock("../logger.js");

const acmeAdmin: ConnectionMcpServer = {
  feature: "acme:admin",
  config: { type: "http", url: "https://mcp.acme.example/admin" },
  redactResults: true,
};

const mapping = stub<ResolvedToolMapping>({});

describe("checkConnectionToolMappings", () => {
  let deps: {
    queueOwnerNotice: Mock<OwnerNoticeDeps["queueOwnerNotice"]>;
    flushOwnerNotices: Mock<OwnerNoticeDeps["flushOwnerNotices"]>;
  };

  beforeEach(() => {
    resetToolMappingCoverageForTesting();
    deps = {
      queueOwnerNotice: vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>(),
      flushOwnerNotices: vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>(async () => {}),
    };
    vi.mocked(getConnectionMcpServers).mockReturnValue({ "acme-admin": acmeAdmin });
    vi.mocked(loadServerOverrides).mockReturnValue(new Map());
    vi.mocked(loadToolMappings).mockReturnValue(new Map());
  });

  it("queues an owner notice for an unmapped server and flushes", async () => {
    await checkConnectionToolMappings(deps);

    expect(deps.queueOwnerNotice).toHaveBeenCalledWith(
      expect.objectContaining({ titleKey: "tool_mapping.unmapped.dm_title" }),
      { server: "acme-admin", connection: "acme:admin" },
      "acme-admin",
    );
    expect(deps.flushOwnerNotices).toHaveBeenCalledTimes(1);
  });

  it("queues nothing and does not flush for a mapped server", async () => {
    vi.mocked(loadToolMappings).mockReturnValue(new Map([["acme-admin", mapping]]));

    await checkConnectionToolMappings(deps);

    expect(deps.queueOwnerNotice).not.toHaveBeenCalled();
    expect(deps.flushOwnerNotices).not.toHaveBeenCalled();
  });

  it("does not report a still-unmapped server twice", async () => {
    await checkConnectionToolMappings(deps);
    deps.queueOwnerNotice.mockClear();
    deps.flushOwnerNotices.mockClear();

    await checkConnectionToolMappings(deps);

    expect(deps.queueOwnerNotice).not.toHaveBeenCalled();
    expect(deps.flushOwnerNotices).not.toHaveBeenCalled();
  });

  it("reports a server again once it was mapped and becomes unmapped", async () => {
    await checkConnectionToolMappings(deps);
    vi.mocked(loadToolMappings).mockReturnValue(new Map([["acme-admin", mapping]]));
    await checkConnectionToolMappings(deps);
    vi.mocked(loadToolMappings).mockReturnValue(new Map());

    await checkConnectionToolMappings(deps);

    expect(deps.queueOwnerNotice).toHaveBeenCalledTimes(2);
    expect(deps.queueOwnerNotice).toHaveBeenLastCalledWith(
      expect.anything(),
      { server: "acme-admin", connection: "acme:admin" },
      "acme-admin",
    );
  });

  it("reports a server again once it was removed and comes back unmapped", async () => {
    await checkConnectionToolMappings(deps);
    vi.mocked(getConnectionMcpServers).mockReturnValue({});
    await checkConnectionToolMappings(deps);
    vi.mocked(getConnectionMcpServers).mockReturnValue({ "acme-admin": acmeAdmin });

    await checkConnectionToolMappings(deps);

    expect(deps.queueOwnerNotice).toHaveBeenCalledTimes(2);
  });

  it("does not report a server whose toolMapping override points at a mapped key", async () => {
    vi.mocked(loadServerOverrides).mockReturnValue(
      new Map([["acme-admin", { mappingName: "acme" }]]),
    );
    vi.mocked(loadToolMappings).mockReturnValue(new Map([["acme", mapping]]));

    await checkConnectionToolMappings(deps);

    expect(deps.queueOwnerNotice).not.toHaveBeenCalled();
  });

  it("does not reject when listing the servers throws", async () => {
    vi.mocked(getConnectionMcpServers).mockImplementation(() => {
      throw new Error("boom");
    });

    await expect(checkConnectionToolMappings(deps)).resolves.toBeUndefined();
  });
});
