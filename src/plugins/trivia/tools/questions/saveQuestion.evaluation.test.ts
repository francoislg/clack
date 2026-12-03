import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import {
  createTriviaDataLayer,
  FIXTURE_GAME_NAME,
  MULTI_FIXTURE_GAMES,
  type FakeTriviaDataLayer,
} from "../../testHelpers.js";
import { createFakeSdk, primeTriviaConfig, type FakeSdk } from "../../testHelpers.fakeSdk.js";
import { createSaveQuestionTool } from "./saveQuestion.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import { findSimilarQuestions, type SimilarMatch } from "../../domain/questionSimilarity.js";
import { evaluateQuestion } from "../../evaluation/evaluate.js";
import type {
  EvaluationFailure,
  EvaluationOutcome,
  RecentSubject,
} from "../../evaluation/types.js";
import type { SimilarityCandidate } from "./similarQuestions.js";
import type { TriviaGame } from "../../core/configTypes.js";
import type { TriviaQuestion } from "../../core/types.js";

vi.mock("../../domain/questionSimilarity.js", async (orig) => ({
  ...(await orig<typeof import("../../domain/questionSimilarity.js")>()),
  findSimilarQuestions: vi.fn(),
}));

vi.mock("../../evaluation/evaluate.js", async (orig) => ({
  ...(await orig<typeof import("../../evaluation/evaluate.js")>()),
  evaluateQuestion: vi.fn(),
}));

const SESSION = { sessionId: "test" };
const OTHER_GAME = "sandbox";
const SPACED_GAMES: TriviaGame[] = [
  { ...MULTI_FIXTURE_GAMES[0], subjectSpacing: { window: 2 } },
  MULTI_FIXTURE_GAMES[1],
];

type SaveArgs = Parameters<ReturnType<typeof createSaveQuestionTool>["handler"]>[0];

type ReportedFailure = EvaluationFailure & {
  game?: string;
  statement?: string;
  recentQuestions?: RecentSubject[];
};

interface RefusalPayload {
  error: string;
  failures: ReportedFailure[];
  instruction: string;
}

function args(overrides: Partial<SaveArgs> = {}): SaveArgs {
  return {
    game: FIXTURE_GAME_NAME,
    answersFormat: "choice",
    questionType: "fact",
    promptMedium: undefined,
    media: undefined,
    category: "Science",
    statement: "Which planet is closest to the Sun?",
    isTrue: undefined,
    sourceUrl: undefined,
    eventDate: undefined,
    context: undefined,
    choices: ["Venus", "Mars", "Mercury", "Earth"],
    correctIndex: 2,
    expectedAnswer: undefined,
    acceptableAnswers: undefined,
    gradingNotes: undefined,
    freeformAnswerShape: undefined,
    suggestedDifficulty: "Hard",
    difficulty: undefined,
    points: undefined,
    slot: undefined,
    hint: undefined,
    notDuplicateOf: undefined,
    emojis: ["🪐"],
    choiceEmojis: undefined,
    ...overrides,
  };
}

function earlier(
  id: string,
  statement: string,
  createdAt: number,
  subject?: string,
): TriviaQuestion {
  return {
    id,
    category: "Science",
    statement,
    answersFormat: "choice",
    questionType: "fact",
    choices: ["Mercury", "Venus", "Mars"],
    correctIndex: 0,
    emojis: ["🪐"],
    createdAt,
    ...(subject !== undefined ? { subject } : {}),
  };
}

function match(
  question: TriviaQuestion,
  game: string,
  cls: "nearIdentical" | "similar" | "listed",
): SimilarMatch<SimilarityCandidate> {
  return {
    candidate: { question, game },
    score: {
      score: 0.6,
      overlap: 0.6,
      jaccard: 0.5,
      textJaccard: 0.5,
      sharedTerms: ["planet", "sun"],
      sameAnswer: cls === "listed",
      draftTermCount: 5,
      candidateTermCount: 5,
    },
    class: cls,
  };
}

const QA = earlier("a", "Which planet orbits nearest the Sun?", 3, "Mercury");
const QB = earlier("b", "Name the smallest planet in the solar system", 2, "Planets");
const QC = earlier("c", "Which planet has the shortest year?", 1, "Orbits");
const QX = earlier("x", "Which planet is hottest?", 5, "Venus");

