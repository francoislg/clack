import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  createTriviaDataLayer,
  FIXTURE_GAME_NAME,
  MULTI_FIXTURE_GAMES,
  type FakeTriviaDataLayer,
} from "../../testHelpers.js";
import { createFakeSdk, primeTriviaConfig } from "../../testHelpers.fakeSdk.js";
import { createSaveQuestionTool } from "./saveQuestion.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import { findSimilarQuestions, type SimilarMatch } from "../../domain/questionSimilarity.js";
import { evaluateQuestion } from "../../evaluation/evaluate.js";
import type { SimilarityCandidate } from "./similarQuestions.js";
import type { TriviaQuestion } from "../../core/types.js";

vi.mock("../../domain/questionSimilarity.js", async (orig) => ({
  ...(await orig<typeof import("../../domain/questionSimilarity.js")>()),
  findSimilarQuestions: vi.fn(),
}));

// This file covers the evaluator-unavailable word-match path.
vi.mock("../../evaluation/evaluate.js", async (orig) => ({
  ...(await orig<typeof import("../../evaluation/evaluate.js")>()),
  evaluateQuestion: vi.fn(),
}));

const SESSION = { sessionId: "test" };
const OTHER_GAME = "sandbox";
const TWO_GAMES = MULTI_FIXTURE_GAMES.slice(0, 2);
const getTwoGames = () => TWO_GAMES;

type SaveArgs = Parameters<ReturnType<typeof createSaveQuestionTool>["handler"]>[0];

function args(overrides: Partial<SaveArgs> = {}): SaveArgs {
  return {
    game: FIXTURE_GAME_NAME,
    answersFormat: "boolean",
    questionType: "fact",
    promptMedium: undefined,
    media: undefined,
    category: "Science",
    statement: "Water boils at 100C at sea level",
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
    emojis: ["💧"],
    choiceEmojis: undefined,
    ...overrides,
  };
}

function earlier(id: string, statement: string): TriviaQuestion {
  return {
    id,
    category: "Science",
    statement,
    answersFormat: "boolean",
    questionType: "fact",
    isTrue: true,
    emojis: ["💧"],
    createdAt: 1,
  };
}

function match(
  question: TriviaQuestion,
  game: string,
  cls: "nearIdentical" | "similar",
): SimilarMatch<SimilarityCandidate> {
  return {
    candidate: { question, game },
    score: {
      score: 0.8,
      overlap: 0.8,
      jaccard: 0.7,
      textJaccard: 0.7,
      sharedTerms: ["water", "boil"],
      sameAnswer: false,
      draftTermCount: 5,
      candidateTermCount: 5,
    },
    class: cls,
  };
}

const QA = earlier("a", "Water boils at one hundred degrees at sea level");
const QB = earlier("b", "At sea level, water starts boiling at 100C");

