import { afterEach, describe, expect, it, vi } from "vitest";
import {
  codeChannelPorts,
  hasCodeChannelPorts,
  setCodeChannelPorts,
  type CodeChannelPorts,
} from "./ports.js";

function fakePorts(): CodeChannelPorts {
  return {
    startChangeWorkflow: vi.fn<CodeChannelPorts["startChangeWorkflow"]>(),
    handleFollowUp: vi.fn<CodeChannelPorts["handleFollowUp"]>(),
    provisionSpinoffSiblings: vi.fn<CodeChannelPorts["provisionSpinoffSiblings"]>(),
    processMessage: vi.fn<CodeChannelPorts["processMessage"]>(),
    forwardToCodeChannelWorker: vi.fn<CodeChannelPorts["forwardToCodeChannelWorker"]>(),
    runCodeChannelStart: vi.fn<CodeChannelPorts["runCodeChannelStart"]>(),
    runCodeChannelRecording: vi.fn<CodeChannelPorts["runCodeChannelRecording"]>(),
    requestRecording: vi.fn<CodeChannelPorts["requestRecording"]>(),
    cancelAutoTest: vi.fn<CodeChannelPorts["cancelAutoTest"]>(),
    codeChannelWorkerState: vi.fn<CodeChannelPorts["codeChannelWorkerState"]>(),
  };
}

afterEach(() => {
  setCodeChannelPorts(undefined);
});

describe("code channel ports", () => {
  it("throws before the ports are set", () => {
    expect(hasCodeChannelPorts()).toBe(false);
    expect(() => codeChannelPorts()).toThrow(/Code channel ports are not set/);
  });

  it("returns the ports that were set", () => {
    const ports = fakePorts();
    setCodeChannelPorts(ports);
    expect(hasCodeChannelPorts()).toBe(true);
    expect(codeChannelPorts()).toBe(ports);
  });

  it("clears the ports when set to undefined", () => {
    setCodeChannelPorts(fakePorts());
    setCodeChannelPorts(undefined);
    expect(hasCodeChannelPorts()).toBe(false);
    expect(() => codeChannelPorts()).toThrow(/Code channel ports are not set/);
  });
});