const PASSED_EVALUATION = {
  status: "evaluated" as const,
  model: "sonnet",
  duplicates: [{ id: "a", verdict: "unrelated" as const, reason: "different angle" }],
  sameSubjectAs: [],
};

function evaluated(failures: EvaluationFailure[]): EvaluationOutcome {
  return { status: "evaluated", subject: "Mercury", failures, evaluation: PASSED_EVALUATION };
}

describe("save_question — evaluator gate", () => {
  let data: FakeTriviaDataLayer;
  let sdk: FakeSdk;
  let tool: ReturnType<typeof createSaveQuestionTool>;
  const findSimilar = vi.mocked(findSimilarQuestions);
  const evaluate = vi.mocked(evaluateQuestion);

  beforeEach(async () => {
    ({ sdk } = createFakeSdk());
    primeTriviaConfig(sdk);
    const { dataLayer } = createTriviaDataLayer(sdk);
    data = dataLayer;
    await data.saveCategories(["Science"]);
    data.forGame(FIXTURE_GAME_NAME).loadQuestions.mockResolvedValue([QA, QB, QC]);
    data.forGame(OTHER_GAME).loadQuestions.mockResolvedValue([QX]);
    findSimilar.mockReset();
    findSimilar.mockReturnValue([
      match(QA, FIXTURE_GAME_NAME, "similar"),
      match(QX, OTHER_GAME, "listed"),
    ]);
    evaluate.mockReset();
    evaluate.mockResolvedValue(evaluated([]));
    tool = createSaveQuestionTool(
      data,
      sdk,
      () => null,
      () => SPACED_GAMES,
    );
  });

  const saveSpy = () => data.forGame(FIXTURE_GAME_NAME).saveQuestion;

  async function refusal(): Promise<RefusalPayload> {
    const parsed = parseToolResult(await tool.handler(args(), SESSION));
    return JSON.parse(parsed.error);
  }

  it("sends the handler's input, the bucket, judged candidates and the game's recent subjects", async () => {
    const acks = [{ id: "x", reason: "asks about temperature" }];
    await tool.handler(args({ notDuplicateOf: acks }), SESSION);

    assert.equal(evaluate.mock.calls.length, 1);
    const [askClaude, request] = evaluate.mock.calls[0];
    assert.equal(askClaude, sdk.askClaude);
    assert.equal(request.statement, "Which planet is closest to the Sun?");
    assert.equal(request.category, "Science");
    assert.equal(request.answersFormat, "choice");
    assert.deepEqual(request.input, {
      kind: "options",
      options: ["Venus", "Mars", "Mercury", "Earth"],
      correctIndex: 2,
    });
    assert.equal(request.bucket, "Hard");
    assert.deepEqual(
      request.candidates.map((c) => c.id),
      ["a", "x"],
    );
    assert.equal(request.candidates[1].statement, QX.statement);
    assert.deepEqual(request.acknowledgements, acks);
    assert.deepEqual(request.recentSubjects, [
      { id: "a", subject: "Mercury" },
      { id: "b", subject: "Planets" },
    ]);
  });

  it("refuses a tell failure with its numbers and writes nothing", async () => {
    evaluate.mockResolvedValue(
      evaluated([{ check: "tell", share: 0.7, limit: 0.45, reason: "only long option" }]),
    );
    const payload = await refusal();
    assert.equal(payload.error, "evaluator_refused");
    assert.deepEqual(payload.failures, [
      { check: "tell", share: 0.7, limit: 0.45, reason: "only long option" },
    ]);
    assert.match(payload.instruction, /re-roll from get_ideas/);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("refuses a doubt failure with its ceiling and bucket", async () => {
    const doubt: EvaluationFailure = {
      check: "doubt",
      share: 0.8,
      ceiling: 0.4,
      bucket: "Hard",
      reason: "widely known",
    };
    evaluate.mockResolvedValue(evaluated([doubt]));
    const payload = await refusal();
    assert.deepEqual(payload.failures, [doubt]);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("names the earlier question's game and statement on a duplicate failure", async () => {
    evaluate.mockResolvedValue(evaluated([{ check: "duplicate", id: "x", reason: "same fact" }]));
    const payload = await refusal();
    assert.deepEqual(payload.failures, [
      {
        check: "duplicate",
        id: "x",
        reason: "same fact",
        game: OTHER_GAME,
        statement: QX.statement,
      },
    ]);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("names the matching recent questions on a subject failure", async () => {
    evaluate.mockResolvedValue(evaluated([{ check: "subject", subject: "Mercury", ids: ["a"] }]));
    const payload = await refusal();
    assert.deepEqual(payload.failures, [
      {
        check: "subject",
        subject: "Mercury",
        ids: ["a"],
        recentQuestions: [{ id: "a", subject: "Mercury" }],
      },
    ]);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("reports tell and doubt failures together", async () => {
    evaluate.mockResolvedValue(
      evaluated([
        { check: "tell", share: 0.6, limit: 0.45, reason: "tell" },
        { check: "doubt", share: 0.9, ceiling: 0.4, bucket: "Hard", reason: "doubt" },
      ]),
    );
    const payload = await refusal();
    assert.deepEqual(
      payload.failures.map((f) => f.check),
      ["tell", "doubt"],
    );
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("saves the subject, the evaluation and only the judged acknowledgements on a pass", async () => {
    const parsed = parseToolResult(
      await tool.handler(
        args({
          notDuplicateOf: [
            { id: "x", reason: "asks about temperature" },
            { id: "zz", reason: "not judged" },
          ],
        }),
        SESSION,
      ),
    );
    assert.equal(parsed.saved, true);
    assert.equal(saveSpy().mock.calls.length, 1);
    const saved = saveSpy().mock.calls[0][0];
    assert.equal(saved.subject, "Mercury");
    assert.deepEqual(saved.evaluation, PASSED_EVALUATION);
    assert.deepEqual(saved.notDuplicateOf, [{ id: "x", reason: "asks about temperature" }]);
    assert.deepEqual(parsed.question, saved);
  });

  it("refuses a near-identical match without calling the evaluator", async () => {
    findSimilar.mockReturnValue([match(QA, FIXTURE_GAME_NAME, "nearIdentical")]);
    const parsed = parseToolResult(await tool.handler(args(), SESSION));
    assert.match(
      parsed.error ?? "",
      /Near-identical to an earlier question \(id "a", game "main"\)/,
    );
    assert.equal(evaluate.mock.calls.length, 0);
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  it("evaluates an image+choice draft with no candidates and refuses a subject failure", async () => {
    evaluate.mockResolvedValue(evaluated([{ check: "subject", subject: "Mercury", ids: ["a"] }]));
    const parsed = parseToolResult(
      await tool.handler(
        args({
          promptMedium: "image",
          media: {
            kind: "image",
            url: "https://upload.wikimedia.org/x/thumb.jpg",
            altText: "A photograph of the planet Mercury",
            subjectId: "wikidata:Q308",
            title: "Mercury",
          },
          statement: "Which planet is shown in the image?",
        }),
        SESSION,
      ),
    );
    assert.equal(evaluate.mock.calls.length, 1);
    assert.deepEqual(evaluate.mock.calls[0][1].candidates, []);
    assert.equal(findSimilar.mock.calls.length, 0);
    assert.equal(JSON.parse(parsed.error).error, "evaluator_refused");
    assert.equal(saveSpy().mock.calls.length, 0);
  });

  describe("evaluator unavailable", () => {
    beforeEach(() => {
      evaluate.mockResolvedValue({ status: "unavailable" });
      findSimilar.mockReturnValue([match(QA, FIXTURE_GAME_NAME, "similar")]);
    });

    it("warns and refuses a similar question without notDuplicateOf", async () => {
      const parsed = parseToolResult(await tool.handler(args(), SESSION));
      assert.equal(JSON.parse(parsed.error).error, "similar_questions");
      assert.equal(sdk.logger.warn.mock.calls.length, 1);
      assert.match(String(sdk.logger.warn.mock.calls[0][0]), /word-match/);
      assert.equal(saveSpy().mock.calls.length, 0);
    });

    it("saves with evaluation unavailable once every listed id is acknowledged", async () => {
      const acks = [{ id: "a", reason: "asks about distance" }];
      const parsed = parseToolResult(await tool.handler(args({ notDuplicateOf: acks }), SESSION));
      assert.equal(parsed.saved, true);
      const saved = saveSpy().mock.calls[0][0];
      assert.deepEqual(saved.evaluation, { status: "unavailable" });
      assert.deepEqual(saved.notDuplicateOf, acks);
      assert.equal(saved.subject, undefined);
    });
  });
});
