import { describe, it, expect } from "vitest";
import { buildSummaryPrompt } from "./summary.js";

describe("buildSummaryPrompt", () => {
  const prompt = buildSummaryPrompt();

  it("scopes the usage query by plugin actor, not channel", () => {
    expect(prompt).toContain('plugin: "idler"');
    expect(prompt).not.toContain("channel:");
  });

  it("scopes spend to the activity log's windowStart, falling back to 24h, and forbids date math", () => {
    expect(prompt).toContain("windowStart");
    expect(prompt).toContain("since: <that windowStart, copied verbatim>");
    expect(prompt).toContain("pass `since_hours: 24` instead");
    expect(prompt).toContain("Never compute or adjust a timestamp yourself");
  });

  it("instructs a scoped usage + context query via find_recent_interactions", () => {
    expect(prompt).toContain("find_recent_interactions");
    expect(prompt).toContain('include: ["usage", "context"]');
    expect(prompt).toContain("Read `totalUsage` and `contextUsage` from the result");
    expect(prompt).toContain('trigger_type: "scheduled"');
    // Explains WHY usage-only is safe (bounded result) so the instruction isn't lost on reword.
    expect(prompt).toContain("keeps the result small");
  });

  it("instructs reporting a spend line and omitting it only on failure", () => {
    expect(prompt).toContain("🧮 Spend:");
    expect(prompt.toLowerCase()).toContain("omit this line only if");
  });

  it("copies the preformatted totalUsage.summary instead of doing arithmetic", () => {
    expect(prompt).toContain("totalUsage.summary");
    expect(prompt).not.toContain("inputTokens + outputTokens");
  });

  it("still drives the read_activity + clear_activity cycle", () => {
    expect(prompt).toContain("read_activity");
    expect(prompt).toContain("clear_activity");
  });

  it("shows a change's code channel link beside the change", () => {
    expect(prompt).toContain(
      "When a change_* entry's `detail` carries a code channel link (`<#C…>`), show that channel link as-is beside the change (beside its PR when it has one).",
    );
  });

  it("lists started changes with no outcome yet as in progress, once", () => {
    expect(prompt).toContain(
      "In progress — the `change_started` entries whose repo and branch have no later `change_succeeded`, `change_failed` or `change_refused` entry",
    );
    expect(prompt).toContain(
      "A change with both a `change_started` and a later outcome entry is listed once, under its outcome.",
    );
  });

  it("leaves busy outcomes out of the digest", () => {
    expect(prompt).toContain("Skip `change_busy` entries");
  });

  it("instructs rendering digest items as Slack hyperlinks", () => {
    expect(prompt).toContain("<url|label>");
  });

  it("adds a ledger-health line just before the spend line", () => {
    expect(prompt).toContain("📒 Ledger:");
    expect(prompt.indexOf("📒 Ledger:")).toBeLessThan(prompt.indexOf("🧮 Spend:"));
    expect(prompt).toContain("read_activity's `ledger` object");
  });

  it("adds a verbatim context line, omitted when there is no context data or the call failed", () => {
    expect(prompt).toContain("🧱 Context: <contextUsage.summary>");
    expect(prompt).toContain("copy `contextUsage.summary` verbatim");
    expect(prompt).toContain(
      "Omit this line when `contextUsage.sessions` is 0 or the find_recent_interactions call failed.",
    );
  });

  it("orders the closing lines ledger → context → spend", () => {
    const ledger = prompt.indexOf("📒 Ledger:");
    const context = prompt.indexOf("🧱 Context:");
    const spend = prompt.indexOf("🧮 Spend:");
    expect(ledger).toBeGreaterThan(-1);
    expect(ledger).toBeLessThan(context);
    expect(context).toBeLessThan(spend);
  });

  it("lists expired units, collapsing them by reason past 10, and never lists closed ones", () => {
    expect(prompt).toContain("Expired units (closed automatically)");
    expect(prompt).toContain("more than 10");
    expect(prompt).toContain("Do not list entries with kind `closed`");
  });

  it("instructs suppressing unfurls on delivery", () => {
    expect(prompt).toContain("suppress_unfurls: true");
  });

  it("reports changes only from their change_* entries", () => {
    expect(prompt).toContain("`change_succeeded` entries");
    expect(prompt).toContain("`change_failed` and `change_refused` entries, each with its reason");
    expect(prompt).toContain(
      "Report a change only from its change_* entries — a unit's own notes or a staged proposal are not outcomes; never say a worker launched unless a change_* entry shows it, or pushed unless a change_succeeded entry shows it.",
    );
  });

  it("separates human-approved PRs from self-reviewed ones", () => {
    expect(prompt).toContain("**Ready to merge** — PRs a human reviewer approved");
    expect(prompt).toContain("Awaiting human review — PRs only self-reviewed by the idler");
    expect(prompt).not.toContain("approved PRs awaiting a human");
  });
});
