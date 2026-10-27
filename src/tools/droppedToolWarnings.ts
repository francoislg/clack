import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { defaultOwnerNoticeDeps, type OwnerNoticeDeps } from "../slack/ownerDm.js";

/** Process warning code the Agent SDK emits for each tool it leaves out of a server's list. */
export const DROPPED_TOOL_WARNING_CODE = "CLAUDE_SDK_MCP_TOOL_SCHEMA_UNCONVERTIBLE";

const DROPPED_TOOL_PATTERN = /^Tool "([^"]+)" on SDK MCP server "([^"]+)"/;

export interface DroppedToolWarning {
  server: string;
  tool: string;
}

/** The tool and server a dropped-tool warning names, or null when the message has another shape. */
export function parseDroppedToolWarning(message: string): DroppedToolWarning | null {
  const match = DROPPED_TOOL_PATTERN.exec(message);
  if (!match) return null;
  return { tool: match[1], server: match[2] };
}

type ProcessWarning = Error & { code?: string };

export interface WarningEmitter {
  on(event: "warning", listener: (warning: ProcessWarning) => void): unknown;
}

export interface DroppedToolWarningDeps extends OwnerNoticeDeps {
  emitter: WarningEmitter;
}

export interface DroppedToolWarningWatch {
  /** Subscribes once per watch; later calls do nothing. */
  start: () => void;
}

/**
 * Watches for the Agent SDK's dropped-tool warnings and queues one owner notice per
 * `server/tool` for the life of the watch, so a server rebuilt every turn notifies once.
 * A warning whose message doesn't name a tool and server is keyed and shown by its raw message.
 */
export function createDroppedToolWarningWatch(
  deps: DroppedToolWarningDeps,
): DroppedToolWarningWatch {
  let started = false;
  const notified = new Set<string>();

  const onWarning = (warning: ProcessWarning): void => {
    if (warning.code !== DROPPED_TOOL_WARNING_CODE) return;
    const parsed = parseDroppedToolWarning(warning.message);
    const id = parsed ? `${parsed.server}/${parsed.tool}` : warning.message;
    if (notified.has(id)) return;
    notified.add(id);
    logger.error(`Tool left out of its server's tool list: ${warning.message}`);
    deps.queueOwnerNotice(
      {
        titleKey: "tools.dropped.dm_title",
        entryKey: "tools.dropped.dm_entry",
        footerKey: "tools.dropped.dm_footer",
      },
      { tool: id, detail: warning.message },
      id,
    );
    deps.flushOwnerNotices().catch((error: unknown) => {
      logger.warn(`dropped-tool watch: notice flush failed: ${errorMessage(error)}`);
    });
  };

  return {
    start: () => {
      if (started) return;
      started = true;
      deps.emitter.on("warning", onWarning);
    },
  };
}

const processWatch = createDroppedToolWarningWatch({
  ...defaultOwnerNoticeDeps,
  emitter: process,
});

/** Starts the process-wide dropped-tool watch. Idempotent. */
export function startDroppedToolWarningWatch(): void {
  processWatch.start();
}
