import type { NotDuplicateOfEntry, TriviaAnswersFormat } from "../core/types.js";

/** Difficulty bucket a question was generated for; the doubt check's ceiling depends on it. */
export type DifficultyBucket = "Easy" | "Medium" | "Hard";

/**
 * What an answer handler gives the evaluator for the vote checks: the options and the
 * correct one (choice), the claim's truth value (boolean), or nothing when the question
 * has no answer key to vote on (freeform, an unsettled prediction).
 */
export type EvaluationInput =
  | { kind: "options"; options: string[]; correctIndex: number }
  | { kind: "claim"; isTrue: boolean }
  | { kind: "none" };

/** How the evaluator judged one earlier question against the draft. */
export type DuplicateVerdict = "duplicate" | "same-subject" | "unrelated";

/** An earlier question the evaluator judges against the draft. */
export interface EvaluatorCandidate {
  id: string;
  statement: string;
  /** The earlier question's answer forms (empty for boolean and unsettled predictions). */
  answers: string[];
}

/** One of the game's recent questions and the subject it was stored with. */
export interface RecentSubject {
  id: string;
  subject: string;
}

/** Everything one evaluator call needs about the draft and its neighbours. */
export interface EvaluationRequest {
  statement: string;
  category: string;
  answersFormat: TriviaAnswersFormat;
  /** The draft's own answer forms, for the duplicate judgment only. */
  answers: string[];
  input: EvaluationInput;
  bucket: DifficultyBucket | undefined;
  candidates: EvaluatorCandidate[];
  acknowledgements: NotDuplicateOfEntry[];
  /** The game's recent subjects; empty turns the subject check off. */
  recentSubjects: RecentSubject[];
}

/** The evaluation stored on a saved question, for data analysis and threshold tuning. */
export type QuestionEvaluation =
  | { status: "unavailable" }
  | {
      status: "evaluated";
      model: string;
      duplicates: Array<{ id: string; verdict: DuplicateVerdict; reason: string }>;
      tell?: { share: number; limit: number; reason: string };
      doubt?: { share: number; ceiling: number; bucket: DifficultyBucket; reason: string };
      sameSubjectAs: string[];
    };

/** One failed check, as save_question reports it. */
export type EvaluationFailure =
  | { check: "duplicate"; id: string; reason: string }
  | { check: "tell"; share: number; limit: number; reason: string }
  | { check: "doubt"; share: number; ceiling: number; bucket: DifficultyBucket; reason: string }
  | { check: "subject"; subject: string; ids: string[] };

/** The result of one evaluation: unavailable after every attempt failed, or verdicts plus failures. */
export type EvaluationOutcome =
  | { status: "unavailable" }
  | {
      status: "evaluated";
      evaluation: Extract<QuestionEvaluation, { status: "evaluated" }>;
      subject: string;
      failures: EvaluationFailure[];
    };
