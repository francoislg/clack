import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createPostQuestionsTool, type PostQuestionsSlackDeps } from "./postQuestions.js";
import { getAnswerTypeHandler } from "../../answerTypes/registry.js";

const actionIdFn = (k: string): string => `plugin:trivia:${k}`;
import { createTriviaDataLayer, FIXTURE_GAME_NAME, fixtureGetGames } from "../../testHelpers.js";
import {
  createFakeSdk,
  createFakePostQuestionsSlackDeps,
  primeTriviaConfig,
} from "../../testHelpers.fakeSdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import { PENDING_QUESTION_CREATION_CONTEXT } from "../../prompts/triviaCheckInstruction.js";
import type { TriviaDataLayer, TriviaQuestion } from "../../core/types.js";
import type { z } from "zod";
import { BlockSchema } from "../../../../plugins-sdk/sdk.js";
import type { SlackBlocks } from "../../../../plugins-sdk/sdk.js";
import type { ImageBlock, KnownBlock } from "@slack/types";

type ZodBlock = z.infer<typeof BlockSchema>;

const SESSION = { sessionId: "test" };
const FIXTURE_CHANNEL = "C100000000";

interface FakeSlackOpts {
  postResults?: Array<{ ts: string; permalink: string } | { error: string }>;
  unavailableError?: string;
}

interface FakeSlackCalls {
  postBlocksCalls: Array<{
    channel: string;
    blocks: SlackBlocks;
    suppressUnfurls?: boolean;
  }>;
}

/** Wraps the canonical fake with per-call scripted results; `calls` projects its mock history. */
function fakeSlackDeps(opts: FakeSlackOpts = {}): {
  deps: PostQuestionsSlackDeps;
  calls: FakeSlackCalls;
} {
  const deps = createFakePostQuestionsSlackDeps(
    opts.unavailableError === undefined ? {} : { isAvailable: () => opts.unavailableError ?? null },
  );
  if (opts.postResults !== undefined) {
    let postIdx = 0;
    deps.postBlocks.mockImplementation(async ({ channel }) => {
      const result = opts.postResults?.[postIdx];
      postIdx++;
      if (result === undefined) {
        const suffix = String(postIdx).padStart(3, "0");
        return {
          ts: `1700000${suffix}.000000`,
          permalink: `https://test.slack.com/archives/${channel}/p1700000${suffix}000000`,
        };
      }
      if ("error" in result) {
        throw new Error(result.error);
      }
      return result;
    });
  }
  const calls: FakeSlackCalls = {
    get postBlocksCalls() {
      return deps.postBlocks.mock.calls.map(([args]) => args);
    },
  };
  return { deps, calls };
}

/** One sdk threading through the data layer and the tool, primed with the default config. */
function makeData() {
  const { sdk, testHelpers } = createFakeSdk();
  primeTriviaConfig(sdk);
  const { dataLayer } = createTriviaDataLayer(sdk);
  return { sdk, dataLayer, testHelpers };
}

async function seedQuestion(
  data: TriviaDataLayer,
  overrides: Partial<TriviaQuestion> & { id: string },
): Promise<TriviaQuestion> {
  const defaults: TriviaQuestion = {
    id: overrides.id,
    category: "Trivia",
    statement: "is this true?",
    answersFormat: "boolean",
    questionType: "fact",
    isTrue: true,
    emojis: ["⚡"],
    createdAt: 100,
  };
  const q: TriviaQuestion = { ...defaults, ...overrides };
  await data.forGame(FIXTURE_GAME_NAME).saveQuestion(q);
  return q;
}

const SAMPLE_BLOCKS: ZodBlock[] = [{ type: "section", text: { type: "mrkdwn", text: "Q?" } }];

/**
 * Narrow a SlackBlocks element to a button-bearing actions block. Returns the
 * elements array for direct inspection by tests, or throws if the tail block
 * isn't shaped like a button-actions block — which means the test setup is
 * wrong, not the production code.
 */
