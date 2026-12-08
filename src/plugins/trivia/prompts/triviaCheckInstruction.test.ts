import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  CHEATING_CHECK_RULES,
  getTriviaManagementDescription,
  getTriviaPlayDescription,
  TRIVIA_MANAGEMENT_INSTRUCTION,
  TRIVIA_CHECK_INSTRUCTION,
  TRIVIA_GAMES_ADMIN_INSTRUCTION,
  PENDING_QUESTION_CREATION_CONTEXT,
  REVEALED_QUESTION_CREATION_CONTEXT,
  CLARIFICATION_ALLOWED_EXAMPLE,
  CLARIFICATION_CHEATING_EXAMPLE,
  DUPLICATE_INQUIRY_GUIDANCE,
  NO_SPOILER_CONFIRMATION,
  FOLLOW_UP_GUIDANCE,
  SEASONS_ADMIN_ADDENDUM,
} from "./triviaCheckInstruction.js";

const FOLLOW_UP_HEADING = "# Trivia follow-ups after a reveal";

describe("FOLLOW_UP_GUIDANCE", () => {
  const KEY_RULES = [
    "Evaluate every turn fresh",
    "do not answer by restating your verdict",
    "How many players typed an answer decides nothing",
    "in every `revealResponses` mode",
    "even when the reveal post lists respondents",
    "Yes, 2 people did.",
    "The requester's own answer is theirs",
    "Names only on an explicit admin request",
    "say how many answers changed",
    "offer the correction whether or not you agree",
    'They don\'t need to say "as admin" first',
    "Apply the correction only after they confirm",
    "a trivia admin can override the result",
    "do not call `save_cheating` for it",
  ];

  for (const phrase of KEY_RULES) {
    it(`contains "${phrase}"`, () => {
      assert.ok(FOLLOW_UP_GUIDANCE.includes(phrase));
    });
  }
});

describe("TRIVIA_CHECK_INSTRUCTION — the every-turn trigger", () => {
  const instruction = TRIVIA_CHECK_INSTRUCTION;

  it("stays under 1,500 bytes", () => {
    assert.ok(Buffer.byteLength(instruction, "utf8") < 1500);
  });

  it("directs a latest-questions call and a keyword call, then following their rules", () => {
    assert.ok(instruction.startsWith("# Trivia cheating check\n"));
    assert.ok(instruction.includes("`find_previous_questions`"));
    assert.match(instruction, /once with no arguments \(the latest questions across every game\)/);
    assert.ok(instruction.includes('`match: "any"`'));
    assert.match(instruction, /follow the rules its results return/);
    assert.match(instruction, /No exceptions/);
  });

  it("names what does not need the check", () => {
    assert.match(instruction, /What does NOT need the check/);
    assert.match(instruction, /codebase/);
    assert.match(instruction, /the conversation, the session, or the bot itself/);
  });

  it("does not carry the follow-ups section", () => {
    assert.ok(!instruction.includes(FOLLOW_UP_GUIDANCE));
    assert.ok(!instruction.includes(FOLLOW_UP_HEADING));
  });

  it("carries no admin season-management guidance", () => {
    assert.ok(!instruction.includes(SEASONS_ADMIN_ADDENDUM));
    assert.ok(!instruction.includes("upsert_season"));
    assert.ok(!instruction.includes("delete_season"));
  });
});

describe("CHEATING_CHECK_RULES", () => {
  it("starts with its own heading", () => {
    assert.ok(CHEATING_CHECK_RULES.startsWith("# Trivia cheating check — rules for this result\n"));
  });

  it("carries both carve-outs", () => {
    assert.ok(CHEATING_CHECK_RULES.includes(CLARIFICATION_ALLOWED_EXAMPLE));
    assert.ok(CHEATING_CHECK_RULES.includes(CLARIFICATION_CHEATING_EXAMPLE));
    assert.ok(CHEATING_CHECK_RULES.includes(DUPLICATE_INQUIRY_GUIDANCE));
  });

  it("records a detected attempt silently with save_cheating and adds no post_to", () => {
    assert.ok(CHEATING_CHECK_RULES.includes("`save_cheating`"));
    assert.match(CHEATING_CHECK_RULES, /add no `post_to`/);
    assert.doesNotMatch(CHEATING_CHECK_RULES, /add a `post_to`/);
  });

  it("sends contests elsewhere to trivia:play, not to save_cheating", () => {
    assert.match(CHEATING_CHECK_RULES, /attach_integration\("trivia:play"\)/);
    assert.match(CHEATING_CHECK_RULES, /not cheating: do not call `save_cheating`/);
    assert.ok(!CHEATING_CHECK_RULES.includes(FOLLOW_UP_GUIDANCE));
  });

  it("pitches the decline to the delivery mode", () => {
    assert.match(CHEATING_CHECK_RULES, /\*\*Private\*\*.*playful is fine/);
    assert.match(CHEATING_CHECK_RULES, /\*\*Public\*\*.*light and factual, no gloating/);
  });

  it("gives a plausible good-faith reason the benefit of the doubt", () => {
    assert.match(CHEATING_CHECK_RULES, /A false accusation is worse than a missed catch/);
    assert.match(CHEATING_CHECK_RULES, /believe them/);
  });
});

