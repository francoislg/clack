import { errorMessage } from "../../errors.js";
import { logger } from "../../logger.js";
import type { getUserRecord } from "../../userRegistry.js";

/**
 * The requester's GitHub handle from the user registry, for the turn's QUESTION attribution.
 * A registry read failure never blocks the turn: it degrades to no handle.
 */
export async function requesterGithubUsername(
  lookup: typeof getUserRecord,
  userId: string,
): Promise<string | null> {
  try {
    return (await lookup(userId))?.github?.username ?? null;
  } catch (err) {
    logger.debug(`Requester GitHub lookup failed for ${userId}: ${errorMessage(err)}`);
    return null;
  }
}
