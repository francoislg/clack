import type { AnyZodRawShape } from "@anthropic-ai/claude-agent-sdk";
import type {
  ClackSdk,
  ClackPlugin,
  PluginToolDefinition,
  ToolGroupHandle,
  ToolMapping,
} from "../../plugins-sdk/sdk.js";
import { initTriviaConfigBridge, loadTriviaConfig } from "./core/configBridge.js";
import type { TriviaGame, OffDay } from "./core/configTypes.js";
import { setTriviaLogger } from "./core/pluginLogger.js";
import { en as triviaEn, fr as triviaFr } from "./i18n/strings.js";
import { setTriviaT } from "./i18n/t.js";
import { TRIVIA_USER_PREFS_SCHEMA, revealReminderKey, prettifyGameName } from "./core/userPrefs.js";
import { createSdkDataLayer } from "./core/dataLayer.js";
import { SEED_CATEGORIES } from "./core/seedCategories.js";
import { createAddCategoriesTool } from "./tools/categories/addCategories.js";
import { createRemoveCategoriesTool } from "./tools/categories/removeCategories.js";
import { createGetIdeasTool } from "./tools/questions/getIdeas.js";
import { createSaveQuestionTool } from "./tools/questions/saveQuestion.js";
import { createSetRevealNarrativeTool } from "./tools/questions/setRevealNarrative.js";
import { createPostQuestionsTool } from "./tools/questions/postQuestions.js";
import { createFindPreviousQuestionsTool } from "./tools/questions/findPreviousQuestions.js";
import { createFindPreviousSubjectsTool } from "./tools/visual/findPreviousSubjects.js";
import { createGetQuestionHistoryTool } from "./tools/questions/getQuestionHistory.js";
import { createRetrieveScoresTool } from "./tools/answers/retrieveScores.js";
import { createSaveCheatingTool } from "./tools/answers/saveCheating.js";
import { createListGamesTool } from "./tools/games/listGames.js";
import { createExplainCascadeTool } from "./tools/games/explainCascade.js";
import { createUpsertGameTool } from "./tools/games/upsertGame.js";
import { createDeleteGameTool } from "./tools/games/deleteGame.js";
import { createSetWorkspaceConfigTool } from "./tools/games/setWorkspaceConfig.js";
import { createCheckSeasonStatusTool } from "./tools/seasons/checkSeasonStatus.js";
import { createUpsertSeasonTool } from "./tools/seasons/upsertSeason.js";
import { createDeleteSeasonTool } from "./tools/seasons/deleteSeason.js";
import { createListSeasonsTool } from "./tools/seasons/listSeasons.js";
import { createEndSeasonTool } from "./tools/seasons/endSeason.js";
import { createComputeAnswersTool } from "./tools/reveal/computeAnswers.js";
import { createRefreshQuestionCardsTool } from "./tools/reveal/refreshQuestionCards.js";
import { createOverrideAnswerTool } from "./tools/reveal/overrideAnswer.js";
import { createOverrideQuestionTool } from "./tools/questions/overrideQuestion.js";
import { createSettleQuestionTool } from "./tools/reveal/settleQuestion.js";
import { createLockQuestionsTool } from "./tools/lock/lockQuestions.js";
import { createUnlockQuestionsTool } from "./tools/lock/unlockQuestions.js";
import { createRemindUnplayedTool } from "./tools/reminders/remindUnplayed.js";
import { createRemoveCheatTool } from "./tools/answers/removeCheat.js";
import {
  CHEATING_CHECK_RULES,
  FOLLOW_UP_GUIDANCE,
  SEASONS_ADMIN_ADDENDUM,
  TRIVIA_CHECK_INSTRUCTION,
  TRIVIA_GAMES_ADMIN_INSTRUCTION,
  TRIVIA_MANAGEMENT_INSTRUCTION,
  getTriviaManagementDescription,
  getTriviaPlayDescription,
} from "./prompts/triviaCheckInstruction.js";
import {
  PERSONA_CONTENT,
  REVEAL_TONE_CONTENT,
  FINALE_TONE_CONTENT,
} from "./prompts/topicInstructions.js";
import { buildGameSpecs } from "./domain/buildGameSpecs.js";
import { createQuestionReplayGate } from "./questionReplayGate.js";
import { registerInteractiveHandlers } from "./answerTypes/installInteractions.js";
import { installHintButtonHandler } from "./answerTypes/hintButton.js";
import { installPostGameButtons } from "./revealCards/postGameButtons.js";
import { POST_GAME_BUTTONS } from "./revealCards/postGameRegistry.js";

