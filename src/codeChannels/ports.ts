// Type-only imports: the code-channel modules reach the change workflow, the message processor
// and the spinoff provisioning through these ports, so their static import closure stays small
// and the tool server never closes the cycle server → run → workflow → execution → server.
import type { handleFollowUp, startChangeWorkflow } from "../changes/workflow.js";
import type { processMessage } from "../slack/handlers/core.js";
import type { provisionSpinoffSiblings } from "../slack/handlers/spinoffSiblings.js";
import type { cancelAutoTest, requestRecording } from "./record.js";
import type {
  codeChannelWorkerState,
  forwardToCodeChannelWorker,
  runCodeChannelRecording,
  runCodeChannelStart,
} from "./run.js";

/** The functions the code-channel modules call outside their own closure. */
export interface CodeChannelPorts {
  startChangeWorkflow: typeof startChangeWorkflow;
  handleFollowUp: typeof handleFollowUp;
  provisionSpinoffSiblings: typeof provisionSpinoffSiblings;
  processMessage: typeof processMessage;
  forwardToCodeChannelWorker: typeof forwardToCodeChannelWorker;
  runCodeChannelStart: typeof runCodeChannelStart;
  runCodeChannelRecording: typeof runCodeChannelRecording;
  requestRecording: typeof requestRecording;
  cancelAutoTest: typeof cancelAutoTest;
  codeChannelWorkerState: typeof codeChannelWorkerState;
}

let ports: CodeChannelPorts | undefined;

/** Registers the ports, when code channels are enabled. */
export function setCodeChannelPorts(next: CodeChannelPorts | undefined): void {
  ports = next;
}

/** Whether the ports are registered. */
export function hasCodeChannelPorts(): boolean {
  return ports !== undefined;
}

/** The registered ports. Throws when code channels were never enabled in this process. */
export function codeChannelPorts(): CodeChannelPorts {
  if (!ports) {
    throw new Error("Code channel ports are not set: code channels are not enabled");
  }
  return ports;
}
