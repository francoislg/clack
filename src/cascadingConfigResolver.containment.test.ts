import { describe, it, expect, vi, beforeEach } from "vitest";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { readRoleFile, readRoleTopicFile } from "./cascadingConfigResolver.js";

vi.mock("node:fs", () => ({
  readdirSync: vi.fn(),
  readFileSync: vi.fn(),
  existsSync: vi.fn(),
  realpathSync: vi.fn(),
}));

vi.mock("./config.js", () => ({
  getConfigurationDir: vi.fn(() => "/data/configuration"),
  getDefaultConfigurationDir: vi.fn(() => "/data/default_configuration"),
}));

const OUTSIDE = resolve("/data/mcp.json");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(existsSync).mockReturnValue(true);
  vi.mocked(readFileSync).mockReturnValue("content");
  vi.mocked(realpathSync).mockImplementation((p) =>
    basename(String(p)) === "linked.md" ? OUTSIDE : String(p),
  );
});

describe("readRoleFile containment", () => {
  it("reads a file inside the configuration directories", () => {
    expect(readRoleFile("user", "identity.md")).toEqual({
      default_content: "content",
      custom_content: "content",
    });
    expect(readFileSync).toHaveBeenCalledWith(
      resolve("/data/configuration/user/identity.md"),
      "utf-8",
    );
  });

  it("refuses a symlink that points outside the configuration directories", () => {
    expect(readRoleFile("user", "linked.md")).toEqual({
      default_content: null,
      custom_content: null,
    });
    expect(realpathSync).toHaveBeenCalledWith(resolve("/data/configuration/user/linked.md"));
    expect(readFileSync).not.toHaveBeenCalled();
  });

  it("returns null for a missing file without resolving symlinks", () => {
    vi.mocked(existsSync).mockReturnValue(false);

    expect(readRoleFile("user", "linked.md")).toEqual({
      default_content: null,
      custom_content: null,
    });
    expect(realpathSync).not.toHaveBeenCalled();
  });
});

describe("readRoleTopicFile containment", () => {
  it("reads a topic file inside the configuration directories", () => {
    expect(readRoleTopicFile("user", "trivia", "persona.md")).toEqual({
      default_content: "content",
      custom_content: "content",
    });
  });

  it("refuses a topic filename that traverses out of the configuration directories", () => {
    expect(readRoleTopicFile("user", "trivia", "../../../../mcp.json")).toEqual({
      default_content: null,
      custom_content: null,
    });
    expect(existsSync).not.toHaveBeenCalled();
    expect(readFileSync).not.toHaveBeenCalled();
  });

  it("refuses a topic symlink that points outside the configuration directories", () => {
    expect(readRoleTopicFile("user", "trivia", "linked.md")).toEqual({
      default_content: null,
      custom_content: null,
    });
    expect(readFileSync).not.toHaveBeenCalled();
  });
});
