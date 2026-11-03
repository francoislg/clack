import { getMemory } from "../memoryRegistry.js";
import { logger } from "../logger.js";

/**
 * Learned repo-setup memory: one living entry per repo per run kind, keyed
 * `worker-setup:<repo>` / `tester-setup:<repo>`. Runs keep the entry current via the
 * `remember` tool, sending only the sections that changed (the entry always reads as
 * the current full recipe); prompt assembly injects it as advisory notes through this module.
 */

export type SetupRunKind = "worker" | "tester";

export function setupMemoryId(kind: SetupRunKind, repoName: string): string {
  return `${kind}-setup:${repoName}`;
}

export interface LoadedSetupNotes {
  notes: string;
  updatedAt: string;
}

/**
 * Fetch the learned setup notes for a repo/run kind, or null when there are none.
 * A missing entry, an empty `what`, or a store failure is the normal cold-run path —
 * never throws, so prompt assembly degrades to a run without notes.
 */
export async function loadSetupNotes(
  kind: SetupRunKind,
  repoName: string,
): Promise<LoadedSetupNotes | null> {
  try {
    const entry = await getMemory(setupMemoryId(kind, repoName));
    if (!entry) return null;
    const notes = entry.what.trim();
    return notes ? { notes, updatedAt: entry.updatedAt } : null;
  } catch (error) {
    logger.warn(`Failed to load ${kind} setup notes for '${repoName}': ${error}`);
    return null;
  }
}

/**
 * Whether the setup entry was rewritten since the pre-run baseline `updatedAt`
 * (null baseline = no entry existed before the run). Value equality, not wall-clock
 * ordering, so clock skew can't affect the answer. Fail-open: a missing entry or a
 * store error reads as "not rewritten" — the caller then includes the rewrite
 * instruction, which is harmless because the directive tells Claude to skip the
 * rewrite when nothing changed. Never throws.
 */
export async function setupEntryWasRewritten(
  kind: SetupRunKind,
  repoName: string,
  baselineUpdatedAt: string | null,
): Promise<boolean> {
  try {
    const entry = await getMemory(setupMemoryId(kind, repoName));
    if (!entry) return false;
    return entry.updatedAt !== baselineUpdatedAt;
  } catch (error) {
    logger.warn(`Failed to check ${kind} setup entry for '${repoName}': ${error}`);
    return false;
  }
}

/**
 * One execution-log line per run stating the injection outcome, so a cold run is
 * distinguishable from a logging gap and stale notes are visible by their age.
 */
export function setupNotesLogLine(loaded: LoadedSetupNotes | null): string {
  return loaded
    ? `Setup notes: injected (${loaded.notes.length} chars, updated ${loaded.updatedAt})`
    : "Setup notes: none (cold run)";
}

/**
 * Render the setup-memory prompt sections: the advisory notes section (when notes
 * exist) followed by the record/verify/rewrite directive (always).
 */
export function buildSetupMemoryPromptSections(
  kind: SetupRunKind,
  repoName: string,
  notes: string | null,
): string {
  const notesSection = notes ? buildSetupNotesSection(notes) : "";
  return notesSection + buildSetupMemoryDirective(kind, repoName);
}

function buildSetupNotesSection(notes: string): string {
  return `\n\nNOTES FROM PREVIOUS RUNS (advisory — learned repo setup):\n${notes}`;
}

/**
 * The record/verify/rewrite directive that keeps the setup entry a living document:
 * start from the notes, trust the repo over them on conflict, and update only the
 * changed sections at end of run (the full recipe only on a first write or a restructure).
 */
function buildSetupMemoryDirective(kind: SetupRunKind, repoName: string): string {
  const id = setupMemoryId(kind, repoName);
  const sibling = setupMemoryId(kind === "worker" ? "tester" : "worker", repoName);
  return `

REPO SETUP MEMORY:
Clack keeps one living memory entry describing how to set this repo's workspace up, keyed "${id}". If a NOTES FROM PREVIOUS RUNS section appears above, start from it — but the notes describe the repo as it was LAST SEEN, and operator-provided instruction sections always take precedence over them. When a noted step fails or conflicts with the repository's actual state, trust the repository: re-read the doc sources the notes cite (README, CONTRIBUTING, docs/, manifests), repair the step, and update the doc pointers alongside it.
At the end of the run, if you learned anything a fresh run would need — setup steps, prerequisites, quirks — or corrected anything, update the entry with the remember tool, id "${id}". The entry's \`what\` is markdown with the sections "## Services" (name → boot command, port, depends-on), "## Prerequisites" (env files, docker deps, build-first packages), "## Doc sources" (files the steps were derived from — re-check these on failure), "## Quirks". When the entry already exists, send only the sections that changed, in \`sections\` ([{ name, body }]), each body being the COMPLETE current section without its "## " heading line, and list sections that no longer apply in \`removeSections\`; sections you don't send are kept as stored, so do not re-send unchanged ones. Never append deltas, inside a section or anywhere else — corrections and removals matter as much as additions, and each section must read as the clean current state. Only when no entry exists yet, or the sections themselves need restructuring, send the full recipe in \`what\` instead (never together with \`sections\` or \`removeSections\`): the full body goes in \`what\` — even though the remember schema's usual convention is a one-line statement — never in \`why\` or \`nextSteps\`, and never split across fields; one call carries the complete entry. Do not set staleAfter. Optionally cross-link the sibling view via linkedMemories: [{ id: "${sibling}", reason: "same repo, other run kind" }]. If nothing changed, skip the update.`;
}
