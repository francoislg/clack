import { describe, it, expect, vi, beforeEach } from "vitest";
import { parseToolResult } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import type { AccessGrant } from "../../accessGrants.js";
import type { LoadedPlugins } from "../../plugins-core/registry.js";
import type { TurnConnectionAccess } from "../pluginConnectionGate.js";
import { stub } from "../../testStubs.js";
import {
  createUnshareConnectionResourceTool,
  shouldRegisterUnshareTool,
  type UnshareConnectionResourceDeps,
} from "./unshareConnectionResource.js";

const DOC_URL = "https://docs.google.com/document/d/DOC1/edit";

function docGrant(id: string, grantedBy: string): AccessGrant {
  return {
    kind: "connectionResource",
    feature: "google:docs",
    id,
    grantedBy,
    grantedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeCtx(
  connectionUserId: string | null,
  accessGrants: AccessGrant[],
  requesterId: string | null = connectionUserId,
): QueryToolContext {
  return stub<QueryToolContext>({
    session: { sessionId: "sess-1", accessGrants },
    connectionAccess: stub<TurnConnectionAccess>({ requesterId, connectionUserId }),
  });
}

function docPlugins(): LoadedPlugins {
  return stub<LoadedPlugins>({
    results: [
      {
        name: "google",
        tools: [
          {
            name: "read_doc",
            requiresConnection: {
              provider: "google",
              feature: "google:docs",
              shareInThread: {
                resourceArg: "doc",
                resourceId: (value: string) => /\/d\/([^/]+)/.exec(value)?.[1] ?? null,
              },
            },
          },
          { name: "search_drive" },
        ],
      },
    ],
  });
}

describe("unshare_connection_resource", () => {
  let deps: {
    getLoadedPlugins: ReturnType<typeof vi.fn<UnshareConnectionResourceDeps["getLoadedPlugins"]>>;
    removeSessionConnectionGrant: ReturnType<
      typeof vi.fn<UnshareConnectionResourceDeps["removeSessionConnectionGrant"]>
    >;
  };

  beforeEach(() => {
    deps = {
      getLoadedPlugins: vi.fn<UnshareConnectionResourceDeps["getLoadedPlugins"]>(),
      removeSessionConnectionGrant:
        vi.fn<UnshareConnectionResourceDeps["removeSessionConnectionGrant"]>(),
    };
    deps.getLoadedPlugins.mockReturnValue(docPlugins());
  });

  it("removes the grantor's grant when given the resource's URL", async () => {
    deps.removeSessionConnectionGrant.mockResolvedValue("removed");
    const ctx = makeCtx("UGRANT", [docGrant("DOC1", "UGRANT")]);

    const result = await createUnshareConnectionResourceTool(ctx, deps).handler(
      { resource: DOC_URL },
      {},
    );

    expect(deps.removeSessionConnectionGrant).toHaveBeenCalledWith(
      "sess-1",
      "google:docs",
      "DOC1",
      "UGRANT",
    );
    expect(result.isError).toBeFalsy();
    expect(parseToolResult(result)).toEqual({
      unshared: [{ feature: "google:docs", id: "DOC1" }],
    });
  });

  it("refuses someone other than the grantor", async () => {
    deps.removeSessionConnectionGrant.mockResolvedValue("not_grantor");
    const ctx = makeCtx("UOTHER", [docGrant("DOC1", "UGRANT")]);

    const result = await createUnshareConnectionResourceTool(ctx, deps).handler(
      { resource: DOC_URL },
      {},
    );

    expect(deps.removeSessionConnectionGrant).toHaveBeenCalledTimes(1);
    expect(deps.removeSessionConnectionGrant).toHaveBeenCalledWith(
      "sess-1",
      "google:docs",
      "DOC1",
      "UOTHER",
    );
    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(
      "Only the person who shared this resource can stop sharing it.",
    );
  });

  it("lists the shared resources when nothing matches", async () => {
    const ctx = makeCtx("UGRANT", [docGrant("DOC1", "UGRANT")]);

    const result = await createUnshareConnectionResourceTool(ctx, deps).handler(
      { resource: "https://docs.google.com/document/d/DOC9/edit" },
      {},
    );

    expect(deps.removeSessionConnectionGrant).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(parseToolResult(result).error).toBe(
      "No resource shared in this thread matches that. Shared here: google:docs DOC1.",
    );
  });

  it("acts as the connection user, not the acting requester, on a scheduled run", async () => {
    deps.removeSessionConnectionGrant.mockResolvedValue("removed");
    const ctx = makeCtx("UGRANT", [docGrant("DOC1", "UGRANT")], "UCLICKER");

    const result = await createUnshareConnectionResourceTool(ctx, deps).handler(
      { resource: DOC_URL },
      {},
    );

    expect(deps.removeSessionConnectionGrant).toHaveBeenCalledWith(
      "sess-1",
      "google:docs",
      "DOC1",
      "UGRANT",
    );
    expect(result.isError).toBeFalsy();
  });

  it("errors when the turn has no requester", async () => {
    const ctx = makeCtx(null, [docGrant("DOC1", "UGRANT")]);

    const result = await createUnshareConnectionResourceTool(ctx, deps).handler(
      { resource: DOC_URL },
      {},
    );

    expect(deps.removeSessionConnectionGrant).not.toHaveBeenCalled();
    expect(parseToolResult(result).error).toBe(
      "This turn has no requesting user, so nothing can be unshared.",
    );
  });
});

describe("shouldRegisterUnshareTool", () => {
  it("is true for the grantor of a connection resource", () => {
    expect(shouldRegisterUnshareTool(makeCtx("UGRANT", [docGrant("DOC1", "UGRANT")]))).toBe(true);
  });

  it("follows the connection user, not the acting requester", () => {
    expect(
      shouldRegisterUnshareTool(makeCtx("UGRANT", [docGrant("DOC1", "UGRANT")], "UCLICKER")),
    ).toBe(true);
    expect(
      shouldRegisterUnshareTool(makeCtx("UCLICKER", [docGrant("DOC1", "UGRANT")], "UGRANT")),
    ).toBe(false);
  });

  it("is false when the requester granted nothing", () => {
    expect(shouldRegisterUnshareTool(makeCtx("UOTHER", [docGrant("DOC1", "UGRANT")]))).toBe(false);
  });

  it("is false when the turn has no requester", () => {
    expect(shouldRegisterUnshareTool(makeCtx(null, [docGrant("DOC1", "UGRANT")]))).toBe(false);
  });
});
