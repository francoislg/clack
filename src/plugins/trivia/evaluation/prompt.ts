import type { EvaluationRequest } from "./types.js";

export interface EvaluatorPrompt {
  system: string;
  messages: Array<{ role: "user"; content: string }>;
}

const VOTE_INTRO =
  "You estimate how players would vote on a draft trivia question. You are not told the answer and must not state which answer is correct.";

const NEIGHBOUR_INTRO =
  "You compare a draft trivia question with earlier questions of the same game and name its main subject.";

const DUPLICATES_SECTION = `DUPLICATES:
- For each candidate (by id), give a verdict:
  - "duplicate": it asks the same question or tests the same fact, in any wording or polarity. A reworded riddle with the same answer is a duplicate.
  - "same-subject": same main subject, different fact.
  - "unrelated": anything else.
- A shared answer alone does not make a duplicate.
- The acknowledgements listed in the user message are Claude's notDuplicateOf arguments: claims to weigh, not rulings. The verdict is yours.
- Every candidate id MUST appear exactly once in "duplicates".`;

const SUBJECT_SECTION = `SUBJECT:
- Name the question's main subject (a person, organization, work, place or concept) as a short normalized name.
- If the subject matches one of the recent subjects (the same entity, or a work and its creator, such as a game and the studio that made it), reuse that recent subject's exact name and list those recent question ids in "sameSubjectAs".
- Otherwise "sameSubjectAs" is [].`;

const VOTES_SECTION = `VOTES:
- "blind": how a player who knows NOTHING about the topic would vote, deciding only from the wording, the options and how they compare: annotations or parentheticals that encode the tested property, one option standing out in pattern, length or specificity, headline phrasing such as "recently announced" that reads as true.
- "audience": how the game's players (a general workplace audience with ordinary knowledge) would actually vote.
- Each is {"shares": [...], "reason": "<one sentence>"}. Shares are one probability per option in the given order (for options) or [P(true), P(false)] (for a claim).
- Do not state which answer is correct.`;

const STRICT_JSON = "Strict JSON only: no prose, no markdown fences. EXACTLY this shape:";

const VOTE_OUTPUT = `OUTPUT:
${STRICT_JSON}
{"blind":{"shares":[…],"reason":"<one sentence>"},"audience":{"shares":[…],"reason":"<one sentence>"}}`;

const NEIGHBOUR_OUTPUT = `OUTPUT:
${STRICT_JSON}
{"duplicates":[{"id":"…","verdict":"…","reason":"<one sentence>"}],"subject":"…","sameSubjectAs":[]}`;

const CLOSING = "Return ONLY the JSON object described in the system prompt.";

function formatAnswers(answers: string[]): string {
  return answers.length > 0 ? answers.join(" | ") : "(none)";
}

/** Category, statement, and the unmarked options or claim prompt. */
function questionLines(request: EvaluationRequest): string[] {
  const lines = [`Category: ${request.category}`, `Question: ${request.statement}`];
  if (request.input.kind === "options") {
    lines.push("Options:");
    request.input.options.forEach((option, i) => lines.push(`${i + 1}. ${option}`));
  } else if (request.input.kind === "claim") {
    lines.push("Claim: true or false?");
  }
  return lines;
}

function prompt(system: string[], user: string[]): EvaluatorPrompt {
  return {
    system: system.join("\n"),
    messages: [{ role: "user", content: [...user, "", CLOSING].join("\n") }],
  };
}

/**
 * The vote call: only the question as players see it. No answer forms, candidates or
 * subjects, so nothing in it reveals the answer.
 */
export function buildVotePrompt(request: EvaluationRequest): EvaluatorPrompt {
  return prompt([VOTE_INTRO, "", VOTES_SECTION, "", VOTE_OUTPUT], questionLines(request));
}

/** The duplicate and subject call: the draft with its answers, beside its neighbours. */
export function buildNeighbourPrompt(request: EvaluationRequest): EvaluatorPrompt {
  const lines = questionLines(request);
  lines.push(`Draft answer: ${formatAnswers(request.answers)}`);

  lines.push("", "Candidates:");
  if (request.candidates.length === 0) lines.push("(none)");
  for (const candidate of request.candidates) {
    lines.push(
      `- id: ${candidate.id}`,
      `  Question: ${candidate.statement}`,
      `  Answers: ${formatAnswers(candidate.answers)}`,
    );
  }

  lines.push("", "Acknowledgements (notDuplicateOf):");
  if (request.acknowledgements.length === 0) lines.push("(none)");
  for (const ack of request.acknowledgements) lines.push(`- ${ack.id}: ${ack.reason}`);

  lines.push("", "Recent subjects:");
  if (request.recentSubjects.length === 0) lines.push("(none)");
  for (const recent of request.recentSubjects) lines.push(`- ${recent.id}: ${recent.subject}`);

  return prompt(
    [NEIGHBOUR_INTRO, "", DUPLICATES_SECTION, "", SUBJECT_SECTION, "", NEIGHBOUR_OUTPUT],
    lines,
  );
}
