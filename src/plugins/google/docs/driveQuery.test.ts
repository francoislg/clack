import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as fileTypesModule from "./driveFileTypes.js";
import { buildDriveQuery, type DriveSearchArgs } from "./driveQuery.js";

const mocks = vi.hoisted(() => ({ typeClause: vi.fn<typeof fileTypesModule.typeClause>() }));

vi.mock("./driveFileTypes.js", () => ({ typeClause: mocks.typeClause }));

const TYPE_CLAUSE = "(TYPE CLAUSE)";

function queryOf(args: DriveSearchArgs) {
  const result = buildDriveQuery(args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function errorOf(args: DriveSearchArgs): string {
  const result = buildDriveQuery(args);
  if (result.ok) throw new Error("expected a refusal");
  return result.error;
}

describe("buildDriveQuery", () => {
  beforeEach(() => {
    mocks.typeClause.mockReset().mockReturnValue(TYPE_CLAUSE);
  });

  it.each<[string, DriveSearchArgs, string]>([
    ["no filter", {}, "trashed = false"],
    ["query", { query: "roadmap" }, "fullText contains 'roadmap' and trashed = false"],
    [
      "titleOnly query",
      { query: "roadmap", titleOnly: true },
      "name contains 'roadmap' and trashed = false",
    ],
    [
      "modifiedAfter",
      { modifiedAfter: "2026-01-02" },
      "modifiedTime >= '2026-01-02T00:00:00.000Z' and trashed = false",
    ],
    [
      "modifiedBefore",
      { modifiedBefore: "2026-01-02" },
      "modifiedTime < '2026-01-02T00:00:00.000Z' and trashed = false",
    ],
    [
      "createdAfter",
      { createdAfter: "2026-01-02" },
      "createdTime >= '2026-01-02T00:00:00.000Z' and trashed = false",
    ],
    [
      "createdBefore",
      { createdBefore: "2026-01-02" },
      "createdTime < '2026-01-02T00:00:00.000Z' and trashed = false",
    ],
    [
      "viewedAfter",
      { viewedAfter: "2026-01-02" },
      "viewedByMeTime >= '2026-01-02T00:00:00.000Z' and trashed = false",
    ],
    ["owner me", { owner: "me" }, "'me' in owners and trashed = false"],
    ["owner email", { owner: "a@b.co" }, "'a@b.co' in owners and trashed = false"],
    ["sharedWithMe", { sharedWithMe: true }, "sharedWithMe = true and trashed = false"],
    ["starred", { starred: true }, "starred = true and trashed = false"],
    ["folderId", { folderId: "abc_D-1" }, "'abc_D-1' in parents and trashed = false"],
    ["sharedWithMe false", { sharedWithMe: false }, "trashed = false"],
  ])("builds %s alone", (_name, args, q) => {
    expect(queryOf(args).q).toBe(q);
  });

  it("uses typeClause for the type filter", () => {
    expect(queryOf({ type: ["doc", "pdf"] }).q).toBe(`${TYPE_CLAUSE} and trashed = false`);
    expect(mocks.typeClause).toHaveBeenCalledWith(["doc", "pdf"]);
  });

  it("skips an empty type list", () => {
    expect(queryOf({ type: [] }).q).toBe("trashed = false");
    expect(mocks.typeClause).not.toHaveBeenCalled();
  });

  it("ANDs every filter in a fixed order", () => {
    expect(
      queryOf({
        folderId: "f1",
        starred: true,
        sharedWithMe: true,
        owner: "me",
        viewedAfter: "2026-01-05",
        createdBefore: "2026-01-04",
        createdAfter: "2026-01-03",
        modifiedBefore: "2026-01-02",
        modifiedAfter: "2026-01-01",
        type: ["sheet"],
        query: "plan",
      }).q,
    ).toBe(
      [
        "fullText contains 'plan'",
        TYPE_CLAUSE,
        "modifiedTime >= '2026-01-01T00:00:00.000Z'",
        "modifiedTime < '2026-01-02T00:00:00.000Z'",
        "createdTime >= '2026-01-03T00:00:00.000Z'",
        "createdTime < '2026-01-04T00:00:00.000Z'",
        "viewedByMeTime >= '2026-01-05T00:00:00.000Z'",
        "'me' in owners",
        "sharedWithMe = true",
        "starred = true",
        "'f1' in parents",
        "trashed = false",
      ].join(" and "),
    );
  });

  it("escapes quotes and backslashes in the query and owner", () => {
    expect(queryOf({ query: "it's a\\b" }).q).toBe(
      "fullText contains 'it\\'s a\\\\b' and trashed = false",
    );
    expect(queryOf({ owner: "o'n\\e@b.co" }).q).toBe(
      "'o\\'n\\\\e@b.co' in owners and trashed = false",
    );
  });

  it("normalizes an RFC 3339 date-time with an offset to UTC", () => {
    expect(queryOf({ modifiedAfter: "2026-03-01T20:30:00-04:00" }).q).toBe(
      "modifiedTime >= '2026-03-02T00:30:00.000Z' and trashed = false",
    );
  });

  it.each<[string, DriveSearchArgs, string]>([
    ["titleOnly without query", { titleOnly: true }, "titleOnly needs a query."],
    ...(
      ["modifiedAfter", "modifiedBefore", "createdAfter", "createdBefore", "viewedAfter"] as const
    ).flatMap((name): [string, DriveSearchArgs, string][] => [
      [
        `${name} not a date`,
        { [name]: "yesterday" },
        `Invalid ${name}: use an RFC 3339 date-time with an offset, or YYYY-MM-DD.`,
      ],
      [
        `${name} without offset`,
        { [name]: "2026-01-01T10:00:00" },
        `Invalid ${name}: use an RFC 3339 date-time with an offset, or YYYY-MM-DD.`,
      ],
      [
        `${name} impossible date`,
        { [name]: "2026-13-45" },
        `Invalid ${name}: use an RFC 3339 date-time with an offset, or YYYY-MM-DD.`,
      ],
    ]),
    ["owner", { owner: "someone" }, 'Invalid owner: use "me" or an email address.'],
    ["folderId", { folderId: "a'b\\c" }, "Invalid folderId: use a Drive folder id."],
  ])("refuses an invalid %s", (_name, args, error) => {
    expect(errorOf(args)).toBe(error);
  });

  it("refuses an impossible date", () => {
    expect(errorOf({ modifiedAfter: "2026-02-30" })).toBe(
      "Invalid modifiedAfter: use an RFC 3339 date-time with an offset, or YYYY-MM-DD.",
    );
  });

  it("keeps relevance order with a query and notes an ignored orderBy", () => {
    const value = queryOf({ query: "x", orderBy: "name" });
    expect(value.orderBy).toBeUndefined();
    expect(value.notes).toEqual([
      "Results are in relevance order; orderBy applies only without a query.",
    ]);
  });

  it("adds no note for relevance with a query", () => {
    const value = queryOf({ query: "x", orderBy: "relevance" });
    expect(value.orderBy).toBeUndefined();
    expect(value.notes).toEqual([]);
  });

  it.each<[DriveSearchArgs["orderBy"], string | undefined]>([
    ["modified", "modifiedTime desc"],
    ["viewed", "viewedByMeTime desc"],
    ["created", "createdTime desc"],
    ["name", "name"],
    [undefined, "modifiedTime desc"],
    ["relevance", undefined],
  ])("maps orderBy %s without a query", (orderBy, expected) => {
    const value = queryOf({ orderBy });
    expect(value.orderBy).toBe(expected);
    expect(value.notes).toEqual([]);
  });
});
