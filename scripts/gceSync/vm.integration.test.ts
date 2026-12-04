import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { runTransfer } from "./vm.js";

// Each process is a Node script, not a shell one-liner, so killing it ends the process itself on
// every platform: a shell can fork its command, leaving an orphan that holds stdout open.
const node = (script: string) => spawn(process.execPath, ["-e", script]);

const READ_FOUR_BYTES = `let n = 0;
process.stdin.on("data", (chunk) => { n += chunk.length; if (n >= 4) process.exit(0); });`;

describe("runTransfer (integration)", () => {
  it("succeeds when the consumer finishes before the producer closes", async () => {
    const producer = node(`process.stdout.end("data"); setTimeout(() => {}, 300);`);
    const consumer = node(READ_FOUR_BYTES);

    await expect(runTransfer(producer, consumer, producer)).resolves.toBeUndefined();
  });

  it("reports the producer's own failure after the consumer succeeded", async () => {
    const producer = node(`process.stdout.end("data"); setTimeout(() => process.exit(3), 100);`);
    const consumer = node(READ_FOUR_BYTES);

    await expect(runTransfer(producer, consumer, producer)).rejects.toThrow(
      "ssh exited with code 3",
    );
  });

  it("kills the producer and reports the consumer when the consumer fails first", async () => {
    const producer = node(`setTimeout(() => {}, 5000);`);
    const consumer = node(`process.stderr.write("broken\\n"); process.exit(2);`);

    await expect(runTransfer(producer, consumer, producer)).rejects.toThrow(
      "local tar exited with code 2",
    );
    expect(producer.killed).toBe(true);
  });
});
