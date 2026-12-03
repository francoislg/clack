import type { TriviaConfig, TriviaGame } from "../core/configTypes.js";
import { DEFAULT_SUBJECT_SPACING } from "../core/configTypes.js";

/**
 * Pure resolver for the `subjectSpacing` knob's window. Cascade:
 *   `game.subjectSpacing → workspace.subjectSpacing → { window: 30 }`.
 *
 * No season or slot tier. The first tier that supplies a value wins; when no
 * tier supplies one, returns the built-in default window. A window of 0 turns
 * the subject check off.
 */
export function resolveSubjectSpacingWindow(
  game: TriviaGame | null,
  workspace: TriviaConfig | null,
): number {
  if (game?.subjectSpacing !== undefined) return game.subjectSpacing.window;
  if (workspace?.subjectSpacing !== undefined) return workspace.subjectSpacing.window;
  return DEFAULT_SUBJECT_SPACING.window;
}
