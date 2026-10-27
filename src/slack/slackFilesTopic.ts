import { coreGroupPublicName } from "../tools/coreToolGroups.js";
import type { ReaderGates, SlackRef } from "./slackRefs.js";

/** Public name of the core Slack-files tool group (`clack:slack-files`). */
export const SLACK_FILES_TOPIC = coreGroupPublicName("slack-files");

/**
 * Whether a turn pre-attaches `clack:slack-files`: one of its resolved Slack references is a
 * List while `lists.mode` is not `"off"`, or a canvas while `canvases.mode` is not `"off"`.
 */
export function needsSlackFilesTopic(refs: Iterable<SlackRef>, gates: ReaderGates): boolean {
  for (const ref of refs) {
    if (ref.kind === "list" && gates.listsMode !== "off") return true;
    if (ref.kind === "canvas" && gates.canvasesMode !== "off") return true;
  }
  return false;
}
