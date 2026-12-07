import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { triviaPlugin } from "./index.js";
import { _resetTriviaConfigBridge } from "./core/configBridge.js";
import { createFakeSdk, type FakeSdk, type FakeToolGroup } from "./testHelpers.fakeSdk.js";
import type { TriviaConfig } from "./core/configTypes.js";
import type { createFindPreviousQuestionsTool } from "./tools/questions/findPreviousQuestions.js";
import {
  CHEATING_CHECK_RULES,
  FOLLOW_UP_GUIDANCE,
  SEASONS_ADMIN_ADDENDUM,
} from "./prompts/triviaCheckInstruction.js";

type FindPreviousQuestionsTool = ReturnType<typeof createFindPreviousQuestionsTool>;

function isFindPreviousQuestionsTool(tool: { name: string }): tool is FindPreviousQuestionsTool {
  return tool.name === "find_previous_questions" && "handler" in tool;
}

const SEASONS_ON: TriviaConfig = { games: [], seasons: { enabled: true, prompt: "p" } };

async function bootTrivia(config: TriviaConfig | null = { games: [] }): Promise<FakeSdk> {
  const { sdk, testHelpers } = createFakeSdk();
  if (config !== null) {
    testHelpers.files.set("config.json", JSON.stringify(config));
  }
  await triviaPlugin(sdk);
  return sdk;
}

function group(sdk: FakeSdk, name: string): FakeToolGroup {
  const onDemand = sdk.registerToolGroup.mock.results.find(
    (_, i) => sdk.registerToolGroup.mock.calls[i][0] === name,
  );
  if (onDemand?.type === "return") return onDemand.value;
  const cron = sdk.registerCronToolGroup.mock.results.find(
    (_, i) => sdk.registerCronToolGroup.mock.calls[i][0] === name,
  );
  if (cron?.type === "return") return cron.value;
  throw new Error(`plugin never registered the ${name} group`);
}

function groupDescription(sdk: FakeSdk, name: string): string {
  const options = sdk.registerToolGroup.mock.calls.find((call) => call[0] === name)?.[1];
  if (options === undefined) throw new Error(`plugin never registered trivia:${name}`);
  return options.description;
}

function toolNames(handle: FakeToolGroup): string[] {
  return handle.registerTool.mock.calls.map((call) => call[1].name);
}

function inlineToolNames(sdk: FakeSdk): string[] {
  return sdk.registerInlineTool.mock.calls.map((call) => call[1].name);
}

/** The trailing "Tools: a, b, c." list of an integration-catalog description. */
function advertisedTools(description: string): string[] {
  const match = description.match(/Tools: ([^.]+)\./);
  return match === null ? [] : match[1].split(",").map((name) => name.trim());
}

const ROUNDS_TOOLS = [
  "get_ideas",
  "save_question",
  "find_previous_questions",
  "find_previous_subjects",
  "post_questions",
  "lock_questions",
  "compute_answers",
  "set_reveal_narrative",
  "refresh_question_cards",
  "settle_question",
  "remind_unplayed",
  "end_season",
];

const MANAGEMENT_TOOLS = [
  "upsert_game",
  "delete_game",
  "set_workspace_config",
  "add_categories",
  "remove_categories",
  "override_answer",
  "override_question",
  "settle_question",
  "remove_cheat",
  "end_season",
  "get_question_history",
  "get_ideas",
  "find_previous_questions",
  "save_question",
  "post_questions",
  "compute_answers",
  "set_reveal_narrative",
  "refresh_question_cards",
  "unlock_questions",
  "list_games",
];

const PLAY_TOOLS = ["list_games", "retrieve_scores", "find_previous_questions", "explain_cascade"];