function tailButtons(
  blocks: SlackBlocks,
): Array<{ action_id?: string; text?: { text?: string }; style?: string }> {
  const last = blocks[blocks.length - 1];
  if (last === undefined || last.type !== "actions" || !("elements" in last)) {
    throw new Error(`expected an actions block at the tail, got ${last?.type ?? "nothing"}`);
  }
  return last.elements;
}

describe("answer-type handler buttons", () => {
  it("appends two vote buttons for a boolean question", () => {
    const q: TriviaQuestion = {
      id: "QB",
      category: "C",
      statement: "s",
      answersFormat: "boolean",
      questionType: "fact",
      isTrue: true,
      emojis: ["⚡"],
      createdAt: 0,
    };
    const blocks = getAnswerTypeHandler(q.answersFormat).appendActionsBlock([], actionIdFn, q);
    assert.equal(blocks.length, 1);
    const buttons = tailButtons(blocks);
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].action_id, "plugin:trivia:vote:QB:true");
    assert.equal(buttons[0].text?.text, "👍 TRUE");
    assert.equal(buttons[1].action_id, "plugin:trivia:vote:QB:false");
    assert.equal(buttons[1].text?.text, "👎 FALSE");
  });

  it("appends numbered choice buttons sized to choices.length", () => {
    const q: TriviaQuestion = {
      id: "QC",
      category: "C",
      statement: "s",
      answersFormat: "choice",
      questionType: "fact",
      choices: ["The Beatles", "Led Zeppelin", "Cream"],
      correctIndex: 0,
      emojis: ["⚡"],
      createdAt: 0,
    };
    const blocks = getAnswerTypeHandler(q.answersFormat).appendActionsBlock([], actionIdFn, q);
    const buttons = tailButtons(blocks);
    assert.equal(buttons.length, 3);
    assert.equal(buttons[0].action_id, "plugin:trivia:vote:QC:0");
    assert.equal(buttons[0].text?.text, "1️⃣ The Beatles");
    assert.equal(buttons[1].action_id, "plugin:trivia:vote:QC:1");
    assert.equal(buttons[1].text?.text, "2️⃣ Led Zeppelin");
    assert.equal(buttons[2].action_id, "plugin:trivia:vote:QC:2");
    assert.equal(buttons[2].text?.text, "3️⃣ Cream");
  });

  it("appends the Answer button for a freeform question", () => {
    const q: TriviaQuestion = {
      id: "QF",
      category: "C",
      statement: "s",
      answersFormat: "freeform",
      questionType: "fact",
      expectedAnswer: "Paris",
      emojis: ["⚡"],
      createdAt: 0,
    };
    const blocks = getAnswerTypeHandler(q.answersFormat).appendActionsBlock([], actionIdFn, q);
    const buttons = tailButtons(blocks);
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].action_id, "plugin:trivia:freeform-answer:QF");
    assert.equal(buttons[0].text?.text, "Answer");
    assert.equal(buttons[0].style, "primary");
  });

  it("treats absent answersFormat as boolean (legacy rows)", () => {
    const q: TriviaQuestion = {
      id: "QL",
      category: "C",
      statement: "s",
      questionType: "fact",
      isTrue: true,
      emojis: ["⚡"],
      createdAt: 0,
    };
    const blocks = getAnswerTypeHandler(q.answersFormat).appendActionsBlock([], actionIdFn, q);
    const buttons = tailButtons(blocks);
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].action_id, "plugin:trivia:vote:QL:true");
  });
});

