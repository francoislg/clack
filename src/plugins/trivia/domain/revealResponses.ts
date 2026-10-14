import type { RevealResponsesMode } from "../core/configTypes.js";

/** A question's stamped reveal mode; an unstamped question reveals everything (`"yes"`). */
export function resolveRevealResponses(question: {
  revealResponses?: RevealResponsesMode;
}): RevealResponsesMode {
  return question.revealResponses ?? "yes";
}
