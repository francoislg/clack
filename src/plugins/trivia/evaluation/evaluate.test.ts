import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AskClaudeResult, ClackSdk } from "../../../plugins-sdk/sdk.js";
import { EVALUATOR_MAX_ATTEMPTS, EVALUATOR_MODEL, evaluateQuestion } from "./evaluate.js";
import { buildNeighbourPrompt, buildVotePrompt } from "./prompt.js";
import type { EvaluationInput, EvaluationRequest } from "./types.js";

function request(
  input: EvaluationInput,
  overrides: Partial<EvaluationRequest> = {},
): EvaluationRequest {
  return {
    statement: "Which country is fully enclosed by Italy?",
    category: "Geography",
    answersFormat: "choice",
    answers: ["San Marino"],
    input,
    bucket: "Medium",
    candidates: [{ id: "q1", statement: "What is the capital of Malta?", answers: ["Valletta"] }],
    acknowledgements: [],
    recentSubjects: [{ id: "q7", subject: "Italy" }],
    ...overrides,
  };
}

const OPTIONS: EvaluationInput = {
  kind: "options",
  options: ["Andorra", "Monaco", "San Marino", "Malta"],
  correctIndex: 2,
};

interface NeighbourReply {
  verdict?: "duplicate" | "same-subject" | "unrelated";
  sameSubjectAs?: string[];
}

function neighbourReply({
  verdict = "unrelated",
  sameSubjectAs = [],
}: NeighbourReply = {}): string {
  return JSON.stringify({
    duplicates: [{ id: "q1", verdict, reason: "Compared the facts." }],
    subject: "San Marino",
    sameSubjectAs,
  });
}

function voteReply(blind: number[], audience: number[]): string {
  return JSON.stringify({
    blind: { shares: blind, reason: "Blind reason." },
    audience: { shares: audience, reason: "Audience reason." },
  });
}

function result(text: string, stopReason = "end_turn"): AskClaudeResult {
  return { text, stopReason, usage: { inputTokens: 0, outputTokens: 0 } };
}

type Answer = AskClaudeResult | Error;

/**
 * Program `askClaude` per call: the vote prompt's calls consume `vote` in order, the
 * neighbour prompt's calls consume `neighbour`. An Error entry makes that call reject.
 */
