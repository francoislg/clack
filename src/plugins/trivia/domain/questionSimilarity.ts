/** A question reduced to the parts similarity scoring reads. */
export interface SimilarityDraft {
  statement: string;
  answers: readonly string[];
}

/** How close two questions are, strongest first. */
export type SimilarityClass = "nearIdentical" | "similar" | "listed" | "none";

/** Term-overlap measurements between a draft and one candidate. */
export interface SimilarityScore {
  /** `overlap` rounded to 2 decimals. */
  score: number;
  /** `|shared| / min(|A|, |B|)` over the distinctive terms, 0 when either side has none. */
  overlap: number;
  /** `|shared| / |A ∪ B|` over the distinctive terms, 0 when the union is empty. */
  jaccard: number;
  /** `|shared| / |A ∪ B|` over the full terms, ignored terms included. */
  textJaccard: number;
  /** Shared distinctive terms, in the draft's term order. */
  sharedTerms: string[];
  /** Whether both sides share a non-numeric answer. */
  sameAnswer: boolean;
  /** Full term count of the draft statement. */
  draftTermCount: number;
  /** Full term count of the candidate statement. */
  candidateTermCount: number;
}

/** A candidate whose similarity reached the requested class. */
export interface SimilarMatch<T> {
  candidate: T;
  score: SimilarityScore;
  class: Exclude<SimilarityClass, "none">;
}

export const NEAR_IDENTICAL_MIN_JACCARD = 0.9;
/** Minimum term count on each side for a `nearIdentical` verdict. */
export const NEAR_IDENTICAL_MIN_TERMS = 4;
export const SIMILAR_MIN_OVERLAP = 0.65;
export const SIMILAR_MIN_SHARED_TERMS = 3;
export const SAME_ANSWER_MIN_SHARED_TERMS = 2;
export const LISTED_MIN_OVERLAP = 0.3;
/** Minimum number of questions a term must appear in to count as common. */
export const COMMON_TERM_MIN_QUESTIONS = 10;
/** Minimum share of the pool a term must appear in to count as common. */
export const COMMON_TERM_MIN_SHARE = 0.015;

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "nor",
  "but",
  "of",
  "to",
  "in",
  "on",
  "at",
  "for",
  "from",
  "by",
  "with",
  "about",
  "as",
  "into",
  "onto",
  "than",
  "then",
  "that",
  "this",
  "these",
  "those",
  "there",
  "here",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "am",
  "has",
  "have",
  "had",
  "do",
  "does",
  "did",
  "doing",
  "can",
  "could",
  "will",
  "would",
  "shall",
  "should",
  "may",
  "might",
  "must",
  "i",
  "me",
  "my",
  "mine",
  "you",
  "your",
  "yours",
  "he",
  "him",
  "his",
  "she",
  "her",
  "hers",
  "it",
  "its",
  "we",
  "us",
  "our",
  "they",
  "them",
  "their",
  "what",
  "which",
  "who",
  "whom",
  "whose",
  "when",
  "where",
  "why",
  "how",
  "many",
  "much",
  "all",
  "any",
  "each",
  "every",
  "some",
  "no",
  "not",
  "only",
  "also",
  "yet",
  "so",
  "if",
  "up",
  "out",
  "over",
  "after",
  "before",
  "under",
  "again",
  "just",
  "very",
  "own",
  "same",
  "other",
  "such",
  "too",
  "off",
  "down",
  "s",
  "t",
  "m",
  "d",
  "ll",
  "re",
  "ve",
]);

const NUMBER_WORDS = new Set([
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  "thousand",
  "million",
  "billion",
  "and",
]);

const NUMERIC_PATTERN = /^[-+]?\d+(?:[.,]\d+)?(?:st|nd|rd|th)?$/;

const CLASS_RANK: Record<SimilarityClass, number> = {
  nearIdentical: 3,
  similar: 2,
  listed: 1,
  none: 0,
};

/**
 * Splits text into comparable terms: accents stripped, lowercased, stop words
 * and single letters dropped, a trailing plural "s" removed, then each emoji
 * appended as its own term, deduped in first-occurrence order.
 */
export function similarityTerms(text: string): string[] {
  const tokens = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u);
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (term: string): void => {
    if (seen.has(term)) return;
    seen.add(term);
    terms.push(term);
  };
  for (const token of tokens) {
    if (token === "" || STOP_WORDS.has(token)) continue;
    if (token.length === 1 && !/\p{N}/u.test(token)) continue;
    add(
      token.length > 3 && token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token,
    );
  }
  for (const emoji of text.match(/\p{Extended_Pictographic}/gu) ?? []) add(emoji);
  return terms;
}

/**
 * Statement terms appearing in enough of the drafts to carry no signal.
 * Framing phrases repeated across many questions ("Pop quiz, class!") would
 * otherwise make unrelated questions look similar.
 */
