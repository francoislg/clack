import { describe, it, beforeEach } from "vitest";
import assert from "node:assert/strict";
import {
  createTriviaDataLayer,
  multiFixtureGetGames,
  type FakeTriviaDataLayer,
} from "../../testHelpers.js";
import { createFakeSdk, primeTriviaConfig } from "../../testHelpers.fakeSdk.js";
import type { TriviaQuestion } from "../../core/types.js";
import { createFindPreviousQuestionsTool } from "./findPreviousQuestions.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";

const SESSION = { sessionId: "test" };

const futureRiddle: TriviaQuestion = {
  id: "future",
  category: "Riddles",
  statement: "I'm always ahead of you, yet you can never catch up to me. What am I?",
  answersFormat: "freeform",
  expectedAnswer: "The future",
  acceptableAnswers: ["Tomorrow"],
  emojis: ["🔮"],
  createdAt: 100,
  postedAt: 150,
};

const unrelated: TriviaQuestion = {
  id: "everest",
  category: "Geography",
  statement: "Mount Everest is the tallest mountain on Earth.",
  isTrue: true,
  emojis: ["⛰️"],
  createdAt: 200,
};

const FUTURE_DRAFT = {
  statement: "I'm always ahead of you, yet you can never reach me or see me. What am I?",
  answer: "the future",
};

describe("find_previous_questions similarTo duplicate search (integration)", () => {
  let data: FakeTriviaDataLayer;

  beforeEach(() => {
    const { sdk } = createFakeSdk();
    primeTriviaConfig(sdk);
    const { dataLayer } = createTriviaDataLayer(sdk);
    data = dataLayer;
  });

  function buildTool() {
    return createFindPreviousQuestionsTool(data, multiFixtureGetGames, { similaritySearch: true });
  }

  function args(
    over: Partial<Parameters<ReturnType<typeof buildTool>["handler"]>[0]>,
  ): Parameters<ReturnType<typeof buildTool>["handler"]>[0] {
    return {
      games: undefined,
      categories: undefined,
      seasons: undefined,
      keywords: undefined,
      match: undefined,
      posted: undefined,
      recentBatchFromNow: undefined,
      limit: undefined,
      includeRevealBlocks: undefined,
      similarTo: undefined,
      ...over,
    };
  }

  it("ranks a reworded riddle with the same answer first and hides the answer key", async () => {
    data.forGame("main").loadQuestions.mockResolvedValue([unrelated, futureRiddle]);

    const parsed = parseToolResult(
      await buildTool().handler(args({ similarTo: FUTURE_DRAFT }), SESSION),
    );

    const first = parsed.questions[0];
    assert.equal(first.id, "future");
    assert.equal(first.game, "main");
    assert.equal(first.similarity.sameAnswer, true);
    assert.ok(first.similarity.sharedTerms.length > 0);
    assert.equal(Object.prototype.hasOwnProperty.call(first, "expectedAnswer"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(first, "acceptableAnswers"), false);
    assert.equal(parsed.scope, "every game and season");
    assert.equal(Object.prototype.hasOwnProperty.call(parsed, "ignoredFilters"), false);
  });

  it("ignores a seasons filter and reports it under ignoredFilters", async () => {
    data
      .forGame("main")
      .loadQuestions.mockResolvedValue([{ ...futureRiddle, season: "spring-2025" }]);

    const parsed = parseToolResult(
      await buildTool().handler(args({ seasons: ["current"], similarTo: FUTURE_DRAFT }), SESSION),
    );

    assert.deepEqual(
      parsed.questions.map((q: { id: string }) => q.id),
      ["future"],
    );
    assert.deepEqual(parsed.ignoredFilters, ["seasons"]);
  });

  it("returns a staged question from another game with its game", async () => {
    const staged: TriviaQuestion = { ...futureRiddle, postedAt: undefined };
    data.forGame("main").loadQuestions.mockResolvedValue([unrelated]);
    data.forGame("sandbox").loadQuestions.mockResolvedValue([staged]);

    const parsed = parseToolResult(
      await buildTool().handler(args({ similarTo: FUTURE_DRAFT }), SESSION),
    );

    const row = parsed.questions.find((q: { id: string }) => q.id === "future");
    assert.ok(row, "staged question missing from results");
    assert.equal(row.game, "sandbox");
    assert.equal(Object.prototype.hasOwnProperty.call(row, "postedAt"), false);
  });

  it("matches an image boolean claim and never returns a templated image choice prompt", async () => {
    const flagClaim: TriviaQuestion = {
      id: "flag",
      category: "Geography",
      statement: "This flag belongs to Ecuador, the country named after the equator",
      answersFormat: "boolean",
      promptMedium: "image",
      isTrue: true,
      emojis: ["🇪🇨"],
      createdAt: 300,
    };
    const landmark: TriviaQuestion = {
      id: "landmark",
      category: "Geography",
      statement: "Which landmark is shown?",
      answersFormat: "choice",
      promptMedium: "image",
      choices: ["Eiffel Tower", "Big Ben"],
      correctIndex: 0,
      emojis: ["🗼"],
      createdAt: 400,
    };
    data.forGame("main").loadQuestions.mockResolvedValue([flagClaim, landmark]);
    const tool = buildTool();

    const flag = parseToolResult(
      await tool.handler(
        args({
          similarTo: { statement: "This flag belongs to Ecuador, a country named for the equator" },
        }),
        SESSION,
      ),
    );
    assert.ok(flag.questions.some((q: { id: string }) => q.id === "flag"));

    const shown = parseToolResult(
      await tool.handler(args({ similarTo: { statement: "Which landmark is shown?" } }), SESSION),
    );
    assert.equal(
      shown.questions.some((q: { id: string }) => q.id === "landmark"),
      false,
    );
  });
});
