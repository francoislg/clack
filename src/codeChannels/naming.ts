import { createHash } from "node:crypto";

const MAX_NAME_LENGTH = 80;
const FALLBACK_BASE = "change";
/** Hex characters of the hash kept in a session id; Slack caps `session_id` at 64 characters. */
const SESSION_ID_HASH_LENGTH = 40;

/** The Slack agent session id for the `n`-th code channel of `repo`'s `branch`: fixed-length. */
export function codeChannelSessionId(repo: string, branch: string, n: number): string {
  const digest = createHash("sha256").update(`${repo}/${branch}#${n}`).digest("hex");
  return `cc_${digest.slice(0, SESSION_ID_HASH_LENGTH)}`;
}

/**
 * Slack channel name for the code channel of `branch`; `n` is how many channels the branch
 * already had, so the second one gets `-2`, the third `-3`, and so on.
 */
export function codeChannelName(branch: string, n: number): string {
  const suffix = n > 0 ? `-${n + 1}` : "";
  const sanitized = branch
    .toLowerCase()
    .replace(/^clack\//, "")
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cut = sanitized.slice(0, MAX_NAME_LENGTH - suffix.length).replace(/-+$/, "");
  const base = cut || FALLBACK_BASE;
  return `${base}${suffix}`;
}
