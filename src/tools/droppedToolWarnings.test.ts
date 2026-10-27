import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnerNoticeDeps } from "../slack/ownerDm.js";
import {
  DROPPED_TOOL_WARNING_CODE,
  createDroppedToolWarningWatch,
  parseDroppedToolWarning,
} from "./droppedToolWarnings.js";

vi.mock("../logger.js", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

const KEYS = {
  titleKey: "tools.dropped.dm_title",
  entryKey: "tools.dropped.dm_entry",
  footerKey: "tools.dropped.dm_footer",
};

function droppedMessage(tool: string, server: string): string {
  return `Tool "${tool}" on SDK MCP server "${server}" was left out of the server's tool list, because its input schema cannot be converted to JSON Schema.`;
}

function warning(message: string, code?: string): Error & { code?: string } {
  return Object.assign(new Error(message), { code });
}

describe("parseDroppedToolWarning", () => {
  it("reads the tool and server names", () => {
    expect(parseDroppedToolWarning(droppedMessage("probe", "custom"))).toEqual({
      tool: "probe",
      server: "custom",
    });
  });

  it("returns null for a message of another shape", () => {
    expect(parseDroppedToolWarning("something else")).toBeNull();
  });
});

describe("createDroppedToolWarningWatch", () => {
  let emitter: EventEmitter;
  let queueOwnerNotice: ReturnType<typeof vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>>;
  let flushOwnerNotices: ReturnType<typeof vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>>;

  beforeEach(() => {
    emitter = new EventEmitter();
    queueOwnerNotice = vi.fn<OwnerNoticeDeps["queueOwnerNotice"]>();
    flushOwnerNotices = vi.fn<OwnerNoticeDeps["flushOwnerNotices"]>().mockResolvedValue();
  });

  function startWatch() {
    const watch = createDroppedToolWarningWatch({ emitter, queueOwnerNotice, flushOwnerNotices });
    watch.start();
    return watch;
  }

  it("queues an owner notice naming the server and tool, then flushes", () => {
    startWatch();
    const message = droppedMessage("probe", "custom");

    emitter.emit("warning", warning(message, DROPPED_TOOL_WARNING_CODE));

    expect(queueOwnerNotice).toHaveBeenCalledExactlyOnceWith(
      KEYS,
      { tool: "custom/probe", detail: message },
      "custom/probe",
    );
    expect(flushOwnerNotices).toHaveBeenCalledOnce();
  });

  it("falls back to the raw message when it names no tool and server", () => {
    startWatch();

    emitter.emit("warning", warning("odd message", DROPPED_TOOL_WARNING_CODE));

    expect(queueOwnerNotice).toHaveBeenCalledExactlyOnceWith(
      KEYS,
      { tool: "odd message", detail: "odd message" },
      "odd message",
    );
  });

  it("notifies once per server and tool", () => {
    startWatch();

    emitter.emit("warning", warning(droppedMessage("probe", "custom"), DROPPED_TOOL_WARNING_CODE));
    emitter.emit("warning", warning(droppedMessage("probe", "custom"), DROPPED_TOOL_WARNING_CODE));
    emitter.emit("warning", warning(droppedMessage("other", "custom"), DROPPED_TOOL_WARNING_CODE));

    expect(queueOwnerNotice.mock.calls.map((call) => call[2])).toEqual([
      "custom/probe",
      "custom/other",
    ]);
  });

  it("ignores warnings with another code", () => {
    startWatch();

    emitter.emit("warning", warning(droppedMessage("probe", "custom"), "OTHER_CODE"));
    emitter.emit("warning", warning(droppedMessage("probe", "custom")));

    expect(queueOwnerNotice).not.toHaveBeenCalled();
  });

  it("subscribes once however often it starts", () => {
    const watch = startWatch();
    watch.start();
    watch.start();

    expect(emitter.listenerCount("warning")).toBe(1);
  });
});
