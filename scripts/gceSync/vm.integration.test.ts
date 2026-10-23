import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { runTransfer } from "./vm.js";

const sh = (script: string) => spawn("sh", ["-c", script]);

describe("runTransfer (integration)", () => {
  it("succeeds when the consumer finishes before the producer closes", async () => {
    const producer = sh("printf 'data'; exec 1>&-; sleep 0.3");
    const consumer = sh("head -c 4 > /dev/null");

    await expect(runTransfer(producer, consumer, producer)).resolves.toBeUndefined();
  });

  it("reports the producer's own failure after the consumer succeeded", async () => {
    const producer = sh("printf 'data'; exec 1>&-; sleep 0.1; exit 3");
    const consumer = sh("head -c 4 > /dev/null");

    await expect(runTransfer(producer, consumer, producer)).rejects.toThrow(
      "ssh exited with code 3",
    );
  });

  it("kills the producer and reports the consumer when the consumer fails first", async () => {
    const producer = sh("sleep 5");
    const consumer = sh("echo broken >&2; exit 2");

    await expect(runTransfer(producer, consumer, producer)).rejects.toThrow(
      "local tar exited with code 2",
    );
    expect(producer.killed).toBe(true);
  });
});
