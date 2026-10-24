import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as SearchDatesModule from "../searchDates.js";
import { INVALID_DATE_HINT } from "../searchDates.js";
import type { GmailLabel } from "./gmailSchema.js";
import {
  buildGmailSearch,
  DEFAULT_SEARCH_LIMIT,
  type GmailSearchArgs,
  resolveLabel,
} from "./gmailQuery.js";

const mocks = vi.hoisted(() => ({
  parseSearchDate: vi.fn<typeof SearchDatesModule.parseSearchDate>(),
}));

vi.mock("../searchDates.js", async (importOriginal) => ({
  ...(await importOriginal<typeof SearchDatesModule>()),
  parseSearchDate: mocks.parseSearchDate,
}));

const AFTER_ISO = "2026-10-01T00:00:00.000Z";
const BEFORE_ISO = "2026-10-15T00:00:00.000Z";
const AFTER_EPOCH = String(Date.parse(AFTER_ISO) / 1000);
const BEFORE_EPOCH = String(Date.parse(BEFORE_ISO) / 1000);

function search(args: GmailSearchArgs): URLSearchParams {
  const result = buildGmailSearch(args);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function failure(args: GmailSearchArgs): string {
  const result = buildGmailSearch(args);
  if (result.ok) throw new Error("expected a failure");
  return result.error;
}

function q(args: GmailSearchArgs): string | null {
  return search(args).get("q");
}

describe("buildGmailSearch", () => {
  it("passes a lone query as-is", () => {
    expect(q({ query: "invoice OR receipt" })).toBe("invoice OR receipt");
  });

  it("wraps the query in parentheses when combined with filters", () => {
    expect(q({ query: "invoice OR receipt", unread: true })).toBe("(invoice OR receipt) is:unread");
  });

  it("writes from, to and subject as quoted phrases", () => {
    expect(q({ from: "alice@example.com" })).toBe('from:"alice@example.com"');
    expect(q({ to: "bob@example.com" })).toBe('to:"bob@example.com"');
    expect(q({ subject: "Weekly report" })).toBe('subject:"Weekly report"');
  });

  it("replaces quotes inside a phrase with spaces", () => {
    expect(q({ from: 'Al"ice' })).toBe('from:"Al ice"');
    expect(q({ subject: '"Big" news' })).toBe('subject:" Big  news"');
  });

  it("writes after as epoch seconds from the parsed date", () => {
    mocks.parseSearchDate.mockReturnValue(AFTER_ISO);
    expect(q({ after: "2026-10-01" })).toBe(`after:${AFTER_EPOCH}`);
    expect(mocks.parseSearchDate).toHaveBeenCalledWith("2026-10-01");
  });

  it("writes before as epoch seconds from the parsed date", () => {
    mocks.parseSearchDate.mockReturnValue(BEFORE_ISO);
    expect(q({ before: "2026-10-15T00:00:00Z" })).toBe(`before:${BEFORE_EPOCH}`);
    expect(mocks.parseSearchDate).toHaveBeenCalledWith("2026-10-15T00:00:00Z");
  });

  it("refuses an invalid after date, naming the argument", () => {
    mocks.parseSearchDate.mockReturnValue(undefined);
    expect(failure({ after: "yesterday" })).toBe(`Invalid after: ${INVALID_DATE_HINT}`);
    expect(mocks.parseSearchDate).toHaveBeenCalledWith("yesterday");
  });

  it("refuses an invalid before date, naming the argument", () => {
    mocks.parseSearchDate.mockReturnValue(undefined);
    expect(failure({ before: "soon" })).toBe(`Invalid before: ${INVALID_DATE_HINT}`);
  });

  it("refuses before equal to after", () => {
    mocks.parseSearchDate.mockReturnValue(AFTER_ISO);
    expect(failure({ after: "a", before: "b" })).toBe("before must be later than after.");
  });

  it("refuses before earlier than after", () => {
    mocks.parseSearchDate.mockImplementation((value) =>
      value === "after" ? BEFORE_ISO : AFTER_ISO,
    );
    expect(failure({ after: "after", before: "before" })).toBe("before must be later than after.");
  });

  it("filters on unread and read", () => {
    expect(q({ unread: true })).toBe("is:unread");
    expect(q({ unread: false })).toBe("-is:unread");
  });

  it("filters on attachments", () => {
    expect(q({ hasAttachment: true })).toBe("has:attachment");
    expect(q({ hasAttachment: false })).toBe("-has:attachment");
  });

  it("limits to the inbox through labelIds", () => {
    const params = search({ inInbox: true });
    expect(params.getAll("labelIds")).toEqual(["INBOX"]);
    expect(params.has("q")).toBe(false);
  });

  it("excludes the inbox through the query", () => {
    const params = search({ inInbox: false });
    expect(params.get("q")).toBe("-in:inbox");
    expect(params.has("labelIds")).toBe(false);
  });

  it("includes spam and trash only when asked", () => {
    expect(search({ includeSpamTrash: true }).get("includeSpamTrash")).toBe("true");
    expect(search({ includeSpamTrash: false }).has("includeSpamTrash")).toBe(false);
    expect(search({}).has("includeSpamTrash")).toBe(false);
  });

  it("orders every term", () => {
    mocks.parseSearchDate.mockImplementation((value) =>
      value === "after" ? AFTER_ISO : BEFORE_ISO,
    );
    expect(
      q({
        query: "x",
        from: "f",
        to: "t",
        subject: "s",
        after: "after",
        before: "before",
        unread: true,
        hasAttachment: true,
        inInbox: false,
      }),
    ).toBe(
      `(x) from:"f" to:"t" subject:"s" after:${AFTER_EPOCH} before:${BEFORE_EPOCH} is:unread has:attachment -in:inbox`,
    );
  });

  it("defaults maxResults and honors an explicit limit", () => {
    expect(search({}).get("maxResults")).toBe(String(DEFAULT_SEARCH_LIMIT));
    expect(DEFAULT_SEARCH_LIMIT).toBe(10);
    expect(search({ limit: 25 }).get("maxResults")).toBe("25");
  });

  it("omits q when there are no terms", () => {
    const params = search({});
    expect(params.has("q")).toBe(false);
    expect([...params]).toEqual([["maxResults", "10"]]);
  });
});

describe("resolveLabel", () => {
  let labels: GmailLabel[];

  beforeEach(() => {
    labels = [
      { id: "INBOX", name: "INBOX", type: "system" },
      { id: "Label_7", name: "Clients", type: "user" },
      { id: "Label_9", name: "Label_7", type: "user" },
    ];
  });

  it("matches a name case-insensitively", () => {
    expect(resolveLabel(" clients ", labels)).toEqual({ ok: true, value: "Label_7" });
  });

  it("matches an id", () => {
    expect(resolveLabel("Label_7", [labels[0], labels[1]])).toEqual({
      ok: true,
      value: "Label_7",
    });
  });

  it("prefers a name match over an id match", () => {
    expect(resolveLabel("Label_7", labels)).toEqual({ ok: true, value: "Label_9" });
  });

  it("refuses an unknown label", () => {
    expect(resolveLabel("Nope", labels)).toEqual({
      ok: false,
      error: 'No label "Nope". list_gmail_labels lists the labels.',
    });
  });
});
