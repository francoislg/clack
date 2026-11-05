import { describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import type { KnownBlock } from "@slack/types";
import { editInvalidatedIntoCard, editRevealIntoCard, type EditRevealParams } from "./editCard.js";
import type { TriviaQuestion } from "../core/types.js";
import type { ProcessRevealEntry } from "../tools/reveal/types.js";

const actionId = (k: string): string => `plugin:trivia:${k}`;

function postedBlocks(): KnownBlock[] {
  return [
    { type: "header", block_id: "hdr:Q1", text: { type: "plain_text", text: "Trivia!" } },
    { type: "section", block_id: "card:Q1", text: { type: "mrkdwn", text: "Statement" } },
    {
      type: "actions",
      block_id: "vote-actions:Q1",
      elements: [
        {
          type: "button",
          action_id: "plugin:trivia:vote:Q1:true",
          text: { type: "plain_text", text: "👍 TRUE" },
        },
      ],
    },
  ];
}

function makeQuestion(overrides: Partial<TriviaQuestion> = {}): TriviaQuestion {
  return {
    id: "Q1",
    category: "C",
    statement: "Statement",
    answersFormat: "boolean",
    questionType: "fact",
    isTrue: true,
    emojis: ["🎯"],
    createdAt: 0,
    postedAt: 1000,
    messageLink: "https://x.slack.com/archives/C100/p1700000000000000",
    revealResponses: "yes",
    postedBlocks: postedBlocks(),
    ...overrides,
  };
}

function makeEntry(): ProcessRevealEntry {
  return {
    questionId: "Q1",
    statement: "Statement",
    category: "C",
    emojis: ["🎯"],
    messageLink: "https://x.slack.com/archives/C100/p1700000000000000",
    wasReprocessed: false,
    answer: { type: "boolean", isTrue: true },
    voters: {
      revealResponses: "yes",
      correct: [{ userId: "U_A", displayName: "A" }],
      incorrect: [],
      noAnswer: [],
      reactions: [],
    },
  };
}

interface Captured {
  channel: string;
  ts: string;
  blocks: KnownBlock[];
}

function blockIds(blocks: KnownBlock[]): string[] {
  return blocks.map((b) => b.block_id ?? "");
}

type UpdateMessage = EditRevealParams["updateMessage"];

const SLACK_DETAIL = "[ERROR] downloading image failed [json-pointer:/blocks/3/image_url]";

/** A Slack Web API platform error: the generic message, with the detail on `data`. */
function slackInvalidBlocksError(): Error {
  return Object.assign(new Error("An API error occurred"), {
    data: {
      ok: false,
      error: "invalid_blocks",
      response_metadata: { messages: [SLACK_DETAIL] },
    },
  });
}

describe("editRevealIntoCard", () => {
  it("preserves the body, strips the answer-actions block, appends footer + see-answer button", async () => {
    let captured: Captured | undefined;
    await editRevealIntoCard({
      updateMessage: async (channel, ts, blocks) => {
        captured = { channel, ts, blocks };
      },
      question: makeQuestion(),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });

    assert.ok(captured !== undefined);
    assert.equal(captured.channel, "C100");
    assert.equal(captured.ts, "1700000000.000000");

    const ids = blockIds(captured.blocks);
    // Original body preserved.
    assert.ok(ids.includes("hdr:Q1"));
    assert.ok(ids.includes("card:Q1"));
    // Vote buttons removed.
    assert.ok(!ids.includes("vote-actions:Q1"));
    // Results footer + post-game button row appended.
    assert.ok(ids.includes("reveal-results-divider:Q1"));
    assert.ok(ids.includes("reveal-results:Q1"));
    assert.ok(ids.includes("reveal-post-game-actions:Q1"));

    const button = captured.blocks.find((b) => b.block_id === "reveal-post-game-actions:Q1");
    assert.ok(button !== undefined && button.type === "actions");
    assert.equal(button.elements.length, 1);
    const el = button.elements[0];
    assert.ok(el.type === "button");
    assert.equal(el.action_id, "plugin:trivia:reveal-see-answer:Q1");
  });

  it("strips a freeform-answer-actions block too", async () => {
    let captured: Captured | undefined;
    const blocks: KnownBlock[] = [
      { type: "section", block_id: "card:Q1", text: { type: "mrkdwn", text: "S" } },
      {
        type: "actions",
        block_id: "freeform-answer-actions:Q1",
        elements: [
          {
            type: "button",
            action_id: "plugin:trivia:freeform-answer:Q1",
            text: { type: "plain_text", text: "Answer" },
          },
        ],
      },
    ];
    await editRevealIntoCard({
      updateMessage: async (channel, ts, b) => {
        captured = { channel, ts, blocks: b };
      },
      question: makeQuestion({
        answersFormat: "freeform",
        expectedAnswer: "Paris",
        postedBlocks: blocks,
      }),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });
    assert.ok(captured !== undefined);
    assert.ok(!blockIds(captured.blocks).includes("freeform-answer-actions:Q1"));
  });

  it("skips the edit when the question has no postedBlocks", async () => {
    let called = false;
    await editRevealIntoCard({
      updateMessage: async () => {
        called = true;
      },
      question: makeQuestion({ postedBlocks: undefined }),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });
    assert.equal(called, false);
  });

  it("skips the edit when the messageLink is unparseable", async () => {
    let called = false;
    await editRevealIntoCard({
      updateMessage: async () => {
        called = true;
      },
      question: makeQuestion({ messageLink: "not-a-permalink" }),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });
    assert.equal(called, false);
  });

  it("appends a Tell me more button when tellMeMore is enabled", async () => {
    let captured: Captured | undefined;
    await editRevealIntoCard({
      updateMessage: async (channel, ts, blocks) => {
        captured = { channel, ts, blocks };
      },
      question: makeQuestion(),
      entry: makeEntry(),
      actionId,
      game: null,
      config: { tellMeMore: { enabled: true } },
    });

    assert.ok(captured !== undefined);
    const block = captured.blocks.find((b) => b.block_id === "reveal-post-game-actions:Q1");
    assert.ok(block !== undefined && block.type === "actions");
    assert.deepEqual(
      block.elements.map((el) => (el.type === "button" ? el.action_id : null)),
      ["plugin:trivia:reveal-see-answer:Q1", "plugin:trivia:tell-me-more:Q1"],
    );
  });

  it("omits the Tell me more button when tellMeMore is disabled", async () => {
    let captured: Captured | undefined;
    await editRevealIntoCard({
      updateMessage: async (channel, ts, blocks) => {
        captured = { channel, ts, blocks };
      },
      question: makeQuestion(),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });

    assert.ok(captured !== undefined);
    const block = captured.blocks.find((b) => b.block_id === "reveal-post-game-actions:Q1");
    assert.ok(block !== undefined && block.type === "actions");
    assert.deepEqual(
      block.elements.map((el) => (el.type === "button" ? el.action_id : null)),
      ["plugin:trivia:reveal-see-answer:Q1"],
    );
  });

  it('returns "edited" once updateMessage resolves', async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {});
    const status = await editRevealIntoCard({
      updateMessage,
      question: makeQuestion(),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });
    assert.equal(status, "edited");
    expect(updateMessage).toHaveBeenCalledTimes(1);
  });

  it('returns "skipped" without calling updateMessage when postedBlocks is missing', async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {});
    const status = await editRevealIntoCard({
      updateMessage,
      question: makeQuestion({ postedBlocks: undefined }),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });
    assert.equal(status, "skipped");
    expect(updateMessage).not.toHaveBeenCalled();
  });

  it('returns "skipped" without calling updateMessage when messageLink is missing', async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {});
    const status = await editRevealIntoCard({
      updateMessage,
      question: makeQuestion({ messageLink: undefined }),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });
    assert.equal(status, "skipped");
    expect(updateMessage).not.toHaveBeenCalled();
  });

  it("rethrows an updateMessage failure with Slack's response_metadata detail", async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {
      throw slackInvalidBlocksError();
    });
    await assert.rejects(
      editRevealIntoCard({
        updateMessage,
        question: makeQuestion(),
        entry: makeEntry(),
        actionId,
        game: null,
        config: null,
      }),
      { message: `chat.update failed for question Q1: An API error occurred — ${SLACK_DETAIL}` },
    );
  });

  it("joins every response_metadata message into the failure", async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {
      throw Object.assign(new Error("An API error occurred"), {
        data: { response_metadata: { messages: ["first", "second"] } },
      });
    });
    await assert.rejects(
      editRevealIntoCard({
        updateMessage,
        question: makeQuestion(),
        entry: makeEntry(),
        actionId,
        game: null,
        config: null,
      }),
      { message: "chat.update failed for question Q1: An API error occurred — first; second" },
    );
  });

  it("rethrows an updateMessage failure without data as the plain message", async () => {
    const original = new Error("rate limited");
    const updateMessage = vi.fn<UpdateMessage>(async () => {
      throw original;
    });
    await assert.rejects(
      editRevealIntoCard({
        updateMessage,
        question: makeQuestion(),
        entry: makeEntry(),
        actionId,
        game: null,
        config: null,
      }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "chat.update failed for question Q1: rate limited");
        assert.equal(err.cause, original);
        return true;
      },
    );
  });
});

