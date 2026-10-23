import { describe, it, expect, vi } from "vitest";
import {
  addAccessGrant,
  connectionGrantsFor,
  hasSlackGrant,
  moveLegacyAccessGranted,
  readAccessGrants,
  slackGrant,
  type AccessGrant,
} from "./accessGrants.js";
import { logger } from "./logger.js";

vi.mock("./logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const doc: AccessGrant = {
  kind: "connectionResource",
  feature: "google:docs",
  id: "doc-1",
  grantedBy: "U1",
  grantedAt: "2026-10-01T00:00:00Z",
};

describe("readAccessGrants", () => {
  it("reads a legacy id list as Slack grants", () => {
    expect(readAccessGrants(["F123", "C1", "G2", "D3"])).toEqual([
      { kind: "slackFile", id: "F123" },
      { kind: "slackConversation", id: "C1" },
      { kind: "slackConversation", id: "G2" },
      { kind: "slackConversation", id: "D3" },
    ]);
  });

  it("round-trips a list of entries", () => {
    const grants: AccessGrant[] = [
      { kind: "slackConversation", id: "C1", grantedBy: "U1", grantedAt: "t" },
      { kind: "slackFile", id: "F1" },
      doc,
    ];
    expect(readAccessGrants(JSON.parse(JSON.stringify(grants)))).toEqual(grants);
  });

  it.each([
    ["x"],
    [[1, 2]],
    [{}],
    [
      [
        { kind: "slackFile", id: "F1" },
        { kind: "bogus", id: "x" },
      ],
    ],
  ])("reads malformed value %j as no grants and logs", (value) => {
    expect(readAccessGrants(value)).toEqual([]);
    expect(vi.mocked(logger.warn)).toHaveBeenCalled();
  });

  it("reads undefined and null as no grants", () => {
    expect(readAccessGrants(undefined)).toEqual([]);
    expect(readAccessGrants(null)).toEqual([]);
  });
});

describe("addAccessGrant", () => {
  it("appends a new grant", () => {
    const grants: AccessGrant[] = [{ kind: "slackConversation", id: "C1" }];
    expect(addAccessGrant(grants, { kind: "slackFile", id: "F1" })).toEqual([
      { kind: "slackConversation", id: "C1" },
      { kind: "slackFile", id: "F1" },
    ]);
  });

  it("keeps one entry per kind and id", () => {
    const grants: AccessGrant[] = [{ kind: "slackConversation", id: "C1", grantedBy: "U1" }];
    expect(
      addAccessGrant(grants, { kind: "slackConversation", id: "C1", grantedBy: "U2" }),
    ).toEqual(grants);
  });

  it("treats the same id with a different kind as distinct", () => {
    const grants: AccessGrant[] = [{ kind: "slackConversation", id: "X1" }];
    expect(addAccessGrant(grants, { kind: "slackFile", id: "X1" })).toHaveLength(2);
  });

  it("dedupes connection grants by feature and id, keeping the existing grantor", () => {
    const result = addAccessGrant([doc], { ...doc, grantedBy: "U2", grantedAt: "later" });
    expect(result).toEqual([doc]);
    expect(addAccessGrant([doc], { ...doc, feature: "google:sheets" })).toHaveLength(2);
  });

  it("replaces the existing entry when replaceGrantor returns true", () => {
    const replacement: AccessGrant = { ...doc, grantedBy: "U2", grantedAt: "later" };
    const replaceGrantor = vi.fn(() => true);
    const grants: AccessGrant[] = [{ kind: "slackFile", id: "F1" }, doc];
    expect(addAccessGrant(grants, replacement, { replaceGrantor })).toEqual([
      { kind: "slackFile", id: "F1" },
      replacement,
    ]);
    expect(replaceGrantor).toHaveBeenCalledWith(doc);
  });

  it("does not mutate the input", () => {
    const grants: AccessGrant[] = [doc];
    const snapshot = structuredClone(grants);
    addAccessGrant(grants, { kind: "slackFile", id: "F1" });
    addAccessGrant(grants, { ...doc, grantedBy: "U2" }, { replaceGrantor: () => true });
    expect(grants).toEqual(snapshot);
  });
});

describe("hasSlackGrant", () => {
  it("matches Slack grants by kind and id, ignoring connection grants", () => {
    const grants: AccessGrant[] = [
      { kind: "slackConversation", id: "C1" },
      { ...doc, id: "F9" },
    ];
    expect(hasSlackGrant(grants, "slackConversation", "C1")).toBe(true);
    expect(hasSlackGrant(grants, "slackFile", "C1")).toBe(false);
    expect(hasSlackGrant(grants, "slackFile", "F9")).toBe(false);
  });
});

describe("connectionGrantsFor", () => {
  it("returns the connection grants of one feature", () => {
    const other: AccessGrant = { ...doc, feature: "google:sheets", id: "s1" };
    const grants: AccessGrant[] = [{ kind: "slackFile", id: "doc-1" }, doc, other];
    expect(connectionGrantsFor(grants, "google:docs")).toEqual([doc]);
  });
});

describe("slackGrant", () => {
  it("records the kind, id and grantor, stamped now", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-01T12:00:00.000Z"));
    try {
      expect(slackGrant("slackFile", "F1", "U1")).toEqual({
        kind: "slackFile",
        id: "F1",
        grantedBy: "U1",
        grantedAt: "2026-03-01T12:00:00.000Z",
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("moveLegacyAccessGranted", () => {
  it("moves the legacy list onto accessGrants and drops the legacy key", () => {
    expect(moveLegacyAccessGranted({ id: "j1", accessGranted: ["C1"] })).toEqual({
      id: "j1",
      accessGrants: ["C1"],
    });
  });

  it("keeps an existing accessGrants and drops the legacy key", () => {
    const grants = [{ kind: "slackConversation", id: "C2" }];
    expect(
      moveLegacyAccessGranted({ id: "j1", accessGrants: grants, accessGranted: ["C1"] }),
    ).toEqual({ id: "j1", accessGrants: grants });
  });

  it("does not mutate the input", () => {
    const input = { id: "j1", accessGranted: ["C1"] };
    const output = moveLegacyAccessGranted(input);
    expect(output).not.toBe(input);
    expect(input).toEqual({ id: "j1", accessGranted: ["C1"] });
  });

  it("returns a record without the legacy key as-is", () => {
    const input = { id: "j1" };
    expect(moveLegacyAccessGranted(input)).toBe(input);
  });

  it("passes non-objects through unchanged", () => {
    expect(moveLegacyAccessGranted(null)).toBeNull();
    expect(moveLegacyAccessGranted("x")).toBe("x");
    expect(moveLegacyAccessGranted(undefined)).toBeUndefined();
  });
});
