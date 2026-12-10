import { describe, it, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import {
  discoverUserSkills,
  readUserSkill,
  userSkillExists,
  getSkillMtimeMs,
  writeUserSkill,
  updateUserSkill,
  disableUserSkill,
  restoreUserSkill,
  deleteUserSkill,
  setUserSkillsDeps,
  resetUserSkillsDeps,
  defaultUserSkillsDeps,
  parseFrontmatter,
  extractBody,
  DEFAULT_USER_SKILL_MAX_BODY_CHARS,
  SkillBodyTooLongError,
} from "./userSkills.js";

const tmpBase = resolve(tmpdir(), `userskills-test-${process.pid}`);
const fixedDate = new Date("2026-05-22T12:00:00.000Z");
const dataDir = join(tmpBase, "data");

function setupTempDataDir() {
  if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
}

function withFixedTime(date: Date = fixedDate) {
  setUserSkillsDeps({
    ...defaultUserSkillsDeps,
    getDataDir: () => dataDir,
    now: () => date,
  });
}

describe("writeUserSkill + readUserSkill", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("creates a skill and reads it back", () => {
    const created = writeUserSkill({
      slug: "copy-improver",
      description: "When the user wants X",
      body: "# Body\n\nDo this.",
      ownerUserId: "U_ALICE",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(created.slug, "copy-improver");
    assert.equal(created.createdAt, fixedDate.toISOString());

    const read = readUserSkill("copy-improver");
    assert.ok(read);
    if (!read) return;
    assert.equal(read.description, "When the user wants X");
    assert.match(read.body, /^# Body/);
    assert.equal(read.ownerUserId, "U_ALICE");
    assert.equal(read.disabledAt, undefined);
  });

  it("rejects invalid slug on write", () => {
    assert.throws(
      () =>
        writeUserSkill({
          slug: "Bad-Name",
          description: "x",
          body: "y",
          ownerUserId: "U",
          maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
        }),
      /skill name/i,
    );
  });

  it("rejects empty description on write", () => {
    assert.throws(
      () =>
        writeUserSkill({
          slug: "ok",
          description: "  ",
          body: "y",
          ownerUserId: "U",
          maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
        }),
      /description/i,
    );
  });

  it("returns null for unknown slug", () => {
    assert.equal(readUserSkill("ghost"), null);
  });

  it("returns null for invalid slug", () => {
    assert.equal(readUserSkill("UPPER"), null);
  });

  it("userSkillExists tracks create", () => {
    assert.equal(userSkillExists("foo"), false);
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(userSkillExists("foo"), true);
  });

  it("preserves ownerUserId and createdAt on re-create", () => {
    writeUserSkill({
      slug: "foo",
      description: "first",
      body: "b1",
      ownerUserId: "U_ALICE",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    setUserSkillsDeps({
      ...defaultUserSkillsDeps,
      getDataDir: () => dataDir,
      now: () => new Date("2026-06-01T00:00:00.000Z"),
    });
    const recreated = writeUserSkill({
      slug: "foo",
      description: "second",
      body: "b2",
      ownerUserId: "U_BOB",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(recreated.ownerUserId, "U_ALICE");
    assert.equal(recreated.createdAt, fixedDate.toISOString());
    assert.equal(recreated.updatedAt, "2026-06-01T00:00:00.000Z");
  });
});

describe("body size cap", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("writeUserSkill accepts a body at the cap and refuses one over it", () => {
    writeUserSkill({
      slug: "copy-improver",
      description: "d",
      body: "x".repeat(1_000),
      ownerUserId: "U",
      maxBodyChars: 1_000,
    });
    assert.throws(
      () =>
        writeUserSkill({
          slug: "copy-improver",
          description: "d",
          body: "x".repeat(1_001),
          ownerUserId: "U",
          maxBodyChars: 1_000,
        }),
      (err: unknown) =>
        err instanceof SkillBodyTooLongError &&
        err.length === 1_001 &&
        err.cap === 1_000 &&
        err.message.includes("1,001 characters; the cap is 1,000"),
    );
    assert.equal(readUserSkill("copy-improver")?.body.trim().length, 1_000);
  });

  it("updateUserSkill refuses an oversized body", () => {
    writeUserSkill({
      slug: "copy-improver",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: 1_000,
    });
    assert.throws(
      () =>
        updateUserSkill({ slug: "copy-improver", body: "x".repeat(1_500), maxBodyChars: 1_000 }),
      (err: unknown) =>
        err instanceof SkillBodyTooLongError && err.length === 1_500 && err.cap === 1_000,
    );
    assert.equal(readUserSkill("copy-improver")?.body.trim(), "b");
  });

  it("updateUserSkill edits the description of a skill already over the cap", () => {
    const body = "x".repeat(5_000);
    writeUserSkill({
      slug: "copy-improver",
      description: "old",
      body,
      ownerUserId: "U",
      maxBodyChars: 10_000,
    });
    const updated = updateUserSkill({
      slug: "copy-improver",
      description: "new",
      maxBodyChars: 1_000,
    });
    assert.equal(updated.description, "new");
    assert.equal(readUserSkill("copy-improver")?.body.trim(), body);
  });

  it("disables and restores a skill already over the cap", () => {
    const body = "x".repeat(5_000);
    writeUserSkill({
      slug: "copy-improver",
      description: "d",
      body,
      ownerUserId: "U",
      maxBodyChars: 10_000,
    });
    assert.ok(disableUserSkill("copy-improver").disabledAt);
    assert.equal(restoreUserSkill("copy-improver").disabledAt, undefined);
    assert.equal(readUserSkill("copy-improver")?.body.trim(), body);
  });
});

describe("updateUserSkill", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("updates description only", () => {
    writeUserSkill({
      slug: "foo",
      description: "old",
      body: "body",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    setUserSkillsDeps({
      ...defaultUserSkillsDeps,
      getDataDir: () => dataDir,
      now: () => new Date("2026-06-01T00:00:00.000Z"),
    });
    const updated = updateUserSkill({
      slug: "foo",
      description: "new",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(updated.description, "new");
    assert.match(updated.body, /^body/);
    assert.equal(updated.updatedAt, "2026-06-01T00:00:00.000Z");
    assert.equal(updated.createdAt, fixedDate.toISOString());
  });

  it("updates body only", () => {
    writeUserSkill({
      slug: "foo",
      description: "desc",
      body: "old body",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const updated = updateUserSkill({
      slug: "foo",
      body: "new body",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.match(updated.body, /^new body/);
    assert.equal(updated.description, "desc");
  });

  it("rejects update with no fields", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.throws(
      () => updateUserSkill({ slug: "foo", maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS }),
      /at least one/,
    );
  });

  it("rejects update of disabled skill", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    disableUserSkill("foo");
    assert.throws(
      () =>
        updateUserSkill({
          slug: "foo",
          body: "x",
          maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
        }),
      /disabled/,
    );
  });

  it("rejects update of unknown slug", () => {
    assert.throws(
      () =>
        updateUserSkill({
          slug: "ghost",
          body: "x",
          maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
        }),
      /not found/,
    );
  });

  it("rejects invalid description on update", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.throws(
      () =>
        updateUserSkill({
          slug: "foo",
          description: "   ",
          maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
        }),
      /description/i,
    );
  });
});

describe("disable + restore", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("disable sets disabledAt", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const disabled = disableUserSkill("foo");
    assert.equal(disabled.disabledAt, fixedDate.toISOString());
  });

  it("disable rejects already-disabled", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    disableUserSkill("foo");
    assert.throws(() => disableUserSkill("foo"), /already disabled/);
  });

  it("disable rejects unknown", () => {
    assert.throws(() => disableUserSkill("ghost"), /not found/);
  });

  it("restore clears disabledAt", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    disableUserSkill("foo");
    const restored = restoreUserSkill("foo");
    assert.equal(restored.disabledAt, undefined);
  });

  it("restore rejects not-disabled", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.throws(() => restoreUserSkill("foo"), /not disabled/);
  });

  it("restore rejects unknown", () => {
    assert.throws(() => restoreUserSkill("ghost"), /not found/);
  });
});

describe("deleteUserSkill", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("removes the skill directory", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(userSkillExists("foo"), true);
    deleteUserSkill("foo");
    assert.equal(userSkillExists("foo"), false);
    assert.equal(readUserSkill("foo"), null);
    assert.equal(existsSync(join(dataDir, "user-skills", "foo")), false);
  });

  it("works on a disabled skill", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    disableUserSkill("foo");
    deleteUserSkill("foo");
    assert.equal(userSkillExists("foo"), false);
  });

  it("rejects unknown slug", () => {
    assert.throws(() => deleteUserSkill("ghost"), /not found/);
  });

  it("rejects invalid slug without touching anything", () => {
    assert.throws(() => deleteUserSkill("../escape"), /Invalid skill name/);
  });
});

describe("editableByAnyone", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("absent reads back as undefined (treated as false)", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(readUserSkill("foo")?.editableByAnyone, undefined);
  });

  it("round-trips true through create", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      editableByAnyone: true,
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(readUserSkill("foo")?.editableByAnyone, true);
  });

  it("update can set the flag", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const updated = updateUserSkill({
      slug: "foo",
      editableByAnyone: true,
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(updated.editableByAnyone, true);
    assert.equal(readUserSkill("foo")?.editableByAnyone, true);
  });

  it("update can clear the flag", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      editableByAnyone: true,
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const updated = updateUserSkill({
      slug: "foo",
      editableByAnyone: false,
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(updated.editableByAnyone, false);
    assert.equal(readUserSkill("foo")?.editableByAnyone, undefined);
  });

  it("is preserved across a content-only update", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      editableByAnyone: true,
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    updateUserSkill({
      slug: "foo",
      body: "new body",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    assert.equal(readUserSkill("foo")?.editableByAnyone, true);
  });

  it("is preserved across disable and restore", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      editableByAnyone: true,
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    disableUserSkill("foo");
    assert.equal(readUserSkill("foo")?.editableByAnyone, true);
    restoreUserSkill("foo");
    assert.equal(readUserSkill("foo")?.editableByAnyone, true);
  });
});

describe("discoverUserSkills", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("returns empty when directory missing", () => {
    assert.deepEqual(discoverUserSkills(), []);
  });

  it("returns one entry for a well-formed skill", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const skills = discoverUserSkills();
    assert.equal(skills.length, 1);
    assert.equal(skills[0].slug, "foo");
  });

  it("skips directory missing SKILL.md", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    mkdirSync(join(dataDir, "user-skills", "broken"), { recursive: true });
    writeFileSync(
      join(dataDir, "user-skills", "broken", ".meta.json"),
      JSON.stringify({ ownerUserId: "U", createdAt: "x", updatedAt: "y" }),
    );
    const skills = discoverUserSkills();
    assert.equal(skills.length, 1);
    assert.equal(skills[0].slug, "foo");
  });

  it("skips directory missing .meta.json", () => {
    mkdirSync(join(dataDir, "user-skills", "orphan"), { recursive: true });
    writeFileSync(
      join(dataDir, "user-skills", "orphan", "SKILL.md"),
      `---\nname: orphan\ndescription: "x"\n---\n\nbody\n`,
    );
    assert.deepEqual(discoverUserSkills(), []);
  });

  it("skips directory with frontmatter name mismatch", () => {
    mkdirSync(join(dataDir, "user-skills", "foo"), { recursive: true });
    writeFileSync(
      join(dataDir, "user-skills", "foo", "SKILL.md"),
      `---\nname: bar\ndescription: "x"\n---\n\nbody\n`,
    );
    writeFileSync(
      join(dataDir, "user-skills", "foo", ".meta.json"),
      JSON.stringify({ ownerUserId: "U", createdAt: "x", updatedAt: "y" }),
    );
    assert.deepEqual(discoverUserSkills(), []);
  });

  it("skips directory with invalid slug", () => {
    mkdirSync(join(dataDir, "user-skills", "BadSlug"), { recursive: true });
    assert.deepEqual(discoverUserSkills(), []);
  });

  it("returns both enabled and disabled (caller filters)", () => {
    writeUserSkill({
      slug: "alpha",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    writeUserSkill({
      slug: "beta",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    disableUserSkill("beta");
    const slugs = discoverUserSkills()
      .map((s) => s.slug)
      .sort();
    assert.deepEqual(slugs, ["alpha", "beta"]);
  });
});

describe("getSkillMtimeMs", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("returns null for missing skill", () => {
    assert.equal(getSkillMtimeMs("ghost"), null);
  });

  it("returns a number after write", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const mtime = getSkillMtimeMs("foo");
    assert.equal(typeof mtime, "number");
  });
});

