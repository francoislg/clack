import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import {
  createTriviaDataLayer,
  multiFixtureGetGames,
  type FakeTriviaDataLayer,
} from "../../testHelpers.js";
import { createFakeSdk, primeTriviaConfig } from "../../testHelpers.fakeSdk.js";
import type { TriviaQuestion } from "../../core/types.js";
import { findSimilarQuestions, type SimilarMatch } from "../../domain/questionSimilarity.js";
import type { SimilarityCandidate } from "./similarQuestions.js";
import { createFindPreviousQuestionsTool } from "./findPreviousQuestions.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";

vi.mock("../../domain/questionSimilarity.js", async (orig) => ({
  ...(await orig<typeof import("../../domain/questionSimilarity.js")>()),
  findSimilarQuestions: vi.fn(),
}));

const SESSION = { sessionId: "test" };

function question(id: string, createdAt = 1): TriviaQuestion {
  return {
    id,
    category: "Riddles",
    statement: `Riddle number ${id} about what is always ahead of you`,
    answersFormat: "boolean",
    questionType: "fact",
    isTrue: true,
    emojis: ["🔮"],
    createdAt,
  };
}

function match(
  q: TriviaQuestion,
  game: string,
  cls: "nearIdentical" | "similar" | "listed",
): SimilarMatch<SimilarityCandidate> {
  return {
    candidate: { question: q, game },
    score: {
      score: 0.8,
      overlap: 0.8,
      jaccard: 0.7,
      textJaccard: 0.7,
      sharedTerms: ["ahead", "riddle"],
      sameAnswer: true,
      draftTermCount: 5,
      candidateTermCount: 5,
    },
    class: cls,
  };
}

const DRAFT = { statement: "What is always ahead of you?", answer: "the future" };

describe("find_previous_questions similarTo (unit)", () => {
  let data: FakeTriviaDataLayer;
  const findSimilar = vi.mocked(findSimilarQuestions);

  beforeEach(() => {
    const { sdk } = createFakeSdk();
    primeTriviaConfig(sdk);
    const { dataLayer } = createTriviaDataLayer(sdk);
    data = dataLayer;
    findSimilar.mockReset();
    findSimilar.mockReturnValue([]);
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

  it("scores the draft with its answer against candidates from every configured game", async () => {
    const qMain = question("m");
    const qSandbox = question("s");
    const qRetired = question("r");
    data.forGame("main").loadQuestions.mockResolvedValue([qMain]);
    data.forGame("sandbox").loadQuestions.mockResolvedValue([qSandbox]);
    data.forGame("retired").loadQuestions.mockResolvedValue([qRetired]);

    await buildTool().handler(args({ similarTo: DRAFT }), SESSION);

    assert.equal(findSimilar.mock.calls.length, 1);
    const [draft, candidates, , minClass] = findSimilar.mock.calls[0];
    assert.deepEqual(draft, { statement: DRAFT.statement, answers: [DRAFT.answer] });
    assert.deepEqual(candidates, [
      { question: qMain, game: "main" },
      { question: qSandbox, game: "sandbox" },
      { question: qRetired, game: "retired" },
    ]);
    assert.equal(minClass, "listed");
  });

  it("passes no answers when the draft has none", async () => {
    await buildTool().handler(args({ similarTo: { statement: DRAFT.statement } }), SESSION);

    const [draft] = findSimilar.mock.calls[0];
    assert.deepEqual(draft, { statement: DRAFT.statement, answers: [] });
  });

  it("returns rows in the mock's order, each with its similarity summary", async () => {
    findSimilar.mockReturnValue([
      match(question("b"), "sandbox", "similar"),
      match(question("a"), "main", "listed"),
    ]);

    const parsed = parseToolResult(await buildTool().handler(args({ similarTo: DRAFT }), SESSION));

    assert.deepEqual(
      parsed.questions.map((q: { id: string; game: string }) => [q.id, q.game]),
      [
        ["b", "sandbox"],
        ["a", "main"],
      ],
    );
    assert.deepEqual(parsed.questions[0].similarity, {
      class: "similar",
      score: 0.8,
      sharedTerms: ["ahead", "riddle"],
      sameAnswer: true,
    });
    assert.equal(parsed.questions[1].similarity.class, "listed");
    assert.equal(parsed.count, 2);
  });

  it("keeps only the first row with limit 1", async () => {
    findSimilar.mockReturnValue([
      match(question("a"), "main", "similar"),
      match(question("b"), "main", "listed"),
    ]);

    const parsed = parseToolResult(
      await buildTool().handler(args({ limit: 1, similarTo: DRAFT }), SESSION),
    );

    assert.deepEqual(
      parsed.questions.map((q: { id: string }) => q.id),
      ["a"],
    );
  });

  it("caps the rows at 10 by default", async () => {
    findSimilar.mockReturnValue(
      Array.from({ length: 11 }, (_, i) => match(question(`q${i}`), "main", "listed")),
    );

    const parsed = parseToolResult(await buildTool().handler(args({ similarTo: DRAFT }), SESSION));

    assert.equal(parsed.count, 10);
    assert.deepEqual(
      parsed.questions.map((q: { id: string }) => q.id),
      Array.from({ length: 10 }, (_, i) => `q${i}`),
    );
  });

  it("lists every ignored filter that was passed", async () => {
    const parsed = parseToolResult(
      await buildTool().handler(
        args({
          games: ["main"],
          seasons: ["current"],
          categories: ["Riddles"],
          keywords: ["ahead"],
          posted: false,
          match: "any",
          similarTo: DRAFT,
        }),
        SESSION,
      ),
    );

    assert.deepEqual(parsed.ignoredFilters, [
      "games",
      "seasons",
      "categories",
      "keywords",
      "posted",
      "match",
    ]);
  });

  it("omits ignoredFilters when no filter was passed", async () => {
    const parsed = parseToolResult(await buildTool().handler(args({ similarTo: DRAFT }), SESSION));

    assert.equal(Object.prototype.hasOwnProperty.call(parsed, "ignoredFilters"), false);
  });

  it("refuses similarTo combined with recentBatchFromNow without scoring", async () => {
    const result = await buildTool().handler(
      args({ games: ["main"], recentBatchFromNow: 1, similarTo: DRAFT }),
      SESSION,
    );

    assert.equal(result.isError, true);
    const block = result.content[0];
    const text = block.type === "text" ? block.text : "";
    assert.match(text, /similarTo/);
    assert.match(text, /recentBatchFromNow/);
    assert.equal(findSimilar.mock.calls.length, 0);
  });

  it("leaves the inline schema without similarTo and with the original limit description", () => {
    const plain = createFindPreviousQuestionsTool(data, multiFixtureGetGames);

    assert.equal(Object.keys(plain.inputSchema).includes("similarTo"), false);
    assert.equal(
      plain.inputSchema.limit.description,
      "Maximum number of questions to return (default 20, most recent first).",
    );
    assert.equal(Object.keys(buildTool().inputSchema).includes("similarTo"), true);
    assert.match(buildTool().inputSchema.limit.description ?? "", /with `similarTo`, default 10/);
  });
});
