import { describe, expect, it } from "vitest";
import { topicFolderName, topicNameFromFolder, topicPathPrefix } from "./topicFolders.js";

describe("topicFolderName", () => {
  it("spells a group topic's ':' as '+'", () => {
    expect(topicFolderName("clack:history")).toBe("clack+history");
    expect(topicFolderName("casual-talk:management")).toBe("casual-talk+management");
  });

  it("keeps a plain topic name as is", () => {
    expect(topicFolderName("response-rendering")).toBe("response-rendering");
  });
});

describe("topicNameFromFolder", () => {
  it("reads a '+' folder back as the group topic", () => {
    expect(topicNameFromFolder("clack+history")).toBe("clack:history");
  });

  it("keeps a plain folder name as is", () => {
    expect(topicNameFromFolder("metabase")).toBe("metabase");
  });

  it("inverts topicFolderName", () => {
    for (const topic of ["clack:slack-files", "trivia:management", "trivia"]) {
      expect(topicNameFromFolder(topicFolderName(topic))).toBe(topic);
    }
  });
});

describe("topicPathPrefix", () => {
  it("is the topic's folder under topics/", () => {
    expect(topicPathPrefix("clack:admin")).toBe("topics/clack+admin/");
    expect(topicPathPrefix("trivia")).toBe("topics/trivia/");
  });
});