describe("editInvalidatedIntoCard", () => {
  it('returns "edited" once updateMessage resolves', async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {});
    const status = await editInvalidatedIntoCard({
      updateMessage,
      question: makeQuestion({ invalidated: true, invalidatedReason: "dupe" }),
    });
    assert.equal(status, "edited");
    expect(updateMessage).toHaveBeenCalledTimes(1);
  });

  it('returns "skipped" without calling updateMessage when postedBlocks is missing', async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {});
    const status = await editInvalidatedIntoCard({
      updateMessage,
      question: makeQuestion({ invalidated: true, postedBlocks: undefined }),
    });
    assert.equal(status, "skipped");
    expect(updateMessage).not.toHaveBeenCalled();
  });

  it('returns "skipped" without calling updateMessage when messageLink is missing', async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {});
    const status = await editInvalidatedIntoCard({
      updateMessage,
      question: makeQuestion({ invalidated: true, messageLink: undefined }),
    });
    assert.equal(status, "skipped");
    expect(updateMessage).not.toHaveBeenCalled();
  });

  it("rethrows an updateMessage failure with Slack's response_metadata detail", async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {
      throw slackInvalidBlocksError();
    });
    await assert.rejects(
      editInvalidatedIntoCard({
        updateMessage,
        question: makeQuestion({ invalidated: true }),
      }),
      {
        message: `invalidated chat.update failed for question Q1: An API error occurred — ${SLACK_DETAIL}`,
      },
    );
  });

  it("rethrows an updateMessage failure without data as the plain message", async () => {
    const updateMessage = vi.fn<UpdateMessage>(async () => {
      throw new Error("rate limited");
    });
    await assert.rejects(
      editInvalidatedIntoCard({
        updateMessage,
        question: makeQuestion({ invalidated: true }),
      }),
      { message: "invalidated chat.update failed for question Q1: rate limited" },
    );
  });
});

