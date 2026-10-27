import { describe, expect, it } from "vitest";
import { needsSlackFilesTopic, SLACK_FILES_TOPIC } from "./slackFilesTopic.js";
import type { ReaderGates, SlackFileRef, SlackMessageRef } from "./slackRefs.js";

function fileRef(kind: SlackFileRef["kind"]): SlackFileRef {
  return {
    type: "file",
    id: "F123",
    kind,
    label: kind,
    reader: "reader",
    mustOpen: false,
    fromCurrentMessage: true,
  };
}

const messageRef: SlackMessageRef = {
  type: "message",
  id: "C1/1.0",
  kind: "message",
  label: "Slack message",
  reader: "fetch_slack_message",
  mustOpen: false,
  fromCurrentMessage: true,
  channelId: "C1",
  ts: "1.0",
};

const gates = (listsMode: ReaderGates["listsMode"], canvasesMode: ReaderGates["canvasesMode"]) => ({
  listsMode,
  canvasesMode,
});

describe("needsSlackFilesTopic", () => {
  it("names the clack:slack-files group", () => {
    expect(SLACK_FILES_TOPIC).toBe("clack:slack-files");
  });

  it("includes the topic for a List ref when lists are readable", () => {
    expect(needsSlackFilesTopic([fileRef("list")], gates("read", "off"))).toBe(true);
  });

  it("omits the topic for a List ref when lists are off", () => {
    expect(needsSlackFilesTopic([fileRef("list")], gates("off", "write"))).toBe(false);
  });

  it("includes the topic for a canvas ref when canvases are on", () => {
    expect(needsSlackFilesTopic([fileRef("canvas")], gates("off", "write"))).toBe(true);
  });

  it("omits the topic when no ref is a List or canvas", () => {
    expect(needsSlackFilesTopic([], gates("write", "write"))).toBe(false);
    expect(needsSlackFilesTopic([messageRef, fileRef("image")], gates("write", "write"))).toBe(
      false,
    );
  });
});
