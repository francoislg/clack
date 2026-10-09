import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  validateSlug,
  validateDescription,
  validateBody,
  skillBodyLength,
  resolveMaxBodyChars,
  DEFAULT_USER_SKILL_MAX_BODY_CHARS,
} from "./userSkills.js";

describe("validateSlug", () => {
  it("accepts simple lowercase names", () => {
    assert.equal(validateSlug("foo").ok, true);
    assert.equal(validateSlug("copy-improver").ok, true);
    assert.equal(validateSlug("a").ok, true);
    assert.equal(validateSlug("a1").ok, true);
  });

  it("rejects empty string", () => {
    assert.equal(validateSlug("").ok, false);
  });

  it("rejects uppercase", () => {
    assert.equal(validateSlug("CopyImprover").ok, false);
  });

  it("rejects leading hyphen", () => {
    assert.equal(validateSlug("-foo").ok, false);
  });

  it("rejects trailing hyphen", () => {
    assert.equal(validateSlug("foo-").ok, false);
  });

  it("rejects consecutive hyphens", () => {
    const res = validateSlug("foo--bar");
    assert.equal(res.ok, false);
    if (!res.ok) assert.match(res.reason, /consecutive/);
  });

  it("rejects spaces", () => {
    assert.equal(validateSlug("foo bar").ok, false);
  });

  it("rejects underscores", () => {
    assert.equal(validateSlug("foo_bar").ok, false);
  });

  it("accepts exactly 64 chars", () => {
    assert.equal(validateSlug("a".repeat(64)).ok, true);
  });

  it("rejects 65 chars", () => {
    assert.equal(validateSlug("a".repeat(65)).ok, false);
  });
});

describe("validateDescription", () => {
  it("accepts a normal description", () => {
    assert.equal(validateDescription("When the user wants X").ok, true);
  });

  it("rejects empty string", () => {
    assert.equal(validateDescription("").ok, false);
  });

  it("rejects whitespace-only", () => {
    assert.equal(validateDescription("   ").ok, false);
  });

  it("accepts 1024 chars", () => {
    assert.equal(validateDescription("a".repeat(1024)).ok, true);
  });

  it("rejects 1025 chars", () => {
    assert.equal(validateDescription("a".repeat(1025)).ok, false);
  });
});

describe("validateBody", () => {
  it("accepts a body at the cap", () => {
    assert.deepEqual(validateBody("x".repeat(30_000), 30_000), { ok: true });
  });

  it("measures the trimmed body", () => {
    assert.deepEqual(validateBody(`  ${"x".repeat(30_000)}\n\n`, 30_000), { ok: true });
  });

  it("refuses a body over the cap, giving its length and the cap", () => {
    assert.deepEqual(validateBody("x".repeat(40_000), 30_000), {
      ok: false,
      reason: "Skill body is 40,000 characters; the cap is 30,000. Tighten it before saving.",
    });
  });
});

describe("skillBodyLength", () => {
  it("measures the trimmed body", () => {
    assert.equal(skillBodyLength("  abc \n"), 3);
  });
});

describe("resolveMaxBodyChars", () => {
  it("defaults to 30,000", () => {
    assert.equal(DEFAULT_USER_SKILL_MAX_BODY_CHARS, 30_000);
    assert.equal(resolveMaxBodyChars({}), 30_000);
    assert.equal(resolveMaxBodyChars({ userSkills: { enabled: true } }), 30_000);
  });

  it("returns the configured cap", () => {
    assert.equal(
      resolveMaxBodyChars({ userSkills: { enabled: true, maxBodyChars: 50_000 } }),
      50_000,
    );
  });
});
