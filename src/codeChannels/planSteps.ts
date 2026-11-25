import { t } from "../i18n/t.js";
import type { CodeChannelView, PlanCanvasComment } from "./slackApi.js";

/** The most steps the plan-steps view lists (two blocks each stays under Slack's 100-block cap). */
const MAX_STEPS = 20;
/** Slack's limit on a section block's text. */
const MAX_SECTION_CHARS = 3000;

export const STEP_NEXT_ACTION_ID = "code_channel_step_next";
export const STEP_SKIP_ACTION_ID = "code_channel_step_skip";

const STEP_LINE = /^(?:\d+[.)]|[-*])\s+(.+)$/;

/** The plan's steps: lines that start with a number (`1.`, `1)`) or a bullet (`-`, `*`). */
export function parsePlanSteps(markdown: string): string[] {
  const steps: string[] = [];
  for (const line of markdown.split("\n")) {
    const match = STEP_LINE.exec(line.trim());
    const step = match?.[1]?.trim();
    if (!step) continue;
    steps.push(step);
    if (steps.length >= MAX_STEPS) break;
  }
  return steps;
}

/** The section block id holding step `index`'s text in the plan-steps view. */
export function stepBlockId(index: number): string {
  return `plan_step_${index}`;
}

/** The number prefix a step's section text starts with. */
export const STEP_NUMBER_PREFIX = /^\d+\.\s*/;

/** The `block_kit` view listing the plan's steps, each with "Do next" and "Skip" buttons. */
export function planStepsView(channelId: string, steps: string[]): CodeChannelView {
  return {
    type: "block_kit",
    view_key: "plan-steps",
    name: t("codeChannels.plan_steps_view"),
    blocks: steps.slice(0, MAX_STEPS).flatMap((step, i) => {
      const value = JSON.stringify({ c: channelId, i });
      return [
        {
          type: "section" as const,
          block_id: stepBlockId(i),
          text: {
            type: "plain_text" as const,
            text: `${i + 1}. ${step}`.slice(0, MAX_SECTION_CHARS),
          },
        },
        {
          type: "actions" as const,
          block_id: `plan_step_actions_${i}`,
          elements: [
            {
              type: "button" as const,
              action_id: STEP_NEXT_ACTION_ID,
              text: { type: "plain_text" as const, text: t("codeChannels.step_next") },
              value,
            },
            {
              type: "button" as const,
              action_id: STEP_SKIP_ACTION_ID,
              text: { type: "plain_text" as const, text: t("codeChannels.step_skip") },
              value,
            },
          ],
        },
      ];
    }),
  };
}

/** One English line per unresolved comment thread: the quoted text, then the comment and replies. */
export function unresolvedPlanCommentLines(comments: PlanCanvasComment[]): string[] {
  return comments
    .filter((comment) => comment.is_resolved !== true)
    .map((comment) => {
      const texts = [comment.text, ...(comment.replies ?? []).map((reply) => reply.text)].filter(
        (text): text is string => typeof text === "string" && text.length > 0,
      );
      return `"${comment.quoted_text ?? ""}": ${texts.join(" / ")}`;
    });
}
