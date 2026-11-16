import { describe, expect, it } from "vitest";
import {
  mrkdwnToRichText,
  parseRichTextBlock,
  richTextPlainText,
  richTextToMrkdwn,
  toRichText,
  toRichTextWithEmoji,
} from "./richText.js";

describe("toRichText", () => {
  it("wraps plain text in one rich_text section", () => {
    expect(toRichText("hello")).toEqual({
      type: "rich_text",
      elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "hello" }] }],
    });
  });
});

describe("toRichTextWithEmoji", () => {
  const section = (elements: unknown[]) => ({
    type: "rich_text",
    elements: [{ type: "rich_text_section", elements }],
  });

  it("wraps plain text in one text element", () => {
    expect(toRichTextWithEmoji("Deploys")).toEqual(section([{ type: "text", text: "Deploys" }]));
  });

  it("keeps a Unicode emoji inside the text element", () => {
    expect(toRichTextWithEmoji("🚀 Deploys")).toEqual(
      section([{ type: "text", text: "🚀 Deploys" }]),
    );
  });

  it("turns a leading :name: token into an emoji element", () => {
    expect(toRichTextWithEmoji(":rocket: Deploys")).toEqual(
      section([
        { type: "emoji", name: "rocket" },
        { type: "text", text: " Deploys" },
      ]),
    );
  });

  it("emits adjacent tokens without empty text between them", () => {
    expect(toRichTextWithEmoji(":a::b:")).toEqual(
      section([
        { type: "emoji", name: "a" },
        { type: "emoji", name: "b" },
      ]),
    );
  });

  it("turns a trailing token into an emoji element", () => {
    expect(toRichTextWithEmoji("Done :white_check_mark:")).toEqual(
      section([
        { type: "text", text: "Done " },
        { type: "emoji", name: "white_check_mark" },
      ]),
    );
  });

  it("keeps a time's digits as text", () => {
    expect(toRichTextWithEmoji("Deploy 10:30:45")).toEqual(
      section([{ type: "text", text: "Deploy 10:30:45" }]),
    );
  });

  it("keeps an all-digit token as text", () => {
    expect(toRichTextWithEmoji("Score :50: :tada:")).toEqual(
      section([
        { type: "text", text: "Score :50: " },
        { type: "emoji", name: "tada" },
      ]),
    );
  });
});

describe("richTextPlainText", () => {
  it("joins text elements and renders emoji elements as :name:", () => {
    expect(richTextPlainText(toRichTextWithEmoji(":rocket: Deploys :tada:"))).toBe(
      ":rocket: Deploys :tada:",
    );
  });

  it("skips lists and non-text inline elements", () => {
    expect(
      richTextPlainText({
        type: "rich_text",
        elements: [
          {
            type: "rich_text_section",
            elements: [
              { type: "text", text: "Hi " },
              { type: "user", user_id: "U1" },
            ],
          },
          {
            type: "rich_text_list",
            style: "bullet",
            elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "x" }] }],
          },
        ],
      }),
    ).toBe("Hi ");
  });
});

describe("mrkdwnToRichText", () => {
  const section = (elements: unknown[]) => ({
    type: "rich_text",
    elements: [{ type: "rich_text_section", elements }],
  });

  it.each([
    "PR: <https://github.com/acme/app/pull/12|#12>",
    "Docs at <http://example.com/docs>",
    "Asked <@U0123>",
    "Asked <@W0456>",
    "See <#C0123>",
  ])("round-trips %s", (text) => {
    expect(richTextToMrkdwn(mrkdwnToRichText(text))).toBe(text);
  });

  it("round-trips mixed text with all four tokens", () => {
    const text =
      "Hi <@U1>, see <https://a.example/x|the PR> and <https://b.example> in <#C9> today";
    expect(richTextToMrkdwn(mrkdwnToRichText(text))).toBe(text);
  });

  it("matches toRichText for token-free text", () => {
    expect(mrkdwnToRichText("just text")).toEqual(toRichText("just text"));
  });

  it("matches toRichText for an empty string", () => {
    expect(mrkdwnToRichText("")).toEqual(toRichText(""));
  });

  it("turns a labelled link into a link element with text", () => {
    expect(mrkdwnToRichText("PR: <https://github.com/acme/app/pull/12|#12>")).toEqual(
      section([
        { type: "text", text: "PR: " },
        { type: "link", url: "https://github.com/acme/app/pull/12", text: "#12" },
      ]),
    );
  });

  it("turns a user mention into a user element", () => {
    expect(mrkdwnToRichText("Asked <@U0123>")).toEqual(
      section([
        { type: "text", text: "Asked " },
        { type: "user", user_id: "U0123" },
      ]),
    );
  });

  it("turns a named channel mention into a channel element that renders back without the name", () => {
    const block = mrkdwnToRichText("See <#C0123|updates>");
    expect(block).toEqual(
      section([
        { type: "text", text: "See " },
        { type: "channel", channel_id: "C0123" },
      ]),
    );
    expect(richTextToMrkdwn(block)).toBe("See <#C0123>");
  });

  it("turns a private channel mention into a channel element", () => {
    expect(mrkdwnToRichText("See <#G0123>")).toEqual(
      section([
        { type: "text", text: "See " },
        { type: "channel", channel_id: "G0123" },
      ]),
    );
  });
});

describe("richTextToMrkdwn", () => {
  it("renders each list item on its own line and joins top-level blocks with newlines", () => {
    expect(
      richTextToMrkdwn({
        type: "rich_text",
        elements: [
          { type: "rich_text_section", elements: [{ type: "text", text: "Tasks:" }] },
          {
            type: "rich_text_list",
            style: "bullet",
            elements: [
              {
                type: "rich_text_section",
                elements: [
                  { type: "text", text: "one " },
                  { type: "emoji", name: "tada" },
                ],
              },
              { type: "rich_text_section", elements: [{ type: "user", user_id: "U1" }] },
            ],
          },
          { type: "rich_text_quote", elements: [{ type: "text", text: "quoted" }] },
        ],
      }),
    ).toBe("Tasks:\none :tada:\n<@U1>\nquoted");
  });
});

describe("parseRichTextBlock", () => {
  it("drops an inline element of an unknown type", () => {
    expect(
      parseRichTextBlock({
        type: "rich_text",
        elements: [
          {
            type: "rich_text_section",
            elements: [
              { type: "text", text: "Hi " },
              { type: "broadcast", range: "here" },
              { type: "user", user_id: "U1", extra: true },
            ],
          },
        ],
      }),
    ).toEqual({
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [
            { type: "text", text: "Hi " },
            { type: "user", user_id: "U1" },
          ],
        },
      ],
    });
  });

  it("rejects a value that is not a rich_text block", () => {
    expect(parseRichTextBlock({ type: "section", text: { type: "mrkdwn", text: "x" } })).toBe(
      undefined,
    );
  });
});