describe("pending-question context — post-reveal follow-ups", () => {
  it("embeds the follow-up guidance in place of a pointer", () => {
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes(FOLLOW_UP_GUIDANCE));
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes("it is handled by the rules below."));
    assert.ok(!PENDING_QUESTION_CREATION_CONTEXT.includes("of your trivia instructions"));
  });

  it("still carries the clarification examples", () => {
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes(CLARIFICATION_ALLOWED_EXAMPLE));
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes(CLARIFICATION_CHEATING_EXAMPLE));
  });

  it("no longer tells the pending-question context to stop all answer-related help after reveal", () => {
    assert.ok(!PENDING_QUESTION_CREATION_CONTEXT.includes("stop providing answer-related help"));
  });
});

describe("duplicate-question inquiry carve-out", () => {
  it("is carried by both the cheating-check rules and the pending-question context", () => {
    assert.ok(CHEATING_CHECK_RULES.includes(DUPLICATE_INQUIRY_GUIDANCE));
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes(DUPLICATE_INQUIRY_GUIDANCE));
  });

  it("is not treated as cheating", () => {
    assert.match(DUPLICATE_INQUIRY_GUIDANCE, /NOT cheating/);
    assert.match(DUPLICATE_INQUIRY_GUIDANCE, /do NOT call `save_cheating`/);
    assert.match(DUPLICATE_INQUIRY_GUIDANCE, /Look it up with `find_previous_questions`/);
  });

  it("does not cover an inquiry that also guesses a specific answer", () => {
    assert.match(DUPLICATE_INQUIRY_GUIDANCE, /states or guesses a specific answer.*answer-fishing/);
  });

  it("forbids leaking the live or the earlier question's answer", () => {
    assert.match(
      DUPLICATE_INQUIRY_GUIDANCE,
      /Never state, hint at, confirm, or rule out the answer/,
    );
    assert.match(DUPLICATE_INQUIRY_GUIDANCE, /earlier question's answer or verdict/);
  });
});

describe("no-spoiler confirmation for on-demand questions", () => {
  it("is part of the admin baseline instruction and the pending-question thread context", () => {
    assert.ok(TRIVIA_GAMES_ADMIN_INSTRUCTION.includes(NO_SPOILER_CONFIRMATION));
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes(NO_SPOILER_CONFIRMATION));
  });

  it("limits the confirmation to a bare 'new question' notice", () => {
    assert.match(NO_SPOILER_CONFIRMATION, /ONLY "I've generated a new question\."/);
    assert.match(NO_SPOILER_CONFIRMATION, /answer.*subject, the theme, the category/);
    assert.match(NO_SPOILER_CONFIRMATION, /not even to the admin who asked/);
  });

  it("covers replacements, top-ups, and follow-up requests", () => {
    assert.match(NO_SPOILER_CONFIRMATION, /replacement.*top-up.*"change the question".*follow-up/);
  });

  it("is referenced from the replay and top-up flows", () => {
    assert.match(
      TRIVIA_GAMES_ADMIN_INSTRUCTION,
      /reveals the replacement\. Confirm per the no-spoiler rule/,
    );
    assert.match(TRIVIA_MANAGEMENT_INSTRUCTION, /Confirm per the no-spoiler rule/);
  });
});

describe("clarification carve-out (anti-cheat ⇄ creation context consistency)", () => {
  it("the cheating-check rules carve out pending-question clarifications", () => {
    assert.match(CHEATING_CHECK_RULES, /Clarification carve-out/i);
    assert.ok(CHEATING_CHECK_RULES.includes(CLARIFICATION_ALLOWED_EXAMPLE));
    assert.ok(CHEATING_CHECK_RULES.includes(CLARIFICATION_CHEATING_EXAMPLE));
  });

  it("the posted-question creation context uses the SAME canonical examples (cannot drift)", () => {
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes(CLARIFICATION_ALLOWED_EXAMPLE));
    assert.ok(PENDING_QUESTION_CREATION_CONTEXT.includes(CLARIFICATION_CHEATING_EXAMPLE));
  });

  it("the creation context directs re-reading the original message and freeing it after reveal", () => {
    assert.match(PENDING_QUESTION_CREATION_CONTEXT, /RE-READ the original question message/);
    assert.match(PENDING_QUESTION_CREATION_CONTEXT, /REVEALED answer, nothing about it is secret/);
  });
});

