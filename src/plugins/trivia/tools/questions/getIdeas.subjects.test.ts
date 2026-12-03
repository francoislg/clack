import { describe, it, beforeEach, expect } from "vitest";
import {
  createTriviaDataLayer,
  FIXTURE_GAME_NAME,
  fixtureGetGames,
  type FakeTriviaDataLayer,
} from "../../testHelpers.js";
import { createFakeSdk, primeTriviaConfig } from "../../testHelpers.fakeSdk.js";
import { createGetIdeasTool } from "./getIdeas.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type { TriviaGame } from "../../core/configTypes.js";
import type { TriviaQuestion } from "../../core/types.js";

const SESSION = { sessionId: "test" };

const gamesWith = (overrides: Partial<TriviaGame>): TriviaGame[] => [
  {
    name: FIXTURE_GAME_NAME,
    channel: "C1",
    questionCron: "0 9 * * 1-5",
    revealCron: "0 17 * * 1-5",
    timezone: "America/New_York",
    ...overrides,
  },
];

function question(idx: number, createdAt: number, subject?: string): TriviaQuestion {
  return {
    id: `q-${idx}`,
    category: "Science",
    statement: `Stmt ${idx}`,
    answersFormat: "boolean",
    questionType: "fact",
    isTrue: true,
    emojis: ["🧪"],
    createdAt,
    ...(subject !== undefined ? { subject } : {}),
  };
}

const SUBJECT_QUESTIONS: TriviaQuestion[] = [
  question(1, 1_000, "Team Cherry"),
  question(2, 2_000, "Nintendo"),
  question(3, 3_000, "Team Cherry"),
];

describe("get_ideas — recentSubjects", () => {
  let data: FakeTriviaDataLayer;

  beforeEach(async () => {
    const { sdk } = createFakeSdk();
    primeTriviaConfig(sdk);
    const { dataLayer: createdData } = createTriviaDataLayer(sdk);
    data = createdData;
    data.loadCategories.mockResolvedValue(["Science", "History", "Geography"]);
  });

  it("returns the distinct subjects of the window, newest first", async () => {
    data.forGame(FIXTURE_GAME_NAME).loadQuestions.mockResolvedValue(SUBJECT_QUESTIONS);
    const tool = createGetIdeasTool(data, () => ({}), fixtureGetGames);
    const result = parseToolResult(
      await tool.handler({ game: FIXTURE_GAME_NAME, slot: undefined }, SESSION),
    );
    expect(result.recentSubjects).toEqual(["Team Cherry", "Nintendo"]);
  });

  it("omits the field when no question carries a subject", async () => {
    data
      .forGame(FIXTURE_GAME_NAME)
      .loadQuestions.mockResolvedValue([question(1, 1_000), question(2, 2_000)]);
    const tool = createGetIdeasTool(data, () => ({}), fixtureGetGames);
    const result = parseToolResult(
      await tool.handler({ game: FIXTURE_GAME_NAME, slot: undefined }, SESSION),
    );
    expect(result).not.toHaveProperty("recentSubjects");
  });

  it("omits the field when the game's subjectSpacing window is 0", async () => {
    data.forGame(FIXTURE_GAME_NAME).loadQuestions.mockResolvedValue(SUBJECT_QUESTIONS);
    const tool = createGetIdeasTool(
      data,
      () => ({}),
      () => gamesWith({ subjectSpacing: { window: 0 } }),
    );
    const result = parseToolResult(
      await tool.handler({ game: FIXTURE_GAME_NAME, slot: undefined }, SESSION),
    );
    expect(result).not.toHaveProperty("recentSubjects");
  });
});
