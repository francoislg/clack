import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _setLanguageOverrideForTesting } from "./i18n/t.js";
import type { UserSkill } from "./userSkills.js";
import { checkUserSkillSizes, type UserSkillSizeCheckDeps } from "./userSkillsSizeCheck.js";

const NOTICE_KEYS = {
  titleKey: "userSkills.oversized.dm_title",
  entryKey: "userSkills.oversized.dm_entry",
  footerKey: "userSkills.oversized.dm_footer",
};

function skill(slug: string, bodyLength: number, overrides: Partial<UserSkill> = {}): UserSkill {
  return {
    slug,
    description: "d",
    body: "x".repeat(bodyLength),
    ownerUserId: "U_OWNER",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

let deps: {
  discoverUserSkills: ReturnType<typeof vi.fn<UserSkillSizeCheckDeps["discoverUserSkills"]>>;
  queueOwnerNotice: ReturnType<typeof vi.fn<UserSkillSizeCheckDeps["queueOwnerNotice"]>>;
  logger: { warn: ReturnType<typeof vi.fn<(message: string) => void>> };
};

beforeEach(() => {
  deps = {
    discoverUserSkills: vi.fn<UserSkillSizeCheckDeps["discoverUserSkills"]>(() => []),
    queueOwnerNotice: vi.fn<UserSkillSizeCheckDeps["queueOwnerNotice"]>(),
    logger: { warn: vi.fn<(message: string) => void>() },
  };
});

afterEach(() => {
  _setLanguageOverrideForTesting(null);
});

describe("checkUserSkillSizes", () => {
  it("does nothing when user skills are disabled", () => {
    deps.discoverUserSkills.mockReturnValue([skill("copy-improver", 99_000)]);

    checkUserSkillSizes({ userSkills: { enabled: false } }, deps);
    checkUserSkillSizes({}, deps);

    expect(deps.discoverUserSkills).not.toHaveBeenCalled();
    expect(deps.queueOwnerNotice).not.toHaveBeenCalled();
  });

  it("queues nothing when no skill is over the cap", () => {
    deps.discoverUserSkills.mockReturnValue([
      skill("copy-improver", 30_000),
      skill("release-notes", 12),
    ]);

    checkUserSkillSizes({ userSkills: { enabled: true } }, deps);

    expect(deps.queueOwnerNotice).not.toHaveBeenCalled();
  });

  it("queues one item per oversized enabled skill under one title key", () => {
    deps.discoverUserSkills.mockReturnValue([
      skill("copy-improver", 99_000),
      skill("release-notes", 100),
      skill("standup-helper", 31_000),
      skill("retired-skill", 50_000, { disabledAt: "2026-02-01T00:00:00.000Z" }),
    ]);

    checkUserSkillSizes({ userSkills: { enabled: true } }, deps);

    expect(deps.queueOwnerNotice.mock.calls).toEqual([
      [NOTICE_KEYS, { slug: "copy-improver", length: "99,000", cap: "30,000" }, "copy-improver"],
      [NOTICE_KEYS, { slug: "standup-helper", length: "31,000", cap: "30,000" }, "standup-helper"],
    ]);
  });

  it("uses the configured cap", () => {
    deps.discoverUserSkills.mockReturnValue([skill("copy-improver", 5_000)]);

    checkUserSkillSizes({ userSkills: { enabled: true, maxBodyChars: 4_000 } }, deps);

    expect(deps.queueOwnerNotice).toHaveBeenCalledWith(
      NOTICE_KEYS,
      { slug: "copy-improver", length: "5,000", cap: "4,000" },
      "copy-improver",
    );
  });

  it("formats the item values for the active language", () => {
    _setLanguageOverrideForTesting("fr");
    deps.discoverUserSkills.mockReturnValue([skill("copy-improver", 99_000)]);

    checkUserSkillSizes({ userSkills: { enabled: true } }, deps);

    expect(deps.queueOwnerNotice).toHaveBeenCalledWith(
      NOTICE_KEYS,
      {
        slug: "copy-improver",
        length: (99_000).toLocaleString("fr-FR"),
        cap: (30_000).toLocaleString("fr-FR"),
      },
      "copy-improver",
    );
  });

  it("logs and never throws when discovery fails", () => {
    deps.discoverUserSkills.mockImplementation(() => {
      throw new Error("disk gone");
    });

    expect(() => checkUserSkillSizes({ userSkills: { enabled: true } }, deps)).not.toThrow();
    expect(deps.logger.warn).toHaveBeenCalledWith("userSkills.size_check failed: disk gone");
    expect(deps.queueOwnerNotice).not.toHaveBeenCalled();
  });
});
