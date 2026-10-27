import { describe, expect, it } from "vitest";
import { richTextPlainText, toRichText, toRichTextWithEmoji } from "./richText.js";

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