describe("post_questions tool", () => {
  it("posts a boolean question and stamps the record (no reactions attached)", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });

    const { deps, calls } = fakeSlackDeps({
      postResults: [{ ts: "1700000000.123456", permalink: "https://x.slack.com/p1" }],
    });
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const result = await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const body = parseToolResult(result);
    assert.equal(body.results[0].ok, true);
    assert.equal(body.results[0].permalink, "https://x.slack.com/p1");
    assert.equal(calls.postBlocksCalls.length, 1);
    assert.equal(calls.postBlocksCalls[0].channel, FIXTURE_CHANNEL);

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    assert.equal(stored.postedAt, 1700000000123);
    assert.equal(stored.messageLink, "https://x.slack.com/p1");
    assert.ok(stored.postedBlocks !== undefined);
    const last = stored.postedBlocks?.[stored.postedBlocks.length - 1];
    assert.equal(last?.type, "actions");
  });

  it("renders the worth-points line above the buttons and stamps it into postedBlocks", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1", points: 2 });

    const { deps } = fakeSlackDeps({
      postResults: [{ ts: "1700000000.123456", permalink: "https://x.slack.com/p1" }],
    });
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    const blocks = stored.postedBlocks ?? [];
    assert.equal(blocks[blocks.length - 1]?.type, "actions", "buttons stay last");
    assert.equal(blocks[blocks.length - 2]?.type, "context", "worth line sits directly above them");
  });

  it("posts no worth-points line for a question worth 1", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });

    const { deps } = fakeSlackDeps({
      postResults: [{ ts: "1700000000.123456", permalink: "https://x.slack.com/p1" }],
    });
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    const contexts = (stored.postedBlocks ?? []).filter((b) => b.type === "context");
    assert.equal(contexts.length, 0);
  });

  it("engages the posted question thread with high attention + the clarification context", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });

    const { deps } = fakeSlackDeps({
      postResults: [{ ts: "1700000000.123456", permalink: "https://x.slack.com/p1" }],
    });
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    assert.equal(sdk.engageThread.mock.calls.length, 1);
    const [channel, threadTs, opts] = sdk.engageThread.mock.calls[0];
    assert.equal(channel, FIXTURE_CHANNEL);
    assert.equal(threadTs, "1700000000.123456");
    assert.notEqual(opts.attentionLevel, "off");
    assert.equal(opts.creationContext, PENDING_QUESTION_CREATION_CONTEXT);
  });

  it("stamps liveAnswersVisible and revealResponses from the cascade default", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });

    const { deps } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    assert.equal(stored.liveAnswersVisible, true);
    assert.equal(stored.revealResponses, "yes");
    assert.equal(stored.tagPlayers, true);
  });

  it("stamps tagPlayers=false from the game tier", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });

    const { deps } = fakeSlackDeps();
    const getGames = () => fixtureGetGames().map((g) => ({ ...g, tagPlayers: false }));
    const tool = createPostQuestionsTool(data, sdk, getGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    assert.equal(stored.tagPlayers, false);
  });

  it("multi-item batch posts each question independently", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2" });

    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const result = await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [
          { questionId: "Q1", blocks: SAMPLE_BLOCKS },
          { questionId: "Q2", blocks: SAMPLE_BLOCKS },
        ],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const body = parseToolResult(result);
    assert.equal(body.results.length, 2);
    assert.equal(body.results[0].ok, true);
    assert.equal(body.results[1].ok, true);
    assert.equal(calls.postBlocksCalls.length, 2);
  });

  it("skips an already-posted question (idempotency)", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, {
      id: "Q1",
      postedAt: 1000,
      messageLink: "https://existing.slack.com/p1",
    });

    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const result = await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const body = parseToolResult(result);
    assert.equal(body.results[0].ok, true);
    assert.equal(body.results[0].permalink, "https://existing.slack.com/p1");
    assert.equal(calls.postBlocksCalls.length, 0);

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    assert.equal(stored.postedAt, 1000);
  });

  it("rejects an unknown game", async () => {
    const { sdk, dataLayer: data } = makeData();
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const result = await tool.handler(
      {
        game: "no-such-game",
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const body = parseToolResult(result);
    assert.match(body.error, /Unknown game/);
    assert.equal(calls.postBlocksCalls.length, 0);
  });

  it("returns Slack-unavailable error before any per-item work", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });

    const { deps, calls } = fakeSlackDeps({ unavailableError: "Slack disconnected" });
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const result = await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const body = parseToolResult(result);
    assert.match(body.error, /Slack disconnected/);
    assert.equal(calls.postBlocksCalls.length, 0);
  });

  it("stamps a shared batchId on every fresh item in one call", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2" });

    const { deps } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [
          { questionId: "Q1", blocks: SAMPLE_BLOCKS },
          { questionId: "Q2", blocks: SAMPLE_BLOCKS },
        ],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const stored = await data.forGame(FIXTURE_GAME_NAME).loadQuestions();
    const q1 = stored.find((q) => q.id === "Q1");
    const q2 = stored.find((q) => q.id === "Q2");
    assert.ok(q1?.batchId !== undefined && q1.batchId.length > 0);
    assert.equal(q1?.batchId, q2?.batchId);
  });
});

