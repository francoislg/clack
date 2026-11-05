/**
 * Static reveal-time edit of a question's original Slack message. Sibling of
 * `freeform/roster.ts:editRosterIntoCard`, but run ONCE at reveal instead of on
 * every click. Like the roster editor it always rebuilds from the stored
 * `postedBlocks` (never from the message's current Slack state) so repeated
 * edits can't accumulate stale blocks. A row with no card to edit is logged and
 * returns "skipped"; a `chat.update` rejection is rethrown with Slack's error detail,
 * for the caller to log and report.
 *
 * The rebuild:
 *   1. drops the answer-actions block (vote / freeform-answer buttons, plus any
 *      hint button sharing that block) by its `block_id` prefix,
 *   2. appends the static results footer (who got it right, per mode), and
 *   3. appends the post-game buttons (`renderPostGameButtons`) — every enabled
 *      registry entry as an element of one shared actions block (single row).
 *
 * The repaint goes through `renderQuestionMessage`, so a container-stamped question keeps
 * its statement in the container and the results, narrative and buttons below it.
 */

import type { KnownBlock } from "@slack/types";
import { z } from "zod";
import { triviaLogger as logger } from "../core/pluginLogger.js";
import { getAnswerTypeHandler } from "../answerTypes/registry.js";
import { t } from "../i18n/t.js";
import type { TriviaConfig, TriviaGame } from "../core/configTypes.js";
import type { TriviaQuestion } from "../core/types.js";
import type { ProcessRevealEntry } from "../tools/reveal/types.js";
import { parseChannelFromPermalink, parseTsFromPermalink } from "../tools/reveal/slack.js";
import { buildRevealFooterBlocks } from "./footer.js";
import { renderPostGameButtons } from "./postGameButtons.js";
import { POST_GAME_BUTTONS } from "./postGameRegistry.js";
import { stripAnswerButtons } from "./answerActions.js";
import { renderQuestionMessage } from "../tools/questions/questionLayout.js";

/**
 * Resolve the `chat.update` target for a card repaint: the channel + ts from the
 * stored `messageLink`, and the body blocks (the stored `postedBlocks` minus the
 * answer-affordance block). Returns null (after logging) for a legacy row without
 * `postedBlocks`/`messageLink` or an unparseable link. Shared by the reveal-results
 * and invalidated repaints.
 */
function resolveCardTarget(
  question: TriviaQuestion,
): { channel: string; ts: string; bodyBlocks: KnownBlock[] } | null {
  if (question.postedBlocks === undefined) {
    logger.warn(
      `[trivia:reveal-card] edit skipped — question ${question.id} has no postedBlocks (legacy row)`,
    );
    return null;
  }
  if (!question.messageLink) {
    logger.warn(`[trivia:reveal-card] edit skipped — question ${question.id} has no messageLink`);
    return null;
  }
  const ts = parseTsFromPermalink(question.messageLink);
  const channel = parseChannelFromPermalink(question.messageLink);
  if (ts === null || channel === null) {
    logger.warn(
      `[trivia:reveal-card] edit skipped — could not parse ts/channel for question ${question.id}: ${question.messageLink}`,
    );
    return null;
  }
  const bodyBlocks = stripAnswerButtons(question.postedBlocks);
  return { channel, ts, bodyBlocks };
}

