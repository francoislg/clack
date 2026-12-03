import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { parseNeighbourOutput, parseVoteOutput, type ParsedVotes } from "./parse.js";
import { buildNeighbourPrompt, buildVotePrompt, type EvaluatorPrompt } from "./prompt.js";
import { doubtCeiling, tellLimit } from "./thresholds.js";
import type {
  EvaluationFailure,
  EvaluationInput,
  EvaluationOutcome,
  EvaluationRequest,
  QuestionEvaluation,
} from "./types.js";

export const EVALUATOR_MODEL = "sonnet";

export const EVALUATOR_MAX_ATTEMPTS = 3;

type VoteInput = Exclude<EvaluationInput, { kind: "none" }>;

function optionCountFor(input: VoteInput): number {
  return input.kind === "options" ? input.options.length : 2;
}

function correctShare(input: VoteInput, shares: number[]): number {
  if (input.kind === "options") return shares[input.correctIndex];
  return input.isTrue ? shares[0] : shares[1];
}

type EvaluatorLogger = Pick<ClackSdk["logger"], "warn">;

/** One model call with its own retry loop; `null` once every attempt failed. */
async function askWithRetries<T>(
  askClaude: ClackSdk["askClaude"],
  call: "vote" | "neighbour",
  { system, messages }: EvaluatorPrompt,
  parse: (text: string) => T,
  logger: EvaluatorLogger,
): Promise<T | null> {
  for (let attempt = 1; attempt <= EVALUATOR_MAX_ATTEMPTS; attempt++) {
    try {
      const response = await askClaude({ model: EVALUATOR_MODEL, system, messages });
      if (response.stopReason !== "end_turn") {
        logger.warn(
          `evaluator ${call} call attempt ${attempt}/${EVALUATOR_MAX_ATTEMPTS} stopped with "${response.stopReason}"`,
        );
        continue;
      }
      return parse(response.text);
    } catch (err) {
      // A failed call or an unusable reply costs one attempt.
      logger.warn(
        `evaluator ${call} call attempt ${attempt}/${EVALUATOR_MAX_ATTEMPTS} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return null;
}

async function askVotes(
  askClaude: ClackSdk["askClaude"],
  request: EvaluationRequest,
  logger: EvaluatorLogger,
): Promise<ParsedVotes | null> {
  return askWithRetries(
    askClaude,
    "vote",
    buildVotePrompt(request),
    (text) => parseVoteOutput(text, request),
    logger,
  );
}

/**
 * Run the evaluator on a draft question and turn its verdicts into check failures. The
 * neighbour call (duplicates, subject) and the vote call (vote inputs only) are separate,
 * so the vote call never sees the answer.
 */
export async function evaluateQuestion(
  askClaude: ClackSdk["askClaude"],
  request: EvaluationRequest,
  logger: EvaluatorLogger,
): Promise<EvaluationOutcome> {
  const { input } = request;
  const [neighbours, votes] = await Promise.all([
    askWithRetries(
      askClaude,
      "neighbour",
      buildNeighbourPrompt(request),
      (text) => parseNeighbourOutput(text, request),
      logger,
    ),
    input.kind === "none" ? Promise.resolve(undefined) : askVotes(askClaude, request, logger),
  ]);
  if (!neighbours || votes === null) return { status: "unavailable" };

  const failures: EvaluationFailure[] = [];
  const evaluation: Extract<QuestionEvaluation, { status: "evaluated" }> = {
    status: "evaluated",
    model: EVALUATOR_MODEL,
    duplicates: neighbours.duplicates,
    sameSubjectAs: neighbours.sameSubjectAs,
  };

  if (input.kind !== "none" && votes) {
    const optionCount = optionCountFor(input);
    const tell = {
      share: correctShare(input, votes.blind.shares),
      limit: tellLimit(optionCount),
      reason: votes.blind.reason,
    };
    const doubt = {
      share: correctShare(input, votes.audience.shares),
      ceiling: doubtCeiling(optionCount, request.bucket),
      bucket: request.bucket ?? "Medium",
      reason: votes.audience.reason,
    };
    evaluation.tell = tell;
    evaluation.doubt = doubt;
    if (tell.share > tell.limit) failures.push({ check: "tell", ...tell });
    if (doubt.share > doubt.ceiling) failures.push({ check: "doubt", ...doubt });
  }

  for (const entry of neighbours.duplicates) {
    if (entry.verdict === "duplicate") {
      failures.push({ check: "duplicate", id: entry.id, reason: entry.reason });
    }
  }

  if (neighbours.sameSubjectAs.length > 0) {
    failures.push({ check: "subject", subject: neighbours.subject, ids: neighbours.sameSubjectAs });
  }

  return { status: "evaluated", evaluation, subject: neighbours.subject, failures };
}