export function commonTerms(drafts: readonly SimilarityDraft[]): Set<string> {
  const threshold = Math.max(
    COMMON_TERM_MIN_QUESTIONS,
    Math.ceil(COMMON_TERM_MIN_SHARE * drafts.length),
  );
  const counts = new Map<string, number>();
  for (const draft of drafts) {
    for (const term of similarityTerms(draft.statement)) {
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }
  const common = new Set<string>();
  for (const [term, count] of counts) {
    if (count >= threshold) common.add(term);
  }
  return common;
}

function jaccardOf(a: readonly string[], b: readonly string[]): number {
  const bSet = new Set(b);
  const shared = a.filter((term) => bSet.has(term)).length;
  const unionSize = new Set([...a, ...b]).size;
  return unionSize === 0 ? 0 : shared / unionSize;
}

/** True when the answer is a number, in digits or in English number words. */
export function isNumericAnswer(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  if (normalized === "") return false;
  if (NUMERIC_PATTERN.test(normalized)) return true;
  const tokens = normalized.split(/[\s-]+/).filter((token) => token !== "");
  if (tokens.length === 0) return false;
  return (
    tokens.every((token) => NUMBER_WORDS.has(token)) && tokens.some((token) => token !== "and")
  );
}

function answerForms(answers: readonly string[]): string[] {
  return answers
    .filter((answer) => !isNumericAnswer(answer))
    .map((answer) => similarityTerms(answer).join(" "))
    .filter((form) => form !== "");
}

/** One side of a comparison with its terms and answer forms computed once. */
interface PreparedDraft {
  full: string[];
  distinctive: string[];
  forms: Set<string>;
}

function prepare(draft: SimilarityDraft, ignored: ReadonlySet<string>): PreparedDraft {
  const full = similarityTerms(draft.statement);
  return {
    full,
    distinctive: full.filter((term) => !ignored.has(term)),
    forms: new Set(answerForms(draft.answers)),
  };
}

function scorePrepared(draft: PreparedDraft, candidate: PreparedDraft): SimilarityScore {
  const candidateSet = new Set(candidate.distinctive);
  const sharedTerms = draft.distinctive.filter((term) => candidateSet.has(term));
  const minCount = Math.min(draft.distinctive.length, candidate.distinctive.length);
  const overlap = minCount === 0 ? 0 : sharedTerms.length / minCount;
  const sameAnswer = [...draft.forms].some((form) => candidate.forms.has(form));
  return {
    score: Math.round(overlap * 100) / 100,
    overlap,
    jaccard: jaccardOf(draft.distinctive, candidate.distinctive),
    textJaccard: jaccardOf(draft.full, candidate.full),
    sharedTerms,
    sameAnswer,
    draftTermCount: draft.full.length,
    candidateTermCount: candidate.full.length,
  };
}

/**
 * Measures the statement-term overlap and answer match between two questions.
 * Overlap and jaccard skip `ignoredTerms`; `textJaccard` keeps them.
 */
export function scoreSimilarity(
  draft: SimilarityDraft,
  candidate: SimilarityDraft,
  ignoredTerms: ReadonlySet<string> = new Set(),
): SimilarityScore {
  return scorePrepared(prepare(draft, ignoredTerms), prepare(candidate, ignoredTerms));
}

/** Maps a score to its similarity class using the exported thresholds. */
export function classifySimilarity(score: SimilarityScore): SimilarityClass {
  const shared = score.sharedTerms.length;
  if (
    score.textJaccard >= NEAR_IDENTICAL_MIN_JACCARD &&
    score.draftTermCount >= NEAR_IDENTICAL_MIN_TERMS &&
    score.candidateTermCount >= NEAR_IDENTICAL_MIN_TERMS
  ) {
    return "nearIdentical";
  }
  if (
    (score.overlap >= SIMILAR_MIN_OVERLAP && shared >= SIMILAR_MIN_SHARED_TERMS) ||
    (score.sameAnswer && shared >= SAME_ANSWER_MIN_SHARED_TERMS)
  ) {
    return "similar";
  }
  if (score.overlap >= LISTED_MIN_OVERLAP || score.sameAnswer) return "listed";
  return "none";
}

/**
 * Scores every candidate against the draft and returns those at or above
 * `minClass`, strongest class first, then by score and jaccard.
 */
export function findSimilarQuestions<T>(
  draft: SimilarityDraft,
  candidates: readonly T[],
  toDraft: (candidate: T) => SimilarityDraft,
  minClass: "similar" | "listed",
): SimilarMatch<T>[] {
  const minRank = CLASS_RANK[minClass];
  const candidateDrafts = candidates.map(toDraft);
  const ignored = commonTerms([draft, ...candidateDrafts]);
  const preparedDraft = prepare(draft, ignored);
  const matches: SimilarMatch<T>[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const score = scorePrepared(preparedDraft, prepare(candidateDrafts[index], ignored));
    const cls = classifySimilarity(score);
    if (cls === "none" || CLASS_RANK[cls] < minRank) continue;
    matches.push({ candidate, score, class: cls });
  }
  return matches.sort(
    (a, b) =>
      CLASS_RANK[b.class] - CLASS_RANK[a.class] ||
      b.score.score - a.score.score ||
      b.score.jaccard - a.score.jaccard,
  );
}
