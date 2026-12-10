import type { RepoServiceStatus } from "./lifecycle.js";

/**
 * How a run sees its repository's services: the env vars set in its shell and the
 * Claude-facing prompt section describing them.
 */

function fillPlaceholders(value: string, host: string, port: number): string {
  return value.replaceAll("{host}", host).replaceAll("{port}", String(port));
}

/** The run env for the repository's services: the slot key plus every ready service's resolved `runEnv`. */
export function renderRepoServicesEnv(
  statuses: RepoServiceStatus[],
  slot: string,
): Record<string, string> {
  if (statuses.length === 0) return {};
  const env: Record<string, string> = { CLACK_SERVICE_SLOT: slot };
  for (const status of statuses) {
    if (!status.ready) continue;
    for (const [key, value] of Object.entries(status.runEnv)) {
      env[key] = fillPlaceholders(value, status.host, status.port);
    }
  }
  return env;
}

/** The prompt section describing the repository's services to Claude; empty when there are none. */
export function buildRepoServicesPromptSection(
  statuses: RepoServiceStatus[],
  slot: string,
): string {
  if (statuses.length === 0) return "";
  const lines = statuses.map((status) => {
    if (!status.ready) return `- ${status.name} → UNAVAILABLE: ${status.reason}`;
    const keys = Object.keys(status.runEnv);
    const env = keys.length > 0 ? keys.join(", ") : "none";
    return `- ${status.name} → ${status.host}:${status.port} (${status.image}); env: ${env}`;
  });
  const section = [
    "\n\nSERVICES (this repository's long-lived services, managed by Clack):",
    ...lines,
    `Slot key: CLACK_SERVICE_SLOT=${slot}`,
    "These services are shared by every worker and tester run of this repository and keep their data between runs. Keeping this workspace's data apart from other runs is the repository's job: follow its own instructions, keyed by CLACK_SERVICE_SLOT. The env vars listed above are already set in your shell. Do not start, stop or remove service containers.",
  ];
  if (statuses.some((status) => !status.ready)) {
    section.push(
      "An unavailable service's env vars are not set: work around it or report it via report_status.",
    );
  }
  return section.join("\n");
}
