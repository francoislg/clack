import { describe, expect, it } from "vitest";
import { buildNeighbourPrompt, buildVotePrompt, type EvaluatorPrompt } from "./prompt.js";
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
    candidates: [],
    acknowledgements: [],
    recentSubjects: [],
    ...overrides,
  };
}

const OPTIONS: EvaluationInput = {
  kind: "options",
  options: ["Andorra", "Monaco", "San Marino", "Malta"],
  correctIndex: 2,
};

function texts(prompt: EvaluatorPrompt): { system: string; user: string } {
  expect(prompt.messages).toHaveLength(1);
  return { system: prompt.system, user: prompt.messages[0].content };
}

describe("buildVotePrompt", () => {
  it("lists the options in order with no hint of the correct one", () => {
    const { system, user } = texts(buildVotePrompt(request(OPTIONS)));
    expect(user).toContain("Category: Geography");
    expect(user).toContain("Question: Which country is fully enclosed by Italy?");
    expect(user).toContain("1. Andorra\n2. Monaco\n3. San Marino\n4. Malta");
    expect(system).toContain("VOTES:");
    expect(system).toContain('{"blind":{"shares"');
    for (const text of [system, user]) {
      expect(text).not.toMatch(/correct(?:Index| answer:| option)/i);
      expect(text).not.toMatch(/\(correct\)|✓|\*\*/);
      expect(text).not.toMatch(/\b(?:index|answer)\s*[:=]?\s*[23]\b/i);
    }
  });

  it("asks about a claim without its truth value", () => {
    const { system, user } = texts(
      buildVotePrompt(request({ kind: "claim", isTrue: true }, { answersFormat: "boolean" })),
    );
    expect(user).toContain("Claim: true or false?");
    expect(user.replace("Claim: true or false?", "")).not.toMatch(/\btrue\b|\bfalse\b/i);
    expect(system).not.toMatch(/isTrue/);
    expect(system).toContain("[P(true), P(false)]");
  });

  it("carries no draft answer, candidate, acknowledgement or recent subject", () => {
    const { system, user } = texts(
      buildVotePrompt(
        request(OPTIONS, {
          answers: ["Serenissima"],
          candidates: [
            { id: "q1", statement: "Which microstate sits inside Italy?", answers: ["Titano"] },
          ],
          acknowledgements: [{ id: "q1", reason: "asks about its mountain" }],
          recentSubjects: [{ id: "q7", subject: "Vatican City" }],
        }),
      ),
    );
    for (const text of [system, user]) {
      expect(text).not.toContain("Serenissima");
      expect(text).not.toContain("Which microstate sits inside Italy?");
      expect(text).not.toContain("Titano");
      expect(text).not.toContain("asks about its mountain");
      expect(text).not.toContain("Vatican City");
      expect(text).not.toContain("Draft answer");
      expect(text).not.toContain("q1");
      expect(text).not.toContain("q7");
    }
  });
});

describe("buildNeighbourPrompt", () => {
  it("states the duplicate and subject rules and their output, without votes", () => {
    const { system } = texts(buildNeighbourPrompt(request(OPTIONS)));
    expect(system).toContain("DUPLICATES:");
    expect(system).toContain("SUBJECT:");
    expect(system).toContain('{"duplicates":[');
    expect(system).not.toContain("VOTES:");
    expect(system).not.toContain('"blind"');
    expect(system).not.toContain('"audience"');
  });

  it("shows the draft's unmarked options and its answer forms", () => {
    const { user } = texts(buildNeighbourPrompt(request(OPTIONS, { answers: ["San Marino"] })));
    expect(user).toContain("1. Andorra\n2. Monaco\n3. San Marino\n4. Malta");
    expect(user).toContain("Draft answer: San Marino");
  });

  it("renders each candidate with its id, statement and answers", () => {
    const { user } = texts(
      buildNeighbourPrompt(
        request(
          { kind: "none" },
          {
            candidates: [
              {
                id: "q1",
                statement: "Which microstate sits inside Italy?",
                answers: ["San Marino", "SM"],
              },
            ],
          },
        ),
      ),
    );
    expect(user).toContain("- id: q1");
    expect(user).toContain("  Question: Which microstate sits inside Italy?");
    expect(user).toContain("  Answers: San Marino | SM");
  });

  it("renders acknowledgements and recent subjects", () => {
    const { user } = texts(
      buildNeighbourPrompt(
        request(
          { kind: "none" },
          {
            acknowledgements: [{ id: "q1", reason: "asks about its capital, not its location" }],
            recentSubjects: [{ id: "q7", subject: "San Marino" }],
          },
        ),
      ),
    );
    expect(user).toContain("- q1: asks about its capital, not its location");
    expect(user).toContain("- q7: San Marino");
  });
});
