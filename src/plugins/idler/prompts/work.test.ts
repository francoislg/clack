import { describe, it, expect } from "vitest";
import { buildWorkPrompt } from "./work.js";
import { DEFAULT_CONFIG } from "../config.js";

describe("buildWorkPrompt", () => {
  it("points PR references at the PR-handling contract when re-reading references", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("Re-read its references (their howToRead) before committing");
    expect(prompt).toContain(
      "PR references follow the PR-handling contract (canonical review check)",
    );
  });

  it("does the cheap-first freshness check and empty-outcome skip before attaching integrations", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("CHEAP-FIRST FRESHNESS CHECK");
    expect(prompt).toContain("before any attach_integration");
    expect(prompt).toContain('record_fire_outcome({ outcome: "empty" })');
    expect(prompt).toContain("skip_response: true");
    expect(prompt).toContain("Attach integrations LAZILY");
    expect(prompt).toContain("do NOT fall through to another unit with a second deep read");
  });

  it("wires the night circuit breaker: tripped early-exit and async-triggered recording", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("nightBreaker.tripped: true");
    expect(prompt).toContain('record_fire_outcome({ outcome: "async-triggered"');
  });

  it("selects from list_top_ideas' workable units and grooms a unit that cannot advance", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("IF list_top_ideas RETURNED NO UNIT");
    expect(prompt).toContain("select the FIRST unit list_top_ideas returned");
    expect(prompt).toContain('record_fire_outcome({ outcome: "groomed" })');
    expect(prompt).toContain("groomed");
    expect(prompt).not.toContain("Decide from the ledger ALONE");
  });

  it("logs a groomed unit as parked and keeps a failed unit open for retry", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain('call record_activity with kind "parked"');
    expect(prompt).toContain("leave the unit open for retry");
    expect(prompt).not.toContain("let priority sink");
  });

  it("stages a change via submit_response actions, never skip_response, and leaves its outcome to core", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("submit_response WITHOUT skip_response");
    expect(prompt).toContain('actions [{ type: "change", ref, auto: true }]');
    expect(prompt).toContain("skip_response discards actions");
    expect(prompt).toContain("The change executes after this fire ends");
    expect(prompt).toContain("Never record the change as launched, pushed or done yourself");
    expect(prompt).toContain("once a change_succeeded entry shows its PR URL");
  });

  it("checks recentChangeOutcomes before re-staging a unit's change", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("check list_top_ideas' recentChangeOutcomes for this unit's branch");
    expect(prompt).toContain("change_refused or change_failed entry exists for it this window");
    expect(prompt).toContain("it may still be running — do not re-stage; end the fire");
  });

  it("quotes a refused or failed change's outcome verbatim when parking the unit", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("whereWeAre quotes the outcome's kind and detail verbatim");
    expect(prompt).toContain('"change_refused: <detail>"');
  });

  it("notes code normally skips the fire when the breaker is tripped", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("Code normally skips the fire before you run");
  });

  it("keeps a blocks message when submitting actions while per-tick reporting is off", () => {
    const prompt = buildWorkPrompt(
      { ...DEFAULT_CONFIG, reporting: { ...DEFAULT_CONFIG.reporting, tickUpdates: "none" } },
      "fetch",
    );
    expect(prompt).toContain("any blocks message you submit is suppressed");
    expect(prompt).toContain("Still include a one-line blocks message when submitting actions");
  });

  it("keeps the fix-or-ignore call with the idler instead of handing it to a human", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("never the fix-or-ignore call, which is yours");
    expect(prompt).toContain("worth a reviewer's time");
    expect(prompt).toContain("when unsure it is noise");
    expect(prompt).toContain("noise (not worth a change: upsert_idea open=false");
    expect(prompt).not.toContain("a quiet triage with no new source activity");
  });
  it("re-stages a change whose code channel worker was busy instead of grooming it", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain(
      "A change_busy entry (in recentChangeOutcomes or the activity) means the branch's code channel worker was busy",
    );
    expect(prompt).toContain("do NOT groom the unit and do NOT treat it as refused");
    expect(prompt).toContain("stage it again on a later fire");
  });

  it("stages on a code channel's branch only when Night Shift follows the channel", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain("list_followed_code_channels");
    expect(prompt).toContain("Night Shift is off for this code channel");
    expect(prompt).toContain(
      "A followed channel's PR is worked like your own PR, through its channel's worker",
    );
  });

  it("asks a code-channel unit's worker for one rebase or review step", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain(
      '"Rebase this branch on the latest default branch, resolve conflicts, and push."',
    );
    expect(prompt).toContain(
      '"Read the new review comments on this PR, address them, push, and resolve the threads you addressed."',
    );
    expect(prompt).toContain("Unknown freshness never causes a rebase");
    expect(prompt).toContain("Never stage a merge or a close");
  });

  it("posts a short mention-free line in the unit's code channel when it acts without staging a change", () => {
    const prompt = buildWorkPrompt(DEFAULT_CONFIG, "fetch");
    expect(prompt).toContain(
      "WITHOUT staging a change, call find_code_channel for the unit's repo and branch",
    );
    expect(prompt).toContain("include that channel in deliver_to with one short line");
    expect(prompt).toContain("That line contains no @mention and no <@…>");
    expect(prompt).toContain("Post nothing extra when the fire stages a change");
  });
});