/** Slack Web API error payload (`err.data`), modelled permissively. */
const slackErrorDataSchema = z
  .object({
    error: z.string().optional(),
    response_metadata: z
      .object({ messages: z.array(z.string()).optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();

/**
 * Build the failure message for a rejected `chat.update`: the error's message plus,
 * when Slack sent them, its `response_metadata.messages` (e.g. which block was invalid).
 */
export function describeUpdateFailure(prefix: string, questionId: string, err: unknown): string {
  const base = `${prefix} failed for question ${questionId}: ${err instanceof Error ? err.message : String(err)}`;
  const parsed =
    typeof err === "object" && err !== null && "data" in err
      ? slackErrorDataSchema.safeParse(err.data)
      : null;
  const messages = parsed?.success ? (parsed.data.response_metadata?.messages ?? []) : [];
  return messages.length > 0 ? `${base} — ${messages.join("; ")}` : base;
}

export interface EditRevealParams {
  /**
   * Message-update seam (mirrors the reveal tool's `RevealSlackDeps`). A rejection
   * is rethrown with Slack's error detail.
   */
  updateMessage: (channel: string, ts: string, blocks: KnownBlock[]) => Promise<void>;
  question: TriviaQuestion;
  entry: ProcessRevealEntry;
  /** Plugin SDK action-id namespacer, e.g. `(key) => \`plugin:trivia:\${key}\``. */
  actionId: (key: string) => string;
  /** Owning game + workspace config, used to resolve per-button enablement (e.g. `tellMeMore`). */
  game: TriviaGame | null;
  config: TriviaConfig | null;
}

/**
 * Repaint a revealed question's card into its final, static state. Returns "skipped"
 * (with a warning) when the question lacks `postedBlocks` (legacy row) or a parseable
 * `messageLink`, "edited" once `chat.update` resolves; a `chat.update` failure is
 * rethrown.
 */
export async function editRevealIntoCard(params: EditRevealParams): Promise<"edited" | "skipped"> {
  const { updateMessage, question, entry, actionId, game, config } = params;

  const target = resolveCardTarget(question);
  if (target === null) return "skipped";
  const { channel, ts, bodyBlocks } = target;

  const handler = getAnswerTypeHandler(question.answersFormat);
  const answerLine = handler.formatCorrectAnswer(question);
  const footer = buildRevealFooterBlocks(
    entry.voters,
    answerLine,
    question.id,
    question.tagPlayers ?? true,
    entry.teamVoters,
  );

  // When `includeRevealInQuestions: "yes"`, `set_reveal_narrative` has stored authored
  // narrative on the record; append it BELOW the deterministic facts footer (and
  // above the post-game buttons). Absent → facts-only, today's behavior.
  const narrativeBlocks = question.revealBlocks ?? [];

  const postGameButtons = renderPostGameButtons(
    POST_GAME_BUTTONS,
    { question, game, config },
    actionId,
  );

  const updatedBlocks: KnownBlock[] = renderQuestionMessage(question, bodyBlocks, {
    below: [...footer, ...narrativeBlocks, ...postGameButtons],
  });

  try {
    await updateMessage(channel, ts, updatedBlocks);
  } catch (err) {
    throw new Error(describeUpdateFailure("chat.update", question.id, err), { cause: err });
  }
  return "edited";
}

/**
 * Repaint an INVALIDATED question's card: drop the answer buttons and append a single
 * "invalidated" context line (with the reason). No results footer, no post-game buttons —
 * the question scored 0 and has no result. Used by `refresh_question_cards` for any question
 * carrying `invalidated: true`, whether invalidated before or after its reveal.
 */
export async function editInvalidatedIntoCard(params: {
  updateMessage: (channel: string, ts: string, blocks: KnownBlock[]) => Promise<void>;
  question: TriviaQuestion;
}): Promise<"edited" | "skipped"> {
  const { updateMessage, question } = params;
  const target = resolveCardTarget(question);
  if (target === null) return "skipped";

  const reason = question.invalidatedReason ?? "";
  const footer: KnownBlock[] = [
    { type: "context", elements: [{ type: "mrkdwn", text: t("reveal.invalidated", { reason }) }] },
  ];
  try {
    await updateMessage(
      target.channel,
      target.ts,
      renderQuestionMessage(question, target.bodyBlocks, { below: footer }),
    );
  } catch (err) {
    throw new Error(describeUpdateFailure("invalidated chat.update", question.id, err), {
      cause: err,
    });
  }
  return "edited";
}
