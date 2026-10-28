import { describe, it, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { createTriviaDataLayer, type FakeTriviaDataLayer } from "../../testHelpers.js";
import { createFakeSdk } from "../../testHelpers.fakeSdk.js";
import type { TriviaQuestion } from "../../core/types.js";
import {
  isSimilaritySubject,
  loadSimilarityCandidates,
  toSimilarityDraft,
  toSimilaritySummary,
} from "./similarQuestions.js";

const booleanQuestion: TriviaQuestion = {
  id: "b1",
  category: "Music",
  statement: "Mozart composed The Magic Flute in 1791.",
  isTrue: true,
  emojis: ["🎼"],
  createdAt: 100,
};

const freeformQuestion: TriviaQuestion = {
  id: "f1",
  category: "Philosophy",
  statement: "What never comes but is always on its way?",
  answersFormat: "freeform",
  expectedAnswer: "The future",
  acceptableAnswers: ["Tomorrow"],
  emojis: ["🔮"],
  createdAt: 200,
};

const imageChoiceQuestion: TriviaQuestion = {
  id: "ic1",
  category: "Animals",
  statement: "Which animal is pictured?",
  answersFormat: "choice",
  promptMedium: "image",
  choices: ["Cat", "Dog"],
  correctIndex: 0,
  emojis: ["🐾"],
  createdAt: 300,
};

const imageBooleanQuestion: TriviaQuestion = {
  id: "ib1",
  category: "Geography",
  statement: "The pictured mountain is Mount Everest.",
  answersFormat: "boolean",
  promptMedium: "image",
  isTrue: false,
  emojis: ["⛰️"],
  createdAt: 400,
};

describe("isSimilaritySubject", () => {
  it("is true for a text-medium choice question", () => {
    assert.equal(isSimilaritySubject({ promptMedium: "text", answersFormat: "choice" }), true);
  });

  it("is true for an image boolean question", () => {
    assert.equal(isSimilaritySubject({ promptMedium: "image", answersFormat: "boolean" }), true);
  });

  it("is false for an image choice question", () => {
    assert.equal(isSimilaritySubject({ promptMedium: "image", answersFormat: "choice" }), false);
  });

  it("is false for an image freeform question", () => {
    assert.equal(isSimilaritySubject({ promptMedium: "image", answersFormat: "freeform" }), false);
  });
});

describe("toSimilarityDraft", () => {
  it("carries a keyed freeform question's expected and acceptable answers", () => {
    assert.deepEqual(toSimilarityDraft(freeformQuestion), {
      statement: freeformQuestion.statement,
      answers: ["The future", "Tomorrow"],
    });
  });

  it("carries no answers for a boolean question", () => {
    assert.deepEqual(toSimilarityDraft(booleanQuestion).answers, []);
  });
});

describe("loadSimilarityCandidates", () => {
  let data: FakeTriviaDataLayer;

  beforeEach(() => {
    const { sdk } = createFakeSdk();
    const { dataLayer } = createTriviaDataLayer(sdk);
    data = dataLayer;
  });

  it("tags each game's similarity subjects with their game, in game order", async () => {
    data.forGame("main").loadQuestions.mockResolvedValue([booleanQuestion, imageChoiceQuestion]);
    data
      .forGame("sandbox")
      .loadQuestions.mockResolvedValue([freeformQuestion, imageBooleanQuestion]);

    const candidates = await loadSimilarityCandidates(data, ["main", "sandbox"]);

    assert.deepEqual(candidates, [
      { question: booleanQuestion, game: "main" },
      { question: freeformQuestion, game: "sandbox" },
      { question: imageBooleanQuestion, game: "sandbox" },
    ]);
    assert.equal(data.forGame("main").loadQuestions.mock.calls.length, 1);
    assert.equal(data.forGame("sandbox").loadQuestions.mock.calls.length, 1);
  });
});

describe("toSimilaritySummary", () => {
  it("keeps only the score, shared terms and answer match", () => {
    assert.deepEqual(
      toSimilaritySummary({
        score: 0.67,
        overlap: 0.6667,
        jaccard: 0.5,
        textJaccard: 0.4,
        sharedTerms: ["future", "ahead"],
        sameAnswer: true,
        draftTermCount: 6,
        candidateTermCount: 7,
      }),
      { score: 0.67, sharedTerms: ["future", "ahead"], sameAnswer: true },
    );
  });
});
