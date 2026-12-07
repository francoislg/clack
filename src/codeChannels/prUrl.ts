/**
 * A code channel's PR: the active change's, which `ensure_pr` sets first, else the one recorded on
 * the channel's registry entry. Undefined when the channel has no PR.
 */
export function codeChannelPrUrl(
  entry: { prUrl?: string | undefined } | null | undefined,
  active: { prUrl?: string | undefined } | null | undefined,
): string | undefined {
  return active?.prUrl ?? entry?.prUrl;
}
