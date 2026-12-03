import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { createTriviaDataLayer, type FakeTriviaDataLayer } from "../../testHelpers.js";
import { createFakeSdk } from "../../testHelpers.fakeSdk.js";
import type { TriviaQuestion } from "../../core/types.js";
import {
  findSimilarQuestions,
  type SimilarityScore,
  type SimilarMatch,
} from "../../domain/questionSimilarity.js";
import {
  gatherDuplicateCandidates,
  isSimilaritySubject,
  loadSimilarityCandidates,
  MAX_EVALUATOR_CANDIDATES,
  type SimilarityCandidate,
  toSimilarityDraft,
  toSimilaritySummary,
} from "./similarQuestions.js";

vi.mock("../../domain/questionSimilarity.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../domain/questionSimilarity.js")>()),
  findSimilarQuestions: vi.fn(),
}));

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

function freeform(id: string, statement: string, expectedAnswer: string): TriviaQuestion {
  return {
    id,
    category: "Riddles",
    statement,
    answersFormat: "freeform",
    expectedAnswer,
    emojis: ["🧩"],
    createdAt: 500,
  };
}

function candidate(question: TriviaQuestion): SimilarityCandidate {
  return { question, game: "main" };
}

const matchScore: SimilarityScore = {
  score: 0.5,
  overlap: 0.5,
  jaccard: 0.4,
  textJaccard: 0.3,
  sharedTerms: ["egg"],
  sameAnswer: true,
  draftTermCount: 6,
  candidateTermCount: 6,
};

function match(
  question: TriviaQuestion,
  cls: SimilarMatch<SimilarityCandidate>["class"],
): SimilarMatch<SimilarityCandidate> {
  return { candidate: candidate(question), score: matchScore, class: cls };
}

describe("gatherDuplicateCandidates", () => {
  const eggDraft = freeform(
    "draft",
    "Which breakfast item has to be cracked open before it is any use?",
    "Egg",
  );

  it("asks for listed-or-stronger matches of the draft's similarity draft", () => {
    const earlier = candidate(
      freeform("e1", "What must you break before you can use it?", "An egg"),
    );
    vi.mocked(findSimilarQuestions).mockReturnValue([]);

    gatherDuplicateCandidates(eggDraft, [earlier]);

    expect(findSimilarQuestions).toHaveBeenCalledWith(
      toSimilarityDraft(eggDraft),
      [earlier],
      expect.any(Function),
      "listed",
    );
    const toDraft = vi.mocked(findSimilarQuestions).mock.calls[0][2];
    assert.deepEqual(toDraft(earlier), toSimilarityDraft(earlier.question));
  });

  it("returns a near-identical match as nearIdentical and keeps it out of judged", () => {
    const twin = match(freeform("t1", eggDraft.statement, "Egg"), "nearIdentical");
    const similar = match(
      freeform("s1", "Which breakfast item must be cracked?", "Egg"),
      "similar",
    );
    vi.mocked(findSimilarQuestions).mockReturnValue([twin, similar]);

    const { nearIdentical, judged } = gatherDuplicateCandidates(eggDraft, []);

    assert.equal(nearIdentical, twin);
    assert.deepEqual(judged, [similar]);
  });

  it("keeps similar and listed matches in the order returned, with no near-identical", () => {
    const similar = match(
      freeform("s1", "Which breakfast item must be cracked?", "Egg"),
      "similar",
    );
    const listed = match(
      freeform("l1", "What must you break before you can use it?", "Egg"),
      "listed",
    );
    vi.mocked(findSimilarQuestions).mockReturnValue([similar, listed]);

    const { nearIdentical, judged } = gatherDuplicateCandidates(eggDraft, []);

    assert.equal(nearIdentical, undefined);
    assert.deepEqual(judged, [similar, listed]);
  });

  it("caps the judged questions at MAX_EVALUATOR_CANDIDATES", () => {
    const listed = Array.from({ length: 25 }, (_, i) =>
      match(freeform(`e${i}`, `Riddle number ${i}?`, "Egg"), "listed"),
    );
    vi.mocked(findSimilarQuestions).mockReturnValue(listed);

    const { judged } = gatherDuplicateCandidates(eggDraft, []);

    assert.equal(MAX_EVALUATOR_CANDIDATES, 20);
    assert.deepEqual(judged, listed.slice(0, 20));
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
