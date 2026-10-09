import { errorMessage } from "../../errors.js";
import { formatNumber, t } from "../../i18n/t.js";
import { SkillBodyTooLongError } from "../../userSkills.js";

/** The user-facing text for an error thrown while applying a skill write. */
export function skillErrorText(err: unknown): string {
  if (err instanceof SkillBodyTooLongError) {
    return t("userSkills.body_too_long", {
      length: formatNumber(err.length),
      cap: formatNumber(err.cap),
    });
  }
  return errorMessage(err);
}
