import type { TriviaQuestion } from "../core/types.js";
import type { RecentSubject } from "../evaluation/types.js";

/**
 * The subjects of the game's last `window` questions, newest first. Questions without a
 * subject still take a place in the window; invalidated questions count, since players
 * saw their subject.
 */
export function recentSubjects(
  questions: readonly TriviaQuestion[],
  window: number,
): RecentSubject[] {
  if (window <= 0) return [];
  return [...questions]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, window)
    .flatMap((q) => (q.subject !== undefined ? [{ id: q.id, subject: q.subject }] : []));
}

/** The distinct subject names, in first-seen (newest-first) order. */
export function distinctSubjectNames(subjects: readonly RecentSubject[]): string[] {
  return [...new Set(subjects.map((s) => s.subject))];
}