describe("on-disk format", () => {
  beforeEach(() => {
    setupTempDataDir();
    withFixedTime();
  });
  afterEach(() => {
    resetUserSkillsDeps();
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("SKILL.md has expected frontmatter shape", () => {
    writeUserSkill({
      slug: "foo",
      description: 'A "quoted" thing',
      body: "# Body",
      ownerUserId: "U",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const skillMd = readFileSync(join(dataDir, "user-skills", "foo", "SKILL.md"), "utf-8");
    assert.match(skillMd, /^---\nname: foo\ndescription: "/);
    assert.match(skillMd, /# Body/);
    assert.match(skillMd, /\\"quoted\\"/);
  });

  it(".meta.json is valid JSON with expected fields", () => {
    writeUserSkill({
      slug: "foo",
      description: "d",
      body: "b",
      ownerUserId: "U_ALICE",
      maxBodyChars: DEFAULT_USER_SKILL_MAX_BODY_CHARS,
    });
    const meta: unknown = JSON.parse(
      readFileSync(join(dataDir, "user-skills", "foo", ".meta.json"), "utf-8"),
    );
    assert.ok(typeof meta === "object" && meta !== null);
    const m = meta as { ownerUserId: string; createdAt: string; updatedAt: string };
    assert.equal(m.ownerUserId, "U_ALICE");
    assert.ok(typeof m.createdAt === "string");
    assert.ok(typeof m.updatedAt === "string");
  });
});

describe("parseFrontmatter / extractBody (shared parsers)", () => {
  const md = [
    "---",
    "name: rebase",
    'description: "Rebase the branch"',
    "argument-hint: target branch",
    "allowed-tools: Bash(git:*)",
    "---",
    "",
    "Body line one.",
    "Body line two.",
    "",
  ].join("\n");

  it("extracts only name and description, ignoring extra frontmatter keys", () => {
    const fm = parseFrontmatter(md);
    assert.equal(fm.name, "rebase");
    assert.equal(fm.description, "Rebase the branch");
    assert.deepEqual(Object.keys(fm).sort(), ["description", "name"]);
  });

  it("reads CRLF frontmatter", () => {
    const fm = parseFrontmatter(md.replaceAll("\n", "\r\n"));
    assert.equal(fm.name, "rebase");
    assert.equal(fm.description, "Rebase the branch");
  });

  it("strips the frontmatter block from the body", () => {
    const body = extractBody(md);
    assert.ok(body.startsWith("Body line one."));
    assert.ok(!body.includes("argument-hint"));
    assert.ok(!body.includes("---"));
  });
});