describe("trivia plugin wiring", () => {
  beforeEach(() => _resetTriviaConfigBridge());
  afterEach(() => _resetTriviaConfigBridge());

  it("registers the game-cron tools on the trivia:rounds cron group", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    expect(sdk.registerCronToolGroup).toHaveBeenCalledWith("rounds");
    expect(toolNames(group(sdk, "rounds")).sort()).toEqual([...ROUNDS_TOOLS].sort());
  });

  it("registers the admin tools on trivia:management", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    expect(toolNames(group(sdk, "management")).sort()).toEqual(
      [
        ...MANAGEMENT_TOOLS,
        "upsert_season",
        "delete_season",
        "check_season_status",
        "list_seasons",
      ].sort(),
    );
    for (const call of group(sdk, "management").registerTool.mock.calls) {
      const memberTools = ["list_games", "find_previous_questions"];
      const role = memberTools.includes(call[1].name) ? "member" : "admin";
      expect(call[0], `${call[1].name} keeps its role`).toBe(role);
    }
  });

  it("registers the player tools on trivia:play as member", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    const play = group(sdk, "play");
    expect(toolNames(play).sort()).toEqual([...PLAY_TOOLS].sort());
    for (const call of play.registerTool.mock.calls) {
      expect(call[0], `${call[1].name} should be member-accessible`).toBe("member");
    }
  });

  it("registers save_cheating and find_previous_questions inline as member", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    expect(inlineToolNames(sdk).sort()).toEqual(["find_previous_questions", "save_cheating"]);
    for (const call of sdk.registerInlineTool.mock.calls) {
      expect(call[0]).toBe("member");
    }
    expect(
      sdk.registerInlineTool.mock.calls.find((c) => c[1].name === "save_cheating")?.[2],
    ).toEqual({ label: "Reviewing response", hidden: true });
  });

  it("registers a shared tool once per group with the same role and label", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    const registrations = (name: string) =>
      [
        ...sdk.registerInlineTool.mock.calls,
        ...group(sdk, "rounds").registerTool.mock.calls,
        ...group(sdk, "management").registerTool.mock.calls,
        ...group(sdk, "play").registerTool.mock.calls,
      ]
        .filter((call) => call[1].name === name)
        .map((call) => [call[0], call[2]]);

    expect(registrations("find_previous_questions")).toHaveLength(4);
    expect(
      new Set(registrations("find_previous_questions").map((r) => JSON.stringify(r))).size,
    ).toBe(1);
    for (const name of [
      "end_season",
      "settle_question",
      "get_ideas",
      "save_question",
      "post_questions",
      "compute_answers",
      "set_reveal_narrative",
      "refresh_question_cards",
      "list_games",
    ]) {
      expect(registrations(name)).toHaveLength(2);
      expect(new Set(registrations(name).map((r) => JSON.stringify(r))).size).toBe(1);
    }
  });

  it("keeps the original roles of the runtime tools on trivia:rounds", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    const roleByName = new Map(
      group(sdk, "rounds").registerTool.mock.calls.map((call) => [call[1].name, call[0]]),
    );
    expect(roleByName.get("find_previous_questions")).toBe("member");
    expect(roleByName.get("find_previous_subjects")).toBe("member");
    expect(roleByName.get("get_ideas")).toBe("admin");
    expect(roleByName.get("compute_answers")).toBe("admin");
  });

  it("registers the instructions inline, as plugin instructions, and on the trivia groups", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    expect(sdk.addInlineInstruction.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ["user", "trivia-check"],
    ]);
    expect(sdk.addPluginInstruction.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ["user", "persona"],
      ["user", "reveal-tone"],
      ["user", "finale-tone"],
    ]);
    expect(group(sdk, "management").addInstruction.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ["admin", "trivia-management"],
      ["admin", "trivia-games"],
      ["admin", "trivia-seasons"],
    ]);
    expect(group(sdk, "rounds").addInstruction).not.toHaveBeenCalled();
    expect(group(sdk, "play").addInstruction.mock.calls).toEqual([
      ["user", "follow-ups", FOLLOW_UP_GUIDANCE],
    ]);
  });

  it("returns the cheating-check rules from the inline find_previous_questions only", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    const registrations = [
      ["inline", sdk.registerInlineTool.mock.calls],
      ["rounds", group(sdk, "rounds").registerTool.mock.calls],
      ["play", group(sdk, "play").registerTool.mock.calls],
      ["management", group(sdk, "management").registerTool.mock.calls],
    ] as const;
    const texts = new Map<string, string[]>();
    for (const [target, calls] of registrations) {
      const def = calls.find((call) => call[1].name === "find_previous_questions")?.[1];
      if (def === undefined || !isFindPreviousQuestionsTool(def)) {
        throw new Error(`find_previous_questions not on ${target}`);
      }
      const result = await def.handler(
        {
          games: undefined,
          categories: undefined,
          seasons: undefined,
          keywords: ["everest"],
          match: "any",
          posted: undefined,
          recentBatchFromNow: undefined,
          limit: undefined,
          includeRevealBlocks: undefined,
        },
        {},
      );
      texts.set(
        target,
        result.content.map((block) => (block.type === "text" ? block.text : block.type)),
      );
    }

    const inlineTexts = texts.get("inline") ?? [];
    expect(inlineTexts).toHaveLength(2);
    expect(inlineTexts[1]).toBe(CHEATING_CHECK_RULES);
    for (const target of ["rounds", "play", "management"]) {
      expect({ target, texts: texts.get(target) }).toEqual({ target, texts: [inlineTexts[0]] });
    }
  });

  it("serves one find_previous_questions instance on trivia:rounds, trivia:play and trivia:management", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    const instances = ["rounds", "play", "management"].map(
      (name) =>
        group(sdk, name).registerTool.mock.calls.find(
          (call) => call[1].name === "find_previous_questions",
        )?.[1],
    );
    expect(instances[0]).toBeDefined();
    expect(new Set(instances).size).toBe(1);
    const inline = sdk.registerInlineTool.mock.calls.find(
      (call) => call[1].name === "find_previous_questions",
    )?.[1];
    expect(inline).not.toBe(instances[0]);
  });

  it("registers the seasons admin addendum on trivia:management only when seasons are enabled", async () => {
    const off = await bootTrivia({ games: [] });
    expect(group(off, "management").addInstruction.mock.calls.map((c) => c[1])).not.toContain(
      "trivia-seasons",
    );

    _resetTriviaConfigBridge();

    const on = await bootTrivia(SEASONS_ON);
    expect(group(on, "management").addInstruction).toHaveBeenCalledWith(
      "admin",
      "trivia-seasons",
      SEASONS_ADMIN_ADDENDUM,
    );
    expect(on.addInlineInstruction.mock.calls[0][2]).not.toContain(SEASONS_ADMIN_ADDENDUM);
  });

  it("names the find_previous_questions tool bare in the inline trivia-check instruction", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    const content = sdk.addInlineInstruction.mock.calls[0][2];
    expect(content).toContain("`find_previous_questions`");
    expect(content).not.toMatch(/mcp__trivia/);
  });

  it("loads the trivia:rounds group in every reconciled game spec", async () => {
    const sdk = await bootTrivia({
      games: [
        {
          name: "ops",
          channel: "C1",
          questionCron: "0 9 * * 1-5",
          revealCron: "0 15 * * 1-5",
          timezone: "America/New_York",
        },
      ],
    });
    const rounds = group(sdk, "rounds");
    const specs = sdk.reconcileCronJobs.mock.calls[0][1];
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) {
      expect(spec.toolGroups).toEqual([rounds]);
    }
  });

  it("registers one question replay gate per configured game, each resolving its own game", async () => {
    // A question every minute always precedes the deadline, so any replay is declined with a DM.
    const game = (name: string, channel: string) => ({
      name,
      channel,
      questionCron: "* * * * *",
      revealCron: "0 16 * * *",
      timezone: "UTC",
    });
    const sdk = await bootTrivia({ games: [game("alpha", "C1"), game("beta", "C2")] });

    const calls = sdk.onBeforeCronFire.mock.calls;
    expect(calls.map((call) => call[0])).toEqual(["alpha:question", "beta:question"]);

    for (const [specKey, gate] of calls) {
      sdk.dmOwner.mockClear();
      await expect(gate({ replayOf: new Date("2026-06-09T10:00:00.000Z") })).resolves.toEqual({
        skip: true,
        reason: "next regular fire covers the round",
      });
      const name = specKey.split(":")[0];
      expect(sdk.dmOwner.mock.calls).toEqual([[`catchup.quiz_lost:${name}:2026-06-09`]]);
    }
  });

  it("advertises an exhaustive and exact tool list in the trivia:management description", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    expect(advertisedTools(groupDescription(sdk, "management")).sort()).toEqual(
      toolNames(group(sdk, "management")).sort(),
    );
  });

  it("advertises an exhaustive and exact tool list when seasons are disabled", async () => {
    const sdk = await bootTrivia({ games: [] });
    expect(advertisedTools(groupDescription(sdk, "management")).sort()).toEqual(
      toolNames(group(sdk, "management")).sort(),
    );
  });

  it("advertises an exhaustive and exact tool list in the trivia:play description", async () => {
    const sdk = await bootTrivia(SEASONS_ON);
    expect(advertisedTools(groupDescription(sdk, "play")).sort()).toEqual(
      toolNames(group(sdk, "play")).sort(),
    );
  });

  it("gates the season tools on seasons.enabled", async () => {
    const off = await bootTrivia({ games: [] });
    const offManagement = toolNames(group(off, "management"));
    for (const name of ["upsert_season", "delete_season", "check_season_status", "list_seasons"]) {
      expect(offManagement).not.toContain(name);
    }
    expect(toolNames(group(off, "rounds"))).not.toContain("check_season_status");

    _resetTriviaConfigBridge();

    const on = await bootTrivia(SEASONS_ON);
    const onManagement = toolNames(group(on, "management"));
    for (const name of ["upsert_season", "delete_season", "check_season_status", "list_seasons"]) {
      expect(onManagement).toContain(name);
    }
    expect(toolNames(group(on, "rounds"))).not.toContain("check_season_status");
  });

  it("self-disables with a clear error when the cron capability is off", async () => {
    const { sdk } = createFakeSdk({ capabilities: { crons: false } });
    await triviaPlugin(sdk);

    expect(sdk.error).toHaveBeenCalledTimes(1);
    expect(sdk.error.mock.calls[0][0]).toMatch(/Trivia requires the cron scheduler/);
    expect(sdk.error.mock.calls[0][0]).toMatch(/config\.cron\.enabled/);
    expect(sdk.registerInlineTool).not.toHaveBeenCalled();
    expect(sdk.registerToolGroup).not.toHaveBeenCalled();
    expect(sdk.registerCronToolGroup).not.toHaveBeenCalled();
    expect(sdk.reconcileCronJobs).not.toHaveBeenCalled();
  });
});
