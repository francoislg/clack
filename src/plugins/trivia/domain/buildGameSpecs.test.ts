import { describe, it, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import { buildGameSpecs } from "./buildGameSpecs.js";
import { setTriviaLogger, _resetTriviaLogger } from "../core/pluginLogger.js";
import type { TriviaGame } from "../core/configTypes.js";
import { createFakeSdk, type FakeToolGroup } from "../testHelpers.fakeSdk.js";

const baseGame: TriviaGame = {
  name: "ops",
  channel: "C1",
  questionCron: "0 9 * * 1-5",
  revealCron: "0 15 * * 1-5",
  timezone: "America/New_York",
};

const IMAGE_SEARCH_TOPICS = [
  "brave-image-search:search",
  "commons-image-search:search",
  "coverart-image-search:search",
  "tmdb-image-search:search",
];

let rounds: FakeToolGroup;

describe("buildGameSpecs", () => {
  beforeEach(() => {
    rounds = createFakeSdk().sdk.registerCronToolGroup("rounds");
  });

  it("returns an empty list when no games supplied", () => {
    const specs = buildGameSpecs([], rounds);
    assert.deepEqual(specs, []);
  });

  it("produces three specs per game with stable specKeys (question, reveal, reminder)", () => {
    const specs = buildGameSpecs([baseGame], rounds);
    assert.equal(specs.length, 3);
    assert.equal(specs[0].specKey, "ops:question");
    assert.equal(specs[1].specKey, "ops:reveal");
    assert.equal(specs[2].specKey, "ops:reminder");
  });

  it("question spec carries question cron + channel + timezone", () => {
    const [question] = buildGameSpecs([baseGame], rounds);
    assert.equal(question.cronExpression, "0 9 * * 1-5");
    assert.equal(question.channel, "C1");
    assert.equal(question.timezone, "America/New_York");
  });

  it("reveal spec carries reveal cron", () => {
    const [, reveal] = buildGameSpecs([baseGame], rounds);
    assert.equal(reveal.cronExpression, "0 15 * * 1-5");
  });

  it("each spec carries a descriptive name for displays", () => {
    const [question, reveal] = buildGameSpecs([baseGame], rounds);
    assert.equal(question.name, "Trivia: ops — question");
    assert.equal(reveal.name, "Trivia: ops — reveal");
  });

  it("non-flexible question spec requiredTools is get_ideas + post_questions only", () => {
    const [question] = buildGameSpecs([baseGame], rounds);
    assert.deepEqual(question.requiredTools, [
      rounds.toolName("get_ideas"),
      rounds.toolName("post_questions"),
    ]);
    assert.ok(question.requiredTools);
    // Conditional tools are excluded (in assertion order): predictions skip find_previous_questions,
    // a staged-pool slot skips save_question, and find_previous_subjects runs only in the image subflow.
    assert.ok(!question.requiredTools.includes(rounds.toolName("find_previous_questions")));
    assert.ok(!question.requiredTools.includes(rounds.toolName("save_question")));
    assert.ok(!question.requiredTools.includes(rounds.toolName("find_previous_subjects")));
  });

  it("flexible game question spec drops post_questions (a fire may post zero questions)", () => {
    const [question] = buildGameSpecs(
      [{ ...baseGame, format: { questions: [{}, {}], flexible: true } }],
      rounds,
    );
    assert.deepEqual(question.requiredTools, [rounds.toolName("get_ideas")]);
    assert.ok(question.requiredTools);
    assert.ok(!question.requiredTools.includes(rounds.toolName("post_questions")));
  });

  it("reveal spec requiredTools is the single-tool compute_answers list", () => {
    const [, reveal] = buildGameSpecs([baseGame], rounds);
    assert.deepEqual(reveal.requiredTools, [rounds.toolName("compute_answers")]);
  });

  it("no required-tools list contains a conditional or mutating tool (invariant guard)", () => {
    // The submit_response gate force-calls every requiredTools entry, so a list may only ever
    // hold tools called on 100% of valid runs. These are the known conditional/mutating offenders.
    const DENYLIST = [
      rounds.toolName("save_question"),
      rounds.toolName("find_previous_subjects"),
      rounds.toolName("settle_question"),
      rounds.toolName("set_reveal_narrative"),
      rounds.toolName("refresh_question_cards"),
      rounds.toolName("end_season"),
    ];
    const games: TriviaGame[] = [
      { ...baseGame, name: "full", prepCron: "0 8 * * *", lockCron: "0 14 * * *" },
      {
        ...baseGame,
        name: "flex",
        prepCron: "0 8 * * *",
        lockCron: "0 14 * * *",
        format: { questions: [{}, {}], flexible: true },
      },
    ];
    for (const spec of buildGameSpecs(games, rounds)) {
      for (const tool of DENYLIST) {
        assert.ok(
          !(spec.requiredTools ?? []).includes(tool),
          `${spec.specKey} requiredTools must not include conditional/mutating tool ${tool}`,
        );
      }
    }
  });

  it("question spec sets submitResponseMode to 'skipped'", () => {
    const [question] = buildGameSpecs([baseGame], rounds);
    assert.equal(question.submitResponseMode, "skipped");
  });

  it("reveal spec does NOT set submitResponseMode (reveal renders a real message)", () => {
    const [, reveal] = buildGameSpecs([baseGame], rounds);
    assert.equal(reveal.submitResponseMode, undefined);
  });

  it("question spec attaches response-rendering and the image-search groups; reveal only response-rendering", () => {
    const [question, reveal] = buildGameSpecs([baseGame], rounds);
    assert.deepEqual(question.attachedTopics, ["response-rendering", ...IMAGE_SEARCH_TOPICS]);
    assert.deepEqual(reveal.attachedTopics, ["response-rendering"]);
  });

  it("every spec loads the trivia:rounds group and none attaches the trivia topic", () => {
    const specs = buildGameSpecs(
      [{ ...baseGame, prepCron: "30 8 * * 1-5", lockCron: "0 14 * * 1-5" }],
      rounds,
    );
    assert.deepEqual(
      specs.map((spec) => spec.specKey),
      ["ops:prep", "ops:question", "ops:lock", "ops:reveal", "ops:reminder"],
    );
    for (const spec of specs) {
      assert.deepEqual(spec.toolGroups, [rounds], `${spec.specKey} must load trivia:rounds`);
      assert.ok(
        !(spec.attachedTopics ?? []).includes("trivia"),
        `${spec.specKey} must not attach the trivia topic`,
      );
    }
  });

  it("every requiredTools entry is a trivia:rounds tool name", () => {
    const specs = buildGameSpecs(
      [{ ...baseGame, prepCron: "30 8 * * 1-5", lockCron: "0 14 * * 1-5" }],
      rounds,
    );
    for (const spec of specs) {
      for (const tool of spec.requiredTools ?? []) {
        assert.match(tool, /^mcp__test_rounds__[a-z_]+$/, `${spec.specKey}: ${tool}`);
      }
    }
  });

  it("reveal spec NEVER includes the absorbed, conditional, or season tools", () => {
    const [, reveal] = buildGameSpecs([baseGame], rounds);
    assert.ok(reveal.requiredTools);
    assert.ok(!reveal.requiredTools.includes("mcp__clack__fetch_channel_messages"));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("find_previous_questions")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("get_question_history")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("submit_answers")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("retrieve_scores")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("check_season_status")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("upsert_season")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("delete_season")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("post_questions")));
    // Conditional reveal tools — excluded so the gate doesn't force-call them on runs where the
    // prompt skips them: settle_question (no predictions), end_season (not the round's final
    // fire), set_reveal_narrative (only when includeRevealInQuestions is "yes"), refresh_question_cards
    // (skipped on an empty batch).
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("settle_question")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("refresh_question_cards")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("end_season")));
    assert.ok(!reveal.requiredTools.includes(rounds.toolName("set_reveal_narrative")));
  });

  it("question prompt is non-empty and contains the boolean+choice path text", () => {
    const [question] = buildGameSpecs([baseGame], rounds);
    assert.ok(question.prompt.length > 100);
    assert.match(question.prompt, /BOOLEAN PATH/);
    assert.match(question.prompt, /CHOICE PATH/);
  });

  it("reveal prompt is a renderer brief sequencing compute → project → render", () => {
    const [, reveal] = buildGameSpecs([baseGame], rounds);
    assert.match(reveal.prompt, /compute_answers/);
    assert.match(reveal.prompt, /refresh_question_cards/);
    assert.doesNotMatch(reveal.prompt, /Call submit_answers/);
    assert.doesNotMatch(reveal.prompt, /Call retrieve_scores/);
  });

  it("output is independent of seasons state (pure function of TriviaGame[])", () => {
    // buildGameSpecs must NOT peek into any per-game seasons.json — its inputs are
    // only `games` and the optional `offDays`. Format-driven branching happens at run
    // time via the get_ideas payload, not at cron-spec build time. This test pins the
    // contract so adding seasons-aware logic later requires an intentional change here.
    const a = buildGameSpecs([baseGame], rounds);
    const b = buildGameSpecs([baseGame], rounds);
    assert.deepEqual(a, b);
    // Same call signature → identical output, regardless of any external state changes.
    assert.equal(a[0].prompt, b[0].prompt);
    assert.deepEqual(a[0].requiredTools, b[0].requiredTools);
  });

  it("three games produce nine specs in matching order (question, reveal, reminder per game)", () => {
    const games: TriviaGame[] = [
      { ...baseGame, name: "a", channel: "C1" },
      { ...baseGame, name: "b", channel: "C2" },
      { ...baseGame, name: "c", channel: "C3" },
    ];
    const specs = buildGameSpecs(games, rounds);
    assert.equal(specs.length, 9);
    assert.deepEqual(
      specs.map((s) => s.specKey),
      [
        "a:question",
        "a:reveal",
        "a:reminder",
        "b:question",
        "b:reveal",
        "b:reminder",
        "c:question",
        "c:reveal",
        "c:reminder",
      ],
    );
  });

  describe("prepCron — opt-in pre-staging schedule", () => {
    it("game without prepCron emits 3 specs (question, reveal, reminder)", () => {
      const specs = buildGameSpecs([baseGame], rounds);
      assert.equal(specs.length, 3);
      assert.deepEqual(
        specs.map((s) => s.specKey),
        ["ops:question", "ops:reveal", "ops:reminder"],
      );
    });

    it("game without prepCron retains the legacy SEND prompt on the question spec", () => {
      const [question] = buildGameSpecs([baseGame], rounds);
      // Legacy prompt does NOT contain the STAGED POOL CHECK section.
      assert.doesNotMatch(question.prompt, /STAGED POOL CHECK/);
    });

    it("game with prepCron emits 4 specs (prep, question, reveal, reminder in that order)", () => {
      const specs = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      assert.equal(specs.length, 4);
      assert.deepEqual(
        specs.map((s) => s.specKey),
        ["ops:prep", "ops:question", "ops:reveal", "ops:reminder"],
      );
    });

    it("prep spec is channelless (no channel field)", () => {
      const [prep] = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      assert.equal(prep.specKey, "ops:prep");
      assert.equal(prep.channel, undefined);
    });

    it("prep spec carries the prepCron expression + game timezone", () => {
      const [prep] = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      assert.equal(prep.cronExpression, "30 8 * * 1-5");
      assert.equal(prep.timezone, "America/New_York");
    });

    it("prep spec's requiredTools excludes post_questions and generation-conditional tools", () => {
      const [prep] = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      const expected = [rounds.toolName("get_ideas"), rounds.toolName("find_previous_questions")];
      assert.deepEqual(prep.requiredTools, expected);
      assert.ok(prep.requiredTools);
      assert.ok(!prep.requiredTools.includes(rounds.toolName("post_questions")));
      // A prep fire whose pool is already full correctly no-ops (zero save_question calls).
      assert.ok(!prep.requiredTools.includes(rounds.toolName("save_question")));
      assert.ok(!prep.requiredTools.includes(rounds.toolName("find_previous_subjects")));
    });

    it("prep spec uses the PREP_QUESTIONS_INSTRUCTIONS prompt and substitutes {game}", () => {
      const [prep] = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      assert.match(prep.prompt, /will NOT post any Slack message/i);
      assert.match(prep.prompt, /STAGED POOL CHECK/);
      // {game} substitution happened — the prompt no longer contains a literal "{game}"
      // placeholder and the bare game name appears.
      assert.ok(prep.prompt.includes('game: "ops"') || prep.prompt.includes('"ops"'));
    });

    it("prep spec is set to skipped submitResponseMode", () => {
      const [prep] = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      assert.equal(prep.submitResponseMode, "skipped");
    });

    it("prep spec attaches the image-search groups", () => {
      const [prep] = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      assert.deepEqual(prep.attachedTopics, IMAGE_SEARCH_TOPICS);
    });

    it("question spec switches to POST_QUESTIONS_INSTRUCTIONS when prepCron is set", () => {
      const specs = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      const question = specs.find((s) => s.specKey === "ops:question");
      assert.ok(question);
      assert.match(question.prompt, /STAGED POOL CHECK/);
      assert.match(question.prompt, /FILLED/);
      assert.match(question.prompt, /MISSING/);
    });

    it("question spec keeps the legacy SEND prompt when prepCron is absent", () => {
      const [question] = buildGameSpecs([baseGame], rounds);
      // SEND_QUESTIONS_INSTRUCTIONS does NOT mention the staged-pool concepts.
      assert.doesNotMatch(question.prompt, /STAGED POOL CHECK/);
      assert.doesNotMatch(question.prompt, /FILLED/);
    });

    it("skipDates propagates to all 4 specs when prepCron is set", () => {
      const offDays = [{ date: "12-25", label: "Christmas" }];
      const specs = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds, offDays);
      assert.equal(specs.length, 4);
      for (const spec of specs) {
        assert.deepEqual(spec.skipDates, offDays);
      }
    });

    it("each prep spec carries a descriptive name for displays", () => {
      const [prep] = buildGameSpecs([{ ...baseGame, prepCron: "30 8 * * 1-5" }], rounds);
      assert.equal(prep.name, "Trivia: ops — prep");
    });

    describe("warnIfPrepAfterQuestion", () => {
      const warnSpy = vi.fn();

      beforeEach(() => {
        warnSpy.mockReset();
        setTriviaLogger({
          debug: () => {},
          info: () => {},
          warn: warnSpy,
          error: () => {},
        });
        // Pin "now" to Monday 2026-06-01 06:00 America/New_York so the cron's
        // next-fire calculation is deterministic regardless of when the test runs.
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-06-01T10:00:00Z")); // 06:00 EDT
      });

      afterEach(() => {
        vi.useRealTimers();
        _resetTriviaLogger();
      });

      it("warns when prepCron fires AFTER questionCron on the next matching date", () => {
        buildGameSpecs(
          [
            {
              ...baseGame,
              questionCron: "0 9 * * 1-5",
              // 6 PM weekdays — clearly AFTER 9 AM weekdays on the same Monday.
              prepCron: "0 18 * * 1-5",
            },
          ],
          rounds,
        );
        const prepWarnings = warnSpy.mock.calls.filter((call) => /prepCron/.test(String(call[0])));
        assert.equal(prepWarnings.length, 1);
        const message = String(prepWarnings[0][0]);
        assert.match(message, /prepCron.*fires AFTER questionCron/i);
        assert.match(message, /ops/);
      });

      it("does NOT warn when prepCron fires BEFORE questionCron", () => {
        buildGameSpecs(
          [
            {
              ...baseGame,
              prepCron: "30 8 * * 1-5",
              questionCron: "0 9 * * 1-5",
            },
          ],
          rounds,
        );
        // Filter to only prep-related warnings (the reveal-before-question warning is
        // a separate side effect, irrelevant to this test).
        const prepWarnings = warnSpy.mock.calls.filter((call) => /prepCron/.test(String(call[0])));
        assert.equal(prepWarnings.length, 0);
      });

      it("does NOT warn when prepCron is absent", () => {
        buildGameSpecs([baseGame], rounds);
        const prepWarnings = warnSpy.mock.calls.filter((call) => /prepCron/.test(String(call[0])));
        assert.equal(prepWarnings.length, 0);
      });

      it("does NOT warn when built between today's prep and question fires", () => {
        vi.setSystemTime(new Date("2026-06-01T12:45:00Z")); // 08:45 EDT
        buildGameSpecs(
          [{ ...baseGame, prepCron: "30 8 * * 1-5", questionCron: "0 9 * * 1-5" }],
          rounds,
        );
        const prepWarnings = warnSpy.mock.calls.filter((call) => /prepCron/.test(String(call[0])));
        assert.equal(prepWarnings.length, 0);
      });
    });
  });

  describe("warnIfRevealBeforeQuestion", () => {
    const warnSpy = vi.fn();
    const revealWarnings = () =>
      warnSpy.mock.calls.filter((call) => /revealCron/.test(String(call[0])));

    beforeEach(() => {
      warnSpy.mockReset();
      setTriviaLogger({ debug: () => {}, info: () => {}, warn: warnSpy, error: () => {} });
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
      _resetTriviaLogger();
    });

    it("warns when the reveal fires earlier in the day than the question", () => {
      vi.setSystemTime(new Date("2026-06-01T10:00:00Z")); // Monday 06:00 EDT
      buildGameSpecs(
        [{ ...baseGame, questionCron: "0 16 * * 1-5", revealCron: "0 8 * * 1-5" }],
        rounds,
      );
      assert.equal(revealWarnings().length, 1);
      assert.match(String(revealWarnings()[0][0]), /revealCron.*fires before questionCron/);
    });

    it("does NOT warn when built between today's question and reveal fires", () => {
      vi.setSystemTime(new Date("2026-06-01T19:53:00Z")); // Monday 15:53 EDT
      buildGameSpecs(
        [{ ...baseGame, questionCron: "0 8 * * 1-5", revealCron: "0 16 * * 1-5" }],
        rounds,
      );
      assert.equal(revealWarnings().length, 0);
    });

    it("does NOT warn when the reveal fires later in the day than the question", () => {
      vi.setSystemTime(new Date("2026-06-01T10:00:00Z")); // Monday 06:00 EDT
      buildGameSpecs(
        [{ ...baseGame, questionCron: "0 8 * * 1-5", revealCron: "0 16 * * 1-5" }],
        rounds,
      );
      assert.equal(revealWarnings().length, 0);
    });
  });

  describe("lockCron — opt-in voting lock schedule", () => {
    it("game without lockCron emits no lock spec (legacy behavior)", () => {
      const specs = buildGameSpecs([baseGame], rounds);
      assert.ok(!specs.some((s) => s.specKey === "ops:lock"));
    });

    it("game with lockCron emits an additional ops:lock spec", () => {
      const specs = buildGameSpecs([{ ...baseGame, lockCron: "0 19 * * 1-5" }], rounds);
      assert.equal(specs.length, 4);
      assert.deepEqual(
        specs.map((s) => s.specKey),
        ["ops:question", "ops:lock", "ops:reveal", "ops:reminder"],
      );
    });

    it("lock spec is channelless (no channel field)", () => {
      const lock = buildGameSpecs([{ ...baseGame, lockCron: "0 19 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:lock",
      );
      assert.ok(lock);
      assert.equal(lock.channel, undefined);
    });

    it("lock spec carries the lockCron expression + game timezone + descriptive name", () => {
      const lock = buildGameSpecs([{ ...baseGame, lockCron: "0 19 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:lock",
      );
      assert.ok(lock);
      assert.equal(lock.cronExpression, "0 19 * * 1-5");
      assert.equal(lock.timezone, "America/New_York");
      assert.equal(lock.name, "Trivia: ops — lock");
    });

    it("lock spec's requiredTools is just lock_questions — excludes post_questions", () => {
      const lock = buildGameSpecs([{ ...baseGame, lockCron: "0 19 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:lock",
      );
      assert.ok(lock);
      assert.deepEqual(lock.requiredTools, [rounds.toolName("lock_questions")]);
      assert.ok(!lock.requiredTools.includes(rounds.toolName("post_questions")));
    });

    it("lock spec is set to skipped submitResponseMode and attaches no topic", () => {
      const lock = buildGameSpecs([{ ...baseGame, lockCron: "0 19 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:lock",
      );
      assert.ok(lock);
      assert.equal(lock.submitResponseMode, "skipped");
      assert.equal(lock.attachedTopics, undefined);
    });

    it("lock spec uses the LOCK_QUESTIONS_INSTRUCTIONS prompt with {game} substituted", () => {
      const lock = buildGameSpecs([{ ...baseGame, lockCron: "0 19 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:lock",
      );
      assert.ok(lock);
      assert.match(lock.prompt, /lock_questions/);
      assert.match(lock.prompt, /Freeze voting for game `ops`/);
    });

    it("skipDates propagates to the lock spec", () => {
      const offDays = [{ date: "12-25", label: "Christmas" }];
      const lock = buildGameSpecs(
        [{ ...baseGame, lockCron: "0 19 * * 1-5" }],
        rounds,
        offDays,
      ).find((s) => s.specKey === "ops:lock");
      assert.ok(lock);
      assert.deepEqual(lock.skipDates, offDays);
    });

    it("prep + lock together emit five specs in question/lock/reveal order after prep + reminder", () => {
      const specs = buildGameSpecs(
        [{ ...baseGame, prepCron: "30 8 * * 1-5", lockCron: "0 19 * * 1-5" }],
        rounds,
      );
      assert.deepEqual(
        specs.map((s) => s.specKey),
        ["ops:prep", "ops:question", "ops:lock", "ops:reveal", "ops:reminder"],
      );
    });
  });

  describe("reminder schedule — always-on when revealCron is shiftable", () => {
    it("game with shiftable revealCron emits a reminder spec", () => {
      const specs = buildGameSpecs([{ ...baseGame, revealCron: "0 16 * * 1-5" }], rounds);
      assert.equal(specs.length, 3);
      const reminder = specs.find((s) => s.specKey === "ops:reminder");
      assert.ok(reminder);
      assert.equal(reminder.name, "Trivia: ops — reminder");
    });

    it("reminder spec is channelless (no channel field)", () => {
      const reminder = buildGameSpecs([{ ...baseGame, revealCron: "0 16 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:reminder",
      );
      assert.ok(reminder);
      assert.equal(reminder.channel, undefined);
    });

    it("reminder spec carries the derived cron (reveal hour minus 1) + game timezone", () => {
      const reminder = buildGameSpecs([{ ...baseGame, revealCron: "0 16 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:reminder",
      );
      assert.ok(reminder);
      assert.equal(reminder.cronExpression, "0 15 * * 1-5");
      assert.equal(reminder.timezone, "America/New_York");
    });

    it("reminder spec's requiredTools is just remind_unplayed", () => {
      const reminder = buildGameSpecs([{ ...baseGame, revealCron: "0 16 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:reminder",
      );
      assert.ok(reminder);
      assert.deepEqual(reminder.requiredTools, [rounds.toolName("remind_unplayed")]);
    });

    it("reminder spec is set to skipped submitResponseMode and attaches no topic", () => {
      const reminder = buildGameSpecs([{ ...baseGame, revealCron: "0 16 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:reminder",
      );
      assert.ok(reminder);
      assert.equal(reminder.submitResponseMode, "skipped");
      assert.equal(reminder.attachedTopics, undefined);
    });

    it("reminder spec uses the REMIND_UNPLAYED_INSTRUCTIONS prompt with {game} substituted", () => {
      const reminder = buildGameSpecs([{ ...baseGame, revealCron: "0 16 * * 1-5" }], rounds).find(
        (s) => s.specKey === "ops:reminder",
      );
      assert.ok(reminder);
      assert.match(reminder.prompt, /remind_unplayed/);
      assert.match(reminder.prompt, /game `ops`/);
    });

    it("non-shiftable revealCron (hour 0) emits no reminder spec", () => {
      const specs = buildGameSpecs([{ ...baseGame, revealCron: "30 0 * * *" }], rounds);
      // Only question and reveal, no reminder
      assert.equal(specs.length, 2);
      assert.ok(!specs.some((s) => s.specKey === "ops:reminder"));
    });

    it("non-shiftable revealCron (list hour) emits no reminder spec", () => {
      const specs = buildGameSpecs([{ ...baseGame, revealCron: "0 9,17 * * *" }], rounds);
      // Only question and reveal, no reminder
      assert.equal(specs.length, 2);
      assert.ok(!specs.some((s) => s.specKey === "ops:reminder"));
    });

    it("skipDates propagates to the reminder spec", () => {
      const offDays = [{ date: "12-25", label: "Christmas" }];
      const reminder = buildGameSpecs(
        [{ ...baseGame, revealCron: "0 16 * * 1-5" }],
        rounds,
        offDays,
      ).find((s) => s.specKey === "ops:reminder");
      assert.ok(reminder);
      assert.deepEqual(reminder.skipDates, offDays);
    });
  });

  describe("replay windows", () => {
    it("lock, reveal and question declare the full 14-day replay window; prep and reminder declare none", () => {
      const specs = buildGameSpecs(
        [{ ...baseGame, prepCron: "30 8 * * 1-5", lockCron: "0 19 * * 1-5" }],
        rounds,
      );
      assert.deepEqual(
        specs.map((s) => [s.specKey, s.replayWindowMinutes]),
        [
          ["ops:prep", undefined],
          ["ops:question", 20160],
          ["ops:lock", 20160],
          ["ops:reveal", 20160],
          ["ops:reminder", undefined],
        ],
      );
    });
  });

  describe("offDays propagation", () => {
    it("propagates offDays into every emitted spec's skipDates", () => {
      const offDays = [
        { date: "12-25", label: "Christmas" },
        { date: "01-01", label: "New Year's Day" },
      ];
      const games: TriviaGame[] = [
        { ...baseGame, name: "a", channel: "C1" },
        { ...baseGame, name: "b", channel: "C2" },
      ];
      const specs = buildGameSpecs(games, rounds, offDays);
      assert.equal(specs.length, 6);
      for (const spec of specs) {
        assert.deepEqual(spec.skipDates, offDays);
      }
    });

    it("emits no skipDates field when offDays is undefined", () => {
      const [question, reveal] = buildGameSpecs([baseGame], rounds);
      assert.equal(question.skipDates, undefined);
      assert.equal(reveal.skipDates, undefined);
    });

    it("emits no skipDates field when offDays is an empty array", () => {
      const [question, reveal] = buildGameSpecs([baseGame], rounds, []);
      assert.equal(question.skipDates, undefined);
      assert.equal(reveal.skipDates, undefined);
    });
  });
});
