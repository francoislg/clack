/**
 * Boot / soft-restart check: queues one owner notice item per enabled user skill whose
 * body is over the cap. Items share a title key, so they land in one DM when the queue is
 * flushed. Never throws.
 */

import type { Config } from "./config.js";
import { errorMessage } from "./errors.js";
import { logger } from "./logger.js";
import { defaultOwnerNoticeDeps, type OwnerNoticeDeps } from "./slack/ownerDm.js";
import { formatNumber } from "./i18n/t.js";
import {
  discoverUserSkills,
  resolveMaxBodyChars,
  skillBodyLength,
  validateBody,
} from "./userSkills.js";

export interface UserSkillSizeCheckDeps extends Pick<OwnerNoticeDeps, "queueOwnerNotice"> {
  discoverUserSkills: typeof discoverUserSkills;
  logger: { warn(message: string): void };
}

export const defaultUserSkillSizeCheckDeps: UserSkillSizeCheckDeps = {
  discoverUserSkills: () => discoverUserSkills(),
  queueOwnerNotice: (keys, item, id) => defaultOwnerNoticeDeps.queueOwnerNotice(keys, item, id),
  logger,
};

export function checkUserSkillSizes(
  config: Pick<Config, "userSkills">,
  deps: UserSkillSizeCheckDeps = defaultUserSkillSizeCheckDeps,
): void {
  if (!config.userSkills?.enabled) return;
  try {
    const cap = resolveMaxBodyChars(config);
    for (const skill of deps.discoverUserSkills()) {
      if (skill.disabledAt) continue;
      if (validateBody(skill.body, cap).ok) continue;
      const length = skillBodyLength(skill.body);
      deps.logger.warn(`userSkills.oversized slug=${skill.slug} length=${length} cap=${cap}`);
      deps.queueOwnerNotice(
        {
          titleKey: "userSkills.oversized.dm_title",
          entryKey: "userSkills.oversized.dm_entry",
          footerKey: "userSkills.oversized.dm_footer",
        },
        {
          slug: skill.slug,
          length: formatNumber(length),
          cap: formatNumber(cap),
        },
        skill.slug,
      );
    }
  } catch (error) {
    deps.logger.warn(`userSkills.size_check failed: ${errorMessage(error)}`);
  }
}