/** Card blocks (header → section → card) plus an image block Claude built below the card. */
const CARD_BLOCKS_WITH_IMAGE: ZodBlock[] = [
  { type: "header", text: { type: "plain_text", text: "Trivia" } },
  { type: "section", text: { type: "mrkdwn", text: "warm-up" } },
  {
    type: "card",
    title: { type: "mrkdwn", text: "📷 Landmarks" },
    body: { type: "mrkdwn", text: "Q?" },
  },
  {
    type: "image",
    image_url: "https://upload.wikimedia.org/x/thumb.jpg",
    alt_text: "A landmark photo",
  },
];

function postItem(questionId: string, blocks: ZodBlock[] = SAMPLE_BLOCKS) {
  return {
    game: FIXTURE_GAME_NAME,
    items: [{ questionId, blocks }],
    appendToPreviousBatch: undefined,
    suppress_unfurls: undefined,
  };
}

function isImageBlock(block: SlackBlocks[number]): block is ImageBlock {
  return block.type === "image" && "alt_text" in block;
}

/** Find an image block in a posted block array, or undefined. */
function findImageBlock(blocks: readonly SlackBlocks[number][]): ImageBlock | undefined {
  return blocks.find(isImageBlock);
}

describe("post_questions is medium-agnostic for images", () => {
  it("posts a Claude-supplied image block exactly once, in place, adding no second image", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "IMG1", promptMedium: "image" });
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const parsed = parseToolResult(
      await tool.handler(postItem("IMG1", CARD_BLOCKS_WITH_IMAGE), SESSION),
    );
    assert.equal(parsed.results[0].ok, true);

    // Exactly one Slack post.
    assert.equal(calls.postBlocksCalls.length, 1);
    const posted = calls.postBlocksCalls[0].blocks;
    // Exactly one image block — Claude's, hosted on Slack. The tool added none.
    assert.equal(posted.filter(isImageBlock).length, 1);
    const img = findImageBlock(posted);
    assert.deepEqual(img && "slack_file" in img ? img.slack_file : undefined, {
      id: "F-trivia-IMG1.png",
    });
    assert.equal(img?.alt_text, "A landmark photo");
    // It sits where Claude placed it — right after the card.
    const cardIdx = posted.findIndex((b) => (b as { type?: string }).type === "card");
    const imgIdx = posted.findIndex((b) => (b as { type?: string }).type === "image");
    assert.equal(imgIdx, cardIdx + 1);
  });

  it("injects no image block when the supplied blocks contain none", async () => {
    const { sdk, dataLayer: data } = makeData();
    // An image-medium question whose blocks (erroneously) omit the image block:
    // the tool does NOT compensate — it posts exactly what it was given.
    await seedQuestion(data, { id: "IMG2", promptMedium: "image" });
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const parsed = parseToolResult(await tool.handler(postItem("IMG2", SAMPLE_BLOCKS), SESSION));
    assert.equal(parsed.results[0].ok, true);
    assert.equal(calls.postBlocksCalls.length, 1);
    assert.equal(findImageBlock(calls.postBlocksCalls[0].blocks), undefined);
  });
});

/** Read the mrkdwn text of the first block, asserting it is a section block. */
function sectionText(blocks: SlackBlocks): string {
  const b = blocks[0];
  if (b === undefined || b.type !== "section" || !("text" in b) || b.text === undefined) {
    throw new Error(`expected a section block with text, got ${b?.type ?? "nothing"}`);
  }
  return b.text.text;
}

const scrollEnabledGames = () => fixtureGetGames().map((g) => ({ ...g, scrollToTop: true }));

