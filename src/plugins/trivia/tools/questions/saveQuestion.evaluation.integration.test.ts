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
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import type { DuplicateVerdict } from "../../evaluation/types.js";

const SESSION = { sessionId: "test" };
const TWO_GAMES = MULTI_FIXTURE_GAMES.slice(0, 2);

type SaveArgs = Parameters<ReturnType<typeof createSaveQuestionTool>["handler"]>[0];

interface Votes {
  blind: number[];
  audience: number[];
}

function baseArgs(statement: string): SaveArgs {
  return {
    game: FIXTURE_GAME_NAME,
    answersFormat: "freeform",
    questionType: "fact",
    promptMedium: undefined,
    media: undefined,
    category: "Science",
    statement,
    isTrue: undefined,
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
    emojis: ["🧠"],
    choiceEmojis: undefined,
  };
}

function freeform(statement: string, expectedAnswer: string): SaveArgs {
  return { ...baseArgs(statement), expectedAnswer, freeformAnswerShape: "countable" };
}

function choice(statement: string, choices: string[], correctIndex: number): SaveArgs {
  return {
    ...baseArgs(statement),
    answersFormat: "choice",
    choices,
    correctIndex,
    suggestedDifficulty: "Medium",
  };
}

function candidateIds(userMessage: string): string[] {
  return userMessage
    .split("\n")
    .filter((line) => line.startsWith("- id: "))
    .map((line) => line.slice("- id: ".length).trim());
}

describe("save_question — evaluator (integration)", () => {
  let data: FakeTriviaDataLayer;
  let sdk: FakeSdk;
  let tool: ReturnType<typeof createSaveQuestionTool>;
  let votes: Votes;
  let verdicts: Map<string, DuplicateVerdict>;
  let subject: string;

  beforeEach(async () => {
    votes = { blind: [0.25, 0.25, 0.25, 0.25], audience: [0.25, 0.25, 0.25, 0.25] };
    verdicts = new Map();
    subject = "Riddles";
    const askClaude = vi.fn<ClackSdk["askClaude"]>().mockImplementation(async (request) => {
      const user = request.messages.map((m) => m.content).join("\n");
      const text = (request.system ?? "").includes("VOTES:")
        ? JSON.stringify({
            blind: { shares: votes.blind, reason: "blind vote" },
            audience: { shares: votes.audience, reason: "audience vote" },
          })
        : JSON.stringify({
            duplicates: candidateIds(user).map((id) => ({
              id,
              verdict: verdicts.get(id) ?? "unrelated",
              reason: `verdict for ${id}`,
            })),
            subject,
            sameSubjectAs: [],
          });
      return { text, stopReason: "end_turn", usage: { inputTokens: 0, outputTokens: 0 } };
    });
    ({ sdk } = createFakeSdk({ askClaude }));
    primeTriviaConfig(sdk);
    const { dataLayer } = createTriviaDataLayer(sdk);
    data = dataLayer;
    await data.saveCategories(["Science"]);
    tool = createSaveQuestionTool(
      data,
      sdk,
      () => null,
      () => TWO_GAMES,
    );
  });

  it("refuses a choice question whose options give the answer away, without showing the answer to the vote call", async () => {
    votes = { blind: [0.05, 0.05, 0.85, 0.05], audience: [0.1, 0.1, 0.7, 0.1] };

    const refused = parseToolResult(
      await tool.handler(
        choice(
          "Which country has the same name as its capital?",
          [
            "Mexico (Mexico City)",
            "Panama (Panama City)",
            "San Marino (San Marino)",
            "Guatemala (Guatemala City)",
          ],
          2,
        ),
        SESSION,
      ),
    );

    const payload = JSON.parse(refused.error);
    assert.equal(payload.error, "evaluator_refused");
    const tell = payload.failures.find((f: { check: string }) => f.check === "tell");
    assert.ok(tell);
    assert.ok(Math.abs(tell.share - 0.85) < 1e-9);
    assert.ok(Math.abs(tell.limit - 0.45) < 1e-9);
    assert.deepEqual(await data.forGame(FIXTURE_GAME_NAME).loadQuestions(), []);

    const voteCall = sdk.askClaude.mock.calls.find(([request]) =>
      (request.system ?? "").includes("VOTES:"),
    );
    assert.ok(voteCall);
    const voteUser = voteCall[0].messages.map((m) => m.content).join("\n");
    assert.equal(voteUser.includes("Draft answer"), false);
  });

  it("refuses a reworded duplicate of an earlier freeform question", async () => {
    const seeded = parseToolResult(
      await tool.handler(freeform("What must you break before you can use it?", "An egg"), SESSION),
    );
    assert.equal(seeded.saved, true);
    sdk.askClaude.mockClear();
    verdicts.set(seeded.question.id, "duplicate");

    const refused = parseToolResult(
      await tool.handler(
        freeform("Which breakfast item has to be cracked open before it is any use?", "Egg"),
        SESSION,
      ),
    );

    const payload = JSON.parse(refused.error);
    assert.equal(payload.error, "evaluator_refused");
    const duplicate = payload.failures.find((f: { check: string }) => f.check === "duplicate");
    assert.ok(duplicate);
    assert.equal(duplicate.id, seeded.question.id);
    assert.equal(duplicate.statement, "What must you break before you can use it?");
    assert.equal(sdk.askClaude.mock.calls.length, 1);
    assert.equal((await data.forGame(FIXTURE_GAME_NAME).loadQuestions()).length, 1);
  });

  it("saves a different question that shares only its answer, with the subject and evaluation", async () => {
    votes = { blind: [0.3, 0.25, 0.25, 0.2], audience: [0.6, 0.15, 0.15, 0.1] };
    subject = "Statue of Liberty";
    const seeded = parseToolResult(
      await tool.handler(
        choice(
          "Which country gave the Statue of Liberty to the United States?",
          ["France", "Spain", "Italy", "Germany"],
          0,
        ),
        SESSION,
      ),
    );
    assert.equal(seeded.saved, true);

    subject = "Tour de France";
    const saved = parseToolResult(
      await tool.handler(
        choice(
          "Which country hosts the Tour de France cycling race?",
          ["France", "Belgium", "Italy", "Spain"],
          0,
        ),
        SESSION,
      ),
    );
    assert.equal(saved.saved, true);

    const stored = await data.forGame(FIXTURE_GAME_NAME).loadQuestions();
    const row = stored.find((q) => q.id === saved.question.id);
    assert.ok(row);
    assert.equal(row.subject, "Tour de France");
    assert.ok(row.evaluation);
    assert.equal(row.evaluation.status, "evaluated");
    if (row.evaluation.status !== "evaluated") return;
    assert.ok(row.evaluation.tell);
    assert.ok(row.evaluation.doubt);
    assert.deepEqual(
      row.evaluation.duplicates.map((d) => [d.id, d.verdict]),
      [[seeded.question.id, "unrelated"]],
    );
  });
});
