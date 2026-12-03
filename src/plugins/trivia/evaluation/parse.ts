import { z } from "zod";
import type { DuplicateVerdict, EvaluationRequest } from "./types.js";

const voteSchema = z.object({
  shares: z.array(z.number().min(0)),
  reason: z.string(),
});

const voteOutputSchema = z.object({
  blind: voteSchema,
  audience: voteSchema,
});

const neighbourOutputSchema = z.object({
  duplicates: z.array(
    z.object({
      id: z.string(),
      verdict: z.enum(["duplicate", "same-subject", "unrelated"]),
      reason: z.string(),
    }),
  ),
  subject: z.string().trim().min(1),
  sameSubjectAs: z.array(z.string()),
});

export interface Vote {
  shares: number[];
  reason: string;
}

export interface ParsedVotes {
  blind: Vote;
  audience: Vote;
}

export interface ParsedNeighbours {
  duplicates: Array<{ id: string; verdict: DuplicateVerdict; reason: string }>;
  subject: string;
  sameSubjectAs: string[];
}

function parseStrictJson<T>(text: string, schema: z.ZodType<T>, name: string): T {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) throw new Error(`${name} output is not pure JSON`);
  const result = schema.safeParse(JSON.parse(trimmed));
  if (!result.success) {
    throw new Error(`${name} output has the wrong shape: ${result.error.message}`);
  }
  return result.data;
}

function normalizeVote(vote: Vote, name: string, expectedLength: number): Vote {
  if (vote.shares.length !== expectedLength) {
    throw new Error(`Vote "${name}" has ${vote.shares.length} shares, expected ${expectedLength}`);
  }
  const total = vote.shares.reduce((sum, share) => sum + share, 0);
  if (total <= 0) throw new Error(`Vote "${name}" shares sum to ${total}`);
  return { shares: vote.shares.map((share) => share / total), reason: vote.reason };
}

/** Parse the vote call's reply. Throws on anything the caller should re-ask for. */
export function parseVoteOutput(text: string, request: EvaluationRequest): ParsedVotes {
  const { input } = request;
  if (input.kind === "none") throw new Error("The request has nothing to vote on");
  const output = parseStrictJson(text, voteOutputSchema, "Vote");
  const optionCount = input.kind === "options" ? input.options.length : 2;
  return {
    blind: normalizeVote(output.blind, "blind", optionCount),
    audience: normalizeVote(output.audience, "audience", optionCount),
  };
}

/** Parse the duplicate and subject call's reply. Throws on anything the caller should re-ask for. */
export function parseNeighbourOutput(text: string, request: EvaluationRequest): ParsedNeighbours {
  const output = parseStrictJson(text, neighbourOutputSchema, "Neighbour");

  const candidateIds = new Set(request.candidates.map((c) => c.id));
  const duplicates = output.duplicates.filter((entry) => candidateIds.has(entry.id));
  const judged = new Set(duplicates.map((entry) => entry.id));
  const missing = [...candidateIds].filter((id) => !judged.has(id));
  if (missing.length > 0) {
    throw new Error(`Neighbour output has no verdict for: ${missing.join(", ")}`);
  }

  const recentIds = new Set(request.recentSubjects.map((r) => r.id));
  return {
    duplicates,
    subject: output.subject,
    sameSubjectAs: output.sameSubjectAs.filter((id) => recentIds.has(id)),
  };
}