describe("post_questions scroll-to-top trailing message", () => {
  it("posts a trailing link to the first question for a multi-question batch", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2" });

    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, scrollEnabledGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [
          { questionId: "Q1", blocks: SAMPLE_BLOCKS },
          { questionId: "Q2", blocks: SAMPLE_BLOCKS },
        ],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    // Two question posts + one trailing navigation message.
    assert.equal(calls.postBlocksCalls.length, 3);
    const trailing = calls.postBlocksCalls[2];
    assert.equal(trailing.channel, FIXTURE_CHANNEL);
    assert.equal(trailing.suppressUnfurls, true);

    const firstLink = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions()).find(
      (q) => q.id === "Q1",
    )?.messageLink;
    assert.ok(firstLink !== undefined && firstLink.length > 0);
    assert.equal(sectionText(trailing.blocks), `<${firstLink}|scroll_to_top.label>`);
  });

  it("posts no trailing message for a single-question batch", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });

    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, scrollEnabledGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q1", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    assert.equal(calls.postBlocksCalls.length, 1);
  });

  it("posts no trailing message when scrollToTop is disabled (default)", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2" });

    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [
          { questionId: "Q1", blocks: SAMPLE_BLOCKS },
          { questionId: "Q2", blocks: SAMPLE_BLOCKS },
        ],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    assert.equal(calls.postBlocksCalls.length, 2);
  });

  it("does not post a trailing message when fewer than 2 posts succeed", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2" });

    // Q1 lands a link; Q2's post throws — only one question carries a messageLink.
    const { deps, calls } = fakeSlackDeps({
      postResults: [
        { ts: "1700000000.000001", permalink: "https://x.slack.com/p1" },
        { error: "Slack rate-limited" },
      ],
    });
    const tool = createPostQuestionsTool(data, sdk, scrollEnabledGames, deps);

    const result = await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [
          { questionId: "Q1", blocks: SAMPLE_BLOCKS },
          { questionId: "Q2", blocks: SAMPLE_BLOCKS },
        ],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const body = parseToolResult(result);
    assert.equal(body.results[0].ok, true);
    assert.equal(body.results[1].ok, false);
    // Two question attempts (Q1 + the failed Q2) and NO trailing third message:
    // only one question landed a messageLink, so the 2+ gate isn't met.
    assert.equal(calls.postBlocksCalls.length, 2);
  });

  it("on append, the trailing link targets the batch's earliest message, not this fire's first", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2" });
    await seedQuestion(data, { id: "Q3" });

    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, scrollEnabledGames, deps);

    // Fresh batch: Q1, Q2.
    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [
          { questionId: "Q1", blocks: SAMPLE_BLOCKS },
          { questionId: "Q2", blocks: SAMPLE_BLOCKS },
        ],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    // Append Q3 to the same batch.
    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [{ questionId: "Q3", blocks: SAMPLE_BLOCKS }],
        appendToPreviousBatch: true,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const stored = await data.forGame(FIXTURE_GAME_NAME).loadQuestions();
    const q1Link = stored.find((q) => q.id === "Q1")?.messageLink;
    const q3Link = stored.find((q) => q.id === "Q3")?.messageLink;
    assert.ok(q1Link !== undefined && q3Link !== undefined);

    // Last post is the append fire's trailing message; it links to Q1 (batch top), not Q3.
    const lastTrailing = calls.postBlocksCalls[calls.postBlocksCalls.length - 1];
    assert.equal(sectionText(lastTrailing.blocks), `<${q1Link}|scroll_to_top.label>`);
    assert.ok(!sectionText(lastTrailing.blocks).includes(q3Link));
  });
});

/** The FOUR-BLOCK question card: header / warm-up section / card / closer context. */
const FOUR_BLOCK_CARD: ZodBlock[] = [
  { type: "header", text: { type: "plain_text", text: "Trivia time" } },
  { type: "section", text: { type: "mrkdwn", text: "warm-up" } },
  {
    type: "card",
    title: { type: "mrkdwn", text: "⚡ Science" },
    body: { type: "mrkdwn", text: "Water boils at 100°C at sea level." },
  },
  { type: "context", elements: [{ type: "mrkdwn", text: "Cast your vote below!" }] },
];

function contextBlocks(n: number): ZodBlock[] {
  return Array.from({ length: n }, (_, i) => ({
    type: "context" as const,
    elements: [{ type: "mrkdwn" as const, text: `line ${i}` }],
  }));
}

