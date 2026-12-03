import { describe, expect, it } from "vitest";
import { parseNeighbourOutput, parseVoteOutput } from "./parse.js";
import type { EvaluationInput, EvaluationRequest } from "./types.js";

function request(
  input: EvaluationInput,
  overrides: Partial<EvaluationRequest> = {},
): EvaluationRequest {
  return {
    statement: "Which country is fully enclosed by Italy?",
    category: "Geography",
    answersFormat: "choice",
    answers: [],
    input,
    bucket: "Medium",
    candidates: [
      { id: "q1", statement: "Which microstate sits inside Italy?", answers: ["San Marino"] },
    ],
    acknowledgements: [],
    recentSubjects: [{ id: "q7", subject: "San Marino" }],
    ...overrides,
  };
}

/** A model reply before validation: fields may hold values the schema rejects. */
interface RawVote {
  shares: number[];
  reason: string;
}
interface RawVoteOutput {
  blind?: RawVote;
  audience?: RawVote;
}
interface RawNeighbourOutput {
  duplicates?: Array<{ id: string; verdict: string; reason: string }>;
  subject?: string;
  sameSubjectAs?: string[];
}

const OPTIONS: EvaluationInput = {
  kind: "options",
  options: ["Andorra", "Monaco", "San Marino", "Malta"],
  correctIndex: 2,
};

const DUPLICATE_Q1 = { id: "q1", verdict: "duplicate", reason: "Same fact." };
const EVEN = { shares: [1, 1, 1, 1], reason: "Even." };

function neighbourReply(extra: RawNeighbourOutput = {}): string {
  return JSON.stringify({
    duplicates: [DUPLICATE_Q1],
    subject: "San Marino",
    sameSubjectAs: [],
    ...extra,
  });
}

function voteReply(output: RawVoteOutput): string {
  return JSON.stringify(output);
}

describe("parseNeighbourOutput", () => {
  it("parses a complete reply", () => {
    expect(parseNeighbourOutput(neighbourReply(), request(OPTIONS))).toEqual({
      duplicates: [DUPLICATE_Q1],
      subject: "San Marino",
      sameSubjectAs: [],
    });
  });

  it("rejects text that is not pure JSON", () => {
    expect(() =>
      parseNeighbourOutput(`Here you go: ${neighbourReply()}`, request(OPTIONS)),
    ).toThrow(/not pure JSON/);
    expect(() =>
      parseNeighbourOutput("```json\n" + neighbourReply() + "\n```", request(OPTIONS)),
    ).toThrow(/not pure JSON/);
  });

  it("rejects a reply that has the wrong shape", () => {
    expect(() =>
      parseNeighbourOutput(
        neighbourReply({ duplicates: [{ id: "q1", verdict: "maybe", reason: "" }] }),
        request(OPTIONS),
      ),
    ).toThrow(/wrong shape/);
    expect(() => parseNeighbourOutput(neighbourReply({ subject: " " }), request(OPTIONS))).toThrow(
      /wrong shape/,
    );
  });

  it("rejects a reply that leaves a candidate unjudged", () => {
    expect(() =>
      parseNeighbourOutput(neighbourReply({ duplicates: [] }), request(OPTIONS)),
    ).toThrow(/no verdict for: q1/);
  });

  it("drops verdicts for unknown ids and sameSubjectAs ids that are not recent subjects", () => {
    const parsed = parseNeighbourOutput(
      neighbourReply({
        duplicates: [DUPLICATE_Q1, { id: "q99", verdict: "duplicate", reason: "Invented." }],
        sameSubjectAs: ["q7", "q42"],
      }),
      request(OPTIONS),
    );
    expect(parsed.duplicates).toEqual([DUPLICATE_Q1]);
    expect(parsed.sameSubjectAs).toEqual(["q7"]);
  });
});

describe("parseVoteOutput", () => {
  it("rejects text that is not pure JSON", () => {
    expect(() =>
      parseVoteOutput(`Votes: ${voteReply({ blind: EVEN, audience: EVEN })}`, request(OPTIONS)),
    ).toThrow(/not pure JSON/);
  });

  it("rejects a reply missing blind or audience", () => {
    expect(() => parseVoteOutput(voteReply({ audience: EVEN }), request(OPTIONS))).toThrow(
      /wrong shape/,
    );
    expect(() => parseVoteOutput(voteReply({ blind: EVEN }), request(OPTIONS))).toThrow(
      /wrong shape/,
    );
  });

  it("rejects shares whose length is not the option count", () => {
    const vote = { shares: [0.5, 0.5], reason: "Two." };
    expect(() =>
      parseVoteOutput(voteReply({ blind: vote, audience: vote }), request(OPTIONS)),
    ).toThrow(/2 shares, expected 4/);
  });

  it("expects two shares for a claim", () => {
    const vote = { shares: [0.2, 0.3, 0.5], reason: "Three." };
    expect(() =>
      parseVoteOutput(
        voteReply({ blind: vote, audience: vote }),
        request({ kind: "claim", isTrue: true }),
      ),
    ).toThrow(/3 shares, expected 2/);
  });

  it("rejects shares that sum to zero", () => {
    const zero = { shares: [0, 0, 0, 0], reason: "None." };
    expect(() =>
      parseVoteOutput(voteReply({ blind: zero, audience: EVEN }), request(OPTIONS)),
    ).toThrow(/sum to 0/);
  });

  it("rejects negative shares", () => {
    const negative = { shares: [-1, 1, 1, 1], reason: "Odd." };
    expect(() =>
      parseVoteOutput(voteReply({ blind: negative, audience: negative }), request(OPTIONS)),
    ).toThrow(/wrong shape/);
  });

  it("rejects a request with nothing to vote on", () => {
    expect(() =>
      parseVoteOutput(voteReply({ blind: EVEN, audience: EVEN }), request({ kind: "none" })),
    ).toThrow(/nothing to vote on/);
  });

  it("normalizes option shares to sum to one", () => {
    const parsed = parseVoteOutput(
      voteReply({
        blind: { shares: [1, 1, 6, 2], reason: "Stands out." },
        audience: { shares: [0, 0, 2, 2], reason: "Split." },
      }),
      request(OPTIONS),
    );
    expect(parsed).toEqual({
      blind: { shares: [0.1, 0.1, 0.6, 0.2], reason: "Stands out." },
      audience: { shares: [0, 0, 0.5, 0.5], reason: "Split." },
    });
  });

  it("normalizes claim shares to sum to one", () => {
    const parsed = parseVoteOutput(
      voteReply({
        blind: { shares: [3, 1], reason: "Reads as true." },
        audience: { shares: [2, 2], reason: "Split." },
      }),
      request({ kind: "claim", isTrue: false }),
    );
    expect(parsed.blind.shares).toEqual([0.75, 0.25]);
    expect(parsed.audience.shares).toEqual([0.5, 0.5]);
  });
});
