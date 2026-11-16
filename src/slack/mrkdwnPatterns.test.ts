import { describe, expect, it } from "vitest";
import {
  CHANNEL_ID_SOURCE,
  CHANNEL_MENTION_SOURCE,
  LINK_MARKUP_SOURCE,
  MENTION_SUFFIX_SOURCE,
  USER_ID_SOURCE,
  USER_MENTION_SOURCE,
} from "./mrkdwnPatterns.js";

function anchored(source: string): RegExp {
  return new RegExp(`^${source}$`);
}

describe("USER_ID_SOURCE", () => {
  it("matches U and W ids", () => {
    expect(anchored(USER_ID_SOURCE).test("U0123ABC")).toBe(true);
    expect(anchored(USER_ID_SOURCE).test("W0123")).toBe(true);
  });

  it("rejects other prefixes and lowercase", () => {
    expect(anchored(USER_ID_SOURCE).test("C0123")).toBe(false);
    expect(anchored(USER_ID_SOURCE).test("u0123")).toBe(false);
    expect(anchored(USER_ID_SOURCE).test("U")).toBe(false);
  });
});

describe("CHANNEL_ID_SOURCE", () => {
  it("matches C, G and D ids", () => {
    expect(anchored(CHANNEL_ID_SOURCE).test("C0123")).toBe(true);
    expect(anchored(CHANNEL_ID_SOURCE).test("G0123")).toBe(true);
    expect(anchored(CHANNEL_ID_SOURCE).test("D0123")).toBe(true);
  });

  it("rejects user ids and lowercase", () => {
    expect(anchored(CHANNEL_ID_SOURCE).test("U0123")).toBe(false);
    expect(anchored(CHANNEL_ID_SOURCE).test("c0123")).toBe(false);
  });
});

describe("MENTION_SUFFIX_SOURCE", () => {
  it("matches an empty string or a `|name` suffix", () => {
    expect(anchored(MENTION_SUFFIX_SOURCE).test("")).toBe(true);
    expect(anchored(MENTION_SUFFIX_SOURCE).test("|updates")).toBe(true);
  });

  it("rejects a suffix without the bar or containing `>`", () => {
    expect(anchored(MENTION_SUFFIX_SOURCE).test("updates")).toBe(false);
    expect(anchored(MENTION_SUFFIX_SOURCE).test("|a>b")).toBe(false);
  });
});

describe("USER_MENTION_SOURCE", () => {
  it("captures the user id, with or without a name", () => {
    expect(anchored(USER_MENTION_SOURCE).exec("<@U0123>")?.[1]).toBe("U0123");
    expect(anchored(USER_MENTION_SOURCE).exec("<@W0123|ana>")?.[1]).toBe("W0123");
  });

  it("rejects channel mentions and non-user ids", () => {
    expect(anchored(USER_MENTION_SOURCE).test("<#C0123>")).toBe(false);
    expect(anchored(USER_MENTION_SOURCE).test("<@C0123>")).toBe(false);
  });
});

describe("CHANNEL_MENTION_SOURCE", () => {
  it("captures the conversation id, with or without a name", () => {
    expect(anchored(CHANNEL_MENTION_SOURCE).exec("<#C0123|updates>")?.[1]).toBe("C0123");
    expect(anchored(CHANNEL_MENTION_SOURCE).exec("<#G0123>")?.[1]).toBe("G0123");
    expect(anchored(CHANNEL_MENTION_SOURCE).exec("<#D0123>")?.[1]).toBe("D0123");
  });

  it("rejects user mentions and non-channel ids", () => {
    expect(anchored(CHANNEL_MENTION_SOURCE).test("<@U0123>")).toBe(false);
    expect(anchored(CHANNEL_MENTION_SOURCE).test("<#U0123>")).toBe(false);
  });
});

describe("LINK_MARKUP_SOURCE", () => {
  it("captures the URL and the label", () => {
    const match = anchored(LINK_MARKUP_SOURCE).exec("<https://example.com/a|Example>");
    expect(match?.[1]).toBe("https://example.com/a");
    expect(match?.[2]).toBe("Example");
  });

  it("captures the URL with no label", () => {
    const match = anchored(LINK_MARKUP_SOURCE).exec("<http://example.com>");
    expect(match?.[1]).toBe("http://example.com");
    expect(match?.[2]).toBeUndefined();
  });

  it("rejects non-http schemes, mentions and URLs with whitespace", () => {
    expect(anchored(LINK_MARKUP_SOURCE).test("<mailto:a@example.com>")).toBe(false);
    expect(anchored(LINK_MARKUP_SOURCE).test("<@U0123>")).toBe(false);
    expect(anchored(LINK_MARKUP_SOURCE).test("<https://exa mple.com>")).toBe(false);
  });
});