describe("post_questions question layout", () => {
  it("posts the card inside a container in container layout and stores the card form", async () => {
    const { sdk, dataLayer: data } = makeData();
    primeTriviaConfig(sdk, { games: [], questionLayout: "container" });
    await seedQuestion(data, { id: "Q1" });
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const parsed = parseToolResult(await tool.handler(postItem("Q1", FOUR_BLOCK_CARD), SESSION));
    assert.equal(parsed.results[0].ok, true);

    const posted = calls.postBlocksCalls[0].blocks;
    assert.deepEqual(
      posted.map((b) => b.type),
      ["header", "section", "container"],
    );
    const container = posted[2];
    if (container.type !== "container" || !("child_blocks" in container)) {
      throw new Error("expected a container block");
    }
    assert.deepEqual(
      container.child_blocks.map((b) => b.type),
      ["section", "context", "actions"],
    );
    const bodyChild = container.child_blocks[0];
    assert.equal(
      bodyChild.type === "section" ? bodyChild.text?.text : undefined,
      "Water boils at 100°C at sea level.",
    );

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    assert.deepEqual(
      (stored.postedBlocks ?? []).map((b) => b.type),
      ["header", "section", "card", "context", "actions"],
    );
    const update = data.forGame(FIXTURE_GAME_NAME).updateQuestion;
    assert.equal(update.mock.calls[0][1].questionLayout, "container");
  });

  it("posts the card form and stamps no layout when container layout falls back", async () => {
    const { sdk, dataLayer: data } = makeData();
    primeTriviaConfig(sdk, { games: [], questionLayout: "container" });
    await seedQuestion(data, { id: "Q1" });
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);
    const noCard = FOUR_BLOCK_CARD.filter((b) => b.type !== "card");

    await tool.handler(postItem("Q1", noCard), SESSION);

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    assert.deepEqual(calls.postBlocksCalls[0].blocks, stored.postedBlocks);
    const update = data.forGame(FIXTURE_GAME_NAME).updateQuestion;
    assert.equal("questionLayout" in update.mock.calls[0][1], false);
  });

  it("posts the stored card-form blocks and stamps no layout when the setting is absent", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(postItem("Q1", FOUR_BLOCK_CARD), SESSION);

    const stored = (await data.forGame(FIXTURE_GAME_NAME).loadQuestions())[0];
    assert.deepEqual(calls.postBlocksCalls[0].blocks, stored.postedBlocks);
    const update = data.forGame(FIXTURE_GAME_NAME).updateQuestion;
    assert.equal("questionLayout" in update.mock.calls[0][1], false);
  });

  it("refuses the whole batch when an item would exceed 50 blocks", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2", points: 2 });
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const parsed = parseToolResult(
      await tool.handler(
        {
          game: FIXTURE_GAME_NAME,
          items: [
            { questionId: "Q1", blocks: SAMPLE_BLOCKS },
            { questionId: "Q2", blocks: contextBlocks(49) },
          ],
          appendToPreviousBatch: undefined,
          suppress_unfurls: undefined,
        },
        SESSION,
      ),
    );

    assert.match(parsed.error, /No Slack posts were made, no question records were mutated/);
    assert.match(
      parsed.error,
      /items\[1\] \(questionId "Q2"\) would post 51 blocks; Slack allows at most 50 per message/,
    );
    assert.equal(calls.postBlocksCalls.length, 0);
    assert.equal(data.forGame(FIXTURE_GAME_NAME).updateQuestion.mock.calls.length, 0);
  });

  it("posts a 12-block item normally", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    const { deps, calls } = fakeSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const parsed = parseToolResult(await tool.handler(postItem("Q1", contextBlocks(12)), SESSION));

    assert.equal(parsed.results[0].ok, true);
    assert.equal(calls.postBlocksCalls.length, 1);
  });
});

const IMAGE_URL = "https://upload.wikimedia.org/x/thumb.jpg";

function hasImageUrl(blocks: readonly SlackBlocks[number][]): boolean {
  return blocks.some((b) => isImageBlock(b) && "image_url" in b);
}