function containerPostedBlocks(): KnownBlock[] {
  return [
    { type: "header", block_id: "hdr:Q1", text: { type: "plain_text", text: "Trivia!" } },
    { type: "section", block_id: "warmup:Q1", text: { type: "mrkdwn", text: "Warm-up" } },
    {
      type: "card",
      title: { type: "mrkdwn", text: "Question 1" },
      body: { type: "mrkdwn", text: "Statement" },
    },
    { type: "context", block_id: "closer:Q1", elements: [{ type: "mrkdwn", text: "Closer" }] },
    {
      type: "actions",
      block_id: "vote-actions:Q1",
      elements: [
        {
          type: "button",
          action_id: "plugin:trivia:vote:Q1:true",
          text: { type: "plain_text", text: "👍 TRUE" },
        },
      ],
    },
  ];
}

describe("container layout repaint", () => {
  it("keeps the statement in the container and puts results, narrative and buttons below it", async () => {
    let captured: Captured | undefined;
    const narrative: KnownBlock = {
      type: "section",
      block_id: "narrative:Q1",
      text: { type: "mrkdwn", text: "Story" },
    };
    await editRevealIntoCard({
      updateMessage: async (channel, ts, blocks) => {
        captured = { channel, ts, blocks };
      },
      question: makeQuestion({
        postedBlocks: containerPostedBlocks(),
        questionLayout: "container",
        revealBlocks: [narrative],
      }),
      entry: makeEntry(),
      actionId,
      game: null,
      config: null,
    });

    assert.ok(captured !== undefined);
    const [header, warmup, container, ...after] = captured.blocks;
    assert.equal(header.block_id, "hdr:Q1");
    assert.equal(warmup.block_id, "warmup:Q1");
    assert.ok(container.type === "container");
    assert.deepEqual(
      container.child_blocks.map((c) => c.type),
      ["section", "context"],
    );
    assert.ok(container.child_blocks.every((c) => c.type !== "actions"));
    const afterIds = blockIds(after);
    assert.ok(afterIds.includes("reveal-results-divider:Q1"));
    assert.ok(afterIds.includes("reveal-results:Q1"));
    assert.ok(after.every((b) => b.type !== "container"));
    assert.ok(afterIds.indexOf("reveal-results:Q1") < afterIds.indexOf("narrative:Q1"));
    assert.equal(afterIds[afterIds.length - 1], "reveal-post-game-actions:Q1");
  });

  it("puts the invalidated notice below the container", async () => {
    let captured: Captured | undefined;
    await editInvalidatedIntoCard({
      updateMessage: async (channel, ts, blocks) => {
        captured = { channel, ts, blocks };
      },
      question: makeQuestion({
        postedBlocks: containerPostedBlocks(),
        questionLayout: "container",
        invalidated: true,
        invalidatedReason: "bad key",
      }),
    });

    assert.ok(captured !== undefined);
    assert.deepEqual(
      captured.blocks.map((b) => b.type),
      ["header", "section", "container", "context"],
    );
    const last = captured.blocks[3];
    assert.ok(last.type === "context");
    const el = last.elements[0];
    assert.ok(el.type === "mrkdwn");
    assert.match(el.text, /bad key/);
  });
});
