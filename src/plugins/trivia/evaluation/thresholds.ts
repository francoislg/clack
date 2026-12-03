import type { DifficultyBucket } from "./types.js";

/** How far above chance a blind player's share on the correct answer may go before it counts as a tell. */
export const TELL_MARGIN = 0.2;

/** Share of the distance from chance to certainty the audience may cover on the correct answer, per bucket. */
export const DOUBT_K: Record<DifficultyBucket, number> = { Easy: 0.85, Medium: 0.6, Hard: 0.3 };

/** The share a random guess puts on the correct answer. */
export function chanceFor(optionCount: number): number {
  return 1 / optionCount;
}

/** The highest blind share on the correct answer that is not a tell. */
export function tellLimit(optionCount: number): number {
  return chanceFor(optionCount) + TELL_MARGIN;
}

/** The highest audience share on the correct answer the bucket allows; no bucket reads as Medium. */
export function doubtCeiling(optionCount: number, bucket: DifficultyBucket | undefined): number {
  const chance = chanceFor(optionCount);
  return chance + DOUBT_K[bucket ?? "Medium"] * (1 - chance);
}