function programAskClaude(
  askClaude: ReturnType<typeof vi.fn<ClackSdk["askClaude"]>>,
  req: EvaluationRequest,
  neighbour: Answer[],
  vote: Answer[] = [],
): void {
  const voteSystem = buildVotePrompt(req).system;
  const queues = { neighbour: [...neighbour], vote: [...vote] };
  askClaude.mockImplementation(async (opts) => {
    const answer = (opts.system === voteSystem ? queues.vote : queues.neighbour).shift();
    if (!answer) throw new Error("no programmed answer left");
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

describe("evaluateQuestion", () => {
  let logger: { warn: ReturnType<typeof vi.fn<ClackSdk["logger"]["warn"]>> };

  beforeEach(() => {
    logger = { warn: vi.fn<ClackSdk["logger"]["warn"]>() };
  });

  it("makes one neighbour call and one vote call for options, each with its own prompt", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request(OPTIONS);
    programAskClaude(
      askClaude,
      req,
      [result(neighbourReply())],
      [result(voteReply([0.25, 0.25, 0.3, 0.2], [0.1, 0.2, 0.5, 0.2]))],
    );

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(askClaude).toHaveBeenCalledTimes(2);
    expect(askClaude).toHaveBeenCalledWith({
      model: EVALUATOR_MODEL,
      ...buildNeighbourPrompt(req),
    });
    expect(askClaude).toHaveBeenCalledWith({ model: EVALUATOR_MODEL, ...buildVotePrompt(req) });
    expect(outcome).toEqual({
      status: "evaluated",
      subject: "San Marino",
      failures: [],
      evaluation: {
        status: "evaluated",
        model: EVALUATOR_MODEL,
        duplicates: [{ id: "q1", verdict: "unrelated", reason: "Compared the facts." }],
        sameSubjectAs: [],
        tell: { share: expect.closeTo(0.3), limit: expect.closeTo(0.45), reason: "Blind reason." },
        doubt: {
          share: expect.closeTo(0.5),
          ceiling: expect.closeTo(0.7),
          bucket: "Medium",
          reason: "Audience reason.",
        },
      },
    });
  });

  it("makes only the neighbour call and stores no tell or doubt when there is nothing to vote on", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request({ kind: "none" }, { answersFormat: "freeform" });
    programAskClaude(askClaude, req, [result(neighbourReply())]);

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(askClaude).toHaveBeenCalledTimes(1);
    expect(askClaude).toHaveBeenCalledWith({
      model: EVALUATOR_MODEL,
      ...buildNeighbourPrompt(req),
    });
    expect(outcome).toEqual({
      status: "evaluated",
      subject: "San Marino",
      failures: [],
      evaluation: {
        status: "evaluated",
        model: EVALUATOR_MODEL,
        duplicates: [{ id: "q1", verdict: "unrelated", reason: "Compared the facts." }],
        sameSubjectAs: [],
      },
    });
  });

  it("fails the tell check when a blind player would pick the correct option", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request(OPTIONS);
    programAskClaude(
      askClaude,
      req,
      [result(neighbourReply())],
      [result(voteReply([0.05, 0.05, 0.85, 0.05], [0.2, 0.2, 0.4, 0.2]))],
    );

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(outcome.status === "evaluated" && outcome.failures).toEqual([
      {
        check: "tell",
        share: expect.closeTo(0.85),
        limit: expect.closeTo(0.45),
        reason: "Blind reason.",
      },
    ]);
  });

  it("fails the doubt check when too much of the audience knows a Hard claim", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request(
      { kind: "claim", isTrue: false },
      { answersFormat: "boolean", answers: [], bucket: "Hard" },
    );
    programAskClaude(
      askClaude,
      req,
      [result(neighbourReply())],
      [result(voteReply([0.5, 0.5], [0.2, 0.8]))],
    );

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(outcome.status === "evaluated" && outcome.failures).toEqual([
      {
        check: "doubt",
        share: expect.closeTo(0.8),
        ceiling: expect.closeTo(0.65),
        bucket: "Hard",
        reason: "Audience reason.",
      },
    ]);
  });

  it("reports a duplicate failure for each duplicate verdict", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request({ kind: "none" });
    programAskClaude(askClaude, req, [result(neighbourReply({ verdict: "duplicate" }))]);

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(outcome.status === "evaluated" && outcome.failures).toEqual([
      { check: "duplicate", id: "q1", reason: "Compared the facts." },
    ]);
  });

  it("reports a subject failure when the subject repeats a recent one", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request({ kind: "none" });
    programAskClaude(askClaude, req, [result(neighbourReply({ sameSubjectAs: ["q7"] }))]);

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(outcome.status === "evaluated" && outcome.failures).toEqual([
      { check: "subject", subject: "San Marino", ids: ["q7"] },
    ]);
  });

  it("re-asks each call after an unusable reply", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request(OPTIONS);
    programAskClaude(
      askClaude,
      req,
      [result("not json"), result(neighbourReply())],
      [result("{ broken"), result(voteReply([1, 1, 1, 1], [1, 1, 1, 1]))],
    );

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(askClaude).toHaveBeenCalledTimes(4);
    expect(outcome.status).toBe("evaluated");
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/evaluator vote call attempt 1/),
    );
  });

  it("is unavailable when the neighbour call fails every attempt", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request({ kind: "none" });
    programAskClaude(askClaude, req, [
      new Error("network"),
      result(neighbourReply(), "error_max_turns"),
      result("{ broken"),
    ]);

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(askClaude).toHaveBeenCalledTimes(EVALUATOR_MAX_ATTEMPTS);
    expect(outcome).toEqual({ status: "unavailable" });
  });

  it("is unavailable when the vote call fails every attempt while the neighbour call succeeds", async () => {
    const askClaude = vi.fn<ClackSdk["askClaude"]>();
    const req = request(OPTIONS);
    programAskClaude(
      askClaude,
      req,
      [result(neighbourReply())],
      [
        new Error("network"),
        result(voteReply([1, 1, 1, 1], [1, 1, 1, 1]), "error_max_turns"),
        result("not json"),
      ],
    );

    const outcome = await evaluateQuestion(askClaude, req, logger);

    expect(askClaude).toHaveBeenCalledTimes(1 + EVALUATOR_MAX_ATTEMPTS);
    expect(outcome).toEqual({ status: "unavailable" });
  });
});
