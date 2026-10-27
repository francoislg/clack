import type { QuestionLayout, TriviaConfig } from "../core/configTypes.js";
import { DEFAULT_QUESTION_LAYOUT } from "../core/configTypes.js";

/** Resolves the workspace-only `questionLayout` setting (no game tier). */
export function resolveQuestionLayout(workspace: TriviaConfig | null): QuestionLayout {
  return workspace?.questionLayout ?? DEFAULT_QUESTION_LAYOUT;
}
