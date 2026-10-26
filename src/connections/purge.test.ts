import { describe, expect, it, vi } from "vitest";
import { stub } from "../testStubs.js";
import { revokeDeletedMembersConnections, type PurgeConnectionsDeps } from "./purge.js";
import type { ConnectionGrant } from "./store.js";

function grant(userId: string, provider: string): ConnectionGrant {
  return stub<ConnectionGrant>({ userId, provider });
}

describe("revokeDeletedMembersConnections", () => {
  it("revokes every connection of each deactivated member", async () => {
    const grants: Record<string, ConnectionGrant[]> = {
      U1: [grant("U1", "google"), grant("U1", "github")],
      U2: [grant("U2", "google")],
    };
    const deps = {
      listConnections: vi.fn<PurgeConnectionsDeps["listConnections"]>(
        async (userId) => grants[userId] ?? [],
      ),
      revokeConnection: vi.fn<PurgeConnectionsDeps["revokeConnection"]>(async () => {}),
      purgePrivateConversations: vi.fn<PurgeConnectionsDeps["purgePrivateConversations"]>(
        async () => 0,
      ),
    };

    await revokeDeletedMembersConnections(["U1", "U2", "U3"], deps);

    expect(deps.listConnections.mock.calls).toEqual([["U1"], ["U2"], ["U3"]]);
    expect(deps.revokeConnection.mock.calls).toEqual([
      ["U1", "google"],
      ["U1", "github"],
      ["U2", "google"],
    ]);
    expect(deps.purgePrivateConversations.mock.calls).toEqual([["U1"], ["U2"], ["U3"]]);
    expect(deps.revokeConnection.mock.invocationCallOrder[1]).toBeLessThan(
      deps.purgePrivateConversations.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("revokes a member's other connections when one revoke fails", async () => {
    const deps = {
      listConnections: vi.fn<PurgeConnectionsDeps["listConnections"]>(async () => [
        grant("U1", "google"),
        grant("U1", "github"),
      ]),
      revokeConnection: vi
        .fn<PurgeConnectionsDeps["revokeConnection"]>()
        .mockRejectedValueOnce(new Error("store frozen"))
        .mockResolvedValue(undefined),
      purgePrivateConversations: vi.fn<PurgeConnectionsDeps["purgePrivateConversations"]>(
        async () => 0,
      ),
    };

    await revokeDeletedMembersConnections(["U1"], deps);

    expect(deps.revokeConnection.mock.calls).toEqual([
      ["U1", "google"],
      ["U1", "github"],
    ]);
  });

  it("keeps going past a member whose purge fails", async () => {
    const deps = {
      listConnections: vi.fn<PurgeConnectionsDeps["listConnections"]>(async (userId) => [
        grant(userId, "google"),
      ]),
      revokeConnection: vi
        .fn<PurgeConnectionsDeps["revokeConnection"]>()
        .mockRejectedValueOnce(new Error("store frozen"))
        .mockResolvedValue(undefined),
      purgePrivateConversations: vi.fn<PurgeConnectionsDeps["purgePrivateConversations"]>(
        async () => 0,
      ),
    };

    await expect(revokeDeletedMembersConnections(["U1", "U2"], deps)).resolves.toBeUndefined();

    expect(deps.revokeConnection.mock.calls).toEqual([
      ["U1", "google"],
      ["U2", "google"],
    ]);
  });

  it("keeps going past a member whose private conversation purge fails", async () => {
    const deps = {
      listConnections: vi.fn<PurgeConnectionsDeps["listConnections"]>(async (userId) => [
        grant(userId, "google"),
      ]),
      revokeConnection: vi.fn<PurgeConnectionsDeps["revokeConnection"]>(async () => {}),
      purgePrivateConversations: vi
        .fn<PurgeConnectionsDeps["purgePrivateConversations"]>()
        .mockRejectedValueOnce(new Error("disk gone"))
        .mockResolvedValue(0),
    };

    await expect(revokeDeletedMembersConnections(["U1", "U2"], deps)).resolves.toBeUndefined();

    expect(deps.revokeConnection.mock.calls).toEqual([
      ["U1", "google"],
      ["U2", "google"],
    ]);
    expect(deps.purgePrivateConversations.mock.calls).toEqual([["U1"], ["U2"]]);
  });
});
