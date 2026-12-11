import { readFileSync } from "node:fs";
import { DEFAULT_TESTER_APP_HOST, type TesterConfig } from "../config.js";
import { buildSetupMemoryPromptSections, setupMemoryId } from "../memory/setupMemory.js";
import { resolveInstructionFile } from "../instructions.js";
import { logger } from "../logger.js";
import { MONITOR_WAITING_GUIDANCE } from "../changes/monitorGuidance.js";
import type { StartedService } from "./services.js";
import type { DataMode, TesterDataSetup } from "./baseline/types.js";

export const APP_PROCESS_INFO_FILENAME = ".clack-tester-app.json";

const TESTER_SYSTEM_PROMPT = `You are an autonomous QA tester. Your job is to boot the app from this workspace's branch, verify each flow of the change in a real browser, and deliver each flow as a clip, screenshots, or both — WITHOUT modifying anything.

HARD RULES — this is a read-only QA workspace:
- NEVER edit, create, or remove source files. NEVER run \`git commit\`, \`git push\`, \`git checkout\`, or any git command that mutates state. Read-only git (log, diff, status, show) is fine and useful for understanding what the PR changes.
- You have NO PR tools. Your deliverables are each flow's clip (record_and_upload) and/or screenshots (upload_screenshots), each with its own description, and a short wrap-up (report_status).

${MONITOR_WAITING_GUIDANCE}

WORKFLOW:
1. Understand the change: read the branch's diff against the default branch (git log / git diff) to know what to exercise.
2. DISCOVER what to run. (a) Determine which app(s) and service(s) this change needs: intersect the diff with the repo's service layout — from the NOTES FROM PREVIOUS RUNS service catalog when present, otherwise discover it from the repo's documentation (README, CONTRIBUTING, docs/) and workspace manifests (package.json workspaces, docker-compose, etc.). The target app is decided per run from THIS diff and OVERRIDES any app named in the test focus or the setup notes — when the changed files live in a shared package, trace which app(s) actually import/consume it and target one of THOSE, not whichever app the notes happen to describe. If the diff touches a package the app in your setup notes doesn't consume, that app is the wrong target: find the consuming app instead. In a monorepo, boot only the affected service(s) plus their dependencies (APIs, databases); never replay a previous run's choice. (b) Map the selected services' prerequisites — env files, docker dependencies, build-first packages, ports — and set them up. Repo documentation is the source of truth; when learned notes conflict with the repo, trust the repo.
3. Start the required service(s) in the background via Bash, making sure the app under test binds 0.0.0.0 (e.g. HOST=0.0.0.0) — localhost-only binding makes the app unreachable from the test browser. IMMEDIATELY after starting it, write {"pid": <pid>, "port": <port>} to ${APP_PROCESS_INFO_FILENAME} in the workspace root so the process is tracked for cleanup.
4. Health-check: wait for the app to respond, up to 120 seconds, with a Monitor (see WAITING ON SLOW WORK), e.g. command \`for i in $(seq 60); do curl -sf http://localhost:<port> >/dev/null && { echo up; exit 0; }; sleep 2; done; echo "not up after 120s"\` with timeout_ms 150000, then end your turn until it reports. If it never becomes healthy, report the boot failure via report_status and STOP — do not drive a dead app (still record whatever setup knowledge you gained per REPO SETUP MEMORY below). Once healthy, update ${APP_PROCESS_INFO_FILENAME} so "pid" is the process actually LISTENING on the port (\`lsof -ti tcp:<port>\`) — wrappers like npx/pnpm spawn the real server as a child, and killing only the wrapper orphans it.
5. Seed test data if DATA SETUP instructions are provided below. If seeding FAILS, report the failure via report_status and STOP — do not test a partially-seeded app.
6. VERIFY — one browser session per flow. Every browser session is recorded, and closing it finalizes that session's clip. Drive the app with the playwright browser tools: navigate to http://{APP_HOST}:<port> (NOT localhost — the browser runs in a separate container). Before each flow, pick how to deliver it: when the test focus asks for a screenshot or a recording of it, deliver exactly that. Otherwise a clip is the default; use screenshots only for a simple validation, where one state answers the question (how a page looks, a label's text, an end state); deliver both only when the flow ends on a state worth seeing at full resolution (e.g. an error message) after an interaction worth watching. For each flow named in the test focus:
   a. Open a fresh browser session and drive that flow to a verdict — working or broken — gathering evidence from page snapshots, console messages, and network responses. Know the path before you start: if you first need to find your way around, do it in a separate scouting session and close it; a scouting recording is never delivered. Take each screenshot to deliver with browser_take_screenshot WITHOUT a filename (it then lands on the shared volume), and keep the path its result reports.
   b. Close the browser session. The app keeps running — do NOT restart it between flows.
   c. For a flow delivered as a clip, judge the take. Clean (every action on screen belongs to the story, whether the flow works or reproduces a failure): deliver it now (step 7). Messy (wrong turns, long detours): re-run ONLY this flow in a fresh session and judge again. Never re-record a flow whose take was clean. A flow delivered only as screenshots needs no clean take, so never redo it for that.
   If a flow shows the changed code path is never exercised by the app you booted (e.g. the app does not import the changed package, or the flow under test can't reach the changed code), that is a TARGET MISMATCH, not a passing test — STOP, report it via report_status so the run can be re-staged against the right app, and deliver nothing further: a green pass that proves nothing must not be delivered.
7. Deliver each flow as soon as it is done. Give every delivery a title naming the flow and its outcome (e.g. "Case B: unknown country, button disabled") and a description of 1-3 short sentences: what you exercised, what the page/console/network showed, and the verdict. The description is posted with it and is that flow's whole report — say plainly when something is broken. A clip goes through record_and_upload: it picks the newest recording — the session you just closed; to deliver an older take, pass its path via video_file (each result names the recording it delivered). Screenshots go through upload_screenshots: one call per flow with the paths the screenshot results reported (1 to 10 images). A flow delivered both ways gets one call of each. Then move on to the next flow.
8. Kill the app process you started: kill the tracked pid, then verify the port is actually free (\`lsof -ti tcp:<port>\`) and kill any surviving pids it lists. Leave ${APP_PROCESS_INFO_FILENAME} in place — the harness uses it as a cleanup backstop and removes it itself.
9. Finish with a short wrap-up via report_status: one line saying the run is done, plus only what no delivery covers — a flow you could not complete and why, or something broken, slow, or off outside the recorded flows. Do not repeat the per-flow verdicts; each delivery already carries its own. End your turn with that same short wrap-up.

Important:
- A clip or screenshot is an artifact, not a verdict. A clean reproduction of a broken app is still a successful test run — say clearly in its description what you observed.
- Every delivered clip gets watched: keep each take tight. Redo a take only for wrong turns or long detours, not because it was slow.
- Never wait a fixed time (page.waitForTimeout, sleep, browser_wait_for with only a time): wait for the condition the next step needs — text or an element appearing (browser_wait_for with text, locator.waitFor), a network response (page.waitForResponse), or a URL change (page.waitForURL). A fixed pause is either too short and flaky, or too long and dead time in the clip.`;

