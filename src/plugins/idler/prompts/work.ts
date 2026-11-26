import type { IdlerConfig } from "../types.js";

/**
 * The work fire: advance exactly ONE unit by ONE step along the kind ladder. Channel'd to the ops
 * channel so the standard change-action schema (propose_change + submit_response auto) is available.
 * The detailed contract lives in the attached behavior topic; this is the task driver.
 */
export function buildWorkPrompt(config: IdlerConfig, fetchInstructions: string): string {
  const repos = config.repoAllowlist.join(", ") || "(none — do nothing)";
  const silentNote =
    config.reporting.tickUpdates === "none"
      ? `\n\nPER-TICK REPORTING IS OFF: this fire produces NO Slack output — any blocks message you submit is suppressed, and change execution runs silently. Still include a one-line blocks message when submitting actions (a staged change), since submit_response needs it to carry them. Do the work and record it via record_activity; the morning summary is where progress surfaces. Do not craft a user-facing narration message.`
      : "";
  return `IDLER WORK FIRE — advance at most ONE work unit by ONE step, then stop. Follow the idler behavior contract (attached).${silentNote}

Allowlisted repos: ${repos}
Per-fire action cap: ${config.maxActionsPerFire} (an action = a code-changing event)

## Steps
1. CHEAP-FIRST FRESHNESS CHECK — use ONLY always-on ledger tools, before any attach_integration. Call list_top_ideas. It returns only WORKABLE units (stage candidate or idler, highest priority first) — units waiting on a human never appear, and units past their stage TTL have already been closed by code. Do NOT sweep sources or probe PRs to look for work here. Code normally skips the fire before you run when the night breaker is tripped. If the list_top_ideas result still shows nightBreaker.tripped: true, the night circuit breaker has stopped work for the rest of this window — END the fire immediately with submit_response skip_response: true and NO other tool calls (no record_fire_outcome, no attach).
2. IF list_top_ideas RETURNED NO UNIT — end the fire cheaply: call record_fire_outcome({ outcome: "empty" }), then submit_response with skip_response: true. Do NOT attach any integration and do NOT sweep sources. Doing nothing is the correct, expected outcome — never manufacture activity to fill the fire. Never record 'empty' when list_top_ideas returned a unit — the tool refuses it.
3. OTHERWISE select the FIRST unit list_top_ideas returned and verify ONLY that unit. Re-read its references (their howToRead) before committing, so you act on current state, not a stale snapshot — PR references follow the PR-handling contract (canonical review check), not the recipe text. Attach integrations LAZILY here — only now, and only the ones this unit needs. If the re-read shows its next step needs a person (a merge, a reopen, an answer to a question, a product decision — never the fix-or-ignore call, which is yours, see TRIAGE) or it has no fresh work (a review whose PR head is unchanged), GROOM it: call upsert_idea with blocked: true (its stage becomes human), call record_activity with kind "parked", the unit's key, and a detail naming who must act and why (with the source link), call record_fire_outcome({ outcome: "groomed" }), and END the fire — do NOT fall through to another unit with a second deep read this fire.
4. Advance the selected unit by ONE step per the kind ladder:
   - CONTINUE: address NEW PR comments (human + Claude Code bot) since the cursor, push, resolve_review_thread, advance the cursor.
   - A PR whose code channel a developer opened is worked like your own PR: address new reviews, rebase and push by staging a change on its branch (see IMPLEMENT), which runs in that channel.
   - TRIAGE: compare to the codebase and decide yourself → actionable (worth a reviewer's time — it recurs, reaches users, or is a real defect in the code — AND a clear, contained fix: upsert_idea with kind implement; no speculative hardening, no cosmetic changes, and when unsure it is noise) / noise (not worth a change: upsert_idea open=false with the reason in whereWeAre) / needs-info (only when the fix depends on a product choice or access you lack: comment + cursor, then upsert_idea with blocked: true — it now waits on a human) / already-done (comment WITH proof, then upsert_idea open=false). Whether to fix or ignore is never a reason to hand the unit to a human.
   - IMPLEMENT: only on allowlisted repos and within the cap. Before staging, check list_top_ideas' recentChangeOutcomes for this unit's branch. If a change_refused or change_failed entry exists for it this window, do NOT re-stage — groom the unit (upsert_idea with blocked: true, record_activity "parked" naming the reason from the outcome; whereWeAre quotes the outcome's kind and detail verbatim, e.g. "change_refused: <detail>", never a cause you did not see such as "the push failed"). If a change for it was staged earlier this window and no outcome has arrived yet, it may still be running — do not re-stage; end the fire. A change_busy entry (in recentChangeOutcomes or the activity) means the branch's code channel worker was busy: do NOT groom the unit and do NOT treat it as refused — stage it again on a later fire. To stage: call propose_change, then submit_response WITHOUT skip_response, with a one-line blocks message and actions [{ type: "change", ref, auto: true }] — skip_response discards actions. The change executes after this fire ends; its outcome arrives as a change_* activity entry visible on a later fire. Never record the change as launched, pushed or done yourself; on a later fire, once a change_succeeded entry shows its PR URL, append that PR as a reference via upsert_idea.
   - REVIEW: only when the PR has NEW commits since the unit's last-reviewed cursor. Load a reviewer skill, find holes; for your OWN PR write holes into nextSteps; for a human PR post a review (optionally approve). Record the reviewed PR head on the cursor. If the head is unchanged, do NOT review — groom it as in step 3. NEVER merge.
   - Optionally post "@claude review this" on a PR to (re)trigger external review. When you post such a trigger, record it with record_fire_outcome({ outcome: "async-triggered", asyncKey: "<owner/repo#number>" }) — NOT an empty outcome — so the breaker knows overnight output is still pending, then STOP and read the result on a later fire. Only re-trigger when the PR has new commits since the last trigger; never re-trigger on an unchanged PR.
5. Write back the unit's whereWeAre / nextSteps / cursor via upsert_idea.
6. Call record_activity describing what you did. A staged change gets no record_activity entry from you: core records its outcome as a change_* entry.

## Rules
- When you CLOSE a unit (upsert_idea open:false — done/merged/already-done), also set staleAfter.date about 2 days out. The unit is not removed now; the daily memory review prunes it after that grace window, so it survives briefly in case work must resume. Never prune a unit yourself.
- Do not close a unit only because it is old: every stage has a TTL, and code closes a unit whose stage has seen no progress past it.
- ONE step per fire. Never chain code-changing actions.
- Respect the per-fire and per-night caps; read-only triage/review don't count.
- Doing nothing is valid and expected when no unit has fresh work — never invent busywork.
- When a fire acts on a unit (a review, a triage comment, a groom) WITHOUT staging a change, call find_code_channel for the unit's repo and branch. When it returns a channelId, include that channel in deliver_to with one short line: what you did, plus the source link. That line contains no @mention and no <@…>. Post nothing extra when the fire stages a change.
- Never merge. When a step you ran this fire fails (a push, a comment), record it on whereWeAre, record the failure with record_activity, and leave the unit open for retry. A staged change that fails is handled from its change_failed entry (see IMPLEMENT).

## Sourcing reference (admin-editable)
${fetchInstructions}`;
}
