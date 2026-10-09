import { afterEach, describe, expect, it } from "vitest";
import { _setLanguageOverrideForTesting, formatNumber, t } from "../../i18n/t.js";
import { SkillBodyTooLongError } from "../../userSkills.js";
import { skillErrorText } from "./skillErrorText.js";

afterEach(() => {
  _setLanguageOverrideForTesting(null);
});

describe("skillErrorText", () => {
  it("localizes a body-too-long error", () => {
    const err = new SkillBodyTooLongError(25_000, 20_000, "English reason");
    expect(skillErrorText(err)).toBe(
      t("userSkills.body_too_long", { length: "25,000", cap: "20,000" }),
    );
  });

  it("localizes the numbers for the active language", () => {
    _setLanguageOverrideForTesting("fr");
    const err = new SkillBodyTooLongError(25_000, 20_000, "English reason");
    expect(skillErrorText(err)).toBe(
      t("userSkills.body_too_long", { length: formatNumber(25_000), cap: formatNumber(20_000) }),
    );
    expect(skillErrorText(err)).toContain((25_000).toLocaleString("fr-FR"));
  });

  it("returns any other error's message", () => {
    expect(skillErrorText(new Error("disk full"))).toBe("disk full");
  });
});