describe("save_question — duplicate gate", () => {
  let data: FakeTriviaDataLayer;
  let tool: ReturnType<typeof createSaveQuestionTool>;
  const findSimilar = vi.mocked(findSimilarQuestions);
  const evaluate = vi.mocked(evaluateQuestion);

  beforeEach(async () => {
    evaluate.mockReset();
    evaluate.mockResolvedValue({ status: "unavailable" });
    const { sdk } = createFakeSdk();
    primeTriviaConfig(sdk);
    const { dataLayer } = createTriviaDataLayer(sdk);
    data = dataLayer;
    await data.saveCategories(["Science"]);
    data.forGame(FIXTURE_GAME_NAME).loadQuestions.mockResolvedValue([QA]);
    data.forGame(OTHER_GAME).loadQuestions.mockResolvedValue([QB]);
    findSimilar.mockReset();
    findSimilar.mockReturnValue([]);
    tool = createSaveQuestionTool(data, createFakeSdk().sdk, () => null, getTwoGames);
  });

  const saveSpy = () => data.forGame(FIXTURE_GAME_NAME).saveQuestion;

  it("refuses a near-identical match, naming its id, and writes nothing", async () => {
    findSimilar.mockReturnValue([match(QA, FIXTURE_GAME_NAME, "nearIdentical")]);
    const parsed = parseToolResult(await tool.handler(args(), SESSION));
    assert.match(
      parsed.error ?? "",
      /Near-identical to an earlier question \(id "a", game "main"\)/,
    );
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("refuses a near-identical match even when notDuplicateOf names it", async () => {
    findSimilar.mockReturnValue([match(QA, FIXTURE_GAME_NAME, "nearIdentical")]);
    const parsed = parseToolResult(
      await tool.handler(args({ notDuplicateOf: [{ id: "a", reason: "different" }] }), SESSION),
    );
    assert.match(parsed.error ?? "", /id "a"/);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("refuses an unacknowledged similar match with the listed questions", async () => {
    findSimilar.mockReturnValue([match(QA, FIXTURE_GAME_NAME, "similar")]);
    const parsed = parseToolResult(await tool.handler(args(), SESSION));
    const payload = JSON.parse(parsed.error);
    assert.equal(payload.error, "similar_questions");
    assert.deepEqual(payload.unacknowledged, ["a"]);
    assert.deepEqual(payload.similar, [
      {
        id: "a",
        game: FIXTURE_GAME_NAME,
        statement: QA.statement,
        score: 0.8,
        sharedTerms: ["water", "boil"],
        sameAnswer: false,
      },
    ]);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("saves when every similar match is acknowledged, stamping both entries", async () => {
    findSimilar.mockReturnValue([
      match(QA, FIXTURE_GAME_NAME, "similar"),
      match(QB, OTHER_GAME, "similar"),
    ]);
    const acks = [
      { id: "a", reason: "asks about altitude" },
      { id: "b", reason: "asks about pressure" },
    ];
    const parsed = parseToolResult(await tool.handler(args({ notDuplicateOf: acks }), SESSION));
    assert.equal(parsed.saved, true);
    assert.deepEqual(parsed.question.notDuplicateOf, acks);
    assert.equal(saveSpy().mock.calls.length, 1);
    assert.deepEqual(saveSpy().mock.calls[0][0].notDuplicateOf, acks);
  });

  it("drops an acknowledgement of an id that was not flagged", async () => {
    findSimilar.mockReturnValue([match(QA, FIXTURE_GAME_NAME, "similar")]);
    const parsed = parseToolResult(
      await tool.handler(
        args({
          notDuplicateOf: [
            { id: "a", reason: "asks about altitude" },
            { id: "c", reason: "unrelated" },
          ],
        }),
        SESSION,
      ),
    );
    assert.equal(parsed.saved, true);
    assert.deepEqual(parsed.question.notDuplicateOf, [{ id: "a", reason: "asks about altitude" }]);
    assert.deepEqual(saveSpy().mock.calls[0][0].notDuplicateOf, [
      { id: "a", reason: "asks about altitude" },
    ]);
  });

  it("refuses when only some similar matches are acknowledged", async () => {
    findSimilar.mockReturnValue([
      match(QA, FIXTURE_GAME_NAME, "similar"),
      match(QB, OTHER_GAME, "similar"),
    ]);
    const parsed = parseToolResult(
      await tool.handler(args({ notDuplicateOf: [{ id: "a", reason: "different" }] }), SESSION),
    );
    const payload = JSON.parse(parsed.error);
    assert.equal(payload.error, "similar_questions");
    assert.deepEqual(payload.unacknowledged, ["b"]);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("lists at most 10 similar questions and saves once those 10 are acknowledged", async () => {
    const many = Array.from({ length: 11 }, (_, i) =>
      match(earlier(`s${i}`, `Similar statement number ${i}`), FIXTURE_GAME_NAME, "similar"),
    );
    findSimilar.mockReturnValue(many);
    const listedIds = many.slice(0, 10).map((m) => m.candidate.question.id);

    const refused = JSON.parse(parseToolResult(await tool.handler(args(), SESSION)).error);
    assert.equal(refused.error, "similar_questions");
    assert.deepEqual(
      refused.similar.map((row: { id: string }) => row.id),
      listedIds,
    );
    assert.deepEqual(refused.unacknowledged, listedIds);
    assert.equal(saveSpy().mock.calls.length, 0);

    const acks = listedIds.map((id) => ({ id, reason: `differs from ${id}` }));
    const parsed = parseToolResult(await tool.handler(args({ notDuplicateOf: acks }), SESSION));
    assert.equal(parsed.saved, true);
    assert.deepEqual(parsed.question.notDuplicateOf, acks);
    assert.equal(saveSpy().mock.calls.length, 1);
  });

  it("passes an earlier question from another season as a candidate", async () => {
    const otherSeason: TriviaQuestion = { ...QA, id: "old", season: "spring-2025" };
    data.forGame(FIXTURE_GAME_NAME).loadQuestions.mockResolvedValue([otherSeason]);

    const parsed = parseToolResult(await tool.handler(args(), SESSION));

    assert.equal(parsed.saved, true);
    assert.equal(parsed.question.season, undefined);
    const [, candidates] = findSimilar.mock.calls[0];
    assert.deepEqual(candidates, [
      { question: otherSeason, game: FIXTURE_GAME_NAME },
      { question: QB, game: OTHER_GAME },
    ]);
  });

  it("saves with no notDuplicateOf key when nothing matches", async () => {
    const parsed = parseToolResult(await tool.handler(args(), SESSION));
    assert.equal(parsed.saved, true);
    assert.equal("notDuplicateOf" in parsed.question, false);
    assert.equal("notDuplicateOf" in saveSpy().mock.calls[0][0], false);
  });

  it("scores the draft against candidates from every game", async () => {
    const parsed = parseToolResult(await tool.handler(args(), SESSION));
    assert.equal(parsed.saved, true);
    // The evaluator gathers its candidates first; the unavailable fallback scores again.
    assert.equal(findSimilar.mock.calls.length, 2);
    assert.equal(findSimilar.mock.calls[0][3], "listed");
    const [draft, candidates, , minClass] = findSimilar.mock.calls[1];
    assert.equal(draft.statement, parsed.question.statement);
    assert.deepEqual(candidates, [
      { question: QA, game: FIXTURE_GAME_NAME },
      { question: QB, game: OTHER_GAME },
    ]);
    assert.equal(minClass, "similar");
    // Candidates load once for both scorings; the game's own read also feeds recent subjects.
    assert.equal(data.forGame(FIXTURE_GAME_NAME).loadQuestions.mock.calls.length, 2);
    assert.equal(data.forGame(OTHER_GAME).loadQuestions.mock.calls.length, 1);
  });

  it("skips the gate for an image+freeform draft", async () => {
    const parsed = parseToolResult(
      await tool.handler(
        args({
          answersFormat: "freeform",
          isTrue: undefined,
          promptMedium: "image",
          media: {
            kind: "image",
            url: "https://upload.wikimedia.org/x/thumb.jpg",
            altText: "A photograph of the Eiffel Tower",
            subjectId: "wikidata:Q243",
            title: "Eiffel Tower",
          },
          expectedAnswer: "Eiffel Tower",
          freeformAnswerShape: "name",
        }),
        SESSION,
      ),
    );
    assert.equal(parsed.saved, true);
    assert.equal(findSimilar.mock.calls.length, 0);
  });

  it("rejects a blank notDuplicateOf reason at the schema", () => {
    const parsed = z.object(tool.inputSchema).safeParse({
      ...args(),
      notDuplicateOf: [{ id: "a", reason: "   " }],
    });
    assert.equal(parsed.success, false);
  });

  it("describes the gate and how to answer a refusal", () => {
    assert.match(tool.description, /EVALUATOR GATE/);
    assert.match(tool.description, /near-identical question is refused outright/);
    assert.match(tool.description, /until `notDuplicateOf` names every listed id/);
  });
});