/** Where a trivia tool is served: a tool group, or the plugin's inline server. */
type ToolTarget = Pick<ToolGroupHandle, "registerTool">;

type MinRole = Parameters<ToolTarget["registerTool"]>[0];

/** Registers one tool definition on every target with the same role and label. */
function registerOn<T extends AnyZodRawShape>(
  targets: readonly ToolTarget[],
  minRole: MinRole,
  tool: PluginToolDefinition<T>,
  mapping: ToolMapping,
): void {
  for (const target of targets) target.registerTool(minRole, tool, mapping);
}

export const triviaPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  // Trivia is built around scheduled question/reveal cron jobs — without the scheduler
  // tick loop running, none of its tools or instructions do anything useful. Refuse to
  // load with a clear reason so admins see it in the Home Tab plugin status banner.
  if (!sdk.capabilities.crons) {
    sdk.error("Trivia requires the cron scheduler. Enable it via `config.cron.enabled: true`.");
    return;
  }

  // Wire the plugin-local logger so utility modules (which don't take SDK args)
  // can log through the plugin-prefixed sink. Do this FIRST so initTriviaConfigBridge
  // (and anything else it calls) gets its warnings/errors attributed correctly.
  setTriviaLogger(sdk.logger);

  sdk.registerDictionary({ en: triviaEn, fr: triviaFr });
  setTriviaT(sdk.t);

  // Warm the trivia plugin's own config cache (data/plugins/trivia/config.json).
  // After this, every tool/resolver reads from the in-memory cache synchronously.
  await initTriviaConfigBridge(sdk);

  const data = createSdkDataLayer(sdk);
  const seasonsEnabled = loadTriviaConfig()?.seasons?.enabled === true;

  // Reveal reminders are opt-in PER GAME: one toggle per enabled game. Registered after the
  // config bridge warms so the game list is available; a config change soft-restarts the
  // plugin, re-running init and refreshing these fields.
  const reminderGames = (loadTriviaConfig()?.games ?? []).filter((g) => g.enabled !== false);
  sdk.registerPreferences({
    schema: TRIVIA_USER_PREFS_SCHEMA,
    title: "prefs.reveal_reminders.title",
    fields: reminderGames.map((g) => ({
      key: revealReminderKey(g.name),
      type: "toggle" as const,
      label: prettifyGameName(g.name),
      default: false,
    })),
  });

  // Seed global categories on first load
  const categories = await data.loadCategories();
  if (categories.length === 0) {
    await data.saveCategories(SEED_CATEGORIES);
  }

  // Per-game seasons bootstrap is LAZY (lives in `data.forGame(name).loadSeasonsState`):
  // when a game's seasons.json is missing and `trivia.seasons.enabled` is true, the
  // first per-game tool call seeds the starter season. This avoids tying the bootstrap
  // to a `create_game` event that doesn't exist in the config-driven model — admins
  // just add a config entry and the file appears on first use.

  // Tools served on more than one target, built once so each has one role and label.
  const findPreviousQuestions = createFindPreviousQuestionsTool(data, undefined, {
    similaritySearch: true,
  });
  const getIdeas = createGetIdeasTool(data);
  const saveQuestion = createSaveQuestionTool(data, sdk);
  const postQuestions = createPostQuestionsTool(data, sdk);
  const unlockQuestions = createUnlockQuestionsTool(data, sdk);
  const computeAnswers = createComputeAnswersTool(data, sdk);
  const setRevealNarrative = createSetRevealNarrativeTool(data);
  const refreshQuestionCards = createRefreshQuestionCardsTool(data, sdk);
  const settleQuestion = createSettleQuestionTool(data);
  const endSeason = createEndSeasonTool(data);
  const listGames = createListGamesTool(undefined, undefined, () => sdk.findOwnedCronJobs(), data);

  const inline: ToolTarget = {
    registerTool: (minRole, tool, mapping, options) =>
      sdk.registerInlineTool(minRole, tool, mapping, options),
  };

  // Cheating-check trigger for every turn, where no trivia group is loaded. It calls
  // `find_previous_questions`, whose inline instance returns the rules for judging the result;
  // those rules call `save_cheating`, so both are inline too.
  sdk.addInlineInstruction("user", "trivia-check", TRIVIA_CHECK_INSTRUCTION);
  inline.registerTool(
    "member",
    createFindPreviousQuestionsTool(data, undefined, { resultGuidance: CHEATING_CHECK_RULES }),
    sdk.t("label.find_previous"),
  );
  // Hidden from Slack task cards — the recorded user must not see this fire.
  sdk.registerInlineTool("member", createSaveCheatingTool(data, sdk), {
    label: "Reviewing response",
    hidden: true,
  });

  // Persona / reveal-tone / finale-tone, loaded whenever one of the trivia groups is
  // loaded (every trivia cron spec loads `trivia:rounds`). Admins override at
  // `data/configuration/user/topics/trivia/trivia__<filename>.md`.
  sdk.addPluginInstruction("user", "persona", PERSONA_CONTENT);
  sdk.addPluginInstruction("user", "reveal-tone", REVEAL_TONE_CONTENT);
  sdk.addPluginInstruction("user", "finale-tone", FINALE_TONE_CONTENT);

  // trivia:rounds — the tools the game crons call. Cron-only: never in the integrations
  // catalog, loaded by every spec `buildGameSpecs` emits through `toolGroups`.
  const rounds = sdk.registerCronToolGroup("rounds");
  rounds.registerTool(
    "member",
    createFindPreviousSubjectsTool(data),
    sdk.t("label.find_previous_subjects"),
  );
  rounds.registerTool("admin", createLockQuestionsTool(data, sdk), sdk.t("label.lock_questions"));
  rounds.registerTool("admin", createRemindUnplayedTool(data, sdk), sdk.t("label.remind_unplayed"));

  // trivia:management — admin config, correction and season tools, plus both admin
  // instructions. `attach_integration("trivia:management")` reveals everything in one shot.
  const management = sdk.registerToolGroup("management", {
    description: getTriviaManagementDescription(seasonsEnabled),
  });
  management.addInstruction("admin", "trivia-management", TRIVIA_MANAGEMENT_INSTRUCTION);
  management.addInstruction("admin", "trivia-games", TRIVIA_GAMES_ADMIN_INSTRUCTION);
  management.registerTool(
    "admin",
    createUpsertGameTool(undefined, data),
    sdk.t("label.upsert_game"),
  );
  management.registerTool("admin", createDeleteGameTool(), sdk.t("label.delete_game"));
  management.registerTool(
    "admin",
    createSetWorkspaceConfigTool(),
    sdk.t("label.set_workspace_config"),
  );
  management.registerTool("admin", createAddCategoriesTool(data), sdk.t("label.add_categories"));
  management.registerTool(
    "admin",
    createRemoveCategoriesTool(data),
    sdk.t("label.remove_categories"),
  );
  management.registerTool("admin", createOverrideAnswerTool(data), sdk.t("label.override_answer"));
  management.registerTool(
    "admin",
    createOverrideQuestionTool(data, sdk),
    sdk.t("label.override_question"),
  );
  management.registerTool("admin", createRemoveCheatTool(data), sdk.t("label.remove_cheat"));
  management.registerTool(
    "admin",
    createGetQuestionHistoryTool(data),
    sdk.t("label.question_history"),
  );

  // trivia:play — player questions about games, scores and past questions.
  const play = sdk.registerToolGroup("play", { description: getTriviaPlayDescription() });
  play.addInstruction("user", "follow-ups", FOLLOW_UP_GUIDANCE);
  play.registerTool("member", createRetrieveScoresTool(data), sdk.t("label.retrieve_scores"));
  play.registerTool("member", createExplainCascadeTool(data), sdk.t("label.explain_cascade"));

  registerOn(
    [rounds, play, management],
    "member",
    findPreviousQuestions,
    sdk.t("label.find_previous"),
  );
  registerOn([management, play], "member", listGames, sdk.t("label.list_games"));
  // The game crons run these, and so do the interactive admin flows the admin instructions walk
  // through: replacing or topping up a question (get_ideas → save_question → post_questions),
  // reprocessing a revealed batch (compute_answers → set_reveal_narrative →
  // refresh_question_cards), settling a question (the reveal settles prediction questions before
  // scoring them) and ending a season.
  const roundsAndManagement = [rounds, management];
  registerOn(roundsAndManagement, "admin", getIdeas, sdk.t("label.get_ideas"));
  registerOn(roundsAndManagement, "admin", saveQuestion, sdk.t("label.save_question"));
  registerOn(roundsAndManagement, "admin", postQuestions, sdk.t("label.post_questions"));
  registerOn(roundsAndManagement, "admin", computeAnswers, sdk.t("label.compute_answers"));
  registerOn(roundsAndManagement, "admin", setRevealNarrative, sdk.t("label.set_reveal_narrative"));
  registerOn(
    roundsAndManagement,
    "admin",
    refreshQuestionCards,
    sdk.t("label.refresh_question_cards"),
  );
  registerOn(roundsAndManagement, "admin", settleQuestion, sdk.t("label.settle_question"));
  registerOn(roundsAndManagement, "admin", endSeason, sdk.t("label.end_season"));
  management.registerTool("admin", unlockQuestions, sdk.t("label.unlock_questions"));

  if (seasonsEnabled) {
    management.registerTool(
      "admin",
      createCheckSeasonStatusTool(data),
      sdk.t("label.check_season"),
    );
    management.registerTool("admin", createUpsertSeasonTool(data), sdk.t("label.upsert_season"));
    management.registerTool("admin", createDeleteSeasonTool(data), sdk.t("label.delete_season"));
    management.registerTool("admin", createListSeasonsTool(data), sdk.t("label.list_seasons"));
    management.addInstruction("admin", "trivia-seasons", SEASONS_ADMIN_ADDENDUM);
    sdk.logger.info(
      "seasons enabled — registered check_season_status, upsert_season, delete_season, list_seasons",
    );
  }

  registerInteractiveHandlers({
    data,
    sdk,
    getGameNames: () => (loadTriviaConfig()?.games ?? []).map((g) => g.name),
  });

  installHintButtonHandler(sdk, {
    data,
    getGameNames: () => (loadTriviaConfig()?.games ?? []).map((g) => g.name),
  });

  installPostGameButtons(sdk, POST_GAME_BUTTONS, {
    data,
    getGameNames: () => (loadTriviaConfig()?.games ?? []).map((g) => g.name),
  });

  // Reconcile plugin-managed cron jobs from games[]. Passing the full spec list
  // (even when empty) is the contract: the SDK deletes prior plugin-managed trivia
  // jobs whose specKey isn't in the new list, so removing a game from config makes
  // its jobs disappear. Disabled games (`enabled: false`) are filtered out inside
  // buildGameSpecs.
  const triviaCfg = loadTriviaConfig();
  const games: TriviaGame[] = triviaCfg?.games ?? [];
  const offDays: OffDay[] | undefined = triviaCfg?.offDays;
  const specs = buildGameSpecs(games, rounds, offDays);
  await sdk.reconcileCronJobs("trivia", specs);
  if (games.length > 0) {
    sdk.logger.info(`reconciled ${specs.length} cron job specs across ${games.length} game(s)`);
  }

  // The core boot pass replays missed lock/reveal/question slots (each spec declares
  // `replayWindowMinutes`); the question gate decides whether a question replay is still
  // worth posting.
  for (const game of games) {
    sdk.onBeforeCronFire(
      `${game.name}:question`,
      createQuestionReplayGate(sdk, () =>
        (loadTriviaConfig()?.games ?? []).find((g) => g.name === game.name),
      ),
    );
  }
};
