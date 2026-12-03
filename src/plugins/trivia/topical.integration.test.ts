import { describe, it, beforeEach } from "vitest";
import assert from "node:assert/strict";
import {
  createTriviaDataLayer,
  FIXTURE_GAME_NAME,
  fixtureGetGames,
  type FakeTriviaDataLayer,
} from "./testHelpers.js";
import { createFakeSdk, primeTriviaConfig } from "./testHelpers.fakeSdk.js";
import { createGetIdeasTool } from "./tools/questions/getIdeas.js";
import { createSaveQuestionTool } from "./tools/questions/saveQuestion.js";
import { parseToolResult } from "../../plugins-sdk/testHelpers.js";
import type { TriviaConfig } from "./core/configTypes.js";

const SESSION = { sessionId: "test" };

function makeConfig(trivia?: TriviaConfig): TriviaConfig {
  return trivia ?? {};
}

describe("topical-question end-to-end flow", () => {
  let data: FakeTriviaDataLayer;

  beforeEach(async () => {
    const { sdk } = createFakeSdk();
    primeTriviaConfig(sdk);
    const { dataLayer: dataLayer_ } = createTriviaDataLayer(sdk);
    data = dataLayer_;
    await data.saveCategories(["Music", "Politics", "Tech"]);
  });

  it("get_ideas with topical-only weights rolls suggestedQuestionType='topical' every time", async () => {
    const cfg = makeConfig({
      questionType: { fact: 0, topical: 1, prediction: 0 },
    });
    const getIdeas = createGetIdeasTool(data, () => cfg, fixtureGetGames);
    for (let i = 0; i < 20; i++) {
      const r = parseToolResult(
        await getIdeas.handler({ game: FIXTURE_GAME_NAME, slot: undefined }, SESSION),
      );
      assert.equal(r.suggestedQuestionType, "topical");
    }
  });

  it("get_ideas with contexts configured returns a permutation in contextPriority", async () => {
    const cfg = makeConfig({
      contexts: [{ name: "Local", weight: 5 }, { name: "International", weight: 1 }, { name: "" }],
    });
    const getIdeas = createGetIdeasTool(data, () => cfg, fixtureGetGames);
    const r = parseToolResult(
      await getIdeas.handler({ game: FIXTURE_GAME_NAME, slot: undefined }, SESSION),
    );
    assert.ok(Array.isArray(r.contextPriority), "contextPriority should be returned");
    assert.equal(r.contextPriority.length, 3);
    assert.deepEqual([...r.contextPriority].sort(), ["", "International", "Local"]);
  });

  it("get_ideas without contexts configured omits contextPriority", async () => {
    const cfg = makeConfig({});
    const getIdeas = createGetIdeasTool(data, () => cfg, fixtureGetGames);
    const r = parseToolResult(
      await getIdeas.handler({ game: FIXTURE_GAME_NAME, slot: undefined }, SESSION),
    );
    assert.equal(r.contextPriority, undefined);
  });

  it("save_question stores topical fields end-to-end", async () => {
    const cfg = makeConfig({
      questionType: { fact: 0, topical: 1, prediction: 0 },
      contexts: [{ name: "Local" }],
    });
    const saveQuestion = createSaveQuestionTool(
      data,
      createFakeSdk().sdk,
      () => cfg,
      fixtureGetGames,
    );
    const saved = parseToolResult(
      await saveQuestion.handler(
        {
          game: FIXTURE_GAME_NAME,
          answersFormat: "boolean",
          promptMedium: undefined,
          media: undefined,
          questionType: "topical",
          category: "Music",
          statement: "Drake released a surprise album on Tuesday.",
          isTrue: true,
          sourceUrl: "https://example.com/news/drake-album",
          eventDate: "2026-05-19",
          context: "Local",
          choices: undefined,
          correctIndex: undefined,
          expectedAnswer: undefined,
          acceptableAnswers: undefined,
          gradingNotes: undefined,
          freeformAnswerShape: undefined,
          suggestedDifficulty: "Medium",
          difficulty: 7,
          points: undefined,
          slot: undefined,
          hint: undefined,
          notDuplicateOf: undefined,
          choiceEmojis: undefined,
          emojis: ["🎤"],
        },
        SESSION,
      ),
    );
    assert.equal(saved.saved, true);
    assert.equal(saved.question.questionType, "topical");
    assert.equal(saved.question.answersFormat, "boolean");
    assert.equal(saved.question.sourceUrl, "https://example.com/news/drake-album");
    assert.equal(saved.question.eventDate, "2026-05-19");
    assert.equal(saved.question.context, "Local");
  });

  it("save_question rejects topical question with no sourceUrl", async () => {
    const cfg = makeConfig({});
    const saveQuestion = createSaveQuestionTool(
      data,
      createFakeSdk().sdk,
      () => cfg,
      fixtureGetGames,
    );
    const r = parseToolResult(
      await saveQuestion.handler(
        {
          game: FIXTURE_GAME_NAME,
          answersFormat: "boolean",
          promptMedium: undefined,
          media: undefined,
          questionType: "topical",
          category: "Music",
          statement: "A recent newsworthy thing happened.",
          isTrue: true,
          sourceUrl: undefined,
          eventDate: undefined,
          context: undefined,
          choices: undefined,
          correctIndex: undefined,
          expectedAnswer: undefined,
          acceptableAnswers: undefined,
          gradingNotes: undefined,
          freeformAnswerShape: undefined,
          suggestedDifficulty: undefined,
          difficulty: undefined,
          points: undefined,
          slot: undefined,
          hint: undefined,
          notDuplicateOf: undefined,
          choiceEmojis: undefined,
          emojis: ["📰"],
        },
        SESSION,
      ),
    );
    assert.match(r.error, /sourceUrl/i);
  });

  it("save_question rejects fact question that includes sourceUrl", async () => {
    const cfg = makeConfig({});
    const saveQuestion = createSaveQuestionTool(
      data,
      createFakeSdk().sdk,
      () => cfg,
      fixtureGetGames,
    );
    const r = parseToolResult(
      await saveQuestion.handler(
        {
          game: FIXTURE_GAME_NAME,
          answersFormat: "boolean",
          promptMedium: undefined,
          media: undefined,
          questionType: "fact",
          category: "Music",
          statement: "The Beatles came from Liverpool.",
          isTrue: true,
          sourceUrl: "https://en.wikipedia.org/wiki/The_Beatles",
          eventDate: undefined,
          context: undefined,
          choices: undefined,
          correctIndex: undefined,
          expectedAnswer: undefined,
          acceptableAnswers: undefined,
          gradingNotes: undefined,
          freeformAnswerShape: undefined,
          suggestedDifficulty: undefined,
          difficulty: undefined,
          points: undefined,
          slot: undefined,
          hint: undefined,
          notDuplicateOf: undefined,
          choiceEmojis: undefined,
          emojis: ["🎶"],
        },
        SESSION,
      ),
    );
    assert.match(r.error, /"sourceUrl" is not permitted on fact questions/i);
  });

  it("save_question rejects context value not in configured contexts list", async () => {
    const cfg = makeConfig({
      contexts: [{ name: "Local" }],
    });
    const saveQuestion = createSaveQuestionTool(
      data,
      createFakeSdk().sdk,
      () => cfg,
      fixtureGetGames,
    );
    const r = parseToolResult(
      await saveQuestion.handler(
        {
          game: FIXTURE_GAME_NAME,
          answersFormat: "boolean",
          promptMedium: undefined,
          media: undefined,
          questionType: "fact",
          category: "Music",
          statement: "A perfectly normal fact about music.",
          isTrue: true,
          sourceUrl: undefined,
          eventDate: undefined,
          context: "International",
          choices: undefined,
          correctIndex: undefined,
          expectedAnswer: undefined,
          acceptableAnswers: undefined,
          gradingNotes: undefined,
          freeformAnswerShape: undefined,
          suggestedDifficulty: undefined,
          difficulty: undefined,
          points: undefined,
          slot: undefined,
          hint: undefined,
          notDuplicateOf: undefined,
          choiceEmojis: undefined,
          emojis: ["🎵"],
        },
        SESSION,
      ),
    );
    assert.match(r.error, /not in the active contexts list/i);
  });
});