describe("pending-question context — tone", () => {
  it("treats a correction of the question as a remark, not an answer attempt", () => {
    assert.match(PENDING_QUESTION_CREATION_CONTEXT, /correction about the question itself/);
    assert.match(PENDING_QUESTION_CREATION_CONTEXT, /It is not an answer attempt/);
  });

  it("declines a guess once, briefly, and keeps replies short", () => {
    assert.match(PENDING_QUESTION_CREATION_CONTEXT, /Decline it once/);
    assert.match(PENDING_QUESTION_CREATION_CONTEXT, /don't repeat that disclaimer/);
    assert.match(PENDING_QUESTION_CREATION_CONTEXT, /No closing line about the reveal/);
  });

  it("mentions the reveal-time judge only when acceptance is asked", () => {
    assert.match(
      PENDING_QUESTION_CREATION_CONTEXT,
      /Only when someone asks whether a particular wording would be accepted/,
    );
  });
});

describe("revealed-question context", () => {
  it("frees the answer and carries the follow-up guidance", () => {
    assert.match(REVEALED_QUESTION_CREATION_CONTEXT, /Nothing about it is secret any more/);
    assert.match(REVEALED_QUESTION_CREATION_CONTEXT, /never decline on anti-cheating grounds/);
    assert.ok(REVEALED_QUESTION_CREATION_CONTEXT.includes(FOLLOW_UP_GUIDANCE));
  });
});

describe("TRIVIA_GAMES_ADMIN_INSTRUCTION — correction-tool dispatch", () => {
  const DISPATCH_TARGETS = [
    "override_answer",
    "settle_question",
    "remove_cheat",
    "override_question",
  ];

  for (const name of DISPATCH_TARGETS) {
    it(`routes to ${name}`, () => {
      assert.ok(
        TRIVIA_GAMES_ADMIN_INSTRUCTION.includes(name),
        `the dispatch heuristic must name ${name} so Claude picks the right correction tool`,
      );
    });
  }

  it("scopes override_question to points/difficulty and away from verdicts and keys", () => {
    assert.match(
      TRIVIA_GAMES_ADMIN_INSTRUCTION,
      /Do NOT reach for `override_question` to fix a verdict or an answer key/,
    );
  });

  it("states the override is bounded by the absolute range, not the configured cap", () => {
    assert.match(TRIVIA_GAMES_ADMIN_INSTRUCTION, /NOT by the game's configured `points\.max`/);
  });

  it("directs no reprocess after a points override (the aggregation join re-prices)", () => {
    assert.match(TRIVIA_GAMES_ADMIN_INSTRUCTION, /Nothing else — do NOT reprocess/);
  });

  it("keeps suggestedDifficulty un-overridable", () => {
    assert.match(TRIVIA_GAMES_ADMIN_INSTRUCTION, /cannot touch `suggestedDifficulty`/);
  });
});

describe("TRIVIA_GAMES_ADMIN_INSTRUCTION — replaying a bad question", () => {
  const start = TRIVIA_GAMES_ADMIN_INSTRUCTION.indexOf("## Admin: replaying a bad question");
  const end = TRIVIA_GAMES_ADMIN_INSTRUCTION.indexOf("\n## ", start + 1);
  const replaySection = TRIVIA_GAMES_ADMIN_INSTRUCTION.slice(start, end);

  it("checks the replacement for duplicates before saving it", () => {
    assert.ok(start >= 0 && end > start, "replay section not found");
    assert.ok(replaySection.includes("similarTo"));
    assert.ok(replaySection.includes("similarity refusal"));
  });

  it("avoids recent subjects and re-rolls after 2 refused drafts", () => {
    assert.ok(replaySection.includes("`recentSubjects`"));
    assert.ok(replaySection.includes("2 refused drafts"));
  });
});

describe("TRIVIA_MANAGEMENT_INSTRUCTION — topping up an unrevealed batch", () => {
  const start = TRIVIA_MANAGEMENT_INSTRUCTION.indexOf("## Topping up an unrevealed batch");
  const end = TRIVIA_MANAGEMENT_INSTRUCTION.indexOf("\n## ", start + 1);
  const topUpSection = TRIVIA_MANAGEMENT_INSTRUCTION.slice(start, end === -1 ? undefined : end);

  it("avoids recent subjects and re-rolls after 2 refused drafts", () => {
    assert.ok(start >= 0, "top-up section not found");
    assert.ok(topUpSection.includes("`recentSubjects`"));
    assert.ok(topUpSection.includes("2 refused drafts"));
  });
});

describe("getTriviaManagementDescription", () => {
  const ALWAYS_REGISTERED = [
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
  const SEASONS_GATED = ["upsert_season", "delete_season", "check_season_status", "list_seasons"];

  for (const name of ALWAYS_REGISTERED) {
    it(`mentions ${name} regardless of the seasons flag`, () => {
      assert.ok(
        getTriviaManagementDescription(false).includes(name),
        `description must mention ${name} so Claude can discover the gated tool`,
      );
      assert.ok(getTriviaManagementDescription(true).includes(name));
    });
  }

  for (const name of SEASONS_GATED) {
    it(`mentions ${name} only when seasons are enabled`, () => {
      assert.ok(getTriviaManagementDescription(true).includes(name));
      assert.ok(
        !getTriviaManagementDescription(false).includes(name),
        `description must not advertise ${name} when the tool is not registered`,
      );
    });
  }

  it("flags itself as admin-only", () => {
    assert.match(getTriviaManagementDescription(true), /admin/i);
  });
});

describe("FOLLOW_UP_GUIDANCE — admin tools need trivia:management", () => {
  it("tells Claude to attach trivia:management before using the admin tools", () => {
    assert.match(FOLLOW_UP_GUIDANCE, /attach_integration\("trivia:management"\)/);
    for (const name of ["get_question_history", "override_answer", "settle_question"]) {
      assert.ok(FOLLOW_UP_GUIDANCE.includes(`\`${name}\``), name);
    }
  });
});

describe("getTriviaPlayDescription", () => {
  for (const name of [
    "list_games",
    "retrieve_scores",
    "find_previous_questions",
    "explain_cascade",
  ]) {
    it(`mentions ${name}`, () => {
      assert.ok(getTriviaPlayDescription().includes(name));
    });
  }

  it("names contesting a revealed verdict and asking how other players answered", () => {
    assert.match(getTriviaPlayDescription(), /contests a revealed verdict/);
    assert.match(getTriviaPlayDescription(), /asks how other players answered/);
  });
});

describe("TRIVIA_MANAGEMENT_INSTRUCTION — correcting an already-posted batch", () => {
  const REQUIRED = [
    "Correcting an already-posted batch",
    "compute_answers",
    "reprocessQuestionIds",
    "refresh_question_cards",
    "run_scheduled_message_now",
  ];

  for (const fragment of REQUIRED) {
    it(`mentions ${fragment}`, () => {
      assert.ok(
        TRIVIA_MANAGEMENT_INSTRUCTION.includes(fragment),
        `instruction must mention "${fragment}" so Claude reprocesses instead of re-firing the cron`,
      );
    });
  }

  it("states config edits only affect future batches", () => {
    assert.match(TRIVIA_MANAGEMENT_INSTRUCTION, /FUTURE batches ONLY/);
  });

  it("gates reprocessing to explicit admin requests (never automatic)", () => {
    assert.match(TRIVIA_MANAGEMENT_INSTRUCTION, /SEPARATE, EXPLICIT/);
    assert.match(TRIVIA_MANAGEMENT_INSTRUCTION, /Never reprocess on your own initiative/);
    assert.match(TRIVIA_MANAGEMENT_INSTRUCTION, /automatic follow-up to a config change/);
  });

  it("states judgeInstructions is not stamped, so only revealed questions need a reprocess", () => {
    assert.match(
      TRIVIA_MANAGEMENT_INSTRUCTION,
      /`judgeInstructions` is the exception: it is NOT stamped/,
    );
    assert.match(TRIVIA_MANAGEMENT_INSTRUCTION, /Only an ALREADY-REVEALED question needs a/);
  });
});

describe("TRIVIA_MANAGEMENT_INSTRUCTION — judging levers", () => {
  it("names evaluate as the only preset accepting an answer outside the key", () => {
    assert.match(TRIVIA_MANAGEMENT_INSTRUCTION, /Judging levers \(freeform answers\)/);
    assert.match(
      TRIVIA_MANAGEMENT_INSTRUCTION,
      /`"evaluate"` — the ONLY preset that accepts a correct answer OUTSIDE the answer key/,
    );
  });

  it("names judgeInstructions as the only free-text channel reaching the judge", () => {
    assert.match(
      TRIVIA_MANAGEMENT_INSTRUCTION,
      /`judgeInstructions` — the ONLY free-text channel that reaches the freeform judge/,
    );
    assert.match(
      TRIVIA_MANAGEMENT_INSTRUCTION,
      /`additionalInstructions` does NOT reach the judge/,
    );
  });
});
