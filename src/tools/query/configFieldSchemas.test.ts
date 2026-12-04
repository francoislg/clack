import { beforeEach, describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import {
  ROLE_ENUM,
  TOPIC_PATTERN,
  FILE_PATTERN,
  buildInstructionPath,
  buildConfigPath,
  validateConfigTarget,
} from "./configFieldSchemas.js";
import { topicPathPrefix } from "../../topicFolders.js";

vi.mock("../../topicFolders.js", () => ({ topicPathPrefix: vi.fn() }));

describe("configFieldSchemas", () => {
  beforeEach(() => {
    vi.mocked(topicPathPrefix).mockReturnValue("topics/topic-folder/");
  });

  describe("ROLE_ENUM", () => {
    it("accepts each valid role", () => {
      for (const role of ["user", "dev", "admin", "owner"]) {
        assert.equal(ROLE_ENUM.safeParse(role).success, true, `should accept ${role}`);
      }
    });

    it("rejects unknown role names", () => {
      assert.equal(ROLE_ENUM.safeParse("developer").success, false);
      assert.equal(ROLE_ENUM.safeParse("member").success, false);
      assert.equal(ROLE_ENUM.safeParse("").success, false);
      assert.equal(ROLE_ENUM.safeParse("USER").success, false);
    });
  });

  describe("TOPIC_PATTERN", () => {
    it("accepts safe topic names", () => {
      for (const topic of ["metabase", "monday", "foo-bar_1", "newIntegration", "Topic1"]) {
        assert.equal(TOPIC_PATTERN.safeParse(topic).success, true, `should accept ${topic}`);
      }
    });

    it("accepts a tool group's topic name", () => {
      for (const topic of ["clack:history", "casual-talk:management"]) {
        assert.equal(TOPIC_PATTERN.safeParse(topic).success, true, `should accept ${topic}`);
      }
    });

    it("rejects a misplaced or repeated ':' and the '+' folder spelling", () => {
      for (const topic of ["a:b:c", ":history", "clack:", "clack+history"]) {
        assert.equal(TOPIC_PATTERN.safeParse(topic).success, false, `should reject ${topic}`);
      }
    });

    it("rejects path-traversal and slashes", () => {
      assert.equal(TOPIC_PATTERN.safeParse("..").success, false);
      assert.equal(TOPIC_PATTERN.safeParse("../etc").success, false);
      assert.equal(TOPIC_PATTERN.safeParse("foo/bar").success, false);
    });

    it("rejects leading punctuation and empty string", () => {
      assert.equal(TOPIC_PATTERN.safeParse("-leading-dash").success, false);
      assert.equal(TOPIC_PATTERN.safeParse("_leading-underscore").success, false);
      assert.equal(TOPIC_PATTERN.safeParse("").success, false);
    });
  });

  describe("FILE_PATTERN", () => {
    it("accepts bare filenames ending in .md", () => {
      for (const file of ["rules.md", "foo-bar.v2.md", "identity.md", "company_context.md"]) {
        assert.equal(FILE_PATTERN.safeParse(file).success, true, `should accept ${file}`);
      }
    });

    it("rejects missing .md extension", () => {
      assert.equal(FILE_PATTERN.safeParse("rules").success, false);
      assert.equal(FILE_PATTERN.safeParse("rules.txt").success, false);
    });

    it("rejects paths containing slashes", () => {
      assert.equal(FILE_PATTERN.safeParse("topics/x.md").success, false);
      assert.equal(FILE_PATTERN.safeParse("dev/rules.md").success, false);
    });

    it("rejects disallowed characters", () => {
      assert.equal(FILE_PATTERN.safeParse("my file.md").success, false);
      assert.equal(FILE_PATTERN.safeParse("file@v2.md").success, false);
      assert.equal(FILE_PATTERN.safeParse(".hidden.md").success, false);
    });
  });

  describe("buildInstructionPath", () => {
    it("composes a baseline path when topic is undefined", () => {
      assert.equal(buildInstructionPath("user", undefined, "identity.md"), "user/identity.md");
    });

    it("composes a topic-scoped path from the topic's folder prefix", () => {
      assert.equal(
        buildInstructionPath("admin", "clack:admin", "rules.md"),
        "admin/topics/topic-folder/rules.md",
      );
      expect(topicPathPrefix).toHaveBeenCalledWith("clack:admin");
    });
  });

  describe("buildConfigPath", () => {
    it("composes a repo path in repo mode", () => {
      assert.equal(
        buildConfigPath({ repo: "acme-monorepo", file: "changes_instructions.md" }),
        "acme-monorepo/changes_instructions.md",
      );
    });

    it("composes a role path in role mode", () => {
      assert.equal(buildConfigPath({ role: "user", file: "identity.md" }), "user/identity.md");
    });

    it("composes a topic path in role mode", () => {
      assert.equal(
        buildConfigPath({ role: "dev", topic: "metabase", file: "rules.md" }),
        "dev/topics/topic-folder/rules.md",
      );
      expect(topicPathPrefix).toHaveBeenCalledWith("metabase");
    });
  });

  describe("validateConfigTarget", () => {
    it("accepts a valid role target", () => {
      assert.equal(validateConfigTarget({ role: "user", file: "identity.md" }), null);
    });

    it("accepts a valid repo target", () => {
      assert.equal(
        validateConfigTarget({ repo: "acme-monorepo", file: "changes_instructions.md" }),
        null,
      );
    });

    it("rejects when neither role nor repo is provided", () => {
      const err = validateConfigTarget({ file: "identity.md" });
      assert.ok(err && err.includes("exactly one"));
    });

    it("rejects when both role and repo are provided", () => {
      const err = validateConfigTarget({
        role: "user",
        repo: "acme-monorepo",
        file: "changes_instructions.md",
      });
      assert.ok(err && err.includes("exactly one"));
    });

    it("rejects a topic in repo mode", () => {
      const err = validateConfigTarget({
        repo: "acme-monorepo",
        topic: "metabase",
        file: "changes_instructions.md",
      });
      assert.ok(err && err.includes("topic"));
    });

    it("rejects a repo-mode file outside the editable set", () => {
      const err = validateConfigTarget({ repo: "acme-monorepo", file: "README.md" });
      assert.ok(err && err.includes("changes_instructions.md"));
    });
  });
});