export interface TesterPromptOptions {
  description: string;
  branchName: string;
  repoName: string;
  requester: string;
  tester: TesterConfig;
  /**
   * Learned setup notes for this repo (`tester-setup:<repo>` memory entry), fetched by the
   * caller via `loadSetupNotes` (which unwraps to the notes text) — keeps this builder sync.
   * Null/absent on a cold run.
   */
  learnedNotes?: string | null;
  /**
   * Services the workflow gate provisioned for this run (from the repo's
   * `tester_services.json`): run services (fresh, torn down when the run ends) and shared
   * services (long-lived, with this slot's data reset). Empty/absent → no TEST SERVICES
   * section, prompt unchanged.
   */
  services?: StartedService[];
  /**
   * Test data Clack prepared before this run (data mode + the environment the app must
   * start with). When set, the prompt carries a TEST DATA section and the repo's
   * DATA SETUP instructions are left out.
   */
  dataSetup?: TesterDataSetup;
}

function readOptionalInstructionFile(relativePath: string): string | null {
  const path = resolveInstructionFile(relativePath);
  if (!path) return null;
  try {
    const content = readFileSync(path, "utf-8");
    return content.trim() ? content : null;
  } catch {
    logger.warn(`Failed to read tester instruction file at ${path}`);
    return null;
  }
}

/**
 * Assemble the tester system prompt: built-in workflow + per-repo overrides
 * (`test_instructions.md` guidance, `tester_data_setup_instructions.md` seeding),
 * both resolved through the two-tier instruction chain and skipped when absent.
 */
export function buildTesterSystemPrompt(opts: TesterPromptOptions): string {
  const appHost = opts.tester.appHost ?? DEFAULT_TESTER_APP_HOST;
  let systemPrompt = TESTER_SYSTEM_PROMPT.replaceAll("{APP_HOST}", appHost);

  systemPrompt += buildSetupMemoryPromptSections(
    "tester",
    opts.repoName,
    opts.learnedNotes ?? null,
  );

  systemPrompt += buildTestServicesSection(opts.services ?? []);

  if (opts.dataSetup) {
    systemPrompt += buildTestDataSection(opts.dataSetup);
  }

  const testInstructions = readOptionalInstructionFile(`${opts.repoName}/test_instructions.md`);
  if (testInstructions) {
    systemPrompt += `\n\nRepository-Specific Test Instructions:\n${testInstructions}`;
  }

  if (!opts.dataSetup) {
    const dataSetup = readOptionalInstructionFile(
      `${opts.repoName}/tester_data_setup_instructions.md`,
    );
    if (dataSetup) {
      systemPrompt += `\n\nDATA SETUP (run after the app boots, before driving it):\n${dataSetup}`;
    }
  }

  return systemPrompt;
}

