import { describe, it, expect, vi } from "vitest";
import type { KnownBlock } from "@slack/types";
import { triviaLogger } from "../../core/pluginLogger.js";
import { layOutQuestionMessage, renderQuestionMessage } from "./questionLayout.js";

vi.mock("../../core/pluginLogger.js", () => ({
  triviaLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const mrkdwn = (text: string) => ({ type: "mrkdwn" as const, text });
const context = (text: string): KnownBlock => ({ type: "context", elements: [mrkdwn(text)] });
const section = (text: string): KnownBlock => ({ type: "section", text: mrkdwn(text) });

const header: KnownBlock = { type: "header", text: { type: "plain_text", text: "Trivia" } };
const warmUp = section("Warm-up");
const card: KnownBlock = {
  type: "card",
  title: mrkdwn(":crystal_ball: Enigmas"),
  subtitle: mrkdwn("Question 1"),
  body: mrkdwn("What is the answer?"),
};
const image: KnownBlock = { type: "image", image_url: "https://x/y.png", alt_text: "y" };
const closer = context("Good luck");
const worth = context("⭐ Worth 2 points");
const hint = context("💡 _Hint:_ think");
const actions: KnownBlock = {
  type: "actions",
  elements: [{ type: "button", text: { type: "plain_text", text: "True" }, action_id: "a" }],
};

const base: KnownBlock[] = [header, warmUp, card, image, closer, worth, hint, actions];
const CONTAINER = { id: "q1", questionLayout: "container" as const };

describe("renderQuestionMessage", () => {
  it("returns the card layout when the question has no layout stamp", () => {
    const inside = [context("inside")];
    const below = [context("below")];
    expect(renderQuestionMessage({ id: "q1" }, base, { inside, below })).toEqual([
      ...base,
      ...inside,
      ...below,
    ]);
    expect(triviaLogger.warn).not.toHaveBeenCalled();
  });

  it("wraps the card and the blocks after it in a container", () => {
    const out = renderQuestionMessage(CONTAINER, base);
    expect(out).toEqual([
      header,
      warmUp,
      {
        type: "container",
        child_blocks: [section("What is the answer?"), image, closer, worth, hint, actions],
        rich_text_title: {
          type: "rich_text",
          elements: [
            {
              type: "rich_text_section",
              elements: [
                { type: "emoji", name: "crystal_ball" },
                { type: "text", text: " Enigmas" },
              ],
            },
          ],
        },
        subtitle: mrkdwn("Question 1"),
      },
    ]);
  });

  it("puts inside blocks last in the container and below blocks after it", () => {
    const inside = context("inside");
    const below = context("below");
    const out = renderQuestionMessage(CONTAINER, base, { inside: [inside], below: [below] });
    expect(out).toHaveLength(4);
    const container = out[2];
    expect(container.type).toBe("container");
    if (container.type !== "container") return;
    expect(container.child_blocks.at(-1)).toEqual(inside);
    expect(out[3]).toEqual(below);
  });

  it("falls back to the card layout and warns when there is no card block", () => {
    const noCard = [header, section("Body"), actions];
    expect(renderQuestionMessage(CONTAINER, noCard)).toEqual(noCard);
    expect(triviaLogger.warn).toHaveBeenCalledWith(expect.stringContaining("q1"));
    expect(triviaLogger.warn).toHaveBeenCalledWith(expect.stringContaining("no card block"));
  });

  it("falls back to the card layout and warns when the container would hold 11 blocks", () => {
    const many = [card, ...Array.from({ length: 10 }, (_, i) => context(`c${i}`))];
    expect(renderQuestionMessage(CONTAINER, many)).toEqual(many);
    expect(triviaLogger.warn).toHaveBeenCalledWith(expect.stringContaining("11 child blocks"));
  });

  it("falls back to the card layout and warns when the card has no title", () => {
    const untitled: KnownBlock = { type: "card", body: mrkdwn("What is the answer?") };
    const blocks = [untitled, actions];
    expect(renderQuestionMessage(CONTAINER, blocks)).toEqual(blocks);
    expect(triviaLogger.warn).toHaveBeenCalledWith(expect.stringContaining("card has no title"));
  });

  it("falls back to the card layout and warns when the container would have no child blocks", () => {
    const bare: KnownBlock = { type: "card", title: mrkdwn("Enigmas") };
    const blocks = [header, bare];
    expect(renderQuestionMessage(CONTAINER, blocks)).toEqual(blocks);
    expect(triviaLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining("container would have no child blocks"),
    );
  });

  it("falls back to the card layout and warns when a block cannot go in a container", () => {
    const markdown: KnownBlock = { type: "markdown", text: "*hi*" };
    const blocks = [card, markdown];
    expect(renderQuestionMessage(CONTAINER, blocks)).toEqual(blocks);
    expect(triviaLogger.warn).toHaveBeenCalledWith(expect.stringContaining("markdown"));
  });
});

describe("layOutQuestionMessage", () => {
  it("reports the container layout when it builds a container", () => {
    expect(layOutQuestionMessage(CONTAINER, base).layout).toBe("container");
  });

  it("reports the card layout on a fallback", () => {
    const noCard = [header, section("Body"), actions];
    expect(layOutQuestionMessage(CONTAINER, noCard)).toEqual({ blocks: noCard, layout: "card" });
  });
});

describe("question images stored as Slack files", () => {
  const media = {
    kind: "image" as const,
    url: "https://example.test/upstream.jpg",
    altText: "upstream",
    subjectId: "s",
    title: "t",
  };
  const hostedImage: KnownBlock = {
    type: "image",
    slack_file: { id: "F1" },
    alt_text: "Click to enlarge",
    title: { type: "plain_text", text: "Look" },
    block_id: "img1",
  };
  const upstreamImage: KnownBlock = {
    type: "image",
    image_url: media.url,
    alt_text: "Click to enlarge",
    title: { type: "plain_text", text: "Look" },
    block_id: "img1",
  };

  it("render from the question's media URL, keeping alt_text, title and block_id", () => {
    expect(renderQuestionMessage({ id: "q1", media }, [card, hostedImage, actions])).toEqual([
      card,
      upstreamImage,
      actions,
    ]);
  });

  it("render from the media URL inside a container", () => {
    const out = renderQuestionMessage({ ...CONTAINER, media }, [card, hostedImage, actions]);
    const container = out[0];
    if (container.type !== "container") throw new Error("expected a container block");
    expect(container.child_blocks).toEqual([
      section("What is the answer?"),
      upstreamImage,
      actions,
    ]);
  });

  it("stay as stored when the question has no media", () => {
    expect(renderQuestionMessage({ id: "q1" }, [card, hostedImage])).toEqual([card, hostedImage]);
  });

  it("leave image_url blocks untouched", () => {
    expect(renderQuestionMessage({ id: "q1", media }, [card, image])).toEqual([card, image]);
  });
});
