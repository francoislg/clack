/**
 * The summary fire: post a morning digest of the window's activity to the reporting channel, then
 * clear the log. Channel'd to `reporting.channel`, so it delivers via the normal submit_response path.
 *
 * Spend is tallied for the `plugin:idler` actor over the activity log's own window: `since` is
 * `read_activity`'s server-stamped `windowStart`, copied verbatim (`since_hours: 24` if never
 * cleared). Worker implement runs count via `addSessionUsage` in executeChange, except runs
 * continuing a session created before the window — an accepted approximation. The same call returns
 * the window's context usage aggregate, rendered as a context line between the ledger-health and
 * spend lines.
 */
export function buildSummaryPrompt(): string {
  return `IDLER SUMMARY FIRE — post the morning digest of what the idler did overnight, then clear the log.

## Steps
1. Call read_activity to get this window's entries and its \`windowStart\`.
2. Tally this window's spend: call find_recent_interactions with \`plugin: "idler"\`, \`trigger_type: "scheduled"\`, \`include: ["usage", "context"]\`, and — when read_activity returned a non-null \`windowStart\` — \`since: <that windowStart, copied verbatim>\`; when \`windowStart\` is null, pass \`since_hours: 24\` instead. Never compute or adjust a timestamp yourself. Read \`totalUsage\` and \`contextUsage\` from the result (both are always present: \`totalUsage\` is zero and \`contextUsage.sessions\` is 0 when the window had no sessions). Asking for only these two sections keeps the result small, so this call will not exceed the tool-result size cap.
3. If there are no activity entries, post a brief "nothing to report" line followed by the ledger-health line. Otherwise compose a concise digest grouped as:
   - PRs opened — the \`change_succeeded\` entries (their detail carries the PR URL) and \`pr_opened\` entries
   - In progress — the \`change_started\` entries whose repo and branch have no later \`change_succeeded\`, \`change_failed\` or \`change_refused\` entry: a change still running in its code channel
   - Comments addressed / threads resolved
   - Reviews & approvals posted
   - Units handed to a human (kind \`parked\`, with who must act and why)
   - **Ready to merge** — PRs a human reviewer approved
   - Awaiting human review — PRs only self-reviewed by the idler
   - Failures (with the error) — \`failure\` entries plus \`change_failed\` and \`change_refused\` entries, each with its reason
   - Expired units (closed automatically) — the entries with kind \`expired\`, each with its reason; when there are more than 10, summarize them by count per reason instead of listing them
   Do not list entries with kind \`closed\` — they are counted in the ledger-health line only.
   Report a change only from its change_* entries — a unit's own notes or a staged proposal are not outcomes; never say a worker launched unless a change_* entry shows it, or pushed unless a change_succeeded entry shows it. A change with both a \`change_started\` and a later outcome entry is listed once, under its outcome. Skip \`change_busy\` entries: a busy code channel turned the change away and it will be staged again.
   Render each item as a Slack hyperlink to its artifact whenever the activity entry's \`detail\` carries a link: \`<url|label>\` (e.g. \`Approved <https://github.com/org/repo/pull/123|PR #123>\`, \`Addressed comments on <permalink|the thread>\`). Use the link from \`detail\` as-is — PR URL, Slack thread permalink, or external surface URL. Items without a link render as plain text.
   When a change_* entry's \`detail\` carries a code channel link (\`<#C…>\`), show that channel link as-is beside the change (beside its PR when it has one).
   Just before the context line, add one ledger-health line built from read_activity's \`ledger\` object, copying its numbers verbatim: \`📒 Ledger: <candidate + idler + human> open (<candidate> to triage · <idler> idler-owned · <human> waiting on a human) · <closed> closed · <expired> expired\`.
   Just before the spend line, add a context line: \`🧱 Context: <contextUsage.summary>\` — copy \`contextUsage.summary\` verbatim; do not compute or reformat any number. Omit this line when \`contextUsage.sessions\` is 0 or the find_recent_interactions call failed.
   End the digest with a spend line: \`🧮 Spend: <totalUsage.summary>\` — copy \`totalUsage.summary\` verbatim (it is already formatted, e.g. \`~$2.93 · 5.53M tokens (5.09M cached)\`); do not add, round, or reformat any number. The total already includes worker implement runs (their usage folds back onto the idler session that staged them). Omit this line ONLY if the find_recent_interactions call failed.
4. Deliver the digest to this channel via submit_response with \`suppress_unfurls: true\` so the linked items do not expand into preview cards.
5. Call clear_activity so the next window starts fresh.

Keep it skimmable — a human reads this with their coffee. Use plain display names, not pinging mentions, for anyone referenced.`;
}
