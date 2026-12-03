import { describe, it, beforeEach } from "vitest";
import assert from "node:assert/strict";
import {
  createTriviaDataLayer,
  FIXTURE_GAME_NAME,
  MULTI_FIXTURE_GAMES,
  type FakeTriviaDataLayer,
} from "../../testHelpers.js";
import { createFakeSdk, primeTriviaConfig } from "../../testHelpers.fakeSdk.js";
import { createSaveQuestionTool } from "./saveQuestion.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";

const SESSION = { sessionId: "test" };
const OTHER_GAME = "sandbox";
const TWO_GAMES = MULTI_FIXTURE_GAMES.slice(0, 2);

type SaveArgs = Parameters<ReturnType<typeof createSaveQuestionTool>["handler"]>[0];

function freeform(statement: string, expectedAnswer: string, game = FIXTURE_GAME_NAME): SaveArgs {
  return {
    game,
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
    expectedAnswer,
    acceptableAnswers: undefined,
    gradingNotes: undefined,
    freeformAnswerShape: "countable",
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

const SHEEP_EARLIER =
  "A farmer had 17 sheep. All but 9 died. How many sheep does the farmer have left?";
const SHEEP_DRAFT = "A farmer has 17 sheep. All but 9 run away. How many are left?";

describe("save_question — duplicate gate (integration)", () => {
  let data: FakeTriviaDataLayer;
  let tool: ReturnType<typeof createSaveQuestionTool>;

  beforeEach(async () => {
    const { sdk } = createFakeSdk();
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

  it("refuses a similar draft, then saves it once the listed id is acknowledged", async () => {
    const first = parseToolResult(await tool.handler(freeform(SHEEP_EARLIER, "9"), SESSION));
    assert.equal(first.saved, true);

    const refused = parseToolResult(await tool.handler(freeform(SHEEP_DRAFT, "9"), SESSION));
    const payload = JSON.parse(refused.error);
    assert.equal(payload.error, "similar_questions");
    assert.deepEqual(payload.unacknowledged, [first.question.id]);

    const acks = [{ id: first.question.id, reason: "asks about sheep that ran away" }];
    const saved = parseToolResult(
      await tool.handler({ ...freeform(SHEEP_DRAFT, "9"), notDuplicateOf: acks }, SESSION),
    );
    assert.equal(saved.saved, true);
    assert.deepEqual(saved.question.notDuplicateOf, acks);
    const stored = await data.forGame(FIXTURE_GAME_NAME).loadQuestions();
    assert.equal(stored.length, 2);
  });

  it("refuses a statement differing only in case and punctuation as near-identical", async () => {
    const statement = "What is the name of the hook-shaped tool used to land a large fish?";
    const first = parseToolResult(await tool.handler(freeform(statement, "Gaff"), SESSION));
    assert.equal(first.saved, true);

    const refused = parseToolResult(
      await tool.handler(
        freeform("what is the name of the hook shaped tool used to land a large fish", "Gaff"),
        SESSION,
      ),
    );
    assert.match(refused.error ?? "", /Near-identical/);
    assert.match(refused.error ?? "", new RegExp(`id "${first.question.id}"`));
  });

  it("finds an earlier question saved in another game", async () => {
    const first = parseToolResult(
      await tool.handler(freeform(SHEEP_EARLIER, "9", OTHER_GAME), SESSION),
    );
    assert.equal(first.saved, true);

    const refused = parseToolResult(await tool.handler(freeform(SHEEP_DRAFT, "9"), SESSION));
    const payload = JSON.parse(refused.error);
    assert.equal(payload.error, "similar_questions");
    assert.equal(payload.similar[0].game, OTHER_GAME);
    assert.deepEqual(payload.unacknowledged, [first.question.id]);
  });

  it("saves an unrelated question that shares only a numeric answer", async () => {
    const first = parseToolResult(
      await tool.handler(
        freeform("How many labors was Hercules tasked with completing?", "12"),
        SESSION,
      ),
    );
    assert.equal(first.saved, true);

    const second = parseToolResult(
      await tool.handler(freeform("How many months of the year have 28 days?", "12"), SESSION),
    );
    assert.equal(second.saved, true);
    assert.equal("notDuplicateOf" in second.question, false);
  });
});