function slackFileId(blocks: readonly SlackBlocks[number][]): string | undefined {
  const img = findImageBlock(blocks);
  return img && "slack_file" in img && "id" in img.slack_file ? img.slack_file.id : undefined;
}

describe("post_questions hosts images on Slack", () => {
  it("uploads every image in the batch before the first question posts", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    await seedQuestion(data, { id: "Q2" });
    const deps = createFakePostQuestionsSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);
    const otherImage: ZodBlock[] = [
      { type: "image", image_url: "https://example.test/other.png", alt_text: "other" },
    ];

    await tool.handler(
      {
        game: FIXTURE_GAME_NAME,
        items: [
          { questionId: "Q1", blocks: CARD_BLOCKS_WITH_IMAGE },
          { questionId: "Q2", blocks: otherImage },
        ],
        appendToPreviousBatch: undefined,
        suppress_unfurls: undefined,
      },
      SESSION,
    );

    const uploads = deps.uploadImage.mock.invocationCallOrder;
    const posts = deps.postBlocks.mock.invocationCallOrder;
    assert.equal(uploads.length, 2);
    assert.equal(posts.length, 2);
    assert.ok(Math.max(...uploads) < Math.min(...posts));
  });

  it("posts and stores the image as slack_file with no image_url", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    const deps = createFakePostQuestionsSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(postItem("Q1", CARD_BLOCKS_WITH_IMAGE), SESSION);

    assert.deepEqual(deps.fetchImage.mock.calls, [[IMAGE_URL]]);
    const posted = deps.postBlocks.mock.calls[0][0].blocks;
    assert.equal(slackFileId(posted), "F-trivia-Q1.png");
    assert.equal(hasImageUrl(posted), false);
    const update = data.forGame(FIXTURE_GAME_NAME).updateQuestion;
    const stored: KnownBlock[] = update.mock.calls[0][1].postedBlocks ?? [];
    assert.equal(slackFileId(stored), "F-trivia-Q1.png");
    assert.equal(hasImageUrl(stored), false);
  });

  it("fetches nothing for an already-posted item", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1", postedAt: 1700000000000 });
    const deps = createFakePostQuestionsSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(postItem("Q1", CARD_BLOCKS_WITH_IMAGE), SESSION);

    assert.equal(deps.fetchImage.mock.calls.length, 0);
    assert.equal(deps.uploadImage.mock.calls.length, 0);
  });

  it("posts the item with its image_url when the download fails", async () => {
    const { sdk, dataLayer: data } = makeData();
    await seedQuestion(data, { id: "Q1" });
    const deps = createFakePostQuestionsSlackDeps({
      fetchImage: async () => {
        throw new Error("HTTP 404");
      },
    });
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    const parsed = parseToolResult(
      await tool.handler(postItem("Q1", CARD_BLOCKS_WITH_IMAGE), SESSION),
    );

    assert.equal(parsed.results[0].ok, true);
    const img = findImageBlock(deps.postBlocks.mock.calls[0][0].blocks);
    assert.equal(img && "image_url" in img ? img.image_url : undefined, IMAGE_URL);
    assert.equal(deps.uploadImage.mock.calls.length, 0);
  });

  it("puts the slack_file image inside the container in container layout", async () => {
    const { sdk, dataLayer: data } = makeData();
    primeTriviaConfig(sdk, { games: [], questionLayout: "container" });
    await seedQuestion(data, { id: "Q1" });
    const deps = createFakePostQuestionsSlackDeps();
    const tool = createPostQuestionsTool(data, sdk, fixtureGetGames, deps);

    await tool.handler(postItem("Q1", CARD_BLOCKS_WITH_IMAGE), SESSION);

    const posted = deps.postBlocks.mock.calls[0][0].blocks;
    const container = posted[2];
    if (container.type !== "container" || !("child_blocks" in container)) {
      throw new Error("expected a container block");
    }
    assert.deepEqual(
      container.child_blocks.map((b) => b.type),
      ["section", "image", "actions"],
    );
    assert.equal(slackFileId(container.child_blocks), "F-trivia-Q1.png");
    assert.equal(hasImageUrl(container.child_blocks), false);
  });
});
