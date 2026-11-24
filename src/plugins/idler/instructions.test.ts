import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { BEHAVIOR_INSTRUCTION } from "./instructions.js";

describe("BEHAVIOR_INSTRUCTION", () => {
  it("drops the anti-idle framing that incentivized busywork", () => {
    assert.ok(!/better than idling/i.test(BEHAVIOR_INSTRUCTION));
  });

  it("frames doing nothing as the correct default", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /DEFAULT and correct outcome/);
    assert.match(BEHAVIOR_INSTRUCTION, /never manufacture|never do them|do NOT manufacture/i);
  });

  it("gates review on new commits since the last-reviewed cursor", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /Review requires fresh commits/);
    assert.match(BEHAVIOR_INSTRUCTION, /new commits since the unit's last-reviewed cursor/);
    assert.match(BEHAVIOR_INSTRUCTION, /blocked: true/);
  });

  it("guards the @claude review re-trigger against unchanged PRs", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /new commits since the last trigger/);
  });

  it("mandates the canonical PR review check with gated attach and full content read", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /Handling PR references/);
    assert.match(BEHAVIOR_INSTRUCTION, /attach_integration\("github"\)/);
    assert.match(BEHAVIOR_INSTRUCTION, /only when PR references are in play/);
    assert.match(BEHAVIOR_INSTRUCTION, /get_reviews/);
    assert.match(BEHAVIOR_INSTRUCTION, /get_comments/);
    assert.match(BEHAVIOR_INSTRUCTION, /get_review_comments/);
    assert.match(BEHAVIOR_INSTRUCTION, /freshInput: true/);
  });

  it("overrides howToRead recipe text for PR references", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /regardless of what the unit's howToRead says/);
    assert.match(BEHAVIOR_INSTRUCTION, /non-PR surfaces/);
  });

  it("mandates the cheap-first ledger check and empty-outcome recording", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /Cheap-first/);
    assert.match(BEHAVIOR_INSTRUCTION, /record_fire_outcome\(\{ outcome: "empty" \}\)/);
    assert.match(BEHAVIOR_INSTRUCTION, /lazy attach/);
  });

  it("limits each fire to one deep reference re-read (groom-and-end)", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /groom-and-end/);
    assert.match(BEHAVIOR_INSTRUCTION, /groom it/i);
    assert.match(BEHAVIOR_INSTRUCTION, /outcome: "groomed"/);
    assert.match(BEHAVIOR_INSTRUCTION, /at most one deep reference re-read/);
    assert.ok(!BEHAVIOR_INSTRUCTION.includes("park-and-end"));
  });

  it("describes unit stages and their TTL expiry", () => {
    assert.ok(BEHAVIOR_INSTRUCTION.includes("## Unit stages and expiry"));
    assert.match(BEHAVIOR_INSTRUCTION, /\*\*candidate\*\*/);
    assert.match(BEHAVIOR_INSTRUCTION, /\*\*idler\*\*/);
    assert.match(BEHAVIOR_INSTRUCTION, /\*\*human\*\*/);
    assert.match(BEHAVIOR_INSTRUCTION, /never close a unit just because it is old/);
  });

  it("marks needs-info units blocked instead of letting them sink", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /mark it blocked: true so it waits on a human/);
    assert.ok(!BEHAVIOR_INSTRUCTION.includes("let the unit sink"));
  });

  it("wires the night circuit breaker early-exit and async-pending rule", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /Night circuit breaker/);
    assert.match(BEHAVIOR_INSTRUCTION, /nightBreaker\.tripped: true/);
    assert.match(BEHAVIOR_INSTRUCTION, /outcome: "async-triggered"/);
  });

  it("stages changes through submit_response actions and leaves their outcomes to core", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /## Staged changes/);
    assert.match(BEHAVIOR_INSTRUCTION, /submit_response WITHOUT skip_response/);
    assert.match(BEHAVIOR_INSTRUCTION, /\{ type: "change", ref, auto: true \}/);
    assert.match(BEHAVIOR_INSTRUCTION, /recentChangeOutcomes/);
    assert.match(
      BEHAVIOR_INSTRUCTION,
      /Never record a staged change as launched, pushed or done yourself/,
    );
    assert.ok(!BEHAVIOR_INSTRUCTION.includes("(PR opened, comments addressed"));
    assert.match(BEHAVIOR_INSTRUCTION, /quoting the outcome's kind and detail verbatim/);
  });

  it("notes code skips the work fire when the breaker is tripped", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /Code normally skips the work fire before you run/);
  });

  it("makes the idler own the fix-or-ignore triage verdict", () => {
    assert.match(BEHAVIOR_INSTRUCTION, /whether to fix or ignore an issue is your call/);
    assert.match(BEHAVIOR_INSTRUCTION, /\*\*Noise\*\* — not worth a change/);
    assert.match(BEHAVIOR_INSTRUCTION, /Never open a PR for speculative hardening/);
    assert.match(
      BEHAVIOR_INSTRUCTION,
      /When unsure whether a PR is worth a reviewer's time, it is not/,
    );
    assert.match(BEHAVIOR_INSTRUCTION, /never the fix-or-ignore call, which is yours/);
  });
});
