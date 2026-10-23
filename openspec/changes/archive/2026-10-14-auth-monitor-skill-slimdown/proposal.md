> **Status: pre-written draft.** Numbers marked _(to confirm)_ are re-measured once `preattach-topic-mcp-servers` is live and the monitor has run on the current build; the scope of the code part is decided after that.

## Why

The auth login monitor (job `3acadccf-f88`, every 15 min) loads the `deeper-login-investigation` user skill in 39% of its runs, and those runs are 64% of its spend: $1.35 and 19.7 turns per run against $0.49 and ~7.5 turns without the skill (337 runs, 2026-09-15 → 2026-09-18, $278 total). The skill's `SKILL.md` is 72.9k characters ≈ 27.2k tokens — above the 25k-token tool-result cap — so `load_skill`'s output spills to a file and Claude reassembles the procedure from `Read`/`Grep` fragments. Three of its 154 lines exceed 2,000 characters (max 4,345), which `Read` truncates: ~9k characters of the procedure are never seen. About half the file (37k characters) sits in lines carrying dated history notes ("as of the 2026-09-09 deploy…") rather than current rules.

Nothing in Clack tells a skill author that a skill has outgrown what `load_skill` can deliver in one piece; the failure is silent and only shows up as cost.

## What Changes

**Content (VM-side, no deploy)**

- Rewrite `deeper-login-investigation` as current-state only: drop dated narration, keep rules, thresholds, allow-lists, and SQL. Target ≤ 40k characters (~15k tokens) and no line over 1,500 characters.
- Move the thread-reply procedure into its own skill, so a scheduled fire loads only the investigation path.
- Apply the same current-state trim to the job prompt (21k characters, ~6k tokens written on every fire).
- Delivered as a paste file for Clack (the skill's author and only reader of its content), following the `auth-monitor-*-paste.md` precedent; verified by a day of side-by-side posts.

**Code (scope to confirm after measurement)**

- `load_skill` / the user-skill save path reports when a skill exceeds the deliverable size: a warning in the save result naming the token estimate and the cap, and a `load_skill` result that says the skill is over the cap instead of silently spilling.
- Long-line guard: flag lines over the `Read` truncation limit at save time.

**Follow-up, not in this change**

- Tightening the monitor's cheap candidate gate: 39 of 120 skill runs ended in a skip (~$11/day). Needs per-rule data on which candidates reach the skill and then skip _(to collect after the slimdown)_.

## Capabilities

### New Capabilities

_None._

### Modified Capabilities

- `user-created-skills`: skill save and `load_skill` surface an over-size condition (token estimate vs the tool-result cap, over-long lines) instead of degrading silently. _(Requirement wording to be written once the code scope is confirmed; if the content rewrite alone closes the gap and no guard is wanted, this change carries no spec delta and becomes operational-only.)_

## Impact

- VM-side content: `data/user-skills/deeper-login-investigation/SKILL.md`, a new thread-reply skill, and job `3acadccf-f88`'s prompt — all edited by Clack through its own tools; `data/state/**` is never pushed from local.
- Code (if confirmed): the user-skill save tool and `load_skill` in `src/tools/`, plus tests.
- Expected effect _(to confirm)_: skill runs from $1.35 / 19.7 turns to ≈$0.80 / ~8 turns, ≈$20–25/day; correctness gain from the three lines that are currently truncated.
- Risk: a detection rule is lost or altered in the rewrite → Clack produces a rule-by-rule before/after checklist in the paste reply, and the first day of posts is compared against the previous day's volume and rule mix.
- Depends on `preattach-topic-mcp-servers` only for clean measurement (so the two effects are not confounded); the content work itself can start independently.