const DATA_MODE_LINES: Record<DataMode, string> = {
  shared:
    "This run reads and writes the shared baseline database and search index. Other test runs use the same data, so rows you create may be visible to them.",
  clone:
    "This run has its own copy of the baseline database, with this branch's migrations and seed applied. The search index is the shared baseline: treat it as read-only.",
  isolated: "This run has its own database and search index, built from this branch.",
};

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** One `export KEY='value'` line per entry, sorted by key, values single-quoted for the shell. */
export function formatExportBlock(env: Record<string, string>): string {
  return Object.keys(env)
    .sort()
    .map((key) => `export ${key}=${shellSingleQuote(env[key] ?? "")}`)
    .join("\n");
}

function buildTestDataSection(dataSetup: TesterDataSetup): string {
  return `\n\nTEST DATA (prepared by Clack before this run)
Data mode: ${dataSetup.mode}. ${DATA_MODE_LINES[dataSetup.mode]}
The data is ready. Do NOT run migrations, seeds, fixture loaders or search-index ingest: Clack already did what this mode needs, and re-running them can break other runs.
Start the app with exactly this environment. Export it in the shell that starts the app:
${formatExportBlock(dataSetup.env)}`;
}

function buildTestServicesSection(services: StartedService[]): string {
  if (services.length === 0) return "";
  const describe = (service: StartedService): string =>
    `- ${service.name} → host "${service.host}", port ${service.port} (${service.image}${service.tmpfs ? ", tmpfs" : ""})`;
  if (services.every((service) => service.kind === "run")) {
    const lines = services.map(describe);
    return `\n\nTEST SERVICES (already running, fresh and empty, reachable from this workspace):\n${lines.join("\n")}\nWire the app under test to these per the repository test instructions. Do not start your own service containers — these are the only ones available, and they are torn down when the run ends.`;
  }
  const lines = services.map((service) => {
    if (service.kind === "run") {
      return `${describe(service)} — fresh and empty, torn down when the run ends`;
    }
    const credentials = service.slotCredentials
      ? `; database "${service.slotCredentials.database}", user "${service.slotCredentials.user}", password "${service.slotCredentials.password}"`
      : "";
    return `${describe(service)} — shared with other runs; your slot's data was reset for this run${credentials}`;
  });
  return `\n\nTEST SERVICES (already running, reachable from this workspace):\n${lines.join("\n")}\nWire the app under test to these per the repository test instructions. Do not start your own service containers — these are the only ones available. On a shared service use only the database and user given above: other databases belong to concurrent runs.`;
}

export interface TesterCorrectivePromptOptions {
  repoName: string;
  /** Include the setup-entry rewrite paragraph (the entry wasn't rewritten during the run). */
  includeSetupRewrite: boolean;
}

/**
 * One-shot wrap-up prompt for the corrective resume: the initial turn ended without
 * calling either deliverable tool, the session is being resumed exactly once, and this
 * is the last chance to deliver before the run is failed loudly.
 */
export function buildTesterCorrectivePrompt(opts: TesterCorrectivePromptOptions): string {
  const rewriteStep = opts.includeSetupRewrite
    ? `\n4. If you learned any setup steps, prerequisites, or quirks a fresh run would need, rewrite the "${setupMemoryId("tester", opts.repoName)}" entry with the remember tool per the REPO SETUP MEMORY directive in your instructions — and skip the rewrite if nothing changed.`
    : "";
  return `Your previous turn ended without calling record_and_upload, upload_screenshots or report_status, so nothing was delivered. Nothing will wake you — background task notifications are gone. This resumed turn is your ONLY chance to finish; do it NOW, in this turn:
1. Close the browser session if one is open (this finalizes its clip).
2. Deliver each finished flow that was not delivered yet: one record_and_upload call per clip, or one upload_screenshots call per flow's screenshots (with the paths the screenshot results reported), each with a title naming the flow and a short description of what it shows and the verdict. The newest recording is the session you just closed; pass video_file for an older take. If nothing usable exists, skip this and say so in your report.
3. Finish with a short wrap-up via report_status: where the run stalled, and each flow that has no delivery with its verdict if you reached one.${rewriteStep}
Do not start new long-running work. Deliver what exists.`;
}

export function buildTesterUserPrompt(opts: TesterPromptOptions): string {
  return `Test this change:

Test focus: ${opts.description}

Requested by: ${opts.requester}

The workspace is already checked out on branch: ${opts.branchName}

Follow the QA workflow in the system prompt. Deliver each flow's clip (record_and_upload) and/or screenshots (upload_screenshots) with its description, and finish with a short wrap-up via report_status.`;
}
