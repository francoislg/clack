import { getAnswerTypeHandler } from "../../answerTypes/registry.js";
import type { TriviaDataLayer, TriviaQuestion } from "../../core/types.js";
import {
  findSimilarQuestions,
  type SimilarityDraft,
  type SimilarityScore,
  type SimilarMatch,
} from "../../domain/questionSimilarity.js";

/** How many similar or listed earlier questions the evaluator judges, strongest first. */
export const MAX_EVALUATOR_CANDIDATES = 20;

/** An earlier question in the similarity pool, with the game it came from. */
export interface SimilarityCandidate {
  question: TriviaQuestion;
  game: string;
}

/**
 * False for an image question whose format writes a templated prompt; such prompts match
 * each other, so they are left to `find_previous_subjects`.
 */
export function isSimilaritySubject(
  question: Pick<TriviaQuestion, "promptMedium" | "answersFormat">,
): boolean {
  return !(
    question.promptMedium === "image" &&
    getAnswerTypeHandler(question.answersFormat).templatedImagePrompt
  );
}

/** The statement and handler-supplied answer forms the similarity score reads. */
export function toSimilarityDraft(question: TriviaQuestion): SimilarityDraft {
  return {
    statement: question.statement,
    answers: getAnswerTypeHandler(question.answersFormat).similarityAnswer(question),
  };
}

/** Every similarity-subject question in the named games, each tagged with its game. */
export async function loadSimilarityCandidates(
  data: TriviaDataLayer,
  gameNames: readonly string[],
): Promise<SimilarityCandidate[]> {
  const perGame = await Promise.all(gameNames.map((name) => data.forGame(name).loadQuestions()));
  const candidates: SimilarityCandidate[] = [];
  for (const [index, rows] of perGame.entries()) {
    const game = gameNames[index];
    for (const row of rows) {
      if (isSimilaritySubject(row)) candidates.push({ question: row, game });
    }
  }
  return candidates;
}

/**
 * Splits the draft's matches into a near-identical refusal and the similar or listed
 * questions the evaluator judges.
 */
export function gatherDuplicateCandidates(
  draft: TriviaQuestion,
  candidates: readonly SimilarityCandidate[],
): {
  nearIdentical: SimilarMatch<SimilarityCandidate> | undefined;
  judged: SimilarMatch<SimilarityCandidate>[];
} {
  const matches = findSimilarQuestions(
    toSimilarityDraft(draft),
    candidates,
    (c) => toSimilarityDraft(c.question),
    "listed",
  );
  return {
    nearIdentical: matches.find((m) => m.class === "nearIdentical"),
    judged: matches
      .filter((m) => m.class === "similar" || m.class === "listed")
      .slice(0, MAX_EVALUATOR_CANDIDATES),
  };
}

/** The score fields a tool result shows for one similar question. */
export function toSimilaritySummary(score: SimilarityScore): {
  score: number;
  sharedTerms: string[];
  sameAnswer: boolean;
} {
  return { score: score.score, sharedTerms: score.sharedTerms, sameAnswer: score.sameAnswer };
}
